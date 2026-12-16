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

const ins = (line, status, x = {}) => ({ line, status, nreg: '1-20', eId: `art_${line}`, element: `стаття ${line}`, op: 'restate', raw: `зміна ${line}`, hash: 'h', change: 'c', result: status === 'ok' ? 'r' : null, ...x });
const ref = (line, state, x = {}) => ({ line, state, nreg: '1-20', ref: `стаття ${line}`, eId: state === 'found' ? `art_${line}` : null, mention: `згадка ${line}`, hash: 'h', ...x });
const run = (items, refs, x = {}) => ({
  amendments: { indexDate: 1, cases: [{ id: 'A', items, table: { checked: 0, matched: 0 }, ...x.a }] },
  references: { indexDate: 1, cases: [{ id: 'R', items: refs, quotes: [], acts: [], unresolved: 0, ...x.r }] },
});
const LIST = { amendments: [{ id: 'A', labels: [] }], references: [{ id: 'R' }] };
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const act = (line, x = {}) => ({ line, mention: `згадка ${line}`, nreg: '1-20', status: 'чинний', notes: [], ...x });
const quote = (line, status, x = {}) => ({ line, nreg: '1-20', status, quote: `слова ${line}`, hash: 'h', ...x });
/** Перевіряє обидва боки межі: рівно стільки — пройдено, на одне більше — код 1 з поясненням. */
function atLimit(limit, make, why) {
  for (const [n, code] of [[limit, 0], [limit + 1, 1]]) {
    const r = compare(...make(n), LIST);
    assert.equal(r.code, code, `${why}, ${n}: ${[...r.worse, ...r.unverifiable].join('; ')}`);
    if (code) assert.match(r.worse.join('\n'), why);
  }
}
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

test('ворота: «так» про інший елемент чи про інший текст того самого елемента — теж нове', () => {
  const other = run([ins(1, 'ok', { eId: 'art_9' }), ins(2, 'no_words'), ins(3, 'unrecognized')], [ref(1, 'found', { eId: 'att_2__art_1' }), ref(2, 'missing'), ref(3, 'unchecked')]);
  const r = compare(BASE, other, LIST);
  assert.equal(r.code, 1);
  assert.equal(r.lists.newPositives.length, 2);

  const longer = structuredClone(BASE);
  longer.references.cases[0].items[0].hash = 'довший';
  const m = compare(BASE, longer, LIST);
  assert.equal(m.code, 1);
  assert.match(m.worse.join(), /«є» — 1; з них 1 — «так» було й раніше, але елемент, його текст чи результат зміни тепер інший/);
  assert.equal(m.lists.lost.length, 0);
});

test('ворота: друга однакова зміна в тому самому рядку — нове «можна застосувати»', () => {
  const twice = run([ins(1, 'ok'), ins(1, 'ok', { raw: 'ще одна' }), ins(2, 'no_words'), ins(3, 'unrecognized')], BASE.references.cases[0].items);
  const r = compare(BASE, twice, LIST);
  assert.equal(r.code, 1);
  assert.equal(r.lists.newPositives[0].after.raw, 'ще одна');
});

test('ворота: дві зміни в одному рядку помінялися відповідями або результат зміни інший — нове «можна застосувати»', () => {
  const pair = (a, b) => run([ins(1, a, { change: 'А→Б' }), ins(1, b, { change: 'В→Г' })], []);
  const swap = compare(pair('ok', 'no_words'), pair('no_words', 'ok'), LIST);
  assert.equal(swap.code, 1);
  assert.match(swap.worse.join(), /«можна застосувати» — 1/);

  const cut = structuredClone(BASE);
  cut.amendments.cases[0].items[0].result = 'обрізаний текст';
  assert.match(compare(BASE, cut, LIST).worse.join(), /«можна застосувати» — 1; з них 1 — «так» було й раніше/);
});

test('ворота: цитата «дослівно, крім форм слів» стала «дослівно» — нове; зникли «дослівно» — за межею', () => {
  const quotes = (xs) => run([ins(1, 'ok')], [ref(1, 'found')], { r: { quotes: xs } });
  assert.match(compare(quotes([quote(1, 'forms')]), quotes([quote(1, 'exact')]), LIST).worse.join(), /«дослівно» — 1/);
  atLimit(LIMITS.lost.quote, (n) => [quotes(range(5, (i) => quote(i, 'exact'))), quotes(range(5, (i) => quote(i, i <= n ? 'not_checked' : 'exact')))], /зникло «дослівно»/);
  // Про цитату перестали казати «немає» чи «застаріла», її більше не видно або з'явилася нова тривога.
  const of = (f) => quotes(range(9, f).filter(Boolean));
  const C = LIMITS.changed.quotes;
  atLimit(C, (n) => [of((i) => quote(i, 'absent')), of((i) => quote(i, i <= n ? 'not_checked' : 'absent'))], /інша відповідь про цитату/);
  atLimit(C, (n) => [of((i) => quote(i, 'old')), of((i) => i > n && quote(i, 'old'))], /інша відповідь про цитату/);
  atLimit(C, (n) => [of((i) => quote(i, 'not_checked')), of((i) => quote(i, i <= n ? 'diff' : 'not_checked'))], /інша відповідь про цитату/);
});

test('ворота: одне підтвердження — на одну відповідь, а не на всі однакові', () => {
  const [base, one, two] = [['no_words'], ['ok'], ['ok', 'ok']].map((xs) => run(xs.map((s) => ins(2, s)), [ref(1, 'found')]));
  const keys = compare(base, two, LIST).lists.newPositives.map((x) => x.key);
  assert.equal(new Set(keys).size, 2);
  const said = (n, verdict = 'правильно') => keys.slice(0, n).map((key) => ({ key, verdict }));
  assert.equal(compare(base, one, LIST, said(1)).code, 0);
  assert.equal(compare(base, two, LIST, said(1)).lists.newPositives.length, 1);
  assert.equal(compare(base, two, LIST, said(2)).code, 0);
  assert.equal(compare(base, two, LIST, said(1, 'хибно')).lists.rejected.length, 2);
  // Першу підтвердили колись і вже злили в main; друга така сама — нова.
  assert.equal(compare(one, two, LIST, said(1)).lists.newPositives.length, 1);
});

test('ворота: сервер перестав казати про помилку, «НЕМАЄ» чи саму зміну — 1', () => {
  const N = 40;
  const ok = [ins(1, 'ok')];
  const found = [ref(1, 'found')];
  const items = (n, a, b) => [run(range(N, (i) => ins(i, a)), found), run(range(N, (i) => ins(i, i <= n ? b : a)), found)];
  const refs = (n, a, b) => [run(ok, range(N, (i) => ref(i, a))), run(ok, range(N, (i) => ref(i, i <= n ? b : a)))];
  atLimit(LIMITS.softened, (n) => refs(n, 'missing', 'unchecked'), /«НЕМАЄ» більше не показано/);
  atLimit(LIMITS.softened, (n) => items(n, 'no_words', 'check_element'), /більше не показано як помилки/);
  atLimit(LIMITS.lost.amendment, (n) => items(n, 'ok', 'check_element'), /зникло «можна застосувати»/);
  atLimit(LIMITS.moreUnrecognized, (n) => items(n, 'check_element', 'unrecognized'), /«не розпізнано» більше/);
  atLimit(LIMITS.fewerChecks, (n) => [run(range(N, (i) => ins(i, 'unrecognized')), found), run(range(N - n, (i) => ins(i, 'unrecognized')), found)], /менше інструкцій змін/);
  atLimit(LIMITS.fewerChecks, (n) => [run(ok, range(N, (i) => ref(i, 'unchecked'))), run(ok, range(N - n, (i) => ref(i, 'unchecked')))], /менше статей і пунктів/);
  atLimit(LIMITS.fewerChecks, (n) => [0, n].map((k) => run(ok, found, { r: { unresolved: N - k } })), /менше згадок актів/);
});

test('ворота: нові помилки не ховаються за зниклими — разом стільки ж, але інші', () => {
  const N = 40;
  const half = (n, a, b) => range(N, (i) => [i, i <= n ? a : i > N - n ? b : 'x']);
  const items = (n, flip) => run(half(n, ...(flip ? ['check_element', 'no_words'] : ['no_words', 'check_element'])).map(([i, s]) => ins(i, s === 'x' ? 'unrecognized' : s)), [ref(1, 'found')]);
  const refs = (n, flip) => run([ins(1, 'ok')], half(n, ...(flip ? ['unchecked', 'missing'] : ['missing', 'unchecked'])).map(([i, s]) => ref(i, s === 'x' ? 'found' : s)));
  atLimit(LIMITS.newWrong, (n) => [items(n, false), items(n, true)], /нових помилок у перевірці змін/);
  atLimit(LIMITS.newWrong, (n) => [refs(n, false), refs(n, true)], /нових «НЕМАЄ»/);
});

test('ворота: інша відповідь про акт — за межею: інший акт, нове визначення, нове чи зникле зауваження', () => {
  const acts = (xs) => run([ins(1, 'ok')], [ref(1, 'found')], { r: { acts: xs } });
  const gone = { status: 'втратив чинність', notes: ['акт втратив чинність'] };
  const all = (n, x) => acts(range(40, (i) => act(i, i <= n ? x : gone)));
  const why = /інша відповідь про акт/;
  const N = LIMITS.changed.acts;
  atLimit(N, (n) => [all(0), all(n, { ...gone, notes: [] })], why);
  atLimit(N, (n) => [all(0), all(n, { ...gone, nreg: '2-20' })], why);
  atLimit(N, (n) => [all(0), all(n, { ...gone, status: 'чинний' })], why);
  atLimit(N, (n) => [all(0), all(n, { ...gone, notes: [...gone.notes, 'хибна тривога'] })], why);
  atLimit(N, (n) => [all(0), acts(range(40 - n, (i) => act(i, gone)))], why);
  atLimit(N, (n) => [all(0), acts(range(40 + n, (i) => act(i, gone)))], why); // досі не розпізнана згадка — тепер «визначено»
  assert.equal(compare(all(0), all(40, { ...gone, notes: ['цей акт уже не чинний'] }), LIST).code, 0); // ті самі зауваження іншими словами
  assert.match(compare(all(0), all(1, { ...gone, failed: true }), LIST).worse.join(), /збої, яких немає в main: справ 1/);
});

test('ворота: зникли застереження при «так»; у порівняльних таблицях збігається більше чи менше, ніж було', () => {
  const N = 40;
  atLimit(LIMITS.changed.warnings, (n) => [0, n].map((k) => run(range(N, (i) => ins(i, 'ok', { warn: i > k })), [ref(1, 'found')])), /зникли застереження/);
  atLimit(LIMITS.changed.warnings, (n) => [0, n].map((k) => run([ins(1, 'ok')], range(N, (i) => ref(i, 'found', { warn: i > k })))), /зникли застереження/);
  const table = (matched) => run([ins(1, 'ok')], [ref(1, 'found')], { a: { table: { checked: 200, matched } } });
  atLimit(LIMITS.table, (n) => [table(100), table(100 - n)], /збігається інша кількість абзаців/);
  atLimit(LIMITS.table, (n) => [table(100), table(100 + n)], /збігається інша кількість абзаців/);
});

test('ворота: підтверджене виправлення проходить, скільки б відповідей воно не змінило', () => {
  const N = 40;
  const base = run(range(N, (i) => ins(i, 'ok')), range(N, (i) => ref(i, 'found')));
  for (const x of [{ change: 'виправлені слова' }, { nreg: '2-20' }, { eId: 'інший' }, { raw: 'довший уривок', hash: 'довший' }]) {
    const head = run(range(N, (i) => ins(i, 'ok', x)), range(N, (i) => ref(i, 'found', x)));
    const r = compare(base, head, LIST);
    assert.equal(r.code, 1, JSON.stringify(x));
    assert.equal(compare(base, head, LIST, r.lists.newPositives.map(({ key }) => ({ key, verdict: 'правильно' }))).code, 0, JSON.stringify(x));
  }
});

test('ворота: нову помилку чи «НЕМАЄ» можна підтвердити як справжню — і лише саме її', () => {
  const N = 40;
  const base = run([...range(N, (i) => ins(i, 'ok')), ins(99, 'unrecognized')], [...range(N, (i) => ref(i, 'found')), ref(99, 'unchecked')]);
  const head = run([...range(N, (i) => ins(i, 'no_words')), ins(99, 'no_element')], [...range(N, (i) => ref(i, 'missing')), ref(99, 'missing')]);
  const r = compare(base, head, LIST);
  assert.equal(r.code, 1);
  const claims = [...r.lists.newErrors, ...r.lists.newMissing];
  assert.equal(claims.length, 2 * (N + 1));
  assert.equal(new Set(claims.map((x) => x.key)).size, claims.length);
  const said = claims.map(({ key }) => ({ key, verdict: 'правильно' }));
  assert.deepEqual(compare(base, head, LIST, said).worse, []); // і «так», яке зникло через справжню помилку, — не втрата
  // Одна лишилася непідтвердженою — не пройдено: видно, скільки вже звірено.
  assert.match(compare(base, head, LIST, said.slice(1)).worse.join(), /помилок у перевірці змін більше, ніж у main: 0 → 41, з них підтверджено 40/);
  assert.match(compare(base, head, LIST, said.slice(0, -1)).worse.join(), /«НЕМАЄ» більше, ніж у main: 0 → 41, з них підтверджено 40/);
  const bad = compare(base, head, LIST, [{ ...said[0], verdict: 'хибно' }, ...said.slice(1)]);
  assert.match(bad.worse.join(), /визнала хибними: помилка — 1/);

  // Інша редакція акта, інший акт, елемент чи вид помилки — інше твердження.
  for (const k of ['line', 'nreg', 'eId', 'op', 'change', 'status', 'hash', 'edition']) assert.notEqual(confirmKey('error', 'A', ins(1, 'no_words', { [k]: 'інше' })), confirmKey('error', 'A', ins(1, 'no_words')), k);
  for (const k of ['line', 'nreg', 'ref', 'edition']) assert.notEqual(confirmKey('missing', 'R', ref(1, 'missing', { [k]: 'інше' })), confirmKey('missing', 'R', ref(1, 'missing')), k);

  // У рядку вже була помилка — на підтвердження йде саме нова, де б вона не стояла.
  const old = ins(5, 'no_words', { eId: 'стара' });
  const two = compare(run([old], [ref(1, 'found')]), run([ins(5, 'no_words', { eId: 'нова' }), old], [ref(1, 'found')]), LIST);
  assert.deepEqual(two.lists.newErrors.map((x) => x.after.eId), ['нова']);
});

test('ворота: відмінність у будь-якій частині твердження робить його новим', () => {
  const one = (i, r, q) => run([ins(1, 'ok', i)], [ref(1, 'found', r)], { r: { quotes: [quote(1, 'exact', q)] } });
  const news = (...x) => compare(one(), one(...x), LIST).lists.newPositives.length;
  assert.equal(news(), 0);
  for (const k of ['line', 'nreg', 'eId', 'op', 'change', 'hash', 'result']) assert.equal(news({ [k]: 'інше' }), 1, `зміна: ${k}`);
  for (const k of ['line', 'nreg', 'ref', 'eId', 'hash']) assert.equal(news({}, { [k]: 'інше' }), 1, `елемент: ${k}`);
  for (const k of ['line', 'nreg', 'quote', 'hash']) assert.equal(news({}, {}, { [k]: 'інше' }), 1, `цитата: ${k}`);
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
  assert.match(c.worse.join(), /збої, яких немає в main: справ 1/);
  assert.match(compare(BASE, run([ins(1, 'ok'), ins(2, 'no_words'), ins(3, 'failed')], same), LIST).worse.join(), /збої, яких немає в main: справ 1/);
});

test('ворота: зникло більше «так», ніж дозволяє межа, — 1', () => {
  const many = (n, state) => run([ins(1, 'ok')], Array.from({ length: n }, (_, i) => ref(i + 1, state)));
  const n = LIMITS.lost.element;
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
  const crash = structuredClone(BASE);
  crash.amendments.cases[0] = { id: 'A', error: 'збій' };
  assert.equal(compare(crash, crash, LIST).code, 2); // збій в обох версіях — порівняти нема з чим
  const twins = { amendments: LIST.amendments, references: [{ id: 'R' }, { id: 'R' }] };
  assert.match(compare(BASE, BASE, twins).unverifiable.join(), /справи з однаковим позначенням/);
  const strange = run([ins(1, 'ok'), ins(2, 'no_words'), ins(3, 'новий_статус')], BASE.references.cases[0].items);
  assert.match(compare(BASE, strange, LIST).unverifiable.join(), /1 відповідей зі статусом, якого ворота не знають/);
  const strangeRef = run(BASE.amendments.cases[0].items, [ref(1, 'found'), ref(2, 'missing'), ref(3, 'новий_стан')]);
  assert.match(compare(BASE, strangeRef, LIST).unverifiable.join(), /перевірка посилань: 1 відповідей зі статусом/);
  const noTexts = run([ins(1, 'offline'), ins(2, 'ok')], BASE.references.cases[0].items);
  assert.match(compare(noTexts, noTexts, LIST).unverifiable.join(), /перевірка змін: у main не перевірено 1 з 2/);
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
/** Останній список непідтверджених, який ворота поклали поруч зі звітом. */
const pending = () => JSON.parse(fs.readFileSync(path.join(tmp, 'reports', fs.readdirSync(path.join(tmp, 'reports')).filter((f) => f.endsWith('-nepidtverdzheni.json')).sort().at(-1)), 'utf8'));
function confirming(rows, check) {
  const file = path.join(tmp, 'reports', 'confirmed.json');
  fs.writeFileSync(file, JSON.stringify(rows.map((x) => ({ ...x, verdict: 'правильно' }))));
  try {
    check();
  } finally {
    fs.rmSync(file);
  }
}
/**
 * Псує «гілку» і повертає функцію, що все відновлює. Навколо справжнього модуля — обгортка, яка змінює його відповідь (rep),
 * тож тест не залежить від того, як саме написано код сервера.
 */
function worsen(module, name, body) {
  const file = path.join(repo, 'src', `${module}.js`);
  const real = path.join(repo, 'src', `${module}-real.js`);
  fs.renameSync(file, real);
  fs.writeFileSync(file, `export * from './${module}-real.js';
import { ${name} as real } from './${module}-real.js';
export async function ${name}(args) {
  const rep = await real(args);
  ${body}
  return rep;
}
`);
  return () => fs.renameSync(real, file);
}
const references = (body) => () => worsen('check-references', 'checkReferences', body);
const eachElement = (body) => references(`for (const row of rep.rows) for (const e of row.elements || []) { ${body} }`);
const FALSE_FOUND = eachElement('if (!e.found) Object.assign(e, { found: true, path: e.ref, eId: null });');
const FALSE_MISSING = eachElement("if (e.found) Object.assign(e, { found: false, unverifiable: false, error: 'Елемента немає.' });");
const FALSE_OK = () => worsen('check-amendments', 'checkAmendments', "for (const x of rep.results) if (x.r.status === 'no_words') x.r = { ...x.r, status: 'ok' };");
function degraded(how, check) {
  const restore = how();
  try {
    check();
  } finally {
    restore();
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
  fs.mkdirSync(path.join(repo, 'test'));
  fs.writeFileSync(path.join(repo, 'test', 'a.test.js'), 'один\nдва\n');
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
  // Результат для запобіжника: який коміт, чи були незакомічені зміни, з чим порівняно, код.
  const last = JSON.parse(fs.readFileSync(path.join(tmp, 'reports', 'results.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.match(last.head, /^[0-9a-f]{40}$/);
  assert.deepEqual([last.code, last.baseRef, typeof last.dirty], [0, null, 'boolean']);
  assert.match(quick.out, /Корпус: не запускався: код сервера .* той самий/);
  for (const bad of [['--jobs'], ['--jobs', '0'], ['--jobs', '9'], ['--jobs', 'x']]) assert.equal(gate(bad).code, 2, bad.join(' '));
  const full = gate(['--full', '--jobs', '1']);
  assert.equal(full.code, 0, full.out);
  assert.match(full.out, /можна застосувати: 1 → 1/);
  assert.match(full.out, /помилки: 1 → 1/);
  assert.match(full.out, /є: 1 → 1/);
  assert.match(full.out, /НЕМАЄ: 1 → 1/);
  assert.match(full.out, /Підсумок: ПРОЙДЕНО, код 0/);
});

test('gate: закомічене погіршення порівнюється з main, а не з самою гілкою; зміни в тестах видно', () => {
  FALSE_MISSING();
  fs.writeFileSync(path.join(repo, 'test', 'a.test.js'), 'один\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'гірше');
  try {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /«НЕМАЄ» більше, ніж у main: 1 → 2/);
    assert.match(r.out, /Увага: у тестах вилучено чи змінено рядків: 1/);
    assert.doesNotMatch(r.out, /змінює самі ворота|незакомічені/);
  } finally {
    git('reset', '-q', '--hard', 'main');
  }
});

test('gate: не вдалося прибрати тимчасову теку (Windows тримає файл) — результат воріт не губиться', () => {
  const busy = path.join(tmp, 'зайнято.cjs');
  const stuck = path.join(tmp, 'main', 'run-old');
  fs.writeFileSync(busy, "const fs = require('node:fs'); const rm = fs.rmSync;\nfs.rmSync = (p, o) => { if (/run-[^\\\\/]*$/.test(String(p))) throw Object.assign(new Error('EPERM, Permission denied'), { code: 'EPERM' }); return rm(p, o); };\n");
  fs.mkdirSync(stuck, { recursive: true });
  fs.utimesSync(stuck, new Date('2020-01-01'), new Date('2020-01-01'));
  try {
    const held = { NODE_OPTIONS: `--require "${busy.replace(/\\/g, '/')}"` };
    const r = gate(['--full'], held);
    assert.match(r.out, /можна застосувати: 1 → 1/);
    assert.match(r.out, /тимчасову теку .*не вдалося прибрати/);
    assert.match(r.out, /залишок давнього прогону .*не вдалося прибрати/);
    assert.equal(r.code, 0, r.out);
    // Збій прибирання не робить із «гірше» чи «не перевірено» — «пройдено».
    degraded(FALSE_OK, () => assert.equal(gate(['--full'], held).code, 1));
    assert.equal(gate(['--full'], { ...held, RADA_CACHE_DIR: path.join(tmp, 'порожній-кеш') }).code, 2);
  } finally {
    for (const n of fs.readdirSync(path.join(tmp, 'main'))) if (n.startsWith('run-')) fs.rmSync(path.join(tmp, 'main', n), { recursive: true, force: true });
  }
});

test('gate: попереджає, коли гілка змінює самі ворота чи команду тестів; прибирає залишки перерваних прогонів', () => {
  const pkg = path.join(repo, 'package.json');
  const was = fs.readFileSync(pkg, 'utf8');
  const extra = path.join(repo, 'scripts', 'lib');
  const stale = path.join(tmp, 'main', 'run-old');
  const fresh = path.join(tmp, 'main', 'run-new');
  fs.mkdirSync(extra, { recursive: true });
  fs.writeFileSync(path.join(extra, 'x.mjs'), '');
  fs.writeFileSync(pkg, was.replace('node check.mjs', 'node -v'));
  for (const d of [stale, fresh]) fs.mkdirSync(d, { recursive: true });
  fs.utimesSync(stale, new Date('2020-01-01'), new Date('2020-01-01'));
  try {
    const r = gate();
    assert.match(r.out, /Увага: гілка змінює самі ворота/);
    assert.match(r.out, /Увага: гілка змінює команду npm test/);
    assert.deepEqual([fs.existsSync(stale), fs.existsSync(fresh)], [false, true]);
  } finally {
    fs.writeFileSync(pkg, was);
    for (const d of [path.join(repo, 'scripts'), fresh]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('gate: код гілки не дістає адреси порталу; зміна коду чи кешу посеред прогону — 2', () => {
  // Якби процес отримав справжню адресу, справжній код гілки міг би звернутися до порталу в обхід кешу.
  degraded(references(`if (process.env.RADA_BASE_URL === '${fake.url}') throw new Error('є адреса порталу');`), () => {
    const r = gate();
    assert.equal(r.code, 0, r.out);
  });
  const write = (file) => references(`(await import('node:fs')).writeFileSync(${JSON.stringify(file)}, String(Math.random()));`);
  degraded(write(path.join(tmp, 'cache', 'texts', 'чужий.tmp')), () => {
    const r = gate();
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /кеш порталу змінився під час прогону/);
  });
  const extra = path.join(repo, 'src', 'novyi.js');
  fs.writeFileSync(extra, '');
  try {
    degraded(write(extra), () => {
      const r = gate();
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, /код змінився під час прогону/);
    });
  } finally {
    fs.rmSync(extra);
  }
});

test('gate: хибне «є» на погіршеній гілці — 1; у stdout немає ні назв справ, ні цитат, приклади — у звіті', () => {
  degraded(FALSE_FOUND, () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Гірше: нові непідтверджені відповіді: «є» — 1/);
    assert.doesNotMatch(r.out, /77-КТ|яких там немає|проєкт погоджено/);
    const text = fs.readFileSync(path.join(tmp, 'reports', reports().at(-1)), 'utf8');
    assert.match(text, /77-КТ[\s\S]*main: missing[\s\S]*гілка: found/);

    // Підтвердження з файлу поруч зі звітом: «правильно» — пройдено.
    confirming(pending(), () => assert.equal(gate().code, 0));
  });
});

test('gate: хибне «можна застосувати» і зайве «НЕМАЄ» — 1', () => {
  degraded(FALSE_OK, () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /«можна застосувати» — 1/);
  });
  degraded(FALSE_MISSING, () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /«НЕМАЄ» більше, ніж у main: 1 → 2/);
    const rows = pending();
    assert.deepEqual(rows.map((x) => [x.kind, x.after.state]), [['missing', 'missing']]);
    confirming(rows, () => assert.equal(gate().code, 0));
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

  assert.match(withConf({ minReferences: undefined }).out, /«minReferences» має бути числом[\s\S]*код 2/);

  const empty = gate(['--full'], { RADA_CACHE_DIR: path.join(tmp, 'порожній-кеш') });
  assert.match(empty.out, /перевірка на корпусі зупинилася \(код 2\)[\s\S]*код 2/);
  const dicts = path.join(tmp, 'cache', 'dicts');
  fs.renameSync(dicts, `${dicts}-`);
  try {
    assert.match(gate(['--full']).out, /перевірка на корпусі зупинилася \(код 2\)[\s\S]*код 2/);
  } finally {
    fs.renameSync(`${dicts}-`, dicts);
  }
  assert.match(gate(['--base', 'v9.9.9']).out, /немає версії «v9\.9\.9»[\s\S]*код 2/);
  // Описка в параметрі не має тихо перетворитися на порівняння з main.
  for (const args of [['--base=main'], ['--base'], ['--base', '--full'], ['--ful']]) assert.match(gate(args).out, /незрозумілий параметр[\s\S]*код 2/);
});

test('gate: і на шляху «код 2» у stdout немає ні назв справ, ні шляхів; звіти не пишуться туди, звідки можуть потрапити в git', () => {
  const conf = JSON.parse(fs.readFileSync(path.join(tmp, 'gate.json'), 'utf8'));
  const alt = path.join(tmp, 'alt.json');
  const confirmed = path.join(tmp, 'reports', 'confirmed.json');
  const broken = `[{"key": “${SECRET}”}]`;
  const clean = (r) => {
    assert.equal(r.code, 2, r.out);
    assert.doesNotMatch(r.out, /77-КТ|ua-leg-gate/);
  };
  fs.writeFileSync(confirmed, broken);
  try {
    const r = gate(['--full']);
    clean(r);
    assert.match(r.out, /confirmed\.json: файл пошкоджено/);
    assert.match(fs.readFileSync(path.join(tmp, 'reports', 'last-error.log'), 'utf8'), /JSON/);
  } finally {
    fs.rmSync(confirmed);
  }
  fs.writeFileSync(path.join(tmp, 'broken.json'), broken);
  fs.writeFileSync(alt, JSON.stringify({ ...conf, cases: path.join(tmp, 'broken.json') }));
  clean(gate(['--full'], { RADA_GATE_CONFIG: alt }));
  fs.writeFileSync(alt, broken);
  clean(gate(['--full'], { RADA_GATE_CONFIG: alt }));

  fs.writeFileSync(alt, JSON.stringify({ ...conf, reportsDir: path.join(repo, 'zvity') }));
  const inside = gate(['--full'], { RADA_GATE_CONFIG: alt });
  clean(inside);
  assert.match(inside.out, /не в \.gitignore/);
  fs.writeFileSync(alt, JSON.stringify({ ...conf, mainDir: path.join(repo, 'zvity') })); // там — проміжні результати з уривками
  assert.match(gate(['--full'], { RADA_GATE_CONFIG: alt }).out, /«mainDir»[^\n]*не в \.gitignore/);
  fs.rmSync(path.join(repo, 'zvity'), { recursive: true, force: true });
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
