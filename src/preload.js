// Запас текстів найуживаніших чинних актів (RADA_PRELOAD, лише HTTP-режим): щовечора сервер сам потроху зберігає тексти, яких у нього ще немає, щоб під
// час збою чи відмови порталу людина мала збережене. Рішення власника 02.01.2027 (docs/decisions/2027-01-02-zapas-naiuzhyvanishykh-aktiv.md).
// Тексти йдуть тим самим шляхом, що й на запит людини (RadaClient.getText), — з тією самою паузою, добовими лімітами й кешем. Тут — лише суворіші межі:
// коли, скільки й що саме просити і коли зупинитися. Поступається людям сам RadaClient (idleForPreload, _hurryPreload).

import fs from 'node:fs';
import path from 'node:path';
import { decodeCp1251 } from './cp1251.js';
import { fmtDate, safeName, todayYmd } from './format.js';
import { parseDocLine } from './index-store.js';
import { runAsPreload } from './request-context.js';
import { dayOf, momentOf } from './saved-copy.js';
import { writeFileAtomic } from './shared-file.js';

// Числа — з рішення власника; змінює їх лише він.
const ACTS = 3000;
const FROM_HOUR = 21; // і до півночі
const FIRST_EVENINGS = 7;
const TEXTS_FIRST = 50;
const TEXTS = 200;
const GAP_MS = 45_000;
const REQUESTS = 300;
const MB = 1024 * 1024;
const BYTES = 50 * MB;

/** Текст важить до 1,6 від size картки (звірено на збережених текстах 02.01.2027); беремо із запасом. Так видно наперед, чи вміститься він у 50 МБ. */
const SIZE_MAX = 2;
/** Обсягу в картці немає — рахуємо як за найбільший із відомих текстів (понад 7 МБ). */
const SIZE_UNKNOWN = 8 * MB;
/** Портал відповів, а тексту не віддав (404, сторінка замість тексту): цей акт питаємо знову за тиждень, а після трьох таких поспіль — зупиняємося. */
const MISSED_MS = 7 * 86_400_000;
const MISSES = 3;

/** Чекаємо чогось (паузи, переліку, наступного вечора) — дивимося знову за хвилину, а не щосекунди: кожна перевірка читає файли. */
const LOOK_MS = 60_000;
/** Стільки поспіль перевіряємо збережені файли, не відпускаючи сервера до людей. */
const SLICE_MS = 20;

/** Стан збирання в теці кешу: переживає перезапуск і оновлення сервера. */
export const PRELOAD_FILE = 'preload.json';

// ─── Перелік ───────────────────────────────────────────────────────────────

/** Рядки файла по черзі: читаємо частинами, тож між ними сервер відповідає людям, а весь файл у пам'яті не лежить. */
async function eachLine(file, onLine) {
  let rest = null;
  for await (const chunk of fs.createReadStream(file)) {
    const buf = rest ? Buffer.concat([rest, chunk]) : chunk;
    let from = 0;
    for (let end; (end = buf.indexOf(10, from)) >= 0; from = end + 1) onLine(buf.subarray(from, end));
    rest = buf.subarray(from);
  }
  if (rest?.length) onLine(rest);
}

/**
 * Найуживаніші чинні акти (стан 5) — за кількістю посилань typ=p у links.csv, від найуживаніших; за рівної кількості — за номером у базі, щоб порядок не мінявся.
 * Повертає [{ id, nreg, edition, cited }].
 */
export async function topActs({ docFile, linksFile, limit = ACTS }) {
  const cited = new Map();
  await eachLine(linksFile, (line) => {
    const [, to, typ] = line.latin1Slice().split(',');
    const id = Number(to);
    if (typ === 'p' && id > 0) cited.set(id, (cited.get(id) ?? 0) + 1);
  });
  let top = [];
  const trim = () => (top = top.sort((a, b) => b.cited - a.cited || a.id - b.id).slice(0, limit));
  await eachLine(docFile, (line) => {
    const n = cited.get(Number(line.latin1Slice(0, Math.max(0, line.indexOf(9)))));
    const doc = n && parseDocLine(decodeCp1251(line));
    if (doc?.status !== 5) return;
    top.push({ id: doc.dokid, nreg: doc.nreg, edition: doc.edition, cited: n });
    if (top.length >= 2 * limit) trim();
  });
  return trim();
}

// ─── Час ───────────────────────────────────────────────────────────────────

const HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' });
/** Чи зараз вечірнє вікно: 21:00–24:00 за Києвом. Кінчається воно разом із київською добою — тією самою, за якою сервер рахує добові ліміти. */
export const inWindow = (at) => Number(HOUR.format(at)) >= FROM_HOUR;
const today = (at) => todayYmd(new Date(at));

// ─── Стан ──────────────────────────────────────────────────────────────────

/**
 * Один вечір: texts — скільки текстів просили, saved — скільки збережено, requests і bytes — усі запити збирання, last — початок останнього, misses — скільки
 * актів поспіль портал не віддав, begun — збирання почалося (ліміт сервера вже перевірено), refused — портал того вечора відмовляв, хоч би й не
 * збиранню, trouble — подробиці першої відмови, end — чому зупинилося до наступного вечора, wait — чого чекає.
 */
const newEvening = (day) => ({ day, texts: 0, saved: 0, requests: 0, bytes: 0, last: 0, misses: 0, begun: false, refused: false, trouble: null, end: null, wait: null });
const COUNTS = ['texts', 'saved', 'requests', 'bytes', 'last', 'misses'];
const isCount = (x) => Number.isFinite(x) && x >= 0;
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Стан із файлу або null: хоч щось не так — не віримо всьому й починаємо з найобережнішого темпу. clean — вечорів без відмов поспіль, до семи. */
function readState(file) {
  let s;
  try {
    s = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!isObject(s) || s.version !== 1 || !isCount(s.clean) || !isObject(s.missed)) return null;
  const ev = s.evening;
  if (ev !== null && !(isObject(ev) && /^\d{8}$/.test(ev.day) && COUNTS.every((k) => isCount(ev[k])))) return null;
  return s;
}

/** Файл і пам'ять про той самий вечір: більше з двох — останній запис міг не вдатися або його зробив інший процес. */
function merged(a, b) {
  if (!a || !b) return a ?? b;
  if (!a.evening || !b.evening || a.evening.day !== b.evening.day) return (a.evening?.day ?? '') >= (b.evening?.day ?? '') ? a : b;
  const [x, y] = [a.evening, b.evening];
  const evening = { ...y, begun: x.begun || y.begun, refused: x.refused || y.refused, trouble: y.trouble ?? x.trouble, end: y.end ?? x.end };
  for (const k of COUNTS) evening[k] = Math.max(x[k], y[k]);
  if (y.misses === 0) evening.misses = 0; // після вдалого тексту лічба починається знову
  return { ...a, missed: { ...a.missed, ...b.missed }, evening };
}

/** Новий вечір: підсумок попереднього — у clean. Вечір, коли не збережено нічого, не рахується; відмова починає лічбу знову, доки сім не набрано. */
function rolled(s, day, now) {
  const ev = s.evening;
  if (ev?.day === day) return s;
  if (ev && ev.day > day) return { ...s, evening: { ...ev, day, last: 0 } }; // годинник перевели назад: меж не обнуляємо
  const clean = !ev || s.clean >= FIRST_EVENINGS ? s.clean : ev.refused ? 0 : s.clean + (ev.saved ? 1 : 0);
  const missed = Object.fromEntries(Object.entries(s.missed).filter(([, m]) => Math.abs(now - m?.at) < MISSED_MS));
  return { ...s, clean, missed, evening: newEvening(day) };
}

const quota = (s) => (s.clean >= FIRST_EVENINGS ? TEXTS : TEXTS_FIRST);

// ─── Тексти для service_status ─────────────────────────────────────────────

const NO_LIST = {
  doc: 'переліку документів doc.txt на сервері ще немає — він завантажиться, щойно хтось шукатиме чи перевірятиме акт',
  links: "набору зв'язків links.csv на сервері ще немає — він завантажиться, щойно хтось перевірить проєкт акта чи спитає, чим акт змінювався",
  loading: 'переліки саме завантажуються',
  unreadable: 'переліку актів зараз не прочитати',
};
const WAITS = { ...NO_LIST, pause: 'портал просив зачекати (HTTP 429)', all: 'усе, що портал віддає, уже збережено', later: 'решту відкладено до наступного вечора' };

function whyStopped({ evening: ev, ...s }, now) {
  const t = ev.trouble;
  const at = t && momentOf(t.at).split(' о ')[1];
  switch (ev.end) {
    case 'trouble':
      return t.code
        ? `портал відмовив на ${t.preload ? 'запит збирання' : 'інший запит сервера'} о ${at} (HTTP ${t.code})`
        : `портал не відповів на ${t.preload ? 'запит збирання' : 'інший запит сервера'} о ${at}`;
    case 'misses':
      return 'портал тричі поспіль не віддав тексту';
    case 'texts':
      return `до ${quota(s)} за вечір`;
    case 'requests':
      return `вичерпано ${REQUESTS} запитів на добу, відведених на збирання`;
    case 'bytes':
      return `наступний текст міг не вміститися в ${BYTES / MB} МБ на добу, відведені на збирання`;
    case 'disk':
      return 'текст отримано, але записати його в теку кешу не вдалося';
    case 'server':
      return 'вичерпано добовий ліміт сервера';
    default:
      return WAITS[ev.wait] ?? (inWindow(now) && ev.day === today(now) ? null : 'настала північ');
  }
}

// ─── Збирання ──────────────────────────────────────────────────────────────

/** Дозвіл на запити одного акта: RadaClient питає may перед надсиланням, каже start, коли надсилає, і got, коли портал відповів. */
class Gate {
  constructor(preloader, act, last) {
    this.preloader = preloader;
    this.act = act;
    this.last = last; // коли збирання просило востаннє; інше у файлі стану — тим часом просила інша копія сервера
    this.heard = false; // портал відповів хоч щось, зокрема перенаправленням
    this.answered = new Set(); // на що портал уже відповів остаточно: 'card', 'text'
    this.useless = false; // решта запитів про цей акт нічого не дасть
    this.yielded = false; // запиту не було або сервер сам його обірвав: людина попереду, пауза порталу, північ (ставить здебільшого RadaClient)
    this.cancelled = false; // саме обірвав: портал відповідав довше за паузу
  }

  may(kind) {
    // Портал відповів на картку чи текст — удруге того самого не просимо, хоч би там було й 404: шлях людини має ще запасний запит без дати.
    if (this.answered.has(kind)) this.useless = true;
    return !this.useless && this.preloader.allows(this, kind);
  }

  start(kind) {
    const first = kind === 'text' && !this.askedText;
    const now = Date.now();
    if (!this.preloader.undisturbed(this.last) || !this.preloader.counted({ requests: 1, texts: first ? 1 : 0, last: now })) return false;
    this.askedText ||= first;
    this.last = now;
    return true;
  }

  /** code null — відповіді не дочекалися: сервер обірвав запит сам. */
  got(kind, code, bytes) {
    this.heard ||= Boolean(code);
    if (code && !(code >= 300 && code < 400)) this.answered.add(kind); // перенаправлення — ще не остаточна відповідь
    this.preloader.counted({ bytes });
  }
}

export class Preloader {
  /** index, links — сховища переліків: звідси лише шлях до файлів і чи вони саме завантажуються. Самих переліків збирання не завантажує. */
  constructor(client, { index, links, log = () => {} }) {
    this.client = client;
    this.index = index;
    this.links = links;
    this.log = log;
    this._file = path.join(client.dir, PRELOAD_FILE);
    this._mem = null;
    this._busy = false;
    this._nextLook = 0;
    this._top = null; // { key, acts: проміс переліку }
    this._queue = null; // { top, day, acts, later } — що лишилося зібрати; later — щось відкладено до наступного вечора
    this._unsaved = false; // стан не записується
    this._current = new Map(); // nreg → збережені редакції, серед яких поточна точно є: вдруге тих самих файлів не читаємо
    client.onTrouble = (t) => this._trouble(t);
  }

  /** Викликається щосекунди; поза вікном і між справами нічого не робить. */
  async tick() {
    const now = Date.now();
    const rest = this._nextLook - now;
    if (this._busy || (rest > 0 && rest <= LOOK_MS) || !inWindow(now) || !this.client.idleForPreload()) return;
    this._busy = true;
    try {
      this._nextLook = now + (await this._step(now));
    } catch (err) {
      this._nextLook = now + LOOK_MS;
      this.log(`preload: ${err.stack || err.message}`);
    } finally {
      this._busy = false;
    }
  }

  /** Одна справа: щонайбільше один акт. Повертає, за скільки мілісекунд дивитися знову. */
  async _step(now) {
    const ev = this._load(now).evening;
    if (ev.end) {
      if (this._unsaved) this._save(); // минулого разу файл був зайнятий
      return LOOK_MS;
    }
    if (ev.last > now) {
      ev.last = now; // годинник перевели назад
      this._save();
    }
    const { last } = ev;
    if (now - ev.last < GAP_MS) return ev.last + GAP_MS - now;
    if (this.client.pause.refusal('text')) return this._wait('pause');
    if (!ev.begun) {
      const { requests, requestLimit } = this.client.usageInfo();
      if (requests > requestLimit / 2 || this.client.usage.bytes > this.client.cfg.dailyByteLimit / 2) return this._end('half');
      ev.begun = true;
    }
    const over = this._over();
    if (over) return this._end(over);
    const act = await this._next(now);
    if (!act) return LOOK_MS;
    if (!this.undisturbed(last)) return 0; // поки складався перелік, просила інша копія сервера або портал відмовив
    if (!this._save()) return LOOK_MS; // стан не записується — запит не пішов би, а черги даремно не займаємо
    await this._take(act, last);
    return 0;
  }

  /** Наступний акт, тексту якого бракує; немає — нічого. */
  async _next(now) {
    const top = this._list();
    if (top.why) return void this._wait(top.why);
    const day = today(now);
    if (this._queue?.top !== top || this._queue.day !== day) this._queue = { top, day, acts: (await this._scan(await top.acts)).lacking };
    const { acts } = this._queue;
    const { missed } = this._mem;
    const skip = ({ nreg, edition }) => (missed[nreg]?.edition === edition && Math.abs(now - missed[nreg].at) < MISSED_MS) || this.client.hasCurrentText(nreg, edition);
    while (acts.length && skip(acts[0])) acts.shift();
    if (!acts.length) this._wait(this._queue.later ? 'later' : 'all');
    return acts[0];
  }

  async _take(act, last) {
    const gate = new Gate(this, act, last);
    let limit = false;
    let stale = false; // лишився старий текст
    let older = false; // картка в кеші старіша за перелік: про нову редакцію ще не питали
    let unwritten = false; // текст отримано, а файлу немає: бракує місця чи доступу
    try {
      const got = await runAsPreload(gate, () => this.client.getText(act.nreg, null, { mayRetry: () => false }));
      stale = Boolean(got.stale);
      older = got.edition < act.edition && !gate.answered.has('card');
      unwritten = gate.askedText && !stale && !this.client.hasText(act.nreg, got.edition);
    } catch (err) {
      limit = err.kind === 'daily_limit';
      stale = err.kind === 'outdated_text';
      gate.yielded ||= Boolean(err.held); // діє пауза: запиту не було
      this.log(`preload: ${act.nreg}: ${err.message}`);
    }
    const s = this._load();
    const ev = s.evening;
    ev.wait = null;
    const saved = this.client.hasCurrentText(act.nreg, act.edition);
    // Портал відповів, а тексту поточної редакції немає. Те, чого сервер не спитав або обірвав сам, сюди не належить: портал ні в чому не винен.
    const asked = gate.answered.has('text') || gate.useless || (!gate.yielded && !limit && (gate.askedText || (gate.heard && !stale)));
    const denied = asked && !older;
    if (saved) {
      if (gate.askedText) ev.saved++;
      ev.misses = 0;
    } else if (limit) ev.end ??= 'server';
    else if (unwritten) ev.end ??= 'disk';
    else if (denied && !ev.end) {
      s.missed[act.nreg] = { edition: act.edition, at: Date.now() };
      if (++ev.misses >= MISSES) Object.assign(ev, { end: 'misses', refused: true });
    }
    // Поступилися, не спитавши, — той самий акт наступного разу. Решту — далі; не зібрано й не відмовлено — до завтра.
    if (saved || (!ev.end && (denied || gate.cancelled || !gate.yielded))) {
      this._queue?.acts.shift();
      if (this._queue && !saved && !denied) this._queue.later = true;
    }
    this._save();
  }

  // ---------- межі ----------

  /** Яку з меж вечора вичерпано, або null. */
  _over() {
    const s = this._state();
    const ev = s.evening;
    return ev.texts >= quota(s) ? 'texts' : ev.requests >= REQUESTS ? 'requests' : ev.bytes >= BYTES ? 'bytes' : null;
  }

  /** Чи можна надіслати ще один запит про цей акт — перевіряється і в останню мить перед надсиланням. */
  allows(gate, kind) {
    const now = Date.now();
    const ev = this._state(now).evening;
    if (!inWindow(now) || ev?.day !== today(now) || ev.end || ev.requests >= REQUESTS || ev.bytes >= BYTES) return false;
    if (this.client.hasCurrentText(gate.act.nreg, gate.act.edition)) return false; // тим часом його попросила людина
    if (kind !== 'text') return true;
    const size = this.client.sizeInCard(gate.act.nreg) * SIZE_MAX || SIZE_UNKNOWN;
    if (size > BYTES) gate.useless = true;
    else if (ev.bytes + size > BYTES) this._end('bytes');
    else return true;
    return false;
  }

  /** Вечір триває, і після last збирання не просило нічого — зокрема й в інших копіях сервера, що мають ту саму теку кешу. */
  undisturbed(last) {
    const { evening: ev } = this._load();
    return ev?.last === last && !ev.end;
  }

  /** Рахує запит до того, як його надіслано, і байти — після відповіді. false — записати не вдалося: після перезапуску межі загубилися б, тож не просимо. */
  counted({ requests = 0, texts = 0, bytes = 0, last = 0 }) {
    const ev = this._load().evening;
    ev.requests += requests;
    ev.texts += texts;
    ev.bytes += bytes;
    ev.last = last || ev.last;
    return this._save();
  }

  /** Портал відмовив або не відповів — збиранню чи комусь іншому під час вечірнього вікна: до наступного вечора не питаємо нічого. */
  _trouble({ code, preload }) {
    const now = Date.now();
    if (!preload && !inWindow(now)) return;
    const ev = this._load(now).evening;
    ev.refused = true;
    ev.trouble ??= { code, preload, at: now };
    ev.end ??= 'trouble';
    this._save();
  }

  _end(why) {
    this._load().evening.end ??= why;
    this._save();
    return LOOK_MS;
  }

  _wait(why) {
    const ev = this._load().evening;
    if (ev.wait !== why || this._unsaved) {
      ev.wait = why;
      this._save();
    }
    return LOOK_MS;
  }

  // ---------- стан ----------

  /** Стан на цю мить; у вікні — вже про сьогоднішній вечір. */
  _state(now = Date.now()) {
    const s = this._mem ?? { version: 1, clean: 0, missed: {}, evening: null };
    this._mem = inWindow(now) ? rolled(s, today(now), now) : s;
    return this._mem;
  }

  /** Те саме, але спершу — з файлу: його міг дописати інший процес. */
  _load(now) {
    this._mem = merged(readState(this._file), this._mem);
    return this._state(now);
  }

  _save() {
    try {
      writeFileAtomic(this._file, JSON.stringify(this._mem));
      this._unsaved = false;
      return true;
    } catch (err) {
      this._unsaved = true;
      this.log(`preload: стан не записано: ${err.code || err.message}`);
      return false;
    }
  }

  // ---------- перелік ----------

  /** Перелік найуживаніших: { acts: проміс } або { why } — чому його немає. Складається заново, лише коли на диску змінилися doc.txt чи links.csv. */
  _list() {
    if (this.index._building || this.links.building) return this._top ?? { why: 'loading' };
    const key = [];
    for (const [why, file] of [['doc', this.index.file], ['links', this.links.file]]) {
      let st;
      try {
        st = fs.statSync(file, { throwIfNoEntry: false });
      } catch {
        return { why: 'unreadable' }; // файл саме замінюють або бракує доступу
      }
      if (!st) return { why };
      key.push(st.mtimeMs, st.size);
    }
    if (this._top?.key !== key.join()) {
      const top = { key: key.join(), asOf: key[0], acts: topActs({ docFile: this.index.file, linksFile: this.links.file }) };
      top.acts.catch(() => this._top === top && (this._top = null)); // не прочитався — спробуємо знову
      this._top = top;
    }
    return this._top;
  }

  /** Яких текстів бракує. Тисячі актів — частинами, щоб не затримувати людей. Збережене в поточній редакції такою й лишається, доки та сама редакція в переліку. */
  async _scan(acts) {
    const saved = await this.client.savedEditions();
    const lacking = [];
    let since = performance.now();
    for (const act of acts) {
      if (performance.now() - since > SLICE_MS) {
        await new Promise(setImmediate);
        since = performance.now();
      }
      const editions = saved.get(safeName(act.nreg));
      const key = `${act.edition}: ${editions}`;
      if (!editions || (this._current.get(act.nreg) !== key && !this.client.hasCurrentText(act.nreg, act.edition, editions))) lacking.push(act);
      else this._current.set(act.nreg, key);
    }
    return { lacking };
  }

  /** Рядки для service_status. Запитів до порталу не робить. */
  async status() {
    const now = Date.now();
    const top = this._list();
    const acts = top.why ? null : await top.acts.catch(() => null);
    const lines = [
      acts
        ? `Запас текстів: у поточній редакції є ${acts.length - (await this._scan(acts)).lacking.length} з ${acts.length} найуживаніших актів (за переліком документів від ${dayOf(top.asOf)})`
        : `Запас текстів: ${NO_LIST[top.why ?? 'unreadable']}`,
    ];
    if (this._unsaved) this._load(now);
    if (this._unsaved && !this._save()) return [...lines, `Запас текстів, збирання: зупинено — не вдається записати файл ${PRELOAD_FILE} у теці кешу, а без нього межі на вечір загубилися б після перезапуску`];
    const s = this._load(now);
    const ev = s.evening;
    if (!ev) return [...lines, 'Запас текстів, збирання: ще не було; щовечора з 21:00 до 24:00 за Києвом'];
    const why = ev.end === 'half' ? null : whyStopped(s, now);
    const when = ev.day === today(now) && inWindow(now) ? 'цього вечора' : `останнього вечора (${fmtDate(ev.day)})`;
    const what = ev.end === 'half' ? 'не починалося: добовий ліміт сервера було витрачено більш як наполовину' : `збережено текстів: ${ev.saved}; ${why ? `зупинилося: ${why}` : 'збирання триває'}`;
    const pace = s.clean >= FIRST_EVENINGS ? `до ${TEXTS} за вечір` : `до ${TEXTS_FIRST} за вечір, після семи вечорів без відмов поспіль — до ${TEXTS}`;
    return [...lines, `Запас текстів, збирання: ${when} ${what}. Темп: ${pace}`];
  }
}
