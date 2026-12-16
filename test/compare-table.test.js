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
