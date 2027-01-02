// Робота, коли портал Ради не відповідає (задача 220), відмовляє «429» (задача 266) чи «403» або сервер більше не може його питати — вичерпано добовий
// ліміт чи квоту ключа (задача 273): збережена копія замість відмови.
// Тут — звірка копії з тим, що працює без картки, і ВСІ тексти про збій і про збережене: для людини й для асистента. Змінювати їх — лише тут
// (коротке правило для асистента є ще в SERVER_INSTRUCTIONS, src/server.js, і в навичці npa-ofitsiini-dzherela, розділи 3А і 3Б; тексти самої
// відмови 429 — у portal-pause.js).
// Правило 8 CLAUDE.md: копія ніколи не подається як перевірена; відома новіша редакція чи інший статус — відмова.

import { SILENCE_MS, SITE_BASE } from './config.js';
import { fmtDate, isUndeterminedDate, siteLink, statusLabel, todayYmd } from './format.js';
import { REFUSAL_ASSISTANT_ACT } from './portal-pause.js';

/** Збій порталу: HTTP 5xx, тайм-аут або обрив зв'язку. 404, інші 4xx і відмови (REFUSALS) — не збій. */
export const isOutage = (err) => err?.name === 'RadaError' && (err.kind === 'network' || err.status >= 500);
/**
 * Запит пішов, а портал мовчить понад 20 секунд (#303): людина дістає збережене, а запит доходить у фоні. Чи портал справді не працює, ще невідомо, тож і
 * не кажемо цього: лише те, що було. Помилка з полем slow (її створює RadaClient._wait).
 */
export const SLOW = `Портал Ради не відповів за ${SILENCE_MS / 1000} секунд`;
const PORTAL_REFUSES = 'Сервер справний: нових даних зараз не віддає портал.';
/**
 * Відмови, після яких у цьому виклику нових даних не буде: вид помилки (err.kind) → слова. short — причина частиною речення; why — перше речення
 * відповіді зі збереженим (у 429 воно своє, з самої помилки, — portal-pause.js); help — чому немає свіжого, коли копії показати не можна (outageText).
 * Причини різні, тож і поради різні: ліміт сервера й квота людини оновляться завтра, квоту може змінити адміністратор, а коли мине 429 чи 403, невідомо.
 */
const REFUSALS = {
  rate_limited: { short: 'портал тимчасово не віддає даних', help: PORTAL_REFUSES },
  daily_limit: {
    short: 'вичерпано добовий ліміт',
    why: 'Вичерпано добовий ліміт завантажень із порталу Ради (оновиться завтра)',
    help: 'Сервер справний: нових даних він зможе попросити завтра, коли оновиться ліміт.',
  },
  key_quota: {
    short: 'вичерпано денну квоту вашого ключа',
    why: 'Вичерпано денну квоту вашого ключа на завантаження з порталу Ради (оновиться завтра)',
    help: 'Сервер справний: нових даних для вашого ключа він зможе попросити завтра; якщо квоти замало, зверніться до адміністратора сервера.',
  },
  forbidden: { short: 'портал закрив доступ', why: 'Портал закрив доступ до даних Ради (HTTP 403)', help: PORTAL_REFUSES },
};
/** Слова про відмову; помилка — не відмова — undefined. */
const refusal = (err) => (err?.name === 'RadaError' ? REFUSALS[err.kind] : undefined);
/** Портал відмовив (403; 429 — щойно або ще діє пауза) чи сервер більше не може його питати (добовий ліміт, квота ключа). */
const isRefusal = (err) => Boolean(refusal(err));
/** Причина відмови частиною речення — «вичерпано добовий ліміт»; не відмова — null. */
export const refusalShort = (err) => refusal(err)?.short ?? null;
/** Коли замість відмови можна показати збережене: збій порталу або відмова (REFUSALS). */
export const copyAllowed = (err) => isOutage(err) || isRefusal(err);

/**
 * Збої порталу в межах ОДНОГО виклику інструмента. Об'єкт створює сам інструмент і передає в getCard, getText і peekCard (copies): це водночас
 * згода показати позначку «збережена копія» і пам'ять, щоб не питати портал про той самий акт двічі. Коли портал поспіль не віддав карток
 * двох актів (а після тайм-ауту, обриву чи 504 — одного: такої відповіді чекають довго, до cfg.timeoutMs), решту прострочених карток беремо з копії, не
 * питаючи, — інакше перевірка багатьох актів ніколи не вклалася б у свою межу часу. Після відмови (refused) у цьому виклику портал більше не
 * питаємо зовсім: далі — лише збережене. Так само, коли портал промовчав 20 секунд (slow): раніше виклик чекав до тайм-ауту, і часу на решту вже не
 * лишалося. Між викликами й людьми нічого не лишається: наступний виклик знову питає портал.
 * listed: true — інструмент уміє показати й акт, від якого є лише текст, а картки немає зовсім (RadaClient._listedCard): тоді відомо тільки одну
 * редакцію, тож для перевірки на дату й для картки акта це не годиться.
 */
export class Copies {
  constructor({ listed = false } = {}) {
    this.listed = listed;
    this.refused = null; // відмова (REFUSALS), після якої в цьому виклику нових даних не буде
    this.textsRefused = null; // відмова 429 лише на тексти, через яку перевірка вже зупинилася (noTexts): картки портал ще віддає
    this._acts = new Map(); // nreg → помилка порталу
    this._kept = new Map(); // nreg → картка, яку в цьому виклику вже взято з копії, бо портал мовчав (keep)
    this._streak = 0;
    this._last = null;
    this.outage = null; // збій, яким закінчився останній запит цього виклику — байдуже, картки чи тексту; портал щось відповів — null
    this._late = false; // час вийшов, а портал не відповідає (late)
    this._over = false; // те саме, коли не відповів він саме на запит тексту: далі — лише збережене
    this.rescued = new Set(); // акти (nreg), на які часу вже не було, — узято зі збереженого; нових запитів через них не робимо
    this._fails = 0; // збої поспіль: мовчання, 504 і 500–503 після повтору важать за два
  }

  /**
   * Чи радити повторити пізніше, а не зараз (#299): портал мовчить, віддає 504 або помилився двічі поспіль. Одна швидка помилка 500, 502 чи 503, на повтор
   * якої забракло часу, — ще не збій: наступний виклик почне з неї, і здебільшого вона минає.
   */
  get silent() {
    return Boolean(this.outage) && this._fails >= 2;
  }

  /** Портал промовчав 20 секунд, і відтоді в цьому виклику його не питали: сама помилка або null. Час виклику на нові запити вважаємо вичерпаним. */
  get slow() {
    return this.outage?.slow ? this.outage : null;
  }

  /** Те саме для звіту: false — порада звичайна, true — портал не відповідає, 'slow' — не відповів за 20 секунд (див. downWhy). */
  get state() {
    return this.silent && (this.slow ? 'slow' : true);
  }

  /** Збій, після якого решту в цьому виклику беремо зі збереженого, не питаючи; null — портал ще питаємо. */
  get down() {
    return this.slow ?? (this._streak >= 2 || this._over ? this._last : null);
  }

  /**
   * Те саме для збереженого тексту, який відтоді міг змінитися: свіжий просимо один раз, коли до нього звернулися (#254), тож без запиту беремо його,
   * лише коли часу вже немає, а портал усе ще не відповідає (silent): після збою на картці він міг уже віддавати тексти.
   */
  get downTexts() {
    return this.slow ?? (this._late && this.silent ? this._last : null);
  }

  /** Помилка, через яку картку цього акта беремо з копії без запиту; null — портал треба питати. */
  failure(nreg) {
    return this._acts.get(nreg) || this.refused || this.down;
  }

  /** Чи був у цьому виклику збій порталу або відмова на все. */
  get active() {
    return this._acts.size > 0 || Boolean(this.refused) || Boolean(this.outage);
  }

  /** Чим закінчився запит до порталу: err — помилка, без неї — дані отримано. */
  heard(err = null) {
    this.outage = isOutage(err) ? err : null;
    if (!this.outage) this._late = this._over = false;
    this._fails = this.outage ? this._fails + (err.kind === 'network' || err.status === 504 || err.retried ? 2 : 1) : 0;
    if (err) this.refuse(err);
  }

  /** Запам'ятати відмову на все; 429 лише на тексти й інші помилки сюди не стосуються. */
  refuse(err) {
    if (isRefusal(err) && !err.pause?.textsOnly) this.refused ??= err;
  }

  /**
   * Тексту акта портал не віддав, і перевірка, якій без тексту робити нічого, далі його не питає: решту актів вона бере зі збереженого (fromSaved).
   * Відмова на текст майбутньої редакції сюди не стосується: картки й збережені тексти решти актів беремо як звичайно.
   */
  noTexts(err) {
    if (isRefusal(err)) this.textsRefused ??= err.portal ?? err;
  }

  /** Чи в цьому виклику акт уже вирішено (портал не віддав картки або її взято з копії). */
  has(nreg) {
    return this._acts.has(nreg);
  }

  /**
   * Один виклик — одна картка акта: запит, на який людина не дочекалася, доходить у фоні, і свіжа картка може з'явитися посеред перевірки. Тоді частина
   * звіту була б за однією редакцією, частина — за іншою. Свіжу візьме наступний виклик. Повертає ту саму картку.
   */
  keep(nreg, card) {
    if (this.slow) this._kept.set(nreg, card);
    return card;
  }

  /** Картка, яку вже взято в цьому виклику (keep), або null. */
  kept(nreg) {
    return this._kept.get(nreg) ?? null;
  }

  /** Акт у цьому виклику — з копії; asked: портал щойно не відповів на запит саме про нього. */
  add(nreg, err, { asked = false } = {}) {
    this._acts.set(nreg, err);
    if (!asked) return;
    this.heard(err);
    if (isRefusal(err)) return;
    this._streak += err.kind === 'network' || err.status === 504 ? 2 : 1;
    this._last = err;
  }

  /**
   * Часу питати портал у цьому виклику вже немає, а щойно він не відповів: решту — з копій, а не «повторіть перевірку» щоразу. Не віддав він картки чи
   * тексту, однаково (#299): збій на тексті теж забирає весь час. Одна швидка помилка 500–503 на тексті — ще не збій (silent).
   */
  late() {
    if (this._streak) this._streak = 2;
    else if (this.silent) this._over = true;
    if (!this.silent) return;
    this._late = true;
    this._last = this.outage;
  }

  /**
   * Портал не віддає лише текстів, а картки — так: наступна перевірка того самого виклику знову просить свіжі картки замість копій, узятих
   * попередньою (fromSaved). Відмова на все (refused) лишається.
   */
  resume() {
    this.textsRefused = null;
    for (const [nreg, err] of this._acts) if (isRefusal(err) && !this.refused) this._acts.delete(nreg);
  }

  /** Портал віддав картку: про решту актів знову питаємо його. */
  answered() {
    this._streak = 0;
    this.heard();
  }
}

/**
 * Чи картка цього акта візьметься зі збереженої копії без запиту до порталу — для меж часу в перевірках кількох актів. Поки портал
 * відповідає — завжди ні. late() — чи вийшов час на нові запити. edition(card) — редакція, текст якої потрібен (null — досить картки): картка буває й
 * свіжа, а збережений текст — такий, що міг змінитися; поки портал не відповідає, оновити його нема як, тож беремо його з позначкою.
 */
export function fromCopy(client, nreg, copies, late = () => false, edition = null) {
  if (!copies.active) return false;
  const over = late();
  if (over) copies.late();
  const card = client.peekCard(nreg, copies);
  const saved = Boolean(card?.savedCopy || (card && edition && copies.downTexts && client.hasText(nreg, edition(card), copies.downTexts)));
  if (saved && (copies._over || (over && !card.savedCopy))) copies.rescued.add(nreg); // акт із простроченою карткою після збою на картці брали й раніше — його запитів не більшає
  return saved;
}

/**
 * Те саме для перевірок, яким без тексту акта робити нічого. Після відмови беремо зі збереженого лише ті акти, від яких є і картка (чи запис
 * переліку), і текст потрібної редакції; решту перевірка пропускає з причиною, як і раніше. Запитів не додає: коли портал не віддає лише текстів,
 * свіжої картки тут теж не просимо. edition(card) — яка редакція потрібна.
 */
export function fromSaved(client, nreg, copies, edition, late) {
  const refusal = copies.refused || copies.textsRefused;
  if (!refusal) return fromCopy(client, nreg, copies, late, edition);
  const probe = new Copies({ listed: copies.listed });
  probe.add(nreg, refusal);
  const card = client.peekCard(nreg, probe);
  if (!card?.savedCopy || !client.hasText(nreg, edition(card))) return false;
  copies.add(nreg, refusal);
  return true;
}

/**
 * Черга актів перевірки, а після неї — ще раз ті, на які не вистачило часу ДО того, як портал перестав відповідати (#299): чекати його марно, тож беремо
 * їх зі збереженого. late: true — запитів для цього акта вже не робимо; немає збереженого — лишається «не вистачило часу». Після відмови такі акти
 * повертає в чергу сама перевірка: там причина для всіх одна.
 * @param {Array<{a: object, cached: boolean}>} order — доповнюється: за її довжиною перевірка рахує зроблене
 */
export function* withLate(order, acts, copies) {
  yield* order;
  const left = copies.silent ? [...acts].filter((x) => x.skipped === 'time') : [];
  if (left.length) copies.late(); // пропущених немає — час, може, ще є: попередні редакції для цитат питаємо, як завжди
  for (const a of left) {
    const again = { a: Object.assign(a, { skipped: null }), cached: false, late: true };
    copies.rescued.add(a.nreg);
    order.push(again);
    yield again;
  }
}

/** Первинна відмова порталу: причиною для решти актів не може бути застаріла копія одного з них (див. _outageError у rada-client.js). */
export const refusalMessage = (err) => (err?.portal ?? err)?.message;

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

/** Копія самої картки (чи запис переліку замість неї — listed), а не лише старий текст: тільки тоді невідомо, чи немає новішої редакції. */
export const cardCopy = (copy) => (copy?.savedAt || copy?.savedOn || copy?.listed ? copy : null); // savedOn — у даних відповіді (copyView)

const savedOn = (copy) => copy.savedOn || dayOf(copy.savedAt);
/** Дата переліку документів: у копії — мілісекунди, у даних відповіді (copyView) — уже день. */
const indexDay = (copy) => (typeof copy.indexDate === 'string' ? copy.indexDate : dayOf(copy.indexDate));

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

// ─── На решту не вистачило часу, бо портал не відповідає (задача 299) ───────

const low = (s) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;
/**
 * Чому решту не перевірено, коли час виклику забрав портал, що не відповідає (outage у результатах перевірок = Copies.state наприкінці виклику). Повторити
 * зараз не радимо — звіт був би той самий; слів «в цьому виклику» теж не пишемо: навички кажуть асистентові викликати після них ще раз. outage 'slow' —
 * портал лише промовчав 20 секунд: що він не працює, не кажемо, а свіже за кілька хвилин уже може бути на сервері — запит доходить у фоні.
 */
export const downWhy = (outage) => (outage === 'slow' ? low(SLOW) : 'портал Ради зараз не відповідає');
export const whenUp = (outage) => (outage === 'slow' ? 'пізніше, за кілька хвилин' : 'пізніше, коли портал запрацює');
export const downAdvice = (outage) => `${downWhy(outage)}; повторіть перевірку ${whenUp(outage)}`;

// ─── Позначки ──────────────────────────────────────────────────────────────

const cardWords = (copy) => (copy.listed ? `за збереженим текстом без картки акта, звіреним лише з переліком документів від ${indexDay(copy)}` : `за збереженою копією від ${savedOn(copy)}`);

/**
 * «за збереженою копією від 22.12.2026» — у перевірках, біля кожного «є», «дослівно», «можна застосувати»; картки немає зовсім — «за збереженим
 * текстом без картки акта …»; старий лише текст — «за збереженим текстом від …».
 */
export const copyWords = (copy) => [cardCopy(copy) && cardWords(copy), copy.text && textWords(copy.text)].filter(Boolean).join(' і ');

/** Та сама позначка як додаток до слова; копії немає — порожньо, тож відповідь за роботи порталу не змінюється. */
export const copyMark = (copy) => (copy ? ` — ${copyWords(copy)}` : '');

/** Статус у картці й шапці тексту: «Чинний (за карткою від 22.12.2026)». */
export const statusByCard = (summary) =>
  cardCopy(summary.copy) ? `${statusLabel(summary.status.code)} (${summary.copy.listed ? `за переліком документів від ${indexDay(summary.copy)}` : `за карткою від ${savedOn(summary.copy)}`})` : summary.status.label;

const NO_INDEX = 'переліку документів на сервері ще немає';

/** Що сказали про новіші редакції перелік і стрічка — у дужках першого рядка. Називаємо лише те, з чим справді звірено, і його дату. */
function knownNote({ indexDate, feedDate, noIndex }) {
  const feed = feedDate ? `стрічкою оновлень від ${dayOf(feedDate)}` : '';
  if (!indexDate) return `за ${feed} — немає; ${noIndex ? NO_INDEX : 'у переліку документів цього акта немає'}`;
  return `за переліком від ${dayOf(indexDate)}${feed ? ` і ${feed}` : ''} — немає`;
}

const DOWN = 'Портал Ради зараз не відповідає';
/** Чому взято збережене — перше речення відповіді: збій порталу, мовчання понад 20 секунд або відмова (причину двох останніх записано в самій копії). */
export const downReason = (copy) => copy.reason ?? DOWN;
/** Поле копії з причиною: для відмови й мовчання (slow); про збій кажемо DOWN. */
export const refusalOf = (err) => (isRefusal(err) ? { reason: refusal(err).why ?? firstSentence(err.portal?.message ?? err.message) } : err?.slow ? { reason: SLOW } : {});
const TEXTS_HEAD = 'Свіжого тексту отримати не вдалося';
const LISTED_HEAD = 'За збереженим текстом без картки акта';
const NO_FUTURE = 'Майбутніх редакцій без картки сервер не бачить.';

/** Перший рядок відповіді про один акт. edition — редакція, текст чи картку якої показано. */
export function copyLine(copy, edition) {
  const ed = !edition ? 'редакції в картці не названо' : isUndeterminedDate(edition) ? 'редакція, дату якої ще не визначено' : `редакція від ${fmtDate(edition)}`;
  const newer = `Чи немає новішої редакції, не перевірено (${knownNote(copy)}).`;
  if (copy.listed) return `${downReason(copy)}. Картки акта не отримано; це збережений текст: ${ed}. Редакцію і статус звірено лише за переліком документів від ${indexDay(copy)}. ${newer} ${NO_FUTURE}`;
  return `${downReason(copy)}. Це збережена копія: ${ed}, отримано ${dayOf(copy.savedAt)}. ${newer}`;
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

const FULL_HEAD = 'За збереженою копією перевірено актів';
const CARDS_HEAD = 'Є лише збережена картка';
const EARLY_HEAD = 'На задану дату акта ще не було (за збереженою карткою)';
/** Чи каже рядок copiesLine про копії карток, а не лише про старі тексти чи тексти без картки. */
const aboutCards = (line) => [FULL_HEAD, CARDS_HEAD, EARLY_HEAD].some((x) => line.includes(x));
const aboutListed = (line) => Boolean(line?.includes(LISTED_HEAD));
/** Чим визначено статус і назву актів у підсумку: карткою, а коли якоїсь картки немає — ще й переліком. */
export const cardsBy = (line) => (aboutListed(line) ? 'за карткою чи переліком документів' : 'за карткою');

/** Що саме збережене: копія картки (портал не відповідає), лише старий текст (картка свіжа, тож новіші редакції видно) чи і те, і те. line — copiesLine. */
export function savedWord(line = FULL_HEAD) {
  const texts = line.includes(TEXTS_HEAD) || aboutListed(line);
  return !aboutCards(line) ? 'за збереженим раніше текстом' : texts ? 'за збереженою копією чи збереженим раніше текстом' : 'за збереженою копією';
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
  const list = (acts) => actList(acts, (c) => (c.listed ? `перелік від ${indexDay(c)}` : `отримано ${dayOf(c.savedAt)}`));
  const listed = copies.filter((x) => isFull(x) && x.copy.listed);
  const full = copies.filter((x) => isFull(x) && !x.copy.listed);
  const cards = copies.filter((x) => x.cardOnly);
  const early = copies.filter((x) => x.noEdition);
  const notes = [...new Set(copies.map((x) => knownNote(x.copy)))];
  const shown = [full, listed, cards, early].flatMap((x) => x.slice(0, SHOW_COPIES)); // ті самі, що названо вище
  const pages = shown.map((x) => `${x.nreg} — ${siteLink(x.nreg)}`);
  if (copies.length > shown.length) pages.push(`ще ${copies.length - shown.length} тут не названо`);
  return [
    [
      ...[...new Set(copies.map((x) => downReason(x.copy)))].map((x) => `${x}.`),
      ...(full.length ? [`${FULL_HEAD}: ${full.length} з ${total} — ${list(full)}.`] : []),
      ...(listed.length ? [`${LISTED_HEAD} (редакцію і статус звірено лише за переліком документів) перевірено актів: ${listed.length} з ${total} — ${list(listed)}.`] : []),
      ...(cards.length ? [`${CARDS_HEAD}, тексту редакції не отримано — статей, пунктів і змін не перевірено: ${list(cards)}.`] : []),
      ...(early.length ? [`${EARLY_HEAD}, тож змін і посилань не перевірено: ${list(early)}.`] : []),
      `Чи немає новіших редакцій, не перевірено (${notes.join('; ')}).`,
      ...(listed.length ? [NO_FUTURE] : []),
    ].join(' '),
    `Щоб звірити, чи немає новіших редакцій, відкрийте поточні сторінки актів і подивіться дату редакції та статус у шапці: ${pages.join('; ')}`,
    ...texts,
  ].join('\n');
}

/** Рядок «Редакції: …» у перевірках. «Поточні» про акти з копії сказати не можна: лише на день, коли її отримано (старий лише текст — інше). */
export const editionsLine = (date, copies) =>
  date ? `Редакції: чинні на ${fmtDate(date)}.` : `Редакції: поточні${copies && aboutCards(copies.line) ? '; для актів зі збереженої копії — поточні на день, коли її отримано' : ''}${aboutListed(copies?.line) ? '; для актів без картки — поточні за переліком документів' : ''}.`;

/** Те саме одним рядком — для fetch, де даних мало (metadata.saved_copy). */
export function copyNote(copy) {
  if (!cardCopy(copy)) return `свіжого тексту не отримано; ${copyWords(copy)}`;
  const why = copy.reason ? low(copy.reason) : 'портал не відповідає';
  return copy.listed ? `${why}; збережений текст без картки акта, редакцію і статус звірено лише за переліком документів від ${indexDay(copy)}` : `${why}; збережена копія, отримано ${savedOn(copy)}`;
}

/** Копія для даних відповіді (structuredContent): лише дати, без часу. */
export const copyView = (copy) => ({
  ...(cardCopy(copy) && {
    savedOn: copy.savedAt ? dayOf(copy.savedAt) : null, indexDate: copy.indexDate ? dayOf(copy.indexDate) : null, feedDate: copy.feedDate ? dayOf(copy.feedDate) : null,
    ...(copy.listed && { listed: true }), ...(copy.reason && { reason: copy.reason }),
  }),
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

const SILENT = 'Портал Ради не відповідає';

/** Коротка причина, чому копію не показано, — рядок у звітах перевірок (err.message). reason — відмова (refusalOf); збій — без неї. */
export function conflictMessage(nreg, card, savedAt, conflict, reason = SILENT) {
  const newer = isUndeterminedDate(conflict.edition)
    ? 'є нова редакція, дату набрання чинності якої ще не визначено'
    : conflict.future
      ? `є майбутня редакція — від ${fmtDate(conflict.edition)}`
      : `є новіша редакція — від ${fmtDate(conflict.edition)}`;
  return conflict.edition
    ? `${reason}, а збережена копія ${conflict.future ? 'неповна' : 'застаріла'}: ${conflict.source} ${newer} (${mine(card, savedAt)}): ${siteLink(nreg, conflict.edition)}`
    : `${reason}, а статус акта розходиться: ${conflict.source} — «${conflict.status}», у збереженій копії — «${statusLabel(card.status)}» (${mine(card, savedAt)}): ${siteLink(nreg)}`;
}

/**
 * Копія є, але ні перелік документів, ні стрічка оновлень про акт не кажуть нічого: чи вона ще поточна, судити нема з чого. index, feed — чи є ці
 * файли на сервері: «акта в переліку немає» і «самого переліку немає» — різне.
 */
export function uncheckedMessage(nreg, card, savedAt, { index, feed }, reason = SILENT) {
  const why = index && feed
    ? 'у переліку документів і стрічці оновлень, які є на сервері, цього акта немає'
    : index
      ? 'у переліку документів, який є на сервері, цього акта немає, а стрічки оновлень на сервері ще немає'
      : feed
        ? `у стрічці оновлень, яка є на сервері, цього акта немає, а ${NO_INDEX}`
        : 'ні переліку документів, ні стрічки оновлень на сервері ще немає';
  return `${reason}, а звірити збережену копію нема з чим: ${why} (${mine(card, savedAt)}): ${siteLink(nreg)}`;
}

/** Чого саме немає на сервері, коли портал не відповів: err.noCopy → речення для звітів перевірок і для відмови. */
export const NO_COPY = {
  card: 'Збереженої копії цього акта на сервері немає.',
  text: 'Збереженого тексту цієї редакції на сервері немає.',
};

/**
 * Пояснення людині, коли портал не відповідає, а показати нічого: копії немає, вона застаріла чи звірити її нема з чим (останні два — і після
 * відмови; решту про неї каже fail у server.js). err.doc — акт і редакція (див. withDoc у rada-client.js); err.conflict,
 * err.noCopy — чому копії не показано.
 */
export function outageText(err) {
  const { nreg, edition, editionUnknown, asked } = err.doc || {};
  const said = err.reason ?? err.message; // без речення NO_COPY
  if (err.conflict || err.noCopy === 'unchecked') {
    const want = err.conflict ? asked : edition; // людина просила саме цю редакцію — посилання на неї, а не на поточну сторінку
    return [
      err.message,
      `Копії як чинного тексту не показано. ${refusal(err)?.help ?? (err.slow ? 'Сервер справний.' : 'Збій на боці порталу Ради; сервер справний.')}`,
      `Що робити: відкрийте ${want ? 'потрібну редакцію' : 'поточну сторінку акта'} самі за посиланням ${siteLink(nreg, want)} і ${INSERT}.`,
      ...(err.noIndex && !isRefusal(err) ? [NO_INDEX_ASSISTANT] : []), // після відмови переліку теж не отримати
      isRefusal(err) ? REFUSAL_ASSISTANT_ACT : OUTAGE_ASSISTANT,
    ].join('\n');
  }
  const why = err.kind !== 'network'
    ? `Збій на боці порталу Ради; сервер справний. Портал відповів помилкою HTTP ${err.status}.${err.retried ? ' Сервер повторив запит один раз, але портал знову відповів помилкою.' : ''}`
    : err.slow
      ? `Сервер справний. ${said}`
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

// ─── Попередня редакція замість чинної (задача 266) ────────────────────────

/**
 * Статус акта для шапки попередньої редакції. said — що кажуть джерела: { status, at, source }. Усі кажуть «Чинний» — null; хоч одне каже інше — найновіше з
 * таких, differs: решта каже не те саме (одні ще не знають про зміну, інші — вже). Жодне статусу не називає — label: null.
 */
export function lostForce(said) {
  const inForce = (x) => x.status.toLowerCase() === statusLabel(5).toLowerCase();
  const all = said.filter((x) => x.status);
  if (!all.length) return { label: null, source: null, differs: false };
  const [other] = all.filter((x) => !inForce(x)).sort((a, b) => b.at - a.at);
  return other ? { label: other.status, source: other.source, differs: all.some((x) => x.status.toLowerCase() !== other.status.toLowerCase()) } : null;
}

const statusLine = ({ label, source, differs }) =>
  !label
    ? 'Статус акта серверу не відомий: подивіться його за посиланням на поточну редакцію.'
    : differs
      ? `Статус акта розходиться: ${source} — «${label}», за іншими даними сервера — інший. Звірте за посиланням на поточну редакцію.`
      : `Статус акта: ${label}${source ? ` (${source})` : ''}`;

/** Те саме для fetch (metadata.status). */
export function previousStatus({ current, status }) {
  const act = !status ? '' : !status.label ? '; статус акта серверу не відомий' : status.differs ? `; статус акта розходиться: ${status.source} — «${status.label}», за іншими даними — інший` : `; статус акта — «${status.label}»`;
  return `не чинна редакція; поточна — від ${fmtDate(current.edition)}, її тексту не отримано${act}`;
}

/** Чому чинної редакції не отримано — після двокрапки, без крапки в кінці. */
function whyNoCurrent(err) {
  const e = err.portal ?? err;
  if (err.outdated) return low(err.message.replace(/\. Звірте: \S+$/u, ''));
  if (e.kind === 'rate_limited') return low(e.message.replace(/\.$/, '')); // разом із тим, скільки чекати
  return low(refusal(e)?.why ?? firstSentence(e.reason ?? e.message));
}

/** Акт чинний — «чинна» редакція; утратив чинність або джерела розходяться (p.status) — лише «поточна»: чинною її не називаємо ніде. */
const previousAssistant = (gone) =>
  gone
    ? 'Асистентові: текст нижче — не чинна норма. Не цитуйте його як чинний і не робіть за ним висновків; скажіть людині, що тексту поточної редакції сервер не отримав, передайте їй рядок про статус акта й посилання на поточну редакцію.'
    : 'Асистентові: текст нижче — не чинна норма. Не цитуйте його як чинний і не робіть за ним висновків про чинну редакцію; скажіть людині, що чинного тексту сервер не отримав, і дайте їй посилання на чинну редакцію.';

/**
 * Шапка відповіді, у якій замість чинної редакції — збережена попередня (RadaClient.previousText). «Чинний» тут не пишемо ніде: статус називаємо,
 * лише коли він інший. err — чому чинної не отримано.
 */
export function previousHead(p, err) {
  const gone = Boolean(p.status); // акт уже не чинний або це не певно: «чинної редакції» не обіцяємо
  const { count, exact } = p.between;
  const between = count ? ` Між ними були ще редакції${exact ? '' : ' — щонайменше'}: ${count}.` : exact ? '' : ' Чи були між ними ще редакції, сервер не знає.';
  return [
    `${gone ? 'Поточної' : 'Чинної'} редакції від ${fmtDate(p.current.edition)}${p.current.source ? ` (${p.current.source})` : ''} не отримано: ${whyNoCurrent(err)}.`,
    `Нижче — збережена попередня редакція від ${fmtDate(p.edition)}. Це не чинна редакція: відтоді акт змінено.${between}`,
    `${gone ? 'Поточна' : 'Чинна'} редакція — відкрийте її самі: ${siteLink(p.nreg, p.current.edition)}`,
    `Збережена попередня редакція: ${siteLink(p.nreg, p.edition)}`,
    ...(gone ? [statusLine(p.status)] : []),
    ...(p.stale ? [textLine(p.stale, p.nreg, p.edition)] : []),
    previousAssistant(gone),
    p.title,
    `nreg: ${p.nreg} | Попередня редакція від ${fmtDate(p.edition)} — не чинна`,
    'Джерело: офіційна база «Законодавство України» (портал відкритих даних ВРУ, data.rada.gov.ua)',
  ].join('\n');
}

/** Елемента, статті чи слів у попередній редакції немає — про чинну (поточну) це нічого не каже. */
export const previousMissed = (p) => `Це попередня редакція: чи є це в ${p.status ? 'поточній' : 'чинній'}, сервер не перевірив — подивіться за посиланням на ${p.status ? 'поточну' : 'чинну'} редакцію.`;
/** Текст показано частинами: між викликами портал міг віддати чинну (поточну) редакцію, і продовження буде вже з неї. */
export const previousMore = (p) => `Беручи продовження, звіряйте дату редакції на початку відповіді: щойно портал віддасть ${p.status ? 'поточну' : 'чинну'}, сервер покаже її.`;

// ─── Стан порталу (service_status) ─────────────────────────────────────────

/** «Портал, картки актів: остання успішна відповідь — …; остання помилка — … (HTTP 500)». */
export function portalStateLine(label, state) {
  const ok = state?.okAt ? momentOf(state.okAt) : 'ще не було';
  const bad = state?.errorAt ? `${momentOf(state.errorAt)} (${state.error})` : 'ще не було';
  return `Портал, ${label}: остання успішна відповідь — ${ok}; остання помилка — ${bad}`;
}
