// HTTP-режим для кількох людей: справедлива черга до порталу між ключами і добова квота на ключ.
// Без мережі: імітація порталу (test/fake-rada.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.js';
import { RadaClient, RadaError } from '../src/rada-client.js';
import { runInBackground, runWithKey, currentKey } from '../src/request-context.js';
import { addKey, setKeyLimit } from '../src/keys.js';
import { createAccess } from '../src/access.js';
import { startFakeRada } from './fake-rada.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-quota-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
function mk(extra = {}, dir = newDir()) {
  const cfg = loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...extra });
  return { cfg, client: new RadaClient(cfg), dir };
}

test('черга по колу: довга черга одного ключа не затримує іншого', async () => {
  const { client } = mk();
  const order = [];
  let release;
  const gate = new Promise((r) => (release = r));
  const job = (name, wait) => () => (wait ? wait.then(() => order.push(name)) : order.push(name));
  const all = [client._enqueue(job('A1', gate), 'A')];
  await new Promise((r) => setImmediate(r)); // A1 уже виконується
  all.push(client._enqueue(job('A2'), 'A'), client._enqueue(job('A3'), 'A'), client._enqueue(job('A4'), 'A'));
  all.push(client._enqueue(job('B1'), 'B'), client._enqueue(job('B2'), 'B'));
  assert.equal(client.queueLength(), 5);
  release();
  await Promise.all(all);
  assert.deepEqual(order, ['A1', 'A2', 'B1', 'A3', 'B2', 'A4']);
  assert.equal(client.queueLength(), 0);
});

test('черга: помилка одного запиту не зупиняє інших; один ключ — порядок як був', async () => {
  const { client } = mk();
  const order = [];
  const results = await Promise.allSettled([
    client._enqueue(async () => order.push(1), 'A'),
    client._enqueue(async () => {
      throw new Error('збій');
    }, 'A'),
    client._enqueue(async () => order.push(3), 'A'),
  ]);
  assert.deepEqual(order, [1, 3]);
  assert.equal(results[1].status, 'rejected');
});

test('контекст ключа переходить у проміси; фонова робота — без ключа', async () => {
  assert.equal(currentKey(), null);
  await runWithKey('k1', async () => {
    await new Promise((r) => setTimeout(r, 1));
    assert.equal(currentKey(), 'k1');
    await runInBackground(async () => assert.equal(currentKey(), null));
    assert.equal(currentKey(), 'k1');
  });
});

test('квота на ключ: рахуються лише запити до порталу; інші ключі й фонова робота — без обмежень; лічильник переживає перезапуск', async () => {
  const { cfg, client, dir } = mk();
  client.quotaFor = (k) => (k === 'k1' ? 2 : 0);
  await runWithKey('k1', async () => {
    await client.getDict('typ');
    await client.getDict('typ'); // з пам'яті — не запит
    await client.getDict('organs');
    assert.deepEqual(client.keyUsageInfo('k1'), { requests: 2, limit: 2 });
    await assert.rejects(client.getDict('pubs'), (err) => {
      assert.ok(err instanceof RadaError);
      assert.equal(err.kind, 'key_quota');
      assert.match(err.message, /Вичерпано вашу добову квоту звернень до порталу Ради \(2\)\. Акти, які вже є в кеші сервера, і далі доступні; нові — завтра\./);
      return true;
    });
    // Оновлення набору даних, яке запустив цей самий запит, квоти не витрачає.
    await runInBackground(() => client.getUpdates());
  });
  await runWithKey('k2', () => client.getDict('pubs'));
  assert.equal(client.keyUsageInfo('k2').requests, 0, 'ключ без квоти не рахується');
  // Нова копія сервера з тією самою текою кешу бачить витрачену квоту (key-usage.json).
  const again = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir }));
  again.quotaFor = client.quotaFor;
  assert.deepEqual(again.keyUsageInfo('k1'), { requests: 2, limit: 2 });
  assert.ok(fs.existsSync(path.join(cfg.cacheDir, 'key-usage.json')));
  // Без ключа (stdio) квоти немає.
  assert.deepEqual(again.keyUsageInfo(null), { requests: 0, limit: 0 });
});

test('квота з файлу ключів: власна (daily_limit) переважає типову; секрет і відкрита адреса — без квоти', () => {
  const file = path.join(newDir(), 'keys.json');
  addKey(file, 'Працівник 1');
  addKey(file, 'Працівник 2', { limit: 5 });
  const access = createAccess({ keysFile: file, secret: 's3cr3t', keyDailyLimit: 100 });
  assert.equal(access.quotaFor('k1'), 100);
  assert.equal(access.quotaFor('k2'), 5);
  assert.equal(access.quotaFor('secret'), 0);
  assert.equal(access.quotaFor(null), 0);
  setKeyLimit(file, 'k1', 7);
  assert.equal(access.quotaFor('k1'), 7, 'зміну файлу підхоплено без перезапуску');
  assert.equal(createAccess({ keysFile: file }).quotaFor('k1'), 7);
  assert.equal(createAccess({ secret: 's' }).quotaFor('k1'), 0);
  assert.throws(() => setKeyLimit(file, 'k9', 1), /немає/);
});

async function startHttp(extraEnv) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, RADA_KEY_DAILY_LIMIT: _q, ...rest } = process.env;
  const env = { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: newDir(), ...extraEnv };
  const child = spawn(process.execPath, [CLI, '--http', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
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
      if (out.stderr.includes('Стан:')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.on('exit', (c) => {
      clearTimeout(t);
      reject(new Error(`exited ${c}: ${out.stderr}`));
    });
  });
  return { child, out, base: `http://127.0.0.1:${port}` };
}

test('HTTP: квота ключа — зрозуміла відмова, а не тайм-аут; інший ключ працює; стан показує власну квоту', async () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'Працівник 1', { limit: 1 });
  const b = addKey(file, 'Працівник 2');
  const r = await startHttp({ RADA_KEYS_FILE: file });
  const connect = async (key) => {
    const c = new Client({ name: 'q', version: '1.0.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${key}`)));
    return c;
  };
  const text = (res) => res.content.map((x) => x.text).join('\n');
  try {
    assert.match(r.out.stderr, /Квота на ключ за добу: не задано/);
    const ca = await connect(a.key);
    const first = await ca.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18' } });
    assert.ok(!first.isError, text(first));
    const second = await ca.callTool({ name: 'get_act_card', arguments: { nreg: '254к/96-вр' } });
    assert.ok(second.isError);
    assert.match(text(second), /Вичерпано вашу добову квоту звернень до порталу Ради \(1\)/);
    // Те, що вже в кеші, — доступне й після вичерпання квоти.
    const cached = await ca.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18' } });
    assert.ok(!cached.isError, 'картка з кешу');
    assert.match(text(await ca.callTool({ name: 'service_status', arguments: {} })), /Ваша квота на сьогодні: 1 з 1 запитів до порталу/);
    await ca.close();

    const cb = await connect(b.key);
    const other = await cb.callTool({ name: 'get_act_card', arguments: { nreg: '254к/96-вр' } });
    assert.ok(!other.isError, 'інший ключ без квоти працює');
    assert.doesNotMatch(text(await cb.callTool({ name: 'service_status', arguments: {} })), /Ваша квота/);
    await cb.close();

    const health = await (await fetch(`${r.base}/health`)).json();
    assert.equal(health.queue, 0);
  } finally {
    r.child.kill();
  }
});
