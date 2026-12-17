// Ворота (scripts/gate.mjs): що вважається погіршенням і якими кодами виходу це показано. Без мережі: кеш заповнює
// імітація порталу, справи вигадані, «гілка» — тимчасовий репозиторій з копією src/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectsItems } from '../scripts/eval-effects.mjs';
import { buildSets } from '../scripts/eval-search.mjs';
import { LIMITS as REAL_LIMITS, compare as realCompare, confirmKey, effectsCases } from '../scripts/lib/gate-compare.mjs';
import { readCases } from '../scripts/lib/offline.mjs';
import { publicNumbersText, snapshotCache } from '../scripts/gate.mjs';
import { loadConfig } from '../src/config.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { RadaClient } from '../src/rada-client.js';
import { startFakeRada } from './fake-rada.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ─── Правила порівняння ───────────────────────────────────────────────────

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const ins = (line, status, x = {}) => ({ line, status, nreg: '1-20', eId: `art_${line}`, element: `стаття ${line}`, op: 'restate', raw: `зміна ${line}`, hash: 'h', change: 'c', result: status === 'ok' ? 'r' : null, ...x });
const ref = (line, state, x = {}) => ({ line, state, nreg: '1-20', ref: `стаття ${line}`, eId: state === 'found' ? `art_${line}` : null, mention: `згадка ${line}`, hash: 'h', ...x });
// Наслідки змін і пошук. Найменші кількості (minHits, minFound) розраховано на справжній корпус — тут вони малі.
const LIMITS = { ...REAL_LIMITS, effects: { ...REAL_LIMITS.effects, minHits: 1 }, search: { ...REAL_LIMITS.search, minFound: 1 } };
const compare = (base, head, list, confirmed = [], limits = LIMITS) => realCompare(base, head, list, confirmed, limits);
const target = (line, x = {}) => ({ line, nreg: '1-20', edition: '20260101', kind: 'delete', eId: `art_${line}`, element: `стаття ${line}`, newLabel: null, hits: 0, none: false, ...x });
const hit = (line, x = {}) => ({ ...target(line), hits: undefined, none: undefined, self: false, source: '2-20', edition: '20260101', where: 'пункт 3', quote: `відповідно до статті ${line}`, hash: `h${line}`, ...x });
const reviewed = (n) => range(n, (i) => `${i}-19@20260101`);
const effect = (x = {}) => ({ id: 'A', targets: [target(1, { hits: 1 })], hits: [hit(1)], acts: [{ nreg: '1-20', edition: '20260101', state: 'checked', eligible: 20, reviewed: reviewed(20), overLimit: 0, offline: 0, failed: 0 }], unverified: [], annexed: 0, applied: [], ...x });
const asked = (set, i, pos, x = {}) => ({ set, q: `${set} ${i}`, want: `${i}-20`, pos, found: 50, partial: false, first: pos === 0 ? `${i}-20` : '9-99', ...x });
const run = (items, refs, x = {}) => ({
  effects: { indexDate: 1, linksDate: 1, cases: [effect(x.e)] },
  search: { indexDate: 1, docs: 100, cases: x.s || [asked('звичні', 1, 0)] },
  amendments: { indexDate: 1, cases: [{ id: 'A', items, table: { checked: 0, matched: 0 }, ...x.a }] },
  references: { indexDate: 1, cases: [{ id: 'R', items: refs, quotes: [], acts: [], unresolved: 0, ...x.r }] },
});
const LIST = { amendments: [{ id: 'A', labels: [] }], references: [{ id: 'R' }], effects: [{ id: 'A' }] };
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
  assert.match(compare(all(0), all(1, { ...gone, failed: true }), LIST).worse.join(), /збої, яких немає в main: у \d+ % справ/);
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
  assert.match(compare(base, head, LIST, said.slice(1)).worse.join(), /помилок у перевірці змін більше, ніж у main: \+41, з них підтверджено 40/);
  assert.match(compare(base, head, LIST, said.slice(0, -1)).worse.join(), /«НЕМАЄ» більше, ніж у main: \+41, з них підтверджено 40/);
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
  assert.match(compare(BASE, run([ins(1, 'no_element'), ins(2, 'no_words'), ins(3, 'unrecognized')], same), LIST).worse.join(), /помилок у перевірці змін більше, ніж у main: \+1/);
  assert.match(compare(BASE, run(BASE.amendments.cases[0].items, [ref(1, 'missing'), ref(2, 'missing'), ref(3, 'unchecked')]), LIST).worse.join(), /«НЕМАЄ» більше, ніж у main: \+1/);

  const labelled = { ...LIST, amendments: [{ id: 'A', labels: [{ line: 2, verdict: 'справжня' }] }] };
  const softer = run([ins(1, 'ok'), ins(2, 'unrecognized'), ins(3, 'unrecognized')], same);
  assert.equal(compare(BASE, softer, LIST).code, 0);
  assert.match(compare(BASE, softer, labelled).worse.join(), /визнала справжніми: 1/);

  const crash = structuredClone(BASE);
  crash.amendments.cases[0] = { id: 'A', error: 'x is not a function' };
  const c = compare(BASE, crash, LIST);
  assert.equal(c.code, 1);
  assert.match(c.worse.join(), /збої, яких немає в main: у \d+ % справ/);
  assert.match(compare(BASE, run([ins(1, 'ok'), ins(2, 'no_words'), ins(3, 'failed')], same), LIST).worse.join(), /збої, яких немає в main: у \d+ % справ/);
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
  assert.match(compare(noTexts, noTexts, LIST).unverifiable.join(), /перевірка змін: у main не перевірено 50,0 %/);
  // І гірше, і не все перевірено — 1: погіршення вже доведено.
  const both = run([ins(1, 'offline'), ins(2, 'no_words'), ins(3, 'no_element')], BASE.references.cases[0].items);
  assert.equal(compare(BASE, both, LIST).code, 1);
});

// ─── Наслідки змін ────────────────────────────────────────────────────────

const effects = (x) => run([ins(1, 'ok')], [ref(1, 'found')], { e: x });
const why = (r) => r.worse.join('\n');
const confirm = (rows, verdict = 'правильно') => rows.map(({ key }) => ({ key, verdict }));

test('ворота, наслідки: жодне знайдене посилання не зникає непоміченим', () => {
  const two = { targets: [target(1, { hits: 2 })], hits: [hit(1), hit(1, { source: '3-20', hash: 'h2' })] };
  const r = compare(effects(two), effects(), LIST);
  assert.equal(r.code, 1);
  assert.match(why(r), /зникло посилань, які знаходить main: 1/);
  assert.equal(r.lists.goneHits[0].before.source, '3-20');
  assert.equal(compare(effects(two), effects(), LIST, confirm(r.lists.goneHits)).code, 0); // людина: це не було посилання
  assert.match(why(compare(effects(two), effects(), LIST, confirm(r.lists.goneHits, 'хибно'))), /визнала хибними: зникле посилання — 1/);
  // Два однакові посилання в тому самому місці: зникло одне — видно; підтвердження — лише на одне.
  const twins = (n) => effects({ targets: [target(1, { hits: n })], hits: range(n, () => hit(1)) });
  const one = compare(twins(3), twins(2), LIST).lists.goneHits;
  assert.equal(one.length, 1);
  assert.equal(compare(twins(3), twins(1), LIST, confirm(one)).lists.goneHits.length, 1);
});

test('ворота, наслідки: нове посилання показано людині й чекає на підтвердження; інше місце — інше посилання', () => {
  const more = effects({ targets: [target(1, { hits: 2 })], hits: [hit(1), hit(1, { where: 'пункт 9', hash: 'h9' })] });
  const r = compare(effects(), more, LIST);
  assert.equal(r.code, 1);
  assert.match(why(r), /нових непідтверджених посилань: 1/);
  assert.equal(compare(effects(), more, LIST, confirm(r.lists.newHits)).code, 0);
  for (const x of [{ line: 5 }, { nreg: '8-20' }, { eId: 'art_7' }, { kind: 'renumber' }, { newLabel: 'стаття 7' }, { source: '4-20' }, { edition: '20200101' }, { where: 'пункт 4' }, { quote: 'зовсім інші слова', hash: 'інший' }]) {
    const other = compare(effects(), effects({ hits: [hit(1, x)] }), LIST);
    assert.deepEqual([other.lists.goneHits.length, other.lists.newHits.length], [1, 1], JSON.stringify(x));
  }
  // Довший чи коротший уривок того самого речення — те саме посилання.
  for (const q of ['…відповідно до статті 1 та наказу', 'до статті 1…']) assert.equal(compare(effects(), effects({ hits: [hit(1, { quote: q, hash: q })] }), LIST).code, 0, q);
});

test('ворота, наслідки: «посилань немає» не з’являється непідтвердженим', () => {
  const none = { targets: [target(1, { none: true })], hits: [] };
  const other = { targets: [target(1), target(2, { hits: 1 })], hits: [hit(2)] };
  const r = compare(effects(other), effects({ ...other, targets: [target(1, { none: true }), target(2, { hits: 1 })] }), LIST);
  assert.equal(r.code, 1); // раніше сервер казав: переглянуто не все
  assert.match(why(r), /нових непідтверджених «посилань немає»: 1/);
  assert.equal(compare(effects(other), effects({ ...other, targets: [target(1, { none: true }), target(2, { hits: 1 })] }), LIST, confirm(r.lists.newNone)).code, 0);
  const lost = compare(effects(), effects(none), LIST);
  assert.match(why(lost), /зникло посилань[\s\S]*«посилань немає»: 1/);
  assert.equal(compare(effects(none), effects(none), LIST, [], { ...LIMITS, effects: { ...LIMITS.effects, minHits: 0 } }).code, 0);
});

test('ворота, наслідки: про змінюваний елемент чи неперевірену зміну не можна просто замовкнути', () => {
  const two = { targets: [target(1, { hits: 1 }), target(2)], hits: [hit(1)] };
  const r = compare(effects(two), effects(), LIST);
  assert.equal(r.code, 1);
  assert.match(why(r), /а гілка — нічого, навіть що їх не перевірено: 1/);
  assert.equal(compare(effects(two), effects(), LIST, confirm(r.lists.silent)).code, 0);
  const un = (line) => ({ line, nreg: '1-20', element: `стаття ${line}`, status: 'check_element' });
  assert.equal(compare(effects(two), effects({ unverified: [un(2)] }), LIST).code, 0); // сказано, що не перевірено
  assert.equal(compare(effects(two), effects({ ...two, targets: [two.targets[0], target(2, { eId: 'art_2a' })] }), LIST).code, 0); // той самий рядок, інший елемент
  // У рядку вже була інша неперевірена зміна: вона нічого не каже про елемент, який зник.
  assert.equal(compare(effects({ ...two, unverified: [un(2)] }), effects({ unverified: [un(2)] }), LIST).lists.silent.length, 1);
  assert.equal(compare(effects({ ...two, unverified: [un(2)] }), effects({ unverified: [un(2), un(2)] }), LIST).code, 0); // а нова — каже
  // Одна нова неперевірена зміна пояснює зникнення одного елемента, а не двох.
  const pair = { targets: [target(1, { hits: 1 }), target(2), target(2, { eId: 'art_2b' })], hits: [hit(1)] };
  assert.equal(compare(effects(pair), effects({ unverified: [un(2)] }), LIST).lists.silent.length, 1);
  // Одна перенумерація — кілька елементів: її названо неперевіреною, тож пояснено всі.
  const moved = { targets: [target(1, { hits: 1 }), ...range(3, (i) => target(2, { n: 5, kind: 'renumber', eId: `art_2_${i}` }))], hits: [hit(1)] };
  assert.equal(compare(effects(moved), effects({ unverified: [un(2)] }), LIST).code, 0);
  assert.equal(compare(effects(moved), effects(), LIST).lists.silent.length, 3);
  const act2 = { ...effect().acts[0], nreg: '5-20' };
  const other = (acts) => effects({ targets: [two.targets[0], target(2, { nreg: '5-20' })], acts: [effect().acts[0], ...acts] });
  assert.equal(compare(other([act2]), effects({ acts: [effect().acts[0], { ...act2, state: 'not_checked', reviewed: reviewed(20) }] }), LIST).code, 0); // сказано, що акт не перевірено цілком
  assert.equal(compare(other([{ ...act2, reviewed: [] }]), effects(), LIST).lists.silent.length, 1); // акта у відповіді вже немає зовсім
  // З трьох елементів рядка зник перший — видно саме його.
  const three = range(3, (i) => target(7, { eId: `art_${i}`, hits: i === 1 ? 0 : 1 }));
  const hits = [2, 3].map((i) => hit(7, { eId: `art_${i}`, hash: `h${i}` }));
  assert.deepEqual(compare(effects({ targets: three, hits }), effects({ targets: three.slice(1), hits }), LIST).lists.silent.map((x) => x.before.eId), ['art_1']);

  const named = (n, x = {}) => effects({ unverified: range(n, un), ...x });
  atLimit(LIMITS.effects.unnamed, (n) => [named(40), named(40 - n)], /неперевірених змін, яких більше не названо/);
  assert.equal(compare(named(40), named(0, { applied: range(40, (i) => i) }), LIST).code, 0); // сервер тепер застосував ці зміни
  assert.equal(compare(named(40, { applied: range(40, (i) => i) }), named(0, { applied: range(40, (i) => i) }), LIST).code, 1); // ті самі рядки main теж застосовував: це інші зміни
});

test('eval-effects: жодне поле відповіді сервера не губиться дорогою до порівняння', () => {
  const linked = (x = {}) => ({ eligible: 4, reviewed: [{ nreg: '2-20', edition: '20260101' }], overLimit: [{ nreg: '3-20' }], errors: [], ...x });
  const t = (x = {}) => ({ kind: 'delete', element: 'стаття 5', eId: 'art_5', newLabel: null, instruction: 3, line: 7, hits: [], ...x });
  const h = { self: false, nreg: '2-20', edition: '20260101', where: 'пункт 3', snippet: 'відповідно до статті 5' };
  const a = (x = {}) => ({ nreg: '1-20', edition: '20260101', notChecked: null, complete: false, linked: linked(), targets: [], ...x });
  const items = (acts, x = {}, applied = []) => effectsItems({ acts, unverified: [], annexed: 0, ...x }, applied);

  const r = items([a({ targets: [t({ hits: [h] }), t({ eId: 'art_6' })] })], { annexed: 2, unverified: [{ line: 9, nreg: '1-20', element: 'стаття 9', status: 'check_element', problem: 'x' }] }, [7, 8]);
  assert.deepEqual(r.targets.map((x) => [x.line, x.n, x.eId, x.edition, x.hits, x.none]), [[7, 3, 'art_5', '20260101', 1, false], [7, 3, 'art_6', '20260101', 0, false]]);
  assert.deepEqual(r.hits.map((x) => [x.line, x.eId, x.source, x.edition, x.where, x.quote]), [[7, 'art_5', '2-20', '20260101', 'пункт 3', 'відповідно до статті 5']]);
  assert.deepEqual([r.unverified, r.annexed, r.applied], [[{ line: 9, nreg: '1-20', element: 'стаття 9', status: 'check_element' }], 2, [7, 8]]);
  assert.deepEqual(r.acts, [{ nreg: '1-20', edition: '20260101', state: 'checked', problem: '', eligible: 4, reviewed: ['2-20@20260101'], overLimit: 1, offline: 0, failed: 0 }]);

  // «Посилань немає» — лише коли переглянуто всі акти повного переліку і нічого не знайдено.
  assert.deepEqual(items([a({ complete: true, targets: [t(), t({ hits: [h] })] })]).targets.map((x) => x.none), [true, false]);
  // Бракує кешу — не збій коду; збій — не брак кешу.
  const errors = [{ message: 'тексту немає в кеші' }, { message: 'x is not a function' }];
  assert.deepEqual(items([a({ linked: linked({ errors }) })]).acts.map((x) => [x.state, x.offline, x.failed, x.problem]), [['checked', 1, 1, 'x is not a function']]);
  const state = (notChecked) => items([a({ notChecked, linked: null })]).acts[0].state;
  assert.deepEqual(['error: тексту немає в кеші', 'error: x is not a function', 'акт нечинний'].map(state), ['offline', 'failed', 'not_checked']);

  // Змін окремим документом названо менше — видно.
  const more = effects({ annexed: 3 });
  assert.deepEqual(compare(more, effects({ annexed: 1 }), LIST).lists.unnamed.map((x) => [x.before, x.after]), [['змін окремим документом: 3', '1']]);
  assert.equal(compare(more, effects({ annexed: 3 }), LIST).lists.unnamed.length, 0);
});

test('ворота, наслідки: менше переглянутих актів, збій, брак кешу', () => {
  const act1 = effect().acts[0];
  const acts = (x) => effects({ acts: [{ ...act1, ...x }] });
  atLimit(LIMITS.effects.fewerActs, (n) => [acts(), acts({ reviewed: reviewed(20 - n) })], /яких гілка більше не переглядає/);
  assert.match(why(compare(acts(), acts({ failed: 1 }), LIST)), /збої, яких немає в main: у \d+ % справ/);
  const crash = effects();
  crash.effects.cases[0] = { id: 'A', error: 'x is not a function' };
  assert.match(why(compare(acts(), crash, LIST)), /збої, яких немає в main: у \d+ % справ/);
  assert.equal(compare(crash, acts(), LIST).code, 2);

  const offline = compare(acts(), acts({ offline: 1 }), LIST);
  assert.equal(offline.code, 2);
  assert.match(offline.unverifiable.join(), /гілці бракує кешу/);
  const bad = (make, text) => {
    const x = effects();
    make(x.effects);
    const r = compare(effects(), x, LIST);
    assert.equal(r.code, 2, text);
    assert.match(r.unverifiable.join(), text);
  };
  bad((e) => (e.linksDate = 2), /різними наборами зв'язків/);
  bad((e) => (e.indexDate = 2), /наслідки змін: main і гілка перевірялися за різними переліками/);
  bad((e) => (e.cases = []), /наслідки змін: немає результату для \d+ % справ/);
  const share = REAL_LIMITS.offlineShare.effects;
  const part = (k) => acts({ reviewed: reviewed(100 - k), offline: k });
  assert.equal(compare(part(share * 100), part(share * 100), LIST).code, 0);
  assert.match(compare(part(share * 100 + 1), part(share * 100 + 1), LIST).unverifiable.join(), /наслідки змін: у main не перевірено .* бракує кешу/);
  // Main нічого не знаходить — порівнювати нема чого, і це не «пройдено».
  assert.match(compare(effects(), effects(), LIST, [], REAL_LIMITS).unverifiable.join(), /у main знайдено менше посилань, ніж задає поріг minHits/);
  assert.match(compare(effects(), effects(), { ...LIST, effects: [] }).unverifiable.join(), /наслідки змін: у списку немає жодної справи/);
});

test('ворота, наслідки: перевіряються справи, де main або гілка бачить виключення, перенумерацію чи нову редакцію', () => {
  const list = { amendments: range(4, (i) => ({ id: String(i) })) };
  const side = (...ops) => ({ amendments: { cases: ops.map((op, i) => ({ id: String(i + 1), items: [{ op }] })) } });
  const chosen = effectsCases(list, side('delete_element', 'replace_words', 'replace_words', null), side('replace_words', 'replace_words', 'renumber', null));
  assert.deepEqual(chosen.map((c) => c.id), ['1', '3']);
});

// ─── Пошук ────────────────────────────────────────────────────────────────

test('ворота, пошук: потрібний акт не випадає зі списку і не опускається з першого місця', () => {
  const N = 40;
  // Для перших n запитів акт — на місці pos, для решти — на місці from.
  const find = (set, n, pos, { from = 0, ...x } = {}) => run([ins(1, 'ok')], [ref(1, 'found')], { s: range(N, (i) => (i <= n ? asked(set, i, pos, x) : asked(set, i, from))) });
  for (const [set, limit, text] of [['звичні', LIMITS.search.known, /у звичних запитах і за номером/], ['«№ … від …»', LIMITS.search.known, /у звичних запитах і за номером/], ['«Порядок …»', LIMITS.search.auto, /в автоматичних запитах/]]) {
    atLimit(limit, (n) => [find(set, 0), find(set, n, 1)], text); // уже не перший
    atLimit(limit, (n) => [find(set, N, 5), find(set, n, 12, { from: 5 })], text); // поза першими 10
    atLimit(limit, (n) => [find(set, 0), find(set, n, -1)], text); // зник
    atLimit(limit, (n) => [find(set, 0), find(set, n, 0, { partial: true })], text); // «не знайдено, найближчі…»
  }
  assert.equal(compare(find('звичні', N, 3), find('звичні', N, 7), LIST).code, 0); // у межах перших 10
  assert.equal(compare(find('звичні', N - 1, -1), find('звичні', 0), LIST).code, 0); // стало краще
  const r = compare(find('звичні', 0), find('звичні', 2, 1), LIST);
  assert.equal(compare(find('звичні', 0), find('звичні', 2, 1), LIST, confirm(r.lists.lower)).code, 0); // людина: новий перший — слушний
  assert.equal(compare(find('звичні', 0), find('звичні', 2, 1), LIST, confirm(r.lists.lower.slice(1))).code, 1);
});

test('ворота, пошук: нема з чим порівняти — 2; менше документів у переліку — 1', () => {
  const s = (x, cases) => ({ ...BASE, search: { ...BASE.search, ...x, ...(cases ? { cases } : {}) } });
  assert.match(compare(BASE, s({}, [asked('звичні', 2, 0)]), LIST).unverifiable.join(), /відповідали на різні запити/);
  assert.match(compare(BASE, s({}, []), LIST).unverifiable.join(), /відповідали на різні запити/);
  assert.match(compare(BASE, s({ indexDate: 2 }), LIST).unverifiable.join(), /в різних переліках документів/);
  assert.match(compare(BASE, BASE, LIST, [], REAL_LIMITS).unverifiable.join(), /main знаходить потрібний акт у меншій кількості запитів, ніж задає поріг minFound/);
  atLimit(LIMITS.search.fewerDocs, (n) => [s({ docs: 100 }), s({ docs: 100 - n })], /у переліку менше документів/);
});

test('набори запитів для пошуку: однакові при тому самому переліку; номер і дата акта — з переліку', () => {
  const docs = range(50, (i) => ({ nreg: `${i}-2020-п`, title: `Про затвердження Порядку ведення тестового реєстру ${i}`, status: 5, organs: [{ org: 2, date: '20200131', num: String(i) }] }));
  const sizes = { approved: 10, accusative: 10, requisites: 10 };
  const sets = new Map(buildSets(docs, sizes));
  assert.deepEqual([...new Map(buildSets(structuredClone(docs), sizes))], [...sets]);
  assert.equal(sets.get('«Порядок …»').length, 10);
  assert.match(sets.get('«Порядок …»')[0].q, /^Порядок ведення тестового/);
  const [byNumber, byCode] = sets.get('«№ … від …»');
  assert.equal(byNumber.q, `№ ${parseInt(byNumber.nreg, 10)} від 31.01.2020`);
  assert.equal(byCode.q, byCode.nreg);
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
const NO_HITS = () => worsen('amendment-effects', 'checkAmendmentEffects', 'for (const e of rep.acts) for (const t of e.targets || []) t.hits = [];');
const EXTRA_HIT = () => worsen('amendment-effects', 'checkAmendmentEffects', "for (const e of rep.acts) for (const t of e.targets || []) t.hits.push({ ...t.hits[0], where: 'стаття 9' });");
/** Пошук губить першу знахідку: клас, а не функція, тож і обгортка інша. */
const WORSE_SEARCH = () => {
  const [file, real] = ['index-store', 'index-store-real'].map((n) => path.join(repo, 'src', `${n}.js`));
  fs.renameSync(file, real);
  fs.writeFileSync(file, `export * from './index-store-real.js';
import { IndexStore as Real } from './index-store-real.js';
export class IndexStore extends Real {
  searchEx(...args) {
    const r = super.searchEx(...args);
    return { ...r, docs: r.docs.slice(1) };
  }
}
`);
  return () => fs.renameSync(real, file);
};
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
  // Наслідки змін: 2939-17 (у links.csv імітації посилається на 1315-18) згадує частину другу статті 23 — текст вигаданий.
  await new LinksStore(client, client.cfg).ensure();
  fs.writeFileSync(path.join(cacheDir, 'cards', '2939-17.json'), JSON.stringify({ nreg: '2939-17', nazva: 'Про доступ до публічної інформації', status: 5, types: '1', org: 1, poddat: 20240601, eds: [{ datred: 20240601 }] }));
  fs.writeFileSync(path.join(cacheDir, 'texts', '2939-17@20240601.txt'), [
    'ЗАКОН УКРАЇНИ',
    'Про доступ до публічної інформації',
    'Стаття 1. Тестова стаття',
    '1. Тестові відомості оприлюднюються відповідно до частини другої статті 23 Закону України «Про стандартизацію».',
  ].join('\n'));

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
  fs.writeFileSync(path.join(tmp, 'gate.json'), JSON.stringify({ cases: path.join(tmp, 'cases.json'), mainDir: path.join(tmp, 'main'), reportsDir: path.join(tmp, 'reports'), minAmendments: 1, minReferences: 1, minHits: 1, minFound: 1, nightDir: path.join(tmp, 'nights') }));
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
  // Сторінка «Заводик»: початок, поступ до кінця і код — і жодної назви справи.
  const trail = fs.readFileSync(path.join(tmp, 'zavodyk', 'events.jsonl'), 'utf8');
  const events = trail.trim().split('\n').map((l) => JSON.parse(l));
  const mine = events.filter((e) => e.id === events.at(-1).id);
  assert.deepEqual([mine[0].kind, mine[0].branch, mine.at(-1).kind, mine.at(-1).code], ['gate-start', 'night/1-proba', 'gate-end', 0]);
  const progress = mine.filter((e) => e.done);
  assert.ok(progress.length > 1 && progress.at(-1).done === progress.at(-1).total, JSON.stringify(progress.at(-1)));
  assert.ok(!trail.includes(SECRET));
  // У stdout (він іде в опис PR) — «як у main» чи зміна, без розмірів корпусу прикладів; абсолютні числа — у звіті поза git.
  for (const s of ['Перевірка змін \\(check_amendments\\)', 'Перевірка посилань \\(check_references\\)', 'Наслідки змін \\(check_amendment_effects\\)', 'Пошук \\(search_acts\\)']) assert.match(full.out, new RegExp(`${s}: усі числа як у main`));
  assert.doesNotMatch(full.out, /\d+ → \d+|справ зі змінами|текстів із посиланнями|справ: \d|запитів: \d/);
  const numbers = fs.readFileSync(path.join(tmp, 'reports', reports().at(-1)), 'utf8');
  for (const row of [/можна застосувати: 1 → 1/, /помилки: 1 → 1/, /є: 1 → 1/, /НЕМАЄ: 1 → 1/, /посилань знайдено: 1 → 1/, /потрібний акт перший: [1-9]\d* → /]) assert.match(numbers, row);
  assert.match(full.out, /наслідки змін перевірено частково: на всіх справах, де розпізнано .*, але пов'язаних актів — до 3 .*; пошук — на наборі запитів/);
  assert.doesNotMatch(full.out, /частково[^\n]*\(\d+\)/);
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
    assert.match(r.out, /«НЕМАЄ» більше, ніж у main: \+1/);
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
    assert.match(r.out, /Перевірка змін \(check_amendments\): усі числа як у main/);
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

test('текст воріт для опису PR: «як у main» або зміна, без розмірів корпусу прикладів', () => {
  const text = publicNumbersText({
    amendments: { справ: [120, 120], інструкцій: [450, 450], 'можна застосувати': [200, 203], помилки: [40, 37] },
    references: { 'текстів': [300, 300], є: [210, 210] },
  });
  assert.deepEqual(text, [
    'Перевірка змін (check_amendments): зміни відносно main',
    '  можна застосувати: +3',
    '  помилки: −3',
    'Перевірка посилань (check_references): усі числа як у main',
  ]);
  // Жодного абсолютного числа: ні розміру корпусу, ні значень до й після.
  assert.doesNotMatch(text.join('\n'), /\b(120|450|200|203|40|37|300|210)\b|→/);
});

test('знімок кешу: стара версія файла лишається, хоч кеш тим часом переписали; недописаних файлів немає; без посилань — копія', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-snap-')));
  const live = path.join(dir, 'live');
  const text = path.join(live, 'texts', 'a.txt');
  const read = (p) => fs.readFileSync(p, 'utf8');
  try {
    fs.mkdirSync(path.dirname(text), { recursive: true });
    fs.writeFileSync(text, 'стара редакція');
    fs.writeFileSync(`${text}.1.2.tmp`, 'недописане');
    fs.writeFileSync(path.join(live, '.write-test-1'), 'ok');
    fs.writeFileSync(path.join(live, 'pace.json'), '{}');
    const snap = path.join(dir, 'snap');
    const r = snapshotCache(live, snap);
    assert.equal(r.linked + r.copied, 2);
    // Сервер замінює файл так само, як writeFileAtomic у src/rada-client.js: новий файл і перейменування.
    fs.writeFileSync(`${text}.3.4.tmp`, 'нова редакція');
    fs.renameSync(`${text}.3.4.tmp`, text);
    fs.writeFileSync(path.join(live, 'texts', 'b.txt'), 'новий акт');
    assert.equal(read(path.join(snap, 'texts', 'a.txt')), 'стара редакція');
    assert.deepEqual(fs.readdirSync(path.join(snap, 'texts')), ['a.txt']);
    assert.deepEqual(fs.readdirSync(snap).sort(), ['pace.json', 'texts']);
    // Знімок прибрали після прогону — справжній кеш цілий.
    fs.rmSync(snap, { recursive: true });
    assert.equal(read(text), 'нова редакція');
    // Посилань файлова система не дає (скажімо, інший диск) — копія.
    const link = fs.linkSync;
    fs.linkSync = () => {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    };
    let copied;
    try {
      copied = snapshotCache(live, path.join(dir, 'copy'));
    } finally {
      fs.linkSync = link;
    }
    assert.deepEqual(copied, { linked: 0, copied: 3 });
    assert.equal(read(path.join(dir, 'copy', 'texts', 'a.txt')), 'нова редакція');
    // Кешу немає — порожній знімок, і ворота скажуть, що бракує кешу.
    assert.deepEqual(snapshotCache(path.join(dir, 'немає'), path.join(dir, 'empty')), { linked: 0, copied: 0 });
    assert.deepEqual(fs.readdirSync(path.join(dir, 'empty')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: код гілки не дістає адреси порталу; інший процес дописує кеш — ворота на знімку; зміна коду чи знімка посеред прогону — 2', () => {
  // Якби процес отримав справжню адресу, справжній код гілки міг би звернутися до порталу в обхід кешу.
  degraded(references(`if (process.env.RADA_BASE_URL === '${fake.url}') throw new Error('є адреса порталу');`), () => {
    const r = gate();
    assert.equal(r.code, 0, r.out);
  });
  const write = (file) => references(`(await import('node:fs')).writeFileSync(${JSON.stringify(file)}, String(Math.random()));`);
  // Інший процес сервера дописує справжній кеш посеред прогону: ворота читають свій знімок, тож відповідь та сама.
  const live = path.join(tmp, 'cache', 'texts', 'чужий.txt');
  degraded(write(live), () => {
    const r = gate();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Кеш порталу: знімок на час прогону, файлів [1-9]/);
    assert.ok(fs.existsSync(live), 'справжній кеш справді змінено');
  });
  fs.rmSync(live, { force: true });
  // А в знімок пише сам код однієї з версій — main і гілка могли бачити різне.
  const intoSnapshot = references("const fs = await import('node:fs'); fs.writeFileSync((await import('node:path')).join(process.env.RADA_CACHE_DIR, 'texts', 'chuzhyi.txt'), String(Math.random()));");
  degraded(intoSnapshot, () => {
    const r = gate();
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /кеш порталу змінився під час прогону: у знімок писав код однієї з версій/);
    assert.ok(!fs.existsSync(path.join(tmp, 'cache', 'texts', 'chuzhyi.txt')), 'справжній кеш не змінено');
  });
  // Переписує на місці наявний файл знімка (той самий зміст, новий час) — теж 2, і повідомлення каже перевірити справжній кеш.
  const inPlace = references("const fs = await import('node:fs'); const p = (await import('node:path')).join(process.env.RADA_CACHE_DIR, 'texts', '2939-17@20240601.txt'); fs.writeFileSync(p, fs.readFileSync(p));");
  degraded(inPlace, () => {
    const r = gate();
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /перевірте його/);
  });
  // Код гілки не зважає на RADA_CACHE_DIR і читає справжній кеш, а main — знімок: 2.
  const config = path.join(repo, 'src', 'config.js');
  const realConfig = path.join(repo, 'src', 'config-real.js');
  const elsewhere = () => {
    fs.renameSync(config, realConfig);
    fs.writeFileSync(config, `export * from './config-real.js';
import { loadConfig as real } from './config-real.js';
export function loadConfig(...args) {
  return { ...real(...args), cacheDir: ${JSON.stringify(path.join(tmp, 'cache'))} };
}
`);
    return () => fs.renameSync(realConfig, config);
  };
  degraded(elsewhere, () => {
    const r = gate();
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /читав не знімок кешу порталу/);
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
    assert.match(r.out, /«НЕМАЄ» більше, ніж у main: \+1/);
    const rows = pending();
    assert.deepEqual(rows.map((x) => [x.kind, x.after.state]), [['missing', 'missing']]);
    confirming(rows, () => assert.equal(gate().code, 0));
  });
});

test('gate: наслідки змін — зникле чи нове посилання дає 1; приклади — лише у звіті; підтвердження діє', () => {
  degraded(NO_HITS, () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /посилань знайдено: −1/);
    assert.match(r.out, /Гірше: наслідки змін: зникло посилань, які знаходить main: 1/);
    assert.doesNotMatch(r.out, /77-КТ|Тестові відомості/);
    assert.match(fs.readFileSync(path.join(tmp, 'reports', reports().at(-1)), 'utf8'), /зниклі посилання: 1[\s\S]*show\/2939-17\/ed20240601[\s\S]*Тестові відомості оприлюднюються[\s\S]*гілка: —/);
  });
  degraded(EXTRA_HIT, () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /наслідки змін: нових непідтверджених посилань: 1/);
    confirming(pending(), () => assert.equal(gate().code, 0));
  });
});

test('gate: пошук губить потрібний акт — 1', () => {
  degraded(WORSE_SEARCH, () => {
    const r = gate();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Гірше: пошук: потрібний акт нижче, ніж у main, у звичних запитах і за номером: [1-9]/);
    assert.match(fs.readFileSync(path.join(tmp, 'reports', reports().at(-1)), 'utf8'), /Пошук: потрібний акт нижче[\s\S]*закон про стандартизацію[\s\S]*гілка: потрібний акт \(1315-18\) — немає/);
  });
});

test('gate: код 2 — немає набору зв’язків у кеші або main знаходить надто мало', () => {
  const links = path.join(tmp, 'cache', 'index', 'links.csv');
  fs.renameSync(links, `${links}-`);
  try {
    assert.match(gate(['--full']).out, /eval-effects\.mjs: перевірка на корпусі зупинилася \(код 2\)[\s\S]*код 2/);
  } finally {
    fs.renameSync(`${links}-`, links);
  }
  const conf = JSON.parse(fs.readFileSync(path.join(tmp, 'gate.json'), 'utf8'));
  const alt = path.join(tmp, 'alt.json');
  for (const [x, text] of [[{ minHits: undefined, minFound: undefined }, /у main знайдено менше посилань, ніж задає поріг minHits[\s\S]*main знаходить потрібний акт у меншій кількості запитів[\s\S]*код 2/], [{ minHits: 0 }, /«minHits» має бути числом[\s\S]*код 2/]]) {
    fs.writeFileSync(alt, JSON.stringify({ ...conf, ...x }));
    assert.match(gate(['--full'], { RADA_GATE_CONFIG: alt }).out, text);
  }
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
  // Розмір списку — лише в подробицях поза git: stdout іде в опис PR.
  const few = withConf({ minAmendments: 5 });
  assert.match(few.out, /менше, ніж задає поле «minAmendments»[\s\S]*код 2/);
  assert.doesNotMatch(few.out, /не менше 5/);
  assert.match(fs.readFileSync(path.join(tmp, 'reports', 'last-error.log'), 'utf8'), /має бути не менше 5/);
  fs.writeFileSync(path.join(tmp, 'broken.json'), JSON.stringify({ amendments: [{ id: 'x', changes: ['немає.txt'] }], references: [{ id: 'y', file: 'немає.txt' }] }));
  assert.match(withConf({ cases: path.join(tmp, 'broken.json') }).out, /немає жодного файла зі списку справ[\s\S]*код 2/);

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
  // Копію main не вдалося підготувати (на її місці файл): код 2, і процес завершується, а не висить.
  const taken = path.join(tmp, 'main2');
  fs.mkdirSync(taken);
  fs.writeFileSync(path.join(taken, git('rev-parse', 'main').trim().slice(0, 12)), '');
  fs.writeFileSync(alt, JSON.stringify({ ...conf, mainDir: taken }));
  const stuck = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'gate.mjs'), '--full'], { cwd: repo, env: { ...env, RADA_GATE_CONFIG: alt }, encoding: 'utf8', timeout: 60000 });
  assert.equal(stuck.status, 2, `${stuck.error || ''}${stuck.stdout}`);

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
