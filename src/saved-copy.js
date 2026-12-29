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
 * двох актів (а після тайм-ауту, обриву чи 504 — одного: такої відповіді чекають довго, до cfg.timeoutMs), решту прострочених карток беремо з копії, не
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
 * Майбутня редакція, яку картка вже називає, — не новіша: чинною лишається та, що в копії. future: true — новіша редакція ще не чинна, але картка
 * про неї не знає. Інший статус зважаємо лише в джерелі, свіжішому за картку: старіше просто ще не знало про зміну.
 * @param {object} card — картка з кешу
 * @param {number} p.savedAt — коли картку отримано, мс
 * @param {{asOf: Date, doc: object|null}|null} p.index — запис переліку документів (IndexStore.known)
 * @param {{asOf: number, rows: Array}|null} p.feed — рядки збереженої стрічки оновлень про цей акт
 * @returns {{edition?: string, future?: boolean, status?: string, source: string}|null}
 */
export function copyConflict(card, { index = null, feed = null, savedAt = 0, today = todayYmd() } = {}) {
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
  // Спершу — та, що вже чинна: вона важить більше за майбутню.
  const top = found.find((x) => x.edition <= today) || found[0];
  if (top) return { ...top, ...(top.edition > today && { future: true }) };
  const fresher = (asOf) => new Date(asOf).getTime() >= savedAt;
  const same = (label) => label.toLowerCase() === statusLabel(card.status).toLowerCase();
  if (inIndex && fresher(index.asOf) && Number(inIndex.status) !== Number(card.status ?? 0)) return { status: statusLabel(inIndex.status), source: byIndex };
  const row = (feed && fresher(feed.asOf) ? feed.rows : []).find((r) => String(r.status ?? '').trim() && !same(String(r.status).trim()));
  return row ? { status: String(row.status).trim(), source: byFeed } : null;
}

// ─── Збережений текст редакції, яка ще могла змінитися (задача 254) ─────────

/** Перше речення повідомлення про помилку — що сталося, з кодом HTTP; далі в ньому йдуть пояснення й поради. */
export const firstSentence = (message) => String(message).split(/\.\s+(?=\p{Lu})/u)[0].replace(/\.$/, '');

/**
 * Текст із client.getText для перевірки. Старий (got.stale: свіжого не отримано) — позначка йде в summary.copy, тож її показує все, що показує
 * й копію картки: кожне «є», «дослівно», «можна застосувати». Копія картки (портал не відповідає) має в copy savedAt, старий текст — text.
 */
export function takeText(summary, got) {
  if (got.stale) summary.copy = { ...summary.copy, text: got.stale };
  return got.text;
}

/** Копія самої картки, а не лише старий текст: тільки тоді невідомо, чи немає новішої редакції. */
export const cardCopy = (copy) => (copy?.savedAt || copy?.savedOn ? copy : null); // savedOn — у даних відповіді (copyView)

/** t — stale з getText або його запис у даних відповіді (copyView). */
const savedDay = (t) => t.savedOn || (t.savedAt ? dayOf(t.savedAt) : null);
const textWords = (t) => (savedDay(t) ? `за збереженим текстом від ${savedDay(t)}` : 'за збереженим раніше текстом (дати не записано)');
const MAY_DIFFER = 'відтоді ця редакція могла змінитися';

/** Чому «не змінюється» за старим текстом — ще не перевірено: для порівняння з майбутньою редакцією. */
export const staleNote = (t) => `свіжого тексту отримати не вдалося (${t.reason}), а ${MAY_DIFFER}`;

/** Позначка біля висновку, зробленого лише за старим текстом (попередня редакція для цитати); текст свіжий — порожньо. */
export const staleMark = (t) => (t ? ` — ${textWords(t)}: ${staleNote(t)}` : '');

/** Майбутня редакція в перевірках (futureCheck): позначка — у назві редакції, а сама вона — серед неперевірених. */
export const markStale = (f, t) => Object.assign(f, { label: `${f.label} — ${textWords(t)}`, error: [f.error, staleNote(t)].filter(Boolean).join('; '), stale: true });

/** Після слова «редакція» чи «редакції». */
const datedWords = (edition) => (isUndeterminedDate(edition) ? ', дату якої ще не визначено' : ` від ${fmtDate(edition)}`);

/**
 * Картка вже показує, що саме цю редакцію змінено, а свіжого тексту немає: старого не показуємо й висновків за ним не робимо (рішення 24.12.2026,
 * п. 1). Рядок у звітах перевірок (err.message): when — коли сервер спробує знову (nextText).
 */
export const outdatedMessage = (nreg, edition, { savedAt, reason, when }) =>
  `Текст редакції${datedWords(edition)}, збережений ${dayOf(savedAt)}, застарів: за карткою акта її відтоді змінено, а свіжого отримати не вдалося — ${reason}${when ? `; ${when}` : ''}. Звірте: ${siteLink(nreg, edition)}`;

/** Те саме — відповідь на запит самої цієї редакції. assistant — що робити асистентові (після 429 — своє). */
export const outdatedText = (err, assistant = OUTAGE_ASSISTANT) => [
  err.message,
  'Старого тексту не показано: висновки за ним були б хибними. Це не означає, що редакції немає.',
  `Що робити: відкрийте цю редакцію самі за цим посиланням і ${INSERT}.`,
  assistant,
].join('\n');

/** Рядок над текстом акта. */
const textLine = (t, nreg, edition) =>
  `Увага: свіжого тексту цієї редакції отримати не вдалося (${t.reason}). Це текст, ${savedDay(t) ? `збережений ${savedDay(t)}` : 'збережений раніше (дати не записано)'}; ${MAY_DIFFER}. Щоб звірити, відкрийте її на офіційному сайті: ${siteLink(nreg, edition)}`;

// ─── Позначки ──────────────────────────────────────────────────────────────

/**
 * «за збереженою копією від 22.12.2026» — у перевірках, біля кожного «є», «дослівно», «можна застосувати»; старий лише текст — «за збереженим
 * текстом від …».
 */
export const copyWords = (copy) =>
  [(copy.savedOn || copy.savedAt) && `за збереженою копією від ${copy.savedOn || dayOf(copy.savedAt)}`, copy.text && textWords(copy.text)].filter(Boolean).join(' і '); // savedOn — у даних відповіді (copyView)

/** Та сама позначка як додаток до слова; копії немає — порожньо, тож відповідь за роботи порталу не змінюється. */
export const copyMark = (copy) => (copy ? ` — ${copyWords(copy)}` : '');

/** Статус у картці й шапці тексту: «Чинний (за карткою від 22.12.2026)». */
export const statusByCard = (summary) => (cardCopy(summary.copy) ? `${statusLabel(summary.status.code)} (за карткою від ${dayOf(summary.copy.savedAt)})` : summary.status.label);

const NO_INDEX = 'переліку документів на сервері ще немає';

/** Що сказали про новіші редакції перелік і стрічка — у дужках першого рядка. Називаємо лише те, з чим справді звірено, і його дату. */
function knownNote({ indexDate, feedDate, noIndex }) {
  const feed = feedDate ? `стрічкою оновлень від ${dayOf(feedDate)}` : '';
  if (!indexDate) return `за ${feed} — немає; ${noIndex ? NO_INDEX : 'у переліку документів цього акта немає'}`;
  return `за переліком від ${dayOf(indexDate)}${feed ? ` і ${feed}` : ''} — немає`;
}

const DOWN = 'Портал Ради зараз не відповідає.';
const TEXTS_HEAD = 'Свіжого тексту отримати не вдалося';

/** Перший рядок відповіді про один акт. edition — редакція, текст чи картку якої показано. */
export function copyLine(copy, edition) {
  const ed = !edition ? 'редакції в картці не названо' : isUndeterminedDate(edition) ? 'редакція, дату якої ще не визначено' : `редакція від ${fmtDate(edition)}`;
  return `${DOWN} Це збережена копія: ${ed}, отримано ${dayOf(copy.savedAt)}. Чи немає новішої редакції, не перевірено (${knownNote(copy)}).`;
}

/**
 * Другий рядок: посилання на поточну сторінку акта — без дати, бо за датою сайт покаже ту саму редакцію, що й копія. Просили редакцію за датою
 * (не поточну в копії) — звіряти нема чого: минула редакція вже не зміниться, а про старий текст майбутньої каже textLine.
 */
export const checkLine = (nreg) => `Щоб звірити, чи немає новішої редакції, відкрийте поточну сторінку акта й подивіться дату редакції та статус у шапці: ${siteLink(nreg)}`;

/** Початок відповіді про один акт із копії: рядок про збій і, якщо показано поточну редакцію, посилання для звірки; окремо — про старий текст. */
export const copyHead = (summary, edition = summary.currentEdition) => [
  ...(cardCopy(summary.copy) ? [copyLine(summary.copy, edition), ...(edition === summary.currentEdition ? [checkLine(summary.nreg)] : [])] : []),
  ...(summary.copy.text ? [textLine(summary.copy.text, summary.nreg, edition)] : []),
];

const SHOW_COPIES = 10;

/**
 * Акт для copiesLine: за підсумком картки (summarizeCard) і редакцією, яку перевірено. Без копії — null. cardOnly — зі збереженої копії є лише
 * картка, а текст редакції, потрібний для перевірки, прочитати не вдалося; noEdition — на задану дату акта ще не було. Таких актів перевіреними не
 * називаємо (правило 8).
 */
export const copiedAct = (summary, edition = summary?.currentEdition, { cardOnly = false, noEdition = false } = {}) =>
  summary?.copy ? { nreg: summary.nreg, title: summary.title, edition, copy: summary.copy, cardOnly: Boolean(cardOnly) && !noEdition, noEdition: Boolean(noEdition) } : null;

const isFull = (x) => !x.cardOnly && !x.noEdition;
/** Скільки актів справді перевірено за збереженою копією — без тих, від яких є лише картка чи яких на дату ще не було. */
export const fullCopies = (copies) => copies.filter(isFull).length;

/** Що саме збережене: копія картки (портал не відповідає), лише старий текст (картка свіжа, тож новіші редакції видно) чи і те, і те. line — copiesLine. */
export function savedWord(line = DOWN) {
  const texts = line.includes(TEXTS_HEAD);
  return !line.startsWith(DOWN) ? 'за збереженим раніше текстом' : texts ? 'за збереженою копією чи збереженим раніше текстом' : 'за збереженою копією';
}

/** «; з них за збереженою копією: 2» — для рядків із підрахунками; copies — { line } звіту. */
export const copyCount = (n, copies) => (n ? `; з них ${savedWord(copies?.line)}: ${n}` : '');

/** «Назва» (nreg; редакція від …, отримано …) через кому, не більше SHOW_COPIES. */
const actList = (acts, got) => [
  ...acts.slice(0, SHOW_COPIES).map((x) => `«${x.title.length > 80 ? `${x.title.slice(0, 79)}…` : x.title}» (${x.nreg}; ${x.edition && !isUndeterminedDate(x.edition) ? `редакція від ${fmtDate(x.edition)}, ` : ''}${got(x.copy)})`),
  ...(acts.length > SHOW_COPIES ? [`ще ${acts.length - SHOW_COPIES}`] : []),
].join(', ');

/** Акти, картка яких свіжа, а текст редакції — давно збережений: скільки їх, які й де звірити. */
function textsLine(acts, total) {
  if (!acts.length) return [];
  const reasons = [...new Set(acts.map((x) => x.copy.text.reason))].join('; ');
  const pages = acts.slice(0, SHOW_COPIES).map((x) => `${x.nreg} — ${siteLink(x.nreg, x.edition)}`);
  const got = (c) => `${savedDay(c.text) ? `збережено ${savedDay(c.text)}` : 'дати збереження не записано'}`;
  return [
    `${TEXTS_HEAD} (${reasons}). За збереженим раніше текстом перевірено актів: ${acts.length} з ${total} — ${actList(acts, got)}. Відтоді ці редакції могли змінитися.`,
    `Щоб звірити, відкрийте їх на офіційному сайті: ${pages.join('; ')}`,
  ];
}

/**
 * Початок перевірки кількох актів: скільки з них — за збереженою копією і які саме, від яких є лише картка; другим рядком — поточні сторінки цих актів для звірки. '' — копій немає.
 * @param {Array<{nreg: string, title: string, edition: string|null, copy: object}>} all — див. copiedAct
 * @param {number} total — скільки актів перевірено всього
 */
export function copiesLine(all, total) {
  const copies = all.filter((x) => cardCopy(x.copy));
  const texts = textsLine(all.filter((x) => x.copy.text), total);
  if (!copies.length) return texts.join('\n');
  const list = (acts) => actList(acts, (c) => `отримано ${dayOf(c.savedAt)}`);
  const full = copies.filter(isFull);
  const cards = copies.filter((x) => x.cardOnly);
  const early = copies.filter((x) => x.noEdition);
  const notes = [...new Set(copies.map((x) => knownNote(x.copy)))];
  const shown = [...full.slice(0, SHOW_COPIES), ...cards.slice(0, SHOW_COPIES), ...early.slice(0, SHOW_COPIES)]; // ті самі, що названо вище
  const pages = shown.map((x) => `${x.nreg} — ${siteLink(x.nreg)}`);
  if (copies.length > shown.length) pages.push(`ще ${copies.length - shown.length} тут не названо`);
  return [
    [
      DOWN,
      ...(full.length ? [`За збереженою копією перевірено актів: ${full.length} з ${total} — ${list(full)}.`] : []),
      ...(cards.length ? [`Є лише збережена картка, тексту редакції не отримано — статей, пунктів і змін не перевірено: ${list(cards)}.`] : []),
      ...(early.length ? [`На задану дату акта ще не було (за збереженою карткою), тож змін і посилань не перевірено: ${list(early)}.`] : []),
      `Чи немає новіших редакцій, не перевірено (${notes.join('; ')}).`,
    ].join(' '),
    `Щоб звірити, чи немає новіших редакцій, відкрийте поточні сторінки актів і подивіться дату редакції та статус у шапці: ${pages.join('; ')}`,
    ...texts,
  ].join('\n');
}

/** Рядок «Редакції: …» у перевірках. «Поточні» про акти з копії сказати не можна: лише на день, коли її отримано (старий лише текст — інше). */
export const editionsLine = (date, copies) =>
  date ? `Редакції: чинні на ${fmtDate(date)}.` : `Редакції: поточні${copies?.line.startsWith(DOWN) ? '; для актів зі збереженої копії — поточні на день, коли її отримано' : ''}.`;

/** Копія для даних відповіді (structuredContent): лише дати, без часу. */
export const copyView = (copy) => ({
  ...(cardCopy(copy) && { savedOn: dayOf(copy.savedAt), indexDate: copy.indexDate ? dayOf(copy.indexDate) : null, feedDate: copy.feedDate ? dayOf(copy.feedDate) : null }),
  ...(copy.text && { text: { savedOn: savedDay(copy.text), reason: copy.text.reason } }),
});

// ─── Відмови ───────────────────────────────────────────────────────────────

/** Що асистент робить, поки портал не відповідає, а копії немає. Єдине місце для уточнень (задача 220, п. 6). */
export const OUTAGE_ASSISTANT =
  "Асистентові: тексту акта з пам'яті не наводьте. Отримане не від сервера позначайте «сервером не перевірено» і, коли портал запрацює, перевірте через check_references.";

/** Копію нема з чим звірити, бо сервер ще не завантажував переліку документів: його завантажує пошук. */
const NO_INDEX_ASSISTANT = 'Асистентові: викличте search_acts — сервер завантажить перелік документів, якщо портал його віддає; тоді повторіть запит.';

const INSERT = 'вставте потрібну статтю разом із рядком про редакцію з шапки сторінки («Редакція від …»)';

const mine = (card, savedAt) => `збережена копія — редакція від ${fmtDate(card.poddat)}, отримано ${dayOf(savedAt)}`;

/** Коротка причина, чому копію не показано, — рядок у звітах перевірок (err.message). */
export function conflictMessage(nreg, card, savedAt, conflict) {
  const newer = isUndeterminedDate(conflict.edition)
    ? 'є нова редакція, дату набрання чинності якої ще не визначено'
    : conflict.future
      ? `є майбутня редакція — від ${fmtDate(conflict.edition)}`
      : `є новіша редакція — від ${fmtDate(conflict.edition)}`;
  return conflict.edition
    ? `Портал Ради не відповідає, а збережена копія ${conflict.future ? 'неповна' : 'застаріла'}: ${conflict.source} ${newer} (${mine(card, savedAt)}): ${siteLink(nreg, conflict.edition)}`
    : `Портал Ради не відповідає, а статус акта розходиться: ${conflict.source} — «${conflict.status}», у збереженій копії — «${statusLabel(card.status)}» (${mine(card, savedAt)}): ${siteLink(nreg)}`;
}

/**
 * Копія є, але ні перелік документів, ні стрічка оновлень про акт не кажуть нічого: чи вона ще поточна, судити нема з чого. index, feed — чи є ці
 * файли на сервері: «акта в переліку немає» і «самого переліку немає» — різне.
 */
export function uncheckedMessage(nreg, card, savedAt, { index, feed }) {
  const why = index && feed
    ? 'у переліку документів і стрічці оновлень, які є на сервері, цього акта немає'
    : index
      ? 'у переліку документів, який є на сервері, цього акта немає, а стрічки оновлень на сервері ще немає'
      : feed
        ? `у стрічці оновлень, яка є на сервері, цього акта немає, а ${NO_INDEX}`
        : 'ні переліку документів, ні стрічки оновлень на сервері ще немає';
  return `Портал Ради не відповідає, а звірити збережену копію нема з чим: ${why} (${mine(card, savedAt)}): ${siteLink(nreg)}`;
}

/** Чого саме немає на сервері, коли портал не відповів: err.noCopy → речення для звітів перевірок і для відмови. */
export const NO_COPY = {
  card: 'Збереженої копії цього акта на сервері немає.',
  text: 'Збереженого тексту цієї редакції на сервері немає.',
};

/**
 * Пояснення людині, коли портал не відповідає, а показати нічого: копії немає, вона застаріла чи звірити її нема з чим. err.doc — акт і
 * редакція (див. withDoc у rada-client.js); err.conflict, err.noCopy — чому копії не показано.
 */
export function outageText(err) {
  const { nreg, edition, editionUnknown, asked } = err.doc || {};
  const said = err.reason ?? err.message; // без речення NO_COPY
  if (err.conflict || err.noCopy === 'unchecked') {
    const want = err.conflict ? asked : edition; // людина просила саме цю редакцію — посилання на неї, а не на поточну сторінку
    return [
      err.message,
      'Копії як чинного тексту не показано. Збій на боці порталу Ради; сервер справний.',
      `Що робити: відкрийте ${want ? 'потрібну редакцію' : 'поточну сторінку акта'} самі за посиланням ${siteLink(nreg, want)} і ${INSERT}.`,
      ...(err.noIndex ? [NO_INDEX_ASSISTANT] : []),
      OUTAGE_ASSISTANT,
    ].join('\n');
  }
  const why = err.kind !== 'network'
    ? `Збій на боці порталу Ради; сервер справний. Портал відповів помилкою HTTP ${err.status}.${err.retried ? ' Сервер повторив запит один раз, але портал знову відповів помилкою.' : ''}`
    : /тайм-аут/i.test(said)
      ? `Збій на боці порталу Ради; сервер справний. ${said}`
      : `Немає зв'язку з порталом Ради: збій на його боці або немає доступу до інтернету; сервер справний. ${said}`;
  const none = NO_COPY[err.noCopy] ? ` ${edition ? NO_COPY[err.noCopy] : NO_COPY[err.noCopy].replace('цієї редакції', 'поточної редакції')}` : '';
  const dated = datedWords(edition);
  return [
    `${why} Офіційних даних не отримано.${none}`,
    `Це не означає, що акта чи редакції немає: портал лише не віддав даних.${editionUnknown ? ` Чи є в акта редакція${dated}, сервер перевірити не зміг.` : ''}`,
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
