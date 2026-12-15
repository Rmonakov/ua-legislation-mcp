// Ворота (scripts/gate.mjs): що вважається погіршенням і якими кодами виходу це показано. Без мережі: кеш заповнює
// імітація порталу, справи вигадані, «гілка» — тимчасовий репозиторій з копією src/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, compare, confirmKey } from '../scripts/lib/gate-compare.mjs';
import { readCases } from '../scripts/lib/offline.mjs';
import { loadConfig } from '../src/config.js';
import { IndexStore } from '../src/index-store.js';
import { RadaClient } from '../src/rada-client.js';
import { startFakeRada } from './fake-rada.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ─── Правила порівняння ───────────────────────────────────────────────────

const ins = (line, status, x = {}) => ({ line, status, nreg: '1-20', eId: `art_${line}`, element: `стаття ${line}`, op: 'restate', raw: `зміна ${line}`, hash: 'h', ...x });
const ref = (line, state, x = {}) => ({ line, state, nreg: '1-20', ref: `стаття ${line}`, eId: state === 'found' ? `art_${line}` : null, mention: `згадка ${line}`, hash: 'h', ...x });
const run = (items, refs, x = {}) => ({
  amendments: { indexDate: 1, cases: [{ id: 'A', items, table: { checked: 0, matched: 0 }, ...x.a }] },
  references: { indexDate: 1, cases: [{ id: 'R', items: refs, quotes: [], acts: 1, unresolved: 0, ...x.r }] },
});
const LIST = { amendments: [{ id: 'A', labels: [] }], references: [{ id: 'R' }] };
const BASE = run([ins(1, 'ok'), ins(2, 'no_words'), ins(3, 'unrecognized')], [ref(1, 'found'), ref(2, 'missing'), ref(3, 'unchecked')]);

test('ворота: без змін — 0', () => {
  const r = compare(BASE, structuredClone(BASE), LIST);
  assert.equal(r.code, 0);
  assert.deepEqual([r.worse, r.unverifiable], [[], []]);
  assert.deepEqual(r.numbers.amendments.помилки, [1, 1]);
});

test('ворота: нове «можна застосувати», «є» чи «дослівно» — 1, доки не підтверджено', () => {
  const head = run([ins(1, 'ok'), ins(2, 'ok'), ins(3, 'unrecognized')], [ref(1, 'found'), ref(2, 'found'), ref(3, 'unchecked')], { r: { quotes: [{ line: 5, nreg: '1-20', status: 'exact', quote: 'слова' }] } });
  const r = compare(BASE, head, LIST);
  assert.equal(r.code, 1);
  assert.match(r.worse.join('\n'), /«можна застосувати» — 1, «є» — 1, «дослівно» — 1/);
  // Помилок і «НЕМАЄ» стало менше — але це нічого не доводить.
  assert.equal(r.worse.length, 1);

  const ok = r.lists.newPositives.map((x) => ({ key: x.key, verdict: 'правильно' }));
  assert.equal(compare(BASE, head, LIST, ok).code, 0);
  assert.equal(compare(BASE, head, LIST, ok.map((x) => ({ ...x, verdict: '' }))).code, 1); // порожня позначка — не підтвердження
  const bad = compare(BASE, head, LIST, [{ ...ok[0], verdict: 'хибно' }, ok[1], ok[2]]);
  assert.equal(bad.code, 1);
  assert.match(bad.worse[0], /визнала хибними/);
  // Підтверджували інший текст елемента — підтвердження не діє.
  assert.notEqual(confirmKey('element', 'R', ref(2, 'found')), confirmKey('element', 'R', ref(2, 'found', { hash: 'інший' })));
});

test('ворота: «так» про інший елемент того самого рядка — теж нове; інші межі того самого елемента — лише показано', () => {
  const other = run([ins(1, 'ok', { eId: 'art_9' }), ins(2, 'no_words'), ins(3, 'unrecognized')], [ref(1, 'found', { eId: 'att_2__art_1' }), ref(2, 'missing'), ref(3, 'unchecked')]);
  const r = compare(BASE, other, LIST);
  assert.equal(r.code, 1);
  assert.equal(r.lists.newPositives.length, 2);
  assert.equal(r.lists.lost.length, 2);

  const longer = structuredClone(BASE);
  longer.references.cases[0].items[0].hash = 'довший';
  const m = compare(BASE, longer, LIST);
  assert.equal(m.code, 0);
  assert.equal(m.lists.moved.length, 1);
});

test('ворота: друга однакова зміна в тому самому рядку — нове «можна застосувати»', () => {
  const twice = run([ins(1, 'ok'), ins(1, 'ok', { raw: 'ще одна' }), ins(2, 'no_words'), ins(3, 'unrecognized')], BASE.references.cases[0].items);
  const r = compare(BASE, twice, LIST);
  assert.equal(r.code, 1);
  assert.equal(r.lists.newPositives[0].after.raw, 'ще одна');
});

test('ворота: більше помилок чи «НЕМАЄ», зникла справжня помилка, збій — 1', () => {
  const same = BASE.references.cases[0].items;
  assert.match(compare(BASE, run([ins(1, 'no_element'), ins(2, 'no_words'), ins(3, 'unrecognized')], same), LIST).worse.join(), /помилок у перевірці змін більше, ніж у main: 1 → 2/);
  assert.match(compare(BASE, run(BASE.amendments.cases[0].items, [ref(1, 'missing'), ref(2, 'missing'), ref(3, 'unchecked')]), LIST).worse.join(), /«НЕМАЄ» більше, ніж у main: 1 → 2/);

  const labelled = { ...LIST, amendments: [{ id: 'A', labels: [{ line: 2, verdict: 'справжня' }] }] };
  const softer = run([ins(1, 'ok'), ins(2, 'unrecognized'), ins(3, 'unrecognized')], same);
  assert.equal(compare(BASE, softer, LIST).code, 0);
  assert.match(compare(BASE, softer, labelled).worse.join(), /визнала справжніми: 1/);

  const crash = structuredClone(BASE);
  crash.amendments.cases[0] = { id: 'A', error: 'x is not a function' };
  const c = compare(BASE, crash, LIST);
  assert.equal(c.code, 1);
  assert.match(c.worse.join(), /збої, яких немає в main: 1/);
});

test('ворота: зникло більше «так», ніж дозволяє межа, — 1', () => {
  const many = (n, state) => run([ins(1, 'ok')], Array.from({ length: n }, (_, i) => ref(i + 1, state)));
  const n = LIMITS.lostFound;
  const part = (k) => run([ins(1, 'ok')], Array.from({ length: 40 }, (_, i) => ref(i + 1, i < k ? 'unchecked' : 'found')));
  assert.equal(compare(many(40, 'found'), part(n), LIST).code, 0);
  assert.match(compare(many(40, 'found'), part(n + 1), LIST).worse.join(), new RegExp(`зникло «є»: ${n + 1}`));
});

test('ворота: нема з чим порівняти — 2, і це не «пройдено»', () => {
  const offline = run([ins(1, 'offline'), ins(2, 'no_words'), ins(3, 'unrecognized')], BASE.references.cases[0].items);
  const r = compare(BASE, offline, LIST);
  assert.equal(r.code, 2);
  assert.match(r.unverifiable.join(), /гілці бракує кешу/);

  assert.equal(compare(BASE, { ...BASE, references: { indexDate: 2, cases: BASE.references.cases } }, LIST).code, 2); // інший перелік документів
  assert.equal(compare(BASE, { ...BASE, references: { indexDate: 1, cases: [] } }, LIST).code, 2); // справа зникла
  assert.equal(compare(BASE, BASE, { amendments: [], references: [] }).code, 2); // порожній список
  const noCache = run(BASE.amendments.cases[0].items, [ref(1, 'offline'), ref(2, 'offline'), ref(3, 'found')]);
  assert.equal(compare(noCache, noCache, LIST).code, 2); // кешу немає й у main
  // І гірше, і не все перевірено — 1: погіршення вже доведено.
  const both = run([ins(1, 'offline'), ins(2, 'no_words'), ins(3, 'no_element')], BASE.references.cases[0].items);
  assert.equal(compare(BASE, both, LIST).code, 1);
});

// ─── Увесь шлях: репозиторій, дві версії коду, корпус, кеш ────────────────

let tmp;
let repo;
let env;
let fake;
const SECRET = 'Вигадана справа 77-КТ';
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const gate = (args = [], extra = {}) => {
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'gate.mjs'), ...args], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const reports = () => fs.readdirSync(path.join(tmp, 'reports')).filter((f) => f.endsWith('.md')).sort();
/** Змінює код «гілки» і повертає його назад після перевірки. */
async function degraded(file, from, to, check) {
  const f = path.join(repo, 'src', file);
  const was = fs.readFileSync(f, 'utf8');
  assert.equal(was.split(from).length, 2, `у ${file} має бути рівно одне місце «${from}»`);
  fs.writeFileSync(f, was.replace(from, () => to));
  try {
    await check();
  } finally {
    fs.writeFileSync(f, was);
  }
}

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-gate-')));
  fake = await startFakeRada();
  const cacheDir = path.join(tmp, 'cache');
  const vars = { RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: cacheDir };
  const client = new RadaClient(loadConfig(vars));
  await new IndexStore(client, client.cfg).ensure();
  await client.getDicts();
  await client.getCard('1315-18');
  await client.getText('1315-18', '20250828');

  const cases = path.join(tmp, SECRET);
  fs.mkdirSync(cases);
  fs.writeFileSync(path.join(cases, 'зміни.txt'), [
    'У Законі України від 05.06.2014 № 1315-VII «Про стандартизацію»:',
    '1) частину другу статті 23 викласти в такій редакції:',
    '«2. Друга частина тестової статті зі змінами.»;',
    '2) у частині другій статті 23 слова «слова, яких там немає» замінити словами «інші слова».',
  ].join('\n'));
  fs.writeFileSync(path.join(cases, 'висновок.txt'), 'Відповідно до частини другої статті 23 та статті 999 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» проєкт погоджено.\n');
  fs.writeFileSync(path.join(tmp, 'cases.json'), JSON.stringify({
    amendments: [{ id: SECRET, date: '20251001', changes: [`${SECRET}/зміни.txt`], tables: [] }],
    references: [{ id: SECRET, date: '20251001', file: `${SECRET}/висновок.txt` }],
  }));
  fs.writeFileSync(path.join(tmp, 'gate.json'), JSON.stringify({ cases: path.join(tmp, 'cases.json'), mainDir: path.join(tmp, 'main'), reportsDir: path.join(tmp, 'reports'), minAmendments: 1, minReferences: 1 }));
  env = { ...process.env, ...vars, RADA_GATE_CONFIG: path.join(tmp, 'gate.json') };
  delete env.NODE_TEST_CONTEXT;
  delete env.npm_execpath;

  repo = path.join(tmp, 'repo');
  fs.cpSync(path.join(REPO, 'src'), path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'gate-test', version: '0.0.0', type: 'module', scripts: { test: 'node check.mjs' } }));
  fs.writeFileSync(path.join(repo, 'check.mjs'), '');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'main');
  git('switch', '-q', '-c', 'night/1-proba');
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('gate: той самий код — 0; корпус не запускається або (--full) дає ті самі числа', () => {
  const quick = gate();
  assert.equal(quick.code, 0, quick.out);
  assert.match(quick.out, /Корпус: не запускався: код сервера .* той самий/);
  const requests = fake.requests.length;
  const full = gate(['--full']);
  assert.equal(full.code, 0, full.out);
  assert.match(full.out, /можна застосувати: 1 → 1/);
  assert.match(full.out, /помилки: 1 → 1/);
  assert.match(full.out, /є: 1 → 1/);
  assert.match(full.out, /НЕМАЄ: 1 → 1/);
  assert.match(full.out, /Підсумок: ПРОЙДЕНО, код 0/);
  assert.equal(fake.requests.length, requests, 'ворота не роблять запитів до порталу');
});

test('gate: хибне «є» на погіршеній гілці — 1; у stdout немає ні назв справ, ні цитат, приклади — у звіті', async () => {
  await degraded('check-references.js', ': { ref, found: false, error: loc.error,', ': { ref, found: true, path: ref, eId: null, error: loc.error,', () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Гірше: нові непідтверджені відповіді: «є» — 1/);
    assert.doesNotMatch(r.out, /77-КТ|яких там немає|проєкт погоджено/);
    const text = fs.readFileSync(path.join(tmp, 'reports', reports().at(-1)), 'utf8');
    assert.match(text, /77-КТ[\s\S]*main: missing[\s\S]*гілка: found/);

    // Підтвердження з файлу поруч зі звітом: «правильно» — пройдено.
    const list = fs.readdirSync(path.join(tmp, 'reports')).filter((f) => f.endsWith('-nepidtverdzheni.json')).sort().at(-1);
    const rows = JSON.parse(fs.readFileSync(path.join(tmp, 'reports', list), 'utf8'));
    const confirmed = path.join(tmp, 'reports', 'confirmed.json');
    fs.writeFileSync(confirmed, JSON.stringify(rows.map((x) => ({ ...x, verdict: 'правильно' }))));
    assert.equal(gate().code, 0);
    fs.rmSync(confirmed);
  });
});

test('gate: хибне «можна застосувати» і зайве «НЕМАЄ» — 1', async () => {
  await degraded('check-amendments.js', 'let r = a.results?.[k];', "let r = a.results?.[k];\n      if (r?.status === 'no_words') r = { ...r, status: 'ok' };", () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /«можна застосувати» — 1/);
  });
  await degraded('check-references.js', 'return loc.found ? {', 'return loc.found && !ref ? {', () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /«НЕМАЄ» більше, ніж у main: 1 → 2/);
  });
});

test('gate: код 2 — немає конфігурації, файлів корпусу, кешу чи версії для порівняння', () => {
  const none = gate([], { RADA_GATE_CONFIG: path.join(tmp, 'немає.json') });
  assert.equal(none.code, 2, none.out);
  assert.match(none.out, /немає файлу конфігурації[\s\S]*НЕ ВДАЛОСЯ ПЕРЕВІРИТИ \(це не «пройдено»\), код 2/);

  const conf = JSON.parse(fs.readFileSync(path.join(tmp, 'gate.json'), 'utf8'));
  const alt = path.join(tmp, 'alt.json');
  const withConf = (x) => {
    fs.writeFileSync(alt, JSON.stringify({ ...conf, ...x }));
    return gate(['--full'], { RADA_GATE_CONFIG: alt });
  };
  assert.match(withConf({ cases: 'cases.json' }).out, /«cases» має бути абсолютним шляхом[\s\S]*код 2/);
  assert.match(withConf({ minAmendments: 5 }).out, /має бути не менше 5[\s\S]*код 2/);
  fs.writeFileSync(path.join(tmp, 'broken.json'), JSON.stringify({ amendments: [{ id: 'x', changes: ['немає.txt'] }], references: [{ id: 'y', file: 'немає.txt' }] }));
  assert.match(withConf({ cases: path.join(tmp, 'broken.json') }).out, /немає 2 файлів зі списку справ[\s\S]*код 2/);

  const empty = gate(['--full'], { RADA_CACHE_DIR: path.join(tmp, 'порожній-кеш') });
  assert.equal(empty.code, 2, empty.out);
  assert.equal(gate(['--base', 'v9.9.9']).code, 2);
});

test('gate: тести не пройдено — 1, корпус не запускається', () => {
  fs.writeFileSync(path.join(repo, 'check.mjs'), 'process.exit(1);');
  try {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Гірше: тести не пройдено/);
    assert.match(r.out, /Корпус: не запускався, бо тести не пройдено/);
  } finally {
    fs.writeFileSync(path.join(repo, 'check.mjs'), '');
  }
});

test('список справ: відносні шляхи — від теки списку, shard ділить без втрат', () => {
  const list = path.join(tmp, 'many.json');
  fs.writeFileSync(list, JSON.stringify({ amendments: Array.from({ length: 7 }, (_, i) => ({ id: String(i), changes: ['a.txt'] })), references: [] }));
  const ids = [1, 2, 3].flatMap((k) => readCases(list, 'amendments', `${k}/3`).map((c) => c.id));
  assert.deepEqual(ids.sort(), ['0', '1', '2', '3', '4', '5', '6']);
  assert.equal(readCases(list, 'amendments')[0].changes[0], path.join(tmp, 'a.txt'));
  assert.throws(() => readCases(list, 'amendments', '4/3'), /shard/);
});
