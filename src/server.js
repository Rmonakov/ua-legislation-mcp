import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { SITE_BASE, VERSION } from './config.js';
import { RadaError, retryInBudget, stopOf } from './rada-client.js';
import { REFUSAL_ASSISTANT, REFUSAL_ASSISTANT_ACT, earlierRefusal, nextTry, refusalsLine, saysRefused } from './portal-pause.js';
import { basisLabel, cardToText, fmtDate, fmtFutureEdition, futureEditionsText, inBrackets, isUndeterminedDate, normalizeEdition, parseDocRef, siteLink, statusLabel, summarizeCard, todayYmd } from './format.js';
import { changedFragment, countDiffers, descendantsOfType, diffLines, findScopes, locate, locateFused, parseStructure, tailDiffers, topLevelSummary, unparsedHeading, unreadRow } from './structure.js';
import { checkReferences, reportText, reportView } from './check-references.js';
import * as amend from './check-amendments.js';
import { PER_ACT_LIMIT, TOTAL_LIMIT, checkAmendmentEffects, effectsText, effectsView } from './amendment-effects.js';
import { checkProject, projectText, projectView } from './check-project.js';
import { makeComparisonTable, tableReportText, tableReportView } from './make-table.js';
import { MAX_CHANGES, draftAmendments, draftText, draftView } from './draft-amendments.js';
import { extractArticle, findInText, outline, page } from './text.js';
import { GUIDES, GUIDE_TOPICS, extraGuidesInstruction, guideText, loadExtraGuides } from './guides.js';
import { currentKey } from './request-context.js';
import { Copies, cardCopy, copiedAct, copiesLine, copyHead, copyNote, copyWords, downWhy, whenUp, isOutage, outageText, outdatedText, portalStateLine, previousHead, previousMissed, previousMore, previousStatus, refusalShort, staleNote, statusByCard, takeText } from './saved-copy.js';
import { statsOf } from './usage-stats.js';
import { expandAbbreviations, normalizeForSearch } from './index-store.js';
import { FEEDBACK_FIXES, FEEDBACK_SCENARIOS, FEEDBACK_TIME, FEEDBACK_USEFUL, COMMENT_MAX, feedbackInstruction, feedbackRecord, writeFeedback } from './feedback.js';
import { LinksStore, RELATION_FILTERS, RELATION_NAMES, groupRelations, parseCardLinks, relationsOf, withCardCounts } from './links.js';

export const SERVER_INSTRUCTIONS = `Офіційна база «Законодавство України» (data.rada.gov.ua). Головне:
1. Тексти актів — лише з інструментів сервера, не з пам'яті чи агрегаторів; не отримано — так і скажи.
2. Спершу методика: get_guide з topic «vysnovok» (висновок на чужий проєкт), «perevirka» (перевірка проєкту змін) чи «dzherela» (інша робота з НПА), якщо такої навички ще немає.
3. Перш ніж віддати людині свій текст із посиланнями на акти, передай його в check_references, виправ знайдене й повтори; «Довідку про перевірку» подай без змін.

Решта правил:
4. Кожну згадку акта супроводжуй датою редакції і посиланням на неї (рядок «Офіційний текст»). У кінці — перелік використаних актів: nreg, статус, дата редакції, посилання, чи зачіпають майбутні редакції використані елементи.
5. Статус і майбутні редакції — get_act_card. Чи зачіпає майбутня редакція конкретну норму, бери з get_act_text з element: сервер сам порівнює («не змінюється» або «ЗМІНЮЄТЬСЯ»: було, стане), а не з пошуку в законах-підставах. «Не вдалося перевірити» — так і скажи.
6. Довгий акт не бери цілком: точний елемент (element: «частина друга статті 23», «пункт 14 Порядку»), статтю (article), зміст (outline) або пошук (find). Елемент чи слова «не знайдено», «НЕМАЄ» (також у check_references, check_project) — ще не доказ: перш ніж казати, що немає, чи писати зауваження, переглянь статтю чи вищий елемент і пошукай (find) у тій самій редакції (з урахуванням попередніх змін проєкту). Є на своєму місці дослівно — зауваження не пиши, а в кінці додай блок «Для розробників сервера»: інструмент, nreg, редакція, елемент, що показав find; без тексту людини.
7. Надрядкові номери в тексті бази злиті («Стаття 141.» = стаття 14¹). Номер елемента для цитати бери з рядка «Елемент:».
8. Зайвого в порталу не запитуй. Позначки «за збереженою копією», «… текстом» лишай; отримане не від сервера познач «сервером не перевірено» і згодом передай у check_references.
9. check_references звіряє реквізити, назви, статус, згадані статті й пункти, цитати норм у лапках — передавай увесь текст, а не акти по одному. Не пиши, що все перевірено; «не перевірено» так і подай; просить — повтори з тим самим текстом. Нерозпізнані згадки перевір окремо (search_acts, get_act_card).
10. Проєкт акта перевіряй check_project: увесь текст і порівняльна таблиця, якщо є; звіт подай без змін. Подробиці змін — check_amendments. «Перевірте, чи це той елемент» («… документ») — покажи людині обидва тексти (обидві назви), рішення за нею. «Не розпізнано» перевір вручну; не подавай неперевірене як перевірене.
11. Без check_project для змін, що виключають, перенумеровують чи викладають наново елементи, виклич ще check_amendment_effects з тим самим текстом: де на них посилаються. Переглянуто не все — не кажи людині, що посилань немає.
12. Порівняльна таблиця до проєкту змін — make_comparison_table; текст змін до власного проєкту з нової редакції елемента — draft_amendments (інструкцій змін сам не складай). Результат подай без змін; «Не складено автоматично» чи «НЕ СКЛАДЕНО» доповнює людина, не ти.
13. Чим акт змінювався, що змінює, що прийнято на його виконання, на виконання чого прийнятий, що його скасувало — get_act_links, а не з тексту чи пам'яті.
14. search_acts шукає лише в назвах: порожній результат чи «найближчі за частиною слів» не доводять, що акта немає — так і скажи й спробуй номер, дату, інші слова.
Агрегатори (protocol.ua, kodeksy, ligazakon тощо) — не офіційне джерело.`;

// Значок сервера (MCP 2025-11-25, serverInfo.icons) — вбудований data: URI, а не адреса: браузер користувача
// сервера не бачить (на власному сервері вхід буває відкрито лише для хмар асистентів). Той самий файл — значок .mcpb.
export const SERVER_ICON = (() => {
  try {
    return { src: `data:image/png;base64,${fs.readFileSync(new URL('./icon.png', import.meta.url)).toString('base64')}`, mimeType: 'image/png', sizes: ['512x512'] };
  } catch {
    return null;
  }
})();

const CHECK_MAX_CHARS = 200000;

// Нагадування в описах інструментів, з яких зазвичай починають: інструкції сервера деякі асистенти бачать лише частково.
const TOOL_REMINDER =
  'Готуєш висновок на проєкт акта чи перевіряєш проєкт змін — спершу get_guide (vysnovok / perevirka); ' +
  'свій текст із посиланнями на акти наприкінці передай у check_references.';

// Одна таблиця зв'язків (~25 МБ) на клієнт порталу: у HTTP-режимі сервер створюється на кожне підключення.
const DEFAULT_LINKS = new WeakMap();
function linksFor(client) {
  if (!DEFAULT_LINKS.has(client)) DEFAULT_LINKS.set(client, new LinksStore(client, client.cfg, { log: client.log }));
  return DEFAULT_LINKS.get(client);
}

const LINKS_DEFAULT_PER_GROUP = 10;
const LINKS_DEFAULT_ONE = 50;

/** Рядок про пов'язаний документ: nreg — назва, вид, реквізити, статус, посилання; або чесне «немає в переліку». */
function linkedDocLine(d, dokid, dicts) {
  if (!d) return `  • документ із внутрішнім номером ${dokid} — немає в локальному переліку документів (doc.txt), імовірно новий; повторіть пізніше`;
  const org = d.organs[0];
  const meta = [];
  const type = dicts?.types && d.types[0] ? dicts.types.get(d.types[0]) : null;
  if (type) meta.push(type);
  if (org?.date || org?.num) meta.push([org.date ? `від ${fmtDate(org.date)}` : '', org.num ? `№ ${org.num}` : ''].filter(Boolean).join(' '));
  meta.push(statusLabel(d.status).toLowerCase());
  return `  • ${d.nreg} — ${d.title}\n    ${meta.join(' | ')} | ${siteLink(d.nreg, d.edition || null)}`;
}

/** Найраніша дата прийняття документа (РРРРММДД) — для порядку «новіші першими». */
const adoptDate = (d) => d?.organs?.map((o) => o.date).filter(Boolean).sort()[0] || '';


const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

/**
 * Чому переліку (doc.txt, links.csv) немає і коли сервер спробує знову: помилка останнього завантаження; після 429 — без годин, що вже минули.
 * Добовий ліміт (запитів чи обсягу) оновиться аж завтра — сказано в самій помилці, тож години не називаємо.
 */
function loadError({ lastError: err, retryAt }) {
  if (err?.pause) return earlierRefusal(err.pause, retryAt);
  return err && err.kind !== 'daily_limit' && retryAt > Date.now() ? `${err.message} ${nextTry(retryAt)}` : err?.message;
}

/** Те саме в дужках після слів «перелік недоступний»; '' — помилки не було. */
const loadNote = (store) => (store.lastError ? ` ${inBrackets(loadError(store))}` : '');

/** Нагадування асистентові, коли у відповіді чогось бракує через відмову порталу (429), — окремим блоком: сам звіт людина отримує без нього. */
const refusedNote = (text) => (saysRefused(text) ? [{ type: 'text', text: REFUSAL_ASSISTANT }] : []);

function ok(text) {
  return { content: [{ type: 'text', text }, ...refusedNote(text)] };
}

/**
 * Рядок для людини від самого сервера (оновити перелік інструментів) — окремо від звіту: своїм блоком після нього і своїм полем на початку
 * даних (деякі асистенти бачать лише їх). Текст звіту, reportText і summaryText не змінюються.
 */
function withNotice(r, notice) {
  return { ...r, content: [...r.content, { type: 'text', text: notice }], ...(r.structuredContent && { structuredContent: { serverNotice: notice, ...r.structuredContent } }) };
}
/** Відповідь цих інструментів ChatGPT читає як рівно один блок JSON — нічого не додаємо. */
const ONE_BLOCK_TOOLS = new Set(['search', 'fetch']);

/** Звіт перевірки з даними. Нагадування — і в даних, на початку: деякі асистенти бачать лише їх і читають від початку. */
function checked(report, data) {
  const note = refusedNote(report);
  return { content: [{ type: 'text', text: report }, ...note], structuredContent: { ...(note.length && { assistantNote: REFUSAL_ASSISTANT }), ...data } };
}

/**
 * Портал відмовив (HTTP 4xx чи 5xx). 404 — ні: це відповідь «такого документа немає», вона має власне повідомлення. Виняток —
 * 404 на текст редакції, яку картка називає: редакція є, лише тексту не отримано. Так само — порожня відповідь замість тексту (noText).
 */
const portalRefused = (err) => err instanceof RadaError && (err.noText || (err.status >= 400 && (err.status !== 404 || Boolean(err.doc?.editionListed))));

/**
 * Пояснення, коли портал відмовив (4xx; збій порталу пояснює outageText у saved-copy.js): що сталося, що це не доводить відсутності акта, що робити далі (правило 8 CLAUDE.md).
 * Посилання — для людини: сам сервер сторінок zakon.rada.gov.ua не відкриває.
 */
function portalErrorText(err) {
  const { nreg, edition, editionUnknown } = err.doc || {};
  // Для 403 і 429 клієнт порталу вже назвав код і причину. На 429 повторити не радимо: коли портал відповість, невідомо; після 403 — не одразу.
  const refused = err.kind === 'rate_limited';
  const again = refused ? '' : `повторіть запит ${err.status === 403 ? 'пізніше' : 'за кілька хвилин'} або `;
  const what = err.kind === 'http'
    ? `Портал Ради відповів помилкою HTTP ${err.status}.${err.retried ? ' Сервер повторив запит один раз, але портал знову відповів помилкою.' : ''}`
    : err.message;
  const self = nreg
    ? `відкрийте ${edition ? 'цю редакцію' : 'акт'} на офіційному сайті самостійно: ${siteLink(nreg, edition)}`
    : `пошукайте на офіційному сайті самостійно: ${SITE_BASE}`;
  return [
    `${what} Офіційних даних не отримано.`,
    `Це не означає, що акта чи редакції немає: портал лише не віддав даних.${editionUnknown ? ` Чи є в акта редакція${isUndeterminedDate(edition) ? ', дату якої ще не визначено' : ` від ${fmtDate(edition)}`}, сервер перевірити не зміг.` : ''}`,
    `Що робити: ${again}${self}`,
    refused ? REFUSAL_ASSISTANT_ACT : "Асистентові: не наводьте текст акта з пам'яті чи з інших сайтів — скажіть людині, що офіційних даних зараз не отримано, і дайте їй це посилання.",
  ].join('\n');
}

function fail(err) {
  const saved = err?.conflict || err?.noCopy === 'unchecked'; // копія є, але показати її не можна — і після 429 теж
  const msg = err?.outdated ? outdatedText(err, saysRefused(err.message) ? REFUSAL_ASSISTANT_ACT : undefined) : isOutage(err) || saved ? outageText(err) : portalRefused(err) ? portalErrorText(err) : err instanceof RadaError ? err.message : `Помилка: ${err?.message || String(err)}`;
  return { content: [{ type: 'text', text: msg }], isError: true };
}

/**
 * Довідники видів і видавників для перевірок. Очікування порталу (зокрема повтор після його помилки) — у тій самій межі
 * часу, що й сама перевірка: budgetMs — скільки від неї лишилося.
 */
async function dictsInBudget(client) {
  const started = Date.now();
  const dicts = await client.getDicts();
  return { dicts, budgetMs: checkBudget(client) - (Date.now() - started) };
}
const checkBudget = (client) => client.cfg?.checkBudgetMs ?? 40000;

function json(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }], structuredContent: obj };
}

// Запит, що починається видом затвердженого документа: «Положення про Міністерство …», «Порядок ведення …».
const APPROVED_DOC_QUERY = /^(положення|порядок|правила|статут|інструкція|регламент|методика|методичні\s+рекомендації)\s+(?:про\s+)?(.+)$/iu;

/** Як прочитано запит — скорочення («ПКУ» — «Податковий кодекс України»), вид документа, номер без дати: людина має бачити, що саме шукали. */
function readingNote({ expanded, asIsOnly, ambiguous, approved, sameNumber, partial, missing, docs = [] }) {
  const lines = [];
  if (expanded?.length) {
    const list = expanded.map((e) => `«${e.from}» — «${e.to}»`).join('; ');
    const asIs = asIsOnly ? ', але за повною назвою нічого не знайдено; нижче — назви, де скорочення стоїть як є' : '';
    lines.push(`Скорочення розкрито: ${list}${asIs}. Якщо йдеться про інше, напишіть повну назву.`);
  }
  for (const { from, options } of ambiguous ?? []) {
    lines.push(`«${from}» має кілька значень (${options.map((o) => `«${o}»`).join(', ')}), тому шукали саме ці літери. Напишіть повну назву.`);
  }
  if (!partial && missing?.size) {
    const names = [...new Set([...missing.values()].flat())].map((w) => `«${w}»`).join(', ');
    lines.push(`${names} — не в кожній назві (позначено): хто видав акт, видно з його реквізитів, а не з назви.`);
  }
  const unnamed = docs.filter((d) => approved?.has(d.nreg));
  if (unnamed.length) {
    const word = approved.get(unnamed[0].nreg);
    lines.push(`Слова «${word}» в назві ${unnamed.map((d) => d.nreg).join(', ')} немає, але, за переліком бази, там є або був документ такого виду. Про що саме він і чи досі чинний, перелік не каже — перевірте get_act_text.`);
  }
  if (sameNumber) {
    lines.push(`Номер названо без дати, його мають кілька актів (${sameNumber}${docs.length < sameNumber ? `, показано ${docs.length}` : ''}): потрібний оберіть за датою й видавцем або додайте рік.`);
  }
  return lines;
}

/** Рядок акта, а під ним — яких слів запиту немає в його назві. */
function foundLine(d, r, dicts) {
  const missing = r.missing?.get(d.nreg);
  return `${docLine(d, dicts)}${missing?.length ? `\n  немає в назві: ${missing.map((w) => `«${w}»`).join(', ')}` : ''}`;
}

/** Порожній результат search_acts: що саме перевірено і чому це ще не означає, що акта немає. */
function notFoundText(query, r, inForceOnly) {
  const asOf = r.asOf instanceof Date && !Number.isNaN(r.asOf.getTime())
    ? `перелік станом на ${String(r.asOf.getDate()).padStart(2, '0')}.${String(r.asOf.getMonth() + 1).padStart(2, '0')}.${r.asOf.getFullYear()}`
    : '';
  const count = String(r.searched ?? 0).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const what = r.requisites?.length ? 'назви, номери й дати' : 'назви';
  const note = [asOf, 'без архівних копій давніх редакцій'].filter(Boolean).join('; ');
  const lines = [
    `За запитом «${query}» у назвах актів нічого не знайдено.`,
    ...readingNote(r),
    `Що перевірено: ${what} ${count} ${inForceOnly ? 'чинних ' : ''}документів бази «Законодавство України» (${note}).`,
  ];
  if (r.words?.length) {
    const forms = r.formWords ?? r.words;
    const tail = forms.length < r.words.length ? ` (в інших формах — лише перші ${forms.length})` : '';
    lines.push(`Слова запиту шукали як є і в інших формах (за основою слова; слова до 3 літер — лише як є): ${r.words.map((w) => `«${w}»`).join(', ')}${tail}.`);
  }
  lines.push('Це не означає, що такого акта немає: пошук іде лише за назвою, а не за текстом, і назва в базі може звучати інакше («Про затвердження …», «Деякі питання …»). Спробуйте номер або дату акта, інші чи коротші слова з назви.');
  return lines.join('\n');
}

function docLine(d, dicts) {
  const org = d.organs[0];
  const parts = [`${d.nreg} — ${d.title}`];
  const meta = [statusLabel(d.status)];
  const type = dicts?.types && d.types[0] ? dicts.types.get(d.types[0]) : null;
  if (type) meta.push(type);
  const pub = dicts?.organs && org?.org ? dicts.organs.get(org.org) : null;
  if (pub) meta.push(pub);
  if (org?.date || org?.num) meta.push([org.date ? `від ${fmtDate(org.date)}` : '', org.num ? `№ ${org.num}` : ''].filter(Boolean).join(' '));
  if (d.edition) meta.push(`редакція від ${fmtDate(d.edition)}`);
  parts.push(`   ${meta.join(' | ')}`);
  return parts.join('\n');
}

function textHeader(summary, edition) {
  const today = todayYmd();
  let edNote = '';
  if (edition && summary.currentEdition && edition !== summary.currentEdition) {
    edNote = edition > today ? ' (майбутня редакція, ще не набрала чинності)' : ` (не поточна; поточна${cardCopy(summary.copy) ? ` ${copyWords(cardCopy(summary.copy))}` : ''} — від ${fmtDate(summary.currentEdition)})`;
  }
  const lines = [
    ...(summary.copy ? copyHead(summary, edition) : []),
    summary.title,
    `nreg: ${summary.nreg} | Редакція від ${fmtDate(edition)}${edNote} | Статус: ${statusByCard(summary)}`,
    `Офіційний текст: ${siteLink(summary.nreg, edition)}`,
  ];
  if (summary.futureEditions.length && !edNote.includes('майбутня')) {
    lines.push(`Увага: є майбутні редакції — ${futureEditionsText(summary.futureEditions)}. Перевірте, чи стосуються вони потрібних норм.`);
  }
  if (summary.isArchive) lines.push('Увага: картка позначена як архівна копія документа.');
  lines.push('Джерело: офіційна база «Законодавство України» (портал відкритих даних ВРУ, data.rada.gov.ua)');
  return lines.join('\n');
}

/** Відповідь для параметра element: шлях, ідентифікатор, текст елемента, примітки про зміни — або чітка відмова. */
async function elementText(head, text, element, offset, maxChars, future = null, missed = '') {
  const doc = parseStructure(text);
  const r = locateFused(doc, element);
  if (!r.found) {
    const summary = topLevelSummary(doc);
    const unread = unreadRow(doc, element);
    return `${head}\n---\n${unread || `Елемент «${element}» не знайдено. ${r.error}`}${summary ? `\nУ тексті: ${summary}.` : ''}\nПерш ніж стверджувати, що такого елемента немає, перегляньте цілком статтю (article) чи вищий елемент у цій самій редакції; знайти потрібне допоможуть також outline і find.${missed}`;
  }
  const p = page(r.text, offset, maxChars);
  const tail = p.more ? `\n[Показано символи ${p.start}–${p.end} з ${p.total}. Продовження: offset=${p.end}]` : '';
  const notes = r.notes.length && !p.more ? `\n---\nПримітки про зміни до цього елемента:\n${r.notes.join('\n')}` : '';
  const scope = r.scopeNote ? `\n${r.scopeNote}` : '';
  const futureText = future ? await futureEditionsCheck(future, r, doc) : '';
  return `${head}\nЕлемент: ${r.path}\nІдентифікатор: ${r.eId}${scope}\n---\n${p.chunk}${tail}${notes}${futureText}`;
}

/**
 * Відповідь get_act_text: head — шапка, далі — зміст, елемент, стаття, збіги або текст частинами, за параметрами інструмента. missed — що додати,
 * коли шуканого немає (попередня редакція: про чинну це нічого не каже).
 */
async function actBody(head, text, { article, element, find, outline: wantOutline, offset, max_chars, context_lines }, future, missed = '') {
  const maxChars = max_chars ?? 30000;
  if (wantOutline) {
    const o = outline(text);
    if (!o.total) return `${head}\n---\nУ тексті не знайдено заголовків розділів чи статей. Скористайтеся find або читайте текст частинами.`;
    const body = o.items.map((i) => `${i.kind === 'section' ? '' : '  '}${i.text}`).join('\n');
    return `${head}\n---\nЗміст (${o.total}${o.total > o.items.length ? `, показано ${o.items.length}` : ''}):\n${body}`;
  }
  if (element) return elementText(head, text, element, offset ?? 0, maxChars, future, missed);
  if (article) {
    const a = extractArticle(text, article);
    if (!a.found) {
      // Номери з надрядковими цифрами портал пише злито («Стаття 141» = 14¹) — їх розпізнає розбір структури.
      const doc = parseStructure(text);
      const viaStructure = locate(doc, `стаття ${article}`);
      if (viaStructure.found) return elementText(head, text, `стаття ${article}`, offset ?? 0, maxChars, future, missed);
      const unread = unreadRow(doc, `стаття ${article}`);
      if (unread) return `${head}\n---\n${unread}${missed}`;
      const points = ![doc.root, ...doc.attachments].some((s) => descendantsOfType(s, 'article').length) && !viaStructure.at?.children.some((c) => c.bare);
      const hint = viaStructure.noArticles ? viaStructure.error : a.suggestions.length ? `Схожі статті:\n${a.suggestions.join('\n')}`
        : points ? `В акті немає рядків «Стаття N»: можливо, це пункт — спробуйте element «пункт ${article}» або «пункт ${article} Порядку».` : 'Перевірте номер або скористайтеся outline.';
      return `${head}\n---\nСтаттю «${article}» не знайдено. ${hint}${missed}`;
    }
    const p = page(a.text, offset ?? 0, maxChars);
    const tail = p.more ? `\n[Показано символи ${p.start}–${p.end} з ${p.total}. Продовження: offset=${p.end}]` : '';
    return `${head}${a.section ? `\nРозташування: ${a.section}` : ''}\n---\n${p.chunk}${tail}`;
  }
  if (find) {
    // Безіменна частина тексту — «невизначений фрагмент, рядки …», а не «Додаток N» (N — лише порядковий номер частини).
    const scopes = findScopes(parseStructure(text));
    const r = findInText(text, find, { context: context_lines ?? 1, scopes });
    if (!r.total) return `${head}\n---\nФрагмент «${find}» у тексті не знайдено.${missed}`;
    const body = r.matches
      .map((m) => `• ${m.article ? `[${m.article}] ` : ''}(рядок ${m.line})\n${m.snippet}`)
      .join('\n\n');
    return `${head}\n---\nЗбігів: ${r.total}${r.total > r.matches.length ? ` (показано ${r.matches.length})` : ''}\n\n${body}`;
  }
  const p = page(text, offset ?? 0, maxChars);
  const tail = p.more ? `\n[Показано символи ${p.start}–${p.end} з ${p.total}. Продовження: offset=${p.end}. Для довгих актів краще article/find/outline]` : '';
  return `${head}\n---\n${p.chunk}${tail}`;
}

const FUTURE_MAX_EDITIONS = 5;
const FUTURE_MAX_LINES = 6;
const FUTURE_LONG_LINE = 200;

/**
 * Порівнює елемент із тим самим елементом (за eId) у кожній майбутній редакції акта.
 * Тексти майбутніх редакцій портал віддає звичайним шляхом /edРРРРММДД.txt (умовні дати 3000010N для «дата не визначена»);
 * вони ще можуть змінитися, тож за збереженим текстом (stale) кажемо, коли його збережено. Якщо тексту отримати не вдалося — так і кажемо (не
 * видаємо неперевірене за перевірене).
 * mayRetry(more) — чи вміщається в межу часу виклику повтор після помилки порталу, коли попереду ще more редакцій.
 * copy, copies — картку взято зі збереженої копії (портал не відповідає): тексти редакцій — лише з кешу, а перелік їх — за копією.
 */
export async function futureEditionsCheck({ client, nreg, editions, mayRetry, copy = null, copies = null }, r, doc) {
  const list = editions.slice(0, FUTURE_MAX_EDITIONS);
  const out = ['', '---', `Майбутні редакції — перевірено порівнянням цього елемента${copy ? ` (перелік редакцій — ${copyWords(copy)}; чи немає нових, не перевірено)` : ''}:`];
  const lines = (arr) => arr.slice(0, FUTURE_MAX_LINES).map((l) => `    ${l}`).join('\n') + (arr.length > FUTURE_MAX_LINES ? `\n    … (ще рядків: ${arr.length - FUTURE_MAX_LINES})` : '');
  let stop = null; // портал відмовив (403, ліміт, квота) — решти редакцій у цьому виклику не просимо
  for (const [k, e] of list.entries()) {
    let label = `${fmtFutureEdition(e)}${e.basis ? `, підстава ${basisLabel(e.basis)}` : ''}`;
    try {
      if (stop && !client.hasText(nreg, String(e.date))) throw stop;
      const { text, stale } = await client.getText(nreg, String(e.date), { mayRetry: mayRetry(list.length - k - 1), copies });
      stop ||= stale?.stop;
      // Старий текст: висновок — лише про нього; чому не про свіжий і де звірити — далі в тому самому рядку.
      if (stale) label += ` — ${copyWords({ text: stale })}`;
      const check = stale ? `; ${staleNote(stale)}. Звірте: ${siteLink(nreg, String(e.date))}` : '';
      const fdoc = parseStructure(text);
      const f = locate(fdoc, r.eId);
      const lost = !f.found && unparsedHeading(doc, fdoc, r.eId);
      if (lost) {
        // Розбір редакції не виділив елемента, хоча рядок з ним у тексті є: не кажемо «немає» (правило 8).
        out.push(`• ${label}: не вдалося перевірити — розбір цієї редакції не виділив елемента, хоча рядок «${lost.length > 120 ? `${lost.slice(0, 119)}…` : lost}» у ній є. Не робіть висновку щодо цієї редакції без перевірки: get_act_text з edition=${e.date} і find; офіційний текст: ${siteLink(nreg, String(e.date))}`);
        continue;
      }
      if (!f.found && f.ambiguous) {
        // Місце елемента в тій редакції неоднозначне — це не «немає» (правило 8).
        out.push(`• ${label}: не вдалося перевірити — ${f.error.replace(/\.$/, '')}. Не робіть висновку щодо цієї редакції без перевірки; офіційний текст: ${siteLink(nreg, String(e.date))}`);
        continue;
      }
      if (!f.found && f.unverifiable) {
        // У тій редакції перед ним є виключені (лишилися примітки), тож номер може бути за іншою лічбою, — це не «немає» (правило 8).
        out.push(`• ${label}: не вдалося перевірити. ${f.countNote || f.error} Офіційний текст: ${siteLink(nreg, String(e.date))}`);
        continue;
      }
      const unread = f.found ? null : unreadRow(fdoc, r.eId);
      if (unread) {
        out.push(`• ${label}: не вдалося перевірити. ${unread} Офіційний текст: ${siteLink(nreg, String(e.date))}`);
        continue;
      }
      if (tailDiffers(r, f)) {
        out.push(`• ${label}: не вдалося перевірити — сам елемент не змінюється, а текст одразу після нього — інший. ${(f.cutTail || r.cutTail).why} Офіційний текст: ${siteLink(nreg, String(e.date))}`);
        continue;
      }
      if (countDiffers(r, f)) {
        out.push(`• ${label}: не вдалося перевірити — ${[r, f].some((x) => x.count?.kind === 'note') ? 'не видно, частина це статті чи продовження примітки' : r.count?.parts || f.count?.parts ? 'частини статті не пронумеровано, і номер частини непевний' : 'абзац з цим номером у ній є лише за іншою лічбою'}. ${f.countNote || r.countNote} Офіційний текст: ${siteLink(nreg, String(e.date))}`);
        continue;
      }
      if (!f.found) {
        out.push(`• ${label}: цього елемента в редакції немає (виключено або перенумеровано)${check || `. Офіційний текст: ${siteLink(nreg, String(e.date))}`}`);
        continue;
      }
      const d = diffLines(r.text, f.text);
      if (d.same) {
        out.push(`• ${label}: не змінюється${check || '.'}`);
        continue;
      }
      out.push(`• ${label}: ЗМІНЮЄТЬСЯ${check || '.'}`);
      if (d.removed.length === d.added.length && d.removed.length <= FUTURE_MAX_LINES && d.removed.some((l) => l.length > FUTURE_LONG_LINE)) {
        // Довгі рядки змінено попарно — показуємо лише змінений фрагмент із контекстом.
        d.removed.forEach((old, k) => {
          const f = changedFragment(old, d.added[k]);
          out.push(`  Було:  ${f.old}\n  Стане: ${f.new}`);
        });
      } else {
        if (d.removed.length) out.push(`  Було:\n${lines(d.removed)}`);
        if (d.added.length) out.push(`  Стане:\n${lines(d.added)}`);
      }
      out.push(`  Повністю: get_act_text з edition=${e.date} і element=${r.eId}; офіційний текст: ${siteLink(nreg, String(e.date))}`);
    } catch (err) {
      stop ||= stopOf(err);
      out.push(`• ${label}: не вдалося перевірити ${inBrackets(err?.message || err)}. Не робіть висновку щодо цієї редакції без перевірки${err?.slow ? `: повторіть запит ${whenUp('slow')}` : ''}.`);
    }
  }
  if (editions.length > list.length) out.push(`Ще майбутніх редакцій: ${editions.length - list.length} — не перевірено; дивіться get_act_card.`);
  return out.join('\n');
}

// Claude Code читає лише перші 4096 знаків інструкцій сервера, решту відкидає без попередження.
const INSTRUCTIONS_MAX = 4096;

/**
 * Інструкції сервера: базові правила (ніколи не скорочуються), методики органу, правило про відгук.
 * З методиками — найповніший варіант, що вміщається в INSTRUCTIONS_MAX. hasDescriptions: false — описи методик
 * не ввійшли, їх треба дати в описі параметра topic інструмента get_guide.
 */
export function composeInstructions(extraGuides, { feedback = false } = {}) {
  const join = (guides, short) => [SERVER_INSTRUCTIONS, guides, feedback ? feedbackInstruction({ short }) : ''].filter(Boolean).join('\n');
  const full = extraGuidesInstruction(extraGuides);
  if (!extraGuides.length) return { text: join(full, false), hasDescriptions: true };
  for (const short of [false, true]) {
    const text = join(full, short);
    if (text.length <= INSTRUCTIONS_MAX) return { text, hasDescriptions: true };
  }
  let text = join(extraGuidesInstruction(extraGuides, 'titles'), true);
  for (let shown = extraGuides.length; text.length > INSTRUCTIONS_MAX && shown > 0; shown--) {
    text = join(extraGuidesInstruction(extraGuides, 'topics', shown), true);
  }
  return { text, hasDescriptions: false };
}

/**
 * Створює екземпляр MCP-сервера. Клієнт порталу та індекс спільні для всіх підключень,
 * тож паузи й ліміти діють глобально.
 * onToolResult({ tool, result, stats }) — для журналу звернень HTTP-режиму: result 'ok' | 'error' | 'exception',
 * stats — лише лічильники (src/usage-stats.js), без аргументів і тексту відповіді.
 * usageReport({ days, tools }) → текст зведення роботи сервера. bin/cli.js передає його лише для ключа з позначкою; без нього інструмента
 * usage_report немає зовсім — ні в переліку, ні за назвою.
 * preloadStatus() → рядки service_status про запас текстів (src/preload.js); null — збирання вимкнено, і відповідь та сама, що й без нього.
 * notice() → рядок для людини (src/tool-list-notice.js), який треба додати до цієї відповіді, або null. Питаємо лише тоді, коли інструмент
 * уже відповів і без помилки: помилка рядка не показує й денної спроби не витрачає.
 */
export function createMcpServer({ client, index, links = null, compat = false, onToolResult = null, usageReport = null, preloadStatus = null, notice = null }) {
  const linkStore = links || linksFor(client);
  // Методики органу (RADA_GUIDES_DIR) читаються під час створення сервера: у HTTP-режимі — на кожне звернення,
  // тож новий чи змінений файл діє без перезапуску.
  const extraGuides = loadExtraGuides(client.cfg?.guidesDir, { log: client.log });
  // Відгуки — лише коли адміністратор задав файл (RADA_FEEDBACK_FILE); інакше інструмента send_feedback немає.
  const feedbackFile = client.cfg?.feedbackFile || '';
  const { text: instructions, hasDescriptions } = composeInstructions(extraGuides, { feedback: Boolean(feedbackFile) });
  const server = new McpServer({ name: 'ua-legislation', version: VERSION, ...(SERVER_ICON ? { icons: [SERVER_ICON] } : {}) }, { instructions });
  const toolNames = [];
  // Перед лічильниками журналу: у них — розмір самої відповіді, без цього рядка.
  if (notice) {
    const register = server.registerTool.bind(server);
    server.registerTool = (name, config, handler) =>
      register(
        name,
        config,
        ONE_BLOCK_TOOLS.has(name)
          ? handler
          : async (...a) => {
              const r = await handler(...a);
              const line = r?.isError ? null : await notice();
              return line ? withNotice(r, line) : r;
            },
      );
  }
  if (onToolResult) {
    const register = server.registerTool.bind(server);
    server.registerTool = (name, config, handler) =>
      register(name, config, async (...a) => {
        try {
          const r = await handler(...a);
          onToolResult({ tool: name, result: r?.isError ? 'error' : 'ok', stats: statsOf(name, a[0], r) });
          return r;
        } catch (err) {
          onToolResult({ tool: name, result: 'exception' });
          throw err;
        }
      });
  }
  // Невідомий параметр («date» замість «edition») SDK мовчки відкидає — і відповідь була б не про те, про що просили
  // (поточна редакція замість редакції на дату). Приймаємо зайві ключі в схему й відмовляємо з поясненням. Після лічильників журналу:
  // обгортка, додана останньою, — найглибша, тож відмову видно і їм («error», а не «ok»).
  {
    const register = server.registerTool.bind(server);
    server.registerTool = (name, config, handler) => {
      toolNames.push(name);
      const shape = config.inputSchema;
      if (!shape || shape instanceof z.ZodType) return register(name, config, handler);
      const known = Object.keys(shape);
      return register(name, { ...config, inputSchema: z.looseObject(shape) }, async (args, ...rest) => {
        const extra = Object.keys(args || {}).filter((k) => !known.includes(k));
        if (!extra.length) return handler(args, ...rest);
        const list = extra.map((k) => `«${k}»`).join(', ');
        const hint = known.includes('edition') && extra.some((k) => /date|дат|as_?of|on_?date|redak|ed$/iu.test(k))
          ? ' Редакцію задає edition — дата самої редакції (РРРРММДД); якщо такої редакції немає, сервер назве наявні.'
          : '';
        return {
          content: [{ type: 'text', text: `${name} не має параметра ${list} — виклик не виконано, щоб не повернути інше, ніж просили. Параметри: ${known.join(', ') || 'немає'}.${hint} Повторіть виклик з цими параметрами.` }],
          isError: true,
        };
      });
    };
  }

  // partial — повертати «найближчі за частиною слів», коли повного збігу немає (лише там, де їх позначено як неповні).
  async function searchActs(query, { limit = 10, inForceOnly = false, partial = false } = {}) {
    const state = await index.ensure();
    if (state === 'ready') {
      return { mode: 'index', ...index.searchEx(query, { limit, inForceOnly, partial }), asOf: index.loadedFrom };
    }
    // Індекс ще завантажується — офіційний пошук порталу за назвою.
    const { query: full, expanded, ambiguous } = expandAbbreviations(query);
    const r = await client.findByName(full);
    return { mode: 'find', state, found: r, expanded, ambiguous };
  }

  /**
   * «Положення про Міністерство …», «Порядок …», «Статут …» затверджують постановою чи наказом, у назві яких цих слів часто
   * немає («Деякі питання діяльності Міністерства …»): пошук за назвою їх не бачить, а знаходить старі акти зі словом
   * «Положення». Тоді — окремим блоком чинні акти, у назві яких є решта слів запиту, новіші першими. Не стверджуємо, що
   * документ там є: людина (асистент) перевіряє через get_act_text.
   */
  async function approvingActs(query, shown, dicts) {
    const m = String(query).trim().match(APPROVED_DOC_QUERY);
    if (!m) return [];
    const rest = m[2].trim();
    if (rest.split(/\s+/).length < 2) return [];
    // Чинний акт, у назві якого є весь запит («Порядок ведення Єдиного державного реєстру …»), уже знайдено — блок зайвий.
    const whole = normalizeForSearch(query);
    if (shown.some((d) => d.status === 5 && d.norm.includes(whole))) return [];
    const r = await searchActs(rest, { limit: 200, inForceOnly: true });
    if (r.mode !== 'index') return [];
    const seen = new Set(shown.map((d) => d.nreg));
    const word = m[1].toLowerCase().slice(0, 5);
    // Першими — «(Деякі) питання …» (так зазвичай називають постанову, що затверджує положення про орган), новіші першими;
    // далі — решта в порядку пошуку.
    const date = (d) => String(d.organs[0]?.date || '');
    const left = r.docs.filter((d) => !seen.has(d.nreg) && !d.norm.includes(word));
    const issues = left.filter((d) => /^(?:деякі\s+)?питання\s/u.test(d.norm)).sort((a, b) => date(b).localeCompare(date(a)));
    const docs = [...issues, ...left.filter((d) => !issues.includes(d))].slice(0, 5);
    if (!docs.length) return [];
    const kind = `${m[1].charAt(0).toUpperCase()}${m[1].slice(1).toLowerCase()}`;
    return [
      '',
      `Документ на кшталт «${kind} …» затверджують постановою чи наказом, у назві якого цього слова може не бути («Деякі питання діяльності …»). Чинні акти, у назві яких є решта слів запиту («${rest}»):`,
      ...docs.map((d) => docLine(d, dicts)),
      `Чи є в такому акті потрібний документ і чи він чинний — перевірте: get_act_text з nreg і outline або element («пункт 1 ${kind} …»).`,
    ];
  }

  server.registerTool(
    'search_acts',
    {
      title: 'Пошук нормативно-правових актів',
      description:
        'Шукає акти в базі «Законодавство України» за словами назви (і в інших формах слова: «стратегія» знайде «Про Стратегію …»), номером (1315-VII, 1178-2022-п), датою прийняття (05.06.2014) або роком. ' +
        'Розуміє звичні скорочення (ПКУ, ЦКУ, КУпАП, «ЗУ про …», «Регламент КМУ») і пише, як їх розкрито. ' +
        'Шукає лише в назвах, не в тексті: порожній результат не означає, що акта немає. ' +
        'Повертає код документа nreg, статус, реквізити й дату поточної редакції. nreg потрібен для решти інструментів. ' +
        'Перший пошук завантажує офіційний перелік документів (~50 МБ) і може тривати до хвилини.',
      inputSchema: {
        query: z.string().min(2).describe('Слова з назви та/або номер акта, напр. «про стандартизацію», «1315-VII», «Цивільний кодекс»'),
        in_force_only: z.boolean().optional().describe('Лише чинні акти'),
        limit: z.number().int().min(1).max(50).optional().describe('Скільки результатів повернути (типово 10)'),
      },
      annotations: { title: 'Пошук актів', ...READ_ONLY },
    },
    async ({ query, in_force_only, limit }) => {
      try {
        const r = await searchActs(query, { limit: limit ?? 10, inForceOnly: !!in_force_only, partial: true });
        if (r.mode === 'index') {
          const dicts = await client.getDicts();
          const extra = await approvingActs(r.exact ? query : r.query ?? query, r.docs, dicts);
          if (!r.docs.length) return ok([notFoundText(query, r, !!in_force_only), ...extra].join('\n'));
          if (r.partial) {
            return ok([
              `Акта, у назві якого є всі слова запиту «${query}» (як є чи в іншій формі${r.formWords.length < r.words.length ? `; в інших формах — лише перші ${r.formWords.length} слів` : ''}), не знайдено.`,
              ...readingNote(r),
              `Найближчі за частиною слів (${r.docs.length}) — перевірте, чи це потрібний акт:`,
              ...r.docs.map((d) => foundLine(d, r, dicts)),
              '',
              'Порожній чи неповний результат пошуку не означає, що акта немає: пошук іде лише за назвою. Спробуйте номер або дату акта, інші слова з назви.',
              ...extra,
            ].join('\n'));
          }
          return ok([`Знайдено (${r.docs.length}):`, ...readingNote(r), ...r.docs.map((d) => foundLine(d, r, dicts)), '', 'Далі: get_act_card або get_act_text з потрібним nreg.', ...extra].join('\n'));
        }
        const why = r.state === 'building' ? 'Локальний перелік документів ще завантажується; результат з офіційного пошуку порталу.' : 'Локальний перелік документів недоступний; результат з офіційного пошуку порталу.';
        const note = [why, ...readingNote(r)].join('\n');
        if (r.found.nreg) return ok(`${note}\nОднозначний збіг: nreg ${r.found.nreg}. Перевірте його через get_act_card.`);
        if (r.found.candidates.length) return ok([note, 'Можливі збіги:', ...r.found.candidates.map((c) => `${c.nreg} — ${c.title}`)].join('\n'));
        // «За хвилину» — лише поки перелік справді завантажується: після невдачі сервер не проситиме його ще пів години.
        if (r.state !== 'building') return ok(`${note}\nНічого не знайдено, але це не означає, що акта немає: повного пошуку зараз немає${loadNote(index)}.`);
        return ok(`${note}\nНічого не знайдено. Спробуйте ще раз за хвилину — тоді спрацює повний пошук.`);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'get_act_card',
    {
      title: 'Картка акта і редакції',
      description:
        'Повертає картку документа: назву, статус (чинний / втратив чинність / не набрав чинності), реквізити, офіційне опублікування, ' +
        'законопроєкт, дату поточної редакції, майбутні редакції (з умовою набрання чинності, якщо дати немає) та історію редакцій з підставами. ' +
        'Використовуй перед будь-яким висновком щодо чинності норми. ' +
        TOOL_REMINDER,
      inputSchema: {
        nreg: z.string().min(1).describe('Код документа nreg (напр. 1315-18, 254к/96-вр, 1178-2022-п) або посилання zakon.rada.gov.ua'),
      },
      annotations: { title: 'Картка акта', ...READ_ONLY },
    },
    async ({ nreg }) => {
      try {
        const ref = parseDocRef(nreg);
        const copies = new Copies();
        const card = await client.getCard(ref.nreg, { copies });
        const dicts = await client.getDicts({ onDisk: Boolean(copies.refused ?? copies.slow) }); // портал відмовив (403 тощо) чи промовчав — довідників у нього теж не просимо
        return ok(cardToText(summarizeCard(card, { dicts })));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'get_act_links',
    {
      title: "Зв'язки акта: зміни, виконання, чинність",
      description:
        "Показує зв'язки акта з іншими документами за офіційним набором відкритих даних links.csv: чим змінювався, що він змінює, " +
        'що прийнято на його виконання, на виконання чого прийнятий, що його скасувало чи визнало нечинним, що вводить його в дію, хто на нього посилається. ' +
        'Для кожного документа — nreg, назва, реквізити, статус і офіційне посилання; новіші — першими. ' +
        "Перший виклик завантажує набір зв'язків (~25 МБ) і перелік документів (~50 МБ) — може тривати до хвилини.",
      inputSchema: {
        nreg: z.string().min(1).describe('Код документа nreg (напр. 1315-18, 1178-2022-п) або посилання zakon.rada.gov.ua'),
        relation: z
          .enum(RELATION_NAMES)
          .optional()
          .describe(
            "Які зв'язки: all — усі (типово, по кілька в кожній групі); " +
              Object.entries(RELATION_FILTERS)
                .map(([k, v]) => `${k} — ${v.label}`)
                .join('; '),
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe(`Скільки документів показати в кожній групі (типово ${LINKS_DEFAULT_PER_GROUP} для all, ${LINKS_DEFAULT_ONE} для одного виду)`),
      },
      annotations: { title: "Зв'язки акта", ...READ_ONLY },
    },
    async ({ nreg, relation, limit }) => {
      try {
        const rel = relation || 'all';
        const ref = parseDocRef(nreg);
        const [idxState, linkState] = await Promise.all([index.ensure(), linkStore.ensure()]);
        if (linkState !== 'ready') {
          if (linkState === 'building') return ok("Набір зв'язків links.csv ще завантажується з порталу. Повторіть цей виклик за хвилину з тими самими параметрами.");
          return { ...ok(`Не вдалося отримати офіційний набір зв'язків links.csv${loadNote(linkStore)}. Зв'язків не показано — не робіть висновків про зміни акта без них; перевірте картку (get_act_card).${linkStore.lastError?.pause ? ` Сторінка акта на офіційному сайті: ${siteLink(ref.nreg)}` : ''}`), isError: true };
        }
        if (idxState === 'unavailable') {
          return { ...ok(`Перелік документів бази недоступний${loadNote(index)}. Зв'язків не показано — не робіть висновків про зміни акта без них. Сторінка акта на офіційному сайті: ${siteLink(ref.nreg)}`), isError: true };
        }
        if (idxState !== 'ready') return ok('Локальний перелік документів ще завантажується з порталу. Повторіть цей виклик за хвилину з тими самими параметрами.');

        const doc = index.byNreg(ref.nreg);
        let dokid = doc?.dokid;
        let title = doc?.title;
        let status = doc ? statusLabel(doc.status) : null;
        let edition = doc?.edition || null;
        // Картка — для звірки кількості зв'язків (поле links) і точної дати редакції; без неї перелік не звіряємо.
        let card = null;
        let cardError = null;
        try {
          card = await client.getCard(ref.nreg);
        } catch (err) {
          if (!dokid) throw err;
          cardError = err;
        }
        if (card) {
          const s = summarizeCard(card);
          title = s.title || title;
          status = s.status.label;
          edition = s.currentEdition || edition;
          // Документа немає в локальному переліку (новий або архівна копія) — внутрішній номер беремо з картки.
          if (!dokid) dokid = Number(card.dokid);
          if (!dokid) return fail(new Error(`У картці ${ref.nreg} немає внутрішнього номера документа — зв'язки знайти не вдалося.`));
        }

        const [vidnosh, dicts] = await Promise.all([client.getVidnosh().catch(() => null), client.getDicts()]);
        const { relations, unknown } = relationsOf(linkStore.table, dokid);
        const counts = card ? parseCardLinks(card.links) : null;
        const groups = withCardCounts(groupRelations(relations, vidnosh, rel), counts, vidnosh, rel);
        const per = limit ?? (rel === 'all' ? LINKS_DEFAULT_PER_GROUP : LINKS_DEFAULT_ONE);
        const dataDate = linkStore.dataDate();
        const out = [
          title || ref.nreg,
          `nreg: ${ref.nreg} | Статус: ${status || 'невідомо'}${edition ? ` | Редакція від ${fmtDate(edition)}` : ''}`,
          `Офіційний текст: ${siteLink(ref.nreg, edition)}`,
          `Джерело зв'язків: офіційний набір links.csv порталу відкритих даних ВРУ${dataDate ? ` (оновлено ${dataDate.toISOString().slice(0, 10)})` : ''}; назви відношень — довідник vidnosh.`,
        ];
        if (!vidnosh) out.push('Увага: довідник видів відношень (vidnosh) недоступний — замість назв показано коди.');
        if (cardError) out.push(`Увага: кількість зв'язків з карткою акта не звірено ${inBrackets(cardError.message)} — перелік може бути неповним.`);
        else if (card && !counts) out.push("Увага: у картці акта немає лічильників зв'язків — кількість не звірено, перелік може бути неповним.");
        out.push('---');
        if (!groups.length) {
          const what = rel === 'all' ? "зв'язків" : `зв'язків виду «${RELATION_FILTERS[rel].label}»`;
          out.push(counts ? `Ні в наборі links.csv, ні в картці акта ${what} для цього документа немає.` : `У наборі links.csv ${what} для цього документа немає.`);
          return ok(out.join('\n'));
        }
        let incomplete = false;
        for (const g of groups) {
          if (!g.items.length) {
            incomplete = true;
            out.push(`${g.label} — у картці акта ${g.card}; у відкритому наборі links.csv цих документів немає.`);
            continue;
          }
          const docs = g.items.map((id) => ({ id, d: index.byDokid(id) }));
          docs.sort((a, b) => adoptDate(b.d).localeCompare(adoptDate(a.d)) || b.id - a.id);
          const more = g.card > docs.length;
          if (more) incomplete = true;
          out.push(`${g.label} — ${docs.length}${more ? ` (у картці акта — ${g.card}; решти документів у відкритому наборі links.csv немає)` : ''}:`);
          for (const x of docs.slice(0, per)) out.push(linkedDocLine(x.d, x.id, dicts));
          if (docs.length > per) {
            const name = Object.entries(RELATION_FILTERS).find(([, v]) => v.dir === g.dir && v.vids.includes(g.vid))?.[0];
            const hint = docs.length > 500 ? `понад 500 — інструмент покаже не більше 500 (${name ? `relation=${name}, ` : ''}limit=500); решта — на сторінці акта` : `усі: ${name ? `relation=${name}, ` : ''}limit=${docs.length}`;
            out.push(`  … ще ${docs.length - per} (${hint})`);
          }
        }
        if (unknown) out.push(`Не враховано рядків з невідомим типом запису: ${unknown}.`);
        if (incomplete) out.push(`Де в картці більше, ніж у переліку, перелік неповний: у відкритому наборі links.csv є не всі зв'язки, які рахує картка (імовірно, бракує документів поза відкритим переліком). Не подавайте такий перелік як повний; решту людина знайде на сторінці акта: ${siteLink(ref.nreg)}`);
        out.push('', "Чинність і зміст пов'язаних документів перевіряйте через get_act_card і get_act_text.");
        return ok(out.join('\n'));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'get_act_text',
    {
      title: 'Текст акта (стаття, пошук, зміст)',
      description:
        'Повертає офіційний текст акта в поточній або вказаній редакції. Для довгих актів використовуй article (одна стаття), ' +
        'element (частина, пункт, підпункт, абзац за посиланням українською), ' +
        'find (пошук фрагмента з контекстом і назвою статті) або outline (зміст: розділи, глави, статті). ' +
        'Без цих параметрів текст видається частинами по max_chars символів (параметр offset — для продовження). ' +
        'Кожна відповідь містить дату редакції і посилання на неї — наводь їх у результаті. ' +
        TOOL_REMINDER,
      inputSchema: {
        nreg: z.string().min(1).describe('Код документа nreg або посилання zakon.rada.gov.ua (можна з /edРРРРММДД)'),
        edition: z.string().optional().describe('Дата редакції: РРРРММДД або ДД.ММ.РРРР. Без неї — поточна редакція'),
        article: z.string().optional().describe('Номер статті: «23», «23-1», «23¹»'),
        element: z
          .string()
          .optional()
          .describe(
            'Структурний елемент: посилання українською («частина друга статті 23», «пункт 3 частини першої статті 23», ' +
              '«абзац другий пункту 5», «підпункт «а» пункту 2», «пункт 4 розділу VI», «пункт 3 Порядку», ' +
              '«пункт 2 § 32», «підпункт 73.3.1 пункту 73.3 статті 73») або ідентифікатор (art_23__para_1__point_3); один елемент за запит. ' +
              'Якщо в акта є майбутні редакції, сервер сам порівнює з ними цей елемент і пише «змінюється» (з текстом «було / стане») або «не змінюється». ' +
              'Якщо елемент не знайдено, перш ніж казати, що його немає, переглянь цілком статтю (article) чи вищий елемент у тій самій редакції',
          ),
        future_editions: z
          .boolean()
          .optional()
          .describe('Для element: порівняти елемент з майбутніми редакціями (типово так; перший раз — по одному запиту до порталу на кожну редакцію)'),
        find: z.string().optional().describe('Фрагмент тексту для пошуку в акті (у межах одного рядка; регістр, вид апострофа, лапок, тире й пробілів не важать)'),
        outline: z.boolean().optional().describe('Повернути зміст (розділи, глави, статті) замість тексту'),
        offset: z.number().int().min(0).optional().describe('З якого символу продовжити вивід'),
        max_chars: z.number().int().min(1000).max(150000).optional().describe('Максимум символів у відповіді (типово 30000)'),
        context_lines: z.number().int().min(0).max(10).optional().describe('Скільки рядків контексту показувати навколо збігу find (типово 1)'),
      },
      annotations: { title: 'Текст акта', ...READ_ONLY },
    },
    async (args) => {
      const { nreg, edition, future_editions } = args;
      try {
        const started = Date.now();
        const ref = parseDocRef(nreg);
        const ed = normalizeEdition(edition) || ref.edition;
        const copies = new Copies({ listed: true });
        let got;
        try {
          got = await client.getText(ref.nreg, ed, { copies });
        } catch (err) {
          // Чинної редакції портал не віддав: є збережена раніша — показуємо її, прямо сказавши, що вона не чинна. Просили певну редакцію — іншої не даємо.
          const was = ed ? null : client.previousText(ref.nreg, err);
          if (!was) throw err;
          const shown = await actBody(previousHead(was, err), was.text, args, null, `\n${previousMissed(was)}`);
          return ok(/Продовження: offset=\d+/.test(shown) ? `${shown}\n${previousMore(was)}` : shown);
        }
        const { edition: usedEd } = got;
        const summary = summarizeCard(got.card);
        const text = takeText(summary, got);
        const head = textHeader(summary, usedEd);
        // Для поточної редакції елемент порівнюється з майбутніми — модель не мусить вгадувати, чи зміниться норма.
        const future =
          future_editions !== false && usedEd === summary.currentEdition && summary.futureEditions.length
            ? { client, nreg: ref.nreg, editions: summary.futureEditions, mayRetry: retryInBudget({ client, started, budgetMs: checkBudget(client) }), copy: cardCopy(summary.copy), copies }
            : null;
        return ok(await actBody(head, text, args, future));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'check_act_editions',
    {
      title: 'Перевірка актуальності редакцій',
      description:
        'Для переліку актів порівнює редакцію, на яку спирається документ, з поточною редакцією в базі; показує зміну статусу і майбутні редакції. ' +
        'Використовуй для повторної перевірки раніше підготовлених аналізів і проєктів (за їхнім реєстром джерел). До 8 актів за виклик.',
      inputSchema: {
        acts: z
          .array(
            z.object({
              nreg: z.string().min(1).describe('Код документа nreg'),
              edition: z.string().optional().describe('Редакція, на яку спирався документ (РРРРММДД або ДД.ММ.РРРР)'),
            }),
          )
          .min(1)
          .max(8),
      },
      annotations: { title: 'Перевірка редакцій', ...READ_ONLY },
    },
    async ({ acts }) => {
      try {
        const out = [];
        let changed = 0;
        // Портал не відповідає: акти, звірені лише зі збереженою копією, і акти, яких не звірено зовсім.
        const copies = new Copies();
        const saved = [];
        let failed = 0;
        let silent = 0; // з них портал лише промовчав 20 секунд: що він не працює, не кажемо
        const refusals = new Map(); // чому портал не віддав картки (refusalShort) → скільки таких актів
        const mayRetry = retryInBudget({ client, started: Date.now(), budgetMs: checkBudget(client) });
        for (const [k, a] of acts.entries()) {
          try {
            const ref = parseDocRef(a.nreg);
            const known = normalizeEdition(a.edition) || ref.edition;
            const card = await client.getCard(ref.nreg, { fresh: true, mayRetry: mayRetry(acts.length - k - 1), copies });
            const s = summarizeCard(card);
            const lines = [`${s.nreg} — ${s.title}`, `   Статус: ${statusByCard(s)}`];
            if (s.copy) saved.push(copiedAct(s));
            if (s.copy && known && known >= s.currentEdition) {
              // За копією не кажемо «змін немає»: новіша редакція могла з'явитися після того, як її збережено.
              const have = `${copyWords(s.copy)} поточна редакція`;
              lines.push(known === s.currentEdition
                ? `   Редакція в документі ${fmtDate(known)}: ${have} — та сама. Чи немає новішої, не перевірено.`
                : `   Редакція в документі ${fmtDate(known)}: ${have} — раніша, від ${fmtDate(s.currentEdition)}. Чи набрала чинності редакція від ${fmtDate(known)}, не перевірено.`);
            } else if (known) {
              const same = known === s.currentEdition;
              if (!same) changed += 1;
              lines.push(
                same
                  ? `   Редакція в документі ${fmtDate(known)} = поточна. Змін немає.`
                  : `   ЗМІНИЛОСЬ: у документі редакція від ${fmtDate(known)}, поточна${s.copy ? ` ${copyWords(s.copy)}` : ''} — від ${fmtDate(s.currentEdition)}${s.currentBasis ? ` (підстава ${basisLabel(s.currentBasis)})` : ''}.`,
              );
              if (!same) {
                const between = s.editions.filter((e) => e.date > known && e.date <= (s.currentEdition || e.date));
                if (between.length) lines.push(`   Редакції після ${fmtDate(known)}: ${between.map((e) => `${fmtDate(e.date)}${e.basis ? ` (підстава ${basisLabel(e.basis)})` : ''}`).join('; ')}`);
                lines.push('   Щоб побачити, що змінилося, порівняйте потрібні статті двох редакцій через get_act_text (параметр edition).');
              }
            } else {
              lines.push(`   Поточна редакція${s.copy ? ` ${copyWords(s.copy)}` : ''}: від ${fmtDate(s.currentEdition)}`);
            }
            if (s.futureEditions.length) lines.push(`   Майбутні редакції: ${futureEditionsText(s.futureEditions)}`);
            lines.push(`   ${s.link}`);
            out.push(lines.join('\n'));
          } catch (err) {
            if (isOutage(err)) failed += 1;
            if (err?.slow) silent += 1;
            const why = refusalShort(err);
            if (why) refusals.set(why, (refusals.get(why) ?? 0) + 1);
            const again = err?.kind === 'rate_limited' ? '' : `повторіть перевірку ${err?.status === 403 ? 'пізніше' : 'за кілька хвилин'} або `;
            const refused = (portalRefused(err) || isOutage(err)) && !err.conflict && err.noCopy !== 'unchecked' // у цих двох посилання вже є в самій причині
              ? `\n   Це не означає, що акта немає: ${again}відкрийте акт на офіційному сайті самостійно: ${siteLink(err.doc?.nreg || a.nreg)}`
              : '';
            out.push(`${a.nreg} — не вдалося перевірити: ${err.message}${refused}`);
          }
        }
        const outage = [saved.length ? `за збереженою копією (чи немає новіших редакцій, не перевірено): ${saved.length}` : '', silent ? `не вдалося перевірити, бо ${downWhy('slow')}: ${silent}` : '', failed > silent ? `не вдалося перевірити, бо портал не відповідає: ${failed - silent}` : '', ...[...refusals].map(([why, n]) => `не вдалося перевірити, бо ${why}: ${n}`)].filter(Boolean).map((x) => `; ${x}`).join('');
        return ok([...(saved.length ? [copiesLine(saved, acts.length)] : []), `Перевірено актів: ${acts.length - failed - [...refusals.values()].reduce((s, n) => s + n, 0)}; змінилось: ${changed}${outage}.`, '', ...out].join('\n'));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'check_project',
    {
      title: 'Перевірка проєкту акта одним викликом',
      description:
        'Почни з цього інструмента, коли людина просить перевірити проєкт акта. Один виклик перевіряє посилання на акти, цитати норм, інструкції змін, ' +
        'посилання інших норм на те, що проєкт виключає чи перенумеровує, і порівняльну таблицю (table), якщо вона є. ' +
        'Відповідь — один звіт: підсумок першим рядком, далі «Виправити» (де в проєкті, що не так, що зробити), «Перевірити самостійно» (чого сервер не зміг), ' +
        '«Без зауважень» і «За якими текстами перевірено» (редакції з посиланнями). Звіт подай людині без змін: не скорочуй «Перевірити самостійно», ' +
        'не дописуй власних оцінок у «Виправити» і не називай перевіреним того, чого сервер не перевірив. Він є і в полі reportText даних; там само — повні відповіді окремих перевірок. ' +
        'Змісту змін інструмент не оцінює і нової порівняльної таблиці не складає (make_comparison_table). Подробиці одного пункту — check_amendments, check_references, check_amendment_effects. ' +
        'Один виклик перевіряє стільки актів, скільки встигає (~40 с). Лише якщо перший рядок просить повторити перевірку, виклич інструмент ще раз з тим самим текстом (перевірене береться з кешу). ' +
        'Якщо там інша причина — вичерпано добовий ліміт, немає тексту акта — не повторюй: передай її людині разом зі звітом.',
      inputSchema: {
        text: z.string().min(1).describe('Увесь текст проєкту акта: вступна частина, зміни й додатки (разом із таблицею — до 200 000 символів)'),
        table: z
          .string()
          .optional()
          .describe('Порівняльна таблиця, вставлена з Word як текст: клітинки через табуляцію, рядки таблиці — з нового рядка; рядок із назвою акта («Порядок …, затверджений постановою … від … № …») — перед його положеннями'),
        date: z.string().optional().describe('Дата набрання чинності проєктом (ДД.ММ.РРРР або РРРРММДД): перевіряти в редакціях, чинних на цю дату. Без неї — поточні редакції'),
      },
      annotations: { title: 'Перевірка проєкту', ...READ_ONLY },
    },
    async ({ text, table, date }, extra) => {
      try {
        const started = Date.now();
        const size = text.length + (table?.length || 0);
        if (size > CHECK_MAX_CHARS) {
          return ok(`Проєкт і таблиця задовгі: ${size} символів (найбільше ${CHECK_MAX_CHARS}). Передайте їх частинами — наприклад, по актах, до яких вносяться зміни.`);
        }
        let ymd = null;
        try {
          ymd = date ? normalizeEdition(date) : null;
        } catch {
          ymd = null;
        }
        if (date && !ymd) return ok(`Не вдалося прочитати дату «${date}». Вкажіть її як ДД.ММ.РРРР або РРРРММДД.`);
        const [state, linksState] = await Promise.all([index.ensure(), linkStore.ensure({ waitMs: 20000 }).catch(() => 'failed')]);
        if (state !== 'ready') {
          return ok(
            state === 'building'
              ? 'Перелік документів бази ще завантажується (~50 МБ, до кількох хвилин). Без нього акти не можна визначити однозначно — повторіть виклик трохи згодом.'
              : `Перелік документів бази недоступний${loadNote(index)}. Без нього проєкт перевірити не можна.`,
          );
        }
        const dicts = await client.getDicts();
        const token = extra?._meta?.progressToken;
        const onProgress = (done, total, message) => {
          if (token === undefined || !extra?.sendNotification) return;
          extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } }).catch(() => {});
        };
        // Очікування переліків — у тому самому ліміті часу, що й перевірка.
        const budgetMs = checkBudget(client) - (Date.now() - started);
        const view = projectView(await checkProject({ text, table: table || null, date: ymd, client, index, links: linkStore, linksState, dicts, budgetMs, onProgress }));
        const report = projectText(view);
        // reportText першим: деякі асистенти бачать лише дані відповіді й читають їх від початку.
        return checked(report, { reportText: report, ...view });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'check_references',
    {
      title: 'Перевірка посилань на акти в тексті',
      description:
        'Знаходить у тексті проєкту акта або висновку згадки актів України (закони, кодекси, Конституція, постанови й розпорядження КМУ, укази, накази, ' +
        'рішення: вид, дата, номер, назва в лапках, реєстрація в Мін\'юсті) і згадані структурні елементи («пункт 3 частини першої статті 23»). ' +
        'Для кожної згадки: nreg, статус, чи збігаються реквізити й назва з базою, чи існує елемент у редакції, посилання на редакцію; окремо — нерозпізнані згадки. ' +
        'Цитати норм у лапках поруч зі згадкою («статтею 5 Закону … визначено, що «…»») звіряє з офіційним текстом: дослівно, з відмінностями (обидва тексти), ' +
        'в іншому місці акта, застаріла (так було до змін), немає; переказ без лапок не перевіряє. ' +
        'Готова «Довідка про перевірку» — на початку відповіді й у полі summaryText даних: подай її людині дослівно. ' +
        'Акти ЄС лише перелічуються. Портал віддає документ раз на кілька секунд, тому один виклик перевіряє стільки актів, скільки встигає (~40 с); ' +
        'лише якщо відповідь про це просить, виклич інструмент ще раз з тим самим текстом (перевірене береться з кешу).',
      inputSchema: {
        text: z.string().min(1).describe('Текст проєкту акта або висновку (до 200 000 символів)'),
        date: z.string().optional().describe('Дата, на яку перевіряти (ДД.ММ.РРРР або РРРРММДД): редакції, чинні на цю дату. Без неї — поточні редакції'),
      },
      annotations: { title: 'Перевірка посилань', ...READ_ONLY },
    },
    async ({ text, date }, extra) => {
      try {
        if (text.length > CHECK_MAX_CHARS) {
          return ok(`Текст задовгий: ${text.length} символів (найбільше ${CHECK_MAX_CHARS}). Передайте його частинами — наприклад, по розділах.`);
        }
        let ymd = null;
        try {
          ymd = date ? normalizeEdition(date) : null;
        } catch {
          ymd = null;
        }
        if (date && !ymd) return ok(`Не вдалося прочитати дату «${date}». Вкажіть її як ДД.ММ.РРРР або РРРРММДД.`);
        const state = await index.ensure();
        if (state !== 'ready') {
          return ok(
            state === 'building'
              ? 'Перелік документів бази ще завантажується (~50 МБ, до кількох хвилин). Без нього акти не можна визначити однозначно — повторіть виклик трохи згодом.'
              : `Перелік документів бази недоступний${loadNote(index)}. Без нього посилання перевірити не можна.`,
          );
        }
        const { dicts, budgetMs } = await dictsInBudget(client);
        const token = extra?._meta?.progressToken;
        const onProgress = (done, total, message) => {
          if (token === undefined || !extra?.sendNotification) return;
          extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } }).catch(() => {});
        };
        const rep = await checkReferences({ text, date: ymd, client, index, dicts, budgetMs, onProgress });
        const view = reportView(rep);
        return checked(reportText(view), view);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'check_amendments',
    {
      title: 'Перевірка інструкцій змін до актів',
      description:
        'Перевіряє проєкт змін до актів України: розбирає інструкції («у пункті 3 слова «…» замінити словами «…»», «викласти в такій редакції», ' +
        '«доповнити пунктом 5¹ такого змісту», «виключити», «вважати відповідно …»), визначає змінюваний акт і елемент і перевіряє в офіційному тексті редакції: ' +
        'чи є елемент, чи трапляються слова рівно один раз, чи узгоджена нумерація. Для кожної інструкції — статус, eId елемента, дата редакції й посилання; ' +
        'попередження про майбутні редакції, що зачіпають елемент; нерозпізнане — окремим списком. ' +
        'З параметром table звіряє порівняльну таблицю: колонку «Зміст положення акта законодавства» — з офіційним текстом, колонку «Зміст відповідного положення проєкту акта» — з текстом після застосування змін. ' +
        'Один виклик перевіряє стільки актів, скільки встигає (~40 с); лише якщо відповідь про це просить, виклич інструмент ще раз з тим самим текстом.',
      inputSchema: {
        text: z.string().min(1).describe('Текст змін (наприклад «ЗМІНИ, що вносяться до …» або розділ проєкту закону з інструкціями змін), до 200 000 символів'),
        table: z
          .string()
          .optional()
          .describe('Порівняльна таблиця, вставлена з Word як текст: клітинки через табуляцію, рядки таблиці — з нового рядка; рядок із назвою акта («Порядок …, затверджений постановою … від … № …») — перед його положеннями'),
        date: z.string().optional().describe('Дата набрання чинності змінами (ДД.ММ.РРРР або РРРРММДД): перевіряти в редакції, чинній на цю дату. Без неї — поточна редакція'),
      },
      annotations: { title: 'Перевірка змін', ...READ_ONLY },
    },
    async ({ text, table, date }, extra) => {
      try {
        const size = text.length + (table?.length || 0);
        if (size > CHECK_MAX_CHARS) {
          return ok(`Текст змін і таблиця задовгі: ${size} символів (найбільше ${CHECK_MAX_CHARS}). Передайте їх частинами — наприклад, по актах, до яких вносяться зміни.`);
        }
        let ymd = null;
        try {
          ymd = date ? normalizeEdition(date) : null;
        } catch {
          ymd = null;
        }
        if (date && !ymd) return ok(`Не вдалося прочитати дату «${date}». Вкажіть її як ДД.ММ.РРРР або РРРРММДД.`);
        const state = await index.ensure();
        if (state !== 'ready') {
          return ok(
            state === 'building'
              ? 'Перелік документів бази ще завантажується (~50 МБ, до кількох хвилин). Без нього змінювані акти не можна визначити однозначно — повторіть виклик трохи згодом.'
              : `Перелік документів бази недоступний${loadNote(index)}. Без нього зміни перевірити не можна.`,
          );
        }
        const { dicts, budgetMs } = await dictsInBudget(client);
        const token = extra?._meta?.progressToken;
        const onProgress = (done, total, message) => {
          if (token === undefined || !extra?.sendNotification) return;
          extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } }).catch(() => {});
        };
        const rep = await amend.checkAmendments({ text, table: table || null, date: ymd, client, index, dicts, budgetMs, onProgress });
        const view = amend.reportView(rep);
        return checked(amend.reportText(view), view);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'check_amendment_effects',
    {
      title: 'Наслідки змін для інших актів',
      description:
        'Для елементів, які проєкт виключає, перенумеровує («вважати відповідно …») чи викладає в новій редакції, показує посилання на них: у самому змінюваному акті ' +
        "та в актах, що на нього посилаються за офіційним набором зв'язків links.csv (у всій базі не шукає). Для кожного посилання — акт, статус, дата редакції з посиланням, " +
        'місце в акті та уривок. Розбір змін — той самий, що в check_amendments (враховано лише зміни, які сервер зміг застосувати). ' +
        `Переглядає не більше ${PER_ACT_LIMIT} пов'язаних актів на змінюваний акт і ${TOTAL_LIMIT} на весь текст змін: спершу з кешу, далі чинні (новіші першими), потім ще не чинні; нечинні лише рахує. ` +
        "Що не переглянуто (ліміт часу, межа, неповний перелік зв'язків), відповідь називає окремо і тоді не стверджує, що посилань немає. " +
        'Знайдені посилання стануть битими чи вказуватимуть не на той пункт — це зауваження до проєкту. ' +
        'Один виклик переглядає стільки актів, скільки встигає (~40 с); якщо щось не переглянуто через час, виклич інструмент ще раз з тим самим текстом — переглянуте береться з кешу.',
      inputSchema: {
        text: z.string().min(1).describe('Текст змін (той самий, що для check_amendments), до 200 000 символів'),
        date: z.string().optional().describe('Дата набрання чинності змінами (ДД.ММ.РРРР або РРРРММДД): змінюваний акт — у редакції, чинній на цю дату. Без неї — поточна редакція'),
      },
      annotations: { title: 'Наслідки змін', ...READ_ONLY },
    },
    async ({ text, date }, extra) => {
      try {
        if (text.length > CHECK_MAX_CHARS) {
          return ok(`Текст змін задовгий: ${text.length} символів (найбільше ${CHECK_MAX_CHARS}). Передайте його частинами — наприклад, по актах, до яких вносяться зміни.`);
        }
        let ymd = null;
        try {
          ymd = date ? normalizeEdition(date) : null;
        } catch {
          ymd = null;
        }
        if (date && !ymd) return ok(`Не вдалося прочитати дату «${date}». Вкажіть її як ДД.ММ.РРРР або РРРРММДД.`);
        const [state, linksState] = await Promise.all([index.ensure(), linkStore.ensure({ waitMs: 20000 }).catch(() => 'failed')]);
        if (state !== 'ready') {
          return ok(
            state === 'building'
              ? 'Перелік документів бази ще завантажується (~50 МБ, до кількох хвилин). Без нього змінювані акти не можна визначити однозначно — повторіть виклик трохи згодом.'
              : `Перелік документів бази недоступний${loadNote(index)}. Без нього наслідки змін перевірити не можна.`,
          );
        }
        const { dicts, budgetMs } = await dictsInBudget(client);
        const token = extra?._meta?.progressToken;
        const onProgress = (done, total, message) => {
          if (token === undefined || !extra?.sendNotification) return;
          extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } }).catch(() => {});
        };
        const res = await checkAmendmentEffects({ text, date: ymd, client, index, links: linkStore, linksState, dicts, budgetMs, onProgress });
        const view = effectsView(res);
        return checked(effectsText(view, { stopKind: res.stopKind }), view);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'make_comparison_table',
    {
      title: 'Порівняльна таблиця до проєкту акта',
      description:
        'Складає порівняльну таблицю до проєкту акта, що вносить зміни до інших актів: колонка «Зміст положення акта законодавства» — офіційний текст чинної редакції ' +
        '(або редакції на date), колонка «Зміст відповідного положення проєкту акта» — той самий текст після застосування змін із проєкту; змінені слова виділено жирним, ' +
        'незмінені абзаци замінено «…», нове положення — «Положення відсутнє», виключене — «Положення виключено». Зміни, які сервер не зміг застосувати (немає елемента чи слів, ' +
        'не розпізнано), не вигадуються: рядок з офіційним текстом і позначкою «Не складено автоматично», нерозпізнане — переліком під таблицею. ' +
        'Розбір і застосування змін — ті самі, що в check_amendments. Один виклик опрацьовує стільки актів, скільки встигає (~40 с); лише якщо відповідь про це просить, виклич інструмент ще раз з тим самим текстом. ' +
        'Таблицю подай людині без змін; рядки «Не складено автоматично» і зміни, що «до таблиці не увійшли», людина заповнює сама — не дописуй їх із пам\'яті чи з тексту змін.',
      inputSchema: {
        text: z.string().min(1).describe('Текст змін (наприклад «ЗМІНИ, що вносяться до …» або розділ проєкту з інструкціями змін), до 200 000 символів'),
        date: z.string().optional().describe('Дата набрання чинності змінами (ДД.ММ.РРРР або РРРРММДД): ліва колонка — редакція, чинна на цю дату. Без неї — поточна редакція'),
        title: z.string().optional().describe('Назва проєкту для заголовка таблиці в родовому відмінку, наприклад «постанови Кабінету Міністрів України «Про внесення змін до …»»'),
      },
      annotations: { title: 'Порівняльна таблиця', ...READ_ONLY },
    },
    async ({ text, date, title }, extra) => {
      try {
        if (text.length > CHECK_MAX_CHARS) {
          return ok(`Текст змін задовгий: ${text.length} символів (найбільше ${CHECK_MAX_CHARS}). Передайте його частинами — наприклад, по актах, до яких вносяться зміни.`);
        }
        let ymd = null;
        try {
          ymd = date ? normalizeEdition(date) : null;
        } catch {
          ymd = null;
        }
        if (date && !ymd) return ok(`Не вдалося прочитати дату «${date}». Вкажіть її як ДД.ММ.РРРР або РРРРММДД.`);
        const state = await index.ensure();
        if (state !== 'ready') {
          return ok(
            state === 'building'
              ? 'Перелік документів бази ще завантажується (~50 МБ, до кількох хвилин). Без нього змінювані акти не можна визначити однозначно — повторіть виклик трохи згодом.'
              : `Перелік документів бази недоступний${loadNote(index)}. Без нього таблицю скласти не можна.`,
          );
        }
        const { dicts, budgetMs } = await dictsInBudget(client);
        const token = extra?._meta?.progressToken;
        const onProgress = (done, total, message) => {
          if (token === undefined || !extra?.sendNotification) return;
          extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } }).catch(() => {});
        };
        const rep = await makeComparisonTable({ text, title: title || null, date: ymd, client, index, dicts, budgetMs, onProgress });
        const view = tableReportView(rep);
        return checked(tableReportText(view), view);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'draft_amendments',
    {
      title: 'Текст змін з нової редакції',
      description:
        'Для власного проєкту: людина дає акт, елемент і його нову редакцію (як елемент має звучати) — сервер складає текст змін до акта ' +
        '(«Внести до … такі зміни: у пункті 5 слово «…» замінити словом «…»; …»): кілька змін слів — окремими інструкціями, понад 3 зміни в елементі ' +
        'чи змінено більше третини тексту — «викласти в такій редакції», порожня нова редакція — «виключити». Складений текст сервер розбирає тим самим ' +
        'розбором, що check_amendments, застосовує до офіційного тексту чинної редакції (або редакції на date) і перевіряє, що результат збігається з наданою ' +
        'редакцією; додає порівняльну таблицю й попередження про майбутні редакції цих елементів. Нові елементи («доповнити пунктом …») і перенумерацію поки не складає. ' +
        'Текст змін і таблицю подай людині без змін; що позначено «НЕ СКЛАДЕНО» — так і скажи, інструкцій змін сам не складай.',
      inputSchema: {
        nreg: z.string().min(1).describe('Код документа nreg змінюваного акта або посилання zakon.rada.gov.ua'),
        changes: z
          .array(
            z.object({
              element: z.string().min(1).describe('Елемент акта: «пункт 5», «пункт 5 Порядку», «частина друга статті 23», «підпункт 3 пункту 4», «абзац другий пункту 7»'),
              text: z.string().describe('Нова редакція елемента — повний текст, як він має звучати (з номером або без); порожній рядок — виключити елемент'),
            }),
          )
          .min(1)
          .max(MAX_CHANGES)
          .describe(`Зміни до елементів одного акта, до ${MAX_CHANGES} за виклик`),
        date: z.string().optional().describe('Дата набрання чинності змінами (ДД.ММ.РРРР або РРРРММДД): зміни складаються до редакції, чинної на цю дату. Без неї — поточна редакція'),
      },
      annotations: { title: 'Текст змін', ...READ_ONLY },
    },
    async ({ nreg, changes, date }) => {
      try {
        let ymd = null;
        try {
          ymd = date ? normalizeEdition(date) : null;
        } catch {
          ymd = null;
        }
        if (date && !ymd) return ok(`Не вдалося прочитати дату «${date}». Вкажіть її як ДД.ММ.РРРР або РРРРММДД.`);
        if (changes.reduce((n, c) => n + c.text.length, 0) > CHECK_MAX_CHARS) return ok(`Нові редакції задовгі (найбільше ${CHECK_MAX_CHARS} символів разом). Передайте їх частинами.`);
        const ref = parseDocRef(nreg);
        // Перелік документів — щоб розбір упізнав кодекси за назвою і щоб перевірити, чи впізнає він акт у першому рядку;
        // якщо переліку немає, текст змін однаково складається (кодекси тоді не перевіряються — відповідь про це скаже).
        const idx = (await index.ensure()) === 'ready' ? index : null;
        const { dicts, budgetMs } = await dictsInBudget(client);
        const rep = await draftAmendments({ nreg: ref.nreg, changes, date: ymd, client, index: idx, dicts, budgetMs });
        const view = draftView(rep);
        return checked(draftText(view), view);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'list_recent_updates',
    {
      title: 'Нещодавно оновлені документи',
      description:
        'Стрічка документів, які нещодавно додано або змінено в базі (офіційна стрічка оновлень порталу). ' +
        'Можна відфільтрувати за переліком nreg (чи змінилось щось із моїх актів) або за словами в назві.',
      inputSchema: {
        nregs: z.array(z.string()).optional().describe('Лише ці коди документів'),
        query: z.string().optional().describe('Слова в назві'),
        limit: z.number().int().min(1).max(200).optional().describe('Скільки рядків повернути (типово 30)'),
      },
      annotations: { title: 'Оновлення бази', ...READ_ONLY },
    },
    async ({ nregs, query, limit }) => {
      try {
        let rows = await client.getUpdates();
        const total = rows.length;
        if (nregs?.length) {
          const set = new Set(nregs.map((n) => parseDocRef(n).nreg));
          rows = rows.filter((r) => set.has(r.nreg));
        }
        if (query) {
          const q = query.toLowerCase();
          rows = rows.filter((r) => r.title.toLowerCase().includes(q));
        }
        const shown = rows.slice(0, limit ?? 30);
        if (!shown.length) return ok(`У стрічці оновлень (${total} записів) збігів немає.`);
        return ok(
          [
            `Стрічка оновлень: ${total} записів; збігів: ${rows.length}${rows.length > shown.length ? `, показано ${shown.length}` : ''}.`,
            ...shown.map((r) => `${r.title}${r.card && r.card !== r.nreg ? ` — ${r.card}` : ''}\n   nreg ${r.nreg} | ${r.status}${r.edition ? ` | редакція від ${fmtDate(r.edition)}` : ''}${r.publication ? ` | ${r.publication}` : ''}\n   ${siteLink(r.nreg, r.edition)}`),
          ].join('\n'),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'service_status',
    {
      title: 'Стан сервера',
      description:
        'Показує, скільки запитів до порталу зроблено сьогодні, ліміти, паузу між запитами, коли портал востаннє віддав картку й текст акта і коли відповів помилкою, ' +
        'стан локального переліку документів і теку кешу. Запитів до порталу не робить.',
      inputSchema: {},
      annotations: { title: 'Стан сервера', ...READ_ONLY, openWorldHint: false },
    },
    async () => {
      const u = client.usageInfo();
      const q = client.keyUsageInfo(currentKey());
      const portal = client.portalState();
      const refusals = refusalsLine(client.portalLog.today(), client.pause.read());
      const lastError = ({ lastError: e }) => (e ? `; остання помилка: ${e.pause ? 'HTTP 429' : e.message}` : '');
      const docs = index.docs ? `${index.docs.length} документів (файл від ${index.loadedFrom?.toISOString().slice(0, 10)})` : index._building ? 'завантажується' : 'ще не завантажено';
      return ok(
        [
          `ua-legislation-mcp ${VERSION}`,
          `Портал: ${client.cfg.baseUrl}`,
          portalStateLine('картки актів', portal.card),
          portalStateLine('тексти актів', portal.text),
          ...(refusals ? [refusals] : []),
          `Запитів сьогодні: ${u.requests} з ${u.requestLimit}; обсяг: ${u.megabytes} з ${u.megabyteLimit} МБ`,
          ...(q.limit ? [`Ваша квота на сьогодні: ${q.requests} з ${q.limit} запитів до порталу (те, що вже є в кеші, — без обмежень)`] : []),
          `Пауза між запитами: ${u.paceSeconds} с`,
          `Локальний перелік документів: ${docs}${lastError(index)}`,
          `Набір зв'язків links.csv: ${linkStore.table ? `${linkStore.table.count} зв'язків${linkStore.dataDate() ? ` (оновлено ${linkStore.dataDate().toISOString().slice(0, 10)})` : ''}` : linkStore.building ? 'завантажується' : 'ще не завантажено'}${lastError(linkStore)}`,
          ...(preloadStatus ? await preloadStatus() : []),
          ...(extraGuides.length ? [`Методики органу (get_guide): ${extraGuides.map((g) => g.topic).join(', ')}`] : []),
          `Кеш: ${client.cfg.cacheDir}${client.cacheWarning ? ` (${client.cacheWarning})` : ''}`,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'get_guide',
    {
      title: 'Методика роботи з проєктами актів',
      description:
        'Повертає методику (порядок роботи, будову результату, формулювання): ' +
        GUIDE_TOPICS.map((t) => `«${t}» — ${GUIDES[t].title.toLowerCase()}`).join('; ') +
        (extraGuides.length ? `; методики органу на цьому сервері: ${extraGuides.map((g) => `«${g.topic}» — ${g.title}`).join('; ')}` : '') +
        '. Виклич перед підготовкою висновку на проєкт акта чи перевіркою проєкту змін, якщо такої навички в тебе ще немає, і дотримуйся її. ' +
        'До порталу не звертається.',
      inputSchema: {
        topic: z
          .enum([...GUIDE_TOPICS, ...extraGuides.map((g) => g.topic)])
          .describe(
            'vysnovok — висновок на чужий проєкт; perevirka — перевірка проєкту змін; dzherela — офіційні джерела й цитування' +
              (extraGuides.length ? `; ${extraGuides.map((g) => `${g.topic} — методика органу: ${hasDescriptions ? g.title : g.description || g.title}`).join('; ')}` : ''),
          ),
      },
      annotations: { title: 'Методика', ...READ_ONLY, openWorldHint: false },
    },
    async ({ topic }) => {
      const text = guideText(topic, extraGuides);
      if (text === null) return { content: [{ type: 'text', text: `Методику «${topic}» не знайдено в цій збірці сервера. Працюй за правилами з інструкцій сервера.` }], isError: true };
      return ok(text);
    },
  );

  if (feedbackFile) {
    const list = (o) => Object.entries(o).map(([k, v]) => `${k} — ${v}`).join('; ');
    server.registerTool(
      'send_feedback',
      {
        title: 'Відгук про роботу з сервером',
        description:
          'Записує короткий відгук людини для розробників цього сервера: що робили, чи допомогло, що довелося виправляти чи доуточнювати. ' +
          'Виклич лише за згодою людини, показавши їй запис. Без тексту проєкту, назв документів, прізвищ і службових відомостей. ' +
          'До порталу не звертається; записується на цьому сервері разом із номером ключа доступу.',
        inputSchema: {
          scenario: z.enum(Object.keys(FEEDBACK_SCENARIOS)).describe(`Що робили: ${list(FEEDBACK_SCENARIOS)}`),
          useful: z.enum(Object.keys(FEEDBACK_USEFUL)).describe(`Чи допоміг результат: ${list(FEEDBACK_USEFUL)}`),
          fixes: z
            .array(z.enum(Object.keys(FEEDBACK_FIXES)))
            .min(1)
            .max(Object.keys(FEEDBACK_FIXES).length)
            .describe(`Що людині довелося виправляти чи доуточнювати (одне або кілька): ${list(FEEDBACK_FIXES)}`),
          time_saved: z.enum(Object.keys(FEEDBACK_TIME)).optional().describe(`Скільки часу зекономлено — лише якщо людина сама це сказала: ${list(FEEDBACK_TIME)}`),
          comment: z
            .string()
            .max(COMMENT_MAX)
            .optional()
            .describe(`Одне-два речення своїми словами, до ${COMMENT_MAX} символів: що саме не так чи чого бракувало. Без цитат із документа, назв і прізвищ`),
        },
        annotations: { title: 'Відгук', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async (args) => {
        const rec = feedbackRecord(args, { key: currentKey(), version: VERSION });
        try {
          writeFeedback(feedbackFile, rec);
        } catch (err) {
          // Завжди в stderr (не лише з RADA_DEBUG): адміністратор має побачити, що відгуки губляться.
          process.stderr.write(`[ua-legislation-mcp] feedback not written: ${err.message}\n`);
          // Шлях до файлу на сервері людині не показуємо (він є в err.message) — подробиці в журналі сервера.
          const why = err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS' ? 'сервер не має права запису у файл відгуків' : 'помилка запису на сервері';
          return { content: [{ type: 'text', text: `Відгук не записано: ${why}. Скажіть про це адміністраторові сервера.` }], isError: true };
        }
        const lines = [
          'Відгук записано. Дякуємо — він допоможе зробити сервер кориснішим.',
          `Що робили: ${FEEDBACK_SCENARIOS[rec.scenario]}; чи допомогло: ${FEEDBACK_USEFUL[rec.useful]}.`,
          `Що виправляли: ${rec.fixes.map((f) => FEEDBACK_FIXES[f]).join('; ')}.`,
        ];
        if (rec.time_saved) lines.push(`Зекономлено: ${FEEDBACK_TIME[rec.time_saved]}.`);
        if (rec.comment) lines.push(`Коментар: ${rec.comment}`);
        return ok(lines.join('\n'));
      },
    );
  }

  if (usageReport) {
    server.registerTool(
      'usage_report',
      {
        title: 'Зведення роботи сервера',
        description:
          'Зведення для того, хто веде цей сервер: коли портал Ради не відповідав (час київський) і як сервером користувалися за останні дні — ' +
          'скільки ключів працювало, які інструменти, помилки, обриви, відмови порталу. Лише числа, назви інструментів і номери ключів. ' +
          'Подай без змін; «не перевірялося» і «нічого не відомо» не означають, що збоїв не було. До порталу не звертається.',
        inputSchema: { days: z.number().int().min(1).max(31).default(7).describe('За скільки останніх днів, 1–31 (типово 7)') },
        annotations: { title: 'Зведення роботи сервера', ...READ_ONLY, openWorldHint: false },
      },
      async ({ days }) => {
        try {
          return ok(usageReport({ days, tools: toolNames }));
        } catch (err) {
          // Причина (у ній може бути шлях на сервері) — лише в журналі сервера.
          process.stderr.write(`[ua-legislation-mcp] usage report failed: ${err.message}\n`);
          return { content: [{ type: 'text', text: 'Зведення не складено: помилка на сервері. Причина — у журналі сервера.' }], isError: true };
        }
      },
    );
  }

  if (compat) {
    // Сумісність із ChatGPT (deep research, company knowledge): інструменти search і fetch.
    server.registerTool(
      'search',
      {
        title: 'Search Ukrainian legislation',
        description:
          'Пошук нормативно-правових актів України в офіційній базі «Законодавство України» (Search Ukrainian legislation by title words, number or date). ' +
          'Returns ids (nreg) for the fetch tool.',
        inputSchema: { query: z.string().min(1).describe('Search query: title words, act number or date') },
        annotations: { title: 'Search', ...READ_ONLY },
      },
      async ({ query }) => {
        try {
          const r = await searchActs(query, { limit: 10 });
          let items = [];
          if (r.mode === 'index') items = r.docs.map((d) => ({ id: d.nreg, title: `${d.title} (${statusLabel(d.status)}${d.edition ? `, ред. від ${fmtDate(d.edition)}` : ''})`, url: siteLink(d.nreg, d.edition || null) }));
          else if (r.found.nreg) items = [{ id: r.found.nreg, title: r.found.nreg, url: siteLink(r.found.nreg) }];
          else items = r.found.candidates.map((c) => ({ id: c.nreg, title: c.title, url: siteLink(c.nreg) }));
          return json({ results: items });
        } catch (err) {
          return fail(err);
        }
      },
    );

    server.registerTool(
      'fetch',
      {
        title: 'Fetch act text',
        description:
          'Повертає повний офіційний текст акта за id з search (nreg; для конкретної редакції — nreg@РРРРММДД). Returns full official text with edition date and URL.',
        inputSchema: { id: z.string().min(1).describe('nreg or nreg@YYYYMMDD') },
        annotations: { title: 'Fetch', ...READ_ONLY },
      },
      async ({ id }) => {
        try {
          const ref = parseDocRef(id);
          const LIMIT = 400000;
          const cut = (text) => (text.length > LIMIT ? `${text.slice(0, LIMIT)}\n[Текст обрізано: ${text.length} символів. Для окремих статей використовуйте get_act_text.]` : text);
          let got;
          try {
            got = await client.getText(ref.nreg, ref.edition, { copies: new Copies({ listed: true }) });
          } catch (err) {
            const was = ref.edition ? null : client.previousText(ref.nreg, err); // як у get_act_text
            if (!was) throw err;
            return json({
              id: `${was.nreg}@${was.edition}`,
              title: `${was.title} (попередня редакція від ${fmtDate(was.edition)} — НЕ ЧИННА)`,
              text: `${previousHead(was, err)}\n---\n${cut(was.text)}`,
              url: siteLink(was.nreg, was.edition),
              metadata: {
                nreg: was.nreg,
                status: previousStatus(was),
                saved_copy: 'збережена попередня редакція: відтоді акт змінено',
                edition: was.edition,
                current_edition: was.current.edition,
                current_url: siteLink(was.nreg, was.current.edition),
                source: 'Законодавство України (data.rada.gov.ua)',
              },
            });
          }
          const { edition } = got;
          const s = summarizeCard(got.card);
          const text = takeText(s, got);
          const lead = s.copy ? `${copyHead(s, edition).join('\n')}\n---\n` : '';
          return json({
            id: edition ? `${s.nreg}@${edition}` : s.nreg,
            title: `${s.title} (редакція від ${fmtDate(edition)})`,
            text: `${lead}${cut(text)}`,
            url: siteLink(s.nreg, edition),
            metadata: {
              nreg: s.nreg,
              status: statusByCard(s),
              ...(s.copy && { saved_copy: copyNote(s.copy) }),
              edition: edition || '',
              future_editions: s.futureEditions.map((e) => e.date).join(','),
              future_editions_text: futureEditionsText(s.futureEditions),
              source: 'Законодавство України (data.rada.gov.ua)',
            },
          });
        } catch (err) {
          return fail(err);
        }
      },
    );
  }

  return server;
}
