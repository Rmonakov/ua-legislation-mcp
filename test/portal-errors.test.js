// Помилка порталу при читанні акта (задача 188): один повтор через звичайну чергу, пояснення людині, код у журналі звернень.
// Без мережі: імітація порталу (test/fake-rada.js), збої задає fake.state.fail.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.js';
import { PortalProbe, RadaClient, RadaError } from '../src/rada-client.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore, parseLinks } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { draftAmendments } from '../src/draft-amendments.js';
import { runInBackground, runWithKey } from '../src/request-context.js';
import { USAGE_LOG_FILE, UsageLog, buildReport, parseAccessLog, usageText } from '../src/usage-report.js';
import { addKey } from '../src/keys.js';
import { LINKS_CSV, startFakeRada } from './fake-rada.js';
import { logLines, logged, startHttp, waitFor } from './http-server.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
const CARD = '/laws/card/1315-18.json';
const TEXT = '/laws/show/1315-18/ed20250828.txt';
const REG_CARD = '/laws/card/376-2001-п.json';
const LINK = 'https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828';
let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-errors-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fake.state.fail = {};
  fake.requests.length = 0;
});

const newDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));
const mk = (extra = {}) => new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: newDir(), ...extra }));
const paths = () => fake.requests.map((r) => r.path);
const count = (p) => paths().filter((x) => x === p).length;
const textOf = (r) => r.content.map((c) => c.text).join('\n');

/** Моменти, коли клієнт зайняв чергу до порталу (між ними й гарантується пауза), — як у client.test.js. */
function recordStarts(client) {
  const starts = [];
  const waitTurn = client._waitTurn.bind(client);
  client._waitTurn = async () => {
    await waitTurn();
    starts.push(client._lastStart);
  };
  return starts;
}

// ─── Один повтор ───────────────────────────────────────────────────────────

for (const code of [500, 502, 503, 504]) {
  test(`HTTP ${code}: один повтор через паузу, людина отримує текст, як завжди`, async () => {
    const client = mk({ RADA_PACE_SECONDS: '0.2' });
    await client.getCard('1315-18');
    const starts = recordStarts(client);
    fake.state.fail[TEXT] = [code];
    const r = await client.getText('1315-18');
    assert.match(r.text, /стандартизаці/i);
    assert.equal(r.edition, '20250828');
    assert.equal(count(TEXT), 2, 'запит і один повтор');
    assert.equal(starts.length, 2, 'повтор — через ту саму чергу');
    assert.ok(starts[1] - starts[0] >= 200, `між запитом і повтором ${starts[1] - starts[0]} мс (потрібно ≥ 200)`);
    assert.ok(fake.requests.every((x) => x.ua === 'OpenData'));
    assert.equal(client.usageInfo().requests, 3, 'повтор рахується в добовий ліміт (картка, запит, повтор)');
    assert.equal((await client.getText('1315-18')).fromCache, true, 'після вдалого повтору текст у кеші');
    assert.equal(count(TEXT), 2);
  });
}

test('другого повтору немає: дві помилки поспіль — відмова з кодом, актом і редакцією', async () => {
  const client = mk();
  fake.state.fail[TEXT] = [500, 502, 503];
  await assert.rejects(client.getText('1315-18'), (e) => {
    assert.ok(e instanceof RadaError);
    assert.equal(e.kind, 'http');
    assert.equal(e.status, 502, 'код останньої відповіді');
    assert.equal(e.retried, true);
    assert.deepEqual(e.doc, { nreg: '1315-18', edition: '20250828' });
    assert.equal(e.message, 'Портал повернув помилку HTTP 502, повторний запит теж не вдався. Збереженого тексту цієї редакції на сервері немає.');
    return true;
  });
  assert.equal(count(TEXT), 2);
  assert.deepEqual(fake.state.fail[TEXT], [503], 'третього запиту не було');
  // Картка: редакції ще не знаємо, але про яку питали — у поясненні назвемо.
  const other = mk();
  fake.state.fail = { [CARD]: [503, 503, 503] };
  await assert.rejects(other.getText('1315-18', '20200419'), (e) => e.status === 503 && e.doc.nreg === '1315-18' && e.doc.edition === '20200419');
  assert.equal(count(CARD), 1 + 2, 'картка першого клієнта і два запити другого');
});

test('403, 404, 429, інші 4xx, інші 5xx і відсутність зв’язку не повторюються', async () => {
  for (const [code, kind] of [[400, 'http'], [403, 'forbidden'], [404, 'not_found'], [410, 'http'], [429, 'rate_limited'], [501, 'http']]) {
    const client = mk();
    await client.getCard('1315-18');
    fake.requests.length = 0;
    fake.state.fail = { [TEXT]: [code, code] };
    await assert.rejects(client.getText('1315-18', '20250828'), (e) => e.kind === kind && e.status === code && e.retried === false, `HTTP ${code}`);
    assert.deepEqual(paths(), [TEXT], `HTTP ${code}: один запит`);
  }
  // Повтор, на який портал відповів 429: далі — звичайна зупинка, а не ще один запит.
  const client = mk();
  await client.getCard('1315-18');
  fake.requests.length = 0;
  fake.state.fail = { [TEXT]: [500, 429, 500] };
  await assert.rejects(client.getText('1315-18'), (e) => e.kind === 'rate_limited');
  await assert.rejects(client.getText('1315-18'), (e) => e.kind === 'rate_limited' && /не сказав, скільки чекати/.test(e.message));
  assert.equal(count(TEXT), 2);
  // Немає зв'язку: порту ніхто не слухає.
  const gone = await startFakeRada();
  await gone.close();
  const offline = new RadaClient(loadConfig({ RADA_BASE_URL: gone.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: newDir() }));
  const starts = recordStarts(offline);
  await assert.rejects(offline.getCard('1315-18'), (e) => e.kind === 'network');
  assert.equal(starts.length, 1);
});

test('повтор не обходить добового ліміту й квоти ключа', async () => {
  const daily = mk({ RADA_DAILY_LIMIT: '2' });
  await daily.getCard('1315-18');
  fake.state.fail[TEXT] = [500];
  await assert.rejects(daily.getText('1315-18'), (e) => e.kind === 'daily_limit');
  assert.equal(count(TEXT), 1, 'ліміт вичерпано — повтору до порталу немає');

  const quota = mk();
  await quota.getCard('1315-18');
  quota.quotaFor = (k) => (k === 'k1' ? 1 : 0);
  fake.requests.length = 0;
  fake.state.fail = { [TEXT]: [500] };
  await runWithKey('k1', () => assert.rejects(quota.getText('1315-18'), (e) => e.kind === 'key_quota'));
  assert.equal(count(TEXT), 1);

  const two = mk();
  await two.getCard('1315-18');
  two.quotaFor = () => 5;
  fake.state.fail = { [TEXT]: [500] };
  await runWithKey('k1', () => two.getText('1315-18'));
  assert.equal(two.keyUsageInfo('k1').requests, 2, 'повтор рахується до квоти того, чий це запит');
});

test('поки запит чекає на повтор, запити інших людей ідуть своєю чергою', async () => {
  const client = mk({ RADA_PACE_SECONDS: '0.05' });
  await client.getCard('1315-18');
  fake.requests.length = 0;
  fake.state.fail[TEXT] = [500];
  const first = runWithKey('k1', () => client.getText('1315-18'));
  while (!client._pumping) await new Promise((r) => setImmediate(r)); // запит k1 уже чекає своєї паузи
  const others = runWithKey('k2', () => Promise.all([client.getCard('254к/96-вр'), client.getCard('376-2001-п'), client.getUpdates()]));
  assert.match((await first).text, /стандартизаці/i);
  await others;
  // Повтор не тримає черги й не лізе поперед інших, але й довга чужа черга його не відсуває в кінець: ключі — по колу.
  assert.deepEqual(paths(), [TEXT, '/laws/card/254к/96-вр.json', REG_CARD, TEXT, '/laws/main/r.tsv']);
});

// ─── Що бачить людина ──────────────────────────────────────────────────────

/** Сервер MCP зі справжнім клієнтом порталу (імітація порталу) і клієнт до нього, у пам'яті. */
async function connect(client, opts = {}) {
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const server = createMcpServer({ client, index, links, ...opts });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  return { index, call: (name, args) => mcp.callTool({ name, arguments: args }), close: () => mcp.close() };
}

test('get_act_text: повтор не вдався — код, «не означає, що немає», порада, посилання на редакцію, нагадування асистентові', async () => {
  const s = await connect(mk());
  fake.state.fail[TEXT] = [500, 500];
  const r = await s.call('get_act_text', { nreg: '1315-18', article: '23' });
  assert.equal(r.isError, true);
  assert.equal(textOf(r), [
    'Збій на боці порталу Ради; сервер справний. Портал відповів помилкою HTTP 500. Сервер повторив запит один раз, але портал знову відповів помилкою. Офіційних даних не отримано. Збереженого тексту цієї редакції на сервері немає.',
    'Це не означає, що акта чи редакції немає: портал лише не віддав даних.',
    `Що робити: відкрийте цю редакцію самі за посиланням ${LINK} і вставте потрібну статтю разом із рядком про редакцію з шапки сторінки («Редакція від …»). Або повторіть запит пізніше.`,
    "Асистентові: тексту акта з пам'яті не наводьте. Отримане не від сервера позначайте «сервером не перевірено» і, коли портал запрацює, перевірте через check_references.",
  ].join('\n'));
  // Збій минув — той самий виклик дає текст; повтор, що вдався, людина не помічає.
  fake.state.fail[TEXT] = [503];
  const ok = await s.call('get_act_text', { nreg: '1315-18' });
  assert.notEqual(ok.isError, true);
  assert.match(textOf(ok), /^Про стандартизацію/);
  assert.doesNotMatch(textOf(ok), /помилк/);
  await s.close();
});

test('get_act_text з датою редакції і get_act_card: посилання на ту саму редакцію чи акт', async () => {
  const s = await connect(mk());
  fake.state.fail = { [CARD]: [502, 502, 504, 504] };
  const byDate = textOf(await s.call('get_act_text', { nreg: '1315-18', edition: '19.04.2020' }));
  assert.match(byDate, /HTTP 502\. Сервер повторив запит один раз/);
  assert.ok(byDate.includes('відкрийте цю редакцію самі за посиланням https://zakon.rada.gov.ua/laws/show/1315-18/ed20200419 і вставте'), byDate);
  // Картки не отримано, тож дату назвала лише людина — сервер не вдає, що така редакція є.
  assert.match(byDate, /^Це не означає, що акта чи редакції немає: .+ Чи є в акта редакція від 19\.04\.2020, сервер перевірити не зміг\.$/m);
  const card = textOf(await s.call('get_act_card', { nreg: '1315-18' }));
  assert.match(card, /HTTP 504/);
  assert.ok(card.includes('відкрийте акт самі за посиланням https://zakon.rada.gov.ua/laws/show/1315-18 і вставте'), card);
  await s.close();
});

test('інші коди 4xx — те саме пояснення без слів про повтор; 404 — як раніше, «не знайдено»', async () => {
  for (const code of [400, 403, 410, 429]) {
    const s = await connect(mk());
    fake.state.fail = { [TEXT]: [code] };
    const r = await s.call('get_act_text', { nreg: '1315-18' });
    const t = textOf(r);
    assert.equal(r.isError, true);
    assert.ok(t.includes(String(code)), t);
    assert.doesNotMatch(t, /повторив|повторний/, `HTTP ${code}: повтору не було — і не кажемо про нього`);
    assert.match(t, /Це не означає, що акта чи редакції немає/);
    // Коли портал відповість після 429, невідомо, тож повторити «за кілька хвилин» не радимо.
    if (code === 429) assert.doesNotMatch(t, /повторіть|хвилину/);
    else if (code === 403) assert.match(t, /повторіть запит пізніше або/); // не «за кілька хвилин»: доступ закрито
    else assert.match(t, /повторіть запит за кілька хвилин/);
    assert.ok(t.includes(LINK), t);
    assert.match(t, /не наводьте текст акта з пам'яті/i);
    await s.close();
  }
  const s = await connect(mk());
  const none = textOf(await s.call('get_act_card', { nreg: 'no-such' }));
  assert.match(none, /^Документ з кодом «no-such» не знайдено в базі\./);
  assert.doesNotMatch(none, /Це не означає/);
  await s.close();
});

test('404 на текст редакції, яку картка називає: «редакція є, тексту не отримано», а не «не знайдено»', async () => {
  const s = await connect(mk());
  const old = '/laws/show/1315-18/ed20200419.txt';
  fake.state.fail = { [old]: [404], [TEXT]: [404], '/laws/show/1315-18.txt': [404] };
  const byDate = textOf(await s.call('get_act_text', { nreg: '1315-18', edition: '20200419' }));
  assert.match(byDate, /^Портал не віддав тексту редакції від 19\.04\.2020 \(HTTP 404\), хоча в картці «1315-18» ця редакція є\. Офіційних даних не отримано\.\nЦе не означає/);
  assert.ok(byDate.includes('https://zakon.rada.gov.ua/laws/show/1315-18/ed20200419\n'), byDate);
  assert.match(byDate, /Асистентові: не наводьте текст акта з пам'яті/);
  assert.doesNotMatch(byDate, /Сервер повторив|сервер перевірити не зміг/);
  assert.equal(count(old), 1, '404 не повторюємо');
  // Без дати: поточну редакцію назвала картка.
  const current = textOf(await s.call('get_act_text', { nreg: '1315-18' }));
  assert.match(current, /^Портал не віддав тексту редакції від 28\.08\.2025 \(HTTP 404\)/);
  // Умовної дати бази (01.01.3000 — «ще не визначено») людині не показуємо.
  fake.state.fail['/laws/show/1315-18/ed30000101.txt'] = [404];
  const future = textOf(await s.call('get_act_text', { nreg: '1315-18', edition: '30000101' }));
  assert.match(future, /^Портал не віддав тексту редакції, дату якої ще не визначено \(HTTP 404\), хоча в картці «1315-18» ця редакція є\./);
  assert.doesNotMatch(future, /01\.01\.3000/);
  // Редакції, якої в картці немає, це не стосується.
  const none = textOf(await s.call('get_act_text', { nreg: '1315-18', edition: '20200101' }));
  assert.match(none, /^У картці «1315-18» немає редакції 20200101\./);
  // Картка без переліку редакцій: «є» — лише про поточну (poddat), про іншу дату сервер цього не каже.
  const client = mk();
  const card = await client.getCard('1315-18');
  client.getCard = async () => ({ ...card, eds: [] });
  fake.state.fail = { [old]: [404], [TEXT]: [404] };
  await assert.rejects(client.getText('1315-18', '20250828'), /хоча в картці «1315-18» ця редакція є/);
  await assert.rejects(client.getText('1315-18', '20200419'), (e) => e.message === 'Не знайдено (404).');
  assert.doesNotMatch(none, /Це не означає/);
  await s.close();
});

test('стрічка оновлень: акта в запиті немає — посилання на сайт бази', async () => {
  const s = await connect(mk());
  fake.state.fail['/laws/main/r.tsv'] = [500, 500];
  const t = textOf(await s.call('list_recent_updates', {}));
  assert.match(t, /HTTP 500/);
  assert.match(t, /пошукайте на офіційному сайті самостійно: https:\/\/zakon\.rada\.gov\.ua\n/);
  assert.doesNotMatch(t, /undefined|null/);
  await s.close();
});

test('get_act_text з element: текст майбутньої редакції портал не віддав — «не вдалося перевірити», а не «немає»', async () => {
  const s = await connect(mk());
  const future = '/laws/show/1315-18/ed30000101.txt';
  fake.state.fail[future] = [500, 500];
  const t = textOf(await s.call('get_act_text', { nreg: '1315-18', element: 'частина перша статті 23' }));
  assert.equal(count(future), 2);
  assert.match(t, /не вдалося перевірити \(Портал повернув помилку HTTP 500, повторний запит теж не вдався\. Збереженого тексту цієї редакції на сервері немає\)\. Не робіть висновку/);
  assert.doesNotMatch(t, /цього елемента в редакції немає/);
  await s.close();
});

// ─── Перевірки: «не вдалося перевірити» і межа часу ────────────────────────

const REFS = [
  'Відповідно до статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»',
  'та пункту 14 Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376.',
].join('\n');
const PACE = 6000;

/**
 * Справжній клієнт порталу з віртуальним годинником: пауза не чекає, а пересуває час. Так видно, коли починається кожен
 * запит (starts), і тест не залежить від швидкості комп'ютера.
 */
function clocked(client) {
  const clock = { t: 0, starts: [] };
  let last = -PACE;
  client._waitTurn = async () => {
    clock.t = Math.max(clock.t, last + PACE);
    last = clock.t;
    clock.starts.push(clock.t);
  };
  client.estimateWaitMs = (n = 1) => (n <= 0 ? 0 : Math.max(0, last + PACE - clock.t) + (client.queueLength() + n - 1) * PACE);
  return clock;
}
async function world() {
  const client = mk();
  const index = new IndexStore(client, client.cfg);
  assert.equal(await index.ensure(), 'ready');
  const dicts = await client.getDicts();
  fake.requests.length = 0;
  return { client, index, dicts, clock: clocked(client) };
}
const failing = (...ps) => (fake.state.fail = Object.fromEntries(ps.map((p) => [p, Array(9).fill(500)])));
/** Хибне «немає»: елемента, картки, тексту чи акта (а не «цитат у тексті не знайдено» чи «відсутніх не знайдено»). */
const FALSE_ABSENT = /НЕМАЄ|не знайдено в базі|немає редакції|немає картки|(?:Такого|Такої|Пункту \d+|Статті \d+)[^.|]* немає/u;

test('check_references: портал відмовив — «не вдалося перевірити», а не «не знайдено»; решту перевірено', async () => {
  const w = await world();
  failing(TEXT);
  const v = reportView(await checkReferences({ text: REFS, ...w, budgetMs: 40000, now: () => w.clock.t }));
  const law = v.items.find((x) => x.nreg === '1315-18');
  assert.match(law.elements, /не вдалося перевірити$/);
  assert.ok(law.issues.includes('не вдалося перевірити: Портал повернув помилку HTTP 500, повторний запит теж не вдався. Збереженого тексту цієї редакції на сервері немає.'), law.issues.join('\n'));
  assert.equal(count(TEXT), 2, 'один повтор');
  assert.equal(v.summary.elements.missing, 0, 'неперевірене не рахується як «немає»');
  assert.ok(v.summary.elements.unchecked >= 1);
  assert.match(v.items.find((x) => x.nreg === '376-2001-п').elements, /: є/);
  const t = reportText(v);
  assert.doesNotMatch(t, FALSE_ABSENT);
  assert.match(t, /не вдалося перевірити/);
});

test('check_references: повтор — лише в межах часу; не вміщається — «не вдалося перевірити» без повтору', async () => {
  for (const budgetMs of [6000, 11000, 12000, 18000, 23000, 24000, 30000, 40000]) {
    const w = await world();
    failing(CARD, TEXT, REG_CARD);
    const v = reportView(await checkReferences({ text: REFS, ...w, budgetMs, now: () => w.clock.t }));
    assert.ok(w.clock.starts.every((t) => t <= budgetMs), `межа ${budgetMs}: запити о ${w.clock.starts}`);
    for (const p of [CARD, REG_CARD]) assert.ok(count(p) <= 2, `${p}: ${count(p)}`);
    assert.doesNotMatch(reportText(v), FALSE_ABSENT);
    assert.ok(v.items.every((x) => /не вдалося перевірити|не перевірено/.test(x.elements)), JSON.stringify(v.items.map((x) => x.elements)));
  }
  // Найтісніша межа: перший запит був, на повтор часу немає — кажемо про помилку, а не про повтор.
  const w = await world();
  failing(CARD, TEXT, REG_CARD);
  const v = reportView(await checkReferences({ text: REFS, ...w, budgetMs: 5000, now: () => w.clock.t }));
  assert.equal(w.clock.starts.length, 1);
  assert.ok(v.items.some((x) => x.issues.includes('не вдалося перевірити: Портал повернув помилку HTTP 500. Збереженої копії цього акта на сервері немає.')), JSON.stringify(v.items.map((x) => x.issues)));
});

test('документ, згаданий цілком (#184): повтор заради його назви — теж лише в межах часу', async () => {
  // Картка о 0 с, текст заради назви о 6 с — помилка; повтор о 12 с: у межу 11 с не вміщається, у межу 12 с — так.
  const text = REFS.split('\n')[1].replace('та пункту 14 Порядку', 'Відповідно до Порядку');
  const regText = '/laws/show/376-2001-п/ed20251011.txt';
  for (const [budgetMs, starts] of [[11000, [0, 6000]], [12000, [0, 6000, 12000]]]) {
    const w = await world();
    failing(regText);
    const v = reportView(await checkReferences({ text, ...w, budgetMs, now: () => w.clock.t }));
    assert.deepEqual(w.clock.starts, starts, `межа ${budgetMs}`);
    assert.equal(count(regText), starts.length - 1);
    assert.doesNotMatch(reportText(v), FALSE_ABSENT);
  }
});

test('повтор картки не з’їдає часу на текст редакції: разом вони вміщаються в межу', async () => {
  // Картка о 0 с — помилка; повтор о 6 с і текст о 12 с: межа 12 с вміщає все, межа 11 с — уже ні, тож і повтору немає.
  const text = REFS.split('\n')[0];
  for (const [budgetMs, starts, elements] of [[12000, [0, 6000, 12000], /: є/], [11000, [0], /не вдалося перевірити$/]]) {
    const w = await world();
    fake.state.fail = { [CARD]: [500] };
    const v = reportView(await checkReferences({ text, ...w, budgetMs, now: () => w.clock.t }));
    assert.deepEqual(w.clock.starts, starts, `межа ${budgetMs}`);
    assert.match(v.items[0].elements, elements);
  }
});

const PROJECT = [
  'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, такі зміни:',
  '1) у пункті 3 слова «методологічні принципи» замінити словами «методичні засади»;',
  '2) пункт 10 викласти в такій редакції:',
  '«10. Реєстр ведеться державною мовою відповідно до статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію».».',
].join('\n');

test('check_project: портал відмовив — «перевірку не завершено», без «немає»; запити — в межах часу', async () => {
  for (const budgetMs of [5000, 12000, 18000, 24000, 40000]) {
    const w = await world();
    failing(CARD, TEXT, REG_CARD);
    const v = projectView(await checkProject({ text: PROJECT, ...w, links: null, linksState: 'unavailable', budgetMs, now: () => w.clock.t }));
    const t = projectText(v);
    assert.ok(w.clock.starts.every((x) => x <= budgetMs), `межа ${budgetMs}: запити о ${w.clock.starts}`);
    assert.match(t, /^Перевірку не завершено: /);
    assert.equal(v.fix.length, 0, t);
    assert.doesNotMatch(t, FALSE_ABSENT);
    assert.match(t, /\*\*Не перевірено\*\*: /);
  }
  // Повтор урятував перевірку: звіт — як без збою.
  fake.state.fail = {};
  const plain = await world();
  const run = async (w) => projectText(projectView(await checkProject({ text: PROJECT, ...w, links: null, linksState: 'unavailable', budgetMs: 40000, now: () => w.clock.t })));
  const expected = await run(plain);
  const w = await world();
  fake.state.fail = { [REG_CARD]: [500], [TEXT]: [502] };
  assert.equal(await run(w), expected);
  assert.equal(count(REG_CARD), 2);
  assert.equal(count(TEXT), 2);
});

test('check_act_editions: повтори не розтягують виклик понад межу часу', async (t) => {
  const client = mk({ RADA_CHECK_BUDGET_SECONDS: '10' });
  const s = await connect(client);
  client.estimateWaitMs = (n = 1) => n * 4000;
  failing(CARD, REG_CARD);
  // Час стоїть: межу задають лише 4 с на запит, а не те, як швидко йде тест.
  const now = realNow();
  Date.now = () => now;
  t.after(() => (Date.now = realNow));
  const text = textOf(await s.call('check_act_editions', { acts: [{ nreg: '1315-18' }, { nreg: '254к/96-вр' }, { nreg: '376-2001-п' }] }));
  // Після першого акта попереду ще два: 3 × 4 с > 10 с — без повтору; останній повторити є час.
  assert.equal(count(CARD), 1);
  assert.equal(count(REG_CARD), 2);
  assert.match(text, /1315-18 — не вдалося перевірити: Портал повернув помилку HTTP 500\./);
  assert.match(text, /376-2001-п — не вдалося перевірити: Портал повернув помилку HTTP 500, повторний запит теж не вдався\./);
  assert.match(text, /Це не означає, що акта немає: повторіть перевірку за кілька хвилин або відкрийте акт на офіційному сайті самостійно: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\n/);
  // Акта справді немає (404) — без цих слів.
  assert.doesNotMatch(textOf(await s.call('check_act_editions', { acts: [{ nreg: 'no-such' }] })), /Це не означає/);
  await s.close();
});

test('draft_amendments: повтор — лише в межах часу', async () => {
  const changes = [{ element: 'пункт 3', action: 'delete' }];
  // Картка о 0 с — помилка; повтор о 6 с, текст о 12 с.
  for (const [budgetMs, cards] of [[12000, 2], [11000, 1]]) {
    const w = await world();
    failing(REG_CARD);
    await assert.rejects(draftAmendments({ nreg: '376-2001-п', changes, ...w, budgetMs, now: () => w.clock.t }), (e) => e.status === 500 && e.retried === (cards === 2));
    assert.equal(count(REG_CARD), cards, `межа ${budgetMs}`);
  }
  // Картка є, тексту портал не віддав: повтор о 12 с.
  const regText = '/laws/show/376-2001-п/ed20251011.txt';
  for (const [budgetMs, texts] of [[12000, 2], [11000, 1]]) {
    const w = await world();
    failing(regText);
    await assert.rejects(draftAmendments({ nreg: '376-2001-п', changes, ...w, budgetMs, now: () => w.clock.t }), (e) => e.status === 500);
    assert.equal(count(regText), texts, `межа ${budgetMs}: ${paths()}`);
  }
});

test('check_amendment_effects: пов’язаний акт портал не віддав — повтор лише в межах часу, у звіті — «не вдалося», а не «посилань немає»', async () => {
  const linkedCard = '/laws/card/2939-17.json';
  const text = 'Внести до Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» такі зміни:\n1) частину другу статті 23 виключити.';
  const run = async (budgetMs) => {
    const w = await world();
    failing(linkedCard);
    const r = await checkAmendmentEffects({ text, ...w, links: { table: parseLinks(Buffer.from(LINKS_CSV)) }, budgetMs, now: () => w.clock.t });
    assert.ok(w.clock.starts.every((t) => t <= budgetMs), `межа ${budgetMs}: запити о ${w.clock.starts}`);
    return { starts: w.clock.starts, linked: r.acts[0].linked, text: effectsText(effectsView(r)) };
  };
  const wide = await run(120000);
  assert.equal(count(linkedCard), 2, 'один повтор');
  assert.equal(wide.linked.errors.length, 1);
  assert.equal(wide.linked.reviewed.length, 0);
  assert.match(wide.text, /• 2939-17 — не вдалося отримати текст: Портал повернув помилку HTTP 500, повторний запит теж не вдався\./);
  assert.match(wide.text, /переглянуто 0 з 1 .+ Висновку «інших посилань немає» зробити не можна\./);
  assert.match(wide.text, /Це не означає, що посилань немає: переглянуто не все/);
  assert.doesNotMatch(wide.text, /У самому акті і в усіх/);
  // Повторові картки потрібен час ще й на текст: межа на мілісекунду менша — повтору немає.
  const retryAt = wide.starts.at(-1);
  await run(retryAt + PACE);
  assert.equal(count(linkedCard), 2);
  await run(retryAt + PACE - 1);
  assert.equal(count(linkedCard), 1, 'на повтор часу не вистачало');
});

const TWO_ACTS = [
  '1. Внести до Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» такі зміни:',
  '1) частину другу статті 23 виключити.',
  '2. Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, такі зміни:',
  '1) пункт 3 виключити.',
].join('\n');

test('довідники завантажуються в тій самій межі часу, що й перевірка: спливла — далі першого акта не йдемо', async () => {
  for (const [delay, acts] of [[0, 2], [400, 1]]) {
    for (const tool of ['check_references', 'check_amendments', 'check_amendment_effects', 'check_project']) {
      const client = mk();
      const s = await connect(client);
      await s.index.ensure();
      const dicts = await client.getDicts();
      client.cfg.checkBudgetMs = delay ? 300 : Infinity;
      client.getDicts = () => new Promise((r) => setTimeout(r, delay, dicts));
      fake.requests.length = 0;
      const t = textOf(await s.call(tool, { text: TWO_ACTS }));
      const asked = [CARD, REG_CARD].filter((p) => count(p));
      assert.equal(asked.length, acts, `${tool}: ${paths()}\n${t}`);
      assert.doesNotMatch(t, FALSE_ABSENT, tool);
      await s.close();
    }
  }
});

test('умовний запит: після 500 повтор несе ті самі заголовки, на 304 береться збережена копія', async () => {
  const client = mk();
  const first = await client.getUpdates();
  client.cfg.updatesTtlMs = 0;
  fake.requests.length = 0;
  fake.state.fail['/laws/main/r.tsv'] = [500];
  assert.deepEqual(await client.getUpdates(), first);
  assert.equal(fake.requests.length, 2);
  for (const r of fake.requests) {
    assert.ok(r.inm && r.ims, 'обидва запити — умовні');
    assert.equal(r.ua, 'OpenData');
  }
  assert.deepEqual([fake.requests[1].inm, fake.requests[1].ims], [fake.requests[0].inm, fake.requests[0].ims]);
});

test('--check робить рівно один запит і після 500', async () => {
  const p = '/laws/card/254к/96-вр.json';
  fake.state.fail[p] = [500, 500];
  const [code, err] = await new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, '--check'], { env: { ...process.env, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: newDir() } });
    let e = '';
    c.stderr.on('data', (d) => (e += d));
    c.on('close', (x) => resolve([x, e]));
  });
  assert.equal(code, 1);
  assert.match(err, /НЕ ВДАЛОСЯ: Портал повернув помилку HTTP 500\./);
  assert.equal(fake.requests.length, 1, paths().join(', '));
});

// ─── Журнал звернень і зведення ────────────────────────────────────────────

test('коди відмов порталу рахуються в контексті звернення: з повторами й фоновими завантаженнями; 404 — лише на текст редакції з картки', async () => {
  const client = mk();
  const a = {};
  const b = {};
  fake.state.fail = { [TEXT]: [500, 503], '/laws/show/1315-18/ed20200419.txt': [404], '/laws/main/r.tsv': [502], [REG_CARD]: [403] };
  await runWithKey('k1', async () => {
    await assert.rejects(client.getText('1315-18'));
    await assert.rejects(client.getText('1315-18', '20200419'), (e) => e.kind === 'not_found');
    await assert.rejects(client.getCard('no-such'), (e) => e.kind === 'not_found');
    await runInBackground(() => client.getUpdates());
  }, { portalErrors: a });
  await runWithKey('k2', () => assert.rejects(client.getCard('376-2001-п')), { portalErrors: b });
  assert.deepEqual(a, { 404: 1, 500: 1, 502: 1, 503: 1 });
  assert.deepEqual(b, { 403: 1 }, 'чужі відмови — у чужому записі');
});

test('HTTP: у журналі — код помилки порталу, без номера акта, назви й запиту; report показує, скільки разів', async () => {
  const dir = newDir();
  const keys = path.join(dir, 'keys.json');
  const k = addKey(keys, 'A');
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_ACCESS_LOG: _l, RADA_FEEDBACK_FILE: _f, ...rest } = process.env;
  const env = { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: newDir(), RADA_KEYS_FILE: keys };
  const r = await startHttp({ env });
  try {
    const mcp = new Client({ name: 't', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${r.base}/mcp/${k.key}`)));
    const isCall = (l) => l.tool === 'get_act_text';
    const get = (args) => logged(r, isCall, () => mcp.callTool({ name: 'get_act_text', arguments: args }));
    fake.state.fail = { [TEXT]: [500, 500, 503] };
    assert.equal((await get({ nreg: '1315-18', find: 'таємний запит' })).isError, true);
    assert.notEqual((await get({ nreg: '1315-18', find: 'таємний запит' })).isError, true, 'повтор після 503 вдався');
    await get({ nreg: '1315-18' }); // з кешу
    await get({ nreg: 'no-such' }); // 404 — не відмова порталу
    await mcp.close();
    assert.deepEqual(logLines(r).filter(isCall).map((l) => [l.result, l.portalErrors ?? null]), [['error', { 500: 2 }], ['ok', { 503: 1 }], ['ok', null], ['error', null]]);
    for (const secret of ['1315', 'стандартизац', 'таємний', 'ed2025', 'laws/', 'no-such', k.key]) assert.ok(!r.out.stdout.includes(secret), `у журналі є «${secret}»`);

    const log = path.join(dir, 'access.log');
    fs.writeFileSync(log, r.out.stdout);
    const report = await new Promise((resolve) => {
      const p = spawn(process.execPath, [CLI, 'report', '--days', '1', log], { env });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.on('close', () => resolve(out)); // не 'exit': тоді вивід ще не дочитано
    });
    assert.match(report, /^Портал Ради відповідав помилкою: 3 \(код 500 — 2, код 503 — 1\); звернень людей, під час яких це сталося, — 2, з них закінчилися помилкою чи обривом — 1 \(перевірки, у звіті яких через це є «не вдалося перевірити», сюди не входять\)\.$/m);
  } finally {
    await r.stop();
  }
});

test('report: відмов не було — рядка немає; зіпсовані записи не рахуються', () => {
  const line = (portalErrors) => JSON.stringify({ time: '2026-12-21T10:00:00Z', key: 'k1', method: 'tools/call', tool: 'get_act_text', ms: 10, result: 'ok', portalErrors });
  const report = (...l) => buildReport({ entries: parseAccessLog(l.join('\n')), now: new Date('2026-12-22T12:00:00Z') });
  assert.doesNotMatch(report(line(undefined)), /Портал Ради/);
  assert.doesNotMatch(report(line('500'), line({ 'x\nКлючів': 5, 500: 'багато', 502: -1 }), line(null)), /Портал Ради/);
  assert.match(report(line({ 500: 1 }), line({ 500: 2, 504: 1 })), /Портал Ради відповідав помилкою: 4 \(код 500 — 3, код 504 — 1\); звернень людей, під час яких це сталося, — 2, з них закінчилися помилкою чи обривом — 0 \(/);
});

// ─── Проба порталу й проміжки збоїв (задача 218) ───────────────────────────

const PROBE_CARD = '/laws/card/254к/96-вр.json';
const realNow = Date.now;
/** Київський час 25.12.2026 (UTC+2) або, з day, іншого дня грудня: «09:01» чи «09:01:16». */
const kyiv = (hm, day = 25) => Date.parse(`2026-12-${day}T${hm.padEnd(8, ':00')}+02:00`);

/** Проба з журналом поруч із кешем; at(час, дія) виконує дію так, ніби зараз цей час. */
function probed(extra = {}, dir = newDir()) {
  const client = mk({ RADA_CACHE_DIR: dir, ...extra });
  const log = new UsageLog(path.join(dir, USAGE_LOG_FILE));
  client.onPortal = (o) => log.note(o);
  const probe = new PortalProbe(client);
  const at = async (t, fn = () => probe.tick()) => {
    Date.now = () => t;
    try {
      return await fn();
    } finally {
      Date.now = realNow;
    }
  };
  const report = (t, days = 1) => usageText({ log, saved: false, probe: true, feedbackFile: '', days, tools: [], now: new Date(t) });
  return { client, log, probe, at, report, dir };
}
/** Проби щогодини: { '01:20': 200, '02:16': 504 … }; 200 — портал відповідає. */
async function probes(w, plan, day = 25) {
  for (const [hm, code] of Object.entries(plan)) {
    fake.state.fail = code === 200 ? {} : { [PROBE_CARD]: [code] };
    assert.equal(await w.at(kyiv(hm, day)), true, `проба о ${hm}`);
  }
}

test('збій почався й закінчився: проміжок і межі — з точністю проби', async () => {
  const w = probed();
  await probes(w, { '00:16': 200, '01:16': 200, '02:16': 504, '03:17': 504, '04:18': 504, '05:19': 504, '06:20': 200, '07:21': 200 });
  const t = w.report(kyiv('08:00'));
  assert.match(t, /25\.12: портал не відповідав на запити карток актів з 02:16 до 06:20 \(код 504\)/);
  assert.match(t, /почався між 01:16 і 02:16, закінчився між 05:19 і 06:20/);
  assert.doesNotMatch(t, /і досі|Збоїв не помічено/);
  // Перезапуск сервера: те саме — з файлу.
  const again = usageText({ log: new UsageLog(path.join(w.dir, USAGE_LOG_FILE)), saved: false, probe: true, feedbackFile: '', days: 1, tools: [], now: new Date(kyiv('08:00')) });
  assert.equal(again, t);
});

test('збій триває: «і досі» — лише доки є свіжа перевірка', async () => {
  const w = probed();
  await probes(w, { '01:20': 200, '02:20': 504, '03:21': 500, '04:22': 504 });
  const t = w.report(kyiv('04:40'));
  assert.match(t, /25\.12: портал не відповідає на запити карток актів з 02:20 і досі \(коди 500, 504\)/);
  assert.match(t, /почався між 01:20 і 02:20/);
  assert.match(t, /остання перевірка — 04:22/);
  const later = w.report(kyiv('09:00'));
  assert.doesNotMatch(later, /і досі/);
  assert.match(later, /не відповідав на запити карток актів з 02:20 щонайменше до 04:22 .+; після 04:22 про картки актів нічого не відомо\./);
  assert.match(later, /Не перевірялося: .*з 04:22 до 09:00 25\.12/);
});

test('збоїв не було; проб не було — «не перевірялося», а не «збоїв не було»', async () => {
  const w = probed();
  await probes(w, { '01:20': 200, '02:20': 200, '03:20': 200 });
  assert.match(w.report(kyiv('03:30')), /Збоїв не помічено/);
  assert.match(w.report(kyiv('03:30')), /Не перевірялося: з 03:30 24\.12 до 01:20 25\.12/, 'час до першої проби не видається за спокійний');
  const none = probed().report(kyiv('03:30'));
  assert.match(none, /Портал Ради: не перевірялося/);
  assert.doesNotMatch(none, /[Зз]боїв не/);
});

test('обрив і тайм-аут — теж збій, без коду', async () => {
  const w = probed();
  await probes(w, { '01:20': 200, '02:20': 'cut', '03:21': 'timeout', '04:22': 200 });
  assert.match(w.report(kyiv('05:00')), /портал не відповідав на запити карток актів з 02:20 до 04:22 \(портал не відповів, без коду\)/);
});

test('замість даних — порожньо чи сторінка сайту: теж збій, і зведення так і каже', async () => {
  const w = probed();
  await probes(w, { '01:20': 200, '02:20': { status: 200, body: '' }, '03:21': { status: 200, body: '<html></html>' }, '04:22': 200 });
  assert.match(w.report(kyiv('05:00')), /портал не відповідав на запити карток актів з 02:20 до 04:22 \(замість даних — сторінка сайту чи порожня відповідь\)/);
});

test('власний добовий ліміт і пауза після 429 — «не перевірялося», а не збій', async () => {
  const limited = probed({ RADA_DAILY_LIMIT: '1' });
  await probes(limited, { '01:20': 200, '02:21': 200, '03:22': 200 });
  assert.equal(count(PROBE_CARD), 1, 'понад ліміт запитів немає');
  const t = limited.report(kyiv('04:00'));
  assert.match(t, /Збоїв не помічено/);
  assert.match(t, /з 01:20 до 04:00 25\.12/);
  const paused = probed();
  await probes(paused, { '01:20': 200, '02:21': 429 });
  // Пауза після 429: запиту людини сервер не надсилає, і це теж не збій.
  await paused.at(kyiv('02:21') + 5000, () => assert.rejects(paused.client.getCard('1315-18'), (e) => e.kind === 'rate_limited'));
  await probes(paused, { '03:22': 200 });
  const p = paused.report(kyiv('03:30'));
  assert.match(p, /Збоїв не помічено/);
  assert.match(p, /з 01:20 до 03:22 25\.12/);
  // 429 посеред збою: портал питали, але чи працював він, з цього не видно — «не питали» було б неправдою.
  const during = probed();
  await probes(during, { '01:20': 200, '02:21': 504, '03:22': 429, '04:23': 200 });
  const d = during.report(kyiv('04:30'));
  assert.match(d, /не відповів на запит картки акта о 02:21 \(код 504\)\. .+; потім до 04:23 про картки актів нічого не відомо, а о 04:23 портал уже відповів\./);
  assert.doesNotMatch(d, /не питали/);
});

test('проба: одна на годину, повз кеш, без повтору, через ту саму чергу й добовий ліміт, без квоти людини', async () => {
  const w = probed({ RADA_PACE_SECONDS: '0.2' });
  const starts = recordStarts(w.client);
  await w.client.getCard('254к/96-вр'); // свіжа картка вже в кеші
  assert.equal(await w.probe.tick(), false, 'справжній запит щойно був');
  assert.equal(count(PROBE_CARD), 1);
  Date.now = () => realNow() + 61 * 60_000;
  try {
    fake.state.fail = { [PROBE_CARD]: [504, 504] };
    const [a, b] = await Promise.all([runWithKey('k1', () => w.probe.tick()), w.probe.tick(), w.client.getCard('1315-18')]);
    assert.deepEqual([a, b], [true, false], 'дві проби водночас не йдуть');
    assert.equal(count(PROBE_CARD), 2, 'кеш не заступив проби, повтору немає');
    assert.ok(starts.at(-1) - starts.at(-2) >= 200, 'пауза — та сама');
    assert.equal(await w.probe.tick(), false, 'після збою — теж через годину');
  } finally {
    Date.now = realNow;
  }
  assert.ok(fake.requests.every((r) => r.ua === 'OpenData'));
  assert.deepEqual(w.client.keyUsage.keys, {}, 'квоти людини проба не витрачає');
});

test('за останню годину був справжній запит — проби немає, його результат є у зведенні; перезапуск проби не додає', async () => {
  const w = probed();
  await probes(w, { '01:20': 200 });
  fake.state.fail = { [CARD]: [503] };
  await w.at(kyiv('02:00'), () => assert.rejects(w.client.getCard('1315-18', { fresh: true, mayRetry: () => false })));
  fake.requests.length = 0;
  assert.equal(await w.at(kyiv('02:30')), false);
  const restarted = probed({}, w.dir);
  assert.equal(await restarted.at(kyiv('02:40')), false, 'час останнього запиту — на диску');
  assert.equal(fake.requests.length, 0);
  fake.state.fail = {};
  assert.equal(await restarted.at(kyiv('03:01')), true);
  assert.match(restarted.report(kyiv('03:10')), /портал не відповідав на запити карток актів з 02:00 до 03:01 \(код 503\).+почався між 01:20 і 02:00/);
});

test('без проби: між запитами людей — «не перевірялося», тривалість збою не вигадана', async () => {
  const w = probed();
  const person = (hm, day, code) => {
    fake.state.fail = code === 200 ? {} : { [CARD]: [code] };
    return w.at(kyiv(hm, day), () => w.client.getCard('1315-18', { fresh: true, mayRetry: () => false }).catch(() => {}));
  };
  await person('18:00', 24, 200);
  await person('22:00', 24, 504);
  await person('08:00', 25, 200);
  const t = w.report(kyiv('08:10'));
  assert.match(t, /24\.12: портал не відповів на запит картки акта о 22:00 \(код 504\)/);
  assert.match(t, /почався між 18:00 і 22:00; потім до 08:00 25\.12 про картки актів нічого не відомо, а о 08:00 25\.12 портал уже відповів/);
  assert.doesNotMatch(t, /з 22:00 до/);
});

test('часті запити людей: однакові відповіді журнал не роздувають, а межа збою лишається точною', async () => {
  const w = probed();
  const lines = () => fs.readFileSync(path.join(w.dir, USAGE_LOG_FILE), 'utf8').trim().split('\n').length;
  const person = (hm, code) => {
    fake.state.fail = code ? { [CARD]: [code] } : {};
    return w.at(kyiv(hm), () => w.client.getCard('1315-18', { fresh: true, mayRetry: () => false }).catch(() => {}));
  };
  for (let m = 10; m < 19; m++) await person(`02:${m}`);
  assert.equal(lines(), 1, 'дев’ять однакових відповідей за 10 хв — один рядок');
  await person('02:19', 504);
  assert.equal(lines(), 3, 'перед зміною стану дописано й останню відповідь');
  await person('02:25', 504);
  await person('02:26');
  assert.match(w.report(kyiv('02:30')), /з 02:19 до 02:26 \(код 504\)\. Збій почався між 02:18 і 02:19, закінчився між 02:25 і 02:26/);
});

test('тексти не віддає, а картки віддає — так і сказано; короткі збої — одним рядком', async () => {
  const w = probed();
  await probes(w, { '01:20': 200 });
  await w.at(kyiv('01:30'), () => w.client.getCard('1315-18'));
  const text = (hm, code) => {
    fake.state.fail = code ? { [TEXT]: [code] } : {};
    return w.at(kyiv(hm), () => w.client.getText('1315-18', null, { mayRetry: () => false }).catch(() => {}));
  };
  await text('01:40', 504);
  await probes(w, { '02:41': 200 });
  await text('02:50', 504);
  await text('03:00');
  const t = w.report(kyiv('03:05'));
  assert.match(t, /25\.12: портал не відповідав на запити текстів актів з 01:40 до 03:00 \(код 504\)/);
  assert.doesNotMatch(t, /карт/, 'картки портал віддавав');
  // Одна помилка, за хвилину — вже відповідає.
  const s = probed();
  await probes(s, { '01:20': 200, '02:21': 500 });
  const person = (hm, code) => {
    fake.state.fail = code ? { [CARD]: [code] } : {};
    return s.at(kyiv(hm), () => s.client.getCard('1315-18', { fresh: true, mayRetry: () => false }).catch(() => {}));
  };
  await person('02:22');
  const wide = s.report(kyiv('02:23'));
  assert.doesNotMatch(wide, /Коротких/, 'помилку бачили хвилину, але збій міг тривати годину');
  assert.match(wide, /з 02:21 до 02:22 \(код 500\)\. Збій почався між 01:20 і 02:21/);
  await person('02:24', 503);
  await person('02:25');
  assert.match(s.report(kyiv('02:30')), /Коротких збоїв, до 5 хвилин: 1 \(код 503 — 1\)/);
});

test('відмовляє і картка, і текст: про кожне — свій рядок', async () => {
  const w = probed();
  // Картка акта вже в кеші, тож портал питають лише про текст.
  await w.at(kyiv('01:00'), () => w.client.getCard('1315-18'));
  await probes(w, { '02:01': 504 });
  fake.state.fail = { [TEXT]: [504] };
  await w.at(kyiv('02:20'), () => w.client.getText('1315-18', null, { mayRetry: () => false }).catch(() => {}));
  const t = w.report(kyiv('03:10'));
  assert.equal(outages(t).length, 2, t);
  assert.match(t, /портал не відповідає на запити карток актів з 02:01 і досі .+ остання перевірка — 02:01\./);
  assert.match(t, /портал не відповідає на запити текстів актів з 02:20 і досі \(код 504\)\. Коли почався збій, невідомо; остання перевірка — 02:20\./);
  await probes(w, { '03:21': 504, '04:22': 200 });
  assert.match(w.report(kyiv('05:00')), /на запити карток актів з 02:01 до 04:22 \(код 504\)\. Збій почався між 01:00 і 02:01, закінчився між 03:21 і 04:22\./);
});

const outages = (t) => t.split('\n').filter((l) => l.startsWith('  • ') && l.includes('портал '));
/** Зведення з готових записів: ['01:20', 'card', 200], ['22:00', 'text', 504, 24] … */
const reportOf = (now, ...obs) => {
  const file = path.join(newDir(), USAGE_LOG_FILE);
  const log = new UsageLog(file, { now: () => kyiv(now) });
  for (const [hm, portal, code, day = 25] of obs) {
    fs.appendFileSync(file, `${JSON.stringify({ time: new Date(kyiv(hm, day)).toISOString(), portal, ok: code === 200, ...(code !== 200 && { code }) })}\n`);
  }
  const t = usageText({ log, saved: false, probe: true, feedbackFile: '', days: 1, tools: [], now: new Date(kyiv(now)) });
  return { t, lines: outages(t) };
};

test('збій через північ, мовчання всередині збою', () => {
  const a = reportOf('02:00', ['22:50', 'card', 200, 24], ['23:55', 'card', 504, 24], ['00:56', 'card', 504], ['01:50', 'card', 200]);
  assert.match(a.t, /24\.12: портал не відповідав на запити карток актів з 23:55 до 01:50 25\.12 .+почався між 22:50 і 23:55, закінчився між 00:56 25\.12 і 01:50 25\.12\./);
  // Чи тривав збій увесь цей час, невідомо — два записи, а не один вигаданий проміжок.
  const b = reportOf('06:00', ['01:00', 'card', 504], ['05:00', 'card', 504], ['05:30', 'card', 200]);
  assert.equal(b.lines.length, 2, b.t);
  assert.match(b.lines[0], /не відповів на запит картки акта о 01:00 .+; потім до 05:00 про картки актів нічого не відомо, а о 05:00 портал знову не відповів\./);
  assert.match(b.lines[1], /з 05:00 до 05:30 .+Коли почався збій, невідомо: попередня записана відповідь, о 01:00, — теж помилка, закінчився між 05:00 і 05:30\./);
});

test('картки й тексти — окремо: одне не закінчує, не подовжує й не скорочує збою іншого', () => {
  const a = reportOf('03:20', ['01:30', 'text', 200], ['02:00', 'text', 504], ['02:20', 'card', 200], ['02:30', 'text', 504], ['02:40', 'card', 504], ['03:00', 'text', 200], ['03:10', 'card', 200]);
  assert.equal(a.lines.length, 2, a.t);
  assert.match(a.lines[0], /текстів актів з 02:00 до 03:00 .+закінчився між 02:30 і 03:00\./);
  assert.match(a.lines[1], /карток актів з 02:40 до 03:10 .+почався між 02:20 і 02:40, закінчився між 02:40 і 03:10\./);
  const b = reportOf('09:40', ['08:00', 'card', 200], ['09:00', 'card', 504], ['09:10', 'text', 504], ['09:20', 'text', 200], ['09:30', 'card', 200]);
  assert.match(b.lines[0], /карток актів з 09:00 до 09:30 .+закінчився між 09:00 і 09:30\./);
  assert.match(b.lines[1], /текстів актів з 09:10 до 09:20 /);
  // Вдалий текст за хвилину до збою карток не робить його коротким: картки могли не працювати від 08:05.
  const c = reportOf('09:30', ['08:05', 'card', 200], ['09:00', 'text', 200], ['09:01', 'text', 504], ['09:02', 'card', 504], ['09:03', 'card', 200]);
  assert.doesNotMatch(c.t, /Коротких/);
  assert.match(c.t, /карток актів з 09:02 до 09:03 .+почався між 08:05 і 09:02/);
  const d = reportOf('09:30', ['08:00', 'card', 200], ['09:00', 'card', 504], ['09:10', 'text', 200], ['09:20', 'text', 504]);
  assert.match(d.lines[0], /карток актів з 09:00 і досі .+остання перевірка — 09:00\./);
  assert.match(d.lines[1], /текстів актів з 09:20 і досі .+остання перевірка — 09:20\./);
});

test('помилка з вдалим повтором за секунди — «о 09:01», а не «з 09:01 до 09:01»; період починається всередині збою', () => {
  const a = reportOf('09:30', ['08:00', 'card', 200], ['09:01:10', 'card', 504], ['09:01:16', 'card', 200]);
  assert.match(a.t, /25\.12: портал не відповів на запит картки акта о 09:01 \(код 504\)\. Збій почався між 08:00 і 09:01, закінчився о 09:01\./);
  const b = reportOf('08:30', ['05:00', 'card', 200, 24], ['06:00', 'card', 504, 24], ['07:01', 'card', 504, 24], ['08:02', 'card', 504, 24], ['09:03', 'card', 200, 24]);
  assert.match(b.t, /24\.12: портал не відповідав на запити карток актів з 06:00 до 09:03 /, 'збій — від справжнього початку, а не від початку періоду');
});

test('питали лише картки — про тексти так і сказано: «нічого не відомо», а не лише «збоїв не помічено»', () => {
  const cards = reportOf('03:00', ['01:00', 'card', 200], ['02:00', 'card', 200]);
  assert.match(cards.t, /Збоїв не помічено\.\n {2}Про тексти актів нічого не відомо: за цей період у журналі немає жодної відповіді порталу на такий запит\./);
  assert.doesNotMatch(reportOf('03:00', ['01:00', 'card', 200], ['02:00', 'text', 200]).t, /нічого не відомо/);
});

test('зведення не склалося — причина (у ній може бути шлях на сервері) людині не показується', async () => {
  const s = await connect(mk(), { usageReport: () => { throw new Error("ENOENT: 'C:\\дані\\access-log.jsonl'"); } });
  const r = await s.call('usage_report', {});
  assert.equal(r.isError, true);
  assert.equal(textOf(r), 'Зведення не складено: помилка на сервері. Причина — у журналі сервера.');
  await s.close();
});

/** Усі послідовності з 1–3 відповідей з кожним поєднанням пауз 2, 60 і 100 хв; усі з 4 — з паузами, що чергуються (більше — задовго для набору тестів). */
function* sequences() {
  const STEPS = [2, 60, 100];
  const pick = (base, len, n) => Array.from({ length: len }, (_, i) => Math.floor(n / base ** i) % base);
  const obs = (kinds, steps) => {
    let t = kyiv('00:10');
    return kinds.map((k, i) => ({ t: (t += i ? steps[i - 1] * 60_000 : 0), portal: k < 2 ? 'card' : 'text', ok: k % 2 === 0, ...(k % 2 && { code: 504 }) }));
  };
  for (let len = 1; len <= 3; len++) {
    for (let k = 0; k < 4 ** len; k++) for (let g = 0; g < 3 ** (len - 1); g++) yield obs(pick(4, len, k), pick(3, len - 1, g).map((i) => STEPS[i]));
  }
  for (let k = 0; k < 4 ** 4; k++) yield obs(pick(4, 4, k), [[2, 2, 2], [60, 60, 60], [60, 2, 100], [2, 100, 60], [2, 60, 2]][k % 5]);
}

/** Звіряє кожен рядок про збій із самими відповідями; повертає перше хибне твердження або ''. */
function wrongClaim(obs, now, t) {
  const HM = '(\\d\\d:\\d\\d)';
  const LINE = new RegExp(
    `^  • 25\\.12: портал (?:не відповідав на запити|не відповідає на запити|не відповів на запит) (карток актів|картки акта|текстів актів|тексту акта) (?:о ${HM}|з ${HM} (?:(і досі)|(до|щонайменше до) ${HM})) \\(код 504\\)\\. ` +
      `(?:Збій почався між ${HM} і ${HM}|Коли почався збій, невідомо(?:: попередня записана відповідь, о ${HM}, — теж помилка)?)` +
      `(?:, закінчився між ${HM} і ${HM}|; остання перевірка — ${HM}|; після ${HM} про (картки|тексти) актів нічого не відомо|; потім до ${HM} про (картки|тексти) актів нічого не відомо, а о ${HM} портал (уже відповів|знову не відповів))\\.$`,
  );
  const hm = (o) => new Date(o.t + 2 * 3_600_000).toISOString().slice(11, 16);
  const covered = new Set();
  for (const l of outages(t)) {
    const m = l.match(LINE);
    if (!m) return `незрозумілий рядок: ${l}`;
    const [, what, single, from, still, upTo, to, before, first, badBefore, last, end, checked, quiet, quietKind, next, nextKind, next2, nextWas] = m;
    const kind = what.startsWith('карт') ? 'card' : 'text';
    const own = obs.filter((o) => o.portal === kind);
    const i = own.findIndex((o) => hm(o) === (single ?? from));
    if (i < 0 || own[i].ok) return `початок не відмова: ${l}`;
    const prev = own[i - 1];
    if (before ? !prev?.ok || hm(prev) !== before || first !== hm(own[i]) : badBefore ? !prev || prev.ok || hm(prev) !== badBefore : prev) return `хибне «почався»: ${l}`;
    // Відмови збою: від першої до останньої, яку рядок називає.
    const lastHm = single ?? last ?? checked ?? to;
    const j = own.findIndex((o) => hm(o) === lastHm);
    if (j < i || own.slice(i, j + 1).some((o) => o.ok)) return `усередині збою була вдала відповідь: ${l}`;
    const after = own[j + 1];
    const span = own.slice(i, upTo === 'до' ? j + 2 : j + 1);
    if (span.some((o, n) => n && o.t - span[n - 1].t > 90 * 60_000)) return `усередині збою — мовчання понад 90 хв: ${l}`;
    if (upTo === 'до' && (!after?.ok || hm(after) !== end || end !== to)) return `хибний кінець: ${l}`;
    if (still && (after || now - own[j].t > 90 * 60_000)) return `хибне «і досі»: ${l}`;
    if (quiet && (after || quiet !== lastHm || now - own[j].t <= 90 * 60_000)) return `хибне «після … нічого не відомо»: ${l}`;
    if (next && (!after || hm(after) !== next || next2 !== next || after.ok !== (nextWas === 'уже відповів'))) return `хибне «потім»: ${l}`;
    if ((quietKind ?? nextKind) && (quietKind ?? nextKind).startsWith('карт') !== (kind === 'card')) return `не той вид: ${l}`;
    for (const o of own.slice(i, j + 1)) {
      if (covered.has(o)) return `відмову названо двічі: ${l}`;
      covered.add(o);
    }
  }
  // Решта відмов — лише короткі збої: між двома вдалими відповідями того самого виду менше ніж 5 хвилин.
  let short = 0;
  for (const kind of ['card', 'text']) {
    const own = obs.filter((o) => o.portal === kind);
    own.forEach((o, i) => {
      if (o.ok || own[i - 1]?.ok !== true) return;
      const j = own.findIndex((x, n) => n > i && x.ok);
      if (j < 0 || own[j].t - own[i - 1].t >= 5 * 60_000) return;
      short++;
      own.slice(i, j).forEach((x) => covered.add(x));
    });
  }
  if (Number(t.match(/Коротких збоїв, до 5 хвилин: (\d+)/)?.[1] ?? 0) !== short) return `коротких має бути ${short}`;
  for (const [kind, name] of [['card', 'картки'], ['text', 'тексти']]) {
    if (t.includes(`Про ${name} актів нічого не відомо: `) === obs.some((o) => o.portal === kind)) return `хибне «про ${name} нічого не відомо» або про це не сказано`;
  }
  const lost = obs.find((o) => !o.ok && !covered.has(o));
  return lost ? `відмови о ${hm(lost)} у зведенні немає` : '';
}

test('перебір послідовностей відповідей: кожне твердження про збій — правда, жодна відмова не зникла', () => {
  let n = 0;
  for (const obs of sequences()) {
    const now = obs.at(-1).t + (n % 2 ? 10 : 100) * 60_000;
    const t = buildReport({ entries: [], portal: obs, days: 1, now: new Date(now) });
    const wrong = wrongClaim(obs, now, t);
    if (wrong) assert.fail(`${wrong}\n${obs.map((o) => `${new Date(o.t + 7_200_000).toISOString().slice(11, 16)} ${o.portal} ${o.ok ? 200 : 504}`).join('; ')}\n${t}`);
    n++;
  }
  assert.equal(n, 884);
});

test('HTTP: проба — лише з RADA_PORTAL_PROBE; рядків у stdout і лічильників людей вона не додає', async () => {
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_ACCESS_LOG: _l, RADA_FEEDBACK_FILE: _f, RADA_ACCESS_LOG_SAVE: _a, RADA_PORTAL_PROBE: _p, ...rest } = process.env;
  const cache = newDir();
  const run = async (extra, asks = false) => {
    fake.requests.length = 0;
    const r = await startHttp({ env: { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: cache, RADA_ACCESS_LOG: 'on', ...extra } });
    try {
      // Проба має бути — чекаємо на її рядок (пишеться після відповіді порталу); не має бути — даємо їй час з'явитися.
      if (asks) await waitFor(() => fs.existsSync(path.join(cache, USAGE_LOG_FILE)), 'рядок про пробу');
      else await new Promise((res) => setTimeout(res, 1500));
      await new Promise((res) => setTimeout(res, 200));
      return { asked: paths(), stdout: r.out.stdout };
    } finally {
      await r.stop();
    }
  };
  assert.deepEqual(await run({}), { asked: [], stdout: '' }, 'типово — жодного запиту');
  assert.equal(fs.existsSync(path.join(cache, USAGE_LOG_FILE)), false);
  assert.deepEqual(await run({ RADA_PORTAL_PROBE: 'on' }, true), { asked: [PROBE_CARD], stdout: '' });
  assert.match(fs.readFileSync(path.join(cache, USAGE_LOG_FILE), 'utf8'), /^\{"time":"[^"]+","portal":"card","ok":true\}\n$/);
  assert.deepEqual((await run({ RADA_PORTAL_PROBE: 'on' })).asked, [], 'перезапуск за годину — без нової проби');
});
