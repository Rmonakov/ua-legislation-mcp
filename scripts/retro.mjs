// Ретроспектива (навичка .claude/skills/retro): те, що має бути однозначним, — лічба й перевірка пропозицій. Висновки робить агент retro.
//
//   node scripts/retro.mjs numbers [--days N]   порахувати останні N днів (типово 7) проти попередніх N: <retroDir>/dani.json
//   node scripts/retro.mjs report <файл.json>   перевірити пропозиції агента, записати звіт у retroDir і показати його
//
// Код виходу: 0 — гаразд; 1 — пропозиції не доведено (сказано, що саме); 2 — не вдалося.
// retroDir — <nightDir>/../retro, поза git: у зауваженнях рецензента можуть бути подробиці, яким не місце в публічному репозиторії.
// Правила, за якими заводик судить сам себе (ворота, пороги, запобіжник, ролі), ретроспектива змінити не може — лише запропонувати:
// кому робити задачу, вирішує цей скрипт за переліком файлів, а не агент.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isProtected } from '../.claude/hooks/guard.mjs';
import { checkPrivateDir, loadGateConfig } from './gate.mjs';
import { FINDING_KINDS } from './night.mjs';
import { writeFactoryPage } from './lib/factory-log.mjs';

export const RETRO = {
  days: 7,
  maxProposals: 5,
  maxLength: { title: 90, what: 220 }, // довше обрізалося б у звіті на півслові
  repeatedIn: 2, // у стількох різних задачах те саме зауваження — уже не випадок
  clean: { shifts: 5, nights: 2, share: 60 }, // умови планувальника: docs/decisions/2026-12-16-zavodyk.md
};
/** Мітка задачі про ваду, яку ворота й рецензент пропустили: після неї лічба чистих змін починається знову. */
export const MISSED = 'пропустили-ворота';
const DAY = 86400000;
const KINDS = ['тест', 'інструкція', 'поріг', 'задача'];

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));

/** Звіти змін із назвою файлу — за нею на зміну посилаються докази. */
export function readShifts(nightDir) {
  return fs.readdirSync(nightDir).filter((f) => /^\d{4}-\d\d-\d\d(-\d+)?\.json$/.test(f)).map((f) => ({ shift: f.slice(0, -5), ...readJson(path.join(nightDir, f)) }))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** Години запуску — за поясом, записаним у самому звіті, а не цього комп'ютера. */
const atNight = (s) => Number(s.start.slice(11, 13)) < 6;

/** Зауваження за видами: скільки, у яких задачах, приклади. */
function findingsOf(shifts) {
  const out = new Map();
  for (const s of shifts) {
    for (const t of s.tasks) {
      for (const f of t.findings || []) {
        const k = out.get(f.kind) || { kind: f.kind, what: FINDING_KINDS[f.kind] || f.kind, count: 0, tasks: new Set(), examples: [] };
        k.count += 1;
        k.tasks.add(t.number);
        k.examples.push({ shift: s.shift, task: t.number, level: f.level, text: f.text });
        out.set(f.kind, k);
      }
    }
  }
  return [...out.values()].map((k) => ({ ...k, tasks: [...k.tasks] })).sort((a, b) => b.tasks.length - a.tasks.length || b.count - a.count);
}

/**
 * Числа за період і порівняння з попереднім таким самим періодом.
 * prs — PR цього репозиторію (number, state, headRefName, closedAt), null — GitHub не відповів; missed — задачі з міткою MISSED (number, title, createdAt).
 */
export function summarize({ shifts, prs, missed, now = Date.now(), days = RETRO.days }) {
  const within = (t, from, to) => Date.parse(t) >= from && Date.parse(t) < to;
  const since = now - days * DAY;
  const mine = shifts.filter((s) => within(s.start, since, now + 1));
  const earlier = shifts.filter((s) => within(s.start, since - days * DAY, since));
  const tasks = mine.flatMap((s) => s.tasks.map((t) => ({ ...t, shift: s.shift })));
  const count = (r) => tasks.filter((t) => t.result === r).length;
  const before = new Map(findingsOf(earlier).map((k) => [k.kind, k.tasks.length]));
  const findings = findingsOf(mine).map((k) => ({ ...k, tasksBefore: earlier.length ? before.get(k.kind) || 0 : null }));
  const spent = mine.map((s) => s.usage?.week).filter((w) => Number.isFinite(w?.before) && Number.isFinite(w?.after) && w.after >= w.before).reduce((n, w) => n + w.after - w.before, 0);

  // Чиста — зміна, після якої не знайшли пропущеної вади; без жодного PR вона нічого не доводить.
  const lastMissed = missed ? Math.max(0, ...missed.map((m) => Date.parse(m.createdAt))) : null;
  const clean = missed ? shifts.filter((s) => Date.parse(s.start) > lastMissed && s.tasks.some((t) => t.result === 'pr')) : null;
  return {
    from: new Date(since).toISOString(), to: new Date(now).toISOString(), days,
    shifts: { count: mine.length, names: mine.map((s) => s.shift), nights: mine.filter(atNight).length, stopped: mine.filter((s) => s.stopped).map((s) => ({ shift: s.shift, reason: s.stopped })) },
    tasks: { taken: tasks.length, pr: count('pr'), human: count('потрібна-людина'), question: count('питання'), unfinished: count('не-завершено'), share: tasks.length ? Math.round((100 * count('pr')) / tasks.length) : null, weekPercent: spent },
    notPassed: tasks.filter((t) => t.result !== 'pr').map((t) => ({ shift: t.shift, task: t.number, result: t.result, gate: t.gate, note: t.note || '' })),
    reworked: tasks.filter((t) => t.rounds > 0).map((t) => ({ shift: t.shift, task: t.number, rounds: t.rounds })),
    waited: mine.flatMap((s) => (s.skipped || []).map((x) => ({ shift: s.shift, task: x.number, reason: x.reason }))),
    // Зауваження записують не з першої зміни: «нічого не повторилося» без них нічого не означає.
    recorded: { tasks: tasks.filter((t) => Array.isArray(t.findings)).length, of: tasks.filter((t) => t.blocks !== null && t.blocks !== undefined).length },
    findings,
    repeated: findings.filter((k) => k.kind !== 'інше' && k.tasks.length >= RETRO.repeatedIn).map((k) => k.kind),
    rejected: prs ? prs.filter((p) => p.state === 'CLOSED' && /^night\/\d+-/.test(p.headRefName) && within(p.closedAt, since, now + 1)).map((p) => ({ pr: p.number, task: Number(p.headRefName.match(/\d+/)[0]) })) : null,
    missed: missed ? missed.filter((m) => within(m.createdAt, since, now + 1)).map((m) => ({ issue: m.number, title: m.title })) : null,
    clean: clean ? { shifts: clean.length, nights: clean.filter(atNight).length } : null,
  };
}

/** Чи є агентові про що думати. Ні — не запускаємо: ліміт дорожчий за ввічливе «все гаразд». */
export const worthAsking = (d) => Boolean(d.repeated.length || d.notPassed.length || d.rejected?.length || d.missed?.length || d.shifts.stopped.length);

/**
 * Що не так у пропозиціях агента. Пропозиція — { title, what, kind, files, metric, evidence: [{ shift, task } | { issue } | { pr }] }.
 * Доказ — лише те, що справді є в даних: те саме у двох різних задачах або один із трьох серйозних випадків:
 * вада, яку пропустили ворота (issue), PR, який власник відхилив (pr), зміна, що зупинилася (shift без task).
 */
export function proposalProblems(list, d) {
  if (!Array.isArray(list)) return ['має бути перелік пропозицій: []'];
  const out = [];
  if (list.length > RETRO.maxProposals) out.push(`пропозицій ${list.length}, а можна не більше ${RETRO.maxProposals}: лишіть найважливіші`);
  const known = new Set([...d.findings.flatMap((k) => k.examples), ...d.notPassed, ...d.reworked, ...d.waited].map((x) => `${x.shift}/${x.task}`));
  for (const s of d.shifts.stopped) known.add(`${s.shift}/`);
  list.forEach((p, n) => {
    const bad = (s) => out.push(`пропозиція ${n + 1}: ${s}`);
    for (const [k, max] of Object.entries(RETRO.maxLength)) {
      const size = String(p?.[k] || '').trim().length;
      if (!size) bad(`немає поля ${k}`);
      else if (size > max) bad(`${k} — ${size} знаків, а можна до ${max}: скажіть коротше`);
    }
    if (!KINDS.includes(p?.kind)) bad(`kind має бути одним із: ${KINDS.join(', ')}`);
    if (!Array.isArray(p?.files) || !p.files.length || p.files.some((f) => typeof f !== 'string' || !/^[\w.][\w./-]*$/.test(f) || f.includes('..'))) bad('files — які файли змінювати, шляхи від кореня репозиторію');
    if (p?.metric !== null && !(p?.metric in FINDING_KINDS)) bad(`metric — вид зауваження, якого має поменшати, або null: ${Object.keys(FINDING_KINDS).join(', ')}`);
    const proof = Array.isArray(p?.evidence) ? p.evidence : [];
    const seen = new Set();
    let strong = false;
    for (const e of proof) {
      if (e?.issue !== undefined) {
        if (d.missed?.some((m) => m.issue === e.issue)) strong = true;
        else bad(`задачі ${e.issue} немає серед пропущених воротами`);
      } else if (e?.pr !== undefined) {
        if (d.rejected?.some((r) => r.pr === e.pr)) strong = true;
        else bad(`PR ${e.pr} немає серед відхилених`);
      } else if (known.has(`${e?.shift}/${e?.task ?? ''}`)) {
        if (e.task === undefined || e.task === null) strong = true; // зміна стала — це вже не дрібниця
        else seen.add(e.task);
      } else bad(`доказу немає в даних: зміна ${e?.shift}, задача ${e?.task}`);
    }
    if (!strong && seen.size < RETRO.repeatedIn) bad(`замало доказів: потрібно щонайменше ${RETRO.repeatedIn} різні задачі, або вада, яку пропустили ворота, або відхилений PR`);
  });
  return out;
}

/** Хто робитиме: усе, чим заводик судить сам себе, — лише разом із власником. */
export const whoDoes = (p) => (p.kind === 'поріг' || p.kind === 'інструкція' || p.files.some((f) => isProtected(f)) ? 'зі-мною' : 'можна-вночі');

const line = (s, max) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max - 1)}…` : x; };
const ua = (iso) => iso.slice(0, 10).split('-').reverse().join('.');

/** Звіт для власника: до 15 рядків. */
export function reportText(list, d, date) {
  const { shifts, tasks, clean, recorded } = d;
  const need = RETRO.clean;
  const out = [`# Ретроспектива ${ua(date)} (за ${d.days} днів)`, ''];
  out.push(tasks.taken ? `Змін: ${shifts.count}, з них нічних ${shifts.nights}. До PR дійшло ${tasks.pr} з ${tasks.taken} задач (${tasks.share} %).` : `Змін: ${shifts.count}. Жодної задачі не взято.`);
  out.push(clean ? `Чистих змін поспіль: ${clean.shifts} з ${need.shifts}, нічних ${clean.nights} з ${need.nights}.` : 'Чистих змін не порахувати: GitHub не відповів.');
  for (const kind of d.repeated.slice(0, 3)) {
    const k = d.findings.find((x) => x.kind === kind);
    out.push(`Повторюється: ${k.what} — задач ${k.tasks.length}${k.tasksBefore === null ? '' : ` (попереднього разу ${k.tasksBefore})`}.`);
  }
  if (recorded.tasks < recorded.of) out.push(`Зауваження рецензента записано лише для ${recorded.tasks} з ${recorded.of} задач: решту повторень не видно.`);
  out.push('');
  if (!list.length) out.push(worthAsking(d) ? 'Пропозицій немає: доказів замало.' : recorded.of && !recorded.tasks ? 'Пропозицій немає: ще немає з чого вчитися.' : 'Пропозицій немає: нічого не повторилося.');
  list.forEach((p, n) => {
    const proof = p.evidence.map((e) => (e.issue ? `вада №${e.issue}` : e.pr ? `відхилений PR №${e.pr}` : e.task ? `№${e.task}` : `зміна ${e.shift}`));
    out.push(`${n + 1}. ${line(p.title, RETRO.maxLength.title)}. ${line(p.what, RETRO.maxLength.what)} Доказ: ${[...new Set(proof)].join(', ')}. ${whoDoes(p) === 'зі-мною' ? 'Робити разом із вами.' : 'Заводик зробить сам.'}`);
  });
  if (list.length) out.push('', 'Обговорити й погодити — новий чат: /strateg');
  return `${out.join('\n')}\n`;
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function dirs() {
  const { nightDir } = loadGateConfig();
  if (typeof nightDir !== 'string' || !path.isAbsolute(nightDir)) throw new Error('у конфігурації поле «nightDir» має бути абсолютним шляхом');
  const retroDir = path.join(path.dirname(nightDir), 'retro');
  checkPrivateDir('retro', retroDir);
  return { nightDir, retroDir };
}

function numbers(args) {
  const i = args.indexOf('--days');
  const days = i < 0 ? RETRO.days : Number(args[i + 1]);
  if (!Number.isInteger(days) || days < 1 || days > 90 || args.length !== (i < 0 ? 0 : 2)) throw new Error('numbers: є лише --days <1–90>');
  const { nightDir, retroDir } = dirs();
  const gh = (...a) => {
    try {
      return JSON.parse(execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }));
    } catch {
      return null; // без GitHub рахуємо решту і кажемо, чого не знаємо
    }
  };
  const prs = gh('pr', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,state,headRefName,closedAt');
  const missed = gh('issue', 'list', '--state', 'all', '--label', MISSED, '--limit', '200', '--json', 'number,title,createdAt');
  const d = summarize({ shifts: readShifts(nightDir), prs, missed, days });
  const file = path.join(retroDir, 'dani.json');
  fs.writeFileSync(file, `${JSON.stringify(d, null, 2)}\n`);
  console.log(`Змін: ${d.shifts.count}; задач: ${d.tasks.taken}, до PR — ${d.tasks.pr}; видів зауважень, що повторюються: ${d.repeated.length}.${prs && missed ? '' : ' GitHub не відповів: відхилених PR і пропущених вад не враховано.'}`);
  console.log(`Дані: ${file}`);
  console.log(worthAsking(d) ? 'Агент потрібен: так' : 'Агент потрібен: ні — пропозицій не буде, одразу report із порожнім переліком []');
  return 0;
}

function report(file) {
  const { retroDir } = dirs();
  const d = readJson(path.join(retroDir, 'dani.json'));
  const list = readJson(file);
  const problems = proposalProblems(list, d);
  if (problems.length) {
    console.log(`Звіт не записано:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    return 1;
  }
  const date = localDate();
  const text = reportText(list, d, date);
  let name = date;
  for (let n = 2; fs.existsSync(path.join(retroDir, `${name}.json`)); n += 1) name = `${date}-${n}`;
  fs.writeFileSync(path.join(retroDir, `${name}.json`), `${JSON.stringify({ date, days: d.days, clean: d.clean, proposals: list.map((p) => ({ ...p, label: whoDoes(p) })) }, null, 2)}\n`, { flag: 'wx' });
  fs.writeFileSync(path.join(retroDir, `${name}.md`), text, { flag: 'wx' });
  writeFactoryPage();
  console.log(text);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === 'numbers') process.exitCode = numbers(args);
    else if (cmd === 'report' && args.length === 1) process.exitCode = report(args[0]);
    else throw new Error('команди: numbers [--days N] | report <файл.json>');
  } catch (err) {
    console.log(`Не вдалося: ${String(err?.message || err).trim()}`);
    process.exitCode = 2;
  }
}
