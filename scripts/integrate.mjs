// Інтегратор: складає готові задачі в одну гілку nightly/<дата> і перевіряє їх разом (docs/FACTORY.md, «Збірка»).
//
//   node scripts/integrate.mjs [--without 99,101] [--jobs N]
//
// Готова задача — відкритий PR власника з гілки night/<номер>-…, останній коміт якої пройшов ворота. Додаємо по одній; після кожної —
// npm run gate проти main. Не складається чи стало гірше — задачу вийнято, решта йде далі. Збірка завжди робиться наново від origin/main:
// обірвана сесія не лишає в ній половини задачі. Коміти однакові для однакових складників, тож перевірене раз удруге не проганяється.
//
// Скрипт працює лише з гілками цього комп'ютера. Команди для GitHub він друкує, а виконує їх сесія — через запобіжник. У main не зливає ніколи.
// Код виходу: 0 — збірка готова або не потрібна; 2 — не вдалося перевірити (це не «готово»).
// Вмикає власник: "integrator": true у конфігурації воріт (~/.ua-legislation-gate.json). Без цього скрипт нічого не робить.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gatePassed } from '../.claude/hooks/guard.mjs';
import { loadGateConfig } from './gate.mjs';
import { note } from './lib/factory-log.mjs';

const MAIN = 'origin/main';
const TRIAL = 'nightly-proba'; // гілка цього комп'ютера, на якій ідуть ворота
const STUCK = 'потрібна-людина';
const OUT = path.join('private', 'night');
const BUILD = /^nightly\/\d{4}-\d\d-\d\d(-\d+)?$/;
const taskOf = (branch) => Number(branch.match(/^night\/(\d+)-/)?.[1]) || null;

/** Які PR складати. prs — відкриті PR; stuck — номери задач, що чекають на людину; passed(sha) — чи пройшов цей коміт ворота. */
export function choose({ owner, prs, stuck = [], without = [], passed }) {
  const take = [];
  const skip = [];
  for (const p of [...prs].sort((a, b) => a.number - b.number)) {
    const task = taskOf(p.headRefName);
    if (!task || p.isCrossRepository || p.author?.login !== owner) continue;
    const reason = without.includes(task) ? 'без неї просив власник'
      : stuck.includes(task) ? `мітка «${STUCK}»`
        : !passed(p.headRefOid) ? 'останній коміт не пройшов воріт'
          : null;
    (reason ? skip : take).push({ task, pr: p.number, title: p.title, sha: p.headRefOid, ...(reason ? { reason } : {}) });
  }
  return { take, skip };
}

/**
 * Скласти задачі по одній. check(sha, разом) → { code, reasons } — ворота; git(args, opts) → текст або помилка.
 * rejected — PR зміни, які власник закрив без злиття: самі вони не ввійдуть, але й те, що на них спирається, — теж.
 * Повертає { sha, tasks, skip, stopped }: sha — останній перевірений стан; stopped — чому далі не перевірено.
 */
export async function assemble({ take, skip = [], rejected = [], git, check, progress = () => {} }) {
  const main = git(['rev-parse', '--verify', `${MAIN}^{commit}`]);
  const out = [...skip];
  const tasks = [];
  let sha = main;
  let stopped = null;
  const inside = (a, b) => { try { git(['merge-base', '--is-ancestor', a, b]); return true; } catch { return false; } };
  for (const t of take) {
    progress({ now: t.task, tasks: tasks.map((x) => x.task) });
    if (stopped) { out.push({ ...t, reason: 'не перевірено: ворота не змогли відповісти' }); continue; }
    // Гілка спирається на давнішу задачу (у них спільні коміти, яких немає в main) — без тієї її не взяти: вийняте повернулося б із нею.
    const needs = [...out, ...rejected].find((x) => x.sha && x.pr < t.pr && !inside(git(['merge-base', x.sha, t.sha]), main));
    if (needs) { out.push({ ...t, reason: `спирається на №${needs.task}, якої у збірці немає` }); continue; }
    if (inside(t.sha, main)) { out.push({ ...t, reason: 'уже в main' }); continue; }
    let tree;
    try {
      tree = git(['merge-tree', '--write-tree', '--no-messages', sha, t.sha]).split('\n')[0].trim();
    } catch (err) {
      if (err.status !== 1) throw err; // 1 — конфлікт; решта — збій git
      out.push({ ...t, reason: tasks.length ? `не складається з №${tasks.map((x) => x.task).join(', №')}: змінює ті самі рядки` : 'не складається з main: змінює ті самі рядки' });
      continue;
    }
    // Дата й автор — від коміту задачі: ті самі складники дають той самий коміт.
    const [name, email, date] = git(['show', '-s', '--format=%an%n%ae%n%aI', t.sha]).split('\n');
    const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date };
    const next = git(['commit-tree', tree, '-p', sha, '-p', t.sha, '-m', `Збірка: задача ${t.task} (PR ${t.pr})`], { env });
    // Перша задача на тому самому main — код той самий, що вже пройшов ворота.
    const same = !tasks.length && git(['rev-parse', `${t.sha}^{tree}`]) === tree && git(['merge-base', MAIN, t.sha]) === main;
    const r = same ? { code: 0, reasons: [] } : await check(next, [...tasks.map((x) => x.task), t.task]);
    if (r.code === 0) {
      sha = next;
      tasks.push(t);
    } else if (r.code === 1) {
      out.push({ ...t, reason: `${tasks.length ? `разом із №${tasks.map((x) => x.task).join(', №')}` : 'на нинішньому main'} стало гірше${r.reasons.length ? `: ${r.reasons.join('; ')}` : ''}` });
    } else {
      stopped = r.reasons[0] || 'ворота не змогли перевірити';
      out.push({ ...t, reason: 'не перевірено: ворота не змогли відповісти' });
    }
  }
  return { sha: tasks.length ? sha : null, tasks, skip: out, stopped };
}

/** Куди класти: стара збірка — початок нової — та сама гілка й той самий PR; інакше нова гілка, а старі PR закрити. */
export function target({ builds, sha, date, inside, taken = [] }) {
  const last = [...builds].sort((a, b) => b.number - a.number)[0];
  if (last && inside(last.headRefOid, sha)) return { branch: last.headRefName, pr: last.number, close: builds.filter((b) => b !== last) };
  const used = new Set([...builds.map((b) => b.headRefName), ...taken]); // і гілки закритих збірок: на GitHub вони лишаються
  let branch = `nightly/${date}`;
  for (let n = 2; used.has(branch); n += 1) branch = `nightly/${date}-${n}`;
  return { branch, pr: null, close: builds };
}

const line = (s, max = 160) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max - 1)}…` : x; };

/** Назва й опис PR збірки. Репозиторій публічний: лише номери, назви PR і числа воріт. */
export function describe({ tasks, skip, date }) {
  const day = date.split('-').reverse().slice(0, 2).join('.');
  const body = [
    'Готові задачі, перевірені **разом**: їх складено по одній, після кожної — ворота проти main, код 0.', '',
    ...tasks.map((t) => `- №${t.task} — PR #${t.pr}: ${line(t.title)}`), '',
    ...(skip.length ? ['## Не ввійшли', ...skip.map((t) => `- №${t.task} — PR #${t.pr}: ${line(t.reason, 300)}`), ''] : []),
    '## Як прийняти',
    '- усе разом — «Злий збірку»; окремі PR із переліку закриються самі;',
    '- без однієї — «Злий збірку без №…»: її вийнято, решту перевірено знову.', '',
    ...tasks.map((t) => `Closes #${t.task}`), '',
    '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
  ];
  return { title: `Збірка ${day}: задачі ${tasks.map((t) => t.task).join(', ')}`, body: `${body.join('\n')}\n` };
}

function parseArgs(argv) {
  const out = { without: [], jobs: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--without' && /^\d+(,\d+)*$/.test(argv[i + 1] || '')) out.without = argv[++i].split(',').map(Number);
    else if (argv[i] === '--jobs' && /^[1-8]$/.test(argv[i + 1] || '')) out.jobs = argv[++i];
    else throw new Error(`незрозумілий параметр «${argv[i]}»: є лише --without <номери через кому> і --jobs <1–8>`);
  }
  return out;
}

/** Ворота на цьому коміті. Код 2 — ще одна спроба: збій міг бути випадковим (змінився кеш порталу). */
async function runGate({ git, repo, sha, jobs, cfg, log }) {
  if (gatePassed(cfg.reportsDir, sha)) { log('  цей склад уже пройшов ворота'); return { code: 0, reasons: [] }; }
  git(['switch', '-q', '-C', TRIAL, sha]);
  const once = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(repo, 'scripts', 'gate.mjs'), ...(jobs ? ['--jobs', jobs] : [])], { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.on('error', reject);
    child.on('close', (code) => { log(text.trim().split('\n').pop() || `ворота: код ${code}`); resolve({ code, reasons: [...text.matchAll(/^(?:Гірше|Не перевірено): (.+)$/gm)].map((m) => m[1].trim()) }); });
  });
  const first = await once();
  return [0, 1].includes(first.code) ? first : once();
}

/** Уся робота. gh(...) → розібрана відповідь GitHub; повертає код виходу. */
export async function integrate(argv, { cwd = process.cwd(), cfg = loadGateConfig(), log = console.log, gh: ask = null } = {}) {
  const args = parseArgs(argv);
  if (cfg.integrator !== true) { log('Інтегратора вимкнено: вмикає його власник.'); return 0; }
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
  const git = (a, { env } = {}) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim();
  if (path.resolve(repo, git(['rev-parse', '--git-dir'])) === path.resolve(repo, git(['rev-parse', '--git-common-dir']))) throw new Error('збірку робимо лише в окремій робочій копії: в основній теці може бути чиясь робота');
  if (git(['status', '--porcelain'])) throw new Error('у робочій копії є незакомічені зміни');
  git(['fetch', '-q', '--prune', 'origin']);
  const gh = ask || ((...a) => JSON.parse(execFileSync('gh', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })));
  const owner = gh('repo', 'view', '--json', 'owner').owner.login;
  const prs = gh('pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title,headRefName,headRefOid,isCrossRepository,author');
  const stuck = gh('issue', 'list', '--state', 'open', '--label', STUCK, '--limit', '200', '--json', 'number').map((i) => i.number);
  const { take, skip } = choose({ owner, prs, stuck, without: args.without, passed: (sha) => gatePassed(cfg.reportsDir, sha) });

  // Закриті без злиття: їхніх гілок на GitHub може вже не бути, а самі коміти GitHub зберігає.
  const rejected = gh('pr', 'list', '--state', 'closed', '--limit', '200', '--json', 'number,headRefName,headRefOid,isCrossRepository,mergedAt')
    .filter((p) => !p.mergedAt && !p.isCrossRepository && taskOf(p.headRefName))
    .map((p) => ({ task: taskOf(p.headRefName), pr: p.number, sha: p.headRefOid }));
  for (const p of take.length < 2 ? [] : rejected) {
    try { git(['cat-file', '-e', `${p.sha}^{commit}`]); } catch { git(['fetch', '-q', 'origin', `refs/pull/${p.pr}/head`]); }
  }

  const back = git(['rev-parse', '--abbrev-ref', 'HEAD']) === 'HEAD' ? ['--detach', git(['rev-parse', 'HEAD'])] : [git(['rev-parse', '--abbrev-ref', 'HEAD'])];
  const tell = (x) => note({ kind: 'build', ...x });
  let r;
  if (take.length < 2) r = { sha: null, tasks: take, skip, stopped: null };
  else {
    log(`Складаю задачі: ${take.map((t) => t.task).join(', ')}`);
    try {
      r = await assemble({
        take, skip, rejected, git,
        check: (sha, tasks) => { log(`Разом: ${tasks.join(', ')}`); return runGate({ git, repo, sha, jobs: args.jobs, cfg, log }); },
        progress: (x) => tell({ state: 'working', ...x }),
      });
    } finally {
      git(['switch', '-q', ...back]);
      try { git(['branch', '-q', '-D', TRIAL]); } catch { /* воріт не запускали */ }
    }
  }

  fs.mkdirSync(path.join(repo, OUT), { recursive: true });
  const save = (x) => fs.writeFileSync(path.join(repo, OUT, 'zbirka.json'), `${JSON.stringify(x, null, 2)}\n`);
  const brief = (xs) => xs.map(({ task, pr, reason }) => ({ task, pr, ...(reason ? { reason } : {}) }));
  const result = { tasks: brief(r.tasks), skip: brief(r.skip), stopped: r.stopped, branch: null, title: null };
  for (const t of r.skip) log(`Не ввійшла №${t.task}: ${t.reason}`);
  if (r.tasks.length < 2) {
    save(result);
    tell({ state: r.stopped ? 'failed' : 'none', tasks: r.tasks.map((t) => t.task), skip: r.skip.map((t) => t.task) });
    log(r.stopped ? `Збірки немає, не перевірено: ${r.stopped}` : r.tasks.length ? `Збірка не потрібна: готова лише задача ${r.tasks[0].task}, PR ${r.tasks[0].pr}.` : 'Збірка не потрібна: готових задач немає.');
    return r.stopped ? 2 : 0;
  }
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const builds = prs.filter((p) => BUILD.test(p.headRefName) && !p.isCrossRepository && p.author?.login === owner);
  const inside = (a, b) => { try { git(['merge-base', '--is-ancestor', a, b]); return true; } catch { return false; } };
  const taken = git(['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/nightly']).split('\n').filter(Boolean);
  const to = target({ builds, sha: r.sha, date, inside, taken });
  git(['branch', '-f', to.branch, r.sha]);
  const { title, body } = describe({ ...r, date });
  fs.writeFileSync(path.join(repo, OUT, 'zbirka.md'), body);
  save({ ...result, branch: to.branch, title });
  tell({ state: 'ready', tasks: r.tasks.map((t) => t.task), skip: r.skip.map((t) => t.task), branch: to.branch });
  log(`\nЗбірка готова: задачі ${r.tasks.map((t) => t.task).join(', ')}${r.stopped ? ` (решту не перевірено: ${r.stopped})` : ''}. Далі — по одній команді:`);
  log(`git push -u origin ${to.branch}`);
  log(to.pr ? `gh pr edit ${to.branch} --title "${title}" --body-file private/night/zbirka.md` : `gh pr create --draft --base main --head ${to.branch} --title "${title}" --body-file private/night/zbirka.md`);
  for (const b of to.close) log(`gh pr close ${b.headRefName}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = await integrate(process.argv.slice(2));
  } catch (err) {
    console.log(`Не вдалося: ${String(err?.stderr || err?.message || err).trim()}`);
    process.exitCode = 2;
  }
}
