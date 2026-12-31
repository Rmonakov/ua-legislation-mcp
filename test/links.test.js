// get_act_links: розбір links.csv і vidnosh, таблиця зв'язків із кешем і умовним запитом, відповідь інструмента.
// Справжні зразки — test/fixtures (links.sample.csv, vidnosh.txt); зв'язки імітації порталу — тестові (test/fake-rada.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { RadaClient } from '../src/rada-client.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore, groupRelations, parseLinks, parseVidnosh, relationsOf } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { startFakeRada, LINKS_CSV } from './fake-rada.js';
import { startClock, stopClock } from './clock.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const VIDNOSH = parseVidnosh(fixture('vidnosh.txt'));

let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-links-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function mk(extra = {}) {
  const cfg = loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'c-')), ...extra });
  return { cfg, client: new RadaClient(cfg) };
}

async function connect({ client, cfg }) {
  const index = new IndexStore(client, cfg);
  const links = new LinksStore(client, cfg);
  const server = createMcpServer({ client, index, links });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(b);
  const call = async (args) => {
    const r = await mcp.callTool({ name: 'get_act_links', arguments: args });
    return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
  };
  return { call, links, close: () => mcp.close() };
}

test('vidnosh: пряма і зворотна назва; подвійні пробіли джерела зведено до одного', () => {
  assert.equal(VIDNOSH.size, 31);
  assert.deepEqual(VIDNOSH.get(2), { direct: 'Спричинив прийняття', reverse: 'Прийнятий на виконання' });
  assert.equal(VIDNOSH.get(30).reverse, 'Впливає на набрання/втрату чинності');
});

test('links.csv: справжній зразок — 199 зв\'язків, дзеркальні p і z дають один зв\'язок', () => {
  const t = parseLinks(Buffer.from(fixture('links.sample.csv'), 'latin1'));
  assert.equal(t.count, 199);
  assert.equal(t.skipped, 0);
  // 558913 «вводить в дію» 558924: рядок 558913,558924,p,3 і дзеркальний 558924,558913,z,3.
  assert.deepEqual(relationsOf(t, 558913).relations.filter((r) => r.vid === 3), [{ other: 558924, vid: 3, dir: 'direct' }]);
  assert.deepEqual(relationsOf(t, 558924).relations.filter((r) => r.vid === 3), [{ other: 558913, vid: 3, dir: 'reverse' }]);
  // Зворотний запис z: 558877 «прийнятий на виконання» 523111 (76-2023-п); з погляду 523111 — «спричинив прийняття».
  assert.deepEqual(relationsOf(t, 523111).relations, [{ other: 558877, vid: 2, dir: 'direct' }]);
  // Конституцію (12934) у зразку згадують дев'ять документів — «має відсилання з».
  const g = groupRelations(relationsOf(t, 12934).relations, VIDNOSH);
  assert.deepEqual(g.map((x) => [x.label, x.items.length]), [['Має відсилання з', 9]]);
});

test('links.csv: CRLF, рядки без заголовка й зіпсовані рядки', () => {
  const t = parseLinks('from,to,typ,vid\r\n5,6,p,1\r\nсміття\r\n7,8,z,2\r\n');
  assert.equal(t.count, 2);
  assert.equal(t.skipped, 1);
  assert.deepEqual(relationsOf(t, 6).relations, [{ other: 5, vid: 1, dir: 'reverse' }]);
  assert.equal(parseLinks('5,6,p,1\n').count, 1);
});

test('групи: порядок «зміни — виконання — чинність — посилання» і фільтр relation', () => {
  const rel = [
    { other: 10, vid: 6, dir: 'reverse' },
    { other: 11, vid: 1, dir: 'reverse' },
    { other: 12, vid: 22, dir: 'direct' },
    { other: 13, vid: 2, dir: 'direct' },
    { other: 14, vid: 1, dir: 'direct' },
  ];
  assert.deepEqual(groupRelations(rel, VIDNOSH).map((g) => g.label), ['Змінюється документом', 'Змінює документ', 'Спричинив прийняття', 'Визнає нечинним', 'Має відсилання з']);
  assert.deepEqual(groupRelations(rel, VIDNOSH, 'amended_by').map((g) => [g.label, g.items]), [['Змінюється документом', [11]]]);
  assert.deepEqual(groupRelations(rel, VIDNOSH, 'repeals').map((g) => g.items), [[12]]);
  // «Чим скасовано» охоплює й рішення КСУ (14 — визнано неконституційним) і визнання недійсним (19).
  const ksu = [{ other: 20, vid: 14, dir: 'reverse' }, { other: 21, vid: 19, dir: 'reverse' }, { other: 22, vid: 7, dir: 'reverse' }];
  assert.deepEqual(groupRelations(ksu, VIDNOSH, 'repealed_by').map((g) => g.label), ['Визнано неконституційними', 'Визнається недійсним']);
  assert.equal(groupRelations(rel, null)[0].label, 'вид відношення 1 (зворотний)');
});

test('таблиця зв\'язків: завантаження один раз, далі — умовний запит і 304 без перечитування', async () => {
  const { cfg, client } = mk();
  const store = new LinksStore(client, cfg);
  assert.equal(await store.ensure(), 'ready');
  assert.equal(store.table.count, 8);
  assert.equal(store.dataDate().toISOString(), '2026-07-27T07:57:35.000Z');
  const linkReqs = () => fake.requests.filter((r) => r.path.endsWith('/links.csv') && r.at >= started);
  const started = fake.requests.find((r) => r.path.endsWith('/links.csv'))?.at ?? 0;
  const before = linkReqs().length;
  assert.equal(await store.ensure(), 'ready');
  assert.equal(linkReqs().length, before, 'свіжа копія — без запитів');

  // Нова копія сервера з тією самою текою кешу читає файл з диска без запиту.
  const again = new LinksStore(client, cfg);
  assert.equal(await again.ensure(), 'ready');
  assert.equal(linkReqs().length, before);

  // Копія застаріла — умовний запит; портал відповідає 304, таблиця та сама.
  const old = new Date(Date.now() - 2 * 86_400_000);
  fs.utimesSync(again.file, old, old);
  again._loadedAt = old.getTime();
  const table = again.table;
  await again.ensure();
  await again._building;
  const last = linkReqs().at(-1);
  assert.ok(last.inm || last.ims, 'умовний запит');
  assert.equal(again.table, table, 'на 304 не перечитуємо');
  assert.ok(Date.now() - fs.statSync(again.file).mtimeMs < 60_000, 'кеш знову свіжий');
});

test('get_act_links: групи з назвами vidnosh, реквізити, посилання, чесні позначки', async () => {
  const s = await connect(mk());
  try {
    const r = await s.call({ nreg: 'https://zakon.rada.gov.ua/laws/show/1315-18' });
    assert.equal(r.isError, false);
    const t = r.text;
    assert.match(t, /^Про стандартизацію\nnreg: 1315-18 \| Статус: Чинний \| Редакція від 28\.08\.2025\nОфіційний текст: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828/);
    assert.match(t, /Джерело зв'язків: офіційний набір links\.csv порталу відкритих даних ВРУ \(оновлено 2026-07-27\)/);
    // Порядок груп і назви з погляду 1315-18; кількість звірено з полем links картки
    // (510864#1:6|2:8|6:8|22:1#1:13|6:2124#): де картка більша — перелік позначено неповним.
    const groups = [...t.split('\n---\n')[1].matchAll(/^(\S[^—\n]*) — (.*)$/gm)].map((m) => [m[1], m[2]]);
    const less = (n, card) => `${n} (у картці акта — ${card}; решти документів у відкритому наборі links.csv немає):`;
    assert.deepEqual(groups, [
      ['Змінюється документом', less(1, 13)],
      ['Змінює документ', 'у картці акта 6; у відкритому наборі links.csv цих документів немає.'],
      ['Спричинив прийняття', less(1, 8)],
      ['Визнає нечинним', '1:'],
      ['Має відсилання з', less(2, 2124)],
      ['Відсилає до', less(1, 8)],
    ]);
    assert.match(t, /^Де в картці більше, ніж у переліку, перелік неповний: .+ Не подавайте такий перелік як повний; решту людина знайде на сторінці акта: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18$/m);
    assert.match(t, /Змінюється документом — 1 [^\n]*\n {2}• 4888-20 — Про публічні закупівлі\n {4}Закон \| від 27\.05\.2026 № 4888-IX \| чинний \| https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/4888-20\/ed20260527/);
    assert.match(t, /Спричинив прийняття — 1 [^\n]*\n {2}• 1178-2022-п — Про затвердження Порядку тестування/);
    // Дзеркальний рядок 7,1,z,22 не дублює 1,7,p,22.
    assert.match(t, /Визнає нечинним — 1:\n {2}• 999-18 —/);
    assert.match(t, /документ із внутрішнім номером 999999 — немає в локальному переліку документів/);
    assert.match(t, /Не враховано рядків з невідомим типом запису: 1\./);

    const one = await s.call({ nreg: '1315-18', relation: 'amended_by' });
    assert.deepEqual([...one.text.matchAll(/^(\S[^—\n]*) — \d/gm)].map((m) => m[1]), ['Змінюється документом']);

    // Вид, якого в links.csv немає, а картка його рахує, — показуємо, а не кажемо «немає».
    const amends = await s.call({ nreg: '1315-18', relation: 'amends' });
    assert.match(amends.text, /Змінює документ — у картці акта 6; у відкритому наборі links\.csv цих документів немає\./);

    const cut = await s.call({ nreg: '1315-18', relation: 'referenced_by', limit: 1 });
    assert.match(cut.text, /Має відсилання з — 2 [^\n]*\n {2}• .+\n.+\n {2}… ще 1 \(усі: relation=referenced_by, limit=2\)/);

    // У картці Конституції (імітація) поля links немає — звіряти нічим, і відповідь про це попереджає.
    const none = await s.call({ nreg: '254к/96-вр', relation: 'amended_by' });
    assert.match(none.text, /Увага: у картці акта немає лічильників зв'язків — кількість не звірено, перелік може бути неповним\./);
    assert.match(none.text, /У наборі links\.csv зв'язків виду «чим змінювався» для цього документа немає\./);
    const constRefs = await s.call({ nreg: '254к/96-вр' });
    assert.match(constRefs.text, /кількість не звірено/);
    assert.match(constRefs.text, /Має відсилання з — 1:\n {2}• 1315-18/);
  } finally {
    await s.close();
  }
});

test('get_act_links: портал не віддав links.csv — відмова, а не порожній перелік', async () => {
  stopClock('2026-12-28T12:00:00+02:00'); // наступна спроба — за пів години: перед північчю це вже «завтра о …»
  const saved = fake.state.linksCsv;
  const { cfg } = mk();
  const client = new RadaClient(cfg);
  client.downloadLinks = async () => {
    throw new Error('Портал повернув помилку HTTP 500.');
  };
  const s = await connect({ client, cfg });
  try {
    const r = await s.call({ nreg: '1315-18' });
    assert.equal(r.isError, true);
    assert.match(r.text, /Не вдалося отримати офіційний набір зв'язків links\.csv \(Портал повернув помилку HTTP 500\. Сервер знову проситиме цей перелік не раніше 12:30 \(за Києвом\)\)\. Зв'язків не показано/);
    assert.match(r.text, /не робіть висновків про зміни акта без них/);
  } finally {
    startClock();
    await s.close();
    fake.state.linksCsv = saved;
  }
});

test('імітація порталу віддає тестові зв\'язки у справжньому форматі', () => {
  assert.equal(LINKS_CSV.split('\n')[0], 'from,to,typ,vid');
});
