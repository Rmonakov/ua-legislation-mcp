import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SILENCE_MS, USER_AGENT } from './config.js';
import { httpGet } from './http.js';
import { decodeCp1251, decodeText } from './cp1251.js';
import { encodeNregPath, fmtDate, isUndeterminedDate, safeName, statusLabel, todayYmd } from './format.js';
import { parseVidnosh } from './links.js';
import { PORTAL_LOG_FILE, PORTAL_PAUSE_FILE, PortalLog, PortalPause, nextText, refusalMessage } from './portal-pause.js';
import { currentKey, currentPortalErrors, currentPreload, runInBackground } from './request-context.js';
import { NO_COPY, SLOW, conflictMessage, copyAllowed, copyConflict, dayOf, downReason, firstSentence, isOutage, lostForce, outdatedMessage, refusalOf, uncheckedMessage } from './saved-copy.js';
import { BUSY_CODES, SharedFile, removeStalePaceTmp, writeFileAtomic } from './shared-file.js';

export class RadaError extends Error {
  constructor(kind, message, status = 0) {
    super(message);
    this.name = 'RadaError';
    this.kind = kind;
    this.status = status;
    /** Чи сервер уже повторив запит після помилки порталу (і повтор теж не вдався). */
    this.retried = false;
    /** Портал відповів, але замість тексту — порожньо або чужа адреса (_loadText): акт є, лише тексту не віддано. */
    this.noText = false;
    /** Якого акта стосувався запит: { nreg, edition, … } (див. withDoc) — для офіційного посилання в поясненні людині. */
    this.doc = null;
    /** Портал не відповідає або відмовив, а збережена копія застаріла: що саме новіше (див. copyConflict у saved-copy.js). */
    this.conflict = null;
    /**
     * Портал не відповідає, і копії показати не можна: 'card' — картки акта на сервері немає, 'text' — немає тексту цієї редакції,
     * 'unchecked' — картка є, але звірити її нема з чим; null — копії не шукали.
     */
    this.noCopy = null;
    /** Відмова 429: { texts, until, named, short, others, textsOnly } — що закрито й до якого часу (див. PortalPause.refusal у portal-pause.js). */
    this.pause = null;
    /** Запиту не надіслано: ще діє пауза після попередньої відмови 429. */
    this.held = false;
    /** Запит пішов, а портал мовчить понад SILENCE_MS: відповіді ще немає, але й помилки теж — запит триває (див. _wait). */
    this.slow = false;
    /**
     * Збережений текст редакції застарів за карткою, а свіжого не отримано: { stop, lost } — відмова порталу, після якої решти не просять (див.
     * stopOf), і чи причина — збій або відмова (copyAllowed).
     */
    this.outdated = null;
    /** Первинна помилка порталу, якщо ця — про конкретний акт: копії немає, вона застаріла чи звірити її нема з чим (див. _outageError). */
    this.portal = null;
  }
}

/**
 * Після цієї помилки перевірка в тому самому виклику нічого більше в порталу не просить: ліміт, квота, 403, 429. Виняток — пауза лише на тексти:
 * картки портал віддає, тож статус і дату редакції решти актів людина має побачити.
 */
const stopsPortal = (err) =>
  err instanceof RadaError && (err.kind === 'daily_limit' || err.kind === 'key_quota' || (err.kind === 'rate_limited' && !err.pause?.textsOnly) || err.status === 403);

/**
 * Відмова порталу, через яку перевірка в цьому виклику решти не просить, або null. Текст застарів — відмова на запит свіжого, а не сама ця помилка;
 * копія одного акта застаріла — первинна відмова: причиною для решти актів чужа копія бути не може.
 */
export const stopOf = (err) => {
  if (err?.outdated) return err.outdated.stop;
  const e = err?.portal ?? err;
  return stopsPortal(e) ? e : null;
};

/** Тимчасові збої порталу: після них сервер один раз повторює запит. Решту кодів (403, 404, 429 …) не повторює ніколи. */
const RETRY_STATUS = new Set([500, 502, 503, 504]);

/**
 * Додає до помилки порталу акт і редакцію, яких стосувався запит. extra: editionUnknown — дату редакції назвала людина, а картки
 * не отримано, тож чи є така редакція, невідомо; editionListed — картка цю редакцію називає, а її тексту портал не має (404).
 */
function withDoc(err, nreg, edition = null, extra = {}) {
  if (err instanceof RadaError) err.doc = { nreg, edition: edition || err.doc?.edition || null, ...extra };
  return err;
}

/** Лічильник відмов порталу для журналу звернень: лише код HTTP. */
function countPortalError(portalErrors, status) {
  if (portalErrors) portalErrors[status] = (portalErrors[status] || 0) + 1;
}

/** 404 на текст редакції, яку картка називає, — не «редакції немає», а відмова: так і кажемо, і в журналі рахуємо. Решта помилок — без змін. */
function textError(err, nreg, edition, listed) {
  if (!(err instanceof RadaError && err.kind === 'not_found' && edition && listed)) return withDoc(err, nreg, edition);
  countPortalError(currentPortalErrors(), 404);
  const which = isUndeterminedDate(edition) ? 'редакції, дату якої ще не визначено' : `редакції від ${fmtDate(edition)}`;
  const e = new RadaError('not_found', `Портал не віддав тексту ${which} (HTTP 404), хоча в картці «${nreg}» ця редакція є.`, 404);
  return withDoc(e, nreg, edition, { editionListed: true });
}

/**
 * Умова повтору для викликів з межею часу (check_references, check_project тощо): повтор — лише якщо він і ще more потрібних
 * після нього запитів починаються в межах budgetMs від started. Інакше повтор вивів би перевірку за її межу.
 */
export function retryInBudget({ client, started, budgetMs, now = () => Date.now() }) {
  return (more = 0) => () => now() - started + (client.estimateWaitMs?.(1 + more) ?? 0) <= budgetMs;
}

/** Що саме просили в порталу — для стану порталу в service_status, паузи після 429 і журналу запитів: картку, текст чи інше (null). */
const portalKind = (pathname) => (pathname.startsWith('/laws/card/') ? 'card' : pathname.startsWith('/laws/show/') ? 'text' : null);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Файл тексту, більший за стільки байтів, порожнім не буває: щоб це знати, його не відкриваємо (_hasFile). */
const TEXT_SURE = 1024;

/** Стільки після останнього чужого запиту збирання запасу (src/preload.js) мовчить: людина, найімовірніше, ще працює, і наступний запит — за нею. */
const QUIET_MS = 30_000;
/** Збиранню запасу зараз просити не час: запиту не надіслано або сервер сам його обірвав (cancelled) — портал ні в чому не відмовляв. */
const preloadHeld = (gate, { cancelled = false } = {}) => {
  gate.yielded = true;
  gate.cancelled ||= cancelled;
  return Object.assign(new RadaError('preload', 'Запас текстів: зараз портал не питаємо.'), { held: true });
};

/** Запит, якого вже ніхто не чекає (людина пішла зі збереженою копією), не надсилаємо або обриваємо — див. _wanted і close. */
const unasked = () => Object.assign(new RadaError('unasked', 'На відповідь порталу вже ніхто не чекає.'), { held: true });
/** Ця помилка — не про акт, а про того, хто почав спільний запит: хто до нього приєднався, просить від себе. */
const notMine = (err) => err?.kind === 'key_quota' || err?.kind === 'unasked';
/** Кожному, хто чекав на спільний запит, — своя помилка: далі в неї дописують акт і редакцію (withDoc). */
const ownError = (err) => (err instanceof RadaError ? Object.assign(new RadaError(err.kind, err.message, err.status), err) : err);

/**
 * Замок pace.lock тримають кілька мілісекунд (прочитати й записати pace.json).
 * Старіший замок лишився від процесу, що аварійно завершився, — його прибираємо.
 */
const PACE_LOCK_STALE_MS = 5_000;
const PACE_LOCK_RETRY_MS = 10;
/** Windows відповідає «зайнято», поки файл замка видаляється; стільки чекаємо, перш ніж обійтися без замка. */
const PACE_LOCK_BUSY_MS = 1_000;
/** pace.json зайнятий: пробуємо знову, відпустивши замок, — до секунди, а тоді пишемо в запасний файл (зайнятий і він — ще до секунди). */
const PACE_FILE_RETRY_MS = 50;
const PACE_WRITE_TRIES = 20;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Час початку останнього запиту з вмісту pace.json; 0 — невідомий. */
function paceTime(raw) {
  try {
    const t = JSON.parse(raw)?.lastStart;
    return Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
}

function isWritableDir(dir) {
  try {
    if (!dir || !path.isAbsolute(dir)) return false;
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/** Майбутня редакція ще може змінитися: скільки її збережений текст віддаємо, не питаючи портал, і скільки не питаємо знову після невдачі. */
const FUTURE_TEXT_MS = 7 * 86_400_000;
const REFRESH_PAUSE_MS = 30 * 60_000;
/** День першої версії сервера: редакцію, давнішу за нього, збережено вже чинною чи минулою, хоч би й без запису про дату. */
const FIRST_VERSION_DAY = '20261124';

/**
 * Що картка каже про редакцію: own — її підстава й обсяг тексту, before — попередні редакції (майбутні накопичують їхні зміни). Умови набрання
 * чинності (comment) тут немає: текст від неї не залежить.
 */
function editionMark(card, edition) {
  const eds = (Array.isArray(card?.eds) ? card.eds : []).map((e) => [String(e?.datred ?? ''), String(e?.pidstava ?? ''), Number(e?.size) || 0]);
  const before = eds.filter(([d]) => d < edition).map(([d, basis]) => `${d}:${basis}`).sort();
  return {
    own: eds.filter(([d]) => d === edition).map(([, basis, size]) => `${basis}:${size}`).join('|'),
    before: crypto.createHash('sha256').update(before.join('|')).digest('hex').slice(0, 16),
  };
}

/** Код документа з посилання стрічки: …/go/<nreg>/edРРРРММДД або …/laws/show/<nreg>. */
function nregFromLink(link) {
  const m = String(link).match(/\/(?:go|laws\/show|laws\/main)\/(.+?)(?:\/ed\d{8})?\/?(?:[?#].*)?$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

function stripBom(s) {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/**
 * Клієнт офіційного порталу відкритих даних Верховної Ради.
 * Усі запити йдуть по черзі, з паузою між ними, з User-Agent «OpenData»,
 * з добовими лімітами й кешем на диску.
 */
export class RadaClient {
  /** log — докладний журнал; warn — те, що має бути видно завжди: спільну паузу не вдалося записати. */
  constructor(cfg, { log = () => {}, warn = log } = {}) {
    this.cfg = cfg;
    this.log = log;
    this.cacheWarning = null;
    // Тека кешу має бути доступна для запису; інакше — тимчасова тека системи.
    if (!isWritableDir(cfg.cacheDir)) {
      const fallback = path.join(os.tmpdir(), 'ua-legislation-mcp');
      this.cacheWarning = `Тека кешу «${cfg.cacheDir}» недоступна для запису; використовується ${fallback}.`;
      log(this.cacheWarning);
      cfg.cacheDir = fallback;
      if (!isWritableDir(fallback)) {
        this.cacheWarning += ' Тимчасова тека теж недоступна — кеш вимкнено.';
        this._noDisk = true;
      }
    }
    this.dir = cfg.cacheDir;
    // Черга до порталу: підчерга на кожен ключ, запити беруться по колу (lanes — у порядку черги).
    this._lanes = new Map();
    this._pumping = false;
    this._lastStart = 0;
    this._pace = new SharedFile(path.join(this.dir, 'pace.json'), { tries: PACE_WRITE_TRIES, warn });
    if (!this._noDisk) removeStalePaceTmp(this.dir);
    this._paceLock = path.join(this.dir, 'pace.lock');
    // Пауза після 429 — теж спільна, але в окремому файлі: pace.json кожен запит перезаписує цілком.
    this.pause = new PortalPause(path.join(this.dir, PORTAL_PAUSE_FILE), { locked: (fn) => this._withPaceLock(fn), warn });
    this.portalLog = new PortalLog(path.join(this.dir, PORTAL_LOG_FILE), { log });
    this._usageFile = path.join(this.dir, 'usage.json');
    this._usageSeen = null; // найбільше з того, що цей процес бачив у файлі чи записав туди
    this._usageUnsaved = null; // свої запити, яких записати не вдалося
    this._syncUsage();
    // Добова квота на ключ HTTP-режиму: quotaFor(key) → ліміт запитів до порталу (0 — без квоти).
    // Типово квоти немає; bin/cli.js підставляє ліміти з файлу ключів і RADA_KEY_DAILY_LIMIT.
    this.quotaFor = () => 0;
    this._keyUsageFile = path.join(this.dir, 'key-usage.json');
    this.keyUsage = { day: todayYmd(), keys: {} };
    this._memo = new Map();
    // Перелік документів (IndexStore) — для звірки збереженої копії, коли портал не віддає карток; під'єднує сам IndexStore.
    this._catalog = null;
    this._savedFeedMemo = null;
    // Свіжого тексту майбутньої редакції не отримано: файл тексту (404 тощо) або '' (портал не віддає текстів узагалі) → { at, reason }.
    this._refreshFailed = new Map();
    // Запити, які вже тривають або стоять у черзі (_ask): що просять → { answer, asked, waiting, sent, lanes, item }.
    this._jobs = new Map();
    this._flight = null; // запит людини, на який портал ще не відповів: { job, abort, silent, timer } (_watch)
    this._waiting = new Set(); // хто чекає на портал і має що показати зі збереженого, щойно він замовкне (_wait)
    this._failing = false; // останній запит закінчився збоєм або відмовою
    this._closing = false; // сервер закривають (close)
    this._stateFile = path.join(this.dir, 'portal-state.json');
    this._state = {};
    // Чи відповідав портал на запит картки або тексту: { kind, ok, code } — для зведення збоїв (UsageLog.note). Ставить bin/cli.js.
    this.onPortal = null;
    // Портал відмовив або не відповів: { code, preload } — на будь-чий запит; code — HTTP або null. Ставить Preloader (src/preload.js).
    this.onTrouble = null;
    this._othersAt = -Infinity; // коли востаннє починався чи закінчувався запит не збирання
    this._preloading = null; // запит збирання, на який портал ще не відповів: { started, abort, timer }
  }

  /** Під'єднує перелік документів: { known(nreg) } — що він знає про акт, без запитів до порталу. */
  useCatalog(catalog) {
    this._catalog = catalog;
  }

  // ---------- стан порталу (service_status) ----------

  /**
   * Остання успішна відповідь і остання помилка порталу — окремо для карток (card) і текстів (text): { okAt, errorAt, error }.
   * Файл спільний для процесів з однією текою кешу й переживає перезапуск; береться пізніше з двох (файл і пам'ять).
   */
  portalState() {
    const disk = readJson(this._stateFile) || {};
    const out = {};
    for (const kind of ['card', 'text']) {
      const [a, b] = [disk[kind], this._state[kind]].map((x) => (x && typeof x === 'object' ? x : {}));
      const at = (x, k) => (Number.isFinite(x[k]) && x[k] > 0 ? x[k] : 0);
      const last = at(a, 'errorAt') > at(b, 'errorAt') ? a : b;
      out[kind] = { okAt: Math.max(at(a, 'okAt'), at(b, 'okAt')), errorAt: at(last, 'errorAt'), error: at(last, 'errorAt') ? String(last.error ?? '') : '' };
    }
    return out;
  }

  /**
   * Записує відповідь порталу на картку чи текст. error — '' (віддав дані) або код помилки. outage — чи це збій порталу і який: код HTTP
   * (5xx, 403), 'none' — не відповів, 'format' — замість даних щось інше; null — не збій і не доказ, що портал працює (429, 404).
   */
  _notePortal(kind, error, outage = null) {
    if (!kind) return;
    if (!error || outage) this.onPortal?.({ kind, ok: !error, code: outage });
    this._state = this.portalState();
    Object.assign(this._state[kind], error ? { errorAt: Date.now(), error } : { okAt: Date.now() });
    try {
      writeFileAtomic(this._stateFile, JSON.stringify(this._state));
    } catch {
      /* тека недоступна — стан лише в пам'яті */
    }
  }

  // ---------- портал мовчить: збережене — людині, а запит доходить у фоні (задача 303) ----------

  /**
   * Запит людини щойно пішов на портал: від цієї миті рахуємо мовчання — час у черзі сюди не входить. Картка й текст мають надійти цілком; переліки й
   * довідники (kind null) бувають великі, тож для них мовчання — SILENCE_MS без жодного байта.
   */
  _watch(kind, job, abort) {
    const flight = { job, abort, silent: false, timer: null };
    const start = () => {
      clearTimeout(flight.timer);
      flight.silent = false;
      flight.timer = setTimeout(() => {
        flight.silent = true;
        for (const look of [...this._waiting]) look();
      }, SILENCE_MS);
    };
    flight.heard = () => {
      if (!kind && this._flight === flight) start();
    };
    flight.end = () => {
      clearTimeout(flight.timer);
      this._flight = null;
    };
    if (job) job.sent = true;
    this._flight = flight;
    start();
    return flight;
  }

  /**
   * Спільний запит за карткою, текстом чи довідником: хто просить те саме (key), поки він триває, чекає на нього ж, а не робить нового. Запит іншої людини
   * ще не пішов — він стає й у чергу того, хто приєднався (_join): чия надійде раніше, з тієї й піде, тож за всіма чужими актами ніхто не чекає. run(opts) —
   * уся робота разом із записом у кеш: вона доходить кінця, навіть якщо людина вже пішла зі збереженим. mayRetry — чи дозволяє повтор хоч хтось із тих, хто просив.
   * saved(err) — що показати, коли портал мовчить понад SILENCE_MS (байдуже, на цей запит чи на той, що попереду в черзі); нічого показати — null або
   * помилка: тоді чекаємо далі, до межі запиту. Повертає { got } — результат run або { copy, err } — збережене й причину.
   */
  async _ask(key, run, { mayRetry = () => true, saved = null } = {}) {
    if (currentPreload()) return { got: await run({ mayRetry }) }; // людина, якій потрібне те саме, на збирання не чекає: її запит — попереду
    for (;;) {
      let job = this._jobs.get(key);
      const own = !job;
      if (own) this._jobs.set(key, (job = { answer: null, asked: [], waiting: 0, sent: false, lanes: new Set(), item: null }));
      this._join(job, currentKey() ?? '');
      job.asked.push(mayRetry);
      job.waiting++;
      if (own) {
        job.answer = run({ job, mayRetry: () => job.asked.some((may) => may()) }).finally(() => this._jobs.delete(key));
        job.answer.catch((err) => this.log(`${key}: ${err.message}`)); // людини вже може не бути, а помилка без обробника зупинила б сервер
      }
      try {
        const end = await this._wait(job, saved);
        if (own || !notMine(end.got?.stop)) return end;
      } catch (err) {
        if (own || !notMine(err)) throw ownError(err);
      }
    }
  }

  /** Чекає на відповідь порталу або, щойно він замовкне, віддає збережене (див. _ask). Сам запит від цього не змінюється. */
  _wait(job, saved) {
    return new Promise((resolve, reject) => {
      const leave = (done, value) => {
        if (!this._waiting.delete(look)) return;
        job.waiting--;
        this._dropUnasked();
        done(value);
      };
      const look = () => {
        if (!saved || !this._flight?.silent) return;
        const err = Object.assign(new RadaError('network', `${SLOW}.`), { slow: true });
        let copy = null;
        try {
          copy = saved(err);
        } catch (e) {
          if (!(e instanceof RadaError)) this.log(`saved copy: ${e.message}`); // RadaError — копії показати не можна: чекаємо на портал
        }
        if (copy) leave(resolve, { copy, err });
      };
      this._waiting.add(look);
      job.answer.then((got) => leave(resolve, { got }), (err) => leave(reject, err));
      look();
    });
  }

  /**
   * Чи надсилати запит, коли надійшла його черга. Розпочатий (і його єдиний повтор) іде далі завжди. Людина пішла зі збереженим ще до надсилання — лише якщо
   * портал тим часом відповів: поки він не працює, покинуті запити по дві хвилини тримали б тих, кому показати нічого.
   */
  _wanted(job) {
    return job.waiting > 0 || (!this._closing && (job.sent || !this._failing));
  }

  /** Сервер закривають: запит, на який уже ніхто не чекає, не має тримати процес. Ті, на які чекають, доходять, як завжди. */
  close() {
    this._closing = true;
    this._dropUnasked();
  }

  _dropUnasked() {
    if (this._closing && this._flight?.job?.waiting === 0) this._flight.abort.abort();
  }

  // ---------- черга, паузи, ліміти ----------

  /**
   * Добовий лічильник спільний для всіх процесів з тією самою текою кешу
   * (сервер у Claude Desktop, другий сервер, скрипт): перед кожною перевіркою ліміту
   * перечитуємо usage.json. За той самий день беремо більше з двох значень (файл і пам'ять),
   * щоб чужий запис зі старішим числом не зменшив лічильник, і додаємо свої запити, яких
   * записати не вдалося: інакше вони зникли б, щойно інший процес запише свої. Новий день — з нуля.
   */
  _syncUsage() {
    const day = todayYmd();
    const disk = readJson(this._usageFile);
    const count = (u, key) => (u && u.day === day && Number.isFinite(u[key]) && u[key] > 0 ? u[key] : 0);
    const total = (fn) => ({ day, requests: fn('requests'), bytes: fn('bytes') });
    this._usageSeen = total((key) => Math.max(count(disk, key), count(this._usageSeen, key)));
    this._usageUnsaved = total((key) => count(this._usageUnsaved, key));
    this.usage = total((key) => this._usageSeen[key] + this._usageUnsaved[key]);
  }

  /** Додає свої запити й байти до спільного лічильника (а не перезаписує його своїм числом). */
  _addUsage(requests, bytes = 0) {
    this._syncUsage();
    this.usage.requests += requests;
    this.usage.bytes += bytes;
    try {
      writeFileAtomic(this._usageFile, JSON.stringify(this.usage));
      this._usageSeen = this.usage;
      this._usageUnsaved = null;
    } catch {
      // Файл зайнятий чи недоступний: не чекаємо, запишеться разом із наступним запитом.
      this._usageUnsaved.requests += requests;
      this._usageUnsaved.bytes += bytes;
    }
  }

  /** Лічильники ключів за добу — спільні для процесів з однією текою кешу (key-usage.json), як usage.json. */
  _syncKeyUsage() {
    const day = todayYmd();
    const disk = readJson(this._keyUsageFile);
    const keys = {};
    const take = (u) => {
      if (!u || u.day !== day || !u.keys || typeof u.keys !== 'object') return;
      for (const [k, n] of Object.entries(u.keys)) if (Number.isFinite(n) && n > 0) keys[k] = Math.max(keys[k] || 0, n);
    };
    take(disk);
    take(this.keyUsage);
    this.keyUsage = { day, keys };
  }

  _addKeyUsage(key) {
    this._syncKeyUsage();
    this.keyUsage.keys[key] = (this.keyUsage.keys[key] || 0) + 1;
    try {
      writeFileAtomic(this._keyUsageFile, JSON.stringify(this.keyUsage));
    } catch {
      /* кеш недоступний — лічильник лише в пам'яті */
    }
  }

  /** Квота ключа на сьогодні: { requests, limit } (limit 0 — без квоти). */
  keyUsageInfo(key) {
    this._syncKeyUsage();
    return { requests: key ? this.keyUsage.keys[key] || 0 : 0, limit: key ? Number(this.quotaFor(key)) || 0 : 0 };
  }

  /**
   * Орієнтовно, скільки мілісекунд мине, доки виконаються ще `requests` запитів до порталу: залишок поточної паузи,
   * черга інших звернень і власні запити — кожен через паузу. Для часового бюджету check_references і check_amendments:
   * акт, який уже не встигне, краще лишити на наступний виклик, ніж змусити клієнта чекати понад бюджет.
   */
  estimateWaitMs(requests = 1) {
    if (requests <= 0) return 0;
    const last = Math.max(this._lastStart, ...this._pace.read().raws.map(paceTime));
    const first = Math.max(0, Math.min(last + this.cfg.paceMs - Date.now(), this.cfg.paceMs));
    return first + (this.queueLength() + requests - 1) * this.cfg.paceMs;
  }

  /** Скільки запитів чекає в черзі до порталу (для /health). */
  queueLength() {
    return new Set([...this._lanes.values()].flat()).size; // спільний запит стоїть у кількох підчергах, а піде один раз
  }

  /** Чи вільна черга для збирання запасу: чужого запиту немає ні в черзі, ні в дорозі, і людина не просила щойно. */
  idleForPreload() {
    return !this._pumping && !this._lanes.size && Math.abs(Date.now() - this._othersAt) >= QUIET_MS;
  }

  /**
   * Прийшла людина, а портал ще не відповів на запит збирання: даємо йому лише до кінця звичайної паузи (раніше людина однаково не почала б) і розриваємо
   * зв'язок. Інакше завислий запит тримав би її до межі очікування (cfg.timeoutMs).
   */
  _hurryPreload() {
    const p = this._preloading;
    if (!p || p.timer) return;
    p.timer = setTimeout(() => p.abort.abort(), Math.min(Math.max(0, p.started + this.cfg.paceMs - Date.now()), this.cfg.paceMs));
  }

  usageInfo() {
    this._syncUsage();
    return {
      day: this.usage.day,
      requests: this.usage.requests,
      requestLimit: this.cfg.dailyRequestLimit,
      megabytes: Math.round((this.usage.bytes / 1048576) * 10) / 10,
      megabyteLimit: Math.round(this.cfg.dailyByteLimit / 1048576),
      paceSeconds: this.cfg.paceMs / 1000,
    };
  }

  /**
   * Ставить запит у чергу: одночасно виконується лише один. Підчерга — на кожен ключ (lane), наступний запит
   * береться по колу між ключами, тож довга перевірка однієї людини затримує іншу на один-два запити,
   * а не на всю перевірку. Для одного ключа порядок — як був (першим прийшов — першим пішов).
   * job — спільний запит (_ask): він стоїть у підчергах усіх, хто його просив, а виконується один раз.
   */
  _enqueue(fn, lane = '', job = null) {
    return new Promise((resolve, reject) => {
      const item = { fn, resolve, reject, taken: false };
      if (job) job.item = item;
      for (const name of new Set([lane, ...(job?.lanes ?? [])])) this._line(name, item);
      this._pump();
    });
  }

  _line(lane, item) {
    const q = this._lanes.get(lane);
    if (q) q.push(item);
    else this._lanes.set(lane, [item]);
  }

  /** До спільного запиту долучився ще хтось: якщо запит досі в черзі, він стає і в його підчергу. */
  _join(job, lane) {
    if (job.lanes.has(lane)) return;
    job.lanes.add(lane);
    if (job.item && !job.item.taken) this._line(lane, job.item);
  }

  async _pump() {
    if (this._pumping) return;
    this._pumping = true;
    try {
      for (;;) {
        const first = this._lanes.entries().next();
        if (first.done) break;
        const [lane, q] = first.value;
        const job = q.shift();
        job.taken = true;
        // Підчерга йде в кінець кола (або зникає, якщо порожня).
        this._lanes.delete(lane);
        if (q.length) this._lanes.set(lane, q);
        for (const [name, others] of this._lanes) {
          const rest = others.filter((item) => !item.taken); // спільний запит стояв і в чужих підчергах
          if (!rest.length) this._lanes.delete(name);
          else if (rest.length < others.length) this._lanes.set(name, rest);
        }
        try {
          job.resolve(await job.fn());
        } catch (err) {
          job.reject(err);
        }
      }
    } finally {
      this._pumping = false;
    }
  }

  /**
   * Виконує fn (коротку і синхронну) під замком, спільним для всіх процесів з цією текою кешу.
   * Замок — файл pace.lock, створений з прапорцем «лише якщо його ще немає» ('wx'):
   * це атомарно і у Windows, і в macOS/Linux, тож fn у двох процесах не виконується водночас.
   * Якщо замок неможливий (тека недоступна для запису), fn виконується без нього: fn(false) замість fn(true).
   */
  async _withPaceLock(fn) {
    if (this._noDisk) return fn(false);
    const started = Date.now();
    for (;;) {
      let fd;
      try {
        fd = fs.openSync(this._paceLock, 'wx');
      } catch (err) {
        if (err.code === 'EEXIST') {
          if (this._breakStalePaceLock()) continue;
        } else if (!BUSY_CODES.has(err.code) || Date.now() - started > PACE_LOCK_BUSY_MS) {
          this.log(`pace.lock: ${err.code || err.message}; пауза без замка`);
          return fn(false);
        }
        await sleep(PACE_LOCK_RETRY_MS);
        continue;
      }
      try {
        return fn(true);
      } finally {
        try {
          fs.closeSync(fd);
        } catch {
          /* уже закрито */
        }
        try {
          fs.unlinkSync(this._paceLock);
        } catch {
          /* уже прибрано */
        }
      }
    }
  }

  /** Прибирає pace.lock, що лишився від аварійно завершеного процесу. true — можна одразу пробувати знову. */
  _breakStalePaceLock() {
    try {
      const st = fs.statSync(this._paceLock);
      // abs — на випадок переведення годинника: замок «з майбутнього» теж не живий.
      if (Math.abs(Date.now() - st.mtimeMs) <= PACE_LOCK_STALE_MS) return false;
      fs.unlinkSync(this._paceLock);
      this.log('pace.lock: прибрано застарілий замок');
      return true;
    } catch {
      return false; // замок щойно зник або саме видаляється — спробуємо за мить
    }
  }

  /**
   * Чекає своєї черги до порталу. Пауза спільна для всіх процесів з тією самою текою кешу
   * (сервер у Claude Desktop, сервер у Claude Code, скрипт): час початку останнього запиту
   * лежить у pace.json. Під замком беремо пізніший з часів (файли й пам'ять). Якщо пауза
   * ще не минула — відпускаємо замок, чекаємо і перевіряємо знову (поки ми чекали, інший процес
   * міг почати свій запит). Якщо минула — записуємо свій час і лише тоді йдемо на портал:
   * не записалося — пробуємо ще, а потім пишемо в запасний файл (SharedFile), який читають усі копії.
   * Замок тримаємо лише на одну спробу: довше за PACE_LOCK_STALE_MS його вважали б покинутим.
   * go — чи запит ще потрібен (збирання запасу; людина пішла зі збереженим): ні — повертаємо false, і черга одразу береться за наступний.
   */
  async _waitTurn(go = null) {
    let unknownSince = null;
    let tries = 0;
    for (;;) {
      const wait = await this._withPaceLock((locked) => {
        if (go && !go()) return null;
        const now = Date.now();
        const { raws, busy } = this._pace.read();
        const unreadable = busy && locked; // без замка тека недоступна зовсім: пауза — лише в межах цього процесу, чекати нема на що
        const times = [this._lastStart, ...raws.map(paceTime)];
        // Файл не читається або час у ньому «з майбутнього» (годинник перевели назад): коли був останній запит, невідомо.
        // Вважаємо, що щойно: чекаємо повну паузу від цієї миті, а не години й не нуль.
        unknownSince = unreadable || times.some((t) => t > now) ? Math.min(unknownSince ?? now, now) : null;
        const left = Math.max(unknownSince ?? 0, ...times.filter((t) => t <= now)) + this.cfg.paceMs - now;
        if (left > 0) {
          tries = 0;
          return unreadable ? Math.min(left, PACE_FILE_RETRY_MS) : left;
        }
        if (!this._pace.save(JSON.stringify({ lastStart: now }), locked ? ++tries : Infinity)) return PACE_FILE_RETRY_MS;
        this._lastStart = now;
        return 0;
      });
      if (wait === null) return false;
      if (wait <= 0) return true;
      await sleep(wait);
    }
  }

  /** Помилка «429» про чинну паузу: для відповіді порталу і для запиту, якого сервер через паузу не надсилає. null — паузи немає. */
  _refusal(kind) {
    const pause = this.pause.refusal(kind);
    return pause && Object.assign(new RadaError('rate_limited', refusalMessage(pause), 429), { pause });
  }

  /** Перевіряє паузу після 429 і добові ліміти (спільні для всіх процесів) та квоту ключа. kind — що просимо: пауза буває лише на тексти. */
  async _checkLimits(key = null, kind = null) {
    await this.pause.settle();
    const refusal = this._refusal(kind);
    if (refusal) throw Object.assign(refusal, { held: true });
    const over = this._limitError(key);
    if (over) throw over;
  }

  /** Помилка про вичерпаний добовий ліміт (спільний для процесів) чи квоту ключа; null — запит ще можна надіслати. */
  _limitError(key) {
    this._syncUsage();
    if (this.usage.requests >= this.cfg.dailyRequestLimit) {
      return new RadaError('daily_limit', `Досягнуто добового ліміту запитів (${this.cfg.dailyRequestLimit}). Ліміт оновиться завтра; змінити його можна змінною RADA_DAILY_LIMIT.`);
    }
    if (this.usage.bytes >= this.cfg.dailyByteLimit) {
      return new RadaError('daily_limit', `Досягнуто добового ліміту обсягу (${Math.round(this.cfg.dailyByteLimit / 1048576)} МБ). Ліміт оновиться завтра; змінити його можна змінною RADA_DAILY_MB.`);
    }
    if (key) {
      const limit = Number(this.quotaFor(key)) || 0;
      if (limit > 0) {
        this._syncKeyUsage();
        if ((this.keyUsage.keys[key] || 0) >= limit) {
          return new RadaError(
            'key_quota',
            `Вичерпано вашу добову квоту звернень до порталу Ради (${limit}). Акти, які вже є в кеші сервера, і далі доступні; нові — завтра. Якщо квоти замало, зверніться до адміністратора сервера.`,
          );
        }
      }
    }
    return null;
  }

  /**
   * Один запит до порталу. Додаткові заголовки (умовні If-None-Match / If-Modified-Since)
   * дозволені, але User-Agent завжди рівно «OpenData». kind — що просили спочатку (після перенаправлення адреса вже інша). job — див. _ask.
   */
  async _fetch(pathname, { followRedirects = true, headers = {}, kind = portalKind(pathname), job = null } = {}) {
    // Ключ і лічильник відмов беремо тут, у контексті запиту: функцію з черги виконує той, хто саме обслуговує чергу.
    const key = currentKey();
    const portalErrors = currentPortalErrors();
    // Запит збирання запасу в черзі не стоїть: зайнято — відходить ні з чим і пробує пізніше; прийшов хтось, поки він чекав паузи, — поступається.
    const preload = currentPreload();
    if (preload && !(this.idleForPreload() && preload.may(kind))) throw preloadHeld(preload);
    if (!preload) this._othersAt = Date.now();
    const go = preload ? () => !this._lanes.size && preload.may(kind) : job && (() => this._wanted(job));
    const answer = this._enqueue(async () => {
      if (job && !go()) throw unasked();
      await this._checkLimits(key, kind);
      if ((await this._waitTurn(go)) === false) throw preload ? preloadHeld(preload) : unasked();
      // Поки ми чекали, інші процеси могли вичерпати спільний добовий ліміт або дістати від порталу 429.
      await this._checkLimits(key, kind);
      if (preload && !preload.start(kind)) throw preloadHeld(preload);
      if (key && (Number(this.quotaFor(key)) || 0) > 0) this._addKeyUsage(key);

      const url = this.cfg.baseUrl + pathname;
      this.log(`GET ${url}`);
      const abort = new AbortController();
      const sentAt = Date.now();
      const took = () => Math.max(0, Date.now() - sentAt);
      if (preload) this._preloading = { started: this._lastStart, abort, timer: null };
      if (this._lanes.size) this._hurryPreload(); // людина прийшла саме цієї миті
      const flight = preload ? null : this._watch(kind, job, abort);
      let res;
      try {
        res = await httpGet(url, { headers: { ...headers, 'User-Agent': USER_AGENT }, timeoutMs: this.cfg.timeoutMs, signal: abort.signal, onData: flight?.heard });
      } catch (err) {
        if (abort.signal.aborted) {
          this._addUsage(1, err.received);
          this.portalLog.add({ kind, code: 'cancelled', bytes: err.received, ms: took(), preload: Boolean(preload) });
          if (!preload) throw unasked();
          preload.got(kind, null, err.received);
          throw preloadHeld(preload, { cancelled: true });
        }
        this._failing = true;
        this._addUsage(1);
        this.portalLog.add({ kind, ms: took(), preload: Boolean(preload) });
        this.onTrouble?.({ code: null, preload: Boolean(preload) });
        this._notePortal(kind, `немає відповіді: ${err.code || err.message}`, 'none');
        throw new RadaError(
          'network',
          `Сервер ${new URL(this.cfg.baseUrl).host} не відповів (${err.code || err.message}). ` +
            'Сервер Ради може не приймати з\'єднань з-за кордону: запускайте цей MCP-сервер на комп\'ютері або сервері з українською IP-адресою.',
        );
      } finally {
        flight?.end();
        if (preload) {
          clearTimeout(this._preloading.timer);
          this._preloading = null;
        }
      }
      const bytes = res.wireBytes || res.body.length;
      this._addUsage(1, bytes);
      this.portalLog.add({ kind, code: res.status, bytes, ms: took(), headers: res.headers, preload: Boolean(preload) });
      preload?.got(kind, res.status, bytes);
      this._failing = res.status === 429 || res.status === 403 || res.status >= 500;
      if (this._failing) this.onTrouble?.({ code: res.status, preload: Boolean(preload) });
      // Для журналу звернень — лише код. 404 тут не рахуємо: здебільшого це «такого документа немає», а не відмова (виняток — textError).
      if (res.status >= 400 && res.status !== 404) countPortalError(portalErrors, res.status);
      if (res.status >= 400 && res.status !== 404) this._notePortal(kind, `HTTP ${res.status}`, res.status >= 500 || res.status === 403 ? res.status : null);

      if (res.status === 429) {
        await this.pause.refuse(kind, res.headers['retry-after']);
        throw this._refusal(kind);
      }
      if (res.status === 403) {
        if (!preload) this._refreshFailed.set('', { at: Date.now(), reason: 'Портал повернув 403 (доступ заборонено)', lost: true }); // збережені тексти теж не оновлюємо
        throw new RadaError(
          'forbidden',
          'Портал повернув 403 (доступ заборонено). Можливі причини: тимчасове блокування IP захистом від DDoS або змінені вимоги порталу. Спробуйте пізніше; якщо не минає — напишіть адміністратору lawup@rada.gov.ua (вкажіть IP і адресу запиту).',
          403,
        );
      }
      if (res.status === 304) return res; // не змінилося — візьмемо з кешу
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.location;
        if (!followRedirects || !loc) return res;
        const next = new URL(loc, url);
        const base = new URL(this.cfg.baseUrl);
        if (next.host !== base.host) return res; // за межі порталу не переходимо
        return { redirectTo: next.pathname + next.search };
      }
      if (res.status === 404) throw new RadaError('not_found', 'Не знайдено (404).', 404);
      if (res.status >= 400) throw new RadaError('http', `Портал повернув помилку HTTP ${res.status}.`, res.status);
      return res;
    }, key ?? '', job);
    if (preload) return answer;
    this._hurryPreload();
    return answer.finally(() => (this._othersAt = Date.now()));
  }

  /**
   * Запит до порталу з переходом за перенаправленнями. На 500, 502, 503 і 504 — рівно один повтор (рішення власника
   * 22.12.2026): він стає в кінець звичайної черги, тож пауза, добові ліміти й квота ключа діють для нього, як для
   * будь-якого запиту, а запити інших людей ідуть попереду. mayRetry — чи дозволяє повтор той, хто викликає (межа часу).
   */
  async _get(pathname, { mayRetry = () => true, ...opts } = {}) {
    let p = pathname;
    const kind = portalKind(pathname);
    let retried = false;
    for (let hops = 0; hops < 3; ) {
      let res;
      try {
        res = await this._fetch(p, { ...opts, kind });
      } catch (err) {
        if (!(err instanceof RadaError) || !RETRY_STATUS.has(err.status)) throw err;
        if (retried) {
          err.retried = true;
          err.message = `Портал повернув помилку HTTP ${err.status}, повторний запит теж не вдався.`;
          throw err;
        }
        if (!mayRetry()) throw err;
        retried = true;
        this.log(`HTTP ${err.status}: один повтор`);
        continue;
      }
      if (res.redirectTo) {
        p = res.redirectTo;
        hops++;
        continue;
      }
      return res;
    }
    throw new RadaError('http', 'Забагато перенаправлень.');
  }

  // ---------- кеш ----------

  _cachePath(...parts) {
    return path.join(this.dir, ...parts);
  }

  _readCached(file, ttlMs) {
    try {
      const st = fs.statSync(file);
      if (ttlMs !== Infinity && Date.now() - st.mtimeMs > ttlMs) return null;
      return fs.readFileSync(file);
    } catch {
      return null;
    }
  }

  _writeCached(file, data) {
    try {
      writeFileAtomic(file, data);
      return true;
    } catch (err) {
      this.log(`cache write failed: ${err.message}`);
      return false;
    }
  }

  /**
   * Файл із кешем і умовним запитом. Поки кеш свіжий (ttlMs) — портал не запитуємо.
   * Коли застарів — запитуємо з If-None-Match / If-Modified-Since (ETag і Last-Modified
   * зберігаються поруч у *.meta.json); на 304 «не змінилося» беремо кеш і подовжуємо його строк.
   * Так великі файли (doc.txt ~52 МБ, довідники, r.tsv) не завантажуються повторно без потреби. opts — див. _get.
   */
  async _getConditional(pathname, file, ttlMs, opts = {}) {
    const metaFile = `${file}.meta.json`;
    let cached = null;
    let ageMs = Infinity;
    try {
      const st = fs.statSync(file);
      ageMs = Date.now() - st.mtimeMs;
      cached = fs.readFileSync(file);
    } catch {
      cached = null;
    }
    const meta = cached ? readJson(metaFile) || {} : {};
    // ttlMs <= 0 — завжди перевіряти на порталі (вік щойно записаного файлу може бути навіть від'ємним).
    if (cached && ttlMs > 0 && ageMs < ttlMs) {
      return { body: cached, contentType: meta.contentType || null, fromCache: true, notModified: false };
    }
    const headers = {};
    if (cached && meta.etag) headers['If-None-Match'] = meta.etag;
    if (cached && meta.lastModified) headers['If-Modified-Since'] = meta.lastModified;
    const res = await this._get(pathname, { ...opts, headers });
    if (res.status === 304) {
      if (!cached) throw new RadaError('http', 'Портал відповів 304 без збереженої копії.', 304);
      try {
        const now = new Date();
        fs.utimesSync(file, now, now); // кеш знову свіжий
      } catch {
        /* не критично */
      }
      return { body: cached, contentType: meta.contentType || null, fromCache: true, notModified: true };
    }
    const contentType = String(res.headers['content-type'] || '') || null;
    try {
      fs.unlinkSync(metaFile); // старий ETag не повинен залишитися при нових даних
    } catch {
      /* не було */
    }
    if (this._writeCached(file, res.body)) {
      const next = {
        etag: res.headers.etag || null,
        lastModified: res.headers['last-modified'] || null,
        contentType,
        savedAt: new Date().toISOString(),
      };
      this._writeCached(metaFile, JSON.stringify(next));
    }
    return { body: res.body, contentType, fromCache: false, notModified: false };
  }

  // ---------- збережена копія під час збою (задача 220) і після відмови (задачі 266 і 273) ----------

  /** Картка з кешу будь-якого віку: { card, savedAt } або null. */
  _readCard(nreg) {
    const file = this._cachePath('cards', `${safeName(nreg)}.json`);
    try {
      const savedAt = fs.statSync(file).mtimeMs;
      const card = JSON.parse(fs.readFileSync(file, 'utf8'));
      return card && card.nreg ? { card, savedAt } : null;
    } catch {
      return null;
    }
  }

  /** Збережена стрічка оновлень для звірки копії: { rows, asOf } — лише з диска, без запиту до порталу; немає — null. */
  _savedFeed() {
    const file = this._cachePath('updates.tsv');
    try {
      const asOf = fs.statSync(file).mtimeMs;
      if (this._savedFeedMemo?.asOf !== asOf) this._savedFeedMemo = { asOf, rows: this._parseUpdates(fs.readFileSync(file), (readJson(`${file}.meta.json`) || {}).contentType || null) };
      return this._savedFeedMemo;
    } catch {
      return null;
    }
  }

  /**
   * Збережена картка замість тієї, якої портал не віддав (err): з полем savedCopy — коли її отримано і з чим звірено. Стан іде разом із
   * карткою, бо в HTTP-режимі водночас працюють різні люди. Звіряємо з переліком документів і стрічкою оновлень, які вже є на диску, —
   * нових запитів це не додає. Копії немає, звірити нема з чим або відома новіша редакція чи інший статус — помилка (правило 8).
   */
  _savedCard(nreg, err, copies = null) {
    const saved = this._readCard(nreg);
    if (!saved) {
      const listed = copies?.listed ? this._listedCard(nreg, err) : null;
      if (listed) return listed;
      throw this._outageError(err, nreg, null, { noCopy: 'card' });
    }
    const index = this._catalog?.known(nreg) ?? null;
    const feed = this._savedFeed();
    const rows = (feed?.rows || []).filter((r) => r.nreg === nreg);
    const { reason } = refusalOf(err);
    if (!index?.doc && !rows.length) throw this._outageError(err, nreg, null, { noCopy: 'unchecked', noIndex: !index, message: uncheckedMessage(nreg, saved.card, saved.savedAt, { index, feed }, reason) });
    const conflict = copyConflict(saved.card, { index, feed: feed && { asOf: feed.asOf, rows }, savedAt: saved.savedAt });
    if (conflict) throw this._outageError(err, nreg, conflict.edition, { conflict, message: conflictMessage(nreg, saved.card, saved.savedAt, conflict, reason) });
    const savedCopy = { savedAt: saved.savedAt, indexDate: index?.doc ? new Date(index.asOf).getTime() : null, feedDate: feed?.asOf ?? null, noIndex: !index, ...refusalOf(err) };
    return { ...saved.card, savedCopy };
  }

  /**
   * Збережена картка, поки портал мовчить, — те саме, що _savedCard, але чекати ще можна, тож беремо її, лише коли збереженого вистачить на всю відповідь.
   * edition(card) — редакція, текст якої теж потрібен (null — досить картки, '' — у копії такої редакції немає): її тексту на сервері немає або картка
   * показує, що його змінено, — null.
   */
  _cardWhileSilent(nreg, err, copies, edition) {
    const card = this._savedCard(nreg, err, copies);
    const ed = edition?.(card) ?? null;
    if (ed === null) return card;
    const file = this._textFile(nreg, ed);
    return ed && this._hasFile(file) && !this._textAge(file, ed, () => (card.savedCopy.listed ? null : card))?.changed ? card : null;
  }

  /**
   * Картки акта на сервері немає зовсім, а текст є (задача 266): замість картки — запис переліку документів, лише для copies.listed. Перелік має бути не
   * старший за cfg.indexMaxAgeMs і називати чинною саме ту редакцію, текст якої збережено; стрічка оновлень не каже іншого, а новішого тексту, що вже
   * набрав чинності, у кеші немає. Інакше null — відмова: чи текст ще чинний, не доведено (правило 8). Інших редакцій — ні минулих, ні майбутніх — з
   * переліку не видно, тож eds містить лише цю.
   */
  _listedCard(nreg, err) {
    const index = this._catalog?.known(nreg);
    const doc = index?.doc;
    const today = todayYmd();
    const edition = String(doc?.edition ?? '');
    const asOf = index ? new Date(index.asOf).getTime() : NaN;
    if (!/^\d{8}$/.test(edition) || edition > today || !(Date.now() - asOf <= this.cfg.indexMaxAgeMs)) return null;
    const saved = this._savedEditions(nreg);
    if (!this._hasFile(this._textFile(nreg, edition)) || saved.some((ed) => ed > edition && ed <= today)) return null;
    const [org] = doc.organs;
    const card = { nreg: doc.nreg, nazva: doc.title, status: doc.status, poddat: edition, eds: [{ datred: edition }], types: doc.types.join('|'), org: org?.org, orgdat: org?.date, orgnum: org?.num };
    const feed = this._savedFeed();
    if (copyConflict(card, { feed: feed && { asOf: feed.asOf, rows: feed.rows.filter((r) => r.nreg === nreg) }, savedAt: asOf })) return null;
    return { ...card, savedCopy: { savedAt: null, listed: true, indexDate: asOf, feedDate: feed?.asOf ?? null, noIndex: false, ...refusalOf(err) } };
  }

  /** Дати редакцій акта, файли текстів яких є в кеші, — новіші першими. Файл може бути й порожній (_hasFile): тексту немає, але редакція така була. */
  _savedEditions(nreg) {
    const head = `${safeName(nreg)}@`;
    try {
      return fs.readdirSync(this._cachePath('texts')).filter((f) => f.startsWith(head) && /^\d{8}\.txt$/.test(f.slice(head.length))).map((f) => f.slice(head.length, -4)).sort().reverse();
    } catch {
      return []; // теки ще немає
    }
  }

  /** Те саме для всіх актів одним читанням теки: назва файлу до «@» (safeName) → дати. */
  async savedEditions() {
    const out = new Map();
    for (const f of await fs.promises.readdir(this._cachePath('texts')).catch(() => [])) {
      const m = f.match(/^(.+)@(\d{8})\.txt$/);
      if (m) out.set(m[1], [...(out.get(m[1]) ?? []), m[2]]);
    }
    return out;
  }

  /**
   * Чи є в кеші текст поточної редакції акта: редакції edition (з переліку документів) або новішої, що вже набрала чинності, — такий, якого getText заново не
   * проситиме (_textAge). editions — дати збережених текстів, якщо їх уже прочитано.
   */
  hasCurrentText(nreg, edition, editions = this._savedEditions(nreg)) {
    const today = todayYmd();
    return editions.some((ed) => ed >= edition && ed <= today && this._hasFile(this._textFile(nreg, ed)) && !this._textAge(this._textFile(nreg, ed), ed, () => this.peekCard(nreg)));
  }

  /** Обсяг тексту редакції за карткою, яка є в кеші (поле size); 0 — невідомо. */
  sizeInCard(nreg) {
    const card = this._readCard(nreg)?.card;
    const own = (Array.isArray(card?.eds) ? card.eds : []).find((e) => String(e?.datred) === String(card.poddat));
    return Number(own?.size) || 0;
  }

  /**
   * Та сама помилка порталу, але про конкретний акт і з поясненням, чому копії не показано. Після відмови (429, 403, ліміт, квота) речення «збереженої копії немає» не додаємо:
   * відмова звучить так само, як завжди.
   */
  _outageError(err, nreg, edition, { message = null, conflict = null, noCopy = null, noIndex = false, ...extra } = {}) {
    const reason = err.reason ?? err.message;
    const e = new RadaError(err.kind, message ?? [reason, isOutage(err) && NO_COPY[noCopy]].filter(Boolean).join(' '), err.status);
    return withDoc(Object.assign(e, { reason: message ?? reason, retried: err.retried, pause: err.pause, held: err.held, slow: err.slow, portal: err.portal ?? err, conflict, noCopy, noIndex }), nreg, edition, extra);
  }

  /**
   * Збережена попередня редакція, коли тексту чинної не отримано через збій порталу або відмову — copyAllowed (err — помилка getText, якому редакції не називали). Лише з
   * диска, без запитів. Показати її можна тільки під шапкою previousHead: для перевірок і висновків вона не годиться, тож ніхто, крім get_act_text і
   * fetch, її не бере. null — показати нічого: невідомо, яка редакція чинна, її текст є, але чинним його не визнано (інший статус, старий перелік),
   * або раніших немає.
   * current.source — звідки відомо про чинну редакцію (свіжа картка — null); between.exact — чи відомо всі редакції між ними; status — null, якщо акт
   * чинний за всіма джерелами, інакше { label, source, differs } (lostForce).
   */
  previousText(nreg, err) {
    if (!(err?.outdated ? err.outdated.lost : copyAllowed(err)) || err.conflict?.status) return null;
    const today = todayYmd();
    const isPast = (ed) => /^\d{8}$/.test(ed) && ed <= today;
    const saved = this._readCard(nreg);
    const card = saved?.card ?? null;
    const fresh = Boolean(this.peekCard(nreg));
    const inCard = card ? [card.poddat, ...(Array.isArray(card.eds) ? card.eds.map((e) => e?.datred) : [])].map((x) => String(x ?? '')).filter(isPast) : [];
    const index = fresh ? null : this._catalog?.known(nreg);
    const doc = index?.doc ?? null;
    const feed = fresh ? null : this._savedFeed();
    const rows = (feed?.rows || []).filter((r) => r.nreg === nreg);
    // Що кожне джерело каже про акт: редакція, статус і станом на коли. Свіжа картка — єдине джерело.
    const said = [
      ...(doc ? [{ edition: String(doc.edition), status: statusLabel(doc.status), at: new Date(index.asOf).getTime(), source: `за переліком документів від ${dayOf(index.asOf)}` }] : []),
      ...rows.map((r) => ({ edition: String(r.edition), status: String(r.status ?? '').trim(), at: feed.asOf, source: `за стрічкою оновлень від ${dayOf(feed.asOf)}` })),
      ...(card ? [{ edition: String(card.poddat ?? ''), status: statusLabel(card.status), at: saved.savedAt, source: fresh ? null : `за збереженою карткою від ${dayOf(saved.savedAt)}` }] : []),
    ];
    const known = fresh ? said : [...said, ...inCard.map((edition) => ({ edition, source: said.at(-1).source }))];
    const current = known.filter((x) => isPast(x.edition)).sort((a, b) => b.edition.localeCompare(a.edition))[0]; // сортування стале: за рівних дат — перелік
    if (!current) return null;
    const texts = this._savedEditions(nreg).filter((ed) => ed <= today);
    if (!err.outdated && texts.some((ed) => (ed === current.edition ? this._hasFile(this._textFile(nreg, ed)) : !fresh && ed > current.edition))) return null;
    const exact = inCard.includes(current.edition);
    for (const edition of texts.filter((ed) => ed < current.edition)) {
      const mine = inCard.includes(edition);
      const file = this._textFile(nreg, edition);
      const old = this._textAge(file, edition, () => card);
      // Текст редакції, яка так і не набрала чинності (дату перенесли), лишається в кеші: беремо лише ту, що є в картці, або збережену вже чинною.
      if (old?.changed || (!mine && (exact || old))) continue;
      const text = this._readText(file);
      if (text === null) continue;
      return {
        nreg: card?.nreg ?? doc?.nreg ?? nreg,
        title: String(doc?.title ?? card?.nazva ?? rows[0]?.title ?? '').trim(),
        status: lostForce(said),
        text,
        edition,
        current,
        between: { count: new Set(inCard.filter((ed) => ed > edition && ed < current.edition)).size, exact },
        ...(old && { stale: { savedAt: old.savedAt, reason: firstSentence((err.portal ?? err).message) } }),
      };
    }
    return null;
  }

  // ---------- кінцеві точки ----------

  /**
   * Картка документа з переліком редакцій: /laws/card/{nreg}.json. mayRetry — див. _get.
   * copies (new Copies() із saved-copy.js, один на виклик інструмента) передає той, хто вміє показати позначку «збережена копія»: під час збою
   * порталу або після відмови (copyAllowed) замість помилки — картка з кешу будь-якого віку з полем savedCopy. Без copies — помилка, як завжди:
   * копія без позначки гірша за відмову. Після відмови в тому самому виклику портал більше не питаємо, навіть якщо пауза після 429 тим часом минула.
   * Портал мовчить понад SILENCE_MS — копію віддаємо, не чекаючи кінця запиту (_ask). edition(card) — редакція, текст якої потрібен разом із карткою (null —
   * досить картки): без нього копія картки людині нічого не дасть, тож тоді чекаємо, як завжди.
   */
  async getCard(nreg, { fresh = false, mayRetry, copies = null, edition = null } = {}) {
    const kept = copies?.kept(nreg);
    if (kept) return kept;
    const file = this._cachePath('cards', `${safeName(nreg)}.json`);
    if (!fresh) {
      const cached = this._readCached(file, this.cfg.cardTtlMs);
      if (cached) {
        const j = JSON.parse(cached.toString('utf8'));
        if (j && j.nreg) return j;
      }
    }
    const failed = copies?.failure(nreg); // у цьому ж виклику портал уже не відповів — ще раз не питаємо
    if (failed && (copies.refused || copies.has(nreg) || this._readCard(nreg) || (copies.listed && this._listedCard(nreg, failed)))) {
      copies.add(nreg, failed);
      return copies.keep(nreg, this._savedCard(nreg, failed, copies));
    }
    let end;
    try {
      end = await this._ask(file, (opts) => this._loadCard(nreg, file, opts), { mayRetry, saved: copies && ((err) => this._cardWhileSilent(nreg, err, copies, edition)) });
    } catch (err) {
      if (copies && copyAllowed(err)) {
        copies.add(nreg, err, { asked: true });
        return this._savedCard(nreg, err, copies);
      }
      copies?.heard(err); // 404 тощо: портал відповідає
      if (err instanceof RadaError && err.kind === 'not_found') {
        throw new RadaError('not_found', `Документ з кодом «${nreg}» не знайдено в базі. Перевірте nreg (див. інструмент search_acts).`, 404);
      }
      throw withDoc(err, nreg);
    }
    if (end.copy) {
      copies.add(nreg, end.err, { asked: true });
      return copies.keep(nreg, end.copy);
    }
    if (end.got.bad) throw new RadaError(...end.got.bad);
    copies?.answered();
    return JSON.parse(end.got.json); // кожному, хто чекав на цей запит, — свій об'єкт
  }

  /** Картка з порталу — одразу в кеш: { json } або { bad } — портал відповів, але не карткою (вид і текст помилки). opts — див. _get. */
  async _loadCard(nreg, file, opts) {
    const res = await this._get(`/laws/card/${encodeNregPath(nreg)}.json`, opts);
    let card;
    try {
      card = JSON.parse(stripBom(res.body.toString('utf8')));
    } catch {
      this._notePortal('card', 'відповідь у неочікуваному форматі', 'format');
      return { bad: ['parse', `Портал повернув картку «${nreg}» у неочікуваному форматі.`] };
    }
    if (!card || typeof card !== 'object' || !card.nreg) return { bad: ['not_found', `Документ з кодом «${nreg}» не знайдено в базі.`] };
    this._notePortal('card', '');
    const json = JSON.stringify(card);
    this._writeCached(file, json);
    return { json };
  }

  /**
   * Картка, яку getCard віддасть без запиту до порталу: свіжа з кешу, а якщо в цьому ж виклику (copies) портал уже не відповів — і збережена
   * копія. savedCopy тут позначає лише, що це копія: з переліком і стрічкою її звіряє getCard. Інакше прострочена картка — null.
   */
  peekCard(nreg, copies = null) {
    const kept = copies?.kept(nreg);
    if (kept) return kept;
    const cached = this._readCached(this._cachePath('cards', `${safeName(nreg)}.json`), this.cfg.cardTtlMs);
    if (!cached) {
      const failed = copies?.failure(nreg);
      const saved = failed ? this._readCard(nreg) : null;
      if (saved) return { ...saved.card, savedCopy: { savedAt: saved.savedAt, indexDate: null, feedDate: null } };
      return failed && copies.listed ? this._listedCard(nreg, failed) : null;
    }
    try {
      const j = JSON.parse(cached.toString('utf8'));
      return j && j.nreg ? j : null;
    } catch {
      return null;
    }
  }

  /**
   * Чи віддасть getText цю редакцію без запиту до порталу: текст є в кеші, і його не треба оновити або зараз однаково не можна. down — збій, після якого
   * в цьому виклику портал уже не питаємо (Copies.downTexts): оновити текст теж нема як.
   */
  hasText(nreg, edition, down = null) {
    if (!edition) return false;
    const file = this._textFile(nreg, edition);
    if (!this._hasFile(file)) return false;
    const old = this._textAge(file, edition, () => this.peekCard(nreg));
    return !old || Boolean(this._refreshHeld(file, down));
  }

  // ---------- збережений текст редакції, яка ще могла змінитися (задача 254) ----------

  _textFile(nreg, edition) {
    return this._cachePath('texts', `${safeName(nreg)}@${edition}.txt`);
  }

  /** Збережений текст або null. Порожній файл — не текст: його лишила давніша версія сервера, коли портал повернув порожню відповідь. */
  _readText(file) {
    const text = this._readCached(file, Infinity)?.toString('utf8');
    return text?.trim() ? text : null;
  }

  /** Чи є що прочитати _readText. Відкриваємо лише малі файли: збирання запасу питає про тисячі текстів поспіль, а відкрити файл на Windows — кілька мілісекунд. */
  _hasFile(file) {
    try {
      const st = fs.statSync(file);
      return st.isFile() && (st.size > TEXT_SURE || this._readText(file) !== null);
    } catch {
      return false;
    }
  }

  /**
   * Чи міг текст редакції змінитися відтоді, як його збережено: null — ні, інакше { savedAt, changed }; changed — картка показує, що змінено саме цю редакцію. Доки редакція не набрала чинності, під тією
   * самою датою може з'явитися інший текст. Дата збереження — лише із запису поруч (*.meta.json), а не з часу файлу: кеш переносять між
   * комп'ютерами. Запису немає — текст зберегла давніша версія сервера. Редакцію від дня першої версії (FIRST_VERSION_DAY) чи пізнішу вона могла
   * зберегти ще до набрання чинності, тож текст старий (savedAt: null): один запит, коли до нього звернуться, далі — із записом (рішення власника
   * 29.12.2026). Давнішу лишаємо як є.
   * card() — картка для звірки або null.
   */
  _textAge(file, edition, card) {
    const now = Date.now();
    const meta = readJson(`${file}.meta.json`);
    const at = Date.parse(meta?.savedAt);
    const savedAt = at <= now ? at : null; // NaN чи дата «з майбутнього» — як без запису
    if (savedAt !== null && todayYmd(new Date(savedAt)) >= edition) return null;
    if (savedAt === null) return edition < FIRST_VERSION_DAY ? null : { savedAt, changed: false };
    const known = card();
    const mark = known && editionMark(known, edition);
    const changed = Boolean(mark) && mark.own !== meta.own;
    const due = edition <= todayYmd(new Date(now)); // дата настала
    return changed || due || (mark && mark.before !== meta.before) || now - savedAt > FUTURE_TEXT_MS ? { savedAt, changed } : null;
  }

  /**
   * Чому свіжого тексту замість збереженого зараз не просимо: пауза після 429, ліміт, квота або нещодавня невдача — { reason, when }, де when —
   * коли сервер спробує знову; null — можна просити. refused — відмова (діє, навіть якщо пауза після 429 вже минула) чи збій у цьому самому виклику, після
   * якого портал у ньому вже не питаємо (Copies.refused, Copies.downTexts).
   * lost — свіжого тексту не буде через збій або відмову (copyAllowed), а не через ваду самої редакції.
   */
  _refreshHeld(file, refused = null) {
    const failed = [file, ''].map((k) => this._refreshFailed.get(k)).find((f) => f && Math.abs(Date.now() - f.at) < REFRESH_PAUSE_MS);
    const refusal = this._refusal('text') ?? refused;
    const limit = this._limitError(currentKey());
    if (!failed && !refusal && !limit) return null;
    const until = Math.max(failed ? failed.at + REFRESH_PAUSE_MS : 0, refusal?.pause?.until ?? 0);
    const when = !limit && !until && isOutage(refusal) ? null : nextText(limit ? null : until); // після збою в цьому виклику наступний спитає одразу
    return { reason: failed?.reason ?? firstSentence((refusal || limit).message), when, lost: failed ? failed.lost : true };
  }

  /** Старий текст: { stale } — показати з позначкою; картка вже показує, що редакцію змінено, — помилка: за таким текстом висновків не роблять (правило 8). */
  _stale(nreg, edition, { savedAt, changed }, { reason, when = null, stop = null, lost = false }) {
    if (!changed) return { savedAt, reason, ...(stop && { stop }) };
    throw withDoc(Object.assign(new RadaError('outdated_text', outdatedMessage(nreg, edition, { savedAt, reason, when })), { outdated: { stop, lost } }), nreg, edition);
  }

  /** Зберігає текст; для редакції від дня першої версії сервера й пізнішої — з датою й тим, що про неї каже картка. */
  _saveText(file, edition, text, card) {
    const metaFile = `${file}.meta.json`;
    if (!this._writeCached(file, text) || (edition < FIRST_VERSION_DAY && !fs.existsSync(metaFile))) return;
    this._writeCached(metaFile, JSON.stringify({ savedAt: new Date().toISOString(), ...editionMark(card, edition) }));
  }

  /**
   * Текст документа. Без edition — поточна редакція (дата береться з картки),
   * з edition — конкретна редакція. Чинні й минулі редакції незмінні, тому кешуються назавжди; решта — див. _textAge. mayRetry — див. _get;
   * copies — див. getCard: картка зі збереженої копії, тож і текст — лише з кешу; немає його — помилка, без запиту тексту.
   * stale у відповіді — текст старий, а свіжого не отримано: { savedAt, reason, stop }; показати це людині мусить той, хто викликає
   * (takeText). Картка показує, що саме цю редакцію змінено, — помилка (_stale), а не текст. stop — помилка, після якої перевірка в цьому виклику більше нічого в порталу не просить (stopsPortal).
   */
  async getText(nreg, edition = null, { mayRetry, copies = null } = {}) {
    let card;
    const inCopy = (c) => (edition && c.eds?.length && !c.eds.some((e) => String(e.datred) === edition) ? '' : edition || String(c.poddat || ''));
    try {
      card = await this.getCard(nreg, { mayRetry, copies, edition: inCopy });
    } catch (err) {
      if (err instanceof RadaError && err.conflict) {
        if (edition) err.doc.asked = edition; // акт і новіша редакція в поясненні вже є; посилання — на ту, яку просили
        throw err;
      }
      throw withDoc(err, nreg, edition, edition ? { editionUnknown: true } : {}); // картки немає, але редакцію, про яку питали, у поясненні назвемо
    }
    const ed = edition || (card.poddat ? String(card.poddat) : null);
    let listed = !edition || edition === String(card.poddat); // поточну редакцію називає сама картка (poddat)
    if (edition && Array.isArray(card.eds) && card.eds.length) {
      listed = card.eds.some((e) => String(e.datred) === edition);
      if (!listed) {
        // У копії цієї редакції немає, але з'явитися вона могла й після того, як копію збережено.
        if (card.savedCopy) throw this._outageError(copies.failure(nreg), nreg, edition, { editionUnknown: true });
        const list = card.eds.map((e) => String(e.datred)).slice(-15).join(', ');
        throw new RadaError('not_found', `У картці «${nreg}» немає редакції ${edition}. Відомі редакції (останні): ${list}.`, 404);
      }
    }
    const file = ed ? this._textFile(nreg, ed) : null;
    const cached = file && this._readText(file);
    if (cached) {
      const saved = { text: cached, edition: ed, card, fromCache: true };
      const old = this._textAge(file, ed, () => (card.savedCopy?.listed ? null : card)); // у записі переліку історії редакції немає
      if (!old) return saved;
      const held = card.savedCopy ? { reason: downReason(card.savedCopy), lost: true } : this._refreshHeld(file, copies?.refused ?? copies?.downTexts);
      if (held) return { ...saved, stale: this._stale(nreg, ed, old, held) };
      // Картка вже показує, що редакцію змінено, — старого тексту показати не можна, тож чекаємо на свіжий, скільки треба.
      const end = await this._ask(`refresh:${file}`, (opts) => this._refreshText(file, nreg, ed, card, listed, opts), { mayRetry: () => false, saved: () => !old.changed });
      const { text, reason, stop, lost, error } = end.got ?? { reason: SLOW, lost: true, error: end.err };
      copies?.heard(error);
      if (text !== undefined) return { text, edition: ed, card, fromCache: false };
      return { ...saved, stale: this._stale(nreg, ed, old, { reason, stop, lost, when: this._refreshHeld(file)?.when }) };
    }
    // Редакції не просили — у поясненні посилання на поточну сторінку: дата з копії могла застаріти.
    if (card.savedCopy) throw this._outageError(copies.failure(nreg), nreg, edition, { noCopy: 'text' });
    const stopped = copies?.refused ?? copies?.slow;
    if (stopped) throw this._outageError(stopped, nreg, ed, { noCopy: 'text' }); // у цьому виклику портал уже відмовив чи промовчав
    const load = async (pathname) => (await this._ask(pathname, async (opts) => ({ text: await this._loadText(pathname, opts) }), { mayRetry })).got.text;
    // Текст завжди запитуємо за датою редакції, щоб дата в відповіді точно відповідала тексту.
    let usedEd = ed;
    let text;
    try {
      if (!ed) throw new RadaError('not_found', 'no edition');
      text = await load(`/laws/show/${encodeNregPath(nreg)}/ed${ed}.txt`);
    } catch (err) {
      if (ed) copies?.heard(err); // без дати редакції запиту ще не було
      if (!(err instanceof RadaError && err.kind === 'not_found') || edition) throw this._textError(err, nreg, ed, listed);
      // Резерв: поточний текст без дати — тоді беремо свіжу картку, щоб правильно підписати редакцію (копія тут не годиться: без copies).
      card = await this.getCard(nreg, { fresh: true, mayRetry });
      usedEd = card.poddat ? String(card.poddat) : null;
      try {
        text = await load(`/laws/show/${encodeNregPath(nreg)}.txt`);
      } catch (e) {
        copies?.heard(e);
        throw this._textError(e, nreg, usedEd, listed);
      }
    }
    copies?.heard();
    if (usedEd) this._saveText(this._textFile(nreg, usedEd), usedEd, text, card);
    return { text, edition: usedEd, card, fromCache: false };
  }

  /** Свіжий текст замість збереженого: { text } або { reason, stop, lost, error }. Рівно один запит, без повтору (opts.mayRetry): показати однаково є що. */
  async _refreshText(file, nreg, ed, card, listed, opts) {
    try {
      const text = await this._loadText(`/laws/show/${encodeNregPath(nreg)}/ed${ed}.txt`, opts);
      this._saveText(file, ed, text, card);
      return { text };
    } catch (err) {
      if (!(err instanceof RadaError) || err.kind === 'unasked') throw err;
      const e = this._textError(err, nreg, ed, listed);
      const reason = firstSentence(e.reason ?? e.message);
      if (!currentPreload() && ['not_found', 'parse'].includes(e.kind)) this._refreshFailed.set(file, { at: Date.now(), reason, lost: false }); // вада цієї редакції, а не порталу
      return { reason, stop: stopsPortal(e) ? e : null, lost: copyAllowed(e), error: e };
    }
  }

  /** Текст із порталу; сторінка сайту, порожня відповідь чи перенаправлення на чужу адресу замість тексту — помилка: такого не зберігаємо й не показуємо. */
  async _loadText(pathname, opts) {
    const res = await this._get(pathname, opts);
    const ct = String(res.headers['content-type'] || '');
    let text = stripBom(res.body.toString('utf8'));
    if (/windows-1251|cp1251/i.test(ct)) text = decodeCp1251(res.body);
    const empty = !text.trim(); // до перевірки на сторінку: чужа адреса часто теж приходить сторінкою
    if (empty || res.status !== 200) {
      const moved = res.status >= 300 && res.status < 400;
      this._notePortal('text', `${empty ? 'порожня відповідь' : moved ? 'чужа адреса' : `HTTP ${res.status}`} замість тексту`, 'format');
      const message = empty ? 'Портал повернув порожню відповідь замість тексту документа.' : `Портал не віддав тексту документа (${moved ? 'перенаправив на іншу адресу' : `HTTP ${res.status}`}).`;
      throw Object.assign(new RadaError('parse', message), { noText: true });
    }
    if (/<html[\s>]/i.test(text.slice(0, 500))) {
      this._notePortal('text', 'сторінка сайту замість тексту', 'format');
      throw new RadaError('parse', 'Портал повернув HTML-сторінку замість тексту документа.');
    }
    this._notePortal('text', '');
    this._refreshFailed.delete('');
    return text;
  }

  /** Помилка порталу на текст редакції: 404 на редакцію з картки — теж відмова (textError); збій — збереженого тексту немає (його вже шукали). */
  _textError(err, nreg, edition, listed) {
    const e = textError(err, nreg, edition, listed);
    if (e?.doc?.editionListed) this._notePortal('text', 'HTTP 404');
    if (isOutage(e)) Object.assign(e, { noCopy: 'text', reason: e.message, message: `${e.message} ${NO_COPY.text}` });
    // Портал відмовив: пів години свіжих текстів замість збережених не просимо. Ліміт, квота й чинна пауза минають самі — їх видно й без запису.
    // Відмова збиранню запасу людей не стосується: їхній запит — окремий.
    if (e instanceof RadaError && !e.held && !currentPreload() && !['not_found', 'parse', 'daily_limit', 'key_quota'].includes(e.kind)) {
      this._refreshFailed.set('', { at: Date.now(), reason: firstSentence(e.reason ?? e.message), lost: copyAllowed(e) });
    }
    return e;
  }

  /** Стрічка оновлених документів: /laws/main/r.tsv */
  async getUpdates() {
    const r = await this._getConditional('/laws/main/r.tsv', this._cachePath('updates.tsv'), this.cfg.updatesTtlMs);
    return this._parseUpdates(r.body, r.contentType);
  }

  _parseUpdates(body, contentType) {
    // Кодування — за Content-Type (для копії з кешу — збереженим); евристика лише як запасна.
    const text = decodeText(body, contentType);
    // Колонки: num, card (опис: видавник; вид від дата), nazva, status, publics, link, size, file.
    // Код документа (nreg) беремо з посилання: у колонці card — опис, а не код.
    const rows = [];
    for (const line of stripBom(text).split(/\r?\n/).slice(1)) {
      const f = line.split('\t').map((x) => x.trim());
      if (f.length < 6) continue;
      const linkIdx = f.findIndex((x) => /^(https?:\/\/|\/(go|laws)\/)/i.test(x));
      const link = linkIdx >= 0 ? f[linkIdx] : '';
      let nreg = link ? nregFromLink(link) : null;
      if (!nreg && /^[^\s;]+$/.test(f[1])) nreg = f[1];
      if (!nreg) continue;
      const ed = (link.match(/\/ed(\d{8})/) || [])[1] || null;
      rows.push({ nreg, card: f[1], title: f[2], status: f[3], publication: f[4], link, edition: ed });
    }
    return rows;
  }

  /**
   * Довідник (typ, organs, pubs, stan) як Map id → назва. Кеш 30 днів, далі — умовний запит. onDisk — лише те, що вже є на сервері, хоч би й давнє,
   * без запиту: портал у цьому виклику вже відмовив чи промовчав (Copies.refused, Copies.slow).
   */
  async getDict(name, { onDisk = false } = {}) {
    if (this._memo.has(`dict:${name}`)) return this._memo.get(`dict:${name}`);
    const { body: buf, old } = await this._dictFile(name, onDisk);
    if (!buf) throw new RadaError('http', `Довідника ${name} на сервері немає.`);
    const map = new Map();
    for (const line of decodeCp1251(buf).split(/\r?\n/)) {
      const i = line.indexOf('\t');
      if (i < 1) continue;
      const id = Number(line.slice(0, i).trim());
      const label = line.slice(i + 1).trim();
      if (Number.isFinite(id) && label) map.set(id, label);
    }
    if (!old) this._memo.set(`dict:${name}`, map); // давній — лише для цієї відповіді
    return map;
  }

  /** Файл довідника: { body, old } — old: давній, бо портал не питали (onDisk) або він мовчить понад SILENCE_MS; свіжий тоді візьме наступний виклик. */
  async _dictFile(name, onDisk = false) {
    const file = this._cachePath('dicts', `${name}.txt`);
    const saved = () => this._readCached(file, Infinity);
    if (onDisk) return { body: saved(), old: true };
    const { got, copy } = await this._ask(file, (opts) => this._getConditional(`/ogd/zak/laws/data/csv/${name}.txt`, file, this.cfg.dictTtlMs, opts), { saved });
    return got ? { body: got.body, old: false } : { body: copy, old: true };
  }

  /**
   * Довідники видів, видавників і видань (pubs — коди видань у полі publics картки).
   * Якщо видів і видавників немає — null; без довідника видань картка покаже коди. onDisk — див. getDict.
   */
  async getDicts(opts) {
    let types;
    let organs;
    try {
      types = await this.getDict('typ', opts);
      organs = await this.getDict('organs', opts);
    } catch (err) {
      this.log(`dicts unavailable: ${err.message}`);
      return null;
    }
    let pubs = null;
    try {
      pubs = await this.getDict('pubs', opts);
    } catch (err) {
      this.log(`pubs dict unavailable: ${err.message}`);
    }
    return { types, organs, pubs };
  }

  /**
   * Повний перелік карток (doc.txt, ~52 МБ) — для локального пошуку за назвою.
   * Викликається, коли локальна копія застаріла: умовний запит, на 304 — наявна копія.
   * Повертає { body, notModified }.
   */
  async downloadDump(targetFile) {
    const r = await this._getConditional('/ogd/zak/laws/data/csv/doc.txt', targetFile, 0);
    return { body: r.body, notModified: r.notModified };
  }

  /**
   * Зв'язки між документами (links.csv, ~25 МБ, оновлюється щодня) — для get_act_links.
   * Умовний запит, на 304 — наявна копія. Повертає { body, notModified }.
   */
  async downloadLinks(targetFile) {
    const r = await this._getConditional('/ogd/zak/laws/data/csv/links.csv', targetFile, 0);
    return { body: r.body, notModified: r.notModified };
  }

  /** Довідник видів відношень vidnosh: Map код → { direct, reverse } (три колонки, тому не getDict). Кеш 30 днів. */
  async getVidnosh() {
    if (this._memo.has('vidnosh')) return this._memo.get('vidnosh');
    const { body, old } = await this._dictFile('vidnosh');
    const map = parseVidnosh(decodeCp1251(body));
    if (!old) this._memo.set('vidnosh', map);
    return map;
  }

  /** Офіційний пошук за назвою: /laws/find/a?text=… (перенаправлення = однозначний збіг). */
  async findByName(text) {
    const res = await this._get(`/laws/find/a?text=${encodeURIComponent(text)}`, { followRedirects: false });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      const loc = decodeURIComponent(String(res.headers.location));
      const m = loc.match(/\/laws\/(?:main|show)\/([^?#]+)/);
      if (m) return { nreg: m[1].replace(/\/ed\d{8}$/, '').replace(/\/$/, ''), candidates: [] };
    }
    const html = res.body.toString('utf8');
    const candidates = [];
    const seen = new Set();
    const re = /href="[^"]*\/laws\/(?:show|main)\/([^"?#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) && candidates.length < 20) {
      let nreg;
      try {
        nreg = decodeURIComponent(m[1]).replace(/\/ed\d{8}$/, '').replace(/\/$/, '');
      } catch {
        continue;
      }
      const title = m[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
      if (!title || seen.has(nreg) || /^(laws|main|card)$/.test(nreg)) continue;
      seen.add(nreg);
      candidates.push({ nreg, title });
    }
    return { nreg: null, candidates };
  }
}

/** Картка для проби: Конституція — є завжди й невелика (її ж бере --check). */
const PROBE_NREG = '254к/96-вр';
const PROBE_EVERY_MS = 3_600_000;

/**
 * Проба порталу (RADA_PORTAL_PROBE): раз на годину одна картка — повз кеш, бо свіжа картка сховала б збій, і без повтору. Іде спільною
 * чергою, з тією самою паузою й добовим лімітом. Якщо за останню годину портал уже питали про картку чи текст, проби немає: результат того
 * запиту вже записано (onPortal). Запити переліків і стрічки не рахуються: 24.12.2026 вони працювали, коли карток портал не віддавав.
 */
export class PortalProbe {
  constructor(client) {
    this.client = client;
    this._triedAt = 0;
    this._busy = false;
  }

  /** Викликається щохвилини. true — пробу зроблено (зокрема коли її зупинив власний ліміт чи пауза: тоді стан порталу невідомий). */
  async tick() {
    const now = Date.now();
    // Час останнього запиту — з portal-state.json: перезапуск сервера зайвої проби не додає. Час «з майбутнього» (переведений годинник) — не зважаємо.
    const seen = Object.values(this.client.portalState()).flatMap((s) => [s.okAt, s.errorAt]);
    const last = Math.max(this._triedAt, ...seen.filter((t) => t <= now));
    if (this._busy || now - last < PROBE_EVERY_MS) return false;
    this._busy = true;
    this._triedAt = now;
    try {
      await runInBackground(() => this.client.getCard(PROBE_NREG, { fresh: true, mayRetry: () => false }));
    } catch (err) {
      this.client.log(`portal probe: ${err.message}`);
    } finally {
      this._busy = false;
    }
    return true;
  }
}
