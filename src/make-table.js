// Порівняльна таблиця до проєкту акта (підготовка проєкту): сервер складає її сам із тексту змін. Без мережі.
// Ліва колонка — офіційний текст редакції, права — той самий текст після змін, які сервер застосував («можна застосувати»;
// чернетка `Draft` з applyAll). Що не застосовано, сервер не дописує (правило 8 CLAUDE.md): рядок з офіційним текстом
// і позначкою «Не складено автоматично». Колонки — як в офіційній формі (COLUMN_OLD / COLUMN_NEW з compare-table.js).

import { findAttachment, nodeLines, toRef } from './amendments.js';
import { checkAmendments, futureError, noTextReason, unreadTail } from './check-amendments.js';
import { COLUMN_NEW, COLUMN_OLD } from './compare-table.js';
import { fmtDate, siteLink } from './format.js';
import { KIND_LABEL } from './references.js';
import { copiedAct, copiesLine, copyCount, copyMark, copyView, fullCopies } from './saved-copy.js';
import { comparableText, displayNum, locate, nodePath } from './structure.js';

export const NOT_PRESENT = 'Положення відсутнє';
export const EXCLUDED = 'Положення виключено';
export const NOT_MADE = 'Не складено автоматично';

// Рядок таблиці — стаття (у законах і кодексах) або пункт верхнього рівня (постанова, порядок, прикінцеві положення).
const UNIT_TYPES = new Set(['article', 'point']);
// Незмінений перший рядок положення (номер і початок) — скорочуємо, якщо довгий.
const FIRST_LINE_WORDS = 30;
const FIRST_LINE_KEEP = 12;
// Лише нові номери («7.» → «8.»): показуємо номер і кілька слів.
const RENUM_KEEP = 6;
// Підряд кілька положень, у яких змінився лише номер, — один рядок: перше і останнє.
const RENUM_MERGE = 3;
// Пословне порівняння — не більше стількох клітинок (інакше весь фрагмент позначається зміненим).
const LCS_MAX = 4e6;

/** Найвищий предок (або сам вузол) — стаття чи пункт; інакше сам вузол. */
function unitOf(node) {
  let unit = null;
  for (let x = node; x && x.type !== 'body' && x.type !== 'attachment'; x = x.parent) if (UNIT_TYPES.has(x.type)) unit = x;
  return unit || node;
}

const hasUnitAbove = (node) => {
  for (let x = node; x && x.type !== 'body' && x.type !== 'attachment'; x = x.parent) if (UNIT_TYPES.has(x.type)) return true;
  return false;
};

function topOf(node) {
  let x = node;
  while (x?.parent) x = x.parent;
  return x;
}

/** Рядок джерела → вузол, якому він належить. */
function ownerMap(doc) {
  const m = new Map();
  const walk = (node) => {
    for (const it of node.items) {
      if (it.kind === 'line' || it.kind === 'heading') m.set(it.n, node);
      else if (it.kind === 'child') walk(it.node);
    }
  };
  walk(doc.root);
  for (const a of doc.attachments) walk(a);
  return m;
}

/** Документ (основний текст чи затверджений документ), до якого належить рядок, що не входить у вузли (шапка, підзаголовки). */
function scopeAt(doc, n) {
  let s = doc.root;
  for (const a of doc.attachments) if (a.lineStart <= n) s = a;
  return s;
}

/**
 * Рядки тексту до і після змін, вирівняні за рядками джерела (без LCS: чернетка знає, що з кожним рядком сталося):
 * вставлене перед рядком, сам рядок (без змін / змінений / виключений), вставлене після нього.
 * → [{t: 'eq'|'del'|'add', n, text}] у порядку тексту.
 */
function align(draft) {
  const out = [];
  const adds = (n, entries) => {
    for (const e of entries) for (const text of String(e.text).split('\n')) if (text.trim()) out.push({ t: 'add', n, text });
  };
  for (const n of [...draft.src.keys()].sort((x, y) => x - y)) {
    const src = draft.src.get(n);
    const { pre, core, post } = draft.parts(n);
    adds(n, pre);
    const now = core.flatMap((t) => String(t).split('\n'));
    const i = now.indexOf(src);
    if (i >= 0) {
      adds(n, now.slice(0, i).map((text) => ({ text })));
      if (src.trim()) out.push({ t: 'eq', n, text: src });
      adds(n, now.slice(i + 1).map((text) => ({ text })));
    } else {
      if (src.trim()) out.push({ t: 'del', n, text: src });
      adds(n, now.map((text) => ({ text })));
    }
    adds(n, post);
  }
  return out;
}

// ─── Пословне порівняння ───────────────────────────────────────────────────

/** Слова й розділові знаки з пробілом перед ними; кінець абзацу — окремий знак. */
function tokenize(paras) {
  const out = [];
  paras.forEach((p, k) => {
    if (k) out.push({ s: '', t: '\n', br: true });
    const re = /(\s*)([\p{L}\p{N}'’ʼ`¹²³⁴⁵⁶⁷⁸⁹⁰-]+|[^\s\p{L}\p{N}])/gu;
    let m;
    while ((m = re.exec(p))) out.push({ s: m[1] ? ' ' : '', t: m[2] });
  });
  return out;
}

const tokKey = (x) => (x.br ? '\n' : comparableText(x.t) || x.t);

/** Позначає змінені слова в обох частинах (LCS за словами). */
function markChanges(A, B) {
  const n = A.length;
  const m = B.length;
  if (n * m > LCS_MAX) {
    for (const x of A) x.ch = !x.br;
    for (const x of B) x.ch = !x.br;
    return;
  }
  const a = A.map(tokKey);
  const b = B.map(tokKey);
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  for (const x of A) x.ch = false;
  for (const x of B) x.ch = false;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) A[i++].ch = true;
    else B[j++].ch = true;
  }
  for (; i < n; i++) A[i].ch = true;
  for (; j < m; j++) B[j].ch = true;
  // Кінець абзацу не виділяється.
  for (const x of [...A, ...B]) if (x.br) x.ch = false;
}

/** Текст для Markdown: «*», «|», «<», «\» — буквально. */
const esc = (s) => String(s).replace(/[\\*|<]/g, (c) => (c === '<' ? '&lt;' : `\\${c}`));

const isWord = (x) => /[\p{L}\p{N}]/u.test(x.t);

/**
 * Межі жирного так, щоб Markdown його показав: «**» одразу після літери перед розділовим знаком («добровільно**, якщо»)
 * не відкриває виділення. Тоді виділення починається з першого слова («добровільно, **якщо …**»), а якщо змінено лише
 * розділовий знак («Дія.» → «Дія;») — разом із попереднім словом («**Дія;**»).
 */
function tidy(tokens) {
  for (let i = 1; i < tokens.length; i++) {
    if (!tokens[i].ch || tokens[i - 1].ch) continue;
    let e = i;
    while (e < tokens.length && tokens[e].ch) e++;
    if (tokens[i].s === '' && !isWord(tokens[i]) && isWord(tokens[i - 1])) {
      const w = tokens.slice(i, e).findIndex(isWord);
      if (w > 0 && tokens[i + w].s !== '') for (let k = i; k < i + w; k++) tokens[k].ch = false;
      else {
        let b = i - 1;
        while (b > 0 && tokens[b].s === '' && !tokens[b - 1].ch) b--;
        for (let k = b; k < i; k++) tokens[k].ch = true;
      }
    }
    i = e - 1;
  }
}

/** Токени одного абзацу → {md, plain}; змінені слова — **жирним** (суміжні — однією вставкою). */
function render(tokens) {
  tidy(tokens);
  let md = '';
  let plain = '';
  let open = false;
  for (const x of tokens) {
    if (open && !x.ch) {
      md += '**';
      open = false;
    }
    md += x.s;
    plain += x.s;
    if (!open && x.ch) {
      md += '**';
      open = true;
    }
    md += esc(x.t);
    plain += x.t;
  }
  if (open) md += '**';
  return { md: md.trim(), plain: plain.trim() };
}

const splitParas = (tokens) => {
  const out = [[]];
  for (const x of tokens) {
    if (x.br) out.push([]);
    else out[out.length - 1].push(x);
  }
  return out;
};

const plainPara = (text) => ({ md: esc(text), plain: text });
const boldPara = (text) => ({ md: `**${esc(text)}**`, plain: text });
const ELLIPSIS = { md: '…', plain: '…' };

/** Скорочений абзац: перші k слів (з позначками змін) і «…». */
function shortened(tokens, k) {
  let words = 0;
  let cut = tokens.length;
  for (let i = 0; i < tokens.length; i++) {
    if (/[\p{L}\p{N}]/u.test(tokens[i].t) && ++words > k) {
      cut = i;
      break;
    }
  }
  if (cut >= tokens.length) return render(tokens);
  const r = render(tokens.slice(0, cut));
  return { md: `${r.md} …`, plain: `${r.plain} …` };
}

/** Чи змінився в абзаці лише номер на початку («7.» → «8.», «3)» → «4)»). */
function numberOnly(tokens) {
  const ch = tokens.map((x, i) => (x.ch ? i : -1)).filter((i) => i >= 0);
  return ch.length > 0 && ch.every((i) => i < 2 && /^[\d¹²³⁴⁵⁶⁷⁸⁹⁰.-]+$/u.test(tokens[i].t)) && /^\d/.test(tokens[0]?.t || '');
}

/** Фрагмент змін (видалені й додані абзаци) → абзаци обох колонок. */
function hunk(dels, adds) {
  if (!dels.length) return { left: [plainPara(NOT_PRESENT)], right: adds.map(boldPara), renum: false };
  if (!adds.length) return { left: dels.map(boldPara), right: [plainPara(EXCLUDED)], renum: false };
  const A = tokenize(dels);
  const B = tokenize(adds);
  markChanges(A, B);
  const pa = splitParas(A);
  const pb = splitParas(B);
  const renum = pa.length === pb.length && pa.every((p, k) => numberOnly(p) && numberOnly(pb[k]));
  if (renum) return { left: pa.map((p) => shortened(p, RENUM_KEEP)), right: pb.map((p) => shortened(p, RENUM_KEEP)), renum };
  return { left: pa.map(render), right: pb.map(render), renum };
}

// ─── Рядки таблиці ─────────────────────────────────────────────────────────

/**
 * Рядки таблиці для одного акта.
 * @returns {{rows: Array<{scope, pos, node, element, eId, left, right, renum, ins: number[], notes: string[], notMade?}>, unplaced: number[]}}
 *   unplaced — номери змін, які не застосовано і для яких немає положення в тексті (не розпізнано): до таблиці не входять.
 */
// Рядок-назва великими літерами з одного-двох слів: «ПОРЯДОК», «ТИПОВЕ ПОЛОЖЕННЯ».
const HEAD_WORD = /^[\p{Lu}'’ʼ-]{3,}(?:\s+[\p{Lu}'’ʼ-]{2,})?$/u;

export function buildRows(doc, list, results) {
  const draft = results.draft;
  const owner = ownerMap(doc);
  // Перші рядки нових статей і пунктів верхнього рівня — з них починаються нові рядки таблиці.
  const newStarts = new Map(); // перший рядок → «стаття 4¹ (нова)»
  results.forEach((r) => {
    const add = r.edit?.kind === 'several' ? r.edit.edits.flatMap((e) => e.add) : ['before', 'after'].includes(r.edit?.kind) ? r.edit.add : null;
    if (!r.ok || !r.info || !add) return;
    if (!UNIT_TYPES.has(r.info.type) || hasUnitAbove(r.info.parent)) return;
    add.forEach((c, k) => {
      const num = r.info.nums?.[k];
      const label = num ? (r.info.type === 'article' ? `стаття ${displayNum(num)} (нова)` : `пункт ${displayNum(num)} (новий)`) : 'нове положення';
      newStarts.set(String(c).split('\n')[0].trim(), label);
    });
  });

  // Групи підряд розміщених рядків одного положення.
  const groups = [];
  let cur = null;
  let fresh = 0;
  for (const it of align(draft)) {
    const node = owner.get(it.n);
    let key;
    let unit = null;
    let scope;
    if (it.t === 'add' && newStarts.has(it.text.trim())) {
      key = `new:${++fresh}`;
    } else if (it.t === 'add' && cur?.key.startsWith('new:') && cur.last === it.n) {
      key = cur.key; // продовження нового положення (його абзаци й підпункти)
    } else if (node) {
      unit = unitOf(node);
      key = unit.type === 'body' || unit.type === 'attachment' ? `free:${unit.eId || 'body'}` : unit.eId || `node:${unit.lineStart}`;
    } else {
      key = `free:${scopeAt(doc, it.n).eId || 'body'}`;
    }
    scope = node ? topOf(node) : scopeAt(doc, it.n);
    if (!cur || cur.key !== key) {
      cur = { key, unit: unit && unit.type !== 'body' && unit.type !== 'attachment' ? unit : null, scope, items: [], pos: it.n, label: key.startsWith('new:') ? newStarts.get(it.text.trim()) : null };
      groups.push(cur);
    }
    cur.items.push(it);
    cur.last = it.n;
  }

  const rows = [];
  for (const g of groups) {
    if (!g.items.some((x) => x.t !== 'eq')) continue;
    const left = [];
    const right = [];
    let renumOnly = true;
    let k = 0;
    const its = g.items;
    while (k < its.length) {
      if (its[k].t === 'eq') {
        let e = k;
        while (e < its.length && its[e].t === 'eq') e++;
        // Перший рядок положення (номер, назва статті) — як є (довгий — скорочено); інші незмінені — «…».
        if (k === 0 && g.unit) {
          const toks = tokenize([its[0].text]);
          const p = toks.filter((x) => /[\p{L}\p{N}]/u.test(x.t)).length > FIRST_LINE_WORDS ? shortened(toks, FIRST_LINE_KEEP) : plainPara(its[0].text);
          left.push(p);
          right.push(p);
          if (e > 1) {
            left.push(ELLIPSIS);
            right.push(ELLIPSIS);
          }
        } else if (!g.unit && g.scope?.type === 'attachment' && e < its.length && HEAD_WORD.test(its[e - 1].text.trim())) {
          // Шапка затвердженого документа: слово назви («ПОРЯДОК») перед зміненим рядком назви — як є.
          if (e - k > 1) {
            left.push(ELLIPSIS);
            right.push(ELLIPSIS);
          }
          left.push(plainPara(its[e - 1].text));
          right.push(plainPara(its[e - 1].text));
        } else {
          left.push(ELLIPSIS);
          right.push(ELLIPSIS);
        }
        k = e;
        continue;
      }
      const dels = [];
      const adds = [];
      while (k < its.length && its[k].t !== 'eq') {
        (its[k].t === 'del' ? dels : adds).push(its[k].text);
        k++;
      }
      const h = hunk(dels, adds);
      if (!h.renum) renumOnly = false;
      left.push(...h.left);
      right.push(...h.right);
    }
    const node = g.unit;
    rows.push({
      scope: g.scope,
      pos: g.pos,
      node,
      element: node ? nodePath(node) : g.label || '',
      eId: node?.eId || null,
      left: dedupeEllipsis(left),
      right: dedupeEllipsis(right),
      renum: renumOnly,
      ins: [],
      notes: [],
    });
  }

  // Зміни, яких сервер не застосував: рядок з офіційним текстом і позначкою «Не складено автоматично».
  const unitRow = new Map(rows.filter((r) => r.eId).map((r) => [r.eId, r]));
  const unplaced = [];
  list.forEach((ins, k) => {
    const r = results[k];
    if (!r || r.ok || ins.op === 'renumber') return;
    const why = notMadeReason(r);
    const loc = r.eId ? locate(doc, r.eId) : null;
    const node = loc?.found ? loc.node : null;
    const unit = node ? unitOf(node) : null;
    const host = unit?.eId ? unitRow.get(unit.eId) : null;
    const mark = { md: `**[${NOT_MADE}: зміна № ${ins.n} — ${esc(why)}; заповніть вручну]**`, plain: `[${NOT_MADE}: зміна № ${ins.n} — ${why}; заповніть вручну]` };
    if (host) {
      host.right.push(mark);
      host.ins.push(ins.n);
      host.notes.push(`зміна № ${ins.n} не застосована: ${why}`);
      return;
    }
    const element = r.ref || r.path || (ins.target ? toRef(ins.target) : '');
    // Не розпізнано і положення не визначено — у таблиці немає місця для рядка: перелік під таблицею.
    if (!node && r.status !== 'no_element') {
      unplaced.push(ins.n);
      return;
    }
    const row = {
      scope: node ? topOf(node) : null,
      pos: node ? (nodeLines(node)[0] ?? node.lineStart) : Infinity,
      node,
      element: node ? nodePath(node) : element,
      eId: node?.eId || null,
      left: node ? officialParas(draft, node) : [plainPara(`[У чинній редакції не знайдено: ${element}]`)],
      right: [mark],
      renum: false,
      ins: [ins.n],
      notes: [`зміна № ${ins.n} не застосована: ${why}`],
      notMade: true,
    };
    rows.push(row);
    if (node?.eId) unitRow.set(node.eId, row);
  });
  return { rows: mergeRenumbered(rows.sort((a, b) => a.pos - b.pos)), unplaced };
}

function notMadeReason(r) {
  const p = (r.problems || [])[0];
  const label = r.label || r.status;
  // Причина вже містить підпис («перевірте, чи це той документ: у заголовку … — «…», у постанові — «…»», #168): без повтору, і назви —
  // повністю, бо відрізнятися вони можуть саме в кінці.
  if (p && String(p).includes(label)) return p.replace(/\s+/g, ' ').slice(0, 700);
  // Помилка в документі «перевірте, чи це той документ»: застереження — наприкінці (у problems воно останнє).
  if (p && r.docNote && p !== r.docNote) return `${label} (${p.replace(/\s+/g, ' ').slice(0, 200)}); ${r.docNote}`.slice(0, 900);
  const why = String(p ?? '').replace(/\s+/g, ' ');
  // Чому місце непевне — повністю: за цим поясненням людина й вирішує, куди вписати.
  if (p && r.placeDoubt) return `${label} (${why})`;
  return p && !String(label).includes(p) ? `${label} (${why.slice(0, 200)})` : label;
}

/** Офіційний текст положення для рядка «Не складено автоматично»: довгий — початок і «…». */
function officialParas(draft, node) {
  const paras = draft.textOf(node, new Map()).split('\n').filter((x) => x.trim());
  if (paras.length <= 12) return paras.map(plainPara);
  return [...paras.slice(0, 3).map(plainPara), ELLIPSIS];
}

function dedupeEllipsis(paras) {
  return paras.filter((p, k) => !(p === ELLIPSIS && paras[k - 1] === ELLIPSIS));
}

/** Кілька підряд положень, у яких змінився лише номер (перенумерація), — один рядок: перше, «…», останнє. */
function mergeRenumbered(rows) {
  const out = [];
  for (let k = 0; k < rows.length; ) {
    let e = k;
    while (e < rows.length && rows[e].renum && !rows[e].ins.length && rows[e].scope === rows[k].scope) e++;
    if (e - k >= RENUM_MERGE) {
      const first = rows[k];
      const last = rows[e - 1];
      out.push({
        ...first,
        element: `${first.element} – ${last.element}`,
        left: [...first.left, ELLIPSIS, ...last.left],
        right: [...first.right, ELLIPSIS, ...last.right],
        merged: e - k,
      });
      k = e;
    } else {
      out.push(rows[k]);
      k++;
    }
  }
  return out;
}

// ─── Таблиця до проєкту: акти, блоки, звіт ─────────────────────────────────

const KIND_INSTR = { law: 'Законом України', resolution: 'постановою', kmu_order: 'розпорядженням', order: 'наказом', decree: 'указом', decision: 'рішенням' };

/** «затверджений / затверджене / затверджена / затверджені» — за першим словом назви документа. */
function approvedWord(name) {
  const w = String(name || '').trim().split(/\s+/)[0]?.toLowerCase() || '';
  if (/(?:нн|тт|чч|сс|лл|жж)я$/u.test(w)) return 'затверджене';
  if (/[аяь]$/u.test(w) && !/^(?:правила)$/u.test(w)) return 'затверджена';
  if (/[иі]$/u.test(w) || w === 'правила') return 'затверджені';
  return 'затверджений';
}

/** «затвердженого / затвердженої / затверджених» — за першим словом назви в родовому відмінку («до Порядку», «до Методики»). */
function approvedGen(nameGen) {
  const w = String(nameGen || '').trim().split(/\s+/)[0]?.toLowerCase() || '';
  if (/[иії]$/u.test(w)) return 'затвердженої';
  if (/[уаяюо]$/u.test(w)) return 'затвердженого';
  return 'затверджених';
}

const requisites = (a, act) => [a.summary?.adopted ? `від ${fmtDate(a.summary.adopted)}` : '', a.summary?.number ? `№ ${a.summary.number}` : ''].filter(Boolean).join(' ');

/** Назва блоку таблиці: акт або затверджений ним документ — так, як її розпізнає звірка таблиці (parseTable). */
function blockHeading(a, scope, act) {
  const title = a.summary?.title || a.doc?.title || a.nreg;
  const kind = act?.kind;
  if (scope && scope.type === 'attachment') {
    const by = (KIND_INSTR[kind] ? `${KIND_INSTR[kind]}${act.issuer ? ` ${act.issuer}` : ''} ${requisites(a)}` : `актом «${title}» ${requisites(a)}`).trim();
    if (scope.annex != null && scope.annexTo) {
      const head = `Додаток${scope.annex ? ` ${scope.annex}` : ''} до ${scope.annexTo.replace(/[\s,]+$/u, '')}`;
      // Додаток до самого акта («до постанови …») чи вже з реквізитами — як є; до затвердженого документа — з реквізитами акта,
      // щоб звірка таблиці знайшла саме цей додаток.
      if (/^(?:постанов|наказ|розпорядженн|указ|рішенн|закон)/iu.test(scope.annexTo) || /затвердж/iu.test(scope.annexTo)) return head;
      return `${head}, ${approvedGen(scope.annexTo)} ${by}`;
    }
    let name = scope.heading || 'Документ';
    // Назва з рядка великими літерами («РЕГЛАМЕНТ ВЕРХОВНОЇ РАДИ УКРАЇНИ») — з правильними великими літерами з назви акта.
    const fromTitle = String(title).replace(/^Про\s+/u, '');
    if (fromTitle.toLowerCase() === name.toLowerCase()) name = fromTitle;
    return `${name}, ${approvedWord(name)} ${by}`;
  }
  if (kind === 'law') return `Закон України «${title}»`;
  if (kind === 'code' || kind === 'constitution' || /^(?:\p{Lu}\p{Ll}+\s+)?(?:кодекс|конституція)/iu.test(title)) return title;
  const label = KIND_LABEL[kind] || 'Акт';
  return `${label}${act?.issuer ? ` ${act.issuer}` : ''} ${requisites(a)} «${title}»`.replace(/\s+/g, ' ');
}

/**
 * Складає порівняльну таблицю: інструкції → застосування в офіційному тексті (checkAmendments, ті самі ліміти часу й кеш)
 * → рядки таблиці для кожного акта. Параметри — як у checkAmendments, плюс title (назва проєкту для заголовка).
 */
export async function makeComparisonTable({ title = null, ...opts }) {
  const rep = await checkAmendments({ ...opts, table: null });
  for (const a of rep.acts.values()) {
    if (!a.structure || !a.results) continue;
    const { rows, unplaced } = buildRows(a.structure, a.list, a.results);
    const doc = a.structure;
    // Рядки без вузла («не знайдено») — у документ, якого стосується інструкція.
    for (const row of rows) {
      if (row.scope) continue;
      const ins = a.list.find((x) => x.n === row.ins[0]);
      row.scope = (ins?.attachment && findAttachment(doc, ins.attachment)) || doc.root;
    }
    a.table = { rows, unplaced };
  }
  rep.title = title;
  return rep;
}

/** Звіт як структура (для structuredContent). */
export function tableReportView(rep) {
  const blocks = [];
  const notMade = [];
  const remarks = [];
  const unplaced = [];
  const acts = [];
  // Порядок актів і документів — як у тексті змін.
  for (const { ins, nreg } of rep.results) {
    const a = nreg ? rep.acts.get(nreg) : null;
    if (!a?.table) continue;
    const scopes = a.table.rows.map((r) => r.scope).filter((s, k, all) => all.indexOf(s) === k);
    for (const scope of scopes) {
      const id = `${a.nreg}|${scope.eId || 'body'}`;
      if (blocks.some((b) => b.id === id)) continue;
      const act = (a.list.find((x) => (scope.type === 'attachment' ? x.attachment : !x.attachment)) || ins).act;
      blocks.push({
        id,
        heading: blockHeading(a, scope, act),
        nreg: a.nreg,
        edition: a.edition,
        link: siteLink(a.nreg, a.edition),
        rows: a.table.rows.filter((r) => r.scope === scope).map((r) => ({
          element: r.element,
          eId: r.eId,
          left: r.left.map((p) => p.md),
          right: r.right.map((p) => p.md),
          instructions: r.ins,
          notMade: Boolean(r.notMade) || r.ins.length > 0,
          notes: r.notes,
        })),
      });
    }
  }
  for (const { ins, r, nreg } of rep.results) {
    const a = nreg ? rep.acts.get(nreg) : null;
    const copy = a?.results && a.summary?.copy ? { copy: copyView(a.summary.copy) } : {}; // портал не відповідає: застосовано до копії
    // Застосовано, але сервер має зауваження (як у check_amendments): у таблиці зміна є — зауваження під таблицею.
    if (r.status === 'ok' && r.problems?.length) remarks.push({ n: ins.n, line: ins.line, element: r.ref || r.path || (ins.target ? toRef(ins.target) : ''), problems: r.problems, ...copy });
    if (ins.op === 'renumber' && r.status === 'ok') continue;
    if (a?.table && r.status !== 'ok' && ins.op !== 'renumber' && !a.table.unplaced.includes(ins.n)) {
      notMade.push({ n: ins.n, line: ins.line, element: r.ref || r.path || (ins.target ? toRef(ins.target) : ''), label: r.label || r.status, problems: r.problems || [], ...copy });
    } else if (r.status !== 'ok') {
      // Тексту акта немає — зміну не перевірено, а не «не розпізнано». Акт, на який не вистачило часу, буде в наступному виклику.
      const noText = a && !a.results && a.skipped !== 'time' && (a.error ? `не вдалося перевірити: ${noTextReason(a)}` : (r.problems || []).join('; '));
      unplaced.push({ n: ins.n, line: ins.line, instruction: short(ins.raw, 200).replace(/[\s.;:,]+$/u, ''), label: r.label || r.status, problems: r.problems || [], notChecked: r.status === 'not_checked', ...(noText && { noText }) });
    }
  }
  for (const a of rep.acts.values()) {
    const touched = new Set((a.table?.rows || []).map((r) => r.eId).filter(Boolean));
    const ids = new Set((a.results || []).filter((r) => r.eId).map((r) => r.eId));
    acts.push({
      nreg: a.nreg,
      title: a.summary?.title || a.doc.title,
      status: a.summary?.status?.label || null,
      edition: a.edition || null,
      link: a.edition ? siteLink(a.nreg, a.edition) : null,
      skipped: Boolean(a.skipped),
      ...(a.skipped === 'time' && { late: true }),
      error: a.error || null,
      noEdition: Boolean(a.noEdition),
      ...(!a.results && { noText: noTextReason(a, rep.outage) }),
      future: (a.future || []).filter((f) => !f.more).map((f) => ({
        edition: f.label,
        changed: f.changed.filter((e) => ids.has(e) || touched.has(e)).length,
        // Положення з таблиці, якого в майбутній редакції вже немає (виключено, перенумеровано).
        missing: (f.missing || []).filter((e) => ids.has(e) || touched.has(e)).length,
        error: futureError(f, rep.outage),
      })),
      moreFuture: (a.future || []).some((f) => f.more),
      ...(a.summary?.copy && { copy: copyView(a.summary.copy) }),
    });
  }
  const copied = [...rep.acts.values()].map((a) => copiedAct(a.summary, a.edition, { cardOnly: !a.results, noEdition: a.noEdition })).filter(Boolean);
  return {
    title: rep.title || null,
    date: rep.date,
    ...(rep.outage && { outage: rep.outage }),
    ...(copied.length && { copies: { line: copiesLine(copied, rep.acts.size), acts: fullCopies(copied), applied: rep.results.filter((x) => x.r.status === 'ok' && rep.acts.get(x.nreg)?.summary?.copy).length } }),
    total: rep.results.length,
    // Застосовано — зокрема «вважати відповідно …» (у таблиці — новий номер).
    applied: rep.results.filter((x) => x.r.status === 'ok').length,
    blocks: blocks.map(({ id, ...b }) => b),
    notMade,
    remarks,
    unplaced,
    unresolvedActs: [...rep.unresolvedActs.values()].map((u) => ({ act: u.act.raw, reason: u.reason, candidates: u.candidates.map((d) => `${d.nreg} — ${d.title}`), instructions: u.list.map((i) => i.n) })),
    acts,
    indexDate: rep.indexDate ? new Date(rep.indexDate).toISOString().slice(0, 10) : null,
  };
}

const short = (s, n = 140) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const cellOf = (paras) => paras.join('<br>');

export function tableReportText(v) {
  const out = v.copies ? [v.copies.line, ''] : [];
  out.push('ПОРІВНЯЛЬНА ТАБЛИЦЯ', `до проєкту ${v.title ? v.title.replace(/^проєкту\s+/iu, '') : 'акта'}`, '');
  const rows = v.blocks.reduce((s, b) => s + b.rows.length, 0);
  const made = v.acts.filter((a) => !a.noText);
  const missing = v.acts.filter((a) => a.noText);
  const unread = v.unplaced.filter((x) => x.noText);
  const other = v.unplaced.filter((x) => !x.notChecked && !x.noText);
  if (!rows && missing.length) {
    // Акти, яких після відмови вже не питали, — з тієї самої причини, що й той, на якому портал відмовив.
    const why = [...new Set(missing.filter((a) => !a.skipped || a.late).map((a) => a.noText))].join('; ');
    out.push(`Таблицю не складено: сервер не отримав тексту ${missing.length > 1 ? 'актів' : 'акта'} ${missing.map((a) => a.nreg).join(', ')}: ${why}.${other.length ? ' Решту змін сервер застосувати не зміг — причини нижче.' : ''}`);
  } else if (!rows) {
    out.push('Таблицю не складено: у тексті немає змін, які сервер зміг застосувати до офіційного тексту.');
  } else {
    out.push(`| ${COLUMN_OLD} | ${COLUMN_NEW} |`, '|---|---|');
    for (const b of v.blocks) {
      out.push(`| **${esc(b.heading)}** | |`);
      for (const r of b.rows) out.push(`| ${cellOf(r.left)} | ${cellOf(r.right)} |`);
    }
  }
  const actLine = (a, ...rest) => `• ${[`${a.nreg} — ${short(a.title, 120)}${a.status ? ` (${a.status})` : ''}`, ...rest, ...(a.edition ? [`редакція від ${fmtDate(a.edition)}: ${a.link}`] : [])].join('; ')}`;
  // Жодного тексту не отримано (чи актів не визначено) — переліку джерел немає.
  if (made.length) out.push('', `Складено з офіційного тексту (портал відкритих даних ВРУ, data.rada.gov.ua)${v.date ? `, редакції, чинні на ${fmtDate(v.date)}` : ''}:`, ...made.map((a) => actLine(a)));
  if (missing.length) {
    out.push('', 'Тексту не отримано — змін до цих актів у таблиці немає:', ...missing.map((a) => actLine(a, a.noText)));
    // Повне пояснення (скільки чекати, що робити) — один раз, а не біля кожного акта й кожної зміни.
    const full = new Map();
    for (const a of missing) if (a.error && a.error.replace(/\.$/, '') !== a.noText) full.set(a.error, [...(full.get(a.error) || []), a.nreg]);
    for (const [message, nregs] of full) out.push(`Докладніше (${nregs.join(', ')}): ${message}`);
  }
  out.push('', `Змін у тексті: ${v.total}; застосовано й показано в таблиці: ${v.applied}${copyCount(v.copies?.applied, v.copies)}.`);
  if (v.notMade.length) {
    out.push('', `${NOT_MADE} (у таблиці позначено — заповніть ці рядки вручну):`);
    // Причина, що вже містить підпис («перевірте, чи це той документ: …», #168), — без повтору і з назвами повністю.
    for (const x of v.notMade) {
      const own = x.problems.length && String(x.problems[0]).includes(x.label);
      // Помилка в документі «перевірте, чи це той документ»: застереження (останнє) — повністю, після обрізаної причини.
      const note = !own ? x.problems.find((p) => /^(?:назву прочитано не повністю; )?перевірте, чи це той документ:/u.test(p)) : null;
      const rest = note ? x.problems.filter((p) => p !== note) : x.problems;
      out.push(`• зміна № ${x.n} (рядок ${x.line}) — ${short(x.element, 90)}: ${own ? short(x.problems.join('; '), 700) : `${x.label}${rest.length ? ` — ${short(rest.join('; '), x.label === 'перевірте місце' ? 700 : 240)}` : ''}${note ? `; ${short(note, 700)}` : ''}`}${copyMark(x.copy)}`);
    }
  }
  if (v.remarks?.length) {
    out.push('', 'Застосовано, але перевірте (зауваження сервера до цих змін):');
    for (const x of v.remarks) out.push(`• зміна № ${x.n} (рядок ${x.line}) — ${short(x.element, 90)}: ${short(x.problems.join('; '), 240)}${copyMark(x.copy)}`);
  }
  if (unread.length) out.push('', 'Не перевірено, бо немає тексту акта:', ...unread.map((x) => `• рядок ${x.line} — ${x.instruction}: ${x.noText}`));
  // Зміни до невизначеного акта — один раз, у рядку «Акт не визначено» нижче.
  const byHand = other.filter((x) => !/^акт не визначено:/u.test(x.problems[0] || ''));
  if (byHand.length) {
    out.push('', 'До таблиці не увійшли (не розпізнано чи не перевіряється автоматично — допишіть вручну):');
    for (const x of byHand) out.push(`• рядок ${x.line} — ${x.instruction}: ${short(x.problems.join('; ') || x.label, 240)}`);
  }
  for (const u of v.unresolvedActs) {
    out.push('', `Акт не визначено — «${short(u.act, 160)}»: ${u.reason}.${u.candidates.length ? ` Можливо: ${u.candidates.join('; ')}.` : ''} Зміни № ${u.instructions.join(', ')} до таблиці не увійшли.`);
  }
  const fut = v.acts.filter((a) => a.future.some((f) => f.changed || f.missing));
  if (fut.length) {
    out.push('', 'Увага: майбутні редакції змінюють положення з цієї таблиці:');
    for (const a of fut) out.push(`• ${a.nreg}: ${a.future.filter((f) => f.changed || f.missing).map((f) => `${f.edition} — ${[f.changed ? `змінюються положень: ${f.changed}` : '', f.missing ? `немає положень: ${f.missing}` : ''].filter(Boolean).join(', ')}`).join('; ')}. Якщо зміни набирають чинності пізніше, складіть таблицю на дату набрання чинності (параметр date).`);
  }
  const futErr = v.acts.flatMap((a) => a.future.filter((f) => f.error).map((f) => `${a.nreg}, ${f.edition}: ${f.error}`));
  if (futErr.length || v.acts.some((a) => a.moreFuture)) {
    out.push('', `Майбутні редакції, які не перевірено: ${[...futErr, ...v.acts.filter((a) => a.moreFuture).map((a) => `${a.nreg}: є ще пізніші редакції — дивіться get_act_card`)].join('; ')}.`);
  }
  if (v.acts.some((a) => a.skipped)) out.push(...unreadTail(v.acts, { done: 'опрацьовано', tool: 'make_comparison_table', said: out.slice(v.copies ? 1 : 0).join('\n'), outage: v.outage }));
  out.push(
    '',
    `Ліва колонка — офіційний текст зазначеної редакції; права — той самий текст після змін, які сервер застосував. Змінені слова виділено жирним, незмінені абзаци замінено «…»; «${NOT_PRESENT}» — нове положення, «${EXCLUDED}» — виключене. Зміст і формулювання змін сервер не оцінює.`,
    'Подайте таблицю людині без змін; рядки «Не складено автоматично» людина заповнює сама. Таблицю можна скопіювати з чату у Word.',
  );
  return out.join('\n');
}
