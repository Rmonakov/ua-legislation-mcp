// Спільне для офлайн-оцінювання (eval-amendments.mjs, eval-references.mjs, eval-effects.mjs, eval-project.mjs, gate.mjs): код сервера
// з будь-якої теки, клієнт порталу, що не робить жодного запиту, набір зв'язків з кешу, читання прикладів і список справ.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { docxToText } from '../../src/docx.js';
import { rtfToText } from '../../src/rtf.js';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Клас клієнта без мережі на основі RadaClient з потрібної теки: картки — з кешу без строку, тексти й довідники — лише з кешу. */
export function cacheOnly(RadaClient, RadaError) {
  return class CacheOnlyClient extends RadaClient {
    constructor(cfg) {
      super({ ...cfg, cardTtlMs: Infinity });
      this.misses = [];
    }

    async _fetch(pathname) {
      let p = pathname;
      try {
        p = decodeURIComponent(pathname);
      } catch {
        /* як є */
      }
      this.misses.push(p);
      throw new RadaError('offline', 'немає в кеші (скрипт не звертається до порталу)');
    }

    async _getConditional(pathname, file) {
      let body;
      try {
        body = fs.readFileSync(file);
      } catch {
        return this._fetch(pathname);
      }
      let contentType = null;
      try {
        contentType = JSON.parse(fs.readFileSync(`${file}.meta.json`, 'utf8')).contentType || null;
      } catch {
        /* немає */
      }
      return { body, contentType, fromCache: true, notModified: true };
    }
  };
}

/**
 * Код сервера з теки repo (типово — ця робоча копія) і все для перевірки без мережі.
 * Кидає помилку з kind: 'no_index', якщо локального переліку документів немає.
 */
export async function openOffline(repo = REPO) {
  const mod = (p) => import(pathToFileURL(path.join(repo, 'src', p)).href);
  const { loadConfig } = await mod('config.js');
  const { RadaClient, RadaError } = await mod('rada-client.js');
  const { IndexStore } = await mod('index-store.js');
  const client = new (cacheOnly(RadaClient, RadaError))(loadConfig());
  const index = new IndexStore(null, client.cfg);
  if (!fs.existsSync(index.file)) {
    throw Object.assign(new Error(`Немає локального переліку документів (${index.file}). Спершу запустіть сервер і виконайте пошук (search_acts).`), { kind: 'no_index' });
  }
  index._load();
  const dicts = await client.getDicts();
  return { mod, client, index, dicts };
}

/** Текст прикладу: .docx і .rtf — «як із Word» (клітинки через табуляцію), .txt і .md — як є. */
export function readInput(file) {
  const buf = fs.readFileSync(file);
  if (/\.docx$/i.test(file)) {
    const r = docxToText(buf);
    const notes = r.numbered ? [`у ${path.basename(file)} ${r.numbered} абзаців з автоматичною нумерацією — номери («1)», «2.») не відтворено`] : [];
    return { text: r.text, notes };
  }
  if (/\.rtf$/i.test(file)) return { text: rtfToText(buf).text, notes: [] };
  if (/\.(txt|md)$/i.test(file)) return { text: buf.toString('utf8').replace(/^﻿/, ''), notes: [] };
  throw new Error(`${path.basename(file)}: підтримуються лише .txt, .docx і .rtf`);
}

/**
 * Список справ (JSON; тримайте поза репозиторієм — у ньому шляхи до службових текстів):
 *   { "amendments": [{ "id", "date": "РРРРММДД", "changes": [файли], "tables": [файли], "labels": [{ "line", "verdict": "справжня" | "хибна" }] }],
 *     "references": [{ "id", "date", "file" }] }
 * Відносні шляхи — від теки списку. shard «2/3» — лише кожна третя справа, починаючи з другої (для паралельного запуску).
 */
export function readCases(listFile, kind, shard = null) {
  const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  const base = path.dirname(path.resolve(listFile));
  const abs = (f) => path.resolve(base, f);
  let cases = list[kind] || [];
  if (shard) {
    const m = String(shard).match(/^(\d+)\/(\d+)$/);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) throw new Error('--shard — у форматі «номер/кількість», напр. 1/3');
    cases = cases.filter((_, i) => i % Number(m[2]) === Number(m[1]) - 1);
  }
  return cases.map((c) => ({ ...c, files: c.files?.map(abs), file: c.file && abs(c.file), changes: c.changes?.map(abs), tables: c.tables?.map(abs) }));
}

/** Чому акт не перевірено: offline — немає в кеші; failed — збій самого коду (помилка без звернення до порталу). */
export const actFailure = (a) => (a?.skipped || /немає в кеші/.test(a?.error || '') ? 'offline' : a?.error ? 'failed' : null);

/** Повна перевірка на списку справ має сенс лише з довідниками: без них вид акта й видавець не визначаються. */
export async function openForCases(src) {
  const code = await openOffline(src ? path.resolve(src) : undefined);
  if (!code.dicts) throw Object.assign(new Error('У кеші немає довідників (typ.txt, organs.txt). Спершу запустіть сервер і виконайте пошук (search_acts).'), { kind: 'no_index' });
  return code;
}

/** Набір зв'язків з кешу (index/links.csv), без перевірки свіжості: оновлює його лише сервер. */
export async function openLinks({ mod, client }) {
  const { LinksStore } = await mod('links.js');
  const links = new LinksStore(null, client.cfg);
  if (!fs.existsSync(links.file)) throw Object.assign(new Error('У кеші немає набору зв\'язків (index/links.csv). Спершу запустіть сервер і викличте get_act_links.'), { kind: 'no_index' });
  links._load();
  if (!links.table?.count) throw Object.assign(new Error('Набір зв\'язків у кеші (index/links.csv) порожній або пошкоджений.'), { kind: 'no_index' });
  links.loadedAt = fs.statSync(links.file).mtimeMs;
  return links;
}

/** Сервер питає про картку кожного з десятків тисяч пов'язаних актів; кеш під час прогону не змінюється, тож читаємо її раз. */
export function rememberCards(client) {
  const peek = client.peekCard.bind(client);
  const seen = new Map();
  client.peekCard = (nreg) => {
    if (!seen.has(nreg)) seen.set(nreg, peek(nreg));
    return seen.get(nreg);
  };
}

/** Короткий відбиток тексту: видно, що елемент той самий чи інший, а самого тексту в результатах немає. */
export const textHash = (s) => (s == null ? null : crypto.createHash('sha256').update(String(s).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12));

export const shorten = (s, n = 110) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Значення параметра командного рядка «--назва значення» або null. */
export const option = (argv, name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? null : null);
