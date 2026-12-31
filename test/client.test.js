import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { RadaClient, RadaError } from '../src/rada-client.js';
import { IndexStore } from '../src/index-store.js';
import { startFakeRada, R_TSV, DOC_TXT } from './fake-rada.js';
import { askedToWait } from './clock.js';

let fake;
let tmp;
const mk = (extra = {}) => {
  const cfg = loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'c-')), ...extra });
  return { cfg, client: new RadaClient(cfg) };
};

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('усі запити йдуть з User-Agent OpenData; gzip розпаковується', async () => {
  const { client } = mk();
  const card = await client.getCard('1315-18');
  assert.equal(card.nazva, 'Про стандартизацію');
  assert.ok(fake.requests.every((r) => r.ua === 'OpenData'));
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Пауза гарантується між моментами, коли клієнт зайняв чергу до порталу (час, який він записує
 * в pace.json і одразу після якого надсилає запит). Тому тести міряють саме ці моменти.
 * Час, коли запит дійшов до імітації порталу, на завантажених машинах CI відстає від них
 * на різну величину (траплялося 40–220 мс), і тест на інтервалах між надходженнями був нестабільним.
 * Цей запис (той самий код — у скрипті дочірніх процесів нижче) додає час кожної зайнятої черги в starts.
 */
const recordStarts = (client, starts) => {
  const waitTurn = client._waitTurn.bind(client);
  client._waitTurn = async () => {
    await waitTurn();
    starts.push(client._lastStart);
  };
};
const assertPaced = (starts, reqs, paceMs) => {
  assert.equal(starts.length, reqs.length, 'кожен запит пройшов через спільну чергу');
  const s = [...starts].sort((x, y) => x - y);
  const at = reqs.map((r) => r.at).sort((x, y) => x - y);
  for (let i = 1; i < s.length; i++) assert.ok(s[i] - s[i - 1] >= paceMs, `інтервал ${i}: ${s[i] - s[i - 1]} мс (потрібно ≥ ${paceMs})`);
  // Жоден запит не дійшов до порталу раніше, ніж клієнт зайняв для нього чергу.
  for (let i = 0; i < s.length; i++) assert.ok(at[i] >= s[i], `запит ${i + 1} надійшов на ${s[i] - at[i]} мс раніше за свою чергу`);
};

test('пауза між запитами витримується і запити йдуть по черзі', async () => {
  const { client } = mk({ RADA_PACE_SECONDS: '0.3' });
  const starts = [];
  recordStarts(client, starts);
  const start = fake.requests.length;
  await Promise.all([client.getCard('1315-18', { fresh: true }), client.getCard('254к/96-вр', { fresh: true }), client.getUpdates()]);
  const reqs = fake.requests.slice(start);
  assert.equal(reqs.length, 3);
  assertPaced(starts, reqs, 300);
});

test('пауза спільна для кількох клієнтів з однією текою кешу', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'pace-shared-'));
  const env = { RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0.3', RADA_CACHE_DIR: dir };
  const a = new RadaClient(loadConfig(env));
  const b = new RadaClient(loadConfig(env));
  const starts = [];
  recordStarts(a, starts);
  recordStarts(b, starts);
  const n0 = fake.requests.length;
  // Кожен клієнт сам по собі витримує паузу; разом вони теж не частіше одного запиту на 0,3 с.
  await Promise.all([
    a.getCard('1315-18', { fresh: true }),
    b.getCard('1315-18', { fresh: true }),
    a.getCard('254к/96-вр', { fresh: true }),
    b.getCard('254к/96-вр', { fresh: true }),
  ]);
  const reqs = fake.requests.slice(n0);
  assert.equal(reqs.length, 4);
  assertPaced(starts, reqs, 300);
  assert.ok(!fs.existsSync(path.join(dir, 'pace.lock')), 'замок відпущено');
});

test('пауза рахується від запиту іншого процесу (pace.json); чужий і застарілий замок, годинник «з майбутнього»', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'pace-file-'));
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0.3', RADA_CACHE_DIR: dir }));
  const paceFile = path.join(dir, 'pace.json');
  const lockFile = path.join(dir, 'pace.lock');
  const lastOnDisk = () => JSON.parse(fs.readFileSync(paceFile, 'utf8')).lastStart;

  // Інший процес щойно почав запит — цей клієнт чекає паузу від того часу, хоч сам ще нічого не запитував.
  let n = fake.requests.length;
  const t0 = Date.now();
  fs.writeFileSync(paceFile, JSON.stringify({ lastStart: t0 }));
  await client.getCard('1315-18', { fresh: true });
  const at0 = fake.requests[n].at;
  assert.ok(at0 - t0 >= 280, `чекали ${at0 - t0} мс`);
  assert.ok(lastOnDisk() >= t0 + 300 && lastOnDisk() <= at0, 'свій час записано одразу перед запитом');
  assert.ok(!fs.existsSync(lockFile), 'замок відпущено');

  // Замок тримає інший процес — чекаємо, поки його відпустять (довше, ніж сама пауза).
  n = fake.requests.length;
  const t1 = Date.now();
  fs.writeFileSync(lockFile, '');
  setTimeout(() => fs.rmSync(lockFile, { force: true }), 600); // комп'ютер стояв кілька секунд — замок уже прибрано як застарілий
  await client.getCard('1315-18', { fresh: true });
  assert.ok(fake.requests[n].at - t1 >= 590, `чекали на замок ${fake.requests[n].at - t1} мс`);

  // Замок, що лишився від аварійно завершеного процесу (хвилину тому), прибирається, а не блокує назавжди.
  n = fake.requests.length;
  fs.writeFileSync(lockFile, '');
  const minuteAgo = new Date(Date.now() - 60_000);
  fs.utimesSync(lockFile, minuteAgo, minuteAgo);
  const stale = await askedToWait(() => client.getCard('1315-18', { fresh: true }));
  assert.equal(fake.requests.length - n, 1);
  assert.ok(stale < 3000, `застарілий замок затримав на ${stale} мс`);
  assert.ok(!fs.existsSync(lockFile));

  // Час «з майбутнього» (годинник перевели назад) — чекаємо одну паузу, а не годину.
  await delay(300);
  n = fake.requests.length;
  fs.writeFileSync(paceFile, JSON.stringify({ lastStart: Date.now() + 3_600_000 }));
  const t3 = Date.now();
  const asked = await askedToWait(() => client.getCard('1315-18', { fresh: true }));
  const waited = fake.requests[n].at - t3;
  assert.ok(waited >= 280 && asked < 3000, `чекали ${waited} мс, з них попросили ${asked}`);
  assert.ok(lastOnDisk() <= Date.now());
});

test('пауза спільна і для окремих процесів (два процеси Node з однією текою кешу)', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'pace-procs-'));
  const mod = (p) => JSON.stringify(new URL(p, import.meta.url).href);
  const script = [
    `const { loadConfig } = await import(${mod('../src/config.js')});`,
    `const { RadaClient } = await import(${mod('../src/rada-client.js')});`,
    'const client = new RadaClient(loadConfig(process.env));',
    'const starts = [];',
    'const waitTurn = client._waitTurn.bind(client);',
    'client._waitTurn = async () => { await waitTurn(); starts.push(client._lastStart); };',
    "for (let i = 0; i < 2; i++) await client.getCard('1315-18', { fresh: true });",
    'process.stdout.write(JSON.stringify(starts));',
  ].join('\n');
  const childEnv = { ...process.env, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0.5', RADA_CACHE_DIR: dir };
  const run = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      child.on('error', reject);
      child.on('close', (exitCode) => (exitCode === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(`процес завершився з кодом ${exitCode}: ${stderr}`))));
    });
  const n0 = fake.requests.length;
  const starts = (await Promise.all([run(), run()])).flat();
  const reqs = fake.requests.slice(n0);
  assert.equal(reqs.length, 4);
  assertPaced(starts, reqs, 500);
});

test('картка і текст кешуються; редакція береться з картки', async () => {
  const { client } = mk();
  const n0 = fake.requests.length;
  const t1 = await client.getText('1315-18');
  assert.equal(t1.edition, '20250828');
  assert.equal(t1.fromCache, false);
  assert.ok(!t1.text.startsWith('﻿'));
  const t2 = await client.getText('1315-18');
  assert.equal(t2.fromCache, true);
  assert.equal(fake.requests.length - n0, 2, 'картка + текст, далі все з кешу');
  const old = await client.getText('1315-18', '20200419');
  assert.match(old.text, /обов'язково/);
  const paths = fake.requests.slice(n0).map((r) => r.path);
  assert.ok(paths.includes('/laws/show/1315-18/ed20250828.txt'), 'поточний текст запитується за датою редакції');
});

test('якщо текст за датою недоступний — резерв зі свіжою карткою', async () => {
  const { client } = mk();
  const n0 = fake.requests.length;
  const t = await client.getText('254к/96-вр');
  assert.equal(t.edition, '20200101');
  const paths = fake.requests.slice(n0).map((r) => r.path);
  assert.deepEqual(paths, ['/laws/card/254к/96-вр.json', '/laws/show/254к/96-вр/ed20200101.txt', '/laws/card/254к/96-вр.json', '/laws/show/254к/96-вр.txt']);
  const again = await client.getText('254к/96-вр');
  assert.equal(again.fromCache, true);
});

test('кирилиця і скісна риска в nreg кодуються правильно', async () => {
  const { client } = mk();
  const t = await client.getText('254к/96-вр');
  assert.match(t.text, /КОНСТИТУЦІЯ/);
});

test('зрозумілі помилки: невідомий акт, невідома редакція, 429 і добовий ліміт', async () => {
  const { client } = mk();
  await assert.rejects(client.getCard('no-such'), (e) => e instanceof RadaError && e.kind === 'not_found' && /no-such/.test(e.message));
  await assert.rejects(client.getText('1315-18', '19990101'), (e) => e.kind === 'not_found' && /20250828/.test(e.message));
  await assert.rejects(client.getCard('rate-limit'), (e) => e.kind === 'rate_limited');
  await assert.rejects(client.getCard('1315-18', { fresh: true }), (e) => e.kind === 'rate_limited' && /не сказав, скільки чекати/.test(e.message));

  const lim = mk({ RADA_DAILY_LIMIT: '1' });
  await lim.client.getCard('1315-18');
  await assert.rejects(lim.client.getCard('254к/96-вр'), (e) => e.kind === 'daily_limit');
});

test('добовий лічильник спільний для кількох процесів з однією текою кешу', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'shared-'));
  const env = { RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, RADA_DAILY_LIMIT: '4' };
  const a = new RadaClient(loadConfig(env));
  const b = new RadaClient(loadConfig(env));
  const usageFile = path.join(dir, 'usage.json');
  const onDisk = () => JSON.parse(fs.readFileSync(usageFile, 'utf8'));

  // Клієнти по черзі роблять запити; кожен додає свої до спільного числа, а не затирає чуже.
  let prevBytes = 0;
  for (const [i, c] of [a, b, a, b].entries()) {
    await c.getCard('1315-18', { fresh: true });
    const u = onDisk();
    assert.equal(u.requests, i + 1, `після запиту ${i + 1}`);
    assert.ok(u.bytes > prevBytes, `обсяг росте: ${prevBytes} → ${u.bytes}`);
    prevBytes = u.bytes;
  }
  assert.equal(a.usageInfo().requests, 4);
  assert.equal(b.usageInfo().requests, 4);

  // Ліміт (4) спрацьовує на спільному числі, хоча кожен клієнт сам зробив лише 2 запити.
  const n0 = fake.requests.length;
  await assert.rejects(a.getCard('254к/96-вр', { fresh: true }), (e) => e.kind === 'daily_limit');
  await assert.rejects(b.getCard('254к/96-вр', { fresh: true }), (e) => e.kind === 'daily_limit');
  assert.equal(fake.requests.length, n0, 'після ліміту до порталу не звертаємося');
  assert.equal(onDisk().requests, 4);

  // Обсяг (байти) теж спільний: ліміт 1 МБ, другий процес уже «використав» майже весь.
  const dir2 = fs.mkdtempSync(path.join(tmp, 'shared-mb-'));
  const env2 = { RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir2, RADA_DAILY_MB: '1' };
  const c = new RadaClient(loadConfig(env2));
  await c.getCard('1315-18', { fresh: true });
  const u2 = JSON.parse(fs.readFileSync(path.join(dir2, 'usage.json'), 'utf8'));
  fs.writeFileSync(path.join(dir2, 'usage.json'), JSON.stringify({ ...u2, bytes: 1024 * 1024 }));
  await assert.rejects(c.getCard('1315-18', { fresh: true }), (e) => e.kind === 'daily_limit' && /МБ/.test(e.message));
});

test('чужий запис зі старішим числом не зменшує лічильник; новий день — з нуля', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'stale-'));
  const env = { RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir };
  const usageFile = path.join(dir, 'usage.json');
  const onDisk = () => JSON.parse(fs.readFileSync(usageFile, 'utf8'));
  const client = new RadaClient(loadConfig(env));
  await client.getCard('1315-18', { fresh: true });
  await client.getCard('1315-18', { fresh: true });
  const u = onDisk();
  assert.equal(u.requests, 2);

  // Стара версія сервера в іншому процесі записала своє менше число — беремо більше і додаємо.
  fs.writeFileSync(usageFile, JSON.stringify({ day: u.day, requests: 1, bytes: 1 }));
  await client.getCard('1315-18', { fresh: true });
  assert.equal(onDisk().requests, 3);
  assert.ok(onDisk().bytes > u.bytes);

  // Інший процес уже накрутив більше — новий клієнт і цей бачать його число.
  fs.writeFileSync(usageFile, JSON.stringify({ day: u.day, requests: 50, bytes: u.bytes }));
  assert.equal(client.usageInfo().requests, 50);
  assert.equal(new RadaClient(loadConfig(env)).usageInfo().requests, 50);

  // Учорашній запис у файлі не рахується; пошкоджений файл — теж.
  fs.writeFileSync(usageFile, JSON.stringify({ day: '20000101', requests: 1999, bytes: 1 }));
  const fresh = new RadaClient(loadConfig(env));
  assert.equal(fresh.usageInfo().requests, 0);
  await fresh.getCard('1315-18', { fresh: true });
  assert.equal(onDisk().requests, 1);
  assert.equal(onDisk().day, u.day);
  fs.writeFileSync(usageFile, '{не json');
  assert.equal(new RadaClient(loadConfig(env)).usageInfo().requests, 0);
});

test('недоступний сервер → пояснення про українську IP-адресу', async () => {
  const cfg = loadConfig({ RADA_BASE_URL: 'http://127.0.0.1:9', RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'n-')), RADA_TIMEOUT_SECONDS: '10' });
  const client = new RadaClient(cfg);
  await assert.rejects(client.getCard('1315-18'), (e) => e.kind === 'network' && /українською IP/.test(e.message));
});

test('стрічка оновлень і довідники', async () => {
  const { client } = mk();
  const rows = await client.getUpdates();
  assert.equal(rows.length, 4);
  assert.equal(rows[0].nreg, '1315-18');
  assert.equal(rows[0].edition, '20250828');
  assert.equal(rows[0].card, 'Верховна Рада України; Закон від 05.06.2014 № 1315-VII');
  assert.equal(rows[2].nreg, '1178-2022-п');
  assert.equal(rows[3].nreg, 'v0001500-26');
  const dicts = await client.getDicts();
  assert.equal(dicts.types.get(1), 'Закон');
  assert.equal(dicts.organs.get(2), 'Кабінет Міністрів України');
  assert.equal(dicts.pubs.get(19), 'Офіційний вісник України');
});

test('офіційний пошук за назвою: однозначний збіг і кандидати', async () => {
  const { client } = mk();
  assert.equal((await client.findByName('про стандартизацію')).nreg, '1315-18');
  const r = await client.findByName('публічної');
  assert.equal(r.nreg, null);
  assert.deepEqual(r.candidates.map((c) => c.nreg), ['2939-17', '1178-2022-п']);
  assert.equal(r.candidates[0].title, 'Про доступ до публічної інформації');
});

test('локальний індекс: пошук за назвою, номером, роком і датою; архівні копії приховано', async () => {
  const { cfg, client } = mk();
  const idx = new IndexStore(client, cfg);
  assert.equal(await idx.ensure(), 'ready');
  assert.equal(idx.docs.length, 15);
  const r1 = idx.search('стандартизацію');
  assert.equal(r1[0].nreg, '1315-18');
  assert.ok(r1.some((d) => d.nreg === '999-18'));
  assert.equal(idx.search('стандартизацію', { inForceOnly: true }).length, 1);
  assert.equal(idx.search('№ 1315-VII')[0].nreg, '1315-18');
  assert.equal(idx.search('Закон України від 05.06.2014 № 1315-VII')[0].nreg, '1315-18');
  assert.equal(idx.search('стандартизацію 2014')[0].nreg, '1315-18');
  assert.equal(idx.search('1178-2022-п')[0].nreg, '1178-2022-п');
  const civ = idx.search('цивільний кодекс');
  assert.deepEqual(civ.map((d) => d.nreg), ['435-15']);
  assert.equal(idx.search('цивільний кодекс', { includeArchive: true }).length, 2);
  assert.deepEqual(idx.search('неіснуюча назва'), []);
});

test('недоступна для запису тека кешу → тимчасова тека з попередженням', async () => {
  const notADir = path.join(tmp, 'file-not-dir');
  fs.writeFileSync(notADir, 'x');
  const cfg = loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: path.join(notADir, 'cache') });
  const client = new RadaClient(cfg);
  assert.match(client.cacheWarning, /недоступна для запису/);
  assert.equal(cfg.cacheDir, path.join(os.tmpdir(), 'ua-legislation-mcp'));
  assert.equal((await client.getCard('1315-18', { fresh: true })).nreg, '1315-18');
});

test('індекс працює з пам\'яті, якщо файл не зберігся, і не завантажується вдруге', async () => {
  const { cfg, client } = mk();
  const idx = new IndexStore(client, cfg);
  const blocker = path.join(tmp, 'blocker-file');
  fs.writeFileSync(blocker, 'x');
  idx.file = path.join(blocker, 'index', 'doc.txt'); // запис неможливий
  const before = fake.requests.filter((r) => r.path.endsWith('/doc.txt')).length;
  assert.equal(await idx.ensure(), 'ready');
  assert.equal(idx.search('стандартизацію')[0].nreg, '1315-18');
  assert.equal(await idx.ensure(), 'ready');
  const after = fake.requests.filter((r) => r.path.endsWith('/doc.txt')).length;
  assert.equal(after - before, 1);
});

test('після невдалого завантаження індексу повтор не раніше ніж за 30 хвилин', async () => {
  const { cfg } = mk();
  let calls = 0;
  const stub = { downloadDump: async () => { calls += 1; throw new Error('boom'); } };
  const idx = new IndexStore(stub, cfg);
  assert.equal(await idx.ensure({ waitMs: 1000 }), 'unavailable');
  assert.equal(await idx.ensure({ waitMs: 1000 }), 'unavailable');
  assert.equal(calls, 1);
  assert.match(idx.lastError.message, /boom/);
});

const ago = (ms) => new Date(Date.now() - ms);
function resetFake() {
  fake.state.rTsv = R_TSV;
  fake.state.docTxt = DOC_TXT;
  fake.state.rTsvCharset = 'utf-8';
  fake.state.etag = true;
  fake.state.lastModified = new Date('2026-07-27T07:57:35Z');
}

test('умовні запити: ETag і Last-Modified зберігаються, на 304 береться кеш; User-Agent — OpenData', async () => {
  resetFake();
  const { cfg, client } = mk();
  const dump = path.join(cfg.cacheDir, 'index', 'doc.txt');
  const n0 = fake.requests.length;
  const first = await client.downloadDump(dump);
  assert.equal(first.notModified, false);
  const meta = JSON.parse(fs.readFileSync(`${dump}.meta.json`, 'utf8'));
  assert.match(meta.etag, /^"[0-9a-f]+"$/);
  assert.equal(meta.lastModified, fake.state.lastModified.toUTCString());
  assert.match(meta.contentType, /widows-1251/);
  const second = await client.downloadDump(dump);
  assert.equal(second.notModified, true);
  assert.ok(second.body.equals(first.body), 'на 304 — збережена копія');
  const reqs = fake.requests.slice(n0);
  assert.deepEqual(reqs.map((r) => r.path), ['/ogd/zak/laws/data/csv/doc.txt', '/ogd/zak/laws/data/csv/doc.txt']);
  assert.equal(reqs[0].inm, undefined, 'перший запит — звичайний');
  assert.equal(reqs[1].inm, meta.etag);
  assert.equal(reqs[1].ims, meta.lastModified);
  assert.ok(reqs.every((r) => r.ua === 'OpenData'));

  // Довідник і стрічка оновлень: у межах строку — з кешу, без запитів.
  await client.getDict('typ');
  await client.getUpdates();
  const n1 = fake.requests.length;
  client._memo.clear();
  await client.getDict('typ');
  await client.getUpdates();
  assert.equal(fake.requests.length, n1);
  // Строк минув — умовний запит, 304, дані з кешу.
  cfg.dictTtlMs = 0;
  cfg.updatesTtlMs = 0;
  client._memo.clear();
  assert.equal((await client.getDict('typ')).get(1), 'Закон');
  assert.equal((await client.getUpdates())[0].nreg, '1315-18');
  const cond = fake.requests.slice(n1);
  assert.deepEqual(cond.map((r) => r.path), ['/ogd/zak/laws/data/csv/typ.txt', '/laws/main/r.tsv']);
  assert.ok(cond.every((r) => r.inm && r.ims && r.ua === 'OpenData'));
});

test('після 304 строк кешу подовжується; змінений файл завантажується заново', async () => {
  resetFake();
  const { cfg, client } = mk();
  const file = path.join(cfg.cacheDir, 'updates.tsv');
  await client.getUpdates();
  fs.utimesSync(file, ago(3600_000), ago(3600_000)); // застарів
  const n0 = fake.requests.length;
  await client.getUpdates(); // умовний запит → 304
  await client.getUpdates(); // строк подовжено → з кешу
  assert.equal(fake.requests.length - n0, 1);
  try {
    fake.state.rTsv = R_TSV.replace('Про тестовий курс', 'Про новий тестовий курс');
    fake.state.lastModified = new Date(fake.state.lastModified.getTime() + 60_000);
    fs.utimesSync(file, ago(3600_000), ago(3600_000));
    const rows = await client.getUpdates();
    assert.equal(rows[3].title, 'Про новий тестовий курс');
    const meta = JSON.parse(fs.readFileSync(`${file}.meta.json`, 'utf8'));
    assert.equal(meta.lastModified, fake.state.lastModified.toUTCString());
  } finally {
    resetFake();
  }
});

test('портал без ETag: умовний запит лише з If-Modified-Since', async () => {
  resetFake();
  fake.state.etag = false;
  try {
    const { cfg, client } = mk();
    await client.getDict('organs');
    const meta = JSON.parse(fs.readFileSync(path.join(cfg.cacheDir, 'dicts', 'organs.txt.meta.json'), 'utf8'));
    assert.equal(meta.etag, null);
    cfg.dictTtlMs = 0;
    client._memo.clear();
    const n0 = fake.requests.length;
    assert.equal((await client.getDict('organs')).get(1), 'Верховна Рада України');
    const [r] = fake.requests.slice(n0);
    assert.equal(r.inm, undefined);
    assert.equal(r.ims, fake.state.lastModified.toUTCString());
  } finally {
    resetFake();
  }
});

test('стрічка оновлень: кодування за Content-Type (портал пише «charset=widows-1251»), і з кешу теж', async () => {
  resetFake();
  fake.state.rTsvCharset = 'widows-1251';
  try {
    const { cfg, client } = mk();
    const rows = await client.getUpdates();
    assert.equal(rows[0].title, 'Про стандартизацію');
    assert.equal(rows[0].card, 'Верховна Рада України; Закон від 05.06.2014 № 1315-VII');
    const n0 = fake.requests.length;
    assert.equal((await client.getUpdates())[1].title, 'Про доступ до публічної інформації', 'з кешу — за збереженим Content-Type');
    assert.equal(fake.requests.length, n0);
    // Кеш попередньої версії (без *.meta.json) — запасна евристика.
    fs.unlinkSync(path.join(cfg.cacheDir, 'updates.tsv.meta.json'));
    assert.equal((await client.getUpdates())[0].title, 'Про стандартизацію');
  } finally {
    resetFake();
  }
});

test('індекс: застарілий перелік перевіряється умовним запитом; на 304 не перечитується', async () => {
  resetFake();
  const { cfg, client } = mk();
  const idx = new IndexStore(client, cfg);
  assert.equal(await idx.ensure(), 'ready');
  const docsBefore = idx.docs;
  fs.utimesSync(idx.file, ago(8 * 86_400_000), ago(8 * 86_400_000));
  idx._loadedAt = ago(8 * 86_400_000).getTime();
  const n0 = fake.requests.length;
  assert.equal(await idx.ensure(), 'ready', 'старий індекс доступний, поки йде перевірка');
  if (idx._building) await idx._building;
  const reqs = fake.requests.slice(n0);
  assert.deepEqual(reqs.map((r) => r.path), ['/ogd/zak/laws/data/csv/doc.txt']);
  assert.ok(reqs[0].inm);
  assert.equal(idx.docs, docsBefore, 'той самий індекс у пам\'яті');
  assert.ok(idx._fileAge() < 60_000, 'строк локальної копії подовжено');
  assert.ok(Date.now() - idx._loadedAt < 60_000);
});

test('estimateWaitMs: залишок паузи, черга і власні запити — кожен через паузу', async () => {
  const { client } = mk({ RADA_PACE_SECONDS: '6' });
  assert.equal(client.estimateWaitMs(0), 0);
  // Портал ще не запитували: перший запит — одразу, кожен наступний — через 6 с.
  assert.equal(client.estimateWaitMs(1), 0);
  assert.equal(client.estimateWaitMs(3), 12000);
  // Щойно почався запит: спершу дочекатися кінця паузи.
  client._lastStart = Date.now();
  const w = client.estimateWaitMs(2);
  assert.ok(w > 11000 && w <= 12000, `очікування ${w} мс`);
});
