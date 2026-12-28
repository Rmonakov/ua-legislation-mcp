import fs from 'node:fs';
import path from 'node:path';
import { runInBackground } from './request-context.js';

// Зв'язки між документами — з офіційного набору links.csv порталу відкритих даних і довідника видів відношень vidnosh.
// Формат (docs/DEVELOPMENT.md, розділ 3.10): CSV `from,to,typ,vid`; from і to — внутрішні номери документів (dokid,
// як перша колонка doc.txt); typ — `p` (рядок читається «from <пряма назва> to») або `z` («from <зворотна назва> to»);
// vid — код із vidnosh (TSV `код⇥пряма назва⇥зворотна назва`, Windows-1251).

/** Довідник vidnosh: Map код → { direct, reverse }. */
export function parseVidnosh(text) {
  const map = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const f = line.split('\t');
    if (f.length < 3) continue;
    const code = Number(f[0].trim());
    const direct = f[1].replace(/\s+/g, ' ').trim();
    const reverse = f[2].replace(/\s+/g, ' ').trim();
    if (Number.isInteger(code) && direct && reverse) map.set(code, { direct, reverse });
  }
  return map;
}

const TYP_P = 0;
const TYP_Z = 1;
const TYP_OTHER = 2;

/**
 * Розбирає links.csv (Buffer або рядок) у компактну таблицю з покажчиками за from і за to.
 * На ~1,4 млн рядків — кілька типізованих масивів (~20 МБ), без об'єкта на рядок.
 */
export function parseLinks(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'latin1');
  // Оцінка кількості рядків — за кількістю переводів рядка.
  let lines = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 10) lines++;
  const cap = lines + 1;
  const from = new Int32Array(cap);
  const to = new Int32Array(cap);
  const typ = new Uint8Array(cap);
  const vid = new Uint8Array(cap);
  let n = 0;
  let skipped = 0;
  let pos = 0;
  // Перший рядок — заголовок from,to,typ,vid.
  if (buf.length && !(buf[0] >= 48 && buf[0] <= 57)) {
    while (pos < buf.length && buf[pos] !== 10) pos++;
    pos++;
  }
  while (pos < buf.length) {
    let end = pos;
    while (end < buf.length && buf[end] !== 10) end++;
    let stop = end;
    if (stop > pos && buf[stop - 1] === 13) stop--;
    if (stop > pos) {
      const f = buf.toString('latin1', pos, stop).split(',');
      const a = Number(f[0]);
      const b = Number(f[1]);
      const t = (f[2] || '').trim();
      const v = Number(f[3]);
      if (f.length === 4 && Number.isInteger(a) && a > 0 && Number.isInteger(b) && b > 0 && Number.isInteger(v) && v >= 0 && v < 256) {
        from[n] = a;
        to[n] = b;
        typ[n] = t === 'p' ? TYP_P : t === 'z' ? TYP_Z : TYP_OTHER;
        vid[n] = v;
        n++;
      } else skipped++;
    }
    pos = end + 1;
  }
  const byFrom = sortedIndex(from, n);
  const byTo = sortedIndex(to, n);
  return { count: n, skipped, from, to, typ, vid, byFrom, byTo };
}

function sortedIndex(keys, n) {
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  idx.sort((x, y) => keys[x] - keys[y] || x - y);
  return idx;
}

function rowsWith(keys, idx, id) {
  let lo = 0;
  let hi = idx.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[idx[mid]] < id) lo = mid + 1;
    else hi = mid;
  }
  const out = [];
  for (let k = lo; k < idx.length && keys[idx[k]] === id; k++) out.push(idx[k]);
  return out;
}

/**
 * Зв'язки документа з його погляду: [{ other, vid, dir }], dir — 'direct' (документ — «від кого», пряма назва виду)
 * або 'reverse' (документ — «до кого», зворотна назва). Той самий зв'язок, записаний двічі (рядок p і дзеркальний z),
 * повертається один раз. Рядки з невідомим typ не вгадуємо — лише рахуємо (unknown).
 */
export function relationsOf(table, dokid) {
  const id = Number(dokid);
  const seen = new Set();
  const out = [];
  let unknown = 0;
  const add = (other, vid, dir) => {
    const key = `${dir}:${vid}:${other}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ other, vid, dir });
  };
  for (const i of rowsWith(table.from, table.byFrom, id)) {
    if (table.typ[i] === TYP_OTHER) unknown++;
    else add(table.to[i], table.vid[i], table.typ[i] === TYP_P ? 'direct' : 'reverse');
  }
  for (const i of rowsWith(table.to, table.byTo, id)) {
    if (table.typ[i] === TYP_OTHER) unknown++;
    else add(table.from[i], table.vid[i], table.typ[i] === TYP_P ? 'reverse' : 'direct');
  }
  return { relations: out, unknown };
}

/**
 * Зручні фільтри для інструмента: чим змінювався акт, що він змінює, що прийнято на його виконання тощо.
 * Коди — з довідника vidnosh (перевірено 08.12.2026).
 */
export const RELATION_FILTERS = {
  amended_by: { vids: [1], dir: 'reverse', label: 'чим змінювався' },
  amends: { vids: [1], dir: 'direct', label: 'що змінює' },
  implementing: { vids: [2], dir: 'direct', label: 'що прийнято на виконання' },
  implements: { vids: [2], dir: 'reverse', label: 'на виконання чого прийнятий' },
  repealed_by: { vids: [4, 22, 29, 25, 14, 21, 19], dir: 'reverse', label: 'чим скасовано, визнано нечинним, неконституційним (повністю чи частково), недійсним або припинено дію' },
  repeals: { vids: [4, 22, 29, 25, 14, 21, 19], dir: 'direct', label: 'що скасовує, визнає нечинним, неконституційним, недійсним або чию дію припиняє' },
  referenced_by: { vids: [0, 6], dir: 'reverse', label: 'які документи на нього посилаються' },
  references: { vids: [0, 6], dir: 'direct', label: 'на які документи посилається' },
};
export const RELATION_NAMES = ['all', ...Object.keys(RELATION_FILTERS)];

// Порядок груп у відповіді: спершу зміни й виконання, далі чинність, посилання — в кінці (їх буває тисячі).
const VID_ORDER = [1, 2, 3, 4, 22, 29, 25, 7, 8, 30, 10, 12, 17, 18, 23, 24, 26, 14, 21, 20, 27, 19, 15, 28, 13, 16, 5, 9, 11, 6, 0];
const vidRank = (v) => {
  const i = VID_ORDER.indexOf(v);
  return i < 0 ? VID_ORDER.length + v : i;
};

/** Групи зв'язків { vid, dir, label, items } у порядку для людини; label — назва виду з vidnosh. */
export function groupRelations(relations, vidnosh, relation = 'all') {
  const f = relation === 'all' ? null : RELATION_FILTERS[relation];
  const groups = new Map();
  for (const r of relations) {
    if (f && (r.dir !== f.dir || !f.vids.includes(r.vid))) continue;
    const key = `${r.vid}:${r.dir}`;
    if (!groups.has(key)) {
      const names = vidnosh?.get(r.vid);
      const label = names ? (r.dir === 'direct' ? names.direct : names.reverse) : `вид відношення ${r.vid} (${r.dir === 'direct' ? 'прямий' : 'зворотний'})`;
      groups.set(key, { vid: r.vid, dir: r.dir, label, items: [] });
    }
    groups.get(key).items.push(r.other);
  }
  return [...groups.values()].sort((a, b) => vidRank(a.vid) - vidRank(b.vid) || (a.dir === b.dir ? 0 : a.dir === 'reverse' ? -1 : 1));
}

/**
 * Таблиця зв'язків у пам'яті з локальною копією links.csv у теці кешу (index/links.csv).
 * Копія оновлюється умовним запитом (ETag / Last-Modified), коли старша за linksMaxAgeMs; на 304 — не перечитується.
 */
export class LinksStore {
  constructor(client, cfg, { log = () => {} } = {}) {
    this.client = client;
    this.cfg = cfg;
    this.log = log;
    this.file = path.join(cfg.cacheDir, 'index', 'links.csv');
    this.table = null;
    this._building = null;
    this._loadedAt = 0;
    this.lastError = null;
  }

  /** Чи йде зараз завантаження набору. */
  get building() {
    return !!this._building;
  }

  _maxAge() {
    return this.cfg.linksMaxAgeMs ?? 86_400_000;
  }

  _fileAge() {
    try {
      return Date.now() - fs.statSync(this.file).mtimeMs;
    } catch {
      return Infinity;
    }
  }

  /** Last-Modified набору на порталі (зі збереженої поруч *.meta.json) — для рядка «дані від …». */
  dataDate() {
    try {
      const meta = JSON.parse(fs.readFileSync(`${this.file}.meta.json`, 'utf8'));
      const d = meta.lastModified ? new Date(meta.lastModified) : null;
      return d && !Number.isNaN(d.getTime()) ? d : null;
    } catch {
      return null;
    }
  }

  _load(buffer = null) {
    const buf = buffer || fs.readFileSync(this.file);
    this.table = parseLinks(buf);
    // Вік даних: для файлу — час його запису, для щойно завантаженого — зараз.
    let at = Date.now();
    if (!buffer) {
      try {
        at = fs.statSync(this.file).mtimeMs;
      } catch {
        /* лишаємо «зараз» */
      }
    }
    this._loadedAt = at;
    this.log(`links loaded: ${this.table.count} rows${this.table.skipped ? `, skipped ${this.table.skipped}` : ''}`);
  }

  /** Коли після невдачі можна завантажувати знову; 0 — будь-коли. */
  get retryAt() {
    return this._failedAt ? this._failedAt + 30 * 60_000 : 0;
  }

  _startBuild() {
    if (this._building) return this._building;
    // Після невдачі не завантажуємо ~25 МБ знову щонайменше 30 хвилин.
    if (Date.now() < this.retryAt) return Promise.resolve();
    // Службова робота сервера: не рахується до квоти того, чий запит її запустив.
    this._building = runInBackground(async () => {
      try {
        const r = await this.client.downloadLinks(this.file);
        if (r.notModified && this.table) {
          this._loadedAt = Date.now();
          this.log('links not modified (304)');
        } else {
          this._load(r.body);
        }
        this.lastError = null;
        this._failedAt = 0;
      } catch (err) {
        this.lastError = err;
        this._failedAt = err.held ? 0 : Date.now(); // запиту не було, лише пауза після 429: мине вона — просимо
        this.log(`links download failed: ${err.message}`);
      } finally {
        this._building = null;
      }
    });
    return this._building;
  }

  /**
   * Гарантує таблицю зв'язків. Свіжа копія на диску — читається; застаріла — використовується, а оновлення йде у фоні;
   * копії немає — завантаження, чекаємо не довше waitMs. Повертає 'ready' | 'building' | 'unavailable'.
   */
  async ensure({ waitMs = 60000 } = {}) {
    const age = this._fileAge();
    if (!this.table && age !== Infinity) {
      try {
        this._load();
      } catch (err) {
        this.log(`links load failed: ${err.message}`);
      }
    }
    // Таблиця в пам'яті свіжа (навіть якщо файл не вдалося зберегти) — нічого не робимо.
    const memFresh = this.table && Date.now() - this._loadedAt < this._maxAge();
    if (age > this._maxAge() && !memFresh) {
      const p = this._startBuild();
      if (!this.table) {
        let timer;
        await Promise.race([p, new Promise((r) => (timer = setTimeout(r, waitMs)))]);
        clearTimeout(timer); // інакше таймер тримає процес до кінця очікування
      }
    }
    return this.table ? 'ready' : this._building ? 'building' : 'unavailable';
  }
}

/**
 * Лічильники поля links картки: «число#прямі#зворотні#», група — «вид:кількість» через «|» (може бути порожньою).
 * Повертає { direct: Map вид → кількість, reverse: Map } або null, якщо поле не в такому вигляді.
 * Перевірено на 1 268 картках: для змін (1), визнання нечинним (22) та більшості видів лічильники збігаються з links.csv;
 * для посилань (6) і «спричинив прийняття» (2) картка часто більша — вона рахує й документи поза відкритим набором.
 */
export function parseCardLinks(field) {
  const m = String(field ?? '').match(/^(\d+)#([^#]*)#([^#]*)#$/);
  if (!m) return null;
  const group = (g) => {
    const map = new Map();
    for (const part of g ? g.split('|') : []) {
      const [v, n] = part.split(':').map(Number);
      if (Number.isInteger(v) && Number.isInteger(n) && n > 0) map.set(v, n);
    }
    return map;
  };
  return { direct: group(m[2]), reverse: group(m[3]) };
}

/**
 * Додає до груп лічильник картки (card) і групи, які є лише в картці (items порожні): так видно, де перелік
 * links.csv неповний. counts — результат parseCardLinks або null (тоді групи без змін).
 */
export function withCardCounts(groups, counts, vidnosh, relation = 'all') {
  if (!counts) return groups;
  const f = relation === 'all' ? null : RELATION_FILTERS[relation];
  const out = groups.map((g) => ({ ...g, card: counts[g.dir].get(g.vid) ?? 0 }));
  for (const dir of ['direct', 'reverse']) {
    for (const [vid, n] of counts[dir]) {
      if (f && (f.dir !== dir || !f.vids.includes(vid))) continue;
      if (out.some((g) => g.vid === vid && g.dir === dir)) continue;
      const names = vidnosh?.get(vid);
      const label = names ? (dir === 'direct' ? names.direct : names.reverse) : `вид відношення ${vid} (${dir === 'direct' ? 'прямий' : 'зворотний'})`;
      out.push({ vid, dir, label, items: [], card: n });
    }
  }
  return out.sort((a, b) => vidRank(a.vid) - vidRank(b.vid) || (a.dir === b.dir ? 0 : a.dir === 'reverse' ? -1 : 1));
}
