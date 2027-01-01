// Розпізнавання згадок актів України в тексті проєкту акта чи висновку (етап 0.2б).
// Модуль не звертається до мережі: лише розбирає текст. Визначення nreg і перевірка — у check-references.js.
// Форми посилань — docs/DEVELOPMENT.md, розділ 5.1; структурні елементи — розділ 5.2.

import { DOC_WORD_CAP, ordinalValue } from './structure.js';
import { sameWord } from './stem.js';
import { LIST_LETTERS, romanValue } from './text.js';

// ─── Дати ──────────────────────────────────────────────────────────────────

const MONTHS = {
  січня: 1, лютого: 2, березня: 3, квітня: 4, травня: 5, червня: 6,
  липня: 7, серпня: 8, вересня: 9, жовтня: 10, листопада: 11, грудня: 12,
};
const MONTH_RE = Object.keys(MONTHS).join('|');
const DATE_SRC = `(?:(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})|(\\d{1,2})\\s+(${MONTH_RE})\\s+(\\d{4}))(?:\\s*(?:року|р\\.|р(?![\\p{L}])))?`;

function ymd(y, m, d) {
  const mm = Number(m);
  const dd = Number(d);
  if (!(mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31)) return null;
  return `${y}${String(mm).padStart(2, '0')}${String(dd).padStart(2, '0')}`;
}

/** «05.06.2014», «5 червня 2014 року» → «20140605» або null. */
export function parseUaDate(s) {
  const m = String(s ?? '').trim().match(new RegExp(`^${DATE_SRC}`, 'iu'));
  if (!m) return null;
  if (m[1]) return ymd(m[3], m[2], m[1]);
  return ymd(m[6], MONTHS[m[5].toLowerCase()], m[4]);
}

// ─── Лапки й назви ─────────────────────────────────────────────────────────

const QUOTES = '«»"„“”‟';
const isQuote = (c) => QUOTES.includes(c);
const isWordChar = (c) => c != null && /[\p{L}\d]/u.test(c);

/**
 * Назва в лапках, що починається з позиції i (там має бути лапка). Вкладені лапки підтримуються
 * («Про внесення змін до Закону України „Про …“»; у текстах порталу — прямі "…" і “…”).
 * Лапка відкриває, якщо перед нею пробіл/початок/дужка/інша лапка, а після — літера, цифра чи лапка; інакше закриває.
 * @returns {{title, end} | null}
 */
export function readQuoted(text, i, maxLen = 600) {
  if (!canStartQuote(text, i)) return null;
  let depth = 0;
  for (let k = i; k < text.length && k - i <= maxLen; k++) {
    const c = text[k];
    if (c === '\n') return null;
    if (!isQuote(c)) continue;
    depth += k === i || quoteOpens(text, k) ? 1 : -1;
    if (depth === 0) return quotedTitle(text, i, k);
  }
  return null;
}

const canStartQuote = (text, i) => isQuote(text[i]) && text[i] !== '»' && text[i] !== '”';

/** Чи відкриває лапка в позиції k, що стоїть не на початку назви (правило readQuoted). */
function quoteOpens(text, k) {
  const c = text[k];
  if (c === '«' || c === '„') return true;
  if (c === '»' || c === '”') return false;
  const prev = text[k - 1];
  const next = text[k + 1];
  return (prev == null || /[\s(«„“"]/.test(prev)) && (isWordChar(next) || isQuote(next));
}

function quotedTitle(text, i, k) {
  const title = text.slice(i + 1, k).replace(/\s+/g, ' ').trim();
  return title ? { title, end: k + 1 } : null;
}

/**
 * Те саме, що readQuoted(text, i, maxLen), для будь-якої позиції i, але лапки рядка розбираються один раз:
 * без цього рядок із тисячами незакритих лапок переглядався б від кожної з них (час ріс квадратично).
 * Лапка, що відкриває в i, закривається першою лапкою k > i, на якій сума «+1 відкриває / −1 закриває» лапок
 * у (i, k] стає −1 — тобто першою k, де накопичена сума від початку рядка менша на 1, ніж у i.
 * @returns {(i:number) => ({title, end} | null)}
 */
export function quoteMatcher(text, maxLen = 600) {
  const s = String(text ?? '');
  let close = null; // позиція лапки → позиція її закривної (або -1)
  let nextNl = null; // позиція лапки → найближчий \n після неї (або Infinity)
  const build = () => {
    const pos = [];
    const sum = [];
    let acc = 0;
    for (let k = 0; k < s.length; k++) {
      if (!isQuote(s[k])) continue;
      acc += quoteOpens(s, k) ? 1 : -1;
      pos.push(k);
      sum.push(acc);
    }
    close = new Map();
    nextNl = new Map();
    const nearest = new Map(); // накопичена сума → найближча праворуч позиція лапки з такою сумою
    let nl = Infinity;
    for (let k = s.length - 1, p = pos.length - 1; k >= 0; k--) {
      if (s[k] === '\n') nl = k;
      if (p < 0 || pos[p] !== k) continue;
      close.set(k, nearest.get(sum[p] - 1) ?? -1);
      nextNl.set(k, nl);
      nearest.set(sum[p], k);
      p--;
    }
  };
  return (i) => {
    if (!canStartQuote(s, i)) return null;
    if (!close) build();
    const k = close.get(i);
    if (k < 0 || k - i > maxLen || nextNl.get(i) < k) return null;
    return quotedTitle(s, i, k);
  };
}

// ─── Основи слів (для назв кодексів і видавців у відмінках) ────────────────

/**
 * Основа слова — перші 4 літери кожної частини (закінчення відмінків їх не зачіпають):
 * «Цивільного» → «циві», «Митного» → «митн», «кримінально-виконавчого» → «крим-вико».
 * Назва вважається знайденою, лише якщо збігаються всі її слова підряд.
 */
export function stem(word) {
  return String(word ?? '')
    .toLowerCase()
    .replace(/[’ʼ`´‘']/g, '')
    .split('-')
    .map((w) => w.slice(0, 4))
    .join('-');
}

const WORD_RE = /[\p{L}\d][\p{L}\d’ʼ'`-]*/gu;
export function stems(s) {
  return (String(s ?? '').match(WORD_RE) || []).map(stem);
}

// ─── Види актів ────────────────────────────────────────────────────────────

/** Вид акта за словом у будь-якому відмінку. Закінчення перелічено явно: «законодавство», «указаних», «постановляє» — не згадки. */
const KIND_WORDS = [
  ['law', 'закон', ['', 'у', 'ом', 'і', 'и', 'ів', 'ам', 'ами', 'ах']],
  ['resolution', 'постанов', ['а', 'и', 'і', 'у', 'ою', '', 'ам', 'ами', 'ах']],
  ['kmu_order', 'розпорядженн', ['я', 'ям', 'ю', 'і', 'ями', 'ях']],
  ['decree', 'указ', ['', 'у', 'ом', 'і', 'и', 'ів', 'ами']],
  ['order', 'наказ', ['', 'у', 'ом', 'і', 'и', 'ів', 'ами', 'ах']],
  ['decision', 'рішенн', ['я', 'ям', 'ю', 'і', 'ями', 'ях']],
];
export const KIND_LABEL = {
  law: 'Закон', resolution: 'Постанова', kmu_order: 'Розпорядження', decree: 'Указ', order: 'Наказ',
  decision: 'Рішення', code: 'Кодекс', constitution: 'Конституція',
};
const KIND_SCAN = new RegExp(`(?<![\\p{L}\\d'’])(${KIND_WORDS.map((k) => k[1]).join('|')})(\\p{L}*)`, 'giu');

const SELF_WORDS = new Set(['цього', 'цієї', 'цим', 'цією', 'цьому', 'цій', 'цих', 'цими', 'даного', 'даної', 'даним', 'даною', 'цей', 'ця', 'ці']);
const ANAPHOR_WORDS = new Set([
  'зазначеного', 'зазначеної', 'зазначеним', 'зазначеною', 'зазначеному', 'зазначеній', 'зазначений', 'зазначена',
  'вказаного', 'вказаної', 'вказаним', 'вказаною', 'вказаному', 'вказаній', 'вказаний', 'вказана',
  'названого', 'названої', 'названим', 'названою', 'названому', 'названій',
  'вищезазначеного', 'вищезазначеної', 'вищезазначеним', 'вищезазначеною',
]);

// «Пункті 2 зазначеного Законом переліку»: слово й вид акта в різних відмінках — це дві колонки таблиці, зшиті в один рядок, а не
// «вказана постанова». Вид акта без закінчення («зазначеного Закон») — описка, а не інша колонка.
const CASE_PAIRS = [[/ого$/u, /[уюая]$/u], [/ому$/u, /(?:[уюі]|ові)$/u], [/им$/u, /[оеая]м$/u], [/ої$/u, /[иії]$/u], [/ій$/u, /[іїй]$/u], [/ою$/u, /ю$/u], [/а$/u, /[ая]$/u]];
function sameCase(word, kindWord) {
  const kind = kindWord.toLowerCase();
  const pair = CASE_PAIRS.find(([re]) => re.test(word.toLowerCase()));
  return !pair || pair[1].test(kind) || /[^аеиіїоуюяєь]$/u.test(kind) && !/[оеая]м$/u.test(kind);
}
const TWO_COLUMNS = 'можливо, це дві колонки таблиці, зшиті в один рядок, або пропущено слова';
const wrongCase = (word) => `назва акта стоїть не в тому відмінку («${word}»): ${TWO_COLUMNS} — не вдалося визначити, чи це елемент цього акта`;
// Після елемента назва акта стоїть у родовому відмінку («статті 5 Закону»), а не в орудному («статті 5 Законом»).
const INSTRUMENTAL = /^(?:закон(?:ом|ами)|постанов(?:ою|ами)|розпорядженн(?:ям|ями)|указ(?:ом|ами)|наказ(?:ом|ами)|рішенн(?:ям|ями)|(?:[\p{L}'’ʼ-]+\s+){0,3}кодексом|конституцією)(?!\p{L})/iu;
// Те саме для скорочених назв («Законом», «Порядком», «Інструкцією», «Правилами»): у родовому такого закінчення не буває.
const ALIAS_INSTRUMENTAL = /^\p{L}+(?:[оеє]м|ям|[оеє]ю|[аяи]ми)$/iu;

// ─── Акти ЄС (перевіряє eu-law-ua-mcp) ─────────────────────────────────────

const EU_MARK = /\((?:ЄС|ЄЕС|Євратом|ЄСВС)\)|\b\d{2,4}\/\d{1,4}\/(?:ЄС|ЄЕС|ЄСВС|Євратом)(?![\p{L}])/u;
const EU_SCAN = /(?<![\p{L}])(?:(?:Імплементаційн|Делегован)\p{L}*\s+)?(?:Регламент|Директив|Рішенн)\p{L}*[^.;\n]{0,160}?(?:\((?:ЄС|ЄЕС|Євратом)\)\s*(?:№\s*)?\d{1,4}\/\d{1,4}|(?:№\s*)?\d{2,4}\/\d{1,4}\/(?:ЄС|ЄЕС|ЄСВС|Євратом)(?![\p{L}]))/giu;

// ─── Структурні елементи перед назвою акта ─────────────────────────────────

const ELEM_RE = /^(підпункт|пункт|підрозділ|розділ|статт|стате|частин|абзац|глав|параграф|примітк|книг)\p{L}*$/iu;
const ELEM_ABBR = { 'ст.': 'статті', 'ч.': 'частини', 'п.': 'пункту', 'пп.': 'підпункту', 'підп.': 'підпункту', 'абз.': 'абзацу', 'розд.': 'розділу', '§': 'параграфа' };
// Ці — лише для check_references. «П.п.» — і «підпункт», і «пункти» (EITHER_ABBR).
const MORE_ABBR = { 'гл.': 'глави', 'підрозд.': 'підрозділу', 'п.п.': 'підпункту', 'ст.ст.': 'статті', 'ч.ч.': 'частини', '§§': 'параграфа' };
const PLURAL_ABBR = new Set(['ст.ст.', 'ч.ч.', '§§']);
const EITHER_ABBR = 'п.п.';
/** Назва елемента за скороченням («ст.», «(ст.») або undefined; more — і ті, що лише для check_references. */
function abbrElem(tok, more) {
  const w = stripEdge(tok).toLowerCase();
  return ELEM_ABBR[w] || (more ? MORE_ABBR[w] : undefined);
}
const ATTACH_RE = /^(Порядк|Положенн|Правил|Інструкці|Перелік|Статут|Регламент|Методик|Вимог|Технічн)\p{L}*$/u;
const APPROVED_RE = /^затверджен\p{L}*$/iu;
const APPROVED_PART_RE = /^затверджен(?:ий|ого|ому|им|ім|а|ої|ій|у|ою|е|і|их|ими)$/iu;
const APPROVED_ONE_RE = /^затверджен(?:ий|ого|ому|им|ім|а|ої|ій|у|ою|е)$/iu; // однина: затверджено лише один документ — останній у переліку
const ABBR_ROMAN = /(?<![\p{L}\d])(?:ст|ч|п|пп|підп|абз|розд|підрозд|гл)\.\s+[IVXLCІХ]+[,)]?(?=\s|$)/iu;
const ABBR_CAPITAL = /(?<![\p{L}\d])(?:п|пп|підп)\.\s+\p{Lu}\s+(?:пп?|ч|ст|абз|пункт|част|стат)/u; // «пп. А п. 2» — теж не кінець речення
const CONNECT = new Set(['і', 'та', 'й', ',', 'або', 'чи']);
const RANGE_DASH = /^[–—-]$/;
const DASHES = '[-‐‑‒–—−]';
const ANY_DASH = new RegExp(`^${DASHES}$`, 'u'); // для check_references: і рідші тире

// Слова перед назвою акта. PDF відриває від номера крапку чи тире: «14 .1.56», «14.1 .56», «42.2- 42.4», «42.2 -42.4» — одне слово.
const NUM_CHARS = '\\d¹²³⁴⁵⁶⁷⁸⁹⁰⁻-';
const TOKEN_DOTTED = new RegExp(`[«„“"][^«»„“”"\\n]{1,200}[»“”"][,]?|\\d[.${NUM_CHARS}]*(?: \\.\\d\\S*)+|\\d[${NUM_CHARS}]*(?:\\.[${NUM_CHARS}]+)+(?:[-–—] | [-–—])\\d\\S*|\\S+`, 'gu');

/** Слово перед назвою акта; num — номер елемента в ньому (читаємо, лише коли треба). */
class Token {
  constructor(t, at, dotted) {
    this.t = t;
    this.at = at;
    this.dotted = dotted;
  }

  get num() {
    if (this.read === undefined) this.read = numToken(this.t, this.dotted);
    return this.read;
  }
}

const stripEdge = (t) => t.replace(/^[(\[]+/, '').replace(/[,;:)\]]+$/, '');

// Записане без пробілів (#243): «п.42.2 ст.42», «пунктів 42.1,42.2», «пункту42.2», «п.42.2ст.42». Слово ділимо, лише коли воно цілком — назви
// елементів і номери («ст.42.ua», «т.п.42» — ні), а перелік через кому — лише після назви елемента («смугою 3,5 ГГц» — ні).
const GLUED_ABBR = '(?:[Пп]ідрозд|[Рр]озд|[Пп]ідп|[Пп]п|[Пп]\\.п|[Аа]бз|[Сс]т\\.ст|[Сс]т|[Гг]л|[Чч]\\.ч|[Чч]|[Пп])\\.';
const GLUED_ELEM = `(?:${GLUED_ABBR}|§{1,2}|(?:(?:[Пп]ід)?(?:[Пп]ункт|[Рр]озділ)|[Сс]татт|[Сс]тате|[Чч]астин|[Аа]бзац|[Гг]лав|[Пп]араграф)\\p{Ll}{0,4})`;
const GLUED_NUM = `(?:\\d[.–—${NUM_CHARS}]*(?:[а-щьюяєіїґ](?![\\p{L}.]))?|[IVXLІХ]+|[«"„“]\\p{L}(?:-\\d+)?[»"”“])`;
const GLUED_RUN = new RegExp(`^${GLUED_ELEM}?${GLUED_NUM}(?:,${GLUED_ELEM}?${GLUED_NUM}|${GLUED_ELEM}${GLUED_NUM})*(?:,?${GLUED_ELEM})?$`, 'u'); // без «і» у прапорцях: «статті» — не «статт І»
const GLUED_PART = new RegExp(`${GLUED_ELEM}(?=$|${GLUED_NUM})|${GLUED_NUM}`, 'gu');
const GLUED_LEAD = new RegExp(`^${GLUED_ELEM}(?=$|${GLUED_NUM})`, 'u');
// «пп.а)», «пп.а»; «пунктами)» — не «пунктам и)», «3 п.п» — не пункт.
const GLUED_LETTER = new RegExp(`^[(\\[]*(?:${GLUED_ABBR}(?=[а-щьюяєіїґ]\\)[,;]?$)|(?!п\\.п)(?:[Пп]ідп|[Пп]п|[Пп]\\.п|[Пп])\\.(?=[а-щьюяєіїґ][,;]?$))`, 'u');
// «2023 р., № 41, ст.2204», «2004, N 40-41, 42, ст.492» — стаття видання, де акт опубліковано, а не акта. «Наказу … 2023 р. № 41, ст.42 Кодексу» — ні.
const PUBLISHED_BEFORE = /(?:19|20)\d{2}(?:\s*(?:р\.|року))?\s*,\s*(?:№|N)\s*\d(?:[\s\d,№N–—-]|\([^()]*\))*,\s*$/u;

// Проміжок без пробілів (#271): «першої–третьої», ««а»–«в»», «а-в», «1)-3)», «II–IV» — і з пробілом лише з одного боку: «5 –7». «5-7» тут не ділимо:
// це може бути й номер із маленькою цифрою (розбирає elementsBefore).
const GLUED_ABBR_AT = new RegExp(`^[(\\[]*${GLUED_ABBR}(?=.*${DASHES})`, 'u');
const RANGE_EDGE = /^(?:[«"„“]\p{Ll}(?:-\d+)?[»"”“]|\p{Ll}\)?|\d{1,3}\)|[IVXLІХ]+)$/u;
const isRangeEdge = (w) => RANGE_EDGE.test(w) || Boolean(ordinalValue(w));
/** Де в слові риска проміжку: [початок, кінець]; її немає — null. */
function rangeDash(word) {
  const body = word.replace(/[,;:\]]+$/u, '');
  for (const m of body.matchAll(new RegExp(DASHES, 'gu'))) {
    const [a, b] = [body.slice(0, m.index), body.slice(m.index + 1)];
    if (a && b ? isRangeEdge(a) && (isRangeEdge(b) || (/\d\)$/u.test(a) && /^\d{1,3}$/u.test(b))) : (a || b) && (isRangeEdge(a || b) || /^\d+(?:-\d+|[¹²³⁴⁵⁶⁷⁸⁹⁰]+)?$/u.test(a || b))) return [m.index, m.index + 1];
  }
  return null;
}

/** Рядок перед назвою акта з пробілами там, де їх бракує, → {spaced, back}: back(i) — позиція i в рядку s, як його написано. */
function spaceGlued(s) {
  const gaps = [];
  let list = false; // щойно були назва елемента й номери
  let numbers = false; // те саме, але й для номерів словами чи літерами
  const words = [...s.matchAll(/\S+/gu)];
  for (const [k, m] of words.entries()) {
    const core = stripEdge(m[0]);
    const lead = GLUED_LEAD.test(core);
    const run = GLUED_RUN.test(core);
    const letter = m[0].match(GLUED_LETTER);
    if (letter) gaps.push(m.index + letter[0].length);
    const head = letter ? null : m[0].match(GLUED_ABBR_AT); // «пп.а-в»
    const from = head && rangeDash(m[0].slice(head[0].length)) ? head[0].length : 0;
    const dash = from || numbers || elemName(words[k + 1]?.[0] || '') ? rangeDash(m[0].slice(from)) : null;
    if (dash) {
      if (from) gaps.push(m.index + from);
      gaps.push(...dash.filter((x) => x && x < m[0].length - from).map((x) => m.index + from + x));
    }
    numbers = lead || Boolean(from) || Boolean(elemName(m[0])) || (numbers && (Boolean(dash) || run || ANY_DASH.test(m[0]) || CONNECT.has(m[0].toLowerCase()) || LETTER_TOKEN.test(m[0]) || Boolean(numToken(m[0], true))));
    if (run && (lead || list)) {
      const from = m.index + m[0].indexOf(core);
      for (const x of core.matchAll(GLUED_PART)) if (x.index) gaps.push(from + x.index);
    }
    list = lead || (list && (run || CONNECT.has(m[0].toLowerCase()) || RANGE_DASH.test(m[0])));
  }
  if (!gaps.length) return { spaced: s, back: (i) => i };
  gaps.splice(0, gaps.length, ...[...new Set(gaps)].sort((a, b) => a - b)); // «п.5– 7»: те саме місце знаходять двічі
  return { spaced: gaps.reduceRight((t, at) => `${t.slice(0, at)} ${t.slice(at)}`, s), back: (i) => i - gaps.filter((at, n) => at + n < i).length };
}

const LETTER_TOKEN = /^[абвгґдеєжзиїклмнопрстуфхцчшщюя],?$/u; // літера без лапок; не «і» та «й» — то сполучники
const elemName = (tok) => abbrElem(tok, true) || (ELEM_RE.test(stripEdge(tok)) ? stripEdge(tok).toLowerCase().replace(/^стате\p{L}*/u, 'статті') : null);

// Перелік номерів одного елемента через крапку з комою (#252): «пунктів 42.1; 42.2 статті 42».
const LIST_ITEM = `\\d[${NUM_CHARS}]*(?:\\.[${NUM_CHARS}]+)+\\.?`;
const LIST_SEP = '(?:[^\\S\\n]*[,;][^\\S\\n]*(?:(?:та|і|й|або|чи)[^\\S\\n]+)?|[^\\S\\n]+(?:та|і|й|або|чи)[^\\S\\n]+)';
const LIST_BEFORE = new RegExp(`(?<!\\p{L})(${GLUED_ELEM})[^\\S\\n]*(${LIST_ITEM}(?:${LIST_SEP}${LIST_ITEM})*)[^\\S\\n]*$`, 'u');
const LIST_AFTER = new RegExp(`^[^\\S\\n]*(?:(?:та|і|й|або|чи)[^\\S\\n]+)?(${LIST_ITEM}(?:${LIST_SEP}${LIST_ITEM})*)[^\\S\\n]*(${GLUED_ELEM})[^\\S\\n]*(\\d[${NUM_CHARS}]*)(?![.\\d])`, 'u');

const SUPERSCRIPT = { '¹': 1, '²': 2, '³': 3, '⁴': 4, '⁵': 5, '⁶': 6, '⁷': 7, '⁸': 8, '⁹': 9, '⁰': 0 };
/** Номер для порівняння: «5²» → «5.2», «1–3» → 3 (last) чи 1. */
const numKey = (t, last) => {
  const one = stripEdge(t).split(/[–—]|(?<=\p{L}{2})-(?=\p{L})/u).at(last ? -1 : 0);
  return String(ordinalValue(one) ?? one).replace(/[«»„“”"]|\.$/gu, '').replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰]+/gu, (x) => `.${[...x].map((c) => SUPERSCRIPT[c]).join('')}`).toLowerCase();
};
/** «Статтю 5; 2 закони України» — кількість актів, «1 …; 2 Закон України» — нумерація: після переліку номерів акт стоїть у родовому відмінку. */
const NOT_OF_ACT = /^(?:закон|кодекс|указ|наказ|декрет|порядок|(?:закон|кодекс|указ|наказ|декрет|порядк)(?:и|ам|ами|ах)|постанов(?:ам|ами|ах))$/iu;
/** «Статей 5; 7 законів» — і перелік, і кількість. */
const OF_ACTS = /^(?:(?:закон|кодекс|указ|наказ|декрет|порядк)ів|постанов|(?:розпоряджен|рішен|положен)ь)$/iu;
/**
 * Чи може номер first після крапки з комою продовжувати перелік, що закінчився номером last (#252): «list» — схоже, що так («пунктів 5; 7»), «maybe» —
 * не видно («пункту 1; 2», «пунктів 5; 3»), null — ні: нумерація самого тексту («1.1. … пункту 5; 1.2. …», «2.1. … пункти 1.3, 1.4; 2.2. …») чи кількість
 * («статтю 5; 2 закони»). Від цього залежить лише порада перевірити самому. elem — слово перед переліком; act — перше слово акта, якщо він стоїть одразу
 * після номерів, а якщо вищий елемент — of, його номер («7» у «пунктів 5; 7.1 статті 7»).
 */
function listGoesOn(elem, last, first, { act, of }) {
  const bare = stripEdge(elem);
  const many = Boolean(abbrElem(elem, true)) || /^§/u.test(bare) || PLURAL_ELEM.test(bare) || /^(?:\p{L}+и|статті)$/iu.test(bare); // «статті 5; 7» — і однина, і множина
  if (act && (NOT_OF_ACT.test(act) || (!many && OF_ACTS.test(act)))) return null;
  const [a, b] = [stripEdge(last), stripEdge(first)];
  const [x, y] = [numKey(a, true), numKey(b, false)];
  if (many && [a, b].every((t) => /^\p{L}['’ʼ]?\p{L}/u.test(t))) return 'maybe'; // «двадцятої; двадцять першої», «п'ятої; …»
  if (/^[авузє]$/u.test(b) && !/^\p{L}$/u.test(a)) return null; // «підпунктів «а» і «б»; з пункту 7» — прийменник
  if (/^\d/u.test(x) !== /^\d/u.test(y)) return null;
  const level = (t) => t.match(/^(?:\d+\.)+(?=\d)/u)?.[0] || ''; // «42.» у «42.1»
  const [from, to] = [level(a.split(/[–—]/u).at(-1)) || level(a), level(b)]; // «14.1.2–5»
  const grows = y.localeCompare(x, 'uk', { numeric: true }) > 0;
  const numbered = /\.$/u.test(b) && !/\.$/u.test(a); // «… пунктом 3; 2. …»
  if (from === to && grows && (!numbered || from)) return many && !numbered ? 'list' : 'maybe';
  if (!many || numbered) return null;
  return Boolean(from) === Boolean(to) || (grows && (!to || y.startsWith(`${x}.`))) || to === `${of}.` ? 'maybe' : null; // «5; 3», «14.2; 42.1», «5.1; 6», «5; 5.1»
}

/**
 * Крапки з комою всередині такого переліку → коми (довжина та сама). Лише коли інакше прочитати не можна: кожен номер починається з номера вищого
 * елемента після них («42.1; 42.2 статті 42»). «П. 1; 2 ст. 5», «пункти 1.3, 1.4; 2.2 ст. 7» можуть бути й нумерацією тексту чи різними
 * посиланнями — їх не склеюємо, а кажемо, що не прочитано (unreadFrom). head — текст документа перед pre.
 */
function joinLists(pre, head) {
  let s = pre;
  for (let at = s.indexOf(';'); at >= 0; at = s.indexOf(';', at + 1)) {
    const left = s.slice(0, at).match(LIST_BEFORE);
    const right = left && s.slice(at + 1).match(LIST_AFTER);
    if (!right || PUBLISHED_BEFORE.test(s.slice(0, left.index)) || elemRank(elemName(right[2])) <= elemRank(elemName(left[1]))) continue;
    const [before, after] = [left[2], right[1]].map((list) => list.split(/[\s,;]+/u).filter((x) => x && !CONNECT.has(x)));
    if (![...before, ...after].every((x) => x.startsWith(`${right[3]}.`))) continue;
    // «1.3. … п. 1.1; 1.4. ст. 1», «1.4 …; … п. 1.1; 1.5 ст. 1» — нумерація самого тексту, хоч вона й збігається з номером статті: такий номер є
    // раніше в цьому рядку чи на початку іншого.
    if (/\.$/u.test(after[0]) && !/\.$/u.test(before.at(-1))) continue;
    const above = head() + s.slice(0, left.index);
    if (new RegExp(`(?<![\\d.])${right[3]}\\.\\d`, 'u').test(above.slice(above.lastIndexOf('\n') + 1)) || new RegExp(`^[\\s«„“"(]*${right[3]}\\.\\d`, 'mu').test(above)) continue;
    s = `${s.slice(0, at)},${s.slice(at + 1)}`;
  }
  return s;
}

const NOT_LETTER_AFTER_NUM = /^[вузоіїйєяж]$/iu; // «пункту 2 у статті 5», «пункту 2 і статті 5» — не номер
/** Номер, якого сервер не читає: «2а», «2/1», «1-ої», «першої-третьої», «а-в», «–«в»» у «а»–«в». Дата, рік («2020р.») — не номер. */
const oddNumber = (w) => (/^\d/u.test(w) ? /^[\d.¹²³⁴⁵⁶⁷⁸⁹⁰–—/-]*[\p{L}/][\p{L}\d./-]{0,4}$/u.test(w) && !DATE_NUM.test(w) && !/^\d{4}р/u.test(w)
  : /^(?:\p{L}[-–—]\p{L}|[-–—][«„“"]\p{L}[»“”"])$/u.test(w) || (/^\p{L}+[-–—]\p{L}+$/u.test(w) && w.split(/[-–—]/u).every((x) => ordinalValue(x))));
/** «Т. ч. в ст. 5», «і т. п. в ст. 5» — не частина і не пункт. */
const isElemAt = (tokens, k) => Boolean(elemName(tokens[k].t)) && !/^т\.$/iu.test(tokens[k - 1]?.t || '');

// Після літери підпункту вищий елемент стоїть у родовому відмінку («підпункту а пункту 2»), а не «підпунктом а частиною другою».
const GENITIVE_ELEM = /^(?:(?:(?:під)?(?:пункт|розділ)|абзац|параграф)(?:у|а|ів)|частини?|глави?|статей|статті)$/u;
const LETTER_ORDER = 'абвгдеєжзиіїйклмнопрстуфхцчшщюя';
/**
 * Чи є tokens[i] краєм проміжку «а – в» (#271): «letter» — так («підпунктів а – в пункту 2», «пп. а-в п. 2»), «maybe» — не видно («підпункту а – в
 * пункту 2», «підпунктів а – в пункті 2», «підпунктів в – а»), null — риски поруч немає.
 */
function letterRange(tokens, i) {
  const dashAt = ANY_DASH.test(tokens[i + 1]?.t || '') ? i + 1 : i > 1 && ANY_DASH.test(tokens[i - 1].t) ? i - 1 : -1;
  if (dashAt < 0) return null;
  const [a, b] = [tokens[dashAt - 1]?.t || '', tokens[dashAt + 1]?.t || ''];
  if (!/^\p{L}$/u.test(a)) return null;
  if (!LETTER_TOKEN.test(b) || LIST_LETTERS.indexOf(b[0]) <= LIST_LETTERS.indexOf(a)) return 'maybe';
  let k = dashAt - 2;
  while (k >= 0 && !isElemAt(tokens, k) && (LETTER_TOKEN.test(tokens[k].t) || CONNECT.has(tokens[k].t.toLowerCase()) || ANY_DASH.test(tokens[k].t) || /^«/u.test(tokens[k].num?.num || ''))) k--;
  if (k < 0 || !isElemAt(tokens, k)) return 'maybe';
  const many = Boolean(abbrElem(tokens[k].t, true)) || PLURAL_ELEM.test(stripEdge(tokens[k].t)) || /^(?:під)?пункти$/iu.test(stripEdge(tokens[k].t));
  const next = tokens[dashAt + 2]?.t || '';
  const goesOn = !next || /,$/u.test(b) || CONNECT.has(next.toLowerCase()) || Boolean(abbrElem(next, true)) || GENITIVE_ELEM.test(next) || !elemName(next);
  return many && goesOn ? 'letter' : 'maybe';
}
/**
 * Чим є tokens[i] — одна літера без лапок (#252): «letter» — точно літера підпункту («пп. а п. 2», «підпунктів а, б»), «maybe» — не видно («пункту в
 * частини другої», «пп. б, у п. 2»): не читаємо, а кажемо, що не прочитано; null — слово: прийменник («пункт у статті 5», «пункти з розділу II»),
 * дієслово («спірним пунктом є стаття 5»), сполучник («підпункт «б», а частиною другою статті 5»).
 */
function letterRole(tokens, i) {
  const { t } = tokens[i];
  const w = stripEdge(t);
  const range = letterRange(tokens, i);
  if (range) return range;
  const comma = /[,;]$/u.test(t);
  const word = /^[вузє]$/u.test(w); // «а» — словом буває лише не першою
  const next = tokens[i + 1]?.t || '';
  const short = Boolean(abbrElem(next, true));
  const genitive = short || GENITIVE_ELEM.test(next);
  const wrongForm = Boolean(elemName(next)) && !genitive;
  // «в, г», «в і г»; «пункт є, а статті 5», «пункт є і в статті 5» — ні.
  const after = comma ? tokens[i + 1] : CONNECT.has(next.toLowerCase()) && tokens[i + 2];
  const more = Boolean(after) && LETTER_TOKEN.test(after.t) && !/^[авузє]/u.test(after.t);
  if (i > 0 && isElemAt(tokens, i - 1)) {
    const elem = tokens[i - 1].t;
    if (/[,;:)]$/u.test(elem)) return null; // «зміни вносять у пункт, а статті 5 не чіпають»
    const plain = !wrongForm || comma ? 'letter' : 'maybe';
    if (abbrElem(elem, true)) return /^[ій]$/u.test(w) ? 'maybe' : plain;
    if (/^[ій]$/u.test(w)) return null;
    if (!word) return plain;
    if (w !== 'є' && !comma && IN_PREP.test(next)) return 'maybe'; // «підпункту в у пункті 2»
    if (comma && w !== 'є') return 'letter'; // «підпунктів в, г»: після прийменника коми немає
    if (more) return 'maybe';
    const one = /^(?:під)?пункту$/iu.test(elem);
    // «Є статті 5 і 6», «є п. 2», «в статті 5», «в частини» — і не родовий.
    if (w === 'є') return genitive && (one || !(short || next === 'статті')) ? 'maybe' : null;
    if (w === 'з') return genitive && one ? 'maybe' : null;
    if (/^(?:частини|глави)$/u.test(next) || (one && (short || next === 'статті'))) return 'maybe'; // «пункту в статті 5»
    return genitive && !short && next !== 'статті' ? 'letter' : null;
  }
  // Після крапки з комою — початок уривка: «пп. а; б п. 2»; «…; у статті 7», «…; в пункті 7», «…; а п. 2» — слово.
  if (!i) return w !== 'а' && (!word || more || (genitive && next !== 'статті')) ? 'maybe' : null;
  if (w === 'а') return null;
  const joined = tokens[i - 1].t === ';' || CONNECT.has(tokens[i - 1].t.toLowerCase());
  const prev = tokens[joined ? i - 2 : i - 1]?.t || '';
  if (ANY_DASH.test(prev)) return word && !genitive && !comma && !more ? null : 'maybe'; // «пп. 2а – в п. 2»: проміжок літер — у letterRange
  if (/^[«„“"]\p{L}[»“”"][,;]?$/u.test(prev)) return word ? null : 'maybe'; // «а», б
  const linked = joined || /[,;]$/u.test(prev);
  // «П. 2а і б», «пп. а) і б», «пп. а-в, д», «п. 2, б» — не читаємо; «та ж стаття» — слово.
  if (/^(?:\d\S*|\p{L}\)|\p{L}[-–—]\p{L})[,;]?$/u.test(prev)) return linked && !word && !(w === 'ж' && joined) && !(NOT_LETTER_AFTER_NUM.test(w) && /^\d+[,;]?$/u.test(prev)) ? 'maybe' : null;
  if (!/^\p{L}[,;]?$/u.test(prev)) return null;
  if (!word) return linked && (!wrongForm || comma) ? 'letter' : 'maybe';
  if (!linked || wrongForm) return null; // «підпункти а і б є частиною …», «пп. а і б, у частині 2»
  const step = LETTER_ORDER.indexOf(w) - LETTER_ORDER.indexOf(prev[0]);
  if (step < 1 || step > 2) return 'maybe';
  if (w === 'є') return 'letter';
  if (/^(?:(?:під)?(?:пункт|розділ)|абзац)(?:у|ів)$/u.test(next) && w !== 'з') return 'letter'; // «в пункту» — не прийменник
  // «Пп. б та в ч. 2» — може бути й «у частині 2». Точно літера — третя в переліку («а, б, в») чи друга після множини («підпунктів ж, з»).
  let k = joined ? i - 2 : i - 1;
  let count = 0;
  let closed = false; // «а і б, в ч. 2» — перелік уже закінчився
  for (; k >= 0 && (LETTER_TOKEN.test(tokens[k].t) || CONNECT.has(tokens[k].t.toLowerCase())); k--) {
    if (LETTER_TOKEN.test(tokens[k].t)) count++;
    else if (tokens[k].t !== ',') closed = true;
  }
  const elem = tokens[k]?.t || '';
  const sure = count > 1 ? !closed : PLURAL_ELEM.test(elem) || /^(?:під)?пункти$/iu.test(elem);
  return sure && next && next !== 'статті' ? 'letter' : 'maybe';
}

/**
 * «Пп. а п. 2 ст. 5»: чи tokens[i] — літера підпункту без лапок. Ліворуч — лише такі самі літери й назва «підпункт» чи «пункт», праворуч (next) —
 * вищий елемент, ще одна літера або сам акт. Якщо хоч одна літера переліку сумнівна, не читаємо жодної (про них скаже unreadFrom).
 */
function isBareLetter(tokens, i, next) {
  if (!LETTER_TOKEN.test(tokens[i].t) || (next && !next.elem && !next.conn && !next.dash && !next.prep && !/^«/u.test(next.num || ''))) return false;
  let k = i;
  for (; k >= 0; k--) {
    if (LETTER_TOKEN.test(tokens[k].t)) {
      if (letterRole(tokens, k) !== 'letter') return false;
    } else if (!CONNECT.has(tokens[k].t.toLowerCase()) && !ANY_DASH.test(tokens[k].t) && !/^«/u.test(tokens[k].num?.num || '')) break;
  }
  if (k < 0 || /[,;:)]$/u.test(tokens[k].t) || !isElemAt(tokens, k)) return false;
  const elem = elemName(tokens[k].t);
  return /^(?:під)?пункт/iu.test(elem) && (!next?.elem || elemRank(next.elem) > elemRank(elem));
}

/**
 * Номери ліворуч від tokens[end]: k — де назва їхнього елемента (-1 — до початку рядка самі номери), odd — чи є серед них такий, якого сервер не
 * читає. Стоїть там щось інше — null.
 */
function numbersBefore(tokens, end) {
  let odd = false;
  let k = end - 1;
  for (; k >= 0 && end - k <= MAX_EXPAND; k--) {
    const { t, num } = tokens[k];
    const w = stripEdge(t);
    const prev = tokens[k - 1]?.t || '';
    if (isElemAt(tokens, k)) break;
    if (num) continue;
    if (oddNumber(w) || BIG_ORDINAL.test(w)) odd = true;
    else if (/^\p{L}$/u.test(w) && k > 0 && isElemAt(tokens, k - 1)) {
      if (!letterRole(tokens, k)) return null;
      odd = true;
    } else if (CONNECT.has(t.toLowerCase()) || ANY_DASH.test(t) || t === ';') continue;
    else if (/^\p{L}$/u.test(w) && ((tokens[k - 1]?.num && !/^«/u.test(tokens[k - 1].num.num) && !NOT_LETTER_AFTER_NUM.test(w) && !/[,;)]$/u.test(prev)) || letterRole(tokens, k))) odd = true;
    else return null;
  }
  return end - k > MAX_EXPAND ? null : { k, odd };
}

const NUM_PAREN = /^(?:\d{1,3}|\p{L})\)[,;]?$/u; // «1)», «а)»
/** Чи схоже tokens[k] на номер елемента, прочитаний чи ні: «2», «другої», «2-ї», «останньої», «перших». Рік — ні. */
function isNumberish(tokens, k) {
  const w = stripEdge(tokens[k]?.t || '');
  return Boolean(tokens[k]?.num) ? !/^\d{4,}$/u.test(w) : oddNumber(w) || /^останн\p{L}+$/iu.test(w) || BIG_ORDINAL.test(w);
}
/** Чия дужка в «1)» перед tokens[k + 1]: номера («підпункту 1) у …») — «own», відкрита раніше («(крім пункту 1) у …») — «closes», не видно — «maybe». */
function parenOf(tokens, k, before) {
  // Кожне «1)» ліворуч — або номер, або теж закриває дужку: рахуємо обидва прочитання.
  let [most, least] = [0, 0];
  for (const w of `${before} ${tokens.slice(0, k).map((x) => x.t).join(' ')}`.split(/\s+/u)) {
    const [open, close] = [w.split('(').length - 1, w.split(')').length - 1];
    most = Math.max(0, most + open - (NUM_PAREN.test(w) ? 0 : close));
    least = Math.max(0, least + open - close);
  }
  return !most ? 'own' : least ? 'closes' : 'maybe';
}
/**
 * Чи tokens[k] перед «у» — номер із назвою елемента ліворуч: «пункту 2», «підпунктів 1) і 2)», «підпункту а» → «own»; не видно, чия дужка, — «maybe».
 * «1) у статті 5», «до пункту 5: 1) у статті 7» — нумерація самого тексту: null.
 */
function ownNumber(tokens, k, before) {
  const t = tokens[k]?.t || '';
  if (/[,;:\]]$/u.test(t) || !(isNumberish(tokens, k) || LETTER_TOKEN.test(t) || NUM_PAREN.test(t))) return null;
  if (!/\)$/u.test(t)) return 'own';
  const left = NUM_PAREN.test(t) ? numbersBefore(tokens, k + 1) : null;
  if (!left || left.k < 0 || tokens.slice(left.k, k).some((x) => /[:;]$/u.test(x.t))) return null;
  const whose = parenOf(tokens, k, before);
  return whose === 'closes' ? null : whose;
}
// «Перших двох абзаців», «перші п'ять частин».
const CARDINAL = /^(?:дв(?:а|і|ох|ома|ом)|три|трьо(?:х|ма|м)|чотири|чотирьо(?:х|м)|чотирма|п['’ʼ]ят(?:ь|и|ьох)|ш(?:ість|ести|істьох)|с(?:ім|еми|імох)|в(?:ісім|осьми|ісьмох)|дев['’ʼ]ят(?:ь|и|ьох)|десят(?:ь|и|ьох))$/iu;
const isSentenceAt = (tokens, k) => /^речен(?:ь|н\p{L}{1,3})$/iu.test(tokens[k]?.t || '');
/** «2 пункти», «5 частин» — скільки їх, а не котрий: таке мовчки минаємо. */
const isCount = (name, nums) => nums.length === 1 && /^\d+$/u.test(nums[0]) && /^(?:(?:(?:під)?(?:пункт|розділ)|абзац|параграф)(?:и|ів)|частин|глав|статей)$/iu.test(name);

/**
 * Назва елемента без номера після себе просто перед tokens[end], а перед нею — номери, яких не прочитано: «2 пункту статті 5», «останньої частини
 * статті 5», «пункту 3 частини статті 5». Звідки починається непрочитане; немає — -1.
 */
function namelessFrom(tokens, end, isPublished) {
  const isName = (k) => k >= 0 && isElemAt(tokens, k) && !/[,;:)]$/u.test(tokens[k].t);
  let e = end;
  while (isName(e - 1)) e--;
  if (e === end) return -1;
  let k = e - 1;
  while (k >= 0 && CONNECT.has(tokens[k].t.toLowerCase())) k--;
  const apart = k < e - 1 || /[,;:)]$/u.test(tokens[k]?.t || ''); // «статті 5 і частини статті 7»
  const nums = [];
  let from = -1;
  for (; k >= 0 && !(from >= 0 && /\)$/u.test(tokens[k].t)); k--) {
    if (isNumberish(tokens, k)) nums.push(stripEdge(tokens[from = k].t));
    else if (from < 0 && CARDINAL.test(tokens[k].t) && /(?:і|х|ми?)$/u.test(tokens[k - 1]?.t || '') && isNumberish(tokens, k - 1)) continue;
    else if (from < 0 || !(CONNECT.has(tokens[k].t.toLowerCase()) || ANY_DASH.test(tokens[k].t))) break;
  }
  if (from < 0) return -1;
  if (nums.every((n) => /^останн/iu.test(n)) && !tokens.slice(end, end + 3).some((t) => elemName(t.t))) return -1; // «останню частину закону»
  if (isName(k)) return isPublished(k) ? -1 : unreadStart(tokens, k, isPublished);
  if (from === 0 && nums.length === 1 && /^\d+$/u.test(nums[0])) return -1; // з нового рядка: «2 частини …» — може бути й номер у переліку
  if (apart || isCount(stripEdge(tokens[e].t), nums) || (NOT_ORDINAL_AFTER.test(tokens[k]?.t || '') && !/^\d/u.test(nums.at(-1))) || nums.some((n) => /^\d+\/\d+$/u.test(n))) return -1;
  return isSentenceAt(tokens, k) ? k : from;
}

/** «Пунктом 2 у статті 5», «пункт 2 з частини першої»: елемент перед прийменником, якого не приєднано (joinWithin). Звідки починається; немає — -1. */
function outsideFrom(tokens, end, isPublished, before) {
  if (end < 3 || !/^(?:[ув]|з|із|зі)$/iu.test(tokens[end - 1].t)) return -1;
  const above = tokens.slice(end).find((t) => elemName(t.t));
  const under = (k) => !above || isLower(elemName(tokens[k].t), elemName(above.t)); // далі — сам акт чи документ: «статтю 5 у Законі …», «пункт 5 у Порядку …»
  // «Другої частин у статті 5», «2 пункту у статті 5».
  if (isElemAt(tokens, end - 2)) return under(end - 2) ? namelessFrom(tokens, end - 1, isPublished) : -1;
  if (!ownNumber(tokens, end - 2, before)) return -1;
  const left = numbersBefore(tokens, end - 1);
  if (!left || left.k < 0 || /[,;:)]$/u.test(tokens[left.k].t) || isPublished(left.k)) return -1;
  return under(left.k) ? unreadStart(tokens, left.k, isPublished) : -1;
}

// «Першого», «третього» — одна форма; «частини першої та першому реченні» — різні, тож «першої» — не до речення.
const wordForm = (w) => (/^\d/u.test(w) ? '1' : w.toLowerCase().replace(/є$/u, 'е').replace(/ім$/u, 'им').match(/(?:ого|ому|им|е|их)$/u)?.[0] ?? w);
/** Речення сервер не перевіряє (#271): «першого речення частини другої», «речення першого частини другої» — звідки починається; немає — -1. */
function sentenceFrom(tokens, end, isPublished) {
  let e = end; // «останнього речення другої частини»: назва — після свого порядкового слова
  while (e < tokens.length && !isElemAt(tokens, e) && (tokens[e].num || CONNECT.has(tokens[e].t.toLowerCase()) || ANY_DASH.test(tokens[e].t))) e++;
  const above = stripEdge(tokens[e]?.t || '');
  if (!GENITIVE_ELEM.test(above) && !/^(?:частин|глав)$/u.test(above) && !abbrElem(tokens[e]?.t || '', true)) return -1;
  const numbers = (k) => {
    let from = k + 1;
    let form = null;
    for (; k >= 0 && !/\)$/u.test(tokens[k].t); k--) {
      if (isNumberish(tokens, k)) {
        const own = wordForm(stripEdge(tokens[k].t));
        if (form && own !== form && !tokens[k].num?.tens) break;
        form ??= own;
        from = k;
      } else if (!form || !(CONNECT.has(tokens[k].t.toLowerCase()) || ANY_DASH.test(tokens[k].t))) break;
    }
    return from;
  };
  const after = isSentenceAt(tokens, end - 1);
  const n = numbers(after ? end - 2 : end - 1);
  if (after ? n >= end - 1 : n >= end || !isSentenceAt(tokens, n - 1)) return -1;
  const from = after ? n : n - 1;
  // «Пункту 7 статті 12 і першого речення частини другої статті 5»: загубилося й те, що перед реченням.
  const left = from > 0 && (CONNECT.has(tokens[from - 1].t.toLowerCase()) || /,$/u.test(tokens[from - 1].t)) ? numbersBefore(tokens, from) : null;
  return left && left.k >= 0 && !/[,;:)]$/u.test(tokens[left.k].t) && !isPublished(left.k) ? unreadStart(tokens, left.k, isPublished) : from;
}

/** «Пп. 1 п. 2а ст. 5», «п. 3 ст. 5 та п. 2а ст. 7»: разом із «п. 2а» (k — його назва елемента) загубилося й те, що перед ним. Звідки. */
function unreadStart(tokens, k, isPublished) {
  let from = k;
  while (--k >= 0) {
    if (isElemAt(tokens, k) && !/[,;:)]$/u.test(tokens[k].t)) {
      if (isPublished(k)) break;
      from = k;
    } else if (!(tokens[k].num && !/^[^(]*\)[,;]?$/u.test(tokens[k].t)) && !CONNECT.has(tokens[k].t.toLowerCase())) break;
  }
  return isOrdinalNamed(tokens, from) && !/[,;:)]$/u.test(tokens[from - 1].t) && !NOT_ORDINAL_AFTER.test(tokens[from - 2]?.t || '') ? from - 1 : from; // «третім абзацом пункту 2 у …»
}

/**
 * Частина посилання перед tokens[end], якої не прочитано (#252): «п. 2а» у «п. 2а ст. 5» → {token} — слово, з якого вона починається. «Пунктів 2а; 2б
 * статті 5»: перелік обірвано крапкою з комою, а далі самі номери → {at} — скільки знаків до неї від кінця before (тексту перед tokens). Немає — null.
 */
function unreadFrom(tokens, end, before, act) {
  const isPublished = (k) => PUBLISHED_BEFORE.test(tokens.slice(0, k).map((x) => `${x.t} `).join(''));
  const last = tokens[end - 1].t;
  if (/^[^(]*[)\]][,;]?$/u.test(last) && !NUM_PAREN.test(last)) {
    // «(…, ст. 42а), статтю 5 …» — дужку закрито; «ст. 5 (п. 2а) Закону» — частина того самого посилання.
    let j = end - 1;
    while (j > 0 && !tokens[j].t.startsWith('(')) j--;
    if (/[,;]$/u.test(last) || j < 1 || !tokens[j - 1].num || /[,;:)]$/u.test(tokens[j - 1].t) || !isElemAt(tokens, j)) return null;
  }
  const from = [namelessFrom(tokens, end, isPublished), sentenceFrom(tokens, end, isPublished)].find((k) => k >= 0);
  if (from !== undefined) return { token: from };
  const outside = outsideFrom(tokens, end, isPublished, before);
  if (outside >= 0) return { token: outside, to: end - 1 };
  const left = numbersBefore(tokens, end);
  // «Другої частини першої статті 5»: слово, якого не прочитано, стоїть просто перед елементом зі своїм номером.
  if (!left && ordinalValue(last) && elemName(tokens[end]?.t || '') && !NOT_ORDINAL_AFTER.test(tokens[end - 2]?.t || '')) return { token: elemName((tokens[end - 2]?.t || '').replace(/^[^\p{L}]+/u, '')) ? end - 2 : end - 1 };
  if (!left) return null;
  const { k } = left;
  if (k < 0) {
    const cut = before.match(/[;,]\s*$/u);
    if (!cut || (cut[0][0] === ',' && !cut[0].includes('\n'))) return null; // після коми — лише перенесений рядок
    // «– пункту 5;» — новий рядок — «– статті 7 …», «пункту 5; та статті 7 …» — інше посилання: перелік триває, лише коли далі стоїть номер.
    const first = tokens.slice(0, end).find((x) => !CONNECT.has(x.t.toLowerCase()));
    if (!first || !(first.num || oddNumber(stripEdge(first.t)) || LETTER_TOKEN.test(first.t))) return null;
    const text = before.slice(Math.max(0, cut.index - 300), cut.index);
    const { spaced, back } = spaceGlued(text);
    const above = [...spaced.matchAll(TOKEN_DOTTED)].map((m) => new Token(m[0], m.index, true));
    if (LETTER_TOKEN.test(above.at(-1)?.t || '')) above.at(-1).t += cut[0][0]; // «підпунктів в;» — літера, а не прийменник
    const list = above.length ? numbersBefore(above, above.length) : null;
    // «Пп. 1); 2) п. 3», «підпунктів 1);» — новий рядок — «2) пункту 3» — перелік; «1) … пунктом 3; 2) …», «1.2. …» — нумерація самого тексту.
    const elem = list && list.k >= 0 && list.k < above.length - 1 && !/[,;:)]$/u.test(above[list.k].t) && elemName(above[list.k].t);
    if (!elem) return null;
    const next = elemName(tokens[end]?.t || ''); // немає — далі вже сам акт
    const last = above.at(-1).t;
    const goesOn = listGoesOn(above[list.k].t, last, first.t, next ? { of: tokens[end + 1]?.t.replace(/[^\d]+$/u, '') } : { act: tokens[end]?.t || act });
    if (!goesOn || (NUM_PAREN.test(first.t) && !(NUM_PAREN.test(last) && (cut[0] === ';' || goesOn === 'list')))) return null;
    const published = (i) => PUBLISHED_BEFORE.test(spaced.slice(0, above[i].at));
    return !published(list.k) && (!next || elemRank(elem) < elemRank(next))
      ? { at: back(above[unreadStart(above, list.k, published)].at) - text.length - cut[0].length } : null;
  }
  if (!left.odd || /[,;:)]$/u.test(tokens[k].t) || isPublished(k)) return null;
  return { token: unreadStart(tokens, k, isPublished) };
}

const isRoman = (num) => /^[IVXL]+$/.test(num ?? '');

const SUP_NUM = /^(\d+)(?:[-‐](\d+)|([¹²³⁴⁵⁶⁷⁸⁹⁰]+))?$/u;
/** «41» → [41, 0], «41-2», «41²» → [41, 2]; інше — null. */
const supPair = (num) => {
  const m = String(num).match(SUP_NUM);
  return m && [Number(m[1]), Number(m[2] ?? [...(m[3] || '0')].map((c) => SUPERSCRIPT[c] ?? c).join(''))];
};
/** Номер числом чи словом: «5», «п'ятої», «двадцять першої» → число; інше — null. */
function wordNumber(num) {
  if (/^\d+$/.test(num)) return Number(num);
  const [tens, unit] = String(num).split(' ');
  return unit ? (/^двадцять$/iu.test(tens) ? 20 : 30) + ordinalValue(unit) : ordinalValue(num);
}

/**
 * Проміжок елементів a – b назви elem (#271): {list} — усі номери, які назвати можна вже з тексту («першої – третьої» → першої, 2, третьої), або один
 * запис «a – b», коли проміжні знає лише сам акт («а» – «в», 41-1 – 41-3, II – IV): його розгорне rangeRefs у structure.js. Не за зростанням чи різного
 * виду — {span}: «не перевірено». null — проміжок чисел чи номерів із крапкою, його розгортає elementsBefore.
 */
function rangeOf(elem, a, b) {
  const span = { span: `${a} – ${b}` };
  if (isDotted(a) || isDotted(b)) return null;
  const byAct = { list: [`${a} – ${b}`], dashed: true };
  if (/^«/u.test(a) && /^«/u.test(b)) return LIST_LETTERS.indexOf(b[1]) > LIST_LETTERS.indexOf(a[1]) ? byAct : span;
  if (isRoman(a) && isRoman(b)) {
    const [x, y] = [romanValue(a), romanValue(b)];
    if (!x || !(y > x)) return span;
    if (CONTAINER_ELEM.test(elem)) return byAct;
    return /^частин/iu.test(elem) ? { list: Array.from({ length: y - x + 1 }, (_, n) => String(x + n)) } : null;
  }
  const [x, y] = [wordNumber(a), wordNumber(b)];
  if (x && y) {
    if (y <= x) return span;
    if (/^\d/u.test(a) && /^\d/u.test(b)) return null;
    return { list: [a, ...Array.from({ length: Math.min(y - x - 1, MAX_EXPAND) }, (_, n) => String(x + n + 1)), b] };
  }
  const [p, q] = [supPair(a), supPair(b)];
  return p && q && (q[0] > p[0] || (q[0] === p[0] && q[1] > p[1])) ? byAct : span;
}

// ─── Порядкове слово перед назвою елемента (#271) ───────────────────────────
// «Другої частини статті 5» — те саме, що «частини другої статті 5». Слово має бути узгоджене з назвою: [назва, закінчення слова; для «першої і
// другої частин» — третім]. Не узгоджене («перших абзаців», «другої частин») — не читаємо, а кажемо (unreadFrom).
const FEM = '(?:частин|глав|книг)';
const MASC = '(?:(?:під)?(?:пункт|розділ)|абзац|параграф)';
const ORDINAL_CASE = [
  [`${FEM}а|стаття`, '[ая]'],
  [`${FEM}у|статтю`, '[ую]'],
  ['(?:частин|глав|книз)і', 'ій'],
  [`${FEM}ою|статтею`, 'ою'],
  [`${FEM}и`, 'ої', '[аяую]'],
  ['статті', '(?:ої|ій)', '[аяую]'],
  [`${FEM}|статей`, null, 'ої'],
  [`${FEM}ами|статтями`, null, 'ою'],
  [`${FEM}а[хм]|статтях|статтям`, null, 'ій'],
  [MASC, '[иі]й'],
  [`${MASC}[уа]`, 'о(?:го|му)'],
  [`${MASC}ом`, '[иі]м'],
  [`${MASC}і`, '(?:ому|[иі]м)'],
  [`${MASC}и`, null, '[иі]й'],
  [`${MASC}ів`, null, 'ого'],
  [`${MASC}ами`, null, '[иі]м'],
  [`${MASC}а[хм]`, null, 'ому'],
].map(([name, one, many]) => [new RegExp(`^(?:${name})$`, 'iu'), one && new RegExp(`${one}$`, 'iu'), many && new RegExp(`${many}$`, 'iu')]);

/** Чи узгоджені порядкові слова words із назвою елемента tok: «другої» — «частини», «першої», «другої» — «частин». */
function ordinalsFit(tok, words) {
  const abbr = abbrElem(tok, true);
  if (abbr) return words.every((w) => (/^(?:статт|частин|глав)/u.test(abbr) ? /(?:[аяую]|ої|ій|ою)$/iu : /(?:[иі]й|[иі]м|ого|ому)$/iu).test(w));
  const [, one, many] = ORDINAL_CASE.find(([name]) => name.test(stripEdge(tok))) || [];
  return [one, words.length > 1 && many].some((re) => re && words.every((w) => re.test(w)));
}

// Порядкові від 40: «сорок третього», «п'ятдесятий» — таких номерів сервер не читає.
const BIG_ORDINAL = /^(?:(?:сорок|(?:п['’ʼ]?ят|шіст|сім|вісім)десят|дев['’ʼ]?яност|сот)(?:о?в?(?:ий|ого|ому|им|а|ої|ій|у|ою))?|дев['’ʼ]?яносто|сто|двісті|триста|чотириста|(?:п['’ʼ]?ят|шіст|сім|вісім|дев['’ʼ]?ят)сот)$/iu;
// «Одну третю частину», «дві треті», «кожен третій абзац» — не номер.
const NOT_ORDINAL_AFTER = /^(?:одн|дв[аіо]|трьо|три$|кожн)/iu;

/** Ланцюжок перед назвою акта: «двадцять» і «першої» → один номер. */
function joinTens(chain) {
  for (let k = 0; k < chain.length - 1; k++) {
    const unit = chain[k].tens && chain[k + 1].num && ordinalValue(chain[k + 1].num);
    if (unit && unit < 10) chain.splice(k, 2, { num: `${chain[k].tens === 20 ? 'двадцять' : 'тридцять'} ${chain[k + 1].num}`, idx: chain[k].idx });
  }
}

/**
 * «Другої частини статті 5» → «частини другої статті 5»: переставляє в ланцюжку порядкові слова (і їхній перелік чи проміжок) після назви елемента, яка
 * свого номера не має. Де не видно, чиє це слово («другої частини першої статті Закону» — статті першої чи якоїсь статті), — лишає як є.
 */
function leadOrdinals(chain, tokens) {
  const word = (t) => (t?.num && ordinalValue(t.num.split(' ').pop()) ? t.num : null);
  for (let k = chain.length - 1; k > 0; k--) {
    const name = chain[k]?.elem && tokens[chain[k].idx].t;
    if (!name || /[,;:)]$/u.test(name) || !word(chain[k - 1]) || (chain[k + 1] && !chain[k + 1].elem && !chain[k + 1].conn && !chain[k + 1].prep)) continue;
    // «У першій частині Порядку» — буває й просто «на початку»: частина без статті — не елемент.
    if (/^частин/u.test(chain[k].elem) && !chain[k + 1]) continue;
    let from = k - 1;
    while ((chain[from - 1]?.conn || chain[from - 1]?.dash) && word(chain[from - 2]) && ordinalsFit(name, [word(chain[from - 2]), word(chain[k - 1])])) from -= 2;
    const run = () => chain.slice(from, k).map(word).filter(Boolean);
    const before = chain[from - 1];
    if (before?.elem && ordinalsFit(tokens[before.idx].t, run())) {
      // «Частини першої та другої частини статті 5» — обидві; «абзацу першого та другого пункту» — чи абзац другий, чи пункт другий. «Другого абзацу
      // третього пункту» — видно: абзац має своє слово.
      const own = word(chain[from - 2]) && ordinalsFit(tokens[before.idx].t, [word(chain[from - 2])]) && !chain[from - 3]?.elem;
      if (!own && (elemRank(before.elem) !== elemRank(chain[k].elem) || from === k - 1)) continue;
      if (!own) from = k - 1;
    }
    if (!ordinalsFit(name, run())) continue;
    // Перед словом — ще щось від номера: «сорок третьої», «одну третю», «2-ї та третьої», «2 та третьої», «речення першого».
    let at = chain[from].idx - 1;
    if (BIG_ORDINAL.test(tokens[at]?.t || '') || NOT_ORDINAL_AFTER.test(tokens[at]?.t || '')) continue;
    if (isSentenceAt(tokens, at) && /(?:ого|ому|[иі]м)$/iu.test(run()[0]) && !isNumberish(tokens, at - 1)) continue;
    while (at >= 0 && (CONNECT.has(tokens[at].t.toLowerCase()) || ANY_DASH.test(tokens[at].t))) at--;
    if ((at < chain[from].idx - 1 || /,$/u.test(tokens[at]?.t || '')) && isNumberish(tokens, at)) {
      let owner = at;
      while (owner >= 0 && !isElemAt(tokens, owner) && (isNumberish(tokens, owner) || CONNECT.has(tokens[owner].t.toLowerCase()) || ANY_DASH.test(tokens[owner].t))) owner--;
      if (owner < 0 || !isElemAt(tokens, owner)) continue;
    }
    const nums = chain.slice(from, k).map((t) => (t.num ? { ...t, num: t.num.toLowerCase() } : t));
    chain.splice(from, k - from + 1, { ...chain[k], idx: chain[from].idx }, ...nums);
  }
}

/** Чи tokens[k] — назва елемента з порядковим словом перед нею: «другого пункту», «першої і другої частин». */
const isOrdinalNamed = (tokens, k) => k > 0 && isElemAt(tokens, k) && !/[,;:)\]]$/u.test(tokens[k].t) && Boolean(ordinalValue(tokens[k - 1].t));
/** «Другого пункту Порядку …, затвердженого …»: чи елемент документа перед його назвою. «Другої частини Порядку» — ні (див. leadOrdinals). */
const isOrdinalElem = (tokens, k) => isOrdinalNamed(tokens, k) && !/^частин/iu.test(elemName(tokens[k].t));

// ─── «Пункту 2 у статті 5» (#271) ───────────────────────────────────────────
const IN_PREP = /^[ув]$/iu;
const LOCATIVE_ELEM = /^(?:(?:частин|глав|книз|статт)і|(?:(?:під)?(?:пункт|розділ)|абзац|параграф)(?:і|ах)|(?:частин|глав|книг)ах|статтях)$/iu;
const INSTRUMENTAL_ELEM = /(?:[оеє]м|[оеє]ю|[ая]ми)$/iu;
// «Відповідно до пункту 2 у статті 5 … слова замінюються»: пункт 2 — підстава (чи не іншого акта), а не місце зміни; «посилання на пункт 2 у статті 5» —
// про що сказано в статті 5. Перелік слів — із запасом: зайве лише просить звірити самому.
const GROUNDS_BEFORE = /(?<!\p{L})(?:відповідно|згідно|(?:виконанн|реалізаці|дотриманн|порушенн|(?:у|в)рахуванн)\p{L}*|(?:на\s+)?підстав[іи]|враховуючи|(?:не)?зважаючи|з\s+огляду|керуючись|всупереч|попри|внаслідок|у\s+зв['’ʼ]язку)(?:\s+\p{L}+){0,3}\s*$/iu;
const MENTION_BEFORE = /(?:посиланн|згадк|вказівк)\p{L}*\s+(?:на|про)\s*$/iu;

/**
 * «Пункту 2 у статті 5» → «пункту 2 статті 5»: прибирає з ланцюжка прийменник «у» («в») між номером дрібнішого елемента й більшим елементом у місцевому
 * відмінку. Де не видно, чи пункт 2 — зі статті 5 (підстава, орудний відмінок будь-якої назви: «підпунктом 1 пункту 2 у статті 5»), ланцюжок починається
 * після прийменника, а про решту скаже unreadFrom. lead(k) — текст перед tokens[k].
 */
function joinWithin(chain, tokens, lead) {
  for (let p = chain.length - 1; p >= 0; p--) {
    if (!chain[p].prep) continue;
    let own = p - 1;
    while (own >= 0 && !chain[own].elem && !chain[own].prep) own--;
    const [low, top] = [chain[own], chain[p + 1]];
    const above = top?.elem && tokens.slice(top.idx, (chain[p + 2]?.idx ?? top.idx) + 2).find((t) => elemName(t.t))?.t;
    const before = lead(chain[0].idx);
    const joined = low?.elem && own < p - 1 && above && chain[p + 2] && !chain[p + 2].elem && isLower(low.elem, top.elem)
      && (abbrElem(above, true) || LOCATIVE_ELEM.test(stripEdge(above)))
      && !chain.slice(0, p).some((t) => t.elem && !t.abbr && INSTRUMENTAL_ELEM.test(t.elem)) && !MENTION_BEFORE.test(before) && !GROUNDS_BEFORE.test(before);
    if (joined) chain.splice(p, 1);
    else {
      chain.splice(0, p + 1);
      return;
    }
  }
}

/** Ланцюжок перед назвою акта: проміжки — rangeOf. Лише для check_references. */
function joinRanges(chain) {
  let elem = '';
  for (let k = 0; k < chain.length; k++) {
    const t = chain[k];
    if (t.elem) elem = t.elem;
    if (t.range && t.range[0] > t.range[1]) chain[k] = { span: t.range.join(' – '), idx: t.idx };
    if (!t.num || !chain[k + 1]?.dash) continue;
    // «Частини першої – частини третьої»: риска між однаковими елементами — теж проміжок, але чи цілий, не видно.
    const again = chain[k + 2]?.elem && elemRank(chain[k + 2].elem) === elemRank(elem) && chain[k + 3]?.num;
    const next = again || chain[k + 2]?.num;
    const r = again ? { span: `${t.num} – ${again}` } : next && rangeOf(elem, t.num, next);
    if (r) chain.splice(k, again ? 4 : 3, { ...r, idx: t.idx });
  }
}

// Номер із крапкою: «42.2», «14.1.56», «42¹.2», «108-1.2.2». Дата («05.06.2014», «5.6.2014») і «01.02» — не номер елемента.
const SUP_PART = '(?:[-‐]\\d+|⁻?[¹²³⁴⁵⁶⁷⁸⁹⁰])*';
const DOTTED_NUM = new RegExp(`^[1-9]\\d{0,3}${SUP_PART}(?:\\.[1-9]\\d{0,3}${SUP_PART})+$`, 'u');
const PLAIN_NUM = new RegExp(`^\\d+${SUP_PART}(?:-[а-яієїґ])?$`, 'iu');
const DATE_NUM = /^\d{1,2}\.\d{1,2}\.(?:19|20)\d{2}$/;
const isDotted = (num) => DOTTED_NUM.test(num) && !DATE_NUM.test(num);
// Крапковими номерами нумерують пункти, підпункти й розділи; «статті 14.1», «частини 1.2» — описка чи 14¹.
const DOTTED_ELEM = /^(?:під)?(?:пункт|розділ)/iu;

/** «14¹.2» → «14-1.2»: один запис для порівняння. */
const dashSup = (num) => num.replace(/⁻?([¹²³⁴⁵⁶⁷⁸⁹⁰]+)/gu, (_, d) => `-${[...d].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join('')}`).replace(/‐/g, '-');

/** «42.2» і «42.4» (або «42.2» і «4») → [«42.2», «42.3», «42.4»]; різний початок чи не за зростанням — null. */
function dottedRange(from, to) {
  const [a, b] = [from, /^\d+$/.test(to) ? from.replace(/\d+$/u, to) : to].map((x) => x.match(/^(.+)\.(\d+)$/u));
  if (!a || !b || a[1] !== b[1] || !(Number(b[2]) > Number(a[2]))) return null;
  return Array.from({ length: Math.min(Number(b[2]) - Number(a[2]) + 1, MAX_EXPAND) }, (_, n) => `${a[1]}.${Number(a[2]) + n}`);
}

/** «3.4» більше за «2.1»: порівнюємо частини номерів зліва направо. */
function isAbove(b, a) {
  const [x, y] = [b, a].map((n) => dashSup(n).split('.').map((p) => parseInt(p, 10)));
  const k = x.findIndex((v, n) => v !== y[n]);
  return k >= 0 && x[k] > (y[k] ?? 0);
}

// «Підпункт 4.2-а» — мабуть, підпункт «а» пункту 4.2, а може, й номер із літерою: не перевіряємо, а просимо звірити (doubtOf).
const LETTER_NUM = /^([1-9]\d{0,3}(?:\.[1-9]\d{0,3})+)[-.]?([а-щьюяєіїґ])$/iu;

/**
 * Номер із крапкою ({num}) або проміжок: «42.2–42.4», «42.2-42.4», «14¹.1-14¹.2», «14.1.2–5» → {list}; не вдалося розгорнути («2.1–3.4») → {span}.
 * «57.1-1.2» — номер із маленькою цифрою: проміжок лише за зростанням. «14 .1» — крапку відірвав PDF. Дати — ні те, ні те.
 */
function dottedToken(t) {
  const s = t.replace(/ /g, '').replace(/\.$/u, '');
  if (LETTER_NUM.test(s)) return { num: s };
  if (s.split(/[-‐–—]/u).some((x) => DATE_NUM.test(x))) return null;
  for (const m of s.matchAll(/[-‐–—]/gu)) {
    const [a, b] = [s.slice(0, m.index), s.slice(m.index + 1)];
    const dash = /[–—]/u.test(m[0]);
    if (!isDotted(a) || !(isDotted(b) || (dash && /^\d+$/.test(b)))) continue;
    const list = dottedRange(a, b);
    if (list) return { list };
    if (dash || isAbove(b, a)) return { span: s };
  }
  if (isDotted(s)) return { num: s };
  return isDotted(s.replace(/[–—]/gu, '-')) ? { span: s } : null;
}

/** Чи номер із крапкою стоїть у цьому елементі: «42.2» — у статті 42 і пункті 42, «3.1» — у розділі III. */
function within(dotted, num) {
  const n = /^\d/.test(num) ? dashSup(num) : romanValue(num);
  return Boolean(n) && dashSup(dotted).startsWith(`${n}.`);
}

/** Номер елемента в слові або null; dotted — читати й номери з крапкою (лише для check_references). */
function numToken(tok, dotted = false) {
  const t = stripEdge(tok);
  if (dotted && /[\d¹²³⁴⁵⁶⁷⁸⁹⁰] *\.\d/u.test(t)) return dottedToken(t);
  if (PLAIN_NUM.test(t) && (dotted || !/\d⁻/u.test(t))) return { num: t }; // «5⁻¹» — теж лише для check_references
  if (/^\d+[–—]\d+$/.test(t)) {
    const [a, b] = t.split(/[–—]/).map(Number);
    return { range: [a, b] };
  }
  if (/^[IVXLCІХ]+$/.test(t)) return { num: t.replace(/І/g, 'I').replace(/Х/g, 'X') };
  const q = t.match(/^[«"„“]([\p{L}](?:-\d+)?)[»"“”]$/u);
  if (q) return { num: `«${q[1].toLowerCase()}»` };
  if (/^[а-щьюяєіїґ]\)$/u.test(tok.replace(/[,;]$/, ''))) return { num: `«${tok[0]}»` };
  if (/^(двадцять|тридцять)$/i.test(t)) return { tens: t.toLowerCase() === 'двадцять' ? 20 : 30 };
  if (ordinalValue(t)) return { num: t };
  return null;
}

// ─── Перелік актів перед «…, затвердженого постановою» (#184) ──────────────
// «частини шостої статті 8 Закону України «…» та Порядку передачі …, затвердженого постановою …»: елемент стоїть перед назвою
// закону і належить лише йому; постановою затверджено Порядок, а його назва — від «Порядку» до «затвердженого».

// Акт, який не затверджують, а приймають: елемент перед його назвою — його. Кодекси розпізнає перелік документів (acts): «Кодекс
// системи передачі, затверджений постановою …» — затверджений документ.
const ACT_WORD = /^(?:закон(?:у|ом|і|а|ів|ами|ах)?|конституці\p{L}*|указ(?:у|ом|і|а|ів)?|декрет\p{L}*|постанов\p{L}*|наказ(?:у|ом|і|ів)?|розпорядженн\p{L}*|рішенн\p{L}*|конвенці\p{L}*|ЗУ)$/iu;
// Міжнародний договір: постановою буває затверджений («Угоди …, затвердженої постановою …»), але в переліку («статті 56 Угоди про
// асоціацію … та Порядку …, затвердженого постановою …») — інший акт.
const TREATY_WORD = /^(?:угод|договор|договір|протокол|меморандум)\p{L}*$/iu;
const KMU_REGULATION_NAME = /^Регламент\p{L}*\s+(?:Кабінету\s+Міністрів(?:\s+України)?|КМУ|Кабміну)(?![\p{L}\d])/u;
// «Пункту 5 Прикінцевих та перехідних положень Закону України …» — частина закону, а не затверджений документ.
const LAW_PART = /^(?:прикінцев|перехідн)\p{L}*$/iu;
// Слово, з якого починається назва затвердженого документа, і те саме слово після прикметника («Типового положення», «Ліцензійних
// умов», «Державних будівельних норм»).
const DOC_LEAD = /^(?:порядк|порядок|положенн|правил|інструкці|перелік|статут|регламент|методик|вимог|умов|норм|форм)\p{L}*$/iu;
const DOC_ADJ = /^\p{L}[\p{L}'’ʼ-]+(?:ий|ій|ого|ому|им|ої|ою|их|ими|[внскт](?:а|е|і|у))$/u;
const IN_NAME = /^(?:передбачен|визначен|встановлен|установлен|зазначен|вказан)(?:ий|ого|ому|им|ої|ою|их|ими|ій|а|е|і|у)$|^(?:реалізаці|виконанн|застосуванн|дотриманн)\p{L}+$/iu;
const LIST_WORD = new Set(['і', 'та', 'й', 'або', 'чи', 'також']);
const LIST_PREP = /^(?:до|з|із|зі|у|в|на|за)$/iu;
const CHANGES_WORD = /^Змін(?:и|ам|ами|ах)?$/u;

/** Чи tokens[k] — номер елемента. Номер із крапкою — лише після назви елемента («пунктів 3.1 і 3.2»): «смугою 3.5 ГГц», «КВЕД 84.11» — ні. */
function isElemNum(tokens, k) {
  if (!tokens[k]?.num || numToken(tokens[k].t)) return Boolean(tokens[k]?.num);
  let j = k - 1;
  while (j >= 0 && (tokens[j].num || CONNECT.has(tokens[j].t.toLowerCase()) || RANGE_DASH.test(tokens[j].t))) j--;
  const t = tokens[j]?.t || '';
  return ELEM_RE.test(stripEdge(t)) || Boolean(abbrElem(t, true));
}

/** Чи стоїть символ at рядка в лапках (назва закону з вкладеними лапками розпадається на слова). */
function inQuotes(s, at) {
  let depth = 0;
  for (let k = 0; k < at; k++) if (isQuote(s[k])) depth = Math.max(0, depth + (quoteOpens(s, k) ? 1 : -1));
  return depth > 0;
}

/** Чи починається з tokens[k] назва затвердженого документа: «Порядку …», «Плану …», «Типового положення …». */
function startsDoc(tokens, k, pre) {
  const w = stripEdge(tokens[k].t);
  if (!/^\p{Lu}/u.test(w)) return false;
  let ok = DOC_LEAD.test(w) || DOC_WORD_CAP.test(w);
  for (let j = k + 1; !ok && j <= k + 2 && j < tokens.length && DOC_ADJ.test(tokens[j - 1].t); j++) ok = /^\p{Ll}/u.test(tokens[j].t) && DOC_LEAD.test(stripEdge(tokens[j].t));
  return ok && !inQuotes(pre, tokens[k].at);
}

/**
 * «Порядку реалізації статті 5-1 Закону України «…», затвердженого …», «…, передбачених у пункті 1 частини першої статті 4 Закону України
 * «…», затвердженого …» — закон (tokens[k]) стоїть у назві документа. Лише коли між назвою закону й «затвердженого» (tokens[i]) більше
 * нічого немає: «пунктом 4 Положення … виконання статті 5 Закону України «…» та заходів, затверджених …» — закон окремо.
 */
function actInName(tokens, k, i, pre, endsAct) {
  const end = tokens.findIndex((x, n) => n >= k && n < i && endsAct(x.at + x.t.replace(/[,;]+$/u, '').length));
  if (end >= 0 ? end !== i - 1 : !tokens.slice(k + 1, i).every((x) => /^[«„“"]/u.test(x.t) || /^України,?$/u.test(x.t) || inQuotes(pre, x.at))) return false;
  let j = k - 1;
  while (j >= 0 && (tokens[j].num || ELEM_RE.test(stripEdge(tokens[j].t)) || (CONNECT.has(tokens[j].t.toLowerCase()) && tokens[j - 1]?.num))) j--;
  if (/^(?:у|в)$/iu.test(tokens[j]?.t || '')) j--;
  return IN_NAME.test(tokens[j]?.t || '') && !/^на$/iu.test(tokens[j - 1]?.t || '');
}

// «Пунктом 9 Порядку визначено, що … відповідно до особливостей …, затверджених постановою …»: присудок закінчив назву, тож постановою
// затверджено не цей Порядок. У підрядній частині («місцевостей, де введено …», «робіт, які не потребують …») присудок — частина назви.
const PREDICATE = /^(?:\p{L}[\p{L}'’ʼ]*(?:(?:[ая]н|ен|[яиу]т)о|[аюяу]є|[аюяуиї]ть|[еєиюуая]ться)|є|діє|діють|може|повин(?:ен|н[аоі])|необхідно|потрібно|доцільно|бажано|варто|слід|треба|можна|неможливо)$/iu;
// «П’ять», «ртуть» — не дієслова, хоч закінчення те саме.
const NOT_VERB = /^(?:п['’ʼ]?ять|дев['’ʼ]?ять|десять|\p{L}+дцять|ртуть|суть|путь|лють|мить|нить)$/iu;
const RELATIVE = /^(?:(?:як|котр)(?:ий|а|е|і|ого|ої|ому|ій|их|им|ими|у|ою)|що|щоб|якщо|де|куди|звідки|коли|поки|доки|хто|чи[йяєї])$/iu;
// «Пункту 2 Порядку, якщо громада не подала заявку, застосовуються правила …»: після «Порядку,» — уже не назва.
const CLAUSE_START = /^(?:якщо|щоб|коли|поки|доки|оскільки|бо)$/iu;
// «Пункту 2 Порядку, що …, правила …, затверджені постановою»: затверджено не «Порядку», а щось у множині чи іншому відмінку.
const NOT_OF_DOC = /^затверджен(?:і|ими|ою|а|е)$/iu;
// «Положення про …, яке було затверджене», «Правил …, що затверджені»: рід і число ті самі — затверджено саме цей документ.
const PLURAL_DOC = (doc) => !/(?:у|ю|нн[яюі]|ії|и)$/iu.test(doc);
const AGREES = { е: (doc) => /нн[яюі]$/iu.test(doc), а: (doc) => /(?:ії|и)$/iu.test(doc), і: PLURAL_DOC };
// «Керуються правилами», «Положенням та Інструкцією», «вихідними даними», «ДБН», «„Нормами …“» — документ, який міг би бути затверджений.
const INSTRUMENT = /(?:(?:[ая]|ь)ми|[оеєя]м|[оеє]ю)$|^даними$|^[«„“"]/iu;
/** «Затверджен…» (tokens[to]) після підрядної частини, що почалася з tokens[j], — не про документ tokens[from]. */
function approvesOther(tokens, from, j, to) {
  const part = stripEdge(tokens[to].t);
  if (!NOT_OF_DOC.test(part)) return false;
  // «Пункту 2 Змін до Правил …, які затверджені …»: пункт — Змін, а не Правил.
  if (/^до$/iu.test(tokens[from - 1]?.t || '') && /^змін\p{L}*$/iu.test(tokens[from - 2]?.t || '')) return true;
  // «Типового положення», «Типової інструкції» — рід за іменником.
  const word = stripEdge(tokens[from].t);
  const doc = /(?:ого|ої|их)$/iu.test(word) ? stripEdge(tokens[from + 1].t) : word;
  if (tokens.slice(j + 1, to).every((x) => /^(?:бул[аои]|раніше|вже|уже)$/iu.test(x.t))) return !AGREES[part.slice(-1).toLowerCase()]?.(doc);
  // «Вимог …, за якими …, затвердженими постановою»: документ у множині, а іншого, що могли б затвердити, у реченні немає.
  const other = (x) => INSTRUMENT.test(x.t) || INSTRUMENT.test(stripEdge(x.t)) || /^\p{Lu}{2,}$/u.test(stripEdge(x.t));
  return !/ими$/iu.test(part) || !PLURAL_DOC(doc) || tokens.slice(from + 1, to).some(other);
}
// «Централізовано закуплених», «автоматизовано зібраної»: слово на «-но» перед дієприкметником у родовому — прислівник, а не присудок
// («визначено його обов'язки», «не передбачено встановлених вимог» — присудок).
const adverb = (tokens, j) => /[нт]о$/iu.test(tokens[j].t) && !/^не$/iu.test(tokens[j - 1]?.t || '') && /^\p{Ll}+(?:[аеєя]н|[уия]т)(?:их|ого|ої)$/u.test(tokens[j + 1]?.t || '');
function hasPredicate(tokens, from, to) {
  if (/,$/u.test(tokens[from].t) && CLAUSE_START.test(stripEdge(tokens[from + 1].t))) return true;
  for (let j = from + 1; j < to; j++) {
    const w = stripEdge(tokens[j].t);
    if (RELATIVE.test(w)) return approvesOther(tokens, from, j, to);
    if (PREDICATE.test(w) && !NOT_VERB.test(w) && !adverb(tokens, j)) return true;
  }
  return false;
}

/** Чи стоїть tokens[k] після коми чи сполучника переліку («… та Порядку», «…, Порядку», «… та до Порядку»). */
function afterListMark(tokens, k) {
  const mark = (j) => j >= 0 && (/,$/u.test(tokens[j].t) || LIST_WORD.has(tokens[j].t.toLowerCase()));
  return mark(k - 1) || (k > 0 && LIST_PREP.test(tokens[k - 1].t) && mark(k - 2));
}

/**
 * Чи затверджено лише один документ — останній перед «затвердженого»: однина дієприкметника. «Затвердженим» — ще й давальний множини:
 * «пункту 5 Порядку та Правилам …, затвердженим …» — кілька.
 */
function approvedOne(participle, lead) {
  if (!APPROVED_ONE_RE.test(participle)) return false;
  return !(/им$/iu.test(participle) && /[ая]м$/iu.test(lead) && !/^положенн/iu.test(lead));
}

/** Назва документа з tokens[from, to) без сполучника, прийменника й коми в кінці. */
function docNameOf(tokens, from, to) {
  let end = to;
  while (end > from + 1 && (LIST_WORD.has(tokens[end - 1].t.toLowerCase()) || LIST_PREP.test(tokens[end - 1].t) || tokens[end - 1].t === ',')) end--;
  return tokens.slice(from, end).map((x) => x.t).join(' ').replace(/[,\s]+$/u, '');
}

// Джерело публікації: «(Офіційний вісник України, 2023 р., № 41, ст. 2204)» — «ст.» тут не стаття акта. Початок дужки може бути в
// попередньому реченні («…, ст. 878; 2025 р., № 99, ст. 6925)»), тож дивимося лише на «№ …, ст. …)».
const PUBLISHED_AT = /№\s*[\d–—-]+(?:\s*\([^()]*\))?\s*,\s*ст\.\s*\d+$/iu;
// Кінець назви чи реквізитів акта перед дужкою: «Закону України «…» (», «постанови … № 5 (», «… від 1 січня 2020 р. (», «Кодексу України (».
const ACT_END = /(?:[»”"]|(?:№|(?<!\p{L})N)\s*[\p{L}\d/-]+|\d{4}\s*(?:р\.|року)|(?<!\p{L})(?:України|КМУ|Закону|Кодексу|Конституції))\s*$/u;

/**
 * Чи закриває токен дужку з елементом іншого акта: «Закону України «…» (стаття 8), Порядку …» — «стаття 8» належить закону перед
 * дужкою. Лише коли перед дужкою справді акт: «пункту 5 (абзац другий) Порядку …», «§33 (пункт 5), §34 Регламенту …», «документи
 * (підпункти 1) і 2) пункту 3 Порядку …)» — елементи того самого акта.
 */
function closesOtherAct(tokens, i, pre, endsAct) {
  const m = tokens[i].t.match(/[)\]][,;]*$/u);
  if (!m) return false;
  const end = tokens[i].at + m.index;
  if (PUBLISHED_AT.test(pre.slice(0, end))) return true;
  if (!/,$/u.test(tokens[i].t) && !CONNECT.has(tokens[i + 1]?.t.toLowerCase())) return false;
  let depth = 0;
  for (let k = end - 1; k >= 0; k--) {
    if (pre[k] === ')') depth++;
    else if (pre[k] === '(' && depth-- === 0) {
      const p = tokens.findIndex((x) => x.at + x.t.length > k) - 1;
      if (p < 0 || markerGoesOn(tokens, i)) return false;
      // «Підпункту «а» (абзац другий)», «пункту 5 (…)» — перед дужкою номер елемента, а не акт («№ 5 (…)» — акт).
      if (tokens[p].num && !/^(?:№|N)$/u.test(tokens[p - 1]?.t || '')) return false;
      const before = pre.slice(0, k).trimEnd();
      return ACT_END.test(before) || ALIAS_ABBR.test(stripEdge(tokens[p].t)) || Boolean(endsAct?.(before.length));
    }
  }
  return false;
}

/** «Підпункти 1) і 2) пункту 3», «підпункти а), б) пункту 3» — дужка після номера, а не кінець дужок: далі ще один такий номер. */
function markerGoesOn(tokens, i) {
  let k = i + 1;
  while (k < tokens.length && CONNECT.has(tokens[k].t.toLowerCase())) k++;
  return /^(?:\d{1,3}|\p{L})\)[,;]?$/u.test(tokens[k]?.t || '');
}

/**
 * Ланцюжок елементів, що стоїть безпосередньо перед назвою акта: «пункту 3 частини першої статті 23», «статей 5 і 7»,
 * «пункту 14 Порядку …, затвердженого». Повертає посилання для locate (по одному на кожен елемент переліку).
 */
/**
 * Назва затвердженого документа перед «…, затвердженим постановою» у визначенні скорочення: «Положенням про Міністерство …,
 * затвердженим постановою … № 1029 (далі – Положення)» → «Положенням про Міністерство …». Від слова, яким починається
 * скорочення (з великої літери), до «затвердж…». Не знайшли — null.
 */
function approvedName(text, actStart, alias) {
  const before = text.slice(Math.max(0, actStart - 400), actStart);
  const ap = before.match(/,?\s*затверджен\p{L}*\s*$/u);
  if (!ap) return null;
  const head = before.slice(0, ap.index);
  const key = String(alias).slice(0, 5).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const last = [...head.matchAll(new RegExp(`(?<![\\p{L}])${key}\\p{L}*`, 'gu'))].pop();
  return last ? head.slice(last.index).replace(/\s+/g, ' ').trim() : null;
}

const APPROVED_AT_END = /затверджен\p{L}*\s*$/iu;

/** Назва документа перед «(далі – Порядок 9427)», у якій стоїть згаданий закон m: «Порядку … вимог Закону України «…»»; не знайшли — null. */
function aliasedName(text, m, alias) {
  // Лише те саме речення: «Порядок» із попереднього — інший документ. Крапка скорочення («у м. Києві», «р. №») речення не закінчує.
  const from = Math.max(0, m.start - 400, ...[...text.slice(0, m.start).matchAll(/\n|(?<!(?<![\p{L}])\p{L}{1,2})[.;]\s+(?=\p{Lu})/gu)].slice(-1).map((x) => x.index + x[0].length));
  const key = alias.split(/\s+/u)[0].slice(0, 5).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // З малої літери — лише коли з великої немає: «Положення …, розроблене на виконання положень Закону …».
  const find = (flags) => [...text.slice(from, m.start).matchAll(new RegExp(`(?<![\\p{L}])${key}\\p{L}*`, flags))].pop();
  const last = find('gu') || find('giu');
  return last ? text.slice(from + last.index, m.end).replace(/\s+/g, ' ').trim() : null;
}

/**
 * Те саме, коли перед назвою стоїть елемент і вона вже частина згадки: «пунктом 4 Порядку передачі …, затвердженого постановою …
 * (далі – Порядок)» → «Порядку передачі …», якщо скорочення — слово з її початку. Інакше — null.
 */
function namedInMention(m, alias) {
  const lead = String(alias).split(/\s+/u)[0];
  return m.elementsDoc?.split(/\s+/u).slice(0, 3).some((w) => sameWord(w.toLowerCase(), lead.toLowerCase())) ? m.elementsDoc : null;
}

export function elementsBefore(text, pos, { limit = MAX_REFS, annexes = false, acts = null, unsure = false } = {}) {
  const none = { refs: [], raw: '', start: null };
  const from = Math.max(0, pos - 500);
  let pre = text.slice(from, pos);
  let preStart = from;
  // Лише в межах речення: після останнього «;», переходу рядка чи крапки перед великою літерою.
  // «Пункт 3 розд. IV Порядку» — крапка скорочення, а не кінець речення.
  const dot = [...pre.matchAll(/\.\s+(?=\p{Lu})/gu)].filter((m) => !unsure || ![ABBR_ROMAN, ABBR_CAPITAL].some((re) => re.test(pre.slice(Math.max(0, m.index - 8), m.index + 14)))).pop();
  const actWord = text.slice(pos, pos + 40).match(/^\p{L}+/u)?.[0] || 'акт';
  if (unsure && pre.includes(';')) pre = joinLists(pre, () => text.slice(0, from));
  const cut = Math.max(pre.lastIndexOf('\n'), pre.lastIndexOf(';'), dot ? dot.index : -1);
  const beforeCut = pre.slice(0, cut + 1);
  if (cut >= 0) {
    pre = pre.slice(cut + 1);
    preStart += cut + 1;
  }
  // Далі pre — із пробілами; позиції в тексті — через posOf.
  const glued = unsure ? spaceGlued(pre) : null;
  if (glued) pre = glued.spaced;
  const posOf = (at) => preStart + (glued ? glued.back(at) : at);
  const tokens = [...pre.matchAll(unsure ? TOKEN_DOTTED : /[«„“"][^«»„“”"\n]{1,200}[»“”"][,]?|\S+/g)].map((m) => new Token(m[0], m.index, unsure));
  const startsAct = (token) => Boolean(acts?.startsAt(posOf(token.at)));
  const endsAct = (at) => Boolean(acts?.endsAt(posOf(at)));
  // Непрочитана частина посилання перед tokens[end] — {unread: «п. 2а»} або нічого.
  const unreadOf = (end) => {
    const u = unsure && end > 0 ? unreadFrom(tokens, end, beforeCut, actWord) : null;
    if (!u) return {};
    const upTo = tokens[(u.to ?? end) - 1];
    const to = posOf(upTo.at + upTo.t.length);
    return { unread: text.slice(u.token === undefined ? preStart + u.at : posOf(tokens[u.token].at), to).replace(/^(?:[(\[]+|[«"“„{]+(?=\p{L}{3})|\d+\.(?=\p{L}))|[\s,;]+$/gu, '').replace(/\s+/gu, ' ') };
  };
  let i = tokens.length - 1;
  // Анафора між елементом і видом акта («статті 23 зазначеного Закону»).
  if (i >= 0 && ANAPHOR_WORDS.has(tokens[i].t.toLowerCase())) i--;
  let attachment = null;
  let docName = null;
  let docUnsure = false;
  let docFull = null;
  if (i >= 0 && APPROVED_RE.test(stripEdge(tokens[i].t))) {
    // «… пункту 14 Порядку ведення Реєстру, затвердженого постановою …», «пункту 26⁵ Обов’язкових вимог до …, затверджених …»:
    // назва затвердженого документа починається зі слова з великої літери одразу після номера елемента.
    let nameStart = -1;
    let inner = -1; // закон усередині назви документа
    const named = []; // назви документів перед «затвердженого», від найближчої
    let loose = null; // «Пунктом 9 Порядку визначено, що …»: елемент документа, якого тут не названо повністю
    for (let k = i - 1; k >= Math.max(0, i - 40); k--) {
      // Інше «затверджених …» між назвою й цим актом — то вже чужий документ («пункт 7 Змін, затверджених цією
      // постановою, … до додатка 1 до Положення, затвердженого постановою …»): його елементи до цього акта не належать.
      // Лише дієприкметник («затверджених», «затвердженого»), не іменник у назві («Порядку затвердження …»).
      // Повтор слова поруч («затвердженому затвердженого») — описка, а не інший документ.
      if (k < i - 1 && APPROVED_PART_RE.test(stripEdge(tokens[k].t))) break;
      if (startsDoc(tokens, k, pre)) {
        if (hasPredicate(tokens, k, i)) {
          const word = stripEdge(tokens[k].t);
          const own = (tokens[k - 1]?.num || (unsure && isOrdinalElem(tokens, k - 1))) && !closesOtherAct(tokens, k - 1, pre, endsAct) ? elementsBefore(text, posOf(tokens[k].at), { limit, annexes, acts, unsure }) : none;
          if (own.refs.length) loose = { ...own, refs: own.refs.map((r) => `${r} ${word}`), word, end: posOf(tokens[k].at) + tokens[k].t.indexOf(word) + word.length };
          break;
        }
        named.push(k);
      }
      if (k > 0 && /^\p{Lu}/u.test(tokens[k].t) && (isElemNum(tokens, k - 1) || /^§\d/u.test(tokens[k - 1].t) || (unsure && isOrdinalElem(tokens, k - 1))) && !ELEM_RE.test(stripEdge(tokens[k].t))) {
        // «(…, ст. 2204), Порядку …», «Закону … (стаття 8), Порядку …» — номер не цього документа: його згадано цілком.
        if (closesOtherAct(tokens, k - 1, pre, endsAct)) break;
        // «Пункту 3 Порядку реалізації статті 5-1 Закону України «…», затвердженого …»: закон — усередині назви Порядку, шукаємо далі.
        if (!named.length && inner < 0 && (ACT_WORD.test(stripEdge(tokens[k].t)) || startsAct(tokens[k])) && actInName(tokens, k, i, pre, endsAct)) {
          inner = k;
          continue;
        }
        if (inner < 0 || named.includes(k)) nameStart = k;
        break;
      }
    }
    // Документа зі своїм елементом перед таким законом немає — елемент закону, як і раніше, до цього акта не належить.
    if (nameStart < 0 && inner >= 0 && !named.length) nameStart = inner;
    // Документи переліку після першої назви: «… Закону …, Порядку … та Положення …». «Змін до Порядку А та Положення Б,
    // затверджених …» — один документ (Зміни).
    const listed = [];
    const one = approvedOne(stripEdge(tokens[i].t), stripEdge(tokens[named[0]]?.t || ''));
    if (nameStart >= 0 && (one || !CHANGES_WORD.test(tokens[nameStart].t))) {
      for (let k = nameStart + 1; k < i; k++) if (afterListMark(tokens, k) && startsDoc(tokens, k, pre)) listed.push(k);
    }
    // Елемент — акта, перед назвою якого стоїть. Закон, кодекс, указ — не затверджений документ, а інший акт переліку; так само
    // скорочення («статті 5 ПКУ та Правил …, затверджених …», «пункту 5 Порядку та Положення про …, затвердженого …»).
    const first = nameStart >= 0 && stripEdge(tokens[nameStart].t);
    const shortName = listed.length > 0 && docNameOf(tokens, nameStart, listed[0]) === first && (one || /^кодекс/iu.test(first) || ALIAS_ABBR.test(first));
    const lawPart = nameStart >= 0 && LAW_PART.test(first)
      && tokens.slice(nameStart + 1, listed[0] ?? i).some((x) => (ACT_WORD.test(stripEdge(x.t)) || startsAct(x)) && !inQuotes(pre, x.at));
    const treaty = listed.length > 0 && (TREATY_WORD.test(first) || KMU_REGULATION_NAME.test(pre.slice(tokens[nameStart].at)));
    const foreign = nameStart >= 0 && (ACT_WORD.test(first) || startsAct(tokens[nameStart]) || shortName || treaty || lawPart);
    if (nameStart < 0 || foreign) {
      // Документ згадано цілком, без елемента: його назва — щоб назвати його у звіті.
      const own = nameStart >= 0 ? (one ? listed.slice(-1) : [...listed]) : [];
      if (!own.length && named.length) {
        own.push(named[0]);
        // «Порядку … та Положення …, затверджених …» — обидва; «Змін до Порядку … та Положення …» — самі Зміни.
        for (let n = 1; !one && n < named.length && (afterListMark(tokens, own[0]) || CHANGES_WORD.test(tokens[named[n]].t)); n++) {
          if (CHANGES_WORD.test(tokens[named[n]].t)) own.length = 0;
          own.unshift(named[n]);
        }
      }
      const docs = own.map((k, n) => docNameOf(tokens, k, own[n + 1] ?? i));
      if (!docs.length) return loose ? { ...none, loose } : none;
      // «Порядку моніторингу виконання Стратегії та Плану заходів, затвердженого …» — може бути й одна назва: від найдовшої.
      const full = named.length > 1 ? named.map((k) => docNameOf(tokens, k, i)).reverse() : null;
      return { ...none, approvedDocs: docs, ...(full && { approvedFull: full }), ...(loose && { loose }), ...unreadOf(own[0]) };
    }
    // «Пункту 5 Порядку … та Положення …, затверджених …» — елемент першого документа: шукаємо за його назвою, а не за всім переліком.
    const nameEnd = listed[0] ?? i;
    for (let k = nameStart; k < nameEnd; k++) {
      const w = stripEdge(tokens[k].t);
      if (ATTACH_RE.test(w.charAt(0).toUpperCase() + w.slice(1))) {
        attachment = w;
        break;
      }
    }
    // Без відомого слова («Порядку», «Положення», «вимог»…) — перше слово назви; locate тоді шукає спершу в постанові,
    // далі в затверджених документах.
    if (!attachment) attachment = stripEdge(tokens[nameStart].t);
    // Повна назва — щоб серед кількох затверджених документів («Положення про Міністерство …» і ще одне «Положення …»)
    // знайти саме цей (locate, title).
    docName = docNameOf(tokens, nameStart, nameEnd);
    // «Пункту 5 Порядку … та Положення …, затвердженого …» (однина): чи затвердив цей акт і Порядок, видно лише з його тексту.
    docUnsure = one && listed.length > 0;
    // «… Порядку моніторингу виконання Стратегії та Плану заходів, затвердженого …» — може бути й одна назва: check_references звіряє
    // спершу її.
    if (listed.length) docFull = docNameOf(tokens, nameStart, i);
    i = nameStart - 1;
  }
  // «… статті 3 і додатка до Закону», «пункту 2 додатка 1 до постанови»: «до» обривало ланцюжок, і елементи мовчки випадали.
  // Додаток за номером у посиланні locate не шукає: сам додаток (annex) і елементи всередині нього — «не перевірено», а
  // елементи перед «і додатка» — самого акта, їх перевіряємо.
  let annex = null;
  let inAnnex = false;
  if (annexes && !attachment && i >= 1 && stripEdge(tokens[i].t).toLowerCase() === 'до') {
    let k = i - 1;
    const num = /^\d+(?:-\d+)?$/u.test(stripEdge(tokens[k].t)) ? stripEdge(tokens[k--].t) : null;
    if (k >= 0 && tokens[k].t === '№') k--;
    if (k >= 0 && /^додатк\p{L}*$/iu.test(stripEdge(tokens[k].t))) {
      annex = { raw: `${stripEdge(tokens[k].t).toLowerCase()}${num ? ` ${num}` : ''}`, at: posOf(tokens[k].at) };
      i = k - 1;
      if (i >= 0 && CONNECT.has(tokens[i].t.toLowerCase())) i--;
      else if (i >= 0 && !/,$/u.test(tokens[i].t)) inAnnex = true;
    }
  }
  const last = i;
  // Ланцюжок справа наліво: номери, сполучники, назви елементів; назви розділів у лапках пропускаємо.
  const chain = [];
  for (; i >= 0; i--) {
    if (closesOtherAct(tokens, i, pre, endsAct)) break;
    const tok = tokens[i].t;
    const low = tok.toLowerCase();
    const bare = stripEdge(tok);
    const abbr = abbrElem(tok, unsure);
    const { num } = tokens[i];
    const glued = bare.match(/^§(\d.*)$/u); // «§33» (Регламент Кабінету Міністрів)
    const gluedNum = glued && numToken(glued[1], unsure);
    if (gluedNum) chain.unshift({ elem: ELEM_ABBR['§'], idx: i }, { ...gluedNum, idx: i });
    else if (abbr || ELEM_RE.test(bare)) chain.unshift({ elem: abbr || bare.toLowerCase().replace(/^стате\p{L}*/u, 'статті'), plural: abbr ? PLURAL_ABBR.has(bare.toLowerCase()) : PLURAL_ELEM.test(bare) || (unsure && PLURAL_NAME.test(bare)), abbr: Boolean(abbr), either: bare.toLowerCase() === EITHER_ABBR, idx: i });
    else if (num) {
      // «§ 33, § 37», «пунктів 2, 3»: кома при номері — роздільник переліку, як окреме «,».
      if (/[,;]$/u.test(tok)) chain.unshift({ conn: true, idx: i });
      chain.unshift({ ...num, idx: i });
    }
    else if (CONNECT.has(low.replace(/,$/, '')) || tok === ',') chain.unshift({ conn: true, idx: i });
    else if ((unsure ? ANY_DASH : RANGE_DASH).test(tok)) chain.unshift({ dash: true, hyphen: unsure && tok === '-', idx: i });
    else if (/^[«„“"].{2,}[»“”"],?$/u.test(tok) && i > 0 && tokens[i - 1].num) continue;
    else if (unsure && isBareLetter(tokens, i, chain[0])) {
      if (/,$/u.test(tok)) chain.unshift({ conn: true, idx: i });
      chain.unshift({ num: `«${tok[0]}»`, idx: i });
    }
    else if (unsure && IN_PREP.test(tok) && chain.length && !chain[0].conn && !chain[0].prep && (((tokens[i - 1]?.num || (i > 0 && isBareLetter(tokens, i - 1, { prep: true }))) && ownNumber(tokens, i - 1, beforeCut) === 'own') || isOrdinalNamed(tokens, i - 1))) chain.unshift({ prep: true, idx: i });
    else break;
  }
  if (unsure) {
    joinTens(chain);
    leadOrdinals(chain, tokens);
    joinWithin(chain, tokens, (k) => pre.slice(0, tokens[k].at));
  }
  while (chain.length && !chain[0].elem) chain.shift();
  if (unsure) joinRanges(chain);
  const unread = unreadOf(last + 1);
  const annexOnly = annex ? { refs: [], raw: annex.raw, start: annex.at, annex: annex.raw } : { ...none, ...(unread.unread || !chain.length ? unread : unreadOf(chain[0].idx)) };
  if (!chain.length) return annexOnly;
  // Групи: назва елемента + номери (перелік, діапазон). Сполучник перед назвою елемента («§ 33, § 37», «пункту 3 та пункту 5»,
  // «підпункт 9 пункту 53, підпункт 3 пункту 64») починає новий ланцюжок (seg), а не глибший рівень того самого.
  const groups = [];
  const stray = [];
  let seg = 0;
  for (let k = 0; k < chain.length; k++) {
    const t = chain[k];
    if (t.elem) {
      if ((chain[k - 1]?.conn || chain[k - 1]?.stray) && groups[groups.length - 1]?.nums.length) seg++;
      groups.push({ elem: t.elem, plural: t.plural, abbr: t.abbr, either: t.either, nums: [], idx: t.idx, seg });
      continue;
    }
    const g = groups[groups.length - 1];
    // «Абзацом другим пункту 1 та 1 абзацом першим пункту 2»: «пункту» — однина, а далі дрібніший елемент, тож друге «1» — не номер
    // пункту, а цифра, яку відірвав PDF. Кома чи «та» ділить посилання, а цифру пам'ятаємо: можливо, це «пункту 1¹». Інше число
    // («пунктом 3 та 4 абзацом …») може бути й окремим пунктом з опискою у відмінку — кажемо, що його не перевірено (strayNote).
    if (t.num && /^\d{1,2}$/.test(t.num) && chain[k - 1]?.conn && g.nums.length && !g.plural && !g.abbr && !EITHER_NUMBER.test(g.elem) && chain[k + 1]?.elem && isLower(chain[k + 1].elem, g.elem)) {
      t.stray = true;
      stray.push({ num: t.num, after: g.nums[g.nums.length - 1] === t.num ? null : `${g.elem} ${g.nums[g.nums.length - 1]}` });
      continue;
    }
    // Два номери поспіль без сполучника («пункту 3 1 § 33») — у PDF так розпадається надрядковий номер (3¹): котрий елемент
    // мав на увазі автор, однозначно не визначити — такий елемент не перевіряємо, а пояснюємо чому.
    // Так само «частині першій 1 статті 52». Лише слова («частин першої другої», пропущена кома) — звичайний перелік.
    const [first, prior] = [t.num ?? t.list?.[0], chain[k - 1]?.num ?? chain[k - 1]?.list?.at(-1)];
    if (first && prior && (/^\d/.test(first) || /^\d/.test(prior)) && !g.split) {
      g.split = `${prior} ${first}`;
      continue;
    }
    // «Розділів І V» (#234) — розділ IV, розірваний у PDF, або розділи I і V без коми.
    if (unsure && t.num && !g.split && chain[k - 1]?.num && isRoman(t.num) && romanValue(chain[k - 1].num + t.num)) {
      const parts = [chain[k - 1].num];
      while (isRoman(chain[k]?.num)) parts.push(chain[k++].num);
      k--;
      g.split = parts.join(' ');
      g.splitAt = g.nums.length;
      continue;
    }
    if (t.tens) {
      const next = chain[k + 1];
      const v = next?.num && ordinalValue(stripEdge(next.num));
      if (v && v < 10) {
        g.nums.push(`${t.tens === 20 ? 'двадцять' : 'тридцять'} ${next.num}`);
        k++;
      }
      continue;
    }
    if (t.list) {
      g.nums.push(...t.list);
      g.dash ||= t.dashed;
      g.mixed ||= t.dashed; // «статей 41-1 – 41-3, 45-47»
      continue;
    }
    if (t.span) {
      g.nums.push(t.span);
      g.span ??= t.span;
      continue;
    }
    if (t.range) {
      const [a, b] = t.range;
      for (let n = a; n <= b && n - a < MAX_EXPAND; n++) g.nums.push(String(n));
      continue;
    }
    if (t.dash) {
      // «Пунктів 1-3, 8 - 12»: риска проміжку — той самий дефіс, тож і «1-3» — проміжок, як у «1-3, 8-12»; «1-3, 8 – 12» — не видно (doubtOf).
      if (!t.hyphen) g.dash = true;
      if (unsure && !t.hyphen && g.plural) g.mixed = true;
      const prev = g.nums[g.nums.length - 1];
      const next = chain[k + 1];
      if (prev && next?.num && /^\d+$/.test(prev) && /^\d+$/.test(next.num)) {
        for (let n = Number(prev) + 1; n <= Number(next.num) && n - Number(prev) < MAX_EXPAND; n++) g.nums.push(String(n));
        k++;
      } else if (prev && next?.num && (isDotted(prev) || isDotted(next.num))) {
        const list = dottedRange(prev, next.num);
        if (!list) g.span ??= `${prev} – ${next.num}`;
        g.nums.splice(-1, 1, ...(list || [`${prev} – ${next.num}`]));
        k++;
      }
      continue;
    }
    if (t.num) g.nums.push(t.num);
  }
  // «пунктами 1-5», «статей 5-7», «пунктах 3, 6, 8-10», «пунктами 7-11, 47-55» — у множині дефіс між зростаючими числами
  // означає діапазон, якщо весь перелік іде за зростанням без перекриттів і поруч немає тире. «Статтею 10-1», «пунктами 1-1 і
  // 1-2», «статей 41-1 і 41-2», «пунктами 1-1 – 1-5» — надрядкові номери (як і в розборі змін).
  for (const g of groups) {
    if (!g.plural || g.dash || !g.nums.some((n) => /^\d+-\d+$/.test(n))) continue;
    const plain = g.nums.filter((n) => !isDotted(n)); // «пунктів 1-3, 3.1»: номер із крапкою проміжку поруч не заважає
    const spans = plain.map((n) => (/^\d+$/.test(n) ? [Number(n), Number(n)] : /^\d+-\d+$/.test(n) ? n.split('-').map(Number) : null));
    const ok = spans.every((p, k) => p && (p[0] === p[1] ? /^\d+$/.test(plain[k]) : p[1] > p[0]) && (k === 0 || p[0] > spans[k - 1][1]));
    if (!ok) continue;
    g.nums = g.nums.flatMap((x) => {
      if (isDotted(x)) return [x];
      const [a, b] = spans[plain.indexOf(x)];
      return Array.from({ length: Math.min(b - a + 1, MAX_EXPAND) }, (_, n) => String(a + n));
    });
  }
  // Назва елемента без номера («статті Закону») — посилання неповне; лишаємо лише повний хвіст ланцюжка.
  let lastEmpty = -1;
  groups.forEach((g, k) => {
    if (!g.nums.length) lastEmpty = k;
  });
  const used = groups.slice(lastEmpty + 1);
  if (!used.length) return annexOnly;
  // «(абзац четвертий статті 1 Закону …)» — дужка не входить у згадку.
  const start = posOf(tokens[used[0].idx].at) + (tokens[used[0].idx].t.match(/^[(\[]+/)?.[0].length || 0);
  const raw = text.slice(start, pos).replace(/\s+/g, ' ').trim();
  if (inAnnex) {
    // «пункту 2 додатка 1 до постанови» — елемент додатка: як написано, без пошуку.
    const ref = raw.replace(/\s+до$/u, '');
    return { refs: [ref], raw, start, uncertain: 'це елемент додатка до акта — додатки за номером сервер у посиланнях не шукає; звірте вручну' };
  }
  const split = used.find((g) => g.split);
  if (split) {
    // Одне посилання так, як його написано («пункту 3 1 параграфа 33»), і пояснення — locate його не шукає.
    const asWritten = (g) => (g.splitAt ? [...g.nums.slice(0, g.splitAt - 1), g.split, ...g.nums.slice(g.splitAt)].join(', ') : g.split);
    const ref = used.map((g) => `${g.elem} ${g.split && g === split ? asWritten(g) : g.nums.join(', ')}`).join(' ');
    const parts = split.split.split(' ');
    const [a, b] = parts;
    const why = /^\d/.test(a) && /^\d/.test(b)
      ? `у номері «${split.split}» між числами лише пробіл — можливо, це ${a}${supDigits(b)} (надрядковий номер, розірваний у PDF) або ${a} і ${b} — звірте вручну`
      : split.splitAt
      ? `«${split.split}» — ${romanValue(parts.join('')) ? `або один номер ${parts.join('')}, розірваний у PDF пробілом, або ` : ''}кілька номерів, між якими пропущено кому (${parts.join(', ')}), — звірте вручну`
      : `«${split.split}» — два номери поспіль без коми чи «і», можливо, розірваний у PDF надрядковий номер — звірте вручну`;
    return { refs: [attachment ? `${ref} ${attachment}` : ref], raw, start, uncertain: why };
  }
  if (unsure) {
    // «Ч. ІІ ст. 43» — частина 2; а «пункт ІІ», «стаття ІІ» — чи так названо в акті, чи це розділ, не видно.
    for (const g of used) if (/^частин/iu.test(g.elem)) g.nums = g.nums.map((n) => (isRoman(n) && romanValue(n) ? String(romanValue(n)) : n));
    const lead = pre.slice(0, tokens[used[0].idx].at);
    const why = used.map(doubtOf).find(Boolean) || eitherDoubt(used) || commaDoubt(raw) || (/,$/u.test(tokens[last].t) && whoseDoubt(lead, endsAct));
    if (why) {
      const ref = used.map((g) => `${g.elem} ${g.nums.join(', ')}`).join(' ');
      // Назва документа лишається: за нею «(далі – Порядок)» знає, про який із кількох порядків постанови йдеться.
      const named = { ...(docName && { docName }), ...(docUnsure && { docUnsure: true }), ...(docFull && { docFull }) };
      return { refs: [attachment ? `${ref} ${attachment}` : ref], raw, start, uncertain: `${why} — звірте вручну`, ...named };
    }
  }
  // Ланцюжки переліку: кожен без вищих рівнів бере з наступного (уже доповненого) лише те, що стоїть над обома: «пунктом 2,
  // підпунктом 3 пункту 4 статті 5» → «пункт 2 статті 5»; «пункту 3 та частини другої статті 23» → «пункт 3 статті 23»;
  // «підпункті 1, абзаці другому підпункту 2 пункту 4 та абзаці шостому пункту 9» → «підпункт 1 пункту 4»; «пункту 2 та
  // розділу II» — нічого (розділ не над пунктом 2, а поруч).
  const segs = [];
  for (const g of used) {
    if (!segs.length || segs[segs.length - 1][0].seg !== g.seg) segs.push([]);
    segs[segs.length - 1].push(g);
  }
  const chains = [];
  for (let s = segs.length - 1; s >= 0; s--) {
    const cur = segs[s];
    const next = chains[0];
    const top = elemRank(cur[cur.length - 1].elem);
    const low = next && elemRank(next[0].elem);
    const from = next && top && low ? next.findIndex((g) => elemRank(g.elem) > Math.max(top, low)) : -1;
    cur.forEach((g, k) => (g.style = numberingOf(g, cur.slice(0, k))));
    chains.unshift(from >= 0 ? [...cur, ...next.slice(from).map((g) => ({ ...g, inherited: true }))] : cur);
  }
  // Розгортання переліків: «пунктів 2 і 3 частини першої» → два посилання. Перевіряємо не більше MAX_REFS; скільки лишилося —
  // кажемо (elementsMore), а не відкидаємо мовчки.
  let refs = [];
  for (const ch of chains) refs.push(...expandChain(ch));
  const more = Math.max(0, refs.length - limit);
  refs = refs.slice(0, limit);
  if (attachment) refs = refs.map((r) => `${r} ${attachment}`);
  const res = more ? { refs, raw, start, more } : { refs, raw, start };
  if (annex) res.annex = annex.raw;
  if (docName) res.docName = docName;
  if (docUnsure) res.docUnsure = true;
  if (docFull) res.docFull = docFull;
  Object.assign(res, unreadOf(used[0].idx));
  if (stray.length) res.stray = stray.map((x) => x.num);
  const other = stray.filter((x) => x.after).map((x) => `число «${x.num}» після «${x.after}»`);
  if (other.length) res.strayNote = other.join(', ');
  return res;
}

const CONTAINER_ELEM = /^(?:(?:під)?розділ|глав|книг)/iu;

/** Чи номери з крапкою під елементом g починаються з його номера («42.2» у статті 42): 'own' — так, 'free' — ні («1.1» у статті 43), null — таких немає. */
function numberingOf(g, lower) {
  const dotted = lower.flatMap((x) => x.nums).filter(isDotted);
  if (!dotted.length) return null;
  return dotted.some((d) => g.nums.some((n) => within(d, n))) ? 'own' : 'free';
}

/**
 * Які номери елемента g дописати до посилання, що веде знизу (path). Номер із крапкою сам каже, у якій він статті: у «підпункту 14.1.2 та пункту
 * 42.2 статті 42» перший — не зі статті 42, а в «пунктів 14.2 і 42.1 статей 14 і 42» кожен — зі своєї. Дописана чужа стаття дала б хибне «немає».
 */
function numsAbove(g, path) {
  const container = CONTAINER_ELEM.test(g.elem);
  const d = path.findLast((x) => isDotted(x.num))?.num;
  // «Підпунктом 81 та пунктом 42.2 статті 42»: у такій статті пункти — «42.1», «42.2», тож «81» — не її підпункт.
  if (!d) return g.inherited && g.style === 'own' && !container && path.some((x) => /^(?:під)?пункт/iu.test(x.elem)) ? [] : g.nums;
  const mine = g.nums.filter((n) => within(d, n));
  if (mine.length) return mine;
  if (g.inherited) return g.style === 'free' || (container && !g.style) ? g.nums : [];
  return g.style === 'own' && g.nums.length > 1 ? [] : g.nums;
}

/** Ланцюжок → посилання: «пунктів 2 і 3 частини першої» → два. */
function expandChain(ch) {
  let part = [[]];
  for (const g of ch) {
    const lower = part.map((path) => path.findLast((x) => isDotted(x.num))?.num).filter(Boolean);
    const alone = g.nums.filter((n) => !lower.some((d) => within(d, n))); // «пункту 42.1 статей 42 і 43» — статтю 43 теж перевіряємо
    const paired = g.style === 'own' && g.nums.length > 1 && !(alone.length && CONTAINER_ELEM.test(g.elem));
    part = part.flatMap((path) => {
      const nums = paired || g.nums.length < 2 || g.inherited ? numsAbove(g, path) : g.nums;
      return nums.length ? nums.map((num) => [...path, { elem: g.elem, num }]) : [path];
    });
    if (paired && !g.inherited) part.push(...alone.map((num) => [{ elem: g.elem, num }]));
    part = part.slice(0, MAX_EXPAND);
  }
  return part.map((path) => path.map((x) => `${x.elem} ${x.num}`).join(' '));
}

/** «П.п. 2, 3 ст. 43» — підпункти чи пункти 2 і 3. «П.п. 2 п. 1», «п.п. 14.1.56» — зрозуміло: далі названо пункт або номер сам каже, де він. */
function eitherDoubt(used) {
  const k = used.findIndex((g, n) => g.either && !g.nums.every(isDotted) && !(used[n + 1]?.seg === g.seg && elemRank(used[n + 1].elem) === elemRank('пункт')));
  return k >= 0 ? `«${EITHER_ABBR}» — це може бути і «підпункт», і «пункти»` : null;
}

/** «Пункту 1,2 статті 43» — однина, а після коми немає пробілу: пункти 1 і 2 чи пункт 1.2. */
function commaDoubt(raw) {
  const m = raw.match(/(?<!\p{L})(?:під)?(?:пункт|розділ)(?:у|і|ом)? ?((\d+),(\d+))(?![\d.,-])/iu);
  return m ? `«${m[1]}» без пробілу після коми — це може бути ${m[2]} і ${m[3]} або ${m[2]}.${m[3]}` : null;
}

/**
 * «Конституції України, ст. 92, Закону …», «… 2020 р., № 41, ст. 42, Кодексу …»: елемент у комах між двома актами — частіше попереднього акта чи
 * видання, де його опубліковано, а не наступного. lead — усе перед елементом.
 */
function whoseDoubt(lead, endsAct) {
  const before = lead.replace(/[\s,]+$/u, '');
  if (!PUBLISHED_BEFORE.test(lead) && !ACT_END.test(before) && !ALIAS_ABBR.test(before.match(/\S*$/u)[0]) && !endsAct(before.length)) return null;
  return 'чия це стаття чи пункт, не видно: елемент стоїть у комах між двома актами — може стосуватися попереднього акта чи видання, де його опубліковано';
}

/** Чому номер елемента не можна прочитати однозначно (мовчазне «є» чи «немає» було б неправдою), або null. */
function doubtOf(g) {
  if (g.span) {
    const [, a, b] = g.span.match(/^(\d+) – (\d+)$/u) || []; // «статті 8 -2» (#271)
    return a && Number(b) < 10 ? `у номері «${g.span}» риска — можливо, це ${a}${supDigits(b)} (надрядковий номер)` : `проміжок «${g.span}» сервер не розгорнув`;
  }
  // «1-1, 1-2, 5 – 7»: проміжок від 1 до 2 після номера 1¹ пішов би назад, тож це 1².
  const both = g.mixed && g.nums.find((n, k) => /^\d+-\d+$/u.test(n) && Number(n.split('-')[1]) > Number(n.split('-')[0]) && !(parseInt(String(g.nums[k - 1]).split(' ').pop(), 10) >= parseInt(n, 10)));
  if (both) return `у номері «${both}» дефіс — можливо, це ${both.replace(/-(\d+)$/u, (_, d) => supDigits(d))} (надрядковий номер) або ${both.replace(/^(\d+)-/u, 'від $1 до ')}`;
  const lettered = g.nums.map((n) => n.match(LETTER_NUM)).find(Boolean);
  if (lettered) return `у номері «${lettered[0]}» літера — можливо, це підпункт «${lettered[2].toLowerCase()}» пункту ${lettered[1]}`;
  // «Підпунктів 14.1.2-5», «пп. 14.1.2-5»: 14.1.2⁵ чи від 14.1.2 до 14.1.5; «підпунктів 14.1.1-1, 14.1.1-2» — лише маленькі цифри.
  const tails = g.plural || g.abbr || /^(?:під)?(?:пункт|розділ)и$/iu.test(g.elem) ? g.nums.filter(isDotted).map((n) => n.match(/^(.*\.)(\d+)[-‐](\d+)$/u)).filter(Boolean) : [];
  if (tails.length && tails.every(([, , a, b]) => Number(b) > Number(a))) {
    const [num, head, a, b] = tails[0];
    return `у номері «${num}» дефіс — можливо, це ${head}${a}${supDigits(b)} (надрядковий номер) або від ${head}${a} до ${head}${b} (${head}${a}–${head}${b})`;
  }
  const odd = DOTTED_ELEM.test(g.elem) ? null : g.nums.find(isDotted);
  if (odd) {
    const deep = odd.split('.').length > 2;
    const other = `, ${odd.replace(/\.(\d+)$/u, (_, d) => supDigits(d))} (надрядковий номер) або ${odd.replace(/\.(?=\d+$)/u, ' і ')}`;
    return `у номері «${odd}» крапка, а так нумерують пункти й підпункти — можливо, це ${deep ? 'підпункт' : 'пункт'} ${odd}${deep ? '' : other}`;
  }
  const roman = CONTAINER_ELEM.test(g.elem) ? null : g.nums.find(isRoman);
  return roman ? `номер «${roman}» римськими цифрами, а так зазвичай нумерують розділи` : null;
}

export const MAX_REFS = 20; // елементів однієї згадки, які перевіряємо (check_references показує кожен)
const MAX_EXPAND = 200; // запобіжник для діапазонів і переліків

// Рівень елемента (більше — вищий): «пункт» усередині «частини», «параграфа», «статті»; невідоме — 0.
const ELEM_RANK = [['абзац', 1], ['примітк', 1], ['підпункт', 2], ['пункт', 3], ['частин', 4], ['статт', 5], ['параграф', 6], ['глав', 7], ['підрозділ', 8], ['розділ', 9], ['книг', 10]];
function elemRank(elem) {
  const w = elem.toLowerCase();
  return ELEM_RANK.find(([s]) => w.startsWith(s))?.[1] || 0;
}
const isLower = (a, b) => elemRank(a) > 0 && elemRank(a) < elemRank(b);
// Назва елемента в множині: «пунктами», «пунктів», «статей», «частин», «абзацах».
const PLURAL_NAME = /^(?:(?:під)?(?:пункт|розділ)|абзац|параграф)и$/iu; // «пункти 1-3»; «частини», «статті» — буває й однина
const PLURAL_ELEM = /^(?:\p{L}+(?:ами|ями|ів|їв|ах|ях)|статей|частин)$/iu;
// «Частини», «статті» — і однина, і множина; «пункти» — множина.
const EITHER_NUMBER = /^(?:\p{L}+и|статті)$/iu;
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '-': '⁻' };
const supDigits = (s) => String(s).replace(/[\d-]/gu, (d) => SUP[d]);

// ─── Реквізити після виду акта ─────────────────────────────────────────────

const DATE_AT = new RegExp(`^від\\s+${DATE_SRC}`, 'iu');
const DATE_PLAIN_AT = new RegExp(`^${DATE_SRC}`, 'iu');
const NUM_AT = /^(?:№|N|No\.?)\s*([\p{L}\d](?:[\p{L}\d/-]|[-‐–](?=[\p{L}\d]))*)/u;
const MINJUST_AT = /^зареєстрован\p{L}*\s+(?:в|у)\s+Міністерстві\s+юстиції(?:\s+України)?\s+/iu;
const ISSUER_STOP = /^(від|№|N|за|про|щодо|і|та|й|або|у|в|на|до|з|із|зі|яким|якою|який|яка|які|що|це)$/i;
const ISSUER_SMALL = /^(і|та|й|з|із|у|в|при|для)$/i;
const SEP_AT = /^[\s,]+/;
const TITLE_LIKE = /^\s*(?:Про|Деякі|Питання|Щодо|Окремі|Основи)\s/u;

/**
 * Видавець після виду акта: «Кабінету Міністрів України», «Міністерства освіти і науки України», «Мінцифри».
 * Починається з великої літери і закінчується словом з великої літери; не переходить на інший рядок.
 */
// «…, зареєстрованим у Міністерстві юстиції …», «…, затвердженого …» після коми — уже не назва видавця.
const ISSUER_COMMA_END = /^[ \t]*,[ \t]*(?:зареєстрован|затверджен|прийнят|погоджен|видан|внесен)/iu;
const REQUISITES_NEXT = /^[\s,]*(?:від\s|№|N\s|[«"„“])/u;
// Кома всередині назви буває лише в назві органу, і така назва закінчується «України».
const ORGAN_START = /^(?:Міністерств|Державн|Національн|Агентств)/u;
const MAX_AFTER_COMMA = 8;

function readIssuer(t) {
  // Кілька видавців через кому («Міністерства юстиції України, Міністерства охорони здоров'я») — кома перед великою літерою.
  // Кома перед малою — або кінець назви («Міністерства фінансів України, зареєстрованим …»), або кома всередині назви органу
  // («Міністерства …, … та … України від …»): читаємо далі, але приймаємо лише назву органу, що закінчується «України» і після якої
  // йдуть реквізити; інакше назва закінчується перед комою, як і раніше («законів України виконують …, визначені Законом № …» —
  // не назва видавця).
  const re = /[ \t]*(,[ \t]*)?([\p{L}’'ʼ-]+)/uy;
  let pos = 0;
  let lastCapEnd = -1;
  let capCount = 0;
  let allEnd = -1;
  let beforeComma = null; // що було прочитано до коми перед малою літерою
  const words = [];
  for (let k = 0; k < 25; k++) {
    re.lastIndex = pos;
    const m = re.exec(t);
    if (!m) break;
    const w = m[2];
    const cap = /^\p{Lu}/u.test(w);
    if (k === 0 && (m[1] || !cap)) break;
    if (m[1] && !cap) {
      if (beforeComma || !ORGAN_START.test(words[0] || '') || ISSUER_COMMA_END.test(t.slice(pos))) break;
      beforeComma = { lastCapEnd, capCount, words: words.length };
    }
    if (beforeComma && words.length - beforeComma.words >= MAX_AFTER_COMMA) break;
    if (!cap && ISSUER_STOP.test(w) && !ISSUER_SMALL.test(w)) break;
    words.push(w);
    pos = re.lastIndex;
    allEnd = pos;
    if (cap) {
      lastCapEnd = pos;
      capCount = words.length;
    }
  }
  if (lastCapEnd < 0) return null;
  // Далі реквізити — видавець усі слова («Міністерства охорони здоров'я від …»); інакше — до останнього слова з великої літери.
  const organEnd = !beforeComma || /^Україн/u.test(words[words.length - 1] || '');
  if (organEnd && REQUISITES_NEXT.test(t.slice(allEnd))) return { issuer: words.join(' '), len: allEnd };
  if (beforeComma) ({ lastCapEnd, capCount } = beforeComma);
  return { issuer: words.slice(0, capCount).join(' '), len: lastCapEnd };
}

// Перше опублікування закону після його назви: «(Відомості Верховної Ради України, 2023 р., № 72, ст. 249)». Рік відрізняє два закони з
// тією самою назвою — старий і новий (check-references.js, sameTitleLaw).
const GAZETTE_AT = /^\s*\(\s*(?:Відомост\p{L}*\s+Верховної\s+Ради(?:\s+(?:України|УРСР|Української\s+РСР))?(?:\s*\(ВВР\))?|ВВР)\s*,?\s*((?:19|20)\d{2})(?!\d)/iu;
const gazetteYear = (text, at) => Number(text.slice(at, at + 200).match(GAZETTE_AT)?.[1]) || null;

function readRequisites(text, at, { issuer: withIssuer = true } = {}) {
  const r = { date: null, num: null, title: null, minjust: null, issuer: null, end: at };
  let pos = at;
  const tail = () => text.slice(pos, pos + 700);
  // Видавець (для закону — «України»).
  const iss = withIssuer ? readIssuer(tail()) : null;
  if (iss) {
    r.issuer = iss.issuer;
    pos += iss.len;
  }
  for (let guard = 0; guard < 6; guard++) {
    const t = tail();
    const sep = t.match(SEP_AT);
    const s = sep ? t.slice(sep[0].length) : t;
    const skip = sep ? sep[0].length : 0;
    if (sep && sep[0].includes('\n')) break;
    let m;
    if (!r.date && (m = s.match(DATE_AT))) {
      r.date = m[1] ? ymd(m[3], m[2], m[1]) : ymd(m[6], MONTHS[m[5].toLowerCase()], m[4]);
      pos += skip + m[0].length;
    } else if (!r.num && (m = s.match(NUM_AT))) {
      r.num = m[1].replace(/[-‐–]$/, '');
      pos += skip + m[0].length;
    } else if (!r.title && isQuote(s[0]) && (m = readQuoted(s, 0)) && (!sep?.[0].includes(',') || TITLE_LIKE.test(m.title)) && !/^\s*\p{Ll}/u.test(m.title)) {
      // Після коми в лапках буває й цитата норми («… № 950, «Якщо реалізація акта потребує …»»), а не назва акта: назвою
      // вважаємо лише «Про …», «Деякі питання …», «Питання …» — решту лишаємо для перевірки цитат. З малої літери назва
      // не починається: «№ 662-р «пункт 1 цього розпорядження не застосовується …»» — цитата.
      r.title = m.title;
      pos += skip + m.end;
    } else if (!r.minjust && (m = s.match(MINJUST_AT))) {
      let rest = s.slice(m[0].length);
      let used = m[0].length;
      const d = rest.match(/^(?:від\s+)?/i);
      rest = rest.slice(d[0].length);
      used += d[0].length;
      const dm = rest.match(DATE_PLAIN_AT);
      let mjDate = null;
      if (dm) {
        mjDate = dm[1] ? ymd(dm[3], dm[2], dm[1]) : ymd(dm[6], MONTHS[dm[5].toLowerCase()], dm[4]);
        rest = rest.slice(dm[0].length);
        used += dm[0].length;
      }
      const nm = rest.match(/^\s*за\s+(?:№|N)\s*(\d+\/\d+)/i);
      if (!nm) break;
      used += nm[0].length;
      r.minjust = { date: mjDate, num: nm[1] };
      pos += skip + used;
    } else break;
  }
  r.end = pos;
  return r;
}

// ─── Кодекси й Конституція ─────────────────────────────────────────────────

/** Підготовка переліку кодексів: [{nreg, title, status}] → з основами слів. */
export function prepareCodes(codes) {
  return (codes || [])
    .map((c) => ({ ...c, stems: stems(c.title) }))
    .filter((c) => c.stems.length >= 2)
    // «У Цивільному процесуальному кодексі (Відомості …)» — назву часто пишуть без «України» в кінці. Довша назва
    // (з «України») однаково виграє, коли «України» є.
    .flatMap((c) => (c.stems.length >= 3 && c.stems[c.stems.length - 1].startsWith('укра') && c.stems[c.stems.length - 2].startsWith('коде')
      ? [c, { ...c, stems: c.stems.slice(0, -1) }]
      : [c]));
}

/**
 * «Кримінальновиконавчого кодексу» — PDF з'їв дефіс на переносі рядка: за першими літерами це «Кримінального», тобто інший кодекс.
 * → функція: злите слово → основа, з якою його порівнюємо («крим-вико»); для решти слів — null.
 */
function joinedStems(prepared) {
  const known = new Map();
  for (const c of prepared) {
    for (const w of c.title.match(WORD_RE) || []) {
      const parts = w.toLowerCase().split('-').filter(Boolean);
      if (parts.length > 1) known.set([...parts.slice(0, -1), parts[parts.length - 1].slice(0, 4)].join(''), stem(w));
    }
  }
  return (word) => {
    const w = word.toLowerCase();
    for (const [start, st] of known) if (w.startsWith(start)) return st;
    return null;
  };
}

// ─── Підготовка тексту ─────────────────────────────────────────────────────

const LIST_START = /^[ \t]*(?:\d+(?:\.\d+)*[.)]|[а-щьюяєіїґ]\)|[-–—•])\s/u;
// Назва статті без крапки в кінці на початку тексту нової статті в лапках («Стаття 4¹. Кочування»): наступний рядок з
// великої літери — уже текст статті, а не продовження назви. Без лапок («Стаття 1. Внести до Закону» + «України …») і
// з продовженням «України …» рядки й далі зливаються.
const ARTICLE_HEAD_LINE = /^\s*[«„“"]\s*Стаття\s+\d+[\d¹²³⁴⁵⁶⁷⁸⁹⁰-]*\.\s+\p{Lu}[^.;:!?]{0,200}$/u;
const HEAD_CONTINUES = /^\s*України(?!\p{L})/u;

// ─── Штамп електронного підпису в PDF ──────────────────────────────────────
// Системи документообігу ставлять на кожну сторінку штамп: «ДОКУМЕНТ СЕД <орган>», «Підписувач …», «Сертифікат <hex>»,
// «Дійсний з … по …», реєстраційний номер «1234/5/67-26 від 01.02.2026». У тексті з PDF він опиняється посеред абзацу
// чи тексту в лапках і рве його. Рядок зі «Сертифікат» без шістнадцяткового номера («Сертифікат у двох примірниках …») — не штамп.
const STAMP_START = /ДОКУМЕНТ\s+СЕД|\(\s*Підписано\s+кваліфікованим\s+електронним/u;
// «Вихідний документ <орган> ( Підписано …» — початок штампа, лише якщо далі в рядку є сам штамп.
const OUTGOING = /Вихідний\s+документ(?=\s|$)/u;
const STAMP_ANCHOR = new RegExp(
  [
    STAMP_START.source,
    'Сертифікат:?\\s*(?:(?=[A-F]*\\d)[0-9A-F]{16,}|#Certificate#)',
    "Підписувач:?\\s+(?:#Signer#|\\p{Lu}[\\p{Ll}'’-]+\\s+\\p{Lu}[\\p{Ll}'’-]+)",
    'Дійсний:?\\s+з\\s+(?:\\d{2}\\.\\d{2}\\.\\d{4}|#ValidFrom#)',
    'Дата\\s+підписання\\s+\\d{2}\\.\\d{2}\\.\\d{4}',
  ].join('|'),
  'u',
);
// Рядки, що трапляються лише поруч зі штампом: реєстраційний номер, «Підписав: Тестенко Тест …», номер сертифіката, «підписом )», назва органу.
const STAMP_NEAR = /^(?:[\p{L}\d/.№-]*\d[\p{L}\d/.№-]*\s+від\s+\d{2}\.\d{2}\.\d{4}|(?:[\p{Lu}\d-]{2,15}\s+)?(?:№\s*)?[\p{L}\d/.№-]*\d[\p{L}\d/.№-]*\s+від\s+\d{2}\.\d{2}\.\d{4}\s+\(\d{5,}\)|(?=[0-9A-F]{6})[0-9A-F\s]{16,}|(?:Підписа(?:в|ла)|Підписувач):?\s+\p{Lu}(?:[\p{L}'’ʼ-]+|\.)(?:\s*\p{Lu}(?:[\p{L}'’ʼ-]+|\.)){1,3}|(?:електронним\s+)?підписом\s*\)|Сертифікат:?|Підписувач:?|Вихідний\s+документ)$/u;
// «Підписав:» / «Тестенко Тест Тестович» — ім'я рядком нижче, а далі сама відмітка.
const SIGNED_ALONE = /^(?:Підписа(?:в|ла)|Підписувач):$/u;
const SIGNER_NAME = /^\p{Lu}(?:[\p{L}'’ʼ-]+|\.)(?:\s*\p{Lu}(?:[\p{L}'’ʼ-]+|\.)){1,3}$/u;

const REG_TAIL = /\s(?:[\p{Lu}\d-]{2,15}\s+)?№\s*[\p{L}\d/.-]*\d[\p{L}\d/.-]*\s+від\s+\d{2}\.\d{2}\.\d{4}\s+\(\d{5,}\)\s*$/u;

/**
 * Скільки символів кожного рядка лишити, щоб прибрати штамп: 0 — рядок цілком штамп; довжина рядка — штампа немає.
 * Текст перед «ДОКУМЕНТ СЕД» у тому самому рядку («Форс-мажорні обставини ДОКУМЕНТ СЕД …») лишається.
 * @param {string[]} lines
 * @returns {{keep: number[], stamp: boolean[]}} stamp[k] — у рядку було щось від штампа
 */
export function stampCuts(lines) {
  const keep = lines.map((l) => l.length);
  const stamp = lines.map(() => false);
  const cut = (k, at) => {
    const prefix = lines[k].slice(0, at);
    // Перед штампом лише номер сторінки («2 ДОКУМЕНТ СЕД») — теж не текст.
    keep[k] = /^\s*\d{0,3}\s*$/.test(prefix) ? 0 : prefix.replace(/\s+$/u, '').length;
    stamp[k] = true;
  };
  for (let k = 0; k < lines.length; k++) {
    const m = lines[k].match(STAMP_ANCHOR);
    if (!m) continue;
    const st = lines[k].match(STAMP_START);
    const out = lines[k].match(OUTGOING);
    cut(k, out && out.index < m.index ? out.index : st ? st.index : 0);
    // Назва органу між «ДОКУМЕНТ СЕД» і «Підписувач» («Міністерство …,» / «та територій України Підписувач …»).
    if (st) {
      for (let j = k + 1; j < Math.min(lines.length, k + 4); j++) {
        const anchor = STAMP_ANCHOR.test(lines[j]) && !STAMP_START.test(lines[j]);
        if (anchor) {
          for (let x = k + 1; x < j; x++) if (!stamp[x] && lines[x].trim().length < 120) cut(x, 0);
          break;
        }
      }
    }
  }
  // Рядки поруч зі штампом (до двох рядків до і після, через порожні рядки).
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < lines.length; k++) {
      if (stamp[k] || !STAMP_NEAR.test(lines[k].trim())) continue;
      const near = (d) => {
        for (let j = k + d, steps = 0; j >= 0 && j < lines.length && steps < 3; j += d) {
          if (!lines[j].trim()) continue;
          steps++;
          if (stamp[j] && keep[j] === 0) return true;
          if (!/^\s*\d{1,3}\s*$/.test(lines[j])) return false;
        }
        return false;
      };
      if (near(-1) || near(1)) cut(k, 0);
    }
  }
  for (let k = 0; k + 2 < lines.length; k++) {
    if (!SIGNED_ALONE.test(lines[k].trim()) || stamp[k + 1] || !SIGNER_NAME.test(lines[k + 1].trim()) || !stamp[k + 2] || keep[k + 2]) continue;
    cut(k, 0);
    cut(k + 1, 0);
  }
  // Реєстраційний номер, зшитий з останнім рядком тексту над штампом: «… вносять щодня. ААА № 15/02-26 від 03.02.2026 (1234567)».
  for (let k = 0; k + 1 < lines.length; k++) {
    const at = stamp[k] || !stamp[k + 1] || keep[k + 1] ? -1 : lines[k].search(REG_TAIL);
    if (at > 0) cut(k, at);
  }
  return { keep, stamp };
}

// Складники штампа: що лишиться в рядку без них — текст, який PDF зшив зі штампом.
const STAMP_PARTS = /(?:ДОКУМЕНТ\s+СЕД|Вихідний\s+документ).*|\(?\s*Підписано\s+кваліфікованим.*|(?:Підписа(?:в|ла)|Підписувач):?\s+\p{Lu}(?:[\p{L}'’ʼ-]+|\.)(?:\s*\p{Lu}(?:[\p{L}'’ʼ-]+|\.)){0,2}|Сертифікат:?\s*[0-9A-F]*|Дійсний:?\s+з\s+[\d.:\s]+(?:(?:по|до)\s+[\d.:\s]+)?|Дата\s+підписання\s+[\d.:\s]+|(?:[\p{Lu}\d-]{2,15}\s+)?(?:№\s*)?[\p{L}\d/.-]*\d[\p{L}\d/.-]*\s+від\s+\d{2}\.\d{2}\.\d{4}(?:\s+\(\d+\))?|#\p{L}+#|[0-9A-F]{16,}/gu;
/** Чи є в рядку штампа ще й текст. Після «ДОКУМЕНТ СЕД» (above — вище в цьому штампі) це назва органу. */
const besideStamp = (line, above) => !above && !SIGNED_ALONE.test(line.trim()) && !SIGNER_NAME.test(line.trim()) && /\p{L}{2}/u.test(line.replace(STAMP_PARTS, ' '));

/** Текст без штампів (рядки зі штампом стають порожніми, тож номери рядків не зсуваються). */
export function stripStamps(text) {
  const lines = String(text ?? '').split('\n');
  const { keep, stamp } = stampCuts(lines.map((l) => l.replace(/\r$/, '')));
  return lines.map((l, k) => (stamp[k] ? l.slice(0, keep[k]) : l)).join('\n');
}

/**
 * Текст з .docx чи PDF → текст для розбору і відповідність позицій вихідному тексту (для номерів рядків).
 * - нерозривні пробіли → пробіли, м'які переноси прибираються;
 * - номери сторінок (рядок лише з числом між порожніми рядками) і розриви сторінок прибираються;
 * - перенос слова в кінці рядка («інформа-\nції») зшивається;
 * - розрив рядка всередині речення (PDF ламає рядки за шириною сторінки) стає пробілом, якщо рядок не закінчується
 *   «.», «;», «:», «!», «?» і наступний не починається як пункт переліку. Абзаци після крапки лишаються абзацами;
 * - дієприкметник «за твердженого» і римський номер «розділу І V», розірвані пробілом, зшиваються (joinTorn).
 * @param {object} [o] — як читати рядки, про які краще видно з самого тексту (foreignRows): page — номер сторінки, own — число тексту, strip — скільки
 *   знаків номера сторінки зняти з початку рядка; ключ — номер рядка в rows
 * @returns {{text: string, map: number[], rows: object[]}} map[i] — позиція i-го символу у вихідному тексті; rows — рядки вихідного тексту (rowSigns)
 */
export function prepareText(input, { page = new Set(), own = new Set(), strip = new Map() } = {}) {
  const src = String(input ?? '');
  const out = [];
  const map = [];
  const push = (c, at) => {
    out.push(c);
    map.push(at);
  };
  const lines = [];
  // Рядки з позиціями; \r\n, \r і розрив сторінки \f — межі рядків.
  for (let i = 0, start = 0, line = 1; i <= src.length; i++) {
    const c = src[i];
    if (i === src.length || c === '\n' || c === '\r' || c === '\f') {
      lines.push({ s: start, e: i, line, ff: c === '\f' || src[start - 1] === '\f', top: src[start - 1] === '\f' });
      if (c === '\n' || (c === '\r' && src[i + 1] === '\n')) line++;
      if (c === '\r' && src[i + 1] === '\n') i++;
      start = i + 1;
    }
  }
  // Штамп електронного підпису — геть (рядок цілком або хвіст рядка після «ДОКУМЕНТ СЕД»).
  const raws = lines.map((l) => src.slice(l.s, l.e));
  const { keep, stamp } = stampCuts(raws);
  const rows = lines.map((l, k) => {
    const text = raws[k].slice(0, keep[k]);
    return { text, raw: raws[k], blank: !/\S/u.test(raws[k]), stamp: stamp[k], ff: l.ff, top: l.top, line: l.line, s: l.s,
      rest: stamp[k] && !text && besideStamp(raws[k], raws.slice(Math.max(0, k - 3), k).some((x, i, a) => stamp[k - a.length + i] && /ДОКУМЕНТ\s+СЕД|Вихідний\s+документ/u.test(x))) };
  });
  for (let k = 0; k < lines.length; k++) {
    lines[k].e = lines[k].s + keep[k];
    lines[k].s += strip.get(k) || 0;
  }
  const textOf = (k) => src.slice(lines[k].s, lines[k].e);
  const blank = lines.map((_, k) => /^\s*$/.test(textOf(k)));
  // Номер сторінки: рядок лише з числом поруч із порожнім рядком (чи зі штампом). Рядок цілком зі штампу — як номер сторінки:
  // через нього текст зшивається так само, як через розрив сторінки.
  const pageNum = lines.map(
    (_, k) => (stamp[k] && blank[k]) || page.has(k) || (!own.has(k) && /^\s*\d{1,3}\s*$/.test(textOf(k)) && ((k > 0 && (blank[k - 1] || stamp[k - 1])) || (k < lines.length - 1 && (blank[k + 1] || stamp[k + 1])))),
  );
  rows.forEach((r, k) => { r.gone = pageNum[k]; });
  const skip = (k) => blank[k] || pageNum[k];
  for (let k = 0; k < lines.length; k++) {
    if (!pageNum[k]) {
      const line = textOf(k);
      for (let j = 0; j < line.length; j++) {
        let c = line[j];
        if (c === '­') continue;
        if (c === ' ' || c === ' ' || c === ' ' || c === ' ') c = ' ';
        push(c, lines[k].s + j);
      }
    }
    if (k === lines.length - 1) break;
    // Чи зшивати з наступним непорожнім рядком.
    let n = k + 1;
    while (n < lines.length && skip(n)) n++;
    if (n >= lines.length) {
      push('\n', lines[k].e);
      continue;
    }
    const next = textOf(n);
    let j = out.length - 1;
    while (j >= 0 && (out[j] === ' ' || out[j] === '\t')) j--;
    const lastChar = j >= 0 ? out[j] : '';
    if (lastChar === '\n' || lastChar === '') {
      push('\n', lines[k].e);
      continue;
    }
    const nextFirst = next.trimStart()[0] || '';
    const gap = n > k + 1;
    const pageGap = gap && (strip.has(n) || lines.slice(k + 1, n).some((_, x) => pageNum[k + 1 + x]));
    // «від 23 квітня 2001 р.» + новий рядок «№ 376»: крапка скорочення «р.», а не кінець речення — реквізити тривають.
    const yearAbbr = lastChar === '.' && /\d\s*р$/u.test(out.slice(Math.max(0, j - 6), j).join('')) && /^(?:№|N\s*\d)/u.test(next.trimStart());
    const terminal = /[.;:!?]/.test(lastChar) && !yearAbbr;
    const lower = /\p{Ll}/u.test(nextFirst);
    let soft = false;
    if (!LIST_START.test(next)) soft = gap ? pageGap && (!terminal || lower) : !terminal || lower;
    if (soft && !lower && !gap && !HEAD_CONTINUES.test(next)) {
      // Поточний рядок виводу — з уже злитими переносами («… Кабінету Міністрів» + «України»).
      let i = j;
      while (i >= 0 && out[i] !== '\n') i--;
      if (ARTICLE_HEAD_LINE.test(out.slice(i + 1, j + 1).join(''))) soft = false;
    }
    if (soft) {
      if (lastChar === '-' && j > 0 && /\p{L}/u.test(out[j - 1]) && lower) {
        // «інформа-» + «ції» → «інформації»
        out.length = j;
        map.length = j;
      } else push(' ', lines[k].e);
      k = n - 1;
    } else {
      push('\n', lines[k].e);
    }
  }
  // PDF відділяє лапки пробілом: «“ На підставі … ”» — прибираємо пробіл після відкривної “ (перед нею пробіл, «:» чи
  // початок рядка) і перед закривною ” (після неї не літера). Інакше лапку не впізнати як відкривну.
  const keepCh = out.map(() => true);
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '“' && (i === 0 || /[\s:(]/.test(out[i - 1]))) {
      let j = i + 1;
      while (out[j] === ' ') j++;
      if (j > i + 1 && out[j] != null && /[\p{L}\d«„“"(,.]/u.test(out[j])) for (let x = i + 1; x < j; x++) keepCh[x] = false;
    }
    if (out[i] === '”' && !/[\p{L}\d]/u.test(out[i + 1] || '')) {
      let j = i - 1;
      while (j >= 0 && out[j] === ' ') j--;
      if (j < i - 1 && j >= 0 && out[j] !== '\n') for (let x = j + 1; x < i; x++) keepCh[x] = false;
    }
  }
  if (keepCh.includes(false)) {
    return { ...joinTorn(out.filter((_, i) => keepCh[i]).join(''), map.filter((_, i) => keepCh[i]), src), rows };
  }
  return { ...joinTorn(out.join(''), map, src), rows };
}

// Дієприкметник «затвердженого», розірваний пробілом («Порядку …, за твердженого постановою», «затвердже ному»): за ним упізнають документ,
// затверджений актом. Літери шукаємо по одній, пробіл — будь-де між ними; закінчення — лише ті, що не бувають окремим словом
// («затверджені й погоджені», «затверджен у 2020 році» — не розрив).
const spaced = (word) => [...word].join(' {0,2}');
const TORN_APPROVED = new RegExp(`(?<!\\p{L})[Зз] {0,2}${spaced('атверджен')}(?: {0,2}(?:${['ий', 'ого', 'ому', 'им', 'их', 'ими', 'ої', 'ою'].map(spaced).join('|')}|(?<! )(?:ій|[аіеу])))(?!\\p{L})`, 'gu');

// Римський номер розділу, глави чи книги, розірваний пробілом: «розділу І V» — IV, «розділі Х І І» — XII (#234). Без цього «пункт 3
// розділу І V» — два посилання, на розділи I і V. Зшиваємо, лише коли всі частини разом — правильне римське число.
const SECTION_WORD = /(?<!\p{L})(?:(?:під)?розділ(?:у|і|ом|и|ів|ами?|ах)?|глав(?:а|и|і|у|ою|ами?|ах)?|книг(?:а|и|у|ою|ами?|ах)?|книзі|розд\.) {1,3}(?=[IVXLІХ])/giu;
const SECTIONS_WORD = /^(?:(?:під)?розділ(?:и|ів|ами?|ах)|(?:глав|книг)(?:ами?|ах)?)$/iu; // множина: «розділів І V та V І», «розділи V І – V ІІ»
const ROMAN_RUN = /[IVXLІХ]{1,7}(?: {1,3}[IVXLІХ]{1,7})*(?![\p{L}\d'’ʼ])/uy;
const NEXT_ROMAN = /(?: *, *(?:(?:та|і|й|або|чи) +)?| +(?:та|і|й|або|чи) +| *\n? *[–—-] *)(?=[IVXLІХ])/uy;
// Після переліку розділів: «: …», «виключити», «слова «…» …», «пункт 1 …» (і далі не названо документа: «пункт 1 Порядку …»), «Закону України …»,
// «Податкового кодексу …».
const AFTER_SECTIONS = / *(?:$|[:;.](?!\p{L})|,? *(?:виключити|викласти|доповнити|замінити|слов(?:а|о|ами)|цифр[иу]|числ[оа]|знаки?|після|перед|відповідно|[ув]важати|(?:(?:і|й|та) +)?(?:під)?(?:пункт|абзац)\p{L}*)(?!\p{L})(?![^\n:;.«“„"]*\p{Lu}\p{Ll})|Закон(?:у|ів) |(?:\p{Lu}[\p{L}-]+ого ){1,3}кодексу )/uy;
const IN_HEAD = /^\s*(?:(?:[\d.]+\)?|[а-щьюяєіїґ]\))\s+)*(?:внести\s+(?:зміни\s+)?)?(?:у|в|до)\s/iu;

/**
 * Римські номери після «розділу …» (m — збіг SECTION_WORD), які треба поправити: join — [{at, run}], номери, розірвані пробілом («Х І І»);
 * ones — позиції української «І», що сама є номером у переліку: «розділи І, V» розбір змін читав би як «розділи і, V».
 * Перелік («розділів І V та V І») зшивається цілком або зовсім ні: наполовину зшитий назвав би чужі розділи.
 */
function tornRomans(text, m, src, map) {
  const none = { join: [], ones: [] };
  const word = m[0].trim();
  const read = (re, at) => {
    re.lastIndex = at;
    return re.exec(text)?.[0] ?? null;
  };
  const runs = [];
  for (let at = m.index + m[0].length; ; ) {
    const run = read(ROMAN_RUN, at);
    if (!run) break;
    runs.push({ at, run, parts: run.split(/ +/) });
    const link = read(NEXT_ROMAN, at + run.length);
    if (!link) break;
    at += run.length + link.length;
  }
  const torn = runs.filter((r) => r.parts.length > 1);
  if (runs.length < 2 && !torn.length) return none;
  const caps = word === word.toUpperCase(); // «ЗМІНИ ДО РОЗДІЛУ ІІ І ДОДАТКА»: у заголовку великими літерами «І» — ще й сполучник
  const foreign = ({ at, run, parts }) => {
    const end = at + run.length;
    // «автор розділу V І. Петренко» — ініціал; «… розділу І» + новий рядок «V. Прикінцеві положення» — заголовок наступного розділу.
    if (/^\. {0,3}\p{Lu}/u.test(text.slice(end, end + 5))) return /^[IІXХ]$/.test(parts.at(-1)) || /[\r\n\f]/.test(src.slice(map[at], map[end - 1]));
    // «у розділі V» + «І) слова …» — позначка пункту; «(пункт 3 розділу V І)» — номер.
    if (text[end] !== ')') return false;
    const line = text.slice(text.lastIndexOf('\n', at) + 1, at);
    return line.lastIndexOf('(') <= line.lastIndexOf(')');
  };
  // «Глави І V» на початку зміни — множина, «пункт 3 глави І V» — однина.
  const plural = SECTIONS_WORD.test(word) || (/^(?:глави|книги)$/iu.test(word) && (runs.length > 1 || /(?:^|[\n.:;,)]) *$/u.test(text.slice(Math.max(0, m.index - 3), m.index))));
  const whole = runs.map((r) => romanValue(r.parts.join('')));
  const rising = (list) => list.every((v, i) => !i || v > list[i - 1]);
  // Після множини «І ІІ та V» — радше пропущено кому: номери й так ідуть за зростанням, тож це три розділи, а не III і V.
  const clear = plural ? runs.length > 1 && !rising(runs.flatMap((r) => r.parts.map(romanValue))) && rising(whole) : new Set(whole).size === whole.length;
  const join = clear && !whole.includes(null) && !torn.some((r) => foreign(r) || (caps && r.parts.slice(1).some((p) => /^[IІ]$/.test(p)))) ? torn : [];
  const ones = [];
  // Лише де перевірено, що від цього не гірше: далі дія, двокрапка чи назва закону. «У розділах І, V Порядку …, затвердженого …:» — ні: область
  // зміни розбір бере лише з одного розділу, а два губить мовчки, і новий пункт приміряли б до всього Порядку.
  const last = runs.at(-1);
  const next = read(AFTER_SECTIONS, last.at + last.run.length);
  // «1) у розділах І, V:» — заголовок, який розбір змін чесно не читає; «розділи І, V:» чи «пункт 1 розділів І, V:» він пропускає, і область губиться.
  const from = Math.max(...['\n', ';', ':'].map((c) => text.lastIndexOf(c, m.index))) + 1;
  const plain = next != null && (next.trim() !== ':' || IN_HEAD.test(text.slice(from, m.index)));
  // Лишився незшитий «І V» — не видно, IV це чи I і V: із «I V» розбір змін додав би розділ I зі здогаду.
  const guess = torn.length > join.length;
  for (const r of caps || !plain || guess ? [] : runs) {
    if (join.includes(r) || foreign(r)) continue;
    for (const p of r.run.matchAll(/(?<![^ ])І(?![^ ])/gu)) ones.push(r.at + p.index);
  }
  return { join, ones };
}

/** Чи стоїть позиція в лапках, відкритих і закритих у тому самому рядку (across — хоч у різних). Незакрита лапка («Про «Пасіки» …) решти не накриває. */
function quotedIn(text, across = false) {
  const depth = new Int32Array(text.length + 1);
  let open = [];
  for (let k = 0; k < text.length; k++) {
    if (text[k] === '\n' && !across) open = [];
    if (!isQuote(text[k])) continue;
    if (quoteOpens(text, k)) open.push(k);
    else if (open.length) {
      depth[open.pop()]++;
      depth[k]--;
    }
  }
  for (let k = 1; k <= text.length; k++) depth[k] += depth[k - 1];
  return (at) => depth[at] > 0;
}

/** Зшиває розірвані пробілом «за твердженого» і «розділу І V» поза лапками, «І» в переліку розділів пише латинською; map — позиції у вихідному тексті (src), як у prepareText. */
function joinTorn(text, map, src) {
  const cut = [];
  let quoted = null;
  const inQuote = (at) => (quoted ??= quotedIn(text))(at); // цитата: слова людини лишаються, як є
  const join = (at, s) => {
    if (!s.includes(' ') || inQuote(at)) return;
    for (let k = 0; k < s.length; k++) if (s[k] === ' ') cut.push(at + k);
  };
  for (const m of text.matchAll(TORN_APPROVED)) join(m.index, m[0]);
  const ones = new Set();
  let own = null;
  const inOwn = (at) => (own ??= quotedIn(text, true))(at); // нова редакція, хоч на кілька рядків: літер людини не міняємо, вони йдуть у таблицю
  for (const m of text.matchAll(SECTION_WORD)) {
    const roman = tornRomans(text, m, src, map);
    for (const { at, run } of roman.join) join(at, run);
    for (const at of roman.ones) if (!inQuote(at) && !inOwn(at)) ones.add(at);
  }
  if (!cut.length && !ones.size) return { text, map };
  const drop = new Set(cut);
  return { text: [...Array(text.length).keys()].filter((k) => !drop.has(k)).map((k) => (ones.has(k) ? 'I' : text[k])).join(''), map: map.filter((_, k) => !drop.has(k)) };
}

/** Текст для розбору (без відповідності позицій). */
export function normalizeInput(text) {
  return prepareText(text).text;
}

function lineCounter(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '\n' || (src[i] === '\r' && src[i + 1] !== '\n')) starts.push(i + 1);
  }
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

// Рядок закінчується словом, після якого має йти номер, чи обривається в переліку номерів елемента: «… відповідно до частини», «… до ч.»,
// «… пунктів 1 і». Не «… від 1 березня 2023 р. № 9202,»: там перелік не обривається.
const NUMBER_DUE = /(?:^|[^\p{L}])(?:(?:(?:під)?пункт|(?:під)?розділ|частин|статт|статей|абзац|глав|параграф|додат|книг)\p{L}{0,4}|(?:ст|ч|п|пп|підп|абз|розд|гл)\.|§{1,2})(?:\s*\d[\d\s,–—іийтаабоч-]*(?:,|[-–—]|\s(?:і|й|та|або|чи)))?$|№$/iu;

/**
 * Маленькі цифри номерів, які PDF відірвав від рядків from–to (номери з 1): окремим рядком вище («1» / «… статті 4 Закону») або на початку
 * самого рядка («1 частини сьомої статті 4 Закону»). Число поруч із порожнім рядком — номер сторінки. «1.», «1)» — нумерація тексту.
 */
export function tornDigits(srcLines, from, to = from) {
  return [...new Set(tornList(srcLines, from, to))];
}

/** Те саме з повторами: «1 1» перед рядком — дві загублені цифри, а не одна. */
export function tornList(srcLines, from, to = from) {
  const line = (n) => String(srcLines[n - 1] ?? '').replace(/[\u00a0\u2007\u202f]/g, ' ');
  // «… до частини» / «2 статті 5 Закону»: перенесений номер самої частини — не маленька цифра. «… до частини» / «1» / «сьомої статті 4» — вона.
  const wrapped = (before, rest) => NUMBER_DUE.test(before.trimEnd()) && !/^\d/.test(rest.trim()) && !ordinalValue(rest.trim().match(/^\p{L}[\p{L}'’ʼ]*/u)?.[0] ?? '');
  const out = [];
  for (let n = from; n <= to; n++) {
    const above = line(n - 1).match(/^\s*(\d{1,2}(?:\s+\d{1,2})*)\s*$/u);
    if (above && (n === 2 || line(n - 2).trim()) && !wrapped(line(n - 2), line(n))) out.push(...above[1].split(/\s+/));
    const lead = line(n).match(/^\s*(\d{1,2}(?:\s+\d{1,2})*)\s+(?=[\p{L}«„“"(])(\p{L}*)/u);
    if (lead && !MONTHS[lead[2].toLowerCase()] && !wrapped(line(n - 1), line(n).slice(lead[0].length - lead[2].length))) out.push(...lead[1].split(/\s+/));
  }
  return out.filter((d) => !d.startsWith('0'));
}

// ─── Головна функція ───────────────────────────────────────────────────────

const DRAFT_WORDS = /^(проєкт|проект)(у|ом|і|и|ів|ах)?$/i;
const ALIAS_DEF = /^\s*\(\s*(?:на)?далі\s*[–—-]+\s*([^()]{2,100}?)\s*\)/u;
// «(далі – Закон)» і «(Відомості …; далі – Закон)». Друга форма — лише з назвою скорочення: «(перший рік – за статтею 2 Закону, далі – за статтею 5
// Закону)» — звичайне речення (isAliasName, insideParen).
const ALIAS_DEF_ANY = /(?:\(\s*|[;,]\s*|\s)(?:на)?далі\s*[–—-]+\s*([^()]{2,100}?)\s*\)/gu;
const ALIAS_AT_END = new RegExp(`${ALIAS_DEF_ANY.source}$`, 'u');
const aliasName = (s) => s.replace(/\s+/g, ' ').replace(/^[«“„"]|[»”"]$/gu, '').trim();
// Дужка між назвою акта і «(далі – …)», яка каже про сам цей акт: де його опубліковано, чи змінено, у чиїй він редакції. Після іншої дужки
// («(лист громади) (далі – Закон)») чиє скорочення, не видно.
const PAREN_GROUP = /^\s*(\((?:[^()]|\([^()]*\))*\))/u;
const ABOUT_ACT = /^\(\s*(?:Відомост\p{L}*\s+Верховної\s+Ради|ВВР|Офіційн\p{L}*\s+вісник\p{L}*\s+України|Урядов\p{L}*\s+кур|Голос\p{L}*\s+України|ЗП\s+Укра|Зібранн\p{L}*\s+(?:постанов|законодавств)|зареєстрован|(?:(?:у|в)\s+)?редакці|(?:із|зі|з)\s+(?:наступними\s+)?змінами)/iu;

/**
 * Визначення скорочення після назви акта, що закінчується в позиції at: «(далі – Закон)», «(Відомості …) (далі – Закон)», «(Відомості …; далі –
 * Закон)» → {name, start, end}; start — де саме починається «далі»: акти, названі в дужці раніше («(в редакції Закону …)»), лишаються згадками.
 */
function insideParen(text, at) {
  let depth = 0;
  for (let k = at - 1; k >= Math.max(0, at - 1500); k--) {
    if (text[k] === ')') depth++;
    else if (text[k] === '(' && depth-- === 0) return true;
  }
  return false;
}
/** «Закон», «Закон № 771», «Порядок ведення», «ПКУ» — назва; «за статтею 5 Закону», «Законом встановлено» — ні. */
const isAliasName = (name) => /^(?:Закон|Кодекс|Постанова|Указ|Наказ|Розпорядження|Рішення)(?=$|\s+(?:№|N|про\s|\d|\p{Lu}))/u.test(name)
  || (/^(?:закон|кодекс|постанова|указ|наказ|розпорядження|рішення)\s/u.test(name) && /\d/u.test(name)) || ALIAS_DOC.test(name) || ALIAS_ABBR.test(name);
/** Номер у скороченні «Закон № 9009-VIII» і номер акта: «9009» — той самий, що «9009-VIII». */
const sameNo = (a, b) => {
  const [x, y] = [a, b].map((n) => String(n).toUpperCase().split(/[-/]/u));
  return x[0] === y[0] && (x.length === 1 || y.length === 1 || x[1] === y[1]);
};

function aliasDefAfter(text, at) {
  let pos = at;
  for (let n = 0; n < 4; n++) {
    const plain = text.slice(pos, pos + 140).match(ALIAS_DEF);
    if (plain) return { name: plain[1], start: pos, end: pos + plain[0].length };
    const m = text.slice(pos, pos + 1500).match(PAREN_GROUP);
    if (!m || !ABOUT_ACT.test(m[1])) return null;
    const inside = m[0].match(ALIAS_AT_END);
    if (inside) return { name: inside[1], start: pos + inside.index, end: pos + m[0].length, inside: true };
    pos += m[0].length;
  }
  return null;
}
const ALIAS_KIND = /^(Закон|Кодекс|Постанов|Указ|Наказ|Розпорядженн|Рішенн)/u;
const ALIAS_KIND_LOW = /^(закон|кодекс|постанов|указ|наказ|розпорядженн|рішенн)/u;
// Скорочення з видом акта — лише для згадки того самого виду: «Закону … (далі – Закон)», а «Закону … (далі – розпорядження № 76)» —
// розпорядження, назване раніше в реченні, а не закон.
const ALIAS_KIND_OF = [[/^Закон/iu, ['law']], [/^Кодекс/iu, ['code']], [/^Постанов/iu, ['resolution']], [/^Указ/iu, ['decree']],
  [/^Наказ/iu, ['order']], [/^Розпорядженн/iu, ['kmu_order', 'order']], [/^Рішенн/iu, ['decision']]];
const kindFits = (name, kind) => ALIAS_KIND_OF.some(([re, kinds]) => re.test(name) && kinds.includes(kind));
// Затверджений документ: «(далі – Порядок)», «(далі – Положення про …)», «(далі – Ліцензійні умови)».
const ALIAS_DOC = /^(?:Порядок|Положення|Правила|Інструкція|Перелік|Статут|Регламент|Методика|Вимоги|Тимчасов\p{L}*|Технічн\p{L}*\s+регламент|Ліцензійн\p{L}*\s+умов)/u;
// Скорочення кодексу: «(далі – ПКУ)», «(далі – КЗпП)» — щонайменше дві великі літери, без пробілів.
const DOC_WORD = /^(?:порядк|положенн|перелік|правил|інструкці|статут|регламент|методик|вимог|тимчасов)/iu;
const ALIAS_ABBR = /^(?=(?:[^\p{Lu}]*\p{Lu}){2})\p{Lu}\p{L}{1,6}$/u;

/**
 * Знаходить згадки актів України.
 * @param {string} input
 * @param {{codes?: Array<{nreg, title, status}>, annexes?: boolean, regulation?: boolean, unsure?: boolean}} opts — кодекси й Конституція з
 *   переліку документів (для назв у відмінках); annexes — «… і додатка до Закону» в ланцюжку елементів (elementsAnnex), regulation —
 *   Регламент КМУ за назвою, unsure — і згадки, акт яких визначити не можна (mention.unsure — чому), номери з крапкою («42.2»), «розд. IV» і записане без пробілів («п.42.2 ст.42»); усі три — для check_references.
 * @returns {{mentions: Array, selfRefs: Array, drafts: Array, euActs: Array, text: string, lineAt: (pos:number)=>number}}
 *   text — текст після prepareText (у його координатах start/end згадок), lineAt — номер рядка вихідного тексту за позицією в text
 *   mention: {kind, start, end, line, raw, issuer, date, num, title, minjust, elements, elementsRaw, anaphor, aliasOf?, codeCandidates?, gazette? — рік «Відомостей»}
 */
const KMU_REGULATION = /(?<![\p{L}])Регламент(?:у|ом|і)?\s+(?:Кабінету\s+Міністрів\s+України|КМУ|Кабміну)(?![\p{L}])/gu;
const KMU_REGULATION_NREG = '950-2007-п';

export function findReferences(input, { codes = [], elementLimit, annexes = false, regulation = false, unsure = false } = {}) {
  const src = String(input ?? '');
  const { text, map } = prepareText(src);
  const lineAt = lineCounter(src);
  const lineOf = (_t, pos) => lineAt(map[Math.min(pos, map.length - 1)] ?? 0);
  const mentions = [];
  const selfRefs = [];
  const drafts = [];
  const euActs = [];

  // Акти ЄС — окремо, щоб «Рішення Ради (ЄС) …» не стало українським рішенням.
  const euSpans = [];
  for (const m of text.matchAll(EU_SCAN)) {
    if (!EU_MARK.test(m[0])) continue;
    // Початок — останнє слово «Регламент/Директива/Рішення» перед номером: «рішенням Кабінету Міністрів … щодо Регламенту (ЄС) …»
    // не повинно поглинути українське рішення.
    const kinds = [...m[0].matchAll(/(?:(?:Імплементаційн|Делегован)\p{L}*\s+)?(?:Регламент|Директив|Рішенн)\p{L}*/giu)];
    const off = kinds.length ? kinds[kinds.length - 1].index : 0;
    const s = m.index + off;
    euSpans.push([s, m.index + m[0].length]);
    euActs.push({ raw: m[0].slice(off).replace(/\s+/g, ' ').trim(), line: lineOf(text, s), start: s });
  }
  const inEu = (pos) => euSpans.some(([a, b]) => pos >= a && pos < b);

  const words = [...text.matchAll(WORD_RE)].map((m) => ({ w: m[0], s: m.index, e: m.index + m[0].length, st: stem(m[0]) }));
  const wordIndexAt = (pos) => {
    let lo = 0;
    let hi = words.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].e <= pos) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  };
  const prevWord = (pos) => {
    const k = wordIndexAt(pos);
    return k >= 0 ? words[k] : null;
  };
  const nearBefore = (pos) => {
    const pw = prevWord(pos);
    return pw && /^\s*$/.test(text.slice(pw.e, pos)) ? pw : null;
  };

  const taken = []; // [початок, кінець] назв кодексів і Конституції
  const loose = []; // «Пунктом 9 Порядку визначено, що …, затверджених постановою …» — елементи документів без повної назви
  const unsureMention = (kind, x, why) => ({
    kind, start: x.start, end: x.end, line: lineOf(text, x.start), raw: text.slice(x.start, x.end).replace(/\s+/g, ' ').trim(),
    issuer: null, date: null, num: null, title: null, minjust: null, elements: x.refs, elementsRaw: x.raw, anaphor: false, unsure: why,
  });
  // Кодекси, Конституція й акти ЄС, які вже знайдено: де починаються і де закінчуються їхні назви (elementsBefore).
  const knownActs = {
    startsAt: (pos) => taken.some(([a]) => a === pos) || euSpans.some(([a]) => a === pos),
    endsAt: (pos) => taken.some(([, b]) => b === pos) || euSpans.some(([, b]) => b === pos),
  };
  const addMention = (m, kindStart) => {
    const pw = nearBefore(kindStart);
    const near = pw ? pw.w.toLowerCase() : '';
    if (DRAFT_WORDS.test(near)) {
      // «проєкту постанови Кабінету Міністрів України «Про …»» — сам проєкт, його в базі ще немає.
      drafts.push({ raw: text.slice(pw.s, m.end).replace(/\s+/g, ' ').trim(), line: lineOf(text, pw.s) });
      return null;
    }
    if (SELF_WORDS.has(near) && !m.num && !m.date && !m.title) {
      selfRefs.push({ raw: text.slice(pw.s, m.end).trim(), line: lineOf(text, pw.s) });
      return null;
    }
    const anaphor = ANAPHOR_WORDS.has(near) && !m.num && !m.date && !m.title;
    const el = elementsBefore(text, anaphor ? pw.s : kindStart, { limit: elementLimit, annexes, acts: knownActs, unsure });
    if (el.loose) loose.push(el.loose);
    // «Пункті 2 зазначеного Законом», «пункту 2 розділу I постановою …»: елемент — з іншої колонки таблиці.
    const kindWord = text.slice(kindStart, m.end);
    const crossed = unsure && el.refs.length > 0 && anaphor && !sameCase(near, kindWord);
    const torn = unsure && el.refs.length > 0 && !crossed && !el.docName && INSTRUMENTAL.test(kindWord);
    const noArticle = torn && ['law', 'code', 'constitution'].includes(m.kind) && !el.refs.some((r) => /(?:статт|розділ|глав|книг|параграф)/iu.test(r)) ? 'не названо статті; ' : '';
    const tornWord = kindWord.split(/\s/u).find((w) => /^(?:закон|постанов|розпорядженн|указ|наказ|рішенн|кодекс|конституц)/iu.test(w)) || kindWord;
    // Лише додаток без елементів («додатку 2 до постанови …») — згадка, як і раніше, від назви акта: «додаток … до» перед нею
    // читає розбір змін (parseHeader).
    const start = el.refs.length && el.start != null && el.start < kindStart ? el.start : anaphor ? pw.s : kindStart;
    const mention = {
      ...m,
      start,
      line: lineOf(text, start),
      raw: text.slice(start, m.end).replace(/\s+/g, ' ').trim(),
      elements: el.refs,
      elementsRaw: el.raw,
      elementsUncertain: torn && !el.uncertain ? `${noArticle}${wrongCase(tornWord)}` : el.uncertain,
      elementsMore: el.more,
      ...(crossed ? { unsure: `не вдалося визначити акт: «${near}» і «${tornWord}» — у різних відмінках; ${TWO_COLUMNS}` } : {}),
      ...(el.stray ? { elementsStray: el.stray } : {}),
      ...(el.strayNote ? { elementsStrayNote: el.strayNote } : {}),
      ...(el.annex ? { elementsAnnex: el.annex } : {}),
      ...(el.docName ? { elementsDoc: el.docName } : {}),
      ...(el.docUnsure ? { elementsDocUnsure: true } : {}),
      ...(el.docFull ? { elementsDocFull: el.docFull } : {}),
      ...(el.approvedDocs ? { approvedDocs: el.approvedDocs } : {}),
      ...(el.approvedFull ? { approvedFull: el.approvedFull } : {}),
      ...(el.unread ? { elementsUnread: el.unread } : {}),
      anaphor,
    };
    mentions.push(mention);
    return mention;
  };

  // 1. Кодекси, Конституція й «Основи законодавства …» — за назвами з переліку документів, у будь-якому відмінку.
  const prepared = prepareCodes(codes);
  if (prepared.length) {
    const joined = joinedStems(prepared);
    for (let k = 0; k < words.length; k++) {
      const st = words[k].st;
      if (!st.startsWith('коде') && !st.startsWith('конс') && !st.startsWith('осно')) continue;
      let best = null;
      for (const c of prepared) {
        const p = c.stems.findIndex((x) => x.startsWith('коде') || x.startsWith('конс') || x.startsWith('осно'));
        if (p < 0) continue;
        const from = k - p;
        if (from < 0 || from + c.stems.length > words.length) continue;
        let ok = true;
        for (let j = 0; j < c.stems.length && ok; j++) ok = (joined(words[from + j].w) ?? words[from + j].st) === c.stems[j];
        if (!ok) continue;
        // Слова мають іти підряд (лише пробіли між ними).
        for (let j = from; j < from + c.stems.length - 1 && ok; j++) ok = /^\s+$/.test(text.slice(words[j].e, words[j + 1].s));
        if (!ok) continue;
        if (!best || c.stems.length > best.len) best = { len: c.stems.length, from, list: [c] };
        else if (c.stems.length === best.len && best.from === from) best.list.push(c);
      }
      if (!best) continue;
      const s = words[best.from].s;
      const e = words[best.from + best.len - 1].e;
      if (inEu(s)) continue;
      // «Основи законодавства України про …» у базі Ради — закони.
      const kind = /^Основи /u.test(best.list[0].title) ? 'law' : best.list[0].stems.some((x) => x.startsWith('конс')) && !best.list[0].stems.some((x) => x.startsWith('коде')) ? 'constitution' : 'code';
      const req = readRequisites(text, e);
      const hasReq = req.date || req.num;
      addMention(
        {
          kind,
          end: hasReq ? req.end : e,
          issuer: null,
          date: hasReq ? req.date : null,
          num: hasReq ? req.num : null,
          title: best.list[0].title,
          titleFromCode: true,
          minjust: null,
          codeCandidates: best.list.map((c) => c.nreg),
        },
        s,
      );
      taken.push([s, e]);
      k = best.from + best.len - 1;
    }
  }
  const inTaken = (pos) => taken.some(([a, b]) => pos >= a && pos < b);

  // 2. Закони, постанови, розпорядження, укази, накази, рішення — за реквізитами.
  const kindMentions = [];
  for (const m of text.matchAll(KIND_SCAN)) {
    const stemWord = m[1].toLowerCase();
    const ending = m[2].toLowerCase();
    const def = KIND_WORDS.find((k) => k[1] === stemWord);
    if (!def || !def[2].includes(ending)) continue;
    const kindStart = m.index;
    if (inEu(kindStart) || inTaken(kindStart)) continue;
    const kind = def[0];
    const after = kindStart + m[0].length;
    const req = readRequisites(text, after);
    // Акт ЄС, не впійманий загальним шаблоном («Рішення Ради (ЄС) …»).
    if (/^[\s\p{L}]{0,80}\((?:ЄС|ЄЕС|Євратом)\)/u.test(text.slice(after, after + 90))) continue;
    const near = nearBefore(kindStart)?.w.toLowerCase() || '';
    const hasOwn = req.num || req.title || req.minjust || (req.date && (kind === 'law' || req.issuer));
    if (!hasOwn) {
      // «цього Закону», «зазначеної постанови» — без реквізитів.
      if (SELF_WORDS.has(near) || ANAPHOR_WORDS.has(near)) {
        addMention({ kind, end: after, issuer: null, date: null, num: null, title: null, minjust: null }, kindStart);
      }
      continue;
    }
    if (kind === 'law' && req.issuer && !/^Україн/u.test(req.issuer)) {
      // «Закон Республіки Польща …» — не акт України.
      continue;
    }
    const issuer = kind === 'law' ? null : req.issuer;
    const gazette = kind === 'law' && req.title ? gazetteYear(text, req.end) : null;
    const first = addMention({ kind, end: req.end, issuer, date: req.date, num: req.num, title: req.title, minjust: req.minjust, ...(gazette && { gazette }) }, kindStart);
    if (first) kindMentions.push({ m: first, kindStart });
    let pos = req.end;
    // «постанов Кабінету Міністрів України від … № 1500 і від … № 205» — ще одні реквізити того самого виду й видавця.
    for (let guard = 0; guard < 10; guard++) {
      const t = text.slice(pos, pos + 700);
      const sep = t.match(/^(?:\s*,\s*(?:а\s+також\s+|та\s+|і\s+)?|\s+(?:і|та|й)\s+)(?=від\s)/);
      if (!sep) break;
      const r2 = readRequisites(text, pos + sep[0].length, { issuer: false });
      if (!r2.date || !r2.num) break;
      const s = pos + sep[0].length;
      mentions.push({
        kind, start: s, end: r2.end, line: lineOf(text, s), raw: text.slice(s, r2.end).replace(/\s+/g, ' ').trim(),
        issuer, date: r2.date, num: r2.num, title: r2.title, minjust: r2.minjust, elements: [], elementsRaw: '', anaphor: false,
      });
      pos = r2.end;
    }
    // «законів України «Про X» і «Про Y»» — кожна назва окремо.
    for (let guard = 0; guard < 10; guard++) {
      const t = text.slice(pos, pos + 700);
      const sep = t.match(/^(?:\s*,\s*|\s+(?:і|та|й)\s+)/);
      if (!sep || !isQuote(t[sep[0].length])) break;
      const q = readQuoted(t, sep[0].length);
      // Лише назва («Про Y», «Деякі питання …»), а не цитата норми після реквізитів («… № 950, «Якщо …»»).
      if (!q || !TITLE_LIKE.test(q.title)) break;
      const s = pos + sep[0].length;
      mentions.push({
        kind, start: s, end: pos + q.end, line: lineOf(text, s), raw: t.slice(sep[0].length, q.end),
        issuer: null, date: null, num: null, title: q.title, minjust: null, elements: [], elementsRaw: '', anaphor: false,
        ...(kind === 'law' && gazetteYear(text, pos + q.end) ? { gazette: gazetteYear(text, pos + q.end) } : {}),
      });
      pos += q.end;
    }
  }

  // 2б. Регламент Кабінету Міністрів України без реквізитів («п. 5 § 33 Регламенту КМУ»): його затверджено постановою
  // від 18 липня 2007 р. № 950 (nreg 950-2007-п) — згадка цього акта за назвою, як кодексу (реквізитів у тексті немає —
  // їх і не звіряємо); елементи — у затвердженому Регламенті. З реквізитами («…, затвердженого постановою … № 950») його
  // вже знайдено вище.
  for (const m of regulation ? text.matchAll(KMU_REGULATION) : []) {
    const s = m.index;
    const e = s + m[0].length;
    if (inEu(s) || inTaken(s) || mentions.some((x) => s >= x.start && s < x.end)) continue;
    if (/^[\s,]*(?:що\s+)?затверджен/iu.test(text.slice(e, e + 40))) continue;
    const mention = addMention({ kind: 'resolution', end: e, issuer: null, date: null, num: null, title: null, titleFromCode: true, minjust: null, codeCandidates: [KMU_REGULATION_NREG] }, s);
    if (mention) mention.elements = mention.elements.map((r) => (/\sРегламент\p{L}*$/u.test(r) ? r : `${r} Регламенту`));
  }

  // 3. Скорочені назви: «Закон України «Про …» (далі – Закон № 771)» → далі «статті 25 Закону № 771» — той самий акт.
  const aliases = [];
  /**
   * Скорочення акта, якого сервер не прив'язав (#252): «пункт 1 Закону» після нього — «не вдалося визначити», а не мовчання. Лише коли людина
   * могла б подумати на інший акт: так само скорочено акт вище, або перед визначенням у тому самому реченні названо акт. «Порядок …
   * (далі – Порядок)» самого проєкту — ні: чужого акта там немає. Слова з номером («Закон № 771») — згадка й без скорочення.
   */
  const unclearAlias = (a) => {
    const [kindRe, kind] = ALIAS_KIND_OF.find(([re]) => ALIAS_KIND.test(a.name) && re.test(a.name)) || [];
    if (!a.stems.length || (kind ? /\d/u.test(a.name) : !ALIAS_DOC.test(a.name))) return null;
    const above = aliases.some((x) => !x.rejected && x.name === a.name && x.defEnd <= a.defStart);
    const near = () => mentions.some((m) => m.end <= a.defStart && (!kind || kind.includes(m.kind)) && (kind || /^(?:\s*\((?:[^()]|\([^()]*\))*\))*\s*$/u.test(text.slice(m.end, a.defStart)))
      && !/\n|[.;]\s+(?=\p{Lu})/u.test(text.slice(m.end, a.defStart)));
    // «Закон України про вигадані пасіки (далі – Закон)»: акт у реченні названо, а розпізнати його сервер не зміг. «Проєкт Закону … (далі – Закон)» — ні.
    const unknown = () => {
      const s = text.slice(Math.max(0, a.defStart - 400), a.defStart).split(/\n|[.;]\s+(?=\p{Lu})/u).pop();
      const act = [...s.matchAll(/(?<!\p{L})\p{Lu}\p{L}+/gu)].filter((x) => kindRe.test(x[0]) && (ACT_WORD.test(x[0]) || /^Кодекс\p{L}{0,3}$/u.test(x[0]))).pop();
      const before = act && s.slice(0, act.index).trim().split(/\s+/u).pop().toLowerCase();
      return act && !DRAFT_WORDS.test(before) && !SELF_WORDS.has(before);
    };
    if (!above && !near() && !(kind && unknown())) return null;
    return {
      type: kind ? 'kind' : 'doc', single: a.stems.length === 1, words: a.name.match(WORD_RE) || [], target: { kind: kind?.[0] || 'resolution' },
      unsure: `не вдалося визначити, який акт скорочено названо «${a.name}» (скорочення — у рядку ${lineOf(text, a.defStart + 1)})`,
    };
  };
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    const d = aliasDefAfter(text, m.end);
    if (!d) continue;
    const name = aliasName(d.name);
    const st = stems(name);
    if (!st.length) continue;
    const single = st.length === 1;
    // Акти, названі в дужці перед «далі»: «(в редакції Закону … № 9009-VIII) (далі – Закон № 9009-VIII)» — скорочено саме той закон.
    const inner = mentions.filter((x) => x.start >= m.end && x.end <= d.start);
    const no = name.match(/(?:№|N|\s)\s*(\d[\p{L}\d/-]*)/u)?.[1];
    let target = m;
    if (no && d.start !== m.end && !(m.num && sameNo(m.num, no))) {
      const own = inner.find((x) => x.num && sameNo(x.num, no));
      if (own && ALIAS_DOC.test(name)) continue;
      if (own) target = own;
      else if (m.num && !ALIAS_DOC.test(name)) continue;
    }
    // «(в редакції Закону … № 9009-VIII, далі – Закон)»: котрий із двох законів, не видно (unclearAlias).
    if (!no && d.inside && inner.some((x) => kindFits(name, x.kind) && /^[\s,;]*$/u.test(text.slice(x.end, d.start)))) continue;
    let type = null;
    if (ALIAS_ABBR.test(name)) {
      // Абревіатура — лише кодексу чи Конституції («Податкового кодексу України (далі – ПКУ)»): «(далі – МБРР)» після
      // іншої згадки — не акт.
      if (m.kind === 'code' || m.kind === 'constitution') type = 'abbr';
    } else if (ALIAS_DOC.test(name)) type = 'doc';
    else if (ALIAS_KIND.test(name)) {
      // «(далі – Закон)», «(далі – Закон № 771)» — лише якщо вид збігається з видом згадки.
      if (kindFits(name, target.kind)) type = 'kind';
    } else if (ALIAS_KIND_LOW.test(name) && /\d/u.test(name) && kindFits(name, target.kind)) type = 'kind'; // «(далі – постанова № 376)»
    if (!type) continue;
    const { start: defStart, end: defEnd } = d;
    const alias = { name, stems: st, words: name.match(WORD_RE) || [], type, single, target, defStart, defEnd };
    const isLaw = (x) => ['law', 'code', 'constitution'].includes(x.kind);
    if (type === 'doc' && !m.elementsDoc && !APPROVED_AT_END.test(text.slice(Math.max(0, m.start - 60), m.start))) {
      // «Порядку … вимог Закону … (далі – Порядок 9427), затвердженого постановою … № 9427»: закон — у назві Порядку, а затверджено його
      // постановою, названою далі.
      const ap = text.slice(defEnd, defEnd + 60).match(/^[\s,]*(?:що\s+)?затверджен\p{L}*\s+/iu);
      const by = ap && kindMentions.find((x) => x.kindStart === defEnd + ap[0].length)?.m;
      if (by) {
        aliases.push({ ...alias, target: by, attach: !isLaw(by), docName: isLaw(by) ? null : aliasedName(text, m, name) });
        continue;
      }
      // «Порядок контролю за додержанням вимог Закону … (далі – Порядок)»: чим його затверджено, не сказано. Не закон — у законі не шукаємо.
      if (isLaw(m) && aliasedName(text, m, name)) {
        aliases.push({ ...alias, attach: false, docName: null, unsure: `не вдалося визначити, який акт затвердив документ, скорочено названий «${name}»` });
        continue;
      }
    }
    // «пункт 5 Порядку» — пункт затвердженого документа, а не самої постанови (для закону чи кодексу — сам акт).
    const attach = type === 'doc' && !isLaw(m);
    aliases.push({ ...alias, attach, docName: attach ? approvedName(text, m.start, name) || namedInMention(m, name) : null });
  }
  // Визначення, яких сервер не прийняв («(далі – Закон)» після постанови чи після нерозпізнаного акта), теж закривають
  // попереднє однойменне скорочення: «пункт 1 Закону» після них — сумнів, а не попередній закон.
  for (const d of text.matchAll(ALIAS_DEF_ANY)) {
    if (aliases.some((a) => d.index >= a.defStart && d.index < a.defEnd)) continue;
    const name = aliasName(d[1]);
    if (!d[0].startsWith('(') && !(isAliasName(name) && insideParen(text, d.index))) continue;
    aliases.push({ name, stems: stems(name), rejected: true, defStart: d.index, defEnd: d.index + d[0].length });
  }
  aliases.sort((a, b) => a.defStart - b.defStart);
  if (unsure) for (const a of aliases) if (a.rejected) Object.assign(a, unclearAlias(a));
  if (aliases.some((a) => !a.rejected || a.unsure)) {
    const aliasSpans = [];
    // Довше скорочення першим: «статтею 3 Закону про інше» — не «Закон».
    const byLength = aliases.filter((x) => !x.rejected || x.unsure).sort((x, y) => y.stems.length - x.stems.length);
    for (let k = 0; k < words.length; k++) {
      for (const a of byLength) {
        if (words[k].s < a.defEnd) continue;
        if (k + a.stems.length > words.length) continue;
        let ok = true;
        for (let j = 0; j < a.stems.length && ok; j++) ok = words[k + j].st === a.stems[j] && sameWord(words[k + j].w, a.words[j]);
        for (let j = k; j < k + a.stems.length - 1 && ok; j++) ok = /^[\s№]+$/.test(text.slice(words[j].e, words[j + 1].s));
        if (!ok) continue;
        // Скорочення з великої літери — лише з великої («статті 17 Закону»; «технічних регламентів» — не «Технічний регламент»),
        // абревіатура — дослівно.
        if ((a.single || a.type === 'doc') && /^\p{Lu}/u.test(a.name) && !/^\p{Lu}/u.test(words[k].w)) continue;
        if (a.type === 'abbr' && words[k].w !== a.name) continue;
        // Слово всередині визначення іншого скорочення («… (далі – Закон)») — не вживання.
        if (aliases.some((x) => words[k].s >= x.defStart && words[k].s < x.defEnd)) continue;
        // «проєкту Закону», «цього Закону», «зазначеного Закону» — не скорочення.
        const near = nearBefore(words[k].s)?.w.toLowerCase() || '';
        if (a.single && (DRAFT_WORDS.test(near) || SELF_WORDS.has(near) || ANAPHOR_WORDS.has(near))) continue;
        // Слово всередині іншої згадки — частина тієї згадки, а не скорочення: «пункту 4 Положення про …, затвердженого постановою
        // … № 2», назва «Про внесення змін до пункту 3 Порядку …», «Закону України «Про …»». Виняток — сама згадка «Закону № 771»,
        // що і є вживанням скорочення «Закон № 771» (її замінить скорочення).
        const e1 = words[k + a.stems.length - 1].e;
        if (mentions.some((x) => !x.aliasOf && words[k].s >= x.start && words[k].s < x.end
          && !kindMentions.some((y) => y.m === x && y.kindStart === words[k].s && x.end <= e1))) continue;
        // За однослівним скороченням іде власна назва чи реквізити («Закону про …», «Закону України …», «Закону Республіки …»,
        // «Положення про …», «Закону від …», «Закону № …», «Закону «…»») — це інший акт.
        if (a.single && /^\s*(?:про\s|України|Республіки|від\s|№|N\s|[«“„"])/u.test(text.slice(e1, e1 + 12))) continue;
        // Наступна згадка того самого скорочення після нового визначення — до нового акта (визначення ближче).
        const own = aliases.filter((x) => x.name === a.name && x.defEnd <= words[k].s).pop();
        if (own !== a) continue;
        const s = words[k].s;
        const e = words[k + a.stems.length - 1].e;
        if (inEu(s) || inTaken(s)) continue;
        aliasSpans.push([s, e]);
        // Вид документа в скороченні: «Порядком», «Технічним регламентом», але не «Переліку систем».
        const docWord = words.slice(k, k + a.stems.length).find((x) => DOC_WORD.test(x.w))?.w || words[k].w;
        const inWrongCase = ALIAS_INSTRUMENTAL.test(docWord) ? docWord : null;
        const el = elementsBefore(text, s, { limit: elementLimit, annexes, acts: knownActs, unsure });
        if (el.loose) loose.push(el.loose);
        if (a.unsure) {
          if (unsure && el.refs.length) mentions.push(unsureMention(a.target.kind, { ...el, end: e }, a.unsure));
          // «П. 2а Закону»: ні чий це закон, ні що за пункт, — теж сказати, а не мовчати (#252).
          else if (unsure && el.unread) mentions.push({ ...unsureMention(a.target.kind, { ...el, start: s, end: e }, a.unsure), raw: `${el.unread} ${text.slice(s, e).replace(/\s+/g, ' ')}`, elementsUnread: el.unread });
          k += a.stems.length - 1;
          break;
        }
        // Нове скорочення без елемента («відповідно до Закону», «Технічним регламентом») нічого не додає до перевірки — не згадка.
        // «Закону № 771», «постанови № 376» — згадка й без елемента: інакше лишилася б нерозпізнаною згадкою з номером.
        if ((a.single || a.type !== 'kind') && !el.refs.length && !el.unread) {
          k += a.stems.length - 1;
          break;
        }
        const start = el.refs.length && el.start != null ? el.start : s;
        // Для пошуку в затвердженому документі — слово, за яким його знаходить locate («Технічного регламенту» → «регламенту»).
        const refs = a.attach ? el.refs.map((r) => `${r} ${docWord}`) : el.refs;
        mentions.push({
          kind: a.target.kind, start, end: e, line: lineOf(text, start), raw: text.slice(start, e).replace(/\s+/g, ' ').trim(),
          issuer: null, date: null, num: null, title: null, minjust: null, elements: refs, elementsRaw: el.raw, elementsMore: el.more, anaphor: false,
          elementsUncertain: el.uncertain || (unsure && el.refs.length && !el.docName && inWrongCase ? wrongCase(inWrongCase) : undefined),
          ...(el.stray ? { elementsStray: el.stray } : {}), ...(el.strayNote ? { elementsStrayNote: el.strayNote } : {}), elementsAnnex: el.annex, ...(a.docName || el.docName ? { elementsDoc: a.docName || el.docName } : {}), ...(el.docUnsure && !a.docName ? { elementsDocUnsure: true } : {}), ...(el.docFull && !a.docName ? { elementsDocFull: el.docFull } : {}), ...(el.approvedDocs ? { approvedDocs: el.approvedDocs } : {}), ...(el.approvedFull ? { approvedFull: el.approvedFull } : {}), ...(el.unread ? { elementsUnread: el.unread } : {}), aliasOf: a.target, aliasName: a.name,
        });
        k += a.stems.length - 1;
        break;
      }
    }
    // Згадки «Закону № 771», що є скороченням, — не окремі акти; визначення «(далі – Закон № 771)» — теж.
    const drop = new Set();
    for (const { m, kindStart } of kindMentions) {
      if (aliasSpans.some(([a, b]) => kindStart >= a && kindStart < b) || aliases.some((x) => !x.rejected && kindStart >= x.defStart && kindStart < x.defEnd)) drop.add(m);
    }
    for (let k = mentions.length - 1; k >= 0; k--) if (drop.has(mentions[k])) mentions.splice(k, 1);
  }

  // «Пунктом 9 Порядку визначено, що …»: скорочення «(далі – Порядок)» немає, а в реченні затверджено інший документ.
  for (const x of unsure ? loose : []) {
    if (mentions.some((m) => m.start < x.end && m.end > x.start)) continue;
    mentions.push(unsureMention('resolution', x, `не вдалося визначити, про який документ мова: «${x.word}» названо без повної назви, а затверджено в цьому реченні інший документ`));
  }

  mentions.sort((a, b) => a.start - b.start);
  const srcLines = src.split(/\r\n|\n|\r/);
  for (const m of mentions) {
    if (!m.elements.length) continue;
    const digits = [...new Set([...tornDigits(srcLines, m.line, lineOf(text, m.start + m.elementsRaw.length)), ...(m.elementsStray || [])])];
    if (digits.length) m.elementsDigits = digits;
  }
  return { mentions, selfRefs, drafts, euActs, text, lineAt: (pos) => lineOf(text, pos) };
}
