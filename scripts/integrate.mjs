// Інтегратор: складає готові задачі в одну гілку nightly/<дата> і перевіряє їх разом (docs/FACTORY.md, «Збірка»).
//
//   node scripts/integrate.mjs [--jobs N]   скласти збірку наново
//   node scripts/integrate.mjs --check      чи можна зливати відкриту збірку: чи вона й досі з тих самих задач і проти нинішнього main
//
// Готова задача — відкритий PR власника з гілки night/<номер>-…, останній коміт якої пройшов ворота. Додаємо по одній; після кожної —
// npm run gate проти main. Не складається чи стало гірше — задачу вийнято, решта йде далі. Збірка завжди робиться наново від origin/main:
// обірвана сесія не лишає в ній половини задачі. Коміти однакові для однакових складників, тож перевірене раз удруге не проганяється.
//
// Відмову власника скрипт бере з GitHub, а не з пам'яті сесії: PR закрито або на задачі мітка «потрібна-людина» — у збірку не ввійде,
// а стару збірку, де вона є, скрипт велить закрити.
//
// Скрипт працює лише з гілками цього комп'ютера. Команди для GitHub він друкує, а виконує їх сесія — через запобіжник. У main не зливає ніколи.
// Код виходу: 0 — збірка готова або не потрібна (з --check — можна зливати); 1 — лише з --check: зливати не можна; 2 — не вдалося перевірити.
// Вмикає власник: "integrator": true у конфігурації воріт (~/.ua-legislation-gate.json). Без цього скрипт нічого не складає.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gatePassed, isProtected } from '../.claude/hooks/guard.mjs';
import { loadGateConfig } from './gate.mjs';
import { note } from './lib/factory-log.mjs';

const MAIN = 'origin/main';
/** Гілка цього комп'ютера, на якій ідуть ворота. Щоразу інша: покинута після обриву не завадить наступній збірці. Сторінка впізнає її за початком. */
const TRIAL = 'nightly-proba';
const STUCK = 'потрібна-людина';
const OUT = path.join('private', 'night');
const BUILD = /^nightly\/\d{4}-\d\d-\d\d(-\d+)?$/;
const taskOf = (branch) => Number(branch.match(/^night\/(\d+)-/)?.[1]) || null;
const numbers = (xs) => xs.map((x) => `№${x.task}`).join(', ');

/**
 * Які PR складати. prs — відкриті PR; issues — відкриті задачі { number, labels }; passed(sha) — чи пройшов цей коміт ворота.
 * skip — чому не взято; це бачить власник.
 */
export function choose({ owner, prs, issues, passed }) {
  const labels = new Map(issues.map((i) => [i.number, i.labels.map((l) => l.name)]));
  const take = [];
  const skip = [];
  for (const p of [...prs].sort((a, b) => a.number - b.number)) {
    const task = taskOf(p.headRefName);
    if (!task || p.isCrossRepository || p.author?.login !== owner) continue;
    const own = (p.files || []).map((f) => f.path).find(isProtected);
    const reason = !labels.has(task) ? 'задачу вже закрито'
      : labels.get(task).includes(STUCK) ? `мітка «${STUCK}»`
        : !passed(p.headRefOid) ? 'останній коміт не пройшов воріт'
          : own ? `змінює те, що лише разом із власником (${own}): зливати окремо`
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
  const lines = (a) => git(a).split('\n').filter(Boolean);
  const out = [...skip];
  const tasks = [];
  let sha = main;
  let stopped = null;
  const known = new Map(); // коміти PR, яких немає в main
  const commitsOf = (x) => { if (!known.has(x.sha)) known.set(x.sha, lines(['rev-list', x.sha, `^${main}`])); return known.get(x.sha); };
  for (const t of take) {
    progress({ now: t.task, tasks: tasks.map((x) => x.task) });
    if (stopped) { out.push({ ...t, reason: 'не перевірено: ворота не змогли відповісти' }); continue; }
    // Що ця задача додає до вже складеного. Серед цього є коміт давнішої задачі, якої у збірці немає, — вона повернулася б потай.
    const adds = new Set(lines(['rev-list', t.sha, `^${sha}`]));
    if (!adds.size) { out.push({ ...t, reason: tasks.length ? 'уже є у збірці' : 'уже в main' }); continue; }
    const held = [...out, ...rejected].filter((x) => x.sha && (adds.has(x.sha) || (x.pr < t.pr && commitsOf(x).some((c) => adds.has(c)))));
    const needs = held.find((x) => adds.has(x.sha)) || held[0];
    if (needs) { out.push({ ...t, reason: `спирається на №${needs.task}, якої у збірці немає` }); continue; }
    let tree;
    try {
      tree = git(['merge-tree', '--write-tree', '--no-messages', sha, t.sha]).split('\n')[0].trim();
    } catch (err) {
      if (err.status !== 1) throw err; // 1 — конфлікт; решта — збій git
      out.push({ ...t, reason: tasks.length ? `не складається з ${numbers(tasks)}: змінює ті самі рядки` : 'не складається з main: змінює ті самі рядки' });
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
      out.push({ ...t, reason: `${tasks.length ? `разом із ${numbers(tasks)}` : 'на нинішньому main'} стало гірше${r.reasons.length ? `: ${r.reasons.join('; ')}` : ''}` });
    } else {
      stopped = r.reasons[0] || 'ворота не змогли перевірити';
      out.push({ ...t, reason: 'не перевірено: ворота не змогли відповісти' });
    }
  }
  return { sha: tasks.length ? sha : null, tasks, skip: out, stopped };
}

/** Чому збірку вже не можна зливати; null — усі її складники й досі готові, і в тому самому стані. */
export function outdated({ build, take, git }) {
  const parts = git(['rev-list', '--first-parent', '--parents', build.headRefOid, `^${MAIN}`]).split('\n').filter(Boolean).map((x) => x.split(' ')[2]);
  const ready = new Set(take.map((t) => t.sha));
  if (!parts.length) return 'у ній нічого немає';
  if (parts.some((sha) => !ready.has(sha))) return 'одну з її задач уже злито, відхилено, відкладено або змінено після перевірки';
  return null;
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

/** Назва й опис PR збірки. Репозиторій публічний: лише номери, назви PR і числа воріт. За назвою збірку впізнає сторінка «Заводик». */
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
  const out = { check: false, jobs: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') out.check = true;
    else if (argv[i] === '--jobs' && /^[1-8]$/.test(argv[i + 1] || '')) out.jobs = argv[++i];
    else throw new Error(`незрозумілий параметр «${argv[i]}»: є лише --check і --jobs <1–8>`);
  }
  return out;
}

/** Ворота на цьому коміті. Код 2 — ще одна спроба: збій міг бути випадковим (змінився кеш порталу). */
async function runGate({ git, repo, sha, jobs, cfg, trial, log }) {
  if (gatePassed(cfg.reportsDir, sha)) { log('  цей склад уже пройшов ворота'); return { code: 0, reasons: [] }; }
  git(['switch', '-q', '-C', trial, sha]);
  const once = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(repo, 'scripts', 'gate.mjs'), ...(jobs ? ['--jobs', jobs] : [])], { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      log(`  ${text.trim().split('\n').pop() || `ворота: код ${code}`}`);
      resolve({ code, reasons: [...text.matchAll(/^(?:Гірше|Не перевірено): (.+)$/gm)].map((m) => m[1].trim()) });
    });
  });
  let r = await once();
  if (![0, 1].includes(r.code)) r = await once();
  // Вірити не виводу, а запису воріт: його звіряє й запобіжник.
  return r.code === 0 && !gatePassed(cfg.reportsDir, sha) ? { code: 2, reasons: ['ворота пройдено, але запису про чистий прогін цього коміту немає'] } : r;
}

/** Уся робота. gh(...) → розібрана відповідь GitHub; fetch: false — гілки вже свіжі (для тестів). Повертає код виходу. */
export async function integrate(argv, { cwd = process.cwd(), cfg = loadGateConfig(), log = console.log, gh: ask = null, journal = note, fetch = true } = {}) {
  const args = parseArgs(argv);
  if (cfg.integrator !== true && !args.check) { log('Інтегратора вимкнено: вмикає його власник.'); return 0; }
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
  const git = (a, { env } = {}) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } }).trim();
  const gh = ask || ((...a) => JSON.parse(execFileSync('gh', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })));
  const inside = (a, b) => { try { git(['merge-base', '--is-ancestor', a, b]); return true; } catch (err) { if (err.status === 1) return false; throw err; } };
  /** Що зараз на GitHub: готові задачі й відкриті збірки. */
  const look = () => {
    if (fetch) git(['fetch', '-q', '--prune', '--no-auto-maintenance', 'origin']);
    const owner = gh('repo', 'view', '--json', 'owner').owner.login;
    const prs = gh('pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title,headRefName,headRefOid,isCrossRepository,author,files');
    const issues = gh('issue', 'list', '--state', 'open', '--limit', '1000', '--json', 'number,labels');
    return { ...choose({ owner, prs, issues, passed: (sha) => gatePassed(cfg.reportsDir, sha) }), builds: prs.filter((p) => BUILD.test(p.headRefName) && !p.isCrossRepository && p.author?.login === owner) };
  };

  if (args.check) {
    const { take, builds } = look();
    if (builds.length !== 1) { log(builds.length ? `Відкритих збірок ${builds.length}: зайві закрийте або складіть знову.` : 'Відкритої збірки немає.'); return 1; }
    const [build] = builds;
    const why = !gatePassed(cfg.reportsDir, build.headRefOid) ? 'останній її коміт не пройшов воріт'
      : outdated({ build, take, git }) || (inside(MAIN, build.headRefOid) ? null : 'main відтоді змінився: разом із новим кодом її не перевіряли');
    log(why ? `Збірку, PR ${build.number}, зливати не можна: ${why}. Складіть знову: node scripts/integrate.mjs` : `Збірку, PR ${build.number}, можна зливати (merge-комітом: тоді окремі PR закриються самі).`);
    return why ? 1 : 0;
  }

  if (path.resolve(repo, git(['rev-parse', '--git-dir'])) === path.resolve(repo, git(['rev-parse', '--git-common-dir']))) throw new Error('збірку робимо лише в окремій робочій копії: в основній теці може бути чиясь робота');
  fs.mkdirSync(path.join(repo, OUT), { recursive: true });
  const save = (x) => fs.writeFileSync(path.join(repo, OUT, 'zbirka.json'), `${JSON.stringify(x, null, 2)}\n`);
  const tell = (x) => journal({ kind: 'build', ...x });
  const nothing = { tasks: [], skip: [], stopped: null, branch: null, title: null };
  save({ ...nothing, stopped: 'збірку обірвано: до кінця вона не дійшла' }); // обірветься — звіт зміни так і скаже
  try {
    if (git(['status', '--porcelain'])) throw new Error('у робочій копії є незакомічені зміни');
    return await build();
  } catch (err) {
    const why = line(err?.stderr || err?.message || err, 300);
    save({ ...nothing, stopped: why });
    tell({ state: 'failed' });
    throw err;
  }

  async function build() {
    const { take, skip, builds } = look();
    // Закриті без злиття: їхніх гілок на GitHub може вже не бути, а самі коміти GitHub зберігає.
    const closed = take.length < 2 ? [] : gh('pr', 'list', '--state', 'closed', '--limit', '200', '--json', 'number,headRefName,headRefOid,isCrossRepository,mergedAt')
      .filter((p) => !p.mergedAt && !p.isCrossRepository);
    const rejected = closed.filter((p) => taskOf(p.headRefName)).map((p) => ({ task: taskOf(p.headRefName), pr: p.number, sha: p.headRefOid }));
    // Остання незлита збірка, хоч би й закрита: якщо її вже закрито, а нову не опубліковано, повторний запуск однаково скаже, що нового.
    const before = [...builds, ...closed.filter((p) => BUILD.test(p.headRefName))].sort((a, b) => b.number - a.number)[0];
    for (const p of [...rejected, ...(before ? [{ pr: before.number, sha: before.headRefOid }] : [])]) {
      try { git(['cat-file', '-e', `${p.sha}^{commit}`]); } catch { git(['fetch', '-q', 'origin', `refs/pull/${p.pr}/head`]); }
    }

    let r = { sha: null, tasks: take, skip, stopped: null };
    if (take.length > 1) {
      log(`Складаю задачі: ${take.map((t) => t.task).join(', ')}`);
      const here = git(['rev-parse', '--abbrev-ref', 'HEAD']);
      const back = here === 'HEAD' ? ['--detach', git(['rev-parse', 'HEAD'])] : [here];
      const trial = `${TRIAL}-${process.pid}-${Date.now().toString(36)}`;
      try {
        r = await assemble({
          take, skip, rejected, git,
          check: (sha, tasks) => { log(`Разом: ${tasks.join(', ')}`); return runGate({ git, repo, sha, jobs: args.jobs, cfg, trial, log }); },
          progress: (x) => tell({ state: 'working', ...x }),
        });
      } finally {
        git(['switch', '-q', ...back]);
        // Своя й покинуті після обривів; зайняту іншою робочою копією git не віддасть — і не треба.
        for (const b of git(['for-each-ref', '--format=%(refname:short)', `refs/heads/${TRIAL}-*`]).split('\n').filter(Boolean)) {
          try { git(['branch', '-q', '-D', b]); } catch { /* зайнята */ }
        }
      }
    }

    const brief = (xs) => xs.map(({ task, pr, reason }) => ({ task, pr, ...(reason ? { reason } : {}) }));
    const result = { tasks: brief(r.tasks), skip: brief(r.skip), stopped: r.stopped, branch: null, title: null };
    const only = (xs) => xs.map((t) => t.task);
    const commands = [];
    for (const t of r.skip) log(`Не ввійшла №${t.task}: ${t.reason}`);
    if (r.tasks.length < 2) {
      // Нової збірки немає, а стара лишилася б відкритою — з відхиленим чи вже злитим. Не змогли перевірити — закриваємо лише таку, що застаріла.
      const old = builds.filter((b) => !r.stopped || outdated({ build: b, take, git }));
      commands.push(...old.map((b) => `gh pr close ${b.headRefName}`));
      save({ ...result, closed: old.map((b) => b.number) });
      tell({ state: r.stopped ? 'failed' : 'none', tasks: only(r.tasks), skip: only(r.skip) });
      log(r.stopped ? `Нової збірки немає, не перевірено: ${r.stopped}` : r.tasks.length ? `Збірка не потрібна: готова лише задача ${r.tasks[0].task}, PR ${r.tasks[0].pr}.` : 'Збірка не потрібна: готових задач немає.');
    } else {
      const now = new Date();
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      // Власник погоджував стару збірку: чого в ній не було, без його слова зливати не можна.
      const added = before ? r.tasks.filter((t) => !inside(t.sha, before.headRefOid)) : []; // і задача, яку відтоді змінили
      const taken = git(['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/nightly']).split('\n').filter(Boolean);
      const to = target({ builds, sha: r.sha, date, inside, taken });
      git(['branch', '-f', to.branch, r.sha]);
      const { title, body } = describe({ ...r, date });
      fs.writeFileSync(path.join(repo, OUT, 'zbirka.md'), body);
      save({ ...result, branch: to.branch, title, added: only(added), closed: to.close.map((b) => b.number) });
      tell({ state: 'ready', tasks: only(r.tasks), skip: only(r.skip), branch: to.branch });
      log(`\nЗбірка готова: задачі ${only(r.tasks).join(', ')}${r.stopped ? ` (решту не перевірено: ${r.stopped})` : ''}.`);
      if (added.length) log(`Нового проти попередньої збірки: ${numbers(added)}. Власник цього ще не бачив — покажіть склад і спитайте, перш ніж зливати.`);
      // Спершу закрити старе: навіть якщо далі щось не вийде, відхилене не лишиться у відкритій збірці.
      commands.push(...to.close.map((b) => `gh pr close ${b.headRefName}`), `git push -u origin ${to.branch}`,
        to.pr ? `gh pr edit ${to.branch} --title "${title}" --body-file private/night/zbirka.md` : `gh pr create --draft --base main --head ${to.branch} --title "${title}" --body-file private/night/zbirka.md`);
    }
    if (commands.length) log(`Далі — по одній команді:\n${commands.join('\n')}`);
    return r.stopped && r.tasks.length < 2 ? 2 : 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = await integrate(process.argv.slice(2));
  } catch (err) {
    console.log(`Не вдалося: ${String(err?.stderr || err?.message || err).trim()}`);
    process.exitCode = 2;
  }
}
