// Інтегратор: готові задачі разом. Справжній git у тимчасовому репозиторії; ворота й GitHub — підставні, без мережі.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, choose, describe, target } from '../scripts/integrate.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Репозиторій, у якому main має origin/main, а кожна задача — гілку night/…. files: { шлях: зміст }. */
function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (args, { env } = {}) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim();
  const commit = (files, message) => {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    git(['add', '-A']);
    git(['commit', '-q', '-m', message]);
    return git(['rev-parse', 'HEAD']);
  };
  git(['init', '-q', '-b', 'main']);
  commit({ 'a.txt': '1\n2\n3\n4\n5\n', 'b.txt': 'b\n' }, 'main');
  const main = () => git(['update-ref', 'refs/remotes/origin/main', 'main']);
  main();
  let pr = 120;
  const task = (number, files, from = 'main') => {
    git(['switch', '-q', '-c', `night/${number}-x`, from]);
    const sha = commit(files, `задача ${number}`);
    git(['switch', '-q', 'main']);
    return { task: number, pr: (pr += 1), title: `Задача ${number}`, sha };
  };
  const files = (sha) => Object.fromEntries(git(['ls-tree', '-r', '--name-only', sha]).split('\n').map((f) => [f, git(['show', `${sha}:${f}`])]));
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
  assert.deepEqual(r.files(out.sha), { 'a.txt': '1\n2\n3\n4\n5', 'b.txt': 'b96', 'c.txt': 'c99', 'd.txt': 'd101' });
  // Злиття збірки в main зараховує кожну задачу: GitHub закриє окремі PR сам.
  for (const x of take) r.git(['merge-base', '--is-ancestor', x.sha, out.sha]);
  // Ті самі складники — той самий коміт: перевірене вдруге не проганяється, а нова задача лягає зверху.
  assert.equal((await assemble({ take, git: r.git, check: pass })).sha, out.sha);
  const more = await assemble({ take: [...take, r.task(105, { 'e.txt': 'e\n' })], git: r.git, check: pass });
  r.git(['merge-base', '--is-ancestor', out.sha, more.sha]);
});

test('збірка: main пішов уперед — і першу задачу перевіряємо знову', async (t) => {
  const r = makeRepo(t);
  const take = [r.task(96, { 'b.txt': 'b96\n' }), r.task(99, { 'c.txt': 'c\n' })];
  r.commit({ 'z.txt': 'z\n' }, 'нове в main');
  r.main();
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
  assert.equal(r.files(out.sha)['a.txt'], '1\n2\nx\n4\n5');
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

test('збірка: задача, що спирається на вийняту, не повертає її потай', async (t) => {
  const r = makeRepo(t);
  const a = r.task(96, { 'b.txt': 'b96\n' });
  const b = r.task(99, { 'b.txt': 'b96\nb99\n' }, 'night/96-x');
  const both = await assemble({ take: [a, b], git: r.git, check: pass });
  assert.deepEqual(both.tasks.map((x) => x.task), [96, 99]);
  for (const reason of ['без неї просив власник', 'останній коміт не пройшов воріт']) {
    const out = await assemble({ take: [b], skip: [{ ...a, reason }], git: r.git, check: pass });
    assert.deepEqual([out.sha, out.skip.at(-1).reason], [null, 'спирається на №96, якої у збірці немає']);
  }
  // Гілку 96 після того змінили: спільний старий коміт — теж залежність.
  r.git(['switch', '-q', 'night/96-x']);
  const newer = { ...a, sha: r.commit({ 'q.txt': 'q\n' }, 'ще') };
  r.git(['switch', '-q', 'main']);
  assert.equal((await assemble({ take: [b], skip: [{ ...newer, reason: 'x' }], git: r.git, check: pass })).sha, null);
  // А 96 без 99 — можна: вона ні на що не спирається.
  assert.deepEqual((await assemble({ take: [a], skip: [{ ...b, reason: 'без неї просив власник' }], git: r.git, check: pass })).tasks.map((x) => x.task), [96]);
});

test('вибір: лише PR власника з гілок зміни, з пройденими воротами, без питань', () => {
  const pr = (number, headRefName, x = {}) => ({ number, title: 't', headRefName, headRefOid: `sha${number}`, isCrossRepository: false, author: { login: 'owner' }, ...x });
  const { take, skip } = choose({
    owner: 'owner', stuck: [103], without: [104], passed: (sha) => sha !== 'sha5',
    prs: [pr(9, 'night/109-a'), pr(1, 'night/101-a'), pr(2, 'night/102-a', { isCrossRepository: true }), pr(3, 'night/103-a'), pr(4, 'night/104-a'), pr(5, 'night/105-a'), pr(6, 'moya-hilka'), pr(7, 'night/107-a', { author: { login: 'other' } }), pr(8, 'nightly/2026-12-17')],
  });
  assert.deepEqual(take.map((x) => x.task), [101, 109]);
  assert.deepEqual(skip.map((x) => [x.task, x.reason]), [[103, 'мітка «потрібна-людина»'], [104, 'без неї просив власник'], [105, 'останній коміт не пройшов воріт']]);
});

test('куди класти: продовження — у той самий PR, інше — у нову гілку, а стару закрити', () => {
  const b = (number, headRefName) => ({ number, headRefName, headRefOid: `h${number}` });
  const go = (builds, yes) => target({ builds, sha: 'new', date: '2026-12-18', inside: () => yes });
  assert.deepEqual(go([], false), { branch: 'nightly/2026-12-18', pr: null, close: [] });
  assert.deepEqual(go([b(130, 'nightly/2026-12-17')], true), { branch: 'nightly/2026-12-17', pr: 130, close: [] });
  const other = go([b(130, 'nightly/2026-12-17'), b(131, 'nightly/2026-12-18')], false);
  assert.deepEqual([other.branch, other.pr, other.close.map((x) => x.number)], ['nightly/2026-12-18-2', null, [130, 131]]);
});

test('опис збірки: що ввійшло, що ні й чому, як прийняти; задачі закриються після злиття', () => {
  const { title, body } = describe({ date: '2026-12-17', tasks: [{ task: 96, pr: 121, title: 'Перша' }, { task: 101, pr: 123, title: 'Друга' }], skip: [{ task: 99, pr: 122, reason: 'не складається з №96' }] });
  assert.equal(title, 'Збірка 17.12: задачі 96, 101');
  assert.match(body, /Не ввійшли[\s\S]*№99 — PR #122: не складається з №96/);
  assert.deepEqual([...body.matchAll(/^Closes #(\d+)$/gm)].map((m) => m[1]), ['96', '101']);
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
