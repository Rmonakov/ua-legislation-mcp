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
import { logLines, startHttp as startHttpServer, waitFor } from './http-server.js';
import { addKey } from '../src/keys.js';
import { COMMENT_MAX, feedbackRecord, readFeedback, sanitizeComment, writeFeedback } from '../src/feedback.js';
import { statsOf } from '../src/usage-stats.js';
import { USAGE_LOG_FILE, UsageLog, buildReport, parseAccessLog, parseLostAt, usageText } from '../src/usage-report.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-feedback-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
const env = (dir, extra = {}) => {
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, RADA_FEEDBACK_FILE: _f, ...rest } = process.env;
  return { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir, ...extra };
};
const text = (r) => r.content.map((c) => c.text).join('\n');

async function startHttp(extraEnv) {
  return startHttpServer({ env: env(newDir(), extraEnv) });
}

function runCli(args, { input = null, extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: env(newDir(), extraEnv) });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => resolve({ code, stdout, stderr })); // не 'exit': тоді вивід ще не дочитано
    if (input !== null) p.stdin.end(input);
    else p.stdin.end();
  });
}

test('sanitizeComment: довгі цитати прибрано, короткі лишаються, довжина обмежена', () => {
  assert.equal(sanitizeComment('  не той   пункт\nу «Порядку»  '), 'не той пункт у «Порядку»');
  assert.equal(
    sanitizeComment('сервер не знайшов «суб\'єкти господарювання подають звіт до 1 числа місяця, наступного за звітним» у пункті 5'),
    'сервер не знайшов «…» у пункті 5',
  );
  assert.equal(sanitizeComment('цитата "раз два три чотири п\'ять шість сім" прибрана'), 'цитата «…» прибрана');
  assert.equal(sanitizeComment('термін “оператор”'), 'термін “оператор”');
  // Вкладені «ялинки»: довга зовнішня цитата прибирається цілком, навіть якщо внутрішні — короткі.
  assert.equal(
    sanitizeComment('пропущено «у пункті 5 Порядку «Про реєстр» слова «до 1 числа» замінити словами «до 15 числа»» — це головне'),
    'пропущено «…» — це головне',
  );
  assert.equal(sanitizeComment('не той «пункт «5»»'), 'не той «пункт «5»»', 'коротка вкладена — лишається');
  assert.equal(sanitizeComment('обірвано «один два три чотири п\'ять шість сім вісім'), 'обірвано «…»', 'незакрита довга цитата');
  assert.equal(sanitizeComment('рядок\u001b[2Kпідробка\u0007'), 'рядок [2Kпідробка', 'керівні символи прибрано');
  const long = sanitizeComment('а'.repeat(COMMENT_MAX + 50));
  assert.equal(long.length, COMMENT_MAX);
  assert.ok(long.endsWith('…'));
  assert.equal(sanitizeComment(undefined), '');
});

test('feedbackRecord: виправлення без повторів, «нічого» поруч з іншими відкидається', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const r = feedbackRecord({ scenario: 'conclusion', useful: 'partly', fixes: ['none', 'wrong_act', 'wrong_act'], comment: '  ок  ' }, { key: 'k2', version: '9.9.9', now });
  assert.deepEqual(r, { time: '2026-12-12T10:00:00.000Z', version: '9.9.9', key: 'k2', scenario: 'conclusion', useful: 'partly', fixes: ['wrong_act'], comment: 'ок' });
  const n = feedbackRecord({ scenario: 'draft', useful: 'yes', fixes: ['none'], time_saved: 'under_30m' }, { now });
  assert.deepEqual(n.fixes, ['none']);
  assert.equal(n.time_saved, 'under_30m');
  assert.equal('comment' in n, false);
  assert.equal(n.key, null);
});

test('writeFeedback / readFeedback: рядки JSON, тека створюється, пошкоджені рядки пропускаються', () => {
  const file = path.join(newDir(), 'sub', 'feedback.jsonl');
  assert.deepEqual(readFeedback(file), [], 'файлу ще немає — порожньо');
  writeFeedback(file, { time: '2026-12-12T10:00:00.000Z', scenario: 'question', useful: 'yes', fixes: ['none'] });
  fs.appendFileSync(file, 'не json\n{"time":"x"}\n');
  writeFeedback(file, { time: '2026-12-12T11:00:00.000Z', scenario: 'draft', useful: 'no', fixes: ['format'] });
  const list = readFeedback(file);
  assert.deepEqual(list.map((r) => r.scenario), ['question', 'draft']);
});

test('statsOf: лише лічильники, без тексту; помилка інструмента — лише розміри; ніколи не кидає', () => {
  const cr = statsOf(
    'check_references',
    { text: 'абв' },
    {
      content: [{ type: 'text', text: 'звіт' }],
      structuredContent: {
        mentions: 5,
        acts: 2,
        unresolved: [{ mention: 'x' }],
        skipped: [{ nreg: '1', reason: 'time' }],
        summary: { acts: { problems: 1, unchecked: 1 }, elements: { missing: 2, unchecked: 0 }, quotes: { total: 3, problems: 1, unchecked: 1 }, unresolved: 1 },
      },
    },
  );
  // acts.problems (1) містить неперевірену згадку (acts.unchecked 1) — у problems вона не рахується.
  assert.deepEqual(cr, { in: 3, out: 4, mentions: 5, acts: 2, problems: 3, unchecked: 2, unresolved: 1, quotes: 3, retry: 1 });

  const ef = statsOf('check_amendment_effects', { text: 'абвг' }, { content: [], structuredContent: { targets: 4, hits: 3, selfHits: 2, notChecked: 1, stopReason: 'limit', acts: [] } });
  assert.deepEqual(ef, { in: 4, out: 0, targets: 4, hits: 3, selfHits: 2, notChecked: 1, stopped: 1 });
  const cp = statsOf('check_project', { text: 'абв', table: 'гд' }, { content: [{ type: 'text', text: 'звіт' }], structuredContent: { counts: { fix: 5, self: 2, clean: 1, total: 6, unparsed: 1, mentions: 3 }, incomplete: ['не все'], tableGiven: true } });
  assert.deepEqual(cp, { in: 5, out: 4, instructions: 6, fix: 5, self: 2, clean: 1, unrecognized: 1, mentions: 3, retry: 1, table: 1 });
  // Зміни, яких розбір не показав, — теж «не розібрано».
  const missed = statsOf('check_project', { text: 'а' }, { content: [], structuredContent: { counts: { total: 6, unparsed: 1, missed: 2 } } });
  assert.deepEqual([missed.instructions, missed.unrecognized], [8, 3]);
  const mt = statsOf('make_comparison_table', { text: 'аб' }, { content: [], structuredContent: { total: 7, applied: 5, notMade: [{}], unplaced: [{}, {}], blocks: [] } });
  assert.deepEqual(mt, { in: 2, out: 0, instructions: 7, applied: 5, notMade: 1, unplaced: 2 });

  const ca = statsOf('check_amendments', { text: 'аа', table: 'ббб' }, { content: [], structuredContent: { total: 10, ok: 6, errors: 1, warnings: 1, unrecognizedCount: 2, notChecked: 0, table: { blocks: [] } } });
  assert.deepEqual(ca, { in: 5, out: 0, instructions: 10, ok: 6, errors: 1, warnings: 1, unrecognized: 2, notChecked: 0, table: 1 });

  const dr = statsOf('draft_amendments', { nreg: '1', changes: [{ element: 'пункт 1', text: 'абв' }, { element: 'пункт 2', text: '' }] }, { content: [], structuredContent: { items: [{ verified: true }, { verified: false, problem: 'x' }] } });
  assert.deepEqual(dr, { in: 3, out: 0, elements: 2, verified: 1, problems: 1, failed: 0 });

  assert.deepEqual(statsOf('search_acts', { query: 'q' }, { content: [{ type: 'text', text: 'Знайдено (3):\n…' }] }), { out: 15, found: 3 });
  assert.equal(statsOf('search_acts', {}, { content: [{ type: 'text', text: 'Акта … не знайдено.\nНайближчі за частиною слів (2) — перевірте' }] }).partial, 1);
  assert.equal(statsOf('search_acts', {}, { content: [{ type: 'text', text: 'За запитом «q» у назвах актів нічого не знайдено.' }] }).found, 0);

  assert.deepEqual(statsOf('check_amendments', { text: 'аа' }, { content: [{ type: 'text', text: 'Помилка' }], isError: true, structuredContent: { total: 1 } }), { in: 2, out: 7 });
  assert.deepEqual(statsOf('get_act_card', { nreg: '1315-18' }, { content: [{ type: 'text', text: 'картка' }] }), { out: 6 });
  // Дивна відповідь не ламає журнал.
  assert.equal(statsOf('check_references', {}, { content: [], structuredContent: { get summary() { throw new Error('x'); } } }), null);
});

test('buildReport: ключі, сесії, повтори, що знаходять перевірки, відгуки', () => {
  const at = (h, m = 0) => `2026-12-10T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
  const lines = [
    'service-1  | ' + JSON.stringify({ time: at(9), key: 'k1', method: 'initialize', ms: 3, status: 200, result: 'ok', client: 'claude-ai' }),
    JSON.stringify({ time: at(9, 1), key: 'k1', method: 'tools/call', tool: 'get_guide', ms: 5, status: 200, result: 'ok', stats: { out: 100 } }),
    JSON.stringify({ time: at(9, 2), key: 'k1', method: 'tools/call', tool: 'check_references', ms: 12000, status: 200, result: 'ok', stats: { in: 500, out: 900, mentions: 6, acts: 2, problems: 1, unchecked: 0, unresolved: 0, quotes: 0, retry: 1 } }),
    JSON.stringify({ time: at(9, 4), key: 'k1', method: 'tools/call', tool: 'check_references', ms: 3000, status: 200, result: 'ok', stats: { in: 500, out: 900, mentions: 6, acts: 2, problems: 1, unchecked: 0, unresolved: 0, quotes: 0, retry: 0 } }),
    JSON.stringify({ time: at(9, 10), key: 'k1', method: 'tools/call', tool: 'check_references', ms: 3000, status: 200, result: 'ok', stats: { in: 480, out: 800, mentions: 6, acts: 2, problems: 0, unchecked: 0, unresolved: 0, quotes: 0, retry: 0 } }),
    JSON.stringify({ time: at(9, 20), key: 'k1', method: 'tools/call', tool: 'check_amendments', ms: 20000, status: 200, result: 'ok', stats: { in: 2000, out: 3000, instructions: 10, ok: 6, errors: 1, warnings: 1, unrecognized: 2, notChecked: 0, table: 1 } }),
    'stderr: щось у журналі контейнера',
    JSON.stringify({ time: at(14), key: 'k2', method: 'initialize', ms: 3, status: 200, result: 'ok', client: 'openai-mcp' }),
    JSON.stringify({ time: at(14, 1), key: 'k2', method: 'tools/call', tool: 'search_acts', ms: 200, status: 200, result: 'ok', stats: { out: 50, found: 0 } }),
    JSON.stringify({ time: at(14, 2), key: 'k2', method: 'tools/call', tool: 'search_acts', ms: 200, status: 200, result: 'ok', stats: { out: 50, found: 0, partial: 1 } }),
    JSON.stringify({ time: at(14, 3), key: 'k2', method: 'tools/call', tool: 'get_act_text', ms: 900, status: 200, result: 'aborted' }),
    JSON.stringify({ time: at(15), key: null, status: 404, result: 'denied' }),
    // Поза періодом — не враховується.
    JSON.stringify({ time: '2026-11-01T10:00:00.000Z', key: 'k9', method: 'tools/call', tool: 'get_act_card', ms: 5, status: 200, result: 'ok' }),
  ];
  const entries = parseAccessLog(lines.join('\n'));
  assert.equal(entries.length, 12, 'рядок без JSON пропущено, префікс docker compose — ні');
  const feedback = [
    { time: at(10), key: 'k1', scenario: 'conclusion', useful: 'partly', fixes: ['missed_issue', 'extra_issue'], time_saved: 'under_30m', comment: 'забагато дрібних зауважень' },
    { time: at(16), key: 'k2', scenario: 'question', useful: 'no', fixes: ['wrong_act'] },
    { time: '2026-11-01T10:00:00.000Z', key: 'k9', scenario: 'draft', useful: 'yes', fixes: ['none'] },
  ];
  const rep = buildReport({ entries, feedback, days: 7, now: new Date('2026-12-12T12:00:00Z') });
  assert.match(rep, /^Зведення роботи сервера за 05\.12\.2026 – 12\.12\.2026 \(днів: 7\)/);
  assert.match(rep, /Ключів з роботою: 2\. Звернень до інструментів: 8 \(помилок 0, обривів 1\)\. Відмов у доступі: 1\./);
  assert.match(rep, /Помічники \(підключень\): claude-ai — 1; openai-mcp — 1/);
  assert.match(rep, /  k1: 5; 1; 10\.12\.2026/);
  assert.match(rep, /  k2: 3; 1; 10\.12\.2026/);
  assert.match(rep, /  check_references: 3; 0; 6,0 с/);
  assert.match(rep, /  get_act_text: 1; 1; 0,9 с/);
  assert.match(rep, /Робочі сесії \(виклики одного ключа з перервами до 30 хв\): 2; у середньому викликів — 4,0/);
  assert.match(rep, /• get_guide → check_references → check_amendments — 1/);
  assert.match(rep, /Повторні перевірки тим самим ключем протягом 15 хв: з тим самим обсягом тексту 1 \(check_references 1\); зі зміненим текстом 1 \(check_references 1\)\./);
  assert.match(rep, /check_references: викликів 3; згадок актів 18; з проблемами 2; з неперевіреним 0; не встигли перевірити все \(просив повторити\) 1/);
  assert.match(rep, /check_amendments: викликів 1 \(з таблицею 1\); інструкцій змін 10: можна застосувати 6 \(60%\), помилок 1, «перевірте» 1, не розпізнано 2 \(20%\), не перевірено 0/);
  assert.match(rep, /search_acts: пошуків 2; нічого не знайдено 1; лише частковий збіг 1/);
  assert.match(rep, /Відгуки: 2 \(допомогло: частково — 1, ні — 1\)/);
  assert.match(rep, /Що робили: висновок на чужий проєкт акта — 1; питання щодо законодавства — 1/);
  assert.match(rep, /Що виправляли: не той акт — 1; пропущено зауваження чи проблему — 1; зайві чи слабкі зауваження — 1/);
  assert.match(rep, /Зекономлено \(за словами людей\): до 30 хв — 1/);
  assert.match(rep, /• 10\.12 k1, висновок на чужий проєкт акта, допомогло: частково — забагато дрібних зауважень/);
  assert.doesNotMatch(rep, /k9/);

  assert.match(buildReport({ entries: [], feedback: null, now: new Date('2026-12-12T12:00:00Z') }), /Звернень до інструментів за цей період немає\.\n\nВідгуки: файл відгуків не задано/);
  assert.match(buildReport({ entries, feedback: [], now: new Date('2026-12-12T12:00:00Z') }), /Відгуки: за цей період немає\./);

  // Значення з журналу не керують терміналом і не підробляють рядків звіту.
  const evil = parseAccessLog(JSON.stringify({ time: at(11), key: 'k3', method: 'initialize', result: 'ok', client: 'x\u001b[2J\nКлючів з роботою: 99' }));
  const shown = buildReport({ entries: evil, feedback: [{ time: at(11), key: 'k3', scenario: 'other', useful: 'yes', fixes: ['none'], comment: 'a\u001b[31mb' }], now: new Date('2026-12-12T12:00:00Z') });
  assert.ok(!/\p{Cc}/u.test(shown.replace(/\n/g, '')), 'керівних символів немає');
  assert.doesNotMatch(shown, /^Ключів з роботою: 99/m);
});

test('buildReport: check_project — скільки змін перевірено, що знайдено і чи просив повторити', () => {
  const call = (min, stats) => JSON.stringify({ time: `2026-12-10T09:${min}:00.000Z`, key: 'k1', method: 'tools/call', tool: 'check_project', ms: 20000, status: 200, result: 'ok', stats });
  const stats = { in: 2000, out: 3000, instructions: 10, fix: 4, self: 3, clean: 5, unrecognized: 2, mentions: 6, retry: 1, table: 1 };
  const entries = parseAccessLog([call('10', stats), call('12', { ...stats, retry: 0 })].join('\n'));
  const rep = buildReport({ entries, feedback: [], days: 7, now: new Date('2026-12-12T12:00:00Z') });
  assert.match(rep, /check_project: викликів 2 \(з таблицею 2\); змін 20: без зауважень 10 \(50%\), не розібрано 4 \(20%\); «виправити» 8, «перевірити самостійно» 6; не встигли перевірити все \(просив повторити\) 1/);
  assert.match(rep, /з тим самим обсягом тексту 1 \(check_project 1\)/);
});

test('buildReport: тривалість сесії — від початку першого виклику до кінця останнього (час у журналі — кінець виклику)', () => {
  const entries = parseAccessLog(
    [
      { time: '2026-12-10T09:01:00.000Z', key: 'k1', method: 'tools/call', tool: 'check_references', ms: 60_000, result: 'ok' },
      { time: '2026-12-10T09:05:00.000Z', key: 'k1', method: 'tools/call', tool: 'get_act_card', ms: 1000, result: 'ok' },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n'),
  );
  const rep = buildReport({ entries, feedback: null, now: new Date('2026-12-12T12:00:00Z') });
  assert.match(rep, /Робочі сесії .*: 1; у середньому викликів — 2,0, тривалість — 5 хв\./);
});

test('HTTP: без RADA_FEEDBACK_FILE інструмента відгуку немає', async () => {
  const file = path.join(newDir(), 'keys.json');
  const a = addKey(file, 'A');
  const r = await startHttp({ RADA_KEYS_FILE: file });
  try {
    const client = new Client({ name: 'test-nofeedback', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${a.key}`)));
    const { tools } = await client.listTools();
    assert.equal(tools.some((t) => t.name === 'send_feedback'), false);
    assert.doesNotMatch(client.getInstructions() || '', /send_feedback/);
    await client.close();
  } finally {
    await r.stop();
  }
});

test('HTTP: відгук записується з номером ключа; журнал — назва клієнта й лічильники; report зводить обидва', async () => {
  const dir = newDir();
  const keys = path.join(dir, 'keys.json');
  const feedbackFile = path.join(dir, 'fb', 'feedback.jsonl');
  const a = addKey(keys, 'A');
  const r = await startHttp({ RADA_KEYS_FILE: keys, RADA_FEEDBACK_FILE: feedbackFile });
  try {
    const client = new Client({ name: 'test-feedback', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${a.key}`)));
    assert.match(client.getInstructions() || '', /send_feedback/);
    assert.match(client.getInstructions() || '', /лише після її згоди/);
    const { tools } = await client.listTools();
    const fb = tools.find((t) => t.name === 'send_feedback');
    assert.ok(fb, 'інструмент є');
    assert.equal(fb.annotations?.readOnlyHint, false, 'записує — клієнт може спитати згоди');
    assert.equal(fb.annotations?.openWorldHint, false);

    const projectText = 'Відповідно до частини першої статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» і статті 99 Закону України «Про стандартизацію».';
    const cr = await client.callTool({ name: 'check_references', arguments: { text: projectText } });
    assert.notEqual(cr.isError, true);

    const res = await client.callTool({
      name: 'send_feedback',
      arguments: {
        scenario: 'conclusion',
        useful: 'partly',
        fixes: ['missed_issue', 'format'],
        time_saved: '30m_2h',
        comment: 'бракувало звірки з «Законом України про стандартизацію в редакції від двадцять восьмого серпня»',
      },
    });
    assert.notEqual(res.isError, true);
    assert.match(text(res), /^Відгук записано/);
    assert.match(text(res), /Що виправляли: пропущено зауваження чи проблему; незручна форма результату\./);
    const saved = readFeedback(feedbackFile);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].key, 'k1');
    assert.equal(saved[0].scenario, 'conclusion');
    assert.deepEqual(saved[0].fixes, ['missed_issue', 'format']);
    assert.equal(saved[0].comment, 'бракувало звірки з «…»', 'довгу цитату прибрано');
    assert.ok(!fs.readFileSync(feedbackFile, 'utf8').includes(a.key), 'ключа у файлі відгуків немає');

    const tooLong = await client.callTool({ name: 'send_feedback', arguments: { scenario: 'other', useful: 'yes', fixes: ['none'], comment: 'а'.repeat(COMMENT_MAX + 1) } });
    assert.equal(tooLong.isError, true, 'задовгий коментар — помилка, асистент має скоротити');
    assert.equal(readFeedback(feedbackFile).length, 1);
    await client.close();

    // Рядок сервер пише після відповіді, тож порядок рядків не гарантовано: чекаємо на всі, про які йдеться нижче.
    const kinds = () => logLines(r).map((l) => l.tool || l.method).filter((k) => ['initialize', 'check_references', 'send_feedback'].includes(k));
    await waitFor(() => kinds().length === 4, 'підключення, перевірка й два відгуки в журналі');
    const log = logLines(r);
    const init = log.find((l) => l.method === 'initialize');
    assert.equal(init.client, 'test-feedback');
    const crLine = log.find((l) => l.tool === 'check_references');
    assert.equal(crLine.result, 'ok');
    assert.equal(crLine.stats.in, projectText.length);
    assert.equal(crLine.stats.mentions, 2);
    assert.ok(crLine.stats.problems >= 1, 'статті 99 немає');
    assert.ok(!r.out.stdout.includes('стандартизацію'), 'тексту документа в журналі немає');
    assert.ok(!r.out.stdout.includes(a.key), 'ключа в журналі немає');

    const viaFile = path.join(dir, 'access.log');
    fs.writeFileSync(viaFile, r.out.stdout);
    const rep = await runCli(['report', '--days', '1', '--feedback', feedbackFile, viaFile]);
    assert.equal(rep.code, 0, rep.stderr);
    assert.match(rep.stdout, /Ключів з роботою: 1\./);
    assert.match(rep.stdout, /Помічники \(підключень\): test-feedback — 1/);
    assert.match(rep.stdout, /check_references: викликів 1; згадок актів 2; з проблемами 1/);
    assert.match(rep.stdout, /Відгуки: 1 \(допомогло: частково — 1\)/);
    assert.match(rep.stdout, /Зекономлено \(за словами людей\): від 30 хв до 2 год — 1/);

    const viaPipe = await runCli(['report'], { input: r.out.stdout, extraEnv: { RADA_FEEDBACK_FILE: feedbackFile } });
    assert.equal(viaPipe.code, 0, viaPipe.stderr);
    assert.match(viaPipe.stdout, /Відгуки: 1/, 'файл відгуків — і зі змінної середовища');

    const bad = await runCli(['report', '--days', 'тиждень', viaFile]);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /кількість днів має бути цілим числом/);
    const unknown = await runCli(['report', '--week', viaFile]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /невідомий параметр «--week»/);
    const noFb = await runCli(['report', viaFile, '--feedback']);
    assert.equal(noFb.code, 1);
    assert.match(noFb.stderr, /після --feedback потрібен шлях/);
  } finally {
    await r.stop();
  }
});

test('HTTP: відгук не вдалося записати — зрозуміла помилка без шляху до файлу на сервері', async () => {
  const dir = newDir();
  const keys = path.join(dir, 'keys.json');
  // Шлях до відгуків — тека, а не файл: запис неможливий.
  const feedbackFile = path.join(dir, 'feedback-dir');
  fs.mkdirSync(feedbackFile);
  const a = addKey(keys, 'A');
  const r = await startHttp({ RADA_KEYS_FILE: keys, RADA_FEEDBACK_FILE: feedbackFile });
  try {
    const client = new Client({ name: 'test-feedback-fail', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${a.key}`)));
    const res = await client.callTool({ name: 'send_feedback', arguments: { scenario: 'other', useful: 'yes', fixes: ['none'] } });
    assert.equal(res.isError, true);
    assert.match(text(res), /^Відгук не записано: помилка запису на сервері\. Скажіть про це адміністраторові сервера\.$/);
    assert.ok(!text(res).includes('feedback-dir'), 'шляху на сервері у відповіді немає');
    await client.close();
    await waitFor(() => r.out.stderr.includes('feedback not written'), 'подробиці — у журналі сервера');
  } finally {
    await r.stop();
  }
});

// ─── Журнал у файлі й зведення для інструмента (задача 218) ────────────────

const T0 = Date.parse('2026-12-20T12:00:00Z');
const DAY = 86_400_000;
const linesOf = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('журнал у файлі: записи, старші за 35 днів, видаляються — при запуску і далі щодня', () => {
  const file = path.join(newDir(), USAGE_LOG_FILE);
  const rec = (daysAgo, tool) => `${JSON.stringify({ time: new Date(T0 - daysAgo * DAY).toISOString(), key: 'k1', method: 'tools/call', tool, ms: 1, status: 200, result: 'ok' })}\n`;
  // Останній рядок обірвано (процес зупинили посеред запису): наступний запис не має з ним злипнутися.
  fs.writeFileSync(file, `${rec(36, 'old')}${rec(34.5, 'mid')}${rec(1, 'fresh')}{"time":"2026-12`);
  let now = T0;
  const log = new UsageLog(file, { now: () => now });
  log.add({ time: new Date(now).toISOString(), key: 'k1', method: 'tools/call', tool: 'new', ms: 1, status: 200, result: 'ok' });
  assert.deepEqual(linesOf(file).map((l) => l.tool), ['mid', 'fresh', 'new']);
  now += 1.1 * DAY;
  log.tick();
  assert.deepEqual(linesOf(file).map((l) => l.tool), ['fresh', 'new'], 'і без перезапуску');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [USAGE_LOG_FILE], 'тимчасових файлів не лишилося');
  assert.deepEqual(log.read().entries.map((e) => e.tool), ['fresh', 'new']);
  // Назва методу — з запиту клієнта: довгий текст під її виглядом у файл цілком не потрапляє.
  log.add({ time: new Date(now).toISOString(), key: 'k1', method: 'а'.repeat(5000), result: 'error' });
  assert.equal(linesOf(file).at(-1).method.length, 64);
});

test('журнал у файлі: відмови в доступі зводяться в один запис на хвилину — чужі запити не роздувають файл', () => {
  const file = path.join(newDir(), USAGE_LOG_FILE);
  let now = T0;
  const log = new UsageLog(file, { now: () => now });
  const denied = () => log.add({ time: new Date(now).toISOString(), key: null, status: 404, result: 'denied' });
  for (let i = 0; i < 500; i++) denied();
  now += 61_000;
  log.tick();
  denied();
  const entries = log.read().entries;
  assert.equal(entries.length, 2);
  assert.match(buildReport({ entries: [...entries, ...parseAccessLog(JSON.stringify({ time: new Date(T0).toISOString(), key: 'k1', method: 'tools/call', tool: 'x', result: 'ok' }))], now: new Date(now) }), /Відмов у доступі: 501\./);
});

test('журнал у файлі: помилка запису — одне повідомлення в журнал сервера, без винятку; у зведенні сказано, що воно неповне', () => {
  const file = path.join(newDir(), USAGE_LOG_FILE);
  fs.mkdirSync(file); // на місці файлу — тека: запис неможливий
  const said = [];
  const log = new UsageLog(file, { log: (m) => said.push(m) });
  const entry = { time: new Date().toISOString(), key: 'k1', method: 'tools/call', tool: 'x', ms: 1, status: 200, result: 'ok' };
  for (let i = 0; i < 3; i++) log.add(entry);
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /журнал звернень не записано/i);
  const t = usageText({ log, saved: true, probe: false, feedbackFile: '', days: 7, tools: [] });
  assert.match(t, /Журнал звернень прочитати не вдалося/);
  assert.match(t, /Портал Ради: про збої нічого не відомо — журнал прочитати не вдалося/);
  assert.match(t, /Частину записів зберегти не вдалося \(востаннє — /);
  assert.ok(!t.includes(path.dirname(file)), 'шляху на сервері у відповіді немає');
  fs.rmdirSync(file);
  log.add(entry);
  assert.equal(log.read().entries.length, 1, 'запис відновився сам');
  // Перезапуск сервера застереження не стирає.
  const after = usageText({ log: new UsageLog(file), saved: true, probe: false, feedbackFile: '', days: 7, tools: ['x'] });
  assert.match(after, /Частину записів зберегти не вдалося \(востаннє — .+\), тож зведення неповне/);
  assert.equal(fs.readFileSync(file, 'utf8').split('"lost"').length, 2, 'одна позначка');
  const raw = fs.readFileSync(file, 'utf8');
  assert.match(buildReport({ entries: parseAccessLog(raw), lostAt: parseLostAt(raw) }), /тож зведення неповне/, 'і в команді report');
});

test('зведення для інструмента: без підписів, коментарів, назв помічників і чужих слів замість назв', () => {
  const dir = newDir();
  const file = path.join(dir, USAGE_LOG_FILE);
  const feedbackFile = path.join(dir, 'fb.jsonl');
  const now = new Date(T0);
  const at = new Date(T0 - 3_600_000).toISOString();
  const call = (key, tool) => ({ time: at, key, method: 'tools/call', tool, ms: 10, status: 200, result: 'ok' });
  const recs = [
    { time: at, key: 'k1', method: 'initialize', result: 'ok', client: 'помічник Петренка' },
    call('k1', 'get_act_text'), call('Петренко', 'get_act_text'), call('Іваненко', 'get_act_text'), call('secret', 'get_act_text'), call('k1', 'текст_запиту'),
  ];
  fs.writeFileSync(file, recs.map((r) => `${JSON.stringify(r)}\n`).join(''));
  fs.writeFileSync(feedbackFile, `${JSON.stringify({ time: at, key: 'k1', scenario: 'Петренко', useful: 'Петренко', fixes: ['Петренко', 'format'], comment: 'Петренко' })}\n`);
  const t = usageText({ log: new UsageLog(file, { now: () => T0 }), saved: true, probe: true, feedbackFile, days: 7, tools: ['get_act_text'], now });
  assert.doesNotMatch(t, /Петренк|Іваненк|текст_запиту|Помічники|Коментар/);
  assert.match(t, /Ключів з роботою: 4\./, 'приховані номери не зливаються в один');
  assert.match(t, /^ {2}інший ключ 1: 1; /m);
  assert.match(t, /^ {2}secret: 1; /m);
  assert.match(t, /^ {2}невідомий інструмент: 1; /m);
  assert.match(t, /Відгуки: 1 \(/);
  // Команда report на самому сервері показує те саме, що й раніше.
  const cli = buildReport({ entries: parseAccessLog(fs.readFileSync(file, 'utf8')), feedback: readFeedback(feedbackFile), now });
  assert.match(cli, /Помічники \(підключень\): помічник Петренка — 1/);
  assert.doesNotMatch(cli, /не відповідав|не перевірялося/, 'проб у журналі немає — рядків про збої теж');
});

test('зведення для інструмента: журнал не зберігається — так і сказано, а не «звернень немає»', () => {
  const none = usageText({ log: null, saved: false, probe: false, feedbackFile: '', days: 7, tools: [] });
  assert.match(none, /Журнал звернень на цьому сервері не зберігається/);
  assert.match(none, /RADA_ACCESS_LOG_SAVE=on/);
  assert.doesNotMatch(none, /Звернень до інструментів за цей період немає/);
  assert.match(none, /Портал Ради: чи він відповідав, цей сервер не записує, тож про збої нічого не відомо/);
  assert.doesNotMatch(none, /не перевірялося|із запитів людей/, 'портал могли питати — просто цього не записано');
  // Журнал почали вести три дні тому — попередні дні не видаються за дні без роботи.
  const file = path.join(newDir(), USAGE_LOG_FILE);
  fs.writeFileSync(file, `${JSON.stringify({ time: new Date(T0 - 3 * DAY).toISOString(), key: 'k1', method: 'tools/call', tool: 'x', ms: 1, result: 'ok' })}\n`);
  const log = new UsageLog(file, { now: () => T0 });
  const part = (days) => usageText({ log, saved: true, probe: false, feedbackFile: '', days, tools: ['x'], now: new Date(T0) });
  assert.match(part(7), /Перше записане звернення — 17\.12\.2026 о 14:00\. Чи були звернення раніше, з журналу не видно\./);
  assert.doesNotMatch(part(2), /Перше записане/);
  // Збереження ввімкнули годину тому, питають за добу: решта доби не видається за тиху.
  fs.writeFileSync(file, `${JSON.stringify({ time: new Date(T0 - 3_600_000).toISOString(), key: 'k1', method: 'tools/call', tool: 'x', ms: 1, result: 'ok' })}\n`);
  assert.match(part(1), /Перше записане звернення — 20\.12\.2026 о 13:00/);
  // Самі відмови в доступі, без звернень, теж видно; дати — за київським часом.
  fs.writeFileSync(file, `${JSON.stringify({ time: '2026-12-20T22:30:00.000Z', key: null, status: 404, result: 'denied', count: 7 })}\n`);
  const night = usageText({ log, saved: true, probe: false, feedbackFile: '', days: 1, tools: [], now: new Date('2026-12-20T23:00:00Z') });
  assert.match(night, /^Зведення роботи сервера за 20\.12\.2026 – 21\.12\.2026 /);
  assert.match(night, /Звернень до інструментів за цей період немає\. Відмов у доступі: 7\./);
});

test('HTTP: журнал зберігається у файл поруч із кешем і переживає перезапуск; stdout — без змін; без налаштування файлу немає', async () => {
  const cache = newDir();
  const keys = path.join(newDir(), 'keys.json');
  const a = addKey(keys, 'Підпис Працівника');
  const file = path.join(cache, USAGE_LOG_FILE);
  const session = async (extra, written = (out) => out.stdout.includes('"tool":"get_act_card"')) => {
    const r = await startHttpServer({ env: env(cache, { RADA_KEYS_FILE: keys, ...extra }) });
    try {
      const c = new Client({ name: 't', version: '1.0.0' });
      await c.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${a.key}`)));
      const res = await c.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18' } });
      assert.ok(!res.isError);
      await c.close();
      await waitFor(() => written(r.out), 'виклик у журналі');
      return r.out;
    } finally {
      await r.stop();
    }
  };
  await session({});
  assert.equal(fs.existsSync(file), false, 'типово файлу немає');
  const human = () => (fs.existsSync(file) ? linesOf(file).filter((l) => 'result' in l) : []);
  // Рядок іде спершу в stdout, тоді у файл: чекаємо на обидва, бо сервер далі зупиняють.
  const first = await session({ RADA_ACCESS_LOG_SAVE: 'on' }, (out) => human().some((l) => l.tool === 'get_act_card') && human().length === logLines({ out }).length);
  assert.deepEqual(human(), first.stdout.trim().split('\n').map((l) => JSON.parse(l)), 'у файлі ті самі рядки, що в stdout');
  const n = human().length;
  // Журнал у stdout вимкнено — файл пишеться й далі.
  const second = await session({ RADA_ACCESS_LOG_SAVE: 'on', RADA_ACCESS_LOG: 'off' }, () => human().slice(n).some((l) => l.tool === 'get_act_card')); // після перезапуску — дописано
  assert.equal(second.stdout, '');
  const raw = fs.readFileSync(file, 'utf8');
  for (const s of [a.key, 'Підпис', '1315', '/mcp', '127.0.0.1']) assert.ok(!raw.includes(s), `у файлі є «${s}»`);
  // Файл читає і команда report.
  const rep = await runCli(['report', '--days', '1', file]);
  assert.equal(rep.code, 0, rep.stderr);
  assert.match(rep.stdout, /Ключів з роботою: 1\. Звернень до інструментів: 2 /);
});

test('HTTP: файл журналу недоступний — людина отримує відповідь, stdout пишеться, причина — в журналі сервера', async () => {
  const cache = newDir();
  fs.mkdirSync(path.join(cache, USAGE_LOG_FILE));
  const keys = path.join(newDir(), 'keys.json');
  const a = addKey(keys, 'A');
  const r = await startHttpServer({ env: env(cache, { RADA_KEYS_FILE: keys, RADA_ACCESS_LOG_SAVE: 'on' }) });
  try {
    const c = new Client({ name: 't', version: '1.0.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${a.key}`)));
    assert.ok(!(await c.callTool({ name: 'get_act_card', arguments: { nreg: '1315-18' } })).isError);
    await c.close();
    await waitFor(() => r.out.stdout.includes('"tool":"get_act_card"'), 'виклик у журналі');
    await waitFor(() => /журнал звернень не записано/i.test(r.out.stderr), 'причина в журналі сервера');
  } finally {
    await r.stop();
  }
});
