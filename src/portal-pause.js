// Відмова порталу Ради «429» (задача 248): скільки чекати, спільна пауза, журнал запитів — і ВСІ тексти про таку відмову.
// Повторів після 429 немає: сервер лише не просить нового, доки не мине пауза; збережене віддає, як завжди.

import fs from 'node:fs';
import { fmtDate, todayYmd } from './format.js';
import { SharedFile } from './shared-file.js';

const MIN_PAUSE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Файли поруч із кешем: чинна пауза і журнал запитів до порталу. */
export const PORTAL_PAUSE_FILE = 'portal-pause.json';
export const PORTAL_LOG_FILE = 'portal-log.jsonl';

// ─── Заголовки порталу ─────────────────────────────────────────────────────

const HTTP_DATE = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,? .*\d{2}:\d{2}:\d{2}/i;

/**
 * Retry-After: скільки мілісекунд чекати від now, не довше за добу; null — заголовка немає чи його не прочитати. Лише секунди або дата HTTP:
 * Date.parse сам по собі приймає й «foo 5».
 */
export function parseRetryAfter(value, now = Date.now()) {
  const s = typeof value === 'string' ? value.trim() : '';
  const ms = /^\d+$/.test(s) ? Number(s) * 1000 : HTTP_DATE.test(s) ? Date.parse(/(?:GMT|UTC)$/i.test(s) ? s : `${s} GMT`) - now : NaN;
  return Number.isNaN(ms) ? null : Math.min(Math.max(ms, 0), DAY_MS);
}

const HEADER_MAX = 100;
const LIMIT_HEADER = /^(?:x-)?rate-?limit/;
const LIMIT_HEADERS_MAX = 8;
// Розділ клієнтів у RateLimit (pk=:…:) і адреси IPv4 та IPv6: у журналі їх бути не може. Час «10:30:00» — лише дві двокрапки, тож лишається.
const PERSONAL = /\bpk=:[^:]*:|\b\d{1,3}(?:\.\d{1,3}){3}\b|(?:[0-9a-f]{0,4}:){3,}[0-9a-f]{0,4}|[0-9a-f]{0,4}::[0-9a-f:]*/gi;

/** Чужий рядок для журналу: без керівних символів і адрес, до 100 знаків. */
export const cleanHeader = (value) =>
  String(Array.isArray(value) ? value.join(', ') : value)
    .slice(0, 1000)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(PERSONAL, '…')
    .slice(0, HEADER_MAX);

// ─── Пауза ─────────────────────────────────────────────────────────────────

const SCOPES = ['all', 'text'];
/** Файл паузи зайнятий: скільки спроб і через скільки. Коротко, бо на це чекає відповідь людині. */
const TRIES = 3;
const busyWait = () => new Promise((r) => setTimeout(r, 10));

/** Запис паузи з файлу або null. Файл міг зіпсуватися чи бути чужим: довше за добу пауза не триває. */
function pauseOf(x) {
  if (!x || !Number.isFinite(x.at) || !Number.isFinite(x.until) || x.until <= x.at) return null;
  return { at: x.at, until: Math.min(x.until, x.at + DAY_MS), named: x.named === true, short: x.short === true, texts: x.texts === true };
}

function parseJson(raw) {
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

/**
 * Пауза після 429 — спільна для процесів з однією текою кешу й переживає перезапуск. Файл окремий: pace.json кожен запит перезаписує цілком,
 * зокрема й попередня версія програми поруч. Дві паузи: text — лише на тексти актів, all — на всі запити. Відмова на текст зупиняє
 * тексти на стільки, скільки назвав портал, а решту — на хвилину: картки портал при цьому віддає. Відмова на інше зупиняє все.
 * locked(fn) — виконати fn під замком, спільним для процесів (fn(false) — замка немає: тека недоступна); warn — рядок у журнал сервера.
 */
export class PortalPause {
  constructor(file, { locked, warn }) {
    this._file = new SharedFile(file, { tries: TRIES, warn });
    this._locked = locked;
    this._mem = {}; // паузи, які записував цей процес: діють і тоді, коли файл не записався чи не читається
    this._seen = []; // вміст файлів, уже врахований у _mem: удруге не рахуємо, хоч би записати поверх нього й не вдалося
  }

  /**
   * Чинні паузи: { all, text } — запис { at, until, named, short, texts } або null; moved — годинник перевели назад: пауза почалася «в майбутньому»,
   * тож рахуємо її від «зараз» (settle запише це), інакше вона тривала б до тієї дати.
   */
  read(now = Date.now(), raws = this._file.read().raws) {
    const known = [...raws.map((raw, i) => (raw === null || raw === this._seen[i] ? {} : parseJson(raw))), this._mem];
    const out = { moved: false };
    for (const scope of SCOPES) {
      out[scope] = null;
      for (const p of known.map((x) => pauseOf(x[scope]))) {
        if (!p) continue;
        if (p.at > now) {
          out.moved = true;
          Object.assign(p, { at: now, until: now + (p.until - p.at) });
        }
        if (p.until > now && p.until > (out[scope]?.until ?? 0)) out[scope] = p;
      }
    }
    return out;
  }

  /** Портал відповів 429 на запит kind ('text', 'card' чи null); retryAfter — заголовок. Діє довша з пауз: нова чи та, що вже є. */
  async refuse(kind, retryAfter) {
    const now = Date.now();
    const asked = parseRetryAfter(retryAfter, now);
    const texts = kind === 'text';
    const named = { at: now, until: now + Math.max(asked ?? 0, MIN_PAUSE_MS), named: asked !== null, short: asked !== null && asked < MIN_PAUSE_MS, texts };
    const add = texts ? { text: named, all: { at: now, until: now + MIN_PAUSE_MS, named: false, texts } } : { all: named };
    await this._save(add);
  }

  /** Перед перевіркою паузи: чекає, доки файл прочитається, і записує паузу, перераховану після переведення годинника; звичайно нічого не робить. */
  async settle() {
    for (let i = 1; i < TRIES && this._file.read().busy; i++) await busyWait();
    if (this.read().moved) await this._save({});
  }

  async _save(add) {
    const attempt = (n) => {
      const { raws } = this._file.read();
      const now = this.read(Date.now(), raws);
      this._mem = Object.fromEntries(SCOPES.map((k) => [k, add[k] && add[k].until >= (now[k]?.until ?? 0) ? add[k] : now[k]]));
      this._seen = raws;
      return this._file.save(JSON.stringify(this._mem), n);
    };
    // Windows відмовляє в заміні файла, поки його читає інший процес, — за мить вийде. Не вийшло — у запасний файл: відповідь людині не чекає.
    for (let i = 1; !(await this._locked((locked) => attempt(locked ? i : Infinity))); i++) await busyWait();
  }

  /**
   * Чому запиту kind зараз не надсилаємо, або null. texts — відмовлено на тексти (інакше — на будь-що); until, named — до якого часу і чи назвав
   * його портал; short — назвав менше за хвилину, тож хвилина — вже наша; others — відколи сервер знову проситиме картки й переліки; textsOnly — картки й переліки можна просити вже зараз.
   */
  refusal(kind) {
    const { all, text } = this.read();
    if (!all && !(text && kind === 'text')) return null;
    const texts = Boolean(text) && (!all || all.texts || (kind === 'text' && text.until > all.until));
    const p = texts ? text : all;
    const others = texts && all && (kind !== 'text' || p.until > all.until) ? all.until : null;
    return { texts, until: p.until, named: p.named, short: p.short, others, textsOnly: !all };
  }
}

// ─── Тексти ────────────────────────────────────────────────────────────────

/** «14:36», а для іншого дня — «02:10 29.12.2026»: за Києвом, з округленням угору до хвилини, щоб не прийти зарано. */
function clock(ms) {
  const at = new Date(Math.ceil(ms / 60_000) * 60_000);
  const time = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  const day = todayYmd(at);
  return day === todayYmd(new Date(Date.now())) ? time : `${time} ${fmtDate(day)}`;
}

const refuses = (p) => `тимчасово не віддає ${p.texts ? 'текстів актів' : 'даних'} (HTTP 429)`;
const REFUSED = /тимчасово не віддає (?:текстів актів|даних) \(HTTP 429\)/;
const UNKNOWN = 'це може тривати й понад пів години';
/** Чому решту актів у перевірці пропущено: повне пояснення стоїть біля акта, на якому портал відмовив. */
export const REFUSED_SHORT = 'портал тимчасово не віддає даних (HTTP 429)';

const howLong = (p) => {
  if (!p.named) return `Портал не сказав, скільки чекати; ${UNKNOWN}.`;
  if (p.short) return `Портал просить зачекати менше хвилини; сервер знову проситиме не раніше ${clock(p.until)} (за Києвом).`;
  return `Портал просить зачекати щонайменше до ${clock(p.until)} (за Києвом).`;
};

/** Повідомлення помилки «429»: що сталося і скільки чекати. Обіцяти, що портал тоді відповість, не можна. */
export const refusalMessage = (p) => [
  `Портал Ради ${refuses(p)}.`,
  howLong(p),
  ...(p.others ? [`Картки актів і переліки сервер знову проситиме з ${clock(p.others)} (за Києвом).`] : []),
].join(' ');

/** Коли сервер сам знову проситиме перелік, який не завантажився (doc.txt, links.csv): після невдачі — не частіше ніж раз на пів години. */
export const nextTry = (retryAt) => `Сервер знову проситиме цей перелік не раніше ${clock(retryAt)} (за Києвом).`;

/** Те саме про свіжий текст редакції — частиною речення; null — добовий ліміт чи квота: до завтра. */
export const nextText = (retryAt) => (retryAt ? `сервер знову проситиме його не раніше ${clock(retryAt)} (за Києвом)` : 'знову просити його сервер зможе завтра');

/**
 * Те саме про відмову, через яку немає переліку (doc.txt, links.csv) й досі: годин, що вже минули, не називаємо. retryAt — коли сервер сам
 * знову його проситиме (великих файлів після відмови — не частіше ніж раз на пів години); кажемо, якщо це пізніше, ніж назвав портал.
 */
export function earlierRefusal(p, retryAt = 0, now = Date.now()) {
  const past = p.until <= now;
  const text = p.named && past ? `Портал Ради ${refuses(p)}.` : refusalMessage({ ...p, others: p.others > now ? p.others : null });
  return retryAt > Math.max(now, p.until) ? `${text} ${nextTry(retryAt)}` : text;
}

/** Те саме частиною речення — для звіту check_project. */
export const refusalReason = (p) =>
  `портал Ради ${refuses(p)} і ${!p.named ? `не сказав, скільки чекати: ${UNKNOWN}` : p.short ? 'просить зачекати менше хвилини' : `просить зачекати щонайменше до ${clock(p.until)} (за Києвом)`}`;

/** Чи каже текст відповіді про відмову 429 — тоді асистентові потрібне нагадування. */
export const saysRefused = (text) => REFUSED.test(text);

const NO_LOOP = 'раз за разом і не чекайте в циклі';
/** Нагадування асистентові до відповіді, у якій через 429 чогось бракує. */
export const REFUSAL_ASSISTANT =
  `Асистентові: портал Ради тимчасово відмовляє (HTTP 429) — не повторюйте виклик ${NO_LOOP}; ще раз викликайте, лише якщо про це просить сама відповідь. Скажіть людині, чого не отримано, дайте посилання на офіційний сайт і продовжуйте з тим, що є.`;
/** Те саме до відмови на запит одного акта. */
export const REFUSAL_ASSISTANT_ACT =
  `Асистентові: не повторюйте цей запит ${NO_LOOP} — дайте людині це посилання і продовжуйте з тим, що є. Не наводьте текст акта з пам'яті чи з інших сайтів: скажіть, що офіційних даних зараз не отримано.`;

const WHAT = { text: 'тексти актів', card: 'картки', other: 'інше' };

/** Рядок service_status: відмови за сьогодні й чинна пауза; '' — ні того, ні того. */
export function refusalsLine({ total, named, by }, { all, text }) {
  const codes = (c) => {
    const list = Object.entries(c);
    return list.length === 1 ? `HTTP ${list[0][0]}` : list.map(([code, n]) => `HTTP ${code} — ${n}`).join(', ');
  };
  const what = Object.keys(WHAT).filter((k) => by[k]).map((k) => `${WHAT[k]} — ${Object.values(by[k]).reduce((a, b) => a + b, 0)} (${codes(by[k])})`);
  const times = named % 10 >= 2 && named % 10 <= 4 && !(named % 100 >= 12 && named % 100 <= 14) ? 'рази' : named % 10 === 1 && named % 100 !== 11 ? 'раз' : 'разів';
  const pause = all && text && text.until > all.until
    ? `карток і переліків сервер не проситиме до ${clock(all.until)}, текстів — до ${clock(text.until)}`
    : all
      ? `сервер нічого не проситиме в порталу до ${clock(all.until)}`
      : text && `текстів актів сервер не проситиме до ${clock(text.until)}`;
  return [
    ...(total ? [`Відмови порталу сьогодні: ${what.join(', ')}; ${named ? `час очікування портал назвав ${named} ${times}` : 'скільки чекати, портал не сказав'}`] : []),
    ...(pause ? [`Зараз пауза: ${pause} (за Києвом)`] : []),
  ].join('. ');
}

// ─── Журнал запитів ────────────────────────────────────────────────────────

const LOG_MAX_BYTES = 4 * 1024 * 1024;
const UNSAVED_MAX = 500;
const TRIM_RETRY_MS = 10 * 60_000;

/**
 * Журнал запитів до порталу поруч із кешем — щоб з'ясувати причину відмов за фактами. Рядок на запит: time, what (card, text, other), code
 * (HTTP або 'none' — немає відповіді), bytes, ms — скільки мілісекунд минуло від надсилання запиту до кінця відповіді (чи до відмови чекати; без часу
 * в черзі; у рядках до #303 цього поля немає), а якщо портал їх надіслав — retryAfter і limits (RateLimit-*). Назв і номерів актів, адрес, ключів
 * та IP тут немає. preload: true — запит збирання запасу (src/preload.js), а не людини; code 'cancelled' — сервер сам розірвав зв'язок, бо чекала
 * людина або локальний сервер закривали. Файл можуть дописувати кілька процесів. Жоден метод не кидає винятку: журнал не має ламати відповіді людині;
 * поки запис неможливий, останні рядки — у пам'яті.
 */
export class PortalLog {
  constructor(file, { log = () => {}, maxBytes = LOG_MAX_BYTES } = {}) {
    this.file = file;
    this.log = log;
    this.maxBytes = maxBytes;
    this._unsaved = [];
    this._failing = false;
    this._trimAfter = 0;
  }

  add({ kind, code = null, bytes = 0, ms = null, headers = {}, preload = false }) {
    const limits = Object.entries(headers).filter(([k]) => LIMIT_HEADER.test(k)).slice(0, LIMIT_HEADERS_MAX).map(([k, v]) => [cleanHeader(k).slice(0, 40), cleanHeader(v)]);
    const line = JSON.stringify({
      time: new Date(Date.now()).toISOString(),
      what: kind ?? 'other',
      code: code ?? 'none',
      bytes,
      ...(ms !== null && { ms }),
      ...(preload && { preload: true }),
      ...(headers['retry-after'] !== undefined && { retryAfter: cleanHeader(headers['retry-after']) }),
      ...(limits.length && { limits: Object.fromEntries(limits) }),
    });
    this._unsaved.push(line);
    try {
      fs.appendFileSync(this.file, this._unsaved.map((l) => `${l}\n`).join(''), { encoding: 'utf8', mode: 0o640 });
      this._unsaved = [];
      this._failing = false;
    } catch (err) {
      if (!this._failing) this.log(`Журнал запитів до порталу не записано: ${err.code || err.message}`);
      this._failing = true;
      if (this._unsaved.length > UNSAVED_MAX) this._unsaved.shift();
      return;
    }
    this._trim();
  }

  /** Файл завеликий — лишається новіша половина. Рядок, який інший процес допише саме цієї миті, може загубитися: для журналу це не страшно. */
  _trim() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      if (Date.now() < this._trimAfter || fs.statSync(this.file).size <= this.maxBytes) return;
      const raw = fs.readFileSync(this.file);
      const from = raw.indexOf(10, raw.length - Math.floor(this.maxBytes / 2)) + 1;
      fs.writeFileSync(tmp, raw.subarray(from), { mode: 0o640 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      this._trimAfter = Date.now() + TRIM_RETRY_MS;
      this.log(`Журнал запитів до порталу не скорочено: ${err.code || err.message}`);
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* тимчасовий файл лишиться до наступного разу */
      }
    }
  }

  /**
   * Відмови порталу за сьогодні (за Києвом): { total, named, by: { text: { 429: 2 } } }. Відмова — код від 400, крім 404: «такого документа
   * немає» — це відповідь. named — скільки разів портал назвав, скільки чекати. Відмов збиранню запасу тут немає: про них каже його власний рядок.
   */
  today() {
    const now = Date.now();
    const today = todayYmd(new Date(now));
    const out = { total: 0, named: 0, by: {} };
    let raw = '';
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch {
      /* файла ще немає або він недоступний — рахуємо те, що в пам'яті */
    }
    for (const line of [...raw.split('\n'), ...this._unsaved]) {
      if (!/"code":[45]\d\d\b/.test(line)) continue; // звичайних відповідей — тисячі, їх не розбираємо
      const x = parseJson(line);
      const t = Date.parse(x.time);
      if (x.preload || !(x.code >= 400 && x.code !== 404) || !(Math.abs(now - t) < DAY_MS * 1.1) || todayYmd(new Date(t)) !== today) continue;
      const what = Object.hasOwn(WHAT, x.what) ? x.what : 'other';
      out.total++;
      if (parseRetryAfter(x.retryAfter, t) !== null) out.named++;
      (out.by[what] ??= {})[x.code] = (out.by[what][x.code] || 0) + 1;
    }
    return out;
  }
}
