import fs from 'node:fs';
import path from 'node:path';
import { decodeCp1251 } from './cp1251.js';
import { runInBackground } from './request-context.js';
import { splitWords, stemCandidates } from './stem.js';
import { foldSigns } from './text.js';

// Локальний індекс назв усіх документів бази — з офіційного дампу doc.txt порталу відкритих даних.
// Колонки: dokid, nreg, nazva (може містити табуляції), status, types, organs, minjust, npix, poddat.

export function normalizeForSearch(s) {
  return foldSigns(s)
    .toLowerCase()
    .replace(/["№]/g, ' ')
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

// Звичні скорочення у запиті — лише однозначні. Не розкриваємо: МКУ, ВКУ, ЖКУ, КВК, «ЦК» і «КК» без «України» (багатозначні);
// «КМУ» поза «Регламент КМУ» (у назвах стоїть як є); ГКУ (кодекс втратив чинність, і навіть за повною назвою вище чинні акти).
// Межі слова — через \p{L}\p{N}: \b з кирилицею не працює. «5-КПК» і «закупку» — не скорочення.
const WORD_EDGE = "[\\p{L}\\p{N}'’ʼ`´‘/‐-―−-]";
const ABBREVIATIONS = [
  ['ПКУ|ПК\\s+України', 'Податковий кодекс України'],
  ['ЦКУ|ЦК\\s+України', 'Цивільний кодекс України'],
  ['ККУ|КК\\s+України', 'Кримінальний кодекс України'],
  ['СКУ|СК\\s+України', 'Сімейний кодекс України'],
  ['ЗКУ|ЗК\\s+України', 'Земельний кодекс України'],
  ['БКУ|БК\\s+України', 'Бюджетний кодекс України'],
  ['КУпАП(?:\\s+України)?', 'Кодекс України про адміністративні правопорушення'],
  ['КЗпП(?:\\s+України)?', 'Кодекс законів про працю України'],
  ['КПК(?:\\s+України)?', 'Кримінальний процесуальний кодекс України'],
  ['ЦПК(?:\\s+України)?', 'Цивільний процесуальний кодекс України'],
  ['ГПК(?:\\s+України)?', 'Господарський процесуальний кодекс України'],
  // Лише великими літерами: «кас», «касу» — форми слова «каса».
  ['КАСУ?(?:\\s+України)?', 'Кодекс адміністративного судочинства України', { upperOnly: true }],
  ['КУзПБ(?:\\s+України)?', 'Кодекс України з процедур банкрутства'],
  ['ЗУ', 'Закон України'],
  ['Регламент(?:у|ом|і)?\\s+КМУ', 'Регламент Кабінету Міністрів України'],
].map(([form, to, { upperOnly = false } = {}]) => ({
  re: new RegExp(`(?<!${WORD_EDGE})(?:${form})(?!${WORD_EDGE})`, upperOnly ? 'gu' : 'giu'),
  to,
  upperOnly,
  name: nameStems(to),
}));

/** Основи слів назви без слова «України»: «Кодекс про адміністративні правопорушення» — та сама назва, що й повна. */
function nameStems(text) {
  return splitWords(normalizeForSearch(text)).filter((w) => w !== 'україни').map(stemCandidates);
}

/** Скорочення в тексті (запиті чи назві акта) за порядком: де стоїть, як написано, що означає. */
function findAbbreviations(text) {
  // Кілька слів і всі великими — за регістром «КАС» від «каса» вже не відрізнити.
  const allCaps = text === text.toUpperCase() && splitWords(text).filter((w) => !/\d/.test(w)).length > 1;
  const hits = [];
  for (const { re, to, upperOnly, name } of ABBREVIATIONS) {
    if (upperOnly && allCaps) continue;
    for (const m of text.matchAll(re)) hits.push({ at: m.index, end: m.index + m[0].length, from: m[0].replace(/\s+/g, ' '), to, name });
  }
  return hits.sort((a, b) => a.at - b.at);
}

/**
 * Запит, де звичні скорочення замінено повними назвами, і перелік замін: { query, expanded: [{ from, to }] }.
 * Бере вихідний запит (до normalizeForSearch: потрібен регістр). Якщо повна назва в запиті вже є («Податковий кодекс
 * України (ПКУ)»), скорочення прибирається: повтор назви ламав би збіг фрази. Немає скорочень — запит повертається як є.
 */
export function expandAbbreviations(query) {
  const s = String(query ?? '');
  const hits = findAbbreviations(s);
  if (!hits.length) return { query, expanded: [] };
  const words = nameStems(s);
  const same = (a, b) => !!a && a.some((x) => b.includes(x));
  const named = new Map(); // повна назва → чи вже є в запиті
  for (const { to, name } of hits) {
    if (!named.has(to)) named.set(to, words.some((_, i) => name.every((w, j) => same(words[i + j], w))));
  }
  const expanded = [];
  let out = '';
  let at = 0;
  for (const { at: start, end, from, to } of hits) {
    out += s.slice(at, start) + (named.get(to) ? '' : to);
    at = end;
    named.set(to, true);
    if (!expanded.some((e) => e.from === from && e.to === to)) expanded.push({ from, to });
  }
  out = (out + s.slice(at)).replace(/\(\s*\)|«\s*»/g, ' ').replace(/\s+/g, ' ').trim();
  return { query: out, expanded };
}

/** Скільки слів запиту шукати й в інших формах (довгий вставлений текст не займе сервер надовго). */
export const MAX_FORM_WORDS = 12;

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
    client?.useCatalog?.(this); // для звірки збережених копій, коли портал не віддає карток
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

  /** Коли після невдачі можна завантажувати знову; 0 — будь-коли. */
  get retryAt() {
    return this._failedAt ? this._failedAt + 30 * 60_000 : 0;
  }

  _startBuild() {
    if (this._building) return this._building;
    // Після невдачі не завантажуємо ~50 МБ знову щонайменше 30 хвилин.
    if (Date.now() < this.retryAt) return Promise.resolve();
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
        this._failedAt = err.held ? 0 : Date.now(); // запиту не було, лише пауза після 429: мине вона — просимо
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
  search(query, opts = {}) {
    return this.searchEx(query, opts).docs;
  }

  /**
   * Слова всіх назв (будуються один раз, коли знадобляться): кожне різне слово — номер і можливі основи,
   * кожна назва — послідовність номерів своїх слів (toks від starts[k] до starts[k + 1]).
   */
  _words() {
    if (this._wi && this._wi.docs === this.docs) return this._wi;
    const ids = new Map();
    const cands = [];
    const starts = new Uint32Array(this.docs.length + 1);
    let toks = new Uint32Array(1 << 20);
    let n = 0;
    for (let k = 0; k < this.docs.length; k++) {
      starts[k] = n;
      for (const w of splitWords(this.docs[k].norm)) {
        let id = ids.get(w);
        if (id === undefined) {
          id = cands.length;
          ids.set(w, id);
          cands.push(stemCandidates(w));
        }
        if (n === toks.length) {
          const grown = new Uint32Array(toks.length * 2);
          grown.set(toks);
          toks = grown;
        }
        toks[n++] = id;
      }
    }
    starts[this.docs.length] = n;
    this._wi = { docs: this.docs, ids, cands, starts, toks: toks.slice(0, n) };
    return this._wi;
  }

  /** Які слова назв — форми цього слова запиту (позначка для кожного номера слова). */
  _formsOf(word) {
    const { cands } = this._words();
    const want = new Set(stemCandidates(word));
    const mark = new Uint8Array(cands.length);
    for (let id = 0; id < cands.length; id++) {
      const c = cands[id];
      for (let j = 0; j < c.length; j++) {
        if (want.has(c[j])) {
          mark[id] = 1;
          break;
        }
      }
    }
    return mark;
  }

  /**
   * Пошук з подробицями. Слово запиту збігається, якщо воно є в назві як є (частина слова теж) або в іншій
   * формі («стратегія» — «Про Стратегію …»). docs — назви з усіма словами запиту.
   * partial: true — якщо таких немає, docs — найближчі за частиною слів (щонайменше половина),
   * а missing (nreg → слова) каже, яких слів у назві немає. words — слова запиту, за якими шукали (formWords —
   * ті з них, що шукали й в інших формах), requisites — номери, роки й дати з запиту, searched — скільки документів
   * переглянуто.
   * Звичні скорочення розкриваються (expandAbbreviations): спершу — знайдене за повною назвою, далі, до limit, — назви, де
   * скорочення стоїть як є; неповні збіги — лише коли немає ні тих, ні тих. Тоді в результаті є ще expanded — що і як
   * розкрито — і asIsOnly: true, якщо за повною назвою не знайдено нічого.
   */
  searchEx(query, opts = {}) {
    const { query: full, expanded } = expandAbbreviations(query);
    if (!expanded.length) return this._search(query, opts);
    const { limit = 10, partial = false } = opts;
    const byName = this._search(full, { ...opts, partial: false });
    const seen = new Set(byName.docs.map((d) => d.nreg));
    const asWritten = (d) => {
      const inTitle = findAbbreviations(d.title).map((h) => h.to);
      return expanded.every((e) => inTitle.includes(e.to));
    };
    const rest = limit - byName.docs.length;
    const asIs = rest > 0 ? this._search(query, { ...opts, limit: rest, partial: false, only: (d) => !seen.has(d.nreg) && asWritten(d) }).docs : [];
    const r = partial && !byName.docs.length && !asIs.length ? this._search(full, opts) : byName;
    return { ...r, docs: [...r.docs, ...asIs], expanded, asIsOnly: !byName.docs.length && asIs.length > 0 };
  }

  /** Пошук за словами запиту, як вони є (без розкриття скорочень); only — додаткова умова на документ. */
  _search(query, { limit = 10, inForceOnly = false, includeArchive = false, partial = false, only = null } = {}) {
    const none = { docs: [], partial: false, missing: new Map(), words: [] };
    if (!this.docs) return none;
    const q = normalizeForSearch(query);
    if (!q) return none;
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

    const wi = wordTokens.length ? this._words() : null;
    // Форми — для перших MAX_FORM_WORDS слів (кожне — прохід словником); решта слів довгого запиту — лише як є.
    const forms = wordTokens.slice(0, MAX_FORM_WORDS).map((t) => this._formsOf(t.replace(/[^\p{L}\p{N}'-]/gu, '')));
    const exact = (d, i) => d.norm.includes(wordTokens[i]);
    const inForm = (k, i) => {
      if (!forms[i]) return false;
      for (let p = wi.starts[k]; p < wi.starts[k + 1]; p++) if (forms[i][wi.toks[p]]) return true;
      return false;
    };
    // Запит як фраза (послідовні слова назви, кожне — як є чи в іншій формі); рахується лише для знайдених.
    let phraseForms = null;
    const phraseAt = (k) => {
      if (phraseForms === null) {
        const pw = splitWords(phrase);
        phraseForms = pw.length <= MAX_FORM_WORDS ? pw.map((w) => this._formsOf(w)) : [];
      }
      const m = phraseForms.length;
      if (!m) return { any: false, whole: false };
      const from = wi.starts[k];
      const len = wi.starts[k + 1] - from;
      const at = (p) => phraseForms.every((f, j) => f[wi.toks[from + p + j]]);
      let any = false;
      for (let p = 0; p + m <= len && !any; p++) any = at(p);
      const whole = any && (len === m ? at(0) : len === m + 1 && wi.cands[wi.toks[from]][0] === 'про' && at(1));
      return { any, whole };
    };

    let searched = 0; // скільки документів переглянуто (без архівних копій і, за потреби, нечинних)
    const scan = (near) => {
      const out = [];
      searched = 0;
      for (let k = 0; k < this.docs.length; k++) {
        const d = this.docs[k];
        if (inForceOnly && d.status !== 5) continue;
        if (!includeArchive && isArchiveTitle(d.title)) continue;
        searched++;
        let numHit = false;
        if (numberTokens.length) {
          numHit = numberTokens.every((t) => numMatch(d, t));
          if (!numHit) continue;
        }
        if (yearTokens.length && !yearTokens.every((y) => d.organs.some((o) => o.date.startsWith(y)))) continue;
        if (dateTokens.length && !dateTokens.every((dt) => d.organs.some((o) => o.date === dt))) continue;
        if (!numberTokens.length && !wordTokens.length && !dateTokens.length) continue;
        let missing = null;
        let exactHits = 0;
        if (near) {
          missing = wordTokens.filter((_, i) => !exact(d, i) && !inForm(k, i));
          if (!missing.length || (wordTokens.length - missing.length) * 2 < wordTokens.length) continue;
        } else {
          let all = true;
          for (let i = 0; i < wordTokens.length && all; i++) {
            if (exact(d, i)) exactHits++;
            else all = inForm(k, i);
          }
          if (!all) continue;
        }
        if (only && !only(d)) continue;
        let score = 0;
        if (d.status === 5) score += 100;
        else if (d.status === 1) score -= 30;
        if (numHit) score += 200;
        if (missing) score += 50 * (wordTokens.length - missing.length);
        score += 3 * exactHits; // точна форма слова — трохи вище
        if (phrase) {
          const inText = d.norm.includes(phrase);
          const same = d.norm === phrase || d.norm === `про ${phrase}`;
          const forms = wi && !same ? phraseAt(k) : { any: false, whole: false };
          if (inText || forms.any) score += 60;
          if (same || forms.whole) score += 80;
        }
        score -= Math.min(40, d.norm.length / 25);
        out.push({ d, score, missing });
      }
      out.sort((a, b) => b.score - a.score || b.d.edition.localeCompare(a.d.edition));
      return out.slice(0, limit);
    };

    let found = scan(false);
    let isPartial = false;
    if (!found.length && partial && wordTokens.length >= 2) {
      found = scan(true);
      isPartial = found.length > 0;
    }
    return {
      docs: found.map((r) => r.d),
      partial: isPartial,
      missing: new Map(isPartial ? found.map((r) => [r.d.nreg, r.missing]) : []),
      words: wordTokens,
      formWords: wordTokens.slice(0, MAX_FORM_WORDS),
      requisites: [...numberTokens, ...yearTokens, ...rawTokens.filter(isDate)],
      searched,
    };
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

  /**
   * Що перелік знає про акт — для звірки збереженої копії картки під час збою порталу: { asOf, doc } (doc: null — акта в переліку немає) або
   * null, якщо переліку на диску немає. Лише пам'ять і диск, без запитів до порталу.
   */
  known(nreg) {
    if (!this.docs && this._fileAge() !== Infinity) {
      try {
        this._load();
      } catch (err) {
        this.log(`index load failed: ${err.message}`);
      }
    }
    return this.docs ? { asOf: this.loadedFrom, doc: this.byNreg(nreg) } : null;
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
  return foldSigns(s)
    .toLowerCase()
    .replace(/"/g, '')
    // Дефіси й тире не враховуємо: у тексті з PDF перенос «інформаційно-|комунікаційних» часто губить дефіс.
    .replace(/\s*-\s*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.;,]+$/, '')
    .trim();
}
