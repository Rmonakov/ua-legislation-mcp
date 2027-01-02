// Портал Ради мовчить 20 секунд — людина одразу дістає збережену копію, а запит доходить у фоні (#303).
// Без мережі: імітація порталу (test/fake-rada.js) відповідає через стільки секунд, скільки сказано; час — підставний (virtualClock). Акти вигадані.
// Числа (20 секунд, 120 секунд, один повтор) написано тут словами рішення власника від 02.01.2027, а не взято з коду: зміна в коді має зупинити тест.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { safeName } from '../src/format.js';
import { IndexStore } from '../src/index-store.js';
import { runWithKey } from '../src/request-context.js';
import { Copies } from '../src/saved-copy.js';
import { LinksStore } from '../src/links.js';
import { RadaClient } from '../src/rada-client.js';
import { createMcpServer } from '../src/server.js';
import { startFakeRada } from './fake-rada.js';
import { stampFiles, virtualClock } from './clock.js';
import { ACT } from './four-tools.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'bin', 'cli.js');
const SEC = 1000;
const DAY = 864e5;
const PACE = 6 * SEC;
const SLOW = 'Портал Ради не відповів за 20 секунд';
const ED = '20250101';
const NEXT_ED = '20270601'; // майбутня редакція
const ORDER = '910-2020-п';
const other = (k) => `${900 + k}-2021-п`;
const [A, B, C] = [21, 22, 23].map(other);
const cardPath = (nreg) => `/laws/card/${nreg}.json`;
const textPath = (nreg, ed = ED) => `/laws/show/${nreg}/ed${ed}.txt`;
const ORDER_REF = 'Порядку ведення вигаданого реєстру, затвердженого постановою Кабінету Міністрів України від 1 лютого 2020 р. № 10';
const otherText = (k) => ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', `від 5 березня 2021 р. № ${k}`, `Вигадане питання ${k}`, `1. Записи вносять відповідно до пункту 3 ${ORDER_REF}.`, '2. Записи зберігають рік.'].join('\n');
const card = (nreg, title, orgdat, orgnum, eds = [ED]) => ({ nreg, nazva: title, status: 5, orgdat, orgnum, poddat: Number(ED), types: '2', org: 2, eds: eds.map((d) => ({ datred: Number(d), pidstava: '1-2024-п', size: 100 })) });
const makeActs = () => ({
  [ORDER]: { card: { ...card(ORDER, 'Про затвердження Порядку ведення вигаданого реєстру', 20200201, '10', [ED, NEXT_ED]), types: '2|25' }, texts: { [ED]: ACT, [NEXT_ED]: ACT.replace('щодня', 'щотижня') } },
  ...Object.fromEntries([21, 22, 23].map((k) => [other(k), { card: card(other(k), `Вигадане питання ${k}`, 20210305, String(k)), texts: { [ED]: otherText(k) } }])),
});
const docsOf = (acts) => Object.keys(acts).map((nreg, i) => `${i + 1}\t${nreg}\t${acts[nreg].card.nazva}\t${acts[nreg].card.status}\t${acts[nreg].card.types}\t2:${acts[nreg].card.orgdat}:${acts[nreg].card.orgnum}\t\t1\t${acts[nreg].card.poddat}`).join('\r\n');

/** Портал мовчить: запит дійшов, відповіді немає, через 120 секунд сервер перестає чекати. */
const MUTE = { after: 120, status: 'timeout' };
const late = (after, status) => ({ after, ...(status && { status }) });

let fake;
let tmp;
let clock;
before(async () => {
  fake = await startFakeRada({ gzip: false }); // розпакування йде повз цикл подій, і підставний годинник його не побачив би
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-slow-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  const acts = makeActs();
  Object.assign(fake.state, { fail: {}, down: 0, hold: {}, acts, docTxt: docsOf(acts), linksCsv: 'from,to,typ,vid\n' });
  fake.requests.length = 0;
  clock = virtualClock('2026-12-28T12:00:00+02:00', { busy: fake.busy });
});
afterEach(async () => {
  await clock.drain(); // тест міг впасти посеред запиту: з'єднання з імітацією одне, і наступний тест чекав би на нього
  clock.stop();
});

const paths = () => fake.requests.map((r) => r.path);
const textOf = (r) => r.content.map((c) => c.text).join('\n');
const logOf = (dir) => fs.readFileSync(path.join(dir, 'portal-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

/**
 * Сервер, який уже працював: saved — акти, картку й текст яких збережено позавчора (картки прострочені, крім fresh); bare — ті з них, від яких лишилася тільки
 * картка; dicts — скільки днів довідникам. Пауза між запитами — звичайна, 6 секунд; до першого запиту тесту вона вже минула.
 */
async function world({ saved = [], fresh = [], bare = [], dicts = 0, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '6', RADA_CACHE_DIR: dir, ...env }));
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const got = await clock.timed(async () => {
    await index.ensure();
    await links.ensure();
    await client.getUpdates();
    await client.getDicts();
    for (const nreg of saved) await client.getText(nreg);
  });
  assert.equal(got.error, undefined);
  await clock.pass(60 * SEC);
  stampFiles(dir);
  for (const nreg of bare) fs.rmSync(path.join(dir, 'texts', `${safeName(nreg)}@${ED}.txt`));
  const aged = (file, days) => fs.utimesSync(file, new Date(Date.now() - days * DAY), new Date(Date.now() - days * DAY));
  for (const nreg of saved) if (!fresh.includes(nreg)) aged(path.join(dir, 'cards', `${safeName(nreg)}.json`), 2);
  if (dicts) for (const f of fs.readdirSync(path.join(dir, 'dicts'))) aged(path.join(dir, 'dicts', f), dicts);
  client._memo.clear(); // ніби сервер щойно запустили
  const server = createMcpServer({ client, index, links, compat: true });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  fake.requests.length = 0;
  const call = (name, args) => mcp.callTool({ name, arguments: args }, undefined, { timeout: 3600 * SEC });
  return { dir, client, index, links, call, timed: (name, args) => clock.timed(() => call(name, args)), close: () => mcp.close() };
}

const mute = (...list) => { for (const p of list) fake.state.fail[p] = [MUTE, MUTE, MUTE, MUTE]; };
const number = (nreg) => Number(nreg.slice(0, 3)) - 900;
const byNumber = (nreg) => `постанови Кабінету Міністрів України від 5 березня 2021 р. № ${number(nreg)} «Вигадане питання ${number(nreg)}»`;
const mentions = (...acts) => acts.map((n) => `Відповідно до пункту 1 ${byNumber(n)} ведуть записи.`).join('\n');
const changesTo = (...acts) => acts.map((n, i) => `${i + 1}. Внести до ${byNumber(n)} такі зміни:\n1) пункт 2 виключити.`).join('\n');
const PROJECT = `1. Внести до ${ORDER_REF} такі зміни:\n1) пункт 3 виключити.`;
const linkTo = (...acts) => { fake.state.linksCsv = ['from,to,typ,vid', ...acts.map((n) => `${Object.keys(fake.state.acts).indexOf(n) + 1},1,p,6`)].join('\n'); };
/** Порада повторити зараз: після неї асистент викликав би ще раз і дістав би той самий звіт (як у test/outage-advice.test.js). */
const NOW = /ще раз|продовжиться|[Пп]овторіть (?:перевірку|виклик|запит)(?! пізніше)|[ву] цьому виклику|цього виклику|не більше одного документа/u;
/** Портал лише повільний: що він не працює, ми не знаємо — і не кажемо. */
const DEAD = /не відповідає|запрацює|[Зз]бій|Немає зв'язку/u;

// ─── Копія — на 20-й секунді ───────────────────────────────────────────────

const ONE_ACT = [
  ['get_act_card', { nreg: A }],
  ['get_act_text', { nreg: A }],
  ['get_act_text', { nreg: A, element: 'пункт 2' }],
  ['get_act_text', { nreg: A, edition: ED }],
  ['fetch', { id: A }],
  ['check_act_editions', { acts: [{ nreg: A, edition: ED }] }],
];
for (const [tool, args] of ONE_ACT) {
  test(`${tool} ${JSON.stringify(args)}: портал мовчить — збережена копія рівно на 20-й секунді, один запит`, async () => {
    const s = await world({ saved: [A] });
    mute(cardPath(A));
    const { value, ms } = await s.timed(tool, args);
    const text = textOf(value);
    assert.equal(ms, 20 * SEC, text);
    assert.match(text, new RegExp(SLOW, 'u'));
    assert.match(text, /26\.12\.2026/u, 'від якої дати копія');
    assert.match(text, new RegExp(`laws/show/${encodeURI(A)}|laws/show/${A}`, 'u'));
    assert.doesNotMatch(text, DEAD);
    await clock.drain();
    assert.deepEqual(paths(), [cardPath(A)], 'мовчання — не помилка: запит один, як і раніше');
  });
}

test('зберегли й картку, й текст, а текст міг змінитися: мовчить запит на текст — через 20 секунд старий текст із позначкою', async () => {
  const s = await world({ saved: [ORDER], fresh: [ORDER] });
  const args = { nreg: ORDER, edition: NEXT_ED };
  await s.timed('get_act_text', args);
  const meta = path.join(s.dir, 'texts', `${safeName(ORDER)}@${NEXT_ED}.txt.meta.json`);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), savedAt: '2026-12-10T10:00:00.000Z' }));
  await clock.pass(60 * SEC);
  fake.requests.length = 0;
  fake.state.fail[textPath(ORDER, NEXT_ED)] = [late(30)];
  const slow = await s.timed('get_act_text', args);
  assert.equal(slow.ms, 20 * SEC);
  assert.match(textOf(slow.value), new RegExp(SLOW, 'iu'));
  assert.match(textOf(slow.value), /10\.12\.2026/u);
  await clock.drain();
  const fresh = await s.timed('get_act_text', args);
  assert.deepEqual([fresh.ms, paths()], [0, [textPath(ORDER, NEXT_ED)]], 'свіжий текст дійшов у фоні');
  assert.doesNotMatch(textOf(fresh.value), /10\.12\.2026|не відповів/u);
});

test('довідники давні, портал мовчить на картці: картка з назвами органів — теж через 20 секунд, довідників не просимо', async () => {
  const s = await world({ saved: [A], dicts: 31 });
  const dicts = ['typ', 'organs', 'pubs'].map((d) => `/ogd/zak/laws/data/csv/${d}.txt`);
  mute(cardPath(A), ...dicts);
  const { value, ms } = await s.timed('get_act_card', { nreg: A });
  assert.equal(ms, 20 * SEC);
  assert.match(textOf(value), /Кабінет Міністрів/u);
  await clock.drain();
  assert.deepEqual(paths(), [cardPath(A)]);
});

test('мовчить лише довідник: картка — через 20 секунд із давніми назвами, свіжий довідник доходить у фоні', async () => {
  const s = await world({ saved: [A], fresh: [A], dicts: 31 });
  const file = '/ogd/zak/laws/data/csv/typ.txt';
  fake.state.fail[file] = [late(40)];
  const first = await s.timed('get_act_card', { nreg: A });
  assert.equal(first.ms, 20 * SEC);
  assert.match(textOf(first.value), /Постанова/iu);
  await clock.drain();
  const asked = paths();
  assert.equal(asked.filter((p) => p === file).length, 1);
  await s.timed('get_act_card', { nreg: A });
  assert.deepEqual(paths(), asked, 'наступний виклик довідників уже не просить');
});

// ─── Запит доходить у фоні ─────────────────────────────────────────────────

test('портал відповів на 30-й секунді: свіжа картка — у кеші, наступний виклик її бере без запиту й без позначки', async () => {
  const s = await world({ saved: [A] });
  fake.state.acts[A].card.nazva = 'Оновлена назва';
  fake.state.fail[cardPath(A)] = [late(30)];
  const first = await s.timed('get_act_card', { nreg: A });
  assert.equal(first.ms, 20 * SEC);
  assert.doesNotMatch(textOf(first.value), /Оновлена назва/u);
  await clock.drain();
  const second = await s.timed('get_act_card', { nreg: A });
  assert.deepEqual([second.ms, paths()], [0, [cardPath(A)]]);
  assert.match(textOf(second.value), /Оновлена назва/u);
  assert.doesNotMatch(textOf(second.value), /копі/iu);
});

for (const sec of [60, 119]) {
  test(`504 через ${sec} с: копія — на 20-й секунді, а єдиний повтор іде у фоні й приносить свіжу картку`, async () => {
    const s = await world({ saved: [A] });
    fake.state.fail[cardPath(A)] = [late(sec, 504)];
    assert.equal((await s.timed('get_act_card', { nreg: A })).ms, 20 * SEC);
    await clock.drain();
    assert.deepEqual(paths(), [cardPath(A), cardPath(A)]);
    assert.ok(fake.requests[1].at - fake.requests[0].at >= sec * SEC);
    const again = await s.timed('get_act_card', { nreg: A });
    assert.deepEqual([again.ms, paths().length], [0, 2]);
    assert.doesNotMatch(textOf(again.value), /копі/iu);
  });
}

test('504 і на повтор: більше двох запитів не робимо, а помилка у фоні нікого не зачіпає', async () => {
  const s = await world({ saved: [A] });
  fake.state.fail[cardPath(A)] = [late(60, 504), late(60, 504), late(60, 504)];
  await s.timed('get_act_card', { nreg: A });
  await clock.drain();
  assert.equal(paths().length, 2);
  assert.ok(fake.requests[1].at - fake.requests[0].at >= PACE);
});

test('504 через 2 с: усе як раніше — повтор через паузу, на 8-й секунді копія з поясненням про збій', async () => {
  const s = await world({ saved: [A] });
  fake.state.fail[cardPath(A)] = [late(2, 504), late(2, 504)];
  const { value, ms } = await s.timed('get_act_card', { nreg: A });
  assert.deepEqual([ms, paths().length], [8 * SEC, 2]);
  assert.match(textOf(value), /^Портал Ради зараз не відповідає\. Це збережена копія/u);
});

for (const [tool, args] of ONE_ACT) {
  test(`${tool} ${JSON.stringify(args)}: відповідь на 19-й секунді — слово в слово та сама, що й миттєва`, async () => {
    const quick = await world({ saved: [A] });
    const expected = textOf((await quick.timed(tool, args)).value);
    fake.requests.length = 0;
    const s = await world({ saved: [A] });
    fake.state.fail[cardPath(A)] = [late(19)];
    const got = await s.timed(tool, args);
    assert.deepEqual([got.ms, textOf(got.value)], [19 * SEC, expected]);
  });
}

test('другий виклик про той самий акт, поки запит триває: збережене — одразу, нового запиту немає', async () => {
  const s = await world({ saved: [A] });
  fake.state.fail[cardPath(A)] = [late(100)];
  const [one, two] = await Promise.all([s.timed('get_act_card', { nreg: A }), s.call('get_act_text', { nreg: A })]);
  assert.equal(one.ms, 20 * SEC);
  assert.match(textOf(two), new RegExp(SLOW, 'u'));
  await clock.pass(30 * SEC);
  const third = await s.timed('get_act_card', { nreg: A });
  assert.equal(third.ms, 0);
  assert.match(textOf(third.value), new RegExp(SLOW, 'u'));
  await clock.drain();
  assert.deepEqual(paths(), [cardPath(A)]);
});

// ─── Черга ─────────────────────────────────────────────────────────────────

test('хто стоїть у черзі за завислим запитом, теж дістає свою копію на 20-й секунді; портал відповів — його запит іде своєю чергою', async () => {
  const s = await world({ saved: [A, B] });
  fake.state.fail[cardPath(A)] = [late(50)];
  const [a, b] = await Promise.all([s.timed('get_act_card', { nreg: A }), clock.timed(() => s.call('get_act_card', { nreg: B }))]);
  assert.deepEqual([a.ms, b.ms], [20 * SEC, 20 * SEC]);
  assert.match(textOf(b.value), new RegExp(SLOW, 'u'));
  assert.match(textOf(b.value), /Вигадане питання 22/u);
  await clock.drain();
  assert.deepEqual(paths(), [cardPath(A), cardPath(B)]);
  assert.deepEqual([(await s.timed('get_act_card', { nreg: B })).ms, paths().length], [0, 2], 'свіжа картка вже на сервері');
});

test('портал так і не відповів: запит, на який уже ніхто не чекає і який ще не пішов, не надсилаємо — черги з покинутих запитів немає', async () => {
  const s = await world({ saved: [A, B] });
  mute(cardPath(A), cardPath(B));
  await Promise.all([s.timed('get_act_card', { nreg: A }), s.call('get_act_card', { nreg: B })]);
  const c = clock.timed(() => s.call('get_act_card', { nreg: C })); // копії немає: чекає, скільки треба
  const got = await c;
  assert.equal(got.ms, 100 * SEC, 'одразу після завислого запиту, а не ще через дві хвилини');
  assert.match(textOf(got.value), /Вигадане питання 23/u);
  assert.deepEqual(paths(), [cardPath(A), cardPath(C)]);
});

test('час у черзі — не мовчання: портал відповідає на кожен запит за 15 секунд, третій у черзі чекає 45 і дістає свіже', async () => {
  const s = await world({ saved: [A, B, C] });
  for (const n of [A, B, C]) fake.state.fail[cardPath(n)] = [late(15)];
  const got = await clock.timed(() => Promise.all([A, B, C].map((nreg) => s.call('get_act_card', { nreg }))));
  assert.equal(got.ms, 45 * SEC);
  for (const r of got.value) assert.doesNotMatch(textOf(r), /копі|не відповів/iu);
  assert.deepEqual(paths(), [A, B, C].map(cardPath));
});

test('get_act_text з елементом: тексту майбутньої редакції на сервері немає, а портал мовчить — «не вдалося перевірити» і коли повторити', async () => {
  const s = await world({ saved: [ORDER] });
  mute(cardPath(ORDER));
  const { value, ms } = await s.timed('get_act_text', { nreg: ORDER, element: 'пункт 3' });
  const text = textOf(value);
  assert.equal(ms, 20 * SEC, text);
  assert.match(text, /не вдалося перевірити \(Портал Ради не відповів за 20 секунд\. Збереженого тексту цієї редакції на сервері немає\.?\)\. Не робіть висновку щодо цієї редакції без перевірки: повторіть запит пізніше, за кілька хвилин\./u);
  assert.doesNotMatch(text, DEAD);
  await clock.drain();
  assert.deepEqual(paths(), [cardPath(ORDER)]);
});

test('великий файл, який портал віддає цілу хвилину, — не мовчання: людина в черзі за ним чекає свіжого', async () => {
  const s = await world({ saved: [A] });
  const file = '/ogd/zak/laws/data/csv/doc.txt';
  fake.state.fail[file] = [{ drip: 60 }];
  const big = s.client._get(file);
  const { value, ms } = await s.timed('get_act_card', { nreg: A });
  assert.equal(ms, 60 * SEC);
  assert.doesNotMatch(textOf(value), /копі|не відповів/iu);
  assert.equal((await big).status, 200);
});

test('інша людина просить той самий акт, що стоїть у кінці чужої черги: чекає у своїй, а зайвого запиту однаково немає', async () => {
  const s = await world({ saved: [A] });
  for (const n of [A, B, C, ORDER]) fake.state.fail[cardPath(n)] = [late(15)];
  const ask = (key, nreg) => clock.timed(() => runWithKey(key, () => s.client.getCard(nreg, { copies: new Copies() })));
  const all = [A, B, C, ORDER].map((n) => ask('перший', n)); // остання в черзі першого — ORDER
  const other = await ask('другий', ORDER);
  assert.equal(other.ms, 45 * SEC, 'після двох чужих запитів, а не після трьох');
  const first = await Promise.all(all);
  assert.deepEqual(first.map((r) => r.value.nreg), [A, B, C, ORDER]);
  assert.equal(first[3].ms, 45 * SEC, 'відповідь на той самий акт — одна на всіх');
  await clock.drain();
  assert.deepEqual(paths(), [A, B, ORDER, C].map(cardPath));
});

test('двоє чекають на той самий акт, а портал віддав 504: повтор один і стоїть у чергах обох; у довжині черги він рахується раз', async () => {
  const s = await world();
  fake.state.fail[cardPath(A)] = [late(15, 504)];
  const ask = (key, nreg) => runWithKey(key, () => s.client.getCard(nreg, { copies: new Copies() }));
  const all = [...[A, B, C, ORDER].map((n) => ask('перший', n)), ask('другий', A)];
  await clock.pass(10 * SEC);
  assert.equal(s.client.queueLength(), 3, 'A — у дорозі, у черзі B, C і ORDER');
  await clock.pass(6 * SEC); // 504 прийшло, B уже відповів, C чекає паузи
  assert.equal(s.client.queueLength(), 2, 'ORDER і один повтор A, хоч він у чергах обох');
  await clock.drain();
  assert.deepEqual((await Promise.all(all)).map((c) => c.nreg), [A, B, C, ORDER, A]);
  assert.deepEqual(paths(), [A, B, C, A, ORDER].map(cardPath), 'без черги другого повтор ішов би останнім');
});

// ─── Копії показати не можна — чекаємо, як і раніше ────────────────────────

test('копії немає: чекаємо відповіді хоч 90 секунд, а тайм-аут — через 120', async () => {
  const s = await world();
  fake.state.fail[cardPath(A)] = [late(90)];
  const got = await s.timed('get_act_card', { nreg: A });
  assert.equal(got.ms, 90 * SEC);
  assert.doesNotMatch(textOf(got.value), /копі/iu);
  mute(cardPath(B));
  const none = await s.timed('get_act_card', { nreg: B });
  assert.equal(none.ms, 120 * SEC);
  assert.match(textOf(none.value), /Тайм-аут 120 с/u);
});

test('є лише картка, а просять текст: копія картки нічого б не дала, тож чекаємо свіжого', async () => {
  const s = await world({ saved: [A], bare: [A] });
  fake.state.fail[cardPath(A)] = [late(40)];
  const got = await s.timed('get_act_text', { nreg: A });
  assert.equal(got.ms, 40 * SEC);
  assert.match(textOf(got.value), /Записи зберігають рік/u);
  assert.doesNotMatch(textOf(got.value), /копі/iu);
  assert.deepEqual(paths(), [cardPath(A), textPath(A)]);
});

for (const [name, row] of Object.entries({ 'є новіша редакція': { poddat: 20261201, eds: [{ datred: Number(ED) }, { datred: 20261201, pidstava: '1-2026-п' }] }, 'інший статус': { status: 4 } })) {
  test(`перелік документів каже, що ${name}: копії за чинну не видаємо — чекаємо свіжої картки`, async () => {
    const { acts } = fake.state;
    fake.state.docTxt = docsOf({ ...acts, [A]: { card: { ...acts[A].card, ...row } } });
    const s = await world({ saved: [A] });
    Object.assign(acts[A].card, row);
    fake.state.fail[cardPath(A)] = [late(45)];
    const got = await s.timed('get_act_card', { nreg: A });
    assert.equal(got.ms, 45 * SEC, textOf(got.value));
    assert.doesNotMatch(textOf(got.value), /збережена копія/iu);
  });
}

test('картка прострочена, а збережений текст порожній: копією це не є — чекаємо на портал, а не відмовляємо на 20-й секунді', async () => {
  const s = await world({ saved: [A] });
  fs.writeFileSync(path.join(s.dir, 'texts', `${safeName(A)}@${ED}.txt`), ' \r\n');
  fake.state.fail[cardPath(A)] = [late(30)];
  const got = await s.timed('get_act_text', { nreg: A });
  assert.equal(got.ms, 30 * SEC, textOf(got.value));
  assert.match(textOf(got.value), /Записи зберігають рік/u);
  assert.deepEqual(paths(), [cardPath(A), textPath(A)]);
});

test('картка свіжа й показує, що редакцію змінено: старого тексту не показуємо, чекаємо на новий', async () => {
  const s = await world({ saved: [ORDER], fresh: [ORDER] });
  const args = { nreg: ORDER, edition: NEXT_ED };
  await s.timed('get_act_text', args);
  const meta = path.join(s.dir, 'texts', `${safeName(ORDER)}@${NEXT_ED}.txt.meta.json`);
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), own: 'інша підстава:1' }));
  await clock.pass(60 * SEC);
  fake.state.fail[textPath(ORDER, NEXT_ED)] = [late(70)];
  const got = await s.timed('get_act_text', args);
  assert.equal(got.ms, 70 * SEC);
  assert.doesNotMatch(textOf(got.value), /не відповів/u);
});

// ─── Перевірки кількох актів ───────────────────────────────────────────────

const MANY_ACTS = {
  check_references: () => ({ text: mentions(A, B, C) }),
  check_amendments: () => ({ text: changesTo(A, B, C) }),
  make_comparison_table: () => ({ text: changesTo(A, B, C) }),
  check_amendment_effects: () => ({ text: PROJECT }),
  check_project: () => ({ text: `${PROJECT}\n${mentions(A, B, C)}` }),
  draft_amendments: () => ({ nreg: A, changes: [{ element: 'пункт 2', text: '2. Записи зберігають п’ять років.' }] }),
};
for (const [tool, args] of Object.entries(MANY_ACTS)) {
  test(`${tool}: портал замовк на першому акті — решта зі збереженого, весь звіт через 20 секунд, один запит`, async () => {
    linkTo(A, B, C);
    const s = await world({ saved: [ORDER, A, B, C] });
    const acts = [ORDER, A, B, C];
    mute(...acts.map(cardPath), textPath(ORDER, NEXT_ED));
    const { value, ms } = await s.timed(tool, args());
    const text = textOf(value);
    assert.ok(!value.isError, text);
    assert.equal(ms, 20 * SEC, text);
    assert.match(text, new RegExp(SLOW, 'iu'));
    assert.doesNotMatch(text, DEAD);
    assert.doesNotMatch(text, NOW);
    await clock.drain();
    assert.equal(paths().length, 1, paths().join('\n'));
  });
}

for (const tool of ['check_references', 'check_amendments', 'check_project']) {
  test(`${tool}: від решти актів на сервері немає тексту або нічого — так і сказано, з порадою повторити пізніше; нових запитів немає`, async () => {
    const s = await world({ saved: [A, B], bare: [B] });
    mute(...[A, B, C].map(cardPath));
    const { value, ms } = await s.timed(tool, { text: tool === 'check_references' ? mentions(A, B, C) : changesTo(A, B, C) });
    const text = textOf(value);
    assert.equal(ms, 20 * SEC, text);
    assert.match(text, /портал Ради не відповів за 20 секунд/u);
    assert.match(text, /(?:перевірку|виклик) пізніше, за кілька хвилин/u);
    assert.match(text, /[Зз]береженого тексту цієї редакції на сервері немає/u);
    assert.doesNotMatch(text, DEAD);
    assert.doesNotMatch(text, NOW);
    await clock.drain();
    assert.deepEqual(paths(), [cardPath(A)]);
  });
}

test('check_act_editions: акт без збереженої копії питаємо й чекаємо, як і раніше, а збережені — без запиту', async () => {
  const s = await world({ saved: [A, B] });
  mute(cardPath(A), cardPath(B));
  const { value, ms } = await s.timed('check_act_editions', { acts: [A, B, C].map((nreg) => ({ nreg, edition: ED })) });
  assert.equal(ms, 120 * SEC);
  assert.deepEqual(paths(), [cardPath(A), cardPath(C)]);
  assert.match(textOf(value), /за збереженою копією[^\n]*: 2\./u);
  assert.match(textOf(value), /923-2021-п — Вигадане питання 23[^]*Змін немає/u);
});

test('check_act_editions: портал мовчав, а потім відповів — у підсумку справжня причина, а не «портал не відповідає»', async () => {
  const { acts } = fake.state;
  const newer = { poddat: 20261201, eds: [{ datred: Number(ED) }, { datred: 20261201, pidstava: '1-2026-п' }] };
  fake.state.docTxt = docsOf({ ...acts, [B]: { card: { ...acts[B].card, ...newer } } });
  const s = await world({ saved: [A, B] });
  mute(cardPath(A));
  const { value } = await s.timed('check_act_editions', { acts: [A, B, C].map((nreg) => ({ nreg, edition: ED })) });
  const text = textOf(value);
  assert.match(text.split('\n').find((l) => l.startsWith('Перевірено актів')), /не вдалося перевірити, бо портал Ради не відповів за 20 секунд: 1/u);
  assert.doesNotMatch(text, DEAD);
  await clock.drain();
  assert.deepEqual(paths(), [cardPath(A), cardPath(C)]);
});

test('свіжа картка прийшла посеред виклику: до його кінця — та сама копія, новий виклик бере свіжу', async () => {
  const s = await world({ saved: [A] });
  Object.assign(fake.state.acts[A].card, { nazva: 'Оновлена назва' });
  fake.state.fail[cardPath(A)] = [late(25)];
  const copies = new Copies();
  const first = await clock.timed(() => s.client.getCard(A, { copies }));
  assert.equal(first.ms, 20 * SEC);
  await clock.drain();
  assert.equal(s.client.peekCard(A).nazva, 'Оновлена назва');
  for (const c of [s.client.peekCard(A, copies), await s.client.getCard(A, { copies }), (await s.client.getText(A, null, { copies })).card]) {
    assert.deepEqual([c.nazva, Boolean(c.savedCopy)], ['Вигадане питання 21', true]);
  }
  const next = await s.client.getCard(A, { copies: new Copies() });
  assert.deepEqual([next.nazva, next.savedCopy, paths().length], ['Оновлена назва', undefined, 1]);
});

test('без згоди показати позначку (copies) копії не віддаємо: чекаємо відповіді', async () => {
  const s = await world({ saved: [A] });
  fake.state.fail[cardPath(A)] = [late(60)];
  const got = await clock.timed(() => s.client.getCard(A));
  assert.deepEqual([got.ms, got.value.savedCopy], [60 * SEC, undefined]);
});

// ─── Правила порталу, квоти, журнал ────────────────────────────────────────

test('429 у фоні: пауза діє на всіх, як і завжди, — наступний виклик порталу не питає', async () => {
  const s = await world({ saved: [A, B] });
  const trouble = [];
  s.client.onTrouble = (t) => trouble.push(t);
  fake.state.fail[cardPath(A)] = [late(40, 429)];
  assert.equal((await s.timed('get_act_card', { nreg: A })).ms, 20 * SEC);
  await clock.pass(25 * SEC);
  const next = await s.timed('get_act_card', { nreg: B });
  assert.equal(next.ms, 0);
  assert.match(textOf(next.value), /429|забагато|обмеж/iu);
  assert.deepEqual(paths(), [cardPath(A)], 'на 429 повтору немає');
  assert.deepEqual(trouble, [{ code: 429, preload: false }], 'збирання запасу зважає на цю відмову');
});

test('403 у фоні: без повтору; збирання запасу, поки запит людини триває, не стартує', async () => {
  const s = await world({ saved: [A] });
  const trouble = [];
  s.client.onTrouble = (t) => trouble.push(t);
  fake.state.fail[cardPath(A)] = [late(60, 403)];
  assert.equal(s.client.idleForPreload(), true);
  await s.timed('get_act_card', { nreg: A });
  await clock.pass(35 * SEC);
  assert.equal(s.client.idleForPreload(), false, 'людина вже має копію, а запит ще її');
  await clock.drain();
  assert.deepEqual([paths().length, trouble], [1, [{ code: 403, preload: false }]]);
});

test('квота: фоновий запит записано один раз і на того, хто його почав, а не на того, хто приєднався', async () => {
  const s = await world({ saved: [A] });
  s.client.quotaFor = () => 10;
  fake.state.fail[cardPath(A)] = [late(60)];
  const ask = (key) => runWithKey(key, () => s.client.getCard(A, { copies: new Copies() }));
  await clock.timed(() => Promise.all([ask('перший'), ask('другий')]));
  await clock.drain();
  assert.deepEqual([paths().length, s.client.keyUsage.keys], [1, { перший: 1 }]);
});

test('у того, хто почав, вичерпано квоту: хто приєднався, питає від себе', async () => {
  const s = await world();
  s.client.quotaFor = (key) => (key === 'перший' ? 1 : 10);
  s.client.usage.requests = 0;
  const ask = (key, nreg) => runWithKey(key, () => s.client.getCard(nreg, { copies: new Copies() }));
  await clock.timed(() => ask('перший', B));
  const got = await clock.timed(() => Promise.allSettled([ask('перший', A), ask('другий', A)]));
  assert.deepEqual(got.value.map((r) => r.reason?.kind ?? r.value.nreg), ['key_quota', A]);
  assert.deepEqual(s.client.keyUsage.keys, { перший: 1, другий: 1 });
});

test('журнал порталу: скільки тривала відповідь; рядки без цього поля читаємо, як раніше', async () => {
  const s = await world({ saved: [A, B] });
  const file = path.join(s.dir, 'portal-log.jsonl');
  const old = { time: new Date(clock.now() - 60 * SEC).toISOString(), what: 'card', code: 429, bytes: 10 };
  fs.writeFileSync(file, `${JSON.stringify(old)}\n`);
  mute(cardPath(A));
  fake.state.fail[cardPath(B)] = [late(19)];
  await s.timed('get_act_card', { nreg: A });
  await clock.drain();
  await s.timed('get_act_card', { nreg: B });
  const rows = logOf(s.dir);
  assert.deepEqual(rows.map((r) => [r.code, r.ms]), [[429, undefined], ['none', 120 * SEC], [200, 19 * SEC]]);
  assert.deepEqual(rows[0], old);
  assert.deepEqual(s.client.portalLog.today(), { total: 1, named: 0, by: { card: { 429: 1 } } });
});

// ─── Сервер закривають ─────────────────────────────────────────────────────

test('закриття: запит, на який уже ніхто не чекає, обриваємо, а на який чекають — доходить', async () => {
  const s = await world({ saved: [A] });
  mute(cardPath(A));
  await s.timed('get_act_card', { nreg: A });
  s.client.close();
  await clock.pass(SEC);
  const { code, ms } = logOf(s.dir).at(-1);
  assert.deepEqual([code, ms], ['cancelled', 20 * SEC]);
  fake.state.fail = {};
  const waits = await world();
  fake.state.fail[cardPath(C)] = [late(50)];
  const got = clock.timed(() => waits.client.getCard(C));
  waits.client.close();
  assert.deepEqual([(await got).ms, (await got).value.nreg], [50 * SEC, C]);
});

test('локальний сервер (stdio): людина дістала копію й закрила програму — процес завершується одразу, а не через дві хвилини', async () => {
  const s = await world({ saved: [A] });
  await s.close();
  clock.stop();
  fake.state.fail[cardPath(A)] = ['hang'];
  const req = (f) => `--require "${path.join(HERE, f).replace(/\\/g, '/')}"`;
  const { RADA_MCP_SECRET: _s, RADA_KEYS_FILE: _k, ...env } = process.env;
  const child = spawn(process.execPath, [CLI], {
    env: { ...env, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: s.dir, NODE_OPTIONS: `${req('shifted-clock.cjs')} ${req('short-silence.cjs')}`, TEST_CLOCK_START: '2026-12-28T12:05:00+02:00' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    const exit = new Promise((r) => child.once('exit', r));
    let out = '';
    const answer = new Promise((resolve) => child.stdout.on('data', (d) => (out += d).includes('"id":2') && out.endsWith('\n') && resolve()));
    const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'get_act_card', arguments: { nreg: A } } });
    await answer;
    assert.match(out, new RegExp(SLOW, 'u'));
    assert.deepEqual(paths(), [cardPath(A)]);
    child.stdin.end();
    const late = new Promise((r) => setTimeout(r, 30 * SEC, 'не завершився').unref());
    assert.equal(await Promise.race([exit, late]), 0);
  } finally {
    child.kill();
  }
});
