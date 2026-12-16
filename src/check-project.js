// Інструмент check_project (задача 102): перевірка проєкту акта одним викликом. Форму відповіді погодив власник 16.12.2026.
// Сам модуль нічого не перевіряє: він викликає check_amendments, check_references і check_amendment_effects в одному ліміті часу
// і розкладає кожну їхню знахідку в один із трьох розділів — «Виправити», «Перевірити самостійно», «Без зауважень».
// Правило 8: те, що прочитають у «Без зауважень», удруге не перевіряють, тож кожен сумнів — у «Перевірити самостійно».

import { findWords } from './amendments.js';
import { PER_ACT_LIMIT, TOTAL_LIMIT, checkAmendmentEffects, effectsView } from './amendment-effects.js';
import { checkAmendments, reportView as amendmentsView } from './check-amendments.js';
import { checkReferences, coverageOf, reportView as referencesView } from './check-references.js';
import { fmtDate, siteLink } from './format.js';
import { titleKey } from './index-store.js';
import { closestDiff, quoteParts, tokenize } from './quotes.js';
import { RadaError } from './rada-client.js';
import { displayNum, locate, nodeLabel, normalizeNum, ordinalValue, parseReference } from './structure.js';

/** Скільки показувати в тексті відповіді; решту пораховано в тексті й повністю наведено в structuredContent. */
const SHOW_HITS = 3;
const SHOW_TABLE = 5;
const SHOW_CLEAN = 5;
const SHOW_LIST = 5;
const SHOW_ACTS = 15;

// ─── Запуск ────────────────────────────────────────────────────────────────

const isLimit = (err) => err instanceof RadaError && (err.kind === 'daily_limit' || err.kind === 'key_quota' || err.kind === 'rate_limited' || err.status === 403);

/**
 * Клієнт порталу на один спільний виклик: рахує звернення до порталу і після відмови через ліміт більше його не смикає —
 * решта перевірок бере лише кеш.
 */
function meter(client) {
  const m = { fetched: 0, stop: null, errors: new Map() };
  const guard = async (cached, call) => {
    if (!cached) {
      if (m.stop) throw m.stop;
      m.fetched++;
    }
    try {
      return await call();
    } catch (err) {
      if (isLimit(err)) m.stop = err;
      m.errors.set(String(err?.message || err), err);
      throw err;
    }
  };
  const hasCard = (nreg) => Boolean(client.peekCard(nreg));
  m.client = {
    peekCard: (nreg) => client.peekCard(nreg),
    hasText: (nreg, edition) => client.hasText(nreg, edition),
    estimateWaitMs: (requests) => client.estimateWaitMs?.(requests) ?? 0,
    getCard: (nreg) => guard(hasCard(nreg), () => client.getCard(nreg)),
    getText: (nreg, edition) => guard(hasCard(nreg) && client.hasText(nreg, edition), () => client.getText(nreg, edition)),
  };
  return m;
}

/**
 * Параметри — як у checkAmendments і checkAmendmentEffects. budgetMs — один на весь виклик: зміни → посилання → наслідки,
 * кожній наступній перевірці — те, що лишилося. Узяти акт понад бюджет («перший — завжди») можна лише раз на виклик.
 */
export async function checkProject({
  text, table = null, date = null, client, index, links = null, linksState = 'ready', dicts = null, budgetMs = 40000,
  onProgress = () => {}, now = () => Date.now(),
}) {
  const started = now();
  const left = () => {
    const ms = budgetMs - (now() - started);
    return ms > 0 ? ms : -1;
  };
  const portal = meter(client);
  const stage = (k) => (done, total, message) => onProgress(k * 100 + Math.round((100 * done) / (total || 1)), 300, message);
  const common = { date, client: portal.client, index, dicts, now };
  const rep = await checkAmendments({ ...common, text, table, budgetMs, onProgress: stage(0) });
  const refs = await checkReferences({ ...common, text, budgetMs: left(), mayOverrun: !portal.fetched, onProgress: stage(1) });
  const eff = await checkAmendmentEffects({ ...common, text, rep, links, linksState, budgetMs: left(), mayOverrun: !portal.fetched, onProgress: stage(2) });
  onProgress(300, 300, 'Готово');
  return { text, table, date, rep, refs, eff, stop: portal.stop, errors: portal.errors, index, dicts };
}

// ─── Слова: відмінки елементів і документів ────────────────────────────────

// [називний, родовий, знахідний, орудний, місцевий, рід]
const CASE = { nom: 0, gen: 1, acc: 2, ins: 3, loc: 4 };
const NOUN = {
  book: ['книга', 'книги', 'книгу', 'книгою', 'книзі', 'f'],
  section: ['розділ', 'розділу', 'розділ', 'розділом', 'розділі', 'm'],
  subsection: ['підрозділ', 'підрозділу', 'підрозділ', 'підрозділом', 'підрозділі', 'm'],
  chapter: ['глава', 'глави', 'главу', 'главою', 'главі', 'f'],
  paragraph: ['параграф', 'параграфа', 'параграф', 'параграфом', 'параграфі', 'm'],
  article: ['стаття', 'статті', 'статтю', 'статтею', 'статті', 'f'],
  para: ['частина', 'частини', 'частину', 'частиною', 'частині', 'f'],
  point: ['пункт', 'пункту', 'пункт', 'пунктом', 'пункті', 'm'],
  subpoint: ['підпункт', 'підпункту', 'підпункт', 'підпунктом', 'підпункті', 'm'],
  item: ['підпункт', 'підпункту', 'підпункт', 'підпунктом', 'підпункті', 'm'],
  subpara: ['абзац', 'абзацу', 'абзац', 'абзацом', 'абзаці', 'm'],
  note: ['примітка', 'примітки', 'примітку', 'приміткою', 'примітці', 'f'],
  sentence: ['речення', 'речення', 'речення', 'реченням', 'реченні', 'n'],
  heading: ['назва', 'назви', 'назву', 'назвою', 'назві', 'f'],
};
const PLURAL_INS = { article: 'статтями', para: 'частинами', point: 'пунктами', subpoint: 'підпунктами', item: 'підпунктами', subpara: 'абзацами', section: 'розділами', chapter: 'главами' };
const PLURAL_NOM = { article: 'статті', para: 'частини', point: 'пункти', subpoint: 'підпункти', item: 'підпункти', subpara: 'абзаци', section: 'розділи', chapter: 'глави' };
// Закінчення порядкового слова: тверда основа («друг-»), м'яка («трет-»).
const ORD_END = {
  m: { hard: ['ий', 'ого', 'ий', 'им', 'ому'], soft: ['ій', 'ього', 'ій', 'ім', 'ьому'] },
  n: { hard: ['е', 'ого', 'е', 'им', 'ому'], soft: ['є', 'ього', 'є', 'ім', 'ьому'] },
  f: { hard: ['а', 'ої', 'у', 'ою', 'ій'], soft: ['я', 'ьої', 'ю', 'ьою', 'ій'] },
};
const ORDINAL = new Set(['para', 'subpara', 'sentence']);

function numIn(type, num, c) {
  const n = displayNum(num);
  if (/^[ivxlc]+$/iu.test(n)) return n.toUpperCase(); // розділ II
  if (/^\p{L}$/u.test(n)) return `«${n}»`;
  if (!ORDINAL.has(type)) return n;
  const word = nodeLabel({ type: 'subpara', num: String(num) }).split(' ')[1]; // «другий»; понад 20 — цифри
  if (!/(?:ий|ій)$/u.test(word || '')) return n;
  return word.slice(0, -2) + ORD_END[NOUN[type][5]][word.endsWith('ій') ? 'soft' : 'hard'][CASE[c]];
}
const stepIn = (s, c) => `${NOUN[s.type][CASE[c]]}${s.num === '' || s.num == null ? '' : ` ${numIn(s.type, s.num, c)}`}`;

/** Кроки від більшого до меншого → «абзац другий пункту 6»; null — якщо це не звичайні елементи (назва постанови тощо). */
function describe(steps, c = 'nom') {
  if (!steps?.length || steps.some((s) => !NOUN[s.type] || (!s.num && s.type !== 'heading' && s.type !== 'note'))) return null;
  // Нумерація статей наскрізна — розділ, у якому стоїть стаття, зайвий.
  const at = steps.findIndex((s) => s.type === 'article');
  return steps.slice(Math.max(at, 0)).reverse().map((s, k) => stepIn(s, k ? 'gen' : c)).join(' ');
}
/** Кілька елементів у знахідному відмінку: «пункти 5–12, абзац другий пункту 3». */
function describeAll(list) {
  const groups = new Map();
  for (const steps of list) {
    const last = steps?.at(-1);
    const one = describe(steps, 'acc');
    const outer = steps?.length > 1 ? describe(steps.slice(0, -1), 'gen') : '';
    const key = last && PLURAL_NOM[last.type] && /^\d+$/.test(last.num) ? `${last.type}|${outer}` : `=${one}`;
    if (!groups.has(key)) groups.set(key, { one, outer, type: last?.type, nums: [] });
    groups.get(key).nums.push(Number(last?.num));
  }
  return [...groups.values()].map((g) => (g.nums.length > 1 && g.nums.every(Boolean) ? `${PLURAL_NOM[g.type]} ${ranges(g.nums)}${g.outer ? ` ${g.outer}` : ''}` : g.one)).filter(Boolean);
}

const TYPE_OF = Object.entries(NOUN).filter(([t]) => t !== 'item' && t !== 'heading').map(([t, n]) => [n[0], t]);

/** «Порядок ведення … → пункт 6 → абзац другий» → {doc: 'Порядок ведення …' | null, steps}. */
function pathSteps(path) {
  const parts = String(path ?? '').split(' → ').map((x) => x.trim()).filter(Boolean);
  const steps = [];
  let doc = null;
  for (const p of parts) {
    const w = p.split(/\s+/);
    const type = TYPE_OF.find(([word]) => word === w[0].toLowerCase())?.[1];
    if (!type) {
      if (steps.length) return { doc, steps: null };
      doc = p;
      continue;
    }
    const raw = w.slice(1).join(' ').replace(/[«»]/g, '');
    steps.push({ type, num: normalizeNum(String(ordinalValue(raw) ?? raw)) });
  }
  return { doc, steps };
}

const elementSteps = (ref) => {
  const p = parseReference(ref);
  return p.ok ? p.steps.filter((s) => s.type !== 'attachment' && s.type !== 'body') : null;
};
const refWords = (ref, c = 'nom') => describe(elementSteps(ref), c) || String(ref ?? '');

const typeKey = (t) => (t === 'item' ? 'subpoint' : t);
const sameStep = (a, b) => typeKey(a.type) === typeKey(b.type) && normalizeNum(a.num) === normalizeNum(b.num);
const startsWithSteps = (steps, head) => head.length > 0 && head.length <= steps.length && head.every((s, k) => sameStep(s, steps[k]));
const sameSteps = (a, b) => a.length === b.length && startsWithSteps(a, b);

// Документ: називний, родовий, місцевий, орудний, рід (p — множина).
const DOC = [
  [/^порядк|^порядок/iu, ['Порядок', 'Порядку', 'Порядку', 'Порядком', 'm']],
  [/^положенн/iu, ['Положення', 'Положення', 'Положенні', 'Положенням', 'n']],
  [/^правил/iu, ['Правила', 'Правил', 'Правилах', 'Правилами', 'p']],
  [/^інструкці/iu, ['Інструкція', 'Інструкції', 'Інструкції', 'Інструкцією', 'f']],
  [/^перелік/iu, ['Перелік', 'Переліку', 'Переліку', 'Переліком', 'm']],
  [/^статут/iu, ['Статут', 'Статуту', 'Статуті', 'Статутом', 'm']],
  [/^регламент/iu, ['Регламент', 'Регламенту', 'Регламенті', 'Регламентом', 'm']],
  [/^методик/iu, ['Методика', 'Методики', 'Методиці', 'Методикою', 'f']],
  [/^вимог/iu, ['Вимоги', 'Вимог', 'Вимогах', 'Вимогами', 'p']],
  [/^закон/iu, ['Закон', 'Закону', 'Законі', 'Законом', 'm']],
  [/^кодекс/iu, ['Кодекс', 'Кодексу', 'Кодексі', 'Кодексом', 'm']],
  [/^конституці/iu, ['Конституція', 'Конституції', 'Конституції', 'Конституцією', 'f']],
  [/^постанов/iu, ['постанова', 'постанови', 'постанові', 'постановою', 'f']],
  [/^розпорядженн/iu, ['розпорядження', 'розпорядження', 'розпорядженні', 'розпорядженням', 'n']],
  [/^наказ/iu, ['наказ', 'наказу', 'наказі', 'наказом', 'm']],
  [/^указ/iu, ['указ', 'указу', 'указі', 'указом', 'm']],
  [/^рішенн/iu, ['рішення', 'рішення', 'рішенні', 'рішенням', 'n']],
];
const ACT = ['акт', 'акта', 'акті', 'актом', 'm'];
const docForms = (word) => DOC.find(([re]) => re.test(String(word ?? '').trim()))?.[1] || null;
const KIND_BY_TYPE = { 1: 'закон', 2: 'постанова', 3: 'указ', 6: 'розпорядження', 9: 'наказ', 21: 'кодекс', 22: 'рішення', 100: 'конституція', 124: 'кодекс', 216: 'конституція' };
const SAME_GEN = { m: 'того самого', n: 'того самого', f: 'тієї самої', p: 'тих самих' };
const CURRENT_LOC = { m: 'чинному', n: 'чинному', f: 'чинній', p: 'чинних' };
const APPROVED = { m: 'затверджений', f: 'затверджена', n: 'затверджене', p: 'затверджені' };

// ─── Дрібниці ──────────────────────────────────────────────────────────────

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const low = (s) => (s && !/^\p{Lu}{2}/u.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const short = (s, n) => {
  const t = flat(s);
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const noDot = (s) => flat(s).replace(/[.;,\s]+$/u, '');
/** Текст усередині «…»: вкладені лапки — „…“. */
const inner = (s) => flat(s).replace(/[«"](?=[\p{L}\d„(])/gu, '„').replace(/[»"”]/gu, '“');
const inQuotes = (s, n = 120) => `«${inner(short(s, n))}»`;
const uniq = (xs) => [...new Set(xs)];
const plural = (n, one, few, many) => {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};
/** «з 1 акта», «з 3 актів». */
const ofActs = (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'акта' : 'актів'}`;
const changesWord = (n) => `${n} ${plural(n, 'зміна', 'зміни', 'змін')}`;
/** «4, 6–9, 12» — діапазон лише там, де в ньому справді всі номери. */
function ranges(list) {
  const xs = uniq(list).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < xs.length;) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    if (j - i >= 2) out.push(`${xs[i]}–${xs[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(xs[k]));
    i = j + 1;
  }
  return out.join(', ');
}
const atLines = (list) => (uniq(list).length === 1 ? `рядок ${list[0]}` : `рядки ${ranges(list)}`);
/** Перші n записів через «; », решта — «ще N». */
const firstOf = (xs, n = SHOW_LIST, sep = '; ') => `${xs.slice(0, n).join(sep)}${xs.length > n ? `${sep}ще ${xs.length - n}` : ''}`;
/** Те саме для рядків проєкту: у решти названо хоча б рядки, щоб людина могла їх знайти. */
const listed = (xs, say, line = (x) => x.line) => `${xs.slice(0, SHOW_LIST).map(say).join('; ')}${xs.length > SHOW_LIST ? `; ще ${xs.length - SHOW_LIST} — ${atLines(xs.slice(SHOW_LIST).map(line))}` : ''}`;
/** «1, 2, 3, …, 17, 18»: середину пропущено, але не стверджено, що там усі номери. */
const shortNums = (nums) => (nums.length <= 6 ? nums.join(', ') : `${nums.slice(0, 3).join(', ')}, …, ${nums.slice(-2).join(', ')}`);
/** Назви інструментів і параметрів у тексті для людини не потрібні. */
const noTools = (s) => flat(s)
  .replace(/зміна (№ \d+) не застосовна/gu, 'зміну $1 внести не можна')
  .replace(/не застосовано(?=[,;]|$)/gu, 'не внесено')
  .replace(/передайте в check_\w+ і\s/gu, 'передайте й ')
  .replace(/\s*\([^()]*\b(?:get|check|make|search|draft)_\w+[^()]*\)/gu, '')
  .replace(/\b(?:get|check|make|search|draft)_\w+/gu, 'окремою перевіркою')
  .replace(/(?<![\p{L}\d_])(?:att|art|sec|chp|point|para)_\w+\s+—\s+/gu, '');
/** Виділене в [дужках] слово з порівняння абзаців → жирним (лише коли дужки — наші, а не з тексту). */
const boldMark = (s) => ((s.match(/\[/g) || []).length === 1 && (s.match(/\]/g) || []).length === 1 ? s.replace(/\[([^\]]*)\]/u, (_, x) => (x === 'немає' ? '**[слів немає]**' : x.replace(/^(.*?)([.,;:]*)$/u, '**$1**$2'))) : s);

const MARK = /^\s*(?:(\d+(?:[.-]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*|[а-щьюяєіїґ])\)|(\d+(?:[.-]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*)\.)(?=\s|\p{L})/u;
const INTRO = /^\s*(?:Відповідно|Згідно|Керуючись|На\s+(?:підставі|виконання|реалізацію)|З\s+метою)(?![\p{L}])/u;

/**
 * Схожа фраза в офіційному тексті замість слів, яких там немає. Лише коли сумніву немає: щонайменше три слова, дві третини
 * збігаються, серед них два змістовні, довжина майже та сама, і другого такого місця в елементі немає. Інакше — null.
 */
export function similarPhrase(words, text) {
  const parts = quoteParts(words);
  if (parts.length !== 1) return null;
  const want = parts[0].filter((t) => t.word);
  if (want.length < 3) return null;
  const hay = tokenize(text);
  const d = closestDiff(parts, hay);
  if (!d || d.sim < 0.66 || !d.official.includes('**') || d.official.includes('…')) return null;
  const off = tokenize(d.official.replace(/\*\*/g, ''));
  const keys = new Set(off.map((t) => t.key));
  if (want.filter((t) => t.key.length >= 4 && keys.has(t.key)).length < 2) return null;
  if (Math.abs(off.filter((t) => t.word).length - want.length) > Math.max(1, Math.floor(want.length / 3))) return null;
  const at = hay.findIndex((_, i) => off.every((t, k) => hay[i + k]?.key === t.key));
  if (at < 0) return null;
  for (const rest of [hay.slice(0, at), hay.slice(at + off.length)]) {
    const other = closestDiff(parts, rest);
    if (other && other.sim >= d.sim) return null;
  }
  return { shown: d.official, tokens: off };
}

/** Чи абзац таблиці — це офіційний абзац, у якому лише слова words стоять замість official. */
function onlyTheseWords(cell, words, official, line) {
  const t = tokenize(cell);
  const w = tokenize(words);
  if (!w.length) return false;
  const want = tokenize(line).map((x) => x.key).join(' ');
  for (let i = 0; i + w.length <= t.length; i++) {
    if (!w.every((x, k) => t[i + k].key === x.key)) continue;
    const now = [...t.slice(0, i), ...official, ...t.slice(i + w.length)].map((x) => x.key).join(' ');
    if (now === want) return true;
  }
  return false;
}

// ─── Розкладання знахідок ──────────────────────────────────────────────────

const GROUP = { effects: 1, element: 2, words: 3, numbering: 4, reference: 5, table: 6 };
const OP_TEXT = {
  replace_words: 'замінити слова', delete_words: 'виключити слова', insert_after_words: 'доповнити словами', append_words: 'доповнити словами',
  restate: 'викласти', replace_elements: 'замінити', insert_sentence: 'доповнити реченням', delete_element: 'виключити', renumber: 'перенумерувати',
};
/** Порядок у «Перевірити самостійно»: спершу зміни, далі їхні наслідки, посилання, таблиця. */
const SELF_ORDER = ['check_element', 'unrecognized', 'unsupported', 'annexed', 'time', 'error', 'date', 'note', 'other', 'future', 'effects', 'effects_partial', 'effects_unseen', 'status', 'elements', 'suspended', 'unresolved', 'registration', 'alias', 'quotes', 'eu', 'table'];
/** На ці частини акта не посилаються як на елемент — наслідків для посилань зміна не має. */
const NOT_REFERENCED = new Set(['sentence', 'heading', 'title', 'preamble']);
const IN_FORCE = new Set([4, 5]);
const REASONS = [
  [/^не вдалося визначити, до якого акта зміна$/u, 'сервер не визначив, чи це зміна до акта і до якого саме'],
  [/в усіх відмінках/u, 'заміни в усіх відмінках і «по всьому тексту» сервер не перевіряє'],
  [/^вид зміни не розпізнано$/u, 'сервер не зрозумів, яку зміну вносять'],
  [/нову редакцію викладено окремим документом/u, 'нову редакцію викладено окремим документом, що додається: з чинним текстом сервер її не порівнює'],
];

export function projectView(res) {
  const { rep, refs, eff, date } = res;
  const amendments = amendmentsView(rep);
  const references = referencesView(refs);
  const effects = effectsView(eff);
  const srcLines = String(res.text ?? '').split(/\r?\n/);
  const fix = [];
  const self = [];
  const touched = new Set();
  const named = new Set(); // акти, названі в розділах

  const addFix = (f) => {
    const row = { lines: [], tableLines: [], changes: [], acts: [], ...f };
    row.changes.forEach((n) => touched.add(n));
    row.acts.forEach((n) => named.add(n));
    fix.push(row);
    return row;
  };
  const addSelf = (s) => {
    const item = { lines: [], tableLines: [], changes: [], acts: [], ...s };
    item.changes.forEach((n) => touched.add(n));
    item.acts.forEach((n) => named.add(n));
    self.push(item);
    return item;
  };

  // ── Назви актів ──
  const docOf = (nreg) => rep.acts.get(nreg)?.doc || refs.acts.get(nreg)?.doc || res.index?.byNreg?.(nreg) || null;
  const kindForms = (nreg) => {
    const d = docOf(nreg);
    const code = d?.types.find((t) => KIND_BY_TYPE[t]);
    return docForms(code ? KIND_BY_TYPE[code] : d?.types.map((t) => res.dicts?.types?.get(t)).find(Boolean)) || ACT;
  };
  const statusOf = (nreg) => refs.acts.get(nreg)?.summary?.status || rep.acts.get(nreg)?.summary?.status || null;
  const titleOf = (nreg) => rep.acts.get(nreg)?.summary?.title || refs.acts.get(nreg)?.summary?.title || docOf(nreg)?.title || nreg;
  const numOf = (nreg) => docOf(nreg)?.organs?.[0]?.num || '';
  const isLaw = (nreg) => ['Закон', 'Кодекс', 'Конституція'].includes(kindForms(nreg)[0]);
  const actIn = (nreg, c = 0, n = 90) => {
    const f = kindForms(nreg);
    if (f[0] === 'Кодекс' || f[0] === 'Конституція') return short(titleOf(nreg), n);
    if (f[0] === 'Закон') return `${f[c]} ${inQuotes(titleOf(nreg), n)}`;
    return numOf(nreg) ? `${f[c]} № ${numOf(nreg)}` : `${f[c]} ${inQuotes(titleOf(nreg), n)}`;
  };
  /** Затверджений документ, якого стосуються всі зміни до акта («Порядок»), або null. */
  const changedDoc = (nreg) => {
    const list = rep.acts.get(nreg)?.list || [];
    const words = uniq(list.map((ins) => (ins.attachment && ins.attachment.annex == null ? docForms(ins.attachment.name)?.[0] : null)));
    return words.length === 1 && words[0] ? docForms(words[0]) : null;
  };
  const sourceName = (nreg) => {
    const d = changedDoc(nreg);
    return d && !isLaw(nreg) ? `${d[0]}, ${APPROVED[d[4]]} ${actIn(nreg, 3)},` : cap(isLaw(nreg) || !numOf(nreg) ? actIn(nreg, 0, 140) : `${actIn(nreg)} ${inQuotes(titleOf(nreg), 110)}`);
  };

  // ── Зміни: де вони в проєкті ──
  const viewOf = new Map([...amendments.items, ...amendments.unrecognized].map((x) => [x.n, x]));
  const perLine = new Map();
  for (const { ins } of rep.results) perLine.set(ins.line, (perLine.get(ins.line) || 0) + 1);
  const label = (line) => {
    const m = String(srcLines[line - 1] ?? '').match(MARK);
    if (!m) return null;
    return m[1] ? `підпункт ${/^\p{L}$/u.test(m[1]) ? `«${m[1]}»` : m[1]}` : `пункт ${m[2]}`;
  };
  const insertText = (i) => {
    const nums = i.nums.filter(Boolean);
    if (i.count > 1 || nums.length > 1) return `доповнити ${PLURAL_INS[i.type] || 'елементами'}${nums.length ? ` ${nums.map((x) => numIn(i.type, x, 'ins')).join(', ')}` : ''}`;
    if (nums.length && NOUN[i.type]) return `доповнити ${stepIn({ type: i.type, num: nums[0] }, 'ins')}`;
    return `доповнити ${NOUN[i.type]?.[5] === 'f' ? 'новою' : 'новим'} ${NOUN[i.type]?.[3] || 'елементом'}`;
  };
  const renumberText = (ins) => {
    const from = ins.renumber?.from || [];
    const last = (x) => x?.[x.length - 1];
    if (!from.length || !last(from[0])) return 'перенумерувати';
    const type = last(from[0]).type;
    const a = displayNum(last(from[0]).num);
    const b = displayNum(last(from[from.length - 1]).num);
    const outer = describe(from[0].slice(0, -1), 'gen');
    return `${from.length > 1 ? `${PLURAL_NOM[type] || 'елементи'} ${a}–${b}` : describe([last(from[0])]) || 'елемент'}${outer ? ` ${outer}` : ''} — перенумерувати`;
  };
  const what = (ins) => {
    if (ins.op === 'renumber') return renumberText(ins);
    let el = ins.op === 'replace_elements' ? (ins.targets || []).map((t) => describe(t)).filter(Boolean).join(', ') : describe(ins.target) || (ins.target?.length ? ins.targetRef : '');
    if (el && ins.attachment?.annex != null) el += ` додатка${/^\d+$/.test(ins.attachment.annex) ? ` ${ins.attachment.annex}` : ''}`;
    const op = ins.op === 'insert_element' ? insertText(ins.insert) : OP_TEXT[ins.op];
    return [el, op].filter(Boolean).join(' — ');
  };
  /** Слова зміни; якщо розбір лишив від них одне дієслово — увесь рядок проєкту. */
  const wording = (ins) => noDot(ins.raw.length < 20 ? String(srcLines[ins.line - 1] ?? ins.raw).replace(MARK, '') : ins.raw);
  const changes = rep.results.map(({ ins, r, nreg }) => {
    const l = label(ins.line);
    const w = ins.op ? what(ins) : '';
    const start = inQuotes(wording(ins), 70);
    const c = { n: ins.n, ins, r, nreg: nreg || null, a: nreg ? rep.acts.get(nreg) : null, it: viewOf.get(ins.n), line: ins.line, label: l, steps: ins.target || [] };
    c.place = `${l ? `${l}, ` : ''}рядок ${ins.line}`;
    c.where = l ? `${c.place}${w ? ` (${w})` : `: ${start}`}` : `${c.place}: ${start}${w && perLine.get(ins.line) > 1 ? ` (${w})` : ''}`;
    return c;
  });
  const byN = new Map(changes.map((c) => [c.n, c]));
  const of = (nreg) => changes.filter((c) => c.nreg === nreg);
  const firstChange = changes.length ? Math.min(...changes.map((c) => c.line)) : null;

  /** Тексти перевірок — словами для людини: без кодів, номерів змін і шляху з повною назвою документа. */
  const human = (s, c = null) => {
    let t = noTools(s).replace(/(змін[ау]) № (\d+)/gu, (m, w, n) => (byN.get(Number(n)) ? `${w} в рядку ${byN.get(Number(n)).line}` : m.replace(/ №.*/u, '')));
    const heads = (c?.a?.structure?.attachments || []).map((x) => x.heading).filter(Boolean);
    for (const h of heads) {
      const f = docForms(h);
      t = t.split(`${h} → `).join('').replace(/(^|[\s(])([ву]) «([^«»]*(?:«[^«»]*»[^«»]*)*)»/giu, (m, b, p, x) => (x === h ? `${b}${p} ${f ? f[2] : 'документі'}` : m));
    }
    t = t.replace(/(^|[\s(])([ву]) «([^«»]+)»/giu, (m, b, p, x) => {
      const path = pathSteps(x);
      const loc = path.steps?.length ? describe(path.steps, 'loc') : null;
      return loc ? `${b}${/^[ВУ]$/u.test(p) ? (loc.startsWith('а') ? 'В' : 'У') : loc.startsWith('а') ? 'в' : 'у'} ${loc}` : m;
    });
    return noDot(t);
  };
  /** Причина помилки порталу — словами для людини. */
  const portalReason = (message) => {
    const err = res.errors.get(String(message)) || (res.stop && res.stop.message === message ? res.stop : null);
    if (err?.kind === 'daily_limit') return 'на сьогодні вичерпано ліміт запитів до порталу Ради; повторіть перевірку завтра';
    if (err?.kind === 'key_quota') return 'вичерпано вашу добову квоту звернень до порталу Ради; повторіть перевірку завтра або зверніться до адміністратора сервера';
    if (err?.kind === 'rate_limited') return 'портал Ради попросив робити запити рідше; повторіть перевірку за кілька хвилин';
    if (err?.status === 403) return 'портал Ради тимчасово не дає доступу; повторіть перевірку за кілька хвилин';
    if (err?.kind === 'not_found') return 'на порталі Ради немає картки або тексту цієї редакції';
    if (err?.kind === 'network') return 'портал Ради не відповів; повторіть перевірку пізніше';
    if (err?.kind) return 'портал Ради відповів помилкою; повторіть перевірку пізніше';
    return human(message);
  };

  // ── Чого немає: «після пункту 6 іде пункт 8», «остання — 24» ──
  const missing = (error, c, own = null) => {
    const e = noTools(error);
    const want = pathSteps((e.match(/немає: (.+?)\. (?=\p{Lu})/u) || [])[1] || '').steps;
    if (!want || want.length !== 1) return null;
    const [w] = want;
    const at = pathSteps((e.match(/^У «(.+)» немає: /u) || [])[1] || '');
    if (at.steps === null) return null;
    const g = NOUN[w.type][5];
    const doc = docForms(at.doc) || (at.doc ? null : kindForms(c.nreg));
    const inside = at.steps.length
      ? `${/^а/u.test(NOUN[at.steps[at.steps.length - 1].type][4]) ? 'в' : 'у'} ${describe(at.steps, 'loc')}`
      : doc ? `в ${!date && IN_FORCE.has(statusOf(c.nreg)?.code) ? `${CURRENT_LOC[doc[4]]} ` : ''}${doc[2]}` : 'у тексті документа';
    const such = own && sameSteps(own, want);
    const head = such ? `${g === 'f' ? 'Такої' : 'Такого'} ${NOUN[w.type][1]} немає` : `${cap(describe(want, 'gen'))} ${inside} немає`;
    const count = e.match(/Абзаців у цьому елементі: (\d+)/u);
    if (count) return { head, have: `абзаців тут — ${count[1]}`, type: w.type };
    const list = e.match(/Наявні \p{L}+: (.+?)(?: … \(усього (\d+)\))?\.(?:\s|$)/u);
    if (!list) return { head, have: '', type: w.type };
    const nums = list[1].split(', ');
    const key = (x) => {
      const k = normalizeNum(x).split('-').map(Number);
      return k.some((v) => !Number.isFinite(v)) ? null : k;
    };
    const cmp = (a, b) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? -1) !== (b[i] ?? -1)) return (a[i] ?? -1) - (b[i] ?? -1);
      return 0;
    };
    const keys = nums.map(key);
    const me = key(w.num);
    const ordered = me && keys.every((k, i) => k && (!i || cmp(keys[i - 1], k) < 0));
    const word = (i, cs) => stepIn({ type: w.type, num: normalizeNum(nums[i]) }, cs);
    if (ordered) {
      const next = keys.findIndex((k) => cmp(k, me) > 0);
      if (next > 0) return { head, have: `після ${word(next - 1, 'gen')} іде ${word(next, 'nom')}`, type: w.type };
      if (next < 0 && !list[2]) return { head, have: `${g === 'f' ? 'остання' : g === 'n' ? 'останнє' : 'останній'} — ${numIn(w.type, normalizeNum(nums[nums.length - 1]), 'nom')}`, type: w.type };
    }
    return { head, have: list[2] ? `усього їх ${list[2]}, перші номери: ${nums.slice(0, 3).join(', ')}` : `є такі номери: ${shortNums(nums)}`, type: w.type };
  };

  // ── Наслідки: чи переглянуто посилання на елемент, який змінюють ──
  const unverified = new Set(effects.unverified.map((u) => u.instruction));
  const effActs = effects.acts.filter((e) => of(e.nreg).length);
  const rawTargets = new Map(eff.acts.flatMap((e) => (e.targets || []).map((t) => [`${e.nreg}|${t.eId}`, t])));
  const targetOf = (nreg, eId) => effActs.find((e) => e.nreg === nreg)?.targets.find((t) => t.eId === eId) || null;
  /** 'none' — на таке не посилаються; 'clear' — переглянуто все, посилань не знайдено; 'hits'; 'partial'; 'unseen' — не шукали. */
  const effectState = (c) => {
    const { ins, r } = c;
    if (!['delete_element', 'restate', 'renumber', 'replace_elements'].includes(ins.op)) return 'none';
    if (ins.op !== 'renumber' && ins.op !== 'replace_elements' && NOT_REFERENCED.has(ins.target?.at(-1)?.type)) return 'none';
    const act = effActs.find((e) => e.nreg === c.nreg);
    if (!act || ins.op === 'replace_elements') return 'unseen';
    let targets;
    if (ins.op === 'renumber') {
      targets = act.targets.filter((t) => t.instruction === c.n);
      if (targets.length !== ins.renumber?.from?.length) return 'unseen';
    } else targets = [targetOf(c.nreg, r.eId)].filter(Boolean);
    if (!targets.length) return 'unseen';
    if (targets.some((t) => t.hits.length)) return 'hits';
    return act.complete ? 'clear' : 'partial';
  };
  /** Короткий уривок довкола посилання: «Органи державної влади, зазначені в абзаці другому пункту 6 цього Порядку…». */
  const excerpt = (h, ref) => {
    const s = flat(h.snippet);
    if (s.length <= 130) return s;
    const i = ref ? s.toLowerCase().indexOf(flat(ref).toLowerCase()) : -1;
    if (i < 0) return short(s, 130);
    let to = i + ref.length;
    const tail = s.slice(to, to + 45).match(/^[^,.;:)]*/u)[0];
    to += tail.length < 45 ? tail.length : tail.lastIndexOf(' ');
    let from = Math.max(0, to - 130);
    if (from > 0) from = Math.min(s.indexOf(' ', from) + 1 || from, i);
    return `${from ? '…' : ''}${s.slice(from, to).trim()}${to < s.length ? '…' : ''}`;
  };
  const hitPlace = (nreg, t, h, c = 'nom') => {
    const p = pathSteps(h.where || '');
    const el = describe(p.steps, c);
    if (!h.self) return `${el ? `${el} ` : ''}${actIn(h.nreg, el ? 1 : 0, 60)}`;
    const own = pathSteps(t.element).doc;
    const same = (p.doc || null) === (own && docForms(own)?.[0] !== kindForms(nreg)[0] && cap(kindForms(nreg)[0]) !== own ? own : null);
    const f = p.doc ? docForms(p.doc) || ACT : kindForms(nreg);
    return `${el || 'текст'} ${same ? SAME_GEN[f[4]] : f[4] === 'f' ? 'самої' : 'самого'} ${f[1]}`;
  };
  const hitText = (nreg, t, h) => {
    const raw = rawTargets.get(`${nreg}|${t.eId}`)?.hits[t.hits.indexOf(h)];
    return `${hitPlace(nreg, t, h)}: «${inner(excerpt(h, raw?.ref))}»`;
  };
  // Положення з посиланням проєкт теж змінює — можливо, посилання вже враховано.
  const alsoChanged = (nreg, h) => changes.find((c) => {
    if (c.nreg !== (h.self ? nreg : h.nreg) || !c.r.path || !h.where || !['delete_element', 'restate', 'replace_elements', 'replace_words', 'delete_words'].includes(c.ins.op)) return false;
    return c.r.path === h.where || h.where.startsWith(`${c.r.path} → `) || c.r.path.startsWith(`${h.where} → `);
  });
  const bySelfFirst = (xs) => [...xs].sort((x, y) => Number(y.h.self) - Number(x.h.self));
  const oneOrMore = (n) => (n === 1 ? 'посилається' : 'посилаються:');

  // ── 1. Зміни, які можна внести: наслідки ──
  for (const c of changes) {
    if (c.r.status !== 'ok') continue;
    const act = effActs.find((e) => e.nreg === c.nreg);
    const own = (act?.targets || []).filter((t) => t.instruction === c.n && t.hits.length);
    if (!own.length) continue;
    const hits = bySelfFirst(own.flatMap((t) => t.hits.map((h) => ({ t, h }))));
    const handled = new Map(hits.map(({ h }) => [h, alsoChanged(c.nreg, h)?.line]).filter(([, line]) => line && line !== c.line));
    const kind = own[0].kind;
    const last = c.ins.target?.at(-1);
    const noun = NOUN[last?.type] || NOUN.point;
    const source = { changes: [c.n], lines: [c.line], acts: [c.nreg, ...hits.filter((x) => !x.h.self).map((x) => x.h.nreg)], hits: hits.map((x) => x.h) };
    const shown = hits.slice(0, SHOW_HITS).map(({ t, h }) => (kind === 'renumber' ? `на ${describe(pathSteps(t.element).steps, 'acc') || t.element} (стане ${refWords(t.newLabel)}) — ` : '') + hitText(c.nreg, t, h) + (handled.has(h) ? ` (це положення проєкт теж змінює — рядок ${handled.get(h)})` : ''));
    const allHandled = hits.every((x) => handled.has(x.h));
    const more = hits.length > SHOW_HITS ? `; ще ${hits.length - SHOW_HITS}` : '';
    const also = c.r.problems?.length ? `. Крім того, ${c.r.problems.map((p) => human(p, c)).join('; ')}` : '';
    if (kind === 'restate') {
      addSelf({ kind: 'effects', ...source, title: cap(c.where), text: `на ${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]} ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Після нової редакції посилання лишаться — перевірте, чи вони досі слушні${also}` });
    } else if (allHandled) {
      addSelf({ kind: 'effects', ...source, title: cap(c.where), text: `на ${kind === 'delete' ? `${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]}` : 'старі номери'} ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Перевірте, чи ця зміна прибирає посилання${also}` });
    } else if (kind === 'delete') {
      addFix({
        group: GROUP.effects, ...source, where: c.where,
        wrong: `На ${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]} ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Після виключення ${hits.length === 1 ? 'посилання веде' : 'посилання ведуть'} в нікуди${also}`,
        todo: `Змінити й ${hits.length === 1 ? (hits[0].h.self ? describe(pathSteps(hits[0].h.where).steps, 'acc') || 'це положення' : hitPlace(c.nreg, hits[0].t, hits[0].h, 'acc')) : 'ці положення'} або не виключати ${noun[1]}`,
      });
    } else {
      addFix({
        group: GROUP.effects, ...source, where: c.where,
        wrong: `На старі номери ${hits.length === 1 ? 'посилається' : 'посилаються'}: ${shown.join('; ')}${more}. Після перенумерації ${hits.length === 1 ? 'посилання вкаже' : 'посилання вкажуть'} не на той елемент${also}`,
        todo: hits.length === 1 ? 'Оновити номер у цьому посиланні' : 'Оновити номер у цих посиланнях',
      });
    }
  }

  // ── 2–4. Помилки змін ──
  const alsoUnseen = (c) => (unverified.has(c.n) ? `. Посилань на ${c.steps.length ? ({ f: 'цю', n: 'це' }[NOUN[c.steps.at(-1).type]?.[5]] || 'цей') : 'цей'} ${NOUN[c.steps.at(-1)?.type]?.[2] || 'елемент'} сервер теж не перевіряв` : '');
  const inElement = (c) => {
    const el = describe(c.steps, 'loc');
    return el ? `${el.startsWith('а') ? 'в' : 'у'} ${el}` : `в елементі «${c.ins.targetRef || c.it.element}»`;
  };
  const phrases = new Map(); // n → схожа фраза в офіційному тексті
  for (const c of changes) {
    const { r, ins } = c;
    const base = { changes: [c.n], lines: [c.line], acts: [c.nreg], where: c.where };
    const problems = (r.problems || []).map((p) => human(p, c));
    if (r.status === 'no_element') {
      const m = missing(r.problems?.[0], c);
      addFix({
        ...base, group: GROUP.element,
        wrong: `${m ? `${m.head}${m.have ? `: ${m.have}` : ''}${problems.length > 1 ? `; ${problems.slice(1).join('; ')}` : ''}` : cap(problems.join('; '))}${alsoUnseen(c)}`,
        todo: ins.op === 'restate' && m && NOUN[m.type] ? `Уточнити номер або доповнити ${NOUN[m.type][5] === 'f' ? 'новою' : 'новим'} ${NOUN[m.type][3]}` : 'Уточнити номер',
      });
    } else if (r.status === 'no_words') {
      const words = (ins.op === 'insert_after_words' ? ins.words?.after : ins.words?.old) ?? '';
      const loc = c.a?.structure && r.eId ? locate(c.a.structure, r.eId) : null;
      const official = loc?.found ? loc.text : r.oldText || '';
      const hint = problems[1] || '';
      const head = `Слів ${inQuotes(words, 160)} ${inElement(c)} немає`;
      let wrong = head;
      let todo = 'Звірити слова з офіційним текстом';
      if (findWords(official, words).length) {
        wrong = `Слова ${inQuotes(words, 160)} є в чинному тексті, але їх уже змінює попередня зміна цього проєкту`;
        todo = 'Узгодити ці дві зміни між собою';
      } else if (/^в елементі є: /u.test(hint)) {
        wrong = `${head}. Офіційно: ${hint.replace(/^в елементі є: /u, '')}`;
        todo = 'Записати слова так, як в офіційному тексті';
      } else {
        const ph = similarPhrase(words, official);
        if (ph) {
          phrases.set(c.n, ph.tokens);
          wrong = `${head}. Офіційно: «${inner(ph.shown)}»`;
          todo = `Виправити ${(ph.shown.match(/\*\*/g) || []).length === 2 && !/\*\*\S+\s[^*]*\*\*/u.test(ph.shown) ? 'слово' : 'слова'} в проєкті`;
        }
        const at = hint.match(/^ці слова є в: (.+) — можливо/u);
        if (at) {
          const list = at[1].split('; ').map((p) => describe(pathSteps(p).steps, 'nom') || p);
          wrong = `${wrong}. Такі слова є тут: ${list.join('; ')}`;
          if (!ph) todo = 'Звірити номер: можливо, ідеться про інше місце';
        } else if (hint) wrong = `${wrong}; ${hint}`;
      }
      addFix({ ...base, group: GROUP.words, wrong: `${wrong}${alsoUnseen(c)}`, todo });
    } else if (r.status === 'many_words') {
      const words = (ins.op === 'insert_after_words' ? ins.words?.after : ins.words?.old) ?? '';
      const k = Number((r.problems?.[0]?.match(/(\d+) рази$/u) || [])[1]) || 2;
      addFix({
        ...base, group: GROUP.words,
        wrong: `Слова ${inQuotes(words, 160)} трапляються ${inElement(c)} ${k} ${plural(k, 'раз', 'рази', 'разів')}${alsoUnseen(c)}`,
        todo: 'Уточнити, у якому саме абзаці чи реченні їх змінити',
      });
    } else if (r.status === 'numbering') {
      const taken = problems.map((p) => p.match(/^(.+?) уже є(?= в )/u)?.[1]);
      const next = problems.length === 1 && problems[0].match(/новий мав би бути (\S+), а не/u);
      let wrong = cap(problems.join('; '));
      let todo = 'Узгодити номери з чинним текстом';
      if (taken.length && taken.every(Boolean)) {
        wrong = `${cap(taken.join(', '))} уже є${c.steps.length ? ` ${inElement(c)}` : ''}`;
        todo = taken.length === 1 ? `Дати інший номер або викласти ${refWords(taken[0], 'acc')} в новій редакції` : 'Дати інші номери або викласти ці елементи в новій редакції';
      } else if (next) todo = `Дати новому елементу номер ${next[1]}`;
      else if (ins.op === 'restate') todo = 'Виправити номер елемента або номер на початку нової редакції';
      else if (ins.op === 'renumber') todo = 'Виправити перенумерацію';
      addFix({ ...base, group: GROUP.numbering, wrong: `${wrong}${alsoUnseen(c)}`, todo });
    }
  }

  // ── Зміни, які має перевірити людина ──
  const unseenTail = (list) => {
    const xs = list.filter((c) => c.nreg && unverified.has(c.n));
    if (!xs.length) return '';
    return `. Чи посилаються на ${list.length > 1 ? 'ці елементи' : 'цей елемент'} інші норми, теж не перевірено${xs.length < list.length ? ` (${atLines(xs.map((c) => c.line))})` : ''}`;
  };
  for (const c of changes.filter((x) => x.r.status === 'check_element')) {
    addSelf({
      kind: 'check_element', changes: [c.n], lines: [c.line], acts: [c.nreg], title: cap(c.where),
      text: [
        `зміну можна внести, але сервер не певен, що це той елемент: ${(c.r.problems || []).map((p) => human(p, c)).join('; ')}`,
        c.it.currentText ? `. Чинний текст: ${inQuotes(c.it.currentText, 350)}` : '', c.it.newText ? `. Після зміни: ${inQuotes(c.it.newText, 350)}` : '', unseenTail([c]),
      ].join(''),
    });
  }
  // Акт, якого сервер не отримав чи не визначив, — одним пунктом з усім, що від нього залежить.
  const unavailable = new Map(); // ключ причини → {reason, time, acts, changes, refLines, quoteLines, table}
  const lost = (key, reason) => {
    if (!unavailable.has(key)) unavailable.set(key, { key, reason, acts: new Set(), changes: [], refLines: [], quoteLines: [], tableLines: [] });
    return unavailable.get(key);
  };
  const lostReason = (a) => {
    if (!a) return null;
    if (a.skipped === 'time') return ['time', 'сервер не встиг отримати. Повторіть перевірку з тим самим текстом — вона продовжиться'];
    const failed = a.skipped || a.error;
    if (failed) return [`error:${portalReason(failed)}`, portalReason(failed)];
    if (a.noEdition || a.noEditionAtDate) return ['date', `на ${fmtDate(date)} такого тексту ще не було`];
    return null;
  };
  for (const c of changes) {
    const why = c.a && !c.a.results ? lostReason(c.a) : null;
    if (!why) continue;
    const u = lost(...why);
    u.acts.add(c.nreg);
    u.changes.push(c.n);
  }
  const groups = new Map();
  for (const c of changes) {
    if (!['unrecognized', 'unsupported'].includes(c.r.status) || (c.a && !c.a.results)) continue;
    const raw = (c.r.problems || []).join('; ');
    const unresolved = !c.nreg && !c.ins.annexed && /^акт не визначено: /u.test(raw);
    const reason = unresolved
      ? `сервер не визначив, який це акт — ${inQuotes(c.ins.act?.raw, 120)}: ${human(raw.replace(/^акт не визначено: /u, ''), c)}`
      : REASONS.find(([re]) => re.test(raw))?.[1] || human(raw, c) || 'сервер не розібрав цієї зміни';
    if (!groups.has(reason)) groups.set(reason, { reason, list: [], act: unresolved ? c.ins.act : null });
    groups.get(reason).list.push(c);
  }
  for (const g of groups.values()) {
    const [first] = g.list;
    const one = g.list.length === 1;
    const candidates = g.act ? amendments.unresolvedActs.find((u) => u.instructions.includes(first.n))?.candidates || [] : [];
    g.item = addSelf({
      kind: first.ins.annexed ? 'annexed' : first.r.status, changes: g.list.map((c) => c.n), lines: g.list.map((c) => c.line), acts: uniq(g.list.map((c) => c.nreg).filter(Boolean)),
      title: one ? `${cap(first.place)}` : `${cap(changesWord(g.list.length))}: ${g.list.length <= SHOW_LIST ? g.list.map((c) => c.place).join('; ') : atLines(g.list.map((c) => c.line))}`,
      after: one ? ` (${inQuotes(wording(first.ins), 110)})` : '',
      text: `${g.reason}${candidates.length ? `. Можливо: ${firstOf(candidates.map((x) => inQuotes(x.replace(/^\S+ — /u, ''), 90)), 3)}` : ''}${unseenTail(g.list)}`,
    });
  }

  // Зміна виконується, але сервер має застереження. Найчастіше — «нумерацію наступних не змінено»: такі разом.
  const noted = changes.filter((x) => x.r.status === 'ok' && x.r.problems?.length && !touched.has(x.n));
  const gaps = noted.filter((c) => c.r.problems.every((p) => /^після виключення .+ нумерацію наступних \([^()]*\) не змінено$/u.test(p)));
  if (gaps.length > 1) {
    addSelf({
      kind: 'note', changes: gaps.map((c) => c.n), lines: gaps.map((c) => c.line), acts: uniq(gaps.map((c) => c.nreg)), title: 'Нумерація після виключення',
      text: `номери наступних елементів не змінено: ${listed(gaps, (c) => c.where)}. Перевірте, чи пропуск у нумерації — навмисний`,
    });
  }
  for (const c of noted.filter((x) => !touched.has(x.n))) {
    addSelf({ kind: 'note', changes: [c.n], lines: [c.line], acts: [c.nreg], title: cap(c.where), text: `зміну можна внести, але ${c.r.problems.map((p) => human(p, c)).join('; ')}` });
  }

  // ── Майбутні редакції змінюваних актів ──
  const futureOpen = new Set(); // зміни, для яких майбутню редакцію не звірено чи вона їх зачіпає
  const compared = (c) => !['unrecognized', 'unsupported', 'not_checked'].includes(c.r.status);
  for (const a of rep.acts.values()) {
    const mine = of(a.nreg).filter(compared);
    if (!mine.length) continue;
    for (const f of a.future || []) {
      const parts = [];
      const hit = new Set();
      const put = (list, text) => {
        if (!list.length) return;
        list.forEach((c) => hit.add(c.n));
        parts.push(`${text} — ${listed(list, (c) => `${describe(c.steps) || 'зміна'} (${c.place})`)}`);
      };
      if (f.more) put(mine, `є ще пізніші редакції (${f.more}), яких сервер не порівнював: зміни`);
      else {
        put(mine.filter((c) => f.changed.includes(c.r.eId)), 'змінюється');
        put(mine.filter((c) => f.missing.includes(c.r.eId)), 'у ній уже немає');
        const bad = f.error && !f.unparsed.length;
        put(mine.filter((c) => (bad ? !hit.has(c.n) && (c.r.eId || c.r.status === 'ok') : f.unparsed.includes(c.r.eId) || (!c.r.eId && c.r.status === 'ok'))), bad && /\(час\)/u.test(f.error) ? 'не встигли порівняти (повторіть перевірку)' : 'не вдалося порівняти');
      }
      if (!parts.length) continue;
      hit.forEach((n) => futureOpen.add(n));
      addSelf({
        kind: 'future', changes: [...hit], lines: uniq([...hit].map((n) => byN.get(n).line)), acts: [a.nreg],
        title: `Майбутня редакція${f.more ? '' : /^\d/.test(f.label) ? ` від ${f.label}` : f.label.startsWith('«') ? ` ${f.label}` : ` (${f.label})`}`, after: ` (${actIn(a.nreg)})`,
        text: `${parts.join('; ')}. Звірте ці зміни з текстом, який діятиме пізніше`,
      });
    }
  }

  // ── Посилання, яких сервер не побачив ──
  for (const e of effActs) {
    if (!e.targets.length || e.complete) continue;
    const names = describeAll(e.targets.map((t) => pathSteps(t.element).steps));
    const external = e.targets.flatMap((t) => t.hits).filter((h) => !h.self).length;
    const l = e.linked;
    const details = [];
    let head;
    if (!l || l.state !== 'ready') {
      head = `інших актів сервер не переглядав, бо ${l?.state === 'building' ? "офіційний перелік зв'язків між актами ще завантажується — повторіть перевірку за хвилину" : l?.state === 'no_dokid' ? 'не вдалося знайти цей акт у переліку зв’язків' : "офіційний перелік зв'язків між актами зараз недоступний"}`;
    } else {
      head = external ? `знайдені названо вище, але перелік може бути неповним` : l.eligible ? 'у переглянутому немає, але перелік може бути неповним' : "в офіційному переліку зв'язків таких актів не вказано, але перелік може бути неповним";
      if (l.eligible) details.push(`переглянуто ${l.reviewed.length} з ${ofActs(l.eligible)}`);
      if (l.notReviewedTime) details.push(`не встигли — ${l.notReviewedTime}, повторіть перевірку`);
      const limited = l.errors.filter((x) => x.message === res.stop?.message);
      if (l.notReviewedStopped + limited.length) details.push(`не отримано через ліміт порталу — ${l.notReviewedStopped + limited.length}`);
      if (l.overLimit.length) details.push(`понад межу перегляду — ${l.overLimit.length}, перевірте їх вручну: ${firstOf(l.overLimit.map((d) => actIn(d.nreg, 0, 60)), 3, ', ')}`);
      if (l.errors.length > limited.length) details.push(`не вдалося отримати: ${firstOf(l.errors.filter((x) => !limited.includes(x)).map((x) => actIn(x.nreg, 0, 60)), 3, ', ')}`);
      if (l.notInIndex) details.push(`нових актів, яких сервер ще не знає, — ${l.notInIndex}`);
      if (l.listIncomplete) details.push(`у картці акта таких зв'язків ${l.inCard}, у відкритому переліку — ${l.inLinks}`);
    }
    const ns = of(e.nreg).filter((c) => c.r.status === 'ok' && ['delete_element', 'restate', 'renumber'].includes(c.ins.op) && effectState(c) !== 'none').map((c) => c.n);
    addSelf({
      kind: 'effects_partial', changes: ns, lines: uniq(ns.map((n) => byN.get(n).line)), acts: [e.nreg],
      title: 'Посилання з інших актів', after: ` на ${firstOf(names, SHOW_LIST, ', ')}`,
      text: `${head}${details.length ? ` (${details.join('; ')})` : ''}. Висновку «ніхто не посилається» робити не можна`,
    });
  }
  const unseen = changes.filter((c) => c.r.status === 'ok' && effectState(c) === 'unseen');
  if (unseen.length) {
    addSelf({
      kind: 'effects_unseen', changes: unseen.map((c) => c.n), lines: unseen.map((c) => c.line), acts: uniq(unseen.map((c) => c.nreg)),
      title: 'Посилання на змінені елементи', after: ` (${listed(unseen, (c) => c.where)})`,
      text: 'чи посилаються на них інші норми, для таких змін сервер не перевіряє',
    });
  }

  // ── 5. Посилання на акти ──
  const refItem = (row) => references.items.find((x) => x.nreg === row.r.doc.nreg && x.lines.includes(row.m.line) && titleKey(x.mention) === titleKey(row.m.raw));
  const found = refs.rows.filter((row) => row.r.state === 'found');
  const isIntro = (line) => firstChange !== null && line < firstChange && INTRO.test(srcLines[line - 1] ?? '');
  const refWhere = (lines, mention) => {
    const l = lines.length > 1 ? null : isIntro(lines[0]) ? 'вступ' : label(lines[0]);
    return `${l ? `${l}, ` : ''}${atLines(lines)}: ${inQuotes(mention, 130)}`;
  };
  // Нові елементи, які додає сам проєкт: посилання на них — не помилка, хоч у чинній редакції їх немає.
  const added = changes.filter((c) => c.ins.op === 'insert_element' && c.nreg).flatMap((c) => c.ins.insert.nums.map((num) => ({ c, steps: [...(c.ins.target || []), { type: c.ins.insert.type, num }] })));
  const newElement = (nreg, steps) => added.find((x) => x.c.nreg === nreg && startsWithSteps(steps, x.steps)) || null;
  // Ціль зміни, яку вже перевірено як зміну: той самий акт, рядок (або заголовок блоку цих змін) і елемент.
  const asChange = (nreg, line, steps) => {
    const same = changes.find((c) => c.nreg === nreg && c.line === line && sameSteps(c.steps, steps));
    if (same) return same;
    if (!/:\s*$/u.test(srcLines[line - 1] ?? '')) return null;
    const next = changes.find((c) => c.line > line);
    return next && next.nreg === nreg && startsWithSteps(next.steps, steps) ? next : null;
  };

  const elementRows = new Map();
  const doubtful = []; // елементи, яких сервер не перевірив
  const suspended = [];
  const newOk = [];
  let elementsOk = 0;
  const openElements = new Set(); // акти, у яких згадано елементи, не охоплені перевіркою змін
  for (const row of found) {
    const { m, r } = row;
    const { nreg } = r.doc;
    const a = refs.acts.get(nreg);
    const say = (element, why) => doubtful.push({ line: m.line, nreg, element, why });
    if (m.elements.length) openElements.add(nreg);
    if (m.elementsUncertain) say(m.elements.map((x) => refWords(x)).join('; '), human(m.elementsUncertain));
    if (m.elementsMore) say(m.elementsRaw || m.raw, `перелік довгий: перевірено перші ${m.elements.length}, ще ${m.elementsMore} — ні`);
    if (m.elementsAnnex) say(m.elementsAnnex, 'додатків у посиланнях сервер не шукає');
    for (const e of row.elements || []) {
      const steps = elementSteps(e.ref) || [];
      const twin = asChange(nreg, m.line, steps);
      if (e.found) {
        elementsOk++;
        if (e.suspended) suspended.push({ line: m.line, nreg, element: refWords(e.ref), note: e.suspended });
        continue;
      }
      if (twin && twin.r.status !== 'ok') {
        const own = [...fix, ...self].find((x) => x.changes.includes(twin.n));
        if (own) {
          own.lines = uniq([...own.lines, m.line]);
          (own.references ||= []).push(refItem(row)?.mention || m.raw);
          continue;
        }
      }
      if (twin && e.unverifiable) continue; // елемент знайдено, коли перевіряли саму зміну
      if (e.unverifiable) {
        say(refWords(e.ref), human(low(e.error)));
        continue;
      }
      const fresh = newElement(nreg, steps);
      if (fresh) {
        const sure = fresh.c.r.status === 'ok' && !(fresh.c.ins.attachment && !m.elementsDoc && !parseReference(e.ref).steps?.some((s) => s.type === 'attachment'));
        if (sure) newOk.push({ line: m.line, nreg, element: refWords(e.ref), change: fresh.c.n });
        else say(refWords(e.ref), `у чинній редакції його немає; проєкт сам додає такий елемент (${fresh.c.place}), але чи це він, сервер не певен`);
        continue;
      }
      if (twin) {
        say(refWords(e.ref), 'сервер знайшов елемент, коли перевіряв саму зміну, але не знайшов за посиланням');
        continue;
      }
      const key = `${nreg}|${titleKey(m.raw)}`;
      if (!elementRows.has(key)) elementRows.set(key, { nreg, mention: m.raw, lines: [], errors: new Map(), mentions: new Set(), quoteLines: [] });
      const x = elementRows.get(key);
      x.lines = uniq([...x.lines, m.line]);
      x.mentions.add(m);
      x.errors.set(e.ref, { error: e.error, steps });
    }
    const why = lostReason(a);
    if (why && !(row.elements && !a.error)) {
      const u = lost(...why);
      u.acts.add(nreg);
      u.refLines.push(m.line);
    }
  }
  const actRows = new Map(); // акт + зауваження → рядки тексту
  const regMissing = [];
  for (const row of found) {
    const item = refItem(row);
    for (const issue of item?.issues || []) {
      if (/^(?:елемент «|не вдалося перевірити|на дату перевірки)/u.test(issue)) continue;
      const rec = { nreg: row.r.doc.nreg, issue, mention: row.m.raw, lines: [] };
      if (/^у базі немає відомостей/u.test(issue)) {
        regMissing.push({ ...rec, line: row.m.line });
        continue;
      }
      const key = `${rec.nreg}|${issue}`;
      if (!actRows.has(key)) actRows.set(key, rec);
      actRows.get(key).lines = uniq([...actRows.get(key).lines, row.m.line]);
    }
  }
  // Змінюваний акт, якого перевірка посилань не побачила: його стан і реквізити — з перевірки змін.
  for (const a of rep.acts.values()) {
    if (!a.list.length) continue;
    const seen = [...actRows.values()].filter((x) => x.nreg === a.nreg).map((x) => x.issue);
    const status = { 1: 'акт втратив чинність', 3: 'дію акта зупинено', 6: 'акт не набрав чинності' }[a.summary?.status?.code ?? a.doc.status];
    for (const issue of [...(a.issues || []), ...(status ? [status] : [])]) {
      if (seen.includes(issue) || /^у базі немає відомостей/u.test(issue)) continue;
      actRows.set(`${a.nreg}|${issue}`, { nreg: a.nreg, issue, mention: a.list[0].act?.raw || a.doc.title, lines: uniq(a.list.map((ins) => ins.line)) });
    }
  }
  const ACT_ISSUE = [
    [/^акт втратив чинність/u, () => ['Акт втратив чинність', 'Послатися на чинний акт або прибрати посилання']],
    [/^акт не набрав чинності/u, () => ['Акт ще не набрав чинності', 'Звірити, коли він набирає чинності']],
    [/^дію акта зупинено/u, () => ['Дію акта зупинено', 'Звірити, чи можна на нього спиратися']],
    [/^назва інша: в базі «([\s\S]+)»$/u, (m) => [`Назва інша. Офіційно: ${inQuotes(m[1], 250)}`, 'Виправити назву']],
    [/^вид акта /u, (m) => [cap(m.input), 'Виправити вид акта']],
    [/^реєстрація /u, (m) => [cap(m.input), 'Виправити дату або номер реєстрації']],
    [/^/u, (m) => [cap(m.input), 'Виправити дату або номер акта']],
  ];
  const badActs = new Set();
  for (const x of actRows.values()) {
    badActs.add(x.nreg);
    const [wrong, todo] = ACT_ISSUE.map(([re, f]) => [x.issue.match(re), f]).find(([m]) => m).map((m, k, all) => (k ? m(all[0]) : null))[1];
    // Зміни до цього акта перевірено за актом, який знайшов сервер: якщо акт не той чи нечинний, «без зауважень» вони не є.
    const status = /^(?:акт |дію )/u.test(x.issue);
    const hang = of(x.nreg).filter((c) => {
      if (status) return true;
      const near = found.filter((row) => row.r.doc.nreg === x.nreg && row.m.line <= c.line).map((row) => row.m.line);
      return !near.length || x.lines.includes(Math.max(...near));
    });
    addFix({
      group: GROUP.reference, lines: x.lines, acts: [x.nreg], changes: hang.map((c) => c.n), references: [x.mention], where: refWhere(x.lines, x.mention),
      wrong: `${wrong}${hang.length ? `. Від цього залежать і зміни до нього (${atLines(hang.map((c) => c.line))})` : ''}`, todo,
    });
  }
  const unresolvedQuotes = [];
  refs.quotes.forEach((q, k) => {
    if (q.result.status !== 'not_checked') return;
    const home = [...elementRows.values()].find((x) => x.mentions.has(q.mention));
    if (home) home.quoteLines.push(q.line);
    else unresolvedQuotes.push({ q, v: references.quotes[k] });
  });
  for (const x of elementRows.values()) {
    const texts = [...x.errors.values()].map(({ error, steps }) => {
      const m = missing(error, x, steps);
      return m ? `${m.head}${m.have ? `: ${m.have}` : ''}` : cap(human(error));
    });
    addFix({
      group: GROUP.reference, lines: x.lines, acts: [x.nreg], references: [x.mention], where: refWhere(x.lines, x.mention),
      wrong: `${uniq(texts).join('; ')}${x.quoteLines.length ? `. Цитату (${atLines(x.quoteLines)}) через це не звірено` : ''}`,
      todo: x.lines.every(isIntro) ? 'Виправити підставу' : 'Виправити посилання',
    });
  }
  // Цитати.
  let quotesOk = 0;
  const formQuotes = [];
  refs.quotes.forEach((q, k) => {
    const r = q.result;
    const v = references.quotes[k];
    if (r.status === 'not_checked') return;
    if (r.status === 'exact' || (r.status === 'forms' && r.short)) {
      quotesOk++;
      return;
    }
    if (r.status === 'forms') {
      formQuotes.push({ q, v });
      return;
    }
    const at = q.targetLabels?.length ? q.targetLabels.map((x) => describe(pathSteps(x).steps, 'loc') || x).join(', ') : '';
    const place = at ? `${at.startsWith('а') ? 'В' : 'У'} ${at}` : 'В акті';
    const later = r.oldSkipped ? '. Попередніх редакцій ще не переглянуто — повторіть перевірку' : r.oldError ? '. Попередню редакцію отримати не вдалося' : '';
    const there = describe(pathSteps(r.where).steps) || r.where;
    const [wrong, todo] = {
      diff: () => [`У проєкті: «${inner(r.diff.quote)}». Офіційно: «${inner(r.diff.official)}»`, 'Виправити цитату за офіційним текстом'],
      elsewhere: () => [`${place} такого тексту немає, він є в іншому місці: ${there}`, 'Виправити номер елемента'],
      old: () => [`У чинній редакції інакше: такий текст був у редакції від ${fmtDate(r.oldEdition)}${r.changedIn ? `, його змінено ${fmtDate(r.changedIn.date)}` : ''}`, 'Оновити цитату за чинною редакцією'],
      absent: () => [`${place} такого ${r.short ? 'виразу' : 'тексту'} немає`, 'Звірити цитату з офіційним текстом'],
    }[r.status]();
    addFix({ group: GROUP.reference, lines: [q.line], acts: [v.nreg].filter(Boolean), quotes: [v.quote], where: `${label(q.line) ? `${label(q.line)}, ` : ''}рядок ${q.line}: цитата ${inQuotes(v.quote, 100)}`, wrong: `${wrong}${later}`, todo });
  });

  // Що перевірити самостійно серед посилань.
  if (doubtful.length) {
    addSelf({
      kind: 'elements', lines: uniq(doubtful.map((x) => x.line)), acts: uniq(doubtful.map((x) => x.nreg)), title: 'Посилання, які сервер не перевірив',
      text: listed(doubtful, (x) => `рядок ${x.line} — ${short(x.element, 90)} (${actIn(x.nreg, 0, 60)}): ${noDot(short(x.why, 260))}`), all: doubtful,
    });
  }
  if (suspended.length) {
    addSelf({
      kind: 'suspended', lines: uniq(suspended.map((x) => x.line)), acts: uniq(suspended.map((x) => x.nreg)), title: 'Дію норми зупинено',
      after: ' (за приміткою бази)', text: listed(suspended, (x) => `рядок ${x.line} — ${x.element} (${actIn(x.nreg, 0, 60)}): «${inner(x.note)}»`), all: suspended,
    });
  }
  // Нерозпізнані згадки: якщо той самий акт уже названо серед змін — не повторюємо.
  const inGroups = (m) => [...groups.values()].filter((g) => g.act && g.act.kind === m.kind && g.act.num === m.num && g.act.date === m.date && titleKey(g.act.title) === titleKey(m.title));
  const unknown = refs.rows.filter((row) => {
    if (row.r.state === 'found') return false;
    const same = inGroups(row.m);
    for (const g of same) g.item.lines = uniq([...g.item.lines, row.m.line]);
    return !same.length;
  });
  if (unknown.length) {
    addSelf({
      kind: 'unresolved', lines: uniq(unknown.map(({ m }) => m.line)), title: 'Акти, які сервер не розпізнав',
      text: listed(unknown, ({ m, r }) => `рядок ${m.line} — ${inQuotes(m.raw, 110)}: ${human(r.reason)}${r.candidates?.length ? ` (можливо: ${firstOf(r.candidates.map((d) => inQuotes(d.title, 70)), 2)})` : ''}`, (x) => x.m.line),
      all: unknown.map(({ m, r }) => ({ line: m.line, mention: m.raw, reason: r.reason })),
    });
  }
  if (regMissing.length) {
    addSelf({
      kind: 'registration', lines: uniq(regMissing.map((x) => x.line)), acts: uniq(regMissing.map((x) => x.nreg)), title: "Реєстрація в Мін'юсті",
      text: `${listed(regMissing, (x) => `рядок ${x.line} — ${actIn(x.nreg, 0, 60)}`)}: у базі немає відомостей про неї, звірити дату й номер реєстрації нема з чим`,
    });
  }
  const viaOther = found.filter((row) => row.r.via === 'alias' || row.r.via === 'context');
  if (viaOther.length) {
    const byName = new Map();
    for (const { m, r } of viaOther) {
      const name = r.via === 'alias' ? m.aliasName : 'зазначений';
      const key = `${name}|${r.doc.nreg}`;
      if (!byName.has(key)) byName.set(key, { name, nreg: r.doc.nreg, lines: [] });
      byName.get(key).lines.push(m.line);
    }
    addSelf({
      kind: 'alias', lines: uniq(viaOther.map(({ m }) => m.line)), acts: uniq(viaOther.map(({ r }) => r.doc.nreg)), title: 'Скорочені назви актів',
      text: `${firstOf([...byName.values()].map((x) => `«${x.name}» (${atLines(x.lines)}) — сервер вважає, що це ${isLaw(x.nreg) ? actIn(x.nreg) : `${actIn(x.nreg)} ${inQuotes(titleOf(x.nreg), 70)}`}`))}. Звірте, чи це той акт`,
    });
  }
  if (formQuotes.length) {
    addSelf({
      kind: 'quotes', lines: uniq(formQuotes.map((x) => x.q.line)), acts: uniq(formQuotes.map((x) => x.v.nreg).filter(Boolean)), title: 'Цитати збігаються не в усіх словах',
      text: `${listed(formQuotes, ({ q, v }) => `рядок ${q.line} — ${inQuotes(v.quote, 70)}: ${q.result.forms.map(([x, y]) => `«${x}» (офіційно «${y}»)`).join(', ')}`, (x) => x.q.line)}. Перевірте, чи лише відмінок змінено`,
    });
  }
  for (const { q, v } of unresolvedQuotes) {
    const a = q.act || (v.nreg ? refs.acts.get(v.nreg) : null);
    const why = lostReason(a);
    if (why) lost(...why).quoteLines.push(q.line);
  }
  const loose = unresolvedQuotes.filter(({ q, v }) => !lostReason(q.act || (v.nreg ? refs.acts.get(v.nreg) : null)));
  if (loose.length) {
    addSelf({
      kind: 'quotes', lines: uniq(loose.map((x) => x.q.line)), acts: uniq(loose.map((x) => x.v.nreg).filter(Boolean)), title: 'Цитати, які сервер не звірив',
      text: listed(loose, ({ q, v }) => `рядок ${q.line} — ${inQuotes(v.quote, 70)}: ${human(q.result.reason)}`, (x) => x.q.line),
    });
  }
  // Стан акта, який не означає ні «чинний», ні «втратив чинність».
  const odd = uniq([...refs.acts.keys(), ...[...rep.acts.values()].filter((a) => a.list.length).map((a) => a.nreg)]).filter((n) => statusOf(n) && !IN_FORCE.has(statusOf(n).code) && ![1, 3, 6].includes(statusOf(n).code));
  if (odd.length) {
    addSelf({
      kind: 'status', acts: odd, changes: odd.flatMap((n) => of(n).map((c) => c.n)), lines: uniq(found.filter((x) => odd.includes(x.r.doc.nreg)).map((x) => x.m.line)), title: 'Чинність акта',
      text: `${firstOf(odd.map((n) => `${actIn(n)} — у базі стан «${statusOf(n).label}»`))}. Звірте, чи діють згадані норми`,
    });
  }
  const futureActs = references.future.filter((f) => !(of(f.nreg).length && !openElements.has(f.nreg)));
  if (futureActs.length) {
    addSelf({
      kind: 'future', acts: futureActs.map((f) => f.nreg), title: 'Майбутні редакції згаданих актів',
      text: `${firstOf(futureActs.map((f) => `${actIn(f.nreg)} — ${firstOf(f.editions, 3, ', ')}`))}. Чи змінять вони згадані норми, сервер не порівнював`,
    });
  }
  if (references.euActs.length) {
    const eu = new Map();
    for (const e of references.euActs) {
      const key = e.raw.replace(/^\p{L}+/u, (w) => w.slice(0, 5).toLowerCase());
      if (!eu.has(key)) eu.set(key, { raw: e.raw, lines: [] });
      eu.get(key).lines.push(e.line);
    }
    addSelf({ kind: 'eu', lines: uniq(references.euActs.map((e) => e.line)), title: 'Акти ЄС', text: `${firstOf([...eu.values()].map((e) => `${short(e.raw, 80)} (${atLines(e.lines)})`))}. У базі Ради їх немає, тож сервер їх не перевіряє` });
  }

  // ── 6. Порівняльна таблиця ──
  const t = amendments.table;
  const tableOk = { checked: 0, matched: 0, noColumns: false };
  if (t) {
    const blocks = rep.table.blocks.filter((b) => b.nreg);
    if (!t.blocks.length && !t.unresolved.length) {
      addSelf({ kind: 'table', title: 'Порівняльна таблиця', text: 'сервер не знайшов у ній назви акта, тож не звіряв. Вставте таблицю з Word разом із рядком, де названо акт' });
    }
    blocks.forEach((b, k) => {
      const v = t.blocks[k];
      const a = rep.acts.get(b.nreg);
      const why = !a.results ? lostReason(a) : null;
      if (why) {
        const u = lost(...why);
        u.acts.add(b.nreg);
        u.tableLines.push(b.line);
        return;
      }
      if (!b.result) {
        addSelf({ kind: 'table', acts: [b.nreg], tableLines: [b.line], title: 'Порівняльна таблиця', after: ` (${actIn(b.nreg)})`, text: `не звірено: ${human(v.error || 'текст акта не отримано')}` });
        return;
      }
      tableOk.checked += v.checked;
      tableOk.matched += v.matched;
      tableOk.noColumns ||= v.noColumns;
      if (v.implicit) addSelf({ kind: 'table', acts: [b.nreg], title: 'Порівняльна таблиця', text: `назви акта в ній немає — сервер звірив її з єдиним актом, який змінює проєкт (${actIn(b.nreg)}). Перевірте, чи це той акт` });
      // Та сама помилка, що в словах зміни: рядок таблиці дописуємо до неї — лише коли іншої розбіжності в абзаці немає.
      const rest = b.result.items.filter((x) => {
        if (!x.official || v.noColumns) return true;
        const c = changes.find((y) => y.nreg === b.nreg && phrases.has(y.n) && [y.ins.words?.old, y.ins.words?.after, y.ins.words?.new].some((w) => w && onlyTheseWords(x.text, w, phrases.get(y.n), x.official)));
        if (!c) return true;
        const row = fix.find((f) => f.group === GROUP.words && f.changes.includes(c.n));
        row.tableLines = uniq([...row.tableLines, x.line]);
        return false;
      });
      const unapplied = a.list.some((ins, i) => a.results[i]?.status !== 'ok');
      const differs = rest.filter((x) => x.status === 'differs');
      if (!v.checked) addSelf({ kind: 'table', acts: [b.nreg], tableLines: [b.line], title: 'Порівняльна таблиця', after: ` (${actIn(b.nreg)})`, text: 'під назвою акта сервер не знайшов жодного положення, тож звіряти не було чого. Вставте таблицю з Word разом із положеннями' });
      else if (v.noColumns && !differs.length) addSelf({ kind: 'table', acts: [b.nreg], title: 'Порівняльна таблиця', after: ` (${actIn(b.nreg)})`, text: `колонок сервер не розпізнав (схоже, текст скопійовано з PDF), тож звірка приблизна: збігаються ${v.matched} з ${v.checked} абзаців. Для точної звірки вставте таблицю з Word` });
      const sure = v.noColumns ? [] : differs.filter((x) => x.side !== 'unknown' || !unapplied);
      const pair = (x) => `У таблиці: «${inner(boldMark(x.fragment.new))}». ${x.against === 'after' ? 'Після змін проєкту' : 'Офіційно'}: «${inner(boldMark(x.fragment.old))}»`;
      const column = (x) => ({ left: ' (ліва колонка)', right: ' (права колонка)' }[x.side] || '');
      for (const x of sure.slice(0, SHOW_TABLE)) {
        addFix({ group: GROUP.table, tableLines: [x.line], acts: [b.nreg], where: `рядок ${x.line} таблиці${column(x)}`, wrong: pair(x), todo: x.against === 'after' ? 'Узгодити таблицю з текстом змін' : 'Виправити таблицю за офіційним текстом' });
      }
      if (sure.length > SHOW_TABLE) {
        const more = sure.slice(SHOW_TABLE);
        addFix({ group: GROUP.table, tableLines: more.map((x) => x.line), acts: [b.nreg], where: `${atLines(more.map((x) => x.line))} таблиці`, wrong: `Ще ${more.length} ${plural(more.length, 'розбіжність', 'розбіжності', 'розбіжностей')} (${actIn(b.nreg)})`, todo: 'Звірити ці рядки', items: more });
      }
      const approx = differs.filter((x) => !sure.includes(x));
      if (approx.length) {
        addSelf({
          kind: 'table', acts: [b.nreg], tableLines: approx.map((x) => x.line), title: 'Розбіжності в порівняльній таблиці', after: ` (${actIn(b.nreg)})`, all: approx,
          text: `${v.noColumns ? 'колонок сервер не розпізнав (схоже, текст скопійовано з PDF), тож звірка приблизна' : 'колонку цих абзаців не визначено, а частину змін сервер не вніс, тож звірка приблизна'}: ${listed(approx, (x) => `рядок ${x.line}${column(x)} — ${low(pair(x))}`)}`,
        });
      }
      const absent = rest.filter((x) => x.status === 'not_found');
      if (absent.length) {
        addSelf({
          kind: 'table', acts: [b.nreg], tableLines: absent.map((x) => x.line), title: 'Абзаци таблиці, яких сервер не зіставив', after: ` (${actIn(b.nreg)})`, all: absent,
          text: `подібних немає ні в офіційному тексті, ні після змін: ${listed(absent, (x) => `рядок ${x.line}${column(x)} — ${inQuotes(x.text, 70)}`)}`,
        });
      }
      const waiting = rest.filter((x) => x.status === 'not_applied');
      if (waiting.length) {
        addSelf({
          kind: 'table', acts: [b.nreg], tableLines: waiting.map((x) => x.line), title: 'Нова редакція в таблиці', after: ` (${actIn(b.nreg)}; ${atLines(waiting.map((x) => x.line))} таблиці)`,
          text: 'стосується змін, яких сервер не зміг внести, тож її не звірено. Звірте разом із цими змінами',
        });
      }
    });
    if (t.unresolved.length) {
      addSelf({ kind: 'table', tableLines: t.unresolved.map((u) => u.line), title: 'Частини таблиці без визначеного акта', text: `${listed(t.unresolved, (u) => `рядок ${u.line} — ${inQuotes(u.heading, 90)}: ${human(u.reason)}`)}. Їх не звірено` });
    }
    if (t.wide) addSelf({ kind: 'table', title: 'Рядки таблиці з кількома колонками', text: `${t.wide} — сервер таких не звіряє (зазвичай це таблиці з додатків)` });
    if (t.orphans) addSelf({ kind: 'table', tableLines: rep.table.orphanParas.map((p) => p.line), title: 'Початок таблиці', text: `абзаців до першої назви акта — ${t.orphans}; незрозуміло, якого акта вони стосуються, тож їх не звірено` });
  }
  for (const f of fix.filter((x) => x.group === GROUP.words && x.tableLines.length)) {
    f.where += ` і ${atLines(f.tableLines)} таблиці`;
    f.wrong += '. У таблиці та сама помилка';
    f.todo += ' й таблиці';
  }

  // ── Чого сервер не отримав ──
  for (const u of unavailable.values()) {
    const ls = uniq(u.changes.map((n) => byN.get(n).line));
    const rl = uniq(u.refLines);
    const deps = [
      ls.length ? `зміни (${atLines(ls)})` : '', rl.length ? `посилання (${atLines(rl)})` : '',
      u.quoteLines.length ? `цитати (${atLines(u.quoteLines)})` : '', u.tableLines.length ? 'порівняльна таблиця' : '',
    ].filter(Boolean);
    addSelf({
      kind: u.key === 'time' ? 'time' : u.key.split(':')[0], changes: u.changes, lines: uniq([...ls, ...rl, ...u.quoteLines]), tableLines: u.tableLines, acts: [...u.acts], title: 'Не перевірено',
      after: deps.length ? `: ${deps.join(', ')}` : '', text: `${firstOf([...u.acts].map((n) => actIn(n)), SHOW_LIST, ', ')} — ${u.reason}`,
    });
  }

  // ── Без зауважень ──
  const isClean = (c) => c.r.status === 'ok' && !c.r.problems?.length && !c.it.future.length && !futureOpen.has(c.n) && ['none', 'clear'].includes(effectState(c)) && !touched.has(c.n);
  // Запобіжник: зміна, яка не «без зауважень» і нікуди не потрапила, — до людини.
  const stray = changes.filter((c) => !touched.has(c.n) && !isClean(c));
  if (stray.length) {
    addSelf({ kind: 'other', changes: stray.map((c) => c.n), lines: stray.map((c) => c.line), acts: uniq(stray.map((c) => c.nreg).filter(Boolean)), title: 'Зміни, у яких сервер не певен', text: `${stray.map((c) => c.where).join('; ')} — перевірте їх самостійно` });
  }
  const checkedWhat = (c) => {
    const { ins, r } = c;
    const inText = date ? `тексті редакції на ${fmtDate(date)}` : 'чинному тексті';
    const reviewed = effActs.find((e) => e.nreg === c.nreg)?.linked?.reviewed.length ?? 0;
    const seen = effectState(c) === 'clear' ? `; посилань на нього не знайдено ні в самому акті, ні в ${reviewed} ${plural(reviewed, 'переглянутому акті', 'переглянутих актах', 'переглянутих актах')}` : '';
    if (ins.op === 'replace_words' || ins.op === 'delete_words' || ins.op === 'insert_after_words') {
      const words = ins.op === 'insert_after_words' ? ins.words.after : ins.words.old;
      const loc = locate(c.a.structure, r.eId);
      const once = !loc.found || findWords(loc.text, words).length === 1;
      if (ins.target.at(-1).type === 'sentence') return 'слова є в цьому реченні рівно один раз';
      return once ? `слова є в ${loc.found ? inText : 'цьому місці'} рівно один раз` : 'слова є рівно один раз, якщо врахувати попередні зміни проєкту';
    }
    if (ins.op === 'insert_element') return ins.insert.nums.length ? 'такого номера ще немає, нумерація узгоджена' : 'елемент, який доповнюють, є; місце для нового визначено';
    if (ins.op === 'renumber') return `нові номери узгоджено з попередньою зміною${seen}`;
    if (ins.op === 'restate') return `такий елемент у ${inText} є, номер у новій редакції не суперечить${seen}`;
    return `такий елемент у ${inText} є${seen}`;
  };
  const clean = changes.filter(isClean);
  const cleanLines = clean.length > SHOW_CLEAN
    ? [`${cap(changesWord(clean.length))} (${atLines(clean.map((c) => c.line))}): потрібні елементи й слова в тексті акта є, номери узгоджено.`]
    : clean.map((c) => `${cap(c.where)}: ${checkedWhat(c)}.`);
  // Згадані акти.
  const mentioned = [...refs.acts.keys()];
  const cleanActs = mentioned.filter((n) => refs.acts.get(n).summary && !refs.acts.get(n).error && !refs.acts.get(n).noEditionAtDate && IN_FORCE.has(statusOf(n).code) && !badActs.has(n) && !regMissing.some((x) => x.nreg === n));
  if (cleanActs.length) {
    // З датою: назву, реквізити й стан база дає на сьогодні, а не на цю дату.
    const one = `чинний${date ? ' сьогодні' : ''}, назва й реквізити правильні`;
    const many = `чинні${date ? ' сьогодні' : ''}, назви й реквізити правильні`;
    const others = cleanActs.length < mentioned.length || refs.rows.some((row) => row.r.state !== 'found') || references.euActs.length;
    if (others) cleanLines.push(`${firstOf(cleanActs.map((n) => cap(actIn(n, 0, 70))))} — ${cleanActs.length === 1 ? one.replace('чинний', { m: 'чинний', f: 'чинна', n: 'чинне', p: 'чинні' }[kindForms(cleanActs[0])[4]]) : many}.`);
    else if (cleanActs.length === 1) cleanLines.push(`Згаданий акт ${one}.`);
    else cleanLines.push(`${cleanActs.length === 2 ? 'Обидва згадані акти' : `Усі згадані акти (${cleanActs.length})`} ${many}.`);
  }
  if (newOk.length) cleanLines.push(`Посилання на нові елементи, які додає сам проєкт: ${firstOf(newOk.map((x) => `${x.element} (рядок ${x.line})`))}.`);
  const otherElements = elementRows.size || doubtful.length || suspended.length;
  const plainOk = elementsOk - suspended.length;
  if (plainOk) cleanLines.push(`${otherElements ? 'Інші згадані' : 'Згадані'} статті й пункти в текстах актів є (${plainOk}).`);
  if (quotesOk) cleanLines.push(`${quotesOk < refs.quotes.length ? 'Інші цитати' : 'Цитати'} збігаються з офіційним текстом (${quotesOk}).`);
  if (tableOk.matched && !tableOk.noColumns) cleanLines.push(`Порівняльна таблиця: ${tableOk.matched < tableOk.checked ? `інші абзаци (${tableOk.matched})` : `усі абзаци (${tableOk.matched})`} збігаються з текстом акта до і після змін.`);

  // ── За якими текстами перевірено ──
  const textRead = (nreg) => Boolean(rep.acts.get(nreg)?.results || refs.acts.get(nreg)?.rows.some((row) => row.elements) || refs.quotes.some((q) => q.act?.nreg === nreg && q.result.status !== 'not_checked'));
  const editionOf = (nreg) => rep.acts.get(nreg)?.edition || refs.acts.get(nreg)?.edition || effects.acts.flatMap((e) => e.linked?.reviewed || []).find((x) => x.nreg === nreg)?.edition || null;
  const inLinked = new Set(effects.acts.flatMap((e) => (e.linked?.reviewed || []).map((x) => x.nreg)));
  for (const a of rep.acts.values()) if (a.list.length) named.add(a.nreg);
  const all = uniq([...[...rep.acts.keys()].filter((n) => named.has(n)), ...[...refs.acts.keys()].filter((n) => named.has(n)), ...named, ...mentioned]).filter((n) => editionOf(n));
  const sources = all.map((n) => ({ nreg: n, title: titleOf(n), name: sourceName(n), edition: editionOf(n), link: siteLink(n, editionOf(n)), cardOnly: !textRead(n) && !inLinked.has(n), named: named.has(n) }));

  // ── Чи завершено перевірку ──
  const linked = effActs.filter((e) => e.targets.length && e.linked).map((e) => e.linked);
  const linkedErrors = linked.flatMap((l) => l.errors);
  const timeLeft = [...rep.acts.values(), ...refs.acts.values()].some((a) => a.skipped === 'time') || linked.some((l) => l.notReviewedTime)
    || [...rep.acts.values()].some((a) => (a.future || []).some((f) => /\(час\)/u.test(f.error || ''))) || (!res.stop && refs.quotes.some((q) => q.result.oldSkipped));
  const wanted = new Map();
  const want = (nreg, ok) => wanted.set(nreg, (wanted.get(nreg) ?? true) && ok);
  for (const a of rep.acts.values()) want(a.nreg, Boolean(a.results || a.noEdition));
  for (const a of refs.acts.values()) want(a.nreg, !a.skipped && !a.error);
  const inner2 = linked.reduce((s, l) => ({ done: s.done + l.reviewed.length, all: s.all + l.reviewed.length + l.notReviewedTime + l.notReviewedStopped + l.errors.length }), { done: 0, all: 0 });
  const progress = { done: [...wanted.values()].filter(Boolean).length + inner2.done, all: wanted.size + inner2.all };
  const incomplete = [];
  const count = progress.done < progress.all ? `перевірено ${progress.done} з ${ofActs(progress.all)}` : 'не всі редакції переглянуто';
  const failed = uniq([...rep.acts.values(), ...refs.acts.values()].filter((a) => a.error && !(res.stop && a.error === res.stop.message)).map((a) => a.nreg).concat(linkedErrors.filter((x) => !(res.stop && x.message === res.stop.message)).map((x) => x.nreg)));
  if (res.stop) incomplete.push(`${count}; ${portalReason(res.stop.message)}`);
  else if (timeLeft) incomplete.push(`${count}. Портал Ради віддає не більше одного документа на кілька секунд — повторіть перевірку з тим самим текстом, і вона продовжиться`);
  if (failed.length) incomplete.push(`не вдалося отримати: ${firstOf(failed.map((n) => actIn(n, 0, 70)), 3, ', ')}`);
  if (effActs.some((e) => e.targets.length && e.linked?.state === 'building')) incomplete.push("перелік зв'язків між актами ще завантажується — повторіть перевірку за хвилину");

  // ── Підсумок ──
  fix.sort((a, b) => a.group - b.group || (a.lines[0] ?? a.tableLines[0] ?? 0) - (b.lines[0] ?? b.tableLines[0] ?? 0));
  fix.forEach((f, k) => (f.n = k + 1));
  self.sort((a, b) => SELF_ORDER.indexOf(a.kind) - SELF_ORDER.indexOf(b.kind));
  const total = changes.length;
  const unparsed = changes.filter((c) => ['unrecognized', 'unsupported'].includes(c.r.status) && !(c.a && !c.a.results)).length;
  const lineOfMissing = new Set([...elementRows.values()].flatMap((x) => x.lines));
  const quoted = new Set(refs.quotes.map((q) => q.mention).filter(Boolean));
  const paraphrase = uniq(found.filter(({ m }) => m.elements.length && !quoted.has(m) && !lineOfMissing.has(m.line) && !(total && /:\s*$/u.test(srcLines[m.line - 1] ?? '')) && !changes.some((c) => c.line === m.line)).map(({ m }) => m.line));
  return {
    date,
    incomplete,
    counts: { fix: fix.length, self: self.length, clean: clean.length, total, unparsed, mentions: references.mentions, acts: mentioned.length },
    fix,
    self,
    clean: { changes: clean.map((c) => c.n), lines: clean.map((c) => c.line), acts: cleanActs, text: cleanLines },
    sources,
    coverage: coverageOf(res.text),
    tableGiven: Boolean(res.table),
    notCompared: { paraphrase, selfRefs: references.selfRefs, drafts: references.drafts },
    limits: { linkedPerAct: PER_ACT_LIMIT, linkedTotal: TOTAL_LIMIT },
    amendments,
    references,
    effects,
  };
}

// ─── Текст відповіді (форму погоджено) ─────────────────────────────────────

const cell = (s) => flat(s).replace(/\|/g, '/');

export function projectText(v) {
  const c = v.counts;
  const out = [];
  if (v.incomplete.length) out.push(`Перевірку не завершено: ${v.incomplete.join('; ')}.`, '');
  const nothing = !c.total && !c.mentions && !c.fix && !c.self;
  if (nothing) {
    out.push('**Перевірка проєкту: сервер не знайшов у тексті ні змін до актів, ні посилань на акти — перевіряти не було чого**');
  } else {
    const third = c.total ? `без зауважень — ${changesWord(c.clean)} з ${c.total}` : 'змін до інших актів у тексті не знайдено';
    out.push(!c.fix && !c.self && !v.incomplete.length ? `**Перевірка проєкту: зауважень у сервера немає; ${third}**` : `**Перевірка проєкту: виправити — ${c.fix}, перевірити самостійно — ${c.self}, ${third}**`);
  }
  if (c.unparsed > 1) out.push('', `Сервер не розібрав ${changesWord(c.unparsed).replace(/ зміна$/u, ' зміну')} із ${c.total} — їх перевіряє людина.`);
  if (v.fix.length) {
    out.push('', '### Виправити', '', '| | Де в проєкті | Що не так | Що зробити |', '|---|---|---|---|');
    for (const f of v.fix) out.push(`| ${f.n} | ${cell(f.where)} | ${cell(noDot(f.wrong))} | ${cell(f.todo)} |`);
  }
  if (v.self.length) {
    out.push('', '### Перевірити самостійно — сервер цього не зміг', '');
    for (const s of v.self) out.push(`- **${flat(s.title)}**${s.after || ''}: ${noDot(s.text).replace(/(?<!…)$/u, '.')}`);
  }
  if (v.clean.text.length) out.push('', '### Без зауважень', '', ...v.clean.text.map((x) => `- ${x}`));
  if (v.sources.length) {
    out.push('', '### За якими текстами перевірено', '');
    if (v.date) out.push(`Редакції, чинні на ${fmtDate(v.date)}.`, '');
    const must = v.sources.filter((s) => s.named);
    const rest = v.sources.filter((s) => !s.named);
    const shown = rest.slice(0, SHOW_ACTS);
    for (const s of [...must, ...shown]) out.push(`- ${s.name} — редакція від ${fmtDate(s.edition)}${s.cardOnly ? ' (звірено лише назву, реквізити й чинність)' : ''}: ${s.link}`);
    if (rest.length > shown.length) out.push(`- ще ${rest.length - shown.length} — без зауважень`);
  }
  const cov = v.coverage;
  out.push('', `Отримано текст: ${cov.lines} ${plural(cov.lines, 'рядок', 'рядки', 'рядків')}, від «${inner(cov.first)}» до «${inner(cov.last)}». Якщо це не весь проєкт, решту не перевірено.${c.total && !v.tableGiven ? ' Порівняльної таблиці не передано.' : ''}`);
  const n = v.notCompared;
  const not = [
    n.paraphrase.length ? `чи правильно переказано норми без лапок (${atLines(n.paraphrase)})` : '',
    n.selfRefs ? `посилання на сам проєкт («цього Закону» тощо) — ${n.selfRefs}` : '', n.drafts ? `згадки інших проєктів актів — ${n.drafts}` : '',
  ].filter(Boolean);
  if (not.length) out.push('', `Сервер також не звіряв: ${not.join('; ')}.`);
  out.push('', 'Зміст змін і правильність формулювань сервер не оцінює: це рішення людини.');
  const ask = [v.fix.length ? `«покажи докладно пункт ${Math.min(3, v.fix.length)}»` : '', c.total ? '«склади порівняльну таблицю»' : '', nothing ? '' : '«підготуй зауваження для висновку»'].filter(Boolean);
  if (ask.length) out.push('', `*Можна попросити: ${ask.join(', ')}.*`);
  return out.join('\n');
}
