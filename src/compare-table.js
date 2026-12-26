// Порівняльна таблиця (етап 0.2в, крок 3б): звірка колонок з офіційним текстом. Без мережі.
// Вхід — текст, вставлений з Word: клітинки через табуляцію, рядки таблиці — новим рядком. Word вставляє абзаци однієї клітинки
// окремими рядками без табуляції, тож колонку такого абзацу визначити не можна — він звіряється з обома текстами.
// Колонки — як в офіційній формі: «Зміст положення акта законодавства» | «Зміст відповідного положення проєкту акта».
// Текст з PDF (жодної табуляції чи «|»): клітинки йдуть одна за одною, кожен абзац розірвано на рядки завширшки з колонку —
// рядки склеюємо в абзаци (до крапки, «;», «:» чи початку нового елемента), колонку визначає звірка.

import { normalizeForMatch, parseActHeading } from './amendments.js';
import { stems, stripStamps } from './references.js';
import { changedFragment, ordinalValue } from './structure.js';

export const COLUMN_OLD = 'Зміст положення акта законодавства';
export const COLUMN_NEW = 'Зміст відповідного положення проєкту акта';

const COLUMN_HEAD = /зміст\s+(?:відповідного\s+)?положення\s+(?:акта|проєкту|проекту)/iu;
const PLACEHOLDER = /^(?:[.…\s]+|(?:(?:абзаци?|пункти?|підпункти?|частини?|статті|стаття|положення|норма|норми|речення|слова)\s+)?(?:відсутн|виключен)\p{L}*)[.;]?$/iu;
const PLACEHOLDER_PREFIX = /^(?:(?:абзаци?|пункти?|підпункти?|частини?|положення|речення|норми?)\s+відсутн\p{L}*|нов(?:а|ий|і)\s+(?:норма|норми|абзаци?|пункт|редакція))\s+(?=\S)/iu;
// Напис навпроти виключеного чи нового положення: «Виключити», «Норму виключено», «Пункт 3 виключається», «Рядок відсутній», «Відсутня норма».
const MARK_VERB = /^(?:(?:виключ|вилуч)(?:ити|ається|аються|ен(?:о|ий|а|е|і))|відсутн(?:ій|я|є|і))$/iu;
const MARK_ELEMENT = /^(?:(?:під)?пункт(?:и|у|ів)?|абзац(?:и|у|ів)?|частин(?:а|и|у)?|стат(?:тя|ті|тю|ей)|норм(?:а|и|у)?|положен(?:ня|ь)|позиці(?:я|ї|ю|й)|ряд(?:ок|ка|ки|ків)|(?:під)?розділ(?:и|у|ів)?|глав(?:а|и|у)?|додат(?:ок|ка|ки|ків)|приміт(?:ка|ки|ку|ок)|речен(?:ня|ь)|слов(?:о|а)|слів)$/iu;
// Номер елемента: «3», «7–9», «5¹», «II», «а», «другий», «двадцять перший» — і сполучник між номерами.
const MARK_NUM = /^(?:\d[\d.\-–—¹²³⁰⁴-⁹]*|[IVXLCІХ]+|\p{L}|двадцять|тридцять|та|[-–—])$/iu;
// Тире чи власний номер на початку рядка: «- », «3. », «3) », «3⁻¹. », «а) ».
const OWN_NUMBER = /^(?:[-–—•]\s*)?(?:(?:\d+(?:[.-]\d+)*[⁻¹²³⁰⁴-⁹]*\s?[.)]|\p{L}\))\s*)?/u;
/**
 * Чи весь абзац — такий напис: дієслово, а перед ним чи після нього — лише назви елементів і їхні номери. Будь-яке інше слово
 * («Комісія виключається», «Пункт 3 виключити з переліку») — уже речення. Слово в лапках («Вилучено») — позначка з тексту норми, а не напис;
 * лапки бувають лише навколо літери чи цифри елемента («а»).
 */
function isMark(text) {
  if (text.length > 120) return false;
  const bare = text.replace(/[.;]$/u, '').replace(OWN_NUMBER, '').replace(/^\(([^()]*)\)$/u, '$1')
    .replace(/[«“"](\p{L}|\d+)[»”"]/gu, '$1');
  const words = bare.split(/[\s,()]+/u).filter(Boolean);
  const at = words.findIndex((w) => MARK_VERB.test(w));
  if (at < 0) return false;
  const after = words.slice(at + 1);
  const before = words.slice(0, at);
  if (/^пропонується$/iu.test(before.at(-1))) before.pop();
  if (before.length && after.length) return false;
  const named = [...before, ...after];
  return !named.length || (named.some((w) => MARK_ELEMENT.test(w)) && named.every((w) => MARK_ELEMENT.test(w) || MARK_NUM.test(w) || ordinalValue(w)));
}
// Назва елемента в будь-якому відмінку («у пункті 7»), а не лише в тих, що бувають у написі.
const ELEMENT_FORM = /^(?:(?:під)?пункт|абзац|частин|стат(?:т|е)|норм|положен|позиці|ряд(?:ок|к)|(?:під)?розділ|глав|додат(?:ок|к)|приміт|речен|слов|слів)\p{L}{0,3}$/iu;
const EXCLUDE = /^(?:виключ|вилуч)(?:ити|ається|аються)$/iu;
const isNumber = (w) => MARK_NUM.test(w) || Boolean(ordinalValue(w));
/**
 * Чи рядок акта сам є зміною до іншого акта: «пункт 7 виключити;», «виключити з пункту 7 абзац другий», «у пункті 7 слова «…» виключити».
 * Перед дієсловом — елемент із номером (не через кому: «…вимоги пункту 5, виключається…») або рядок із нього починається; після — елемент,
 * а за ним номер, лапки чи кінець («виключити частину третю», але не «виключити частину майна»). Власний номер рядка («2) виключити
 * заявника») не рахується. «Виключено» — примітка про вже виключене, а не зміна.
 */
function isCommand(line) {
  if (!/(?:виключ|вилуч)(?:ити|ається|аються)/iu.test(line)) return false;
  if (/(?<!\p{L})слов(?:а|о)\s*[«“"]/iu.test(line)) return true;
  const words = line.replace(OWN_NUMBER, '').replace(/[«“"](\p{L})[»”"]/gu, '$1').match(/[,«“"]|[^\s,;:.()«»“”"]+/gu) || [];
  return words.some((w, i) => {
    if (!EXCLUDE.test(w)) return false;
    let b = i - 1;
    while (b >= 0 && (isNumber(words[b]) || (words[b] === ',' && b < i - 1))) b--;
    if (b >= 0 && ELEMENT_FORM.test(words[b]) && (b < i - 1 || b === 0)) return true;
    const n = /^(?:з|із|зі|у|в|до)$/iu.test(words[i + 1] || '') ? i + 2 : i + 1;
    const next = words[n + 1];
    return ELEMENT_FORM.test(words[n] || '') && (!next || /[«“"]/u.test(next) || (isNumber(next) && !/^[зуйі]$/iu.test(next)));
  });
}
/** Напис із таблиці, що читається і як зміна до акта: «Пункт 3 виключити», але не «Виключити» чи «3) виключити». */
const isNamedCommand = (text) => { const words = text.split(/[\s,;.()]+/u); return words.some((w) => EXCLUDE.test(w)) && words.some((w) => MARK_ELEMENT.test(w)); };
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
// Позначки таблиці, яку склав сам сервер (make_comparison_table): це не текст положення.
const SERVER_MARK = /^\[(?:Не складено автоматично|У чинній редакції не знайдено)[^\]]*\]$/u;
const BR = /<br\s*\/?>/iu;
// «Закону України …» (родовий відмінок) — продовження речення, не назва; «Положення цього пункту …» — абзац, а не «Положення про …». «Додаток» — лише «Додаток до постанови … від … №»:
// у «Додаток 3 до Порядку (в редакції постанови … № 91)» постанова в дужках — та, що змінювала додаток, а не змінюваний акт.
const HEADING_START = /^(?:Порядок|Положення(?=\s+про\s|\s*,|\s*$)|Правила|Інструкція|Перелік|Статут|Регламент|Методика|Обов|Вимоги|Технічн|Закон(?!\p{L})|Кодекс(?!\p{L})|Конституція|Постанова|Указ(?!\p{L})|Наказ(?!\p{L})|Розпорядження|Додаток(?:\s+\S+)?\s+до\s+(?:постанови|розпорядження|наказу|указу)\s+[^()]*№|(?:постанова|розпорядження|наказ|указ)\s|[УВ]\s+(?:постанові|розпорядженні|наказі|указі|Законі|Кодексі|Порядку|Положенні|Правилах|Інструкції|Переліку|Статуті|Регламенті|Методиці)\s)/u;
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
 *   marks — написи («Виключити», «Рядок відсутній»): чи це справді напис, а не абзац акта, вирішує compareBlock.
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
    const s = t.replace(/\s+/g, ' ').trim();
    const skip = PLACEHOLDER.test(s) || SERVER_MARK.test(s);
    if (!skip && !/\p{L}.*\p{L}/u.test(s)) return;
    tail.clear(); // таблиця триває (і «…» — теж її рядок)
    if (skip) return;
    // Ліва колонка — чинний текст: навпроти нового положення там пишуть лише «… відсутній», а «пункт 7 виключити;» — рядок самого акта.
    if (isMark(s) && (side !== 'left' || /відсутн/iu.test(s))) {
      (block ? block.marks : orphanMarks).push({ text: s, side, line });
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
        let joined = t;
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
          block = { heading: joined, line, act: h.act, attachment: h.attachment, paras: [], marks: [], pdf: pdfLike };
          blocks.push(block);
          k += used;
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
 * @param {{unapplied?: boolean}} opts — частину змін до цього акта сервер не застосував
 * @returns {{checked, matched, items: Array<{line, side, status: 'differs'|'not_found'|'not_applied', text, official?, against, fragment?}>}}
 */
export function compareBlock(block, before, after, { unapplied = false } = {}) {
  const prep = (t) => {
    const lines = t.split('\n').map((x) => x.trim()).filter(Boolean);
    return { lines, set: new Set(lines.map((x) => normalizeForMatch(x).t)), joined: normalizeForMatch(lines.join(' ')).t };
  };
  const B = prep(before);
  const A = prep(after);
  // Напис не звіряється — крім випадків, коли це може бути абзац самого акта: такий рядок є в тексті, хай і з іншим номером
  // («3) відсутні;» — «2) відсутні;»; «Пункт 3 виключено» — ні: це примітка про вже виключене), або акт сам змінює інші акти, а напис
  // називає елемент («пункт 9 виключити;»). Навпроти звичайного абзацу (не зміни до іншого акта) у лівій клітинці — завжди напис. Де лівої
  // клітинки не видно (PDF), справжній напис «Пункт 3 виключити» в такому акті дасть зайву розбіжність — краще, ніж сховати помилку.
  const marks = block.marks || [];
  const texts = marks.length ? [...B.lines, ...A.lines] : [];
  const noNumbers = (t) => normalizeForMatch(t).t.replace(/\s*[.;]$/u, '').replace(/\d+/g, '#');
  const markLines = new Set(texts.filter((l) => isMark(l) && !/ен(?:о|ий|а|е|і)[.;]?$/iu.test(l)).map(noNumbers));
  const amends = texts.some(isCommand);
  const besidePlain = (m) => {
    const left = m.side === 'right' ? block.paras.filter((p) => p.side === 'left' && p.line === m.line) : [];
    return left.length > 0 && !left.some((p) => /(?<!\p{L})(?:виключ|вилуч|виклас|замін|доповн)/iu.test(p.text));
  };
  const ownText = (m) => markLines.has(noNumbers(m.text)) || (amends && isNamedCommand(m.text) && !besidePlain(m));
  const own = marks.filter(ownText);
  const all = own.length ? [...block.paras, ...own].sort((x, y) => x.line - y.line) : block.paras;
  /** PDF: напис злився з початком сусідньої клітинки, а решта абзацу — дослівно початок абзацу акта (до чи після змін). */
  const glued = (text) => afterMark(text).map((x) => normalizeForMatch(x).t.trim())
    .some((x) => [B, A].some(({ set }) => set.has(x) || (x.length >= 20 && [...set].some((l) => l.startsWith(x)))));
  /** Розбіжність абзацу або null, якщо він збігається. */
  const check = (p) => {
    const inB = present(p.text, B.set, B.joined);
    const inA = present(p.text, A.set, A.joined);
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
  return { checked: paras.length + signatures.length, matched, items: [...items, ...signatures], noColumns };
}
