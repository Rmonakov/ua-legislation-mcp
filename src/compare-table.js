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
const HEADING_START = /^(?:Порядок|Положення|Правила|Інструкція|Перелік|Статут|Регламент|Методика|Обов|Вимоги|Технічн|Закон|Кодекс|Конституція|Постанова|Указ|Наказ|Розпорядження)/u;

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
    if (!s || PLACEHOLDER.test(s) || !/\p{L}.*\p{L}/u.test(s)) return;
    if (!block) {
      orphans++;
      return;
    }
    block.paras.push({ text: s, side, line });
  };
  for (let k = 0; k < lines.length; k++) {
    const raw = lines[k];
    const line = k + 1;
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
      if (HEADING_START.test(t)) {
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
      if (cells.length === 2) add(t, cells[0].trim() ? 'left' : 'right', line);
      else add(t, 'unknown', line);
      continue;
    }
    add(cells[0], 'left', line);
    add(cells.slice(1).join(' '), 'right', line);
  }
  return { blocks, wide, orphans };
}

/** Схожість абзаців: частка спільних основ слів (усі слова й номери) від усіх різних основ обох абзаців. */
function similarity(a, b) {
  const A = new Set(stems(a));
  const B = new Set(stems(b));
  if (!A.size || !B.size) return 0;
  let c = 0;
  for (const x of A) if (B.has(x)) c++;
  return c / (A.size + B.size - c);
}

/** Чи є абзац у тексті: цілим рядком, а з «…» усередині — кожен шматок (від 10 символів) як частина тексту. */
function present(para, set, joined) {
  const n = normalizeForMatch(para).t;
  if (set.has(n)) return true;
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
 * @returns {{checked, matched, items: Array<{line, side, status: 'differs'|'not_found', text, official?, against, fragment?}>}}
 */
export function compareBlock(block, before, after) {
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
    if (near) {
      it.official = near;
      it.fragment = changedFragment(near, p.text, 6);
    }
    items.push(it);
  }
  return { checked: block.paras.length, matched, items };
}
