// Нічна зміна (scripts/night.mjs): які задачі брати і чи не назве звіт готовим те, що не пройшло ворота. Без мережі й без GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NIGHT, filesOf, missedNight, pick as startShift, pickTasks, reportProblems, reportText, taskLimit } from '../scripts/night.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const issue = (number, labels, login = 'owner') => ({ number, title: `Задача ${number}`, body: 'текст', author: { login }, labels: labels.map((name) => ({ name })) });
const pr = (number, headRefName, x = {}) => ({ number, headRefName, state: 'OPEN', body: '', isCrossRepository: false, ...x });
const pick = (x) => pickTasks({ owner: 'owner', issues: [], prs: [], branches: [], ...x });

test('вибір: лише «можна-вночі», за пріоритетом, потім за номером; не більше, ніж дозволено за ніч', () => {
  const r = pick({ issues: [issue(9, ['можна-вночі', 'пріоритет-2']), issue(7, ['зі-мною', 'пріоритет-1']), issue(8, ['можна-вночі', 'пріоритет-1']), issue(5, ['можна-вночі']), issue(3, ['пріоритет-1', 'можна-вночі']), issue(4, ['можна-вночі', 'пріоритет-3'])] });
  assert.deepEqual(r.tasks.map((t) => t.number), [3, 8, 9]);
  assert.equal(r.tasks.length, NIGHT.maxTasks);
  assert.equal(r.base, NIGHT.base);
  assert.equal(r.tasks[0].branchPrefix, 'night/3-');
});

test('вибір: чужу задачу, «потрібна-людина» і задачу з PR пропущено — і сказано чому', () => {
  const r = pick({
    issues: [issue(1, ['можна-вночі'], 'stranger'), issue(2, ['можна-вночі', 'потрібна-людина']), issue(3, ['можна-вночі']), issue(4, ['можна-вночі']), issue(5, ['можна-вночі'])],
    prs: [pr(30, 'night/3-x'), pr(40, 'інша-гілка', { body: 'Опис.\n\nCloses #4' }), pr(50, 'night/5-x', { state: 'CLOSED' })],
  });
  assert.deepEqual(r.tasks, []);
  assert.deepEqual(r.skipped.map((s) => s.number), [1, 2, 3, 4, 5]);
  assert.match(r.skipped[0].reason, /не власник/);
  assert.match(r.skipped[2].reason, /відкритий PR 30/);
  assert.match(r.skipped[4].reason, /PR 50 уже закрито/);
});

test('вибір: схожий номер, закритий PR з іншої гілки і PR із форка задачі не знімають', () => {
  const r = pick({
    issues: [issue(4, ['можна-вночі'])],
    prs: [pr(1, 'night/44-x', { body: 'Closes #44' }), pr(2, 'fix', { state: 'CLOSED', body: 'Closes #4' }), pr(3, 'night/4-x', { isCrossRepository: true, body: 'Closes #4' })],
  });
  assert.deepEqual(r.tasks.map((t) => t.number), [4]);
});

test('вибір: перервану задачу беремо ще раз, але не без кінця', () => {
  const issues = [issue(4, ['можна-вночі'])];
  assert.deepEqual(pick({ issues, branches: ['night/4-a', 'night/44-b'] }).tasks[0].taken, ['night/4-a']);
  const r = pick({ issues, branches: ['night/4-a', 'night/4-b'] });
  assert.deepEqual(r.tasks, []);
  assert.match(r.skipped[0].reason, /не завершено вже 2/);
});

test('вибір: задачі зі спільними файлами коду разом не беремо; спільний тест — не перешкода', () => {
  const body = (...f) => `## Критерій готовності\n\nсказано в \`src/z.js\`\n\n## Файли, яких стосується\n\n${f.map((x) => `\`${x}\``).join(', ')}.\n\n## Чому\n\n\`src/y.js\``;
  assert.deepEqual(filesOf(body('src/a.js', 'scripts/eval-x.mjs', 'test/a.test.js', 'skills/')), ['src/a.js', 'scripts/eval-x.mjs']);
  assert.deepEqual(filesOf('без розділу, src/a.js'), []);
  assert.deepEqual(filesOf(fs.readFileSync(path.join(REPO, '.github/ISSUE_TEMPLATE/zadacha.md'), 'utf8')), [], 'приклад у коментарі шаблону — не файл задачі');
  const it = (n, ...f) => ({ ...issue(n, ['можна-вночі']), body: body(...f) });
  const issues = [it(1, 'src/a.js', 'test/t.js'), it(2, 'src/a.js'), it(3, 'src/b.js', 'test/t.js'), it(4, 'src/c.js')];
  const r = pick({ issues, prs: [pr(70, 'інша', { files: [{ path: 'src/c.js' }] }), pr(71, 'стара', { state: 'MERGED', files: [{ path: 'src/b.js' }] })] });
  assert.deepEqual(r.tasks.map((t) => t.number), [1, 3]);
  assert.deepEqual(r.skipped, [{ number: 2, reason: 'src/a.js уже змінює задача 1' }, { number: 4, reason: 'src/c.js уже змінює PR 70' }]);
});

test('вибір: задачу, що змінює ворота чи правила, сама зміна не бере, хоч яку мітку їй поставили', () => {
  const issues = [{ ...issue(1, ['можна-вночі']), body: '## Файли\n`scripts/lib/gate-compare.mjs`, `test/gate.test.js`' }, { ...issue(2, ['можна-вночі']), body: '## Файли\n`src/a.js`' }];
  const r = pick({ issues });
  assert.deepEqual(r.tasks.map((t) => t.number), [2]);
  assert.match(r.skipped[0].reason, /лише разом із власником: scripts\/lib\/gate-compare\.mjs/);
  for (const file of ['test/guard.test.js', 'CLAUDE.md', 'package.json', '.claude/settings.json', '.claude', 'docs/FACTORY.md', 'test/eval-amendments.test.js']) {
    assert.match(pick({ issues: [{ ...issues[0], body: `## Файли\n\`src/a.js\`, \`${file}\`.` }] }).skipped[0]?.reason || 'взято', /лише разом/, file);
  }
  for (const file of ['test/server.test.js', 'README.md', 'docs/DEVELOPMENT.md']) assert.equal(pick({ issues: [{ ...issues[0], body: `## Файли\n\`src/a.js\`, \`${file}\`.` }] }).tasks.length, 1, file);
});

test('вибір з інтегратором: спільний файл — від гілки першої задачі; чужий PR чи дві різні задачі — чекаємо', () => {
  const it = (n, ...files) => ({ ...issue(n, ['можна-вночі']), body: `## Файли\n${files.map((f) => `\`${f}\``).join(', ')}` });
  const pr = (number, headRefName, file, x = {}) => ({ number, state: 'OPEN', headRefName, body: '', files: [{ path: file }], ...x });
  const go = (issues, prs = [], x = {}) => pick({ issues, prs, integrator: true, ...x });
  // Дві задачі однієї зміни: гілки першої ще немає, тож лише її номер.
  const two = go([it(96, 'src/a.js'), it(99, 'src/a.js', 'src/b.js'), it(101, 'src/c.js')]);
  assert.deepEqual(two.tasks.map((t) => [t.number, t.after]), [[96, undefined], [99, { number: 96, branch: null }], [101, undefined]]);
  assert.equal(two.integrate, true);
  // Перша вже має PR зміни — спираємося на його гілку; гілка з форка чи чужий PR — чекаємо.
  assert.deepEqual(go([it(99, 'src/a.js')], [pr(121, 'night/96-x', 'src/a.js')]).tasks[0].after, { number: 96, branch: 'night/96-x' });
  for (const p of [pr(121, 'moya-hilka', 'src/a.js'), pr(121, 'night/96-x', 'src/a.js', { isCrossRepository: true })]) assert.match(go([it(99, 'src/a.js')], [p]).skipped[0].reason, /уже змінює PR 121/);
  assert.match(go([it(99, 'src/a.js', 'src/b.js')], [pr(121, 'night/96-x', 'src/a.js'), pr(122, 'night/97-x', 'src/b.js')]).skipped[0].reason, /уже змінює/);
  // Той самий файл змінюють і чужий PR, і задача зміни — чекаємо, хоч який із них новіший.
  for (const prs of [[pr(121, 'moya-hilka', 'src/a.js'), pr(122, 'night/96-x', 'src/a.js')], [pr(121, 'night/96-x', 'src/a.js'), pr(122, 'moya-hilka', 'src/a.js')]]) {
    assert.match(go([it(99, 'src/a.js')], prs).skipped[0].reason, /уже змінює PR 12[12]/);
    assert.equal(go([it(99, 'src/a.js')], prs).tasks.length, 0);
  }
  // Перша чекає на людину — на неї не спираємося: у збірку не ввійшла б жодна.
  const waits = { ...it(96, 'src/a.js'), labels: [{ name: 'можна-вночі' }, { name: 'потрібна-людина' }] };
  assert.deepEqual(go([waits, it(99, 'src/a.js')], [pr(121, 'night/96-x', 'src/a.js')]).tasks, []);
  // PR збірки — ті самі задачі: файли в ньому нічого не займають.
  assert.deepEqual(go([it(99, 'src/a.js')], [pr(130, 'nightly/2026-12-17', 'src/a.js')]).tasks[0].after, undefined);
  // Без інтегратора все, як було.
  assert.deepEqual(pick({ issues: [it(96, 'src/a.js'), it(99, 'src/a.js')] }).tasks.map((t) => t.number), [96]);
  // Готових задач досить — нових не беремо, доки власник не вирішить; названу прямо — беремо.
  const waiting = Array.from({ length: NIGHT.maxWaiting }, (_, n) => pr(200 + n, `night/${50 + n}-x`, `src/w${n}.js`));
  const full = go([it(99, 'src/a.js')], waiting);
  assert.deepEqual([full.tasks, /6 PR зміни чекають/.test(full.stopped)], [[], true]);
  assert.equal(go([it(99, 'src/a.js')], waiting, { only: 99 }).tasks.length, 1);
  assert.equal(pick({ issues: [it(99, 'src/a.js')], prs: waiting }).tasks.length, 1);
});

test('звіт: збірка — з адресою PR; що не ввійшло й чого не перевірено, названо', () => {
  const r = (build) => ({ start: T.start, end: T.end, tasks: [done()], build });
  const build = { branch: 'nightly/2026-12-17', tasks: [{ task: 96, pr: 121 }, { task: 101, pr: 123 }], skip: [{ task: 99, pr: 122, reason: 'разом із №96 стало гірше' }], stopped: null, pr: 'https://github.com/o/r/pull/140' };
  assert.deepEqual(reportProblems(r(build)), []);
  assert.match(reportProblems(r({ ...build, pr: null })).join(), /немає адреси її PR/);
  // Опублікувати не вдалося — звіт усе одно має бути, і чесний.
  const unpublished = r({ ...build, pr: null, note: 'GitHub не відповів' });
  assert.deepEqual(reportProblems(unpublished), []);
  assert.match(reportText(unpublished, '2026-12-17'), /складено \(задачі 96, 101\), але не опубліковано: GitHub не відповів\. Зливати нічого/);
  assert.doesNotMatch(reportText(unpublished, '2026-12-17'), /Злий/);
  // Нової немає, а стару закрити не вдалося — теж видно.
  assert.match(reportText(r({ branch: null, tasks: [], skip: [], stopped: null, closed: [130], pr: null, note: 'PR 130 не закрито: GitHub не відповів' }), '2026-12-17'), /Збірки немає\. Стара збірка, PR 130, більше не чинна\. PR 130 не закрито/);
  assert.match(reportProblems(r({ pr: build.pr })).join(), /збірки немає/);
  assert.match(reportText(r(build), '2026-12-17'), /Збірка https:\S+140: задачі 96, 101 перевірено разом — «Злий збірку»\. Не ввійшли: №99 — разом із №96 стало гірше\./);
  assert.doesNotMatch(reportText(r({ branch: null, tasks: [], skip: [], stopped: null, pr: null }), '2026-12-17'), /бірк/); // готова одна задача — складати нічого
  assert.match(reportText(r({ ...build, branch: null, pr: null, stopped: 'кеш змінився' }), '2026-12-17'), /Збірки немає\.[^]*Решту не перевірено: кеш змінився/);
});

test('початок зміни в окремій копії: позначка, стара збірка прибрана, подія для сторінки', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-pick-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  const wt = path.join(dir, 'wt');
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=', ...a], { cwd: fs.existsSync(main) ? main : dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main', main);
  g('commit', '-q', '--allow-empty', '-m', 'a');
  g('worktree', 'add', '-q', '--detach', wt);
  fs.mkdirSync(path.join(wt, 'private/night'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'private/night/zbirka.json'), '{"branch":"nightly/2026-12-16"}');
  const gh = (group) => (group === 'repo' ? { owner: { login: 'owner' } } : group === 'issue' ? [issue(4, ['можна-вночі'])] : []);
  const start = (cwd, cfg = {}) => { const out = []; const events = []; assert.equal(startShift(undefined, { cwd, cfg, gh, journal: (e) => events.push(e), log: (s) => out.push(s) }), 0); return { picked: JSON.parse(out.join('')), events }; };
  const one = start(wt);
  assert.deepEqual([one.picked.tasks.map((x) => x.number), one.picked.integrate], [[4], false]);
  assert.equal(start(wt, { integrator: true }).picked.integrate, true);
  assert.equal(fs.existsSync(path.join(wt, 'private/night/zbirka.json')), false);
  assert.equal(fs.readFileSync(path.join(wt, 'private/night/active'), 'utf8').trim().length, 24);
  assert.deepEqual(one.events.map((e) => [e.kind, e.tasks.map((x) => x.number)]), [['shift-start', [4]]]);
  // В основній теці працює людина: позначки не ставимо.
  assert.deepEqual(start(main).events, []);
  assert.equal(fs.existsSync(path.join(main, 'private')), false);
});

test('вибір однієї названої задачі: за тими самими правилами', () => {
  const issues = [issue(3, ['можна-вночі', 'пріоритет-1']), issue(4, ['можна-вночі']), issue(5, ['зі-мною']), issue(6, ['можна-вночі'], 'stranger')];
  assert.deepEqual(pick({ issues, only: 4 }).tasks.map((t) => t.number), [4]);
  for (const only of [5, 6, 99]) {
    const r = pick({ issues, only });
    assert.deepEqual(r.tasks, [], String(only));
    assert.equal(r.skipped[0].number, only);
  }
});

test('розгін: у конфігурації кількість задач можна лише зменшити', () => {
  assert.equal(taskLimit({}), NIGHT.maxTasks);
  assert.equal(taskLimit({ nightMaxTasks: 1 }), 1);
  for (const n of [0, NIGHT.maxTasks + 1, '1', 1.5]) assert.throws(() => taskLimit({ nightMaxTasks: n }), /nightMaxTasks/, String(n));
  const issues = [1, 2, 3, 4].map((n) => issue(n, ['можна-вночі']));
  assert.deepEqual(pick({ issues, night: { ...NIGHT, maxTasks: 1 } }).tasks.map((t) => t.number), [1]);
});

test('пропущена ніч: запуск за розкладом удень задач не бере', () => {
  const at = (h, m = 5) => missedNight(new Date(2026, 11, 17, h, m));
  assert.equal(at(1, 30), null);
  assert.equal(at(5, 59), null);
  assert.match(at(6), /ніч пропущено: .* о 6:05/);
  assert.match(at(14), /ніч пропущено/);
});

const T = { start: '2026-12-17T01:30:00+02:00', end: '2026-12-17T02:15:00+02:00' };
const done = (x = {}) => ({ number: 4, title: 'Довідка', branch: 'night/4-a', result: 'pr', gate: 0, rounds: 1, blocks: 0, findings: [{ kind: 'тест', level: 'блокує', text: 'проходить і на старому коді' }], pr: 'https://github.com/o/r/pull/9', ...T, ...x });

test('звіт: «pr» неможливий без пройдених воріт, без рецензента чи без адреси PR', () => {
  assert.deepEqual(reportProblems({ ...T, tasks: [done()] }), []);
  for (const gate of [1, 2, null]) assert.match(reportProblems({ ...T, tasks: [done({ gate })] }).join(), /ворота не пройдено/);
  for (const blocks of [1, null]) assert.match(reportProblems({ ...T, tasks: [done({ blocks })] }).join(), /Блокує/);
  assert.match(reportProblems({ ...T, tasks: [done({ pr: '' })] }).join(), /адреси PR/);
  assert.match(reportProblems({ ...T, tasks: [done({ result: 'потрібна-людина', gate: 1 })] }).join(), /чому не завершено/);
  assert.match(reportProblems({ ...T, tasks: [done({ result: 'готово' })] }).join(), /result має бути/);
  assert.match(reportProblems({ ...T, tasks: [done({ gate: undefined })] }).join(), /gate має бути/);
});

test('звіт: зауваження рецензента, і виправлені теж, мають бути записані — інакше ретроспективі ні з чого вчитися', () => {
  const said = (x) => reportProblems({ ...T, tasks: [done(x)] }).join('; ');
  assert.match(said({ findings: undefined }), /немає findings/);
  assert.equal(said({ findings: [], rounds: 0 }), '');
  assert.match(said({ findings: [] }), /що виправляли — не сказано/);
  assert.match(said({ findings: [{ kind: 'якість', level: 'блокує', text: 'x' }] }), /kind має бути/);
  assert.match(said({ findings: [{ kind: 'toString', level: 'блокує', text: 'x' }] }), /kind має бути/);
  assert.match(said({ findings: [{ kind: 'тест', level: 'високий', text: 'x' }] }), /level має бути/);
  assert.match(said({ findings: [{ kind: 'тест', level: 'бажано', text: '' }] }), /немає text/);
  // Рецензента не було — і зауважень немає.
  assert.equal(said({ result: 'питання', gate: null, blocks: null, rounds: 0, findings: undefined, note: 'Яку форму?' }), '');
});

test('звіт: до 15 рядків, зрозуміло, що сталося; невиміряний ліміт так і названо', () => {
  const text = reportText({
    ...T, skipped: [{ number: 5, reason: 'уже є відкритий PR 30' }], stopped: 'ліміт підписки',
    tasks: [done(), done({ number: 6, result: 'потрібна-людина', gate: 1, note: 'два\nрядки' }), done({ number: 7, result: 'питання', gate: null, rounds: 0, blocks: null, note: 'Яку форму обрати?' })],
    usage: { fiveHour: { before: 6, after: 31 } },
  }, '2026-12-17');
  assert.ok(text.trim().split('\n').length <= 15, text);
  assert.match(text, /^# Нічна зміна 17\.12\.2026/);
  assert.match(text, /Готових PR: 1\. Потрібна людина: 1\. Питань: 1\. Не завершено: 0\. Тривало 45 хв\./);
  assert.match(text, /Задача 6 «Довідка»: потрібна людина \(ворота не пройдено, кіл виправлень: 1, 45 хв\)\. два рядки/);
  assert.match(text, /Ліміт підписки: 5 годин 6 % → 31 %, тиждень не виміряно\./);
  assert.match(reportText({ ...T, tasks: [] }, '2026-12-17'), /Задач, які можна взяти, не було/);
  assert.doesNotMatch(reportText({ ...T, tasks: [], stopped: 'немає входу в GitHub' }, '2026-12-17'), /не було/);
});

test('report: пише обидва файли в nightDir і не затирає попереднього звіту того самого дня; суперечливі дані — код 1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-night-'));
  const cfg = path.join(dir, 'cfg.json');
  const nightDir = path.join(dir, 'reports');
  const base = { cases: path.join(dir, 'c.json'), mainDir: path.join(dir, 'm'), reportsDir: path.join(dir, 'r'), minAmendments: 1, minReferences: 1 };
  fs.writeFileSync(cfg, JSON.stringify({ ...base, nightDir }));
  const data = path.join(dir, 'night.json');
  // У своєму репозиторії: report прибирає позначку нічної зміни, а ці тести вночі йдуть у справжній робочій копії зміни.
  const wt = path.join(dir, 'wt');
  const active = path.join(wt, 'private', 'night', 'active');
  fs.mkdirSync(path.dirname(active), { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=', ...a], { cwd: wt, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'a');
  git('branch', 'night/4-a');
  fs.writeFileSync(active, '2026-12-17T01:30:00.000Z\n');
  const report = () => spawnSync(process.execPath, [path.join(REPO, 'scripts/night.mjs'), 'report', data], { cwd: wt, encoding: 'utf8', env: { ...process.env, RADA_GATE_CONFIG: cfg } });
  fs.writeFileSync(data, JSON.stringify({ ...T, tasks: [done({ gate: 2 })] }));
  const bad = report();
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /Звіт не записано/);
  assert.ok(fs.existsSync(active), 'зміна ще триває');

  // «pr» і «ворота 0» написано, але запису воріт для цього коміту немає — не віримо.
  fs.writeFileSync(data, JSON.stringify({ ...T, tasks: [done()] }));
  assert.match(report().stdout, /Звіт не записано[\s\S]*немає пройденого запуску/);
  fs.mkdirSync(base.reportsDir, { recursive: true });
  fs.writeFileSync(path.join(base.reportsDir, 'results.jsonl'), `${JSON.stringify({ head: git('rev-parse', 'night/4-a'), dirty: false, baseRef: null, code: 0 })}\n`);
  assert.equal(report().status, 0);
  assert.ok(!fs.existsSync(active), 'зміну завершено');
  assert.equal(report().status, 0);
  // Сторінці «Заводик» — кінець саме цієї зміни, один раз: у другому звіті позначки вже немає.
  const events = fs.readFileSync(path.join(dir, 'zavodyk', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => [e.kind, e.id, e.tasks[0].result]), [['shift-end', '2026-12-17T01:30:00.000Z', 'pr']]);
  const files = fs.readdirSync(nightDir).sort();
  assert.equal(files.length, 4, files.join());
  assert.equal(JSON.parse(fs.readFileSync(path.join(nightDir, files.find((f) => f.endsWith('.json'))), 'utf8')).tasks[0].gate, 0);

  // Немає nightDir — код 2, але сам звіт показано.
  fs.writeFileSync(cfg, JSON.stringify(base));
  fs.writeFileSync(data, JSON.stringify({ ...T, tasks: [done()] }));
  const lost = report();
  assert.equal(lost.status, 2);
  assert.match(lost.stdout, /Нічна зміна[\s\S]*nightDir/);
  fs.rmSync(cfg);
  const none = report();
  assert.equal(none.status, 2);
  assert.match(none.stdout, /Нічна зміна[\s\S]*не записано й не звірено/);
});
