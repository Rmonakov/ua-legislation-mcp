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

test('таблиця з PDF: абзац клітинки, перенесений на кілька рядків, збігається шматками; без колонок — позначка noColumns', () => {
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
  assert.equal(r.noColumns, block.paras.length >= 10);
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
