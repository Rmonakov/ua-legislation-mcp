// Файли, спільні для копій сервера (задача 260): невдалий запис pace.json чи portal-pause.json не порушує паузи, запити з лічильника не губляться.
// Без мережі: імітація порталу; відмови диска — підміною fs, а на Windows — ще й справжнім файлом, який тримає інша програма.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { RadaClient, RadaError } from '../src/rada-client.js';
import { startFakeRada } from './fake-rada.js';
import { askedToWait } from './clock.js';

const PACE_MS = 300;
const TEXT = '/laws/show/1315-18/ed20250828.txt';
const realNow = Date.now;
const RealDate = Date;
const realRename = fs.renameSync;
const rules = [];
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-shared-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fake.state.fail = {};
  fake.requests.length = 0;
});
afterEach(() => {
  restoreRename();
  globalThis.Date = RealDate;
  Date.now = realNow;
});

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const errno = (code) => Object.assign(new Error(`${code}: підставна відмова`), { code });
const limited = (e) => e instanceof RadaError && e.kind === 'rate_limited';
const tmpFiles = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));

/** Клієнт, що записує моменти, коли він зайняв чергу до порталу (starts), і рядки журналу сервера, які видно завжди (notes). */
function mk(dir, starts = [], extra = {}) {
  const notes = [];
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: String(PACE_MS / 1000), RADA_CACHE_DIR: dir, ...extra }), {
    warn: (x) => notes.push(x),
  });
  const waitTurn = client._waitTurn.bind(client);
  client._waitTurn = async () => {
    await waitTurn();
    starts.push(client._lastStart);
  };
  return Object.assign(client, { notes });
}

/** Перші `times` замін файла `name` не вдаються, як у Windows, коли його саме читає інша програма. Діє до restoreRename() або кінця тесту. */
function failRename(name, times, code = 'EPERM') {
  const rule = { name, times, code, failed: 0 };
  rules.push(rule);
  fs.renameSync = (from, to) => {
    const hit = rules.find((r) => r.name === path.basename(String(to)) && r.failed < r.times);
    if (!hit) return realRename(from, to);
    hit.failed++;
    throw errno(hit.code);
  };
  return rule;
}
function restoreRename() {
  rules.length = 0;
  fs.renameSync = realRename;
}

const ask = (client) => client.getCard('1315-18', { fresh: true });

function assertPaced(starts, n) {
  assert.equal(starts.length, n, 'кожен запит пройшов через спільну чергу');
  const s = [...starts].sort((a, b) => a - b);
  for (let i = 1; i < s.length; i++) assert.ok(s[i] - s[i - 1] >= PACE_MS, `інтервал ${i}: ${s[i] - s[i - 1]} мс (потрібно ≥ ${PACE_MS})`);
}

// ─── pace.json ─────────────────────────────────────────────────────────────

for (const code of ['EPERM', 'EACCES', 'EBUSY'])
  test(`pace.json не записався з першого разу (${code}): друга копія однаково чекає паузу`, async () => {
    const dir = newDir();
    const starts = [];
    const [a, b] = [mk(dir, starts), mk(dir, starts)];
    const state = failRename('pace.json', 1, code);
    await ask(a);
    await ask(b);
    assert.equal(state.failed, 1);
    assertPaced(starts, 2);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'pace.json'), 'utf8')).lastStart, Math.max(...starts), 'записано в сам pace.json');
    assert.deepEqual(tmpFiles(dir), []);
    assert.deepEqual([...a.notes, ...b.notes], [], 'коротка затримка — не подія для журналу');
  });

test('pace.json не записується зовсім: пауза для інших копій однаково діє, у журналі — один рядок', async () => {
  const dir = newDir();
  const starts = [];
  const [a, b] = [mk(dir, starts), mk(dir, starts)];
  failRename('pace.json', Infinity);
  for (const c of [a, b, a, b]) await ask(c);
  await Promise.all([ask(a), ask(b)]);
  assertPaced(starts, 6);
  for (const c of [a, b]) {
    assert.equal(c.notes.length, 1, c.notes.join('\n'));
    assert.match(c.notes[0], /pace\.json: EPERM.*запасн/);
  }
  assert.deepEqual(tmpFiles(dir), []);
  // Перезапущена копія теж бачить останній запит.
  await ask(mk(dir, starts));
  assertPaced(starts, 7);
});

test('запасний файл теж на мить зайнятий: запис повторюється, пауза для інших копій діє', async () => {
  const dir = newDir();
  const starts = [];
  const [a, b] = [mk(dir, starts), mk(dir, starts)];
  failRename('pace.json', Infinity);
  const first = failRename('pace.json.spare', 2); // щойно відмовив основний файл
  await ask(a);
  Date.now = () => starts[0]; // мить, коли a зайняла чергу: на повільній машині пауза могла вже й минути
  assert.equal(b.estimateWaitMs(1), PACE_MS, 'оцінка часу теж бачить запасний файл');
  Date.now = realNow;
  await ask(b);
  const later = failRename('pace.json.spare', 2); // основний не записується вже давно
  await ask(a);
  await ask(b);
  assert.deepEqual([first.failed, later.failed], [2, 2]);
  assertPaced(starts, 4);
  for (const c of [a, b]) assert.equal(c.notes.length, 1, c.notes.join('\n'));
});

test('запасний файл уже є: інша копія пише в нього одразу, а не повторює й не втрачає черги', async () => {
  const dir = newDir();
  const [a, b] = [mk(dir), mk(dir)];
  const main = failRename('pace.json', Infinity);
  await ask(a);
  const before = main.failed;
  await ask(b);
  assert.equal(main.failed - before, 1);
});

test('не записується ні pace.json, ні запасний файл: сервер працює, повторює лише першого разу, журнал каже правду', async () => {
  const dir = newDir();
  const starts = [];
  const client = mk(dir, starts);
  failRename('pace.json', Infinity);
  const spare = failRename('pace.json.spare', Infinity);
  await ask(client);
  const before = spare.failed;
  await ask(client);
  await ask(client);
  assert.equal(spare.failed - before, 2, 'далі — по одній спробі на запит');
  assertPaced(starts, 3);
  assert.equal(client.notes.length, 1, client.notes.join('\n'));
  assert.match(client.notes[0], /інші копії сервера цього не побачать/);
});

test('у теці кешу забрали право запису: пауза в межах процесу, повторів запису не додається', async (t) => {
  const dir = newDir();
  const starts = [];
  const client = mk(dir, starts);
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (file, ...rest) => {
    if (path.basename(String(file)) === 'pace.lock') throw errno('EPERM');
    return open(file, ...rest);
  });
  const main = failRename('pace.json', Infinity);
  failRename('pace.json.spare', Infinity);
  for (let i = 0; i < 2; i++) assert.equal((await ask(client)).nreg, '1315-18');
  assertPaced(starts, 2);
  assert.equal(main.failed, 2, 'без замка — по одній спробі на запит');
});

test('рядок про незаписаний pace.json видно в журналі сервера й без RADA_DEBUG', async () => {
  const dir = newDir();
  fs.mkdirSync(path.join(dir, 'pace.json')); // на місці файла — тека: записати неможливо
  const env = { ...process.env, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, RADA_DEBUG: '' };
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/cli.js', import.meta.url)), '--check'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(code, 0, stderr);
  assert.match(stderr, /pace\.json: E[A-Z]+; записано в запасний файл pace\.json\.spare/);
  assert.doesNotMatch(stderr, /GET /, 'журнал запитів — лише з RADA_DEBUG');
});

test('pace.json знову записується: запасного файла вже немає, пауза тримається', async () => {
  const dir = newDir();
  const starts = [];
  const [a, b] = [mk(dir, starts), mk(dir, starts)];
  const state = failRename('pace.json', Infinity);
  await ask(a);
  restoreRename();
  assert.ok(state.failed > 1, 'запис повторено');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('pace')), ['pace.json.spare']);
  await ask(b);
  await ask(a);
  assertPaced(starts, 3);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('pace')), ['pace.json']);
});

test('поки pace.json не записується, сервер не стоїть: таймери йдуть, замок між спробами вільний', async () => {
  const dir = newDir();
  const client = mk(dir);
  failRename('pace.json', Infinity);
  let ticks = 0;
  let locked = 0;
  const timer = setInterval(() => {
    ticks++;
    if (fs.existsSync(path.join(dir, 'pace.lock'))) locked++;
  }, 10);
  await ask(client);
  clearInterval(timer);
  assert.ok(ticks >= 10, `за час повторів таймер спрацював ${ticks} разів`);
  assert.equal(locked, 0, 'замок тримаємо лише на саму спробу');
});

test('pace.json не прочитався: сервер не вважає, що запитів не було, а чекає', async (t) => {
  const dir = newDir();
  const starts = [];
  const [a, b, c] = [mk(dir, starts), mk(dir, starts), mk(dir, starts)];
  const read = fs.readFileSync;
  let left = 3;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.basename(String(file)) === 'pace.json' && left-- > 0) throw errno('EBUSY');
    return read(file, ...rest);
  });
  left = 0;
  await ask(a);
  left = 3; // на мить
  await ask(b);
  left = Infinity; // назавжди: чекаємо повну паузу, але не довше
  const asked = await askedToWait(() => ask(c));
  assertPaced(starts, 3);
  assert.ok(asked < 10_000, `чекали ${asked} мс`);
});

test('Windows: pace.json монопольно тримає інша програма — пауза між копіями лишається', { skip: process.platform !== 'win32' && 'лише Windows' }, async () => {
  const UV_FS_O_EXLOCK = 0x10000000; // відкрити, не ділячись файлом ні з ким
  const dir = newDir();
  const starts = [];
  const [a, b] = [mk(dir, starts), mk(dir, starts)];
  await ask(a);
  const fd = fs.openSync(path.join(dir, 'pace.json'), fs.constants.O_RDONLY | UV_FS_O_EXLOCK);
  try {
    assert.throws(() => fs.readFileSync(path.join(dir, 'pace.json')), { code: 'EBUSY' });
    for (const c of [b, a, b]) await ask(c);
  } finally {
    fs.closeSync(fd);
  }
  await ask(a);
  assertPaced(starts, 5);
  assert.deepEqual(tmpFiles(dir), []);
});

test('Windows: pace.json лише читає інша копія сервера — запис повторюється, доки файл не звільниться', { skip: process.platform !== 'win32' && 'лише Windows' }, async () => {
  const dir = newDir();
  const starts = [];
  const [a, b] = [mk(dir, starts), mk(dir, starts)];
  await ask(a);
  const fd = fs.openSync(path.join(dir, 'pace.json'), 'r');
  setTimeout(() => fs.closeSync(fd), PACE_MS + 200);
  await ask(b);
  await ask(a);
  assertPaced(starts, 3);
  assert.deepEqual([...a.notes, ...b.notes], []);
});

test('годинник перевели назад, а pace.json не записується: чекаємо одну паузу, а не вічно', async () => {
  const dir = newDir();
  const starts = [];
  fs.writeFileSync(path.join(dir, 'pace.json'), JSON.stringify({ lastStart: Date.now() + 3_600_000 }));
  fs.writeFileSync(path.join(dir, 'pace.json.spare'), JSON.stringify({ lastStart: Date.now() + 7_200_000 }));
  failRename('pace.json', Infinity);
  const t0 = Date.now();
  const asked = await askedToWait(async () => {
    await ask(mk(dir, starts));
    await ask(mk(dir, starts));
  });
  assert.ok(starts[0] - t0 >= PACE_MS, `чекали ${starts[0] - t0} мс`);
  assert.ok(asked < 10_000, `чекали ${asked} мс`);
  assertPaced(starts, 2);
});

test('теки кешу не стало: пауза в межах процесу, сервер працює, зайвих затримок немає', async () => {
  const dir = newDir();
  const starts = [];
  const client = mk(dir, starts);
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, 'тут тепер файл'); // ні замка, ні pace.json, ні запасного файла не створити
  const asked = await askedToWait(async () => {
    for (let i = 0; i < 3; i++) assert.equal((await ask(client)).nreg, '1315-18');
  });
  assertPaced(starts, 3);
  assert.ok(asked < 10_000, `три запити — ${asked} мс`);
  assert.equal(client.notes.length, 1, client.notes.join('\n'));
});

test('старі pace.json.*.tmp прибираються під час запуску, решта файлів — ні', () => {
  const dir = newDir();
  const files = {
    'pace.json.11.1700000000000.tmp': 120, // хвилин тому
    'pace.json.spare.11.1700000000001.tmp': 61,
    'pace.json.12.1700000000002.tmp': 59,
    'pace.json': 9999,
    'pace.json.spare': 9999,
    'usage.json.11.1700000000000.tmp': 9999,
    'portal-pause.json.11.1700000000000.tmp': 9999,
    'pace.json.txt': 9999,
    'my-pace.json.11.17.tmp': 9999,
  };
  for (const [name, minutes] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), '{}');
    const at = new Date(Date.now() - minutes * 60_000);
    fs.utimesSync(path.join(dir, name), at, at);
  }
  mk(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(files).slice(2).sort());
});

test('невдалий запис будь-якого файла кешу не лишає тимчасового', async (t) => {
  const dir = newDir();
  const client = mk(dir, [], { RADA_PACE_SECONDS: '0' });
  t.mock.method(fs, 'renameSync', () => {
    throw errno('EPERM');
  });
  await client.getText('1315-18');
  assert.deepEqual(fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.tmp')), []);
});

// ─── portal-pause.json ─────────────────────────────────────────────────────

test('portal-pause.json не записується: інші копії й перезапущена однаково дотримують паузи після 429', async () => {
  const dir = newDir();
  const pace0 = { RADA_PACE_SECONDS: '0' };
  const [a, b] = [mk(dir, [], pace0), mk(dir, [], pace0)];
  await a.getCard('1315-18');
  const main = failRename('portal-pause.json', Infinity);
  fake.state.fail = { [TEXT]: [{ status: 429, headers: { 'Retry-After': '1800' } }] };
  const t0 = realNow();
  await assert.rejects(a.getText('1315-18'), limited);
  assert.equal(main.failed, 3, 'три короткі спроби: відповідь людині на файл не чекає');
  fake.requests.length = 0;
  for (const c of [b, mk(dir, [], pace0)]) await assert.rejects(c.getText('1315-18'), limited);
  assert.deepEqual(fake.requests, []);
  assert.equal(a.notes.length, 1, a.notes.join('\n'));
  assert.match(a.notes[0], /portal-pause\.json: EPERM.*запасн/);
  assert.deepEqual(tmpFiles(dir), []);

  // Файл знову записується: нова пауза — у ньому, запасного вже немає; стара з запасного не повертається.
  restoreRename();
  Date.now = () => t0 + 1_900_000;
  fake.state.fail = { [TEXT]: [{ status: 429, headers: { 'Retry-After': '120' } }] };
  await assert.rejects(b.getText('1315-18'), limited);
  assert.ok(!fs.existsSync(path.join(dir, 'portal-pause.json.spare')));
  Date.now = () => t0 + 2_100_000;
  assert.equal((await a.getText('1315-18')).edition, '20250828');
});

test('portal-pause.json на мить не читається: щойно запущена копія не вважає, що паузи немає', async (t) => {
  const dir = newDir();
  const pace0 = { RADA_PACE_SECONDS: '0' };
  const a = mk(dir, [], pace0);
  fake.state.fail = { '/laws/card/1315-18.json': [{ status: 429, headers: { 'Retry-After': '1800' } }] };
  await assert.rejects(ask(a), limited);
  fake.requests.length = 0;
  const b = mk(dir, [], pace0);
  const read = fs.readFileSync;
  let left = 4; // паузу сервер перевіряє двічі — до черги й перед самим запитом
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.basename(String(file)) === 'portal-pause.json' && left-- > 0) throw errno('EBUSY');
    return read(file, ...rest);
  });
  await assert.rejects(ask(b), limited);
  assert.deepEqual(fake.requests, []);
});

test('portal-pause.json не записується, а годинник перевели назад: пауза минає для всіх копій', async () => {
  const dir = newDir();
  const pace0 = { RADA_PACE_SECONDS: '0' };
  const [a, b] = [mk(dir, [], pace0), mk(dir, [], pace0)];
  const now = realNow();
  Date.now = () => now;
  await a.getCard('1315-18');
  fake.state.fail = { [TEXT]: [{ status: 429, headers: { 'Retry-After': '600' } }] };
  await assert.rejects(a.getText('1315-18'), limited);
  failRename('portal-pause.json', Infinity);
  const back = now - 30 * 86_400_000;
  Date.now = () => back;
  for (const c of [a, b]) await assert.rejects(c.getText('1315-18'), limited);
  Date.now = () => back + 599_000;
  for (const c of [a, b]) await assert.rejects(c.getText('1315-18'), limited);
  Date.now = () => back + 601_000;
  for (const c of [a, b]) assert.equal((await c.getText('1315-18')).edition, '20250828');
});

// ─── usage.json ────────────────────────────────────────────────────────────

test('usage.json не записався: свої запити не губляться, хоч інша копія тим часом записала свої', async () => {
  const dir = newDir();
  const pace0 = { RADA_PACE_SECONDS: '0' };
  const [a, b] = [mk(dir, [], pace0), mk(dir, [], pace0)];
  const usage = () => JSON.parse(fs.readFileSync(path.join(dir, 'usage.json'), 'utf8'));
  await ask(a);
  const one = usage().bytes;
  failRename('usage.json', 2);
  await ask(a);
  await ask(a); // двох запитів у файлі немає
  assert.equal(usage().requests, 1);
  await ask(b);
  await ask(b);
  assert.equal(a.usageInfo().requests, 5, 'ліміт рахує й незаписане');
  await ask(a);
  assert.deepEqual([usage().requests, usage().bytes], [6, 6 * one]);
  await ask(b);
  await ask(a);
  assert.deepEqual([usage().requests, usage().bytes], [8, 8 * one], 'і не рахується двічі');
});

test('usage.json не записався вчора: сьогодні ці запити не рахуються', async () => {
  const dir = newDir();
  const client = mk(dir, [], { RADA_PACE_SECONDS: '0' });
  failRename('usage.json', 1);
  await ask(client);
  assert.equal(client.usageInfo().requests, 1);
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [RealDate.now() + 86_400_000]));
    }
  };
  await ask(client);
  assert.equal(client.usageInfo().requests, 1);
});
