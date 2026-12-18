// Рядки, схожі на зміни до актів, яких розбір (parseInstructions) мовчки не показує: «визнати пункт 5 таким, що втратив
// чинність», «вилучити пункт 9», «скасувати наказ …», «перенести пункт 5 до розділу II». Самої зміни тут не розбираємо —
// лише кажемо людині, що вона є: без цього звіт стверджував би «змін не знайдено» (правило 8 CLAUDE.md).
// Вибираючи між зайвим рядком для людини і пропущеною зміною, беремо зайвий рядок.

import { ordinalValue } from './structure.js';

/**
 * Скільки знаків дозволено переглянути на один текст (з повторами). Проєктам корпусу вистачає 0,2 млн; межа — близько секунди
 * роботи: один довгий текст не має зупиняти спільний сервер. Решту не переглядаємо і кажемо, з якого рядка.
 */
const WORK_LIMIT = 5_000_000;
let spent = 0; // перегляд синхронний: лічильник — лише для поточного виклику missedChanges

const word = (s, flags = 'giu') => new RegExp(`(?<![\\p{L}'’ʼ])(?:${s})(?![\\p{L}])`, flags);

const FORCE_LOST = 'втра(?:тив|тила|тило|тили|чає|чають|тить|тять)\\s+чинність';
const LOST = new RegExp(`${FORCE_LOST}|(?<!\\p{L})(?:нечинн|недійсн)\\p{L}*`, 'iu');
const VERBS = {
  declare: word('визнати|вважати'),
  remove: word('вилучити|скасувати|відмінити|анулювати'),
  stop: word('зупинити|призупинити|припинити|поновити|відновити'),
  loses: word('(?:втрача(?:є|ють)|втрат(?:ить|ять))\\s+чинність'),
  deemed: word('(?:визна|вважа)(?:є|ю)ться'),
  change: word('внести|затвердити'),
};
/** Дієслова змін усередині блоку «такі зміни:» — коли розбір не показав підпункту зовсім. */
const IN_BLOCK = word(
  "перенести|перемістити|пересунути|переставити|помістити|поміняти|обміняти|об['’ʼ]?єднати|поділити|розділити|виділити|перейменувати|назвати|іменувати|нумерувати|перенумерувати|пронумерувати|" +
    'виправити|уточнити|оновити|змінити|замінити|додати|вставити|включити|виключити|доповнити|викласти|читати|вважати|закреслити|продовжити|збільшити|зменшити',
);
/** Початок підпункту зі зміною: дієслово, елемент («у пункті 5 …», «абзац другий …») або слова. «Міністерству …» — доручення. */
const IN_BLOCK_FIRST = /^\s*(?:\p{L}{3,}ти(?!\p{L})|(?:(?:у|в|до|після|перед|з|із)\s+)?(?:\p{L}+\s+)?(?:(?:під)?пункт|абзац|стат(?:т|ей)|частин|(?:під)?розділ|глав|параграф|додат|реченн|позиці|приміт|графу|графі|назв|слов|цифр))/iu;
const DIYU = word('дію', 'iu');

// ─── Правило самого проєкту, а не зміна: «орган може скасувати …», «має право вилучити …» ──────────────────────────

const MODAL = word(
  "може|можуть|можна|можливо|міг|могла|могло|могли|має|мають|немає|мусить|мусять|слід|варто|потрібно|необхідно|доцільно|вправі|повинен|повинна|повинно|повинні|зобов['’ʼ]?язан(?:ий|а|е|і|о)|" +
    'дозволя(?:є|ю)ться|дозволено|дозволити|забороня(?:є|ю)ться|заборонено|заборонити|(?:нада|набува|набу|наділ)\\p{L}*\\s+прав(?:о|а|ом)|без\\s+права',
);
/** Підрядне речення («осіб, які мають право …») — частина назви чи означення: до дієслова зміни воно не стосується. */
const RELATIVE = /^\s*(?:(?:[увзіа]|із|за|до|про|на|щодо|через|протягом|та|і)\s+)*(?:як(?:ий|а|е|і|ого|ої|их|ому|ій|им|ою|ими)|що|хто|кого|кому|де|коли|чи[йяїє]\p{L}*)(?!\p{L})/iu;
const INFINITIVE = /(?<!\p{L})\p{L}{2,}(?:ити|ати|яти|іти|їти|ути|сти|зти|оти|ерти)(?:ся|сь)?(?!\p{L})/giu;
/** «постановою … від … № 5», «Порядку …, затвердженого постановою … № 5»: слова з назви акта ні на що не впливають. */
const ACT_WORD = '(?:постанов|розпорядженн|наказ|указ|закон|кодекс|порядок|порядк|положенн|правил|інструкці|регламент|перелік|рішенн|методик|статут)\\p{L}*';
const APPROVED = new RegExp(`(?<!\\p{L})${ACT_WORD}(?!\\p{L})[^;]{0,400}?затвердж\\p{L}+[^;]{0,400}?(?:№|(?<!\\p{L})N)\\s*\\S+`, 'giu');
const blank = (s, re) => s.replace(re, (m) => ' '.repeat(m.length));

/**
 * Чи стоїть дієслово під «може», «має право», «повинен»: у тому самому реченні, не в підрядному і без іншого дієслова
 * між ними. «Порядку, за яким орган може відмовити, … визнати» — «може» тут про «відмовити».
 */
function ruled(prefix) {
  spent += prefix.length;
  const s = blank(prefix, APPROVED);
  for (const m of s.matchAll(MODAL)) {
    const from = s.lastIndexOf(',', m.index) + 1;
    const last = s.indexOf(',', m.index) < 0;
    const end = m.index + m[0].length;
    if (!last && RELATIVE.test(s.slice(from))) continue;
    const between = s.slice(end);
    spent += between.length;
    // «осіб, які мають право на зразки» без коми в кінці — «мають» без дієслова; «має право скасувати» — з ним.
    const inf = [...between.matchAll(INFINITIVE)].at(-1);
    if (inf) {
      const tail = between.slice(inf.index + inf[0].length);
      if (!/(?:(?<!\p{L})(?:або|чи|та|і|й|також|рішення)|^\s*,)\s*$/iu.test(tail)) continue;
    }
    return true;
  }
  return false;
}

// ─── Чого стосується: елемент акта або акт ─────────────────────────────────────────────────────────────────────────

const ELEMENT_WORD = '(?:(?:під)?пункт|абзац|стат(?:т|ей)|частин|(?:під)?розділ|глав|параграф|додат|реченн|позиці|приміт)\\p{L}*';
const ELEMENT = new RegExp(`(?<![\\p{L}'’])${ELEMENT_WORD}`, 'giu');
const WORDS = /(?<![\p{L}])(?:слов[оа]|цифр[аиу]|знаки?|речення|абзац|позиці[юїя])\s+[«"„“]/iu;
const ACT = new RegExp(`(?<!\\p{L})${ACT_WORD}(?!\\p{L})(?:[^;]{0,200}?(?:№|(?<!\\p{L})від\\s+\\d|Кабінет|Верховн|Президент|Міністерств|Україн)|\\s*$)`, 'iu');
const NUMBERED = /(?:№|(?<!\p{L})N)\s*\d|(?<!\p{L})від\s+\d{1,2}[\s.]/u;

/** Чи названо в уривку елемент акта з номером («пункт 9», «частину другу», «друге речення») або сам акт. */
function hasTarget(s) {
  spent += s.length;
  if (WORDS.test(s) || ACT.test(s) || /^\s*№\s*\d/u.test(s)) return true;
  for (const m of s.matchAll(ELEMENT)) {
    const next = s.slice(m.index + m[0].length).trimStart();
    if (!next) return true; // «вилучити пункт» — номер на наступному рядку
    const after = next.slice(0, 80).split(/[\s,;.]+/u)[0].replace(/[«»"]/g, '');
    const before = s.slice(Math.max(0, m.index - 80), m.index).trimEnd().split(/\s+/u).at(-1);
    if (/^\d/.test(after) || /^[IVXLCІХ]+$/u.test(after) || /^[«"„“]?\p{L}[»"”]?(?:\s|[,.;)]|$)/u.test(next) && !/^[увзйіаоя]\s/iu.test(next)) return true;
    if ((after && ordinalValue(after)) || (before && ordinalValue(before)) || /^додат/iu.test(m[0])) return true;
  }
  return false;
}

/** «Ця постанова», «пункт 5 цього Порядку» — сам проєкт. */
const OWN = new RegExp(`(?:(?<!\\p{L})${ELEMENT_WORD}[^,;.№]{0,60}?\\s)?(?<!\\p{L})ц(?:ей|я|е|і|ю|ього|ієї|им|ією|ими|их|ьому|ій)\\s+${ACT_WORD}`, 'giu');
/** «Ця постанова набирає чинності …, одночасно втрачає чинність …» — після іншого дієслова підмет уже може бути інший. */
const FINITE = /(?<!\p{L})\p{L}+(?:є|ють|ять|ать|уть|ить|їть)(?:ся)?(?!\p{L})/iu;
/** Сам проєкт — підмет: «Ця постанова втрачає чинність …», «Пункт 5 цієї постанови, крім …, втрачає чинність …». */
const OWN_FIRST = new RegExp(`(?:^|,\\s*що|,\\s*а)\\s*(?:(?:пункти?|підпункти?|абзаци?|статт[яі]|частин[аи]|розділи?|додат(?:ок|ки))\\s[^,;.№]{0,60}?ц(?:ього|ієї)|ц(?:ей|я|е))\\s+${ACT_WORD}[^;]*$`, 'iu');

/**
 * Чи йдеться про акт або його елемент, а не про дозвіл чи сертифікат: у реченні, крім самого проєкту, є ціль. «Дозвіл,
 * виданий за наказом № 5, втрачає чинність» — зайвий рядок для людини; пропущена зміна була б гірша.
 */
function aims(before, after) {
  const b = blank(before, OWN);
  if (NUMBERED.test(b)) return true; // «Ця постанова набирає чинності …, а постанова … № 5 втрачає чинність»
  if (OWN_FIRST.test(before) && !FINITE.test(before)) return false; // решта — винятки, дата чи умова: «… з дня набрання чинності Законом … № 5»
  if (hasTarget(b)) return true;
  const a = blank(after, OWN);
  if (hasTarget(a) || NUMBERED.test(a)) return true;
  // «З дня набрання чинності цим Законом втрачають чинність:» — самі акти нижче, списком.
  return /^\s*:\s*$/u.test(after);
}

const MARK = /^\s*(?:(?:\d+(?:[-.]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*[.)]|[IVXІХ]+\.|[а-щьюяєіїґ]\))\s*|[–—-]\s+)+/u;

const QUOTES = '«»"„“”‟';
/**
 * Текст у лапках — пробілами (довжина рядка не змінюється): назви актів, слова змін, нова редакція. Лапку без пари не
 * закриваємо далекою чужою: інакше решта проєкту стала б «цитатою», і про зміни в ній ніхто б не сказав.
 */
function maskQuotes(text) {
  const stack = [];
  const ranges = [];
  let row = 0;
  let blankRow = true; // від початку рядка — лише пробіли: лапка, що тут відкривається, починає нову редакцію
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') {
      row++;
      blankRow = true;
      continue;
    }
    if (!QUOTES.includes(c)) {
      if (blankRow && c.trim()) blankRow = false;
      continue;
    }
    const prev = text[i - 1];
    const next = text[i + 1];
    const opens = c === '«' || c === '„' || c === '‟' || ((c === '“' || c === '"') && (prev == null || /[\s(«„“"]/u.test(prev)) && next != null && /[\p{L}\d«„“"(]/u.test(next));
    if (opens) stack.push({ at: i, row, block: blankRow });
    else if (stack.length) {
      const o = stack.pop();
      if (row - o.row <= 3 || o.block) ranges.push([o.at + 1, i]);
    }
    blankRow = false;
  }
  let out = '';
  let done = 0;
  for (const [a, b] of ranges.sort((x, y) => x[0] - y[0])) {
    if (b <= done) continue; // лапки в лапках
    out += text.slice(done, Math.max(a, done)) + text.slice(Math.max(a, done), b).replace(/[^\n]/g, ' ');
    done = b;
  }
  return out + text.slice(done);
}

/** Літери й цифри без решти знаків і місце кожної в рядку. */
function keyOf(s) {
  const at = [];
  let k = '';
  const low = String(s).toLowerCase();
  for (let i = 0; i < low.length; i++) {
    if (!/[\p{L}\d]/u.test(low[i])) continue;
    k += low[i];
    at.push(i);
  }
  return { k, at };
}

/** Найдовший спільний уривок a і b: [початок у b, кінець у b). */
function common(a0, b0) {
  const [a, b] = [a0, b0].map((x) => x.slice(0, 3000));
  let best = [0, 0];
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      cur[j] = prev[j - 1] + 1;
      if (cur[j] > best[1] - best[0]) best = [j - cur[j], j];
    }
    prev = cur;
  }
  return best;
}

// ─── Заголовки блоків ──────────────────────────────────────────────────────────────────────────────────────────────

/** Заголовок додатка: «ЗМІНИ, що вносяться до …», «З М І Н И», «Зміни до Порядку …». «Зміни до … передбачають …» — речення, а не заголовок. */
const ANNEX_HEAD = /^\s*(?:ЗМІН[ИА]|З\sМ\sІ\sН\s[ИА]|Змін[иа](?:,?\s+що\s+вно(?:ся|си)ться(?!\p{L})|(?=\s*$|\s+(?:до|щодо)(?!\p{L}))(?!.*(?<!\p{L})\p{L}+(?:є|ють|ять|ать|уть|ить|їть)(?:ся)?(?!\p{L}))))(?!\p{L})/u;
/** «Затвердити такі, що додаються:» і пункт цього переліку «зміни, що вносяться до …». */
const ANNEX_LIST = /(?<!\p{L})дода(?:є|ю)ться\s*:\s*$/iu;
const ANNEX_ITEM = /^\s*[Зз]мін[иу](?:,?\s+що\s+вно(?:ся|си)ться|\s+до)(?!\p{L})/u;
/** Кінець речення чи підпункта. Крапка після «р.», «ст.», «м.» речення не закінчує: «від 5 травня 2020 р. N 5». */
const STOP = /;|(?<!(?<!\p{L})\p{L}{1,3})\.(?=\s+\p{Lu})/gu;
const BLOCK_HEAD = /^\s*(?:у|в)\s[\s\S]*:\s*$/iu;
/** Рівень позначки: «І.» — 0, «1.» — 1, «1)» — 2, «а)» — 3; без позначки — null. */
const levelOf = (text) => {
  const m = text.match(/^\s*(?:([IVXІХ]+\.)|(\d+(?:[-.]\d+)*\.)|(\d+(?:[-.]\d+)*\))|([а-щьюяєіїґ]\)))/u);
  return m ? [1, 2, 3, 4].findIndex((k) => m[k]) : null;
};

/**
 * Чи закінчує абзац q блок із заголовком p: «2.» після «1. Внести …», новий заголовок того самого рівня. Вкладене —
 * «1)» під «1.», нумерація, що знову почалася з «1.», заголовок одразу під заголовком без номера — блоку не закінчує.
 */
function closes(p, q) {
  if (p.level === null || q.level === null) return q.opens && q.i !== p.i + 1;
  if (q.level !== p.level) return q.level < p.level;
  return !p.num || q.num === p.num + 1 || (q.opens && q.num > p.num);
}

/** Заголовок «Внести … такі зміни:»: 'block' — зміни нижче; 'annex' — «зміни, що додаються». Доручення «внести зміни до своїх актів» — ні. */
function headKind(part) {
  const m = [...part.matchAll(VERBS.change)][0];
  if (!m || !/(?<!\p{L})змін[иу](?!\p{L})/iu.test(part) || ruled(part.slice(0, m.index))) return null;
  if (/(?<!\p{L})дода(?:є|ю)ться(?!\p{L})/iu.test(part)) return 'annex';
  if (/:\s*$/u.test(part) || /(?<!\p{L})такі\s+зміни(?!\p{L})/iu.test(part)) return 'block';
  const after = part.slice(m.index + m[0].length);
  return !/(?<!\p{L})до\s+(?:своїх|власних|їх|їхніх)(?!\p{L})/iu.test(after) && hasTarget(after) ? 'block' : null;
}

/**
 * @param {string} text — проєкт, як його передано
 * @param {Array} instructions — результат parseInstructions: про те, що він показав нерозібраним, удруге не кажемо
 * @returns {Array<{line, text, head: boolean, annex?: boolean, block?: true, rest?: true}>} head — «Внести … такі зміни:», у блоці якого не
 *   розібрано жодної зміни; annex — зміни «додаються», а додатка в тексті немає; block — підпункт блоку зі звичайною зміною («перенести»,
 *   «виключити»), якого розбір не показав; решта — «визнати таким, що втратив чинність», «вилучити», «скасувати» тощо;
 *   rest — з цього рядка текст не переглянуто: вичерпано WORK_LIMIT
 */
export function missedChanges(text, instructions) {
  spent = 0;
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const paras = paragraphs(src);
  const spans = instructions.map((x) => ({ from: x.line, to: x.line + String(x.raw ?? '').split('\n').length - 1, shown: !x.op, key: x.op ? '' : keyOf(maskQuotes(String(x.raw))).k }));
  // Скільки рядків до n (включно) розбір показав: так видно, чи зачіпає він абзац, без перегляду всіх змін.
  const seen = new Uint32Array(src.split('\n').length + 2);
  for (const x of spans) for (let n = x.from; n <= x.to && n < seen.length; n++) seen[n] = 1;
  for (let n = 1; n < seen.length; n++) seen[n] += seen[n - 1];
  const touches = (from, to) => seen[Math.min(to, seen.length - 1)] > seen[from - 1];

  const out = [];
  let end = paras.length; // абзац, на якому вичерпано межу роботи
  const enough = (i) => spent > WORK_LIMIT && (end = Math.min(end, i)) === i;

  let listed = false; // усередині переліку «такі, що додаються:»
  // Заголовки блоків і їхні межі: до наступного заголовка того самого чи вищого рівня.
  for (const p of paras) {
    if (enough(p.i)) break;
    const body = p.text.replace(MARK, '');
    p.head = listed && ANNEX_ITEM.test(body) ? 'annex' : ANNEX_HEAD.test(p.text) ? 'annexed' : headKind(body);
    if (ANNEX_LIST.test(body)) listed = true;
    else if (/\.\s*$/u.test(body)) listed = false;
    p.level = p.head === 'annexed' ? -1 : levelOf(p.text);
    p.num = Number(p.text.match(/^\s*(\d+)/u)?.[1] ?? 0);
    p.opens = Boolean(p.head) || (BLOCK_HEAD.test(body) && ACT.test(body));
  }
  // Додатків передано не менше, ніж названо, — усі на місці; менше — якого саме немає, невідомо.
  const allAnnexes = paras.filter((p) => p.head === 'annexed').length >= paras.filter((p) => p.head === 'annex').length;
  for (const p of paras) {
    if (!p.head || enough(p.i)) continue;
    p.end = p.i + 1;
    if (p.head === 'annex') continue; // самі зміни — окремим документом
    while (p.end < paras.length && (p.head === 'annexed' ? paras[p.end].head !== 'annexed' : !closes(p, paras[p.end]))) p.end++;
    spent += 10 * (p.end - p.i);
  }

  const firstOpen = paras.findIndex((p) => p.opens);
  for (const p of paras) {
    if (enough(p.i)) break;
    // Довжину зберігаємо: за місцем у цьому рядку беремо слова з тексту людини.
    const body = blank(blank(p.text, MARK), /\([^()]*\)/g);
    let start = 0;
    p.found = false;
    let mine = null;
    for (const part of body.split(new RegExp(`(${STOP.source})`, 'u'))) {
      const at = start;
      start += part.length;
      const hits = hitsOf(part);
      if (!hits.length) continue;
      // Що розбір уже показав нерозібраним: один його запис — одна зміна; решта змін у тих самих словах — пропущені.
      const pk = keyOf(part);
      mine ??= spans.filter((x) => x.shown && x.key && x.from <= p.to && x.to >= p.line);
      for (const x of mine) {
        if (x.used) continue;
        if (spent > WORK_LIMIT || hits.every((h) => h.shown)) break;
        spent += (Math.min(x.key.length, 3000) * pk.k.length) / 4;
        const [a, b] = common(x.key, pk.k);
        if (b - a < Math.min(12, x.key.length, pk.k.length)) continue;
        const hit = hits.find((h) => !h.shown && h.at >= pk.at[a] && h.at <= pk.at[b - 1]);
        if (hit) hit.shown = x.used = true;
      }
      hits.forEach((h, k) => {
        if (h.shown) return;
        const from = k ? hits[k - 1].end : 0;
        const words = p.raw.slice(at + from, at + Math.min(part.length, h.end + AROUND)).replace(MARK, '').replace(/^[\s,]+/u, '').replace(/\s+/g, ' ').trim();
        out.push({ line: p.line, text: hits.length === 1 && !body.slice(0, at).trim() ? p.raw.replace(MARK, '').replace(/\s+/g, ' ').trim() : words, head: false });
      });
      p.found = true;
    }
    // Підпункт блоку, якого розбір не показав зовсім: «1) перенести пункт 5 до розділу II;».
    if (!p.found && !p.head && firstOpen >= 0 && p.i > firstOpen && !touches(p.line, p.to)) {
      if (IN_BLOCK_FIRST.test(body) && hasTarget(body) && [...body.matchAll(IN_BLOCK)].some((m) => !ruled(body.slice(Math.max(0, m.index - AROUND), m.index)))) {
        out.push({ line: p.line, text: p.raw.replace(MARK, '').replace(/\s+/g, ' ').trim(), head: false, block: true });
        p.found = true;
      }
    }
  }
  const count = (is) => paras.reduce((sum, p) => (sum.push(sum.at(-1) + (is(p) ? 1 : 0)), sum), [0]);
  const found = count((p) => p.found);
  const heads = count((p) => p.head);
  // Про «зміни, що додаються» розбір уже сказав, що їх не розібрано, — це ті самі зміни.
  const annexSaid = paras.some((q) => q.head === 'annex' && touches(q.line, q.to));
  for (const p of paras) {
    if (!p.head || !(p.end <= end)) continue; // межі блоку за непереглянутим текстом не визначено
    if (p.head === 'annex' && allAnnexes) continue;
    if (found[p.end] > found[p.i] || touches(p.line, paras[p.end - 1].to)) continue;
    if (p.head === 'annexed' && annexSaid) continue;
    if (heads[p.end] > heads[p.i + 1]) continue; // вкладений порожній блок уже назве себе сам
    out.push({ line: p.line, text: p.raw.replace(MARK, '').replace(/\s+/g, ' ').trim(), head: true, annex: p.head === 'annex' });
  }
  if (end < paras.length) out.push({ line: paras[end].line, text: '', head: false, rest: true });
  return out.sort((a, b) => a.line - b.line);
}

/** Довший абзац переглядаємо частинами: час на речення росте швидше за його довжину. */
const PIECE = 3000;
/** Абзаци: [{i, line, to, text — без слів у лапках, raw — як у людини}]; довжина text і raw однакова. */
function paragraphs(src) {
  const lines = src.split('\n');
  const whole = [];
  let open = false; // попередній рядок нічим не закінчено
  maskQuotes(src).split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    const raw = lines[i].trim();
    const at = lines[i].length - lines[i].trimStart().length;
    const last = whole.at(-1);
    // Абзац, розірваний на рядки (PDF): продовження — з малої літери, а попередній рядок нічим не закінчено.
    if (last && open && last.to === i && /^\s*\p{Ll}/u.test(l) && !MARK.test(l)) {
      last.text.push(l.slice(at, at + raw.length));
      last.raw.push(raw);
      last.to = i + 1;
    } else whole.push({ line: i + 1, to: i + 1, text: [l], raw: [lines[i]] });
    open = !/[.;:!?»"”)]$/u.test(l.trimEnd().slice(-1));
  });
  const out = [];
  for (const p of whole) {
    const text = p.text.join(' ');
    const raw = p.raw.join(' ');
    for (let at = 0; at < text.length; ) {
      let to = Math.min(at + PIECE, text.length);
      if (to < text.length) {
        // Ріжемо там, де закінчується речення чи підпункт: останнє місце до PIECE, а якщо речення довше — перше після.
        const w = text.slice(at, at + 4 * PIECE);
        const stops = [...w.matchAll(STOP)].map((m) => m.index + 1);
        const stop = stops.findLast((n) => n <= PIECE) ?? stops[0];
        to = at + (stop ?? (w.length < 4 * PIECE ? w.length : w.lastIndexOf(' ') > 0 ? w.lastIndexOf(' ') : w.length));
      }
      out.push({ i: out.length, line: p.line, to: p.to, text: text.slice(at, to), raw: raw.slice(at, to) });
      at = to;
    }
  }
  return out;
}

/** Скільки знаків речення до і після дієслова переглядаємо: текст без крапок буває на сотні тисяч знаків. */
const AROUND = 1500;
/** Дієслова змін в одному реченні, що справді стосуються акта: [{at, end}]. */
function hitsOf(part) {
  const all = Object.entries(VERBS).filter(([k]) => k !== 'change').flatMap(([kind, re]) => [...part.matchAll(re)].map((m) => ({ kind, at: m.index, end: m.index + m[0].length }))).sort((a, b) => a.at - b.at);
  const out = [];
  for (const m of all) {
    const before = m.at > AROUND ? part.slice(m.at - AROUND, m.at).replace(/^\S*/u, '') : part.slice(0, m.at);
    const after = part.slice(m.end, m.end + AROUND);
    if (ruled(before) || !meant(m.kind, `${before}${part.slice(m.at, m.end)}${after}`, before, after)) continue;
    const prev = out.at(-1);
    // «скасувати або визнати …» — одна зміна, а «втрачає чинність» усередині «визнати таким, що втрачає чинність» — не друга.
    if (prev && (/^[\s,]*(?:та|і|й|або|чи)?\s*$/iu.test(part.slice(prev.end, m.at)) || (m.kind === 'loses' && prev.kind !== 'loses' && /^[^,]*(?:так(?:им|ою|ими)\s*,\s*що\s*)$/iu.test(part.slice(prev.end, m.at))))) {
      prev.end = m.end;
      continue;
    }
    out.push(m);
  }
  return out;
}

function meant(kind, part, before, after) {
  if (kind === 'loses') return !/так(?:им|ою|ими)\s*,\s*що\s*$/iu.test(before) && aims(before, after);
  if (kind === 'declare' || kind === 'deemed') {
    const lost = after.match(LOST) || before.match(LOST);
    if (!lost) return false;
    // «Визнати … таким, що втратив чинність» — про акти; «вважати недійсними» кажуть і про сертифікати, тож дивимося на ціль.
    if (kind === 'declare' && /чинність/iu.test(lost[0])) return true;
    return aims(before, after.replace(LOST, '').replace(/^\s*так(?:им|ою|ими)\s*,\s*що\s*,?/iu, ''));
  }
  if (kind === 'stop' && !DIYU.test(part)) return false;
  // «У разі порушення вимог пункту 5 рішення скасувати» — правило, якщо акта з реквізитами не названо.
  if (/(?<!\p{L})(?:якщо|у\s+разі|в\s+разі)(?!\p{L})/iu.test(before) && !NUMBERED.test(part)) return false;
  return hasTarget(part);
}
