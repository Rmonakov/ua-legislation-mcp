// Нічна зміна (навичка .claude/skills/nichna-zmina): те, що має бути однозначним, — вибір задач і звіт.
//
//   node scripts/night.mjs pick [номер]        які задачі брати (або чи можна взяти саме цю): JSON у stdout; GitHub лише читає
//   node scripts/night.mjs pick --scheduled   запуск за розкладом: після ранку задач не дає — «ніч пропущено»
//   node scripts/night.mjs report <файл.json>  перевірити дані зміни, записати звіт у nightDir і показати його
//
// Код виходу: 0 — гаразд; 1 — дані звіту суперечливі (наприклад, «pr» без пройдених воріт); 2 — не вдалося.
// nightDir — абсолютний шлях у конфігурації воріт (~/.ua-legislation-gate.json або RADA_GATE_CONFIG), поза git. Звіт пише скрипт, а не
// сесія: вона працює в окремій робочій копії і до основної теки писати не повинна.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gatePassed, isProtected } from '../.claude/hooks/guard.mjs';
import { checkPrivateDir, loadGateConfig } from './gate.mjs';
import { note } from './lib/factory-log.mjs';

/** Усі числа й назви нічної зміни — тут; навичка бере їх із виводу pick. */
export const NIGHT = {
  base: 'origin/main', // від чого відгалужувати гілки
  maxTasks: 3, // скільки задач за ніч; менше — поле nightMaxTasks у конфігурації (для розгону)
  fixRounds: 2, // кіл виправлень на задачу
  maxTries: 2, // стільки незавершених гілок — і задачу більше не беремо
  maxWaiting: 6, // стільки готових задач чекають на власника — нових не беремо: ранкове рішення має лишатися малим (з інтегратором)
  stopAtPercent: 80, // ліміт підписки (5 годин або тиждень), після якого нової задачі не починаємо
  until: 6, // запуск за розкладом о цій годині чи пізніше — це вже наздоганяння вдень
};
/** Позначка «нічна зміна триває» в окремій робочій копії: за нею запобіжник (.claude/hooks/guard.mjs) вмикає нічні обмеження. */
const ACTIVE = path.join('private', 'night', 'active');
const READY = 'можна-вночі';
const STUCK = 'потрібна-людина';
const RESULTS = ['pr', STUCK, 'питання', 'не-завершено'];
/** Види зауважень рецензента (ті самі — у .claude/agents/reviewer.md). За ними ретроспектива бачить, що повторюється. */
export const FINDING_KINDS = {
  'хибне-так': 'неперевірене видано за перевірене',
  мовчання: 'зникла помилка чи застереження',
  критерій: 'критерій задачі не виконано',
  тест: 'тест нічого не доводить',
  зайве: 'змінено те, чого задача не просила',
  правила: 'джерела, публічність чи залежності',
  текст: 'людині незрозуміло',
  інше: 'інше',
};
const FINDING_LEVELS = ['блокує', 'бажано', 'поза-задачею'];

/** Усе, що названо в розділі «Файли, яких стосується». */
function namedFiles(body) {
  const section = String(body || '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').match(/^##\s*Файли[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m)?.[1] || '';
  return [...new Set(section.match(/[\w./-]*[\w-]\.\w+|\.[\w./-]*\w/g) || [])];
}

/** З них файли коду: тести не рахуємо — їх доповнюють, а не переписують. */
export const filesOf = (body) => namedFiles(body).filter((f) => /\/[\w.-]+\.\w+$/.test(f) && !f.startsWith('test/'));

/** Тести самих воріт, запобіжника й скриптів заводика та його опис: запобіжник їх не стереже, але це теж те, чим заводик судить себе. */
const OWN_RULES = /^(test\/(gate|guard|night|retro|integrate|factory-log|eval-[\w-]+)\.test\.js|docs\/FACTORY\.md)$/i;

/** Файл, який змінюють лише разом із власником. */
export const humanOnly = (file) => isProtected(file) || OWN_RULES.test(path.posix.normalize(String(file).replace(/\\/g, '/')));

/**
 * Які задачі брати: лише від власника репозиторію, з міткою «можна-вночі», за пріоритетом, потім за номером.
 * Задачі, що змінюють ті самі файли (між собою чи з відкритим PR), разом не беремо: чернетки конфліктували б.
 * З інтегратором задачу, що змінює ті самі файли, беремо, але від гілки тієї, першої (after): збірка перевірить їх разом.
 * prs — PR цього репозиторію (без форків) у будь-якому стані; branches — локальні гілки; only — лише ця задача, за тими самими правилами.
 */
export function pickTasks({ owner, issues, prs, branches, only = null, night = NIGHT, integrator = false }) {
  const tasks = [];
  const skipped = [];
  // Хто вже змінює файл: { who, after } — after є лише в задачі зміни. Збірка nightly/… своїх змін не має: це ті самі задачі.
  const open = prs.filter((p) => p.state === 'OPEN' && !p.headRefName.startsWith('nightly/')).sort((a, b) => a.number - b.number);
  const busy = new Map(); // файл → усі, хто його змінює, від давнішого до новішого
  const hold = (file, who) => busy.set(file, [...(busy.get(file) || []), who]);
  const stuck = new Set(issues.filter((i) => i.labels.some((l) => l.name === STUCK)).map((i) => i.number));
  const nightTask = (p) => (integrator && !p.isCrossRepository ? Number(p.headRefName.match(/^night\/(\d+)-/)?.[1]) || null : null);
  // Спертися на задачу, що чекає на людину, не можна: без неї не взяли б і цю.
  for (const p of open) for (const f of p.files || []) hold(f.path, { who: `PR ${p.number}`, after: nightTask(p) && !stuck.has(nightTask(p)) ? { number: nightTask(p), branch: p.headRefName } : null });
  const waiting = open.filter(nightTask).length;
  if (integrator && only === null && waiting >= night.maxWaiting) {
    return { base: night.base, fixRounds: night.fixRounds, stopAtPercent: night.stopAtPercent, integrate: true, stopped: `${waiting} PR зміни чекають на «злий»: нових задач не беремо`, tasks, skipped };
  }
  const priority = (labels) => Number(labels.map((l) => l.match(/^пріоритет-(\d)$/)?.[1]).find(Boolean) || 9);
  const mine = issues
    .map((i) => ({ ...i, labels: i.labels.map((l) => l.name) }))
    .filter((i) => i.labels.includes(READY) && (only === null || i.number === only))
    .sort((a, b) => priority(a.labels) - priority(b.labels) || a.number - b.number);
  for (const i of mine) {
    const prefix = `night/${i.number}-`;
    const pr = prs.find((p) => !p.isCrossRepository && (p.headRefName.startsWith(prefix)
      || (p.state === 'OPEN' && new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s+#${i.number}\\b`, 'i').test(p.body || ''))));
    const tried = branches.filter((b) => b.startsWith(prefix));
    const files = filesOf(i.body);
    const held = files.filter((f) => busy.has(f));
    const foreign = held.flatMap((f) => busy.get(f)).find((x) => !x.after);
    const holders = new Set(held.map((f) => busy.get(f).at(-1).after?.number));
    // Спертися можна лише на одну задачу зміни. Чужий PR або дві різні задачі — чекаємо.
    const after = integrator && held.length && !foreign && holders.size === 1 ? busy.get(held[0]).at(-1).after : null;
    const shared = after ? null : held[0];
    const reason = i.author?.login !== owner ? 'задачу створив не власник репозиторію'
      : i.labels.includes(STUCK) ? `мітка «${STUCK}»`
      : namedFiles(i.body).some(humanOnly) ? `змінює те, що лише разом із власником: ${namedFiles(i.body).find(humanOnly)}`
        : pr ? (pr.state === 'OPEN' ? `уже є відкритий PR ${pr.number}` : `PR ${pr.number} уже закрито — потрібне рішення людини`)
          : tried.length >= night.maxTries ? `не завершено вже ${tried.length} рази`
            : shared && tasks.length < night.maxTasks ? `${shared} уже змінює ${(foreign && busy.get(shared).includes(foreign) ? foreign : busy.get(shared).at(-1)).who}`
              : null;
    if (reason) skipped.push({ number: i.number, reason });
    else if (tasks.length < night.maxTasks) {
      tasks.push({ number: i.number, title: i.title, body: i.body, branchPrefix: prefix, taken: tried, ...(after ? { after } : {}) });
      for (const f of files) hold(f, { who: `задача ${i.number}`, after: integrator ? { number: i.number, branch: null } : null });
    }
  }
  if (only !== null && !mine.length) skipped.push({ number: only, reason: `немає відкритої задачі з міткою «${READY}»` });
  return { base: night.base, fixRounds: night.fixRounds, stopAtPercent: night.stopAtPercent, integrate: integrator, tasks, skipped };
}

/** Скільки задач брати цієї ночі: у конфігурації можна лише зменшити. */
export function taskLimit(cfg, max = NIGHT.maxTasks) {
  const n = cfg.nightMaxTasks ?? max;
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`у конфігурації поле «nightMaxTasks» має бути числом від 1 до ${max}`);
  return n;
}

/** Пропущений нічний запуск програма надолужує вдень, коли власник працює і ліміт потрібен йому. Ручного запуску це не стосується. */
export const missedNight = (now = new Date()) => (now.getHours() >= NIGHT.until ? `ніч пропущено: запуск за розкладом відбувся о ${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}, задач не брали` : null);

const time = (s) => (typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(s) ? Date.parse(s) : NaN);

/** Що не так у даних зміни. Головне: «pr» — лише коли ворота пройдено (код 0), «Блокує» немає і PR справді названо. */
export function reportProblems(r) {
  const out = [];
  if (!Array.isArray(r?.tasks)) return ['немає переліку tasks'];
  if (Number.isNaN(time(r.start)) || Number.isNaN(time(r.end))) out.push('start і end зміни мають бути датою й часом (ISO)');
  for (const t of r.tasks) {
    const bad = (s) => out.push(`задача ${t?.number}: ${s}`);
    if (!Number.isInteger(t?.number)) { bad('немає номера'); continue; }
    if (!RESULTS.includes(t.result)) bad(`result має бути одним із: ${RESULTS.join(', ')}`);
    if (![0, 1, 2, null].includes(t.gate)) bad('gate має бути 0, 1, 2 або null (ворота не запускалися)');
    for (const k of ['rounds', 'blocks']) if (t[k] !== null && !(Number.isInteger(t[k]) && t[k] >= 0)) bad(`${k} має бути числом або null`);
    if (Number.isNaN(time(t.start)) || Number.isNaN(time(t.end))) bad('start і end мають бути датою й часом (ISO)');
    // Зауваження, які вже виправлено, більше ніде не лишаються: без них ретроспективі ні з чого вчитися.
    if (t.blocks !== null && !Array.isArray(t.findings) && !(t.findings === null && String(t.note || '').trim())) bad('немає findings — усіх зауважень рецензента за всі кола (не було жодного — []; не збереглися — null і чому в note)');
    for (const [n, f] of (Array.isArray(t.findings) ? t.findings : []).entries()) {
      if (!Object.hasOwn(FINDING_KINDS, f?.kind ?? '')) bad(`findings[${n}]: kind має бути одним із: ${Object.keys(FINDING_KINDS).join(', ')}`);
      if (!FINDING_LEVELS.includes(f?.level)) bad(`findings[${n}]: level має бути одним із: ${FINDING_LEVELS.join(', ')}`);
      if (!String(f?.text || '').trim()) bad(`findings[${n}]: немає text — одного речення, що не так`);
    }
    if (t.rounds > 0 && t.gate === 0 && t.blocks === 0 && Array.isArray(t.findings) && !t.findings.length && !String(t.note || '').trim()) bad('були кола виправлень, а що виправляли — не сказано (findings або note)');
    if (t.result === 'pr') {
      if (t.gate !== 0) bad('result «pr», але ворота не пройдено');
      if (t.blocks !== 0) bad('result «pr», але є «Блокує» або рецензента не було');
      if (!/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(t.pr || '')) bad('result «pr», але немає адреси PR');
    } else if (!String(t.note || '').trim()) bad('не сказано, чому не завершено (note)');
  }
  // Збірку робив скрипт (private/night/zbirka.json): її дані підставляє report, сесія дописує лише адресу PR.
  const published = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(r.build?.pr || '');
  if (r.build?.branch && !published && !String(r.build.note || '').trim()) out.push('збірку складено, але немає адреси її PR (build.pr); не вдалося опублікувати — напишіть чому в build.note');
  if (r.build?.pr && !r.build.branch) out.push('названо PR збірки (build.pr), а збірки немає: scripts/integrate.mjs її не зробив');
  return out;
}

/** Рядок про збірку для власника. */
function buildLine(b) {
  const out = b.skip?.length ? ` Не ввійшли: ${b.skip.map((t) => `№${t.task} — ${line(t.reason, 110)}`).join('; ')}.` : '';
  const old = b.closed?.length ? ` Стара збірка, PR ${b.closed.join(', ')}, більше не чинна.` : '';
  if (b.branch && !b.pr) return `Збірку складено (задачі ${b.tasks.map((t) => t.task).join(', ')}), але не опубліковано: ${line(b.note)}. Зливати нічого.${out}${old}`;
  const rest = b.stopped ? ` Решту не перевірено: ${line(b.stopped, 110)}.` : '';
  return `${b.branch ? `Збірка ${b.pr}: задачі ${b.tasks.map((t) => t.task).join(', ')} перевірено разом — «Злий збірку».` : 'Збірки немає.'}${out}${rest}${old}${b.note ? ` ${line(b.note)}` : ''}`;
}

const GATE = { 0: 'ворота пройдено', 1: 'ворота не пройдено', 2: 'ворота не змогли перевірити' };
const line = (s, max = 300) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max - 1)}…` : x; };
const minutes = (a, b) => { const m = Math.max(0, Math.round((time(b) - time(a)) / 60000)); return m < 60 ? `${m} хв` : `${Math.floor(m / 60)} год ${m % 60} хв`; };
const percent = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? `${a} % → ${b} %` : 'не виміряно');

/** Звіт для власника: до 15 рядків. */
export function reportText(r, date) {
  const count = (x) => r.tasks.filter((t) => t.result === x).length;
  const out = [`# Нічна зміна ${date.split('-').reverse().join('.')}`, ''];
  out.push(`Готових PR: ${count('pr')}. Потрібна людина: ${count(STUCK)}. Питань: ${count('питання')}. Не завершено: ${count('не-завершено')}. Тривало ${minutes(r.start, r.end)}.`);
  for (const t of r.tasks) {
    const facts = [GATE[t.gate], t.rounds ? `кіл виправлень: ${t.rounds}` : null, t.blocks ? `зауважень «Блокує»: ${t.blocks}` : null, minutes(t.start, t.end)].filter(Boolean).join(', ');
    const what = t.result === 'pr' ? `чернетка ${t.pr}` : t.result.replace('-', ' ');
    out.push(`- Задача ${t.number}${t.title ? ` «${line(t.title, 90)}»` : ''}: ${what} (${facts}).${t.note ? ` ${line(t.note)}` : ''}`);
  }
  if (r.build && (r.build.branch || r.build.skip?.length || r.build.stopped || r.build.closed?.length || r.build.note)) out.push(buildLine(r.build));
  if (!r.tasks.length && !r.stopped) out.push('- Задач, які можна взяти, не було.');
  if (r.skipped?.length) out.push(`Пропущено: ${r.skipped.map((s) => `${s.number} — ${line(s.reason, 80)}`).join('; ')}.`);
  if (r.stopped) out.push(`Зупинено раніше: ${line(r.stopped)}`);
  out.push(`Ліміт підписки: 5 годин ${percent(r.usage?.fiveHour?.before, r.usage?.fiveHour?.after)}, тиждень ${percent(r.usage?.week?.before, r.usage?.week?.after)}.`);
  return `${out.join('\n')}\n`;
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function writeReport(file) {
  const r = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  // Що ввійшло у збірку, знає скрипт, який її робив, а не сесія.
  try { r.build = { ...JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'zbirka.json'), 'utf8')), pr: r.build?.pr || null, note: r.build?.note || null }; } catch { /* збірки не було */ }
  const problems = reportProblems(r);
  let cfg = null;
  let cfgError = null;
  try { cfg = loadGateConfig(); } catch (err) { cfgError = err; }
  for (const t of problems.length || !cfg ? [] : r.tasks.filter((x) => x.result === 'pr')) {
    let sha = null;
    try { sha = git('rev-parse', '--verify', `${t.branch}^{commit}`); } catch { /* немає гілки */ }
    if (!sha || !gatePassed(cfg.reportsDir, sha)) problems.push(`задача ${t.number}: у записах воріт немає пройденого запуску для останнього коміту гілки ${t.branch}`);
  }
  if (problems.length) {
    console.log(`Звіт не записано, дані суперечливі:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    return 1;
  }
  const date = localDate();
  const text = reportText(r, date);
  console.log(text); // спершу показати: якщо записати не вдасться, звіт лишиться хоча б у сесії
  if (cfgError) {
    console.log('Увага: звіту не записано й не звірено із записами воріт.');
    throw cfgError;
  }
  const { nightDir } = cfg;
  if (typeof nightDir !== 'string' || !path.isAbsolute(nightDir)) throw new Error('у конфігурації поле «nightDir» має бути абсолютним шляхом');
  checkPrivateDir('nightDir', nightDir);
  let name = date;
  for (let n = 2; fs.existsSync(path.join(nightDir, `${name}.json`)) || fs.existsSync(path.join(nightDir, `${name}.md`)); n += 1) name = `${date}-${n}`;
  fs.writeFileSync(path.join(nightDir, `${name}.json`), `${JSON.stringify({ date, ...r }, null, 2)}\n`, { flag: 'wx' });
  fs.writeFileSync(path.join(nightDir, `${name}.md`), text, { flag: 'wx' });
  const night = path.join(git('rev-parse', '--show-toplevel'), path.dirname(ACTIVE));
  let id = null; // позначки немає — ця зміна й не починалася (ніч пропущено): чужої не закриваємо
  try { id = fs.readFileSync(path.join(night, 'active'), 'utf8').trim(); } catch { /* див. вище */ }
  if (fs.existsSync(path.join(night, 'active'))) fs.renameSync(path.join(night, 'active'), path.join(night, 'done'));
  else if (fs.existsSync(night)) fs.writeFileSync(path.join(night, 'done'), '');
  if (fs.existsSync(path.join(night, 'done'))) fs.utimesSync(path.join(night, 'done'), new Date(), new Date()); // для запобіжника: зміну завершено
  if (id) note({ kind: 'shift-end', id, stopped: r.stopped || null, tasks: r.tasks.map(({ number, title, result, pr }) => ({ number, title, result, pr })) });
  console.log(`Звіт записано: ${name}.md. Нічну зміну завершено.`);
  return 0;
}

/** gh(...) → розібрана відповідь GitHub; друкує те, з чим зміна починає роботу. */
export function pick(arg, { cwd = process.cwd(), cfg = loadGateConfig(), gh: ask = null, journal = note, log = console.log } = {}) {
  const scheduled = arg === '--scheduled';
  if (arg !== undefined && !scheduled && !/^[1-9]\d*$/.test(arg)) throw new Error('pick: номер задачі має бути числом');
  const integrator = cfg.integrator === true;
  const night = { ...NIGHT, maxTasks: taskLimit(cfg) };
  const stopped = scheduled ? missedNight() : null;
  if (stopped) {
    log(JSON.stringify({ stopped, tasks: [], skipped: [] }, null, 2));
    return 0;
  }
  const run = (cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const gh = ask || ((...args) => JSON.parse(run('gh', args)));
  const here = (...args) => run('git', args).trim();
  const { owner } = gh('repo', 'view', '--json', 'owner');
  const issues = gh('issue', 'list', '--state', 'open', '--label', READY, '--limit', '200', '--json', 'number,title,body,labels,author');
  const prs = gh('pr', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,state,headRefName,body,isCrossRepository');
  const changed = new Map(gh('pr', 'list', '--state', 'open', '--limit', '50', '--json', 'number,files').map((p) => [p.number, p.files]));
  for (const p of prs) p.files = changed.get(p.number) || [];
  const branches = run('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads/night/']).split(/\r?\n/).filter(Boolean);
  // Лише в окремій робочій копії: в основній теці працює людина, і нічні обмеження їй заважали б.
  const top = here('rev-parse', '--show-toplevel');
  const id = new Date().toISOString(); // за ним сторінка «Заводик» упізнає, яку саме зміну завершено
  const separate = path.resolve(top, here('rev-parse', '--git-dir')) !== path.resolve(top, here('rev-parse', '--git-common-dir'));
  if (separate) {
    fs.mkdirSync(path.join(top, path.dirname(ACTIVE)), { recursive: true });
    fs.writeFileSync(path.join(top, ACTIVE), `${id}\n`);
    fs.rmSync(path.join(top, path.dirname(ACTIVE), 'zbirka.json'), { force: true }); // збірка минулої зміни до цього звіту не належить
  }
  const picked = pickTasks({ owner: owner.login, issues, prs, branches, only: arg && !scheduled ? Number(arg) : null, night, integrator });
  if (separate) journal({ kind: 'shift-start', id, scheduled, tasks: picked.tasks.map(({ number, title }) => ({ number, title })) });
  log(JSON.stringify(picked, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [cmd, file] = process.argv.slice(2);
  try {
    if (cmd === 'pick') process.exitCode = pick(file);
    else if (cmd === 'report' && file) process.exitCode = writeReport(file);
    else throw new Error('команди: pick [номер | --scheduled] | report <файл.json>');
  } catch (err) {
    console.log(`Не вдалося: ${String(err?.stderr || err?.message || err).trim()}`);
    process.exitCode = 2;
  }
}
