// Збережений текст редакції, яка ще могла змінитися (задача 254): майбутня, без визначеної дати або збережена до того, як набрала чинності.
// Без мережі: імітація порталу (test/fake-rada.js). Час рухає clock(): зсуває Date, а не час файлів — той у справжньому кеші буває будь-яким.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { safeName, todayYmd } from '../src/format.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { RadaClient } from '../src/rada-client.js';
import { runWithKey } from '../src/request-context.js';
import { dayOf } from '../src/saved-copy.js';
import { createMcpServer } from '../src/server.js';
import { DOC_TXT, LINKS_CSV, startFakeRada } from './fake-rada.js';

const DAY = 864e5;
const RealDate = Date;
/** Годинник, що пішов уперед на days діб (і minutes хвилин); clock(0) — справжній. */
function clock(days, minutes = 0) {
  const shift = days * DAY + minutes * 60_000;
  globalThis.Date = !shift ? RealDate : class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [RealDate.now() + shift]));
    }
    static now() {
      return RealDate.now() + shift;
    }
  };
}

const ymd = (days) => todayYmd(new RealDate(RealDate.now() + days * DAY));
const NOW = '20251120'; // чинна редакція, давніша за першу версію сервера (24.11.2026): її тексту без запису не оновлюємо
const SOON = ymd(5); // набере чинності за 5 днів
const FAR = ymd(200);
const OPEN = '30000101'; // без визначеної дати
const OPEN2 = '30000102';
const LAW = '777-20';
const TITLE = 'Про тестові майбутні зміни';
const CARD = `/laws/card/${LAW}.json`;
const TEXT = (ed) => `/laws/show/${LAW}/ed${ed}.txt`;
const LINK = (ed) => `https://zakon.rada.gov.ua/laws/show/${LAW}/ed${ed}`;
const SAVED = dayOf(RealDate.now());

const body = (first, second) => ['ЗАКОН УКРАЇНИ', TITLE, 'Стаття 1. Перша стаття', `1. ${first}`, 'Стаття 2. Друга стаття', `1. ${second}`].join('\r\n');
const act = () => ({
  card: {
    dokid: 77, nreg: LAW, nazva: TITLE, status: 5, orgdat: 20200101, orgnum: '777-IX', poddat: Number(NOW), pidstava: '4000-20', types: '1', org: 1,
    eds: [
      { datred: 20200101, pidstava: '', size: 900 },
      { datred: Number(NOW), pidstava: '4000-20', size: 1000 },
      { datred: Number(SOON), pidstava: '5000-20', size: 1010 },
      { datred: Number(FAR), pidstava: '5001-20', size: 1020 },
      { datred: Number(OPEN), pidstava: '5002-20', size: 1030, comment: 'з дня припинення чи скасування воєнного стану' },
      { datred: Number(OPEN2), pidstava: '5003-20', size: 1040 },
    ],
  },
  texts: {
    20200101: body('Давня норма.', 'Давня друга норма.'),
    [NOW]: body('Стала норма.', 'Чинна друга норма.'),
    [SOON]: body('Стала норма.', 'Друга норма з найближчої редакції.'),
    [FAR]: body('Стала норма.', 'Друга норма з далекої редакції.'),
    [OPEN]: body('Стала норма.', 'Друга норма без дати.'),
    [OPEN2]: body('Стала норма.', 'Друга норма без дати, наступна.'),
  },
});

let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-future-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  Object.assign(fake.state, {
    fail: {}, down: 0, acts: { [LAW]: act() }, linksCsv: LINKS_CSV,
    docTxt: `${DOC_TXT}\r\n77\t${LAW}\t${TITLE}\t5\t1\t1:20200101:777-IX\t\t0\t${NOW}`,
  });
  fake.requests.length = 0;
});
afterEach(() => clock(0));

const cacheDir = () => fs.mkdtempSync(path.join(tmp, 'c-'));
const mk = (dir = cacheDir(), env = {}) => new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...env }));
/** Картка не застаріває: годинник тесту зсуває Date, а не час її файлу, тож інакше вона щоразу здавалася б старою. */
const CARD_KEPT = { RADA_CARD_TTL_MINUTES: '600000' };
const count = (p) => fake.requests.filter((r) => r.path === p).length;
const texts = () => fake.requests.filter((r) => r.path.startsWith('/laws/show/')).length;
const textFile = (client, ed, nreg = LAW) => path.join(client.dir, 'texts', `${safeName(nreg)}@${ed}.txt`);
const the = () => fake.state.acts[LAW];
const edition = (ed) => the().card.eds.find((e) => String(e.datred) === ed);
/** Редакція набрала чинності: картка називає її поточною. */
const inForce = (ed) => Object.assign(the().card, { poddat: Number(ed), pidstava: edition(ed).pidstava });
/** Кеш, перенесений зі старої версії: тексти без записаної дати збереження. */
function forget(client) {
  const dir = path.join(client.dir, 'texts');
  for (const f of fs.readdirSync(dir)) if (!f.endsWith('.txt')) fs.unlinkSync(path.join(dir, f));
}
const touch = (client, ed, at) => fs.utimesSync(textFile(client, ed), at, at);

// ─── Коли збережений текст віддаємо без запиту ─────────────────────────────

test('чинна й минула редакції: збережений текст — без строку і без жодного нового запиту', async () => {
  const client = mk();
  for (const ed of [NOW, '20200101']) await client.getText(LAW, ed);
  clock(500);
  for (const ed of [NOW, '20200101', null]) {
    const r = await client.getText(LAW, ed);
    assert.equal(r.fromCache, true);
    assert.equal(r.stale, undefined);
  }
  assert.equal(texts(), 2);
});

test('чинна й минула редакції до 24.11.2026 зі старого кешу (дати збереження не записано): без строку і без запитів, хоч би який час файлу', async () => {
  const client = mk();
  for (const ed of [NOW, '20200101']) await client.getText(LAW, ed);
  forget(client);
  for (const at of [new Date('2019-01-01'), new Date()]) {
    touch(client, NOW, at);
    touch(client, '20200101', at);
    for (const ed of [NOW, '20200101']) assert.equal((await client.getText(LAW, ed)).stale, undefined);
  }
  assert.equal(texts(), 2);
});

test('збережено до дати редакції, а дата настала: один запит, далі — без строку', async () => {
  const client = mk();
  await client.getText(LAW, SOON);
  the().texts[SOON] = body('Стала норма.', 'Остаточна друга норма.');
  inForce(SOON);
  clock(6);
  assert.equal(client.hasText(LAW, SOON), false);
  const r = await client.getText(LAW);
  assert.equal(r.edition, SOON);
  assert.match(r.text, /Остаточна друга норма/);
  assert.equal(r.stale, undefined);
  assert.equal(count(TEXT(SOON)), 2);
  clock(400);
  assert.equal(client.hasText(LAW, SOON), true);
  assert.match((await client.getText(LAW, SOON)).text, /Остаточна друга норма/);
  assert.equal(count(TEXT(SOON)), 2);
});

for (const [name, ed] of [['майбутня', FAR], ['без визначеної дати', OPEN], ['без визначеної дати, друга', OPEN2]]) {
  test(`${name}: до 7 днів — зі збереженого, далі — один запит`, async () => {
    const client = mk();
    await client.getText(LAW, ed);
    clock(6.9);
    assert.equal(client.hasText(LAW, ed), true);
    assert.equal((await client.getText(LAW, ed)).stale, undefined);
    assert.equal(count(TEXT(ed)), 1);
    the().texts[ed] = body('Стала норма.', 'Свіжа друга норма.');
    clock(7.1);
    assert.equal(client.hasText(LAW, ed), false);
    const r = await client.getText(LAW, ed);
    assert.match(r.text, /Свіжа друга норма/);
    assert.equal(r.stale, undefined);
    clock(14);
    assert.match((await client.getText(LAW, ed)).text, /Свіжа друга норма/);
    assert.equal(count(TEXT(ed)), 2);
  });
}

for (const [name, change] of [
  ['інший обсяг тексту', () => (edition(OPEN).size = 2000)],
  ['інша підстава', () => (edition(OPEN).pidstava = '5999-20')],
  ['перед нею з’явилася ще одна редакція', () => the().card.eds.push({ datred: Number(ymd(100)), pidstava: '5500-20', size: 1015 })],
]) {
  test(`картка показує зміну майбутньої редакції (${name}): завантажити знову один раз, не чекаючи 7 днів`, async () => {
    const client = mk();
    await client.getText(LAW, OPEN);
    change();
    the().texts[OPEN] = body('Стала норма.', 'Оновлена друга норма.');
    await client.getCard(LAW, { fresh: true });
    assert.equal(client.hasText(LAW, OPEN), false);
    for (let k = 0; k < 2; k++) assert.match((await client.getText(LAW, OPEN)).text, /Оновлена друга норма/);
    assert.equal(count(TEXT(OPEN)), 2);
  });
}

test('змінилися лише попередні редакції, а свіжого тексту немає: збережений — із позначкою, а не відмова', async () => {
  const client = mk();
  await client.getText(LAW, OPEN);
  the().card.eds.push({ datred: Number(ymd(100)), pidstava: '5500-20', size: 1015 });
  await client.getCard(LAW, { fresh: true });
  fake.state.fail[TEXT(OPEN)] = [500];
  const r = await client.getText(LAW, OPEN);
  assert.match(r.text, /Друга норма/);
  assert.match(r.stale.reason, /HTTP 500/);
});

test('зміна іншої редакції — пізнішої чи лише умови набрання чинності — зайвого запиту не додає', async () => {
  const client = mk();
  await client.getText(LAW, OPEN);
  edition(OPEN2).size = 5000;
  edition(OPEN2).pidstava = '6000-20';
  edition(NOW).size = 1;
  edition(OPEN).comment = 'через шість місяців після припинення воєнного стану';
  await client.getCard(LAW, { fresh: true });
  await client.getText(LAW, OPEN);
  assert.equal(count(TEXT(OPEN)), 1);
});

// ─── Дата збереження — не за часом файлу ───────────────────────────────────

test('час файлу не важить: давній текст зі свіжим часом файлу завантажується знову, свіжий зі старим часом — ні', async () => {
  const client = mk();
  await client.getText(LAW, OPEN);
  touch(client, OPEN, new Date('2020-01-01'));
  await client.getText(LAW, OPEN);
  assert.equal(count(TEXT(OPEN)), 1);
  clock(8);
  touch(client, OPEN, new Date());
  await client.getText(LAW, OPEN);
  assert.equal(count(TEXT(OPEN)), 2);
});

test('майбутня редакція зі старого кешу (дати збереження не записано): один запит; не вдалося — збережений текст цілий і з позначкою', async () => {
  const client = mk();
  await client.getText(LAW, OPEN);
  forget(client);
  touch(client, OPEN, new Date());
  fake.state.fail[TEXT(OPEN)] = [500];
  const old = await client.getText(LAW, OPEN);
  assert.match(old.text, /Друга норма без дати/);
  assert.equal(old.stale.savedAt, null);
  assert.equal(count(TEXT(OPEN)), 2);
  clock(0, 31);
  const r = await client.getText(LAW, OPEN);
  assert.equal(r.stale, undefined);
  await client.getText(LAW, OPEN);
  assert.equal(count(TEXT(OPEN)), 3);
});

test('зіпсований запис дати або дата «з майбутнього»: як без запису', async () => {
  for (const raw of ['{', '{"savedAt":"коли?"}', JSON.stringify({ savedAt: new Date(Date.now() + 90 * DAY).toISOString() })]) {
    const client = mk();
    await client.getText(LAW, OPEN);
    await client.getText(LAW, NOW);
    const n = texts();
    for (const ed of [OPEN, NOW]) fs.writeFileSync(`${textFile(client, ed)}.meta.json`, raw);
    await client.getText(LAW, NOW);
    assert.equal(texts(), n, raw);
    await client.getText(LAW, OPEN);
    assert.equal(texts(), n + 1, raw);
  }
});

// ─── Завантажити не вдалося ────────────────────────────────────────────────

for (const [name, fail, reason] of [
  ['429', 429, /HTTP 429/],
  ['500', 500, /HTTP 500/],
  ['503', 503, /HTTP 503/],
  ['403', 403, /403/],
  ['немає зв’язку', 'cut', /не відповів/],
  ['404, хоча картка редакцію називає', 404, /HTTP 404/],
]) {
  test(`свіжого тексту не отримано (${name}): збережений із позначкою, без повтору й без запиту щоразу`, async () => {
    const client = mk(undefined, CARD_KEPT);
    await client.getText(LAW, OPEN);
    clock(8);
    fake.state.fail[TEXT(OPEN)] = Array(5).fill(fail);
    for (let k = 0; k < 3; k++) {
      const r = await client.getText(LAW, OPEN);
      assert.match(r.text, /Друга норма без дати/);
      assert.equal(dayOf(r.stale.savedAt), SAVED);
      assert.match(r.stale.reason, reason);
      assert.equal(client.hasText(LAW, OPEN), true, 'запиту до порталу зараз не буде');
    }
    assert.equal(count(TEXT(OPEN)), 2, 'рівно один запит');
    clock(8, 31);
    assert.equal(client.hasText(LAW, OPEN), false);
    await client.getText(LAW, OPEN);
    assert.equal(count(TEXT(OPEN)), 3, 'за пів години — ще один');
  });
}

test('портал не віддає текстів: про інші збережені редакції теж не питаємо; 404 — лише про ту саму редакцію', async () => {
  for (const [fail, asked] of [[500, 0], [404, 1]]) {
    const client = mk();
    for (const ed of [OPEN, OPEN2]) await client.getText(LAW, ed);
    clock(8);
    fake.requests.length = 0;
    fake.state.fail[TEXT(OPEN)] = [fail];
    await client.getText(LAW, OPEN);
    const r = await client.getText(LAW, OPEN2);
    assert.equal(Boolean(r.stale), !asked);
    assert.equal(count(TEXT(OPEN2)), asked);
    clock(0);
  }
});

test('добовий ліміт і квота ключа: збережений текст із позначкою, без запиту', async () => {
  const client = mk(undefined, CARD_KEPT);
  await client.getText(LAW, OPEN);
  clock(8);
  await client.getCard(LAW);
  const n = fake.requests.length;
  client.cfg.dailyRequestLimit = 0; // доба нова, тож лічильник — з нуля
  assert.equal(client.hasText(LAW, OPEN), true);
  assert.match((await client.getText(LAW, OPEN)).stale.reason, /добового ліміту/);
  client.cfg.dailyRequestLimit = 2000;
  client.quotaFor = () => 1;
  client._addKeyUsage('k1');
  assert.match((await runWithKey('k1', () => client.getText(LAW, OPEN))).stale.reason, /добову квоту/);
  assert.equal(fake.requests.length, n);
  client.quotaFor = () => 0;
  assert.equal((await client.getText(LAW, OPEN)).stale, undefined, 'щойно можна — свіжий');
});

test('картка показує, що редакцію змінено, а свіжого тексту немає: старого не віддаємо, а кажемо, чому і коли сервер спробує знову', async () => {
  const client = mk();
  await client.getText(LAW, OPEN);
  await client.getText(LAW, OPEN2);
  edition(OPEN).size = 2000;
  await client.getCard(LAW, { fresh: true });
  fake.state.fail[TEXT(OPEN)] = [500];
  for (let k = 0; k < 2; k++) { // удруге — без запиту: після невдачі пів години не просимо
    await assert.rejects(client.getText(LAW, OPEN), (err) => {
      assert.match(err.message, new RegExp(`збережений ${SAVED}, застарів: за карткою акта її відтоді змінено`));
      assert.match(err.message, /HTTP 500/);
      assert.match(err.message, /не раніше \d\d:\d\d(?: \d\d\.\d\d\.\d{4})? \(за Києвом\)/);
      assert.ok(err.message.includes(LINK(OPEN)));
      return true;
    });
  }
  assert.equal(count(TEXT(OPEN)), 2);
  assert.equal((await client.getText(LAW, OPEN2)).stale, undefined);
});

test('дата редакції настала: картка показує, що її змінено, — старого тексту не віддаємо; не показує — віддаємо з позначкою', async () => {
  for (const own of [true, false]) {
    const s = await old(SOON, { own, days: 6, current: true });
    if (own) await assert.rejects(s.client.getText(LAW), /застарів: за карткою акта її відтоді змінено/);
    else assert.match((await s.client.getText(LAW)).stale.reason, /HTTP 500/);
    await s.close();
  }
});

test('редакцію за карткою змінено, а запитати не можна: після 429 і добового ліміту причину названо, для ліміту — «завтра»', async () => {
  let s = await old(OPEN, { own: true, code: 429 });
  await assert.rejects(s.client.getText(LAW, OPEN), /застарів[^]*HTTP 429[^]*не раніше \d\d:\d\d/);
  assert.match(await s.text('get_act_text', { nreg: LAW, edition: OPEN }), /застарів[^]*Асистентові: не повторюйте цей запит раз за разом/);
  await s.close();
  s = await old(OPEN, { own: true });
  s.client.cfg.dailyRequestLimit = 0;
  await assert.rejects(s.client.getText(LAW, OPEN), /застарів[^]*добового ліміту[^]*завтра/);
  assert.equal(texts(), 0);
  await s.close();
});

// ─── Що бачить людина ──────────────────────────────────────────────────────

/** Сервер MCP, у якого тексти редакцій eds уже збережено; потім минуло days днів. */
async function served(eds, days, { env = {} } = {}) {
  const client = mk(undefined, env);
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const server = createMcpServer({ client, index, links, compat: true });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  await index.ensure();
  await links.ensure();
  for (const ed of eds) await client.getText(LAW, ed);
  clock(days);
  fake.requests.length = 0;
  return {
    client,
    call: (name, args) => mcp.callTool({ name, arguments: args }),
    text: async (name, args) => (await mcp.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n'),
    close: () => mcp.close(),
  };
}
const ALL = [NOW, SOON, FAR, OPEN, OPEN2];
/**
 * Збережений текст редакції ed уже старий, а портал свіжого не віддає (code). own — картка показує, що саме цю редакцію змінено; інакше вона
 * лише могла змінитися. current — редакція тим часом набрала чинності.
 */
async function old(ed, { own, days = 8, current = false, code = 500, eds = [NOW, ed] }) {
  clock(0);
  Object.assign(fake.state, { fail: {}, acts: { [LAW]: act() } });
  const s = await served(eds, days, { env: CARD_KEPT });
  if (current) inForce(ed);
  if (own) edition(ed).size = 3000;
  await s.client.getCard(LAW, { fresh: true });
  fake.requests.length = 0;
  fake.state.fail = { [TEXT(ed)]: Array(9).fill(code) };
  return s;
}
const LINKDATE = (ed) => ed.replace(/^(\d{4})(\d\d)(\d\d)$/, '$3.$2.$1');
const OUTDATED = new RegExp(`збережений ${SAVED}, застарів: за карткою акта її відтоді змінено`);
const MARK = new RegExp(`за збереженим текстом від ${SAVED}`);
const noTexts = () => (fake.state.fail = Object.fromEntries(ALL.map((ed) => [TEXT(ed), Array(20).fill(500)])));
const line = (text, re) => text.split('\n').find((l) => re.test(l)) || '';
const DRAFT = `Внести до Закону України «${TITLE}» такі зміни:\n1) у частині першій статті 1 слово «Стала» замінити словом «Нова»;\n2) у частині першій статті 2 слово «друга» замінити словом «інша».`;

test('get_act_text, майбутня редакція: свіжого тексту немає — у шапці, коли збережено і що могло змінитися', async () => {
  const s = await served(ALL, 8);
  const good = await s.text('get_act_text', { nreg: LAW, edition: FAR });
  assert.doesNotMatch(good, /збережен/);
  noTexts();
  const text = await s.text('get_act_text', { nreg: LAW, edition: OPEN });
  assert.match(text, new RegExp(`збережений ${SAVED}`));
  assert.match(text, /могла змінитися/);
  assert.match(text, /HTTP 500/);
  assert.match(text, /Друга норма без дати/);
  assert.ok(text.includes(LINK(OPEN)));
  assert.match(text, /Статус: Чинний/);
  assert.doesNotMatch(text, /за карткою від|зараз не відповідає/, 'картка свіжа — збою не вигадуємо');
  await s.close();
});

test('get_act_text, поточна редакція збережена ще до набрання чинності, свіжого тексту немає: сказано прямо', async () => {
  const s = await served([SOON], 6);
  inForce(SOON);
  noTexts();
  const text = await s.text('get_act_text', { nreg: LAW, article: '2' });
  assert.match(text, new RegExp(`збережений ${SAVED}`));
  assert.match(text, /могла змінитися/);
  const fetched = JSON.parse((await s.call('fetch', { id: LAW })).content[0].text);
  assert.match(fetched.text, new RegExp(`збережений ${SAVED}`));
  assert.match(fetched.metadata.saved_copy, new RegExp(SAVED));
  assert.doesNotMatch(fetched.metadata.saved_copy, /портал не відповідає/);
  await s.close();
});

test('get_act_text, порівняння з майбутніми редакціями: «не змінюється» за старим текстом — лише із застереженням', async () => {
  const s = await served(ALL, 8);
  noTexts();
  const text = await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 1' });
  const rows = text.split('\n').filter((l) => /не змінюється/.test(l));
  assert.equal(rows.length, 4 - 1, 'SOON за 8 днів — уже не майбутня');
  for (const l of rows) {
    assert.match(l, new RegExp(SAVED), l);
    assert.match(l, /могла змінитися/, l);
  }
  const second = await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 2' });
  assert.match(line(second, /ЗМІНЮЄТЬСЯ/), new RegExp(SAVED));
  await s.close();
});

test('get_act_text, порівняння з майбутніми редакціями: свіжі тексти — без позначок, не більше одного запиту на текст', async () => {
  const s = await served(ALL, 8);
  const text = await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 1' });
  assert.match(text, /не змінюється\./);
  assert.doesNotMatch(text, /збережен|могла змінитися/);
  assert.equal(texts(), 3);
  await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 2' });
  assert.equal(texts(), 3);
  await s.close();
});

test('check_amendments і make_comparison_table: майбутню редакцію порівняно зі старим текстом — сказано, і зміна не «чиста»', async () => {
  const s = await served(ALL, 1);
  // Дати збереження не записано (кеш зі старої версії) — свіжість не підтверджено.
  forget(s.client);
  noTexts();
  for (const tool of ['check_amendments', 'make_comparison_table']) {
    const text = await s.text(tool, { text: DRAFT });
    const row = line(text, /Майбутні редакції, які не перевірено/);
    assert.match(row, /збережен/, tool);
    assert.match(row, /могла змінитися/, tool);
  }
  const text = await s.text('check_amendments', { text: DRAFT });
  assert.match(line(text, /ЗМІНЮЄТЬСЯ/), /збережен/);
  const project = await s.call('check_project', { text: DRAFT });
  const report = project.structuredContent.reportText;
  assert.match(report, /Майбутня редакція[^\n]*збережен/);
  assert.match(line(report, /Майбутня редакція/), /статт\S* 1/, 'і про зміну, якої старий текст не зачіпає');
  assert.equal(project.structuredContent.counts.clean, 0);
  await s.close();
});

test('перевірки на поточній редакції, збереженій до набрання чинності: кожне «є» і «можна застосувати» — з позначкою', async () => {
  const s = await served([SOON], 6);
  inForce(SOON);
  noTexts();
  const mark = new RegExp(`за збереженим текстом від ${SAVED}`);
  const amendments = await s.text('check_amendments', { text: DRAFT });
  assert.match(line(amendments, /можна застосувати/), mark);
  assert.match(amendments, /Свіжого тексту[^\n]*не вдалося/);
  assert.match(amendments, /могли змінитися/);
  assert.ok(amendments.includes(LINK(SOON)));
  assert.doesNotMatch(amendments, /зараз не відповідає|на день, коли її отримано/);
  const refs = await s.text('check_references', { text: `Відповідно до частини першої статті 1 Закону України «${TITLE}» «Стала норма.»` });
  assert.match(line(refs, /\| 1 \|/), mark);
  assert.doesNotMatch(refs, /✔ (?:Статті|Цитати)/);
  const effects = await s.text('check_amendment_effects', { text: `Внести до Закону України «${TITLE}» такі зміни:\n1) статтю 2 виключити.` });
  assert.match(effects, /могли змінитися/);
  assert.match(effects, new RegExp(SAVED));
  const table = await s.text('make_comparison_table', { text: DRAFT });
  assert.match(table, /могли змінитися/);
  const draft = await s.text('draft_amendments', { nreg: LAW, changes: [{ element: 'частина перша статті 1', text: '1. Нова норма.' }] });
  assert.match(draft, /могла змінитися/);
  assert.match(draft, mark);
  const project = await s.text('check_project', { text: DRAFT });
  assert.match(project, /могли змінитися/);
  assert.match(project, mark);
  assert.equal(count(TEXT(SOON)), 1, 'на всі перевірки — один запит');
  await s.close();
});

test('портал не відповідає зовсім: до позначки про копію картки додано дату збереженого тексту', async () => {
  the().card.eds = the().card.eds.filter((e) => String(e.datred) !== SOON); // інакше за 8 днів вона вже чинна, і копія картки застаріла
  const s = await served(ALL.filter((ed) => ed !== SOON), 8);
  // Картку звірено з переліком документів; тексти — лише з кешу, без запитів.
  fake.state.down = 500;
  const text = await s.text('get_act_text', { nreg: LAW, edition: OPEN });
  assert.match(text, /Портал Ради зараз не відповідає/);
  assert.match(text, /могла змінитися/);
  assert.equal(texts(), 0);
  const compared = await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 1' });
  for (const l of compared.split('\n').filter((x) => /не змінюється/.test(x))) assert.match(l, /могла змінитися/, l);
  await s.close();
});

// ─── Копія картки, одночасні звернення, кеш давнішої версії, 403, старий текст у висновках ───

test('картка — зі збереженої копії і вже показує зміну редакції: тексту, збереженого раніше за неї, не показуємо, хоч йому й менше 7 днів', async () => {
  const s = await served([OPEN, OPEN2], 0);
  edition(OPEN).size = 2000;
  await s.client.getCard(LAW, { fresh: true });
  clock(4);
  fake.state.down = 500;
  const text = await s.text('get_act_text', { nreg: LAW, edition: OPEN });
  assert.match(text, /Портал Ради зараз не відповідає/);
  assert.match(text, OUTDATED);
  assert.doesNotMatch(text, /норма без дати/);
  assert.doesNotMatch(await s.text('get_act_text', { nreg: LAW, edition: OPEN2 }), new RegExp(`збережений ${SAVED}`), 'цієї редакції зміна не стосується');
  assert.equal(texts(), 0);
  await s.close();
});

test('одночасні звернення до того самого старого тексту: один запит на всіх', async () => {
  const client = mk(undefined, CARD_KEPT);
  await client.getText(LAW, OPEN);
  clock(8);
  the().texts[OPEN] = body('Стала норма.', 'Свіжа друга норма.');
  for (const r of await Promise.all([1, 2, 3].map(() => client.getText(LAW, OPEN)))) assert.match(r.text, /Свіжа друга норма/);
  assert.equal(count(TEXT(OPEN)), 2);
  clock(16);
  fake.state.fail[TEXT(OPEN)] = Array(3).fill(500);
  for (const r of await Promise.all([1, 2, 3].map(() => client.getText(LAW, OPEN)))) assert.match(r.stale.reason, /HTTP 500/);
  assert.equal(count(TEXT(OPEN)), 3);
});

/** Годинник на полудень дня day (РРРРММДД), хоч би коли запущено тести. */
const at = (day) => clock((RealDate.UTC(day.slice(0, 4), day.slice(4, 6) - 1, day.slice(6), 10) - RealDate.now()) / DAY);
/** Кеш давнішої версії (без дат збереження) з текстами редакцій eds, збереженими дня day; остання з eds — чинна. */
async function oldCache(eds, day) {
  Object.assign(the().card, { eds: eds.map((ed, k) => ({ datred: Number(ed), pidstava: `${6000 + k}-20`, size: 1000 + k })), poddat: Number(eds.at(-1)), pidstava: `${6000 + eds.length - 1}-20` });
  the().texts = Object.fromEntries(eds.map((ed) => [ed, body('Стала норма.', `Норма, збережена ${ed}.`)]));
  at(day);
  const dir = cacheDir();
  const client = mk(dir, CARD_KEPT);
  for (const ed of eds) await client.getText(LAW, ed);
  forget(client);
  fake.requests.length = 0;
  return dir;
}

test('дати збереження не записано: редакцію від 24.11.2026 чи пізнішу оновлюємо один раз, коли до неї звернулися; давніші — жодного запиту', async () => {
  const eds = ['20200101', '20261123', '20261124', '20261201'];
  const dir = await oldCache(eds, '20261125');
  at('20270215');
  const client = mk(dir, CARD_KEPT);
  for (const ed of eds) the().texts[ed] = body('Стала норма.', 'Остаточна норма.');
  assert.deepEqual(eds.map((ed) => client.hasText(LAW, ed)), [true, true, false, false]);
  assert.equal(texts(), 0);
  for (let k = 0; k < 2; k++) {
    for (const ed of eds) {
      const r = await client.getText(LAW, ed);
      assert.equal(r.stale, undefined);
      assert.match(r.text, ed < '20261124' ? new RegExp(`збережена ${ed}`) : /Остаточна норма/, ed);
    }
  }
  at('20280601');
  for (const ed of eds) await mk(dir, CARD_KEPT).getText(LAW, ed);
  assert.deepEqual(eds.map((ed) => count(TEXT(ed))), [0, 0, 1, 1], 'рівно один запит, далі без строку');
});

test('редакція від 01.01.2027, збережена давнішою версією ще до цієї дати: один раз оновлюємо, хоч би й нову версію вперше запустили пізніше', async () => {
  const JAN = '20270101';
  for (const start of ['20261230', JAN, '20270102', '20290301']) {
    clock(0);
    const dir = await oldCache([NOW, JAN], '20261220');
    the().texts[JAN] = body('Стала норма.', 'Остаточна січнева норма.');
    at(start);
    for (let k = 0; k < 2; k++) assert.match((await mk(dir, CARD_KEPT).getText(LAW, JAN)).text, /Остаточна січнева норма/, start);
    assert.deepEqual([count(TEXT(JAN)), count(TEXT(NOW))], [1, 0], start);
  }
});

test('дати збереження не записано, а портал відмовив: збережений текст із позначкою, пів години — без повторів', async () => {
  const dir = await oldCache([NOW, '20261201'], '20261125');
  at('20270215');
  const client = mk(dir, CARD_KEPT);
  the().texts['20261201'] = body('Стала норма.', 'Остаточна норма.');
  fake.state.fail[TEXT('20261201')] = [500];
  for (let k = 0; k < 3; k++) {
    const r = await client.getText(LAW);
    assert.match(r.text, /збережена 20261201/);
    assert.equal(r.stale.savedAt, null);
    assert.match(r.stale.reason, /HTTP 500/);
  }
  assert.equal(count(TEXT('20261201')), 1);
  const passed = Date.now() - RealDate.now();
  clock(passed / DAY, 31);
  for (let k = 0; k < 2; k++) assert.equal((await client.getText(LAW)).stale, undefined);
  assert.equal(count(TEXT('20261201')), 2, 'за пів години — ще один, далі без строку');
});

test('людина бачить: текст збережено раніше, дати не записано, редакція могла змінитися', async () => {
  const s = await served([NOW, SOON], 6);
  forget(s.client);
  inForce(SOON);
  noTexts();
  const text = await s.text('get_act_text', { nreg: LAW, edition: SOON });
  assert.match(text, /збережений раніше \(дати не записано\); відтоді ця редакція могла змінитися/);
  assert.ok(text.includes(LINK(SOON)));
  const refs = await s.text('check_references', { text: `Відповідно до частини першої статті 1 Закону України «${TITLE}».` });
  assert.match(line(refs, /\| 1 \|/), /є — за збереженим раніше текстом \(дати не записано\)/);
  assert.doesNotMatch(await s.text('get_act_text', { nreg: LAW, edition: NOW }), /не записано|могла змінитися/);
  assert.equal(texts(), 1);
  await s.close();
});

test('редакцію збережено вже чинною: дату записано, жодного нового запиту', async () => {
  const client = mk();
  clock(6);
  inForce(SOON);
  await client.getText(LAW, SOON);
  clock(400);
  assert.equal((await client.getText(LAW, SOON)).stale, undefined);
  assert.equal(count(TEXT(SOON)), 1);
});

test('відмова в доступі (403) на старий текст: решти актів у цьому виклику в порталу не просимо', async () => {
  for (const [tool, text] of [
    ['check_references', `Відповідно до статті 1 Закону України «${TITLE}» та статті 1 Закону України «Про стандартизацію».`],
    ['check_amendments', `${DRAFT}\nВнести до Закону України «Про стандартизацію» такі зміни:\n1) статтю 2 виключити.`],
    ['check_project', `${DRAFT}\nВнести до Закону України «Про стандартизацію» такі зміни:\n1) статтю 2 виключити.`],
  ]) {
    const s = await served([SOON], 6, { env: CARD_KEPT });
    inForce(SOON);
    await s.client.getCard(LAW, { fresh: true });
    fake.requests.length = 0;
    fake.state.fail[TEXT(SOON)] = [403];
    const answer = await s.text(tool, { text });
    assert.match(answer, /за збереженим текстом/, tool);
    assert.match(answer, /403/, tool);
    assert.deepEqual(fake.requests.map((r) => r.path).filter((p) => p.startsWith('/laws/')), [TEXT(SOON)], tool);
    await s.close();
    clock(0);
    the().card.poddat = Number(NOW);
  }
});

/** Нова редакція замінила ту, яку збережено ще майбутньою; свіжого тексту попередньої портал не віддає. */
async function replaced({ both = false, next = 'Зовсім інша друга норма.' } = {}) {
  const NEXT = ymd(6);
  the().card.eds.push({ datred: Number(NEXT), pidstava: '5100-20', size: 1012 });
  the().texts[NEXT] = body('Стала норма.', next);
  const s = await served(both ? [SOON, NEXT] : [SOON], 7);
  Object.assign(the().card, { poddat: Number(NEXT), pidstava: '5100-20' });
  for (const ed of both ? [SOON, NEXT] : [SOON]) fake.state.fail[TEXT(ed)] = Array(5).fill(500);
  return s;
}

test('цитата з попередньої редакції за старим текстом: «такий текст був» — лише з позначкою, у check_references і check_project', async () => {
  const s = await replaced();
  const text = `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «Друга норма з найближчої редакції.».`;
  const row = line(await s.text('check_references', { text }), /такий текст був/);
  assert.match(row, new RegExp(`за збереженим текстом від ${SAVED}`));
  assert.match(row, /могла змінитися/);
  assert.match(row, /HTTP 500/);
  const project = line(await s.text('check_project', { text }), /такий текст був/);
  assert.match(project, new RegExp(`за збереженим текстом від ${SAVED}`));
  assert.match(project, /могла змінитися/);
  assert.doesNotMatch(project, /сервер має до цього застереження/);
  await s.close();
});

test('цитати немає ні в чинній, ні в старому тексті попередньої редакції: сказано, що попередню звірено за старим текстом', async () => {
  const s = await replaced();
  const text = `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «Норма, якої ніколи й ніде не було записано.».`;
  assert.match(line(await s.text('check_references', { text }), /такого тексту немає/), new RegExp(`збереженим текстом від ${SAVED}[^|]*могла змінитися`));
  assert.match(line(await s.text('check_project', { text }), /такого тексту немає/), new RegExp(`збереженим текстом від ${SAVED}[^|]*могла змінитися`));
  await s.close();
});

test('старий лише текст, а картка свіжа: сервер не каже, що новіших редакцій не бачив, і не називає це збереженою копією', async () => {
  const s = await served([SOON], 6);
  inForce(SOON);
  noTexts();
  const refs = `Відповідно до частини першої статті 1 Закону України «${TITLE}» «Стала норма.»`;
  for (const [tool, args] of [
    ['check_references', { text: refs }],
    ['check_amendments', { text: DRAFT }],
    ['check_amendment_effects', { text: `Внести до Закону України «${TITLE}» такі зміни:\n1) статтю 2 виключити.` }],
    ['make_comparison_table', { text: DRAFT }],
    ['check_project', { text: `${DRAFT}\n${refs}` }],
  ]) {
    const text = await s.text(tool, args);
    assert.match(text, /збереженим раніше текстом/, `${tool}: у підсумку сказано, що текст старий`);
    assert.doesNotMatch(text, /новіших редакцій|збереженою копією|збереженими копіями|збереженої копії/, tool);
  }
  await s.close();
});

test('порівняння з майбутньою редакцією за старим текстом: рядок сам собі не суперечить і має посилання', async () => {
  const s = await served(ALL, 8);
  noTexts();
  const text = await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 1' });
  for (const [ed, l] of [[FAR, line(text, /^• .*5001-20/)], [OPEN, line(text, /^• .*5002-20/)]]) {
    assert.match(l, new RegExp(`за збереженим текстом від ${SAVED}: не змінюється; свіжого тексту[^:]*могла змінитися`), l);
    assert.ok(l.includes(LINK(ed)), l);
  }
  await s.close();
});

const LINKED = {
  docs: `${DOC_TXT}\r\n77\t${LAW}\t${TITLE}\t5\t1\t1:20200101:777-IX\t\t0\t${NOW}`,
  csv: `${LINKS_CSV}\n77,1,p,6`, // 777-20 відсилає до 1315-18
  norm: 'Застосовується стаття 2 Закону України «Про стандартизацію».',
  text: 'Внести до Закону України «Про стандартизацію» такі зміни:\n1) статтю 2 виключити.',
};

test('наслідки змін: посилання знайдено в старому тексті пов’язаного акта — позначка біля нього; перенесено й у check_project', async () => {
  Object.assign(fake.state, { docTxt: LINKED.docs, linksCsv: LINKED.csv });
  the().texts[SOON] = body(LINKED.norm, 'Друга.');
  const s = await served([SOON], 6);
  inForce(SOON);
  noTexts();
  const effects = await s.text('check_amendment_effects', { text: LINKED.text });
  assert.match(line(effects, new RegExp(`• ${LAW} — `)), new RegExp(`за збереженим текстом від ${SAVED}`));
  assert.doesNotMatch(effects, /новіших редакцій сервер не бачив/);
  const project = await s.text('check_project', { text: LINKED.text });
  assert.match(project, new RegExp(`за збереженим текстом від ${SAVED}`));
  assert.doesNotMatch(project, /новіших редакцій сервер не бачив/);
  await s.close();
});

test('наслідки змін: старий текст самого змінюваного акта — позначка в його шапці', async () => {
  const s = await served([SOON], 6);
  inForce(SOON);
  noTexts();
  const effects = await s.text('check_amendment_effects', { text: `Внести до Закону України «${TITLE}» такі зміни:\n1) статтю 2 виключити.` });
  assert.match(line(effects, /^Змінюваний акт:/), new RegExp(`за збереженим текстом від ${SAVED}`));
  await s.close();
});

test('check_project, майбутня редакція за старим текстом: елемент, якого сервер не порівняв, — «не вдалося порівняти», а не «така сама»', async () => {
  const s = await served(ALL, 8);
  noTexts();
  // У старому тексті статті 2 розбір не виділить: рядок є, а заголовок злито з попереднім словом.
  const file = textFile(s.client, OPEN);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Стаття 1. Перша стаття', 'Стаття 1. Перша стаття\r\n1. Стала норма.\r\nСтаття 1. Перша стаття'));
  const report = (await s.call('check_project', { text: DRAFT })).structuredContent.reportText;
  assert.match(line(report, /Майбутня редакція «з дня припинення/), /не вдалося порівняти — [^;]*статт\S* 1/);
  await s.close();
});

test('позначки «копія картки» і «старий текст» разом: названо обидві', async () => {
  the().card.eds = the().card.eds.filter((e) => String(e.datred) !== SOON);
  Object.assign(the().card, { poddat: Number(OPEN), pidstava: '5002-20' });
  fake.state.docTxt = `${DOC_TXT}\r\n77\t${LAW}\t${TITLE}\t5\t1\t1:20200101:777-IX\t\t0\t${OPEN}`;
  const s = await served([OPEN], 8);
  fake.state.down = 500;
  const text = await s.text('check_project', { text: DRAFT });
  assert.match(text, new RegExp(`за збереженою копією від ${SAVED} і за збереженим текстом від ${SAVED}`));
  await s.close();
});

test('спільний запит уперся в квоту чужого ключа: той, чия квота ціла, отримує свіжий текст', async () => {
  const client = mk(undefined, CARD_KEPT);
  await client.getText(LAW, OPEN);
  clock(8);
  the().texts[OPEN] = body('Стала норма.', 'Свіжа друга норма.');
  client._addKeyUsage('k1');
  let checks = 0;
  client.quotaFor = (key) => (key === 'k1' && checks++ ? 1 : 0); // квота k1 скінчилася, поки його запит чекав у черзі
  const [first, second, third] = await Promise.all(['k1', 'k2', 'k3'].map((k) => runWithKey(k, () => client.getText(LAW, OPEN))));
  assert.match(first.stale.reason, /добову квоту/);
  for (const r of [second, third]) assert.match(r.text, /Свіжа друга норма/);
  assert.equal(count(TEXT(OPEN)), 2, 'один запит — від першого, чия квота ціла');
});

test('403 на старий текст майбутньої редакції: решти актів і редакцій у цьому виклику не просимо і «(час)» причиною не називаємо', async () => {
  const text = `${DRAFT}\nВнести до Закону України «Про стандартизацію» такі зміни:\n1) статтю 2 виключити.`;
  for (const tool of ['check_amendments', 'check_amendment_effects']) {
    const s = await served([NOW, SOON], 0, { env: CARD_KEPT });
    forget(s.client);
    fake.state.fail[TEXT(SOON)] = [403];
    const answer = await s.text(tool, { text });
    assert.match(answer, /403/, tool);
    assert.doesNotMatch(answer, /\(час\)|ще раз/, tool);
    assert.deepEqual(fake.requests.map((r) => r.path).filter((p) => p.startsWith('/laws/')), [TEXT(SOON)], tool);
    await s.close();
  }
});

test('403 на одну майбутню редакцію: решти редакцій того самого акта в цьому виклику не просимо, причину названо', async () => {
  const one = `Внести до Закону України «${TITLE}» такі зміни:\n1) статтю 2 виключити.`;
  for (const saved of [[NOW, SOON], [NOW]]) { // текст першої майбутньої редакції — старий у кеші або його немає зовсім
    for (const [tool, args] of [
      ['get_act_text', { nreg: LAW, element: 'частина перша статті 1' }],
      ['draft_amendments', { nreg: LAW, changes: [{ element: 'частина перша статті 1', text: '1. Нова норма.' }] }],
      ['check_amendments', { text: one }],
      ['check_amendment_effects', { text: one }],
    ]) {
      const s = await served(saved, 0, { env: CARD_KEPT });
      forget(s.client);
      fake.state.fail = { [TEXT(SOON)]: [403] };
      const answer = await s.text(tool, args);
      const at = `${tool}, ${saved.length}`;
      assert.deepEqual(fake.requests.map((r) => r.path).filter((p) => p.startsWith('/laws/')), [TEXT(SOON)], at);
      // Наслідки змін майбутніх редакцій не показують, а переглянуто все: казати, що перегляд зупинено, нема чого.
      if (tool === 'check_amendment_effects') assert.doesNotMatch(answer, /Перегляд зупинено/, at);
      else assert.match(answer, /403/, at);
      assert.doesNotMatch(answer, /\(час\)|ще раз/, at);
      await s.close();
    }
  }
});

test('403 на майбутню редакцію, якої в кеші немає: іншу, збережену раніше, показуємо зі збереженого з позначкою, а не відмовляємо', async () => {
  for (const [tool, args] of [
    ['get_act_text', { nreg: LAW, element: 'частина перша статті 2' }],
    ['draft_amendments', { nreg: LAW, changes: [{ element: 'частина перша статті 2', text: '1. Нова норма.' }] }],
    ['check_amendments', { text: `Внести до Закону України «${TITLE}» такі зміни:\n1) статтю 2 виключити.` }],
  ]) {
    const s = await served([NOW, FAR], 0, { env: CARD_KEPT });
    forget(s.client);
    fake.state.fail = { [TEXT(SOON)]: [403] };
    const answer = await s.text(tool, args);
    const far = answer.split('\n').find((l) => l.includes(`${FAR.slice(6)}.${FAR.slice(4, 6)}.${FAR.slice(0, 4)}`) && /збережен/.test(l));
    assert.ok(far, `${tool}: ${answer}`);
    assert.doesNotMatch(far, /не вдалося перевірити/, tool);
    assert.deepEqual(fake.requests.map((r) => r.path).filter((p) => p.startsWith('/laws/')), [TEXT(SOON)], tool);
    await s.close();
  }
});

test('портал відмовив (403) на попередній акт: акт зі старим збереженим текстом перевіряємо за ним із позначкою, без нового запиту', async () => {
  const STD = 'Закону України «Про стандартизацію»';
  for (const failed of ['/laws/show/1315-18/ed20250828.txt', '/laws/card/1315-18.json']) {
    for (const [tool, text] of [
      ['check_references', `Відповідно до частини другої статті 23 ${STD} і статті 2 Закону України «${TITLE}».`],
      ['check_amendments', `Внести до ${STD} такі зміни:\n1) частину другу статті 23 виключити.\n${DRAFT}`],
    ]) {
      clock(0);
      Object.assign(fake.state, { fail: {}, acts: { [LAW]: act() } });
      const s = await served([SOON], 6, { env: CARD_KEPT });
      inForce(SOON);
      await s.client.getCard(LAW, { fresh: true });
      fake.requests.length = 0;
      fake.state.fail = { [failed]: [403] };
      const answer = await s.text(tool, { text });
      const at = `${tool}, ${failed}: ${fake.requests.map((r) => r.path).join(' ')}\n${answer}`;
      assert.match(answer, new RegExp(`за збереженим текстом від ${SAVED}`), at);
      assert.equal(count(TEXT(SOON)), 0, at);
      assert.equal(fake.requests.at(-1).path, failed, at);
      await s.close();
    }
  }
});

test('наслідки змін: портал відмовив (403) на змінюваний чи пов’язаний акт — наступний, зі старим збереженим текстом, переглядаємо за ним із позначкою', async () => {
  const other = 'Внести до Закону України «Про доступ до публічної інформації» такі зміни:\n1) статтю 1 виключити.\n';
  for (const [name, text] of [['змінюваний', other + LINKED.text], ['пов’язаний', LINKED.text]]) {
    clock(0);
    // У переліку документів 777-20 — давніший за 2939-17: з пов'язаних актів його переглядають після нього.
    Object.assign(fake.state, { fail: {}, acts: { [LAW]: act() }, docTxt: LINKED.docs.replace('1:20200101:777-IX', '1:20000101:777-IX'), linksCsv: LINKED.csv });
    the().texts[SOON] = body(LINKED.norm, 'Друга.');
    const s = await served([SOON], 6, { env: CARD_KEPT });
    await s.client.getText('1315-18', '20250828');
    inForce(SOON);
    await s.client.getCard(LAW, { fresh: true });
    fake.requests.length = 0;
    fake.state.fail = { '/laws/card/2939-17.json': [403] };
    const effects = await s.text('check_amendment_effects', { text });
    assert.match(line(effects, new RegExp(`• ${LAW} — `)), new RegExp(`за збереженим текстом від ${SAVED}`), `${name}: ${effects}`);
    assert.equal(count('/laws/card/2939-17.json'), 1, name);
    assert.equal(count(TEXT(SOON)), 0, name);
    await s.close();
  }
});

// ─── За карткою редакцію вже змінено, а свіжого тексту немає: за старим текстом висновків не робимо ───

test('get_act_text: змінену за карткою редакцію не показуємо; ту, що лише могла змінитися, — з позначкою', async () => {
  for (const own of [true, false]) {
    const s = await old(FAR, { own });
    const whole = await s.call('get_act_text', { nreg: LAW, edition: FAR });
    const text = whole.content.map((c) => c.text).join('\n');
    const compared = await s.text('get_act_text', { nreg: LAW, element: 'частина перша статті 1' });
    const row = line(compared, /^• .*5001-20/);
    if (own) {
      assert.equal(whole.isError, true);
      assert.match(text, OUTDATED);
      assert.match(text, /HTTP 500/);
      assert.ok(text.includes(LINK(FAR)));
      assert.ok(text.startsWith(`Текст редакції від ${LINKDATE(FAR)}, збережений`), text);
      assert.doesNotMatch(text, /далекої редакції|повторіть запит|ще раз/);
      assert.match(row, /не вдалося перевірити/);
      assert.match(row, OUTDATED);
      assert.ok(row.includes(LINK(FAR)));
      assert.doesNotMatch(row, /не змінюється|ЗМІНЮЄТЬСЯ/);
    } else {
      assert.match(text, /Друга норма з далекої редакції/);
      assert.match(text, /могла змінитися/);
      assert.match(row, new RegExp(`${MARK.source}: не змінюється`));
    }
    assert.match(line(compared, /^• .*5002-20/), /не змінюється\./, 'інших редакцій це не стосується');
    assert.equal(count(TEXT(FAR)), 1);
    await s.close();
  }
});

test('check_references: статтю й цитату поточної редакції, зміненої за карткою, — «не перевірено», а не «є» чи «НЕМАЄ»', async () => {
  const text = [
    `Частиною першою статті 1 Закону України «${TITLE}» встановлено: «Стала норма.».`,
    `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «Норма, якої ніколи й ніде не було записано.».`,
    `Відповідно до статті 9 Закону України «${TITLE}».`,
  ].join('\n');
  for (const own of [true, false]) {
    const s = await old(SOON, { own, days: 6, current: true });
    const refs = await s.text('check_references', { text });
    if (own) {
      assert.match(refs, OUTDATED);
      assert.doesNotMatch(refs, /за збереженим|НЕМАЄ|такого тексту немає|дослівно|✔ (?:Статті|Цитати)/);
      const project = await s.text('check_project', { text });
      assert.match(project, OUTDATED);
      assert.doesNotMatch(project, /за збереженим|НЕМАЄ|такого тексту немає/);
    } else {
      for (const re of [/\| 1 \| частиною першою статті 1/i, /\| дослівно/, /такого тексту немає/, /НЕМАЄ/]) assert.match(line(refs, re), MARK, String(re));
    }
    await s.close();
  }
});

test('цитата, якої в чинній редакції немає, а попередню за карткою змінено: «не перевірено», а не «такий текст був» і не «немає»', async () => {
  for (const quote of ['Друга норма з найближчої редакції.', 'Норма, якої ніколи й ніде не було записано.']) {
    const s = await replaced();
    edition(SOON).size = 3000;
    await s.client.getCard(LAW, { fresh: true });
    const text = `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «${quote}».`;
    const refs = await s.text('check_references', { text });
    const row = line(refs, OUTDATED);
    assert.match(row, /не перевірено/, refs);
    assert.doesNotMatch(refs, /такий текст був|немає в цьому елементі|ще раз/);
    const project = await s.text('check_project', { text });
    assert.match(project, OUTDATED);
    assert.doesNotMatch(project, /такий текст був|повторіть перевірку/);
    await s.close();
    clock(0);
    Object.assign(fake.state, { fail: {}, acts: { [LAW]: act() } });
  }
});

test('цитати немає в чинній редакції за старим текстом, а попередню за карткою змінено: позначка «за збереженим текстом» лишається', async () => {
  const s = await replaced({ both: true });
  edition(SOON).size = 3000;
  await s.client.getCard(LAW, { fresh: true });
  const text = `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «Норма, якої ніколи й ніде не було записано.».`;
  for (const tool of ['check_references', 'check_project']) {
    const row = line(await s.text(tool, { text }), OUTDATED);
    assert.match(row, new RegExp(`такого тексту немає — ${MARK.source}`), tool);
  }
  await s.close();
});

test('дві цитати, а попередню редакцію за карткою змінено і портал відмовив (403): обидві — «не перевірено» з тією ж причиною', async () => {
  const s = await replaced();
  edition(SOON).size = 3000;
  await s.client.getCard(LAW, { fresh: true });
  fake.state.fail[TEXT(SOON)] = Array(5).fill(403);
  fake.requests.length = 0;
  const quote = (q) => `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «${q}».`;
  const refs = await s.text('check_references', { text: [quote('Норма, якої ніколи й ніде не було записано.'), quote('Друга норма з найближчої редакції.')].join('\n') });
  for (const n of [1, 2]) assert.match(line(refs, new RegExp(`^• рядок ${n} — .*не перевірено — у чинній`)), OUTDATED);
  assert.doesNotMatch(refs, /немає в цьому елементі|ще раз/);
  assert.equal(count(TEXT(SOON)), 1);
  await s.close();
});

test('непевна лічба абзаців і довга причина, чому немає попередньої редакції: check_project показує і застереження, і посилання повністю', async () => {
  const s = await replaced({ next: 'Перший рядок:\r\n{Абзац другий частини першої статті 2 виключено на підставі Закону № 5100-IX від 01.12.2026}\r\nзвіт містить детальні відомості про стан обліку зразків;\r\nінші відомості за рік.' });
  edition(SOON).size = 3000;
  await s.client.getCard(LAW, { fresh: true });
  const text = `Абзацом другим частини першої статті 2 Закону України «${TITLE}» встановлено: «звіт містить вичерпні відомості про стан обліку зразків».`;
  const row = line(await s.text('check_project', { text }), OUTDATED);
  assert.match(row, /лічба абзаців тут непевна/);
  assert.ok(row.includes(LINK(SOON)), row);
  await s.close();
});

test('перед цитатою названо кілька актів, а попередню редакцію останнього за карткою змінено: порада звірити з іншими лишається, причина й позначка — теж', async () => {
  const s = await replaced({ both: true });
  edition(SOON).size = 3000;
  await s.client.getCard(LAW, { fresh: true });
  const text = `Відповідно до Закону України від 01.01.2019 № 1-IX та Закону України «${TITLE}» встановлено: «Норма, якої ніколи й ніде не було записано.».`;
  for (const tool of ['check_references', 'check_project']) {
    const row = line(await s.text(tool, { text }), /у реченні названо кілька актів/);
    for (const re of [OUTDATED, /HTTP 500/, MARK]) assert.match(row, re, tool);
    assert.ok(row.includes(LINK(SOON)), tool);
  }
  await s.close();
});

test('цитата відрізняється від чинного тексту, а попередню редакцію за карткою змінено: check_project називає причину', async () => {
  const s = await replaced();
  edition(SOON).size = 3000;
  await s.client.getCard(LAW, { fresh: true });
  const text = `Частиною першою статті 2 Закону України «${TITLE}» встановлено: «Зовсім інша третя норма.».`;
  const project = await s.text('check_project', { text });
  const row = line(project, /Попередню редакцію отримати не вдалося/);
  assert.match(row, OUTDATED);
  assert.match(row, /HTTP 500/);
  await s.close();
});

test('check_amendments, make_comparison_table, draft_amendments і check_project: майбутня редакція, змінена за карткою, — серед неперевірених, з причиною', async () => {
  for (const own of [true, false]) {
    const s = await old(FAR, { own });
    for (const tool of ['check_amendments', 'make_comparison_table']) {
      const text = await s.text(tool, { text: DRAFT });
      const row = line(text, /Майбутні редакції, які не перевірено/);
      if (own) {
        assert.match(row, OUTDATED, tool);
        assert.match(row, /HTTP 500/, tool);
        assert.doesNotMatch(text, MARK, tool);
      } else assert.match(row, MARK, tool);
      assert.doesNotMatch(text, /\(час\)/, tool);
    }
    const draft = await s.text('draft_amendments', { nreg: LAW, changes: [{ element: 'частина перша статті 1', text: '1. Нова норма.' }] });
    assert.match(draft, own ? OUTDATED : MARK);
    const project = await s.call('check_project', { text: DRAFT });
    const row = line(project.structuredContent.reportText, new RegExp(`Майбутня редакція від ${FAR.slice(6)}\\.`));
    if (own) {
      assert.match(row, OUTDATED);
      assert.match(row, /HTTP 500/);
      assert.ok(row.includes(LINK(FAR)));
      assert.doesNotMatch(row, /у збереженому тексті така сама|ще раз|повторіть/);
    } else assert.match(row, /у збереженому тексті така сама/);
    assert.equal(project.structuredContent.counts.clean, 0);
    await s.close();
  }
});

test('поточна редакція, змінена за карткою: check_amendments, make_comparison_table, draft_amendments і check_project нічого за нею не застосовують', async () => {
  for (const own of [true, false]) {
    const s = await old(SOON, { own, days: 6, current: true });
    for (const [tool, args] of [
      ['check_amendments', { text: DRAFT }],
      ['make_comparison_table', { text: DRAFT }],
      ['draft_amendments', { nreg: LAW, changes: [{ element: 'частина перша статті 1', text: '1. Нова норма.' }] }],
      ['check_project', { text: DRAFT }],
    ]) {
      const text = await s.text(tool, args);
      if (own) {
        assert.match(text, /застарів/, tool);
        assert.match(text, /HTTP 500/, tool);
        assert.doesNotMatch(text, /за збереженим|Стала норма|Можна застосувати: [1-9]|повторіть перевірку/, `${tool}: ${text}`);
      } else assert.match(text, MARK, tool);
    }
    if (own) assert.equal(count(TEXT(SOON)), 1, 'на всі перевірки — один запит');
    await s.close();
  }
});

test('check_amendment_effects: пов’язаний чи сам змінюваний акт, редакцію якого за карткою змінено, — серед непереглянутих, з причиною', async () => {
  for (const own of [true, false]) {
    Object.assign(fake.state, { docTxt: LINKED.docs, linksCsv: LINKED.csv });
    const s = await old(SOON, { own, days: 6, current: true });
    const effects = await s.text('check_amendment_effects', { text: LINKED.text });
    if (own) {
      assert.match(line(effects, new RegExp(`• ${LAW} — `)), OUTDATED);
      assert.doesNotMatch(effects, /за збереженим/);
      assert.match(effects, /Не переглянуто:/);
      const project = line(await s.text('check_project', { text: LINKED.text }), OUTDATED);
      for (const re of [/HTTP 500/, /не раніше \d\d:\d\d/]) assert.match(project, re);
      assert.ok(project.includes(LINK(SOON)));
    } else assert.match(effects, /За збереженим раніше текстом/);
    const self = await s.text('check_amendment_effects', { text: `Внести до Закону України «${TITLE}» такі зміни:\n1) статтю 2 виключити.` });
    if (own) {
      assert.match(line(self, new RegExp(`Змінюваний акт ${LAW}`)), OUTDATED);
      assert.doesNotMatch(self, /за збереженим|посилань не знайдено/);
    } else assert.match(self, MARK);
    await s.close();
  }
});

test('403 на редакцію, змінену за карткою: решти в цьому виклику не просимо, і причина в інших редакцій — відмова порталу, а не чужий застарілий текст', async () => {
  for (const [tool, args] of [
    ['get_act_text', { nreg: LAW, element: 'частина перша статті 1' }],
    ['check_amendments', { text: DRAFT }],
    ['check_project', { text: DRAFT }],
    ['draft_amendments', { nreg: LAW, changes: [{ element: 'частина перша статті 1', text: '1. Нова норма.' }] }],
  ]) {
    const s = await old(SOON, { own: true, days: 1, code: 403 });
    const text = await s.text(tool, args);
    assert.match(text, /застарів/, tool);
    assert.match(text, /403/, tool);
    assert.doesNotMatch(text, /за кілька хвилин/, tool);
    assert.equal(text.split(LINK(SOON)).length <= 3, true, `${tool}: посилання на цю редакцію — лише в її рядку`);
    for (const l of text.split('\n').filter((x) => /^• .*500[123]-20/.test(x))) assert.doesNotMatch(l, /застарів/, l);
    assert.deepEqual(fake.requests.map((r) => r.path).filter((p) => p.startsWith('/laws/')), [TEXT(SOON)], tool);
    await s.close();
  }
});

// ─── Разом із непрочитаною частиною посилання (#252) і написами в порівняльній таблиці (#253) ───

test('старий текст, непрочитана частина посилання і «Без змін» у таблиці: застереження — в одному звіті, жодне не губить іншого', async () => {
  const text = [
    'Кабінет Міністрів України постановляє:',
    `1. Внести до Закону України «${TITLE}» (Відомості Верховної Ради України, 2020 р., № 5, ст. 31) (далі – Закон) такі зміни:`,
    '1) у частині першій статті 1 слово «Стала» замінити словом «Нова».',
    '2. Рішення ухвалюють відповідно до п. 2а ст. 1 Закону.',
  ].join('\n');
  const table = [
    'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
    `Закон України «${TITLE}»`,
    '(Відомості Верховної Ради України, 2020 р., № 5, ст. 31)',
    '1. Стала норма.\tБез змін',
    'Норма відсутня\tДоповнено',
  ].join('\n');
  const UNREAD = /частину посилання не прочитано: «п\. 2а», перевірте самі/;
  const SAME = /у рядку 4 таблиці написано «Без змін».*«1\. Стала норма\.»/iu;
  for (const own of [false, true]) {
    const s = await old(SOON, { own, days: 6, current: true });
    const refs = await s.text('check_references', { text });
    const issue = line(refs, /^• рядок 4 — .*п\. 2а/);
    const row = line(refs, /^\| 2 \| ст\. 1 Закону/);
    const changes = await s.text('check_amendments', { text, table });
    const project = await s.text('check_project', { text, table });
    const unread = line(project, /Посилання, які сервер не перевірив/);
    const tableRow = line(project, /^- \*\*Порівняльна таблиця/);
    assert.match(issue, UNREAD);
    assert.match(unread, UNREAD);
    if (own) {
      // Свіжого тексту немає, а старого не показуємо: ні «є» для статті, ні висновку за таблицею — причина замість них.
      assert.match(issue, OUTDATED);
      assert.match(row, /статті 1: не вдалося перевірити; частину посилання не прочитано/);
      assert.match(line(project, /^- \*\*Не перевірено\*\*: .*порівняльна таблиця/), OUTDATED);
      assert.match(line(changes.slice(changes.indexOf('Порівняльна таблиця')), /^ {2}не вдалося перевірити: /), OUTDATED);
      for (const out of [refs, changes, project]) assert.doesNotMatch(out, /за збереженим|Без змін|статті 1: є|можна застосувати —/, out);
    } else {
      assert.match(issue, MARK);
      assert.match(row, new RegExp(`статті 1: є — ${MARK.source}; частину посилання не прочитано`));
      assert.match(unread, MARK);
      assert.match(changes, SAME);
      assert.match(line(changes, /Абзаців звірено: 1; збігаються: 1; розбіжностей: 0/), MARK);
      assert.match(tableRow, SAME);
      assert.match(tableRow, MARK);
    }
    await s.close();
  }
});
