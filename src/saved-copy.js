// Робота, коли портал Ради не відповідає (задача 220): збережена копія замість відмови.
// Тут — звірка копії з тим, що працює без картки, і ВСІ тексти про збій: для людини й для асистента. Змінювати їх — лише тут
// (коротке правило для асистента є ще в SERVER_INSTRUCTIONS, src/server.js, і в навичці npa-ofitsiini-dzherela, розділи 3А і 3Б).
// Правило 8 CLAUDE.md: копія ніколи не подається як перевірена; відома новіша редакція чи інший статус — відмова.

import { SITE_BASE } from './config.js';
import { fmtDate, isUndeterminedDate, siteLink, statusLabel, todayYmd } from './format.js';

/**
 * Збій порталу: HTTP 5xx, тайм-аут або обрив зв'язку. 403, 404, 429, інші 4xx, добовий ліміт і квота ключа — не збій: за них копії замість
 * відмови немає.
 */
export const isOutage = (err) => err?.name === 'RadaError' && (err.kind === 'network' || err.status >= 500);

/**
 * Збої порталу в межах ОДНОГО виклику інструмента. Об'єкт створює сам інструмент і передає в getCard, getText і peekCard (copies): це водночас
 * згода показати позначку «збережена копія» і пам'ять, щоб не питати портал про той самий акт двічі. Коли портал поспіль не віддав карток
 * двох актів (а після тайм-ауту, обриву чи 504 — одного: такої відповіді чекають до хвилини), решту прострочених карток беремо з копії, не
 * питаючи, — інакше перевірка багатьох актів ніколи не вклалася б у свою межу часу. Між викликами й людьми нічого не лишається: наступний
 * виклик знову питає портал.
 */
export class Copies {
  constructor() {
    this._acts = new Map(); // nreg → помилка порталу
    this._streak = 0;
    this._last = null;
  }

  /** Помилка, через яку картку цього акта беремо з копії без запиту; null — портал треба питати. */
  failure(nreg) {
    return this._acts.get(nreg) || (this._streak >= 2 ? this._last : null);
  }

  /** Чи був у цьому виклику збій порталу. */
  get active() {
    return this._acts.size > 0;
  }

  /** Чи в цьому виклику акт уже вирішено (портал не віддав картки або її взято з копії). */
  has(nreg) {
    return this._acts.has(nreg);
  }

  /** Акт у цьому виклику — з копії; asked: портал щойно не відповів на запит саме про нього. */
  add(nreg, err, { asked = false } = {}) {
    this._acts.set(nreg, err);
    if (!asked) return;
    this._streak += err.kind === 'network' || err.status === 504 ? 2 : 1;
    this._last = err;
  }

  /** Часу питати портал у цьому виклику вже немає, а щойно він не відповів: решту — з копій, а не «повторіть перевірку» щоразу. */
  late() {
    if (this._streak) this._streak = 2;
  }

  /** Портал віддав картку: про решту актів знову питаємо його. */
  answered() {
    this._streak = 0;
  }
}

/**
 * Чи картка цього акта візьметься зі збереженої копії без запиту до порталу — для меж часу в перевірках кількох актів. Поки портал
 * відповідає — завжди ні. late() — чи вийшов час на нові запити.
 */
export function fromCopy(client, nreg, copies, late = () => false) {
  if (!copies.active) return false;
  if (late()) copies.late();
  return Boolean(client.peekCard(nreg, copies)?.savedCopy);
}

/** Мілісекунди (або Date) → «22.12.2026» за київським часом. */
export const dayOf = (at) => fmtDate(todayYmd(new Date(at)));

/** Мілісекунди → «22.12.2026 о 14:05» за київським часом. */
export function momentOf(at) {
  const time = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));
  return `${dayOf(at)} о ${time}`;
}

const isDate = (s) => /^\d{8}$/.test(s);

/**
 * Що суперечить збереженій картці: новіша редакція чи інший статус — у переліку документів, у стрічці оновлень або в самій картці (редакція,
 * дата якої настала вже після того, як картку збережено). null — ніщо не суперечить.
 * Майбутня редакція, яку картка вже називає, — не новіша: чинною лишається та, що в копії.
 * @param {object} card — картка з кешу
 * @param {{asOf: Date, doc: object|null}|null} p.index — запис переліку документів (IndexStore.known)
 * @param {{asOf: number, rows: Array}|null} p.feed — рядки збереженої стрічки оновлень про цей акт
 * @returns {{edition?: string, status?: string, source: string}|null}
 */
export function copyConflict(card, { index = null, feed = null, today = todayYmd() } = {}) {
  const current = String(card.poddat ?? '');
  const listed = (Array.isArray(card.eds) ? card.eds : []).map((e) => String(e?.datred ?? '')).filter(isDate);
  const newer = (ed) => isDate(ed) && ed > current && !(ed > today && listed.includes(ed));
  const inIndex = index?.doc || null;
  const byIndex = inIndex && `за переліком документів від ${dayOf(index.asOf)}`;
  const byFeed = feed && `за стрічкою оновлень від ${dayOf(feed.asOf)}`;
  const found = [
    ...(inIndex && newer(String(inIndex.edition)) ? [{ edition: String(inIndex.edition), source: byIndex }] : []),
    ...(feed?.rows || []).filter((r) => newer(String(r.edition))).map((r) => ({ edition: String(r.edition), source: byFeed })),
    ...listed.filter((ed) => newer(ed)).map((ed) => ({ edition: ed, source: 'за самою збереженою карткою' })),
  ].sort((a, b) => b.edition.localeCompare(a.edition));
  if (found.length) return found[0];
  const same = (label) => label.toLowerCase() === statusLabel(card.status).toLowerCase();
  if (inIndex && Number(inIndex.status) !== Number(card.status ?? 0)) return { status: statusLabel(inIndex.status), source: byIndex };
  const row = (feed?.rows || []).find((r) => String(r.status ?? '').trim() && !same(String(r.status).trim()));
  return row ? { status: String(row.status).trim(), source: byFeed } : null;
}

// ─── Позначки ──────────────────────────────────────────────────────────────

/** «за збереженою копією від 22.12.2026» — у перевірках, біля кожного «є», «дослівно», «можна застосувати». */
export const copyWords = (copy) => `за збереженою копією від ${copy.savedOn || dayOf(copy.savedAt)}`; // savedOn — у даних відповіді (copyView)

/** Та сама позначка як додаток до слова; копії немає — порожньо, тож відповідь за роботи порталу не змінюється. */
export const copyMark = (copy) => (copy ? ` — ${copyWords(copy)}` : '');

/** Статус у картці й шапці тексту: «Чинний (за карткою від 22.12.2026)». */
export const statusByCard = (summary) => (summary.copy ? `${statusLabel(summary.status.code)} (за карткою від ${dayOf(summary.copy.savedAt)})` : summary.status.label);

/** Що сказали про новіші редакції перелік і стрічка — у дужках першого рядка. Називаємо лише те, з чим справді звірено, і його дату. */
function knownNote({ indexDate, feedDate }) {
  const feed = feedDate ? `стрічкою оновлень від ${dayOf(feedDate)}` : '';
  if (!indexDate) return `за ${feed} — немає; у переліку документів цього акта немає`;
  return `за переліком від ${dayOf(indexDate)}${feed ? ` і ${feed}` : ''} — немає`;
}

const DOWN = 'Портал Ради зараз не відповідає.';

/** Перший рядок відповіді про один акт. edition — редакція, текст чи картку якої показано. */
export function copyLine(copy, edition) {
  const ed = !edition ? 'редакції в картці не названо' : isUndeterminedDate(edition) ? 'редакція, дату якої ще не визначено' : `редакція від ${fmtDate(edition)}`;
  return `${DOWN} Це збережена копія: ${ed}, отримано ${dayOf(copy.savedAt)}. Чи немає новішої редакції, не перевірено (${knownNote(copy)}).`;
}

/**
 * Другий рядок: посилання на поточну сторінку акта — без дати, бо за датою сайт покаже ту саму редакцію, що й копія. Просили редакцію за датою
 * (не поточну в копії) — звіряти нема чого: редакції незмінні.
 */
export const checkLine = (nreg) => `Щоб звірити, чи немає новішої редакції, відкрийте поточну сторінку акта й подивіться дату редакції в шапці: ${siteLink(nreg)}`;

/** Початок відповіді про один акт із копії: рядок про збій і, якщо показано поточну редакцію, посилання для звірки. */
export const copyHead = (summary, edition = summary.currentEdition) => [copyLine(summary.copy, edition), ...(edition === summary.currentEdition ? [checkLine(summary.nreg)] : [])];

const SHOW_COPIES = 10;

/** Акт для copiesLine: за підсумком картки (summarizeCard) і редакцією, яку перевірено. Без копії — null. */
export const copiedAct = (summary, edition = summary?.currentEdition) => (summary?.copy ? { nreg: summary.nreg, title: summary.title, edition, copy: summary.copy } : null);

/** «; з них за збереженою копією: 2» — для рядків із підрахунками. */
export const copyCount = (n) => (n ? `; з них за збереженою копією: ${n}` : '');

/**
 * Початок перевірки кількох актів: скільки з них — за збереженою копією і які саме; другим рядком — поточні сторінки цих актів для звірки. '' — копій немає.
 * @param {Array<{nreg: string, title: string, edition: string|null, copy: object}>} copies — див. copiedAct
 * @param {number} total — скільки актів перевірено всього
 */
export function copiesLine(copies, total) {
  if (!copies.length) return '';
  const list = copies.slice(0, SHOW_COPIES).map((x) => `«${x.title.length > 80 ? `${x.title.slice(0, 79)}…` : x.title}» (${x.nreg}; ${x.edition && !isUndeterminedDate(x.edition) ? `редакція від ${fmtDate(x.edition)}, ` : ''}отримано ${dayOf(x.copy.savedAt)})`);
  if (copies.length > SHOW_COPIES) list.push(`ще ${copies.length - SHOW_COPIES}`);
  const notes = [...new Set(copies.map((x) => knownNote(x.copy)))];
  const pages = copies.slice(0, SHOW_COPIES).map((x) => `${x.nreg} — ${siteLink(x.nreg)}`);
  return [
    `${DOWN} За збереженою копією перевірено актів: ${copies.length} з ${total} — ${list.join(', ')}. Чи немає новіших редакцій, не перевірено (${notes.join('; ')}).`,
    `Щоб звірити, чи немає новіших редакцій, відкрийте поточні сторінки актів і подивіться дату редакції в шапці: ${pages.join('; ')}`,
  ].join('\n');
}

/** Рядок «Редакції: …» у перевірках. «Поточні» про акти з копії сказати не можна: лише на день, коли її отримано. */
export const editionsLine = (date, copies) =>
  date ? `Редакції: чинні на ${fmtDate(date)}.` : `Редакції: поточні${copies ? '; для актів зі збереженої копії — поточні на день, коли її отримано' : ''}.`;

/** Копія для даних відповіді (structuredContent): лише дати, без часу. */
export const copyView = (copy) => ({ savedOn: dayOf(copy.savedAt), indexDate: copy.indexDate ? dayOf(copy.indexDate) : null, feedDate: copy.feedDate ? dayOf(copy.feedDate) : null });

// ─── Відмови ───────────────────────────────────────────────────────────────

/** Що асистент робить, поки портал не відповідає, а копії немає. Єдине місце для уточнень (задача 220, п. 6). */
export const OUTAGE_ASSISTANT =
  "Асистентові: тексту акта з пам'яті не наводьте. Отримане не від сервера позначайте «сервером не перевірено» і, коли портал запрацює, перевірте через check_references.";

const INSERT = 'вставте потрібну статтю разом із рядком про редакцію з шапки сторінки («Редакція від …»)';

const mine = (card, savedAt) => `збережена копія — редакція від ${fmtDate(card.poddat)}, отримано ${dayOf(savedAt)}`;

/** Коротка причина, чому копію не показано, — рядок у звітах перевірок (err.message). */
export function conflictMessage(nreg, card, savedAt, conflict) {
  return conflict.edition
    ? `Портал Ради не відповідає, а збережена копія застаріла: ${conflict.source} є новіша редакція — від ${fmtDate(conflict.edition)} (${mine(card, savedAt)}): ${siteLink(nreg, conflict.edition)}`
    : `Портал Ради не відповідає, а статус акта розходиться: ${conflict.source} — «${conflict.status}», у збереженій копії — «${statusLabel(card.status)}» (${mine(card, savedAt)}): ${siteLink(nreg)}`;
}

/** Копія є, але акта немає ні в переліку документів, ні в стрічці оновлень: чи вона ще поточна, судити нема з чого. */
export const uncheckedMessage = (nreg, card, savedAt) =>
  `Портал Ради не відповідає, а звірити збережену копію нема з чим: у переліку документів і стрічці оновлень, які є на сервері, цього акта немає (${mine(card, savedAt)}): ${siteLink(nreg)}`;

/**
 * Пояснення людині, коли портал не відповідає, а показати нічого: копії немає, вона застаріла чи звірити її нема з чим. err.doc — акт і
 * редакція (див. withDoc у rada-client.js); err.conflict, err.noCopy — чому копії не показано.
 */
export function outageText(err) {
  const { nreg, edition, editionUnknown } = err.doc || {};
  if (err.conflict || err.noCopy === 'unchecked') {
    return [
      err.message,
      'Копії як чинного тексту не показано. Збій на боці порталу Ради; сервер справний.',
      `Що робити: відкрийте поточну сторінку акта самі за посиланням ${siteLink(nreg)} і ${INSERT}.`,
      OUTAGE_ASSISTANT,
    ].join('\n');
  }
  const why = err.kind !== 'network'
    ? `Збій на боці порталу Ради; сервер справний. Портал відповів помилкою HTTP ${err.status}.${err.retried ? ' Сервер повторив запит один раз, але портал знову відповів помилкою.' : ''}`
    : /тайм-аут/i.test(err.message)
      ? `Збій на боці порталу Ради; сервер справний. ${err.message}`
      : `Немає зв'язку з порталом Ради: збій на його боці або немає доступу до інтернету; сервер справний. ${err.message}`;
  const none = { card: ' Збереженої копії цього акта на сервері немає.', text: ` Збереженого тексту ${edition ? 'цієї' : 'поточної'} редакції на сервері немає.` }[err.noCopy] || '';
  const asked = isUndeterminedDate(edition) ? ', дату якої ще не визначено' : ` від ${fmtDate(edition)}`;
  return [
    `${why} Офіційних даних не отримано.${none}`,
    `Це не означає, що акта чи редакції немає: портал лише не віддав даних.${editionUnknown ? ` Чи є в акта редакція${asked}, сервер перевірити не зміг.` : ''}`,
    nreg
      ? `Що робити: відкрийте ${edition ? 'цю редакцію' : 'акт'} самі за посиланням ${siteLink(nreg, edition)} і ${INSERT}. Або повторіть запит пізніше.`
      : `Що робити: повторіть запит пізніше або пошукайте на офіційному сайті самостійно: ${SITE_BASE}`,
    OUTAGE_ASSISTANT,
  ].join('\n');
}

// ─── Стан порталу (service_status) ─────────────────────────────────────────

/** «Портал, картки актів: остання успішна відповідь — …; остання помилка — … (HTTP 500)». */
export function portalStateLine(label, state) {
  const ok = state?.okAt ? momentOf(state.okAt) : 'ще не було';
  const bad = state?.errorAt ? `${momentOf(state.errorAt)} (${state.error})` : 'ще не було';
  return `Портал, ${label}: остання успішна відповідь — ${ok}; остання помилка — ${bad}`;
}
