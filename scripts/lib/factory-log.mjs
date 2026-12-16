// Бортовий журнал заводика: хто й над чим зараз працює. З нього живе сторінка «Заводик» (factory-page.html).
//
// Етапи позначають скрипти, а не модель: початок і кінець зміни — scripts/night.mjs, ворота — scripts/gate.mjs, роботу агентів —
// хук .claude/hooks/trace.mjs. Журнал лежить поза git, поруч зі звітами змін: <тека nightDir>/../zavodyk/ (або RADA_FACTORY_DIR).
//   events.jsonl — події; stan.js — готовий стан для сторінки; zavodyk.html — сама сторінка, її відкривають подвійним клацанням.
//
// Головне правило: журнал лише показує. Не вдалося записати — мовчимо: ні ворота, ні зміна, ні чужа сесія через нього не падають.
// Створити чи оновити сторінку вручну: node scripts/lib/factory-log.mjs — покаже, де вона лежить.
//
// У журналі — лише номери й назви задач, назви гілок, ролі, числа й час. Назв справ корпусу, цитат і шляхів тут немає.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PAGE = fileURLToPath(new URL('./factory-page.html', import.meta.url));
const KEEP_DAYS = 14;
const HOUR = 3600000;
/**
 * Крок без жодного сліду довше за це — обірвався (комп'ютер заснув, сесію закрито). Рахує це сама сторінка (markLost): після обриву нових
 * подій немає, тож і стану ніхто не перепише.
 */
export const SILENT_MS = 2 * HOUR;

/** Агенти, роботу яких показуємо, і етап задачі, якому вони відповідають. */
export const STAGE_OF = { architect: 'plan', implementer: 'code', reviewer: 'review' };

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/** Теки журналу й звітів — з тієї самої конфігурації, що й у воріт. null — заводика на цьому комп'ютері немає. */
export function factoryPaths(env = process.env) {
  if (env.RADA_FACTORY_DIR) return { dir: env.RADA_FACTORY_DIR, nightDir: env.RADA_FACTORY_REPORTS || null };
  try {
    const { nightDir } = readJson(env.RADA_GATE_CONFIG || path.join(os.homedir(), '.ua-legislation-gate.json'));
    return typeof nightDir === 'string' && path.isAbsolute(nightDir) ? { dir: path.join(path.dirname(nightDir), 'zavodyk'), nightDir } : null;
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

/**
 * Стан заводика з подій: поточна або остання зміна, крок кожної задачі, ворота, робота поза зміною.
 * Крок — { stage: plan|code|gate|review, start, end, ok, role, round }: ok — true, false або null (не відомо).
 */
export function buildState(events, reports = [], now = Date.now()) {
  const sorted = events.map((e, i) => ({ ...e, i, t: Date.parse(e.at) })).sort((a, b) => a.t - b.t || a.i - b.i);
  let shift = null;
  const outside = [];
  const steps = [];
  const open = (match) => steps.findLast((s) => !s.end && match(s));
  // Слід зміни — лише її власні події: чужа робота поруч не має «оживляти» зміну, яка обірвалася.
  const own = (e) => shift.tasks.some((t) => t.number === taskOf(e.branch) || t.steps.some((s) => s.id === e.id));
  for (const e of sorted) {
    if (shift && !shift.end && own(e)) shift.last = e.at;
    if (e.kind === 'shift-start') {
      shift = { start: e.at, last: e.at, end: null, scheduled: Boolean(e.scheduled), stopped: null, tasks: (e.tasks || []).map((t) => ({ number: t.number, title: t.title || '', result: null, pr: null, steps: [] })), skipped: e.skipped || [] };
    } else if (e.kind === 'shift-end' && shift && !shift.end) {
      shift.end = e.at;
      shift.stopped = e.stopped || null;
      for (const r of e.tasks || []) {
        let t = shift.tasks.find((x) => x.number === r.number);
        if (!t) shift.tasks.push((t = { number: r.number, title: r.title || '', steps: [] }));
        Object.assign(t, { result: r.result, pr: r.pr || null });
      }
    } else if (e.kind === 'agent-start' || e.kind === 'gate-start') {
      const number = taskOf(e.branch);
      const task = shift && !shift.end ? shift.tasks.find((t) => t.number === number) : null;
      const stage = e.kind === 'gate-start' ? 'gate' : STAGE_OF[e.role] || null;
      const step = { id: e.id, stage, role: e.role || null, branch: e.branch || null, task: number, start: e.at, end: null, ok: null, done: null, total: null };
      step.round = task ? task.steps.filter((s) => s.stage === stage).length + 1 : 1;
      steps.push(step);
      (task ? task.steps : outside).push(step);
    } else if (e.kind === 'gate-progress') {
      const s = open((x) => x.stage === 'gate' && x.id === e.id);
      if (s) Object.assign(s, { phase: e.phase, done: e.done ?? null, total: e.total ?? null, last: e.at });
    } else if (e.kind === 'agent-end' || e.kind === 'gate-end') {
      const s = open((x) => x.id === e.id);
      if (s) Object.assign(s, { end: e.at, ok: e.kind === 'gate-end' ? e.code === 0 : null, code: e.code ?? null });
    }
  }
  // Зміна скінчилася — її агенти й ворота теж, навіть якщо про кінець якогось не записано.
  if (shift?.end) for (const t of shift.tasks) for (const s of t.steps) s.end ||= shift.end;
  return {
    updated: new Date(now).toISOString(),
    silentMs: SILENT_MS,
    shift,
    outside: outside.filter((s) => now - Date.parse(s.end || s.last || s.start) < 12 * HOUR).slice(-8).reverse(),
    shifts: reports,
  };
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
export function writeState({ dir, nightDir }, now = Date.now()) {
  const state = buildState(readEvents(dir), readReports(nightDir), now);
  // «<» екрануємо: назва задачі не має закрити тег сторінки.
  replaceFile(path.join(dir, 'stan.js'), `window.ZAVODYK = ${JSON.stringify(state).replace(/</g, '\\u003c')};\n`);
  const page = fs.readFileSync(PAGE, 'utf8');
  const copy = path.join(dir, 'zavodyk.html');
  if (!fs.existsSync(copy) || fs.readFileSync(copy, 'utf8') !== page) replaceFile(copy, page);
  return state;
}

/** Давні події прибираємо лише на початку зміни: тоді ніхто інший, найімовірніше, не пише. */
function trim(dir, now) {
  const all = readEvents(dir);
  const fresh = all.filter((e) => now - Date.parse(e.at) < KEEP_DAYS * 24 * HOUR);
  if (fresh.length < all.length) replaceFile(path.join(dir, 'events.jsonl'), fresh.map((e) => `${JSON.stringify(e)}\n`).join(''));
}

/** Записати подію й оновити сторінку. Ніколи не кидає помилки; повертає, чи вдалося. */
export function note(event, { paths = factoryPaths(), now = Date.now() } = {}) {
  if (!paths) return false;
  try {
    fs.mkdirSync(paths.dir, { recursive: true });
    if (event.kind === 'shift-start') trim(paths.dir, now);
    fs.appendFileSync(path.join(paths.dir, 'events.jsonl'), `${JSON.stringify({ at: new Date(now).toISOString(), ...event })}\n`);
    writeState(paths, now);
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
    fs.mkdirSync(paths.dir, { recursive: true });
    writeState(paths);
    console.log(path.join(paths.dir, 'zavodyk.html'));
  }
}
