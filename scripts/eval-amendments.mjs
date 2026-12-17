#!/usr/bin/env node
// Офлайн-оцінювання check_amendments на прикладах власника (етап 0.2в, крок 4).
// До порталу НЕ звертається: локальний перелік документів, довідники, картки й тексти редакцій — лише з кешу сервера.
// Чого в кеші немає, те так і позначено («немає в кеші»); щоб докачати — у Claude з цим сервером викличте
// get_act_text для названого акта (сервер збереже текст у кеш), тоді запустіть скрипт ще раз.
//
// Використання (Git Bash):
//   node scripts/eval-amendments.mjs <зміни.txt|.docx|.rtf> [--table <таблиця.docx|.rtf|.txt>] [<зміни2> [--table …]] … [--date РРРРММДД] [--report]
//   --table  — порівняльна таблиця до попереднього файлу змін (.docx і .rtf читаються «як із Word»: клітинки через табуляцію);
//   --date   — перевіряти в редакції на дату (як параметр date у check_amendments);
//   --report — надрукувати ще й повний звіт інструмента (як його бачить користувач);
//   --src    — код сервера з іншої теки (напр. копія main), типово — ця робоча копія.
//
// Для програм (ворота, scripts/gate.mjs):
//   node scripts/eval-amendments.mjs --json --cases <список.json> [--src <тека>] [--shard 1/3]
// друкує в stdout один JSON: статус кожної інструкції в кожній справі. Формат списку — у scripts/lib/offline.mjs.
// У результаті є уривки текстів справ, тож зберігайте його поза репозиторієм.
//
// Очікувані статуси — файл <файл змін без розширення>.expected.txt поруч із прикладом (тримайте поза репозиторієм).
// Формат: один рядок — одна інструкція, у порядку тексту змін; рядки з # і порожні — пропускаються.
//   <статус> <де>
//   статус: так (можна застосувати) | перевірити (перевірте, чи це той елемент) | помилка (будь-яка помилка) |
//           вручну (не розпізнано або не перевіряється автоматично) — або точний код: ok, no_element, no_words,
//           many_words, numbering, check_element, unrecognized, unsupported;
//   де: «р.28» — номер рядка в тексті змін (як колонка «Рядок» у звіті), або фрагмент тексту інструкції
//       («пункт 8 викласти»). Кілька інструкцій в одному рядку чи з однаковим фрагментом — стільки ж рядків, по порядку.
//   За бажанням — розбіжності порівняльної таблиці, які бачить людина:
//   розбіжність <фрагмент абзацу з колонки «Зміст положення акта законодавства»>
// Приклад:
//   так р.7
//   помилка пункт 3 доповнити абзацом
//   вручну у додатку 1 до Обов'язкових вимог
//   розбіжність Державної електронної платформи

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RadaClient, RadaError } from '../src/rada-client.js';
import { STATUS_LABEL, normalizeForMatch } from '../src/amendments.js';
import { COLUMN_OLD } from '../src/compare-table.js';
import { actFailure, cacheOnly, openForCases, openOffline, option, readCases, readInput, shorten as short, textHash } from './lib/offline.mjs';

const ERRORS = ['no_element', 'no_words', 'many_words', 'numbering'];
const GROUP_WORD = { так: 'ok', перевірити: 'check_element', помилка: 'error', вручну: 'manual' };
const GROUP_NAME = { ok: 'так', check_element: 'перевірити', error: 'помилка', manual: 'вручну', offline: 'немає в кеші' };
const ALL_CODES = Object.keys(STATUS_LABEL);

/** Група статусу: ok | check_element | error | manual | offline (не перевірено — немає в кеші чи інша помилка доступу). */
export function statusGroup(status) {
  if (status === 'offline' || status === 'failed' || status === 'not_checked') return 'offline';
  if (ERRORS.includes(status)) return 'error';
  if (status === 'unrecognized' || status === 'unsupported') return 'manual';
  return status;
}

const norm = (s) => normalizeForMatch(String(s ?? '')).t.toLowerCase().trim();

/** Розбір .expected.txt → {statuses: [{want, line?, fragment?, src}], diffs: [fragment]}. */
export function parseExpected(text) {
  const statuses = [];
  const diffs = [];
  const bad = [];
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((raw, k) => {
      const s = raw.trim();
      if (!s || s.startsWith('#')) return;
      const m = s.match(/^(\S+)\s+(.+)$/u);
      if (!m) return bad.push(`рядок ${k + 1}: «${s}»`);
      const word = m[1].toLowerCase();
      if (word === 'розбіжність') return diffs.push(m[2].trim());
      const want = GROUP_WORD[word] ? { group: GROUP_WORD[word] } : ALL_CODES.includes(word) ? { code: word } : null;
      if (!want) return bad.push(`рядок ${k + 1}: невідомий статус «${m[1]}»`);
      const at = m[2].match(/^р\.?\s*(\d+)$/u);
      statuses.push({ want, line: at ? Number(at[1]) : null, fragment: at ? null : m[2].trim(), src: s });
    });
  return { statuses, diffs, bad };
}

/**
 * Звіряє статуси з очікуваними. items — [{n, line, raw, status}] у порядку тексту.
 * @returns {{compared, same, mismatches: Array<{exp, item}>, missing: Array<exp>, skipped: Array<{exp, item}>}}
 */
export function compareStatuses(items, expected) {
  const used = new Set();
  const out = { compared: 0, same: 0, mismatches: [], missing: [], skipped: [] };
  for (const exp of expected) {
    const f = exp.fragment ? norm(exp.fragment) : null;
    const item = items.find((it) => !used.has(it.n) && (exp.line != null ? it.line === exp.line : norm(it.raw).includes(f)));
    if (!item) {
      out.missing.push(exp);
      continue;
    }
    used.add(item.n);
    if (statusGroup(item.status) === 'offline') {
      out.skipped.push({ exp, item });
      continue;
    }
    out.compared++;
    const ok = exp.want.code ? item.status === exp.want.code : statusGroup(item.status) === exp.want.group;
    if (ok) out.same++;
    else out.mismatches.push({ exp, item });
  }
  return out;
}

/** Розбіжності в колонці «Зміст положення акта законодавства»: ліва колонка або абзац без колонки, найближчий до чинного тексту. */
export function leftColumnDiffs(tableView) {
  const out = [];
  for (const b of tableView?.blocks || []) {
    for (const x of b.items) {
      if (x.status !== 'differs') continue;
      if (x.side === 'left' || (x.side === 'unknown' && x.against === 'before')) out.push({ ...x, nreg: b.nreg });
    }
  }
  return out;
}

// ─── Клієнт без мережі ────────────────────────────────────────────────────

/** RadaClient, що не робить жодного запиту: картки — з кешу без строку, тексти й довідники — лише з кешу. */
export const CacheOnlyClient = cacheOnly(RadaClient, RadaError);

/**
 * Статус кожної інструкції; «немає в кеші» (offline) і збій коду (failed) відокремлено від «не розпізнано».
 * Відбитки: hash — текст елемента до зміни, change — слова й новий зміст з інструкції, result — текст після зміни.
 */
export function instructionItems(rep) {
  return rep.results.map(({ ins, r, nreg }) => {
    const a = nreg ? rep.acts.get(nreg) : null;
    const failure = a && !a.results ? actFailure(a) : null;
    return {
      n: ins.n,
      line: ins.line,
      raw: ins.raw,
      op: ins.op || null,
      nreg: nreg || null,
      edition: a?.edition || null,
      status: failure || r.status,
      problems: r.problems || [],
      warn: Boolean(r.problems?.length),
      element: r.ref || r.path || ins.targetRef || '',
      eId: r.eId || null,
      hash: textHash(r.oldText),
      change: textHash(JSON.stringify([ins.words, ins.contentRaw, ins.newType, ins.newNums, ins.renumber].map((v) => v ?? null))),
      result: textHash(r.newText),
    };
  });
}

// ─── Для програм ──────────────────────────────────────────────────────────

/** Справи зі списку → {tool, indexDate, indexFile, cases: [{id, items, table} | {id, error}]}. Збій на одній справі не зупиняє решту. */
export async function evaluateCases(cases, { mod, client, index, dicts }) {
  const { checkAmendments, reportView } = await mod('check-amendments.js');
  const out = [];
  for (const c of cases) {
    try {
      const text = c.changes.map((f) => readInput(f).text).join('\n');
      const table = c.tables?.length ? c.tables.map((f) => readInput(f).text).join('\n') : null;
      const rep = await checkAmendments({ text, table, date: c.date || null, client, index, dicts, budgetMs: Infinity });
      const blocks = reportView(rep).table?.blocks || [];
      const sum = (f) => blocks.reduce((s, b) => s + (f(b) || 0), 0);
      out.push({
        id: c.id,
        items: instructionItems(rep).map(({ problems, raw, n, ...x }) => ({ ...x, raw: short(raw, 220), problem: short(problems[0], 200) })),
        table: { checked: sum((b) => b.checked), matched: sum((b) => b.matched) },
      });
    } catch (err) {
      out.push({ id: c.id, error: String(err?.message || err) });
    }
  }
  return { tool: 'check_amendments', indexDate: index.loadedFrom || null, indexFile: index.file, cases: out };
}

// ─── Запуск ───────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const examples = [];
  let date = null;
  let report = false;
  let src;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--table') {
      if (!examples.length || !argv[i + 1]) throw new Error('--table іде після файлу змін і потребує назви файлу таблиці');
      examples[examples.length - 1].table = argv[++i];
    } else if (a === '--date') date = argv[++i];
    else if (a === '--src') src = path.resolve(argv[++i] || '.');
    else if (a === '--report') report = true;
    else if (a === '--help' || a === '-h') return null;
    else examples.push({ changes: a, table: null });
  }
  if (date && !/^\d{8}$/.test(date)) throw new Error('--date — у форматі РРРРММДД');
  return { examples, date, report, src };
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');

async function mainJson(argv) {
  const list = option(argv, '--cases');
  if (!list) throw new Error('--json потребує --cases <список.json> (формат — у scripts/lib/offline.mjs)');
  const src = option(argv, '--src');
  const result = await evaluateCases(readCases(list, 'amendments', option(argv, '--shard')), await openForCases(src));
  await new Promise((done) => process.stdout.write(JSON.stringify(result), done));
}

async function main() {
  if (process.argv.includes('--json')) return mainJson(process.argv.slice(2));
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (!args || !args.examples.length) {
    console.error('Використання: node scripts/eval-amendments.mjs <зміни.txt|.docx|.rtf> [--table <таблиця.docx|.rtf>] … [--date РРРРММДД] [--report] [--src <тека>]');
    console.error('Формат файлу очікуваних статусів (<зміни>.expected.txt) — у шапці скрипта.');
    process.exit(2);
  }
  const { mod, client, index, dicts } = await openOffline(args.src);
  const { checkAmendments, reportText, reportView } = await mod('check-amendments.js');

  const total = { ins: 0, recognized: 0, offline: 0, compared: 0, same: 0, paras: 0, matched: 0, diffs: 0, left: 0, wantDiffs: 0, foundDiffs: 0 };
  for (const ex of args.examples) {
    const name = path.basename(ex.changes);
    console.log(`\n=== ${name}${ex.table ? ` + таблиця ${path.basename(ex.table)}` : ''}`);
    let input;
    let table = null;
    try {
      input = readInput(ex.changes);
      if (ex.table) {
        const t = readInput(ex.table);
        table = t.text;
        input.notes.push(...t.notes);
      }
    } catch (err) {
      console.log(`  Не вдалося прочитати: ${err.message}`);
      continue;
    }
    for (const n of input.notes) console.log(`  Увага: ${n}`);
    const missFrom = client.misses.length;
    const rep = await checkAmendments({ text: input.text, table, date: args.date, client, index, dicts, budgetMs: Infinity });
    const view = reportView(rep);
    if (args.report) console.log(`\n${reportText(view)}\n`);

    const items = instructionItems(rep);
    const by = (g) => items.filter((x) => statusGroup(x.status) === g).length;
    const offline = by('offline');
    const recognized = items.length - by('manual') - offline;
    const counts = {};
    for (const x of items) counts[x.status] = (counts[x.status] || 0) + 1;
    console.log(`  Інструкцій: ${items.length}; розпізнано: ${recognized} з ${items.length - offline} (${pct(recognized, items.length - offline)})${offline ? `; не перевірено (немає в кеші): ${offline}` : ''}`);
    console.log(`  Статуси: ${Object.entries(counts).map(([k, v]) => `${k === 'offline' ? 'немає в кеші' : STATUS_LABEL[k] || k} — ${v}`).join('; ') || '—'}`);
    for (const x of items) {
      const why = x.status === 'ok' ? '' : ` — ${short(x.problems.join('; '), 140)}`;
      console.log(`   № ${x.n} р.${x.line} ${x.nreg || '—'} ${short(x.element, 60) || short(x.raw, 60)}: ${GROUP_NAME[statusGroup(x.status)] || x.status} (${x.status})${why}`);
    }
    for (const a of view.acts.filter((y) => y.error)) console.log(`  Акт ${a.nreg}: ${a.error}`);
    total.ins += items.length;
    total.recognized += recognized;
    total.offline += offline;

    // Порівняльна таблиця.
    let left = [];
    if (view.table) {
      const tv = view.table;
      let paras = 0;
      let matched = 0;
      let diffs = 0;
      let loose = 0;
      for (const b of tv.blocks) {
        if (b.error) {
          console.log(`  Таблиця, ${b.nreg}: ${b.error}`);
          continue;
        }
        const l = b.items.filter((x) => x.side === 'unknown' && x.status === 'not_found').length;
        paras += b.checked;
        matched += b.matched;
        diffs += b.items.length - l;
        loose += l;
        console.log(`  Таблиця, ${b.nreg}: звірено ${b.checked}, збігаються ${b.matched}, розбіжностей ${b.items.length - l}${l ? `, не зіставлено ${l}` : ''}`);
      }
      for (const u of tv.unresolved) console.log(`  Таблиця, рядок ${u.line}: акт не визначено — ${u.reason}`);
      left = leftColumnDiffs(tv);
      console.log(`  Таблиця разом: блоків ${tv.blocks.length}; абзаців ${paras}; збігаються ${matched} (${pct(matched, paras)}); розбіжностей ${diffs}; не зіставлено ${loose}; у колонці «${COLUMN_OLD}»: ${left.length}`);
      for (const x of left) {
        console.log(`   – ${x.nreg}, рядок таблиці ${x.line}${x.side === 'unknown' ? ' (колонку не визначено, найближче до чинного тексту)' : ''}:`);
        console.log(`       у таблиці: ${x.fragment.new}`);
        console.log(`       офіційно:  ${x.fragment.old}`);
      }
      total.paras += paras;
      total.matched += matched;
      total.diffs += diffs;
      total.left += left.length;
    }

    // Очікуване (людська перевірка).
    const expFile = ex.changes.replace(/\.(txt|docx|rtf|md)$/i, '.expected.txt');
    if (expFile !== ex.changes && fs.existsSync(expFile)) {
      const exp = parseExpected(fs.readFileSync(expFile, 'utf8'));
      for (const b of exp.bad) console.log(`  ${path.basename(expFile)}: не прочитано — ${b}`);
      if (exp.statuses.length) {
        const c = compareStatuses(items, exp.statuses);
        console.log(`  Збіг статусів з людською перевіркою: ${c.same} з ${c.compared} (${pct(c.same, c.compared)})${c.skipped.length ? `; не порівняно (немає в кеші): ${c.skipped.length}` : ''}`);
        for (const { exp: e, item } of c.mismatches) console.log(`   ≠ «${e.src}» — інструмент: № ${item.n} р.${item.line} ${item.status} (${STATUS_LABEL[item.status] || item.status})`);
        for (const e of c.missing) console.log(`   ? «${e.src}» — такої інструкції інструмент не знайшов`);
        const extra = items.length - c.compared - c.skipped.length;
        if (extra > 0) console.log(`   Інструкцій без очікуваного статусу: ${extra}`);
        total.compared += c.compared;
        total.same += c.same;
      }
      if (exp.diffs.length) {
        const found = exp.diffs.filter((f) => left.some((x) => norm(x.text).includes(norm(f))));
        console.log(`  Розбіжності в колонці «${COLUMN_OLD}», позначені людиною: знайдено ${found.length} з ${exp.diffs.length}`);
        for (const f of exp.diffs.filter((d) => !found.includes(d))) console.log(`   пропущено: ${f}`);
        const unconfirmed = left.filter((x) => !exp.diffs.some((f) => norm(x.text).includes(norm(f))));
        for (const x of unconfirmed) console.log(`   знайдено, але людина не позначила: рядок таблиці ${x.line} «${short(x.text, 80)}»`);
        total.wantDiffs += exp.diffs.length;
        total.foundDiffs += found.length;
      }
    } else {
      console.log(`  Очікуваних статусів немає (${path.basename(expFile)}) — формат у шапці скрипта.`);
    }
    const missed = [...new Set(client.misses.slice(missFrom))];
    if (missed.length) console.log(`  Немає в кеші (запит до порталу не робився): ${missed.join(', ')}`);
  }

  if (args.examples.length > 1) {
    console.log('\n=== Разом');
    console.log(`  Інструкцій: ${total.ins}; розпізнано: ${total.recognized} з ${total.ins - total.offline} (${pct(total.recognized, total.ins - total.offline)})${total.offline ? `; немає в кеші: ${total.offline}` : ''}`);
    if (total.compared) console.log(`  Збіг статусів з людською перевіркою: ${total.same} з ${total.compared} (${pct(total.same, total.compared)})`);
    if (total.paras) console.log(`  Таблиці: абзаців ${total.paras}; збігаються ${total.matched} (${pct(total.matched, total.paras)}); розбіжностей ${total.diffs}, з них у колонці «${COLUMN_OLD}»: ${total.left}`);
    if (total.wantDiffs) console.log(`  Розбіжності, позначені людиною: знайдено ${total.foundDiffs} з ${total.wantDiffs}`);
  }
  console.log(`\nЗапитів до порталу: 0 (лише кеш ${client.cfg.cacheDir}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.kind === 'no_index' ? err.message : err?.stack || err);
    process.exit(err?.kind === 'no_index' ? 2 : 1);
  });
}
