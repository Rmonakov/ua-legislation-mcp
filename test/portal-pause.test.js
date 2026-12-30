// Відмова порталу 429 (задача 248): пауза за Retry-After, спільна для процесів, чесне повідомлення, журнал запитів, рядок у service_status.
// Без мережі: імітація порталу (test/fake-rada.js); час переводимо підміною Date.now.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { RadaClient, RadaError } from '../src/rada-client.js';
import { PORTAL_LOG_FILE, PortalLog, cleanHeader, parseRetryAfter } from '../src/portal-pause.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { futureCheck } from '../src/check-amendments.js';
import { startFakeRada } from './fake-rada.js';

const CARD = '/laws/card/1315-18.json';
const CARD2 = '/laws/card/2939-17.json';
const TEXT = '/laws/show/1315-18/ed20250828.txt';
const OLD_TEXT = '/laws/show/1315-18/ed20200419.txt';
const TEXT2 = '/laws/show/2939-17/ed20250808.txt';
const LINK = 'https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828';
const PROMISE = /за (?:одну |дві |кілька )?хвилин|хвилину-дві|приблизно через|забагато запитів|рідше/u;
const realNow = Date.now;
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-pause-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fake.state.fail = {};
  fake.state.down = 0;
  fake.requests.length = 0;
});
afterEach(() => {
  Date.now = realNow;
});

/** 28.12.2026 за Києвом (UTC+2). */
const kyiv = (hm, day = 28) => Date.parse(`2026-12-${day}T${hm.padEnd(8, ':00')}+02:00`);
const setTime = (t) => (Date.now = () => t);
const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
const mk = (extra = {}) => new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: newDir(), ...extra }));
const paths = () => fake.requests.map((r) => r.path);
const count = (p) => paths().filter((x) => x === p).length;
const refuse = (retryAfter, extra = {}) => ({ status: 429, headers: { ...(retryAfter !== undefined && { 'Retry-After': retryAfter }), ...extra } });
const limited = (e) => e instanceof RadaError && e.kind === 'rate_limited' && e.status === 429;
const logOf = (dir) => fs.readFileSync(path.join(dir, PORTAL_LOG_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const allText = (r) => r.content.map((c) => c.text).join('\n');

async function connect(client) {
  const server = createMcpServer({ client, index: new IndexStore(client, client.cfg), links: new LinksStore(client, client.cfg) });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  return { client, call: (name, args = {}) => mcp.callTool({ name, arguments: args }), tools: () => mcp.listTools(), close: () => mcp.close() };
}

/** Клієнт, у якого картка 1315-18 щойно отримана, а на текст портал відповів 429. */
async function refusedText(retryAfter, extra = {}) {
  const client = mk(extra);
  await client.getCard('1315-18');
  fake.state.fail = { [TEXT]: [refuse(retryAfter)] };
  await assert.rejects(client.getText('1315-18'), limited);
  fake.requests.length = 0;
  return client;
}

// ─── Retry-After ───────────────────────────────────────────────────────────

test('Retry-After: секунди й дата HTTP — час очікування; решта — «портал не сказав»', () => {
  const now = Date.parse('2026-12-28T10:00:00Z');
  const ms = (v) => parseRetryAfter(v, now);
  assert.equal(ms('120'), 120_000);
  assert.equal(ms(' 0 '), 0);
  assert.equal(ms('Mon, 28 Dec 2026 10:30:00 GMT'), 1_800_000);
  assert.equal(ms('Monday, 28-Dec-26 10:30:00 GMT'), 1_800_000, 'давній запис дати (RFC 850)');
  assert.equal(ms('Mon Dec 28 10:30:00 2026'), 1_800_000, 'давній запис дати (asctime) — теж за Гринвічем');
  assert.equal(ms('Mon, 28 Dec 2026 09:00:00 GMT'), 0, 'названий час уже минув');
  assert.equal(ms('99999999999999999999'), 86_400_000, 'довше за добу — доба');
  assert.equal(ms('Fri, 01 Jan 2100 00:00:00 GMT'), 86_400_000);
  for (const bad of [undefined, null, '', 'soon', 'foo 5', '-5', '1.5', '10 minutes', '2026-12-28', 'Mon, 99 Foo 2026 10:00:00 GMT', ['a']]) assert.equal(ms(bad), null, String(bad));
});

for (const [name, header, until] of [
  ['секунди', '1800', '12:30'],
  ['дата HTTP', 'Mon, 28 Dec 2026 10:30:00 GMT', '12:30'],
  ['довше за добу — доба', '999999', '12:00'],
]) {
  test(`429 на текст, Retry-After: ${name}`, async () => {
    setTime(kyiv('12:00'));
    const client = await refusedText(header);
    const day = until === '12:00' ? 29 : 28;
    await assert.rejects(client.getText('1315-18'), (e) => limited(e) && e.message.includes(`щонайменше до ${until}${day === 29 ? ' 29.12.2026' : ''} (за Києвом)`));
    const end = kyiv(until, day);
    setTime(end - 1);
    await assert.rejects(client.getText('1315-18'), limited);
    assert.equal(count(TEXT), 0, 'поки пауза триває, запиту тексту немає');
    setTime(end);
    assert.match((await client.getText('1315-18')).text, /стандартизаці/i);
    assert.equal(count(TEXT), 1);
  });
}

for (const [name, header] of [['немає', undefined], ['нечитаний', 'незабаром'.replace(/./gu, 'x')]]) {
  test(`429 на текст, Retry-After ${name}: пауза 60 с, «портал не сказав, скільки чекати»`, async () => {
    setTime(kyiv('12:00'));
    const client = await refusedText(header);
    setTime(kyiv('12:00:59'));
    await assert.rejects(client.getText('1315-18'), (e) => limited(e) && /Портал не сказав, скільки чекати; це може тривати й понад пів години\./.test(e.message));
    assert.deepEqual(paths(), []);
    setTime(kyiv('12:01'));
    await client.getText('1315-18');
    assert.equal(count(TEXT), 1);
  });
}

test('429 на текст, названо менше за хвилину: чекаємо хвилину, але порталові її не приписуємо', async () => {
  for (const header of ['5', '0', 'Mon, 28 Dec 2026 09:00:00 GMT']) {
    setTime(kyiv('12:00'));
    const client = await refusedText(header);
    setTime(kyiv('12:00:59'));
    await assert.rejects(client.getText('1315-18'), (e) => limited(e) && e.message === 'Портал Ради тимчасово не віддає текстів актів (HTTP 429). Портал просить зачекати менше хвилини; сервер знову проситиме не раніше 12:01 (за Києвом).');
    assert.deepEqual(paths(), []);
    setTime(kyiv('12:01'));
    await client.getText('1315-18');
    assert.equal(count(TEXT), 1);
  }
});

// ─── Кого стосується пауза ─────────────────────────────────────────────────

test('відмова на текст: картки й довідники — через 60 с, тексти — коли назвав портал', async () => {
  setTime(kyiv('12:00'));
  const client = await refusedText('1800');
  setTime(kyiv('12:00:59'));
  await assert.rejects(client.getCard('2939-17'), limited);
  await assert.rejects(client.getUpdates(), limited);
  assert.deepEqual(paths(), []);
  setTime(kyiv('12:01'));
  assert.equal((await client.getCard('2939-17')).nreg, '2939-17');
  assert.ok((await client.getUpdates()).length);
  await assert.rejects(client.getText('2939-17'), limited);
  assert.deepEqual(paths(), [CARD2, '/laws/main/r.tsv'], 'тексту сервер не просив');
});

test('відмова на картку чи перелік: названий час діє для всіх запитів', async () => {
  for (const [path_, ask] of [[CARD2, (c) => c.getCard('2939-17')], ['/laws/main/r.tsv', (c) => c.getUpdates()]]) {
    setTime(kyiv('12:00'));
    const client = mk();
    await client.getCard('1315-18');
    fake.state.fail = { [path_]: [refuse('1800')] };
    await assert.rejects(ask(client), limited);
    fake.requests.length = 0;
    setTime(kyiv('12:29'));
    for (const again of [() => ask(client), () => client.getCard('254к/96-вр'), () => client.getText('1315-18')]) {
      await assert.rejects(again(), (e) => limited(e) && /щонайменше до 12:30 \(за Києвом\)/.test(e.message));
    }
    assert.deepEqual(paths(), []);
    setTime(kyiv('12:30'));
    await client.getText('1315-18');
    assert.equal(count(TEXT), 1);
  }
});

test('перенаправлення: відмова на другому кроці — теж про текст, картки не чекають названого часу', async () => {
  setTime(kyiv('12:00'));
  const client = mk();
  await client.getCard('1315-18');
  fake.state.fail = { [TEXT]: [{ status: 302, headers: { Location: '/laws/file/1315-18' } }], '/laws/file/1315-18': [refuse('1800')] };
  await assert.rejects(client.getText('1315-18'), limited);
  setTime(kyiv('12:01'));
  assert.equal((await client.getCard('2939-17')).nreg, '2939-17');
  await assert.rejects(client.getText('1315-18'), limited);
});

test('збережений текст віддається й під час паузи, без запитів', async () => {
  setTime(kyiv('12:00'));
  const client = mk();
  await client.getText('1315-18');
  fake.state.fail = { [OLD_TEXT]: [refuse('1800')] };
  await assert.rejects(client.getText('1315-18', '20200419'), limited);
  fake.requests.length = 0;
  for (const t of ['12:00:30', '12:20']) {
    setTime(kyiv(t));
    const r = await client.getText('1315-18');
    assert.equal(r.fromCache, true);
    assert.match(r.text, /стандартизаці/i);
  }
  assert.deepEqual(paths(), []);
});

test('повтору після 429 немає — ні одразу, ні коли пауза минула', async () => {
  setTime(kyiv('12:00'));
  const client = mk();
  await client.getCard('1315-18');
  fake.state.fail = { [TEXT]: [refuse('60'), refuse('60')] };
  await assert.rejects(client.getText('1315-18'), (e) => limited(e) && e.retried === false);
  setTime(kyiv('12:05'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(count(TEXT), 1, 'сам сервер нічого не повторює');
});

// ─── Спільна пауза ─────────────────────────────────────────────────────────

test('два клієнти з однією текою кешу дотримують паузи один одного; перезапуск її не скидає', async () => {
  setTime(kyiv('12:00'));
  const dir = newDir();
  const first = mk({ RADA_CACHE_DIR: dir });
  const second = mk({ RADA_CACHE_DIR: dir });
  await first.getCard('1315-18');
  fake.state.fail = { [TEXT]: [refuse('1800')] };
  await assert.rejects(first.getText('1315-18'), limited);
  fake.requests.length = 0;
  await assert.rejects(second.getCard('2939-17'), limited, 'перша хвилина — для всіх запитів');
  setTime(kyiv('12:10'));
  await second.getCard('2939-17');
  const restarted = mk({ RADA_CACHE_DIR: dir });
  for (const c of [second, restarted]) await assert.rejects(c.getText('1315-18'), (e) => limited(e) && /щонайменше до 12:30/.test(e.message));
  assert.deepEqual(paths(), [CARD2]);
});

test('запис часу останнього запиту паузи не стирає — і той, що робить попередня версія програми', async () => {
  setTime(kyiv('12:00'));
  const client = await refusedText('1800');
  setTime(kyiv('12:02'));
  await client.getCard('2939-17'); // звичайний запис у pace.json
  fs.writeFileSync(path.join(client.dir, 'pace.json'), JSON.stringify({ lastStart: Date.now() })); // попередня версія пише його цілком
  await assert.rejects(mk({ RADA_CACHE_DIR: client.dir }).getText('1315-18'), limited);
  assert.equal(count(TEXT), 0);
});

test('інший процес дістав 429, поки цей чекав своєї черги, — запиту немає', async () => {
  const dir = newDir();
  const client = mk({ RADA_CACHE_DIR: dir });
  const other = mk({ RADA_CACHE_DIR: dir });
  await client.getCard('1315-18');
  fake.state.fail = { [OLD_TEXT]: [refuse('1800')] };
  fake.requests.length = 0;
  client._waitTurn = () => assert.rejects(other.getText('1315-18', '20200419'), limited); // відмова — саме під час очікування
  await assert.rejects(client.getText('1315-18'), limited);
  assert.deepEqual(paths(), [OLD_TEXT]);
});

test('годинник перевели назад: пауза рахується від «зараз», а не блокує сервер до давньої дати', async () => {
  setTime(kyiv('12:00'));
  const client = await refusedText('600');
  setTime(Date.parse('2026-01-05T10:00:00Z')); // майже на рік назад
  const late = mk({ RADA_CACHE_DIR: client.dir });
  for (const c of [late, client]) await assert.rejects(c.getText('1315-18'), limited);
  setTime(Date.parse('2026-01-05T10:09:59Z'));
  await assert.rejects(late.getText('1315-18'), limited, 'пауза не коротшає');
  assert.equal(count(TEXT), 0);
  setTime(Date.parse('2026-01-05T10:10:01Z'));
  await late.getText('1315-18');
  await client.getText('1315-18');
  assert.equal(count(TEXT), 1);
});

test('зіпсований файл паузи не блокує й не валить сервера; надто довга пауза в ньому — не довша за добу', async () => {
  const file = (dir) => path.join(dir, 'portal-pause.json');
  const now = Date.now();
  for (const body of ['{', 'null', '[]', '{"all":5}', '{"all":{"at":"x","until":null}}', JSON.stringify({ all: { at: now, until: now - 5 } })]) {
    const dir = newDir();
    fs.writeFileSync(file(dir), body);
    assert.equal((await mk({ RADA_CACHE_DIR: dir }).getCard('1315-18')).nreg, '1315-18', body);
  }
  const dir = newDir();
  setTime(kyiv('12:00'));
  fs.writeFileSync(file(dir), JSON.stringify({ all: { at: kyiv('12:00'), until: kyiv('12:00') + 1e12 } }));
  const client = mk({ RADA_CACHE_DIR: dir });
  await assert.rejects(client.getCard('1315-18'), limited);
  setTime(kyiv('12:01', 29));
  assert.equal((await client.getCard('1315-18')).nreg, '1315-18');
});

test('файл паузи на мить не прочитався (його замінює інший процес): пауза діє, а відмова — зі звичайним текстом', async () => {
  setTime(kyiv('12:00'));
  const dir = newDir();
  const client = mk({ RADA_CACHE_DIR: dir });
  const second = mk({ RADA_CACHE_DIR: dir });
  await client.getCard('1315-18');
  const read = fs.readFileSync;
  const busy = () => {
    fs.readFileSync = (file, ...rest) => {
      if (String(file).endsWith('portal-pause.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return read(file, ...rest);
    };
  };
  try {
    busy();
    fake.state.fail = { [TEXT]: [refuse('1800')] };
    await assert.rejects(client.getText('1315-18'), (e) => limited(e) && /щонайменше до 12:30/.test(e.message));
    fs.readFileSync = read;
    await assert.rejects(second.getText('1315-18'), limited); // прочитав паузу з файлу
    busy();
    setTime(kyiv('12:20'));
    fake.requests.length = 0;
    for (const c of [client, second]) await assert.rejects(c.getText('1315-18'), limited);
    assert.deepEqual(paths(), []);
  } finally {
    fs.readFileSync = read;
  }
});

// ─── Переліки doc.txt і links.csv ──────────────────────────────────────────

const DOCS = '/ogd/zak/laws/data/csv/doc.txt';
const LINKS = '/ogd/zak/laws/data/csv/links.csv';

test('відмова на текст, а переліків ще немає: у першу хвилину їх не просимо, потім — просимо, а не через пів години', async () => {
  setTime(kyiv('12:00'));
  const s = await connect(await refusedText('1800'));
  setTime(kyiv('12:00:30'));
  for (const tool of ['check_project', 'check_references']) {
    assert.match(allText(await s.call(tool, { text: 'Стаття 1 Закону України «Про стандартизацію».' })), /Перелік документів бази недоступний \(.*переліки сервер знову проситиме з 12:01 \(за Києвом\)/);
  }
  assert.match(allText(await s.call('get_act_links', { nreg: '1315-18' })), /links\.csv \(.*сервер знову проситиме з 12:01/);
  assert.deepEqual(paths(), []);
  setTime(kyiv('12:01'));
  const r = await s.call('get_act_links', { nreg: '1315-18' });
  assert.notEqual(r.isError, true, allText(r));
  assert.equal(count(DOCS), 1);
  assert.equal(count(LINKS), 1);
  await s.close();
});

test('портал відмовив у самому переліку документів: пошук і зв’язки не обіцяють «за хвилину» й не кажуть «завантажується»', async () => {
  for (const [header, said] of [[undefined, /Портал не сказав, скільки чекати; це може тривати й понад пів години/], ['300', /Портал просить зачекати щонайменше до 12:05 \(за Києвом\)/]]) {
    setTime(kyiv('12:00'));
    const s = await connect(mk());
    await s.client.downloadLinks(path.join(s.client.dir, 'index', 'links.csv'));
    fake.state.fail = { [DOCS]: [refuse(header)] };
    const seen = async () => {
      const links = await s.call('get_act_links', { nreg: '1315-18' });
      assert.equal(links.isError, true);
      return [allText(links), allText(await s.call('check_references', { text: 'Закон № 1315-VII.' }))];
    };
    const next = /Сервер знову проситиме цей перелік не раніше 12:30 \(за Києвом\)\)\./; // ~50 МБ після відмови — не частіше ніж раз на пів години
    for (const t of await seen()) {
      assert.match(t, said);
      assert.match(t, next);
      assert.doesNotMatch(t, PROMISE);
      assert.doesNotMatch(t, /завантажується/);
    }
    assert.match(allText(await s.call('get_act_links', { nreg: '1315-18' })), /https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18/);
    // Пауза минула, а перелік ще не просимо: години, що минула, вже не називаємо, а коли проситимемо — кажемо.
    setTime(kyiv('12:10'));
    const search = allText(await s.call('search_acts', { query: 'відсутній акт' }));
    assert.match(search, /Нічого не знайдено, але це не означає, що акта немає: повного пошуку зараз немає \(Портал Ради тимчасово не віддає даних \(HTTP 429\)\./);
    for (const t of [search, ...(await seen())]) {
      assert.match(t, next);
      assert.doesNotMatch(t, PROMISE);
      assert.doesNotMatch(t, /завантажується|12:05|12:01/);
    }
    assert.equal(count(DOCS), 1);
    setTime(kyiv('12:30:01'));
    assert.notEqual((await s.call('get_act_links', { nreg: '1315-18' })).isError, true);
    assert.equal(count(DOCS), 2);
    fake.requests.length = 0;
    await s.close();
  }
  // Портал назвав більше за пів години — діє його час, другої години не додаємо.
  setTime(kyiv('12:00'));
  const s = await connect(mk());
  fake.state.fail = { [LINKS]: [refuse('7200')] };
  const t = allText(await s.call('get_act_links', { nreg: '1315-18' }));
  assert.match(t, /links\.csv \(Портал Ради тимчасово не віддає даних \(HTTP 429\)\. Портал просить зачекати щонайменше до 14:00 \(за Києвом\)\)\. Зв'язків не показано/);
  await s.close();
});

test('get_act_links: картки портал не віддав — причина в дужках, без зайвої крапки', async () => {
  setTime(kyiv('12:00'));
  const s = await connect(mk());
  fake.state.fail = { [CARD]: [refuse('1800')] };
  const t = allText(await s.call('get_act_links', { nreg: '1315-18' }));
  assert.ok(t.includes("Увага: кількість зв'язків з карткою акта не звірено (Портал Ради тимчасово не віддає даних (HTTP 429). Портал просить зачекати щонайменше до 12:30 (за Києвом)) — перелік може бути неповним."), t);
  await s.close();
});

// ─── Що бачить людина ──────────────────────────────────────────────────────

test('get_act_text на 429: дослівно — без названого часу і з ним', async () => {
  const texts = {};
  for (const [name, header] of [['unnamed', undefined], ['named', '2100']]) {
    setTime(kyiv('14:00:20'));
    const s = await connect(mk());
    await s.client.getCard('1315-18');
    fake.state.fail = { [TEXT]: [refuse(header)] };
    const r = await s.call('get_act_text', { nreg: '1315-18' });
    assert.equal(r.isError, true);
    texts[name] = allText(r);
    await s.close();
  }
  const rest = [
    'Це не означає, що акта чи редакції немає: портал лише не віддав даних.',
    `Що робити: відкрийте цю редакцію на офіційному сайті самостійно: ${LINK}`,
    "Асистентові: не повторюйте цей запит раз за разом і не чекайте в циклі — дайте людині це посилання і продовжуйте з тим, що є. Не наводьте текст акта з пам'яті чи з інших сайтів: скажіть, що офіційних даних зараз не отримано.",
  ];
  const others = 'Картки актів і переліки сервер знову проситиме з 14:02 (за Києвом).';
  assert.equal(texts.unnamed, [`Портал Ради тимчасово не віддає текстів актів (HTTP 429). Портал не сказав, скільки чекати; це може тривати й понад пів години. Офіційних даних не отримано.`, ...rest].join('\n'));
  assert.equal(texts.named, [`Портал Ради тимчасово не віддає текстів актів (HTTP 429). Портал просить зачекати щонайменше до 14:36 (за Києвом). ${others} Офіційних даних не отримано.`, ...rest].join('\n'));
  for (const t of Object.values(texts)) assert.doesNotMatch(t, PROMISE);
});

test('картка в першу хвилину після відмови на текст: чому сервер її не просить і з котрої години проситиме', async () => {
  setTime(kyiv('14:00:20'));
  const s = await connect(mk());
  await s.client.getCard('1315-18');
  fake.state.fail = { [TEXT]: [refuse('2100')] };
  await assert.rejects(s.client.getText('1315-18'), limited);
  const t = allText(await s.call('get_act_card', { nreg: '2939-17' }));
  assert.ok(t.startsWith('Портал Ради тимчасово не віддає текстів актів (HTTP 429). Портал просить зачекати щонайменше до 14:36 (за Києвом). Картки актів і переліки сервер знову проситиме з 14:02 (за Києвом). Офіційних даних не отримано.\n'), t);
  assert.ok(t.includes('відкрийте акт на офіційному сайті самостійно: https://zakon.rada.gov.ua/laws/show/2939-17\n'), t);
  // Хвилина минула: статус і дату редакції людина бачить, хоч тексти ще закрито.
  setTime(kyiv('14:02'));
  const card = await s.call('get_act_card', { nreg: '2939-17' });
  assert.notEqual(card.isError, true);
  assert.match(allText(card), /Чинний/);
  assert.match(allText(card), /08\.08\.2025/);
  await s.close();
});

test('get_act_text: елемент є, а майбутньої редакції портал не віддав — нагадування асистентові окремим блоком', async () => {
  setTime(kyiv('12:00'));
  const s = await connect(mk());
  await s.client.getText('1315-18');
  fake.state.fail = { '/laws/show/1315-18/ed30000101.txt': [refuse()] };
  const r = await s.call('get_act_text', { nreg: '1315-18', element: 'стаття 1' });
  assert.notEqual(r.isError, true);
  assert.match(r.content[0].text, /не вдалося перевірити \(Портал Ради тимчасово не віддає текстів актів \(HTTP 429\)\. [^\n]*понад пів години\)\. Не робіть висновку/);
  assert.equal(r.content.length, 2);
  assert.match(r.content[1].text, /^Асистентові: .*не повторюйте виклик раз за разом і не чекайте в циклі/);
  assert.doesNotMatch(allText(r), PROMISE);
  // Портал працює — жодного зайвого блока.
  setTime(kyiv('12:05'));
  assert.equal((await s.call('get_act_text', { nreg: '1315-18', element: 'стаття 1' })).content.length, 1);
  await s.close();
});

test('check_act_editions на 429: посилання без поради повторити; такі акти не названо перевіреними', async () => {
  setTime(kyiv('12:00'));
  const s = await connect(mk());
  fake.state.fail = { [CARD2]: [refuse('1800')] };
  const r = await s.call('check_act_editions', { acts: [{ nreg: '1315-18' }, { nreg: '2939-17' }, { nreg: '254к/96-вр' }] });
  const t = allText(r);
  assert.match(t, /^Перевірено актів: 1; змінилось: 0; не вдалося перевірити, бо портал тимчасово не віддає даних: 2\.$/m);
  assert.match(t, /2939-17 — не вдалося перевірити: Портал Ради тимчасово не віддає даних \(HTTP 429\)\. Портал просить зачекати щонайменше до 12:30 \(за Києвом\)\.\n {3}Це не означає, що акта немає: відкрийте акт на офіційному сайті самостійно: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/2939-17$/m);
  assert.match(t, /^Асистентові: .*не чекайте в циклі/m);
  assert.doesNotMatch(t, PROMISE);
  assert.equal(count('/laws/card/254к/96-вр.json'), 0);
  await s.close();
});

const DRAFT = [
  'Відповідно до статті 1 Закону України «Про стандартизацію» від 5 червня 2014 р. № 1315-VII і статті 2 Закону України «Про доступ до публічної інформації» від 13 січня 2011 р. № 2939-VI:',
  '1. У Законі України «Про стандартизацію» від 5 червня 2014 р. № 1315-VII:',
  '1) статтю 1 виключити.',
].join('\n');
const CHECKS = { check_references: { text: DRAFT }, check_amendments: { text: DRAFT }, check_amendment_effects: { text: DRAFT }, check_project: { text: DRAFT }, make_comparison_table: { text: DRAFT } };

for (const [tool, args] of Object.entries(CHECKS)) {
  for (const header of [undefined, '1800']) {
    test(`${tool} на 429 (${header ? 'час названо' : 'часу не названо'}): чесно, без «за кілька хвилин» і без поради викликати ще раз`, async () => {
      const s = await connect(mk());
      await s.call('search_acts', { query: 'стандартизацію' }); // перелік документів — у пам'яті
      setTime(kyiv('12:00'));
      await s.client.getCard('1315-18', { fresh: true });
      fake.state.fail = { [TEXT]: [refuse(header)] };
      const r = await s.call(tool, args);
      const t = allText(r);
      assert.equal(count(TEXT), 1, t);
      assert.match(t, /[Пп]ортал Ради тимчасово не віддає текстів актів \(HTTP 429\)/);
      assert.match(t, header ? /щонайменше до 12:30 \(за Києвом\)/ : /не сказав, скільки чекати[;:] це може тривати й понад пів години/);
      assert.doesNotMatch(t, PROMISE);
      assert.doesNotMatch(t, /[Вв]икличте \w+ ще раз|повторіть виклик|повторіть перевірку|Повторіть перевірку/);
      assert.match(r.content.at(-1).text, /^Асистентові: .*не повторюйте виклик раз за разом і не чекайте в циклі/);
      assert.equal(r.structuredContent.assistantNote, r.content.at(-1).text, 'асистент, що бачить лише дані, теж має це прочитати');
      await s.close();
    });
  }
}

test('пауза лише на тексти: check_references і check_project далі показують статус і редакцію решти актів', async () => {
  for (const tool of ['check_references', 'check_project']) {
    setTime(realNow());
    const s = await connect(mk());
    await s.call('search_acts', { query: 'стандартизацію' });
    setTime(kyiv('12:00'));
    await s.client.getCard('1315-18', { fresh: true });
    fake.state.fail = { [TEXT]: [refuse('1800')] };
    await assert.rejects(s.client.getText('1315-18'), limited);
    setTime(kyiv('12:02'));
    fake.requests.length = 0;
    const r = await s.call(tool, CHECKS[tool]);
    const t = allText(r);
    assert.equal(count(CARD2), 1, `${tool}: картку другого акта отримано`);
    assert.ok(!paths().some((p) => p.startsWith('/laws/show/')), `${tool}: текстів сервер не просив`);
    assert.match(t, /08\.08\.2025/, `${tool}: редакція другого акта`);
    assert.match(t, /щонайменше до 12:30 \(за Києвом\)/);
    assert.doesNotMatch(t, PROMISE);
    await s.close();
  }
});

test('draft_amendments на 429: чесно, без поради викликати ще раз, з нагадуванням асистентові', async () => {
  setTime(kyiv('12:00'));
  const s = await connect(mk());
  await s.client.getCard('1315-18');
  fake.state.fail = { '/laws/show/1315-18/ed30000101.txt': [refuse('1800')] };
  const r = await s.call('draft_amendments', { nreg: '1315-18', changes: [{ element: 'частина перша статті 1', text: '1. Тестове визначення технічного стандарту.' }] });
  const t = allText(r);
  assert.match(t, /Портал Ради тимчасово не віддає текстів актів \(HTTP 429\)\. Портал просить зачекати щонайменше до 12:30/);
  assert.doesNotMatch(t, PROMISE);
  assert.doesNotMatch(t, /[Вв]икличте \w+ ще раз|повторіть виклик/);
  assert.match(r.content.at(-1).text, /^Асистентові: /);
  await s.close();
});

test('майбутня редакція після зупинки на 429: названо відмову, а не «час»', async () => {
  const a = { nreg: '1-1', edition: 20250101, results: [{ eId: 'art_1' }], summary: { editions: [{ date: 20250101 }, { date: 20991231 }] } };
  const of = (overBudget) => futureCheck({ client: { hasText: () => false }, a, doc: null, overBudget }).then((f) => f[0].error);
  assert.equal(await of(() => true), 'не перевірено в цьому виклику (час)');
  assert.equal(await of(() => 'Портал Ради тимчасово не віддає текстів актів (HTTP 429). Портал не сказав, скільки чекати.'), 'портал тимчасово не віддає даних (HTTP 429)');
});

test('описи інструментів: ще раз викликати — лише коли про це просить відповідь', async () => {
  const s = await connect(mk());
  for (const { name, description } of (await s.tools()).tools) assert.doesNotMatch(description, /якщо щось не (?:перевірено|опрацьовано)/, name);
  await s.close();
});

// ─── service_status ────────────────────────────────────────────────────────

test('service_status: відмови за сьогодні й поточна пауза; відмов не було — рядка немає', async () => {
  setTime(kyiv('12:00'));
  const dir = newDir();
  const s = await connect(mk({ RADA_CACHE_DIR: dir }));
  const status = async () => allText(await s.call('service_status'));
  const line = async () => (await status()).split('\n').filter((l) => /Відмови порталу|Зараз пауза/.test(l)).join('\n');
  await s.client.getCard('1315-18');
  await assert.rejects(s.client.getCard('no-such')); // 404 — «такого документа немає», а не відмова
  assert.equal(await line(), '');
  fake.state.fail = { [TEXT]: [refuse()] };
  await assert.rejects(s.client.getText('1315-18'), limited);
  assert.equal(await line(), 'Відмови порталу сьогодні: тексти актів — 1 (HTTP 429); скільки чекати, портал не сказав. Зараз пауза: сервер нічого не проситиме в порталу до 12:01 (за Києвом)');
  setTime(kyiv('12:10'));
  assert.equal(await line(), 'Відмови порталу сьогодні: тексти актів — 1 (HTTP 429); скільки чекати, портал не сказав');
  fake.state.fail = { [CARD2]: [503, 503], [TEXT]: [refuse('1800')] };
  await assert.rejects(s.client.getCard('2939-17'));
  await assert.rejects(s.client.getText('1315-18'), limited);
  assert.equal(await line(), 'Відмови порталу сьогодні: тексти актів — 2 (HTTP 429), картки — 2 (HTTP 503); час очікування портал назвав 1 раз. Зараз пауза: карток і переліків сервер не проситиме до 12:11, текстів — до 12:40 (за Києвом)');
  setTime(kyiv('12:20'));
  assert.match(await line(), /Зараз пауза: текстів актів сервер не проситиме до 12:40 \(за Києвом\)$/);
  // Перезапуск — те саме з файлів; завтра відмов ще не було.
  const again = await connect(mk({ RADA_CACHE_DIR: dir }));
  assert.match(allText(await again.call('service_status')), /Відмови порталу сьогодні: тексти актів — 2 \(HTTP 429\), картки — 2 \(HTTP 503\)/);
  await again.close();
  setTime(kyiv('00:01', 29));
  assert.equal(await line(), '');
  assert.equal((await s.call('service_status')).content.length, 1, 'стан сервера — не відмова: нагадування тут зайве');
  await s.close();
});

test('service_status після відмови на переліки: лише код, без години, що вже минула, і без нагадування', async () => {
  setTime(kyiv('12:00'));
  const s = await connect(mk());
  fake.state.fail = { [DOCS]: [refuse('300')] };
  await s.call('check_references', { text: 'Закон № 1315-VII.' });
  for (const [hm, day] of [['12:01', 28], ['12:01', 29]]) {
    setTime(kyiv(hm, day));
    const r = await s.call('service_status');
    const t = allText(r);
    assert.match(t, /^Локальний перелік документів: ще не завантажено; остання помилка: HTTP 429$/m);
    assert.match(t, /^Набір зв'язків links\.csv: ще не завантажено$/m);
    assert.equal(r.content.length, 1, 'це стан сервера, а не відмова');
  }
  await s.close();
});

// ─── Журнал запитів ────────────────────────────────────────────────────────

test('журнал: рядок на запит — час, що просили, код, обсяг, заголовки; без номерів, адрес і ключів', async () => {
  setTime(kyiv('12:00'));
  const dir = newDir();
  const client = mk({ RADA_CACHE_DIR: dir });
  await client.getText('1315-18');
  await client.getUpdates();
  const gone = '/laws/show/1315-18/ed20200419.txt';
  fake.state.fail = { [gone]: [refuse('1800', { 'RateLimit-Limit': '60', 'X-RateLimit-Remaining': '0', RateLimit: '"d";r=0;t=1800', 'X-Request-Id': 'таємне'.replace(/./gu, 's'), 'X-RateLimit-Client': 'ip 203.0.113.7; 2001:db8::7' })] };
  await assert.rejects(client.getText('1315-18', '20200419'), limited);
  await assert.rejects(client.getText('1315-18', '20200419'), limited); // запиту не було — рядка немає
  const lines = logOf(dir);
  assert.deepEqual(lines.map((l) => [l.what, l.code]), [['card', 200], ['text', 200], ['other', 200], ['text', 429]]);
  assert.ok(lines.every((l) => l.time === new Date(kyiv('12:00')).toISOString() && l.bytes > 0));
  assert.equal(lines[3].retryAfter, '1800');
  assert.deepEqual(Object.keys(lines[3].limits).sort(), ['ratelimit', 'ratelimit-limit', 'x-ratelimit-client', 'x-ratelimit-remaining']);
  assert.equal(lines[3].limits['ratelimit-limit'], '60');
  assert.ok(!('retryAfter' in lines[0]) && !('limits' in lines[0]));
  const raw = fs.readFileSync(path.join(dir, PORTAL_LOG_FILE), 'utf8');
  assert.doesNotMatch(raw, /1315|20200419|laws|http|127\.0\.0\.1|203\.0\.113|2001:db8|sssss|стандартиз/i);
});

test('журнал: портал не відповів — «none»; чужі заголовки — короткий рядок без керівних символів', async () => {
  const dir = newDir();
  const client = mk({ RADA_CACHE_DIR: dir });
  fake.state.fail = { [CARD]: ['cut'] };
  await assert.rejects(client.getCard('1315-18'), (e) => e.kind === 'network');
  assert.deepEqual(logOf(dir).map((l) => [l.what, l.code, l.bytes]), [['card', 'none', 0]]);
  assert.equal(cleanHeader('a\u0000b\nc\u0085d\u2028e'), 'a b c d e');
  assert.equal(cleanHeader('x'.repeat(5000)).length, 100);
  assert.equal(cleanHeader(['1', '2']), '1, 2');
  assert.equal(cleanHeader('Mon, 28 Dec 2026 10:30:00 GMT'), 'Mon, 28 Dec 2026 10:30:00 GMT', 'час — не адреса');
  assert.doesNotMatch(cleanHeader('k=10.0.0.1, fe80::1, 2001:0db8:85a3:0000:0000:8a2e:0370:7334;pk=:MTI3LjAuMC4x:'), /10\.0|fe80|db8|7334|MTI3/);
  const log = new PortalLog(path.join(dir, 'many.jsonl'));
  log.add({ kind: 'text', code: 429, bytes: 1, headers: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`x-ratelimit-${'n'.repeat(300)}${i}`, 'v'])) });
  assert.ok(fs.statSync(path.join(dir, 'many.jsonl')).size < 2000);
});

test('журнал: розмір обмежено — старе прибирається, сьогоднішні відмови лишаються', () => {
  const file = path.join(newDir(), PORTAL_LOG_FILE);
  const log = new PortalLog(file, { maxBytes: 8_000 });
  for (let i = 0; i < 250; i++) {
    log.add({ kind: 'card', code: 200, bytes: i, headers: {} });
    assert.ok(fs.statSync(file).size <= 8_000);
  }
  log.add({ kind: 'text', code: 429, bytes: 1, headers: {} });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).code, 429);
  assert.ok(lines.length > 30 && lines[0].bytes > 0, 'старі рядки прибрано, цілих рядків не розірвано');
  assert.deepEqual(log.today(), { total: 1, named: 0, by: { text: { 429: 1 } } });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [PORTAL_LOG_FILE], 'тимчасових файлів не лишилося');
});

test('журнал недоступний для запису — сервер працює, відмови рахує з пам’яті; запрацював — дописує пропущене', async () => {
  const dir = newDir();
  const notes = [];
  const file = path.join(dir, PORTAL_LOG_FILE);
  fs.mkdirSync(file); // на місці файлу — тека: ні записати, ні прочитати
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir }), { log: (x) => notes.push(x) });
  assert.match((await client.getText('1315-18')).text, /стандартизаці/i);
  fake.state.fail = { [OLD_TEXT]: [refuse()] };
  await assert.rejects(client.getText('1315-18', '20200419'), limited);
  assert.deepEqual(client.portalLog.today(), { total: 1, named: 0, by: { text: { 429: 1 } } });
  assert.equal(notes.filter((x) => /Журнал запитів/.test(x)).length, 1, 'про збій запису — один рядок, а не щоразу');
  fs.rmdirSync(file);
  client.portalLog.add({ kind: 'card', code: 200, bytes: 5, headers: {} });
  assert.deepEqual(logOf(dir).map((l) => l.code), [200, 200, 429, 200]);
  assert.equal(client.portalLog.today().total, 1, 'записане вдруге не рахується');
});

test('теки кешу немає: пауза й далі діє в межах процесу', async () => {
  setTime(kyiv('12:00'));
  const client = await refusedText('1800');
  const dir = client.dir;
  fs.rmSync(path.join(dir, 'portal-pause.json'), { force: true });
  fs.mkdirSync(path.join(dir, 'portal-pause.json')); // записати файл паузи неможливо
  setTime(kyiv('13:00'));
  fake.state.fail = { [TEXT]: [refuse('1800')] };
  await assert.rejects(client.getText('1315-18'), limited);
  fake.requests.length = 0;
  setTime(kyiv('13:29'));
  await assert.rejects(client.getText('1315-18'), limited);
  assert.deepEqual(paths(), []);
  setTime(kyiv('13:30'));
  await client.getText('1315-18');
  assert.equal(count(TEXT), 1);
});

test('зіпсовані рядки журналу не заважають рахувати', () => {
  const file = path.join(newDir(), PORTAL_LOG_FILE);
  const now = new Date().toISOString();
  fs.writeFileSync(file, ['{', 'null', '[]', '{"code":429}', JSON.stringify({ time: now, what: 'x"\n', code: 429 }), JSON.stringify({ time: now, what: 'card', code: '429' }), JSON.stringify({ time: now, what: 'card', code: 429, retryAfter: '5' }), '{"time":'].join('\n'));
  assert.deepEqual(new PortalLog(file).today(), { total: 2, named: 1, by: { other: { 429: 1 }, card: { 429: 1 } } });
});
