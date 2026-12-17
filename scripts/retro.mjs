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
import { checkPrivateDir, loadGateConfig } from './gate.mjs';
import { FINDING_KINDS, humanOnly } from './night.mjs';
import { writeFactoryPage } from './lib/factory-log.mjs';

export const RETRO = {
  days: 7,
  maxProposals: 5,
  maxLength: { title: 90, what: 220 }, // довше обрізалося б у звіті на півслові
  repeatedIn: 2, // у стількох різних задачах те саме зауваження — уже не випадок
  clean: { shifts: 5, nights: 2, share: 60 }, // чиста зміна — з docs/decisions/2026-12-16-zavodyk.md; етап 2б почато раніше за цю умову (рішення 17.12.2026), лічба лишилася мірою якості
};
/** Мітка задачі про ваду, яку ворота й рецензент пропустили: після неї лічба чистих змін починається знову. */
export const MISSED = 'пропустили-ворота';
const DAY = 86400000;
const KINDS = ['тест', 'інструкція', 'поріг', 'задача'];
/** Буденна зупинка: комп'ютер спав, скінчився ліміт, власник ще не відповів. Це не вада, і висновків із неї не роблять. */
const ORDINARY = /^ніч пропущено|ліміт[^.;]*підписки|^ліміт|чекають на «злий»/i;

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));

/** Звіти змін із назвою файлу — за нею на зміну посилаються докази. */
export function readShifts(nightDir) {
  return fs.readdirSync(nightDir).filter((f) => /^\d{4}-\d\d-\d\d(-\d+)?\.json$/.test(f)).map((f) => ({ shift: f.slice(0, -5), ...readJson(path.join(nightDir, f)) }))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** Нічна — за київським часом, хоч як записано початок (із «Z» чи «+02:00»). */
const atNight = (s) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' }).format(new Date(s.start))) < 6;
const prOf = (t) => Number(String(t.pr || '').match(/\/pull\/(\d+)$/)?.[1]) || null;

/** Зауваження за видами: скільки, у яких задачах, приклади. «Поза задачею» — давні вади коду, а не те, як працює заводик. */
function findingsOf(shifts) {
  const out = new Map();
  for (const s of shifts) {
    for (const t of s.tasks) {
      for (const f of (t.findings || []).filter((x) => x.level !== 'поза-задачею')) {
        const k = out.get(f.kind) || { kind: f.kind, what: FINDING_KINDS[f.kind] || f.kind, count: 0, tasks: new Set(), examples: [] };
        k.count += 1;
        k.tasks.add(t.number);
        k.examples.push({ shift: s.shift, task: t.number, level: f.level, text: f.text });
        out.set(f.kind, k);
      }
    }
  }
  return [...out.values()].map((k) => ({ ...k, tasks: [...k.tasks] }));
}

/** Скільки перевірених рецензентом задач мають записані зауваження. Без цього «не повторилося» нічого не означає. */
function recordedIn(shifts) {
  const reviewed = shifts.flatMap((s) => s.tasks).filter((t) => t.blocks !== null && t.blocks !== undefined);
  return { tasks: reviewed.filter((t) => Array.isArray(t.findings)).length, of: reviewed.length };
}
const complete = (r) => r.of > 0 && r.tasks === r.of;

/**
 * Числа за період і порівняння з попереднім таким самим періодом. Чого не знаємо — null, а не 0.
 * prs — PR цього репозиторію (number, state, headRefName, closedAt, isCrossRepository), null — GitHub не відповів; missed — задачі з міткою MISSED
 * (number, title, createdAt), null — не відповів або мітки ще немає; past — попередні звіти ретроспективи.
 */
export function summarize({ shifts, prs, missed, past = [], now = Date.now(), days = RETRO.days }) {
  const within = (t, from, to) => Date.parse(t) >= from && Date.parse(t) < to;
  const since = now - days * DAY;
  const worked = shifts.filter((s) => s.tasks.length || !ORDINARY.test(s.stopped || '')); // пропущена ніч — не зміна
  const mine = worked.filter((s) => within(s.start, since, now + 1));
  const earlier = worked.filter((s) => within(s.start, since - days * DAY, since));
  const tries = mine.flatMap((s) => s.tasks.map((t) => ({ ...t, shift: s.shift })));
  // Та сама задача могла братися двічі: рахуємо задачі, а не спроби; остання спроба — те, чим скінчилося.
  const tasks = [...new Map(tries.map((t) => [t.number, t])).values()].map((t) => (tries.some((x) => x.number === t.number && x.result === 'pr') ? { ...t, result: 'pr' } : t));
  const count = (r) => tasks.filter((t) => t.result === r).length;

  const recorded = recordedIn(mine);
  const before = findingsOf(earlier);
  const knownBefore = complete(recordedIn(earlier));
  const findings = findingsOf(mine).map((k) => {
    const was = before.find((x) => x.kind === k.kind);
    return { ...k, tasksBefore: knownBefore ? was?.tasks.length || 0 : null, examplesBefore: was?.examples || [] };
  }).sort((a, b) => b.tasks.length - a.tasks.length || b.count - a.count);
  const repeats = (k) => k.kind !== 'інше' && new Set([...k.tasks, ...k.examplesBefore.map((x) => x.task)]).size >= RETRO.repeatedIn;
  const spent = mine.map((s) => s.usage?.week).filter((w) => Number.isFinite(w?.before) && Number.isFinite(w?.after) && w.after >= w.before).reduce((n, w) => n + w.after - w.before, 0);

  // Без пропущених вад — зміна, усі PR якої злито (відхилений — уже не «чисто») і після якої ніхто не записав вади, пропущеної воротами.
  const state = new Map((prs || []).map((p) => [p.number, p.state]));
  const lastMissed = Math.max(0, ...(missed || []).map((m) => Date.parse(m.createdAt)));
  const decided = (s) => s.tasks.filter((t) => t.result === 'pr').every((t) => !['OPEN', 'CLOSED'].includes(state.get(prOf(t))));
  const good = worked.filter((s) => Date.parse(s.start) > lastMissed && s.tasks.some((t) => t.result === 'pr') && decided(s));
  // Чи допомогло: вид, якого мало поменшати після минулої пропозиції. Порівнюємо лише однакові періоди, і лише коли тоді було записано все.
  const tasksNow = (kind) => findings.find((k) => k.kind === kind)?.tasks.length || 0;
  const followUp = past.filter((r) => r.days === days && within(r.date, now - 60 * DAY, since + DAY)).flatMap((r) => r.proposals.filter((p) => p.metric && Number.isInteger(r.counts?.[p.metric]))
    .map((p) => ({ date: r.date, title: p.title, metric: p.metric, then: r.counts[p.metric], now: complete(recorded) ? tasksNow(p.metric) : null })));
  return {
    from: new Date(since).toISOString(), to: new Date(now).toISOString(), days,
    shifts: { count: mine.length, names: mine.map((s) => s.shift), nights: mine.filter(atNight).length, stopped: mine.filter((s) => s.stopped && !ORDINARY.test(s.stopped)).map((s) => ({ shift: s.shift, reason: s.stopped })) },
    tasks: { taken: tasks.length, tries: tries.length, pr: count('pr'), human: count('потрібна-людина'), question: count('питання'), unfinished: count('не-завершено'), share: tasks.length ? Math.round((100 * count('pr')) / tasks.length) : null, weekPercent: spent },
    notPassed: tries.filter((t) => t.result !== 'pr').map((t) => ({ shift: t.shift, task: t.number, result: t.result, gate: t.gate, note: t.note || '' })),
    reworked: tries.filter((t) => t.rounds > 0).map((t) => ({ shift: t.shift, task: t.number, rounds: t.rounds })),
    waited: mine.flatMap((s) => (s.skipped || []).map((x) => ({ shift: s.shift, task: x.number, reason: x.reason }))),
    recorded,
    findings,
    repeated: findings.filter(repeats).map((k) => k.kind),
    rejected: prs ? prs.filter((p) => p.state === 'CLOSED' && !p.isCrossRepository && /^night\/\d+-/.test(p.headRefName) && within(p.closedAt, since, now + 1)).map((p) => ({ pr: p.number, task: Number(p.headRefName.match(/\d+/)[0]) })) : null,
    missed: missed ? missed.filter((m) => within(m.createdAt, since, now + 1)).map((m) => ({ issue: m.number, title: m.title })) : null,
    clean: missed && prs ? { shifts: good.length, nights: good.filter(atNight).length } : null,
    followUp,
  };
}

/** Чого не знаємо: поки цей перелік не порожній, «нічого не повторилося» казати не можна. */
export function unknowns(d) {
  return [
    !d.tasks.taken && 'не взято жодної задачі',
    d.tasks.taken && !d.recorded.of && 'рецензент жодної задачі не перевіряв',
    d.recorded.tasks < d.recorded.of && `зауваження рецензента записано для ${d.recorded.tasks} з ${d.recorded.of} задач`,
    !d.rejected && 'GitHub не сказав, що відхилено',
    !d.missed && 'немає відповіді, чи були пропущені вади',
  ].filter(Boolean);
}

/** Чи є агентові про що думати. Ні — не запускаємо: ліміт дорожчий за ввічливе «все гаразд». */
export const worthAsking = (d) => Boolean(d.repeated.length || d.notPassed.length || d.rejected?.length || d.missed?.length || d.shifts.stopped.length);

/**
 * Що не так у пропозиціях агента. Пропозиція — { title, what, kind, files, metric, evidence: [{ shift, task } | { issue } | { pr } | { shift }] }.
 * Доказ — лише те, що справді є в даних. Є metric — дві різні задачі із зауваженням саме цього виду; немає — дві задачі з того самого переліку
 * (не дійшли, перероблялися, чекали). Або один серйозний випадок: вада, яку пропустили ворота (issue), PR, який власник відхилив (pr),
 * зміна, що стала (shift без task).
 */
export function proposalProblems(list, d) {
  if (!Array.isArray(list)) return ['має бути перелік пропозицій: []'];
  const out = [];
  if (list.length > RETRO.maxProposals) out.push(`пропозицій ${list.length}, а можна не більше ${RETRO.maxProposals}: лишіть найважливіші`);
  const keys = (xs) => new Set(xs.map((x) => `${x.shift}/${x.task}`));
  list.forEach((p, n) => {
    const bad = (s) => out.push(`пропозиція ${n + 1}: ${s}`);
    for (const [k, max] of Object.entries(RETRO.maxLength)) {
      const size = String(p?.[k] || '').trim().length;
      if (!size) bad(`немає поля ${k}`);
      else if (size > max) bad(`${k} — ${size} знаків, а можна до ${max}: скажіть коротше`);
    }
    if (!KINDS.includes(p?.kind)) bad(`kind має бути одним із: ${KINDS.join(', ')}`);
    const isFile = (f) => typeof f === 'string' && /^[\w.][\w./-]*$/.test(f) && !/(^|\/)\.{1,2}(\/|$)/.test(f) && (/[\w-]\.\w+$/.test(f) || /(^|\/)\.gitignore$/.test(f));
    if (!Array.isArray(p?.files) || !p.files.length || !p.files.every(isFile)) bad('files — які саме файли змінювати (не теки), шляхи від кореня репозиторію');
    const known = p?.metric !== null && Object.hasOwn(FINDING_KINDS, p?.metric ?? '');
    if (p?.metric !== null && !known) bad(`metric — вид зауваження, якого має поменшати, або null: ${Object.keys(FINDING_KINDS).join(', ')}`);
    if (p?.metric === 'інше') bad('metric «інше» — це різні вади, а не та сама: назвіть вид або null');
    const kind = known ? d.findings.find((k) => k.kind === p.metric) : null;
    const lists = known ? [keys([...(kind?.examples || []), ...(kind?.examplesBefore || [])])] : [keys(d.notPassed), keys(d.reworked), keys(d.waited)];
    const proof = Array.isArray(p?.evidence) ? p.evidence : [];
    let strong = false;
    const pairs = [];
    for (const e of proof) {
      if (e?.issue !== undefined) {
        if (d.missed?.some((m) => m.issue === e.issue)) strong = true;
        else bad(`задачі ${e.issue} немає серед пропущених воротами`);
      } else if (e?.pr !== undefined) {
        if (d.rejected?.some((r) => r.pr === e.pr)) strong = true;
        else bad(`PR ${e.pr} немає серед відхилених`);
      } else if (e?.task === undefined || e.task === null) {
        if (d.shifts.stopped.some((s) => s.shift === e?.shift)) strong = true;
        else bad(`зміна ${e?.shift} не зупинялася через ваду`);
      } else if (!Number.isInteger(e.task) || !lists.some((l) => l.has(`${e.shift}/${e.task}`))) {
        bad(`доказу немає в даних: зміна ${e.shift}, задача ${e.task}${known ? ` — там немає зауваження «${p.metric}»` : ''}`);
      } else pairs.push(e);
    }
    const inOne = Math.max(0, ...lists.map((l) => new Set(pairs.filter((e) => l.has(`${e.shift}/${e.task}`)).map((e) => e.task)).size));
    if (!strong && inOne < RETRO.repeatedIn) bad(`замало доказів: потрібно щонайменше ${RETRO.repeatedIn} різні задачі з тим самим, або вада, яку пропустили ворота, або відхилений PR`);
  });
  return out;
}

/** Хто робитиме: усе, чим заводик судить сам себе, — лише разом із власником. */
export const whoDoes = (p) => (p.kind === 'поріг' || p.kind === 'інструкція' || p.files.some(humanOnly) ? 'зі-мною' : 'можна-вночі');

const line = (s, max) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max - 1)}…` : x; };
const ua = (iso) => iso.slice(0, 10).split('-').reverse().join('.');

/** Звіт для власника: до 15 рядків. */
export function reportText(list, d, date) {
  const { shifts, tasks, clean } = d;
  const need = RETRO.clean;
  const out = [`# Ретроспектива ${ua(date)} (за ${d.days} днів)`, ''];
  out.push(tasks.taken ? `Змін: ${shifts.count}, з них нічних ${shifts.nights}. До PR дійшло ${tasks.pr} з ${tasks.taken} задач (${tasks.share} %)${tasks.tries > tasks.taken ? `, спроб ${tasks.tries}` : ''}.` : `Змін: ${shifts.count}. Жодної задачі не взято.`);
  out.push(clean ? `Поспіль без записаних пропущених вад: змін ${clean.shifts} з ${need.shifts}, нічних ${clean.nights} з ${need.nights} (лише ті, усі PR яких злито).` : `Чистих змін не порахувати: GitHub не відповів або там немає мітки «${MISSED}».`);
  for (const kind of d.repeated.slice(0, 3)) {
    const k = d.findings.find((x) => x.kind === kind);
    out.push(`Повторюється: ${k.what} — задач ${k.tasks.length}${k.tasksBefore === null ? '' : ` (попередні ${d.days} днів — ${k.tasksBefore})`}.`);
  }
  for (const x of d.followUp.slice(-2)) out.push(`Після пропозиції ${ua(x.date)} «${line(x.title, 60)}»: задач із цією вадою було ${x.then}, ${x.now === null ? 'скільки тепер — не видно' : `стало ${x.now}`} (чи її виконано — знає архітектор).`);
  const dark = unknowns(d);
  if (dark.length) out.push(`Чого не видно: ${dark.join('; ')}.`);
  out.push('');
  if (!list.length) out.push(worthAsking(d) ? 'Пропозицій немає: доказів замало.' : dark.length ? 'Пропозицій немає, але й «нічого не повторилося» сказати не можна.' : 'Пропозицій немає: нічого не повторилося.');
  list.forEach((p, n) => {
    const proof = p.evidence.map((e) => (e.issue ? `вада №${e.issue}` : e.pr ? `відхилений PR №${e.pr}` : e.task ? `№${e.task}` : `зміна ${e.shift}`));
    out.push(`${n + 1}. ${line(p.title, RETRO.maxLength.title)}. ${line(p.what, RETRO.maxLength.what)} Доказ: ${[...new Set(proof)].join(', ')}. ${whoDoes(p) === 'зі-мною' ? 'Робити разом із вами.' : 'Заводик зробить сам.'}`);
  });
  if (list.length) out.push('', 'Обговорити й погодити — у чаті архітектора (/arkhitektor)');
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
  const prs = gh('pr', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,state,headRefName,closedAt,isCrossRepository');
  // Мітки ще немає — GitHub відповість порожнім переліком, а це не «вад не було».
  const marked = gh('label', 'list', '--limit', '200', '--json', 'name')?.some((l) => l.name === MISSED);
  const missed = marked ? gh('issue', 'list', '--state', 'all', '--label', MISSED, '--limit', '200', '--json', 'number,title,createdAt') : null;
  const past = fs.readdirSync(retroDir).filter((f) => /^\d{4}-\d\d-\d\d(-\d+)?\.json$/.test(f)).map((f) => readJson(path.join(retroDir, f)));
  const d = summarize({ shifts: readShifts(nightDir), prs, missed, past, days });
  const file = path.join(retroDir, 'dani.json');
  fs.writeFileSync(file, `${JSON.stringify(d, null, 2)}\n`);
  console.log(`Змін: ${d.shifts.count}; задач: ${d.tasks.taken}, до PR — ${d.tasks.pr}; видів зауважень, що повторюються: ${d.repeated.length}.`);
  const dark = unknowns(d);
  if (dark.length) console.log(`Чого не видно: ${dark.join('; ')}.`);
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
  fs.writeFileSync(path.join(retroDir, `${name}.json`), `${JSON.stringify({ date, days: d.days, clean: d.clean, counts: complete(d.recorded) ? Object.fromEntries(Object.keys(FINDING_KINDS).map((k) => [k, d.findings.find((x) => x.kind === k)?.tasks.length || 0])) : null, proposals: list.map((p) => ({ ...p, label: whoDoes(p) })) }, null, 2)}\n`, { flag: 'wx' });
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
