// Маленьку цифру нового номера сервер відновив з окремої цифри (#291): «1» / «1 «17 . Копію …» — новий пункт 17¹. Номер названо в усіх звітах,
// біля нього — застереження звірити з оригіналом; «Розділ XVIII уже є» з окремою «3» поруч — «перевірте номер». Без мережі; усі акти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { applyAll, parseInstructions, wholeNumText } from '../src/amendments.js';
import { checkAmendments, reportText, reportView } from '../src/check-amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { compareBlock } from '../src/compare-table.js';
import { IndexStore } from '../src/index-store.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { parseStructure } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const ORDER = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 лютого 2020 р. № 9210', 'Київ', 'Про затвердження Порядку ведення вигаданого реєстру',
  'Кабінет Міністрів України постановляє:', '1. Затвердити Порядок ведення вигаданого реєстру, що додається.', "Прем'єр-міністр України", 'І. ПЕТРЕНКО',
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 лютого 2020 р. № 9210', 'ПОРЯДОК', 'ведення вигаданого реєстру',
  '1. Цей Порядок визначає правила.', '2. Реєстр веде рада.', '3. Рада звітує.', '4. Держатель реєстру:', '1) веде реєстр;', '2) зберігає записи.',
  ...Array.from({ length: 12 }, (_, k) => `${k + 5}. Журнал ${k + 5} веде рада.`), '17. Витяг видають за день.', '18. Реєстр є відкритим.',
];
const LAW = [
  'ЗАКОН УКРАЇНИ', 'Про вигадані сади', 'Розділ I', 'ОБЛІК', 'Стаття 3. Облік', '1. Облік ведуть щодня.', '2. Облік є відкритим.', 'Стаття 4. Книги', 'Книги ведуть щодня.',
  'Стаття 14. Терміни', '14.1. Терміни:', '14.1.9. сад – насадження;', '14.1.10. ліс – дерева.', '14.2. Інше.',
  'Розділ XVII', 'ДОГЛЯД', 'Стаття 20. Догляд', '1. Доглядає громада.', 'Розділ XVIII', 'НАГЛЯД', 'Глава IX', 'ПЕРЕВІРКИ', 'Стаття 21. Перевірки', '1. Перевіряє рада.', 'Стаття 22. Звіт', '1. Рада звітує.',
];
const HEAD = '1. У Порядку ведення вигаданого реєстру, затвердженому постановою Кабінету Міністрів України від 1 лютого 2020 р. № 9210:';
const LAW_HEAD = '1. Внести до Закону України «Про вигадані сади» такі зміни:';
const NOTE = /прочитано як [^:]+: маленьк(?:у цифру|і цифри) сервер відновив/;

const run = (act, ...lines) => applyAll(parseStructure(act.join('\n')), parseInstructions([act === LAW ? LAW_HEAD : HEAD, ...lines].join('\n'), { missed: true }).instructions, { edition: '20260101' });
const show = (x) => JSON.stringify([x].flat().map((r) => ({ status: r.status, problems: r.problems, newText: r.newText })), null, 1);
const said = (r) => (r.problems || []).join(' // ');

const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const CARD = { nreg: '9210-2020-п', nazva: 'Про затвердження Порядку ведення вигаданого реєстру', status: 5, orgdat: 20200201, orgnum: '9210', poddat: 20200201, types: '2|25', org: 2, eds: [{ datred: 20200201 }] };
function deps() {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-restored-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT, `9000210\t${CARD.nreg}\t${CARD.nazva}\t5\t2|25\t2:20200201:9210\t\t1\t20200201`].join('\r\n')));
  const client = { peekCard: () => null, hasText: () => true, getCard: async () => CARD, getText: async (n, ed) => ({ text: ORDER.join('\n'), edition: String(ed), card: CARD }) };
  return { client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } };
}
const reports = async (...lines) => {
  const text = [HEAD, ...lines].join('\n');
  const table = tableReportView(await makeComparisonTable({ text, ...deps() }));
  return {
    amendments: reportText(reportView(await checkAmendments({ text, ...deps() }))),
    project: projectText(projectView(await checkProject({ text, ...deps() }))),
    table, tableText: tableReportText(table),
    effects: effectsText(effectsView(await checkAmendmentEffects({ text, ...deps() }))),
  };
};

const POINT = ['1', '1) доповнити Порядок пунктом 17 такого змісту:', '1 «17 . Копію витягу видають безоплатно.»;'];
const WHOLE = ['1) доповнити Порядок пунктом 17¹ такого змісту:', '«17¹. Копію витягу видають безоплатно.»;'];

test('пункт 17¹, «1» окремим рядком і на рядку тексту: «можна застосувати», новий пункт — 17¹, поруч — «звірте номер»', () => {
  for (const lines of [POINT, POINT.slice(1), ['1 доповнити Порядок пунктом 17 такого змісту:', '«17 . Копію витягу видають безоплатно.»;']]) {
    const [r] = run(ORDER, ...lines);
    assert.equal(r.status, 'ok', show(r));
    assert.equal(said(r), 'номер нового пункту прочитано як 17¹: маленьку цифру сервер відновив з окремої цифри у тексті змін, звірте номер з оригіналом');
    assert.match(r.newText, /17\. Витяг видають за день\.\n17¹\. Копію витягу видають безоплатно\.\n18\. Реєстр/u);
  }
});

test('відновлений номер статті, частини, підпункту, крапкового підпункту — повний у тексті «стане» і в застереженні', () => {
  for (const [act, lines, note, text] of [
    [LAW, ['1) доповнити Закон статтею 3 такого змісту:', '1 «Стаття 3 . Журнали', 'Журнали ведуть щодня.»;'], 'номер нової статті прочитано як 3¹', /\nСтаття 3¹\. Журнали/u],
    [LAW, ['1) статтю 3 доповнити частиною 1 такого змісту:', '1 «1 . Журнали ведуть щодня.»;'], 'номер нової частини прочитано як 1¹', /1\. Облік ведуть щодня\.\n1¹\. Журнали ведуть щодня\.\n2\./u],
    [ORDER, ['1) пункт 4 доповнити підпунктом 1 такого змісту:', '1 «1 ) видає витяги;»;'], 'номер нового підпункту прочитано як 1¹', /1\) веде реєстр;\n1¹\) видає витяги;\n2\)/u],
    [LAW, ['1) статтю 14 доповнити підпунктом 14.1.10 такого змісту:', '1 «14.1.10 . гайок – малий гай.»;'], 'номер нового підпункту прочитано як 14.1.10¹', /14\.1\.10\. ліс – дерева\.\n14\.1\.10¹\. гайок/u],
  ]) {
    const [r] = run(act, ...lines);
    assert.equal(r.status, 'ok', show(r));
    assert.ok(said(r).startsWith(`${note}: `), said(r));
    assert.match(r.newText, text);
  }
});

test('кілька нових елементів: повний номер у кожного, застереження — одне', () => {
  const [two] = run(ORDER, '1) доповнити Порядок пунктами 17 і 18 такого змісту:', '1 «17 . Копію витягу видають безоплатно.»;', '1 «18 . Реєстр зберігають рік.»;');
  assert.equal(two.status, 'ok', show(two));
  assert.equal(said(two), 'номери нових елементів прочитано як 17¹, 18¹: маленькі цифри сервер відновив з окремих цифр у тексті змін, звірте номери з оригіналом');
  assert.match(two.newText, /17¹\. Копію/u);
  assert.match(two.newText, /18¹\. Реєстр зберігають/u);
  // «Пунктами 4¹ і 4²»: номери в самій зміні цілі, рвано лише новий текст — звіряти нема чого, а в тексті «стане» номери повні.
  const [both] = run(ORDER, '1) доповнити Порядок пунктами 4¹ і 4² такого змісту:', '1 «4 . Копію витягу видають безоплатно.', '2 4 . Витяг зберігають рік.»;');
  // Так само, коли кожен текст — у своїх лапках.
  const [apart] = run(ORDER, '1) доповнити Порядок пунктами 4¹ і 4² такого змісту:', '1 «4 . Копію витягу видають безоплатно.»;', '2 «4 . Витяг зберігають рік.»;');
  for (const r of [both, apart]) {
    assert.deepEqual([r.status, said(r)], ['ok', '']);
    assert.match(r.newText, /\n4¹\. Копію витягу видають безоплатно\.\n4²\. Витяг зберігають рік\.\n5\./u);
  }
});

test('номер у проєкті цілий — відповідь та сама, без застережень; у новому тексті інший номер без окремої цифри поруч — не виправляємо', () => {
  const [r] = run(ORDER, ...WHOLE);
  assert.deepEqual([r.status, said(r)], ['ok', '']);
  // Окремої цифри немає ніде: «17.» замість «17¹.» — це вже текст самого проєкту, людина має його побачити.
  const [typo] = run(ORDER, '1) доповнити Порядок пунктом 17¹ такого змісту:', '«17. Копію витягу видають безоплатно.»;');
  assert.match(typo.newText, /\n17\. Копію витягу/u);
  assert.doesNotMatch(said(typo), NOTE);
  // Цифра є, але не біля тексту, а над зміною (номер сторінки): теж не виправляємо мовчки.
  const [page] = run(ORDER, '1', '1) доповнити Порядок пунктом 17¹ такого змісту:', '«17. Копію витягу видають безоплатно.»;');
  assert.deepEqual([page.status, said(page)], ['ok', '']);
  assert.match(page.newText, /\n17\. Копію витягу/u);
});

test('далі в тому самому проєкті: пункт 17² стає після відновленого пункту 17¹', () => {
  const rs = run(ORDER, ...POINT, '2) доповнити Порядок пунктом 17² такого змісту:', '«17². Витяг зберігають рік.»;');
  assert.deepEqual(rs.map((r) => r.status), ['ok', 'ok'], show(rs));
  assert.match(rs[1].newText, /17¹\. Копію витягу видають безоплатно\.\n17²\. Витяг зберігають рік\.\n18\./u);
});

test('застереження і номер у тексті не розходяться: стаття без назви, немає пробілу після номера', () => {
  const [article] = run(LAW, '1 доповнити Закон статтею 3 такого змісту:', '«Стаття 3 . 1. Журнали ведуть щодня.»;');
  assert.equal(article.status, 'ok', show(article));
  assert.match(said(article), /^номер нової статті прочитано як 3¹: /u);
  assert.match(article.newText, /\nСтаття 3¹\. 1\. Журнали/u);
  const [tight] = run(ORDER, '1) доповнити Порядок пунктом 17 такого змісту:', '1 «17 .Копію витягу видають безоплатно.»;');
  assert.match(tight.newText, /\n17¹\.Копію витягу/u);
  // Глава — з крапкою і без неї (назва окремим рядком).
  const act = [...LAW.slice(0, 4), 'Глава 2', 'КНИГИ', ...LAW.slice(4)];
  for (const [lead, whole] of [['Глава 2 . НОВА ГЛАВА', 'Глава 2¹. НОВА ГЛАВА'], ['Глава 2. НОВА ГЛАВА', 'Глава 2¹. НОВА ГЛАВА']]) {
    const [chapter] = applyAll(parseStructure(act.join('\n')), parseInstructions([LAW_HEAD, '1) розділ I доповнити главою 2 такого змісту:', `1 «${lead}`, 'Стаття 30. Нова', 'Текст нової статті.»;'].join('\n'), { missed: true }).instructions, { edition: '20260101' });
    assert.equal(chapter.status, 'ok', show(chapter));
    assert.match(said(chapter), /^номер нової глави прочитано як 2¹: /u);
    assert.ok(chapter.newText.includes(`\n${whole} `), show(chapter));
  }
  assert.equal(wholeNumText('Глава 2\nНОВА ГЛАВА', '2-1', () => true), 'Глава 2¹\nНОВА ГЛАВА');
  // Чужого й цілого номера не чіпаємо, а без окремої цифри поруч — жодного.
  for (const text of ['17¹. Копію', '171. Копію', '17.1. Копію', '17 1 . Копію', '18 . Копію', 'Копію 17 . видають']) assert.equal(wholeNumText(text, '17-1', () => true), text);
  assert.equal(wholeNumText('17 . Копію', '17-1', () => false), '17 . Копію');
});

test('відновлений номер назвала й відповідь «не розпізнано» чи помилка — застереження є і там, а порада лишається конкретною', async () => {
  const [place] = run(ORDER, '1) після пункту 5 доповнити пунктом 17 такого змісту:', '1 «17 . Копію витягу видають безоплатно.»;');
  assert.equal(place.status, 'unrecognized', show(place));
  assert.match(said(place), /новий пункт 17¹ .* прочитано як 17¹: маленьку цифру сервер відновив/u);
  // Той самий пункт 17¹ додано двічі: помилка, а номер склав сервер.
  const twice = await reports(...POINT, '2) доповнити Порядок пунктом 17 такого змісту:', '1 «17 . Витяг зберігають рік.»;');
  assert.match(twice.project, /Пункт 17¹ уже є/u);
  assert.match(twice.project, /Дати інший номер або викласти пункт 17¹ в новій редакції/u);
  assert.match(twice.project, /Номер нового пункту прочитано як 17¹: /u);
  // Застереження — по одному на зміну: і біля помилки, і біля «можна внести».
  assert.equal(twice.project.match(/прочитано як 17¹/gu).length, 2, twice.project);
  assert.doesNotMatch(twice.project, /сервер має до цього застереження/u);
});

test('порівняльна таблиця людини: і «17¹. …», і «17 . …» з того самого PDF — не розбіжність; інший текст — розбіжність', async () => {
  const text = [HEAD, ...POINT].join('\n');
  const compared = async (right) => {
    const table = ['| Зміст положення акта законодавства | Зміст відповідного положення проєкту акта |', '|---|---|', `| ${CARD.nazva.replace('Про затвердження Порядку', 'Порядок')}, затверджений постановою Кабінету Міністрів України від 1 лютого 2020 р. № 9210 | |`, `| Положення відсутнє | ${right} |`].join('\n');
    return reportText(reportView(await checkAmendments({ text, table, ...deps() })));
  };
  for (const right of ['17¹. Копію витягу видають безоплатно.', '17 . Копію витягу видають безоплатно.']) assert.match(await compared(right), /Абзаців звірено: 1; збігаються: 1; розбіжностей: 0/u, right);
  assert.match(await compared('17 . Копію витягу видають за плату.'), /розбіжностей: 1/u);
});

test('таблиця, скопійована з PDF (без «|» і табуляцій): рваний номер — не розбіжність і тоді, коли напис злився з пунктом чи номер із дужкою', async () => {
  const compared = async (lines, ...rows) => {
    const table = ['Зміст положення акта законодавства Зміст відповідного положення проєкту акта', 'Порядок ведення вигаданого реєстру, затверджений постановою Кабінету Міністрів України від 1 лютого 2020 р. № 9210', ...rows].join('\n');
    return reportText(reportView(await checkAmendments({ text: [HEAD, ...lines].join('\n'), table, ...deps() })));
  };
  const none = /збігаються: 1; розбіжностей: 0/u;
  assert.match(await compared(POINT, 'Відсутній 17 . Копію витягу видають безоплатно.'), none);
  assert.match(await compared(['1) пункт 4 доповнити підпунктом 1¹ такого змісту:', '1 «1 ) видає витяги;»;'], '1 ) видає витяги;'), none);
  assert.doesNotMatch(await compared(POINT, 'Відсутній 17 . Копію витягу видають лише за плату.'), none);
});

test('рваний номер у таблиці не ховає справжньої розбіжності: інший документ і хибний номер без проміжку', () => {
  const block = (text) => ({ paras: [{ line: 3, side: 'right', text }] });
  const before = '17. Витяг видають за день.';
  const after = `${before}\n17¹. Копію витягу видають безоплатно.`;
  const matched = (text, doc, restored) => compareBlock(block(text), before, doc, { torn: [{ num: '17-1', restored }] }).matched;
  assert.equal(matched('17 . Копію витягу видають безоплатно.', after, false), 1);
  // Пункт додано до іншого документа тієї самої постанови: у цьому його немає.
  assert.equal(matched('17 . Копію витягу видають безоплатно.', before, true), 0);
  // У зміні номер цілий (застереження немає), а в таблиці «17.» — помилка таблиці.
  assert.equal(matched('17. Копію витягу видають безоплатно.', after, false), 0);
});

test('усі інструменти узгоджені: перевірка змін, перевірка проєкту й порівняльна таблиця називають номер, наслідки — ті самі', async () => {
  const torn = await reports(...POINT, '2) пункт 18 виключити.');
  const whole = await reports(...WHOLE, '2) пункт 18 виключити.');
  for (const [name, text] of [['перевірка змін', torn.amendments], ['перевірка проєкту', torn.project], ['таблиця', torn.tableText]]) assert.match(text, /номер нового пункту прочитано як 17¹: .* звірте номер з оригіналом/u, name);
  for (const text of [whole.amendments, whole.project, whole.tableText]) assert.doesNotMatch(text, NOTE);
  assert.match(torn.amendments, /Можна застосувати: 2;/);
  assert.match(torn.project, /виправити — 0/);
  assert.equal(torn.project.match(/прочитано як 17¹/gu).length, 1, torn.project);
  assert.doesNotMatch(torn.project, /сервер має до цього застереження/u);
  assert.match(torn.project, /\(доповнити пунктом 17¹\)/u);
  // Таблиця й наслідки — ті самі, що й для проєкту з цілим номером.
  assert.deepEqual(torn.table.blocks, whole.table.blocks);
  assert.deepEqual(torn.table.blocks[0].rows[0].right, ['**17¹. Копію витягу видають безоплатно.**']);
  assert.equal(torn.effects, whole.effects);
});

test('«розділ XVIII уже є», а поруч окрема «3»: «перевірте — можливо, розділ XVIII³»; без цифри поруч помилка лишається', () => {
  const add = (num, word = 'розділом', title = 'Розділ') => [`1) доповнити Закон ${word} ${num} такого змісту:`, `«${title} ${num} . СПІВПРАЦЯ`, 'Стаття 30. Співпраця', '1. Рада співпрацює.»;'];
  for (const lines of [['3', ...add('XVIII')], add('XVIII').map((x, k) => (k === 1 ? `3 ${x}` : x)), ['3', ...add('XVIII')].map((x, k) => (k === 2 ? `3 ${x}` : x))]) {
    const [r] = run(LAW, ...lines);
    assert.equal(r.status, 'unrecognized', show(r));
    assert.match(said(r), /окрема цифра «3» — можливо, це розділ XVIII³,/u);
  }
  const [chapter] = run(LAW, ...['1', ...add('IX', 'главою', 'Глава')]);
  assert.equal(chapter.status, 'unrecognized', show(chapter));
  assert.match(said(chapter), /можливо, це глава IX¹, маленьку цифру якої/u);
  const [bare] = run(LAW, ...add('XVIII'));
  assert.equal(bare.status, 'numbering', show(bare));
  assert.match(said(bare), /^розділ XVIII уже є/u);
});
