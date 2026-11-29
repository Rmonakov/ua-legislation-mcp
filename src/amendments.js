// Рушій змін (етап 0.2в): розбір інструкцій змін до актів. Модуль не звертається до мережі.
// parseInstructions(text) → перелік інструкцій: акт, елемент, операція, аргументи, рядок у тексті.
// Що не вдалося розібрати однозначно, позначається «не розпізнано» (або «не перевіряється автоматично»), а не вгадується.
// Типові формулювання — docs/DEVELOPMENT.md, розділ 5.3.

import { findReferences, prepareText, readQuoted } from './references.js';
import { normalizeNum, ordinalValue } from './structure.js';

// ─── Елементи ──────────────────────────────────────────────────────────────

const ELEM_KINDS = [
  ['підпункт', 'subpoint'], ['пункт', 'point'], ['підрозділ', 'subsection'], ['розділ', 'section'], ['статт', 'article'],
  ['стате', 'article'], ['частин', 'para'], ['абзац', 'subpara'], ['глав', 'chapter'], ['примітк', 'note'],
];
const NOM = { section: 'розділ', subsection: 'підрозділ', chapter: 'глава', article: 'стаття', para: 'частина', point: 'пункт', subpoint: 'підпункт', item: 'підпункт', subpara: 'абзац', note: 'примітка' };
const GEN = { section: 'розділу', subsection: 'підрозділу', chapter: 'глави', article: 'статті', para: 'частини', point: 'пункту', subpoint: 'підпункту', item: 'підпункту', subpara: 'абзацу', note: 'примітки' };
const RANK = { section: 2, subsection: 3, chapter: 4, article: 6, para: 7, point: 8, subpoint: 9, item: 10, subpara: 11, note: 11 };

/** Вид елемента за словом у будь-якому відмінку: «абзаці» → subpara; інакше null. */
export function elemKind(word) {
  const w = String(word ?? '').toLowerCase();
  for (const [stem, type] of ELEM_KINDS) if (w.startsWith(stem) && /^\p{L}*$/u.test(w)) return type;
  return null;
}

/** Слово елемента в орудному відмінку («абзацом», «статтею», «пунктами») — новий елемент у «доповнити … такого змісту». */
const isInstrumental = (word) => elemKind(word) && /(ом|ами|ою|ею|ями)$/i.test(word);

/** Посилання для structure.locate з кроків (від більшого до меншого): [{point,9},{subpara,3}] → «абзац 3 пункту 9». */
export function toRef(steps) {
  const num = (s) => (/^\p{L}$/u.test(s.num) ? `«${s.num}»` : s.num);
  return [...steps].reverse().map((s, k) => `${k === 0 ? NOM[s.type] : GEN[s.type]} ${num(s)}`).join(' ');
}

/** Об'єднує область із заголовка («у пункті 9:») з елементом інструкції («абзац третій») → «абзац 3 пункту 9». */
export function compose(scope, target) {
  if (!scope?.length) return target;
  if (!target?.length) return scope;
  return RANK[target[0].type] > RANK[scope[scope.length - 1].type] ? [...scope, ...target] : target;
}

const DASH = /^[-–—‐]$/;
const CONNECT = /^(і|та|й|,)$/i;
const PREP = /^(у|в|до|з)$/i;

/** Номер елемента з одного слова: «23», «2¹», «26-5», «VI», ««а»», «третьому». «двадцять» — десятки, далі одиниці. */
function numOf(tok) {
  const t = tok.replace(/[,;:.]+$/, '');
  if (/^\d+(?:-\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:⁻[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*$/u.test(t)) return { num: normalizeNum(t) };
  if (/^[IVXLC]+$/.test(t.replace(/І/g, 'I').replace(/Х/g, 'X'))) return { num: t.replace(/І/g, 'I').replace(/Х/g, 'X'), roman: true };
  const q = t.match(/^[«"„“]([а-щьюяєіїґ])[»"“”]$/u);
  if (q) return { num: q[1] };
  if (/^(двадцять|тридцять)$/i.test(t)) return { tens: /^дв/i.test(t) ? 20 : 30 };
  const v = ordinalValue(t);
  if (v) return { num: String(v), ord: true };
  return null;
}

/**
 * Перелік елементів із фрази в будь-якому відмінку: «абзаци третій-четвертий пункту 26⁵», «абзац четвертий підпункту 1 пункту 8,
 * підпункт 2¹ пункту 9 та підпункт 3 пункту 10». Суворо: невідоме слово (крім прийменника на початку) — відмова.
 * @returns {{ok:true, list: Array<Array<{type,num}>>} | {ok:false, error}}
 */
export function parseTargets(phrase) {
  const raw = String(phrase ?? '').replace(/[’ʼ`´]/g, "'").trim();
  if (!raw) return { ok: false, error: 'немає елемента' };
  // «третій-четвертий», «20–23» — діапазон; «26-5», «5-1» — надрядковий номер, не діапазон.
  const words = raw
    .replace(/,/g, ' , ')
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => {
      const m = w.match(/^(\p{L}+)[-–—](\p{L}+)$/u);
      if (m && ordinalValue(m[1]) && ordinalValue(m[2])) return [m[1], '–', m[2]];
      const d = w.match(/^(\d+)[–—](\d+)$/);
      if (d) return [d[1], '–', d[2]];
      return [w];
    });
  const pieces = [];
  let groups = null;
  let g = null;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (k === 0 && PREP.test(w)) continue;
    const kind = elemKind(w.replace(/[,;:.]+$/, ''));
    if (kind) {
      // Нова частина переліку: «…, підпункт 2¹ пункту 9» — назва елемента після сполучника.
      const prev = words[k - 1];
      if (!groups || (prev && CONNECT.test(prev))) {
        groups = [];
        pieces.push(groups);
      }
      g = { type: kind, nums: [] };
      groups.push(g);
      continue;
    }
    if (!g) return { ok: false, error: `не вдалося прочитати «${raw}»` };
    if (CONNECT.test(w)) continue;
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
    if (DASH.test(w)) {
      const prev = g.nums[g.nums.length - 1];
      let next = numOf(words[k + 1] || '');
      let used = 1;
      if (next?.tens) {
        const u = numOf(words[k + 2] || '');
        next = u?.ord && Number(u.num) < 10 ? { num: String(next.tens + Number(u.num)) } : null;
        used = 2;
      }
      if (!prev || !next || !/^\d+$/.test(prev) || !/^\d+$/.test(next.num) || Number(next.num) <= Number(prev) || Number(next.num) - Number(prev) > 30) {
        return { ok: false, error: `не вдалося прочитати діапазон у «${raw}»` };
      }
      for (let x = Number(prev) + 1; x <= Number(next.num); x++) g.nums.push(String(x));
      k += used;
      continue;
    }
    return { ok: false, error: `незрозуміле слово «${w}» у «${raw}»` };
  }
  if (!pieces.length) return { ok: false, error: `не знайдено елемента в «${raw}»` };
  const list = [];
  for (const groupsOf of pieces) {
    if (groupsOf.some((x) => !x.nums.length)) return { ok: false, error: `елемент без номера в «${raw}»` };
    // Групи йдуть від меншого до більшого («абзац 3 пункту 9»); розгортаємо переліки (не більше 30).
    let acc = [[]];
    for (const grp of [...groupsOf].reverse()) {
      const next = [];
      for (const a of acc) for (const num of grp.nums) next.push([...a, { type: grp.type, num }]);
      acc = next;
      if (acc.length > 30) return { ok: false, error: `забагато елементів у «${raw}»` };
    }
    list.push(...acc);
  }
  return { ok: true, list };
}

// ─── Лапки ─────────────────────────────────────────────────────────────────

const OPEN_RE = /[«„“"]/;
const CONTENT_HEAD = /(?:такого\s+змісту|(?:такій|новій)\s+редакції)\s*:?\s*$/iu;
const CLOSES_LINE = /[»”"“][\s.;,]*$/u;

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
function splitLine(line, quotes) {
  const clauses = [];
  let cur = '';
  let curStart = 0;
  let paren = 0;
  let k = 0;
  while (k < line.length) {
    const c = line[k];
    if (OPEN_RE.test(c) && opensAt(line, k)) {
      const q = readQuoted(line, k, 100000);
      if (q) {
        quotes.push(line.slice(k + 1, q.end - 1));
        cur += `⟦${quotes.length - 1}⟧`;
        k = q.end;
        continue;
      }
      if (CONTENT_HEAD.test(cur)) {
        // Текст нового змісту без закривної лапки в цьому рядку.
        clauses.push({ text: cur, start: curStart, open: line.slice(k + 1) });
        return clauses;
      }
    }
    // Дужки з джерелами опублікування («(Офіційний вісник України, 2012 р., № 23, ст. 881; 2015 р., …)») не ріжемо.
    if (c === '(') paren++;
    if (c === ')' && paren > 0) paren--;
    // «;» і «. » перед великою літерою після звичайного слова («виключити. У зв'язку з цим …») — межі речень;
    // «:» після заголовка без дієслова («у пункті 9: абзац перший …» — PDF зшив рядки) — теж.
    const sentenceEnd = c === '.' && /^\s+\p{Lu}/u.test(line.slice(k + 1, k + 4)) && /\p{Ll}{4,}$/u.test(cur);
    const headerEnd = c === ':' && !VERB_RE.test(cur) && /\S/.test(line.slice(k + 1)) && !OPEN_RE.test(line.slice(k + 1).trim()[0]);
    if (headerEnd && paren === 0) {
      clauses.push({ text: `${cur}:`, start: curStart });
      cur = '';
      k++;
      curStart = k;
      continue;
    }
    if (paren === 0 && (c === ';' || sentenceEnd)) {
      clauses.push({ text: cur, start: curStart });
      cur = '';
      k++;
      curStart = k;
      continue;
    }
    cur += c;
    k++;
  }
  if (cur.trim()) clauses.push({ text: cur, start: curStart });
  return clauses;
}

const stripOuter = (s) => s.trim().replace(/^[«„“"]/, '').replace(/[»”"“][\s.;,]*$/u, '');

// ─── Операції ──────────────────────────────────────────────────────────────

const Q = '⟦(\\d+)⟧';
const WORDS = '(?:слова|слово|цифри|цифру|число|знаки|знак)';
const WITH = '(?:словами|словом|цифрами|цифрою|числом|знаками|знаком)';
const OPS = [
  ['replace_words', new RegExp(`^${WORDS}\\s+${Q}\\s+замінити\\s+${WITH}\\s+${Q}$`, 'iu'), (m) => ({ old: m[1], new: m[2] })],
  ['delete_words', new RegExp(`^${WORDS}\\s+${Q}\\s+виключити$`, 'iu'), (m) => ({ old: m[1] })],
  ['insert_after_words', new RegExp(`^після\\s+(?:слів|слова|цифр|цифри)\\s+${Q}\\s+доповнити\\s+${WITH}\\s+${Q}$`, 'iu'), (m) => ({ after: m[1], new: m[2] })],
  ['append_words', new RegExp(`^доповнити\\s+${WITH}\\s+${Q}$`, 'iu'), (m) => ({ new: m[1] })],
];
const VERB_RE = /(?:^|\s)(слова|слово|цифри|цифру|число|знаки|знак|після|доповнити|викласти|виключити|замінити|вважати)(?=[\s:.;,]|$)/iu;
const UNSUPPORTED_RE = /в\s+усіх\s+відмінках|у\s+відповідному\s+відмінку|^(?:у|в|по)\s+тексті(?![\p{L}])/iu;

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
  if (numWords.length) {
    const p = parseTargets([NOM[type], ...numWords].join(' '));
    if (!p.ok || p.list.some((x) => x.length !== 1)) return { error: p.error || 'не вдалося прочитати номер нового елемента' };
    nums = p.list.map((x) => x[0].num);
  }
  let parent = [];
  if (parentWords.length) {
    const p = parseTargets(parentWords.join(' '));
    if (!p.ok || p.list.length !== 1) return { error: p.error || 'кілька елементів, які доповнюють' };
    parent = p.list[0];
  }
  let after = null;
  if (afterWords.length) {
    const p = parseTargets(afterWords.join(' '));
    if (!p.ok || p.list.length !== 1) return { error: p.error || 'не вдалося прочитати, після якого елемента' };
    after = p.list[0];
  }
  const count = /ами$|ями$/i.test(words[at]) ? Math.max(nums.length, 2) : 1;
  if (nums.length && nums.length !== count && !(count === 2 && nums.length > 2)) return { error: 'кількість нових елементів не збігається з їхніми номерами' };
  return { parent, after, type, nums, count: nums.length || count, contents: [...m[2].matchAll(/⟦(\d+)⟧/g)].map((x) => Number(x[1])) };
}

/** «абзаци двадцятий – двадцять третій вважати відповідно абзацами двадцять першим – двадцять четвертим» */
function parseRenumber(clause) {
  const m = clause.match(/^(?:у\s+зв'язку\s+з\s+цим\s+)?(.+?)\s+вважати\s+відповідно\s+(.+)$/iu);
  if (!m) return null;
  const from = parseTargets(m[1]);
  const to = parseTargets(m[2]);
  if (!from.ok || !to.ok) return { error: (from.ok ? to : from).error };
  if (from.list.length !== to.list.length) return { error: 'кількість елементів до і після перенумерації не збігається' };
  return { from: from.list, to: to.list };
}

// ─── Заголовки (акт, затверджений документ, область) ───────────────────────

const ATTACH_WORD = /^(порядк|положенн|правил|інструкці|перелік|статут|регламент|методик|вимог|технічн)\p{L}*$/iu;

/**
 * Заголовок блоку змін: «1. У Порядку …, затвердженому постановою … від … № …(Офіційний вісник …):»,
 * «Внести до пункту 1 Порядку …, затвердженого постановою … такі зміни:», «У Законі України «…»:», «у пункті 9:».
 */
function parseHeader(head, quotes, codes) {
  const text = head.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`);
  const refs = findReferences(text, { codes }).mentions.filter((m) => !m.anaphor && (m.num || m.date || m.title));
  const act = refs[0] || null;
  let attachment = null;
  let scopeText = '';
  const appr = text.search(/,?\s+затверджен\p{L}*\s/iu);
  const words = text.split(/\s+/).filter(Boolean);
  if (act && appr >= 0) {
    const before = text.slice(0, appr).split(/\s+/).filter(Boolean);
    const at = before.findIndex((w) => ATTACH_WORD.test(w.replace(/[^\p{L}]/gu, '')));
    if (at >= 0) {
      const start = at > 0 && /^\p{Lu}/u.test(before[at - 1]) && !/^(У|В|До)$/.test(before[at - 1]) ? at - 1 : at;
      attachment = { name: before.slice(start).join(' '), word: before[at].replace(/[^\p{L}']/gu, '').toLowerCase() };
      scopeText = before.slice(0, start).join(' ');
    }
  } else if (act) {
    // «У статті 5 Закону України …» — елемент перед видом акта.
    scopeText = act.elements?.length === 1 ? act.elements[0] : '';
  } else {
    scopeText = words.join(' ');
  }
  scopeText = scopeText.replace(/^(?:\d+\.|[IVXІХ]+\.)\s*/u, '').replace(/^(?:внести\s+)?(?:зміни\s+)?/iu, '').trim();
  let scope = [];
  if (scopeText && /\d|\p{L}/u.test(scopeText)) {
    const p = parseTargets(scopeText.replace(/\s+такі\s+зміни$/iu, ''));
    if (p.ok && p.list.length === 1) scope = p.list[0];
    else if (!act) return null;
  }
  if (!act && !scope.length) return null;
  return { act, attachment, scope };
}

const actView = (m) => (m ? { kind: m.kind, issuer: m.issuer, date: m.date, num: m.num, title: m.title, raw: m.raw } : null);

// ─── Головна функція ───────────────────────────────────────────────────────

/**
 * @param {string} input — текст проєкту змін (з .docx, PDF чи набраний)
 * @param {{codes?: Array<{nreg, title, status}>}} opts — кодекси й Конституція з переліку документів (як у findReferences)
 * @returns {{instructions: Array, docAct: object|null}}
 *   instruction: {n, line, raw, status: 'parsed'|'unrecognized'|'unsupported', reason?, op, act, attachment, target, targetRef,
 *     words?, content?, insert?, renumber?}
 */
export function parseInstructions(input, { codes = [] } = {}) {
  const src = String(input ?? '');
  const { text, map } = prepareText(src);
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
  let docAct = null;
  let block = null; // {act, attachment, scope} — заголовок рівня акта
  let sub = null; // {scope} — заголовок рівня елемента («у пункті 9:»)
  let pending = null; // інструкція, що чекає тексту нового змісту
  let lastInsert = null;

  const lines = [];
  for (let i = 0, s = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === '\n') {
      lines.push({ t: text.slice(s, i), at: s });
      s = i + 1;
    }
  }

  const add = (base, extra) => {
    const ins = { n: out.length + 1, ...base, ...extra };
    out.push(ins);
    return ins;
  };

  for (let li = 0; li < lines.length; li++) {
    let { t: t0, at: at0 } = lines[li];
    let trimmed = t0.trim();
    if (!trimmed) continue;
    // Текст нового змісту окремим рядком (або кількома): «…» після «викласти в такій редакції:».
    if (pending && OPEN_RE.test(trimmed[0])) {
      // PDF міг зшити «…»; з наступною інструкцією — тоді лапки закриваються в цьому ж рядку, а далі звичайний текст.
      const lead = t0.length - t0.trimStart().length;
      const q = readQuoted(trimmed, 0, 1000000);
      const after = q ? trimmed.slice(q.end).replace(/^[\s.;,]+/, '') : '';
      if (q && after) {
        pending.contentRaw.push(trimmed.slice(1, q.end - 1));
        at0 += lead + (trimmed.length - after.length);
        t0 = after;
        trimmed = after;
        pending = null;
      }
    }
    if (pending && OPEN_RE.test(trimmed[0])) {
      let body = trimmed;
      let j = li;
      if (!CLOSES_LINE.test(trimmed) || (trimmed.length === 1)) {
        while (j + 1 < lines.length && !CLOSES_LINE.test(lines[j + 1].t.trim())) body += `\n${lines[++j].t.trim()}`;
        if (j + 1 < lines.length) body += `\n${lines[++j].t.trim()}`;
      }
      pending.contentRaw.push(stripOuter(body));
      li = j;
      continue;
    }
    // Заголовок документа «ЗМІНИ, що вносяться до …» (PDF міг зшити його з «ЗАТВЕРДЖЕНО …» і з першим реченням):
    // якщо в ньому названо один акт — він типовий для всіх блоків; далі в рядку — звичайний текст.
    let t = t0;
    let at = at0;
    const zm = t.match(/ЗМІНИ,?\s+що\s+вносяться\s+до\s/u);
    if (zm) {
      const tail = t.slice(zm.index);
      const stop = tail.search(/\s(?=Внести\s|\d+\.\s)/u);
      const title = stop > 0 ? tail.slice(0, stop) : tail;
      const refs = findReferences(title, { codes }).mentions.filter((m) => m.num || m.date || m.title);
      docAct = refs.length === 1 ? refs[0] : null;
      if (stop < 0) continue;
      at += zm.index + stop + 1;
      t = tail.slice(stop + 1);
    }
    const quotes = [];
    const clauses = splitLine(t, quotes);
    for (let ci = 0; ci < clauses.length; ci++) {
      let c = clauses[ci].text.trim().replace(/^[–—-]\s+/, '').replace(/[’ʼ`´]/g, "'");
      const open = clauses[ci].open;
      if (!c && !open) continue;
      const line = lineOf(at + clauses[ci].start + (clauses[ci].text.length - clauses[ci].text.trimStart().length));
      // Маркери: «1.» — блок акта; «1)» — інструкція (скидає область «у пункті 9:»).
      const blockMark = c.match(/^(\d+|[IVXІХ]+)\.\s+/u);
      const itemMark = c.match(/^\d+(?:[-¹²³⁴⁵⁶⁷⁸⁹]\d*)?\)\s*/u);
      if (itemMark) {
        c = c.slice(itemMark[0].length);
        sub = null;
      }
      const body = c.replace(/[\s.;,]+$/u, '');
      if (/:\s*$/.test(c) && !open && (!VERB_RE.test(c) || /такі\s+зміни\s*:\s*$/iu.test(c))) {
        if (blockMark) c = c.slice(blockMark[0].length);
        const h = parseHeader(c.replace(/:\s*$/, ''), quotes, codes);
        if (h?.act || h?.attachment) {
          block = h;
          sub = null;
        } else if (h?.scope.length) {
          sub = { scope: h.scope };
        } else if (blockMark || /^(?:у|в)\s+\p{Lu}/u.test(c)) {
          // Новий блок, акт якого не визначено: не успадковуємо акт попереднього блоку.
          block = { act: null, attachment: null, scope: [], unknown: true };
          sub = null;
        }
        pending = null;
        continue;
      }
      if (blockMark && !VERB_RE.test(c)) continue;
      if (!VERB_RE.test(c)) {
        pending = null;
        continue; // не інструкція (підпис, «ЗАТВЕРДЖЕНО …», назва)
      }
      if (blockMark) c = c.slice(blockMark[0].length);

      const act = block?.unknown ? null : block?.act || docAct;
      const base = {
        line,
        raw: c.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`) + (open ? ` «${open.slice(0, 60)}…` : ''),
        act: actView(act),
        attachment: block?.attachment || null,
      };
      const scope = compose(block?.scope, sub?.scope) || [];
      const fail = (status, reason) => {
        pending = null;
        return add(base, { status, reason, op: null });
      };
      if (UNSUPPORTED_RE.test(c)) {
        fail('unsupported', 'зміни «в усіх відмінках» чи «у тексті» акта не перевіряються автоматично');
        continue;
      }
      if (!act) {
        fail('unrecognized', 'не вдалося визначити, до якого акта зміна');
        continue;
      }

      // Перенумерація.
      if (/\sвважати\s+відповідно\s/iu.test(body)) {
        const r = parseRenumber(body);
        if (!r || r.error) {
          fail('unrecognized', r?.error || 'не вдалося розібрати перенумерацію');
          continue;
        }
        const parentScope = lastInsert?.parent || scope;
        add(base, {
          status: 'parsed',
          op: 'renumber',
          renumber: { from: r.from.map((x) => compose(parentScope, x)), to: r.to.map((x) => compose(parentScope, x)), after: lastInsert?.n ?? null },
        });
        pending = null;
        continue;
      }

      // Елемент — слова перед першим дієсловом чи «слова …».
      const vm = body.match(VERB_RE);
      const targetText = body.slice(0, vm.index).trim();
      let rest = body.slice(vm.index).trim();
      let targets = [scope];
      if (targetText) {
        const p = parseTargets(targetText);
        if (!p.ok) {
          fail('unrecognized', `не вдалося визначити елемент: ${p.error}`);
          continue;
        }
        targets = p.list.map((x) => compose(scope, x));
      }

      // Доповнення елементом.
      if (/^доповнити\s/iu.test(rest) && /такого\s+змісту/iu.test(rest)) {
        const r = parseInsert(rest + (open ? ' ' : ''));
        if (!r || r.error) {
          fail('unrecognized', r?.error || 'не вдалося розібрати доповнення');
          continue;
        }
        if (targets.length !== 1) {
          fail('unrecognized', 'доповнення кількох елементів одразу не розбирається');
          continue;
        }
        const parent = compose(targets[0], r.parent);
        const ins = add(base, {
          status: 'parsed',
          op: 'insert_element',
          target: parent,
          targetRef: parent.length ? toRef(parent) : null,
          insert: { type: r.type, nums: r.nums, count: r.count, after: r.after ? compose(parent, r.after) : null },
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
          fail('unrecognized', 'не названо елемент, який викладають у новій редакції');
          continue;
        }
        const group = targets.map((tg) => add(base, { status: 'parsed', op: 'restate', target: tg, targetRef: toRef(tg), contentRaw: [] }));
        const inline = [...rs[1].matchAll(/⟦(\d+)⟧/g)].map((x) => quotes[Number(x[1])]);
        if (open) inline.push(stripOuter(open));
        pending = { group, contentRaw: inline };
        group.forEach((g) => (g.contentGroup = pending));
        continue;
      }

      // Виключити елемент.
      if (/^виключити$/iu.test(rest)) {
        if (!targetText) {
          fail('unrecognized', 'не названо елемент, який виключають');
          continue;
        }
        for (const tg of targets) {
          const ins = add(base, { status: 'parsed', op: 'delete_element', target: tg, targetRef: toRef(tg) });
          lastInsert = { n: ins.n, parent: tg.slice(0, -1) };
        }
        pending = null;
        continue;
      }

      // Операції зі словами; кілька підряд: «після слів «А» доповнити словами «Б», а після слів «В» доповнити словами «Г»».
      const parts = rest.split(/\s*,\s*(?:а\s+)?(?:також\s+)?(?=(?:слова|слово|цифри|після|доповнити)\s)/iu);
      const parsed = [];
      for (const part of parts) {
        const op = OPS.map(([name, re, fn]) => {
          const m = part.trim().match(re);
          return m ? { name, args: fn([m[0], ...m.slice(1).map((x) => quotes[Number(x)])]) } : null;
        }).find(Boolean);
        if (!op) {
          parsed.length = 0;
          break;
        }
        parsed.push(op);
      }
      if (!parsed.length || !targets[0].length) {
        fail('unrecognized', !parsed.length ? 'вид зміни не розпізнано' : 'не названо елемент, у якому змінюються слова');
        continue;
      }
      for (const tg of targets) for (const op of parsed) add(base, { status: 'parsed', op: op.name, target: tg, targetRef: toRef(tg), words: op.args });
      pending = null;
    }
    // Відкритий текст нового змісту триває в наступних рядках.
    const last = clauses[clauses.length - 1];
    if (last?.open && pending) {
      let j = li;
      const target = pending;
      let body = target.contentRaw.pop() || '';
      if (!CLOSES_LINE.test(last.open.trim())) {
        while (j + 1 < lines.length && !CLOSES_LINE.test(lines[j + 1].t.trim())) body += `\n${lines[++j].t.trim()}`;
        if (j + 1 < lines.length) body += `\n${stripOuter(lines[++j].t.trim())}`;
      }
      target.contentRaw.push(body);
      li = j;
    }
  }

  // Тексти нового змісту → до кожної інструкції; «викласти» кількох елементів — по тексту на кожен.
  for (const ins of out) {
    if (ins.contentGroup) {
      const grp = ins.contentGroup;
      const idx = grp.group.indexOf(ins);
      const texts = grp.contentRaw;
      if (texts.length === grp.group.length) ins.content = [texts[idx]];
      else if (texts.length === 1) ins.content = [texts[0]];
      else {
        ins.status = 'unrecognized';
        ins.reason = texts.length ? `текстів нового змісту (${texts.length}) не стільки, скільки елементів (${grp.group.length})` : 'немає тексту нової редакції';
      }
      delete ins.contentGroup;
      delete ins.contentRaw;
    } else if (ins.contentRaw) {
      ins.content = ins.contentRaw;
      delete ins.contentRaw;
      if (ins.op === 'insert_element' && !ins.content.length) {
        ins.status = 'unrecognized';
        ins.reason = 'немає тексту нового елемента';
      }
    }
  }
  return { instructions: out, docAct: actView(docAct) };
}

export const OP_LABEL = {
  replace_words: 'замінити слова',
  delete_words: 'виключити слова',
  insert_after_words: 'після слів доповнити словами',
  append_words: 'доповнити словами',
  restate: 'викласти в новій редакції',
  insert_element: 'доповнити елементом',
  delete_element: 'виключити елемент',
  renumber: 'перенумерувати',
};
