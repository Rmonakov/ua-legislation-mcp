// Сторінка «Заводик»: журнал подій → стан → сторінка. Лише показує, тож головне — не збрехати й нікому не завадити.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SILENT_MS, branchOf, buildState, factoryPaths, note, readEvents, taskOf, writeState } from '../scripts/lib/factory-log.mjs';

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
  const isBuild = vm.runInNewContext(PAGE.match(/const isBuild = (.*);\n/)[1]);
  const openPr = vm.runInNewContext(PAGE.match(/const openPr = (.*);\n/)[1], { isBuild });
  const stale = vm.runInNewContext(`(${PAGE.match(/function buildStale\([\s\S]*?\n}\n/)[0]})`, { openPr });
  assert.deepEqual([isBuild(b), isBuild(pr(5, [], 'Збірка пакета .mcpb'))], [true, false]);
  assert.equal(stale(b, [b, pr(121, [96]), pr(122, [99]), issue(96), issue(99)]), undefined);
  assert.equal(stale(b, [b, pr(122, [99]), issue(96), issue(99)]), 96); // PR закрито
  assert.equal(stale(b, [b, pr(121, [96]), pr(122, [99]), issue(96), issue(99, ['можна-вночі', 'потрібна-людина'])]), 99);
  assert.equal(stale(b, [b, pr(121, [96]), pr(122, [99]), issue(99)]), 96); // задачу закрито
});

test('стан: кроки задачі за порядком, ворота з поступом і кодом', () => {
  const s = buildState([
    START,
    ev(1, 'agent-start', { role: 'architect', id: 'a', branch: B }), ev(4, 'agent-end', { role: 'architect', id: 'a', branch: B }),
    ev(5, 'agent-start', { role: 'implementer', id: 'b', branch: B }), ev(9, 'agent-end', { role: 'implementer', id: 'b', branch: B }),
    ev(10, 'gate-start', { id: 'g', branch: B }), ev(12, 'gate-progress', { id: 'g', phase: 'corpus', done: 5, total: 16 }),
  ], [], T0 + 13 * 60000);
  const [task] = s.shift.tasks;
  assert.deepEqual(task.steps.map((x) => [x.stage, Boolean(x.end)]), [['plan', true], ['code', true], ['gate', false]]);
  assert.deepEqual([task.steps[2].done, task.steps[2].total, task.steps[2].phase], [5, 16, 'corpus']);
  assert.equal(s.shift.end, null);
});

test('стан: друге коло — окремий крок; підсумок і адреса PR — зі звіту зміни', () => {
  const s = buildState([START, ...gate('g1', 1, 2, 1), ...gate('g2', 5, 6, 0), ev(9, 'shift-end', { id: 'z1', tasks: [{ number: 96, result: 'pr', pr: 'https://github.com/o/r/pull/1' }] })], [], T0 + 10 * 60000);
  const [task] = s.shift.tasks;
  assert.deepEqual(task.steps.map((x) => [x.round, x.code]), [[1, 1], [2, 0]]);
  assert.deepEqual([task.result, task.pr, s.shift.end], ['pr', 'https://github.com/o/r/pull/1', at(9)]);
});

test('стан: робота поза зміною не потрапляє в її задачі й не подовжує її', () => {
  const s = buildState([START, ev(1, 'agent-start', { role: 'architect', id: 'a', branch: B }), ev(60, 'gate-start', { id: 'g', branch: 'moya-hilka' })], [], T0 + 61 * 60000);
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
  const events = [START, ...agent('architect', 'a', 1)];
  assert.deepEqual([onPage(events, 30).shift.lost, onPage(events, 30).working.length], [false, 1]);
  const late = onPage(events, 2 + SILENT_MS.agent / 60000);
  assert.deepEqual([late.shift.lost, late.working.length], [true, 0]);
  const dead = onPage([ev(0, 'gate-start', { id: 'g', branch: 'b' })], 1 + SILENT_MS.gate / 60000);
  assert.deepEqual([dead.working.length, dead.outside[0].lost], [0, true]);
  // Без гілки (HEAD) — не знаємо, чи це той самий прогін: чужого не закриваємо.
  const two = onPage([ev(0, 'gate-start', { id: 'g1', branch: 'HEAD' }), ev(1, 'gate-start', { id: 'g2', branch: 'HEAD' }), ev(2, 'gate-end', { id: 'g1', code: 0 })], 3);
  assert.deepEqual(two.outside.map((x) => [x.id, Boolean(x.cut), x.code]), [['g2', false, null], ['g1', false, 0]]);
  // «За останні 12 годин» — від часу показу, а не запису.
  assert.equal(onPage([ev(0, 'gate-start', { id: 'g', branch: 'b' }), ev(5, 'gate-end', { id: 'g', code: 0 })], 13 * 60).outside.length, 0);
});

test('стан: обірвану зміну не оживляє ні робота над її гілкою вранці, ні звіт іншої зміни', () => {
  const morning = buildState([START, ...agent('architect', 'a', 1, 3), ...gate('g', 500, 510, 0)], [], T0 + 511 * 60000);
  const [task] = morning.shift.tasks;
  assert.deepEqual([morning.shift.lost, morning.shift.last, task.steps.length, task.after.map((s) => s.id), morning.outside.length], [true, at(3), 1, ['g'], 0]);
  const other = buildState([START, ...agent('architect', 'a', 1, 3), ev(1440, 'shift-end', { id: 'z2', stopped: 'ніч пропущено', tasks: [] })], [], T0 + 1441 * 60000);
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

test('GitHub: звично — раз на п\'ять хвилин; є причина — раніше, але не частіше разу на хвилину', async () => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  const asks = [];
  let now = T0;
  let ok = true;
  const load = vm.runInNewContext(`${script.slice(script.indexOf('let github'), script.indexOf('const priority'))}(loadGithub)`, {
    GITHUB_EVERY: 5 * 60000, REPO: 'a/b', OWNER: 'a', render() {}, localStorage: { getItem: () => null, setItem() {} }, Date: { now: () => now },
    fetch: () => { asks.push((now - T0) / 1000); return ok ? Promise.resolve({ ok: true, json: () => [] }) : Promise.reject(new Error('немає мережі')); },
  });
  const ask = async (sec, soon) => { now = T0 + sec * 1000; load(soon); await new Promise(setImmediate); };
  await ask(0);
  await ask(30, true); // щойно питали
  await ask(120); // без причини — рано
  await ask(120, true);
  ok = false;
  await ask(200, true);
  await ask(280, true); // не відповів — не засипаємо запитами
  await ask(501, true);
  assert.deepEqual(asks, [0, 120, 200, 501]);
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
const { linesOf, boardOf, nowOf } = (() => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  const part = (from, to) => script.slice(script.indexOf(from), script.indexOf(to));
  return vm.runInNewContext(`${part('const REPO', 'let github')}${part('const priority', 'function renderNow(')}${part('/** Етапи маршруту', '/** Перемикач теми')}({ linesOf, boardOf, nowOf })`, { document: {} });
})();
const plain = (x) => JSON.parse(JSON.stringify(x));
const issue = (number, ...labels) => ({ number, pr: false, labels, title: `Задача ${number}`, closes: [] });
const night = (n, ...x) => issue(n, 'можна-вночі', ...x);
const pr = (number, closes, title = 'т') => ({ number, pr: true, labels: [], title, closes });
/** Непорожні групи рядків: [що на ящику, на якій зупинці]. */
const shape = (rows) => plain(Object.fromEntries(Object.entries(rows).filter(([, v]) => v.length).map(([k, v]) => [k, v.map((r) => [r.box, r.at])])));
const two = { ...START, tasks: [{ number: 96, title: 'а' }, { number: 101, title: 'б' }] };
const END = (min, result = 'pr') => ev(min, 'shift-end', { id: 'z1', tasks: [{ number: 96, result, pr: result === 'pr' ? 'https://github.com/o/r/pull/123' : null }] });
/** Дошка о цій хвилині: issues — що відповів GitHub, null — не відповів. */
const board = (events, min, issues, more = {}) => plain(boardOf({ ...onPage(events, min), ...more }, issues ? { issues, note: null } : { issues: null, note: 'не знаю' }, T0 + min * 60000));
const seg = (row, id) => row.segs.find((s) => s.id === id);
const stat = (b, what) => b.stats.find((s) => s[1] === what)?.[0];

test('дошка: кожна задача — один рядок і на своєму місці', () => {
  const z = onPage([two, ...agent('architect', 'a', 1, 3), ...agent('implementer', 'i', 4)], 10);
  // Узята, але ще не почата — у черзі; та, що йде, — на своїй зупинці, з тим, що вже пройшла.
  const rows = linesOf(z, [night(96), night(101), night(99), night(103, 'потрібна-людина'), issue(105, 'зі-мною'), pr(121, [])], T0 + 10 * 60000);
  assert.deepEqual(shape(rows), { work: [['№96', 'code']], you: [['PR 121', 'you'], ['№103', 'queue']], queue: [['№101', 'queue'], ['№99', 'queue']] });
  assert.deepEqual([rows.work[0].marks.plan.text, rows.work[0].marks.code.cls], ['закінчив, 2 хв', 'run-now']);
  // PR уже є — задача чекає на власника, а не працює; номер на ящику — задачі, у відповіді — PR.
  const done = onPage([two, ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0)], 10);
  const ready = linesOf(done, [night(96), night(101), pr(123, [96])], T0 + 10 * 60000);
  assert.deepEqual(shape(ready), { you: [['№96', 'you']], queue: [['№101', 'queue']] });
  assert.deepEqual([ready.you[0].say, ready.you[0].ask, ready.you[0].note], ['Злий PR №123', true, null]);
  // Збірка — одна пропозиція замість своїх задач; застаріла «злий» не радить.
  const b = pr(130, [96, 99], 'Збірка 17.12: задачі 96, 99');
  const all = [b, pr(123, [96]), pr(124, [99]), night(96), night(99)];
  const idle = { ...z, shift: null, working: [] };
  assert.deepEqual(shape(linesOf(idle, all, T0)), { you: [['Збірка', 'you']] });
  assert.doesNotMatch(linesOf(idle, all.filter((i) => i.number !== 124), T0).you[0].say, /Злий/);
  // Зміна обірвалася — «немає звістки», а не «працює». GitHub мовчить — лише те, що знає журнал.
  const lost = linesOf(onPage([two, ...agent('implementer', 'i', 4)], 200), null, T0 + 200 * 60000);
  assert.deepEqual([shape(lost), lost.lost[0].marks.code.text], [{ lost: [['№96', 'code']], queue: [['№101', 'queue']] }, 'немає звістки']);
});

test('дошка: зміна ще триває, а задача вже потребує людини — питання видно одразу', () => {
  const events = [two, ...agent('reviewer', 'r', 1, 5), ev(6, 'agent-start', { role: 'architect', id: 'p', branch: 'night/101-x' })];
  const b = board(events, 8, [night(96, 'потрібна-людина'), night(101)]);
  assert.deepEqual(shape(b.rows), { work: [['№101', 'plan']], you: [['№96', 'review']] });
  assert.equal(stat(b, 'чекає на вас'), 1);
});

test('дошка: після зміни код переписали чи ворота не пройшли — «пройдено» й «Злий» зникають', () => {
  const ready = [START, ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0), END(12)];
  const issues = [night(96), pr(123, [96])];
  const row = (more, min) => board([...ready, ...more], min, issues).rows.you[0];
  assert.deepEqual([seg(row([], 20), 'gate').cls, row([], 20).ask], ['ok', true]);
  // Саме переробляють — у роботі, а не «чекає на вас».
  const doing = board([...ready, ...agent('implementer', 'i2', 600)], 603, issues);
  assert.deepEqual(shape(doing.rows), { work: [['№96', 'code']] });
  // Навіть через два дні, коли зміни на сторінці вже немає: кроки на її гілці не губляться.
  for (const min of [700, 3000]) {
    const changed = row(agent('implementer', 'i2', 600, 610), min);
    assert.deepEqual([seg(changed, 'gate').cls, changed.ask, changed.say], ['done', false, 'PR 123: зливати рано']);
    assert.match(changed.note, /код змінено, треба ще раз/);
  }
  const failed = row([...agent('implementer', 'i2', 600, 610), ...gate('g2', 611, 620, 1)], 700);
  assert.deepEqual([seg(failed, 'gate').cls, failed.ask], ['bad', false]);
  assert.equal(row([...agent('implementer', 'i2', 600, 610), ...gate('g2', 611, 620, 0)], 700).ask, true);
});

test('дошка: чого журнал не записав, те не намальовано пройденим', () => {
  // Без збірки й без рецензента: порожні відрізки з поясненням.
  const b = board([START, ...agent('implementer', 'i', 1, 3), ...gate('g', 4, 9, 0), END(12)], 20, [night(96), pr(123, [96])], { integrator: true });
  const [row] = b.rows.you;
  assert.deepEqual(['plan', 'review', 'build'].map((id) => [seg(row, id).cls, seg(row, id).fill, seg(row, id).text]), [['', 0, 'немає запису'], ['', 0, 'немає запису'], ['', 0, 'окремо, без збірки']]);
  // PR зроблено не зміною: етапів немає, а про ворота сказано прямо.
  const own = board([], 20, [pr(121, [])]).rows.you[0];
  assert.equal(own.segs, null);
  assert.match(own.note, /журнал не знає/);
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
  for (const r of [call('SubagentStart', 'reviewer'), call('SubagentStop', 'reviewer'), call('SubagentStart', 'Explore'), hook('не json')]) assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.deepEqual(readEvents(log).map((e) => [e.kind, e.role, e.branch]), [['agent-start', 'reviewer', B], ['agent-end', 'reviewer', B]]);
});
