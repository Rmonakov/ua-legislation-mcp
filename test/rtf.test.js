// Читач .rtf (src/rtf.js) на вигаданих документах у тому вигляді, як їх зберігає Word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rtfToText } from '../src/rtf.js';

// «Пункт» у cp1251: cf f3 ed ea f2
const CP1251_PUNKT = "\\'cf\\'f3\\'ed\\'ea\\'f2";
const u = (s) => [...s].map((c) => `\\u${c.charCodeAt(0) > 32767 ? c.charCodeAt(0) - 65536 : c.charCodeAt(0)}\\'3f`).join('');

const HEAD =
  '{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0\\froman\\fcharset0 Times New Roman;}{\\f1\\froman\\fcharset204{\\*\\panose 02020603050405020304}Times New Roman Cyr;}}' +
  '{\\colortbl;\\red0\\green0\\blue0;}{\\stylesheet{\\ql \\f0 Normal;}}{\\*\\rsidtbl \\rsid1}{\\info{\\author Хтось}}\n' +
  '{\\header \\pard\\plain {\\f1 ' + "\\'d5\\'e5\\'e4\\'e5\\'f0" + '}\\par}\n';

test('rtf: cp1251 через шрифт, \\uN з замінником, службові групи пропущено', () => {
  const rtf =
    HEAD +
    `\\pard\\plain\\f1 ${CP1251_PUNKT} 2{\\super 1} \\ldblquote ${u('Тест')}\\rdblquote  \\{x\\} a\\~b c\\_d\\par\n` +
    `\\pard\\plain {\\f0 ${u('Закон')}}{\\*\\bkmkstart z}{\\field{\\*\\fldinst HYPERLINK "http://x"}{\\fldrslt ${u('посилання')}}}\\par\n` +
    `\\pard {\\deleted ${u('видалене')}}{\\v ${u('приховане')}}${u('видно')}\\tab ${u('далі')}\\line ${u('рядок')}\\par\n` +
    `{\\pict\\wmetafile8 0123456789abcdef}\\pard ${u('кінець')}\\par}`;
  const r = rtfToText(Buffer.from(rtf, 'latin1'));
  assert.deepEqual(r.text.split('\n'), ['Пункт 21 “Тест” {x} a b c-d', 'Законпосилання', 'видно\tдалі', 'рядок', 'кінець']);
  assert.equal(r.tables, 0);
});

test('rtf: \\ansicpg1251 без шрифту, \\uc0 і \\uc2', () => {
  const rtf = `{\\rtf1\\ansi\\ansicpg1251\\deff0{\\fonttbl{\\f0 Arial;}}\\pard ${CP1251_PUNKT}\\par {\\uc0\\u1055\\u1091}{\\uc2\\u1090\\'3f\\'3f}\\par}`;
  assert.equal(rtfToText(rtf).text, 'Пункт\nПут');
});

test('rtf: таблиця «як із Word» — клітинки через табуляцію, абзаци клітинки окремими рядками, номер списку без табуляції', () => {
  const row = (...cells) =>
    `\\trowd\\cellx4000\\cellx8000 ${cells.map((paras) => `\\pard\\intbl ${paras.map((p) => u(p)).join('\\par ')}\\cell `).join('')}{\\trowd\\cellx4000\\cellx8000\\row }\n`;
  const rtf =
    HEAD +
    `\\pard ${u('ПОРІВНЯЛЬНА ТАБЛИЦЯ')}\\par\n` +
    row([`Зміст положення акта законодавства`], ['Зміст відповідного положення проєкту акта']) +
    row(['1. Перший абзац.', '2. Другий абзац.'], ['1. Перший абзац (нова).', '', '2. Другий.']) +
    `\\trowd\\cellx4000\\cellx8000 \\pard\\intbl\\cell \\pard\\intbl {\\listtext\\pard\\plain\\f0 1)\\tab}${u('лише справа')}\\cell {\\trowd\\row }\n` +
    `\\pard ${u('Після таблиці')}\\par\n` +
    row(['a'], ['b']) +
    '}';
  const r = rtfToText(rtf);
  assert.equal(r.tables, 2);
  assert.deepEqual(r.text.split('\n'), [
    'ПОРІВНЯЛЬНА ТАБЛИЦЯ',
    'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
    '1. Перший абзац.',
    '2. Другий абзац.\t1. Перший абзац (нова).',
    '',
    '2. Другий.',
    '\t1) лише справа',
    'Після таблиці',
    'a\tb',
  ]);
});

test('rtf: вкладена таблиця й не RTF', () => {
  const rtf = `{\\rtf1\\ansi\\trowd\\cellx8000 \\pard\\intbl zovni\\par x\\nestcell y\\nestcell\\nestrow\\cell \\pard\\intbl sprava\\cell \\row}`;
  // Після вкладеної таблиці клітинка закінчується порожнім абзацом (як у Word).
  assert.equal(rtfToText(rtf).text, 'zovni\nx\ty\n\tsprava');
  assert.throws(() => rtfToText('просто текст'), /не схожий на \.rtf/);
});

test('rtf: вкладена таблиця так, як її пише Word (\\nestrow у nesttableprops, запасний текст \\nonesttables)', () => {
  const nestRow = (a, b) =>
    `\\pard\\intbl\\itap2 ${a}\\nestcell{\\nonesttables \\par }${b}\\nestcell{\\nonesttables \\par }` +
    `\\pard\\intbl\\itap2 {{\\*\\nesttableprops\\trowd\\cellx2000\\cellx4000\\nestrow}{\\nonesttables \\par }}`;
  const rtf = `{\\rtf1\\ansi\\trowd\\cellx8000 ${nestRow('h1', 'h2')}${nestRow('1', '2')}\\pard\\intbl\\itap1 \\cell \\pard\\intbl right\\cell {\\trowd\\cellx8000\\row }}`;
  assert.equal(rtfToText(rtf).text, 'h1\th2\n1\t2\n\tright');
});

test('rtf: байти 0x80–0x9F у шрифті cp1252 — лапки, «…», тире (а не керівні символи latin1)', () => {
  const rtf = "{\\rtf1\\ansi\\ansicpg1251\\deff0{\\fonttbl{\\f0\\fcharset0 Times;}{\\f1\\fcharset204 Times Cyr;}}\\pard\\f0 \\'93x\\'94 \\'85 \\'96 {\\f1 \\'cf}\\par}";
  assert.equal(rtfToText(rtf).text, '“x” … – П');
});
