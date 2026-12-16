import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startFakeRada } from './fake-rada.js';
import { addKey, listKeys, disableKey, readKeysFile, sha256Hex, KeyStore } from '../src/keys.js';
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
    p.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

async function startHttp(extraEnv, extraArgs = []) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [CLI, '--http', '--port', String(port), ...extraArgs], { env: env(newDir(), extraEnv), stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => (out.stdout += d));
  await new Promise((resolve, reject) => {
    // На завантаженому комп'ютері запуск триває довго; покинутий процес не дав би файлу тестів завершитися.
    const t = setTimeout(() => {
      child.kill();
      reject(new Error(`HTTP server did not start: ${out.stderr}`));
    }, 60000);
    child.stderr.on('data', (d) => {
      out.stderr += d;
      if (out.stderr.includes('HTTP-сервер запущено') && out.stderr.includes('Стан:')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.on('exit', (c) => {
      clearTimeout(t);
      reject(new Error(`exited ${c}: ${out.stderr}`));
    });
  });
  return { port, child, out, base: `http://127.0.0.1:${port}` };
}

const post = (url, headers = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
  });

const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return fn();
};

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
    await waitFor(() => r.out.stdout.split('\n').filter((l) => l.includes('"status":200')).length >= 3);
    const lines = r.out.stdout.trim().split('\n').map((l) => JSON.parse(l));
    const call = lines.find((l) => l.method === 'tools/call');
    assert.equal(call.key, 'k1');
    assert.equal(call.tool, 'get_act_card');
    assert.equal(call.result, 'ok');
    assert.equal(call.status, 200);
    assert.equal(typeof call.ms, 'number');
    assert.ok(lines.some((l) => l.key === 'k2' && l.method === 'tools/list'));
    assert.ok(lines.some((l) => l.key === 'k3' && l.method === 'initialize'));
    assert.ok(lines.some((l) => l.key === null && l.status === 404 && l.result === 'denied'));
    const all = r.out.stdout + r.out.stderr;
    for (const k of [a.key, b.key, c.key, sha256Hex(a.key)]) assert.ok(!all.includes(k), 'ключа чи хешу немає в журналі');
    assert.ok(!/\/mcp\/[0-9a-f]{16,}/.test(all), 'шляху з ключем немає в журналі');
    assert.match(r.out.stderr, /Файл ключів прочитано: активних ключів — 1\./, 'перечитування видно в журналі');
  } finally {
    r.child.kill();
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
    await waitFor(() => r.out.stdout.trim().split('\n').length >= 2);
    const lines = r.out.stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((l) => [l.key, l.method, l.status, l.result]),
      [
        ['k1', 'server/discover', 400, 'unsupported'],
        ['k1', 'tools/list', 400, 'error'],
      ],
    );
  } finally {
    r.child.kill();
  }
});

test('HTTP: спільний секрет і далі працює поруч із ключами; без файлу ключів журнал звернень вимкнено', async () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'A');
  const r = await startHttp({ RADA_KEYS_FILE: file, RADA_MCP_SECRET: 'shared-s3cr3t' });
  try {
    assert.equal((await post(`${r.base}/mcp/shared-s3cr3t`)).status, 200);
    assert.equal((await post(`${r.base}/mcp/${a.key}`)).status, 200);
    await waitFor(() => r.out.stdout.includes('"key":"secret"'));
    assert.match(r.out.stdout, /"key":"secret"/);
    assert.ok(!(r.out.stdout + r.out.stderr).includes('shared-s3cr3t'));
  } finally {
    r.child.kill();
  }
  const s = await startHttp({ RADA_MCP_SECRET: 'only-s3cr3t' });
  try {
    assert.equal((await post(`${s.base}/mcp/only-s3cr3t`)).status, 200);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(s.out.stdout, '', 'особистий режим без змін: журналу звернень немає');
  } finally {
    s.child.kill();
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
    r.child.kill();
  }
});
