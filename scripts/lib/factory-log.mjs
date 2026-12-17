// Бортовий журнал заводика: хто й над чим зараз працює. З нього живе сторінка «Заводик» (factory-page.html).
//
// Етапи позначають скрипти, а не модель: початок і кінець зміни — scripts/night.mjs, ворота — scripts/gate.mjs, збірку — scripts/integrate.mjs, роботу агентів —
// хук .claude/hooks/trace.mjs. Журнал лежить поза git, поруч зі звітами змін: <тека nightDir>/../zavodyk/ (або RADA_FACTORY_DIR).
//   events.jsonl — події; stan.js — готовий стан для сторінки; zavodyk.html — сама сторінка, її відкривають подвійним клацанням.
//
// Головне правило: журнал лише показує. Не вдалося записати — мовчимо: ні ворота, ні зміна, ні чужа сесія через нього не падають.
// Створити чи оновити сторінку вручну: node scripts/lib/factory-log.mjs — покаже, де вона лежить.
//
// У журналі — номери й назви задач, назви гілок, ролі, числа, час і причина, з якої зміна зупинилася, її словами зі звіту. Назв справ
// корпусу й цитат тут немає.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PAGE = fileURLToPath(new URL('./factory-page.html', import.meta.url));
/** Сторінку змінено — відкрита вкладка перезавантажиться сама, а не читатиме новий стан старим кодом. */
const PAGE_ID = (() => { try { return createHash('sha256').update(fs.readFileSync(PAGE)).digest('hex').slice(0, 12); } catch { return null; } })();
const KEEP_DAYS = 14;
const GATE_DAYS = 60; // PR може чекати довго, а записи воріт короткі
const HOUR = 3600000;
/**
 * Скільки можна мовчати, перш ніж сторінка скаже «немає звістки» (комп'ютер заснув, сесію закрито). Рахує це вона сама (markLost): після
 * обриву нових подій немає, тож і стану ніхто не перепише. Ворота озиваються щохвилини, крім тестів на початку; агент — лише двічі.
 */
export const SILENT_MS = { gate: HOUR / 3, agent: 2 * HOUR };

/** Агенти, роботу яких показуємо, і етап задачі, якому вони відповідають. */
// architect — давня назва designer (до 17.12.2026): так записано в журналі за минулі дні.
export const STAGE_OF = { designer: 'plan', architect: 'plan', implementer: 'code', reviewer: 'review' };

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/** Теки журналу й звітів — з тієї самої конфігурації, що й у воріт. null — заводика на цьому комп'ютері немає. */
export function factoryPaths(env = process.env) {
  if (env.RADA_FACTORY_DIR) return { dir: env.RADA_FACTORY_DIR, nightDir: env.RADA_FACTORY_REPORTS || null };
  try {
    const { nightDir, reportsDir, integrator } = readJson(env.RADA_GATE_CONFIG || path.join(os.homedir(), '.ua-legislation-gate.json'));
    return typeof nightDir === 'string' && path.isAbsolute(nightDir) ? { dir: path.join(path.dirname(nightDir), 'zavodyk'), nightDir, reportsDir, integrator: integrator === true } : null;
  } catch {
    return null;
  }
}

/** Гілка робочої копії без запуску git: хук спрацьовує часто й має бути миттєвим. */
export function branchOf(cwd) {
  try {
    for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
      const dot = path.join(dir, '.git');
      if (fs.existsSync(dot)) {
        const own = fs.statSync(dot).isDirectory() ? dot : path.resolve(dir, fs.readFileSync(dot, 'utf8').match(/^gitdir:\s*(.+?)\s*$/m)[1]);
        return fs.readFileSync(path.join(own, 'HEAD'), 'utf8').match(/^ref: refs\/heads\/(.+?)\s*$/)?.[1] || null;
      }
      if (path.dirname(dir) === dir) return null;
    }
  } catch {
    return null;
  }
}

export const taskOf = (branch) => Number(String(branch || '').match(/^night\/(\d+)-/)?.[1]) || null;

/** Події з журналу; зіпсований рядок (обірваний запис) пропускаємо. */
export function readEvents(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').flatMap((line) => {
    try {
      const e = JSON.parse(line);
      return e && typeof e.kind === 'string' && !Number.isNaN(Date.parse(e.at)) ? [e] : [];
    } catch {
      return [];
    }
  });
}

/** Скільки хвилин зазвичай триває робота агента: медіана останніх 20 завершених кроків, якщо їх не менше трьох. */
function typicalOf(steps) {
  const out = {};
  for (const stage of ['plan', 'code', 'review']) {
    const took = steps.filter((s) => s.stage === stage && s.end && !s.cut).slice(-20).map((s) => (Date.parse(s.end) - Date.parse(s.start)) / 60000).sort((a, b) => a - b);
    if (took.length >= 3) out[stage] = Math.max(1, Math.round(took[Math.floor(took.length / 2)]));
  }
  return out;
}

/**
 * Стан заводика з подій: остання зміна з кроками кожної задачі й робота поза зміною.
 * Крок — { stage: plan|code|gate|review, start, end, code, cut, role, round }: code — код воріт; cut — кінця не записано, закрито згодом.
 * older — давніші кроки: PR чекає й тоді, коли почалася вже наступна зміна, і його етапів сторінка не має забути.
 */
export function buildState(events, reports = [], now = Date.now()) {
  const sorted = events.map((e, i) => ({ ...e, i, t: Date.parse(e.at) })).sort((a, b) => a.t - b.t || a.i - b.i);
  let shift = null;
  let build = null; // збірка nightly: { state: working|ready|none|failed, now, tasks, skip, branch, at }
  const outside = [];
  const steps = [];
  const open = (match) => steps.findLast((s) => !s.end && match(s));
  const cut = (s, at) => Object.assign(s, { end: at, cut: true });
  // Слід зміни — лише її власні події: чужа робота поруч не має «оживляти» зміну, яка обірвалася.
  const own = (e) => shift.tasks.some((t) => t.number === taskOf(e.branch) || t.steps.some((s) => s.id === e.id));
  const going = () => shift && !shift.end && !shift.lost;
  for (const e of sorted) {
    if (going() && own(e)) {
      // Так само й робота над її гілкою наступного дня: це вже не зміна.
      if (e.t - Date.parse(shift.last) > SILENT_MS.agent) shift.lost = true;
      else shift.last = e.at;
    }
    if (e.kind === 'build') {
      build = { state: e.state, now: e.now || null, tasks: e.tasks || [], skip: e.skip || [], branch: e.branch || null, at: e.at };
      if (going()) shift.last = e.at;
    } else if (e.kind === 'shift-start') {
      shift = { id: e.id || null, start: e.at, last: e.at, end: null, lost: false, scheduled: Boolean(e.scheduled), stopped: null, tasks: (e.tasks || []).map((t) => ({ number: t.number, title: t.title || '', result: null, pr: null, steps: [] })) };
    } else if (e.kind === 'shift-end' && shift && !shift.end && (e.id || null) === shift.id) {
      Object.assign(shift, { end: e.at, last: e.at, lost: false, stopped: e.stopped || null });
      for (const r of e.tasks || []) {
        let t = shift.tasks.find((x) => x.number === r.number);
        if (!t) shift.tasks.push((t = { number: r.number, title: r.title || '', steps: [] }));
        Object.assign(t, { result: r.result, pr: r.pr || null });
      }
      // Зміна скінчилася — її кроки теж. Кінця не записано — чим скінчилося, не знаємо.
      for (const t of shift.tasks) for (const s of t.steps) if (!s.end) cut(s, e.at);
    } else if (e.kind === 'agent-start' || e.kind === 'gate-start') {
      const number = taskOf(e.branch);
      const task = going() ? shift.tasks.find((t) => t.number === number) : null;
      const stage = e.kind === 'gate-start' ? 'gate' : STAGE_OF[e.role] || null;
      // Ворота на цій гілці пішли знову — попередній прогін обірвали.
      // Без гілки (HEAD) не знаємо, чи це той самий прогін.
      const before = stage === 'gate' && e.branch && e.branch !== 'HEAD' ? open((x) => x.stage === 'gate' && x.branch === e.branch) : null;
      if (before) cut(before, e.at);
      const step = { id: e.id, stage, role: e.role || null, branch: e.branch || null, task: task ? number : null, start: e.at, end: null, code: null, done: null, total: null };
      step.round = task ? task.steps.filter((s) => s.stage === stage).length + 1 : 1;
      steps.push(step);
      (task ? task.steps : outside).push(step);
    } else if (e.kind === 'gate-progress') {
      const s = open((x) => x.stage === 'gate' && x.id === e.id);
      if (s) Object.assign(s, { phase: e.phase, done: e.done ?? null, total: e.total ?? null, last: e.at });
    } else if (e.kind === 'agent-end' || e.kind === 'gate-end') {
      const s = open((x) => x.id === e.id);
      if (s) Object.assign(s, { end: e.at, code: e.code ?? null });
    }
  }
  const recent = outside.slice(-20).reverse();
  const shown = new Set([...(shift?.tasks || []).flatMap((t) => t.steps), ...recent]);
  return { updated: new Date(now).toISOString(), page: PAGE_ID, lastEvent: sorted.at(-1)?.at || null, silentMs: SILENT_MS, typical: typicalOf(steps), shift, build, outside: recent, older: steps.filter((s) => !shown.has(s)).slice(-300), shifts: reports };
}

/** Останні звіти змін — коротко: коли, скільки задач дійшло до PR, чи зупинилася раніше. */
export function readReports(nightDir, max = 10) {
  if (!nightDir) return [];
  try {
    return fs.readdirSync(nightDir).filter((f) => /^\d{4}-\d\d-\d\d(-\d+)?\.json$/.test(f)).flatMap((f) => {
      try {
        const r = readJson(path.join(nightDir, f));
        return [{ start: r.start, end: r.end, stopped: r.stopped || null, week: r.usage?.week || null, tasks: (r.tasks || []).map((t) => ({ number: t.number, title: t.title || '', result: t.result, rounds: t.rounds ?? null, pr: t.pr || null })) }];
      } catch {
        return [];
      }
    }).sort((a, b) => Date.parse(b.start) - Date.parse(a.start)).slice(0, max);
  } catch {
    return [];
  }
}

/**
 * Що сказали ворота про кожен коміт: { <коміт>: { at, since, code, ok } } — з тих самих записів і за тим самим правилом, що й gatePassed у запобіжнику:
 * ok — останній запуск на цьому коміті, код 0, без незакомічених змін, проти main. Лише так видно, чи чинні ворота для PR, який на GitHub.
 * since — коли цей коміт перевіряли вперше: хто дивився код раніше, той бачив інший.
 */
export function readGates(reportsDir, now = Date.now()) {
  const out = {};
  try {
    for (const line of fs.readFileSync(path.join(reportsDir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line);
      if (!/^[0-9a-f]{40}$/.test(r.head) || now - Date.parse(r.at) > GATE_DAYS * 24 * HOUR) continue;
      out[r.head] = { at: r.at, since: out[r.head]?.since || r.at, code: r.code ?? null, ok: r.code === 0 && r.dirty === false && !r.baseRef };
    }
    return out;
  } catch {
    return null; // не прочитано — це «не знаємо», а не «не запускали»
  }
}

/** Остання ретроспектива: коли й скільки пропозицій. */
export function lastRetro(nightDir) {
  try {
    const dir = path.join(path.dirname(nightDir), 'retro');
    const name = fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d(-\d+)?\.json$/.test(f)).sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs).at(-1);
    const r = readJson(path.join(dir, name));
    return { date: r.date, clean: r.clean || null, proposals: r.proposals.map((p) => ({ title: p.title, label: p.label })) };
  } catch {
    return null;
  }
}

/** Записати поруч і перейменувати: сторінка читає файл щокілька секунд і не має побачити половину. */
function replaceFile(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let tries = 5; ; tries -= 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      // Windows не дає замінити файл, який саме читає браузер: мить почекати й повторити.
      if (tries > 1) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40); continue; }
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }
}

/** Перерахувати стан і покласти його поруч зі сторінкою. */
export function writeState({ dir, nightDir, reportsDir = null, integrator = false }, now = Date.now()) {
  // Спершу сторінка, потім стан: за ним відкрита вкладка перезавантажується — і має отримати вже нову.
  const page = fs.readFileSync(PAGE, 'utf8');
  const copy = path.join(dir, 'zavodyk.html');
  if (!fs.existsSync(copy) || fs.readFileSync(copy, 'utf8') !== page) replaceFile(copy, page);
  const size = () => { try { return fs.statSync(path.join(dir, 'events.jsonl')).size; } catch { return 0; } };
  let state;
  // Поки писали, інший процес міг додати подію — тоді ще раз, щоб не лишити старішого стану.
  for (let tries = 3; tries > 0; tries -= 1) {
    const before = size();
    state = { ...buildState(readEvents(dir), readReports(nightDir), now), retro: nightDir ? lastRetro(nightDir) : null, gates: reportsDir ? readGates(reportsDir, now) : null, integrator };
    // «<» екрануємо: назва задачі не має закрити тег сторінки.
    replaceFile(path.join(dir, 'stan.js'), `window.ZAVODYK = ${JSON.stringify(state).replace(/</g, '\\u003c')};\n`);
    if (size() === before) break;
  }
  return state;
}

/** Давні події прибираємо лише на початку зміни: тоді ніхто інший, найімовірніше, не пише. */
function trim(dir, now) {
  const all = readEvents(dir);
  const fresh = all.filter((e) => now - Date.parse(e.at) < KEEP_DAYS * 24 * HOUR);
  if (fresh.length < all.length) replaceFile(path.join(dir, 'events.jsonl'), fresh.map((e) => `${JSON.stringify(e)}\n`).join(''));
}

/** Створити теку журналу — лише поза git або там, де git її не бачить: репозиторій публічний. */
function makeDir(dir) {
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  try {
    git('rev-parse', '--show-toplevel');
  } catch {
    return; // не в репозиторії
  }
  try {
    git('check-ignore', '-q', path.join(dir, 'events.jsonl'));
  } catch {
    fs.rmdirSync(dir);
    throw new Error('тека журналу заводика лежить у репозиторії, але не в .gitignore');
  }
}

/** Записати подію й оновити сторінку. Ніколи не кидає помилки; повертає, чи вдалося. */
export function note(event, { paths = factoryPaths(), now = Date.now() } = {}) {
  if (!paths) return false;
  try {
    makeDir(paths.dir);
    if (event.kind === 'shift-start') trim(paths.dir, now);
    fs.appendFileSync(path.join(paths.dir, 'events.jsonl'), `${JSON.stringify({ at: new Date(now).toISOString(), ...event })}\n`);
    writeState(paths, now);
    return true;
  } catch {
    return false;
  }
}

/** Оновити сторінку без нової події (є новий звіт ретроспективи). Помилок не кидає, як і note. */
export function writeFactoryPage(paths = factoryPaths()) {
  try {
    makeDir(paths.dir);
    writeState(paths);
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const paths = factoryPaths();
  if (!paths) {
    console.log('Не вдалося: у конфігурації воріт (~/.ua-legislation-gate.json) немає поля «nightDir» з абсолютним шляхом');
    process.exitCode = 2;
  } else {
    try {
      makeDir(paths.dir);
      writeState(paths);
      console.log(path.join(paths.dir, 'zavodyk.html'));
    } catch (err) {
      console.log(`Не вдалося: ${err.message}`);
      process.exitCode = 2;
    }
  }
}
