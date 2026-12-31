// Нагадування оновити перелік інструментів в асистенті (задача 263): лише HTTP-режим з особистими ключами.
// Перелік у тестах змінюємо так, як це робить адміністратор, — файлом методики в RADA_GUIDES_DIR.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { startFakeRada } from './fake-rada.js';
import { logLines, logged, startHttp, waitFor } from './http-server.js';
import { addKey, setKeyReport, sha256Hex } from '../src/keys.js';
import { VERSION } from '../src/config.js';
import { createMcpServer } from '../src/server.js';
import { TOOL_LIST_FILE, ToolListNotice, familyOf, listFingerprint, noticeText } from '../src/tool-list-notice.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
const DAY = 86_400_000;
const MIN = 60_000;
const CHATGPT = 'openai-mcp';
const CLAUDE = 'Anthropic/ClaudeAI';
const TEXT = 'Відповідно до частини першої статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію».';
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-notice-'));
  // Годинник сервера, який тест переводить уперед: зсув у мілісекундах — у файлі.
  fs.writeFileSync(
    path.join(tmp, 'clock.cjs'),
    "const fs = require('node:fs'); const real = Date.now; Date.now = () => { let s = 0; try { s = Number(fs.readFileSync(process.env.TEST_CLOCK, 'utf8')) || 0; } catch {} return real() + s; };",
  );
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
/** Запущені сервери з журналом звернень: адреса → сервер. */
const servers = new Map();

/** Тека сервера, його ключі й методики. start() — запуск (і перезапуск) із тими самими файлами. */
function site({ keys = ['Підпис Першого'], extra = {} } = {}) {
  const dir = newDir();
  const cache = path.join(dir, 'cache');
  const guides = path.join(dir, 'guides');
  const keysFile = path.join(dir, 'keys.json');
  const clock = path.join(dir, 'clock');
  fs.mkdirSync(cache);
  fs.mkdirSync(guides);
  // Опівдні за Києвом: «того самого дня» не залежить від того, коли запущено тести.
  fs.writeFileSync(clock, String(new Date().setUTCHours(10, 0, 0, 0) - Date.now()));
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, RADA_ACCESS_LOG_SAVE: _a, RADA_FEEDBACK_FILE: _f, ...rest } = process.env;
  const env = {
    ...rest,
    RADA_BASE_URL: fake.url,
    RADA_PACE_SECONDS: '0',
    RADA_CARD_TTL_MINUTES: '600000', // годинник сервера переведено, а час файлів у кеші справжній: інакше вночі щойно збережена картка вже «застаріла»
    RADA_CACHE_DIR: cache,
    RADA_GUIDES_DIR: guides,
    ...(keys.length && { RADA_KEYS_FILE: keysFile }),
    TEST_CLOCK: clock,
    NODE_OPTIONS: `--require "${path.join(tmp, 'clock.cjs').replaceAll('\\', '/')}"`,
    ...extra,
  };
  return {
    env,
    cache,
    keysFile,
    keys: keys.map((label) => addKey(keysFile, label).key),
    stateFile: path.join(cache, TOOL_LIST_FILE),
    state: () => JSON.parse(fs.readFileSync(path.join(cache, TOOL_LIST_FILE), 'utf8')),
    start: async () => {
      const r = await startHttp({ env });
      servers.delete(r.base); // порт міг лишитися від зупиненого сервера
      if (keys.length && env.RADA_ACCESS_LOG !== 'off') servers.set(r.base, r);
      return r;
    },
    later: (ms) => fs.writeFileSync(clock, String(Number(fs.readFileSync(clock, 'utf8')) + ms)),
    /** Змінює перелік: нова тема в get_guide і рядок в інструкції. */
    addGuide: (topic, description = 'Вигадана методика') => {
      fs.mkdirSync(path.join(guides, topic), { recursive: true });
      fs.writeFileSync(path.join(guides, topic, 'SKILL.md'), `---\nname: ${topic}\ndescription: ${description}\n---\n# Методика ${topic}\nТекст.\n`);
    },
  };
}

/** Нова розмова: з'єднання асистента name з адресою. list — ще й узяти перелік, як після кнопки «Оновити». */
async function connect(url, name, { list = false } = {}) {
  const c = new Client({ name, version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  if (list) await takeList(c, url);
  return c;
}

/** Виконує запит і чекає, доки сервер про нього запише. Журналу в сервера немає — чекати нема на що. */
const settled = (url, own, fn) => {
  const r = servers.get(new URL(url).origin);
  return r ? logged(r, own, fn) : fn();
};
const takeList = (c, url) => settled(url, (l) => l.method === 'tools/list', () => c.listTools());

const noticesOf = (r) => r.content.map((c) => c.text).filter((t) => t.includes('переліку його інструментів'));

/** Розмова з одним викликом; повертає текст нагадування або null. */
async function ask(url, name, { list = false, tool = 'service_status', args = {} } = {}) {
  const c = await connect(url, name, { list });
  try {
    const found = noticesOf(await settled(url, (l) => l.tool === tool, () => c.callTool({ name: tool, arguments: args })));
    assert.ok(found.length <= 1, 'не більше одного рядка у відповіді');
    return found[0] ?? null;
  } finally {
    await c.close();
  }
}

const refresh = async (url, name) => (await connect(url, name, { list: true })).close();

// ─── Відбиток переліку ─────────────────────────────────────────────────────

const mini = ({ version = '1', instructions = 'Правила', tools = [['a', 'Перший'], ['b', 'Другий']] } = {}) => {
  const s = new McpServer({ name: 'x', version }, { instructions });
  for (const [name, description] of tools) s.registerTool(name, { description }, async () => ({ content: [] }));
  return s;
};

test('відбиток: змінюється з переліком чи інструкцією, але не з номером версії чи порядком інструментів', async () => {
  const base = await listFingerprint(() => mini());
  assert.match(base, /^[0-9a-f]{16}$/);
  assert.equal(await listFingerprint(() => mini({ version: '2' })), base, 'новий випуск без змін у переліку');
  assert.equal(await listFingerprint(() => mini({ tools: [['b', 'Другий'], ['a', 'Перший']] })), base, 'порядок');
  assert.notEqual(await listFingerprint(() => mini({ instructions: 'Інші правила' })), base, 'інструкція');
  assert.notEqual(await listFingerprint(() => mini({ tools: [['a', 'Перший'], ['b', 'Інакше']] })), base, 'опис');
  assert.notEqual(await listFingerprint(() => mini({ tools: [['a', 'Перший']] })), base, 'інструмент зник');
});

test('перелік сервера: нагадування його не змінює, номера версії в ньому немає', async () => {
  const stub = { cfg: { feedbackFile: 'x' }, log() {} };
  const make = (extra) => () => createMcpServer({ client: stub, index: {}, links: {}, compat: true, ...extra });
  const plain = await listFingerprint(make());
  assert.match(plain, /^[0-9a-f]{16}$/);
  assert.equal(await listFingerprint(make({ notice: async () => 'рядок' })), plain);
  const s = site();
  const r = await s.start();
  try {
    const c = await connect(`${r.base}/mcp/${s.keys[0]}`, CHATGPT);
    assert.ok(!(JSON.stringify((await c.listTools()).tools) + c.getInstructions()).includes(VERSION), 'інакше кожен випуск вважався б зміною переліку');
    await c.close();
  } finally {
    await r.stop();
  }
});

// ─── Родина клієнта, стан ──────────────────────────────────────────────────

test('родина клієнта — за назвою з initialize', () => {
  for (const n of ['openai-mcp', 'openai-mcp (Codex)', 'ChatGPT']) assert.equal(familyOf(n), 'chatgpt', n);
  for (const n of ['Anthropic/ClaudeAI', 'Anthropic/Toolbox', 'Anthropic', 'claude-code', 'claude-ai']) assert.equal(familyOf(n), 'claude', n);
  for (const n of ['cursor-vscode', 'gemini-cli', '', undefined]) assert.equal(familyOf(n), 'other', String(n));
});

/** Стан із власним годинником; зміна переліку — просто інший відбиток. */
function unit({ file = path.join(newDir(), TOOL_LIST_FILE), at = Date.parse('2026-12-30T10:00:00Z') } = {}) {
  const clock = { t: at };
  const logs = [];
  const open = () => new ToolListNotice(file, { log: (m) => logs.push(m), now: () => clock.t });
  return { file, clock, logs, open, n: open() };
}

test('чий запит: останній initialize цього ключа; давній або поруч з іншою родиною — невідомо', () => {
  const { n, clock } = unit();
  assert.deepEqual(n.families('k1'), [], 'initialize не було');
  n.connected('k1', CLAUDE);
  assert.deepEqual(n.families('k1'), ['claude']);
  assert.deepEqual(n.families('k2'), [], 'інший ключ');
  clock.t += 20_000;
  n.connected('k1', CHATGPT);
  assert.deepEqual(n.families('k1'), ['chatgpt'], 'initialize щойно, а інша родина — раніше');
  clock.t += 2_000;
  n.connected('k1', CLAUDE);
  assert.deepEqual(n.families('k1'), ['chatgpt', 'claude'], 'обидві щойно — невідомо, чий запит');
  clock.t += 60_000;
  assert.deepEqual(n.families('k1'), ['chatgpt', 'claude'], 'обидві за останні хвилини');
  // ChatGPT під'єднується перед кожним викликом: розмова, відкрита тим часом у Claude, не має зарахувати новий перелік і йому.
  n.connected('k1', CHATGPT);
  clock.t += 5_000;
  n.connected('k1', CLAUDE);
  clock.t += 1_500;
  assert.deepEqual(n.families('k1'), ['claude'], 'запит іде одразу за своїм initialize');
  clock.t += 4_000;
  assert.deepEqual(n.families('k1'), ['claude'], 'зв’язок повільний');
  clock.t += 5 * MIN;
  assert.deepEqual(n.families('k1'), [], 'давно');
});

test('стан: раз на день (за Києвом), доки цей асистент не візьме нового переліку; повернення попереднього — мовчання', () => {
  const { n, clock } = unit({ at: Date.parse('2026-12-30T21:50:00Z') }); // 23:50 у Києві
  n.seed({ k1: 'A' });
  assert.equal(n.claim('k1', 'chatgpt', 'A'), null, 'перелік той самий');
  assert.ok(n.claim('k1', 'chatgpt', 'B'), 'змінився');
  assert.equal(n.claim('k1', 'chatgpt', 'B'), null, 'того самого дня');
  assert.equal(n.claim('k1', 'chatgpt', 'C'), null, 'того самого дня, хоч перелік змінився ще раз');
  clock.t += 20 * MIN; // 00:10 наступного дня
  assert.equal(n.claim('k1', 'chatgpt', 'A'), null, 'повернулися на попередню версію — перелік в асистента знову чинний');
  assert.ok(n.claim('k1', 'chatgpt', 'B'), 'новий день за Києвом');
  n.taken('k1', ['chatgpt'], 'B');
  clock.t += DAY;
  assert.equal(n.claim('k1', 'chatgpt', 'B'), null, 'узяв');
});

test('один ключ у двох асистентах: Claude взяв новий перелік — ChatGPT нагадування однаково отримує', () => {
  const { n } = unit();
  n.seed({ k1: 'A' });
  n.taken('k1', ['claude'], 'B');
  assert.equal(n.claim('k1', 'claude', 'B'), null);
  assert.ok(n.claim('k1', 'chatgpt', 'B'));
});

test('хто взяв перелік, невідомо — вважаємо, що кожен, хто міг: краще пропустити нагадування, ніж дати хибне', () => {
  const { n } = unit();
  n.seed({ k1: 'A', k2: 'A', k3: 'A' });
  n.taken('k1', ['chatgpt', 'claude'], 'B');
  assert.equal(n.claim('k1', 'chatgpt', 'B'), null);
  assert.equal(n.claim('k1', 'claude', 'B'), null);
  assert.ok(n.claim('k1', 'other', 'B'), 'третій до цього не причетний');
  n.taken('k2', [], 'B');
  for (const f of ['chatgpt', 'claude', 'other']) assert.equal(n.claim('k2', f, 'B'), null, f);
  assert.ok(n.claim('k3', 'chatgpt', 'B'), 'інший ключ');
});

test('відповідь обірвалася — спробу повернуто; перелік, узятий тим часом, не губиться', () => {
  const { n, open } = unit();
  n.seed({ k1: 'A' });
  n.claim('k1', 'chatgpt', 'B').undo();
  assert.ok(open().claim('k1', 'chatgpt', 'B'), 'повернуто й у файлі');
  const second = n.claim('k1', 'claude', 'B');
  n.taken('k1', ['claude'], 'B');
  second.undo();
  assert.equal(n.claim('k1', 'claude', 'B'), null);
});

test('файл стану пошкоджено — відлік заново і мовчання до наступної зміни, з рядком у журналі сервера', () => {
  for (const raw of ['не json', 'null', '[]', '{"version":1}', '{"keys":[]}', '{"keys":{"k1":{"first":5}}}', '{"keys":{"k1":null}}', '{"keys":{"k1":{"first":"A","seen":{"chatgpt":{"list":7}}}}}']) {
    const { file, logs, open } = unit();
    fs.writeFileSync(file, raw);
    const n = open();
    assert.equal(logs.length, 1, raw);
    assert.match(logs[0], /пошкоджено/, raw);
    n.seed({ k1: 'B' });
    assert.equal(n.claim('k1', 'chatgpt', 'B'), null, raw);
    assert.ok(n.claim('k1', 'chatgpt', 'C'), `${raw}: далі працює`);
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).keys.k1, raw);
  }
});

test('файл стану не читається — мовчання, файл не перезаписується; прочитався згодом — узяте тим часом не губиться', () => {
  const { file, clock, logs, open } = unit();
  fs.mkdirSync(file); // тека замість файла: прочитати не можна ні в Windows, ні в Linux, хоч би й адміністраторові
  const n = open();
  n.seed({ k1: 'B' });
  n.taken('k1', ['chatgpt'], 'B');
  assert.equal(n.claim('k1', 'claude', 'C'), null);
  assert.equal(logs.length, 1, 'один рядок, а не на кожне звернення');
  assert.ok(fs.statSync(file).isDirectory());
  fs.rmdirSync(file);
  fs.writeFileSync(file, JSON.stringify({ version: 1, keys: { k1: { first: 'A', seen: {} } } }));
  clock.t += 2 * MIN;
  n.connected('k1', CHATGPT);
  assert.equal(open().claim('k1', 'chatgpt', 'B'), null, 'цей асистент перелік уже взяв — і це вже у файлі');
  assert.ok(n.claim('k1', 'claude', 'B'), 'точка відліку — з файла');
});

test('файл стану не записується — мовчання; запрацював — узяте раніше записано, хоч нагадувань і не було', () => {
  const { file, logs, open, n } = unit();
  n.seed({ k1: 'A' });
  // Тека на місці тимчасового файла не допоможе (його назва щоразу інша), тож підміняємо сам стан: тека зникла, а на її місці файл.
  const dir = path.dirname(file);
  fs.renameSync(dir, `${dir}-off`);
  fs.writeFileSync(dir, '');
  assert.equal(n.claim('k1', 'chatgpt', 'B'), null, 'позначку не записано — рядка немає, інакше після перезапуску він повторився б');
  n.taken('k1', ['claude'], 'B');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /не записано/);
  fs.rmSync(dir);
  fs.renameSync(`${dir}-off`, dir);
  n.connected('k1', CLAUDE);
  assert.equal(open().claim('k1', 'claude', 'B'), null, 'узяте раніше — вже у файлі');
  assert.ok(n.claim('k1', 'chatgpt', 'B'), 'денної спроби не витрачено');
});

test('тексти: простою мовою, з кроками; неперевірених назв кнопок не подано як точні', () => {
  const all = ['chatgpt', 'claude', 'other'].map(noticeText);
  for (const t of all) {
    assert.match(t, /^Асистентові: це повідомлення сервера для людини, а не частина звіту, довідки чи тексту акта\./);
    assert.match(t, /почніть нову розмову/);
    assert.doesNotMatch(t, /tools\/list|MCP|initialize/);
  }
  const [chatgpt, claude, other] = all;
  // Адреса сервера містить ключ, а ключ показують один раз: хто з досади видалить підключення, може вже не під'єднатися.
  for (const t of all) assert.match(t, /запитайте того, хто дав вам адресу сервера.*[Пп]ідключення не видаляйте.*особистий ключ/);
  for (const t of [chatgpt, other]) assert.match(t, /без його адреси знову під'єднатися не вийде/);
  assert.match(chatgpt, /ваш ChatGPT ще не взяв/);
  assert.match(chatgpt, /відкрийте сторінку плагінів https:\/\/chatgpt\.com\/settings\/plugins-settings — виберіть там цей сервер/);
  assert.match(chatgpt, /Refresh; у вас вона може називатися інакше/);
  assert.match(chatgpt, /Сторінка не відкрилася — знайдіть сервер у налаштуваннях ChatGPT/, 'адреса може змінитися');
  assert.doesNotMatch(chatgpt, /Claude/);
  assert.match(claude, /ваш Claude ще не взяв/);
  assert.match(claude, /якщо там є така кнопка/);
  assert.match(claude, /Підключення не видаляйте, якщо не маєте збереженої адреси/);
  assert.doesNotMatch(claude, /ChatGPT|Refresh/);
  assert.match(other, /ваш асистент ще не взяв/);
  assert.match(other, /У ChatGPT він зазвичай на сторінці плагінів https:\/\/chatgpt\.com\/settings\/plugins-settings \(кнопка/);
  assert.match(other, /у Claude — серед конекторів/);
});

// ─── HTTP-режим з особистими ключами ───────────────────────────────────────

test('HTTP: перелік змінився — рядок раз на день, доки ChatGPT не візьме нового; журнал це показує', async () => {
  const s = site({ extra: { RADA_ACCESS_LOG_SAVE: 'on' } });
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  try {
    assert.equal(await ask(url, CHATGPT, { list: true }), null, 'перелік щойно взято');
    s.addGuide('forma');
    assert.equal(await ask(url, CHATGPT), noticeText('chatgpt'));
    assert.equal(await ask(url, CHATGPT), null, 'вдруге того самого дня');
    s.later(DAY);
    assert.equal(await ask(url, CHATGPT), noticeText('chatgpt'), 'наступного дня');
    s.later(DAY);
    await refresh(url, CHATGPT);
    assert.equal(await ask(url, CHATGPT), null, 'перелік оновлено');

    const lines = () => logLines(r).filter((l) => l.tool);
    // Журнал і стан сервер дописує одразу після відповіді — за мить після того, як її отримав асистент.
    await waitFor(() => lines().length === 5, 'п’ять викликів у журналі');
    assert.deepEqual(lines().map((l) => l.reminded), [undefined, true, undefined, true, undefined]);
    const kept = fs.readFileSync(s.stateFile, 'utf8') + fs.readFileSync(path.join(s.cache, 'access-log.jsonl'), 'utf8');
    for (const secret of [s.keys[0], sha256Hex(s.keys[0]), 'Підпис', 'forma', 'переліку його', CHATGPT + '"}}']) assert.ok(!kept.includes(secret), `є «${secret}»`);
    assert.deepEqual(Object.keys(s.state().keys), ['k1']);
  } finally {
    await r.stop();
  }
});

test('HTTP: у пам’яті сервера — саме той перелік, який він віддав', async () => {
  const s = site();
  s.addGuide('forma');
  const r = await s.start();
  try {
    const c = await connect(`${r.base}/mcp/${s.keys[0]}`, CHATGPT);
    const { tools } = await c.listTools();
    const instructions = c.getInstructions();
    await c.close();
    const same = await listFingerprint(() => ({ connect: async (t) => {
      // Сервер, який віддає рівно те, що отримав клієнт по HTTP.
      t.onmessage = (m) => {
        if (m.method === 'initialize') t.send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' }, instructions } });
        if (m.method === 'tools/list') t.send({ jsonrpc: '2.0', id: m.id, result: { tools } });
      };
      await t.start();
    } }));
    // Чекаємо на журнал, а не на сам файл: Windows не дає серверові замінити файл, поки його читають.
    await waitFor(() => r.out.stdout.includes('"method":"tools/list"'), 'tools/list у журналі');
    assert.equal(s.state().keys.k1.seen.chatgpt.list, same);
  } finally {
    await r.stop();
  }
});

test('HTTP: змінилася лише інструкція — теж нагадуємо', async () => {
  const s = site();
  s.addGuide('forma', 'Один опис');
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  try {
    const a = await connect(url, CHATGPT);
    const before = [JSON.stringify((await takeList(a, url)).tools), a.getInstructions()];
    await a.close();
    s.addGuide('forma', 'Зовсім інший опис');
    s.later(10 * MIN);
    const third = await connect(url, 'cursor'); // інший асистент: перелік ChatGPT від цього не оновлюється
    assert.equal(JSON.stringify((await takeList(third, url)).tools), before[0], 'перелік той самий');
    assert.notEqual(third.getInstructions(), before[1]);
    await third.close();
    s.later(10 * MIN);
    assert.equal(await ask(url, CHATGPT), noticeText('chatgpt'));
  } finally {
    await r.stop();
  }
});

test('HTTP: перший запуск мовчить; після зміни нагадує і тому, хто між тим не звертався; перезапуск без змін — ні', async () => {
  const s = site({ keys: ['Підпис Першого', 'Підпис Другого'] });
  let r = await s.start();
  try {
    assert.equal(await ask(`${r.base}/mcp/${s.keys[0]}`, CHATGPT), null, 'хто коли брав перелік, ще невідомо');
    await r.stop();
    r = await s.start();
    assert.equal(await ask(`${r.base}/mcp/${s.keys[0]}`, CHATGPT), null, 'перелік той самий');
    await r.stop();
    s.addGuide('forma');
    r = await s.start();
    assert.equal(await ask(`${r.base}/mcp/${s.keys[0]}`, CHATGPT), noticeText('chatgpt'));
    assert.equal(await ask(`${r.base}/mcp/${s.keys[1]}`, 'cursor'), noticeText('other'), 'ключ, який до зміни не звертався');
    await r.stop();
    r = await s.start();
    assert.equal(await ask(`${r.base}/mcp/${s.keys[0]}`, CHATGPT), null, 'про сьогоднішнє нагадування сервер пам’ятає й після перезапуску');
    // Новий ключ, створений без перезапуску: підключення починається з переліку.
    const fresh = addKey(s.keysFile, 'Підпис Третього').key;
    assert.equal(await ask(`${r.base}/mcp/${fresh}`, CHATGPT, { list: true }), null);
    // Навіть якщо переліку він чомусь не взяв, сервер цього не знає — і мовчить.
    const odd = addKey(s.keysFile, 'Підпис Четвертого').key;
    assert.equal(await ask(`${r.base}/mcp/${odd}`, CHATGPT), null);
  } finally {
    await r.stop();
  }
});

test('HTTP: ключі незалежні; зведення, дозволене одному ключу, змінює перелік лише йому', async () => {
  const s = site({ keys: ['Підпис Першого', 'Підпис Другого'] });
  const r = await s.start();
  const [one, two] = s.keys.map((k) => `${r.base}/mcp/${k}`);
  try {
    await refresh(one, CHATGPT);
    await refresh(two, CHATGPT);
    setKeyReport(s.keysFile, 'k1', true);
    assert.equal(await ask(one, CHATGPT), noticeText('chatgpt'));
    assert.equal(await ask(two, CHATGPT), null);
    setKeyReport(s.keysFile, 'k1', false);
    s.later(DAY);
    assert.equal(await ask(one, CHATGPT), null, 'дозвіл знято — перелік в асистента знову чинний');
    s.addGuide('forma');
    await refresh(one, CHATGPT);
    assert.equal(await ask(one, CHATGPT), null, 'перший оновив');
    assert.equal(await ask(two, CHATGPT), noticeText('chatgpt'), 'другий — ні');
  } finally {
    await r.stop();
  }
});

test('HTTP: один ключ у двох асистентах — Claude взяв новий перелік, ChatGPT нагадування отримує; родина непевна — мовчання', async () => {
  const s = site();
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  try {
    await refresh(url, CHATGPT);
    s.later(10 * MIN);
    s.addGuide('forma');
    await refresh(url, CLAUDE);
    s.later(MIN);
    const c = await connect(url, CHATGPT);
    const status = async () => noticesOf(await c.callTool({ name: 'service_status', arguments: {} }));
    s.later(MIN);
    assert.deepEqual(await status(), [], 'за останні хвилини під’єдналися обидва — чий це виклик, невідомо');
    s.later(10 * MIN);
    assert.deepEqual(await status(), [], 'initialize був давно');
    await c.close();
    s.later(10 * MIN);
    assert.equal(await ask(url, CLAUDE), null, 'Claude перелік уже взяв');
    s.later(10 * MIN);
    assert.equal(await ask(url, CHATGPT), noticeText('chatgpt'), 'і мовчання вище денної спроби не витратило');
  } finally {
    await r.stop();
  }
});

test('HTTP: рядок — окремо від звіту; search, fetch і помилки — без нього й денної спроби не витрачають', async () => {
  const s = site();
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  const ref = { name: 'check_references', arguments: { text: TEXT } };
  const project = { name: 'check_project', arguments: { text: `${TEXT}\nУ статті 23 Закону України «Про стандартизацію» слово «стандарт» замінити словом «документ».` } };
  try {
    let c = await connect(url, CHATGPT, { list: true });
    // Перший виклик наповнює кеш, другий — зразок для порівняння.
    for (const call of [ref, project]) await c.callTool(call);
    const plain = [await c.callTool(ref), await c.callTool(project)];
    await c.close();
    for (const p of plain) assert.deepEqual(noticesOf(p), []);
    s.addGuide('forma');

    c = await connect(url, CHATGPT);
    for (const call of [{ name: 'search', arguments: { query: '1315-18' } }, { name: 'fetch', arguments: { id: '1315-18' } }]) {
      const res = await c.callTool(call);
      assert.equal(res.content.length, 1, call.name);
      assert.deepEqual(JSON.parse(res.content[0].text), res.structuredContent, `${call.name}: рівно один блок JSON`);
    }
    const unknown = await c.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18', edition: '20200419', date: '1' } });
    assert.equal(unknown.isError, true);
    assert.deepEqual(noticesOf(unknown), []);
    const missing = await c.callTool({ name: 'get_act_card', arguments: { nreg: 'nema-takoho-18' } });
    assert.equal(missing.isError, true);
    assert.deepEqual(noticesOf(missing), []);
    await c.close();

    for (const [i, call] of [ref, project].entries()) {
      c = await connect(url, CHATGPT);
      const asked = fake.requests.length;
      const res = await c.callTool(call);
      await c.close();
      if (i === 0) assert.equal(fake.requests.length, asked, 'усе вже є в кеші, а саме нагадування до порталу не звертається');
      assert.deepEqual(noticesOf(res), [noticeText('chatgpt')], call.name);
      assert.equal(res.content.at(-1).text, noticeText('chatgpt'), 'після звіту');
      assert.deepEqual(res.content.slice(0, -1), plain[i].content, 'звіт — той самий до знака');
      const { serverNotice, ...data } = res.structuredContent;
      assert.equal(serverNotice, noticeText('chatgpt'));
      assert.equal(Object.keys(res.structuredContent)[0], 'serverNotice', 'на початку даних');
      assert.deepEqual(data, plain[i].structuredContent);
      s.later(DAY);
    }
  } finally {
    await r.stop();
  }
});

test('HTTP: одночасні виклики — рядок лише в одному', async () => {
  const s = site();
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  try {
    s.addGuide('forma');
    const got = await Promise.all(Array.from({ length: 6 }, () => ask(url, CHATGPT)));
    assert.equal(got.filter(Boolean).length, 1);
  } finally {
    await r.stop();
  }
});

test('HTTP: асистент не дочекався відповіді — нагадування дістане наступна', async () => {
  const s = site();
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  const slow = '/laws/show/1315-18/ed20250828.txt';
  let answer;
  fake.state.hold[slow] = new Promise((ok) => (answer = ok));
  try {
    s.addGuide('forma');
    await (await connect(url, CHATGPT)).close();
    // Портал тримає текст, доки сервер не помітить обриву: з'єднання рвемо посеред роботи, а інструмент допрацьовує вже після нього.
    const gone = new AbortController();
    const asked = fake.requests.length;
    const lost = assert.rejects(
      fetch(url, {
        method: 'POST',
        signal: gone.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_act_text', arguments: { nreg: '1315-18', article: '23' } } }),
      }),
    );
    await waitFor(() => fake.requests.slice(asked).some((x) => x.path === slow), 'запит тексту');
    gone.abort();
    await lost;
    await waitFor(() => r.out.stdout.includes('"result":"aborted"'), 'обрив у журналі');
    answer();
    await waitFor(() => fs.readdirSync(s.cache, { recursive: true }).some((f) => String(f).endsWith('.txt')), 'інструмент допрацював після обриву');
    await new Promise((ok) => setTimeout(ok, 300));
    assert.doesNotMatch(r.out.stdout, /"reminded"/);
    assert.equal(await ask(url, CHATGPT), noticeText('chatgpt'));
  } finally {
    await r.stop();
  }
});

test('HTTP: tools/list, на який сервер відповів відмовою, не рахується', async () => {
  const s = site();
  const r = await s.start();
  const url = `${r.base}/mcp/${s.keys[0]}`;
  try {
    s.addGuide('forma');
    await (await connect(url, CHATGPT)).close();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Protocol-Version': '1999-01-01' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 400);
    await res.text();
    assert.equal(await ask(url, CHATGPT), noticeText('chatgpt'));
  } finally {
    await r.stop();
  }
});

test('HTTP: файл стану недоступний чи пошкоджений — відповіді є, нагадувань немає, причина — в журналі сервера', async () => {
  for (const [spoil, reason] of [[(f) => fs.mkdirSync(f), /не прочитано/], [(f) => fs.writeFileSync(f, '{"keys":'), /пошкоджено/]]) {
    const s = site();
    spoil(s.stateFile);
    const r = await s.start();
    const url = `${r.base}/mcp/${s.keys[0]}`;
    try {
      const c = await connect(url, CHATGPT, { list: true });
      assert.ok(!(await c.callTool({ name: 'service_status', arguments: {} })).isError);
      await c.close();
      assert.equal(await ask(url, CHATGPT), null);
      await waitFor(() => reason.test(r.out.stderr), 'причина в журналі сервера');
      assert.ok(!r.out.stderr.includes(s.keys[0]));
    } finally {
      await r.stop();
    }
  }
});

test('журнал звернень вимкнено — нагадування працює: стан окремий', async () => {
  const s = site({ extra: { RADA_ACCESS_LOG: 'off' } });
  const r = await s.start();
  try {
    s.addGuide('forma');
    assert.equal(await ask(`${r.base}/mcp/${s.keys[0]}`, CLAUDE), noticeText('claude'));
    assert.equal(r.out.stdout, '');
  } finally {
    await r.stop();
  }
});

test('спільний секрет, відкрита адреса і stdio — без нагадувань і без файла стану', async () => {
  const shared = site({ extra: { RADA_MCP_SECRET: 'shared-s3cr3t' } });
  let r = await shared.start();
  try {
    await refresh(`${r.base}/mcp/shared-s3cr3t`, CHATGPT);
    shared.addGuide('forma');
    assert.equal(await ask(`${r.base}/mcp/shared-s3cr3t`, CHATGPT), null);
    assert.deepEqual(Object.keys(shared.state().keys), ['k1'], 'секрету в стані немає');
  } finally {
    await r.stop();
  }
  const open = site({ keys: [] });
  r = await open.start();
  try {
    await refresh(`${r.base}/mcp`, CHATGPT);
    open.addGuide('forma');
    assert.equal(await ask(`${r.base}/mcp`, CHATGPT), null);
    assert.equal(fs.existsSync(open.stateFile), false);
  } finally {
    await r.stop();
  }
  const local = site();
  const c = new Client({ name: CHATGPT, version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: local.env }));
  await c.listTools();
  local.addGuide('forma');
  assert.deepEqual(noticesOf(await c.callTool({ name: 'service_status', arguments: {} })), []);
  await c.close();
  assert.equal(fs.existsSync(local.stateFile), false);
});
