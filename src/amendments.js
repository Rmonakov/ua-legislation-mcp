// Рушій змін (етап 0.2в): розбір інструкцій змін до актів. Модуль не звертається до мережі.
// parseInstructions(text) → перелік інструкцій: акт, елемент, операція, аргументи, рядок у тексті.
// Що не вдалося розібрати однозначно, позначається «не розпізнано» (або «не перевіряється автоматично»), а не вгадується.
// Типові формулювання — docs/DEVELOPMENT.md, розділ 5.3.

import { missedChanges } from './missed-changes.js';
import { foreignRows, rowSigns } from './foreign-rows.js';
import { findReferences, prepareText, quoteMatcher, readQuoted, stems, tornDigits, tornList } from './references.js';
import { bareScope, childrenNamed, containerValue, cutNoteText, descendantsOfType, displayNum, dottedDescendants, dottedLines, goneTail, isDottedStub, lawType, lineText, locate, lostSup, nodePath, normalizeNum, noteText, ordinalValue, rowsLabel, skippedLetters, snippetOf, SUBTITLE_END, sameNameAnyCase, supNumbers, supVariantsLabel, tailLines, unreadChild, unreadRow, unsureLetters, unsureText, excludedRows, wholeLines } from './structure.js';
import { cyrillicLook, LIST_LETTERS } from './text.js';

// ─── Елементи ──────────────────────────────────────────────────────────────

const ELEM_KINDS = [
  ['підпункт', 'subpoint'], ['пункт', 'point'], ['підрозділ', 'subsection'], ['розділ', 'section'], ['статт', 'article'],
  ['стате', 'article'], ['частин', 'para'], ['абзац', 'subpara'], ['глав', 'chapter'], ['примітк', 'note'], ['речен', 'sentence'], ['параграф', 'paragraph'],
];
const NOM = {
  paragraph: 'параграф', section: 'розділ', subsection: 'підрозділ', chapter: 'глава', article: 'стаття', para: 'частина', point: 'пункт', subpoint: 'підпункт', item: 'підпункт',
  subpara: 'абзац', note: 'примітка', sentence: 'речення', title: 'назва', preamble: 'вступна частина', operative: 'постановляюча частина',
};
const GEN = {
  paragraph: 'параграфа', section: 'розділу', subsection: 'підрозділу', chapter: 'глави', article: 'статті', para: 'частини', point: 'пункту', subpoint: 'підпункту', item: 'підпункту',
  subpara: 'абзацу', note: 'примітки', sentence: 'речення', title: 'назви', preamble: 'вступної частини', operative: 'постановляючої частини',
};
const RANK = { section: 2, paragraph: 5, subsection: 3, chapter: 4, article: 6, para: 7, point: 8, subpoint: 9, item: 10, subpara: 11, note: 11, sentence: 12, heading: 12 };
// Назва (заголовок) є лише в статті, главі, розділі, підрозділі.
const HAS_HEADING = new Set(['section', 'subsection', 'chapter', 'article']);
// Частини акта без номера: назва, вступна й постановляюча частини постанови; назва затвердженого документа.
const SPECIAL = new Set(['title', 'preamble', 'operative', 'parts']);

/** «пункти», «частини», «статті», «речення». */
const NOM_MANY = { article: 'статті', note: 'примітки', sentence: 'речення' };
const nomMany = (type) => NOM_MANY[type] ?? `${NOM[type].replace(/а$/u, '')}и`;

/** Вид елемента за словом у будь-якому відмінку: «абзаці» → subpara; інакше null. */
export function elemKind(word) {
  const w = String(word ?? '').toLowerCase();
  for (const [stem, type] of ELEM_KINDS) if (w.startsWith(stem) && /^\p{L}*$/u.test(w)) return type;
  return null;
}

/** Слово елемента в орудному відмінку («абзацом», «статтею», «пунктами») — новий елемент у «доповнити … такого змісту». */
const isInstrumental = (word) => elemKind(word) && (/(ом|ами|ою|ею|ями)$/i.test(word) || /^реченням$/i.test(word));

/** Назва елемента без номера («статтю», «пункт», «у пункті») — елемент з області заголовка («у статті 221:»); інакше null. */
function bareKind(text) {
  const w = String(text ?? '').trim().replace(/^(?:у|в|до)\s+/iu, '').replace(/[,;:.]+$/u, '');
  return /^\p{L}+$/u.test(w) && !PLURAL.test(w) ? elemKind(w) : null;
}

/** Область заголовка до найглибшого елемента цього виду («у статті 221: … у частині 2:» + «статтю» → стаття 221), або null. */
function scopeUpTo(scope, kind) {
  for (let k = (scope?.length || 0) - 1; k >= 0; k--) if (scope[k].type === kind) return scope.slice(0, k + 1);
  return null;
}

/** Посилання для structure.locate з кроків (від більшого до меншого): [{point,9},{subpara,3}] → «абзац 3 пункту 9». */
export function toRef(steps) {
  const num = (s) => (/^\p{L}$/u.test(s.num) ? `«${s.num}»` : s.num);
  return [...steps]
    .reverse()
    .map((s, k) => {
      const W = k === 0 ? NOM : GEN;
      if (s.type === 'heading') return W.title;
      if (s.type === 'parts') return `${s.parts.map((p) => W[p]).join(' і ')} ${s.owner}`;
      if (SPECIAL.has(s.type)) return `${W[s.type]} ${s.owner}`;
      if (s.unread) return s.unread;
      if (s.titled && !s.num) return `${W[s.type]} «${s.titled}»`; // номер — за назвою в офіційному тексті (nameSections)
      return `${W[s.type]} ${num(s)}`;
    })
    .join(' ');
}

const SPECIAL_PART = [
  [/^назв/iu, 'title'],
  [/^(?:вступн|преамбул)/iu, 'preamble'],
  [/^(?:постановляюч|резолютивн)/iu, 'operative'],
];

/**
 * «назву постанови», «вступну та постановляючу частини постанови», «у назві та постановляючій частині постанови», «у назві Порядку»
 * → по кроку на кожну частину: {type: 'title'|'preamble'|'operative', of: 'act'|'attachment', owner}. Інакше null.
 */
export function parseSpecialTargets(phrase) {
  const words = String(phrase ?? '').replace(/[’ʼ`´]/g, "'").replace(/,/g, ' , ').split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const parts = [];
  for (let k = PREP.test(words[0]) ? 1 : 0; k < words.length - 1; k++) {
    const w = words[k].toLowerCase();
    const sp = SPECIAL_PART.find(([re]) => re.test(w));
    if (sp) {
      if (!parts.includes(sp[1])) parts.push(sp[1]);
      continue;
    }
    if (CONNECT.test(w) || /^частин\p{L}*$/u.test(w)) continue;
    return null;
  }
  if (!parts.length) return null;
  const owner = words[words.length - 1];
  const ow = owner.toLowerCase().replace(/[^\p{L}']/gu, '');
  let of = null;
  if (/^(?:постанов|розпорядженн)\p{L}*$/u.test(ow)) of = 'act';
  else if (ATTACH_WORD.test(ow)) of = 'attachment';
  if (!of || (of === 'attachment' && parts.some((p) => p !== 'title'))) return null;
  return { ok: true, list: parts.map((type) => [{ type, num: '', of, owner }]) };
}

/** Уточнює область заголовка: [стаття 287] + [частина 3] → [стаття 287, частина 3]; [стаття 287, частина 3] + [частина 4] → [стаття 287, частина 4]. */
function nest(prev, next) {
  if (!prev?.length) return next;
  const first = RANK[next[0].type] ?? 0;
  let k = prev.length;
  while (k > 0 && (RANK[prev[k - 1].type] ?? 0) >= first && !inDotted(prev[k - 1], next[0])) k--;
  return [...prev.filter((s, i) => (i < k || unreadTitle(s, next[0])) && !needless(s, next[0])), ...next];
}

/**
 * Крок із заголовка, якого не прочитано (unreadHead), для елемента t не потрібен: розділ (глава) — для статті, бо номери статей в акті єдині;
 * назва («у назві Порядку:») — для пункту чи іншого номера нижче (але не для «абзацу другого»: чий він, не видно).
 */
const needless = (s, t) => Boolean(s.unread) && ((t.type === 'article' && RANK[s.type] < RANK.article) || (s.type === 'heading' && RANK[t.type] <= RANK.item));
/** Непрочитана назва над абзацом, реченням чи приміткою (t): лишається, хоч за рангом вона не вище. */
const unreadTitle = (s, t) => Boolean(s.unread) && s.type === 'heading' && t.type !== 'heading' && !needless(s, t);

/**
 * «У підпункті 73.3.1 пункту 73.3: … підпункт 9 …» — підпункт «9)» чи «б)» лежить усередині крапкового підпункту
 * (Податковий кодекс), а не поруч із ним, тож крапковий крок області лишається.
 */
const inDotted = (s, t) => isDotted(s.num) && (s.type === 'point' || s.type === 'subpoint') && !isDotted(t.num) && (t.type === 'subpoint' || t.type === 'item');

/** «у статті 292: у частині 2: назву …» — назва належить статті (главі, розділу), а не частині: кроки між ними прибираємо. */
function headingOf(steps) {
  if (steps?.[steps.length - 1]?.type !== 'heading') return steps;
  let k = steps.length - 2;
  while (k >= 0 && !HAS_HEADING.has(steps[k].type)) k--;
  return k < 0 ? steps : [...steps.slice(0, k + 1), steps[steps.length - 1]];
}

/** Об'єднує область із заголовка («у пункті 9:») з елементом інструкції («абзац третій») → «абзац 3 пункту 9». */
export function compose(scope, target) {
  if (!scope?.length) return target;
  if (!target?.length) return scope;
  // «у статті 34: … у частині третій: …» + «частину четверту» → частина 4 статті 34: вищі рівні області лишаються.
  const first = RANK[target[0].type] ?? 0;
  return [...scope.filter((s) => ((RANK[s.type] ?? 0) < first || inDotted(s, target[0]) || unreadTitle(s, target[0])) && !needless(s, target[0])), ...target];
}

const DASH = /^[-–—‐]$/;
// Назва елемента в множині: «підпункти», «пунктів», «абзацами». «Статті», «частини» — і однина, тож для них лише непрямі відмінки.
const PLURAL = /^(?:(?:підпункт|пункт|абзац|розділ|підрозділ)(?:и|ів|ам|ами|ах)|(?:статт|частин|глав)(?:ям|ями|ях|ам|ами|ах)|статей)$/iu;
const CONNECT = /^(і|та|й|,)$/i;
/** Назва елемента в називному чи знахідному відмінку («пункт», «частину», «частини першу») — елемент, а не його область. */
function accusativeEl(word, next) {
  if (/^(?:(?:під)?пункти?|абзаци?|(?:під)?розділи?|частину|статтю|главу|речення)$/iu.test(word)) return true;
  return /^(?:частини|статті|глави)$/iu.test(word) && /у$/iu.test(next || '') && Boolean(ordinalValue(next));
}
const PREP = /^(у|в|до|з)$/i;

// Частина номера: «23», «2¹», «26-5», «172¹⁻¹». Крапковий номер — кілька частин через крапку: «73.3.1», «14.1.56¹».
const NUM_PART = '\\d+(?:-\\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:⁻[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*';
const NUM_RE = new RegExp(`^${NUM_PART}(?:\\.${NUM_PART})*$`, 'u');
const isDotted = (num) => /^\d[\d-]*(?:\.\d[\d-]*)+$/.test(String(num ?? ''));
/** «14.1.71-1» → {prefix: «14.1», last: «71-1»}; не крапковий — null. */
const dottedParts = (num) => (isDotted(num) ? { prefix: String(num).slice(0, String(num).lastIndexOf('.')), last: String(num).slice(String(num).lastIndexOf('.') + 1) } : null);

const TENS = { двадцять: 20, тридцять: 30, сорок: 40, "п'ятдесят": 50, шістдесят: 60, сімдесят: 70, вісімдесят: 80, "дев'яносто": 90 };
// «сороковим», «п'ятдесяті» — круглі десятки, яких не знає ordinalValue.
const ROUND = /^(сороков|п'ятдесят|шістдесят|сімдесят|вісімдесят|дев'яност)(?:ий|ій|ого|ому|им|ім|а|у|ої|ою|е|і|их|ими)$/iu;
const ROUND_OF = { сороков: 40, "дев'яност": 90 };

/** Номер елемента з одного слова: «23», «2¹», «26-5», «73.3.1», «VI», ««а»», «третьому». «двадцять» — десятки, далі одиниці. */
function numOf(tok) {
  const t = tok.replace(/[,;:.]+$/, '');
  if (NUM_RE.test(t)) return { num: normalizeNum(t) };
  if (/^[IVXLC]+$/.test(t.replace(/І/g, 'I').replace(/Х/g, 'X'))) return { num: t.replace(/І/g, 'I').replace(/Х/g, 'X'), roman: true };
  const q = t.match(/^[«"„“]([а-щьюяєіїґ])[»"“”]$/u);
  if (q) return { num: q[1] };
  const low = t.toLowerCase().replace(/[’ʼ`´]/gu, "'");
  if (Object.hasOwn(TENS, low)) return { tens: TENS[low] };
  const round = low.match(ROUND)?.[1];
  const v = round ? ROUND_OF[round] ?? TENS[round] : ordinalValue(t);
  if (v) return { num: String(v), ord: true };
  return null;
}

/**
 * Перелік елементів із фрази в будь-якому відмінку: «абзаци третій-четвертий пункту 26⁵», «абзац четвертий підпункту 1 пункту 8,
 * підпункт 2¹ пункту 9 та підпункт 3 пункту 10». Суворо: невідоме слово (крім прийменника на початку) — відмова. max — найбільше елементів
 * у діапазоні й усього (перенумеровують і по кілька десятків абзаців).
 * @returns {{ok:true, list: Array<Array<{type,num}>>} | {ok:false, error}}
 */
export function parseTargets(phrase, { allowDup = false, max = 30, strayDash = false } = {}) {
  // «у другому реченні абзацу першого» — номер речення перед словом: переставляємо («реченні другому абзацу першого»).
  const raw = String(phrase ?? '')
    .replace(/[’ʼ`´]/g, "'")
    .replace(/§\s*(?=\d)/gu, 'параграф ') // «пункт 1 § 32» (Регламент Кабінету Міністрів)
    .replace(/[‒−]/gu, '–')
    // «п'ятий-дев'ятий», «дев'ятим –одинадцятим», «перший–двадцять четвертий»: тире між порядковими словами — діапазон за будь-яких пробілів
    // (#224). «двадцять-перший» — ні: «двадцять» саме по собі не номер.
    .replace(/([\p{L}']+)\s*[-–—‐](?:\s*[-–—‐])*\s*(?=([\p{L}']+))/gu, (m, a, b) => (numOf(a)?.ord && (numOf(b)?.ord || numOf(b)?.tens) ? `${a} – ` : m))
    .trim()
    .replace(/^((?:у|в)\s+)?(\p{L}+)\s+(речен\p{L}*)(?=\s|$)/iu, (m, p, ord, w) => (ordinalValue(ord) ? `${p || ''}${w} ${ord}` : m));
  if (!raw) return { ok: false, error: 'немає елемента' };
  // «20–23» — діапазон; «26-5», «5-1» — надрядковий номер, не діапазон.
  const words = raw
    .replace(/,/g, ' , ')
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => {
      const d = w.match(/^(\d+)[–—](\d+)$/);
      if (d) return [d[1], '–', d[2]];
      return [w];
    });
  const pieces = [];
  let groups = null;
  let g = null;
  let outer = null;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    // «у частині третій статті 84, у частині другій статті 86» — прийменник і після коми чи сполучника.
    if (PREP.test(w) && (k === 0 || CONNECT.test(words[k - 1]))) continue;
    // «пункті 7 частини 1 другої статті 40» — цифра перед порядковим словом: PDF переніс сюди надрядковий номер (40¹).
    // Не вгадуємо, до чого він належить: цей елемент переліку позначаємо, решту розбираємо.
    if (/^\d+$/.test(w) && ordinalValue(String(words[k + 1] || '').replace(/[,;:.]+$/, ''))) {
      if (!pieces.length) return { ok: false, error: LOST_SUP };
      pieces[pieces.length - 1].lostSup = true;
      continue;
    }
    // «пункт 3 1 статті 5», «доповнити пунктом 2 53» — два числа поспіль без коми чи сполучника: PDF розірвав
    // надрядковий номер (3¹, 2⁵³). Не вгадуємо: усю фразу — «не розпізнано» (позначка елемента переліку тут не годиться —
    // номер нового елемента нею не позначається).
    if (/^\d+$/.test(w) && /^\d+(?:-\d+)*$/.test(words[k - 1] || '') && g?.nums.length) return { ok: false, error: LOST_SUP };
    // «назву статті 5», «у назві та частині першій статті 540» — назва (заголовок) статті, глави, розділу; без номера.
    if (/^назв\p{L}*$/iu.test(w.replace(/[,;:.]+$/, ''))) {
      const prev = words[k - 1];
      if (!groups || (prev && CONNECT.test(prev))) {
        groups = [];
        pieces.push(groups);
      }
      g = { type: 'heading', nums: [''], plural: false };
      groups.push(g);
      continue;
    }
    const kind = elemKind(w.replace(/[,;:.]+$/, ''));
    if (kind && !outer && PREP.test(words[0]) && pieces.length === 1 && groups?.length && groups.every((x) => x.nums.length) && numOf(words[k - 1] || '') && accusativeEl(w.replace(/[,;:.]+$/, ''), words[k + 1])) {
      // «у статті 84 частини першу та четверту», «у частині першій статті 1 пункт 2» — спершу область (місцевий
      // відмінок), далі сам елемент (знахідний): область — зовнішні кроки, а не внутрішні.
      outer = groups;
      groups = [];
      pieces.length = 0;
      pieces.push(groups);
      g = { type: kind, nums: [], plural: PLURAL.test(w.replace(/[,;:.]+$/, '')) };
      groups.push(g);
      continue;
    }
    if (kind) {
      // Нова частина переліку: «…, підпункт 2¹ пункту 9», «…, у пункті 3» — назва елемента після сполучника.
      const prev = k > 1 && PREP.test(words[k - 1]) ? words[k - 2] : words[k - 1];
      if (!groups || (prev && CONNECT.test(prev))) {
        groups = [];
        pieces.push(groups);
      }
      g = { type: kind, nums: [], plural: PLURAL.test(w.replace(/[,;:.]+$/, '')) };
      groups.push(g);
      continue;
    }
    if (!g) return { ok: false, error: `не вдалося прочитати «${raw}»` };
    if (CONNECT.test(w)) {
      if (w === 'І' && (RANK[g.type] ?? 0) < RANK.article) g.loneI = true; // «розділів І V»: сполучник чи номер — розділ IV, V чи I і V
      continue;
    }
    // «підпункти 4-13» (звичайний дефіс) — діапазон, бо назва в множині; «пункт 26-5» — надрядковий номер 26⁵.
    // «статті 92-95», «частини 2-4» — теж діапазон, хоч «статті» буває й одниною: надрядковий номер (92-1) менший за основний.
    // Лише коли це перший елемент фрази («статті 92-95 викласти»), а не область («пункт 2 статті 26-5» — стаття 26⁵).
    const pluralish = g.plural || (/^(?:статті|частини|глави)$/iu.test(words[k - 1] || '') && g.nums.length === 0 && g === groups[0]);
    const hy = pluralish && w.replace(/[,;:.]+$/, '').match(/^(\d+)-(\d+)$/);
    if (hy && Number(hy[2]) > Number(hy[1]) && Number(hy[2]) - Number(hy[1]) <= max) {
      for (let x = Number(hy[1]); x <= Number(hy[2]); x++) g.nums.push(String(x));
      continue;
    }
    if (/^⟦\d+⟧$/.test(w) && g.type === 'section') continue; // назва розділу в лапках
    const n = numOf(w);
    if (n?.tens) {
      const next = numOf(words[k + 1] || '');
      if (next?.ord && Number(next.num) < 10) {
        g.nums.push(String(n.tens + Number(next.num)));
        k++;
        continue;
      }
      return { ok: false, error: `не вдалося прочитати номер у «${raw}»` };
    }
    if (n && !n.tens) {
      g.nums.push(n.num);
      continue;
    }
    // Зайве тире в кінці фрази: «абзац другий – вважати відповідно абзацом третім».
    if (DASH.test(w) && k === words.length - 1 && g.nums.length) continue;
    // «… вважати відповідно абзацами – вісімнадцятим – двадцятим»: тире одразу після назви елемента зайве — кількість номерів звірить checkRenumber. В
    // інших змінах («пункти – 5 виключити») так губиться перший номер.
    if (strayDash && DASH.test(w) && !g.nums.length) continue;
    if (DASH.test(w)) {
      const prev = g.nums[g.nums.length - 1];
      let next = numOf(words[k + 1] || '');
      let used = 1;
      // «підпункти 14.1.3 – 14.1.5» — крапкові номери з тим самим початком: діапазон за останньою частиною.
      const dp = dottedParts(prev);
      const dn = next && dottedParts(next.num);
      if (dp && dn) {
        // «підпункти 14.1.231 – 14.1.231»: у тексті з PDF загубилися надрядкові номери (14.1.231¹ – 14.1.231⁴).
        if (dp.prefix === dn.prefix && dp.last === dn.last) return { ok: false, error: LOST_SUP };
        if (dp.prefix !== dn.prefix || !/^\d+$/.test(dp.last) || !/^\d+$/.test(dn.last) || Number(dn.last) <= Number(dp.last) || Number(dn.last) - Number(dp.last) > max) {
          return { ok: false, error: `не вдалося прочитати діапазон у «${raw}»` };
        }
        for (let x = Number(dp.last) + 1; x <= Number(dn.last); x++) g.nums.push(`${dp.prefix}.${x}`);
        k += 1;
        continue;
      }
      if (next?.tens) {
        const u = numOf(words[k + 2] || '');
        next = u?.ord && Number(u.num) < 10 ? { num: String(next.tens + Number(u.num)) } : null;
        used = 2;
      }
      if (!prev || !next || !/^\d+$/.test(prev) || !/^\d+$/.test(next.num) || Number(next.num) <= Number(prev) || Number(next.num) - Number(prev) > max) {
        return { ok: false, error: `не вдалося прочитати діапазон у «${raw}»` };
      }
      for (let x = Number(prev) + 1; x <= Number(next.num); x++) g.nums.push(String(x));
      k += used;
      continue;
    }
    return { ok: false, error: `незрозуміле слово «${w}» у «${raw}»` };
  }
  if (!pieces.length) return { ok: false, error: `не знайдено елемента в «${raw}»` };
  let outerSteps = [];
  if (outer) {
    if (outer.some((x) => x.nums.length !== 1)) return { ok: false, error: `кілька елементів в області «${raw}»` };
    outerSteps = [...outer].reverse().map((x) => ({ type: x.type, num: x.nums[0], ...(x.loneI && { loneI: true }) }));
  }
  // «у назві та частині першій статті 540», «у пункті 3 частини другої, частині п'ятій статті 301» — статтю (главу, розділ)
  // названо лише в останньому елементі переліку: беремо її з найближчого наступного, де вона є.
  pieces.forEach((p, i) => {
    if (p.some((x) => HAS_HEADING.has(x.type))) return;
    const next = pieces.slice(i + 1).find((q) => q.some((x) => HAS_HEADING.has(x.type)));
    if (next) p.push(...next.filter((x) => HAS_HEADING.has(x.type)));
  });
  const list = [];
  for (const groupsOf of pieces) {
    if (groupsOf.some((x) => !x.nums.length)) return { ok: false, error: `елемент без номера в «${raw}»` };
    // «пункти 10 та 10» — у тексті з PDF загубилися надрядкові номери (10¹ та 10²): не вгадуємо.
    if (!allowDup && groupsOf.some((x) => new Set(x.nums).size !== x.nums.length)) return { ok: false, error: `однакові номери в «${raw}» — ${LOST_SUP}` };
    // Групи йдуть від меншого до більшого («абзац 3 пункту 9»); розгортаємо переліки (не більше max).
    let acc = [outerSteps];
    for (const grp of [...groupsOf].reverse()) {
      const next = [];
      for (const a of acc) for (const num of grp.nums) next.push([...a, { type: grp.type, num, ...(grp.loneI && { loneI: true }) }]);
      acc = next;
      if (acc.length > max) return { ok: false, error: `забагато елементів у «${raw}»` };
    }
    if (groupsOf.lostSup) for (const a of acc) a.lostSup = true;
    list.push(...acc);
  }
  return { ok: true, list };
}

// ─── Лапки ─────────────────────────────────────────────────────────────────

const OPEN_RE = /[«„“"]/;
// «статтями 90 —92 , 90 , 1 2 3 10 95»: пробіл перед комою після числа чи три окремі числа підряд.
const TORN_WORDS = /\d\s+,\s*(?:\d|$)|(?<!\S)\d{1,2}(?:\s+\d{1,2}){2,}(?!\S)/u;
const LOST_SUP = 'у тексті з PDF загубилися надрядкові номери (цифри на початку рядка) — перевірте номери вручну або передайте текст із Word';
const CONTENT_HEAD = /(?:(?:такого|наступного)\s+змісту|(?<!\p{L})[ув]\s+(?:(?:такій|новій|наступній)\s+)?редакції|реченн(?:ям|ями))\s*:?\s*$/iu;
const CLOSES_LINE = /[»”"“][\s.;,]*$/u;

/**
 * Кінець речення, що складається (cur у splitLine), — щоб перевіряти, чим cur закінчується, не переглядаючи його цілком:
 * на рядку з тисячами лапок, «.» чи «:» такі перевірки повторюються тисячі разів, і час ріс квадратично.
 * tail — останні знаки cur, кожен проміжок пробілів стиснуто до одного (у ньому щонайменше 24 непробільні знаки або весь cur);
 * state — чи cur закінчується на ⟦число⟧ (стан 3).
 */
function curEnd() {
  let tail = '';
  let state = 0; // 0 — інше, 1 — після «⟦», 2 — після «⟦» і цифр, 3 — після «⟦цифри⟧»
  return {
    add(x) {
      for (const ch of x) {
        if (/\s/.test(ch)) {
          if (!tail.endsWith(' ')) tail += ' ';
        } else tail += ch;
        if (ch === '⟦') state = 1;
        else if (ch >= '0' && ch <= '9' && (state === 1 || state === 2)) state = 2;
        else state = ch === '⟧' && state === 2 ? 3 : 0;
      }
      if (tail.length > 256) tail = tail.slice(-160);
    },
    reset() {
      tail = '';
      state = 0;
    },
    /** CONTENT_HEAD.test(cur): збіг займає не більше 15 непробільних знаків, а стиснуті пробіли на нього не впливають. */
    contentHead: () => CONTENT_HEAD.test(tail),
    /** /(?:\p{Ll}{4,}|⟦\d+⟧)$/u.test(cur). */
    wordOrMark: () => state === 3 || /\p{Ll}{4}$/u.test(tail),
    /** Те саме, а далі пробіл: «… такого змісту: «…» . У зв'язку з цим». */
    spaced: () => /(?:\p{Ll}{4}|⟦\d+⟧) $/u.test(tail),
    /** cur — перенумерація, у якій уже названо нові номери: «… вважати відповідно абзацами шостим – десятим», «… пунктами 2 – 3». */
    renumbered: () => /\s[ув]важати\s.*(?:\p{L}(?:им|ім|ою|ми)|\d) ?$/iu.test(tail),
  };
}

// «У зв'язку з цим (із цим, із чим, з викладеним) …» — початок перенумерації (#224).
const RENUMBER_LEAD = "(?:у|в)\\s+зв\\s?['’ʼ`´]\\s?язку\\s+(?:з|із|зі)\\s+(?:цим|чим|тим|викладеним|зазначеним)(?!\\p{L})";
// Дія вже названа: далі «у зв'язку з цим …» — нова зміна, а не продовження («слова «…» у зв'язку з цим виключити»).
const DONE_VERB = /(?:^|\s)(?:доповнити|викласти|виключити|замінити)(?!\p{L})/iu;
const LEAD_NEXT = new RegExp(`^\\s+${RENUMBER_LEAD}`, 'iu');
/** Далі в рядку s — «у зв'язку з цим … вважати …», яке можна прочитати окремо; «… перенумерувати» лишається разом зі зміною: людина бачить усе. */
const renumberAhead = (s) => LEAD_NEXT.test(s.slice(0, 60)) && /^[^;]*?\s[ув]важати(?!\p{L})/iu.test(s.slice(0, 600));
// Нове речення після « .»: перенумерація чи зміна, що починається назвою елемента.
const CHANGE_NEXT = new RegExp(`^\\s+(?:${RENUMBER_LEAD.replace('(?:у|в)', '[УВ]')}|(?:Абзац|Пункт|Підпункт|Частин|Статт|Розділ|Підрозділ|Глав)\\p{L}*\\s)`, 'u');
// Наступна зміна з малої літери одразу після перенумерації: «… одинадцятим. в абзаці чотирнадцятому …».
const LOW_NEXT = /^\s+(?:(?:у|в)\s+\p{L}|після\s|доповнити\s|слов[ао]\s|(?:під)?пункт|абзац|частин|статт|\p{L}+\s+речення)/u;

/** Чи відкриває лапка в позиції k (як у readQuoted: перед нею пробіл/початок/дужка, після — не пробіл). */
function opensAt(s, k) {
  const c = s[k];
  if (c === '«' || c === '„') return true;
  if (c !== '“' && c !== '"') return false;
  const prev = s[k - 1];
  const next = s[k + 1];
  return (prev == null || /[\s(«„“":]/.test(prev)) && next != null && !/\s/.test(next);
}

/**
 * Рядок → речення-інструкції: межі — «;» поза лапками. Лапки замінюються на ⟦k⟧, їхній текст — у quotes.
 * Якщо лапка після «такого змісту:» / «в такій редакції:» не закривається в рядку — текст продовжується в наступних рядках.
 */
// Після цих слів у лапках — слова з тексту акта, а не новий зміст: «слова «…», «після слова «…», «знаками та цифрами «…».
const WORDS_BEFORE = /(?<!\p{L})(?:слов(?:о|а|ом|ами|у)?|слів|цифр(?:а|и|у|ою|ами)?|знак(?:и|ів|ом|ами)?|символ(?:и|ів|ом|ами)?|літер(?:а|и|у|ою|ами)?|назв(?:а|у|ою))\s*$/iu;
// Після закривної лапки цих слів: далі — дія, наступні слова чи кінець зміни.
const WORDS_AFTER = /^\s*(?:$|[;.](?:\s|$)|(?:,\s*)?(?:(?:а|та|і|й)\s+)?(?:відповідно\s+)?(?:замінити|виключити|доповнити|додати|після\s+сл|слов[оа]\s|слов(?:ом|ами)\s|цифр))/iu;
/**
 * «слова «компанію «Вулик» замінити …» — дві однакові закривні лапки поспіль пишуть як одну (правопис), тож пари відкривній немає (#272).
 * Кінець шукаємо за граматикою: перша закривна лапка, до якої не вистачає рівно однієї закривної, а далі — дія чи кінець зміни.
 * @returns {number} позиція цієї лапки або -1
 */
function sharedClose(line, k) {
  let depth = 1;
  for (let j = k + 1; j < line.length && j - k < 3000; j++) {
    const c = line[j];
    if (!/[«„“"»”]/u.test(c)) continue;
    if (c === '«' || c === '„' || (/[“"]/u.test(c) && opensAt(line, j))) {
      depth++;
      if (depth > 2) return -1;
    } else {
      depth--;
      if (depth === 1 && WORDS_AFTER.test(line.slice(j + 1, j + 60))) return j;
      if (depth < 1) return -1;
    }
  }
  return -1;
}

function splitLine(line, quotes) {
  const clauses = [];
  let cur = '';
  let curStart = 0;
  let paren = 0;
  let k = 0;
  let quoted = null; // лапки рядка розбираються один раз, на першій відкривній
  const end = curEnd();
  let verbFixed = false; // у cur є дієслово VERB_RE, і дописаний текст цього не змінить
  const hasVerb = () => {
    if (verbFixed) return true;
    const m = VERB_RE.exec(cur);
    // Збіг, після якого в cur ще є знак, лишається збігом, хоч би що дописали далі.
    verbFixed = !!m && m.index + m[0].length < cur.length;
    return !!m;
  };
  const flush = (from) => {
    clauses.push({ text: cur, start: curStart });
    cur = '';
    end.reset();
    verbFixed = false;
    curStart = from;
  };
  while (k < line.length) {
    const c = line[k];
    if (OPEN_RE.test(c) && opensAt(line, k)) {
      quoted ??= quoteMatcher(line, 100000);
      const q = quoted(k);
      if (q) {
        quotes.push(line.slice(k + 1, q.end - 1));
        (quotes.spans ??= []).push([k + 1, q.end - 1]);
        cur += `⟦${quotes.length - 1}⟧`;
        end.add(`⟦${quotes.length - 1}⟧`);
        k = q.end;
        // «… такого змісту: «….» У зв'язку з цим абзаци …» — крапка лишилася в лапках.
        if (paren === 0 && renumberAhead(line.slice(k)) && DONE_VERB.test(cur)) flush(k);
        continue;
      }
      if (end.contentHead()) {
        // Текст нового змісту без закривної лапки в цьому рядку.
        clauses.push({ text: cur, start: curStart, open: line.slice(k + 1) });
        return clauses;
      }
      const shared = WORDS_BEFORE.test(line.slice(Math.max(curStart, k - 24), k)) ? sharedClose(line, k) : -1;
      if (shared > 0) {
        quotes.push(line.slice(k + 1, shared + 1));
        (quotes.spans ??= []).push([k + 1, shared + 1]);
        (quotes.shared ??= new Set()).add(quotes.length - 1);
        cur += `⟦${quotes.length - 1}⟧`;
        end.add(`⟦${quotes.length - 1}⟧`);
        k = shared + 1;
        continue;
      }
    }
    // Дужки з джерелами опублікування («(Офіційний вісник України, 2012 р., № 23, ст. 881; 2015 р., …)») не ріжемо.
    if (c === '(') paren++;
    if (c === ')' && paren > 0) paren--;
    // «;» і «. » перед великою літерою після звичайного слова («виключити. У зв'язку з цим …») — межі речень;
    // «:» після заголовка без дієслова («у пункті 9: абзац перший …» — PDF зшив рядки) — теж.
    // Обидві перевірки потрібні лише поза дужками: у дужках їх не рахуємо (на тисячах «:» чи «.» у дужках це було б квадратично).
    const sentenceEnd = paren === 0 && c === '.' && ((/^\s+\p{Lu}/u.test(line.slice(k + 1, k + 4)) && (end.wordOrMark() || (end.spaced() && CHANGE_NEXT.test(line.slice(k + 1, k + 61)))))
      || (LOW_NEXT.test(line.slice(k + 1, k + 61)) && end.renumbered()));
    // «абзац третій виключити, у зв'язку з цим абзаци … вважати …» — друга половина речення — окрема зміна.
    const renumberNext = paren === 0 && c === ',' && renumberAhead(line.slice(k + 1)) && DONE_VERB.test(cur);
    const headerEnd = paren === 0 && c === ':' && /\S/.test(line.slice(k + 1)) && !OPEN_RE.test(line.slice(k + 1).trim()[0]) && !hasVerb();
    if (headerEnd && paren === 0) {
      clauses.push({ text: `${cur}:`, start: curStart });
      cur = '';
      end.reset();
      verbFixed = false;
      k++;
      curStart = k;
      continue;
    }
    if (paren === 0 && (c === ';' || sentenceEnd || renumberNext)) {
      k++;
      flush(k);
      continue;
    }
    cur += c;
    end.add(c);
    k++;
  }
  if (cur.trim()) clauses.push({ text: cur, start: curStart });
  return clauses;
}

/**
 * Глибина лапок після тексту s (від from до to), починаючи з depth: «„ відкривають, »” закривають, “ і " — за opensAt.
 * @returns {{depth:number, at:number}} at — позиція, де глибина стала 0 (лапка нового змісту закрилася), або -1.
 */
function quoteBalance(s, depth, from = 0, to = s.length) {
  for (let k = from; k < to; k++) {
    const c = s[k];
    if (c === '«' || c === '„') depth++;
    else if (c === '»' || c === '”') depth--;
    else if (c === '“' || c === '"') depth += opensAt(s, k) ? 1 : -1;
    if (depth <= 0) return { depth: 0, at: k };
  }
  return { depth, at: -1 };
}

// Початок нового блоку змін («2. У Законі України «…» …:») — далі текст нового змісту не шукаємо.
const BLOCK_HEAD_RE = /^(?:\d+|[IVXІХ]+)\.\s+(?:(?:У|В|До)\s+\p{Lu}.*:\s*$|(?:У|В|До)\s+(?:Закон|Кодекс|постанов|розпорядженн|указ|наказ|Порядк|Положенн|Правил|Інструкці)\p{L}*\s)/u;
// Реквізити акта в заголовку блоку: «16. У постанові Верховного Суду, ухваленій …, зазначаються:» у тексті нової статті — не заголовок.
const ACT_REQUISITES = /Відомості|Офіційн\p{L}*\s+вісник|від\s+\d|№\s*\d|[«“„"]\s*Про\s|Кодекс\p{L}*\s+України|затверджен\p{L}*\s+(?:постановою|наказом|розпорядженням|зазначен)/u;
const BLOCK_HEAD = { test: (s) => BLOCK_HEAD_RE.test(s) && ACT_REQUISITES.test(s) };

// Лапку нового тексту не закрито або вкладену закрито не там (#130, #272): наступна зміна починається з нового рядка — з елемента чи дієслова —
// і в тому самому реченні каже, що зробити. Слів «такі зміни:» перед нею в новому тексті немає: інакше це текст, який сам вносить зміни.
const NEXT_CHANGE = /^(?:\d{1,2}\s+){0,3}(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*|[а-щьюяєіїґ]\)\s+)?(?:(?:[ув]|а|після)\s+)?(?:\p{L}+\s+речення|(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|додат|назв|слов[ао]|слів|цифр|доповнити|викласти|виключити|замінити)\p{L}*)\s/iu;
// «У зв'язку з цим пункти 2–4 вважати відповідно …» — теж наступна зміна, а не продовження нового тексту.
const NEXT_RENUMBER = new RegExp(`^${RENUMBER_LEAD}[^;]{1,600}?(?<!\\p{L})[ув]важати(?!\\p{L})`, 'iu');
const OWN_CHANGES = /(?:внести|вносяться|внесення)\s[\s\S]{0,600}?змін|такі\s+зміни\s*:/iu;
const NOT_COMMAND = /(?<!\p{L})(?:мож(?:е|уть|на|ливо)|повин\p{L}+|має|мають|право|прав[аі]|необхідно|забороня\p{L}+|пропону\p{L}+|якщо|щоб)(?!\p{L})/iu;
/**
 * Чи закінчено речення s перед новим рядком next: «…;», «….», «…»;». Сама закривна лапка — ще ні, якщо next продовжує зміну («слова «…»» / «замінити
 * словами …», «слова «…»» / «абзацу другого виключити»).
 */
const endsBefore = (s, next) => /[;.][»”"“]?\s*$/u.test(s.slice(-8)) || (/[»”"“]\s*$/u.test(s.slice(-8)) && /^\S{1,5}[.)]\s|^[ув]\s|^(?:(?:під)?(?:пункт|розділ)и?|абзаци?|частину|статтю|главу|додаток)\s/iu.test(next));

/**
 * Чи схожий рядок s на окрему зміну: «пункт 8 виключити;», «2) у пункті 9: слова … замінити словами …». Якщо перед ним (before) новий текст закрито
 * («…”;»), незакрита вкладена лапка в самій зміні її не ховає: «слова “через систему “Вулик” замінити словами …».
 */
function saysChange(s, before) {
  if (!NEXT_CHANGE.test(s)) return NEXT_RENUMBER.test(s);
  const line = s.slice(0, 3000);
  if (!/виключити|викласти|доповнити|замінити/iu.test(line)) return false;
  const open = /[»”"“]\s*;\s*$/u.test(before.slice(-8)) ? line.replace(/[«“„][^«»“”„]*[»”]/gu, (q) => ' '.repeat(q.length)).replace(/[«»“”„]/gu, ' ') : withoutQuoted(line);
  const said = open.replace(/^(?:\d{1,2}\s+)*\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*/u, '').split(/;|\.\s+(?=\p{Lu})/u)[0];
  const m = COMMAND.exec(`${said};`);
  return Boolean(m) && !NOT_COMMAND.test(said.slice(0, m.index));
}

/** Чи є в новому тексті після закритої лапки ще одна зміна: «…”; дописка 2) пункт 5 викласти в такій редакції: …». */
function swallows(text) {
  const { at } = quoteBalance(text, 1);
  return at >= 0 && /^\s*[;.]/u.test(text.slice(at + 1)) && COMMAND.test(withoutQuoted(text.slice(at + 1))) && !OWN_CHANGES.test(text.slice(0, at));
}

/** Кінець рядка j (t) з початком наступного: «частину восьму доповнити новими абзацами другим» / «– четвертим такого змісту:» — одна зміна. */
function withNext(lines, j, t) {
  const more = /[\p{L}\d,–-]$/u.test(t) ? lines.slice(j + 1, j + 4).find((l) => l.t.trim()) : null;
  return more ? `${t} ${more.t.trim()}` : t;
}

const NEXT_MARK = /^(?:\d{1,2}\s+){0,3}(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*|[а-щьюяєіїґ]\)\s+)/u;
/** Рядок називає елемент без номера: «частину записів … виключити;» — це речення нового тексту, а не зміна частини. */
function namelessPlace(t) {
  const words = t.replace(NEXT_MARK, '').replace(/^\d{1,2}\s+(?=\p{Ll})/u, '').split(/\s+/u);
  if (/^(?:[ув]|а|після)$/iu.test(words[0])) words.shift();
  return Boolean(elemKind(words[0])) && !numOf(words[1] || '');
}

/**
 * Описка «а абзаці четвертому слово … замінити …», «а пункті 2:» — «в абзаці …» (#279): місцевий відмінок без прийменника не вживають, тож іншого
 * прочитання немає. «А статті 5 …» у самій зміні може бути й множиною («а статті 5 і 6 виключити») — її лишаємо; у заголовку (head) — ні.
 */
const mistypedIn = (s, head = false) => s.replace(head ? /^а\s+(?=(?:(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|назв)(?:і|ах|ях)|додатку)\s)/iu : /^а\s+(?=(?:(?:(?:під)?(?:пункт|розділ)|абзац)(?:і|ах)|частині|главі|назві)\s)/iu, 'в ');

// Лапки самої зміни: «слова «…»», «словами «…»», «такого змісту: «…»» або новий текст із початку рядка. Інші («у журналі «Вулик»») — назви.
const CHANGE_QUOTE = /(?:^|(?<!\p{L})(?:слов\p{L}*|слів|цифр\p{L}*|знак\p{L}*|символ\p{L}*|літер\p{L}*|змісту|редакції)\s*:?\s*)[«“„"]|(?:змісту|редакції)\s*:\s*$/iu;
/**
 * Де далі, від рядка j, закривається лапка нового тексту (depth — скільки лапок відкрито), або null. at — місце в тексті; plain — до неї лапок зміни
 * немає, тож текст, мабуть, цілий; fresh — скільки до неї змін із власним новим текстом («… викласти в такій редакції:» / «…»). Закривної немає, але
 * якийсь рядок закінчується назвою в лапках («повідомити товариство «Рій»;») — можливо, цією лапкою закрито й текст: at — там, shared.
 */
function closesAt(lines, j, depth) {
  if (!CLOSES.has(lines[j])) CLOSES.set(lines[j], new Map());
  const known = CLOSES.get(lines[j]);
  if (!known.has(depth)) known.set(depth, findCloses(lines, j, depth));
  return known.get(depth);
}
const CLOSES = new WeakMap(); // рядок → глибина → відповідь: той самий рядок перевіряємо кілька разів

function findCloses(lines, j, start) {
  let depth = start;
  let plain = true;
  let fresh = 0;
  let shared = null;
  for (let k = j; k < lines.length && k <= j + 400; k++) {
    const t = lines[k].t.trim();
    if (BLOCK_HEAD.test(t) || DRAFT_END.test(t)) return shared;
    const { depth: left, at } = quoteBalance(t, depth);
    if (!shared && at < 0 && depth === start && left === start && /[\p{L}\d)][»”"]\s*[;.]+\s*$/u.test(t) && !CHANGE_QUOTE.test(t)) {
      shared = { at: lines[k].at + lines[k].t.length, plain: false, fresh, shared: true };
    }
    if (CHANGE_QUOTE.test(at >= 0 ? t.slice(0, at) : t)) plain = false;
    if (/(?:змісту|редакції)\s*:\s*(?:$|[«“„"])/iu.test(t) && /[«“„"]/u.test(`${t.slice(-1) === ':' ? lines.slice(k + 1, k + 4).find((l) => l.t.trim())?.t.trim()[0] : '«'}`)) fresh++;
    if (at >= 0) return { at: lines[k].at + lines[k].t.indexOf(t) + at, plain, fresh };
    depth = left;
  }
  return shared;
}
// Підпис чи наступний документ («ПОЯСНЮВАЛЬНА ЗАПИСКА») — проєкт скінчився, далі закривної лапки не шукаємо.
const DRAFT_END = /^(?:Прем.{0,2}єр\s*-\s*міністр\s+України|Голова\s+Верховної\s+Ради|(?:[IVXІХ]+\.\s+)?Прикінцеві(?:\s+та\s+перехідні)?\s+положення\s*$|(?:ПОЯСНЮВАЛЬНА\s+ЗАПИСКА|ПОРІВНЯЛЬНА\s+ТАБЛИЦЯ|АНАЛІЗ\s+РЕГУЛЯТОРНОГО\s+ВПЛИВУ)(?!\p{L}))/iu;
// «2. Внести зміну до пункту 1 Порядку …, виключивши …» — наступна зміна одним реченням (gerundLines).
// «2. Внести до Порядку … такі зміни:», «2. Доповнити пункт 3 Порядку …, затвердженого …, підпунктом 3 …» — теж.
const NEXT_ENACTS_RE = /^(?:\d{1,2}\s+){0,3}(?:\d+\.\s*)?(?:Внести\s+(?:(?:такі\s+)?змін[уи]\s+)?(?:до|[ув])\s|(?:Доповнити|Викласти)\s)/u;
const NEXT_ENACTS = { test: (t) => NEXT_ENACTS_RE.test(t) && (/^[\d\s.]*Внести\s+(?:такі\s+)?змін/u.test(t) || ACT_REQUISITES.test(t)) };

const VERB_LEAD = /^(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*)?(?:Доповнити|Викласти|Виключити|Замінити)\s/u;

/**
 * Чи має рядок t номер, який мала б наступна зміна (own — номери останньої): «2) позицію 7 виключити» після «1) пункт 5 викласти …». «2)» після «1)» у самому
 * тексті text — його перелік, а не зміна.
 */
function ownNumber(t, text, own) {
  const [, num, kind] = t.match(/^(?:\d{1,2}\s+){0,3}(\d+)([.)])\s/u) || [];
  if (!num || Number(num) !== own[kind] + 1) return false;
  return Number([...text.matchAll(/(?<![^\s:;«„“"])(\d+)([.)])\s/gu)].filter((m) => m[2] === kind).at(-1)?.[1]) !== Number(num) - 1;
}
// Після цього новий текст тривати не може: підпис, гриф затвердження, додаток, «Ця постанова набирає чинності …».
const PAST_TEXT = /^(?:ЗАТВЕРДЖЕНО|ПОГОДЖЕНО)(?!\p{L})|^Додаток(?:\s+(?:№\s*)?\d+)?(?:\s*$|\s+до\s+\p{Lu})|^\p{Lu}[\p{L}'’ʼ-]+(?:\s\S+){0,8}\s{3,}\p{Lu}[\p{L}'’ʼ-]+\s+\p{Lu}{2}[\p{Lu}'’ʼ-]+\s*$|^(?:Міністр|Голова|Директор|Керівник|Начальник|Президент|Прем.?єр|Перш|Заступник|Державний\s+секретар|[ТВ]\.\s*[во]\.)(?:\s\S+){0,10}?\s(?:\p{Lu}[\p{Ll}'’ʼ-]+\s+|(?:\p{Lu}\.\s*){1,2})\p{Lu}{2}[\p{Lu}'’ʼ-]+\s*$|^(?:\d+\.\s*)?(?:Ця|Цей|Це)\s+(?:[Пп]останова|[Зз]акон|[Нн]аказ|[Рр]озпорядження|[Уу]каз|[Рр]ішення)\s(?:[^.]*\s)?набира(?:є|ють)\s+чинності/u;
const SIGNATURE = /^(?:\p{Lu}[\p{Ll}'’ʼ-]+\s+|(?:\p{Lu}\.\s*){1,2})\p{Lu}{2}[\p{Lu}'’ʼ-]+\s*$/u; // «Тест ТЕСТЕНКО» рядком під посадою
/** Лапку нового тексту body (з нею) не закрито ніде, а рядок у ньому — мабуть, уже не його: підпис, гриф, номер наступної зміни чи дія. '' — таких немає. */
function pastEnd(body, own) {
  if (quoteBalance(body, 1, 1).at >= 0) return '';
  // «… щодня. позицію 7 виключити.» — рядок із малої літери PDF зшив із попереднім.
  const rows = body.split(/\n|(?<=[.;])[^\S\n]+(?=\p{Ll}|\d+[.)]\s)/u);
  for (let k = 1; k < rows.length; k++) {
    const t = rows[k].trim();
    const before = rows.slice(0, k).join('\n');
    if (t && (PAST_TEXT.test(t) || DRAFT_END.test(t) || ownNumber(t, before, own) || (commands(t) && !OWN_CHANGES.test(before)))) return t;
  }
  return '';
}
/** Чи сказано в рядку t, що зробити, хоч який елемент у ньому названо: «2) позицію 7 виключити». */
function commands(t) {
  const said = withoutQuoted(t.slice(0, 3000)).replace(NEXT_MARK, '').split(/;|\.\s+(?=\p{Lu})/u)[0];
  const act = said.search(ACTS);
  return act >= 0 && !NOT_COMMAND.test(said.slice(0, act));
}

/**
 * Рядок j — уже наступна зміна, а не продовження нового тексту text: null — ні; {} — так; {until} — схоже, але лапку далі (until) закрито, тож це може
 * бути й рядок самого тексту. Заголовок «у пункті 9:» — якщо зміна одразу під ним. depth — скільки лапок відкрито (0 — закривної немає), own —
 * номери останньої зміни: «2) …» після «1) …» — наступна зміна, якщо цей номер не продовжує переліку в самому тексті.
 */
function nextChangeAt(lines, j, text, depth = 0, own = {}) {
  const t = lines[j].t.trim();
  const renumber = NEXT_RENUMBER.test(withNext(lines, j, t));
  const enacts = NEXT_ENACTS.test(t);
  // «… працівника:» / «Доповнити підпункт 1 абзацами в такій редакції:» — новий текст абзацу кінчається двокрапкою, а далі вже зміна (#279).
  const ended = endsBefore(text, t) || (/:\s*$/u.test(text.slice(-8)) && VERB_LEAD.test(t));
  // Елемент названо незвично («2) позицію 7 виключити.»), але номер — саме наступної зміни (#296).
  if (ended && !NEXT_CHANGE.test(t) && ownNumber(t, text, own) && commands(withNext(lines, j, t)) && !OWN_CHANGES.test(text) && !COMMAND.test(text)) {
    const end = depth > 0 ? closesAt(lines, j, depth) : null;
    return end ? { until: end.at } : {};
  }
  if ((!NEXT_CHANGE.test(t) && !renumber && !enacts) || !ended || (!renumber && !enacts && namelessPlace(t))) return null;
  const head = /^(?:\d+[.)]\s*|[а-щьюяєіїґ]\)\s+)?[ув]\s[^;]*:$/iu.test(t) ? lines.slice(j + 1, j + 4).find((l) => l.t.trim()) : null;
  if ((!enacts && !saysChange(withNext(lines, j, t), text) && !(head && saysChange(head.t.trim(), t))) || OWN_CHANGES.test(text)) return null;
  const end = depth > 0 ? closesAt(lines, j, depth) : null;
  if (!end) return {};
  const [, num, kind] = t.match(/^(?:\d{1,2}\s+){0,3}(\d+)([.)])/u) || [];
  const listed = [...text.matchAll(/(?<![^\s:;«„“"])(\d+)([.)])\s/gu)].filter((m) => m[2] === kind).at(-1)?.[1];
  const lists = COMMAND.test(text); // «4. Договір змінюють так: пункт 1 викласти …» — перелік змін у самому тексті
  const goesOn = num && Number(num) === Number(listed) + 1; // «2)» після «1)» у самому тексті
  if (!lists && !goesOn && num && Number(num) === own[kind] + 1) return {};
  // Кілька змін із власним новим текстом підряд — лапку просто загублено, а закривна далі зайва.
  if (!lists && !goesOn && end.fresh > 1) return {};
  return end.plain && !renumber && !NEXT_MARK.test(t) ? null : { until: end.at };
}

/**
 * Рядок k закриває лапку нового тексту before (depth — скільки їх відкрито), а далі в ньому — наступна зміна чи її заголовок: «…»; у підпункті 6:
 * в абзаці першому слова … замінити …;». Повертає місце, де вона починається, або -1. Без цього зміна губилася б, а рядки нижче шукалися б не в
 * підпункті 6, а у вищому елементі (#272).
 */
function changeAfterClose(lines, k, before, depth) {
  const { t } = lines[k];
  const { at } = depth > 0 ? quoteBalance(t, depth) : { at: -1 };
  const gap = at < 0 ? null : t.slice(at + 1).match(/^\s*[;.][\s.;,]*(?=\S)/u);
  if (!gap || OWN_CHANGES.test(before)) return -1;
  const from = at + 1 + gap[0].length;
  const rest = t.slice(from).trim();
  const head = /^(?:\d+[.)]\s*|[а-щьюяєіїґ]\)\s+)?[ув]\s[^;]*:$/iu.test(rest) ? lines.slice(k + 1, k + 4).find((l) => l.t.trim()) : null;
  const next = NEXT_ENACTS.test(rest) || BLOCK_HEAD.test(rest) || ((saysChange(withNext(lines, k, rest), t.slice(0, from)) || (head && saysChange(head.t.trim(), rest))) && !namelessPlace(rest));
  return next ? from : -1;
}

// Заголовок («у підпункті 6:»), а не «в такій редакції:» чи «у таких випадках:» самого тексту.
const HIDDEN_HEAD = /(?<!\p{L})[ув]\s+(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|додат|назв|примітц|речен)\p{L}*\s[^;«»]{0,300}:/iu;
const ACTS = /(?<!\p{L})(?:виключити|вилучити|викласти|доповнити|замінити|вважати)(?!\p{L})/iu;
/**
 * Чи могла в новому тексті body (разом із відкривною лапкою) лишитися наступна зміна. Повертає початок сумнівного місця або ''. Два випадки:
 * лапку закрито, а далі в рядку є ще текст («…»; підпункт 6 перенести до пункту 8;»); одна лапка на двох («5) товариство «Вулик»; у підпункті 6
 * слова …;»). Самі не ріжемо: такий перелік буває й у самому новому тексті, тож це «перевірте» (#272). Третій (#279): лапки тексту не закрито, а в
 * ньому є речення з дією й елементом чи словами («та доповнити пункт 2 словами …;») — зміна, якої nextChangeAt не впізнав.
 */
function hiddenChange(body) {
  const { at } = quoteBalance(body, 1, 1);
  if (at >= 0) {
    const rest = body.slice(at + 1);
    // Далі закрито ще одну лапку — отже, перша була не від цього тексту, а від назви в ньому.
    const unread = /\p{L}/u.test(rest) && quoteBalance(rest, 1).at < 0 && (/^\s*[;.]/u.test(rest) || saysChange(rest.trim(), body.slice(0, at + 1)));
    return unread ? rest : '';
  }
  for (const m of body.matchAll(/[»”"“][^\S\n]*[;.][^\S\n;.,]*(?=\S)/gu)) {
    const from = m.index + m[0].length;
    const rest = body.slice(from, from + 3000);
    if (NEXT_ENACTS.test(rest) || BLOCK_HEAD.test(rest) || (NEXT_CHANGE.test(rest) && ACTS.test(rest) && !namelessPlace(rest) && ACTS.test(withoutQuoted(rest).split(';')[0]))) {
      return OWN_CHANGES.test(body.slice(0, from)) ? '' : rest;
    }
  }
  if (!ACTS.test(body)) return '';
  const plain = withoutQuoted(body.slice(1));
  for (const m of plain.matchAll(/[;.:]\s+(?=[^\s])|\n\s*(?=\S)/gu)) {
    const from = m.index + m[0].length;
    const said = plain.slice(from, from + 1500).split(/;|\.\s/u)[0];
    const act = said.search(ACTS);
    if (act < 0 || NOT_COMMAND.test(said.slice(0, act)) || !(ELEMENT_NAMED.test(said) || WORDS_NAMED.test(said))) continue;
    return OWN_CHANGES.test(plain.slice(0, from)) ? '' : body.slice(from + 1);
  }
  return '';
}

/**
 * Лапку нового тексту body закрито після закінченого речення («1) на пасіці.».»), а текст іде далі, і зміни там не названо: початок решти, інакше ''.
 * Такий рядок лишили після закритої лапки чи закрили її зарано (#296). «Рій»; …» — без крапки перед лапкою це назва всередині тексту.
 */
function closedInside(body) {
  const { at } = quoteBalance(body, 1, 1);
  if (at < 0 || !(/[.;]\s*$/u.test(body.slice(0, at)) || (/^\s*[.;]/u.test(body.slice(at + 1)) && quoteBalance(body, 1, at + 1).at < 0))) return '';
  const rest = body.slice(at + 1).replace(/^[\s.;,]+/u, '');
  const said = withoutQuoted(rest.slice(0, 3000)).split(/;|\.(?:\s|$)/u)[0];
  return /\p{L}{2}/u.test(said) && !ACTS.test(said) && !otherChange(rest) ? rest.split('\n')[0].trim() : '';
}
// «2) у пункті 8», «у тексті Порядку», «в додатку 2», «в абзаці третьому» — місце зміни, а не рядок тексту.
const PLACE_LEAD = /^(?:\d{1,2}\s+)*(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*|[а-щьюяєіїґ]\)\s+)?[УуВв]\s+(?:(?:(?:під)?(?:пункт|розділ)|абзац)(?:і|ах)|статт(?:і|ях)|частин(?:і|ах)|глав(?:і|ах)|додатк(?:у|ах)|назві|текст(?:і|ах)|граф(?:і|ах)|позиці(?:ї|ях)|примітц\p{L}+|Порядку|Положенн[іи]|Правилах|Інструкції|Закон(?:і|ах)|Кодексі?|постанов(?:і|ах)|розпорядженн(?:і|ях))(?!\p{L})/u;
// Розпорядчий пункт самого проєкту: «Ця постанова …», «Установити …», «Міністерству … забезпечити …», а не «Держатель реєстру зберігає …» чи «Цей строк …».
const ORDERS = '(?:[ув]становити|затвердити|доручити|рекомендувати|забезпечити|надати|визнати|внести|погодити|утворити|передати|призначити|звільнити|покласти|продовжити|припинити|зупинити|поновити|схвалити|дозволити|заборонити|зобов.язати|вважати|ввести|віднести|виділити|взяти|прийняти|розробити|привести|подати|здійснити|здійснювати|провести|оприлюднити|направити|включити|створити|визначити|закріпити|уповноважити|довести|вжити|підготувати|розмістити|[\\p{L}-]+увати)(?:ся)?(?!\\p{L})';
// «Пасічнику надати витяг може лише держатель» — норма, хоч починається так само.
const NOT_ORDER = '(?![^,:;]*?(?<!\\p{L})(?:може|можуть|можна|має|мають|слід|треба|потрібно|необхідно|повин\\p{L}+|зобов.язан\\p{L}+|заборонено|дозволено)(?!\\p{L}))';
const OWN_CLAUSE = new RegExp(`^(?:(?:Ця|Цей|Це)\\s+(?:постанова|закон|наказ|розпорядження|указ|рішення|акт)(?!\\p{L})|${ORDERS}${NOT_ORDER}|Розділ(?!\\p{L})|Додат(?:ок|ки)(?!\\p{L})|Приміт|Контроль\\s+за\\s+виконанням(?!\\p{L}))`, 'iu');
// Доручення органові без номера: «Обласним державним адміністраціям забезпечити …», «Національному банку України привести …»; а «Держателю реєстру подають …» — норма.
const PREDICATE = "(?:(?<!п['’ʼ])\\p{L}*(?:ться|ють|уть|ать|(?<!п['’ʼ]|дев['’ʼ]|дес|дц)ять|ить|їть|ено|ано|ято|уто)|має|може|можна|слід|треба|необхідно|потрібно|варто|право|є|повин\\p{L}+|зобов.язан\\p{L}+)(?!\\p{L})";
// Кому доручають — у давальному: «Обласним …», «Державній …», «Міністерству», «Комісії», «ДПС»; «Копію запису …», «Копії …» — не адресат.
const BODIES = 'ств|нн|тел|ник|банк|фонд|орган|уряд|центр|комітет|мент|кабінет|офіс|інститут|університет|суд|міністр|служб|рад|аці|комісі|інспекці|установ|академі|громад|поліці|прокуратур|дирекці|агенці|компані'
  .replace(/(?<=^|\|)\p{Ll}/gu, (c) => `[${c.toUpperCase()}${c}]`); // «Раді», «Верховній Раді», «Облраді»
const ADDRESSEE = `(?:[\\p{L}'’ʼ-]*(?:им|ім|ам|ям|ому|ій|ові|еві)|[\\p{L}'’ʼ-]*(?:${BODIES})(?:у|ю|і|ї)|(?:Мін|Держ)\\p{L}+(?:у|і)|\\p{Lu}{2,})(?!\\p{L})`;
// Крапка в даті чи скороченні («до 01.03.2027», «2027 р. забезпечити», «м. Києва») речення не закінчує.
const WITHIN = '(?:[^;.]|\\.(?!\\s+\\p{Lu})|(?<=(?<!\\p{L})\\p{Ll}{1,2})\\.)';
const ASSIGNED = new RegExp(`^(?=\\p{Lu})${ADDRESSEE}(?:(?!(?<!\\p{L})${PREDICATE})${WITHIN})*?\\s${ORDERS}${NOT_ORDER}`, 'u');
const STATED = new RegExp(`(?<!\\p{L})${PREDICATE}`, 'u');
const ORDERED = new RegExp(`^${ORDERS}`, 'iu');
// Дія, якої сервер не читає, над названим елементом: «2) пункт 7 визнати таким, що втратив чинність», «пункт 3 перенести до пункту 6» — окрема зміна, а не рядок тексту.
const OTHER_ACTS = /(?<!\p{L})(?:визнати|скасувати|відмінити|анулювати|перенести|перемістити|пересунути|переставити|поміняти|об['’ʼ]?єднати|поділити|розділити|виділити|перейменувати|назвати|іменувати|(?:пере|про)?нумерувати|виправити|уточнити|оновити|змінити|додати|вставити|включити|зупинити|призупинити|поновити|відновити|читати)(?!\p{L})/iu;
const ELEMENT_LEAD = /^(?:\d{1,2}\s+)*(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*|[а-щьюяєіїґ]\)\s+)?(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|додат|назв|позиці|граф|рядок|рядк)\p{L}*\s+(?:\d|[«„“"]|(?:перш|друг|трет|четверт|п.?ят|шост|сьом|восьм|дев.?ят|десят|останн)\p{L}*)/iu;
// Те саме, коли дію названо першою: «2) скасувати пункт 7», «2) визнати таким, що втратив чинність, пункт 7».
const ACT_LEAD = new RegExp(`^${OTHER_ACTS.source}\\s+(?:так(?:им|ою|ими),?\\s+що\\s+втрати\\p{L}+\\s+чинність,?\\s+)?(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|додат|назв|позиці|граф|рядок|рядк)\\p{L}*\\s+(?:\\d|[«„“"]|(?:перш|друг|трет|четверт|п.?ят|шост|сьом|восьм|дев.?ят|десят|останн)\\p{L}*)`, 'iu');
function otherChange(t) {
  const said = withoutQuoted(t.slice(0, 3000)).replace(NEXT_MARK, '').split(/;|\.\s+(?=\p{Lu})/u)[0];
  const act = ELEMENT_LEAD.test(t) ? said.search(OTHER_ACTS) : -1;
  return ACT_LEAD.test(said.trim()) || (act >= 0 && !NOT_COMMAND.test(said.slice(0, act)));
}
// «2) у пункті обігріву;» — слово, а не номер елемента: рядок переліку, а не місце зміни.
const PLACE_IN_WORDS = /^(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*[.)]\s*|[а-щьюяєіїґ]\)\s+)?[УуВв]\s+(?:(?:(?:під)?(?:пункт|розділ)|абзац)(?:і|ах)|статт(?:і|ях)|частин(?:і|ах)|глав(?:і|ах))\s+(?!(?:перш|друг|трет|четверт|п.?ят|шост|сьом|восьм|дев.?ят|десят|одинадцят|\p{L}+надцят|двадцят|тридцят|сорок|останн|передостанн|вступн|нов|та|і|й|або|чи)\p{L}*[\s,:–—-]|\p{L}\))\p{Ll}{2,}[^;:]*[;.]$/u;
const LIST_MARK = /^(?:(?:\d+[-\d¹²³⁴⁵⁶⁷⁸⁹]*|[а-щьюяєіїґ])\)\s*|[–—-]\s+)/u;
/**
 * Рядок j (чи його решта first) одразу за закритою лапкою нового тексту (#296): «1) на пасіці.».» / «до першого обліку вуликів;» — він може бути рядком того самого тексту.
 * Повертає цей рядок або ''. Ознаки: рядок починається з малої літери чи номера переліку або це ціле речення, а зміни (дії) не називає і не є заголовком; або нижче, до
 * наступної зміни, закрито ще одну лапку, якої ніде не відкрито.
 */
function rowAfterText(lines, j, first) {
  /** Рядок із двокрапкою: заголовок змін чи доручень — так; «Держатель реєстру:» / «1) веде реєстр;» — ні, це текст. */
  const heading = (k, t) => {
    let n = k + 1;
    while (n < lines.length && !lines[n].t.trim()) n++;
    if (n >= lines.length || ELEMENT_LEAD.test(t) || OWN_CLAUSE.test(t) || ACTS.test(t)) return true;
    const below = lines[n].t.trim();
    const full = withNext(lines, n, below);
    if ([PAST_TEXT, SIGNATURE, DRAFT_END].some((r) => r.test(below))) return true; // «Погоджено:» / «Міністр Тест ТЕСТЕНКО»
    return (ORDERED.test(below.replace(LIST_MARK, '')) && !STATED.test(t)) || BLOCK_HEAD.test(below) || (PLACE_LEAD.test(below) && !PLACE_IN_WORDS.test(below)) || WORDS_NAMED.test(below) || otherChange(full) || saysChange(full, '');
  };
  const other = (k) => {
    const t = k === j ? first : lines[k].t.trim();
    return BLOCK_HEAD.test(t) || (PLACE_LEAD.test(t) && !PLACE_IN_WORDS.test(t)) || otherChange(withNext(lines, k, t)) || /^[IVXІХ]+\.?$/u.test(t) || DRAFT_END.test(t) || NEXT_ENACTS.test(t) || /^(?:\d{1,2}\s+)*[«“„"]/u.test(t) || (/:$/u.test(t) && heading(k, t)) || saysChange(withNext(lines, k, t), '');
  };
  if (other(j)) return '';
  const rows = [first];
  for (let k = j + 1; k < lines.length && rows.length < 12 && !other(k); k++) if (lines[k].t.trim()) rows.push(lines[k].t.trim());
  const said = withoutQuoted(rows.slice(0, 4).join(' ')).split(/;|\.(?:\s|$)/u)[0];
  if (/нумер/iu.test(said)) return ''; // «Наступні абзаци відповідно перенумерувати», «змінюється нумерація …»
  // Графа таблиці: «пункт 1 Порядку видачі …» — назва елемента, а не рядок тексту.
  if (/^(?:(?:під)?(?:пункт|розділ)|абзац|стаття|частина|глава|додаток)\s+\d/u.test(first) && !/[.;]$/u.test(first)) return '';
  // Лапку в самій зміні не закрито («слова “України “Про …” замінити …»): дію шукаємо й за нею.
  if (WORDS_NAMED.test(first) && ACTS.test(rows.join(' '))) return '';
  const row = first.replace(/^(?:\d{1,2}\s+)+(?=\p{Ll})/u, '');
  if (/^\p{Ll}/u.test(row.replace(LIST_MARK, '')) && !ACTS.test(said)) return first;
  // Ціле речення без номера: не підпис (той без крапки), не заголовок і не розпорядчий пункт самого проєкту («Ця постанова …», «Установити …»).
  if (/^\p{Lu}/u.test(first) && /[.;:]$/u.test(first) && /\p{Ll}{2}/u.test(said) && /\S\s+\S/u.test(said) && !ACTS.test(said) && !OWN_CLAUSE.test(first) && !ASSIGNED.test(rows.join(' '))) return first;
  return !ACTS.test(said) && quoteBalance(rows.join('\n'), 1).at >= 0 ? first : '';
}
// «Слово … виключити», «… замінити словами …» — зміна слів, хоч елемента й не названо.
const WORDS_NAMED = /(?<!\p{L})(?:слов(?:о|а|ом|ами)|цифр(?:и|у|ою|ами)|знак(?:и|ом|ами)?|літер(?:у|и|ою|ами))(?!\p{L})/iu;

/**
 * Де закривається лапка нового змісту, відкрита в рядку li (open — текст після неї): {line, col} або null; col −1 — лапки немає, а в рядку line
 * починається наступна зміна (nextChangeAt; until — лише схоже на те, а лапку закрито аж там). own — номери останньої зміни.
 * Не знайшли за 400 рядків чи натрапили на заголовок нового блоку — null (лапку, мабуть, загублено; не ковтаємо решту).
 */
function findClose(lines, li, open, own) {
  let d = quoteBalance(open, 1).depth;
  if (d <= 0) return null;
  let text = open;
  for (let j = li + 1; j < lines.length && j <= li + 400; j++) {
    const t = lines[j].t.trim();
    if (BLOCK_HEAD.test(t)) return null;
    const next = t && nextChangeAt(lines, j, text, d, own);
    if (next) return { line: j, col: -1, until: next.until };
    if (t) text += `\n${t}`;
    const r = quoteBalance(t, d);
    if (r.at >= 0) return { line: j, col: r.at };
    d = r.depth;
  }
  return null;
}

const stripOuter = (s) => s.trim().replace(/^[«„“"]/, '').replace(/[»”"“][\s.;,]*$/u, '');
/**
 * Новий текст, у якому на одну закривну лапку менше (s — після його відкривної лапки): «… веде товариство «Вулик».» — остання лапка закриває назву
 * наприкінці, тож лишається; «… за довідником «Вулики.»;» чи «Систему «Вулик веде товариство. Доступ безоплатний».» — нею закрито сам текст.
 */
function cutText(s) {
  const name = s.match(/[«“„"]([^«“„"»”]{1,250})[»”"]\s*[.;,]*\s*$/u);
  const own = name && quoteBalance(s, 1).at < 0 && /[\p{L}\d)]\s*$/u.test(name[1]) && !/[.;:]\s+\p{Lu}/u.test(name[1].replace(/(?<!\p{L})(?:р|ст|п|м|ім)\.\s/gu, ''));
  return own ? s.trim().replace(/[\s;,]+$/u, '') : stripOuter(`«${s}`);
}

// ─── Операції ──────────────────────────────────────────────────────────────

const Q = '⟦(\\d+)⟧';
// «слова та цифри», «слова, знаки та цифри», «словами і символами», «після слів та цифр».
const listOf = (w) => `${w}(?:(?:\\s*,\\s*|\\s+(?:та|і|й)\\s+)${w}){0,3}`;
const WORDS = listOf('(?:слова|слово|цифри|цифру|цифр|число|знаки|знак|символи|символ|літери|літеру)');
const WITH = listOf('(?:словами|словом|цифрами|цифрою|числом|знаками|знаком|символами|символом|літерами|літерою)');
const AFTER_WORDS = listOf('(?:слів|слова|цифр|цифри|числа|знаків|знака|символів|символу|літер|літери)');
// Кілька слів у лапках: «слова «А», «Б» виключити», «після слів «А» та «Б» доповнити …», «слова «А» та слово «Б» виключити» — зміна кожного.
const quotedList = (w) => `(⟦\\d+⟧(?:\\s*(?:,\\s*(?:та|і|й)?|та|і|й)\\s*(?:${w}\\s*)?⟦\\d+⟧)*)`;
const QS = `${WORDS}\\s*${quotedList(WORDS)}`;
const AFTER_QS = `після\\s+${AFTER_WORDS}\\s*${quotedList(`(?:після\\s+)?${AFTER_WORDS}`)}`;
const NEW_Q = `(?:${WITH}|на\\s+${WORDS})\\s*:?\\s*${Q}`;
const quoteIds = (s) => [...String(s).matchAll(/⟦(\d+)⟧/g)].map((x) => x[1]);
const replaced = (m) => quoteIds(m[1]).map((old) => ({ old, new: m[2] }));
const inserted = (m) => quoteIds(m[1]).map((after) => ({ after, new: m[2] }));
const deleted = (m) => quoteIds(m[1]).map((old) => ({ old }));
/** «слова «А», «Б» замінити відповідно словами «В», «Г»» — кожне своїм; скільки старих, стільки й нових, інакше null. */
function pairwise(m) {
  const [olds, news] = [quoteIds(m[1]), quoteIds(m[3])];
  return Boolean(m[2]) !== Boolean(m[4]) && olds.length > 1 && olds.length === news.length ? olds.map((old, k) => ({ old, new: news[k] })) : null;
}
// Зміни слів. after — форма без дієслова, яку читаємо лише слідом за такою самою зміною: «…, а слова «В» – словами «Г»».
const OPS = [
  ['replace_words', `${QS}\\s*,?\\s*замінити\\s+${NEW_Q}(?!\\s*(?:,|та|і|й)\\s*⟦)`, replaced],
  ['replace_words', `${QS}\\s*,?\\s*замінити\\s+(відповідно\\s+)?${WITH}\\s*:?\\s*${quotedList(WITH)}(\\s*,?\\s*відповідно)?`, pairwise],
  ['replace_words', `замінити\\s+${QS}\\s*${NEW_Q}`, replaced],
  ['replace_words', `${QS}\\s*(?:[–—-]\\s*)?${WITH}\\s*:?\\s*${Q}`, replaced, 'replace_words'],
  ['delete_words', `${QS}\\s*,?\\s*виключити(?!\\p{L})`, deleted],
  ['delete_words', `виключити\\s+${QS}`, deleted],
  ['insert_after_words', `${AFTER_QS}\\s*,?\\s*(?:доповнити\\s+${WITH}|додати\\s+${WORDS})\\s*:?\\s*${Q}`, inserted],
  ['insert_after_words', `доповнити\\s+${AFTER_QS}\\s*,?\\s*${WITH}\\s*:?\\s*${Q}`, inserted],
  ['insert_after_words', `${AFTER_QS}\\s*(?:[–—-]\\s*)?${WITH}\\s*:?\\s*${Q}`, inserted, 'insert_after_words'],
  ['append_words', `доповнити\\s+${WITH}\\s*:?\\s*${Q}`, (m) => [{ new: m[1] }]],
].map(([name, re, read, after]) => ({ name, re: new RegExp(re, 'iuy'), read, after }));
const NEXT_OP = /\s*,\s*(?:(?:а|та|і|й)\s+)?(?:також\s+)?|\s*(?:а\s+також|та|і|й|а)\s+/iuy;

/**
 * Зміни слів, записані одна за одною: «після слів «А» доповнити словами «Б», а після слів «В» — словами «Г»». Прочитано не все — null: частину
 * зміни не видаємо за всю.
 * @returns {{name:string, args:object}[]|null} args — номери лапок
 */
function wordOps(rest) {
  const s = rest.trim();
  const out = [];
  for (let at = 0; ;) {
    const last = out.at(-1)?.name;
    let next = -1;
    for (const { name, re, read, after } of OPS) {
      if (after && after !== last) continue;
      re.lastIndex = at;
      const m = re.exec(s);
      const args = m && read(m);
      if (!args) continue;
      out.push(...args.map((a) => ({ name, args: a })));
      next = re.lastIndex;
      break;
    }
    if (next < 0) return null;
    if (next === s.length) return out;
    NEXT_OP.lastIndex = next;
    if (!NEXT_OP.test(s)) return null;
    at = NEXT_OP.lastIndex;
  }
}

/**
 * Зміни одного речення стосуються чинного тексту: «слова «від 5 до 10» замінити словами «від 10 до 20», а слова «від 10 до 20» – словами «від 20 до 30»» —
 * другу застосовуємо раніше, щоб вона не зачепила щойно вставленого.
 */
function untangle(ops) {
  const left = [...ops];
  const out = [];
  while (left.length) {
    const free = left.findIndex((a) => left.every((b) => a === b || !a.args.new || !(b.args.old ?? b.args.after) || !findWords(a.args.new, b.args.old ?? b.args.after).length));
    out.push(...left.splice(Math.max(free, 0), 1));
  }
  return out;
}

const WITH_WORD = new RegExp(`(?<!\\p{L})${WITH}(?!\\p{L})`, 'iu');
// «Виключити», «замінити» — лише з «у» перед елементом і без інших дій поруч: «виключити пункт 2 і в пункті 4 слово «…»» — дві різні дії.
const VERB_PLACE_FIRST = '(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|назв)(?:(?!(?:,|\\s(?:та|і|й|а|також))\\s*(?:[ув]\\s|після\\s))[^⟦])*?(?<!,|\\s(?:та|і|й|а|також))';
const NAMED_OBJECT = '(?!(?:[^⟦]*\\s)(?:(?:під)?пункти?|абзаци?|(?:під)?розділи?|частину|статтю|главу|речення)\\s)';
const VERB_FIRST = [
  new RegExp(`^(доповнити)\\s+((?:[ув]\\s+)?${VERB_PLACE_FIRST})\\s+((?:після\\s+${AFTER_WORDS}|${WITH})\\s*:?\\s*⟦)`, 'iu'),
  new RegExp(`^(замінити|виключити)\\s+${NAMED_OBJECT}([ув]\\s+${VERB_PLACE_FIRST})\\s+(${WORDS}\\s*:?\\s*⟦)`, 'iu'),
];
/**
 * Те саме звичними словами: «наступного змісту», «викласти в редакції: «…»», «доповнити … у такій редакції», «доповнити реченням «…»», «доповнити пункт 4
 * після слова …» (дієслово — перед елементом). «В редакції, що додається» лишається: тексту в самій зміні немає.
 */
function plainWords(body, open) {
  const own = open ? '(?=\\s*(?::|⟦|$))' : '(?=\\s*(?::|⟦))';
  const s = body
    .replace(new RegExp(`(?<!\\p{L})наступного\\s+змісту${own}`, 'iu'), 'такого змісту')
    .replace(new RegExp(`(?<!\\p{L})([ув])\\s+(?:наступній\\s+)?редакції${own}`, 'iu'), '$1 такій редакції')
    .replace(VERB_FIRST[0], '$2 $1 $3')
    .replace(VERB_FIRST[1], '$2 $1 $3');
  if (!/(?:^|\s)доповнити\s/iu.test(s) || /викласти|такого\s+змісту/iu.test(s)) return s;
  const text = open ? /\s*:?\s*$/u : /\s*:?\s*⟦\d+⟧$|\s*:\s*$/u; // новий текст — у лапках одразу далі чи з наступного рядка
  const at = s.search(text);
  const said = at < 0 ? '' : s.slice(0, at);
  if (/(?<!\p{L})[ув]\s+(?:такій|новій)\s+редакції$/iu.test(said)) return `${said.replace(/\S+\s+\S+\s+\S+$/u, 'такого змісту')}${s.slice(at)}`;
  // Лише речення й абзац: у пункта чи розділу в лапках буває не текст, а літера чи назва («доповнити розділом «Збори»»).
  return /(?:^|\s)доповнити\s(?:[^⟦]*\s)?(?:речення(?:м|ми)|абзац(?:ом|ами))(?:\s+\p{L}+(?:[,–\s-]+\p{L}+)*)?$/iu.test(said) && !WITH_WORD.test(said.slice(said.search(/доповнити/iu)))
    ? `${said} такого змісту${s.slice(at)}`
    : s;
}
// Що зробити, сказано прямо (saysChange): «… виключити;», «… викласти в такій редакції», «… доповнити словами …», «Доповнити … абзацами в такій редакції:»,
// «… замінити словами …».
const COMMAND = new RegExp(`(?<!\\p{L})(?:виключити\\s*(?:[;.,]|$)|викласти\\s+[ув]\\s+(?:(?:такій|новій|наступній)\\s+)?редакції|доповнити\\s(?:[^;.]*\\s)?(?:(?:такого|наступного)\\s+змісту|[ув]\\s+(?:(?:такій|новій|наступній)\\s+)?редакції\\s*:\\s*(?:[;«“„"]|$)|${WITH}[\\s:])|замінити\\s+(?:${WITH}[\\s:]|[^;.]*(?:такого\\s+змісту|такій\\s+редакції)))`, 'iu');
// «Після» — ознака інструкції лише перед «слів», «абзацу» тощо: у тексті нового закону «після його припинення» — не зміна.
const VERB_RE = /(?:^|\s)(слова|слово|цифри|цифру|число|знаки|знак|після(?=\s+(?:слів|слова|цифр|цифри|числа|знак|абзац|пункт|підпункт|частин|статт|розділ|підрозділ|глав|речен|позиці|примітк|додат)\p{L}*)|доповнити|викласти|виключити|замінити|[ув]важати)(?=[\s:.;,]|$)/iu;
// Заголовок статті в тексті нового закону («Стаття 27. Оскарження рішень …») — не інструкція.
const ARTICLE_HEADING = /^Стаття\s+\d+[\d¹²³⁴⁵⁶⁷⁸⁹-]*\.\s+\p{Lu}/u;
const ELEM_START = /^(?:(?:у|в|до)\s+)?(?:підпункт|пункт|абзац|статт|частин|розділ|глав)\p{L}*\s/iu;
const UNSUPPORTED_RE = /[ув]\s+(?:усіх|всіх)\s+(?:числах\s+(?:та|і)\s+)?відмінках|[ув]\s+відповідн(?:ому|их)\s+(?:числі\s+(?:та|і)\s+)?відмінк|^(?:у|в|по)\s+тексті(?![\p{L}])/iu;
const WHOLE_TEXT = /^(?:у|в|по)\s+(?:(?:всьому|усьому)\s+)?тексті(?:\s+(?:Порядку|Положення|Правил|Інструкції|Методики|постанови|розпорядження|Закону|Кодексу))?\s*:\s*$/iu;
const WHOLE_TEXT_REASON = 'зміни «в усіх відмінках» чи «у тексті» акта не перевіряються автоматично';
const POSITION_RE = /(?:^|\s)позиці\p{L}*(?=[\s:.,;⟦]|$)/iu;
// Приймач тексту непідтримуваної зміни не читає далі рядка, схожого на нову інструкцію: у тексті з PDF лапки позицій
// часто не закриваються, і без цього він проковтнув би решту документа.
const INSTR_START = /^(?:\d+[.)]\s|позиці\p{L}*(?:\s|$)|замінити\s|виключити|доповнити\s|(?:у|в)\s+(?:пункт|підпункт|абзац|розділ|додат)\p{L}*\s)/iu;
const sinkStops = (pending, line) => Boolean(pending?.sink) && INSTR_START.test(String(line).trim());
const NEW_DOC_RE = /^доповнити\s+(?:постанову|розпорядження)\s+(?:новим\s+)?(?:Порядком|Положенням|Правилами|Інструкцією|Переліком|Статутом|Регламентом|Методикою|Вимогами|додатком)/iu;


// ─── Розриви сторінок із PDF: номер сторінки на початку рядка, непрочитаний заголовок (#223) ───

// Зміна після номера сторінки: «3 доповнити пунктом 14 …», «10 пункт 5 виключити», «3 у пункті 5 слова …». Не «3 частини статті 5», «10 пунктів»:
// там число лічить елементи (або це загублена маленька цифра) — множини тут немає.
const PAGE_INSTR = /^(\d{1,3})\s+(?=(?:доповнити|викласти|виключити|замінити|після|слова|слово|цифри|цифру|(?:під)?пункт|абзац|статтю|частину|главу|(?:під)?розділ|назву|(?:у|в)\s+(?:(?:під)?пункт|абзац|стат|частин|глав|(?:під)?розділ|назв|речен)\p{L}*)\s)/u;
// «10 2) у пункті 5:», «12 3. У Порядку …», «10 б) пункт 5 …» — номер сторінки перед номером зміни чи блоку («1 б)» — маленька цифра, supM).
const PAGE_MARK = /^(\d{1,3})\s+(?=\d{1,2}[.)]\s)|^(\d{2,3})\s+(?=[а-щьюяєіїґ]\)\s)/u;
// «10 у підпункті 1.2.4:», «12 у Порядку …:», «3 У пункті 2 Порядку …:» — число перед заголовком (одну цифру перед малою літерою читає supM).
const PAGE_HEAD = /^(\d{2,3})\s+(?=[УуВв]\s+\p{L})|^(\d)\s+(?=[УВ]\s+\p{L})/u;

/** Чи стоїть позиція p вихідного тексту одразу після розриву сторінки: перед рядком порожній рядок (чи \f), а вище — закінчене речення. */
function afterPageBreak(src, p) {
  let j = p - 1;
  while (j >= 0 && /\s/u.test(src[j])) j--;
  return j >= 0 && /[.;:»”"]/u.test(src[j]) && /\n[^\S\n]*\n|\f/u.test(src.slice(j + 1, p));
}

const HEAD_ELEMENT = /^(?:підпункт|пункт|абзац|статт|стате|частин|підрозділ|розділ|глав|параграф|примітк|речен|додатк|назв)/u;
const HEAD_DOCUMENT = /додат|порядк|положенн|закон|кодекс|постанов|розпорядженн|наказ/u;
/**
 * Рядок схожий на заголовок («у підпункті 1.2.4 …:», «у пунктах 3 і 4:», з розірваним словом — «у підпу нкті 1.2.4:»), але parseHeader його не
 * прочитав. Крок області «елемент, якого не прочитано»: вид — найвищий із названих (у «частині другій статті 5 …» не прочитано й статті), а коли
 * названо ще й документ чи додаток («у пункті 6 Порядку:»), — не видно й документа (вид без рівня: будь-який елемент нижче — у ньому). Слова
 * шукаємо й без пробілів між ними («стат ті 5»). «У назві Порядку:» — лише назва. Інакше null.
 */
function unreadHead(head, shown) {
  // Число чи номер, якого не прочитано, на початку («10 2.1) у пункті 11:») заголовка не ховає.
  const body = head.match(/^(?:(?:[\d.]+\)?|[а-щьюяєіїґ]\))\s+)*(?:внести\s+(?:зміни\s+)?)?(?:у|в|до)\s+(.+)$/iu)?.[1].replace(/⟦\d+⟧/gu, ' '); // назви в лапках — не назва документа
  const joined = body?.toLowerCase().replace(/[^\p{L}]/gu, '');
  if (!body || !HEAD_ELEMENT.test(joined)) return null;
  if (/^назв/u.test(joined)) return { type: 'heading', num: '', unread: shown };
  const words = body.split(/\s+/u).map((w) => w.replace(/[^\p{L}]/gu, '')).filter(Boolean);
  // «підпункт» стоїть у переліку перед «пунктом», «підрозділ» — перед «розділом»: знайдене прибираємо, щоб не знайти «пункт» у «підпункті».
  let rest = joined;
  const kinds = [];
  for (const [stem, type] of ELEM_KINDS) {
    if (!rest.includes(stem)) continue;
    kinds.push(type);
    rest = rest.replaceAll(stem, ' ');
  }
  const inDocument = HEAD_DOCUMENT.test(joined) || words.some((w) => ATTACH_WORD.test(w) || /^указ/iu.test(w));
  const type = inDocument || !kinds.length ? 'unread' : kinds.reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
  return { type, num: '', unread: shown };
}

/** «доповнити [пункт 3] [після абзацу дев'ятнадцятого] [новим] абзацом/абзацами чотирнадцятим та п'ятнадцятим такого змісту» */
function parseInsert(rest) {
  const m = rest.match(/^доповнити\s+(.*?)\s*такого\s+змісту\s*:?\s*((?:⟦\d+⟧\s*[,;]?\s*)*)$/iu);
  if (!m) return null;
  const words = m[1].split(/\s+/).filter(Boolean);
  const at = words.findIndex((w) => isInstrumental(w));
  if (at < 0) return null;
  const pre = words.slice(0, at).filter((w) => !/^нов\p{L}*$/iu.test(w));
  const afterAt = pre.findIndex((w) => /^після$/i.test(w));
  const parentWords = afterAt >= 0 ? pre.slice(0, afterAt) : pre;
  const afterWords = afterAt >= 0 ? pre.slice(afterAt + 1) : [];
  const type = elemKind(words[at]);
  const numWords = words.slice(at + 1);
  let nums = [];
  let parentOfNums = null;
  if (numWords.length) {
    const p = parseTargets([NOM[type], ...numWords].join(' '), { allowDup: true });
    if (!p.ok) return { error: p.error || 'не вдалося прочитати номер нового елемента' };
    if (p.list.some((x) => x.length !== 1)) {
      // «доповнити підпунктом 141.6.3 пункту 141.6» — після номера нового елемента названо, що доповнюють.
      const head = p.list[0].slice(0, -1);
      const key = (steps) => steps.map((s) => `${s.type}:${s.num}`).join('/');
      if (parentWords.length || !head.length || p.list.some((x) => x.length !== head.length + 1 || x[x.length - 1].type !== type || key(x.slice(0, -1)) !== key(head))) {
        return { error: 'не вдалося прочитати номер нового елемента' };
      }
      parentOfNums = head;
    }
    nums = p.list.map((x) => x[x.length - 1].num);
  }
  let parent = parentOfNums || [];
  let parentBare = null;
  // «доповнити Кодекс статтею 613», «доповнити Порядок пунктом 20» — новий елемент усього акта (документа).
  const wholeAct = /^(?:цей\s+|цю\s+)?(?:Кодекс|Закон|постанову|розпорядження|Порядок|Положення|Правила|Інструкцію|Перелік)$/iu.test(parentWords.join(' '));
  if (wholeAct) parentBare = null;
  else if (parentWords.length && bareKind(parentWords.join(' '))) parentBare = bareKind(parentWords.join(' '));
  else if (parentWords.length) {
    const p = parseTargets(parentWords.join(' '));
    if (!p.ok || p.list.length !== 1) return { error: p.error || 'кілька елементів, які доповнюють' };
    parent = p.list[0];
  }
  let after = null;
  if (afterWords.length) {
    const p = parseTargets(afterWords.join(' '));
    if (!p.ok || p.list.length !== 1) return { error: p.error || 'не вдалося прочитати, після якого елемента' };
    if (p.list[0].lostSup) return { error: LOST_SUP };
    after = p.list[0];
  }
  const count = /ами$|ями$/i.test(words[at]) ? Math.max(nums.length, 2) : 1;
  if (nums.length && nums.length !== count && !(count === 2 && nums.length > 2)) return { error: 'кількість нових елементів не збігається з їхніми номерами' };
  return { parent, parentBare, wholeAct, after, type, nums, count: nums.length || count, contents: [...m[2].matchAll(/⟦(\d+)⟧/g)].map((x) => Number(x[1])) };
}

/**
 * «абзаци двадцятий – двадцять третій вважати відповідно абзацами двадцять першим – двадцять четвертим»;
 * «відповідно» буває й у кінці: «абзаци другий та третій вважати абзацами третім та четвертим відповідно».
 * Різна кількість елементів до і після — не відмова: це помилка нумерації, її покаже checkRenumber.
 * Кілька пар в одному реченні («пункт 6 вважати пунктом 4, а пункт 10 вважати пунктом 5») — одна перенумерація. Назву елемента після
 * «вважати» пропускають: «абзаци третій – п'ятий вважати відповідно четвертим – шостим».
 */
function parseRenumber(clause) {
  const text = clause.replace(RENUMBER_START, '').replace(/[\s.;,»”"]+$/u, '');
  const split = text.split(/\s*,\s*(?:а\s+)?(?=(?:під)?(?:пункт|абзац|частин|статт|розділ|глав|речен)\p{L}*\s[^,]*?\s[ув]важати\s)/iu);
  const from = [];
  const to = [];
  const bare = []; // нові номери так, як їх записано
  for (const part of split.every((x) => /\s[ув]важати[\s,]/iu.test(x)) ? split : [text]) {
    const m = part.match(/^(.+?)\s+[ув]важати,?\s+(?:відповідно,?\s+)?(.+?)(?:,?\s+відповідно)?$/iu);
    if (!m) return null;
    const a = parseTargets(m[1], { max: 100 });
    if (!a.ok) return { error: a.error };
    const b = parseTargets(isOrdinal(m[2].split(/\s+/)[0]) ? `${NOM[a.list[0].at(-1).type]} ${m[2]}` : m[2], { max: 100, strayDash: true });
    if (!b.ok) return { error: b.error };
    // «вважати абзацами – десятим»: тире могло загубити перший номер.
    if (a.list.length !== b.list.length && /^\p{L}+\s+[-–—‐‒−]\s/u.test(m[2])) return { error: `не вдалося прочитати діапазон у «${m[2]}»` };
    from.push(...a.list);
    // «абзац третій пункту 5 вважати абзацом другим» — абзацом другим того самого пункту 5.
    // А «абзац другий частини першої вважати частиною другою» — не частиною всередині частини: лишаються лише вищі рівні.
    bare.push(...b.list);
    to.push(...b.list.map((x, k) => (x.length === 1 ? compose(a.list[Math.min(k, a.list.length - 1)].slice(0, -1), x) : x)));
  }
  return { from, to, bare };
}

/** «… перенумерувати», «змінити нумерацію …» — нові номери не названо. */
const FREE_RENUMBER = /(?:^|\s)(?:перенумер\p{L}*|нумераці\p{L}*\s(?:.*\s)?(?:змін|уточн|привес|с?коригув|відкоригув)\p{L}*ти(?!\p{L})|(?:змін|уточн|привес|с?коригув|відкоригув)\p{L}*ти\s(?:[^,;]*\s)?нумераці\p{L}*)/iu;
/** «У зв'язку з цим змінюється нумерація …»: після такого вступу досить самого слова. */
const LEAD_FREE = new RegExp(`^${RENUMBER_LEAD}.*?(?:^|[\\s,])(?:перенумер|нумераці)\\p{L}*`, 'iu');
const RENUMBER_ALONE = new RegExp(`^(?:${RENUMBER_LEAD}|(?:наступн|подальш|решт|нумераці)\\p{L}*\\s)`, 'iu');
const RENUMBER_START = new RegExp(`^(?:${RENUMBER_LEAD},?\\s+)?(?:відповідно,?\\s+)?`, 'iu');
/** Порядкове слово чи його початок: «четвертим», «двадцять», «восьмим-двадцятим». */
const isOrdinal = (word) => {
  const n = numOf(String(word ?? '').split(/[-–—‐‒−]/u)[0]);
  return Boolean(n?.ord || n?.tens);
};

/**
 * Яку перенумерацію не прочитано (#224): {type — що перенумеровують, base — елемент, у якому (null — не видно), min — найменший названий номер}
 * або null, якщо це не перенумерація. На це спирається applyAll: помилка в номері, який вона могла змінити, — ще не «немає».
 */
function unreadRenumber(clause, base) {
  // «вважати таким, що втратив чинність», «вважати, що …» — не про номери; «перенумерувати», «змінити нумерацію» — про них.
  const free = FREE_RENUMBER.test(clause) || LEAD_FREE.test(clause);
  if (!free && !/(?:^|\s)[ув]важати(?=[\s,]|$)(?!,?\s+(?:що|так\p{L}+)(?!\p{L}))/iu.test(clause)) return null;
  const words = clause.replace(RENUMBER_START, '').split(/[\s,;:.–—-]+/u).filter(Boolean);
  const at0 = words.findIndex((w) => elemKind(w));
  if (at0 < 0) return null;
  const type = elemKind(words[at0]);
  // Номери саме цих елементів («абзаци двадцять перший – … пункту 2»: 21, а не 20, 1 і 2).
  const nums = [];
  let typo = free;
  let kind = type;
  for (let k = at0 + 1; k < words.length; k++) {
    const w = words[k];
    const n = numOf(w);
    if (elemKind(w)) kind = elemKind(w);
    else if (/^(?:[ув]важати|відповідно)$/iu.test(w)) kind = type;
    else if (kind !== type) continue;
    else if (n?.tens) {
      const next = numOf(words[k + 1] || '');
      const unit = next?.ord && Number(next.num) < 10 ? Number(next.num) : 0;
      if (unit) k++;
      nums.push(n.tens + unit);
    } else if (plainInt(n?.num) != null) nums.push(plainInt(n.num));
    // Порядкове слово з опискою («читвертим»): найменшого номера не знаємо.
    else if (!n && !/^нов\p{L}+$/iu.test(w) && /(?:ий|ій|ім|им|их|ими)$/iu.test(w)) typo = true;
  }
  // «абзаци … пункту 12 вважати …» — елемент названо в самій перенумерації.
  const own = clause.match(/\s((?:підпункту|пункту|частини|статті|глави|розділу)\s[^,]+?)\s+(?:[ув]важати|виключити|замінити|доповнити|викласти)(?!\p{L})/iu)?.[1];
  const p = own && RANK[elemKind(own.split(/\s+/)[0])] < RANK[type] ? parseTargets(own) : null;
  const at = p?.ok && p.list.length === 1 ? compose(base, p.list[0]) : base;
  // Абзаци, частини, пункти — чиїсь: немає вищого елемента — невідомо, чиї.
  return { type, base: at?.length && !at.some((s) => s.unread) ? at : null, min: nums.length && !typo ? Math.min(...nums) : null };
}

/** Чи є слова зміни лише в названому елементі виду type, а не в сусідніх: тоді це він, хоч би як змінилися номери. */
function wordsOnlyHere(doc, ins, type, draft) {
  const look = ins.op === 'insert_after_words' ? ins.words?.after : ['replace_words', 'delete_words'].includes(ins.op) ? ins.words?.old : null;
  const k = look ? (ins.target || []).findIndex((s) => s.type === type) : -1;
  const node = k >= 0 ? find(doc, ins, ins.target.slice(0, k + 1)).node : null;
  return Boolean(node?.parent) && findWords(draft.textOf(node.parent), look).length === 1;
}

/** Чи могла непрочитана перенумерація u змінити номер якогось із кроків елемента steps. */
function renumberTouches(u, steps) {
  const k = (steps || []).findIndex((s) => s.type === u.type);
  if (k < 0 || (u.min != null && plainInt(steps[k].num) != null && plainInt(steps[k].num) < u.min)) return false;
  return !u.base || [u.base, u.short].some((base) => base && pathKey(steps.slice(0, k)) === pathKey(base));
}

/** Найменший номер у перенумерації: елементів із меншими номерами вона не зачіпає. Номер із маленькою цифрою — невідомо (null). */
function leastNum(steps) {
  const nums = steps.map((x) => plainInt(x.at(-1).num));
  return nums.length && nums.every((x) => x != null) ? Math.min(...nums) : null;
}

/** Шлях без названих вищих рівнів (keys — їхні pathKey); останній крок лишається завжди. */
const withoutSteps = (steps, keys) => steps.filter((s, k) => k === steps.length - 1 || !keys.includes(pathKey([s])));

// ─── Заголовки (акт, затверджений документ, область) ───────────────────────

// «у типовому договорі …, затвердженому зазначеною постановою» — теж затверджений документ.
const ATTACH_WORD = /^(поряд|положенн|правил|інструкці|перелік|статут|регламент|методик|вимог|технічн|догов|критері|умов)\p{L}*$/iu;
// «…, затверджених цією (зазначеною) постановою», «…, затвердженому постановою …» — перед цим точно назва затвердженого
// документа, навіть якщо її першого слова немає в ATTACH_WORD («У Тарифах …», «У Номенклатурі …»).
const APPROVED_BY = /^,\s*затверджен\p{L}*\s+(?:(?:цією|цим|даною|даним|зазначен\p{L}*|вказан\p{L}*|наведен\p{L}*|тією|тим)\s+)?(?:постанов|розпорядженн|наказ|указ|рішенн)/iu;
const NOT_DOC_NAME = /^(?:Кабінет\p{L}*|Міністр\p{L}*|Україн\p{L}*|Закон\p{L}*|Кодекс\p{L}*|Конституці\p{L}*|Верховн\p{L}*|Президент\p{L}*|постанов\p{L}*|розпорядженн\p{L}*|наказ\p{L}*|указ\p{L}*)$/iu;
const ELEMENT_WORD = /^(?:пункт|підпункт|абзац|розділ|підрозділ|глав|частин|стат|додат|назв|граф|позиці|рядк|примітк|тексті|речен)/iu;
// «У постанові», «у розпорядженні» — сам акт без реквізитів.
const KIND_ONLY = /^(?:у|в|до)\s+(постанов|розпорядженн|закон|указ|наказ)\p{L}*$/iu;
const KIND_OF = { постанов: 'resolution', розпорядженн: 'kmu_order', закон: 'law', указ: 'decree', наказ: 'order' };

/**
 * Заголовок блоку змін: «1. У Порядку …, затвердженому постановою … від … № …(Офіційний вісник …):»,
 * «Внести до пункту 1 Порядку …, затвердженого постановою … такі зміни:», «У Законі України «…»:», «у пункті 9:».
 */
const ANNEX_HEAD = /^(?:\d+\.\s*)?(?:(?:у|в)\s+додатку|додаток)\s*(?:№\s*)?(\d+(?:-\d+)?)?\s+до\s+(.+?)\s*$/iu;
// «До додаткового переліку …», «у примірному договорі …»: прикметник з малої літери — теж частина назви (#175); не порядковий номер («пункту першого Порядку») і не «цього».
const LEAD_ADJ = /^(?!(?:перш|друг|трет|четверт|п['’]ят|шост|сьом|восьм|дев['’]ят|десят|двадцят|тридцят|сороков|шістдесят|сімдесят|вісімдесят|дев['’]яност|сот|останн|передостанн|нов|так|сам|наступн|\p{L}+надцят|цього|цієї|цих|зазначен|вказан|назван|затверджен|відповідн|дан|згадан|вищ|чинн)\p{L}*$)\p{Ll}{3,}(?:ого|ої|их|ому|ій)$/u;
/**
 * З якого слова (не далі at) починається назва документа: «додаткового переліку», «Єдиних державних вимог», «Державних санітарних норм і правил»,
 * «Типовій формі договору» — слова перед словом виду (words[at]), що належать до назви.
 */
function leadStart(words, at) {
  const from = /^(?:та|і|й)$/u.test(words[at - 1] || '') && /^норм$/iu.test(words[at - 2] || '') ? at - 2 : /^форм(?:а|и|і|у)$/iu.test(words[at - 1] || '') ? at - 1 : at;
  let k = from;
  while (k > 0 && LEAD_ADJ.test(words[k - 1])) k--;
  return k > 0 && k < at && /^\p{Lu}\p{Ll}+(?:ого|ої|их|ому|ій)$/u.test(words[k - 1]) ? k - 1 : k;
}
/** Слова-відсилки перед видом документа: «цього Порядку», «зазначеного Положення» — не частина назви. */
const POINTING = /^(?:цього|цієї|цих|зазначен\p{L}*|вказан\p{L}*|назван\p{L}*|згадан\p{L}*|дан(?:ого|ої|их)|вище(?:зазначен|вказан|назван)\p{L}*)\s+/iu;
/** Назва документа, як її пише проєкт, разом із прикметником з малої літери. */
const saidTitle = (x) => (x.lead ? `${x.lead} ${x.name}` : x.name);
const annexOf = (num, of) => ({ annex: num || '', name: `додаток${num ? ` ${num}` : ''} до ${of}`.replace(/\s+/g, ' '), word: 'додаток', of });

/** «У Порядку», «У Порядку здійснення …» — той самий затверджений документ, що й attachment (перше слово й початок назви). */
function sameAttachment(head, attachment) {
  const m = head.match(/^(?:у|в)\s+(\p{L}+)(.*)$/iu);
  if (!m || !ATTACH_WORD.test(m[1])) return false;
  const stem = (w) => w.toLowerCase().slice(0, 5);
  const name = String(attachment.name || '').toLowerCase().replace(/\s+/gu, ' ');
  if (stem(m[1]) !== stem(name.split(' ')[0] || '')) return false;
  const rest = m[2].trim().toLowerCase().split(/\s+/u).filter(Boolean).slice(0, 3);
  return rest.every((w) => name.includes(w.replace(/[,.;:]+$/u, '')));
}

/**
 * «пункт 5 додатка 2 [до Порядку]», «пункт 9 Порядку», «пункт 2 постанови», «розпорядження Кабінету Міністрів України» — без реквізитів:
 * елемент того самого акта act чи документа attachment, який змінюють (#272). Інший вид акта чи інша назва документа — null, не вгадуємо.
 * @returns {{elements: string, attachment: object|null}|null}
 */
function splitOwn(text, act, attachment) {
  if (!act) return null;
  const words = text.replace(/[\s:;,.]+$/u, '').trim().split(/\s+/u);
  const at = words.findIndex((w) => /^додат(?:ка|ку)$/iu.test(w) || ATTACH_WORD.test(w) || /^(?:постанов|розпорядженн|закон|указ|наказ)\p{L}*$/iu.test(w) || /^(?:цього|цієї)$/iu.test(w));
  if (at < 0) return null;
  const elements = words.slice(0, at).join(' ').replace(/^(?:у|в)$/iu, '');
  const main = attachment?.annex != null ? { name: attachment.of, word: (attachment.of.split(/\s+/)[0] || '').toLowerCase() } : attachment;
  const docOf = (name) => {
    const s = name.replace(/^(?:цього|цієї|зазначено\p{L}+|вказано\p{L}+)\s+/iu, '');
    const kind = s.match(/^(постанов|розпорядженн|закон|указ|наказ)\p{L}*(?:\s+(?:Кабінету\s+Міністрів\s+)?України)?$/iu);
    if (kind) return KIND_OF[kind[1].toLowerCase()] === act.kind ? { attachment: null } : null;
    return main && ATTACH_WORD.test(main.name.split(/\s+/)[0] || '') && sameAttachment(`у ${s}`, main) ? { attachment: main } : null;
  };
  const doc = words.slice(at).join(' ');
  const annex = doc.match(/^додат(?:ка|ку)\s*(?:№\s*)?(\d+(?:-\d+)?)?(?:\s+до\s+(.+))?$/iu);
  const host = annex && !annex[2] ? { attachment: main } : docOf(annex ? annex[2] : doc);
  if (!host) return null;
  return { elements, attachment: annex ? { ...annexOf(annex[1], host.attachment ? saidTitle(host.attachment) : act.raw), ...(!annex[2] && !host.attachment ? { ofImplied: true } : {}) } : host.attachment };
}

// Римський номер розділу перед назвою документа («до розділу II Порядку …») — не частина назви, хоч і з великої літери (#171).
const ROMAN_NUM = /^[IVXLCDMІХ]+[-\d¹²³⁴⁵⁶⁷⁸⁹⁰]*$/u;

// «…, затвердженого пунктом 1 постанови …», «… затверджених підпунктом 2 пункту 1 наказу …» — теж реквізити: акт названо після пункту.
const BY_ITEM = /^,?\s+затверджен(?![нь])\p{L}*\s+(?:(?:під)?пункт\p{L}*|розділ\p{L}*)\s+[\dIVXІХ][^\s,]*(?:\s+(?:(?:під)?пункт\p{L}*\s+)?[\dIVXІХ][^\s,]*)*\s+(?:постанов|розпорядженн|наказ|указ|рішенн)/iu;
const BY_ITEM_END = new RegExp(`${BY_ITEM.source.replace(/^\^/u, '')}[\\s\\S]*$`, 'iu');

/**
 * Справжні реквізити після назви затвердженого документа: дієприкметник «затверджен…», після якого названо акт («…, затвердженого
 * постановою …», «… затвердженого цією постановою», «…, затвердженого пунктом 1 постанови …»). Іменник у самій назві («Порядку погодження
 * та затвердження …», «… складання, розгляду, затвердження та …») і дієприкметник без акта після нього («… коригування затверджених тарифів»,
 * «…, затверджених у державному бюджеті …») — частина назви (#171).
 */
const isRequisites = (s) => /^,?\s+затверджен(?![нь])\p{L}*\s/iu.test(s) && (REQUISITES.test(s) || BY_ITEM.test(s));

/** Позиція at — усередині лапок (назва акта: «Про затвердження Порядку …»). */
function inQuotes(text, at) {
  const s = text.slice(0, at);
  const open = (s.match(/[«“„]/gu) || []).length;
  const close = (s.match(/[»”]/gu) || []).length;
  return open > close || (s.match(/"/gu) || []).length % 2 === 1;
}

/**
 * Де в заголовку починаються реквізити затвердженого документа (−1 — «затверджен…» немає): перші справжні реквізити поза лапками
 * (isRequisites). Немає їх або перше «затверджен…» — у лапках (назва акта «Про затвердження …»), — перше «затверджен…», як до #171:
 * краще обрізана назва, ніж зміни до самої постанови замість документа. Назву, обрізану так, сервер називає «прочитано не повністю»
 * (headTarget — truncated, headNameCut).
 */
function approvalAt(text) {
  let first = -1;
  for (const m of String(text).matchAll(/,?\s+затверджен\p{L}*\s/giu)) {
    if (first < 0) {
      first = m.index;
      if (inQuotes(text, first)) return first;
    }
    if (!inQuotes(text, m.index) && isRequisites(text.slice(m.index))) return m.index;
  }
  return first;
}

/** Місце зміни в заголовку — «до [пункту 3 розділу II]»: кроки або null (не прочитано чи елементів кілька). */
function onePlace(place) {
  const p = parseTargets(placeWords(place));
  return p.ok && p.list.length === 1 && p.list[0].every((x) => x.num || x.type === 'heading') ? withNames(p.list[0], place) : titledPlace(place);
}
const LOCATIVE = { пункт: 'пункті', підпункт: 'підпункті', абзац: 'абзаці', параграф: 'параграфі', розділ: 'розділі', підрозділ: 'підрозділі', стаття: 'статті', частина: 'частині', глава: 'главі' };
const placeWords = (s) => s.replace(/^\s*(?:\d+\.\s*)?(?:внести\s+)?(?:(?:такі\s+)?змін[иу]\s+)?/iu, '').replace(/\s+/gu, ' ').trim();
const TITLED = /(?<!\p{L})((?:(?:під)?розділ|глав)\p{L}*)\s+(?:([IVXLCІХ\d][-IVXLCІХ\d¹²³⁴⁵⁶⁷⁸⁹]*)\.?\s+)?[«“„"]([^«»“”„"]{2,300})[»”"]/giu;
/** «До розділу III «Облік» …» — і номер, і назва: назву (named) nameSections звірить з офіційним текстом, бо номер у проєкті може бути хибний. */
function withNames(steps, place) {
  const names = [...String(place).matchAll(TITLED)].filter((m) => m[2]);
  return !names.length ? steps : steps.map((x) => {
    const m = HAS_HEADING.has(x.type) && names.find((y) => elemKind(y[1].toLowerCase()) === x.type && (parseTargets(`${y[1]} ${y[2]}`).list?.[0]?.at(-1)?.num ?? y[2]) === x.num);
    return m ? { ...x, named: m[3].replace(/\s+/gu, ' ').trim() } : x;
  });
}
/**
 * «розділу «Облік»», «пункту 3 розділу «Облік»» — розділ (підрозділ, главу) названо лише заголовком: крок без номера, а з назвою (titled); номер
 * знаходить applyAll за заголовком в офіційному тексті (nameSections, #279). «Розділу II «Облік»» — з номером. Інакше null.
 */
function titledPlace(place) {
  const names = [];
  const said = placeWords(place).replace(TITLED, (_, w, num, name) => `${w} ${num || 9000 + names.push(name)}`);
  const p = /[«“„"]/u.test(place) ? parseTargets(said) : null;
  if (!p?.ok || p.list.length !== 1) return null;
  return withNames(p.list[0].map((x) => (names[x.num - 9001] && HAS_HEADING.has(x.type) ? { ...x, num: '', titled: names[x.num - 9001].replace(/\s+/gu, ' ').trim() } : x)), place);
}

/**
 * Область із заголовка h; місце перед назвою документа названо, але не прочитано («до преамбули Порядку …») — крок «не прочитано», а не весь
 * документ. «До пунктів 3 і 4 Порядку …» — вид кроку «пункт» (unreadHead): зміна, що сама називає пункт, від нього не залежить.
 */
function headScope(h) {
  if (!h?.lost || !LOST_PLACE.test(h.lost)) return h?.scope || [];
  // «пунктів 3 і 4 додаткового переліку»: прикметник після номера — з назви документа, а не з місця.
  const place = placeWords(h.lost).replace(/^(?:у|в|до)\s+/iu, '').replace(/(?<=\d)\s+[а-щьюяєіїґ’']{4,}(?:ого|ої|их)$/u, '');
  if (annexesNamed(`${place} …`)) return annexesScope(`${place} …`);
  return [unreadHead(`у ${place.replace(/^(?:деяких|окремих)\s+/iu, '')}`, place) || { type: 'unread', num: '', unread: place }];
}

function parseHeader(head, quotes, codes, ctxAct = null) {
  const shown = []; // де в text стоять тексти в лапках: from–to, а в head — після якої позиції
  let grown = 0;
  const text = head.replace(/⟦(\d+)⟧/g, (m, i, at) => {
    const q = `«${quotes[Number(i)]}»`;
    shown.push({ from: at + grown, to: at + grown + q.length, head: at + m.length });
    grown += q.length - m.length;
    return q;
  });
  // head після позиції p тексту text: «… статті 5 …» після назви акта (elementAfterAct).
  const restAfter = (p) => {
    let shift = 0;
    for (const q of shown) {
      if (p >= q.to) shift = q.to - q.head;
      else if (p > q.from) return head.slice(q.head);
    }
    return head.slice(p - shift);
  };
  const all = findReferences(text, { codes }).mentions;
  // «У розпорядженні … № 100 «…» – із змінами, внесеними згідно з розпорядженням … № 200:» — акт, до якого вносяться зміни, —
  // перший; акти після «із змінами, внесеними …» його лише змінювали (#131). Якщо перший не розпізнано — акт не визначено, а не
  // той, що змінював.
  const amendedAt = text.search(/(?:із|зі|з)\s+змінами,?\s+внесеними/iu);
  const refs = all.filter((m) => !m.anaphor && (m.num || m.date || m.title) && (amendedAt < 0 || m.start < amendedAt));
  // Названо лише акт, що змінював, — і нічого не вгадуємо з попереднього блоку («У додатку 1 до розпорядження … – із змінами …»).
  if (!refs.length && amendedAt >= 0 && all.some((m) => !m.anaphor && (m.num || m.date || m.title))) return null;
  let act = refs[0] || null;
  // «Порядку …, вилученими відповідно до Закону України «…», затвердженого постановою … № …» — закон тут частина назви
  // документа, а зміни вносяться до документа, затвердженого постановою.
  // Іменник «затвердження» в назві («… складання, розгляду, затвердження та …») — не реквізити (#171).
  const apprAt = text.search(/,\s*затверджен(?![нь])\p{L}*\s/iu);
  // Лише коли перша згадка вся до «затвердженого»: згадка «абзацу 4 пункту 3 Порядку …, затвердженого Указом … № 10
  // (в редакції Указу … № 20)» сама охоплює «затвердженого», і це вже правильний акт.
  if (act && apprAt >= act.start + act.raw.length && APPROVED_BY.test(text.slice(apprAt))) {
    const approving = refs.find((m) => m.start > apprAt);
    if (approving && text.slice(0, apprAt).split(/\s+/).some((w) => ATTACH_WORD.test(w.replace(/[^\p{L}]/gu, '')))) act = approving;
  }
  // Акт, названий раніше: «…, затвердженому зазначеною постановою», «У пункті 3 зазначеної постанови», або просто «У постанові»
  // (у «ЗМІНАХ, що вносяться до постанови …» — та сама постанова). Вид акта має збігатися.
  let anaphor = null;
  let nameEnd = act ? act.end : null; // де в text закінчується назва акта
  if (!act && ctxAct) {
    anaphor = all.find((m) => m.anaphor && (!m.kind || !ctxAct.kind || m.kind === ctxAct.kind)) || null;
    const kindOnly = text.trim().match(KIND_ONLY);
    // «У Порядку …, затвердженому цією постановою:» у «ЗМІНАХ, що вносяться до постанови …» — та сама постанова
    // (посилання на себе сервер посилань не вважає згадкою акта).
    const self = text.match(/затвердж\p{L}*\s+(?:цією|цим|даною|даним)\s+(постанов|розпорядженн|наказ|указ)\p{L}*/iu);
    if (anaphor || (kindOnly && KIND_OF[kindOnly[1].toLowerCase()] === ctxAct.kind) || (self && KIND_OF[self[1].toLowerCase()] === ctxAct.kind)) {
      act = ctxAct;
      nameEnd = anaphor ? anaphor.end : self ? self.index + self[0].length : null;
    }
  }
  // «У додатку 2 до Порядку і умов:», «Додаток до Положення» — додаток (форма, примірний договір) до документа, названого раніше.
  const annexM = !act && ctxAct ? text.trim().match(ANNEX_HEAD) : null;
  // «У додатку 1 до розпорядження … 8 серпня 2019 р. № 904-р» з реквізитами, яких сервер посилань не прочитав, — інший акт, не
  // названий раніше: не вгадуємо (#131).
  if (annexM && /^(?:постанов|розпорядженн|наказ|указ|закон|кодекс)\p{L}*\s.*\d/iu.test(annexM[2])) return null;
  if (annexM) return { act: ctxAct, attachment: annexOf(annexM[1], annexM[2]), scope: [], scopeRaw: '' };
  let attachment = null;
  // «Внести до додатка (у додаток) до розпорядження …», «У додатку 2 до постанови …:» — зміни в додатку до самого акта
  // (перелік, форма), а не в його тексті: без цього пункти додатка шукалися б серед пунктів розпорядження.
  const annexBefore = act && !act.anaphor && act.start > 0
    ? text.slice(0, act.start).match(/(?:^|[\s(])додат(?:ок|ку|ка)\s*(?:№\s*)?(\d+(?:-\d+)?)?\s+до\s*$/iu)
    : null;
  if (annexBefore) attachment = annexOf(annexBefore[1], act.raw);
  let scopeText = '';
  let scopeRaw = '';
  const appr = annexBefore ? -1 : approvalAt(text);
  const words = text.split(/\s+/).filter(Boolean);
  if (act && appr >= 0) {
    const before = text.slice(0, appr).split(/\s+/).filter(Boolean);
    const at = before.findIndex((w) => ATTACH_WORD.test(w.replace(/[^\p{L}]/gu, '')));
    if (at >= 0) {
      const start = at > 0 && /^\p{Lu}/u.test(before[at - 1]) && !/^(У|В|До)$/.test(before[at - 1]) && !ROMAN_NUM.test(before[at - 1]) ? at - 1 : at;
      const lead = start === at ? leadStart(before, at) : start;
      attachment = { name: before.slice(start).join(' '), word: before[at].replace(/[^\p{L}']/gu, '').toLowerCase(), ...(lead < start ? { lead: before.slice(lead, start).join(' ') } : {}) };
      scopeText = before.slice(0, lead).join(' ');
      // «Внести у Додаток до Порядку …, затвердженого постановою …» — зміни в додатку до Порядку, а не в самому Порядку.
      const annexOfDoc = scopeText.match(/(?:^|\s)додат(?:ок|ку|ка)\s*(?:№\s*)?(\d+(?:-\d+)?)?\s+до$/iu);
      if (annexOfDoc) {
        attachment = annexOf(annexOfDoc[1], saidTitle(attachment));
        scopeText = scopeText.slice(0, annexOfDoc.index).trim();
      }
    } else if (APPROVED_BY.test(text.slice(appr))) {
      // Невідома назва затвердженого документа («У Тарифах …», «В особливостях …», «В абзаці першому пункту 17 схеми …,
      // затвердженої постановою …»): назва — після слів елемента. Не вийшло — не розпізнаємо: інакше пункти документа
      // шукалися б серед пунктів постанови.
      const lead = /^(?:\d+\.|[IVXІХ]+\.)$/u.test(before[0] || '') ? 1 : 0;
      let k = lead + (/^(?:у|в|до)$/iu.test(before[lead] || '') ? 1 : 0);
      for (let e = before.length - 1; e > k; e--) {
        const p = parseTargets(before.slice(lead, e).join(' '));
        if (p.ok && p.list.length === 1 && p.list[0].every((s) => s.num)) {
          k = e;
          break;
        }
      }
      if (/^тексті$/iu.test(before[k] || '')) k++;
      const first = (before[k] || '').replace(/[^\p{L}']/gu, '');
      if (!first || ELEMENT_WORD.test(first) || NOT_DOC_NAME.test(first)) return null;
      const w = first.toLowerCase();
      attachment = { name: before.slice(k).join(' '), word: w.length <= 5 ? w.slice(0, -1) : w };
      scopeText = before.slice(0, k).join(' ');
    }
  } else if (act === ctxAct && act) {
    // «У пункті 3 зазначеної постанови» — елемент перед відсилкою; «У постанові» — без елемента.
    scopeText = anaphor?.elements?.length === 1 ? anaphor.elements[0] : anaphor ? text.slice(0, text.indexOf(anaphor.raw)) : '';
    // «3) у додатку до зазначеної постанови:» — зміни в додатку, а не в самій постанові (#279).
    const annexOfSaid = anaphor && scopeText.match(/(?:^|\s)додат(?:ок|ку|ка)\s*(?:№\s*)?(\d+(?:-\d+)?)?\s+до\s*$/iu);
    if (annexOfSaid) {
      attachment = annexOf(annexOfSaid[1], anaphor.raw);
      scopeText = scopeText.slice(0, annexOfSaid.index).trim();
    }
  } else if (act) {
    // «У статті 5 Закону України …» — елемент перед видом акта. Кілька елементів («Пункти 5, 6 частини третьої
    // статті 12 Закону …») — не область заголовка, а перелік для інструкції з номером блоку (scopeRaw).
    // «Пункт 3 1 статті 5 Закону …» (розірваний надрядковий 3¹?) — номер неоднозначний: не область, а текст для інструкції,
    // як і раніше, коли такий номер читався переліком.
    const uncertain = Boolean(act.elementsUncertain);
    scopeText = act.elements?.length === 1 && !uncertain ? act.elements[0] : '';
    // «Внести до пункту 256.9 статті 256 Податкового кодексу …»: крапкових номерів сервер посилань у ланцюжку не читає —
    // крапкові елементи перед ним беремо з тексту.
    const dottedPre = act.start > 0 && act.elements?.length === 1 && !uncertain
      ? text.slice(0, act.start).match(/((?:(?:під)?пункт\p{L}*\s+\d+[-¹²³⁴⁵⁶⁷⁸⁹⁰⁻\d]*(?:\s?\.\s?\d+[-¹²³⁴⁵⁶⁷⁸⁹⁰⁻\d]*)+\s+)+)$/u)
      : null;
    if (dottedPre) scopeText = `${dottedPre[1].trim()} ${act.elements[0]}`;
    if (act.elements?.length > 1 || uncertain) {
      const kw = text.search(/\s(?:Закону|Кодексу|Конституції|постанови|розпорядження|указу|наказу|Основ)(?=\s)/u);
      if (kw > 0) scopeRaw = text.slice(0, kw).replace(/^(?:\d+\.|[IVXІХ]+\.)\s*/u, '').trim();
    }
  } else {
    scopeText = words.join(' ');
  }
  scopeText = scopeText.replace(/^(?:\d+\.|[IVXІХ]+\.)\s*/u, '').replace(/^(?:внести\s+)?(?:зміни\s+)?/iu, '').trim();
  let scope = [];
  if (scopeText && /\d|\p{L}/u.test(scopeText)) {
    const p = parseTargets(scopeText.replace(/\s+такі\s+зміни$/iu, ''));
    if (p.ok && p.list.length === 1) scope = withNames(p.list[0], scopeText);
    else scope = titledPlace(scopeText) || [];
    if (!scope.length && !act) return null;
  }
  if (!act && !scope.length) return null;
  // Після назви акта названо ще один акт («У Законі А і Законі Б статтю 5 …») — чий далі елемент, не видно (others).
  const later = nameEnd == null ? [] : refs.filter((m) => m.start >= nameEnd && ((x) => x.split('(').length <= x.split(')').length)(text.slice(nameEnd, m.start)));
  const others = secondDoc(attachment?.name || '') || later.length > 0;
  // Два документи чи місця («Порядку … та Положення …», «пункту 2 та додатка 1 до Порядку …»): зміна одним реченням стосується обох. Той самий
  // елемент того самого акта вдруге, у самому реченні після назви проєкту («Про внесення зміни до … Внести до …»), — не другий акт.
  const place = (m) => JSON.stringify([m.num, m.date, m.elements || []]);
  const named = attachment?.name || '';
  const twoDocs = secondDoc(named) || SECOND_PLACE.test(named) || (nameEnd != null && secondDoc(withoutQuoted(text.slice(nameEnd, amendedAt < 0 ? undefined : amendedAt))))
    || (appr >= 0 && /^,?\s*(?:затверджен|схвален)(?:их|і)\s/iu.test(text.slice(appr)) && !PLURAL_DOC.test(attachment?.word || '') && !/^\S+\s+(?:та|і|й)\s+\p{Ll}/u.test(named))
    || /(?:\s(?:та|і|й)|,)$/u.test(scopeText) || later.some((m) => !m.num || place(m) !== place(refs[0]) || !/(?<!\p{L})Внести\s/u.test(text.slice(nameEnd, m.start)));
  // Перед назвою акта названо елемент, якого не прочитано («У розділі «Ведення» Порядку …», «У преамбулі Закону …»): елемент після назви сам не каже, де зміна.
  let lead = scopeText;
  if (act && act !== ctxAct && (!attachment || annexBefore)) {
    const pre = text.slice(0, act.start).replace(/(?:^|(?<=\s))додат(?:ок|ку|ка)\s*(?:№\s*)?(?:\d+(?:-\d+)?)?\s+до\s*$/iu, '').replace(/(?:(?:під)?пункт\p{L}*\s+[-\d.\s¹²³⁴⁵⁶⁷⁸⁹⁰⁻]+)+$/iu, (m) => (scope.length ? '' : m));
    lead = !LEAD_PLAIN.test(pre) ? pre : act.elements?.length && !scope.length && !scopeRaw ? act.elements.join(', ') : '';
    // «У другому реченні абзацу третього пункту 2 постанови …», «до розділу «Облік» Закону …» — місце читається разом зі словами перед назвою акта.
    const own = lead && !scopeRaw ? onePlace(lead === pre && act.elements?.length === 1 ? `${pre} ${act.elements[0]}` : lead) : null;
    if (own) [scope, lead] = [own, ''];
  } else if (scope.length || LEAD_PLAIN.test(lead)) lead = '';
  return { act, attachment, scope, scopeRaw, rest: nameEnd == null ? '' : restAfter(nameEnd), others, twoDocs, lost: lead.replace(/^\s*(?:\d+\.|[IVXІХ]+\.)\s*/u, '').trim() };
}

/** «пункт ⟦3⟧» — літера в лапках є номером, а не словами: «пункт «д»». */
const letterNums = (s, quotes) => s.replace(/((?:під)?пункт\p{L}*)\s+⟦(\d+)⟧/giu, (m, w, i) => (/^\s*[а-щьюяєіїґ]\s*$/u.test(quotes[Number(i)]) ? `${w} «${quotes[Number(i)].trim()}»` : m));

const ELEMENT_NAMED = /(?<![\p{L}\d'-])(?:(?:у|в|до)\s+)?(?:(?:під)?(?:пункт|розділ)|абзац|статт|стате|частин|глав|параграф|примітк|речен|додат|назв)\p{L}*/iu;
// Перед назвою акта — лише слова, що не звужують місця зміни: «У», «Внести до», «У тексті».
// Лише самі слова місця: «додаткового переліку», «графіка», «названого» — не місце.
const LOST_PLACE = /(?<!\p{L})(?:(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|параграф|позиці)\p{L}{0,3}|статей|приміт\p{L}*|речен\p{L}*|назв(?:а|и|у|і|ою)|преамбул\p{L}*|вступ(?:у|і)?|граф(?:а|и|у|і|ах|ам)?|ряд(?:ок|к\p{L}*)|колон\p{L}*|стовпц\p{L}*|таблиц\p{L}*|заголов\p{L}*|додат(?:ок|к(?:а|у|и|ів|ам|ах|ом)))(?!\p{L})/iu;
// «У назві та тексті» — увесь елемент чи документ.
const LEAD_PLAIN = /^\s*(?:(?:\d+|[IVXІХ]+)\.\s*)?(?:(?:назв[иуі]\s+(?:та|і|й)\s+(?:[ув]\s+)?тексті?|тексті?\s+(?:та|і|й)\s+(?:[ув]\s+)?назв[иуі]|[ву]нести|зміни|зміну|змін|доповнення|такі|та|і|до|у|в|тексті?)(?!\p{L})[\s,]*)*$/iu;
/** «Порядку … та Положенні …, затверджених …» — чи названо в s ще один документ чи акт (з великої літери). */
const secondDoc = (s) => [...s.matchAll(/(?:[\s,](?:та|і|й)|,)\s+(?:(?:у|в|до)\s+)?(\p{Lu}\p{Ll}+)(?=((?:\s+\p{L}+){0,3}))/gu)]
  .some((m) => ATTACH_WORD.test(m[1]) || /^(?:Закон|Кодекс|Постанов|Розпорядж|Наказ|Указ)/u.test(m[1]) || (/(?:ого|ої|их|ий|а|е|і|у|ому|ій)$/u.test(m[1]) && m[2].trim().split(/\s+/).some((w) => ATTACH_WORD.test(w) || MORE_DOCS.test(w))));
// «Типової форми …», «Єдиного реєстру …», «Державної програми …» — документи, яких немає в ATTACH_WORD.
const MORE_DOCS = /^(?:форм|реєстр|програм|план|стратегі|концепці|склад|зраз|кодекс|закон)\p{L}*$/iu;
/** «Внести зміну до плану вигаданих заходів …, затвердженого … № 376» — один документ, названий з малої літери, без елемента перед ним. */
function oneLowerDoc(c, num) {
  const said = c.slice(Math.max(0, c.search(/(?<!\p{L})Внести\s/u)));
  const target = said.match(/^Внести\s+(?:(?:такі\s+)?змін[уи]\s+)?(?:до|[ув])\s+(.+?),?\s+(?:затвердж|схвал)ено(?:го|ї)\s/su)?.[1];
  return Boolean(target) && said.includes(`№ ${num}`) && !/[,;]|(?<!\p{L})(?:та|і|й)(?!\p{L})/iu.test(target) && !ELEMENT_NAMED.test(target);
}
// Кому доручають внести зміни: «На виконання … Міністерству … внести зміну до …».
const AUTHORITY = { test: (s) => /(?:міністерств|служб|агентств|адміністраці|комісі|інспекці|комітет|фонд|орган|(?<!\p{L})рад(?:і|ам)(?!\p{L})|керівник|виконавц)\p{L}*/iu.test(s) || /(?<!\p{L})(?:Мін(?!істр)|Держ|Нац)\p{Ll}{2,}/u.test(s) };
// «Порядку … та Програми …», «Порядку … та пункту 3 Положення …» — друге місце в тому самому реченні.
const SECOND_PLACE = /(?:\s(?:та|і|й)|,)\s+(?:(?:[ув]|до)\s+)?(?:(?:Програм|План|Стратегі|Концепці)\p{L}*\s|(?:(?:під)?(?:пункт|розділ)|абзац|частин|статт|додат)\p{L}*\s[^,]{0,60}?\p{Lu}\p{Ll})/u;
// Назви у множині: «Правил …, затверджених» — один документ; «Порядку …, затверджених» — отже, названо ще один.
const PLURAL_DOC = /^(?:правил|вимог|умов|критері|норм|особлив|засад|розмір|тариф|ставк|змін|рекомендац|показник|форм|зраз|план[иі]|перелік(?:ів|и)|поряд(?:ків|ки)|положень|інструкцій|технічн)/iu;
// «частину першу 3 статті 5» — частина 3 чи номер сторінки, з тексту не видно.
const STRAY_NUM = /(\p{L}+)[»”"]?\s+\d{1,3}\s+(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав)\p{L}*/giu;

/** Рядок s тієї самої довжини, де замість текстів у лапках (⟦k⟧) і дужок з усім, що в них, — пробіли. */
function withoutParens(s) {
  const chars = s.replace(/⟦\d+⟧/gu, (m) => ' '.repeat(m.length)).split('');
  const open = [];
  let done = 0; // до цієї позиції дужки вже стерто
  for (let k = 0; k < s.length; k++) {
    if (chars[k] === '(') open.push(k);
    if (chars[k] !== ')' || !open.length) continue;
    const from = open.pop();
    if (open.length) continue; // внутрішня пара: зітреться разом із зовнішньою
    for (let j = Math.max(from, done); j <= k; j++) chars[j] = ' ';
    done = k + 1;
  }
  return chars.join('');
}

const SOURCES = /\(\s*(?:Офіційн|Відомост|Урядов|Голос|Збірник|ЗП|СЗ|далі|із|зі?|[ув]\s+редакц)(?!\p{Ll}*\s*\))/gu;
// Між назвою акта й елементом — лише реквізити: «, зареєстрованого в Міністерстві юстиції …», «із змінами, внесеними …».
const REQUISITES_BETWEEN = /^[\s,.№\d/–-]*(?:$|(?:затверджен|зареєстрован|погоджен|схвален|утворен|прийнят)(?!н)\p{L}*\s|(?:із|зі|з)\s+(?:\p{L}+\s+)?змінами|[ув]\s+редакції\s)/iu;
// Елемент, лише згаданий в описі акта: «…, зазначеного в пункті 1 цієї постанови, …», «…, передбаченого пунктом 1, …», «…, внесеними до статей 5 і 6, …»,
// «…, згідно з додатком 1, …». Після назви акта «до статті 5» і «у статтю 5» — теж опис: місце зміни пишуть «у статті 5» або «частину першу статті 5».
const DESCRIBED = /(?<!\p{L})(?:\p{L}{3,}(?:[ае]н|нят)(?:ий|ого|ому|им|а|ої|ій|ою|е|і|их|ими)|дода[єю]ться|відповідно|згідно|на\s+підставі|на\s+виконання|з\s+урахуванням)\s+(?:(?:у|в|до|із|зі|з|на\s+підставі|на\s+виконання)\s+)?(?:(?:під)?(?:пункт|розділ)|абзац|статт|стате|частин|глав|параграф|приміт|речен|назв|додат)\p{L}*|(?<!\p{L})до\s+(?:(?:під)?(?:пункт|розділ)|абзац|статт|стате|частин|глав|параграф|приміт|речен|назв|додат)\p{L}*|(?<!\p{L})[ув]\s+(?:(?:під)?(?:пункт|розділ)и?|абзаци?|частину|статтю|главу|додаток|назву)(?!\p{L})/giu;
// Опис триває до коми чи до елемента, який змінюють: «пункт 3», «частину першу», «у розділі II»; після коми — лише «…, 2 …», «…, до статті 6».
const DESCRIBED_END = /[,:]|(?<!\p{L})(?:(?:(?:під)?(?:пункт|розділ)и?|абзаци?|частину|статтю|главу|назву|примітку|речення|(?:частини|статті|глави)\s+\p{L}+у)(?!\p{L})|[ув]\s+(?:(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав)(?:і|ах|ях)|додатк(?:у|ах)|назві)(?!\p{L}))/giu;
const DESCRIBED_ON = /^,\s*(?:(?:та|і|й)\s+)?(?:\d|(?:до|із|зі|з)\s+(?:(?:під)?(?:пункт|розділ)|абзац|статт|стате|частин|глав|додат))/iu;
/** Рядок s тієї самої довжини, де замість описів акта з елементами (DESCRIBED) і звороту «в частині ведення реєстру» — пробіли. */
function withoutDescribed(s) {
  let out = '';
  let from = 0;
  for (const m of s.matchAll(DESCRIBED)) {
    if (m.index < from) continue;
    let to = s.length;
    DESCRIBED_END.lastIndex = m.index + m[0].length;
    for (let e; (e = DESCRIBED_END.exec(s)); ) {
      if (e[0] === ',' && DESCRIBED_ON.test(s.slice(e.index, e.index + 60))) continue;
      to = e.index;
      break;
    }
    // Перше слово лишається: «…, передбаченого …» — уже не самі реквізити (REQUISITES_BETWEEN).
    const word = m.index + m[0].search(/\s/u);
    out += s.slice(from, word) + ' '.repeat(to - word);
    from = to;
  }
  out += s.slice(from);
  return out.replace(/(?<!\p{L})[ув]\s+частині(?!\p{L})/giu, (m, at) => {
    const next = out.slice(at + m.length).match(/^\s*([\p{L}'’ʼ]+|\S)/u)?.[1] ?? '';
    return /^[\d⟦]/u.test(next) || ordinalValue(next) || /^(?:двадцят|тридцят|сорок|п.ятдесят)/iu.test(next) ? m : ' '.repeat(m.length);
  });
}
// Місце зміни в заголовку: «…, у розділі II:».
const PLACE_NAMED = /(?<!\p{L})[ув]\s+(?:(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав)(?:і|ах|ях)|додатк(?:у|ах)|назві)(?!\p{L}).*$/isu;
// «Внести зміну до пункту 2 постанови … (…), доповнивши абзац четвертий після слів …» — елемент той, а дії в такому записі сервер не читає.
const GERUND_BETWEEN = /^[\s,]*(?:(?:зміну|зміни),?\s+)?(?:доповнивши|виклавши|замінивши|виключивши)\s+$/iu;

/**
 * Елемент, названий після назви акта (#238): «У Законі України «…» (Відомості …, № 7, ст. 40) частину першу статті 5 доповнити …». h — розбір
 * заголовка (parseHeader), де h.rest — усе після назви акта: джерела опублікування в дужках і назви в лапках пропускаємо.
 * @returns {null|{text: string, shown: string, own: boolean, place: string|null, list: Array|null, page: string|null}} null — елемента там немає; own — схоже,
 *   що змінюють саме його, а не згадано в описі акта («…, передбаченого пунктом 3»); place — далі в заголовку є «у розділі II», «у статті 5»; list — що
 *   прочитано, null — не прочитано; page — число перед ним (номер сторінки з PDF)
 */
function elementAfterAct(h, quotes) {
  const { rest } = h;
  if (!rest) return null;
  let plain = withoutParens(rest);
  // Лапку назви акта не закрито («… № 10 «Про вигадані … додатка «Пасіка» (Офіційний …)»): назва — до дужки з джерелами, слова в ній — не елемент.
  const title = plain.search(/[«“„"]/u);
  const sources = title < 0 ? null : [...rest.matchAll(SOURCES)].find((m) => m.index > title);
  if (sources) plain = ' '.repeat(sources.index) + plain.slice(sources.index);
  plain = withoutDescribed(plain);
  const at = plain.search(ELEMENT_NAMED);
  if (at < 0) return null;
  const text = letterNums(rest.slice(at), quotes).replace(/,?\s+(?:внести\s+)?(?:такі\s+)?зміни$/iu, '').replace(/[\s,]+$/u, '');
  const p = parseSpecialTargets(text) || parseTargets(text);
  const words = text.split(/\s+/);
  // «пункт 5 …», «у пункті 5 …», а не «… згідно з пунктом 3», «… частини першої»; і в тому самому реченні, що й назва акта.
  const named = PREP.test(words[0]) || accusativeEl(words[0], words[1]) || /^(?:назву|назва|частина|стаття|глава|пункт)$/iu.test(words[0]);
  const gerund = GERUND_BETWEEN.test(plain.slice(0, at));
  const between = plain.slice(0, at);
  // «…, внесеними Законом … № 100-IX у статті 5, частину першу …» — без коми перед «у» не видно, опис це чи місце зміни.
  const amended = PREP.test(words[0]) && /внесен\p{L}*\s[^,]*$/iu.test(between);
  const apart = (title >= 0 && !sources) || amended || h.others || Boolean(h.lost) || secondDoc(` ${between}`) || !(gerund || REQUISITES_BETWEEN.test(between)) || /[.;:][»”"]*\s+\p{Lu}/u.test(plain.slice(0, at + 4));
  const stray = [...text.matchAll(STRAY_NUM)].some((m) => !elemKind(m[1]) && !CONNECT.test(m[1]) && !/^(?:або|чи)$/iu.test(m[1]));
  const show = (x) => (h.lost && h.lost.length <= 60 ? `${h.lost} … ` : '') + x.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`);
  const place = title >= 0 && !sources ? null : plain.match(PLACE_NAMED);
  // «У статті 4 Закону … (…) частину першу статті 5 …», «У пункті 2 Порядку … розділ II …» — названий перед назвою елемент загубився б: де зміна, не видно.
  const clash = p.ok && h.scope?.some((x) => p.list.some((steps) => !compose(h.scope, steps).some((y) => y.type === x.type && y.num === x.num)));
  return {
    text,
    shown: show(text),
    own: named && !apart && !gerund,
    place: place ? show(rest.slice(place.index).trim()) : null,
    list: p.ok && named && !apart && !stray && !clash ? p.list : null,
    page: rest.slice(0, at).match(/(?:^|[),⟧])\s*(\d{1,3})\s+$/u)?.[1] ?? null,
  };
}

const actView = (m) => (m ? { kind: m.kind, issuer: m.issuer, date: m.date, num: m.num, title: m.title, minjust: m.minjust || null, codeCandidates: m.codeCandidates, raw: m.raw, ...(m.gazette && { gazette: m.gazette }) } : null);

// ─── Головна функція ───────────────────────────────────────────────────────

/**
 * @param {string} input — текст проєкту змін (з .docx, PDF чи набраний)
 * @param {{codes?: Array<{nreg, title, status}>}} opts — кодекси й Конституція з переліку документів (як у findReferences)
 * @returns {{instructions: Array, docAct: object|null}}
 *   instruction: {n, line, raw, status: 'parsed'|'unrecognized'|'unsupported', reason?, op, act, attachment, target, targetRef,
 *     words?, content?, insert?, renumber?}
 */
const GERUND = /(?<!\p{L})(доповнивши|виклавши|замінивши|виключивши)(?!\p{L})/giu;
const GERUND_INF = { доповнивши: 'доповнити', виклавши: 'викласти', замінивши: 'замінити', виключивши: 'виключити' };
const ACC = { ...NOM, article: 'статтю', para: 'частину', chapter: 'главу', note: 'примітку' };
// Перед чим у записі «пункт 3 … словами …» стоїть дієслово: нове — в орудному відмінку, «в такій редакції».
const NEW_WORDS = /(?<!\p{L})(?:слов(?:ом|ами)|цифр(?:ою|ами)|числ(?:ом|ами)|знак(?:ом|ами)|(?:такою|такими|новою|новими?|одн(?:им|ією)|двома|трьома)\s+\p{L}|(?:(?:під)?(?:пункт|розділ)|абзац)(?:ом|ами)|(?:статт|частин|глав|приміт)\p{L}*(?:ою|ею|ями|ами)|речення(?:м|ми)|позиці(?:єю|ями))/iu;
const VERB_PLACE = { доповнивши: NEW_WORDS, замінивши: NEW_WORDS, виклавши: /(?<!\p{L})[ув]\s+(?:(?:такій|новій)\s+)?редакції(?!\p{L})/iu, виключивши: /[.;](?=\s|$)|$/u };
// Переказ у пояснювальній записці: «Проєктом постанови пропонується внести зміну …, виклавши …» — не зміна.
const RETOLD = /(?:пропону|передбача|про[єе]кт)\p{L}*(?!\p{L})[^.;]*$/iu;

/** Рядок s тієї самої довжини, де замість текстів у лапках (і всього після незакритої лапки) та дужок — пробіли. */
function withoutQuoted(s) {
  const quoted = quoteMatcher(s, 100000);
  let out = '';
  for (let k = 0; k < s.length; ) {
    const q = OPEN_RE.test(s[k]) && opensAt(s, k) ? quoted(k) : undefined;
    if (q === null) return withoutParens(out.padEnd(s.length));
    const to = q ? q.end : k + 1;
    out += q ? ' '.repeat(to - k) : s[k];
    k = to;
  }
  return withoutParens(out);
}

/** «пункту 2 розділу II Порядку …» → [«пункту 2 розділу II», «Порядку …»]; без елемента на початку — [«», усе]. */
function splitElements(target) {
  const words = target.split(/\s+/);
  let k = 0;
  while (k < words.length && (elemKind(words[k]) || numOf(words[k]) || CONNECT.test(words[k]) || DASH.test(words[k]) || /^\p{L}+,$/u.test(words[k]) && numOf(words[k]))) k++;
  return elemKind(words[0]) ? [words.slice(0, k).join(' '), words.slice(k).join(' ')] : ['', target];
}

/**
 * Зміна одним реченням: «Внести зміну до пункту 2 Порядку …, затвердженого постановою …, виклавши абзац другий в такій редакції: …» — те саме,
 * що «Внести до пункту 2 Порядку … такі зміни:» + «абзац другий викласти в такій редакції: …» (#272). Дію, якої не читаємо, теж записуємо
 * окремим рядком: зміна має бути у звіті, хоч би й «не розпізнано».
 * @returns {Array<{t: string, at: number}>|null} рядки, які читає звичайний розбір (at — місце в line), або null — такої зміни в рядку немає
 */
function gerundLines(line) {
  const plain = withoutQuoted(line);
  const verbs = [...plain.matchAll(GERUND)];
  if (!verbs.length) return null;
  const starts = [...plain.matchAll(/(?<!\p{L})[Вв]нести\s/gu)].map((m) => m.index);
  const start = starts.filter((x) => x < verbs[0].index).at(-1);
  if (start == null) return null;
  const pre = line.slice(0, start);
  // «Пасічник має право внести зміни до журналу, доповнивши …» — не зміна акта; «Міністерству … внести зміну до Порядку …, доповнивши …» —
  // доручення: зміну лишаємо у звіті непрочитаною (order).
  if (line[start] === 'в' && (RETOLD.test(pre) || NOT_COMMAND.test(pre))) return null;
  // «пункт 3 виключити та внести зміну до пункту 4, виклавши …» — дві дії: рядок лишаємо цілим.
  if (/(?<!\p{L})(?:доповни|викла(?:сти|вши)|виключ|заміни)\p{L}*/iu.test(withoutQuoted(pre).split(/[;:]|\.\s/u).at(-1))) return null;
  // «1. З метою удосконалення обліку внести зміну …» — вступ до самої зміни.
  const intro = pre.match(/^(\s*(?:\d+[.)]\s*)?)(?:з\s+метою|відповідно|на\s+виконання|[ув]\s+зв.язку|згідно|керуючись)(?!\p{L})[^:;]*$/iu);
  const order = line[start] === 'в' && (intro ? AUTHORITY.test(withoutQuoted(pre)) : !/(?:^\s*[–—-]?|[:;.]|постановля\p{L}*|[\dа-щьюяєіїґ]\))\s*$/iu.test(pre));
  const said = line.slice(start, verbs[0].index);
  const m = said.match(/^[Вв]нести\s+(?:такі\s+)?змін[уи]\s+(до|[ув])\s+(.+?)[\s,]*$/su) || said.match(/^[Вв]нести\s+(до|[ув])\s+(.+?),?\s+(?:такі\s+)?змін[уи][\s,]*$/su);
  if (!m) return null;
  const [, prep, target] = m;
  const [elements, doc] = splitElements(target.replace(/\s+/gu, ' '));
  const p = elements ? parseTargets(elements) : null;
  const many = Boolean(p?.ok) && p.list.length > 1;
  // Далі в рядку — ще одне «Внести …»: його читаємо окремо.
  const next = starts.find((x) => x > verbs[0].index);
  const cut = next == null ? line.length : next - (plain.slice(0, next).match(/(?:\s\d+\.)?\s+$/u)?.[0].trimStart().length ?? 0);
  const mine = verbs.filter((v) => v.index < cut);
  const changes = mine.map((v, i) => {
    const from = v.index + v[0].length;
    const to = mine[i + 1]?.index ?? cut;
    const whose = plain.slice(from, to).match(/^\s+(?:його|її|їх)(?!\p{L})/iu);
    const at = from + (whose?.[0].length ?? 0);
    const last = i === mine.length - 1;
    const text = last ? line.slice(at, to) : line.slice(at, to).replace(/[\s,;]*(?:(?<!\p{L})(?:та|і|й|а\s+також))?\s*$/iu, '');
    const verb = v[0].toLowerCase();
    const place = plain.slice(at, at + text.length).search(VERB_PLACE[verb]);
    // «до пункту 2 …, виклавши в такій редакції» — викладають названий у заголовку елемент, хоч «його» й не сказано.
    const bare = verb === 'виклавши' && place >= 0 && !text.slice(0, place).trim();
    const inf = GERUND_INF[verb];
    const what = place < 0 ? `${inf} ${text.trim()}` : `${text.slice(0, place).trim()} ${inf} ${text.slice(place).trim()}`;
    // «його» — названий елемент (або весь документ); кілька елементів заголовком не назвати — вони лишаються в самій зміні.
    const own = many ? elements : (whose || bare) && elements ? ACC[elemKind(elements.split(' ')[0])] : '';
    // «до пунктів 2 і 3 …, замінивши в абзаці другому …» — у якому з пунктів, не читаємо: таку зміну розбір поверне як нерозпізнану.
    const blur = own && many && ELEMENT_NAMED.test(plain.slice(at, place < 0 ? to : at + place)) ? ':' : '';
    return { t: `${own}${blur} ${what}`.replace(/\s+([.;,])/gu, '$1').trim(), at: v.index };
  });
  const head = many ? `Внести до ${doc}` : `Внести ${prep} ${target}`;
  const rest = line.slice(cut);
  // Назва проєкту («Про внесення зміни до пункту 4 Порядку»), яку PDF зшив із самим реченням, — не частина заголовка.
  const title = /^(?:[\p{Lu}\s'’-]*\s)?Про\s+\p{Ll}[^.:;]*$/u.test(pre) && line[start] === 'В';
  return [{ t: `${intro ? intro[1] : title ? '' : pre}${head} такі зміни:`, at: 0, joined: true, order }, ...changes, ...(rest.trim() ? (gerundLines(rest) || [{ t: rest, at: 0 }]).map((x) => ({ ...x, at: cut + x.at })) : [])];
}

// «Доповнити постанову … № 376 (…) пунктом 4 …», «Доповнити пункт 3 Порядку …, затвердженого постановою …, підпунктом 3 …»,
// «Викласти пункт 2 постанови … № … в такій редакції:» — дієслово перед актом (#272).
const VERB_BEFORE_ACT = /(?:^|[.:])\s*(?:(?:\d+|[IVXІХ]+)\s*\.\s*)?(?=(Доповнити|Викласти)\s)/gu;
const ADDED_WHAT = {
  Доповнити: /[\s,]+(?=після(?!\p{L})|(?:нов(?:им|ими|ою)\s+)?(?:(?:під)?пунктом|(?:під)?пунктами|статтею|статтями|абзацом|абзацами|частиною|частинами|(?:під)?розділом|реченням|реченнями|словом|словами|цифрами|приміткою)(?!\p{L}))/iu,
  Викласти: /[\s,]+(?=(?:[ув]\s+)?(?:(?:такій|новій|наступній)\s+)?редакції(?!\p{L}))/iu,
};
/**
 * Те саме звичайним записом: «Внести до постанови … такі зміни:» і «доповнити пунктом 4 …». Лише коли між дієсловом і новим змістом названо
 * один акт із реквізитами чи назвою; інакше null — рядок читає звичайний розбір.
 */
function verbBeforeAct(line, codes) {
  const plain = withoutQuoted(line);
  for (const m of plain.matchAll(VERB_BEFORE_ACT)) {
    const start = m.index + m[0].length;
    const from = start + m[1].length + 1;
    const bare = withoutParens(plain.slice(from));
    const said = bare.match(ADDED_WHAT[m[1]]);
    if (!said) continue;
    const to = said.index + said[0].length;
    const target = line.slice(from, from + to).replace(/[\s,]+$/u, '');
    const refs = findReferences(target, { codes }).mentions.filter((x) => !x.anaphor && (x.num || x.date || x.title));
    if (refs.length !== 1) continue;
    const own = m[1] === 'Викласти' ? ACC[elemKind(target.split(/\s/u)[0])] : '';
    return [{ t: `${line.slice(0, start)}Внести до ${target} такі зміни:`, at: 0, joined: true }, { t: `${own ? `${own} ` : ''}${m[1].toLowerCase()} ${line.slice(from + to)}`, at: from + to }];
  }
  return null;
}

// «… виклавши її в редакції, що додається», «додаток 1 викласти в новій редакції (додається)», «… в редакції згідно з додатком»:
// нова редакція — окремим документом.
const ANNEXED_EDITION = /(?:в|у)\s+(?:(?:такій|новій)\s+)?редакції,?\s*(?:\(?\s*що\s+додається|\(\s*додається|згідно\s+з\s+додатком|наведеній\s+(?:в|у)\s+додатку)/iu;
// «Внести до Порядку … зміни, що додаються», «Затвердити зміни, що вносяться до …, що додаються» — зміни окремим документом.
const ANNEXED_CHANGES = /(?:зміни|зміну)\s*,?\s+(?:що\s+вно(?:ся|си)ться\s+(?:до|у|в)\s.+?\s*,?\s+)?що\s+дода(?:ю|є)ться/iu;
const ANNEXED_EDITION_REASON = 'нову редакцію викладено окремим документом, що додається: сервер не порівнює її з чинним текстом автоматично — звірте вручну (get_act_text з element і текст документа, що додається)';
const ANNEXED_CHANGES_REASON = 'зміни викладено окремим документом, що додається («Зміни, що вносяться до …»), а його тексту тут немає — передайте в check_amendments і текст цього документа';
const ANNEXED_CHANGES_UNREAD = 'зміни викладено окремим документом, що додається («Зміни, що вносяться до …»); документ у тексті є, але жодної інструкції змін у ньому сервер не розпізнав — перевірте вручну';
const ANNEXED_CHANGES_NO_HEAD = 'зміни викладено окремим документом, що додається («Зміни, що вносяться до …»); заголовка такого документа в тексті не знайдено — якщо його передано, його інструкції перевірено окремо, якщо ні — передайте в check_amendments і його текст';
// Заголовок документа змін: «ЗМІНИ, що вносяться до …», «ЗМІНА, що вноситься …», «ЗМІНИ» окремим рядком, «Зміни, що вносяться …»,
// «Зміни до Порядку …» (#131).
const CHANGES_DOC_HEAD = /^\s*(?:ЗМІН[ИА](?![\p{L}])|Змін[иа]\s*,?\s+що\s+внос|Змін[иа]\s+до\s+(?:[Пп]оряд|[Пп]оложенн|[Пп]равил|[Іі]нструкці|[Пп]ерелік|[Сс]татут|[Рр]егламент|[Мм]етодик|[Вв]имог|[Пп]лан|[Пп]рограм|постанов|розпорядженн|наказ|указ|[Зз]акон))/u;

// ─── Заголовок документа змін (#131) ───────────────────────────────────────
// Рядки заголовка, розбиті в PDF чи Word («ЗМІНИ,» / «що вносяться до …», «Зміни» / «до Порядку …»), зшиває ще підготовка тексту
// (prepareText): рядок без розділового знака в кінці продовжується наступним. Тут лише позначаємо рядки, що є заголовком документа
// змін (head): лише вони скидають блок попереднього тексту (пояснювальної записки) і беруть акт із постанови; «Зміни, що вносяться
// …» посеред речення — ні.
const HEAD_LINE = /^\s*(?:ЗМІН[ИА]|Змін[иа])\s*,?\s+(?:що\s+вно(?:ся|си)ться\s+(?:до|[ув])|до)\s/u;
// Заголовок документа змін у рядку (і після «ЗАТВЕРДЖЕНО …», яке PDF зшиває з ним).
const CHANGES_HEAD_IN = /(?:ЗМІН[ИА]|Змін[иа])\s*,?\s+що\s+вно(?:ся|си)ться\s+(?:до|[ув])\s/u;
// Без «що вносяться» («Зміни до Порядку …») — лише в рядках, які markChangesHeads позначив заголовком.
const CHANGES_HEAD_SHORT = /(?:ЗМІН[ИА]|Змін[иа])\s*,?\s+(?:що\s+вно(?:ся|си)ться\s+(?:до|[ув])|до)\s/u;
// Кінець заголовка в тому самому рядку: PDF зшиває його з «Внести …», «1. …» чи заголовком блоку «У постанові …:».
const CHANGES_HEAD_END = /\s(?=Внести\s|\d+\.\s|[УВ]\s+\p{L}|(?:Пункт|Підпункт|Абзац|Розділ|Підрозділ|Стаття|Статтю|Частин|Додаток|Назв)\p{L}*\s|(?:Після|Доповнити|Викласти|Виключити|Замінити)\s)/u;
// «Зміни до …» без «що вносяться»: далі назва документа чи акта («до Порядку …», «до постанови …»), а не «до персонального складу …».
const HEAD_DOC_WORD = /^до\s+(?:(?:поряд|положенн|правил|інструкці|перелік|статут|регламент|методик|вимог|план|програм|постанов|розпорядженн|наказ|указ|закон)\p{L}*)(?:\s|$)/iu;

/**
 * Рядки — заголовки документа змін: head; якщо PDF зшив із заголовком ще щось («… № 300 1. У пункті 1: …») — ще й headEnd.
 * Заголовок не закінчується крапкою: «Зміни до Порядку … передбачають уточнення строків.» — речення пояснювальної записки.
 */
function markChangesHeads(lines) {
  for (const l of lines) {
    const t = l.t.trim();
    if (!HEAD_LINE.test(t)) continue;
    const rest = t.replace(/^(?:ЗМІН[ИА]|Змін[иа])\s*,?\s+/u, '');
    if (!/^що\s+вно/u.test(rest) && !HEAD_DOC_WORD.test(rest)) continue;
    const end = t.search(CHANGES_HEAD_END);
    if (/[.;]\s*$/u.test(end > 0 ? t.slice(0, end) : t)) continue;
    l.head = true;
    if (end > 0) l.headEnd = true;
  }
}

const shortName = (s) => {
  const t = String(s || '').replace(/\s+/gu, ' ').trim();
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
};

// Кінець назви документа: далі — реквізити («…, затвердженого постановою …», «…, утвореної …»). «затвердження», «утворення» —
// іменники в самій назві («Порядку погодження та затвердження …», «… підготовки та затвердження наказів …», «… схвалення
// законопроєктів»), а не реквізити, навіть якщо далі слово акта (#171).
// Реквізити — лише дієприкметник, після якого названо акт («затвердженого постановою …», «утвореної наказом …», «затвердженого цією
// постановою», «затвердженого Кабінетом Міністрів …»): «затверджених» усередині назви («Порядку коригування затверджених тарифів …»)
// чи «утвореної при Міністерстві …» — частина назви.
const REQUISITES = /^,?\s+(?:затверджен|утворен|схвален|створен)(?![нь])\p{L}*\s+(?:(?:цією|цим|даною|даним|зазначен\p{L}*|вказан\p{L}*|наведен\p{L}*|тією|тим|спільн\p{L}*)\s+)?(?:постанов|розпорядженн|наказ|указ|рішенн|закон|Кабінет|Президент|Верховн)/iu;
const DOC_NAME_END = new RegExp(`${REQUISITES.source.replace(/^\^/u, '')}[\\s\\S]*$`, 'iu');
// Номер виноски після назви в заголовку документа змін («… вигаданого реєстру 1») — не частина назви, якщо назва з постанови не
// закінчується числом («… категорії 1» / «… категорії 2» — різні документи).
const FOOTNOTE_END = /(?<!№\s*)\s+\d{1,2}\s*$/u; // «стандарту № 2» — номер документа, а не виноска

/**
 * Назва документа в заголовку документа змін (a) і в постанові (b) — той самий документ? Схожими вважаються: перше слово за основою,
 * далі — ті самі літери на довжину коротшої назви (PDF розриває слова: «зд ійснення») або ті самі основи перших шести слів; пропуск до
 * двох перших слів з одного боку («додаткового переліку» / «переліку»). Із схожих точним збігом ('exact') є лише: ті самі літери
 * повністю; та сама кількість слів, що відрізняються лише формою («посвідчень» / «посвідчення»); у заголовку лише слово виду («до Порядку»);
 * пропущене в заголовку слово, яке в реченні постанови bRaw стоїть перед назвою (розбір постанови відкидає прикметник з малої
 * літери: «додаткового переліку» → «переліку»). Решта — 'near': довша чи коротша назва («… реєстру» / «… реєстру боржників»), збіг
 * лише перших шести слів, «Типового положення» / «Положення», у постанові лише слово виду. Реквізити після назви не порівнюються.
 * @returns {'exact'|'near'|null}
 */
export function sameDocName(a, b, bRaw = '') {
  const words = (s) => String(s || '').toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean);
  const st = (w) => w.slice(0, 5);
  let x = words(a);
  let y = words(b);
  if (!x.length || !y.length) return null;
  // «додаткового переліку …» у заголовку змін і «переліку …» з постанови: розбір постанови відкидає прикметник перед назвою
  // документа («операційного плану» → «плану»). Пропускаємо до двох таких слів з одного боку.
  let skipX = 0;
  let skipY = 0;
  if (st(x[0]) !== st(y[0])) {
    const i = x.slice(1, 3).findIndex((w) => st(w) === st(y[0]));
    const j = y.slice(1, 3).findIndex((w) => st(w) === st(x[0]));
    if (i >= 0) skipX = i + 1;
    else if (j >= 0) skipY = j + 1;
    else return null;
  }
  const skipped = x.slice(0, skipX);
  x = x.slice(skipX);
  y = y.slice(skipY);
  const letters = (w) => w.slice(1).join('');
  const n = Math.min(letters(x).length, letters(y).length, 60);
  if (letters(x).slice(0, n) !== letters(y).slice(0, n)) {
    const k = Math.min(x.length, y.length, 6);
    for (let i = 1; i < k; i++) if (x[i].slice(0, 5) !== y[i].slice(0, 5)) return null;
  }
  // Схожі. Точний збіг — за назвами без реквізитів.
  if (skipY) return 'near';
  // Без реквізитів і номера виноски в кінці.
  const bare = (s) => String(s || '').replace(DOC_NAME_END, '');
  const x2 = words(FOOTNOTE_END.test(bare(b)) ? bare(a) : bare(a).replace(FOOTNOTE_END, '')).slice(skipX);
  const y2 = words(bare(b));
  if (!x2.length || !y2.length || st(x2[0]) !== st(y2[0])) return 'near';
  if (skipX) {
    // Пропущене слово стоїть у реченні постанови саме перед назвою документа.
    const raw = words(String(bRaw || '').replace(DOC_NAME_END, ''));
    let seen = false;
    for (let p = 0; !seen && p + skipX + y2.length <= raw.length; p++) {
      seen = skipped.every((w, k) => st(raw[p + k]) === st(w)) && y2.every((w, k) => raw[p + skipX + k] === w);
    }
    if (!seen) return 'near';
  }
  if (letters(x2) === letters(y2)) return 'exact';
  // Та сама основа — інша лише форма слова: спільний початок, від якого обидва слова відрізняються не більше ніж трьома останніми
  // літерами («посвідчення» / «посвідчень», «вигаданого» / «вигаданих»), а не лише перші п'ять («реєстру» / «реєстрації» — різні слова).
  const sameStem = (p, q) => {
    let k = 0;
    while (k < p.length && p[k] === q[k]) k++;
    return st(p) === st(q) && k >= Math.max(p.length, q.length) - 3;
  };
  if (x2.length === y2.length && x2.every((w, k) => sameStem(w, y2[k]))) return 'exact';
  if (x2.length === 1 && !skipX) return 'exact';
  return 'near';
}

// Слова перед назвою документа в заголовку змін — область з кількох елементів (headNameCut).
const SCOPE_WORD = /^(?:(?:під)?пункт|абзац|(?:під)?розділ|глав|стат(?:т|ей)|частин)/u;
const scopeWords = (w) => w.length > 0
  && (SCOPE_WORD.test(w[0]) || (/^(?:деяких|окремих)$/u.test(w[0]) && SCOPE_WORD.test(w[1] || '')))
  && (SCOPE_WORD.test(w.at(-1)) || /^(?:\d+|[ivxlc]+)$/u.test(w.at(-1)));

/**
 * Заголовок документа змін з реквізитами (#172): чи прочитав parseHeader назву документа (h.attachment.name) не всю. Без справжніх
 * реквізитів (approvalAt) він бере за них перше «затверджен…» і в самій назві («… коригування затверджених тарифів, затвердженого Вигаданою радою
 * …» → «Порядку коригування»), а прикметника з малої перед словом документа не бере («додаткового переліку …» → «переліку …»).
 * Повна назва — текст заголовка без реквізитів (DOC_NAME_END; і без «, затвердженого …» з комою — так починаються реквізити, навіть якщо
 * акт після них названо інакше: «…, затвердженого Національним банком …»); перед прочитаною назвою може стояти лише область, яку
 * розібрано (h.scope: «пункту 6»). Порівнюємо слова (малі літери й цифри), а не рядки: лапки, пробіли й коми не важать.
 * Кілька елементів («до пунктів 3 і 5 Порядку …», «до деяких пунктів Порядку …») розбір у h.scope не бере, але це теж область, а не
 * обрізана назва: починається словом елемента (чи «деяких»/«окремих» і словом елемента) і закінчується номером чи словом елемента
 * («пунктів 3 і 5 додаткового переліку …» — прикметник з малої, назву прочитано не всю).
 */
function headNameCut(name, h) {
  const words = (s) => String(s || '').toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean);
  const full = words(String(name || '').replace(DOC_NAME_END, '').replace(BY_ITEM_END, '').replace(/\s*,\s*(?:затверджен|утворен|схвален|створен)(?![нь])\p{L}*\s[\s\S]*$/iu, ''));
  const got = words(h.attachment.name);
  if (!got.length) return false;
  for (let p = 0; p + got.length <= full.length; p++) {
    if (got.every((w, k) => full[p + k] === w)) return p + got.length < full.length || (p > 0 && !h.scope?.length && !scopeWords(full.slice(0, p)));
  }
  return false;
}

// «ЗМІНИ, що вносяться до постанови …» без реквізитів — той самий вид, що й акт, названий у постанові. Лише однина: «до постанов» —
// кілька актів.
const HEAD_KIND = { постанови: 'resolution', розпорядження: 'kmu_order', наказу: 'order', указу: 'decree', закону: 'law' };
const HEAD_ELEMENTS = /^((?:(?:абзацу|пункту|підпункту|розділу|підрозділу|глави|статті|частини)\s+(?:(?:[IVXІХ]+\s+)?[«“„"][^«»“”„"]+[»”"]|\S+)\s+)+)/iu;
const HEAD_ANNEX = /^(?:додатка|додатку|додаток)\s*(?:№\s*)?(\d+(?:-\d+)?)?\s+до\s+/iu;
// «ЗМІНИ, що вносяться у додатки 1 і 2 до постанови …», «… у додаток 2 і додаток 3 до …»: у якому з додатків зміна, каже вона сама (#272).
const HEAD_ANNEXES = /^(?:додатк(?:и|ів|ах)(?:\s+[\d\s,іта№-]*\d)?|додат(?:ок|ка|ку)\s+\d[-\d]*(?:\s*,\s*|\s+(?:і|та|й)\s+)(?:до\s+)?додат(?:ок|ка|ку)\s+\d[-\d]*)\s+до\s+/iu;
const annexesNamed = (name) => String(name).trim().match(HEAD_ANNEXES)?.[0].replace(/\s+до\s+$/iu, '') || null;
const annexesScope = (name) => [{ type: 'unread', num: '', unread: annexesNamed(name), annexes: true }];
const HEAD_ACT_LEAD = /^(?:(?:деяких|окремих|таких)\s+)?(?:постанов|розпорядженн|наказ|указ|закон|кодекс)\p{L}*(?:\s|$)/iu;

/**
 * Акт і документ для заголовка документа змін без реквізитів («ЗМІНИ, що вносяться до [пункту 6] [додатка 2 до] Порядку …» чи «… до
 * постанови …») — серед тих, що постанова вносить «зміни, що додаються» (targets). Лише однозначний збіг: той самий документ (і
 * додаток), а для «до постанови» — єдиний акт цього виду без документа. Елемент із заголовка має збігатися з названим у постанові.
 * Назва в заголовку лише схожа на назву з постанови (sameDocName → 'near'): документ той самий, що й раніше, але з unsure — сервер не
 * певен, що це той документ (#168). truncated — назву в постанові розбір обрізав (справжніх реквізитів немає: «… коригування
 * затверджених тарифів, затвердженого Вигаданою радою …» → «Порядку коригування»), а заголовок збігається з повною. checkDoc — постанова
 * змінює акт цілий, а заголовок називає документ:
 * назву звіряє applyAll з офіційним текстом акта (#172).
 * @returns {{act, attachment, scope, unsure?: {head, doc, truncated}, checkDoc?: true}|{conflict: {head, doc}}|null}
 */
function headTarget(name, targets) {
  let rest = name.trim();
  let scope = [];
  const el = rest.match(HEAD_ELEMENTS);
  if (el) {
    const p = parseTargets(el[1].trim());
    scope = p.ok && p.list.length === 1 ? withNames(p.list[0], el[1]) : titledPlace(el[1]);
    if (!scope) return null;
    rest = rest.slice(el[0].length);
  } else if (annexesNamed(rest)) {
    const own = headTarget(rest.replace(HEAD_ANNEXES, ''), targets);
    return own?.act ? { ...own, scope: annexesScope(rest) } : own;
  }
  const an = rest.match(HEAD_ANNEX);
  const annex = an ? an[1] || '' : null;
  if (an) rest = rest.slice(an[0].length);
  const word = (rest.split(/\s+/)[0] || '').toLowerCase().replace(/[^\p{L}']/gu, '');
  const kind = annex == null ? HEAD_KIND[word] : null;
  // Назва — це акт («постанов …», «деяких постанов …»), а не документ чи частина акта: такі випадки — лише через HEAD_KIND.
  const actLead = (s) => HEAD_ACT_LEAD.test(String(s || '').trim());
  // Без затвердженого документа («до складу комісії …», «до Стратегії …, схваленої …») — назва та сама, що в реченні постанови.
  const docName = (t) => (annex == null ? saidTitle(t.attachment) : t.attachment.of);
  const level = (t) => (t.attachment
    ? ((annex == null ? t.attachment.annex == null : t.attachment.annex === annex) ? sameDocName(rest, docName(t), t.name) : null)
    : annex == null && !scope.length && Boolean(t.name) && !actLead(t.name) && !actLead(rest) ? sameDocName(rest, t.name, t.name) : null);
  const fits = kind ? targets.filter((t) => !t.attachment && t.act.kind === kind) : targets.filter((t) => level(t));
  const clean = (s) => String(s || '').replace(/\s+/gu, ' ').replace(/[\s,.;:]+$/u, '').trim();
  // Назву документа в реченні постанови розбір обрізав (справжніх реквізитів немає, і parseHeader бере за них перше «затверджен…» —
  // approvalAt): далі в реченні (t.name) — «затверджен…», але не реквізити (isRequisites).
  const truncated = (t) => {
    if (!t.attachment || !t.name) return false;
    const raw = String(t.name).replace(/\s+/gu, ' ');
    const nm = clean(docName(t));
    const at = nm ? raw.indexOf(nm) : -1;
    if (at < 0) return false;
    const after = raw.slice(at + nm.length);
    return /^,?\s+затверджен\p{L}*\s/iu.test(after) && !isRequisites(after);
  };
  const unsureOf = (t, cut) => ({ head: clean(rest), doc: clean(t.attachment ? docName(t) : String(t.name || '').replace(DOC_NAME_END, '')), truncated: cut });
  const key = (t, named = saidTitle) => JSON.stringify([t.act.kind, t.act.date, t.act.num, t.act.title, t.attachment ? named(t.attachment) : '']);
  let uniq = [...new Map(fits.map((t) => [key(t), t])).values()];
  // Постанова змінює і «перелік …», і «додатковий перелік …» того самого акта: заголовок — до того, назва якого збігається повністю (#175).
  if (uniq.length > 1 && new Set(uniq.map((t) => key(t, (a) => a.name))).size === 1) uniq = ((x) => (x.length === 1 ? x : uniq))(uniq.filter((t) => t.attachment && sameTitle(rest, docName(t))));
  // Постанова вносить «зміни, що додаються» лише до акта цілого («Внести до постанови … № …»: одна ціль, без документа й елемента), а
  // заголовок називає не акт, а щось у ньому («до складу комісії …», «до Положення про …», «до Типового положення …»): той самий акт.
  const word0 = (rest.split(/\s+/)[0] || '').replace(/[^\p{L}]/gu, '');
  const whole = (t) => !t.attachment && !t.scope?.length && actLead(t.name);
  if (!uniq.length && !kind && annex == null && !scope.length && targets.length === 1 && whole(targets[0]) && !actLead(rest)) uniq.push(targets[0]);
  if (uniq.length === 1) {
    const t = uniq[0];
    if (scope.length && t.scope?.length && toRef(scope) !== toRef(t.scope)) return null;
    // Назва лише схожа (#168): документ — той самий, що й без цієї перевірки, але «можна застосувати» не стверджуємо. Рівень — найкращий
    // серед однакових цілей (постанова могла назвати документ двічі). Постанова змінює акт цілий (whole) — назви не порівнювалися.
    // Назву в постанові прочитано не повністю — так і кажемо, навіть якщо заголовок збігся з прочитаним початком.
    const cut = !kind && fits.length ? truncated(t) : false;
    const unsure = !kind && fits.length && (cut || !fits.some((f) => key(f) === key(t) && level(f) === 'exact')) ? unsureOf(t, cut) : null;
    const extra = unsure ? { unsure } : {};
    // Збіг із ціллю без документа: заголовок називає документ чи частину акта («СКЛАД …», «СТРАТЕГІЯ …», «ПОЛОЖЕННЯ …»). Елементи
    // шукаємо в затвердженому документі з такою назвою, а не в тексті самої постанови, і лише за однозначним збігом назви (strict —
    // без запасних «єдиний документ», «за першим словом»): не знайдено — «не розпізнано». Постанова змінює акт цілий (fits порожній) —
    // назву ні з чим не звірено: checkDoc — applyAll звірить її з назвою документа в офіційному тексті акта (#172).
    if (!t.attachment && !kind) return { act: t.act, attachment: { name: rest.replace(/[\s,.;:]+$/u, ''), word: word0.toLowerCase(), strict: true }, scope: t.scope || [], ...extra, ...(fits.length ? {} : { checkDoc: true }) };
    return { act: t.act, attachment: t.attachment, scope: scope.length ? scope : t.scope || [], ...extra };
  }
  // Постанова назвала один документ, а заголовок змін — інший: часто це вада самого проєкту, кажемо людині обидві назви.
  const docs = targets.filter((t) => t.attachment);
  if (!kind && !uniq.length && docs.length === 1 && ATTACH_WORD.test(word)) return { conflict: { head: name.replace(/[\s,.;:]+$/u, ''), doc: docs[0].attachment.name } };
  return null;
}

/**
 * Нова редакція чи зміни окремим документом, що додається, — не мовчимо: інакше людина прочитала б «інструкцій не
 * знайдено» як «змін немає». Нерозпізнана інструкція в такому рядку стає «не перевіряється автоматично» з поясненням;
 * рядок без інструкції — новою інструкцією. «Зміни, що додаються» — лише якщо нижче в тексті немає розібраних змін
 * (документ зі змінами не передали).
 */
function annexedNotes(out, srcLines, { codes, docAct }) {
  const added = [];
  for (let k = 0; k < srcLines.length; k++) {
    const l = String(srcLines[k]).replace(/\s+/g, ' ').trim();
    const edition = ANNEXED_EDITION.test(l);
    const changes = !edition && ANNEXED_CHANGES.test(l);
    if (!edition && !changes) continue;
    const line = k + 1;
    let reason = ANNEXED_EDITION_REASON;
    if (changes) {
      // Документ змін у тексті і в ньому розібрано інструкції — їх перевірено звичайним порядком, окрема примітка не потрібна.
      // Інструкції нижче без заголовка документа можуть бути й іншими змінами («2. Пункт 3 … виключити»), тож мовчки не пропускаємо.
      const head = srcLines.findIndex((x, j) => j > k && CHANGES_DOC_HEAD.test(String(x)));
      if (head >= 0 && out.some((x) => x.line > head + 1)) continue;
      reason = head >= 0 ? ANNEXED_CHANGES_UNREAD : out.some((x) => x.line > line) ? ANNEXED_CHANGES_NO_HEAD : ANNEXED_CHANGES_REASON;
    }
    const refs = findReferences(l, { codes }).mentions.filter((m) => m.num || m.date || m.title);
    const act = refs.length === 1 ? refs[0] : changes ? docAct : null;
    const here = out.filter((x) => x.line === line);
    // Ту саму зміну вже записано за її першим рядком; новий номер («2) …») чи закінчене речення вище — це вже інша зміна.
    const above = String(srcLines.slice(0, k).findLast((x) => String(x).trim()) ?? '');
    if (edition && !here.length && !/^(?:\d+|[а-щьюяєіїґ])\s*[.)]/u.test(l) && !/[;.]\s*$/u.test(above) && out.some((x) => x.annexed && x.line < line && line - x.line <= 3)) continue;
    if (here.length) {
      for (const x of here.filter((y) => y.status === 'unrecognized')) Object.assign(x, { status: 'unsupported', reason, op: null, annexed: true }, x.act ? {} : { act: actView(act) });
      continue;
    }
    added.push({ n: 0, line, raw: l.length > 300 ? `${l.slice(0, 299)}…` : l, act: actView(act), attachment: null, status: 'unsupported', reason, op: null, annexed: true });
  }
  if (!added.length) return;
  out.push(...added);
  out.sort((a, b) => a.line - b.line || (a.n || Infinity) - (b.n || Infinity));
  const renum = new Map(out.map((x, i) => [x.n, i + 1]));
  out.forEach((x, i) => (x.n = i + 1));
  for (const x of out) if (x.renumber?.after != null) x.renumber.after = renum.get(x.renumber.after) ?? null;
  renumLower(out, renum);
}
/** Об'єкт lower буває спільним для кількох змін — тому копія. Рядок, що виявився не зміною, із переліку прибрано — тоді діє сумнів щодо зміни над ним (before). */
function renumLower(list, renum) {
  const now = (low) => (!low ? null : renum.has(low.n) ? { ...low, n: renum.get(low.n), ...(low.before && { before: now(low.before) }) } : now(low.before));
  for (const x of list) if (x.lower) x.lower = now(x.lower);
}

/**
 * «Внести до Порядку …, затвердженого постановою … (Офіційний вісник України, 2001 р., № 10, ст.» / «409) зміни, що додаються.» — рядок
 * розірвано в реквізитах (#272): крапка чи кома в кінці там не кінець речення. Замінюємо розрив пробілом (довжина тексту та сама), доки дужку
 * не закрито — не далі кількох рядків, — і між «… 2001 р.» та «№ 376».
 */
function joinRequisites(text) {
  return text.replace(/(?<![\p{L}«„“"])Внести\s+(?:(?:до|у|в)|змін[иу]\s+(?:до|у|в))\s[^\n]*(?:\n[^\n]*){1,9}/gu, (chunk) => {
    const rows = chunk.split('\n');
    let said = rows[0];
    let k = 1;
    for (; k < rows.length; k++) {
      const next = rows[k];
      const deep = said.split('(').length > said.split(')').length;
      // «…, ст.» / «409) зміни, що додаються» — «409)» тут не номер підпункту.
      const cont = `${/(?:ст\.|№)\s*$/u.test(said) ? '' : '\n'}${rows.slice(k).join('\n')}`.split(/\n\s*(?=(?:\d+[.)]\s|ЗМІН|Змін|Внести\s))/u)[0];
      if (deep ? !cont.includes(')') : !(/\d\s*р\.\s*$/u.test(said) && /^\s*№\s*\d/u.test(next))) break;
      said += ` ${next}`;
    }
    return [said, ...rows.slice(k)].join('\n');
  });
}

// Слово, без якого зміни не буває: дієслово зміни в будь-якій формі, інфінітив узагалі («подати», «об'єднати»), «позицію», «після слів».
const CHANGE_SAID = /(?<!\p{L})(?:доповн|викла[сд]|виключ|замін|вилуч|скас|визна(?:ти|н|ч)|перестав|перенес(?!енн)|перемі(?:ст|щ)|перенум|нумер|[ув]важ|дода(?:ти|но|є|ю)|змін(?:ити|ено|ю)|внес|внос|викресл|видал(?:я[єю]|ено)|перенос[ия]т|анулю[єю]т|анульован|знят[оі](?!\p{L})|зніма[єю]|опуска[єю]|опущен[оі]|об.?єдн|поділ|відмін|чита(?:ти|є)|виправ|уточн|зазнач(?:ити|ено)|пода(?:ти|но)|позиці|після\s+(?:сл|цифр|знак)|\p{L}{2,}(?:ити|іти|їти|яти|ути|сти)(?:ся|сь)?(?!\p{L}))/iu;
// «Слова «…» словами «…»» без дієслова; «у пункті 5 …» — місце зміни, хоч самої зміни не прочитано.
const WORDS_SAID = /(?<!\p{L})(?:слов|цифр|знак|символ|літер|числ)\p{L}*\s*[:,]?\s*[«“„"”]/iu;
// Інші інфінітиви на «-ати», «-гти», «-зти» («прибрати», «скоригувати», «зберегти»); «плати», «результати» — іменники.
const DONE_SAID = /(?<!\p{L})(?!(?:дати|(?:о|ви|до|з|зар|над|перед|від)?плати|(?:ви|в|за)трати|палати|депутати|делегати|кандидати|адвокати|результати|сертифікати|мандати|формати|автомати|агрегати|апарати|препарати)(?!\p{L}))\p{L}{2,}(?:ати|гти|зти)(?:ся|сь)?(?!\p{L})/iu;
const PLACE_SAID = /^(?:у|в|до|після|перед|з|із|по)\s/iu;
// «Пункт 4 прибрано», «пункт 4 прибирається», «пункт 4 не застосовується» — одразу після номера сказано, що з елементом стало.
const STATE_NUM = '(?:\\d[^\\s.,]*|[IVXІХ]+(?!\\p{L})|\\p{L}+(?:ий|ій|а|я|е|є))';
const STATE_SAID = new RegExp('^(?:\\d+[.)]\\s*)?(?:(?:під)?(?:пункт|розділ)|абзац|статт|частин|глав|додат|речен|позиці)\\p{L}*\\s+'
  + `${STATE_NUM}(?:(?:\\s*[,–—-]\\s*|\\s+(?:та|і|й)\\s+)${STATE_NUM})*(?:\\s+(?:(?:під)?пункту|частини|статті|розділу)\\s+\\S+)*\\s+(?:не\\s+)?`
  + '(?!(?:діє|діють|вводиться|вводяться)(?!\\p{L})|набира)(?:прибира|видаля|\\p{L}{2,}(?:но|то|ться|ний|ені|ані|ена|ана|ене|ане)(?!\\p{L}))', 'iu');
// «Пункт 4 у новій редакції …», «пункт 4 втратив чинність», «пункт 4: «4. …»» — зміна без дієслова; «1) …» під заголовком змін — теж мабуть зміна.
const CHANGE_HINT = /редакц|втра(?:тив|тила|тило|тили|чає|чають)(?!\p{L})|[:–—-]\s*[«“„"]|[«“„"]\s*\d+\s*[.)]/iu;
const ITEM_MARK = /^\s*(?:\d+[-¹²³⁴⁵⁶⁷⁸⁹]*|[а-щьюяєіїґ])\)\s/u;
const ENTERS_FORCE = /набира(?:є|ють)\s+чинності|ввод(?:и|я)ться\s+в\s+дію/iu;

/**
 * Рядок, який розбір узяв за ознакою «починається з назви елемента» чи «є слово «слова»», а зміною він не є (#272): «Розділ 5. …»,
 * рядок таблиці «пункт 3 Порядку … / Високий», «абзацу другого пункту 2 змін, …, який набирає чинності …». Слова зміни немає ні в ньому,
 * ні на початку наступного рядка (розрив із PDF), і місця зміни він не називає. Сумнів — рядок лишається «не розпізнано» (правило 8).
 */
function notChange(x, srcLines) {
  if (x.status !== 'unrecognized' || x.op || x.annexed || x.renumberUnread) return false;
  const src = String(srcLines[x.line - 1] ?? '');
  const next = srcLines.slice(x.line, x.line + 3).find((l) => String(l).trim()) ?? '';
  const said = `${x.raw}\n${src}`;
  if (/[»”]\s*[.;,]*\s*$/u.test(src) && quoteBalance(src, 1).at >= 0) return false; // зайва закривна лапка: рядок, мабуть, із нового тексту вище
  return !CHANGE_SAID.test(said) && !DONE_SAID.test(said) && !STATE_SAID.test(x.raw) && !WORDS_SAID.test(said) && !CHANGE_HINT.test(said) && !(ITEM_MARK.test(src) && !ENTERS_FORCE.test(said)) && !PLACE_SAID.test(x.raw) && !/:\s*$/u.test(x.raw)
    && !(/^\s*\p{Ll}/u.test(next) && CHANGE_SAID.test(next));
}

/** Прибирає такі рядки й нумерує решту наново; рядок, який змінив би щось із погляду missedChanges, той назве сам (missedNotes — після цього). */
function dropNotChanges(out, srcLines) {
  const left = out.filter((x) => !notChange(x, srcLines));
  if (left.length === out.length) return;
  const renum = new Map(left.map((x, i) => [x.n, i + 1]));
  left.forEach((x, i) => (x.n = i + 1));
  for (const r of left.flatMap((x) => [x.renumber, x.renumberUnread])) if (r?.after != null) r.after = renum.get(r.after) ?? null;
  renumLower(left, renum);
  out.splice(0, out.length, ...left);
}

const MISSED_REASON = 'сервер таких змін не розбирає («вилучити», «скасувати», «визнати таким, що втратив чинність» тощо), тож чи є цей елемент або акт і чи посилаються на нього інші норми, не перевірено';
const MISSED_BLOCK_REASON = 'схоже на зміну, але сервер її не розібрав, тож чи можна її внести і чи посилаються на цей елемент інші норми, не перевірено';

/**
 * Рядки, схожі на зміни, яких розбір вище мовчки не показав (src/missed-changes.js): «визнати таким, що втратив чинність»,
 * «вилучити», «скасувати», зміна без номера після нової редакції в лапках. Кожен — окремим записом «не перевіряється
 * автоматично» чи «не розпізнано»: інакше check_amendments про них мовчав би, і людина вважала б перевіреним усе (правило 8).
 * Самої зміни не розбираємо. check_project передає ці записи в missedChanges, тож удруге той самий рядок він не називає.
 * Заголовок «Внести … такі зміни:» без жодної розібраної зміни й непереглянутий кінець задовгого тексту називає лише check_project.
 * Номерів розібраних інструкцій не змінюємо (на них посилається renumber.after): нові записи — у кінці, за порядком рядків.
 */
function missedNotes(out, src) {
  for (const x of missedChanges(src, out).filter((y) => !y.head && !y.rest)) {
    out.push({
      n: out.length + 1, line: x.line, raw: x.text.replace(/[\s:;,]+$/u, ''), act: null, attachment: null, op: null, missed: true,
      status: x.block ? 'unrecognized' : 'unsupported', reason: x.block ? MISSED_BLOCK_REASON : MISSED_REASON,
    });
  }
  for (const x of out) {
    const before = x.renumber && out.find((y) => y.n === x.renumber.after);
    const between = before && out.find((y) => y.missed && y.line >= before.line && y.line <= x.line);
    if (between) x.renumber.missed = between.line;
  }
}

/**
 * @param {string} input — текст змін
 * @param {object} [o]
 * @param {string[]} [o.codes] — назви кодексів з переліку документів
 * @param {boolean} [o.missed] — додати рядки, схожі на зміни, яких розбір не показав (missedNotes): так робить check_amendments
 */
export function parseInstructions(input, { codes = [], missed = false } = {}) {
  // Які рядки — новий текст, видно лише після розбору: чужі в ньому (номер сторінки посеред речення) пропускаємо, свої (число в рядку таблиці) повертаємо
  // і розбираємо ще раз. Двох повторів досить: далі рядки читаються так само.
  let read = {};
  for (let pass = 0; ; pass++) {
    const { reread, ...parsed } = parseRows(input, { codes, missed, read });
    if (!reread || pass > 1) return parsed;
    read = reread;
  }
}

/** Один прохід parseInstructions. read — як читати рядки нового тексту (prepareText); reread — те саме, якщо після розбору видно, що інакше; або null. */
function parseRows(input, { codes, missed, read }) {
  const src = String(input ?? '');
  const srcLines = src.split('\n');
  const { text: ready, map, rows } = prepareText(src, read);
  const text = joinRequisites(ready.replace(/ˮ/gu, '”')); // «“…ˮ»: закривна лапка знаком-двійником (#272)
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  const lineOf = (pos) => {
    const p = map[Math.min(pos, map.length - 1)] ?? 0;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const out = [];
  const texts = []; // нові тексти в лапках: {text, from, to} — місце в text
  const keepText = (s, from, to) => {
    texts.push({ text: s, from, to });
    return s;
  };
  let docAct = null;
  let docAttachment = null; // затверджений документ, до якого «зміни, що додаються»
  // «Внести до пункту 3 постанови … зміни, що додаються», «ЗМІНИ, що вносяться до пункту 3 постанови …» — усі зміни в
  // документі стосуються пункту 3 («Абзац перший … доповнити …» — абзац перший пункту 3).
  let docScope = [];
  // Усе, до чого постанова вносить «зміни, що додаються» (#131): на це спирається заголовок «ЗМІНИ, що вносяться до …» без
  // реквізитів (headTarget). docConflict — заголовок документа змін назвав інший документ, ніж постанова.
  const docTargets = [];
  // Заголовок «ЗМІНИ, що вносяться до постанови … від 3 березня 2021 р . № 9001»: з PDF реквізити читаються не всі (за «р . №» —
  // без номера). Якщо текст вище (постанова, її назва) назвав той самий акт повніше — той самий вид і дата, номер не суперечить, — і
  // такий акт один, беремо його. Інакше — як прочитано (акт не визначиться, а не визначиться хибно).
  // Акт попереднього заголовка й блоку (before) — лише до першого документа змін: далі це акт іншого документа. Речення постанови з
  // кількома актами («Внести до постанов … № 1 і … № 2 …») — не підстава: розбір бере з нього лише перший. Назва й видавець, якщо
  // прочитано обидва, мають збігатися.
  let heads = 0;
  const fuller = (m, ...before) => {
    if ((m.num && m.date) || !(m.date || m.num) || docTargets.some((x) => x.many)) return m;
    const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\d]+/gu, '').slice(0, 24);
    const agree = (x, y) => !x || !y || norm(x) === norm(y);
    const same = [...docTargets.map((x) => x.act), ...(heads ? [] : before)].filter((a) => a && a.kind === m.kind
      && (a.num || a.title) && (!m.date || a.date === m.date) && (!m.num || a.num === m.num) && agree(a.issuer, m.issuer) && agree(a.title, m.title));
    const nums = new Set(same.filter((a) => a.num).map((a) => a.num));
    if (nums.size > 1) return m;
    if (nums.size === 1) return same.find((a) => a.num);
    return new Set(same.map((a) => a.title)).size === 1 ? same[0] : m;
  };
  let docConflict = null;
  // Заголовок документа змін назвав документ лише схоже на назву з постанови (headTarget → unsure, #168): зміни до docAct
  // перевіряються в документі з постанови, але не стають «можна застосувати» (applyAll). Скидається разом з docAct.
  let docUnsure = null;
  // Документ змін називає документ, якого постанова не назвала (акт цілий — headTarget → checkDoc; заголовок з реквізитами): назву з
  // заголовка applyAll звіряє з назвою документа в офіційному тексті акта (#172). {attachment — документ із заголовка, truncated — його
  // назву розбір прочитав не всю}; скидається разом з docUnsure.
  let docNameCheck = null;
  let lastAct = null; // останній акт, названий у заголовку блоку, — для «зазначеною постановою»
  let block = null; // {act, attachment, scope} — заголовок рівня акта
  let sub = null; // {scope, level} — заголовок рівня елемента («у пункті 9:»)
  let level = 0; // рівень останнього маркера: 0 — «1.», 1 — «1)», 2 — «а)»
  let column = null; // «у графі «…»:» — зміни нижче стосуються графи таблиці (цифри стоять в окремій клітинці рядка)
  let pending = null; // інструкція, що чекає тексту нового змісту
  let lastInsert = null;

  const lines = [];
  for (let i = 0, s = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === '\n') {
      lines.push({ t: text.slice(s, i), at: s });
      s = i + 1;
    }
  }
  // PDF переносить кінець перенумерації на новий рядок: «абзаци дев'ятий – дванадцятий вважати абзацами десятим» / «– тринадцятим.».
  for (let li = lines.length - 2; li >= 0; li--) {
    if (/\s[ув]важати\s/iu.test(lines[li].t) && /\p{L}(?:им|ім|ою|ми)\s*$/u.test(lines[li].t) && /^\s*[-–—]\s*(?:(?:двадцять|тридцять|сорок|шістдесят|сімдесят|вісімдесят|(?:п['’ʼ]ят|дев['’ʼ]ян)\p{L}+)\s+)?[\p{L}'’ʼ]+(?:им|ім|ою|ми)(?!\p{L})/u.test(lines[li + 1].t)) {
      lines.splice(li, 2, { t: `${lines[li].t.trimEnd()} ${lines[li + 1].t.trim()}`, at: lines[li].at });
    }
  }

  // «… щомісяця.» / «у пункті 3: …»: підготовка тексту зшила рядки, бо лапку не закрито чи наступна зміна — з малої літери: повертаємо її на
  // окремий рядок. Коли новий текст («…»;») перед нею закрито, досить того, що вона починається як зміна: інакше вона стала б частиною цього тексту.
  for (let li = lines.length - 1; li >= 0; li--) {
    const { t, at } = lines[li];
    const cuts = [];
    // Лапки лічимо далі з того місця, де спинилися: у рядку, зшитому з тисяч рядків, інакше перелічували б усе щоразу.
    let seen = null;
    const closed = (k) => {
      const from = (cuts.at(-1) ?? -1) + 1;
      if (seen?.from !== from) seen = { from, to: from + (t.slice(from, from + 200).match(/^\s*[«„“"]/u)?.[0].length ?? 0), depth: 1, at: -1 }; // лапку відкрито на початку рядка чи в рядках вище
      if (seen.at < 0) Object.assign(seen, quoteBalance(t, seen.depth, seen.to, k), { to: k });
      return seen.at >= 0 && /^[\s;.,]*[;.][\s;.,]*$/u.test(t.slice(seen.at + 1, k));
    };
    for (let k = t.indexOf(' '); k > 0; k = t.indexOf(' ', k + 1)) {
      if (!/[\r\n\f]/.test(src[map[at + k]])) continue;
      const before = t.slice(Math.max(0, k - 8), k);
      // Далі 3000 знаків зміни не читаємо (saysChange): на таблиці з тисяч рядків без крапок решту рядка переглядали б щоразу.
      const next = t.length - k > 3000 ? t.slice(k + 1, k + 3001) : withNext(lines, li, t.slice(k + 1));
      if ((endsBefore(before, next) && saysChange(next, before)) || (NEXT_CHANGE.test(next) && closed(k))) cuts.push(k);
    }
    if (cuts.length) lines.splice(li, 1, ...[-1, ...cuts].map((k, i) => ({ t: t.slice(k + 1, cuts[i]), at: at + k + 1 })));
  }
  markChangesHeads(lines);

  // Номери останньої зміни («2)») і останнього блоку («3.») — щоб упізнати наступну (nextChangeAt).
  const marks = {};
  let itemFrom = 0; // номер першої зміни під останнім «1)» чи «а)», якщо це зміна, а не заголовок
  // Доки (місце в text) рядки можуть бути частиною нового тексту вище: лапку закрито аж там. spot — де зараз розбір.
  let doubtTo = -1;
  let headTo = -1; // до цього місця рядки можуть стояти під заголовком, що лишився в новому тексті
  // У новому тексті body, що скінчився в рядку j, могла лишитися наступна зміна; якщо її заголовок («у пункті 4:») — рядки нижче до нового номера під ним.
  const doubt = (ins, body, j) => {
    const rest = hiddenChange(body);
    if (!rest) {
      const row = closedInside(body);
      if (row) ins.rowAfter ||= row;
      const past = row ? '' : pastEnd(body, marks);
      if (past) Object.assign(ins, { endUnsure: true, pastRow: past });
      // Лапки немає до кінця проєкту, а рядків кілька: де скінчився текст, не видно. Зупинила наступна зміна — видно.
      else if (!row && quoteBalance(body, 1, 1).at < 0 && body.includes('\n') && !/[»”"“][\s.;,]*$/u.test(body) && !lines.slice(j + 1).some((l) => l.t.trim())) {
        Object.assign(ins, { endUnsure: 'never', pastRow: body.slice(body.indexOf('\n')).trim().split('\n')[0] });
      }
      return;
    }
    ins.endUnsure = true;
    if (quoteBalance(body, 1, 1).at >= 0 && !ACTS.test(rest)) ins.noAct = true; // лапку закрито, а далі — рядок без дії
    // Її окремо у звіті немає — людина має побачити, про який рядок мова.
    const rows = rest.split('\n').map((l) => l.replace(/^[\s;.,]+/u, '').trim()).filter((l) => /\p{L}{3}/u.test(l));
    [ins.hidden] = rows;
    ins.hiddenMore = rows.slice(1).filter((l) => ACTS.test(l) && (ELEMENT_NAMED.test(l) || WORDS_NAMED.test(l))).length;
    if (!HIDDEN_HEAD.test(rest)) return;
    const next = lines.findIndex((l, k) => k > j && (NEXT_MARK.test(l.t.trim()) || BLOCK_HEAD.test(l.t.trim())));
    headTo = next < 0 ? Infinity : lines[next].at;
  };
  let spot = 0;
  // «У Порядку обліку вуликів …:» / «у додатку 1 до Порядку:» — повна назва цього Порядку стоїть у заголовку вище (#176).
  let mainNamed = null; // останній документ, названий у заголовку блока
  const actKey = (x) => [x?.kind, x?.num, x?.date].join('|');
  const keepMain = () => {
    if (block?.attachment?.name && block.attachment.annex == null) mainNamed = { act: actKey(block.act), attachment: block.attachment };
  };
  const ownerNamed = (x, act) => {
    keepMain();
    if (x?.annex == null || x.ofFull || x.ofImplied) return x;
    const of = String(x.of || '').replace(POINTING, '');
    const n = of.split(/\s+/u).length;
    const mains = [mainNamed?.act === actKey(act) ? mainNamed.attachment : null, !block || actKey(docAct) === actKey(act) ? docAttachment : null];
    // «До Порядку», «до Ліцензійних умов», «до Програми» — початок назви документа, названого вище повністю.
    const main = mains.find((m) => m?.name && m.annex == null && saidTitle(m).split(/\s+/u).length > n
      && shortTitle(of) && sameTitle(of, saidTitle(m)));
    return main ? { ...x, ofFull: saidTitle(main) } : x;
  };
  const add = (base, extra) => {
    if (base.attachment?.annex != null) base = { ...base, attachment: ownerNamed(base.attachment, base.act) };
    const ins = { n: out.length + 1, ...base, ...extra, ...(spot <= doubtTo && { inText: true }), ...(spot < headTo && { lostHead: true }) };
    out.push(ins);
    return ins;
  };

  // Зміни абзаців, елемента яких не названо (paraHost): наступна така сама — теж після тієї, де його названо.
  const homeless = new Set();
  /**
   * Зміна називає лише «абзац 6», заголовок вище (scope) пункту теж не дає, а попередня зміна того самого документа — в «абзаці 2 пункту 5»
   * (#233): кроки цього пункту, інакше null. Мабуть, ідеться про нього, але прямо цього не сказано: ні шукати абзац в усьому документі, ні
   * здогадуватися не можна.
   */
  const paraHost = (base, scope) => {
    const holds = (s) => RANK[s.type] >= RANK.paragraph && RANK[s.type] < RANK.subpara; // не розділ і не глава
    // Рік «Відомостей» (gazette) пишуть здебільшого лише першого разу — акт від цього не інший.
    const id = (x) => JSON.stringify([x.act && { ...x.act, gazette: undefined }, ownerNamed(x.attachment, x.act)]);
    const same = (x) => id(x) === id(base);
    const prev = out.filter((x) => x.op !== 'renumber' && !homeless.has(x.n)).at(-1);
    if (scope.some(holds) || !prev || !same(prev)) return null;
    const was = prev.op === 'insert_element' && prev.insert.type === 'subpara' ? [...prev.target, { type: 'subpara', num: '' }] : prev.target || [];
    const at = was.findIndex((s) => s.type === 'subpara');
    // Заголовок назвав інший розділ, ніж попередня зміна, — абзац його власний.
    return at > 0 && holds(was[at - 1]) && pathKey(was.slice(0, scope.length)) === pathKey(scope) ? was.slice(0, at) : null;
  };

  /**
   * Зміна під заголовком «у статті 7:» називає лише «абзац 4», а попередня під тим самим заголовком — «в абзаці другому частини третьої» (#279):
   * {steps — ця частина, n — номер тієї зміни}, інакше null. Попередню зміну не прочитано, а нижчий елемент у ній названо, — без steps; before —
   * місце за змінами над нею (якщо виявиться, що той рядок не зміна). Чи й ця зміна там, вирішує applyAll за текстом акта (lowerPlace).
   */
  const failedIn = new Map(); // номер непрочитаної зміни → область, під якою вона стоїть
  const lowerHost = (base, scope, list = out) => {
    const holds = (s) => RANK[s.type] >= RANK.paragraph && RANK[s.type] < RANK.subpara;
    if (!scope.some(holds)) return null;
    const names = (y) => withoutQuoted(String(y.raw)).split(/[^\p{L}']+/u).map(elemKind).some((k) => RANK[k] > RANK[scope.at(-1).type] && holds({ type: k }));
    const x = list.findLast((y) => y.op !== 'renumber' && (y.target?.length || (failedIn.get(y.n) === pathKey(scope) && names(y))));
    if (x && !x.target?.length) return { n: x.n, before: lowerHost(base, scope, list.slice(0, list.indexOf(x))) };
    if (!x || x.act !== base.act && JSON.stringify(x.act) !== JSON.stringify(base.act) || JSON.stringify(ownerNamed(x.attachment, x.act)) !== JSON.stringify(ownerNamed(base.attachment, base.act))) return null;
    if (x.target.length < scope.length || pathKey(x.target.slice(0, scope.length)) !== pathKey(scope)) return null;
    const low = x.target.slice(scope.length);
    const at = low.findIndex((s) => !holds(s));
    const host = at < 0 ? low : low.slice(0, at);
    if (!host.length) return x.lower || null;
    // Елемент виключено чи викладено наново цілком — його абзаців далі не змінюють.
    return at < 0 && ['delete_element', 'restate', 'replace_elements'].includes(x.op) ? null : { steps: [...scope, ...host], n: x.n };
  };

  /**
   * «У підпункті 2 пункту 4:» / «доповнити пункт абзацом …» (#296): сама зміна каже «пункт», а рядок вище — його підпункт. Новий абзац чи речення
   * може йти і в кінець пункту 4, і до підпункту 2: кроки підпункту, інакше null. Пункт має власний заголовок («у пункті 4:» / «у підпункті 2:»), а
   * зміни до підпункту вже були, — «пункт» називає пункт. inLine — обидва названо в самій зміні.
   */
  const lowerNamed = (host, scope, { type, after }, chain, inLine) => {
    if (!['subpara', 'sentence'].includes(type) || (after && (after.length > 1 || !['subpara', 'sentence'].includes(after[0].type)))) return null;
    const low = scope.slice(host.length);
    const end = low.findIndex((s) => !(RANK[s.type] < RANK[type]) || s.type === 'heading');
    const steps = [...host, ...(end < 0 ? low : low.slice(0, end))];
    if (steps.length === host.length) return null;
    const own = chain.some((x) => pathKey(x) === pathKey(host));
    return own && !inLine && out.some((x) => x.line > sub?.lines.at(-1)) ? null : steps;
  };

  let wholeText = false; // останній заголовок — «у тексті Порядку:»
  const pushSub = (scope, blockMark, mark, line, pages, attachment = null) => {
    const inner = blockMark ? null : sub;
    // attachment — заголовок назвав інший документ («2) у додатку 5:»): елементи вище його не стосуються.
    const doc = attachment || inner?.attachment;
    sub = { ...(doc ? { attachment: doc } : {}), scope: inner && !attachment ? nest(inner.scope, scope) : scope, level: blockMark ? 0 : mark ? level : level + 0.5, parent: inner, digits: [...(inner?.digits || []), ...tornDigits(srcLines, line)], lines: [...(inner?.lines || []), line], pages: [...(inner?.pages || []), ...pages.map((d) => ({ d, scope }))] };
  };

  /**
   * Заголовок без реквізитів («1. У додатку 2:», «у пункті 9 Порядку:», «1. У пункті 2 постанови:») — у акті з заголовка документа змін чи,
   * без номера блоку, з блоку вище (inBlock). Елемент перед назвою має прочитатися однозначно, інакше null (splitOwn).
   */
  const shortHead = (c, blockMark) => {
    const inBlock = Boolean(block && !block.unknown && block.act && !blockMark);
    const near = splitOwn(c.replace(/^\s*(?:у|в)\s+/iu, ''), inBlock ? block.act : docAct, inBlock ? sub?.attachment || (block.own ? block.attachment : block.attachment || (block.act === docAct ? docAttachment : null)) : docAttachment);
    if (!near || (inBlock && near.attachment?.annex == null)) return null;
    const p = near.elements ? parseTargets(`у ${near.elements}`) : null;
    if (p && (!p.ok || p.list.length !== 1)) return null;
    return { inBlock, attachment: near.attachment, scope: p ? p.list[0] : [] };
  };

  // Перший рядок (чи решта рядка — row) після закритого нового тексту: чи не належить він до цього тексту. Номер сторінки між ними не рахуємо.
  const afterText = (k, row) => {
    if (!pending?.contentRaw?.length || pending.sink || pending.textsSeen === pending.contentRaw.length || !/\p{L}/u.test(row)) return;
    pending.textsSeen = pending.contentRaw.length;
    pending.rowAfter ||= rowAfterText(lines, k, row);
  };

  for (let li = 0; li < lines.length; li++) {
    // «Внести зміну до пункту 18 Порядку …, доповнивши його після абзацу четвертого …» — звичайним записом. Саме тут, а не заздалегідь: рядки
    // нового тексту в лапках сюди не доходять, і переписувати їх не можна.
    const said = lines[li].said ? null : gerundLines(lines[li].t) || verbBeforeAct(lines[li].t, codes);
    if (said) lines.splice(li, 1, ...said.map((x, i) => ({ ...(i ? {} : lines[li]), ...x, at: lines[li].at + x.at, said: true })));
    let { t: t0, at: at0 } = lines[li];
    spot = at0;
    let trimmed = t0.trim();
    if (!trimmed) continue;
    afterText(li, trimmed);
    // PDF виносить надрядкові номери на початок рядка: «1 “Стаття 135 . …» (було «Стаття 135¹»).
    const supQ = pending && trimmed.match(/^(?:\d\s+)+(?=[«„“"])/u);
    if (supQ) {
      at0 += t0.length - t0.trimStart().length + supQ[0].length;
      t0 = trimmed.slice(supQ[0].length);
      trimmed = t0;
      // «доповнити пунктом 24 такого змісту:» + «1 « 24 ) …» — новий пункт 24¹ (номер у тексті той самий, цифра — його надрядковий).
      // Так само «доповнити Кодекс статтею 280 …:» + «1 “Стаття 280 . …» — нова стаття 280¹.
      // Крапковий номер: «доповнити підпунктом 14.1.10 …:» + «4 “14.1.10 . …» — новий підпункт 14.1.10⁴.
      const lead = trimmed.match(/^[«„“"]\s*(?:(?:Стаття|Глава|Розділ)\s+)?(\d+(?:\s?\.\s?\d+)*)\s*[.)]/u);
      const digits = supQ[0].trim().split(/\s+/);
      if (pending.op === 'insert_element' && lead && digits.length === 1) {
        const num = lead[1].replace(/\s/g, '');
        const k = pending.insert.nums.indexOf(num);
        if (k >= 0) {
          pending.insert.nums[k] = `${num}-${digits[0]}`;
          pending.insert.supRestored = [...(pending.insert.supRestored || []), pending.insert.nums[k]];
        }
      }
      // Цифру запам'ятовуємо (#291): «пунктами 4¹ і 4²» + «1 «4 . …» — номер тексту доповнює wholeNumText; «3 “Розділ XVIII . …» — мабуть, розділ XVIII³ (applyInsert).
      if (pending.op === 'insert_element' && digits.length === 1) (pending.insert.supNear ||= [])[pending.contentRaw.length] = digits[0]; // своя в кожного тексту
    }
    // Текст нового змісту окремим рядком (або кількома): «…» після «викласти в такій редакції:».
    if (pending && OPEN_RE.test(trimmed[0])) {
      // PDF міг зшити «…»; з наступною інструкцією — тоді лапки закриваються в цьому ж рядку, а далі звичайний текст.
      const lead = t0.length - t0.trimStart().length;
      const q = readQuoted(trimmed, 0, 1000000);
      const after = q ? trimmed.slice(q.end).replace(/^[\s.;,]+/, '') : '';
      if (q && after) {
        pending.contentRaw.push(keepText(trimmed.slice(1, q.end - 1), at0 + lead + 1, at0 + lead + q.end - 1));
        if (/[\s.;,]/u.test(trimmed[q.end])) afterText(li, after); // «пишуть:“–”, а …» — cutAtQuote
        at0 += lead + (trimmed.length - after.length);
        t0 = after;
        trimmed = after;
        pending = null;
      }
    }
    if (pending && OPEN_RE.test(trimmed[0])) {
      let body = trimmed;
      let j = li;
      let bodyEnd = at0 + t0.trimEnd().length;
      let seen = { depth: 1, to: 1 }; // лапки в body, полічені досі
      // Заголовок нового блоку («2. У Порядку …, затвердженому зазначеною постановою:») — лапку загублено, далі не ковтаємо.
      const stops = (k) => {
        if (sinkStops(pending, lines[k].t) || BLOCK_HEAD.test(lines[k].t.trim())) return true;
        if (seen.depth > 0) seen = { depth: quoteBalance(body, seen.depth, seen.to).depth, to: body.length };
        const next = nextChangeAt(lines, k, body, seen.depth, marks);
        if (next?.until != null) {
          pending.endUnsure = true;
          doubtTo = Math.max(doubtTo, next.until);
        }
        return Boolean(next);
      };
      // Рядок k — ще новий текст; якщо його лапку закрито посеред рядка, а далі йде зміна, решту рядка читаємо окремо (true).
      const take = (k) => {
        if (seen.depth > 0) seen = { depth: quoteBalance(body, seen.depth, seen.to).depth, to: body.length };
        const from = changeAfterClose(lines, k, body, seen.depth);
        const line = lines[k];
        body += `\n${(from < 0 ? line.t : line.t.slice(0, from)).trim()}`;
        bodyEnd = line.at + (from < 0 ? line.t.trimEnd().length : from);
        if (from < 0) j = k;
        else lines[k] = { ...line, t: line.t.slice(from), at: line.at + from };
        return from >= 0;
      };
      if (!CLOSES_LINE.test(trimmed) || (trimmed.length === 1)) {
        let cut = false;
        while (!cut && j + 1 < lines.length && !CLOSES_LINE.test(lines[j + 1].t.trim()) && !stops(j + 1)) cut = take(j + 1);
        if (!cut && j + 1 < lines.length && !stops(j + 1)) take(j + 1);
      }
      // Рядок скінчився лапкою, але не тією, що закриває текст («… Закону України «Про …».», «… викласти в такій редакції: «1. …»;»): текст іде далі,
      // якщо нижче його таки закрито.
      while (!pending.endUnsure && j + 1 < lines.length && quoteBalance(body, 1, 1).depth > 0 && !stops(j + 1)) {
        const end = closesAt(lines, j + 1, seen.depth);
        if (!end) {
          // «… компанія «Медова компанія «Вулик», … постачальника «Рій».» і ще рядок без номера: лапки тексту не закрито ніде, а
          // рядок нижче — не зміна й не підпис. Чи скінчився текст, не видно (#272).
          const next = lines.slice(j + 1).find((l) => l.t.trim() && !/^[\d\s_–—-]+$/u.test(l.t))?.t.trim();
          if (next && !NEXT_MARK.test(next) && !/^(?:\d{1,2}\s+)*[«“„"]/u.test(next) && !DRAFT_END.test(next)) pending.endUnsure = 'open';
          break;
        }
        // Нижче лапка є, але чи вона закриває саме цей текст, не видно.
        if (!end.plain) {
          pending.endUnsure = true;
          doubtTo = Math.max(doubtTo, end.at);
          break;
        }
        const line = lines[j + 1];
        // У рядку з останньою лапкою далі може йти наступна зміна («…»; 2) пункт 5 виключити;»).
        const { at: shut } = quoteBalance(line.t, seen.depth);
        const rest = shut < 0 ? '' : line.t.slice(shut + 1).replace(/^[\s.;,]+/u, '');
        if (rest.trim()) {
          body += `\n${line.t.slice(0, shut + 1).trim()}`;
          bodyEnd = line.at + shut + 1;
          lines[j + 1] = { ...line, t: rest, at: line.at + line.t.length - rest.length };
          break;
        }
        body += `\n${line.t.trim()}`;
        bodyEnd = line.at + line.t.trimEnd().length;
        j++;
      }
      doubt(pending, body, j);
      pending.contentRaw.push(keepText(cutText(body.slice(1)), at0, bodyEnd));
      li = j;
      continue;
    }
    // Заголовок документа «ЗМІНИ, що вносяться до …» (PDF міг зшити його з «ЗАТВЕРДЖЕНО …» і з першим реченням):
    // якщо в ньому названо один акт — він типовий для всіх блоків; далі в рядку — звичайний текст.
    let t = t0;
    let at = at0;
    // Постанова «Внести до Порядку …, затвердженого постановою … від … № …, зміни, що додаються» — зміни окремим документом
    // («Зміни, що вносяться до Порядку …» часто без реквізитів): акт і затверджений документ — звідси.
    // Так само «Внести зміни до Порядку …, що додаються», «Затвердити Зміни до Порядку …, затвердженого наказом …, що додаються»
    // (але не «… виклавши його в редакції, що додається» — це нова редакція окремим документом).
    const dd2 = t.match(/(?:Внести|Затвердити)\s+(?:зміни|зміну)(?:\s*,?\s+що\s+вно(?:ся|си)ться)?\s+(?:до|у|в)\s+(.+?)\s*,?\s+що\s+дода(?:ю|є)ться/iu);
    const dd = t.match(/Внести\s+(?:до|у|в)\s+(.+?)\s*,?\s+(?:такі\s+)?змін[иу]\s*,?\s+що\s+дода(?:ю|є)ться/iu)
      || (dd2 && !/редакц/iu.test(dd2[1]) ? dd2 : null);
    if (dd) {
      // «…, утворених зазначеною постановою, зміни, що додаються» — постанова, названа раніше («Внести до постанови … такі зміни:»).
      const h = parseHeader(dd[1].trim().replace(HEAD_ANNEXES, ''), [], codes, lastAct || docAct);
      if (h?.act) {
        h.scope = annexesNamed(dd[1]) ? annexesScope(dd[1]) : headScope(h);
        docAct = h.act;
        docUnsure = null;
        docNameCheck = null;
        docAttachment = h.attachment;
        docScope = h.scope;
        // name — що саме змінюють, словами постанови («складу комісії …, утвореної постановою …»): для заголовка змін без документа.
        docTargets.push({ act: h.act, attachment: h.attachment, scope: h.scope, name: dd[1], many: findReferences(dd[1], { codes }).mentions.filter((m) => m.num || m.date || m.title).length > 1 });
        docConflict = null;
      }
    }
    // «І. Внести до Закону України «…» (…) такі зміни: 1. … 2. …» — акт для всіх пунктів нижче, навіть якщо пункт «1.» сам
    // починається з дієслова; «Внести зміни до таких законодавчих актів:» — далі кожен блок називає свій акт.
    const vn = t.match(/(?:^|[\s:.])Внести\s+(?:(?:до|у|в)\s+(.+?)\s+(?:такі\s+)?зміни\s*:|зміни\s+до\s+(?:таких|деяких|наступних)\s[^:]*:)/u);
    // «1. Внести зміни до Закону України «…» (…):» — без «такі зміни»; лише коли названо один акт (#272).
    const vz = vn || dd ? null : t.match(/(?:^|[\s:.])Внести\s+зміни\s+(?:до|у|в)\s+(.+?)(?:,?\s+такі\s+зміни)?\s*:\s*$/u);
    const vh = vz ? parseHeader(vz[1].replace(HEAD_ANNEXES, ''), [], codes) : null;
    if ((vn && !dd) || (vh?.act && !vh.others)) {
      const h = vh || (vn[1] ? parseHeader(vn[1].replace(/,\s*$/u, '').replace(HEAD_ANNEXES, ''), [], codes) : null);
      docAct = h?.act || null;
      docUnsure = null;
      docNameCheck = null;
      docAttachment = h?.act ? h.attachment : null;
      docScope = !h?.act ? [] : annexesNamed((vz || vn)[1]) ? annexesScope((vz || vn)[1]) : headScope(h);
      docConflict = null;
    }
    const head = Boolean(lines[li].head);
    const zm = t.match(CHANGES_HEAD_IN) || (head ? t.match(CHANGES_HEAD_SHORT) : null);
    if (zm) {
      // Сам заголовок документа змін (на початку рядка чи після «ЗАТВЕРДЖЕНО …»), а не «Затвердити Зміни, що вносяться …» у реченні.
      const isHead = head || /ЗАТВЕРДЖЕН/u.test(t.slice(0, zm.index));
      const tail = t.slice(zm.index);
      // Заголовок, складений з кількох рядків, — лише заголовок; в одному рядку з ним PDF буває зшито «1. …», «Внести …» і
      // (#131) заголовок блоку «У постанові …:» — його читаємо окремо, а не як частину назви документа змін.
      const stop = head && !lines[li].headEnd ? -1 : tail.search(isHead ? CHANGES_HEAD_END : /\s(?=Внести\s|\d+\.\s)/u);
      const title = stop > 0 ? tail.slice(0, stop) : tail;
      const refs = findReferences(title, { codes }).mentions.filter((m) => m.num || m.date || m.title);
      // «ЗМІНИ, що вносяться до Порядку …, вилученими відповідно до Закону України «…»» без «затвердженого …»: закон —
      // частина назви документа, а не акт, до якого вносяться зміни (акт — з постанови, якщо його там названо).
      // «затвердження» (іменник у назві: «Порядку погодження та затвердження вигаданих планів …») — не «затвердженого».
      const name = title.replace(/^[\s\S]*?(?:вно(?:ся|си)ться\s+(?:до|[ув])|(?:ЗМІН[ИА]|Змін[иа])\s*,?\s+до)\s+/u, '').replace(/\s+/gu, ' ');
      const nameWord = (name.split(/\s+/)[0] || '').replace(/[^\p{L}]/gu, '');
      const inName = ATTACH_WORD.test(nameWord) && !/затверджен(?!н)/iu.test(title);
      if (isHead) docConflict = null;
      if (!inName && refs.length === 1) {
        docAct = fuller(refs[0], docAct, lastAct);
        docUnsure = null;
        const th = parseHeader(name.replace(HEAD_ANNEXES, ''), [], codes);
        docAttachment = th?.attachment || null;
        docScope = annexesNamed(name) ? annexesScope(name) : headScope(th);
        // Заголовок з реквізитами називає документ (не додаток): його шукають в акті, а назву ні з чим не звірено (#172). Назву, яку
        // розбір прочитав не всю, сервер так і називає.
        docNameCheck = isHead && th?.attachment && th.attachment.annex == null ? { attachment: th.attachment, truncated: headNameCut(name, th) } : null;
      } else if (!inName && refs.length > 1) {
        docAct = null;
        docUnsure = null;
        docNameCheck = null;
        docAttachment = null;
        docScope = [];
      } else if (isHead && !refs.length) {
        // Заголовок без реквізитів (#131): акт і документ — з постанови («Внести до Порядку …, затвердженого постановою …, зміни,
        // що додаються»), лише якщо збіг однозначний (headTarget). Інакше (інший документ, «до постанов», кілька можливих актів,
        // постанова нічого не назвала) — акт не визначено: краще «не розпізнано», ніж зміна не до того акта.
        const tg = headTarget(name, docTargets);
        docAct = tg?.act || null;
        docUnsure = (tg?.act && tg.unsure) || null;
        docNameCheck = tg?.act && tg.checkDoc ? { attachment: tg.attachment, truncated: false } : null;
        docAttachment = tg?.act ? tg.attachment : null;
        docScope = tg?.act ? tg.scope : [];
        docConflict = tg?.conflict || null;
      }
      if (isHead) {
        // Новий документ: блок, область і акт попереднього тексту (пояснювальної записки, постанови) на нього не переходять.
        heads += 1;
        block = null;
        sub = null;
        level = 0;
        column = null;
        pending = null;
        lastInsert = null;
        lastAct = null;
      }
      if (stop < 0) continue;
      at += zm.index + stop + 1;
      t = tail.slice(stop + 1);
    }
    const quotes = [];
    const clauses = splitLine(t, quotes);
    quotes.forEach((s, i) => keepText(s, at + quotes.spans[i][0], at + quotes.spans[i][1]));
    for (let ci = 0; ci < clauses.length; ci++) {
      const clauseAt = at + clauses[ci].start + (clauses[ci].text.length - clauses[ci].text.trimStart().length);
      if (ci) afterText(li, t.slice(clauses[ci].start).trim());
      let c = clauses[ci].text
        .trim()
        .replace(/^[–—-]\s+/, '')
        .replace(/[’ʼ`´]/g, "'")
        // PDF: «п ' ятій» → «п'ятій»; «4 ) …», «1 3) …» — розірваний номер; «1 д) …» — цифра виноски перед літерою.
        .replace(/(\p{L})(?:\s+'\s*|'\s+)(\p{L})/gu, "$1'$2")
        .replace(/^(\d)\s(\d)\)/u, '$1$2)')
        .replace(/^(\d+)\s+\)/u, '$1)')
        .replace(/^(\d+)\s+\.(?=\s+[УВ]\s)/u, '$1.') // «7 . У статті 9:»
        // PDF: «пункт 42 .2», «підпункті 141.9 .4» — пробіл перед крапкою всередині крапкового номера.
        .replace(/(\d)\s+\.(?=\d)/gu, '$1.');
      // «1 д) доповнити статтею 135 …», «1 2 й) … главами 1 та 1 …» — надрядкові номери (135¹; 1¹, 1²), винесені PDF на початок.
      // Але після розриву сторінки одне число перед зміною чи її номером («3 доповнити пунктом 14 …», «10 2) у пункті 5:»), а перед заголовком і
      // без нього («10 у підпункті 1.2.4:»), — номер сторінки (#223): не читаємо, лише пам'ятаємо (pageNumberNote).
      const open = clauses[ci].open;
      const isHeader = (s) => /:\s*$/.test(s) && !open && (!VERB_RE.test(s) || /такі\s+зміни\s*:\s*$/iu.test(s));
      const pageM = (isHeader(c) && (c.match(PAGE_HEAD) || c.match(PAGE_MARK)))
        || ((PAGE_INSTR.test(c) || PAGE_MARK.test(c)) && afterPageBreak(src, map[clauseAt] ?? 0) ? c.match(PAGE_INSTR) || c.match(PAGE_MARK) : null);
      const page = pageM ? pageM[1] || pageM[2] : null; // два варіанти в PAGE_MARK і PAGE_HEAD
      if (pageM) c = c.slice(pageM[0].length);
      const supM = pageM ? null : c.match(/^((?:\d\s+)+)(?=[а-щьюяєіїґ]\)\s|\p{Ll})/u);
      const sup = supM ? supM[1].trim().split(/\s+/) : null;
      if (supM) c = c.slice(supM[0].length);
      if (!c && !open) continue;
      const line = lineOf(clauseAt);
      // Маркери: «1.» — блок акта; «1)» — інструкція; «а)» — інструкція всередині «1)». Маркер скидає область
      // («у пункті 9:»), задану на його рівні чи глибше, і лишає задану вище («4. У статті 24:» → «1) …», «2) …»).
      const blockMark = c.match(/^(\d+|[IVXІХ]+)\.\s+/u);
      const itemMark = c.match(/^\d+(?:[-¹²³⁴⁵⁶⁷⁸⁹]\d*)?\)\s*/u);
      const letterMark = itemMark ? null : c.match(/^[а-щьюяєіїґ]\)\s+/u);
      const mark = itemMark || letterMark;
      spot = clauseAt;
      for (const m of [blockMark, itemMark]) if (m) marks[m === blockMark ? '.' : ')'] = Number.parseInt(m[0], 10);
      if (blockMark || mark) itemFrom = isHeader(c) ? 0 : out.length + 1;
      if (blockMark) {
        level = 0;
        column = null;
      }
      if (mark) {
        c = c.slice(mark[0].length);
        level = itemMark ? 1 : 2;
        while (sub && sub.level >= level) sub = sub.parent || null;
      }
      let body = c.replace(/[\s.;,]+$/u, '');
      // «у графі «…»:», і з номером блоку: «1. У графі «Строк виконання»:» (#131) — як «1. У пункті 3:»: акт блоку той самий.
      // «у графі «…» цифри «…» замінити словами:» — уже зміна, а не заголовок: інакше вона зникла б зі звіту (#272).
      const colHead = blockMark ? c.slice(blockMark[0].length) : c;
      if (isHeader(c) && /^(?:у|в)\s+граф(?:і|ах)\s/iu.test(colHead)) {
        column = colHead.replace(/:\s*$/, '').replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`);
        if (blockMark) sub = null;
        pending = null;
        continue;
      }
      if (blockMark || mark || isHeader(c)) wholeText = false;
      if (isHeader(c) && WHOLE_TEXT.test(c)) {
        // Зміни під ним — у всьому документі, а не в елементі з попереднього заголовка.
        wholeText = true;
        pending = null;
        continue;
      }
      if (isHeader(c)) {
        if (blockMark) c = c.slice(blockMark[0].length);
        c = mistypedIn(c, true);
        // «3 у пункті 5:» — і цифра, яку прочитав supM: номер сторінки чи пункт 5³, вирішить pageNumberNote.
        const pages = page ? [page] : [...(sup || [])];
        const h = parseHeader(c.replace(/:\s*$/, ''), quotes, codes, lastAct || docAct);
        if (h?.act || h?.attachment) {
          // «Доповнити розділ «Облік» Порядку …, затвердженого …, пунктом 5» (gerundLines, verbBeforeAct): місце перед назвою не прочитано —
          // не «пункт 5 у кінці документа», а «не розпізнано» (#272).
          if (lines[li].order) h.scope = [{ type: 'unread', num: '', unread: c.slice(0, c.search(/(?<!\p{L})Внести\s/u)).trim() || 'внести зміни' }];
          else if (lines[li].joined && h.twoDocs) h.scope = [{ type: 'unread', num: '', unread: h.attachment?.name || 'два акти' }];
          else h.scope = headScope(h);
          // «У Законі України «…» (…) у статті 5:» — зміни нижче в статті 5; названо, але не прочитано — «не розпізнано» (#238).
          const named = elementAfterAct(h, quotes);
          if (named?.list?.length === 1 && !h.scopeRaw) {
            h.afterAct = !h.scope?.length;
            h.scope = compose(h.scope, named.list[0]);
            if (named.page) pages.push(named.page);
          } else if (named?.own || named?.place) {
            const shown = named.own ? named.shown : named.place;
            h.scope = [unreadHead(`у ${shown.replace(/^(?:у|в|до)\s+/iu, '')}`, shown) || { type: 'unread', num: '', unread: shown }];
          }
          // Число перед номером блоку («3 2. У Порядку …:») може належати лише елементу, названому в самому заголовку.
          keepMain();
          block = { ...h, digits: tornDigits(srcLines, line), lines: [line], pages: h.scope?.length ? pages.map((d) => ({ d, scope: h.scope })) : [] };
          if (h.act) lastAct = h.act;
          sub = null;
        } else if (h?.scope.length) {
          // Заголовок без маркера — всередині поточного пункту; глибший заголовок уточнює попередній
          // («л) у статті 287: … у частині третій: … у пункті 2: …» → пункт 2 частини 3 статті 287). Заголовок з маркером
          // уточнює заданий вище («10. У частині першій статті 255:» → «1) у пункті 1:» → пункт 1 частини 1 статті 255),
          // а наступний маркер того самого рівня повертає до нього («2) в абзаці другому пункту 9 …» — теж у статті 255).
          pushSub(h.scope, blockMark, mark, line, pages);
        } else if (shortHead(c, blockMark)) {
          // «1. У додатку 2:», «1. У пункті 5 додатка 2:», «1. У пункті 9 Порядку:», «1. У пункті 2 постанови:» — у тому самому акті (#272).
          const own = shortHead(c, blockMark);
          if (own.inBlock) pushSub(own.scope, blockMark, mark, line, pages, own.attachment);
          else {
            block = { act: docAct, attachment: own.attachment, own: true, scope: own.scope, digits: tornDigits(srcLines, line), lines: [line], pages: own.scope.length ? pages.map((d) => ({ d, scope: own.scope })) : [] };
            lastAct = docAct;
            sub = null;
          }
        } else if (docAct && docAttachment && sameAttachment(c.replace(/:\s*$/, ''), docAttachment)) {
          // «1. У Порядку:» у «ЗМІНАХ, що вносяться до Порядку …» — документ, названий у постанові («Внести до Порядку …,
          // затвердженого постановою …, зміни, що додаються»).
          block = { act: docAct, attachment: docAttachment, scope: docScope };
          lastAct = docAct;
          sub = null;
        } else if (lines[li].joined && block && mark && !blockMark) {
          // «1) внести зміну до розділу «Облік», доповнивши …» — не прочитано лише місце цієї зміни, а не «2)» нижче.
          pushSub([{ type: 'unread', num: '', unread: c.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`).replace(/^.*?(?<!\p{L})[Вв]нести\s+(?:(?:такі\s+)?змін[уи]\s+)?(?:до|[ув])\s+|\s*такі зміни:\s*$/giu, '') }], blockMark, mark, line, pages);
        } else if (blockMark || (lines[li].joined && (block || !docAct?.num || !oneLowerDoc(c, docAct.num))) || /^(?:у|в)\s+\p{Lu}/u.test(c)) {
          // Новий блок, акт якого не визначено: не успадковуємо акт попереднього блоку. Так само зміна одним реченням («Внести зміни до журналу …»).
          block = { act: null, attachment: null, scope: [], unknown: true };
          sub = null;
        } else {
          // Заголовок елемента, якого не прочитано (#223): зміни під ним — не в попередньому елементі, а «не розпізнано».
          const head = c.replace(/:\s*$/, '');
          const unread = unreadHead(head, head.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`));
          if (unread) pushSub([unread], blockMark, mark, line, pages);
        }
        pending = null;
        continue;
      }
      if (blockMark && !VERB_RE.test(c)) continue;
      // Заголовок статті нового тексту («Стаття 27. Оскарження …») — не інструкція.
      if (ARTICLE_HEADING.test(c)) {
        pending = null;
        continue;
      }
      // Без дієслова — не інструкція (підпис, «ЗАТВЕРДЖЕНО …», назва, «1) наявності …» у тексті нового закону),
      // якщо лише це не «1) пункт 4 переставити» — такий рядок має потрапити у звіт як нерозпізнаний, а не зникнути.
      // «У зв'язку з цим наступні абзаци перенумерувати» — теж: номери далі непевні.
      if (!VERB_RE.test(c) && !ELEM_START.test(c) && !LEAD_FREE.test(c) && !(RENUMBER_ALONE.test(c) && FREE_RENUMBER.test(c) && unreadRenumber(c, null))) {
        pending = null;
        continue;
      }
      let named = null; // елемент, названий після назви акта: «1. У Законі … (…) частину першу статті 5 доповнити …»
      let ownScope = null; // … а елемент перед назвою акта («1. У статті 5 Закону … (…) частину першу доповнити …») — область цієї зміни
      let headI = null; // розділ із «1. Розділи І ІІ Порядку …, після …»: область нижче переписано текстом, позначка loneI зникла б
      if (blockMark) {
        // «2. Підпункт 25 пункту 6 Положення …, затвердженого постановою … № 1068, викласти …» — інструкція з номером блоку
        // сама є новим блоком: акт і документ — з неї; не названо — акт із заголовка документа, а не з попереднього блоку.
        c = c.slice(blockMark[0].length);
        const vm0 = c.match(VERB_RE);
        const head = vm0 ? c.slice(0, vm0.index).trim() : '';
        const h = head ? parseHeader(head, quotes, codes, lastAct || docAct) : null;
        if (h?.act) {
          block = { act: h.act, attachment: h.attachment, scope: [] };
          lastAct = h.act;
          headI = h.scope.find((s) => s.loneI) || null;
          named = elementAfterAct(h, quotes);
          if (named && h.scopeRaw) named.list = null; // «У статтях 4 і 5 Закону … частину першу …» — чия це частина, не видно
          const before = h.scope.length ? `${toRef(h.scope)} ` : h.scopeRaw ? `${h.scopeRaw} ` : '';
          // «1. Розділ «Облік» Порядку …, доповнити пунктом 5»: розділ, названий заголовком, чи місце, якого не прочитано, — область цієї зміни (#279).
          const place = named?.list ? [] : headScope(h);
          const unnamed = place.some((x) => x.titled || x.unread);
          // «1. Пункт 3 розділу «Облік» Порядку …, виключити» — це сам елемент, а не область: його й називаємо.
          const whole = unnamed && /^(?:виключити|вилучити|викласти)$/iu.test(vm0[1]);
          // «У назві та пункті 1 постанови …»: прочитано лише пункт — місце називаємо цілком, щоб він не зник зі звіту.
          const lost = h.scopeRaw || [h.lost, h.scope.length ? toRef(h.scope).replace(/^\S+/u, (w) => LOCATIVE[w] || w) : ''].filter(Boolean).join(' ');
          const said = unnamed && place[0].unread && !place[0].annexes ? lost.replace(/^(\p{Lu})(?=\p{Ll})/u, (x) => x.toLowerCase()) : whole ? toRef(place) : null;
          if (named?.list || (unnamed && !said)) ownScope = named?.list ? h.scope : place;
          c = `${ownScope ? '' : said ? `${said} ` : before}${named ? `${named.text} ` : ''}${c.slice(vm0.index)}`;
        } else block = null;
        sub = null;
        body = c.replace(/[\s.;,]+$/u, '');
      }

      const act = block?.unknown ? null : block?.act || docAct;
      const base = {
        line,
        raw: (ownScope?.length ? `${toRef(ownScope)}: ` : '') + c.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`) + (open ? ` «${open.slice(0, 60)}…` : ''),
        act: actView(act),
        attachment: sub?.attachment || (block?.own ? block.attachment : block?.attachment || (!block || (block.act === docAct && !block.unknown) ? docAttachment : null)),
        ...(column ? { column } : {}),
        ...([...c.matchAll(/⟦(\d+)⟧/g)].some((m) => quotes.shared?.has(Number(m[1]))) ? { sharedQuote: true } : {}),
        // Маленькі цифри, які PDF відірвав від номерів у заголовках вище («12» / «3. У статті 166:»); цифри самої інструкції — наприкінці.
        ...(block?.digits?.length || sub?.digits.length ? { supDigitsAbove: [...(block?.digits || []), ...(sub?.digits || [])] } : {}),
        // Рядки заголовків над зміною — у них теж шукаємо сліди загубленої маленької цифри (tornAt).
        ...(block?.lines || sub ? { headLines: [...(block?.lines || []), ...(sub?.lines || [])] } : {}),
        // Числа, які прочитано як номери сторінок, — біля самої зміни й заголовків над нею (pageNumberNote); scope — елемент, названий у заголовку.
        ...(page || named?.page || block?.pages?.length || sub?.pages.length ? { pageNumbers: [...(block?.pages || []), ...(sub?.pages || []), ...[page, named?.page].filter(Boolean).map((d) => ({ d, scope: [] }))] } : {}),
        // Елемент названо лише після назви акта — чи не забуто статтю або пункт, у якому він лежить (unhosted).
        ...((named?.list && !ownScope?.length) || (!named && block?.afterAct) ? { afterAct: true } : {}),
        // Акт — той самий об'єкт, що й docAct (блок «1. У Порядку:», «У додатку 1 до Порядку:», «зазначеної постанови»): сумнів щодо
        // документа — і тут.
        ...(docUnsure && act && act === docAct ? { docUnsure } : {}),
        // Так само документ із заголовка документа змін, якого постанова не назвала (#172): назву звірить applyAll — один раз на документ
        // змін, а сумнів стосується всіх його змін (і до додатків).
        ...(docNameCheck && !docUnsure && act && act === docAct ? { docNameCheck } : {}),
      };
      // «… в такій редакції: «5. … на пасіці.». до першого обліку;», «… пишуть:“–”, а …» — за лапкою ще щось є, а зміни там не названо (#296).
      const over = open ? null : c.match(/^(.*(?:змісту|редакції)\s*:?\s*⟦\d+⟧)([^⟦]*)$/iu);
      const glued = over && /^[^\s.,:;)!?…⟦]/u.test(over[2]);
      if (over && /\p{L}{2}/u.test(over[2]) && !ACTS.test(over[2]) && (glued || /^[\s.,]+\p{Ll}/u.test(over[2]))) {
        c = over[1];
        body = body.replace(/(⟦\d+⟧)[^⟦]*$/u, '$1');
        Object.assign(base, { cutText: true, ...(glued ? {} : { rowAfter: over[2].replace(/^[\s.,]+/u, '') }) });
      }
      let scope = ownScope || (sub?.attachment ? sub.scope : compose(block ? block.scope : act === docAct ? docScope : [], sub?.scope)) || [];
      const fail = (status, reason) => {
        // Текст нового змісту нижче («… такого змісту:» у кінці) не повинен стати інструкціями, навіть якщо саму інструкцію
        // не розібрано: його забирає порожній приймач.
        pending = CONTENT_HEAD.test(c) && !open ? { contentRaw: [], sink: true } : null;
        // «… вважати …» нижче не стосується попередньої вставки: між ними — нерозібрана зміна.
        const unread = status === 'unrecognized' ? unreadRenumber(c, lastInsert?.parent || scope) : null;
        if (unread) unread.after = lastInsert?.n ?? null;
        // Між вставкою і перенумерацією — інша зміна («абзац другий пункту 6 викласти …»): чиї номери змінено, не видно.
        if (unread && lastInsert && out.at(-1)?.n !== lastInsert.n && !/\s(?:підпункту|пункту|частини|статті)\s/iu.test(c)) Object.assign(unread, { base: null, after: null });
        lastInsert = null;
        failedIn.set(out.length + 1, pathKey(scope));
        return add(base, { status, reason, op: null, ...(unread ? { renumberUnread: unread } : {}) });
      };
      body = plainWords(mistypedIn(body), open);
      if (UNSUPPORTED_RE.test(c)) {
        fail('unsupported', WHOLE_TEXT_REASON);
        continue;
      }
      // Позиції переліків-таблиць і новий затверджений документ: не перевіряються, але їхній текст нового змісту
      // (рядки в лапках нижче) не повинен стати «інструкціями» — його забирає порожній приймач.
      const unsupported = POSITION_RE.test(c)
        ? 'зміни позицій у переліках-таблицях не перевіряються автоматично'
        : NEW_DOC_RE.test(c)
          ? 'доповнення акта новим документом (порядком, положенням) не перевіряється автоматично'
          : null;
      if (unsupported) {
        fail('unsupported', unsupported);
        if (CONTENT_HEAD.test(c) || open || /такою\s+позицією|позиціями/iu.test(c)) pending = { contentRaw: [], sink: true };
        continue;
      }
      // «викласти в редакції, що додається» — і тоді, коли PDF розірвав ці слова між рядками (annexedNotes читає по рядку).
      if (act && ANNEXED_EDITION.test(c) && !open && !/⟦\d+⟧\s*[.;,]?\s*$/u.test(c)) {
        fail('unsupported', ANNEXED_EDITION_REASON).annexed = true;
        continue;
      }
      if (!act) {
        const conflict = docConflict && !block?.act && !block?.unknown
          ? `: у заголовку документа змін названо «${shortName(docConflict.head)}», а в постанові — «${shortName(docConflict.doc)}»; перевірте, до якого документа ці зміни`
          : '';
        fail('unrecognized', `не вдалося визначити, до якого акта зміна${conflict}`);
        continue;
      }
      if (named && !named.list) {
        fail('unrecognized', `не прочитано, у якому елементі ця зміна: «${shortName(named.shown)}»; перевірте вручну`);
        continue;
      }
      // Надрядкові номери загубилися: відновлюємо лише в «доповнити … N такого змісту» (стільки цифр, скільки нових номерів);
      // в інших інструкціях не знаємо, до якого номера цифра, — краще «не розпізнано», ніж перевірка не того елемента.
      if (sup && !(/(?:^|\s)доповнити\s/iu.test(body) && /такого\s+змісту/iu.test(body))) {
        // «3 частини статті 5 виключити» — число може належати тексту: показуємо його.
        base.raw = `${sup.join(' ')} ${base.raw}`;
        fail('unrecognized', LOST_SUP);
        continue;
      }
      // «Після абзацу шостого доповнити …» без пункту (paraHost): true — «не розпізнано» вже записано.
      const withoutHost = (num) => {
        const host = paraHost(base, scope);
        if (!host) return false;
        const x = fail('unrecognized', `${missingHost(host.at(-1).type)} належить ${num ? nameOf('subpara', num) : 'новий абзац'}: попередня зміна — ${toRef(host)}; якщо й ця там, допишіть це в текст змін і повторіть перевірку`);
        homeless.add(x.n);
        // «У зв'язку з цим абзаци сьомий – …» нижче — про цю зміну: «не перевірено», бо її не застосовано.
        if (/^виключити$|такого\s+змісту/iu.test(rest)) {
          lastInsert = { n: x.n, parent: null };
          x.maybeIn = host; // номери нижче в цьому пункті могли змінитися (unappliedInserts)
        }
        return true;
      };
      // Елемент під заголовком, якого не прочитано (unreadHead): true — «не розпізнано» вже записано.
      const underUnread = (...lists) => {
        const step = lists.flat().flatMap((x) => x || []).find((x) => x.unread);
        if (step) fail('unrecognized', `не прочитано заголовок вище «${shortName(step.unread)}» — де саме ця зміна, не визначено; перевірте вручну`);
        return Boolean(step);
      };

      // «підпункт «а» пункту 8», «у підпункті «г»» — літера в лапках є номером, а не словами.
      body = letterNums(body, quotes);
      // Перенумерація.
      // «… вважати відповідно абзацами …»; «відповідно» іноді пропускають — тоді далі має йти назва елемента («абзацами»).
      // Без назви елемента — «вважати четвертим – шостим».
      const ren = body.match(/\s[ув]важати,?\s+(відповідно,?\s+)?([\p{L}'-]+)/iu);
      if (ren && (ren[1] || isInstrumental(ren[2]) || isOrdinal(ren[2]))) {
        const r = parseRenumber(body);
        if (!r || r.error) {
          fail('unrecognized', r?.error || 'не вдалося розібрати перенумерацію');
          continue;
        }
        const parentScope = lastInsert?.parent || scope;
        // «абзаци … підпункту «б» вважати …» після зміни в підпункті «б» підпункту 2: той самий підпункт, лише названий коротше.
        const place = (x) => {
          const steps = compose(parentScope, x);
          const up = steps.slice(0, -1);
          const same = up.length && parentScope?.length > up.length && pathKey([up.at(-1)]) === pathKey([parentScope.at(-1)]) && !otherPlace(up, parentScope);
          return same ? [...parentScope, steps.at(-1)] : steps;
        };
        const from = r.from.map(place);
        if (underUnread(from)) continue;
        // «абзаци … пункту 5 вважати …, а абзаци … пункту 6 вважати …»: звірити можна лише одну перенумерацію — з однією попередньою зміною.
        const parts = new Map();
        for (const x of from) {
          const key = `${pathKey(x.slice(0, -1))}/${x.at(-1).type}`;
          if (!parts.has(key)) parts.set(key, { type: x.at(-1).type, base: x.slice(0, -1), min: null });
        }
        if (parts.size > 1) {
          const [first, ...more] = parts.values();
          const after = lastInsert?.n ?? null;
          lastInsert = null;
          pending = null;
          add(base, { status: 'unrecognized', op: null, reason: 'в одному реченні — нові номери різних елементів: сервер такого не звіряє, перевірте вручну', renumberUnread: { ...first, after, more } });
          continue;
        }
        const to = r.to.map(place);
        // Вищий елемент (розділ, частину), названий лише в самій перенумерації, наступні зміни можуть пропускати: «у пункті 6».
        // Якщо ж за областю це інший елемент (зміна вище — в пункті 6, а перенумеровано абзаци пункту 5), короткого номера немає.
        const plain = compose(parentScope, r.bare[0]);
        const extra = to[0].slice(0, -1).map((s) => pathKey([s])).filter((key) => !plain.slice(0, -1).some((p) => pathKey([p]) === key));
        const loose = pathKey(withoutSteps(to[0], extra)) === pathKey(plain) ? extra : [];
        add(base, {
          status: 'parsed',
          op: 'renumber',
          renumber: { from, to, after: lastInsert?.n ?? null, ...(loose.length ? { loose } : {}) },
          // «абзаци четвертий – шостий вважати …», а чиї це абзаци, не видно (зміну вище не прочитано): номери наступних змін непевні.
          ...(!parentScope?.length && r.from.some((x) => x.length === 1 && x[0].type === 'subpara') ? { renumberUnread: { type: 'subpara', base: null, min: leastNum([...from, ...to]) } } : {}),
        });
        pending = null;
        continue;
      }

      // «частину третю після першого речення доповнити реченням …» → «частину третю доповнити після речення першого …».
      body = body.replace(/^(.+?)\s+після\s+(\p{L}+)\s+речення\s+(доповнити\s)/iu, (m, a, ord, d) => (ordinalValue(ord) ? `${a} ${d}після речення ${ord} ` : m));
      // Елемент — слова перед першим дієсловом чи «слова …».
      const vm = body.match(VERB_RE);
      if (!vm) {
        fail('unrecognized', 'вид зміни не розпізнано');
        continue;
      }
      let targetText = body.slice(0, vm.index).trim();
      let rest = body.slice(vm.index).trim();
      if (wholeText && !targetText) {
        fail('unsupported', WHOLE_TEXT_REASON);
        continue;
      }
      // «пункт 2 постанови виключити» — елемент самої постанови, а не затвердженого нею документа.
      const own = targetText.match(/^(.+?)\s+(?:цієї\s+|зазначеної\s+)?(?:постанови|розпорядження)$/iu);
      if (own && ['resolution', 'kmu_order'].includes(act.kind) && /^(?:(?:у|в)\s+)?(?:під)?(?:пункт|абзац)/iu.test(own[1])) {
        targetText = own[1];
        base.attachment = null;
      }
      // «абзац третій пункту 16 Порядку …, затвердженого цією постановою, викласти …» — документ названо в самій інструкції.
      const inDoc = targetText.match(/^(.+?)\s+((\p{Lu}\p{L}+)\s.+?),\s*затверджен\p{L}*\s+(?:цією|зазначеною)\s+(?:постановою|розпорядженням),?$/u);
      if (inDoc && ATTACH_WORD.test(inDoc[3]) && ['resolution', 'kmu_order'].includes(act.kind)) {
        targetText = inDoc[1];
        base.attachment = { name: inDoc[2].replace(/⟦(\d+)⟧/gu, (m, k) => (quotes[Number(k)] == null ? m : `«${quotes[Number(k)]}»`)), word: inDoc[3].toLowerCase() };
      }
      // «пункт 3 додатку до Порядку доповнити …», «у пункті 2 додатка 1 до Положення» — елемент додатка до документа.
      const inAnnex = targetText.match(/^(.+?)\s+додатк[уа]\s*(?:№\s*)?(\d+(?:-\d+)?)?\s+до\s+(\p{L}+(?:\s+і\s+умов)?)$/iu);
      if (inAnnex && ATTACH_WORD.test(inAnnex[3].split(/\s+/)[0])) {
        targetText = inAnnex[1];
        base.attachment = annexOf(inAnnex[2], inAnnex[3]);
      } else if (/(?<!\p{L})додат(?:ка|ку)(?!\p{L})/iu.test(targetText) && (!scope.length || scope[0].annexes)) {
        // «пункт 2 додатка 1», «абзац дев'ятий додатка до цього Порядку» — додаток до того самого документа чи акта (#272).
        const near = splitOwn(targetText, act, base.attachment);
        if (near?.elements && near.attachment?.annex != null) {
          targetText = near.elements;
          base.attachment = near.attachment;
          scope = [];
        }
      }
      // «пункт 2 після підпункту 3 доповнити підпунктом такого змісту» → «доповнити після підпункту 3 підпунктом …».
      const afterEl = rest.match(/^після\s+((?:(?!слів|слова|цифр)\p{L}+\s+)[^⟦]*?)\s+доповнити\s+(.*)$/iu);
      if (afterEl && elemKind(afterEl[1].split(/\s+/)[0])) {
        let afterText = afterEl[1];
        // «Після абзацу двадцять першого пункт 42.2 статті 42 доповнити …» — елемент, який доповнюють, названо після «після …».
        if (!targetText) {
          const ws = afterText.split(/\s+/);
          const at = ws.findIndex((w, k) => k > 0 && accusativeEl(w, ws[k + 1]));
          if (at > 0) {
            targetText = ws.slice(at).join(' ');
            afterText = ws.slice(0, at).join(' ');
          }
        }
        rest = `доповнити після ${afterText} ${afterEl[2]}`;
      }
      let targets = [scope];
      let onlyPara = null; // «абзац одинадцятий викласти …»: у самій зміні названо лише абзац
      const bare = targetText ? bareKind(targetText) : null;
      // «назву статті викласти …», «у назві статті слова …» під «у статті 292:» — назва статті із заголовка.
      const bareHead = targetText.match(/^(?:(?:у|в)\s+)?назв\p{L}*\s+(статті|глави|розділу|підрозділу)$/iu);
      const wholeAct = /^доповнити\s/iu.test(rest) && targetText.match(/^(?:постанов|розпорядженн)\p{L}*$/iu);
      if (wholeAct) {
        // «постанову після пункту 1 доповнити новим пунктом 2 …» — те саме, що «доповнити постанову після пункту 1 …».
        base.attachment = null;
      } else if (bareHead) {
        const s = scopeUpTo(scope, elemKind(bareHead[1]));
        if (!s) {
          fail('unrecognized', `не названо номер елемента («${targetText}»)`);
          continue;
        }
        targets = [[...s, { type: 'heading', num: '' }]];
      } else if (bare) {
        // «пункт доповнити …», «у статті слова … замінити» під заголовком «у пункті 4:» — елемент із заголовка.
        const s = scopeUpTo(scope, bare);
        if (!s) {
          fail('unrecognized', `не названо номер елемента («${targetText}»)`);
          continue;
        }
        targets = [s];
      } else if (targetText) {
        const special = parseSpecialTargets(targetText);
        const p = special || parseTargets(targetText);
        if (!p.ok) {
          fail('unrecognized', `не вдалося визначити елемент: ${p.error}`);
          continue;
        }
        if (special) {
          // Назва чи частина самої постанови — не затвердженого документа з заголовка блоку; назва Порядку — того,
          // що в заголовку блоку, або (без нього) затвердженого документа з такою назвою.
          const { of, owner } = special.list[0][0];
          if (of === 'act') base.attachment = null;
          else if (!base.attachment) base.attachment = { name: owner, word: owner.toLowerCase().replace(/[^\p{L}']/gu, '') };
          targets = special.list;
        } else {
          targets = p.list.map((x) => Object.assign(headingOf(compose(scope, x)), { lostSup: x.lostSup }));
          onlyPara = p.list.find((x) => x[0]?.type === 'subpara' && x.slice(1).every((s) => s.type === 'sentence')) || null;
        }
        // «У назві та пункті 1 слова …» у постанові (розпорядженні): «назва» без статті чи глави — назва самої постанови
        // або затвердженого документа з заголовка блоку.
        if (['resolution', 'kmu_order'].includes(act?.kind)) {
          targets = targets.map((tg) => (tg.length === 1 && tg[0].type === 'heading' && !tg[0].num
            ? [base.attachment
              ? { type: 'title', num: '', of: 'attachment', owner: String(base.attachment.name || '').split(/\s+/)[0] }
              : { type: 'title', num: '', of: 'act', owner: act.kind === 'kmu_order' ? 'розпорядження' : 'постанови' }]
            : tg));
        }
      }
      // Для «доповнити … такого змісту» — нижче, коли видно, який елемент доповнюють.
      const inserting = /^доповнити\s/iu.test(rest) && /такого\s+змісту/iu.test(rest);
      if (!inserting && underUnread(targets)) continue;
      // «3) пункт 3 викласти …: «…»; / слова … замінити …» під «У розділі III:»: під тим самим «3)» уже названо пункт. Чи зміна в ньому, чи в
      // усьому розділі, не видно — не вгадуємо.
      // Нижчий елемент без вищого («підпункт 2 виключити») — теж; крапковий номер («підпункт 14.1.5») і назва розділу кажуть місце самі.
      const inIt = targetText ? targets[0]?.[scope.length] : null;
      const lower = RANK[inIt?.type] > RANK.point && inIt.type !== 'heading' && !/\./.test(inIt.num);
      const loose = scope.length && !mark && !blockMark && itemFrom && (!targetText || onlyPara || lower);
      const above = loose ? out.findLast((x) => x.n >= itemFrom && x.target?.length) : null;
      const gone = above?.op === 'renumber' || (above?.op === 'delete_element' && above.target.length === scope.length + 1); // пункту вже немає
      const step = above && !gone && above.target.length > scope.length
        && pathKey(above.target.slice(0, scope.length)) === pathKey(scope) ? above.target[scope.length] : null;
      // Зміну вище під тим самим номером не прочитано, а якийсь елемент у ній названо: «1) у пункті 3 позицію «Вулики» виключити;».
      const unread = loose && !above && RANK[scope.at(-1).type] < RANK.paragraph
        ? out.find((x) => x.n === itemFrom && !x.target?.length && x.status !== 'parsed' && /(?<!\p{L})(?:(?:під)?пункт|частин|статт|параграф)/iu.test(withoutQuoted(String(x.raw)))) : null;
      // type — який елемент вставляють: новий пункт стоїть поруч із названим, а підпункт, абзац чи речення можуть бути в ньому.
      const placeHidden = (type) => {
        // Вставку чи виключення не застосовано: номери нижче в тому самому пункті могли змінитися (unappliedInserts).
        const note = (x, host) => {
          if (!/^виключити$|такого\s+змісту/iu.test(rest)) return;
          lastInsert = { n: x.n, parent: null };
          if (host) x.maybeIn = host;
        };
        if (unread && (!type || RANK[type] > RANK.point)) {
          note(fail('unrecognized', 'не видно, де ця зміна: зміну вище під тим самим номером сервер не перевіряє, а в самій зміні вищого елемента не названо — допишіть його чи перевірте вручну'));
          return true;
        }
        const other = lower && !onlyPara && !(RANK[inIt.type] > RANK[step?.type]); // «підпункт 4 виключити» після «підпункт 3 …» — інший підпункт
        if (!step || other || !(RANK[step.type] >= RANK.paragraph && RANK[step.type] < RANK.subpara) || (type && type !== 'sentence' && !(RANK[type] > RANK[step.type]))) return false;
        const host = paraHost(base, scope) || above.target.slice(0, scope.length + 1);
        const x = fail('unrecognized', `не видно, де ця зміна: під тим самим номером вище названо ${toRef(above.target)}, а в самій зміні вищого елемента не названо — допишіть його чи перевірте вручну`);
        homeless.add(x.n);
        note(x, host);
        return true;
      };
      if (!inserting && placeHidden(null)) continue;
      if (onlyPara && withoutHost(onlyPara[0].num)) continue;
      const inLower = onlyPara && targets.every((tg) => tg.length > scope.length && tg.slice(scope.length).every((s) => ['subpara', 'sentence'].includes(s.type))) ? lowerHost(base, scope) : null;
      if (inLower) base.lower = inLower;
      // Елемент переліку з цифрою, яку PDF переніс із надрядкового номера («пункті 7 частини 1 другої статті 40»):
      // лише він — «не розпізнано», решта переліку перевіряється.
      if (targets.some((tg) => tg.lostSup)) {
        if (targets.every((tg) => tg.lostSup)) {
          fail('unrecognized', LOST_SUP);
          continue;
        }
        for (const tg of targets.filter((x) => x.lostSup)) add(base, { status: 'unrecognized', reason: `${toRef(tg)}: ${LOST_SUP}`, op: null, target: tg, targetRef: toRef(tg) });
        targets = targets.filter((tg) => !tg.lostSup);
      }

      // «Постановляючу частину постанови після пункту 1 доповнити новим пунктом 2 …» — пункти постановляючої частини —
      // це пункти самої постанови.
      if (/^доповнити\s/iu.test(rest) && targets.length === 1 && targets[0].length === 1 && targets[0][0].type === 'operative' && targets[0][0].of === 'act') {
        targets = [[]];
      }
      // Доповнення елементом.
      if (inserting) {
        let r = parseInsert(rest + (open ? ' ' : ''));
        if (!r || r.error) {
          fail('unrecognized', r?.error || 'не вдалося розібрати доповнення');
          continue;
        }
        if (targets.length !== 1) {
          fail('unrecognized', 'доповнення кількох елементів одразу не розбирається');
          continue;
        }
        if (sup) {
          if (sup.length !== r.nums.length || r.nums.some((x) => !/^\d+$/.test(x))) {
            fail('unrecognized', LOST_SUP);
            continue;
          }
          r.nums = r.nums.map((x, k) => `${x}-${sup[k]}`);
          r.supRestored = r.nums;
        } else if (new Set(r.nums).size !== r.nums.length) {
          // «доповнити пунктами 5 та 5» — надрядкові номери загубилися, а цифр на початку рядка немає.
          fail('unrecognized', LOST_SUP);
          continue;
        }
        let parent = compose(targets[0], r.parent);
        if (r.parentBare) {
          // «доповнити статтю реченням …» під «у статті 221:» — стаття з заголовка.
          parent = scopeUpTo(targets[0], r.parentBare);
          if (!parent) {
            fail('unrecognized', 'не названо номер елемента, який доповнюють');
            continue;
          }
        }
        if (bare || r.parentBare) {
          const top = sub?.attachment ? [] : compose(block ? block.scope : act === docAct ? docScope : [], null) || [];
          const chain = [top];
          for (let x = sub; x; x = x.parent) chain.push(compose(top, x.scope));
          const lowHost = lowerNamed(parent, bare ? scope : targets[0], r, chain, Boolean(targetText && !bare));
          if (lowHost) base.twoHosts = lowHost;
        }
        if (!targetText && !r.parent.length && !r.parentBare && !r.wholeAct && !(r.after?.length > 1) && placeHidden(r.type)) continue;
        const rank = RANK[r.type];
        const newStep = { type: r.type, num: r.nums[0] };
        if (r.type === 'sentence') {
          if (underUnread([parent])) continue;
          // «доповнити реченням …», «після першого речення доповнити реченням …» — нове речення в елементі.
          const a = r.after?.[r.after.length - 1];
          if (!parent.length || (r.after && (r.after.length !== 1 || a.type !== 'sentence'))) {
            fail('unrecognized', !parent.length ? 'не названо елемент, який доповнюють реченням' : 'не вдалося прочитати, після якого речення');
            continue;
          }
          const ins = add(base, {
            status: 'parsed',
            op: 'insert_sentence',
            target: parent,
            targetRef: toRef(parent),
            afterSentence: a ? Number(a.num) : null,
            contentRaw: r.contents.map((i) => quotes[i]),
          });
          if (open) ins.contentRaw.push(stripOuter(open));
          lastInsert = null;
          pending = ins;
          continue;
        }
        // «Після абзацу третього пункту 5 доповнити новим абзацом»: елемент, який доповнюють, названо лише в «після …» (#233). Новий абзац буває й
        // після пункту («після пункту 4 частини другої доповнити абзацом»); новий пункт після частини — чий він, не видно.
        const last = r.after?.at(-1);
        const unnamed = !targetText && !r.parent.length && !r.parentBare && !r.wholeAct;
        const inAfter = unnamed || wholeAct || r.wholeAct; // елемент — лише в «після …» (чи названо сам акт)
        const lone = !(r.after?.length > 1); // у «після …» — лише абзац чи пункт, без елемента, якому він належить
        if (!lone && (r.type === last.type || r.type === 'subpara')) {
          // «Статтю 7 після пункту 4 частини другої доповнити пунктом 4¹»: пункт — у частині другій, а не в кінці статті. Названо різні елементи: якщо
          // один — лише в заголовку вище, важить названий у самій зміні (як і для «у пункті 5 слова …»).
          const host = r.after.slice(0, -1);
          const joined = joinPlace(parent, host);
          const clash = otherPlace(parent, host) || (last.type === 'subpara' && pathKey([joined.at(-1)]) !== pathKey([host.at(-1)]));
          if (clash && !inAfter) {
            fail('unrecognized', `доповнюють ${toRef(parent)}, а місце вставки — ${toRef(r.after)}; перевірте вручну, куди вставити новий ${NOM[r.type]}`);
            continue;
          }
          parent = clash ? compose(parent, host) : joined;
          r = { ...r, after: [last] };
        } else if (!lone && inAfter && RANK[r.type] > RANK[last.type]) {
          fail('unrecognized', `не видно, який елемент доповнюють: новий ${NOM[r.type]} — після «${toRef(r.after)}»; перевірте вручну`);
          continue;
        }
        if (unnamed && r.type === 'subpara' && lone && (!last || last.type === 'subpara') && withoutHost(last?.num ?? r.nums[0])) continue;
        // «у пункті 4: …» з рядка вище + «доповнити новим пунктом 4¹» — пункт не вставляють у пункт: лишаємо лише вищі рівні.
        // Але «підпункт 73.3.1 доповнити підпунктом 10» — «10)» усередині крапкового підпункту: його лишаємо.
        if (rank != null) while (parent.length && (RANK[parent[parent.length - 1].type] ?? 0) >= rank && !inDotted(parent[parent.length - 1], newStep) && !unreadTitle(parent[parent.length - 1], newStep)) parent = parent.slice(0, -1);
        if (underUnread([parent])) continue;
        // «У розділах І V:», «після пункту 2 розділів І V»: «І» пропущено як сполучник, лишився розділ V, а це може бути й IV, і I з V.
        const vague = [...parent, ...(r.after || [])].find((s) => s.loneI || (headI && s.type === headI.type && s.num === headI.num));
        if (vague) {
          fail('unrecognized', `не видно, куди додавати новий елемент: окрема «І» біля «${vague.num}» — номер чи сполучник; перевірте вручну`);
          continue;
        }
        // «4 доповнити пунктом 5 …» після розриву сторінки: «4» — номер сторінки чи маленька цифра (пункт 5⁴) — вирішує applyAll за актом.
        // Номерів кілька («доповнити пунктами 13 та 14») — цифра може належати кожному: усі варіанти. У номері вже є маленька цифра — число лише
        // номер сторінки; чи стає на місце «а²» чи «II¹», applyAll не перевіряє (supAsk).
        const pageDigit = /^[1-9]\d?$/.test(page ?? '') && r.type !== 'subpara' && r.nums.length > 0;
        const variants = pageDigit ? r.nums.flatMap((n, k) => (/^\d+(?:\.\d+)*$/.test(n) ? [r.nums.map((x, j) => (j === k ? `${x}-${page}` : x))] : [])) : [];
        const supNums = variants.length ? variants : null;
        const supAsk = pageDigit && page.length === 1 && r.nums.some((n) => /^\p{L}+$/u.test(n));
        // «У Законі … (…) / 1 частину першу … доповнити пунктом 2», а пункт 2 уже є: 1 — номер сторінки чи новий пункт 2¹, не вгадуємо.
        const pageAsk = /^[1-9]$/.test(named?.page ?? '') && r.type !== 'subpara' && r.nums.length > 0;
        const inScope = r.type === 'subpara' && parent.length && pathKey(parent) === pathKey(scope) && (!r.after || (r.after.length === 1 && r.after[0].type === 'subpara'));
        const under = inScope ? lowerHost(base, scope) : null;
        const ins = add(base, {
          ...(under ? { lower: under } : {}),
          status: 'parsed',
          op: 'insert_element',
          target: parent,
          targetRef: parent.length ? toRef(parent) : null,
          insert: { type: r.type, nums: r.nums, count: r.count, after: r.after ? compose(parent, r.after) : null, ...(supNums ? { supNums } : {}), ...(supAsk ? { supAsk } : {}), ...(pageAsk ? { pageAsk } : {}), ...(r.supRestored ? { supRestored: [...r.supRestored] } : {}) },
          contentRaw: r.contents.map((i) => quotes[i]),
        });
        if (open) ins.contentRaw.push(stripOuter(open));
        lastInsert = { n: ins.n, parent };
        pending = ins;
        continue;
      }

      // Викласти в редакції.
      const rs = rest.match(/^викласти\s+(?:в|у)\s+(?:такій|новій)\s+редакції\s*:?\s*((?:⟦\d+⟧\s*[,;]?\s*)*)$/iu);
      if (rs) {
        if (!targetText) {
          if (base.attachment && !scope.length) {
            // «Порядок …, затверджений постановою …, викласти в такій редакції: «…»» — новий текст усього документа.
            // Не перевіряємо, але його пункти («1. …», «2. …») не повинні стати інструкціями: забираємо текст у лапках.
            fail('unsupported', 'нова редакція всього затвердженого документа не перевіряється автоматично');
            pending = { contentRaw: [...rs[1].matchAll(/⟦(\d+)⟧/g)].map((x) => quotes[Number(x[1])]) };
            if (open) pending.contentRaw.push(stripOuter(open));
            continue;
          }
          fail('unrecognized', 'не названо елемент, який викладають у новій редакції');
          continue;
        }
        // «вступну та постановляючу частини постанови викласти в такій редакції: «…»» — один текст на всі названі частини.
        if (targets.length > 1 && targets.every((t) => t.length === 1 && SPECIAL.has(t[0].type))) {
          const { of, owner } = targets[0][0];
          targets = [[{ type: 'parts', num: '', of, owner, parts: targets.map((t) => t[0].type) }]];
        }
        const group = targets.map((tg) => add(base, { status: 'parsed', op: 'restate', target: tg, targetRef: toRef(tg), contentRaw: [] }));
        const inline = [...rs[1].matchAll(/⟦(\d+)⟧/g)].map((x) => quotes[Number(x[1])]);
        if (open) inline.push(stripOuter(open));
        pending = { group, contentRaw: inline };
        group.forEach((g) => (g.contentGroup = pending));
        continue;
      }

      // «абзаци п'ятий і шостий замінити абзацом такого змісту: …»
      // «пункти 1–3 замінити пунктами 1 та 2 такого змісту (у такій редакції): …»; «речення друге замінити реченням …».
      // «замінити одним абзацом …», «замінити двома новими абзацами …» — скільки нових, сказано словом.
      const counted = rest.match(/^замінити\s+(?:(одним|однією|двома|трьома|чотирма)\s+)?(?:нов(?:им|ими|ою)\s+)?/iu);
      const newCount = counted?.[1] ? { о: 1, д: 2, т: 3, ч: 4 }[counted[1][0].toLowerCase()] : null;
      const rp = (counted ? `замінити ${rest.slice(counted[0].length)}` : rest).match(/^замінити\s+(\p{L}+)((?:\s+[^\s⟦]+)*?)\s+(?:такого\s+змісту|(?:у|в)\s+такій\s+редакції)\s*:?\s*((?:⟦\d+⟧\s*[,;]?\s*)*)$/iu);
      if (rp && isInstrumental(rp[1]) && targetText) {
        const contentRaw = [...rp[3].matchAll(/⟦(\d+)⟧/g)].map((x) => quotes[Number(x[1])]);
        if (elemKind(rp[1]) === 'sentence') {
          // Одне речення іншим — те саме, що «викласти речення в такій редакції».
          if (targets.length !== 1 || targets[0][targets[0].length - 1]?.type !== 'sentence') {
            fail('unrecognized', 'замінюють не одне речення — сервер такого не перевіряє');
            continue;
          }
          const ins = add(base, { status: 'parsed', op: 'restate', target: targets[0], targetRef: toRef(targets[0]), contentRaw });
          if (open) ins.contentRaw.push(stripOuter(open));
          lastInsert = null;
          pending = ins;
          continue;
        }
        let newNums = [];
        if (rp[2].trim()) {
          const p = parseTargets(`${NOM[elemKind(rp[1])]} ${rp[2].trim()}`);
          if (!p.ok || p.list.some((x) => x.length !== 1)) {
            fail('unrecognized', p.error || 'не вдалося прочитати номери нових елементів');
            continue;
          }
          newNums = p.list.map((x) => x[0].num);
        }
        const ins = add(base, {
          status: 'parsed',
          op: 'replace_elements',
          target: targets[0],
          targets,
          targetRef: targets.map(toRef).join('; '),
          newType: elemKind(rp[1]),
          newNums,
          count: newNums.length || newCount || (/(ами|ями)$/i.test(rp[1]) ? 0 : 1),
          contentRaw,
        });
        if (open) ins.contentRaw.push(stripOuter(open));
        // Перенумерацію після заміни абзаців («абзаци другий і третій замінити одним абзацом») чи нумерованих елементів («пункти 1–3
        // замінити пунктами 1 та 2») звіряє checkRenumber.
        lastInsert = ins.newType === 'subpara' || newNums.length ? { n: ins.n, parent: targets[0].slice(0, -1) } : null;
        pending = ins;
        continue;
      }

      // Виключити елемент.
      if (/^виключити$/iu.test(rest)) {
        if (!targetText) {
          fail('unrecognized', 'не названо елемент, який виключають');
          continue;
        }
        // «абзаци другий і третій виключити» — batch: одна фраза, перенумерація після неї рахує з усіма.
        const batch = targets.length > 1 ? out.length + 1 : null;
        for (const tg of targets) {
          const ins = add(base, { status: 'parsed', op: 'delete_element', target: tg, targetRef: toRef(tg), ...(batch ? { batch } : {}) });
          lastInsert = { n: ins.n, parent: tg.slice(0, -1) };
        }
        pending = null;
        continue;
      }

      // Операції зі словами; кілька підряд: «після слів «А» доповнити словами «Б», а після слів «В» доповнити словами «Г»».
      const parsed = wordOps(rest)?.map(({ name, args }) => ({ name, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, quotes[Number(v)]])) }));
      if (!parsed || !targets[0].length) {
        fail('unrecognized', !parsed ? 'вид зміни не розпізнано' : 'не названо елемент, у якому змінюються слова');
        continue;
      }
      const spread = targets.length > 1 && parsed.length > 1 ? out.length + 1 : null; // кілька слів у кількох елементах — одна фраза
      for (const tg of targets) for (const op of untangle(parsed)) add(base, { ...(spread && { spread }), status: 'parsed', op: op.name, target: tg, targetRef: toRef(tg), words: op.args });
      pending = null;
    }
    // Відкритий текст нового змісту триває в наступних рядках.
    const last = clauses[clauses.length - 1];
    // Спершу — за балансом лапок: рядок, де закривається лапка нового змісту (вкладені «Про …» не рахуються).
    // Так текст забирається й тоді, коли саму інструкцію не розпізнано: інакше кожен його рядок став би «інструкцією».
    const close = last?.open ? findClose(lines, li, last.open, marks) : null;
    const openAt = last?.open ? at + t.length - last.open.length : 0;
    const endOf = (k) => lines[k].at + lines[k].t.trimEnd().length;
    if (last?.open) keepText(stripOuter(last.open), openAt, at + t.length);
    if (close) {
      const target = pending || { contentRaw: [] };
      const first = target.contentRaw.pop() ?? stripOuter(last.open);
      let body = close.col < 0 ? last.open : first;
      for (let j = li + 1; j < close.line; j++) body += `\n${lines[j].t.trim()}`;
      const cl = lines[close.line];
      if (close.col < 0) {
        if (close.until != null) {
          target.endUnsure = true;
          doubtTo = Math.max(doubtTo, close.until);
        }
        doubt(target, `«${body}`, close.line - 1);
        target.contentRaw.push(keepText(cutText(body), openAt, close.line - 1 > li ? endOf(close.line - 1) : at + t.length));
        li = close.line - 1;
        continue;
      }
      const lead = cl.t.length - cl.t.trimStart().length;
      body += `\n${cl.t.trim().slice(0, close.col)}`;
      target.contentRaw.push(keepText(body.replace(/\s+$/u, ''), openAt, cl.at + lead + close.col));
      // Після закривної лапки в тому самому рядку може йти наступна інструкція («…». 2) пункт 5 виключити;).
      const rest = cl.t.trim().slice(close.col + 1);
      const restTrim = rest.replace(/^[\s.;,]+/u, '');
      if (restTrim) {
        lines[close.line] = { t: restTrim, at: cl.at + lead + close.col + 1 + (rest.length - restTrim.length) };
        li = close.line - 1;
      } else li = close.line;
      continue;
    }
    if (last?.open && pending) {
      let j = li;
      const target = pending;
      let body = target.contentRaw.pop() || '';
      const from = j;
      if (CLOSES_LINE.test(last.open.trim())) body = cutText(last.open);
      else {
        const stops = (k) => sinkStops(target, lines[k].t) || BLOCK_HEAD.test(lines[k].t.trim()) || nextChangeAt(lines, k, body);
        while (j + 1 < lines.length && !CLOSES_LINE.test(lines[j + 1].t.trim()) && !stops(j + 1)) body += `\n${lines[++j].t.trim()}`;
        if (j + 1 < lines.length && !stops(j + 1)) body += `\n${stripOuter(lines[++j].t.trim())}`;
      }
      doubt(target, [`«${last.open}`, ...lines.slice(from + 1, j + 1).map((l) => l.t.trim())].join('\n'), j);
      target.contentRaw.push(keepText(body, openAt, j > li ? endOf(j) : at + t.length));
      li = j;
    }
  }

  // Тексти нового змісту → до кожної інструкції; «викласти» кількох елементів — по тексту на кожен.
  for (const ins of out) {
    // «1 у пункті 3:», а далі «у пункті 23:» — число біля пункту 3 не стосується змін до пункту 23. Воно може бути цифрою будь-якого елемента із
    // заголовка («3 в абзаці першому пункту 5:» — 5³), крім абзаців і речень: їх називають словами.
    if (ins.pageNumbers) {
      const named = [ins.target, ...(ins.targets || []), ins.insert?.after, ...(ins.renumber?.from || [])].filter((x) => x?.length);
      const has = (steps, s) => steps.some((x) => pathKey([x]) === pathKey([s]));
      const numbered = (scope) => scope.filter((s) => !['subpara', 'sentence', 'heading'].includes(s.type));
      ins.pageNumbers = ins.pageNumbers.filter(({ scope }) => !named.length || !numbered(scope).length || named.some((steps) => numbered(scope).some((s) => has(steps, s)))).map((x) => x.d);
      if (!ins.pageNumbers.length) delete ins.pageNumbers;
    }
    if (ins.contentGroup) {
      const grp = ins.contentGroup;
      const idx = grp.group.indexOf(ins);
      // «частини другу та третю викласти в такій редакції: «2. … 3. …»» — один текст у лапках на кілька елементів.
      if (grp.contentRaw.length === 1 && grp.group.length > 1 && !grp.split) {
        grp.split = true;
        const parents = grp.group.map((g) => JSON.stringify(g.target.slice(0, -1)));
        const parentStep = new Set(parents).size === 1 ? grp.group[0].target[grp.group[0].target.length - 2] : null;
        const nums = grp.group.map((g) => g.target[g.target.length - 1]?.num);
        const parts = splitByNumbers(grp.contentRaw[0], nums, parentStep?.num ?? null) || splitByMarks(grp.contentRaw[0], grp.group.map((g) => g.target.at(-1)));
        // Текст не ділиться: який абзац до якого елемента належить, не видно (#289).
        if (!parts && !sameForEach(grp.group, grp.contentRaw[0])) grp.shared = grp.group.map((g) => g.target);
        if (parts) {
          grp.contentRaw = parts;
          if (parts.intro) grp.group[0].contentIntro = parts.intro;
        }
      }
      const texts = grp.contentRaw;
      if (texts.length === grp.group.length) ins.content = [texts[idx]];
      else if (texts.length === 1) ins.content = [texts[0]];
      else {
        ins.status = 'unrecognized';
        ins.reason = texts.length ? `текстів нового змісту (${texts.length}) не стільки, скільки елементів (${grp.group.length})` : 'немає тексту нової редакції';
      }
      if (grp.endUnsure) ins.endUnsure = grp.endUnsure === 'never' ? 'never' : true;
      if (grp.rowAfter) ins.rowAfter = grp.rowAfter;
      if (grp.noAct) ins.noAct = true;
      if (grp.pastRow) ins.pastRow = grp.pastRow;
      if (grp.shared) ins.sharedText = grp.shared;
      if (grp.hidden) Object.assign(ins, { hidden: grp.hidden, hiddenMore: grp.hiddenMore });
      delete ins.contentGroup;
      delete ins.contentRaw;
    } else if (ins.contentRaw) {
      ins.content = ins.contentRaw;
      delete ins.contentRaw;
      if (ins.op === 'replace_elements' && !ins.count) {
        // «замінити абзацами такого змісту: «…»» — скільки їх, не сказано: рядки одного тексту (PDF міг і розірвати, і зшити їх — checkRenumber).
        const rows = ins.newType === 'subpara' && ins.content.length === 1 ? ins.content[0].split('\n').filter((x) => x.trim()).length : 0;
        ins.count = rows || ins.content.length;
        if (rows) ins.countUnsure = true;
      }
      if (['insert_element', 'replace_elements', 'insert_sentence'].includes(ins.op) && !ins.content.length) {
        ins.status = 'unrecognized';
        ins.reason = 'немає тексту нового елемента';
      }
      if (ins.op === 'insert_element') nameNew(ins);
    }
    // Новий текст закрито, а далі в ньому ще одна зміна («…»; (дописка) 2) пункт 5 викласти …»): де він кінчається, не видно.
    if (ins.status === 'parsed' && ins.content?.some(swallows)) {
      ins.status = 'unrecognized';
      ins.reason = 'не видно, де закінчується новий текст: після закритих лапок у ньому є ще одна зміна — перевірте вручну';
    }
    // Рядок усередині лапок схожий на наступну зміну, а лапку закрито аж за ним («1) …; 2) пункт 7 договору виключити; 3) …»;»).
    if (ins.status === 'parsed' && ins.inText) {
      ins.status = 'unrecognized';
      ins.reason = 'можливо, це рядок нового тексту вище, а не окрема зміна: лапку того тексту закрито нижче — перевірте вручну';
    }
    if (ins.status === 'parsed' && ins.lostHead) {
      ins.status = 'unrecognized';
      ins.reason = 'не видно, де ця зміна: заголовок над нею, мабуть, лишився в новому тексті вище — перевірте вручну';
    }
    if (ins.status === 'parsed' && ins.endUnsure) {
      ins.status = 'unrecognized';
      ins.reason = ins.endUnsure === 'open'
        ? 'не видно, де закінчується новий текст: лапок у ньому відкрито більше, ніж закрито, а нижче є ще рядок — перевірте вручну, чи він належить до цього тексту'
        : ins.endUnsure === 'never' ? `не видно, де закінчується новий текст: лапку не закрито до кінця проєкту, тож чи належать до нього рядки від «${snippetOf(ins.pastRow)}» і далі — перевірте вручну`
        : ins.pastRow ? `не видно, де закінчується новий текст: лапку не закрито, а нижче стоїть рядок «${snippetOf(ins.pastRow)}», який до нього, мабуть, не належить — перевірте вручну`
        : ins.noAct && ins.hidden ? `не видно, де закінчується новий текст: лапку закрито, а нижче стоїть ще рядок «${snippetOf(ins.hidden)}», який на окрему зміну не схожий — перевірте вручну`
        : `не видно, де закінчується новий текст: рядок у ньому схожий на наступну зміну${ins.hidden ? ` («${ins.hidden.length > 80 ? `${ins.hidden.slice(0, 79)}…` : ins.hidden}»${ins.hiddenMore ? ` і ще ${ins.hiddenMore} нижче` : ''}), окремо ${ins.hiddenMore ? 'їх' : 'її'} не перевірено` : ''} — перевірте вручну`;
    }
  }
  // PDF ставить надрядковий номер окремим рядком над інструкцією: «1» / «8. В абзаці шостому … пункту 48 …» (пункт 48¹).
  // Лише підказка для supRetry і supNote, коли загублений номер можна відновити кількома способами.
  for (const ins of out) {
    // Число рядком вище беремо й після порожнього рядка (хоч то може бути номер сторінки): воно лише вибирає з варіантів, які є в акті, а
    // «можна застосувати» змінює на «перевірте номер» (bareSupNote) — теж лише коли в акті є стаття з такою маленькою цифрою.
    const above = String(srcLines[ins.line - 2] ?? '').trim();
    const digits = [...new Set([...tornDigits(srcLines, ins.line), ...(/^[1-9]\d?$/.test(above) ? [above] : [])])];
    if (digits.length) ins.supDigits = digits;
    const torn = [...(ins.headLines || []).flatMap((k) => tornAt(srcLines, k, true)), ...tornAt(srcLines, ins.line)];
    if (torn.length) ins.torn = torn;
    delete ins.headLines;
    if (ins.content && (ins.rowAfter || cutAtQuote(ins, srcLines))) ins.cutText = true;
    delete ins.textsSeen;
    // «1» / «7. У статті 7 :» — на місці маленької цифри лишився проміжок перед двокрапкою (стаття 7¹): bareSupNote.
    const nums = new Set((ins.target || []).map((s) => String(s.num)));
    for (let k = ins.line - 1; ins.supDigitsAbove?.length && k > 0 && k > ins.line - 400; k--) {
      const gap = String(srcLines[k - 1]).match(/^\s*(?:\d+[.)]\s*)?[УуВв]\s[^«»"“”]{0,80}?\p{L}\s+(\d+)\s+:\s*$/u);
      if (!gap) continue;
      ins.supGap = nums.has(gap[1]) && tornDigits(srcLines, k).some((d) => ins.supDigitsAbove.includes(d));
      break;
    }
  }
  const reread = markForeign(out, { src, texts, rows, map, lineOf, read });
  annexedNotes(out, srcLines, { codes, docAct });
  dropNotChanges(out, srcLines);
  if (missed) missedNotes(out, src);
  return { instructions: out, docAct: actView(docAct), reread };
}

/**
 * Чужі рядки в новому тексті (foreignRows): ins.skipped — що з нього пропущено, ins.foreign — про які рядки не видно, чи вони його. Повертає, як читати
 * рядки наступного разу (prepareText), якщо зараз їх прочитано інакше, або null.
 */
function markForeign(out, { src, texts, rows, map, lineOf, read }) {
  const rowAt = (pos) => {
    const p = map[Math.max(0, Math.min(pos, map.length - 1))] ?? 0;
    let lo = 0;
    for (let hi = rows.length - 1; lo < hi;) {
      const mid = (lo + hi + 1) >> 1;
      if (rows[mid].s <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const next = { page: new Set(read.page), own: new Set(read.own), strip: new Map(read.strip) };
  texts.sort((a, b) => a.from - b.from || a.to - b.to);
  let signs = null;
  let changed = false;
  for (const ins of out) {
    const fresh = ins.content?.length ? ins.content : [ins.words?.new].filter(Boolean);
    if (ins.status !== 'parsed' || !fresh.length) continue;
    const near = texts.slice(firstFrom(texts, lineOf, ins.line)).slice(0, 24 + fresh.length);
    for (const c of fresh) {
      const own = near.find((x) => x.text === c) || near.find((x) => x.text.includes(c));
      if (!own) continue;
      const [from, to] = [rowAt(own.from), rowAt(own.to - 1)];
      signs ||= rowSigns(rows);
      const found = foreignRows(rows, signs, from, to, map[own.from] ?? 0, (map[own.to - 1] ?? 0) + 1, (ins.insert?.nums || []).map(String));
      // Ще раз розбираємо, лише якщо рядок зараз прочитано інакше (rows[k].gone — його вже пропущено).
      changed ||= found.page.some((k) => !rows[k].gone) || found.own.some((k) => rows[k].gone) || [...found.strip.keys()].some((k) => !next.strip.has(k));
      for (const k of found.page) next.page.add(k);
      for (const k of found.own) next.own.add(k);
      for (const [k, n] of found.strip) next.strip.set(k, n);
      if (found.skipped.length) ins.skipped = [...new Set([...(ins.skipped || []), ...found.skipped])];
      // «… щодня» / «Міністр Тест ТЕСТЕНКО»: без крапки PDF зшив підпис із текстом, а лапку не закрито.
      const last = (map[own.to - 1] ?? 0) + 1;
      const past = quoteOpen(src.slice(map[own.from] ?? 0, last), src.slice(last, last + 7))
        ? rows.slice(from + 1, to + 1).find((r) => [PAST_TEXT, SIGNATURE, DRAFT_END].some((x) => x.test(r.text.trim()))) : null;
      if (past) found.doubts.push(`лапку не закрито, а рядок «${snippetOf(past.text.trim())}» (рядок ${past.line}) схожий на підпис, гриф чи кінець проєкту`);
      if (found.doubts.length) ins.foreign = [...new Set([...(ins.foreign || []), ...found.doubts])];
    }
  }
  return changed ? next : null;
}
/** Чи не закрито лапку нового тексту body (з нею чи без неї; іноді — і з закривною); after — що стоїть одразу за ним. */
function quoteOpen(body, after) {
  if (/^[\s.;,]*[»”"“]/u.test(after) || /[»”"“][\s.;,]*$/u.test(body)) return false;
  return quoteBalance(body, 1, /^\s*[«„“"]/u.test(body) ? body.search(/\S/u) + 1 : 0).at < 0;
}
/** Перший новий текст не вище рядка line (texts — за порядком у проєкті). */
function firstFrom(texts, lineOf, line) {
  let lo = 0;
  for (let hi = texts.length; lo < hi;) {
    const mid = (lo + hi) >> 1;
    if (lineOf(texts[mid].from) < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export const OP_LABEL = {
  replace_words: 'замінити слова',
  delete_words: 'виключити слова',
  insert_after_words: 'після слів доповнити словами',
  append_words: 'доповнити словами',
  restate: 'викласти в новій редакції',
  replace_elements: 'замінити елементи',
  insert_element: 'доповнити елементом',
  insert_sentence: 'доповнити реченням',
  delete_element: 'виключити елемент',
  renumber: 'перенумерувати',
};

// ─── Застосування інструкцій до офіційного тексту (крок 2) ────────────────

export const STATUS_LABEL = {
  ok: 'можна застосувати',
  no_element: 'немає такого елемента',
  no_words: 'немає таких слів',
  many_words: 'слова трапляються кілька разів — уточнити',
  numbering: 'нумерація не узгоджена',
  check_element: 'перевірте, чи це той елемент',
  unrecognized: 'не розпізнано',
  unsupported: 'не перевіряється автоматично',
};

const SUP_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
// Латинські літери, що виглядають як кириличні: у тексті з PDF «MBC» замість «МВС». Для порівняння — однаково з обох боків.
const HOMO_LAT = 'ABCEHIKMOPTXaceiopxy';
const HOMO_CYR = 'АВСЕНІКМОРТХасеіорху';
/** Елемент до стількох слів — «викласти» може повністю змінити текст, схожість не перевіряємо. */
const SHORT_ELEMENT_WORDS = 8;

/**
 * Текст для пошуку слів: лапки → ", апострофи → ', тире → -, пробіли (зокрема нерозривні й переноси рядків) → один пробіл,
 * надрядкові цифри → звичайні, дефіс між цифрами прибрано («26-5», «26⁵» і злите «265» збігаються).
 * @returns {{t: string, map: number[]}} map[i] — позиція i-го символу у вихідному рядку
 */
// Число з пробілами між розрядами, яке не сплутати з двома числами поруч: щонайменше дві групи («1 250 000») або дробова
// частина («12 500,50»). «пункт 2 100 гривень» не є числом 2100.
const GROUPED_NUMBER = /(?<![\d,])\d{1,3}(?:[  ]\d{3}){2,}(?:,\d+)?(?![\d ]\d)|(?<![\d,])\d{1,3}(?:[  ]\d{3})+,\d+/gu;
// У словах, які замінюють («цифри «12 345» замінити …»), і одна група розрядів — це число: в акті воно буває записане
// без пробілу («12345»). Лише для слів, а не для тексту акта, де «пункт 2 100 гривень» — не число 2100.
const SPACED_NUMBER = /(?<![\d,])\d{1,3}(?:[  ]\d{3})+(?:,\d+)?(?![\d ]\d)/gu;
export function normalizeForMatch(s, { loose = false, words = false } = {}) {
  const src = String(s ?? '');
  const out = [];
  const map = [];
  const grouped = loose ? [...src.matchAll(words ? SPACED_NUMBER : GROUPED_NUMBER)].map((m) => [m.index, m.index + m[0].length]) : [];
  const inGrouped = (i) => grouped.some(([a, b]) => i > a && i < b);
  for (let i = 0; i < src.length; i++) {
    let c = src[i];
    const sup = SUP_DIGITS.indexOf(c);
    if (sup >= 0) c = String(sup);
    else if ('’ʼ`´‘'.includes(c)) c = "'";
    else if ('«»„“”‟"'.includes(c)) c = '"';
    else if ('–—‐‑―⁻'.includes(c)) c = '-';
    else if (c === '­') continue;
    else if (HOMO_LAT.includes(c)) c = HOMO_CYR[HOMO_LAT.indexOf(c)];
    else if (/\s/u.test(c)) {
      if (!out.length || out[out.length - 1] === ' ' || out[out.length - 1] === '(') continue;
      // PDF ставить пробіл перед розділовим знаком: «порядків , затверджених» = «порядків, затверджених».
      let j = i + 1;
      while (j < src.length && /\s/u.test(src[j])) j++;
      if (/[,.;:)]/.test(src[j] || '')) continue;
      // «пунктами 1– 3», «1 -3» (PDF) = «1-3»: пробіл біля тире між цифрами не має значення.
      const DASH = '-–—‐‑―⁻';
      const prev = out[out.length - 1];
      if (prev === '-' && /\d/.test(out[out.length - 2] || '') && /\d/.test(src[j] || '')) continue;
      if (/\d/.test(prev) && DASH.includes(src[j] || 'x')) {
        let k = j + 1;
        while (k < src.length && /\s/u.test(src[k])) k++;
        if (/\d/.test(src[k] || '')) continue;
      }
      // loose: «ім ’ я», «п' ять» (PDF) = «ім’я», «п’ять» — пробіли біля апострофа між літерами не важать (лише друга
      // спроба пошуку слів, щоб не зачепити одинарні лапки).
      // loose: «1 250 000,50» = «1250000,50» — пробіли між розрядами числа не важать (друга спроба пошуку слів).
      if (loose && inGrouped(i)) continue;
      const APOS = "'’ʼ`´‘";
      if (loose && prev === "'" && /\p{L}/u.test(out[out.length - 2] || '') && /\p{L}/u.test(src[j] || '')) continue;
      if (loose && /\p{L}/u.test(prev) && APOS.includes(src[j] || 'x')) {
        let k = j + 1;
        while (k < src.length && /\s/u.test(src[k])) k++;
        if (/\p{L}/u.test(src[k] || '')) continue;
      }
      // loose: «Господарсько- фінансовим», «Господарсько - фінансовим» (PDF) = «Господарсько-фінансовим» — пробіли біля
      // дефіса чи тире між літерами не важать. Лише як друга спроба пошуку слів (findWords).
      if (loose && prev === '-' && /\p{L}/u.test(out[out.length - 2] || '') && /\p{L}/u.test(src[j] || '')) continue;
      if (loose && /\p{L}/u.test(prev) && DASH.includes(src[j] || 'x')) {
        let k = j + 1;
        while (k < src.length && /\s/u.test(src[k])) k++;
        if (/\p{L}/u.test(src[k] || '')) continue;
      }
      c = ' ';
    }
    out.push(c);
    map.push(i);
  }
  const t = [];
  const m = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '-' && /\d/.test(out[i - 1] || '') && /\d/.test(out[i + 1] || '')) continue;
    t.push(out[i]);
    m.push(map[i]);
  }
  while (t.length && t[t.length - 1] === ' ') {
    t.pop();
    m.pop();
  }
  return { t: t.join(''), map: m };
}

const isWordCh = (c) => c != null && /[\p{L}\d']/u.test(c);

// Проміжок номерів (#282): «статтях 218 - 221», «статей 41-1 – 41-4». Поруч немає іншого числа, розрядів («1 100», «300 000»), дробу чи номера з рисками
// («1178-2022-п»). Чи це справді проміжок, а не номер із маленькою цифрою («5-10» = 5¹⁰), вирішує isRange.
const RANGE_SP = '[ \\u00a0\\u202f]';
const RANGE_DASH = '[-–—‐‑―]';
const NUMBER_RANGE = new RegExp(
  `(?<![\\p{L}\\d'])(?<!\\d[.,/])(?<!\\d${RANGE_SP})(?<!${RANGE_DASH}\\s{0,3})(\\d{1,6})(?:${RANGE_DASH}(\\d{1,3}))?(${RANGE_SP}{0,3})(${RANGE_DASH})(${RANGE_SP}{0,3})(\\d{1,6})(?:${RANGE_DASH}(\\d{1,3}))?`
  + `(?![\\p{L}\\d'])(?![.,/]\\d)(?!${RANGE_SP}\\d{3}(?!\\d))(?!${RANGE_DASH}\\p{L})(?!\\s{0,3}${RANGE_DASH}\\s{0,3}\\d)`, 'gu');
const ONE_ELEMENT_BEFORE = /(?<!\p{L})(?:статт(?:я|ю|ею)|(?:під)?пункт(?:у|ом|і)?|частин(?:а|у|ою|і)|абзац(?:у|ом|і)?|(?:під)?розділ(?:у|ом|і)?|позиці(?:я|ю|єю)|глав(?:а|у|ою|і)|параграф(?:у|ом|і)?|додат(?:ок|ку|ком))\s*$/iu;
// «Статті 5 - 10», «ст. 5 - 10» — і «у статті 5¹⁰», і «статті з п'ятої по десяту»: однина чи множина, не видно.
const MAYBE_ONE_BEFORE = /(?<!\p{L})(?:статті|частини|глави|позиції|(?:ст|ч|п|пп|підп|абз|гл|розд|дод)\.?)\s*$/iu;
const MANY_ELEMENTS_BEFORE = /(?<!\p{L})(?:стат(?:ей|тям|тями|тях)|(?:під)?пункт(?:и|ів|ам|ами|ах)|частин(?:ам|ами|ах)?|абзац(?:и|ів|ам|ами|ах)|(?:під)?розділ(?:и|ів|ам|ами|ах)|глав(?:ам|ами|ах)?|параграф(?:и|ів|ам|ами|ах)|додатк(?:и|ів|ам|ами|ах))\s*$/iu;
/** Чи є збіг NUMBER_RANGE безсумнівним проміжком; не видно — false (сервер скаже «не розпізнано», а не вгадуватиме). */
function isRange(m) {
  const [whole, a, aSup, left, , right, b, bSup] = m;
  const before = m.input.slice(Math.max(0, m.index - 30), m.index);
  if (/^0\d/.test(a) || /^0\d/.test(b) || ONE_ELEMENT_BEFORE.test(before)) return false;
  if (Number(a) > Number(b) || (Number(a) === Number(b) && Number(aSup || 0) >= Number(bSup || 0))) return false;
  // «№ 45-2021», «ДСТУ 218-2021» — номер документа.
  if (/(?:№|(?<!\p{L})N|\p{Lu}{2,})\s*$/u.test(before)) return false;
  // «218-221», «2021-2025» — маленька цифра такою довгою не буває.
  const long = !aSup && !bSup && a.length === b.length && b.length >= 3;
  if (long) return true;
  if (left && right) return Boolean(aSup || bSup) || !MAYBE_ONE_BEFORE.test(before);
  // «41-1–41-4» без пробілів: де тут риска проміжку, не видно.
  if (aSup || bSup) return false;
  // «Пунктами 1-4» — у множині, а номер один, тож це проміжок; «статтях 5-10 і 12» — може бути й 5¹⁰.
  if (!MANY_ELEMENTS_BEFORE.test(before)) return false;
  // Ще один номер до кінця речення («у пунктах 1-2 частини першої та 3 частини другої», «1-2, а також 5»): множина може бути через нього.
  // Кінець речення — крапка після цілого слова, а не після скорочення («р. N 376», «м. Києва»).
  const rest = m.input.slice(m.index + whole.length, m.index + whole.length + 600).split(/\n|(?:^\s*|(?<=\p{L}{5}[)»"”]?))[.!?](?=\s+\p{Lu}|\s*$)/u, 1)[0].replace(/\((?:[^()]|\([^()]*\))*\)/gu, ' ').split(')', 1)[0];
  return !/(?:[,;/]|(?<!\p{L})(?:і|й|та|або|чи|також))\s*\d/u.test(rest);
}
/** Текст, у якому риску безсумнівних проміжків замінено знаком \u0001 (та сама довжина); проміжків немає — null. */
function splitRanges(text) {
  const src = String(text ?? '');
  let out = src;
  for (const m of src.matchAll(NUMBER_RANGE)) {
    if (!isRange(m)) continue;
    const at = m.index + m[1].length + (m[2] ? m[2].length + 1 : 0) + m[3].length;
    out = `${out.slice(0, at)}\u0001${out.slice(at + 1)}`;
  }
  return out === src ? null : out;
}

/** Число, яке слова називають, стоїть у тексті ще й із маленькою цифрою («310-313, 313-2» для «313»; у базі буває й злито, «313, 3132», — лише в переліку номерів) → «313-2»; ні — null. */
function indexedTwin(text, words) {
  const src = splitRanges(text) ?? String(text ?? '');
  for (const [n] of String(words ?? '').matchAll(/(?<![\d-])\d+(?![\d-])/gu)) {
    const m = src.match(new RegExp(`(?<![\\d.,-])${n}(?:${RANGE_DASH}\\d{1,2}(?!\\d)|[${SUP_DIGITS}]+)`, 'u'))
      || (n.length > 1 && src.match(new RegExp(`(?<=(?:[,;]|\\s(?:і|й|та|або))\\s{0,3})${n}\\d{1,2}(?![.,]?\\d)`, 'u')));
    if (m) return m[0];
  }
  return null;
}

/**
 * Слова починаються чи закінчуються числом, яке в тексті є лише через риску з іншим («цифри «4»» у «пунктами 1-4», «10 днів» у «5-10 днів»): проміжок це
 * чи номер із маленькою цифрою, з тексту не видно (#279); безсумнівний проміжок знаходить findWords (#282). → «1-4» або null.
 */
function glueOf(text, words) {
  const w = String(words ?? '').trim().replace(new RegExp(`(?<=\\d)[${SUP_DIGITS}]+`, 'gu'), (x) => `-${[...x].map((c) => SUP_DIGITS.indexOf(c)).join('')}`); // «41⁴» = «41-4»
  if (!/^\d|\d$/u.test(w)) return null;
  const re = w.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+').replace(/[-–—‐‑―]/gu, RANGE_DASH);
  const any = `\\d+(?:${RANGE_DASH}\\d+)?`;
  const forms = [];
  if (/^\d/u.test(w)) forms.push(`(?<!\\d)${any}\\s?${RANGE_DASH}\\s?${re}(?![\\p{L}\\d])`);
  if (/\d$/u.test(w)) forms.push(`(?<![\\p{L}\\d])${re}\\s?${RANGE_DASH}\\s?${any}`);
  return String(text ?? '').match(new RegExp(forms.join('|'), 'u'))?.[0] ?? null;
}
const glueNote = (look, glue) => `«${look}» в елементі є лише в складі «${glue}» — перевірте вручну, чи цю цифру змінює проєкт`;

/** Входження слів у текст (цілими словами) → позиції у вихідному тексті; edge — збіг біля риски проміжку (#282). */
export function findWords(text, words, { loose = false } = {}) {
  const P = normalizeForMatch(words, { loose, words: true }).t.trim();
  if (!P) return [];
  const scan = (T) => {
    const hits = [];
    // Число з пробілами між розрядами — одне ціле: «1 000» чи «000 000» не знаходимо всередині «1 000 000» (пробіл там не
    // межа слова). Збіг, що покриває все число або виходить за нього, лишається.
    const numbers = loose ? [] : [...T.t.matchAll(GROUPED_NUMBER)].map((m) => [m.index, m.index + m[0].length]);
    const insideNumber = (x) => numbers.some(([a, b]) => x > a && x < b);
    for (let i = T.t.indexOf(P); i >= 0; i = T.t.indexOf(P, i + 1)) {
      const end = i + P.length;
      if (isWordCh(P[0]) && isWordCh(T.t[i - 1])) continue;
      if (isWordCh(P[P.length - 1]) && isWordCh(T.t[end])) continue;
      if (insideNumber(i) || insideNumber(end)) continue;
      hits.push({ start: T.map[i], end: T.map[end - 1] + 1 });
    }
    return hits;
  };
  const hits = scan(normalizeForMatch(text, { loose }));
  // «цифри «221»» у «статтях 218 - 221» (#282): дефіс між цифрами прибрано, тож «221» — край злитого «218221». Шукаємо ще й там, де риска
  // проміжку лишилася рискою, — завжди, а не лише коли нічого не знайдено: інакше друге входження числа зникало б мовчки.
  const ranges = /\d/.test(P) ? splitRanges(text) : null;
  if (ranges) {
    // Навпаки, «14» — не «1 - 4»: через риску проміжку збігаються лише слова, у яких вона теж є.
    if (!new RegExp(`[\\d${SUP_DIGITS}]\\s*${RANGE_DASH}\\s*\\d`, 'u').test(words)) hits.splice(0, hits.length, ...hits.filter((h) => !ranges.slice(h.start, h.end).includes('\u0001')));
    const T = loose ? null : normalizeForMatch(ranges);
    if (T) for (const h of scan({ ...T, t: T.t.replace(/\u0001/g, '-') })) if (!hits.some((x) => x.start === h.start && x.end === h.end)) hits.push({ ...h, edge: true });
    hits.sort((x, y) => x.start - y.start);
  }
  // Дослівно немає — друга спроба без пробілів біля дефіса між літерами (PDF: «Господарсько- фінансовим»).
  // Так само для чисел із пробілами між розрядами («1 250 000,50» у проєкті й «1250000,50» в акті — або навпаки).
  const grouped = (x, re = GROUPED_NUMBER) => new RegExp(re.source, 'u').test(x);
  if (!hits.length && !loose && (/\p{L}\s*[-–—‐‑―⁻'’ʼ`´‘]\s*\p{L}/u.test(words) || (/\d/.test(words) && (grouped(words, SPACED_NUMBER) || grouped(text))))) return findWords(text, words, { loose: true });
  return hits;
}

const BODY_WORD = { resolution: 'постанови', kmu_order: 'розпорядження', order: 'наказу', decree: 'указу', decision: 'рішення' };

const EID_PREFIX = { section: 'sec', subsection: 'subsec', chapter: 'chp', paragraph: 'subchp', article: 'art', para: 'para', point: 'point', subpoint: 'subpoint', item: 'item', subpara: 'subpara', note: 'note' };

/**
 * Затверджений документ за назвою із заголовка блоку («Порядку передачі, збереження …»): у постанові їх буває кілька
 * з однаковим першим словом. Порівнюємо основи слів назви; лише однозначний збіг.
 */
/** Ділить текст нової редакції за номерами елементів («2. …», «3. …» з нового рядка); не вийшло — null. */
function splitByNumbers(text, nums, parentNum = null, marks = '.)', noIntro = false) {
  // Крапкові номери теж: «доповнити пунктами 197.29, 197.30 такого змісту: «197.29. … 197.30. …»».
  if (!nums.every((n) => /^\d+(?:\.\d+)*$/.test(String(n ?? '')))) return null;
  const lines = text.split('\n');
  const at = [];
  // «підпункти 1–3 пункту 3 викласти: «3. … забезпечити: 1) … 2) … 3) …»» — перед підпунктами повторено вступ пункту 3.
  // Але «у пункті 1 підпункти 1, 2 викласти: «1) … 2) …»» — «1)» тут перший підпункт, а не вступ пункту 1 (noIntro).
  const intro = !noIntro && parentNum != null && new RegExp(`^${String(parentNum).replace(/-/g, '[-‐]?')}[.)]\\s`, 'u').test(lines[0].trim());
  for (const n of nums) {
    // «статті 92-95 викласти: «Стаття 92. … Стаття 95. …»» — номер статті після слова «Стаття». PDF: «14.1.10 . …».
    // Нові пункти — «6. …», підпункти — «6) …»: «7) …» усередині нового пункту 6 не є початком пункту 7.
    const mark = isDotted(n) ? '\\s?\\.' : `[${marks}]`;
    const re = new RegExp(`^(?:Стаття\\s+)?${String(n).replace(/\./g, '\\s?\\.')}${mark}\\s`, 'u');
    const k = lines.findIndex((l, i) => i >= (at.length ? at[at.length - 1] + 1 : intro ? 1 : 0) && re.test(l.trim()));
    if (k < 0 || (!at.length && k !== 0 && !intro)) return intro ? splitByNumbers(text, nums, parentNum, marks, true) : null;
    at.push(k);
  }
  const parts = at.map((k, i) => lines.slice(k, at[i + 1] ?? lines.length).join('\n'));
  if (intro) parts.intro = lines.slice(0, at[0]).join('\n');
  return parts;
}

const SUP_OF = (d) => String(d).replace(/\d/g, (x) => SUP_DIGITS[x]);
/**
 * Те саме для номерів, яких splitByNumbers не читає: «6¹» («Стаття 6¹.», «6-1.», «61.»), літери («а)»), розділи й глави («Розділ II»). Кожен елемент
 * має починатися зі свого номера на початку рядка, перший — з першого рядка; інакше null.
 */
function splitByMarks(text, steps) {
  const lines = text.split('\n');
  const at = [];
  for (const s of steps) {
    const num = String(s?.num ?? '');
    const letter = /^[а-щьюяєіїґ](?:-\d+)?$/u.test(num);
    if (!s || s.type === 'subpara' || !(letter || /^\d+(?:-\d+)*$/.test(num) || /^[IVXLC]+(?:-\d+)?$/.test(num))) return null;
    const own = num.replace(/-(\d+)/g, (_, d) => `(?:[-‐‑–]?${d}|⁻?${SUP_OF(d)})`);
    const re = new RegExp(`^(?:(?:Стаття|Розділ|Підрозділ|Глава|Параграф|§)\\s*${own}(?:[.)]|\\s|$)|${own}[.)]\\s)`, 'iu');
    const k = lines.findIndex((l, i) => i >= (at.length ? at.at(-1) + 1 : 0) && re.test(letter ? cyrillicLook(l.trim()) : l.trim()));
    if (k < 0 || (!at.length && k !== 0)) return null;
    at.push(k);
  }
  return at.map((k, i) => lines.slice(k, at[i + 1] ?? lines.length).join('\n'));
}

/**
 * «Абзац другий пункту 3 та абзац другий пункту 5 викласти в такій редакції: «…»» — той самий елемент у різних місцях і один абзац тексту: він для
 * кожного з них, ділити нічого. Так само один пункт із підпунктами («3) фонд: / а) …; / б) …»): номер «3)» у тексті лише один,
 * стоїть першим, і інших номерів того самого вигляду («4) …») немає. Для абзаців і речень так не можна: «1.» — номер частини, а не абзацу першого.
 */
function sameForEach(group, text) {
  const last = new Set(group.map((g) => pathKey(g.target.slice(-1))));
  const homes = new Set(group.map((g) => pathKey(g.target.slice(0, -1))));
  if (last.size !== 1 || homes.size !== group.length) return false;
  const rows = String(text).split('\n').filter((x) => x.trim());
  if (rows.length === 1) return true;
  const { type, num } = group[0].target.at(-1);
  const heads = rows.map((x) => { const n = leadingNum(x); return n == null ? null : { num: normalizeNum(n), look: `${/^\d/.test(n)}${x.match(/[.)]/)[0]}` }; });
  return ['para', 'point', 'subpoint'].includes(type) && heads[0]?.num === normalizeNum(num) && heads.filter((h) => h?.look === heads[0].look).length === 1;
}

/** Чому нового тексту не застосовано: він один на кілька елементів (ins.sharedText), а номерів, за якими його поділити, немає. */
function sharedNote(ins) {
  const lasts = ins.sharedText.map((x) => x.at(-1));
  const one = new Set(ins.sharedText.map((x) => pathKey(x.slice(0, -1)))).size === 1 && new Set(lasts.map((x) => x.type)).size === 1;
  const types = nomMany(lasts[0].type);
  const names = one ? `${types} ${lasts.map((x) => displayNum(x.num)).join(', ')}` : ins.sharedText.map(toRef).join('; ');
  return `один новий текст на кілька елементів (${names}): який рядок до якого з них належить, сервер не знає — перевірте за оригіналом документа й розподіліть текст самі`;
}

const cutNote = (ins) => (ins.rowAfter ? `лапку нового тексту закрито, а нижче стоїть рядок «${snippetOf(ins.rowAfter)}», який на окрему зміну не схожий: можливо, він теж належить до нового тексту — перевірте за оригіналом документа`
  : `новий текст прочитано лише до слів «${snippetOf([].concat(ins.content).join('\n').trim().split(/\s+/u).slice(-6).join(' '))}»: далі в ньому є свої лапки, і де він закінчується, сервер не бачить — перевірте за оригіналом документа`);

/** Рядки нового тексту, про які не видно, чи вони його (foreignRows, #296). */
const foreignNote = (ins) => `у новому тексті можуть бути чужі рядки: ${ins.foreign.slice(0, 3).join('; ')}${ins.foreign.length > 3 ? `; і ще ${ins.foreign.length - 3}` : ''} — перевірте за оригіналом документа`;

/** Чи може затверджений документ бути документом такого виду («поряд», «догов»): невідома назва — може. */
function kindFits(att, key) {
  if (!key || !att.nameKey) return true;
  return att.nameKey.split(/[\s-]+/u).some((w) => w.startsWith(key));
}

/**
 * До якого документа додаток (#176): рядок «до Порядку …» після «Додаток 1» часто обриває назву, тож, якщо затверджений документ перед додатком
 * зветься так само, — його повна назва. {name, row — сам рядок; whole — назва повна}.
 */
function annexOwner(doc, annex) {
  const row = String(annex.annexTo || '').replace(/\s+/gu, ' ').trim();
  const host = doc.attachments.slice(0, doc.attachments.indexOf(annex)).findLast((a) => a.annex == null);
  const title = String(host?.fullTitle || host?.titleText || host?.heading || '').replace(/\s+/gu, ' ').replace(SUBTITLE_END, '').trim();
  const words = (s) => s.replace(DOC_NAME_END, '').split(/\s+/u).filter(Boolean);
  const n = Math.min(words(row).length, words(title).length);
  // «Типова форма договору про …», а додаток — «до договору».
  const form = title.replace(/^(?:\p{L}+\s+)?форма\s+(?=договору(?:\s|$))/iu, '');
  const fits = (t) => (shortTitle(row) ? sameTitle(row, t) : sameTitle(words(row).slice(0, n).join(' '), words(t).slice(0, n).join(' ')));
  return n && (fits(title) || (form !== title && fits(form))) ? { name: title, names: [title, host.titleMore, form], host, row, whole: true } : { name: row, names: [row], row, whole: false };
}

const GEN_DOC = { положенні: 'положення', правилах: 'правил', статуті: 'статуту', регламенті: 'регламенту', методиці: 'методики', вимогах: 'вимог', умовах: 'умов', критеріях: 'критеріїв', договорі: 'договору', програмі: 'програми', плані: 'плану', схемі: 'схеми', формі: 'форми', нормах: 'норм', особливостях: 'особливостей', рекомендаціях: 'рекомендацій', тарифах: 'тарифів', нормативах: 'нормативів', розмірах: 'розмірів', показниках: 'показників', ставках: 'ставок' };
/** Проєкт називає додаток до одного документа, а додаток із таким номером в офіційному тексті — до іншого (#176): {head, doc, …} або null. */
function annexDoubt(doc, check) {
  const { annex: num, of, ofFull, ofImplied } = check.attachment;
  const said = String(ofFull || of || '').replace(DOC_NAME_END, '').replace(/\s+/gu, ' ').trim();
  const annex = findAttachment(doc, check.attachment);
  // «У додатку 1» без документа — немає з чим звіряти.
  if (!annex?.annexTo || ofImplied) return null;
  const owner = annexOwner(doc, annex);
  const plain = said.replace(POINTING, '');
  // «До додатка 1 до постанови …», а додаток 1 — до Порядку: порівнюємо вид акта; реквізити вже звірено.
  const kindOf = (s) => s.match(/^(постанов|розпорядженн|наказ|указ|закон|кодекс|рішенн)/iu)?.[1].toLowerCase();
  if (kindOf(plain) ? kindOf(plain) === kindOf(owner.row) : [...owner.names, kindOf(owner.row) && annex.fullTitle, ...(check.renamed?.(owner.host) || [])].some((n) => n && sameTitle(plain, n))) return null;
  // Рядок «до …» обірвано, а документа перед додатком не впізнано: спільний початок назви — розбіжності не видно.
  const cut = (s, n) => s.split(' ').slice(0, n).join(' ');
  const n = owner.row.split(' ').length;
  if (!owner.whole && n < said.split(' ').length && sameTitle(cut(said, n), owner.row)) return null;
  const label = `додаток${num ? ` ${num}` : ''}`;
  const genWord = (w) => GEN_DOC[w.toLowerCase()]?.replace(/^./u, (c) => (/^\p{Lu}/u.test(w) ? c.toUpperCase() : c)) || w.replace(/ому$/u, 'ого').replace(/(?<=[нвктчшщ])ій$/u, 'ої');
  const gen = said.replace(/^(?:\p{L}+(?:ому|ій|их)\s+)*\p{L}+/u, (m) => m.replace(/\p{L}+/gu, genWord));
  const full = !owner.whole || owner.row.split(' ').length >= owner.name.split(' ').length;
  return { head: `${label} до ${gen}`.replace(/⟦\d+⟧/gu, '«…»'), doc: full ? `${label} до ${owner.row}` : `${label} (${owner.name})`, truncated: false, inAct: true, said: true };
}

export function findAttachment(doc, attachment) {
  const near = similarAttachment(doc, attachment);
  const said = saidTitle(attachment);
  if (!near || attachment.annex != null || shortTitle(said)) return near;
  // Знайдено схожий, а поруч є той, чия назва збігається повністю: «додатковий перелік …» — не «Перелік …» (#175). Не знайдено жодного — «не розпізнано», як і раніше.
  const exact = doc.attachments.filter((a) => a.annex == null && [a.fullTitle, a.titleMore].some((t) => t && sameTitle(said, t)));
  return exact.length === 1 ? exact[0] : near;
}

function similarAttachment(doc, attachment) {
  const list = doc.attachments;
  if (!list.length) return null;
  if (attachment.annex != null) {
    // Додаток до документа: за номером; кілька однакових номерів (додатки до різних документів) — за назвою документа.
    const same = list.filter((a) => a.annex === attachment.annex);
    if (same.length <= 1) return same[0] || null;
    // «Додаток 1 до Положення Б», а «додаток 1» є і в Порядку А: той, чий документ названо (#176).
    const of = String(attachment.ofFull || attachment.of || '').replace(POINTING, '');
    const owned = same.filter((a) => annexOwner(doc, a).names.some((n) => n && sameTitle(of, n)));
    if (owned.length === 1) return owned[0];
    const ofStems = stems(attachment.of || '');
    const key = ofStems[0];
    const byOf = same.filter((a) => stems(a.annexTo || '').includes(key));
    if (byOf.length === 1) return byOf[0];
    // Додатки з тим самим номером до документів, назви яких починаються однаково («до Типової інструкції з документування …»
    // і «до Типової інструкції з діловодства …», 55-2018-п): той, назва якого в рядку «до …» і названа збігаються слово в слово
    // на всю довжину коротшої (рядок «до …» часто обриває назву, а посилання — скорочує її).
    const full = (byOf.length ? byOf : same).filter((a) => {
      const have = stems(a.annexTo || '');
      const n = Math.min(have.length, ofStems.length);
      return n >= 3 && have.slice(0, n).every((w, k) => ofStems[k] === w);
    });
    return full.length === 1 ? full[0] : null;
  }
  // «Додаток 1 до Положення …» — додаток до названого документа, а не він сам: якщо самого Положення в тексті не впізнано,
  // зміни «у пункті 5 Положення» в додатку не шукаємо (#183; інакше — хибне «немає такого елемента»).
  const lead = stems(attachment.name)[0];
  const pool = list.filter((a) => a.annex == null || stems(a.annexTo || '')[0] !== lead);
  if (!pool.length) return null;
  const want = stems(attachment.name).filter((s) => s.length >= 4).slice(0, 10);
  if (attachment.strict) {
    // Документ, названий лише в заголовку змін (#131): тільки однозначний збіг назви.
    const hits = pool.map((a) => ({ a, score: want.filter((w) => new Set(stems(a.heading || '')).has(w)).length }));
    const best = Math.max(...hits.map((x) => x.score));
    const top = hits.filter((x) => x.score === best);
    return want.length && best >= Math.min(3, want.length) && top.length === 1 && kindFits(top[0].a, String(attachment.word || '').slice(0, 5)) ? top[0].a : null;
  }
  const scored = pool.map((a) => {
    const have = new Set(stems(a.heading || ''));
    return { a, score: want.filter((s) => have.has(s)).length };
  });
  const best = Math.max(...scored.map((x) => x.score));
  let top = scored.filter((x) => x.score === best);
  // Два документи з майже однаковими назвами — той, у якого назва після першого слова («Порядок …») збігається дослівно.
  if (top.length > 1) {
    const tail = (s) => String(s || '').toLowerCase().replace(/[’ʼ']/g, "'").split(/\s+/).slice(1).join(' ').replace(/[.,;:]+$/u, '');
    const exact = top.filter((x) => tail(x.a.heading) === tail(attachment.name));
    if (exact.length === 1) top = exact;
  }
  // Вид документа має збігатися: «типовий договір про надання послуги з постачання теплової енергії» — не «Правила
  // надання послуги з постачання теплової енергії», хоч більшість слів назви спільні.
  if (best >= Math.min(3, want.length) && top.length === 1 && kindFits(top[0].a, String(attachment.word || '').slice(0, 5))) return top[0].a;
  const key = String(attachment.word || '').slice(0, 5);
  const byWord = pool.filter((a) => (a.nameKey || '').split(/[\s-]+/u).some((w) => w.startsWith(key)));
  if (byWord.length === 1) return byWord[0];
  return pool.length === 1 && kindFits(pool[0], key) ? pool[0] : null;
}

/**
 * Посилання для locate. Елемент затвердженого документа — через eId у межах знайденого документа (att_2__point_8),
 * основного тексту постанови — з уточненням «постанови», щоб не знайти однойменний пункт у Порядку.
 * @returns {{ref, label} | {error, label}}
 */
function refFor(doc, ins, steps) {
  const label = toRef(steps);
  if (ins.attachment) {
    const att = findAttachment(doc, ins.attachment);
    // Типові договори тощо часто подано на порталі окремим файлом: у тексті лише шапка «ЗАТВЕРДЖЕНО … ТИПОВИЙ ДОГОВІР».
    const key = String(ins.attachment.word || '').slice(0, 5);
    const fits = att ? [att] : doc.attachments.filter((a) => a.nameKey && kindFits(a, key));
    if (fits.length && fits.every((a) => a.noText)) {
      const names = [...new Set(fits.map((a) => a.heading || a.eId))].join('; ');
      return { label, error: `текст документа «${ins.attachment.name}» у базі Ради не наведено (його подано окремим файлом; у тексті акта є лише назва: ${names}) — перевірте вручну.` };
    }
    if (!att) {
      const have = doc.attachments.map((a) => `${a.eId} — ${a.heading || 'без назви'}`).join('; ') || 'немає';
      return { label, error: `Не вдалося однозначно визначити затверджений документ «${ins.attachment.name}». Наявні: ${have}.` };
    }
    if (!steps.length) return { label, att };
    return { label: `${label} (${att.heading || att.eId})`, ref: [att.eId, ...steps.map((s) => `${EID_PREFIX[s.type]}_${s.num}`)].join('__') };
  }
  if (doc.attachments.length && BODY_WORD[ins.act?.kind]) return { label, ref: `${label} ${BODY_WORD[ins.act.kind]}` };
  return { label, ref: label };
}

// ─── Частини без номера: назва, вступна і постановляюча частини, назва затвердженого документа ───

const pseudo = (type, eId, items) => ({ type, num: '', rawNum: null, eId, heading: null, items, own: items.filter((it) => it.kind === 'line'), children: [], notes: [], parent: null });
const PREAMBLE_END = /постановля[єю]\s*:\s*$/iu;
const UPPER_WORD = /^[\p{Lu}'’ʼ\s-]{4,}$/u;

/**
 * Назва, вступна і постановляюча частини постанови (розпорядження) в основному тексті, як його дає портал:
 * «від … № …» / «Київ» / назва / {примітки} / «… постановляє:» / постановляюча частина. Не впізнали — null.
 */
function actParts(doc) {
  const items = doc.root.items;
  const lineIdx = items.map((it, k) => (it.kind === 'line' ? k : -1)).filter((k) => k >= 0);
  let at = lineIdx.find((k) => /^Київ$/u.test(items[k].text.trim()));
  if (at == null) at = lineIdx.find((k) => /^від\s.*№/u.test(items[k].text.trim()));
  if (at == null) return null;
  const ti = lineIdx.find((k) => k > at);
  if (ti == null) return null;
  const titleText = items[ti].text.trim();
  if (/:$/.test(titleText) || /^\d/.test(titleText) || PREAMBLE_END.test(titleText)) return null;
  const pe = lineIdx.find((k) => k > ti && PREAMBLE_END.test(items[k].text.trim()));
  const parts = { title: [items[ti]] };
  if (pe != null) {
    parts.preamble = items.slice(ti + 1, pe + 1).filter((it) => it.kind === 'line');
    parts.operative = items.slice(pe + 1).filter((it) => it.kind === 'line' || it.kind === 'child');
  }
  return parts;
}

/** Назва затвердженого документа: рядки шапки після «ЗАТВЕРДЖЕНО …» від «ПОРЯДОК» до першого рядка норми. */
function attachmentTitle(doc, att) {
  const first = nodeLines(att)[0];
  if (first == null) return null;
  const hdr = doc.lines.filter((l) => l.n > att.lineStart && l.n < first && l.kind !== 'meta' && l.text.trim());
  const wi = hdr.findIndex((l) => UPPER_WORD.test(l.text.trim()) && ATTACH_WORD.test(l.text.trim().split(/\s+/)[0].toLowerCase()));
  if (wi < 0) return null;
  // Назва — «ПОРЯДОК» і рядки-продовження з малої літери; «Загальні положення» тощо — уже не назва.
  let end = wi + 1;
  while (end < hdr.length && /^[\p{Ll}(«"“]/u.test(hdr[end].text.trim())) end++;
  return hdr.slice(wi, end).map((l) => ({ kind: 'line', n: l.n, text: l.text.trim() }));
}

/** Вузол для назви / вступної / постановляючої частини: {found, node, path, ref, special} або {found:false, error, special}. */
function findSpecial(doc, ins, step) {
  const ref = toRef([step]);
  const miss = (error) => ({ found: false, error, ref, special: true });
  if (step.of === 'attachment') {
    const r = refFor(doc, ins, []);
    if (r.error) return miss(r.error);
    const lines = attachmentTitle(doc, r.att);
    if (!lines) return miss(`не вдалося визначити назву в тексті «${r.att.heading || r.att.eId}»`);
    return { found: true, node: pseudo('title', `${r.att.eId}__title`, lines), path: `${r.att.heading || r.att.eId} → назва`, ref, special: true };
  }
  if (!['resolution', 'kmu_order'].includes(ins.act?.kind)) return miss('назву, вступну й постановляючу частини сервер визначає лише в постановах і розпорядженнях Кабінету Міністрів');
  const parts = actParts(doc);
  const want = step.type === 'parts' ? step.parts : [step.type];
  if (!parts || want.some((p) => !parts[p])) return miss(`не вдалося визначити в тексті акта: ${want.map((p) => NOM[p]).join(', ')}`);
  return { found: true, node: pseudo(step.type, want.join('+'), want.flatMap((p) => parts[p])), path: want.map((p) => NOM[p]).join(' і '), ref, special: true };
}

// ─── Речення ───────────────────────────────────────────────────────────────

// Після цих скорочень крапка не закінчує речення: «м. Київ», «ст. 5», «2012 р. № 146», «у мм. Києві та Севастополі» (а «5 мм. Решта …» — закінчує).
const ABBR_END = /(?:^|[\s(])(?:м|мм|р|рр|ст|п|пп|ч|абз|с|т|обл|вул|див|напр|тис|млн|млрд|грн|коп|і\.\s?е|т\.\s?ч)\.$/iu;

// «мм.» — і «міста», і «міліметри» («25 мм.», «2,5 кв. мм.»): міста — якщо числа перед ним немає, а далі відома назва чи кілька назв підряд
// («у мм. Бучі та Ірпені»).
const MM_SIZE = /\d\s*(?:(?:кв|куб)\.?\s*)?мм\.$/iu;
const CITIES = /^\s+(?:(?:Ки[їє]в(?:а|у|і|ом)?|Севастопол(?:ь|я|ю|і|ем)|Дніпр(?:о|а|у|і|ом)?|Запоріжж(?:я|ю|і|ям)|Харк(?:ів|ов[аіу]|овом)|Одес(?:а|и|і|у|ою)|Льв(?:ів|ов[аіу]|овом))(?!\p{L})|(?:\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)?\s*,\s*){0,20}\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)?\s+(?:та|і|й)\s+\p{Lu})/u;

/** Межі речень у тексті: [{start, end}]; кінець — «.», «!», «?» перед пробілом і великою літерою чи лапкою (крім скорочень). */
export function sentenceSpans(text) {
  const out = [];
  let start = 0;
  const re = /[.!?…](?=\s+[\p{Lu}«"„“(])/gu;
  for (const m of text.matchAll(re)) {
    const end = m.index + 1;
    const before = text.slice(Math.max(0, end - 20), end);
    if (ABBR_END.test(before) && (!/мм\.$/iu.test(before) || (!MM_SIZE.test(before) && CITIES.test(text.slice(end, end + 200))))) continue;
    // Номер пункту на початку абзацу («12. На пошкоджених …») — не окреме речення.
    if (start === 0 && /^\s*\d+(?:[-.]\d+)*\.$/.test(text.slice(0, end))) continue;
    out.push({ start, end });
    start = end;
    while (/\s/.test(text[start] || '')) start++;
  }
  out.push({ start, end: text.length });
  return out;
}

/** Цифри, які PDF міг відірвати від номерів інструкції: спершу ті, що біля неї самої, далі — разом із цифрами біля заголовків вище. */
const digitSets = (ins) => [ins.supDigits || [], [...(ins.supDigits || []), ...(ins.supDigitsAbove || [])]].filter((x) => x.length);
const tornNote = (digits) => (digits.length ? ` (поруч окремо стоїть ${digits.map((d) => `«${d}»`).join(', ')})` : '');

/**
 * Абзац із надрядковим номером вищого елемента («абзац третій пункту 4» → пункту 4¹) є, але там його лічать разом із рядками пунктів (#197):
 * усі варіанти або null. Решту випадків пояснюють supRetry і supNote — вони зважають на цифри поруч і називають усі варіанти.
 */
function supAlternative(doc, ins, steps) {
  const found = [];
  let whole = false;
  for (let i = 0; i < steps.length - 1; i++) {
    if (!/^\d+$/.test(String(steps[i].num))) continue;
    // Номери, які в акті є (166¹⁰ теж), і 1–9: злитий номер у кінці переліку розбір не відновлює, а locate знаходить.
    for (const num of new Set([...Array.from({ length: 9 }, (_, k) => `${steps[i].num}-${k + 1}`), ...supNumbers(doc, steps[i].num)])) {
      const alt = steps.map((s, j) => (j === i ? { ...s, num } : s));
      const r = refFor(doc, ins, alt);
      if (r.error) return null;
      const loc = locate(doc, r.ref);
      if (loc.found && loc.count?.kind === 'whole') whole = true;
      if (loc.found) found.push({ path: loc.path, changed: [alt[i]] });
    }
  }
  if (!whole) return null;
  // Названо всі варіанти: до трьох — повним шляхом, більше — номерами («пункт 4¹, 4², 4³, 4⁴»).
  return found.length > 3 ? `кількох місцях (${supVariantsLabel(found)})` : `«${found.map((x) => x.path).join('», «')}»`;
}

/**
 * Елемента, який змінюють, немає, а з маленькими цифрами номерів він є — в одному кроці чи у двох («частина 2 статті 166» — це «частина 2²
 * статті 166¹⁰»): що перевірити, або null. Викликається, коли жоден варіант не вибрано за самою зміною (supRetry); варіантів кілька —
 * названо всі. Немає без пояснення ще якогось елемента інструкції — це «немає такого елемента».
 */
function supNote(doc, ins, { digitsOnly = false } = {}) {
  const notes = [];
  for (const target of [ins.target, ...(ins.targets || []), ins.insert?.after]) {
    const steps = (target || []).filter((s) => !['heading', 'sentence'].includes(s.type));
    if (!steps.length || SPECIAL.has(steps[0].type) || find(doc, ins, steps).found) continue;
    const r = refFor(doc, ins, steps);
    if (!r.ref) return null;
    const byDigits = digitSets(ins).map((digits) => lostSup(doc, r.ref, { digits })).find((x) => x?.byDigits.length);
    const lost = byDigits || (digitsOnly ? null : lostSup(doc, r.ref));
    if (!lost) return null;
    notes.push(`такий елемент є, якщо номер — ${lost.label}: можливо, у тексті загубилася маленька цифра номера${tornNote(lost.byDigits)}; перевірте номер за оригіналом документа${lost.rest ? `. З іншою маленькою цифрою він є ще тут: ${lost.rest}` : ''}`);
  }
  return notes.length ? [...new Set(notes)].join('; ') : null;
}

/** Номери в рядку проєкту — поза лапками й без номера самої зміни («1 2) у пункті 5 …» → 5); «5-1», «5¹», «5.1» — не 5. */
const lineNums = (s) => new Set([...s.replace(/^\s*(?:\d{1,2}\s+)*\d+[.)]\s/u, ' ').matchAll(/(?<![\d.¹²³⁴⁵⁶⁷⁸⁹⁰]|\d[-–])\d+(?![\d¹²³⁴⁵⁶⁷⁸⁹⁰]|[-–]\d|\.\d)/gu)].map((m) => m[0]));
const plainQuotes = (s) => String(s).replace(/[«»„“”‟]/gu, '"');
/**
 * Новий текст закінчується перед лапкою, після якої в тексті проєкту одразу йде слово чи знак («… проставляють символ » | «–”, про що …»):
 * це відкрито внутрішню лапку, а не закрито текст, — його обірвано.
 */
function cutAtQuote(ins, srcLines) {
  const last = [].concat(ins.content).join('\n').split('\n').at(-1);
  // «… пишуть:“–”, а …» — і без пробілу перед лапкою (#296); «….», «…;» — звичайний кінець.
  if (!/\S/u.test(last) || /[.;!?]$/u.test(last)) return false;
  // Рядки проєкту могли зшити й пробіли змінити: шукаємо останні 40 знаків без огляду на пробіли, дефіси й межі рядків.
  const SKIP = /[\s\u00ad‐-]/u; // і дефіси переносу: «про-» / «ставляють»
  const bare = (s) => [...s].filter((c) => !SKIP.test(c)).join('');
  const tail = bare(plainQuotes(last)).slice(-40);
  const text = plainQuotes(srcLines.slice(ins.line - 1, ins.line + 400).join('\n'));
  const at = bare(text).indexOf(tail);
  if (!tail || at < 0) return false;
  let k = 0; // місце в тексті з пробілами, де закінчилися ці знаки
  for (let left = at + tail.length; left > 0; k++) if (!SKIP.test(text[k])) left--;
  return /^[\s\u00ad‐-]*"[^\s".,:;)!?…]/u.test(text.slice(k, k + 40));
}

const TEXT_LEAD = /^\s*(?:\d{1,2}\s+)*[«"“„]\s*(?:Стаття\s+|§\s*)?(\d+)(\s+)?(?=[.)])/iu;
/**
 * Сліди маленької цифри, загубленої в PDF, біля зміни чи її заголовка (рядок from): цифри окремим рядком вище або на початку рядка (digits), номери,
 * біля яких вони стоять (nums), і номери з проміжком на місці цифри — «пункт 5 .», «У статті 7 :», «“5 . Запис …» (gaps). Рядки зміни — до лапки, з
 * якої починається новий текст; рядок, що починається з нового тексту («1 “5 . Запис …»), — окремо (lead): його цифра належить номерові цього тексту.
 */
function tornAt(srcLines, from, head = false) {
  const digits = [];
  const nums = new Set();
  const gaps = new Set();
  const out = [{ digits, nums, gaps }];
  for (let k = from; k <= srcLines.length && k < from + (head ? 1 : 6); k++) {
    const line = String(srcLines[k - 1] ?? '');
    if (k > from && !line.trim()) break;
    const lead = line.match(TEXT_LEAD);
    if (lead) {
      out.push({ digits: tornList(srcLines, k), nums: new Set([lead[1]]), gaps: new Set(lead[2] ? [lead[1]] : []), lead: true });
      break;
    }
    digits.push(...tornList(srcLines, k));
    const at = line.search(/[«"“„]/u);
    const own = at < 0 ? line : line.slice(0, at);
    lineNums(own).forEach((n) => nums.add(n));
    for (const m of own.matchAll(/\p{L}\s+(\d+)\s+(?=[.:;,)](?:\s|$))/gu)) gaps.add(m[1]);
    const inner = at >= 0 && line.slice(at).match(TEXT_LEAD);
    if (inner?.[2] && /:\s*$/u.test(own)) out.push({ digits: [], nums: new Set([inner[1]]), gaps: new Set([inner[1]]), lead: true });
    if (at >= 0 || /[.;]\s*$/u.test(line)) break;
  }
  return out.filter((x) => x.digits.length || x.gaps.size);
}

/**
 * Елемент знайдено, але біля його номера — сліди загубленої маленької цифри, і в акті є й елемент із нею («1» / «пункт 5 викласти …», «1 ст. 100),
 * виключивши пункт 5 .», а в акті — пункти 5 і 5¹): котрий із них змінюють, з тексту не видно. Що перевірити, або null (#289).
 * Зміну слів, яких в елементі з маленькою цифрою немає, лишаємо: вона виконується лише тут.
 */
function tornNumNote(doc, ins, draft, renumber) {
  for (const [i, target] of [ins.target, ...(ins.targets || []), ins.insert?.after].entries()) {
    const steps = (target || []).filter((s) => !['heading', 'sentence'].includes(s.type));
    if (!steps.length || SPECIAL.has(steps[0].type)) continue;
    // Після перенумерації в проєкті: номер у тексті змін — projectTarget, а шукаємо чинний.
    const saidNum = (s) => String((i === 0 && ins.projectTarget?.[target.indexOf(s)]?.num) ?? s.num);
    const traces = [];
    for (const { digits: all, nums, gaps, lead } of ins.torn || []) {
      if (lead && ins.insert) continue; // це номер нового елемента
      // «1 доповнити пунктом 5 …» — цифру вже прочитано як частину номера нового пункту 5¹: для елемента, який доповнюють, вона нічого не каже.
      const digits = [...all];
      for (const n of ins.insert?.nums || []) {
        const [, base, sup] = String(n).match(/^(\d+)-(\d+)$/) || [];
        const k = base && nums.has(base) ? digits.indexOf(sup) : -1;
        if (k >= 0) digits.splice(k, 1);
      }
      if (all.length && !digits.length) continue;
      if (digits.length) traces.push({ digits, nums });
      // Проміжок на місці маленької цифри — ознака й сама: цифра поруч могла бути чужа («3 ст. 100), виключивши пункт 5 .»).
      if (gaps.size) traces.push({ digits: [], nums: gaps });
    }
    for (const { digits, nums } of traces) {
      const near = steps.filter((s) => /^\d+$/.test(String(s.num)) && nums.has(saidNum(s)));
      const { ref } = near.length ? refFor(doc, ins, steps) : {};
      const lost = ref ? lostSup(doc, ref, { digits }) : null;
      if (!lost || (digits.length && !lost.byDigits.length)) continue;
      const own = (c) => near.find((s) => s.type === c.type && String(c.num).startsWith(`${s.num}-`));
      const hits = lost.hits.filter((h) => h.changed.length === 1 && own(h.changed[0])).filter((h) => {
        if (!WORD_OPS.has(ins.op) || i) return true;
        const from = own(h.changed[0]);
        const r = applyInstruction(doc, { ...ins, target: target.map((s) => (s === from ? { ...s, num: h.changed[0].num } : s)) }, { draft: forkDraft(draft), renumber });
        return !['no_words', 'no_element'].includes(r.status);
      });
      if (!hits.length) continue;
      const from = own(hits[0].changed[0]);
      return `перевірте номер: в акті є й ${supVariantsLabel(hits)}, не лише ${nameOf(from.type, from.num)}, а в тексті могла загубитися маленька цифра номера${tornNote(lost.byDigits) || ' (на її місці — проміжок)'}`;
    }
  }
  return null;
}

/**
 * Статтю, записану без слова «Стаття», знайдено, але поруч з інструкцією чи над її заголовком («У статті 2:») стоїть відірвана цифра, і стаття з нею теж є
 * («1», нижче «статтю 2 викласти», а в законі — «2.» і «21.», тобто 2¹): яку з них змінюють, не видно. Так само, коли в заголовку на місці цифри лишився
 * проміжок («У статті 7 :», supGap). Що перевірити, або null.
 */
function bareSupNote(doc, ins) {
  const sets = digitSets(ins);
  if (!sets.length) return null;
  let lost = null;
  for (const target of [ins.target, ...(ins.targets || [])]) {
    const steps = (target || []).filter((s) => !['heading', 'sentence'].includes(s.type));
    if (!steps.length || SPECIAL.has(steps[0].type) || !(find(doc, ins, steps).bare || (ins.supGap && target === ins.target))) continue;
    const { ref } = refFor(doc, ins, steps);
    lost ||= sets.map((digits) => lostSup(doc, ref, { digits })).find((x) => x?.byDigits.length);
  }
  return lost ? `перевірте номер: в акті є й ${lost.label}, а в тексті могла загубитися маленька цифра номера${tornNote(lost.byDigits)}` : null;
}

const allNumsCache = new WeakMap();
/** Номери всіх елементів акта (і крапкові). */
function allNumsOf(doc) {
  if (!allNumsCache.has(doc)) {
    const all = new Set();
    const walk = (node) => {
      for (const c of node.children) {
        all.add(normalizeNum(c.num ?? ''));
        walk(c);
      }
    };
    [doc.root, ...doc.attachments].forEach(walk);
    allNumsCache.set(doc, all);
  }
  return allNumsCache.get(doc);
}

/**
 * «14.1.5» і цифра 1 → 14¹.1.5, 14.1¹.5, 14.1.5¹ — ті, що в акті є; «а» → «а¹» поруч із нею (node — знайдений елемент). lostSup знає лише прості
 * номери.
 */
function supOfOther(doc, num, digits, node) {
  const parts = normalizeNum(num ?? '').split('.');
  if (parts.length === 1) {
    const has = (x, want) => x.children.some((c) => normalizeNum(c.num ?? '') === want || has(c, want));
    return /^\p{L}$/u.test(parts[0]) && node?.parent ? digits.map((d) => ({ d, num: `${parts[0]}-${d}` })).filter((x) => has(node.parent, x.num)) : [];
  }
  return digits.flatMap((d) => parts.map((_, k) => ({ d, num: parts.map((p, j) => (j === k ? `${p}-${d}` : p)).join('.') }))).filter((x) => allNumsOf(doc).has(x.num));
}

const pageDoubt = (digits, label) => `перевірте номер: «${digits.join('», «')}» на початку рядка сервер прочитав як номер сторінки, але в акті є й ${label}`;
/**
 * Число на початку рядка прочитано як номер сторінки («3» / «пункт 5 виключити», #223), але в акті є й елемент із такою маленькою цифрою
 * (пункт 5³): що перевірити, або null.
 */
function pageNumberNote(doc, ins) {
  if (!ins.pageNumbers) return null;
  // Цифру враховано в номері нового елемента (пункт 5⁴) — номером сторінки її не вважали.
  const digits = [...new Set(ins.pageNumbers)].filter((d) => /^[1-9]\d?$/.test(d) && !(ins.insert?.supNums?.includes(ins.insert.nums) && ins.insert.nums.some((x) => x.endsWith(`-${d}`))));
  if (!digits.length) return null;
  for (const target of [ins.target, ...(ins.targets || []), ins.insert?.after]) {
    const steps = (target || []).filter((s) => !['heading', 'sentence'].includes(s.type));
    if (!steps.length || SPECIAL.has(steps[0].type)) continue;
    const r = refFor(doc, ins, steps);
    const lost = r.ref ? lostSup(doc, r.ref, { digits }) : null;
    if (lost?.byDigits.length) return pageDoubt(lost.byDigits, lost.label);
    for (const [k, s] of steps.entries()) {
      const [hit] = s.type === 'subpara' ? [] : supOfOther(doc, s.num, digits, /^\p{L}$/u.test(String(s.num ?? '')) ? find(doc, ins, steps.slice(0, k + 1)).node : null);
      if (hit) return pageDoubt([hit.d], nameOf(s.type, hit.num));
      // Розділів із маленькою цифрою («розділ II¹») сервер у тексті акта не виділяє — звірити нема з чим.
      if (/^[IVXLC]+$/u.test(String(s.num ?? '')) && digits.some((d) => d.length === 1)) return `перевірте номер: «${digits.join('», «')}» на початку рядка — номер сторінки чи маленька цифра (${nameOf(s.type, `${s.num}-${digits[0]}`)}), сервер не розрізняє`;
    }
  }
  return null;
}

/**
 * Те саме для зміни, яка не виконується: цифра може належати літерному чи римському номеру («а» → «а¹»). «а» є, а «а⁷» поруч немає — 7 лише номер
 * сторінки (null).
 */
function pageLetterNote(doc, ins) {
  const digits = [...new Set(ins.pageNumbers || [])].filter((d) => /^[1-9]$/.test(d));
  if (!digits.length) return null;
  for (const target of [ins.target, ...(ins.targets || []), ins.insert?.after]) {
    for (const [k, s] of (target || []).entries()) {
      const num = String(s.num ?? '');
      if (!/^(?:\p{L}|[IVXLC]+)$/u.test(num)) continue;
      const node = /^\p{L}$/u.test(num) && !/^[IVXLC]$/.test(num) ? find(doc, ins, target.slice(0, k + 1)).node : null;
      const near = node ? supOfOther(doc, num, digits, node).map((x) => x.d) : digits;
      if (!near.length) continue;
      return `«${near.join('», «')}» на початку рядка — номер сторінки чи маленька цифра (${nameOf(s.type, num)}), з тексту не видно: перевірте номер за оригіналом документа`;
    }
  }
  return null;
}

/**
 * Де ще є елемент із маленькою цифрою номера, крім місць, у яких зміна виконується (done — supRetry): « Такий елемент є і за іншим номером:
 * частина 2² статті 166¹⁰» або ''. Чинний текст там може відрізнятися чи новий текст починатися з «2.», бо PDF згубив цифру і в ньому.
 */
function supOthers(doc, ins, done) {
  const steps = ins.target.filter((s) => !['heading', 'sentence'].includes(s.type));
  const r = refFor(doc, ins, steps);
  const key = (h) => h.changed.map((s) => `${s.type} ${s.num}`).join(' ');
  const seen = new Set(done.map(key));
  const others = (r.ref && lostSup(doc, r.ref)?.hits.filter((h) => !seen.has(key(h)))) || [];
  return others.length ? `. Такий елемент є й за іншим номером: ${supVariantsLabel(others)}` : '';
}

/** Елемент інструкції в тексті акта (з урахуванням затвердженого документа з заголовка блоку) — для наслідків змін. */
export function findTarget(doc, ins, steps) {
  return find(doc, ins, steps);
}

/**
 * «1. У Законі … (…) пункт 2 виключити», а в законі статті: чий це пункт, не сказано (#238) — перший-ліпший не годиться. Так само «абзац другий» у
 * документі з пунктами. Лише для елемента, названого після назви акта (ins.afterAct); решта записів — як і раніше.
 */
function unhosted(doc, ins, step) {
  if (!ins.afterAct || step.type === 'heading' || SPECIAL.has(step.type) || isDotted(step.num) || !(RANK[step.type] > RANK.article)) return null;
  const root = ins.attachment ? refFor(doc, ins, []).att : doc.root;
  if (!root) return null;
  const has = (type) => descendantsOfType(root, type).length > 0;
  const host = has('article') && ['law', 'code', 'constitution'].includes(ins.act?.kind) ? 'статтю' : step.type === 'subpara' && ['article', 'para', 'point'].some(has) ? 'пункт' : null;
  return host && `не названо ${host}, у ${host === 'пункт' ? 'якому' : 'якій'} ${nameOf(step.type, step.num)}; допишіть це в текст змін і повторіть перевірку`;
}

function find(doc, ins, steps) {
  const last = steps[steps.length - 1];
  const lone = steps.length ? unhosted(doc, ins, steps[0]) : null;
  if (lone) return { found: false, error: lone, ref: toRef(steps), special: true };
  if (last?.type === 'sentence') {
    const loc = find(doc, ins, steps.slice(0, -1));
    return loc.found ? { ...loc, sentence: Number(last.num), ref: toRef(steps) } : loc;
  }
  if (last?.type === 'heading') {
    if (steps.length === 1) return { found: false, error: 'назву самого акта сервер не перевіряє — звірте її вручну', ref: toRef(steps), special: true };
    // Назва статті (глави, розділу) — рядок заголовка «Стаття 292. …».
    const loc = find(doc, ins, steps.slice(0, -1));
    if (!loc.found) return loc;
    const items = loc.node.items.filter((it) => it.kind === 'heading');
    if (loc.node.untitled) return { found: false, error: `у «${loc.path}» немає назви: після номера статті одразу текст частини першої`, ref: toRef(steps), special: true };
    if (!HAS_HEADING.has(loc.node.type) || !items.length) return { found: false, error: `не вдалося визначити назву в «${loc.path}»`, ref: toRef(steps), special: true };
    return { found: true, node: pseudo('heading', `${loc.node.eId}__heading`, items), owner: loc.node, path: `${loc.path} → назва`, ref: toRef(steps) };
  }
  if (steps.length === 1 && SPECIAL.has(steps[0].type)) return findSpecial(doc, ins, steps[0]);
  const r = refFor(doc, ins, steps);
  // Затверджений документ не визначено — межа сервера (документ може бути додатком без «ЗАТВЕРДЖЕНО»), а не вада проєкту.
  if (r.error) return { found: false, error: r.error, ref: r.label, special: true };
  const loc = locate(doc, r.ref);
  // Рядок після останнього підпункту: чий це абзац, не видно (#209) — спершу trailingRetry («перевірте, чи це той абзац»), інакше «не розпізнано».
  // Так само рядок після примітки: частина статті чи продовження примітки (#210).
  if (loc.found && ['tail', 'note'].includes(loc.count?.kind)) return { found: false, error: loc.countNote, ref: r.label, countDoubt: true };
  if (loc.found) return { ...loc, ref: r.label };
  // Частини статті без номерів, а якісь виключено (#208): «немає» не доведено — «не розпізнано» з поясненням, яка це може бути частина.
  if (loc.partsDoubt) return { found: false, error: loc.countNote, ref: r.label, special: true };
  // «пункт 1» — таких кілька: найчастіше загублено область («у пункті 2:»), а не помилка проєкту — «не розпізнано».
  // «частина четверта» без статті в акті зі статтями — так само загублено «у статті N:» (PDF, складний заголовок).
  const noArticle = steps[0]?.type === 'para' && loc.at === doc.root && descendantsOfType(doc.root, 'article').length > 0;
  // «підпункт 6 виключити» без «у пункті N» у документі, де підпункти є лише всередині пунктів, — так само загублено область.
  const noPoint = steps[0]?.type === 'subpoint' && loc.at && ['body', 'attachment'].includes(loc.at.type) && descendantsOfType(loc.at, 'point').some((p) => p.children.some((c) => c.type === 'subpoint'));
  // «абзаци другий – четвертий пункту 23», а в пункті 23 два абзаци і підпункти 1)–4): проєкт рахує абзаци разом із
  // рядками підпунктів. Так рахують нерідко — не помилка проєкту, а інша лічба: «не розпізнано» з поясненням.
  const lastStep = steps[steps.length - 1];
  if (lastStep?.type === 'subpara' && loc.at && loc.at.type !== 'subpara' && !loc.at.dotted && loc.at.children?.some((c) => ['point', 'subpoint', 'item'].includes(c.type))) {
    const heads = new Set(loc.at.items.filter((it) => it.kind === 'heading').map((it) => it.n));
    const all = nodeLines(loc.at).filter((n) => !heads.has(n));
    const n = Number(lastStep.num);
    // Є виключені абзаци чи пункти: який це рядок за повною лічбою, не кажемо — її не видно (countDoubt нижче).
    if (n > loc.at.own.length && n <= all.length && !(loc.unverifiable && loc.countNote)) {
      const text = lineText(doc, all[n - 1]);
      return { found: false, error: `${loc.error} Якщо рахувати абзаци разом із рядками пунктів (1), 2) …), ${nameOf('subpara', lastStep.num)} — це «${text.slice(0, 80)}${text.length > 80 ? '…' : ''}»; перевірте вручну.`, ref: r.label, special: true };
    }
  }
  // Крапковий пункт із вкладеними крапковими («44.3» і «44.3.1» …): проєкти іноді рахують абзаци разом із ними.
  if (lastStep?.type === 'subpara' && loc.at?.dotted && dottedDescendants(loc.at).length) {
    const text = nestedSubparaText(doc, loc.at, Number(lastStep.num));
    if (text != null) return { found: false, error: `${loc.error} ${nestedSubparaHint(lastStep.num, text)}`, ref: r.label, special: true };
  }
  if (noPoint) return { found: false, error: `не названо пункт, у якому ${toRef(steps)} (мабуть, загублено «у пункті …» вище). ${loc.error}`, ref: r.label, special: true };
  // «абзац четвертий пункту 4»: у пункті 4 абзацу немає, а в пункті 4¹ є — найімовірніше, у тексті (PDF) загубився
  // надрядковий номер. Не стверджуємо помилку: «не розпізнано» з підказкою.
  if (!loc.ambiguous && !noArticle) {
    const alt = supAlternative(doc, ins, steps);
    if (alt) return { found: false, error: `${loc.error} Такий елемент є в ${alt} — можливо, у тексті загубився надрядковий номер; перевірте номер вручну.`, ref: r.label, special: true };
  }
  // У затвердженому документі жодного елемента цього виду не виділено (план таблицею) — «не розпізнано», а не «немає такого
  // елемента» (structure.locate, noKind). Додаток-таблицю так само позначає applyAll (з порадою про рядки таблиці).
  const noKind = Boolean(loc.noKind) && ins.attachment?.annex == null;
  // countDoubt — номер абзацу може бути за лічбою з виключеними (від них лишилися примітки): «немає» не доведено (правило 8). applyAll
  // спершу пробує цю лічбу (excludedRetry), а якщо зміна й так не виконується — каже «не розпізнано».
  if (lastStep?.type === 'subpara' && loc.unverifiable && loc.countNote && countDoubt(loc.at, Number(lastStep.num))) return { found: false, error: loc.countNote, ref: r.label, countDoubt: true };
  // Рядок із цим номером у тексті є, але елементом його не виділено (незакрита примітка, таблиця): «не вдалося прочитати», а не «немає» (#289).
  const unread = noArticle ? null : unreadRow(doc, r.ref);
  if (unread) return { found: false, error: unread, ref: r.label, special: true };
  return { found: false, error: noArticle ? `не названо статтю, у якій ${toRef(steps)} (мабуть, загублено «у статті …:» вище). ${loc.error}` : loc.error, ref: r.label, special: Boolean(loc.ambiguous || loc.noArticles) || noArticle || noKind };
}

/** Абзац n крапкового елемента, якщо рахувати разом із вкладеними крапковими підпунктами (текст рядка), або null. */
function nestedSubparaText(doc, node, n) {
  const own = dottedLines(node).length;
  const all = nodeLines(node);
  if (!(n > own && n <= all.length)) return null;
  return lineText(doc, all[n - 1]);
}
const nestedSubparaHint = (num, text) => `Якщо рахувати абзаци разом із вкладеними підпунктами, ${nameOf('subpara', num)} — це «${text.slice(0, 80)}${text.length > 80 ? '…' : ''}»; сервер так не рахує — перевірте вручну.`;

/**
 * Розділ, який проєкт назвав лише заголовком («до розділу «Облік» Порядку …», крок titled), — за назвою в офіційному тексті: рівно один такий —
 * далі це звичайний крок із номером. Немає чи кілька — untitled: чому місця не видно (а не вставка в кінець документа, #279). «Підрозділу «Б» розділу
 * «А»» — спершу розділ, далі підрозділ у ньому. Названо й статтю — її номер у документі один, місце видно й без розділу; що розділу немає, каже
 * titleNote. Проєкт як сказано — у saidAs: той самий розбір можуть звіряти з іншою редакцією.
 */
function nameSections(doc, instructions) {
  const plain = (x) => normalizeForMatch(String(x || '').replace(/[«»“”„"]/gu, '')).t.toLowerCase().replace(/[\s.,;:]+/gu, ' ').trim();
  for (const ins of instructions) {
    const said = ins.saidAs || ins;
    const { target, targets, insert, renumber, targetRef, lower } = said;
    const path = [target, ...(targets || []), insert?.after, ...(renumber?.from || []), ...(renumber?.to || [])].find((x) => x?.some((y) => y.titled || y.named));
    if (!path) continue;
    ins.saidAs = { target, targets, insert, renumber, targetRef, lower };
    delete ins.untitled;
    delete ins.titleNote;
    // Рівні до названого заголовком включно — якщо проєкт їх перенумеровує, див. applyAll.
    const upTo = path.slice(0, path.findLastIndex((x) => x.titled || x.named) + 1);
    ins.byTitle = { types: upTo.map((x) => x.type), said: toRef([{ ...upTo.at(-1), num: '', titled: upTo.at(-1).titled || upTo.at(-1).named }]) };
    const root = ins.attachment ? findAttachment(doc, ins.attachment) : doc.root;
    const found = new Map(); // назва → номер (null — розділу немає, але названо статтю)
    const keyOfStep = (x) => `${x.type}|${x.titled}`;
    const steps = (list) => list?.flatMap((x) => (!x.titled || !found.has(keyOfStep(x)) ? [x] : found.get(keyOfStep(x)) == null ? [] : [{ type: x.type, num: found.get(keyOfStep(x)) }]));
    // «Розділу III «Облік»», а «Облік» — це розділ II: що саме переплутано, номер чи назву, не видно.
    for (const step of path.filter((x) => x.named)) {
      const at = find(doc, ins, steps(path.slice(0, path.indexOf(step) + 1)));
      const [have, want] = [plain(at.node?.heading), plain(step.named)];
      if (!at.found || !have || have === want) continue;
      const other = descendantsOfType(root, step.type).find((x) => x.num && x !== at.node && plain(x.heading) === want);
      if (!other && (have.startsWith(want) || want.startsWith(have))) continue;
      const said = `${nameOf(step.type, step.num)} в офіційному тексті має назву «${at.node.heading}», а не «${step.named}»`;
      if (other && !target?.some((x) => x.type === 'article')) ins.untitled = `${said} (це ${nameOf(other.type, other.num)}). Де саме ця зміна, не визначено — перевірте вручну`;
      else ins.titleNote = other ? `${said} (це ${nameOf(other.type, other.num)})` : said;
    }
    if (ins.untitled) continue;
    for (const step of path.filter((x) => x.titled)) {
      // Вищий елемент, названий разом із ним («підрозділу «Б» розділу II»), — шукаємо лише в ньому.
      const above = steps(path.slice(0, path.indexOf(step)));
      const up = above.length ? find(doc, ins, above) : null;
      const called = (where) => descendantsOfType(where, step.type).filter((x) => x.num && plain(x.heading) === plain(step.titled));
      const hits = root ? called(up?.found ? up.node : root) : [];
      if (hits.length === 1) {
        found.set(keyOfStep(step), String(hits[0].num));
        continue;
      }
      // Номери статей у документі єдині: де саме стаття, видно й без розділу.
      if (!hits.length && root && target?.some((x) => x.type === 'article')) {
        found.set(keyOfStep(step), null);
        ins.titleNote = `${GEN[step.type]} «${step.titled}» ${up?.found && called(root).length ? `у названому місці (${above.map((x) => nameOf(x.type, x.num)).reverse().join(', ')}) немає, а в іншому місці документа — є` : 'в офіційному тексті не знайдено'}; місце визначено за номером статті`;
        continue;
      }
      const name = `${GEN[step.type]} «${step.titled}»`;
      const line = root && doc.lines.some((l) => l.n >= (root.lineStart ?? 0) && l.n <= (root.lineEnd ?? Infinity) && plain(l.text) === plain(step.titled));
      const why = !root ? `${name} не шукали: затвердженого документа в тексті акта не впізнано`
        : hits.length ? `${name} за назвою не визначено: таких у документі ${hits.length}`
          : up?.found && called(root).length ? `${name} у названому місці (${above.map((x) => nameOf(x.type, x.num)).reverse().join(', ')}) немає, а в іншому місці документа — є`
            : `${name} в офіційному тексті не знайдено${line ? ' (рядок із такою назвою є, але номера розділу біля нього немає)' : ''}`;
      ins.untitled = `${why}. Де саме ця зміна, не визначено — перевірте вручну`;
      break;
    }
    if (ins.untitled) continue;
    if (target) ins.target = steps(target);
    if (targets) ins.targets = targets.map(steps);
    if (insert?.after) ins.insert = { ...insert, after: steps(insert.after) };
    if (renumber) ins.renumber = { ...renumber, from: renumber.from?.map(steps), to: renumber.to?.map(steps) };
    if (lower?.steps) ins.lower = { ...lower, steps: steps(lower.steps) };
    if (ins.target?.length) ins.targetRef = toRef(ins.target);
  }
}

const LOC_OF_GEN = { пункту: 'пункті', підпункту: 'підпункті', параграфа: 'параграфі', статті: 'статті', частини: 'частині' };
/** «частини 3 статті 7» — те саме, що toRef, але в родовому. */
const toGen = (steps) => toRef([...steps, { type: 'subpara', num: '1' }]).replace(/^абзац 1 /u, '');

/**
 * «У статті 7: в абзаці другому частини третьої …; в абзаці четвертому …» (#279): друга зміна називає лише абзац, тож він може бути і в
 * частині третій (ins.lower), і в усій статті, як каже заголовок. Слова зміни є лише в частині третій — зміна там: {ins, said, note} (said —
 * місце в номерах проєкту). Де ця зміна, з тексту не видно — ще й ask: «перевірте» з обома місцями. У частині такого абзацу чи слів немає —
 * {none}: лишається місце із заголовка. Попередню зміну не прочитано (без steps) — слова зміни мають бути в місці із заголовка, інакше ask.
 */
function lowerPlace(doc, ins0, ins, translate, draft, renumber) {
  const { steps, n } = ins0.lower;
  const into = ins0.op === 'insert_element';
  const own = (path) => path.slice(path.findIndex((s) => s.type === 'subpara'));
  const run = (x) => {
    const r = applyInstruction(doc, x, { draft: forkDraft(draft), renumber });
    if (!r.countDoubt) return wholeCount(doc, x, r) || r;
    // Чий це абзац, не видно (рядок після останнього підпункту, виключені абзаци) — так само, як у applyAll.
    return excludedRetry(doc, x, forkDraft(draft), renumber) || trailingRetry(doc, x, forkDraft(draft), renumber) || r;
  };
  const words = WORD_OPS.has(ins.op) && String((ins.op === 'insert_after_words' ? ins.words?.after : ins.words?.old) ?? '').trim();
  const num = (into ? ins0.insert.after : ins0.target)?.find((s) => s.type === 'subpara')?.num ?? null;
  const what = num ? nameOf('subpara', num) : null;
  const head = toGen(into ? ins0.target : ins0.target.slice(0, -own(ins0.target).length));
  const whole = /^(?:статт|частин|глав)/u.test(head) ? 'усієї' : 'усього';
  const b = run(ins);
  if (!steps) {
    if (!what || (words && b.status === 'ok')) return null;
    return { ask: true, note: `у зміні названо лише ${what}, а зміну № ${n} перед нею, де названо нижчий елемент, не прочитано: чи це ${what} ${whole} ${head}, чи того елемента, не видно; перевірте вручну` };
  }
  const place = (to) => {
    const there = (path) => to([...steps, ...own(path)]);
    const target = into ? to(steps) : there(ins0.target);
    return {
      target, targetRef: toRef(target),
      ...(ins0.targets ? { targets: ins0.targets.map(there) } : {}),
      ...(into && ins0.insert.after ? { insert: { ...ins0.insert, after: there(ins0.insert.after) } } : {}),
    };
  };
  const near = { ...ins, ...place(translate) };
  const fits = (r) => ['ok', 'check_element', 'many_words'].includes(r.status);
  const a = run(near);
  const host = toGen(steps);
  if (!fits(a)) {
    if (!what || (words && b.status === 'ok')) return null;
    if (ERROR_STATUS.has(a.status) && !a.countDoubt) return { none: `перевірено й ${what} ${host}, де зміна № ${n}, — теж не підходить` };
    // «Немає» не доведено: це може бути й те місце.
    return { ask: true, note: `у зміні названо лише ${what}, а зміна № ${n} перед нею — у ${host.replace(/^\S+/u, (w) => LOC_OF_GEN[w] || w)}: чи не там і ця, сервер не визначив (${String(a.problems?.[0] || 'місця не прочитано').replace(/[.\s]+$/u, '')}); перевірте вручну` };
  }
  // «Доповнити абзацом …» без «після абзацу …» — у кінець того, що названо в заголовку.
  if (!what && b.status === 'ok') return null;
  if (b.status === 'ok' && a.eId && a.eId === b.eId) return null;
  const said = place((x) => x);
  if (words && !fits(b)) {
    const from = toRef(steps).replace(/^частина/u, 'частину').replace(/^стаття/u, 'статтю');
    return { ins: near, said, note: `у зміні названо лише ${what}; ${from} називає зміна № ${n} перед нею: ці слова є там, а в абзаці ${num} ${whole} ${head} їх немає` };
  }
  const row = (r) => (into || !r.oldText ? '' : ` («${snippetOf(String(r.oldText).split('\n')[0].trim())}»)`);
  const count = (b.problems || []).find((x) => /якщо рахувати/u.test(x));
  const why = what ? `у зміні названо лише ${what}: це може бути ${what} ${host}${row(a)}, бо там зміна № ${n} перед нею, або ${what} ${whole} ${head}${count ? '' : row(b)}`
    : `не названо, куди саме додати новий абзац: до ${host}, де зміна № ${n}, чи до ${whole.replace('у', 'в')} ${head}`;
  return { ins: near, said, ask: true, note: `${why}; перевірте, де саме ця зміна${count ? `. За лічбою абзаців ${whole} ${head}: ${count}` : ''}` };
}

/** «У підпункті 2 пункту 4:» / «доповнити пункт абзацом …»: обидва можливі місця (ins.twoHosts, #296). */
function twoHostsNote(ins) {
  const what = ins.op === 'insert_sentence' ? 'нове речення' : ins.insert.count > 1 || ins.content?.[0]?.includes('\n') ? 'нові абзаци' : 'новий абзац';
  const after = ins.op === 'insert_sentence' ? ins.afterSentence && [...ins.target, { type: 'sentence', num: String(ins.afterSentence) }] : ins.insert.after;
  const [low, high] = [toGen(ins.twoHosts), toGen(ins.target)];
  return `не видно, куди саме додати ${what}: ${after ? `після ${toGen(after)}` : `у кінець ${high}`}, як каже сама зміна, чи до ${low}, який названо перед нею; перевірте місце`;
}

/** Батьківський вузол для «доповнити …»: названий елемент, затверджений документ або основний текст. */
function parentNode(doc, ins) {
  if (ins.target?.length) {
    const loc = find(doc, ins, ins.target);
    return loc.found ? { node: loc.node, path: loc.path, ref: loc.ref } : { error: loc.error, ref: loc.ref, special: loc.special, countDoubt: loc.countDoubt };
  }
  if (ins.attachment) {
    const r = refFor(doc, ins, []);
    return r.att ? { node: r.att, path: r.att.heading || r.att.eId } : { error: r.error, special: true };
  }
  return { node: doc.root, path: 'основний текст' };
}

/** Частка спільних основ слів (4 літери, слова від 4 літер) — чи схожа нова редакція на чинний текст. */
function similarity(a, b) {
  const A = new Set(stems(a).filter((s) => s.length >= 4));
  const B = new Set(stems(b).filter((s) => s.length >= 4));
  if (A.size < 4 || B.size < 4) return 1;
  let common = 0;
  for (const s of A) if (B.has(s)) common++;
  return common / Math.min(A.size, B.size);
}

const digitsOf = (num) => normalizeForMatch(String(num ?? '')).t.replace(/\D/g, '');
const plainInt = (num) => (/^\d+$/.test(String(num)) ? Number(num) : null);
// «пункт 8 статті 17» у прикінцевих положеннях: у розборі це частина, а проєкт (і наступне «пункти 9–20 вважати …») каже «пункт».
const typeAsNamed = (node, steps) => (steps?.[steps.length - 1]?.type === lawType(node) ? lawType(node) : node.type);
const nameOf = (type, num) => `${NOM[type] || type} ${displayNum(num)}`;
const span = (a, b) => (String(a) === String(b) ? `${a}` : `${a}–${b}`);
/** [3, 4, 6, 7, 8] → «3–4, 6–8»; номери не за порядком чи не числа — першим і останнім. */
function spans(nums) {
  const ints = nums.map(plainInt);
  if (!nums.length || ints.some((x, k) => x == null || (k && x <= ints[k - 1]))) return span(nums[0], nums[nums.length - 1]);
  const runs = [];
  for (const x of ints) {
    const last = runs[runs.length - 1];
    if (last && x === last[1] + 1) last[1] = x;
    else runs.push([x, x]);
  }
  return runs.map(([a, b]) => span(a, b)).join(', ');
}

/** Номер на початку нового тексту: «8. …», «27⁵) …», «Стаття 5¹. …», «а) …», «14.1.286. …» (PDF: «14.1.10 . …»). */
function leadingNum(content) {
  const s = String(content ?? '').trim();
  // Крапковий номер; PDF ставить пробіл перед крапкою («14.1.10 . …», «42 .2. …»).
  const d = s.match(/^((?:\d+(?:[-‐]\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:⁻[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*)(?:\s?\.\d+(?:[-‐]\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:⁻[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*)+)\s?[.)]\s/u);
  if (d) return d[1].replace(/\s/g, '');
  const m = s.match(/^(?:Стаття\s+)?(\d+(?:[-‐]\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:⁻[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*|[а-щьюяєіїґ])[.)]\s/u);
  return m ? m[1] : null;
}

/** Зміна виконується: «можна застосувати» або новий пункт із номером, у якому непевне лише місце (#294). */
const runs = (r) => r.status === 'ok' || Boolean(r.placeDoubt && r.info?.nums);
const result = (ins, status, extra = {}) => ({ n: ins.n, status, ok: status === 'ok', label: STATUS_LABEL[status], problems: [], ...extra });

/**
 * Інший абзац того самого елемента, до якого нова редакція значно ближча, ніж до вказаного: схожість ≥ 0,6 і щонайменше
 * на 0,3 більша. Лише абзаци від 9 слів (як і основна перевірка схожості) і з щонайменше чотирма основами слів.
 */
function closerSibling(node, oldText, content) {
  const lines = ownLines(node.parent);
  if (lines.length < 2) return null;
  const own = similarity(oldText, content);
  let best = null;
  lines.forEach((l, i) => {
    if (String(i + 1) === String(node.num)) return;
    if (l.text.split(/\s+/).filter(Boolean).length <= SHORT_ELEMENT_WORDS) return;
    // Формула чи таблиця: слів (основ від 4 літер) замало, схожість не порівнюється (similarity дає 1).
    if (new Set(stems(l.text).filter((x) => x.length >= 4)).size < 4) return;
    const sim = similarity(l.text, content);
    if (sim >= 0.6 && sim >= own + 0.3 && (!best || sim > best.sim)) best = { num: i + 1, text: l.text.trim(), sim };
  });
  return best;
}

/** Абзаци (власні рядки) вузла — як рахує locate: у статті без нумерованих частин — усі рядки її частин по порядку. */
function ownLines(node) {
  if (!node.own.length && node.type === 'article') {
    // Усі рядки ненумерованих частин по порядку, як у locate («тягне за собою …» — теж абзац).
    const out = [];
    const walk = (x) => {
      for (const it of x.items) {
        if (it.kind === 'child') it.node.type !== 'note' && walk(it.node); // «Примітка. …» усередині частини (#210) — не її абзаци
        else if (it.kind === 'line' && !it.sample) out.push({ n: it.n, text: it.text }); // зразок оформлення — не абзац
      }
    };
    const paras = node.children.filter((c) => c.type === 'para');
    if (paras.length && paras.every((c) => c.rawNum == null)) {
      for (const c of paras) walk(c);
      return out;
    }
    return paras.map((c) => c.own[0]).filter(Boolean);
  }
  // Крапковий елемент (Податковий кодекс): абзаци разом із рядками «1)», «а)» — див. dottedLines.
  if (node.dotted) return dottedLines(node).map(({ it }) => ({ n: it.n, text: it.text }));
  return node.own;
}

/** Стаття з нумерованими частинами: її абзаци рахуємо лише підряд по всіх частинах (wholeLines), перші рядки частин — не її абзаци. */
const partedArticle = (node) => node.type === 'article' && !node.own.length && node.children.some((c) => c.type === 'para' && c.rawNum != null);

/**
 * Один текст у лапках на кілька абзаців: ділимо за рядками; якщо не сходиться — ще й за «;» (перелік в одному рядку) або лише за рядками, що
 * закінчуються розділовим знаком (PDF переносить довгий абзац на кілька рядків).
 */
function contentWays(text) {
  const clean = (xs) => xs.map((x) => x.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  return [clean(text.split(/\n/)), clean(text.split(/(?<=;)\s+|\n/)), clean(text.split(/(?<=[.;:!?»”])\s*\n/))];
}

/** Ділить один текст у лапках на кілька абзаців («…; …;» або рядки). */
function splitContents(contents, count) {
  if (contents.length !== 1 || count < 2) return contents;
  const ways = contentWays(contents[0]);
  return ways.find((w) => w.length === count) || ways[1];
}

/**
 * «Доповнити новими абзацами такого змісту: …», «доповнити новим підпунктом такого змісту: «3) …»»: кількості чи номерів у самій зміні не названо
 * (#272). Беремо їх із нового тексту: абзаци — рядки, що закінчуються розділовим знаком (countUnsure: PDF міг і зшити їх), номери — з початку рядків.
 */
function nameNew(ins) {
  const it = ins.insert;
  const texts = ins.content || [];
  if (!it || it.nums.length || !texts.length) return;
  if (it.type === 'subpara') {
    if (it.count < 2) return;
    const [, byMark, rows] = texts.length === 1 ? contentWays(texts[0]) : [null, null, texts];
    const n = rows.length > 1 ? rows.length : byMark.length;
    if (n > 2) Object.assign(it, { count: n, countUnsure: true });
    return;
  }
  const mark = { article: /^Стаття\s+\S+\s?\./u, para: /^\d\S*\s?\./u, point: /^\d\S*\s?[.)]/u, subpoint: /^\d\S*\s?[.)]/u }[it.type];
  if (!mark) return;
  const next = (num) => { const m = String(num).match(/^(.*?)(\d+)$/u); return `${m[1]}${Number(m[2]) + 1}`; };
  const first = String(texts[0]).trim();
  const style = first.match(mark)?.[0].slice(-1);
  const nums = [];
  for (const line of texts.join('\n').split('\n').map((x) => x.trim())) {
    const p = mark.test(line) && line.match(mark)[0].slice(-1) === style ? parseTargets(`${NOM[it.type]} ${leadingNum(line)}`) : null;
    const num = p?.ok && p.list.length === 1 && p.list[0].length === 1 ? p.list[0][0].num : null;
    if (!nums.length && !num) return;
    if (!nums.length || num === next(nums.at(-1))) nums.push(num);
  }
  // «Новим пунктом: «5. … 6. …»», «новими пунктами: «5. …»» — скільки їх насправді, не видно.
  if ((it.count > 1) !== (nums.length > 1)) return;
  Object.assign(it, { nums, count: nums.length, numsFromText: true });
}

/**
 * Застосовує одну інструкцію до тексту акта (чиста функція, без мережі).
 * «Можна застосувати» — лише якщо елемент знайдено однозначно, а слова (для операцій зі словами) трапляються рівно один раз.
 * @param {object} doc — parseStructure(текст редакції)
 * @param {object} ins — інструкція з parseInstructions
 * @param {{current?: Map<string,string>}} [opts] — текст елементів після попередніх інструкцій (eId → текст)
 * @returns {{n, status, ok, label, ref?, eId?, path?, oldText?, newText?, problems: string[], info?}}
 */
// ─── Чернетка: текст акта після змін, по рядках ────────────────────────────

/** Номери рядків тексту елемента (без приміток про зміни) — у тому порядку, що й renderNode. */
export function nodeLines(node) {
  const out = [];
  const walk = (n) => {
    for (const it of n.items) {
      if (it.kind === 'line' || it.kind === 'heading') out.push(it.n);
      else if (it.kind === 'child') walk(it.node);
    }
  };
  walk(node);
  return out;
}

/** Рядки шапки затвердженого документа до його першого елемента («ЗАТВЕРДЖЕНО …», назва) — для звірки порівняльної таблиці. */
export function headLines(doc, att) {
  const first = nodeLines(att)[0];
  if (first == null || att.type !== 'attachment') return [];
  return doc.lines.filter((l) => l.n > att.lineStart && l.n < first && l.kind !== 'meta' && l.text.trim()).map((l) => l.n);
}

/** Правка з вузлом (owner / cover) — неперелічуваною властивістю: результати серіалізуються (JSON), а вузли циклічні. */
function withNode(edit, key, node) {
  Object.defineProperty(edit, key, { value: node, enumerable: false });
  return edit;
}

/** Чи вузол owner — це node або його нащадок (псевдовузли порівнюються за eId). */
function within(owner, node) {
  for (let x = owner; x; x = x.parent) if (x === node || (node?.eId && x.eId === node.eId)) return true;
  return false;
}

/**
 * Текст акта після застосованих інструкцій. Кожен рядок джерела (за номером) може бути замінено кількома рядками
 * або виключено; так зміни кількох абзаців одного пункту складаються в один текст пункту.
 * Правки: {kind:'replace', lines, text, cover?} | {kind:'before'|'after', line, add: string[], owner?, at?} | {kind:'renum', lines: [{line, from, to}]} |
 * {kind:'several', edits} — нові елементи однієї зміни стають у різні місця. at — котрим серед уже вставленого після того самого рядка (без нього — останнім).
 * Вставлені рядки зберігаються окремо від рядка джерела (pre / post) разом з елементом, якому належать (owner):
 * нова стаття, вставлена перед статтею 5, — не частина тексту статті 5 і не зникає, якщо статтю 5 виключено.
 * cover — вузол (вузли), текст якого замінює правка: вставлене в нього замінюється разом із ним (без cover — усе).
 */
export class Draft {
  constructor(doc) {
    this.src = new Map();
    const walk = (n) => {
      for (const it of n.items) {
        if (it.kind === 'line' || it.kind === 'heading') this.src.set(it.n, it.text);
        else if (it.kind === 'child') walk(it.node);
      }
    };
    walk(doc.root);
    for (const a of doc.attachments) walk(a);
    // Рядки, що не входять у вузли (шапка затвердженого документа з його назвою), — щоб змінювати й назву.
    for (const l of doc.lines || []) if (!this.src.has(l.n) && l.kind !== 'meta') this.src.set(l.n, l.text.trim());
    this.work = new Map();
  }

  /** Стан рядка: {pre: [{text, owner}], core: string[] | null (= рядок джерела), post: [{text, owner}]}. */
  parts(n, work = this.work) {
    const w = work.get(n);
    return { pre: w?.pre || [], core: w?.core ?? [this.src.get(n) ?? ''], post: w?.post || [] };
  }

  /** Рядки на місці рядка джерела n; з node — лише вставлене в node (чи в його нащадків). */
  line(n, work = this.work, node = null) {
    const w = work.get(n);
    if (!w) return [this.src.get(n) ?? ''];
    const keep = (e) => !node || !e.owner || within(e.owner, node);
    return [...w.pre.filter(keep).map((e) => e.text), ...(w.core ?? [this.src.get(n) ?? '']), ...w.post.filter(keep).map((e) => e.text)];
  }

  textOf(node, work = this.work) {
    return nodeLines(node).flatMap((n) => this.line(n, work, node)).join('\n');
  }

  apply(edit, work = this.work) {
    if (!edit) return;
    const get = (n) => work.get(n) || { pre: [], core: null, post: [] };
    if (edit.kind === 'replace') {
      const L = edit.lines;
      const add = edit.text === '' ? [] : String(edit.text).split('\n');
      const cover = edit.cover === undefined ? undefined : [].concat(edit.cover ?? []);
      const covered = (e) => cover === undefined || !e.owner || cover.some((c) => within(e.owner, c));
      const inside = L.some((n) => [...get(n).pre, ...get(n).post].some(covered));
      const now = L.map((n) => this.parts(n, work).core);
      // Рядок за рядком — лише коли кількість збігається і до цих рядків нічого не вставлено (інакше вставлене вже в тексті).
      const one = !inside && add.length === L.length && now.every((x) => x.length === 1);
      L.forEach((n, k) => {
        const w = get(n);
        work.set(n, { pre: w.pre.filter((e) => !covered(e)), core: one ? [add[k]] : k === 0 ? add : [], post: w.post.filter((e) => !covered(e)) });
      });
    } else if (edit.kind === 'before' || edit.kind === 'after') {
      const w = get(edit.line);
      const add = edit.add.map((text, k) => ({ text, owner: edit.owner || null, num: edit.nums?.list[k] == null ? null : { type: edit.nums.type, num: edit.nums.list[k] } }));
      // Кілька вставок біля того самого рядка — у порядку інструкцій або (at) за номером.
      const side = edit.kind === 'before' ? 'pre' : 'post';
      const k = edit.at ?? w[side].length;
      work.set(edit.line, { ...w, [side]: [...w[side].slice(0, k), ...add, ...w[side].slice(k)] });
    } else if (edit.kind === 'several') {
      for (const e of edit.edits) this.apply(e, work);
    } else if (edit.kind === 'renum') {
      // Новий номер — лише в рядку, якого ще не змінювали (нова редакція має свій номер).
      for (const { line, from, to } of edit.lines) {
        const src = this.src.get(line);
        const re = new RegExp(`^(\\s*)${String(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[.)]\\s)`, 'u');
        const w = get(line);
        work.set(line, { ...w, core: this.parts(line, work).core.map((t) => (t === src ? t.replace(re, `$1${to}`) : t)) });
      }
    }
  }

  /** Текст вузла, якби правку застосували (чернетка не змінюється). */
  preview(edit, node) {
    const w = new Map(this.work);
    this.apply(edit, w);
    return this.textOf(node, w);
  }
}

const WORD_OPS = new Set(['replace_words', 'delete_words', 'insert_after_words']);

/**
 * Рядки таблиці в тексті бази розірвано («2.», а назва — наступним рядком): абзаци після такого рядка проєкт рахує інакше, ніж сервер, тож який
 * абзац він має на увазі, не видно (#279). Пояснення або null — коли абзацу зміна не називає чи він вище за перший такий рядок.
 */
function tornRowsNote(doc, ins) {
  const last = ins.target?.findLast((x) => x.type !== 'sentence');
  const it = ins.op === 'insert_element' && ins.insert?.type === 'subpara' ? ins.insert : null;
  const n = it ? (it.after?.at(-1)?.type === 'subpara' ? plainInt(it.after.at(-1).num) + 1 : it.nums?.length ? plainInt(it.nums[0]) : null) : last?.type === 'subpara' ? plainInt(last.num) : null;
  const host = it ? ins.target : ins.target?.slice(0, ins.target.indexOf(last));
  if (!n || !host?.length) return null;
  const loc = find(doc, ins, host);
  const at = loc.found ? ownLines(loc.node).findIndex((x) => /^[«"“„]?\d{1,4}[.)]$/u.test(x.text.trim())) : -1;
  return at >= 0 && at + 1 < n ? `У «${loc.path}» номери рядків таблиці стоять у тексті бази окремими рядками, тож який абзац ${displayNum(String(n))}, не видно — перевірте вручну` : null;
}

/**
 * «абзац другий пункту 3 частини 5», а в пункті 3 абзац один: рядок після останнього пункту («5. …: 1) …; 2) …; 3) ….
 * Перелік оприлюднюють …») у тексті акта належить частині, а проєкт вважає його абзацом останнього пункту. Обидва прочитання
 * трапляються в практиці — не стверджуємо помилку: «перевірте, чи це той абзац», текст до і після зміни людина бачить.
 */
/** Рядки батьківського елемента після останнього дочірнього x (без нових дочірніх після нього) або null. */
function trailingLines(x) {
  const parent = x?.parent;
  if (!parent?.items || !x.children || x.children.length) return null;
  const at = parent.items.findIndex((it) => it.kind === 'child' && it.node === x);
  if (at < 0 || parent.items.slice(at + 1).some((it) => it.kind === 'child')) return null;
  const lines = parent.items.slice(at + 1).filter((it) => it.kind === 'line');
  return lines.length ? lines : null;
}

function trailingRetry(doc, ins, draft, renumber) {
  const i = ins.target.map((s) => s.type).lastIndexOf('subpara');
  if (i < 1 || i !== ins.target.length - 1 || !/^\d+$/.test(String(ins.target[i].num))) return null;
  const r0 = refFor(doc, ins, ins.target.slice(0, i));
  if (r0.error) return null;
  const host = locate(doc, r0.ref);
  const x = host.found ? host.node : null;
  // Рядки батьківського елемента одразу після цього — до наступного дочірнього.
  const tail = tailLines(x);
  if (!tail || tail.parent !== x.parent) return null;
  const { parent, lines: trailing } = tail;
  const n = Number(ins.target[i].num);
  const k = n - tail.from; // котрий рядок після пункту
  if (k < 1 || k > trailing.length) return null;
  const line = trailing[k - 1];
  // Рядок після примітки «{Пункт 3 … виключено}» (#213): пояснення — про виключений пункт.
  const why = tail.gone && line.n >= tail.cutAt ? cutNoteText(line, x, tail) : null;
  const m = parent.own.findIndex((it) => it.n === line.n) + 1;
  let r;
  if (m > 0) r = applyInstruction(doc, { ...ins, target: [...ins.target.slice(0, i - 1), { type: 'subpara', num: String(m) }] }, { draft, renumber });
  else if (why && !['insert_element', 'replace_elements'].includes(ins.op)) {
    // Вищий елемент — документ, розділ чи стаття: рядків поза його пунктами абзацами не рахуємо, тож пробуємо сам рядок.
    const node = { ...pseudo('subpara', `${x.eId}__subpara_${n}`, [line]), num: String(n), parent: x };
    r = { ...applyInstruction(doc, ins, { draft, renumber, at: { found: true, node, eId: node.eId, path: `${host.path} → абзац ${n}`, ref: r0.ref } }), info: undefined };
  } else return null;
  // check_element (наприклад, closerSibling) лишається попередженням: його причина йде в перелік разом із підказкою.
  if (r.status !== 'ok' && r.status !== 'check_element') return null;
  return result(ins, 'check_element', {
    ...r, status: 'check_element', ok: false, label: 'перевірте, чи це той абзац', warning: true, edit: null,
    problems: [...(r.problems || []), why ? `${why} Якщо вважати цей рядок абзацом ${GEN[x.type] || x.type} ${displayNum(x.num)}, як у проєкті, зміна виконується — перевірте, чи це той абзац`
      : `у тексті акта ${nameOf(x.type, x.num)} має ${tail.from === 1 ? 'один абзац' : `абзаців: ${tail.from}`}, а рядок після нього належить «${nodePath(parent)}» (там це абзац ${m}); якщо вважати цей рядок абзацом ${GEN[x.type] || x.type} ${displayNum(x.num)}, як у проєкті, зміна виконується — перевірте, чи це той абзац`],
  });
}

/**
 * Застереження до зміни самого пункту x (нова редакція, виключення, новий абзац у кінці, слова), коли одразу за ним стоїть рядок, який може бути і
 * його абзацом (#213): зміна виконується, але цього рядка не зачіпає. look — лише коли ці слова є і в рядку. Немає такого рядка — порожньо.
 */
function goneTailNote(x, what, look = null) {
  const row = goneTail(x, look == null ? null : (text) => findWords(text, look).length > 0);
  return row ? [`${what}. ${row.why} Перевірте, чи не стосується зміна і цього рядка`] : [];
}

/** at — уже знайдений елемент (trailingRetry: рядок, якого за посиланням не знайти). */
export function applyInstruction(doc, ins, { draft = new Draft(doc), renumber = null, at = null } = {}) {
  if (ins.status === 'unsupported') return result(ins, 'unsupported', { problems: [ins.reason] });
  if (ins.status !== 'parsed') return result(ins, 'unrecognized', { problems: [ins.reason || 'інструкцію не розпізнано'] });
  if (ins.op === 'renumber') return result(ins, 'unrecognized', { problems: ['перенумерація перевіряється разом із попередньою зміною (applyAll)'] });
  const torn = WORD_OPS.has(ins.op) ? null : tornRowsNote(doc, ins);
  if (torn) return result(ins, 'unrecognized', { ref: ins.targetRef, problems: [torn] });
  if (ins.op === 'insert_element') {
    const r = applyInsert(doc, ins, draft, renumber);
    // Номера в самій зміні не названо, його взято з нового тексту (nameNew): не підійшов — ще не помилка проєкту.
    if (!ins.insert.numsFromText || r.status !== 'numbering') return r;
    return { ...r, status: 'unrecognized', label: STATUS_LABEL.unrecognized, problems: [...r.problems, `номер «${ins.insert.nums.map(displayNum).join(', ')}» узято з тексту нового елемента, у самій зміні його не названо, — перевірте вручну`] };
  }
  if (ins.op === 'replace_elements') return applyReplaceElements(doc, ins, draft);

  const loc = at || find(doc, ins, ins.target);
  const ref = loc.ref;
  // Назву чи частину акта не впізнали в тексті — це не помилка проєкту, а межа сервера: «не розпізнано».
  if (!loc.found) return result(ins, loc.special ? 'unrecognized' : 'no_element', { ref, problems: [loc.error], ...(loc.countDoubt && { countDoubt: true }) });
  let oldText = draft.textOf(loc.node);
  let lines = nodeLines(loc.node);
  let textNode = loc.node;
  // Крапковий елемент із вкладеними крапковими («підпункт 39.2.2» і його 39.2.2.1 … 39.2.2.12): «викласти в такій
  // редакції» і зміни слів стосуються його власного тексту — вкладені підпункти є окремими елементами. Так — якщо нова
  // редакція не містить вкладених номерів, а слова є у власному тексті.
  if (loc.node.dotted && dottedDescendants(loc.node).length) {
    const own = pseudo(loc.node.type, loc.node.eId, dottedLines(loc.node).map(({ it }) => it));
    const ownText = draft.textOf(own);
    const depth = loc.node.num.split('.').length;
    const deeper = String(ins.content?.[0] ?? '').split('\n').some((l) => (leadingNum(l)?.split('.').length ?? 0) > depth);
    const look = ins.op === 'insert_after_words' ? ins.words?.after : ins.words?.old;
    const useOwn = ins.op === 'restate' ? !deeper : WORD_OPS.has(ins.op) && look != null && findWords(ownText, look).length > 0;
    if (useOwn) {
      oldText = ownText;
      lines = nodeLines(own);
      textNode = own;
    }
  }
  const base = { ref, eId: loc.eId || null, path: loc.path, oldText };
  const ok = (newText, extra = {}) => result(ins, 'ok', { ...base, newText, edit: withNode({ kind: 'replace', lines, text: newText }, 'cover', textNode), ...extra });
  const isSpecial = SPECIAL.has(loc.node.type);
  // Речення: нове речення в елементі, нова редакція речення, виключення речення — лише в елементі з одного абзацу.
  if (ins.op === 'insert_sentence' || (loc.sentence && (ins.op === 'restate' || ins.op === 'delete_element'))) {
    return applySentence(ins, loc, draft, base);
  }
  if (loc.sentence && !['replace_words', 'delete_words', 'insert_after_words'].includes(ins.op)) {
    return result(ins, 'unrecognized', { ...base, problems: ['у межах речення сервер перевіряє лише зміни слів'] });
  }

  if (ins.op === 'delete_element') {
    if (isSpecial) return result(ins, 'unrecognized', { ...base, problems: ['виключення назви чи частини акта сервер не перевіряє'] });
    // Абзаци не є вузлами дерева: їх кількість — для перевірки «абзаци п'ятий – шостий вважати …» після виключення.
    const own = loc.node.type === 'subpara' ? (partedArticle(loc.node.parent) ? 0 : ownLines(loc.node.parent).length) : null;
    const subparas = own != null && Number(loc.node.num) > own ? wholeLines(loc.node.parent)?.length ?? own : own;
    return ok('', { problems: goneTailNote(loc.node, 'рядок після цього елемента лишається в тексті'), info: { type: typeAsNamed(loc.node, ins.target), num: loc.node.num, parent: loc.node.parent, subparas } });
  }

  if (ins.op === 'restate' && loc.owner) {
    // «назву статті 292 викласти в такій редакції: «Стаття 292. …»» — номер у новій назві має бути той самий;
    // без «Стаття 292.» — номер лишається з чинного заголовка.
    const content = (ins.content?.[0] ?? '').replace(/\s+/gu, ' ').trim();
    const own = loc.owner;
    const head = cyrillicLook(content).match(/^(Стаття|Глава|Розділ|Підрозділ)\s+([^\s.]+)\.?(?:\s|$)/iu);
    const wasLen = cyrillicLook(oldText).match(/^(?:Стаття|Глава|Розділ|Підрозділ)\s+[^\s.]+\.?\s*/iu)?.[0].length;
    if (head) {
      const have = [own.num, own.rawNum].filter(Boolean).map((x) => String(x).toUpperCase());
      const w = head[2].toUpperCase();
      if (!have.includes(w) && !have.map(digitsOf).includes(digitsOf(w) || '—')) {
        return result(ins, 'numbering', { ...base, newText: content, problems: [`назва — ${nameOf(own.type, own.num)}, а нова назва починається з «${head[1]} ${head[2]}»`] });
      }
      return ok(content);
    }
    if (!wasLen || oldText.includes('\n')) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити, як скласти нову назву з чинним номером'] });
    return ok(`${oldText.slice(0, wasLen).replace(/\s*$/u, ' ')}${content}`);
  }
  if (loc.owner && ins.op === 'delete_element') return result(ins, 'unrecognized', { ...base, problems: ['виключення назви сервер не перевіряє'] });

  if (ins.op === 'restate') {
    const content = ins.content?.[0] ?? '';
    const want = leadingNum(content);
    const node = loc.node;
    // Один текст на кілька елементів (sharedText): чий це номер і до чого текст ближчий, не звіряємо — applyAll скаже «перевірте».
    if (want && node.type !== 'subpara' && !isSpecial && !ins.sharedText) {
      // Після «пункти 5–27 вважати 4–26» нова редакція чинного пункту 5 починається з «4.» — це його новий номер.
      const projLast = ins.projectTarget?.[ins.projectTarget.length - 1];
      // Частина перша статті без слова «Стаття» починається з номера самої статті: «231. Військовослужбовці …».
      const owner = node.type === 'para' && node.num === '1' && node.parent?.bare ? node.parent : node;
      const have = [owner.num, owner.rawNum, projLast?.type === node.type ? projLast.num : null].filter(Boolean);
      const same = /^\d/.test(want) ? have.map(digitsOf).includes(digitsOf(want)) : have.includes(want);
      if (!same) return result(ins, 'numbering', { ...base, newText: content, problems: [`елемент — ${nameOf(node.type, node.num)}, а нова редакція починається з номера «${want}»`] });
    }
    // Абзац перший пункту в новій редакції без номера («Під час …») — номер пункту лишається («9. Під час …»).
    // Так само частина перша статті, записаної без слова «Стаття» («29. Командир …»).
    const first = node.num === '1' && (node.type === 'subpara' || (node.type === 'para' && node.parent?.bare));
    const prefix = first && !want ? oldText.match(/^\s*(\d+(?:-\d+)?(?:\.\d+(?:-\d+)?)*[.)]\s+)/)?.[1] || '' : '';
    const newText = prefix + content;
    // Нова редакція зовсім не схожа на чинну — найчастіше проєкт готували до старішої редакції, і номер елемента змістився.
    // Це попередження: людина бачить обидва тексти і вирішує сама. Короткі елементи (до 8 слів) не перевіряємо —
    // там повна заміна тексту звичайна.
    const words = oldText.split(/\s+/).filter(Boolean).length;
    // Абзац: нова редакція значно ближча до іншого абзацу того самого елемента — імовірно, розробник рахував абзаци інакше
    // (ненумеровані частини статті, виключені абзаци). Мовчки не застосовуємо: людина бачить обидва абзаци.
    const closer = node.type === 'subpara' && words > SHORT_ELEMENT_WORDS && !ins.sharedText ? closerSibling(node, oldText, content) : null;
    if (closer) {
      return result(ins, 'check_element', {
        ...base, newText, warning: true, label: 'перевірте, чи це той абзац',
        problems: [`нова редакція значно ближча до абзацу ${closer.num} («${closer.text.slice(0, 90)}${closer.text.length > 90 ? '…' : ''}»), ніж до абзацу ${displayNum(node.num)} — перевірте, чи це той абзац (можливо, абзаци рахували інакше: ненумеровані частини, виключені абзаци)`],
      });
    }
    if (words > SHORT_ELEMENT_WORDS && !ins.sharedText && similarity(oldText, content) < 0.25) {
      return result(ins, 'check_element', { ...base, newText, warning: true, problems: ['нова редакція майже не має спільних слів із чинним текстом — перевірте, чи це той елемент (можливо, проєкт готували до іншої редакції акта)'] });
    }
    const r = ok(newText, { problems: goneTailNote(node, 'нова редакція не зачіпає рядка після цього елемента') });
    if (ins.contentIntro) {
      // Повторений у тексті вступ батьківського пункту інструкція не змінює: якщо він інший, ніж чинний, — кажемо.
      const p = node.parent;
      const cur = p?.own?.[0]?.text;
      if (!cur || normalizeForMatch(cur).t !== normalizeForMatch(ins.contentIntro).t) {
        r.problems.push(`перед новою редакцією повторено вступ (${ins.contentIntro.slice(0, 80)}…), який інструкція не змінює, а в чинному тексті він інший — перевірте`);
      }
    }
    return r;
  }

  const w = ins.words || {};
  if (ins.op === 'append_words') {
    const parts = oldText.split('\n');
    if (parts.length !== 1) return result(ins, 'unrecognized', { ...base, problems: [`в елементі ${parts.length} абзаців — незрозуміло, до якого додати слова`] });
    const m = oldText.match(/^([\s\S]*?)([.;:,]?)\s*$/u);
    const add = String(w.new ?? '').trim();
    return ok(`${m[1]}${/^[,.;:)]/.test(add) ? '' : ' '}${add}${m[2]}`, { problems: goneTailNote(loc.node, 'слова сервер додає перед рядком, що стоїть після цього елемента') });
  }
  const look = ins.op === 'insert_after_words' ? w.after : w.old;
  let hits = findWords(oldText, look);
  // «у пункті 12 цифри «12» замінити …»: номер самого пункту («12)», «Стаття 12.») — не входження цифр у тексті.
  if (hits.length && /^[\d\s.,-]+$/u.test(String(look ?? ''))) {
    const marks = [];
    let pos = 0;
    for (const line of oldText.split('\n')) {
      // Лише номер із крапкою чи дужкою («12.», «12)», «73.3.1») — абзац «10 відсотків …» починається не з номера.
      const m = cyrillicLook(line).match(/^\s*(?:Стаття\s+\d+(?:[-.]\d+)*\.?|\d+(?:\.\d+)+\.?|\d+(?:-\d+)*[.)])\s/u);
      if (m) marks.push([pos, pos + m[0].length]);
      pos += line.length + 1;
    }
    hits = hits.filter((h) => !marks.some(([a, b]) => h.start >= a && h.end <= b));
  }
  if (loc.sentence) {
    // «у другому реченні абзацу першого»: слова шукаємо лише в цьому реченні.
    const spans = sentenceSpans(oldText);
    const s = spans[loc.sentence - 1];
    if (!s) return noSentence(ins, loc, base, spans.length, loc.sentence);
    hits = hits.filter((h) => h.start >= s.start && h.end <= s.end);
    const glue = hits.length ? null : glueOf(oldText.slice(s.start, s.end), look);
    if (glue) return result(ins, 'unrecognized', { ...base, problems: [glueNote(look, glue)] });
    if (!hits.length) return result(ins, ins.sharedQuote ? 'unrecognized' : 'no_words', { ...base, problems: [`у реченні ${loc.sentence} немає слів «${look}»`] });
  }
  if (!hits.length) {
    // Абзац частини з пунктами: проєкт часто рахує абзаци разом із рядками пунктів «1)», «2)» … Якщо за такого рахунку
    // слова є саме в абзаці N, це не помилка, а інший спосіб лічби — попереджаємо, людина бачить текст і вирішує.
    const alt = isSpecial ? null : altSubpara(draft, loc.node, look);
    if (alt) {
      return result(ins, 'check_element', {
        ...base, label: 'перевірте лічбу абзаців', oldText: alt.text, newText: wordsEdit(alt.text, alt.hit, ins.op, w), warning: true,
        problems: [`якщо рахувати абзаци разом із рядками пунктів (1), 2) …), ${nameOf('subpara', loc.node.num)} — це рядок «${alt.text.slice(0, 80)}${alt.text.length > 80 ? '…' : ''}», і слова є саме там; перевірте, чи це той абзац`],
      });
    }
    // Слова є лише в рядках після примітки про виключений пункт: чиї вони, не видно (#213) — не «слів немає».
    const tail = isSpecial || loc.sentence ? null : goneTail(loc.node, (text) => findWords(text, look).length > 0);
    if (tail) {
      const found = findWords(tail.text, look);
      return result(ins, 'check_element', {
        ...base, label: 'перевірте, чи це той абзац', oldText: tail.text, ...(found.length === 1 && { newText: wordsEdit(tail.text, found[0], ins.op, w) }), warning: true,
        problems: [`у самому елементі слів «${look}» немає, а після нього — є${found.length > 1 ? ` (${found.length} рази)` : ''}. ${tail.why} Перевірте, чи це той абзац`],
      });
    }
    // «слова та знаки «старшого ( )»» — порожні дужки означають «дужки без того, що в них»: так сервер не шукає.
    if (/\(\s*\)/u.test(String(look ?? ''))) {
      return result(ins, 'unrecognized', { ...base, problems: [`у словах «${look}» порожні дужки — імовірно, виключаються лише дужки без їхнього вмісту; сервер так не перевіряє — перевірте вручну`] });
    }
    if (TORN_WORDS.test(String(look ?? ''))) return result(ins, 'unrecognized', { ...base, problems: [`в елементі немає слів «${look}», але цифри в них схожі на відірвані надрядкові номери: ${LOST_SUP}`] });
    const glue = glueOf(oldText, look);
    const near = glue && !isSpecial && /\p{L}/u.test(look) ? wordsHint(draft, loc.node, look) : null; // саме число є будь-де — підказка збивала б
    if (glue) return result(ins, 'unrecognized', { ...base, problems: [glueNote(look, glue), ...(near ? [near] : [])] });
    const torn = isSpecial ? null : tornRowsNote(doc, ins);
    if (torn) return result(ins, 'unrecognized', { ...base, problems: [`в елементі немає слів «${look}». ${torn}`] });
    if (ins.sharedQuote) return result(ins, 'unrecognized', { ...base, problems: [`в елементі немає слів «${look}»; у тексті змін лапок відкрито більше, ніж закрито, тож де ці слова закінчуються, не видно — перевірте вручну`] });
    const cell = isSpecial || loc.sentence || ins.column ? null : cellAfter(doc, loc.node, look);
    if (cell) return result(ins, 'unrecognized', { ...base, problems: [`в елементі немає слів «${look}», але вони є в рядку «${cell.slice(0, 80)}» одразу після нього — схоже на комірку таблиці; перевірте вручну`] });
    const hint = isSpecial ? null : wordsHint(draft, loc.node, look);
    return result(ins, 'no_words', { ...base, problems: [`в елементі немає слів «${look}»`, ...(hint ? [hint] : [])] });
  }
  if (hits.length > 1) return result(ins, 'many_words', { ...base, label: `слова трапляються ${hits.length} рази — уточнити`, problems: [`слова «${look}» трапляються ${loc.sentence ? `у реченні ${loc.sentence}` : 'в елементі'} ${hits.length} рази`] });
  // Ті самі слова є і в рядку, про який не видно, чий він (#213): якщо це абзац цього пункту, слова трапляються двічі.
  const twice = loc.sentence ? [] : goneTailNote(loc.node, `слова «${look}» є і в елементі, і в рядку після нього`, look);
  if (twice.length) return result(ins, 'check_element', { ...base, label: 'перевірте, чи це той абзац', newText: wordsEdit(oldText, hits[0], ins.op, w), warning: true, problems: twice });
  // Край проміжку, а поруч — те саме число з маленькою цифрою («310-313, 313-2»): у PDF проєкту «313²» стає «313», тож яке з них, не видно (#282).
  const span = loc.sentence ? sentenceSpans(oldText)[loc.sentence - 1] : null;
  const near = span ? oldText.slice(span.start, span.end) : oldText;
  const twin = hits[0].edge ? indexedTwin(near, look) : null;
  if (twin) return result(ins, 'unrecognized', { ...base, problems: [`«${look}» в елементі — край проміжку, але є й «${twin}»: можливо, у проєкті загублено маленьку цифру. Перевірте вручну, яке число змінює проєкт`] });
  // «Статтями 3-10 і 12 … 5 - 10 днів», цифри «10»: перше місце — проміжок чи 3¹⁰, не видно; якщо проміжок, «10» тут двічі.
  const other = hits[0].edge ? glueOf(splitRanges(near) ?? near, look) : null;
  if (other) return result(ins, 'unrecognized', { ...base, problems: [`«${look}» в елементі — край проміжку, але є й «${other}», і не видно, чи це теж проміжок. Перевірте вручну, яке число змінює проєкт`] });
  const edited = wordsEdit(oldText, hits[0], ins.op, w);
  // «Цифри «167» виключити» у «164 - 167»: лишається «164 -».
  const bareDash = () => new RegExp(`^\\s*${RANGE_DASH}`, 'u').test(oldText.slice(hits[0].end)) || new RegExp(`${RANGE_DASH}\\s*$`, 'u').test(oldText.slice(0, hits[0].start));
  if (ins.op === 'delete_words' && hits[0].edge && bareDash()) {
    return result(ins, 'unrecognized', { ...base, problems: [`«${look}» — край проміжку: якщо виключити лише це число, лишиться риска без нього. Перевірте, що саме виключає проєкт`] });
  }
  // «цифри «167» замінити цифрами «167»»: нічого не змінюється — у PDF загубилася маленька цифра («167²»).
  if (ins.op === 'replace_words' && edited === oldText) return result(ins, 'unrecognized', { ...base, problems: [`«${look}» замінюють на те саме «${w.new}» — перевірте проєкт${/\d/.test(look) ? ': можливо, загубилася маленька цифра (надрядковий номер)' : ''}`] });
  return ok(edited);
}

/** Речення з таким номером в елементі немає. Після елемента стоїть рядок, який може бути і його абзацом (#213), — речення може бути там: «перевірте». */
function noSentence(ins, loc, base, have, nth) {
  const why = `в елементі речень: ${have}; немає речення ${nth}`;
  const tail = goneTail(loc.node);
  if (!tail) return result(ins, 'no_element', { ...base, problems: [why] });
  return result(ins, 'check_element', { ...base, label: 'перевірте, чи це той абзац', oldText: tail.text, warning: true, problems: [`${why}. ${tail.why} Перевірте, чи це речення не там`] });
}

/** Текст після зміни слів (заміна, виключення, доповнення після слів) у знайденому місці. */
function wordsEdit(oldText, { start, end }, op, w) {
  let left = oldText.slice(0, start);
  const right = oldText.slice(end);
  if (op === 'replace_words') return left + String(w.new ?? '') + right;
  if (op === 'delete_words') {
    if (/\s$/.test(left) && /^(\s|[,.;:)]|$)/.test(right)) left = left.replace(/\s+$/, '');
    return left + right;
  }
  const add = String(w.new ?? '').trim();
  return oldText.slice(0, end) + (/^[,.;:)]/.test(add) ? '' : ' ') + add + (!right || /^[\s,.;:)]/.test(right) ? '' : ' ') + right;
}

/**
 * «Абзац N частини …», де частина має пункти, а слів в абзаці N (рахуючи без пунктів) немає: абзац N, якщо рахувати всі
 * рядки частини разом із пунктами. Повертає {text, hit}, коли слова є там рівно один раз.
 */
function altSubpara(draft, node, look) {
  if (node.type !== 'subpara' || !node.parent) return null;
  const parent = node.parent;
  if (!parent.children?.some((c) => c.type === 'point' || c.type === 'subpoint' || c.type === 'item')) return null;
  const heads = new Set(parent.items.filter((it) => it.kind === 'heading').map((it) => it.n));
  const all = nodeLines(parent).filter((n) => !heads.has(n));
  const n = all[Number(node.num) - 1];
  if (n == null || n === node.lineStart) return null;
  const texts = draft.line(n);
  if (texts.length !== 1) return null;
  const hits = findWords(texts[0], look);
  return hits.length === 1 ? { text: texts[0], hit: hits[0] } : null;
}

/**
 * Підказка до «немає слів»: де вони є насправді. Спершу — у самому елементі з іншим регістром, розділовими знаками чи
 * пробілами; інакше — в інших елементах того самого документа (найчастіше номер елемента змістився).
 */
function wordsHint(draft, node, look) {
  const letters = (s) => {
    const t = [];
    const map = [];
    const src = normalizeForMatch(s);
    for (let i = 0; i < src.t.length; i++) {
      if (/[\p{L}\d]/u.test(src.t[i])) {
        t.push(src.t[i].toLowerCase());
        map.push(src.map[i]);
      }
    }
    return { t: t.join(''), map };
  };
  const old = draft.textOf(node);
  const L = letters(old);
  const P = letters(look).t;
  if (P.length >= 3) {
    const i = L.t.indexOf(P);
    // Частина більшого числа — не підказка: «1000» у «1 000 000» (без пробілів «1000000»).
    const cut = i >= 0 && ((/\d/.test(P[0]) && /\d/.test(L.t[i - 1] || '')) || (/\d/.test(P[P.length - 1]) && /\d/.test(L.t[i + P.length] || '')));
    if (i >= 0 && !cut && L.t.indexOf(P, i + 1) < 0) return `в елементі є: «${old.slice(L.map[i], L.map[i + P.length - 1] + 1)}» (інший регістр, розділові знаки чи пробіли)`;
  }
  // Шукаємо від найближчого: в інших абзацах того самого пункту, далі в статті, … до всього документа.
  const inside = new Set(nodeLines(node));
  const seen = new Set(inside);
  const where = [];
  const walk = (n) => {
    for (const it of n.items) {
      if (it.kind === 'child') walk(it.node);
      else if (it.kind === 'line' && !seen.has(it.n)) {
        seen.add(it.n);
        if (draft.line(it.n).some((t) => findWords(t, look).length) && !where.includes(n)) where.push(n);
      }
    }
  };
  // В акті зі статтями — лише в межах статті: збіг в іншій статті кодексу частіше випадковий, ніж підказка.
  const inArticle = (() => {
    for (let x = node; x; x = x.parent) if (x.type === 'article') return true;
    return false;
  })();
  for (let up = node.parent; up; up = up.type === 'attachment' || (inArticle && up.type === 'article') ? null : up.parent) {
    walk(up);
    // Фраза, що трапляється в багатьох місцях («примусових заходів медичного характеру»), нічого не підказує — мовчимо.
    if (where.length > 2) return null;
    if (where.length) return `ці слова є в: ${where.map((n) => nodePath(n)).join('; ')} — можливо, номер елемента в проєкті інший`;
  }
  return null;
}

/** Рядок таблиці (саме число), якого розмітка не віднесла до жодного елемента, хоч він стоїть у цьому елементі чи одразу після нього (#272). */
function cellAfter(doc, node, look) {
  const mine = nodeLines(node);
  if (!mine.length) return null;
  const owned = new Set([doc.root, ...doc.attachments].filter(Boolean).flatMap((x) => nodeLines(x)));
  const last = Math.max(...mine);
  const next = Math.min(...[...owned].filter((n) => n > last), Infinity);
  return (doc.lines || []).find((l) => l.n > mine[0] && l.n < next && !owned.has(l.n) && /^[\d\s.,]+$/u.test(l.text) && findWords(l.text, look).length)?.text.trim() || null;
}

/** Єдиний рядок норми в елементі (без заголовка статті), як він зараз у чернетці: {n, text} або null. */
function singleLine(draft, node) {
  const heads = new Set(node.items.filter((it) => it.kind === 'heading').map((it) => it.n));
  const ns = nodeLines(node).filter((n) => !heads.has(n));
  if (ns.length !== 1) return null;
  const now = draft.line(ns[0], draft.work, node);
  return now.length === 1 ? { n: ns[0], text: now[0] } : null;
}

/** «доповнити реченням …», «речення друге викласти (замінити реченням) …», «речення друге виключити». */
function applySentence(ins, loc, draft, base) {
  const one = singleLine(draft, loc.node);
  if (!one) return result(ins, 'unrecognized', { ...base, problems: ['в елементі кілька абзаців — сервер не визначає, у якому з них речення'] });
  const text = one.text;
  const spans = sentenceSpans(text);
  const nth = ins.op === 'insert_sentence' ? ins.afterSentence : loc.sentence;
  const s = nth ? spans[nth - 1] : null;
  if (nth && !s) return noSentence(ins, loc, base, spans.length, nth);
  const add = (ins.content || []).join(' ').replace(/\s+/gu, ' ').trim();
  let line;
  if (ins.op === 'insert_sentence') {
    if (!add) return result(ins, 'unrecognized', { ...base, problems: ['немає тексту нового речення'] });
    if (s) line = `${text.slice(0, s.end)} ${add}${text.slice(s.end)}`;
    else {
      // Нове речення — у кінці; елемент має закінчуватися реченням (а не «;» переліку чи «:»).
      if (!/[.!?…][»"”)]*\s*$/u.test(text)) return result(ins, 'unrecognized', { ...base, problems: ['елемент не закінчується крапкою — незрозуміло, куди додати речення'] });
      line = `${text.replace(/\s+$/u, '')} ${add}`;
    }
  } else if (ins.op === 'restate') {
    if (!add) return result(ins, 'unrecognized', { ...base, problems: ['немає тексту нової редакції речення'] });
    line = `${text.slice(0, s.start)}${add}${text.slice(s.end)}`;
  } else {
    let a = s.start;
    let b = s.end;
    while (/\s/.test(text[b] || '')) b++;
    if (b >= text.length) while (a > 0 && /\s/.test(text[a - 1])) a--;
    line = text.slice(0, a) + text.slice(b);
  }
  const edit = withNode({ kind: 'replace', lines: [one.n], text: line }, 'cover', loc.node);
  const problems = ins.op === 'insert_sentence' && !nth ? goneTailNote(loc.node, 'речення сервер додає перед рядком, що стоїть після цього елемента') : [];
  return result(ins, 'ok', { ...base, newText: draft.preview(edit, loc.node), edit, problems });
}

// Виключений елемент часто лишається в тексті бази лише приміткою: «{Підпункт 258 пункту 4 виключено на підставі …}».
// Слово — у називному чи знахідному відмінку («пункту 4» у тій самій примітці — не той елемент).
const EXCLUDED_WORD = { subpoint: 'підпункт(?:и)?', item: 'підпункт(?:и)?', point: 'пункт(?:и)?', article: 'статт[юі]|стаття' };

/** Номери елементів виду type, які примітки в межах parent називають виключеними. */
function excludedNums(parent, type) {
  const out = new Set();
  const w = EXCLUDED_WORD[type];
  if (!w) return out;
  const re = new RegExp(`(?:^|[\\s{])(${w})\\s+(\\d+(?:\\s*(?:[-–—,]|і|та)\\s*\\d+)*)(?=[\\s,])[^{};]*?виключ`, 'giu');
  const walk = (node) => {
    for (const note of node.notes || []) {
      for (const m of noteText(note).matchAll(re)) {
        const parts = m[2].split(/\s*(?:,|\sі\s|\sта\s)\s*/u);
        const pairOf = (part) => part.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
        for (const part of parts) {
          const sup = part.match(/^(\d+)-(\d+)\s*[-–—]\s*\1-(\d+)$/); // «Підпункти 3-1 - 3-4» — з 3¹ по 3⁴
          for (let k = Number(sup?.[2]); k <= Math.min(Number(sup?.[3]), 200); k++) out.add(`${sup[1]}-${k}`);
          const r = pairOf(part);
          // «Підпункт 3-1», «Підпункти 1-2 і 1-3» — 3¹, 1² і 1³; «Підпункти 4-6» — з 4 по 6.
          if (r && (!/[иі]$/iu.test(m[1]) || Number(r[2]) <= Number(r[1]) || parts.filter((x) => pairOf(x)?.[1] === r[1]).length > 1)) {
            out.add(`${r[1]}-${r[2]}`);
            continue;
          }
          if (r && Number(r[2]) > Number(r[1]) && Number(r[2]) - Number(r[1]) < 200) {
            for (let k = Number(r[1]); k <= Number(r[2]); k++) out.add(String(k));
          } else if (/^\d+$/.test(part)) out.add(part);
        }
      }
    }
    for (const c of node.children || []) walk(c);
  };
  walk(parent);
  return out;
}

/** Крапкові номери, які примітки в межах вузла називають виключеними: «{Підпункт 14.1.12 пункту 14.1 … виключено …}». */
function excludedDotted(node) {
  const out = new Set();
  const re = /(?:^|[\s{])(?:під)?пункт\p{L}*\s+(\d+(?:\.\d+)+(?:-\d+)?(?:\s*(?:[-–—,]|і|та)\s*\d+(?:\.\d+)+(?:-\d+)?)*)(?=[\s,])[^{};]*?виключ/giu;
  const walk = (n) => {
    for (const note of n.notes || []) {
      for (const m of noteText(note).matchAll(re)) {
        for (const part of m[1].split(/\s*(?:,|\sі\s|\sта\s)\s*/u)) {
          const r = part.match(/^(\d+(?:\.\d+)*)\.(\d+)\s*[-–—]\s*(\d+(?:\.\d+)*)\.(\d+)$/);
          if (r && r[1] === r[3] && Number(r[4]) > Number(r[2]) && Number(r[4]) - Number(r[2]) < 200) {
            for (let k = Number(r[2]); k <= Number(r[4]); k++) out.add(`${r[1]}.${k}`);
          } else if (isDotted(part)) out.add(part);
          const sup = part.match(/^(\d+(?:\.\d+)+)-(\d+)\s*[-–—]\s*\1-(\d+)$/); // «14.1.2-1 - 14.1.2-4»
          for (let k = Number(sup?.[2]); k <= Math.min(Number(sup?.[3]), 200); k++) out.add(`${sup[1]}-${k}`);
        }
      }
    }
    for (const c of n.children || []) walk(c);
  };
  walk(node);
  return out;
}

/** Порядок крапкових елементів за останньою частиною номера: «71» < «71-1» < «71-2» < «72». */
const lastKey = (last) => String(last).split('-').map(Number);

/**
 * «16.», «161.», «18.»: 161 між 16 і 18 — це 16¹, у якого в тексті бази немає піднятої цифри (17 виключено, тож розбір структури цього не довів, #272).
 * Доказ — менший номер далі (sure). Його немає, а проєкт додає пункт 17 після «16.», «161.» (fresh, #294) — мабуть, теж 16¹, але не доведено: «перевірте
 * місце». Без того й того номер лишається, яким є. gone(номер) — чи виключено такий елемент за примітками; num(елемент) — номер.
 * → Map: елемент → {key: [16, 1], num: '16-1', sure}.
 */
function fusedNums(list, { fresh = [], gone = () => false, num = (c) => c.num } = {}) {
  const out = new Map();
  const vals = list.map((c) => plainInt(num(c)));
  const news = fresh.map(numKey).filter(Boolean);
  const real = (v) => vals.some((x, k) => x === v && !out.has(list[k])) || gone(v);
  let prev = null; // основа попереднього номера: після 16¹ — 16
  vals.forEach((v, i) => {
    if (v == null) return;
    const [base, digit] = [Math.floor(v / 10), v % 10];
    if (prev != null && digit && (base === prev || (base > prev && !vals.includes(base)))) {
      const later = vals.slice(i + 1).some((x) => x != null && x > base && x < v);
      if (later || (!real(v - 1) && news.some((x) => cmpKey([base, digit], x) < 0 && x[0] < v))) {
        out.set(list[i], { key: [base, digit], num: `${base}-${digit}`, sure: later });
        prev = base;
        return;
      }
    }
    prev = v;
  });
  return out;
}

/** Номер для порядку: число («4», «4¹», «III») чи літера («б», «б¹»); порівнюємо лише одного виду. null — порядку не видно. */
function orderKey(type, num) {
  const plain = numKey(num);
  if (plain) return { kind: 'num', key: plain };
  const [, base, sup] = String(num ?? '').match(/^([^-.]+)((?:-\d+)*)$/u) || [];
  if (!base) return null;
  const rest = sup.split('-').filter(Boolean).map(Number);
  const whole = RANK[type] < RANK.article ? containerValue(base) : null;
  if (whole != null) return { kind: 'num', key: [whole, ...rest] };
  const at = [...base].length === 1 ? LIST_LETTERS.indexOf(base.toLowerCase()) : -1;
  return at < 0 ? null : { kind: 'letter', key: [at, ...rest] };
}

const ENDS_OPEN = /;\s*$/u;
const startsLower = (text) => /^[^\p{L}\d]*\p{Ll}/u.test(text);
const startsUpper = (text) => /^[^\p{L}\d]*\p{Lu}/u.test(text);
const LISTED = ['point', 'subpoint', 'item'];
/** «звітує», «оприлюднюють», «здійснюється», «веде», «встановлено», «зобов'язаний», «є» — ознака речення; у підрядному («Держвигадці, яка здійснює нагляд») — ні. */
const VERB = /(?:[аиую]ть|[бвджлнрт]ять|[аіую]є|ться|[аея]но|[ую]вати(?:ся)?|(?<!\p{L})(?:є|веде|може|несе|буде|бере|повин(?:ен|на|ні)|зобов.язан\p{L}*))(?!\p{L})/iu;
const DASHED = /\s[-–—]\s/u; // «Строк — три дні.»; у «заявникові — за три дні; / Держвигадці — щороку.» — ні
const hasVerb = (text) => VERB.test(text.replace(/,\s*(?:\p{L}+\s+){0,4}?(?:як(?:ий|а|е|і|ого|ої|их|ому|ій|им|ими|у|ою)|що|котр\p{L}*)(?!\p{L})[^,]*(?:,|$)/giu, ' '));
/**
 * Рядок text закінчує перелік items чи це вже абзац після нього: «заявникові; / Держвигадці.» — ще перелік, «записи; / Держатель звітує щороку.» — речення з
 * великої літери після рядків із малої. Без дієслова — перелік.
 */
const endsList = (text, items) => Boolean(leadingNum(text)) || !startsUpper(text) || !items.every((x) => startsLower(x.replace(/^\s*\S{1,4}\)\s*/u, ''))) || !(hasVerb(text) || (DASHED.test(text) && !items.some((x) => DASHED.test(x))));
/** «цього підпункту», «цей пункт», «цієї частини» — рядок сам називає елемент, до якого належить. */
const THIS_ONE = { point: 'ц(?:ей|ього|ьому|им)\\s+пункт', subpoint: 'ц(?:ей|ього|ьому|им)\\s+підпункт', item: 'ц(?:ей|ього|ьому|им)\\s+підпункт', para: 'ц(?:я|ю|ієї|ій|ією)\\s+частин' };
const saysThis = (text, node) => {
  const own = THIS_ONE[lawType(node)];
  return Boolean(own) && own !== THIS_ONE[node.parent && lawType(node.parent)] && new RegExp(`(?<!\\p{L})${own}`, 'iu').test(text);
};
/**
 * «2) зберігає записи;», а далі, хоч пункт і не закрито крапкою, — «Держатель звітує щороку.»: розбір лишає такий рядок підпункту 2, а може бути й загальним
 * абзацом (#294). Так само «Примітка. …» після останнього пункту. Рядки з першого такого. Останній рядок переліку в самому підпункті («2) …: / …; / ….») — ні,
 * хіба що це вже речення (endsList). Після пункту «5. …» абзац завжди його (чи його підпункту) — новий пункт 6 стає після нього.
 */
function looseTail(node) {
  if (!LISTED.includes(node.type) || node.dotted) return [];
  // «2) зберігає: / а) записи; / б) витяги; / Держатель …» — такий рядок розбір лишає останньому вкладеному.
  const inner = node.children.at(-1);
  const bracket = /^[^\s)]+\)/u.test(node.own[0]?.text.trim() ?? ''); // «2) …», а не «5. …»
  if (inner && !bracket) return [];
  if (inner) return nodeLines(inner).at(-1) === nodeLines(node).at(-1) ? looseTail(inner) : [];
  const k = node.own.findIndex((l, i) => {
    if (!i || /^Примітк[аи][\s.:]/u.test(l.text)) return i > 0;
    const items = node.own.slice(node.own.slice(0, i).findLastIndex((x) => /:\s*$/u.test(x.text)) + 1, i); // рядки переліку перед ним
    return bracket && ENDS_OPEN.test(node.own[i - 1].text) && startsUpper(l.text) && /\.\s*$/u.test(l.text) && (items.length === i || !endsList(l.text, items.map((x) => x.text)));
  });
  return k < 0 ? [] : node.own.slice(k).map((l) => l.n);
}

/**
 * Куди за номером стає новий елемент (#294): одразу за попереднім номером. prev, next — сусідні чинні елементи того самого виду (null — немає), all — рядки
 * елемента, який доповнюють, end — його останній рядок, name — «новий підпункт 3».
 * Рядок без номера після prev може бути і його продовженням, і загальним абзацом вище — «перевірте місце» (doubt), до чернетки не йде. Місце однозначне, коли:
 * – таких рядків немає або далі починається інший елемент: примітка чи заголовок розділу, після якого елементів цього виду немає (є — «перевірте місце»,
 *   якщо проєкт не каже «після статті 2», after);
 * – рядок сам каже «цей підпункт» або з малої літери продовжує перелік у самому prev («7) відомості: / …; / ….») — він належить prev, новий після нього;
 * – проєкт змінив крапку на «;» у кінці prev (перелік продовжується одразу за ним) чи в кінці самого рядка (тоді рядок — ще prev, новий після нього);
 *   в обох місцях — не видно. За рядком «Реєстр містить:» чи «а) …» починається інший перелік: «;» і «цей підпункт» у ньому вже не про prev;
 * – проєкт дає цим абзацам нові номери (moved — рядок першого з них): «абзаци шостий – восьмий вважати … восьмим – десятим», тож новий — перед ними.
 */
function placeByNumber({ draft, parent, type, name, want, prev, next, all, end, moved, after }) {
  // Місце біля рядка line серед того, що проєкт уже вставив: перед більшим номером того самого виду (greater), перед рядком без номера (row) чи перед
  // вставленим у вищий елемент. Вставлене в сам prev — його частина.
  const slot = (kind, line) => {
    const list = draft.parts(line)[kind === 'before' ? 'pre' : 'post'];
    let greater = false;
    let row = null;
    const at = list.findIndex((e) => {
      if (kind === 'after' && (!e.owner || !within(e.owner, parent))) return true;
      if (e.num) {
        const key = e.num.type === type ? orderKey(type, e.num.num) : null;
        return (greater = Boolean(key && want && key.kind === want.kind && cmpKey(key.key, want.key) > 0));
      }
      if (kind === 'before' || within(e.owner, prev)) return false;
      row = e.text;
      return true;
    });
    return { edit: { kind, line, ...(at >= 0 && { at }) }, greater, row };
  };
  const nextLine = next && nodeLines(next)[0];
  const usual = nextLine != null ? slot('before', nextLine).edit : { kind: 'after', line: end };
  const from = prev ? all.indexOf(nodeLines(prev).at(-1)) : -1;
  if (from < 0) return { edit: usual };
  const to = nextLine != null ? all.indexOf(nextLine) : all.indexOf(end) + 1;
  const loose = next ? [] : looseTail(prev);
  const left = (n) => draft.parts(n).core.some((x) => x.trim()); // рядок, якого проєкт не виключив
  const rows = [...loose, ...all.slice(from + 1, to)].filter(left);
  const here = slot('after', all[from - loose.length]);
  if (here.greater) return { edit: here.edit };
  if (!rows.length && here.row == null) return { edit: nextLine != null ? usual : here.edit };
  // Далі — інший елемент: розділ зі своїм заголовком, примітка. Перелік того самого виду, але інший («2) …» / «а) …»), — не ознака.
  const other = rows.length && here.row == null ? parent.children.flatMap(function own(c) { return within(prev, c) ? c.children.flatMap(own) : nodeLines(c)[0] === rows[0] ? [c] : []; })[0] : null;
  if (other && (other.rawNum != null || other.type === 'note' || RANK[other.type] < RANK.article) && (other.type !== type || other.dotted)) {
    if (RANK[other.type] >= RANK.article) return { edit: here.edit };
    // «Стаття 2», далі «Розділ II», «Стаття 3»: стаття 2¹ може і закінчувати розділ I, і починати розділ II. «Після статті 2» — місце назвав сам проєкт.
    const same = (num) => after?.type === type && normalizeNum(after.num) === normalizeNum(num);
    const added = draft.parts(here.edit.line).post.some((e) => e.num?.type === type && same(e.num.num)); // «після статті 2¹», яку вже додав проєкт
    const [of, head] = [genOf(type, added ? after.num : prev.num), `«${snippetOf(draft.src.get(rows[0]))}»`];
    if (next && !same(prev.num) && !added) {
      return { edit: here.edit, doubt: `після ${of} починається ${head}. З тексту не видно, стояти новому перед цим заголовком чи одразу після нього. ${name.charAt(0).toUpperCase()}${name.slice(1)} сервер ставить перед ним` };
    }
    return { edit: here.edit, note: `${name} сервер ставить одразу після ${of}, перед ${head}; якщо місце — вже там, проєкт мав би це назвати` };
  }
  const now = (n) => draft.line(n, undefined, prev).at(-1) ?? '';
  const closed = (n) => ENDS_OPEN.test(now(n)) && !ENDS_OPEN.test(draft.src.get(n));
  const shift = rows.indexOf(moved);
  if (here.row == null && shift >= 0) return { edit: shift ? slot('after', rows[shift - 1]).edit : here.edit };
  const open = ENDS_OPEN.test(draft.textOf(prev)) && !ENDS_OPEN.test(draft.textOf(prev, new Map()));
  const says = (n) => saysThis(now(n), prev);
  const stop = rows.findIndex((n) => (leadingNum(now(n)) || /:\s*$/u.test(now(n))) && !says(n));
  const near = stop < 0 ? rows : rows.slice(0, stop);
  const shut = near.findLastIndex(closed);
  const listed = (prev.own || []).some((l, i, list) => i < list.length - 1 && /:\s*$/u.test(l.text));
  const small = listed ? near.findIndex((n) => !startsLower(now(n))) : 0;
  let taken = Math.max(shut, near.findLastIndex(says), (small < 0 ? near.length : small) - 1);
  // «Для цілей цього підпункту враховують: / а) доходи; / б) витрати.» — разом із переліком, з номерами чи без.
  if (taken > shut && taken < rows.length - 1 && /:\s*$/u.test(now(rows[taken]))) {
    const goesOn = (n) => ENDS_OPEN.test(now(n)) || (/:\s*$/u.test(now(n)) && (leadingNum(now(n)) || startsLower(now(n))));
    let last = taken + 1;
    while (last < rows.length - 1 && (goesOn(rows[last]) || leadingNum(now(rows[last + 1])))) last++;
    const items = rows.slice(taken + 1, last).map(now);
    taken = items.length && !endsList(now(rows[last]), items) ? last - 1 : last;
  }
  const both = open && shut >= 0; // «;» і в кінці prev, і в кінці абзацу після нього
  if (both) taken = -1;
  const spot = taken < 0 ? here : slot('after', rows[taken]);
  if (spot.greater) return { edit: spot.edit };
  if (!both && ((taken < 0 ? open : shut === taken) || (spot.row == null && taken === rows.length - 1))) return { edit: spot.edit };
  const row = spot.row ?? now(rows[taken + 1]);
  const list = spot.row == null && Boolean(leadingNum(row)); // «а) номер;» після «2) …» — інший перелік чи вкладений у 2)
  const whose = prev.parent?.rawNum != null ? ` ${genOf(lawType(prev.parent), prev.parent.num)}` : '';
  const of = genOf(type, prev.num);
  const what = list ? `стоїть інший перелік: «${snippetOf(row)}»` : `стоїть абзац без номера${spot.row != null ? ', який додає сам проєкт' : ''}: «${snippetOf(row)}»`;
  return {
    edit: spot.edit,
    doubt: `після ${of} ${what}. З тексту не видно, ${list ? 'окремий це перелік' : 'загальний це абзац'}${whose} чи продовження ${of}. ${name.charAt(0).toUpperCase()}${name.slice(1)} сервер ставить перед цим ${list ? 'переліком' : 'абзацом'}; якщо він — продовження ${of}, місце нового — після нього`,
  };
}

/** Результат для нового номерного елемента: місце однозначне — «можна застосувати», ні — «перевірте місце» (placeEdit — куди його поставив сервер). */
function placedResult(ins, draft, { base, view, owner, edits, info, notes, doubt }) {
  edits.forEach((e) => {
    withNode(e, 'owner', owner);
    if (e.kinds) withNode(e, 'nums', e.kinds);
    delete e.kinds;
  });
  const edit = edits.length > 1 ? { kind: 'several', edits } : edits[0];
  const shown = { ...base, newText: draft.preview(edit, view), info };
  if (!doubt) return result(ins, 'ok', { ...shown, edit, problems: notes });
  return result(ins, 'check_element', { ...shown, edit: null, placeEdit: edit, ok: false, label: PLACE_LABEL, warning: true, placeDoubt: true, problems: [doubt, ...notes] });
}

/** «підпункту 3», «підпункту «в»». */
const genOf = (type, num) => `${GEN[type]} ${/^\p{L}/u.test(num) ? `«${displayNum(num)}»` : displayNum(num)}`;
/** «новий підпункт 3», «нову статтю 2¹», «нові елементи (3, 4)» — кого сервер ставить. */
const newName = (type, nums) => (nums.length > 1 ? `нові елементи (${nums.map(displayNum).join(', ')})` : `${{ article: 'нову статтю', para: 'нову частину', chapter: 'нову главу' }[type] || `новий ${NOM[type]}`} ${/^\p{Ll}/u.test(nums[0]) ? `«${displayNum(nums[0])}»` : displayNum(nums[0])}`);

/**
 * Місця всіх нових елементів зміни: сусідні номери — разом, «пунктами 1¹ і 4» — кожен на своє. sibs — чинні елементи того самого виду, key(елемент) — номер
 * для порядку, want(номер) — те саме для нового. → {edits, doubt, notes, next, prev}: next, prev — сусіди першого нового.
 */
function placesByNumber({ draft, parent, type, nums, contents, sibs, key, want, all, end, fused, moved = null, after = null }) {
  // Сусіди — з того самого переліку: «1) …; 2) ….» і нижче «а) …; б) ….» — різні. Нумерація починається наново («1) …; 2) ….» / «1) …; 2) ….») — той
  // перелік, у якому є попередній номер; підходять кілька чи жоден — не видно (torn).
  const byKind = new Map(); // «num», «letter» → переліки
  const runsOf = (kind) => {
    if (!byKind.has(kind)) {
      byKind.set(kind, sibs.filter((c) => key(c)?.kind === kind).reduce((runs, c) => {
        const k = key(c).key;
        const first = k.length === 1 && k[0] === (kind === 'letter' ? 0 : 1); // двічі записаний у базі «52)» — ще не новий перелік
        if (!runs.length || (first && cmpKey(k, key(runs.at(-1).at(-1)).key) < 0)) runs.push([]);
        runs.at(-1).push(c);
        return runs;
      }, []));
    }
    return byKind.get(kind);
  };
  const chainOf = (num) => {
    const w = want(num);
    const runs = w ? runsOf(w.kind) : [];
    if (!runs.length) return { w: null, list: sibs };
    const base = w.key.slice(0, -1);
    const before = [[...base, w.key.at(-1) - 1], ...(base.length ? [base] : [])]; // перед 4 — 3, перед 4² — 4¹ чи 4
    // Перед «д» — «г»: «ґ», «є», «і», «ї», «й» … у переліках часто пропускають.
    const letter = (c) => w.kind === 'letter' && !base.length && cmpKey(key(c).key, w.key) < 0 && !skippedLetters(c.num, num).length;
    const fit = runs.length > 1 ? runs.filter((r) => r.some((c) => before.some((x) => cmpKey(key(c).key, x) === 0) || letter(c))) : runs;
    return { w, list: fit.length === 1 ? fit[0] : runs.at(-1), torn: fit.length !== 1 };
  };
  const groups = [];
  nums.forEach((num, k) => {
    const chain = chainOf(num);
    // «Підпунктами 3 і 4»: 4 — після нового 3, у тому самому переліку.
    const last = groups.at(-1);
    if (last && chain.torn !== false && last.w && chain.w?.kind === last.w.kind) Object.assign(chain, { list: last.list, torn: last.torn });
    const { w, list } = chain;
    const next = (w && list.find((c) => cmpKey(key(c).key, w.key) > 0)) || null;
    if (!last || last.next !== next || last.list !== list) groups.push({ ...chain, next, nums: [], add: [] });
    groups.at(-1).nums.push(num);
    groups.at(-1).add.push(contents[k]);
  });
  const notes = [];
  let doubt = null;
  const edits = groups.map((g) => {
    const prev = (g.next ? g.list[g.list.indexOf(g.next) - 1] : g.list.at(-1)) ?? null;
    Object.assign(g, { prev });
    const place = placeByNumber({ draft, parent, type, name: newName(type, g.nums), want: g.w, prev, next: g.next, all, end, moved, after });
    if (g.torn && prev) doubt ??= `у «${nodePath(parent)}» кілька переліків із тією самою нумерацією; до котрого належить ${newName(type, g.nums)}, з тексту не видно, сервер ставить після «${snippetOf(draft.textOf(prev))}»`;
    const torn = fused.get(prev);
    if (torn && !torn.sure) doubt ??= `номер «${prev.num}» у тексті бази — мабуть, ${displayNum(torn.num)} (маленьку цифру втрачено), тож ${newName(type, g.nums)} сервер ставить після нього`;
    if (place.note) notes.push(place.note);
    doubt ??= place.doubt ?? null;
    return { ...place.edit, add: g.add, kinds: { type, list: g.nums } };
  });
  return { edits, doubt, notes, next: groups[0].next, prev: groups[0].prev, last: groups.at(-1) };
}

/**
 * Новий елемент із крапковим номером («доповнити підпунктом 14.1.290», «пункт 141.6 доповнити підпунктом 141.6.3»):
 * місце визначає сам номер. Початок номера — номер елемента, який доповнюють (або спільний початок його чинних
 * крапкових елементів: «1.1» у пункті 16¹ «Перехідних положень»). Остання частина — наступна після останньої (чинної
 * чи виключеної); «14.1.71¹» — після 14.1.71. Якщо названо ширший елемент («статтю 14 доповнити підпунктом 14.1.290»),
 * елемент, до якого належить новий, шукаємо за початком номера.
 */
function insertDotted({ doc, ins, parent, type, nums, contents, draft, base }) {
  const parts = nums.map(dottedParts);
  const prefix = parts[0].prefix;
  if (parts.some((x) => x.prefix !== prefix)) return result(ins, 'unrecognized', { ...base, problems: [`нові елементи (${nums.map(displayNum).join(', ')}) належать до різних елементів — сервер такого не перевіряє`] });
  const loose = (x) => String(x ?? '').replace(/-/g, '');
  const kidsOf = (node) => node.children.filter((c) => c.dotted);
  const prefixOfNode = (node) => {
    const k = kidsOf(node);
    return k.length ? k[0].num.slice(0, k[0].num.lastIndexOf('.')) : normalizeNum(node.num);
  };
  // «141.6.3» у тексті з Word без надрядкових = «14¹.6.3»: початок номера порівнюємо і без дефісів.
  const samePrefix = (node) => prefixOfNode(node) === prefix || loose(prefixOfNode(node)) === loose(prefix);
  let host = parent;
  if (!samePrefix(parent)) {
    const cand = dottedDescendants(parent).filter((c) => (c.num === prefix || loose(c.num) === loose(prefix)) && !isDottedStub(c));
    const unread = cand.length ? null : unreadChild(doc, parent, type, prefix);
    if (unread) return result(ins, 'unrecognized', { ...base, problems: [unread] });
    if (cand.length !== 1) {
      const where = base.path ? `у «${base.path}»` : 'у тексті акта';
      return result(ins, cand.length ? 'unrecognized' : 'numbering', { ...base, problems: [cand.length ? `${where} кілька елементів з номером ${displayNum(prefix)}` : `${where} немає елемента з номером ${displayNum(prefix)}, до якого належав би ${nameOf(type, nums[0])}`] });
    }
    host = cand[0];
  }
  const path = nodePath(host);
  const hostBase = host === parent ? base : { ref: base.ref, eId: host.eId || null, path, oldText: draft.textOf(host) };
  const kids = kidsOf(host);
  // Елементи, додані попередніми змінами цього ж проєкту.
  const added = [...(draft.added || new Map())].filter(([k]) => k.startsWith(`${host.eId}|`)).flatMap(([, v]) => v).filter(isDotted).map((x) => dottedParts(x).last);
  const lastOf = (c) => c.num.slice(c.num.lastIndexOf('.') + 1);
  const exists = (num) => kids.filter((c) => c.num === num || normalizeNum(c.rawNum) === num);
  const excluded = [...excludedDotted(host)].filter((x) => dottedParts(x).prefix === prefixOfNode(host)).map((x) => dottedParts(x).last);
  const known = new Set([...kids.map(lastOf), ...added, ...excluded]);
  // Останній номер — кінець суцільного ряду 1, 2, 3…: надрядкові, які не вдалося відновити («14.1.1511» = 14.1.151¹, коли
  // 14.1.151 виключено без сліду; так само в примітках), далеко вибиваються з ряду — їх не рахуємо.
  let top = 0;
  for (const v of [...new Set([...known].map(plainInt).filter((x) => x != null))].sort((a, b) => a - b)) {
    if (v > top + 30) break;
    top = v;
  }
  const ints = [top];
  const problems = [];
  const notes = [];
  let lostSup = null;
  let unread = null;
  const missing = (x) => { const note = unreadChild(doc, host, type, `${prefixOfNode(host)}.${x}`); unread ??= note; return !note; };
  parts.forEach(({ last }, k) => {
    const num = `${prefixOfNode(host)}.${last}`;
    const ex = exists(num);
    const name = nameOf(type, ex[0]?.num ?? num);
    // Номер виключеного елемента (лишився рядок «… виключено;» чи примітка): Податковий кодекс такі номери інколи
    // використовує знову («14.1.167», «39.2.2.8») — не помилка, але варто знати.
    const wasExcluded = ex.length ? ex.every(isDottedStub) : excluded.includes(last);
    if (wasExcluded) {
      notes.push(`${name} у «${path}» раніше виключено; новий займає його номер`);
      return;
    }
    if (ex.length || added.includes(last)) {
      problems.push(`${name} уже є в «${path}»`);
      return;
    }
    if (!missing(last)) return;
    const earlier = parts.slice(0, k).map((x) => x.last);
    const sup = String(last).match(/^(\d+(?:-\d+)*)-(\d+)$/);
    if (sup) {
      const prev = Number(sup[2]) > 1 ? `${sup[1]}-${Number(sup[2]) - 1}` : null;
      if (!known.has(sup[1]) && !earlier.includes(sup[1])) {
        if (missing(sup[1])) problems.push(`немає ${GEN[type]} ${displayNum(`${prefixOfNode(host)}.${sup[1]}`)}, після якого вставляють ${name}`);
      } else if (prev && !known.has(prev) && !earlier.includes(prev) && missing(prev)) problems.push(`немає ${GEN[type]} ${displayNum(`${prefixOfNode(host)}.${prev}`)}`);
      return;
    }
    if (plainInt(last) == null) return;
    const max = Math.max(0, ...ints, ...earlier.map(plainInt).filter((x) => x != null && x < Number(last)));
    if (Number(last) === max + 1 || (Number(last) > max && !(missing(String(max + 1)) && missing(String(Number(last) - 1))))) return;
    // «14.1.711» при чинному 14.1.71: у тексті без надрядкових номерів це, найпевніше, 14.1.71¹.
    for (let cut = 1; cut < String(last).length && !lostSup; cut++) {
      const a = String(last).slice(0, -cut);
      const b = String(last).slice(-cut);
      if (!/^0/.test(b) && known.has(a) && (b === '1' || known.has(`${a}-${Number(b) - 1}`))) lostSup = `${prefixOfNode(host)}.${a}-${b}`;
    }
    const lastNum = `${prefixOfNode(host)}.${max}`;
    // Податковий кодекс змінюють багато законів одночасно: проміжні номери могли надати закони, що ще не набрали чинності.
    const pendingLaws = Number(last) > max + 1 ? ' (якщо проміжні номери не надано законами, що ще не набрали чинності)' : '';
    problems.push(max ? `останній ${NOM[type]} у «${path}» має номер ${displayNum(lastNum)}; новий мав би бути ${displayNum(`${prefixOfNode(host)}.${max + 1}`)}, а не ${displayNum(num)}${pendingLaws}` : `у «${path}» немає ${GEN[type]} ${displayNum(`${prefixOfNode(host)}.1`)}; новий мав би мати номер ${displayNum(`${prefixOfNode(host)}.1`)}, а не ${displayNum(num)}`);
  });
  if (lostSup) return result(ins, 'unrecognized', { ...hostBase, problems: [`можливо, ідеться про ${nameOf(type, lostSup)}: ${LOST_SUP}`] });
  if (unread) return result(ins, 'unrecognized', { ...hostBase, problems: [...problems, unread] });
  contents.forEach((c, k) => {
    const lead = leadingNum(c);
    // Цифру надрядкового номера PDF виніс на початок рядка («4 “14.1.10 . …» = 14.1.10⁴): у тексті номер без неї.
    const bare = String(nums[k]).replace(/-\d+$/, '');
    if (lead && /\./.test(lead) && digitsOf(lead) !== digitsOf(nums[k]) && !(ins.insert.supRestored && digitsOf(lead) === digitsOf(bare))) {
      problems.push(`новий ${nameOf(type, nums[k])} починається з номера «${lead}»`);
    }
  });
  // Номер відновлено з цифри на початку рядка, а з ним нумерація не сходиться: цифра могла бути й не надрядковим номером.
  if (problems.length && ins.insert.supRestored) return result(ins, 'unrecognized', { ...hostBase, problems: [...problems, LOST_SUP] });
  if (problems.length) return result(ins, 'numbering', { ...hostBase, problems });
  // «Після підпункту 141.6.2» — це 14¹.6.2: як і для самого нового номера (samePrefix).
  const lastIn = (num) => (isDotted(num) && loose(dottedParts(num).prefix) === loose(prefixOfNode(host)) ? dottedParts(num).last : null);
  const lasts = [...kids.map(lastOf), ...added];
  const clash = afterClash(doc, ins, lasts.map((x) => `${prefixOfNode(host)}.${x}`), (num) => numKey(lastIn(num)), (num) => [...lasts, ...excluded].includes(lastIn(num)));
  if (clash?.status) return result(ins, clash.status, { ...hostBase, problems: [clash.problem] });
  if (clash) notes.push(clash.problem);
  // Новий елемент стає перед першим чинним з більшим номером, інакше — в кінці елемента, який доповнюють.
  const all = nodeLines(host);
  if (!all.length) return result(ins, 'unrecognized', { ...hostBase, problems: ['не вдалося визначити місце вставки'] });
  const fused = fusedNums(kids, { fresh: parts.map((x) => x.last), gone: (x) => excluded.includes(String(x)), num: lastOf });
  const key = (last) => ({ kind: 'num', key: lastKey(last) });
  const place = placesByNumber({ draft, parent: host, type, nums, contents, sibs: kids, key: (c) => key(fused.get(c)?.num ?? lastOf(c)), want: (num) => key(dottedParts(num).last), all, end: all.at(-1), fused });
  return placedResult(ins, draft, { base: hostBase, view: host, owner: host, ...place, notes: [...notes, ...place.notes], info: { type, parent: host, nums, count: nums.length, dotted: true } });
}

/**
 * Чи загублено статтю (#238): новий пункт, підпункт, частину чи абзац додають до закону або розділу, де все лежить у статтях, — у кінець закону
 * його ставити не можна. Крапковий номер («доповнити підпунктом 14.1.3») сам каже, у якій він статті. Пункт розділу, де є свої пункти поза
 * статтями («Прикінцеві положення»), чи постанови з такими пунктами — на своєму місці.
 */
function noArticle(ins, parent) {
  const { type, nums } = ins.insert;
  if (RANK[type] <= RANK.article || RANK[parent.type] >= RANK.article || (nums.length && nums.every(isDotted)) || !descendantsOfType(parent, 'article').length) return false;
  if (!ins.target?.length && ['law', 'code', 'constitution'].includes(ins.act?.kind)) return true;
  return type === 'subpara' ? Boolean(ins.target?.length) || !ownLines(parent).length : !childrenNamed(parent, type).some((c) => c.parent === parent);
}

/**
 * Номер на початку нового тексту, маленьку цифру якого PDF поставив окремо («1 «17 . Копію …», «1 17 . Копію …» для пункту 17¹), — повний: «17¹. Копію …»
 * (#291). Інакше поруч із чинним пунктом 17 стояв би ще один «17». near(цифра, чи видно проміжок «17 .», крапка чи дужка) каже, чи є окрема цифра біля
 * тексту: немає — це може бути описка проєкту, і текст лишається, як є.
 */
export function wholeNumText(text, num, near) {
  const [, bare, sup] = String(num ?? '').match(/^(.*\d)-(\d+)$/u) || [];
  if (!bare) return text;
  // «Стаття 3 . 1. Журнали …» — стаття 3 і її частина 1; без слова «Стаття» «3 . 1. …» — крапковий номер 3.1. Глава буває й без крапки: «Глава 2» / «НАЗВА».
  const named = `(?<word>(?:Стаття|Глава|Розділ|§)\\s*)${bare}(?:(?<gap>\\s?)\\.(?!\\d)|(?=\\s*$|\\s*\\n|\\s+\\p{L}))`;
  const plain = `${bare.replace(/\./gu, '\\s?\\.\\s?')}(?<space>\\s?)(?<mark>[.)])(?!\\d|\\s?\\d+(?:\\s?\\.\\s?\\d+)*\\s?[.)])`;
  const m = String(text).match(new RegExp(`^(?<start>\\s*)(?:(?<digit>\\d{1,2})\\s+)?(?:${named}|${plain})`, 'iu'));
  const g = m?.groups;
  if (!m || (g.digit ? g.digit !== sup : !near(sup, Boolean(g.gap || g.space), g.mark))) return text;
  return `${g.start}${g.word || ''}${displayNum(num)}${g.mark || (g.gap === undefined ? '' : '.')}${String(text).slice(m[0].length)}`;
}
const FEMININE = new Set(['para', 'article', 'chapter', 'note']);
/** Застереження до номера, який сервер відновив з окремої цифри (insert.supRestored): «номер нового пункту прочитано як 17¹ …». */
function restoredNote({ type, nums, supRestored }) {
  const list = nums.filter((x) => supRestored.includes(x)).map(displayNum);
  const one = list.length === 1;
  const whose = one ? `номер ${FEMININE.has(type) ? 'нової' : 'нового'} ${GEN[type]}` : 'номери нових елементів';
  return `${whose} прочитано як ${list.join(', ')}: ${one ? 'маленьку цифру' : 'маленькі цифри'} сервер відновив з ${one ? 'окремої цифри' : 'окремих цифр'} у тексті змін, звірте ${one ? 'номер' : 'номери'} з оригіналом`;
}

/**
 * «До складу комісії входять: / …; / …. / Комісія може …» (#294): пункт доповнюють абзацом, а перелік без номерів у ньому — не останній. own — абзаци.
 * Новий з малої літери чи з «;» у кінці (або рядки самого переліку — з великої) — схожий на продовження переліку; проєкт ще й змінив крапку в кінці
 * переліку на «;» — там йому й місце (sure). → {last: останній рядок переліку, next: рядок після нього, sure} або null: переліку немає, після нього нічого немає, пункт кінчається ще одним переліком чи з малої літери або новий —
 * звичайне речення: як і раніше — в кінець.
 */
function listPlace(draft, own, contents) {
  const now = (l) => draft.line(l.n).at(-1) ?? '';
  const rows = own.filter((l) => draft.parts(l.n).core.some((x) => x.trim())); // без виключених проєктом
  let at = -1;
  let from = 0;
  rows.forEach((l, i) => {
    if (!/:\s*$/u.test(l.text)) return;
    let k = i + 1;
    while (k < rows.length && ENDS_OPEN.test(rows[k].text)) k++;
    if (k > i + 1 && k < rows.length - 1 && /\.\s*$/u.test(rows[k].text)) [from, at] = [i + 1, k];
  });
  if (at < 0 || startsLower(rows.at(-1).text) || ENDS_OPEN.test(rows.at(-2).text)) return null;
  const opened = ENDS_OPEN.test(now(rows[at]));
  // «Мінвигадки; / Держвигадки.»: рядки переліку й самі з великої, тож велика літера нового — не ознака речення. З великої лише деякі — новий, не
  // довший за них.
  const items = rows.slice(from, at + 1).map((l) => l.text);
  const upper = items.filter(startsUpper);
  const size = Math.max(...items.map((x) => x.length));
  const capital = upper.length === items.length || (upper.length > 0 && contents.every((x) => x.length <= size));
  const alike = capital || contents.every((x) => startsLower(x) || ENDS_OPEN.test(x));
  return opened || alike ? { last: rows[at], next: rows[at + 1], sure: opened && alike } : null;
}

/** «доповнити … такого змісту»: батьківський елемент, номери нових елементів, текст. */
function applyInsert(doc, ins, draft, renumber = null) {
  const p = parentNode(doc, ins);
  if (p.error) return result(ins, p.special ? 'unrecognized' : 'no_element', { ref: p.ref, problems: [p.error], ...(p.countDoubt && { countDoubt: true }) });
  const { type, nums, count, after } = ins.insert;
  // «Доповнити статтею 5» указ, де статті записано «1. …» без слова «Стаття»: сусідні статті — з другого розбору.
  const parent = (type === 'article' && bareScope(doc, p.node)) || p.node;
  const base = { ref: p.ref, eId: parent.eId || null, path: p.path, oldText: draft.textOf(parent) };
  if (noArticle(ins, parent)) return result(ins, 'unrecognized', { ...base, problems: [`${missingHost('article')} належить ${['para', 'note'].includes(type) ? 'нова' : 'новий'} ${NOM[type]}; допишіть статтю (чи розділ, якщо він без статей) у текст змін і повторіть перевірку`] });
  // «Після абзацу шостого», а без рядків пунктів абзаців лише один: рахуємо разом із ними (wholeCount каже про це людині).
  const whole = type === 'subpara' ? wholeLines(parent) : null;
  const all = nodeLines(parent);
  // Вставлене належить елементу, який доповнюють (а не сусідньому, біля рядка якого воно стоїть).
  const done = (edit, info) => {
    withNode(edit, 'owner', info.home || parent);
    if (info.nums) withNode(edit, 'nums', { type: info.type, list: info.nums });
    return result(ins, 'ok', { ...base, newText: draft.preview(edit, parent), edit, info });
  };
  // Кілька нових елементів одним текстом у лапках — ділимо за їхніми номерами («197.29. … 197.30. …»), інакше за рядками.
  let given = ins.content || [];
  if (given.length === 1 && count > 1 && nums.length === count) given = splitByNumbers(given[0], nums, null, ['point', 'para'].includes(type) ? '.' : ['subpoint', 'item'].includes(type) ? ')' : '.)') || given;
  let contents = splitContents(given, count);
  if (contents.length !== count) return result(ins, 'unrecognized', { ...base, problems: [`нових елементів ${count}, а текстів — ${contents.length}`] });
  if (nums.length === count) contents = contents.map((x, k) => wholeNumText(x, nums[k], (d) => Boolean(ins.insert.supRestored?.includes(nums[k]) || ins.insert.supNear?.[k] === d)));

  const afterNumbered = type === 'subpara' && after && RANK[after.at(-1).type] < RANK.subpara;
  if (ins.insert.afterMoved && !afterNumbered) return result(ins, 'unrecognized', { ...base, problems: [afterMovedText(ins.insert)] });
  if (afterNumbered) return insertAfterNumbered(doc, ins, parent, draft, { base, contents, done });
  if (type === 'subpara') {
    const unsure = ins.insert.countUnsure ? { countUnsure: true } : {};
    const own = after && whole && partedArticle(parent) ? [] : ownLines(parent);
    const total = own.length;
    let pos = total;
    // Після останнього підпункту стоять рядки, які можуть бути і його абзацами (#209): «після абзацу другого», «доповнити абзацом третім» — за
    // такою лічбою місце є. Чия це лічба, вирішує людина.
    const tail = tailLines(parent);
    const at1 = after ? (after[after.length - 1].type === 'subpara' ? plainInt(after[after.length - 1].num) : null) : nums.length ? plainInt(nums[0]) - 1 : null;
    const row = tail && at1 > total ? tail.lines[at1 - tail.from - 1] : null;
    if (row && nums.every((x, k) => Number(x) === at1 + 1 + k)) {
      const edit = { kind: 'after', line: row.n, add: contents };
      const note = locate(doc, `${parent.eId}__subpara_${at1}`).countNote || `рядок «${snippetOf(row.text)}» стоїть після ${GEN[parent.type]} ${displayNum(parent.num)}`;
      return result(ins, 'check_element', {
        ...base, eId: tail.parent.eId, path: nodePath(tail.parent), oldText: draft.textOf(tail.parent), newText: draft.preview(edit, tail.parent), edit: null, ok: false, label: 'перевірте, чи це той абзац', warning: true,
        problems: [note],
      });
    }
    if (after) {
      const a = after[after.length - 1];
      const at0 = a.type === 'subpara' && plainInt(a.num) > total ? locate(doc, `${parent.eId}__subpara_${a.num}`) : null;
      const byWhole = at0?.found ? whole?.[plainInt(a.num) - 1] : null;
      if (byWhole) {
        const at = plainInt(a.num);
        if (nums.some((x, k) => Number(x) !== at + 1 + k)) return result(ins, 'numbering', { ...base, problems: [`після абзацу ${at} нові абзаци мали б мати номери ${span(at + 1, at + nums.length)}, а в тексті змін — ${nums.join(', ')}`] });
        return done({ kind: 'after', line: byWhole.n, add: contents }, { type, parent, pos: at, count, total: whole.length, ...unsure });
      }
      if (a.type !== 'subpara' || !plainInt(a.num) || Number(a.num) > total) {
        const nested = a.type === 'subpara' && plainInt(a.num) && parent.dotted && dottedDescendants(parent).length ? nestedSubparaText(doc, parent, Number(a.num)) : null;
        if (nested != null) return result(ins, 'unrecognized', { ...base, problems: [`у «${p.path}» абзаців: ${total}. ${nestedSubparaHint(a.num, nested)}`] });
        // Абзац з цим номером може бути за лічбою з виключеними (від них лишилися примітки): «немає» не доведено.
        const lost = at0 && countDoubt(parent, Number(a.num)) ? at0.countNote : null;
        if (lost) return result(ins, 'no_element', { ...base, countDoubt: true, problems: [`у «${p.path}» ${lost.charAt(0).toLowerCase()}${lost.slice(1)}`] });
        // Елемента не названо зовсім, а в документі є пункти чи таблиця: «немає» не доведено (find — та сама відповідь, що й для «абзац 9 викласти …»).
        const wide = ins.target?.length ? null : find(doc, ins, after);
        if (wide && !wide.found && wide.special) return result(ins, 'unrecognized', { ...base, problems: [wide.error] });
        return result(ins, 'no_element', { ...base, problems: [`у «${p.path}» абзаців: ${total}${whole ? ` (разом із рядками пунктів — ${whole.length})` : ''}; немає ${GEN[a.type]} ${displayNum(a.num)}`] });
      }
      pos = Number(a.num);
    } else if (nums.length && plainInt(nums[0]) >= 2 && plainInt(nums[0]) <= total) {
      // «доповнити новим абзацом другим» без «після абзацу …»: новий абзац стає другим, а чинні другий і далі
      // зсуваються (про це має бути «… вважати відповідно …»; якщо ні — попередження в applyAll).
      pos = plainInt(nums[0]) - 1;
    }
    if (nums.length) {
      const expect = nums.map((_, k) => pos + 1 + k);
      if (nums.some((x, k) => Number(x) !== expect[k])) {
        // У частині з пунктами абзаци часто рахують разом із пунктами («1. … : 1) …; 2) …» — три абзаци): новий абзац
        // після останнього пункту має тоді номер «усі рядки + 1». Така нумерація теж узгоджена.
        const whole = all.length;
        if (!after && parent.children.length && whole > total && nums.every((x, k) => Number(x) === whole + 1 + k)) {
          return done({ kind: 'after', line: all[whole - 1], add: contents }, { type, parent, pos: whole, count, total: whole });
        }
        const withItems = parent.children.length && whole > total ? ` (разом із пунктами — ${whole})` : '';
        return result(ins, 'numbering', { ...base, problems: [`у «${p.path}» абзаців: ${total}${withItems}; нові абзаци мали б мати номери ${span(expect[0], expect[expect.length - 1])}, а в тексті змін — ${nums.join(', ')}`] });
      }
    }
    const listed = !after && !nums.length && pos === total ? listPlace(draft, own, contents) : null;
    if (listed && own.at(-1).n === all.at(-1)) {
      const edit = { kind: 'after', line: listed.last.n, add: contents };
      const info = { type, parent, pos: own.indexOf(listed.last) + 1, count, total, ...unsure };
      if (listed.sure) return done(edit, info);
      const [what, many] = contents.length > 1 ? ['нові абзаци', true] : ['новий абзац', false];
      return placedResult(ins, draft, {
        base, view: parent, owner: parent, edits: [edit], info: undefined, notes: [],
        doubt: `${what} ${many ? 'схожі на продовження' : 'схожий на продовження'} переліку, що закінчується на «${snippetOf(listed.last.text)}», а після переліку є ще «${snippetOf(listed.next.text)}»: сервер ставить ${many ? 'їх' : 'його'} в перелік, перед цим абзацом; перевірте, чи там ${many ? 'їхнє' : 'його'} місце`,
      });
    }
    // Новий абзац стає перед наступним абзацом (або в кінці елемента).
    const edit = pos < total ? { kind: 'before', line: own[pos].n, add: contents } : { kind: 'after', line: all[all.length - 1], add: contents };
    if (edit.line == null) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити місце вставки'] });
    const notes = pos === total ? goneTailNote(parent, 'новий абзац сервер ставить перед рядком, що стоїть після цього елемента') : [];
    return { ...done(edit, { type, parent, pos, count, total, ...unsure }), problems: notes };
  }

  // «Статтю 38 доповнити частиною такого змісту: «…»» у статті без нумерованих частин: номерів частин у тексті немає,
  // нова частина стає в кінці статті (або після названої частини). Номер виводимо з місця — для «… вважати …» далі.
  const paras = type === 'para' && parent.type === 'article' ? descendantsOfType(parent, 'para') : [];
  if (!nums.length && paras.length && paras.every((c) => c.rawNum == null) && !contents.some((c) => /^\d+(?:-\d+)?\.\s/u.test(c))) {
    let pos = paras.length;
    if (after) {
      const a = after[after.length - 1];
      pos = a.type === 'para' && plainInt(a.num) ? paras.findIndex((c) => c.num === String(plainInt(a.num))) + 1 : 0;
      if (!pos) {
        const doubt = a.type === 'para' && parent.partsGone ? locate(doc, `${parent.eId}__para_${a.num}`) : null;
        if (doubt?.partsDoubt) return result(ins, 'unrecognized', { ...base, problems: [doubt.countNote] });
        return result(ins, 'no_element', { ...base, problems: [`у «${p.path}» частин: ${paras.length}; немає ${nameOf(a.type, a.num)}`] });
      }
    }
    // Номер — за попередньою частиною: у статті з виключеними частинами він не збігається з порядковим.
    const prev = pos ? Number(paras[pos - 1].num) : 0;
    const lines = pos < paras.length ? nodeLines(paras[pos]) : all;
    const edit = pos < paras.length ? { kind: 'before', line: lines[0], add: contents } : { kind: 'after', line: lines[lines.length - 1], add: contents };
    return done(edit, { type, parent, nums: contents.map((_, k) => String(prev + 1 + k)), count, mid: pos < paras.length });
  }
  // Нумеровані елементи: стаття, частина, пункт, підпункт.
  if (!nums.length) return result(ins, 'unrecognized', { ...base, problems: ['не названо номер нового елемента'] });
  // Елементи, додані попередніми змінами цього ж проєкту («доповнити підпунктом 6», далі «доповнити підпунктом 7»).
  // Те саме, коли пункт 5 додано в частину другу, а тут названо лише статтю.
  const own = childrenNamed(parent, type);
  const added = [...new Set([parent, ...own.map((c) => c.parent)].flatMap((h) => draft.added?.get(`${h?.eId}|${type}`) || []))].map((num) => ({ num, rawNum: null, added: true }));
  const sibs = [...own, ...added];
  if (nums.every(isDotted)) return insertDotted({ doc, ins, parent, type, nums, contents, draft, base });
  if (nums.some(isDotted)) return result(ins, 'unrecognized', { ...base, problems: [`номери нових елементів (${nums.map(displayNum).join(', ')}) записано по-різному`] });
  // «Статтю 7 доповнити пунктом 4», а пункти є і в частині першій, і в другій: котру доповнюють, не сказано.
  const homes = [...new Set(sibs.filter((c) => !c.added).map((c) => c.parent))];
  const several = type !== 'article' && homes.length > 1 && homes.every((h) => h !== parent && RANK[h?.type] >= RANK.article);
  const whichHome = () => {
    const list = homes.slice(0, 3).map((h) => `«${nodePath(h)}»`).join(', ');
    return result(ins, 'unrecognized', { ...base, problems: [`${missingHost(homes[0].type)} належить новий ${NOM[type]}: такі є в ${list}${homes.length > 3 ? ' та ін.' : ''}; допишіть це в текст змін і повторіть перевірку`] });
  };
  if (several) {
    // Не підходить до жодної («доповнити пунктом 12¹», а пункту 12 ніде немає) — помилка проєкту за будь-якого прочитання: її назвуть перевірки нижче.
    const was = excludedNums(parent, type);
    const num = String(nums[0]);
    const root = num.replace(/-\d+$/u, ''); // «12¹» → 12
    const fits = (h) => {
      const own = sibs.filter((c) => !c.added && c.parent === h).map((c) => String(c.num));
      return own.includes(num) || (num === root ? plainInt(num) == null || Math.max(0, ...own.map(plainInt)) + 1 === Number(num) : own.includes(root));
    };
    if (homes.some(fits) || was.has(root) || was.has(String(Number(root) - 1))) return whichHome();
  }
  let excluded = null;
  // Номери виключених частин статті, де частини не пронумеровано, — з розбору (примітки пишуть їх словами).
  const gone = type === 'para' && parent.partsGone;
  if (gone) excluded = new Set([...gone.keys()].map(String));
  const wasExcluded = (num) => (excluded ??= excludedNums(parent, type)).has(String(num));
  const fused = fusedNums(own, { fresh: nums, gone: wasExcluded });
  const numOf = (c) => fused.get(c)?.num ?? c.num;
  const same = (c, num) => normalizeNum(numOf(c)) === normalizeNum(num) || (/^\d+$/.test(num) && c.rawNum != null && digitsOf(c.rawNum) === num);
  const has = (num) => sibs.some((c) => same(c, num));
  const letters = orderKey(type, nums[0])?.kind === 'letter';
  const placeKey = letters ? (num) => { const k = orderKey(type, num); return k?.kind === 'letter' ? k.key : null; } : numKey;
  const placeClash = () => afterClash(doc, ins, sibs.map(numOf), placeKey, (num) => has(num) || excludedNums(parent, type).has(String(num)));
  // «доповнити новим підпунктом 4 …» + «підпункти 4–13 вважати відповідно підпунктами 5–14»: новий стає перед чинним 4.
  // Чи узгоджена сама перенумерація, перевіряє checkRenumber.
  const shifted = (renumber?.renumber?.from || []).map((x) => x[x.length - 1]).filter((x) => x.type === type).map((x) => String(x.num));
  const first = plainInt(nums[0]);
  if (first != null && has(nums[0]) && shifted.includes(nums[0])) {
    const consecutive = nums.every((x, k) => plainInt(x) === first + k);
    const node = sibs.find((c) => !c.added && same(c, nums[0]));
    const line = node && nodeLines(node)[0];
    if (!consecutive) return result(ins, 'numbering', { ...base, problems: [`номери нових елементів (${nums.join(', ')}) не йдуть підряд`] });
    if (line == null) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити місце вставки'] });
    const clash = placeClash();
    if (clash?.status) return result(ins, clash.status, { ...base, problems: [clash.problem] });
    return done({ kind: 'before', line, add: contents }, { type, parent, nums, count, mid: true });
  }
  // «Частину першу … доповнити пунктом 10», а пункти в ній — «а) …», «б) …» з підпунктами «1)», «2)»: до якої літери, не сказано.
  if (type === 'point' && nums.every((n) => /^\d/.test(String(n))) && sibs.length && sibs.every((c) => /^\p{L}/u.test(String(c.num)))) {
    return result(ins, 'unrecognized', { ...base, problems: [`пункти в «${p.path}» позначено літерами (${sibs.map((c) => c.num).join(', ')}) — уточніть, підпункти якого пункту доповнюють`] });
  }
  const unsure = type === 'point' ? nums.find((num) => unsureLetters(parent, { num }).length) : null;
  if (unsure) return result(ins, 'unrecognized', { ...base, problems: [`«${unsure})» у «${p.path}» уже є, але з тексту не видно, пункт це частини чи підпункт глибшого переліку — перевірте за офіційним текстом`] });
  const problems = [];
  const notes = [];
  let proven = false; // помилка в номері, якого виключені частини не зсувають
  // Рядок із номером нового чи попереднього елемента в тексті є, хоч елементом його не виділено: чи новий він і чи є попередній, не видно (#289).
  let unread = null;
  const missing = (num) => { const note = unreadChild(doc, parent, type, num); unread ??= note; return !note; };
  for (const num of nums) {
    if (!has(num) && !wasExcluded(num) && !missing(num)) continue;
    if (has(num)) {
      problems.push(`${nameOf(type, num)} уже є в «${p.path}»`);
      if (!partsShifted(parent, plainInt(num))) proven = true;
      continue;
    }
    const sup = String(num).match(/^(\d+)-(\d+)$/);
    if (sup) {
      const prev = Number(sup[2]) > 1 ? `${sup[1]}-${Number(sup[2]) - 1}` : null;
      if (!has(sup[1]) && !wasExcluded(sup[1])) {
        if (missing(sup[1])) problems.push(`немає ${GEN[type]} ${sup[1]}, після якого вставляють ${nameOf(type, num)}`);
      } else if (prev && !has(prev) && !nums.includes(prev) && !wasExcluded(prev) && missing(prev)) problems.push(`немає ${GEN[type]} ${displayNum(prev)}`);
    } else if (plainInt(num)) {
      // Номер виключеного елемента (лишилася примітка «{Пункт 6 виключено …}»), а далі є чинні: проєкт відновлює
      // елемент на його місці — не помилка нумерації, але варто знати.
      if (wasExcluded(num) && sibs.some((c) => !c.added && plainInt(c.num) > Number(num))) {
        notes.push(`${nameOf(type, num)} у «${p.path}» раніше виключено; новий займає його номер`);
        continue;
      }
      const ints = sibs.map((c) => fused.get(c)?.key[0] ?? plainInt(c.num)).filter((x) => x != null);
      const earlier = nums.map(plainInt).filter((x) => x != null && x < Number(num));
      // Новий пункт 2 перед чинним 2 («пункти 2–4 вважати 3–5»): останній — уже 5.
      const moved = added.filter((a) => own.some((c) => same(c, a.num))).length;
      const last = Math.max(0, ...ints, ...earlier);
      // Останні елементи виключено й лишилися лише примітки: новий іде після виключеного.
      const lastEx = () => Math.max(last, ...[...(excluded ??= excludedNums(parent, type))].map(plainInt).filter((x) => x != null));
      if (Number(num) !== last + 1 && Number(num) !== lastEx() + 1 && !(moved && Number(num) === last + moved + 1) && (Number(num) <= last || (missing(String(last + 1)) && missing(String(Number(num) - 1))))) problems.push(`останній ${NOM[type]} у «${p.path}» має номер ${last}; новий мав би бути ${last + 1}, а не ${num}`);
    }
  }
  if (unread && !proven) return result(ins, 'unrecognized', { ...base, problems: [...problems, unread] });
  // Проєкт міг рахувати лише чинні частини, а номерів у тексті немає: помилку не доведено (#208).
  if (problems.length && gone && !proven) return result(ins, 'unrecognized', { ...base, problems: [...problems, `але частини цієї статті в тексті не пронумеровано, а серед них є виключені («${snippetOf([...gone.values()][0])}») — перевірте нумерацію за офіційним текстом`] });
  // У розділі є «3)», про який не видно, пункт це розділу чи підпункт пункту 2: який номер останній, теж не видно.
  const doubts = problems.length && !proven && type === 'point' ? unsureNums(parent) : [];
  if (doubts.length) {
    const after = (num) => { const [n, sup] = String(num).split('-').map(Number); return String(sup ? n : n - 1); }; // пункт, після якого став би новий
    const doubt = doubts.find((x) => nums.some((num) => after(num) === x.num));
    const fits = doubt && nums.every((num) => has(after(num)) || wasExcluded(after(num)) || nums.includes(after(num)) || doubts.some((x) => x.num === after(num)));
    // Номер хибний за будь-якої лічби — помилка, але котрий правильний, не видно.
    return result(ins, fits ? 'unrecognized' : 'numbering', { ...base, problems: [...problems, unsureText(doubt || doubts[0])] });
  }
  // «Доповнити пунктом 2», а поруч у тексті — відірвана в PDF цифра «1»: мабуть, це пункт 2¹ (#272). Цифру перед самою зміною вже враховано (supNums).
  // Так само «розділ XVIII уже є», коли це розділ XVIII³ (#291): римських номерів із цифрою сервер у тексті акта не виділяє, тож лише «перевірте номер».
  const roman = /^[IVXLC]+$/u.test(nums[0]);
  const torn = nums.length === 1 && !ins.insert.supNums && !ins.pageNumbers?.length && (plainInt(nums[0]) != null || roman) && has(nums[0]) ? [roman && ins.insert.supNear?.[0], ...(ins.supDigits || [])].find((d) => /^\d$/.test(d || '') && !has(`${nums[0]}-${d}`)) : null;
  if (torn) {
    return result(ins, 'unrecognized', { ...base, problems: [...problems, `але поруч у тексті змін є окрема цифра «${torn}» — можливо, це ${nameOf(type, nums[0])}${SUP_OF(torn)}, маленьку цифру ${FEMININE.has(type) ? 'якої' : 'якого'} відірвано під час копіювання з PDF; перевірте за текстом проєкту`] });
  }
  if (problems.length && !ins.target?.length) {
    // Елемента не названо зовсім («після підпункту 3 доповнити підпунктом 3¹»): у документі загалом такого немає, але це загублений пункт чи стаття,
    // а не помилка проєкту — те саме find каже про «підпункт 3 виключити».
    const wide = find(doc, ins, [{ type, num: String(nums[0]).replace(/-\d+$/u, '') }]);
    if (!wide.found && wide.special) return result(ins, 'unrecognized', { ...base, problems: [wide.error] });
  }
  if (problems.length) return result(ins, 'numbering', { ...base, problems });
  if (several) return whichHome();
  const clash = placeClash();
  if (clash?.status) return result(ins, clash.status, { ...base, problems: [clash.problem] });
  if (clash) notes.push(clash.problem);
  if (!all.length) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити місце вставки'] });
  // Новий стає одразу за попереднім номером («статтею 4¹» — між статтями 4 і 5; відновлений на місці виключеного — так само) — див. placeByNumber.
  // Указ без слова «Стаття»: після останньої статті, а не в кінці тексту, де може бути гриф і затверджений документ.
  const lastBare = parent !== p.node && parent.type === 'body' ? sibs.filter((c) => c.bare).at(-1) : null;
  const end = (lastBare && nodeLines(lastBare).at(-1)) ?? all[all.length - 1];
  const list = own.filter((c) => !c.dotted && nodeLines(c).length && (!lastBare || c.bare || nodeLines(c)[0] < end));
  // «У зв'язку з цим абзаци шостий – восьмий вважати …» — якщо рахувати абзаци разом із рядками підпунктів.
  const rows = renumber?.renumber?.from || [];
  const shiftFrom = rows.length && rows.every((x) => x.at(-1).type === 'subpara') && !otherPlace(ins.target || [], rows[0].slice(0, -1)) ? plainInt(rows[0].at(-1).num) : null;
  const moved = shiftFrom ? wholeLines(parent)?.[shiftFrom - 1]?.n ?? null : null;
  const place = placesByNumber({ draft, parent, type, nums, contents, moved, sibs: list, key: (c) => (fused.has(c) ? { kind: 'num', key: fused.get(c).key } : orderKey(type, c.num)), want: (num) => orderKey(type, num), all, end, fused, after: after?.at(-1) });
  // «Статтю 7 доповнити пунктом 5», а пункти — у частині другій, після якої є ще частина третя: чий це пункт, не сказано, а кінець статті — не його місце.
  const host = place.last.next ? null : (place.last.prev ?? list.at(-1))?.parent;
  if (host && host !== parent && RANK[host.type] > RANK.article && nodeLines(host).at(-1) !== end) {
    return result(ins, 'unrecognized', { ...base, problems: [`${missingHost(host.type)} належить новий ${NOM[type]}: останній такий — у «${nodePath(host)}», а далі в «${p.path}» є ще текст; допишіть це в текст змін і повторіть перевірку`] });
  }
  // Частина чи пункт, у які новий став, — але не розділ: на межі розділів наступна стаття — вже з іншого.
  const home = place.next?.parent ?? host;
  const inHome = RANK[home?.type] > RANK.article ? { home } : {};
  return placedResult(ins, draft, { base, view: parent, owner: home && inHome.home ? home : parent, ...place, notes: [...notes, ...place.notes], info: { type, parent, nums, count, ...inHome } });
}

/**
 * «Після підпункту 2 пункту 6 доповнити підпунктом 4»: місце вставки й номер нового елемента мають сходитися (#233) — інакше новий став би не там, де
 * каже проєкт. sibs — номери наявних і доданих проєктом у порядку тексту, key — номер для порядку, known — чи є такий номер (чинний, доданий проєктом чи
 * виключений за приміткою). null — сходяться, місця не названо або названо елементом іншого виду; {problem} без status — примітка до «можна застосувати».
 */
function afterClash(doc, ins, sibs, key, known) {
  const { type, nums, after } = ins.insert;
  const a = after?.at(-1);
  if (a?.type !== type) return null;
  const was = `${GEN[type]} ${displayNum(a.num)}`;
  const fresh = nameOf(type, nums[0]);
  if (!known(a.num)) {
    const loc = find(doc, ins, after);
    if (!loc.found) return loc.special ? { status: 'unrecognized', problem: loc.error } : { status: 'numbering', problem: `немає ${was}, після ${['para', 'article'].includes(type) ? 'якої' : 'якого'} вставляють ${fresh}` };
  }
  const [from, to] = [key(a.num), key(nums[0])];
  // Порядку номерів не видно: новий стає в кінці, тож названий має бути останнім.
  const before = from && to ? sibs.filter((x) => key(x) && cmpKey(key(x), to) < 0).sort((x, y) => cmpKey(key(x), key(y))).at(-1) : sibs.at(-1);
  if (from && to ? cmpKey(from, to) < 0 && !(before != null && cmpKey(key(before), from) > 0) : normalizeNum(before) === normalizeNum(a.num)) return null;
  const by = `а новий ${fresh} за номером стає ${before == null ? 'на початку' : `після ${GEN[type]} ${displayNum(before)}`}`;
  // «Після пункту 3 доповнити пунктом 3⁴», а пункти 3¹–3³ уже є: у PDF загубилася цифра («після пункту 3³»), а місце видно за новим номером.
  if (from?.length === 1 && to?.length === 2 && from[0] === to[0]) return { problem: `у тексті змін — після ${was}, ${by}` };
  return { status: 'unrecognized', problem: `місце вставки — після ${was}, ${by}; перевірте вручну, куди його вставити` };
}

const afterMovedText = ({ type, after }) => `місце вставки — після ${GEN[after.at(-1).type]} ${displayNum(after.at(-1).num)}, а цей номер змінено перенумерацією вище; перевірте вручну, куди вставити ${type === 'para' ? 'нову частину' : type === 'article' ? 'нову статтю' : `новий ${NOM[type]}`}`;
const PLACE_LABEL = 'перевірте місце';
/** Чи додав сам проєкт такий елемент десь глибше: «частину другу статті 7 доповнити пунктом 5», а далі «після пункту 5 статті 7». */
const addedBelow = (draft, parent, { type, num }) => [...(draft.added || [])]
  .some(([key, nums]) => key.endsWith(`|${type}`) && (!parent.eId || key.startsWith(`${parent.eId}__`)) && nums.includes(String(num)));

/**
 * «Частину другу після пункту 4 доповнити абзацом такого змісту» (#233): новий абзац стоїть одразу після пункту 4. Нічого після нього в частині
 * немає — «можна застосувати»; є інший пункт чи абзац — посеред переліку чи все ж у кінці, вирішує людина: «перевірте місце», до чернетки не йде.
 */
function insertAfterNumbered(doc, ins, parent, draft, { base, contents, done }) {
  const { type, nums, count, after, afterOld, afterNamed } = ins.insert;
  const a = after.at(-1);
  const all = nodeLines(parent);
  const now = displayNum(a.num);
  const said = displayNum(afterNamed ?? a.num);
  const name = `${GEN[a.type]} ${said}${said === now ? '' : ` (у чинному тексті — ${NOM[a.type]} ${now})`}`;
  const inParent = (n) => draft.parts(n).post.filter((e) => !e.owner || within(e.owner, parent)).map((e) => e.text);
  const end = all.at(-1);
  let own = 1; // скільки абзаців у самому пункті
  // Рядки разом із пунктами; назва статті — не абзац.
  const withRows = wholeLines(parent)?.map((l) => l.n) ?? (RANK[parent.type] > RANK.article ? all : ownLines(parent).map((l) => l.n));
  // Пункт 32 додає сам проєкт («доповнити пунктом 32 …»): у чинному тексті його немає, а в чернетці він має бути останнім.
  if (!afterOld && (draft.added?.get(`${parent.eId}|${a.type}`) || []).includes(String(a.num))) {
    const text = end == null ? '' : inParent(end).at(-1) || '';
    const lead = leadingNum(text);
    own = text.split('\n').length;
    if (!lead || (digitsOf(a.num) ? digitsOf(lead) !== digitsOf(a.num) : lead !== String(a.num))) return result(ins, 'unrecognized', { ...base, problems: [`${nameOf(a.type, a.num)} додає сам проєкт, і місця після нього сервер не визначив; перевірте вручну`] });
  } else if (ins.insert.afterMoved) {
    return result(ins, 'unrecognized', { ...base, problems: [afterMovedText(ins.insert)] });
  } else if (!afterOld && addedBelow(draft, parent, a)) {
    return result(ins, 'unrecognized', { ...base, problems: [`${nameOf(a.type, a.num)} додає сам проєкт — в іншому елементі, ніж тут названо («${base.path}»); перевірте вручну, після чого вставити новий абзац`] });
  } else {
    const loc = find(doc, ins, after);
    if (!loc.found) return result(ins, loc.special ? 'unrecognized' : 'no_element', { ...base, problems: [loc.error], ...(loc.countDoubt && { countDoubt: true }) });
    const at = nodeLines(loc.node).at(-1);
    const k = all.indexOf(at);
    if (loc.sentence || k < 0) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити місце вставки'] });
    if (!draft.textOf(loc.node).trim()) return result(ins, 'unrecognized', { ...base, problems: [`${nameOf(a.type, afterNamed ?? a.num)} проєкт виключає вище; після чого вставити новий абзац, не видно — перевірте вручну`] });
    own = ownLines(loc.node).length;
    const rest = [...inParent(at), ...all.slice(k + 1).flatMap((n) => draft.line(n, undefined, parent))].filter((t) => t.trim());
    if (rest.length) {
      const edit = withNode({ kind: 'after', line: at, add: contents }, 'owner', parent);
      // Номер нового абзацу, якщо його названо, — за тими самими лічбами, що й нижче, але на цьому місці.
      const upto = withRows.filter((n) => n <= at).length;
      const counts = [ownLines(parent).filter((l) => l.n <= at).length, upto, own];
      const wrong = nums.length && !counts.some((n) => nums.every((x, j) => Number(x) === n + 1 + j));
      return result(ins, 'check_element', {
        ...base, newText: draft.preview(edit, parent), edit: null, ok: false, label: PLACE_LABEL, warning: true, placeDoubt: true,
        problems: [`після ${name} у «${base.path}» стоїть «${snippetOf(rest[0])}»: сервер ставить новий абзац перед цим рядком; перевірте, чи там його місце${wrong ? `; за лічбою разом із рядками пунктів він мав би мати номер ${span(upto + 1, upto + nums.length)}, а в тексті змін — ${nums.join(', ')}` : ''}`],
      });
    }
  }
  const total = partedArticle(parent) ? withRows.length : ownLines(parent).length;
  // Номер нового абзацу, якщо його названо: за лічбою без рядків пунктів, разом із ними або абзац самого пункту.
  if (nums.length && ![total, withRows.length, own].some((n) => nums.every((x, k) => Number(x) === n + 1 + k))) {
    return result(ins, 'numbering', { ...base, problems: [`у «${base.path}» абзаців: ${total}${withRows.length > total ? ` (разом із рядками пунктів — ${withRows.length})` : ''}; новий абзац після ${name} мав би мати номер ${span(total + 1, total + nums.length)}, а в тексті змін — ${nums.join(', ')}`] });
  }
  const r = done({ kind: 'after', line: end, add: contents }, { type, parent, pos: total, count, total, ...(ins.insert.countUnsure ? { countUnsure: true } : {}) });
  return { ...r, problems: goneTailNote(parent, 'новий абзац сервер ставить перед рядком, що стоїть після цього елемента') };
}

/** Номер для порядку: «4» → [4], «4-1» (4¹) → [4, 1]; літерні й крапкові — null. */
function numKey(num) {
  const s = String(num ?? '');
  return /^\d+(?:-\d+)*$/.test(s) ? s.split('-').map(Number) : null;
}
function cmpKey(a, b) {
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const d = (a[k] ?? -1) - (b[k] ?? -1);
    if (d) return d;
  }
  return 0;
}

/** «абзаци п'ятий і шостий замінити абзацом такого змісту» — лише абзаци, що йдуть підряд в одному елементі. */
function applyReplaceElements(doc, ins, draft) {
  const locs = ins.targets.map((tg) => {
    const loc = find(doc, ins, tg);
    return { ref: loc.ref, loc };
  });
  const miss = locs.find((x) => !x.loc.found);
  if (miss) return result(ins, miss.loc.special ? 'unrecognized' : 'no_element', { ref: miss.ref, problems: [miss.loc.error], ...(miss.loc.countDoubt && { countDoubt: true }) });
  const nodes = locs.map((x) => x.loc.node);
  const parent = nodes[0].parent;
  const nums = nodes.map((x) => Number(x.num));
  if (locs.some((x) => x.loc.sentence)) return result(ins, 'unrecognized', { problems: ['замінюються речення — сервер такого не перевіряє'] });
  if (nodes[0].type !== 'subpara' && ins.newType && ins.newType !== 'subpara') return replaceNumbered(ins, locs, nodes, draft);
  if (nodes.some((x) => x.type !== 'subpara' || x.parent !== parent) || nums.some((x, k) => k && x !== nums[k - 1] + 1)) {
    return result(ins, 'unrecognized', { problems: ['замінюються не абзаци, що йдуть підряд в одному елементі — сервер такого не перевіряє'] });
  }
  const contents = splitContents(ins.content || [], ins.count);
  if (contents.length !== ins.count) return result(ins, 'unrecognized', { problems: [`нових абзаців ${ins.count}, а текстів — ${contents.length}`] });
  const oldText = draft.textOf(parent);
  // Перший замінюваний абзац отримує новий текст, решта — виключаються.
  // Частини з цих абзаців немає без рядків пунктів — усі рахуємо разом із ними, а не кожен за своєю лічбою (wholeCount каже про це людині).
  const whole = locs.some((x) => x.loc.count?.kind === 'whole') ? wholeLines(parent) : null;
  const lines = whole ? nums.map((x) => whole[x - 1].n) : nodes.flatMap((x) => nodeLines(x));
  const edit = withNode({ kind: 'replace', lines, text: contents.join('\n') }, 'cover', nodes);
  const total = whole ? whole.length : ownLines(parent).length;
  return result(ins, 'ok', {
    ref: locs.map((x) => x.ref).join('; '), eId: parent.eId, path: nodePathOf(locs[0].loc.path), oldText, newText: draft.preview(edit, parent), edit,
    info: { type: 'subpara', parent, replaced: { from: nums[0], to: nums[nums.length - 1] }, count: contents.length, total, ...(ins.countUnsure ? { countUnsure: true } : {}) },
  });
}

/**
 * «пункти 1–3 частини другої замінити пунктами 1 та 2 такого змісту: «1) … 2) …»» — нумеровані елементи, що йдуть підряд
 * в одному елементі, замінюються іншими. Нові номери мають починатися з першого замінюваного; наступні елементи
 * зсуваються (про це — «… вважати …», checkRenumber).
 */
function replaceNumbered(ins, locs, nodes, draft) {
  const type = typeAsNamed(nodes[0], ins.targets[0]);
  const parent = nodes[0].parent;
  const nums = nodes.map((x) => plainInt(x.num));
  const ref = locs.map((x) => x.ref).join('; ');
  if (nodes.some((x) => x.type !== nodes[0].type || x.parent !== parent) || nums.some((x, k) => x == null || (k && x !== nums[k - 1] + 1))) {
    return result(ins, 'unrecognized', { ref, problems: ['замінюються елементи, що не йдуть підряд в одному елементі, — сервер такого не перевіряє'] });
  }
  if (ins.newType !== type) return result(ins, 'unrecognized', { ref, problems: [`замінюються ${NOM[type]}и, а нові елементи — ${NOM[ins.newType]}и: сервер такого не перевіряє`] });
  // Номери в проєкті — після перенумерації («пункти 2 і 3 замінити пунктами 2 і 3» — чинні 3 і 4): порівнюємо з ними.
  const named = ins.projectTargets ? plainInt(ins.projectTargets[0].at(-1).num) : nums[0];
  const newNums = ins.newNums || [];
  if (!newNums.length) return result(ins, 'unrecognized', { ref, problems: ['не названо номери нових елементів'] });
  let contents = ins.content || [];
  if (contents.length === 1 && newNums.length > 1) contents = splitByNumbers(contents[0], newNums) || contents;
  if (contents.length !== newNums.length) return result(ins, 'unrecognized', { ref, problems: [`нових елементів ${newNums.length}, а текстів — ${contents.length}`] });
  const oldText = draft.textOf(parent);
  const base = { ref, eId: parent.eId, path: nodePathOf(locs[0].loc.path), oldText };
  const problems = [];
  if (newNums.some((x, k) => plainInt(x) !== named + k)) {
    problems.push(`замінюються ${NOM[type]}и ${span(named, named + nums.length - 1)}, тож нові мали б мати номери ${span(named, named + newNums.length - 1)}, а в тексті змін — ${newNums.join(', ')}`);
  }
  contents.forEach((c, k) => {
    const lead = leadingNum(c);
    if (lead && digitsOf(lead) !== digitsOf(newNums[k])) problems.push(`новий ${nameOf(type, newNums[k])} починається з номера «${lead}»`);
  });
  if (problems.length) return result(ins, 'numbering', { ...base, problems });
  const edit = withNode({ kind: 'replace', lines: nodes.flatMap((x) => nodeLines(x)), text: contents.join('\n') }, 'cover', nodes);
  return result(ins, 'ok', {
    ...base,
    newText: draft.preview(edit, parent),
    edit,
    info: { type, parent, replaced: { from: nums[0], to: nums[nums.length - 1] }, count: newNums.length },
    problems: goneTailNote(nodes[nodes.length - 1], 'заміна не зачіпає рядка після цих елементів'),
  });
}

const nodePathOf = (path) => String(path).replace(/ → (?:абзац|пункт|підпункт|частина) [^→]+$/u, '');

/**
 * Застосовує інструкції одного акта по черзі: зміни того самого елемента накопичуються,
 * перенумерація звіряється з попередньою вставкою чи виключенням.
 * @param {object} doc — parseStructure(текст редакції)
 * @param {Array} instructions — інструкції одного акта (з parseInstructions)
 * @param {{edition?: string}} [opts] — дата редакції (РРРРММДД), на якій перевіряли; додається до кожного результату
 */
const ERROR_STATUS = new Set(['no_element', 'no_words', 'many_words', 'numbering']);
/** Номер кроку для порівняння шляхів: «розділ I», «розділ перший» і «розділ 1» — той самий розділ. */
const stepNum = (s) => (['section', 'subsection', 'chapter', 'book'].includes(s.type) && containerValue(normalizeNum(s.num ?? ''))) || normalizeNum(s.num ?? '');
const pathKey = (steps) => steps.map((s) => `${s.type}:${stepNum(s)}`).join('/');
/** Чи може «пункт 4 статті 7» бути «пунктом 4 частини другої статті 7»: кроки (pathKey) коротшого запису є в довшому в тому самому порядку. */
function sameElement(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const tail = long.at(-1).startsWith('subpara:') ? 2 : 1; // абзац — лише того самого пункту чи частини
  if (short.length < tail || short.slice(-tail).join('/') !== long.slice(-tail).join('/')) return false;
  let k = 0;
  for (const step of long) if (step === short[k]) k++;
  return k === short.length;
}

const dottedNumsCache = new WeakMap();
/** Номери крапкових елементів і статей акта — щоб пробувати лише наявні варіанти з надрядковим номером. */
function dottedNumsOf(doc) {
  if (!dottedNumsCache.has(doc)) {
    dottedNumsCache.set(doc, new Set([...dottedDescendants(doc.root).map((c) => c.num), ...descendantsOfType(doc.root, 'article').map((c) => normalizeNum(c.num))]));
  }
  return dottedNumsCache.get(doc);
}

/**
 * Крапкові номери (Податковий кодекс): надрядковий номер у частині номера змінює всі кроки, що з неї починаються, —
 * «підпункт 19.1.52 пункту 19.1 статті 19» → 19¹.1.52, 19¹.1, 19¹; «підпункт «б» пункту 136.1» → 136.1¹.
 * Так само злитий («136.11» = 136.1¹). → [{path, sup}] — варіанти, за якими зміна виконується.
 */
function dottedSupHits(doc, ins, draft, renumber) {
  const steps = [...ins.target, ...(ins.insert?.after || [])];
  const nums = [...steps.map((s) => String(s.num ?? '')), ...(ins.insert?.nums || []).map(String)];
  if (!nums.some(isDotted)) return [];
  const known = dottedNumsOf(doc);
  const prefixes = new Set();
  for (const n of nums) {
    const parts = n.split('.');
    if (!parts.every((p) => /^\d[\d-]*$/.test(p))) continue;
    for (let c = 1; c <= parts.length; c++) prefixes.add(parts.slice(0, c).join('.'));
  }
  const swapNum = (n, from, to) => (n === from ? to : n.startsWith(`${from}.`) ? to + n.slice(from.length) : n);
  const swapSteps = (xs, from, to) => xs?.map((x) => (x.num == null ? x : { ...x, num: swapNum(String(x.num), from, to) }));
  const hits = [];
  for (const P of prefixes) {
    const head = P.slice(0, P.lastIndexOf('.') + 1);
    const last = P.slice(head.length);
    if (!/^\d+$/.test(last)) continue;
    const variants = [];
    for (let k = 1; k <= 9; k++) variants.push([`${P}-${k}`, String(k)]);
    for (let j = last.length - 1; j >= 1; j--) {
      const supN = last.slice(j);
      if (supN[0] !== '0' && Number(supN) <= 40) variants.push([`${head}${last.slice(0, j)}-${supN}`, supN]);
    }
    for (const [to, sup] of variants) {
      // Новий елемент («доповнити підпунктом 19.1.47») ще не існує — тоді має існувати елемент, до якого його додають.
      if (!known.has(to)) continue;
      const alt = {
        ...ins,
        target: swapSteps(ins.target, P, to),
        ...(ins.insert ? { insert: { ...ins.insert, nums: ins.insert.nums.map((n) => swapNum(String(n), P, to)), after: swapSteps(ins.insert.after, P, to) || null } } : {}),
      };
      const r = applyInstruction(doc, alt, { draft, renumber });
      if (runs(r)) hits.push({ path: r.path || toRef(alt.target), sup, changed: alt.target.slice(-1) });
    }
  }
  return hits;
}

/**
 * Та сама інструкція з надрядковим номером в одному з кроків (стаття 115 → 115¹): що перевірити, якщо виконується рівно один варіант або
 * якщо на варіант вказує цифра, яка стоїть окремо поруч (тоді названо й решту); інакше — null.
 */
function supRetry(doc, ins, draft, renumber) {
  const hits = [];
  ins.target.forEach((s, i) => {
    if (!/^\d+$/.test(String(s.num))) return;
    for (let k = 1; k <= 40; k++) {
      const alt = { ...ins, target: ins.target.map((x, j) => (j === i ? { ...x, num: `${x.num}-${k}` } : x)) };
      // Надрядкові номери бувають двозначні (пункт 2²¹ у Правилах із десятками вставок): далі за ³ — лише якщо такий
      // елемент є, щоб не застосовувати зміну 40 разів.
      if (k > 3) {
        const r0 = refFor(doc, alt, alt.target.slice(0, i + 1));
        if (r0.error || !locate(doc, r0.ref).found) continue;
      }
      const r = applyInstruction(doc, alt, { draft, renumber });
      // З надрядковим номером зміна виконується, якщо рядок після останнього пункту вважати його абзацом (trailingRetry).
      if (runs(r) || (ERROR_STATUS.has(r.status) && trailingRetry(doc, alt, draft, renumber))) hits.push({ path: r.path || toRef(alt.target), sup: String(k), changed: [alt.target[i]] });
    }
    // Надрядковий номер злився з основним (PDF: «статтю 1481» = 148¹, «пункт 212» = 2¹² чи 21²): лише наявні елементи.
    const num = String(s.num);
    for (let j = num.length - 1; j >= 1; j--) {
      const supN = num.slice(j);
      if (supN[0] === '0' || Number(supN) > 40) continue;
      const alt = { ...ins, target: ins.target.map((x, t) => (t === i ? { ...x, num: `${num.slice(0, j)}-${supN}` } : x)) };
      const r0 = refFor(doc, alt, alt.target.slice(0, i + 1));
      if (r0.error || !locate(doc, r0.ref).found) continue;
      const r = applyInstruction(doc, alt, { draft, renumber });
      if (runs(r)) hits.push({ path: r.path || toRef(alt.target), sup: supN, changed: [alt.target[i]] });
    }
  });
  hits.push(...dottedSupHits(doc, ins, draft, renumber));
  // Кілька варіантів (48¹ і 48² однакові): цифра окремим рядком над інструкцією (чи над заголовком «У статті 48:») — це і є маленька цифра.
  const near = digitSets(ins).map((set) => hits.filter((h) => set.includes(h.sup))).find((x) => x.length) || (hits.length === 1 ? hits : []);
  if (!near.length) return null;
  const digits = digitSets(ins).length ? [...new Set(near.map((h) => h.sup))].filter((d) => digitSets(ins).at(-1).includes(d)) : [];
  const rest = hits.filter((h) => !near.includes(h));
  return { byDigits: digits.length > 0, hits, text: `у «${near.map((h) => h.path).join('», «')}» ця зміна виконується — можливо, у тексті загубився (чи злився з основним) надрядковий номер${tornNote(digits)}; перевірте номер вручну${rest.length ? ` (виконується вона і з іншою маленькою цифрою: ${supVariantsLabel(rest)})` : ''}` };
}

/** «двадцять перший» / «четвертий» → число або null. */
function ordinalWords(words) {
  const w = String(words).trim().split(/\s+/);
  if (w.length === 1) return ordinalValue(w[0]);
  if (w.length === 2 && /^(двадцять|тридцять)$/iu.test(w[0])) {
    const u = ordinalValue(w[1]);
    return u && u < 10 ? (/^дв/iu.test(w[0]) ? 20 : 30) + u : null;
  }
  return null;
}

// «{Абзац четвертий пункту 25 виключено …}», «{Абзаци четвертий і п'ятий … виключено}», «{Абзаци четвертий – шостий … виключено}».
// Портал часто не називає номер: «{Абзац пункту 23 виключено …}» — тоді це абзац на цьому самому місці.
const EXCLUDED_SUBPARA = /^\{\s*Абзац(и)?\s+(?:(.+?)\s+)?(?:пункту|підпункту|частини|статті|розділу|підрозділу|глави|додатка|примітки|преамбули)\s[^}]*?виключено/iu;

/**
 * Абзаци, виключені без перенумерації: у тексті бази від них лишилася примітка, а наступні абзаци примітки порталу (і
 * проєкти) рахують разом із виключеними. Позиції виключених абзаців за такою лічбою (1-based); перевіряємо, що номер у
 * примітці — саме наступна позиція, інакше лічба інша і нічого не повертаємо.
 */
function excludedSubparas(host) {
  if (!host?.items || !host.own?.length) return [];
  const out = [];
  let pos = 0;
  for (const it of host.items) {
    if (it.kind === 'line' && !it.sample) pos++; // зразок оформлення (structure.js, sampleLines) — не абзац
    if (it.kind !== 'note') continue;
    const m = noteText(it.note).match(EXCLUDED_SUBPARA);
    if (!m) continue;
    let nums = [];
    if (!m[2]) nums = m[1] ? [] : [pos + 1];
    else if (!m[1]) nums = [ordinalWords(m[2])];
    else {
      const r = m[2].split(/\s*[-–—]\s*/u);
      const ab = m[2].split(/\s+(?:і|та)\s+|\s*,\s*/u);
      if (r.length === 2) {
        const [a, b] = r.map(ordinalWords);
        if (a && b && b > a && b - a < 30) for (let k = a; k <= b; k++) nums.push(k);
      } else nums = ab.map(ordinalWords);
    }
    if (!nums.length || nums.some((x) => !x) || nums.some((x, k) => x !== pos + 1 + k)) continue;
    out.push(...nums);
    pos += nums.length;
  }
  return out;
}

/** Чи може абзац n (чинних менше) бути за лічбою з виключеними: якщо всі виключені видно за примітками — лише до їх загальної кількості. */
function countDoubt(host, n) {
  const ex = excludedSubparas(host);
  return !ex.length || Boolean(wholeLines(host)) || excludedRows(host).length > 0 || n <= host.own.length + ex.length;
}

/**
 * Помилка, що зникає, якщо рахувати виключені абзаци (як у примітках порталу): «абзац восьмий пункту 12» → чинний абзац 6.
 * Не стверджуємо помилку проєкту: «перевірте, чи це той абзац», текст до і після зміни людина бачить.
 */
function excludedRetry(doc, ins, draft, renumber) {
  const i = ins.target.map((s) => s.type).lastIndexOf('subpara');
  if (i < 1 || !/^\d+$/.test(String(ins.target[i].num))) return null;
  const r0 = refFor(doc, ins, ins.target.slice(0, i));
  if (r0.error) return null;
  const host = locate(doc, r0.ref);
  if (!host.found) return null;
  const ex = excludedSubparas(host.node);
  const n = Number(ins.target[i].num);
  if (!ex.length || ex.includes(n) || !ex.some((x) => x < n)) return null;
  const m = n - ex.filter((x) => x < n).length;
  const alt = { ...ins, target: ins.target.map((x, j) => (j === i ? { ...x, num: String(m) } : x)) };
  const r = applyInstruction(doc, alt, { draft, renumber });
  // check_element (наприклад, closerSibling) лишається попередженням: його причина йде в перелік разом із підказкою.
  if (r.status !== 'ok' && r.status !== 'check_element') return null;
  return result(ins, 'check_element', {
    ...r, status: 'check_element', ok: false, label: 'перевірте лічбу абзаців', warning: true, edit: null,
    problems: [...(r.problems || []), `у «${host.path || r0.label}» є виключені абзаци (${ex.join(', ')}), від яких лишилися примітки; якщо рахувати їх, як у примітках порталу, ${nameOf('subpara', n)} — це чинний абзац ${m}, і зміна виконується; перевірте, чи це той абзац`],
  });
}

/**
 * Зміну застосовано до абзацу за лічбою сервера (лише чинні абзаци), а перед ним в елементі є виключені абзаци, від яких
 * лишилися примітки. Примітки порталу й акти про зміни часто рахують і виключені — тоді «абзац N» означає інший чинний
 * абзац, і «можна застосувати» не перевірено (правило 8 CLAUDE.md): попередження з обома абзацами, до чернетки не йде.
 */
function excludedAmbiguity(doc, ins, r, draft, renumber) {
  // «Пункт 2 після абзацу четвертого доповнити …» — номер абзацу в insert.after; інакше — у цілі зміни.
  const after = ins.op === 'insert_element' && ins.insert?.after?.at(-1)?.type === 'subpara' ? ins.insert.after : null;
  const steps = after || ins.target || [];
  const i = after ? steps.length - 1 : steps.map((s) => s.type).lastIndexOf('subpara');
  if (i < 1 || !/^\d+$/.test(String(steps[i].num))) return null;
  const withNum = (m) => {
    const st = steps.map((x, j) => (j === i ? { ...x, num: String(m) } : x));
    return after ? { ...ins, insert: { ...ins.insert, after: st } } : { ...ins, target: st };
  };
  const r0 = refFor(doc, ins, steps.slice(0, i));
  if (r0.error) return null;
  const host = locate(doc, r0.ref);
  if (!host.found) return null;
  const ex = excludedSubparas(host.node);
  const n = Number(steps[i].num);
  if (!ex.length || Math.min(...ex) > n) return null;
  const lines = host.node.own || [];
  const snip = (k) => {
    const t = String(lines[k - 1]?.text ?? '').replace(/\s+/g, ' ').trim();
    return t.length > 90 ? `${t.slice(0, 89)}…` : t;
  };
  const where = host.path || r0.label;
  let other;
  if (ex.includes(n)) other = `${nameOf('subpara', n)} — виключений`;
  else {
    const m = n - ex.filter((x) => x < n).length;
    const alt = applyInstruction(doc, withNum(m), { draft, renumber });
    other = `${nameOf('subpara', n)} — чинний абзац ${m}${snip(m) ? ` («${snip(m)}»)` : ''}, і зміна там ${alt.status === 'ok' ? 'теж виконується' : `не виконується (${alt.label})`}`;
  }
  return result(ins, 'check_element', {
    ...r, status: 'check_element', ok: false, label: 'перевірте лічбу абзаців', warning: true, edit: null, excludedCount: true,
    problems: [...(r.problems || []), `у «${where}» є виключені абзаци (${ex.join(', ')}), від яких лишилися примітки. Сервер рахує лише чинні абзаци: ${nameOf('subpara', n)}${snip(n) ? ` — «${snip(n)}»` : ''}, і за цією лічбою зміна виконується. Якщо рахувати й виключені, як у примітках порталу й актах про зміни, ${other}. Перевірте, чи це той абзац`],
  });
}

/**
 * «Абзац другий пункту 73.2», а цей рядок стоїть за місцем виключеного підпункту 73.2.3 (#213): він може бути й залишком виключеного чи абзацом
 * 73.2.2. Зміна такого рядка (чи вставка поруч із ним) — «перевірте, чи це той абзац», а не «можна застосувати».
 */
function cutAmbiguity(doc, ins, r) {
  const insert = ins.op === 'insert_element' && ins.insert?.type === 'subpara' ? ins.insert : null;
  const after = insert?.after?.at(-1)?.type === 'subpara' ? insert.after : null;
  const next = insert && !after ? plainInt(insert.nums?.[0]) : null; // «доповнити абзацом третім» — після другого
  const paths = after ? [after] : next > 1 ? [[...(ins.target || []), { type: 'subpara', num: String(next - 1) }]] : ins.op === 'replace_elements' && ins.targets?.length ? ins.targets : [ins.target || []];
  for (const p of paths) {
    const i = p.map((s) => s.type).lastIndexOf('subpara');
    const ref = i < 1 ? null : refFor(doc, ins, p.slice(0, i + 1));
    const loc = ref && !ref.error ? locate(doc, ref.ref) : null;
    if (!loc?.found || !loc.count?.cut) continue;
    return result(ins, 'check_element', { ...r, status: 'check_element', ok: false, label: 'перевірте, чи це той абзац', warning: true, edit: null, excludedCount: true, problems: [...(r.problems || []), loc.countNote] });
  }
  return null;
}

/**
 * Абзаци частини чи пункту з рядками «1) …», «а) …» рахують по-різному: сервер — без них, юристи й примітки порталу — підряд, разом із
 * ними (#197). Якщо за цими двома лічбами «абзац N» — різні рядки або він є лише за другою, «можна застосувати» не доведено:
 * «перевірте лічбу абзаців» з текстом абзацу; до чернетки така зміна не йде. wholeCount: 'element' — непевно, чи це взагалі той елемент
 * (абзац є лише за повною лічбою чи стоїть після виключених), 'count' — за обома лічбами абзац є. Помилка в абзаці, що є лише за другою лічбою, — «не розпізнано».
 */
function wholeCount(doc, ins, r) {
  const insert = ins.op === 'insert_element' && ins.insert?.type === 'subpara';
  const after = insert && ins.insert.after?.at(-1)?.type === 'subpara' ? ins.insert.after.at(-1).num : null;
  const named = after ?? (insert ? ins.insert.nums?.[0] : null);
  // «Абзаци другий – восьмий замінити …»: непевний може бути кожен із них, а не лише перший.
  const paths = ins.op === 'replace_elements' && ins.targets?.length ? ins.targets : [ins.target || []];
  const asks = named != null ? [{ steps: ins.target || [], num: named }] : paths.flatMap((p) => {
    const i = p.map((s) => s.type).lastIndexOf('subpara');
    return i < 1 ? [] : [{ steps: p.slice(0, i), num: p[i].num }];
  });
  const n0 = asks.length ? plainInt(asks[0].num) : null;
  const r0 = n0 && asks[0].steps.length ? refFor(doc, ins, asks[0].steps) : null;
  const host = r0 && !r0.error ? locate(doc, r0.ref) : null;
  if (!host?.found) return null;
  const whole = wholeLines(host.node);
  const gone = excludedRows(host.node);
  const own = host.node.own;
  if (!whole && !gone.length) return null;
  const nums = asks.map((x) => plainInt(x.num)).filter((n) => n && n <= (whole || own).length);
  if (nums.length < asks.length) return null;
  // «Статтю 5 після абзацу другого частини другої доповнити»: абзаци пораховано в статті, а не в названій частині, — свого абзацу не називаємо.
  const missed = after != null && ins.insert.after.slice(0, -1).find((s) => !(ins.target || []).some((t) => t.type === s.type && String(t.num) === String(s.num)));
  if (missed) {
    return r.status === 'unrecognized' ? null : result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [`місце вставки — ${nameOf('subpara', after)}, ${nameOf(missed.type, missed.num)}, а сервер рахує абзаци в «${host.path || r0.label}»; перевірте вручну, куди його вставити`] });
  }
  const lost = (line) => gone.some((x) => x <= line.n);
  // Насамперед — абзац, який є лише за повною лічбою, далі — різні рядки за двома лічбами, далі — той самий рядок після виключених.
  const rank = (n) => (!own[n - 1] ? 0 : whole && whole[n - 1].n !== own[n - 1].n ? 1 : lost(own[n - 1]) ? 2 : 3);
  const n = [...nums].sort((x, y) => rank(x) - rank(y))[0];
  const kind = rank(n);
  // «Після абзацу першого доповнити …», а одразу після нього — пункти: новий абзац може стояти і перед ними, і після них.
  const between = kind === 3 && after != null && whole && n < whole.length && whole[n].n !== own[n]?.n ? whole[n] : null;
  if (kind === 3 && !between) return null;
  const mine = own[n - 1];
  const other = (whole || own)[n - 1];
  const where = host.path || r0.label;
  const how = `разом із ${rowsLabel(host.node)}, як у примітках порталу`;
  // Перед рядком є виключені: примітки порталу рахують і їх, тож який саме це рядок, не кажемо.
  const said = lost(other) ? 'інший рядок (є ще й виключені)' : `«${snippetOf(other.text)}»`;
  const doubt = (why) => result(ins, 'check_element', { ...r, status: 'check_element', label: 'перевірте лічбу абзаців', ok: false, warning: true, edit: null, wholeCount: kind === 0 || kind === 2 ? 'element' : 'count', problems: [...(r.problems || []), why] });
  if (kind === 0) {
    const few = own.length ? `абзаців без рядків пунктів — ${own.length}` : 'окремих абзаців немає';
    if (insert && after == null) {
      // «Доповнити абзацом четвертим»: без рядків пунктів це кінець елемента, а разом із ними — місце посередині.
      const place = `перед ${lost(other) ? 'іншим рядком' : said}`;
      if (r.status === 'numbering') return result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), `але якщо рахувати ${how}, новий ${nameOf('subpara', n)} стає ${place}; перевірте вручну, куди його вставити`] });
      if (r.status !== 'ok') return null;
      return doubt(`у «${where}» ${few}, і за цією лічбою новий ${nameOf('subpara', n)} стає в кінці, а якщо рахувати ${how}, — ${place}; перевірте, куди його вставити`);
    }
    const last = nums.at(-1);
    const why = `у «${where}» ${few}; якщо рахувати їх ${how}, ${nums.length > 1
      ? `абзаци ${span(nums[0], last)} — це рядки від «${snippetOf(whole[nums[0] - 1].text)}» до «${snippetOf(whole[last - 1].text)}»`
      : `${nameOf('subpara', n)} — це ${said}`}`;
    if (r.status === 'ok' || r.status === 'check_element') return doubt(`${why}, і зміна виконується; перевірте, чи ${nums.length > 1 ? 'це ті абзаци' : 'це той абзац'}`);
    if (ERROR_STATUS.has(r.status) || r.status === 'unrecognized') return result(ins, 'unrecognized', { ref: r.ref, problems: [...(r.problems || []), `${why}; перевірте вручну`] });
    return null;
  }
  if (r.status !== 'ok') return null;
  if (between) {
    return doubt(`у «${where}» після абзацу ${n} («${snippetOf(mine.text)}») стоять рядки пунктів: сервер ставить новий абзац після них, а якщо рахувати абзаци ${how}, він має стояти перед «${snippetOf(between.text)}»; перевірте, куди його вставити`);
  }
  if (kind === 2) {
    return doubt(`у «${where}» перед абзацом ${n} («${snippetOf(mine.text)}») є виключені пункти, від яких лишилися примітки; примітки порталу рахують і їх, тоді абзац з цим номером інший; перевірте, чи це той абзац`);
  }
  return doubt(`у «${where}» абзаци рахують по-різному: без рядків пунктів ${nameOf('subpara', n)} — «${snippetOf(mine.text)}», і за цією лічбою зміна виконується, а ${how}, — ${said}; перевірте, чи це той абзац`);
}

// Заголовок документа змін назвав документ лише схоже на назву з постанови (ins.docUnsure, #168).
const DOC_UNSURE_LABEL = 'перевірте, чи це той документ';
// Назви — повністю (до 300 знаків): відрізнятися вони можуть саме в кінці («… реєстру» / «… реєстру боржників»).
const fullName = (s) => {
  const t = String(s || '').replace(/\s+/gu, ' ').trim();
  return t.length > 300 ? `${t.slice(0, 299)}…` : t;
};
// inAct — назву звірено не з постановою, а з назвою документа в офіційному тексті акта (#172); з truncated — назву в заголовку документа
// змін розбір прочитав не всю.
const docUnsureNote = (u) => (u.truncated && u.inAct
  ? `назву прочитано не повністю; перевірте, чи це той документ: у заголовку документа змін сервер прочитав лише «${fullName(u.head)}», в офіційному тексті акта — «${fullName(u.doc)}»`
  : u.truncated
    ? `назву прочитано не повністю; перевірте, чи це той документ: у заголовку документа змін — «${fullName(u.head)}», у постанові сервер прочитав лише «${fullName(u.doc)}»`
    : `перевірте, чи це той документ: ${u.said ? 'у проєкті' : 'у заголовку документа змін'} — «${fullName(u.head)}», ${u.inAct ? 'в офіційному тексті акта' : 'у постанові'} — «${fullName(u.doc)}»`);

/**
 * Та сама назва в іншому відмінку (#172): у заголовку змін — «до Ліцензійних умов …», «до плану заходів …», у тексті акта — «ЛІЦЕНЗІЙНІ
 * УМОВИ …», «ПЛАН заходів …». sameDocName (#168: обидві назви в родовому) порівнює перші п'ять літер слова, і «умов» / «умови» для неї
 * різні. Правило — sameNameAnyCase (structure.js); тут — без реквізитів і номера виноски, як у sameDocName.
 */
function sameHeadAnyCase(head, name) {
  const bare = (s) => String(s || '').replace(DOC_NAME_END, '');
  return sameNameAnyCase(FOOTNOTE_END.test(bare(name)) ? bare(head) : bare(head).replace(FOOTNOTE_END, ''), bare(name));
}

/** Лише слова виду документа: «Порядку», «Порядку та умовах» — сама назва документа не звужує. */
/** Чи слово — прикметник у назві документа («Типове», «Державної», «Технічному»), а не слово виду («Положенні», «Рекомендацій», «Плані»). */
const isTitleAdj = (w) => /(?:ий|[нвктчшщ]ій|(?:(?<![аея]н)н|ськ|цьк|зьк|[оеє]в|робоч)[аеі]|(?<!н)ня|ого|ої|[иі]х|ому|им)$/u.test(w)
  && !/^(?:план(?:у|и|ів|і|ом)?|настанов[аі]|доктрин[аі]|основ[аі]|умов[аі]|цін[аі]|режим)$/u.test(w);
/** Початок назви документа — прикметники й слово виду («Типове положення», «Методичні рекомендації», «Норми і правила», «План заходів»): {adj, kind, n} або null. */
function titleKind(words) {
  let k = 0;
  while (k < words.length - 1 && k < 5 && isTitleAdj(words[k])) k++;
  if (!words[k]) return null;
  let n = k + 1;
  while (/^(?:та|і|й)$/u.test(words[n] || '') && words[n + 1]) n += 2;
  if (/^план/u.test(words[k]) && /^(?:заходів|дій)$/u.test(words[n] || '')) n++;
  if (/^\d+$/u.test(words[n] || '')) n++; // «Національний стандарт № 1»
  return { adj: words.slice(0, k), kind: words.slice(k, n).filter((w) => !/^(?:та|і|й)$/u.test(w)), n };
}
const titleWords = (s) => cyrillicLook(s).toLowerCase().replace(/[’ʼ`´'‘]/gu, '').replace(/проєкт/gu, 'проект').replace(/(?<=\p{L})\s*[-‐‑]\s*(?=\p{L})/gu, '').split(/[^\p{L}\d]+/u).filter(Boolean);
const withAnd = (s) => String(s || '').replace(/\s*,\s*(?=\p{L})/gu, ' та '); // «Порядок, умови та критерії …»
/** Уся назва — лише вид документа («Порядку», «Технічного регламенту», «Особливостей»), а не «Порядку складання»: так коротко називають документ, названий раніше повністю. */
const shortTitle = (s) => {
  const words = titleWords(withAnd(s));
  const x = titleKind(words);
  return x?.n === words.length ? x : null;
};

/**
 * Назва документа в проєкті (said) і в офіційному тексті (name) — та сама, попри відмінок і набір (#175): «проєкту» / «проекту», апостроф, слово,
 * розірване в PDF («П оложенн і про»), «(далі – Порядок)», схожа латинська літера.
 */
function sameTitle(said, name) {
  const bare = (s) => String(s || '').replace(/\s*\(\s*далі\s*[^()]*\)/giu, '').replace(DOC_NAME_END, '').replace(/\s+/gu, ' ');
  let [a, b] = [bare(said), bare(name)];
  if (!FOOTNOTE_END.test(b)) a = a.replace(FOOTNOTE_END, '');
  const x = titleWords(a);
  const y = titleWords(b);
  const short = shortTitle(a);
  const long = short && titleKind(titleWords(withAnd(b)));
  // «Порядку» — і «Тимчасовий порядок …», «Ліцензійних умов» — «Ліцензійні умови провадження …»; «Програми» — не «Порядок виконання програм».
  if (long) {
    const rest = [...long.adj];
    const adj = short.adj.every((w) => { const i = rest.findIndex((v) => sameNameAnyCase(w, v)); return i >= 0 && rest.splice(0, i + 1); });
    return adj && (short.kind.length === 1 ? long.kind.some((v) => sameNameAnyCase(short.kind[0], v)) : short.kind.every((w, i) => long.kind[i] && sameNameAnyCase(w, long.kind[i])));
  }
  // Слово з офіційного тексту в проєкті може складатися з кількох шматків («П оложенн і»), зазвичай — з одного.
  const dead = new Set();
  const fits = (i, j) => {
    if (j === y.length) return i === x.length;
    const key = i * 1000 + j;
    if (dead.has(key)) return false;
    for (let k = 1; k <= 5 && i + k <= x.length; k++) {
      const w = x.slice(i, i + k).join('');
      if (k > 1 && w.length > y[j].length) break; // «майна ЗСУ» — не «майна»
      if (sameNameAnyCase(w, y[j]) && fits(i + k, j + 1)) return true;
    }
    dead.add(key);
    return false;
  };
  return y.length > 0 && fits(0, 0);
}

/**
 * Документ, якого постанова не назвала (ins.docNameCheck = {attachment, truncated}, #172): назва із заголовка документа змін і назва
 * знайденого документа в офіційному тексті акта (titleText || heading, як pickByTitle; без підзаголовка «Загальні положення» — і для
 * людини). Точний збіг (sameDocName → 'exact' чи та сама назва в іншому відмінку) — сумніву немає; інакше {head, doc, truncated, inAct:
 * true}. Назву в заголовку прочитано не всю (truncated) — сумнів завжди. Документа за назвою однозначно не знайдено: зміна до нього й
 * так не перевірена, а зміна до його додатка (own — додаток, знайдений за номером) — звіряємо з назвою документа в заголовку додатка
 * («Додаток 1 / до Порядку …»).
 */
function docNameDoubt(doc, check, own) {
  const head = String((check.said ? saidTitle(check.attachment) : check.attachment.name) || '').replace(/\s+/gu, ' ').replace(/[\s,.;:]+$/u, '').trim();
  const att = findAttachment(doc, check.attachment);
  const annex = !att && own?.annex != null ? findAttachment(doc, own) : null;
  if (!att && !annex) return null;
  // Назва, набрана великими в кількох рядках, — повністю (titleText), як і при виборі документа за назвою (pickByTitle).
  const name = String(att ? att.fullTitle || att.titleText || att.heading || '' : annex.annexTo || '').replace(/\s+/gu, ' ').trim();
  const doubt = { truncated: Boolean(check.truncated), inAct: true, ...(check.said ? { said: true } : {}) };
  if (!name) {
    // Назву в шапці не виділено («Критерії з визначення …» не великими літерами): чи є там сама ця назва.
    const top = att ? doc.lines.filter((l) => l.n >= att.lineStart && l.n < att.lineStart + 25 && l.text.trim()).map((l) => l.text.trim()) : [];
    const there = !check.truncated && !shortTitle(head) && top.some((_, i) => [1, 2, 3, 4, 5, 6].some((k) => sameTitle(head, top.slice(i, i + k).join(' '))));
    return there ? null : { head, doc: 'без назви', ...doubt };
  }
  const bare = name.replace(SUBTITLE_END, '');
  // Назву, якої документ набуде за цим самим проєктом («у назві Порядку слова … виключити»), проєкт може вживати вже новою.
  const same = (n) => Boolean(n) && (sameDocName(head, n, n) === 'exact' || sameHeadAnyCase(head, n) || sameTitle(head, n));
  const exact = [name, bare, att?.titleMore, ...(check.renamed?.(att) || [])].some(same);
  return exact && !check.truncated ? null : { head: head.replace(/⟦\d+⟧/gu, '«…»'), doc: bare || name, ...doubt };
}

/** Копія чернетки з тими самими внесеними змінами й номерами доданих елементів; далі зміни вносяться окремо. */
function forkDraft(draft) {
  const copy = Object.assign(Object.create(Object.getPrototypeOf(draft)), draft);
  copy.work = new Map(draft.work);
  if (draft.added) copy.added = new Map([...draft.added].map(([k, v]) => [k, [...v]]));
  return copy;
}

/** Чи залежить номер якоїсь із частин 1–n (без номерів у тексті) від того, як рахувати виключені (#208): ті, що стоять далі, на нього не впливають. */
const partsShifted = (parent, n) => Boolean(parent?.partsGone)
  && parent.children.filter((c) => c.type === 'para').some((c, k) => Number(c.num) <= n && (c.partRange || Number(c.num) !== k + 1));

/**
 * Частини статті в тексті не пронумеровано, якісь із них виключено, і номер названої частини примітки порталу не підтверджують (#208): за
 * лічбою лише чинних це інша частина. Ні «можна застосувати», ні помилки не доведено: «перевірте лічбу частин», до чернетки зміна не йде.
 */
function partsCount(doc, ins, r) {
  const target = ins.target || [];
  const paths = ins.op === 'replace_elements' && ins.targets?.length ? [...ins.targets] : [target];
  // «Статтю 9 після частини третьої доповнити …» — номер частини в insert.after.
  const after = (ins.insert?.after || []).filter((s) => !target.some((t) => t.type === s.type));
  if (after.length) paths.push([...target, ...after]);
  let note = null;
  for (const p of paths) {
    const i = p.map((s) => s.type).lastIndexOf('para');
    if (i < 1) continue;
    const { ref, error } = refFor(doc, ins, p.slice(0, i + 1));
    const loc = error ? null : locate(doc, ref);
    if (loc?.found && loc.count?.parts) note ||= loc.countNote;
  }
  // «Доповнити частиною п'ятою», а номер останньої частини непевний: можливо, вона вже п'ята або лише третя.
  if (!note && ins.insert?.type === 'para' && ins.insert.nums?.length && runs(r)) {
    const last = r.info?.parent?.children?.filter((c) => c.type === 'para').at(-1);
    if (last?.partRange) note = locate(doc, last.eId).countNote;
  }
  if (!note) return null;
  const why = `${note.charAt(0).toLowerCase()}${note.slice(1)}`;
  if (r.status === 'ok' || r.status === 'check_element') {
    return result(ins, 'check_element', { ...r, status: 'check_element', label: r.status === 'ok' ? 'перевірте лічбу частин' : r.label, ok: false, warning: true, edit: null, partsCount: true, problems: [...(r.problems || []), why] });
  }
  return ERROR_STATUS.has(r.status) ? result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), why] }) : null;
}

/**
 * Застосовує інструкції по черзі. excludedCheck — попереджати про лічбу абзаців і частин з виключеними (excludedAmbiguity, partsCount);
 * draft_amendments вимикає: там абзац називає сама людина, а текст змін складає сервер за своєю лічбою.
 */
export function applyAll(doc, instructions, { edition = null, draft = new Draft(doc), excludedCheck = true } = {}) {
  const out = [];
  const byN = new Map();
  // Зміни, щодо документа яких сервер не певен (ins.docUnsure, #168; назва не збіглася з документом в акті — nameDoubt, #172), —
  // «перевірте, чи це той документ» і до чернетки не йдуть. Щоб
  // наступні зміни того самого документа перевірялися так само, як без сумніву (друга заміна слів шукає слова, вставлені першою), вони
  // перевіряються на копії чернетки (shadow), у яку внесено й ці зміни; решта змін вноситься в обидві. Так само — новий пункт чи підпункт, місце
  // якого людина має перевірити (placeDoubt, #294): його номер далі зайнятий, а текст — лише в копії.
  let shadow = null;
  // Нові елементи, які додали такі зміни: у чинному тексті їх немає, тож помилка в них — не вада проєкту.
  const unsureAdded = [];
  // Сумнів щодо назви документа (ins.docNameCheck, #172) — один на документ змін (той самий об'єкт docNameCheck), а якщо документа за
  // назвою не знайдено — на додаток, у якому зміна.
  const nameDoubts = new Map();
  // Нові назви, які проєкт дає цьому акту чи його документу, — від тексту до змін цього проєкту.
  const asWas = forkDraft(draft);
  const actKeyOf = (x) => [x?.kind, x?.num, x?.date].join('|');
  const newNames = (of) => (att) => instructions.filter((x) => x.status === 'parsed' && x.target?.length === 1 && ['title', 'heading'].includes(x.target[0].type) && actKeyOf(x.act) === actKeyOf(of.act)
    && (!x.attachment || !att || findAttachment(doc, x.attachment) === att))
    .map((x) => applyInstruction(doc, x, { draft: forkDraft(asWas) }).newText).filter(Boolean).map((x) => x.replace(/^[\s«“„"]+|[\s»”".;]+$/gu, '').replace(/^(?:Деякі питання|Про затвердження)\s+/u, ''));
  const saidChecks = new Map();
  const nameDoubt = (ins) => {
    const byHead = checkDoubt(ins, ins.docNameCheck);
    if (byHead || !excludedCheck || !ins.attachment?.name || ins.docUnsure) return byHead;
    // Документ назвала постанова, блок чи сама зміна («Внести до Порядку …, затвердженого …, такі зміни:») — його назву теж звіряємо з офіційним текстом (#175).
    const key = JSON.stringify([saidTitle(ins.attachment).toLowerCase(), ins.attachment.ofFull, ins.attachment.of, ins.act?.num, ins.act?.date]);
    if (!saidChecks.has(key)) saidChecks.set(key, { attachment: ins.attachment, said: true, renamed: newNames(ins) });
    const check = saidChecks.get(key);
    if (ins.attachment.annex == null) return checkDoubt(ins, check);
    if (check.annex === undefined) check.annex = annexDoubt(doc, check);
    return check.annex;
  };
  const checkDoubt = (ins, check) => {
    if (!check?.attachment) return null;
    if (!nameDoubts.has(check)) nameDoubts.set(check, new Map());
    const byOwn = nameDoubts.get(check);
    const own = ins.attachment?.annex != null ? ins.attachment : null;
    if (!byOwn.has(own)) byOwn.set(own, docNameDoubt(doc, check, own));
    return byOwn.get(own);
  };
  // Зміни з інших документів змін, які правило копії зробило «не розпізнано» (їх не внесено ніде): наступна зміна того самого елемента
  // без них може дати іншу відповідь, ніж з ними.
  const shadowSkipped = [];
  const sameEl = (p, q) => Boolean(p && q) && (p === q || p.startsWith(`${q}__`) || q.startsWith(`${p}__`));
  // «частини другу і третю вважати відповідно частинами четвертою і п'ятою; у частині четвертій слова …» — далі в тексті
  // змін нові номери: «частина четверта» — це чинна частина друга.
  const renamed = new Map();
  // Номери, які перенумерація звільнила: «п'ятий» після «п'ятий – дев'ятий вважати шостим – десятим» — уже не чинний абзац 5, а щойно доданий.
  const vacated = new Map();
  const rename = (x, pairs, was) => {
    // «пункт 5 виключити … пункти 6, 7 розділу II вважати пунктами 5, 6», а далі просто «у пункті 6»: той самий номер — і без розділу. Якщо ж розділ
    // назвала сама зміна чи заголовок, «пункт 6» без нього може бути з будь-якого розділу.
    const { loose } = x.renumber;
    const keys = (steps) => [steps, ...(loose ? [withoutSteps(steps, loose)] : [])].map((y) => keyOf(x, y));
    for (const steps of was) for (const key of keys(steps)) vacated.set(key, x.renumber.after);
    for (const [to, from] of pairs) {
      for (const key of keys(to)) {
        renamed.set(key, from);
        vacated.delete(key);
      }
    }
  };
  // Попередній виклик (інша редакція) міг уточнити місце зміни — починаємо з того, що сказано в проєкті.
  for (const x of instructions) if (x.saidAs && x.lower !== undefined) Object.assign(x, x.saidAs);
  nameSections(doc, instructions);
  const renumbersAfter = instructions.filter((x) => x.op === 'renumber' && x.renumber?.after != null).map((x) => x.renumber.after);
  // Вставки, які сервер не застосував: після них номери в тому самому елементі могли змінитися (проєкт рахує з ними).
  const unappliedInserts = [];
  // Елементи, чийого нового тексту не внесено, бо він один на кілька (sharedText): чинний текст у них уже не той, який має на увазі проєкт.
  const unappliedTexts = [];
  // Перенумерації, яких не прочитано (unreadRenumber): номери далі в тому самому елементі непевні.
  const unreadRenumbers = [];
  // Номер у тексті змін → номер у чинному тексті (найдовший перейменований префікс). Ключ — з документом: «пункти 5–27
  // вважати 4–26» в одній інструкції не стосується пунктів іншої інструкції, затвердженої тим самим наказом.
  const docOf = (x) => (x.attachment ? `${x.attachment.annex ?? ''}|${String((x.attachment.ofFull ? `додаток до ${x.attachment.ofFull}` : saidTitle(x.attachment)) || '').toLowerCase().split(/[^\p{L}']+/u).filter(Boolean).map((w) => w.slice(0, 5)).join(' ')}` : '');
  const keyOf = (x, steps) => `${docOf(x)}#${pathKey(steps)}`;
  const translate = (x, target) => {
    for (let k = target.length; k > 0; k--) {
      const was = renamed.get(keyOf(x, target.slice(0, k)));
      if (was) return [...was, ...target.slice(k)];
    }
    return target;
  };
  /**
   * Чи звільнила перенумерація цей номер або номер вищого елемента («пункт 4 частини другої», а частина друга — вже третя), а якщо елемент названо
   * не так докладно («пункт 4 статті 7», а перенумеровано в частині другій), — чи змінила.
   */
  const numberMoved = (x, steps) => steps.some((_, n) => {
    const part = steps.slice(0, n + 1);
    const key = keyOf(x, part);
    if (vacated.has(key)) return true;
    if (renamed.has(key)) return false;
    const own = `${docOf(x)}#`;
    return [...vacated.keys(), ...renamed.keys()].some((k) => k.startsWith(own) && sameElement(k.slice(own.length).split('/'), pathKey(part).split('/')));
  });
  /** Чи змінює проєкт вище номери елементів такого виду (types) у тому самому документі. */
  const levelMoved = (x, types) => [...vacated.keys(), ...renamed.keys()].some((k) => k.startsWith(`${docOf(x)}#`) && types.includes(k.split('/').at(-1).split('#').at(-1).split(':')[0]));
  for (const ins0 of instructions) {
    // Номер розділу, знайдений за назвою, — з офіційного тексту, а решта номерів у проєкті після «розділ III вважати розділом II» — уже нові. Не змішуємо й не вгадуємо.
    // Місце лишаємо таким, як у проєкті (saidAs): номер з офіційного тексту тут означав би вже інший розділ.
    if (ins0.byTitle && levelMoved(ins0, ins0.byTitle.types)) Object.assign(ins0, ins0.saidAs, { untitled: `вище проєкт змінює нумерацію розділів (глав), а тут місце названо заголовком (${ins0.byTitle.said}): де саме ця зміна, сервер не визначив — перевірте вручну` });
    let ins = ins0;
    if (renamed.size && ins.target?.length) {
      const t = translate(ins, ins.target);
      // «абзаци восьмий і дев'ятий замінити …» — у нових номерах усі, а не лише перший.
      const targets = ins.op === 'replace_elements' ? ins.targets.map((x) => translate(ins, x)) : null;
      if (t !== ins.target || targets?.some((x, k) => x !== ins.targets[k])) ins = { ...ins, target: t, projectTarget: ins.target, ...(targets ? { targets, projectTargets: ins.targets } : {}) };
    }
    // «доповнити пункт після абзацу двадцять сьомого [новим абзацом двадцять восьмим]» після «абзаци 21–27 вважати 24–30»: «після …» і
    // номери нових абзаців — теж у нових номерах; перекладаємо в чинну нумерацію (лише абзаци: їхні номери — тільки місце).
    if (renamed.size && ins.op === 'insert_element' && ins.insert?.type === 'subpara' && ins.insert.after?.length) {
      const a = translate(ins, ins.insert.after);
      const was = plainInt(ins.insert.after[ins.insert.after.length - 1].num);
      const now = a[a.length - 1].type === 'subpara' ? plainInt(a[a.length - 1].num) : null;
      if (a !== ins.insert.after && was != null && now != null) {
        const d = was - now;
        const nums = (ins.insert.nums || []).map((x) => (plainInt(x) != null ? String(plainInt(x) - d) : x));
        ins = { ...ins, insert: { ...ins.insert, after: a, nums } };
      } else if (a !== ins.insert.after && a.at(-1).type !== 'subpara') {
        // «Після пункту 4 доповнити абзацом» (insertAfterNumbered): пункт 4 — у нових номерах; afterOld — це чинний пункт, а не доданий проєктом.
        ins = { ...ins, insert: { ...ins.insert, after: a, afterNamed: ins.insert.after.at(-1).num, afterOld: Boolean(renamed.get(keyOf(ins, ins.insert.after))) } };
      }
    }
    const translated = ins !== ins0;
    // «Після пункту 3 доповнити пунктом 3¹», а пункт 3 — уже новий номер (був 4) чи щойно доданий: номери сусідніх беремо з чинного тексту, тож місця не визначити.
    // Для нового абзацу номер перекладено вище; звільненого номера в чинному тексті немає або він уже в іншого елемента (insertAfterNumbered).
    if (ins.op === 'insert_element' && ins0.insert?.after?.length) {
      const { type, after } = ins0.insert;
      if (numberMoved(ins, after) || (type !== 'subpara' && after.at(-1).type !== 'subpara' && pathKey([translate(ins, after).at(-1)]) !== pathKey([after.at(-1)]))) ins = { ...ins, insert: { ...ins.insert, afterMoved: true } };
    }
    const renumber = instructions.find((x) => x.op === 'renumber' && x.status === 'parsed' && x.renumber?.after === ins.n) || null;
    // Перенумерація після зміни, щодо документа якої сервер не певен, — так само.
    const prevOf = ins.op === 'renumber' && ins.renumber?.after != null ? byN.get(ins.renumber.after) : null;
    const unsure = ins.docUnsure || nameDoubt(ins) || (prevOf?.unsureOk ? prevOf.unsure : null) || null;
    if (unsure && !shadow) shadow = forkDraft(draft);
    const work = unsure ? shadow : draft;
    // Абзац названо без частини, а попередня зміна під тим самим заголовком — у частині (#279).
    const low = excludedCheck && ins0.lower && ins0.status === 'parsed' && !ins0.untitled ? lowerPlace(doc, ins0, ins, (x) => translate(ins0, x), work, renumber) : null;
    if (low?.ins) {
      ins = low.ins;
      // Звіт і порівняльна таблиця називають це місце; для іншої редакції його шукаємо заново (saidAs).
      const { target, targets, insert, renumber: moved, targetRef, lower } = ins0;
      ins0.saidAs ||= { target, targets, insert, renumber: moved, targetRef, lower };
      Object.assign(ins0, low.said);
    }
    // «4 доповнити пунктом 5 …» після розриву сторінки (#223): «4» — номер сторінки чи маленька цифра (новий пункт 5⁴)? Стає на місце лише один
    // із двох — він і є; обидва (пункт 5 — замість виключеного) чи жоден — «перевірте номер».
    // Текст нового пункту 5⁴ починається з «5.» — цифра одна, на початку рядка (supRestored).
    const supTry = (ins.insert?.supNums || []).map((nums) => ({ ...ins, insert: { ...ins.insert, nums, supRestored: nums.filter((x, k) => x !== ins.insert.nums[k]) } }));
    const supFits = supTry.filter((x) => runs(applyInstruction(doc, x, { draft: forkDraft(work), renumber })));
    const free = ins0.op === 'replace_elements' ? ins0.targets.find((x) => vacated.get(keyOf(ins0, x)) != null) : null;
    const freed = free && byN.get(vacated.get(keyOf(ins0, free)))?.ins;
    let r = ins0.untitled ? result(ins, 'unrecognized', { ref: ins0.saidAs?.target?.length ? toRef(ins0.saidAs.target) : ins0.targetRef, problems: [ins0.untitled] })
      : freed ? result(ins, 'unrecognized', { ref: ins0.targets.map(toRef).join('; '), problems: [freed.op === 'insert_element' ? `${toRef(free)} у новій нумерації додає зміна № ${freed.n}, у чинному тексті його немає — перевірте вручну`
      : `${toRef(free)} після зміни № ${freed.n} і перенумерації вже має інший номер — перевірте вручну`] })
      : ins.op === 'renumber' && ins.status === 'parsed' ? checkRenumber(ins, byN, renumbersAfter) : applyInstruction(doc, ins, { draft: work, renumber });
    let supDoubt = null;
    let retry = null; // друга спроба («перевірте, чи це той абзац»), яка дала відповідь
    if (supTry.length) {
      const digit = ins.pageNumbers.at(-1);
      const name = nameOf(ins.insert.type, (supFits[0] || supTry[0]).insert.nums.find((x) => x.endsWith(`-${digit}`)));
      if (supFits.length === 1 && ERROR_STATUS.has(r.status)) {
        [ins] = supFits;
        ins0.insert = ins.insert; // звіт і порівняльна таблиця називають цей номер
        r = applyInstruction(doc, ins, { draft: work, renumber });
      } else if (supFits.length && !ERROR_STATUS.has(r.status)) supDoubt = `перевірте номер: «${digit}» на початку рядка сервер прочитав як номер сторінки, але на місце стає й новий ${name}`;
      else if (ERROR_STATUS.has(r.status)) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), `«${digit}» на початку рядка — номер сторінки чи маленька цифра (новий ${name}), з тексту не видно: перевірте номер за оригіналом документа`] });
    }
    if (ins.insert?.supAsk || (ins.insert?.pageAsk && ERROR_STATUS.has(r.status))) {
      const note = `«${ins.pageNumbers.at(-1)}» на початку рядка — номер сторінки чи маленька цифра (новий ${nameOf(ins.insert.type, ins.insert.nums[0])}), з тексту не видно: перевірте номер за оригіналом документа`;
      if (ERROR_STATUS.has(r.status)) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), note] });
      else supDoubt ||= note;
    }
    // Друга перенумерація в тому самому елементі: проєкт рахує номери вже з урахуванням першої, а checkRenumber — від чинного тексту.
    // Перекладаємо номери проєкту в чинну нумерацію (старі — через перейменування, нові — на той самий зсув) і звіряємо ще раз: збіглося —
    // нумерацію узгоджено; ні — лишається відповідь, як без перекладу.
    if (ins.op === 'renumber' && r.status === 'numbering' && renamed.size && ins.renumber.from.length === ins.renumber.to.length) {
      const from = ins.renumber.from.map((x) => translate(ins, x));
      const shift = ins.renumber.from.map((x, k) => {
        const p = plainInt(x[x.length - 1]?.num);
        const q = plainInt(from[k][from[k].length - 1]?.num);
        return p != null && q != null && from[k].length === x.length ? p - q : null;
      });
      if (from.some((x, k) => x !== ins.renumber.from[k]) && shift.every((x) => x != null)) {
        const to = ins.renumber.to.map((x, k) => {
          const last = x[x.length - 1];
          const n = plainInt(last?.num);
          return n == null ? x : [...x.slice(0, -1), { ...last, num: String(n - shift[k]) }];
        });
        const again = checkRenumber({ ...ins, renumber: { ...ins.renumber, from, to, current: true } }, byN, renumbersAfter);
        if (again.status === 'ok') r = again;
      }
    }
    // Навіть якщо саму вставку сервер не перевірив («не розпізнано»), проєкт прямо каже, які номери що означають далі.
    // Старі номери самі можуть бути вже перейменованими («у пункті 12» після «пункти 7–26 вважати 9–28»): зберігаємо
    // їх у чинній нумерації.
    // Спершу перекладаємо всі старі номери, потім записуємо: «пункти 7–26 вважати 9–28» — 9 не має стати 7, а 11 — теж 7.
    // Помилка в перенумерації після заміни чи виключення кількох абзаців (asWritten) — далі проєкт усе одно називає свої нові номери.
    // Де саме перенумеровано, не визначено (untitled), — номерів не записуємо: непевні всі такі (unreadRenumbers без base).
    if (ins.op === 'renumber' && !ins0.untitled && (['ok', 'unrecognized', 'check_element'].includes(r.status) || r.info?.asWritten)) {
      rename(ins, ins.renumber.to.map((to, k) => ins.renumber.from[k] && [to, translate(ins, ins.renumber.from[k])]).filter(Boolean), ins.renumber.from);
    }
    // Перенумерацію в проєкті записано неправильно, але вставку застосовано: далі номери в цьому елементі — такі, як
    // після вставки насправді (помилку показує сама перенумерація, наступні зміни її не повторюють).
    if (ins.op === 'renumber' && r.status === 'numbering' && r.remap && ins.renumber.from[0]?.length) {
      const base = ins.renumber.from[0].slice(0, -1);
      const step = (num) => [...base, { type: r.remap.type, num: String(num) }];
      rename(ins, r.remap.from.map((f, k) => [step(r.remap.to[k]), translate(ins, step(f))]), r.remap.from.map(step));
    }
    if (translated && r.ref && !freed && !ins0.untitled) r.ref = `${r.ref} (у тексті змін — ${ins0.targets?.length > 1 ? ins0.targets.map(toRef).join('; ') : toRef(ins0.target)}, з урахуванням перенумерації)`;
    // Помилка, яка зникає з надрядковим номером («у статті 115» → у статті 115¹ зміна виконується): у PDF загубився
    // надрядковий номер. Не стверджуємо помилку проєкту.
    if (ERROR_STATUS.has(r.status) && ins.target?.length) {
      const alt = supRetry(doc, ins, work, renumber);
      // Цифри поруч («2 10») складаються у два номери («частина 2² статті 166¹⁰»), а сама зміна виконується десь іще (166¹): названо за цифрами.
      const pair = alt && !alt.byDigits && r.status === 'no_element' ? supNote(doc, ins, { digitsOnly: true }) : null;
      if (alt) r = result(ins, 'unrecognized', { ref: r.ref, problems: [...(r.problems || []), pair || `${alt.text}${r.status === 'no_element' ? supOthers(doc, ins, alt.hits) : ''}`] });
      else {
        for (const f of [excludedRetry, trailingRetry]) {
          const found = f(doc, ins, work, renumber);
          if (!found) continue;
          [r, retry] = [found, f];
          break;
        }
      }
    }
    // Немає елемента, а з маленькою цифрою номера він є (одна чи кілька можливостей): не помилка проєкту, а «перевірте номер» — нижче, разом з
    // іншими причинами, чому «немає» не доведено.
    const lostNote = r.status === 'no_element' ? supNote(doc, ins) : null;
    const bareNote = ['ok', 'check_element'].includes(r.status) ? bareSupNote(doc, ins) || supDoubt || pageNumberNote(doc, ins) || tornNumNote(doc, ins, work, renumber) : null;
    // «Перевірте, чи це той елемент» лишається: там людина бачить обидва тексти. Нового пункту з непевним номером (#294) не ставимо ніде.
    if (bareNote) r = runs(r) ? result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), bareNote] }) : { ...r, problems: [...(r.problems || []), bareNote] };
    // «у графі «Обсяг фінансування»: у пункті 3 цифри «75 000» замінити …» — значення графи в тексті бази часто стоїть
    // окремо від рядка таблиці (або його немає зовсім): відсутність цифр у рядку ще не помилка проєкту.
    if (ins.column && r.status === 'no_words') {
      r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, oldText: r.oldText, problems: [...(r.problems || []), `зміна в графі таблиці (${ins.column}): значення граф у тексті бази Ради можуть стояти окремо від рядка — перевірте вручну за таблицею`] });
    }
    // Так само рядок таблиці («у графі «Строк виконання»: у підпункті 2 пункту 4 …»): рядки таблиці (плану заходів) сервер у
    // тексті бази розбирає не завжди, тож «немає такого елемента» тут не доведено.
    if (ins.column && r.status === 'no_element') {
      r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), `зміна в графі таблиці (${ins.column}): рядки таблиці в тексті бази Ради сервер розбирає не завжди — перевірте вручну за таблицею`] });
    }
    // «У пункті першому додатку до Порядку … слово … замінити …», а додаток — таблиця, у якій сервер не виділив жодного
    // пункту: рядки таблиці він не розбирає, тож це не «немає такого елемента».
    if (ins.attachment?.annex != null && r.status === 'no_element' && (r.problems || []).some((p) => / тут не виділено/u.test(p))) {
      r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), 'додаток, імовірно, таблиця: її рядки сервер не розбирає на пункти — перевірте вручну'] });
    }
    // «2) після частини другої доповнити новими частинами …» не застосовано, далі «4) після частини п'ятої доповнити …»:
    // частини п'ятої ще немає саме тому, що не застосовано попередню вставку, — це не помилка проєкту.
    if ((r.status === 'no_element' || r.status === 'numbering') && ins.target?.length) {
      const dep = unappliedInserts.find((p) => p.nums && p.doc === docOf(ins) && ins.target.some((s) => s.type === p.type && p.nums.includes(String(s.num))))
        || unappliedInserts.find((p) => p.target.length <= ins.target.length && pathKey(ins.target.slice(0, p.target.length)) === pathKey(p.target));
      if (dep) r = result(ins, 'unrecognized', { ref: r.ref, problems: [...(r.problems || []), `не перевірено: попередню вставку (зміна № ${dep.n}) не застосовано, а з нею номери в цьому елементі змінюються`] });
    }
    // «абзац десятий», якого в чинному тексті немає (або слова не там), після перенумерації, якої сервер не прочитав, — не доведене «немає» (#224).
    // Елемент є, а його словами це не підтверджено (виключення, нова редакція, вставка) — застереження біля самої зміни.
    if ((ERROR_STATUS.has(r.status) || (runs(r) && ins0.op !== 'renumber')) && unreadRenumbers.length) {
      const added = (ins0.insert?.nums || []).map((num) => [...(ins0.target || []), { type: ins0.insert.type, num }]);
      const named = [ins0.target, ins.target, ...(ins0.targets || []), ins0.insert?.after, ...added, ...(ins0.renumber?.from || [])];
      const above = unreadRenumbers.filter((x) => x.doc === docOf(ins0) && named.some((steps) => renumberTouches(x, steps)));
      const u = above.find((x) => x.lost) || above.find((x) => !x.placed) || above[0]; // хоч одна, після якої номери непевні, — непевний і цей
      const why = u && (u.lost ? `не визначено, де саме перенумерація вище (зміна № ${u.n})` : u.read ? `перенумерацію вище (зміна № ${u.n}) не звірено` : `не прочитано перенумерацію вище (зміна № ${u.n})`);
      if (u && runs(r)) r = wordsOnlyHere(doc, ins, u.type, work) ? r : { ...r, problems: [...(r.problems || []), translated && u.read && !u.lost ? `номер переведено за перенумерацією вище (зміна № ${u.n}), якої не звірено: перевірте, чи це той елемент`
        : `${why}: якщо проєкт називає вже новий номер, це інший елемент — звірте за текстом`] };
      // Номер переведено так, як каже сам проєкт («шостий … вважати дев'ятим»), зміну перед перенумерацією застосовано: слів там немає — це помилка.
      else if (u && !(translated && u.placed)) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), `не перевірено: ${why}, після неї номери в цьому елементі могли бути іншими — перевірте вручну`] });
    }
    // Елемент, який додає попередня зміна, щодо документа якої сервер не певен (її не внесено): «немає такого елемента» не доведено.
    if (ERROR_STATUS.has(r.status) && ins.target?.length) {
      const src = unsureAdded.find((p) => p.doc === docOf(ins) && p.path.length <= ins.target.length && pathKey(ins.target.slice(0, p.path.length)) === pathKey(p.path));
      if (src) r = result(ins, 'unrecognized', { ref: r.ref, problems: [...(r.problems || []), `не перевірено: попередню зміну № ${src.n} до цього елемента не внесено — сервер ${src.place ? 'просить перевірити, куди став новий елемент' : 'не певен, що це той документ'}`] });
    }
    if (lostNote) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), lostNote] });
    // «1 у підпункті «а» пункту 5 слово …» — слова може бути в «а¹»: supRetry таких номерів не шукає.
    const letterNote = ERROR_STATUS.has(r.status) ? pageLetterNote(doc, ins) : null;
    if (letterNote) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), letterNote] });
    // Інша зміна (не з того документа змін), результат якої залежить від тих змін (shadow — чернетка разом з ними): «можна застосувати»
    // лише без них (з ними — інша відповідь), помилка лише без них, «перевірте» без них і помилка з ними. Ні помилки, ні «можна
    // застосувати» тут не доведено — «не розпізнано». Однакова відповідь — правку для shadow беремо з shadow (shadowEdit).
    let shadowEdit;
    if (!unsure && shadow && !(ins.op === 'renumber' && ins.status === 'parsed') && (ERROR_STATUS.has(r.status) || r.status === 'ok' || r.status === 'check_element')) {
      const first = applyInstruction(doc, ins, { draft: shadow, renumber });
      const again = (retry && ERROR_STATUS.has(first.status) && retry(doc, ins, shadow, renumber)) || first;
      const err = ERROR_STATUS.has(r.status);
      const differs = r.status === 'ok' ? again.status !== 'ok' : err ? !ERROR_STATUS.has(again.status) : ERROR_STATUS.has(again.status);
      if (differs) {
        // Які саме зміни («перевірте, чи це той документ») того самого елемента: людина має їх знайти.
        const eid = r.eId || again.eId || null;
        const held = [...byN.values()].filter((v) => (v.unsureOk || v.placed) && sameEl(v.r.eId, eid));
        const deps = held.map((v) => v.ins.n);
        const which = deps.length ? `попередніх змін № ${deps.join(', ')}` : 'попередніх змін';
        // Жодної в цьому елементі — причина за тими, які в копії є.
        const inShadow = held.length ? held : [...byN.values()].filter((v) => v.unsureOk || v.placed);
        const whyHeld = inShadow.length && inShadow.every((v) => !v.unsureOk) ? 'бо просить перевірити, куди став новий елемент' : 'бо не певен, що вони до того документа';
        r = result(ins, 'unrecognized', {
          ref: r.ref,
          problems: [...(err ? r.problems || [] : []), err
            ? `не перевірено: зміна виконується лише разом з ${which.replace('попередніх', 'попередніми').replace('змін', 'змінами')}, яких сервер не вніс, ${whyHeld}`
            : `не перевірено: зміна виконується лише без ${which}, яких сервер не вніс, ${whyHeld}; разом з ними — «${again.label || STATUS_LABEL[again.status] || again.status}»`],
        });
        if (err && again.ok && held.length && held.every((v) => !v.unsureOk)) shadow.apply(again.edit);
        else if (eid) shadowSkipped.push({ n: ins.n, eId: eid });
      } else if (r.status === 'ok') shadowEdit = again.ok ? again.edit : null;
      // «Підпунктом 4» після підпункту 3, місце якого теж перевіряє людина: показуємо обидва.
      else if (r.placeDoubt && r.info?.nums && again.placeEdit) {
        const kept = r.problems.slice(1).filter((p) => !again.problems.includes(p)); // «номер переведено за перенумерацією вище …»
        r = { ...again, ref: r.ref ?? again.ref, problems: [...again.problems, ...kept] };
      } else if (r.placeDoubt && r.info?.nums && again.ok) r = { ...r, newText: again.newText, placeEdit: again.edit }; // «після статті 2¹», місце якої непевне
    }
    // Попередню зміну того самого елемента правило копії не внесло ніде (див. вище), а проєкт рахує з нею: ні «можна застосувати», ні
    // помилки тут не доведено.
    if (r.status === 'ok' || ERROR_STATUS.has(r.status)) {
      const skip = shadowSkipped.find((p) => p.n !== ins.n && sameEl(p.eId, r.eId));
      if (skip) r = result(ins, 'unrecognized', { ref: r.ref, problems: [...(ERROR_STATUS.has(r.status) ? r.problems || [] : []), `не перевірено: попередню зміну № ${skip.n} до цього елемента сервер не перевірив, а ця зміна може від неї залежати`] });
    }
    const { countDoubt: doubt } = r;
    if (doubt) r = result(ins, 'unrecognized', { ref: r.ref, problems: r.problems });
    if (excludedCheck && r.status === 'ok' && ins.op !== 'renumber') r = excludedAmbiguity(doc, ins, r, work, renumber) || r;
    if (excludedCheck && !doubt && ins.op !== 'renumber') r = wholeCount(doc, ins, r) || r;
    if (excludedCheck && r.status === 'ok' && ins.op !== 'renumber') r = cutAmbiguity(doc, ins, r) || r;
    if (excludedCheck && ins.op !== 'renumber') r = partsCount(doc, ins, r) || r;
    if (low?.note && low.ask && ['ok', 'check_element'].includes(r.status)) {
      r = result(ins, 'check_element', { ...r, status: 'check_element', ok: false, label: PLACE_LABEL, warning: true, edit: null, placeDoubt: true, problems: [low.note, ...(r.problems || [])] });
    } else if (low?.note && ERROR_STATUS.has(r.status)) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(r.problems || []), low.note] });
    else if (low?.note || (low?.none && (ERROR_STATUS.has(r.status) || r.status === 'unrecognized'))) r = { ...r, problems: [...(r.problems || []), low.note || low.none] };
    // «В абзаці першому пункту 5:» / «доповнити пункт реченням …», а в пункті один абзац (інакше це не «ok») — місце те саме.
    const oneHost = ins0.op === 'insert_sentence' && r.status === 'ok' && pathKey(ins0.twoHosts?.slice(-1) || []) === 'subpara:1';
    if (ins0.twoHosts && !oneHost && ins0.status === 'parsed') {
      const note = twoHostsNote(ins0);
      if (['ok', 'check_element'].includes(r.status)) r = result(ins, 'check_element', { ...r, status: 'check_element', ok: false, label: PLACE_LABEL, warning: true, edit: null, placeDoubt: true, problems: [note, ...(r.problems || [])] });
      // Самого пункту немає — немає і його підпункту; немає абзацу, після якого вставляють, — він може бути в підпункті.
      else r = result(ins, ERROR_STATUS.has(r.status) && (ins0.insert?.after || ins0.afterSentence) ? 'unrecognized' : r.status, { ...r, problems: [...(r.problems || []), note] });
    }
    if (ins0.titleNote) r = { ...r, problems: [...(r.problems || []), ins0.titleNote] };
    // Той самий текст дано кільком елементам: сам елемент є, а його нового тексту сервер не знає (#289). Помилка («немає такого елемента») лишається.
    if ((ins.sharedText || ins.cutText || ins.foreign) && ['ok', 'check_element'].includes(r.status)) {
      r = result(ins, 'unrecognized', { ref: r.ref, eId: r.eId, path: r.path, oldText: r.oldText, problems: [ins.sharedText ? sharedNote(ins) : ins.cutText ? cutNote(ins) : foreignNote(ins), ...(r.problems || [])] });
      // Доповнення: чинний текст елемента не змінюється, тож інші зміни до нього сервер перевіряє, як і раніше.
      if (!ins.insert) unappliedTexts.push({ n: ins.n, doc: docOf(ins), target: ins.target });
    } else if (ins.op !== 'renumber' && ins.target?.length && (ERROR_STATUS.has(r.status) || ['ok', 'check_element'].includes(r.status))) {
      const was = unappliedTexts.find((p) => p.doc === docOf(ins) && p.target.length <= ins.target.length && pathKey(ins.target.slice(0, p.target.length)) === pathKey(p.target));
      if (was) r = result(ins, 'unrecognized', { ref: r.ref, path: r.path, problems: [...(ERROR_STATUS.has(r.status) ? r.problems || [] : []), `не перевірено: новий текст цього елемента (зміна № ${was.n}) сервер не вніс, а ця зміна може стосуватися вже його — перевірте вручну`] });
    }
    // Не певен щодо документа: зміна, яка виконується, — «перевірте, чи це той документ» (причина першою); помилка лишається помилкою,
    // з тією самою приміткою в кінці.
    const unsureOk = Boolean(unsure) && r.status === 'ok';
    const edit = r.ok ? r.edit : null;
    // Новий пункт чи підпункт, місце якого перевіряє людина (#294).
    const placed = r.placeDoubt && r.info?.nums ? r.placeEdit : null;
    // docNote — сама примітка, щоб її могли знайти серед problems (check_project показує її окремо).
    if (unsure && (r.status === 'ok' || r.status === 'check_element')) {
      const docNote = docUnsureNote(unsure);
      // shadowApplied — зміну внесено в копію чернетки: наступні зміни того самого документа рахують з нею (check_project — «їх уже змінює
      // попередня зміна»).
      // docUnsure — сам сумнів ({head, doc, truncated, inAct}): і з розбору (ins.docUnsure, #168), і зі звірки з текстом акта (#172).
      r = result(ins, 'check_element', { ...r, status: 'check_element', ok: false, label: DOC_UNSURE_LABEL, warning: true, edit: null, docNote, docUnsure: unsure, ...(unsureOk ? { shadowApplied: true } : {}), problems: [docNote, ...(r.problems || [])] });
    } else if (unsure && ERROR_STATUS.has(r.status)) {
      const docNote = docUnsureNote(unsure);
      r = { ...r, docNote, docUnsure: unsure, problems: [...(r.problems || []), docNote] };
    }
    // Лише вставки, яких сервер не зміг перевірити (зокрема за іншою лічбою абзаців — до чернетки вони не йдуть):
    // вставка з помилкою (номер уже є, пропуск) — вада самого проєкту.
    if (ins.op === 'insert_element' && (r.status === 'unrecognized' || r.status === 'unsupported' || r.excludedCount || r.wholeCount || r.partsCount || (r.placeDoubt && !placed)) && ins.target?.length) {
      // Куди вставка, не визначено (untitled) — «немає пункту 4» нижче може бути саме про доданий нею пункт 4.
      unappliedInserts.push({ n: ins.n, target: ins.target, ...(ins0.untitled && { doc: docOf(ins), type: ins.insert?.type, nums: (ins.insert?.nums || []).map(String) }) });
    }
    else if (ins.maybeIn) unappliedInserts.push({ n: ins.n, target: ins.maybeIn });
    // Номер «17¹» сервер склав сам (#291): людина має звірити його з оригіналом. Біля помилки — теж: у проєкті такого номера немає; біля
    // «не розпізнано» — коли номер там названо. numNote — сама примітка (check_project показує її окремо).
    const restored = ins.insert?.supRestored || [];
    if (restored.length && (['ok', 'check_element'].includes(r.status) || ERROR_STATUS.has(r.status) || restored.some((num) => (r.problems || []).some((p) => p.includes(displayNum(num)))))) {
      const numNote = restoredNote(ins.insert);
      r = { ...r, numNote, problems: [...(r.problems || []), numNote] };
    }
    // Чужі рядки (номер сторінки, відмітка про підпис), яких у готовому новому тексті вже немає (#296): людина має знати, що пропущено. skipNote — сама примітка.
    if (ins.skipped && ['ok', 'check_element'].includes(r.status)) {
      const skipNote = `у новому тексті пропущено ${ins.skipped.slice(0, 4).join(', ')}${ins.skipped.length > 4 ? ` і ще ${ins.skipped.length - 4}` : ''}`;
      r = { ...r, skipNote, problems: [...(r.problems || []), skipNote] };
    }
    // Для звірки з таблицею людини: які номери в новому тексті могли бути рвані (compareBlock).
    if ((r.status === 'ok' || placed) && (restored.length || ins.insert?.supNear)) r = { ...r, tornNums: ins.insert.nums.map((num) => ({ num, restored: restored.includes(num) })) };
    r.edition = edition;
    // До чернетки — лише застосовні зміни; «перевірте, чи це той елемент» туди не потрапляє (людина ще не вирішила). Зміна, яка
    // виконується, але сервер не певен щодо документа, — лише в shadow.
    // Новий пункт, місце якого перевіряє людина, — теж лише в shadow, але номер його зайнятий і в чернетці.
    if (placed) shadow ||= forkDraft(draft);
    for (const dr of r.ok || (placed && !unsure) ? [draft, shadow].filter(Boolean) : unsureOk || placed ? [shadow] : []) {
      const e = placed ? (dr === shadow ? placed : null) : dr === shadow && shadowEdit !== undefined ? shadowEdit : edit;
      if (e) dr.apply(e);
      if (ins.op === 'insert_element' && r.info?.nums && r.info.parent) {
        dr.added ||= new Map();
        // «Статтю 7 доповнити пунктом 5», а став він у частину другу: далі проєкт може назвати й її.
        for (const h of new Set([r.info.parent, r.info.home || r.info.parent])) {
          const key = `${h.eId}|${r.info.type}`;
          dr.added.set(key, [...(dr.added.get(key) || []), ...r.info.nums]);
        }
      }
    }
    if ((unsureOk || placed) && ins.op === 'insert_element') {
      for (const num of ins.insert?.nums || []) unsureAdded.push({ n: ins.n, doc: docOf(ins), path: [...(ins.target || []), { type: ins.insert.type, num }], ...(placed && !unsure && { place: true }) });
    }
    if (ins0.renumberUnread) for (const u of [ins0.renumberUnread, ...(ins0.renumberUnread.more || [])]) unreadRenumbers.push({ ...u, n: ins0.n, doc: docOf(ins0) });
    // Прочитано, але звірити нема з чим (зміну перед нею не прочитано чи не застосовано) — нові номери так само непевні.
    else if (ins0.op === 'renumber' && ins0.status === 'parsed' && r.status === 'unrecognized') {
      const steps = [...ins0.renumber.from, ...ins0.renumber.to];
      const { loose } = ins0.renumber;
      unreadRenumbers.push({ type: steps[0].at(-1).type, base: ins0.untitled ? null : steps[0].slice(0, -1), ...(loose && !ins0.untitled ? { short: withoutSteps(steps[0], loose).slice(0, -1) } : {}), min: leastNum(steps), n: ins0.n, doc: docOf(ins0), read: true, lost: Boolean(ins0.untitled), placed: Boolean(r.info?.addedUnsure) });
    }
    byN.set(ins.n, { ins, r, unsureOk, unsure, placed: Boolean(placed) });
    out.push(r);
  }
  // «В абзацах першому і другому слова «А» та «Б» замінити …»: чи кожне з них має бути в кожному абзаці, не сказано. Слова є в іншому — не помилка.
  for (const { ins, r } of byN.values()) {
    if (r.status !== 'no_words' || !ins.spread) continue;
    const look = ins.words.old ?? ins.words.after;
    const other = [...byN.values()].find((v) => v.ins.spread === ins.spread && v.r.status !== 'no_words' && (v.ins.words.old ?? v.ins.words.after) === look);
    if (other) Object.assign(r, result(ins, 'unrecognized', { problems: [`тут немає слів «${look}» — вони є в іншому: ${other.r.ref}; у зміні названо кілька елементів і кілька слів, тож це може бути не помилка — перевірте вручну`] }));
  }
  // Текст акта після змін (для порівняльної таблиці).
  out.draft = draft;
  // Зміни, після яких у проєкті є перенумерація (і не прочитана — теж), та виключення, які вона враховує («абзаци другий і третій виключити»,
  // «1) … 2) …»): про нові номери «сказано».
  const renumbered = new Set(instructions.flatMap((x) => {
    const after = x.op === 'renumber' ? x.renumber?.after : x.renumberUnread?.after;
    const { ins, r } = byN.get(x.n) || {};
    const named = x.renumberUnread ? [x.renumberUnread, ...(x.renumberUnread.more || [])] : r?.info?.elsewhere ? [{ type: ins.renumber.from[0].at(-1).type, base: ins.renumber.from[0].slice(0, -1) }] : [];
    const there = [...byN.values()].filter((p) => p.ins.n < x.n && docOf(p.ins) === docOf(x) && named.some((u) => {
      const place = u.base && placeOf(p.ins);
      return place && place.type === u.type && pathKey(place.base) === pathKey(u.base);
    })).map((p) => p.ins.n);
    return after == null || r?.info?.elsewhere ? there : [...there, after, ...(byN.get(x.n)?.r.info?.renumbers || []), ...batchOf(byN.get(after), byN).map((p) => p.ins.n)];
  }));
  for (const { ins, r, unsureOk } of byN.values()) {
    if ((!r.ok && !unsureOk && !((r.wholeCount || r.partsCount) && ins.op === 'insert_element')) || !r.info) continue;
    if (renumbered.has(ins.n)) continue;
    if (ins.op === 'insert_element' && r.info.type === 'subpara' && r.info.pos < r.info.total) {
      const shift = r.info.countUnsure ? 'змінять номери' : `стають ${span(r.info.pos + 1 + r.info.count, r.info.total + r.info.count)}`;
      r.problems.push(`${r.wholeCount ? 'за цією лічбою ' : ''}після вставки абзаци ${span(r.info.pos + 1, r.info.total)} ${shift}, але в тексті змін про це не сказано`);
    }
    if (ins.op === 'replace_elements' && r.info.replaced) {
      const { from, to } = r.info.replaced;
      const d = r.info.count - (to - from + 1);
      if (r.info.type === 'subpara') {
        if (d && to < r.info.total) r.problems.push(`після заміни абзаци ${span(to + 1, r.info.total)} змінять номери, але в тексті змін про це не сказано`);
        continue;
      }
      const last = Math.max(...childrenNamed(r.info.parent, r.info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
      const pl = { point: 'пунктів', subpoint: 'підпунктів', item: 'підпунктів', para: 'частин', article: 'статей', section: 'розділів', chapter: 'глав' }[r.info.type] || 'елементів';
      if (d && to < last) r.problems.push(`після заміни номери наступних ${pl} (${span(to + 1, last)}) мали б змінитися, але в тексті змін про це не сказано`);
    }
    if (ins.op === 'delete_element' && plainInt(r.info.num)) {
      const last = Math.max(...childrenNamed(r.info.parent, r.info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
      if (Number(r.info.num) < last) r.problems.push(`після виключення ${GEN[r.info.type]} ${r.info.num} нумерацію наступних (${span(Number(r.info.num) + 1, last)}) не змінено`);
    }
  }
  return out;
}

/** «не названо частину, до якої», «не названо пункт, до якого» — далі «належить …». */
function missingHost(type) {
  const what = { para: 'частину', article: 'статтю' }[type];
  return `не названо ${what || NOM[type]}, до ${what ? 'якої' : 'якого'}`;
}

/** Чи ведуть два шляхи до різних елементів: рівні одного виду («підпункт «б» підпункту 2») порівнюємо попарно від найнижчого; чого в одному немає — не різниця. */
function otherPlace(a, b) {
  const nums = (steps, type) => steps.filter((s) => s.type === type).map((s) => pathKey([s])).reverse();
  return [...new Set(a.map((s) => s.type))].some((type) => {
    const q = nums(b, type);
    return nums(a, type).some((x, k) => q[k] != null && x !== q[k]);
  });
}

/** «Частину третю» і «статті 7» — частина третя статті 7; рівень, названий двічі, — за повнішим записом (суперечність ловить otherPlace). */
function joinPlace(a, b) {
  const types = [...new Set([...a, ...b].map((s) => s.type))].sort((x, y) => (RANK[x] ?? 0) - (RANK[y] ?? 0));
  return types.flatMap((type) => {
    const [p, q] = [a, b].map((steps) => steps.filter((s) => s.type === type));
    return q.length > p.length ? q : p;
  });
}

/** Де зміна додає, виключає чи замінює елементи: {type, base} — у номерах проєкту або (current) чинних. */
function placeOf(ins, current = false) {
  const own = (!current && ins.projectTarget) || ins.target;
  if (!own) return null;
  return ins.op === 'insert_element' ? { type: ins.insert?.type, base: own } : { type: own.at(-1)?.type, base: own.slice(0, -1) };
}

/** Виключення однією фразою в тому самому елементі («абзаци другий і третій пункту 5 виключити») — усі; інакше сама зміна. */
function batchOf(x, byN) {
  if (!x?.ins.batch) return x ? [x] : [];
  const place = ({ ins }) => `${pathKey(ins.target.slice(0, -1))}/${ins.target.at(-1).type}`;
  return [...byN.values()].filter((p) => p.ins.batch === x.ins.batch && place(p) === place(x));
}

/**
 * Виключення, з яких складається зсув номерів перед перенумерацією: {all, before}: all — та сама фраза, що й prev; before — ще й попередні виключення
 * в тому самому елементі, про нумерацію після яких окремо не сказано («1) абзац другий виключити; 2) абзац третій виключити. … вважати …»), або null.
 */
function deletedBefore(prev, byN, renumbers) {
  const all = batchOf(prev, byN);
  const { parent, type } = prev.r.info;
  const same = [...byN.values()].filter((x) => x.r.info?.parent === parent && x.r.info.type === type && (x.r.ok || x.unsureOk || x.r.wholeCount || x.r.partsCount));
  const done = Math.max(0, ...renumbers.filter((n) => n !== prev.ins.n && byN.get(n)?.r.info?.parent === parent));
  const before = same.filter((x) => x.ins.n > done);
  return { all, before: before.length > all.length && before.every((x) => x.ins.op === 'delete_element' && plainInt(x.r.info.num)) ? before : null };
}

/**
 * Додано чи виключено підпункти, а перенумеровано абзаци: чи збігаються названі номери з лічбою разом із рядками підпунктів — від якогось
 * рядка після місця зміни й до останнього. → {count} (рядків у тексті акта) або null: так не порахувати, це помилка проєкту.
 */
function rowsShifted(info, change, edit, deleted, from) {
  const host = info.parent;
  if (!['para', 'point', 'subpoint', 'item', 'article'].includes(host?.type)) return null;
  const list = wholeLines(host) || (host.children.length ? null : host.own);
  if (!list) return null;
  const nums = from.map((x) => Number(x.num));
  if (nums.some((x, k) => k && x !== nums[k - 1] + 1)) return null;
  // Рядки, номери яких не змінюються: до місця вставки або до останнього рядка елемента — того, після якого додано, чи першого з виключених або замінених.
  const sibs = childrenNamed(host, info.type);
  const olds = deleted ? deleted.map((x) => normalizeNum(x.r.info.num)) : info.replaced ? [String(info.replaced.from)] : null;
  const kept = change.op === 'insert_element' ? sibs.at(-1) : olds && sibs.find((c) => olds.includes(normalizeNum(c.num)));
  const lastRow = (x) => { const c = x.children.filter((y) => y.type !== 'note').at(-1); return c ? lastRow(c) : nodeLines(x)[0]; };
  const before = change.op === 'insert_element' && edit?.kind === 'before';
  if (!kept && !before) return null;
  const at = list.filter((x) => (before ? x.n < edit.line : x.n <= lastRow(kept))).length;
  // Виключені рядки, від яких лишилася примітка, проєкт міг рахувати теж.
  const gone = excludedRows(host).length || (host.items || []).some((it) => it.kind === 'note' && EXCLUDED_SUBPARA.test(noteText(it.note)));
  const last = nums.at(-1);
  return nums[0] > at && (last === list.length || (last > list.length && gone)) ? { count: list.length } : null;
}

/** Числа «3)», про які з тексту не видно, пункт це елемента parent чи підпункт одного з його пунктів. Непевні літери номерів пунктів не змінюють. */
const unsureNums = (parent) => unsureLetters(parent).filter((x) => /^\d+$/.test(x.num) && x.parent.type === 'point');

/** «… вважати відповідно …» — чи збігається з тим, що дає попередня вставка чи виключення. renumbers — номери змін, після яких є перенумерація. */
function checkRenumber(ins, byN, renumbers = []) {
  const r = compareRenumber(ins, byN, renumbers);
  // Перед перенумерацією є зміна, якої сервер не розібрав (missedNotes): зсув міг бути від неї. Різна кількість номерів — помилка й так.
  if (r.status !== 'numbering' || !ins.renumber.missed || ins.renumber.from.length !== ins.renumber.to.length) return r;
  return { ...r, status: 'unrecognized', label: STATUS_LABEL.unrecognized, problems: [...r.problems, `але перед перенумерацією є рядок ${ins.renumber.missed}, якого сервер не розібрав, — перевірте нумерацію вручну`] };
}

function compareRenumber(ins, byN, renumbers) {
  const from = ins.renumber.from.map((x) => x[x.length - 1]);
  const to = ins.renumber.to.map((x) => x[x.length - 1]);
  // «підпункти 4–13 вважати підпунктами 5–15»: помилка видна й без тексту акта.
  const countBad = from.length !== to.length ? [`у тексті змін ${from.length} елементів отримують ${to.length} нових номерів — кількість не збігається`] : [];
  const prev = ins.renumber.after != null ? byN.get(ins.renumber.after) : null;
  if (!prev) return result(ins, countBad.length ? 'numbering' : 'unrecognized', { problems: [...countBad, "немає попередньої зміни (вставки чи виключення), з якою пов'язана перенумерація"] });
  // Попередню зміну не внесено лише тому, що сервер не певен щодо документа (unsureOk, #168): звіряємо з нею так само.
  // Так само — коли непевна лише лічба абзаців (wholeCount) чи частин (partsCount).
  // Новий пункт із номером (#294) стоїть за своїм номером, тож помилку видно й тоді; «узгоджено» — ні.
  const placeDoubt = () => result(ins, countBad.length ? 'numbering' : 'unrecognized', { problems: [...countBad, `не перевірено: місце ${prev.r.info?.nums ? 'нового елемента' : 'нового абзацу'} (зміна № ${prev.ins.n}) сервер просить перевірити, а від нього залежать і нові номери`] });
  if (prev.r.placeDoubt && !prev.placed) return placeDoubt();
  if ((!prev.r.ok && !prev.unsureOk && !prev.placed && !prev.r.wholeCount && !prev.r.partsCount) || !prev.r.info) return result(ins, countBad.length ? 'numbering' : 'unrecognized', { problems: [...countBad, `не перевірено: зміна № ${prev.ins.n} не застосовна`] });
  // «1) абзац другий пункту 6 виключити. У зв'язку з цим абзаци … пункту 5 вважати …»: про інший елемент, ніж зміна перед нею.
  // Докладніше записаний шлях («пункти … розділу II» після «пункт 5 виключити») — не інший елемент; renumber.current — номери вже чинні.
  const place = placeOf(prev.ins, ins.renumber.current)?.base;
  if (place && otherPlace(place, ins.renumber.from[0].slice(0, -1))) {
    return result(ins, countBad.length ? 'numbering' : 'unrecognized', { problems: [...countBad, `перенумеровано елементи не там, де зміна № ${prev.ins.n} перед нею, — перевірте вручну`], info: { elsewhere: true } });
  }
  const info = prev.r.info;
  const unsureAfter = info.type === 'point' ? unsureNums(info.parent)[0] : null;
  const sameList = (a, b) => a.length === b.length && a.every((x, k) => String(x) === String(b[k]));
  // Чинні абзаци пораховано однозначно й так само, як у проєкті: непевно лише, скільки їх додано, — номери, які називає проєкт, певні. Проєкт
  // називає всі чинні абзаци й ще такі, яких у тексті немає, — це вже його помилка, а не інша лічба.
  const addedUnsure = (olds) => (info.type === 'subpara' && prev.r.ok && olds.length && sameList(from.slice(0, olds.length).map((x) => x.num), olds) && !wholeLines(info.parent) && !excludedRows(info.parent).length
    && !excludedSubparas(info.parent).length && !trailingLines(info.parent)?.length && !info.parent.items?.some((it) => it.sample) ? { info: { addedUnsure: true } } : {});
  const expFrom = [];
  const expTo = [];
  let deleted = null;
  let deletedAll = null;
  if (prev.ins.op === 'insert_element' && info.type === 'subpara') {
    for (let k = info.pos + 1; k <= info.total; k++) {
      expFrom.push(k);
      expTo.push(k + info.count);
    }
  } else if (prev.ins.op === 'insert_element' && info.nums?.length) {
    // Нумерований елемент: якщо новий став перед чинним (info.mid), чинні від його номера до останнього зсуваються.
    if (info.mid) {
      const last = Math.max(...childrenNamed(info.parent, info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
      for (let k = plainInt(info.nums[0]); k <= last; k++) {
        expFrom.push(k);
        expTo.push(k + info.count);
      }
    }
  } else if (prev.ins.op === 'replace_elements' && info.replaced) {
    // «пункти 1–3 замінити пунктами 1 та 2» → пункт 4 стає пунктом 3; «абзаци другий і третій замінити одним абзацом» → абзац 4 стає абзацом 3.
    const last = info.type === 'subpara' ? info.total : Math.max(...childrenNamed(info.parent, info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
    const d = info.count - (info.replaced.to - info.replaced.from + 1);
    if (!d && info.type === 'subpara' && info.countUnsure && !countBad.length) {
      const olds = Array.from({ length: Math.max(0, last - info.replaced.to) }, (_, k) => info.replaced.to + 1 + k);
      return result(ins, 'unrecognized', { path: prev.r.path, problems: [`скільки нових абзаців у зміні № ${prev.ins.n}, у проєкті не сказано (рядків у тексті — ${info.count}), тож нових номерів не звірено — перевірте вручну`], ...addedUnsure(olds) });
    }
    if (!d && info.type === 'subpara') return result(ins, countBad.length ? 'numbering' : 'unrecognized', { problems: [...countBad, `після зміни № ${prev.ins.n} номери абзаців не змінюються — перевірте, якої зміни стосується перенумерація`] });
    if (d) {
      for (let k = info.replaced.to + 1; k <= last; k++) {
        expFrom.push(k);
        expTo.push(k + d);
      }
    }
  } else if (prev.ins.op === 'delete_element' && plainInt(info.num)) {
    const last = info.type === 'subpara' && info.subparas >= Number(info.num)
      ? info.subparas
      : Math.max(...childrenNamed(info.parent, info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
    const { all, before } = deletedBefore(prev, byN, renumbers);
    const bad = all.find((x) => (!x.r.ok && !x.unsureOk && !x.r.wholeCount && !x.r.partsCount) || x.r.info?.parent !== info.parent || x.r.info.type !== info.type || !plainInt(x.r.info.num));
    if (bad) return result(ins, countBad.length ? 'numbering' : 'unrecognized', { problems: [...countBad, bad.r.ok ? 'перенумерацію після такої зміни сервер не перевіряє' : `не перевірено: зміна № ${bad.ins.n} не застосовна`] });
    // k — лишається; новий номер менший на стільки, скільки виключено перед ним.
    const shifted = (list) => {
      const gone = list.map((x) => Number(x.r.info.num));
      const left = [];
      for (let k = Math.min(...gone) + 1; k <= last; k++) if (!gone.includes(k)) left.push([k, k - gone.filter((g) => g < k).length]);
      return left;
    };
    deleted = all;
    for (const [k, to1] of shifted(all)) {
      expFrom.push(k);
      expTo.push(to1);
    }
    if (before) deletedAll = { list: before, pairs: shifted(before) };
  } else {
    return result(ins, 'unrecognized', { problems: ['перенумерацію після такої зміни сервер не перевіряє'] });
  }
  const same = sameList;
  const typeOk = from.every((x) => x.type === info.type) && to.every((x) => x.type === info.type);
  // «1) абзац другий виключити; 2) абзац третій виключити. … абзаци 4–9 вважати абзацами 2–7» — рахуємо з обома виключеннями.
  let renumbersAlso = deleted?.map((x) => x.ins.n) || [];
  if (deletedAll && typeOk && same(from.map((x) => x.num), deletedAll.pairs.map((x) => x[0])) && same(to.map((x) => x.num), deletedAll.pairs.map((x) => x[1]))) {
    expFrom.splice(0, expFrom.length, ...deletedAll.pairs.map((x) => x[0]));
    expTo.splice(0, expTo.length, ...deletedAll.pairs.map((x) => x[1]));
    renumbersAlso = deletedAll.list.map((x) => x.ins.n);
  }
  if (typeOk && same(from.map((x) => x.num), expFrom) && same(to.map((x) => x.num), expTo)) {
    // У чернетці (текст після змін) зсунуті пункти й підпункти отримують нові номери: «4) …» → «5) …».
    const renum = info.type === 'subpara' ? [] : childrenNamed(info.parent, info.type).flatMap((c) => {
      const k = expFrom.indexOf(plainInt(c.num));
      const line = k >= 0 ? nodeLines(c)[0] : null;
      return line == null ? [] : [{ line, from: c.rawNum ?? c.num, to: String(expTo[k]) }];
    });
    const counted = renumbersAlso.map((n) => byN.get(n)).find((x) => x?.r.partsCount || x?.r.wholeCount) || prev;
    if (counted.r.partsCount) {
      return result(ins, 'check_element', { path: prev.r.path, label: 'перевірте лічбу частин', warning: true, problems: [`перенумерація узгоджена, якщо частини рахувати так само, як у зміні № ${counted.ins.n}; перевірте лічбу частин там`] });
    }
    if (counted.r.wholeCount) {
      return result(ins, 'check_element', { path: prev.r.path, label: 'перевірте лічбу абзаців', warning: true, problems: [`перенумерація узгоджена, якщо абзаци рахувати так само, як у зміні № ${counted.ins.n}; перевірте лічбу абзаців там`] });
    }
    // Непевні «3)», «4)» можуть бути пунктами, які забуто перенумерувати.
    if (prev.placed) return placeDoubt();
    if (unsureAfter) return result(ins, 'unrecognized', { path: prev.r.path, problems: [`перенумерацію не звірено: ${unsureText(unsureAfter)}`] });
    return result(ins, 'ok', { path: prev.r.path, edit: renum.length ? { kind: 'renum', lines: renum } : null, info: { renumbers: renumbersAlso } });
  }
  const exp = expFrom.length ? `${nomMany(info.type)} ${spans(expFrom)} → ${spans(expTo)}` : 'перенумерація не потрібна';
  // «підпункти 1 і 2 виключити … пункти 3–7 вважати пунктами 1–5»: числа ті самі, а вид елемента — ні; без назви помилки не видно.
  const kinds = [...new Set(from.map((x) => x.type))];
  const named = !typeOk && kinds.length === 1 && kinds[0] !== info.type && NOM[kinds[0]] ? `${nomMany(kinds[0])} ` : '';
  const problems = [`за текстом акта мало б бути: ${exp}; у тексті змін — ${named}${spans(from.map((x) => x.num))} → ${spans(to.map((x) => x.num))}`];
  // На скільки проєкт зсуває номери; null — не всі на стільки ж.
  const by = Number(to[0]?.num) - Number(from[0]?.num);
  const step = from.length === to.length && by && from.every((x, k) => Number(to[k].num) - Number(x.num) === by) ? by : null;
  // «доповнити пункт підпунктами 9–11 … абзаци десятий – тринадцятий вважати …»: абзаци пораховано разом із рядками підпунктів.
  const rows = step && info.type !== 'subpara' && [...from, ...to].every((x) => x.type === 'subpara') ? rowsShifted(info, prev.ins, prev.r.edit || prev.r.placeEdit, deleted, from) : null;
  if (rows && (prev.ins.op === 'insert_element' ? step >= info.count : prev.ins.op === 'delete_element' ? step <= -(deleted?.length || 1) : true)) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`у зміні № ${prev.ins.n} — ${nomMany(info.type)}, а перенумеровано абзаци ${spans(from.map((x) => x.num))} → ${spans(to.map((x) => x.num))}: якщо рахувати абзаци разом із рядками пунктів («1) …», «а) …»), таких рядків у тексті акта ${rows.count}, і помилки може й не бути — перевірте лічбу абзаців`] });
  }
  // «новими абзацами такого змісту: «Висновок оформлюють: у паперовій формі …»: абзац після двокрапки PDF міг пришити до попереднього рядка.
  if (step && typeOk && prev.ins.op === 'insert_element' && info.type === 'subpara' && !prev.ins.insert?.nums?.length && prev.ins.insert?.count > 1 && same(from.map((x) => x.num), expFrom)) {
    const glued = [prev.ins.content || []].flat().join('\n').split(/:[ \t]+(?=\S)/u).length - 1;
    if (step > info.count && step - info.count <= glued) {
      return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але скільки нових абзаців у зміні № ${prev.ins.n}, у проєкті не сказано (рядків у тексті — ${info.count}): якщо текст після двокрапки в проєкті починається з нового абзацу, помилки може й не бути — перевірте`], ...addedUnsure(expFrom) });
    }
  }
  // Абзаци, виключені без перенумерації (лишилися примітки): якщо рахувати їх, як у примітках порталу, перенумерація узгоджена.
  if (prev.ins.op === 'insert_element' && info.type === 'subpara' && typeOk && !countBad.length) {
    const ex = excludedSubparas(info.parent);
    const exFrom = [];
    const exTo = [];
    for (let k = info.pos + 1; k <= info.total + ex.length; k++) {
      exFrom.push(k);
      exTo.push(k + info.count);
    }
    // Рядки після останнього підпункту в тексті акта належать пункту, а проєкт вважає їх абзацами підпункту.
    const tail = trailingLines(info.parent);
    if (tail && !ex.length) {
      const tFrom = [];
      const tTo = [];
      for (let k = info.pos + 1; k <= info.total + tail.length; k++) {
        tFrom.push(k);
        tTo.push(k + info.count);
      }
      if (same(from.map((x) => x.num), tFrom) && same(to.map((x) => x.num), tTo)) {
        return result(ins, 'check_element', {
          path: prev.r.path, label: 'перевірте лічбу абзаців', warning: true,
          problems: [...problems, `але рядки після «${prev.r.path}» (${tail.length}) у тексті акта належать «${nodePath(info.parent.parent)}»; якщо вважати їх абзацами цього елемента, як у проєкті, перенумерація узгоджена — перевірте, як рахувати абзаци`],
        });
      }
    }
    if (ex.length && same(from.map((x) => x.num), exFrom) && same(to.map((x) => x.num), exTo)) {
      return result(ins, 'check_element', {
        path: prev.r.path, label: 'перевірте лічбу абзаців', warning: true,
        problems: [...problems, `але в «${prev.r.path}» є виключені абзаци (${ex.join(', ')}), від яких лишилися примітки; якщо рахувати їх, як у примітках порталу, перенумерація узгоджена — перевірте, як рахувати абзаци`],
      });
    }
  }
  // «Абзаци шостий і сьомий вважати …»: перенумерацію записано за лічбою разом із рядками пунктів (#197).
  const whole = info.type === 'subpara' && typeOk && !countBad.length ? wholeLines(info.parent) : null;
  if (whole && (prev.ins.op === 'insert_element' || deleted?.length === 1)) {
    const at = prev.ins.op === 'insert_element' ? info.pos : Number(info.num);
    const shift = prev.ins.op === 'insert_element' ? info.count : -1;
    const wFrom = whole.map((_, k) => k + 1).filter((k) => k > at);
    if (wFrom.length && same(from.map((x) => x.num), wFrom) && same(to.map((x) => x.num), wFrom.map((k) => k + shift))) {
      return result(ins, 'check_element', {
        path: prev.r.path, label: 'перевірте лічбу абзаців', warning: true,
        problems: [...problems, `але якщо рахувати абзаци в «${nodePath(info.parent)}» разом із рядками пунктів («1) …», «а) …») — їх ${whole.length}, перенумерація узгоджена; перевірте, як рахувати абзаци`],
      });
    }
  }
  // Чи той елемент названо в попередній зміні, не певні («пункт 7» — чи 7¹, де абзаців якраз стільки): незбіг — ще не помилка проєкту.
  // Але зсув не на стільки, скільки абзаців вставлено чи виключено («абзаци 5 і 6 вважати абзацами 5 і 6»), — помилка за будь-якою лічбою.
  const swapped = prev.ins.op === 'replace_elements' && info.type === 'subpara' ? info.count - (info.replaced.to - info.replaced.from + 1) : null;
  const moved = prev.ins.op === 'insert_element' ? info.count : swapped ?? (deleted?.length === 1 ? -1 : null);
  const shiftOk = moved == null ? !same(from.map((x) => x.num), to.map((x) => x.num)) : from.every((x, k) => Number(to[k]?.num) - Number(x.num) === moved);
  if (prev.r.wholeCount === 'element' && !countBad.length && shiftOk) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але місце зміни № ${prev.ins.n} непевне: можливо, проєкт має на увазі інший елемент (наприклад, загубився надрядковий номер) або рахує абзаци інакше — перевірте вручну`] });
  }
  // Частини без номерів, серед яких є виключені (#208): проєкт міг рахувати лише чинні.
  if ((prev.r.partsCount || (info.type === 'para' && partsShifted(info.parent, Infinity))) && !countBad.length && shiftOk) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але частини цієї статті в тексті не пронумеровано, а серед них є виключені — перевірте, як рахувати частини`] });
  }
  // Пункти, виключені без перенумерації (лишилися примітки): примітки порталу рахують і їх, а скільки їх було рядків — не видно.
  if (info.type === 'subpara' && typeOk && !countBad.length && excludedRows(info.parent).length && shiftOk) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але в «${nodePath(info.parent)}» є виключені пункти, від яких лишилися примітки: примітки порталу рахують і їх — перевірте вручну`] });
  }
  // «замінити абзацами такого змісту: …» — скільки їх, сервер вивів із рядків тексту.
  if (info.countUnsure && typeOk && !countBad.length) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але скільки нових абзаців у зміні № ${prev.ins.n}, у проєкті не сказано (рядків у тексті — ${info.count}) — перевірте вручну`], ...addedUnsure(expFrom) });
  }
  // Абзаци, від яких лишилися примітки, чи рядки після підпунктів проєкт міг рахувати інакше (для вставки — вище, точніше).
  const several = info.type === 'subpara' && (swapped != null || deleted?.length > 1);
  if (several && typeOk && !countBad.length && shiftOk && (excludedSubparas(info.parent).length || trailingLines(info.parent)?.length)) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але в «${nodePath(info.parent)}» є виключені абзаци або рядки, які проєкт міг рахувати інакше, — перевірте вручну`] });
  }
  // Заміна абзаців чи кілька виключень там, де рядки пунктів рахують по-різному: незбіг — ще не помилка.
  if (whole && typeOk && !countBad.length && shiftOk && prev.ins.op !== 'insert_element' && deleted?.length !== 1) {
    return result(ins, 'unrecognized', { path: prev.r.path, problems: [`${problems[0]}; але в «${nodePath(info.parent)}» є ще й рядки пунктів: можливо, проєкт рахує абзаци разом із ними — перевірте вручну`] });
  }
  // «Пункт 1 виключити», «пункт 3 виключити»: пункт 2 зсувається на один, пункт 4 — на два.
  const goneBefore = (num) => deletedAll.list.filter((x) => Number(x.r.info.num) < Number(num)).length;
  const shiftAll = shiftOk || (deletedAll != null && from.every((x, k) => Number(x.num) - Number(to[k]?.num) === goneBefore(x.num)));
  const doubt = typeOk && shiftAll && !countBad.length ? unsureAfter : null;
  if (doubt) return result(ins, 'unrecognized', { path: prev.r.path, problems: [...problems, unsureText(doubt)] });
  problems.push(...countBad);
  const remap = expFrom.length && prev.ins.op === 'insert_element' ? { type: info.type, from: expFrom, to: expTo } : null;
  return { ...result(ins, 'numbering', { path: prev.r.path, problems, ...(several ? { info: { asWritten: true } } : {}) }), remap };
}

/** Рядок-назва акта (як у порівняльній таблиці): «Порядок …, затверджений постановою … від … № …» → {act, attachment, scope} або null. */
export function parseActHeading(text, { codes = [] } = {}) {
  const h = parseHeader(String(text ?? '').trim().replace(/[:\s]+$/u, ''), [], codes);
  return h?.act ? { ...h, act: actView(h.act) } : null;
}
