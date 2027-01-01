// Структура тексту акта за моделлю Akoma Ntoso: розділ → глава → стаття → частина → пункт → підпункт → абзац.
// parseStructure(text) будує дерево з ідентифікаторами елементів (eId: art_23__para_1__point_3),
// parseReference(str) розбирає українське посилання («пункт 3 частини першої статті 23») або eId,
// locate(doc, ref) знаходить елемент або пояснює, чому його немає, з переліком наявних.
//
// Особливості текстів порталу (перевірено на 1315-18, 8073-10, 376-2001-п):
// - надрядкові номери злиті з основними: «Стаття 14¹» записано як «Стаття 141», «5¹)» як «51)», «1¹.» як «11.».
//   Номер відновлюємо за послідовністю: після 14 номер 141 (а не 15) означає 14-1;
// - примітки про зміни — у фігурних дужках {…}, не частина норми;
// - у кінці тексту — підпис (посада, прізвище, місце, дата, номер), він не є нормою;
// - «ЗАТВЕРДЖЕНО» (у старих актах — «ЗАТВЕРДЖЕНЕ», «ЗАТВЕРДЖЕНИЙ», «ЗАТВЕРДЖЕНА», «ЗАТВЕРДЖЕНІ») починає затверджений
//   документ (порядок, положення) зі своєю нумерацією пунктів; такий самий рядок усередині пункту — зразок оформлення
//   (sampleLines), а не початок документа.

import { classifyLines, cyrillicLook, cyrillicNum, headingOf, latinListLetters, LIST_LETTERS, normalizeArticleId, romanValue, splitLeadNotes } from './text.js';

const CONTAINER_RANK = { book: 1, section: 2, subsection: 3, chapter: 4, paragraph: 5 };
const CONTAINER_WORD = { книга: 'book', розділ: 'section', підрозділ: 'subsection', глава: 'chapter', параграф: 'paragraph', '§': 'paragraph' };
const PREFIX = {
  attachment: 'att',
  book: 'book',
  section: 'sec',
  subsection: 'subsec',
  chapter: 'chp',
  paragraph: 'subchp',
  article: 'art',
  para: 'para',
  point: 'point',
  subpoint: 'subpoint',
  item: 'item',
  note: 'note',
  subpara: 'subpara',
};
const TYPE_BY_PREFIX = Object.fromEntries(Object.entries(PREFIX).map(([t, p]) => [p, t]));
const isContainer = (t) => t in CONTAINER_RANK;

const DOTTED_HEAD = /^\s*(\d+(?:[-‐-―]\d+)*(?:\.\d+(?:[-‐-―]\d+)*)+)(?!\d)/; // номер із крапкою на початку рядка, хай що далі: «1.1)», «2.1-»
// Пробілу після крапки портал зрідка не ставить: «16.Сторінка набору даних …», «2.У разі …» (#289). «1.ІІ.2020» і «357.a.» — не номери пунктів.
const PARA_RE = /^(\d+(?:\s*[-‐-―]\s*\d+)?)\.(?:\s+|(?=["«“„(]?[А-ЯҐЄІЇ](?![ІІVXХ]*\.)[\p{L}'’ʼ\s]))/u;
// Крапкова нумерація (Податковий кодекс, накази): «73.1.», «73.3.1.», «14.1.286.1.» — номер сам каже, де елемент.
// Маленьку цифру портал пише злито («421.2.») або через дефіс («42-1.2.», «14.1.1-1.») — чи це не проміжок «5.3-5.5.», вирішує supFits.
const DOTTED_RE = /^(\d+(?:[-‐-―]\d+)*(?:\.\d+(?:[-‐-―]\d+)*)+)\.?(?=\s|$)/;
/** Рядок статті article — її крапковий елемент: «42.1.», а з дефісом — лише від номера самої статті («42-1.1.»; «3.5-7 МГц» — проміжок). */
const isDottedRow = (t, article) => {
  const num = t.match(DOTTED_RE)?.[1];
  return num != null && (!/[-‐-―]/.test(num) || (article?.includes('-') && normalizeNum(num).startsWith(`${normalizeNum(article)}.`)));
};
const POINT_RE = /^(\d+(?:\s*[-‐-―]\s*\d+)?)\)\s*/;
const LETTER_RE = /^([а-щьюяєіїґ](?:-\d+)?)\)\s*/;
const CONTAINER_RE = /^(книга|розділ|підрозділ|глава|параграф|§)\s*([IVXLCDM]+|\d+(?:\s*[-‐-―]\s*[\dА-ЯҐЄІЇа-яґєії]+)?)(?:[.\s]+(.*))?$/i;
// «КНИГА ТРЕТЯ», «Розділ двадцять перший»: номер словом.
const ORD_CONTAINER_RE = /^(книга|розділ|підрозділ|глава|параграф)\s+(?:(двадцять|тридцять)\s+)?([\p{L}'’ʼ]+)(?:[.\s]+(.*))?$/iu;
const NOTE_RE = /^примітк[аи](?=[\s.:]|$)/i;
// Гриф у будь-якому роді й числі: «ЗАТВЕРДЖЕНО», «ЗАТВЕРДЖЕНЕ» (Положення в 731-92-п), «ЗАТВЕРДЖЕНИЙ», «ЗАТВЕРДЖЕНА», «ЗАТВЕРДЖЕНІ».
const APPROVED_RE = /^затверджен(?:о|е|і|ий|а)$/iu;
const ANNEX_RE = /^Додаток\s*(?:№\s*)?(\d+(?:-\d+)?)?$/u;
const ENDS_LIST = /[;:,]$/;
// «а) …:», «а) …, а саме» — далі може йти його власний перелік; після «;» і «.» — ні.
const OPENS_LIST = /[^;.]$/;
const ACT_KIND_RE = /^(ПОСТАНОВА|РОЗПОРЯДЖЕННЯ|НАКАЗ|УКАЗ|РІШЕННЯ|ЗАКОН УКРАЇНИ)$/;
const ENDS_SENTENCE = /[.;:,!?]$/;
// Рядок статті, що не починає нової частини: з малої літери («тягне за собою …», «карається штрафом …», «забезпечення …;») чи з тире («- ведення …»).
const CONTINUES_PART = /^(?:\p{Ll}|[-–—]\s*\p{L})/u;

// Формула великими літерами («РЦ = ЗЦОД/КDDD,», «НЦ1 + НЦ2 + НЦ3») — не заголовок: інакше вона закривала б пункт
// і наступні підпункти губилися.
const isUpperHeading = (t) => (t.match(/\p{Lu}/gu)?.length ?? 0) >= 3 && !/\p{Ll}/u.test(t) && !/[=+/]/.test(t) && !/\p{L}\d/u.test(t) && !/[,;]$/.test(t);
// «5. МОН», «24. МОН:», «7. МВС, ДСНС:» — після номера лише скорочення (shortPoint вирішує, пункт це чи заголовок «2. ТЕРМІНИ»).
const ABBR_ROW_RE = /^\d+(?:\s*[-‐-―]\s*\d+)?\.\s+[\p{Lu}'’ʼ-]{2,10}(?:,\s+[\p{Lu}'’ʼ-]{2,10})*[:.]?$/u;
// Назва затвердженого документа в шапці: «ПОРЯДОК», а також з комою — «КРИТЕРІЇ,» / «ЗМІНИ,» + «що вносяться …» (без цього
// документ лишався без назви, і «пункт 2 Критеріїв» не знаходився).
const isTitleLine = (t) => isUpperHeading(String(t).replace(/,\s*$/u, ''));

// ─── Числа й порядкові слова ───────────────────────────────────────────────

const ORD_STEMS = [
  ['перш', 1], ['друг', 2], ['трет', 3], ['четверт', 4], ["п'ят", 5], ['шост', 6], ['сьом', 7], ['восьм', 8],
  ["дев'ят", 9], ['десят', 10], ['одинадцят', 11], ['дванадцят', 12], ['тринадцят', 13], ['чотирнадцят', 14],
  ["п'ятнадцят", 15], ['шістнадцят', 16], ['сімнадцят', 17], ['вісімнадцят', 18], ["дев'ятнадцят", 19], ['двадцят', 20],
  ['тридцят', 30],
];
const ORD_ENDINGS = /^(ь?(ий|ій|ого|ому|им|ім|а|я|ої|ьої|ій|у|ю|ою|ьою|е|є|і|их|іх|ими))$/;

/** «першої», «двадцять другий» (без «двадцять») → число або null. */
export function ordinalValue(word) {
  const w = String(word ?? '').toLowerCase().replace(/[’ʼ`´]/g, "'");
  // Довші основи перевіряємо раніше: «п'ятнадцят» перед «п'ят».
  for (const [stem, n] of [...ORD_STEMS].sort((a, b) => b[0].length - a[0].length)) {
    if (w.startsWith(stem) && ORD_ENDINGS.test(w.slice(stem.length))) return n;
  }
  return null;
}

const ORD_FEM = ['', 'перша', 'друга', 'третя', 'четверта', "п'ята", 'шоста', 'сьома', 'восьма', "дев'ята", 'десята',
  'одинадцята', 'дванадцята', 'тринадцята', 'чотирнадцята', "п'ятнадцята", 'шістнадцята', 'сімнадцята', 'вісімнадцята',
  "дев'ятнадцята", 'двадцята'];
const ORD_MASC = ['', 'перший', 'другий', 'третій', 'четвертий', "п'ятий", 'шостий', 'сьомий', 'восьмий', "дев'ятий", 'десятий',
  'одинадцятий', 'дванадцятий', 'тринадцятий', 'чотирнадцятий', "п'ятнадцятий", 'шістнадцятий', 'сімнадцятий', 'вісімнадцятий',
  "дев'ятнадцятий", 'двадцятий'];

/** Номер для порівняння: «23¹» → «23-1», «13-а» → «13-а», «VI» → «vi». */
export function normalizeNum(num) {
  const SUPD = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  // «172¹⁻¹» → «172¹-1» (далі normalizeArticleId дає «172-1-1»).
  const s = String(num ?? '').replace(/⁻([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, d) => `-${[...d].map((c) => SUPD.indexOf(c)).join('')}`);
  return normalizeArticleId(s).replace(/\s+/g, '').toLowerCase();
}

const leadingInt = (s) => {
  const m = String(s).match(/^(\d+)/);
  return m ? Number(m[1]) : null;
};

/**
 * Відновлює надрядкові номери серед сусідніх елементів одного виду: 14, 141, 142, 15 → 14, 14-1, 14-2, 15.
 * Номер «141» після базового 14 вважається надрядковим, лише якщо після нього (і подібних) послідовність
 * продовжується з 15 — інакше це звичайний номер (статті 1, 2, 23 лишаються 1, 2, 23).
 */
function renumberSiblings(nodes, { tail = false } = {}) {
  let base = null;
  let baseAt = -1;
  const orig = nodes.map((x) => normalizeNum(x.num));
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const s = normalizeNum(node.num);
    const lead = s.match(/^\d+/)?.[0];
    if (!lead) continue;
    const bs = base == null ? null : String(base);
    // Кандидат на злитий номер: «141» після 14, а також «1721-1» (= 172¹⁻¹) після 172.
    const candidate = (x) => {
      const d = x.match(/^\d+/)?.[0];
      return d != null && bs != null && d.length > bs.length && d.startsWith(bs) && Number(d) > base + 1;
    };
    if (candidate(s)) {
      let j = i + 1;
      while (j < nodes.length && candidate(normalizeNum(nodes[j].num))) j++;
      const next = j < nodes.length ? leadingInt(normalizeNum(nodes[j].num)) : null;
      // Крапкові номери («14.1.284», «14.1.2841», «14.1.2842», далі 14.1.286 чи нічого): у кінці переліку чи перед
      // пропущеним номером — надрядкові, якщо після базового йдуть 1, 2, 3… підряд.
      const tailSup = tail && (next == null || next > base) && orig.slice(baseAt + 1, j).every((x, k) => x.match(/^\d+/)[0] === `${bs}${k + 1}`);
      if (next === base + 1 || tailSup) {
        node.num = `${base}-${lead.slice(bs.length)}${s.slice(lead.length)}`;
        continue;
      }
    }
    base = Number(lead);
    baseAt = i;
  }
}

/** Ідентифікатори eId після остаточної нумерації. Глава з номером, який є і в іншому розділі, — з усіма вищими елементами (path): «sec_II__chp_2». */
function assignEids(node, scopeEId, chapters = descendantsOfType(node, 'chapter').map((c) => chapterKey(c.num)), path = scopeEId) {
  for (const c of node.children) {
    const own = `${PREFIX[c.type]}_${c.num}`;
    const under = (base) => (base ? `${base}__${own}` : own);
    const twin = c.type === 'chapter' && chapters.filter((k) => k === chapterKey(c.num)).length > 1;
    if (twin) c.eId = under(path);
    else c.eId = under(isContainer(c.type) || c.type === 'article' ? scopeEId : node.eId);
    assignEids(c, scopeEId, chapters, under(path));
  }
}
const chapterKey = (num) => containerValue(num) ?? num;

/**
 * Крапкові номери після відновлення надрядкових: останню частину («14.1.711» після «14.1.71» = 14.1.71¹) відновлюємо серед
 * сусідів, а префікс беремо з остаточного номера батька — так «191.1.1» у статті 191 (= 19¹) стає «19-1.1.1».
 */
function renumberDotted(list) {
  const proxies = list.map((c) => ({ num: c.num.split('.').pop() }));
  renumberSiblings(proxies, { tail: true });
  list.forEach((c, k) => {
    c.lastNum = proxies[k].num;
  });
}

function fixDottedPrefixes(node) {
  for (const c of node.children) {
    if (c.dotted && c.lastNum != null) {
      const prefix = c.viaPrefix && node.num ? node.num : c.num.slice(0, c.num.lastIndexOf('.'));
      c.num = `${prefix}.${c.lastNum}`;
    }
    fixDottedPrefixes(c);
  }
}

/** Остаточна нумерація: статті — наскрізно в межах документа, решта — серед сусідів одного виду. */
function finalizeNumbers(scope) {
  const articles = [];
  const containers = new Map(); // глави, розділи — наскрізно: «Глава 241.» між 24 і 25 у різних розділах = 24¹
  const walk = (n) => {
    const byType = new Map();
    const dotted = [];
    for (const c of n.children) {
      if (c.type === 'article') articles.push(c);
      else if (isContainer(c.type) && c.rawNum != null) {
        if (!containers.has(c.type)) containers.set(c.type, []);
        containers.get(c.type).push(c);
      } else if (c.dotted) {
        dotted.push(c);
      } else if (c.rawNum != null && !isContainer(c.type)) {
        if (!byType.has(c.type)) byType.set(c.type, []);
        byType.get(c.type).push(c);
      }
      walk(c);
    }
    for (const list of byType.values()) renumberSiblings(list);
    if (dotted.length) renumberDotted(dotted);
  };
  walk(scope);
  renumberSiblings(articles);
  articles.forEach(countParts);
  for (const list of containers.values()) renumberSiblings(list);
  fixDottedPrefixes(scope);
  assignEids(scope, scope.eId);
}

// ─── Лічба частин без номерів (#208) ───
// Після «{Частину другу статті 9 виключено …}» номери решти частин портал зазвичай не змінює: наступна — третя. Доказ — його ж примітки далі в статті:
// «{Частина третя статті 9 …}», «{Статтю 9 доповнено частиною восьмою …}», номер наступної виключеної. Немає доказу — «перевірте». Примітка, не новіша за
// виключення, — не доказ: її написали за старою нумерацією, а після виключення частини могли перенумерувати.

/** Номер частини, після якої стоїть примітка: «{Частина п'ята статті 49 …}», «{Абзац другий частини п'ятої …}», «{Статтю 49 доповнено частиною п'ятою …}». */
function namedPart(text, article) {
  if (!/^\{\s*(?:Частин[ау]|Абзац|Пункт|Підпункт|Статтю\s+[\d-]+\s+доповнено|(?:До\s+статті|У\s+статтю)\s+[\d-]+\s+включено)\s/iu.test(text)) return null;
  const words = text.replace(/^\{\s*/u, '').split(/\s(?:згідно|на\s+підставі|№)/iu)[0].split(/\s+/u);
  const at = words.flatMap((w, k) => (kindOf(w) === 'para' ? [k] : []));
  const r = at.length === 1 ? readNumber(words, at[0] + 1, 'para') : null;
  if (!r || !/^\d+$/.test(r.num) || /,$/u.test(words[at[0] + r.used]) || LIST_WORDS.test(words[at[0] + r.used + 1] || '')) return null;
  const digits = (x) => String(x ?? '').replace(/\D/gu, '');
  const other = words.some((w, k) => kindOf(w) === 'article' && /^\d/.test(words[k + 1] || '') && digits(words[k + 1]) !== digits(article.rawNum));
  return other || words.some((w) => /^(?:замін|поділ|вважа)/iu.test(w)) ? null : Number(r.num);
}

/** Закони, названі в примітці: «Закону № 586-VI від 24.09.2008», «від 26.12.92» → [{law, date: РРРРММДД}]. */
const noteLaws = (text) => [...text.matchAll(/(?:№\s*(\S+)\s+)?від\s+(\d\d)\.(\d\d)\.(\d{4}|\d\d)(?!\d)/gu)]
  .map(([, law, d, m, y]) => ({ law: law || null, date: Number(`${y.length === 2 ? 19 : ''}${y}${m}${d}`) }));

/**
 * Номери частин статті, де самі частини не пронумеровано, а якісь виключено. Після виключення решта частин зберігає номери або закон перенумеровує
 * її, на місце виключеної може стати нова — з тексту цього не видно. Тож перебираємо всі можливості (maybe) і лишаємо сумісні з усіма примітками, які
 * називають номер частини: виключеної («{Частину другу … виключено}») чи чинної, після якої стоять. Примітка називає номер на свій день: пізніших
 * виключень і доданих частин вона не знає. Усі можливості дають частині той самий номер — він певний. Різні — num найбільший (разом із виключеними),
 * partRange — [найменший, найбільший] (locatePart).
 */
function countParts(article) {
  const parts = article.children.filter((c) => c.type === 'para');
  if (!parts.length || parts.some((c) => c.rawNum != null)) return;
  // За порядком у тексті: {part, num, date, law, added, born} або {gone: true, num, date, law, text}; num — з примітки або null.
  const marks = [];
  const walk = (x) => {
    for (const it of x.items) {
      if (it.kind === 'child' && it.node.type !== 'note') {
        if (it.node.type === 'para') marks.push({ part: it.node, num: null, date: -1 });
        walk(it.node);
      } else if (it.kind === 'note') {
        const text = noteText(it.note).trim();
        const laws = noteLaws(text);
        // «… від 17.09.2020 - вводиться в дію з 24.01.2021» → 20210124: чи враховували зміну закони, ухвалені між цими днями, не видно.
        const inForce = (s) => Math.max(...noteLaws(s.replace(/\sз\s+(?=\d\d\.)/gu, ' від ')).map((l) => l.date));
        const nums = EXCLUDED_PART_NOTE.test(text) ? excludedParts(text) : null;
        const last = marks.at(-1);
        if (nums) {
          // Дати немає — жодна примітка не новіша за виключення.
          const { law, date: from } = laws.at(-1) || { date: Infinity };
          marks.push(...(nums.length ? nums : [null]).map((num) => ({ gone: true, num, law, from, date: laws.length ? inForce(text) : from, text })));
        } else if (last?.part && laws.length) {
          // «{Статтю 30 доповнено частиною четвертою … від 24.09.2008; із змінами … від 17.12.2024}»: номер дав перший закон.
          const added = /\s(?:доповнено|включено)\s/iu.test(text.split(/\sзгідно\s/iu)[0]);
          const newPart = added && /^\{\s*(?:Статтю|До\s+статті|У\s+статтю)\s[^}]*?\s(?:доповнено|включено)\s+(?:\S+\s+)?частин/iu.test(text);
          const own = added ? laws[0] : laws.reduce((a, b) => (b.date > a.date ? b : a));
          const num = namedPart(text, article);
          if (newPart) Object.assign(last, { born: { law: own.law, from: own.date, date: inForce(text.split(';')[0]) }, bornNum: num });
          if (num != null && own.date > last.date) Object.assign(last, { num, date: own.date, law: own.law, added: newPart }); // найновіша з приміток до цієї частини
        }
      }
    }
  };
  walk(article);
  const gone = marks.filter((m) => m.gone);
  if (!gone.length) return;

  // «{Частину другу … виключено}», а згодом «{До статті … включено частину другу …}»: нова частина могла стати на місце виключеної (і нову могли теж
  // виключити).
  // Між ними — лише виключені й додані пізніше. Номер у примітці може бути й інший: решту тим часом могли перенумерувати.
  const fills = gone.flatMap((m) => {
    const k = marks.indexOf(m);
    const later = (x) => x.from > m.from || (x.from === m.from && parseInt(x.law, 10) > parseInt(m.law, 10));
    const newer = (x) => (x.gone ? later(x) : x.born?.date >= m.from);
    const beside = (list) => list.slice(0, list.findIndex((x) => x.part && !newer(x)) >>> 0);
    const near = [...beside(marks.slice(k + 1)), ...beside(marks.slice(0, k).reverse())];
    return near.filter((x) => newer(x) && !(x.gone && x.num != null && m.num != null && x.num !== m.num)).map((x) => ({ m, x }));
  });
  const lawOf = (m) => `${m.law}|${m.date}`;
  // Чи враховує номер у примітці by іншу зміну x (виключену чи додану частину): враховує пізніша примітка і номер частини, яку той самий закон
  // додав; частини, виключені одним законом, названо за нумерацією до нього. Інакше — не видно (той самий день, той самий закон, закон x ще не
  // введено в дію): перебираємо обидві можливості для кожної пари законів (pairOf).
  const written = (m) => (m.gone ? m.from : m.date);
  const oneLaw = (by, x) => Boolean(x.law) && by.law === x.law;
  const clear = (by, x) => (oneLaw(by, x) ? by.added || (by.gone && x.gone) : written(by) < x.from || written(by) > x.date);
  const pairOf = (by, x) => `${by.law}|${written(by)}→${x.law}|${x.from}`;
  const sees = (by, x, on) => (clear(by, x) ? (oneLaw(by, x) ? Boolean(by.added) : written(by) > x.date) : on.has(pairOf(by, x)));
  // Виключену частину могли додати вже після старішої примітки (закон, що її виключив, уже її застав).
  const late = gone.flatMap((m) => [...new Set(marks.slice(marks.indexOf(m) + 1).filter((by) => by.num != null && !oneLaw(by, m) && written(by) <= m.from).map(written))]
    .map((after) => ({ m, after })));
  // Номер рядка k на день примітки by (без неї — тепер). on — що вважаємо правдою: закони, які перенумерували решту; виключені частини, на місце
  // яких стала нова; виключені частини, яких під час старіших приміток ще не було (слід такої вставки портал не лишає); step — де розбір помилився на
  // одну частину.
  const numAt = (k, by, { on, order, step }) => {
    let n = step && k >= step.at ? step.by : 0;
    // Чи вже була частина на день примітки.
    const there = (m) => {
      if (!by || by === m || (m.gone && oneLaw(by, m))) return true;
      if (!m.gone) return !m.born || sees(by, m.born, on);
      return sees(by, m, on) || (!late.some((l) => l.m === m && l.after >= written(by) && on.has(l)) && fills.every((f) => f.x !== m || !on.has(f) || sees(by, f.m, on)));
    };
    for (const m of order) {
      if (m === marks[k]) break;
      const filled = fills.some((f) => f.m === m && on.has(f) && there(f.x));
      if (!filled && there(m) && !(m.gone && on.has(lawOf(m)) && (!by || sees(by, m, on)))) n++;
    }
    return n + 1;
  };
  const changes = marks.flatMap((m) => (m.gone ? [[m, m]] : m.born ? [[m, m.born]] : []));
  const pairs = marks.filter((by) => by.num != null).flatMap((by) => changes.filter(([m, x]) => m !== by && !clear(by, x)).map(([, x]) => pairOf(by, x)));
  const maybe = [...new Set([...gone.map(lawOf), ...pairs]), ...fills, ...late];
  // Нова частина на місці виключеної рахується там, де стояла виключена, а не після інших виключених між ними; разом із нею — додані поруч.
  const moveTo = (list, { m, x }) => {
    const [i, j] = [list.indexOf(m), list.indexOf(x)];
    const [from, to] = i < j ? [i + 1, j + 1] : [j, i];
    const between = list.slice(from, to);
    const moved = between.filter((y) => y.part || y === x);
    const rest = between.filter((y) => !moved.includes(y));
    return [...list.slice(0, from), ...(i < j ? [...moved, ...rest] : [...rest, ...moved]), ...list.slice(to)];
  };
  const solve = (steps) => {
    const out = [];
    for (let bits = 0; bits < 2 ** maybe.length; bits++) {
      const on = new Set(maybe.filter((_, i) => bits & (1 << i)));
      const taken = fills.filter((f) => on.has(f)); // одна нова частина — на одному місці, на одному місці — одна
      if (new Set(taken.map((f) => f.x)).size < taken.length || new Set(taken.map((f) => f.m)).size < taken.length) continue;
      const order = taken.reduce(moveTo, marks);
      for (const step of steps) if (marks.every((m, k) => m.num == null || numAt(k, m, { on, order, step }) === m.num)) out.push({ on, order, step });
    }
    return out;
  };
  // Жодна можливість не сумісна — розбір міг злити дві частини в одну (+1) чи поділити одну на дві (−1). «Частина друга» на першому рядку — наостанок.
  const many = maybe.length > 10;
  let fits = many ? [] : solve([null]);
  if (!fits.length && !many) fits = solve(marks.flatMap((m, at) => (at ? [{ at, by: 1 }, ...(m.part ? [{ at, by: -1 }] : [])] : [])));
  if (!fits.length && !many) fits = solve([{ at: 0, by: 1 }]);
  const noParts = (from, to) => !marks.slice(from, to).some((m) => m.part);
  article.partsGone = new Map(); // номер виключеної частини → примітка
  let prev = 0; // номер попередньої частини: двох частин з одним номером не буває
  for (const [k, m] of marks.entries()) {
    if (m.gone) {
      article.partsGone.set(m.num ?? numAt(k, m, fits[0] || { on: new Set(), order: marks }), m.text);
      continue;
    }
    const nums = fits.map((f) => numAt(k, null, f));
    const num = Math.max(prev + 1, ...(fits.length ? nums : [k + 1]));
    if (fits.length && !nums.includes(num)) nums.push(num);
    prev = num;
    if (!fits.length) nums.push(num, k + 2, Math.max(1, k - marks.slice(0, k).filter((x) => x.gone).length)); // примітки суперечать одна одній
    // Злито дві: частина, якої бракує, — у попередній або в наступній (якщо в ній кілька рядків чи попередньої немає).
    const roomy = noParts(0, k) || m.part.items.filter((it) => it.kind !== 'note').length > 1;
    for (const f of fits) if (f.step?.by === 1 && (k < f.step.at ? noParts(k + 1, f.step.at) : roomy && noParts(f.step.at, k))) nums.push(num, numAt(f.step.at, null, f) - 1);
    // Поділено зайве: де саме — примітки не кажуть, тож непевні й попередня частина, і всі після неї.
    const split = fits.filter((f) => f.step?.by === -1);
    if (split.some((f) => k >= f.step.at)) nums.push(num, Math.max(...nums) + 1);
    const before = split.some((f) => k < f.step.at && noParts(k + 1, f.step.at));
    m.part.num = String(num);
    if (before || new Set(nums).size > 1) m.part.partRange = [Math.min(...nums), Math.max(...nums)];
  }
}

// ─── Дерево ────────────────────────────────────────────────────────────────

function makeNode(type, num, rawNum, n, parent, scope) {
  const p = PREFIX[type];
  let eId;
  if (type === 'attachment') eId = `${p}_${num}`;
  else if (isContainer(type) || type === 'article') eId = scope?.eId ? `${scope.eId}__${p}_${num}` : `${p}_${num}`;
  else eId = parent?.eId ? `${parent.eId}__${p}_${num}` : `${p}_${num}`;
  const node = {
    type,
    num: String(num),
    rawNum: rawNum == null ? null : String(rawNum),
    eId,
    heading: null,
    lineStart: n,
    lineEnd: n,
    own: [], // власні рядки норми: перший — вступ / абзац перший
    items: [], // у порядку тексту: {kind:'line'|'heading'|'note'|'child', ...}
    children: [],
    notes: [],
    parent,
  };
  if (parent) {
    parent.children.push(node);
    parent.items.push({ kind: 'child', node });
  }
  return node;
}

/** Примітка порталу для читання: «{Cтаття 29 …}» з латинською літерою — та сама «Стаття». Людині показуємо note.text без змін. */
export const noteText = (note) => cyrillicLook(note?.text ?? '');

/** Рядки підпису в кінці кожної частини документа (перед «ЗАТВЕРДЖЕНО» і в кінці тексту). Зразок грифа — не кінець частини. */
function signatureLines(lines, samples = new Set(), latin = new Map()) {
  const skip = new Set();
  const ends = [];
  lines.forEach((l, i) => {
    if (APPROVED_RE.test(l.text.trim()) && !samples.has(i)) ends.push(i);
  });
  ends.push(lines.length);
  for (const end of ends) {
    const found = [];
    let header = false;
    for (let i = end - 1; i >= 0 && found.length < 12; i--) {
      const l = lines[i];
      const t = l.text.trim();
      if (!t || l.kind === 'meta') continue;
      if (samples.has(i)) break; // зразок у пункті — текст норми, а не підпис
      // Дійшли до «ЗАТВЕРДЖЕНО» — це шапка документа без тексту (типовий договір подано окремим файлом), а не підпис.
      if (APPROVED_RE.test(t) || ANNEX_RE.test(t)) { header = true; break; }
      if (l.kind !== 'text' || ENDS_SENTENCE.test(t) || PARA_RE.test(t) || POINT_RE.test(t) || LETTER_RE.test(t) || latin.has(i)) break;
      found.push(i);
    }
    if (!header) for (const i of found) skip.add(i);
  }
  return skip;
}

/** Наступний рядок норми (не порожній, не примітка про зміни). */
function nextContent(lines, i) {
  for (let j = i + 1; j < lines.length; j++) {
    const t = lines[j].text.trim();
    if (t && lines[j].kind !== 'meta') return lines[j];
  }
  return null;
}

// ─── Зразки оформлення всередині пунктів ───
// Типові інструкції з діловодства (55-2018-п) показують у пунктах, як оформити гриф чи відмітку про додаток:
// «92. … із зазначенням дати … наприклад:» / «ЗАТВЕРДЖЕНО» / «Наказ Міністерства фінансів» / «12 березня 2017 року № 298» /
// «Гриф … візуалізується …» / «93. …». Такий «ЗАТВЕРДЖЕНО» чи «Додаток 5» + «до Правил …» — частина пункту, а не початок
// нового документа: інакше пункти з 93-го потрапляли в безіменний «документ» і «пункт 150 Інструкції» не знаходився.
const EXAMPLE_RE = /(?:^|[\s,(])наприклад\s*:$/iu;
// Зразок грифа називає акт у називному відмінку («Наказ Міністерства фінансів»), справжній гриф акта Кабінету Міністрів — в
// орудному («постановою …»). Але накази міністерств теж мають гриф «ЗАТВЕРДЖЕНО / Наказ Міністерства …» — тому ця ознака
// діє лише разом з іншими (sampleLines).
const NOMINATIVE_ACT_RE = /^(?:Наказ|Постанова|Розпорядження|Рішення|Указ)(?=\s|$)/u;
// Інші грифи («ЗАТВЕРДЖУЮ / Міністр культури / підпис …») документа не починають; після «наприклад:» — теж зразок, а не
// заголовок, що закривав би пункт (інакше решта пункту 37 Типової інструкції з діловодства випадала з нього).
const STAMP_WORD_RE = /^(?:ЗАТВЕРДЖУЮ|ПОГОДЖЕНО|СХВАЛЕНО)$/u;
const ENDS_STOP = /[.;:!?]$/;
// Рядок з реквізитами («12 березня 2017 року № 298», «12.03.2017 № 298») — кінець шапки зразка, а не підзаголовок.
const REQUISITES_RE = /№\s*\S|\d{1,2}\.\d{1,2}\.\d{4}|\d{4}\s*(?:р\.|року)/u;

/** Номер next продовжує нумерацію після last: 92 → 93, а також злитий надрядковий 92 → 921 (= 92¹). */
function continuesNumbering(last, next) {
  const a = normalizeNum(last);
  const b = normalizeNum(next);
  const la = leadingInt(a);
  const lb = leadingInt(b);
  if (la == null || lb == null) return false;
  if (lb === la + 1 || b.startsWith(`${a}-`)) return true;
  const da = String(la);
  const db = String(lb);
  return db.length > da.length && db.startsWith(da) && lb > la + 1;
}

// ─── Абзац посеред переліку ───
const isLetterNum = (raw) => /^\p{L}/u.test(String(raw ?? ''));
// «{Пункт 3 частини другої статті 7 виключено …}», «{Пункти 3 - 5 …}», «{Підпункти 3 і 4 … втратили чинність …}», «{Пункт "а" …}» → номери
// (числа) і літери. «{Пункт 8-1 …}» — надрядковий номер, а не проміжок: такого в переліку не шукаємо.
const EXCLUDED_POINT_NOTE = /^\{\s*(?:під)?пункт(и)?\s+((?:\d[\d-]*|["«„“]?\p{Ll}(?:-\d+)?["»“”]?)(?:\s*(?:,|[-–—]|\s[ійта]{1,2}\s)\s*(?:\d[\d-]*|["«„“]?\p{Ll}(?:-\d+)?["»“”]?))*)\s+(?=\p{L}|§)[^}]*?(?:виключ|(?<!№[^}]*)втрати\p{L}+\s+чинн)/iu;
const letterAt = (c) => LIST_LETTERS.indexOf(cyrillicNum(c).toLowerCase());
function excludedPoints(note) {
  const out = [];
  const m = cyrillicLook(note.trim()).match(EXCLUDED_POINT_NOTE);
  if (!m) return out;
  for (const part of m[2].replace(/["«»„“”]/gu, '').split(/\s*,\s*|\s+(?:і|й|та)\s+/u)) {
    if (/^\p{L}-\d+$/u.test(part) && letterAt(part[0]) >= 0) {
      out.push(part); // «а-1»
      continue;
    }
    const [from, to = from, more] = part.split(/\s*[-–—]\s*/u);
    if (more != null || (to !== from && !m[1])) continue;
    if (/^\d+$/.test(from) && /^\d+$/.test(to)) for (let k = Number(from); k <= Math.min(Number(to), Number(from) + 200); k++) out.push(k);
    else if (letterAt(from) >= 0 && letterAt(to) >= 0) out.push(...LIST_LETTERS.slice(letterAt(from), letterAt(to) + 1));
  }
  return out;
}
/** Чи був номер з примітки (число чи літера) в переліку, останній елемент якого — node: тоді примітка — про новий перелік. */
const alreadyListed = (node, k) => (typeof k === 'number' ? k <= Math.min(...listBases(node).map(leadingInt)) : !continuesList(node, k, new Set()));

// «{Підпункт 73.2.4 пункту 73.2 … виключено}», «{Пункт 8-1 …}» — крапкові й надрядкові номери, яких excludedPoints не бере.
const EXCLUDED_ODD_NOTE = /^\{\s*(?:під)?пункт(и)?\s+(\d[\d.-]*(?:\s*(?:,|[-–—]|\s[ійта]{1,2}\s)\s*\d[\d.-]*)*)\s+(?=\p{L}|§)[^}]*?(?:виключ|(?<!№[^}]*)втрати\p{L}+\s+чинн)/iu;
// Крапковий номер у примітці, теж із маленькою цифрою: «19-1.1.12», «57.1-1.3», «14.1.1-1»; «14.1.5-14.1.7» — два номери (проміжок).
const ODD_NUMS = /(?<first>\d+(?:-\d+)?)(?:\.\d+(?:-(?!\k<first>\.)\d+)?)+|\d+-\d+/gu;
/** Усі виключені за приміткою пункти: числа, літери, «8-1», «73.2.4», «19-1.1.12». */
function gonePoints(note) {
  const m = cyrillicLook(note.trim()).match(EXCLUDED_ODD_NOTE);
  const odd = m ? m[2].match(ODD_NUMS) || [] : [];
  // «{Пункти 3-5 …}» — проміжок, його розгортає excludedPoints; «{Пункти 8-1, 8-2 …}» — надрядкові.
  return [...excludedPoints(note), ...odd.filter((x) => /\./.test(x) || !m[1] || Number(x.split('-')[1]) <= Number(x.split('-')[0]))];
}
/** Найбільший номер абзацу в примітці: «{Абзаци другий і третій пункту 2 …}» → 3; номера немає — 0. */
function lastSubpara(note) {
  const words = note.replace(/^\{\s*/u, '').split(/[\s,]+/);
  let max = 0;
  for (let k = 1; k < words.length;) {
    const r = readNumber(words, k, 'subpara');
    if (!r && !/^[-–—]$|^та$/iu.test(words[k])) break;
    max = Math.max(max, Number(r?.num) || 0);
    k += r?.used || 1;
  }
  return max;
}
const lastSeg = (num) => String(num).slice(String(num).lastIndexOf('.') + 1);
/** Чи стояв би виключений k у тому самому переліку після елемента x: 3 після 2, «в» після «б», 2-1 після 2, 73.2.4 після 73.2.3. */
function goneAfter(x, k) {
  const dotted = /\./.test(k);
  if (Boolean(x.dotted) !== dotted) return false;
  if (!dotted) return isLetterNum(x.rawNum) === isLetterNum(k) && !alreadyListed(x, k);
  const head = (num) => num.slice(0, num.lastIndexOf('.')).replace(/-/g, '');
  if (head(k) !== head(normalizeNum(x.rawNum))) return false;
  const like = (c) => ({ type: x.type, rawNum: lastSeg(normalizeNum(c.rawNum)) });
  const seg = lastSeg(k);
  return !alreadyListed({ ...like(x), parent: { children: x.parent.children.filter((c) => c.dotted).map(like) } }, /-/.test(seg) ? seg : Number(seg));
}

/** Номери, після яких рахуємо далі: сам останній номер переліку або, якщо він — злитий надрядковий («21» після «2»), і його основний. */
function listBases(node) {
  const last = normalizeNum(node.rawNum);
  const bases = [last];
  const siblings = node.parent.children.filter((x) => x.type === node.type).map((x) => normalizeNum(x.rawNum));
  for (let k = siblings.length - 2; k >= 0 && /^\d+$/.test(last); k--) {
    if (/^\d+$/.test(siblings[k]) && siblings[k].length < last.length && last.startsWith(siblings[k])) {
      bases.push(siblings[k]);
      break;
    }
    if (siblings[k].length !== last.length || siblings[k].slice(0, -1) !== last.slice(0, -1)) break;
  }
  return bases;
}

/** Літери між from і to, які в переліках зазвичай є: «а» … «г» → б, в (без «ґ», «є», «і», «ї», «й», «ь», «щ», які часто пропускають). */
export const skippedLetters = (from, to) => [...LIST_LETTERS.slice(LIST_LETTERS.indexOf(normalizeNum(from)[0]) + 1, Math.max(LIST_LETTERS.indexOf(normalizeNum(to)[0]), 0))].filter((x) => !'ґєіїйьщ'.includes(x));

/**
 * Чи продовжує номер raw перелік, останній елемент якого — node: «б» → «в» (літери бувають пропущені), 4 → 5, 54 → 54-1 → 54-2,
 * злиті надрядкові 2 → 21 (= 2¹) → 3; 2 → 4 — лише коли пункт 3 названо в примітках виключеним (excluded).
 */
function continuesList(node, raw, excluded) {
  const last = normalizeNum(node.rawNum);
  const next = normalizeNum(raw);
  if (isLetterNum(last) !== isLetterNum(next)) return false;
  const sup = (s) => Number(s.split('-')[1] ?? 0);
  if (isLetterNum(last)) return LIST_LETTERS.indexOf(next[0]) > LIST_LETTERS.indexOf(last[0]) || (next[0] === last[0] && sup(next) > sup(last));
  return listBases(node).some((base) => {
    const from = leadingInt(base);
    const to = leadingInt(next);
    if (to === from) return sup(next) > sup(base);
    if (to < from) return false;
    if (!/-/.test(next) && next.length > base.length && next.startsWith(base) && to > from + 1) return true;
    for (let k = from + 1; k < to; k++) if (!excluded.has(k)) return false;
    return true;
  });
}

/** «Додаток 2» / «до Порядку …» — початок додатка (форми) без «ЗАТВЕРДЖЕНО». */
function isAnnexStart(lines, i) {
  const l = lines[i];
  return l.kind === 'text' && ANNEX_RE.test(l.text.trim()) && /^до\s+\p{L}/u.test(nextContent(lines, i)?.text.trim() || '');
}
const isDocStart = (lines, i) => APPROVED_RE.test(lines[i].text.trim()) || isAnnexStart(lines, i);
const isNumbered = (t) => PARA_RE.test(t) || POINT_RE.test(t) || LETTER_RE.test(t) || DOTTED_RE.test(t);

/**
 * Рядки зразків оформлення (Set індексів у lines): «ЗАТВЕРДЖЕНО» чи «Додаток N» + «до …» усередині пункту і рядки шапки
 * зразка за ним. Ознаки зразка (досить однієї):
 *  - рядок перед ним закінчується «наприклад:» (так само — гриф «ЗАТВЕРДЖУЮ», «ПОГОДЖЕНО» після «наприклад:»);
 *  - після нього нумерація пунктів продовжує попередню (92 → 93), а не починається з 1;
 *  - після «ЗАТВЕРДЖЕНО» іде акт у називному відмінку («Наказ …»), а нумерація далі не починається з 1.
 * Дві останні — лише всередині пункту, текст якого стоїть просто перед зразком (а не підпис, за яким іде справжній гриф), і
 * коли в шапці немає назви документа великими літерами («ПОРЯДОК», «ОПИС»): справжні накази міністерств мають гриф
 * «ЗАТВЕРДЖЕНО / Наказ Міністерства …», але далі — назва документа і пункти з 1.
 */
function sampleLines(lines) {
  const out = new Set();
  const content = (j) => (lines[j] && !lines[j].quoted && lines[j].kind !== 'meta' ? lines[j].text.trim() : '');
  const prevContent = (i) => {
    for (let j = i - 1; j >= 0; j--) if (content(j)) return j;
    return -1;
  };
  // Назва документа великими літерами в шапці після рядка i (до першого пункту, статті, розділу чи наступного грифа).
  const hasTitle = (i) => {
    let seen = 0;
    for (let j = i + 1; j < lines.length && seen < 12; j++) {
      const t = content(j);
      if (!t) continue;
      if (isDocStart(lines, j) || isNumbered(t) || lines[j].kind === 'article' || lines[j].kind === 'section' || t.length >= 150) return false;
      if (isTitleLine(t)) return true;
      seen++;
    }
    return false;
  };
  // Номер наступного пункту «N.» (до статті чи кінця тексту).
  const nextNumber = (i) => {
    for (let j = i + 1; j < lines.length; j++) {
      const t = content(j);
      if (!t) continue;
      if (lines[j].kind === 'article') return null;
      const m = lines[j].kind === 'text' && t.match(PARA_RE);
      if (m) return m[1];
    }
    return null;
  };
  let lastPoint = null; // номер останнього пункту «N.» у поточному документі
  for (let i = 0; i < lines.length; i++) {
    const t = content(i);
    if (!t || out.has(i)) continue;
    const stamp = !isDocStart(lines, i) && STAMP_WORD_RE.test(t);
    if (!stamp && !isDocStart(lines, i)) {
      const m = lines[i].kind === 'text' && t.match(PARA_RE);
      if (m) lastPoint = m[1];
      continue;
    }
    const prev = prevContent(i);
    const prevText = prev >= 0 ? content(prev) : '';
    let sample = EXAMPLE_RE.test(prevText);
    if (stamp && !sample) continue;
    const afterText = out.has(prev) || ENDS_SENTENCE.test(prevText) || isNumbered(prevText);
    if (!sample && lastPoint != null && afterText && !hasTitle(i)) {
      const next = nextNumber(i);
      const continues = next != null && continuesNumbering(lastPoint, next);
      const restarts = next != null && !continues && leadingInt(normalizeNum(next)) === 1;
      sample = continues || (APPROVED_RE.test(t) && NOMINATIVE_ACT_RE.test(nextContent(lines, i)?.text.trim() || '') && !restarts);
    }
    if (!sample) {
      lastPoint = null; // справжній документ: нумерація своя
      continue;
    }
    out.add(i);
    // Шапка зразка: короткі рядки без кінцевого розділового знака до тексту норми, пункту чи підзаголовка перед пунктом.
    let taken = 0;
    for (let j = i + 1; j < lines.length && taken < 10; j++) {
      const s = content(j);
      if (!s) {
        if (lines[j]?.quoted) break;
        continue;
      }
      if (lines[j].kind !== 'text' || isDocStart(lines, j) || isNumbered(s)) break;
      if (s.length >= 100 || (ENDS_STOP.test(s) && s.length >= 40)) break;
      const nx = nextContent(lines, j);
      const beforePoint = nx && (PARA_RE.test(nx.text.trim()) || nx.kind === 'section' || nx.kind === 'article');
      if (beforePoint && !REQUISITES_RE.test(s)) break; // підзаголовок перед пунктом («Дані про виконання документів»)
      out.add(j);
      taken++;
    }
  }
  return out;
}

// Стаття без назви: «Стаття 19. Правовий порядок в Україні ґрунтується …» — після номера одразу перше речення норми
// (частина перша), а не назва. Так побудовано Конституцію і частину старих законів («Стаття 1. Затвердити Перелік …»).
const UNTITLED_RE = /^(Стаття\s+[^\s.]+\.)\s+(\p{Lu}.*[.:;])$/u;

/**
 * Рядки статей без назви → Map(номер рядка → {label: «Стаття 19.», text: перше речення}). Ознаки: після номера —
 * речення з великої літери, що закінчується крапкою, двокрапкою чи крапкою з комою, і або так побудовано більшість
 * статей акта (не менше трьох, медіанна довжина такого «заголовка» — від 60 знаків: назви бувають і з крапкою, але
 * короткі — «Вимоги до висновку експерта.»), або речення довге (від 100 знаків), чого в назвах не буває.
 */
function untitledArticles(lines) {
  const arts = lines.filter((l) => l.kind === 'article');
  const cand = [];
  for (const l of arts) {
    const t = l.text.trim();
    const m = cyrillicLook(t).match(UNTITLED_RE);
    if (m) cand.push({ n: l.n, label: t.slice(0, m[1].length), text: t.slice(t.length - m[2].length) });
  }
  const lengths = cand.map((c) => c.text.length).sort((a, b) => a - b);
  const median = lengths.length ? lengths[lengths.length >> 1] : 0;
  const whole = cand.length >= 3 && cand.length * 2 >= arts.length && median >= 60;
  return new Map(cand.filter((c) => whole || c.text.length >= 100).map((c) => [c.n, c]));
}

/** Римський номер, набраний українськими «І», «Х» («ІІ», «ІХ»), — латинськими. */
const latinRoman = (num) => num.replace(/І/gu, 'I').replace(/Х/gu, 'X');

/** Слово й номер заголовка: «Розділ II. Назва», «КНИГА ТРЕТЯ» → [рядок, слово, номер, назва] або null. */
function containerParts(line) {
  const t = line.replace(/^\p{L}+/u, cyrillicLook).replace(/^(\p{L}+\s+)([IVXLCDMІХ]+)(?=[.\s]|$)/u, (_, word, num) => word + latinRoman(num));
  const m = t.match(CONTAINER_RE);
  if (m) return m;
  const [, word, tens, unit, title] = t.match(ORD_CONTAINER_RE) || [];
  const n = unit && ordinalValue(unit);
  if (!n || (tens && n > 9)) return null;
  return [t, word, String((tens ? (/^д/iu.test(tens) ? 20 : 30) : 0) + n), title];
}

/**
 * «5. МОН» (рядок i) — пункт, а не заголовок великими літерами («2. ТЕРМІНИ»): нумерацію до чи після нього продовжує пункт, записаний звичайними
 * літерами («4. Держрегулювання», «25. Адміністратор …»), і під ним не починається власна («1. …», «5.1. …»). Не видно — лишається заголовком.
 */
function shortPoint(lines, i) {
  const num = (t) => t.match(PARA_RE)?.[1].split(/\s*[-‐-―]\s*/).map(Number);
  const own = lines[i].text.trim();
  if (!ABBR_ROW_RE.test(own)) return false;
  // 'point' — сусідній пункт звичайними літерами, 'other' — нумерація почалася заново, null — не видно.
  const look = (step) => {
    let [a, b = 0] = num(own);
    for (let j = i + step; j >= 0 && j < lines.length; j += step) {
      const { kind, quoted } = lines[j];
      const t = lines[j].text.trim();
      if (kind === 'meta' || quoted || !t) continue;
      if (kind !== 'text' || isDocStart(lines, j) || ANNEX_RE.test(t)) return null;
      if (step > 0 && t.match(DOTTED_RE)?.[1].startsWith(`${a}.`)) return 'other';
      const n = num(t);
      if (n) {
        const [c, d = 0] = n;
        if ((c - a || d - b) * step <= 0) return 'other';
        if (!isUpperHeading(t)) return 'point';
        [a, b] = [c, d];
      }
      if (isUpperHeading(t) && !ABBR_ROW_RE.test(t)) return null;
    }
    return null;
  };
  const next = look(1);
  const before = look(-1);
  // «1. ЗАГАЛЬНІ …» / «1. …» / «2. …» / «2. ЗАВДАННЯ» / «3. …» — наскрізна нумерація: перед заголовком уже був пункт 2.
  return next !== 'other' && before !== 'other' && (next === 'point' || before === 'point');
}

/** Чи має стаття (від рядка i) нумеровані частини «1.», «2.». */
function articleHasNumberedParts(lines, i) {
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (l.kind === 'article' || l.kind === 'section') return false;
    const t = l.text.trim();
    if (l.kind !== 'text' || !t) continue;
    if (NOTE_RE.test(t)) return false;
    if (APPROVED_RE.test(t)) return false;
    // Стаття з крапковою нумерацією («73.1.») — без частин «1.»: «1.» у тексті пункту — рядок переліку.
    if (isDottedRow(t, lines[i].articleId)) return false;
    if (PARA_RE.test(t)) return true;
  }
  return false;
}

/**
 * Назва затвердженого документа цілком (#175): рядки великими (big) і рядки після них (rest) — «ПОРЯДОК» / «ведення вигаданого реєстру» / «боржників».
 * Рядок, що сам є реченням («Цей Порядок визначає …»), і підзаголовок («ЗАГАЛЬНІ ПОЛОЖЕННЯ», «Вступ») — уже не назва. Рядок з великої літери може бути й
 * продовженням («суб'єктів» / «Національної системи», «Фонду …»), і підзаголовком чи шапкою таблиці («Основні терміни», «Найменування заходу»): за відмінком видно — у
 * назві; ні — не в назві, а more — назва разом із ним: якщо проєкт назвав саме так, це той документ.
 * Показуємо, як і раніше, heading; повна назва — щоб звірити її з названою в проєкті. next — рядок, з якого розбір уже почав текст документа.
 */
function fullTitle(big, rest, next = null) {
  const sub = big.findIndex((t, i) => i > 0 && /^(?:ВСТУП|ПРЕАМБУЛА|ЗАГАЛЬН[ІА] (?:ПОЛОЖЕННЯ|ЧАСТИНА))\s*$/u.test(t.trim()));
  if (sub > 0) return { title: big.slice(0, sub).join(' ') };
  const out = [...big];
  // Одне слово великими — як у heading: «Порядок ведення …».
  const one = big.length === 1 && !/\s/u.test(big[0].trim());
  if (big.length === 1) out[0] = big[0].charAt(0) + big[0].slice(1).toLowerCase();
  for (const [i, t] of [...rest, ...(next ? [next] : [])].entries()) {
    const s = t.trim();
    if (isTitleLine(t) || /^(?:Цей|Ця|Ці|Це)\s/u.test(s)) break;
    if (i === 0 && one) {
      out.push(s);
      continue;
    }
    if (/[.;:]$/u.test(s.replace(/\sрр?\.$/u, '')) || (i > 0 && s.length > 400)) break;
    if (/^[\p{Ll}\d«“„"(–—-]/u.test(s) || /[-,«“„]$/u.test(out.at(-1).trim()) || /^(?:\p{Lu}\p{L}*(?:ої|ого|их|ому|ій|им|ими)|\p{Lu}\p{L}+[ую]|України|Міністерства|Агентства|Служби|Комісії|Інспекції|Адміністрації)(?!\p{L})/u.test(s)) out.push(s);
    else return { title: out.join(' '), more: [...out, s].join(' ') };
  }
  return { title: out.join(' ') };
}

/**
 * Будує дерево структури тексту.
 * bareArticles — номери документів (0 — основний текст, k — k-й затверджений), де «N. …» верхнього рівня — статті без слова «Стаття» (bareDoc).
 * @returns {{root, attachments, lines}} root — основний текст; attachments — затверджені документи.
 */
export function parseStructure(text, { bareArticles = null } = {}) {
  const lines = classifyLines(text);
  const samples = sampleLines(lines);
  const latin = latinListLetters(lines);
  const skip = signatureLines(lines, samples, latin);
  const untitled = untitledArticles(lines);
  const root = makeNode('body', '', null, 1, null, null);
  root.eId = '';
  // extraLines — логічні рядки, яких немає в lines: перше речення статті без назви має номер «рядок + 0.5», щоб
  // номер статті («Стаття 19.») і частина перша були окремими рядками (чернетка змін і звірка працюють за рядками).
  const doc = { root, attachments: [], lines, extraLines: new Map() };
  sources.set(doc, text);

  let scope = root;
  let chain = [root]; // відкриті елементи від scope донизу
  let numberedParts = false;
  let inNote = false;
  let beforeNote = null; // відкриті елементи перед «Примітка. …»: нумерація статті може тривати й після неї (#210)
  let header = null; // заголовок затвердженого документа, що збирається
  let headerLines = []; // ті самі рядки з номерами — для опису без нумерованих пунктів
  let lastNote = null;
  let sinceText = []; // примітки після останнього рядка норми
  const cuts = []; // елементи, після яких є рядок за місцем виключеного пункту (markCut)

  const top = () => chain[chain.length - 1];
  const inArticle = () => chain.some((x) => x.type === 'article');
  // Статті без слова «Стаття» (bareArticles): у самому акті вони закінчуються на підписі, грифі, додатку або там, де нумерація почалася знову.
  let bareSeen = false;
  let bareEnd = false;
  const bareHere = () => bareArticles?.has(scope === root ? 0 : doc.attachments.indexOf(scope) + 1) && !(scope === root && bareEnd);
  // Назва затвердженого документа з рядків шапки («ПОРЯДОК» + продовження). Шапка без тексту норми («ТИПОВИЙ ДОГОВІР» /
  // «{Текст Типового договору з додатками}») — документ подано на порталі окремим файлом: позначаємо noText.
  const closeHeader = (next = null) => {
    const ti = header.findIndex(isTitleLine);
    if (ti >= 0) {
      const comma = /,\s*$/u.test(header[ti]) ? ',' : '';
      const word = header[ti].replace(/,\s*$/u, '');
      const rest = header[ti + 1] && !isTitleLine(header[ti + 1]) ? ` ${header[ti + 1]}` : '';
      scope.heading = `${word.charAt(0)}${word.slice(1).toLowerCase()}${comma}${rest}`;
      scope.nameKey = word.toLowerCase();
      // Назва, набрана великими в кількох рядках («ПОЛІТИКА» / «ДЕРЖАВНОЇ ВЛАСНОСТІ»), — для вибору документа за назвою
      // (pickByTitle); показуємо, як і раніше, heading, а як назву документа, вибраного серед кількох, — її (inDoc у locate).
      let k = ti + 1;
      while (k < header.length && k <= ti + 3 && isTitleLine(header[k])) k++;
      let n = k;
      while (n < header.length && n < ti + 10 && isTitleLine(header[n])) n++;
      const whole = fullTitle(header.slice(ti, n), header.slice(n), next);
      scope.fullTitle = whole.title;
      if (whole.more) scope.titleMore = whole.more;
      if (k > ti + 1) scope.titleText = `${header.slice(ti, k).join(' ')}${header[k] && !isTitleLine(header[k]) ? ` ${header[k]}` : ''}`;
    }
    if (scope.annex != null) {
      const title = `Додаток${scope.annex ? ` ${scope.annex}` : ''} до ${scope.annexTo}`;
      scope.heading = scope.heading ? `${title} (${scope.heading})` : title;
    }
    header = null;
  };
  const closeEmpty = () => {
    if (!header) return;
    const short = header.length <= 8; // лише реквізити й назва, а не текст форми без нумерації
    // «ОПИС» / «Подяки …» / абзаци без номерів до кінця документа: рядки після назви — абзаци самого документа
    // (інакше «абзац третій Опису» не знайти). Так само — довгий документ без нумерованих пунктів (стратегія, концепція
    // суцільним текстом): інакше його текст лишався в «шапці» і не потрапляв ні в пошук, ні в звірку цитат.
    const ti = header.findIndex(isTitleLine);
    const bare = ti >= 0 && scope !== root && !scope.children.length && !scope.own.length;
    const opys = bare && /^ОПИС$/u.test(header[ti]);
    const titleEnd = ti + (header[ti + 1] && !isTitleLine(header[ti + 1]) ? 2 : 1);
    const body = opys ? headerLines.slice(ti + 2) : bare && !short ? headerLines.slice(titleEnd) : [];
    closeHeader();
    for (const l of body) addLine(scope, l);
    if (body.length) return;
    if (short && scope.heading && !scope.children.length && !scope.own.length) scope.noText = true;
  };
  const touch = (n) => {
    for (const x of chain) x.lineEnd = Math.max(x.lineEnd, n);
  };
  const popTo = (pred) => {
    while (chain.length > 1 && !pred(top())) chain.pop();
    return top();
  };
  const open = (type, raw, n, parent) => {
    // Остаточні номери (надрядкові) і eId — після розбору всього тексту, у finalizeNumbers.
    const num = type === 'para' && raw == null ? String(parent.children.filter((c) => c.type === 'para').length + 1) : normalizeNum(raw);
    const node = makeNode(type, num, raw, n, parent, scope);
    chain.push(node);
    touch(n);
    return node;
  };
  const addLine = (node, l) => {
    const t = l.text.trim();
    node.own.push({ n: l.n, text: t });
    node.items.push({ kind: 'line', n: l.n, text: t });
    node.lastText = t;
    for (let x = node.parent; x; x = x.parent) x.lastText = t;
    touch(l.n);
  };
  // Рядок зразка оформлення (sampleLines): текст елемента, але не окремий абзац — у лічбі абзаців зразок належить абзацу перед
  // ним («…, наприклад:»; так рахують і примітки порталу: «{Абзац другий пункту 87 …}» стоїть після другого зразка).
  const addSample = (node, l) => {
    node.items.push({ kind: 'line', n: l.n, text: l.text.trim(), sample: true });
    touch(l.n);
  };

  // ─── Рядок за місцем виключеного пункту (#213) ───
  // «2) …; / {Пункт 3 … виключено} / Абзац. / 4) …»: чий абзац — пункту 2, виключеного пункту 3 чи всієї частини, — з тексту не видно.
  // Позначаємо пункт 2: рядки від cutAt — не його, доки примітка порталу не скаже інакше (sureTo, adoptNamed). Наприкінці розбору вони
  // переходять у вищий елемент (releaseCut), і locate каже «перевірте» (tailLines). Правило одне для статей, крапкових номерів і тексту поза статтями.
  const markCut = (l) => {
    if (!sinceText.length) return false;
    const levels = chain.filter(isListNode); // від старшого до меншого, разом із щойно закритими
    for (let x = top().children[top().children.length - 1]; x && isListNode(x); x = x.children[x.children.length - 1]) levels.push(x);
    let cut = null;
    for (const note of sinceText) {
      const text = noteText(note);
      const gone = gonePoints(text);
      const [owner] = noteOwners(text, 1);
      const type = /^\{\s*підпункт/iu.test(text) ? 'subpoint' : 'point';
      const fits = levels.filter((x) => gone.some((k) => goneAfter(x, k)) && !(x.type !== 'para' && excludedInside(text, x)));
      const x = (owner && fits.find((y) => isNamed(owner, y.parent))) || fits.find((y) => lawType(y) === type) || fits[0];
      if (x && (!cut || levels.indexOf(x) <= levels.indexOf(cut.x))) cut = { x, gone, note: text };
    }
    if (!cut) return false;
    const { x } = cut;
    x.cutGone = [...(x.cutGone || []), ...cut.gone];
    if (x.cutAt == null || x.cutAt < x.sureTo) Object.assign(x, { cutAt: l.n, cutNote: cut.note });
    if (!cuts.includes(x)) cuts.push(x);
    return true;
  };
  const startOf = (it) => it.n ?? it.note?.n ?? it.node.lineStart;
  const releaseCut = (x) => {
    const { parent } = x;
    const mine = (it) => startOf(it) < x.cutAt || startOf(it) <= (x.sureTo ?? 0);
    const path = []; // x і останні вкладені: рядок міг дістатися й найменшому
    for (let y = x; y; y = y.children.findLast((c) => c.type !== 'note' && mine({ node: c }))) path.unshift(y);
    const rows = path.flatMap((y) => y.items.filter((it) => !mine(it)));
    // Рядок, що одразу дістався вищому елементу («б) … . / {Підпункт "в" … виключено} / Абзац.» під 266.7.1), — з тим самим сумнівом.
    for (const it of parent.items.slice(parent.items.findIndex((z) => z.node === x) + 1)) {
      if (it.kind === 'child') break;
      if (it.kind === 'line' && !mine(it) && !x.parentRows?.has(it.n)) it.cutFrom ??= x;
    }
    if (!rows.some((it) => it.kind === 'line')) return;
    // Перелік усередині x триває після рядка («2) …: / а) …; / {Пункт 3 …} / Абзац. / б) …») — рядок усередині x.
    for (const y of path) {
      const next = y.children.find((c) => !mine({ node: c }) && c.type !== 'note');
      const prev = y.children.findLast((c) => mine({ node: c }) && c.type !== 'note');
      if (next && (next.dotted || (prev?.rawNum != null && next.rawNum != null && continuesList(prev, next.rawNum, new Set(y.notes.flatMap((z) => excludedPoints(noteText(z)))))))) return;
    }
    for (const y of path) {
      y.items = y.items.filter(mine);
      y.own = y.own.filter(mine);
      y.notes = y.notes.filter((z) => mine({ note: z }));
      y.children = y.children.filter((c) => mine({ node: c }));
      y.lineEnd = Math.max(y.lineStart, ...y.items.map((it) => (it.kind === 'child' ? it.node.lineEnd : startOf(it))));
    }
    parent.items.splice(parent.items.findIndex((it) => it.node === x) + 1, 0, ...rows);
    for (const it of rows) {
      if (!x.parentRows?.has(it.n)) it.cutFrom = x; // інакше примітка порталу сама називає вищий елемент
      if (it.kind === 'note') parent.notes.push(it.note);
      else if (it.kind === 'child') Object.assign(it.node, { parent, cutFrom: x });
      // У статті, розділі й документі абзаців, які стоять поза їхніми пунктами, не рахуємо: рядок лише лишається в тексті.
      else if (!it.sample && ['para', 'point', 'subpoint', 'item'].includes(parent.type)) parent.own.push({ n: it.n, text: it.text });
    }
    parent.children.splice(parent.children.indexOf(x) + 1, 0, ...rows.filter((it) => it.kind === 'child').map((it) => it.node));
    parent.own.sort((a, b) => a.n - b.n);
    parent.notes.sort((a, b) => a.n - b.n);
  };

  // Літери parent, які можуть бути старшим переліком щодо останнього числа. Літера під попереднім числом («1) …: / а) … . / Абзац. / б) …; / 2) …»:
  // «б)» продовжує «а)» під «1)», а «2)» — «1)») розбором стоїть поруч із ним, але старшою не є. Так само «1) … . / Абзац: / а) …; / 2) …».
  const olderLetters = (parent) => {
    const kids = parent.children.filter((x) => x.rawNum != null);
    const notes = (x) => [...x.notes, ...x.children.flatMap(notes)];
    const excluded = new Set(notes(parent).flatMap((x) => excludedPoints(x.text)));
    const out = [];
    let under = null; // остання літера під попереднім числом
    for (const [i, x] of kids.entries()) {
      const inner = x.children[x.children.length - 1];
      const letter = inner?.rawNum != null && isLetterNum(inner.rawNum) ? inner : null;
      if (!isLetterNum(x.rawNum)) under = letter;
      else {
        const number = kids.slice(0, i).findLast((y) => !isLetterNum(y.rawNum));
        const next = kids.slice(i).find((y) => !isLetterNum(y.rawNum));
        const mine = under ? continuesList(under, x.rawNum, excluded) : normalizeNum(x.rawNum) === 'а';
        if (mine && number && next && continuesList(number, next.rawNum, excluded)) under = letter || x;
        else out.push(x, ...(letter ? [letter] : []));
      }
    }
    return out;
  };

  // Рядки між пунктами «4)» і «5)» однієї частини («4) підставу …; / У разі … / У разі … / 5) вимоги …») — абзаци пункту 4,
  // а не частини: перелік триває. Переносимо їх у попередній пункт, коли новий пункт іде за ним по порядку. Так само
  // з підпунктами в порядку чи положенні («16) … ст. 4493). / Невід'ємною частиною … / - вид … / 17) …»).
  const adoptBetween = (parent, raw) => {
    const prev = parent.children[parent.children.length - 1];
    if (!prev || !['point', 'subpoint', 'item'].includes(prev.type) || prev.rawNum == null || prev.dotted) return;
    // «5) … . / Абзац. / {Підпункт 6 … виключено} / 7) …», «5) … . / Абзац. / 5-1) …» — перелік теж триває. Рядки після «{Підпункт 6 … виключено}»
    // не беремо (markCut).
    const excluded = new Set([...prev.notes, ...parent.notes].flatMap((x) => excludedPoints(x.text)));
    // «1) …: / а) …; / б) … . / Абзац. / в) …»: рядок — абзац останньої літери під «1)», а не самого «1)».
    const last = prev.children[prev.children.length - 1];
    const node = isLetterNum(raw) && last && isLetterNum(last.rawNum) && continuesList(last, raw, excluded) ? last : prev;
    // «а) …; / б) …: / 1) …: / а) …; / б) … . / Абзац. / в) …»: «в)» продовжує і вкладений перелік, і старший — чий абзац, не видно.
    if (node !== prev && (isLetterNum(prev.rawNum) ? continuesList(prev, raw, excluded) : olderLetters(parent).some((x) => continuesList(x, raw, excluded)))) return;
    if (node !== prev && parent.type === 'point' && letterRestarts(parent, node)) return;
    if (!continuesList(node, raw, excluded) || (isLetterNum(raw) && skippedLetters(node.rawNum, raw).some((x) => !excluded.has(x)))) return;
    moveTail(parent, node, Math.min(prev.cutAt ?? Infinity, node.cutAt ?? Infinity));
  };
  // Рядки parent після його останнього елемента (до рядка to) — абзаци prev: цього елемента або останнього вкладеного в ньому.
  const moveTail = (parent, prev, to = Infinity) => {
    const at = parent.items.findIndex((it) => it.kind === 'child' && it.node === parent.children[parent.children.length - 1]);
    const tail = parent.items.slice(at + 1).filter((it) => startOf(it) < to);
    if (at < 0 || !tail.length || tail.some((it) => it.kind !== 'line' && it.kind !== 'note') || !tail.some((it) => it.kind === 'line')) return false;
    const moved = new Set(tail.filter((it) => it.kind === 'line').map((it) => it.n));
    parent.items.splice(at + 1, tail.length);
    prev.lastText = tail.findLast((it) => it.kind === 'line').text;
    parent.own = parent.own.filter((x) => !moved.has(x.n));
    const notes = new Set(tail.filter((it) => it.kind === 'note').map((it) => it.note));
    parent.notes = parent.notes.filter((x) => !notes.has(x));
    for (const it of tail) {
      prev.items.push(it);
      if (it.kind === 'line') {
        if (!it.sample) prev.own.push({ n: it.n, text: it.text }); // зразок оформлення — не абзац
      } else prev.notes.push(it.note);
      prev.lineEnd = Math.max(prev.lineEnd, it.n ?? it.note?.n ?? prev.lineEnd);
    }
    return true;
  };

  // «5) … . / Абзац. / {Підпункт 5 пункту 20 доповнено абзацом …}», «{Абзац другий підпункту 5 …}»: чий це абзац, каже сама примітка порталу (#209).
  const adoptNamed = (note) => {
    const text = noteText(note);
    const m = text.match(/^\{\s*(?:(Абзац\p{L}*)\s|(?:Під)?пункт\s)/iu);
    if (!m || /виключен|втрати/iu.test(text) || (!m[1] && !/^[^№]*?\sдоповнено\s+(?:\S+\s+)?абзац/iu.test(text))) return;
    const steps = noteOwners(text).reverse();
    // Рядок за місцем виключеного (#213) — справді абзац названого y: межу зсуваємо в y і в усіх, хто його містить. Примітка називає абзац, що
    // стоїть раніше («{Абзац другий пункту 2 …}» після третього рядка), — чиї решта рядків, не видно.
    const last = m[1] ? lastSubpara(text) : 0;
    const sure = (y) => {
      if (last && last < y.own.length) return;
      for (let x = y; x; x = x.parent) if (x.cutAt != null) x.sureTo = note.n;
    };
    // «{Абзац четвертий підпункту 266.7.1 …}»: рядок просто перед приміткою — вищого елемента. Лише відкритого: в іншій статті теж є «пункт 2».
    for (const x of cuts) if (m[1] && (x.parent === top() || chain.includes(x.parent)) && namesNode(steps, x.parent)) (x.parentRows ??= new Set()).add(lastRow);
    for (const x of chain) {
      if (!namesNode(steps, x)) continue;
      sure(x);
      // Названо пункт 20, а рядок стоїть у його підпункті 2: залишком виключеного він не є, але й підпункту не названо.
      const c = x.sureTo === note.n ? x.children.findLast(isListNode) : null;
      if (c?.items.some((it) => startOf(it) >= x.cutAt && it.kind === 'line') && !namesNode(steps, c)) {
        if (!(c.cutAt < x.cutAt)) Object.assign(c, { cutAt: x.cutAt, cutNote: x.cutNote, cutGone: x.cutGone }); // власна, раніша межа підпункту важливіша
        (c.parentRows ??= new Set()).add(lastRow);
        if (!cuts.includes(c)) cuts.push(c);
      }
    }
    const parent = top();
    const path = [];
    for (let x = parent.children[parent.children.length - 1]; x && ['point', 'subpoint', 'item'].includes(x.type) && x.rawNum != null && !x.dotted; x = x.children[x.children.length - 1]) {
      path.push(x);
      if (namesNode(steps, x)) {
        // «…;» — перелік у ньому триває.
        const moved = moveTail(parent, x);
        if (moved) sure(x);
        if (moved && ENDS_LIST.test(x.lastText)) chain.push(...path);
        return;
      }
      // Після вкладеного елемента вже є рядки вищого — межі між ними не видно.
      if (x.items.slice(x.items.findIndex((it) => it.kind === 'child' && it.node === x.children[x.children.length - 1]) + 1).some((it) => it.kind === 'line')) return;
    }
  };

  /**
   * «Примітка. …» посеред статті: чиї «4. …», «9) …» після неї (#210). 'article' — продовжують нумерацію статті; 'note' — власний перелік
   * примітки («Примітка. 1. … / 2. …»); 'unsure' — і те, й те можливе (частина 1, «Примітка. 1. …», «2. …») або номер пропущено.
   */
  const rowAfterNote = (note, type, raw) => {
    const part = note.parent.children.findLast((x) => x.type === 'para');
    const last = part?.children[part.children.length - 1];
    const prev = type === 'para' ? part : last?.type === 'point' ? last : null;
    // «{Частину третю … виключено}» після «2) …» розбір чіпляє до останнього пункту частини.
    const under = (x) => (x ? [...x.notes, ...under(x.children[x.children.length - 1])] : []);
    const notes = type === 'para' ? [...note.parent.notes, ...under(part), ...note.notes] : [note.parent, part, prev, note].flatMap((x) => x?.notes || []);
    const gone = new Set(notes.flatMap((x) => (type === 'para' ? excludedParts(noteText(x)) : excludedPoints(noteText(x)))));
    const more = prev?.rawNum != null && continuesList(prev, raw, gone);
    // «Примітка. 1. … / {Пункт 2 примітки … виключено} / 3. …»: «2.» у примітці портал зве пунктом.
    const goneHere = new Set([...gone, ...note.notes.flatMap((x) => excludedPoints(noteText(x)))]);
    const mine = note.list[type] == null ? raw === '1' : continuesList({ type, rawNum: note.list[type], parent: { children: [] } }, raw, goneHere);
    const doubt = note.unsureRows.some((x) => x.type === type);
    if (more && !mine && !doubt) return 'article';
    // «{Частину третю … виключено}», «Примітка. 1. … / 2. … / 3. …»: частини 3 немає, тож «3.» і далі — перелік примітки.
    if (mine && gone.has(leadingInt(raw))) note.ownList[type] = true;
    if (mine) return (more || doubt) && !note.ownList[type] ? 'unsure' : 'note';
    return note.list[type] == null && prev?.rawNum != null && leadingInt(raw) > leadingInt(prev.rawNum) ? 'unsure' : 'note';
  };

  // «а) …: / 1) …: / а) …»: відкриті підпункт «1)» літерного пункту частини (sub) і літера під ним (item).
  const nestedIn = () => {
    const sub = chain.find((x) => x.type === 'subpoint' && !isLetterNum(x.rawNum) && isLetterNum(x.parent.rawNum) && x.parent.parent?.type === 'para');
    return { sub, item: sub && chain.find((x) => x.type === 'item' && x.parent === sub) };
  };

  // «а) …: / 1) …: / а) …; / б) …»: «б)» — далі в перелік під «1)» ('inner') чи новий пункт частини ('outer')? «б) …:» і одразу «1) …» — новий
  // пункт; далі «2)» чи ще одна «б)» — перелік під «1)» триває. Доказ — лише в межах цих переліків: «2. …», «а)» чи інший номер починають
  // нове. Доказу немає — 'unsure': locate не каже ні «є», ні «немає».
  const nestedLetter = (i, raw, item, sub) => {
    // item немає — «1) …:» щойно відкрито, а перша літера не «а)»: попередні (чи «б)» старшого переліку) могли виключити.
    const nested = !item || continuesList(item, raw, new Set());
    if (!continuesList(sub.parent, raw, new Set())) return nested ? 'inner' : 'unsure';
    if (!nested) return 'outer';
    let near = true; // рядок одразу після «б)» (примітки не рахуємо)
    let plain = false; // був рядок без номера
    let opens = OPENS_LIST.test(lines[i].text.trim()); // попередній рядок — «…:»: перелік після нього може бути його власним
    let broken = false; // виключено пункт, який тут уже був («{Підпункт 1 …}» після «1)»), чи після рядка без номера: може бути новий перелік
    for (let j = i + 1; j < lines.length && ['text', 'meta'].includes(lines[j].kind); j++) {
      const lead = lines[j].kind === 'meta' ? splitLeadNotes(lines[j].text) : null;
      const t = lead ? lead.text : lines[j].kind === 'text' ? lines[j].text.trim() : '';
      const gone = lines[j].kind === 'meta' ? excludedPoints(lines[j].text) : [];
      if (gone.some((k) => plain || alreadyListed(typeof k === 'number' ? sub : item ?? sub.parent, k))) broken = true;
      if (!t || lines[j].quoted) continue;
      if (NOTE_RE.test(t) || (numberedParts && PARA_RE.test(t))) break;
      const num = t.match(POINT_RE)?.[1];
      if (num === '1' && near && opens) return 'outer';
      // «б) …: / {Підпункт 1 … виключено} / 2) …»: «2)» може бути і під «б)» (чи під «в) …:» після неї).
      if (num) return Number(num) === Number(sub.rawNum) + 1 && !opens && !broken ? 'inner' : 'unsure';
      const letter = latin.get(j) || t.match(LETTER_RE)?.[1];
      if (letter === raw) return opens || broken ? 'unsure' : 'inner';
      if (letter === 'а') break;
      if (!letter) plain = true;
      near = false;
      opens = OPENS_LIST.test(t);
    }
    return 'unsure';
  };

  // Поза статтями: чия літера raw після відкритого підпункту sub («а)» чи «1)») з літерою item під ним (#187): 'inner' — перелік усередині sub,
  // 'outer' — наступний підпункт пункту. «б) міряє: / а) …» — вкладений перелік; «а) …: / 1) …; / 2) …; / б) …» — «б)» іде за «а)». Літера
  // продовжує обидва переліки («б) …: / а) …; / б) …; / в) …») — дивимося вперед; доказу немає — 'unsure': locate не каже ні «є», ні «немає».
  const letterPlace = (i, sub, item, raw) => {
    const own = isLetterNum(sub.rawNum);
    // Старша літера — остання літера пункту, під якою числа йдуть від «1)» (чи перші виключено): «г) … / 12) … / 16) …: / а) …» — числа не її, переліку «г)» розбір не впізнав.
    const kids = sub.parent.children;
    const senior = own ? sub : olderLetters(sub.parent).findLast((x) => x.parent === sub.parent);
    const first = senior && kids.slice(kids.indexOf(senior) + 1).find((x) => !isLetterNum(x.rawNum));
    const older = Boolean(senior) && continuesList(senior, raw, new Set()) && (own || listStarts(first, [...sub.parent.notes, ...senior.notes]));
    if (!item) {
      if (raw === 'а') return own && !/:$/.test(sub.lastText || '') ? 'outer' : 'inner';
      // «1) …: / {Підпункт "а" підпункту 1 … виключено} / б) …» — перелік під «1)», якщо примітка не називає самого пункту.
      const gone = sub.notes.filter((x) => excludedPoints(noteText(x)).some(isLetterNum));
      return own || (older && gone.every((x) => letterOf(x, sub.parent))) ? 'outer' : 'inner';
    }
    if (!continuesList(item, raw, new Set())) return own || older ? 'outer' : 'inner';
    if (!older) return 'inner';
    // Як у nestedLetter: рядок «…:» перед другою «в)» чи виключена літера, яка тут уже була, — може бути новий перелік.
    const opensList = (t) => OPENS_LIST.test(t.replace(/\s*\{[^{}]*\}$/, '')); // «б) сірі; {Підпункт "б" … із змінами}» — не відкритий перелік
    let opens = opensList(lines[i].text.trim());
    let broken = false;
    for (let j = i + 1; j < lines.length && ['text', 'meta'].includes(lines[j].kind) && !isDocStart(lines, j); j++) {
      const lead = lines[j].kind === 'meta' ? splitLeadNotes(lines[j].text) : null;
      const t = lead ? lead.text : lines[j].kind === 'text' ? lines[j].text.trim() : '';
      const gone = lines[j].kind === 'meta' ? excludedPoints(lines[j].text) : [];
      // «б) холодні; / {Підпункт "б" пункту 9 виключено …}» — «б)» самого пункту немає, отже ця — вкладена.
      if (gone.includes(raw) && letterOf({ text: lines[j].text }, sub.parent)) return 'inner';
      if (gone.some((k) => (typeof k === 'string' ? alreadyListed({ rawNum: raw }, k) : !own && alreadyListed(sub, k)))) broken = true;
      if (!t || lines[j].quoted) continue;
      const letter = latin.get(j) || t.match(LETTER_RE)?.[1];
      const num = t.match(POINT_RE)?.[1];
      // «в)» є ще раз; «1) …: / в) … / 2) …»; «в) …; / б) …», де «б)» продовжує старший перелік.
      const back = letter && letter !== 'а' && alreadyListed({ rawNum: raw }, letter) && continuesList(senior, letter, new Set());
      if (back || (num && !own && Number(num) === Number(sub.rawNum) + 1)) return opens || broken ? 'unsure' : 'inner';
      if (num || letter === 'а' || PARA_RE.test(t)) break;
      opens = opensList(t);
    }
    return 'unsure';
  };
  // Перелік чисел починається з first: це «1)» або все до нього виключено за примітками.
  const listStarts = (first, notes) => {
    const gone = new Set(notes.flatMap((x) => excludedPoints(noteText(x))));
    return Boolean(first) && Array.from({ length: leadingInt(first.rawNum) - 1 }, (_, k) => k + 1).every((k) => gone.has(k));
  };
  // «{Підпункт "а" пункту 4 виключено …}» — літера самого пункту point.
  const letterOf = (note, point) => namesNode(noteOwners(noteText(note)).slice(1).reverse(), point);
  // Після літери last (під «1)») виключено літеру самого пункту або ту, що під «1)» уже була: далі — новий перелік пункту.
  const letterRestarts = (point, last) => [...point.notes, ...last.parent.notes, ...last.notes].some((x) => x.n > last.lineStart
    && excludedPoints(noteText(x)).some((k) => isLetterNum(k) && (alreadyListed(last, k) || letterOf(x, point))));

  // Поза статтями: «2) …: / а) … . / Абзац. / б) …» — абзац закрив «2)», але «б)» продовжує «а)» саме під ним (#187): відкриваємо «2)» знову.
  // Лише коли абзаци вже стали абзацами «а)» (adoptBetween) і жодна старша літера пункту на «б)» не претендує.
  const numberedOwner = (parent, raw) => {
    const sub = parent.children[parent.children.length - 1];
    const last = sub?.children[sub.children.length - 1];
    if (parent.type !== 'point' || sub?.type !== 'subpoint' || sub.dotted || sub.rawNum == null || isLetterNum(sub.rawNum) || !last || !isLetterNum(last.rawNum)) return parent;
    if (parent.items[parent.items.length - 1].node !== sub) return parent;
    const excluded = new Set([...parent.notes, ...sub.notes, ...last.notes].flatMap((x) => excludedPoints(noteText(x))));
    if (!continuesList(last, raw, excluded) || skippedLetters(last.rawNum, raw).some((x) => !excluded.has(x))) return parent;
    if (letterRestarts(parent, last) || olderLetters(parent).some((x) => continuesList(x, raw, excluded))) return parent;
    chain.push(sub);
    return sub;
  };

  // «III. …:» / «1) …: / а) …; / б) …. / 2) …» (parenPoints): чиє число raw — 'outer' (наступний пункт розділу, хоч би що було відкрито під «1)»)
  // чи 'inner' (підпункт останнього пункту: «1)» під ним або номер, що продовжує лише перелік чисел під ним). Продовжує обидва — дивимося вперед:
  // той самий номер є ще раз до нового переліку — цей рядок вкладений, інакше — 'unsure' (крапка перед ним нічого не доводить: підпункт могли
  // дописати). Виключені номери рахуємо в обох переліках: чия примітка, не розбираємо.
  const parenPlace = (raw, i) => {
    const host = chain.findLast((x) => x.parenPoints);
    if (!host) return null;
    const point = host.children.findLast((x) => x.type === 'point');
    if (!point) return 'outer';
    const listed = point.children.findLast((x) => x.rawNum != null);
    const last = listed && !isLetterNum(listed.rawNum) ? listed : null; // «б)» після «1)», «2)» закінчує перелік чисел
    // «1) …: / {Підпункт 1 пункту 1 … виключено} / 2) …» — «2)» може бути вкладеним, хоч чисел під «1)» ще немає.
    const notes = (x) => [...x.notes, ...x.children.flatMap(notes)];
    const goneFirst = () => {
      const gone = new Set(notes(point).flatMap((x) => excludedPoints(noteText(x))));
      return Array.from({ length: leadingInt(raw) - 1 }, (_, k) => k + 1).every((k) => gone.has(k));
    };
    if (raw !== '1' && !last && !goneFirst()) return 'outer';
    const excluded = new Set(notes(host).flatMap((x) => excludedPoints(noteText(x))));
    const place = () => {
      if (raw === '1') return chain.includes(point) ? 'inner' : 'unsure';
      const inner = !last || continuesList(last, raw, excluded);
      const outer = continuesList(point, raw, excluded);
      if (!inner || !outer) return inner ? 'inner' : outer ? 'outer' : 'unsure';
      let broken = false; // виключено номер, який тут уже був: далі може бути новий перелік без «1)»
      for (let j = i + 1; j < lines.length && ['text', 'meta'].includes(lines[j].kind) && !isDocStart(lines, j); j++) {
        if (lines[j].kind === 'meta' && excludedPoints(lines[j].text).some((k) => typeof k === 'number' && k <= leadingInt(raw))) broken = true;
        const text = lines[j].kind === 'meta' ? splitLeadNotes(lines[j].text)?.text : lines[j].text; // «{Дію … зупинено} 1) млини;»
        const num = lines[j].quoted ? null : text?.trim().match(POINT_RE)?.[1];
        if (num === raw) return broken ? 'unsure' : 'inner';
        if (num === '1') break;
      }
      return 'unsure';
    };
    const res = place();
    // Пункт уже закрито, а рядок може бути його — відкриваємо знову.
    if (res !== 'outer' && !chain.includes(point)) {
      popTo((x) => x === host);
      chain.push(point);
    }
    return res;
  };

  // ─── Абзац посеред переліку ───
  // «2) … . / Дія абзацу першого цього пункту не поширюється … . / 3) …»: рядок без номера належить пункту 2, а не починає нову
  // частину, коли перелік після нього триває. Дивимося вперед (рядок i ще не розібрано): перший номер, що продовжує відкритий пункт чи
  // підпункт, — і рядок його. «1)» чи «а)» починає новий перелік: рівень з такою самою нумерацією (і глибші) вже закрито, а
  // старший може тривати («21) … . / Підставою є: / а) …; / б) … . / 22) …» — абзац і «а)», «б)» належать пункту 21).
  const listOwner = (i) => {
    let levels = chain.filter((x) => ['point', 'subpoint', 'item'].includes(x.type) && !x.dotted && x.rawNum != null).reverse();
    const excluded = new Set(levels.flatMap((x) => x.cutGone || []));
    const readNote = (text) => {
      for (const k of excludedPoints(text)) {
        // Виключено пункт з номером (літерою), який у цьому переліку вже був, — це примітка про новий перелік («{Пункт 1 частини третьої …}»).
        const at = levels.findIndex((x) => isLetterNum(x.rawNum) === (typeof k === 'string'));
        if (at >= 0 && alreadyListed(levels[at], k)) levels = levels.slice(at + 1).filter((x) => isLetterNum(x.rawNum) !== (typeof k === 'string') || !alreadyListed(x, k));
        else excluded.add(k);
      }
    };
    // «2) … / {Пункт 3 … виключено} / Абзац … / 4) …»: примітка стоїть перед самим абзацом.
    for (let j = i - 1; j >= 0 && lines[j].kind === 'meta' && !splitLeadNotes(lines[j].text); j--) readNote(lines[j].text);
    for (let j = i + 1; j < lines.length && levels.length; j++) {
      const l = lines[j];
      const lead = l.kind === 'meta' ? splitLeadNotes(l.text) : null;
      if (l.kind === 'meta') {
        readNote(l.text);
        if (!lead) continue;
      }
      const kind = lead ? lead.kind : l.kind;
      const t = lead ? lead.text : l.text.trim();
      if (!t || (!lead && (l.quoted || samples.has(j) || skip.has(j)))) continue;
      if (kind !== 'text' || isDocStart(lines, j) || NOTE_RE.test(t) || isUpperHeading(t) || isDottedRow(t, chain.find((x) => x.type === 'article')?.rawNum) || (numberedParts && PARA_RE.test(t))) return null;
      const raw = t.match(POINT_RE)?.[1] ?? (latin.get(j) || t.match(LETTER_RE)?.[1]);
      if (raw == null) continue;
      const at = levels.findIndex((x) => isLetterNum(x.rawNum) === isLetterNum(raw));
      if (at < 0) continue; // перелік усередині самого абзацу
      if (continuesList(levels[at], raw, excluded)) {
        // «а) …: / 1) …: / а) … . / Абзац. / б) …»: чи «б)» — підпункт (і абзац — того «а)»), чи вже пункт, скаже nestedLetter.
        const { sub, item } = nestedIn();
        if (item && levels[at] === item && nestedLetter(j, raw, item, sub) !== 'inner') item.unsure = item.unsureTail = true;
        return levels[at];
      }
      // «а) …: / 1) …: / а) …; / б) …; / Абзац: / б) …»: «б)» продовжує не найближчий перелік, а старший.
      const older = levels.slice(at + 1).find((x) => isLetterNum(x.rawNum) === isLetterNum(raw) && continuesList(x, raw, excluded));
      if (raw !== '1' && raw !== 'а') return older ?? null;
      // «а)» після «а) …: / 1) …: / а) …; / б) … .» — новий перелік: жоден із попередніх літерних уже не продовжуємо.
      levels = levels.slice(at + 1).filter((x) => raw !== 'а' || !isLetterNum(x.rawNum));
    }
    return null;
  };

  // «Національної поліції - …; / Державного бюро розслідувань - …;» — рядок переліку з великої літери: попередній закінчився на «;», а цей теж не останній
  // або в переліку вже були рядки з великої. Інакше «;» могла лишитися від виключеного останнього рядка, а це — нова частина.
  const listItem = (para, t, i) => {
    if (!/[;,]$/.test(para.lastText || '')) return false;
    // «"найкращі" означає …», «0,56 долара США за …», «30 відсотків суми …» — і останній рядок такого переліку: з цього речення не починають.
    if (/[;,]$/.test(t) || /^(?:["«“„]\p{Ll}|\d+(?:,\d+)?\s+\p{Ll})/u.test(t)) return true;
    for (let j = i - 1; j >= 0 && lines[j].kind === 'meta'; j--) if (/виключен|втрати/iu.test(lines[j].text)) return false;
    return para.own.slice(1).some((x) => /^\p{Lu}/u.test(x.text));
  };

  // ─── Крапкова нумерація ───
  // «73.3.1.» у статті 73: перша частина номера — номер статті; батько — відкритий крапковий елемент, номер якого є
  // початком цього («73.3»). Поза статтями («97.1.» у розділі «Перехідні положення», «1.1.» у наказі) — лише під пунктом,
  // номер якого є початком («97.», «1.»): інакше рядок з датою чи числом на початку став би елементом.
  // Вид за глибиною: у статті «73.1» — пункт, «73.3.1» — підпункт, глибше — теж підпункт (item); під пунктом «97.» — підпункт.
  const deepestDotted = () => {
    for (let k = chain.length - 1; k >= 0; k--) if (chain[k].dotted) return chain[k];
    return null;
  };
  const childType = (p) => (p.type === 'article' ? 'point' : p.type === 'point' ? 'subpoint' : 'item');
  const prefixOf = (num) => num.slice(0, num.lastIndexOf('.'));
  // → {parent, viaPrefix} або null. viaPrefix — початок номера взято з номера батька (його й оновлюємо, коли номер батька
  // відновлено: «191.1» у статті 19¹). Інакше номер місцевий: «16¹. …» / «1.1. Платниками збору є:» / «1.2. …» у
  // «Перехідних положеннях» — підпункти 1.1, 1.2 пункту 16¹.
  const dottedParent = (num) => {
    const article = chain.find((x) => x.type === 'article');
    if (article && num.split('.')[0] !== String(article.rawNum)) return null;
    for (let k = chain.length - 1; k >= 0; k--) {
      const x = chain[k];
      if (x === article || x === scope || isContainer(x.type)) break;
      const own = x.dotted || (!article && (x.type === 'point' || x.type === 'subpoint'));
      if (own && x.rawNum != null && num.startsWith(`${normalizeNum(x.rawNum)}.`)) return { parent: x, viaPrefix: true };
    }
    if (article) return { parent: article, viaPrefix: num.split('.').length === 2 };
    if (num.split('.')[0].includes('-')) return null; // «2-3.1 відсотка»: місцевий номер починається з числа без маленької цифри
    const dot = deepestDotted();
    if (dot && !dot.viaPrefix && prefixOf(dot.rawNum) === prefixOf(num)) return { parent: dot.parent, viaPrefix: false };
    const point = chain.slice().reverse().find((x) => x.type === 'point' && !x.dotted);
    if (point && num.split('.').length === 2 && /\.1$/.test(num)) return { parent: point, viaPrefix: false };
    return null;
  };
  // «57.1-1.2.» — підпункт 57.1¹.2, лише коли відкрито пункт 57.1¹: «5.3-5.5.» — проміжок. Так само остання частина: «3.5-7» може бути проміжком 5–7,
  // тож маленька цифра, більша за сам номер, — лише після сусіда з меншою («14.1.4-4.», далі «14.1.4-5.»). Перша — номер статті чи пункту (dottedParent).
  const supFits = (num) => {
    const parts = num.split('.');
    const isOpen = (n) => chain.some((x) => x.dotted && normalizeNum(x.rawNum) === n);
    if (parts.slice(1, -1).some((p, k) => p.includes('-') && !isOpen(parts.slice(0, k + 2).join('.')))) return false;
    const [base, sup] = parts.at(-1).split('-').map(Number);
    const before = `${prefixOf(num)}.${base}-`;
    return sup == null || sup <= base || [...chain, ...chain.flatMap((x) => x.children.slice(-1))].some((x) => x.dotted && normalizeNum(x.rawNum).startsWith(before));
  };
  const openDotted = (raw, l) => {
    const num = normalizeNum(raw);
    const r = supFits(num) ? dottedParent(num) : null;
    if (!r) return false;
    const { parent } = r;
    popTo((x) => x === parent);
    const node = open(childType(parent), num, l.n, parent);
    node.dotted = true;
    node.viaPrefix = r.viaPrefix;
    addLine(node, l);
    inNote = false;
    return true;
  };
  // «1)», «а)» усередині крапкового елемента — його підпункти: «підпункт 9 підпункту 73.3.1», «підпункт «б» пункту 136.1».
  const openInDotted = (raw, l, letter) => {
    const dot = deepestDotted();
    const cur = top();
    let parent = dot;
    if (letter && cur !== dot && !cur.dotted) {
      if (/^\p{L}/u.test(cur.rawNum || '')) parent = cur.parent; // «б)» після «а)»
      else if (/:$/.test(cur.lastText || '')) parent = cur; // «1) … такі: а) …»
    }
    popTo((x) => x === parent);
    if (!letter) adoptBetween(parent, raw);
    addLine(open(childType(parent), raw, l.n, parent), l);
  };
  // Ненумерований рядок у крапковому елементі: продовження переліку «1) …;» або абзац самого елемента.
  const lineInDotted = (l) => {
    const dot = deepestDotted();
    const cur = top();
    markCut(l);
    if (cur !== dot && !cur.dotted && ENDS_LIST.test(cur.lastText || '')) addLine(cur, l);
    else addLine(popTo((x) => x === dot), l);
  };

  // Примітка, що стояла в рядку перед текстом елемента («{Дію пункту 2 зупинено …} 2. …»), — до елемента цього рядка:
  // додаємо її, коли рядок уже розібрано (так само, як примітку з наступного рядка).
  let leadNotes = null;
  const flushLead = () => {
    if (!leadNotes) return;
    for (const text of leadNotes.notes) {
      const note = { n: leadNotes.n, text };
      top().notes.push(note);
      top().items.push({ kind: 'note', note });
    }
    leadNotes = null;
  };
  let lastRow = 0; // номер останнього рядка норми
  let normBefore = false; // попередній рядок циклу — норма: примітки до нього вже враховано
  for (let i = 0; i < lines.length; i++) {
    flushLead();
    if (normBefore) sinceText = [];
    normBefore = false;
    let l = lines[i];
    // Рядок «{…} 2. Текст» у базі — примітка (kind 'meta'), але в ньому починається пункт: розбираємо текст після
    // примітки як звичайний рядок. Рядки документа (doc.lines) не змінюємо — за ними рахують номери рядків.
    const lead = l.kind === 'meta' ? splitLeadNotes(l.text) : null;
    if (lead) {
      leadNotes = { n: l.n, notes: lead.notes };
      l = { ...l, text: lead.text, kind: lead.kind, articleId: lead.articleId };
      doc.extraLines.set(l.n, lead.text);
      lastNote = null;
      sinceText.push(...lead.notes.map((text) => ({ n: l.n, text })));
    }
    const t = l.text.trim();
    if (!t) continue;
    // «a) …» з латинською літерою в українському переліку: розпізнаємо як «а)», текст рядка лишається, як на порталі.
    const letterLine = latin.has(i) ? latin.get(i) + t.slice(1) : t;

    // Примітки про зміни {…}: до найглибшого відкритого елемента.
    if (l.kind === 'meta') {
      if (t.startsWith('{') || !lastNote) {
        lastNote = { n: l.n, text: t };
        top().notes.push(lastNote);
        top().items.push({ kind: 'note', note: lastNote });
        sinceText.push(lastNote);
        adoptNamed(lastNote);
      } else {
        lastNote.text += `\n${t}`;
      }
      touch(l.n);
      continue;
    }
    lastNote = null;
    normBefore = true;
    lastRow = l.n;
    if (skip.has(i)) continue;
    // Рядок усередині цитованого тексту змін до іншого акта (`classifyLines`, `quoted`) — зміст відкритого елемента,
    // а не стаття чи пункт цього акта.
    if (l.quoted) {
      markCut(l);
      addLine(top(), l);
      continue;
    }
    // Зразок грифа чи відмітки про додаток усередині пункту — текст пункту, а не новий документ.
    if (samples.has(i)) {
      markCut(l);
      addSample(top(), l);
      continue;
    }

    // «ЗАТВЕРДЖЕНО» — початок затвердженого документа (порядок, положення).
    if (APPROVED_RE.test(t)) {
      closeEmpty();
      scope = makeNode('attachment', doc.attachments.length + 1, null, l.n, null, null);
      scope.lines = [];
      doc.attachments.push(scope);
      chain = [scope];
      header = [];
      headerLines = [];
      inNote = false;
      continue;
    }
    // «Додаток 2» / «до Порядку і умов» — додаток (форма, примірний договір) без «ЗАТВЕРДЖЕНО»: окремий документ, щоб його
    // пункти не змішувалися з пунктами Порядку.
    const annex = l.kind === 'text' && t.match(ANNEX_RE);
    const annexTo = annex && nextContent(lines, i)?.text.trim();
    if (annex && /^до\s+\p{L}/u.test(annexTo || '')) {
      closeEmpty();
      scope = makeNode('attachment', doc.attachments.length + 1, null, l.n, null, null);
      scope.lines = [];
      scope.annex = annex[1] || '';
      scope.annexTo = annexTo.replace(/^до\s+/u, '');
      doc.attachments.push(scope);
      chain = [scope];
      header = [];
      headerLines = [];
      inNote = false;
      continue;
    }
    if (header) {
      // Рядок одразу після «ПОРЯДОК» — продовження назви («передачі, збереження …»), навіть якщо далі одразу «1. …».
      const afterWord = header.length && isTitleLine(header[header.length - 1]);
      // «ПОРЯДОК» / «ведення вигаданого реєстру» / «боржників» / «1. …»: рядок з малої літери після незакінченого рядка назви — її продовження (#175).
      const goesOn = header.length > 1 && header.slice(0, -1).some(isTitleLine) && /^\p{Ll}/u.test(t) && !isTitleLine(header.at(-1)) && !ENDS_SENTENCE.test(header.at(-1)) && header.length - header.findIndex(isTitleLine) < 8;
      const isStart = l.kind === 'article' || l.kind === 'section' || PARA_RE.test(t) || (!ENDS_SENTENCE.test(t) && PARA_RE.test(nextContent(lines, i)?.text.trim() || '') && !isUpperHeading(t) && header.some(isTitleLine) && !afterWord && !goesOn);
      if (!isStart) {
        header.push(t);
        headerLines.push(l);
        continue;
      }
      closeHeader(l.kind === 'text' && !PARA_RE.test(t) && /^\p{Lu}/u.test(t) ? t : null);
    }

    if (bareSeen && !bareEnd && scope === root && l.kind === 'text' && (BARE_END.test(t) || t.match(PARA_RE)?.[1] === '1')) {
      bareEnd = true;
      popTo((x) => x === scope);
    }

    // Розділ, глава тощо.
    if (l.kind === 'section') {
      // «ІІ. Реєстрація господарства» — розділ без слова «Розділ» (classifyLines).
      const m = l.bareSection ? [t, 'розділ', l.bareSection, t.replace(/^\S+\.\s*/u, '')] : containerParts(t);
      if (m) {
        const type = CONTAINER_WORD[m[1].toLowerCase()];
        const rank = CONTAINER_RANK[type];
        const parent = popTo((x) => x === scope || (isContainer(x.type) && CONTAINER_RANK[x.type] < rank));
        const num = m[2].replace(/\s+/g, '').replace(/[‐-―]/g, '-');
        const node = makeNode(type, /^[ivxlcdm]+$/i.test(num) ? num.toUpperCase() : num, num, l.n, parent, scope);
        node.items.push({ kind: 'heading', n: l.n, text: t });
        let heading = m[3]?.trim() || '';
        const nx = nextContent(lines, i);
        if (!heading && nx?.kind === 'section_title') heading = nx.text.trim();
        node.heading = heading || null;
        // «III. Органи, діяльність яких координують:» / «1) …» — «1)» тут пункт розділу («{Пункт 2 розділу III виключено}»), а не рядок переліку.
        node.parenPoints = Boolean(l.bareSection) && /:$/.test(t) && !/^[ВУ]нести\s/u.test(heading) && /^[12]\)/.test(nx?.text.trim() || ''); // «2)» — коли «{Пункт 1 розділу III виключено}» (firstGone)
        chain.push(node);
        touch(l.n);
        inNote = false;
        continue;
      }
    }
    if (l.kind === 'section_title') {
      const s = chain.slice().reverse().find((x) => isContainer(x.type));
      if (s) s.items.push({ kind: 'heading', n: l.n, text: t });
      continue;
    }

    // Стаття.
    if (l.kind === 'article') {
      const parent = popTo((x) => x === scope || isContainer(x.type));
      const node = open('article', l.articleId, l.n, parent);
      const u = untitled.get(l.n);
      numberedParts = articleHasNumberedParts(lines, i);
      inNote = false;
      if (u) {
        // Без назви: заголовок — лише «Стаття 19.», а речення після номера — частина перша.
        node.untitled = true;
        node.items.push({ kind: 'heading', n: l.n, text: u.label });
        const first = { n: l.n + 0.5, text: u.text };
        doc.extraLines.set(first.n, first.text);
        addLine(open('para', null, first.n, node), first);
        continue;
      }
      node.heading = t.replace(/^\p{L}+/u, cyrillicLook).replace(/^стаття\s+\S+?\.?\s+/i, '').trim() || null;
      node.items.push({ kind: 'heading', n: l.n, text: t });
      continue;
    }

    // Заголовки великими літерами (назви частин кодексу, «ПОРЯДОК») — не норма; «5. МОН» — пункт (#228).
    if (isUpperHeading(t) && !shortPoint(lines, i)) {
      // Вид акта із заголовка («ПОСТАНОВА») — для шляху «Постанова → пункт 2», коли є затверджений документ.
      if (scope === root && !root.kindLabel && ACT_KIND_RE.test(t)) {
        const w = t.split(' ')[0];
        root.kindLabel = `${w.charAt(0)}${w.slice(1).toLowerCase()}`;
      }
      if (!inArticle()) popTo((x) => x === scope || isContainer(x.type));
      continue;
    }

    // «29. Командир має право …» у статуті чи указі, де слова «Стаття» немає: стаття 29, а рядок — її частина перша.
    if (bareHere() && !DOTTED_RE.test(t)) {
      const num = t.match(PARA_RE);
      const next = nextContent(lines, i);
      if (num) {
        const node = open('article', num[1], l.n, popTo((x) => x === scope || isContainer(x.type)));
        node.bare = true;
        bareSeen ||= scope === root;
        numberedParts = false;
        inNote = false;
        addLine(open('para', null, l.n, node), l);
        continue;
      }
      // Підзаголовок між статтями («Обов'язки чергового») — не частина попередньої статті.
      if (inArticle() && !ENDS_SENTENCE.test(t) && t.length < 150 && next && PARA_RE.test(next.text.trim())) {
        popTo((x) => x === scope || isContainer(x.type));
        continue;
      }
    }

    if (inArticle()) {
      const article = chain.find((x) => x.type === 'article');
      let m;
      if ((m = t.match(DOTTED_RE)) && openDotted(m[1], l)) continue;
      if (deepestDotted() && !inNote && !NOTE_RE.test(t)) {
        if ((m = t.match(POINT_RE))) openInDotted(m[1], l, false);
        else if ((m = letterLine.match(LETTER_RE))) openInDotted(m[1], l, true);
        else lineInDotted(l);
        continue;
      }
      if (inNote) {
        const note = top();
        const type = numberedParts && (m = t.match(PARA_RE)) ? 'para' : (m = t.match(POINT_RE)) ? 'point' : null;
        const whose = type && rowAfterNote(note, type, m[1]);
        if (whose !== 'article') {
          if (type) {
            note.list[type] = m[1];
            if (type === 'para') note.list.point = null;
            if (whose === 'unsure') note.unsureRows.push({ type, raw: m[1], n: l.n });
          }
          addLine(note, l);
          continue;
        }
        // Нумерація статті триває: примітка кінчилася. Перед новим пунктом вона стоїть усередині частини — там її місце і в тексті.
        inNote = false;
        chain = beforeNote;
        if (type === 'point') {
          const part = chain.find((x) => x.type === 'para');
          article.items = article.items.filter((it) => it.node !== note);
          part.items.push({ kind: 'child', node: note });
          note.inside = beforeNote[beforeNote.length - 1];
        }
      }
      if (NOTE_RE.test(t)) {
        beforeNote = chain.slice();
        popTo((x) => x.type === 'article');
        const note = makeNode('note', article.children.filter((c) => c.type === 'note').length + 1, null, l.n, article, scope);
        // Власний перелік примітки («Примітка. 1. …», «Примітка 1. …») і рядки, про які не видно, чи це не частини або пункти статті.
        note.list = { para: t.match(/^\p{L}+[\s.:]+(\d+)\.\s/u)?.[1] ?? null, point: t.match(/^\p{L}+[\s.:]+(\d+)\)/u)?.[1] ?? null };
        note.ownList = {};
        note.unsureRows = [];
        chain.push(note);
        addLine(note, l);
        inNote = true;
        continue;
      }
      if (numberedParts && (m = t.match(PARA_RE))) {
        popTo((x) => x.type === 'article');
        addLine(open('para', m[1], l.n, article), l);
        continue;
      }
      if ((m = t.match(POINT_RE))) {
        // «а) власні повноваження: / 1) …; / 2) …; / б) делеговані повноваження: / 1) …» — підпункти пункту «а», а не пункти частини.
        const lettered = chain.find((x) => x.type === 'point' && x.parent?.type === 'para' && isLetterNum(x.rawNum));
        // «б) …: / {Підпункт 1 … виключено} / Рада не може: / 1) …» — «1)» уже не під «б)».
        const cut = m[1] === '1' && lettered && lettered.own.length > 1 && lettered.notes.some((x) => excludedPoints(noteText(x)).length);
        if (lettered && (lettered.children.length ? m[1] !== '1' : top() === lettered && !cut && OPENS_LIST.test(lettered.lastText || ''))) {
          popTo((x) => x === lettered);
          adoptBetween(lettered, m[1]);
          addLine(open('subpoint', m[1], l.n, lettered), l);
          continue;
        }
        let parent = popTo((x) => x.type === 'para' || x.type === 'article');
        if (parent.type === 'article') parent = open('para', null, l.n, article);
        adoptBetween(parent, m[1]);
        addLine(open('point', m[1], l.n, parent), l);
        continue;
      }
      if ((m = letterLine.match(LETTER_RE)) && chain.some((x) => x.type === 'point')) {
        // «а) …: / 1) …: / а) …; / б) …; / 2) …» — літери під «1)» — його підпункти, а не нові пункти (nestedLetter).
        const { sub, item } = nestedIn();
        // «1) …, а саме / {Підпункт «а» підпункту 1 … виключено} / б) …»: про перелік під «1)» каже сама примітка.
        const opened = sub && !item && top() === sub && (OPENS_LIST.test(sub.lastText || '') || sub.notes.some((x) => /^\{\s*Підпункт/iu.test(noteText(x)) && excludedPoints(noteText(x)).some((k) => typeof k === 'string')));
        const place = sub && !item && m[1] === 'а' ? 'inner' : item || opened ? nestedLetter(i, m[1], item, sub) : 'outer';
        if (place !== 'outer') {
          const node = open('item', m[1], l.n, popTo((x) => x === sub));
          if (place === 'unsure') node.unsure = true;
          addLine(node, l);
          continue;
        }
        const parent = popTo((x) => x.type === 'point');
        if (parent.rawNum != null && /^\p{L}/u.test(parent.rawNum) && parent.parent?.type === 'para') {
          // Пункти з літерами в частині («що передбачає: а) …; б) …»): наступна літера — новий пункт, а не підпункт.
          addLine(open('point', m[1], l.n, popTo((x) => x.type === 'para')), l);
          continue;
        }
        addLine(open('subpoint', m[1], l.n, parent), l);
        continue;
      }
      // «Кожний громадянин має право на …, що передбачає: а) …; б) …» — пункти частини позначено літерами.
      if ((m = letterLine.match(LETTER_RE)) && top().type === 'para' && /:$/.test(top().lastText || '')) {
        addLine(open('point', m[1], l.n, top()), l);
        continue;
      }
      // Ненумерований рядок у статті.
      let cur = top();
      const cut = markCut(l);
      // «а) …; / {Пункт «б» … виключено} / Рада не може: / а) …»: «;» лишилася від виключеного останнього пункту, а це — вступ нової частини.
      const newList = /:$/.test(t) && /[;,]$/.test(cur.lastText || '') && lines[i - 1]?.kind === 'meta' && excludedPoints(lines[i - 1].text).length > 0;
      if (['point', 'subpoint', 'item'].includes(cur.type) && !newList && !cut && ENDS_LIST.test(cur.lastText || '')) {
        addLine(cur, l);
        continue;
      }
      const owner = listOwner(i);
      if (owner) {
        addLine(popTo((x) => x === owner), l);
        continue;
      }
      cur = popTo((x) => x.type === 'para' || x.type === 'article');
      if (numberedParts) {
        addLine(cur, l);
      } else if (cur.type === 'para' && /:$/.test(cur.lastText || '')) {
        addLine(cur, l);
      } else if (cur.type === 'para' && (CONTINUES_PART.test(t) || listItem(cur, t, i))) {
        // Ненумерований перелік («зобов'язана: / забезпечити …; / дотримуватися …») і санкція («Порушення … -» / «тягне за собою …», «карається …») —
        // абзаци тієї самої частини.
        addLine(cur, l);
      } else {
        popTo((x) => x.type === 'article');
        addLine(open('para', null, l.n, article), l);
      }
      continue;
    }

    // Поза статтями: постанова, затверджений документ, розділ «Прикінцеві положення».
    let m;
    if ((m = t.match(DOTTED_RE)) && openDotted(m[1], l)) continue;
    if (deepestDotted() && (m = t.match(POINT_RE))) {
      openInDotted(m[1], l, false);
      continue;
    }
    if (deepestDotted() && (m = letterLine.match(LETTER_RE))) {
      openInDotted(m[1], l, true);
      continue;
    }
    if ((m = t.match(PARA_RE))) {
      const parent = popTo((x) => x === scope || isContainer(x.type));
      addLine(open('point', m[1], l.n, parent), l);
      continue;
    }
    const paren = (m = t.match(POINT_RE)) ? parenPlace(m[1], i) : null;
    if (paren === 'outer') {
      addLine(open('point', m[1], l.n, popTo((x) => x.parenPoints)), l);
      continue;
    }
    if ((m = t.match(POINT_RE)) && chain.some((x) => x.type === 'point')) {
      const parent = popTo((x) => x.type === 'point');
      if (paren !== 'unsure') adoptBetween(parent, m[1]);
      const node = open('subpoint', m[1], l.n, parent);
      if (paren === 'unsure') node.unsure = true;
      addLine(node, l);
      continue;
    }
    if ((m = letterLine.match(LETTER_RE)) && chain.some((x) => x.type === 'point')) {
      const item = chain.find((x) => x.type === 'item');
      let parent = popTo((x) => x.type === 'subpoint' || x.type === 'point');
      const place = parent.type === 'subpoint' ? letterPlace(i, parent, item, m[1]) : null;
      if (place === 'outer') parent = popTo((x) => x.type === 'point');
      if (place !== 'unsure') adoptBetween(parent, m[1]);
      parent = numberedOwner(parent, m[1]);
      const node = open(parent.type === 'subpoint' ? 'item' : 'subpoint', m[1], l.n, parent);
      if (place === 'unsure') node.unsure = true;
      addLine(node, l);
      continue;
    }
    // Підзаголовок у порядку чи положенні («Загальні положення», «Склад Реєстру»): короткий, без розділового знака в кінці, далі — пункт.
    const nx = nextContent(lines, i);
    // Рядки під «5. МОН» — зміст цього пункту (#228), а не підзаголовки.
    const short = ['para', 'point'].includes(top().type) && ABBR_ROW_RE.test(top().own[0]?.text.trim() || '');
    if (!short && !ENDS_SENTENCE.test(t) && t.length < 150 && nx && (PARA_RE.test(nx.text.trim()) || nx.kind === 'section' || nx.kind === 'article')) {
      popTo((x) => x === scope || isContainer(x.type));
      continue;
    }
    let cur = top();
    markCut(l);
    if ((cur.type === 'subpoint' || cur.type === 'item') && !cur.dotted && !ENDS_LIST.test(cur.lastText || '')) {
      // Крапковий елемент («97.1.») тримає свої абзаци; «1)» у ньому — до нього, а не до пункту «97.».
      cur = popTo((x) => x.dotted || x.type === 'point' || x === scope || isContainer(x.type));
    }
    addLine(cur, l);
  }
  flushLead();
  closeEmpty();
  for (const x of cuts) releaseCut(x);
  root.hasAttachments = doc.attachments.length > 0;
  finalizeNumbers(root);
  for (const a of doc.attachments) finalizeNumbers(a);
  return doc;
}

// ─── Посилання ─────────────────────────────────────────────────────────────

const KIND_STEMS = [
  ['підпункт', 'subpoint'],
  ['пункт', 'point'],
  ['підрозділ', 'subsection'],
  ['розділ', 'section'],
  ['статт', 'article'],
  ['частин', 'para'],
  ['абзац', 'subpara'],
  ['глав', 'chapter'],
  ['параграф', 'paragraph'],
  ['примітк', 'note'],
  ['книг', 'book'],
];
const ATTACHMENT_STEMS = ['порядк', 'положенн', 'перелік', 'переліку', 'правил', 'інструкці', 'статут', 'регламент', 'методик', 'вимог', 'тимчасов'];
const BODY_STEMS = ['постанов', 'наказ', 'розпорядженн', 'указ', 'рішенн'];
// Назви затверджених документів, що не мають сталого слова-виду, — лише з великої літери (див. parseReference).
// Лише відмінкові форми самих іменників: «Стратегічної цілі», «Планування», «Змінено» — не назви документів.
export const DOC_WORD_CAP = /^(?:Змін(?:и|ам|ами|ах)?|Критері(?:ї|їв|ям|ями|ях)|Політи(?:ка|ки|ці|ку|кою)|План(?:у|ом|і)?|Програм(?:а|и|і|у|ою)|Стратегі(?:я|ї|ю|єю)|Концепці(?:я|ї|ю|єю))$/u;
// Скорочення з крапкою, як пишуть у документах: «п. 5 § 33», «ч. 2 ст. 23», «абз. 2 пп. 3 п. 5».
const KIND_ABBR = { ст: 'article', ч: 'para', п: 'point', пп: 'subpoint', підп: 'subpoint', абз: 'subpara', розд: 'section', гл: 'chapter' };
const ABBR_GLUED = new RegExp(`(?<=^|\\s)(${Object.keys(KIND_ABBR).join('|')})\\.(?=[\\d«"„“])`, 'giu'); // «п.5» → «п. 5»
const LIST_WORDS = /^(?:і|й|та|або|чи|,|[–—-])$/iu;
// Вкладеність елементів: більший — менше число (розділ містить главу, стаття — частину, пункт — підпункт).
const STEP_RANK = { book: 1, section: 2, subsection: 3, chapter: 4, paragraph: 5, article: 6, para: 7, note: 7, point: 8, subpoint: 9, subpara: 11 };

function kindOf(word) {
  const w = word.toLowerCase();
  for (const [stem, type] of KIND_STEMS) if (w.startsWith(stem)) return type;
  return null;
}

const stripPunct = (w) => w.replace(/^[(\[]+|[,.;:)\]]+$/g, '');

/** Слово, схоже на номер елемента: «33», «37¹», «5)», «VI», ««а»», «другого». */
const looksLikeNumber = (word) => {
  const w = stripPunct(word);
  return /^\d/.test(w) || /^[IVXLC]+$/.test(w) || /^[«"„“][\p{L}\d](?:-\d+)?[»"”“]/u.test(word) || ordinalValue(w) != null;
};
// Початок назви документа: далі в посиланні йдуть назва, дата, номер акта — їх не розбираємо як елементи.
const startsDocName = (word, k) => {
  const low = stripPunct(word).toLowerCase();
  if (k > 0 && (ATTACHMENT_STEMS.some((st) => low.startsWith(st)) || BODY_STEMS.some((st) => low.startsWith(st)))) return true;
  return /^\p{Lu}/u.test(word) || /^[«"„“№]/u.test(word) || low === 'від';
};

/** Число після назви елемента: цифри, римські, «а», порядкове слово. → {num, used} або null. */
function readNumber(words, k, type) {
  const w0 = words[k];
  if (w0 == null) return null;
  const quoted = w0.match(/^[«"„“']([^»"”“']+)[»"”“']?[,.;:]?$/);
  if (quoted) return { num: normalizeNum(quoted[1]), used: 1 };
  const w = stripPunct(w0);
  if (/^[ivxlcdm]+$/i.test(latinRoman(w)) && ['book', 'section', 'subsection', 'chapter'].includes(type)) return { num: latinRoman(w).toUpperCase(), used: 1 };
  // «23», «23-1», «23¹», «172-1-1», «172¹⁻¹», «13-А»; крапкові «73.3.1», «19¹.1».
  if (/^\d+(?:[-‐-―]\d+|⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*(?:\.\d+(?:[-‐-―]\d+|⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)*(?:-[а-яґєіїa-z])?$/i.test(w)) return { num: normalizeNum(w), used: 1 };
  if (/^[а-щьюяєіїґ]$/i.test(w)) return { num: w.toLowerCase(), used: 1 };
  const low = w.toLowerCase();
  if (low === 'двадцять' || low === 'тридцять') {
    const n2 = ordinalValue(stripPunct(words[k + 1] || ''));
    if (n2 && n2 < 10) return { num: String((low === 'двадцять' ? 20 : 30) + n2), used: 2 };
  }
  const n = ordinalValue(low);
  if (n) return { num: String(n), used: 1 };
  return null;
}

/**
 * Українське посилання або eId → кроки від більшого до меншого: [{type, num}].
 * «пункт 3 частини першої статті 23» → стаття 23 → частина 1 → пункт 3.
 */
export function parseReference(ref) {
  const s = String(ref ?? '').trim();
  if (!s) return { ok: false, error: 'Порожнє посилання.' };
  if (/^[a-z]+_[^\s_]/.test(s) && !/\s/.test(s)) {
    const steps = [];
    for (const part of s.split('__')) {
      const m = part.match(/^([a-z]+)_(.+)$/);
      const type = m && TYPE_BY_PREFIX[m[1]];
      if (!type) return { ok: false, error: `Невідомий ідентифікатор «${part}».` };
      steps.push({ type, num: type === 'attachment' ? m[2] : normalizeNum(m[2]) });
    }
    return { ok: true, steps, id: true };
  }
  const words = s
    .replace(/[’ʼ`´]/g, "'")
    .replace(/§+\s*/gu, ' параграф ') // «пункт 5 § 33», «§33» (Регламент Кабінету Міністрів)
    .replace(ABBR_GLUED, '$1. ')
    .trim()
    .split(/\s+/);
  const steps = [];
  // Слова після останнього розпізнаного елемента. Номер серед них («пункт 5 пар. 33», «пункти 3 і 5») означає, що частину
  // посилання не зрозуміли: без неї знайшовся б інший елемент («пункт 5» не того документа), тому — відмова.
  let loose = [];
  let docName = false;
  // Назва документа після елементів («пункт 4 Положення про Міністерство …») — щоб вибрати серед кількох затверджених
  // документів з однаковим першим словом (два «Положення» в одній постанові).
  let nameWords = [];
  for (let k = 0; k < words.length; k++) {
    const raw = stripPunct(words[k]);
    const type = kindOf(raw) || (/\.$/.test(words[k]) && KIND_ABBR[raw.toLowerCase()]) || null;
    if (type) {
      const r = readNumber(words, k + 1, type);
      if (r) {
        steps.push({ type, num: r.num });
        k += r.used;
      } else if (type === 'note') {
        steps.push({ type, num: '1' });
      } else {
        return { ok: false, error: `Не вдалося прочитати номер після «${raw}».` };
      }
      loose = [];
      nameWords = [];
      continue;
    }
    if (!docName && steps.length && looksLikeNumber(words[k])) {
      const part = [...loose, words[k]].join(' ').replace(/[,;:]+$/, '');
      const list = loose.length ? LIST_WORDS.test(loose[0]) : /,$/.test(words[k - 1] || ''); // «пункти 3 і 5», «пункти 3, 5»
      return {
        ok: false,
        error: list
          ? 'Посилання називає кілька елементів — запитуйте кожен окремо.'
          : `Не вдалося розпізнати частину посилання «${part}». Без неї можна отримати не той елемент, тому пошуку не було.`,
      };
    }
    if (startsDocName(words[k], k)) docName = true;
    if (docName && steps.length) nameWords.push(words[k]);
    loose.push(words[k]);
    const low = raw.toLowerCase();
    // «пункт 1 Змін, що вносяться …», «пункт 2 Критеріїв …», «пункт 3 Політики …» — затверджений документ, а не пункт самої
    // постанови (лише з великої літери: «Порядку внесення змін» — частина назви іншого документа).
    if (k > 0 && (ATTACHMENT_STEMS.some((st) => low.startsWith(st)) || DOC_WORD_CAP.test(raw))) steps.push({ type: 'attachment', name: low });
    else if (k > 0 && BODY_STEMS.some((st) => low.startsWith(st))) steps.push({ type: 'body' });
  }
  if (!steps.some((x) => x.type !== 'attachment' && x.type !== 'body')) {
    return { ok: false, error: 'У посиланні не знайдено елемента (стаття, частина, пункт, підпункт, абзац, розділ, глава).' };
  }
  const rev = [...steps].reverse();
  // Документ (порядок / постанова) має стояти першим кроком.
  // «пункт 3 Порядку, затвердженого постановою» — йдеться про Порядок, а не про постанову.
  const scopeStep = rev.find((x) => x.type === 'attachment') || rev.find((x) => x.type === 'body');
  // Звичайний порядок — від меншого до більшого («пункт 3 частини першої статті 23»); буває й навпаки, від більшого до
  // меншого: «§ 33 п. 5», «стаття 23 частина 1» — тоді елементи вже стоять як кроки пошуку.
  const elems = steps.filter((x) => x.type !== 'attachment' && x.type !== 'body');
  const outward = elems.length > 1 && elems.every((x, i) => !i || STEP_RANK[x.type] > STEP_RANK[elems[i - 1].type]);
  const rest = outward ? elems : elems.reverse();
  const stop = nameWords.findIndex((w, j) => j > 0 && /^(?:затверджен|від$|№)/iu.test(stripPunct(w).toLowerCase() || w));
  const title = (stop >= 0 ? nameWords.slice(0, stop) : nameWords).join(' ').replace(/[,;:.]+$/u, '').trim() || null;
  return { ok: true, steps: scopeStep ? [scopeStep, ...rest] : rest, title };
}

// Основи слів назви документа (перші 4 літери, без службових слів) — для вибору серед кількох затверджених документів.
const TITLE_STOP = new Set(['про', 'та', 'до', 'із', 'зі', 'на', 'для', 'що', 'щодо', 'від', 'за', 'або', 'чи', 'які', 'яких', 'якими']);
const titleStems = (s) => (String(s || '').toLowerCase().replace(/[’ʼ`´']/g, '').match(/\p{L}+/gu) || [])
  .filter((w) => w.length > 2 && !TITLE_STOP.has(w)).map((w) => w.slice(0, 4));

// Підзаголовок «Загальні положення» одразу після назви документа в тексті акта (розбір структури бере його в назву) — не частина назви.
export const SUBTITLE_END = /\s+загальні\s+положення\s*$/iu;

/**
 * Та сама назва в іншому відмінку: «Порядку передачі …» = «Порядок передачі …», «Ліцензійних умов …» = «ЛІЦЕНЗІЙНІ УМОВИ …» (#172,
 * #184). Та сама кількість слів (перенос з дефісом — одне слово), і кожна пара слів однакова або має спільний початок щонайменше з
 * чотирьох літер, від якого кожне слово відрізняється не більше ніж трьома літерами: «реєстру» / «реєстрації», «план» / «плата» —
 * різні слова. Числа («ISO 14001» / «ISO 14004», роки) — лише дослівно.
 */
export function sameNameAnyCase(a, b) {
  const words = (s) => String(s || '').toLowerCase().replace(/(?<=\p{L})\s*[-‐‑]\s*(?=\p{L})/gu, '').split(/[^\p{L}\d]+/u).filter(Boolean);
  const x = words(a);
  const y = words(b);
  const same = (p, q) => {
    if (p === q) return true;
    if (/\d/u.test(p) || /\d/u.test(q)) return false;
    let k = 0;
    while (k < p.length && p[k] === q[k]) k++;
    return k >= 4 && p.length - k <= 3 && q.length - k <= 3;
  };
  return x.length > 0 && x.length === y.length && x.every((w, i) => same(w, y[i]));
}

/** Єдиний затверджений документ (не додаток), назва якого збігається з названою повністю, крім відмінка; інакше — null. */
export function pickByExactTitle(list, title) {
  const by = (nameOf) => list.filter((a) => {
    const name = a.annex == null ? nameOf(a) || '' : '';
    return name && (sameNameAnyCase(name, title) || sameNameAnyCase(name.replace(SUBTITLE_END, ''), title));
  });
  // Спершу назва з усіх рядків: «Порядок ведення реєстру» і «Порядок ведення реєстру» / «боржників» — різні документи (#175).
  const full = by((a) => a.fullTitle);
  const hits = full.length ? full : by((a) => a.titleText || a.heading);
  return hits.length === 1 ? hits[0] : null;
}

/** Назва документа починається тим самим словом, що й названа («Положення …» — «Положенням …»). */
function sameLead(a, title) {
  return titleStems(a.titleText || a.heading)[0] === titleStems(title)[0];
}

/**
 * Затверджений документ за повною назвою з посилання: «Положення про Міністерство …» серед двох «Положень».
 * Обираємо лише однозначно: найбільше спільних слів (не менше трьох або всі), єдиний такий документ; за рівного збігу —
 * той, чия назва починається тим самим словом («Технічний регламент …», а не «План заходів із застосування Технічного
 * регламенту …»). Інакше — null (і пояснення з переліком документів, як раніше).
 */
export function pickByTitle(list, title) {
  // Точна назва в будь-якому відмінку — він, хоч би скільки схожих («Порядок обліку …» і «Порядок обліку … та …»).
  const exact = pickByExactTitle(list, title);
  if (exact) return exact;
  const want = [...new Set(titleStems(title))];
  if (!want.length || !list.length) return null;
  const scored = list.map((a) => {
    const have = titleStems(a.titleText || a.heading);
    const set = new Set(have);
    return { a, score: want.filter((w) => set.has(w)).length, lead: have[0] === want[0] };
  });
  // Назва з одного слова («пункт 12 Ліцензійних») — лише документ, що ним починається («Ліцензійні умови …», а не
  // «Додаток 1 до Ліцензійних умов …»), і лише якщо такий один.
  if (want.length === 1) {
    const lead = scored.filter((x) => x.lead);
    return lead.length === 1 ? lead[0].a : null;
  }
  const best = Math.max(...scored.map((x) => x.score));
  if (best < Math.min(3, want.length)) return null;
  let top = scored.filter((x) => x.score === best);
  if (top.length > 1) top = top.filter((x) => x.lead);
  if (top.length !== 1) return null;
  // Лише документ, що починається тим самим словом: «Зміни, що вносяться до Положення про …», «План заходів з реалізації
  // Стратегії …», «Додаток 1 до Порядку …» згадують названий документ, але ним не є (інакше — хибне «є»).
  return top[0].lead ? top[0].a : null;
}

// Перше слово назви акта, а не затвердженого документа: «статті 5 Закону України», «пункту 3 постанови …».
// Перевіряємо перші три слова назви («Митного кодексу», «Закону України», «Указу Президента»).
const ACT_KIND_WORD = /^(?:закон(?:у|ом|і|а|ів)?|кодекс\p{L}*|конституці\p{L}*|указ(?:у|ом|і|ів)?|декрет\p{L}*|постанов\p{L}*|наказ(?:у|ом|і|ів)?|розпорядженн\p{L}*|рішенн\p{L}*|угод\p{L}*|конвенці\p{L}*|договор\p{L}*|протокол\p{L}*|директив\p{L}*|регламент\p{L}*|статут\p{L}*|основ(?:и|ах|ами)?)$/u;
const ABSENT_TEXT_NOTE = /^\{\s*Текст\s+(\S+)[^}]{3,300}?\s(?:додано\s+до|не\s+наводиться|не\s+публікується|подано\s+окремо)/iu;
const ELEMENT_WORD = /^(?:стат|розділ|підрозділ|глав|параграф|пункт|підпункт|абзац|частин|додат|особливост|порядку|положення)/iu;
/** Примітка бази про те, що текст затвердженого документа не наведено («{Текст Національної програми … додано до Листа …}»). */
function absentTextNote(doc) {
  for (const l of doc.lines || []) {
    if (l.kind !== 'meta') continue;
    const m = l.text.trim().match(ABSENT_TEXT_NOTE);
    if (m && !ELEMENT_WORD.test(m[1])) return l.text.trim().replace(/^\{\s*|\s*\}$/gu, '');
  }
  return null;
}

/**
 * Названого документа в тексті не виділено, а є лише додатки до нього (посилання «пункт 12 Положення про …», у тексті — лише
 * «Додаток 1 до Положення про …»): пояснення з порадою, або null. Пункти додатка за пункти самого документа не видаємо.
 */
function annexesOf(doc, name) {
  const want = [...new Set(titleStems(name))];
  if (!want.length) return null;
  // Документ з таким першим словом у тексті є («Положення про X» і «Положення про Y») — «не виділено» було б неправдою:
  // тоді, як і раніше, перелік наявних документів.
  if (doc.attachments.some((a) => a.annex == null && titleStems(a.titleText || a.heading)[0] === want[0])) return null;
  const list = doc.attachments.filter((a) => {
    if (a.annex == null) return false;
    const have = titleStems(a.annexTo);
    const set = new Set(have);
    return have[0] === want[0] && want.filter((w) => set.has(w)).length >= Math.min(3, want.length);
  });
  if (!list.length) return null;
  const shown = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  const names = list.slice(0, 5).map((a) => `«${attachmentLabel(a)}»`).join(', ');
  return `Документ «${shown}» у тексті акта не виділено: є лише ${list.length > 1 ? 'додатки' : 'додаток'} до нього (${names}), а не сам документ. Елемент не перевірено — це не означає, що його немає: знайдіть потрібне місце через find чи outline або звірте з офіційним текстом.`;
}

/** Скільки основ слів названої назви є в назві документа. */
function titleScore(a, title) {
  const have = new Set(titleStems(a.titleText || a.heading));
  return [...new Set(titleStems(title))].filter((w) => have.has(w)).length;
}

// ─── Пошук елемента ────────────────────────────────────────────────────────

const LABEL = {
  book: 'книга', section: 'розділ', subsection: 'підрозділ', chapter: 'глава', paragraph: 'параграф', article: 'стаття',
  para: 'частина', point: 'пункт', subpoint: 'підпункт', item: 'підпункт', note: 'примітка', subpara: 'абзац', attachment: 'додаток',
};
const LABEL_PL = {
  book: 'книги', section: 'розділи', subsection: 'підрозділи', chapter: 'глави', paragraph: 'параграфи', article: 'статті',
  para: 'частини', point: 'пункти', subpoint: 'підпункти', item: 'підпункти', note: 'примітки', subpara: 'абзаци',
};

const LABEL_GEN = {
  book: 'книги', section: 'розділу', subsection: 'підрозділу', chapter: 'глави', paragraph: 'параграфа', article: 'статті',
  para: 'частини', point: 'пункту', subpoint: 'підпункту', item: 'підпункту',
};

const LABEL_DAT = { para: 'частині', point: 'пункту', subpoint: 'підпункту', item: 'підпункту' };

const SUP_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const toSup = (digits) => [...digits].map((d) => SUP_DIGITS[+d]).join('');

/** Номер для людини, як пишуть у документах: «14-1» → «14¹», «172-1-1» → «172¹⁻¹». Ідентифікатори eId не змінюються. */
export function displayNum(num) {
  const s = String(num ?? '');
  if (/^\d[\d-]*(?:\.\d[\d-]*)+$/.test(s)) return s.split('.').map(displayNum).join('.'); // «19-1.1.71-1» → «19¹.1.71¹»
  const m = s.match(/^(\d+)((?:-\d+)+)$/);
  if (!m) return s;
  const parts = m[2].slice(1).split('-');
  return `${m[1]}${parts.map(toSup).join('⁻')}`;
}

/** Текст рядка n (з урахуванням логічних рядків extraLines — частини першої статті без назви). */
export function lineText(doc, n) {
  if (doc.extraLines?.has(n)) return doc.extraLines.get(n);
  return doc.lines?.find((l) => l.n === n)?.text?.trim() || '';
}

/**
 * Назва затвердженого документа чи додатка для людини. Без назви — «невизначений фрагмент, рядки …»: порядковий номер
 * частини тексту («Додаток 4», «затверджений документ 4») людина прочитала б як номер справжнього додатка.
 */
export function attachmentLabel(a) {
  return a.heading || `невизначений фрагмент, рядки ${a.lineStart}–${a.lineEnd}`;
}

/** Початки затверджених документів і додатків з назвами — для підписів збігів find (findInText, scopes). */
export function findScopes(doc) {
  return doc.attachments.map((a) => ({ line: a.lineStart, label: attachmentLabel(a) }));
}

/** «частина перша», «пункт 3», «підпункт «а»», «Стаття 23». */
export function nodeLabel(node) {
  if (node.type === 'body') return node.kindLabel || 'Основний текст';
  if (node.type === 'attachment') return attachmentLabel(node);
  const n = displayNum(node.num);
  if (node.type === 'para' && /^\d+$/.test(n) && ORD_FEM[+n]) return `частина ${ORD_FEM[+n]}`;
  if (node.type === 'subpara' && /^\d+$/.test(n) && ORD_MASC[+n]) return `абзац ${ORD_MASC[+n]}`;
  if ((node.type === 'subpoint' || node.type === 'item') && /^\p{L}$/u.test(n)) return `підпункт «${n}»`;
  if (node.type === 'point' && /^\p{L}$/u.test(n)) return `пункт «${n}»`;
  if (node.type === 'note') return 'примітка';
  const label = LABEL[node.type] || node.type;
  // «Стаття 2 («2.» без слова «Стаття»)» — людина знайде її в тексті акта, де цього слова немає (bareDoc).
  return `${node.type === 'article' || isContainer(node.type) ? label.charAt(0).toUpperCase() + label.slice(1) : label} ${n}${node.bare ? ` (${bareText(n)})` : ''}`;
}
const bareText = (n) => `«${n}.» без слова «Стаття»`;
/** Як статтю записано в тексті, якщо слова «Стаття» там немає: «2.» без слова «Стаття»; інакше null. path — шлях елемента (pathOf). */
export const plainPath = (path) => String(path ?? '').replace(/ \(«[^»]+\.» без слова «Стаття»\)/gu, '');
export const bareWritten = (path) => String(path || '').match(/\((«[^»]+\.» без слова «Стаття»)\)/u)?.[1] || null;

/**
 * Шлях до елемента: «Розділ II → Стаття 23 → частина перша → пункт 3».
 * Якщо в акті є затверджений документ (порядок, положення), пункти самого акта позначаються «Постанова → пункт 2».
 */
export function nodePath(node) {
  const parts = [];
  let x = node;
  for (; x && x.type !== 'body'; x = x.parent) parts.unshift(nodeLabel(x));
  if (x?.type === 'body' && x.hasAttachments) parts.unshift(nodeLabel(x));
  return parts.join(' → ');
}

/**
 * Назва затвердженого документа, у якому лежить елемент: повна назва з кількох рядків великими (titleText; у «Політиці»
 * heading — одне слово), а для додатка — heading («Додаток 1 до …»). Елемент самої постанови — null.
 */
function docName(node) {
  let a = node;
  while (a && a.type !== 'attachment') a = a.parent;
  if (!a) return null;
  return a.titleText && a.annex == null ? a.titleText : nodeLabel(a);
}

const typeMatches = (nodeType, want) => nodeType === want || (want === 'subpoint' && nodeType === 'item');

/** Нащадки потрібного виду: крізь розділи/глави (і частини — для пунктів), не заходячи в знайдені. */
export function descendantsOfType(node, type) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (typeMatches(c.type, type)) out.push(c);
      else if (isContainer(c.type) || (type === 'point' && c.type === 'para')) walk(c);
    }
  };
  walk(node);
  return out;
}

/** «Стаття 3. {Статтю 3 виключено…}» — заголовок без тексту норми. */
const isDeletedStub = (n) => n.own.length === 0 && n.children.length === 0 && /^\{/.test(n.heading || '');

/**
 * Абзаци крапкового елемента так, як їх рахує Податковий кодекс: усі рядки елемента разом із рядками «1)», «а)»
 * (стаття 73: «абзацами першим – п'ятим пункту 73.3» — вступ, ще один рядок і «1)»–«3)»), без вкладених крапкових
 * елементів («73.3.1» — окремий підпункт). → [{it, x}] — рядок і вузол, якому він належить.
 */
export function dottedLines(node) {
  const out = [];
  const walk = (x) => {
    for (const it of x.items) {
      if (it.kind === 'line' && !it.sample) out.push({ it, x });
      else if (it.kind === 'child' && !it.node.dotted) walk(it.node);
    }
  };
  walk(node);
  return out;
}

/** Крапкові елементи в межах вузла на будь-якій глибині. */
export function dottedDescendants(node) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (c.dotted) out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

/** Від виключеного крапкового елемента портал лишає рядок «14.1.167. виключено;». */
export const isDottedStub = (c) => c.own.length === 1 && !c.children.length && /^\S+\s+виключено\s*[.;]?$/iu.test(c.own[0].text);

/**
 * Крапковий номер («73.3.1», «14.1.144») сам визначає місце елемента: шукаємо на будь-якій глибині й незалежно від того,
 * як його названо («пункт 97.1» чи «підпункт 97.1»). Для підказки — сусіди з тим самим початком номера.
 */
function findDotted(node, want) {
  const all = dottedDescendants(node);
  let found = all.filter((c) => c.num === want);
  if (!found.length) found = all.filter((c) => normalizeNum(c.rawNum) === want);
  // «14.1.71¹» = «14.1.71-1», а портал пише «14.1.711»; якщо номер не вдалося відновити — шукаємо злитий. Записаний через дефіс уже точний:
  // «19-1.1.521» — не «19-1.1.52-1.».
  if (!found.length && /-/.test(want)) found = all.filter((c) => !/[-‐-―]/.test(c.rawNum) && c.num.replace(/-/g, '') === want.replace(/-/g, ''));
  // Портал лишає і виключений, і новий елемент з тим самим номером: «14.1.167. виключено;» / «14.1.167. операція РЕПО …».
  if (found.length > 1) {
    const live = found.filter((c) => !isDottedStub(c));
    if (live.length === 1) found = live;
  }
  const prefix = want.slice(0, want.lastIndexOf('.') + 1);
  const depth = want.split('.').length;
  const near = all.filter((c) => c.num.startsWith(prefix) && c.num.split('.').length === depth);
  return { all: near, found };
}

/** Номер розділу, глави, книги як число: «III» і «3» → 3; «3-1» → null. */
export const containerValue = (num) => (/^\d+$/.test(num) ? Number(num) : romanValue(String(num).toUpperCase()));

function findChild(node, step) {
  const want = normalizeNum(step.num);
  if (/^\d[\d-]*(?:\.\d[\d-]*)+$/.test(want)) return findDotted(node, want);
  const all = descendantsOfType(node, step.type);
  let found = all.filter((c) => normalizeNum(c.num) === want);
  if (!found.length) found = all.filter((c) => c.rawNum != null && normalizeNum(c.rawNum) === want);
  // «32¹» = «32-1», а портал пише «321»; якщо номер не вдалося відновити (останній у переліку) — шукаємо злитий.
  if (!found.length && /^\d+(-\d+)+$/.test(want)) found = all.filter((c) => normalizeNum(c.num) === want.replace(/-/g, ''));
  // «Розділ перший книги третьої», «розділ 1» — це «Розділ I»; «книга III» — «КНИГА ТРЕТЯ».
  // Глави нумерують у кожному розділі заново: «Глава II» в одному й «Глава 2» в іншому — обидві, котру названо, вирішить решта посилання.
  if ((!found.length && isContainer(step.type)) || step.type === 'chapter') {
    const same = all.filter((c) => containerValue(c.num) != null && containerValue(c.num) === containerValue(want));
    if (same.length) found = same;
  }
  // Портал іноді лишає і виключену статтю, і нову з тим самим номером: «Стаття 163. {Статтю 163 виключено…}».
  if (found.length > 1) {
    const live = found.filter((c) => !isDeletedStub(c));
    if (live.length === 1) found = live;
  }
  return { all, found };
}

/** Пункт частини статті (а не порядку чи положення). */
const inPart = (point) => point?.parent?.type === 'para';
export const unsureText = (x) => x.unsureTail ? `З тексту не видно, до чого належить рядок без номера після «${displayNum(x.num)})» у «${nodePath(x.parent)}»: до цього підпункту чи до вищого пункту. Перевірте за офіційним текстом` : `З тексту не видно, до чого належить «${displayNum(x.num)})»: це підпункт у «${nodePath(x.parent)}» чи ${inPart(x.parent.parent) ? `пункт у «${nodePath(x.parent.parent.parent)}»` : `у «${nodePath(x.parent.parent)}»`}. Перевірте за офіційним текстом`;
/** Непевні літери підпункту (nestedLetter) чи числа пункту (parenPlace): якщо «б)» — може, вже пункт частини, то й «в)» після неї теж. */
const unsureItems = (sub) => {
  const at = sub.children.findIndex((x) => x.unsure);
  return at < 0 ? [] : sub.children.slice(at);
};
/** Літери, про які з тексту не видно, пункт це частини чи підпункт глибшого переліку: шукаємо серед них пункт step (без step — усі). */
export const unsureLetters = (node, step = null) => descendantsOfType(node, 'point').flatMap((p) => [p, ...p.children].flatMap((s) => unsureItems(s).filter((x) => !step || normalizeNum(x.num) === normalizeNum(step.num))));

/**
 * Непевна літера, через яку не видно, де кінчається чи чий сам елемент: він (чи вищий) — така літера; літерний пункт чи підпункт, у якому
 * вона стоїть; підпункт «2)» після неї (може бути й під «б)», і під «а)»).
 */
function unsureIn(node) {
  for (let x = node; x?.parent; x = x.parent) {
    if (['item', 'subpoint'].includes(x.type) && unsureItems(x.parent).includes(x)) return x;
    if (x.type !== 'subpoint') continue;
    const before = x.parent.children.slice(0, Math.max(0, x.parent.children.indexOf(x))).flatMap(unsureItems);
    if (before.length) return before[0];
  }
  // Поза статтями пункт сам певен: непевна літера в будь-якому разі всередині нього.
  const subs = node.type === 'point' && inPart(node) ? node.children : node.type === 'subpoint' ? [node] : [];
  return (node.type === 'point' && node.children.find((x) => x.unsure)) || subs.flatMap((s) => s.children).find((x) => x.unsure) || null;
}

/** Нумеровані підпункти «1)», «2)» літерних пунктів частини («а) …: / 1) …») з номером step. */
function numberedUnderLetters(node, step) {
  const want = normalizeNum(step.num);
  const kids = descendantsOfType(node, 'point').filter((p) => isLetterNum(p.rawNum)).flatMap((p) => p.children.filter((c) => c.type === 'subpoint' && /^\d/.test(c.num)));
  return [(c) => normalizeNum(c.num) === want, (c) => normalizeNum(c.rawNum) === want].map((f) => kids.filter(f)).find((x) => x.length) ?? [];
}

function availableText(type, nodes) {
  const label = LABEL_PL[type] || 'елементи';
  if (!nodes.length) return `${label.charAt(0).toUpperCase()}${label.slice(1)} тут не виділено`;
  const nums = nodes.map((c) => displayNum(c.num));
  const shown = nums.slice(0, 40).join(', ');
  return `Наявні ${label}: ${shown}${nums.length > 40 ? ` … (усього ${nums.length})` : ''}`;
}

// «Прикінцеві положення», «Прикінцеві та перехідні положення», «Заключні положення» — уся назва статті. «Прикінцеві положення
// нормативно-правового акта» (3354-20) — звичайна стаття про такі положення: її «1.» — частини, «1)» — пункти.
const FINAL_PROVISIONS_RE = /^(?:(?:прикінцев|перехідн|заключн)\p{L}*(?:\s*,\s*|\s+(?:та|і|й)\s+|\s+))+положення\s*\.?$/iu;
const isFinalArticle = (n) => n?.type === 'article' && FINAL_PROVISIONS_RE.test(String(n.heading || '').trim());

/**
 * Як закон називає елемент: у «Прикінцевих положеннях» статтею «8.» — пункт (у розборі — частина), а «1)» усередині нього —
 * підпункт (у розборі — пункт). В інших місцях — вид з розбору.
 */
export function lawType(node) {
  if (node.type === 'para' && node.rawNum != null && isFinalArticle(node.parent)) return 'point';
  if (node.type === 'point' && node.parent?.type === 'para' && node.parent.rawNum != null && isFinalArticle(node.parent.parent)) return 'subpoint';
  return node.type;
}

/** Елементи parent, які закон називає type (див. lawType): нумерація нового «пункту 20» такої статті — за її «19.». */
export function childrenNamed(parent, type) {
  const want = { point: isFinalArticle(parent) && 'para', subpoint: parent.type === 'para' && isFinalArticle(parent.parent) && 'point' }[type];
  const own = want ? descendantsOfType(parent, want).filter((c) => lawType(c) === type) : [];
  return own.length ? own : descendantsOfType(parent, type);
}

const stepLabel = (step) => nodeLabel({ type: step.type, num: step.num ?? '' });

// «{Абзац четвертий пункту 6 виключено …}», «{Абзаци четвертий і п'ятий … виключено}» (так само в src/amendments.js).
const EXCLUDED_SUBPARA_NOTE = /^\{\s*Абзац(?:и)?\s[^}]*?виключено/iu;

/** Елемент, до якого примітка відносить виключений абзац: «{Абзац третій пункту 2 виключено …}» → {type, num}; не названо — null. */
function excludedSubparaOwner(noteText) {
  const words = noteText.split(/\sвиключено/iu)[0].split(/\s+/);
  for (let k = 1; k < words.length; k++) {
    const type = kindOf(words[k]);
    if (!type || type === 'subpara') continue;
    const r = readNumber(words, k + 1, type);
    return r && { type, num: r.num };
  }
  return null;
}

/** Чи називає примітка саме цей вузол (портал пише надрядкові номери злито: «пункту 221» — пункт 22¹). */
function isNamed(owner, node) {
  const key = (v) => normalizeNum(v).replace(/-/g, '');
  return (node.dotted || typeMatches(lawType(node), owner.type)) && [node.num, node.rawNum].some((v) => v != null && key(v) === key(owner.num));
}

/**
 * Чи називають кроки посилання (від більшого до меншого, як дає parseReference) саме цей вузол: найменший крок — сам вузол,
 * більші — його предки в тому самому порядку; проміжні рівні можна пропускати («пункт 52 розділу VI» — без глави між ними).
 */
export function namesNode(steps, node) {
  if (!steps?.length || !node || !isNamed(steps[steps.length - 1], node)) return false;
  let p = node.parent;
  for (let i = steps.length - 2; i >= 0; i--) {
    while (p && !isNamed(steps[i], p)) p = p.parent;
    if (!p) return false;
    p = p.parent;
  }
  return true;
}

/**
 * Абзаци частини, пункту чи підпункту підряд, разом із рядками вкладених «1) …», «а) …»: так їх рахують юристи, акти про зміни й
 * примітки порталу (#197). У статті з нумерованими частинами — підряд по всіх частинах. → [{n, text, host}] або null, коли вкладених
 * немає чи лічба інша (стаття без нумерованих частин, документ, крапкова нумерація).
 */
export function wholeLines(node) {
  const nested = ['point', 'subpoint', 'item'];
  if (!node || node.dotted) return null;
  const has = node.type === 'article' ? (c) => c.type === 'para' && c.rawNum != null : (c) => ['para', ...nested].includes(node.type) && nested.includes(c.type);
  if (!node.children.some(has)) return null;
  const out = [];
  let dotted = false;
  const walk = (x) => {
    if (x.dotted) dotted = true;
    for (const it of x.items) {
      if (it.kind === 'child' && it.node.type !== 'note') walk(it.node);
      else if (it.kind === 'line' && !it.sample) out.push({ n: it.n, text: it.text, host: x });
    }
  };
  walk(node);
  return dotted ? null : out;
}
/** Елемент переліку: пункт, підпункт, «8.» прикінцевих положень статтею. */
const isListNode = (x) => x?.rawNum != null && (['point', 'subpoint', 'item'].includes(x.type) || lawType(x) === 'point');
/** Елементи, які називає початок примітки, від меншого до більшого, без абзаців: «{Абзац другий підпункту 5 пункту 20 виключено …}» → підпункт 5, пункт 20. */
function noteOwners(text, from = 0) {
  const words = text.replace(/^\{\s*/u, '').split(/\s(?:виключ|втрат|доповнено|із\s+змінами|в\s+редакції|згідно|на\s+підставі|№)/iu)[0].split(/\s+/);
  const owners = [];
  for (let k = from; k < words.length; k++) {
    const type = kindOf(words[k]);
    const r = type && type !== 'subpara' ? readNumber(words, k + 1, type) : null;
    if (r) owners.push({ type, num: r.num });
  }
  return owners;
}
/**
 * Рядки без номера після підпункту («5) … . / Абзац.»), який останній або після якого номер пропущено («9) …») чи почався новий перелік («1) …»): у дереві вони належать пункту,
 * а можуть бути й абзацами підпункту — з тексту не видно (#209). → {from: скільки абзаців має сам елемент, parent, lines, last} або null.
 */
export function tailLines(node) {
  if (!node || !isListNode(node) || (node.dotted && !node.cutNote)) return null;
  const from = () => (node.dotted ? dottedLines(node) : wholeLines(node) || node.own).length;
  const isLine = (it) => it.kind === 'line' && !it.sample;
  let mark = null; // після якого з них стоїть примітка про виключений (#213)
  for (let x = node; isListNode(x) && (x.cutNote || ['para', 'point', 'subpoint', 'item'].includes(x.parent?.type)); x = x.parent) {
    if (x.cutNote) mark = x;
    const at = x.parent.items.findIndex((it) => it.kind === 'child' && it.node === x);
    const rest = x.parent.items.slice(at + 1);
    const next = rest.findIndex((it) => it.kind === 'child' && !it.cutFrom);
    const tail = next < 0 ? rest : rest.slice(0, next);
    const found = { from: from(), parent: x.parent, lines: tail.filter(isLine), kids: tail.filter((it) => it.kind === 'child').map((it) => it.node), last: next < 0, gone: mark?.cutNote, cutAt: mark?.cutAt };
    if (at >= 0 && found.lines.length) return found;
    // Виключено останній пункт частини без номера: рядок після нього розбір вважає новою частиною (#208). «Рада не може: / 1) …» — справді нова.
    const part = x.cutNote && next < 0 && x.parent.type === 'para' && x.parent.rawNum == null && x.parent.parent?.children.find((c) => c.type === 'para' && c.lineStart === x.cutAt);
    if (part && !(/:$/.test(part.own[0].text) && part.children.length)) return { ...found, parent: part, newPart: true, lines: part.items.slice(0, part.items.findIndex((it) => it.kind === 'child') >>> 0).filter(isLine) };
    if (at < 0 || next >= 0) return null;
  }
  return null;
}
const EXCLUDED_PART_NOTE = /^\{\s*Частин\p{L}+\s[^}]*?(?:виключен|(?<!№[^}]*)втрати\p{L}+\s+чинн)/iu;
/**
 * Чи примітка про виключений пункт — про пункт усередині node. «{Пункт 2 частини другої … виключено}» розбір чіпляє до пункту 1, після
 * якого вона стоїть, але до абзаців пункту 1 вона не належить. Частина (не «пункт» прикінцевих положень) і стаття містять усі такі пункти.
 */
function excludedInside(text, node) {
  if (node.type === 'article' || (node.type === 'para' && lawType(node) === 'para')) return true;
  const owners = noteOwners(text, 1); // без самого виключеного пункту
  if (owners.some((o) => isNamed(o, node))) return true;
  // «{Підпункт 3 виключено …}» без номера пункту.
  return /^\{\s*підпункт/iu.test(text) && lawType(node) === 'point' && !owners.some((o) => o.type === 'point' || o.type === 'subpoint');
}
/** «{Абзац другий пункту 1 … виключено}» у вкладеному елементі x — про рядок усередині node, а не про абзац вищого елемента. */
function subparaInside(text, x, node) {
  if (x === node || !EXCLUDED_SUBPARA_NOTE.test(text)) return false;
  const owner = excludedSubparaOwner(text);
  for (let p = x; owner && p !== node.parent; p = p.parent) if (isNamed(owner, p)) return true;
  for (let p = node.parent; owner && p; p = p.parent) if (isNamed(owner, p)) return false;
  return true;
}
/**
 * Рядки приміток про виключені всередині елемента пункти, абзаци пунктів (а в статті з нумерованими частинами — і частини): примітки порталу
 * рахують і їх. Для елемента, де абзаци лічать інакше (див. wholeLines), — [].
 */
export function excludedRows(node) {
  if (!node || node.dotted || !(['para', 'point', 'subpoint', 'item'].includes(node.type) || (node.type === 'article' && wholeLines(node)))) return [];
  const out = [];
  const walk = (x) => {
    for (const it of x.items) {
      const text = it.kind === 'note' ? noteText(it.note) : '';
      if (it.kind === 'child') walk(it.node);
      else if (text && ((excludedPoints(text).length && excludedInside(text, node)) || subparaInside(text, x, node) || (node.type === 'article' && EXCLUDED_PART_NOTE.test(text)))) out.push(it.note.n);
    }
  };
  walk(node);
  return out;
}
/** Як назвати лічбу wholeLines людині. */
export const rowsLabel = (node) => (node.type === 'article' ? 'рядками частин і пунктів («1. …», «1) …»)' : 'рядками пунктів («1) …», «а) …»)');
/**
 * Той самий eId абзацу в двох редакціях знайдено за різними лічбами (в одній — без рядків пунктів, у другій — лише разом із ними): це різні
 * рядки, порівнювати їх не можна (#197). Так само з частинами без номерів (#208): лише в одній із редакцій номер непевний (є виключені), і тексти різні —
 * це може бути інша частина, а не зміна. Так само рядок після останнього підпункту (#209, tailLines) чи після примітки (#210, locateInNote). r, other — відповіді locate.
 */
export const countDiffers = (r, other) => Boolean(r?.found && other?.found)
  && ((r.count?.kind === 'whole') !== (other.count?.kind === 'whole')
    || ((Boolean(r.count?.parts) !== Boolean(other.count?.parts) || (r.count?.kind === 'tail') !== (other.count?.kind === 'tail')) && !diffLines(r.text, other.text).same)
    || tailDiffers(r, other));
/** Сам пункт той самий, а рядок після нього, який може бути і його абзацом (#213), — інший. */
export const tailDiffers = (r, other) => !diffLines(r.cutTail?.text ?? '', other.cutTail?.text ?? '').same && diffLines(r.text, other.text).same;

/** Початок рядка для пояснень: «1) вигадані дані; …». */
export const snippetOf = (text) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
};

/**
 * Рядки, у яких стоять примітки про виключені абзаци елемента cur. Це примітки вузлів, чиї рядки рахуються як абзаци cur
 * (counted), і примітки будь-де всередині cur, що називають сам cur: «{Абзац четвертий пункту 2 виключено …}» після «2) …;»
 * розбір чіпляє до підпункту 2. Тому в підпункті 2 така примітка після останнього рядка — не про його абзаци, а про пункт.
 */
function excludedSubparaLines(cur, own, counted) {
  const last = own.length ? own[own.length - 1].n : 0;
  const out = [];
  const walk = (x) => {
    for (const it of x.items) {
      if (it.kind === 'child') walk(it.node);
      const text = it.kind === 'note' ? noteText(it.note) : '';
      if (!EXCLUDED_SUBPARA_NOTE.test(text)) continue;
      const owner = excludedSubparaOwner(text);
      let mine = counted.has(x);
      if (owner && isNamed(owner, cur)) mine = true;
      else if (mine && owner && cur.rawNum != null && it.note.n > last) {
        for (let p = cur.parent; p; p = p.parent) if (isNamed(owner, p)) mine = false;
      }
      if (mine) out.push(it.note.n);
    }
  };
  walk(cur);
  return out;
}

const COUNT_WHY = 'Сервер рахує лише чинні абзаци; примітки порталу й акти про зміни часто рахують і виключені — ';

/** «третя», «двадцять друга» — або «частина 35», якщо слова немає. */
const partName = (n) => nodeLabel({ type: 'para', num: String(n) });

/**
 * Частина статті без номерів, у якій є виключені (countParts): номер певний — null (шукаємо, як завжди). Непевний — знайдена частина із
 * застереженням (countNote); названо виключену або номер, який частина має лише за іншою лічбою, — «не перевірено», а не «немає».
 */
function locatePart(article, steps) {
  const n = Number(steps[0].num);
  const parts = article.children.filter((c) => c.type === 'para');
  const own = parts.find((c) => c.num === String(n)) || null;
  if (!article.partsGone || !Number.isInteger(n) || (own && !own.partRange)) return null;
  const others = parts.filter((c) => c !== own && c.partRange && n >= c.partRange[0] && n <= c.partRange[1]);
  const note = article.partsGone.get(n);
  if (!own && !others.length && !note) return null;
  const named = Boolean(note) && (excludedParts(note) || []).includes(n); // «{Частину статті 5 виключено …}» номера не називає — його порахував сервер
  // Виключена остання: чинної частини з таким номером немає за жодною лічбою.
  if (!own && !others.length && !parts[n - 1]) {
    return { found: false, at: article, want: steps[0], reason: 'not_found', available: `${named ? 'За приміткою порталу її виключено' : 'Останню частину виключено'}: «${snippetOf(note)}». ${availableText('para', parts)}` };
  }
  const quote = (c) => `«${snippetOf(c.own[0]?.text)}»`;
  const live = parts[n - 1];
  const gone = note || [...article.partsGone.values()][0];
  const intro = `Частини цієї статті в тексті не пронумеровано${named ? `. За приміткою порталу ${partName(n)} виключена` : ', а серед них є виключені'}: «${snippetOf(gone)}».`;
  if (own) {
    const r = locateIn(own, steps.slice(1));
    const alt = live && live !== own ? live : others[0];
    const countNote = [
      `${intro} Якщо рахувати й виключені, як у примітках порталу, ${partName(n)} — ${quote(own)}${alt ? `, а ${alt === live ? 'якщо лише чинні,' : 'може бути й'} — ${quote(alt)}` : ''}.`,
      r.countNote, 'Перевірте, чи це та частина.'].filter(Boolean).join(' ');
    if (!r.found) return { ...r, countNote, partsDoubt: true };
    const altText = alt ? locateIn(alt, steps.slice(1)) : null;
    return {
      ...r, note: [r.note, countNote].filter(Boolean).join(' '), countNote,
      count: { ...r.count, kind: r.count?.kind || 'parts', parts: true, short: [r.count?.short, 'у статті є виключені частини'].filter(Boolean).join('; '), ...(altText?.found && { altText: renderNode(altText.node).text }) },
    };
  }
  const alt = live || others[0];
  return {
    found: false, at: article, want: steps[0], reason: 'not_found', available: availableText('para', parts), partsDoubt: true,
    countNote: `${intro}${note && !named ? ` Якщо рахувати й виключені, це ${partName(n)}.` : ''}${alt ? (live ? ` Якщо рахувати лише чинні, ${partName(n)} — ${quote(alt)}.` : ` Можливо, її текст — у складі частини ${quote(alt)}.`) : ''} Перевірте номер частини за офіційним текстом.`,
  };
}

const articleOf = (node) => (node.type === 'article' ? node : node.parent ? articleOf(node.parent) : null);
const notesOf = (node) => (articleOf(node)?.children || []).filter((c) => c.type === 'note');
const isUnder = (node, top) => node === top || Boolean(node.parent && isUnder(node.parent, top));

/**
 * Частини чи пункту в статті немає, а після «Примітка. …» стоїть рядок, який може бути ними (#210): «2. …» — і продовження «Примітка. 1. …»,
 * і частина друга; рядок без номера — і абзац примітки, і нова частина. → знайдено із застереженням або null.
 */
function locateInNote(cur, steps) {
  const [step, ...rest] = steps;
  const article = cur.type === 'article' ? cur : null;
  if (!(step.type === 'para' && article) && !(step.type === 'point' && (article || cur.type === 'para'))) return null;
  const parts = articleOf(cur)?.children.filter((c) => c.type === 'para') || [];
  if (step.type === 'point' && !article && parts[parts.length - 1] !== cur) return null;
  for (const note of notesOf(cur)) {
    const isLine = (it) => it.kind === 'line';
    let row = note.unsureRows.find((x) => x.type === step.type && normalizeNum(x.raw) === normalizeNum(step.num));
    if (!row && step.type === 'para' && parts.length && parts.every((c) => c.rawNum == null)) {
      // Рядки після першого, що не продовжують переліку примітки.
      const free = note.items.filter(isLine).filter((it, k, all) => k > 0 && !isNumbered(it.text) && !CONTINUES_PART.test(it.text) && !ENDS_LIST.test(all[k - 1].text) && !isNumbered(all[k - 1].text));
      // Виключені після останньої частини теж мають номери: «{Частину третю … виключено}» — рядок після примітки може бути четвертою.
      row = free[Number(step.num) - Math.max(Number(parts[parts.length - 1].num), ...(article.partsGone?.keys() || [])) - 1];
    }
    if (!row) continue;
    const at = note.items.findIndex((it) => isLine(it) && it.n === row.n);
    const ends = (it) => isLine(it) && (row.type === 'para' ? PARA_RE.test(it.text) : row.type === 'point' ? PARA_RE.test(it.text) || POINT_RE.test(it.text) : true);
    let to = at + 1;
    while (to < note.items.length && !ends(note.items[to])) to++;
    const items = note.items.slice(at, to);
    const own = items.filter(isLine).map((it) => ({ n: it.n, text: it.text }));
    const node = {
      type: step.type, num: String(step.num), rawNum: row.raw ?? null, eId: `${cur.eId}__${PREFIX[step.type]}_${normalizeNum(step.num)}`, heading: null,
      lineStart: own[0].n, lineEnd: own[own.length - 1].n, own, items, children: [], notes: items.filter((it) => it.kind === 'note').map((it) => it.note), parent: cur, host: note,
    };
    const r = locateIn(node, rest);
    const what = step.type === 'para' ? 'частина' : 'пункт';
    const countNote = [`Рядок «${snippetOf(own[0].text)}» стоїть після «${snippetOf(note.own[0].text)}»: з тексту не видно, це ${nodeLabel(node)} чи продовження примітки.`, r.countNote, `Перевірте, чи це ${step.type === 'para' ? 'та' : 'той'} ${what}.`].filter(Boolean).join(' ');
    if (!r.found) return { ...r, countNote, partsDoubt: true };
    return { ...r, note: countNote, countNote, count: { kind: 'note', parts: true, short: 'рядок після примітки може бути й продовженням примітки' } };
  }
  return null;
}

/** Чому не видно, чий рядок line: після елемента x стоїть примітка про виключений (#213). */
export function cutNoteText(line, x, { parent, gone }) {
  const its = LABEL_GEN[lawType(parent)];
  const mine = LABEL_GEN[lawType(x)];
  return `Рядок «${snippetOf(line.text)}» стоїть після ${mine} («${snippetOf(x.own[0]?.text)}») і примітки «${snippetOf(gone)}»: з тексту не видно, це абзац цього ${mine}, залишок виключеного чи вже ${its && parent.num ? `${its} ${displayNum(parent.num)}` : 'інший текст'}.`;
}
/**
 * Рядки одразу після пункту x за місцем виключеного (#213): можуть бути і його абзацами, тож де x закінчується, не видно. text — усі вони разом
 * із переліком під ними; look — лише рядки, для яких look(text) — так. → {text, why} | null.
 */
export function goneTail(x, look = null) {
  const tail = x?.rawNum != null ? tailLines(x) : null;
  if (!tail?.gone || tail.newPart) return null;
  const rows = [...tail.lines, ...tail.kids.map((c) => ({ n: c.lineStart, text: renderNode(c).text }))].filter((it) => it.n >= tail.cutAt && (!look || look(it.text))).sort((p, q) => p.n - q.n);
  if (!rows.length) return null;
  const [first, last] = [rows[0], rows[rows.length - 1]].map((it) => `«${snippetOf(it.text)}»`);
  const said = `примітка «${snippetOf(tail.gone)}», і з тексту не видно, `;
  const after = LABEL_GEN[lawType(x)];
  return {
    text: rows.map((it) => it.text).join('\n'),
    why: rows.length > 1 ? `Рядки після ${after} (від ${first} до ${last}) можуть бути і його абзацами: перед ними стоїть ${said}чиї вони.` : `Рядок після ${after} (${first}) може бути і його абзацом: перед рядком стоїть ${said}чий він.`,
  };
}
const CUT_SHORT = 'рядок після примітки про виключений пункт може належати й іншому елементу';

function locateIn(scopeNode, steps) {
  let cur = scopeNode;
  let note = null;
  let countNote; // лічба абзаців непевна: є виключені або пункти «1) …» (для check_references; note читають інші інструменти)
  let count; // чим саме непевна: {kind: 'excluded' | 'whole' | 'both', short, altText?, cut?}; cut — рядок за місцем виключеного пункту (#213)
  for (const [si, step] of steps.entries()) {
    if (step.type === 'subpara') {
      let own = cur.own;
      let ownerOf = () => cur;
      let counted = new Set([cur]); // вузли, чиї рядки рахуються як абзаци cur
      // У статті без нумерованих частин абзаци — усі рядки її частин по порядку (частина з рядком «…:» і переліком під
      // ним має кілька абзаців: «абзац дванадцятий статті 1» рахує їх усі, а не лише перші рядки частин).
      if (!own.length && cur.type === 'article') {
        const owners = new Map();
        const walk = (x) => {
          for (const it of x.items) {
            if (it.kind === 'child') it.node.type !== 'note' && walk(it.node);
            else if (it.kind === 'line' && !it.sample) owners.set(it, x);
          }
        };
        for (const c of cur.children) if (c.type === 'para' && c.rawNum == null) walk(c);
        own = [...owners.keys()].map((it) => ({ n: it.n, text: it.text }));
        const byN = new Map([...owners].map(([it, x]) => [it.n, x]));
        ownerOf = (line) => byN.get(line.n) || cur;
        counted = new Set([cur, ...owners.values()]);
      } else if (cur.dotted) {
        const lines = dottedLines(cur);
        own = lines.map(({ it }) => ({ n: it.n, text: it.text }));
        const byN = new Map(lines.map(({ it, x }) => [it.n, x]));
        ownerOf = (line) => byN.get(line.n) || cur;
        counted = new Set([cur, ...byN.values()]);
      }
      const n = Number(step.num);
      const excluded = excludedSubparaLines(cur, own, counted);
      // «Абзац шостий частини другої», де в частині — вступ, пункти 1)–4) і абзац після них: разом із рядками пунктів він є (#197).
      const whole = wholeLines(cur);
      // Є ще й виключені абзаци чи пункти перед ним (примітки порталу рахують і їх) — рядок за такою лічбою може бути інший: тоді «не
      // перевірено», а не «є».
      const goneRows = excludedRows(cur);
      const gone = [...excluded, ...goneRows];
      const inWhole = Number.isInteger(n) && n > own.length ? whole?.[n - 1] : null;
      const byWhole = inWhole && !gone.some((x) => x <= inWhole.n) ? inWhole : null;
      const rows = rowsLabel(cur);
      // «5) … . / Абзац.»: рядок після підпункту може бути і його абзацом, і абзацом пункту (#209).
      const tail = !byWhole && n > own.length && !gone.length ? tailLines(cur) : null;
      const late = tail?.lines[n - tail.from - 1];
      if (!byWhole && !late && (!Number.isInteger(n) || n < 1 || n > own.length)) {
        // За лічбою з виключеними абзац з таким номером може бути — «немає» не доведено (правило 8).
        if (n > own.length && gone.length) {
          countNote = `${own.length ? `Чинних абзаців тут ${own.length}${whole ? ` (разом із рядками пунктів — ${whole.length})` : ''}` : 'Окремих чинних абзаців сервер тут не виділив'}, але є виключені (лишилися примітки). ${COUNT_WHY}за такою лічбою абзац з цим номером може бути. Звірте з офіційним текстом.`;
        }
        return { found: false, at: cur, want: step, reason: 'not_found', available: own.length ? `Абзаців у цьому елементі: ${own.length}${whole ? ` (разом із рядками пунктів — ${whole.length})` : ''}` : 'Окремих абзаців немає', countNote };
      }
      const line = byWhole || late || own[n - 1];
      const other = !byWhole && whole?.[n - 1] && whole[n - 1].n !== line.n ? whole[n - 1] : null;
      if (late) {
        const [mine, its] = [cur, tail.parent].map((x) => LABEL_GEN[lawType(x)]);
        const after = `${tail.last ? 'останнього ' : ''}${mine}`;
        if (tail.gone && line.n >= tail.cutAt) {
          countNote = `${cutNoteText(line, cur, tail)} Перевірте, чи це той абзац.`;
          count = { kind: 'tail', short: CUT_SHORT };
        } else {
          countNote = `Рядок «${snippetOf(line.text)}» стоїть після ${after} («${snippetOf(cur.own[0]?.text)}»): з тексту не видно, це абзац цього ${mine} чи вже ${its} ${displayNum(tail.parent.num)}. Перевірте, чи це той абзац.`;
          count = { kind: 'tail', short: `рядок після ${after} може належати й ${LABEL_DAT[lawType(tail.parent)]}` };
        }
      } else if (byWhole) {
        countNote = `Якщо рахувати абзаци разом із ${rows}, як у примітках порталу, це «${snippetOf(line.text)}», а без них ${own.length ? `абзаців тут ${own.length}` : 'окремих абзаців тут немає'}. Перевірте, чи це той абзац.`;
        count = { kind: 'whole', short: cur.type === 'article' ? 'рахунок по всій статті, разом із рядками частин' : 'рахунок разом із рядками пунктів' };
      } else if (other) {
        const sure = !gone.some((x) => x <= other.n);
        countNote = `Абзаци тут рахують по-різному: без рядків пунктів («1) …», «а) …») це «${snippetOf(line.text)}», а разом із ними, як у примітках порталу, — ${sure ? `«${snippetOf(other.text)}»` : 'інший рядок (є ще й виключені)'}. Перевірте, чи це той абзац.`;
        count = { kind: 'both', short: 'разом із рядками пунктів це інший абзац', ...(sure && { altText: other.text }) };
      }
      if (!byWhole && !other && goneRows.some((x) => x <= line.n)) {
        countNote = 'Перед цим абзацом є виключені пункти (лишилися примітки). Примітки порталу рахують і їх — тоді абзац з цим номером інший. Перевірте, чи це той абзац.';
        count = { kind: 'excluded', short: 'перед ним є виключені пункти' };
      }
      if (countNote) note = [note, countNote].filter(Boolean).join(' ');
      if (excluded.some((x) => x <= line.n)) {
        const why = `Перед цим абзацом є виключені абзаци (лишилися примітки). ${COUNT_WHY}тоді абзац з цим номером інший. Перевірте, чи це той абзац.`;
        countNote = [countNote?.replace(/ Перевірте, чи це той абзац\.$/u, ''), why].filter(Boolean).join(' ');
        count = { ...count, kind: count?.kind || 'excluded', short: [count?.short, 'перед ним є виключені абзаци'].filter(Boolean).join('; ') };
      }
      const items = [{ kind: 'line', n: line.n, text: line.text }];
      // Примітки про зміни, що стоять одразу після абзацу, стосуються саме його.
      const host = byWhole ? line.host : late ? tail.parent : ownerOf(line);
      const at = host.items.findIndex((it) => it.kind === 'line' && it.n === line.n);
      // Той самий рядок, коли названо вищий елемент («абзац третій пункту 73.2»): теж не видно, чи не залишок це виключеного.
      if (!countNote && host.items[at]?.cutFrom) {
        const x = host.items[at].cutFrom;
        countNote = `${cutNoteText(line, x, { parent: host, gone: x.cutNote })} Перевірте, чи це той абзац.`;
        note = [note, countNote].filter(Boolean).join(' ');
        count = { kind: 'excluded', cut: true, short: CUT_SHORT };
      }
      // Перед абзацом є виключені абзаци, від яких лишилися примітки: примітки порталу й акти про зміни часто рахують і їх
      // — тоді «абзац N» інший. Не видаємо одну лічбу за безсумнівну (правило 8).
      if (host === cur && host.items.slice(0, Math.max(at, 0)).some((it) => it.kind === 'note' && EXCLUDED_SUBPARA_NOTE.test(noteText(it.note)))) {
        note = [note, `Перед цим абзацом у «${nodePath(cur)}» є виключені абзаци (лишилися примітки). Сервер рахує лише чинні абзаци; примітки порталу й акти про зміни часто рахують і виключені — тоді абзац з цим номером інший. Перевірте, чи це той абзац.`].filter(Boolean).join(' ');
      }
      // Рядки зразка оформлення після абзацу («…, наприклад:» / «Додаток 5» / «до Правил …») — частина цього абзацу; примітка після
      // них — теж його («{Абзац другий пункту 87 …}» стоїть після зразка).
      for (let j = at + 1; at >= 0 && j < host.items.length && (host.items[j].kind === 'note' || host.items[j].sample); j++) items.push(host.items[j]);
      const sub = {
        type: 'subpara', num: String(n), rawNum: null, eId: `${cur.eId}__subpara_${n}`, heading: null,
        lineStart: line.n, lineEnd: line.n, own: [{ n: line.n, text: line.text }], items, children: [], notes: items.filter((it) => it.kind === 'note').map((it) => it.note), parent: cur,
        ...((byWhole || late) && { host }), // елемент, у якому стоїть рядок (номер — за лічбою parent)
      };
      cur = sub;
      continue;
    }
    if (step.type === 'para' && cur.type === 'article') {
      const r = locatePart(cur, steps.slice(si));
      if (r) return r;
    }
    // «Примітка до пункту 3 частини першої статті 46» — примітка посеред частини (#210).
    if (step.type === 'note' && cur.type !== 'article') {
      const inside = notesOf(cur).filter((x) => x.inside && isUnder(x.inside, cur));
      if (inside.length === 1) {
        cur = inside[0];
        continue;
      }
    }
    const { all, found } = findChild(cur, step);
    if (!found.length) {
      const r = locateInNote(cur, steps.slice(si));
      if (r) return r;
    }
    // «Прикінцеві положення» статтею закону: елементи «1.», «3¹.» закон називає пунктами, а в розборі вони — частини
    // (стаття з нумерацією «N.»). «Пункт 8 статті 17» — це її «8.», а не «8)» усередині «6.» (той — «підпункт 8 пункту 6»).
    // В іншій статті — лише якщо пунктів у ній немає зовсім.
    const final = isFinalArticle(cur);
    if (step.type === 'point' && cur.type === 'article' && (final || !all.length)) {
      const asParas = findChild(cur, { ...step, type: 'para' });
      const numbered = asParas.all.filter((c) => c.rawNum != null);
      const paras = asParas.found.filter((c) => c.rawNum != null);
      if (!paras.length && numbered.length) {
        if (!found.length) return { found: false, at: cur, want: step, reason: 'not_found', available: availableText('point', numbered) };
        // «9.» у статті немає, а «9)» є всередині іншого пункту: не видаємо його за названий, але й не кажемо «немає».
        return {
          found: false, at: cur, want: step, reason: 'ambiguous',
          available: `Пункту «${displayNum(step.num)}.» у статті немає, а «${displayNum(step.num)})» є лише всередині іншого пункту: ${found.slice(0, 10).map(nodePath).join('; ')}. Уточніть посилання (підпункт якого пункту)`,
        };
      }
      if (paras.length > 1) {
        return { found: false, at: cur, want: step, reason: 'ambiguous', available: `Таких елементів кілька: ${paras.slice(0, 10).map(nodePath).join('; ')}. Уточніть посилання` };
      }
      // «2¹.» портал пише злито — «21.»; якщо в іншому пункті є справжній «21)», з «пункт 21» не видно, котрий із них названо.
      if (paras.length === 1 && found.length && /^\d+$/.test(normalizeNum(step.num)) && normalizeNum(paras[0].num) !== normalizeNum(step.num)) {
        return {
          found: false, at: cur, want: step, reason: 'ambiguous',
          available: `У базі злито номер «${displayNum(paras[0].num)}.» (записано «${paras[0].rawNum}.»), а «${displayNum(step.num)})» є всередині іншого пункту: ${[paras[0], ...found.slice(0, 10)].map(nodePath).join('; ')}. Уточніть посилання`,
        };
      }
      if (paras.length === 1) {
        cur = paras[0];
        note = `Пункти статті ${displayNum(paras[0].parent.num)} пронумеровано «1.», «2.», як частини, — тому в шляху цей пункт названо частиною ${displayNum(paras[0].num)}.`;
        continue;
      }
    }
    // Її «1)», «2)» … — підпункти цього пункту: «підпункт 21 пункту 6 статті 17».
    if (step.type === 'subpoint' && cur.type === 'para' && isFinalArticle(cur.parent)) {
      const asPoints = findChild(cur, { ...step, type: 'point' });
      if (asPoints.found.length === 1) {
        cur = asPoints.found[0];
        continue;
      }
      if (asPoints.found.length > 1) {
        return { found: false, at: cur, want: step, reason: 'ambiguous', available: `Таких елементів кілька: ${asPoints.found.slice(0, 10).map(nodePath).join('; ')}. Уточніть посилання` };
      }
      if (!found.length && asPoints.all.length) {
        return { found: false, at: cur, want: step, reason: 'not_found', available: availableText('subpoint', asPoints.all) };
      }
    }
    // «Пункт «б» статті 28» без частини: в одній частині «б)» є, а в іншій — непевна: теж «неоднозначно».
    // Так само «підпункт «в» пункту 9» поза статтями: «в)» може бути й під «б)» (letterPlace).
    const outside = step.type === 'subpoint' && cur.type === 'point' && !inPart(cur);
    const unsure = found.length > 1 ? [] : step.type === 'point' ? unsureLetters(cur, step) : outside ? [cur, ...cur.children].flatMap(unsureItems).filter((x) => normalizeNum(x.num) === normalizeNum(step.num)) : [];
    if (found.length === 1 && !unsure.length) {
      cur = found[0];
      continue;
    }
    // «2) …; / {Пункт 3 … виключено} / Абзац: / а) …»: «підпункт «а» пункту 2» стоїть під рядком, про який не видно, чий він (#213).
    const under = !found.length ? tailLines(cur) : null;
    const kid = under?.kids.filter((c) => typeMatches(c.type, step.type) && normalizeNum(c.num) === normalizeNum(step.num));
    if (kid?.length === 1) {
      countNote = `${cutNoteText(under.lines[0], cur, under)} Під ним стоїть ${stepLabel(step)}. Перевірте, чи це той елемент.`;
      if (steps[steps.indexOf(step) + 1]?.type !== 'subpara') note = [note, countNote].filter(Boolean).join(' '); // «абзац N» додасть сам
      count = { kind: 'tail', short: CUT_SHORT };
      cur = kid[0];
      continue;
    }
    // «а) власні повноваження: / 1) …; / 2) …»: підпункти пункту «а» закон і примітки порталу часом називають пунктами частини («{Пункт 2
    // частини першої статті 36 …}» у 280/97-вр). Не «немає», але й не «є»: названо інший вид елемента, під якою він літерою — не сказано.
    const nested = !found.length && step.type === 'point' ? numberedUnderLetters(cur, step) : [];
    if (nested.length) {
      return {
        found: false, at: cur, want: step, reason: 'ambiguous',
        available: `Пункти тут позначено літерами, а «${displayNum(step.num)})» є серед їхніх підпунктів: ${nested.slice(0, 10).map(nodePath).join('; ')}. Уточніть посилання (підпункт якого пункту)`,
      };
    }
    if (unsure.length) return { found: false, at: cur, want: step, reason: 'ambiguous', available: unsureText(unsure[0]) };
    if (!found.length) return { found: false, at: cur, want: step, reason: 'not_found', available: availableText(step.type, all) };
    // «§ 50 глави 5»: у Регламенті глави нумеруються в кожному розділі заново, а параграфи — наскрізно. Якщо решту посилання
    // можна знайти лише в одному з однойменних елементів, а в решті її немає зовсім, — це він. Лише для глав, розділів,
    // підрозділів і книг і лише коли в решті посилання є не тільки абзац: «абзац другий пункту 3» (пункт 3 є в кількох
    // параграфах) чи «абзац перший глави 2» так не вгадуємо — наявність абзацу не доводить, про який елемент ідеться.
    // Якщо в іншому кандидаті решта посилання неоднозначна («пункт 1 глави 2»: у главі 2 розділу 4 пункт 1 є в кількох
    // параграфах) — це теж можливий збіг, тож відповідь «неоднозначно».
    // Главу вибираємо за рештою посилання без кінцевих абзаців («абзац п'ятий пункту 3 глави 2» — за пунктом 3: кількість
    // абзаців нічого не доводить), абзаци шукаємо вже у вибраній.
    const rest = steps.slice(si + 1);
    let core = rest.length;
    while (core > 0 && rest[core - 1].type === 'subpara') core--;
    if (core > 0 && ['chapter', 'section', 'subsection', 'book'].includes(step.type)) {
      const tries = found.map((c) => locateIn(c, rest.slice(0, core)));
      const hit = tries.filter((r) => r.found);
      if (hit.length === 1 && !tries.some((r) => !r.found && r.reason === 'ambiguous')) {
        const chosen = found[tries.indexOf(hit[0])];
        const pick = locateIn(chosen, rest);
        if (!pick.found) return pick;
        const why = `${stepLabel(step)} є в кількох місцях; знайдено за рештою посилання: ${nodePath(pick.node)}.`;
        return { found: true, node: pick.node, note: [note, why, pick.note].filter(Boolean).join(' '), countNote: pick.countNote, count: pick.count, cutTail: pick.cutTail };
      }
    }
    return {
      found: false, at: cur, want: step, reason: 'ambiguous',
      available: `Таких елементів кілька: ${found.slice(0, 10).map(nodePath).join('; ')}. Уточніть посилання`,
    };
  }
  // Сама непевна «б)» чи рядок після неї: якщо «б)» — уже пункт частини, то пункту «а» вони не належать (а частині — належать у будь-якому разі).
  const tail = cur.type === 'subpara' && Number(cur.num) > 1 ? unsureIn(cur.parent) : null;
  const doubt = unsureIn(cur) || (tail && tail.lineStart <= cur.lineStart ? tail : null);
  if (doubt) return { found: false, at: cur.parent, want: steps[steps.length - 1], reason: 'ambiguous', available: unsureText(doubt) };
  const cutTail = goneTail(cur);
  if (cutTail) note = [note, `${cutTail.why} Перевірте, чи тут увесь ${LABEL[lawType(cur)]}.`].filter(Boolean).join(' ');
  return { found: true, node: cur, note, countNote, count, cutTail };
}

// Проміжок, який знає лише сам акт (#271): «підпунктів «а» – «в» пункту 2», «статті 41-1 – 41-3», «розділів II – IV».
const RANGE_IN_REF = /^(.*?)(\S+) (\S+) – (\S+)(?=\s|$)(?!.* – )/u;
/** Елементи переліку акта від вузла a до вузла b разом; не в одному переліку чи не за порядком — null. */
function siblingsBetween(a, b) {
  const up = (node) => {
    const out = [node.parent];
    while (isContainer(out.at(-1)?.type) && out.at(-1).parent) out.push(out.at(-1).parent);
    return out;
  };
  const above = up(b);
  const top = a.type === b.type && up(a).find((x) => above.includes(x));
  if (!top) return null;
  const all = descendantsOfType(top, a.type).filter((x) => x.rawNum != null && Boolean(x.dotted) === Boolean(a.dotted) && isLetterNum(x.num) === isLetterNum(a.num));
  const [from, to] = [all.indexOf(a), all.indexOf(b)];
  return from >= 0 && to > from ? all.slice(from, to + 1) : null;
}

/** «41», «41-2», «172-1-1», «IV» → [41, 0, 0], [41, 2, 0], [172, 1, 1], [4, 0, 0]; інше («13-а», «4.2») — null. */
function numberParts(num) {
  const [n, ...sup] = normalizeNum(num).split('-');
  const parts = [containerValue(n), ...sup.map(Number)];
  return parts[0] && parts.length < 4 && parts.every(Number.isInteger) ? [...parts, 0, 0].slice(0, 3) : null;
}
/** Номери, яких бракує між p і q (numberParts), проміжками [від, до]: 41-2, 41-4 → 41-3; 41-1, 43 → 42; II, IV → III. Чи було 41-1 між 41 і 42, не видно. */
function skippedNumbers(p, q) {
  const runs = [];
  const main = q[0] - (q[1] ? 0 : 1);
  if (main > p[0]) runs.push([[p[0] + 1, 0], [main, 0]]);
  const sup = p[0] === q[0] ? p[1] + 1 : 1;
  if (q[1] - (q[2] ? 0 : 1) >= sup) runs.push([[q[0], sup], [q[0], q[1] - (q[2] ? 0 : 1)]]);
  return runs;
}
/**
 * Номери елементів проміжку a – b частинами (numberParts). База пише 41¹ як «411», і без статті 42 далі структура його не відновлює: такий номер читаємо
 * за попереднім і межами проміжку. Можна прочитати двояко чи не за зростанням — null.
 */
function rangeNumbers(nodes, a, b) {
  const below = (p, q) => {
    const k = p.findIndex((v, n) => v !== q[n]);
    return k >= 0 && p[k] < q[k];
  };
  const [lo, hi] = [numberParts(a), numberParts(b)];
  if (!lo || !hi || !below(lo, hi)) return null;
  const out = [lo];
  for (const { num } of nodes.slice(1, -1)) {
    const prev = out.at(-1);
    const glued = String(num).match(/^\d+$/) && String(num).startsWith(String(prev[0])) ? [prev[0], Number(String(num).slice(String(prev[0]).length)), 0] : null;
    const fits = [numberParts(num), glued].filter((p) => p && below(prev, p) && below(p, hi));
    const next = fits.find((p) => !skippedNumbers(prev, p).length) || (fits.length === 1 && fits[0]);
    if (!next) return null;
    out.push(next);
  }
  return [...out, hi];
}
const toRoman = (n) => ['', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'][Math.floor(n / 10) % 10] + ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10];

/**
 * Посилання з проміжком → окремі: «підпунктів «а» – «в» пункту 2» → «а», «б», «в» — рівно ті, що стоять у переліку самого акта («а-1» теж). Літери, які в
 * переліках часто пропускають («ґ», «є», «і», «ї», «й», «ь», «щ»), якщо їх немає, не згадуємо; іншої літери чи номера немає — error: могли виключити, тож не «немає».
 * Перелік не видно (краю немає, неоднозначно) — самі краї, а решта — error. Посилання без проміжку — саме воно.
 * @returns {Array<{ref: string, error?: string}>}
 */
export function rangeRefs(doc, ref, { title = null } = {}) {
  const m = ref.match(RANGE_IN_REF);
  if (!m) return [{ ref }];
  const [all, lower, elem, a, b] = m;
  const tail = ref.slice(all.length);
  const one = (num) => `${lower}${elem} ${num}${tail}`;
  const [x, y] = [a, b].map((num) => locate(doc, `${elem} ${num}${tail}`, { title }));
  const nodes = x.found && y.found ? siblingsBetween(x.node, y.node) : null;
  const out = [{ num: a }];
  const letters = /^«/u.test(a); // римський номер розділу — теж літери
  const numbers = nodes && !letters ? rangeNumbers(nodes, a, b) : null;
  const say = (error) => `${error}. Звірте з офіційним текстом.`;
  if (nodes && letters) {
    for (const [k, node] of nodes.entries()) {
      if (!k) continue;
      const [from, to] = [nodes[k - 1].num, node.num];
      for (const c of skippedLetters(from, to)) out.push({ num: `«${c}»`, error: say(`у переліку акта між «${from}» і «${to}» літери «${c}» немає — можливо, її виключено`) });
      out.push({ num: k === nodes.length - 1 ? b : `«${node.num}»` });
    }
  } else if (numbers) {
    const roman = /^\p{L}/u.test(a);
    const named = ([n, ...sup]) => [roman ? toRoman(n) : n, ...sup.filter(Boolean)].join('-');
    for (const [k, num] of numbers.entries()) {
      if (!k) continue;
      const between = `в акті між ${k > 1 ? named(numbers[k - 1]) : a} і ${k === numbers.length - 1 ? b : named(num)}`;
      for (const run of skippedNumbers(numbers[k - 1], num)) {
        const [from, to] = run.map(named);
        const c = from === to ? from : `${from} – ${to}`;
        out.push({ num: c, error: say(`${between} ${from === to ? 'номера' : 'номерів'} ${c} немає — можливо, виключено`) });
      }
      out.push({ num: k === numbers.length - 1 ? b : named(num) });
    }
  } else {
    const gone = [[x, a], [y, b]].filter(([r]) => !r.found).map(([, num]) => num).join(' і ');
    const why = gone ? `${gone} у переліку акта сервер не знайшов` : nodes ? 'їхню нумерацію в акті сервер не розібрав' : 'в акті вони стоять не в одному переліку';
    out.push({ num: b }, { num: `${a} – ${b}`, error: `Елементів між ${a} і ${b} не звірено: ${why}. Звірте з офіційним текстом.` });
  }
  const seen = new Set();
  return out.filter(({ num }) => !seen.has(num) && seen.add(num)).flatMap(({ num, error }) => (error ? [{ ref: one(num), error }] : rangeRefs(doc, one(num), { title })));
}

/** Текст елемента (без приміток про зміни) і примітки окремо. */
export function renderNode(node) {
  const text = [];
  const notes = [];
  const walk = (n) => {
    for (const it of n.items) {
      if (it.kind === 'line' || it.kind === 'heading') text.push(it.text);
      else if (it.kind === 'note') notes.push(it.note.text);
      else if (it.kind === 'child') walk(it.node);
    }
  };
  walk(node);
  return { text: text.join('\n'), notes };
}

/**
 * Знаходить елемент за посиланням.
 * countNote (і count — коротко, чим саме) — лічба абзаців непевна, бо в елементі є виключені чи рядки пунктів: знайдений абзац може бути
 * не тим, а незнайдений — бути
 * (тоді й unverifiable: «не перевірено», а не «немає»).
 * inDoc — назва затвердженого документа, якщо його вибрано серед кількох (див. finish).
 * @returns {{found:true, node, eId, path, text, notes, scopeNote?, countNote?, count?, inDoc?, cutTail?} | {found:false, error, unverifiable?, countNote?}}
 */
export function locate(doc, ref, { title = null } = {}) {
  const parsed = parseReference(ref);
  return parsed.ok ? locateParsed(doc, parsed, title) : { found: false, error: parsed.error };
}

const unreadCache = new WeakMap();
const UNREAD_TYPES = ['article', 'para', 'point', 'subpoint'];
/** Рядки з номером («16. …», «16) …», «Стаття 16. …»), які розбір не зробив елементами: у незакритій примітці, у таблиці, у незвичному оформленні. */
function unreadRows(doc) {
  if (!unreadCache.has(doc)) {
    const read = new Set(); // рядки елементів, а також приміток до статей: «4. …» у примітці — не частина статті
    const walk = (node) => {
      read.add(node.lineStart);
      if (node.type === 'note') for (let n = node.lineStart; n <= node.lineEnd; n++) read.add(n);
      node.children.forEach(walk);
    };
    [doc.root, ...doc.attachments].forEach(walk);
    const rows = [];
    for (const l of doc.lines) {
      const m = !read.has(l.n) && !l.quoted && l.text.match(/^\s*(?:\{[^{}]*\}\s*)?(стаття\s*)?(\d+(?:\s*[-‐-―]\s*\d+)?)\s*([.)])(?!\d)/iu);
      if (m) rows.push({ n: l.n, text: l.text, num: normalizeNum(m[2]), article: Boolean(m[1]), mark: m[3] });
    }
    unreadCache.set(doc, { rows, read });
  }
  return unreadCache.get(doc);
}

const unreadText = (step, row) => `${upFirst(stepLabel(step))}: не вдалося прочитати — у тексті є рядок «${snippetOf(row.text)}», але окремим елементом сервер його не виділив; перевірте за офіційним текстом.`;

/**
 * Те саме перед вставкою («доповнити пунктом 4», «пунктом 3¹»), коли місце at уже відоме, а елемента type num серед його елементів немає: рядок
 * з цим номером там є — отже, елемент може вже бути. Повертає пояснення або null.
 */
export function unreadChild(doc, at, type, num) {
  const { rows, read } = unreadRows(doc);
  const want = normalizeNum(num);
  const to = at.type === 'body' ? (doc.attachments[0]?.lineStart ?? Infinity) - 1 : at.lineEnd;
  const here = (n) => n >= at.lineStart && n <= to;
  const dotted = /\d\.\d/.test(want);
  if (!dotted && !UNREAD_TYPES.includes(type)) return null; // «4) …» — не глава 4
  const row = dotted
    ? doc.lines.find((l) => here(l.n) && !l.quoted && !read.has(l.n) && normalizeNum(l.text.match(DOTTED_HEAD)?.[1] || '') === want)
    : rows.find((x) => here(x.n) && x.num === want && x.article === (type === 'article') && (type !== 'para' || x.mark === '.'));
  return row ? unreadText({ type, num }, row) : null;
}

/**
 * Елемента не знайдено, а рядок із його номером у тому самому місці тексту є — розбір лише не виділив його («4. Витяг …» у незакритій примітці,
 * «7.» окремою клітинкою таблиці, «1.1) …» у статті з крапковою нумерацією). «Немає» було б неправдою (правило 8): повертає пояснення з цим рядком.
 * Елемент знайдено, місце неоднозначне чи такого рядка немає — null.
 */
export function unreadRow(doc, ref, { title = null } = {}) {
  const parsed = parseReference(ref);
  const r = parsed.ok ? locateParsed(doc, parsed, title) : null;
  if (!r || r.found || r.ambiguous || r.unverifiable || !r.at || !/^\d/.test(r.want?.num || '')) return null;
  const want = normalizeNum(r.want.num);
  if (!/\d\.\d/.test(r.want.num)) {
    if (!UNREAD_TYPES.includes(r.want.type)) return null;
    // Основний текст: до першого затвердженого документа, якщо його названо («пункт 7 постанови»), інакше — весь текст, як і locate.
    const body = r.at.type === 'body';
    const from = body ? 0 : r.at.lineStart;
    const to = !body ? r.at.lineEnd : parsed.steps[0].type === 'body' && doc.attachments.length ? doc.attachments[0].lineStart : Infinity;
    const row = unreadRows(doc).rows.find((x) => x.n >= from && x.n <= to && x.num === want && x.article === (r.want.type === 'article') && (r.want.type !== 'para' || x.mark === '.'));
    return row ? unreadText(r.want, row) : null;
  }
  // Портал пише маленьку цифру й злито: «141.2)» — це 14¹.2. Навпаки («14.1.1-1.» для «14.1.11») — інший номер.
  const isIt = (head) => head === want || (!/-/.test(head) && head === want.replace(/-/g, ''));
  const whole = r.at.type === 'body'; // документа не названо — дивимося весь текст, як і locate
  const line = doc.lines.find((l) => (whole || (l.n >= r.at.lineStart && l.n <= r.at.lineEnd)) && isIt(normalizeNum(l.text.match(DOTTED_HEAD)?.[1] || '')));
  return line ? `${whole ? 'У тексті' : `У «${nodePath(r.at)}»`} є рядок «${snippetOf(line.text)}», але окремим елементом сервер його не виділив — ${stepLabel(r.want)} не перевірено. Звірте з офіційним текстом.` : null;
}

/**
 * «Пункт 421.2 статті 421», а в тексті «Стаття 42-1.», «42-1.2.»: людина чи PDF злили маленьку цифру з номером статті — це пункт 42¹.2 (#227).
 * Лише коли статті 421 в акті немає й не було або названо саму статтю 42¹. Останню частину («14.1.11» — 14.1.1¹?) так не читаємо: звичайний
 * підпункт 14.1.11 могли виключити.
 * @returns {{loc, step, read}|null} loc — знайдене, step — крок посилання з крапковим номером, read — той самий крок із прочитаним номером
 */
function fusedArticle(doc, parsed, title = null) {
  const step = parsed.steps.findLast((x) => /\./.test(x.num));
  if (parsed.id || !step) return null;
  const first = normalizeNum(step.num).split('.')[0];
  const scopes = [doc.root, ...doc.attachments];
  const nodes = scopes.flatMap((x) => [...descendantsOfType(x, 'article'), ...dottedDescendants(x)]);
  const heads = [...new Set(nodes.map((c) => normalizeNum(c.rawNum).split('.')[0]))].filter((h) => h.includes('-') && h.replace(/-/g, '') === first);
  if (heads.length !== 1) return null;
  const article = parsed.steps.find((x) => x.type === 'article');
  const named = article && normalizeNum(article.num) === heads[0];
  const taken = nodes.some((c) => [c.num, c.rawNum].some((v) => normalizeNum(v).split('.')[0] === first)) || scopes.some((x) => isExcludedStep(x, { type: 'article', num: first }));
  if (!named && (taken || (article && normalizeNum(article.num) !== first))) return null;
  const read = (x) => ({ ...x, num: [heads[0], ...normalizeNum(x.num).split('.').slice(1)].join('.') });
  const steps = parsed.steps.map((x) => ((x === article || /\./.test(x.num)) && normalizeNum(x.num).split('.')[0] === first ? read(x) : x));
  const loc = locateParsed(doc, { ...parsed, steps }, title);
  return loc.found ? { loc, step, read: read(step) } : null;
}

/**
 * locate для того, хто просить один елемент і читає відповідь (get_act_text): «421.2» — це 42¹.2, і відповідь каже, як прочитано номер (scopeNote).
 * Перевірка змін і check_references беруть locate: там злитий номер — «перевірте номер» (lostSup), а не «є».
 */
export function locateFused(doc, ref) {
  const r = locate(doc, ref);
  const parsed = parseReference(ref);
  const head = !r.found && !r.ambiguous && parsed.ok ? headAsPoint(doc, parsed) : null;
  if (head) return { ...head.loc, scopeNote: [`${goneHead(head)}.`, head.loc.scopeNote].filter(Boolean).join(' ') };
  const alt = !r.found && !r.ambiguous && parsed.ok ? fusedArticle(doc, parsed) : null;
  if (!alt) return r;
  const note = `Номер «${alt.step.num}» прочитано як ${displayNum(alt.read.num)}: у тексті — «${alt.read.num}.».`;
  return { ...alt.loc, scopeNote: [note, alt.loc.scopeNote].filter(Boolean).join(' ') };
}

// ─── Статті без слова «Стаття» (#203) ────────────────────────────────

const sources = new WeakMap(); // розбір → текст, з якого його зроблено
const bareDocs = new WeakMap();

/**
 * Той самий текст, де «N. …» верхнього рівня — статті, а їхні рядки — частини: лише в документах, у яких немає жодної «Стаття N». Номери рядків ті
 * самі, що й у doc, тож чернетка змін працює з обома. Немає таких документів — null.
 */
function bareDoc(doc) {
  if (!bareDocs.has(doc)) {
    const bare = new Set([doc.root, ...doc.attachments].flatMap((s, i) => (descendantsOfType(s, 'article').length ? [] : [i])));
    const alt = bare.size && sources.has(doc) ? parseStructure(sources.get(doc), { bareArticles: bare }) : null;
    const same = alt && alt.attachments.length === doc.attachments.length && alt.attachments.every((a, i) => a.lineStart === doc.attachments[i].lineStart);
    bareDocs.set(doc, same ? alt : null);
  }
  return bareDocs.get(doc);
}

const BARE_ACT = /^(?:указ|закон)(?!\p{L})/iu;
/** «Закон … Про внесення змін (зміни, доповнення) …»: там пункти, а «N. …» бувають і з нового тексту інших актів. */
const AMENDING_LAW = /^про\s+внесення\s+(?:змін[иу]?|доповнен(?:ь|ня))(?!\p{L})/iu;
/** Назва самого акта («Указу Президента України», «Закон України «Про …»»), а не документа, який він затвердив («Доктрини …», «Кодексу …»). */
const OWN_WORD = /^(?:зу|(?:закон|указ|декрет|наказ)(?:у|ом|а|і)?|постанов(?:а|и|і|у|ою)|(?:розпорядженн|рішенн)(?:я|ю|ям|і))$/iu;
const ownTitle = (title) => /^[«"“„\s]*про\s/iu.test(title) || title.trim().split(/\s+/u).slice(0, 2).some((w) => OWN_WORD.test(stripPunct(w)));
/** Кінець статей самого акта: підпис, гриф чи додаток, хоч би їх записано не окремим рядком («ЗАТВЕРДЖЕНО Указом Президента …»). */
const BARE_END = /^(?:ЗАТВЕРДЖЕН\p{Lu}*(?!\p{L})|(?:ДОДАТОК|Додаток)(?!\p{L})|(?:Президент України|Голова Верховної Ради(?: України)?)(?:\s+[\p{Lu}.'’\s-]+)?$)/u;
/** «Статут …», «Дисциплінарний статут …»; не «Зміни до Статуту» і не «Додаток 1 до Статуту». */
const isStatute = (scope) => scope.type === 'attachment' && scope.annex == null
  && [scope.nameKey, scope.heading].some((s) => String(s || '').toLowerCase().split(/[^\p{L}'’]+/u).filter(Boolean).slice(0, 3).includes('статут'));
/** Примітка бази сама називає елемент статтею: «{Частину другу статті 29 виключено …}», а не «{Із змінами … ст.38}». */
const noteNames = (word) => new RegExp(String.raw`^\{\s*(?:[^{}№]*?\s)?${word}\p{L}{0,3}\s+\d[^{}№]*?(?:доповнен|виключен|в\s+редакції|із\s+змінами|змінен|втрат)`, 'iu');
const NOTE_NAMES_ARTICLE = noteNames('статт');
const NOTE_NAMES_POINT = noteNames('пункт');

/**
 * Чи «N. …» у цьому документі — статті: указ, закон, затверджений законом статут або документ, статті якого так називають примітки бази. Постанова,
 * порядок, положення — ні: там це пункти.
 */
function hasBareArticles(doc, scope) {
  if (scope.type === 'body' || isStatute(scope)) {
    const kind = doc.root.kindLabel || doc.lines.filter((l) => l.text.trim()).slice(0, 8).map((l) => l.text.trim()).find((t) => /^(?:указ|закон|постанова|розпорядження|наказ|рішення)(?!\p{L})/iu.test(t));
    const amending = scope.type === 'body' && /^закон/iu.test(kind || '') && doc.lines.filter((l) => l.text.trim()).slice(0, 8).some((l) => AMENDING_LAW.test(l.text.trim()));
    if (BARE_ACT.test(kind || '') && !amending) return true;
  }
  // Одна примітка серед багатьох про пункти («{Абзац перший статті 69 …}» у додатку до порядку) — описка бази, а не доказ.
  let balance = 0;
  const walk = (x) => x.items.forEach((it) => {
    if (it.kind === 'child') return walk(it.node);
    const note = it.kind === 'note' ? noteText(it.note).trim() : '';
    if (NOTE_NAMES_ARTICLE.test(note)) balance++;
    else if (NOTE_NAMES_POINT.test(note)) balance--;
  });
  walk(scope);
  return balance > 0;
}

/** «6. …» перед «2. …» — рядок нового тексту чи переліку, а не стаття 6. Номер із маленькою цифрою база пише злито («33.» = 3³) — не рахуємо. */
const outOfOrder = (scope, article, step) => {
  const all = descendantsOfType(scope, 'article');
  return !String(step.num).includes('-') && all.slice(all.indexOf(article) + 1).some((a) => leadingInt(a.num) < leadingInt(article.num));
};

/**
 * «Стаття 2 Указу», а в тексті — «2. …» без слова «Стаття». «Є» (шлях каже, як це записано) — для статті самого указу чи закону або названого
 * статуту. Постанова чи порядок — «перевірте: у Порядку немає статей, є пункт 5»; документа не названо, а стаття лише в затвердженому статуті чи далі,
 * після підпису, — теж «перевірте». Документ, де є справжні «Стаття N», — як завжди: null.
 */
function locateBare(doc, parsed, title) {
  const alt = bareDoc(doc);
  if (!alt) return null;
  const { steps } = parsed;
  const step = steps.find((x) => x.type === 'article');
  const docTitle = title || parsed.title;
  const other = steps[0].type !== 'attachment' && docTitle && !ownTitle(docTitle);
  const byTitle = other ? pickByTitle(alt.attachments, docTitle) : null;
  if (other && !byTitle) return null; // названо документ, якого тут не знайдено, — стаття самого акта ні до чого
  const check = (error, noArticles, at) => ({ found: false, unverifiable: true, at, error, noArticles });
  const answer = (r, scope) => {
    let article = r.node;
    while (article && !article.bare) article = article.parent;
    if (!article) return null;
    const num = displayNum(article.num);
    // «1. …» у розділі I закону про внесення змін — пункт розділу, а не стаття; у статуті статті стоять у розділах і главах.
    const sure = hasBareArticles(alt, scope) && !(scope.type === 'body' && article.parent !== scope);
    if (sure && !outOfOrder(scope, article, step)) return { ...r, bare: num };
    if (sure) return check(`У тексті є рядок «${num}.», але він стоїть не за порядком номерів: звірте, чи це стаття ${num}.`, `рядок «${num}.» стоїть не за порядком номерів`, scope);
    const where = scope.type === 'body' ? (doc.root.kindLabel ? `В акті («${doc.root.kindLabel}»)` : 'В акті') : `У документі «${attachmentLabel(scope)}»`;
    return check(`${where} немає статей, є пункт ${num}: звірте, чи саме його названо.`, `статей там немає, є пункт ${num}`, scope);
  };
  const missing = (r, scope) => (hasBareArticles(alt, scope) && descendantsOfType(scope, 'article').length
    ? { ...r, error: `${r.error} Статті тут записано без слова «Стаття»: «1.», «2.».` } : null);

  // Документ названо словом («статті 5 Порядку») або назвою, за якою його визначено.
  if (steps[0].type === 'attachment' || byTitle) {
    const r = locateAsWritten(alt, parsed, title);
    let scope = r.found ? r.node : r.at;
    while (scope?.parent) scope = scope.parent;
    if (scope?.type !== 'attachment' || (byTitle && scope !== byTitle)) return null;
    return r.found ? answer(r, scope) : missing(r, scope);
  }

  // Документа не названо або названо сам акт.
  if (descendantsOfType(doc.root, 'article').length) return null;
  const own = steps[0].type === 'body' ? steps : [{ type: 'body' }, ...steps];
  const r = locateAsWritten(alt, { ...parsed, steps: own });
  if (r.found) return answer(r, alt.root);
  const upTo = (list) => list.slice(0, list.indexOf(step) + 1);
  if (steps[0].type === 'body' || parsed.id || locateAsWritten(alt, { ...parsed, steps: upTo(own) }).found) return missing(r, alt.root);
  const num = displayNum(step.num);
  const real = doc.attachments.some((a) => descendantsOfType(a, 'article').length);
  const statute = real ? null : alt.attachments.find((a) => isStatute(a) && hasBareArticles(alt, a) && locateIn(a, steps).found);
  if (statute) {
    const full = attachmentLabel(statute);
    const name = full.length > 80 ? `${full.slice(0, 79)}…` : full;
    return check(`У самому акті статті ${num} немає, є в документі «${name}», який він затвердив: звірте, чи саме її названо. Щоб узяти її, назвіть документ: «стаття ${num} Статуту».`,
      `у самому акті її немає, є в документі «${name}»`, alt.root);
  }
  const later = hasBareArticles(alt, alt.root) && locateAsWritten(doc, { ...parsed, steps: [{ type: 'body' }, { type: 'point', num: step.num }] }).found;
  if (later) return check(`Серед статей акта статті ${num} немає, є пункт ${num} далі в тексті (мабуть, у затвердженому документі): звірте, чи саме його названо.`, `серед статей акта її немає, є пункт ${num} далі в тексті`, alt.root);
  return missing(r, alt.root);
}

/** Документ чи розділ node, у якому «N. …» — статті (bareDoc): той самий вузол другого розбору, щоб додати до нього статтю; інакше null. */
export function bareScope(doc, node) {
  let top = node;
  while (top.parent) top = top.parent;
  const alt = descendantsOfType(top, 'article').length ? null : bareDoc(doc);
  const scope = alt && [alt.root, ...alt.attachments][[doc.root, ...doc.attachments].indexOf(top)];
  if (!scope || !hasBareArticles(alt, scope)) return null;
  const find = (x) => (x.type === node.type && x.eId === node.eId ? x : x.children.map(find).find(Boolean) || null);
  return find(scope);
}

/**
 * «Пункт 2.2 глави 2» (чи розділу 2), а глав і розділів у документі немає зовсім: його поділено на пункти «2. Порядок розгляду заяви» з «2.1.»,
 * «2.2.» (#228). → { loc, gone, host } — знайдений 2.2, «глави 2» і пункт 2 — або null. Чи саме його названо, вирішує людина: get_act_text
 * показує елемент з поясненням (locateFused), перевірка змін (locate) каже «перевірте», а не «є».
 */
function headAsPoint(doc, parsed, title) {
  const at = parsed.steps.findIndex((s) => ['chapter', 'section'].includes(s.type));
  const step = parsed.steps[at];
  const head = step && containerValue(normalizeNum(step.num));
  const next = parsed.steps[at + 1];
  if (head == null || !['point', 'subpoint'].includes(next?.type) || !String(next.num).startsWith(`${head}.`)) return null;
  // «Пункт 2.1 розділу 2» в акті з главами — мабуть, глава 2, а не пункт 2 глави 1.
  if ([doc.root, ...doc.attachments].some((x) => x.children.some((y) => isContainer(y.type)))) return null;
  const loc = locateAsWritten(doc, { ...parsed, steps: parsed.steps.filter((s) => s !== step) }, title);
  let host = loc.found ? loc.node : null;
  while (host && !(host.type === 'point' && !host.dotted && normalizeNum(host.num) === String(head))) host = host.parent;
  return host ? { loc, host, num: displayNum(next.num), gone: `${LABEL_GEN[step.type]} ${displayNum(step.num)}` } : null;
}
const upFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const goneHead = ({ gone, host }) => `${upFirst(gone)} у тексті немає: «${snippetOf(host.own[0]?.text)}» — пункт ${displayNum(host.num)}`;

function locateParsed(doc, parsed, title) {
  const r = locateAsWritten(doc, parsed, title);
  const head = r.found || r.ambiguous ? null : headAsPoint(doc, parsed, title);
  if (head) {
    // at не даємо: за ним перевірка змін рахувала б абзаци всього документа.
    const { gone, host, num } = head;
    return { found: false, unverifiable: true, error: `${goneHead(head)}, і «${num}» є в ньому. Звірте, чи саме його названо.`, noArticles: `${gone} у тексті немає, «${num}» є в пункті ${displayNum(host.num)}` };
  }
  if (!parsed.steps.some((s) => s.type === 'article')) return r;
  // art_2 — стаття основного тексту, а не затвердженого документа (там — att_1__art_2).
  const elsewhere = r.found && parsed.id && parsed.steps[0].type === 'article' && !r.eId.startsWith('art_');
  return r.found && !elsewhere ? r : locateBare(doc, parsed, title) || r;
}

function locateAsWritten(doc, parsed, title) {
  // Повна назва затвердженого документа: з посилання або від того, хто викликає (check_references знає її зі згадки).
  const docTitle = title || parsed.title;
  let steps = parsed.steps;
  const first = steps[0];
  // chosen — документ вибрано серед кількох (за повною назвою, за словом не з початку назви, за тим, у якому елемент є), а не
  // визначено словом з посилання чи номером. Тоді й лише тоді, якщо документів два і більше, називаємо його (inDoc): людина
  // бачить, у якому з них знайдено елемент (правило 8).
  const finish = (r, scopeNote, chosen = false) => {
    // У затвердженому документі сервер не виділив жодного пункту (план чи перелік таблицею: «82.» окремим рядком клітинки) —
    // він не може сказати, що названого пункту немає: «не перевірено» (правило 8), а не «немає». Розділів, глав, параграфів
    // у документі може й справді не бути («§ 33» Переліку) — для них, як і раніше, «немає».
    if (!r.found && r.reason === 'not_found' && r.at?.type === 'attachment' && r.want.type === 'point' && !descendantsOfType(r.at, 'point').length) {
      const kind = LABEL_PL[r.want.type] || 'елементи';
      return {
        found: false, unverifiable: true, noKind: true, at: r.at, ambiguous: false,
        error: `У «${nodePath(r.at)}» ${kind} тут не виділено: документ, мабуть, подано таблицею чи без нумерації «N. …» — ${stepLabel(r.want)} не перевірено (це не означає, що його немає). Звірте з офіційним текстом або знайдіть місце через find.`,
      };
    }
    if (!r.found) {
      const where = r.at.type === 'body' ? (doc.attachments.length ? 'В основному тексті' : 'У тексті') : `У «${nodePath(r.at)}»`;
      const what = r.reason === 'ambiguous' ? `${stepLabel(r.want)} — неоднозначно` : `немає: ${stepLabel(r.want)}`;
      return { found: false, error: `${where} ${what}. ${r.available}.`, at: r.at, want: r.want, ambiguous: r.reason === 'ambiguous', ...(r.countNote && { countNote: r.countNote, unverifiable: true }), ...(r.partsDoubt && { partsDoubt: true }) };
    }
    const { text, notes } = renderNode(r.node);
    const inDoc = chosen && doc.attachments.length >= 2 ? docName(r.node) : null;
    return {
      found: true, node: r.node, eId: r.node.eId, path: nodePath(r.node), text, notes, scopeNote: [scopeNote, r.note].filter(Boolean).join(' ') || undefined, countNote: r.countNote, count: r.count,
      ...(inDoc && { inDoc }), ...(r.cutTail && { cutTail: r.cutTail }),
    };
  };

  if (first.type === 'attachment') {
    steps = steps.slice(1);
    let att = null;
    let chosen = false;
    if (first.name) {
      const key = first.name.slice(0, 5);
      // «Плану» → «план»: коротка назва (nameKey) може бути коротшою за ключ.
      const hits = doc.attachments.filter((a) => (a.nameKey || '').startsWith(key) || (a.nameKey && !/\s/u.test(a.nameKey) && key.startsWith(a.nameKey)));
      att = hits.length === 1 ? hits[0] : null;
      // Кілька документів з тим самим першим словом (два «Положення про Міністерство …», кілька «Політик …») — за повною назвою.
      if (!att && docTitle) chosen = !!(att = pickByTitle(hits.length ? hits : doc.attachments, docTitle));
      // «пункт 26⁵ … вимог» — у назві «Обов'язкові вимоги до …» потрібне слово не перше.
      if (!att && !hits.length) {
        // Лише серед перших трьох слів: у «Зміни, що вносяться до Положення …» положення — інший документ. І не додаток:
        // «Додаток 1 до Положення …» — не саме Положення (раніше «пункт 12 Положення» шукали в додатку).
        const inHeading = doc.attachments.filter((a) => a.annex == null && (a.heading || '').toLowerCase().split(/[^\p{L}'’]+/u).filter(Boolean).slice(0, 3).some((w) => w.startsWith(key)));
        if (inHeading.length === 1) [att, chosen] = [inHeading[0], true];
      }
      // Єдиний затверджений документ — лише якщо його назви не визначено: «пункт 1 Положення» не має вести в «Перелік …»
      // (положення втратило чинність або подане окремим файлом, а в тексті лишився інший документ). Додаток до документа
      // ним не є.
      if (!att && doc.attachments.length === 1 && !doc.attachments[0].nameKey && doc.attachments[0].annex == null) att = doc.attachments[0];
      // Кілька документів з цим словом («Політика …», «Політика винагороди …»), а назву не названо чи вона не розрізняє:
      // елемент є лише в одному з них («пункт 153» — лише в найдовшому) — він. Але не всупереч названій назві: документ має
      // збігатися з нею не гірше за інші.
      if (!att && hits.length > 1) {
        const inHits = hits.map((a) => ({ a, r: locateIn(a, steps) })).filter((x) => x.r.found);
        const score = (a) => (docTitle ? titleScore(a, docTitle) : 0);
        if (inHits.length === 1 && score(inHits[0].a) >= Math.max(...hits.map(score))) {
          return finish(inHits[0].r, `Документів «${first.name}» кілька; елемент є лише в «${attachmentLabel(inHits[0].a)}».`, true);
        }
      }
    } else {
      att = doc.attachments.find((a) => a.num === String(first.num)) || null;
    }
    if (!att) {
      const list = doc.attachments.map((a) => `${a.eId} — ${attachmentLabel(a)}`).join('; ');
      // «{Текст Національної програми … додано до Листа …}» — документ затверджено, але його тексту в базі немає.
      const absent = absentTextNote(doc);
      const tail = absent ? ` Примітка бази: «${absent}» — тексту цього документа в базі немає, звірте вручну.` : '';
      const annexOnly = first.name && annexesOf(doc, docTitle || first.name);
      if (annexOnly) return { found: false, unverifiable: true, error: `${annexOnly}${tail}` };
      // Документа не визначено (чи його немає в тексті) — елемент не перевірено, а не «немає».
      return { found: false, unverifiable: true, error: `${doc.attachments.length ? `Не вдалося визначити затверджений документ. Наявні: ${list}.` : 'У тексті немає затверджених документів (порядків, положень).'}${tail}` };
    }
    return finish(locateIn(att, steps), undefined, chosen);
  }
  if (first.type === 'body') steps = steps.slice(1);

  // Посилання називає затверджений документ («пункт 1 Національної програми …», «пункт 26⁵ Обов’язкових вимог …») — елемент
  // у цьому документі, а не в самій постанові: пункт постанови з тим самим номером не підставляємо (раніше — хибне «є»).
  // Назва акта («статті 5 Закону України») документом не є. Без затверджених документів у тексті — як і раніше, в основному
  // тексті (акт, зареєстрований окремо, — сам документ).
  const named = docTitle && first.type !== 'body' && doc.attachments.length && !docTitle.split(/\s+/u).slice(0, 3).some((w) => ACT_KIND_WORD.test(stripPunct(w).toLowerCase()));
  if (named) {
    // Документ визначено за назвою — шукаємо в ньому («немає» — справді немає в ньому).
    const byTitle = pickByTitle(doc.attachments, docTitle);
    if (byTitle) return finish(locateIn(byTitle, steps), `Затверджений документ «${attachmentLabel(byTitle)}».`, true);
    // Назва не розрізняє, але елемент є лише в одному документі, схожому за назвою.
    const tries = doc.attachments.map((a) => ({ a, r: locateIn(a, steps) })).filter((x) => x.r.found);
    const want = new Set(titleStems(docTitle)).size;
    if (tries.length === 1 && titleScore(tries[0].a, docTitle) >= Math.min(2, want) && sameLead(tries[0].a, docTitle)) {
      return finish(tries[0].r, `Знайдено в затвердженому документі «${attachmentLabel(tries[0].a)}».`, true);
    }
    // Документа не визначено — це не «елемента немає», а «не перевірено» (правило 8).
    const absent = absentTextNote(doc);
    const annexOnly = annexesOf(doc, docTitle);
    if (annexOnly) return { found: false, unverifiable: true, error: `${annexOnly}${absent ? ` Примітка бази: «${absent}» — тексту цього документа в базі немає, звірте вручну.` : ''}` };
    const list = doc.attachments.map((a) => `${a.eId} — ${attachmentLabel(a)}`).join('; ');
    return {
      found: false,
      unverifiable: true,
      error: `Не вдалося визначити, який із затверджених документів названо («${docTitle}»). Наявні: ${list}.${absent ? ` Примітка бази: «${absent}» — тексту цього документа в базі немає, звірте вручну.` : ''}`,
    };
  }
  const r = locateIn(doc.root, steps);
  if (r.found || first.type === 'body' || !doc.attachments.length || r.at !== doc.root) return finish(r);
  // В основному тексті немає — шукаємо в затверджених документах.
  const tries = doc.attachments.map((a) => ({ a, r: locateIn(a, steps) }));
  let hits = tries.filter((x) => x.r.found);
  // Елемент є в кількох документах («пункт 2 Політики …») — той, назву якого названо в посиланні.
  if (hits.length > 1 && docTitle) {
    const pick = pickByTitle(hits.map((x) => x.a), docTitle);
    if (pick) return finish(hits.find((x) => x.a === pick).r, `Знайдено в затвердженому документі «${attachmentLabel(pick)}».`, true);
  }
  if (hits.length === 1) {
    // «пункт 5» є лише в Переліку, а в Регламенті — у кількох параграфах: показуємо знайдене, але попереджаємо.
    const amb = tries.filter((x) => x.r.reason === 'ambiguous').map((x) => `«${attachmentLabel(x.a)}»`);
    const warn = amb.length ? ` Увага: у ${amb.join(', ')} таких елементів кілька — якщо йдеться про ${amb.length > 1 ? 'один із цих документів' : 'цей документ'}, уточніть посилання (параграф, розділ чи главу).` : '';
    return finish(hits[0].r, `Знайдено в затвердженому документі «${attachmentLabel(hits[0].a)}».${warn}`, true);
  }
  if (hits.length > 1) {
    // Такий елемент є в кількох затверджених документах («пункт 87» — в обох типових інструкціях), а посилання не каже, у
    // якому: «неоднозначно» з переліком, а не «в основному тексті немає» (правило 8).
    const where = hits.slice(0, 10).map((x) => nodePath(x.r.node)).join('; ');
    return {
      found: false, ambiguous: true, at: doc.root,
      error: `Такий елемент є в кількох затверджених документах: ${where}${hits.length > 10 ? ' …' : ''}. Уточніть посилання — назвіть документ.`,
    };
  }
  if (!hits.length) {
    // Ніде немає — пояснюємо за тим документом, якого посилання стосується: де елемент неоднозначний («пункт 3» є в кількох
    // параграфах), де знайшлася перша частина посилання («§ 33» є, а пункту 9 у ньому немає) чи є елементи потрібного виду
    // («Наявні параграфи: …»), — а не «в основному тексті немає».
    const kind = steps[0].type;
    const hasKind = (node) => kind !== 'subpara' && descendantsOfType(node, kind).length > 0;
    const amb = tries.filter((x) => x.r.reason === 'ambiguous');
    const near = tries.filter((x) => x.r.at !== x.a || (hasKind(x.a) && !hasKind(doc.root)));
    const why = amb.length ? amb : near;
    if (why.length === 1) return finish(why[0].r);
  }
  return finish(r);
}

// ─── Загублена маленька цифра номера ───────────────────────────────────────

const supNumsCache = new WeakMap();
/** Надрядкові номери акта за тим, на що вони перетворюються без маленької цифри: «17» і злите «171» → 17-1. → Map(номер → Set) */
function supNumsOf(doc) {
  if (!supNumsCache.has(doc)) {
    const by = new Map();
    const walk = (node) => {
      for (const c of node.children) {
        const num = c.dotted ? '' : normalizeNum(c.num);
        const m = num.match(/^(\d+)-\d+(?:-\d+)*$/);
        for (const key of m ? [m[1], num.replace(/-/g, '')] : []) by.set(key, (by.get(key) || new Set()).add(num));
        walk(c);
      }
    };
    [doc.root, ...doc.attachments].forEach(walk);
    supNumsCache.set(doc, by);
  }
  return supNumsCache.get(doc);
}

const supOf = (num) => num.slice(num.indexOf('-') + 1);
const lowLabel = (step) => stepLabel(step).replace(/^\p{Lu}/u, (c) => c.toLowerCase());

/** «стаття 166¹, 166², частина 2² статті 166¹⁰» — лише змінені номери; варіанти з тим самим зміненим кроком — разом. */
export function supVariantsLabel(hits) {
  const groups = new Map();
  for (const { changed } of hits) {
    const key = changed.length === 1 ? changed[0].type : JSON.stringify(changed);
    groups.set(key, [...(groups.get(key) || []), changed]);
  }
  return [...groups.values()].map((list) => {
    if (list[0].length > 1) return [...list[0]].reverse().map((s, k) => (k ? `${LABEL_GEN[s.type] || s.type} ${displayNum(s.num)}` : lowLabel(s))).join(' ');
    return [lowLabel(list[0][0]), ...list.slice(1).map(([s]) => displayNum(s.num))].join(', ');
  }).join(', ');
}

/** Номери частин, виключених за приміткою: «{Частини другу - четверту і шосту статті 23 виключено …}» → 2, 3, 4, 6. */
function excludedParts(note) {
  if (!EXCLUDED_PART_NOTE.test(note)) return [];
  const out = [];
  let range = false;
  const words = note.replace(/^\{\s*\S+\s+/u, '').split(/[\s,]+/u);
  for (let i = 0; i < words.length; i++) {
    if (/^[-–—]$/u.test(words[i])) range = true;
    else if (/^(?:і|й|та)$/iu.test(words[i])) range = false;
    else {
      const r = readNumber(words, i, 'para'); // і «двадцять четверту»
      const n = r && /^\d+$/.test(r.num) ? Number(r.num) : null;
      if (!n) break;
      i += r.used - 1;
      for (let k = range && out.length ? out[out.length - 1] + 1 : n; k <= n; k++) out.push(k);
      range = false;
    }
  }
  return out;
}

/** Номери статей, виключених за приміткою («{Статті 17 - 19 виключено …}»): запис той самий, що й у пунктів. */
const excludedArticles = (note) => excludedPoints(note.replace(/^\{\s*статтю\s/iu, '{Пункт ').replace(/^\{\s*статті\s/iu, '{Пункти '));

/** Чи виключено статтю, частину, пункт чи підпункт step: у вузлі node лишилася примітка «{Пункт 1 частини першої статті 1 виключено …}». */
function isExcludedStep(node, step) {
  const word = { article: /^\{\s*статт/iu, para: /^\{\s*частин/iu, point: /^\{\s*пункт/iu, subpoint: /^\{\s*підпункт/iu }[step.type];
  const numsOf = { article: excludedArticles, para: excludedParts }[step.type] || excludedPoints;
  const walk = (x) => x.items.some((it) => (it.kind === 'child' ? walk(it.node) : it.kind === 'note' && word.test(noteText(it.note).trim()) && numsOf(noteText(it.note).trim()).includes(Number(step.num))));
  return Boolean(word && node?.items && walk(node));
}

/**
 * Чи елемент з номером num (16-1) розбір лишив злитим — «161.», і це справді 16¹, а не пункт 161. Попередній номер за порядком (перед першим у
 * розділі — останній попереднього) — сам 16 чи менший; між ними — лише такі самі злиті («161.», «162.»). «11.» після «9.» чи після «{Пункти 2–10
 * виключено}» — справжній пункт 11; «10.» злитим не буває: маленької цифри 0 немає.
 */
function isFusedTail(doc, parsed, steps, i, num, title) {
  const loc = locateParsed(doc, { ...parsed, steps: steps.slice(0, i + 1).map((s, j) => (j === i ? { ...s, num } : s)) }, title);
  if (!loc.found) return false;
  const { type } = loc.node;
  let top = loc.node.parent;
  while (isContainer(top.type) && top.parent) top = top.parent;
  const list = descendantsOfType(top, type).filter((x) => {
    let p = x.parent;
    while (p !== top && isContainer(p.type)) p = p.parent;
    return p === top;
  });
  const [base] = num.split('-');
  const numOf = (x) => leadingInt(normalizeNum(x.num));
  const fused = (n) => String(n).length > base.length && String(n).startsWith(base) && String(n)[base.length] !== '0';
  let at = list.indexOf(loc.node);
  while (at > 0 && fused(numOf(list[at - 1]))) at--;
  if (at < 1 || numOf(list[at - 1]) > Number(base)) return false;
  return !isExcludedStep(top, { type, num: String(numOf(list[at]) - 1) });
}
/** Надрядкові номери елементів акта з основою num: 166 → 166-1, 166-2, 166-10. */
export const supNumbers = (doc, num) => [...(supNumsOf(doc).get(String(num)) || [])].filter((x) => x.startsWith(`${num}-`));
/** Елемент знайдено за злитим записом бази («статті 312» — «Стаття 312.», тобто 31²): назва з маленькою цифрою («стаття 31²») або null. */
export function fusedSup(ref, node) {
  const { steps = [] } = parseReference(ref);
  const out = [];
  for (let x = node; x; x = x.parent) {
    const num = normalizeNum(x.num);
    if (x.rawNum == null || x.dotted || !num.includes('-') || num === normalizeNum(x.rawNum)) continue;
    if (steps.some((s) => normalizeNum(s.num) === normalizeNum(x.rawNum) && s.type !== 'subpara')) out.push(lowLabel({ type: lawType(x), num }));
  }
  return out.join(', ') || null;
}

/**
 * Елемента ref в акті немає, а з надрядковим номером він є: PDF відриває маленьку цифру («статті 17¹» → «статті 17») або зливає її з
 * основним номером («статті 171»). Лише номери, які в акті є, і не більше двох у посиланні («частина 2² статті 166¹⁰»). Це підказка, що
 * перевірити, а не «є».
 * digits — цифри, які стоять у тексті окремо біля посилання; підходять до якогось варіанта — він у label, а решта варіантів — у rest.
 * Без такої цифри: частина чи пункт, виключені за приміткою, — не загублена цифра; absentOnly — лише коли в акті немає самого номера («стаття 17»,
 * а є 17¹), а не чогось усередині («частина сьома статті 4», а стаття 4 є): там частіше помилився автор.
 * @returns {{label, hits: Array<{path, count, changed}>, byDigits: string[], rest: string}|null}
 */
export function lostSup(doc, ref, { title = null, digits = [], absentOnly = false } = {}) {
  const parsed = parseReference(ref);
  if (!parsed.ok) return null;
  const nums = supNumsOf(doc);
  const { steps } = parsed;
  // Чи є в акті кожен крок посилання з номером, як його написано; gone — перший, якого немає.
  const own = steps.map((_, i) => locateParsed(doc, { ...parsed, steps: steps.slice(0, i + 1) }, title));
  const gone = own.findIndex((x) => !x.found);
  // Документа не визначено («пункт 4 Порядку», а Порядків два) — at немає: чи виключено елемент, не видно.
  const lastAt = own[gone]?.at;
  const excluded = Boolean(lastAt) && (isExcludedStep(lastAt, steps[gone]) || isDeletedStub(lastAt));
  const options = steps.map((s, i) => {
    if (['subpara', 'attachment', 'body'].includes(s.type)) return [];
    // «Частина сьома статті 12», а стаття 12 є: «12» — не злите 1².
    const known = [...(nums.get(String(s.num)) || [])].filter((x) => !own[i].found || x.startsWith(`${s.num}-`));
    // «161.» останнім у переліку розбір лишає як 161 (чи це 16¹, не видно): 16¹, якщо перед ним немає 160. Коли сам пункт 16 є, для
    // посилання (absentOnly) потрібна цифра поруч.
    const tail = absentOnly && own[i].found ? digits : [...new Set([...digits, ...'123456789'])];
    const byDigit = /^\d+$/.test(String(s.num)) ? tail.map((d) => `${s.num}-${d}`).filter((x) => !known.includes(x) && isFusedTail(doc, parsed, steps, i, x, title)) : [];
    return [...known, ...byDigit];
  });
  const hits = [];
  const attempt = (change) => {
    const alt = steps.map((s, i) => (change.has(i) ? { ...s, num: change.get(i) } : s));
    const loc = locateParsed(doc, { ...parsed, steps: alt }, title);
    if (!loc.found) return;
    const at = [...change.keys()];
    const sign = at.every((i) => digits.includes(supOf(change.get(i))));
    if (!sign && (excluded || (absentOnly && at.some((i) => own[i].found)))) return;
    hits.push({ path: loc.path, count: loc.count, sign, changed: at.map((i) => alt[i]) });
  };
  options.forEach((xs, i) => {
    for (const x of xs) attempt(new Map([[i, x]]));
    for (let j = i + 1; j < options.length; j++) for (const x of xs) for (const y of options[j]) attempt(new Map([[i, x], [j, y]]));
  });
  // «Пункт 421.2 статті 421» → 42¹.2. changed — останній крок посилання, як і в dottedSupHits (перевірка змін шукає крапковий номер ще й сама):
  // інакше для «абзацу другого пункту 421.1» той самий елемент названо було б двічі.
  const fused = hits.length || own.at(-1).found ? null : fusedArticle(doc, parsed, title);
  if (fused) {
    const last = steps.at(-1) === fused.step ? fused.read : steps.at(-1);
    return { label: supVariantsLabel([{ changed: [fused.read] }]), hits: [{ path: fused.loc.path, count: fused.loc.count, sign: false, changed: [last] }], byDigits: [], rest: '' };
  }
  if (!hits.length) return null;
  const near = hits.filter((h) => h.sign);
  return {
    label: supVariantsLabel(near.length ? near : hits),
    hits: near.length ? near : hits,
    byDigits: [...new Set(near.flatMap((h) => h.changed.map((s) => supOf(s.num))))],
    rest: near.length ? supVariantsLabel(hits.filter((h) => !near.includes(h))) : '',
  };
}

/**
 * Елемента eId (є в doc) немає в розборі іншої редакції other. Перш ніж казати «немає», перевіряємо, чи не збився
 * розбір тієї редакції (лапки без пари, незвичне оформлення). Ідемо від елемента вгору: якщо перший рядок елемента чи
 * його старшого елемента (заголовок статті, розділу чи рядок завдовжки від 30 знаків) у тексті other є дослівно, —
 * повертаємо цей рядок: елемент, імовірно, є, але розбір його не виділив (обережно: і для абзацу, що перемістився, —
 * «не вдалося перевірити», а не «немає»). Якщо ж старший елемент у розборі other є, а власного рядка елемента в тексті
 * немає, — null: його справді виключено чи перенумеровано.
 */
export function unparsedHeading(doc, other, eId) {
  const r = locate(doc, eId);
  if (!r.found) return null;
  let otherLines = null;
  for (let n = r.node; n && n.eId; n = n.parent) {
    if (n !== r.node && locate(other, n.eId).found) return null;
    const head = String(doc.lines[n.lineStart - 1]?.text ?? '').trim();
    if (!head || !(headingOf(head) || head.length >= 30)) continue;
    otherLines ??= new Set(other.lines.filter((l) => l.kind !== 'meta').map((l) => l.text.trim()));
    if (otherLines.has(head)) return head;
  }
  return null;
}

/**
 * Елемент за українським посиланням у межах вузла scope (затвердженого документа чи основного тексту): «пункт 5» у тексті
 * Порядку — пункт 5 саме цього Порядку, а не постанови. Посилання з назвою документа («пункт 5 Порядку») — як locate.
 */
export function locateScoped(doc, scope, ref) {
  const parsed = parseReference(ref);
  if (!parsed.ok) return { found: false, error: parsed.error };
  if (!scope || ['attachment', 'body'].includes(parsed.steps[0].type)) return locate(doc, ref);
  let r = locateIn(scope, parsed.steps);
  // «Стаття 29 цього Статуту», де в тексті «29. …» без слова «Стаття».
  const bare = !r.found && parsed.steps.some((s) => s.type === 'article') ? bareScope(doc, scope) : null;
  if (bare) r = locateIn(bare, parsed.steps);
  if (!r.found) return { found: false };
  return { found: true, node: r.node, eId: r.node.eId, path: nodePath(r.node) };
}

/**
 * Текст для порівняння редакцій. Поточна редакція на порталі пише надрядкові номери злито й апостроф «'»
 * («статтями 411 - 413», «Стаття 1721-1»), майбутні — через дефіс і «’» («41-1 - 41-3», «172-1-1»).
 * Дефіс між цифрами прибираємо з lookbehind, інакше «172-1-1» не збігається з «1721-1». Лише для порівняння —
 * людині показуємо оригінальний текст.
 */
export function comparableText(s) {
  return String(s ?? '')
    .replace(/(?<=\d)[-‐-―](?=\d)/g, '')
    .replace(/[’ʼ`´]/g, "'")
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

/**
 * Порівняння двох текстів елемента по рядках (найдовша спільна підпослідовність за comparableText).
 * @returns {{same:boolean, removed:string[], added:string[]}} — оригінальні рядки, яких немає в іншому тексті.
 */
export function diffLines(oldText, newText) {
  const a = String(oldText ?? '').split('\n');
  const b = String(newText ?? '').split('\n');
  const ca = a.map(comparableText);
  const cb = b.map(comparableText);
  const n = a.length;
  const m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = ca[i] === cb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const removed = [];
  const added = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ca[i] === cb[j]) {
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) removed.push(a[i++]);
    else added.push(b[j++]);
  }
  while (i < n) removed.push(a[i++]);
  while (j < m) added.push(b[j++]);
  return { same: !removed.length && !added.length, removed, added };
}

/**
 * Змінений фрагмент довгого рядка з кількома словами контексту:
 * «…законами України "Про …" [та] "Про запобігання корупції", -» / «… [, "Про службу …" та] …».
 * Слова порівнюються за comparableText; порожня частина позначається «[немає]».
 */
export function changedFragment(oldLine, newLine, context = 5) {
  const A = String(oldLine ?? '').split(/\s+/).filter(Boolean);
  const B = String(newLine ?? '').split(/\s+/).filter(Boolean);
  const ca = A.map(comparableText);
  const cb = B.map(comparableText);
  let p = 0;
  while (p < A.length && p < B.length && ca[p] === cb[p]) p++;
  let s = 0;
  while (s < A.length - p && s < B.length - p && ca[A.length - 1 - s] === cb[B.length - 1 - s]) s++;
  const show = (W) => {
    const mid = W.slice(p, W.length - s).join(' ') || 'немає';
    const left = W.slice(Math.max(0, p - context), p).join(' ');
    const right = W.slice(W.length - s, W.length - s + context).join(' ');
    return `${p > context ? '…' : ''}${left ? `${left} ` : ''}[${mid}]${right ? ` ${right}` : ''}${s > context ? '…' : ''}`;
  };
  return { old: show(A), new: show(B) };
}

/** Короткий перелік верхнього рівня — для підказки, коли елемент не знайдено. */
export function topLevelSummary(doc) {
  const out = [];
  const arts = descendantsOfType(doc.root, 'article');
  if (arts.length) out.push(`статті: ${displayNum(arts[0].num)}–${displayNum(arts[arts.length - 1].num)}`);
  const pts = doc.root.children.filter((c) => c.type === 'point');
  if (pts.length) out.push(`пункти (${nodeLabel(doc.root).toLowerCase()}): ${pts.map((p) => displayNum(p.num)).join(', ')}`);
  const range = (xs) => `${displayNum(xs[0].num)}–${displayNum(xs[xs.length - 1].num)}`;
  for (const a of doc.attachments) {
    const ap = a.children.filter((c) => c.type === 'point');
    // Регламент Кабінету Міністрів: пункти нумеруються в кожному параграфі заново — показуємо параграфи.
    const pars = ap.length ? [] : descendantsOfType(a, 'paragraph');
    // Пункти в розділах («I. Загальні положення» / «1. …») — теж пункти документа: інакше поруч з «Наявні пункти: 1, 2, …»
    // (locate шукає крізь розділи) стояло б «пункти немає» для того самого документа.
    const deep = ap.length || pars.length ? ap : descendantsOfType(a, 'point');
    // Нумерація в кожному розділі своя (накази: «I. … 1–5», «II. … 1–12») — діапазон «перший–останній» був би хибним.
    const own = deep.length && deep.every((p, k) => k === 0 || (leadingInt(normalizeNum(p.num)) ?? 0) >= (leadingInt(normalizeNum(deep[k - 1].num)) ?? 0));
    // Жодного пункту не виділено — це не «пунктів немає»: документ буває таблицею (план, перелік), і locate тоді каже «не перевірено».
    const points = !deep.length ? 'пунктів не виділено (можливо, таблиця)' : own ? `пункти ${range(deep)}` : 'пункти (у кожному розділі — своя нумерація)';
    out.push(`${attachmentLabel(a)} (${a.eId}): ${pars.length ? `параграфи ${range(pars)}` : points}`);
  }
  return out.join('; ');
}
