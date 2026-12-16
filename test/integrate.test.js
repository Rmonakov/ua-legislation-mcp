// Інтегратор: готові задачі разом. Справжній git у тимчасовому репозиторії; ворота й GitHub — підставні, без мережі.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, choose, describe, integrate, outdated, target } from '../scripts/integrate.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const blob = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');

/**
 * Репозиторій, у якому main має origin/main, а кожна задача — гілку night/…. files: { шлях: зміст }.
 * Коміти робить fast-import — один запуск git замість п'яти: у Windows кожен запуск коштує помітного часу.
 */
function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (args, { env, input } = {}) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', input: input ?? '', env: { ...process.env, ...env } }).trim();
  const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const commit = (branch, files, from = branch) => git(['fast-import', '--quiet', '--force'], {
    input: `commit refs/heads/${branch}\nmark :1\ncommitter t <t@example.invalid> 1765000000 +0200\n${data(`зміна ${branch}`)}${from ? `from refs/heads/${from}^0\n` : ''}${Object.entries(files).map(([p, text]) => `M 100644 inline ${p}\n${data(text)}`).join('')}\nget-mark :1\n`,
  });
  git(['init', '-q', '-b', 'main']);
  const main = (sha) => git(['update-ref', 'refs/remotes/origin/main', sha]);
  main(commit('main', { 'a.txt': '1\n2\n3\n4\n5\n', 'b.txt': 'b\n' }, null));
  let pr = 120;
  const task = (number, files, from = 'main') => ({ task: number, pr: (pr += 1), title: `Задача ${number}`, sha: commit(`night/${number}-x`, files, from) });
  const files = (sha) => Object.fromEntries(git(['ls-tree', '-r', '--format=%(path) %(objectname)', sha]).split('\n').map((x) => x.split(' ')));
  return { dir, git, commit, main, task, files };
}
const pass = () => ({ code: 0, reasons: [] });

test('збірка: задачі складено разом; перша на тому самому main повторних воріт не потребує', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c99\n' }), r.task(101, { 'd.txt': 'd101\n' })];
  const asked = [];
  const out = await assemble({ take, git: r.git, check: async (sha, tasks) => { asked.push(tasks); return pass(); } });
  assert.deepEqual(asked, [[96, 99], [96, 99, 101]]);
  assert.deepEqual(out.tasks.map((x) => x.task), [96, 99, 101]);
  assert.deepEqual(r.files(out.sha), { 'a.txt': blob('1\n2\n3\n4\n5\n'), 'b.txt': blob('b96\n'), 'c.txt': blob('c99\n'), 'd.txt': blob('d101\n') });
  // Злиття збірки в main зараховує кожну задачу: GitHub закриє окремі PR сам.
  const inside = r.git(['rev-list', out.sha]).split('\n');
  for (const x of take) assert.ok(inside.includes(x.sha));
  // Ті самі складники — той самий коміт: перевірене вдруге не проганяється, а нова задача лягає зверху.
  assert.equal((await assemble({ take, git: r.git, check: pass })).sha, out.sha);
  const more = await assemble({ take: [...take, r.task(105, { 'e.txt': 'e\n' })], git: r.git, check: pass });
  r.git(['merge-base', '--is-ancestor', out.sha, more.sha]);
});

test('збірка: main пішов уперед — і першу задачу перевіряємо знову', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c\n' })];
  r.main(r.commit('main', { 'z.txt': 'z\n' }));
  const asked = [];
  await assemble({ take, git: r.git, check: async (sha, tasks) => { asked.push(tasks.length); return pass(); } });
  assert.deepEqual(asked, [1, 2]);
});

test('збірка: разом стало гірше — вийнято лише винну, решта йде далі; половини задачі не лишається', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c99\n' }), r.task(101, { 'd.txt': 'd\n' })];
  const out = await assemble({ take, git: r.git, check: async (sha, tasks) => (tasks.includes(99) ? { code: 1, reasons: ['нових «НЕМАЄ» 2'] } : pass()) });
  assert.deepEqual(out.tasks.map((x) => x.task), [96, 101]);
  assert.match(out.skip[0].reason, /разом із №96 стало гірше: нових «НЕМАЄ» 2/);
  assert.ok(!('c.txt' in r.files(out.sha)));
});

test('збірка: ті самі рядки — друга не ввійшла, перша лишилася', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'a.txt': '1\n2\nx\n4\n5\n' }), r.task(99, { 'a.txt': '1\n2\ny\n4\n5\n' }), r.task(101, { 'd.txt': 'd\n' })];
  const out = await assemble({ take, git: r.git, check: pass });
  assert.deepEqual(out.tasks.map((x) => x.task), [96, 101]);
  assert.match(out.skip[0].reason, /не складається з №96/);
  assert.equal(r.files(out.sha)['a.txt'], blob('1\n2\nx\n4\n5\n'));
});

test('збірка: ворота не змогли перевірити — неперевіреного у збірці немає', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c\n' }), r.task(101, { 'd.txt': 'd\n' })];
  const out = await assemble({ take, git: r.git, check: async (sha, tasks) => (tasks.includes(99) ? { code: 2, reasons: ['кеш змінився'] } : pass()) });
  assert.deepEqual([out.tasks.map((x) => x.task), out.stopped], [[96], 'кеш змінився']);
  assert.deepEqual(out.skip.map((x) => [x.task, /не перевірено/.test(x.reason)]), [[99, true], [101, true]]);
  const none = await assemble({ take: [take[1]], git: r.git, check: async () => ({ code: null, reasons: [] }) });
  assert.equal(none.sha !== null, true, 'одна на тому самому main уже пройшла ворота сама');
});

test('збірка: задача, що спирається на вийняту, не повертає її потай — і не постраждає через чужу', async (t) => {
  const r = makeRepo(t);
  const a = r.task(96, { 'b.txt': 'b96\n' });
  const b = r.task(99, { 'b.txt': 'b96\nb99\n' }, 'night/96-x');
  const both = await assemble({ take: [a, b], git: r.git, check: pass });
  assert.deepEqual(both.tasks.map((x) => x.task), [96, 99]);
  const without = await assemble({ take: [b], skip: [{ ...a, reason: 'мітка' }], git: r.git, check: pass });
  assert.deepEqual([without.sha, without.skip.at(-1).reason], [null, 'спирається на №96, якої у збірці немає']);
  // Номер PR не важить, якщо вся відкладена задача — всередині цієї.
  assert.equal((await assemble({ take: [{ ...b, pr: 1 }], skip: [{ ...a, reason: 'мітка' }], git: r.git, check: pass })).sha, null);
  // PR 96 власник закрив без злиття — через 99 вона теж не повернеться.
  const closed = await assemble({ take: [b], rejected: [a], git: r.git, check: pass });
  assert.deepEqual([closed.sha, closed.skip.map((x) => x.task)], [null, [99]]);
  // Гілку 96 після того змінили: спільний старий коміт — теж залежність.
  const newer = { ...a, sha: r.commit('night/96-x', { 'q.txt': 'q\n' }) };
  assert.equal((await assemble({ take: [b], skip: [{ ...newer, reason: 'x' }], git: r.git, check: pass })).sha, null);
  // А 96 без 99 — можна: вона ні на що не спирається.
  assert.deepEqual((await assemble({ take: [a], skip: [{ ...b, reason: 'мітка' }], git: r.git, check: pass })).tasks.map((x) => x.task), [96]);
  // 99 і 101 обидві стоять на 96. 99 вийнято, але 101 на неї не спирається: 96 у збірці є.
  const c = r.task(101, { 'd.txt': 'd\n' }, 'night/99-x~1');
  const third = await assemble({ take: [a, c], skip: [{ ...b, reason: 'мітка' }], git: r.git, check: pass });
  assert.deepEqual(third.tasks.map((x) => x.task), [96, 101]);
});

test('вибір: лише PR власника з гілок зміни, з пройденими воротами, без питань і без захищеного', () => {
  const pr = (number, headRefName, x = {}) => ({ number, title: 't', headRefName, headRefOid: `sha${number}`, isCrossRepository: false, author: { login: 'owner' }, files: [{ path: 'src/a.js' }], ...x });
  const open = (number, ...labels) => ({ number, labels: labels.map((name) => ({ name })) });
  const { take, skip } = choose({
    owner: 'owner', passed: (sha) => sha !== 'sha5', issues: [open(101), open(102), open(103, 'потрібна-людина'), open(105), open(106), open(107), open(109, 'можна-вночі')],
    prs: [pr(9, 'night/109-a'), pr(1, 'night/101-a'), pr(2, 'night/102-a', { isCrossRepository: true }), pr(3, 'night/103-a'), pr(4, 'night/104-a'), pr(5, 'night/105-a'), pr(6, 'moya-hilka'), pr(7, 'night/107-a', { author: { login: 'other' } }), pr(8, 'nightly/2026-12-17'),
      pr(10, 'night/106-a', { files: [{ path: 'src/a.js' }, { path: 'CHANGELOG.md' }] })],
  });
  assert.deepEqual(take.map((x) => x.task), [101, 109]);
  assert.deepEqual(skip.map((x) => [x.task, x.reason]), [[103, 'мітка «потрібна-людина»'], [104, 'задачу вже закрито'], [105, 'останній коміт не пройшов воріт'], [106, 'змінює те, що лише разом із власником (CHANGELOG.md): зливати окремо']]);
});

test('куди класти: продовження — у той самий PR, інше — у нову гілку, а стару закрити', () => {
  const b = (number, headRefName) => ({ number, headRefName, headRefOid: `h${number}` });
  const go = (builds, yes) => target({ builds, sha: 'new', date: '2026-12-18', inside: () => yes });
  assert.deepEqual(go([], false), { branch: 'nightly/2026-12-18', pr: null, close: [] });
  assert.deepEqual(go([b(130, 'nightly/2026-12-17')], true), { branch: 'nightly/2026-12-17', pr: 130, close: [] });
  // Гілка закритої збірки ще лежить на GitHub — її не перезаписуємо.
  assert.equal(target({ builds: [], sha: 'new', date: '2026-12-18', inside: () => false, taken: ['nightly/2026-12-18', 'nightly/2026-12-18-2'] }).branch, 'nightly/2026-12-18-3');
  const other = go([b(130, 'nightly/2026-12-17'), b(131, 'nightly/2026-12-18')], false);
  assert.deepEqual([other.branch, other.pr, other.close.map((x) => x.number)], ['nightly/2026-12-18-2', null, [130, 131]]);
});

test('опис збірки: що ввійшло, що ні й чому, як прийняти; задачі закриються після злиття', () => {
  const { title, body } = describe({ date: '2026-12-17', tasks: [{ task: 96, pr: 121, title: 'Перша' }, { task: 101, pr: 123, title: 'Друга' }], skip: [{ task: 99, pr: 122, reason: 'не складається з №96' }] });
  assert.equal(title, 'Збірка 17.12: задачі 96, 101');
  assert.match(body, /Не ввійшли[\s\S]*№99 — PR #122: не складається з №96/);
  assert.deepEqual([...body.matchAll(/^Closes #(\d+)$/gm)].map((m) => m[1]), ['96', '101']);
});

test('усе разом: від GitHub до команд; відхилене зникає і зі старої збірки; на GitHub нічого не надіслано', async (t) => {
  const r = makeRepo(t);
  const { git } = r;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-int-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // Підставні ворота: «гірше», якщо разом є файли c і d; пройдене записують, як справжні.
  const reportsDir = path.join(tmp, 'reports');
  fs.mkdirSync(reportsDir);
  const runs = path.join(reportsDir, 'results.jsonl');
  const gate = `import fs from 'node:fs';\nimport { execFileSync } from 'node:child_process';\nconst head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();\nconst code = fs.existsSync('c.txt') && fs.existsSync('d.txt') ? 1 : 0;\nif (code) console.log('Гірше: нових «НЕМАЄ»: 2 (межа 0)');\nfs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ head, dirty: false, baseRef: null, code }) + '\\n');\nconsole.log('Підсумок: код ' + code);\nprocess.exitCode = code;\n`;
  r.commit('main', { 'scripts/gate.mjs': gate, '.gitignore': 'private/\n' });
  const hub = path.join(tmp, 'hub.git');
  execFileSync('git', ['init', '-q', '--bare', hub]);
  git(['remote', 'add', 'origin', hub]);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c\n' }), r.task(101, { 'd.txt': 'd\n' })];
  // PR 107 власник закрив без злиття, а 108 спирається на нього: гілки 107 на GitHub уже немає, лишився тільки його номер.
  const closed = r.task(107, { 'g.txt': 'g\n' });
  const onClosed = r.task(108, { 'h.txt': 'h\n' }, 'night/107-x');
  git(['push', '-q', 'origin', 'main', ...[...take, onClosed].map((x) => `night/${x.task}-x`), `night/107-x:refs/pull/${closed.pr}/head`]);
  git(['branch', '-q', '-D', 'night/107-x', 'night/108-x']);
  const wt = path.join(tmp, 'wt');
  git(['worktree', 'add', '-q', '--detach', wt, 'main']);
  // Після обриву лишилася чужа робоча копія на пробній гілці — нова збірка від того не залежить.
  git(['worktree', 'add', '-q', '-b', 'nightly-proba-1-old', path.join(tmp, 'old'), 'main']);
  for (const x of [...take, onClosed]) fs.appendFileSync(runs, `${JSON.stringify({ head: x.sha, dirty: false, baseRef: null, code: 0 })}\n`);
  const row = (x) => ({ number: x.pr, title: x.title, headRefName: `night/${x.task}-x`, headRefOid: x.sha, isCrossRepository: false, author: { login: 'owner' }, files: [] });
  let prs = [...take, onClosed].map(row);
  let shut = []; // збірки, які сесія вже закрила
  const labels = {};
  const events = [];
  const hubDown = { on: false };
  const gh = (group, action, ...a) => {
    if (hubDown.on) throw new Error('GitHub не відповів');
    return group === 'repo' ? { owner: { login: 'owner' } }
      : group === 'issue' ? [96, 99, 101, 108].map((number) => ({ number, labels: (labels[number] || []).map((name) => ({ name })) }))
        : a.includes('closed') ? [{ ...row(closed), mergedAt: null }, ...shut] : prs;
  };
  const count = () => fs.readFileSync(runs, 'utf8').trim().split('\n').length;
  const call = async (...argv) => {
    const out = [];
    const before = count();
    const code = await integrate(argv, { fetch: !events.length, cwd: wt, cfg: { integrator: true, reportsDir }, log: (s) => out.push(String(s)), gh, journal: (e) => events.push(e) });
    return { code, text: out.join('\n'), gates: count() - before };
  };
  const saved = () => JSON.parse(fs.readFileSync(path.join(wt, 'private/night/zbirka.json'), 'utf8'));
  const one = { ...await call(), saved: saved() };
  assert.equal(one.code, 0, one.text);
  assert.deepEqual([one.saved.tasks.map((x) => x.task), one.saved.skip.map((x) => x.task), one.gates], [[96, 99], [101, 108], 2]);
  assert.match(one.saved.skip[0].reason, /разом із №96, №99 стало гірше: нових «НЕМАЄ»: 2/);
  assert.match(one.saved.skip[1].reason, /спирається на №107/);
  assert.match(one.text, new RegExp(`git push -u origin ${one.saved.branch}\\ngh pr create --draft --base main --head ${one.saved.branch} --title "Збірка `));
  assert.ok(!fs.existsSync(path.join(hub, 'refs/heads/nightly')), 'публікує сесія, а не скрипт');
  assert.deepEqual([events.at(0).state, events.at(-1).state], ['working', 'ready']);
  // Робоча копія там, де була; пробних гілок, крім зайнятої, немає.
  const inWt = (...a) => execFileSync('git', a, { cwd: wt, encoding: 'utf8' }).trim();
  assert.deepEqual([inWt('status', '--porcelain'), inWt('rev-parse', 'HEAD')], ['', git(['rev-parse', 'main'])]);
  assert.equal(git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/nightly-proba-*']), 'nightly-proba-1-old');

  // Збірку опубліковано — її можна зливати.
  const build = { number: 140, title: one.saved.title, headRefName: one.saved.branch, headRefOid: git(['rev-parse', one.saved.branch]), isCrossRepository: false, author: { login: 'owner' }, files: [] };
  prs = [...take.map(row), build];
  assert.equal((await call('--check')).code, 0);

  // «Злий збірку без №99»: мітка на задачі діє і цього разу, і надалі. Стару збірку зливати не можна, її закриваємо першою; 101 тепер складається.
  labels[99] = ['потрібна-людина'];
  const three = await call();
  assert.deepEqual([saved().tasks.map((x) => x.task), saved().branch !== one.saved.branch, saved().added], [[96, 101], true, [101]]);
  assert.match(three.text, /Нового проти попередньої збірки: №101\. Власник цього ще не бачив/);
  assert.doesNotMatch(one.text, /Нового проти/);
  assert.match(three.text, new RegExp(`по одній команді:\\ngh pr close ${one.saved.branch}\\ngit push`));

  // Стару закрито, а нову опублікувати не вдалося: другий запуск так само скаже, що нового.
  prs = take.map(row);
  shut = [{ ...build, mergedAt: null }];
  assert.match((await call()).text, /Нового проти попередньої збірки: №101/);
  prs = [...take.map(row), build];
  shut = [];

  // Лишилася одна готова: нової збірки немає, а стару все одно треба закрити.
  labels[101] = ['потрібна-людина'];
  const no = await call('--check');
  assert.deepEqual([no.code, /відхилено, відкладено/.test(no.text)], [1, true]);
  const four = await call();
  assert.deepEqual([four.code, saved().branch, saved().closed], [0, null, [140]]);
  assert.match(four.text, new RegExp(`gh pr close ${one.saved.branch}$`));

  // Недороблене лишилося в робочій копії — теж видно у звіті, а не мовчки.
  fs.writeFileSync(path.join(wt, 'lyshok.txt'), 'x');
  await assert.rejects(call(), /незакомічені/);
  assert.match(saved().stopped, /незакомічені/);
  fs.rmSync(path.join(wt, 'lyshok.txt'));

  // GitHub не відповів: звіт зміни дізнається про це, а сторінка не показуватиме, що збірка йде.
  hubDown.on = true;
  await assert.rejects(call(), /не відповів/);
  assert.deepEqual([saved().branch, saved().stopped, events.at(-1).state], [null, 'GitHub не відповів', 'failed']);
});

test('застаріла збірка: змінилася хоч одна задача — зливати не можна; main пішов уперед — теж', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c\n' })];
  const { sha } = await assemble({ take, git: r.git, check: pass });
  const build = { headRefOid: sha };
  assert.equal(outdated({ build, take, git: r.git }), null);
  assert.match(outdated({ build, take: [take[0]], git: r.git }), /відхилено/);
  assert.match(outdated({ build, take: [take[0], { ...take[1], sha: r.commit('night/99-x', { 'c.txt': 'c2\n' }) }], git: r.git }), /змінено після перевірки/);
});

test('вимкнений інтегратор нічого не робить', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = path.join(dir, 'cfg.json');
  const conf = { cases: path.join(dir, 'c'), mainDir: path.join(dir, 'm'), reportsDir: path.join(dir, 'r'), minAmendments: 1, minReferences: 1 };
  const run = (x) => {
    fs.writeFileSync(cfg, JSON.stringify({ ...conf, ...x }));
    return spawnSync(process.execPath, [path.join(REPO, 'scripts/integrate.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000, env: { ...process.env, RADA_GATE_CONFIG: cfg } });
  };
  for (const x of [{}, { integrator: false }, { integrator: 'true' }]) {
    const r = run(x);
    assert.deepEqual([r.status, r.stdout.trim()], [0, 'Інтегратора вимкнено: вмикає його власник.'], JSON.stringify(x));
  }
  assert.deepEqual(fs.readdirSync(dir), ['cfg.json']);
});
