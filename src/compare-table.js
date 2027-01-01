// Порівняльна таблиця (етап 0.2в, крок 3б): звірка колонок з офіційним текстом. Без мережі.
// Вхід — текст, вставлений з Word: клітинки через табуляцію, рядки таблиці — новим рядком. Word вставляє абзаци однієї клітинки
// окремими рядками без табуляції, тож колонку такого абзацу визначити не можна — він звіряється з обома текстами.
// Колонки — як в офіційній формі: «Зміст положення акта законодавства» | «Зміст відповідного положення проєкту акта».
// Текст з PDF (жодної табуляції чи «|»): клітинки йдуть одна за одною, кожен абзац розірвано на рядки завширшки з колонку —
// рядки склеюємо в абзаци (до крапки, «;», «:» чи початку нового елемента), колонку визначає звірка.

import { normalizeForMatch, parseActHeading, wholeNumText } from './amendments.js';
import { prepareText, stems, stripStamps } from './references.js';
import { changedFragment, ordinalValue } from './structure.js';

export const COLUMN_OLD = 'Зміст положення акта законодавства';
export const COLUMN_NEW = 'Зміст відповідного положення проєкту акта';

const COLUMN_HEAD = /зміст\s+(?:відповідного\s+)?положення\s+(?:акта|проєкту|проекту)/iu;
const PLACEHOLDER = /^(?:[.…\s]+|(?:(?:абзаци?|пункти?|підпункти?|частини?|статті|стаття|положення|норма|норми|речення|слова)\s+)?(?:відсутн|виключен)\p{L}*)[.;]?$/iu;
const PLACEHOLDER_PREFIX = /^(?:(?:абзаци?|пункти?|підпункти?|частини?|положення|речення|норми?)\s+відсутн\p{L}*|нов(?:а|ий|і)\s+(?:норма|норми|абзаци?|пункт|редакція))\s+(?=\S)/iu;
// Напис навпроти виключеного чи нового положення: «Виключити», «Норму виключено», «Пункт 3 скасовується», «Рядок відсутній», «Доповнено новим абзацом».
const MARK_VERBS = [
  ['gone', /^(?:виключ|вилуч)(?:ити|ається|аються|ен(?:о|ий|а|е|і))$/iu],
  ['repealed', /^скас(?:увати|овується|овуються|ован(?:о|ий|а|е|і))$/iu],
  ['none', /^відсутн(?:ій|я|є|і)$/iu],
  ['added', /^доповн(?:ити|юється|юються|ен(?:о|ий|а|е|і))$/iu],
];
const MARK_ELEMENT = /^(?:(?:під)?пункт(?:и|у|ів)?|абзац(?:и|у|ів)?|частин(?:а|и|у)?|стат(?:тя|ті|тю|ей)|норм(?:а|и|у)?|положен(?:ня|ь)|позиці(?:я|ї|ю|й)|ряд(?:ок|ка|ки|ків)|(?:під)?розділ(?:и|у|ів)?|глав(?:а|и|у)?|додат(?:ок|ка|ки|ків)|приміт(?:ка|ки|ку|ок)|речен(?:ня|ь)|слов(?:о|а)|слів)$/iu;
// Чим доповнено: «новим абзацом», «пунктами 5 і 6», «новою частиною третьою».
const MARK_ADDED = /^(?:нов(?:им|ою|ими)|(?:під)?пункт(?:ом|ами)|абзац(?:ом|ами)|частин(?:ою|ами)|статт(?:ею|ями)|норм(?:ою|ами)|положення(?:м|ми)|позиці(?:єю|ями)|ряд(?:ком|ками)|(?:під)?розділ(?:ом|ами)|глав(?:ою|ами)|додатк(?:ом|ами)|приміт(?:кою|ками)|речення(?:м|ми)|слов(?:ом|ами))$/iu;
const MARK_STAYS = /^(?:(?:за)?лиша(?:є|ю)ться|залиш(?:ити|ено))$/iu;
// Номер елемента: «3», «7–9», «5¹», «II», «а», «другий», «двадцять перший» — і сполучник між номерами.
const MARK_NUM = /^(?:\d[\d.\-–—¹²³⁰⁴-⁹]*|[IVXLCІХ]+|\p{L}|двадцять|тридцять|та|[-–—])$/iu;
// Тире чи власний номер на початку рядка: «- », «3. », «3) », «3⁻¹. », «а) ».
const OWN_NUMBER = /^(?:[-–—•]\s*)?(?:(?:\d+(?:[.-]\d+)*[⁻¹²³⁰⁴-⁹]*\s?[.)]|\p{L}\))\s*)?/u;
/**
 * Вид напису, якщо весь абзац — напис, інакше null: gone — «Виключити», repealed — «Скасовано», none — «Пункт 6 відсутній», added — «Доповнено
 * новим абзацом», new — «Нова норма», «Новий пункт 6», same — «Без змін», «Пункт 3 залишається без змін». Крім слів напису — лише назви елементів
 * і їхні номери. Будь-яке інше слово («Комісія виключається», «Пункт 3 виключити з переліку», «Договір діє без змін») — уже речення. Слово в
 * лапках («Вилучено») — позначка з тексту норми, а не напис; лапки бувають лише навколо літери чи цифри елемента («а»).
 */
function markKind(text) {
  if (text.length > 120) return null;
  const bare = text.replace(/[.;]$/u, '').replace(OWN_NUMBER, '').replace(/^\(([^()]*)\)$/u, '$1')
    .replace(/[«“"](\p{L}|\d+)[»”"]/gu, '$1');
  const words = bare.split(/[\s,()]+/u).filter(Boolean);
  const isName = (w) => MARK_ELEMENT.test(w) || MARK_NUM.test(w) || Boolean(ordinalValue(w));
  const named = (list) => !list.length || (list.some((w) => MARK_ELEMENT.test(w)) && list.every(isName));
  const dropIf = (list, re) => (re.test(list.at(-1) ?? '') ? list.slice(0, -1) : list);
  if (/^без$/iu.test(words.at(-2) ?? '') && /^змін$/iu.test(words.at(-1))) return named(dropIf(dropIf(words.slice(0, -2), MARK_STAYS), /^пропонується$/iu)) ? 'same' : null;
  if (/^нов(?:а|ий|е|і)$/iu.test(words[0] ?? '')) {
    if (/^нов/u.test(words[0]) && !/^\P{L}*\(/u.test(text)) return null; // «новий абзац» з малої літери — радше текст норми
    const [first, ...rest] = words.slice(1);
    return first && (MARK_ELEMENT.test(first) || /^редакція$/iu.test(first)) && rest.every(isName) ? 'new' : null;
  }
  const kindOf = (w) => MARK_VERBS.find(([, re]) => re.test(w))?.[0];
  const at = words.findIndex(kindOf);
  if (at < 0) return null;
  const kind = kindOf(words[at]);
  const after = words.slice(at + 1);
  const before = dropIf(words.slice(0, at), /^пропонується$/iu);
  if (kind === 'added') return named(before) && (!after.length || (after.some((w) => MARK_ADDED.test(w) && !/^нов/iu.test(w)) && after.every((w) => isName(w) || MARK_ADDED.test(w)))) ? kind : null;
  if (before.length && after.length) return null;
  return named([...before, ...after]) ? kind : null;
}
const isMark = (text) => markKind(text) !== null;
// Назва елемента в будь-якому відмінку («у пункті 7»), а не лише в тих, що бувають у написі.
const ELEMENT_FORM = /^(?:(?:під)?пункт|абзац|частин|стат(?:т|е)|норм|положен|позиці|ряд(?:ок|к)|(?:під)?розділ|глав|додат(?:ок|к)|приміт|речен|слов|слів)\p{L}{0,3}$/iu;
const EXCLUDE = /^(?:(?:виключ|вилуч)(?:ити|ається|аються)|скас(?:увати|овується|овуються))$/iu;
const EXTEND = /^доповн(?:ити|юється|юються)$/iu;
const isNumber = (w) => MARK_NUM.test(w) || Boolean(ordinalValue(w));
/**
 * Чи рядок акта сам є зміною до іншого акта: «пункт 7 виключити;», «виключити з пункту 7 абзац другий», «у пункті 7 слова «…» виключити».
 * Перед дієсловом — елемент із номером (не через кому: «…вимоги пункту 5, виключається…») або рядок із нього починається; після — елемент,
 * а за ним номер, лапки чи кінець («виключити частину третю», але не «виключити частину майна»). Власний номер рядка («2) виключити
 * заявника») не рахується. «Виключено» — примітка про вже виключене, а не зміна. verb — EXCLUDE (виключити, скасувати) чи EXTEND (доповнити).
 */
function isCommand(line, verb) {
  if (!(verb === EXTEND ? /доповн(?:ити|юється|юються)/iu : /(?:виключ|вилуч)(?:ити|ається|аються)|скас(?:увати|овується|овуються)/iu).test(line)) return false;
  if (/(?<!\p{L})слов(?:а|о|ом|ами)\s*[«“"]/iu.test(line)) return true;
  const words = line.replace(OWN_NUMBER, '').replace(/[«“"](\p{L})[»”"]/gu, '$1').match(/[,«“"]|[^\s,;:.()«»“”"]+/gu) || [];
  return words.some((w, i) => {
    if (!verb.test(w)) return false;
    let b = i - 1;
    while (b >= 0 && (isNumber(words[b]) || (words[b] === ',' && b < i - 1))) b--;
    if (b >= 0 && ELEMENT_FORM.test(words[b]) && (b < i - 1 || b === 0)) return true;
    const n = /^(?:з|із|зі|у|в|до|нов(?:им|ою|ими))$/iu.test(words[i + 1] || '') ? i + 2 : i + 1;
    const next = words[n + 1];
    return ELEMENT_FORM.test(words[n] || '') && (!next || /[«“"]/u.test(next) || (verb === EXTEND && /^так(?:ого|ими)$/iu.test(next)) || (isNumber(next) && !/^[зуйі]$/iu.test(next)));
  });
}
/** Напис із таблиці, що читається і як зміна до акта: «Пункт 3 виключити», «Доповнити пунктом 5», але не «Виключити» чи «3) виключити». */
const isNamedCommand = (text, verb) => { const words = text.split(/[\s,;.()]+/u); return words.some((w) => verb.test(w)) && words.some((w) => ELEMENT_FORM.test(w)); };
/** Що лишається від абзацу з PDF, коли на його початку — напис із сусідньої клітинки («Відсутня Стаття 5 …» — і «Стаття 5 …», і «5 …»). */
const afterMark = (text) => [...text.slice(0, 120).matchAll(/\s+/gu)]
  .filter((m) => isMark(text.slice(0, m.index))).map((m) => supNumber(text.slice(m.index + m[0].length)));
// Надрядковий номер у PDF розпадається: «2 1 . Установити …» — у базі «2-1. …».
const supNumber = (t) => t.replace(/^((?:…\s*)?\d+) (\d{1,2}) ?\.\s/u, '$1-$2. ');
// PDF ставить пробіли навколо апострофа, лапок і дужок: «суб ’ єкт», «“ Про … ”», «( далі – … )».
const pdfSpaces = (t) => t
  .replace(/(\p{L})\s*([’'ʼ])\s*(?=\p{L})/gu, '$1$2')
  .replace(/([«“„(])\s+/gu, '$1')
  .replace(/\s+([»”)])/gu, '$1')
  .replace(/\s+([,;:])/gu, '$1');
// Римський номер, розірваний пробілом («розділу І V»), — так, як його читають у тексті проєкту (prepareText). Лише де він схожий на розірваний:
// в акті тисячі рядків. Правила — там само: «розділів І і V» та номер у лапках не зшиваються.
const TORN_ROMAN = /(?:розділ|глав|книг|книзі|розд\.)\p{L}{0,3}\s+[IVXLІХ]{1,7}\s+[IVXLІХ]/iu;
const joinRoman = (t) => (TORN_ROMAN.test(t) ? prepareText(t).text : t);
// Позначки таблиці, яку склав сам сервер (make_comparison_table): це не текст положення.
const SERVER_MARK = /^\[(?:Не складено автоматично|У чинній редакції не знайдено)[^\]]*\]$/u;
const BR = /<br\s*\/?>/iu;
// «Закону України …» (родовий відмінок) — продовження речення, не назва; «Положення цього пункту …» — абзац, а не «Положення про …». «Додаток» — лише «Додаток до постанови … від … №»:
// у «Додаток 3 до Порядку (в редакції постанови … № 91)» постанова в дужках — та, що змінювала додаток, а не змінюваний акт.
const HEADING_START = /^(?:Порядок|Положення(?=\s+про\s|\s*,|\s*$)|Правила|Інструкція|Перелік|Статут|Регламент|Методика|Обов|Вимоги|Технічн|Закон(?!\p{L})|Кодекс(?!\p{L})|Конституція|Постанова|Указ(?!\p{L})|Наказ(?!\p{L})|Розпорядження|Додаток(?:\s+\S+)?\s+до\s+(?:постанови|розпорядження|наказу|указу)\s+[^()]*№|(?:постанова|розпорядження|наказ|указ)\s|[УВ]\s+(?:постанові|розпорядженні|наказі|указі|Законі|Кодексі|Порядку|Положенні|Правилах|Інструкції|Переліку|Статуті|Регламенті|Методиці)\s)/u;
// Реквізити акта окремим рядком під його назвою — весь рядок: «(Відомості Верховної Ради України, 2012 р., № 5, ст. 31)», «від 1 лютого 2020 р. № 100»,
// «(від 01.02.2020 № 100-IX)», «№ 100». Після номера — ще хіба назва акта в лапках чи реєстрація в Мін'юсті. «(в редакції постанови …)» — не вони.
const REQUISITES_START = /^\(?\s*(?:Відомост|ВВР(?!\p{L})|від\s|\d{1,2}[.\s]|№|N\s?\d)/iu;
const GAZETTE = '(?:Відомост\\p{L}+\\s+Верховної\\s+Ради(?:\\s+(?:України|УРСР|Української\\s+РСР))?|ВВР)(?:\\s*\\(ВВР\\))?\\s*,?\\s*\\d{4}(?!\\d)';
const GAZETTE_LINE = new RegExp(`^(?:\\(\\s*${GAZETTE}[^()]*\\)|${GAZETTE}[^()]*№[^()]*ст\\s?\\.\\s*\\d+(?:-\\d+)?(?:\\s*,?\\s*(?:із?|зі?)\\s+(?:наступними\\s+)?змінами)?)\\s*[.,:;]?$`, 'iu');
const NUMBER_LINE = /^(\()?\s*(?:(?:від\s+)?(\d{1,2}(?:\s*\.\s*\d{1,2}\s*\.\s*|\s+(?:січ|лют|берез|квіт|трав|черв|лип|серп|верес|жовт|листопад|груд)\p{L}*\s+)\d{4})(?:\s*(?:р\s?\.|року))?\s*)?(?:№|N)\s*(\d[\p{L}\d]*(?:\s*[./–—-]\s*[\p{L}\d]+)*)(?:\s*[«“„"]([^»”"ˮ]+)[»”"ˮ]|\s*,?\s*(зареєстрован\p{L}*\s+[ву]\s+Мін[^()]{0,120}№\s*\d+\/\d+))?\s*(\))?\s*[.,:;]?$/iu;
// Склеювання рядків PDF: абзац закінчується крапкою, «;», «:», «!», «?» (і, можливо, лапками чи дужкою після них);
// новий абзац починається номером елемента чи заголовком.
const PARA_END = /[.;:!?]["»”’)]*$/u;
// Заголовок («Стаття 16. Статус персоналу …») закінчується без крапки: наступний рядок з великої літери — уже абзац.
const HEADING_LINE = /^(?:Стаття|Розділ|Глава|Підрозділ)\s+\S+/u;
// Сміття з PDF (штрихкод, службові позначки): короткий рядок без пробілів із кількома знаками %@$<>`^~*{}|.
// Реєстраційний штамп на кожній сторінці: «… 123/45/67-26 від 01.01.2026» — теж не текст таблиці.
const isJunk = (t) => (!/\s/.test(t) && t.length <= 30 && (t.match(/[%@$<>`^~*{}|\\]/g) || []).length >= 2)
  || (t.length <= 160 && /\d+\/\d+(?:\/\d+)*-\d+\s+від\s+\d{2}\.\d{2}\.\d{4}\s*$/u.test(t));
const PARA_START = /^(?:\d+(?:[.-]\d+)*\s?[.)]\s|[а-яґєії]\)\s|(?:Стаття|Розділ|Глава|Підрозділ|Пункт|Абзац)\s|\p{Lu}{4,}(?:\s|$))/u;
// «Господарський процесуальний кодекс України» — назва кодексу, що не починається словом «Кодекс».
const CODE_TITLE = /^\p{Lu}[\p{Ll}'’-]+\s+(?:[\p{Ll}'’-]+\s+){0,2}кодекс\s+України$/u;
// Рядок підпису під таблицею: «посада | Ім'я ПРІЗВИЩЕ». Перелік посад закритий: нерозпізнаний підпис лишається розбіжністю.
const POSITION_START = /^(?:Міністр|(?:Віце-прем|Прем)['’ʼ]єр-міністр|Президент|Голова|(?:Генеральний\s+д|Д)иректор|Начальник|Керівник|Завідувач|(?:Державний\s+с|С)екретар|(?:Перший\s+з|З)аступник|Виконувач\s+обов['’ʼ]язків|(?:В|Т\.\s?в)\.\s?о\.)(?!\p{L})/u;
// Одне ім'я (велика літера, далі малі) і одне прізвище великими літерами, від трьох; дефіс і апостроф дозволено.
const PERSON_NAME = /^\p{Lu}(?:['’ʼ]?\p{Ll})+(?:-\p{Lu}(?:['’ʼ]?\p{Ll})+)*\s+\p{Lu}(?:['’ʼ-]?\p{Lu}){2,}$/u;

const PAGE_NUMBER = /^\s*(?:\d+|-\s*\d+\s*-)\s*$/;

/**
 * Чи має рядок із двох непорожніх клітинок вигляд підпису. Спільне слово в клітинках — ознака двох редакцій одного тексту.
 * Самого вигляду замало: «Начальник управління | Представник ЦНАП» — рядок додатка. Чи це підпис, вирішує compareBlock.
 */
function isSignature(left, right) {
  if (!POSITION_START.test(left) || /[.;:,]$/.test(left) || BR.test(left)) return false;
  if (!PERSON_NAME.test(right) || POSITION_START.test(right)) return false;
  const words = new Set(stems(left));
  return !stems(right).some((w) => words.has(w));
}

/**
 * Розбір таблиці: блоки за рядками-назвами актів, у кожному — абзаци з колонкою (left / right / unknown).
 * @returns {{blocks: Array<{heading, line, act, attachment, paras: Array<{text, side, line}>, marks: Array<{text, side, line}>}>, wide: number,
 *   orphans: number, orphanParas: Array<{text, side, line}>, orphanMarks: Array<{text, side, line}>, pdfLike: boolean}}
 *   marks — написи («Виключити», «Рядок відсутній», «Без змін»; kind — вид, див. markKind): чи це справді напис, а не абзац акта, вирішує compareBlock.
 *   Абзаци останніх рядків блоку, схожих на підпис, мають ще sign: [ліва клітинка, права клітинка].
 */
export function parseTable(text, { codes = [] } = {}) {
  const blocks = [];
  let block = null;
  let wide = 0;
  let orphans = 0;
  const orphanParas = []; // абзаци до першої назви акта — для таблиці без назви акта (check_amendments)
  const orphanMarks = []; // написи там само
  // Штамп електронного підпису з PDF (на кожній сторінці) — не абзаци таблиці.
  const lines = stripStamps(String(text ?? '')).split(/\r?\n/);
  // Сміття з PDF (штрихкод, підпис) буває з «|» — таблицею з «|» вважаємо лише кілька рядків з двома «|» і більше.
  const pipeRows = lines.filter((l) => (l.match(/\|/g) || []).length >= 2).length;
  const pdfLike = !lines.some((l) => l.includes('\t')) && pipeRows < 2;
  // Рядки, схожі на підпис, після яких у блоці ще нічого немає (номер рядка → клітинки): підпис стоїть у кінці таблиці.
  const tail = new Map();
  const markTail = () => {
    for (const p of block ? block.paras : orphanParas) if (tail.has(p.line)) p.sign = tail.get(p.line);
    tail.clear();
  };
  const add = (t, side, line) => {
    const s = joinRoman(t.replace(/\s+/g, ' ').trim());
    const skip = PLACEHOLDER.test(s) || SERVER_MARK.test(s);
    if (!skip && !/\p{L}.*\p{L}/u.test(s)) return;
    tail.clear(); // таблиця триває (і «…» — теж її рядок)
    if (skip) return;
    // Ліва колонка — чинний текст: навпроти нового положення там пишуть «… відсутній», «Доповнено», «Нова норма», а «пункт 7 виключити;» — рядок самого акта.
    const kind = markKind(s);
    if (kind && (side !== 'left' || !['gone', 'repealed'].includes(kind))) {
      (block ? block.marks : orphanMarks).push({ text: s, side, line, kind, at: (block ? block.paras : orphanParas).length });
      return;
    }
    if (!block) {
      orphans++;
      orphanParas.push({ text: s, side, line });
      return;
    }
    block.paras.push({ text: s, side, line });
  };
  let buf = null; // абзац з рядків PDF, що збирається
  const flush = () => {
    // «Абзац відсутній» з лівої клітинки в одному рядку з початком правої — заглушку відкидаємо.
    // Пробіли PDF навколо апострофа, лапок і дужок прибираємо.
    if (buf) add(pdfSpaces(supNumber(buf.text).replace(PLACEHOLDER_PREFIX, '')), 'unknown', buf.line);
    buf = null;
  };
  /**
   * PDF: чи напис у рядку k — окрема клітинка, а не слово з речення, перенесеного на кілька рядків. Слово з речення: абзац перед ним
   * не закінчено, а воно з малої літери, або речення триває далі з малої літери («Виключити» / «заявника з реєстру може …»).
   */
  const markCell = (t, k) => {
    if (!isMark(t) || (buf && !PARA_END.test(buf.text) && !/^\P{L}*\p{Lu}/u.test(t))) return false;
    if (/[.;]$/.test(t)) return true;
    let n = k + 1;
    while (n < lines.length && (!lines[n].trim() || isJunk(lines[n].trim()) || PAGE_NUMBER.test(lines[n]))) n++;
    const next = (lines[n] || '').trim();
    return !/^\p{Ll}/u.test(next) || PARA_START.test(next) || PLACEHOLDER.test(next) || isMark(next);
  };
  /** Текст рядка таблиці, у якому заповнено одну клітинку; '' — порожній рядок, null — клітинок кілька. */
  const onlyCell = (raw) => {
    const cells = (raw.includes('\t') ? raw.split('\t') : raw.split(/(?<!\\)\|/)).map((c) => c.replace(/\*\*/g, '').trim()).filter(Boolean);
    return cells.length > 1 ? null : cells[0] || '';
  };
  /**
   * Реквізити під назвою акта (рядок k — останній рядок назви; h — розбір назви): разом із назвою вони — заголовок таблиці. У PDF їх теж переносять
   * на кілька рядків. Якщо дата чи номер у назві вже є, інші під нею — не реквізити цього акта. null — під назвою щось інше.
   */
  const requisitesBelow = (heading, h, k) => {
    let s = '';
    for (let n = k + 1, taken = 0; n < lines.length && taken < 6; n++) {
      const cell = onlyCell(lines[n]);
      if (cell === null) return null;
      if (!cell || (pdfLike && (isJunk(cell) || PAGE_NUMBER.test(cell)))) continue;
      s = s ? `${s} ${cell}` : cell;
      taken++;
      if (taken === 1 && !REQUISITES_START.test(s)) return null;
      const num = s.match(NUMBER_LINE);
      if (!GAZETTE_LINE.test(s) && !(num && Boolean(num[1]) === Boolean(num[6]))) continue;
      if (num ? h.act.num || (num[2] && h.act.date) : h.act.gazette) return null;
      // Без дужок і зайвих пробілів — так, як ці реквізити пишуть в одному рядку з назвою.
      const plain = num ? [num[2] && `від ${num[2]}${/\p{L}/u.test(num[2]) ? ' р.' : ''}`, `№ ${num[3].replace(/\s+/g, '')}`, num[4] && `«${num[4]}»`, num[5]].filter(Boolean).join(' ') : s.startsWith('(') ? s : `(${s})`;
      const full = parseActHeading(`${heading.replace(/[\s,]+(?:від)?$/iu, '').replace(/(\d{4}) р \.$/u, '$1 р.')} ${plain}`, { codes });
      // Розбір назви реквізитів не побачив — лишаємо рядок абзацом: про закони з однаковою назвою check_amendments спитає людину, а не вгадає.
      if (!full?.act || (num ? !full.act.num : full.act.kind === 'law' && !full.act.gazette)) return null;
      return { heading: `${heading} ${s}`, h: { ...full, attachment: full.attachment ?? h.attachment }, k: n };
    }
    return null;
  };
  for (let k = 0; k < lines.length; k++) {
    let raw = lines[k];
    const line = k + 1;
    if (pdfLike && isJunk(raw.trim())) continue;
    // Назва акта в таблиці сервера — «| **назва** | |»: жирна перша клітинка, друга порожня (будь-яка назва документа).
    let boldHead = false;
    // Таблиця з «|» між клітинками (Markdown, копія з деяких редакторів): «| старий текст | новий текст |».
    // Markdown-таблиця сервера (make_comparison_table): абзаци клітинки — через <br>, змінені слова — **жирним**.
    if (!raw.includes('\t') && /\S\s*\|\s*\S|^\s*\|/.test(raw)) {
      if (/^\s*\|?\s*:?-{3,}/.test(raw)) continue;
      raw = raw.replace(/^\s*\|/, '').replace(/(?<!\\)\|\s*$/, '').split(/(?<!\\)\|/).join('\t');
      const [c0, ...rest] = raw.split('\t');
      boldHead = /^\s*\*\*[^*][\s\S]*\*\*\s*$/.test(c0) && !c0.trim().slice(2, -2).includes('**') && rest.every((c) => !c.trim());
      raw = raw.replace(/\*\*/g, '').replace(/\\([\\*|])/g, '$1').replace(/&lt;/g, '<');
    }
    const cells = raw.split('\t');
    const nonEmpty = cells.filter((c) => c.trim());
    if (COLUMN_HEAD.test(raw)) {
      flush();
      continue;
    }
    if (cells.length > 2 && nonEmpty.length > 2) {
      wide++;
      tail.clear();
      continue;
    }
    if (pdfLike && PAGE_NUMBER.test(raw)) continue; // номер сторінки посеред абзацу
    if (nonEmpty.length <= 1) {
      const t = (nonEmpty[0] || '').trim();
      // Рядок з однієї клітинки, що називає акт: «Порядок …, затверджений постановою … від … № …».
      // Word розбиває назву на кілька рядків («Положення про …,» / «затверджене постановою …») — пробуємо з наступними.
      // PDF: назва акта — лише з нового абзацу; рядок посеред абзацу («Закону України “Про …” є суб’єктами») — продовження.
      const midPara = pdfLike && buf && !PARA_END.test(buf.text);
      if (!midPara && (HEADING_START.test(t) || CODE_TITLE.test(t) || boldHead)) {
        let joined = t.split(BR).join(' ');
        let used = 0;
        let h = parseActHeading(joined, { codes });
        // Абзац норми закінчується крапкою чи «;» — такий рядок не початок назви, навіть якщо починається словом «Технічний».
        // PDF розриває назву на більше рядків, ніж Word.
        while (!h?.act && !/[.;]$/.test(t) && used < (pdfLike ? 5 : 3) && k + used + 1 < lines.length && !lines[k + used + 1].includes('\t')) {
          used++;
          joined = `${joined} ${lines[k + used].trim()}`;
          h = parseActHeading(joined, { codes });
        }
        if (h?.act) {
          flush();
          markTail();
          k += used;
          for (let more; (more = requisitesBelow(joined, h, k)); ) ({ heading: joined, h, k } = more);
          block = { heading: joined, line, act: h.act, attachment: h.attachment, paras: [], marks: [], pdf: pdfLike };
          blocks.push(block);
          continue;
        }
      }
      if (pdfLike) {
        if (!t) continue;
        // «Абзац відсутній» — окрема клітинка: не склеюємо з абзацом іншої колонки.
        if (PLACEHOLDER.test(t)) {
          flush();
          continue;
        }
        if (markCell(t, k)) {
          flush();
          add(t, 'unknown', line);
          continue;
        }
        if (buf && (PARA_END.test(buf.text) || PARA_START.test(t) || (HEADING_LINE.test(buf.text) && /^\p{Lu}/u.test(t)))) flush();
        // Перенос складного слова: «матеріально-» / «технічної» — без пробілу, дефіс лишається.
        buf = buf ? { ...buf, text: `${buf.text}${/\p{L}-$/u.test(buf.text) && /^\p{L}/u.test(t) ? '' : ' '}${t}` } : { text: t, line };
        continue;
      }
      for (const p of t.split(BR)) {
        if (cells.length === 2) add(p, cells[0].trim() ? 'left' : 'right', line);
        else add(p, 'unknown', line);
      }
      continue;
    }
    const signs = [...tail];
    for (const p of cells[0].split(BR)) add(p, 'left', line);
    for (const p of cells.slice(1).join(' ').split(BR)) add(p, 'right', line);
    const pair = nonEmpty.map((c) => c.replace(/\s+/g, ' ').trim());
    if (isSignature(...pair)) for (const [n, c] of [...signs, [line, pair]]) tail.set(n, c);
  }
  flush();
  markTail();
  return { blocks, wide, orphans, orphanParas, orphanMarks, pdfLike };
}

// Основи слів абзаців рахуємо раз: таблиця на тисячі абзаців × текст кодексу інакше звіряється хвилинами.
const stemCache = new Map();
const stemSet = (s) => {
  let v = stemCache.get(s);
  if (!v) {
    if (stemCache.size > 50000) stemCache.clear();
    v = new Set(stems(s));
    stemCache.set(s, v);
  }
  return v;
};

/** Схожість абзаців: частка спільних основ слів (усі слова й номери) від усіх різних основ обох абзаців. */
function similarity(a, b) {
  const A = stemSet(a);
  const B = stemSet(b);
  if (!A.size || !B.size) return 0;
  let c = 0;
  for (const x of A) if (B.has(x)) c++;
  return c / (A.size + B.size - c);
}

/** Чи є абзац у тексті: цілим рядком, а з «…» усередині — кожен шматок (від 10 символів) як частина тексту. */
function present(para, set, joined) {
  const n = normalizeForMatch(para).t;
  if (set.has(n)) return true;
  // PDF переносить абзац клітинки на кілька рядків: шматок абзацу (від 20 символів) — частина тексту, а не розбіжність.
  if (n.trim().length >= 20 && joined.includes(n.trim())) return true;
  if (/…|\.\.\./.test(para)) {
    const parts = para.split(/…|\.\.\./).map((x) => normalizeForMatch(x).t.trim()).filter((x) => x.length >= 10);
    return parts.length > 0 && parts.every((x) => joined.includes(x));
  }
  return false;
}

function closest(para, lines, min = 0.5) {
  let best = null;
  for (const l of lines) {
    const s = similarity(para, l);
    if (!best || s > best.s) best = { s, line: l };
  }
  return best && best.s >= min ? best.line : null;
}
// Абзац без колонки (текст з PDF): розбіжність — лише з майже тим самим абзацом (дрібні відмінності). Менш схожий
// «найближчий» абзац здебільшого інший абзац, а не помилка таблиці — такий абзац лише «не вдалося зіставити».
const UNKNOWN_MIN = 0.75;

/**
 * Звіряє абзаци блоку таблиці з текстом акта до і після змін.
 * @param {{paras, marks?}} block
 * @param {string} before — офіційний текст (затвердженого документа чи акта)
 * @param {string} after — той самий текст після застосованих інструкцій
 * @param {{unapplied?: boolean, torn?: Array<{num, restored: boolean}>}} opts — частину змін до цього акта сервер не застосував; номери нових
 *   елементів, які в тексті змін були рвані (#291): «17 . …» у таблиці з того самого PDF — не розбіжність, якщо в тексті після змін є «17¹. …»
 *   placed — after разом із новими елементами, місце яких перевіряє людина (#294): абзаци звіряємо з ним, а порядок («за цим положенням іде новий абзац») — ні
 * @returns {{checked, matched, items: Array<{line, side, status: 'differs'|'not_found'|'not_applied', text, official?, against, fragment?}>,
 *   notes?: Array<{line, note}>}} notes — застереження до написів «Без змін», готовими словами для людини (check_project показує їх як є)
 */
export function compareBlock(block, before, after, { unapplied = false, torn = [], placed = null } = {}) {
  const prep = (t) => {
    const lines = t.split('\n').map((x) => joinRoman(x.trim())).filter(Boolean);
    return { lines, set: new Set(lines.map((x) => normalizeForMatch(x).t)), joined: normalizeForMatch(lines.join(' ')).t };
  };
  const B = prep(before);
  const A = prep(placed ?? after);
  // Напис не звіряється — крім випадків, коли це може бути абзац самого акта: такий рядок є в тексті, хай і з іншим номером
  // («3) відсутні;» — «2) відсутні;»; «Пункт 3 виключено» — ні: це примітка про вже виключене), або акт сам змінює інші акти, а напис
  // називає елемент («пункт 9 виключити;»). Навпроти звичайного абзацу (не зміни до іншого акта) у лівій клітинці — завжди напис. Де лівої
  // клітинки не видно (PDF), справжній напис «Пункт 3 виключити» в такому акті дасть зайву розбіжність — краще, ніж сховати помилку.
  const marks = block.marks || [];
  const texts = marks.length ? [...B.lines, ...A.lines] : [];
  const noNumbers = (t) => normalizeForMatch(t).t.replace(/\s*[.;]$/u, '').replace(/\d+/g, '#');
  const ownLines = texts.filter((l) => isMark(l) && !/(?:виключ|вилуч)ен(?:о|ий|а|е|і)[.;]?$/iu.test(l));
  const markLines = new Set(ownLines.map(noNumbers));
  // «2) скасовано;» в акті, «2) скасовується;» у таблиці — помилка в тексті, а не напис.
  const unnamed = (t) => !t.split(/[\s,;.()]+/u).some((w) => ELEMENT_FORM.test(w));
  const ownKinds = new Set(ownLines.filter(unnamed).map(markKind).filter((k) => !['gone', 'none'].includes(k)));
  const amends = [EXCLUDE, EXTEND].filter((verb) => texts.some((l) => isCommand(l, verb)));
  const besidePlain = (m) => {
    const left = m.side === 'right' ? block.paras.filter((p) => p.side === 'left' && p.line === m.line) : [];
    return left.length > 0 && !left.some((p) => /(?<!\p{L})(?:виключ|вилуч|скас|виклас|замін|доповн)/iu.test(p.text));
  };
  const ownText = (m) => markLines.has(noNumbers(m.text)) || (ownKinds.has(m.kind) && unnamed(m.text)) || (amends.some((verb) => isNamedCommand(m.text, verb)) && !besidePlain(m));
  const own = marks.filter(ownText);
  // PDF: абзац перед написом обірвано, а в акті він триває — це кінець речення з великої літери («ставлять відмітку» / «Скасовано.»), а не напис.
  // Якщо ж після напису йде саме продовження абзацу, напис стоїть посередині: текст двох колонок чергується.
  const endings = new Map(); // абзац → напис, який його закінчує
  for (const m of block.pdf ? marks : []) {
    if (['gone', 'none'].includes(m.kind) || !unnamed(m.text) || own.includes(m)) continue;
    const prev = block.paras.filter((p) => p.line < m.line).at(-1);
    if (!prev || PARA_END.test(prev.text) || marks.some((x) => x.line > prev.line && x.line < m.line)) continue;
    const start = normalizeForMatch(prev.text).t.trim();
    if (start.length < 20 || [B, A].some(({ set }) => set.has(start))) continue;
    const rests = [B, A].flatMap(({ set }) => [...set].filter((l) => l.startsWith(`${start} `)).map((l) => l.slice(start.length + 1)));
    const next = normalizeForMatch(block.paras.find((p) => p.line > m.line)?.text ?? '').t.trim().slice(0, 20);
    if (rests.length && !(next && rests.some((l) => l.startsWith(next)))) endings.set(prev, m);
  }
  const whole = endings.size ? block.paras.map((p) => (endings.has(p) ? { ...p, text: `${p.text} ${endings.get(p).text}` } : p)) : block.paras;
  const all = own.length ? [...whole, ...own].sort((x, y) => x.line - y.line) : whole;
  /**
   * Рваний номер у таблиці: видно проміжок («17 .») або номер склав сервер і вже попросив його звірити. Інакше «17. …» замість «17¹. …» — розбіжність.
   * Проміжку перед дужкою («1 ) …») у таблиці з PDF уже не видно (pdfSpaces) — там його не вимагаємо.
   */
  const wholes = (text) => torn.map(({ num, restored }) => wholeNumText(text, num, (_, gap, mark) => restored || gap || (block.pdf && mark === ')'))).filter((x) => x !== text);
  /** PDF: напис злився з початком сусідньої клітинки, а решта абзацу — дослівно початок абзацу акта (до чи після змін). */
  const glued = (text) => afterMark(text).flatMap((x) => [x, ...wholes(x)]).map((x) => normalizeForMatch(x).t.trim())
    .some((x) => [B, A].some(({ set }) => set.has(x) || (x.length >= 20 && [...set].some((l) => l.startsWith(x)))));
  /** Розбіжність абзацу або null, якщо він збігається. */
  const check = (p) => {
    const inB = present(p.text, B.set, B.joined);
    const inA = [p.text, ...wholes(p.text)].some((x) => present(x, A.set, A.joined));
    const ok = p.side === 'left' ? inB : p.side === 'right' ? inA : inB || inA;
    if (ok || (block.pdf && glued(p.text))) return null;
    // Найближчий абзац: для лівої колонки — у чинному тексті, для правої — у тексті після змін, для невизначеної — де ближче.
    let against = p.side === 'right' ? 'after' : 'before';
    const min = block.pdf && p.side === 'unknown' ? UNKNOWN_MIN : 0.5;
    let near = closest(p.text, against === 'after' ? A.lines : B.lines, min);
    if (p.side === 'unknown') {
      const nearA = closest(p.text, A.lines, min);
      if (!near || (nearA && similarity(p.text, nearA) > similarity(p.text, near))) {
        near = nearA;
        against = 'after';
      }
    }
    const it = { line: p.line, side: p.side, text: p.text, against, status: near ? 'differs' : 'not_found' };
    // Нова редакція з таблиці відрізняється від абзацу, який проєкт не змінив, а частину змін сервер не застосував
    // (не розпізнано, помилка): розбіжність, найімовірніше, — саме ця незастосована зміна. Не звіряємо поштучно.
    if (near && against === 'after' && unapplied && B.set.has(normalizeForMatch(near).t)) it.status = 'not_applied';
    // Без колонки й зі змінами, яких сервер не застосував: схожий на чинний абзац текст — найімовірніше нова редакція з правої
    // колонки до незастосованої зміни. Не стверджуємо розбіжності.
    if (near && block.pdf && p.side === 'unknown' && against === 'before' && unapplied) it.status = 'not_applied';
    if (near) {
      it.official = near;
      it.fragment = changedFragment(near, p.text, 6);
    }
    return it;
  };
  // Підпис — останні рядки, схожі на нього, якщо ні рядка, ні його клітинок немає ні в чинному тексті, ні в тексті після змін.
  // Клітинка знайшлася хоча б в одному з них, навіть не у своїй колонці (колонки переплутано), — це рядок таблиці.
  // Шукаємо за обома колонками, а не «без колонки»: для тексту з PDF там вищий поріг схожості.
  // Рядок не відкидаємо: якщо це все ж положення, він лишається в підрахунку «не вдалося зіставити», а не зникає мовчки.
  const nowhere = (text) => ['left', 'right'].every((side) => check({ text, side })?.status === 'not_found');
  const paras = [...all];
  const signatures = [];
  while (paras.at(-1)?.sign) {
    const { line, sign: [left, right] } = paras.at(-1);
    const row = paras.filter((p) => p.line === line);
    if (![...row.map((p) => p.text), left, right].every(nowhere)) break;
    paras.splice(-row.length);
    signatures.unshift({ line, side: 'unknown', text: `${left} ${right}`, against: 'after', status: 'not_found' });
  }
  const items = paras.map(check).filter(Boolean);
  const matched = paras.length - items.length;
  // Майже всі абзаци без колонки (текст таблиці з PDF): звірка лише приблизна — людині варто знати чому.
  const noColumns = Boolean(block.pdf) || (all.length >= 10 && all.filter((p) => p.side === 'unknown').length > 0.8 * all.length);
  const asText = new Set([...own, ...endings.values()]);
  const notes = sameNotes(block, marks.filter((m) => !asText.has(m)), B, placed == null ? A : prep(after), unapplied);
  return { checked: paras.length + signatures.length, matched, items: [...items, ...signatures], noColumns, ...(notes.length && { notes }) };
}

/** Абзаци лівої клітинки (left) — написам і новим абзацам правої (right) за порядком: номер лівого → правий. score — наскільки пара слушна. */
function alignCells(left, right, score) {
  const best = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
  const pair = left.map((l) => right.map((r) => score(l, r)));
  for (let i = left.length - 1; i >= 0; i--) for (let k = right.length - 1; k >= 0; k--) best[i][k] = Math.max(best[i + 1][k], best[i][k + 1], pair[i][k] + best[i + 1][k + 1]);
  const out = new Map();
  for (let i = 0, k = 0; i < left.length && k < right.length;) {
    if (best[i][k] === best[i + 1][k]) i++;
    else if (best[i][k] === best[i][k + 1]) k++;
    else out.set(i++, right[k++]);
  }
  return out;
}

/**
 * Застереження до написів «Без змін»: навпроти стоїть положення, яке проєкт змінює чи виключає. Навпроти — ліва клітинка того самого рядка
 * таблиці, а в тексті з PDF, де колонок не видно, — попередній абзац. Якщо в клітинці кілька абзаців і зміну частини з них праворуч показано
 * (новий текст, «Виключити»), застереження — лише про ті, що лишилися.
 */
function sameNotes(block, marks, B, A, unapplied) {
  const same = marks.filter((m) => m.kind === 'same' && m.side !== 'left');
  if (!same.length) return [];
  const { paras } = block;
  const bare = (t) => normalizeForMatch(t).t.trim().replace(/\s*[.;,]$/u, '');
  const inB = (p) => present(p.text, B.set, B.joined);
  const inA = (p) => present(p.text, A.set, A.joined);
  const afterBare = new Set(A.lines.map(bare));
  const fresh = A.lines.filter((l) => !B.set.has(normalizeForMatch(l).t)); // рядки, які внесли зміни
  const closeness = (t, lines) => Math.max(0, ...lines.map((l) => similarity(t, l)));
  /** Абзац — новий текст (хай і з помилкою), а не чинний: у таблиці без колонок це кінець правої клітинки попереднього рядка. */
  const newLine = (p) => A.set.has(normalizeForMatch(p.text).t) && !B.set.has(normalizeForMatch(p.text).t); // і коротший за чинний: речення виключено
  const isNew = (p) => newLine(p) || (!inB(p) && (inA(p) || (p.side !== 'left' && closeness(p.text, fresh) > Math.max(0.5, closeness(p.text, B.lines)))));
  const changed = (p) => {
    if (B.set.has(normalizeForMatch(p.text).t)) return !afterBare.has(bare(p.text)); // цілий абзац: дописане речення — теж зміна
    if (!/…|\.\.\./.test(p.text) && inB(p)) return !inA(p);
    const near = closest(p.text, B.lines, block.pdf ? UNKNOWN_MIN : 0.5); // з помилкою чи пропуском «…»
    return Boolean(near) && !afterBare.has(bare(near));
  };
  const beforeBare = new Set(B.lines.map(bare));
  const lost = B.lines.filter((l) => !afterBare.has(bare(l)));
  /** За незміненим абзацом зміни вставили новий абзац чи підпункт того самого пункту (не новий пункт), а в таблиці його немає. */
  const extended = (p) => {
    const at = A.lines.findIndex((l) => bare(l) === bare(p.text));
    const next = at < 0 ? null : A.lines[at + 1];
    if (!next || beforeBare.has(bare(next)) || (PARA_START.test(next) && !/^(?:\d+(?:[.-]\d+)*[⁻¹²³⁰⁴-⁹]*|\p{L})\)/u.test(next))) return false;
    // Не нова редакція абзацу, який стояв тут раніше, і в таблиці нового тексту, схожого на нього, немає.
    if (closest(next, lost, 0.5)) return false;
    const n = bare(next);
    // PDF розриває абзац на частини — і в таблиці, і в тексті проєкту.
    const partOf = (x, y) => x.length >= 20 && y.includes(x);
    return !paras.some((x) => (isNew(x) || !inB(x)) && (similarity(next, x.text) >= 0.5 || partOf(bare(x.text), n) || partOf(n, bare(x.text))));
  };
  const quote = (p) => {
    const t = (block.pdf && afterMark(p.text)[0]) || p.text; // без напису з сусідньої клітинки
    return t.length > 80 ? `${t.slice(0, 79)}…` : t; // check_project показує до 260 знаків застереження
  };
  const notes = new Map(); // напис → положення навпроти, зміни яких таблиця не показує
  const note = (m, p) => notes.set(m, [...(notes.get(m) || []), p]);
  const rowless = same.filter((m) => block.pdf && m.side === 'unknown'); // колонок не видно
  const inRows = same.filter((m) => !rowless.includes(m));
  for (const m of rowless) {
    const prev = paras.filter((p) => p.line < m.line).at(-1);
    if (prev && !isNew(prev) && !marks.some((x) => x.line > prev.line && x.line < m.line) && (changed(prev) || extended(prev))) note(m, prev);
  }
  if (inRows.length) {
    const rows = [...new Set([...paras, ...marks].filter((x) => x.side !== 'unknown').map((x) => x.line))].sort((x, y) => x - y);
    const rowOf = (m) => rows.filter((l) => l <= m.line).at(-1);
    for (const row of new Set(inRows.map(rowOf))) {
      const above = rows.filter((l) => l < row).at(-1) ?? 0;
      const below = rows.find((l) => l > row) ?? Infinity;
      const left = paras.filter((p) => ((p.line === row && p.side === 'left') || (p.side === 'unknown' && p.line > above && p.line < row)) && !isNew(p));
      // Після напису можуть іти вже абзаци наступної лівої клітинки: там новий текст — лише той, що є після змін.
      const inCell = (x) => (x.line === row && x.side === 'right') || (x.side === 'unknown' && x.line > row && x.line < below);
      const first = Math.min(...inRows.filter((m) => rowOf(m) === row).map((m) => m.at));
      const right = [
        ...paras.map((p, i) => ({ p, at: i + 0.5 })).filter(({ p, at }) => inCell(p) && (isNew(p) || (!inB(p) && at < first))),
        ...marks.filter((m) => inCell(m) && ['same', 'gone', 'repealed'].includes(m.kind)).map((m) => ({ m, at: m.at })),
      ].sort((x, y) => x.at - y.at);
      const pairs = alignCells(left, right.map(({ p, m }) => p || m), (l, r) => {
        if (!r.kind) return similarity(l.text, r.text) >= 0.5 ? 3 : 0.9; // викладено зовсім інакше — теж показана зміна
        return changed(l) === (r.kind !== 'same') ? 1.5 : 1;
      });
      const said = right.filter(({ m }) => m?.kind === 'same').map(({ m }) => m);
      left.forEach((l, i) => {
        const r = pairs.get(i);
        if ((r && r.kind !== 'same') || !(changed(l) || extended(l))) return;
        // Напис один на кілька абзаців — про абзац, якому пари немає, каже найближчий напис нижче.
        note(r || said.find((m) => [...pairs].some(([k, x]) => k > i && x === m)) || said.at(-1), l);
      });
    }
  }
  const plain = same.filter((m) => !notes.has(m)).map((m) => m.line);
  const rowsOf = (list) => `${list.slice(0, 10).join(', ')}${list.length > 10 ? ` і ще ${list.length - 10}` : ''}`;
  // Разом — не більше чотирьох (п'яте буває про реквізити в заголовку): п'ять показує check_project. Про незастосовані зміни — першим.
  const found = same.filter((m) => notes.has(m)).map((m) => {
    const [p, ...more] = notes.get(m);
    const what = changed(p) ? 'це положення інше або його немає' : 'за цим положенням іде новий абзац, якого в таблиці немає,';
    return { line: m.line, note: `у рядку ${m.line} таблиці написано «Без змін», а після змін, які вніс сервер, ${what} — перевірте: «${quote(p)}»${more.length ? ` і ще абзаців цієї клітинки: ${more.length}` : ''}` };
  });
  const out = found.length > 3 ? found.slice(0, 2) : found;
  const rest = found.slice(out.length).map((x) => x.line);
  if (rest.length) out.push({ line: rest[0], note: `у рядках ${rowsOf(rest)} таблиці теж написано «Без змін», а зміни, які вніс сервер, цих положень стосуються — перевірте` });
  if (unapplied && plain.length) {
    const many = plain.length > 1;
    out.unshift({ line: plain[0], note: `${many ? 'написи' : 'напис'} «Без змін» (${many ? 'рядки' : 'рядок'} ${rowsOf(plain)} таблиці) звірено лише з тими змінами, які сервер вніс: решти змін до цього акта він не застосував` });
  }
  return out;
}
