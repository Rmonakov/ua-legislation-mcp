#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { loadConfig, VERSION } from '../src/config.js';
import { PortalProbe, RadaClient } from '../src/rada-client.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { Preloader } from '../src/preload.js';
import { createMcpServer } from '../src/server.js';
import { fmtDate, statusLabel } from '../src/format.js';
import { createAccess } from '../src/access.js';
import { addKey, listKeys, disableKey, parseLimit, setKeyLimit, setKeyReport } from '../src/keys.js';
import { runWithKey } from '../src/request-context.js';
import { loadExtraGuides } from '../src/guides.js';
import { readFeedback } from '../src/feedback.js';
import { TOOL_LIST_FILE, ToolListNotice, listFingerprint } from '../src/tool-list-notice.js';
import { USAGE_LOG_FILE, UsageLog, buildReport, parseAccessLog, parseLostAt, parsePortalLog, usageText } from '../src/usage-report.js';

const HELP = `ua-legislation-mcp ${VERSION}
MCP-сервер для офіційної бази «Законодавство України» (портал відкритих даних ВРУ, data.rada.gov.ua).

Використання:
  ua-legislation-mcp                      локальний режим (stdio) для Claude Desktop, Claude Code, Cursor, VS Code, Codex, Gemini CLI
  ua-legislation-mcp --http [опції]       HTTP-режим (Streamable HTTP) для ChatGPT, claude.ai та інших віддалених клієнтів
  ua-legislation-mcp --check              перевірити, чи доступний портал з цього комп'ютера
  ua-legislation-mcp keys <команда>       особисті ключі доступу до HTTP-режиму (файл RADA_KEYS_FILE):
      keys add "<підпис>" [--limit N]   створити ключ (показується один раз); N — добова квота запитів до порталу
      keys list              перелік: номер, підпис, дата, стан, квота (без ключів)
      keys disable <номер>   вимкнути ключ (сервер перестає його приймати без перезапуску)
      keys limit <номер> <N> задати ключу добову квоту (0 — типова, RADA_KEY_DAILY_LIMIT)
      keys report <номер> on|off   дозволити чи заборонити ключу зведення роботи сервера (інструмент usage_report)
  ua-legislation-mcp report [--days N] [--feedback <файл>] [файл журналу]
                                          зведення журналу звернень і відгуків за N днів (типово 7);
                                          без файлу журнал читається з конвеєра (docker logs … | … report)

Опції HTTP-режиму:
  --port <n>        порт (типово 8787, або змінна PORT)
  --host <адреса>   адреса (типово 127.0.0.1; 0.0.0.0 — для сервера/контейнера)
  --secret <рядок>  спільний секрет: кінцева точка стає /mcp/<рядок> (або змінна RADA_MCP_SECRET)
  Особисті ключі — змінна RADA_KEYS_FILE (шлях до файлу ключів): /mcp/<ключ> або заголовок Authorization: Bearer <ключ>.

Змінні середовища: RADA_PACE_SECONDS (≥5, типово 6), RADA_DAILY_LIMIT (типово 2000),
RADA_DAILY_MB (типово 150), RADA_CACHE_DIR, RADA_INDEX_MAX_AGE_DAYS (типово 7),
RADA_COMPAT_TOOLS (auto|on|off — інструменти search/fetch для ChatGPT),
RADA_REQUIRE_SECRET=1 (HTTP-режим без секрету чи ключів не запускається; так в образі Docker),
RADA_ACCESS_LOG (on|off — журнал звернень у stdout; типово on, якщо задано RADA_KEYS_FILE),
RADA_ACCESS_LOG_SAVE=on (зберігати журнал звернень 35 днів у файлі поруч із кешем; типово вимкнено),
RADA_PORTAL_PROBE=on (раз на годину перевіряти, чи відповідає портал Ради; типово вимкнено),
RADA_PRELOAD=on (HTTP-режим: щовечора потроху зберігати тексти найуживаніших актів; типово вимкнено),
RADA_KEY_DAILY_LIMIT (типова добова квота запитів до порталу на особистий ключ; 0 — без квоти),
RADA_GUIDES_DIR (тека методик органу для get_guide: <тема>/SKILL.md),
RADA_FEEDBACK_FILE (файл відгуків людей — вмикає інструмент send_feedback; типово вимкнено), RADA_DEBUG=1.`;

function parseArgs(argv) {
  const a = { http: false, check: false, help: false, version: false, port: null, host: null, secret: null };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--http') a.http = true;
    else if (v === '--check') a.check = true;
    else if (v === '--help' || v === '-h') a.help = true;
    else if (v === '--version' || v === '-v') a.version = true;
    else if (v === '--port') a.port = Number(argv[++i]);
    else if (v === '--host') a.host = argv[++i];
    else if (v === '--secret') a.secret = argv[++i];
    else if (v.startsWith('--port=')) a.port = Number(v.slice(7));
    else if (v.startsWith('--host=')) a.host = v.slice(7);
    else if (v.startsWith('--secret=')) a.secret = v.slice(9);
    else {
      console.error(`Невідомий параметр: ${v}\n\n${HELP}`);
      process.exit(2);
    }
  }
  return a;
}

function runKeys(argv) {
  const file = (process.env.RADA_KEYS_FILE || '').trim();
  if (!file) {
    console.error('Не задано файл ключів: укажіть шлях у змінній RADA_KEYS_FILE (наприклад, RADA_KEYS_FILE=/keys/keys.json).');
    process.exit(2);
  }
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'add') {
      let limit = 0;
      const li = rest.findIndex((x) => x === '--limit' || x.startsWith('--limit='));
      if (li >= 0) {
        const v = rest[li].startsWith('--limit=') ? rest[li].slice(8) : rest[li + 1];
        limit = parseLimit(v);
        rest.splice(li, rest[li].startsWith('--limit=') ? 1 : 2);
      }
      if (rest.length !== 1) throw new Error('потрібен один підпис у лапках, наприклад: keys add "Юридичний департамент, працівник 1"');
      const r = addKey(file, rest[0], { limit });
      console.log(
        `Ключ ${r.id} створено: «${r.label}».\n` +
          'Сам ключ показується лише зараз — збережіть його і передайте людині захищеним способом:\n\n' +
          `${r.key}\n\n` +
          'Адреса для підключення: https://<адреса сервера>/mcp/<ключ>\n' +
          (limit ? `Добова квота: ${limit} запитів до порталу (з кешу — без обмежень).\n` : '') +
          `Вимкнути ключ: keys disable ${r.id}. Сервер підхопить зміну без перезапуску.`,
      );
    } else if (cmd === 'list') {
      if (rest.length) throw new Error('keys list не має параметрів');
      const keys = listKeys(file);
      if (!keys.length) {
        console.log('Ключів ще немає. Створити: keys add "<підпис>"');
      } else {
        const active = keys.filter((k) => !k.disabled).length;
        console.log(`Ключів: ${keys.length}, активних: ${active}.`);
        for (const k of keys) {
          const quota = k.limit ? `квота ${k.limit}` : 'квота типова';
          console.log(`${k.id.padEnd(5)} ${(k.disabled ? 'вимкнено' : 'активний').padEnd(9)} ${String(k.created).slice(0, 10).padEnd(10)} ${quota.padEnd(13)} ${k.label}${k.report ? ' [бачить зведення]' : ''}`);
        }
      }
    } else if (cmd === 'disable') {
      if (rest.length !== 1) throw new Error('потрібен номер ключа, наприклад: keys disable k3');
      const r = disableKey(file, rest[0]);
      console.log(
        r.already
          ? `Ключ ${r.id} («${r.label}») уже вимкнено.`
          : `Ключ ${r.id} («${r.label}») вимкнено. Сервер перестане його приймати з наступного запиту.`,
      );
    } else if (cmd === 'limit') {
      if (rest.length !== 2) throw new Error('потрібні номер ключа і квота, наприклад: keys limit k3 300 (0 — типова)');
      const r = setKeyLimit(file, rest[0], parseLimit(rest[1]));
      console.log(
        r.limit
          ? `Ключ ${r.id} («${r.label}»): добова квота — ${r.limit} запитів до порталу. Сервер підхопить зміну без перезапуску.`
          : `Ключ ${r.id} («${r.label}»): власну квоту знято, діє типова (RADA_KEY_DAILY_LIMIT).`,
      );
    } else if (cmd === 'report') {
      if (rest.length !== 2 || !['on', 'off'].includes(rest[1])) throw new Error('потрібні номер ключа і on або off, наприклад: keys report k1 on');
      const r = setKeyReport(file, rest[0], rest[1] === 'on');
      console.log(
        r.report && r.disabled
          ? `Ключ ${r.id} («${r.label}») позначено, але його вимкнено: сервер такого ключа не приймає, тож зведення він не побачить.`
          : r.report
          ? `Ключ ${r.id} («${r.label}») бачить зведення роботи сервера (інструмент usage_report). Сервер підхопить зміну без перезапуску; у помічнику підключення, можливо, доведеться оновити.`
          : `Ключ ${r.id} («${r.label}») більше не бачить зведення роботи сервера. Сервер підхопить зміну без перезапуску.`,
      );
    } else {
      throw new Error(`невідома команда «${cmd || ''}». Є: keys add "<підпис>" [--limit N], keys list, keys disable <номер>, keys limit <номер> <N>, keys report <номер> on|off`);
    }
    process.exit(0);
  } catch (err) {
    const denied = err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS';
    console.error(`Помилка: ${denied ? `немає права запису в теку файлу ключів (${err.message})` : err.message}`);
    process.exit(1);
  }
}

async function runReport(argv) {
  let days = 7;
  let feedbackFile = loadConfig().feedbackFile;
  let logFile = null;
  try {
    for (let i = 0; i < argv.length; i++) {
      const v = argv[i];
      if (v === '--days' || v.startsWith('--days=')) {
        const raw = v.startsWith('--days=') ? v.slice(7) : argv[++i];
        days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error(`кількість днів має бути цілим числом від 1 до 366, а не «${raw ?? ''}»`);
      } else if (v === '--feedback' || v.startsWith('--feedback=')) {
        feedbackFile = v.startsWith('--feedback=') ? v.slice(11) : argv[++i];
        if (!feedbackFile) throw new Error('після --feedback потрібен шлях до файлу відгуків');
      } else if (!v.startsWith('--') && !logFile) logFile = v;
      else throw new Error(`невідомий параметр «${v}»`);
    }
    if (!logFile && process.stdin.isTTY) {
      throw new Error('передайте журнал звернень файлом або через конвеєр, наприклад: docker logs <контейнер> 2>/dev/null | ua-legislation-mcp report');
    }
    const text = logFile
      ? fs.readFileSync(logFile, 'utf8')
      : await new Promise((resolve, reject) => {
          const chunks = [];
          process.stdin.on('data', (c) => chunks.push(c));
          process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          process.stdin.on('error', reject);
        });
    const feedback = feedbackFile ? readFeedback(feedbackFile) : null;
    console.log(buildReport({ entries: parseAccessLog(text), feedback, days, portal: parsePortalLog(text), lostAt: parseLostAt(text) }));
    process.exit(0);
  } catch (err) {
    console.error(`Помилка: ${err.message}\nВикористання: ua-legislation-mcp report [--days N] [--feedback <файл відгуків>] [файл журналу]`);
    process.exit(1);
  }
}

if (process.argv[2] === 'keys') runKeys(process.argv.slice(3));
if (process.argv[2] === 'report') await runReport(process.argv.slice(3));

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
if (args.version) {
  console.log(VERSION);
  process.exit(0);
}

const cfg = loadConfig();
const debug = process.env.RADA_DEBUG === '1';
const log = (msg) => {
  if (debug) process.stderr.write(`[ua-legislation-mcp] ${msg}\n`);
};
// Збої обробки запиту і спільної паузи до порталу пишуться завжди (не лише з RADA_DEBUG): без них причину помилки клієнта не знайти.
// Ключ доступу з шляху чи заголовка, якщо він потрапив у текст помилки, маскується.
const maskSecrets = (s) =>
  String(s)
    .replace(/\/mcp\/[^\s/"'?#]+/g, '/mcp/***')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1***');
const logError = (msg) => process.stderr.write(`[ua-legislation-mcp] ${maskSecrets(msg)}\n`);
const client = new RadaClient(cfg, { log, warn: logError });
const index = new IndexStore(client, cfg, { log });
const links = new LinksStore(client, cfg, { log });
const compatFor = (mode) => (cfg.compatTools === 'on' ? true : cfg.compatTools === 'off' ? false : mode === 'http');

async function runCheck() {
  console.log(`Перевірка доступу до ${cfg.baseUrl} (User-Agent: OpenData)…`);
  try {
    // Рівно один запит, без повтору: перевірка має показати, що портал відповідає зараз.
    const card = await client.getCard('254к/96-вр', { fresh: true, mayRetry: () => false });
    console.log(`OK: «${String(card.nazva).trim()}» — ${statusLabel(card.status)}, редакція від ${fmtDate(card.poddat)}.`);
    console.log('Портал доступний з цього комп\'ютера. Сервер готовий до роботи.');
    process.exit(0);
  } catch (err) {
    console.error(`НЕ ВДАЛОСЯ: ${err.message}`);
    process.exit(1);
  }
}

async function runStdio() {
  const server = createMcpServer({ client, index, links, compat: compatFor('stdio') });
  await server.connect(new StdioServerTransport());
  // Програма, що запустила сервер, закрилася: запит, який доходить у фоні, вже нікому не потрібен, а без цього тримав би процес ще кілька хвилин.
  for (const end of ['end', 'close']) process.stdin.once(end, () => client.close());
  log(`stdio server started, cache: ${cfg.cacheDir}`);
}

// Тексти до 200 000 знаків: клієнти (ChatGPT) можуть записувати кожну літеру кирилиці як \uXXXX (6 байтів), а check_amendments
// приймає ще й таблицю — тому запас у кілька МБ. Проксі перед сервером (nginx client_max_body_size) має пропускати не менше.
const BODY_LIMIT_MB = 4;

/** Тіло запиту як рядок; null — якщо більше за ліміт (решту дочитуємо без збереження, щоб клієнт отримав відповідь 413, а не обрив). */
function readBody(req, limit = BODY_LIMIT_MB * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        // Зовсім великий потік не дочитуємо.
        if (size > limit * 4) {
          req.destroy();
          resolve(null);
        }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

async function runHttp() {
  const port = Number.isFinite(args.port) && args.port !== null ? args.port : Number(process.env.PORT) || 8787;
  const host = args.host || process.env.HOST || '127.0.0.1';
  const secret = (args.secret || process.env.RADA_MCP_SECRET || '').trim();
  const keysFile = (process.env.RADA_KEYS_FILE || '').trim();
  const access = createAccess({ secret, keysFile, keyDailyLimit: cfg.keyDailyLimit, log: (m) => process.stderr.write(`[ua-legislation-mcp] ${m}\n`) });
  client.quotaFor = (key) => access.quotaFor(key);
  // В образі Docker (RADA_REQUIRE_SECRET=1) сервер без секрету чи хоча б одного активного ключа не запускається:
  // інакше адресою міг би користуватися кожен, хто дійде до сервера.
  if (!secret && !(access.keys && access.keys.activeCount > 0) && process.env.RADA_REQUIRE_SECRET === '1') {
    process.stderr.write(
      'Секрет не задано: HTTP-сервер не запущено.\n' +
        (keysFile
          ? `  У файлі ключів RADA_KEYS_FILE немає жодного активного ключа${access.keys.error ? ` (${access.keys.error})` : ''}.\n` +
            '  Створіть ключ: docker compose run --rm <служба> keys add "<підпис>" — або задайте RADA_MCP_SECRET.\n'
          : '  Задайте змінну RADA_MCP_SECRET (довгий випадковий рядок), наприклад: docker run … -e RADA_MCP_SECRET=<рядок> …,\n' +
            '  або файл особистих ключів RADA_KEYS_FILE (див. README, розділ про Docker).\n') +
        '  Без секрету адресою сервера міг би користуватися будь-хто.\n',
    );
    process.exit(2);
  }
  const compat = compatFor('http');
  const accessLogEnv = (process.env.RADA_ACCESS_LOG || '').trim().toLowerCase();
  const accessLog = accessLogEnv ? ['on', '1', 'stdout', 'true'].includes(accessLogEnv) : !!keysFile;
  // Журнал звернень: один рядок JSON на запит у stdout — номер ключа (не сам ключ), метод, інструмент,
  // тривалість, код відповіді, результат, назва клієнта (initialize) і лічильники відповіді (stats: розмір тексту,
  // скільки знайдено помилок, не розпізнано тощо — src/usage-stats.js), а якщо портал Ради відмовляв — коди HTTP його
  // відповідей (portalErrors: код → скільки разів). reminded: true — у відповіді був рядок «оновіть перелік інструментів».
  // Шляху запиту (у ньому ключ), аргументів, адрес порталу (у них номер акта) і текстів у журналі немає. Зведення за тиждень — команда report.
  // Той самий рядок — і у файл поруч із кешем, якщо ввімкнено RADA_ACCESS_LOG_SAVE; туди ж — чи відповідав портал (зведення usage_report).
  const usageLog =
    cfg.accessLogSave || cfg.portalProbe ? new UsageLog(path.join(client.dir, USAGE_LOG_FILE), { log: (m) => process.stderr.write(`[ua-legislation-mcp] ${m}\n`) }) : null;
  const writeAccess = (entry) => {
    const line = { time: new Date().toISOString(), ...entry };
    if (accessLog) process.stdout.write(JSON.stringify(line) + '\n');
    if (cfg.accessLogSave) usageLog.add(line);
  };
  if (usageLog) client.onPortal = (o) => usageLog.note(o);
  const probe = cfg.portalProbe ? new PortalProbe(client) : null;
  if (usageLog) {
    const tick = () => {
      usageLog.tick();
      probe?.tick();
    };
    tick();
    setInterval(tick, 60_000).unref();
  }
  // Запас текстів найуживаніших актів: час, темп і зупинки — у самому Preloader; тут лише щосекунди питаємо, чи не час.
  const preload = cfg.preload ? new Preloader(client, { index, links, log }) : null;
  if (preload) setInterval(() => preload.tick(), 1000).unref();
  const usageReport = ({ days, tools }) => usageText({ log: usageLog, saved: cfg.accessLogSave, probe: cfg.portalProbe, feedbackFile: cfg.feedbackFile, days, tools });

  // Зведення роботи сервера — лише ключу з позначкою; перевіряється на кожне звернення.
  const serverFor = (key, hooks = {}) =>
    createMcpServer({ client, index, links, compat, usageReport: access.mayReport(key) ? usageReport : null, preloadStatus: preload && (() => preload.status()), ...hooks });
  // Нагадування оновити перелік інструментів в асистенті — лише для особистих ключів. Перелік рахуємо для самого ключа: usage_report бачать не всі.
  const toolList = access.keys ? new ToolListNotice(path.join(client.dir, TOOL_LIST_FILE), { log: (m) => process.stderr.write(`[ua-legislation-mcp] ${m}\n`) }) : null;
  const listFor = async (key) => {
    try {
      return await listFingerprint(() => serverFor(key));
    } catch (err) {
      logError(`tool list fingerprint failed: ${err.stack || err.message}`);
      return null;
    }
  };
  if (toolList) {
    // Точка відліку — одразу для всіх ключів, а не з першого звернення: інакше хто повернувся б уже після зміни переліку, вважався б оновленим.
    const lists = {};
    for (const key of access.keys.activeIds) {
      const list = await listFor(key);
      if (list) lists[key] = list;
    }
    toolList.seed(lists);
  }

  // Службові проби клієнтів, яких сервер не підтримує: ChatGPT перед кожним підключенням надсилає server/discover,
  // отримує 400 і переходить до звичайного initialize. Це не збій — у журналі «unsupported», а не «error».
  const PROBE_METHODS = new Set(['server/discover']);

  // CORS вимкнено за замовчуванням: інакше будь-яка вебсторінка могла б звертатися до локального сервера.
  const corsOrigin = (process.env.RADA_CORS_ORIGIN || '').trim();

  const httpServer = http.createServer(async (req, res) => {
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID');
      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS' && corsOrigin) {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/health') {
      sendJson(res, 200, { ok: true, name: 'ua-legislation-mcp', version: VERSION, usage: client.usageInfo(), queue: client.queueLength() });
      return;
    }
    const started = Date.now();
    const verdict = access.check(req, pathname);
    if (!verdict.ok) {
      // Без пояснень і без WWW-Authenticate: на 401 клієнти Claude і ChatGPT запускають OAuth.
      if (pathname === '/mcp' || pathname.startsWith('/mcp/')) writeAccess({ key: null, status: 404, result: 'denied' });
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const entry = { key: verdict.key, method: req.method, tool: undefined, ms: 0, status: 0, result: 'ok' };
    let toolResult = null;
    let toolStats = null;
    const portalErrors = {}; // заповнює RadaClient під час звернення
    let closed = false;
    let reminder = null; // рядок «оновіть перелік», доданий до цієї відповіді
    let listTaken = null; // tools/list: який перелік віддаємо і чий це запит
    res.once('close', () => {
      closed = true;
      entry.ms = Date.now() - started;
      if (!res.writableFinished) {
        // З'єднання закрилося, а відповідь не дописано (клієнт чи проксі не дочекалися, обрив) — це не «ok».
        entry.status = res.headersSent ? res.statusCode : 0;
        entry.result = 'aborted';
        logError(`response not finished: ${entry.method}${entry.tool ? ` ${entry.tool}` : ''}, ${entry.ms} ms, headers ${res.headersSent ? 'sent' : 'not sent'}`);
        reminder?.undo();
        reminder = null;
      } else {
        entry.status = res.statusCode;
        // Виклик інструмента, про який onToolResult не сказав нічого, до інструмента не дійшов: SDK відхилив його сам (бракує параметра, хибний тип,
        // немає такого інструмента) — з кодом 200, але це помилка, а не «ok».
        const refused = entry.method === 'tools/call' && res.statusCode === 200 && !toolResult;
        entry.result = toolResult || (refused ? 'error' : res.statusCode < 400 ? 'ok' : res.statusCode < 500 && PROBE_METHODS.has(entry.method) ? 'unsupported' : 'error');
      }
      if (listTaken?.list && entry.result === 'ok') toolList.taken(verdict.key, listTaken.families, listTaken.list);
      if (reminder) entry.reminded = true;
      if (toolStats) entry.stats = toolStats;
      if (Object.keys(portalErrors).length) entry.portalErrors = portalErrors;
      writeAccess(entry);
    });
    if (req.method !== 'POST') {
      sendJson(res, 405, {
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'MCP-сервер працює. Цю адресу вставляють у клієнт MCP (ChatGPT, claude.ai тощо), а не відкривають у браузері. / MCP server is running; add this URL to an MCP client (POST only).',
        },
        id: null,
      });
      return;
    }
    let body;
    try {
      const raw = await readBody(req);
      if (raw === null) {
        sendJson(res, 413, {
          jsonrpc: '2.0',
          error: { code: -32600, message: `Запит завеликий (понад ${BODY_LIMIT_MB} МБ). Передайте текст частинами — наприклад, по розділах. / Request too large.` },
          id: null,
        });
        return;
      }
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      return;
    }
    const first = Array.isArray(body) ? body[0] : body;
    if (first && typeof first.method === 'string') entry.method = first.method;
    // Назви з запиту — без керівних символів: інакше вони могли б підробити рядки зведення (`report`) у терміналі.
    const plain = (s) => s.replace(/\p{Cc}/gu, '').slice(0, 64);
    if (first?.method === 'tools/call' && typeof first.params?.name === 'string') entry.tool = plain(first.params.name);
    // Який помічник підключається (Claude, ChatGPT …) — лише назва клієнта з initialize.
    if (first?.method === 'initialize' && typeof first.params?.clientInfo?.name === 'string') entry.client = plain(first.params.clientInfo.name);
    try {
      const personal = toolList && access.isPersonal(verdict.key);
      if (personal && first?.method === 'initialize') toolList.connected(verdict.key, entry.client);
      const families = personal ? toolList.families(verdict.key) : [];
      if (personal && (Array.isArray(body) ? body : [body]).some((m) => m?.method === 'tools/list')) listTaken = { families, list: await listFor(verdict.key) };
      const server = serverFor(verdict.key, {
        onToolResult: ({ result, stats }) => {
          toolResult = result;
          toolStats = stats || null;
        },
        // Лише коли певні, який це асистент; поки рахували, з'єднання могло закритися — тоді рядка ніхто не побачить.
        notice:
          families.length === 1
            ? async () => {
                const list = await listFor(verdict.key);
                if (!list || closed) return null;
                const claimed = toolList.claim(verdict.key, families[0], list);
                reminder ??= claimed;
                return claimed?.text ?? null;
              }
            : null,
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      // Запити до порталу під час цього звернення — від імені ключа: квота і черга по колу між ключами.
      await runWithKey(verdict.key, async () => {
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
      }, { portalErrors });
    } catch (err) {
      logError(`request failed: ${entry.method}${entry.tool ? ` ${entry.tool}` : ''}: ${err.stack || err.message}`);
      if (!res.headersSent) sendJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  });

  httpServer.listen(port, host, () => {
    const addr = httpServer.address();
    // Секрет і ключі в журнал не виводяться: журнали (docker logs тощо) читають не лише ті, хто знає секрет.
    const base = `http://${host === '0.0.0.0' ? 'localhost' : host}:${addr.port}`;
    // Методики органу: при старті показуємо, що знайдено, і чому щось пропущено (журнал контейнера).
    const guidesAtStart = loadExtraGuides(cfg.guidesDir, { log: (m) => process.stderr.write(`[ua-legislation-mcp] ${m}\n`) })
      .map((g) => g.topic)
      .join(', ');
    const tail = keysFile && secret ? '/mcp/<ключ або секрет>' : keysFile ? '/mcp/<ключ>' : secret ? '/mcp/<секрет>' : '/mcp';
    process.stderr.write(
      `ua-legislation-mcp ${VERSION}: HTTP-сервер запущено.\n` +
        `  MCP: ${base}${tail}\n` +
        (secret ? `  Секрет — значення ${args.secret ? '--secret' : 'RADA_MCP_SECRET'}; у журнал не виводиться.\n` : '') +
        (keysFile ? `  Особисті ключі — з файлу ${keysFile} (активних: ${access.keys.activeCount}); файл перечитується без перезапуску.\n` : '') +
        (keysFile ? `  Квота на ключ за добу: ${cfg.keyDailyLimit ? `${cfg.keyDailyLimit} запитів до порталу` : 'не задано'} (власна — keys limit <номер> <N>).\n` : '') +
        (cfg.guidesDir ? `  Методики органу (get_guide) з теки ${cfg.guidesDir}: ${guidesAtStart || 'немає'}; файли читаються без перезапуску.\n` : '') +
        (cfg.accessLogSave ? `  Журнал звернень зберігається 35 днів у файлі ${path.join(client.dir, USAGE_LOG_FILE)}.\n` : '') +
        (cfg.portalProbe ? '  Проба порталу Ради: раз на годину, якщо за цю годину не було запиту картки чи тексту акта.\n' : '') +
        (preload ? '  Запас текстів найуживаніших актів: збирається потроху щовечора, 21:00–24:00 за Києвом; стан — у service_status.\n' : '') +
        `  Стан: ${base}/health\n` +
        (access.open ? '  Порада: для публічної адреси (тунель, сервер) задайте --secret, щоб ніхто інший не користувався вашим підключенням.\n' : ''),
    );
  });

  const shutdown = () => {
    usageLog?.flush();
    httpServer.close(() => {
      usageLog?.flush();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (args.check) await runCheck();
else if (args.http) await runHttp();
else await runStdio();
