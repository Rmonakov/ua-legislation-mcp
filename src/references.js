// Розпізнавання згадок актів України в тексті проєкту акта чи висновку (етап 0.2б).
// Модуль не звертається до мережі: лише розбирає текст. Визначення nreg і перевірка — у check-references.js.
// Форми посилань — docs/DEVELOPMENT.md, розділ 5.1; структурні елементи — розділ 5.2.

import { ordinalValue } from './structure.js';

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
  if (!isQuote(text[i]) || text[i] === '»' || text[i] === '”') return null;
  let depth = 0;
  for (let k = i; k < text.length && k - i <= maxLen; k++) {
    const c = text[k];
    if (c === '\n') return null;
    if (!isQuote(c)) continue;
    const prev = text[k - 1];
    const next = text[k + 1];
    let opener;
    if (c === '«' || c === '„') opener = true;
    else if (c === '»' || c === '”') opener = false;
    else opener = (k === i || prev == null || /[\s(«„“"]/.test(prev)) && (isWordChar(next) || isQuote(next));
    if (k === i) opener = true;
    depth += opener ? 1 : -1;
    if (depth === 0) {
      const title = text.slice(i + 1, k).replace(/\s+/g, ' ').trim();
      return title ? { title, end: k + 1 } : null;
    }
  }
  return null;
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
  ['resolution', 'постанов', ['а', 'и', 'і', 'у', 'ою', 'ам', 'ами', 'ах']],
  ['kmu_order', 'розпорядженн', ['я', 'ям', 'ю', 'ями', 'ях']],
  ['decree', 'указ', ['', 'у', 'ом', 'і', 'и', 'ів', 'ами']],
  ['order', 'наказ', ['', 'у', 'ом', 'і', 'и', 'ів', 'ами', 'ах']],
  ['decision', 'рішенн', ['я', 'ям', 'ю', 'ями', 'ях']],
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

// ─── Акти ЄС (перевіряє eu-law-ua-mcp) ─────────────────────────────────────

const EU_MARK = /\((?:ЄС|ЄЕС|Євратом|ЄСВС)\)|\b\d{2,4}\/\d{1,4}\/(?:ЄС|ЄЕС|ЄСВС|Євратом)(?![\p{L}])/u;
const EU_SCAN = /(?<![\p{L}])(?:(?:Імплементаційн|Делегован)\p{L}*\s+)?(?:Регламент|Директив|Рішенн)\p{L}*[^.;\n]{0,160}?(?:\((?:ЄС|ЄЕС|Євратом)\)\s*(?:№\s*)?\d{1,4}\/\d{1,4}|(?:№\s*)?\d{2,4}\/\d{1,4}\/(?:ЄС|ЄЕС|ЄСВС|Євратом)(?![\p{L}]))/giu;

// ─── Структурні елементи перед назвою акта ─────────────────────────────────

const ELEM_RE = /^(підпункт|пункт|підрозділ|розділ|статт|стате|частин|абзац|глав|параграф|примітк|книг)\p{L}*$/iu;
const ELEM_ABBR = { 'ст.': 'статті', 'ч.': 'частини', 'п.': 'пункту', 'пп.': 'підпункту', 'підп.': 'підпункту', 'абз.': 'абзацу', 'розд.': 'розділу' };
const ATTACH_RE = /^(Порядк|Положенн|Правил|Інструкці|Перелік|Статут|Регламент|Методик|Вимог|Технічн)\p{L}*$/u;
const APPROVED_RE = /^затверджен\p{L}*$/iu;
const CONNECT = new Set(['і', 'та', 'й', ',', 'або', 'чи']);
const RANGE_DASH = /^[–—-]$/;

const stripEdge = (t) => t.replace(/^[(\[]+/, '').replace(/[,;:)\]]+$/, '');

function numToken(tok) {
  const t = stripEdge(tok);
  if (/^\d+(?:[-‐]\d+|[¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:⁻[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*)*(?:-[а-яієїґ])?$/iu.test(t)) return { num: t };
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

/**
 * Ланцюжок елементів, що стоїть безпосередньо перед назвою акта: «пункту 3 частини першої статті 23», «статей 5 і 7»,
 * «пункту 14 Порядку …, затвердженого». Повертає посилання для locate (по одному на кожен елемент переліку).
 */
export function elementsBefore(text, pos) {
  const none = { refs: [], raw: '', start: null };
  const from = Math.max(0, pos - 500);
  let pre = text.slice(from, pos);
  let preStart = from;
  // Лише в межах речення: після останнього «;», переходу рядка чи крапки перед великою літерою.
  const dot = [...pre.matchAll(/\.\s+(?=\p{Lu})/gu)].pop();
  const cut = Math.max(pre.lastIndexOf('\n'), pre.lastIndexOf(';'), dot ? dot.index : -1);
  if (cut >= 0) {
    pre = pre.slice(cut + 1);
    preStart += cut + 1;
  }
  const tokens = [...pre.matchAll(/[«„“"][^«»„“”"\n]{1,200}[»“”"][,]?|\S+/g)].map((m) => ({ t: m[0], at: m.index }));
  let i = tokens.length - 1;
  // Анафора між елементом і видом акта («статті 23 зазначеного Закону»).
  if (i >= 0 && ANAPHOR_WORDS.has(tokens[i].t.toLowerCase())) i--;
  let attachment = null;
  if (i >= 0 && APPROVED_RE.test(stripEdge(tokens[i].t))) {
    // «… пункту 14 Порядку ведення Реєстру, затвердженого постановою …»
    for (let k = i - 1; k >= Math.max(0, i - 40); k--) {
      const w = stripEdge(tokens[k].t);
      if (ATTACH_RE.test(w)) {
        attachment = w;
        i = k - 1;
        break;
      }
    }
    if (!attachment) return none;
  }
  // Ланцюжок справа наліво: номери, сполучники, назви елементів; назви розділів у лапках пропускаємо.
  const chain = [];
  for (; i >= 0; i--) {
    const tok = tokens[i].t;
    const low = tok.toLowerCase();
    const bare = stripEdge(tok);
    const abbr = ELEM_ABBR[low] || ELEM_ABBR[bare.toLowerCase()];
    const num = numToken(tok);
    if (abbr || ELEM_RE.test(bare)) chain.unshift({ elem: abbr || bare.toLowerCase().replace(/^стате\p{L}*/u, 'статті'), idx: i });
    else if (num) chain.unshift({ ...num, idx: i });
    else if (CONNECT.has(low.replace(/,$/, '')) || tok === ',') chain.unshift({ conn: true, idx: i });
    else if (RANGE_DASH.test(tok)) chain.unshift({ dash: true, idx: i });
    else if (/^[«„“"].{2,}[»“”"],?$/u.test(tok) && i > 0 && numToken(tokens[i - 1].t)) continue;
    else break;
  }
  while (chain.length && !chain[0].elem) chain.shift();
  if (!chain.length) return none;
  // Групи: назва елемента + номери (перелік, діапазон).
  const groups = [];
  for (let k = 0; k < chain.length; k++) {
    const t = chain[k];
    if (t.elem) {
      groups.push({ elem: t.elem, nums: [], idx: t.idx });
      continue;
    }
    const g = groups[groups.length - 1];
    if (t.tens) {
      const next = chain[k + 1];
      const v = next?.num && ordinalValue(stripEdge(next.num));
      if (v && v < 10) {
        g.nums.push(`${t.tens === 20 ? 'двадцять' : 'тридцять'} ${next.num}`);
        k++;
      }
      continue;
    }
    if (t.range) {
      const [a, b] = t.range;
      for (let n = a; n <= b && n - a < 20; n++) g.nums.push(String(n));
      continue;
    }
    if (t.dash) {
      const prev = g.nums[g.nums.length - 1];
      const next = chain[k + 1];
      if (prev && next?.num && /^\d+$/.test(prev) && /^\d+$/.test(next.num)) {
        for (let n = Number(prev) + 1; n <= Number(next.num) && n - Number(prev) < 20; n++) g.nums.push(String(n));
        k++;
      }
      continue;
    }
    if (t.num) g.nums.push(t.num);
  }
  // Назва елемента без номера («статті Закону») — посилання неповне; лишаємо лише повний хвіст ланцюжка.
  let lastEmpty = -1;
  groups.forEach((g, k) => {
    if (!g.nums.length) lastEmpty = k;
  });
  const used = groups.slice(lastEmpty + 1);
  if (!used.length) return none;
  // Розгортання переліків: «пунктів 2 і 3 частини першої» → два посилання (не більше 20).
  let refs = [''];
  for (const g of used) {
    const next = [];
    for (const r of refs) for (const n of g.nums) next.push(`${r}${r ? ' ' : ''}${g.elem} ${n}`);
    refs = next.slice(0, 20);
  }
  if (attachment) refs = refs.map((r) => `${r} ${attachment}`);
  const start = preStart + tokens[used[0].idx].at;
  return { refs, raw: text.slice(start, pos).replace(/\s+/g, ' ').trim(), start };
}

// ─── Реквізити після виду акта ─────────────────────────────────────────────

const DATE_AT = new RegExp(`^від\\s+${DATE_SRC}`, 'iu');
const DATE_PLAIN_AT = new RegExp(`^${DATE_SRC}`, 'iu');
const NUM_AT = /^(?:№|N|No\.?)\s*([\p{L}\d](?:[\p{L}\d/-]|[-‐–](?=[\p{L}\d]))*)/u;
const MINJUST_AT = /^зареєстрован\p{L}*\s+(?:в|у)\s+Міністерстві\s+юстиції(?:\s+України)?\s+/iu;
const ISSUER_STOP = /^(від|№|N|за|про|щодо|і|та|й|або|у|в|на|до|з|із|зі|яким|якою|який|яка|які|що|це)$/i;
const ISSUER_SMALL = /^(і|та|й|з|із|у|в|при|для)$/i;
const SEP_AT = /^[\s,]+/;

/**
 * Видавець після виду акта: «Кабінету Міністрів України», «Міністерства освіти і науки України», «Мінцифри».
 * Починається з великої літери і закінчується словом з великої літери; не переходить на інший рядок.
 */
function readIssuer(t) {
  // Кілька видавців через кому («Міністерства юстиції України, Міністерства охорони здоров'я») — кома лише перед великою літерою.
  const re = /[ \t]*(,[ \t]*)?([\p{L}’'ʼ-]+)/uy;
  let pos = 0;
  let lastCapEnd = -1;
  let capCount = 0;
  let allEnd = -1;
  const words = [];
  for (let k = 0; k < 25; k++) {
    re.lastIndex = pos;
    const m = re.exec(t);
    if (!m) break;
    const w = m[2];
    const cap = /^\p{Lu}/u.test(w);
    if (k === 0 && (m[1] || !cap)) break;
    if (m[1] && !cap) break;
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
  if (/^[\s,]*(?:від\s|№|N\s|[«"„“])/u.test(t.slice(allEnd))) return { issuer: words.join(' '), len: allEnd };
  return { issuer: words.slice(0, capCount).join(' '), len: lastCapEnd };
}

function readRequisites(text, at) {
  const r = { date: null, num: null, title: null, minjust: null, issuer: null, end: at };
  let pos = at;
  const tail = () => text.slice(pos, pos + 700);
  // Видавець (для закону — «України»).
  const iss = readIssuer(tail());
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
    } else if (!r.title && isQuote(s[0]) && (m = readQuoted(s, 0))) {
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
    .filter((c) => c.stems.length >= 2);
}

// ─── Головна функція ───────────────────────────────────────────────────────

function lineOf(text, pos) {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** Текст з .docx/PDF: нерозривні пробіли, м'які переноси, «N» замість «№». */
export function normalizeInput(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[    ]/g, ' ')
    .replace(/­/g, '');
}

/**
 * Знаходить згадки актів України.
 * @param {string} text
 * @param {{codes?: Array<{nreg, title, status}>}} opts — кодекси й Конституція з переліку документів (для назв у відмінках)
 * @returns {{mentions: Array, selfRefs: Array, euActs: Array}}
 *   mention: {kind, start, end, line, raw, issuer, date, num, title, minjust, elements, elementsRaw, anaphor, codeCandidates?}
 */
export function findReferences(input, { codes = [] } = {}) {
  const text = normalizeInput(input);
  const mentions = [];
  const selfRefs = [];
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
  const prevWord = (pos) => {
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
    return ans >= 0 ? words[ans] : null;
  };

  const addMention = (m, kindStart) => {
    const pw = prevWord(kindStart);
    const between = pw ? text.slice(pw.e, kindStart) : '';
    const near = pw && /^\s*$/.test(between) ? pw.w.toLowerCase() : '';
    if (SELF_WORDS.has(near) && !m.num && !m.date && !m.title) {
      selfRefs.push({ raw: text.slice(pw.s, m.end).trim(), line: lineOf(text, pw.s) });
      return;
    }
    const anaphor = ANAPHOR_WORDS.has(near) && !m.num && !m.date && !m.title;
    const el = elementsBefore(text, anaphor ? pw.s : kindStart);
    const start = el.refs.length && el.start != null && el.start < kindStart ? el.start : anaphor ? pw.s : kindStart;
    mentions.push({
      ...m,
      start,
      line: lineOf(text, start),
      raw: text.slice(start, m.end).replace(/\s+/g, ' ').trim(),
      elements: el.refs,
      elementsRaw: el.raw,
      anaphor,
    });
  };

  // 1. Кодекси й Конституція — за назвами з переліку документів, у будь-якому відмінку.
  const prepared = prepareCodes(codes);
  const taken = [];
  if (prepared.length) {
    for (let k = 0; k < words.length; k++) {
      const st = words[k].st;
      if (!st.startsWith('коде') && !st.startsWith('конс')) continue;
      let best = null;
      for (const c of prepared) {
        const p = c.stems.findIndex((x) => x.startsWith('коде') || x.startsWith('конс'));
        if (p < 0) continue;
        const from = k - p;
        if (from < 0 || from + c.stems.length > words.length) continue;
        let ok = true;
        for (let j = 0; j < c.stems.length && ok; j++) ok = words[from + j].st === c.stems[j];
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
      const kind = best.list[0].stems.some((x) => x.startsWith('конс')) && !best.list[0].stems.some((x) => x.startsWith('коде')) ? 'constitution' : 'code';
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
    const pw = prevWord(kindStart);
    const near = pw && /^\s*$/.test(text.slice(pw.e, kindStart)) ? pw.w.toLowerCase() : '';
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
    addMention({ kind, end: req.end, issuer: kind === 'law' ? null : req.issuer, date: req.date, num: req.num, title: req.title, minjust: req.minjust }, kindStart);
    // «законів України «Про X» і «Про Y»» — кожна назва окремо.
    if (['ів', 'ами', 'ах', 'ам', 'и', 'ями'].includes(ending) || ending === '') {
      let pos = req.end;
      for (let guard = 0; guard < 10; guard++) {
        const t = text.slice(pos, pos + 700);
        const sep = t.match(/^(?:\s*,\s*|\s+(?:і|та|й)\s+)/);
        if (!sep || !isQuote(t[sep[0].length])) break;
        const q = readQuoted(t, sep[0].length);
        if (!q) break;
        const s = pos + sep[0].length;
        mentions.push({
          kind, start: s, end: pos + q.end, line: lineOf(text, s), raw: t.slice(sep[0].length, q.end),
          issuer: null, date: null, num: null, title: q.title, minjust: null, elements: [], elementsRaw: '', anaphor: false,
        });
        pos += q.end;
      }
    }
  }

  mentions.sort((a, b) => a.start - b.start);
  return { mentions, selfRefs, euActs };
}
