import fs from 'node:fs';
import path from 'node:path';
import { decodeCp1251 } from './cp1251.js';
import { runInBackground } from './request-context.js';

// Локальний індекс назв усіх документів бази — з офіційного дампу doc.txt порталу відкритих даних.
// Колонки: dokid, nreg, nazva (може містити табуляції), status, types, organs, minjust, npix, poddat.

export function normalizeForSearch(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[’ʼ`´‘]/g, "'")
    .replace(/[«»"„“”]/g, ' ')
    .replace(/[‐-―]/g, '-')
    .replace(/№/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Поле видавців: «коди:дати:номери», де кожна частина — перелік через «|».
 * Один видавець: «1:20140605:1315-VII». Спільний наказ: «130|1206:20251118:448/1522» (одна дата й один номер на всіх).
 * Договір: «2|329:20260819|20260723:6138/916|G1/1342». Номер може містити «:» — беремо все після другої двокрапки.
 * (Перевірено на справжньому doc.txt 24.11.2026: 281 284 записи з одним видавцем, 14 683 — з кількома.)
 */
export function parseOrgans(field) {
  const s = String(field ?? '').trim();
  if (!s) return [];
  const i1 = s.indexOf(':');
  const i2 = i1 < 0 ? -1 : s.indexOf(':', i1 + 1);
  const orgs = (i1 < 0 ? s : s.slice(0, i1)).split('|');
  const dates = i1 < 0 ? [''] : (i2 < 0 ? s.slice(i1 + 1) : s.slice(i1 + 1, i2)).split('|');
  const nums = i2 < 0 ? [''] : s.slice(i2 + 1).split('|');
  return orgs
    .map((o, k) => ({
      org: Number(o) || 0,
      date: (dates[k] ?? dates[0] ?? '').trim(),
      num: (nums[k] ?? nums[0] ?? '').trim(),
    }))
    .filter((o) => o.org || o.date || o.num);
}

export function parseDocLine(line) {
  const f = line.split('\t');
  if (f.length < 9) return null;
  const dokid = Number(f[0]);
  if (!Number.isFinite(dokid)) return null;
  const nreg = f[1].trim();
  if (!nreg) return null;
  const n = f.length;
  const title = f.slice(2, n - 6).join(' ').trim();
  return {
    dokid,
    nreg,
    title,
    status: Number(f[n - 6]) || 0,
    types: f[n - 5].split('|').map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0),
    organs: parseOrgans(f[n - 4]),
    // Реєстрація в Мін'юсті: «60:20251124:1736/45142» (код Мін'юсту, дата, номер).
    minjust: f[n - 3].trim(),
    edition: f[n - 1].trim(),
  };
}

/** Номер акта для порівняння: регістр, пробіли, тире, латинські й кириличні двійники (IX / ІХ, 1163-р / 1163-p). */
const LOOKALIKE = { а: 'a', в: 'b', е: 'e', і: 'i', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', х: 'x', у: 'y' };
export function foldNum(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, '')
    .replace(/[авеікмнорстху]/g, (c) => LOOKALIKE[c]);
}

/** Чи є запис архівною копією («Цивільний кодекс України (редакції до 01.01.2004)»). */
export function isArchiveTitle(title) {
  return /\(редакц[іїя][^)]*до\s/i.test(String(title ?? ''));
}

export class IndexStore {
  constructor(client, cfg, { log = () => {} } = {}) {
    this.client = client;
    this.cfg = cfg;
    this.log = log;
    this.file = path.join(cfg.cacheDir, 'index', 'doc.txt');
    this.docs = null;
    this.loadedFrom = null;
    this._building = null;
    this.lastError = null;
  }

  _fileAge() {
    try {
      return Date.now() - fs.statSync(this.file).mtimeMs;
    } catch {
      return Infinity;
    }
  }

  _load(buffer = null) {
    const buf = buffer || fs.readFileSync(this.file);
    const text = decodeCp1251(buf);
    const docs = [];
    for (const line of text.split(/\r?\n/)) {
      const d = parseDocLine(line);
      if (!d) continue;
      d.norm = normalizeForSearch(d.title);
      d.numsNorm = d.organs.map((o) => normalizeForSearch(o.num)).filter(Boolean);
      docs.push(d);
    }
    this.docs = docs;
    this._lookup = null;
    try {
      this.loadedFrom = buffer ? new Date() : fs.statSync(this.file).mtime;
    } catch {
      this.loadedFrom = new Date();
    }
    // Вік даних: для файлу — час його запису, для щойно завантаженого — зараз.
    this._loadedAt = this.loadedFrom.getTime();
    this.log(`index loaded: ${docs.length} docs`);
  }

  _startBuild() {
    if (this._building) return this._building;
    // Після невдачі не завантажуємо ~50 МБ знову щонайменше 30 хвилин.
    if (this._failedAt && Date.now() - this._failedAt < 30 * 60_000) return Promise.resolve();
    // Службова робота сервера: не рахується до квоти того, чий запит її запустив.
    this._building = runInBackground(async () => {
      try {
        const r = await this.client.downloadDump(this.file);
        const buf = Buffer.isBuffer(r) ? r : r.body;
        if (r.notModified && this.docs) {
          // Портал відповів «не змінилося» (304): індекс у пам'яті актуальний, перечитувати 50 МБ не треба.
          this.loadedFrom = new Date();
          this._loadedAt = this.loadedFrom.getTime();
          this.log('index not modified (304)');
        } else {
          this._load(buf);
        }
        this.lastError = null;
        this._failedAt = 0;
      } catch (err) {
        this.lastError = err;
        this._failedAt = Date.now();
        this.log(`index build failed: ${err.message}`);
      } finally {
        this._building = null;
      }
    });
    return this._building;
  }

  /**
   * Гарантує наявність індексу. Якщо файл свіжий — завантажує з диска.
   * Якщо застарів — використовує наявний і оновлює у фоні.
   * Якщо файлу немає — починає завантаження і чекає не довше waitMs.
   */
  async ensure({ waitMs = 45000 } = {}) {
    const age = this._fileAge();
    if (!this.docs && age !== Infinity) {
      try {
        this._load();
      } catch (err) {
        this.log(`index load failed: ${err.message}`);
      }
    }
    // Індекс уже в пам'яті й свіжий (навіть якщо файл не вдалося зберегти) — нічого не робимо.
    const memFresh = this.docs && this._loadedAt && Date.now() - this._loadedAt < this.cfg.indexMaxAgeMs;
    if (age > this.cfg.indexMaxAgeMs && !memFresh) {
      const p = this._startBuild();
      if (!this.docs) {
        let timer;
        await Promise.race([p, new Promise((r) => (timer = setTimeout(r, waitMs)))]);
        clearTimeout(timer); // інакше таймер тримає процес до кінця очікування
      }
    }
    return this.docs ? 'ready' : this._building ? 'building' : 'unavailable';
  }

  /** Пошук за словами назви або за номером акта (1315-VII, 1178-2022-п). */
  search(query, { limit = 10, inForceOnly = false, includeArchive = false } = {}) {
    if (!this.docs) return [];
    const q = normalizeForSearch(query);
    if (!q) return [];
    const rawTokens = q.split(/[\s,;:()]+/).map((t) => t.replace(/^[.]+|[.]+$/g, '')).filter(Boolean);
    const yearTokens = rawTokens.filter((t) => /^(19|20)\d{2}$/.test(t));
    const dateTokens = rawTokens
      .map((t) => t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/))
      .filter(Boolean)
      .map((m) => `${m[3]}${m[2].padStart(2, '0')}${m[1].padStart(2, '0')}`);
    const isDate = (t) => /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(t);
    const numberTokens = rawTokens.filter(
      (t) => /\d/.test(t) && !yearTokens.includes(t) && !isDate(t) && /^[\p{L}\d][\p{L}\d\-/]*$/u.test(t),
    );
    const STOP = ['від', 'про', 'та', 'і', 'й', 'на', 'закон', 'україни'];
    const wordTokens = rawTokens.filter(
      (t) => !/\d/.test(t) && t.length >= 2 && !STOP.includes(t),
    );
    const phrase = rawTokens.filter((t) => !/\d/.test(t) && !['закон', 'україни'].includes(t)).join(' ');
    const numMatch = (d, t) =>
      d.numsNorm.some((n) => n === t || n.startsWith(`${t}-`) || n.startsWith(`${t}/`)) ||
      d.nreg.toLowerCase() === t ||
      d.nreg.toLowerCase().startsWith(`${t}-`);

    const results = [];
    for (const d of this.docs) {
      if (inForceOnly && d.status !== 5) continue;
      if (!includeArchive && isArchiveTitle(d.title)) continue;
      let numHit = false;
      if (numberTokens.length) {
        numHit = numberTokens.every((t) => numMatch(d, t));
        if (!numHit) continue;
      }
      if (yearTokens.length && !yearTokens.every((y) => d.organs.some((o) => o.date.startsWith(y)))) continue;
      if (dateTokens.length && !dateTokens.every((dt) => d.organs.some((o) => o.date === dt))) continue;
      if (wordTokens.length && !wordTokens.every((t) => d.norm.includes(t))) continue;
      if (!numberTokens.length && !wordTokens.length && !dateTokens.length) continue;
      let score = 0;
      if (d.status === 5) score += 100;
      else if (d.status === 1) score -= 30;
      if (numHit) score += 200;
      if (phrase && d.norm.includes(phrase)) score += 60;
      if (phrase && (d.norm === phrase || d.norm === `про ${phrase}`)) score += 80;
      score -= Math.min(40, d.norm.length / 25);
      results.push({ d, score });
    }
    results.sort((a, b) => b.score - a.score || b.d.edition.localeCompare(a.d.edition));
    return results.slice(0, limit).map((r) => r.d);
  }

  /** Покажчики для точного пошуку за реквізитами (будуються один раз після завантаження індексу). */
  _lookups() {
    if (this._lookup && this._lookup.docs === this.docs) return this._lookup;
    const byNum = new Map();
    const byTitle = new Map();
    const byMinjust = new Map();
    const byDate = new Map();
    const byNreg = new Map();
    const byDokid = new Map();
    const add = (map, key, d) => {
      if (!key) return;
      const list = map.get(key);
      // Той самий документ поспіль (кілька видавців з тим самим номером чи датою) — один раз.
      if (list) {
        if (list[list.length - 1] !== d) list.push(d);
      } else map.set(key, [d]);
    };
    for (const d of this.docs || []) {
      byDokid.set(d.dokid, d);
      if (isArchiveTitle(d.title)) continue;
      byNreg.set(d.nreg, d);
      for (const o of d.organs) {
        add(byNum, foldNum(o.num), d);
        add(byDate, o.date, d);
      }
      add(byTitle, titleKey(d.title), d);
      const mj = d.minjust.split(':');
      if (mj.length >= 3) add(byMinjust, foldNum(mj.slice(2).join(':')), d);
    }
    this._lookup = { docs: this.docs, byNum, byTitle, byMinjust, byDate, byNreg, byDokid };
    return this._lookup;
  }

  /** Документи з таким номером (у будь-якого видавця). */
  byNumber(num) {
    if (!this.docs) return [];
    return this._lookups().byNum.get(foldNum(num)) || [];
  }

  /** Документи з такою назвою (без урахування лапок, регістру, апострофів і пробілів). */
  byTitle(title) {
    if (!this.docs) return [];
    return this._lookups().byTitle.get(titleKey(title)) || [];
  }

  /** Документи, прийняті цієї дати (РРРРММДД). */
  byDate(ymd) {
    if (!this.docs) return [];
    return this._lookups().byDate.get(String(ymd)) || [];
  }

  /** Запис переліку за кодом nreg (без архівних копій). */
  byNreg(nreg) {
    if (!this.docs) return null;
    return this._lookups().byNreg.get(nreg) || null;
  }

  /** Запис переліку за внутрішнім номером dokid (як у links.csv), архівні копії теж. */
  byDokid(dokid) {
    if (!this.docs) return null;
    return this._lookups().byDokid.get(Number(dokid)) || null;
  }

  /** Документ за номером державної реєстрації в Мін'юсті («1736/45142»). */
  byMinjust(num) {
    if (!this.docs) return [];
    return this._lookups().byMinjust.get(foldNum(num)) || [];
  }

  /** Кодекси й Конституція (для розпізнавання назв у відмінках). Типи довідника typ: 21, 124 — кодекс; 100, 216 — конституція. */
  codes() {
    if (!this.docs) return [];
    if (this._codes && this._codes.docs === this.docs) return this._codes.list;
    // Кодекси й Конституція (види 21, 124, 100, 216), а також «Основи законодавства України про …» (вид «Закон») — назви без лапок.
    const list = this.docs.filter((d) => !isArchiveTitle(d.title) && (d.types.some((t) => t === 21 || t === 124 || t === 100 || t === 216) || (d.types.includes(1) && /^Основи законодавства /u.test(d.title))));
    this._codes = { docs: this.docs, list };
    return list;
  }
}

/** Ключ назви: без лапок, апострофів, тире, регістру, зайвих пробілів і крапки в кінці. */
export function titleKey(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[’ʼ`´‘']/g, "'")
    .replace(/[«»"„“”‟]/g, '')
    .replace(/[‐-―−]/g, '-')
    // Дефіси й тире не враховуємо: у тексті з PDF перенос «інформаційно-|комунікаційних» часто губить дефіс.
    .replace(/\s*-\s*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.;,]+$/, '')
    .trim();
}
