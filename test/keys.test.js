import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakeRada } from './fake-rada.js';
import { logLines, startHttp as startHttpServer, waitFor } from './http-server.js';
import { addKey, listKeys, disableKey, readKeysFile, setKeyReport, sha256Hex, KeyStore } from '../src/keys.js';
import { USAGE_LOG_FILE } from '../src/usage-report.js';
import { createAccess } from '../src/access.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-keys-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
const req = (authorization) => ({ headers: authorization ? { authorization } : {} });

// Секрет, ключі й RADA_REQUIRE_SECRET з оточення розробника на тести не впливають.
const env = (dir, extra = {}) => {
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, ...rest } = process.env;
  return { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...extra };
};

function runCli(args, extraEnv) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: env(newDir(), extraEnv) });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => resolve({ code, stdout, stderr })); // не 'exit': тоді вивід ще не дочитано
  });
}

async function startHttp(extraEnv, extraArgs = []) {
  return startHttpServer({ args: extraArgs, env: env(newDir(), extraEnv) });
}

const post = (url, headers = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
  });

test('файл ключів: add / list / disable; у файлі лише хеші', () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, '  Працівник 1 ');
  const b = addKey(file, 'Працівник 2');
  assert.equal(a.id, 'k1');
  assert.equal(b.id, 'k2');
  assert.equal(a.label, 'Працівник 1');
  assert.match(a.key, /^[0-9a-f]{64}$/, 'ключ — 64 шістнадцяткові символи');
  assert.notEqual(a.key, b.key);

  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes(a.key) && !raw.includes(b.key), 'самих ключів у файлі немає');
  const data = readKeysFile(file);
  assert.equal(data.version, 1);
  assert.equal(data.keys[0].sha256, sha256Hex(a.key));
  assert.match(data.keys[0].created, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(data.keys[0].disabled, false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'права 600');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['keys.json'], 'тимчасових файлів не лишилося');

  const listed = listKeys(file);
  assert.deepEqual(Object.keys(listed[0]).sort(), ['created', 'disabled', 'id', 'label', 'limit']);
  assert.ok(!JSON.stringify(listed).includes(data.keys[0].sha256), 'у переліку немає хешів');

  assert.deepEqual(disableKey(file, 'k1'), { id: 'k1', label: 'Працівник 1', already: false });
  assert.equal(disableKey(file, 'k1').already, true);
  assert.equal(listKeys(file)[0].disabled, true);
  assert.equal(listKeys(file)[1].disabled, false);
  assert.throws(() => disableKey(file, 'k9'), /ключа з номером «k9» немає/);
  assert.throws(() => addKey(file, '   '), /потрібен підпис/);

  // Інші поля запису (майбутня квота) зберігаються.
  const d2 = readKeysFile(file);
  d2.keys[1].dailyLimit = 100;
  fs.writeFileSync(file, JSON.stringify(d2));
  addKey(file, 'Працівник 3');
  assert.equal(readKeysFile(file).keys[1].dailyLimit, 100);
  assert.equal(readKeysFile(file).keys[2].id, 'k3');
});

test('перевірка доступу: ключ у шляху і в заголовку; невідомий, вимкнений, порожній — ні', () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'A');
  const b = addKey(file, 'B');
  const acc = createAccess({ keysFile: file });
  assert.equal(acc.open, false);
  assert.deepEqual(acc.check(req(), `/mcp/${a.key}`), { ok: true, key: 'k1' });
  assert.deepEqual(acc.check(req(`Bearer ${b.key}`), '/mcp'), { ok: true, key: 'k2' });
  assert.deepEqual(acc.check(req(`bearer  ${b.key} `), '/mcp'), { ok: true, key: 'k2' });
  assert.equal(acc.check(req(), '/mcp').ok, false, 'без ключа');
  assert.equal(acc.check(req('Bearer '), '/mcp').ok, false);
  assert.equal(acc.check(req(), `/mcp/${'0'.repeat(64)}`).ok, false, 'невідомий ключ');
  assert.equal(acc.check(req(), `/mcp/${a.key}/x`).ok, false);
  assert.equal(acc.check(req(), `/${a.key}`).ok, false);
  assert.equal(acc.check(req(), `/mcp/${sha256Hex(a.key)}`).ok, false, 'хеш замість ключа не приймається');

  disableKey(file, 'k1');
  assert.equal(acc.check(req(), `/mcp/${a.key}`).ok, false, 'вимкнений ключ — одразу, без перезапуску');
  assert.equal(acc.check(req(), `/mcp/${b.key}`).key, 'k2');

  // Ключ і секрет разом (перехідний період): обидва приймаються, секрет у журналі — «secret».
  const both = createAccess({ keysFile: file, secret: 'shared-s3cr3t' });
  assert.deepEqual(both.check(req(), '/mcp/shared-s3cr3t'), { ok: true, key: 'secret' });
  assert.deepEqual(both.check(req('Bearer shared-s3cr3t'), '/mcp'), { ok: true, key: 'secret' });
  assert.equal(both.check(req(), `/mcp/${b.key}`).key, 'k2');
  // Секрет зі «/» (наприклад, base64) у шляху працює, як і раніше.
  const slash = createAccess({ secret: 'ab/cd+ef' });
  assert.deepEqual(slash.check(req(), '/mcp/ab/cd+ef'), { ok: true, key: 'secret' });
  assert.equal(slash.check(req(), '/mcp/ab').ok, false);

  // Без секрету й ключів — відкрита адреса /mcp, як раніше.
  const open = createAccess({});
  assert.equal(open.open, true);
  assert.deepEqual(open.check(req(), '/mcp'), { ok: true, key: null });
  assert.equal(open.check(req(), '/mcp/anything').ok, false);
});

test('KeyStore: файл перечитується після заміни; пошкоджений або відсутній файл — жоден ключ не приймається', () => {
  const dir = newDir();
  const file = path.join(dir, 'keys.json');
  const logs = [];
  const store = new KeyStore(file, { log: (m) => logs.push(m) });
  assert.equal(store.activeCount, 0);
  assert.match(logs.join('\n'), /Файл ключів не знайдено/);

  const a = addKey(file, 'A');
  assert.equal(store.match(a.key), 'k1', 'новий файл підхоплено');
  const b = addKey(file, 'B');
  assert.equal(store.match(b.key), 'k2', 'новий ключ підхоплено');
  assert.equal(store.activeCount, 2);

  fs.writeFileSync(file, '{ broken');
  assert.equal(store.match(a.key), null);
  assert.match(store.error, /не є коректним JSON/);
  assert.match(logs.join('\n'), /Файл ключів пошкоджено/);
  assert.ok(!logs.join('\n').includes(a.key));

  fs.unlinkSync(file);
  assert.equal(store.match(a.key), null);
});

test('CLI keys add / list / disable', async () => {
  const file = path.join(newDir(), 'keys.json');
  const e = { RADA_KEYS_FILE: file };
  const add = await runCli(['keys', 'add', 'Юридичний департамент, працівник 1'], e);
  assert.equal(add.code, 0, add.stderr);
  const key = (add.stdout.match(/^[0-9a-f]{64}$/m) || [])[0];
  assert.ok(key, 'ключ показано окремим рядком');
  assert.match(add.stdout, /Ключ k1 створено: «Юридичний департамент, працівник 1»/);
  assert.match(add.stdout, /показується лише зараз/);

  const list = await runCli(['keys', 'list'], e);
  assert.equal(list.code, 0);
  assert.match(list.stdout, /Ключів: 1, активних: 1\./);
  assert.match(list.stdout, /k1\s+активний\s+\d{4}-\d{2}-\d{2}\s+квота типова\s+Юридичний департамент, працівник 1/);
  assert.ok(!list.stdout.includes(key) && !list.stdout.includes(sha256Hex(key)), 'list не показує ні ключа, ні хешу');

  // Добова квота: при створенні і окремою командою.
  const add2 = await runCli(['keys', 'add', 'Працівник 2', '--limit', '50'], e);
  assert.equal(add2.code, 0, add2.stderr);
  assert.match(add2.stdout, /Добова квота: 50 запитів до порталу/);
  assert.equal(readKeysFile(file).keys[1].daily_limit, 50);
  const lim = await runCli(['keys', 'limit', 'k1', '300'], e);
  assert.equal(lim.code, 0, lim.stderr);
  assert.match(lim.stdout, /Ключ k1 .*добова квота — 300/);
  assert.match((await runCli(['keys', 'list'], e)).stdout, /k1\s+активний\s+\S+\s+квота 300\s+/);
  assert.match((await runCli(['keys', 'limit', 'k2', '0'], e)).stdout, /власну квоту знято/);
  assert.equal(readKeysFile(file).keys[1].daily_limit, undefined);
  assert.equal((await runCli(['keys', 'limit', 'k1', 'багато'], e)).code, 1);
  assert.equal((await runCli(['keys', 'limit', 'k9', '5'], e)).code, 1);

  const dis = await runCli(['keys', 'disable', 'k1'], e);
  assert.equal(dis.code, 0);
  assert.match(dis.stdout, /Ключ k1 .* вимкнено/);
  assert.match((await runCli(['keys', 'list'], e)).stdout, /k1\s+вимкнено/);

  assert.equal((await runCli(['keys', 'disable', 'k7'], e)).code, 1);
  assert.equal((await runCli(['keys', 'add'], e)).code, 1);
  assert.equal((await runCli(['keys', 'rotate'], e)).code, 1);
  const noFile = await runCli(['keys', 'list'], {});
  assert.equal(noFile.code, 2);
  assert.match(noFile.stderr, /RADA_KEYS_FILE/);
});

test('HTTP з файлом ключів: шлях і заголовок, 404 без WWW-Authenticate, перечитування без перезапуску, журнал без ключів', async () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'Працівник 1');
  const b = addKey(file, 'Працівник 2');
  const r = await startHttp({ RADA_KEYS_FILE: file, RADA_DEBUG: '1' });
  try {
    assert.match(r.out.stderr, /MCP: http:\/\/127\.0\.0\.1:\d+\/mcp\/<ключ>/);
    assert.match(r.out.stderr, /активних: 2/);

    // Ключ у шляху — повна робота клієнта MCP.
    const c1 = new Client({ name: 'path-key', version: '1.0.0' });
    await c1.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${a.key}`)));
    const card = await c1.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18' } });
    assert.ok(!card.isError);
    // Невідомий параметр: сервер відмовив, інструмента не викликано — у журналі це помилка, а не «ok».
    assert.equal((await c1.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', date: '20250828' } })).isError, true);
    // Невідомий параметр замість обов'язкового і невідомий інструмент: відмовив сам SDK, ще до інструмента, — теж помилка.
    assert.equal((await c1.callTool({ name: 'get_act_links', arguments: { id: '1315-18' } })).isError, true);
    assert.equal((await c1.callTool({ name: 'no_such_tool', arguments: {} }).catch(() => ({ isError: true }))).isError, true);
    await c1.close();

    // Ключ у заголовку.
    const c2 = new Client({ name: 'bearer-key', version: '1.0.0' });
    await c2.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${b.key}` } } }));
    assert.ok((await c2.listTools()).tools.length >= 8);
    await c2.close();

    // Невідомий, відсутній ключ — 404 без пояснень і без WWW-Authenticate.
    for (const resp of [await post(`${r.base}/mcp/${'f'.repeat(64)}`), await post(`${r.base}/mcp`), await post(`${r.base}/mcp`, { Authorization: `Bearer ${'e'.repeat(64)}` })]) {
      assert.equal(resp.status, 404);
      assert.equal(resp.headers.get('www-authenticate'), null);
      assert.deepEqual(await resp.json(), { error: 'not found' });
    }

    // Вимкнення і новий ключ — без перезапуску сервера.
    assert.equal((await post(`${r.base}/mcp/${a.key}`)).status, 200);
    disableKey(file, 'k1');
    const off = await post(`${r.base}/mcp/${a.key}`);
    assert.equal(off.status, 404, 'вимкнений ключ');
    assert.equal(off.headers.get('www-authenticate'), null);
    const c = addKey(file, 'Працівник 3');
    assert.equal((await post(`${r.base}/mcp/${c.key}`)).status, 200, 'новий ключ підхоплено');
    assert.equal((await post(`${r.base}/mcp/${b.key}`)).status, 200);

    // Журнал звернень: id ключа, інструмент, тривалість, результат; ключів і шляхів немає.
    // Рядок сервер пише після відповіді, тож порядок рядків не гарантовано: чекаємо на кожен потрібний.
    const line = (what, own) => waitFor(() => logLines(r).find(own), `${what} — у журналі`);
    const call = await line('виклик', (l) => l.tool === 'get_act_card');
    assert.equal(call.method, 'tools/call');
    assert.equal(call.key, 'k1');
    assert.equal(call.result, 'ok');
    assert.equal(call.status, 200);
    assert.equal(typeof call.ms, 'number');
    const refused = await line('невідомий параметр', (l) => l.tool === 'get_act_text');
    assert.equal(refused.result, 'error');
    assert.ok(refused.stats.out > 0, 'розмір відповіді — як у решти викликів');
    for (const tool of ['get_act_links', 'no_such_tool']) assert.equal((await line(tool, (l) => l.tool === tool)).result, 'error', tool);
    await line('ключ у заголовку', (l) => l.key === 'k2' && l.method === 'tools/list');
    await line('новий ключ', (l) => l.key === 'k3' && l.method === 'initialize');
    const count = (own) => logLines(r).filter(own).length;
    await waitFor(() => count((l) => l.key === null && l.status === 404 && l.result === 'denied') === 4, 'чотири відмови в журналі');
    await waitFor(() => count((l) => l.key === 'k2' && l.method === 'initialize') === 2, 'останній запит у журналі');
    await waitFor(() => /Файл ключів прочитано: активних ключів — 1\./.test(r.out.stderr), 'перечитування видно в журналі');
    const all = r.out.stdout + r.out.stderr;
    for (const k of [a.key, b.key, c.key, sha256Hex(a.key)]) assert.ok(!all.includes(k), 'ключа чи хешу немає в журналі');
    assert.ok(!/\/mcp\/[0-9a-f]{16,}/.test(all), 'шляху з ключем немає в журналі');
  } finally {
    await r.stop();
  }
});

test('HTTP: службова проба ChatGPT server/discover — у журналі «unsupported», не «error»', async () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'A');
  const r = await startHttp({ RADA_KEYS_FILE: file });
  try {
    const probe = await fetch(`${r.base}/mcp/${a.key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Protocol-Version': '2099-01-01' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} }),
    });
    assert.equal(probe.status, 400, 'сервер цієї проби не підтримує');
    // Та сама відмова на звичайному запиті — і далі «error».
    const bad = await fetch(`${r.base}/mcp/${a.key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Protocol-Version': '2099-01-01' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    assert.equal(bad.status, 400);
    await waitFor(() => logLines(r).length >= 2, 'обидва запити в журналі');
    assert.deepEqual(
      logLines(r).map((l) => [l.key, l.method, l.status, l.result]).sort(), // рядки сервер пише після відповідей — порядок може бути інший
      [
        ['k1', 'server/discover', 400, 'unsupported'],
        ['k1', 'tools/list', 400, 'error'],
      ],
    );
  } finally {
    await r.stop();
  }
});

test('HTTP: спільний секрет і далі працює поруч із ключами; без файлу ключів журнал звернень вимкнено', async () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'A');
  const r = await startHttp({ RADA_KEYS_FILE: file, RADA_MCP_SECRET: 'shared-s3cr3t' });
  try {
    assert.equal((await post(`${r.base}/mcp/shared-s3cr3t`)).status, 200);
    assert.equal((await post(`${r.base}/mcp/${a.key}`)).status, 200);
    await waitFor(() => r.out.stdout.includes('"key":"secret"'), 'запит зі спільним секретом у журналі');
    assert.ok(!(r.out.stdout + r.out.stderr).includes('shared-s3cr3t'));
  } finally {
    await r.stop();
  }
  const s = await startHttp({ RADA_MCP_SECRET: 'only-s3cr3t' });
  try {
    assert.equal((await post(`${s.base}/mcp/only-s3cr3t`)).status, 200);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(s.out.stdout, '', 'особистий режим без змін: журналу звернень немає');
  } finally {
    await s.stop();
  }
});

test('HTTP з RADA_REQUIRE_SECRET=1: достатньо файлу з активним ключем; порожній файл — не запускається', async () => {
  const dir = newDir();
  const file = path.join(dir, 'keys.json');
  const empty = await runCli(['--http', '--port', '0'], { RADA_REQUIRE_SECRET: '1', RADA_KEYS_FILE: file });
  assert.equal(empty.code, 2);
  assert.match(empty.stderr, /Секрет не задано: HTTP-сервер не запущено/);
  assert.match(empty.stderr, /немає жодного активного ключа/);

  addKey(file, 'A');
  disableKey(file, 'k1');
  assert.equal((await runCli(['--http', '--port', '0'], { RADA_REQUIRE_SECRET: '1', RADA_KEYS_FILE: file })).code, 2, 'лише вимкнені ключі');

  addKey(file, 'B');
  const r = await startHttp({ RADA_REQUIRE_SECRET: '1', RADA_KEYS_FILE: file });
  try {
    assert.equal((await fetch(`${r.base}/health`)).status, 200);
  } finally {
    await r.stop();
  }
});

test('зупинка тестового сервера чекає, доки процес завершиться: його теку можна прибирати', async () => {
  const dir = newDir();
  const r = await startHttpServer({ env: env(dir, { RADA_ACCESS_LOG_SAVE: 'on' }) });
  assert.equal((await post(`${r.base}/mcp`)).status, 200);
  // Рядок журналу сервер пише в цю теку вже після відповіді. Доки процес живий, прибирання може впасти з ENOTEMPTY.
  const { code, signal } = await r.stop();
  assert.ok(Number.isInteger(code) || typeof signal === 'string', 'stop() повернувся, а процес ще живий');
  assert.notEqual(signal, 'SIGKILL', 'сервер не завершився сам за 10 с після сигналу зупинки');
  fs.rmSync(dir, { recursive: true });
  assert.equal(fs.existsSync(dir), false);
});

// ─── Зведення роботи сервера: лише для ключа з позначкою (задача 218) ──────

const connectTo = async (url) => {
  const c = new Client({ name: 'usage-test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  return c;
};

/** Інструмента немає: у переліку його не видно, а виклик за назвою — слово в слово те саме, що й для вигаданої назви. */
async function assertNoUsageTool(c, who) {
  const { tools } = await c.listTools();
  assert.ok(tools.length >= 8, who);
  assert.equal(tools.some((t) => t.name === 'usage_report'), false, `${who}: у переліку немає`);
  assert.doesNotMatch(JSON.stringify(tools) + (c.getInstructions() || ''), /usage_report/, `${who}: ніде не згадано`);
  const call = (name) => c.callTool({ name, arguments: { days: 7 } }).then((r) => JSON.stringify(r), (e) => `${e.code} ${e.message}`);
  const real = await call('usage_report');
  assert.equal(real, (await call('usage_reporx')).replaceAll('usage_reporx', 'usage_report'), `${who}: як на невідомий інструмент`);
  assert.doesNotMatch(real, /Зведення/, who);
}

test('позначка ключа для зведення: ставиться й знімається, діє без перезапуску, решту записів не чіпає', () => {
  const file = path.join(newDir(), 'keys.json');
  addKey(file, 'A');
  addKey(file, 'B');
  const acc = createAccess({ keysFile: file, secret: 'shared-s3cr3t' });
  assert.equal(acc.mayReport('k1'), false, 'новий ключ — без позначки');
  const before = readKeysFile(file).keys[1];
  assert.deepEqual(setKeyReport(file, 'k1', true), { id: 'k1', label: 'A', report: true, disabled: false });
  assert.equal(acc.mayReport('k1'), true, 'без перезапуску');
  assert.equal(acc.mayReport('k2'), false);
  for (const other of ['secret', null, undefined, '', 'k9']) assert.equal(acc.mayReport(other), false, String(other));
  assert.deepEqual(readKeysFile(file).keys[1], before);
  assert.equal(listKeys(file)[0].report, true);
  assert.equal('report' in listKeys(file)[1], false);
  setKeyReport(file, 'k1', false);
  assert.equal(acc.mayReport('k1'), false);
  assert.equal('report' in readKeysFile(file).keys[0], false, 'знята позначка сліду у файлі не лишає');
  assert.throws(() => setKeyReport(file, 'k9', true), /ключа з номером «k9» немає/);
  // Вимкнений ключ із позначкою зведення не бачить; без файлу ключів — ніхто.
  setKeyReport(file, 'k2', true);
  disableKey(file, 'k2');
  assert.equal(acc.mayReport('k2'), false);
  assert.equal(createAccess({}).mayReport(null), false);
  assert.equal(createAccess({ secret: 's' }).mayReport('secret'), false);
  // Позначка — лише true: чуже поле з такою назвою права не дає; ключ, названий «secret», не відкриває зведення спільному секрету.
  const d = readKeysFile(file);
  d.keys[0].report = 'так';
  d.keys.push({ ...d.keys[0], id: 'secret', report: true });
  fs.writeFileSync(file, JSON.stringify(d));
  assert.equal(acc.mayReport('k1'), false);
  assert.equal(acc.mayReport('secret'), false);
});

test('CLI keys report: увімкнути, вимкнути, побачити в переліку', async () => {
  const file = path.join(newDir(), 'keys.json');
  const e = { RADA_KEYS_FILE: file };
  addKey(file, 'Адміністратор');
  addKey(file, 'Працівник 2');
  const plain = (await runCli(['keys', 'list'], e)).stdout;
  assert.doesNotMatch(plain, /зведення/, 'без позначок перелік — як був');
  const on = await runCli(['keys', 'report', 'k1', 'on'], e);
  assert.equal(on.code, 0, on.stderr);
  assert.match(on.stdout, /Ключ k1 \(«Адміністратор»\) бачить зведення роботи сервера/);
  const list = (await runCli(['keys', 'list'], e)).stdout.split('\n');
  assert.match(list.find((l) => l.startsWith('k1')), /Адміністратор \[бачить зведення\]$/);
  assert.equal(list.find((l) => l.startsWith('k2')), plain.split('\n').find((l) => l.startsWith('k2')));
  const off = await runCli(['keys', 'report', 'k1', 'off'], e);
  assert.match(off.stdout, /Ключ k1 \(«Адміністратор»\) більше не бачить зведення/);
  assert.equal((await runCli(['keys', 'list'], e)).stdout, plain);
  disableKey(file, 'k2');
  assert.match((await runCli(['keys', 'report', 'k2', 'on'], e)).stdout, /Ключ k2 .+ вимкнено: .+ зведення він не побачить/);
  for (const bad of [['k1'], ['k1', 'так'], ['k9', 'on'], []]) assert.equal((await runCli(['keys', 'report', ...bad], e)).code, 1, bad.join(' '));
});

test('зведення бачить лише ключ із позначкою: ключ без позначки і спільний секрет — як невідомий інструмент', async () => {
  const dir = newDir();
  const file = path.join(dir, 'keys.json');
  const admin = addKey(file, 'Прізвище Адміністратора');
  const user = addKey(file, 'Прізвище Працівника');
  setKeyReport(file, 'k1', true);
  const feedbackFile = path.join(dir, 'feedback.jsonl');
  fs.writeFileSync(feedbackFile, `${JSON.stringify({ time: new Date().toISOString(), key: 'k2', scenario: 'draft', useful: 'yes', fixes: ['none'], comment: 'коментар відгуку' })}\n`);
  const r = await startHttp({ RADA_KEYS_FILE: file, RADA_MCP_SECRET: 'shared-s3cr3t', RADA_ACCESS_LOG_SAVE: 'on', RADA_FEEDBACK_FILE: feedbackFile });
  try {
    const u = await connectTo(`${r.base}/mcp/${user.key}`);
    await assertNoUsageTool(u, 'ключ без позначки');
    await u.callTool({ name: 'search_acts', arguments: { query: 'таємний запит' } });
    await u.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18' } });
    await u.callTool({ name: 'прізвище_замість_інструмента', arguments: {} }).catch(() => {});
    await u.close();
    const s = await connectTo(`${r.base}/mcp/shared-s3cr3t`);
    await assertNoUsageTool(s, 'спільний секрет');
    await s.close();
    await post(`${r.base}/mcp/${'f'.repeat(64)}`);
    for (const own of [(l) => l.tool === 'search_acts', (l) => l.tool === 'get_act_card', (l) => l.tool === 'прізвище_замість_інструмента', (l) => l.result === 'denied']) {
      await waitFor(() => logLines(r).some(own), 'усі виклики й відмова в журналі');
    }

    const a = await connectTo(`${r.base}/mcp/${admin.key}`);
    const tool = (await a.listTools()).tools.find((t) => t.name === 'usage_report');
    assert.ok(tool, 'ключ із позначкою інструмент бачить');
    assert.equal(tool.annotations?.readOnlyHint, true);
    const res = await a.callTool({ name: 'usage_report', arguments: {} });
    const t = res.content.map((c) => c.text).join('\n');
    assert.ok(!res.isError, t);
    assert.match(t, /^Зведення роботи сервера за .+ \(днів: 7\)/, 'типово — тиждень');
    assert.match(t, /Відмов у доступі: 1\./);
    assert.match(t, /^ {2}k2: \d+; 1; /m);
    assert.match(t, /^ {2}get_act_card: 1; 0; /m);
    assert.match(t, /невідомий інструмент/);
    assert.match(t, /Відгуки: 1 \(допомогло: так — 1\)/);
    // Лише числа, назви інструментів і номери ключів.
    for (const secret of ['Прізвище', 'прізвище', 'таємний', '1315', 'коментар', 'usage-test', 'shared-s3cr3t', '127.0.0.1', dir, admin.key, user.key, sha256Hex(admin.key), sha256Hex(user.key)]) {
      assert.ok(!t.includes(secret) && !JSON.stringify(res).includes(secret), `у зведенні є «${secret}»`);
    }
    for (const days of [0, 32, 1.5]) assert.equal((await a.callTool({ name: 'usage_report', arguments: { days } }).catch(() => ({ isError: true }))).isError, true, `днів ${days}`);
    assert.match((await a.callTool({ name: 'usage_report', arguments: { days: 31 } })).content[0].text, /\(днів: 31\)/);
    // Позначку знято — інструмента вже немає, без перезапуску.
    setKeyReport(file, 'k1', false);
    await assertNoUsageTool(a, 'позначку знято');
    await a.close();
  } finally {
    await r.stop();
  }
});

test('режим stdio і відкрита адреса зведення не мають, хоч би що ввімкнено', async () => {
  const file = path.join(newDir(), 'keys.json');
  addKey(file, 'A');
  setKeyReport(file, 'k1', true);
  const cache = newDir();
  const c = new Client({ name: 'usage-stdio', version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: env(cache, { RADA_KEYS_FILE: file, RADA_ACCESS_LOG_SAVE: 'on', RADA_PORTAL_PROBE: 'on' }) }));
  await assertNoUsageTool(c, 'stdio');
  await c.close();
  assert.equal(fs.existsSync(path.join(cache, USAGE_LOG_FILE)), false, 'журналу в режимі stdio немає');
  const r = await startHttp({ RADA_ACCESS_LOG_SAVE: 'on' });
  try {
    const o = await connectTo(`${r.base}/mcp`);
    await assertNoUsageTool(o, 'відкрита адреса');
    await o.close();
  } finally {
    await r.stop();
  }
});
