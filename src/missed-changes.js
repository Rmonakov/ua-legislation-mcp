// Рядки, схожі на зміни до актів, яких розбір (parseInstructions) мовчки не показує: «визнати пункт 5 таким, що втратив
// чинність», «вилучити пункт 9», «скасувати наказ …», «перенести пункт 5 до розділу II». Самої зміни тут не розбираємо —
// лише кажемо людині, що вона є: без цього звіт стверджував би «змін не знайдено» (правило 8 CLAUDE.md).
// Вибираючи між зайвим рядком для людини і пропущеною зміною, беремо зайвий рядок.

import { ordinalValue } from './structure.js';

const word = (s, flags = 'giu') => new RegExp(`(?<![\\p{L}'’ʼ])(?:${s})(?![\\p{L}])`, flags);

const FORCE_LOST = 'втра(?:тив|тила|тило|тили|чає|чають|тить|тять)\\s+чинність';
const LOST = new RegExp(`${FORCE_LOST}|(?<!\\p{L})(?:нечинн|недійсн)\\p{L}*`, 'iu');
const VERBS = {
  declare: word('визнати|вважати'),
  remove: word('вилучити|скасувати|відмінити|анулювати'),
  stop: word('зупинити|припинити|поновити|відновити'),
  loses: word('(?:втрача(?:є|ють)|втрат(?:ить|ять))\\s+чинність'),
  deemed: word('(?:визна|вважа)(?:є|ю)ться'),
  change: word('внести'),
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
  const s = blank(prefix, APPROVED);
  for (const m of s.matchAll(MODAL)) {
    const from = s.lastIndexOf(',', m.index) + 1;
    const last = s.indexOf(',', m.index) < 0;
    const end = m.index + m[0].length;
    if (!last && RELATIVE.test(s.slice(from))) continue;
    const between = s.slice(end);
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
  if (WORDS.test(s) || ACT.test(s) || /^\s*№\s*\d/u.test(s)) return true;
  for (const m of s.matchAll(ELEMENT)) {
    const next = s.slice(m.index + m[0].length).trimStart();
    if (!next) return true; // «вилучити пункт» — номер на наступному рядку
    const after = next.split(/[\s,;.]+/u)[0].replace(/[«»"]/g, '');
    const before = s.slice(0, m.index).trimEnd().split(/\s+/u).at(-1);
    if (/^\d/.test(after) || /^[IVXLCІХ]+$/u.test(after) || /^[«"„“]?\p{L}[»"”]?(?:\s|[,.;)]|$)/u.test(next) && !/^[увзйіаоя]\s/iu.test(next)) return true;
    if ((after && ordinalValue(after)) || (before && ordinalValue(before)) || /^додат/iu.test(m[0])) return true;
  }
  return false;
}

/** «Ця постанова», «пункт 5 цього Порядку» — сам проєкт. */
const OWN = new RegExp(`(?:(?<!\\p{L})${ELEMENT_WORD}[^,;.№]{0,60}?\\s)?(?<!\\p{L})ц(?:ей|я|е|і|ю|ього|ієї|им|ією|ими|их|ьому|ій)\\s+${ACT_WORD}`, 'giu');
/** Уривок, що лише уточнює: «видані за наказом № 5», «відповідно до …», «крім пункту 5», «у разі …». */
const SIDE = /^(?:(?:у|в|за)\s+(?:разі|умови)|крім|окрім|за\s+винятком|відповідно|згідно|на\s+підставі|після|якщо|\p{L}{2,}(?:ан|ен|єн|ят)(?:ий|а|е|і|ого|ої|их|ому|ій|им|ою|ими|у)(?!\p{L}))/iu;
/** «Установити, що пункт 3 … втрачає чинність»: після «що» — саме рішення, а не уточнення. */
const DECIDED = /(?<!\p{L})(?:[ув]становити|визначити|постановити)\s*,?\s*що(?!\p{L})/giu;
const ACT_FIRST = /^(?:(?:з|із|від)\s+\d[^,]*?року\s+)?(?:(?:а|та|і|також)\s+)?(?:постанов[аи]|розпорядження|накази?|укази?|закони?|кодекс|поряд(?:ок|ки)|положення|правила|інструкці[яї]|регламенти?|перелік|методик[аи]|статут|акти)(?!\p{L})/iu;
const DATE_FIRST = /^[\s,]*(?:(?:з|із|від|до)\s+\d[^,]*?(?:року|р\.)\s*,?\s*)?/iu;
const NAMES_FIRST = new RegExp(`^(?:(?:такі|деякі|усі|всі|також|раніше|\\p{L}+(?:ий|а|е|і|ї|у|ю))\\s+){0,3}(?:${ACT_WORD}|акт(?:и|ів|а)?|${ELEMENT_WORD})(?!\\p{L})`, 'iu');
const CONDITION = /(?<!\p{L})(?:разі|умови|якщо|коли|дня|дати|моменту|після|відповідно|згідно|підставі|набрання|набуття)(?!\p{L})/iu;

/**
 * Чи йдеться саме про акт або його елемент, а не про дозвіл, сертифікат чи рішення, де акт лише згадано: «Дозвіл, виданий
 * відповідно до пункту 5, втрачає чинність». before — текст до дієслова, after — після.
 */
function aims(before, after) {
  const b = blank(blank(before, OWN), DECIDED);
  const segs = b.split(',');
  if (/(?:№|(?<!\p{L})N)\s*\d[^,]*$/u.test(segs.at(-1))) return true; // «… № 9102 втрачає чинність»
  let at = 0;
  for (const seg of segs) {
    const t = seg.trim();
    const rest = b.slice(at).trim();
    at += seg.length + 1;
    if (!t || SIDE.test(t) || RELATIVE.test(t)) continue;
    if (hasTarget(t) || ACT_FIRST.test(t) || (ACT.test(rest) && new RegExp(`(?<!\\p{L})${ACT_WORD}`, 'iu').test(t) && !/(?<!\p{L})рішенн/iu.test(t))) return true;
  }
  const a = blank(after, OWN).replace(DATE_FIRST, '');
  if (NAMES_FIRST.test(a)) return true;
  const first = a.split(',')[0];
  if (NUMBERED.test(first) && !CONDITION.test(first.slice(0, first.search(NUMBERED)))) return true;
  // «З дня набрання чинності цим Законом втрачають чинність:» — самі акти нижче, списком.
  return /^\s*:\s*$/u.test(after) && /^\s*(?:$|(?:з|із|від|після|одночасно|водночас|у\s+зв)(?!\p{L}))/iu.test(before);
}

const MARK = /^\s*(?:(?:\d+(?:[-.]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*[.)]|[IVXІХ]+\.|[а-щьюяєіїґ]\))\s*|[–—-]\s+)+/u;

const QUOTES = '«»"„“”‟';
/**
 * Текст у лапках — пробілами (довжина рядка не змінюється): назви актів, слова змін, нова редакція. Лапку без пари не
 * закриваємо далекою чужою: інакше решта проєкту стала б «цитатою», і про зміни в ній ніхто б не сказав.
 */
function maskQuotes(text) {
  const out = text.split('');
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!QUOTES.includes(c)) continue;
    const prev = text[i - 1];
    const next = text[i + 1];
    const opens = c === '«' || c === '„' || c === '‟' || ((c === '“' || c === '"') && (prev == null || /[\s(«„“"]/u.test(prev)) && next != null && /[\p{L}\d«„“"(]/u.test(next));
    if (opens) {
      stack.push(i);
      continue;
    }
    if (!stack.length) continue;
    const from = stack.pop();
    const inside = text.slice(from + 1, i);
    const breaks = inside.split('\n').length - 1;
    const block = !text.slice(text.lastIndexOf('\n', from - 1) + 1, from).trim(); // нова редакція — з нового рядка
    if (breaks > 3 && !block) continue;
    for (let k = from + 1; k < i; k++) if (text[k] !== '\n') out[k] = ' ';
  }
  return out.join('');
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

const ANNEX_HEAD = /^\s*(?:ЗМІН[ИА]|Змін[иа]),?\s+що\s+вно(?:ся|си)ться(?!\p{L})/u;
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
 * @returns {Array<{line, text, head: boolean}>} head — «Внести … такі зміни:», після якого не розібрано жодної зміни
 */
export function missedChanges(text, instructions) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  const masked = maskQuotes(src).split('\n');
  // Абзац, розірваний на рядки (PDF): продовження — з малої літери, а попередній рядок нічим не закінчено.
  const paras = [];
  masked.forEach((l, i) => {
    if (!l.trim()) return;
    const last = paras.at(-1);
    if (last && last.to === i && /^\s*\p{Ll}/u.test(l) && !MARK.test(l) && !/[.;:!?»"”)]\s*$/u.test(last.text)) {
      last.text += ` ${l.trim()}`;
      last.raw += ` ${lines[i].trim()}`;
      last.to = i + 1;
    } else paras.push({ line: i + 1, to: i + 1, text: l, raw: lines[i] });
  });
  const spans = instructions.map((x) => ({ from: x.line, to: x.line + String(x.raw ?? '').split('\n').length - 1, shown: !x.op, key: x.op ? '' : keyOf(maskQuotes(String(x.raw))).k }));
  const touches = (p) => spans.some((x) => x.from <= p.to && x.to >= p.line);

  // Заголовки блоків і їхні межі: до наступного заголовка того самого чи вищого рівня.
  paras.forEach((p, i) => {
    const body = p.text.replace(MARK, '');
    p.head = ANNEX_HEAD.test(p.text) ? 'annexed' : headKind(body);
    p.level = p.head === 'annexed' ? -1 : levelOf(p.text);
    p.num = Number(p.text.match(/^\s*(\d+)/u)?.[1] ?? 0);
    p.opens = Boolean(p.head) || (BLOCK_HEAD.test(body) && ACT.test(body));
    p.i = i;
  });
  const annexed = paras.find((p) => p.head === 'annexed');
  for (const p of paras) {
    if (!p.head) continue;
    p.end = paras.length;
    if (p.head === 'annex') continue; // самі зміни — окремим документом нижче
    for (const q of paras.slice(p.i + 1)) {
      if (p.head === 'annexed' ? q.head !== 'annexed' : !closes(p, q)) continue;
      p.end = q.i;
      break;
    }
  }

  const out = [];
  const firstOpen = paras.findIndex((p) => p.opens);
  for (const p of paras) {
    // Довжину зберігаємо: за місцем у цьому рядку беремо слова з тексту людини.
    const body = blank(blank(p.text, MARK), /\([^()]*\)/g);
    let start = 0;
    p.found = false;
    // Крапка після «р.», «ст.», «м.» речення не закінчує: «від 5 травня 2020 р. N 5».
    for (const part of body.split(/(;|(?<!(?<!\p{L})\p{L}{1,3})\.(?=\s+\p{Lu}))/u)) {
      const at = start;
      start += part.length;
      const hits = hitsOf(part);
      if (!hits.length) continue;
      // Що розбір уже показав нерозібраним: один його запис — одна зміна; решта змін у тих самих словах — пропущені.
      const pk = keyOf(part);
      for (const x of spans) {
        if (!x.shown || x.from > p.to || x.to < p.line || !x.key) continue;
        const [a, b] = common(x.key, pk.k);
        if (b - a < Math.min(12, x.key.length, pk.k.length)) continue;
        const hit = hits.find((h) => !h.shown && h.at >= pk.at[a] && h.at <= pk.at[b - 1]);
        if (hit) hit.shown = true;
      }
      hits.forEach((h, k) => {
        if (h.shown) return;
        const from = k ? hits[k - 1].end : 0;
        const words = p.raw.slice(at + from, at + Math.min(part.length, h.end + AROUND)).replace(MARK, '').replace(/^[\s,]+/u, '').replace(/\s+/g, ' ').trim();
        out.push({ line: p.line, text: hits.length === 1 && !body.slice(0, at).trim() ? p.raw.replace(MARK, '').replace(/\s+/g, ' ').trim() : words, head: false });
        p.found = true;
      });
      p.found ||= hits.some((h) => h.shown);
    }
    // Підпункт блоку, якого розбір не показав зовсім: «1) перенести пункт 5 до розділу II;».
    if (!p.found && !p.head && firstOpen >= 0 && p.i > firstOpen && !touches(p) && !/:\s*$/u.test(body)) {
      const verb = [...body.matchAll(IN_BLOCK)].find((m) => !ruled(body.slice(0, m.index)));
      if (verb && IN_BLOCK_FIRST.test(body) && hasTarget(body)) {
        out.push({ line: p.line, text: p.raw.replace(MARK, '').replace(/\s+/g, ' ').trim(), head: false });
        p.found = true;
      }
    }
  }
  for (const p of paras) {
    if (!p.head) continue;
    if (p.head === 'annex' && annexed && annexed.i > p.i) continue;
    const inside = paras.slice(p.i, p.end);
    const to = inside.at(-1).to;
    if (inside.some((q) => q.found) || spans.some((x) => x.from >= p.line && x.from <= to)) continue;
    // Про «зміни, що додаються» розбір уже сказав, що їх не розібрано, — це ті самі зміни.
    if (p.head === 'annexed' && spans.some((x) => x.shown && paras.some((q) => q.head === 'annex' && x.from === q.line))) continue;
    // Вкладений порожній блок уже назве себе сам.
    if (inside.slice(1).some((q) => q.head)) continue;
    out.push({ line: p.line, text: p.raw.replace(MARK, '').replace(/\s+/g, ' ').trim(), head: true });
  }
  return out.sort((a, b) => a.line - b.line);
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
