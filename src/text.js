// Робота з чистим текстом акта: зміст, окрема стаття, пошук у тексті, посторінковий вивід.
// Тексти порталу: один логічний абзац на рядок; історія змін — у фігурних дужках {…}.

// Знаки, які для людини — той самий знак: портал, Word і асистенти пишуть їх по-різному («обов'язковий» / «обов’язковий»). Правило
// спільне для пошуку в тексті (findInText), пошуку за назвою (index-store.js) і звірки цитат (quotes.js). Розбір посилань, структури й
// змін має власні заміни (normalizeForMatch у amendments.js тощо): зміна тут на них не впливає.
const SAME_SIGN = new Map(Object.entries({ "'": '’ʼ`´‘', '"': '«»„“”‟', '-': '‐‑‒–—―−⁻' }).flatMap(([to, from]) => [...from].map((c) => [c, to])));
const SIGN_RE = new RegExp(`[${[...SAME_SIGN.keys()].join('')}]`, 'gu');

/** Той самий рядок з прямим апострофом, прямими лапками й дефісом замість їхніх видів. Довжина та сама; лише для порівняння. */
export const foldSigns = (s) => String(s ?? '').replace(SIGN_RE, (c) => SAME_SIGN.get(c));

const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };

/** «23¹» → «23-1», «23 – 1» → «23-1», «23.» → «23». */
export function normalizeArticleId(id) {
  let s = String(id ?? '').trim().toLowerCase();
  s = s.replace(/^стаття\s+/, '').replace(/^ст\.?\s*/, '');
  s = s.replace(/[‐-―]/g, '-');
  s = s.replace(/\s*-\s*/g, '-');
  s = s.replace(/([0-9])([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, d, sup) => `${d}-${[...sup].map((c) => SUP[c]).join('')}`);
  s = s.replace(/[.\s]+$/, '');
  return s;
}

// Латинські літери, які на око не відрізнити від українських: портал зрідка набирає ними перше слово («Cтаття 22.» у 156-19).
const LOOKALIKE = new Map([...'ABCEHIKMOPTXÏaceiopxyï'].map((c, i) => [c, 'АВСЕНІКМОРТХЇасеіорхуї'[i]]));

/**
 * Той самий рядок з українськими літерами замість схожих латинських — лише у словах, де є й суто українська літера («Cтаття»,
 * «Pозділ», «деcятий»; римські «ІV» і латинські слова не змінюються). Довжина та сама. Тільки для розпізнавання: людині
 * показуємо рядок так, як його подає портал.
 */
export function cyrillicLook(s) {
  return String(s).replace(/[\p{L}]+/gu, (w) => (/[A-Za-zÏï]/.test(w) && /[БГҐДЄЖЗИЙЛПУФЦЧШЩЬЮЯбвгґдєжзийклмнптфцчшщьюя]/.test(w) ? [...w].map((c) => LOOKALIKE.get(c) ?? c).join('') : w));
}

/** Усі схожі латинські літери — українськими: лише для номерів («a)» → «а)»), не для тексту. */
export const cyrillicNum = (s) => String(s ?? '').replace(/./gu, (c) => LOOKALIKE.get(c) ?? c);

// «Yказ» з латинською «Y»: лише для пошуку — розпізнавання заголовків і номерів (LOOKALIKE) цієї літери не чіпає.
const FIND_LOOKALIKE = new Map([...LOOKALIKE, ['Y', 'У']]);
/**
 * Слово, де є українські літери, а всі латинські схожі на них («Cтаття», «TОВ», «ХХI», «B'їзд»), — українськими. Слово з іншою
 * латинською літерою («Cyprіnus», «ІV») і суто латинське не змінюються. На відміну від cyrillicLook, суто української літери не вимагає:
 * тут це лише порівняння слів, а не розпізнавання заголовка чи римського номера. Апостроф — уже прямий (foldSigns).
 */
const foldMixedWords = (s) => s.replace(/\p{L}+(?:'\p{L}+)*/gu, (w) => (/\p{Script=Cyrillic}/u.test(w) && [...w].every((c) => c === "'" || FIND_LOOKALIKE.has(c) || /\p{Script=Cyrillic}/u.test(c)) ? w.replace(/./gu, (c) => FIND_LOOKALIKE.get(c) ?? c) : w));

/**
 * Рядок для пошуку в тексті — у двох видах: [0] — не важать регістр і вид апострофа, лапок, тире й пробілів; [1] — ще й латинська літера в
 * українському слові. Збіг — за будь-яким: так усе, що збігається й без заміни літер («T» у «TОВ»), знаходиться й далі.
 */
const foldForFind = (s) => {
  const signs = foldSigns(s).replace(/\s+/gu, ' ').trim();
  return [signs, /[A-Za-zÏï]/.test(signs) ? foldMixedWords(signs) : signs].map((x) => x.toLowerCase());
};

/** Літери підпунктів у порядку абетки. */
export const LIST_LETTERS = 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя';

/** Літера підпункту на початку рядка: «б) …», «a) …» (латинська) → «б», «a»; інший рядок — null. */
const listLetter = (t) => t.match(/^([a-zïа-щьюяєіїґ])\)\s/u)?.[1] ?? null;

/**
 * Літерні підпункти, набрані латинською літерою в українському переліку («a) …; б) …; в) …»), → Map(індекс рядка → українська
 * літера). Перелік — рядки з літерами від «а)» до наступного «а)», статті чи розділу. Якщо в ньому є літера, якої в українській
 * абетці немає («b)», «d)»), або немає жодної української, — він латинський, і його не змінюємо. Так само літеру, що стоїть не за
 * абеткою, і «i)», після якої йде «ii)», — це римський номер, а не підпункт «і».
 */
export function latinListLetters(lines) {
  const out = new Map();
  let run = [];
  const flush = () => {
    if (run.some((x) => /[а-яєіїґ]/u.test(x.c)) && run.every((x) => /[а-яєіїґ]/u.test(x.c) || LOOKALIKE.has(x.c))) {
      const at = run.map((x) => LIST_LETTERS.indexOf(LOOKALIKE.get(x.c) ?? x.c));
      run.forEach((x, k) => {
        if (LOOKALIKE.has(x.c) && !x.roman && (k === 0 || at[k - 1] < at[k]) && (k === run.length - 1 || at[k] < at[k + 1])) out.set(x.i, LOOKALIKE.get(x.c));
      });
    }
    run = [];
  };
  lines.forEach((l, i) => {
    if (l.kind === 'article' || l.kind === 'section') flush();
    const c = l.kind === 'text' && !l.quoted ? listLetter(l.text.trim()) : null;
    if (/^ii\)/.test(l.text.trim()) && run.at(-1)?.c === 'i') run.at(-1).roman = true;
    if (!c) return;
    if (c === 'a' || c === 'а') flush();
    run.push({ i, c });
  });
  flush();
  return out;
}

const ARTICLE_RE = /^стаття\s+([^\s.]+(?:\s*[-‐-―]\s*\d+)?)/;
// «§ 32. Загальні вимоги» (Регламент Кабінету Міністрів) — параграф.
const SECTION_RE = /^(?:(?:розділ|глава|параграф|підрозділ|книга)(?:\s|$)|§\s*\d)/u;
// Номер розділу: «III», «ІV» (і кириличними літерами), «13-А», «перша», «двадцять перша». У «Розділ I – Загальні положення»
// після тире — назва, а не частина номера.
const SECTION_NUM_RE = /^(?:розділ|глава|параграф|підрозділ|книга|§)\s*(?:[ivxlcdmіх]+(?![\p{L}])|\d+|(?:(?:двадцять|тридцять)\s+)?(?:перш|друг|трет|четверт|п['’ʼ]ят|шост|сьом|восьм|дев['’ʼ]ят|десят|\p{L}+надцят|двадцят|тридцят)\p{L}*)(?:\s*[-‐-―]\s*(?:\d+|\p{L}(?!\p{L})))?/u;
// Після номера — не назва, а продовження речення: «Стаття 29 цього Закону втрачає чинність …», «Розділ V "Акти
// громадянського стану" зберігає свою чинність …», «Стаття 9 Конституції України передбачає …». «Глава 1 виключена» і
// «Стаття 6 bis» (міжнародні договори) — заголовки.
const GOES_ON_RE = /^\s+(?:(?!виключен)[а-щьюяєіїґ]|["«“][^"»”]*["»”]\s+[а-щьюяєіїґ]|(?:Конституції|Конвенції|Закону|Кодексу)\s|(?:\p{L}+ого\s+){1,3}кодексу\s)/u;

/**
 * Заголовок статті чи розділу; null — звичайний рядок. Те саме слово на початку рядка буває і в переліку («стаття 23 щодо
 * погодження …;»), і в інструкції змін («розділ III виключити;»), і в реченні («Підрозділ внутрішнього аудиту здійснює …»).
 * Якщо вважати такий рядок заголовком, елемент, у якому він стоїть, на ньому обривається, і решта тексту зникає.
 */
export function headingOf(line) {
  const raw = String(line).trim();
  if (!/^[\p{Lu}§]/u.test(raw)) return null;
  const t = raw.replace(/^\p{L}+/u, cyrillicLook); // «Cтаття 22.», «Pозділ II» з латинською літерою
  const low = t.toLowerCase();
  const m = low.match(ARTICLE_RE);
  if (m) return GOES_ON_RE.test(t.slice(m[0].length)) ? null : { kind: 'article', articleId: normalizeArticleId(m[1]) };
  if (!SECTION_RE.test(low)) return null;
  const num = low.match(SECTION_NUM_RE);
  if (num) return GOES_ON_RE.test(t.slice(num[0].length)) ? null : { kind: 'section', articleId: null };
  // Без номера заголовок — лише саме слово або слово великими літерами («КНИГА обліку …» — форма), а не «Книга обліку …».
  return /^\p{L}+$/u.test(t) || !/\p{Ll}/u.test(t.split(/\s/u)[0]) ? { kind: 'section', articleId: null } : null;
}

/**
 * Цитований текст змін до іншого акта на кількох рядках: «статті 10 і 11 викласти в такій редакції:» →
 * «"Стаття 10. …» … «6. … ".». Портал ставить лапки лише на першому й останньому рядку блоку, тож «Стаття 11.», «1.»,
 * «Розділ …» усередині — не структура цього акта. Позначаємо рядки від першого до того, де лапки закриваються
 * (`quoted`; заголовки статей і розділів — звичайний текст). Блок починається лише з рядка, що відкривається лапками
 * і лишає їх відкритими. У тексті порталу трапляються пропущені закривальні лапки (внутрішні й зовнішні злито в одні:
 * «… "Про освіту";»). Тому блок закінчується й перед рядком, якого в цитаті не буває (наступна інструкція змін, підпис),
 * якщо попередній рядок закінчується лапками («";», «".», «»;»). Інакше, як і без закритих лапок до кінця тексту, —
 * нічого не позначаємо.
 */
function quoteState(t, state) {
  let { odd, depth } = state;
  // Лапки на початку рядка завжди відкривають: «пункти 6, 12 і 15 викласти в такій редакції:» → «"6) …;» «"12) …;»
  // «"15) …";» — кожен пункт відкривається лапками, закриваються вони один раз, після останнього.
  if (t.startsWith('"')) {
    odd = true;
    t = t.slice(1);
  }
  for (const ch of t) {
    if (ch === '"') odd = !odd;
    else if (ch === '«') depth++;
    else if (ch === '»' && depth > 0) depth--;
  }
  return { odd, depth };
}
const isOpen = (s) => s.odd || s.depth > 0;
// Рядок, що не може бути всередині цитати: нова інструкція змін («35.5) статтю 13 доповнити частиною восьмою такого змісту:»,
// «абзац шостий викласти в такій редакції:») або підпис.
const INSTRUCTION_LINE = /(?:такого змісту|такій редакції|(?:замінити|виключити)[;.]?)\s*:?$|^\d+(?:\.\d+)*\)\s+(?:у|в)\s+(?:Законі|Кодексі|Регламенті|постанові|розпорядженні|Положенні|Порядку|Указі|Декреті)\s.*:$/u;
const CLOSES_QUOTE = /["»]\s*[;.,]?\s*$/u;
const SIGNATURE_LINE = /^(?:Президент України|Прем['’]єр-міністр України|Голова Верховної Ради України)$/u;
const breaksQuote = (t) => !/^["«]/u.test(t) && (INSTRUCTION_LINE.test(t) || SIGNATURE_LINE.test(t));

// Цитований текст змін іде після рядка з інструкцією («… викласти в такій редакції:», «… такого змісту:») або одразу
// після попередньої цитати («"9-1) …";» / «"9-2) …"»). Рядок, що починається лапками після звичайного речення, — лапки,
// які портал переніс з тексту змін у текст акта без пари («"Каталог типових посад …» у статті 51 Закону № 889-VIII,
// редакція від 01.01.2027): без цієї умови решта закону ставала «цитатою» і зникали статті й розділи.
const OPENS_QUOTE_AFTER = /(?::|["»]\s*[;.,]?)\s*$/u;
function followsInstruction(out, i) {
  let k = i - 1;
  while (k >= 0 && (out[k].kind === 'meta' || !out[k].text.trim())) k--;
  return k >= 0 && OPENS_QUOTE_AFTER.test(out[k].text.trim());
}

function markQuotedBlocks(out) {
  for (let i = 0; i < out.length; i++) {
    const t = out[i].text.trim();
    if (out[i].kind === 'meta' || !/^["«]/u.test(t) || !followsInstruction(out, i)) continue;
    let st = quoteState(t, { odd: false, depth: 0 });
    if (!isOpen(st)) continue;
    let j = i + 1;
    for (; j < out.length; j++) {
      if (out[j].kind === 'meta') continue;
      if (breaksQuote(out[j].text.trim())) {
        let k = j - 1;
        while (k > i && out[k].kind === 'meta') k--;
        j = k > i && CLOSES_QUOTE.test(out[k].text.trim()) ? k : out.length;
        break;
      }
      st = quoteState(out[j].text.trim(), st);
      if (!isOpen(st)) break;
    }
    if (j >= out.length) continue;
    for (let k = i; k <= j; k++) {
      if (out[k].kind === 'meta') continue;
      out[k].quoted = true;
      if (out[k].kind === 'article' || out[k].kind === 'section') {
        out[k].kind = 'text';
        out[k].articleId = null;
      }
    }
    i = j;
  }
}

/**
 * Рядок «{Дію пункту 2 зупинено …} 2. Міністерствам …»: примітка бази стоїть перед текстом елемента в тому самому рядку.
 * Повертає примітки (одну чи кілька поспіль) і текст після них з його видом; null — рядок без такого тексту (лише
 * примітки або примітка не закривається в рядку).
 */
export function splitLeadNotes(raw) {
  let rest = String(raw).trim();
  if (!rest.startsWith('{')) return null;
  const notes = [];
  while (rest.startsWith('{')) {
    let depth = 0;
    let end = -1;
    for (let k = 0; k < rest.length; k++) {
      if (rest[k] === '{') depth++;
      else if (rest[k] === '}' && --depth === 0) {
        end = k;
        break;
      }
    }
    if (end < 0) return null;
    notes.push(rest.slice(0, end + 1));
    rest = rest.slice(end + 1).trim();
  }
  if (!rest) return null;
  const h = headingOf(rest);
  return { notes, text: rest, kind: h?.kind ?? 'text', articleId: h?.articleId ?? null };
}

/** Примітка, у якій акта ще не названо («… згідно з Постановою Кабінету»), і рядок, що його називає («Міністрів України № 5 від 01.02.2021»). */
const noteTorn = (note, t) => /згідно\s+(?:з|із|зі)(?!\p{L})|в\s+редакції|на\s+підставі/u.test(note) && !note.includes('№') && /№\s*\S+\s+від\s+\d/u.test(t) && !/^\d+(?:[-‐]\d+)*[.)]/u.test(t);
/** Рядок, яким триває примітка на кількох рядках: «№ 736-VIII від 03.11.2015, …», «від 01.02.2021», «Постановою … № 5 …». */
const NOTE_GOES_ON = /^(?:№|від\s+\d|(?:Закон|Постанов|Указ|Наказ|Розпорядженн|Рішенн)\p{L}*\s[^{}]*№)/u;
/**
 * Примітку в рядку i не закрито: дужку «}» портал загубив — раніше за неї починається наступна «{» або її немає зовсім («{Пункт 3 із змінами … від
 * 01.02.2021» / «4. Витяг …» / «{Пункт 4 …}»). Тоді далі — вже текст акта (#289).
 */
function noteUnclosed(lines, i) {
  for (let j = i + 1; j < lines.length; j++) {
    const brace = lines[j].match(/[{}]/)?.[0];
    if (brace) return brace === '{';
  }
  return true;
}

/** Розбиває текст на рядки з позначками: заголовки статей/розділів і примітки {…}. */
export function classifyLines(text) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let inBrace = false;
  let unclosed = false; // дужку загублено: примітка — лише до рядка, який її не продовжує
  let note = ''; // прочитане з такої примітки
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    let kind = 'text';
    let articleId = null;
    if (unclosed && t && !NOTE_GOES_ON.test(t) && !noteTorn(note, t)) unclosed = false;
    if (unclosed && t) [kind, note] = ['meta', `${note} ${t}`];
    else if (inBrace) {
      kind = 'meta';
      if (t.includes('}')) inBrace = false;
    } else if (t.startsWith('{')) {
      kind = 'meta';
      inBrace = !t.includes('}');
      if (inBrace && noteUnclosed(lines, i)) [inBrace, unclosed, note] = [false, true, t];
    } else if (t) {
      const h = headingOf(t);
      if (h) ({ kind, articleId } = h);
    }
    out.push({ n: i + 1, text: raw, kind, articleId });
  }
  markQuotedBlocks(out);
  markBareSections(out);
  // Назва розділу великими літерами одразу після «Розділ II» — частина заголовка розділу.
  for (let i = 0; i < out.length; i++) {
    // «І. Загальні положення» — назва вже в рядку розділу; рядок великими літерами після нього («"ЗАКОН УКРАЇНИ» у
    // цитованому тексті нової редакції) — не назва.
    if (out[i].kind !== 'section' || out[i].bareSection) continue;
    let j = i + 1;
    while (j < out.length && !out[j].text.trim()) j++;
    const t = out[j]?.text.trim() || '';
    if (out[j] && out[j].kind === 'text' && /\p{Lu}/u.test(t) && !/\p{Ll}/u.test(t)) out[j].kind = 'section_title';
  }
  return out;
}

// Розділ без слова «Розділ» (накази, порядки, положення): «І. Загальні положення», «ІІ. Реєстрація …». Римські цифри
// бувають і кириличними («І», «Х»), і змішаними («ІV», «VІ»).
const BARE_SECTION_RE = /^([IVXLІХ]{1,7})\.\s+(\p{Lu}.*)$/u;
const ROMAN = { I: 1, V: 5, X: 10, L: 50 };
// Розділ закону про зміни: «І. Внести зміни до …:», «ІІ. Унести до … такі зміни:».
const AMEND_SECTION_RE = /^[ВУ]нести\s/u;

/** «ІV» → 4; не римське число → null. */
export function romanValue(s) {
  const r = String(s).replace(/І/g, 'I').replace(/Х/g, 'X');
  if (!/^[IVXL]+$/.test(r) || !/^(?:XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/.test(r)) return null;
  let v = 0;
  for (let i = 0; i < r.length; i++) {
    const a = ROMAN[r[i]];
    const b = ROMAN[r[i + 1]] || 0;
    v += a < b ? -a : a;
  }
  return v || null;
}

/**
 * Позначає рядки «І. Назва», «ІІ. Назва» як розділи, лише коли вони йдуть послідовністю, що починається з І, ІІ (далі
 * можливі пропуски до двох номерів — виключені розділи): поодинокий «І. Петренко» (ініціал у підписі) розділом не стає.
 * «I. Внести зміни до таких законодавчих актів України:» / «II. Прикінцеві положення» — розділи закону про зміни.
 * Інший рядок «І. …:» (unsure) — радше рядок переліку («І. Для фізичних осіб:»). Розділ він (#228), лише коли продовжує без пропуску розділи
 * без двокрапки («I. Міністерства», «II. Інші органи», «III. Органи, діяльність яких координують:») або коли двокрапкою закінчуються всі, а під
 * кожним пункти від «1.» і перелік не відкрито рядком із двокрапкою. Так само назва понад 300 знаків — лише між сусідніми розділами.
 */
function markBareSections(out) {
  const cand = [];
  for (const [i, l] of out.entries()) {
    if (l.kind !== 'text') continue;
    if (/^(?:затверджен(?:о|е|і|ий|а)|Додаток(?:\s*(?:№\s*)?\d+(?:-\d+)?)?)$/iu.test(l.text.trim())) cand.push({ list: false }); // новий документ — новий перелік
    const m = l.text.trim().match(BARE_SECTION_RE);
    if (!m) continue;
    // «I. Для дітей - 1 відсоток;» — рядок переліку: і «III. Для інших осіб:» після нього (до певного заголовка) — той самий перелік.
    if (/[;,]$/.test(m[2])) {
      if (!l.quoted && romanValue(m[1])) cand.push({ list: true });
      continue;
    }
    const long = m[2].length > 300;
    if (long && (m[2].length > 600 || /[.:]$/.test(m[2]))) continue;
    const v = romanValue(m[1]);
    const unsure = long || (/:$/.test(m[2]) && !AMEND_SECTION_RE.test(m[2]));
    if (v && !(unsure && l.quoted)) cand.push({ i, v, num: m[1].replace(/І/g, 'I').replace(/Х/g, 'X'), unsure, long });
  }
  const near = (i, step) => {
    for (let j = i + step; j >= 0 && j < out.length; j += step) if (out[j].kind !== 'meta' && out[j].text.trim()) return out[j].text.trim();
    return '';
  };
  // «III. …: / {Пункт 1 розділу III виключено …} / 2. …» — примітка сама називає цей розділ.
  const firstGone = (c) => {
    const note = out.slice(c.i + 1).find((l) => l.text.trim());
    const m = note?.kind === 'meta' && note.text.trim().match(/^\{\s*Пункт 1 розділу ([IVXLІХ]+)\s[^}]*виключ/iu);
    return Boolean(m) && romanValue(m[1]) === c.v && /^2[.)]\s/.test(near(c.i, 1));
  };
  let run = [];
  let inList = false; // «I. Для фізичних осіб:» усередині розділу: «II. …:», «III. …:» після нього — той самий перелік
  const flush = () => {
    // Починається з «I. …:» — розділи, лише коли під кожним таким рядком пункти від «1.», а сам перелік не відкрито рядком із двокрапкою.
    const sure = run[0] && (!run[0].unsure || (!/:$/.test(near(run[0].i, -1)) && run.every((c) => !c.unsure || /^1\.\s/.test(near(c.i, 1)))));
    if (run.length >= 2 && sure) for (const c of run) Object.assign(out[c.i], { kind: 'section', bareSection: c.num });
    run = [];
  };
  // Певний заголовок з номером v далі в цій самій послідовності (до нового «I. …»).
  const laterSure = (k, v) => {
    for (const x of cand.slice(k + 1)) {
      if (x.unsure || !x.v) continue;
      if (x.v === v || x.v === 1) return x.v === v;
    }
    return false;
  };
  for (const [k, c] of cand.entries()) {
    if (!c.v) {
      inList = c.list;
      continue;
    }
    const last = run[run.length - 1];
    // «I. …; / II. …:» переліку в розділі I, а далі справжній «II. Ставки»; довга назва — лише коли є й наступний розділ.
    if (c.unsure && c.v > 1 && (laterSure(k, c.v) || (c.long && !laterSure(k, c.v + 1)))) continue;
    // «I. …; / II. …; / III. Для інших осіб: / ставка …» — рядок переліку: під розділом із двокрапкою одразу «1.» чи «1)».
    if (c.unsure && !c.long && c.v > 1 && !/^1[.)]\s/.test(near(c.i, 1)) && !firstGone(c)) continue;
    if (!c.unsure) inList = false;
    else if (inList) continue;
    if (c.v === 1) {
      if (c.unsure && last && !last.unsure) {
        inList = true;
        continue;
      }
      flush();
      run = [c];
    } else if (last && c.v > last.v && c.v - last.v <= (run.length === 1 || c.unsure ? 1 : 3)) run.push(c);
  }
  flush();
}

const isBoundary = (l) => l.kind === 'article' || l.kind === 'section' || l.kind === 'section_title';

/** Заголовок розділу разом із назвою: «Розділ II ОРГАНИ СТАНДАРТИЗАЦІЇ». */
function sectionHeading(lines, i) {
  const head = lines[i].text.trim();
  let j = i + 1;
  while (j < lines.length && !lines[j].text.trim()) j++;
  return lines[j]?.kind === 'section_title' ? `${head}. ${lines[j].text.trim()}` : head;
}

export function outline(text, { max = 800 } = {}) {
  const lines = classifyLines(text);
  const items = [];
  lines.forEach((l, i) => {
    if (l.kind === 'section') items.push({ line: l.n, kind: 'section', text: sectionHeading(lines, i) });
    else if (l.kind === 'article') items.push({ line: l.n, kind: 'article', text: l.text.trim() });
  });
  return { total: items.length, items: items.slice(0, max) };
}

/** Повертає текст статті (з примітками про зміни) або підказку з найближчими номерами. */
export function extractArticle(text, articleId) {
  const want = normalizeArticleId(articleId);
  const lines = classifyLines(text);
  const idx = lines.findIndex((l) => l.kind === 'article' && l.articleId === want);
  if (idx === -1) {
    const base = want.split('-')[0];
    const near = lines
      .filter((l) => l.kind === 'article' && (l.articleId === base || l.articleId.startsWith(`${base}-`)))
      .slice(0, 15)
      .map((l) => l.text.trim());
    return { found: false, want, suggestions: near };
  }
  let end = lines.length;
  for (let j = idx + 1; j < lines.length; j++) {
    if (isBoundary(lines[j])) {
      end = j;
      break;
    }
  }
  const body = lines
    .slice(idx, end)
    .map((l) => l.text)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Найближчий розділ/глава вище — для контексту.
  let section = null;
  for (let j = idx - 1; j >= 0; j--) {
    if (lines[j].kind === 'section') {
      section = sectionHeading(lines, j);
      break;
    }
  }
  return { found: true, want, startLine: lines[idx].n, endLine: lines[end - 1]?.n ?? lines[idx].n, section, text: body };
}

/**
 * Пошук фрагмента в тексті з контекстом і назвою статті, де він трапився. Порівнюємо за foldForFind, а уривок і назву показуємо
 * так, як їх подає портал.
 */
export function findInText(text, query, { context = 1, maxMatches = 40, scopes = [] } = {}) {
  const q = foldForFind(query);
  if (!q[0]) return { total: 0, matches: [] };
  const lines = classifyLines(text);
  const matches = [];
  let total = 0;
  let heading = null;
  let section = null;
  // scopes — початки затверджених документів і додатків ({line, label}, за зростанням): з такого рядка назва останньої
  // статті закону вже не підпис збігу («50 МВт» у додатку — не «Стаття 29»).
  const starts = [...scopes].sort((a, b) => a.line - b.line);
  let next = 0;
  let scopeLabel = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    while (next < starts.length && l.n >= starts[next].line) {
      scopeLabel = starts[next].label || null;
      heading = null;
      section = null;
      next++;
    }
    if (l.kind === 'section') {
      section = sectionHeading(lines, i);
      heading = null;
    }
    if (l.kind === 'article') heading = l.text.trim();
    if (!foldForFind(l.text).some((x, k) => x.includes(q[k]))) continue;
    total += 1;
    if (matches.length >= maxMatches) continue;
    const from = Math.max(0, i - context);
    const to = Math.min(lines.length - 1, i + context);
    const snippet = lines
      .slice(from, to + 1)
      .map((x) => x.text.trim())
      .filter(Boolean)
      .join('\n');
    matches.push({ line: l.n, article: heading || (l.kind === 'section' || l.kind === 'section_title' ? section : null) || scopeLabel, section, snippet });
  }
  return { total, matches };
}

/** Посторінковий вивід за символами. */
export function page(text, offset = 0, maxChars = 30000) {
  const total = text.length;
  const start = Math.max(0, Math.min(offset, total));
  const end = Math.min(total, start + maxChars);
  return { chunk: text.slice(start, end), start, end, total, more: end < total };
}
