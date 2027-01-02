// Текст змін з нової редакції елемента (нормопроєктувальник, рішення власника 11.12.2026): людина дає акт, елемент і те,
// як він має звучати, — сервер складає інструкції змін («слова … замінити словами …», «викласти в такій редакції», «виключити»)
// і сам їх перевіряє: розбирає складений текст тим самим розбором, що check_amendments, застосовує до офіційного тексту
// і порівнює результат з наданою редакцією. Що не збіглося чи не вдалося скласти однозначно — так і кажемо (правило 8).

import { applyAll, findAttachment, findWords, normalizeForMatch, parseInstructions } from './amendments.js';
import { futureCheck } from './check-amendments.js';
import { KIND_TYPES, editionAt, resolveMention } from './check-references.js';
import { fmtDate, siteLink, summarizeCard } from './format.js';
import { titleKey } from './index-store.js';
import { buildRows } from './make-table.js';
import { retryInBudget } from './rada-client.js';
import { Copies, copyHead, copyMark, copyView, takeText } from './saved-copy.js';
import { comparableText, displayNum, lawType, locate, locateScoped, nodeLabel, nodePath, parseStructure } from './structure.js';
import { cyrillicLook, cyrillicNum } from './text.js';

export const MAX_CHANGES = 20;
// Більше окремих змін в одному елементі — «викласти в такій редакції».
const MAX_EDITS = 3;
// Змінено більше цієї частки слів елемента — теж «викласти в такій редакції».
const MAX_SHARE = 1 / 3;
// Найбільше слів в уривку, який розширюємо до однозначного.
const MAX_CONTEXT = 12;
const LCS_MAX = 4e6;

// ─── Порівняння за словами ─────────────────────────────────────────────────

const TOKEN = /(\s*)([\p{L}\p{N}'’ʼ`¹²³⁴⁵⁶⁷⁸⁹⁰-]+|[^\s\p{L}\p{N}])/gu;
const isWordTok = (t) => /[\p{L}\p{N}]/u.test(t.t);

function tokenize(line) {
  const out = [];
  let m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(line))) out.push({ s: m[1] ? ' ' : '', t: m[2], k: normalizeForMatch(m[2]).t });
  return out;
}

const joinToks = (toks) => toks.map((x, i) => (i ? x.s : '') + x.t).join('');

/** Пари однакових слів (LCS) → фрагменти змін {a0, a1, b0, b1}. */
function hunks(A, B) {
  const n = A.length;
  const m = B.length;
  if (n * m > LCS_MAX) return null;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i].k === B[j].k ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  let cur = null;
  const flush = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && A[i].k === B[j].k) {
      flush();
      i++;
      j++;
      continue;
    }
    if (!cur) cur = { a0: i, a1: i, b0: j, b1: j };
    if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) cur.a1 = ++i;
    else cur.b1 = ++j;
  }
  flush();
  return out;
}

/** Фрагменти, між якими лише розділові знаки чи пробіл, — одна зміна. */
function mergeClose(hs, A) {
  const out = [];
  for (const h of hs) {
    const prev = out[out.length - 1];
    if (prev && !A.slice(prev.a1, h.a0).some(isWordTok)) {
      prev.a1 = h.a1;
      prev.b1 = h.b1;
    } else out.push({ ...h });
  }
  return out;
}

/** Змінено лише розділові знаки (або вставлено щось без слів) — разом зі словом перед ними. */
function toWords(h, A, B) {
  const hasWord = A.slice(h.a0, h.a1).some(isWordTok) || B.slice(h.b0, h.b1).some(isWordTok);
  if (!hasWord && h.a0 > 0 && isWordTok(A[h.a0 - 1])) {
    h.a0--;
    h.b0--;
  }
  return h;
}

const DIGITS = /^[\d\s.,-]+$/u;

/** «слово» / «слова» / «цифру» / «цифри» (знахідний) і «словом» / «словами» / «цифрою» / «цифрами» (орудний). */
function wordsLabel(text, acc) {
  const words = tokenize(text).filter(isWordTok);
  if (words.length && DIGITS.test(text.trim()) && /\d/.test(text)) {
    const one = words.length === 1 && /^\d$/.test(text.trim());
    return acc ? (one ? 'цифру' : 'цифри') : one ? 'цифрою' : 'цифрами';
  }
  const one = words.length === 1 && !/[^\p{L}\p{N}'’ʼ-]/u.test(text.trim());
  return acc ? (one ? 'слово' : 'слова') : one ? 'словом' : 'словами';
}

// «після слова «X»» / «після слів «X»»
const afterLabel = (text) => (wordsLabel(text, true) === 'слово' ? 'слова' : wordsLabel(text, true) === 'цифру' ? 'цифри' : 'слів');

/**
 * Зміни в межах елемента за абзацами (кількість абзаців та сама) → правки [{op, x, y, p}] або null (лише «викласти»).
 * op: replace (x → y), after (після p доповнити y), append (в кінці доповнити y), delete (x виключити).
 */
function wordEdits(oldText, newText) {
  const ol = oldText.split('\n');
  const nl = newText.split('\n');
  if (ol.length !== nl.length) return { restate: 'змінено кількість абзаців' };
  const edits = [];
  let changedWords = 0;
  let totalWords = 0;
  for (let p = 0; p < ol.length; p++) {
    const A = tokenize(ol[p]);
    const B = tokenize(nl[p]);
    totalWords += A.filter(isWordTok).length;
    const hs0 = hunks(A, B);
    if (!hs0) return { restate: 'текст задовгий для пословного порівняння' };
    const hs = mergeClose(hs0, A).map((h) => toWords(h, A, B));
    for (const h of hs) {
      changedWords += A.slice(h.a0, h.a1).filter(isWordTok).length;
      edits.push({ p, A, B, ...h, last: p === ol.length - 1 });
    }
  }
  if (!edits.length) return { same: true };
  if (edits.length > MAX_EDITS) return { restate: `окремих змін ${edits.length} (більше ${MAX_EDITS})` };
  if (changedWords > Math.max(1, totalWords * MAX_SHARE)) return { restate: 'змінено більше третини тексту' };
  return { edits };
}

/** Слова трапляються рівно раз і не край проміжку номерів: «5 - 10 днів» пишемо цілим («10» саме́ може бути й частиною номера 5¹⁰, #282). */
const single = (cur, s) => {
  const h = findWords(cur, s);
  return h.length === 1 && !h[0].edge;
};

/** Однозначний уривок: розширюємо однаковими сусідніми словами, доки уривок не трапиться в тексті рівно раз. */
function makeUnique(e, cur) {
  const { A, B } = e;
  for (let step = 0; step < MAX_CONTEXT * 2; step++) {
    const x = joinToks(A.slice(e.a0, e.a1));
    if (A.slice(e.a0, e.a1).some(isWordTok) && single(cur, x)) return true;
    // Розширюємо почергово ліворуч і праворуч; спершу ліворуч.
    const canL = e.a0 > 0;
    const canR = e.a1 < A.length;
    if (!canL && !canR) return false;
    if (canL && (step % 2 === 0 || !canR)) {
      e.a0--;
      e.b0--;
    } else {
      e.a1++;
      e.b1++;
    }
  }
  return false;
}

/** Правки одного абзацу → інструкції (порядок — від початку тексту). Повертає null, якщо однозначно скласти не вдалося. */
function instructionsFor(edits, oldText) {
  let cur = oldText;
  const out = [];
  for (const e of edits) {
    const { A, B } = e;
    const del = e.a1 === e.a0 ? '' : joinToks(A.slice(e.a0, e.a1));
    const add = e.b1 === e.b0 ? '' : joinToks(B.slice(e.b0, e.b1));
    let ins = null;
    // Вставка в кінці останнього абзацу (перед кінцевим розділовим знаком) — «доповнити словами».
    const tailPunct = A.slice(e.a0).every((x) => !isWordTok(x));
    if (!del && e.last && tailPunct && e.a0 > 0) {
      ins = { op: 'append', y: add.trim() };
    } else if (!del && e.a0 > 0 && isWordTok(A[e.a0 - 1]) && /^[\p{L}\p{N}]/u.test(add.trim())) {
      // «після слів «P» доповнити словами «Y»»: P — щонайменше одне слово перед вставкою, однозначне.
      let p0 = e.a0 - 1;
      while (p0 > 0 && !single(cur, joinToks(A.slice(p0, e.a0))) && e.a0 - p0 < MAX_CONTEXT) p0--;
      const p = joinToks(A.slice(p0, e.a0));
      if (!single(cur, p)) return null;
      ins = { op: 'after', p, y: add.trim() };
    } else {
      // Заміна чи виключення; вставка, яку не прив'язати до слова перед нею, — заміна з сусіднім словом.
      if (!del) {
        if (e.a1 < A.length && isWordTok(A[e.a1])) {
          e.a1++;
          e.b1++;
        } else if (e.a0 > 0) {
          e.a0--;
          e.b0--;
        } else return null;
      }
      if (!makeUnique(e, cur)) return null;
      const x = joinToks(A.slice(e.a0, e.a1));
      const y = e.b1 === e.b0 ? '' : joinToks(B.slice(e.b0, e.b1));
      ins = y ? { op: 'replace', x, y } : { op: 'delete', x };
    }
    out.push(ins);
    cur = simulate(cur, ins);
    if (cur == null) return null;
  }
  return out;
}

/** Застосування правки до рядка (лише для перевірки однозначності наступних правок; остаточна перевірка — розбором сервера). */
function simulate(text, ins) {
  if (ins.op === 'append') return text.replace(/([\s.;:,]*)$/u, (m) => ` ${ins.y}${m.trim()}`);
  const words = ins.op === 'after' ? ins.p : ins.x;
  const h = findWords(text, words);
  if (h.length !== 1) return null;
  const { start, end } = h[0];
  if (ins.op === 'after') return `${text.slice(0, end)} ${ins.y}${text.slice(end)}`;
  if (ins.op === 'replace') return `${text.slice(0, start)}${ins.y}${text.slice(end)}`;
  return `${text.slice(0, start)}${text.slice(end)}`.replace(/ {2,}/g, ' ');
}

function instructionText(ins) {
  if (ins.op === 'append') return `доповнити ${wordsLabel(ins.y, false)} «${ins.y}»`;
  if (ins.op === 'after') return `після ${afterLabel(ins.p)} «${ins.p}» доповнити ${wordsLabel(ins.y, false)} «${ins.y}»`;
  if (ins.op === 'delete') return `${wordsLabel(ins.x, true)} «${ins.x}» виключити`;
  return `${wordsLabel(ins.x, true)} «${ins.x}» замінити ${wordsLabel(ins.y, false)} «${ins.y}»`;
}

// ─── Посилання на елемент у потрібному відмінку ────────────────────────────

const NOUN = {
  article: ['стаття', 'статті', 'статті', 'статтю'],
  para: ['частина', 'частини', 'частині', 'частину'],
  point: ['пункт', 'пункту', 'пункті', 'пункт'],
  subpoint: ['підпункт', 'підпункту', 'підпункті', 'підпункт'],
  item: ['підпункт', 'підпункту', 'підпункті', 'підпункт'],
  subpara: ['абзац', 'абзацу', 'абзаці', 'абзац'],
  book: ['книга', 'книги', 'книзі', 'книгу'],
  section: ['розділ', 'розділу', 'розділі', 'розділ'],
  subsection: ['підрозділ', 'підрозділу', 'підрозділі', 'підрозділ'],
  chapter: ['глава', 'глави', 'главі', 'главу'],
  paragraph: ['параграф', 'параграфа', 'параграфі', 'параграф'],
};
const CASE = { nom: 0, gen: 1, loc: 2, acc: 3 };

/** Порядковий числівник («перша», «другий», «двадцять третя») у відмінку; змінюється останнє слово. */
function ordinal(word, fem, c) {
  const ws = word.split(' ');
  const w = ws.pop();
  let r = w;
  if (fem) {
    const soft = /я$/u.test(w);
    const stem = w.slice(0, -1);
    r = c === 'gen' ? `${stem}${soft ? 'ьої' : 'ої'}` : c === 'loc' ? `${stem}${soft ? 'ій' : 'ій'}` : c === 'acc' ? `${stem}${soft ? 'ю' : 'у'}` : w;
  } else {
    const soft = /ій$/u.test(w);
    const stem = w.slice(0, -2);
    r = c === 'gen' ? `${stem}${soft ? 'ього' : 'ого'}` : c === 'loc' ? `${stem}${soft ? 'ьому' : 'ому'}` : w;
  }
  return [...ws, r].join(' ');
}

/** Одна ланка посилання: «частині першій», «пункту 3», «статтю 5¹». */
function linkWord(node, c) {
  const type = lawType(node); // «8.» прикінцевих положень статтею — «пункт 8», а не «частина восьма»
  const forms = NOUN[type];
  if (!forms) return null;
  const label = nodeLabel({ ...node, type, bare: false }); // «частина перша», «абзац другий», «пункт «а»», «Стаття 23»
  const rest = label.replace(/^\S+\s*/u, '');
  const noun = forms[CASE[c]];
  if ((type === 'para' || type === 'subpara') && /^\p{L}/u.test(rest)) return `${noun} ${ordinal(rest, type === 'para', c)}`;
  return `${noun} ${rest || displayNum(node.num)}`;
}

/** Ланцюг вузлів від елемента вгору до документа; книги, розділи й глави — лише якщо без них посилання неоднозначне. */
function refChain(doc, node) {
  const all = [];
  for (let x = node; x && x.type !== 'body' && x.type !== 'attachment'; x = x.parent) all.push(x);
  const scope = scopeOf(node);
  const containers = new Set(['book', 'section', 'subsection', 'chapter', 'paragraph']);
  const short = all.filter((x, k) => k === 0 || !containers.has(x.type));
  const nom = (chain) => chain.map((x, k) => linkWord(x, k ? 'gen' : 'nom')).join(' ');
  const finds = (chain) => {
    if (chain.some((x) => !NOUN[x.type])) return false;
    const r = scope.type === 'attachment' ? locateScoped(doc, scope, nom(chain)) : locateScoped(doc, doc.root, nom(chain));
    return r.found && (r.node === node || (node.eId && r.node.eId === node.eId));
  };
  if (finds(short)) return short;
  const noBook = all.filter((x) => x.type !== 'book'); // «… книги третьої» розбір змін не читає — книгу лише тоді, коли без неї ніяк
  if (finds(noBook)) return noBook;
  if (finds(all)) return all;
  return null;
}

const refIn = (chain, c) => chain.map((x, k) => linkWord(x, k ? 'gen' : c)).join(' ');
/** «у пункті 5», «в абзаці другому». */
const inRef = (chain) => {
  const r = refIn(chain, 'loc');
  return `${/^[аеєиіїоуюя]/iu.test(r) ? 'в' : 'у'} ${r}`;
};

function scopeOf(node) {
  let x = node;
  while (x.parent && x.type !== 'attachment') x = x.parent;
  return x;
}

// ─── Назва акта в родовому відмінку ────────────────────────────────────────

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const dateWords = (ymd) => (/^\d{8}$/.test(ymd || '') ? `${Number(ymd.slice(6, 8))} ${MONTHS[Number(ymd.slice(4, 6)) - 1]} ${ymd.slice(0, 4)} р.` : null);

const KIND_GEN = { resolution: 'постанови', kmu_order: 'розпорядження', order: 'наказу', decree: 'указу', decision: 'рішення' };
const KIND_INS = { resolution: 'постановою', kmu_order: 'розпорядженням', order: 'наказом', decree: 'указом', decision: 'рішенням', law: 'Законом України' };

/** Перше слово назви затвердженого документа: родовий відмінок. */
const NAME_GEN = {
  порядок: 'Порядку', положення: 'Положення', методика: 'Методики', правила: 'Правил', інструкція: 'Інструкції', статут: 'Статуту',
  перелік: 'Переліку', регламент: 'Регламенту', вимоги: 'Вимог', програма: 'Програми', стратегія: 'Стратегії', концепція: 'Концепції',
  план: 'Плану', умови: 'Умов', процедура: 'Процедури', склад: 'складу', критерії: 'Критеріїв', форма: 'форми', класифікатор: 'Класифікатора',
  типовий: 'Типового', типове: 'Типового', типова: 'Типової', типові: 'Типових', тимчасовий: 'Тимчасового', тимчасове: 'Тимчасового',
  тимчасова: 'Тимчасової', тимчасові: 'Тимчасових', державна: 'Державної', державний: 'Державного',
};

function adjGen(w) {
  if (/ий$/u.test(w)) return w.replace(/ий$/u, 'ого');
  if (/ій$/u.test(w)) return w.replace(/ій$/u, 'ього');
  return null;
}

/** «Податковий кодекс України» → «Податкового кодексу України». Невідома будова — null. */
export function codeGen(title) {
  const ws = title.split(' ');
  const k = ws.findIndex((w) => /^кодекс$/iu.test(w));
  if (k < 0) return null;
  const head = ws.slice(0, k).map((w) => adjGen(w));
  if (head.some((x) => x == null)) return null;
  return [...head, ws[k].replace(/с$/u, 'су'), ...ws.slice(k + 1)].join(' ');
}

/** Назва затвердженого документа («Порядок обліку …») у родовому відмінку: змінюються слова до першого іменника. */
export function nameGen(name) {
  const ws = String(name || '').trim().split(/\s+/u);
  const out = [];
  for (let k = 0; k < ws.length; k++) {
    const g = NAME_GEN[ws[k].toLowerCase()];
    if (!g) return k ? [...out, ...ws.slice(k)].join(' ') : null;
    out.push(k === 0 ? g.charAt(0).toUpperCase() + g.slice(1) : g.toLowerCase());
    if (!/(?:ий|ій|е|а|і)$/u.test(ws[k]) || ['положення', 'методика', 'інструкція', 'програма', 'стратегія', 'концепція', 'процедура', 'форма', 'правила', 'вимоги', 'умови', 'критерії'].includes(ws[k].toLowerCase())) {
      return [...out, ...ws.slice(k + 1)].join(' ');
    }
  }
  return out.join(' ');
}

/** «затвердженого / затвердженої / затверджених» — за першим словом назви в родовому відмінку. */
function approvedGen(gen) {
  const w = gen.split(/\s+/u)[0].toLowerCase();
  if (/[иії]$/u.test(w) && !/^(?:правил|вимог|умов)$/u.test(w)) return 'затвердженої';
  if (/^(?:правил|вимог|умов|критеріїв)$/u.test(w) || /их$/u.test(w)) return 'затверджених';
  return 'затвердженого';
}

/** Вид акта за кодами виду з картки (довідник typ). */
function actKind(card) {
  const ids = String(card?.types ?? '').split('|').map(Number).filter(Boolean);
  for (const [kind, list] of Object.entries(KIND_TYPES)) if (ids.some((t) => list.includes(t))) return kind;
  return null;
}

/**
 * Назва змінюваного акта (або затвердженого ним документа) для «Внести до … такі зміни»: родовий відмінок.
 * → {gen, sure} — sure=false, якщо відмінок не вдалося скласти (тоді назва як є з позначкою).
 */
function targetName({ s, nreg, card, scope }) {
  const kind = actKind(card) || (/-п$/u.test(nreg) ? 'resolution' : /-р$/u.test(nreg) ? 'kmu_order' : null);
  const kmu = /-[пр]$/u.test(nreg) && (kind === 'resolution' || kind === 'kmu_order');
  const req = [dateWords(s.adopted) ? `від ${dateWords(s.adopted)}` : '', s.number ? `№ ${s.number}` : ''].filter(Boolean).join(' ');
  const title = s.title;
  let actGen = null;
  if (kind === 'law') actGen = `Закону України «${title}»`;
  else if (kind === 'code') actGen = codeGen(title);
  else if (KIND_GEN[kind]) actGen = `${KIND_GEN[kind]}${kmu ? ' Кабінету Міністрів України' : ''} ${req} «${title}»`.replace(/\s+/g, ' ');
  if (scope.type !== 'attachment') return actGen ? { gen: actGen, sure: true } : { gen: title, sure: false };
  const ng = nameGen(scope.heading);
  const by = KIND_INS[kind] ? `${KIND_INS[kind]}${kmu ? ' Кабінету Міністрів України' : ''} ${kind === 'law' ? `«${title}»` : req}` : null;
  if (!ng || !by || scope.annex != null) return { gen: scope.heading || title, sure: false };
  return { gen: `${ng}, ${approvedGen(ng)} ${by.replace(/\s+/g, ' ')},`, sure: true };
}

// ─── Складання й перевірка ─────────────────────────────────────────────────

/** Номер на початку першого рядка («5.», «2)», «Стаття 3.»). */
const NUM_RE = /^(?:Стаття\s+[\d¹²³⁴⁵⁶⁷⁸⁹⁰.-]+\.?|[\d¹²³⁴⁵⁶⁷⁸⁹⁰.-]+[.)]|\p{L}\))\s*/u;

function cleanNew(text) {
  let t = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  // Уся редакція в лапках («6. … .»; — як у тексті змін) — без зовнішніх лапок, якщо внутрішні збалансовані.
  const m = t.match(/^«([\s\S]*)»\s*[.;]?$/u);
  if (m && (m[1].match(/«/gu) || []).length === (m[1].match(/»/gu) || []).length) t = m[1].trim();
  return t;
}

/** Порівняння тексту елемента з очікуваним — як для редакцій (лапки, апострофи, пробіли, надрядкові номери). */
const sameText = (a, b) => comparableText(a).replace(/\s+/g, ' ').trim() === comparableText(b).replace(/\s+/g, ' ').trim();

/**
 * План для одного елемента: {mode: 'words'|'restate'|'delete'|'same', edits?, newText, full, reason?}; full — для «викласти».
 * Номер елемента лишається тим самим: інший номер — перенумерація, яку сервер поки не складає.
 */
function planElement(oldText, rawNew) {
  let newText = cleanNew(rawNew);
  if (!newText || /^(?:виключити|виключено)\.?$/iu.test(newText)) return { mode: 'delete', newText: '' };
  // Номер порівнюємо без різниці між схожими латинськими й українськими літерами: чинний текст людина часто копіює з порталу, а там буває
  // «Cтаття 22.» чи «a)» з латинською літерою. Слова порівнюємо з чинним записом номера, щоб сама літера не стала зміною.
  const wasHead = cyrillicLook(oldText).match(NUM_RE)?.[0] || '';
  const newHead = cyrillicLook(newText).match(NUM_RE)?.[0] || '';
  const oldNum = wasHead.trim();
  const newNum = newHead.trim();
  const full = `${newNum ? '' : `${oldNum} `}${newHead}${newText.slice(newHead.length)}`.trim();
  if (oldNum && !newNum) newText = full;
  else if (oldNum && cyrillicNum(oldNum) === cyrillicNum(newNum)) newText = `${oldText.slice(0, wasHead.length)}${newText.slice(newHead.length)}`;
  else if (oldNum && newNum && comparableText(oldNum).replace(/\s+/g, '') !== comparableText(newNum).replace(/\s+/g, '')) {
    return { error: `номер у новій редакції («${newNum}») інший, ніж у чинній («${oldNum}»): перенумерацію сервер поки не складає — подайте текст з тим самим номером` };
  }
  if (sameText(oldText, newText)) return { mode: 'same', newText };
  const w = wordEdits(oldText, newText);
  if (w.same) return { mode: 'same', newText };
  if (w.restate) return { mode: 'restate', newText: full, reason: w.restate };
  const list = instructionsFor(w.edits, oldText);
  if (!list) return { mode: 'restate', newText: full, reason: 'зміни не вдалося прив\'язати до однозначних слів' };
  return { mode: 'words', newText, full, list };
}

/** Нова редакція в лапках: «…» навколо всього тексту (абзаци — окремими рядками). */
function wrapQuote(text) {
  const ls = text.split('\n');
  ls[0] = `«${ls[0]}`;
  ls[ls.length - 1] = `${ls[ls.length - 1]}»`;
  return ls;
}


/**
 * Інструкції одного елемента: {lead, body: [рядки]}. lead — посилання («у пункті 5» / «пункт 5»), body[0] — продовження
 * першого рядка («слово … замінити …», «викласти в такій редакції:», «виключити», «:» для переліку).
 */
function elementParts(it) {
  if (it.plan.mode === 'delete') return { lead: refIn(it.chain, 'acc'), body: ['виключити'] };
  if (it.plan.mode === 'restate') return { lead: refIn(it.chain, 'acc'), body: ['викласти в такій редакції:', ...wrapQuote(it.plan.newText)] };
  const ls = it.plan.list.map(instructionText);
  // «пункт 2 доповнити словами …»; решта — «у пункті 2 слова … замінити …».
  if (ls.length === 1 && it.plan.list[0].op === 'append') return { lead: refIn(it.chain, 'acc'), body: ls };
  if (ls.length === 1) return { lead: inRef(it.chain), body: ls };
  return { lead: inRef(it.chain), body: [':', ...ls], list: true };
}

/** Рядки елемента: перелік слів — через «;», кінець — end. */
function finish(first, body, list, end) {
  const lines = list ? [`${first}:`, ...body.slice(1)] : [`${first} ${body[0]}`, ...body.slice(1)];
  return lines.map((l, k) => (k === lines.length - 1 ? `${l}${end}` : list && k > 0 ? `${l};` : l));
}

/**
 * Текст змін для групи елементів одного документа (акт чи затверджений ним документ).
 * Одна зміна: «У пункті 5 Порядку …, затвердженого …, слово … замінити ….» / «Пункт 6 … викласти в такій редакції: «…».».
 * Кілька: «Внести до … такі зміни: 1) …; 2) ….».
 */
function groupText(name, items) {
  const head = (one) => `Внести до ${name} ${one ? 'таку зміну' : 'такі зміни'}:`;
  if (items.length === 1) {
    const p = elementParts(items[0]);
    return [head(!p.list), ...finish(p.lead, p.body, p.list, '.')];
  }
  const out = [head(false)];
  items.forEach((it, k) => {
    const { lead, body, list } = elementParts(it);
    out.push(...finish(`${k + 1}) ${lead}`, body, list, k === items.length - 1 ? '.' : ';'));
  });
  return out;
}

/**
 * Складає текст змін і перевіряє його.
 * @param {object} p
 * @param {string} p.nreg
 * @param {Array<{element: string, text: string}>} p.changes
 * @param {string|null} p.date — РРРРММДД: редакція, чинна на дату (типово — поточна)
 */
export async function draftAmendments({ nreg, changes, date = null, client, index = null, dicts = null, budgetMs = 40000, now = () => Date.now() }) {
  const started = now();
  const mayRetry = retryInBudget({ client, started, budgetMs, now }); // повтор після помилки порталу — у межах бюджету
  const copies = new Copies({ listed: !date }); // портал не відповідає чи відмовив — картка й текст зі збереженої копії
  const card = await client.getCard(nreg, { mayRetry: mayRetry(1), copies, edition: (c) => (date ? editionAt(summarizeCard(c).editions, date) : summarizeCard(c).currentEdition) });
  const s = summarizeCard(card, { dicts });
  const edition = date ? editionAt(s.editions, date) : s.currentEdition;
  const rep = { nreg, title: s.title, status: s.status?.label || null, date, edition, link: edition ? siteLink(nreg, edition) : null, items: [], groups: [], text: '', rows: [], future: [], ...(s.copy && { copy: s.copy, currentEdition: s.currentEdition }) };
  if (!edition) {
    rep.error = date ? `на ${fmtDate(date)} акта ще не було` : 'у картці акта немає поточної редакції';
    return rep;
  }
  const doc = parseStructure(takeText(s, await client.getText(nreg, edition, { mayRetry: mayRetry(), copies })));
  if (s.copy) Object.assign(rep, { copy: s.copy, currentEdition: s.currentEdition }); // тепер — і старий текст

  // 1. Елементи і план для кожного.
  for (const ch of changes) {
    const it = { element: ch.element, raw: ch.text };
    rep.items.push(it);
    const loc = locate(doc, ch.element);
    if (!loc.found) {
      it.error = `елемент не знайдено: ${loc.error}`;
      continue;
    }
    // Абзац, який є лише разом із рядками пунктів, або рядок після останнього підпункту (#209) чи примітки (#210): номери для «виключити», «вважати» за
    // такою лічбою сервер не складає.
    if (['whole', 'tail', 'note'].includes(loc.count?.kind)) {
      it.error = loc.count.kind === 'note' ? `не видно, чи це елемент статті: ${loc.countNote}` : `лічба абзаців непевна: ${loc.countNote} Подайте нову редакцію всього елемента, у якому стоїть цей абзац`;
      continue;
    }
    it.node = loc.node;
    it.path = nodePath(loc.node);
    it.eId = loc.eId;
    // Підказки розбору (зокрема: перед абзацом є виключені — лічба в примітках і актах про зміни може бути іншою).
    it.note = loc.scopeNote || null;
    if (!NOUN[loc.node.type]) {
      it.error = `для такого елемента («${it.path}») сервер текст змін поки не складає — укажіть статтю, частину, пункт, підпункт чи абзац`;
      continue;
    }
    if (rep.items.some((x) => x !== it && x.node && (x.eId === loc.eId || isInside(loc.node, x.node) || isInside(x.node, loc.node)))) {
      it.error = 'цей елемент перетинається з іншим елементом із запиту — подайте зміни до нього одним елементом';
      continue;
    }
    it.chain = refChain(doc, loc.node);
    if (!it.chain) {
      it.error = 'не вдалося скласти однозначне посилання на елемент';
      continue;
    }
    // Стаття без слова «Стаття» — вузол другого розбору; документ — той самий, що й для решти елементів.
    const scope = scopeOf(loc.node);
    it.scope = scope.type === 'attachment' ? doc.attachments.find((a) => a.eId === scope.eId) || scope : doc.root;
    it.oldText = loc.text;
    const plan = planElement(it.oldText, ch.text);
    if (plan.error) {
      it.error = plan.error;
      continue;
    }
    it.plan = plan;
  }

  // 2. Складання й перевірка: що не пройшло перевірку пословно — «викласти в такій редакції» і ще раз.
  let res = null;
  for (let round = 0; round < 3; round++) {
    const ready = rep.items.filter((x) => x.plan && x.plan.mode !== 'same');
    if (!ready.length) break;
    build(rep, ready, { s, nreg, card });
    res = verify(rep, doc, ready, index, dicts);
    const retry = ready.filter((x) => !x.verified && x.plan.mode === 'words');
    if (!retry.length) break;
    for (const x of retry) x.plan = { mode: 'restate', newText: x.plan.full, reason: `пословні зміни не дали точно нової редакції (${x.verifyError})` };
  }
  // Неперевірене до тексту змін не входить (правило 8): текст — лише з перевірених елементів, і ще раз перевірений.
  const tried = rep.items.filter((x) => x.plan && x.plan.mode !== 'same');
  const good = tried.filter((x) => x.verified);
  if (good.length < tried.length) {
    const failed = tried.filter((x) => !x.verified).map((x) => [x, x.verifyError]);
    if (good.length) {
      build(rep, good, { s, nreg, card });
      res = verify(rep, doc, good, index, dicts);
    } else {
      rep.text = '';
      rep.groups = [];
      res = null;
    }
    for (const [x, why] of failed) {
      x.verified = false;
      x.verifyError = why;
    }
    // Елемент, що пройшов перевірку разом з іншими, але не сам, — теж не подаємо.
    if (good.some((x) => !x.verified)) {
      for (const x of good) {
        if (!x.verified) continue;
        x.verified = false;
        x.verifyError = 'окремо зміни збігаються, але разом з іншими елементами перевірку не пройшли — подайте цей елемент окремим викликом';
      }
      rep.text = '';
      rep.groups = [];
      res = null;
    }
  }

  // 3. Порівняльна таблиця і майбутні редакції — з того самого застосування.
  if (res) {
    const { rows } = buildRows(doc, res.list, res.results);
    rep.rows = rows.map((r) => ({ element: r.element, left: r.left.map((p) => p.md), right: r.right.map((p) => p.md), notMade: Boolean(r.notMade) || r.ins.length > 0 }));
    const a = { nreg, summary: s, edition, results: res.results };
    let stop = null;
    rep.future = (await futureCheck({ client, a, doc, overBudget: () => stop || Boolean(copies.slow) || now() - started > budgetMs, mayRetry: mayRetry(), copies, onStop: (why) => (stop = why) })).filter((f) => !f.more).map((f) => {
      const ids = new Set(rep.items.filter((x) => x.verified).map((x) => x.eId));
      return { edition: f.label, changed: f.changed.filter((e) => ids.has(e)), missing: f.missing.filter((e) => ids.has(e)), error: f.error };
    });
  }
  return rep;
}

const isInside = (node, anc) => {
  for (let x = node.parent; x; x = x.parent) if (x === anc) return true;
  return false;
};

function build(rep, ready, ctx) {
  const groups = [];
  for (const it of ready) {
    let g = groups.find((x) => x.scope === it.scope);
    if (!g) groups.push((g = { scope: it.scope, items: [], name: targetName({ ...ctx, scope: it.scope }) }));
    g.items.push(it);
  }
  // Елементи — у порядку тексту акта.
  for (const g of groups) g.items.sort((a, b) => (a.node.lineStart ?? 0) - (b.node.lineStart ?? 0));
  rep.groups = groups;
  const parts = groups.map((g) => groupText(g.name.gen, g.items));
  rep.text = groups.length === 1 ? parts[0].join('\n') : parts.map((p, k) => [`${k + 1}. ${p[0]}`, ...p.slice(1)].join('\n')).join('\n\n');
}

/** Розбирає складений текст розбором check_amendments, застосовує до офіційного тексту, порівнює з новою редакцією. */
function verify(rep, doc, ready, index, dicts) {
  const { instructions } = parseInstructions(rep.text, { codes: index?.codes?.() || [] });
  for (const it of ready) {
    it.verified = false;
    it.verifyError = null;
  }
  const results = applyAll(doc, instructions, { edition: rep.edition, excludedCheck: false });
  const draft = results.draft;
  // Інструкції → елемент (за документом і eId результату).
  const byItem = new Map(ready.map((it) => [it, []]));
  instructions.forEach((ins, k) => {
    const r = results[k];
    const scope = ins.attachment ? findAttachment(doc, ins.attachment) : doc.root;
    const it = ready.find((x) => x.scope === scope && r?.eId && (r.eId === x.eId || r.eId.startsWith(`${x.eId}__`)));
    if (it) byItem.get(it).push({ ins, r });
  });
  for (const it of ready) {
    const got = byItem.get(it);
    const bad = got.find((x) => x.r.status !== 'ok');
    if (!got.length) it.verifyError = 'складений текст розбір сервера не прочитав (імовірно, через назву документа в першому рядку)';
    else if (bad) it.verifyError = `${bad.r.label || bad.r.status}${bad.r.problems?.length ? `: ${bad.r.problems[0]}` : ''}`;
    else if (it.plan.mode === 'delete') it.verified = true;
    else {
      const after = draft.textOf(it.node, draft.work);
      if (sameText(after, it.plan.newText)) it.verified = true;
      else it.verifyError = 'після застосування текст не збігся з наданою редакцією';
    }
  }
  // Чи впізнає розбір у першому рядку саме цей акт (за переліком документів бази).
  rep.actRecognized = null;
  if (index?.byNreg && instructions[0]?.act) {
    const r = resolveMention({ ...instructions[0].act, elements: [] }, index, dicts, { twins: true }); // як check_amendments
    rep.actRecognized = r.state === 'found' && r.doc.nreg === rep.nreg;
    // Закон названо лише за назвою, а законів із нею кілька (#229): людині — дата й номер, які треба дописати.
    const own = index.byNreg(rep.nreg);
    const twin = !rep.actRecognized && instructions[0].act.kind === 'law' && own && (r.doc || r.candidates?.[0]);
    const org = twin && titleKey(twin.title) === titleKey(own.title) ? own.organs[0] : null;
    if (org) rep.requisites = `від ${fmtDate(String(org.date))} № ${org.num}`;
  }
  return { list: instructions, results };
}

// ─── Подання ───────────────────────────────────────────────────────────────

export function draftView(rep) {
  return {
    nreg: rep.nreg,
    title: rep.title,
    status: rep.status,
    edition: rep.edition,
    link: rep.link,
    error: rep.error || null,
    text: rep.text,
    nameChecked: rep.groups.every((g) => g.name.sure),
    actRecognized: rep.actRecognized ?? null,
    ...(rep.requisites && { requisites: rep.requisites }),
    items: rep.items.map((it) => ({
      element: it.element,
      path: it.path || null,
      eId: it.eId || null,
      mode: it.plan?.mode || null,
      reason: it.plan?.reason || null,
      verified: Boolean(it.verified),
      problem: it.error || (it.plan && it.plan.mode !== 'same' && !it.verified ? it.verifyError : null),
      note: it.note || null,
    })),
    rows: rep.rows,
    future: rep.future,
    ...(rep.copy && { copies: { line: copyHead(rep, rep.edition).join('\n'), ...copyView(rep.copy) } }),
  };
}

const MODE = { words: 'зміни слів', restate: 'нова редакція', delete: 'виключення', same: 'без змін' };

export function draftText(v) {
  const out = v.copies ? [v.copies.line] : [];
  const mark = copyMark(v.copies); // порожньо, поки портал відповідає
  out.push(`${v.nreg} — ${v.title}${v.status ? ` (${v.status})` : ''}`);
  if (v.error) {
    out.push('', `Текст змін не складено: ${v.error}.`);
    return out.join('\n');
  }
  out.push(`Редакція від ${fmtDate(v.edition)}: ${v.link}`);
  const ok = v.items.filter((x) => x.verified);
  if (v.text && ok.length) {
    out.push('', 'ТЕКСТ ЗМІН', '', v.text);
  }
  out.push('', 'Перевірка (сервер розібрав цей текст так само, як check_amendments, і застосував до офіційного тексту редакції):');
  for (const x of v.items) {
    const head = `• ${x.path || x.element}`;
    if (x.verified) out.push(`${head} — ${MODE[x.mode]}: результат збігається з наданою редакцією${x.mode === 'restate' && x.reason ? ` (викладено в новій редакції: ${x.reason})` : ''}${mark}.`);
    else if (x.mode === 'same') out.push(`${head} — нова редакція збігається з чинною, змін не потрібно${mark}.`);
    else out.push(`${head} — НЕ СКЛАДЕНО: ${x.problem}${mark}.`);
    if (x.note) out.push(`  Увага: ${x.note}`);
  }
  if (v.text && !v.items.every((x) => x.verified || x.mode === 'same')) {
    out.push('', 'Елементи з позначкою «НЕ СКЛАДЕНО» до тексту змін не увійшли або не пройшли перевірку — складіть зміни до них вручну.');
  }
  if (v.text && ok.length) {
    if (!v.nameChecked) out.push('', 'Назву акта в першому рядку сервер не зміг поставити в родовий відмінок — перевірте її.');
    else if (v.requisites) out.push('', `Законів із такою назвою кілька: допишіть у перший рядок дату й номер цього — ${v.requisites}. Без них check_amendments не визначить закону або візьме інший, із тією самою назвою.`);
    else if (v.actRecognized === false) out.push('', 'Перевірте реквізити акта в першому рядку: за ними розбір сервера не визначив цей акт однозначно.');
  }
  if (v.rows.length) {
    out.push('', 'ПОРІВНЯЛЬНА ТАБЛИЦЯ', '', '| Зміст положення акта законодавства | Зміст відповідного положення проєкту акта |', '|---|---|');
    for (const r of v.rows) out.push(`| ${r.left.join('<br>')} | ${r.right.join('<br>')} |`);
  }
  const fut = v.future.filter((f) => f.changed.length || f.missing.length);
  if (fut.length) {
    out.push('', `Увага: майбутні редакції змінюють ці елементи: ${fut.map((f) => `${f.edition}${f.missing.length ? ' (частини елементів у ній уже немає)' : ''}`).join('; ')}. Якщо зміни набирають чинності пізніше, складіть текст на дату набрання чинності (параметр date).`);
  }
  const futErr = v.future.filter((f) => f.error);
  if (futErr.length) out.push('', `Майбутні редакції, які не перевірено: ${futErr.map((f) => `${f.edition}: ${f.error}`).join('; ')}.`);
  out.push(
    '',
    'Текст змін складено з офіційного тексту (портал відкритих даних ВРУ, data.rada.gov.ua) і наданої нової редакції. Сервер перевіряє лише, що зміни дають саме цю редакцію; зміст і формулювання він не оцінює. Подайте текст і таблицю людині без змін.',
  );
  return out.join('\n');
}
