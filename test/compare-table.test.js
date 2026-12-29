// Порівняльна таблиця (етап 0.2в, крок 3б) і накопичення змін по рядках. Без мережі.
// Таблиці вигадані, але збудовані з абзаців справжнього тексту постанови 376-2001-п (test/fixtures).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { compareBlock, parseTable } from '../src/compare-table.js';
import { checkAmendments, reportText, reportView } from '../src/check-amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { IndexStore } from '../src/index-store.js';
import { locate, parseStructure } from '../src/structure.js';
import { DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const TEXT_376 = fs.readFileSync(new URL('./fixtures/376-2001-p.ed20251011.txt', import.meta.url), 'utf8');
const DOC = parseStructure(TEXT_376);
const el = (ref) => locate(DOC, ref).text;
const HEAD_INS = '1. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:';
const HEAD_TABLE = 'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376';
const INSTR = [
  HEAD_INS,
  '1) в абзаці першому пункту 6 слова «Акта проголошення незалежності України» замінити словами «Акта проголошення незалежності України від 24 серпня 1991 року»;',
  '2) пункт 3 доповнити словами «, а також веде облік користувачів»;',
  '3) в абзаці другому пункту 2 слова «комп\'ютерна інформаційна система» замінити словами «інформаційна система»;',
  '4) в абзаці третьому пункту 2 слово «Еталонний» замінити словом «Контрольний».',
].join('\n');

test('чернетка: зміни кількох абзаців одного пункту складаються в один текст пункту', () => {
  const rs = applyAll(DOC, parseInstructions(INSTR).instructions);
  assert.deepEqual(rs.map((r) => r.status), ['ok', 'ok', 'ok', 'ok']);
  const p2 = locate(DOC, 'пункт 2 порядку').node;
  const after = rs.draft.textOf(p2).split('\n');
  assert.match(after[1], /^Еталонний фонд Реєстру - інформаційна система/);
  assert.match(after[2], /^Контрольний текст Реєстру/);
  // Офіційний текст у чернетці лишається доступним (порожній набір правок).
  assert.equal(rs.draft.textOf(p2, new Map()), el('пункт 2 порядку'));
});

test('parseTable: назва акта, заголовок колонок, табуляція, пропуски, широкі рядки, абзаци без табуляції', () => {
  const t = [
    'ПОРІВНЯЛЬНА ТАБЛИЦЯ',
    'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
    HEAD_TABLE,
    'перший абзац\tперший абзац у новій редакції',
    '…\t…',
    'Абзац відсутній\tновий абзац',
    'абзац без табуляції',
    '1\t2\t3\t4',
  ].join('\n');
  const { blocks, wide, orphans } = parseTable(t);
  assert.equal(orphans, 1); // «ПОРІВНЯЛЬНА ТАБЛИЦЯ» до першої назви акта
  assert.equal(wide, 1);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].act.num, '376');
  assert.equal(blocks[0].attachment.word, 'порядок');
  assert.deepEqual(blocks[0].paras.map((p) => [p.side, p.text]), [
    ['left', 'перший абзац'],
    ['right', 'перший абзац у новій редакції'],
    ['right', 'новий абзац'],
    ['unknown', 'абзац без табуляції'],
  ]);
  // Назва акта, розбита Word на два рядки; перед нею — абзац, що починається словом «Технічний» і закінчується крапкою.
  const two = parseTable([
    HEAD_TABLE,
    'Технічний адміністратор здійснює інші заходи.',
    'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним,',
    'затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376',
    'перший абзац\tдругий абзац',
  ].join('\n'));
  assert.equal(two.blocks.length, 2);
  assert.deepEqual(two.blocks[0].paras.map((p) => p.text), ['Технічний адміністратор здійснює інші заходи.']);
  assert.equal(two.blocks[1].act.num, '376');
  assert.equal(two.blocks[1].line, 3);
  assert.equal(two.blocks[1].paras.length, 2);
});

test('compareBlock: ліва колонка — з офіційним текстом, права — з текстом після змін; розбіжність із фрагментом', () => {
  const rs = applyAll(DOC, parseInstructions(INSTR).instructions);
  const p3 = el('пункт 3 порядку');
  const p3after = rs.draft.textOf(locate(DOC, 'пункт 3 порядку').node);
  const [p6a1, p6a2] = el('пункт 6 порядку').split('\n');
  const p6a1after = rs.draft.textOf(locate(DOC, 'абзац 1 пункту 6 порядку').node);
  const typo = p6a2.replace('Нормативно-правові акти інших органів', 'Нормативно-правові акти центральних органів');
  const table = [
    HEAD_TABLE,
    `${p3}\t${p3after}`,
    `${p6a1}\t${p6a1}`, // права колонка без зміни, яку вносить проєкт
    `${typo}\t${typo}`, // помилка в колонці «Зміст положення акта законодавства»
    p6a1after, // абзац без табуляції: збігається з текстом після змін
    'Підпис Посада ПРІЗВИЩЕ',
  ].join('\n');
  const [block] = parseTable(table).blocks;
  const att = DOC.attachments[0];
  const r = compareBlock(block, rs.draft.textOf(att, new Map()), rs.draft.textOf(att));
  assert.equal(r.checked, 8);
  assert.equal(r.matched, 4);
  const [right6, left6, right6b, sign] = r.items;
  assert.deepEqual([right6.side, right6.against, right6.status], ['right', 'after', 'differs']);
  assert.match(right6.fragment.old, /\[від 24 серпня 1991 року\]/);
  assert.deepEqual([left6.side, left6.against, left6.status], ['left', 'before', 'differs']);
  assert.match(left6.fragment.new, /\[центральних\]/);
  assert.match(left6.fragment.old, /\[інших\]/);
  assert.equal(right6b.side, 'right');
  assert.deepEqual([sign.side, sign.status], ['unknown', 'not_found']);
});

test('check_amendments з таблицею: розділ «Порівняльна таблиця» у звіті', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-tbl-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(DOC_TXT));
  const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const card = EXTRA_ACTS['376-2001-п'].card;
  const client = {
    peekCard: () => card,
    hasText: () => true,
    getCard: async () => card,
    getText: async () => ({ text: TEXT_376 }),
  };
  const [p6a1, p6a2] = el('пункт 6 порядку').split('\n');
  const typo = p6a2.replace('інших органів', 'центральних органів');
  const table = [HEAD_TABLE, `${p6a1}\t${p6a1}`, `${typo}\t${typo}`].join('\n');
  const v = reportView(await checkAmendments({ text: INSTR, table, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } }));
  assert.equal(v.table.blocks.length, 1);
  assert.equal(v.table.blocks[0].nreg, '376-2001-п');
  assert.equal(v.table.blocks[0].items.length, 3);
  const t = reportText(v);
  assert.match(t, /Порівняльна таблиця — звірка з офіційним текстом:\n• Порядок ведення .* \(376-2001-п, редакція від 11\.10\.2025: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/376-2001-п\/ed20251011\)/);
  assert.match(t, /Абзаців звірено: 4; збігаються: 1; розбіжностей: 3\./);
  assert.match(t, /рядок таблиці 3 \(«Зміст положення акта законодавства»\): не збігається з офіційним текстом\.\n {4}У таблиці: .*\[центральних\]/);
  assert.match(t, /рядок таблиці 2 \(«Зміст відповідного положення проєкту акта»\): не збігається з текстом після застосування змін з проєкту\./);
});

// Короткі рядки — на вигаданому тексті акта: рядки таблиці після назви акта, текст до і після змін.
const compareRows = (rows, before, after = before) => {
  const r = compareBlock(parseTable([HEAD_TABLE, ...rows].join('\n')).blocks[0], before, after);
  return { ...r, found: r.items.map((x) => [x.line, x.side, x.status, x.text]) };
};
const OTHER_TEXT = 'Перший вигаданий абзац.\nДругий вигаданий абзац.';

test('рядки підпису «посада | Ім\'я ПРІЗВИЩЕ» в кінці таблиці — по одному абзацу без колонки', () => {
  const r = compareRows([
    'Перший вигаданий абзац.\tПерший вигаданий абзац.',
    'Міністр\tІм’я ПРІЗВИЩЕ',
    'Перший заступник Міністра\t\t\tІм\'я ВИГАДАНЕНКО-ПРІЗВИЩЕ',
    '\tГолова\tІм\'я ПРІЗВИЩЕ', // перед посадою — порожня клітинка
    '| Директор | Ім\'я ПРІЗВИЩЕ |',
    'В.о. директора\tІм\'я ПРІЗВИЩЕ',
    'Т.в.о. директора\tІм\'я ПРІЗВИЩЕ',
    'Прем\'єр-міністр\tІм\'я ПРІЗВИЩЕ',
    'Виконувач обов’язків голови\tІм\'я ПРІЗВИЩЕ',
    'Державний секретар\tІм\'я ПРІЗВИЩЕ',
    '___ __________ 2099 р.', // дата під підписом — не рядок таблиці
  ], OTHER_TEXT);
  assert.deepEqual(r.found, [
    [3, 'unknown', 'not_found', 'Міністр Ім’я ПРІЗВИЩЕ'],
    [4, 'unknown', 'not_found', 'Перший заступник Міністра Ім\'я ВИГАДАНЕНКО-ПРІЗВИЩЕ'],
    [5, 'unknown', 'not_found', 'Голова Ім\'я ПРІЗВИЩЕ'],
    [6, 'unknown', 'not_found', 'Директор Ім\'я ПРІЗВИЩЕ'],
    [7, 'unknown', 'not_found', 'В.о. директора Ім\'я ПРІЗВИЩЕ'],
    [8, 'unknown', 'not_found', 'Т.в.о. директора Ім\'я ПРІЗВИЩЕ'],
    [9, 'unknown', 'not_found', 'Прем\'єр-міністр Ім\'я ПРІЗВИЩЕ'],
    [10, 'unknown', 'not_found', 'Виконувач обов’язків голови Ім\'я ПРІЗВИЩЕ'],
    [11, 'unknown', 'not_found', 'Державний секретар Ім\'я ПРІЗВИЩЕ'],
  ]);
  assert.deepEqual([r.checked, r.matched], [11, 2]);
});

test('check_amendments: рядок підпису в таблиці — не розбіжність, а «не вдалося зіставити»', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-tbl-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(DOC_TXT));
  const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const card = EXTRA_ACTS['376-2001-п'].card;
  const client = { peekCard: () => card, hasText: () => true, getCard: async () => card, getText: async () => ({ text: TEXT_376 }) };
  const rs = applyAll(DOC, parseInstructions(INSTR).instructions);
  const p3 = el('пункт 3 порядку');
  const p3after = rs.draft.textOf(locate(DOC, 'пункт 3 порядку').node);
  // З назвою акта в таблиці й без неї (тоді таблицю звірено з єдиним актом, який змінює проєкт).
  for (const head of [HEAD_TABLE, 'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта']) {
    const table = [head, `${p3}\t${p3after}`, 'Міністр\tІм\'я ПРІЗВИЩЕ'].join('\n');
    const t = reportText(reportView(await checkAmendments({ text: INSTR, table, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } })));
    assert.match(t, /Абзаців звірено: 3; збігаються: 2; розбіжностей: 0; не вдалося зіставити: 1\./);
    // Підпис не зникає мовчки: людина бачить, що його не зіставлено.
    assert.match(t, /Не вдалося зіставити \(колонку не визначено, .*підписи.*\): р\. 3 «Міністр Ім'я ПРІЗВИЩЕ»/);
    assert.doesNotMatch(t, /подібного абзацу немає/);
  }
});

test('короткі рядки з двох клітинок, схожі на підпис, і далі звіряються за колонками', () => {
  const rows = [
    ['Розділ І', 'Розділ ІІ'],
    ['Розділ І', 'Ім\'я ПРІЗВИЩЕ'], // ліворуч — не посада
    ['Голова комісії', 'члени вигаданої групи'], // праворуч — не ім'я з прізвищем
    ['Директор центру', 'Керівник ЦЕНТР'],
    ['Директор центру', 'Керівник УСТАНОВА'], // праворуч — посада, а не ім'я
    ['Голова Реєстру', 'Реєстр ВИГАДКА'], // праворуч — слово з лівої клітинки, а не ім'я
    ['Голова комісії', 'Голова вигаданої комісії'],
    ['Голова комісії;', 'Ім\'я ПРІЗВИЩЕ'], // елемент переліку, а не посада в підписі
    ['Голова<br>комісії', 'Ім\'я ПРІЗВИЩЕ'],
  ];
  // Кожен рядок — останній у своїй таблиці: інакше його захищало б саме місце, а не вигляд.
  for (const [l, r] of rows) {
    assert.deepEqual(compareRows([`${l}\t${r}`], OTHER_TEXT).found, [
      ...l.split('<br>').map((t) => [2, 'left', 'not_found', t]),
      [2, 'right', 'not_found', r],
    ], `${l} | ${r}`);
  }
});

test('підпис у кінці блоку, після якого йде інший акт, — теж без колонки', () => {
  const { blocks } = parseTable([HEAD_TABLE, 'Міністр\tІм\'я ПРІЗВИЩЕ', HEAD_TABLE, 'Перший вигаданий абзац.\tПерший вигаданий абзац.'].join('\n'));
  assert.deepEqual(blocks.map((b) => compareBlock(b, OTHER_TEXT, OTHER_TEXT).items.map((x) => [x.line, x.side, x.status])), [[[2, 'unknown', 'not_found']], []]);
});

test('«посада | слово й абревіатура»: обидві клітинки правильні — розбіжностей немає', () => {
  const before = 'Склад вигаданої комісії:\nНачальник управління';
  const good = compareRows(['Начальник управління\tПредставник АБВ'], before, before.replace('Начальник управління', 'Представник АБВ'));
  assert.deepEqual([good.checked, good.matched, good.found], [2, 2, []]);
  // Те саме, коли перед текстом — порожня клітинка: рядок звіряється так, як досі.
  const shifted = compareRows(['\tНачальник управління\tПредставник АБВ'], before, before.replace('Начальник управління', 'Представник АБВ'));
  assert.deepEqual(shifted.found, [[2, 'right', 'differs', 'Начальник управління Представник АБВ']]);
  // Такий рядок — таблиця, коли в тексті є лише одна з клітинок або схожий на весь рядок абзац.
  assert.deepEqual(compareRows(['\tНачальник відділу вигаданого обліку\tПредставник АБВ'], OTHER_TEXT, 'Представник АБВ').found,
    [[2, 'right', 'not_found', 'Начальник відділу вигаданого обліку Представник АБВ']]);
  assert.deepEqual(compareRows(['\tГолова\tІм\'я ПРІЗВИЩЕ'], 'Голова вигаданої комісії Ім\'я ПРІЗВИЩЕ').found,
    [[2, 'right', 'differs', 'Голова Ім\'я ПРІЗВИЩЕ']]);
});

test('«посада | слово й абревіатура»: помилка в одній клітинці лишається розбіжністю у своїй колонці', () => {
  // У таблиці не та абревіатура, що в проєкті.
  const wrong = compareRows(['Керівник\tПредставник АБВ'], 'Склад вигаданої комісії:\nКерівник', 'Склад вигаданої комісії:\nПредставник ГДЕ');
  assert.deepEqual([wrong.checked, wrong.matched], [2, 1]);
  assert.deepEqual(wrong.found, [[2, 'right', 'not_found', 'Представник АБВ']]);
  // Помилка в лівій колонці, права збігається.
  const left = compareRows(['Керівник\tПредставник АБВ'], 'Склад вигаданої комісії:', 'Склад вигаданої комісії:\nПредставник АБВ');
  assert.deepEqual(left.found, [[2, 'left', 'not_found', 'Керівник']]);
});

test('«посада | слово й абревіатура»: колонки переставлено — дві розбіжності, по одній у кожній колонці', () => {
  const list = 'Склад вигаданої комісії:';
  const columns = [[2, 'left', 'not_found', 'Керівник'], [2, 'right', 'not_found', 'Представник АБВ']];
  const swapped = compareRows(['Керівник\tПредставник АБВ'], `${list}\nПредставник АБВ`, `${list}\nКерівник`);
  assert.deepEqual([swapped.checked, swapped.matched, swapped.found], [2, 0, columns]);
});

test('«посада | слово й абревіатура»: одна клітинка є лише в тексті іншої колонки — рядок звіряється за колонками', () => {
  const list = 'Склад вигаданої комісії:';
  const columns = [[2, 'left', 'not_found', 'Керівник'], [2, 'right', 'not_found', 'Представник АБВ']];
  assert.deepEqual(compareRows(['Керівник\tПредставник АБВ'], list, `${list}\nКерівник`).found, columns, 'ліва — у тексті після змін');
  assert.deepEqual(compareRows(['Керівник\tПредставник АБВ'], `${list}\nПредставник АБВ`, list).found, columns, 'права — у чинному тексті');
  // Текст без табуляцій (як з PDF): для схожого, але не того самого абзацу поріг такий самий, як для колонок.
  assert.deepEqual(compareRows(['Керівник відділу | Представник АБВ'], list, `${list}\nКерівник вигаданого відділу`).found,
    [[2, 'left', 'not_found', 'Керівник відділу'], [2, 'right', 'not_found', 'Представник АБВ']]);
  // Перед посадою — порожня клітинка: схожий на весь рядок абзац є лише в чинному тексті.
  assert.deepEqual(compareRows(['\tГолова\tІм\'я ПРІЗВИЩЕ'], 'Голова вигаданої комісії Ім\'я ПРІЗВИЩЕ', list).found,
    [[2, 'right', 'not_found', 'Голова Ім\'я ПРІЗВИЩЕ']]);
});

test('схожий на підпис рядок, після якого таблиця триває, звіряється за колонками', () => {
  const row = 'Керівник\tПредставник АБВ';
  const columns = [[2, 'left', 'not_found', 'Керівник'], [2, 'right', 'not_found', 'Представник АБВ']];
  const next = [
    'Перший вигаданий абзац.\tПерший вигаданий абзац.',
    'Перший вигаданий абзац.', // абзац клітинки без табуляції
    '…\t…',
    '1\tа\tб\tв', // рядок таблиці з додатка
  ];
  for (const n of next) assert.deepEqual(compareRows([row, n], OTHER_TEXT).found, columns, n);
  // Після рядка таблиці — справжній підпис: підписом вважається лише він.
  assert.deepEqual(compareRows(['Керівник\tПредставник АБВ', 'Міністр\tІм\'я ПРІЗВИЩЕ'], 'Керівник').found, [
    [2, 'right', 'not_found', 'Представник АБВ'],
    [3, 'unknown', 'not_found', 'Міністр Ім\'я ПРІЗВИЩЕ'],
  ]);
});

test('таблиця з «|» між клітинками; рядок-роздільник «|---|---|» пропускається', () => {
  const t = parseTable([
    HEAD_TABLE,
    '| Зміст положення акта законодавства | Зміст відповідного положення проєкту акта |',
    '|---|---|',
    '| перший абзац | перший абзац у новій редакції |',
    'старий абзац | новий абзац',
  ].join('\n'));
  assert.equal(t.blocks.length, 1);
  assert.deepEqual(t.blocks[0].paras.map((p) => [p.side, p.text]), [
    ['left', 'перший абзац'],
    ['right', 'перший абзац у новій редакції'],
    ['left', 'старий абзац'],
    ['right', 'новий абзац'],
  ]);
});

test('таблиця з PDF: абзац клітинки, перенесений на кілька рядків, збігається; позначка noColumns', () => {
  const p3 = el('пункт 3 порядку');
  const words = p3.split(/\s+/);
  // Рядки по 6 слів, як їх дає PDF; колонку не визначено.
  const wrapped = [];
  for (let i = 0; i < words.length; i += 6) wrapped.push(words.slice(i, i + 6).join(' '));
  const lines = [...wrapped, ...wrapped].slice(0, 12);
  const [block] = parseTable([HEAD_TABLE, ...lines].join('\n')).blocks;
  const att = DOC.attachments[0];
  const rs = applyAll(DOC, []);
  const r = compareBlock(block, rs.draft.textOf(att, new Map()), rs.draft.textOf(att));
  const long = block.paras.filter((p) => p.text.length >= 20).length;
  assert.ok(r.matched >= long, `збіглося ${r.matched} з ${block.paras.length}`);
  assert.equal(r.noColumns, true); // текст з PDF — колонки не розпізнано
});

test('нова редакція з таблиці там, де зміну не застосовано, — не розбіжність, а «не застосовано»', () => {
  const p3 = el('пункт 3 порядку');
  const table = [HEAD_TABLE, `${p3}\t${p3.replace(/\.$/, '')}, а також веде облік користувачів.`].join('\n');
  const [block] = parseTable(table).blocks;
  const att = DOC.attachments[0];
  const rs = applyAll(DOC, []); // зміну до пункту 3 сервер не застосував (наприклад, не розпізнав)
  const before = rs.draft.textOf(att, new Map());
  const off = compareBlock(block, before, before, { unapplied: true });
  assert.deepEqual(off.items.map((x) => x.status), ['not_applied']);
  // Усі зміни застосовано, а таблиця показує іншу — це справжня розбіжність.
  const on = compareBlock(block, before, before, { unapplied: false });
  assert.deepEqual(on.items.map((x) => x.status), ['differs']);
});

test('таблиця з PDF: рядки склеюються в абзаци; номер сторінки, сміття, заглушки; назва акта з малої літери', () => {
  const t = parseTable([
    'ПОРІВНЯЛЬНА ТАБЛИЦЯ',
    'Зміст положення акта законодавства Зміст відповідного положення проєкту акта',
    'Ж7>%@9`Q2|Ю',
    'постанова Кабінету Міністрів України від 23 квітня 2001 р. № 376',
    '2 1 . Установити, що на період дії вигаданого',
    'режиму застосовується вигаданий порядок;',
    'Стаття 5. Вигадані повноваження',
    'Вигаданий орган здійснює матеріально-',
    'технічне забезпечення вигаданих',
    '2',
    'заходів.',
    'Абзац відсутній',
    'Абзац відсутній новий вигаданий абзац',
    'про звітність.',
  ].join('\n'));
  assert.equal(t.pdfLike, true, 'рядок-сміття з «|» не робить таблицю «табличною»');
  assert.equal(t.blocks.length, 1);
  assert.equal(t.blocks[0].pdf, true);
  assert.deepEqual(t.blocks[0].paras.map((p) => [p.line, p.text]), [
    [5, '2-1. Установити, що на період дії вигаданого режиму застосовується вигаданий порядок;'],
    [7, 'Стаття 5. Вигадані повноваження'],
    [8, 'Вигаданий орган здійснює матеріально-технічне забезпечення вигаданих заходів.'],
    [13, 'новий вигаданий абзац про звітність.'],
  ]);
});

test('таблиця з PDF звіряється абзацами: перенесений абзац збігається цілим', () => {
  const p3 = el('пункт 3 порядку');
  const words = p3.split(/\s+/);
  const wrapped = [];
  for (let i = 0; i < words.length; i += 6) wrapped.push(words.slice(i, i + 6).join(' '));
  const [block] = parseTable([HEAD_TABLE, ...wrapped, ...wrapped].join('\n')).blocks;
  assert.deepEqual(block.paras.map((p) => p.text), [p3.replace(/\s+/g, ' ').trim(), p3.replace(/\s+/g, ' ').trim()]);
  const att = DOC.attachments[0];
  const rs = applyAll(DOC, []);
  const r = compareBlock(block, rs.draft.textOf(att, new Map()), rs.draft.textOf(att));
  assert.equal(r.matched, 2);
  assert.equal(r.noColumns, true, 'для таблиці з PDF — позначка «колонки не розпізнано»');
});

test('check_amendments: таблиця без назви акта — звіряється з єдиним актом, який змінює проєкт', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-tbl-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(DOC_TXT));
  const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const card = EXTRA_ACTS['376-2001-п'].card;
  const client = { peekCard: () => card, hasText: () => true, getCard: async () => card, getText: async () => ({ text: TEXT_376 }) };
  const p3 = el('пункт 3 порядку');
  const words = p3.split(/\s+/);
  const wrapped = [];
  for (let i = 0; i < words.length; i += 6) wrapped.push(words.slice(i, i + 6).join(' '));
  // Як у PDF: акт названо лише в заголовку таблиці, у самій таблиці назви немає.
  const table = ['ПОРІВНЯЛЬНА ТАБЛИЦЯ', 'до проєкту постанови «Про внесення змін до Порядку ведення реєстру»',
    'Зміст положення акта законодавства Зміст відповідного положення проєкту акта', ...wrapped].join('\n');
  const v = reportView(await checkAmendments({ text: INSTR, table, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } }));
  assert.equal(v.table.blocks.length, 1);
  assert.equal(v.table.blocks[0].nreg, '376-2001-п');
  assert.equal(v.table.blocks[0].implicit, true);
  assert.equal(v.table.orphans, 0);
  const t = reportText(v);
  assert.match(t, /Назви акта в таблиці не знайдено — таблицю звірено з актом, який змінює проєкт/);
  assert.match(t, /Колонки таблиці не розпізнано \(схоже, текст скопійовано з PDF\): рядки склеєно в абзаци/);
  assert.doesNotMatch(t, /У таблиці не знайдено рядків із назвою акта/);
});

test('таблиця з PDF: рядок реєстраційного штампа посеред абзацу відкидається', () => {
  const t = parseTable([
    HEAD_TABLE,
    'Вигаданий реєстр містить відомості про вигадані',
    'Вигадане відомство 123/45/67-26 від 01.01.2026',
    'об’єкти вигаданого обліку.',
  ].join('\n'));
  assert.deepEqual(t.blocks[0].paras.map((p) => p.text), ['Вигаданий реєстр містить відомості про вигадані об’єкти вигаданого обліку.']);
});

test('таблиця з PDF: розбіжність — лише майже той самий абзац; нова редакція до незастосованої зміни — «не застосовано»', () => {
  const att = DOC.attachments[0];
  const rs = applyAll(DOC, []);
  const before = rs.draft.textOf(att, new Map());
  const p3 = el('пункт 3 порядку').replace(/\s+/g, ' ').trim();
  const typo = p3.replace(/\.$/, ';'); // дрібна відмінність — розбіжність
  const other = 'Вигаданий абзац, що лише кількома словами нагадує пункт 3 Порядку ведення Реєстру.';
  const block = { pdf: true, paras: [{ text: typo, side: 'unknown', line: 2 }, { text: other, side: 'unknown', line: 3 }] };
  const r = compareBlock(block, before, before);
  assert.deepEqual(r.items.map((x) => [x.line, x.status]), [[2, 'differs'], [3, 'not_found']]);
  // Частину змін не застосовано: схожий на чинний абзац текст — імовірно нова редакція з правої колонки.
  const u = compareBlock(block, before, before, { unapplied: true });
  assert.deepEqual(u.items.map((x) => [x.line, x.status]), [[2, 'not_applied'], [3, 'not_found']]);
});

test('таблиця з PDF: пробіли навколо апострофа, лапок і дужок прибираються; заглушка «Нова норма» відкидається', () => {
  const t = parseTable([
    HEAD_TABLE,
    'Нова норма суб ’ єкти вигаданої діяльності ( далі – суб ’ єкти ) діють відповідно до Закону України “ Про',
    'вигадану діяльність ” , якщо інше не встановлено.',
  ].join('\n'));
  assert.deepEqual(t.blocks[0].paras.map((p) => p.text),
    ['суб’єкти вигаданої діяльності (далі – суб’єкти) діють відповідно до Закону України “Про вигадану діяльність”, якщо інше не встановлено.']);
});

test('таблиця з PDF: назви акта «У постанові …», «Додаток до постанови … №»; не назви — «Закону …» посеред абзацу, «Положення цього …», «Додаток N до Порядку (в редакції …)»', () => {
  const heads = (lines) => parseTable(lines.join('\n')).blocks.map((b) => b.heading.split(/\s+/).slice(0, 3).join(' '));
  assert.deepEqual(heads(['У постанові Кабінету Міністрів України від 23 квітня 2001 р. № 376:', 'вигаданий абзац.']), ['У постанові Кабінету']);
  assert.deepEqual(heads(['Додаток до постанови Кабінету Міністрів України від 23 квітня 2001 р. № 376', 'вигаданий абзац.']), ['Додаток до постанови']);
  assert.deepEqual(heads([
    HEAD_TABLE,
    'Вигадані суб’єкти, визначені статтею 2',
    'Закону України «Про вигадану діяльність», діють відповідно до цього Порядку.',
    'Положення цього пункту поширюються на вигадані випадки.',
    'Додаток 3 до Порядку (в редакції постанови Кабінету Міністрів України від 1 січня 2020 р. № 1)',
    'вигаданий абзац.',
  ]), ['Порядок ведення Єдиного']);
});

test('check_amendments: таблиця без назви акта не звіряється, якщо інший змінюваний акт не визначено', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-tbl-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(DOC_TXT));
  const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const card = EXTRA_ACTS['376-2001-п'].card;
  const client = { peekCard: () => card, hasText: () => true, getCard: async () => card, getText: async () => ({ text: TEXT_376 }) };
  const text = [INSTR, '2. У Вигаданому порядку, затвердженому постановою Кабінету Міністрів України від 1 січня 2099 р. № 9999, пункт 1 виключити.'].join('\n');
  const table = ['ПОРІВНЯЛЬНА ТАБЛИЦЯ', 'Зміст положення акта законодавства Зміст відповідного положення проєкту акта', el('пункт 3 порядку')].join('\n');
  const v = reportView(await checkAmendments({ text, table, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } }));
  assert.ok(v.unresolvedActs.length >= 1, 'другий акт не визначено');
  assert.equal(v.table.blocks.length, 0);
  assert.doesNotMatch(reportText(v), /таблицю звірено з актом, який змінює проєкт/);
});

// ─── Написи навпроти виключеного й нового положення (#242) ─────────────────
// Вигаданий порядок; проєкт виключає пункт 3 і абзац другий пункту 4 та додає пункт 6.
const KMU_21 = 'постановою Кабінету Міністрів України від 1 лютого 2020 р. № 21';
const P = {
  1: '1. Облік мостів веде вигадана громада.',
  2: '2. Комісія може виключити заявника з реєстру.',
  3: '3. Мости фарбують двічі на вигаданий рік.',
  4: '4. Вигадану стежку прибирають щотижня:',
  '4a': 'узимку її посипають вигаданим піском.',
  5: '5. Якщо відомості про міст відсутні, облік не ведуть.',
  6: '6. Громада звітує про стан вигаданих мостів щороку.',
};
const ORDER_21 = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 лютого 2020 р. № 21', 'Київ', 'Деякі питання вигаданого обліку мостів', 'Кабінет Міністрів України постановляє:',
  '1. Затвердити Порядок, що додається.', "Прем'єр-міністр України", 'І. ПЕТРЕНКО', 'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 лютого 2020 р. № 21', 'ПОРЯДОК', 'вигаданого обліку мостів',
  P[1], P[2], P[3], P[4], P['4a'], P[5]].join('\r\n');
const HEAD_21 = `Порядок вигаданого обліку мостів, затверджений ${KMU_21}`;
const CHANGES_21 = [`1. У Порядку вигаданого обліку мостів, затвердженому ${KMU_21}:`, '1) пункт 3 виключити;', '2) абзац другий пункту 4 виключити;', '3) доповнити пунктом 6 такого змісту:', `«${P[6]}».`].join('\n');
const [GONE, NEW] = ['Положення виключено', 'Положення відсутнє']; // написи, які сервер знав і раніше

const wordTable = ({ gone = GONE, none = NEW, rows = {} } = {}) => [HEAD_21, ...[
  `${P[1]}\t${P[1]}`, `${P[2]}\t${P[2]}`, `${P[3]}\t${gone}`, `${P[4]}\t${P[4]}`, `${P['4a']}\t${gone}`, `${P[5]}\t${P[5]}`, `${none}\t${P[6]}`,
].map((r, k) => rows[k + 1] ?? r)].join('\n');
/** Та сама таблиця з PDF: клітинки одна за одною, абзаци розірвано на рядки по чотири слова. */
const pdfTable = ({ gone = GONE, none = NEW, p2 = P[2], glued = '', p6 = P[6] } = {}) => {
  const wrap = (t) => t.match(/\S+(?:\s+\S+){0,3}/g);
  return [HEAD_21, ...[P[1], P[1], p2, p2, P[3]].flatMap(wrap), gone, ...[P[4], P[4], P['4a']].flatMap(wrap), gone, ...[P[5], P[5]].flatMap(wrap), ...(glued ? `${glued} ${wrap(p6).join('\n')}` : [none, ...wrap(p6)].join('\n')).split('\n')].join('\n');
};
/** Обидва інструменти на тій самій таблиці: повні відповіді та блок таблиці. */
async function checkTable(table, text = CHANGES_21, act = ORDER_21) {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-tbl-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT, '9000021\t21-2020-п\tДеякі питання вигаданого обліку мостів\t5\t2\t2:20200201:21\t\t1\t20200201'].join('\r\n')));
  const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const card = { nreg: '21-2020-п', nazva: 'Деякі питання вигаданого обліку мостів', status: 5, orgdat: 20200201, orgnum: '21', poddat: 20200201, types: '2', org: 2, eds: [{ datred: 20200201 }] };
  const client = { peekCard: () => null, hasText: () => true, getCard: async () => card, getText: async (n, ed) => ({ text: act, edition: String(ed), card }) };
  const args = { text, table, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } };
  const v = reportView(await checkAmendments(args));
  const p = projectView(await checkProject({ ...args, links: null }));
  return { amendments: reportText(v), project: projectText(p), block: v.table.blocks[0], fix: p.fix };
}
const answers = ({ amendments, project }) => ({ amendments, project });

const GONE_MARKS = ['Виключити', 'Виключити.', 'виключити;', 'ВИКЛЮЧИТИ', 'Виключається', 'Норму виключено', 'Норма виключається', 'Норму виключити', 'Пункт 3 виключається', 'Пункт 3 виключити', 'Абзац другий виключити',
  'Абзац другий пункту 4 виключити', 'Пункти 3, 5 і 7–9 виключено', 'Підпункт «а» пункту 3 виключено', 'Частину першу статті 5¹ виключити', 'Позицію виключено', 'Рядок 4 виключити', 'Додаток 2 виключено', 'Розділ II виключити',
  'Виключити пункт 3', 'Абзац пропонується виключити', 'Вилучити', 'Підпункт вилучено', '(виключено)', '- (виключено)', '3. Виключити', '3) виключити;', '3⁻¹. Виключити'];
const NEW_MARKS = ['Пункт 6 відсутній', 'Пункт 6 відсутній.', 'Рядок відсутній', 'Абзац другий відсутній', 'Частина відсутня', 'Частина друга статті 5 відсутня', 'Позиція відсутня', 'Розділ відсутній', 'Глава відсутня', 'Додаток відсутній',
  'Примітка відсутня', 'Відсутній абзац', 'Відсутня норма', 'Відсутні абзаци', 'Відсутній пункт 6', '6. Відсутній', '- відсутній'];

test('написи про виключене й нове положення в таблиці з Word: відповідь та сама, що з «Положення виключено» і «Положення відсутнє»', async () => {
  const known = await checkTable(wordTable());
  assert.deepEqual([known.block.checked, known.block.matched, known.block.items.length], [11, 11, 0]);
  assert.match(known.amendments, /розбіжностей: 0/u);
  for (const gone of GONE_MARKS) assert.deepEqual(answers(await checkTable(wordTable({ gone }))), answers(known), gone);
  for (const none of NEW_MARKS) assert.deepEqual(answers(await checkTable(wordTable({ none }))), answers(known), none);
  // Напис — один з абзаців клітинки (Word дає його окремим рядком без табуляції).
  assert.deepEqual((await checkTable(wordTable({ rows: { 5: `${P['4a']}\t${P[4]}\nАбзац другий виключити` } }))).block.items, []);
});

test('ті самі написи в таблиці з PDF', async () => {
  const known = await checkTable(pdfTable());
  assert.deepEqual([known.block.noColumns, known.block.checked, known.block.matched], [true, 11, 11]);
  for (const gone of GONE_MARKS) assert.deepEqual(answers(await checkTable(pdfTable({ gone }))), answers(known), gone);
  for (const none of NEW_MARKS) assert.deepEqual(answers(await checkTable(pdfTable({ none }))), answers(known), none);
});

test('таблиця з PDF: напис, злитий з початком сусідньої клітинки, — не розбіжність, коли решта дослівно є в тексті', async () => {
  const known = await checkTable(pdfTable());
  for (const mark of ['Пункт 6 відсутній', 'Відсутній', 'Відсутня норма', 'Рядок відсутній']) {
    const r = await checkTable(pdfTable({ glued: mark }));
    assert.deepEqual([r.block.checked, r.block.items], [known.block.checked, []], mark);
    // Решта інша, ніж у проєкті, — розбіжність лишається.
    const wrong = await checkTable(pdfTable({ glued: mark, p6: P[6].replace('щороку', 'щомісяця') }));
    assert.equal(wrong.block.items.length, 1, mark);
    assert.match(wrong.block.items[0].text, /щомісяця/u, mark);
  }
  // Надрядковий номер, розірваний у PDF: «6 1 . …» — це пункт 6-1.
  const [b] = parseTable(`${HEAD_21}\nВідсутній 6 1 . Громада лічить вигадані мости.`).blocks;
  assert.deepEqual(compareBlock(b, P[1], `${P[1]}\n6-1. Громада лічить вигадані мости.`).items, []);
  // Решта речення трапляється лише посередині абзацу акта — це не початок клітинки.
  const [mid] = parseTable(`${HEAD_21}\nВиключити заявника з вигаданого реєстру мостів.`).blocks;
  const act = 'Комісія може виключити заявника з вигаданого реєстру мостів.';
  assert.equal(compareBlock(mid, act, act).items.length, 1);
});

test('«Виключити» там, де проєкт нічого не виключає, — та сама відповідь, що з «Положення виключено»', async () => {
  for (const make of [(gone) => wordTable({ rows: { 1: `${P[1]}\t${gone}` } }), (gone) => pdfTable({ gone }).replace(P[1].match(/\S+(?:\s+\S+){0,3}/g).join('\n'), gone)]) {
    assert.deepEqual(answers(await checkTable(make('Виключити'))), answers(await checkTable(make(GONE))));
  }
  // Проєкт замінює пункт 3, а не виключає: таблиця з «Виключити» не стає правильною мовчки інакше, ніж із «Положення виключено».
  const text = CHANGES_21.replace('пункт 3 виключити', 'у пункті 3 слово «двічі» замінити словом «тричі»');
  assert.deepEqual(answers(await checkTable(wordTable({ gone: 'Виключити' }), text)), answers(await checkTable(wordTable(), text)));
});

test('речення норми зі словами «виключити», «виключається», «відсутні» звіряється як звичайний текст', async () => {
  const wrong = await checkTable(wordTable({ gone: 'Виключити', rows: { 2: `${P[2]}\tКомісія може виключити заявника.`, 6: `${P[5]}\t5. Якщо відомості відсутні, облік не ведуть.` } }));
  assert.deepEqual(wrong.block.items.map((x) => [x.line, x.side, x.status]), [[3, 'right', 'differs'], [7, 'right', 'differs']]);
  for (const text of ['Комісія виключається', 'Заявника виключити', 'Виключити заявника', 'Виключити заявника з реєстру.', 'Пункт 3 виключити з переліку', 'Відсутній заявник', 'Відсутність норми', 'Норма права відсутня', 'Рядок відсутній у формі', 'Не виключити', 'Виключно', 'Пункт 3 не виключається', 'Другий відсутній', 'Пункт 3 виключити пункт 4']) {
    const { blocks: [b] } = parseTable(`${HEAD_21}\n${P[3]}\t${text}`);
    assert.deepEqual(b.paras.map((p) => p.text), [P[3], text], text);
    assert.ok(!b.marks?.length, text);
  }
});

test('таблиця з PDF: рядок «виключити» посеред речення — частина речення, а не напис', async () => {
  const lines = (...rows) => parseTable([HEAD_21, ...rows].join('\n')).blocks[0];
  for (const [rows, want] of [
    [['2. Комісія може заявника з реєстру', 'виключити', 'за рішенням громади.'], ['2. Комісія може заявника з реєстру виключити за рішенням громади.']],
    [['2. Комісія може заявника з реєстру', 'виключити.', '3. Мости фарбують.'], ['2. Комісія може заявника з реєстру виключити.', '3. Мости фарбують.']],
    [['Виключити', 'заявника з реєстру може лише Комісія.'], ['Виключити заявника з реєстру може лише Комісія.']],
  ]) {
    const b = lines(...rows);
    assert.deepEqual([b.paras.map((p) => p.text), b.marks], [want, []], rows.join(' / '));
  }
  // Після незакінченої клітинки напис — з великої літери; далі — нова клітинка.
  const b = lines('Вигаданий перелік мостів без крапки', 'Виключити', 'Інший абзац про стежки.');
  assert.deepEqual([b.paras.map((p) => p.text), b.marks.map((p) => p.text)], [['Вигаданий перелік мостів без крапки', 'Інший абзац про стежки.'], ['Виключити']]);
  const p2 = '2. Комісія не може виключити заявника з реєстру.';
  assert.ok((await checkTable(pdfTable({ gone: 'Виключити', p2 }))).block.items.length >= 1);
});

test('в акті, який сам вносить зміни, абзац «пункт 7 виключити;» — текст, а не напис', async () => {
  const act = ORDER_21.replace(P[4], '4. У вигаданих правилах:').replace(P['4a'], 'пункт 7 виключити;\r\nабзац третій пункту 8 виключити.');
  const text = [`1. У Порядку вигаданого обліку мостів, затвердженому ${KMU_21}:`, '1) пункт 3 виключити.'].join('\n');
  const table = (left, right) => [HEAD_21, `${P[3]}\tВиключити`, `4. У вигаданих правилах:\t4. У вигаданих правилах:`, `${left}\t${right}`].join('\n');
  const same = await checkTable(table('пункт 7 виключити;', 'пункт 7 виключити;'), text, act);
  assert.deepEqual([same.block.checked, same.block.matched], [5, 5]);
  const wrong = await checkTable(table('пункт 9 виключити;', 'пункт 7 виключити;'), text, act);
  assert.deepEqual(wrong.block.items.map((x) => [x.line, x.side, x.status]), [[4, 'left', 'differs']]);
  assert.match(wrong.block.items[0].official, /пункт 7 виключити/u);
});

test('таблиця без назви акта: напис до першого абзацу не змінює відповіді', async () => {
  const bare = (o) => wordTable(o).split('\n').slice(1).join('\n');
  const known = await checkTable(bare());
  assert.equal(known.block.implicit, true);
  assert.deepEqual(answers(await checkTable(bare({ gone: 'Виключити', none: 'Пункт 6 відсутній' }))), answers(known));
  const several = (gone) => `${gone}\n${P[1]}\t${P[1]}\n${HEAD_21}\n${P[3]}\t${gone}`;
  assert.deepEqual(answers(await checkTable(several('Виключити'))), answers(await checkTable(several(GONE))));
});

/** Рядки таблиці під назвою вигаданого порядку проти тексту до й після змін: [рядок, колонка, стан]. */
const rowsAgainst = (rows, before, after = before) => {
  const r = compareBlock(parseTable([HEAD_21, ...rows].join('\n')).blocks[0], before, after);
  return { ...r, found: r.items.map((x) => [x.line, x.side, x.status]) };
};

test('акт, який сам вносить зміни: помилкова команда в таблиці — розбіжність, а не напис', () => {
  for (const [act, row, status] of [
    ['виключити пункт 7;', 'виключити пункт 9;', 'differs'],
    ['у пункті 7 абзац другий виключити;', 'пункт 7 абзац третій виключити;', 'differs'],
    ['абзац четвертий пункту 6 виключити;', 'абзац другий пункту 4 виключити;', 'not_found'],
    ['пункт 7 виключити;', 'підпункт 5 пункту 12 виключити;', 'not_found'],
    ['розділ II виключити;', 'розділ III виключити;', 'differs'],
    ['підпункт «б» виключити;', 'підпункт «в» виключити;', 'differs'],
    ['підпункт б виключити;', 'підпункт в виключити;', 'differs'],
    ['виключити з пункту 7 абзац другий;', 'виключити з пункту 7 абзац третій;', 'differs'],
    ['1) норму виключити;', 'абзац другий пункту 4 виключити;', 'not_found'],
    ['пункти 3, 5 і 7 виключити;', 'пункти 3, 5 і 8 виключити;', 'differs'],
    ['пункт 7 виключається;', 'підпункт 5 пункту 12 виключається;', 'not_found'],
    ['у пункті 7 слова «вигадані мости» виключити;', 'абзац другий пункту 4 виключити;', 'not_found'],
  ]) {
    assert.deepEqual(rowsAgainst([`${row}\t…`], `${P[1]}\n${act}`).found, [[2, 'left', status]], `ліва: ${row}`);
    assert.deepEqual(rowsAgainst([`…\t${row}`], `${P[1]}\n${act}`).found, [[2, 'right', status]], `права: ${row}`);
  }
  // Права колонка: проєкт сам змінює команду, а в таблиці — інший номер.
  assert.deepEqual(rowsAgainst(['виключити пункт 7;\tвиключити пункт 9;'], 'виключити пункт 7;', 'виключити пункт 8;').found, [[2, 'right', 'differs']]);
  assert.deepEqual(rowsAgainst(['пункт 7 викласти в такій редакції:\tпідпункт 5 пункту 12 виключити;'], 'пункт 7 викласти в такій редакції:', 'пункт 8 виключити;').found, [[2, 'right', 'not_found']]);
  // Навпроти звичайного абзацу і в такому акті — напис; голе «Виключити» — теж, хай і без лівої клітинки в рядку.
  for (const mark of ['Виключити', '3) виключити;', 'Пункт 3 виключити', 'Норма виключається']) assert.deepEqual(rowsAgainst([`${P[1]}\t${mark}`], `${P[1]}\nпункт 7 виключити;`, 'пункт 7 виключити;').found, [], mark);
  for (const mark of ['Виключити', '3) виключити;']) assert.deepEqual(rowsAgainst([`…\t${mark}`], 'пункт 7 виключити;').found, [], mark);
});

test('звичайний акт, де є слово «виключити» поруч із номером, — не акт про зміни: написи лишаються написами', () => {
  for (const line of ['2) виключити заявника з реєстру;', 'Заявник, який порушив вимоги пункту 5, виключається з реєстру.', 'Комісія може виключити частину майна з переліку.', 'Комісія може виключити частину з переліку.', P[2]]) {
    for (const mark of ['Пункт 3 виключити', 'Пункт 3 виключається', 'Норма виключається', 'Абзац другий виключити']) {
      assert.deepEqual(rowsAgainst([`${P[3]}\t${mark}`], `${line}\n${P[3]}`, line).found, [], `${line} / ${mark}`);
      assert.deepEqual(rowsAgainst([P[3], mark], `${line}\n${P[3]}`, line).found, [], `PDF: ${line} / ${mark}`);
    }
  }
  // PDF: «3. Виключити» — початок речення, розірваного перед словом з великої літери.
  const act = '3. Виключити Міністерство вигаданих справ з переліку.';
  assert.deepEqual(rowsAgainst(['3. Виключити', 'Міністерство вигаданих справ', 'з переліку.'], act).items, []);
});

test('у колонці чинного тексту «виключити» — не напис: там буває лише «відсутній»', () => {
  for (const text of ['Виключити', 'Пункт 3 виключити', 'Норма виключається', 'Норму виключити']) assert.deepEqual(rowsAgainst([`${text}\t${P[1]}`], P[1]).found, [[2, 'left', 'not_found']], text);
  for (const text of ['Пункт 6 відсутній', 'Відсутня норма']) assert.deepEqual(rowsAgainst([`${text}\t${P[1]}`], P[1]).found, [], text);
});

test('слово в лапках і пункт переліку з іншим номером — текст, а не напис', () => {
  assert.deepEqual(rowsAgainst(['«Виключено»;\t…'], 'позначка:\n«Вилучено»;').items.length, 1);
  assert.deepEqual(rowsAgainst(['3) відсутні;\t…'], 'відомості:\n2) відсутні;').found, [[2, 'left', 'not_found']]);
  assert.deepEqual(rowsAgainst(['3) відсутні.\t…'], 'відомості:\n2) відсутні;').found, [[2, 'left', 'not_found']]);
  assert.deepEqual(rowsAgainst(['3) відсутні;\t…'], P[1]).found, []);
  // В акті вже є примітка «Пункт 2 виключено.», а проєкт виключає ще один пункт: у таблиці — напис.
  assert.deepEqual(rowsAgainst([`${P[1]}\tПункт 1 виключено.`], `${P[1]}\nПункт 2 виключено.`, 'Пункт 2 виключено.').found, []);
  // PDF: останній рядок речення — слово в лапках.
  const act = '5. У вигаданому реєстрі громада ставить позначку «Вилучено».';
  const pdf = (word) => rowsAgainst(['5. У вигаданому реєстрі громада', 'ставить позначку', `«${word}».`], act);
  assert.deepEqual([pdf('Вилучено').matched, pdf('Вилучено').items], [1, []]);
  assert.deepEqual(pdf('Виключено').found, [[2, 'unknown', 'differs']]);
  assert.deepEqual(rowsAgainst(['Ставлять позначку', '«Відсутній».'], 'Ставлять позначку «Відсутній».').items, []);
});

test('таблиця з PDF: після напису без крапки сусідня клітинка починається з малої літери', () => {
  const rows = (last) => ['Виключити', 'узимку її посипають', last];
  assert.deepEqual(rowsAgainst(rows('вигаданим піском.'), P['4a']).items, []);
  assert.equal(rowsAgainst(rows('вигаданою сіллю.'), P['4a']).items.length, 1);
  // Обрізаний абзац, коротший за 20 символів, — не доказ, що решта збігається.
  assert.equal(rowsAgainst(['Відсутній узимку її.'], 'узимку її. Далі вигаданий текст.').items.length, 1);
});

test('таблиця без назви акта, де всі рядки — команди акта про зміни, звіряється', async () => {
  const act = ORDER_21.replace(P[4], '4. У вигаданих правилах:').replace(P['4a'], 'пункт 7 виключити;');
  const text = [`1. У Порядку вигаданого обліку мостів, затвердженому ${KMU_21}:`, '1) у пункті 4 слова «пункт 7» замінити словами «пункт 8».'].join('\n');
  const { block } = await checkTable('пункт 7 виключити;\tпункт 9 виключити;', text, act);
  assert.equal(block.implicit, true);
  assert.deepEqual(block.items.map((x) => x.side), ['right']);
});

// ─── Написи «Доповнено», «Скасовано», «Нова норма», «Без змін» (#253) ───────
const REPEAL_MARKS = ['Скасовується', 'Скасовано', 'Скасовано.', 'скасувати;', 'СКАСОВАНО', 'Пункт 3 скасовано', 'Норму скасовано', 'Норма скасовується', 'Скасувати пункт 3', 'Абзац пропонується скасувати', '(скасовано)', '3. Скасувати'];
const ADD_MARKS = ['Доповнено', 'Доповнити', 'Доповнено.', 'доповнюється', 'Доповнено новим абзацом', 'Доповнено новою нормою', 'Доповнити новим пунктом', 'Доповнити пунктом 6', 'Доповнено пунктами 6 і 7', 'Розділ II доповнити',
  'Статтю 5 доповнено новою частиною третьою', 'Доповнити пункт 5 новим абзацом', 'Нова норма', 'Нова норма.', 'Новий пункт', 'Новий пункт 6', 'Новий абзац другий', 'Нове положення', 'Нова стаття 5¹', 'Нова редакція', '(нова норма)', '6. Нова норма'];
const SAME_MARKS = ['Без змін', 'Без змін.', 'без змін;', 'БЕЗ ЗМІН', 'Залишається без змін', 'Залишити без змін', 'Залишено без змін', 'Абзац без змін', 'Абзаци без змін', 'Пункт 1 без змін', 'Пункт 1 залишається без змін', 'Пункти 1–3 залишаються без змін', 'Норма без змін', '(без змін)', '1. Без змін'];
const wrap4 = (t) => t.match(/\S+(?:\s+\S+){0,3}/g).join('\n');
/** Таблиця з PDF, де в правій клітинці пункту 1 — напис. */
const pdfSame = (mark, o) => pdfTable(o).replace(`${wrap4(P[1])}\n${wrap4(P[1])}`, `${wrap4(P[1])}\n${mark}`);

test('написи «Доповнено», «Нова норма», «Скасовано» в таблиці з Word — та сама відповідь, що з «Положення відсутнє» і «Положення виключено»', async () => {
  const known = await checkTable(wordTable());
  for (const gone of REPEAL_MARKS) assert.deepEqual(answers(await checkTable(wordTable({ gone }))), answers(known), gone);
  for (const none of ADD_MARKS) assert.deepEqual(answers(await checkTable(wordTable({ none }))), answers(known), none);
  // Напис — перший абзац правої клітинки, під ним — текст нової норми.
  for (const mark of ['Доповнено', 'Доповнено новим пунктом', 'Нова норма', 'Новий пункт']) {
    assert.deepEqual(rowsAgainst([`…\t${mark}`, P[6]], P[1], `${P[1]}\n${P[6]}`).found, [], mark);
    assert.deepEqual(rowsAgainst([`…\t${mark}`, P[6].replace('щороку', 'щомісяця')], P[1], `${P[1]}\n${P[6]}`).found, [[3, 'unknown', 'differs']], mark);
  }
});

test('напис «Без змін» — не текст акта: рядок такий самий, як із «…»', async () => {
  const known = await checkTable(wordTable({ rows: { 1: `${P[1]}\t…` } }));
  assert.deepEqual([known.block.checked, known.block.matched, known.block.items.length], [10, 10, 0]);
  for (const mark of SAME_MARKS) assert.deepEqual(answers(await checkTable(wordTable({ rows: { 1: `${P[1]}\t${mark}` } }))), answers(known), mark);
  for (const mark of ['Без змін', 'Пункт 1 без змін']) assert.deepEqual(answers(await checkTable(wordTable({ rows: { 1: `| ${P[1]} | ${mark} |` } }))), answers(known), `| ${mark} |`);
});

test('ті самі написи в таблиці з PDF і в таблиці з «|»', async () => {
  const known = await checkTable(pdfTable());
  for (const gone of REPEAL_MARKS) assert.deepEqual(answers(await checkTable(pdfTable({ gone }))), answers(known), gone);
  for (const none of ADD_MARKS) assert.deepEqual(answers(await checkTable(pdfTable({ none }))), answers(known), none);
  const same = await checkTable(pdfSame('Абзац відсутній'));
  assert.deepEqual([same.block.checked, same.block.matched], [10, 10]);
  for (const mark of SAME_MARKS) assert.deepEqual(answers(await checkTable(pdfSame(mark))), answers(same), mark);
  // Напис злився з початком сусідньої клітинки: решта дослівно є в тексті — не розбіжність, інша — розбіжність.
  for (const mark of ['Доповнено', 'Нова норма', 'Без змін']) {
    assert.deepEqual((await checkTable(pdfTable({ glued: mark }))).block.items, [], mark);
    assert.equal((await checkTable(pdfTable({ glued: mark, p6: P[6].replace('щороку', 'щомісяця') }))).block.items.length, 1, mark);
  }
  const pipes = (gone, none) => [HEAD_21, `| ${P[3]} | ${gone} |`, `| ${none} | ${P[6]} |`].join('\n');
  const piped = await checkTable(pipes(GONE, NEW));
  for (const [gone, none] of [['Скасовано', 'Нова норма'], ['Скасовується', 'Доповнено'], ['**Скасовано**', '**Новий пункт**']]) assert.deepEqual(answers(await checkTable(pipes(gone, none))), answers(piped), `${gone} / ${none}`);
});

test('поруч із кожним написом справжня розбіжність лишається', async () => {
  const wrong = P[5].replace('облік не ведуть', 'облік ведуть');
  const cases = [
    ...REPEAL_MARKS.map((gone) => [gone, wordTable({ gone, rows: { 6: `${P[5]}\t${wrong}` } })]),
    ...ADD_MARKS.map((none) => [none, wordTable({ none, rows: { 6: `${P[5]}\t${wrong}` } })]),
    ...SAME_MARKS.map((mark) => [mark, wordTable({ rows: { 1: `${P[1]}\t${mark}`, 6: `${P[5]}\t${wrong}` } })]),
  ];
  for (const [mark, table] of cases) {
    const { block } = await checkTable(table);
    assert.deepEqual(block.items.map((x) => [x.line, x.side, x.status]), [[7, 'right', 'differs']], mark);
  }
  // І в самому рядку з написом: помилка в чинному тексті ліворуч, помилка в новій нормі праворуч.
  const left = await checkTable(wordTable({ gone: 'Скасовано', none: 'Нова норма', rows: { 1: `${P[1].replace('громада', 'рада')}\tБез змін`, 7: `Доповнено\t${P[6].replace('щороку', 'щомісяця')}` } }));
  assert.deepEqual(left.block.items.map((x) => [x.line, x.side, x.status]), [[2, 'left', 'differs'], [8, 'right', 'differs']]);
});

test('речення норми зі словами «доповнено», «без змін», «скасовується», «новий» звіряється як текст', async () => {
  const texts = ['Перелік може бути доповнено за рішенням комісії', 'Договір діє без змін протягом року', 'Договір діє без змін.', 'Рішення залишається без змін', 'Залишити скаргу без змін', 'Без зміни цільового призначення', 'Без змін умов', 'Рішення скасовано', 'Дозвіл скасовується.',
    'Скасувати дозвіл', 'Скасовано рішення комісії', 'Пункт 3 не скасовано', 'Перелік доповнено', 'Доповнено методиками обліку', 'Доповнено пунктом обліку', 'новий абзац', 'нова норма;', 'Доповнення', 'Нове будівництво', 'Новий проєкт', 'Новий порядок', 'Нова норма витрат', 'Нова редакція договору', 'Новий', '«Без змін»', '«Скасовано»;'];
  for (const text of texts) {
    const { blocks: [b] } = parseTable(`${HEAD_21}\n${P[3]}\t${text}`);
    assert.deepEqual([b.paras.map((p) => p.text), b.marks], [[P[3], text], []], text);
  }
  // PDF: останнє слово перенесеного речення — частина речення.
  for (const [rows, want] of [
    [['Попереднє рішення комісії про облік', 'скасовується.', 'Інший абзац про стежки.'], ['Попереднє рішення комісії про облік скасовується.', 'Інший абзац про стежки.']],
    [['Вигаданий договір діє', 'без змін.'], ['Вигаданий договір діє без змін.']],
    [['Перелік мостів може бути', 'доповнено', 'за рішенням громади.'], ['Перелік мостів може бути доповнено за рішенням громади.']],
    [['Без змін', 'залишаються умови договору.'], ['Без змін залишаються умови договору.']],
    [['Доповнено', 'методиками вигаданого обліку.'], ['Доповнено методиками вигаданого обліку.']],
  ]) {
    const { blocks: [b] } = parseTable([HEAD_21, ...rows].join('\n'));
    assert.deepEqual([b.paras.map((p) => p.text), b.marks], [want, []], rows.join(' / '));
  }
});

test('таблиця з PDF: слово з великої літери, яким закінчується речення норми, — текст, а не напис', () => {
  const act = (word) => `У реєстрі навпроти запису про міст ставлять відмітку ${word}.\n${P[3]}`;
  for (const word of ['Скасовано', 'Без змін', 'Доповнено', 'Нова редакція']) {
    const rows = ['У реєстрі навпроти запису про міст', 'ставлять відмітку', `${word}.`, P[3]];
    assert.deepEqual(rowsAgainst(rows, act('Погоджено')).items.map((x) => x.text), [`У реєстрі навпроти запису про міст ставлять відмітку ${word}.`], word);
    assert.deepEqual(rowsAgainst(rows, act(word)).found, [], word);
    // Абзац перед написом наведено повністю — це справді напис, хоч крапки в кінці й немає.
    assert.deepEqual(rowsAgainst(rows, `У реєстрі навпроти запису про міст ставлять відмітку\n${P[3]}`).found, [], word);
  }
  assert.deepEqual(rowsAgainst(['У реєстрі навпроти запису про міст', 'ставлять відмітку', 'Без змін.', P[3]], `У реєстрі навпроти запису про міст ставлять відмітку\nУ реєстрі навпроти запису про міст ставлять відмітку червоним.\n${P[3]}`).found, [], 'абзац наведено повністю, хоч інший починається так само');
  // Напис розірвав абзац акта навпіл (текст двох колонок PDF чергується) або називає елемент — це не кінець речення.
  const whole = 'Якщо мости з переліку “Старі вигадані мости” або “Нові вигадані мости” оглядає комісія, громаді надсилають акт.';
  for (const word of ['Без змін', 'Абзац без змін']) assert.deepEqual(rowsAgainst(['Якщо мости з переліку “Старі вигадані мости” або', word, '“Нові вигадані мости” оглядає комісія, громаді надсилають акт.'], whole).found, [], word);
  assert.deepEqual(rowsAgainst(['Якщо мости з переліку “Старі вигадані мости” або', 'Абзац без змін', P[3]], `${whole}\n${P[3]}`).found, []);
});

test('абзац самого акта, схожий на напис («2) без змін;», «пункт 7 доповнити пунктом 5;»), звіряється', () => {
  // Такий рядок є в акті — навіть з іншим номером чи в іншій формі: у таблиці це текст, і помилку в ньому видно.
  assert.deepEqual(rowsAgainst(['3) без змін;\t…'], 'рішення залишають:\n2) без змін;').found, [[2, 'left', 'differs']]);
  for (const [side, row] of [['left', '2) скасовується;\t…'], ['right', '…\t2) скасовується;']]) assert.deepEqual(rowsAgainst([row], 'рішення:\n2) скасовано;').found.map((x) => x.slice(0, 2)), [[2, side]]);
  assert.deepEqual(rowsAgainst(['2) без змін;\t2) без змін;'], 'рішення залишають:\n2) без змін;').found, []);
  // Акт сам доповнює чи скасовує норми інших актів.
  for (const [act, row] of [
    ['пункт 7 доповнити абзацом такого змісту:', 'пункт 9 доповнити абзацом;'],
    ['доповнити пунктом 5 такого змісту:', 'доповнити пунктом 6;'],
    ['доповнити новим пунктом такого змісту:', 'доповнити пунктом 12;'],
    ['у пункті 7 після слова «міст» доповнити словом «вигаданий»;', 'статтю 12 доповнити пунктом 4;'],
    ['пункт 7 скасувати;', 'пункт 9 скасувати;'],
  ]) {
    for (const [side, cells] of [['left', `${row}\t…`], ['right', `…\t${row}`]]) {
      const { found } = rowsAgainst([cells], `${P[1]}\n${act}`);
      assert.deepEqual(found.map((x) => x.slice(0, 2)), [[2, side]], `${side}: ${row}`);
    }
  }
  // Навпроти звичайного абзацу й у такому акті — напис; звичайний акт зі словом «доповнити» — не акт про зміни.
  assert.deepEqual(rowsAgainst([`${P[1]}\tПункт 1 доповнити новим абзацом`], `${P[1]}\nпункт 7 доповнити абзацом такого змісту:`).found, []);
  for (const line of ['Заявник може доповнити заяву, зазначену в пункті 5, документами.', 'Комісія може доповнити частину переліку.', 'Рішення, прийняте за пунктом 5, скасовується.']) {
    assert.deepEqual(rowsAgainst(['…\tПункт 3 доповнити новим абзацом', '…\tПункт 3 скасувати'], line).found, [], line);
  }
});

test('у колонці чинного тексту «скасовано», «скасувати» — не напис', () => {
  for (const text of ['Скасовано', 'Пункт 3 скасувати', 'Норма скасовується']) assert.deepEqual(rowsAgainst([`${text}\t${P[1]}`], P[1]).found, [[2, 'left', 'not_found']], text);
});

test('«Без змін» навпроти положення, яке проєкт змінює чи виключає, — окремий рядок «перевірте»', async () => {
  const said = /У рядку (\d+) таблиці написано «Без змін», а після змін, які вніс сервер, це положення інше або його немає — перевірте: «([^»]*)»/gu;
  const notes = ({ amendments }) => [...amendments.matchAll(said)].map((m) => [Number(m[1]), m[2]]);
  // Проєкт виключає пункт 3 — і таблиця з Word, і з PDF; решта рядків — без зайвих застережень.
  for (const table of [wordTable({ rows: { 3: `${P[3]}\tБез змін` } }), wordTable({ rows: { 3: `${P[3]}\tПункт 3 залишається без змін` } })]) {
    const r = await checkTable(table);
    assert.deepEqual(notes(r), [[4, P[3]]], r.amendments);
    assert.deepEqual(r.block.items, []);
    assert.match(r.project, /Порівняльна таблиця\*\*:[^\n]*у рядку 4 таблиці написано «Без змін», а після змін, які вніс сервер, це положення інше або його немає — перевірте: «3\. Мости/u);
    assert.doesNotMatch(r.project, /Порівняльна таблиця: усі/u);
  }
  const pdf = await checkTable(pdfTable().replace(`${wrap4(P[3])}\n${GONE}`, `${wrap4(P[3])}\nБез змін`));
  assert.equal(notes(pdf).length, 1, pdf.amendments);
  assert.equal(notes(pdf)[0][1], P[3]);
  // Змінено слова; у лівій клітинці — помилка чи «…», та видно, що це той самий пункт.
  const text = CHANGES_21.replace('пункт 3 виключити', 'у пункті 3 слово «двічі» замінити словом «тричі»');
  for (const left of [P[3], P[3].replace('вигаданий', 'вигадани'), '3. Мости фарбують двічі на … рік.']) {
    const r = await checkTable(wordTable({ rows: { 3: `${left}\tБез змін` } }), text);
    assert.deepEqual(notes(r).map(([line]) => line), [4], left);
  }
  // Положення проєкт не змінює — застереження немає.
  for (const table of [wordTable({ rows: { 1: `${P[1]}\tБез змін`, 2: `${P[2]}\tБез змін` } }), pdfSame('Без змін')]) assert.deepEqual(notes(await checkTable(table)), []);
});

test('«Без змін» у клітинці з кількома абзацами: застереження — лише коли зміни в таблиці не показано', () => {
  const after = [P[1].replace('громада', 'рада'), P[2]].join('\n');
  const notes = (rows, b = `${P[1]}\n${P[2]}`, a = after) => (rowsAgainst(rows, b, a).notes || []).map((x) => x.line);
  assert.deepEqual(notes([P[1], `${P[2]}\tБез змін`]), [3], 'змінено перший абзац, а праворуч — лише «Без змін»');
  assert.deepEqual(notes([P[1], `${P[2]}\t${P[1].replace('громада', 'рада')}`, 'Абзац без змін']), [], 'зміну показано, другий абзац справді без змін');
  assert.deepEqual(notes([P[1], `${P[2]}\tВиключити`, 'Абзац без змін'], undefined, P[2]), [], 'перший абзац виключено, і так і написано');
  assert.deepEqual(notes([P[1], `${P[2]}\t${P[1].replace('громада', 'рада')}`, 'Абзац без змін'], undefined, P[1].replace('громада', 'рада')), [4], 'другий абзац виключено, а написано «Без змін»');
  assert.deepEqual(notes([`${P[1]}\t${P[1].replace('громада', 'рада')}`, `${P[2]}\tБез змін`]), [], 'змінено інший рядок таблиці');
  assert.deepEqual(notes([`Без змін\t${P[2]}`]), [], 'у лівій колонці — не твердження про проєкт');
  // PDF: на початку абзацу — напис із сусідньої клітинки; у застереженні — лише текст положення.
  const list = 'Громада подає для вигаданого обліку:', item = 'відомості про стан вигаданого мосту і дату його огляду;';
  const { notes: [n], items } = rowsAgainst([list, 'Без змін', item, 'Без змін', P[3]], [list, item, P[3]].join('\n'), [list, P[3]].join('\n'));
  assert.deepEqual([items, n.line, n.note.match(/«([^»]*)»$/u)[1]], [[], 5, item]);
});

test('«Без змін» навпроти положення, доповненого реченням чи абзацом, — застереження, якщо нового тексту в таблиці немає', () => {
  const notes = (rows, b, a) => (rowsAgainst(rows, b, a).notes || []).map((x) => [x.line, x.note.match(/«([^»]*)»$/u)?.[1]]);
  const tail = 'Фарба має бути вигадано синьою.';
  assert.deepEqual(notes([`${P[3]}\tБез змін`], P[3], `${P[3]} ${tail}`), [[2, P[3]]], 'речення — у тому самому абзаці');
  assert.deepEqual(notes([P[3], 'Без змін'], P[3], `${P[3]} ${tail}`), [[3, P[3]]], 'PDF');
  assert.deepEqual(notes([`${P[3]}\tБез змін`, `${P[5]}\t${P[5]}`], `${P[3]}\n${P[5]}`, `${P[3]}\n${tail}\n${P[5]}`), [[2, P[3]]], 'новий абзац пункту 3');
  const list = '3. Комісія щороку:\n1) веде облік вигаданих мостів;', other = '7. Фарба має бути вигадано зеленою.';
  assert.deepEqual(notes(['3. Комісія щороку:', '1) веде облік вигаданих мостів;\tБез змін'], list, `${list}\n2) оглядає вигадані стежки.`), [[3, '1) веде облік вигаданих мостів;']], 'новий підпункт');
  assert.deepEqual(notes(['3. Комісія щороку:', '1) веде облік вигаданих мостів;\tБез змін'], list, `${list}\n1-1) оглядає вигадані стежки.`), [[3, '1) веде облік вигаданих мостів;']], 'підпункт із номером через дефіс');
  assert.deepEqual(notes([`${P[3]}\tБез змін`, `Абзац відсутній\t${tail.replace('вигадано', 'вигадана')}`], P[3], `${P[3]}\n${tail}`), [], 'показано з помилкою: про неї — розбіжність');
  // Новий абзац розірвано на частини — у таблиці з PDF або в тексті проєкту.
  const parts = [tail, 'Пензлі купує вигадана громада.', 'Відра зберігає сторож мосту.'];
  assert.deepEqual(notes([P[3], 'Без змін', ...parts], P[3], `${P[3]}\n${parts.join(' ')}`), [], 'частини в таблиці');
  assert.deepEqual(notes([P[3], 'Без змін', parts.join(' ')], P[3], [P[3], ...parts].join('\n')), [], 'частини в тексті проєкту');
  assert.deepEqual(notes([`${P[4]}\tБез змін`], `${P[4]}\n${P['4a']}`, `${P[4]}\n${P['4a'].replace('піском', 'щебенем')}`), [], 'змінено наступний абзац, якого в таблиці немає');
  assert.deepEqual(notes(['3. Комісія щороку:', '1) веде облік вигаданих мостів;\tБез змін', '2) відсутній\t2) оглядає вигадані стежки.'], list, `${list}\n2) оглядає вигадані стежки.`), [], 'новий підпункт показано');
  assert.deepEqual(notes([`${P[3]}\tБез змін`], `${P[3]}\n${other}`, `${P[3]}\n${tail}\n${other}`), [[2, P[3]]], 'новий абзац схожий на інший абзац акта');
  assert.deepEqual(notes(['Комісія перевіряє:', 'стан вигаданих мостів.\tБез змін'], 'Комісія перевіряє:\nстан вигаданих мостів.', 'Комісія перевіряє:\nстан вигаданих мостів;\nстан вигаданих стежок узимку.'), [[3, 'стан вигаданих мостів.']], 'крапку замінено на «;»');
  assert.deepEqual(notes(['стан вигаданих мостів.\tБез змін'], 'стан вигаданих мостів.', 'стан вигаданих мостів;'), [], 'змінено лише розділовий знак');
  // Новий абзац показано далі; додано новий пункт; змінено сусідній абзац без номера — «Без змін» правильне.
  assert.deepEqual(notes([`${P[3]}\tБез змін`, `Абзац відсутній\t${tail}`], P[3], `${P[3]}\n${tail}`), []);
  assert.deepEqual(notes([`${P[3]}\tБез змін`], P[3], `${P[3]}\n${P[6]}`), []);
  assert.deepEqual(notes([`${P[4]}\tБез змін`, `${P['4a']}\t${P['4a'].replace('піском', 'шлаком')}`], `${P[4]}\n${P['4a']}`, `${P[4]}\n${P['4a'].replace('піском', 'щебенем')}`), []);
});

test('«Без змін» поруч із новим текстом: застереження — про те положення, зміни якого не показано', () => {
  const notes = (rows, b, a) => (rowsAgainst(rows, b, a).notes || []).map((x) => [x.line, x.note.match(/«([^»]*)»$/u)?.[1]]);
  const n1 = P[1].replace('громада', 'рада'), n2 = P[2].replace(/\S+\.$/u, 'інакше.'), other = 'Стежки до вигаданих джерел позначає комісія.';
  assert.deepEqual(notes([`${P[3]}\tБез змін`, P[6], `${P[5]}\t${P[5]}`], `${P[3]}\n${P[5]}`, `${P[5]}\n${P[6]}`), [[2, P[3]]], 'новий пункт 6 не замінює виключеного пункту 3');
  assert.deepEqual(notes([P[1], `${P[2]}\tБез змін`, n2], `${P[1]}\n${P[2]}`, `${n1}\n${n2}`), [[3, P[1]]], 'зміну пункту 2 показано, пункту 1 — ні');
  assert.equal(rowsAgainst([P[1], `${P[2]}\tБез змін`], `${P[1]}\n${P[2]}`, `${n1}\n${n2}`).notes[0].note.match(/перевірте: (.*)$/u)[1], `«${P[1]}» і ще абзаців цієї клітинки: 1`, 'один напис, змінено обидва абзаци');
  const [w1, w2] = [1, 2].map((n) => `${n}. Громада ${'вигадано '.repeat(20)}лагодить міст.`);
  const cut = rowsAgainst([w1, `${w2}\tБез змін`], `${w1}\n${w2}`, P[1]).notes[0].note;
  assert.ok(cut.length < 260 && cut.endsWith('…» і ще абзаців цієї клітинки: 1'), cut); // check_project показує 260 знаків
  const long = '1. Громада веде облік мостів. Облік оновлюють щороку.', short = '1. Громада веде облік мостів.';
  assert.deepEqual(notes([long, `${P[2]}\t${short}`, 'Абзац без змін'], `${long}\n${P[2]}`, `${short}\n${P[2]}`), [], 'з абзацу виключено речення, і це показано');
  assert.deepEqual(notes([P[1], `${P[2]}\tАбзац без змін`, 'Абзац без змін'], `${P[1]}\n${P[2]}`, `${n1}\n${n2}`), [[3, P[1]], [4, P[2]]], 'два написи навпроти двох змінених абзаців');
  assert.deepEqual(notes([P[1], `${P[2]}\t${other}`, 'Абзац без змін'], `${P[1]}\n${P[2]}`, `${other}\n${P[2]}`), [], 'абзац викладено зовсім інакше, і це показано');
  assert.deepEqual(notes([`${P[1]}<br>${P[2]}\tБез змін<br>Виключити`.replace(/^(.*)\t(.*)$/u, '| $1 | $2 |')], `${P[1]}\n${P[2]}`, P[1]), [], 'клітинка з <br>: виключено другий абзац');
  assert.deepEqual(notes([`${P[1]}<br>${P[2]}\tБез змін<br>Виключити`.replace(/^(.*)\t(.*)$/u, '| $1 | $2 |')], `${P[1]}\n${P[2]}`, P[2]), [[2, P[1]]], 'клітинка з <br>: виключено не той абзац');
});

test('«Без змін»: нова редакція з попереднього рядка таблиці — не положення навпроти напису', () => {
  const n4 = P['4a'].replace('піском', 'щебенем');
  const before = [P[4], P['4a'], P[5]].join('\n'), after = [P[4], n4, P[5]].join('\n');
  for (const last of [n4, n4.replace('вигаданим', 'вигаданм')]) assert.equal(rowsAgainst([P[4], `${P['4a']}\t${P[4]}`, last, `${P[5]}\tБез змін`], before, after).notes, undefined, last);
  assert.equal(rowsAgainst([P['4a'], n4, 'Без змін', P[5]], before, after).notes, undefined, 'PDF');
  const long = 'Узимку вигадану стежку до старого мосту сторож громади посипає річковим піском, а навесні прибирає.';
  assert.equal(rowsAgainst([long, long.replace('піском', 'щебенем'), 'Без змін', P[5]], `${long}\n${P[5]}`, `${long.replace('піском', 'щебенем')}\n${P[5]}`).notes, undefined, 'PDF, довгий абзац');
});

test('застережень про «Без змін» багато — два докладно, решта рядками, а незастосовані зміни названо першими', () => {
  const items = [1, 2, 3, 4, 5, 6].map((n) => `${n}. Громада лагодить вигаданий міст номер ${n}${n} щороку.`);
  const block = parseTable([HEAD_21, ...items.map((t) => `${t}\tБез змін`), `${P[3]}\tБез змін`].join('\n')).blocks[0];
  const said = compareBlock(block, [...items, P[3]].join('\n'), P[3], { unapplied: true }).notes.map((x) => x.note);
  assert.equal(said.length, 4); // check_project показує п'ять перших, а ще одне може бути про реквізити в заголовку
  assert.match(said[0], /^напис «Без змін» \(рядок 8 таблиці\) звірено лише з тими змінами/u);
  assert.deepEqual(said.slice(1, 3).map((t) => t.match(/^у рядку (\d+) /u)?.[1]), ['2', '3']);
  assert.match(said[3], /^у рядках 4, 5, 6, 7 таблиці теж написано «Без змін», а зміни, які вніс сервер, цих положень стосуються — перевірте$/u);
});

test('«Без змін», коли частину змін до акта сервер не вніс, — сказано, що звірено не з усіма', async () => {
  const text = `${CHANGES_21}\n4) у пункті 77 слово «міст» замінити словом «брід».`;
  const r = await checkTable(wordTable({ rows: { 1: `${P[1]}\tБез змін`, 2: `${P[2]}\tБез змін` } }), text);
  assert.match(r.amendments, /Написи «Без змін» \(рядки 2, 3 таблиці\) звірено лише з тими змінами, які сервер вніс/u);
  assert.match(r.project, /написи «Без змін» \(рядки 2, 3 таблиці\) звірено лише з тими змінами, які сервер вніс/u);
  const one = await checkTable(wordTable({ rows: { 1: `${P[1]}\tБез змін` } }), text);
  assert.match(one.amendments, /Напис «Без змін» \(рядок 2 таблиці\) звірено лише з тими змінами, які сервер вніс/u);
  assert.doesNotMatch((await checkTable(wordTable(), text)).amendments, /Без змін/u);
});

// ─── Реквізити акта окремим рядком під назвою (#253) ────────────────────────
const LAW = 'Закон України «Про вигадані мости»';
const NORMS = [`${P[1]}\t${P[1]}`, `${P[2]}\t${P[2]}`];
const head = (lines) => { const { blocks: [b, ...more] } = parseTable(lines.join('\n')); return { act: b?.act, heading: b?.heading, line: b?.line, paras: b?.paras.map((p) => p.text), more: more.length }; };

test('реквізити окремим рядком під назвою — частина заголовка: акт із роком, датою чи номером, а не зайвий абзац', () => {
  const year = [['gazette', 2012]];
  const dated = [['date', '20200201'], ['num', '100-IX']];
  for (const [lines, want] of [
    [['(Відомості Верховної Ради України, 2012 р., № 5, ст. 31)'], year],
    [['(Відомості Верховної Ради України (ВВР), 2012, № 5-6, ст.31 із наступними змінами)'], year],
    [['(Відомості Верховної Ради (ВВР), 2012, № 5, ст. 31):'], year],
    [['Відомості Верховної Ради України, 2012 р., № 5, ст. 31'], year],
    [['(Відомості Верховної Ради України,', '2012 р., № 5, ст. 31', 'із наступними змінами)'], year], // перенесено на кілька рядків
    [['', '(Відомості Верховної Ради України, 2012 р., № 5, ст. 31)'], year], // порожній рядок під назвою
    [['від 1 лютого 2020 р. № 100-IX'], dated],
    [['від 1 лютого 2020 року № 100 - IX'], dated],
    [['(від 01.02.2020 № 100-IX)'], dated],
    [['від 1 лютого 2020 р.', '№ 100-IX'], dated],
  ]) {
    for (const norms of [NORMS, [P[1], P[2]]]) {
      const h = head([LAW, ...lines, ...norms]);
      assert.deepEqual([h.act.title, ...want.map(([k]) => h.act[k])], ['Про вигадані мости', ...want.map(([, v]) => v)], lines.join(' / '));
      assert.deepEqual([h.line, h.more, h.paras], [1, 0, norms === NORMS ? [P[1], P[1], P[2], P[2]] : [P[1], P[2]]], lines.join(' / '));
      assert.equal(h.heading, [LAW, ...lines].filter(Boolean).join(' '));
    }
  }
  // Таблиця з «|»: назва й реквізити — кожне у своєму рядку таблиці чи через <br>.
  for (const lines of [[`| ${LAW} | |`, '| (Відомості Верховної Ради України, 2012 р., № 5, ст. 31) | |'], [`| **${LAW}** | |`, '| **(Відомості Верховної Ради України, 2012 р., № 5, ст. 31)** | |'], [`| ${LAW}<br>(Відомості Верховної Ради України, 2012 р., № 5, ст. 31) | |`]]) {
    const h = head([...lines, `| ${P[1]} | ${P[1]} |`]);
    assert.deepEqual([h.act.gazette, h.paras], [2012, [P[1], P[1]]], lines.join(' / '));
  }
  // Кодекс упізнають за самою назвою, року в нього не запам'ятовують — але рядок однаково не абзац.
  const code = parseTable(['Вигаданий кодекс України', '(Відомості Верховної Ради України, 2012 р., № 5, ст. 31)', ...NORMS].join('\n'), { codes: [{ nreg: '9500-17', title: 'Вигаданий кодекс України', types: [21] }] }).blocks[0];
  assert.deepEqual([code.act.kind, code.paras.length], ['code', 4]);
  for (const line of ['(Відомості Верховної Ради УРСР, 1984 р., додаток до № 7, ст.31)', '(Відомості Верховної Ради Української РСР (ВВР) 1984, додаток до № 7, ст. 31)']) {
    const old = parseTable(['Вигаданий кодекс України', line, ...NORMS].join('\n'), { codes: [{ nreg: '9500-17', title: 'Вигаданий кодекс України', types: [21] }] }).blocks[0];
    assert.deepEqual([old.act.kind, old.heading, old.paras.length], ['code', `Вигаданий кодекс України ${line}`, 4], line);
  }
  // Постанова: дата й номер під назвою; номер (і назва постанови) — під датою; наказ із реєстрацією в Мін'юсті.
  for (const [lines, num] of [
    [['Постанова Кабінету Міністрів України «Про вигадані мости»', 'від 1 лютого 2020 р. № 100'], '100'],
    [['Порядок обліку мостів, затверджений постановою Кабінету Міністрів України від 1 лютого 2020 р.', '№ 100'], '100'],
    [['Порядок обліку мостів, затверджений постановою Кабінету Міністрів України від 1 лютого 2020 р.', '№ 100 «Деякі питання', 'вигаданих мостів»'], '100'],
    [['Порядок обліку мостів, затверджений постановою Кабінету Міністрів України від 1 лютого 2020 р .', '№ 100 „Деякі питання', 'вигаданих', 'мостів,', 'доріг і', 'програми “Стежка”'], '100'],
    [['Наказ Міністерства фінансів України «Про вигадані мости»', 'від 1 лютого 2020 року № 100, зареєстрований у Міністерстві юстиції України', '3 лютого 2020 року за № 139/31891'], '100'],
  ]) {
    const h = head([...lines, ...NORMS]);
    assert.deepEqual([h.act.date, h.act.num, h.paras.length], ['20200201', num, 4], lines.join(' / '));
  }
});

test('рядок із реквізитами посеред тексту норми і рядок норми під назвою — не заголовок', () => {
  const lines = ['(Відомості Верховної Ради України, 2012 р., № 5, ст. 31)', 'від 1 лютого 2020 р. № 100', '№ 100'];
  for (const line of lines) {
    const word = head([LAW, NORMS[0], line, NORMS[1]]);
    assert.deepEqual([word.act.gazette, word.act.num, word.more], [undefined, null, 0], line);
    const pdf = head([LAW, 'Облік мостів ведуть за Законом України «Про облік»', line, 'та іншими актами.']);
    assert.deepEqual([pdf.act.num, pdf.more, pdf.paras], [null, 0, [`Облік мостів ведуть за Законом України «Про облік» ${line} та іншими актами.`]], line);
  }
  assert.deepEqual(head([LAW, NORMS[0], lines[0]]).paras, [P[1], P[1], lines[0]], 'після норми — текст, і його звіряють');
  // Перший рядок під назвою — норма або щось більше, ніж реквізити.
  for (const line of ['Від 5 до 10 мостів рада оглядає щороку.', 'Відомості про мости є відкритими.', 'Відомості Верховної Ради України публікують щотижня.', '(Відомості Верховної Ради України, 2012 р., № 5, ст. 31) Цей Закон визначає облік.', 'від 1 лютого 2020 р. № 100 діє облік мостів', '№ 100 — номер вигаданого моста', '№ 100 «Про мости» діє для мостів «Вигаданий»', '(в редакції постанови Кабінету Міністрів України від 1 лютого 2020 р. № 100)']) {
    const h = head([LAW, line, ...NORMS]);
    assert.deepEqual([h.act.gazette, h.act.date, h.act.num, h.paras[0]], [undefined, null, null, line], line);
  }
  // У назві вже є дата й номер: інша дата під нею — не реквізити цього акта.
  const two = head([HEAD_21, 'від 5 березня 2024 р. № 77', ...NORMS]);
  assert.deepEqual([two.act.date, two.act.num, two.paras[0]], ['20200201', '21', 'від 5 березня 2024 р. № 77']);
  // Реквізити в обох колонках — рядок таблиці, а не заголовок.
  assert.deepEqual(head([LAW, `${lines[0]}\t${lines[0]}`]).paras, [lines[0], lines[0]]);
});

test('check_amendments: дата й номер постанови під назвою — таблицю звірено, розбіжність видно', async () => {
  const title = 'Постанова Кабінету Міністрів України «Деякі питання вигаданого обліку мостів»';
  for (const [word, items] of [['Порядок', 0], ['Перелік', 1]]) {
    const { block, amendments } = await checkTable([title, 'від 1 лютого 2020 р. № 21', `1. Затвердити Порядок, що додається.\t1. Затвердити ${word}, що додається.`].join('\n'));
    assert.deepEqual([block.nreg, block.checked, block.items.length], ['21-2020-п', 2, items], amendments);
  }
});

test('дата чи номер у заголовку таблиці не ті, що в базі, — про це сказано, і таблицю однаково звірено', async () => {
  const title = 'Постанова Кабінету Міністрів України «Деякі питання вигаданого обліку мостів»';
  const row = '1. Затвердити Порядок, що додається.\t1. Затвердити Порядок, що додається.';
  for (const head of [`${title}\nвід 1 лютого 2021 р. № 21`, `${title} від 1 лютого 2021 р. № 21`]) {
    const { block, amendments, project } = await checkTable(`${head}\n${row}`);
    assert.deepEqual([block.nreg, block.items.length], ['21-2020-п', 0], amendments);
    assert.match(amendments, /– У заголовку таблиці реквізити не збігаються: у тексті від 01\.02\.2021 № 21, у базі від 01\.02\.2020 № 21\./u);
    assert.match(project, /Порівняльна таблиця\*\*:[^\n]*у заголовку таблиці реквізити не збігаються: у тексті від 01\.02\.2021/u);
  }
  assert.doesNotMatch((await checkTable(`${title}\nвід 1 лютого 2020 р. № 21\n${row}`)).amendments, /реквізити не збігаються/u);
});

// ─── Римський номер, розірваний пробілом (#253) ─────────────────────────────
test('«розділу І V» у таблиці — розділ IV, як і в тексті проєкту; інший номер — розбіжність', () => {
  const norm = (n) => `7. Звіт подають за формою з розділу ${n} цього Порядку.`;
  for (const [official, torn, wrong] of [['IV', ['І V', 'I V', 'І  V'], ['V І', 'V', 'І І І']], ['XII', ['Х І І', 'X I I', 'ХІ І'], ['Х І', 'Х І V']], ['ІІІ', ['І І І', 'ІІ І'], ['І І', 'І V']]]) {
    for (const n of torn) {
      assert.deepEqual(rowsAgainst([`${norm(n)}\t${norm(n)}`], norm(official)).found, [], `Word: ${n}`);
      assert.deepEqual(rowsAgainst([norm(n)], norm(official)).found, [], `PDF: ${n}`);
      assert.deepEqual(rowsAgainst(norm(n).replace(/(\S+)( +\S+ цього)/u, '$1\n$2').split('\n'), norm(official)).found, [], `PDF, номер на двох рядках: ${n}`);
      // Пробіл — у тексті самого проєкту (нова редакція в лапках), а таблиця правильна, і навпаки.
      assert.deepEqual(rowsAgainst([`…\t${norm(official)}`, `…\t${norm(n)}`], P[1], norm(n)).found, [], `проєкт: ${n}`);
    }
    for (const n of wrong) {
      assert.deepEqual(rowsAgainst([`${norm(n)}\t${norm(n)}`], norm(official)).found, [[2, 'left', 'differs'], [2, 'right', 'differs']], `Word: ${n}`);
      assert.deepEqual(rowsAgainst([norm(n)], norm(official)).found, [[2, 'unknown', 'differs']], `PDF: ${n}`);
    }
  }
  assert.deepEqual(rowsAgainst(['Розділ І V. Прикінцеві положення\t…', 'у главі І Х та книзі V І;\t…'], 'Розділ IV. Прикінцеві положення\nу главі IX та книзі VI;').found, []);
  // Два розділи, а не один розірваний номер: сервер їх не зшиває, і різницю видно.
  for (const two of ['розділами І та V', 'розділами І, V']) {
    const line = (what) => `8. Звіт подають щороку за вигаданими ${what} цього Порядку.`;
    assert.deepEqual(rowsAgainst([`${line(two)}\t…`], line('розділом IV')).found, [[2, 'left', 'differs']], two);
  }
});
