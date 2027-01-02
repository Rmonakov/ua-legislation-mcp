// Портал Ради віддав порожню відповідь або відіслав на чужу адресу замість тексту акта (#303, пункт 5): сервер цього не зберігає й не видає за текст.
// Без мережі: імітація порталу (test/fake-rada.js); акти вигадані.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { safeName } from '../src/format.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { RadaClient } from '../src/rada-client.js';
import { Copies } from '../src/saved-copy.js';
import { createMcpServer } from '../src/server.js';
import { stampFiles, startClock, stopClock } from './clock.js';
import { startFakeRada } from './fake-rada.js';
import { ACT } from './four-tools.js';

const DAY = 864e5;
const OLD_ED = '20230101';
const ED = '20250101';
const NEXT_ED = '20270601'; // майбутня редакція
const ORDER = '910-2020-п';
const A = '921-2021-п';
const ORDER_REF = 'Порядку ведення вигаданого реєстру, затвердженого постановою Кабінету Міністрів України від 1 лютого 2020 р. № 10';
const A_REF = 'постанови Кабінету Міністрів України від 5 березня 2021 р. № 21 «Вигадане питання 21»';
const A_TEXT = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 5 березня 2021 р. № 21', 'Вигадане питання 21', `1. Записи вносять відповідно до пункту 3 ${ORDER_REF}.`, '2. Записи зберігають рік.'].join('\n');
const card = (nreg, title, orgdat, orgnum, eds) => ({ nreg, nazva: title, status: 5, orgdat, orgnum, poddat: Number(ED), types: '2', org: 2, eds: eds.map((d) => ({ datred: Number(d), pidstava: '1-2024-п', size: 100 })) });
const makeActs = () => ({
  [ORDER]: { card: { ...card(ORDER, 'Про затвердження Порядку ведення вигаданого реєстру', 20200201, '10', [ED, NEXT_ED]), types: '2|25' }, texts: { [ED]: ACT, [NEXT_ED]: ACT.replace('щодня', 'щотижня') } },
  [A]: { card: card(A, 'Вигадане питання 21', 20210305, '21', [OLD_ED, ED]), texts: { [OLD_ED]: A_TEXT.replace('рік', 'місяць'), [ED]: A_TEXT } },
});
const docsOf = (acts) => Object.values(acts).map(({ card: c }, i) => `${i + 1}\t${c.nreg}\t${c.nazva}\t${c.status}\t${c.types}\t2:${c.orgdat}:${c.orgnum}\t\t1\t${c.poddat}`).join('\r\n');
const textPath = (nreg, ed = ED) => `/laws/show/${nreg}/ed${ed}.txt`;

const away = (body) => ({ status: 302, headers: { Location: 'https://example.org/' }, body });
/** Чим портал може відповісти замість тексту й що про це каже сервер. */
const EMPTY = /Портал повернув порожню відповідь замість тексту документа/u;
const NO_TEXT = [
  ['нічого', { status: 200, body: '' }, EMPTY],
  ['самі пробіли', { status: 200, body: ' \r\n\t\u00a0\n' }, EMPTY],
  ['лише позначка кодування', { status: 200, body: '\ufeff' }, EMPTY],
  ['чужа адреса, порожня відповідь', away(''), EMPTY],
  ['чужа адреса', away('Found. Redirecting to https://example.org/'), /Портал не віддав тексту документа \(перенаправив на іншу адресу\)/u],
  ['чужа адреса зі сторінкою', away('<html><head><title>302 Found</title></head><body>Found</body></html>'), /Портал не віддав тексту документа \(перенаправив на іншу адресу\)/u],
];
/** Так сервер каже, коли елемента чи документа справді немає: з порожнього тексту цього не видно. */
const FALSE = /: НЕМАЄ|[Уу] тексті немає: |Наявні: немає|немає такого елемента|немає в редакції: \d|елемента в редакції немає|[Ее]лемент[^\n]{0,30} не знайдено/u;
const PAGE = { status: 200, body: '<html><body>Технічні роботи</body></html>' };

let fake;
let tmp;
before(async () => {
  stopClock('2027-01-02T12:00:00+02:00');
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-empty-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  startClock();
});
beforeEach(() => {
  const acts = makeActs();
  Object.assign(fake.state, { fail: {}, down: 0, acts, docTxt: docsOf(acts), linksCsv: 'from,to,typ,vid\n2,1,p,6' });
  fake.requests.length = 0;
});

const paths = () => fake.requests.map((r) => r.path);
const textOf = (r) => r.content.map((c) => c.text).join('\n');
/** Портал віддає answer замість тексту на кожен запит; nregs — на тексти яких актів. */
const instead = (answer, ...nregs) => {
  for (const nreg of nregs) for (const ed of Object.keys(fake.state.acts[nreg].texts)) fake.state.fail[textPath(nreg, ed)] = Array(9).fill(answer);
};

/** saved — акти, картку й текст яких уже збережено; blank — ті з них, чий збережений текст порожній (так зберігала давніша версія сервера); stale — чиї картки прострочено. */
async function world({ saved = [], blank = [], stale = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir }));
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  await index.ensure();
  await links.ensure();
  await client.getUpdates();
  await client.getDicts();
  for (const nreg of [...saved, ...blank]) await client.getText(nreg);
  stampFiles(dir);
  const file = (nreg, ed = ED) => path.join(dir, 'texts', `${safeName(nreg)}@${ed}.txt`);
  for (const nreg of blank) fs.writeFileSync(file(nreg), ' \r\n');
  for (const nreg of stale) fs.utimesSync(path.join(dir, 'cards', `${safeName(nreg)}.json`), new Date(Date.now() - 2 * DAY), new Date(Date.now() - 2 * DAY));
  const server = createMcpServer({ client, index, links, compat: true });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  fake.requests.length = 0;
  return { dir, client, file, call: (name, args) => mcp.callTool({ name, arguments: args }) };
}

// ─── Не зберігаємо й не видаємо за текст ───────────────────────────────────

for (const [name, answer, reason] of NO_TEXT) {
  test(`замість тексту портал повернув: ${name} — чітка відмова, у кеші нічого, наступний виклик просить знову`, async () => {
    const s = await world();
    instead(answer, A);
    for (const args of [{ nreg: A }, { nreg: A, element: 'пункт 2' }, { nreg: A, find: 'записи' }]) {
      fake.requests.length = 0;
      const r = await s.call('get_act_text', args);
      const text = textOf(r);
      assert.equal(r.isError, true, text);
      assert.match(text, reason);
      assert.match(text, /Це не означає, що акта чи редакції немає/u);
      assert.match(text, /https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/921-2021-п\/ed20250101/u, 'посилання для людини');
      assert.doesNotMatch(text, FALSE);
      assert.equal(paths().filter((p) => p === textPath(A)).length, 1, 'один запит тексту, без повтору');
      assert.equal(fs.existsSync(s.file(A)), false);
    }
    fake.state.fail = {};
    assert.match(textOf(await s.call('get_act_text', { nreg: A })), /Записи зберігають рік/u);
  });
}

const TOOLS = {
  get_act_text: { nreg: ORDER, element: 'пункт 3' },
  fetch: { id: ORDER },
  check_references: { text: `Відповідно до пункту 3 ${ORDER_REF} та пункту 1 ${A_REF} ведуть записи.` },
  check_amendments: { text: `1. Внести до ${ORDER_REF} такі зміни:\n1) пункт 3 виключити.\n2. Внести до ${A_REF} такі зміни:\n1) пункт 2 виключити.` },
  make_comparison_table: { text: `1. Внести до ${ORDER_REF} такі зміни:\n1) пункт 3 виключити.` },
  check_amendment_effects: { text: `1. Внести до ${ORDER_REF} такі зміни:\n1) пункт 3 виключити.` },
  check_project: { text: `1. Внести до ${ORDER_REF} такі зміни:\n1) пункт 3 виключити.` },
  draft_amendments: { nreg: ORDER, changes: [{ element: 'пункт 3', text: '3. Пасічник веде журнал щодня.' }] },
};
for (const [tool, args] of Object.entries(TOOLS)) {
  test(`${tool}: порожні відповіді на всі тексти — названо причину, «немає» не кажемо, запитів стільки, як за сторінки сайту замість тексту`, async () => {
    const asked = async (answer) => {
      const s = await world();
      instead(answer, ORDER, A);
      const text = textOf(await s.call(tool, args));
      assert.deepEqual(fs.existsSync(path.join(s.dir, 'texts')) ? fs.readdirSync(path.join(s.dir, 'texts')) : [], []);
      return { text, requests: paths() };
    };
    const page = await asked(PAGE);
    const empty = await asked({ status: 200, body: '' });
    assert.match(empty.text, /[Пп]ортал(?: Ради)? повернув порожню відповідь/u);
    assert.doesNotMatch(empty.text, FALSE);
    assert.deepEqual(empty.requests, page.requests);
  });
}

test('check_amendment_effects: порожній текст пов\'язаного акта — «не вдалося перевірити», а не «посилань немає»', async () => {
  const s = await world({ saved: [ORDER] });
  const args = TOOLS.check_amendment_effects;
  instead({ status: 200, body: '' }, A);
  const text = textOf(await s.call('check_amendment_effects', args));
  assert.match(text, /переглянуто 0 з 1/u);
  assert.match(text, /Це не означає, що посилань немає/u);
  assert.match(text, /921-2021-п — не вдалося отримати текст: Портал повернув порожню відповідь/u);
  fake.state.fail = {};
  assert.match(textOf(await s.call('check_amendment_effects', args)), /Знайдено посилань на них: 1/u, 'зі справжнім текстом посилання знайдено');
});

// ─── Збережений текст цієї редакції є ──────────────────────────────────────

/** Текст майбутньої редакції збережено позавчора, і картка каже, що перед нею щось змінилося: сервер просить свіжий. own — змінено саме цю редакцію. */
async function aged({ own }) {
  const s = await world();
  await s.call('get_act_text', { nreg: ORDER, edition: NEXT_ED });
  const meta = `${s.file(ORDER, NEXT_ED)}.meta.json`;
  const was = JSON.parse(fs.readFileSync(meta, 'utf8'));
  fs.writeFileSync(meta, JSON.stringify({ ...was, savedAt: new Date(Date.now() - 30 * DAY).toISOString(), ...(own && { own: 'інша підстава:1' }) }));
  fake.requests.length = 0;
  return s;
}

for (const [name, answer, reason] of NO_TEXT) {
  test(`збережений текст цієї редакції є, а замість свіжого — ${name}: збережений із позначкою й причиною, один запит, файл цілий`, async () => {
    const s = await aged({ own: false });
    instead(answer, ORDER);
    const r = await s.call('get_act_text', { nreg: ORDER, edition: NEXT_ED });
    const text = textOf(r);
    assert.ok(!r.isError, text);
    assert.match(text, /щотижня/u);
    assert.match(text, /свіжого тексту цієї редакції отримати не вдалося/u);
    assert.match(text, reason);
    assert.match(text, /збережений 03\.12\.2026/u);
    await s.call('get_act_text', { nreg: ORDER, edition: NEXT_ED });
    assert.deepEqual(paths(), [textPath(ORDER, NEXT_ED)], 'пів години вдруге не просимо — як і за сторінки сайту замість тексту');
    assert.match(fs.readFileSync(s.file(ORDER, NEXT_ED), 'utf8'), /щотижня/u);
  });
}

test('картка показує, що редакцію змінено, а замість свіжого тексту — порожньо: старого за чинне не видаємо, причину названо', async () => {
  const s = await aged({ own: true });
  instead({ status: 200, body: '' }, ORDER);
  const r = await s.call('get_act_text', { nreg: ORDER, edition: NEXT_ED });
  assert.equal(r.isError, true);
  assert.match(textOf(r), EMPTY);
  assert.doesNotMatch(textOf(r), /щотижня/u);
});

test('майбутню редакцію портал віддав порожньою: елемент у ній не «виключено» — «не вдалося перевірити»', async () => {
  const s = await world({ saved: [ORDER] });
  fake.state.fail[textPath(ORDER, NEXT_ED)] = [{ status: 200, body: '' }];
  const text = textOf(await s.call('get_act_text', { nreg: ORDER, element: 'пункт 3' }));
  assert.match(text, /не вдалося перевірити \(Портал повернув порожню відповідь замість тексту документа\.?\)/u);
  assert.doesNotMatch(text, FALSE);
});

// ─── Порожній текст уже лежить у кеші ──────────────────────────────────────

test('порожній текст у кеші — не збережений: просимо в порталу, і справжній стає на його місце', async () => {
  const s = await world({ blank: [A] });
  assert.equal(s.client.hasText(A, ED), false);
  assert.equal(s.client.hasCurrentText(A, ED), false, 'і збирання запасу просить його знову');
  assert.match(textOf(await s.call('get_act_text', { nreg: A, element: 'пункт 2' })), /Записи зберігають рік/u);
  assert.deepEqual(paths(), [textPath(A)]);
  assert.equal(fs.readFileSync(s.file(A), 'utf8'), A_TEXT);
  assert.deepEqual([s.client.hasText(A, ED), s.client.hasCurrentText(A, ED)], [true, true]);
  await s.call('get_act_text', { nreg: A });
  assert.equal(paths().length, 1, 'далі — з кешу');
});

test('порожній текст у кеші: тисячі пробілів за текст не видаємо; короткий справжній текст — текст; тека з такою назвою — ні', async () => {
  const s = await world({ blank: [A] });
  fs.writeFileSync(s.file(A), ' '.repeat(9000));
  assert.match(textOf(await s.call('get_act_text', { nreg: A })), /Записи зберігають рік/u);
  assert.deepEqual(paths(), [textPath(A)]);
  fs.writeFileSync(s.file(A), '1. Скасувати.');
  assert.equal(s.client.hasText(A, ED), true);
  fs.rmSync(s.file(A));
  fs.mkdirSync(s.file(A));
  assert.equal(s.client.hasText(A, ED), false);
});

test('збій порталу, а в кеші порожній текст чинної редакції: відмова «збереженого тексту немає», а не порожня копія', async () => {
  const s = await world({ blank: [A], stale: [A] });
  fake.state.down = 503;
  const r = await s.call('get_act_text', { nreg: A });
  assert.equal(r.isError, true, textOf(r));
  assert.match(textOf(r), /[Зз]береженого тексту поточної редакції на сервері немає/u);
});

test('збій порталу, порожній текст чинної редакції, а попередня збережена: показуємо попередню під її позначкою', async () => {
  const s = await world({ saved: [A] });
  await s.call('get_act_text', { nreg: A, edition: OLD_ED });
  fs.writeFileSync(s.file(A), '');
  fs.utimesSync(path.join(s.dir, 'cards', `${safeName(A)}.json`), new Date(Date.now() - 2 * DAY), new Date(Date.now() - 2 * DAY));
  fake.state.down = 503;
  const text = textOf(await s.call('get_act_text', { nreg: A }));
  assert.match(text, /Записи зберігають місяць/u);
  assert.match(text, /01\.01\.2023/u);
});

test('картки в кеші немає, портал не відповідає: запис переліку з порожнім текстом копією не стає; порожній файл новішої редакції — доказ, що вона є', async () => {
  const s = await world({ saved: [A] });
  fs.rmSync(path.join(s.dir, 'cards', `${safeName(A)}.json`));
  fake.state.down = 503;
  const listed = () => s.client.getCard(A, { copies: new Copies({ listed: true }) });
  assert.equal((await listed()).savedCopy.listed, true, 'зі справжнім текстом — показуємо');
  fs.writeFileSync(s.file(A, '20261201'), '');
  await assert.rejects(listed(), /./u, 'була новіша редакція, хоч її тексту й немає');
  fs.rmSync(s.file(A, '20261201'));
  fs.writeFileSync(s.file(A), '');
  await assert.rejects(listed(), /./u);
});

test('стан порталу: замість тексту прийшло порожнє — це помилка на текстах, а не успішна відповідь', async () => {
  const s = await world();
  const noted = [];
  s.client.onPortal = (x) => noted.push(x);
  instead({ status: 200, body: '' }, A);
  await s.call('get_act_text', { nreg: A });
  assert.deepEqual(noted, [{ kind: 'card', ok: true, code: null }, { kind: 'text', ok: false, code: 'format' }]);
  const { card: cards, text: texts } = s.client.portalState();
  assert.deepEqual([cards.error, texts.error, texts.okAt], ['', 'порожня відповідь замість тексту', 0]);
  assert.match(textOf(await s.call('service_status', {})), /порожня відповідь замість тексту/u);
});
