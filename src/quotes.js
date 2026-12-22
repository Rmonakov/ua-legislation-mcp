// Перевірка цитат (етап 0.2д, пункт 1): текст у лапках поруч зі згадкою акта й елемента → дослівна звірка з офіційною
// редакцією. Розпізнавання (findQuotes) — без мережі, на тексті після prepareText; звірка (checkQuote) — на тексті елемента
// і всього акта; пошук у попередніх редакціях робить check-references.js (запити до порталу — у межах ліміту часу).
// Що вважається цитатою і як звіряється — форму погодив власник 10.12.2026 (docs/DEVELOPMENT.md, етап 0.2д).

import { nodePath, unsureIn } from './structure.js';

// ─── Слова й розділові знаки ───────────────────────────────────────────────

const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
const W = "\\p{L}\\d⁰¹²³⁴⁵⁶⁷⁸⁹";
const TOKEN_RE = new RegExp(`[${W}](?:[${W}'’ʼ\`]|[-‐‑⁻](?=[${W}]))*|[.,;:!?()\\[\\]«»„“”‟"%№§/–—―‒-]`, 'gu');
const isWordTok = (raw) => /^[\p{L}\d⁰¹²³⁴⁵⁶⁷⁸⁹]/u.test(raw);

/**
 * Ключ для порівняння: регістр, вид апострофа, лапок і тире не важать; «14¹», «14-1» і злите «141» порталу — однакові;
 * дефіс усередині слова теж (з PDF «інженерно-технічні» приходить як «інженернотехнічні»).
 */
function keyOf(raw) {
  if (!isWordTok(raw)) {
    if (/^[«»„“”‟"]$/.test(raw)) return '"';
    if (/^[–—―‒-]$/.test(raw)) return '-';
    return raw;
  }
  return raw
    .toLowerCase()
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => SUP[c])
    .replace(/[‐‑⁻]/g, '-')
    .replace(/-/g, '')
    .replace(/[’ʼ`]/g, "'");
}

/**
 * «Форми одного слова»: спільний початок не коротший за 3 літери, різниця — лише в останніх до 3 літерах коротшого
 * слова (або спільно щонайменше 5 літер і 60 % слова: «діяльність» / «діяльності»), довжини різняться не більше ніж
 * на 3 («акти» / «актів», «нормативи» / «нормативам»). Числа — лише однакові. Без словника це наближення: пари
 * «у тексті → в акті» звіт показує людині.
 */
function sameWordForms(a, b) {
  if (a.num || b.num || a.p3 !== b.p3) return false;
  const x = a.st;
  const y = b.st;
  if (Math.abs(x.length - y.length) > 3) return false;
  let cp = 3;
  const n = Math.min(x.length, y.length);
  while (cp < n && x[cp] === y[cp]) cp++;
  return cp >= n - 3 || (cp >= 5 && cp * 5 >= n * 3);
}
// Чергування, які з'являються, коли цитату підлаштовують під речення.
const ALT = { в: 'в', у: 'в', і: 'і', й: 'і', з: 'з', із: 'з', зі: 'з' };

export function tokenize(text) {
  return [...String(text ?? '').matchAll(TOKEN_RE)].map((m) => {
    const raw = m[0];
    const key = keyOf(raw);
    const word = isWordTok(raw);
    const num = /\d/.test(key);
    const st = word && !num ? key.replace(/'/g, '') : key;
    return { raw, key, word, num, st, p3: st.length >= 3 ? st.slice(0, 3) : null };
  });
}

const eqExact = (a, b) => a.key === b.key;
const eqForm = (a, b) => a.key === b.key || (a.word && b.word && ((a.p3 !== null && sameWordForms(a, b)) || (ALT[a.key] !== undefined && ALT[a.key] === ALT[b.key])));

// ─── Частини цитати ────────────────────────────────────────────────────────

const ELLIPSIS = /\s*(?:[(\[]\s*(?:…|\.{3,})\s*[)\]]|…|\.{3,})\s*/u;

/** Цитата → частини між «…» (пропуски), без розділових знаків на краях. */
export function quoteParts(inner) {
  return String(inner ?? '')
    .split(ELLIPSIS)
    .map((p) => {
      const t = tokenize(p);
      let s = 0;
      let e = t.length;
      while (s < e && !t[s].word) s++;
      while (e > s && !t[e - 1].word) e--;
      return t.slice(s, e);
    })
    .filter((t) => t.length);
}

const wordCount = (parts) => parts.reduce((n, p) => n + p.filter((t) => t.word).length, 0);

function findSeq(hay, needle, eq, from = 0) {
  outer: for (let i = from; i + needle.length <= hay.length; i++) {
    for (let k = 0; k < needle.length; k++) if (!eq(hay[i + k], needle[k])) continue outer;
    return i;
  }
  return -1;
}

/** Усі частини по черзі (кожна — після попередньої). → [[початок, кінець], …] або null. */
export function matchParts(parts, hay, eq) {
  const spans = [];
  let pos = 0;
  for (const p of parts) {
    const i = findSeq(hay, p, eq, pos);
    if (i < 0) return null;
    spans.push([i, i + p.length]);
    pos = i + p.length;
  }
  return spans;
}

// ─── Різниця ───────────────────────────────────────────────────────────────

/** Найдовша спільна підпослідовність: позначки збігу для обох послідовностей. */
function lcsMarks(a, b, eq) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ma = new Array(n).fill(false);
  const mb = new Array(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) {
      ma[i] = mb[j] = true;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return { ma, mb, len: dp[0][0] };
}

/**
 * Місцеве вирівнювання (Сміт — Ватерман): ділянка тексту, найближча до частини цитати. Збіг форми слова +2,
 * розбіжність і пропуск −1. → {hs, he, qs, qe} або null, якщо текст завеликий для порівняння.
 */
function alignLocal(q, hay) {
  const n = q.length;
  const m = hay.length;
  if (!n || !m || n * m > 6e6) return null;
  let prevH = new Int32Array(m + 1);
  let prevS = new Int32Array(m + 1);
  let prevQ = new Int32Array(m + 1);
  let H = new Int32Array(m + 1);
  let S = new Int32Array(m + 1);
  let Q = new Int32Array(m + 1);
  let best = { score: 0 };
  for (let i = 1; i <= n; i++) {
    H[0] = 0;
    for (let j = 1; j <= m; j++) {
      const diag = prevH[j - 1] + (eqForm(q[i - 1], hay[j - 1]) ? 2 : -1);
      const up = prevH[j] - 1;
      const left = H[j - 1] - 1;
      let h = 0;
      let s = j - 1;
      let qs = i - 1;
      if (diag > h) {
        h = diag;
        s = prevH[j - 1] > 0 ? prevS[j - 1] : j - 1;
        qs = prevH[j - 1] > 0 ? prevQ[j - 1] : i - 1;
      }
      if (up > h) {
        h = up;
        s = prevS[j];
        qs = prevQ[j];
      }
      if (left > h) {
        h = left;
        s = S[j - 1];
        qs = Q[j - 1];
      }
      H[j] = h;
      S[j] = s;
      Q[j] = qs;
      if (h > best.score) best = { score: h, hs: s, he: j, qs, qe: i };
    }
    [prevH, H] = [H, prevH];
    [prevS, S] = [S, prevS];
    [prevQ, Q] = [Q, prevQ];
  }
  return best.score > 0 ? best : null;
}

const NO_SPACE_BEFORE = /^[.,;:!?)\]»”“%]$/;
const NO_SPACE_AFTER = /^[(\[«„]$/;

/** Слова → текст; marks[i] = true — слово збігається (не виділяти). Довгі незмінені ділянки скорочуються до «…». */
function renderTokens(toks, marks) {
  const keep = toks.map(() => true);
  let i = marks.every(Boolean) ? toks.length : 0;
  while (i < toks.length) {
    if (!marks[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < toks.length && marks[j]) j++;
    if (j - i > 12) for (let k = i + (i === 0 ? 0 : 5); k < j - (j === toks.length ? 0 : 5); k++) keep[k] = false;
    i = j;
  }
  let out = '';
  let prev = null;
  let bold = false;
  let gap = false;
  for (let k = 0; k < toks.length; k++) {
    if (!keep[k]) {
      gap = true;
      continue;
    }
    const t = toks[k].raw;
    const b = !marks[k];
    let sep = out && !NO_SPACE_BEFORE.test(t) && !NO_SPACE_AFTER.test(prev ?? '') ? ' ' : '';
    if (gap) {
      if (bold) {
        out += '**';
        bold = false;
      }
      out += `${out ? ' ' : ''}…`;
      sep = ' ';
      gap = false;
    }
    if (b && !bold) {
      out += `${sep}**`;
      sep = '';
      bold = true;
    } else if (!b && bold) {
      out += '**';
      bold = false;
    }
    out += sep + t;
    prev = t;
  }
  if (bold) out += '**';
  if (gap) out += ' …';
  return out;
}

/**
 * Найближча до цитати ділянка тексту і різниця з нею. → {sim, quote, official} або null.
 * sim — частка слів цитати, які є в ділянці (з точністю до форми слова).
 */
export function closestDiff(parts, hay) {
  const q = parts.flat();
  const al = alignLocal(q, hay);
  if (!al) return null;
  const hs = Math.max(0, al.hs - al.qs - 3);
  const he = Math.min(hay.length, al.he + (q.length - al.qe) + 3);
  const win = hay.slice(hs, he);
  const form = lcsMarks(q, win, eqForm);
  const words = q.filter((t) => t.word).length || 1;
  const sim = q.filter((t, k) => t.word && form.ma[k]).length / words;
  const exact = lcsMarks(q, win, eqExact);
  // Ділянку тексту обрізаємо по крайніх збігах, лишаючи стільки слів за ними, скільки незбіжних слів на краях цитати.
  const fq = exact.ma.indexOf(true);
  const lq = exact.ma.lastIndexOf(true);
  const fb = exact.mb.indexOf(true);
  const lb = exact.mb.lastIndexOf(true);
  let s = 0;
  let e = win.length;
  if (fb >= 0) {
    s = Math.max(0, fb - fq);
    e = Math.min(win.length, lb + 1 + (q.length - 1 - lq));
  }
  return { sim, quote: renderTokens(q, exact.ma), official: renderTokens(win.slice(s, e), exact.mb.slice(s, e)) };
}

// ─── Звірка однієї цитати ──────────────────────────────────────────────────

/** Слова всього акта з вузлом, якому належить рядок (для «дослівно є в пункті 8»). Примітки {…} не входять. */
export function docTokens(doc) {
  const out = [];
  const seen = new Set();
  const visit = (node) => {
    if (seen.has(node)) return;
    seen.add(node);
    for (const it of node.items) {
      if (it.kind === 'line' || it.kind === 'heading') {
        for (const t of tokenize(it.text)) {
          t.node = node;
          out.push(t);
        }
      } else if (it.kind === 'child') visit(it.node);
    }
  };
  visit(doc.root);
  for (const a of doc.attachments) visit(a);
  return out;
}

/** Текст редакції без приміток {…} → слова (для пошуку в попередніх редакціях). */
export function plainTokens(text) {
  return tokenize(String(text ?? '').replace(/\{[^{}]*\}/g, ' '));
}

const where = (tok) => (tok?.node ? `${nodePath(tok.node) || 'вступна частина акта'}${unsureIn(tok.node) ? ' — місце непевне, перевірте за текстом' : ''}` : null);

function formPairs(parts, hay, spans) {
  const pairs = [];
  parts.forEach((p, k) => {
    p.forEach((t, x) => {
      const h = hay[spans[k][0] + x];
      if (t.key !== h.key && pairs.length < 6) pairs.push([t.raw, h.raw]);
    });
  });
  return pairs;
}

/**
 * Звіряє цитату з названими елементами (targets) і, якщо там її немає, — з усім актом.
 * @param {Array} parts — quoteParts(цитата)
 * @param {{targets: Array<{label, toks}>, docToks: Array, actOnly: boolean}} p — actOnly: у згадці лише акт, без елемента
 * @returns {{status, where?, forms?, diff?, short?, needOld?}}
 *   status: exact | forms | diff | elsewhere | absent
 */
export function checkQuote(parts, { targets, docToks, actOnly }) {
  const tgts = actOnly ? [{ label: null, toks: docToks }] : targets;
  const short = wordCount(parts) <= 2;
  for (const eq of [eqExact, eqForm]) {
    for (const t of tgts) {
      const spans = matchParts(parts, t.toks, eq);
      if (!spans) continue;
      const loc = t.label || where(t.toks[spans[0][0]]);
      if (eq === eqExact) return { status: 'exact', where: loc, short };
      return { status: 'forms', where: loc, short, forms: formPairs(parts, t.toks, spans) };
    }
  }
  // Короткий вираз («термін «реєстр»») шукаємо лише в названому елементі.
  if (short) return { status: 'absent', short };
  if (!actOnly) {
    for (const eq of [eqExact, eqForm]) {
      const spans = matchParts(parts, docToks, eq);
      if (spans) return { status: 'elsewhere', where: where(docToks[spans[0][0]]), exact: eq === eqExact };
    }
  }
  let best = null;
  for (const t of tgts) {
    const d = closestDiff(parts, t.toks);
    if (d && (!best || d.sim > best.sim)) best = { ...d, label: t.label };
  }
  if (best && best.sim >= 0.5) return { status: 'diff', where: best.label, diff: { quote: best.quote, official: best.official }, needOld: true };
  return { status: 'absent', needOld: true };
}

/** Чи є цитата в цих словах: 'exact' — дослівно, 'forms' — з точністю до форм слів, null — немає. */
export function containsQuote(parts, toks) {
  if (matchParts(parts, toks, eqExact)) return 'exact';
  return matchParts(parts, toks, eqForm) ? 'forms' : null;
}

// ─── Пошук цитат у тексті ──────────────────────────────────────────────────

const QUOTE_CH = '«»"„“”‟';
const isQ = (c) => c != null && QUOTE_CH.includes(c);
const isWordChar = (c) => c != null && /[\p{L}\d]/u.test(c);

/** Текст у лапках від позиції i (вкладені лапки — так, як у readQuoted, але через кілька абзаців). → {inner, end} | null */
export function readQuote(text, i, maxLen = 6000) {
  const c0 = text[i];
  if (!isQ(c0) || c0 === '»' || c0 === '”') return null;
  let depth = 0;
  for (let k = i; k < text.length && k - i <= maxLen; k++) {
    const c = text[k];
    if (!isQ(c)) continue;
    const prev = text[k - 1];
    const next = text[k + 1];
    let opener;
    if (c === '«' || c === '„') opener = true;
    else if (c === '»' || c === '”') opener = false;
    else opener = (k === i || prev == null || /[\s(«„“"]/.test(prev)) && (isWordChar(next) || isQ(next));
    if (k === i) opener = true;
    depth += opener ? 1 : -1;
    if (depth === 0) return { inner: text.slice(i + 1, k), end: k + 1 };
  }
  return null;
}

// Дієслово цитування — лише форми «визначено», «встановлює» тощо: «видатків, передбачених за програмою «…»» — не цитата.
const CITE_VERB = '(?:визначено|встановлено|передбачено|зазначено|закріплено|унормовано|регламентовано|вказано|наголошено|гарантовано|визначає|встановлює|передбачає|зазначає|закріплює|гарантує|визначаються|встановлюються|передбачаються|йдеться|говориться|сказано|вживається|вживаються|вжито|міститься|містяться|використовується|використовуються)';
// «не визначено термін «…»» — автор сам каже, що тексту немає; назва після «підприємства», «програми», «центру» — не цитата.
const NEGATED = new RegExp(`(?<![\\p{L}])не\\s+(?:\\p{L}+\\s+)?${CITE_VERB}(?![\\p{L}])`, 'iu');
const NAME_BEFORE = /(?<![\p{L}])(?:підприємств|установ|організаці|товариств|компані|корпораці|програм|прое?є?кт|заклад|центр|об[’'ʼ]?єднанн|агентств|фонд|асоціаці|спілк|служб|інститут|університет|академі|комітет|портал|систем|платформ|КПКВК)\p{L}*\s*(?:№?\s*\d[\d\s]*)?$/iu;
// Цитата одразу після такого дієслова (до 80 знаків: «визначено, зокрема, що «», «встановлено: «») або після «відповідно до якої:».
const MARKER = new RegExp(`(?<![\\p{L}])${CITE_VERB}(?![\\p{L}])[^.;«»"„“”]{0,80}$|(?:відповідно\\s+до|згідно\\s+з|згідно\\s+із)\\s+(?:якої|якого|яких|якою|яким|якими)[^.;«»"„“”]{0,40}:\\s*$`, 'iu');
const PREP_BEFORE = /(?<![\p{L}])(?:в|у|до|з|із|зі|через|на|від|для|за)\s*$/iu;
// Інструкції змін і пропозиції нової редакції — не цитати чинного тексту (їх перевіряє check_amendments).
const INSTR = /(?<![\p{L}])(?:замінит|замінивш|виключит|виключивш|доповнит|доповнивш|виклас|виклавш|вважати|такого\s+змісту|словами)|в\s+(?:такій|новій|наступній)\s+редакції|(?<![\p{L}])(?:слова|слово|словом|слів)\s*$/iu;
// Між згадкою і цитатою — інший акт («цього Закону», «законодавством», «Порядку …»): цитата не з цієї згадки.
const OTHER_ACT = /(?<![\p{L}])(?:закон|кодекс|конституці|постанов|указ|наказ|розпорядженн|рішенн|порядк|положенн|інструкці|правил|статут|регламент(?!ов)|про[еє]кт)\p{L}*/iu;
// Без згадки акта: явна цитата («визначено, що «…»») — «не перевірено»; інакше лапки — не цитата (назва, термін).
const STRONG = new RegExp(`(?<![\\p{L}])${CITE_VERB}(?![\\p{L}])[^.;:«»"„“”]{0,60}?(?:(?<![\\p{L}])що|:)\\s*$`, 'iu');
// …і згадано акт чи законодавство, яке не вдалося визначити («Законом визначено, що «…»»).
const LAWISH = /(?<![\p{L}])(?:законодавств|закон|кодекс|конституці|постанов|указ|наказ|розпорядженн|порядк|положенн|регламент(?!ов))\p{L}*/iu;
const SELF = /(?<![\p{L}])(?:цього|цієї|цим|цією|цьому|цій|даного|даної|даним|даною)\s+\p{L}/iu;
// Цитата з самого проєкту чи з акта ЄС — не з бази Ради.
const DRAFT_OR_EU = /(?<![\p{L}])про[еє]кт\p{L}*|\((?:ЄС|ЄЕС|Євратом)\)|\/(?:ЄС|ЄЕС)(?![\p{L}])|(?<![\p{L}])(?:Директив|Регламент)\p{L}*\s+(?:\(|Ради|Комісії|Європейськ)/u;

// Текст у лапках — пропозиція проєкту, а не чинна норма.
const PROPOSED = /(?<![\p{L}])(?:запропонован|пропону|про[еє]кт)\p{L}*|(?<![\p{L}])(?:нов(?:ій|ої|а)|такій)\s+редакці/iu;

const stripQuoted = (s) => s.replace(/[«„“"][^«»„“”"]*[»“”"]/g, ' ');

/** Початок речення перед позицією: «;», крапка перед великою літерою, перехід рядка (крім рядка, що закінчується «:»). */
function sentenceStart(text, pos) {
  const from = Math.max(0, pos - 700);
  const pre = text.slice(from, pos);
  let cut = -1;
  for (const m of pre.matchAll(/;|\n|[.!?](?=\s+\p{Lu})/gu)) {
    if (m[0] === '\n' && /:\s*$/.test(pre.slice(0, m.index))) continue;
    cut = m.index;
  }
  return cut >= 0 ? from + cut + 1 : from;
}

/**
 * Перелік актів перед цитатою: «Відповідно до частини шостої статті 8 Закону … та Порядку …, затвердженого постановою …, «цитата»». Остання
 * згадка — без елемента, а цитата може бути з будь-якого акта переліку. 'element' — у попередніх названо елемент (зокрема в дужках: «Закону …
 * (стаття 8)»), 'acts' — лише акти, null — переліку немає.
 */
function listBefore(sorted, k, ss, text) {
  if (sorted[k].elements?.length) return null;
  let found = null;
  for (let j = k; j > 0; j--) {
    const prev = sorted[j - 1];
    if (prev.end <= ss) break;
    const between = text.slice(prev.end, sorted[j].start);
    const m = between.match(/^\s*((?:\([^()]*\)\s*)*)(?:,|(?:та|і|й|або|чи|а\s+також)(?=\s))(?:\s*(?:а\s+також|також|та|і|до|з|із|зі|у|в|на|за)(?=\s))*\s*/iu);
    // Після сполучника — одразу наступний акт (або назва документа, який він затвердив).
    if (!m || (m[0].length < between.length && !sorted[j].approvedDocs)) break;
    if (prev.elements?.length || /(?<!\p{L})(?:стат(?:т|ей)|частин|пункт|ст\.|ч\.|п\.)/iu.test(m[1].replace(/№[^,;]*,\s*ст\.\s*\d+/giu, ''))) return 'element';
    found = 'acts';
  }
  return found;
}

/**
 * Цитати норм у тексті (після prepareText) і згадки, до яких вони належать.
 * @param {string} text
 * @param {Array} mentions — згадки з findReferences (start, end у тих самих координатах)
 * @param {(pos:number)=>number} lineAt — номер рядка вихідного тексту
 * @returns {Array<{start, end, inner, line, parts, mention: object|null, reason?: string}>}
 */
export function findQuotes(text, mentions, lineAt) {
  const sorted = [...mentions].sort((a, b) => a.start - b.start);
  const inMention = (pos) => sorted.some((m) => pos >= m.start && pos < m.end);
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!isQ(c) || c === '»' || c === '”') continue;
    if (inMention(i)) continue;
    // Пряма лапка всередині слова (апостроф з PDF) — не цитата.
    if (c === '"' && isWordChar(text[i - 1])) continue;
    const q = readQuote(text, i);
    if (!q) continue;
    const start = i;
    i = q.end - 1;
    const inner = q.inner;
    if (/^\s*Про\s/u.test(inner)) continue; // назва акта без реквізитів
    if (inner.includes('|')) continue; // «лапки» через клітинки таблиці — не цитата
    const parts = quoteParts(inner);
    if (!wordCount(parts)) continue;
    const ss = sentenceStart(text, start);
    const pre = stripQuoted(text.slice(ss, start));
    if (INSTR.test(pre) || NAME_BEFORE.test(pre)) continue;
    // «… передбачає відображення даних … в «Козосистемі»», «подають через «Вигаданий кабінет»» — назва в реченні автора
    // (система, портал, документ), а не цитата норми: одразу перед лапками прийменник, у лапках — коротка назва з великої
    // літери без розділових знаків речення.
    if (PREP_BEFORE.test(pre) && /^\p{Lu}/u.test(inner.trim()) && wordCount(parts) <= 4 && !/[.;:!?]/u.test(inner)) continue;
    const base = { start, end: q.end, inner: inner.replace(/\s+/g, ' ').trim(), line: lineAt(start), parts };
    // Згадка перед цитатою в тому самому реченні.
    let anchor = null;
    let list = null;
    for (let k = sorted.length - 1; k >= 0; k--) {
      const m = sorted[k];
      if (m.end > start) continue;
      if (m.end <= ss) break;
      const between = stripQuoted(text.slice(m.end, start));
      if (between.length <= 300 && MARKER.test(between) && !OTHER_ACT.test(between) && !NEGATED.test(between)) anchor = m;
      // «Відповідно до пункту 2 § 34 Регламенту …, «Якщо …»», «Згідно з частиною першою статті 5 Закону: «…»» — цитата
      // одразу після посилання на елемент (між ними кома чи двокрапка; лише пробіл — коли цитата з малої літери: з великої
      // так пишуть назву статті, «статті 298 Кодексу «Незаконне …»»). Не запропонована редакція («запропонованої
      // редакції статті 9 Закону: «…»») — її перевіряє check_amendments.
      else if ((/^\s*[,:]\s*$/u.test(between) || (/^\s*$/u.test(between) && /^\s*\p{Ll}/u.test(inner))) && (m.elements?.length || listBefore(sorted, k, ss, text) === 'element') && wordCount(parts) >= 3 && !PROPOSED.test(pre)) anchor = m;
      list = anchor && listBefore(sorted, k, ss, text);
      break;
    }
    // Або одразу після цитати в дужках: «… «…» (частина перша статті 5 Закону …)».
    if (!anchor && MARKER.test(pre) && !NEGATED.test(pre)) {
      const m = sorted.find((x) => x.start >= q.end && x.start <= q.end + 6 && /^\s*\(\s*$/.test(text.slice(q.end, x.start)));
      if (m) anchor = m;
    }
    if (anchor) out.push({ ...base, mention: anchor, ...(list && { ofList: list }) });
    else if (STRONG.test(pre) && LAWISH.test(pre) && !SELF.test(pre) && !DRAFT_OR_EU.test(pre) && wordCount(parts) >= 3) out.push({ ...base, mention: null, reason: 'не названо акт чи статтю' });
  }
  return out;
}
