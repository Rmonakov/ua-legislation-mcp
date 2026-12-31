import fs from 'node:fs';
import path from 'node:path';
import { decodeCp1251 } from './cp1251.js';
import { runInBackground } from './request-context.js';
import { sameWord, splitWords, stemCandidates } from './stem.js';
import { foldSigns } from './text.js';
import { aboutName, expandAbbreviations, findAbbreviations, normalizeForSearch } from './abbreviations.js';

export { expandAbbreviations, normalizeForSearch };

// Локальний індекс назв усіх документів бази — з офіційного дампу doc.txt порталу відкритих даних.
// Колонки: dokid, nreg, nazva (може містити табуляції), status, types, organs, minjust, npix, poddat.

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

/** Види актів, які називають першим словом запиту («постанова 1178», «наказ про …»): у назві акта цього слова зазвичай немає. */
const ACT_KINDS = new Map([['закон', 1], ['постанова', 2], ['указ', 3], ['розпорядження', 6], ['декрет', 8], ['наказ', 9]]);
/** Затверджені документи: «Положення про Міністерство …» затверджує й «Питання Міністерства …» — перелік позначає такий акт і видом «Положення». */
const APPROVED_KINDS = new Map([['інструкція', 10], ['положення', 11], ['правила', 13], ['порядок', 25], ['регламент', 32]]);
const CABINET = 2; // Кабінет Міністрів України в довіднику видавців

/** Акт про зміни до іншого акта, про втрату чинності чи про проєкт закону (назва після normalizeForSearch). */
const ABOUT_CHANGES = /^(?:про )?(?:внесення .{0,40}(?:змін|доповнен)|(?:часткову )?зміну |зміни |доповнення |затвердження змін|визнання так(?:им|ими|ою),? що втрат|втрату чинності|скасування |(?:рішення|угода) .{0,120} про внесення змін|(?:(?:прийняття|направлення|повернення|зняття|відхилення|доопрацювання|погодження|висновки) .{0,60}?)?проект\p{L}* (?:закон|постанов|кодекс)|прийняття (?:за основу|в цілому|у першому|у другому) )/u;
/** Запит саме про зміни чи втрату чинності — такі акти не опускаємо. */
const ASKS_CHANGES = /(?:^| )(?:змін(?:а|и|у|і|ою|ам|ами|ах)?|внесення(?! пропозиц)|доповнен\p{L}*|втрат\p{L}*|чинн\p{L}*|скасуван\p{L}*|визнання|за основу|проект\p{L}* (?:закон|постанов|кодекс)\p{L}*)(?= |$)/u;

/** Рішення про окремий випадок (ратифікація, призначення, виділення коштів …): нижче, якщо про це не питають. Слово в дужках має бути в запиті. */
const ONE_OFF = /^про (ратиф|приєдн|денонс|призначен|звільнен|виділен|делегац|відрядж|нагород|перейменув|затвердження указ|введення в дію|проведення парламент)/u;
/** «Під час (дії) воєнного стану», «в умовах …», «на період …» — те саме; у назві може стояти будь-яке з них. */
const IN_WARTIME = /(?:під час|протягом|в умовах|(?:на|у|в) період|на час)(?: дії)?(?: правового режиму)?(?= воєнн\p{L}* стан)/gu;
/** Затверджений документ, про який назва «Деякі питання …» може казати й більше, ніж запит («Положення …» — ні: воно про щось одне). */
const BROAD_KINDS = new Set([10, 13, 25]);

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

  /** Номери слів назви за порядком. */
  _titleTokens(k) {
    const { starts, toks } = this._words();
    return toks.subarray(starts[k], starts[k + 1]);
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
   * Як у назвах пишуть сполучення «прикметник + слово» («адміністративн» + «процедуру» → «адміністративну процедуру»); null — такого в назвах немає
   * або злитим словом (written) пишуть частіше: «електростанція» — і є офіційна назва.
   */
  _adjective(adjective, noun, written) {
    if (this._adj?.docs !== this.docs) this._adj = { docs: this.docs, known: new Map() };
    const { known } = this._adj;
    if (known.has(written)) return known.get(written);
    const { ids, starts, toks } = this._words();
    const nouns = this._formsOf(noun);
    if (!nouns.includes(1)) return known.set(written, null).get(written);
    const merged = this._formsOf(written);
    const adjectives = new Map();
    for (const [w, id] of ids) if (w.startsWith(adjective) && w.length <= adjective.length + 3) adjectives.set(id, w);
    const pairs = new Map(); // «прикметник слово» → скільки разів
    let full = 0;
    let short = 0;
    for (let k = 0; k < this.docs.length; k++) {
      for (let p = starts[k]; p < starts[k + 1]; p++) {
        if (merged[toks[p]]) short++;
        if (p + 1 === starts[k + 1] || !nouns[toks[p + 1]] || !adjectives.has(toks[p])) continue;
        const key = toks[p] * ids.size + toks[p + 1];
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
        full++;
      }
    }
    let phrase = null;
    if (full > short) {
      const words = [...ids.keys()];
      const list = [...pairs].map(([key, n]) => ({ adj: words[Math.floor(key / ids.size)], word: words[key % ids.size], n }));
      const best = list.sort((a, b) => (b.word === noun) - (a.word === noun) || b.n - a.n)[0];
      phrase = `${best.adj} ${best.word}`;
    }
    known.set(written, phrase);
    return phrase;
  }

  /** Що відомо з назв актів для розкриття скорочень (findAbbreviations); рахується, лише коли знадобиться. */
  _titles() {
    const store = this;
    return {
      get ministries() {
        return store._ministries();
      },
      adjective: (...args) => this._adjective(...args),
    };
  }

  /** Найновіша редакція чинного акта мінус три роки: акт, який відтоді змінювали, — у роботі. */
  _recent() {
    if (this._rc?.docs !== this.docs) {
      const newest = this.docs.reduce((max, d) => (d.status === 5 && d.edition > max ? d.edition : max), '');
      this._rc = { docs: this.docs, since: String(Number(newest) - 30000) };
    }
    return this._rc.since;
  }

  /** Слова, що йдуть у назвах актів одразу після «Міністерство» (оборони, культури …) — щоб упізнати «Міноборони» без списку міністерств. */
  _ministries() {
    if (this._mw && this._mw.docs === this.docs) return this._mw.words;
    const words = new Set();
    for (const d of this.docs || []) {
      if (!d.norm.includes('міністерств')) continue;
      for (const m of d.norm.matchAll(/міністерств\p{L}{1,2} (\p{L}{5,})/gu)) words.add(m[1]);
    }
    this._mw = { docs: this.docs, words };
    return words;
  }

  /**
   * Пошук з подробицями. Слово запиту збігається, якщо воно є в назві як є (частина слова теж) або в іншій
   * формі («стратегія» — «Про Стратегію …»). docs — назви з усіма словами запиту.
   * partial: true — якщо таких немає, docs — найближчі за частиною слів (щонайменше половина; збігся номер акта — досить і його),
   * а missing (nreg → слова) каже, яких слів у назві немає. Запит — орган і тема («бухгалтерський облік Мінфін»): серед docs є й акти про цю тему,
   * у назві яких немає лише органу (він теж у missing). words — слова запиту, за якими шукали (formWords —
   * ті з них, що шукали й в інших формах), requisites — номери, роки й дати з запиту, searched — скільки документів
   * переглянуто.
   * Порядок: акт, чия назва — увесь запит; далі чинні вище за нечинні, а сам акт — вище за акти про зміни до нього (якщо питають не про
   * зміни). Чинного акта з такою назвою немає — першим той, що втратив чинність.
   * Звичні скорочення розкриваються (expandAbbreviations): спершу — знайдене за повною назвою, далі, до limit, — назви, де
   * скорочення стоїть як є (якщо список уже заповнили акти про зміни — до третини місць); неповні збіги — лише коли немає ні тих, ні тих. Тоді в результаті є ще expanded — що і як
   * розкрито, query — запит із повними назвами — і asIsOnly: true, якщо за повною назвою не знайдено нічого. ambiguous — скорочення з кількома значеннями: шукали, як написано.
   * approved (nreg → слово) — акти, у назві яких немає слова «Положення» («Порядок» тощо), але в переліку вони мають цей вид: такий документ
   * в акті є або був. Чи він досі чинний, перелік не каже: вид лишається й тоді, коли положення скасували, а постанова діє.
   * Рік у запиті — рік прийняття або рік, якого стосується акт («на 2026 рік»); «бюджет 2026» — передусім закон про бюджет на цей рік.
   * Закон із такою назвою втратив чинність, а назва новішого чинного починається з цих слів («закон про судоустрій») — спершу новіший, старий — за ним;
   * офіційну назву (у лапках чи з «Про …») так не читаємо. Рішення про окремий випадок (ратифікація, призначення) — нижче, якщо питають не про них.
   * sameNumber — скільки актів мають номер, названий без дати й слів назви (0 — один чи жодного).
   */
  searchEx(query, opts = {}) {
    const { query: full, expanded, ambiguous } = expandAbbreviations(query, this.docs ? this._titles() : null);
    const r = expanded.length ? this._searchExpanded(query, full, expanded, opts) : this._search(query, opts);
    return { ...this._exactFirst(query, r, opts), ...(ambiguous ? { ambiguous } : {}) };
  }

  _searchExpanded(query, full, expanded, opts) {
    const { limit = 10, partial = false } = opts;
    const byName = this._search(full, { ...opts, partial: false, names: expanded, byTopic: partial });
    const seen = new Set(byName.docs.map((d) => d.nreg));
    // Назва, де скорочення стоїть як у запиті, хай і в іншому відмінку: «соціальний захист військовослужбовців» — «… соціального захисту військовослужбовців, які …».
    const from = expanded.map((e) => splitWords(normalizeForSearch(e.from)));
    const asWritten = (d) => {
      const inTitle = findAbbreviations(d.title, this._titles()).map((h) => h.to);
      const words = splitWords(d.norm);
      return expanded.every((e, i) => inTitle.includes(e.to) || words.some((_, p) => from[i].every((w, j) => words[p + j] && sameWord(words[p + j], w))));
    };
    const rest = limit - byName.docs.length;
    // Список заповнили акти про зміни — до третини місць у кінці віддаємо чинним актам, де назва стоїть саме так, як у запиті: інакше людина про них не дізнається.
    const changes = (d) => ABOUT_CHANGES.test(d.norm);
    const extra = ASKS_CHANGES.test(normalizeForSearch(query)) ? 0 : Math.min(Math.max(0, Math.floor(limit / 3) - rest), byName.docs.filter(changes).length);
    const own = (d) => d.status === 5 && !changes(d);
    const only = (d) => !seen.has(d.nreg) && (rest > 0 || own(d)) && asWritten(d);
    const found = rest + extra > 0 ? this._search(query, { ...opts, limit: rest + extra, partial: false, only }).docs : [];
    const asIs = found.filter((d, i) => i < rest || own(d));
    const r = partial && !byName.docs.length && !asIs.length ? this._search(full, { ...opts, names: expanded, byTopic: true }) : byName;
    const drop = new Set(asIs.length > rest ? byName.docs.filter(changes).slice(rest - asIs.length) : []);
    return { ...r, query: full, docs: [...r.docs.filter((d) => !drop.has(d)), ...asIs], expanded, asIsOnly: !byName.docs.length && asIs.length > 0 };
  }

  /**
   * Акт, чия назва дослівно збігається із запитом, — завжди перший: і коли в назві є чужі номери й дати («Про внесення змін до постанови … № 301»),
   * і коли скорочення в ній стоїть як є.
   */
  _exactFirst(query, r, { limit = 10, inForceOnly = false, includeArchive = false } = {}) {
    const q = normalizeForSearch(query);
    if (!this.docs || !q) return r;
    // «Положення про …» і «Про Положення про …» — різні акти: другий міг давно замінити «Про затвердження Положення про …».
    const names = APPROVED_KINDS.has(q.split(' ')[0]) ? [q] : [q, `про ${q}`];
    const same = this.docs.filter((d) => names.includes(d.norm) && (includeArchive || !isArchiveTitle(d.title)));
    const inForce = same.filter((d) => d.status === 5);
    const byEdition = (a, b) => b.edition.localeCompare(a.edition);
    const top = inForce.length || inForceOnly ? inForce.sort(byEdition) : r.exact ? [] : same.sort(byEdition).slice(0, 1);
    if (!top.length) return r;
    const rest = r.partial ? [] : r.docs.filter((d) => !top.includes(d));
    const missing = new Map(rest.filter((d) => r.missing.has(d.nreg)).map((d) => [d.nreg, r.missing.get(d.nreg)]));
    return { ...r, docs: [...top, ...rest].slice(0, limit), partial: false, missing, sameNumber: 0 };
  }

  /**
   * Пошук за словами запиту, як вони є (без розкриття скорочень); only — додаткова умова на документ. names — розкриті скорочення
   * [{ from, to }]: повна назва в запиті рахується за одне слово, інакше «медичні огляди МОЗ» перетягували б акти, де є лише назва міністерства.
   * Бали: стан (чинний — вище), вид акта з запиту, чи близько стоять слова й чи з них назва починається; віднімаються — за акт про зміни, рішення про
   * окремий випадок, інший рік, слово, яке в назві є лише частиною іншого.
   * byTopic — до актів з усіма словами додати й ті, у назві яких немає лише органу.
   */
  _search(query, { limit = 10, inForceOnly = false, includeArchive = false, partial = false, only = null, names = [], byTopic = false } = {}) {
    const none = { docs: [], partial: false, missing: new Map(), words: [] };
    if (!this.docs) return none;
    const q = normalizeForSearch(query);
    if (!q) return none;
    const tokensOf = (s) => s.split(/[\s,;:()]+/).map((t) => t.replace(/^[.]+|[.]+$/g, '')).filter(Boolean);
    const rawTokens = tokensOf(q);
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
    const isWord = (t) => !/\d/.test(t) && t.length >= 2 && !STOP.includes(t);
    // «2026 року», «на 2026 рік» — це рік, а не ще одне слово назви («у 2014 році» — лишається: так і пишуть у назвах).
    const ofYear = (t, i) => /^р(?:ік|оку)$/u.test(t) && yearTokens.includes(rawTokens[i - 1]);
    const wartime = new Set([...q.matchAll(IN_WARTIME)].flatMap((m) => m[0].split(' ')));
    const wordTokens = rawTokens.filter((t, i) => isWord(t) && !ofYear(t, i) && !wartime.has(t));
    const numMatch = (d, t) =>
      d.numsNorm.some((n) => n === t || n.startsWith(`${t}-`) || n.startsWith(`${t}/`)) ||
      d.nreg.toLowerCase() === t ||
      d.nreg.toLowerCase().startsWith(`${t}-`);

    // Перше слово — вид акта («постанова КМУ 1178», «наказ про …»): його й видавця беремо з полів переліку, а не лише з назви.
    const kind = ACT_KINDS.get(rawTokens[0]) ?? 0;
    const named = kind > 1 ? 1 : 0; // скільки слів на початку — вид акта й видавець, а не слова назви
    const byCabinet = named && /^кабінет/u.test(rawTokens[1] ?? '') && rawTokens[2] === 'міністрів' ? 2 : 0;
    const phraseWith = (more) => rawTokens.slice(named + byCabinet).filter((t) => (!/\d/.test(t) || more.includes(t)) && !['закон', 'україни'].includes(t));
    const phraseTokens = phraseWith([]);
    const phrase = phraseTokens.join(' ');
    const approvedKind = APPROVED_KINDS.get(rawTokens[0]) ?? 0;

    const wi = wordTokens.length ? this._words() : null;
    // Форми — для перших MAX_FORM_WORDS слів (кожне — прохід словником, тож раз на слово); решта слів довгого запиту — лише як є.
    const known = new Map();
    const formsOf = (w) => known.get(w) ?? known.set(w, this._formsOf(w)).get(w);
    const forms = wordTokens.slice(0, MAX_FORM_WORDS).map((t) => formsOf(t.replace(/[^\p{L}\p{N}'-]/gu, '')));
    // Частина слова теж збіг («кібербез»), але коротке слово — лише з початку: «ліки» — не «Республіки»; скорочення великими — ціле слово: «АТ».
    const allCaps = query === query.toUpperCase();
    const capitals = new Set(allCaps ? [] : splitWords(foldSigns(query)).filter((w) => /\p{Lu}{2}/u.test(w) && w === w.toUpperCase()).map((w) => w.toLowerCase()));
    const bounded = wordTokens.map((t) => {
      if (!capitals.has(t) && t.length > 4) return null;
      return new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[^\p{L}\p{N}]/gu, '\\$&')}${capitals.has(t) ? '(?![\\p{L}\\p{N}])' : ''}`, 'u');
    });
    const exact = (d, i) => d.norm.includes(wordTokens[i]) && (!bounded[i] || bounded[i].test(d.norm));
    const inForm = (k, i) => {
      if (!forms[i]) return false;
      for (let p = wi.starts[k]; p < wi.starts[k + 1]; p++) if (forms[i][wi.toks[p]]) return true;
      return false;
    };
    // Запит як фраза (послідовні слова назви, кожне — як є чи в іншій формі); рахується лише для знайдених.
    const formsOfPhrase = (tokens) => {
      const words = splitWords(tokens.join(' '));
      return words.length <= MAX_FORM_WORDS ? words.map(formsOf) : [];
    };
    const withUkraine = rawTokens.includes('україни');
    let phraseForms = null;
    let restForms = null; // без першого слова: «Положення про Міністерство …» — «Міністерство …»
    const id = (w) => wi.ids.get(w) ?? -1;
    /** Слова назви без «закон» і «україни»: у фразі запиту їх теж немає. */
    const [LAW_WORD, UKRAINE] = wi ? [id('закон'), id('україни')] : [];
    const titleWords = (k) => this._titleTokens(k).filter((w) => w !== LAW_WORD && w !== UKRAINE);
    const fits = (title, from, fs) => from + fs.length <= title.length && fs.every((f, j) => f[title[from + j]]);
    const inside = (title, fs) => fs.length > 0 && title.some((_, p) => fits(title, p, fs));
    /** Наскільки близько стоять слова фрази в назві в тому самому порядку: 1 — підряд, 0 — не всі або не в тому порядку. */
    const closeness = (title, fs) => {
      let best = 0;
      for (let p = 0; p < title.length; p++) {
        if (!fs[0]?.[title[p]]) continue;
        let j = 1;
        let q = p + 1;
        for (; j < fs.length && q < title.length; q++) if (fs[j][title[q]]) j++;
        if (j < fs.length) break;
        best = Math.max(best, fs.length / (q - p));
      }
      return best;
    };
    const skip = (title, intro) => {
      let p = 0;
      for (const w of intro) if (title[p] === id(w)) p++;
      return p;
    };
    /** Чи складається назва з самої фрази після службових слів на початку («Про затвердження …», «Деякі питання діяльності …»). */
    const onlyAfter = (title, fs, intro) => {
      const p = skip(title, intro);
      return fs.length > 0 && title.length - p === fs.length && fits(title, p, fs);
    };
    /**
     * «(Деякі) питання (діяльності) …» — про те саме, що й запит. Для міністерства досить, щоб назва починалася з міністерства: після перейменування
     * чи об'єднання вона довша за запит («… економіки та довкілля і Міністерства …»), а чинне положення — саме в новішій постанові.
     */
    const isIssuesOf = (title, fs) => {
      const intro = ['про', 'деякі', 'питання', 'діяльності'];
      return onlyAfter(title, fs, intro) || (/^міністерств/.test(phraseTokens[2] ?? '') && !!fs[0]?.[title[skip(title, intro)]] && inside(title, fs));
    };
    /** Назва починається з того, про що питають: «Порядок оренди …» — «Про затвердження Порядку оренди …», «Деякі питання оренди …». */
    let kindForms = null;
    const startsWithPhrase = (title) => {
      let p = Math.max(...['затвердження', 'схвалення'].map((w) => skip(title, ['про', w])), skip(title, ['деякі', 'деяких', 'питання']));
      const starts = (fs, n) => fs?.length >= n && fits(title, p, fs.slice(0, n));
      if (approvedKind) return starts(phraseForms, 2) || starts(restForms, 1);
      // «Про затвердження Положення про атестацію …» — теж починається з атестації.
      kindForms ??= [...APPROVED_KINDS.keys()].map(formsOf);
      if (kindForms.some((f) => f[title[p]])) p += title[p + 1] === id('про') ? 2 : 1;
      return starts(phraseForms, 1);
    };
    /**
     * Слова «Положення» в назві немає, але в переліку акт має цей вид, а назва — «Питання …» про те саме: 1. «Порядок оренди державного майна» — «Деякі
     * питання оренди державного та комунального майна»: слова запиту — у назві за порядком, але є й інші: менше 1 (частка їх). Інакше 0.
     */
    const isApproved = (d, k) => {
      if (!approvedKind || !d.types.includes(approvedKind)) return 0;
      if (restForms === null) restForms = formsOfPhrase(phraseTokens.slice(phraseTokens[1] === 'про' ? 2 : 1));
      const title = titleWords(k);
      if (isIssuesOf(title, restForms)) return 1;
      if (!BROAD_KINDS.has(approvedKind)) return 0;
      // Або назва містить усі ці слова підряд: «Порядок …» затверджує й постанова «Про забезпечення участі громадськості у формуванні …».
      return /^(?:деякі )?питання /u.test(d.norm) || (restForms.length > 2 && inside(title, restForms)) ? closeness(title, restForms) * 0.99 : 0;
    };
    /** Слово збігається з реквізитом, а не з назвою. */
    const byRequisite = (d, k, i) => {
      if (i === 0 && named) return d.types.includes(kind);
      if (byCabinet && i <= byCabinet) return d.organs.some((o) => o.org === CABINET);
      return i === 0 && isApproved(d, k) > 0;
    };
    const wordFits = (d, k, i) => exact(d, i) || inForm(k, i) || byRequisite(d, k, i);
    // Частини запиту: слово або розкрите скорочення (at — перше слово, n — скільки їх, gap — скільки чужих слів може стояти між ними).
    const parts = [];
    const nameWords = names.map((e) => ({ ...e, words: tokensOf(normalizeForSearch(e.to)).filter(isWord) }));
    for (let i = 0; i < wordTokens.length; ) {
      const at = i;
      const name = nameWords.find(({ words }) => words.length > 1 && words.every((w, j) => wordTokens[at + j] === w));
      const n = name?.words.length ?? 1;
      const about = name && !(at === 1 && byCabinet) ? aboutName(name.to) : { organ: false, gap: Infinity };
      parts.push({ at, n, to: name?.to ?? wordTokens[at], from: name?.from, ...about });
      i += n;
    }
    // Орган і тема («бухгалтерський облік Мінфін»): орган зазвичай видавець, у назві акта його немає. Тож за неповного пошуку акт про цю тему — теж
    // відповідь (у missing — орган), лише нижче; інакше лишилися б самі «зміни до наказу Міністерства фінансів …», а сам акт зник би.
    // Тема з одного слова («нотаріат Мін'юст») — лише закони й акти, чия назва з неї починається: «Комісія МОЗ» не тягне всіх актів, де є слово «комісія».
    // Вид акта, видавець («постанова Кабінету Міністрів …») і службові слова — не тема; «Порядок …» — її частина, але не вся.
    const NOT_TOPIC = ['деякі', 'питання', 'про', 'щодо', 'для', 'від', 'на', 'у', 'в', 'з', 'із', 'зі', 'за', 'до', 'при', 'по', 'та', 'і', 'й'];
    const topics = parts.filter((part) => !part.organ && !NOT_TOPIC.includes(part.to) && part.at >= named + byCabinet && !(part.at === 0 && approvedKind));
    const oneTopic = topics.length === 1 && !approvedKind;
    const organs = parts.filter((part) => part.organ);
    const withTopic = byTopic && organs.length > 0 && !ASKS_CHANGES.test(q) && topics.length > 0;
    const topic = withTopic ? organs.reduce((text, { to }) => text.replace(normalizeForSearch(to), ' '), q) : '';
    const topicTokens = tokensOf(topic).slice(named + byCabinet).filter((t) => !/\d/.test(t) && !['закон', 'україни'].includes(t));
    while (NOT_TOPIC.includes(topicTokens[0])) topicTokens.shift();
    while (NOT_TOPIC.includes(topicTokens.at(-1))) topicTokens.pop();
    const topicForms = withTopic ? formsOfPhrase(topicTokens) : [];
    const startsWithTopic = (title) => topicForms.length > 0 && fits(title, skip(title, ['про']), topicForms); // акт саме про неї
    /** Закон із цим словом (цілим: «ліки» — не «Республіки») або акт, чия назва з нього починається. */
    const aboutOneTopic = (d, title) => startsWithTopic(title) || (d.types.includes(1) && !ABOUT_CHANGES.test(d.norm) && topicForms.length > 0 && inside(title, topicForms));
    /** Слова назви за порядком, між ними — не більше gap чужих. */
    const together = (title, fs, gap) => title.some((_, p) => {
      if (!fs[0]?.[title[p]]) return false;
      let j = 1;
      for (let q = p + 1; j < fs.length && q < Math.min(title.length, p + fs.length + gap); q++) if (fs[j][title[q]]) j++;
      return j === fs.length;
    });
    const partFits = (d, k, part, near) => {
      let all = true;
      for (let i = part.at; i < part.at + part.n && all; i++) all = wordFits(d, k, i);
      if (all && part.gap < Infinity) {
        part.forms ??= formsOfPhrase(tokensOf(normalizeForSearch(part.to)).filter((w) => !['закон', 'україни'].includes(w)));
        all = !part.forms.length || together(titleWords(k), part.forms, part.gap);
      }
      return all || (near && !!part.from && this._titleTokens(k).includes(id(normalizeForSearch(part.from))));
    };
    // Рік — дата прийняття або сам предмет: «Про Державний бюджет України на 2026 рік» прийнято 2025 року.
    const yearInTitle = yearTokens.map((y) => new RegExp(`(?:^| )(?:на|за|до|у|в) (?:\\d{4} ?- ?)?${y}(?: ?- ?\\d{4})? р`, 'u'));
    const adopted = (d, y) => d.organs.some((o) => o.date.startsWith(y));
    const yearFits = (d, i) => adopted(d, yearTokens[i]) || (!numberTokens.length && wordTokens.length > 0 && yearInTitle[i].test(d.norm));
    // «Держбюджет 2026» — «Про Державний бюджет України на 2026 рік», а не закон про бюджет на 2027 рік, прийнятий 2026 року.
    const otherYear = (d) => {
      const m = d.norm.match(/ на (\d{4}) рік$/);
      return !!m && yearTokens.length > 0 && !yearTokens.includes(m[1]);
    };
    const YEAR_WORDS = ['на', 'у', 'в', 'за', 'до', 'рік', 'році', 'року', 'роки', 'років'];
    const yearWords = wi ? YEAR_WORDS.map(id) : [];
    /** «Бюджет 2026»: закон на цей рік — те, що питають, хоч прийнято його роком раніше. */
    const annual = (d) => d.types.includes(1) && yearTokens.length === 1 && d.norm.endsWith(` на ${yearTokens[0]} рік`);
    const byWords = wordTokens.length > named + byCabinet; // названо не лише номер і дату
    /** Стан «не визначено» (давні постанови Кабміну, Угода про асоціацію) не означає, що акт не діє: якщо його змінюють і тепер, він у роботі. */
    const recent = byWords ? this._recent() : '';
    const inUse = (d) => d.edition > (d.organs[0]?.date || '9') && d.edition >= recent;
    const oneOff = (d) => {
      const m = d.norm.match(ONE_OFF);
      return !!m && !q.includes(m[1].slice(0, 5));
    };
    let yearForms = null; // фраза запиту разом із роком, без «на … рік»

    // Лише номер (без дати й слів назви) — новіші вище. Названо номер і дату без слів назви — акти про зміни не опускаємо: акт уже визначено.
    const onlyNumber = numberTokens.length > 0 && !dateTokens.length && wordTokens.length === named + byCabinet;
    const lowerChanges = !ASKS_CHANGES.test(q) && (onlyNumber || wordTokens.length > 0);
    const approved = new Map();
    const verbatim = (name) => [phrase, `про ${phrase}`].includes(name.split(' ').filter((w) => w !== 'україни').join(' '));

    /**
     * «Закон про судоустрій»: закон із такою назвою втратив чинність, а питають зазвичай про той, що його заступив, — «Про судоустрій і статус суддів»:
     * чинний, новіший, і назва починається з цих слів або (коли їх кілька) закінчується ними й коротка: «Про аудит фінансової звітності та аудиторську
     * діяльність». Лише згадано («Про управління об'єктами державної власності» на «закон про власність») — не наступник. Старий — одразу після нього.
     * Офіційну назву (в лапках або з «Про …») так не читаємо: акт уже названо.
     */
    const official = /["«“„]|^\s*про\s/iu.test(query);
    const continues = (title) => {
      const from = skip(title, ['про']);
      const n = phraseForms.length;
      return fits(title, from, phraseForms) || (n > 1 && title.length - from <= 3 * n && fits(title, title.length - n, phraseForms));
    };
    const successor = (old, list) => {
      if (official || !old.types.includes(1)) return [];
      const next = list.find(({ d, k, missing }) => d.status === 5 && d.types.includes(1) && !missing && !ABOUT_CHANGES.test(d.norm) && !oneOff(d)
        && (d.organs[0]?.date ?? '') > (old.organs[0]?.date ?? '') && continues(titleWords(k)));
      return next ? [next] : [];
    };

    let searched = 0; // скільки документів переглянуто (без архівних копій і, за потреби, нечинних)
    let isExact = false;
    let total = 0;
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
        if (yearTokens.length && !yearTokens.every((_, i) => yearFits(d, i))) continue;
        if (dateTokens.length && !dateTokens.every((dt) => d.organs.some((o) => o.date === dt))) continue;
        if (!numberTokens.length && !wordTokens.length && !dateTokens.length) continue;
        let missing = null;
        if (near) {
          missing = parts.filter((part) => !partFits(d, k, part, true));
          if (!missing.length || (!numHit && (parts.length - missing.length) * 2 < parts.length)) continue;
        } else {
          let all = true;
          // Перше слово — останнім: його перевірка за видом документа найдовша.
          for (let i = parts.length - 1; i >= 0 && all; i--) {
            if (partFits(d, k, parts[i], withTopic)) continue;
            if (withTopic && parts[i].organ) (missing ??= []).push(parts[i]);
            else all = false;
          }
          if (!all) continue;
          if (missing && oneTopic && !aboutOneTopic(d, titleWords(k))) continue;
        }
        if (only && !only(d)) continue;
        let score = 0;
        if (d.status === 5) score += 100;
        else if (d.status === 1) score -= 30;
        else if (d.status === 0 && byWords && inUse(d)) score += 80;
        if (numHit) score += 200;
        // Рік лише в назві — нижче, якщо назва не весь запит (whole); у назві названо інший рік — теж.
        if (annual(d)) score += 60;
        else if (!yearTokens.every((y) => adopted(d, y)) || otherYear(d)) score -= 100;
        if (missing) {
          score += 100 * (parts.length - missing.length);
          if (withTopic) score += 50 * missing.filter((part) => part.organ).length; // органу в назві немає — менша втрата, ніж слова теми
        } else {
          if (withTopic) score += 100 * parts.length;
          if (withTopic && topics.some((part) => part.n === 1 && !inForm(k, part.at))) score -= 200; // тема — лише частина іншого слова
          for (let i = 0; i < wordTokens.length; i++) if (exact(d, i)) score += 3; // точна форма слова — трохи вище
          for (const { at, from } of parts) if (!from && forms[at] && exact(d, at) && !inForm(k, at)) score -= 30; // лише частина іншого слова: «план» — «планування»
        }
        const changes = ABOUT_CHANGES.test(d.norm);
        if (byWords && !changes && oneOff(d)) score -= 100;
        if (kind && d.types.includes(kind)) score += 200; // «постанова …» — передусім постанови, а не акти, де це слово лише згадано в назві
        if (lowerChanges && changes) score -= 150;
        if (numberTokens.includes(d.nreg.toLowerCase())) score += 50; // названо код акта: «134/2016», а не «134/2016-рп»
        let whole = false;
        if (phrase) {
          let sameName = d.norm === phrase || d.norm === `про ${phrase}`;
          let close = d.norm.includes(phrase) ? 1 : 0;
          let core = false;
          if (wi) {
            if (phraseForms === null) phraseForms = formsOfPhrase(phraseTokens[0] === 'про' ? phraseTokens.slice(1) : phraseTokens);
            const title = titleWords(k);
            sameName = sameName || onlyAfter(title, phraseForms, ['про']);
            core = (approvedKind > 0 || lowerChanges) && ['затвердження', 'схвалення'].some((w) => onlyAfter(title, phraseForms, ['про', w]));
            if (yearTokens.length) {
              yearForms ??= formsOfPhrase(phraseWith(yearTokens).filter((t, i) => (i || t !== 'про') && !YEAR_WORDS.includes(t)));
              sameName = sameName || onlyAfter(title.filter((w) => !yearWords.includes(w)), yearForms, ['про']);
            }
            // Слова підряд («України» в запиті є — у назві теж не рахуємо) — вище, ніж з іншими словами між ними.
            let inRow = inside(withUkraine ? title : this._titleTokens(k), phraseForms);
            close = close || (inRow ? 1 : 0.6 * closeness(title, phraseForms));
            if (withTopic) {
              score += 40 * close; // тема й орган поруч: «Комісія Міністерства …»
              const topicInRow = inside(title, topicForms);
              inRow = inRow || topicInRow;
              close = Math.max(close, topicInRow ? 1 : 0.6 * closeness(title, topicForms));
              if (!changes && d.types.includes(1)) score += 20; // закон про цю тему — вище за рішення про окремий випадок
              if (startsWithTopic(title)) score += 40;
              if (missing && onlyAfter(title, topicForms, ['про'])) score += 80;
            }
            // Закон чи кодекс — ймовірніше те, що шукають. Між словами запиту в назві є інші («оренда державного та комунального майна») —
            // тим імовірніше, що більшу частку назви вони займають.
            if (!kind && !changes && d.types.includes(1)) score += close === 1 ? 25 : 10 + (70 * Math.min(phraseForms.length, title.length)) / title.length;
            // Закон, де ці слова (цілі) стоять підряд, — теж: «закупівлі» — «Про публічні закупівлі», а не постанова «Про закупівлю мазуту».
            if (lowerChanges && (startsWithPhrase(title) || (inRow && !kind && !approvedKind && !changes && d.types.includes(1)))) score += 30;
            const issues = !missing && !exact(d, 0) && !inForm(k, 0) ? isApproved(d, k) : 0;
            if (issues) {
              close = issues === 1 ? 0.3 : 0.5 * issues; // нижче за акти, де це слово в самій назві
              core = issues === 1;
              approved.set(d.nreg, rawTokens[0]);
            }
          }
          whole = !missing && (sameName || core);
          score += 60 * close;
          if (whole) score += 80;
        }
        if (!onlyNumber) score -= Math.min(40, d.norm.length / 25);
        out.push({ d, k, score, missing, whole, verbatim: whole && verbatim(d.norm) });
      }
      const date = (d) => d.organs[0]?.date ?? '';
      out.sort((a, b) => b.score - a.score || (onlyNumber ? date(b.d).localeCompare(date(a.d)) : 0) || b.d.edition.localeCompare(a.d.edition));
      total = out.length;
      if (!near && out.every((r) => r.missing)) return []; // органу немає в жодній назві — це неповний збіг
      // Назва — увесь запит: такий акт перший; з кількох — новіший. Чинного немає — перший той, що втратив чинність, але не для «Положення …»:
      // його заступає новий акт, часто з іншою назвою.
      const asked = (d) => Number(d.types.includes(kind));
      const inForce = out.filter((r) => r.whole && r.d.status === 5).sort((a, b) => asked(b.d) - asked(a.d) || date(b.d).localeCompare(date(a.d)));
      const past = !inForce.length && !approvedKind ? out.filter((r) => r.verbatim).slice(0, 1) : [];
      const top = new Set(inForce.length ? inForce : [...past.flatMap((r) => successor(r.d, out)), ...past]);
      isExact = top.size > 0;
      return [...top, ...out.filter((r) => !top.has(r))].slice(0, limit);
    };

    let found = scan(false);
    let isPartial = false;
    if (!found.length && partial && (parts.length >= 2 || (numberTokens.length && wordTokens.length))) {
      found = scan(true);
      isPartial = found.length > 0;
    }
    return {
      docs: found.map((r) => r.d),
      partial: isPartial,
      missing: new Map(found.filter((r) => r.missing).map((r) => [r.d.nreg, r.missing.map((part) => part.to)])),
      words: wordTokens,
      formWords: wordTokens.slice(0, MAX_FORM_WORDS),
      requisites: [...numberTokens, ...yearTokens, ...rawTokens.filter(isDate)],
      searched,
      approved,
      exact: isExact,
      sameNumber: onlyNumber && !yearTokens.length && total > 1 ? total : 0,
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
