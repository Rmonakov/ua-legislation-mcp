// Добовий ліміт сервера, квота особистого ключа і відмова в доступі 403 (задача 273): збережене з позначкою замість відмови — як після 429
// (test/saved-429.test.js) і під час збою (test/saved-copy.test.js). Причину названо справжню, нових запитів немає, «повторіть» — лише коли це щось дасть.
// Без мережі: імітація порталу (test/fake-rada.js).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { checkAmendments, reportText as amendmentsText, reportView as amendmentsView } from '../src/check-amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { checkReferences, reportText as referencesText, reportView as referencesView } from '../src/check-references.js';
import { loadConfig } from '../src/config.js';
import { safeName } from '../src/format.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { RadaClient } from '../src/rada-client.js';
import { runWithKey } from '../src/request-context.js';
import { dayOf } from '../src/saved-copy.js';
import { createMcpServer } from '../src/server.js';
import { DOC_TXT, LINKS_CSV, R_TSV, startFakeRada } from './fake-rada.js';
import { stampFiles, stopClock } from './clock.js';

const DAY = 864e5;
const LAW = '1315-18'; // редакції 19.04.2020 … 28.08.2025 і майбутня
const INFO = '2939-17'; // редакція 08.08.2025
const REG = '376-2001-п'; // редакція 11.10.2025
const NONE = '950-2007-п'; // збереженого немає зовсім
const cardOf = (nreg) => `/laws/card/${nreg}.json`;
const textPath = (nreg, ed) => `/laws/show/${nreg}/ed${ed}.txt`;
const site = (nreg, ed = '') => `https://zakon.rada.gov.ua/laws/show/${nreg}${ed && `/ed${ed}`}`;
const LAW_TEXT = textPath(LAW, '20250828');
const REG_TEXT = textPath(REG, '20251011');
stopClock('2026-12-28T12:00:00+02:00'); // годинник стоїть: паузи після відмови й «сьогодні» не залежать від того, коли й як швидко йдуть тести
const OLD = new Date(Date.now() - 2 * DAY); // коли отримано збережені картки
const SAVED = dayOf(OLD);
const TODAY = dayOf(Date.now());
const MARK = `за збереженою копією від ${SAVED}`;
/** Перелік документів, у якому закон 2939-17 — тієї самої редакції, що й у картці. */
const INFO_DOC = DOC_TXT.replace('2939-VI\t\t0\t20240601', '2939-VI\t\t0\t20250808');
/** Порада повторити зараз: «повторіть перевірку завтра» чи «пізніше» — не вона. */
const AGAIN = /ще раз|за кілька хвилин|[Пп]овторіть (?:виклик|перевірку|запит)(?! (?:завтра|пізніше))/u;

/**
 * Три причини. first — перше речення відповіді зі збереженим; error — відмова, коли збереженого немає; sent — чи дійшов запит до порталу (ліміт і
 * квота зупиняють його ще на сервері); stop(s, n, path) — портал віддає ще n документів, а на наступному, path, — відмова.
 */
const CASES = {
  'добовий ліміт': {
    first: 'Вичерпано добовий ліміт завантажень із порталу Ради (оновиться завтра)',
    error: /Досягнуто добового ліміту запитів \(\d+\)/,
    short: 'вичерпано добовий ліміт',
    help: 'Сервер справний: нових даних він зможе попросити завтра, коли оновиться ліміт.',
    reason: 'на сьогодні вичерпано ліміт запитів до порталу Ради; повторіть перевірку завтра',
    sent: false,
    stop: (s, n) => (s.client.cfg.dailyRequestLimit = s.client.usageInfo().requests + n),
  },
  'квота ключа': {
    first: 'Вичерпано денну квоту вашого ключа на завантаження з порталу Ради (оновиться завтра)',
    error: /Вичерпано вашу добову квоту звернень до порталу Ради \(\d+\)/,
    short: 'вичерпано денну квоту вашого ключа',
    help: 'Сервер справний: нових даних для вашого ключа він зможе попросити завтра; якщо квоти замало, зверніться до адміністратора сервера.',
    reason: 'вичерпано вашу добову квоту звернень до порталу Ради; повторіть перевірку завтра або зверніться до адміністратора сервера',
    sent: false,
    stop: (s, n) => {
      s.client.quotaFor = (key) => (key === 'k1' ? n + 1 : 0);
      s.client._addKeyUsage('k1');
    },
  },
  403: {
    first: 'Портал закрив доступ до даних Ради (HTTP 403)',
    error: /Портал повернув 403 \(доступ заборонено\)/,
    short: 'портал закрив доступ',
    help: 'Сервер справний: нових даних зараз не віддає портал.',
    reason: 'портал Ради тимчасово не дає доступу; повторіть перевірку пізніше',
    sent: true,
    stop: (s, n, at) => (fake.state.fail = { [at]: Array(9).fill(403) }),
  },
};
/** Запити до відмови й сам відмовлений — якщо він дійшов до порталу. */
const asked = (c, before, at) => (c.sent ? [...before, at] : before);

let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-limits-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => reset());
function reset() {
  Object.assign(fake.state, { fail: {}, acts: {}, down: 0, docTxt: INFO_DOC, rTsv: R_TSV, linksCsv: LINKS_CSV });
  fake.requests.length = 0;
}

const paths = () => fake.requests.map((r) => r.path);
const textOf = (r) => r.content.map((c) => c.text).join('\n');
const cardFile = (dir, nreg) => path.join(dir, 'cards', `${safeName(nreg)}.json`);
const savedText = (dir, nreg, ed) => path.join(dir, 'texts', `${safeName(nreg)}@${ed}.txt`);

/** Сервер, який уже працював (див. saved-429.test.js): saved — { nreg: [редакції, тексти яких збережено] }; потім картки застаріли — усі, крім fresh. */
async function worked(saved = {}, { opts = {}, fresh = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir }));
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const server = createMcpServer({ client, index, links, ...opts });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  await index.ensure();
  await links.ensure();
  await client.getUpdates();
  await client.getDicts();
  for (const [nreg, eds] of Object.entries(saved)) {
    await client.getCard(nreg);
    for (const ed of eds) await client.getText(nreg, ed);
  }
  stampFiles(dir);
  for (const nreg of Object.keys(saved)) if (!fresh.includes(nreg)) fs.utimesSync(cardFile(dir, nreg), OLD, OLD);
  fake.requests.length = 0;
  const call = (name, args) => runWithKey('k1', () => mcp.callTool({ name, arguments: args }));
  return { client, index, links, dir, call, text: async (name, args) => textOf(await call(name, args)), close: () => mcp.close() };
}

/** Окремий тест на кожну причину. */
function each(title, run) {
  for (const [name, c] of Object.entries(CASES)) test(`${name}: ${title}`, () => run(c, name));
}

// ─── Один акт ─────────────────────────────────────────────────────────────

each('картку й текст показано зі збереженого, перший рядок називає справжню причину, зайвих запитів немає, квоти не витрачено', async (c) => {
  const s = await worked({ [LAW]: ['20250828'], [INFO]: ['20250808'] }, { opts: { compat: true } });
  c.stop(s, 0, cardOf(INFO));
  const before = [s.client.usageInfo().requests, s.client.keyUsageInfo('k1').requests];
  const known = `Чи немає новішої редакції, не перевірено (за переліком від ${TODAY} і стрічкою оновлень від ${TODAY} — немає).`;
  for (const [name, args] of [['get_act_card', { nreg: INFO }], ['get_act_text', { nreg: INFO, element: 'стаття 2' }]]) {
    fake.requests.length = 0;
    const r = await s.call(name, args);
    const lines = textOf(r).split('\n');
    assert.notEqual(r.isError, true, textOf(r));
    assert.equal(lines[0], `${c.first}. Це збережена копія: редакція від 08.08.2025, отримано ${SAVED}. ${known}`);
    assert.equal(lines[1], `Щоб звірити, чи немає новішої редакції, відкрийте поточну сторінку акта й подивіться дату редакції та статус у шапці: ${site(INFO)}`);
    assert.ok(textOf(r).includes(`Чинний (за карткою від ${SAVED})`), textOf(r));
    assert.doesNotMatch(textOf(r), /не відповідає|Збій|HTTP 429/);
    assert.deepEqual(paths(), asked(c, [], cardOf(INFO)), `${name}: не більше запитів, ніж до цієї зміни`);
  }
  fake.requests.length = 0;
  const doc = JSON.parse((await s.call('fetch', { id: INFO })).content[0].text);
  assert.ok(doc.text.startsWith(`${c.first}. Це збережена копія: `), doc.text);
  assert.equal(doc.metadata.saved_copy, `${c.first[0].toLowerCase()}${c.first.slice(1)}; збережена копія, отримано ${SAVED}`);
  assert.deepEqual(paths(), asked(c, [], cardOf(INFO)));
  if (!c.sent) assert.deepEqual([s.client.usageInfo().requests, s.client.keyUsageInfo('k1').requests], before, 'показ збереженого лічильників не змінює');
  await s.close();
});

test('добовий ліміт обсягу — та сама причина: «добовий ліміт завантажень», збережене показано', async () => {
  const s = await worked({ [INFO]: ['20250808'] });
  s.client.cfg.dailyByteLimit = 0;
  const t = await s.text('get_act_text', { nreg: INFO, element: 'стаття 2' });
  assert.ok(t.startsWith(`${CASES['добовий ліміт'].first}. Це збережена копія: `), t);
  assert.deepEqual(paths(), []);
  await s.close();
});

test('403 на картку, а довідників на сервері немає: картку показано зі збереженого, довідників у порталу не просимо', async () => {
  const s = await worked({ [LAW]: [] });
  const known = await s.text('get_act_card', { nreg: LAW });
  fs.utimesSync(cardFile(s.dir, LAW), OLD, OLD);
  fs.rmSync(path.join(s.dir, 'dicts'), { recursive: true, force: true });
  s.client._memo.clear();
  fake.requests.length = 0;
  CASES[403].stop(s, 0, cardOf(LAW));
  const t = await s.text('get_act_card', { nreg: LAW });
  assert.ok(t.includes(`Чинний (за карткою від ${SAVED})`), t);
  assert.deepEqual(paths(), [cardOf(LAW)]);
  await s.close();
  // Довідники є, хоч би й давні: назви видів і видавників у картці — ті самі, що за роботи порталу.
  reset();
  const old = await worked({ [LAW]: [] });
  for (const f of fs.readdirSync(path.join(old.dir, 'dicts'))) fs.utimesSync(path.join(old.dir, 'dicts', f), new Date(Date.now() - 40 * DAY), new Date(Date.now() - 40 * DAY));
  old.client._memo.clear();
  CASES[403].stop(old, 0, cardOf(LAW));
  const named = await old.text('get_act_card', { nreg: LAW });
  const own = known.split('\n').find((l) => l.includes('Верховна Рада'));
  assert.ok(own && named.includes(own), named);
  assert.deepEqual(paths(), [cardOf(LAW)]);
  await old.close();
});

each('відомо про новішу редакцію або інший статус — збереженого як чинного не показано, названо причину і що робити', async (c) => {
  for (const [docTxt, why] of [
    [INFO_DOC.replace('Про стандартизацію\t5\t', 'Про стандартизацію\t1\t'), `${c.first}, а статус акта розходиться: за переліком документів від ${TODAY} — «Втратив чинність», у збереженій копії — «Чинний» (`],
    [INFO_DOC.replace('1315-VII\t\t0\t20250828', '1315-VII\t\t0\t20261220'), `${c.first}, а збережена копія застаріла: за переліком документів від ${TODAY} є новіша редакція — від 20.12.2026 (`],
  ]) {
    reset();
    fake.state.docTxt = docTxt;
    const s = await worked({ [LAW]: ['20250828'] });
    c.stop(s, 0, cardOf(LAW));
    const r = await s.call('get_act_card', { nreg: LAW });
    const lines = textOf(r).split('\n');
    assert.equal(r.isError, true);
    assert.ok(lines[0].startsWith(why), lines[0]);
    assert.equal(lines[1], `Копії як чинного тексту не показано. ${c.help}`);
    assert.equal(lines[2], `Що робити: відкрийте поточну сторінку акта самі за посиланням ${site(LAW)} і вставте потрібну статтю разом із рядком про редакцію з шапки сторінки («Редакція від …»).`);
    assert.doesNotMatch(textOf(r), /не відповідає|Збій|Статус:|HTTP 429/);
    assert.doesNotMatch(textOf(r), AGAIN);
    assert.deepEqual(paths(), asked(c, [], cardOf(LAW)));
    await s.close();
  }
});

each('картки немає, а перелік називає ту саму редакцію — текст із позначкою, що звірено лише за переліком', async (c) => {
  const s = await worked({ [INFO]: ['20250808'] });
  fs.rmSync(cardFile(s.dir, INFO));
  c.stop(s, 0, cardOf(INFO));
  const t = await s.text('get_act_text', { nreg: INFO, element: 'стаття 2' });
  assert.ok(t.startsWith(`${c.first}. Картки акта не отримано; це збережений текст: редакція від 08.08.2025. Редакцію і статус звірено лише за переліком документів від ${TODAY}. `), t);
  assert.ok(t.includes('Тестова норма статті 2'), t);
  assert.deepEqual(paths(), asked(c, [], cardOf(INFO)));
  await s.close();
});

each('збереженого немає — відмова з тією самою причиною; повторити одразу не радимо', async (c) => {
  const s = await worked({ [INFO]: [] });
  c.stop(s, 0, cardOf(NONE));
  for (const [name, args] of [['get_act_card', { nreg: NONE }], ['get_act_text', { nreg: NONE }]]) {
    fake.requests.length = 0;
    const r = await s.call(name, args);
    assert.equal(r.isError, true);
    assert.match(textOf(r).split('\n')[0], c.error);
    assert.doesNotMatch(textOf(r), /збережен/);
    assert.doesNotMatch(textOf(r), AGAIN);
    assert.match(textOf(r), c.sent ? /пізніше/ : /завтра/);
    assert.deepEqual(paths(), asked(c, [], cardOf(NONE)));
  }
  await s.close();
});

// ─── Попередня редакція замість чинної ─────────────────────────────────────

const ACT = '777-20';
const ACT_EDS = ['20200101', '20220101', '20250101'];
const actText = (ed) => ['ЗАКОН УКРАЇНИ', 'Про тестову справу', 'Стаття 1. Перша', `1. Норма першої статті, редакція ${ed}.`].join('\r\n');
const ACT_TEXT = textPath(ACT, '20250101');
function addAct(eds = ACT_EDS.map((datred) => ({ datred: Number(datred) }))) {
  const poddat = eds.at(-1).datred;
  const card = { nreg: ACT, nazva: 'Про тестову справу', status: 5, orgdat: 20200101, orgnum: '777-IX', poddat, types: '1', org: 1, eds };
  fake.state.acts = { [ACT]: { card, texts: Object.fromEntries(eds.map((e) => [e.datred, actText(e.datred)])) } };
}

each('чинної редакції не отримано, а раніша є: get_act_text і fetch — під написом «Це не чинна редакція»; назвали редакцію — іншої не даємо', async (c) => {
  addAct();
  const s = await worked({ [ACT]: ['20220101'] }, { opts: { compat: true } });
  c.stop(s, 1, ACT_TEXT); // картку портал ще віддасть
  const t = await s.text('get_act_text', { nreg: ACT, element: 'стаття 1' });
  const lines = t.split('\n');
  assert.ok(lines[0].startsWith(`Чинної редакції від 01.01.2025 не отримано: ${c.first[0].toLowerCase()}${c.first.slice(1)}.`), t);
  assert.equal(lines[1], 'Нижче — збережена попередня редакція від 01.01.2022. Це не чинна редакція: відтоді акт змінено.');
  assert.ok(t.includes(`Чинна редакція — відкрийте її самі: ${site(ACT, '20250101')}`), t);
  assert.ok(t.indexOf('редакція 20220101') > t.indexOf('Асистентові: текст нижче — не чинна норма'), t);
  assert.doesNotMatch(t, /Чинний|HTTP 429/);
  assert.deepEqual(paths(), asked(c, [cardOf(ACT)], ACT_TEXT));
  const doc = JSON.parse((await s.call('fetch', { id: ACT })).content[0].text);
  assert.equal(doc.id, `${ACT}@20220101`);
  assert.equal(doc.title, 'Про тестову справу (попередня редакція від 01.01.2022 — НЕ ЧИННА)');
  const named = await s.call('get_act_text', { nreg: ACT, edition: '01.01.2025' });
  assert.equal(named.isError, true);
  assert.doesNotMatch(textOf(named), /попередн|Норма першої статті/);
  await s.close();
});

each('збережений текст чинної редакції застарів за карткою, а свіжого не отримано: попередня — із застереженням, і вдруге теж', async (c) => {
  const eds = [...ACT_EDS.map((d) => ({ datred: Number(d) })), { datred: 20261215, pidstava: '1-20' }];
  addAct(eds);
  const s = await worked({ [ACT]: ['20250101', '20261215'] });
  const meta = `${savedText(s.dir, ACT, '20261215')}.meta.json`;
  fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), savedAt: '2026-12-01T10:00:00.000Z' }));
  addAct(eds.map((e) => (e.datred === 20261215 ? { ...e, pidstava: '2-20' } : e)));
  c.stop(s, 1, textPath(ACT, '20261215'));
  for (let k = 0; k < 2; k++) {
    const t = await s.text('get_act_text', { nreg: ACT });
    assert.match(t, /^Чинної редакції від 15\.12\.2026 не отримано: текст редакції від 15\.12\.2026, збережений \S+, застарів: /);
    assert.match(t.split('\n')[0], c.error);
    assert.match(t, /збережена попередня редакція від 01\.01\.2025\. Це не чинна редакція/);
    assert.ok(t.includes('редакція 20250101') && !t.includes('редакція 20261215'), t);
  }
  assert.deepEqual(paths(), asked(c, [cardOf(ACT)], textPath(ACT, '20261215')), 'удруге — без запиту');
  await s.close();
});

// ─── Перевірки кількох актів ───────────────────────────────────────────────

const LAW_NAME = 'Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»';
const INFO_NAME = 'Закону України від 13.01.2011 № 2939-VI «Про доступ до публічної інформації»';
const REG_NAME = 'Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376';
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
  each(`${tool} — на тексті першого акта відмова, другий перевірено за збереженим, позначка — у кожному рядку`, async (c) => {
    const s = await worked({ [LAW]: [], [INFO]: ['20250808'] });
    c.stop(s, 1, LAW_TEXT);
    const t = await s.text(tool, args);
    assert.deepEqual(paths(), asked(c, [cardOf(LAW)], LAW_TEXT), 'після відмови — жодного запиту');
    assert.ok(t.startsWith(`${c.first}. За збереженою копією перевірено актів: 1 з `), t);
    assert.ok(t.includes(`${INFO} — ${site(INFO)}`), 'посилання на поточну сторінку для звірки');
    const about = t.split('\n').slice(2).filter((l) => INFO_LINE.test(l) && CLAIM.test(l) && !/^(?:Передано|• Передано|Отримано текст|Проєкт виключає|\| \*\*)/.test(l));
    assert.ok(about.length || tool === 'make_comparison_table', t);
    assert.deepEqual(about.filter((l) => !l.includes(MARK)), [], t);
    assert.doesNotMatch(t, AGAIN, t);
    assert.doesNotMatch(t, /не відповідає[ ,.]|Збій на боці|HTTP 429|в цьому виклику/, t);
    // Закону, тексту якого немає, перевіреним не названо, а причина — справжня.
    assert.ok(c.error.test(t) || t.includes(c.reason), t);
    if (tool === 'check_references') assert.doesNotMatch(t, /статті 23: є|✔/);
    if (tool === 'check_amendments') assert.equal(t.split(`| можна застосувати — ${MARK}`).length - 1, 2, t);
    if (tool === 'make_comparison_table') assert.ok(t.includes('**Нова** норма') && t.includes(`(Чинний — ${MARK})`), t);
    if (tool === 'check_project') {
      assert.ok(t.includes(c.reason), t);
      assert.doesNotMatch(t, /сервер має до цього застереження/, 'усі поля звіт знає');
    }
    await s.close();
  });

  each(`${tool} — від актів є лише попередні редакції або нічого: «не перевірено» з причиною, попередніх не взято`, async (c) => {
    for (const saved of [true, false]) {
      reset();
      const s = await worked(saved ? { [LAW]: ['20200419'], [INFO]: ['20250808'] } : {});
      if (saved) fs.renameSync(savedText(s.dir, INFO, '20250808'), savedText(s.dir, INFO, '20110113'));
      c.stop(s, 1, LAW_TEXT);
      const t = await s.text(tool, args);
      assert.deepEqual(paths(), asked(c, [cardOf(LAW)], LAW_TEXT));
      assert.doesNotMatch(t, /: є[ ;|—]|(?<!\p{L})дослівно(?! \d)|\| можна застосувати|Нова норма<|попередня редакція від/u, t);
      assert.doesNotMatch(t, /перевірено актів: [12] з/, t);
      assert.match(t, /не перевірено|не вдалося перевірити|Не перевірено|не отримав/, t);
      assert.ok(c.error.test(t) || t.includes(c.reason), t);
      assert.doesNotMatch(t, AGAIN, t);
      await s.close();
    }
  });
}

each('check_act_editions — решту актів звірено за збереженими картками; неперевірений не рахується перевіреним', async (c) => {
  const s = await worked({ [LAW]: [], [INFO]: [], [REG]: [] });
  c.stop(s, 1, cardOf(LAW));
  const t = await s.text('check_act_editions', { acts: [{ nreg: REG, edition: '11.10.2025' }, { nreg: LAW, edition: '28.08.2025' }, { nreg: INFO, edition: '08.08.2025' }, { nreg: NONE }] });
  assert.deepEqual(paths(), asked(c, [cardOf(REG)], cardOf(LAW)));
  assert.ok(t.startsWith(`${c.first}. За збереженою копією перевірено актів: 2 з 4 — `), t);
  assert.ok(t.includes(`\nПеревірено актів: 3; змінилось: 0; за збереженою копією (чи немає новіших редакцій, не перевірено): 2; не вдалося перевірити, бо ${c.short}: 1.\n`), t);
  assert.match(t.split('\n').find((l) => l.startsWith(NONE)), c.error);
  assert.doesNotMatch(t, AGAIN);
  await s.close();
});

each('draft_amendments — текст змін складено за збереженим, з позначкою; є лише попередня редакція — відмова', async (c) => {
  const args = { nreg: INFO, changes: [{ element: 'стаття 2', text: 'Стаття 2. Тестова стаття\n1. Нова норма статті 2.' }] };
  const s = await worked({ [INFO]: ['20250808'] });
  c.stop(s, 0, cardOf(INFO));
  const t = await s.text('draft_amendments', args);
  assert.ok(t.startsWith(`${c.first}. `) && t.includes(MARK), t);
  assert.deepEqual(paths(), asked(c, [], cardOf(INFO)));
  fs.renameSync(savedText(s.dir, INFO, '20250808'), savedText(s.dir, INFO, '20110113'));
  const r = await s.call('draft_amendments', args);
  assert.equal(r.isError, true);
  assert.doesNotMatch(textOf(r), /Нова норма|попередн/);
  await s.close();
});

each('застаріла копія акта у звітах: коротка причина — без подробиць у кожному рядку, посилання для звірки є', async (c) => {
  fake.state.docTxt = INFO_DOC.replace('1315-VII\t\t0\t20250828', '1315-VII\t\t0\t20261220');
  const s = await worked({ [LAW]: ['20250828'], [INFO]: ['20250808'] });
  c.stop(s, 0, cardOf(LAW));
  const t = await s.text('make_comparison_table', { text: CHANGES });
  assert.ok(t.split('\n').some((l) => l.includes(LAW) && l.includes(`${c.first}, а збережена копія застаріла`) && !l.includes('за переліком документів від')), t);
  assert.ok(t.includes(site(LAW, '20261220')), t);
  await s.close();
});

// ─── Не вистачило часу, а далі — відмова ───────────────────────────────────

each('акт, на який не вистачило часу до відмови, після неї беремо зі збереженого — жоден запит на нього не йде', async (c) => {
  // Перший акт беремо завжди; на картку й текст другого часу вже немає, а на сам лише текст третього — ще є, і на ньому відмова.
  const changes = [CHANGES.split('\n')[0], `2. Статтю 5 ${INFO_NAME} виключити.`, `3. Пункт 10 ${REG_NAME} виключити.`].join('\n');
  const refs = `Відповідно до статті 23 ${LAW_NAME}, статті 2 ${INFO_NAME} та пункту 5 ${REG_NAME}.`;
  for (const [name, text, fn] of [
    ['check_amendments', changes, async (p) => amendmentsText(amendmentsView(await checkAmendments(p)))],
    ['make_comparison_table', changes, async (p) => tableReportText(tableReportView(await makeComparisonTable(p)))],
    ['check_references', refs, async (p) => referencesText(referencesView(await checkReferences(p)))],
    ['check_project', changes, PROJECT],
  ]) {
    reset();
    const s = await timed({ [INFO]: ['20250808'], [REG]: [] }, [REG], text);
    await s.client.getText(LAW, '30000101');
    fs.rmSync(cardFile(s.dir, LAW));
    fake.requests.length = 0;
    // check_references: картка першого акта й текст третього; решта — картка й текст першого, текст третього.
    c.stop(s, 2, REG_TEXT);
    const t = await s.run(fn);
    assert.deepEqual(paths(), asked(c, [cardOf(LAW), LAW_TEXT], REG_TEXT), name);
    assert.ok(t.includes(MARK), `${name}\n${t}`);
    assert.doesNotMatch(t, /• 2939-17 —[^\n]*не перевірено:|Не перевірено[:*][^\n]*(?:2939-17|публічної інформації)/u, `${name}\n${t}`);
    assert.doesNotMatch(t, AGAIN, `${name}\n${t}`);
    assert.ok(c.error.test(t) || t.includes(c.reason), `${name}\n${t}`);
    await s.close();
  }
});

each('check_project: на зміни до акта не вистачило часу, а його картку в посиланнях покрила копія — причина в першому рядку, зміни перевірено чи названо відмову', async (c) => {
  // Елемент названо не біля назви акта, тож посиланням потрібна лише картка (один запит), а змінам — картка й текст (два).
  const text = `${CHANGES.split('\n')[0]}\n2. У ${INFO_NAME.replace('Закону', 'Законі')}:\n1) статтю 5 виключити.`;
  for (const withText of [true, false]) {
    reset();
    const s = await timed({ [INFO]: withText ? ['20250808'] : [] }, [], text);
    await s.client.getText(LAW, '30000101');
    fs.rmSync(cardFile(s.dir, LAW));
    fake.requests.length = 0;
    c.stop(s, 2, cardOf(INFO));
    const t = await s.run(PROJECT);
    assert.deepEqual(paths(), asked(c, [cardOf(LAW), LAW_TEXT], cardOf(INFO)));
    assert.doesNotMatch(t, AGAIN, t);
    assert.doesNotMatch(t, /не встиг/, t);
    if (withText) assert.ok(t.startsWith(`${c.first}. За збереженою копією перевірено актів: 1 з 2 — `), t);
    else assert.ok(t.includes(`Перевірку не завершено: перевірено 1 з 2 актів; ${c.reason}.`), t);
    await s.close();
  }
});

each('check_project: зміни перевірено вдруге з диска — причину, відому з першого разу (404, на дату акта ще не було), відмова не підміняє', async (c) => {
  const text = `${CHANGES.split('\n')[0]}\n2. У ${INFO_NAME.replace('Закону', 'Законі')}:\n1) статтю 5 виключити.`;
  for (const [name, date, before, own] of [
    ['404', null, [cardOf(LAW), LAW_TEXT, LAW_TEXT], /на порталі Ради немає картки або тексту цієї редакції/],
    ['дата', '20120101', [cardOf(LAW)], /на 01\.01\.2012[^\n]*ще не було/],
  ]) {
    reset();
    const s = await timed({ [INFO]: ['20250808'] }, [], text);
    fs.copyFileSync(savedText(s.dir, INFO, '20250808'), savedText(s.dir, INFO, '20110113')); // імітація порталу цієї редакції не має
    c.stop(s, before.length, cardOf(INFO));
    if (!date) Object.assign(fake.state.fail, { [LAW_TEXT]: [404, 404] });
    const t = await s.run((p) => PROJECT({ ...p, date }));
    assert.deepEqual(paths(), asked(c, before, cardOf(INFO)), name);
    const law = t.split('\n').filter((l) => /Не перевірено\*\*|ще не було/.test(l) && l.includes('Про стандартизацію'));
    assert.ok(law.length && law.every((l) => own.test(l) && !l.includes(c.reason)), `${name}\n${t}`);
    assert.doesNotMatch(t, AGAIN, t);
    await s.close();
  }
});

each('check_amendment_effects: на один пов’язаний акт не вистачило часу, відмову на картку іншого покрила копія — «викличте ще раз» немає', async (c) => {
  const PROC = '1178-2022-п';
  for (const saved of [true, false]) {
    reset();
    const card = { nreg: PROC, nazva: 'Про затвердження Порядку тестування', status: 5, orgdat: 20221018, orgnum: '1178', poddat: 20241115, types: '2', org: 2, eds: [{ datred: 20241115 }] };
    fake.state.acts = { [PROC]: { card, texts: { 20241115: 'ПОСТАНОВА\r\nПро затвердження Порядку тестування\r\n1. Затвердити Порядок.' } } };
    fake.state.linksCsv = `${LINKS_CSV}\n9,6,p,6\n3,6,p,6`; // 376-2001-п і 1178-2022-п посилаються на 2939-17; першою переглядають новішу
    const s = await worked({ [INFO]: ['20250808'], [REG]: ['20251011'], ...(saved && { [PROC]: ['20241115'] }) }, { fresh: [INFO] });
    let asks = 0;
    s.client.estimateWaitMs = () => (asks++ ? 0 : 1e6); // черга до порталу довга лише на початку: на 1178-2022-п часу немає, далі — є
    c.stop(s, 0, cardOf(REG));
    const p = { text: `3. Статтю 5 ${INFO_NAME} виключити.`, client: s.client, index: s.index, links: s.links, linksState: 'ready', budgetMs: 1500, now: () => 0, mayOverrun: false };
    const t = await runWithKey('k1', async () => {
      const res = await checkAmendmentEffects(p);
      return effectsText(effectsView(res), res);
    });
    assert.deepEqual(paths(), asked(c, [], cardOf(REG)));
    assert.doesNotMatch(t, AGAIN, t);
    assert.match(t, saved ? /переглянуто 2 з 2 [^\n]*за збереженою копією: 2/ : /переглянуто 1 з 2 [^\n]*за збереженою копією: 1/, t);
    if (!saved) assert.match(t, /після зупинки/, t);
    await s.close();
  }
});

// ─── Порада «повторіть» ────────────────────────────────────────────────────

const QUOTE = `Статтею 23 ${LAW_NAME} встановлено: «Зовсім інші слова, яких у цьому законі ніколи не було».`;

each('цитата не збіглася, а попередніх редакцій немає: повторити одразу не радить ні check_references, ні check_project', async (c) => {
  for (const tool of ['check_references', 'check_project']) {
    reset();
    const s = await worked({ [LAW]: ['20250828'] }, { fresh: [LAW] });
    const seen = [];
    fake.state.fail = {};
    // Яку саме попередню редакцію просить перевірка, каже картка: перший запит тексту — він і відмовлений.
    const { client } = s;
    const get = client.getText.bind(client);
    client.getText = (nreg, ed, o) => {
      if (ed && ed !== '20250828') seen.push(ed);
      return get(nreg, ed, o);
    };
    const prev = JSON.parse(fs.readFileSync(cardFile(s.dir, LAW), 'utf8')).eds.map((e) => String(e.datred)).filter((d) => d < '20250828').sort().at(-1);
    c.stop(s, 0, textPath(LAW, prev));
    const t = await s.text(tool, { text: QUOTE });
    assert.deepEqual(seen, [prev], tool);
    assert.deepEqual(paths(), asked(c, [], textPath(LAW, prev)), tool);
    assert.match(t, /[Пп]опередню редакцію отримати не вдалося/, t);
    assert.doesNotMatch(t, AGAIN, t);
    assert.doesNotMatch(t, /\.\.(?!\.)/, t);
    if (tool === 'check_references') assert.match(t, c.error, t);
    else assert.ok(t.startsWith(`Перевірку не завершено: не всі редакції переглянуто; ${c.reason}.`), t);
    await s.close();
  }
});

/** Перевірки напряму: час стоїть, а кожен запит «коштує» секунду, тож у межу 1,5 с уміщається один документ (перший — завжди). */
async function timed(saved, fresh, text, budgetMs = 1500) {
  const s = await worked(saved, { fresh });
  s.client.estimateWaitMs = (n) => n * 1000;
  const p = { text, client: s.client, index: s.index, links: s.links, linksState: 'ready', budgetMs, now: () => 0 };
  return { ...s, run: (fn) => runWithKey('k1', () => fn(p)) };
}
const PROJECT = async (p) => projectText(projectView(await checkProject(p)));

each('check_project: відмова на змінах доходить до посилань — «не встиг, повторіть» не пишемо', async (c) => {
  const s = await timed({ [LAW]: [] }, [], `${CHANGES.split('\n')[0]}\nВідповідно до статті 2 ${INFO_NAME}.`, 900); // після змін часу вже немає
  c.stop(s, 1, LAW_TEXT);
  const t = await s.run(PROJECT);
  assert.deepEqual(paths(), asked(c, [cardOf(LAW)], LAW_TEXT));
  assert.ok(t.startsWith(`Перевірку не завершено: перевірено 0 з 2 актів; ${c.reason}.`), t);
  assert.doesNotMatch(t, AGAIN, t);
  assert.doesNotMatch(t, /не встиг/, t);
  await s.close();
});

each('check_project: відмова на посиланнях доходить до наслідків змін — «не встигли — N, повторіть» не пишемо', async (c) => {
  fake.state.linksCsv = `${LINKS_CSV}\n9,6,p,6`; // 376-2001-п посилається на 2939-17
  const s = await timed({ [INFO]: ['20250808'] }, [INFO], `3. Статтю 5 ${INFO_NAME} виключити.\nВідповідно до статті 23 ${LAW_NAME}.`);
  c.stop(s, 0, cardOf(LAW));
  const t = await s.run(PROJECT);
  assert.deepEqual(paths(), asked(c, [], cardOf(LAW)));
  assert.doesNotMatch(t, AGAIN, t);
  assert.doesNotMatch(t, /не встигли/, t);
  assert.match(t, new RegExp(`переглянуто 0 з \\d+ акт\\p{L}+; ${c.sent ? 'портал закрив доступ' : c.short} — \\d`, 'u'), t);
  await s.close();
});

each('картки всіх актів — зі збереженого, а чогось бракує: check_project називає причину першим рядком, хоч помилки жодна перевірка не дістала', async (c) => {
  // Закон 1315-VII — свіжий у кеші, закон 2939-VI — збережений; попередньої редакції для цитати немає, і просити її вже не можна.
  const s = await worked({ [LAW]: ['20250828'], [INFO]: ['20250808'] }, { fresh: [LAW] });
  c.stop(s, 0, cardOf(INFO));
  const t = await s.text('check_project', { text: `Відповідно до статті 2 ${INFO_NAME}.\n${QUOTE}` });
  assert.deepEqual(paths(), asked(c, [], cardOf(INFO)));
  assert.ok(t.includes(`не всі редакції переглянуто; ${c.reason}.`), t);
  assert.doesNotMatch(t, AGAIN, t);
  await s.close();
});

test('збереженого вистачило на все: check_project не пише «Перевірку не завершено»', async () => {
  for (const c of Object.values(CASES)) {
    reset();
    const s = await worked({ [INFO]: ['20250808'] });
    c.stop(s, 0, cardOf(INFO));
    const t = await s.text('check_project', { text: `Відповідно до статті 2 ${INFO_NAME}.` });
    assert.ok(t.startsWith(`${c.first}. За збереженою копією перевірено актів: 1 з 1 — `), t);
    assert.doesNotMatch(t, /Перевірку не завершено/, t);
    assert.deepEqual(paths(), asked(c, [], cardOf(INFO)));
    await s.close();
  }
});

each('на один акт не вистачило часу, а далі — відмова: повторити одразу не радить жодна перевірка', async (c) => {
  // Перший акт беремо завжди; на картку й текст другого часу вже немає, а на сам лише текст третього — ще є, і на ньому відмова.
  const changes = [CHANGES.split('\n')[0], `2. Статтю 5 ${INFO_NAME} виключити.`, `3. Пункт 10 ${REG_NAME} виключити.`].join('\n');
  const refs = `Відповідно до статті 23 ${LAW_NAME}, статті 2 ${INFO_NAME} та пункту 5 ${REG_NAME}.`;
  for (const [name, text, fn] of [
    ['check_amendments', changes, async (p) => amendmentsText(amendmentsView(await checkAmendments(p)))],
    ['make_comparison_table', changes, async (p) => tableReportText(tableReportView(await makeComparisonTable(p)))],
    ['check_references', refs, async (p) => referencesText(referencesView(await checkReferences(p)))],
    ['check_project', changes, PROJECT],
  ]) {
    reset();
    const s = await timed({ [REG]: [] }, [REG], text);
    // Майбутню редакцію першого закону беремо з кешу: інакше на неї пішов би ще один запит.
    await s.client.getText(LAW, '30000101');
    fs.rmSync(cardFile(s.dir, LAW));
    fake.requests.length = 0;
    c.stop(s, 2, REG_TEXT);
    const t = await s.run(fn);
    assert.deepEqual(paths(), asked(c, [cardOf(LAW), LAW_TEXT], REG_TEXT), name);
    assert.doesNotMatch(t, AGAIN, `${name}\n${t}`);
    assert.ok(t.split('\n').some((l) => l.includes(INFO) && /не перевірено|не отримано/.test(l)) || name === 'check_project' || name === 'check_references', `${name}\n${t}`); // у цих двох акт названо інакше; причину звіряє наступний рядок
    assert.ok(c.error.test(t) || t.includes(c.reason), `${name}\n${t}`);
    await s.close();
  }
});

// ─── Збірка 30.12.2026: #271, #272 і #273 в одному звіті ───────────────────

/** Закону № 2939-VI у сервера немає; наступна зміна йде після нового тексту, у якому не закрито лапку; посилання — на кілька частин і на частину, якої сервер не читає. */
const TOGETHER = [
  'Кабінет Міністрів України постановляє:',
  `1. Статтю 5 ${INFO_NAME} виключити.`,
  `2. Внести до ${REG_NAME} такі зміни:`,
  '1) пункт 3 викласти в такій редакції:',
  '«3. Держатель Реєстру – товариство «Вулик», яке веде облік.',
  '2) пункт 9 виключити.',
  `3. Рішення ухвалюють відповідно до частин першої – третьої статті 23 ${LAW_NAME}.`,
  `4. Строки визначають за останньою частиною статті 2 ${LAW_NAME} та частинами першою – третьою статті 7 ${INFO_NAME}.`,
].join('\n');
const lineWith = (t, re) => t.split('\n').find((l) => re.test(l)) ?? '';

async function together(s, mark, noText) {
  const text = TOGETHER;
  const refs = await s.text('check_references', { text });
  const range = lineWith(refs, /^\| \d+ \| .*статті 23/);
  // Перевірено кожну частину проміжку, а не лише крайні; якої немає — про ту й сказано.
  for (const part of ['першої', 2]) assert.match(range, new RegExp(`частин ${part} статті 23: є${mark}`), refs);
  assert.match(range, new RegExp(`частин третьої статті 23: НЕМАЄ${mark}`), refs);
  assert.match(lineWith(refs, /^\| \d+ \| .*статті 2 Закону України від 05/), new RegExp(`статті 2: є${mark}; частину посилання не прочитано`), refs);
  assert.doesNotMatch(refs, /статті 7: (?:є|НЕМАЄ)/, refs); // тексту закону немає — жодної відповіді про його частини

  const changes = await s.text('check_amendments', { text });
  assert.match(changes, /Можна застосувати: 2; .*з помилками: 0; не розпізнано або не перевіряється автоматично: 0; не перевірено, бо немає тексту акта: 1[.;]/, changes);
  assert.equal(/немає тексту акта: 1; з них за збереженою копією: 2\./.test(changes), Boolean(mark), changes);
  assert.match(lineWith(changes, /^\| \d+ \| 4 \|/), new RegExp(`пункт 3 .*можна застосувати${mark}`), changes);
  assert.match(lineWith(changes, /^\| \d+ \| 6 \|/), new RegExp(`пункт 9 .*можна застосувати${mark}`), changes); // не частина нового тексту пункту 3
  assert.match(changes.split('Не перевірено, бо немає тексту акта')[1] ?? '', /^[^\n]*\n• рядок 2 — стаття 5 виключити: не (?:вдалося перевірити|перевірено)/, changes);

  const project = await s.text('check_project', { text });
  assert.match(lineWith(project, /^\| 1 \| пункт 3, рядок 7/), new RegExp(`Частини третьої у статті 23 немає: остання — друга${mark && ` \\(${MARK}\\)`}`), project);
  assert.match(lineWith(project, /^- \*\*Не перевірено\*\*/), new RegExp(`зміни \\(рядок 2\\), посилання \\(рядки 2, 8\\): Закон «Про доступ до публічної інформації» — ${noText}`), project);
  assert.match(lineWith(project, /^- \*\*Підпункт 2, рядок 6 \(пункт 9 — виключити\)/), new RegExp(`зміну можна внести, але після виключення пункту 9 нумерацію .* не змінено${mark && ` \\(${MARK}\\)`}`), project);
  assert.match(lineWith(project, /Посилання, які сервер не перевірив/), /рядок 8 — .*частину посилання не прочитано: «останн/, project);
  assert.doesNotMatch(project, /Сервер не розібрав/, project);
  return [refs, changes, project];
}

each('посилання на кілька частин, зміна після незакритої лапки, акт без тексту й позначка копії — в одному звіті', async (c) => {
  const s = await worked({ [LAW]: ['20250828'], [REG]: ['20251011'] });
  c.stop(s, 0, cardOf(INFO));
  if (c.sent) for (const nreg of [LAW, REG]) fake.state.fail[cardOf(nreg)] = Array(9).fill(403);
  for (const t of await together(s, ` — ${MARK}`, c.reason)) {
    assert.match(t, /^[^\n]*\. За збереженою копією перевірено актів: (?:2 з 3|1 з 2) — /, t); // check_amendments рахує лише змінювані акти
    assert.ok(t.startsWith(`${c.first}. `), t);
    assert.doesNotMatch(t, AGAIN, t);
  }
  await s.close();
});

test('те саме, коли портал працює, а тексту одного акта немає: позначок копії немає, причина — своя', async () => {
  const s = await worked({ [LAW]: ['20250828'], [REG]: ['20251011'] }, { fresh: [LAW, REG] });
  fake.state.fail = { [textPath(INFO, '20250808')]: Array(9).fill(404) };
  for (const t of await together(s, '', 'на порталі Ради немає картки або тексту цієї редакції')) assert.doesNotMatch(t, /за збереженою копією|Вичерпано|закрив доступ/, t);
  await s.close();
});
