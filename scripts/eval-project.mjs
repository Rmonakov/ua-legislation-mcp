#!/usr/bin/env node
// Замір: чи не губить «перевірити проєкт» (check_project) знахідок окремих інструментів — check_amendments, check_references,
// check_amendment_effects — і чи не пише «Без зауважень» там, де вони мають зауваження. До порталу НЕ звертається: перелік документів,
// довідники, зв'язки, картки й тексти — лише з кешу сервера, як scripts/eval-amendments.mjs. У ворота не ввімкнено: це вирішує власник.
//
//   node scripts/eval-project.mjs [--cases <список.json>] [--src <тека з кодом>] [--jobs 1–8] [--out <звіт.md>]
//
// Без --cases — список справ воріт (~/.ua-legislation-gate.json або RADA_GATE_CONFIG); береться поле "amendments": текст проєкту й
// порівняльна таблиця (формат — у scripts/lib/offline.mjs). На кожній справі — check_project і кожен із трьох інструментів окремо, на
// тому самому тексті й таблиці, як їх викликає сервер (src/server.js): без ліміту часу, з типовими межами перегляду пов'язаних актів.
// У stdout — лише частки, без розмірів корпусу прикладів (їх публічно не наводимо): цей вивід можна класти в PR. Числа й приклади
// (уривки справ) — у звіті поза git: --out або тека звітів воріт.
// Код виходу: 0 — нічого не загублено й суперечностей немає; 1 — є; 2 — не вдалося перевірити.
//
// Для програм: node scripts/eval-project.mjs --json --cases <список.json> [--src <тека>] [--shard 1/3] — один JSON у stdout, з уривками
// справ, тож зберігайте його поза репозиторієм.
//
// Знахідка — те, на що окремий інструмент звертає увагу людини (зауваження, помилка, «не перевірено», застереження). Вона є у звіті
// check_project, коли про те саме є пункт у «Виправити» чи «Перевірити самостійно» (та сама зміна; той самий рядок і акт; той самий
// рядок таблиці; той самий акт у пункті того самого виду) або, для посилань на сам проєкт і згадок інших проєктів, — рядок наприкінці
// звіту. Що звіт свідомо зводить за власними правилами, рахується окремо — «зведено», з назвою правила (EXPLAINED).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, openForCases, openLinks, option, readCases, readInput, rememberCards, shorten as short } from './lib/offline.mjs';

export const TOOLS = ['check_amendments', 'check_references', 'check_amendment_effects'];
const [AM, RF, EF] = TOOLS;
/** Стан акта, з яким «Без зауважень» можливе (src/check-project.js, IN_FORCE): чинний або дію відновлено. */
const IN_FORCE = ['Чинний', 'Дію відновлено'];
const SHOW = 10;

// ─── Що є у звіті ─────────────────────────────────────────────────────────

/**
 * Знахідки, яких звіт не називає, але свідомо зводить за власним правилом (src/check-project.js). Кожне правило — точне: решта не
 * названого — втрата. Аргументи: знахідка, звіт (projectView), відповіді окремих інструментів.
 */
export const EXPLAINED = [
  {
    // «Посилання на нові елементи, які додає сам проєкт» — у «Без зауважень»: у чинній редакції елемента немає, але проєкт його додає.
    rule: 'новий елемент, який додає сам проєкт («Без зауважень»)',
    test: (f, v) => f.remark === 'element-missing' && v.clean.text.some((t) => t.startsWith('Посилання на нові елементи') && t.includes(`(рядок ${f.line})`)),
  },
  {
    // Елемент, згаданий у самій зміні («у пункті 3 слова … замінити …»), перевірка посилань не змогла визначити, а перевірка зміни знайшла:
    // звіт називає зміну в «Без зауважень» і посилання окремо не повторює. Той самий рядок і акт — наближення до правила звіту (та сама ціль).
    rule: 'елемент знайдено, коли перевіряли саму зміну («Без зауважень»)',
    test: (f, v, s) => f.remark === 'element-unchecked' && s.amendments.items.some((x) => x.line === f.line && x.nreg === f.nreg && x.status === 'ok' && v.clean.changes.includes(x.n)),
  },
  {
    // Акт є лише в порівняльній таблиці: змін до нього проєкт не вносить, тож з майбутніми редакціями порівнювати нічого
    // (check_amendments каже «є ще пізніші редакції», бо їх понад п'ять, але й перші п'ять ні з чим не порівнював).
    rule: 'майбутні редакції акта, якого проєкт не змінює (він лише в таблиці)',
    test: (f, v, s) => f.what === 'майбутню редакцію не порівняно' && ![...s.amendments.items, ...s.amendments.unrecognized].some((x) => x.nreg === f.nreg),
  },
];

/**
 * Зауваження check_references до згадки (reportView: issues, elements, via) → [вид, текст]. Вид визначає, яким пунктом звіту його названо.
 */
export function mentionRemarks(x) {
  const out = x.issues.map((i) => {
    if (/^елемент «.+» — перевірте лічбу/u.test(i)) return ['recount', i];
    if (/^елемент «.+» (?:не перевірено|— перевірено перші)/u.test(i)) return ['element-unchecked', i];
    if (/^елемент «/u.test(i)) return ['element-missing', i];
    if (/^(?:не вдалося перевірити|на дату перевірки)/u.test(i)) return ['unavailable', i];
    if (/^у базі немає відомостей/u.test(i)) return ['registration', i];
    return ['act', i];
  });
  // Що видно лише в колонці елементів, без окремого зауваження.
  if (/\(примітка бази/u.test(x.elements)) out.push(['suspended', x.elements]);
  if (/додатки в посиланнях сервер не шукає/u.test(x.elements)) out.push(['element-unchecked', x.elements]);
  if (/: (?:не перевірено|не вдалося перевірити|на дату акта ще не було)(?:;|$)/u.test(x.elements) && !out.some(([k]) => k.startsWith('element') || k === 'unavailable')) {
    out.push(['element-unchecked', x.elements]);
  }
  if (x.via === 'alias' || x.via === 'context') out.push(['alias', 'акт визначено за скороченою назвою чи контекстом']);
  return out;
}

/** Якого виду пункт називає зауваження до згадки (src/check-project.js, розділ «5. Посилання на акти»). */
const REMARK_NOTE = {
  // «Виправити» про посилання на акт (стан, назва, вид, реквізити) або «Зауваження до згаданих актів», «Чинність акта».
  act: (x, kind) => Boolean(x.references) || kind('other', 'status')(x),
  registration: (x, kind) => kind('registration')(x),
  unavailable: (x, kind, unavailable) => unavailable(x),
  recount: (x, kind) => kind('recount', 'check_element')(x),
  suspended: (x, kind) => kind('suspended')(x),
  alias: (x, kind) => kind('alias')(x),
  // Елемента немає: «Виправити» про посилання, «Посилання, які сервер не перевірив» або пункт про зміну того самого елемента.
  'element-missing': (x, kind) => Boolean(x.references) || kind('elements')(x) || Boolean(x.changes?.length),
  'element-unchecked': (x, kind, unavailable) => kind('elements')(x) || unavailable(x) || Boolean(x.changes?.length),
};

/**
 * Знахідки окремих інструментів і чи є кожна у звіті check_project; записи «Без зауважень» і чи не суперечать вони окремим інструментам.
 * v — projectView; s — відповіді окремих інструментів: {amendments, references, effects} (reportView, reportView, effectsView)
 * і notApplied — рядки таблиці, до яких не внесено змін (їх немає в reportView).
 * @returns {{findings, lost, explained, conflicts, stray, cleanEntries}} — lost і explained — підмножини findings.
 */
export function projectLosses(v, s) {
  const A = s.amendments;
  const R = s.references;
  const E = s.effects;
  // Знахідка є у звіті, коли про те саме є пункт: та сама зміна, той самий рядок і акт, той самий вид пункту. Не досить, щоб акт
  // чи рядок просто трапився в будь-якому пункті: тоді зникнення цілого розділу могло б лишитися непоміченим.
  const notes = [...v.fix.map((x) => ['fix', x]), ...v.self.map((x) => ['self', x])];
  const where = (f) => notes.find(([, x]) => f(x))?.[0] || null;
  const has = (x, k, value) => (x[k] || []).includes(value);
  const kind = (...kinds) => (x) => kinds.includes(x.kind);
  const UNAVAILABLE = kind('time', 'error', 'date'); // «Не перевірено»: акта не отримано чи не було на дату
  const byChange = (n) => where((x) => has(x, 'changes', n));
  const byTable = (l) => where((x) => has(x, 'tableLines', l));
  const byAct = (nreg, about) => where((x) => has(x, 'acts', nreg) && about(x));
  const byLine = (l, about) => where((x) => has(x, 'lines', l) && about(x));
  const tableNote = (nreg = null) => where((x) => x.kind === 'table' && (!nreg || has(x, 'acts', nreg)));
  const sameHit = (h) => (y) => y.nreg === h.nreg && y.where === h.where && y.snippet === h.snippet;

  const findings = [];
  const find = (tool, what, at, place) => findings.push({ tool, what, ...at, place });

  // check_amendments: зміни, акти, таблиця.
  const items = [...A.items, ...A.unrecognized];
  for (const it of items) {
    const why = it.status !== 'ok' ? it.label : it.problems[0] || (it.future.length ? `майбутня редакція: ${it.future[0]}` : null);
    if (why) find(AM, 'зміна', { n: it.n, line: it.line, nreg: it.nreg, note: short(why, 200) }, byChange(it.n));
  }
  for (const a of A.acts) {
    if (a.error || a.skipped) find(AM, 'акт не перевірено', { nreg: a.nreg, note: short(a.error || 'не встигли', 200) }, byAct(a.nreg, UNAVAILABLE));
    // Зауваження до акта — рядком «Виправити» про посилання на нього або «Зауваження до згаданих актів».
    for (const issue of a.issues) find(AM, 'зауваження до акта', { nreg: a.nreg, note: short(issue, 200) }, byAct(a.nreg, (x) => x.references || kind('other', 'registration', 'status')(x)));
    if (a.status && !IN_FORCE.includes(a.status)) find(AM, 'зауваження до акта', { nreg: a.nreg, note: a.status }, byAct(a.nreg, (x) => x.references || kind('status')(x)));
    for (const f of a.future.filter((x) => x.more || x.error)) find(AM, 'майбутню редакцію не порівняно', { nreg: a.nreg, note: short(f.error || `ще ${f.more}`, 200) }, byAct(a.nreg, kind('future')));
  }
  const T = A.table;
  if (T) {
    for (const b of T.blocks) {
      if (b.error) find(AM, 'частину таблиці не звірено', { tableLine: b.line, nreg: b.nreg, note: short(b.error, 200) }, byTable(b.line));
      for (const x of b.items) find(AM, 'рядок таблиці', { tableLine: x.line, nreg: b.nreg, note: x.status }, byTable(x.line));
      if (!b.error && !b.checked) find(AM, 'частину таблиці не звірено', { tableLine: b.line, nreg: b.nreg, note: 'під назвою акта немає положень' }, byTable(b.line));
      if (b.noColumns || b.implicit) find(AM, 'звірка таблиці приблизна', { tableLine: b.line, nreg: b.nreg, note: b.noColumns ? 'без колонок' : 'назви акта немає' }, byTable(b.line) || tableNote(b.nreg));
    }
    for (const l of s.notApplied || []) find(AM, 'рядок таблиці', { tableLine: l, note: 'not_applied' }, byTable(l));
    for (const u of T.unresolved) find(AM, 'частину таблиці не звірено', { tableLine: u.line, note: short(u.reason, 200) }, byTable(u.line));
    if (T.wide) find(AM, 'частину таблиці не звірено', { note: 'рядки з кількома колонками' }, tableNote());
    if (T.orphans) find(AM, 'частину таблиці не звірено', { note: 'абзаци до першої назви акта' }, tableNote());
    if (!T.blocks.length && !T.unresolved.length) find(AM, 'частину таблиці не звірено', { note: 'назви акта немає' }, tableNote());
  }

  // check_references: згадки, елементи, цитати, акти. Кожне зауваження до згадки — окрема знахідка: пункт про той самий рядок і акт
  // має бути того виду, що й зауваження (пункт «статті немає» не каже, що акт визначено за скороченою назвою).
  for (const x of R.items) {
    for (const [remark, text] of mentionRemarks(x)) {
      for (const l of x.lines) find(RF, 'згадка', { line: l, nreg: x.nreg, remark, note: short(text, 200) }, byLine(l, (y) => has(y, 'acts', x.nreg) && REMARK_NOTE[remark](y, kind, UNAVAILABLE)));
    }
  }
  // Нерозпізнану згадку акта, до якого є й нерозібрані зміни, звіт дописує до тих змін.
  for (const u of R.unresolved) find(RF, 'нерозпізнана згадка', { line: u.line, note: short(u.reason, 200) }, byLine(u.line, kind('unresolved', 'unrecognized', 'unsupported', 'annexed')));
  for (const e of R.euActs) find(RF, 'акт ЄС', { line: e.line, note: short(e.raw, 120) }, byLine(e.line, kind('eu')));
  for (const q of R.quotes) {
    if (q.status === 'exact') continue;
    find(RF, 'цитата', { line: q.line, nreg: q.nreg, note: q.label }, byLine(q.line, (x) => x.quotes || kind('quotes')(x) || UNAVAILABLE(x)));
  }
  for (const k of R.skipped) find(RF, 'акт не перевірено', { nreg: k.nreg, note: k.reason }, byAct(k.nreg, UNAVAILABLE));
  for (const f of R.future) find(RF, 'майбутня редакція', { nreg: f.nreg, note: short(f.editions.join(', '), 200) }, byAct(f.nreg, kind('future')));
  // Посилань на сам проєкт і згадок інших проєктів сервер не звіряє — звіт каже про це наприкінці («Сервер також не звіряв»).
  if (R.selfRefs) find(RF, 'посилання на сам проєкт', { note: 'не звірено' }, v.notCompared.selfRefs === R.selfRefs ? 'end' : null);
  if (R.drafts) find(RF, 'згадка іншого проєкту', { note: 'не звірено' }, v.notCompared.drafts === R.drafts ? 'end' : null);

  // check_amendment_effects: хто посилається на змінювані елементи, і чого не переглянуто.
  for (const a of E.acts) {
    if (a.notChecked) find(EF, 'акт не перевірено', { nreg: a.nreg, note: short(a.notChecked, 200) }, byAct(a.nreg, UNAVAILABLE));
    for (const t of a.targets) {
      for (const h of t.hits) {
        const at = { n: t.instruction, line: t.line, nreg: h.nreg, note: short(`${t.element} ← ${h.self ? 'сам акт' : h.nreg}${h.where ? `, ${h.where}` : ''}`, 200) };
        find(EF, 'посилання на змінюваний елемент', at, where((x) => has(x, 'changes', t.instruction) && (x.hits || []).some(sameHit(h))));
      }
    }
    if (a.targets.length && !a.complete) find(EF, 'переглянуто не всі акти', { nreg: a.nreg, note: a.linked?.state || 'перелік зв’язків недоступний' }, byAct(a.nreg, kind('effects_partial')));
  }
  for (const u of E.unverified) find(EF, 'наслідків не перевірено', { n: u.instruction, line: u.line, nreg: u.nreg, note: short(u.label, 200) }, byChange(u.instruction));

  for (const f of findings.filter((x) => !x.place)) f.explained = EXPLAINED.find((e) => e.test(f, v, s))?.rule || null;

  // «Без зауважень»: зміни, акти й підсумкові рядки.
  const conflicts = [];
  let cleanEntries = 0;
  const itemOf = new Map(items.map((x) => [x.n, x]));
  const targetsOf = (n) => E.acts.flatMap((a) => a.targets.filter((t) => t.instruction === n).map((t) => ({ a, t })));
  const changeRemark = (n) => {
    const it = itemOf.get(n);
    if (!it) return `${AM}: такої зміни немає`;
    if (it.status !== 'ok') return `${AM}: ${it.label}`;
    if (it.problems.length) return `${AM}: ${short(it.problems[0], 200)}`;
    if (it.future.length) return `${AM}: майбутня редакція — ${it.future[0]}`;
    const hit = targetsOf(n).find(({ t }) => t.hits.length);
    if (hit) return `${EF}: на ${short(hit.t.element, 120)} посилаються`;
    if (targetsOf(n).some(({ a }) => !a.complete)) return `${EF}: пов'язані акти переглянуто не всі`;
    if (E.unverified.some((u) => u.instruction === n)) return `${EF}: наслідків не перевірено`;
    return null;
  };
  for (const n of v.clean.changes) {
    cleanEntries++;
    const note = byChange(n) ? 'та сама зміна є й серед зауважень' : changeRemark(n);
    if (note) conflicts.push({ what: 'зміна', n, line: itemOf.get(n)?.line ?? null, note });
  }
  for (const nreg of v.clean.acts) {
    cleanEntries++;
    // «Чинний, наведені назва й реквізити правильні» звірено за карткою акта: суперечить зауваженню до самого акта (стан, назва, вид,
    // реквізити), а не до його елементів. Що тексту акта для змін не отримано, — не суперечність: про це окремий пункт «Не перевірено».
    const ref = R.items.filter((x) => x.nreg === nreg).flatMap((x) => mentionRemarks(x).filter(([k]) => k === 'act' || k === 'registration').map(([, t]) => t))[0];
    const am = A.acts.find((a) => a.nreg === nreg && (a.issues.length || (a.status && !IN_FORCE.includes(a.status))));
    const note = ref ? `${RF}: ${short(ref, 200)}` : am ? `${AM}: ${short(am.issues[0] || am.status, 200)}` : null;
    if (note) conflicts.push({ what: 'акт', nreg, note });
  }
  // Підсумкові рядки: «є (N)» не більше, ніж без зауважень в окремому інструменті.
  const sm = R.summary;
  const matched = (T?.blocks || []).reduce((sum, b) => sum + (b.matched || 0), 0);
  const CLAIMS = [
    ['статті й пункти', /статті й пункти в текстах актів є \((\d+)\)/u, sm.elements.total - sm.elements.missing - sm.elements.unchecked - Math.max(sm.elements.recount, sm.elements.suspended)],
    ['цитати', /(?:Цитати|Інші цитати) збігаються з офіційним текстом \((\d+)\)/u, sm.quotes.exact],
    ['таблиця', /(?:усі|інші) абзаци \((\d+)\) збігаються/u, matched],
  ];
  for (const [what, re, most] of CLAIMS) {
    for (const t of v.clean.text) {
      const m = t.match(re);
      if (!m) continue;
      cleanEntries++;
      if (Number(m[1]) > most) conflicts.push({ what, note: `у «Без зауважень» — ${m[1]}, а без зауважень в окремому інструменті щонайбільше ${Math.max(most, 0)}` });
    }
  }
  // Зміна, якої немає ні серед зауважень, ні в «Без зауважень», — зникла зі звіту, хоч би що про неї казав інструмент.
  const stray = items.filter((it) => !byChange(it.n) && !v.clean.changes.includes(it.n)).map((it) => ({ n: it.n, line: it.line, note: short(it.instruction, 160) }));
  return { findings, lost: findings.filter((f) => !f.place && !f.explained), explained: findings.filter((f) => f.explained), conflicts, stray, cleanEntries };
}

// ─── Одна справа ──────────────────────────────────────────────────────────

const srcMod = (p) => import(pathToFileURL(path.join(REPO, 'src', p)).href);

/**
 * check_project і три окремі інструменти на тому самому тексті — як їх викликає сервер, але без ліміту часу.
 * client — клієнт порталу або функція, що дає його для кожного виклику (у тестах — свіжий, щоб виклики не бачили кешу один одного).
 * @returns {{v, s, same: {amendments, references, effects}}} — same: чи ті самі дані бачить check_project.
 */
export async function checkCase({ text, table = null, date = null, client, index, dicts, links }, mod = srcMod) {
  const fresh = typeof client === 'function' ? client : () => client;
  const { checkProject, projectView } = await mod('check-project.js');
  const { checkAmendments, reportView: amendmentsView } = await mod('check-amendments.js');
  const { checkReferences, reportView: referencesView } = await mod('check-references.js');
  const { checkAmendmentEffects, effectsView } = await mod('amendment-effects.js');
  const common = { date, index, dicts, budgetMs: Infinity };
  const v = projectView(await checkProject({ ...common, client: fresh(), text, table, links, linksState: 'ready' }));
  const rep = await checkAmendments({ ...common, client: fresh(), text, table });
  const s = {
    amendments: amendmentsView(rep),
    references: referencesView(await checkReferences({ ...common, client: fresh(), text })),
    effects: effectsView(await checkAmendmentEffects({ ...common, client: fresh(), text, links, linksState: 'ready' })),
    notApplied: (rep.table?.blocks || []).flatMap((b) => (b.result?.items || []).filter((x) => x.status === 'not_applied').map((x) => x.line)),
  };
  // Наслідкам check_project передає розбір змін разом із таблицею, а окремий інструмент таблиці не бачить: акти лише з таблиці
  // (без змін, а отже, без змінюваних елементів) є тільки в першому. Їх не порівнюємо.
  const known = new Set(s.effects.acts.map((a) => a.nreg));
  const seen = { ...v, effects: { ...v.effects, acts: v.effects.acts.filter((a) => known.has(a.nreg) || a.targets.length) } };
  const same = Object.fromEntries(['amendments', 'references', 'effects'].map((k) => [k, JSON.stringify(seen[k]) === JSON.stringify(s[k])]));
  return { v, s, same };
}

/** Справи зі списку → {tool, indexDate, indexFile, cases: [{id, findings, lost, …} | {id, error}]}. Збій на одній справі не зупиняє решту. */
export async function evaluateCases(cases, code) {
  const out = [];
  for (const c of cases) {
    try {
      const text = c.changes.map((f) => readInput(f).text).join('\n');
      const table = c.tables?.length ? c.tables.map((f) => readInput(f).text).join('\n') : null;
      const { v, s, same } = await checkCase({ text, table, date: c.date || null, ...code }, code.mod);
      const r = projectLosses(v, s);
      out.push({ id: c.id, ...r, findings: r.findings.map(({ tool, what, place, explained }) => ({ tool, what, place, explained })), changes: v.counts.total, same });
    } catch (err) {
      out.push({ id: c.id, error: String(err?.message || err) });
    }
  }
  return { tool: 'check_project', indexDate: code.index.loadedFrom || null, indexFile: code.index.file, cases: out };
}

// ─── Підсумок ─────────────────────────────────────────────────────────────

/** Частка без розміру: «0 %», «33,33 %», «менше 0,01 %»; без знаменника — «—». */
export function share(a, b) {
  if (!b) return '—';
  if (!a) return '0 %';
  const p = (100 * a) / b;
  return p < 0.01 ? 'менше 0,01 %' : `${String(Math.round(p * 100) / 100).replace('.', ',')} %`;
}

/** Числа за всіма справами — лише для звіту поза git. */
export function summarize(cases) {
  const ok = cases.filter((c) => !c.error);
  const all = (k) => ok.flatMap((c) => c[k] || []);
  const findings = all('findings');
  const byTool = Object.fromEntries(TOOLS.map((t) => [t, { findings: findings.filter((f) => f.tool === t).length, lost: all('lost').filter((f) => f.tool === t).length }]));
  const explained = {};
  for (const f of all('explained')) explained[f.explained] = (explained[f.explained] || 0) + 1;
  return {
    cases: cases.length,
    failed: cases.length - ok.length,
    findings: findings.length,
    inFix: findings.filter((f) => f.place === 'fix').length,
    inSelf: findings.filter((f) => f.place === 'self').length,
    atEnd: findings.filter((f) => f.place === 'end').length,
    lost: all('lost').length,
    explained,
    byTool,
    cleanEntries: ok.reduce((sum, c) => sum + c.cleanEntries, 0),
    conflicts: all('conflicts').length,
    changes: ok.reduce((sum, c) => sum + (c.changes || 0), 0),
    stray: all('stray').length,
    dataDiff: ok.filter((c) => Object.values(c.same).some((x) => !x)).length,
    checked: ok.length,
  };
}

/** Текст для stdout і PR: лише частки — розмірів корпусу прикладів публічно не наводимо. */
export function publicText(t) {
  const explained = Object.values(t.explained).reduce((a, b) => a + b, 0);
  return [
    'Замір «перевірити проєкт» (check_project) на корпусі прикладів — лише з кешу, без мережі.',
    `Справ, які не вдалося перевірити (збій): ${share(t.failed, t.cases)}.`,
    `Знахідок окремих інструментів, яких немає у звіті check_project: ${share(t.lost, t.findings)} (${TOOLS.map((k) => `${k} ${share(t.byTool[k].lost, t.byTool[k].findings)}`).join(', ')}).`,
    `Записів «Без зауважень» всупереч окремому інструменту: ${share(t.conflicts, t.cleanEntries)}.`,
    `Змін, яких немає ні серед зауважень, ні в «Без зауважень»: ${share(t.stray, t.changes)}.`,
    `Справ, у яких check_project бачить інші дані, ніж окремі інструменти: ${share(t.dataDiff, t.checked)}.`,
    `Знахідки у звіті: у «Виправити» — ${share(t.inFix, t.findings)}, у «Перевірити самостійно» — ${share(t.inSelf, t.findings)}, наприкінці («Сервер також не звіряв») — ${share(t.atEnd, t.findings)}, зведено за правилами звіту — ${share(explained, t.findings)}.`,
  ].join('\n');
}

const say = (x) => [x.tool, x.what, x.n != null ? `зміна ${x.n}` : '', x.line != null ? `рядок ${x.line}` : '', x.tableLine != null ? `рядок таблиці ${x.tableLine}` : '', x.nreg || '', x.note ? `— ${x.note}` : ''].filter(Boolean).join(', ');

/** Звіт поза git: абсолютні числа й перші приклади кожного виду. */
function reportText(t, cases, { src, started }) {
  const ok = cases.filter((c) => !c.error);
  const examples = (title, key, line = say) => {
    const rows = ok.flatMap((c) => (c[key] || []).map((x) => ({ id: c.id, x })));
    return rows.length ? ['', `## ${title}: ${rows.length}${rows.length > SHOW ? ` (перші ${SHOW})` : ''}`, ...rows.slice(0, SHOW).map(({ id, x }) => `- ${id}: ${line(x)}`)] : [];
  };
  return [
    '# Замір check_project (задача 129)',
    '',
    'Службовий файл: у прикладах — назви й уривки справ. Не переносити в репозиторій, issues чи PR.',
    '',
    `- Код сервера: ${src}`,
    `- Час: ${Math.round((Date.now() - started) / 1000)} с, лише з кешу, без мережі`,
    `- Справ: ${t.cases}, збоїв: ${t.failed}`,
    `- Знахідок окремих інструментів: ${t.findings}; у «Виправити» ${t.inFix}, у «Перевірити самостійно» ${t.inSelf}, наприкінці ${t.atEnd}; немає у звіті: ${t.lost}`,
    ...TOOLS.map((k) => `  - ${k}: знахідок ${t.byTool[k].findings}, немає у звіті ${t.byTool[k].lost}`),
    ...Object.entries(t.explained).map(([rule, n]) => `- Зведено за правилом «${rule}»: ${n}`),
    `- Записів «Без зауважень»: ${t.cleanEntries}, всупереч окремому інструменту: ${t.conflicts}`,
    `- Змін: ${t.changes}, з них ні серед зауважень, ні в «Без зауважень»: ${t.stray}`,
    `- Справ, у яких check_project бачить інші дані, ніж окремі інструменти: ${t.dataDiff}`,
    '',
    '## Частки (як у stdout)',
    '',
    publicText(t),
    ...examples('Знахідки, яких немає у звіті', 'lost'),
    ...examples('«Без зауважень» всупереч окремому інструменту', 'conflicts', (x) => [x.what, x.n != null ? `зміна ${x.n}` : '', x.line != null ? `рядок ${x.line}` : '', x.nreg || '', `— ${x.note}`].filter(Boolean).join(', ')),
    ...examples('Зміни ні серед зауважень, ні в «Без зауважень»', 'stray', (x) => `зміна ${x.n}, рядок ${x.line} — ${x.note}`),
    ...examples('Зведено за правилами звіту', 'explained', (x) => `${say(x)} (правило: ${x.explained})`),
    ...(t.failed ? ['', `## Збої: ${t.failed}`, ...cases.filter((c) => c.error).slice(0, SHOW).map((c) => `- ${c.id}: ${short(c.error, 300)}`)] : []),
    '',
  ].join('\n');
}

// ─── Запуск ───────────────────────────────────────────────────────────────

async function mainJson(argv) {
  const list = option(argv, '--cases');
  if (!list) throw new Error('--json потребує --cases <список.json> (формат — у scripts/lib/offline.mjs)');
  const cases = readCases(list, 'amendments', option(argv, '--shard'));
  const code = await openForCases(option(argv, '--src'));
  rememberCards(code.client);
  const result = await evaluateCases(cases, { ...code, links: await openLinks(code) });
  await new Promise((done) => process.stdout.write(JSON.stringify(result), done));
}

/** Частина справ в окремому процесі (--shard): так прогін іде на кількох ядрах, як у воротах. */
function runShard({ list, src, shard, out }) {
  return new Promise((resolve, reject) => {
    const fd = fs.openSync(out, 'w');
    const child = spawn(process.execPath, [path.join(REPO, 'scripts', 'eval-project.mjs'), '--json', '--cases', list, '--shard', shard, ...(src ? ['--src', src] : [])], {
      stdio: ['ignore', fd, 'pipe'],
      // Клієнт і так працює лише з кешу; неробоча адреса — запобіжник на випадок, якщо код обійде його.
      env: { ...process.env, RADA_BASE_URL: 'http://127.0.0.1:9' },
    });
    let err = '';
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) => {
      fs.closeSync(fd);
      if (code !== 0) return reject(Object.assign(new Error(`частина ${shard} зупинилася (код ${code})`), { details: err }));
      try {
        resolve(JSON.parse(fs.readFileSync(out, 'utf8')));
      } catch (e) {
        reject(Object.assign(new Error(`частина ${shard}: не вдалося прочитати результат`), { details: e.message }));
      }
    });
  });
}

async function main(argv) {
  if (argv.includes('--json')) return mainJson(argv);
  const started = Date.now();
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); // як у воротах: за комп'ютером працює людина; частини успадковують
  } catch { /* не критично */ }
  const { loadGateConfig, checkPrivateDir } = await import('./gate.mjs');
  let list = option(argv, '--cases');
  let out = option(argv, '--out');
  if (!list || !out) {
    const cfg = loadGateConfig();
    list ||= cfg.cases;
    if (!out) {
      checkPrivateDir('reportsDir', cfg.reportsDir);
      const d = new Date(started);
      const two = (n) => String(n).padStart(2, '0');
      out = path.join(cfg.reportsDir, `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}_check-project.md`);
    }
  }
  checkPrivateDir('--out', path.dirname(path.resolve(out)));
  const src = option(argv, '--src') ? path.resolve(option(argv, '--src')) : null;
  const jobs = Number(option(argv, '--jobs') || Math.max(1, Math.min(4, os.availableParallelism?.() ?? os.cpus().length, Math.floor(os.freemem() / 1.2e9))));
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 8) throw new Error('--jobs — число від 1 до 8');
  console.log(`Замір check_project: код ${src ? 'з іншої теки' : 'цієї робочої копії'}, процесів ${jobs}…`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-evalprj-'));
  let parts;
  try {
    parts = await Promise.all(Array.from({ length: jobs }, (_, i) => runShard({ list, src, shard: `${i + 1}/${jobs}`, out: path.join(work, `${i}.json`) })));
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (new Set(parts.map((p) => `${p.indexDate}|${p.indexFile}`)).size > 1) throw new Error('перелік документів різний у процесах прогону: кеш змінився посеред заміру — запустіть ще раз');
  const cases = parts.flatMap((p) => p.cases);
  const t = summarize(cases);
  fs.writeFileSync(out, reportText(t, cases, { src: src || REPO, started }));
  console.log(publicText(t));
  console.log(`Звіт із числами й прикладами — поза git: ${path.basename(out)}`);
  return t.failed ? 2 : t.lost || t.conflicts || t.stray || t.dataDiff ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code ?? 0),
    (err) => {
      console.error(err?.kind === 'no_index' || err?.details === undefined ? err?.message || err : `${err.message}\n${err.details}`);
      process.exitCode = 2;
    },
  );
}
