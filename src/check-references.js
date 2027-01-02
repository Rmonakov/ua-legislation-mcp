// Інструмент check_references (етап 0.2б): згадки актів у тексті → nreg → статус, назва, елемент, посилання на редакцію.
// Розпізнавання — references.js (без мережі); nreg — з локального переліку документів (IndexStore);
// статус, назва й текст — через RadaClient (паузи, ліміти, кеш). Неперевірене прямо позначається як неперевірене.

import { basisLabel, fmtDate, fmtFutureEdition, isUndeterminedDate, siteLink, statusLabel, summarizeCard, todayYmd } from './format.js';
import { foldNum, titleKey } from './index-store.js';
import { RadaError, retryInBudget, stopOf } from './rada-client.js';
import { KIND_LABEL, MAX_REFS, findReferences, stems } from './references.js';
import { Copies, cardCopy, cardsBy, copiedAct, copiesLine, copyCount, copyMark, copyView, downAdvice, downWhy, editionsLine, fromCopy, fullCopies, staleMark, takeText, withLate } from './saved-copy.js';
import { checkQuote, containsQuote, docTokens, findQuotes, plainTokens, tokenize } from './quotes.js';
import { descendantsOfType, fusedSup, isDottedStub, locate, lostSup, namesNode, nodePath, noteText, parseReference, parseStructure, pickByExactTitle, rangeRefs, unreadRow } from './structure.js';

/** Коди видів документів (довідник typ порталу; перевірено на справжньому typ.txt 24.11.2026). */
export const KIND_TYPES = {
  law: [1], resolution: [2], kmu_order: [6], decree: [3], order: [9], decision: [22],
  code: [21, 124], constitution: [100, 216],
};
/** Статуси, за яких акт діє хоча б частково (довідник stan). */
const ACTIVE = new Set([2, 4, 5, 8, 9]);

const rank = (d) => (d.status === 5 ? 0 : ACTIVE.has(d.status) ? 1 : d.status === 1 ? 3 : 2);

/** Чи підходить видавець із тексту («Кабінету Міністрів України») до видавців документа за довідником organs. */
/** Вид документа за довідником typ: «постанова», «закон»… */
function kindOfDoc(d, dicts) {
  const name = d.types.map((t) => dicts?.types?.get(t)).find(Boolean);
  return name ? name.toLowerCase() : 'інший вид';
}

function issuerMatches(d, issuer, dicts) {
  if (!issuer || !dicts?.organs) return null;
  const want = stems(issuer);
  const contains = (a, b) => {
    if (!b.length || b.length > a.length) return false;
    for (let i = 0; i + b.length <= a.length; i++) if (b.every((x, k) => a[i + k] === x)) return true;
    return false;
  };
  for (const o of d.organs) {
    const name = dicts.organs.get(o.org);
    if (!name) continue;
    const have = stems(name);
    if (contains(want, have) || contains(have, want)) return true;
  }
  return false;
}

function narrow(list, pred) {
  if (list.length <= 1) return list;
  const n = list.filter(pred);
  return n.length ? n : list;
}

function preferActive(list) {
  if (list.length <= 1) return list;
  const best = Math.min(...list.map(rank));
  return list.filter((d) => rank(d) === best);
}

/**
 * Номер у тексті й у базі: точний збіг або скорочений запис без року — «Указ … № 493» = «493/92»,
 * «розпорядження Президента № 156» = «156/92-рп» (дата при цьому має збігтися).
 */
export function sameNum(base, written) {
  const b = foldNum(base);
  const w = foldNum(written);
  if (!b || !w) return false;
  // Дефіс не враховуємо: «1678VII» з PDF — той самий номер, що «1678-VII».
  return b === w || b.replace(/-/g, '') === w.replace(/-/g, '') || (!w.includes('/') && b.startsWith(`${w}/`));
}

// Примітка бази «{Дію пункту 2 зупинено …}» у самого елемента — текст є, але норма не діє: показуємо людині (до 140 знаків).
const SUSPENDED_NOTE = /^\{?\s*(?:Дію|Дія)\s[^}]{0,200}?зупинен/iu;
const noteShown = (text) => {
  const t = String(text).replace(/^\{\s*|\s*\}$/gu, '').replace(/\s+/gu, ' ');
  return t.length > 140 ? `${t.slice(0, 139)}…` : t;
};
function suspensionNote(node) {
  const n = (node?.notes || []).find((x) => SUSPENDED_NOTE.test(noteText(x)));
  return n ? noteShown(n.text) : null;
}

// Що саме зупинено: «Дію частини другої статті 18 зупинено …» → кроки «стаття 18 → частина 2». Назва елемента — до дужки,
// лапок, «в/у частині», «тимчасово», «зупинено» чи « - »: далі уточнення й підстава (а «тимчасово» і «"Прикінцеві …
// положення"» розбір посилання прочитав би як назву затвердженого документа). Не розібрано чи зупинено абзац (діє лише на
// сам абзац, не на всю частину) — null.
const SUSPENDED_WHAT = /^\{?\s*(?:Дію|Дія)\s+(.*?)(?=\s*[(«"„“}]|\s+[ву]\s+частині|\s+тимчасово|\s+(?:при)?зупинен|\s+[-–—]\s)/iu;
function suspensionTarget(text) {
  const m = String(text).replace(/\s+/gu, ' ').match(SUSPENDED_WHAT);
  const parsed = m && parseReference(m[1]);
  if (!parsed?.ok) return null;
  const steps = parsed.steps.filter((s) => s.type !== 'attachment' && s.type !== 'body');
  return steps.length && steps[steps.length - 1].type !== 'subpara' ? steps : null;
}

// Портал ставить примітку про елемент після його останнього рядка, тож розбір чіпляє її до останнього нащадка: «{Дію статті 54
// зупинено …}» після частини другої — при частині. Елемент → примітка, якщо примітка стоїть усередині нього й називає саме його.
const suspendedCache = new WeakMap();
function suspendedNodes(doc) {
  if (suspendedCache.has(doc)) return suspendedCache.get(doc);
  const map = new Map();
  const walk = (x) => {
    for (const note of x.notes || []) {
      const text = noteText(note);
      const steps = SUSPENDED_NOTE.test(text) && suspensionTarget(text);
      if (!steps) continue;
      for (let a = x; a && a.type !== 'body' && a.type !== 'attachment'; a = a.parent) {
        if (!namesNode(steps, a)) continue;
        if (!map.has(a)) map.set(a, noteShown(note.text));
        break;
      }
    }
    for (const c of x.children || []) walk(c);
  };
  walk(doc.root);
  for (const a of doc.attachments || []) walk(a);
  suspendedCache.set(doc, map);
  return map;
}

/**
 * Примітка бази про зупинення дії згаданого елемента (до 140 знаків) або null. Примітка при самому елементі — завжди, хоч би
 * як вона його називала (рішення власника 17.12.2026); інакше — примітка про вищий елемент, що його містить (стаття, частина,
 * пункт). Абзац (вузол, який створює locate) перевіряємо сам, далі — елемент, якому він належить.
 */
export function suspensionOf(doc, node) {
  const own = suspensionNote(node);
  if (own || !doc?.root || !node) return own;
  const map = suspendedNodes(doc);
  for (let x = node; x; x = x.host || x.parent) if (map.has(x)) return map.get(x);
  return null;
}

const reqLabel = (date, num) => [date ? `від ${fmtDate(date)}` : '', num ? `№ ${num}` : ''].filter(Boolean).join(' ');

/**
 * Визначає документ для згадки за реквізитами.
 * twins — розрізняти закони з тією самою назвою (перевірка посилань і змін). prefer — nreg змінюваного закону (наслідки змін): котрий із них, не
 * видно, але серед можливих є він, — знайдено його, з позначкою twin.
 * @returns {{state: 'found'|'ambiguous'|'not_found', doc?, via?, twin?, candidates?, reason?, issues: string[]}}
 */
export function resolveMention(m, index, dicts, { twins = false, prefer = null } = {}) {
  const types = KIND_TYPES[m.kind];
  const typeOk = (d) => !types || !d.types.length || d.types.some((t) => types.includes(t));
  const issuerOk = (d) => issuerMatches(d, m.issuer, dicts) !== false;
  const numOk = (d) => m.num && d.organs.some((o) => sameNum(o.num, m.num));
  const dateOk = (d) => m.date && d.organs.some((o) => o.date === m.date);
  const found = (doc, via) => ({ state: 'found', doc, via, issues: requisiteIssues(m, doc) });
  const many = (list, reason) => ({ state: 'ambiguous', candidates: list.slice(0, 5), reason, issues: [] });

  if (m.codeCandidates) {
    const list = preferActive(m.codeCandidates.map((n) => index.byNreg(n)).filter(Boolean));
    if (list.length === 1) return found(list[0], 'name');
    if (list.length) return many(list, 'кілька кодексів з такою назвою');
    return { state: 'not_found', reason: m.kind === 'resolution' ? 'акт за назвою не знайдено в переліку документів' : 'кодекс не знайдено в переліку документів', issues: [] };
  }
  if (m.minjust) {
    const list = index.byMinjust(m.minjust.num).filter(typeOk);
    if (list.length === 1) return found(list[0], 'minjust');
  }
  if (m.date && m.num) {
    let list = index.byDate(m.date).filter((d) => d.organs.some((o) => o.date === m.date && sameNum(o.num, m.num))).filter(typeOk);
    list = narrow(list, issuerOk);
    if (m.title) list = narrow(list, (d) => titleKey(d.title) === titleKey(m.title));
    if (list.length === 1) return found(list[0], 'requisites');
    if (list.length > 1) return many(list, 'кілька документів з такими датою і номером');
    // Номер без скликання чи року: «Закон … від 04 лютого 2021 року № 1206» — у базі «1206-IX». Дата має збігатися;
    // розбіжність номера піде в зауваження (requisiteIssues).
    const w = foldNum(m.num);
    const loose = (n) => n.replace(/-/g, '');
    const near = (o) => o.date === m.date && (foldNum(o.num).startsWith(`${w}-`) || loose(foldNum(o.num)) === loose(w));
    // «№ 1206» замість «1206-IX»; «1678VII» замість «1678-VII» (дефіс загубився під час копіювання з PDF).
    list = index.byDate(m.date).filter((d) => d.organs.some(near)).filter(typeOk);
    list = narrow(list, issuerOk);
    if (list.length === 1) return found(list[0], 'requisites');
    // Вид у тексті інший, ніж у базі («розпорядженням … № 179», а це постанова 179-2021-п) — знаходимо й кажемо про це.
    list = index.byDate(m.date).filter((d) => d.organs.some((o) => (o.date === m.date && sameNum(o.num, m.num)) || near(o)));
    list = list.filter((d) => issuerMatches(d, m.issuer, dicts) !== false);
    if (list.length === 1) {
      const r = found(list[0], 'requisites');
      r.issues.unshift(`вид акта не збігається: у тексті — ${KIND_LABEL[m.kind]?.toLowerCase() || m.kind}, у базі — ${kindOfDoc(list[0], dicts)}`);
      return r;
    }
  }
  if (m.title) {
    let list = index.byTitle(m.title).filter(typeOk);
    list = narrow(list, issuerOk);
    if (m.date) list = narrow(list, dateOk);
    if (m.num) list = narrow(list, numOk);
    if (twins && m.kind === 'law' && !m.date && !m.num && list.length > 1) {
      const { doc, among, laws, reason } = sameTitleLaw(list, m.gazette);
      const own = doc?.nreg === prefer ? null : among.find((d) => d.nreg === prefer && d.status !== 1);
      if (own) return { ...found(own, 'title'), twin: true };
      return doc ? found(doc, 'title') : many(laws, reason);
    }
    list = preferActive(list);
    if (list.length === 1) return found(list[0], 'title');
    if (list.length > 1) return many(list, 'кілька документів з такою назвою');
  }
  if (m.num) {
    // Лише точний номер і, якщо видавця названо, — лише цього видавця (номер «179» мають сотні документів).
    let list = index.byNumber(m.num).filter(typeOk).filter(issuerOk);
    if (m.date) list = narrow(list, dateOk);
    if (list.length === 1) return found(list[0], 'number');
    if (list.length > 1 && !m.date) return many(list, 'кілька документів з таким номером; уточніть дату');
  }
  if (m.date && (m.kind === 'law' || m.issuer)) {
    let list = index.byDate(m.date).filter(typeOk);
    if (m.issuer) list = list.filter((d) => issuerMatches(d, m.issuer, dicts) === true);
    if (list.length === 1) return found(list[0], 'date');
  }
  const what = [m.date || m.num ? `за реквізитами (${reqLabel(m.date, m.num)})` : '', m.title ? 'за назвою' : ''].filter(Boolean).join(' і ');
  return { state: 'not_found', reason: `${what || 'за наведеними даними'} документ не знайдено`, issues: [] };
}

/**
 * Кілька законів з тією самою назвою («Про …» 2001 року і новий, 2023-го, ухвалений йому на заміну) → {doc} або {laws, reason}: з тексту не
 * видно, котрий; among — усі, яких рік не відкидає. Рік «Відомостей Верховної Ради» — рік опублікування: закон того самого чи попереднього року,
 * інакше (нова редакція старого закону) — єдиний, ухвалений до того. Без року — єдиний, що діє (хоча б частково); є ще один такий чи такий, що ще
 * не набрав чинності, — сервер не вгадує. Чинний цілком переважує того, що втратив чинність, крім окремих положень.
 */
function sameTitleLaw(list, year) {
  const adopted = (d) => Math.min(...d.organs.map((o) => Number(String(o.date).slice(0, 4))).filter(Boolean));
  if (year) {
    const before = list.filter((d) => adopted(d) <= year);
    const near = before.filter((d) => adopted(d) >= year - 1);
    const picked = near.length ? near : before;
    if (picked.length === 1) return { doc: picked[0], among: picked };
    // Кілька могли бути опубліковані того року: вибираємо лише з них.
    if (picked.length) list = picked;
  }
  const best = preferActive(list);
  const early = year && list.every((d) => adopted(d) > year); // рік раніший за всі закони — жоден не підходить
  const also = rank(best[0]) <= 1 ? list.filter((d) => [2, 4, 6, 8].includes(d.status)) : [];
  const laws = (early ? [...list] : [...new Set([...best, ...also])]).sort((a, b) => adopted(a) - adopted(b));
  if (laws.length === 1) return { doc: laws[0], among: list };
  const name = (d) => `${reqLabel(String(d.organs[0]?.date || ''), d.organs[0]?.num)} (${statusLabel(d.status).toLowerCase()})`;
  const count = laws.length === 2 ? 'два' : String(laws.length);
  const why = year ? `; за роком «Відомостей Верховної Ради» (${year}) котрий із них, не видно` : '';
  return { laws, among: list, reason: `законів із такою назвою ${count}: ${laws.slice(0, 3).map(name).join(laws.length === 2 ? ' і ' : ', ')}${laws.length > 3 ? ` та ще ${laws.length - 3}` : ''}${why}. Допишіть дату й номер закону` };
}

/** Розбіжності реквізитів у тексті з переліком документів. */
function requisiteIssues(m, d) {
  const issues = [];
  if (m.codeCandidates) return issues;
  const org = d.organs.find((o) => m.num && sameNum(o.num, m.num)) || d.organs.find((o) => m.date && o.date === m.date) || d.organs[0];
  const badDate = m.date && !d.organs.some((o) => o.date === m.date);
  const badNum = m.num && !d.organs.some((o) => sameNum(o.num, m.num));
  if ((badDate || badNum) && org) {
    issues.push(`реквізити не збігаються: у тексті ${reqLabel(m.date, m.num)}, у базі ${reqLabel(org.date, org.num)}`);
  }
  if (m.minjust) {
    const p = d.minjust.split(':');
    const date = p[1] || '';
    const num = p.slice(2).join(':');
    if (!num) issues.push('у базі немає відомостей про державну реєстрацію в Мін\'юсті');
    else if (foldNum(num) !== foldNum(m.minjust.num) || (m.minjust.date && m.minjust.date !== date)) {
      issues.push(`реєстрація в Мін'юсті не збігається: у тексті ${reqLabel(m.minjust.date, m.minjust.num)}, у базі ${reqLabel(date, num)}`);
    }
  }
  return issues;
}

/** Редакція, чинна на дату: остання з визначеною датою, не пізніша за дату. */
export function editionAt(editions, date) {
  let best = null;
  for (const e of editions) if (!isUndeterminedDate(e.date) && e.date <= date) best = e.date;
  return best;
}

/**
 * Визначає документи для всіх згадок: власні реквізити, «зазначений …» (попередня згадка того самого виду),
 * скорочення «(далі – Закон № 771)» (згадка, після якої його визначено). Згадка з unsure — акта не видно з самого тексту.
 * twins, prefer — закони з тією самою назвою (resolveMention). Наслідки змін шукають в інших актах згадки змінюваного закону (prefer): згадку лише
 * за назвою не відкидаємо, інакше посилання мовчки зникло б, а позначаємо twin — і «зазначений Закон», і скорочення після неї.
 * @returns {Array<{m, r}>}
 */
export function resolveAll(mentions, index, dicts, { twins = false, prefer = null } = {}) {
  const rows = [];
  const lastByKind = {};
  const byMention = new Map();
  for (const m of mentions) {
    let r;
    if (m.unsure) r = { state: 'not_found', reason: m.unsure, issues: [] };
    else if (m.aliasOf) {
      const t = byMention.get(m.aliasOf);
      r = t?.state === 'found'
        ? { state: 'found', doc: t.doc, via: 'alias', issues: [], ...(t.twin && { twin: true }) }
        : { state: 'not_found', reason: `не вдалося визначити акт, скорочено названий «${m.aliasName}»${t?.reason ? ` (${t.reason})` : ''}`, issues: [] };
    } else if (m.anaphor) {
      const prev = lastByKind[m.kind];
      r = prev?.state === 'found'
        ? { state: 'found', doc: prev.doc, via: 'context', issues: [], ...(prev.twin && { twin: true }) }
        : { state: 'not_found', reason: `не вдалося визначити, на який акт вказує «зазначений»${prev?.reason ? ` (${prev.reason})` : ''}`, issues: [] };
    } else {
      r = resolveMention(m, index, dicts, { twins, prefer });
    }
    // «Зазначений Закон» — останній названий, навіть якщо котрий він, не видно: елемента іншого закону не перевіряємо.
    if ((r.state === 'found' || (twins && r.state === 'ambiguous')) && !m.anaphor && !m.aliasOf) lastByKind[m.kind] = r;
    byMention.set(m, r);
    rows.push({ m, r });
  }
  return rows;
}

// Без лапок перед «Про»: у лапках — назва іншого закону про зміни, а не самого проєкту. Закон (чи його стаття) — одразу після «до»: далі може
// бути вже преамбула («Відповідно до статті 2 Закону …»), бо рядки зшито, або закон, названий не як змінюваний («у зв’язку з прийняттям …»).
const OWN_TITLE = /(?<!\p{L}|[«„“"]\s?)(?:Про\s+внесення\s+змін[иу]?|ПРО\s+ВНЕСЕННЯ\s+ЗМІН[ИУ]?)\s+(?:до|ДО)\s+$/u;

/**
 * Назва самого проєкту — «Про внесення змін до Закону України «…»» — року «Відомостей» не має, а законів із такою назвою кілька (#229). Закон той
 * самий, що далі в тексті, якщо перша згадка його назви після неї має рік, дату чи номер і всі такі згадки — про один закон. Інакше —
 * «законів із такою назвою два», як і було.
 */
function resolveOwnTitle(rows, text) {
  const bare = (m) => !m.date && !m.num && !m.gazette;
  const plain = (row, title) => row.m.kind === 'law' && !row.m.aliasOf && !row.m.anaphor && row.m.title && titleKey(row.m.title) === titleKey(title);
  rows.forEach((row, k) => {
    const { m, r } = row;
    if (r.state !== 'ambiguous' || !m.title || !plain(row, m.title) || !bare(m) || !OWN_TITLE.test(text.slice(Math.max(0, m.start - 60), m.start))) return;
    const same = rows.slice(k + 1).filter((x) => plain(x, m.title));
    if (!same.length || bare(same[0].m)) return;
    const known = same.filter((x) => !bare(x.m));
    const [{ r: first }] = known;
    if (known.every((x) => x.r.state === 'found' && x.r.doc.nreg === first.doc?.nreg)) row.r = { state: 'found', doc: first.doc, via: 'title', issues: [] };
  });
  return rows;
}

const titleNote = (written, official) => {
  if (!written) return null;
  return titleKey(written) === titleKey(official) ? { same: true } : { same: false, official };
};

// mark — «за збереженим текстом від …», коли текст останнього акта старий (copyMark).
const ofList = (mark) => `у реченні названо кілька актів, а в останньому дослівно такого тексту немає${mark} — звірте з іншими`;
const ofListNear = (mark) => `у реченні названо кілька актів, а в останньому є лише схожий текст${mark} — звірте з ним і з іншими`;
const cutTailReason = (r) => `${{ exact: 'цей текст стоїть', forms: 'цей текст в інших формах слів стоїть' }[r.status] || `схожий текст («${short(r.diff.official, 200)}») стоїть`} одразу після названого елемента, а чий він, не видно: перед ним — примітка про виключений пункт. Перевірте, чи це абзац цього елемента${r.status === 'diff' ? NO_OLD : ''}`;
const NO_OLD = '; попередніх редакцій не переглянуто';

/**
 * Елемента немає, а з маленькою цифрою номера він є («статті 4» — 4¹, «статті 312» — 31²): PDF таку цифру відриває чи зливає з номером. Не
 * «немає», але й не «є»: {label, error} — що перевірити, або null.
 */
function lostSupNote(doc, ref, { title, digits = [], error }) {
  const lost = lostSup(doc, ref, { title, digits, absentOnly: true });
  if (!lost) return null;
  const torn = lost.byDigits.map((d) => `«${d}»`).join(', ');
  const why = torn ? `біля посилання в тексті окремо стоїть ${torn} — схоже, це маленька цифра номера` : 'схоже, у тексті загублено маленьку цифру номера або її злито з номером';
  return { label: lost.label, error: `Можливо, ${lost.label}: ${why}. За номером, як його написано, — ${error.charAt(0).toLowerCase()}${error.slice(1)}${lost.rest ? ` З іншою маленькою цифрою такий елемент є ще тут: ${lost.rest}.` : ''} Звірте з оригіналом документа` };
}

const LAW_KINDS = ['law', 'code', 'constitution'];
const DIVISIONS = { book: 'книги', section: 'розділи', subsection: 'підрозділи', chapter: 'глави', paragraph: 'параграфи' };

/**
 * Акта з такою датою й номером немає, а за датою знайдено інший: чого в ньому немає, може бути в потрібному → {unclear, error} або null.
 * Реквізити — там, де введено скорочення «(далі – Порядок)» чи названо «зазначену постанову» (як у resolveAll).
 */
function otherAct({ m, r }, rows) {
  const k = rows.findIndex((x) => x.m === m);
  const named = m.aliasOf ? rows.find((x) => x.m === m.aliasOf)
    : m.anaphor ? rows.slice(0, k).findLast((x) => x.m.kind === m.kind && x.r.state === 'found' && !x.m.aliasOf && !x.m.anaphor) : rows[k];
  if (named?.r.via !== 'date' || !named.m.num || r.doc.organs.some((o) => sameNum(o.num, named.m.num))) return null;
  return { unclear: 'можливо, це інший акт', error: `Названого в тексті акта (${reqLabel(named.m.date, named.m.num)}) у базі не знайдено, а за датою знайдено № ${(r.doc.organs.find((o) => o.date === named.m.date) || r.doc.organs[0])?.num} — у ньому такого елемента немає, але, можливо, це інший акт. Звірте номер і дату акта.` };
}

/**
 * Елемента немає, але з тексту не видно, що саме чи в якому акті шукати, тож «немає» було б неправдою → {unclear: коротко, error}, інакше null:
 * - «частиною другою Закону …» — не названо статті (у законі зі статтями частини й пункти — у них);
 * - «пункт 3 розділу II Закону», а в розділі II закону, скорочено названого «Закон», самі статті (або розділів у ньому немає зовсім), і в тексті
 *   вище названо й інші закони: можливо, мова про інший. Є такі самі елементи з іншими номерами — помилка в номері, тобто «немає».
 * - «пункт 7 Порядку …, затвердженого постановою від … № 2299», а за датою знайдено лише постанову № 21: можливо, це інший акт.
 */
function unclearRef(doc, row, ref, loc, rows) {
  const { m, r } = row;
  const other = otherAct(row, rows);
  if (other) return other;
  if (!LAW_KINDS.includes(m.kind)) return null;
  const { ok, steps } = parseReference(ref);
  if (!ok || steps.some((s) => ['article', 'attachment', 'body', 'note'].includes(s.type))) return null;
  if (!steps.some((s) => s.type in DIVISIONS)) {
    return descendantsOfType(doc.root, 'article').length
      ? { unclear: 'не названо статті', error: 'Не названо статті (чи розділу), у якій шукати: частини, пункти й абзаци тут — у статтях. Допишіть номер статті або звірте вручну.' }
      : null;
  }
  if (!(m.anaphor || (m.aliasOf && !/[\s\d]/u.test(m.aliasName))) || !loc.at) return null;
  const next = steps[loc.at.type === 'body' ? 0 : steps.findIndex((s) => s.type === loc.at.type) + 1];
  if (!next || !descendantsOfType(loc.at, 'article').length || descendantsOfType(loc.at, next.type).length) return null;
  // Закон, якого сервер не знайшов у базі, — теж інший закон.
  const others = rows.slice(0, rows.indexOf(row)).some((x) => x.m.kind === m.kind && (x.r.state === 'found' ? x.r.doc.nreg !== r.doc.nreg : !x.m.aliasOf && !x.m.anaphor && !x.m.unsure));
  if (!others) return null;
  const [what, many] = m.kind === 'code' ? ['кодекс', 'кодекси'] : ['закон', 'закони'];
  const unclear = `не вдалося визначити, про який ${what} мова`;
  const there = loc.at.type === 'body' ? `${DIVISIONS[next.type] || 'пункти'} там не виділено` : `у «${nodePath(loc.at)}» там самі статті`;
  const by = m.anaphor ? 'найближчий названий вище —' : `за скороченням «${m.aliasName}» це`;
  return { unclear, error: `Не вдалося визначити, про який ${what} мова: ${by} «${r.doc.title}», але ${there}, а вище в тексті названо й інші ${many}. Звірте, чи не про них мова.` };
}

/** Скільки текстів за виклик завантажувати лише заради назви затвердженого документа. */
const NAME_REQUESTS = 2;

/**
 * Документ згадано цілком, без елемента («Порядку передачі …, затвердженого постановою …»): row.documents — офіційні назви документів,
 * які має на увазі згадка. Лише точна назва в будь-якому відмінку; не збіглася — нічого не кажемо: елемента немає, перевіряти нічого.
 */
function nameDocuments(rows, doc) {
  for (const row of rows) {
    const pick = (names) => (names || []).map((name) => pickByExactTitle(doc.attachments, name)).filter(Boolean);
    const one = pick(row.m.approvedFull)[0];
    const docs = one && row.m.approvedDocs.length < 2 ? [one] : pick(row.m.approvedDocs);
    if (!docs.length && one) docs.push(one);
    if (docs.length) row.documents = docs.map((x) => x.titleText || x.heading);
  }
}

/**
 * Головна функція.
 * @param {object} p
 * @param {string} p.text — текст проєкту чи висновку
 * @param {string|null} p.date — РРРРММДД, на яку перевіряти (типово — поточні редакції)
 * @param {RadaClient} p.client
 * @param {IndexStore} p.index — уже завантажений
 * @param {object|null} p.dicts — довідники (typ, organs)
 * @param {number} p.budgetMs — скільки часу можна чекати на нові запити до порталу
 * @param {boolean|null} [p.mayOverrun] — для check_project, де ліміт часу спільний з іншими перевірками: чи може перший новий документ вийти за нього
 * @param {(done:number,total:number,message:string)=>void} [p.onProgress]
 * @param {Copies} [p.copies] — збої порталу в цьому виклику (saved-copy.js); для check_project — спільні з іншими перевірками
 */
export async function checkReferences({ text, date = null, client, index, dicts = null, budgetMs = 40000, mayOverrun = null, copies = new Copies({ listed: !date }), onProgress = () => {}, now = () => Date.now() }) {
  const started = now();
  // Лише для перевірки посилань: додатки в ланцюжку елементів і Регламент КМУ за назвою (розбір змін їх читає по-своєму).
  const found = findReferences(text, { codes: index.codes(), annexes: true, regulation: true, unsure: true });
  const rows = resolveOwnTitle(resolveAll(found.mentions, index, dicts, { twins: true }), found.text);

  // Цитати норм: до якої згадки належить кожна (етап 0.2д). Без згадки чи з невизначеним актом — «не перевірено».
  const rowOf = new Map(rows.map((row) => [row.m, row]));
  const quotes = findQuotes(found.text, found.mentions, found.lineAt);
  const quotesOf = new Map();
  for (const q of quotes) {
    if (!q.mention) {
      q.result = { status: 'not_checked', reason: q.reason };
      continue;
    }
    q.row = rowOf.get(q.mention);
    if (q.row?.r.state !== 'found') {
      q.result = { status: 'not_checked', reason: 'не вдалося визначити акт' };
      continue;
    }
    if (!quotesOf.has(q.row)) quotesOf.set(q.row, []);
    quotesOf.get(q.row).push(q);
  }

  // Акти для перевірки: картка (статус, назва, редакції) і — якщо згадано елементи чи цитовано текст — текст редакції.
  const acts = new Map();
  for (const row of rows) {
    if (row.r.state !== 'found') continue;
    const nreg = row.r.doc.nreg;
    if (!acts.has(nreg)) acts.set(nreg, { nreg, doc: row.r.doc, rows: [], needsText: false });
    const a = acts.get(nreg);
    a.rows.push(row);
    // Елементи, які однаково не шукаємо (неоднозначний номер, елемент додатка), тексту редакції не потребують — зайвий запит.
    if ((row.m.elements.length && !row.m.elementsUncertain) || quotesOf.has(row)) a.needsText = true;
  }
  const editionOf = (card) => {
    const s = summarizeCard(card);
    return date ? editionAt(s.editions, date) : s.currentEdition;
  };
  const isCached = (a) => {
    const card = client.peekCard(a.nreg);
    return Boolean(card) && (!a.needsText || client.hasText(a.nreg, editionOf(card)));
  };
  const order = [...acts.values()].map((a) => ({ a, cached: isCached(a) }));
  order.sort((x, y) => Number(y.cached) - Number(x.cached));

  let stopReason = null;
  let done = 0;
  let fetched = 0;
  // Скільки запитів до порталу потрібно акту: картка і, якщо згадано елементи, текст редакції.
  const need = (a) => (client.peekCard(a.nreg) ? 0 : 1) + (a.needsText ? 1 : 0);
  // Бюджет перевіряється з урахуванням того, скільки ще чекати порталу: акт, що не встигне, — у наступний виклик
  // (перший акт виклику — завжди, щоб повторні виклики просувалися навіть при довгій черзі).
  // Портал промовчав 20 секунд — нових запитів у цьому виклику вже не робимо: як і раніше, після тайм-ауту.
  const overBudget = (a) => Boolean(copies.slow) || now() - started + (client.estimateWaitMs?.(need(a)) ?? 0) > budgetMs;
  // Повтор після помилки порталу (500, 502–504) — теж лише в межах бюджету; не вміщається — «не вдалося перевірити».
  const mayRetry = retryInBudget({ client, started, budgetMs, now });
  for (const { a, cached: inCache, late } of withLate(order, acts.values(), copies)) {
    onProgress(done, order.length, `Перевірка: ${a.doc.title.slice(0, 80)}`);
    // Портал не відповідає — картка зі збереженої копії теж не потребує запиту.
    // Після відмови старий збережений текст свіжим не замінити — він теж уже без запиту.
    const cached = inCache || (stopReason && isCached(a)) || fromCopy(client, a.nreg, copies, () => overBudget(a), a.needsText ? editionOf : null);
    if (!cached && (stopReason || late || ((fetched > 0 || mayOverrun === false) && overBudget(a)))) {
      a.skipped = stopReason || copies.refused?.message || 'time'; // після відмови порталу повторний виклик нічого не дасть
      continue;
    }
    if (!cached) fetched++;
    try {
      const card = await client.getCard(a.nreg, { mayRetry: mayRetry(a.needsText ? 1 : 0), copies, edition: a.needsText ? editionOf : null });
      const s = summarizeCard(card);
      a.summary = s;
      a.edition = date ? editionAt(s.editions, date) : s.currentEdition;
      if (date && !a.edition) a.noEditionAtDate = true;
      if (a.needsText && a.edition) {
        const actText = takeText(s, await client.getText(a.nreg, a.edition, { mayRetry: mayRetry(), copies }));
        if (s.copy?.text?.stop) stopReason = s.copy.text.stop.message;
        const doc = parseStructure(actText);
        nameDocuments(a.rows, doc);
        for (const row of a.rows) {
          // «пункту 3 1 § 33» — номер неоднозначний (розірваний надрядковий?): не перевіряємо, щоб не показати «є» для не того пункту.
          if (row.m.elementsUncertain) continue;
          // «Порядку … Стратегії та Плану …, затвердженого …» — одна назва, якщо документ із такою повною назвою є.
          const title = row.m.elementsDocFull && pickByExactTitle(doc.attachments, row.m.elementsDocFull) ? row.m.elementsDocFull : row.m.elementsDoc;
          // «Пункту 5 Порядку … та Положення …, затвердженого …»: акт напевно затвердив лише Положення. Порядку з такою назвою в ньому
          // немає — елемент не звідси, і «є» чи «немає» було б про інший документ.
          if (row.m.elementsDocUnsure && !pickByExactTitle(doc.attachments, title)) {
            const error = `серед документів, які затвердив цей акт, документа з точно такою назвою — «${title}» — не знайдено; звірте, чи цим актом його затверджено`;
            row.elements = row.m.elements.map((ref) => ({ ref, found: false, error, unverifiable: true }));
            continue;
          }
          // «Підпунктів «а» – «в»»: які літери між ними, знає лише перелік самого акта (#271).
          const asked = row.m.elements.flatMap((ref) => rangeRefs(doc, ref, { title }));
          if (asked.length > MAX_REFS) row.m.elementsMore = (row.m.elementsMore || 0) + asked.splice(MAX_REFS).length;
          row.m.elements = asked.map((x) => x.ref);
          row.elements = asked.map(({ ref, error: gap }) => {
            if (gap) return { ref, found: false, error: gap, unverifiable: true };
            const loc = locate(doc, ref, { title });
            // «14.1.167. виключено;» — рядок лишився, а підпункту немає; немає і його «абзацу першого».
            const stub = loc.found && (loc.node.type === 'subpara' ? loc.node.parent : loc.node);
            if (stub && stub.dotted && isDottedStub(stub)) {
              const other = otherAct(row, rows);
              return { ref, found: false, error: `${nodePath(stub).split(' → ').pop()} виключено — у тексті акта на його місці «${stub.own[0].text.trim()}»`, ...(other && { unverifiable: true, ...other }) };
            }
            // countNote (count) — в елементі є виключені абзаци чи рядки пунктів, тож лічба непевна: «є» — із застереженням, а «немає» не доведено.
            // inDoc — документ, вибраний серед кількох затверджених: людина бачить, у якому з них знайдено елемент.
            // fusedSup — «статті 312» знайдено за злитим записом бази («Стаття 312.» — це 31²): Word і PDF теж зливають цифри, тож «є», але сказано, яка це стаття.
            // lostSup — «немає», а з загубленою маленькою цифрою номера є: «перевірте», а не «немає».
            const lost = !loc.found && !loc.unverifiable && !loc.ambiguous ? lostSupNote(doc, ref, { title, digits: row.m.elementsDigits, error: loc.error }) : null;
            if (lost) return { ref, found: false, error: lost.error, unverifiable: true, lostSup: lost.label };
            // Стаття без слова «Стаття» є, але поруч стоїть відірвана цифра, і стаття з нею теж є («2.» і «21.», тобто 2¹): котра — не видно.
            // Так само, коли цифра стоїть між двома посиланнями («пункту 1 та 1 абзацом першим пункту 2», а в акті є й пункт 1¹).
            const near = loc.found && (loc.bare || row.m.elementsStray) && row.m.elementsDigits?.length ? lostSup(doc, ref, { title, digits: row.m.elementsDigits }) : null;
            if (near?.byDigits.length) {
              const error = `Біля посилання в тексті окремо стоїть ${near.byDigits.map((d) => `«${d}»`).join(', ')} — схоже, це маленька цифра номера, а в акті є й ${near.label}.`;
              return { ref, found: false, error, unverifiable: true, lostSup: near.label, lostSupBoth: true };
            }
            const unclear = !loc.found && !loc.unverifiable && !loc.ambiguous ? unclearRef(doc, row, ref, loc, rows) : null;
            if (unclear) return { ref, found: false, unverifiable: true, ...unclear };
            // «Немає», а рядок із цим номером у тексті є: розбір його лише не виділив — «не вдалося прочитати».
            const unread = loc.found ? null : unreadRow(doc, ref, { title });
            if (unread) return { ref, found: false, error: unread, unverifiable: true };
            return loc.found
              ? { ref, found: true, path: loc.path, eId: loc.eId, text: loc.text, ...(loc.cutTail && { cutTail: loc.cutTail.text }), suspended: suspensionOf(doc, loc.node), countNote: loc.countNote || null, count: loc.count || null, ...(loc.inDoc && { inDoc: loc.inDoc }), ...(fusedSup(ref, loc.node) && { fusedSup: fusedSup(ref, loc.node) }), ...(loc.bare && { bareArticle: loc.bare }) }
              : { ref, found: false, error: loc.countNote || loc.error, unverifiable: !!(loc.unverifiable || loc.ambiguous), ...(loc.noArticles && { noArticles: loc.noArticles }) };
          });
        }
        let toks = null;
        for (const row of a.rows) {
          for (const q of quotesOf.get(row) || []) {
            q.act = a;
            const actOnly = !row.m.elements.length;
            const targets = (row.elements || []).filter((e) => e.found).flatMap((e) => [e.text, e.count?.altText].filter(Boolean).map((t) => ({ label: e.path, toks: tokenize(t) })));
            q.targetLabels = targets.map((t) => t.label);
            if (!actOnly && !targets.length) {
              const unsure = row.elements?.some((e) => e.unverifiable);
              q.result = { status: 'not_checked', reason: /номер/u.test(row.m.elementsUncertain || '') ? 'номер згаданого елемента неоднозначний (див. посилання)' : unsure || row.m.elementsUncertain ? 'згаданий елемент не перевірено (див. посилання)' : 'згаданого елемента в акті немає' };
              continue;
            }
            toks ??= docTokens(doc);
            q.result = checkQuote(q.parts, { targets, docToks: toks, actOnly });
            // Цитата — з рядка за місцем виключеного пункту (#213): чи це абзац названого пункту, не видно, тож ні «дослівно», ні «такого тексту немає».
            const tails = q.result.status === 'exact' ? [] : (row.elements || []).filter((e) => e.found && e.cutTail).map((e) => ({ label: e.path, toks: tokenize(`${e.text}\n${e.cutTail}`) }));
            const wide = tails.length ? checkQuote(q.parts, { targets: tails, docToks: toks, actOnly }) : null;
            if (wide && ['exact', 'forms', 'diff'].includes(wide.status) && wide.status !== q.result.status) q.result = { status: 'not_checked', reason: cutTailReason(wide) };
            // «Частини шостої статті 8 Закону … та Порядку …, встановлено, що «…»»: цитата, найімовірніше, зі статті, названої перед Порядком, а
            // порядки часто переказують закон. Схожий текст у Порядку — не доказ, що цитата неточна, але його показуємо.
            if (q.ofList === 'element' && q.result.status === 'diff') q.result = { status: 'not_checked', reason: ofListNear(copyMark(a.summary.copy)) + NO_OLD, diff: q.result.diff };
            else if (q.ofList === 'element' && q.result.status === 'absent') q.result = { status: 'not_checked', reason: ofList(copyMark(a.summary.copy)) + NO_OLD };
          }
        }
      }
    } catch (err) {
      a.error = err instanceof RadaError ? err.message : String(err?.message || err);
      a.conflict = err?.conflict || null; // збережена копія застаріла: у звіті — новіша редакція чи статус, а не те, що знає перелік
      if (stopOf(err)) stopReason = stopOf(err).message;
    }
    done++;
    // Відмова — після того, як на якийсь акт не вистачило часу: чекати порталу марно, тож беремо такий акт зі збереженого, а немає його — причина та сама.
    if (stopReason ?? copies.refused) for (const x of acts.values()) if (x.skipped === 'time') order.push({ a: Object.assign(x, { skipped: null }), cached: false });
  }
  // Цитата не збіглася з поточною редакцією — чи не з попередньої вона (до двох попередніх редакцій, у межах ліміту часу).
  const oldTexts = new Map();
  for (const q of quotes) {
    if (!q.result?.needOld) continue;
    const a = q.act;
    if (a.summary.copy?.listed) q.result.oldError = 'картки акта сервер не отримав, тож попередніх редакцій не знає';
    const prev = a.summary.editions.filter((e) => !isUndeterminedDate(e.date) && e.date < a.edition).slice(-2).reverse();
    for (const e of prev) {
      const key = `${a.nreg}@${e.date}`;
      if (!oldTexts.has(key)) {
        const over = Boolean(copies.slow) || ((fetched > 0 || mayOverrun !== true) && now() - started + (client.estimateWaitMs?.(1) ?? 0) > budgetMs);
        if (over) copies.late();
        const cached = cardCopy(a.summary.copy) || client.hasText?.(a.nreg, e.date, copies.downTexts); // за копією запиту не буде: є текст у кеші або відмова
        if (!cached && (stopReason || copies.rescued.has(a.nreg) || over)) {
          q.result.oldSkipped = true;
          break;
        }
        if (!cached) fetched++;
        try {
          const got = await client.getText(a.nreg, e.date, { mayRetry: mayRetry(), copies });
          if (got.stale?.stop) stopReason = got.stale.stop.message;
          oldTexts.set(key, { toks: plainTokens(got.text), stale: got.stale });
        } catch (err) {
          const msg = err instanceof RadaError ? err.message : String(err?.message || err);
          // Після відмови (429 — хоч би й лише на тексти), ліміту чи квоти текстів у цьому виклику більше не просимо.
          const stop = err?.kind === 'rate_limited' ? err : stopOf(err);
          if (stop) stopReason = stop.message;
          // Попередню редакцію за карткою змінено: чи був такий текст у ній, сказати не можна — ні «був», ні «немає» (після переліку актів — ofList нижче).
          if (err?.outdated && q.result.status === 'absent' && !q.ofList) q.result = { status: 'not_checked', reason: `у чинній редакції такого тексту немає${copyMark(a.summary.copy)}, а попередньої не звірено. ${msg}` };
          else q.result.oldError = msg;
          break;
        }
      }
      const { toks, stale } = oldTexts.get(key);
      const match = containsQuote(q.parts, toks);
      if (stale) q.result.oldStale = stale;
      if (match) {
        const next = a.summary.editions.find((x) => x.date > e.date);
        q.result = { ...q.result, status: 'old', oldStale: stale, oldEdition: e.date, oldMatch: match, changedIn: next ? { date: next.date, basis: next.basis } : null };
        break;
      }
    }
  }
  // «Викличте ще раз» — лише коли не вистачило часу; після відмови, ліміту чи квоти (зокрема на попередній редакції) кажемо причину.
  if (copies.refused) for (const a of acts.values()) if (a.skipped === 'time') a.skipped = copies.refused.message;
  const stopped = stopReason ?? copies.refused?.message;
  if (stopped) for (const q of quotes) if (q.result?.oldSkipped) Object.assign(q.result, { oldSkipped: false, oldError: stopped });
  // Перелік актів перед цитатою: в останньому (і в його попередніх редакціях) її немає — може бути в іншому, а не «немає в акті».
  for (const q of quotes) {
    if (q.ofList && q.result?.status === 'absent') q.result = { status: 'not_checked', reason: ofList(copyMark(q.act.summary.copy)), oldSkipped: q.result.oldSkipped, oldError: q.result.oldError, oldStale: q.result.oldStale };
  }
  // Цитати актів, які не вдалося перевірити (ліміт часу, помилка порталу, немає редакції на дату).
  for (const q of quotes) {
    if (q.result) continue;
    const a = q.act || acts.get(q.row.r.doc.nreg);
    q.act = a;
    q.result = {
      status: 'not_checked',
      reason: a.skipped === 'time' ? LATE_QUOTE : a.skipped ? String(a.skipped) : a.error ? `не вдалося перевірити: ${a.error}` : a.noEditionAtDate ? 'на дату перевірки акта ще не було' : 'не перевірено',
    };
  }

  // Документи, згадані цілком, — назвати, якщо текст акта заради елементів чи цитат не читали. Наприкінці, з часу, що лишився: з кешу —
  // усі, з порталу — не більше NAME_REQUESTS текстів за виклик (у check_project — жодного: час спільний з іншими перевірками). Не
  // прочиталося — просто не називаємо: назва — підказка, а не результат перевірки.
  const toName = [...acts.values()].filter((a) => a.edition && !a.needsText && !a.error && a.rows.some((row) => row.m.approvedDocs));
  let names = mayOverrun === null && !stopReason ? NAME_REQUESTS : 0;
  for (const a of toName) {
    if (!client.hasText(a.nreg, a.edition)) {
      if (a.summary.copy || !names || copies.slow || now() - started + (client.estimateWaitMs?.(1) ?? 0) > budgetMs) continue;
      names--;
    }
    try {
      const got = await client.getText(a.nreg, a.edition, { mayRetry: mayRetry(), copies });
      if (!got.stale) nameDocuments(a.rows, parseStructure(got.text));
      if (got.stale?.stop) names = 0;
    } catch {
      names = 0;
    }
  }

  onProgress(order.length, order.length, 'Готово');

  return {
    date,
    rows,
    acts,
    quotes,
    selfRefs: found.selfRefs,
    drafts: found.drafts,
    euActs: found.euActs,
    indexDate: index.loadedFrom || null,
    coverage: coverageOf(text),
    outage: copies.state, // портал не відповідає: решту варто перевірити пізніше, а не зараз
  };
}

/**
 * Охоплення: який текст перевірено — рядків, знаків, початок і кінець. Людина бачить, чи асистент передав увесь її текст,
 * а не частину (інакше «✔» стосувалося б лише переданого).
 * Рядки рахуються разом із порожніми, як і їхні номери в довідці й таблиці (lineCounter у references.js): кількість — це номер
 * останнього непорожнього рядка, тож жоден названий номер не більший за неї.
 */
export function coverageOf(text) {
  const all = String(text ?? '').split(/\r\n|\n|\r/).map((l) => l.replace(/\s+/g, ' ').trim());
  while (all.length && !all[all.length - 1]) all.pop();
  const lines = all.filter(Boolean);
  const edge = (s, head) => {
    const w = s.split(' ');
    if (w.length <= 6) return s;
    return head ? `${w.slice(0, 6).join(' ')} …` : `… ${w.slice(-6).join(' ')}`;
  };
  return { lines: all.length, chars: String(text ?? '').replace(/\s+/g, ' ').trim().length, first: lines.length ? edge(lines[0], true) : '', last: lines.length ? edge(lines[lines.length - 1], false) : '' };
}

// ─── Подання результату ────────────────────────────────────────────────────

const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const short = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function rowView(row, acts) {
  const { m, r } = row;
  const a = acts.get(r.doc.nreg);
  const s = a.summary;
  const official = s ? s.title : r.doc.title;
  const fromIndex = !s;
  const status = s ? s.status : { code: r.doc.status, label: statusLabel(r.doc.status) };
  const issues = [...r.issues];
  const mark = copyMark(s?.copy); // порожньо, поки портал відповідає
  const t = m.titleFromCode ? null : titleNote(m.title, official);
  if (t && !t.same) issues.push(`назва інша: в базі «${official}»`);
  if (status.code === 1) issues.push('акт втратив чинність');
  else if (status.code === 6) issues.push('акт не набрав чинності');
  else if (status.code === 3) issues.push('дію акта зупинено');
  let elements = '—';
  if (m.elements.length) {
    if (row.elements) {
      // unverifiable — документа не визначено, його тексту в базі немає чи елемент неоднозначний: не «НЕМАЄ», а «не перевірено».
      // Назва документа — через тире, не в дужках: «є (…)» означає застереження.
      elements = row.elements.map((e) => (e.found ? `${e.ref}: є${e.fusedSup ? ` — це ${e.fusedSup}` : ''}${e.bareArticle ? ` — у тексті це «${e.bareArticle}.», слова «Стаття» немає` : ''}${e.suspended ? ` (примітка бази: «${e.suspended}»)` : ''}${e.countNote ? ` (перевірте${e.count?.kind === 'note' ? '' : ' лічбу'}: ${e.count?.short || 'перед ним є виключені абзаци'})` : ''}${e.inDoc ? ` — у документі «${short(e.inDoc, 120)}»` : ''}${mark}` : e.noArticles || e.unclear ? `${e.ref}: перевірте — ${short(e.noArticles || e.unclear, 160)}` : e.lostSup ? `${e.ref}: перевірте — можливо, ${e.lostSup}` : e.unverifiable ? `${e.ref}: не перевірено` : `${e.ref}: НЕМАЄ${mark}`)).join('; ');
      const low = (s) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;
      for (const e of row.elements) {
        if (!e.found) issues.push(`елемент «${e.ref}» ${e.lostSup ? '— перевірте номер: ' : e.noArticles || e.unclear ? '— перевірте: ' : e.unverifiable ? 'не перевірено: ' : '— '}${low(e.error)}`);
        else if (e.countNote) issues.push(`елемент «${e.ref}» — перевірте${e.count?.kind === 'note' ? '' : ' лічбу'}: ${low(e.countNote)}`);
      }
    } else if (m.elementsUncertain) {
      elements = `${m.elements.join('; ')}: не перевірено`;
      issues.push(`елемент «${m.elements.join('; ')}» не перевірено: ${m.elementsUncertain}`);
    } else if (a.error) elements = `${m.elements.join('; ')}: не вдалося перевірити`;
    else if (a.noEditionAtDate) elements = `${m.elements.join('; ')}: на дату акта ще не було`;
    else elements = `${m.elements.join('; ')}: не перевірено`;
    // Понад 20 елементів в одній згадці («пунктами 1-30») — решту не перевіряли: так і кажемо.
    if (m.elementsMore) {
      elements += `; ще ${m.elementsMore}: не перевірено`;
      issues.push(`елемент «${m.elementsRaw}» — перевірено перші ${m.elements.length} елементів переліку, ще ${m.elementsMore} не перевірено — звірте вручну`);
    }
    // «Пунктом 3 та 4 абзацом другим …»: чи «4» — окремий пункт, з тексту не видно.
    if (m.elementsStrayNote) {
      elements += `; ${m.elementsStrayNote}: не перевірено`;
      issues.push(`${m.elementsStrayNote}: не перевірено — з тексту не видно, чи це окремий номер, чи зайва цифра; звірте вручну`);
    }
  } else if (row.documents) elements = `документ ${row.documents.map((x) => `«${short(x, 120)}»`).join(', ')}`;
  // «П. 2а ст. 5»: статтю перевірено, а «п. 2а» сервер не прочитав — «є» для статті не означає, що є й пункт (#252).
  if (m.elementsUnread) {
    elements = `${elements === '—' ? '' : `${elements}; `}частину посилання не прочитано: «${m.elementsUnread}»`;
    issues.push(`елемент «${[m.elementsUnread, m.elementsRaw].filter(Boolean).join(' ')}» — частину посилання не прочитано: «${m.elementsUnread}», перевірте самі`);
  }
  // «… статті 3 і додатка до Закону»: чи є в акті додаток, сервер у посиланні не перевіряє — так і пишемо, а не мовчимо.
  if (m.elementsAnnex) elements = `${elements === '—' ? '' : `${elements}; `}${m.elementsAnnex}: не перевірено (додатки в посиланнях сервер не шукає)`;
  let edition = '—';
  if (a.edition) edition = `${fmtDate(a.edition)} ${siteLink(r.doc.nreg, a.edition)}`;
  else if (a.noEditionAtDate) {
    edition = 'на цю дату акта ще не було';
    issues.push('на дату перевірки акт ще не було прийнято');
  } else if (a.conflict?.edition && !a.conflict.future) edition = `${fmtDate(a.conflict.edition)} ${siteLink(r.doc.nreg, a.conflict.edition)} (${a.conflict.source})`;
  else if (r.doc.edition && !(a.conflict?.future && r.doc.edition >= a.conflict.edition)) edition = `${fmtDate(r.doc.edition)} ${siteLink(r.doc.nreg, r.doc.edition)} (за переліком документів)`;
  // Усе, що знайдено за карткою чи текстом зі збереженої копії, — з позначкою; розбіжності реквізитів (r.issues) — з переліку документів.
  if (mark) for (let k = r.issues.length; k < issues.length; k++) issues[k] = `${issues[k].replace(/\.$/, '')}${mark}`;
  if (a.error) issues.push(`не вдалося перевірити: ${a.error}`);
  return {
    mention: m.raw,
    line: m.line,
    nreg: r.doc.nreg,
    status: a.conflict?.status ? `${a.conflict.status} (${a.conflict.source})` : `${status.label}${fromIndex ? ' (за переліком документів)' : ''}`,
    requisites: m.codeCandidates ? '—' : r.issues.some((x) => x.startsWith('реквізити') || x.startsWith('реєстрація')) ? 'НЕ ЗБІГАЮТЬСЯ' : m.date || m.num || m.minjust ? 'збігаються' : '—',
    title: m.titleFromCode || !m.title ? '—' : t.same ? 'збігається' : `інша: «${official}»`,
    elements,
    edition,
    via: r.via,
    issues,
    ...(mark && { copy: copyView(s.copy) }),
  };
}

export const QUOTE_LABEL = {
  exact: 'дослівно',
  forms: 'дослівно, крім форм слів',
  diff: 'з відмінностями',
  elsewhere: 'в іншому місці акта',
  old: 'застаріла',
  absent: 'немає в цьому елементі',
  not_checked: 'не перевірено',
};
const QUOTE_COUNT = { ...QUOTE_LABEL, old: 'застарілі' };
const RETRY_OLD = 'попередні редакції в цьому виклику не перевірено — викличте check_references ще раз з тим самим текстом';
const LATE_QUOTE = 'не перевірено в цьому виклику';

function quoteView(q, outage) {
  const r = q.result;
  const a = q.act || null;
  const actOnly = q.mention && !q.mention.elements.length;
  const inEl = q.targetLabels?.length ? `в елементі «${q.targetLabels.join('», «')}»` : 'у названому елементі';
  const notes = [];
  switch (r.status) {
    case 'exact':
      if (actOnly && r.where) notes.push(`дослівно (${r.where})`);
      break;
    case 'forms':
      notes.push(`дослівно, крім форм слів: ${r.forms.map(([x, y]) => `«${x}» → «${y}»`).join('; ')}`);
      if (actOnly && r.where) notes.push(`(${r.where})`);
      break;
    case 'diff':
      notes.push('з відмінностями');
      break;
    case 'elsewhere':
      notes.push(`${inEl} такого тексту немає; ${r.exact ? 'дослівно' : 'з точністю до форм слів'} є: ${r.where} — перевірте номер елемента`);
      break;
    case 'old': {
      const by = r.changedIn ? ` (змінено редакцією від ${fmtDate(r.changedIn.date)}${r.changedIn.basis ? `, підстава — ${basisLabel(r.changedIn.basis)}` : ''})` : '';
      notes.push(`у чинній редакції інакше; у редакції від ${fmtDate(r.oldEdition)} такий текст був (${r.oldMatch === 'forms' ? 'з точністю до форм слів' : 'дослівно'}; шукали в усьому тексті тієї редакції)${by}${staleMark(r.oldStale)}`);
      break;
    }
    case 'absent':
      notes.push(actOnly ? 'в акті такого тексту немає' : `${inEl} такого ${r.short ? 'виразу' : 'тексту'} немає`);
      break;
    default:
      notes.push(`не перевірено — ${outage && r.reason === LATE_QUOTE ? downWhy(outage) : r.reason}`);
  }
  if (['diff', 'absent', 'not_checked'].includes(r.status)) {
    if (r.oldSkipped) notes.push(outage ? `попередніх редакцій не перевірено: ${downAdvice(outage)}` : RETRY_OLD);
    else if (r.oldError) notes.push(`попередню редакцію отримати не вдалося: ${r.oldError.replace(/\.$/, '')}`);
    else if (r.oldStale) notes.push(`попередню редакцію звірено${staleMark(r.oldStale)}`);
  }
  const mark = r.status === 'not_checked' ? '' : copyMark(a?.summary?.copy);
  return {
    line: q.line,
    quote: short(q.inner, 200),
    mention: q.mention ? short(q.mention.raw, 120) : null,
    nreg: a?.nreg || q.row?.r.doc?.nreg || null,
    status: r.status,
    label: `${QUOTE_LABEL[r.status]}${mark}`,
    note: `${notes.join('; ')}${mark}`,
    where: r.where || null,
    diff: r.diff || null,
    edition: a?.edition ? `${fmtDate(a.edition)} ${siteLink(a.nreg, a.edition)}` : null,
    editionDate: a?.edition || null,
    oldSkipped: Boolean(r.oldSkipped),
    short: Boolean(r.short),
    ...(mark && { copy: copyView(a.summary.copy) }),
  };
}

/** Розділ звіту про цитати (форму погодив власник 10.12.2026). */
function quotesText(qs, copies) {
  const out = [''];
  if (!qs.length) {
    out.push('Цитати: у тексті не знайдено цитат норм (тексту в лапках поруч із назвою акта, статті чи пункту). Переказ без лапок сервер не перевіряє.');
    return out;
  }
  const counts = Object.keys(QUOTE_LABEL)
    .map((st) => [st, qs.filter((q) => q.status === st).length])
    .filter(([, n]) => n)
    .map(([st, n]) => `${QUOTE_COUNT[st]} ${n}`);
  out.push(`Цитати: ${qs.length} — ${counts.join(', ')}${copyCount(qs.filter((q) => q.copy).length, copies)}. Переказ без лапок сервер не перевіряє.`);
  // Термін (1–2 слова) в іншій формі — узгодження з реченням: лише в таблиці, не серед тих, що потребують уваги.
  const att = qs.filter((q) => (q.status !== 'exact' && !(q.status === 'forms' && q.short)) || q.oldSkipped);
  if (att.length) {
    out.push('', 'Цитати, що потребують уваги:');
    for (const q of att) {
      const ed = q.editionDate ? `, ред. від ${fmtDate(q.editionDate)}` : '';
      const who = q.mention ? `${q.mention}${q.nreg ? ` (${q.nreg}${ed})` : ''}` : `«${short(q.quote, 100)}»`;
      out.push(`• рядок ${q.line} — ${who}: ${q.note}.`);
      if (q.diff) out.push(`  У тексті: «${q.diff.quote}»`, `  Офіційний: «${q.diff.official}»`);
    }
  }
  out.push('', '| № | Рядок | Цитата | Елемент і акт | Результат | Редакція |', '|---|---|---|---|---|---|');
  qs.slice(0, 100).forEach((q, k) => {
    out.push(`| ${k + 1} | ${q.line} | ${cell(short(q.quote, 60))} | ${cell(q.mention || '—')} | ${cell(q.status === 'exact' && q.where && !q.diff ? `${q.label} (${q.where})` : q.label)} | ${cell(q.edition || '—')} |`);
  });
  if (qs.length > 100) out.push(`… ще ${qs.length - 100} цитат (повний перелік — у structuredContent).`);
  return out;
}

/** Звіт як структура (для structuredContent) і як текст. */
export function reportView(rep) {
  const items = [];
  const unresolved = [];
  for (const row of rep.rows) {
    if (row.r.state === 'found') items.push(rowView(row, rep.acts));
    else unresolved.push({ mention: row.m.raw, line: row.m.line, reason: row.r.reason, candidates: (row.r.candidates || []).map((d) => ({ nreg: d.nreg, title: d.title, status: statusLabel(d.status) })) });
  }
  // Однакові згадки (той самий акт, текст і елементи) — одним рядком із переліком рядків тексту.
  const merged = [];
  const byKey = new Map();
  for (const it of items) {
    const key = `${it.nreg}|${titleKey(it.mention)}|${it.elements}`;
    const prev = byKey.get(key);
    if (prev) prev.lines.push(it.line);
    else {
      const x = { ...it, lines: [it.line] };
      byKey.set(key, x);
      merged.push(x);
    }
  }
  const skipped = [...rep.acts.values()].filter((a) => a.skipped);
  const future = rep.date
    ? []
    : [...rep.acts.values()]
        .filter((a) => a.summary?.futureEditions?.length)
        .map((a) => ({ nreg: a.nreg, title: a.summary.title, editions: a.summary.futureEditions.map(fmtFutureEdition), ...(cardCopy(a.summary.copy) && { copy: copyView(a.summary.copy) }) }));
  const summary = summaryOf(rep, items, unresolved);
  return {
    // Готова довідка — і для програм, що бачать лише дані; першою, щоб не загубилася, коли даних багато.
    summaryText: summaryText(summary),
    date: rep.date,
    ...(rep.outage && { outage: rep.outage }),
    mentions: items.length + unresolved.length,
    acts: rep.acts.size,
    checkedActs: [...rep.acts.values()].filter((a) => a.summary).length,
    items: merged,
    unresolved,
    selfRefs: rep.selfRefs.length,
    drafts: rep.drafts.length,
    euActs: rep.euActs,
    future,
    quotes: (rep.quotes || []).map((q) => quoteView(q, rep.outage)),
    skipped: skipped.map((a) => ({ nreg: a.nreg, title: a.doc.title, reason: a.skipped === 'time' && rep.outage ? 'outage' : a.skipped })),
    indexDate: rep.indexDate ? new Date(rep.indexDate).toISOString().slice(0, 10) : null,
    summary,
  };
}

/**
 * Довідка про перевірку (рішення власника 11.12.2026): що звірено з офіційною базою і що ні — рахує сервер, а не асистент.
 * «✔» — лише коли проблем немає; неперевірене перелічено завжди.
 */
function summaryOf(rep, items, unresolved) {
  const lines = (arr) => [...new Set(arr)].sort((a, b) => a - b);
  const isElementIssue = (x) => x.startsWith('елемент «');
  const actProblems = items.filter((x) => x.issues.some((i) => !isElementIssue(i)));
  const unchecked = items.filter((x) => x.issues.some((i) => i.startsWith('не вдалося перевірити')));
  // Статті й пункти: з тексту редакції (є / немає) або не перевірено (час, помилка, акта на дату ще не було).
  let elTotal = 0;
  const elMissing = [];
  const elUnchecked = [];
  const elSuspended = [];
  const elRecount = []; // знайдені абзаци, перед якими є виключені
  let elNotes = 0; // рядки після «Примітка. …», які можуть бути і частиною статті, і продовженням примітки (#210)
  const elParts = []; // знайдені частини без номерів, серед яких є виключені, і рядки після примітки
  const elLostSup = []; // «немає», а з маленькою цифрою номера є
  const elLostBoth = []; // з них — є і за написаним номером, і з маленькою цифрою
  const elFused = []; // «статті 312» знайдено як 31² (у базі номер злитий)
  const quoted = new Set((rep.quotes || []).filter((q) => q.mention).map((q) => q.mention));
  const paraphrase = [];
  for (const row of rep.rows) {
    if (row.r.state !== 'found') continue;
    for (const part of [row.m.elementsAnnex, row.m.elementsUnread]) {
      if (!part) continue;
      elTotal++;
      elUnchecked.push(row.m.line);
    }
    if (!row.m.elements.length) continue;
    elTotal += row.m.elements.length + (row.m.elementsMore || 0) + (row.m.elementsStrayNote ? 1 : 0);
    if (row.elements) {
      for (const e of row.elements) if (!e.found && !e.unverifiable) elMissing.push(row.m.line);
      for (const e of row.elements) if (e.unverifiable) (e.lostSup ? elLostSup : elUnchecked).push(row.m.line);
      for (const e of row.elements) if (e.lostSupBoth) elLostBoth.push(row.m.line);
      for (const e of row.elements) if (e.suspended) elSuspended.push(row.m.line);
      for (const e of row.elements) if (e.countNote && !['parts', 'note'].includes(e.count?.kind)) elRecount.push(row.m.line);
      for (const e of row.elements) if (e.count?.parts) elParts.push(row.m.line);
      for (const e of row.elements) if (e.count?.kind === 'note') elNotes++;
      for (const e of row.elements) if (e.fusedSup) elFused.push(`«${e.ref}» — ${e.fusedSup} (рядок ${row.m.line})`);
    } else elUnchecked.push(row.m.line);
    if (row.m.elementsMore && row.elements) elUnchecked.push(row.m.line);
    if (row.m.elementsStrayNote && row.elements) elUnchecked.push(row.m.line);
    if (!quoted.has(row.m)) paraphrase.push(row.m.line);
  }
  const qs = (rep.quotes || []).map((q) => ({ line: q.line, status: q.result.status }));
  const qBy = (st) => qs.filter((q) => q.status === st);
  const skippedAll = [...rep.acts.values()].filter((a) => a.skipped);
  const skippedTime = skippedAll.filter((a) => a.skipped === 'time').length;
  const skippedOther = skippedAll.filter((a) => a.skipped !== 'time');
  // Картку не отримано (пропущено, помилка) — статус і назву звірено лише з переліком документів.
  const indexOnly = items.filter((x) => !rep.acts.get(x.nreg)?.summary);
  // Акт визначено через «(далі – …)», а не за реквізитами в самій згадці: якщо автор тексту вживає «Закон» для різних законів,
  // стаття знайдеться й не в тому законі — людина має звірити з контекстом.
  const viaAlias = items.filter((x) => x.via === 'alias');
  // Портал не відповідає: акти, які перевірено за збереженою копією, — і скільки з них згадок, елементів і цитат.
  const copied = [...rep.acts.values()].map((a) => copiedAct(a.summary, a.edition, { cardOnly: a.error, noEdition: a.noEditionAtDate })).filter(Boolean);
  const isCopied = (nreg) => Boolean(rep.acts.get(nreg)?.summary?.copy);
  const copies = copied.length && {
    line: copiesLine(copied, rep.acts.size),
    acts: fullCopies(copied),
    cards: copied.length, // разом із тими, від яких є лише картка
    noNewer: copied.filter((x) => cardCopy(x.copy)).length, // старий лише текст — картка свіжа, і новіші редакції видно
    mentions: items.filter((x) => isCopied(x.nreg)).length,
    elements: rep.rows.filter((row) => row.r.state === 'found' && isCopied(row.r.doc.nreg)).reduce((n, row) => n + (row.elements || []).filter((e) => e.found || !e.unverifiable).length, 0),
    quotes: (rep.quotes || []).filter((q) => q.act?.summary?.copy && q.result.status !== 'not_checked').length,
  };
  // Пари «скорочення → акт» за першою появою; назва — офіційна, а не з тексту. Одне «Закон» для двох актів — дві пари.
  const pairs = new Map();
  for (const { m, r } of rep.rows) {
    if (r.state !== 'found' || r.via !== 'alias') continue;
    const { nreg } = r.doc;
    const key = `${m.aliasName}\n${nreg}`;
    if (!pairs.has(key)) pairs.set(key, { name: m.aliasName, nreg, title: rep.acts.get(nreg)?.summary?.title || r.doc.title, count: 0, lines: [] });
    const p = pairs.get(key);
    p.count++;
    p.lines.push(m.line);
  }
  return {
    checkedOn: todayYmd(),
    ...(copies && { copies }),
    date: rep.date,
    coverage: rep.coverage || null,
    acts: { mentions: items.length, problems: actProblems.length, problemLines: lines(actProblems.map((x) => x.line)), unchecked: unchecked.length, indexOnly: indexOnly.length },
    elements: { total: elTotal, missing: elMissing.length, missingLines: lines(elMissing), unchecked: elUnchecked.length, suspended: elSuspended.length, suspendedLines: lines(elSuspended), recount: elRecount.length, recountLines: lines(elRecount), recountParts: elParts.length, recountPartsLines: lines(elParts), recountNotes: elNotes, lostSup: elLostSup.length, lostSupBoth: elLostBoth.length, lostSupBothLines: lines(elLostBoth), lostSupLines: lines(elLostSup), fusedSup: elFused },
    quotes: {
      total: qs.length,
      exact: qBy('exact').length,
      forms: qBy('forms').length,
      problems: qs.filter((q) => !['exact', 'forms', 'not_checked'].includes(q.status)).length,
      problemLines: lines(qs.filter((q) => !['exact', 'forms', 'not_checked'].includes(q.status)).map((q) => q.line)),
      unchecked: qBy('not_checked').length,
    },
    paraphrase: paraphrase.length,
    unresolved: unresolved.length,
    unresolvedLines: lines(unresolved.map((u) => u.line)),
    eu: (rep.euActs || []).length,
    skippedTime,
    ...(rep.outage && { outage: rep.outage }),
    skippedOther: skippedOther.length,
    skippedReason: skippedOther[0]?.skipped || null,
    selfRefs: rep.selfRefs.length,
    drafts: rep.drafts.length,
    alias: viaAlias.length,
    aliasLines: lines(viaAlias.map((x) => x.line)),
    aliasPairs: [...pairs.values()].map((p) => ({ ...p, lines: lines(p.lines) })),
  };
}

const plural = (n, one, few, many) => {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};
const linesText = (ls) => (ls.length ? ` (рядки ${ls.slice(0, 12).join(', ')}${ls.length > 12 ? ', …' : ''})` : '');
const mentionsWord = (n) => `${n} ${plural(n, 'згадка', 'згадки', 'згадок')}`;

const SHOW_ALIASES = 3;
/** «Закон» → «Про …» (nreg) — 2 згадки (рядки 2, 3); … ; ще 2 скорочення — 5 згадок (рядки 8, 9). */
function aliasPairsText(pairs) {
  const parts = pairs.slice(0, SHOW_ALIASES).map((p) => `«${p.name}» → «${short(p.title, 100)}» (${p.nreg}) — ${mentionsWord(p.count)}${linesText(p.lines)}`);
  const rest = pairs.slice(SHOW_ALIASES);
  if (rest.length) {
    const restLines = [...new Set(rest.flatMap((p) => p.lines))].sort((a, b) => a - b);
    parts.push(`ще ${rest.length} ${plural(rest.length, 'скорочення', 'скорочення', 'скорочень')} — ${mentionsWord(rest.reduce((n, p) => n + p.count, 0))}${linesText(restLines)}`);
  }
  return parts.join('; ');
}

/** Довідка про перевірку — першим блоком відповіді check_references і полем summaryText у даних; асистент подає її людині без змін. */
export function summaryText(sm) {
  // Портал не відповідає: перший рядок — що саме перевірено за копією; «✔» тоді немає, бо чи актуальна копія, не перевірено.
  const cp = sm.copies || {};
  const good = (n) => (n ? '•' : '✔');
  const out = [...(cp.line ? [cp.line] : []), `Довідка про перевірку (офіційна база «Законодавство України», data.rada.gov.ua; ${fmtDate(sm.checkedOn)}${sm.date ? `; редакції, чинні на ${fmtDate(sm.date)}` : ''})`];
  const c = sm.coverage;
  if (c?.lines) out.push(`• Передано на перевірку текст: ${c.lines} ${plural(c.lines, 'рядок', 'рядки', 'рядків')}, ${c.chars} ${plural(c.chars, 'знак', 'знаки', 'знаків')} — від «${c.first}» до «${c.last}». Якщо це не весь текст, решту не перевірено.`);
  const a = sm.acts;
  if (!a.mentions) out.push(sm.unresolved ? '• Акти: розпізнаних згадок немає (нерозпізнані — див. «Не перевірено»).' : '• Акти: згадок актів України з реквізитами чи назвою не знайдено.');
  else if (a.problems) out.push(`⚠ Акти: ${mentionsWord(a.mentions)} — потребують уваги ${a.problems}${linesText(a.problemLines)}: реквізити, назва чи чинність не збігаються з базою або не перевірено${copyCount(cp.mentions, cp)}.`);
  else if (a.indexOnly) out.push(`• Акти: ${mentionsWord(a.mentions)} — розбіжностей не знайдено, але ${a.indexOnly} з них звірено лише з переліком документів, без картки акта (див. «Не перевірено»)${copyCount(cp.mentions, cp)}.`);
  else out.push(`${good(cp.mentions)} Акти: ${mentionsWord(a.mentions)} — реквізити, назви й чинність збігаються з базою${copyCount(cp.mentions, cp)}.`);
  const e = sm.elements;
  if (e.total) {
    if (e.missing) out.push(`⚠ Статті й пункти: ${e.total} — немає в редакції: ${e.missing}${linesText(e.missingLines)}${copyCount(cp.elements, cp)}.`);
    else if (e.unchecked) out.push(`• Статті й пункти: ${e.total} — відсутніх не знайдено, але частину не перевірено (див. «Не перевірено»)${copyCount(cp.elements, cp)}.`);
    else if (e.lostSup) out.push(`• Статті й пункти: ${e.total} — але частину номерів треба перевірити (наступний рядок).`);
    else if (e.recount || e.recountParts) out.push(`• Статті й пункти: ${e.total} — відсутніх не знайдено, але звірте лічбу ${[e.recountParts && 'частин', e.recount && 'абзаців'].filter(Boolean).join(' і ')} (${e.recount && e.recountParts ? 'наступні рядки' : 'наступний рядок'})${copyCount(cp.elements, cp)}.`);
    else out.push(`${good(cp.elements)} Статті й пункти: ${e.total} — є в редакціях${copyCount(cp.elements, cp)}.`);
    if (e.lostSup) {
      const both = e.lostSupBoth || 0;
      const why = [
        e.lostSup > both && 'За написаним номером такого елемента немає, а з маленькою цифрою він є',
        both && `За написаним номером елемент є${e.lostSup > both ? linesText(e.lostSupBothLines) : ''}, але є й такий самий із маленькою цифрою`,
      ].filter(Boolean).join('. ');
      out.push(`⚠ Схоже, загублено маленьку цифру номера (17¹ → «17» чи «171»): ${e.lostSup}${linesText(e.lostSupLines)}. ${why} — перевірте номер за оригіналом документа.`);
    }
    if (e.fusedSup?.length) out.push(`• Номер без маленької цифри, як його пише база: ${e.fusedSup.slice(0, 5).join('; ')}${e.fusedSup.length > 5 ? `; ще ${e.fusedSup.length - 5}` : ''}. Перевірте, чи в документі маленька цифра є: копіювання з Word і PDF її зливає.`);
    if (e.recountParts) out.push(`• Лічба частин може бути іншою: ${e.recountParts}${linesText(e.recountPartsLines)} — ${[e.recountParts > (e.recountNotes || 0) && 'частини цих статей у тексті не пронумеровано, а серед них є виключені', e.recountNotes && 'рядок стоїть після «Примітка. …» і може бути її продовженням'].filter(Boolean).join('; ')}; перевірте, чи це ті частини.`);
    if (e.recount) out.push(`• Лічба абзаців може бути іншою: ${e.recount}${linesText(e.recountLines)} — в елементі є виключені абзаци чи рядки пунктів («1) …») або абзац стоїть після останнього з них чи після примітки про виключений пункт; перевірте, чи це ті абзаци.`);
    // Текст є, але база позначила, що дію елемента зупинено, — цитата може бути дослівною, а норма не діяти.
    if (e.suspended) out.push(`⚠ Дію зупинено (за приміткою бази) — елементів: ${e.suspended}${linesText(e.suspendedLines)}; урахуйте це в тексті.`);
  }
  if (sm.alias) out.push(`• Через скорочену назву («(далі – …)»): ${aliasPairsText(sm.aliasPairs)}. Акт визначено за скороченням, а не за реквізитами в згадці; звірте, чи це той акт.`);
  const q = sm.quotes;
  if (q.total) {
    const parts = [q.exact ? `дослівно ${q.exact}` : '', q.forms ? `дослівно, крім форм слів, ${q.forms} — перевірте пари слів` : '', q.problems ? `не збігаються з офіційним текстом ${q.problems}${linesText(q.problemLines)}` : ''].filter(Boolean);
    const mark = q.problems ? '⚠' : q.forms || q.unchecked ? '•' : good(cp.quotes);
    out.push(`${mark} Цитати: ${q.total}${parts.length ? ` — ${parts.join('; ')}` : ''}${copyCount(cp.quotes, cp)}.`);
  }
  const not = [];
  if (cp.noNewer) not.push(`чи немає новіших редакцій актів, які взято зі збереженої копії: ${cp.noNewer}`);
  if (sm.skippedTime) not.push(sm.outage ? `актів: ${sm.skippedTime} — ${downAdvice(sm.outage)}` : `актів у цьому виклику: ${sm.skippedTime} — викличте check_references ще раз з тим самим текстом`);
  if (sm.skippedOther) not.push(`актів: ${sm.skippedOther} — ${sm.skippedReason}`);
  if (a.unchecked) not.push(`згадок, які не вдалося перевірити: ${a.unchecked}`);
  if (a.indexOnly) not.push(`статус і назву без картки акта (лише за переліком документів): згадок ${a.indexOnly}`);
  if (e.unchecked) not.push(`статей і пунктів у згадках: ${e.unchecked}`);
  if (q.unchecked) not.push(`цитат: ${q.unchecked}`);
  if (sm.unresolved) not.push(`нерозпізнаних згадок: ${sm.unresolved}${linesText(sm.unresolvedLines)}`);
  if (sm.paraphrase) not.push(`посилань на статті й пункти без цитати: ${sm.paraphrase} — зміст переказу сервер не звіряє`);
  if (sm.eu) not.push(`актів ЄС: ${sm.eu}`);
  if (sm.selfRefs) not.push(`посилань на сам документ («цього Закону» тощо): ${sm.selfRefs}`);
  if (sm.drafts) not.push(`згадок проєктів актів: ${sm.drafts} — у базі їх ще немає`);
  not.push('зміст, висновки й оцінки — це робота юриста');
  out.push(`Не перевірено: ${not.join('; ')}.`);
  return out.join('\n');
}

export function reportText(v) {
  const out = [];
  if (v.summaryText) out.push(v.summaryText, '');
  out.push('Перевірка посилань на акти України — офіційна база «Законодавство України» (портал відкритих даних ВРУ, data.rada.gov.ua)');
  out.push(editionsLine(v.date, v.summary?.copies));
  out.push(`Згадок актів: ${v.mentions} (різних актів: ${v.acts}; перевірено ${cardsBy(v.summary?.copies?.line)}: ${v.checkedActs}${copyCount(v.summary?.copies?.cards, v.summary?.copies)}).` + (v.selfRefs ? ` Посилань на сам документ («цього Закону» тощо): ${v.selfRefs} — не перевіряються.` : '') + (v.drafts ? ` Згадок проєктів актів («проєкту постанови …»): ${v.drafts} — їх у базі ще немає.` : ''));
  if (!v.mentions) {
    out.push('', 'У тексті не знайдено згадок актів України з реквізитами (вид, дата, номер, назва в лапках) чи назв кодексів.');
  }
  const attention = v.items.filter((x) => x.issues.length);
  if (attention.length) {
    out.push('', 'Потребують уваги:');
    for (const x of attention) out.push(`• рядок ${x.lines.join(', ')} — ${short(x.mention, 120)} (${x.nreg}): ${x.issues.join('; ')}`);
  }
  if (v.items.length) {
    out.push('', '| № | Згадка (рядок) | nreg | Статус | Реквізити | Назва | Елемент | Редакція |', '|---|---|---|---|---|---|---|---|');
    v.items.forEach((x, k) => {
      const via = x.via === 'context' ? ' [за контекстом]' : x.via === 'alias' ? ' [скорочена назва]' : '';
      out.push(`| ${k + 1} | ${cell(short(x.mention))} (р. ${x.lines.join(', ')})${via} | ${x.nreg} | ${cell(x.status)} | ${x.requisites} | ${cell(x.title)} | ${cell(x.elements)} | ${cell(x.edition)} |`);
    });
  }
  if (v.unresolved.length) {
    out.push('', 'Нерозпізнані згадки (перевірте вручну):');
    for (const u of v.unresolved) {
      const c = u.candidates.length ? ` Можливо:${u.candidates.map((d) => `\n  – ${d.nreg} — ${short(d.title, 90)} (${d.status}) ${siteLink(d.nreg)}`).join('')}` : '';
      out.push(`• рядок ${u.line} — ${short(u.mention, 160)}: ${u.reason}.${c}`);
    }
  }
  out.push(...quotesText(v.quotes, v.summary?.copies));
  if (v.future.length) {
    out.push('', 'Майбутні редакції згаданих актів (чи зачіпають вони згадані норми — перевірте get_act_text з element: сервер порівняє елемент):');
    for (const f of v.future) out.push(`• ${f.nreg} — ${short(f.title, 100)}: ${f.editions.join('; ')}${copyMark(f.copy)}`);
  }
  if (v.euActs.length) {
    // Однакові згадки — один раз із переліком рядків.
    const eu = new Map();
    for (const e of v.euActs) {
      const key = e.raw.replace(/^\p{L}+/u, (w) => w.slice(0, 5).toLowerCase());
      if (!eu.has(key)) eu.set(key, { raw: e.raw, lines: [] });
      if (!eu.get(key).lines.includes(e.line)) eu.get(key).lines.push(e.line);
    }
    out.push('', `Акти ЄС (цей сервер їх не перевіряє): ${[...eu.values()].map((e) => `${short(e.raw, 80)} (р. ${e.lines.join(', ')})`).join('; ')}.`);
  }
  if (v.skipped.length) {
    const time = v.skipped.filter((s) => s.reason === 'time');
    const down = v.skipped.filter((s) => s.reason === 'outage');
    const other = v.skipped.filter((s) => !time.includes(s) && !down.includes(s));
    const FROM_INDEX = 'Статус і назва цих актів у таблиці — з переліку документів, елементи й цитати не перевірено.';
    if (time.length) {
      out.push(
        '',
        `Не перевірено в цьому виклику (щоб не перевищити час відповіді; портал віддає не більше одного документа на кілька секунд): ${time.map((s) => s.nreg).join(', ')}.`,
        `Викличте check_references ще раз з тим самим текстом — уже перевірене береться з кешу, і перевірка продовжиться. ${FROM_INDEX}`,
      );
    }
    if (down.length) out.push('', `Не перевірено: ${down.map((s) => s.nreg).join(', ')} — ${downAdvice(v.outage)}. ${FROM_INDEX}`);
    if (other.length) out.push('', `Не перевірено: ${other.map((s) => s.nreg).join(', ')} — ${other[0].reason}`);
  }
  out.push('', `Знайдено автоматично: реквізити звірено з переліком документів бази${v.indexDate ? ` (станом на ${fmtDate(v.indexDate.replace(/-/g, ''))})` : ''}, статус і назва — з картки акта, елементи — з тексту редакції. Згадки без реквізитів і непрямі посилання («зазначений Закон») перевірте вручну.`);
  return out.join('\n');
}
