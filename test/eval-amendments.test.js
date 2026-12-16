// Читач .docx (src/docx.js) і допоміжні функції офлайн-оцінювання (scripts/eval-amendments.mjs).
// .docx збираємо в тесті з вигаданого тексту.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { docxToText, parseDocumentXml, blocksText, readZipEntry } from '../src/docx.js';
import { CacheOnlyClient, compareStatuses, leftColumnDiffs, parseExpected, statusGroup } from '../scripts/eval-amendments.mjs';
import { loadConfig } from '../src/config.js';
import { IndexStore } from '../src/index-store.js';
import { RadaClient } from '../src/rada-client.js';
import { startFakeRada } from './fake-rada.js';

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** Мінімальний ZIP: перший файл — без стиснення, решта — deflate. */
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  files.forEach(([name, text], i) => {
    const raw = Buffer.from(text, 'utf8');
    const method = i === 0 ? 0 : 8;
    const data = method ? zlib.deflateRawSync(raw) : raw;
    const nm = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(raw), 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc32(raw), 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nm.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, data);
    central.push(ch, nm);
    offset += lh.length + nm.length + data.length;
  });
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (inner, ppr = '') => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${inner}</w:p>`;
const r = (t, rpr = '') => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const cell = (...paras) => `<w:tc><w:tcPr><w:tcW w:w="4000"/></w:tcPr>${paras.join('')}</w:tc>`;
const doc = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`;

const SAMPLE = doc(
  [
    p(r('ПОРІВНЯЛЬНА ТАБЛИЦЯ'), '<w:jc w:val="center"/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>'),
    p(r('Пункт 2') + r('1', '<w:vertAlign w:val="superscript"/>') + r(' «Тест» &lt;a&gt; &#38; b')),
    p(r('нумерований'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
    p(`${r('видалене', '')}`.replace('<w:r>', '<w:del w:id="1"><w:r>').replace('</w:r>', '</w:r></w:del>') + r('залишене')),
    p(r('a') + '<w:r><w:tab/></w:r>' + r('b') + '<w:r><w:br/></w:r>' + r('c') + '<w:r><w:br w:type="page"/></w:r>' + r('d') + '<w:r><w:noBreakHyphen/></w:r>' + r('e')),
    '<w:tbl><w:tblPr/><w:tblGrid/>',
    `<w:tr>${cell(p(r('Зміст положення акта законодавства')))}${cell(p(r('Зміст відповідного положення проєкту акта')))}</w:tr>`,
    `<w:tr>${cell(p(r('1. Перший абзац.')), p(r('2. Другий абзац.')))}${cell(p(r('1. Перший абзац (нова).')), p(''), p(r('2. Другий.')))}</w:tr>`,
    `<w:tr>${cell('<w:p/>')}${cell(p(r('лише справа')))}</w:tr>`,
    '</w:tbl>',
    p(r('Після таблиці')),
  ].join(''),
);

let tmp;
let fake;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-eval-'));
  fake = await startFakeRada();
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('docx: абзаци, таблиця «як із Word», надрядкові цифри злито, нумерацію лише пораховано', () => {
  const buf = zip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', SAMPLE]]);
  assert.equal(readZipEntry(buf, 'word/document.xml').toString('utf8'), SAMPLE);
  assert.equal(readZipEntry(buf, 'word/missing.xml'), null);
  const r = docxToText(buf);
  assert.equal(r.tables, 1);
  assert.equal(r.numbered, 1);
  assert.deepEqual(r.text.split('\n'), [
    'ПОРІВНЯЛЬНА ТАБЛИЦЯ', // позиції табуляції з w:pPr — не текст
    'Пункт 21 «Тест» <a> & b',
    'нумерований',
    'залишене', // видалене в режимі правок не вставляється
    'a\tb',
    'cd-e', // розрив сторінки не дає нового рядка
    'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
    '1. Перший абзац.',
    '2. Другий абзац.\t1. Перший абзац (нова).',
    '',
    '2. Другий.',
    '\tлише справа',
    'Після таблиці',
  ]);
});

test('docx: вкладена таблиця й порожній документ', () => {
  const nested = doc(`<w:tbl><w:tr>${cell(p(r('зовні')), `<w:tbl><w:tr>${cell(p(r('x')))}${cell(p(r('y')))}</w:tr></w:tbl>`)}${cell(p(r('справа')))}</w:tr></w:tbl>`);
  assert.equal(blocksText(parseDocumentXml(nested).blocks), 'зовні\nx\ty\tсправа');
  assert.equal(blocksText(parseDocumentXml(doc('')).blocks), '');
  assert.throws(() => docxToText(Buffer.from('не zip')), /не схожий на \.docx/);
  assert.throws(() => docxToText(zip([['word/other.xml', '<x/>']])), /немає word\/document\.xml/);
});

test('expected: розбір формату і звірка статусів', () => {
  const exp = parseExpected(['# коментар', '', 'так р.7', 'помилка пункт 3 доповнити', 'numbering р.9', 'вручну у додатку 1', 'так р.8', 'так р.8', 'щось р.1', 'розбіжність Державної електронної'].join('\n'));
  assert.equal(exp.statuses.length, 6);
  assert.deepEqual(exp.diffs, ['Державної електронної']);
  assert.equal(exp.bad.length, 1);
  assert.deepEqual(exp.statuses[0], { want: { group: 'ok' }, line: 7, fragment: null, src: 'так р.7' });
  assert.deepEqual(exp.statuses[2].want, { code: 'numbering' });

  const items = [
    { n: 1, line: 7, raw: 'пункт 8 викласти в такій редакції:', status: 'ok' },
    { n: 2, line: 9, raw: 'Пункт 3 доповнити абзацом такого змісту:', status: 'numbering' },
    { n: 3, line: 8, raw: 'в абзаці четвертому після слів', status: 'ok' },
    { n: 4, line: 8, raw: 'в абзаці четвертому після слів', status: 'offline' },
  ];
  const c = compareStatuses(items, exp.statuses);
  // так р.7 → n1; «помилка пункт 3 доповнити» → n2 (numbering — це група «помилка»); перше «так р.8» → n3.
  assert.equal(c.compared, 3);
  assert.equal(c.same, 3);
  assert.equal(c.mismatches.length, 0);
  // «numbering р.9» — n2 уже зіставлено → не знайдено; «вручну у додатку 1» — немає; друге «так р.8» — n4, немає в кеші
  assert.deepEqual(c.missing.map((e) => e.src), ['numbering р.9', 'вручну у додатку 1']);
  assert.deepEqual(c.skipped.map((s) => s.item.n), [4]);
  assert.equal(statusGroup('many_words'), 'error');
  assert.equal(statusGroup('unsupported'), 'manual');
});

test('expected: невідповідність статусу показується', () => {
  const c = compareStatuses([{ n: 1, line: 3, raw: 'x', status: 'check_element' }], parseExpected('так р.3').statuses);
  assert.equal(c.compared, 1);
  assert.equal(c.same, 0);
  assert.equal(c.mismatches[0].item.n, 1);
});

test('розбіжності в колонці «Зміст положення акта законодавства»', () => {
  const tv = {
    blocks: [
      {
        nreg: '1-2020-п',
        items: [
          { line: 1, side: 'left', status: 'differs', against: 'before', text: 'a' },
          { line: 2, side: 'right', status: 'differs', against: 'after', text: 'b' },
          { line: 3, side: 'unknown', status: 'differs', against: 'before', text: 'c' },
          { line: 4, side: 'unknown', status: 'differs', against: 'after', text: 'd' },
          { line: 5, side: 'left', status: 'not_found', against: 'before', text: 'e' },
        ],
      },
    ],
  };
  assert.deepEqual(leftColumnDiffs(tv).map((x) => x.line), [1, 3]);
  assert.deepEqual(leftColumnDiffs(null), []);
});

test('CacheOnlyClient не робить жодного запиту: застаріла картка з кешу, тексту немає — «немає в кеші»', async () => {
  const cfg = loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'c-')) });
  const online = new RadaClient(cfg);
  await online.getCard('1315-18');
  for (const f of fs.readdirSync(path.join(cfg.cacheDir, 'cards'))) {
    const old = new Date(Date.now() - 365 * 86400000);
    fs.utimesSync(path.join(cfg.cacheDir, 'cards', f), old, old);
  }
  const before = fake.requests.length;
  const client = new CacheOnlyClient(cfg);
  const card = await client.getCard('1315-18');
  assert.equal(card.nazva, 'Про стандартизацію');
  await assert.rejects(() => client.getText('1315-18'), (err) => err.kind === 'offline' && /немає в кеші/.test(err.message));
  await assert.rejects(() => client.getCard('254к/96-вр'), (err) => err.kind === 'offline');
  assert.equal(await client.getDicts(), null); // довідників у кеші немає — без запиту
  assert.equal(fake.requests.length, before);
  assert.ok(client.misses.length >= 2);
});

test('--json: статус кожної інструкції і кожного посилання одним JSON; чого немає в кеші — offline, збій однієї справи не зупиняє решту', async () => {
  const vars = { RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'j-')) };
  const online = new RadaClient(loadConfig(vars));
  await new IndexStore(online, online.cfg).ensure();
  await online.getDicts();
  await online.getCard('1315-18');
  await online.getText('1315-18', '20250828');
  const before = fake.requests.length;
  const dir = fs.mkdtempSync(path.join(tmp, 'cases-'));
  const law = 'Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»';
  fs.writeFileSync(path.join(dir, 'a.txt'), `У ${law.replace('Закону', 'Законі')}:\n1) частину другу статті 23 викласти в такій редакції:\n«2. Друга частина тестової статті зі змінами.».\n`);
  fs.writeFileSync(path.join(dir, 'r.txt'), `Згідно з частиною другою статті 23, статтею 999 ${law} і статтею 1 Конституції України.\n`);
  fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify({
    amendments: [{ id: 'one', date: '20251001', changes: ['a.txt'] }, { id: 'lost', date: '20251001', changes: ['немає.txt'] }],
    references: [{ id: 'two', date: '20251001', file: 'r.txt' }],
  }));
  const run = (script, ...args) => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL(`../scripts/${script}`, import.meta.url)), '--json', ...args], { encoding: 'utf8', env: { ...process.env, ...vars } });
    return { code: r.status, err: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  };
  const a = run('eval-amendments.mjs', '--cases', path.join(dir, 'list.json')).json;
  assert.equal(a.tool, 'check_amendments');
  assert.deepEqual(a.cases.map((c) => c.id), ['one', 'lost']);
  const [it] = a.cases[0].items;
  assert.deepEqual([a.cases[0].items.length, it.status, it.nreg, it.op, it.edition], [1, 'ok', '1315-18', 'restate', '20250828']);
  assert.match(it.hash, /^[0-9a-f]{12}$/);
  assert.match(a.cases[1].error, /ENOENT/);

  const r = run('eval-references.mjs', '--cases', path.join(dir, 'list.json')).json;
  assert.deepEqual(r.cases[0].items.map((x) => [x.nreg, x.state]), [['1315-18', 'found'], ['1315-18', 'missing'], ['254к/96-вр', 'offline']]);

  assert.equal(run('eval-references.mjs').code, 1); // без списку справ
  const noIndex = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/eval-amendments.mjs', import.meta.url)), '--json', '--cases', path.join(dir, 'list.json')], { encoding: 'utf8', env: { ...process.env, RADA_CACHE_DIR: path.join(tmp, 'порожньо') } });
  assert.equal(noIndex.status, 2);
  assert.match(noIndex.stderr, /Немає локального переліку документів/);
  assert.equal(fake.requests.length, before);
});
