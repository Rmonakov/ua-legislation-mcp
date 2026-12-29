// Портал Ради не відповідає (задача 220): збережена копія з позначкою замість відмови, а застаріла чи незвірена копія — відмова.
// Без мережі: імітація порталу (test/fake-rada.js). fake.state.down — портал не віддає карток і текстів, fake.state.fail — окремі збої.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { httpGet } from '../src/http.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { RadaClient } from '../src/rada-client.js';
import { runWithKey } from '../src/request-context.js';
import { Copies, OUTAGE_ASSISTANT, conflictMessage, copiedAct, copiesLine, copyConflict, dayOf } from '../src/saved-copy.js';
import { safeName } from '../src/format.js';
import { SERVER_INSTRUCTIONS, createMcpServer } from '../src/server.js';
import { DOC_TXT, R_TSV, startFakeRada } from './fake-rada.js';

const DAY = 864e5;
const LAW = '1315-18';
const REG = '376-2001-п';
const CARD = `/laws/card/${LAW}.json`;
const REG_CARD = `/laws/card/${REG}.json`;
const TEXT = `/laws/show/${LAW}/ed20250828.txt`;
const LINK = `https://zakon.rada.gov.ua/laws/show/${LAW}/ed20250828`;
const OLD = new Date(Date.now() - 2 * DAY); // коли отримано збережені картки
const SAVED = dayOf(OLD);
const TODAY = dayOf(Date.now());
const MARK = `за збереженою копією від ${SAVED}`;
const FIRST = `Портал Ради зараз не відповідає. Це збережена копія: редакція від 28.08.2025, отримано ${SAVED}. Чи немає новішої редакції, не перевірено (за переліком від ${TODAY} і стрічкою оновлень від ${TODAY} — немає).`;

const PAGE = `https://zakon.rada.gov.ua/laws/show/${LAW}`; // поточна сторінка — без дати
const CHECK = `Щоб звірити, чи немає новішої редакції, відкрийте поточну сторінку акта й подивіться дату редакції та статус у шапці: ${PAGE}`;

let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-copy-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  Object.assign(fake.state, { fail: {}, down: 0, docTxt: DOC_TXT, rTsv: R_TSV });
  fake.requests.length = 0;
});

const mk = (dir, extra = {}) => new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...extra }));
const paths = () => fake.requests.map((r) => r.path);
const count = (p) => paths().filter((x) => x === p).length;
const textOf = (r) => r.content.map((c) => c.text).join('\n');
const cardFile = (dir, nreg) => path.join(dir, 'cards', `${safeName(nreg)}.json`);

/** Сервер MCP зі справжнім клієнтом порталу в пам'яті. */
async function connect(client, opts = {}) {
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const server = createMcpServer({ client, index, links, ...opts });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  await index.ensure();
  await links.ensure();
  return { client, index, links, call: (name, args) => mcp.callTool({ name, arguments: args }), text: async (name, args) => textOf(await mcp.callTool({ name, arguments: args })), close: () => mcp.close() };
}

/** Усі картки в кеші — ніби їх отримано позавчора (термін придатності картки — 6 год). */
function age(dir, at = OLD) {
  const cards = path.join(dir, 'cards');
  if (fs.existsSync(cards)) for (const f of fs.readdirSync(cards)) fs.utimesSync(path.join(cards, f), at, at);
}

/**
 * Сервер, який уже працював: calls — що запитували, поки портал відповідав; потім картки застаріли. feed: false — стрічки оновлень на сервері немає.
 */
async function worked(calls = [], { feed = true, opts = {}, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  fake.state.down = 0;
  const s = await connect(mk(dir, env), opts);
  if (feed) await s.client.getUpdates();
  await s.client.getDicts();
  for (const [name, args] of calls) assert.notEqual((await s.call(name, args)).isError, true, name);
  age(dir);
  fake.requests.length = 0;
  return { ...s, dir };
}

const ELEMENT = ['get_act_text', { nreg: LAW, element: 'частина друга статті 23' }];
const REFS = [
  'Відповідно до статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»',
  'та пункту 14 Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376.',
].join('\n');
const PROJECT = [
  'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, такі зміни:',
  '1) у пункті 3 слова «методологічні принципи» замінити словами «методичні засади»;',
  '2) у пункті 5 слова «слова, яких немає» замінити словами «інші слова»;',
  '3) пункт 10 викласти в такій редакції:',
  '«10. Реєстр ведеться державною мовою відповідно до статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію».».',
].join('\n');
const LAW_PROJECT = 'Внести до Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» такі зміни:\n1) частину другу статті 23 виключити;\n2) у частині першій статті 23 слова «застосовуються добровільно» замінити словами «є добровільними».';
const QUOTE = 'Частиною другою статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» передбачено: «Друга частина тестової статті».';

// ─── Один акт: є копія ─────────────────────────────────────────────────────

test('500, копія є: get_act_card, get_act_text і fetch дають її з рядком про збій, датою, посиланням і статусом «за карткою від …»', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }], ELEMENT], { opts: { compat: true } });
  fake.state.down = 500;
  const card = await s.call('get_act_card', { nreg: LAW });
  assert.notEqual(card.isError, true);
  assert.equal(textOf(card).split('\n')[0], FIRST);
  assert.match(textOf(card), new RegExp(`^Статус: Чинний \\(за карткою від ${SAVED}\\)$`, 'm'));
  assert.ok(textOf(card).includes(LINK));
  assert.equal(textOf(card).split('\n')[1], CHECK, 'посилання для звірки — на поточну сторінку, без дати');
  assert.deepEqual(paths(), [CARD, CARD], 'лише запит і наявний повтор: нових запитів копія не додає');

  fake.requests.length = 0;
  const text = textOf(await s.call(...ELEMENT));
  assert.deepEqual(text.split('\n').slice(0, 2), [FIRST, CHECK]);
  assert.match(text, new RegExp(`Редакція від 28\\.08\\.2025 \\| Статус: Чинний \\(за карткою від ${SAVED}\\)`));
  assert.ok(text.includes(`Офіційний текст: ${LINK}`));
  assert.match(text, /2\. Друга частина тестової статті\./);
  // Порівняння з майбутньою редакцією лишається, але перелік редакцій — теж із копії.
  assert.match(text, new RegExp(`Майбутні редакції .*${MARK}`));
  assert.deepEqual(paths(), [CARD, CARD]);

  const doc = JSON.parse(textOf(await s.call('fetch', { id: LAW })));
  assert.deepEqual(doc.text.split('\n').slice(0, 2), [FIRST, CHECK]);
  assert.equal(doc.metadata.saved_copy, `портал не відповідає; збережена копія, отримано ${SAVED}`);
  await s.close();
});

test('тайм-аут і обрив зв’язку, копія є: той самий рядок; запит один — тайм-аут не повторюємо', async () => {
  for (const kind of ['hang', 'cut']) {
    const s = await worked([['get_act_card', { nreg: LAW }]]);
    s.client.cfg.timeoutMs = kind === 'hang' ? 300 : 5000;
    fake.state.fail = { [CARD]: [kind] };
    const r = await s.call('get_act_card', { nreg: LAW });
    assert.notEqual(r.isError, true, kind);
    assert.equal(textOf(r).split('\n')[0], FIRST, kind);
    assert.deepEqual(paths(), [CARD], kind);
    await s.close();
  }
});

test('обрив зв’язку посеред стиснутої відповіді — помилка одразу, а не вічне очікування', async () => {
  fake.state.fail = { [CARD]: ['cut'] };
  const started = Date.now();
  await assert.rejects(httpGet(`${fake.url}${CARD}`, { headers: { 'User-Agent': 'OpenData' }, timeoutMs: 20000 }));
  assert.ok(Date.now() - started < 10000);
});

test('картка ще свіжа, а тексту редакції портал не віддав: відмова «збереженого тексту немає», а не інша редакція', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }]]);
  age(s.dir, new Date());
  fake.state.down = 503;
  const r = await s.call('get_act_text', { nreg: LAW });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^Збій на боці порталу Ради; сервер справний\. .*HTTP 503.* Збереженого тексту цієї редакції на сервері немає\.$/m);
  assert.ok(textOf(r).includes(LINK));
  // Картка — з копії, тексту немає: запиту тексту вже не робимо.
  age(s.dir);
  fake.requests.length = 0;
  const t = await s.text('get_act_text', { nreg: LAW });
  assert.match(t, /Збереженого тексту поточної редакції на сервері немає/);
  assert.ok(t.includes(`відкрийте акт самі за посиланням ${PAGE} і вставте`), t);
  assert.deepEqual(paths(), [CARD, CARD]);
  await s.close();
});

test('попередня редакція за датою, під час збою: текст незмінний, тож звіряти на сайті не просимо', async () => {
  const call = ['get_act_text', { nreg: LAW, edition: '19.04.2020', article: '23' }];
  const s = await worked([call]);
  fake.state.down = 500;
  const t = await s.text(...call);
  assert.match(t, /^Портал Ради зараз не відповідає\. Це збережена копія: редакція від 19\.04\.2020, /);
  assert.ok(t.includes(`(не поточна; поточна ${MARK} — від 28.08.2025)`), t);
  assert.ok(t.includes(`${PAGE}/ed20200419`));
  assert.doesNotMatch(t, /Щоб звірити/);
  await s.close();
});

test('просили редакцію за датою, а акт уже має новішу за копію: посилання — на ту редакцію, яку просили', async () => {
  const call = ['get_act_text', { nreg: LAW, edition: '19.04.2020', article: '23' }];
  fake.state.rTsv = R_TSV.replace(`${LAW}/ed20250828`, `${LAW}/ed20261220`);
  const s = await worked([call]);
  fake.state.down = 500;
  const t = await s.text(...call);
  assert.match(t, /є новіша редакція — від 20\.12\.2026/);
  assert.ok(t.includes(`відкрийте потрібну редакцію самі за посиланням ${PAGE}/ed20200419 і вставте`), t);
  await s.close();
});

test('редакція, якої в збереженій картці немає: «перевірити не зміг», а не «такої редакції немає»', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }]]);
  fake.state.down = 500;
  const t = await s.text('get_act_text', { nreg: LAW, edition: '01.12.2026' });
  assert.match(t, /Чи є в акта редакція від 01\.12\.2026, сервер перевірити не зміг\./);
  assert.doesNotMatch(t, /немає редакції/);
  await s.close();
});

// ─── Один акт: копії немає, вона застаріла або звірити її нема з чим ───────

test('500 і тайм-аут, копії немає: збій — на боці порталу, що робити людині, що робити асистентові', async () => {
  const s = await worked();
  fake.state.down = 500;
  const r = await s.call('get_act_card', { nreg: LAW });
  assert.equal(r.isError, true);
  assert.equal(textOf(r), [
    'Збій на боці порталу Ради; сервер справний. Портал відповів помилкою HTTP 500. Сервер повторив запит один раз, але портал знову відповів помилкою. Офіційних даних не отримано. Збереженої копії цього акта на сервері немає.',
    'Це не означає, що акта чи редакції немає: портал лише не віддав даних.',
    `Що робити: відкрийте акт самі за посиланням https://zakon.rada.gov.ua/laws/show/${LAW} і вставте потрібну статтю разом із рядком про редакцію з шапки сторінки («Редакція від …»). Або повторіть запит пізніше.`,
    "Асистентові: тексту акта з пам'яті не наводьте. Отримане не від сервера позначайте «сервером не перевірено» і, коли портал запрацює, перевірте через check_references.",
  ].join('\n'));
  assert.deepEqual(paths(), [CARD, CARD]);
  s.client.cfg.timeoutMs = 300;
  fake.state.fail = { [CARD]: ['hang'] };
  fake.requests.length = 0;
  const t = await s.text('get_act_text', { nreg: LAW, article: '23' });
  assert.match(t, /^Збій на боці порталу Ради; сервер справний\. .*Тайм-аут.*Збереженої копії цього акта на сервері немає\.$/m);
  assert.deepEqual(paths(), [CARD]);
  await s.close();
});

test('немає зв’язку взагалі: не стверджуємо, що винен портал', async () => {
  const s = await worked();
  s.client.cfg.baseUrl = 'http://127.0.0.1:1'; // порту ніхто не слухає
  const t = await s.text('get_act_card', { nreg: LAW });
  assert.match(t, /^Немає зв'язку з порталом Ради: збій на його боці або немає доступу до інтернету; сервер справний\./);
  assert.ok(t.endsWith(OUTAGE_ASSISTANT));
  await s.close();
});

test('перелік або стрічка знають новішу редакцію чи інший статус: копії не показано, сказано, що новіше і де', async () => {
  const cases = [
    ['перелік, редакція', { docTxt: DOC_TXT.replace('1315-VII\t\t0\t20250828', '1315-VII\t\t0\t20261220') }, `за переліком документів від ${TODAY} є новіша редакція — від 20.12.2026`, '/ed20261220'],
    ['стрічка, редакція', { rTsv: R_TSV.replace(`${LAW}/ed20250828`, `${LAW}/ed20261220`) }, `за стрічкою оновлень від ${TODAY} є новіша редакція — від 20.12.2026`, '/ed20261220'],
    ['перелік, статус', { docTxt: DOC_TXT.replace('Про стандартизацію\t5\t', 'Про стандартизацію\t1\t') }, `статус акта розходиться: за переліком документів від ${TODAY} — «Втратив чинність», у збереженій копії — «Чинний»`, ''],
    ['стрічка, статус', { rTsv: R_TSV.replace('Про стандартизацію\tЧинний', 'Про стандартизацію\tВтратив чинність') }, `статус акта розходиться: за стрічкою оновлень від ${TODAY} — «Втратив чинність», у збереженій копії — «Чинний»`, ''],
  ];
  for (const [name, state, why, ed] of cases) {
    Object.assign(fake.state, { down: 0, docTxt: DOC_TXT, rTsv: R_TSV }, state);
    const s = await worked([['get_act_card', { nreg: LAW }], ELEMENT]);
    fake.state.down = 500;
    // Текст редакції, яка вже не чинна, get_act_text показує лише як попередню (задача 266); картку й текст за іншого статусу — ні.
    if (ed) {
      const old = (await s.text(...ELEMENT)).split('\n');
      assert.ok(old[0].startsWith('Чинної редакції від 20.12.2026 (за '), old[0]);
      assert.match(old[0], /не отримано: портал повернув помилку HTTP 500, повторний запит теж не вдався\.$/);
      assert.ok(old[1].startsWith('Нижче — збережена попередня редакція від 28.08.2025. Це не чинна редакція: відтоді акт змінено.'), old[1]);
      assert.doesNotMatch(old.join('\n'), /Чинний|Статус/);
    }
    for (const call of ed ? [['get_act_card', { nreg: LAW }]] : [['get_act_card', { nreg: LAW }], ELEMENT]) {
      const r = await s.call(...call);
      const t = textOf(r);
      assert.equal(r.isError, true, name);
      assert.ok(t.includes(why), `${name}\n${t}`);
      assert.ok(t.includes(`відкрийте поточну сторінку акта самі за посиланням ${PAGE} і вставте`), `${name}\n${t}`);
      assert.ok(t.split('\n')[0].endsWith(`: ${PAGE}${ed}`), 'новіша редакція — першим рядком, із посиланням');
      assert.match(t, /Копії як чинного тексту не показано\. Збій на боці порталу Ради; сервер справний\./);
      assert.doesNotMatch(t, /Друга частина тестової статті|Статус:/, name);
      assert.ok(t.endsWith(OUTAGE_ASSISTANT), name);
    }
    // У перевірках того самого акта — ні «є», ні «чинний», а причина й новіша редакція.
    const refs = await s.text('check_references', { text: REFS.split('\n')[0] });
    assert.ok(refs.includes(why), `${name}\n${refs}`);
    assert.doesNotMatch(refs, /статті 23: є|\| Чинний(?! \(за переліком документів\))/, name);
    if (ed) assert.doesNotMatch(refs, /28\.08\.2025 https/, name);
    if (ed) assert.ok(refs.includes(`20.12.2026 https://zakon.rada.gov.ua/laws/show/${LAW}/ed20261220 (за`), refs);
    else assert.match(refs, /\| Втратив чинність \(за /);
    const project = await s.text('check_project', { text: LAW_PROJECT });
    assert.ok(project.includes(why), `${name}\n${project}`);
    assert.match(project, /^Перевірку не завершено: /);
    assert.doesNotMatch(project, /### Без зауважень/, name);
    assert.ok((await s.text('check_act_editions', { acts: [{ nreg: LAW, edition: '28.08.2025' }] })).includes(why), name);
    await s.close();
  }
});

test('акта немає ні в переліку, ні в стрічці: звірити копію нема з чим — відмова з посиланням', async () => {
  fake.state.docTxt = DOC_TXT.split('\r\n').filter((l) => !l.includes(`\t${LAW}\t`)).join('\r\n');
  fake.state.rTsv = R_TSV.split('\n').filter((l) => !l.includes(`/${LAW}/`)).join('\n');
  const s = await worked([['get_act_card', { nreg: LAW }]]);
  fake.state.down = 500;
  const r = await s.call('get_act_card', { nreg: LAW });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^Портал Ради не відповідає, а звірити збережену копію нема з чим: у переліку документів і стрічці оновлень, які є на сервері, цього акта немає/);
  assert.doesNotMatch(textOf(r), /Статус:/);
  await s.close();
});

test('переліку документів на сервері ще немає: так і сказано, а не «акта в переліку немає»', async () => {
  const noIndex = (s) => {
    fs.rmSync(path.join(s.dir, 'index'), { recursive: true, force: true });
    Object.assign(s.index, { docs: null, loadedFrom: null });
  };
  // Ні переліку, ні стрічки: звірити нема з чим — відмова, а асистентові — як завантажити перелік.
  const a = await worked([['get_act_card', { nreg: LAW }]], { feed: false });
  noIndex(a);
  fake.state.down = 500;
  const none = await a.text('get_act_card', { nreg: LAW });
  assert.match(none, /^Портал Ради не відповідає, а звірити збережену копію нема з чим: ні переліку документів, ні стрічки оновлень на сервері ще немає \(/);
  assert.match(none, /Асистентові: викличте search_acts/);
  assert.doesNotMatch(none, /цього акта немає|Статус:/);
  await a.close();
  // Є лише стрічка, і акт у ній є: копію показано, але про перелік — правду.
  const b = await worked([['get_act_card', { nreg: LAW }]]);
  noIndex(b);
  fake.state.down = 500;
  const t = await b.text('get_act_card', { nreg: LAW });
  assert.ok(t.split('\n')[0].endsWith(`не перевірено (за стрічкою оновлень від ${TODAY} — немає; переліку документів на сервері ще немає).`), t);
  await b.close();
});

test('стрічки оновлень на сервері немає: копію звірено лише з переліком — так і сказано, запиту по стрічку немає', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }]], { feed: false });
  fake.state.down = 500;
  const t = await s.text('get_act_card', { nreg: LAW });
  assert.match(t, new RegExp(`^Портал Ради зараз не відповідає\\. .* не перевірено \\(за переліком від ${TODAY} — немає\\)\\.$`, 'm'));
  assert.doesNotMatch(t, /стрічкою/);
  assert.deepEqual(paths(), [CARD, CARD]);
  await s.close();
});

test('copyConflict: майбутня редакція, яку картка вже називає, — не новіша; дата редакції в самій картці настала — новіша', () => {
  const card = { nreg: 'x', status: 5, poddat: 20260101, eds: [{ datred: 20260101 }, { datred: 20270101 }, { datred: 30000101 }] };
  const asOf = new Date('2026-12-24T10:00:00Z');
  const index = (edition, status = 5) => ({ asOf, doc: { edition, status } });
  const at = (today, p) => copyConflict(card, { today, ...p });
  assert.equal(at('20261224', { index: index('20260101') }), null);
  assert.equal(at('20261224', { index: index('20270101') }), null, 'перелік назвав майбутню редакцію, картка про неї знає');
  assert.equal(at('20261224', { index: index('20250101') }), null, 'перелік старіший за копію');
  assert.equal(at('20261224', { index: index('20261220') }).edition, '20261220');
  assert.equal(at('20261224', { index: index('20270301') }).edition, '20270301', 'майбутня, але картка її не знає');
  assert.equal(at('20270102', { index: index('20260101') }).edition, '20270101', 'дата редакції з картки вже настала');
  assert.equal(at('20261224', { index: index('20270301') }).future, true);
  assert.equal(at('20261224', { index: index('20261220') }).future, undefined);
  assert.deepEqual(at('20261224', { index: index('20270301'), feed: { asOf: +asOf, rows: [{ edition: '20261221', status: 'Чинний' }] } }).edition, '20261221', 'чинна новіша важить більше за майбутню');
  assert.equal(at('20261224', { index: index('20260101', 1) }).status, 'Втратив чинність');
  // Статус — лише з джерела, свіжішого за картку: старіша стрічка чи перелік про зміну ще не знали.
  const old = { edition: '20260101', status: 'Не набрав чинності' };
  assert.equal(at('20261224', { savedAt: +asOf + 1, index: index('20260101', 6), feed: { asOf: +asOf, rows: [old] } }), null);
  assert.equal(at('20261224', { savedAt: +asOf - 1, feed: { asOf: +asOf, rows: [old] } }).status, 'Не набрав чинності');
  assert.equal(at('20261224', { feed: { asOf: +asOf, rows: [{ edition: '20260101', status: 'чинний ' }] } }), null, 'регістр і пробіли — не розбіжність');
  assert.equal(at('20261224', { feed: { asOf: +asOf, rows: [{ edition: '20261221', status: 'Чинний' }] }, index: index('20261220') }).edition, '20261221', 'з двох новіших — найновіша');
});

test('новіша редакція без визначеної дати: не «від 01.01.3000» і не «застаріла»', () => {
  const card = { nreg: LAW, status: 5, poddat: 20250828 };
  const m = (edition) => conflictMessage(LAW, card, +OLD, { edition, future: true, source: 'за переліком документів від 24.12.2026' });
  assert.match(m('30000101'), /збережена копія неповна: за переліком документів від 24\.12\.2026 є нова редакція, дату набрання чинності якої ще не визначено \(/);
  assert.match(m('20270301'), /є майбутня редакція — від 01\.03\.2027/);
  for (const ed of ['30000101', '20270301']) assert.doesNotMatch(m(ed), /від 01\.01\.3000|застаріла/);
});

// ─── 403, ліміт, квота: як і раніше, відмова без копії (429 — test/saved-429.test.js) ───

test('403, добовий ліміт і квота ключа: копії замість відмови немає, текст — як без копії, зайвих запитів немає', async () => {
  const run = async (s, setup, key = null) => {
    await setup(s);
    fake.requests.length = 0;
    const call = async () => [textOf(await s.call('get_act_card', { nreg: LAW })), paths().length];
    return key ? runWithKey(key, call) : call();
  };
  const cases = [
    ['403', () => (fake.state.down = 403)],
    ['ліміт', (s) => (s.client.cfg.dailyRequestLimit = s.client.usageInfo().requests)],
    ['500, а на повтор ліміту вже немає', (s) => {
      fake.state.down = 500;
      s.client.cfg.dailyRequestLimit = s.client.usageInfo().requests + 1;
    }],
  ];
  for (const [name, setup] of cases) {
    fake.state.down = 0;
    const saved = await worked([['get_act_card', { nreg: LAW }]]);
    const [withCopy, asked] = await run(saved, setup);
    fake.state.down = 0;
    const empty = await worked();
    const [without, askedToo] = await run(empty, setup);
    const plain = (s) => s.replace(/\d+ (?:із|з) \d+|\(\d+[^)]*\)|\d+ запит\p{L}*/gu, '…');
    assert.equal(plain(withCopy), plain(without), name);
    assert.doesNotMatch(withCopy, /збережен|Статус:/, name);
    assert.ok(asked <= 1, `${name}: ${asked}`);
    assert.equal(asked, askedToo, name);
    await saved.close();
    await empty.close();
  }
  // Квота ключа: рахується за ключем звернення, тож перевіряємо клієнт напряму.
  fake.state.down = 0;
  const s = await worked([['get_act_card', { nreg: LAW }]]);
  s.client.quotaFor = () => 1;
  await runWithKey('k1', async () => {
    fake.state.down = 500;
    await assert.rejects(s.client.getCard(LAW, { copies: new Copies() }), (e) => e.kind === 'key_quota', 'на повтор квоти вже немає');
    await assert.rejects(s.client.getCard(LAW, { copies: new Copies() }), (e) => e.kind === 'key_quota');
  });
  await s.close();
});

// ─── Портал працює ─────────────────────────────────────────────────────────

test('портал працює: прострочену картку замінює нова, копії немає ні у відповіді, ні в peekCard; після збою — теж', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }], ELEMENT]);
  const fresh = await worked([]);
  assert.equal(s.client.peekCard(LAW), null, 'прострочена картка не виглядає свіжою');
  assert.equal(s.client.peekCard(LAW, new Copies()), null, 'і тоді, коли інструмент уміє показати копію, а збою не було');
  await assert.rejects((async () => {
    fake.state.down = 500;
    try {
      await s.client.getCard(LAW);
    } finally {
      fake.state.down = 0;
    }
  })(), (e) => e.status === 500 && !e.conflict, 'без copies — помилка, а не копія без позначки');
  for (const call of [['get_act_card', { nreg: LAW }], ELEMENT, ['check_references', { text: REFS }], ['check_project', { text: PROJECT }]]) {
    const t = await s.text(...call);
    assert.equal(t, await fresh.text(...call), call[0]);
    assert.doesNotMatch(t, /збережен\p{L}+ копі/u, call[0]);
  }
  // Збій, а тоді портал запрацював: та сама картка — вже нова, і файл у кеші оновлено.
  age(s.dir);
  fake.state.down = 500;
  assert.equal((await s.text('get_act_card', { nreg: LAW })).split('\n')[0], FIRST);
  assert.ok(Math.abs(fs.statSync(cardFile(s.dir, LAW)).mtimeMs - OLD.getTime()) < 5000, 'копія під час збою не «молодшає»');
  fake.state.down = 0;
  fake.requests.length = 0;
  assert.equal(await s.text('get_act_card', { nreg: LAW }), await fresh.text('get_act_card', { nreg: LAW }));
  assert.equal(count(CARD), 1, 'наступний виклик одразу питає портал');
  assert.ok(Date.now() - fs.statSync(cardFile(s.dir, LAW)).mtimeMs < 60000);
  await s.close();
  await fresh.close();
});

test('збій у однієї людини не переходить до іншої: стан — у виклику, а не в клієнті', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }]]);
  const mine = new Copies();
  fake.state.fail = { [CARD]: [500, 500] };
  assert.ok((await s.client.getCard(LAW, { copies: mine })).savedCopy);
  const theirs = new Copies();
  assert.equal(s.client.peekCard(LAW, theirs), null);
  assert.equal((await s.client.getCard(LAW, { copies: theirs })).savedCopy, undefined);
  await s.close();
});

// ─── Перевірки кількох актів ───────────────────────────────────────────────

/** Рядок зі словом, яке без позначки означало б «перевірено за чинним текстом». */
const CLAIM = /(?<![\p{L}])(?:є(?=[\s;.,|)]|$)|дослівно|чинн\p{L}+|можна застосувати|збігається|збігаються|та сама)(?![\p{L}])/iu;
const withoutMark = (text, allow) => text.split('\n').filter((l) => CLAIM.test(l) && !l.includes('збережен') && !allow.some((re) => re.test(l)));

test('check_references на копії: кожне «є», «дослівно», «чинний» — із позначкою, у підсумку — скільки актів за копією', async () => {
  const text = `${REFS}\n${QUOTE}`;
  const s = await worked([['check_references', { text }]]);
  fake.state.down = 500;
  const r = await s.call('check_references', { text });
  const t = textOf(r);
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 2 з 2 — «Про стандартизацію» \(1315-18; редакція від 28\.08\.2025, отримано /);
  assert.equal(t.split('\n')[1], `Щоб звірити, чи немає новіших редакцій, відкрийте поточні сторінки актів і подивіться дату редакції та статус у шапці: ${LAW} — ${PAGE}; ${REG} — https://zakon.rada.gov.ua/laws/show/${REG}`);
  assert.ok(t.includes(`статті 23: є — ${MARK}`), t);
  assert.ok(t.includes(`Чинний — ${MARK}`));
  assert.ok(t.includes(`дослівно — ${MARK}`), t);
  assert.ok(t.includes(LINK));
  assert.doesNotMatch(t, /✔/, 'галочки «все перевірено» на копії немає');
  assert.deepEqual(withoutMark(t, [/^Передано|^• Передано|^Цитати/]), [], t);
  assert.deepEqual(paths(), [CARD, CARD, REG_CARD, REG_CARD]);
  await s.close();
});

test('check_amendments на копії: «можна застосувати», «немає слів» і статус — із позначкою', async () => {
  const s = await worked([['check_amendments', { text: PROJECT }]]);
  fake.state.down = 500;
  const t = await s.text('check_amendments', { text: PROJECT });
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 1 з 1 /);
  assert.match(t, /Інструкцій: 3\. Можна застосувати: 2; .*; з них за збереженою копією: 3\./);
  assert.equal(t.split(`| можна застосувати — ${MARK}`).length - 1, 2, t);
  assert.deepEqual(withoutMark(t, [/^Інструкцій:/, /^Перевірено автоматично/, /^Проєкт виключає/]), [], t);
  await s.close();
});

test('check_amendment_effects на копії: «посилань немає» не кажемо, акти — із позначкою', async () => {
  const s = await worked([['check_amendment_effects', { text: LAW_PROJECT }]]);
  fake.state.down = 500;
  const t = await s.text('check_amendment_effects', { text: LAW_PROJECT });
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 2 з 2 /);
  assert.ok(t.includes(`(чинний — ${MARK})`), t);
  assert.match(t, /Це не означає, що посилань немає: частину актів переглянуто за збереженими копіями/);
  assert.match(t, /Висновку «інших посилань немає» зробити не можна/);
  await s.close();
});

test('check_amendment_effects: частина актів — за копією, частини не отримано — названо обидві причини, а в «з N» — усі акти', async () => {
  const s = await worked([['check_amendment_effects', { text: LAW_PROJECT }]]);
  const linked = fs.readdirSync(path.join(s.dir, 'cards')).filter((f) => f !== path.basename(cardFile(s.dir, LAW)));
  assert.equal(linked.length, 1, 'передумова: переглянуто один пов’язаний акт');
  fs.rmSync(path.join(s.dir, 'cards', linked[0]));
  fake.state.down = 500;
  const t = await s.text('check_amendment_effects', { text: LAW_PROJECT });
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 1 з 2 /);
  assert.match(t, /Це не означає, що посилань немає: частину актів переглянуто за збереженими копіями, .*; переглянуто не все \(див\. «Не переглянуто»\)\./);
  await s.close();
});

test('check_project на копії: перший рядок, лічильник у підсумку, позначка в кожному рядку про чинний текст', async () => {
  for (const text of [PROJECT, LAW_PROJECT, `${QUOTE}\n${LAW_PROJECT}`]) {
    const s = await worked([['check_project', { text }]]);
    fake.state.down = 500;
    const t = await s.text('check_project', { text });
    assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 2 з 2 — /);
    assert.match(t, /\*\*Перевірка проєкту: .*; актів за збереженою копією — 2\*\*/);
    assert.doesNotMatch(t, /Перевірку не завершено/);
    const body = t.split('\n').filter((l) => /^(?:- |\| \d)/.test(l));
    assert.ok(body.length >= 4, t);
    assert.deepEqual(body.filter((l) => !l.includes(MARK) && !l.includes('сервер не визначив, чи це зміна')), [], t);
    assert.doesNotMatch(t, /сервер має до цього застереження/, 'усі поля копії звіт знає');
    // Без позначки — лише незмінні пояснення, що сервер робить і чого ні.
    assert.deepEqual(withoutMark(t, [/^Зміни сервер упізнає/, /^Сервер також не звіряв/, /^Отримано текст/, /^\*Можна попросити/]), [], t);
    await s.close();
  }
});

test('зі збереженої копії є лише картка, тексту немає: жодна перевірка не каже, що акт перевірено', async () => {
  const s = await worked([['get_act_card', { nreg: LAW }], ['get_act_card', { nreg: REG }]]);
  const lead = /^Портал Ради зараз не відповідає\. Є лише збережена картка, тексту редакції не отримано — статей, пунктів і змін не перевірено: «Про стандартизацію» \(1315-18; /;
  for (const [tool, args] of [
    ['check_references', { text: REFS.split('\n')[0] }],
    ['check_amendments', { text: LAW_PROJECT }],
    ['check_amendment_effects', { text: LAW_PROJECT }],
    ['check_project', { text: LAW_PROJECT }],
    ['make_comparison_table', { text: LAW_PROJECT }],
  ]) {
    fake.state.down = 500;
    const t = await s.text(tool, args);
    assert.match(t, lead, `${tool}\n${t}`);
    assert.doesNotMatch(t, /копією перевірено актів|актів за збереженою копією|можна застосувати —|статті 23: є/, `${tool}\n${t}`);
    assert.match(t, /Збереженого тексту цієї редакції на сервері немає|збереженого тексту цієї редакції на сервері немає/, `${tool}\n${t}`);
  }
  // Один акт — з текстом, другий — лише картка: названо окремо.
  fake.state.down = 0;
  await s.text('get_act_text', { nreg: LAW });
  age(s.dir);
  fake.state.down = 500;
  const both = await s.text('check_references', { text: REFS });
  assert.match(both, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 1 з 2 — «Про стандартизацію» \(.*?\)\. Є лише збережена картка, .*: «Про затвердження Порядку ведення /);
  assert.match(both, /перевірено за карткою: 2; з них за збереженою копією: 2\)/);
  await s.close();
});

test('на задану дату акта ще не було: на копії його теж не названо перевіреним', async () => {
  const s = await worked([['get_act_text', { nreg: LAW }]]);
  fake.state.down = 500;
  for (const [tool, text] of [['check_references', REFS.split('\n')[0]], ['check_amendments', LAW_PROJECT], ['check_amendment_effects', LAW_PROJECT], ['check_project', LAW_PROJECT], ['make_comparison_table', LAW_PROJECT]]) {
    const t = await s.text(tool, { text, date: '01.01.2010' });
    assert.match(t, /^Портал Ради зараз не відповідає\. На задану дату акта ще не було \(за збереженою карткою\), тож змін і посилань не перевірено: «Про стандартизацію» \(1315-18; отримано /, `${tool}\n${t}`);
    assert.doesNotMatch(t, /копією перевірено актів|актів за збереженою копією/, tool);
  }
  await s.close();
});

test('copiesLine: понад десять актів — решту пораховано, а не загублено', () => {
  const copy = { savedAt: +OLD, indexDate: Date.now(), feedDate: Date.now(), noIndex: false };
  const acts = Array.from({ length: 13 }, (_, k) => copiedAct({ nreg: `${k}-20`, title: `Акт ${k}`, currentEdition: '20250828', copy }));
  const [first, second] = copiesLine(acts, 15).split('\n');
  assert.match(first, /За збереженою копією перевірено актів: 13 з 15 — .*, ще 3\. /);
  assert.equal(second.split('/laws/show/').length - 1, 10);
  assert.ok(second.endsWith('; ще 3 тут не названо'), second);
});

test('check_project: в одного акта немає копії, у другого — лише тексту: причини не переплутано', async () => {
  const s = await worked([['get_act_card', { nreg: REG }]]);
  fake.state.down = 500;
  const t = await s.text('check_project', { text: PROJECT });
  assert.match(t, /збереженого тексту цієї редакції на сервері немає/, t);
  assert.match(t, /збереженої копії на сервері немає/, t);
  await s.close();
});

test('check_project на копії: справна зміна — у «Без зауважень», з позначкою; підсумок — той самий, що й за роботи порталу', async () => {
  const s = await worked([['check_project', { text: PROJECT }]]);
  const summary = (t) => t.match(/\*\*Перевірка проєкту: (.*?)(?:; актів за збереженою копією — \d+)?\*\*/)[1];
  const plain = summary(await s.text('check_project', { text: PROJECT }));
  age(s.dir);
  fake.state.down = 500;
  const t = await s.text('check_project', { text: PROJECT });
  assert.equal(summary(t), plain);
  assert.match(t.split('### Без зауважень')[1], new RegExp(`пункт 3 — замінити слова\\) — ${MARK}: слова є в чинному тексті рівно один раз`));
  await s.close();
});

test('check_project: частина актів — за копією, частина — ні: позначка каже, які саме', async () => {
  const s = await worked([['check_project', { text: PROJECT }]]);
  fs.utimesSync(cardFile(s.dir, REG), new Date(), new Date()); // ця картка ще свіжа
  fake.state.down = 500;
  const t = await s.text('check_project', { text: PROJECT });
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 1 з 2 — «Про стандартизацію»/);
  assert.match(t, new RegExp(`Обидва згадані акти чинні, .*; з них ${MARK}: Закон «Про стандартизацію»\\.`));
  assert.match(t, /пункт 3 — замінити слова\): слова є в чинному тексті рівно один раз\./, 'акт зі свіжою карткою — без позначки');
  await s.close();
});

test('check_act_editions на копії: «новіших редакцій немає» не каже, у підсумку — скільки за копією', async () => {
  const acts = [{ nreg: LAW, edition: '28.08.2025' }, { nreg: REG, edition: '23.04.2001' }];
  const s = await worked([['check_act_editions', { acts }]]);
  const plain = await s.text('check_act_editions', { acts });
  assert.doesNotMatch(plain, /збережен/);
  age(s.dir);
  fake.state.down = 500;
  const t = await s.text('check_act_editions', { acts });
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 2 з 2 /);
  assert.match(t, /за збереженою копією \(чи немає новіших редакцій, не перевірено\): 2\./);
  assert.ok(t.includes(`${MARK} поточна редакція — та сама. Чи немає новішої, не перевірено.`), t);
  assert.ok(t.includes(`поточна ${MARK} — від 11.10.2025`), t);
  assert.doesNotMatch(t, /новіших редакцій немає|редакція не змінилась|актуальн/i);
  await s.close();
});

test('make_comparison_table і draft_amendments на копії: рядок про збій першим, «збігається» — із позначкою', async () => {
  const draft = { nreg: REG, changes: [{ element: 'пункт 5', text: '5. Новий текст пункту.' }] };
  const s = await worked([['make_comparison_table', { text: PROJECT }], ['draft_amendments', draft]]);
  fake.state.down = 500;
  const table = await s.text('make_comparison_table', { text: PROJECT });
  assert.match(table, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 1 з 1 /);
  assert.match(table, /застосовано й показано в таблиці: 2; з них за збереженою копією: 2\./);
  assert.ok(table.includes(`(Чинний — ${MARK})`), table);
  const t = await s.text('draft_amendments', draft);
  assert.equal(t.split('\n')[0], FIRST.replace('28.08.2025', '11.10.2025'));
  assert.ok(t.split('\n')[1].endsWith(`: https://zakon.rada.gov.ua/laws/show/${REG}`), t);
  assert.match(t, new RegExp(`результат збігається з наданою редакцією[^\\n]* — ${MARK}\\.`));
  await s.close();
});

test('make_comparison_table: текст зі збереженої копії — під «Складено…» з позначкою; акт, від якого є лише картка, — окремо', async () => {
  const s = await worked([['get_act_text', { nreg: REG }], ['get_act_card', { nreg: LAW }]]);
  fake.state.down = 500;
  const t = await s.text('make_comparison_table', { text: `1. ${PROJECT.split('\n').slice(0, 2).join('\n').replace(/;$/, '.')}\n2. ${LAW_PROJECT}` });
  const list = (head) => t.slice(t.indexOf(head)).split('\n\n')[0].split('\n').slice(1);
  const made = list('\nСкладено з офіційного тексту'.trim());
  assert.equal(made.length, 1, t);
  assert.ok(made[0].startsWith(`• ${REG} — `) && made[0].includes(`(Чинний — ${MARK}); редакція від 11.10.2025: `), t);
  const missing = list('Тексту не отримано — змін до цих актів у таблиці немає:');
  assert.ok(missing[0].startsWith(`• ${LAW} — Про стандартизацію (Чинний — ${MARK}); Портал повернув помилку HTTP 500`) && missing[0].endsWith(`; редакція від 28.08.2025: ${LINK}`), t);
  assert.match(missing[1], /^Докладніше \(1315-18\): .* Збереженого тексту цієї редакції на сервері немає\.$/);
  await s.close();
});

test('make_comparison_table і check_amendments: копія застаріла або звірити її нема з чим — біля акта й кожної зміни причина коротка, повне пояснення з посиланням — один раз', async () => {
  const cases = [
    [{ docTxt: DOC_TXT.replace('1315-VII\t\t0\t20250828', '1315-VII\t\t0\t20261220') }, 'Портал Ради не відповідає, а збережена копія застаріла', `за переліком документів від ${TODAY} є новіша редакція — від 20.12.2026`],
    [{ docTxt: DOC_TXT.replace('Про стандартизацію\t5\t', 'Про стандартизацію\t1\t') }, 'Портал Ради не відповідає, а статус акта розходиться', `за переліком документів від ${TODAY} — «Втратив чинність»`],
  ];
  for (const [state, brief, details] of cases) {
    Object.assign(fake.state, { down: 0, docTxt: DOC_TXT, rTsv: R_TSV }, state);
    const s = await worked([['get_act_card', { nreg: LAW }], ELEMENT]);
    fake.state.down = 500;
    const t = await s.text('make_comparison_table', { text: LAW_PROJECT });
    const times = (part) => t.split(part).length - 1;
    assert.ok(t.includes(`\nТаблицю не складено: сервер не отримав тексту акта ${LAW}: ${brief}.\n`), t);
    assert.match(t, new RegExp(`^• ${LAW} — .*; ${brief}$`, 'm'));
    assert.equal(times(`: не вдалося перевірити: ${brief}\n`), 2, t);
    assert.equal(times(details), 1, t);
    assert.ok(t.includes(`\nДокладніше (${LAW}): ${brief}: ${details}`), t);
    const checked = await s.text('check_amendments', { text: LAW_PROJECT });
    assert.match(checked, new RegExp(`^• ${LAW} — .*; не вдалося перевірити: ${brief}$`, 'm'));
    assert.ok(checked.includes(details), checked);
    await s.close();
  }
});

test('портал поспіль не віддав двох карток — решту беремо з копій без запитів; тайм-аут — після першого; наступний виклик питає знову', async () => {
  const more = ['254к/96-вр', '2939-17'];
  fake.state.docTxt = DOC_TXT.replace('2939-VI\t\t0\t20240601', '2939-VI\t\t0\t20250808');
  const acts = [LAW, REG, ...more].map((nreg) => ({ nreg }));
  const s = await worked([['check_act_editions', { acts }]]);
  fake.state.down = 500;
  const t = await s.text('check_act_editions', { acts });
  assert.match(t, /За збереженою копією перевірено актів: 4 з 4/);
  assert.deepEqual(paths(), [CARD, CARD, REG_CARD, REG_CARD]);
  fake.requests.length = 0;
  fake.state.down = 0;
  fake.state.fail = { [CARD]: ['hang'] };
  s.client.cfg.timeoutMs = 300;
  assert.match(await s.text('check_act_editions', { acts }), /За збереженою копією перевірено актів: 4 з 4/);
  assert.deepEqual(paths(), [CARD]);
  s.client.cfg.timeoutMs = 10000;
  assert.doesNotMatch(await s.text('check_act_editions', { acts }), /збережен/, 'портал запрацював — копій немає');
  await s.close();
});

test('один випадковий збій: копія лише того акта, решту портал віддає як завжди', async () => {
  const s = await worked([['check_references', { text: REFS }]]);
  fake.state.fail = { [CARD]: [500, 500] };
  const t = await s.text('check_references', { text: REFS });
  assert.match(t, /^Портал Ради зараз не відповідає\. За збереженою копією перевірено актів: 1 з 2 — «Про стандартизацію»/);
  assert.match(t, /\| 376-2001-п \| Чинний \| збігаються \| — \| пункту 14 Порядку: є \|/);
  await s.close();
});

// ─── service_status, інструкції, навичка ───────────────────────────────────

test('service_status: остання відповідь і помилка — окремо для карток і текстів, переживає перезапуск, без запитів', async () => {
  const s = await worked();
  const empty = await s.text('service_status', {});
  assert.match(empty, /^Портал, картки актів: остання успішна відповідь — ще не було; остання помилка — ще не було$/m);
  assert.match(empty, /^Портал, тексти актів: остання успішна відповідь — ще не було; остання помилка — ще не було$/m);
  await s.call('get_act_card', { nreg: LAW });
  fake.state.down = 504;
  await s.call('get_act_text', { nreg: LAW });
  fake.requests.length = 0;
  const when = '\\d\\d\\.\\d\\d\\.\\d{4} о \\d\\d:\\d\\d';
  const expected = [
    new RegExp(`^Портал, картки актів: остання успішна відповідь — ${when}; остання помилка — ще не було$`, 'm'),
    new RegExp(`^Портал, тексти актів: остання успішна відповідь — ще не було; остання помилка — ${when} \\(HTTP 504\\)$`, 'm'),
  ];
  const t = await s.text('service_status', {});
  for (const re of expected) assert.match(t, re);
  assert.deepEqual(paths(), []);
  await s.close();
  const again = await connect(mk(s.dir)); // той самий кеш, новий процес
  fake.requests.length = 0;
  const after = await again.text('service_status', {});
  for (const re of expected) assert.match(after, re);
  assert.deepEqual(paths(), []);
  await again.close();
});

test('інструкції сервера, повідомлення про збій і навичка кажуть одне й те саме', () => {
  const skill = fs.readFileSync(new URL('../skills/npa-ofitsiini-dzherela/SKILL.md', import.meta.url), 'utf8');
  for (const s of [SERVER_INSTRUCTIONS, OUTAGE_ASSISTANT, skill]) {
    assert.match(s, /«сервером не перевірено»/);
    assert.match(s, /check_references/);
  }
  for (const s of [SERVER_INSTRUCTIONS, skill]) assert.match(s, /«за збереженою копією/);
  assert.match(SERVER_INSTRUCTIONS, /«за збереженою копією», «… текстом» лишай/); // старий текст редакції за свіжої картки (задача 254)
  const [, a, b] = skill.match(/### А\.([\s\S]*?)### Б\.([\s\S]*?)### В\./);
  assert.match(a, /«за збереженою копією від …»/);
  assert.match(b, /«сервером не перевірено»/);
  // Після 429 — далі через сервер; режим Б — лише для актів, яких він не дав (задача 266).
  assert.match(a, /після відмови 429 працюємо через сервер далі/);
  assert.match(a, /«за збереженим текстом від …», «за збереженим текстом без картки акта …»/);
  assert.match(a, /Це не чинна редакція[^\n]*Як чинну норму його не цитуємо[^\n]*передаємо посилання на чинну редакцію/);
  assert.match(a, /переходимо в режим Б — лише для цього акта, решту й далі беремо з сервера/);
  assert.match(b, /^[^\n]*\n[^\n]*Лише для актів, яких сервер не дав зовсім/);
});
