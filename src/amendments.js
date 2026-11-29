// Рушій змін (етап 0.2в): розбір інструкцій змін до актів. Модуль не звертається до мережі.
// parseInstructions(text) → перелік інструкцій: акт, елемент, операція, аргументи, рядок у тексті.
// Що не вдалося розібрати однозначно, позначається «не розпізнано» (або «не перевіряється автоматично»), а не вгадується.
// Типові формулювання — docs/DEVELOPMENT.md, розділ 5.3.

import { findReferences, prepareText, readQuoted, stems } from './references.js';
import { descendantsOfType, displayNum, locate, normalizeNum, ordinalValue } from './structure.js';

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
const ELEM_START = /^(?:(?:у|в|до)\s+)?(?:підпункт|пункт|абзац|статт|частин|розділ|глав)\p{L}*\s/iu;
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

const ATTACH_WORD = /^(поряд|положенн|правил|інструкці|перелік|статут|регламент|методик|вимог|технічн)\p{L}*$/iu;
// «У постанові», «у розпорядженні» — сам акт без реквізитів.
const KIND_ONLY = /^(?:у|в|до)\s+(постанов|розпорядженн|закон|указ|наказ)\p{L}*$/iu;
const KIND_OF = { постанов: 'resolution', розпорядженн: 'kmu_order', закон: 'law', указ: 'decree', наказ: 'order' };

/**
 * Заголовок блоку змін: «1. У Порядку …, затвердженому постановою … від … № …(Офіційний вісник …):»,
 * «Внести до пункту 1 Порядку …, затвердженого постановою … такі зміни:», «У Законі України «…»:», «у пункті 9:».
 */
function parseHeader(head, quotes, codes, ctxAct = null) {
  const text = head.replace(/⟦(\d+)⟧/g, (_, i) => `«${quotes[Number(i)]}»`);
  const all = findReferences(text, { codes }).mentions;
  const refs = all.filter((m) => !m.anaphor && (m.num || m.date || m.title));
  let act = refs[0] || null;
  // Акт, названий раніше: «…, затвердженому зазначеною постановою», «У пункті 3 зазначеної постанови», або просто «У постанові»
  // (у «ЗМІНАХ, що вносяться до постанови …» — та сама постанова). Вид акта має збігатися.
  let anaphor = null;
  if (!act && ctxAct) {
    anaphor = all.find((m) => m.anaphor && (!m.kind || !ctxAct.kind || m.kind === ctxAct.kind)) || null;
    const kindOnly = text.trim().match(KIND_ONLY);
    if (anaphor || (kindOnly && KIND_OF[kindOnly[1].toLowerCase()] === ctxAct.kind)) act = ctxAct;
  }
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
  } else if (act === ctxAct && act) {
    // «У пункті 3 зазначеної постанови» — елемент перед відсилкою; «У постанові» — без елемента.
    scopeText = anaphor?.elements?.length === 1 ? anaphor.elements[0] : anaphor ? text.slice(0, text.indexOf(anaphor.raw)) : '';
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

const actView = (m) => (m ? { kind: m.kind, issuer: m.issuer, date: m.date, num: m.num, title: m.title, minjust: m.minjust || null, codeCandidates: m.codeCandidates, raw: m.raw } : null);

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
  let lastAct = null; // останній акт, названий у заголовку блоку, — для «зазначеною постановою»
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
        const h = parseHeader(c.replace(/:\s*$/, ''), quotes, codes, lastAct || docAct);
        if (h?.act || h?.attachment) {
          block = h;
          if (h.act) lastAct = h.act;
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
      // Без дієслова — не інструкція (підпис, «ЗАТВЕРДЖЕНО …», назва), якщо лише це не «1) пункт 4 переставити» —
      // такий рядок має потрапити у звіт як нерозпізнаний, а не зникнути.
      if (!VERB_RE.test(c) && !(itemMark || ELEM_START.test(c))) {
        pending = null;
        continue;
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
      if (!vm) {
        fail('unrecognized', 'вид зміни не розпізнано');
        continue;
      }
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

      // «абзаци п'ятий і шостий замінити абзацом такого змісту: …»
      const rp = rest.match(/^замінити\s+(\p{L}+)\s+такого\s+змісту\s*:?\s*((?:⟦\d+⟧\s*[,;]?\s*)*)$/iu);
      if (rp && isInstrumental(rp[1]) && targetText) {
        const ins = add(base, {
          status: 'parsed',
          op: 'replace_elements',
          target: targets[0],
          targets,
          targetRef: targets.map(toRef).join('; '),
          count: /(ами|ями)$/i.test(rp[1]) ? 0 : 1,
          contentRaw: [...rp[2].matchAll(/⟦(\d+)⟧/g)].map((x) => quotes[Number(x[1])]),
        });
        if (open) ins.contentRaw.push(stripOuter(open));
        pending = ins;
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
      if (ins.op === 'replace_elements' && !ins.count) ins.count = ins.content.length;
      if ((ins.op === 'insert_element' || ins.op === 'replace_elements') && !ins.content.length) {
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
  replace_elements: 'замінити елементи',
  insert_element: 'доповнити елементом',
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
/** Елемент до стількох слів — «викласти» може повністю змінити текст, схожість не перевіряємо. */
const SHORT_ELEMENT_WORDS = 8;

/**
 * Текст для пошуку слів: лапки → ", апострофи → ', тире → -, пробіли (зокрема нерозривні й переноси рядків) → один пробіл,
 * надрядкові цифри → звичайні, дефіс між цифрами прибрано («26-5», «26⁵» і злите «265» збігаються).
 * @returns {{t: string, map: number[]}} map[i] — позиція i-го символу у вихідному рядку
 */
export function normalizeForMatch(s) {
  const src = String(s ?? '');
  const out = [];
  const map = [];
  for (let i = 0; i < src.length; i++) {
    let c = src[i];
    const sup = SUP_DIGITS.indexOf(c);
    if (sup >= 0) c = String(sup);
    else if ('’ʼ`´‘'.includes(c)) c = "'";
    else if ('«»„“”‟"'.includes(c)) c = '"';
    else if ('–—‐‑―⁻'.includes(c)) c = '-';
    else if (c === '­') continue;
    else if (/\s/u.test(c)) {
      if (!out.length || out[out.length - 1] === ' ') continue;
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

/** Входження слів у текст (цілими словами) → позиції у вихідному тексті. */
export function findWords(text, words) {
  const T = normalizeForMatch(text);
  const P = normalizeForMatch(words).t.trim();
  if (!P) return [];
  const hits = [];
  for (let i = T.t.indexOf(P); i >= 0; i = T.t.indexOf(P, i + 1)) {
    const end = i + P.length;
    if (isWordCh(P[0]) && isWordCh(T.t[i - 1])) continue;
    if (isWordCh(P[P.length - 1]) && isWordCh(T.t[end])) continue;
    hits.push({ start: T.map[i], end: T.map[end - 1] + 1 });
  }
  return hits;
}

const BODY_WORD = { resolution: 'постанови', kmu_order: 'розпорядження', order: 'наказу', decree: 'указу', decision: 'рішення' };

const EID_PREFIX = { section: 'sec', subsection: 'subsec', chapter: 'chp', article: 'art', para: 'para', point: 'point', subpoint: 'subpoint', item: 'item', subpara: 'subpara', note: 'note' };

/**
 * Затверджений документ за назвою із заголовка блоку («Порядку передачі, збереження …»): у постанові їх буває кілька
 * з однаковим першим словом. Порівнюємо основи слів назви; лише однозначний збіг.
 */
export function findAttachment(doc, attachment) {
  const list = doc.attachments;
  if (!list.length) return null;
  const want = stems(attachment.name).filter((s) => s.length >= 4).slice(0, 10);
  const scored = list.map((a) => {
    const have = new Set(stems(a.heading || ''));
    return { a, score: want.filter((s) => have.has(s)).length };
  });
  const best = Math.max(...scored.map((x) => x.score));
  const top = scored.filter((x) => x.score === best);
  if (best >= Math.min(3, want.length) && top.length === 1) return top[0].a;
  const key = String(attachment.word || '').slice(0, 5);
  const byWord = list.filter((a) => (a.nameKey || '').startsWith(key));
  if (byWord.length === 1) return byWord[0];
  return list.length === 1 ? list[0] : null;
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

/** Знаходить елемент за інструкцією: {found, node, eId, path, text, ref} або {found:false, error, ref}. */
function find(doc, ins, steps) {
  const r = refFor(doc, ins, steps);
  if (r.error) return { found: false, error: r.error, ref: r.label };
  const loc = locate(doc, r.ref);
  return loc.found ? { ...loc, ref: r.label } : { found: false, error: loc.error, ref: r.label };
}

/** Батьківський вузол для «доповнити …»: названий елемент, затверджений документ або основний текст. */
function parentNode(doc, ins) {
  if (ins.target?.length) {
    const loc = find(doc, ins, ins.target);
    return loc.found ? { node: loc.node, path: loc.path, ref: loc.ref } : { error: loc.error, ref: loc.ref };
  }
  if (ins.attachment) {
    const r = refFor(doc, ins, []);
    return r.att ? { node: r.att, path: r.att.heading || r.att.eId } : { error: r.error };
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
const nameOf = (type, num) => `${NOM[type] || type} ${displayNum(num)}`;
const span = (a, b) => (String(a) === String(b) ? `${a}` : `${a}–${b}`);

/** Номер на початку нового тексту: «8. …», «27⁵) …», «Стаття 5¹. …», «а) …». */
function leadingNum(content) {
  const m = String(content ?? '').trim().match(/^(?:Стаття\s+)?(\d+(?:[-‐]\d+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:⁻[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*|[а-щьюяєіїґ])[.)]\s/u);
  return m ? m[1] : null;
}

const result = (ins, status, extra = {}) => ({ n: ins.n, status, ok: status === 'ok', label: STATUS_LABEL[status], problems: [], ...extra });

/** Абзаци (власні рядки) вузла — як рахує locate: у статті без нумерованих частин кожна частина — абзац. */
function ownLines(node) {
  if (!node.own.length && node.type === 'article') return node.children.filter((c) => c.type === 'para').map((c) => c.own[0]).filter(Boolean);
  return node.own;
}

/** Ділить один текст у лапках на кілька абзаців («…; …;» або рядки). */
function splitContents(contents, count) {
  if (contents.length === 1 && count > 1) return contents[0].split(/(?<=;)\s+|\n/).map((x) => x.trim()).filter(Boolean);
  return contents;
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

/**
 * Текст акта після застосованих інструкцій. Кожен рядок джерела (за номером) може бути замінено кількома рядками
 * або виключено; так зміни кількох абзаців одного пункту складаються в один текст пункту.
 * Правки: {kind:'replace', lines, text} | {kind:'before'|'after', line, add: string[]}.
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
    this.work = new Map();
  }

  line(n, work = this.work) {
    return work.has(n) ? work.get(n) : [this.src.get(n) ?? ''];
  }

  textOf(node, work = this.work) {
    return nodeLines(node).flatMap((n) => this.line(n, work)).join('\n');
  }

  apply(edit, work = this.work) {
    if (!edit) return;
    if (edit.kind === 'replace') {
      const L = edit.lines;
      const add = edit.text === '' ? [] : String(edit.text).split('\n');
      const now = L.map((n) => this.line(n, work));
      if (add.length === L.length && now.every((x) => x.length === 1)) L.forEach((n, k) => work.set(n, [add[k]]));
      else L.forEach((n, k) => work.set(n, k === 0 ? add : []));
    } else if (edit.kind === 'before') work.set(edit.line, [...edit.add, ...this.line(edit.line, work)]);
    else if (edit.kind === 'after') work.set(edit.line, [...this.line(edit.line, work), ...edit.add]);
  }

  /** Текст вузла, якби правку застосували (чернетка не змінюється). */
  preview(edit, node) {
    const w = new Map(this.work);
    this.apply(edit, w);
    return this.textOf(node, w);
  }
}

export function applyInstruction(doc, ins, { draft = new Draft(doc) } = {}) {
  if (ins.status === 'unsupported') return result(ins, 'unsupported', { problems: [ins.reason] });
  if (ins.status !== 'parsed') return result(ins, 'unrecognized', { problems: [ins.reason || 'інструкцію не розпізнано'] });
  if (ins.op === 'renumber') return result(ins, 'unrecognized', { problems: ['перенумерація перевіряється разом із попередньою зміною (applyAll)'] });
  if (ins.op === 'insert_element') return applyInsert(doc, ins, draft);
  if (ins.op === 'replace_elements') return applyReplaceElements(doc, ins, draft);

  const loc = find(doc, ins, ins.target);
  const ref = loc.ref;
  if (!loc.found) return result(ins, 'no_element', { ref, problems: [loc.error] });
  const oldText = draft.textOf(loc.node);
  const lines = nodeLines(loc.node);
  const base = { ref, eId: loc.eId, path: loc.path, oldText };
  const ok = (newText, extra = {}) => result(ins, 'ok', { ...base, newText, edit: { kind: 'replace', lines, text: newText }, ...extra });

  if (ins.op === 'delete_element') return ok('', { info: { type: loc.node.type, num: loc.node.num, parent: loc.node.parent } });

  if (ins.op === 'restate') {
    const content = ins.content?.[0] ?? '';
    const want = leadingNum(content);
    const node = loc.node;
    if (want && node.type !== 'subpara') {
      const have = [node.num, node.rawNum].filter(Boolean);
      const same = /^\d/.test(want) ? have.map(digitsOf).includes(digitsOf(want)) : have.includes(want);
      if (!same) return result(ins, 'numbering', { ...base, newText: content, problems: [`елемент — ${nameOf(node.type, node.num)}, а нова редакція починається з номера «${want}»`] });
    }
    // Абзац перший пункту в новій редакції без номера («Під час …») — номер пункту лишається («9. Під час …»).
    const prefix = node.type === 'subpara' && node.num === '1' && !want ? oldText.match(/^\s*(\d+(?:-\d+)?[.)]\s+)/)?.[1] || '' : '';
    const newText = prefix + content;
    // Нова редакція зовсім не схожа на чинну — найчастіше проєкт готували до старішої редакції, і номер елемента змістився.
    // Це попередження: людина бачить обидва тексти і вирішує сама. Короткі елементи (до 8 слів) не перевіряємо —
    // там повна заміна тексту звичайна.
    const words = oldText.split(/\s+/).filter(Boolean).length;
    if (words > SHORT_ELEMENT_WORDS && similarity(oldText, content) < 0.25) {
      return result(ins, 'check_element', { ...base, newText, warning: true, problems: ['нова редакція майже не має спільних слів із чинним текстом — перевірте, чи це той елемент (можливо, проєкт готували до іншої редакції акта)'] });
    }
    return ok(newText);
  }

  const w = ins.words || {};
  if (ins.op === 'append_words') {
    const parts = oldText.split('\n');
    if (parts.length !== 1) return result(ins, 'unrecognized', { ...base, problems: [`в елементі ${parts.length} абзаців — незрозуміло, до якого додати слова`] });
    const m = oldText.match(/^([\s\S]*?)([.;:,]?)\s*$/u);
    const add = String(w.new ?? '').trim();
    return ok(`${m[1]}${/^[,.;:)]/.test(add) ? '' : ' '}${add}${m[2]}`);
  }
  const look = ins.op === 'insert_after_words' ? w.after : w.old;
  const hits = findWords(oldText, look);
  if (!hits.length) return result(ins, 'no_words', { ...base, problems: [`в елементі немає слів «${look}»`] });
  if (hits.length > 1) return result(ins, 'many_words', { ...base, label: `слова трапляються ${hits.length} рази — уточнити`, problems: [`слова «${look}» трапляються в елементі ${hits.length} рази`] });
  const { start, end } = hits[0];
  let left = oldText.slice(0, start);
  const right = oldText.slice(end);
  let newText;
  if (ins.op === 'replace_words') newText = left + String(w.new ?? '') + right;
  else if (ins.op === 'delete_words') {
    if (/\s$/.test(left) && /^(\s|[,.;:)]|$)/.test(right)) left = left.replace(/\s+$/, '');
    newText = left + right;
  } else {
    const add = String(w.new ?? '').trim();
    newText = oldText.slice(0, end) + (/^[,.;:)]/.test(add) ? '' : ' ') + add + (!right || /^[\s,.;:)]/.test(right) ? '' : ' ') + right;
  }
  return ok(newText);
}

/** «доповнити … такого змісту»: батьківський елемент, номери нових елементів, текст. */
function applyInsert(doc, ins, draft) {
  const p = parentNode(doc, ins);
  if (p.error) return result(ins, 'no_element', { ref: p.ref, problems: [p.error] });
  const parent = p.node;
  const { type, nums, count, after } = ins.insert;
  const base = { ref: p.ref, eId: parent.eId || null, path: p.path, oldText: draft.textOf(parent) };
  const all = nodeLines(parent);
  const done = (edit, info) => result(ins, 'ok', { ...base, newText: draft.preview(edit, parent), edit, info });
  const contents = splitContents(ins.content || [], count);
  if (contents.length !== count) return result(ins, 'unrecognized', { ...base, problems: [`нових елементів ${count}, а текстів — ${contents.length}`] });

  if (type === 'subpara') {
    const own = ownLines(parent);
    const total = own.length;
    let pos = total;
    if (after) {
      const a = after[after.length - 1];
      if (a.type !== 'subpara' || !plainInt(a.num) || Number(a.num) > total) {
        return result(ins, 'no_element', { ...base, problems: [`у «${p.path}» абзаців: ${total}; немає ${a.type === 'subpara' ? `абзацу ${a.num}` : nameOf(a.type, a.num)}`] });
      }
      pos = Number(a.num);
    }
    if (nums.length) {
      const expect = nums.map((_, k) => pos + 1 + k);
      if (nums.some((x, k) => Number(x) !== expect[k])) {
        return result(ins, 'numbering', { ...base, problems: [`у «${p.path}» абзаців: ${total}; нові абзаци мали б мати номери ${span(expect[0], expect[expect.length - 1])}, а в тексті змін — ${nums.join(', ')}`] });
      }
    }
    // Новий абзац стає перед наступним абзацом (або в кінці елемента).
    const edit = pos < total ? { kind: 'before', line: own[pos].n, add: contents } : { kind: 'after', line: all[all.length - 1], add: contents };
    if (edit.line == null) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити місце вставки'] });
    return done(edit, { type, parent, pos, count, total });
  }

  // Нумеровані елементи: стаття, частина, пункт, підпункт.
  if (!nums.length) return result(ins, 'unrecognized', { ...base, problems: ['не названо номер нового елемента'] });
  const sibs = descendantsOfType(parent, type);
  const has = (num) => sibs.some((c) => normalizeNum(c.num) === normalizeNum(num) || (/^\d+$/.test(num) && c.rawNum != null && digitsOf(c.rawNum) === num));
  const problems = [];
  for (const num of nums) {
    if (has(num)) {
      problems.push(`${nameOf(type, num)} уже є в «${p.path}»`);
      continue;
    }
    const sup = String(num).match(/^(\d+)-(\d+)$/);
    if (sup) {
      const prev = Number(sup[2]) > 1 ? `${sup[1]}-${Number(sup[2]) - 1}` : null;
      if (!has(sup[1])) problems.push(`немає ${GEN[type]} ${sup[1]}, після якого вставляють ${nameOf(type, num)}`);
      else if (prev && !has(prev) && !nums.includes(prev)) problems.push(`немає ${GEN[type]} ${displayNum(prev)}`);
    } else if (plainInt(num)) {
      const ints = sibs.map((c) => plainInt(c.num)).filter((x) => x != null);
      const last = Math.max(0, ...ints, ...nums.map(plainInt).filter((x) => x != null && x < Number(num)));
      if (Number(num) !== last + 1) problems.push(`останній ${NOM[type]} у «${p.path}» має номер ${last}; новий мав би бути ${last + 1}, а не ${num}`);
    }
  }
  if (problems.length) return result(ins, 'numbering', { ...base, problems });
  if (!all.length) return result(ins, 'unrecognized', { ...base, problems: ['не вдалося визначити місце вставки'] });
  return done({ kind: 'after', line: all[all.length - 1], add: contents }, { type, parent, nums, count });
}

/** «абзаци п'ятий і шостий замінити абзацом такого змісту» — лише абзаци, що йдуть підряд в одному елементі. */
function applyReplaceElements(doc, ins, draft) {
  const locs = ins.targets.map((tg) => {
    const loc = find(doc, ins, tg);
    return { ref: loc.ref, loc };
  });
  const miss = locs.find((x) => !x.loc.found);
  if (miss) return result(ins, 'no_element', { ref: miss.ref, problems: [miss.loc.error] });
  const nodes = locs.map((x) => x.loc.node);
  const parent = nodes[0].parent;
  const nums = nodes.map((x) => Number(x.num));
  if (nodes.some((x) => x.type !== 'subpara' || x.parent !== parent) || nums.some((x, k) => k && x !== nums[k - 1] + 1)) {
    return result(ins, 'unrecognized', { problems: ['замінюються не абзаци, що йдуть підряд в одному елементі — сервер такого не перевіряє'] });
  }
  const contents = splitContents(ins.content || [], ins.count);
  if (contents.length !== ins.count) return result(ins, 'unrecognized', { problems: [`нових абзаців ${ins.count}, а текстів — ${contents.length}`] });
  const oldText = draft.textOf(parent);
  // Перший замінюваний абзац отримує новий текст, решта — виключаються.
  const lines = nodes.flatMap((x) => nodeLines(x));
  const edit = { kind: 'replace', lines, text: contents.join('\n') };
  const total = ownLines(parent).length;
  const r = result(ins, 'ok', { ref: locs.map((x) => x.ref).join('; '), eId: parent.eId, path: nodePathOf(locs[0].loc.path), oldText, newText: draft.preview(edit, parent), edit });
  if (nums[nums.length - 1] < total && nums.length !== contents.length) {
    r.problems.push(`після заміни абзаци ${span(nums[nums.length - 1] + 1, total)} змінять номери, але в тексті змін про це не сказано`);
  }
  return r;
}

const nodePathOf = (path) => String(path).replace(/ → абзац [^→]+$/u, '');

/**
 * Застосовує інструкції одного акта по черзі: зміни того самого елемента накопичуються,
 * перенумерація звіряється з попередньою вставкою чи виключенням.
 * @param {object} doc — parseStructure(текст редакції)
 * @param {Array} instructions — інструкції одного акта (з parseInstructions)
 * @param {{edition?: string}} [opts] — дата редакції (РРРРММДД), на якій перевіряли; додається до кожного результату
 */
export function applyAll(doc, instructions, { edition = null, draft = new Draft(doc) } = {}) {
  const out = [];
  const byN = new Map();
  for (const ins of instructions) {
    const r = ins.op === 'renumber' && ins.status === 'parsed' ? checkRenumber(ins, byN) : applyInstruction(doc, ins, { draft });
    r.edition = edition;
    // До чернетки — лише застосовні зміни; «перевірте, чи це той елемент» туди не потрапляє (людина ще не вирішила).
    if (r.ok && r.edit) draft.apply(r.edit);
    byN.set(ins.n, { ins, r });
    out.push(r);
  }
  // Текст акта після змін (для порівняльної таблиці).
  out.draft = draft;
  for (const { ins, r } of byN.values()) {
    if (!r.ok || !r.info) continue;
    if (instructions.some((x) => x.op === 'renumber' && x.renumber?.after === ins.n)) continue;
    if (ins.op === 'insert_element' && r.info.type === 'subpara' && r.info.pos < r.info.total) {
      r.problems.push(`після вставки абзаци ${span(r.info.pos + 1, r.info.total)} стають ${span(r.info.pos + 1 + r.info.count, r.info.total + r.info.count)}, але в тексті змін про це не сказано`);
    }
    if (ins.op === 'delete_element' && plainInt(r.info.num)) {
      const last = Math.max(...descendantsOfType(r.info.parent, r.info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
      if (Number(r.info.num) < last) r.problems.push(`після виключення ${GEN[r.info.type]} ${r.info.num} нумерацію наступних (${span(Number(r.info.num) + 1, last)}) не змінено`);
    }
  }
  return out;
}

/** «… вважати відповідно …» — чи збігається з тим, що дає попередня вставка чи виключення. */
function checkRenumber(ins, byN) {
  const prev = ins.renumber.after != null ? byN.get(ins.renumber.after) : null;
  if (!prev) return result(ins, 'unrecognized', { problems: ["немає попередньої зміни (вставки чи виключення), з якою пов'язана перенумерація"] });
  if (!prev.r.ok || !prev.r.info) return result(ins, 'unrecognized', { problems: [`не перевірено: зміна № ${prev.ins.n} не застосовна`] });
  const info = prev.r.info;
  const from = ins.renumber.from.map((x) => x[x.length - 1]);
  const to = ins.renumber.to.map((x) => x[x.length - 1]);
  const expFrom = [];
  const expTo = [];
  if (prev.ins.op === 'insert_element' && info.type === 'subpara') {
    for (let k = info.pos + 1; k <= info.total; k++) {
      expFrom.push(k);
      expTo.push(k + info.count);
    }
  } else if (prev.ins.op === 'delete_element' && plainInt(info.num)) {
    const last = Math.max(...descendantsOfType(info.parent, info.type).map((c) => plainInt(c.num)).filter((x) => x != null));
    for (let k = Number(info.num) + 1; k <= last; k++) {
      expFrom.push(k);
      expTo.push(k - 1);
    }
  } else {
    return result(ins, 'unrecognized', { problems: ['перенумерацію після такої зміни сервер не перевіряє'] });
  }
  const same = (a, b) => a.length === b.length && a.every((x, k) => String(x) === String(b[k]));
  const typeOk = from.every((x) => x.type === info.type) && to.every((x) => x.type === info.type);
  if (typeOk && same(from.map((x) => x.num), expFrom) && same(to.map((x) => x.num), expTo)) return result(ins, 'ok', { path: prev.r.path });
  const label = `${NOM[info.type]}и`.replace('абзаци', 'абзаци');
  const exp = expFrom.length ? `${label} ${span(expFrom[0], expFrom[expFrom.length - 1])} → ${span(expTo[0], expTo[expTo.length - 1])}` : 'перенумерація не потрібна';
  return result(ins, 'numbering', { path: prev.r.path, problems: [`за текстом акта мало б бути: ${exp}; у тексті змін — ${span(from[0]?.num, from[from.length - 1]?.num)} → ${span(to[0]?.num, to[to.length - 1]?.num)}`] });
}

/** Рядок-назва акта (як у порівняльній таблиці): «Порядок …, затверджений постановою … від … № …» → {act, attachment, scope} або null. */
export function parseActHeading(text, { codes = [] } = {}) {
  const h = parseHeader(String(text ?? '').trim().replace(/[:\s]+$/u, ''), [], codes);
  return h?.act ? { ...h, act: actView(h.act) } : null;
}
