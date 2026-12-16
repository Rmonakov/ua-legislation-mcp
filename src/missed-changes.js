// Рядки, схожі на зміни до актів, яких розбір (parseInstructions) мовчки не показує: «визнати пункт 5 таким, що втратив
// чинність», «вилучити пункт 9», «скасувати наказ …». Самої зміни тут не розбираємо — лише кажемо людині, що вона є:
// без цього звіт стверджував би «змін не знайдено» (правило 8 CLAUDE.md).

import { ordinalValue } from './structure.js';

const word = (s) => new RegExp(`(?<![\\p{L}'’])(?:${s})(?![\\p{L}])`, 'iu');
const DECLARE = word('визнати|вважати');
const LOST = /втрат(?:ив|ила|ило|или)\s+чинність|(?<!\p{L})(?:нечинн|недійсн)/iu;
const REMOVE = word('вилучити|скасувати|відмінити|анулювати');
const STOP = word('зупинити|припинити|поновити|відновити');
const FORCE = /(?<!\p{L})дію(?!\p{L})/iu;
const LOSES = word('(?:втрача(?:є|ють)|втрат(?:ить|ять))\\s+чинність');
const CHANGE = word('внести');
/** Не зміна, а правило самого проєкту: «орган може скасувати …», «має право вилучити …», «рішення про … скасувати». */
const MODAL = /(?<!\p{L})(?:мож(?:е|уть|на|ливо)|міг|могла|могли|прав[оа]|вправі|зобов['’ʼ]?язан|повин|має|мають|мусить|слід|необхідн|доцільн|дозвол|забороня|відмови|якщо|щоб|з\s+метою|у\s+разі)/iu;
/** «Цей Закон втрачає чинність …» — про сам проєкт, а не про інший акт. */
const ITSELF = /(?<!\p{L})ц(?:ей|я|е|і|ю|ього|ієї)\s+(?:постанов|наказ|закон|указ|розпорядженн|рішенн|поряд|положенн|кодекс)/iu;
const ELEMENT = /(?<![\p{L}'’])(?:(?:під)?пункт|абзац|стат(?:т|ей)|частин|(?:під)?розділ|глав|параграф|додат|реченн|позиці|приміт)\p{L}*/giu;
const WORDS = /(?<![\p{L}])(?:слов[оа]|цифр[аиу]|знаки?|речення|абзац|позиці[юїя])\s+[«"„“]/iu;
const ACT = /(?<![\p{L}])(?:постанов|розпорядженн|наказ|указ|закон|кодекс|порядок|порядк|положенн|правил|інструкці|регламент|перелік|рішенн)\p{L}*(?![\p{L}])[^;]{0,200}?(?:№|(?<!\p{L})від\s+\d|Кабінет|Верховн|Президент|Міністерств|Україн)/iu;
const MARK = /^\s*(?:(?:\d+(?:[-.]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*[.)]|[IVXІХ]+\.|[а-щьюяєіїґ]\))\s*|[–—-]\s+)+/u;

/** Чи названо в уривку елемент акта з номером («пункт 9», «частину другу», «друге речення») або сам акт. */
function hasTarget(s) {
  if (WORDS.test(s) || ACT.test(s)) return true;
  for (const m of s.matchAll(ELEMENT)) {
    const next = s.slice(m.index + m[0].length).trimStart();
    const after = next.split(/[\s,;.]+/u)[0].replace(/[«»"]/g, '');
    const before = s.slice(0, m.index).trimEnd().split(/\s+/u).at(-1);
    if (/^\d/.test(after) || /^[IVXLCІХ]+$/u.test(after) || /^[«"„“]?\p{L}[»"”]?(?:\s|[,.;)]|$)/u.test(next) && !/^[увзйіаоя]\s/iu.test(next)) return true;
    if ((after && ordinalValue(after)) || (before && ordinalValue(before)) || /^додат/iu.test(m[0])) return true;
  }
  return false;
}

const QUOTES = '«»"„“”‟';
/**
 * Текст у лапках — пробілами (довжина рядка не змінюється): назви актів, слова змін, нова редакція. Лапку без пари не
 * закриваємо далекою чужою: інакше решта проєкту стала б «цитатою», і про зміни в ній ніхто б не сказав.
 */
function maskQuotes(text) {
  const out = text.split('');
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!QUOTES.includes(c)) continue;
    const prev = text[i - 1];
    const next = text[i + 1];
    const opens = c === '«' || c === '„' || c === '‟' || ((c === '“' || c === '"') && (prev == null || /[\s(«„“"]/u.test(prev)) && next != null && /[\p{L}\d«„“"(]/u.test(next));
    if (opens) {
      stack.push(i);
      continue;
    }
    if (!stack.length) continue;
    const from = stack.pop();
    const inside = text.slice(from + 1, i);
    const breaks = inside.split('\n').length - 1;
    const block = !text.slice(text.lastIndexOf('\n', from - 1) + 1, from).trim(); // нова редакція — з нового рядка
    if (breaks > 3 && !block) continue;
    for (let k = from + 1; k < i; k++) if (text[k] !== '\n') out[k] = ' ';
  }
  return out.join('');
}

const key = (s) => String(s).toLowerCase().replace(/[^\p{L}\d]+/gu, '');

/**
 * @param {string} text — проєкт, як його передано
 * @param {Array} instructions — результат parseInstructions: про те, що він показав нерозібраним, удруге не кажемо
 * @returns {Array<{line, text, head: boolean}>} head — «Внести … такі зміни:», після якого не розібрано жодної зміни
 */
export function missedChanges(text, instructions) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  const masked = maskQuotes(src).split('\n');
  // Абзац, розірваний на рядки (PDF): продовження — з малої літери, а попередній рядок нічим не закінчено.
  const paras = [];
  masked.forEach((l, i) => {
    if (!l.trim()) return;
    const last = paras.at(-1);
    if (last && last.to === i && /^\s*\p{Ll}/u.test(l) && !MARK.test(l) && !/[.;:!?»"”)]\s*$/u.test(last.text)) {
      last.text += ` ${l.trim()}`;
      last.to = i + 1;
    } else paras.push({ line: i + 1, to: i + 1, text: l });
  });
  const shown = instructions.filter((x) => !x.op).map((x) => ({ line: x.line, key: key(maskQuotes(String(x.raw))) }));
  const out = [];
  for (const p of paras) {
    const body = p.text.replace(MARK, '').replace(/\([^()]*\)/g, ' ');
    for (const part of body.split(/;|\.(?=\s+\p{Lu})/u)) {
      const verb = [DECLARE, REMOVE, STOP, LOSES, CHANGE].map((re) => part.match(re)).filter(Boolean).sort((a, b) => a.index - b.index);
      const hit = verb.find((m) => {
        if (MODAL.test(part.slice(0, m.index))) return false;
        if (DECLARE.test(m[0])) return LOST.test(part);
        if (LOSES.test(m[0])) return !ITSELF.test(part) && hasTarget(part.slice(0, m.index));
        if (STOP.test(m[0])) return FORCE.test(part) && hasTarget(part);
        if (CHANGE.test(m[0])) return /(?<!\p{L})змін[иу](?!\p{L})/iu.test(part) && instructions.every((x) => x.line < p.line);
        return hasTarget(part);
      });
      if (!hit) continue;
      const k = key(part).slice(0, 80);
      if (shown.some((x) => x.line <= p.to && x.key.includes(k))) continue;
      const head = CHANGE.test(hit[0]);
      if (head && shown.some((x) => x.line >= p.line)) continue;
      out.push({ line: p.line, text: lines.slice(p.line - 1, p.to).join(' ').replace(MARK, '').replace(/\s+/g, ' ').trim(), head });
      break;
    }
  }
  return out;
}
