#!/usr/bin/env node
// Офлайн-перевірка розпізнавання згадок актів на прикладах власника (етап 0.2б).
// До порталу НЕ звертається: бере локальний перелік документів і довідники з кешу сервера.
//
// Використання (Git Bash):
//   node scripts/eval-references.mjs <файл.txt|.docx|.rtf> [...]
// Поруч із прикладом можна покласти <назва>.expected.txt — по одному рядку на згадку, яку знайшла людина
// (фрагмент тексту згадки, напр. «статті 23 Закону України «Про стандартизацію»»; рядки з # — коментарі).
// Скрипт покаже, скільки з них знайдено і що пропущено. Службові тексти тримайте поза репозиторієм.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { decodeCp1251 } from '../src/cp1251.js';
import { docxToText } from '../src/docx.js';
import { rtfToText } from '../src/rtf.js';
import { IndexStore, titleKey } from '../src/index-store.js';
import { findReferences, normalizeInput } from '../src/references.js';
import { resolveAll } from '../src/check-references.js';
import { fmtDate, statusLabel } from '../src/format.js';

/** Текст із .docx чи .rtf (src/docx.js, src/rtf.js: абзаци й таблиці «як із Word»). */
export function docxText(file) {
  const buf = fs.readFileSync(file);
  return /\.rtf$/i.test(file) ? rtfToText(buf).text : docxToText(buf).text;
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
  const raw = /\.(docx|rtf)$/i.test(file) ? docxText(file) : fs.readFileSync(file, 'utf8');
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
