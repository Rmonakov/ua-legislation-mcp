// Пошук слів у тексті акта (get_act_text з find): вид апострофа, лапок, тире, пробілів і латинська літера в українському слові не
// важать (#215). Портал пише «обов'язковому» і «обов’язковому», людина й Word — як завгодно; для людини це те саме слово. Тексти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeForSearch, titleKey } from '../src/index-store.js';
import { tokenize } from '../src/quotes.js';
import { findInText, foldSigns } from '../src/text.js';

// Знаки, яких не розрізнити на око, — через коди.
const APOSTROPHES = { прямий: '\u0027', типографський: '\u2019', літера: '\u02BC', гравіс: '\u0060', одинарна: '\u2018' };
const C = '\u0043'; // латинська «C»
const T = '\u0054'; // латинська «T»
const I = '\u0049'; // латинська «I»
const NBSP = '\u00A0';
const total = (text, query) => findInText(text, query).total;

test('апостроф: будь-який вид у запиті знаходить будь-який вид у тексті', () => {
  for (const [inText, a] of Object.entries(APOSTROPHES)) {
    for (const [inQuery, b] of Object.entries(APOSTROPHES)) {
      assert.equal(total(`5. В обов${a}язковому порядку реєструють вигадані заяви.`, `обов${b}язковому порядку`), 1, `у тексті ${inText}, у запиті ${inQuery}`);
    }
  }
});

test('лапки: «…», „…“, “…”, "…" рівнозначні в запиті й тексті', () => {
  const kinds = [['«', '»'], ['„', '“'], ['“', '”'], ['"', '"']];
  for (const [a, b] of kinds) {
    for (const [c, d] of kinds) assert.equal(total(`1. Реєстр ${a}Вигадка${b} веде міністерство.`, `реєстр ${c}Вигадка${d} веде`), 1, `${a}${b} за запитом ${c}${d}`);
  }
});

test('дефіс і тире: «10-12 днів» знаходить «10–12 днів» і навпаки', () => {
  const dashes = ['-', '\u2011', '–', '—'];
  for (const a of dashes) for (const b of dashes) assert.equal(total(`Строк розгляду: 10${a}12 днів.`, `10${b}12 днів`), 1, `${a} за запитом ${b}`);
});

test('нерозривний пробіл, кілька пробілів поспіль і пробіли на краях запиту не заважають', () => {
  assert.equal(total('Заяву подають до міністерства.', `  подають${NBSP}до   міністерства${NBSP}`), 1);
  assert.equal(total(`Заяву подають${NBSP}до  міністерства.`, 'подають до міністерства'), 1);
  assert.equal(total('Заяву подають до міністерства.', 'подають\nдо\tміністерства'), 1);
  assert.equal(total('Заяву подають до міністерства.', ` ${NBSP} `), 0, 'самі пробіли — порожній запит');
});

test('латинська літера в українському слові: «Cтаття», «TОВ», «ХХI» знаходяться за українським написанням і навпаки', () => {
  assert.equal(total(`${C}таття 22. Вигадана підтримка`, 'Стаття 22'), 1);
  assert.equal(total('Стаття 22. Вигадана підтримка', `${C}таття 22`), 1);
  assert.equal(total(`Засновник — ${T}ОВ.`, 'ТОВ'), 1, 'решта літер українські, хоч і схожі на латинські');
  assert.equal(total(`Програма на початок ХХ${I} століття`, 'ХХІ століття'), 1);
});

test('латинська літера біля апострофа: «B’їзд» — одне слово, а не дві частини', () => {
  const [B, M, Y] = ['\u0042', '\u004D', '\u0059'];
  assert.equal(total(`1. ${B}’їзд на територію`, "в'їзд на територію"), 1);
  assert.equal(total("1. В'їзд на територію", `${B}’їзд на територію`), 1);
  assert.equal(total(`${M}'ясо вигаданої якості`, 'м’ясо'), 1);
  assert.equal(total(`${Y}каз про вигадане`, 'указ про вигадане'), 1, 'велика латинська «Y» схожа на «У»');
  assert.equal(total("Стандарт O'COP", "о'сор"), 0, 'суто латинське слово з апострофом — як раніше');
});

test('суто латинські слова й слова з іншою латинською літерою — як раніше', () => {
  assert.equal(total('Стандарт ISO 9001 та код COP', 'iso 9001'), 1);
  assert.equal(total('Код COP', 'СОР'), 0, 'латинське «COP» — не українське «СОР»');
  assert.equal(total('Код СОР', 'COP'), 0);
  assert.equal(total(`Вид Cyprіnus`, 'Cyprinus'), 0, 'українська «і» в латинському слові: решта літер не українські');
  assert.equal(total(`Вид Cyprіnus`, 'Cyprіnus'), 1);
});

test('що збігалося буквально, те й далі знаходиться, навіть якщо латинські літери замінено лише з одного боку', () => {
  const K = '\u004B';
  assert.equal(total(`${K}абінет вигаданих справ`, 'kабінет'), 1, 'мала латинська «k» на «к» не схожа');
  assert.equal(total(`Засновник — ${T}ОВ.`, T), 1, 'запит — сама латинська літера зі слова');
});

test('уривок і назву статті показано так, як їх подає портал', () => {
  const text = [`${C}таття 7. Обов’язки “Вигадки”`, `1. Строк —  10–12${NBSP}днів.`].join('\n');
  const r = findInText(text, '10-12 днів', { context: 1 });
  assert.equal(r.total, 1);
  assert.equal(r.matches[0].snippet, text);
  assert.equal(r.matches[0].article, `${C}таття 7. Обов’язки “Вигадки”`);
});

test('чого в тексті немає, те не знайдено; знак не зникає і не стає іншим', () => {
  const text = "3. Обов'язковому огляду підлягають 10–12 вигаданих об'єктів \"Вигадка\" (далі - об'єкти).";
  for (const q of ['обовязковому', 'обов язковому', '1012', '10 12', 'вигаданих об"єктів', 'обов-язковому']) assert.equal(total(text, q), 0, q);
  assert.equal(total(text, 'обов’язкова'), 0, 'інша форма слова — не збіг');
  assert.equal(total('Перше речення.\nДруге речення.', '’'), 0);
  assert.equal(total('Перше речення.\nДруге речення.', '«'), 0);
  assert.equal(total('Перше речення.\nДруге речення.', '—'), 0);
});

test('правило рівнозначних знаків одне: пошук у тексті, пошук за назвою і звірка цитат беруть його з одного місця', () => {
  const signs = { "'": '’ʼ`´‘', '"': '«»„“”‟', '-': '‐‑‒–—―−⁻' };
  for (const [to, from] of Object.entries(signs)) {
    for (const c of from) {
      assert.equal(foldSigns(`а${c}б`), `а${to}б`, `U+${c.codePointAt(0).toString(16)}`);
      assert.equal(normalizeForSearch(`а${c}б`), normalizeForSearch(`а${to}б`), `пошук за назвою: U+${c.codePointAt(0).toString(16)}`);
      assert.equal(titleKey(`а${c}б`), titleKey(`а${to}б`), `ключ назви: U+${c.codePointAt(0).toString(16)}`);
    }
  }
  // Звірка цитат має власний поділ на слова: апостроф і дефіс — усередині слова, лапки й тире — окремі знаки.
  const keys = (s) => tokenize(s).map((x) => x.key);
  for (const c of '’ʼ`') assert.deepEqual(keys(`об${c}єкт`), ["об'єкт"], c);
  for (const c of '‐‑⁻') assert.deepEqual(keys(`план${c}графік`), ['планграфік'], c);
  for (const c of '«»„“”‟') assert.deepEqual(keys(`а ${c} б`), ['а', '"', 'б'], c);
  for (const c of '‒–—―') assert.deepEqual(keys(`а ${c} б`), ['а', '-', 'б'], c);
});
