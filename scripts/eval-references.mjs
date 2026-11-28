#!/usr/bin/env node
// Офлайн-перевірка розпізнавання згадок актів на прикладах власника (етап 0.2б).
// До порталу НЕ звертається: бере локальний перелік документів і довідники з кешу сервера.
//
// Використання (Git Bash):
//   node scripts/eval-references.mjs <файл.txt|файл.docx> [...]
// Поруч із прикладом можна покласти <назва>.expected.txt — по одному рядку на згадку, яку знайшла людина
// (фрагмент тексту згадки, напр. «статті 23 Закону України «Про стандартизацію»»; рядки з # — коментарі).
// Скрипт покаже, скільки з них знайдено і що пропущено. Службові тексти тримайте поза репозиторієм.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { loadConfig } from '../src/config.js';
import { decodeCp1251 } from '../src/cp1251.js';
import { IndexStore, titleKey } from '../src/index-store.js';
import { findReferences, normalizeInput } from '../src/references.js';
import { resolveMention } from '../src/check-references.js';
import { fmtDate, statusLabel } from '../src/format.js';

/** Текст із .docx (ZIP + word/document.xml) без сторонніх бібліотек. */
export function docxText(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('не схоже на .docx');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count; k++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === 'word/document.xml') {
      const lnl = buf.readUInt16LE(local + 26);
      const lel = buf.readUInt16LE(local + 28);
      const data = buf.subarray(local + 30 + lnl + lel, local + 30 + lnl + lel + size);
      const xml = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
      return xml
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<w:br[^>]*\/>/g, '\n')
        .replace(/<\/w:p>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('у .docx немає word/document.xml');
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
  const raw = /\.docx$/i.test(file) ? docxText(file) : fs.readFileSync(file, 'utf8');
  const text = normalizeInput(raw);
  const r = findReferences(text, { codes: index.codes() });
  console.log(`\n=== ${path.basename(file)}: згадок ${r.mentions.length}, на себе ${r.selfRefs.length}, ЄС ${r.euActs.length}`);
  const last = {};
  for (const m of r.mentions) {
    let res;
    if (m.anaphor) {
      res = last[m.kind] ? { state: 'found', doc: last[m.kind], via: 'context', issues: [] } : { state: 'not_found', reason: 'не визначено, на що вказує «зазначений»', issues: [] };
    } else res = resolveMention(m, index, dicts);
    if (res.state === 'found' && !m.anaphor) last[m.kind] = res.doc;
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
  for (const s of r.selfRefs) console.log(`  · на себе: р.${s.line} ${s.raw}`);
  for (const e of r.euActs) console.log(`  · ЄС: р.${e.line} ${e.raw}`);
  const expFile = file.replace(/\.(txt|docx)$/i, '.expected.txt');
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
