#!/usr/bin/env node
// Офлайн-перевірка розпізнавання згадок актів на прикладах власника (етап 0.2б).
// До порталу НЕ звертається: бере локальний перелік документів і довідники з кешу сервера.
//
// Використання (Git Bash):
//   node scripts/eval-references.mjs <файл.txt|.docx|.rtf> [...]
// Поруч із прикладом можна покласти <назва>.expected.txt — по одному рядку на згадку, яку знайшла людина
// (фрагмент тексту згадки, напр. «статті 23 Закону України «Про стандартизацію»»; рядки з # — коментарі).
// Скрипт покаже, скільки з них знайдено і що пропущено. Службові тексти тримайте поза репозиторієм.
//
// Для програм (ворота, scripts/gate.mjs) — повна перевірка check_references, як її бачить користувач:
//   node scripts/eval-references.mjs --json --cases <список.json> [--src <тека з кодом>] [--shard 1/3]
// друкує в stdout один JSON: кожна згадана стаття чи пункт — є / НЕМАЄ / не перевірено. Формат списку — у
// scripts/lib/offline.mjs. У результаті є уривки текстів справ, тож зберігайте його поза репозиторієм.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { decodeCp1251 } from '../src/cp1251.js';
import { IndexStore, titleKey } from '../src/index-store.js';
import { findReferences, normalizeInput } from '../src/references.js';
import { resolveAll } from '../src/check-references.js';
import { fmtDate, statusLabel } from '../src/format.js';
import { actFailure, openForCases, option, readCases, readInput, shorten, textHash } from './lib/offline.mjs';

/**
 * Кожна згадана стаття чи пункт окремо: state — found (є) | missing (НЕМАЄ) | unchecked (не перевірено) |
 * offline (тексту чи картки акта немає в кеші) | failed (збій коду).
 */
export function elementItems(rep) {
  const out = [];
  for (const row of rep.rows) {
    if (row.r.state !== 'found') continue;
    const { m } = row;
    const a = rep.acts.get(row.r.doc.nreg);
    const base = { line: m.line, mention: shorten(m.raw, 220), nreg: row.r.doc.nreg, edition: a?.edition || null };
    if (row.elements) {
      for (const e of row.elements) {
        out.push({ ...base, ref: e.ref, state: e.found ? 'found' : e.unverifiable ? 'unchecked' : 'missing', eId: e.eId || null, hash: textHash(e.text), warn: Boolean(e.suspended), problem: shorten(e.error, 200) });
      }
    } else {
      const state = (!m.elementsUncertain && actFailure(a)) || 'unchecked';
      for (const ref of m.elements) out.push({ ...base, ref, state, eId: null, hash: null, problem: shorten(m.elementsUncertain || a?.error, 200) });
    }
    if (m.elementsAnnex) out.push({ ...base, ref: m.elementsAnnex, state: 'unchecked', eId: null, hash: null, problem: 'додатки не шукаються' });
  }
  return out;
}

/** Який акт визначено за кожною згадкою і що до нього зауважено (реквізити, чинність, назва). failed — збій коду на цьому акті. */
export function actItems(rep, view) {
  return view.items.flatMap((x) => {
    const failed = actFailure(rep.acts.get(x.nreg)) === 'failed';
    return x.lines.map((line) => ({ line, mention: shorten(x.mention, 220), nreg: x.nreg, status: x.status, failed, notes: x.issues.filter((i) => !i.startsWith('елемент «')) }));
  });
}

const quoteItem = (q) => ({
  line: q.line,
  nreg: q.row?.r.doc?.nreg || null,
  status: q.result.status,
  quote: shorten(q.inner, 220),
  hash: textHash((q.row?.elements || []).filter((e) => e.found).map((e) => e.text).join('\n') || q.act?.edition),
});

/** Справи зі списку → {tool, indexDate, indexFile, cases: [{id, items, quotes, acts, unresolved} | {id, error}]}. */
export async function evaluateCases(cases, { mod, client, index, dicts }) {
  const { checkReferences, reportView } = await mod('check-references.js');
  const out = [];
  for (const c of cases) {
    try {
      const rep = await checkReferences({ text: readInput(c.file).text, date: c.date || null, client, index, dicts, budgetMs: Infinity });
      out.push({
        id: c.id,
        items: elementItems(rep),
        quotes: (rep.quotes || []).map(quoteItem),
        acts: actItems(rep, reportView(rep)),
        unresolved: rep.rows.filter((x) => x.r.state !== 'found').length,
      });
    } catch (err) {
      out.push({ id: c.id, error: String(err?.message || err) });
    }
  }
  return { tool: 'check_references', indexDate: index.loadedFrom || null, indexFile: index.file, cases: out };
}

function readDict(dir, name) {
  try {
    const map = new Map();
    for (const line of decodeCp1251(fs.readFileSync(path.join(dir, 'dicts', `${name}.txt`))).split(/\r?\n/)) {
      const [id, ...rest] = line.split('\t');
      if (id && rest.length) map.set(Number(id), rest.join('\t').trim());
    }
    return map;
  } catch {
    return null;
  }
}

async function mainJson(argv) {
  const list = option(argv, '--cases');
  if (!list) throw new Error('--json потребує --cases <список.json> (формат — у scripts/lib/offline.mjs)');
  const src = option(argv, '--src');
  const result = await evaluateCases(readCases(list, 'references', option(argv, '--shard')), await openForCases(src));
  await new Promise((done) => process.stdout.write(JSON.stringify(result), done));
}

function main() {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('Вкажіть файл(и) з текстом проєкту: node scripts/eval-references.mjs приклад.docx');
    process.exit(2);
  }
  const cfg = loadConfig();
  const index = new IndexStore(null, cfg);
  if (!fs.existsSync(index.file)) {
    console.error(`Немає локального переліку документів (${index.file}). Спершу запустіть сервер і виконайте пошук (search_acts).`);
    process.exit(2);
  }
  index._load();
  const dicts = { types: readDict(cfg.cacheDir, 'typ'), organs: readDict(cfg.cacheDir, 'organs') };

  let totalExpected = 0;
  let totalHit = 0;
  for (const file of files) {
    const raw = readInput(file).text;
    const text = normalizeInput(raw);
    const r = findReferences(raw, { codes: index.codes() });
    console.log(`\n=== ${path.basename(file)}: згадок ${r.mentions.length}, на себе ${r.selfRefs.length}, ЄС ${r.euActs.length}`);
    for (const { m, r: res } of resolveAll(r.mentions, index, dicts)) {
      const head = `р.${m.line} ${m.raw.slice(0, 150)}`;
      if (res.state === 'found') {
        const o = res.doc.organs[0] || {};
        const t = m.title && !m.titleFromCode ? (titleKey(m.title) === titleKey(res.doc.title) ? 'назва ✓' : `назва ≠ «${res.doc.title.slice(0, 80)}»`) : '';
        console.log(`  ✓ ${head}\n      → ${res.doc.nreg} (${statusLabel(res.doc.status)}; від ${fmtDate(o.date)} № ${o.num}; через ${res.via}) ${t} ${res.issues.join('; ')}`);
        if (m.elements.length) console.log(`      елементи: ${m.elements.join(' | ')}`);
      } else {
        console.log(`  ✗ ${head}\n      ${res.state}: ${res.reason}${res.candidates ? ` — ${res.candidates.map((d) => d.nreg).join(', ')}` : ''}`);
      }
    }
    for (const d of r.drafts) console.log(`  · проєкт: р.${d.line} ${d.raw.slice(0, 120)}`);
    for (const s of r.selfRefs) console.log(`  · на себе: р.${s.line} ${s.raw}`);
    for (const e of r.euActs) console.log(`  · ЄС: р.${e.line} ${e.raw}`);
    const expFile = file.replace(/\.(txt|docx|rtf)$/i, '.expected.txt');
    if (expFile !== file && fs.existsSync(expFile)) {
      const norm = (s) => normalizeInput(s).replace(/\s+/g, ' ').toLowerCase();
      const want = fs.readFileSync(expFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
      const got = r.mentions.map((m) => norm(m.raw));
      let hit = 0;
      for (const w of want) {
        if (got.some((g) => g.includes(norm(w)) || norm(w).includes(g))) hit++;
        else console.log(`  ПРОПУЩЕНО: ${w}`);
      }
      console.log(`  Знайдено з очікуваних: ${hit} з ${want.length}`);
      totalExpected += want.length;
      totalHit += hit;
    }
  }
  if (totalExpected) console.log(`\nУсього: ${totalHit} з ${totalExpected} (${Math.round((100 * totalHit) / totalExpected)}%)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  Promise.resolve(process.argv.includes('--json') ? mainJson(process.argv.slice(2)) : main()).catch((err) => {
    console.error(err?.kind === 'no_index' ? err.message : err?.stack || err);
    process.exit(err?.kind === 'no_index' ? 2 : 1);
  });
}
