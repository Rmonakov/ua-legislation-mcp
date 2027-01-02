// Запас текстів найуживаніших актів (задача 300): що, коли й як швидко збирає спільний сервер, коли зупиняється і як поступається людям.
// Без мережі: імітація порталу (test/fake-rada.js), час — підставний годинник; назви й тексти актів вигадані.
// Числа (3000, 50, 200, 45 с, 300, 50 МБ, сім вечорів) написано тут словами рішення власника від 02.01.2027, а не взято з коду: зміна в коді має зупинити тест.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadConfig } from '../src/config.js';
import { RadaClient } from '../src/rada-client.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { PRELOAD_FILE, Preloader, inWindow, topActs } from '../src/preload.js';
import { PORTAL_LOG_FILE } from '../src/portal-pause.js';
import { runWithKey } from '../src/request-context.js';
import { listFingerprint } from '../src/tool-list-notice.js';
import { encodeCp1251, startFakeRada } from './fake-rada.js';
import { stampFiles, startClock, stopClock } from './clock.js';
import { startHttp, waitFor } from './http-server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'bin', 'cli.js');
const MIN = 60_000;
const HOUR = 60 * MIN;
let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-preload-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  Object.assign(fake.state, { fail: {}, acts: {}, down: 0, hold: {} });
  fake.requests.length = 0;
});
afterEach(startClock);

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
const paths = () => fake.requests.map((r) => r.path);
const texts = () => paths().filter((p) => p.startsWith('/laws/show/')).map((p) => p.split('/')[3]);

// ─── Підставний годинник ───────────────────────────────────────────────────

let now = 0;
const setClock = (at) => {
  now = typeof at === 'number' ? at : Date.parse(at);
  stopClock(now);
  Date.now = () => now;
};
/** Годинник, що стартує з at і йде разом зі справжнім: для тестів, де важить черговість, а не година. */
const runClock = (at) => {
  const from = Date.parse(at);
  const t0 = performance.now();
  stopClock(from);
  Date.now = () => from + (performance.now() - t0);
};
/** «21:30» за Києвом у січні 2027 (UTC+2). */
const jan = (day, hm = '21:00') => `2027-01-${String(day).padStart(2, '0')}T${hm.padEnd(8, ':00')}+02:00`;

// ─── Вигадана база ─────────────────────────────────────────────────────────

const DAY = '20200101';
const docLine = ({ id, nreg, status = 5, edition = DAY }) => `${id}\t${nreg}\tПро вигаданий акт ${nreg}\t${status}\t1\t1:20100101:${nreg}\t\t0\t${edition}`;
/** n чинних актів 1-99, 2-99 …; на перші посилаються частіше, тож порядок — за номером. */
const madeActs = (n) => Array.from({ length: n }, (_, i) => ({ id: 1001 + i, nreg: `${i + 1}-99`, edition: DAY, cited: Math.max(1, 20 - i) }));
const linksOf = (acts) => ['from,to,typ,vid', ...acts.flatMap((a) => Array.from({ length: a.cited ?? 0 }, (_, k) => `${500_000 + k},${a.id},p,6`))].join('\n');

function saveLists(dir, acts) {
  fs.mkdirSync(path.join(dir, 'index'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index', 'doc.txt'), encodeCp1251(acts.map(docLine).join('\n')));
  fs.writeFileSync(path.join(dir, 'index', 'links.csv'), linksOf(acts));
}
const textOf = (nreg, edition) => `ЗАКОН УКРАЇНИ\r\nПро вигаданий акт ${nreg}\r\nСтаття 1. Редакція ${edition}.`;
/** Акт на порталі; size — поле картки про обсяг тексту. */
function onPortal({ nreg, edition }, { size, text = textOf(nreg, edition) } = {}) {
  fake.state.acts[nreg] = {
    card: { nreg, nazva: `Про вигаданий акт ${nreg}`, status: 5, poddat: Number(edition), eds: [{ datred: Number(edition), pidstava: 'тест', size }], types: '1', org: 1, orgdat: 20100101, orgnum: nreg },
    texts: { [edition]: text },
  };
}

/** Сервер із n актів, переліки яких уже завантажено. preloader() — ніби сервер перезапустили з тією самою текою кешу. */
function world({ n = 5, acts = madeActs(n), env = {}, dir = newDir(), lists = true } = {}) {
  if (lists) saveLists(dir, acts);
  for (const a of acts) onPortal(a);
  const start = () => {
    const cfg = loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...env });
    const client = new RadaClient(cfg);
    const index = new IndexStore(client, cfg);
    const links = new LinksStore(client, cfg);
    return { client, index, links, preload: new Preloader(client, { index, links }) };
  };
  return { dir, acts, ...start(), restart: start };
}
const savedText = (dir, nreg, edition = DAY) => fs.existsSync(path.join(dir, 'texts', `${nreg}@${edition}.txt`));
const savedCount = (dir) => (fs.existsSync(path.join(dir, 'texts')) ? fs.readdirSync(path.join(dir, 'texts')).filter((f) => f.endsWith('.txt')).length : 0);
const stateOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, PRELOAD_FILE), 'utf8'));
const logOf = (dir) => fs.readFileSync(path.join(dir, PORTAL_LOG_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

/** Годинник іде від from до to кроками step, і щоразу сервер дивиться, чи не час збирати. Повертає, скільки текстів попросили. */
async function pass(preload, from, to, step = 5000) {
  const before = texts().length;
  for (let t = Date.parse(from); t < Date.parse(to); t += step) {
    setClock(t);
    await preload.tick();
  }
  return texts().length - before;
}
/** Вечір: чверть години від 21:00 — докладно (на десяток актів досить), далі до півночі — кожні десять хвилин, а довкола півночі — кожні пів хвилини. */
async function evening(preload, day) {
  const start = await pass(preload, jan(day, '20:59'), jan(day, '21:15'));
  const middle = await pass(preload, jan(day, '21:15'), jan(day, '23:58'), 10 * MIN);
  return start + middle + (await pass(preload, jan(day, '23:58'), jan(day + 1, '00:02'), 30_000));
}

/** Сервер зі станом на диску: clean — вечорів без відмов поспіль, ev — що вже зроблено ввечері дня day. */
function seeded(w, clean, day = null, ev = {}) {
  const none = { texts: 0, saved: 0, requests: 0, bytes: 0, last: 0, misses: 0, begun: true, refused: false, trouble: null, end: null, wait: null };
  fs.writeFileSync(path.join(w.dir, PRELOAD_FILE), JSON.stringify({ version: 1, clean, missed: {}, evening: day && { ...none, day: `202701${String(day).padStart(2, '0')}`, ...ev } }));
  return w.restart();
}
/** Перші n актів уже збережено. */
function alreadySaved(w, n) {
  fs.mkdirSync(path.join(w.dir, 'texts'));
  for (const a of w.acts.slice(0, n)) fs.writeFileSync(path.join(w.dir, 'texts', `${a.nreg}@${a.edition}.txt`), textOf(a.nreg, a.edition));
}

/** Відповідь service_status — як її бачить людина. */
async function status({ client, index, links, preload }, on = true) {
  const server = createMcpServer({ client, index, links, preloadStatus: on ? () => preload.status() : null });
  const c = new Client({ name: 't', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), c.connect(b)]);
  try {
    return (await c.callTool({ name: 'service_status', arguments: {} })).content.map((x) => x.text).join('\n');
  } finally {
    await c.close();
  }
}

// ─── 1. Що зберігати ───────────────────────────────────────────────────────

test('перелік: лише чинні акти, за кількістю посилань p, не більше 3000', async () => {
  const dir = newDir();
  const acts = [
    { id: 1, nreg: '254к/96-вр', cited: 9 },
    { id: 2, nreg: '2-99', cited: 7, status: 1 }, // втратив чинність
    { id: 3, nreg: '3-99', cited: 2 },
    { id: 4, nreg: '4-99', cited: 5 },
    { id: 5, nreg: '5-99', cited: 2 },
    { id: 6, nreg: '6-99', cited: 0 }, // на нього ніхто не посилається
    { id: 7, nreg: '7-99', cited: 0 },
  ];
  saveLists(dir, acts);
  const links = path.join(dir, 'index', 'links.csv');
  // Дзеркальний запис (z) того самого зв'язку й зіпсовані рядки посиланнями не рахуються; кінці рядків — і \r\n.
  fs.appendFileSync(links, `\r\n${Array(20).fill('900,7,z,6').join('\r\n')}\r\nсміття\r\n901,7\r\n902,3,p,1\r\n`);
  const doc = path.join(dir, 'index', 'doc.txt');
  fs.writeFileSync(doc, `рядок без табуляцій\r\n\r\n${fs.readFileSync(doc, 'latin1')}\r\n`, 'latin1');
  const top = await topActs({ docFile: doc, linksFile: links });
  assert.deepEqual(top.map((a) => a.nreg), ['254к/96-вр', '4-99', '3-99', '5-99']);
  assert.equal(top[0].edition, DAY);

  const many = madeActs(3100);
  saveLists(dir, many);
  const first = await topActs({ docFile: path.join(dir, 'index', 'doc.txt'), linksFile: links });
  assert.deepEqual(first.map((a) => a.nreg), many.slice(0, 3000).map((a) => a.nreg));
});

test('перелік читається частинами: поки він складається, сервер відповідає людям', async () => {
  const dir = newDir();
  saveLists(dir, madeActs(40_000)); // ~3 МБ
  let turns = 0;
  const timer = setInterval(() => turns++, 0);
  await topActs({ docFile: path.join(dir, 'index', 'doc.txt'), linksFile: path.join(dir, 'index', 'links.csv') });
  clearInterval(timer);
  assert.ok(turns >= 5, `поки складався перелік, сервер звільнився ${turns} разів`);
});

test('порядок: найуживаніші першими; збережений у поточній редакції акт — без запиту, застарілий — заново', async () => {
  const w = world({ n: 4 });
  fs.mkdirSync(path.join(w.dir, 'texts'));
  fs.writeFileSync(path.join(w.dir, 'texts', `1-99@${DAY}.txt`), 'уже є');
  fs.writeFileSync(path.join(w.dir, 'texts', '3-99@20190101.txt'), 'попередня редакція');
  await evening(w.preload, 4);
  assert.deepEqual(texts(), ['2-99', '3-99', '4-99']);
  assert.equal(paths().some((p) => p.includes('/1-99')), false);
  assert.ok(savedText(w.dir, '3-99'));
});

test('збережено те саме й так само, як на запит людини', async () => {
  const acts = [{ id: 1, nreg: '1-99', edition: DAY, cited: 2 }, { id: 2, nreg: '2-99', edition: '20261201', cited: 1 }];
  const robot = world({ acts });
  await evening(robot.preload, 4);
  const person = world({ acts });
  setClock(jan(4, '21:30'));
  for (const a of acts) await person.client.getText(a.nreg);
  for (const a of acts) {
    const file = path.join('texts', `${a.nreg}@${a.edition}.txt`);
    assert.equal(fs.readFileSync(path.join(robot.dir, file), 'utf8'), fs.readFileSync(path.join(person.dir, file), 'utf8'));
  }
  const meta = (dir) => ({ ...JSON.parse(fs.readFileSync(path.join(dir, 'texts', '2-99@20261201.txt.meta.json'), 'utf8')), savedAt: null });
  assert.deepEqual(meta(robot.dir), meta(person.dir), 'і дата збереження, і позначка картки — як завжди');
  for (const d of [robot.dir, person.dir]) stampFiles(d);
  const [a, b] = [await robot.client.getText('1-99'), await person.client.getText('1-99')];
  assert.deepEqual(a, b);
  assert.equal(a.fromCache, true);
});

// ─── 2. Темп ───────────────────────────────────────────────────────────────

test('вікно — 21:00–24:00 за Києвом, і після переведення годинників теж', () => {
  const at = (s) => inWindow(Date.parse(s));
  assert.deepEqual(['20:59:59', '21:00:00', '23:59:59'].map((t) => at(`2027-01-04T${t}+02:00`)), [false, true, true]);
  assert.equal(at('2027-01-05T00:00:00+02:00'), false);
  // 28.03.2027 Київ переходить на літній час (UTC+3), 31.10.2027 — назад (UTC+2).
  assert.deepEqual(['2027-03-27T18:59:59Z', '2027-03-27T19:00:00Z', '2027-03-27T21:59:59Z', '2027-03-27T22:00:00Z'].map(at), [false, true, true, false]);
  assert.deepEqual(['2027-03-28T17:59:59Z', '2027-03-28T18:00:00Z', '2027-03-28T20:59:59Z', '2027-03-28T21:00:00Z'].map(at), [false, true, true, false]);
  assert.deepEqual(['2027-10-30T17:59:59Z', '2027-10-30T18:00:00Z', '2027-10-30T20:59:59Z', '2027-10-30T21:00:00Z'].map(at), [false, true, true, false]);
  assert.deepEqual(['2027-10-31T18:59:59Z', '2027-10-31T19:00:00Z', '2027-10-31T21:59:59Z', '2027-10-31T22:00:00Z'].map(at), [false, true, true, false]);
});

test('поза вікном — жодного запиту; запит, що не встиг до півночі, не надсилається', async () => {
  const w = world({ n: 200 });
  await pass(w.preload, jan(4, '00:00'), jan(4, '20:59:59'), 10 * MIN);
  assert.deepEqual(paths(), []);
  setClock(jan(4, '23:59:59'));
  const waitTurn = w.client._waitTurn.bind(w.client);
  w.client._waitTurn = async (...a) => {
    setClock(jan(5, '00:00:03')); // черги дочекалися вже після півночі
    return waitTurn(...a);
  };
  await w.preload.tick();
  assert.deepEqual(paths(), []);
});

test('перші сім вечорів — до 50 текстів, далі — до 200', async () => {
  for (const [clean, limit] of [[0, 50], [6, 50], [7, 200]]) {
    fake.requests.length = 0;
    const w = world({ n: 8 });
    const s = seeded(w, clean, 4, { texts: limit - 3, saved: limit - 3, requests: limit - 3 });
    assert.equal(await evening(s.preload, 4), 3, `${clean} вечорів без відмов`);
    assert.deepEqual(texts(), ['1-99', '2-99', '3-99']);
    assert.match(await status(s), new RegExp(`збережено текстів: ${limit}; зупинилося: до ${limit} за вечір`));
  }
});

/** Вечори від дня from: щовечора в переліку на один акт більше, тож є що збирати. refuse — дні, коли портал відмовляє. Повертає clean після кожного. */
async function streak(w, from, days, refuse = []) {
  const clean = [];
  for (let k = 0; k < days; k++) {
    const acts = madeActs(k + 1);
    for (const a of acts) onPortal(a);
    saveLists(w.dir, acts);
    if (refuse.includes(from + k)) fake.state.fail[`/laws/card/${k + 1}-99.json`] = [429];
    await pass(w.restart().preload, jan(from + k), jan(from + k, '21:02'));
    setClock(jan(from + k + 1)); // підсумок вечора підбиває наступний
    const { preload } = w.restart();
    clean.push(preload._load(now).clean);
  }
  return clean;
}

test('вечори без відмов лічаться поспіль: відмова в перший тиждень — лічба спочатку, після нього темп лишається', async () => {
  assert.deepEqual(await streak(world({ n: 1 }), 4, 9), [1, 2, 3, 4, 5, 6, 7, 7, 7]);
  assert.deepEqual(await streak(world({ n: 1 }), 4, 13, [8, 16]), [1, 2, 3, 4, 0, 1, 2, 3, 4, 5, 6, 7, 7], 'відмова 08.01 — знову сім вечорів; 16.01 — темпу вже не міняє');
});

test('вечір, коли збирати було нічого, до семи не рахується', async () => {
  const w = world({ n: 3 });
  await evening(w.preload, 4);
  await evening(w.preload, 5);
  await evening(w.preload, 6);
  setClock(jan(7));
  await w.preload.tick();
  assert.equal(stateOf(w.dir).clean, 1);
});

test('перезапуск посеред вечора не обнуляє лічильників і не скорочує паузи', async () => {
  const w = world({ n: 12 });
  let sum = 0;
  let { preload } = seeded(w, 0, 4, { texts: 42, saved: 42, requests: 84 });
  for (let t = Date.parse(jan(4)); t < Date.parse(jan(4, '21:20')); t += 20_000) {
    setClock(t);
    const was = texts().length;
    await preload.tick();
    sum += texts().length - was;
    if (texts().length > was) preload = w.restart().preload; // після кожного тексту — новий процес
  }
  assert.equal(sum, 8);
  const { texts: asked, requests, bytes } = stateOf(w.dir).evening;
  assert.deepEqual([asked, requests], [50, 100]);
  assert.equal(bytes, logOf(w.dir).reduce((n, x) => n + x.bytes, 0));
  const at = fake.requests.filter((r) => r.path.startsWith('/laws/show/')).map((r) => r.at);
  assert.ok(at.every((t, i) => !i || t - at[i - 1] >= 45_000), 'між текстами — щонайменше 45 с');
});

test('між текстами — щонайменше 45 секунд, а звичайна пауза між запитами та сама', async () => {
  const w = world({ n: 30, env: { RADA_PACE_SECONDS: '0.05' } });
  // Годинник рухає саме чекання: скільки клієнт попросив зачекати, стільки й минуло.
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...a) => (ms > 1 && ms < 1000 ? real(() => { now += ms; f(...a); }, 0) : real(f, ms, ...a));
  try {
    for (setClock(jan(4)); now < Date.parse(jan(4, '21:10')); now += 1000) await w.preload.tick();
  } finally {
    globalThis.setTimeout = real;
  }
  const at = (re) => fake.requests.filter((r) => re.test(r.path)).map((r) => r.at);
  const show = at(/show/);
  assert.ok(show.length >= 10 && show.length <= 14, `за десять хвилин — ${show.length}`);
  assert.ok(show.every((t, i) => !i || t - show[i - 1] >= 45_000));
  const all = at(/./);
  assert.ok(all.every((t, i) => !i || t - all[i - 1] >= 50), 'пауза між карткою й текстом — звичайна');
});

test('на добу — не більше 300 запитів, разом із картками', async () => {
  const w = world({ n: 8 });
  const s = seeded(w, 7, 4, { texts: 147, saved: 147, requests: 294 });
  await evening(s.preload, 4);
  assert.equal(paths().length, 6);
  assert.equal(texts().length, 3);
  assert.match(await status(s), /збережено текстів: 150; зупинилося: [^\n]*300 запитів/);
});

test('на добу — не більше 50 МБ: текст, який не вміщається, лишається на завтра', async () => {
  const w = world({ n: 12 });
  const MB = 1024 * 1024;
  for (const a of w.acts) onPortal(a, { size: 6 * MB, text: 'а'.repeat(4 * MB) }); // 8 МБ у UTF-8; межа з запасом — 1,6 від size
  const f = await startFakeRada({ gzip: false });
  f.state.acts = fake.state.acts;
  try {
    const big = world({ n: 12, dir: w.dir, env: { RADA_BASE_URL: f.url } });
    for (const a of w.acts) onPortal(a, { size: 6 * MB, text: 'а'.repeat(4 * MB) });
    f.state.acts = fake.state.acts;
    await evening(big.preload, 4);
    const ev = stateOf(w.dir).evening;
    assert.ok(ev.bytes <= 50 * MB && ev.bytes > 30 * MB, `${Math.round(ev.bytes / MB)} МБ`);
    const had = savedCount(w.dir);
    assert.match(await status(big), /зупинилося: [^\n]*50 МБ/);
    setClock(jan(5));
    await big.preload.tick();
    assert.equal(savedCount(w.dir), had + 1, 'наступного вечора — з того самого акта');
  } finally {
    await f.close();
  }
});

test('обсяг тексту в картці не вказано — рахуємо як найбільший: межі 50 МБ не перевищуємо', async () => {
  for (const [spent, asked] of [[30, 2], [45, 0]]) {
    fake.requests.length = 0;
    const w = world({ n: 2 });
    const s = seeded(w, 7, 4, { texts: 20, saved: 20, requests: 40, bytes: spent * 1024 * 1024 });
    await evening(s.preload, 4);
    assert.equal(texts().length, asked, `витрачено ${spent} МБ`);
  }
});

test('дві копії сервера з однією текою кешу (скажімо, під час оновлення): межі й 45 секунд — спільні', async () => {
  const w = world({ n: 9 });
  const other = w.restart();
  const at = [];
  for (let t = Date.parse(jan(4)); t < Date.parse(jan(4, '21:04')); t += 5000) {
    setClock(t);
    const before = texts().length;
    await Promise.all([w.preload.tick(), other.preload.tick()]);
    for (let i = before; i < texts().length; i++) at.push(t);
  }
  assert.ok(at.length >= 3, `${at.length}`);
  at.reduce((a, b) => (assert.ok(b - a >= 45_000, `${(b - a) / 1000} с`), b));
  assert.equal(stateOf(w.dir).evening.texts, at.length);
});

test('загальний добовий ліміт сервера діє й для збирання', async () => {
  const w = world({ n: 30, env: { RADA_DAILY_LIMIT: '9' } });
  await evening(w.preload, 4);
  assert.equal(paths().length, 9);
  assert.match(await status(w), /зупинилося: [^\n]*добовий ліміт сервера/);
});

test('добовий ліміт витрачено більш як наполовину — цього вечора збирання не починається', async () => {
  const day = '20270104';
  for (const usage of [{ requests: 11, bytes: 0 }, { requests: 0, bytes: 6 * 1024 * 1024 }]) {
    fake.requests.length = 0;
    const w = world({ n: 3, env: { RADA_DAILY_LIMIT: '20', RADA_DAILY_MB: '10' } });
    fs.writeFileSync(path.join(w.dir, 'usage.json'), JSON.stringify({ day, ...usage }));
    setClock(jan(4));
    const again = w.restart();
    await evening(again.preload, 4);
    assert.deepEqual(paths(), []);
    assert.match(await status(again), /не починалося: добовий ліміт сервера/);
    await evening(again.preload, 5);
    assert.equal(texts().length, 3, 'наступного вечора — як завжди');
  }
  const half = world({ n: 3, env: { RADA_DAILY_LIMIT: '20' } });
  setClock(jan(4));
  fs.writeFileSync(path.join(half.dir, 'usage.json'), JSON.stringify({ day, requests: 10, bytes: 0 }));
  assert.equal(await evening(half.restart().preload, 4), 3, 'рівно половина — ще не «більш як»');
});

// ─── Люди — попереду ───────────────────────────────────────────────────────

test('людина прийшла, поки збирання чекає своєї черги: її запит іде першим, а збирання просить пізніше', async () => {
  const w = world({ n: 2, env: { RADA_PACE_SECONDS: '0.3' } });
  runClock(jan(4));
  const tick = w.preload.tick();
  await waitFor(() => paths().length === 1, 'картка збирання'); // далі збирання чекає паузи, щоб попросити текст
  const answer = await runWithKey('k1', () => w.client.getCard('1315-18'));
  await tick;
  assert.equal(answer.nreg, '1315-18');
  assert.deepEqual(paths(), ['/laws/card/1-99.json', '/laws/card/1315-18.json'], 'текст збирання поступився');
  assert.equal(stateOf(w.dir).evening.end, null, 'це не відмова порталу');
  // Людина ще працює — збирання мовчить; через деякий час тиші — продовжує з того самого акта.
  const from = Date.now();
  setClock(from + 20_000);
  await w.preload.tick();
  assert.equal(paths().length, 2);
  setClock(from + 60_000);
  stampFiles(path.join(w.dir, 'cards'));
  w.client._lastStart = 0;
  fs.rmSync(path.join(w.dir, 'pace.json'), { force: true });
  await w.preload.tick();
  assert.equal(paths()[2], `/laws/show/1-99/ed${DAY}.txt`);
});

test('поки в черзі або в дорозі чужий запит, збирання не просить нічого', async () => {
  const w = world({ n: 2 });
  setClock(jan(4));
  let release;
  fake.state.hold['/laws/card/1315-18.json'] = new Promise((r) => (release = r));
  const person = w.client.getCard('1315-18');
  await waitFor(() => paths().length === 1, 'запит людини');
  setClock(jan(4, '21:05'));
  await w.preload.tick();
  assert.equal(paths().length, 1);
  release();
  await person;
});

test('запит збирання завис: людина чекає не довше за звичайну паузу, а не до межі очікування', async () => {
  const w = world({ n: 2, env: { RADA_PACE_SECONDS: '0.3' } });
  runClock(jan(4));
  fake.state.fail['/laws/card/1-99.json'] = ['hang'];
  const tick = w.preload.tick();
  await waitFor(() => paths().length === 1, 'запит збирання');
  const started = w.client._lastStart;
  await w.client.getCard('1315-18');
  const wait = w.client._lastStart - started;
  assert.ok(wait >= 300 && wait < 5000, `${wait} мс`);
  await tick;
  const { evening: ev } = stateOf(w.dir);
  assert.deepEqual([ev.end, ev.refused, ev.requests], [null, false, 1], 'обірвали самі: не збій порталу, але запит пораховано');
  assert.equal(w.client.usageInfo().requests, 2);
  assert.deepEqual(w.client.portalState().card.error, '', 'і стан порталу не зіпсовано');
  assert.deepEqual(logOf(w.dir).map((x) => [x.code, x.preload]), [['cancelled', true], [200, undefined]]);
  // Того вечора цей акт більше не чіпаємо — беремо наступний.
  setClock(Date.now() + 60_000);
  w.client._lastStart = 0;
  fs.rmSync(path.join(w.dir, 'pace.json'), { force: true });
  w.client.cfg.paceMs = 0;
  await w.preload.tick();
  assert.deepEqual(texts(), ['2-99']);
});

/** Запит збирання на path завис, прийшла людина — сервер обірвав його сам. Потім — пів хвилини тиші й звичайний темп. */
async function interrupted(w, path) {
  fake.state.fail[path] = ['hang'];
  const tick = w.preload.tick();
  await waitFor(() => paths().at(-1) === path, `запит збирання ${path}`);
  await w.client.getCard('1315-18', { fresh: true });
  await tick;
  setClock(Date.now() + 60_000);
}

test('сервер сам обірвав запит тексту заради людини: це не «портал не віддав» — акт беремо завтра, і вечір триває', async () => {
  const w = world({ n: 5 });
  setClock(jan(4));
  for (const nreg of ['1-99', '2-99', '3-99']) await interrupted(w, `/laws/show/${nreg}/ed${DAY}.txt`);
  const { missed, evening: ev } = stateOf(w.dir);
  assert.deepEqual([missed, ev.misses, ev.end, ev.refused], [{}, 0, null, false]);
  await evening(w.preload, 4);
  assert.deepEqual(texts().slice(3), ['4-99', '5-99']);
  assert.match(await status(w), /збережено текстів: 2; зупинилося: решту відкладено до наступного вечора/);
  await evening(w.preload, 5);
  assert.deepEqual(texts().slice(5), ['1-99', '2-99', '3-99'], 'наступного вечора, а не за тиждень');
  assert.equal(stateOf(w.dir).clean, 1, 'вечір без відмов');
});

test('те саме із застарілим текстом: людина прийшла між карткою і текстом або під час запиту тексту', async () => {
  const acts = [1, 2].map((id) => ({ id, nreg: `${id}-99`, edition: '20261201', cited: 9 - id }));
  const w = world({ acts, env: { RADA_PACE_SECONDS: '0.3' } });
  fs.mkdirSync(path.join(w.dir, 'texts'));
  for (const a of acts) fs.writeFileSync(path.join(w.dir, 'texts', `${a.nreg}@${a.edition}.txt`), 'збережено давньою версією, без дати');
  runClock(jan(4));
  const tick = w.preload.tick();
  await waitFor(() => paths().length === 1, 'картка збирання');
  await w.client.getCard('1315-18');
  await tick;
  assert.deepEqual(texts(), [], 'текст поступився');
  assert.deepEqual([stateOf(w.dir).missed, stateOf(w.dir).evening.misses], [{}, 0]);
  w.client.cfg.paceMs = 0;
  setClock(Date.now() + 60_000);
  stampFiles(path.join(w.dir, 'cards'));
  await interrupted(w, '/laws/show/1-99/ed20261201.txt');
  assert.deepEqual([stateOf(w.dir).missed, stateOf(w.dir).evening.misses], [{}, 0]);
  await evening(w.preload, 4);
  assert.deepEqual(texts(), ['1-99', '2-99'], 'того самого вечора — наступний акт');
  await evening(w.preload, 5);
  assert.deepEqual(texts(), ['1-99', '2-99', '1-99']);
});

test('збирання вже просить той самий застарілий текст — людина на нього не чекає', async () => {
  const w = world({ acts: [{ id: 1, nreg: '1-99', edition: '20261201', cited: 1 }] });
  setClock(jan(4));
  fs.mkdirSync(path.join(w.dir, 'texts'));
  fs.writeFileSync(path.join(w.dir, 'texts', '1-99@20261201.txt'), 'збережено давньою версією, без дати'); // такий текст сервер один раз оновлює
  await w.client.getCard('1-99');
  stampFiles(path.join(w.dir, 'cards'));
  setClock(jan(4, '21:05'));
  const show = '/laws/show/1-99/ed20261201.txt';
  fake.state.fail[show] = ['hang'];
  const tick = w.preload.tick();
  await waitFor(() => texts().length === 1, 'запит збирання');
  const r = await w.client.getText('1-99');
  assert.equal(r.text, textOf('1-99', '20261201'));
  assert.equal(r.stale, undefined);
  await tick;
});

test('квот ключів збирання не витрачає', async () => {
  const w = world({ n: 3 });
  w.client.quotaFor = () => 1;
  await runWithKey('k1', () => evening(w.preload, 4));
  assert.equal(texts().length, 3);
  assert.deepEqual(w.client.keyUsage.keys, {});
});

// ─── 3. Зупинка ────────────────────────────────────────────────────────────

for (const code of [429, 403, 500, 502, 503, 504, 'timeout', 'cut']) {
  for (const what of ['card', 'text']) {
    test(`відмова (${code}) на ${what === 'card' ? 'картку' : 'текст'}: до наступного вечора — жодного запиту, повтору немає`, async () => {
      const w = world({ n: 6 });
      fake.state.fail[what === 'card' ? '/laws/card/3-99.json' : `/laws/show/3-99/ed${DAY}.txt`] = [code];
      await evening(w.preload, 4);
      const asked = what === 'card' ? 5 : 6;
      assert.equal(paths().length, asked);
      await evening(w.restart().preload, 4); // перезапуск того самого вечора нічого не міняє
      assert.equal(paths().length, asked);
      const said = await status(w);
      assert.match(said, typeof code === 'number' ? new RegExp(`зупинилося: портал відмовив [^\\n]*HTTP ${code}`) : /зупинилося: портал не відповів/);
      fs.rmSync(path.join(w.dir, 'portal-pause.json'), { force: true });
      await evening(w.preload, 5);
      assert.deepEqual(texts().slice(-4), ['3-99', '4-99', '5-99', '6-99'], 'наступного вечора — далі, з того самого акта');
    });
  }
}

test('портал відмовив людині під час вечірнього вікна — збирання теж зупиняється; удень — ні', async () => {
  const w = world({ n: 6 });
  const person = (code) => {
    fake.state.fail['/laws/card/1315-18.json'] = [code];
    return w.client.getCard('1315-18', { fresh: true, mayRetry: () => false }).catch(() => {});
  };
  setClock(jan(4, '15:00'));
  await person(503);
  await pass(w.preload, jan(4), jan(4, '21:02'));
  assert.ok(texts().length >= 2);
  const before = texts().length;
  await person(503);
  await pass(w.preload, jan(4, '21:05'), jan(5, '00:00'), 2 * MIN);
  assert.equal(texts().length, before);
  assert.match(await status(w), /зупинилося: портал відмовив на інший запит сервера/);
});

test('діє пауза після 429 — збирання не починається', async () => {
  const w = world({ n: 3 });
  setClock(jan(4, '20:50'));
  fake.state.fail['/laws/show/1315-18/ed20250828.txt'] = [{ status: 429, headers: { 'Retry-After': '7200' } }];
  await w.client.getText('1315-18').catch(() => {});
  fake.requests.length = 0;
  await pass(w.preload, jan(4), jan(4, '22:49'), 5 * MIN);
  assert.deepEqual(paths(), []);
  assert.match(await status(w), /портал просив зачекати/);
  await pass(w.restart().preload, jan(4, '22:49'), jan(4, '22:56'));
  assert.equal(texts().length, 3, 'пауза минула — можна');
});

test('іншій копії сервера портал відмовив, поки ця чекала паузи перед текстом: цього вечора — більше жодного запиту', async () => {
  const w = world({ n: 3, env: { RADA_PACE_SECONDS: '1' } });
  const other = w.restart();
  runClock(jan(4));
  const tick = w.preload.tick();
  await waitFor(() => fs.existsSync(path.join(w.dir, PRELOAD_FILE)) && stateOf(w.dir).evening.bytes > 0, 'картку отримано');
  other.client.onTrouble({ code: 503, preload: false }); // з'єднання в цьому процесі одне на всіх, тож справжнього запиту поруч не надіслати
  await tick;
  w.client.cfg.paceMs = 0;
  await evening(w.preload, 4);
  assert.deepEqual(paths(), ['/laws/card/1-99.json']);
  assert.match(await status(w), /зупинилося: портал відмовив на інший запит сервера/);
});

test('портал відсилає на чужу адресу або віддає порожнє: такого не зберігаємо, третій поспіль — кінець вечора', async () => {
  const away = { status: 302, headers: { Location: 'https://example.org/' }, body: 'Found. Redirecting to https://example.org/' };
  const broken = [
    ['картка — на чужу адресу', (n) => ({ [`/laws/card/${n}-99.json`]: [away] })],
    ['картка — по колу', (n) => ({ [`/laws/card/${n}-99.json`]: Array(9).fill({ status: 302, headers: { Location: `/laws/card/${n}-99.json` } }) })],
    ['текст — на чужу адресу', (n) => ({ [`/laws/show/${n}-99/ed${DAY}.txt`]: [away] })],
    ['текст порожній', null],
  ];
  for (const [name, fail] of broken) {
    fake.requests.length = 0;
    const w = world({ n: 5 });
    for (const n of [1, 2, 3, 4, 5]) {
      if (fail) Object.assign(fake.state.fail, fail(n));
      else onPortal(w.acts[n - 1], { text: ' \r\n' });
    }
    await evening(w.preload, 4);
    assert.equal(savedCount(w.dir), 0, name);
    assert.equal(new Set(paths().map((p) => p.match(/\d-99/)[0])).size, 3, name);
    const { evening: ev } = stateOf(w.dir);
    assert.deepEqual([ev.end, ev.saved], ['misses', 0], name);
    fake.state.fail = {};
  }
});

test('сам портал показує в картці давнішу редакцію, ніж у переліку: акт відкладено на тиждень, а не питаємо щовечора', async () => {
  const acts = madeActs(2);
  const w = world({ acts });
  saveLists(w.dir, acts.map((a) => (a.nreg === '1-99' ? { ...a, edition: '20270103' } : a)));
  await evening(w.preload, 4);
  const before = paths().filter((p) => p.includes('/1-99')).length;
  await evening(w.preload, 5);
  assert.equal(paths().filter((p) => p.includes('/1-99')).length, before);
});

test('текст отримано, а записати його в теку кешу не вдалося: портал тут ні до чого — так і кажемо', async (t) => {
  const w = world({ n: 5 });
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (String(file).includes(`${path.sep}texts${path.sep}`)) throw Object.assign(new Error('немає місця'), { code: 'ENOSPC' });
    return write(file, ...rest);
  });
  await evening(w.preload, 4);
  assert.equal(texts().length, 1);
  const { missed, evening: ev } = stateOf(w.dir);
  assert.deepEqual([missed, ev.saved, ev.refused], [{}, 0, false]);
  assert.match(await status(w), /зупинилося: текст отримано, але записати його в теку кешу не вдалося/);
});

test('портал віддав збиранню порожнє замість нового тексту — людина однаково просить свій запит', async () => {
  const w = world({ acts: [{ id: 1, nreg: '1-99', edition: '20261201', cited: 1 }] });
  fs.mkdirSync(path.join(w.dir, 'texts'));
  fs.writeFileSync(path.join(w.dir, 'texts', '1-99@20261201.txt'), 'збережено давньою версією, без дати');
  fake.state.acts['1-99'].texts['20261201'] = ' ';
  await pass(w.preload, jan(4), jan(4, '21:01'));
  assert.equal(texts().length, 1);
  onPortal(w.acts[0]);
  const r = await w.client.getText('1-99');
  assert.deepEqual([r.text, r.stale], [textOf('1-99', '20261201'), undefined]);
});

test('картка в кеші старіша за щойно оновлений перелік: нову редакцію беремо завтра, а не за тиждень', async () => {
  const w = world({ n: 2 });
  setClock(jan(4, '18:00'));
  await w.client.getCard('1-99');
  stampFiles(path.join(w.dir, 'cards'));
  const changed = w.acts.map((a) => (a.nreg === '1-99' ? { ...a, edition: '20270103' } : a));
  onPortal(changed[0]);
  fake.state.acts['1-99'].texts[DAY] = textOf('1-99', DAY); // попередня редакція на порталі лишається
  saveLists(w.dir, changed);
  await evening(w.preload, 4);
  assert.equal(savedText(w.dir, '1-99', '20270103'), false);
  assert.deepEqual(stateOf(w.dir).missed, {});
  await evening(w.preload, 5);
  assert.ok(savedText(w.dir, '1-99', '20270103'));
});

test('стан раз не записався наприкінці вечора — записуємо знову, а service_status про це не твердить цілий день', async (t) => {
  const w = world({ n: 3 });
  const { preload } = Object.assign(w, seeded(w, 0, 4, { texts: 49, saved: 49, requests: 98 }));
  await pass(preload, jan(4), jan(4, '21:00:03'), 1000);
  assert.equal(texts().length, 1);
  const write = fs.writeFileSync;
  let busy = true;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (busy && String(file).includes(PRELOAD_FILE)) throw Object.assign(new Error('зайнято'), { code: 'EBUSY' });
    return write(file, ...rest);
  });
  await pass(preload, jan(4, '21:00:03'), jan(4, '21:03'));
  assert.equal(stateOf(w.dir).evening.end, null, 'кінець вечора не записався');
  busy = false;
  await pass(preload, jan(4, '21:03'), jan(4, '21:06'));
  assert.equal(stateOf(w.dir).evening.end, 'texts');
  setClock(jan(5, '09:00'));
  assert.match(await status(w), /збережено текстів: 50; зупинилося: до 50 за вечір/);
});

test('стан не записався за хвилину до півночі — зранку service_status записує його сам і показує підсумок', async (t) => {
  const w = world({ n: 3 });
  await pass(w.preload, jan(4), jan(4, '21:04'));
  const write = fs.writeFileSync;
  let busy = true;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (busy && String(file).includes(PRELOAD_FILE)) throw Object.assign(new Error('зайнято'), { code: 'EBUSY' });
    return write(file, ...rest);
  });
  setClock(jan(4, '23:59'));
  w.client.onTrouble({ code: 503, preload: false });
  setClock(jan(5, '09:00'));
  assert.match(await status(w), /не вдається записати/);
  busy = false;
  // Тим часом інша копія сервера записала більші лічильники — їх не затираємо.
  const other = stateOf(w.dir);
  other.evening.requests += 10;
  write(path.join(w.dir, PRELOAD_FILE), JSON.stringify(other));
  assert.match(await status(w), /збережено текстів: 3; зупинилося: портал відмовив/);
  assert.deepEqual([stateOf(w.dir).evening.requests, stateOf(w.dir).evening.end], [other.evening.requests, 'trouble']);
});

test('інша копія сервера дістала 429, поки збирання мало лише картку: текст не просимо, а акт — не «портал не віддав»', async () => {
  const w = world({ n: 2 });
  setClock(jan(4));
  const card = '/laws/card/1-99.json';
  let release;
  fake.state.hold[card] = new Promise((r) => (release = r));
  const tick = w.preload.tick();
  await waitFor(() => paths().length === 1, 'картка збирання');
  await w.restart().client.pause.refuse('text', '600');
  release();
  await tick;
  assert.deepEqual(paths(), [card]);
  assert.deepEqual([stateOf(w.dir).missed, stateOf(w.dir).evening.misses], [{}, 0]);
  await pass(w.preload, jan(4, '21:09'), jan(4, '21:13'));
  assert.deepEqual(texts(), ['1-99', '2-99'], 'пауза минула — з того самого акта');
});

test('відмова збирання не забирає в людини свіжого тексту', async () => {
  const acts = [{ id: 1, nreg: '1-99', edition: DAY, cited: 2 }, { id: 2, nreg: '2-99', edition: '20261201', cited: 1 }];
  const w = world({ acts });
  fs.mkdirSync(path.join(w.dir, 'texts'));
  fs.writeFileSync(path.join(w.dir, 'texts', '2-99@20261201.txt'), 'старий текст');
  for (const code of [500, 403]) {
    setClock(jan(code === 500 ? 4 : 5));
    fake.state.fail[`/laws/show/1-99/ed${DAY}.txt`] = [code];
    await w.preload.tick();
    fs.writeFileSync(path.join(w.dir, 'texts', '2-99@20261201.txt'), 'старий текст');
    fs.rmSync(path.join(w.dir, 'texts', '2-99@20261201.txt.meta.json'), { force: true });
    const r = await w.client.getText('2-99');
    assert.equal(r.stale, undefined, `${code}: людина отримує свіже, а не «портал щойно відмовив»`);
  }
});

test('портал віддає не те (404, сторінка сайту): акт пропущено на тиждень, третій поспіль — кінець вечора', async () => {
  const w = world({ n: 9 });
  delete fake.state.acts['2-99'].texts[DAY]; // 404 на текст редакції, яку називає картка
  delete fake.state.acts['4-99']; // немає й картки
  fake.state.acts['5-99'].texts[DAY] = '<html><body>сторінка</body></html>';
  await evening(w.preload, 4);
  assert.deepEqual([1, 3, 6, 7, 8, 9].map((i) => savedText(w.dir, `${i}-99`)), Array(6).fill(true));
  assert.equal(paths().filter((p) => p.includes('/2-99')).length, 2, 'картка й текст, без запасного запиту тексту без дати');
  const before = paths().length;
  await evening(w.preload, 5);
  assert.equal(paths().length, before, 'щовечора ті самі акти не питаємо');
  await evening(w.preload, 12);
  assert.ok(paths().length > before, 'через тиждень — ще раз');

  fake.requests.length = 0;
  const broken = world({ n: 9 });
  for (const a of broken.acts) fake.state.acts[a.nreg].texts[DAY] = '<html><body>сторінка</body></html>';
  await evening(broken.preload, 4);
  assert.deepEqual(texts(), ['1-99', '2-99', '3-99']);
  assert.match(await status(broken), /зупинилося: портал тричі поспіль не віддав тексту/);
});

// ─── 4. Оновлення змінених ─────────────────────────────────────────────────

test('перелік документів оновився: заново — лише акт, у якого змінилася дата редакції; самих переліків збирання не завантажує', async () => {
  const w = world({ n: 5 });
  await evening(w.preload, 4);
  await evening(w.preload, 5);
  assert.equal(texts().length, 5);
  fake.requests.length = 0;
  const changed = w.acts.map((a) => (a.nreg === '4-99' ? { ...a, edition: '20261230' } : a));
  onPortal(changed[3]);
  saveLists(w.dir, changed);
  await evening(w.preload, 6);
  assert.deepEqual(paths(), ['/laws/card/4-99.json', '/laws/show/4-99/ed20261230.txt']);
  // Переліки давні (понад тиждень) — оновить їх перший, кому вони знадобляться, як і тепер.
  const old = new Date(Date.parse(jan(4)) - 30 * 24 * HOUR);
  for (const f of ['doc.txt', 'links.csv']) fs.utimesSync(path.join(w.dir, 'index', f), old, old);
  await evening(w.preload, 7);
  assert.equal(paths().length, 2);
});

test('картка новіша за перелік: збережено нову редакцію, і щовечора того самого не просимо', async () => {
  const w = world({ n: 2 });
  onPortal({ nreg: '1-99', edition: '20261230' });
  await evening(w.preload, 4);
  assert.ok(savedText(w.dir, '1-99', '20261230'));
  const before = paths().length;
  await evening(w.restart().preload, 5);
  assert.equal(paths().length, before);
});

test('переліку на сервері ще немає — збирання чекає й каже про це, а сам перелік не завантажує', async () => {
  const w = world({ n: 2, lists: false });
  await evening(w.preload, 4);
  assert.deepEqual(paths(), []);
  assert.match(await status(w), /doc\.txt[^\n]*ще немає/);
});

// ─── Стан ──────────────────────────────────────────────────────────────────

test('стан зіпсовано або він чужий — починаємо з найобережнішого темпу, а не падаємо', async () => {
  const broken = ['', '{"version":1,"clean":7', 'null', '[]', '"x"', '{"version":1,"clean":"7"}', '{"version":1,"clean":-3,"evening":{}}', '{"version":2,"clean":9}',
    '{"version":1,"clean":7,"missed":5,"evening":null}', `{"version":1,"clean":7,"missed":{},"evening":{"day":"20270104","texts":"багато"}}`];
  for (const raw of broken) {
    fake.requests.length = 0;
    const w = world({ n: 3 });
    fs.writeFileSync(path.join(w.dir, PRELOAD_FILE), raw);
    assert.equal(await pass(w.restart().preload, jan(4), jan(4, '21:05')), 3, raw);
    const { clean, evening: ev } = stateOf(w.dir);
    assert.deepEqual([clean, ev.texts, ev.saved], [0, 3, 3], raw);
  }
});

test('стан не записується — збирання не просить нічого: після перезапуску межі б загубилися', async () => {
  const w = world({ n: 3 });
  fs.mkdirSync(path.join(w.dir, PRELOAD_FILE)); // на місці файлу — тека
  await pass(w.preload, jan(4), jan(4, '21:30'));
  assert.deepEqual(paths(), []);
  assert.match(await status(w), /не вдається записати [^\n]*preload\.json/);
  fs.rmdirSync(path.join(w.dir, PRELOAD_FILE));
  await pass(w.preload, jan(4, '21:30'), jan(5, '00:00'), MIN);
  assert.equal(texts().length, 3, 'запис відновився — збирання теж');
  assert.doesNotMatch(await status(w), /не вдається записати/);
});

test('годинник перевели назад — межі того вечора не обнуляються, а збирання не зависає', async () => {
  const w = world({ n: 9 });
  const { preload } = seeded(w, 0, 5, { texts: 46, saved: 46, requests: 92 });
  assert.equal(await pass(preload, jan(5, '22:00'), jan(5, '22:02')), 3);
  assert.equal(await evening(preload, 4), 1, 'лишився один із тих самих п’ятдесяти');
  assert.equal(await evening(preload, 6), 5, 'наступний вечір — як завжди');
});

// ─── 5. Увімкнення і видимість ─────────────────────────────────────────────

test('RADA_PRELOAD: типово вимкнено', () => {
  assert.equal(loadConfig({}).preload, false);
  for (const v of ['off', '0', '', 'так']) assert.equal(loadConfig({ RADA_PRELOAD: v }).preload, false);
  for (const v of ['on', 'ON', '1', 'true']) assert.equal(loadConfig({ RADA_PRELOAD: v }).preload, true);
});

test('service_status: скільки є з переліку, скільки збережено останнього вечора, чому зупинилося; без увімкнення — ні слова більше', async () => {
  const w = world({ n: 60 });
  alreadySaved(w, 47);
  setClock(jan(4, '12:00'));
  const off = await status(w, false);
  assert.doesNotMatch(off, /Запас|збиранн/i);
  assert.match(await status(w), /Запас текстів: у поточній редакції є 47 з 60 найуживаніших актів/);
  assert.match(await status(w), /ще не було/);
  Object.assign(w, seeded(w, 0, 4, { texts: 47, saved: 47, requests: 94 }));
  await pass(w.preload, jan(4), jan(4, '21:01'));
  assert.match(await status(w), /цього вечора збережено текстів: 49; збирання триває/);
  await evening(w.preload, 4);
  setClock(jan(5, '09:00'));
  const on = await status(w);
  assert.match(on, /Запас текстів: у поточній редакції є 50 з 60 найуживаніших актів/);
  assert.match(on, /останнього вечора \(04\.01\.2027\) збережено текстів: 50; зупинилося: [^\n]*50 за вечір/);
  await evening(w.restart().preload, 5);
  const done = await status(w.restart());
  assert.match(done, /є 60 з 60 [^\n]*/);
  assert.match(done, /05\.01\.2027\) збережено текстів: 10; зупинилося: [^\n]*уже збережено/);
  // Решта відповіді — та сама, що й без збирання.
  const rest = (s) => s.split('\n').filter((l) => !/^Запас текстів/.test(l)).join('\n');
  assert.equal(rest(await status(w)), await status(w, false));
});

test('service_status на великому запасі: сервер тим часом відповідає людям, а вдруге тих самих файлів не читає', async (t) => {
  const w = world({ n: 120 });
  alreadySaved(w, 120);
  setClock(jan(4, '12:00'));
  const read = fs.readFileSync;
  let [reads, inRow, longest] = [0, 0, 0];
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (!String(file).endsWith('.meta.json')) return read(file, ...rest);
    reads++;
    longest = Math.max(longest, ++inRow);
    for (const end = performance.now() + 3; performance.now() < end; ); // повільний диск
    return read(file, ...rest);
  });
  let on = true;
  t.after(() => (on = false));
  (function beat() {
    inRow = 0;
    if (on) setImmediate(beat);
  })();
  assert.match(await status(w), /є 120 з 120/);
  assert.equal(reads, 120);
  assert.ok(longest <= 20, `поспіль прочитано ${longest}`);
  reads = 0;
  assert.match(await status(w), /є 120 з 120/);
  assert.equal(reads, 0);
  fs.rmSync(path.join(w.dir, 'texts', `${w.acts[0].nreg}@${w.acts[0].edition}.txt`));
  assert.match(await status(w), /є 119 з 120/, 'файлу не стало — і в рахунку його немає');
});

test('service_status не ламається, коли переліку не прочитати', async (t) => {
  const w = world({ n: 3 });
  setClock(jan(4, '12:00'));
  const stat = fs.statSync;
  t.mock.method(fs, 'statSync', (file, ...rest) => {
    if (String(file).endsWith('doc.txt')) throw Object.assign(new Error('зайнято'), { code: 'EPERM' });
    return stat(file, ...rest);
  });
  assert.match(await status(w), /Запас текстів: переліку актів зараз не прочитати/);
});

test('журнал запитів: запити збирання позначено; відмови людям і збиранню service_status не змішує', async () => {
  const w = world({ n: 3 });
  setClock(jan(4, '20:00'));
  await w.client.getCard('1315-18');
  fake.state.fail[`/laws/show/2-99/ed${DAY}.txt`] = [500];
  await evening(w.preload, 4);
  setClock(jan(4, '23:00'));
  assert.deepEqual(logOf(w.dir).map((x) => [x.what, x.code, x.preload]), [['card', 200, undefined], ['card', 200, true], ['text', 200, true], ['card', 200, true], ['text', 500, true]]);
  const said = await status(w);
  assert.doesNotMatch(said, /Відмови порталу сьогодні/);
  fake.state.fail['/laws/card/1315-18.json'] = [503];
  await w.client.getCard('1315-18', { fresh: true, mayRetry: () => false }).catch(() => {});
  assert.match(await status(w), /Відмови порталу сьогодні: картки — 1 \(HTTP 503\)/);
});

test('перелік інструментів та інструкції сервера від збирання не залежать', async () => {
  const w = world({ n: 1 });
  const print = (on) => listFingerprint(() => createMcpServer({ client: w.client, index: w.index, links: w.links, preloadStatus: on ? () => w.preload.status() : null }));
  assert.equal(await print(true), await print(false));
});

const childEnv = (dir, extra) => {
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_PRELOAD: _p, RADA_PORTAL_PROBE: _b, ...rest } = process.env;
  const clock = path.join(HERE, 'shifted-clock.cjs').replace(/\\/g, '/');
  return { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, NODE_OPTIONS: `--require "${clock}"`, TEST_CLOCK_START: jan(4, '21:30'), ...extra };
};

test('HTTP-режим: увімкнено — ввечері збирає сам; вимкнено — жодного запиту', async () => {
  const off = world({ n: 2 });
  const a = await startHttp({ env: childEnv(off.dir) });
  try {
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual(paths(), []);
    assert.equal(fs.existsSync(path.join(off.dir, PRELOAD_FILE)), false);
    assert.doesNotMatch(a.out.stderr, /Запас/);
  } finally {
    await a.stop();
  }
  const on = world({ n: 2 });
  const b = await startHttp({ env: childEnv(on.dir, { RADA_PRELOAD: 'on' }) });
  try {
    await waitFor(() => savedText(on.dir, '1-99'), 'перший текст запасу');
    assert.deepEqual(paths(), ['/laws/card/1-99.json', `/laws/show/1-99/ed${DAY}.txt`]);
    assert.match(b.out.stderr, /Запас текстів/);
  } finally {
    await b.stop();
  }
});

test('локальний сервер людини (stdio) нічого не збирає, хоч би RADA_PRELOAD і було задано', async () => {
  const w = world({ n: 2 });
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: childEnv(w.dir, { RADA_PRELOAD: 'on' }) }));
  try {
    await new Promise((r) => setTimeout(r, 2500));
    const said = (await c.callTool({ name: 'service_status', arguments: {} })).content.map((x) => x.text).join('\n');
    assert.doesNotMatch(said, /Запас/);
    assert.deepEqual(paths(), []);
  } finally {
    await c.close();
  }
});
