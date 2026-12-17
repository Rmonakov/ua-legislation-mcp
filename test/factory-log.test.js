// Сторінка «Заводик»: журнал подій → стан → сторінка. Лише показує, тож головне — не збрехати й нікому не завадити.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SILENT_MS, branchOf, buildState, factoryPaths, note, readEvents, readGates, taskOf, writeState } from '../scripts/lib/factory-log.mjs';
import { gatePassed } from '../.claude/hooks/guard.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PAGE = fs.readFileSync(path.join(REPO, 'scripts/lib/factory-page.html'), 'utf8').replace(/\r\n/g, '\n');
const T0 = Date.parse('2026-12-17T01:30:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const ev = (min, kind, rest = {}) => ({ at: at(min), kind, ...rest });
const B = 'night/96-zupyneno';
const START = ev(0, 'shift-start', { id: 'z1', scheduled: true, tasks: [{ number: 96, title: 'Зупинена дія' }], skipped: [] });
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zavodyk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** Ті самі функції, що й на сторінці. */
const fromPage = (name) => vm.runInNewContext(`(${PAGE.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0]})`, { GITHUB_EVERY: 5 * 60000, day: () => '17.12', clock: () => '07:00' });
const markLost = fromPage('markLost');
const stepView = fromPage('stepView');
const fresh = fromPage('fresh');
/** Стан таким, яким його читає сторінка. */
const onPage = (events, min) => markLost(JSON.parse(JSON.stringify(buildState(events, [], T0 + min * 60000))), T0 + min * 60000);
const agent = (role, id, from, to) => [ev(from, 'agent-start', { role, id, branch: B }), ...(to ? [ev(to, 'agent-end', { role, id, branch: B })] : [])];
const gate = (id, from, to, code) => [ev(from, 'gate-start', { id, branch: B }), ...(to ? [ev(to, 'gate-end', { id, code })] : [])];

test('збірка: видно, що додається зараз; ворота озиваються — вона йде, мовчать — «немає звістки»; готове лишається', () => {
  const b = (min, state, x = {}) => ev(min, 'build', { state, ...x });
  const going = [b(0, 'working', { now: 96, tasks: [] }), b(1, 'working', { now: 99, tasks: [96] }), ev(1, 'gate-start', { id: 'g', branch: 'nightly-proba-12-x' })];
  assert.deepEqual([onPage(going, 5).build.now, onPage(going, 5).build.tasks, onPage(going, 5).build.lost], [99, [96], false]);
  assert.equal(onPage([...going, ev(30, 'gate-progress', { id: 'g', step: 'corpus' })], 40).build.lost, false);
  assert.equal(onPage(going, 60).build.lost, true);
  const ready = onPage([...going, b(50, 'ready', { tasks: [96, 99], skip: [101], branch: 'nightly/2026-12-17' })], 600).build;
  assert.deepEqual([ready.state, ready.tasks, ready.lost], ['ready', [96, 99], false]);
  assert.equal(onPage([START], 5).build, null);
});

test('збірка на сторінці: хоч одну задачу відхилено, відкладено чи злито — «застаріла», а не «Злий збірку»', () => {
  const issue = (number, labels = ['можна-вночі']) => ({ number, pr: false, labels, title: 'т' });
  const pr = (number, closes, title = 'Задача') => ({ number, pr: true, labels: [], title, closes });
  const b = pr(130, [96, 99], 'Збірка 17.12: задачі 96, 99');
  assert.deepEqual([isBuild(b), isBuild(pr(5, [], 'Збірка пакета .mcpb'))], [true, false]);
  assert.equal(buildStale(b, [b, pr(121, [96]), pr(122, [99]), issue(96), issue(99)]), undefined);
  assert.equal(buildStale(b, [b, pr(122, [99]), issue(96), issue(99)]), 96); // PR закрито
  assert.equal(buildStale(b, [b, pr(121, [96]), pr(122, [99]), issue(96), issue(99, ['можна-вночі', 'потрібна-людина'])]), 99);
  assert.equal(buildStale(b, [b, pr(121, [96]), pr(122, [99]), issue(99)]), 96); // задачу закрито
});

test('стан: кроки задачі за порядком, ворота з поступом і кодом', () => {
  const s = buildState([
    START,
    ev(1, 'agent-start', { role: 'designer', id: 'a', branch: B }), ev(4, 'agent-end', { role: 'designer', id: 'a', branch: B }),
    ev(5, 'agent-start', { role: 'implementer', id: 'b', branch: B }), ev(9, 'agent-end', { role: 'implementer', id: 'b', branch: B }),
    ev(10, 'gate-start', { id: 'g', branch: B }), ev(12, 'gate-progress', { id: 'g', phase: 'corpus', done: 5, total: 16 }),
  ], [], T0 + 13 * 60000);
  const [task] = s.shift.tasks;
  assert.deepEqual(task.steps.map((x) => [x.stage, Boolean(x.end)]), [['plan', true], ['code', true], ['gate', false]]);
  assert.deepEqual([task.steps[2].done, task.steps[2].total, task.steps[2].phase], [5, 16, 'corpus']);
  assert.equal(s.shift.end, null);
});

test('стан: designer — етап «план», як і давня назва architect у журналі за минулі дні', () => {
  const s = buildState([
    START,
    ev(1, 'agent-start', { role: 'designer', id: 'd', branch: B }), ev(3, 'agent-end', { role: 'designer', id: 'd', branch: B }),
    ev(4, 'agent-start', { role: 'architect', id: 'a', branch: B }), ev(6, 'agent-end', { role: 'architect', id: 'a', branch: B }),
  ], [], T0 + 7 * 60000);
  assert.deepEqual(s.shift.tasks[0].steps.map((x) => [x.stage, x.role]), [['plan', 'designer'], ['plan', 'architect']]);
});

test('стан: друге коло — окремий крок; підсумок і адреса PR — зі звіту зміни', () => {
  const s = buildState([START, ...gate('g1', 1, 2, 1), ...gate('g2', 5, 6, 0), ev(9, 'shift-end', { id: 'z1', tasks: [{ number: 96, result: 'pr', pr: 'https://github.com/o/r/pull/1' }] })], [], T0 + 10 * 60000);
  const [task] = s.shift.tasks;
  assert.deepEqual(task.steps.map((x) => [x.round, x.code]), [[1, 1], [2, 0]]);
  assert.deepEqual([task.result, task.pr, s.shift.end], ['pr', 'https://github.com/o/r/pull/1', at(9)]);
});

test('стан: робота поза зміною не потрапляє в її задачі й не подовжує її', () => {
  const s = buildState([START, ev(1, 'agent-start', { role: 'designer', id: 'a', branch: B }), ev(60, 'gate-start', { id: 'g', branch: 'moya-hilka' })], [], T0 + 61 * 60000);
  assert.equal(s.shift.tasks[0].steps.length, 1);
  assert.deepEqual(s.outside.map((x) => x.branch), ['moya-hilka']);
  assert.equal(s.shift.last, at(1));
});

test('сторінка: зелене — лише пройдені ворота, після яких код не змінювали', () => {
  const last = (events, min = 60) => { const { steps } = onPage([START, ...events], min).shift.tasks[0]; return steps.map((x) => ({ ...stepView(x, steps, T0 + min * 60000) })); };
  assert.deepEqual(last(gate('g', 1, 11, 0))[0], { cls: 'ok', text: 'пройдено, 10 хв' });
  assert.equal(last(gate('g', 1, 11, 1))[0].cls, 'fail');
  assert.match(last(gate('g', 1, 11, 2))[0].text, /не змогли перевірити/); // код 2 — це не «пройдено»
  assert.match(last(gate('g', 1, 11, undefined))[0].text, /не змогли перевірити/);
  // Рецензент закінчив — чи є «Блокує», журнал не знає.
  assert.deepEqual(last(agent('reviewer', 'r', 1, 5))[0], { cls: 'past', text: 'закінчив, 4 хв' });
  // Після пройдених воріт код переписують: нового коду вони не бачили.
  assert.match(last([...gate('g', 1, 11, 0), ...agent('reviewer', 'r', 12, 15), ...agent('implementer', 'i', 16)])[0].text, /треба ще раз/);
  // Ворота вбито, зміна здала звіт: кінця немає — не зелене.
  const cut = last([...gate('g', 1), ev(30, 'shift-end', { id: 'z1', tasks: [{ number: 96, result: 'не-завершено' }] })]);
  assert.deepEqual(cut[0], { cls: 'fail', text: 'обірвано, не завершено' });
  // Ворота пішли знову — попередній прогін обірвано, а не «працює» поруч.
  assert.deepEqual(last([...gate('g1', 1), ...gate('g2', 5, 15, 0)]).map((x) => x.cls), ['fail', 'ok']);
});

test('сторінка: хто мовчить, той не «працює», хоч стану ніхто не переписав', () => {
  const events = [START, ...agent('designer', 'a', 1)];
  assert.deepEqual([onPage(events, 30).shift.lost, onPage(events, 30).working.length], [false, 1]);
  const late = onPage(events, 2 + SILENT_MS.agent / 60000);
  assert.deepEqual([late.shift.lost, late.working.length], [true, 0]);
  const dead = onPage([ev(0, 'gate-start', { id: 'g', branch: 'b' })], 1 + SILENT_MS.gate / 60000);
  assert.deepEqual([dead.working.length, dead.outside[0].lost], [0, true]);
  // Без гілки (HEAD) — не знаємо, чи це той самий прогін: чужого не закриваємо.
  const two = onPage([ev(0, 'gate-start', { id: 'g1', branch: 'HEAD' }), ev(1, 'gate-start', { id: 'g2', branch: 'HEAD' }), ev(2, 'gate-end', { id: 'g1', code: 0 })], 3);
  assert.deepEqual([...two.outside].map((x) => [x.id, Boolean(x.cut), x.code]), [['g2', false, null], ['g1', false, 0]]);
  // «За останні 12 годин» — від часу показу, а не запису.
  assert.equal(onPage([ev(0, 'gate-start', { id: 'g', branch: 'b' }), ev(5, 'gate-end', { id: 'g', code: 0 })], 13 * 60).outside.length, 0);
});

test('стан: обірвану зміну не оживляє ні робота над її гілкою вранці, ні звіт іншої зміни', () => {
  const morning = buildState([START, ...agent('designer', 'a', 1, 3), ...gate('g', 500, 510, 0)], [], T0 + 511 * 60000);
  const [task] = morning.shift.tasks;
  assert.equal(morning.outside[0].branch, B); // сторінка скаже: «можливо, продовження зміни»
  assert.deepEqual([morning.shift.lost, morning.shift.last, task.steps.length, morning.outside.length], [true, at(3), 1, 1]);
  const other = buildState([START, ...agent('designer', 'a', 1, 3), ev(1440, 'shift-end', { id: 'z2', stopped: 'ніч пропущено', tasks: [] })], [], T0 + 1441 * 60000);
  assert.deepEqual([other.shift.end, other.shift.stopped], [null, null]);
});

test('сторінка: GitHub не відповів або дані старі — «нічого не чекає» не кажемо', () => {
  const g = { at: T0, issues: [], failed: false };
  assert.equal(fresh(g, T0 + 60000).note, null);
  assert.match(fresh({ ...g, failed: true }, T0 + 60000).note, /не відповідає.*дані за/);
  assert.match(fresh(g, T0 + 3600000).note, /не відповідає.*дані за/);
  assert.equal(fresh({ failed: true }, T0).issues, null);
  assert.match(fresh(null, T0).note, /Питаю/);
  assert.match(PAGE, /known\.note \? 'Не знаю: GitHub не відповідає\.' : none/);
});

test('GitHub: звично — раз на п\'ять хвилин; є причина — раніше, але не частіше ніж раз на дві з половиною', async () => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  const asks = [];
  const answer = { issues: [], pulls: [], 'pulls/7': { merged: false } };
  let now = T0;
  let ok = true;
  const page = vm.runInNewContext(`${script.slice(script.indexOf('let github'), script.indexOf('const priority'))}({ loadGithub, seen: () => github })`, {
    GITHUB_EVERY: 5 * 60000, REPO: 'a/b', OWNER: 'a', render() {}, localStorage: { getItem: () => null, setItem() {} }, Date: { now: () => now },
    fetch: (url) => { const what = url.match(/(issues|pulls(\/\d+)?)(\?|$)/)[1]; if (what === 'issues') asks.push((now - T0) / 1000); return ok ? Promise.resolve({ ok: true, json: () => answer[what] }) : Promise.reject(new Error('немає мережі')); },
  });
  const ask = async (sec, soon) => { now = T0 + sec * 1000; page.loadGithub(soon); await new Promise(setImmediate); };
  await ask(0);
  await ask(100, true); // щойно питали
  await ask(200); // без причини — рано
  await ask(200, true);
  ok = false;
  await ask(360, true);
  await ask(520, true); // не відповів — не засипаємо запитами
  await ask(661, true);
  assert.deepEqual(asks, [0, 200, 360, 661]);
  assert.equal(page.seen().failed, true);

  // Гілку й коміт PR беремо лише зі свого репозиторію; чужі задачі й PR не показуємо.
  ok = true;
  const a = { login: 'a' };
  answer.issues = [{ number: 5, title: 'З', user: a, labels: [{ name: 'можна-вночі' }] }, { number: 9, title: 'PR', user: a, labels: [], pull_request: {} }, { number: 6, title: 'чужа', user: { login: 'x' }, labels: [] }];
  answer.pulls = [{ number: 9, title: 'PR', user: a, labels: [], body: 'Спирається на PR №7: без нього не зливати.\nCloses #5', head: { ref: 'night/5-x', sha: 'f'.repeat(40), repo: { full_name: 'a/b' } } }, { number: 10, title: 'форк', user: a, labels: [], body: null, head: { ref: 'night/5-x', sha: '0', repo: null } }];
  await ask(2000);
  assert.deepEqual(JSON.parse(JSON.stringify(page.seen().issues)), [
    { number: 5, title: 'З', pr: false, labels: ['можна-вночі'], closes: [] },
    { number: 9, title: 'PR', pr: true, labels: [], branch: 'night/5-x', sha: 'f'.repeat(40), needs: [{ number: 7, merged: false }], closes: [5] },
    { number: 10, title: 'форк', pr: true, labels: [], branch: null, sha: '0', needs: [], closes: [] },
  ]);
});

test('наповнення: ворота — за справжньою часткою, агент — за звичайним часом, не знаємо — не вигадуємо', () => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  const fillOf = vm.runInNewContext(`${script.slice(script.indexOf('/** Етапи маршруту'), script.indexOf('/** Що вже пройшла'))}(fillOf)`);
  const s = (x) => ({ start: at(0), end: null, ...x });
  const now = T0 + 3 * 60000;
  assert.equal(fillOf(s({ stage: 'gate', phase: 'corpus', done: 5, total: 20 }), {}, now), 0.25);
  assert.equal(fillOf(s({ stage: 'gate', phase: 'tests' }), {}, now), null);
  assert.equal(fillOf(s({ stage: 'review' }), { review: 6 }, now), 0.5);
  assert.equal(fillOf(s({ stage: 'review' }), { review: 1 }, now), 0.95); // довше, ніж зазвичай, — але ще не готово
  assert.equal(fillOf(s({ stage: 'plan', end: at(1) }), {}, now), 1);
  // Звичайний час — медіана завершених кроків; двох замало, обірвані не рахуються.
  const runs = (n) => Array.from({ length: n }, (_, i) => agent('reviewer', `r${i}`, i * 20, i * 20 + [4, 6, 11][i % 3])).flat();
  assert.deepEqual(buildState(runs(2), [], T0 + 200 * 60000).typical, {});
  assert.deepEqual(buildState(runs(3), [], T0 + 200 * 60000).typical, { review: 6 });
});

/** Усе, що сторінка вирішує до малювання. */
const { linesOf, boardOf, nowOf, buildStale, isBuild } = (() => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  const part = (from, to) => script.slice(script.indexOf(from), script.indexOf(to));
  return vm.runInNewContext(`${part('const REPO', 'let github')}${part('const priority', 'function renderNow(')}${part('/** Етапи маршруту', '/** Перемикач теми')}({ linesOf, boardOf, nowOf, buildStale, isBuild })`, { document: {} });
})();
const plain = (x) => JSON.parse(JSON.stringify(x));
const issue = (number, ...labels) => ({ number, pr: false, labels, title: `Задача ${number}`, closes: [] });
const night = (n, ...x) => issue(n, 'можна-вночі', ...x);
/** Коміт PR — те саме число, що й номер: ворота звіряються з ним. */
const pr = (number, closes, { title = 'т', branch = closes.length === 1 ? `night/${closes[0]}-${closes[0] === 96 ? 'zupyneno' : 'x'}` : null, sha = `c${number}` } = {}) => ({ number, pr: true, labels: [], title, closes, branch, sha });
/** Записи воріт: { c123: [код, хвилина, хвилина першого запуску] }. */
const gates = (x) => Object.fromEntries(Object.entries(x).map(([sha, [code, min, since = min]]) => [sha, { at: at(min), since: at(since), code, ok: code === 0 }]));
/** Непорожні групи рядків: [що на ящику, на якій зупинці]. */
const shape = (rows) => plain(Object.fromEntries(Object.entries(rows).filter(([, v]) => v.length).map(([k, v]) => [k, v.map((r) => [r.box, r.at])])));
const two = { ...START, tasks: [{ number: 96, title: 'а' }, { number: 101, title: 'б' }] };
const END = (min, result = 'pr') => ev(min, 'shift-end', { id: 'z1', tasks: [{ number: 96, result, pr: result === 'pr' ? 'https://github.com/o/r/pull/123' : null }] });
/** Дошка о цій хвилині: issues — що відповів GitHub, null — не відповів. */
const board = (events, min, issues, more = {}) => plain(boardOf({ ...onPage(events, min), ...more }, issues ? { issues, note: null } : { issues: null, note: 'не знаю' }, T0 + min * 60000));
const seg = (row, id) => row.segs.find((s) => s.id === id);
const stat = (b, what) => b.stats.find((s) => s[1] === what)?.[0];

test('дошка: кожна задача — один рядок і на своєму місці', () => {
  const z = onPage([two, ...agent('designer', 'a', 1, 3), ...agent('implementer', 'i', 4)], 10);
  // Узята, але ще не почата — у черзі; та, що йде, — на своїй зупинці, з тим, що вже пройшла.
  const rows = linesOf(z, [night(96), night(101), night(99), night(103, 'потрібна-людина'), issue(105, 'зі-мною'), pr(121, [])], T0 + 10 * 60000);
  assert.deepEqual(shape(rows), { work: [['№96', 'code']], you: [['PR 121', 'you'], ['№103', 'queue']], queue: [['№101', 'queue'], ['№99', 'queue']] });
  assert.deepEqual([rows.work[0].marks.plan.text, rows.work[0].marks.code.cls], ['закінчив, 2 хв', 'run-now']);
  // PR уже є — задача чекає на власника, а не працює; номер на ящику — задачі, у відповіді — PR.
  const done = onPage([two, ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0), ...agent('reviewer', 'r', 9.2, 9.8)], 10);
  const ready = linesOf({ ...done, gates: gates({ c123: [0, 9] }) }, [night(96), night(101), pr(123, [96])], T0 + 10 * 60000);
  assert.deepEqual(shape(ready), { you: [['№96', 'you']], queue: [['№101', 'queue']] });
  assert.deepEqual([ready.you[0].say, ready.you[0].ask, ready.you[0].note], ['Злий PR №123', true, null]);
  // Збірка — одна пропозиція замість своїх задач; застаріла «злий» не радить.
  const b = pr(130, [96, 99], { title: 'Збірка 17.12: задачі 96, 99' });
  const all = [b, pr(123, [96]), pr(124, [99]), night(96), night(99)];
  const idle = { ...onPage([], 10), gates: gates({ c123: [0, 1], c124: [0, 2], c130: [0, 9] }) };
  assert.deepEqual(shape(linesOf(idle, all, T0)), { you: [['Збірка', 'you']] });
  assert.doesNotMatch(linesOf(idle, all.filter((i) => i.number !== 124), T0).you[0].say, /Злий/);
  // Зміна обірвалася — «немає звістки», а не «працює». GitHub мовчить — лише те, що знає журнал.
  const lost = linesOf(onPage([two, ...agent('implementer', 'i', 4)], 200), null, T0 + 200 * 60000);
  assert.deepEqual([shape(lost), lost.lost[0].marks.code.text], [{ lost: [['№96', 'code']], queue: [['№101', 'queue']] }, 'немає звістки']);
});

test('дошка: зміна ще триває, а задача вже потребує людини — питання видно одразу', () => {
  const events = [two, ...agent('reviewer', 'r', 1, 5), ev(6, 'agent-start', { role: 'designer', id: 'p', branch: 'night/101-x' })];
  const b = board(events, 8, [night(96, 'потрібна-людина'), night(101)]);
  assert.deepEqual(shape(b.rows), { work: [['№101', 'plan']], you: [['№96', 'review']] });
  assert.equal(stat(b, 'чекає на вас'), 1);
});

const SHIFT = [START, ...agent('designer', 'p', 0.5, 0.9), ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0), ...agent('reviewer', 'r', 10, 11), END(12)];
const G = { gates: gates({ c123: [0, 9] }) };
const you = (...x) => board(...x).rows.you.map((r) => [r.box, r.say, r.note]);

test('дошка: «Злий» — лише коли ворота пройшов саме той коміт, що в PR', () => {
  const issues = [night(96), pr(123, [96])];
  const [good] = board(SHIFT, 20, issues, G).rows.you;
  assert.deepEqual([good.say, good.ask, good.note, seg(good, 'gate').cls], ['Злий PR №123', true, null, 'ok']);
  // На GitHub уже інший коміт — хоч би хто його зробив; ворота код 1 чи 2; записів не прочитано.
  for (const [more, why] of [
    [{ gates: gates({ old: [0, 9] }) }, /запису про останній коміт немає/], [{ gates: gates({ c123: [1, 9] }) }, /не пройдено/],
    [{ gates: gates({ c123: [2, 9] }) }, /не змогли перевірити/], [{ gates: null }, /не знаю/], [{}, /не знаю/],
  ]) {
    const [r] = board(SHIFT, 20, issues, more).rows.you;
    assert.deepEqual([r.say, r.ask, seg(r, 'gate').cls === 'ok'], ['PR 123: зливати рано', false, false]);
    assert.match(r.note, why);
  }
  // Почалася вже наступна зміна — нічого не забуто: ні етапи, ні провал.
  const later = [...SHIFT, ...agent('implementer', 'i2', 600, 610), ...gate('g2', 611, 620, 1), ev(1440, 'shift-start', { id: 'z2', tasks: [] }), ev(1441, 'shift-end', { id: 'z2', tasks: [] })];
  const [old] = board(later, 1450, issues, { gates: gates({ c123: [1, 620] }) }).rows.you;
  assert.deepEqual([old.ask, seg(old, 'plan').cls, seg(old, 'gate').cls], [false, 'done', 'bad']);
  // Рецензент бачив попередній код або замовк.
  assert.match(you([...SHIFT, ...agent('implementer', 'i2', 600, 610)], 700, issues, G)[0][2], /Рецензент бачив попередній код/);
  assert.match(you([...SHIFT, ...agent('reviewer', 'r2', 600)], 800, issues, G)[0][2], /Рецензент не закінчив/);
  assert.match(you([...SHIFT, ...agent('implementer', 'i2', 600)], 800, issues, G)[0][2], /Агент не закінчив/);
  // Код доробила сама сесія: агентів журнал не бачив, але коміт новий — рецензент дивився не його.
  const byHand = board([...SHIFT, ...gate('g2', 611, 620, 0)], 700, issues, { gates: gates({ c123: [0, 620] }) }).rows.you[0];
  assert.deepEqual([byHand.ask, byHand.note, seg(byHand, 'gate').cls, seg(byHand, 'review').text], [false, 'Рецензент бачив попередній код', 'ok', 'бачив попередній код']);
  // Ворота того самого коміту повторили — рецензент чинний.
  assert.equal(board(SHIFT, 700, issues, { gates: gates({ c123: [0, 620, 9] }) }).rows.you[0].ask, true);
  // Рецензента зміни не записано — не радимо.
  assert.match(you([START, ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0), END(12)], 20, issues, G)[0][2], /Рецензента не записано/);
});

test('дошка: PR спирається на інший — «Злий» лише після того, як того злито', () => {
  const G2 = { gates: gates({ c140: [0, 5], c141: [0, 5] }) };
  const next = (merged) => ({ ...pr(141, [], { branch: 'b' }), needs: [{ number: 140, merged }] });
  const note = (...issues) => you([], 20, issues, G2).find(([box]) => box === 'PR 141');
  assert.deepEqual(note(next(true)).slice(1, 2), ['Злий PR №141']);
  assert.match(note(next(false))[2], /його відхилено/);
  assert.match(note(next(null))[2], /не знаю, чи його злито/);
  assert.match(note(next(null), pr(140, []))[2], /спершу він/);
});

test('дошка: PR з іншого чату не бере воріт зміни; над ким працюють — лише «у роботі»', () => {
  // №96 зміна віддала людині; PR 125 зроблено деінде, ворота там не пройшли.
  const asked = [...SHIFT.slice(0, -1), END(12, 'потрібна-людина')];
  const other = board(asked, 700, [night(96), pr(125, [96], { branch: 'moya-hilka' })], { gates: gates({ c123: [0, 9], c125: [1, 620] }) });
  assert.deepEqual([other.rows.you[0].ask, other.rows.you[0].segs, stat(other, 'готово за зміну')], [false, null, '0 з 1']);
  // Готовий PR саме переробляють, навіть після ще однієї зміни: один рядок, «Злий» немає.
  const redo = [...SHIFT, ev(1440, 'shift-start', { id: 'z2', tasks: [] }), ev(1441, 'shift-end', { id: 'z2', tasks: [] }), ...agent('implementer', 'i3', 1600)];
  assert.deepEqual(shape(board(redo, 1602, [night(96), pr(123, [96])], G).rows), { work: [['№96', 'code']] });
  assert.deepEqual(shape(board(redo, 1602, [night(96), pr(123, [96], { branch: 'night/96-inakshe' })], G).rows), { work: [['№96', 'code']] }); // і на іншій гілці
  // «Візьми задачу 99» у чаті — теж один раз.
  const take = [ev(0, 'agent-start', { role: 'implementer', id: 'k', branch: 'night/99-y' })];
  assert.deepEqual(shape(board(take, 2, [night(99)]).rows), { work: [['№99', 'code']] });
  // Перевірка правил — теж робота.
  const rules = board([ev(0, 'agent-start', { role: 'rules-reviewer', id: 'q', branch: 'moya' })], 2, []);
  assert.deepEqual([shape(rules.rows), stat(rules, 'у роботі')], [{ work: [['разом', 'review']] }, 1]);
});

test('дошка: питання до власника видно, навіть коли PR уже є', () => {
  assert.deepEqual(you(SHIFT, 20, [night(96, 'потрібна-людина'), pr(123, [96])], G), [['№96', 'Є питання до вас: чат архітектора', 'Є PR 123, але зливати його рано']]);
});

test('дошка: «Злий збірку» — лише поки збірка й кожна її задача такі, якими їх перевірено', () => {
  const B99 = 'night/99-x';
  const b = pr(130, [96, 99], { title: 'Збірка 17.12: задачі 96, 99', branch: 'nightly/2026-12-17' });
  const issues = [night(96), night(99), pr(123, [96]), pr(124, [99]), b];
  const g = { c123: [0, 9], c124: [0, 10], c130: [0, 30] };
  const say = (events, min, gs = g, list = issues) => you(events, min, list, { gates: gates(gs) }).filter(([box]) => box === 'Збірка').map(([, s, n]) => [s, n]);
  const all = (events, min, gs = g, list = issues) => shape(board(events, min, list, { gates: gates(gs) }).rows);
  assert.deepEqual([say(SHIFT, 40), all(SHIFT, 40)], [[['Злий збірку', 'Ворота: пройдено. Перед злиттям її ще звірять із main']], { you: [['Збірка', 'you']] }]);
  // Одна задача збірки спирається на іншу — разом їх зливати можна; повторні ворота того самого коміту збірки не старять.
  const chain = issues.map((i) => (i.number === 124 ? { ...i, needs: [{ number: 123, merged: null }] } : i));
  assert.equal(say(SHIFT, 700, { ...g, c123: [0, 620, 9] }, chain)[0][0], 'Злий збірку');
  // Другий PR до тієї самої задачі не зникає.
  assert.deepEqual(you(SHIFT, 40, [...issues, pr(125, [96], { branch: 'moya' })], { gates: gates(g) }).map(([box]) => box), ['Збірка', '№96']);
  const no = (why, ...x) => { const [[s, n]] = say(...x); assert.equal(s, 'PR 130: зливати рано'); assert.match(n, why); };
  no(/№96: ворота: не пройдено/, SHIFT, 700, { ...g, c123: [1, 620] }); // задачу переписали, ворота код 1
  no(/№99 відтоді змінено/, SHIFT, 700, { ...g, c124: [0, 620] }); // переписали й перевірили — але не разом
  no(/№99: його саме переробляють/, [...SHIFT, ev(600, 'agent-start', { role: 'implementer', id: 'x', branch: B99 })], 602);
  no(/Новішої збірки не вдалося/, [...SHIFT, ev(600, 'build', { state: 'failed' })], 700);
  no(/Ворота: запису про останній коміт немає/, SHIFT, 40, { c123: [0, 9], c124: [0, 10] });
  // Її задачі тоді видно окремо; старіша збірка застаріла завжди.
  assert.equal(board(SHIFT, 700, issues, { gates: gates({ ...g, c123: [1, 620] }) }).rows.you.length, 3);
  const old = pr(120, [96, 99], { title: 'Збірка 16.12: задачі 96, 99', branch: 'nightly/2026-12-16' });
  assert.deepEqual(say(SHIFT, 40, { ...g, c120: [0, 25] }, [...issues, old]), [['PR 120: зливати рано', 'Застаріла: є новіша, PR 130'], ['PR 130: зливати рано', 'Спершу закрити стару збірку, PR 120']]); // дві відкриті не зіллє й integrate.mjs --check
});

test('дошка: чого журнал не записав, те не намальовано пройденим', () => {
  // Без плану, збірки й рецензента: порожні відрізки з поясненням, і зливати не радимо.
  const b = board([START, ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0), END(12)], 20, [night(96), pr(123, [96])], { integrator: true, ...G });
  const [row] = b.rows.you;
  assert.deepEqual(['plan', 'review', 'build'].map((id) => [seg(row, id).cls, seg(row, id).fill, seg(row, id).text]), [['', 0, 'немає запису'], ['', 0, 'немає запису'], ['', 0, 'окремо, без збірки']]);
  // PR зроблено не зміною: етапів немає, про ворота сказано прямо.
  const own = board([], 20, [pr(121, [])], { gates: gates({ c121: [0, 5] }) }).rows.you[0];
  assert.deepEqual([own.segs, own.ask, own.note], [null, true, 'Ворота: пройдено. Чи дивився рецензент, журнал не знає']);
});

test('дошка: обірване — не «у роботі»; немає журналу — не «0»', () => {
  const b = board([two, ...agent('implementer', 'i', 4)], 200, [night(96), night(101)]);
  assert.deepEqual([stat(b, 'у роботі'), stat(b, 'без звістки'), stat(b, 'у черзі')], [0, 1, 1]);
  const none = plain(boardOf({ missing: true, shift: null, outside: [], working: [], shifts: [] }, { issues: [], note: null }, T0));
  assert.equal(stat(none, 'у роботі'), '—');
});

test('дошка: скільки лишилося, не знаємо — так і показано, а не вигадану частку', () => {
  const fill = (more, min) => board([START, ...gate('g', 1), ...more], min, []).route.find((s) => s.id === 'gate').fill;
  assert.equal(fill([], 5), null);
  assert.equal(fill([ev(9, 'gate-progress', { id: 'g', phase: 'corpus', done: 1, total: 16 })], 10), 1 / 16);
  assert.match(PAGE, /s\.fill === null \? 'ring blind'/);
  assert.doesNotMatch(PAGE, /\.blind[^}]*width: (?!100%)/); // нерухома смуга незнання не схожа на частку
});

test('угорі: ворота поза зміною замовкли — «відпочиває» не кажемо; збірку не перевірено — видно', () => {
  const say = (events, min) => plain(nowOf(onPage(events, min), T0 + min * 60000));
  const run = ev(0, 'gate-start', { id: 'g', branch: 'moya-hilka' });
  assert.match(say([run], 5).title, /разом із вами: ворота/);
  const gone = say([run], 60);
  assert.deepEqual([gone.title, /Немає звістки: ворота, гілка moya-hilka/.test(gone.text)], ['Роботи зараз не видно', true]);
  assert.equal(say([run, ev(3, 'gate-end', { id: 'g', code: 0 })], 60).title, 'Заводик відпочиває');
  // Так само й про роботу над задачею після зміни.
  assert.match(say([START, ...gate('g0', 1, 2, 0), END(3, 'потрібна-людина'), ...gate('g', 30)], 90).text, /Немає звістки: ворота, гілка night/);
  assert.match(say([ev(0, 'build', { state: 'working', now: 96, tasks: [] })], 60).text, /Немає звістки: збірка/);
  const build = board([ev(0, 'build', { state: 'failed' })], 5, []).route.find((s) => s.id === 'build');
  assert.deepEqual([build.cls, /не вдалося перевірити/.test(build.who)], ['bad', true]);
});

test('тема: вибір пам\'ятає браузер; вибрали ту саму, що в системі, — далі знову як у системі', () => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  const code = script.slice(script.indexOf('/** Перемикач теми'), script.indexOf('const before = new Map()'));
  const store = new Map();
  const root = { dataset: {} };
  let label;
  let click;
  const button = { addEventListener: (_, f) => { click = f; }, replaceChildren: (_, text) => { label = text; } };
  const icons = { content: { querySelector: () => ({ cloneNode() {} }) } };
  vm.runInNewContext(code, {
    $: (id) => (id === 'theme' ? button : icons), document: { documentElement: root }, matchMedia: () => ({ matches: true, addEventListener() {} }),
    localStorage: { setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
  });
  assert.equal(label, 'Світла тема'); // у системі темна
  click();
  assert.deepEqual([root.dataset.theme, store.get('zavodyk-theme'), label], ['light', 'light', 'Темна тема']);
  click();
  assert.deepEqual([root.dataset.theme, store.size, label], [undefined, 0, 'Світла тема']);
});

test('журнал: обірваний рядок не заважає; назва задачі не стає розміткою сторінки', (t) => {
  const dir = temp(t);
  const paths = { dir, nightDir: null };
  assert.equal(note({ kind: 'shift-start', tasks: [{ number: 1, title: '</script><b>' }] }, { paths, now: T0 }), true);
  fs.appendFileSync(path.join(dir, 'events.jsonl'), '{"at":"2026-12\n');
  assert.equal(note({ kind: 'gate-start', id: 'g', branch: 'night/1-x' }, { paths, now: T0 + 1000 }), true);
  assert.equal(readEvents(dir).length, 2);
  const js = fs.readFileSync(path.join(dir, 'stan.js'), 'utf8');
  assert.ok(!js.includes('<'));
  const sandbox = { window: {} };
  vm.runInNewContext(js, sandbox);
  assert.equal(sandbox.window.ZAVODYK.shift.tasks[0].title, '</script><b>');
  assert.equal(fs.readFileSync(path.join(dir, 'zavodyk.html'), 'utf8').replace(/\r\n/g, '\n'), PAGE);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  assert.doesNotMatch(PAGE, /innerHTML|insertAdjacentHTML|document\.write/);
});

test('журнал: давні події прибираються на початку зміни; звіти змін — найновіші першими', (t) => {
  const dir = temp(t);
  const nightDir = path.join(dir, 'reports');
  fs.mkdirSync(nightDir);
  const report = (name, start) => fs.writeFileSync(path.join(nightDir, name), JSON.stringify({ start, end: start, tasks: [{ number: 5, result: 'pr' }] }));
  report('2026-12-16.json', at(-900));
  report('2026-12-16-2.json', at(-800));
  fs.writeFileSync(path.join(nightDir, '2026-12-15.json'), '{');
  const paths = { dir: path.join(dir, 'z'), nightDir };
  note({ kind: 'gate-start', id: 'old', branch: 'b' }, { paths, now: T0 - 20 * 86400000 });
  note({ kind: 'shift-start', tasks: [] }, { paths, now: T0 });
  assert.deepEqual(readEvents(paths.dir).map((e) => e.kind), ['shift-start']);
  assert.deepEqual(writeState(paths, T0).shifts.map((s) => s.start), [at(-800), at(-900)]);
});

test('ворота коміту: останній запуск, без незакомічених змін і проти main — як у запобіжнику; не прочитано — «не знаємо»', (t) => {
  const dir = temp(t);
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(40));
  const row = (head, code, min, more = {}) => JSON.stringify({ at: at(min), head, dirty: false, baseRef: null, code, ...more });
  fs.writeFileSync(path.join(dir, 'results.jsonl'), `${[row(a, 1, 1), row(a, 0, 2), row(b, 0, 3), row(b, 1, 4), row(c, 0, 5, { dirty: true }), row(d, 0, 6, { baseRef: 'v0.5.0' })].join('\n')}\n`);
  const seen = readGates(dir, T0);
  assert.deepEqual([a, b, c, d].map((x) => seen[x].ok), [true, false, false, false]);
  for (const x of [a, b, c, d]) assert.equal(seen[x].ok, gatePassed(dir, x));
  assert.deepEqual([seen[a].since, seen[a].at], [at(1), at(2)]);
  assert.equal(readGates(path.join(dir, 'nemaie')), null);
  const paths = { dir: path.join(dir, 'z'), nightDir: null, reportsDir: dir };
  note({ kind: 'gate-start', id: 'g', branch: 'x' }, { paths, now: T0 });
  assert.equal(writeState(paths, T0).gates[a].ok, true);
});

test('журнал нікому не заважає: немає конфігурації чи теки — мовчить', (t) => {
  const dir = temp(t);
  assert.equal(factoryPaths({ RADA_GATE_CONFIG: path.join(dir, 'nemaie.json') }), null);
  assert.equal(note({ kind: 'gate-start' }, { paths: null }), false);
  const file = path.join(dir, 'file');
  fs.writeFileSync(file, '');
  assert.equal(note({ kind: 'gate-start' }, { paths: { dir: file, nightDir: null } }), false);
});

test('журнал не пише в теку, яку git побачив би: репозиторій публічний', (t) => {
  const dir = temp(t);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const log = path.join(dir, 'zavodyk');
  assert.equal(note({ kind: 'gate-start', id: 'g' }, { paths: { dir: log, nightDir: null } }), false);
  assert.ok(!fs.existsSync(log));
  fs.writeFileSync(path.join(dir, '.gitignore'), 'zavodyk/\n');
  assert.equal(note({ kind: 'gate-start', id: 'g' }, { paths: { dir: log, nightDir: null } }), true);
});

test('хук: записує лише агентів заводика, з гілкою робочої копії; будь-що інше — мовчки код 0', (t) => {
  const dir = temp(t);
  const wt = path.join(dir, 'wt');
  fs.mkdirSync(path.join(dir, 'repo', 'worktrees', 'wt'), { recursive: true });
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(dir, 'repo', 'worktrees', 'wt')}\n`);
  fs.writeFileSync(path.join(dir, 'repo', 'worktrees', 'wt', 'HEAD'), `ref: refs/heads/${B}\n`);
  assert.equal(branchOf(path.join(wt, 'src')), B);
  assert.deepEqual([taskOf(B), taskOf('main'), taskOf(null)], [96, null, null]);

  const log = path.join(dir, 'log');
  const hook = (input) => spawnSync(process.execPath, [path.join(REPO, '.claude/hooks/trace.mjs')], { input, encoding: 'utf8', timeout: 60000, env: { ...process.env, RADA_FACTORY_DIR: log } });
  const call = (hook_event_name, agent_type) => hook(JSON.stringify({ hook_event_name, agent_type, agent_id: 'x', cwd: wt }));
  for (const r of [call('SubagentStart', 'reviewer'), call('SubagentStop', 'reviewer'), call('SubagentStart', 'Explore'), call('SubagentStart', 'designer'), hook('не json')]) assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.deepEqual(readEvents(log).map((e) => [e.kind, e.role, e.branch]), [['agent-start', 'reviewer', B], ['agent-end', 'reviewer', B], ['agent-start', 'designer', B]]);
  // Хук викликає Claude Code лише для агентів із matcher у settings.json: designer має бути й там.
  const matchers = JSON.parse(fs.readFileSync(path.join(REPO, '.claude/settings.json'), 'utf8')).hooks;
  for (const event of ['SubagentStart', 'SubagentStop']) assert.ok(matchers[event].some((m) => m.matcher.split('|').includes('designer')), event);
});
