// Порівняльна таблиця (етап 0.2в, крок 3б): звірка колонок з офіційним текстом. Без мережі.
// Вхід — текст, вставлений з Word: клітинки через табуляцію, рядки таблиці — новим рядком. Word вставляє абзаци однієї клітинки
// окремими рядками без табуляції, тож колонку такого абзацу визначити не можна — він звіряється з обома текстами.
// Колонки — як в офіційній формі: «Зміст положення акта законодавства» | «Зміст відповідного положення проєкту акта».

import { normalizeForMatch, parseActHeading } from './amendments.js';
import { stems, stripStamps } from './references.js';
import { changedFragment } from './structure.js';

export const COLUMN_OLD = 'Зміст положення акта законодавства';
export const COLUMN_NEW = 'Зміст відповідного положення проєкту акта';

const COLUMN_HEAD = /зміст\s+(?:відповідного\s+)?положення\s+(?:акта|проєкту|проекту)/iu;
const PLACEHOLDER = /^(?:[.…\s]+|(?:(?:абзац|пункт|підпункт|частина|стаття|положення|норма|речення|слова)\s+)?(?:відсутн|виключен)\p{L}*)[.;]?$/iu;
// Позначки таблиці, яку склав сам сервер (make_comparison_table): це не текст положення.
const SERVER_MARK = /^\[(?:Не складено автоматично|У чинній редакції не знайдено)[^\]]*\]$/u;
const BR = /<br\s*\/?>/iu;
const HEADING_START = /^(?:Порядок|Положення|Правила|Інструкція|Перелік|Статут|Регламент|Методика|Обов|Вимоги|Технічн|Закон|Кодекс|Конституція|Постанова|Указ|Наказ|Розпорядження)/u;
// «Господарський процесуальний кодекс України» — назва кодексу, що не починається словом «Кодекс».
const CODE_TITLE = /^\p{Lu}[\p{Ll}'’-]+\s+(?:[\p{Ll}'’-]+\s+){0,2}кодекс\s+України$/u;

/**
 * Розбір таблиці: блоки за рядками-назвами актів, у кожному — абзаци з колонкою (left / right / unknown).
 * @returns {{blocks: Array<{heading, line, act, attachment, paras: Array<{text, side, line}>}>, wide: number, orphans: number}}
 */
export function parseTable(text, { codes = [] } = {}) {
  const blocks = [];
  let block = null;
  let wide = 0;
  let orphans = 0;
  // Штамп електронного підпису з PDF (на кожній сторінці) — не абзаци таблиці.
  const lines = stripStamps(String(text ?? '')).split(/\r?\n/);
  const add = (t, side, line) => {
    const s = t.replace(/\s+/g, ' ').trim();
    if (!s || PLACEHOLDER.test(s) || SERVER_MARK.test(s) || !/\p{L}.*\p{L}/u.test(s)) return;
    if (!block) {
      orphans++;
      return;
    }
    block.paras.push({ text: s, side, line });
  };
  for (let k = 0; k < lines.length; k++) {
    let raw = lines[k];
    const line = k + 1;
    // Назва акта в таблиці сервера — «| **назва** | |»: жирна перша клітинка, друга порожня (будь-яка назва документа).
    let boldHead = false;
    // Таблиця з «|» між клітинками (Markdown, копія з деяких редакторів): «| старий текст | новий текст |».
    // Markdown-таблиця сервера (make_comparison_table): абзаци клітинки — через <br>, змінені слова — **жирним**.
    if (!raw.includes('\t') && /\S\s*\|\s*\S|^\s*\|/.test(raw)) {
      if (/^\s*\|?\s*:?-{3,}/.test(raw)) continue;
      raw = raw.replace(/^\s*\|/, '').replace(/(?<!\\)\|\s*$/, '').split(/(?<!\\)\|/).join('\t');
      const [c0, ...rest] = raw.split('\t');
      boldHead = /^\s*\*\*[^*][\s\S]*\*\*\s*$/.test(c0) && !c0.trim().slice(2, -2).includes('**') && rest.every((c) => !c.trim());
      raw = raw.replace(/\*\*/g, '').replace(/\\([\\*|])/g, '$1').replace(/&lt;/g, '<');
    }
    const cells = raw.split('\t');
    const nonEmpty = cells.filter((c) => c.trim());
    if (COLUMN_HEAD.test(raw)) continue;
    if (cells.length > 2 && nonEmpty.length > 2) {
      wide++;
      continue;
    }
    if (nonEmpty.length <= 1) {
      const t = (nonEmpty[0] || '').trim();
      // Рядок з однієї клітинки, що називає акт: «Порядок …, затверджений постановою … від … № …».
      // Word розбиває назву на кілька рядків («Положення про …,» / «затверджене постановою …») — пробуємо з наступними.
      if (HEADING_START.test(t) || CODE_TITLE.test(t) || boldHead) {
        let joined = t;
        let used = 0;
        let h = parseActHeading(joined, { codes });
        // Абзац норми закінчується крапкою чи «;» — такий рядок не початок назви, навіть якщо починається словом «Технічний».
        while (!h?.act && !/[.;]$/.test(t) && used < 3 && k + used + 1 < lines.length && !lines[k + used + 1].includes('\t')) {
          used++;
          joined = `${joined} ${lines[k + used].trim()}`;
          h = parseActHeading(joined, { codes });
        }
        if (h?.act) {
          block = { heading: joined, line, act: h.act, attachment: h.attachment, paras: [] };
          blocks.push(block);
          k += used;
          continue;
        }
      }
      for (const p of t.split(BR)) {
        if (cells.length === 2) add(p, cells[0].trim() ? 'left' : 'right', line);
        else add(p, 'unknown', line);
      }
      continue;
    }
    for (const p of cells[0].split(BR)) add(p, 'left', line);
    for (const p of cells.slice(1).join(' ').split(BR)) add(p, 'right', line);
  }
  return { blocks, wide, orphans };
}

// Основи слів абзаців рахуємо раз: таблиця на тисячі абзаців × текст кодексу інакше звіряється хвилинами.
const stemCache = new Map();
const stemSet = (s) => {
  let v = stemCache.get(s);
  if (!v) {
    if (stemCache.size > 50000) stemCache.clear();
    v = new Set(stems(s));
    stemCache.set(s, v);
  }
  return v;
};

/** Схожість абзаців: частка спільних основ слів (усі слова й номери) від усіх різних основ обох абзаців. */
function similarity(a, b) {
  const A = stemSet(a);
  const B = stemSet(b);
  if (!A.size || !B.size) return 0;
  let c = 0;
  for (const x of A) if (B.has(x)) c++;
  return c / (A.size + B.size - c);
}

/** Чи є абзац у тексті: цілим рядком, а з «…» усередині — кожен шматок (від 10 символів) як частина тексту. */
function present(para, set, joined) {
  const n = normalizeForMatch(para).t;
  if (set.has(n)) return true;
  // PDF переносить абзац клітинки на кілька рядків: шматок абзацу (від 20 символів) — частина тексту, а не розбіжність.
  if (n.trim().length >= 20 && joined.includes(n.trim())) return true;
  if (/…|\.\.\./.test(para)) {
    const parts = para.split(/…|\.\.\./).map((x) => normalizeForMatch(x).t.trim()).filter((x) => x.length >= 10);
    return parts.length > 0 && parts.every((x) => joined.includes(x));
  }
  return false;
}

function closest(para, lines) {
  let best = null;
  for (const l of lines) {
    const s = similarity(para, l);
    if (!best || s > best.s) best = { s, line: l };
  }
  return best && best.s >= 0.5 ? best.line : null;
}

/**
 * Звіряє абзаци блоку таблиці з текстом акта до і після змін.
 * @param {{paras}} block
 * @param {string} before — офіційний текст (затвердженого документа чи акта)
 * @param {string} after — той самий текст після застосованих інструкцій
 * @param {{unapplied?: boolean}} opts — частину змін до цього акта сервер не застосував
 * @returns {{checked, matched, items: Array<{line, side, status: 'differs'|'not_found'|'not_applied', text, official?, against, fragment?}>}}
 */
export function compareBlock(block, before, after, { unapplied = false } = {}) {
  const prep = (t) => {
    const lines = t.split('\n').map((x) => x.trim()).filter(Boolean);
    return { lines, set: new Set(lines.map((x) => normalizeForMatch(x).t)), joined: normalizeForMatch(lines.join(' ')).t };
  };
  const B = prep(before);
  const A = prep(after);
  const items = [];
  let matched = 0;
  for (const p of block.paras) {
    const inB = present(p.text, B.set, B.joined);
    const inA = present(p.text, A.set, A.joined);
    const ok = p.side === 'left' ? inB : p.side === 'right' ? inA : inB || inA;
    if (ok) {
      matched++;
      continue;
    }
    // Найближчий абзац: для лівої колонки — у чинному тексті, для правої — у тексті після змін, для невизначеної — де ближче.
    let against = p.side === 'right' ? 'after' : 'before';
    let near = closest(p.text, against === 'after' ? A.lines : B.lines);
    if (p.side === 'unknown') {
      const nearA = closest(p.text, A.lines);
      if (!near || (nearA && similarity(p.text, nearA) > similarity(p.text, near))) {
        near = nearA;
        against = 'after';
      }
    }
    const it = { line: p.line, side: p.side, text: p.text, against, status: near ? 'differs' : 'not_found' };
    // Нова редакція з таблиці відрізняється від абзацу, який проєкт не змінив, а частину змін сервер не застосував
    // (не розпізнано, помилка): розбіжність, найімовірніше, — саме ця незастосована зміна. Не звіряємо поштучно.
    if (near && against === 'after' && unapplied && B.set.has(normalizeForMatch(near).t)) it.status = 'not_applied';
    if (near) {
      it.official = near;
      it.fragment = changedFragment(near, p.text, 6);
    }
    items.push(it);
  }
  // Майже всі абзаци без колонки (текст таблиці з PDF): звірка лише приблизна — людині варто знати чому.
  const noColumns = block.paras.length >= 10 && block.paras.filter((p) => p.side === 'unknown').length > 0.8 * block.paras.length;
  return { checked: block.paras.length, matched, items, noColumns };
}
