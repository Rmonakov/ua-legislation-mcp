// Портал відмовив «429» (задача 266): збережене з позначкою замість відмови, попередня редакція — лише як «не чинна», нових запитів немає.
// Без мережі: імітація порталу (test/fake-rada.js). Кількість запитів у кожному сценарії — така сама, як до цієї зміни, або менша.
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
import { runWithKey } from '../src/request-context.js';
import { dayOf, lostForce, previousMore, previousStatus } from '../src/saved-copy.js';
import { createMcpServer } from '../src/server.js';
import { DOC_TXT, LINKS_CSV, R_TSV, startFakeRada } from './fake-rada.js';

const DAY = 864e5;
const LAW = '1315-18'; // редакції 19.04.2020 … 28.08.2025 і майбутня
const INFO = '2939-17'; // редакція 08.08.2025
const REG = '376-2001-п'; // редакція 11.10.2025
const NONE = '950-2007-п'; // збереженого немає зовсім
const cardOf = (nreg) => `/laws/card/${nreg}.json`;
const textPath = (nreg, ed) => `/laws/show/${nreg}/ed${ed}.txt`;
const site = (nreg, ed = '') => `https://zakon.rada.gov.ua/laws/show/${nreg}${ed && `/ed${ed}`}`;
const LAW_TEXT = textPath(LAW, '20250828');
const OLD = new Date(Date.now() - 2 * DAY); // коли отримано збережені картки
const SAVED = dayOf(OLD);
const TODAY = dayOf(Date.now());
const MARK = `за збереженою копією від ${SAVED}`;
const REFUSED = 'Портал Ради тимчасово не віддає текстів актів (HTTP 429)';
const NO_TIME = 'Портал не сказав, скільки чекати; це може тривати й понад пів години.';
/** Перелік документів, у якому закон 2939-17 — тієї самої редакції, що й у картці. */
const INFO_DOC = DOC_TXT.replace('2939-VI\t\t0\t20240601', '2939-VI\t\t0\t20250808');

let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-429-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  Object.assign(fake.state, { fail: {}, acts: {}, down: 0, docTxt: INFO_DOC, rTsv: R_TSV });
  fake.requests.length = 0;
});

const paths = () => fake.requests.map((r) => r.path);
const textOf = (r) => r.content.map((c) => c.text).join('\n');
const cardFile = (dir, nreg) => path.join(dir, 'cards', `${safeName(nreg)}.json`);
const savedText = (dir, nreg, ed) => path.join(dir, 'texts', `${safeName(nreg)}@${ed}.txt`);

/** Усі картки в кеші — ніби їх отримано позавчора (термін придатності картки — 6 год). */
function age(dir, at = OLD) {
  const cards = path.join(dir, 'cards');
  if (fs.existsSync(cards)) for (const f of fs.readdirSync(cards)) fs.utimesSync(path.join(cards, f), at, at);
}

/** Сервер, який уже працював: saved — { nreg: [редакції, тексти яких збережено] }; потім картки застаріли. */
async function worked(saved = {}, { opts = {}, feed = true, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...env }));
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const server = createMcpServer({ client, index, links, ...opts });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  await index.ensure();
  await links.ensure();
  if (feed) await client.getUpdates();
  await client.getDicts();
  for (const [nreg, eds] of Object.entries(saved)) {
    await client.getCard(nreg);
    for (const ed of eds) await client.getText(nreg, ed);
  }
  age(dir);
  fake.requests.length = 0;
  const call = (name, args) => mcp.callTool({ name, arguments: args });
  return { client, index, dir, call, text: async (name, args) => textOf(await call(name, args)), close: () => mcp.close() };
}

const refuse = (retryAfter) => ({ status: 429, headers: retryAfter ? { 'Retry-After': retryAfter } : {} });
/** Портал відмовив у тексті закону 1315-18 — і почалася пауза. */
async function refusedOn(s, retryAfter) {
  fake.state.fail = { [LAW_TEXT]: [refuse(retryAfter)] };
  return s.call('get_act_text', { nreg: LAW, element: 'стаття 23' });
}

// ─── Чотири акти підряд ────────────────────────────────────────────────────

test('чотири акти підряд, портал відмовив у тексті першого: другий і третій — зі збереженого, з позначкою; четвертий — відмова, як була', async () => {
  const s = await worked({ [LAW]: [], [INFO]: ['20250808'], [REG]: ['20251011'] });
  const first = await refusedOn(s);
  assert.equal(first.isError, true);
  assert.ok(textOf(first).startsWith(`${REFUSED}. ${NO_TIME} Офіційних даних не отримано.\n`), textOf(first));
  for (const [nreg, ed, day, element, said, feed] of [
    [INFO, '20250808', '08.08.2025', 'стаття 2', 'Тестова норма статті 2', true],
    [REG, '20251011', '11.10.2025', 'пункт 14 Порядку', '14.', true],
  ]) {
    const r = await s.call('get_act_text', { nreg, element });
    const t = textOf(r);
    assert.notEqual(r.isError, true, t);
    const lines = t.split('\n');
    assert.equal(lines[0], `${REFUSED}. Це збережена копія: редакція від ${day}, отримано ${SAVED}. Чи немає новішої редакції, не перевірено (за переліком від ${TODAY}${feed ? ` і стрічкою оновлень від ${TODAY}` : ''} — немає).`);
    assert.equal(lines[1], `Щоб звірити, чи немає новішої редакції, відкрийте поточну сторінку акта й подивіться дату редакції та статус у шапці: ${site(nreg)}`);
    assert.ok(t.includes(`Статус: Чинний (за карткою від ${SAVED})`), t);
    assert.ok(t.includes(`Офіційний текст: ${site(nreg, ed)}`), t);
    assert.ok(t.includes(said), t);
    assert.doesNotMatch(t, /не відповідає|Збій/);
  }
  const last = await s.call('get_act_text', { nreg: NONE, element: '§ 33' });
  assert.equal(last.isError, true);
  assert.ok(textOf(last).startsWith(`${REFUSED}. ${NO_TIME}`), textOf(last));
  assert.ok(textOf(last).includes(`відкрийте акт на офіційному сайті самостійно: ${site(NONE)}`));
  assert.doesNotMatch(textOf(last), /збережен/);
  assert.deepEqual(paths(), [cardOf(LAW), LAW_TEXT], 'після відмови — жодного запиту');
  await s.close();
});

test('пауза ще діє: перший виклик одразу дає збережене, запитів немає зовсім', async () => {
  const s = await worked({ [LAW]: ['20250828'], [INFO]: ['20250808'] });
  fake.state.fail = { [cardOf(NONE)]: [refuse('1800')] };
  assert.equal((await s.call('get_act_card', { nreg: NONE })).isError, true);
  fake.requests.length = 0;
  const why = 'Портал Ради тимчасово не віддає даних (HTTP 429)';
  for (const [name, args] of [['get_act_card', { nreg: LAW }], ['get_act_text', { nreg: INFO, element: 'стаття 2' }]]) {
    const t = await s.text(name, args);
    assert.ok(t.startsWith(`${why}. Це збережена копія: редакція від `), t);
    assert.ok(t.includes(`(за карткою від ${SAVED})`), t);
  }
  assert.deepEqual(paths(), []);
  await s.close();
});

test('картку показано з копії, а довідників ще немає: зайвих запитів після відмови не додано', async () => {
  const s = await worked({ [LAW]: [] });
  fs.rmSync(path.join(s.dir, 'dicts'), { recursive: true, force: true });
  fake.state.fail = { [cardOf(LAW)]: [refuse('1800')] };
  const t = await s.text('get_act_card', { nreg: LAW });
  assert.ok(t.includes(`Чинний (за карткою від ${SAVED})`), t);
  assert.deepEqual(paths(), [cardOf(LAW)]);
  await s.close();
});

test('відомо про новішу редакцію або інший статус: збереженого як чинного не показано, причина — відмова порталу, а не «не відповідає»', async () => {
  for (const [state, why] of [
    [{ docTxt: INFO_DOC.replace('Про стандартизацію\t5\t', 'Про стандартизацію\t1\t') }, `${REFUSED}, а статус акта розходиться: за переліком документів від ${TODAY} — «Втратив чинність», у збереженій копії — «Чинний» (`],
    [{ docTxt: INFO_DOC.replace('1315-VII\t\t0\t20250828', '1315-VII\t\t0\t20261220') }, `${REFUSED}, а збережена копія застаріла: за переліком документів від ${TODAY} є новіша редакція — від 20.12.2026 (`],
  ]) {
    Object.assign(fake.state, { docTxt: INFO_DOC }, state);
    const s = await worked({ [LAW]: ['20250828'], [REG]: [] });
    fake.state.fail = { [textPath(REG, '20251011')]: [refuse()] };
    await s.call('get_act_text', { nreg: REG });
    fake.requests.length = 0;
    const r = await s.call('get_act_card', { nreg: LAW });
    const lines = textOf(r).split('\n');
    assert.equal(r.isError, true);
    assert.ok(lines[0].startsWith(why), lines[0]);
    assert.equal(lines[1], 'Копії як чинного тексту не показано. Сервер справний: нових даних зараз не віддає портал.');
    assert.equal(lines[2], `Що робити: відкрийте поточну сторінку акта самі за посиланням ${site(LAW)} і вставте потрібну статтю разом із рядком про редакцію з шапки сторінки («Редакція від …»).`);
    assert.match(lines[3], /^Асистентові: не повторюйте цей запит раз за разом/);
    assert.doesNotMatch(textOf(r), /не відповідає|Збій|Статус:/);
    assert.deepEqual(paths(), []);
    await s.close();
  }
});

// ─── Картки немає зовсім, а текст є ────────────────────────────────────────

/** Сервер, у якого від закону 2939-17 є лише текст редакції 08.08.2025, а портал щойно відмовив. */
async function textOnly(setup = () => {}, eds = ['20250808'], opts) {
  const s = await worked({ [LAW]: [], [INFO]: eds }, opts);
  fs.rmSync(cardFile(s.dir, INFO));
  await setup(s);
  await refusedOn(s);
  fake.requests.length = 0;
  return s;
}

test('картки немає, а перелік називає ту саму редакцію: текст із позначкою, що звірено лише за переліком', async () => {
  const s = await textOnly(undefined, undefined, { opts: { compat: true } });
  const r = await s.call('get_act_text', { nreg: INFO, element: 'стаття 2' });
  const t = textOf(r);
  assert.notEqual(r.isError, true, t);
  assert.equal(t.split('\n')[0], `${REFUSED}. Картки акта не отримано; це збережений текст: редакція від 08.08.2025. Редакцію і статус звірено лише за переліком документів від ${TODAY}. Чи немає новішої редакції, не перевірено (за переліком від ${TODAY} і стрічкою оновлень від ${TODAY} — немає). Майбутніх редакцій без картки сервер не бачить.`);
  assert.ok(t.includes(`Статус: Чинний (за переліком документів від ${TODAY})`), t);
  assert.ok(t.includes(site(INFO, '20250808')) && t.includes('Тестова норма статті 2'), t);
  const doc = JSON.parse((await s.call('fetch', { id: INFO })).content[0].text);
  assert.ok(doc.text.startsWith(`${REFUSED}. Картки акта не отримано;`));
  assert.equal(doc.metadata.status, `Чинний (за переліком документів від ${TODAY})`);
  assert.equal(doc.metadata.saved_copy, `портал Ради тимчасово не віддає текстів актів (HTTP 429); збережений текст без картки акта, редакцію і статус звірено лише за переліком документів від ${TODAY}`);
  // Самої картки немає — картку й перевірку редакцій за записом переліку не складаємо.
  for (const [name, args] of [['get_act_card', { nreg: INFO }], ['check_act_editions', { acts: [{ nreg: INFO, edition: '08.08.2025' }] }]]) {
    const no = await s.text(name, args);
    assert.ok(no.includes(REFUSED), no);
    assert.doesNotMatch(no, /Чинний|Змін немає|та сама/, name);
  }
  // Просили іншу редакцію — її тексту немає: відмова, а не те, що є.
  const other = await s.call('get_act_text', { nreg: INFO, edition: '13.01.2011' });
  assert.equal(other.isError, true);
  assert.doesNotMatch(textOf(other), /Тестова норма/);
  assert.deepEqual(paths(), []);
  await s.close();
});

test('картки немає, а довести, що текст чинний, нічим: відмова, як без копії', async () => {
  const cases = {
    'перелік старий': [(s) => (s.index.loadedFrom = new Date(Date.now() - 8 * DAY))],
    'переліку немає': [(s) => {
      fs.rmSync(path.join(s.dir, 'index'), { recursive: true, force: true });
      Object.assign(s.index, { docs: null, loadedFrom: null });
    }],
    'стрічка називає інший статус': [undefined, { rTsv: R_TSV.replace('публічної інформації\tЧинний', 'публічної інформації\tВтратив чинність').replace('2939-17/ed20240601', '2939-17/ed20250808') }],
  };
  for (const [name, [setup, state]] of Object.entries(cases)) {
    Object.assign(fake.state, { rTsv: R_TSV }, state);
    const s = await textOnly(setup);
    const r = await s.call('get_act_text', { nreg: INFO, element: 'стаття 2' });
    assert.equal(r.isError, true, name);
    assert.ok(textOf(r).startsWith(`${REFUSED}. ${NO_TIME}`), `${name}\n${textOf(r)}`);
    assert.doesNotMatch(textOf(r), /Тестова норма|Чинний/, name);
    assert.deepEqual(paths(), [], name);
    await s.close();
  }
});

test('картки немає, а перелік чи стрічка називають новішу редакцію: збережений текст — лише як попередня редакція', async () => {
  for (const [state, source] of [
    [{ docTxt: DOC_TXT.replace('2939-VI\t\t0\t20240601', '2939-VI\t\t0\t20261220') }, 'переліком документів'],
    [{ rTsv: R_TSV.replace('2939-17/ed20240601', '2939-17/ed20261220') }, 'стрічкою оновлень'],
  ]) {
    Object.assign(fake.state, { docTxt: INFO_DOC, rTsv: R_TSV }, state);
    const s = await textOnly();
    const t = await s.text('get_act_text', { nreg: INFO, element: 'стаття 2' });
    const lines = t.split('\n');
    assert.ok(lines[0].startsWith(`Чинної редакції від 20.12.2026 (за ${source} від ${TODAY}) не отримано: портал Ради тимчасово не віддає текстів актів (HTTP 429). `), t);
    assert.equal(lines[1], 'Нижче — збережена попередня редакція від 08.08.2025. Це не чинна редакція: відтоді акт змінено. Чи були між ними ще редакції, сервер не знає.');
    assert.ok(t.includes('Тестова норма статті 2'), t);
    assert.doesNotMatch(t, /Чинний/);
    assert.deepEqual(paths(), []);
    await s.close();
  }
});

// ─── Попередня редакція замість чинної ─────────────────────────────────────

const ACT = '777-20';
const ACT_EDS = ['20200101', '20210101', '20220101', '20230101', '20240101', '20250101'];
const actText = (ed) => ['ЗАКОН УКРАЇНИ', 'Про тестову справу', 'Стаття 1. Перша', `1. Норма першої статті, редакція ${ed}.`, ...(ed === '20250101' ? ['Стаття 2. Друга', '1. Норма другої статті.'] : [])].join('\r\n');
const actCard = (extra = {}) => ({ nreg: ACT, nazva: 'Про тестову справу', status: 5, orgdat: 20200101, orgnum: '777-IX', poddat: 20250101, types: '1', org: 1, eds: ACT_EDS.map((datred) => ({ datred: Number(datred) })), ...extra });
const ACT_TEXT = textPath(ACT, '20250101');
const addAct = (card = {}) => (fake.state.acts = { [ACT]: { card: actCard(card), texts: Object.fromEntries(ACT_EDS.map((ed) => [ed, actText(ed)])) } });

test('чинної редакції портал не віддав, а раніші є: найближча до чинної, з прямим застереженням і двома посиланнями', async () => {
  for (const [fail, why] of [[[refuse('1800')], /портал Ради тимчасово не віддає текстів актів \(HTTP 429\)\. Портал просить зачекати щонайменше до \d\d:\d\d/], [Array(12).fill(500), /: портал повернув помилку HTTP 500, повторний запит теж не вдався\.$/]]) {
    addAct();
    const s = await worked({ [ACT]: ['20200101', '20220101'] }, { opts: { compat: true } });
    fake.state.fail = { [ACT_TEXT]: fail };
    const r = await s.call('get_act_text', { nreg: ACT, element: 'стаття 1' });
    const t = textOf(r);
    assert.notEqual(r.isError, true, t);
    const lines = t.split('\n');
    assert.ok(lines[0].startsWith('Чинної редакції від 01.01.2025 не отримано: '), t);
    assert.match(lines[0], why);
    assert.equal(lines[1], 'Нижче — збережена попередня редакція від 01.01.2022. Це не чинна редакція: відтоді акт змінено. Між ними були ще редакції: 2.');
    assert.equal(lines[2], `Чинна редакція — відкрийте її самі: ${site(ACT, '20250101')}`);
    assert.equal(lines[3], `Збережена попередня редакція: ${site(ACT, '20220101')}`);
    assert.match(lines[4], /^Асистентові: текст нижче — не чинна норма\./);
    assert.ok(t.indexOf('Норма першої статті, редакція 20220101') > t.indexOf(lines[4]), 'текст — лише після застереження');
    assert.doesNotMatch(t, /Чинний|Статус|Майбутні редакції|редакція 20250101/);
    // Чого немає в попередній редакції, у чинній бути може.
    for (const args of [{ element: 'стаття 2' }, { article: '2' }, { find: 'другої статті' }]) {
      const no = await s.text('get_act_text', { nreg: ACT, ...args });
      assert.match(no, /не знайдено/);
      assert.ok(no.includes('Це попередня редакція: чи є це в чинній, сервер не перевірив'), no);
    }
    const all = await s.call('fetch', { id: ACT });
    assert.equal(all.content.length, 1);
    const doc = JSON.parse(all.content[0].text);
    assert.equal(doc.id, `${ACT}@20220101`);
    assert.equal(doc.title, 'Про тестову справу (попередня редакція від 01.01.2022 — НЕ ЧИННА)');
    assert.ok(doc.text.startsWith('Чинної редакції від 01.01.2025 не отримано: '), doc.text);
    assert.equal(doc.metadata.status, 'не чинна редакція; поточна — від 01.01.2025, її тексту не отримано');
    assert.equal(doc.metadata.current_url, site(ACT, '20250101'));
    await s.close();
  }
});

test('попередню редакцію показано частинами: сказано звіряти дату редакції в кожній', async () => {
  addAct();
  fake.state.acts[ACT].texts['20220101'] += `\r\n${'Довгий рядок тексту. '.repeat(200)}`;
  const s = await worked({ [ACT]: ['20220101'] });
  fake.state.fail = { [ACT_TEXT]: [refuse()] };
  const t = await s.text('get_act_text', { nreg: ACT, max_chars: 1000 });
  assert.match(t, /Продовження: offset=\d+/);
  assert.match(t, /Беручи продовження, звіряйте дату редакції на початку відповіді/);
  await s.close();
});

test('квота ключа: попередньої редакції замість чинної немає', async () => {
  addAct();
  const s = await worked({ [ACT]: ['20220101'] });
  let used = 0;
  s.client.quotaFor = () => 1;
  await runWithKey('k1', async () => {
    const r = await s.call('get_act_text', { nreg: ACT }); // квоти вистачить лише на картку
    used = paths().length;
    assert.equal(r.isError, true);
    assert.doesNotMatch(textOf(r), /попередн|Норма першої статті|HTTP 429/);
  });
  assert.equal(used, 1);
  await s.close();
});

test('людина назвала редакцію: іншої не підставляємо', async () => {
  for (const args of [{ nreg: ACT, edition: '01.01.2025' }, { nreg: `${ACT}@20250101` }, { nreg: site(ACT, '20250101') }]) {
    addAct();
    const s = await worked({ [ACT]: ['20220101'] });
    fake.state.fail = { [ACT_TEXT]: [refuse()] };
    const r = await s.call('get_act_text', args);
    assert.equal(r.isError, true);
    assert.ok(textOf(r).startsWith(`${REFUSED}. ${NO_TIME}`), textOf(r));
    assert.doesNotMatch(textOf(r), /попередн|Норма першої статті/);
    await s.close();
  }
});

test('403, добовий ліміт, 404: попередньої редакції замість чинної немає', async () => {
  for (const [name, setup] of Object.entries({
    403: () => (fake.state.fail = { [ACT_TEXT]: [403] }),
    ліміт: (s) => (s.client.cfg.dailyRequestLimit = s.client.usageInfo().requests + 1), // вистачить лише на картку
    404: () => (fake.state.fail = { [ACT_TEXT]: [404], [`/laws/show/${ACT}.txt`]: [404] }),
  })) {
    addAct();
    const s = await worked({ [ACT]: ['20220101'] });
    setup(s);
    const r = await s.call('get_act_text', { nreg: ACT });
    assert.equal(r.isError, true, name);
    assert.doesNotMatch(textOf(r), /попередн|Норма першої статті|HTTP 429/, name);
    await s.close();
  }
});

test('акт утратив чинність: статус названо, «чинної» не обіцяємо; розходиться лише статус — тексту не показано', async () => {
  addAct({ status: 1 });
  const s = await worked({ [ACT]: ['20220101'] });
  fake.state.fail = { [ACT_TEXT]: [refuse()] };
  const t = await s.text('get_act_text', { nreg: ACT });
  assert.match(t, /^Поточної редакції від 01\.01\.2025 не отримано: /);
  assert.match(t, /^Статус акта: Втратив чинність$/m);
  await s.close();
});

test('сервер уже знає, що акт утратив чинність, хоч би й не з усіх джерел: «чинної» не пишемо, статус названо', async () => {
  const cases = {
    // Перелік і картка — ще «Чинний», а рядок стрічки з новішою редакцією — вже ні.
    стрічка: [{ rTsv: R_TSV.replace(`${LAW}/ed20250828`, `${LAW}/ed20261220`).replace('Про стандартизацію\tЧинний', 'Про стандартизацію\tВтратив чинність') }, null, `за стрічкою оновлень від ${TODAY}`],
    // Картку збережено пізніше за перелік, і вона про втрату чинності вже знає.
    картка: [{}, (s) => {
      const file = cardFile(s.dir, LAW);
      const card = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...card, status: 1, poddat: 20261220, eds: [...card.eds, { datred: 20261220 }] }));
      s.index.loadedFrom = new Date(Date.now() - 5 * DAY);
      age(s.dir);
    }, `за збереженою карткою від ${SAVED}`],
  };
  for (const [name, [state, setup, source]] of Object.entries(cases)) {
    Object.assign(fake.state, { fail: {}, rTsv: R_TSV }, state);
    const s = await worked({ [LAW]: ['20250828'], [REG]: [] }, { opts: { compat: true }, feed: !setup }); // свіжіша стрічка картці суперечила б — тоді відмова
    setup?.(s);
    fake.state.fail = { [textPath(REG, '20251011')]: [refuse()] };
    await s.call('get_act_text', { nreg: REG });
    const t = await s.text('get_act_text', { nreg: LAW, element: 'стаття 23' });
    assert.ok(t.startsWith(`Поточної редакції від 20.12.2026 (${source}) не отримано: `), `${name}\n${t}`);
    assert.ok(t.includes(`Поточна редакція — відкрийте її самі: ${site(LAW, '20261220')}`), t);
    assert.ok(t.includes(`Статус акта розходиться: ${source} — «Втратив чинність», за іншими даними сервера — інший. Звірте за посиланням на поточну редакцію.`), t);
    assert.doesNotMatch(t.replace('Це не чинна редакція', '').replace('не чинна норма', '').replace('Не цитуйте його як чинний', '').replace(' — не чинна', '').replace('утратив чинність', ''), /чинн\p{L}* (?:редакці|текст)|чинн(?:а|у|ої|ій|ий)(?!\p{L})/iu, `${name}\n${t}`);
    assert.match(t, /скажіть людині, що тексту поточної редакції сервер не отримав, передайте їй рядок про статус акта/);
    const no = await s.text('get_act_text', { nreg: LAW, element: 'стаття 999' });
    assert.ok(no.includes('чи є це в поточній, сервер не перевірив — подивіться за посиланням на поточну редакцію'), no);
    const doc = JSON.parse((await s.call('fetch', { id: LAW })).content[0].text);
    assert.equal(doc.metadata.status, 'не чинна редакція; поточна — від 20.12.2026, її тексту не отримано; статус акта розходиться: ' + `${source} — «Втратив чинність», за іншими даними — інший`, name);
    await s.close();
  }
});

test('статус акта для попередньої редакції: «чинний» — лише коли так кажуть усі джерела', () => {
  const x = (status, at) => ({ status, at, source: `джерело ${at}` });
  assert.equal(lostForce([x('Чинний', 1), x('чинний', 2), x('', 3)]), null);
  assert.deepEqual(lostForce([x('Втратив чинність', 1), x('Втратив чинність', 2)]), { label: 'Втратив чинність', source: 'джерело 2', differs: false });
  assert.deepEqual(lostForce([x('Не набрав чинності', 1), x('Втратив чинність', 2), x('Чинний', 3)]), { label: 'Втратив чинність', source: 'джерело 2', differs: true });
  assert.deepEqual(lostForce([x('', 1)]), { label: null, source: null, differs: false });
  const status = (...said) => previousStatus({ current: { edition: '20261220' }, status: lostForce(said) });
  const head = 'не чинна редакція; поточна — від 20.12.2026, її тексту не отримано';
  assert.equal(status(x('Чинний', 1)), head);
  assert.equal(status(x('Втратив чинність', 1)), `${head}; статус акта — «Втратив чинність»`);
  assert.equal(status(x('Дію зупинено', 1), x('Чинний', 2)), `${head}; статус акта розходиться: джерело 1 — «Дію зупинено», за іншими даними — інший`);
  assert.equal(status(x('', 1)), `${head}; статус акта серверу не відомий`);
  assert.match(previousMore({ status: null }), /щойно портал віддасть чинну, сервер/);
  assert.match(previousMore({ status: lostForce([x('Втратив чинність', 1)]) }), /щойно портал віддасть поточну, сервер/);
});

test('ні картки, ні запису в переліку, а стрічка знає новішу редакцію: попередня — з назвою й статусом зі стрічки, а не збій програми', async () => {
  for (const fail of [429, 500]) {
    Object.assign(fake.state, { fail: {}, down: 0, rTsv: R_TSV.replace('2939-17/ed20240601', '2939-17/ed20261220') });
    const s = await worked({ [INFO]: ['20250808'] });
    fs.rmSync(cardFile(s.dir, INFO));
    fs.rmSync(path.join(s.dir, 'index'), { recursive: true, force: true });
    Object.assign(s.index, { docs: null, loadedFrom: null });
    fake.state.down = fail;
    const t = await s.text('get_act_text', { nreg: INFO, element: 'стаття 2' });
    assert.ok(t.startsWith(`Чинної редакції від 20.12.2026 (за стрічкою оновлень від ${TODAY}) не отримано: `), t);
    assert.match(t, /^Про доступ до публічної інформації$/m);
    assert.doesNotMatch(t, /Помилка:|undefined|null|Чинний/);
    await s.close();
  }
});

test('збережений текст чинної редакції застарів за карткою, свіжого не отримано через 429: попередня — із застереженням', async () => {
  // Чинна редакція — від 15.12.2026: її текст ще міг змінитися, і картка показує іншу підставу, ніж тоді, коли текст зберігали.
  const eds = [...ACT_EDS.map((d) => ({ datred: Number(d) })), { datred: 20261215, pidstava: '1-20' }];
  addAct({ poddat: 20261215, eds });
  fake.state.acts[ACT].texts['20261215'] = actText('20261215');
  const s = await worked({ [ACT]: ['20250101', '20261215'] });
  const meta = `${savedText(s.dir, ACT, '20261215')}.meta.json`;
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), savedAt: '2026-12-01T10:00:00.000Z' }));
  addAct({ poddat: 20261215, eds: eds.map((e) => (e.datred === 20261215 ? { ...e, pidstava: '2-20' } : e)) });
  fake.state.fail = { [textPath(ACT, '20261215')]: [refuse()] };
  const t = await s.text('get_act_text', { nreg: ACT });
  assert.match(t, /^Чинної редакції від 15\.12\.2026 не отримано: текст редакції від 15\.12\.2026, збережений \S+, застарів: .*\(HTTP 429\)/);
  assert.match(t, /збережена попередня редакція від 01\.01\.2025\. Це не чинна редакція/);
  assert.ok(t.includes('редакція 20250101') && !t.includes('редакція 20261215'), t);
  await s.close();
});

// ─── Перевірки кількох актів ───────────────────────────────────────────────

const LAW_NAME = 'Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»';
const INFO_NAME = 'Закону України від 13.01.2011 № 2939-VI «Про доступ до публічної інформації»';
const REFS = [
  `Відповідно до статті 23 ${LAW_NAME}`,
  `та статті 2 ${INFO_NAME}.`,
  `Статтею 3 ${INFO_NAME} встановлено: «Тестова норма статті 3».`,
].join('\n');
const CHANGES = [
  `1. У статті 23 ${LAW_NAME} слова «застосовуються добровільно» замінити словами «є добровільними».`,
  `2. У статті 2 ${INFO_NAME} слова «Тестова норма» замінити словами «Нова норма».`,
  `3. Статтю 5 ${INFO_NAME} виключити.`,
].join('\n');
/** Інструмент → текст і запити, які він робив до цієї зміни, коли портал відмовляє в тексті першого акта (виміряно на попередній версії). */
const TOOLS = {
  check_references: { text: REFS },
  check_amendments: { text: CHANGES },
  check_amendment_effects: { text: CHANGES },
  make_comparison_table: { text: CHANGES },
  check_project: { text: `${REFS}\n${CHANGES}` },
};
/** Рядок, який без позначки означав би «перевірено за чинним текстом». */
const CLAIM = /(?<![\p{L}])(?:є(?=[\s;.,|)]|$)|дослівно|чинний|можна застосувати|та сама)(?![\p{L}])/iu;
const INFO_LINE = /2939|публічної інформації|статт(?:і|ю|ею) [235](?!\d)/iu;

for (const [tool, args] of Object.entries(TOOLS)) {
  test(`${tool}: у тексті першого акта — 429, другий перевірено за збереженим, позначка — у кожному рядку`, async () => {
    const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
    fake.state.fail = { [LAW_TEXT]: [refuse()] };
    const r = await s.call(tool, args);
    const t = textOf(r);
    assert.deepEqual(paths(), [cardOf(LAW), LAW_TEXT], `${tool}: після відмови — жодного запиту`);
    assert.ok(t.startsWith(`${REFUSED}. За збереженою копією перевірено актів: 1 з `), t);
    assert.ok(t.includes(`${INFO} — ${site(INFO)}`), 'посилання на поточну сторінку для звірки');
    const about = t.split('\n').slice(2).filter((l) => INFO_LINE.test(l) && CLAIM.test(l) && !/^(?:Передано|• Передано|Отримано текст|Проєкт виключає|\| \*\*)/.test(l));
    assert.ok(about.length || tool === 'make_comparison_table', t);
    assert.deepEqual(about.filter((l) => !l.includes(MARK)), [], t);
    assert.doesNotMatch(t, /не відповідає[ ,.]|Збій на боці|[Вв]икличте \w+ ще раз|повторіть (?:виклик|перевірку)/, t);
    if (tool === 'check_references') {
      assert.ok(t.includes(`статті 2: є — ${MARK}`) && t.includes(`дослівно — ${MARK}`), t);
      assert.doesNotMatch(t, /статті 23: є|✔/);
    }
    if (tool === 'check_amendments') assert.equal(t.split(`| можна застосувати — ${MARK}`).length - 1, 2, t);
    if (tool === 'make_comparison_table') assert.ok(t.includes('**Нова** норма') && t.includes(`(Чинний — ${MARK})`), t);
    if (tool === 'check_project') assert.doesNotMatch(t, /сервер має до цього застереження/, 'усі поля звіт знає');
    assert.match(r.content.at(-1).text, /^Асистентові: .*не чекайте в циклі/);
    await s.close();
  });

  test(`${tool}: від обох актів є лише попередні редакції — жоден не названо ні «є», ні «дослівно», ні «можна застосувати»`, async () => {
    const s = await worked({ [LAW]: ['20200419'], [INFO]: ['20250808'] });
    // Портал уже має новішу редакцію закону 2939-17: сервер знає про неї з переліку.
    fs.renameSync(savedText(s.dir, INFO, '20250808'), savedText(s.dir, INFO, '20110113'));
    fake.state.fail = { [LAW_TEXT]: [refuse()] };
    const t = await s.text(tool, args);
    assert.deepEqual(paths(), [cardOf(LAW), LAW_TEXT], tool);
    assert.doesNotMatch(t, /: є[ ;|—]|(?<!\p{L})дослівно(?! \d)|\| можна застосувати|Нова норма<|попередня редакція від/u, t);
    assert.doesNotMatch(t, /перевірено актів: [12] з/, t);
    assert.match(t, /не перевірено|не вдалося перевірити|Не перевірено|не отримав/, t);
    assert.ok(/[Пп]ортал Ради тимчасово не віддає текстів актів/.test(t), t);
    await s.close();
  });

  test(`${tool}: картки другого акта немає, перелік називає ту саму редакцію — перевірено з позначкою про перелік`, async () => {
    const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
    fs.rmSync(cardFile(s.dir, INFO));
    fake.state.fail = { [LAW_TEXT]: [refuse()] };
    const t = await s.text(tool, args);
    const mark = `за збереженим текстом без картки акта, звіреним лише з переліком документів від ${TODAY}`;
    assert.deepEqual(paths(), [cardOf(LAW), LAW_TEXT], tool);
    assert.ok(t.startsWith(`${REFUSED}. За збереженим текстом без картки акта (редакцію і статус звірено лише за переліком документів) перевірено актів: 1 з `), t);
    assert.ok(t.split('\n')[0].endsWith('Майбутніх редакцій без картки сервер не бачить.'), t);
    assert.ok(t.includes(mark), t);
    const about = t.split('\n').slice(2).filter((l) => INFO_LINE.test(l) && CLAIM.test(l) && !/^(?:Передано|• Передано|Отримано текст|Проєкт виключає|\| \*\*)/.test(l));
    assert.deepEqual(about.filter((l) => !l.includes(mark)), [], t);
    // На дату перевіряти нічим: інших редакцій із переліку не видно.
    fake.requests.length = 0;
    const dated = await s.text(tool, { ...args, date: '01.01.2026' });
    assert.doesNotMatch(dated, /збереженим текстом без картки/, dated);
    await s.close();
  });
}

test('цитати в акті без картки немає: не кажемо, що її немає і в попередніх редакціях', async () => {
  const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
  fs.rmSync(cardFile(s.dir, INFO));
  await refusedOn(s);
  const t = await s.text('check_references', { text: `Статтею 3 ${INFO_NAME} встановлено: «Зовсім інші слова, яких у законі немає».` });
  assert.match(t, /попередню редакцію отримати не вдалося: картки акта сервер не отримав, тож попередніх редакцій не знає/);
  await s.close();
});

test('check_act_editions: після відмови решту актів звірено за збереженими картками', async () => {
  const s = await worked({ [LAW]: [], [INFO]: [], [REG]: [] });
  fake.state.fail = { [cardOf(LAW)]: [refuse('1800')] };
  const t = await s.text('check_act_editions', { acts: [{ nreg: NONE }, { nreg: LAW, edition: '28.08.2025' }, { nreg: INFO, edition: '08.08.2025' }, { nreg: REG }] });
  assert.deepEqual(paths(), [cardOf(NONE), cardOf(LAW)]);
  assert.match(t, /^Портал Ради тимчасово не віддає даних \(HTTP 429\)\. За збереженою копією перевірено актів: 3 з 4 — /);
  assert.match(t, /^Перевірено актів: 4; змінилось: 0; за збереженою копією \(чи немає новіших редакцій, не перевірено\): 3\.$/m);
  assert.equal(t.split(`${MARK} поточна редакція — та сама. Чи немає новішої, не перевірено.`).length - 1, 2, t);
  assert.doesNotMatch(t, /Змін немає/);
  await s.close();
});

test('draft_amendments: портал відмовив раніше — текст змін складено за збереженим, з позначкою; є лише попередня редакція — відмова', async () => {
  const args = { nreg: INFO, changes: [{ element: 'стаття 2', text: 'Стаття 2. Тестова стаття\n1. Нова норма статті 2.' }] };
  for (const [card, mark] of [[true, `за збереженою копією від ${SAVED}`], [false, `за збереженим текстом без картки акта, звіреним лише з переліком документів від ${TODAY}`]]) {
    const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
    if (!card) fs.rmSync(cardFile(s.dir, INFO));
    await refusedOn(s);
    fake.requests.length = 0;
    const t = await s.text('draft_amendments', args);
    assert.ok(t.startsWith(`${REFUSED}. `), t);
    assert.ok(t.includes(mark), t);
    assert.match(t, /Закону України «Про доступ до публічної інформації»/);
    assert.deepEqual(paths(), []);
    await s.close();
  }
  const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
  fs.renameSync(savedText(s.dir, INFO, '20250808'), savedText(s.dir, INFO, '20110113'));
  await refusedOn(s);
  const r = await s.call('draft_amendments', args);
  assert.equal(r.isError, true);
  assert.doesNotMatch(textOf(r), /Нова норма|попередн/);
  await s.close();
});

test('застаріла копія одного акта — не причина для інших: у решти названо саму відмову порталу', async () => {
  fake.state.docTxt = INFO_DOC.replace('1315-VII\t\t0\t20250828', '1315-VII\t\t0\t20261220');
  const s = await worked({ [LAW]: ['20250828'], [REG]: [] });
  fake.state.fail = { [cardOf(LAW)]: [refuse()] };
  const t = await s.text('check_references', { text: `Стаття 23 ${LAW_NAME}.\nСтаття 2 ${INFO_NAME}.` });
  assert.deepEqual(paths(), [cardOf(LAW)]);
  const info = t.split('\n').filter((l) => /2939/.test(l)).join('\n');
  assert.doesNotMatch(info, /застаріла|20\.12\.2026/, t);
  assert.match(t, /збережена копія застаріла: за переліком документів від \S+ є новіша редакція — від 20\.12\.2026/);
  await s.close();
});

// ─── Портал не віддає лише текстів, а картки — віддає ───────────────────────

test('хвилина після відмови на текст минула: check_references і check_project беруть свіжі картки, check_amendments запитів не додає', async () => {
  const now = Date.now;
  try {
    for (const [tool, args] of [['check_references', { text: REFS }], ['check_project', { text: `${REFS}\n${CHANGES}` }], ['check_amendments', { text: CHANGES }]]) {
      const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
      await refusedOn(s, '1800');
      fake.requests.length = 0;
      Date.now = () => now() + 2 * 60_000;
      const t = await s.text(tool, args);
      Date.now = now;
      const cards = paths().filter((p) => p === cardOf(INFO)).length;
      assert.ok(paths().every((p) => /\/card\//.test(p)), `${tool}: текстів не просимо — ${paths()}`);
      if (tool === 'check_amendments') {
        assert.equal(cards, 0);
        assert.equal(t.split(`| можна застосувати — ${MARK}`).length - 1, 2, t);
      } else {
        assert.equal(cards, 1, tool);
        if (tool === 'check_references') assert.match(t, /статті 2: є(?! —)/, t);
      }
      await s.close();
    }
  } finally {
    Date.now = now;
  }
});

test('check_project: свіжа картка, отримана посеред перевірки, знає новішу редакцію — змін за старою не перевірено', async () => {
  const now = Date.now;
  const card = JSON.parse(fs.readFileSync(cardFile((await worked({ [INFO]: [] })).dir, INFO), 'utf8'));
  try {
    for (const [name, extra] of [['та сама', {}], ['новіша', { poddat: 20261220, eds: [...card.eds, { datred: 20261220 }] }], ['статус', { status: 1 }]]) {
      Object.assign(fake.state, { fail: {}, acts: {} });
      const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
      await refusedOn(s, '1800');
      fake.state.acts = { [INFO]: { card: { ...card, ...extra }, texts: {} } };
      fake.requests.length = 0;
      Date.now = () => now() + 2 * 60_000;
      const t = await s.text('check_project', { text: `${REFS}\n${CHANGES}` });
      Date.now = now;
      assert.deepEqual(paths(), [cardOf(INFO)], name);
      if (name === 'та сама') assert.ok(!t.includes(MARK), `картка свіжа — позначки вже не треба\n${t}`);
      if (name === 'новіша') {
        assert.doesNotMatch(t, /### Без зауважень|слова є в чинному тексті|від 08\.08\.2025|ed20250808/, t);
        assert.ok(t.includes('/2939-17/ed20261220'), t);
      }
      if (name === 'статус') assert.match(t, /Втратив чинність|втратив чинність/, t);
      assert.doesNotMatch(t, /сервер має до цього застереження/);
      await s.close();
    }
  } finally {
    Date.now = now;
  }
});

test('check_project: свіжу картку отримано для одного акта, а другий лишився на збереженій — позначка лише в нього', async () => {
  const now = Date.now;
  const s = await worked({ [LAW]: [], [INFO]: ['20250808'], [REG]: ['20251011'] });
  await refusedOn(s, '1800');
  // Картку постанови портал не віддає (500 двічі), тож її беремо з копії, а картку закону — свіжу.
  fake.state.fail = { [cardOf(REG)]: [500, 500] };
  fake.requests.length = 0;
  Date.now = () => now() + 2 * 60_000;
  try {
    const t = await s.text('check_project', { text: `${CHANGES}\n4. У пункті 5 Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, слова «Користувачі Реєстру» замінити словами «Особи».` });
    assert.deepEqual(paths(), [cardOf(INFO), cardOf(REG), cardOf(REG)]);
    const line = (part) => t.split('\n').filter((l) => l.startsWith('- ') && l.includes(part)).join('\n');
    assert.ok(line('пункт 5').includes(MARK), t);
    assert.ok(line('стаття 2 — замінити слова') && !line('стаття 2 — замінити слова').includes(MARK), t);
  } finally {
    Date.now = now;
  }
  await s.close();
});

test('check_project: пов’язаний акт, який збережено, переглянуто й під час паузи лише на тексти — з позначкою, без запиту', async () => {
  const now = Date.now;
  fake.state.linksCsv = `${LINKS_CSV}\n9,6,p,6`; // 376-2001-п посилається на 2939-17
  const s = await worked({ [LAW]: [], [INFO]: ['20250808'], [REG]: ['20251011'] });
  await refusedOn(s, '1800');
  fake.requests.length = 0;
  Date.now = () => now() + 2 * 60_000;
  try {
    const t = await s.text('check_project', { text: CHANGES });
    assert.deepEqual(paths(), [cardOf(INFO)]);
    assert.ok(t.startsWith(`${REFUSED}. За збереженою копією перевірено актів: 1 з 3 — `) && t.split('\n')[0].includes(`(${REG}; редакція від 11.10.2025, отримано ${SAVED})`), t);
    assert.match(t, /переглянуто 1 з 1 акта; за збереженими копіями — 1, їхніх новіших редакцій сервер не бачив/);
    assert.ok(!t.includes(MARK), 'зміни — за свіжою карткою, без позначки');
  } finally {
    Date.now = now;
    fake.state.linksCsv = LINKS_CSV;
  }
  await s.close();
});

test('пауза минула посеред виклику: після відмови портал у цьому виклику більше не питаємо', async () => {
  const now = Date.now;
  const s = await worked({ [LAW]: ['20250828'], [INFO]: ['20250808'] });
  fake.state.fail = { [cardOf(LAW)]: [refuse()] };
  const get = s.client.getCard.bind(s.client);
  s.client.getCard = async (...a) => {
    const card = await get(...a);
    Date.now = () => now() + 10 * 60_000;
    return card;
  };
  try {
    const t = await s.text('check_references', { text: REFS });
    assert.deepEqual(paths(), [cardOf(LAW)]);
    assert.ok(t.startsWith(`${REFUSED.replace('текстів актів', 'даних')}. За збереженою копією перевірено актів: 2 з 2`), t);
  } finally {
    Date.now = now;
  }
  await s.close();
});

test('портал не віддав лише тексту майбутньої редакції: картки решти актів просимо, як і раніше, зайвої позначки немає', async () => {
  const now = Date.now;
  try {
    for (const tool of ['check_amendments', 'check_amendment_effects', 'make_comparison_table']) {
      fake.state.fail = {};
      const s = await worked({ [LAW]: ['20250828'], [INFO]: ['20250808'] });
      fake.state.fail = { [textPath(LAW, '30000101')]: [refuse('1800')] };
      await s.call('get_act_text', { nreg: LAW, element: 'стаття 23' });
      fake.requests.length = 0;
      Date.now = () => now() + 2 * 60_000;
      const t = await s.text(tool, { text: CHANGES });
      Date.now = now;
      assert.deepEqual(paths(), [cardOf(INFO)], tool); // картку першого щойно отримано
      assert.ok(!t.includes(MARK), t);
      await s.close();
    }
  } finally {
    Date.now = now;
  }
});

// ─── Портал працює ─────────────────────────────────────────────────────────

test('портал працює: прострочені картки й раніші редакції в кеші відповідей не змінюють', async () => {
  const s = await worked({ [LAW]: ['20200419'], [INFO]: ['20250808'] });
  const fresh = await worked();
  for (const [tool, args] of [['get_act_text', { nreg: LAW, element: 'стаття 23' }], ['get_act_text', { nreg: INFO, element: 'стаття 2' }], ...Object.entries(TOOLS)]) {
    const t = await s.text(tool, args);
    assert.equal(t, await fresh.text(tool, args), tool);
    assert.doesNotMatch(t, /збережен\p{L}+ (?:копі|текст)|HTTP 429|попередня редакція від/u, tool);
    age(s.dir);
  }
  await s.close();
  await fresh.close();
});
