// check_references (етап 0.2б): розпізнавання згадок, визначення nreg, перевірка елементів, обмеження часу.
// Без мережі: перелік документів — test/fake-rada.js (коди видів і видавців як у справжніх довідниках),
// тексти — справжні з test/fixtures і тестовий текст закону 1315-18.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore, foldNum, parseDocLine, parseOrgans, titleKey } from '../src/index-store.js';
import { elementsBefore, findReferences, normalizeInput, parseUaDate, readQuoted } from '../src/references.js';
import { checkReferences, editionAt, reportText, reportView, resolveAll, resolveMention, sameNum } from '../src/check-references.js';
import { RadaError } from '../src/rada-client.js';
import { CARD_1315, DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TEXT_1315_CURRENT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function makeIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-ref-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(DOC_TXT));
  return idx;
}
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };
const CODES = [
  { nreg: '435-15', title: 'Цивільний кодекс України', status: 5 },
  { nreg: '8073-10', title: 'Кодекс України про адміністративні правопорушення', status: 5 },
  { nreg: '254к/96-вр', title: 'Конституція України', status: 5 },
  { nreg: '2341-14', title: 'Кримінальний кодекс України', status: 5 },
  { nreg: '4651-17', title: 'Кримінальний процесуальний кодекс України', status: 5 },
];
const one = (text, opts) => findReferences(text, { codes: CODES, ...opts }).mentions;

// ─── Перелік документів ────────────────────────────────────────────────────

test('поле видавців doc.txt: «коди:дати:номери» з кількома видавцями', () => {
  assert.deepEqual(parseOrgans('1:20140605:1315-VII'), [{ org: 1, date: '20140605', num: '1315-VII' }]);
  // спільний наказ: одна дата й один номер на двох видавців
  assert.deepEqual(parseOrgans('130|1206:20251118:448/1522'), [
    { org: 130, date: '20251118', num: '448/1522' },
    { org: 1206, date: '20251118', num: '448/1522' },
  ]);
  // договір: у кожного видавця своя дата й номер
  assert.deepEqual(parseOrgans('2|329:20260819|20260723:6138/916|G1/1342'), [
    { org: 2, date: '20260819', num: '6138/916' },
    { org: 329, date: '20260723', num: 'G1/1342' },
  ]);
  assert.deepEqual(parseOrgans('70:20261124:'), [{ org: 70, date: '20261124', num: '' }]);
  const d = parseDocLine('550485\tz1736-25\tПро затвердження Порядку\t5\t9|25\t60|1361:20251120:3179/5/601\t60:20251124:1736/45142\t1\t20251120');
  assert.equal(d.organs.length, 2);
  assert.equal(d.organs[1].num, '3179/5/601');
  assert.equal(d.minjust, '60:20251124:1736/45142');
});

test('номери й назви для порівняння: латиниця/кирилиця, лапки, тире', () => {
  assert.equal(foldNum('1315-VII'), foldNum('1315-VІІ')); // кирилична «І»
  assert.equal(foldNum('4196-IX'), foldNum('4196-ІХ'));
  assert.equal(foldNum('1163-р'), foldNum('1163-p'));
  assert.notEqual(foldNum('1315-VII'), foldNum('1315-VIII'));
  assert.equal(titleKey('Про «Державний» бюджет — 2025'), titleKey('Про "Державний" бюджет - 2025.'));
  assert.ok(sameNum('493/92', '493'));
  assert.ok(sameNum('156/92-рп', '156'));
  assert.ok(!sameNum('1493/92', '493'));
  assert.ok(!sameNum('493/92', '493/93'));
});

// ─── Розпізнавання ─────────────────────────────────────────────────────────

test('дати: цифрами й словами', () => {
  assert.equal(parseUaDate('05.06.2014'), '20140605');
  assert.equal(parseUaDate('5 червня 2014 року'), '20140605');
  assert.equal(parseUaDate('11 грудня 1996 р.'), '19961211');
  assert.equal(parseUaDate('32.01.2020'), null);
});

test('назва в лапках: вкладені «„“», прямі "…" з вкладеними', () => {
  assert.equal(readQuoted('«Про внесення змін до Закону України „Про стандартизацію“» (ВВР)', 0).title, 'Про внесення змін до Закону України „Про стандартизацію“');
  assert.equal(readQuoted('"Про внесення змін до Закону України "Про стандартизацію"" та', 0).title, 'Про внесення змін до Закону України "Про стандартизацію"');
  assert.equal(readQuoted('“Про доступ до публічної інформації”.', 0).title, 'Про доступ до публічної інформації');
});

test('закон: вид у відмінках, дата, номер, назва; елемент перед назвою', () => {
  const [m] = one('Відповідно до пункту 3 частини першої статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» встановлено.');
  assert.equal(m.kind, 'law');
  assert.equal(m.date, '20140605');
  assert.equal(m.num, '1315-VII');
  assert.equal(m.title, 'Про стандартизацію');
  assert.deepEqual(m.elements, ['пункту 3 частини першої статті 23']);
  assert.match(m.raw, /^пункту 3 частини першої статті 23 Закону України/);
  assert.equal(m.line, 1);
  // номер перед датою, «Законом», дата словами
  const [n] = one('Законом України № 1315-VII від 5 червня 2014 року');
  assert.equal(n.date, '20140605');
  assert.equal(n.num, '1315-VII');
});

test('параграф «§» перед назвою затвердженого документа: «пункту 5 § 33 Регламенту …, затвердженого постановою»', () => {
  const tail = 'Регламенту Кабінету Міністрів України, затвердженого постановою Кабінету Міністрів України від 18 липня 2007 р. № 950';
  const [m] = one(`Відповідно до пункту 5 § 33 ${tail}, погоджено.`);
  assert.equal(m.num, '950');
  assert.deepEqual(m.elements, ['пункту 5 параграфа 33 Регламенту']);
  assert.match(m.elementsRaw, /^пункту 5 § 33 Регламенту/);
  assert.deepEqual(one(`Згідно з абзацом другим пункту 3 §37 ${tail}.`)[0].elements, ['абзацом другим пункту 3 параграфа 37 Регламенту']);
  assert.deepEqual(one(`Відповідно до § 33 ${tail}.`)[0].elements, ['параграфа 33 Регламенту']);
});

test('переліки й діапазони елементів, скорочення, розділ із назвою в лапках, кириличні римські цифри', () => {
  assert.deepEqual(one('статей 5 і 7 Закону України «Про доступ до публічної інформації»')[0].elements, ['статті 5', 'статті 7']);
  assert.deepEqual(one('частин першої та другої статті 9 Закону України «Про X»')[0].elements, ['частин першої статті 9', 'частин другої статті 9']);
  assert.deepEqual(one('статтями 5–7 Закону України «Про X»')[0].elements, ['статтями 5', 'статтями 6', 'статтями 7']);
  assert.deepEqual(one('ст. 23 Закону України «Про X»')[0].elements, ['статті 23']);
  assert.deepEqual(one('пункт 4 розділу VI «Прикінцеві положення» Закону України «Про X»')[0].elements, ['пункт 4 розділу VI']);
  assert.deepEqual(one('пункт 4 розділу ІІ Закону України «Про X»')[0].elements, ['пункт 4 розділу II']);
  assert.deepEqual(one('підпункту «а» пункту 2 Закону України «Про X»')[0].elements, ['підпункту «а» пункту 2']);
  assert.deepEqual(one('абзацу двадцять першого статті 1 Закону України «Про X»')[0].elements, ['абзацу двадцять першого статті 1']);
  // елемент без номера не перевіряємо
  assert.deepEqual(one('статті Закону України «Про X»')[0].elements, []);
});

test('переліки ланцюжків: кожен елемент окремо; спільне — лише те, що стоїть над обома', () => {
  const el = (t) => one(`${t} Закону України «Про X»`)[0].elements;
  assert.deepEqual(el('статті 5 та статті 7'), ['статті 5', 'статті 7']);
  assert.deepEqual(el('пункту 3 частини першої статті 5 та статті 7'), ['пункту 3 частини першої статті 5', 'статті 7']);
  assert.deepEqual(el('пунктом 2, підпунктом 3 пункту 4 статті 5'), ['пунктом 2 статті 5', 'підпунктом 3 пункту 4 статті 5']);
  assert.deepEqual(el('пункту 3 та частини другої статті 23'), ['пункту 3 статті 23', 'частини другої статті 23']);
  assert.deepEqual(el('абзацу другого пункту 3 та пункту 5 статті 9'), ['абзацу другого пункту 3 статті 9', 'пункту 5 статті 9']);
  // Розділ не над пунктом 2, а поруч — нічого не переносимо.
  assert.deepEqual(el('пункту 2 та розділу II'), ['пункту 2', 'розділу II']);
  // Спільне — з наступного ланцюжка, а не з останнього: підпункт 1 — пункту 4, а не 9.
  assert.deepEqual(el('підпункті 1, абзаці другому підпункту 2 пункту 4 та абзаці шостому пункту 9'),
    ['підпункті 1 пункту 4', 'абзаці другому підпункту 2 пункту 4', 'абзаці шостому пункту 9']);
  assert.deepEqual(el('пунктів 2, 3 частини першої, пункту 1 частини третьої, частини п’ятої статті 23'),
    ['пунктів 2 частини першої статті 23', 'пунктів 3 частини першої статті 23', 'пункту 1 частини третьої статті 23', 'частини п’ятої статті 23']);
  // У множині дефіс між зростаючими числами — діапазон; в однині чи між спадними — надрядковий номер.
  assert.deepEqual(el('пунктами 1-3 частини другої статті 3'), ['пунктами 1 частини другої статті 3', 'пунктами 2 частини другої статті 3', 'пунктами 3 частини другої статті 3']);
  assert.deepEqual(el('статтею 10-1'), ['статтею 10-1']);
  assert.deepEqual(el('статей 41-1 і 41-2'), ['статті 41-1', 'статті 41-2']);
  assert.deepEqual(el('статей 5-7'), ['статті 5', 'статті 6', 'статті 7']);
  assert.deepEqual(el('пунктах 3, 6, 8-10 статті 2'), ['пунктах 3 статті 2', 'пунктах 6 статті 2', 'пунктах 8 статті 2', 'пунктах 9 статті 2', 'пунктах 10 статті 2']);
  // Кілька номерів із дефісом чи тире поруч — надрядкові номери, не діапазони.
  assert.deepEqual(el('пунктами 1-1 і 1-2 статті 5'), ['пунктами 1-1 статті 5', 'пунктами 1-2 статті 5']);
  assert.deepEqual(el('пунктами 1-1 – 1-5 статті 5'), ['пунктами 1-1 статті 5', 'пунктами 1-5 статті 5']);
  assert.deepEqual(el('пунктами 2-1, 2-3 статті 5'), ['пунктами 2-1 статті 5', 'пунктами 2-3 статті 5']);
  assert.deepEqual(el('пунктами 5-6, 5-7 статті 5'), ['пунктами 5-6 статті 5', 'пунктами 5-7 статті 5']);
  // Кілька діапазонів за зростанням — діапазони.
  assert.deepEqual(el('підпунктами 1-2, 4, 9-11 пункту 4'), ['підпунктами 1 пункту 4', 'підпунктами 2 пункту 4', 'підпунктами 4 пункту 4', 'підпунктами 9 пункту 4', 'підпунктами 10 пункту 4', 'підпунктами 11 пункту 4']);
  assert.deepEqual(el('пунктами 7-9, 47-48'), ['пунктами 7', 'пунктами 8', 'пунктами 9', 'пунктами 47', 'пунктами 48']);
  // Понад 20 елементів — перевіряємо перші 20 і кажемо, скільки лишилося.
  const [big] = one('пунктами 1-25 статті 3 Закону України «Про X»');
  assert.deepEqual([big.elements.length, big.elements[19], big.elementsMore], [20, 'пунктами 20 статті 3', 5]);
  assert.equal(one('пунктами 1-5 статті 3 Закону України «Про X»')[0].elementsMore, undefined);
  // Перевірка наслідків змін нічого не показує поелементно — бере перелік цілком.
  const all = findReferences('пунктами 1-25 статті 3 Закону України «Про X»', { elementLimit: Infinity }).mentions[0];
  assert.deepEqual([all.elements.length, all.elements[24], all.elementsMore], [25, 'пунктами 25 статті 3', undefined]);
  // Порядкові слова без коми — перелік, як і раніше.
  assert.deepEqual(el('частин першої другої статті 9'), ['частин першої статті 9', 'частин другої статті 9']);
  // Кома при номері — роздільник переліку.
  assert.deepEqual(el('статей 5, 7 і 9'), ['статті 5', 'статті 7', 'статті 9']);
  const tail = 'Регламенту Кабінету Міністрів України, затвердженого постановою Кабінету Міністрів України від 18 липня 2007 р. № 950';
  assert.deepEqual(one(`Згідно з § 33, § 37 ${tail}.`)[0].elements, ['параграфа 33 Регламенту', 'параграфа 37 Регламенту']);
  assert.deepEqual(one(`Згідно з пунктами 2, 3 § 34 ${tail}.`)[0].elements, ['пунктами 2 параграфа 34 Регламенту', 'пунктами 3 параграфа 34 Регламенту']);
  assert.equal(one(`Згідно з § 33, § 37 ${tail}.`)[0].elementsUncertain, undefined);
});

test('два номери поспіль без сполучника («пункту 3 1») — розірваний надрядковий номер: елемент не перевіряємо', () => {
  const tail = 'Регламенту Кабінету Міністрів України, затвердженого постановою Кабінету Міністрів України від 18 липня 2007 р. № 950';
  const [m] = one(`Відповідно до пункту 3 1 § 33 ${tail}.`);
  assert.deepEqual(m.elements, ['пункту 3 1 параграфа 33 Регламенту']);
  assert.equal(m.elementsUncertain, 'у номері «3 1» між числами лише пробіл — можливо, це 3¹ (надрядковий номер, розірваний у PDF) або 3 і 1 — звірте вручну');
  const [a] = one('пункту 3 1 статті 5 Закону України «Про X»');
  assert.deepEqual([a.elements, Boolean(a.elementsUncertain)], [['пункту 3 1 статті 5'], true]);
  // Порядкове слово і число поспіль — теж розірваний номер.
  const [b] = one('частині першій 1 статті 52 Закону України «Про X»');
  assert.equal(b.elementsUncertain, '«першій 1» — два номери поспіль без коми чи «і», можливо, розірваний у PDF надрядковий номер — звірте вручну');
  // Надрядковий номер, записаний як слід, — звичайна перевірка.
  assert.equal(one(`пункту 3¹ § 33 ${tail}`)[0].elementsUncertain, undefined);
  assert.equal(one('пункту 3-1 статті 5 Закону України «Про X»')[0].elementsUncertain, undefined);
});

test('кодекси й Конституція — за назвою в будь-якому відмінку; найдовша назва перемагає', () => {
  const ms = one('статтею 14¹ Кодексу України про адміністративні правопорушення, частиною другою статті 3 Цивільного кодексу України, статтею 19 Конституції України, статті 263 Кримінального процесуального кодексу України');
  assert.deepEqual(ms.map((m) => [m.kind, m.codeCandidates[0], m.elements[0]]), [
    ['code', '8073-10', 'статтею 14¹'],
    ['code', '435-15', 'частиною другою статті 3'],
    ['constitution', '254к/96-вр', 'статтею 19'],
    ['code', '4651-17', 'статті 263'],
  ]);
  // слова мають іти підряд
  assert.equal(one('кримінальний процес за кодексом України').length, 0);
});

test('постанова КМУ з Порядком, указ, розпорядження, наказ із реєстрацією в Мін\'юсті, спільний наказ', () => {
  const [p] = one('Пунктом 14 Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, встановлено.');
  assert.equal(p.kind, 'resolution');
  assert.equal(p.issuer, 'Кабінету Міністрів України');
  assert.deepEqual([p.date, p.num], ['20010423', '376']);
  assert.deepEqual(p.elements, ['пунктом 14 Порядку']);
  const [u, r] = one('Указом Президента України від 3 жовтня 1992 р. № 493 та розпорядженням Кабінету Міністрів України від 31.12.2024 № 1351-р');
  assert.deepEqual([u.kind, u.issuer, u.num], ['decree', 'Президента України', '493']);
  assert.deepEqual([r.kind, r.num], ['kmu_order', '1351-р']);
  const [o] = one('наказ Міністерства освіти і науки України від 23.06.2025 № 899 «Про внесення змін», зареєстрований у Міністерстві юстиції України 25 червня 2025 р. за № 982/44388');
  assert.equal(o.issuer, 'Міністерства освіти і науки України');
  assert.deepEqual(o.minjust, { date: '20250625', num: '982/44388' });
  const [j] = one("наказом Міністерства юстиції України, Міністерства охорони здоров'я від 20.11.2025 № 3179/5/601");
  assert.equal(j.issuer, "Міністерства юстиції України Міністерства охорони здоров'я");
  assert.equal(j.num, '3179/5/601');
});

test('посилання на сам документ, «зазначений», акти ЄС, кілька назв, загальні слова', () => {
  const r = findReferences(
    'Статтею 5 цього Закону. Абзац другий пункту 4 зазначеної постанови. Регламент (ЄС) 2016/679 Європейського Парламенту та Ради; Директива 2002/58/ЄС. ' +
      'Законів України «Про Кабінет Міністрів України» та «Про центральні органи виконавчої влади». Відповідно до закону. Закон Республіки Польща від 01.01.2020 № 5. ' +
      'рішенням Кабінету Міністрів України від 01.02.2024 № 5 щодо Регламенту (ЄС) № 910/2014.',
    { codes: CODES },
  );
  assert.equal(r.selfRefs.length, 1);
  assert.deepEqual(r.euActs.map((e) => e.raw), ['Регламент (ЄС) 2016/679', 'Директива 2002/58/ЄС', 'Регламенту (ЄС) № 910/2014']);
  const kinds = r.mentions.map((m) => [m.kind, m.anaphor, m.title, m.num]);
  assert.deepEqual(kinds, [
    ['resolution', true, null, null],
    ['law', false, 'Про Кабінет Міністрів України', null],
    ['law', false, 'Про центральні органи виконавчої влади', null],
    ['decision', false, null, '5'],
  ]);
  assert.deepEqual(r.mentions[0].elements, ['абзац другий пункту 4']);
});

test('елемент шукається лише в межах речення', () => {
  const t = 'Стаття 5. Закону України «Про X»';
  assert.deepEqual(elementsBefore(t, t.indexOf('Закону')).refs, []);
});

test('справжні тексти з бази: постанова КМУ 376-2001-п і закон 1315-18', () => {
  const r = findReferences(fixture('376-2001-p.ed20251011.txt'), { codes: CODES });
  const byNum = (n) => r.mentions.find((m) => m.num === n);
  assert.equal(byNum('1504').title, 'Про запровадження Єдиного державного реєстру нормативних актів та здійснення правової інформатизації України');
  assert.deepEqual([byNum('493').kind, byNum('493').date], ['decree', '19921003']);
  assert.deepEqual([byNum('731').kind, byNum('731').date], ['resolution', '19921228']);
  assert.ok(r.mentions.some((m) => m.kind === 'law' && m.title === 'Про доступ до публічної інформації'));
  const law = findReferences(fixture('1315-18.ed20250828.txt'), { codes: CODES });
  const consumers = law.mentions.find((m) => m.title === 'Про захист прав споживачів');
  assert.deepEqual(consumers.elements, ['абзац четвертий частини першої статті 15']);
  assert.ok(law.selfRefs.length >= 10, '«цього Закону» не є згадкою іншого акта');
});

// ─── Визначення nreg ───────────────────────────────────────────────────────

test('nreg за реквізитами, назвою, номером; розбіжності реквізитів; неоднозначність', () => {
  const idx = makeIndex();
  const res = (text) => {
    const [m] = findReferences(text, { codes: idx.codes() }).mentions;
    return resolveMention(m, idx, DICTS);
  };
  let r = res('Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»');
  assert.deepEqual([r.state, r.doc.nreg, r.via, r.issues], ['found', '1315-18', 'requisites', []]);
  r = res('Закону України від 05.06.2015 № 1315-VII «Про стандартизацію»');
  assert.equal(r.doc.nreg, '1315-18');
  assert.deepEqual(r.issues, ['реквізити не збігаються: у тексті від 05.06.2015 № 1315-VII, у базі від 05.06.2014 № 1315-VII']);
  r = res('Закону України «Про доступ до публічної інформації»');
  assert.deepEqual([r.doc.nreg, r.via], ['2939-17', 'title']);
  // Чинний закон з цією назвою — перевага перед тим, що втратив чинність, лише за точного збігу назви.
  r = res('Закону України «Про публічні закупівлі»');
  assert.equal(r.state, 'ambiguous');
  assert.deepEqual(r.candidates.map((d) => d.nreg).sort(), ['4888-20', '922-19']);
  r = res('Закону України від 25.12.2015 № 922-VIII «Про публічні закупівлі»');
  assert.equal(r.doc.nreg, '922-19');
  r = res('Указом Президента України від 3 жовтня 1992 р. № 493');
  assert.deepEqual([r.doc.nreg, r.issues], ['493/92', []]);
  r = res('наказ Міністерства освіти і науки України від 23.06.2025 № 899, зареєстрований у Міністерстві юстиції України 25 червня 2025 р. за № 982/44388');
  assert.deepEqual([r.doc.nreg, r.via], ['z0982-25', 'minjust']);
  r = res('наказ Міністерства освіти і науки України від 23.06.2025 № 899, зареєстрований у Міністерстві юстиції України 25 червня 2025 р. за № 982/44389');
  assert.equal(r.doc.nreg, 'z0982-25');
  assert.match(r.issues[0], /реєстрація в Мін'юсті не збігається: у тексті від 25\.06\.2025 № 982\/44389, у базі від 25\.06\.2025 № 982\/44388/);
  r = res("наказом Міністерства юстиції України, Міністерства охорони здоров'я від 20.11.2025 № 3179/5/601");
  assert.equal(r.doc.nreg, 'z1736-25');
  r = res('статтею 14¹ Кодексу України про адміністративні правопорушення');
  assert.deepEqual([r.doc.nreg, r.via], ['8073-10', 'name']);
  r = res('Цивільного кодексу України');
  assert.equal(r.doc.nreg, '435-15', 'архівна копія «(редакції до …)» не є кандидатом');
  r = res('постанови Кабінету Міністрів України від 01.01.2020 № 9999');
  assert.equal(r.state, 'not_found');
  assert.match(r.reason, /за реквізитами \(від 01\.01\.2020 № 9999\) документ не знайдено/);
  // постанова з такими реквізитами є, а вид у тексті інший — знаходимо й кажемо про розбіжність
  r = res('розпорядженням Кабінету Міністрів України від 23.04.2001 № 376');
  assert.deepEqual([r.state, r.doc.nreg], ['found', '376-2001-п']);
  assert.equal(r.issues[0], 'вид акта не збігається: у тексті — розпорядження, у базі — постанова');
  // номер без скликання (у базі 1315-VII) і загублений дефіс (з PDF)
  r = res('Законом України від 05.06.2014 № 1315 «Про стандартизацію»');
  assert.deepEqual([r.doc.nreg, r.issues], ['1315-18', ['реквізити не збігаються: у тексті від 05.06.2014 № 1315, у базі від 05.06.2014 № 1315-VII']]);
  r = res('Законом України від 05.06.2014 № 1315VII');
  assert.equal(r.doc.nreg, '1315-18');
  // той самий номер в іншого видавця — не підставляємо
  r = res('постановою Міністерства освіти і науки України від 01.01.2019 № 1178');
  assert.equal(r.state, 'not_found');
  // той самий видавець, номер точний, а рік інший — знаходимо й кажемо про розбіжність
  r = res('постановою Кабінету Міністрів України від 01.01.2019 № 1178');
  assert.deepEqual([r.doc.nreg, r.issues], ['1178-2022-п', ['реквізити не збігаються: у тексті від 01.01.2019 № 1178, у базі від 18.10.2022 № 1178']]);
});

test('редакція на дату', () => {
  const eds = [{ date: '20140605' }, { date: '20200419' }, { date: '20250828' }, { date: '30000101' }];
  assert.equal(editionAt(eds, '20210101'), '20200419');
  assert.equal(editionAt(eds, '20250828'), '20250828');
  assert.equal(editionAt(eds, '29991231'), '20250828');
  assert.equal(editionAt(eds, '20100101'), null);
});

// ─── Перевірка: картки, елементи, обмеження часу ───────────────────────────

/** Клієнт порталу без мережі: картки й тексти з імітації; кожен «запит» до порталу просуває годинник. */
function stubClient({ clock, perRequestMs = 0, failOn = null, failErr = null, cached = new Set(), estimate = false } = {}) {
  const cards = { '1315-18': CARD_1315, ...Object.fromEntries(Object.entries(EXTRA_ACTS).map(([k, v]) => [k, v.card])) };
  const texts = { '1315-18@20250828': TEXT_1315_CURRENT };
  for (const [k, v] of Object.entries(EXTRA_ACTS)) for (const [ed, t] of Object.entries(v.texts)) texts[`${k}@${ed}`] = t;
  const requests = [];
  const hit = (what) => {
    if (failOn && what.startsWith(failOn)) throw failErr || new RadaError('daily_limit', 'Досягнуто добового ліміту запитів до порталу.');
    requests.push(what);
    if (clock) clock.t += perRequestMs;
  };
  return {
    requests,
    cfg: { checkBudgetMs: 40000 },
    peekCard: (n) => (cached.has(n) ? cards[n] : null),
    // Як RadaClient.estimateWaitMs: кожен запит — через паузу perRequestMs.
    ...(estimate ? { estimateWaitMs: (n) => n * perRequestMs } : {}),
    hasText: (n, ed) => cached.has(n) && Boolean(texts[`${n}@${ed}`]),
    async getCard(n) {
      if (!cached.has(n)) hit(`card ${n}`);
      if (!cards[n]) throw new RadaError('not_found', `Документ з кодом «${n}» не знайдено в базі.`);
      return cards[n];
    },
    async getText(n, ed) {
      if (!cached.has(n)) hit(`text ${n}@${ed}`);
      const t = texts[`${n}@${ed}`];
      if (!t) throw new RadaError('not_found', `немає тексту ${n}@${ed}`);
      return { text: t, edition: ed, card: cards[n] };
    },
  };
}

const PROJECT = [
  '1. Відповідно до частини першої статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» та статті 99 цього ж акта — частини другої статті 99 Закону України «Про стандартизацію».',
  '2. Пунктом 14 Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376.',
  '3. Згідно зі статтею 14¹ Кодексу України про адміністративні правопорушення і статтею 5 цього Закону.',
  '4. Закону України від 05.06.2014 № 1315-VII «Про стандартизацію продукції»; постанови Кабінету Міністрів України від 01.01.2020 № 9999; Директива 2002/58/ЄС.',
].join('\n');

test('перевірка: статус, назва, елементи, посилання на редакцію; звіт', async () => {
  const idx = makeIndex();
  const client = stubClient();
  const progress = [];
  const rep = await checkReferences({ text: PROJECT, client, index: idx, dicts: DICTS, budgetMs: 40000, onProgress: (d, t) => progress.push(`${d}/${t}`) });
  const v = reportView(rep);
  const find = (re) => v.items.find((x) => re.test(x.mention));
  const a = find(/^частини першої статті 23 Закону/);
  assert.equal(a.nreg, '1315-18');
  assert.equal(a.status, 'Чинний');
  assert.equal(a.requisites, 'збігаються');
  assert.equal(a.title, 'збігається');
  assert.equal(a.elements, 'частини першої статті 23: є');
  assert.match(a.edition, /^28\.08\.2025 https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828$/);
  const b = find(/^частини другої статті 99/);
  assert.equal(b.elements, 'частини другої статті 99: НЕМАЄ');
  assert.match(b.issues.join(), /елемент «частини другої статті 99» — у тексті немає: Стаття 99\. Наявні статті: 1, 2, 23, 23¹, 24\./);
  const p = find(/^Пунктом 14 Порядку/);
  assert.deepEqual([p.nreg, p.elements], ['376-2001-п', 'пунктом 14 Порядку: є']);
  const k = find(/^статтею 14¹ Кодексу/);
  assert.deepEqual([k.nreg, k.elements, k.requisites, k.title], ['8073-10', 'статтею 14¹: є', '—', '—']);
  const wrongTitle = find(/«Про стандартизацію продукції»/);
  assert.equal(wrongTitle.title, 'інша: «Про стандартизацію»');
  assert.deepEqual(v.unresolved.map((u) => u.mention), ['постанови Кабінету Міністрів України від 01.01.2020 № 9999']);
  assert.equal(v.selfRefs, 1);
  assert.equal(v.euActs.length, 1);
  assert.equal(v.skipped.length, 0);
  // 1315-18 має майбутню редакцію (воєнний стан) — окремий розділ звіту
  assert.equal(v.future[0].nreg, '1315-18');
  // по одному запиту на картку і текст кожного акта; повторні згадки — без нових запитів
  assert.deepEqual(client.requests.sort(), ['card 1315-18', 'card 376-2001-п', 'card 8073-10', 'text 1315-18@20250828', 'text 376-2001-п@20251011', 'text 8073-10@20261115']);
  assert.equal(progress.at(-1), '3/3');
  const text = reportText(v);
  assert.match(text, /\| № \| Згадка \(рядок\) \| nreg \| Статус \| Реквізити \| Назва \| Елемент \| Редакція \|/);
  assert.match(text, /Потребують уваги:\n• рядок 1 — частини другої статті 99/);
  assert.match(text, /Нерозпізнані згадки \(перевірте вручну\):\n• рядок 4 — постанови Кабінету Міністрів України від 01\.01\.2020 № 9999: за реквізитами/);
  assert.match(text, /Акти ЄС \(цей сервер їх не перевіряє\): Директива 2002\/58\/ЄС \(р\. 4\)/);
  assert.match(text, /Посилань на сам документ \(«цього Закону» тощо\): 1/);
});

test('перевірка: «пункт 5 § 33 Регламенту» — є саме в § 33; неіснуючий параграф — НЕМАЄ, а не пункт 5 Переліку', async () => {
  // Вигаданий текст за будовою 950-2007-п (test/fake-rada.js); рядок переліку документів — лише для цього тесту.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-ref-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(`${DOC_TXT}\r\n16\t950-2007-п\tПро затвердження Регламенту Кабінету Міністрів України\t5\t2\t2:20070718:950\t\t1\t20261208`));
  const tail = 'Регламенту Кабінету Міністрів України, затвердженого постановою Кабінету Міністрів України від 18 липня 2007 р. № 950';
  const text = [
    `1. Відповідно до пункту 5 § 33 ${tail}.`, `2. Згідно з пунктом 5 § 99 ${tail}.`, `3. Згідно з § 37 п. 3 ${tail}.`,
    `4. Згідно з § 33, § 37 ${tail}.`, `5. Відповідно до пункту 3 1 § 33 ${tail}.`, `6. Відповідно до пункту 1 § 32 глави 2 ${tail}.`,
  ].join('\n');
  const v = reportView(await checkReferences({ text, client: stubClient(), index: idx, dicts: DICTS, budgetMs: 40000 }));
  const find = (re) => v.items.find((x) => re.test(x.mention));
  assert.deepEqual([find(/^пункту 5 § 33/).nreg, find(/^пункту 5 § 33/).elements], ['950-2007-п', 'пункту 5 параграфа 33 Регламенту: є']);
  const bad = find(/^пунктом 5 § 99/);
  assert.equal(bad.elements, 'пунктом 5 параграфа 99 Регламенту: НЕМАЄ');
  assert.match(bad.issues.join(), /немає: Параграф 99\. Наявні параграфи: 1, 32, 33, 37, 37¹, 38\./);
  assert.equal(find(/^§ 37 п\. 3/).elements, 'параграфа 37 пункту 3 Регламенту: є');
  // Перелік параграфів — кожен окремо, а не один елемент «§ 33 § 37» (хибне «НЕМАЄ»).
  assert.equal(find(/^§ 33, § 37/).elements, 'параграфа 33 Регламенту: є; параграфа 37 Регламенту: є');
  // «пункту 3 1» (3¹ у PDF?) — не перевіряємо, щоб не показати «є» для пункту 3 чи пункту 1.
  const split = find(/^пункту 3 1 § 33/);
  assert.equal(split.elements, 'пункту 3 1 параграфа 33 Регламенту: не перевірено');
  assert.match(split.issues.join(), /елемент «пункту 3 1 параграфа 33 Регламенту» не перевірено: у номері «3 1» між числами лише пробіл — можливо, це 3¹/);
  assert.equal(find(/^пункту 1 § 32 глави 2/).elements, 'пункту 1 параграфа 32 глави 2 Регламенту: є');
});

test('обмеження часу: решта актів — у наступному виклику; акти з кешу не чекають', async () => {
  const idx = makeIndex();
  const clock = { t: 0 };
  const client = stubClient({ clock, perRequestMs: 15000 });
  const rep = await checkReferences({ text: PROJECT, client, index: idx, dicts: DICTS, budgetMs: 40000, now: () => clock.t });
  const v = reportView(rep);
  // 1-й акт: 2 запити (30 с), 2-й: ще 2 (60 с) — далі ліміт вичерпано
  assert.equal(v.checkedActs, 2);
  assert.equal(v.skipped.length, 1);
  const skippedNreg = v.skipped[0].nreg;
  const row = v.items.find((x) => x.nreg === skippedNreg);
  assert.match(row.status, /\(за переліком документів\)/);
  assert.match(row.elements, /не перевірено/);
  assert.match(reportText(v), /Викличте check_references ще раз з тим самим текстом/);
  // Наступний виклик: перевірене — з кешу (без часу), решта — у межах ліміту.
  const cached = new Set([...rep.acts.values()].filter((a) => a.summary).map((a) => a.nreg));
  const clock2 = { t: 0 };
  const client2 = stubClient({ clock: clock2, perRequestMs: 15000, cached });
  const v2 = reportView(await checkReferences({ text: PROJECT, client: client2, index: idx, dicts: DICTS, budgetMs: 40000, now: () => clock2.t }));
  assert.equal(v2.skipped.length, 0);
  assert.equal(v2.checkedActs, 3);
  assert.equal(client2.requests.length, 2);
});

test('обмеження часу: акт, що вже не встигне за бюджет, не починається (але перший акт виклику — завжди)', async () => {
  const idx = makeIndex();
  const clock = { t: 0 };
  const client = stubClient({ clock, perRequestMs: 15000, estimate: true });
  const v = reportView(await checkReferences({ text: PROJECT, client, index: idx, dicts: DICTS, budgetMs: 40000, now: () => clock.t }));
  // 1-й акт: картка й текст — 30 с. Кожному наступному теж треба 2 запити по 15 с — до 60 с, понад бюджет 40 с,
  // тому вони лишаються на наступний виклик (без оцінки очікування виклик тягнувся б до 60 с).
  assert.equal(v.checkedActs, 1);
  assert.equal(v.skipped.length, 2);
  assert.ok(clock.t <= 40000, `виклик тривав ${clock.t} мс — понад бюджет: ${client.requests.join(", ")}`);
  // Навіть якщо черга порталу довша за бюджет, один акт за виклик перевіряється — повтори просуваються.
  const clock2 = { t: 0 };
  const slow = stubClient({ clock: clock2, perRequestMs: 60000, estimate: true });
  const v2 = reportView(await checkReferences({ text: PROJECT, client: slow, index: idx, dicts: DICTS, budgetMs: 40000, now: () => clock2.t }));
  assert.equal(v2.checkedActs, 1);
});

test('реквізити, розірвані переходом рядка після «р.»: номер на новому рядку', () => {
  const [m] = one('Внести зміни до Положення, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р.\n№ 376, що додаються.');
  assert.deepEqual([m.kind, m.date, m.num], ['resolution', '20010423', '376']);
  const [n] = one('постановою Кабінету Міністрів України від 23 квітня 2001 р.\nN 376');
  assert.equal(n.num, '376');
  // Звичайний кінець речення після року лишається кінцем речення.
  const t = normalizeInput('Закон набрав чинності у 2013 р.\nНаступне речення.');
  assert.match(t, /2013 р\.\nНаступне/);
});

test('елементи іншого затвердженого документа («Змін, затверджених цією постановою») не чіпляються до наступного акта', () => {
  const [m] = one(
    'пункт 7 Змін, затверджених цією постановою, застосовується разом із змінами до додатка 1 до Положення, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376.',
  );
  assert.deepEqual([m.num, m.elements], ['376', []]);
  // Іменник «затвердження» в назві документа — не межа: пункт належить цьому Порядку.
  const [p] = one('Внести зміни до пункту 5 Порядку затвердження мінімально допустимих експортних цін, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376.');
  assert.deepEqual(p.elements, ['пункту 5 Порядку']);
  // Описка-повтор «затвердженому затвердженого» — теж не межа.
  const [q] = one('до пункту 2 Порядку видачі висновку, затвердженому затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376');
  assert.deepEqual(q.elements, ['пункту 2 Порядку']);
});

test('добовий ліміт: решту не запитуємо, кажемо прямо', async () => {
  const idx = makeIndex();
  const client = stubClient({ failOn: 'card 376' });
  const v = reportView(await checkReferences({ text: PROJECT, client, index: idx, dicts: DICTS, budgetMs: 40000 }));
  const row = v.items.find((x) => x.nreg === '376-2001-п');
  assert.match(row.issues.join(), /не вдалося перевірити: Досягнуто добового ліміту/);
  assert.match(row.elements, /не вдалося перевірити/);
  // акти після помилки ліміту не запитуються
  assert.ok(v.skipped.every((s) => /ліміт/.test(s.reason)));
});

test('квота ключа вичерпана: решту не запитуємо, кажемо прямо', async () => {
  const idx = makeIndex();
  const failErr = new RadaError('key_quota', 'Вичерпано вашу добову квоту звернень до порталу Ради (5).');
  const client = stubClient({ failOn: 'card 376', failErr });
  const v = reportView(await checkReferences({ text: PROJECT, client, index: idx, dicts: DICTS, budgetMs: 40000 }));
  const row = v.items.find((x) => x.nreg === '376-2001-п');
  assert.match(row.issues.join(), /не вдалося перевірити: Вичерпано вашу добову квоту/);
  assert.ok(v.skipped.length > 0, 'наступні акти пропущено, а не запитано');
  assert.ok(v.skipped.every((s) => /квоту/.test(s.reason)));
  assert.ok(!client.requests.some((r) => r.startsWith('card 8073')), 'після вичерпання квоти портал не запитується');
});

test('перевірка на дату: редакція, чинна на ту дату', async () => {
  const idx = makeIndex();
  const client = stubClient();
  const v = reportView(await checkReferences({ text: 'статті 1 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію»', date: '20210101', client, index: idx, dicts: DICTS }));
  const ed = editionAt(CARD_1315.eds.map((e) => ({ date: String(e.datred) })), '20210101');
  assert.match(v.items[0].edition, new RegExp(`/ed${ed}$`));
  assert.equal(v.future.length, 0, 'для перевірки на дату розділ майбутніх редакцій не показуємо');
});

// ─── Випадки зі справжніх проєктів і висновків (речення вигадані за їхнім зразком) ───

test('текст з PDF: розриви рядків, номери сторінок, перенос слова', () => {
  const pdf = 'Відповідно до статті 23 Закону України “Про\nстандарти-\nзацію”. Також статті 5 Закону України “Про доступ до\n\n2\n\nпублічної інформації”.\nСтаття 7. Наступний абзац.';
  const r = findReferences(pdf, { codes: CODES });
  assert.deepEqual(r.mentions.map((m) => [m.title, m.line, m.elements[0]]), [
    ['Про стандартизацію', 1, 'статті 23'],
    ['Про доступ до публічної інформації', 3, 'статті 5'],
  ]);
  // абзаци після крапки лишаються абзацами
  assert.match(normalizeInput('Перше речення.\nДруге речення.'), /\.\nДруге/);
  assert.equal(normalizeInput('рядок\nпродовження'), 'рядок продовження');
  assert.equal(normalizeInput('перелік:\n1) перший;\n2) другий.'), 'перелік:\n1) перший;\n2) другий.');
});

test('скорочена назва «(далі – Закон № 771)» і «(далі – Закон про контроль)»', () => {
  const idx = makeIndex();
  const t =
    'відповідно до Закону України «Про стандартизацію» (далі – Закон № 1315). Згідно з частиною другою статті 23 Закону № 1315 та статтею 1 Закону № 1315. ' +
    'Закон України «Про доступ до публічної інформації» (далі — Закон про доступ) визначає. Відповідно до Закону про доступ.';
  const r = findReferences(t, { codes: idx.codes() });
  const rows = resolveAll(r.mentions, idx, DICTS);
  assert.deepEqual(rows.map(({ m, r: x }) => [m.raw, x.doc?.nreg, x.via]), [
    ['Закону України «Про стандартизацію»', '1315-18', 'title'],
    ['частиною другою статті 23 Закону № 1315', '1315-18', 'alias'],
    ['статтею 1 Закону № 1315', '1315-18', 'alias'],
    ['Закон України «Про доступ до публічної інформації»', '2939-17', 'title'],
    ['Закону про доступ', '2939-17', 'alias'],
  ]);
  assert.deepEqual(rows[1].m.elements, ['частиною другою статті 23']);
});

test('проєкт акта не перевіряється; кілька постанов з одним видавцем; затверджений документ із незвичною назвою', () => {
  const r = findReferences(
    'ВИСНОВОК до проєкту постанови Кабінету Міністрів України «Про внесення змін до постанов Кабінету Міністрів України від 30 грудня 2022 р. № 1500 і від 21 лютого 2025 р. № 205». ' +
      'Абзацом третім пункту 26⁵ Обов’язкових вимог до створення засобу інформатизації, затверджених постановою Кабінету Міністрів України від 21 лютого 2025 р. № 205, передбачено.',
    { codes: CODES },
  );
  assert.equal(r.drafts.length, 1);
  assert.match(r.drafts[0].raw, /^проєкту постанови Кабінету Міністрів України «Про внесення змін/);
  assert.deepEqual(r.mentions.map((m) => [m.kind, m.date, m.num, m.issuer]), [
    ['resolution', '20221230', '1500', 'Кабінету Міністрів України'],
    ['resolution', '20250221', '205', 'Кабінету Міністрів України'],
    ['resolution', '20250221', '205', 'Кабінету Міністрів України'],
  ]);
  assert.deepEqual(r.mentions[2].elements, ['абзацом третім пункту 26⁵ вимог']);
});

test('кодекс без «України» в кінці: «У Кримінальному процесуальному кодексі (Відомості …)»', () => {
  const [m] = one('6. У Кримінальному процесуальному кодексі (Відомості Верховної Ради України, 2013 р., № 9, ст. 88):');
  assert.equal(m?.kind, 'code');
  assert.deepEqual(m.codeCandidates, ['4651-17']);
  const [k] = one('У Кримінальному кодексі України слова …');
  assert.deepEqual(k.codeCandidates, ['2341-14']);
});

test('«у Основах законодавства України про …» — закон за назвою без лапок', () => {
  const codes = [...CODES, { nreg: '2801-12', title: "Основи законодавства України про охорону здоров'я", status: 5 }];
  const [m] = findReferences("2) у Основах законодавства України про охорону здоров'я (Відомості Верховної Ради України, 1993 р., № 4, ст. 19):", { codes }).mentions;
  assert.equal(m?.kind, 'law');
  assert.deepEqual(m.codeCandidates, ['2801-12']);
});

test('скорочення «(далі – Закон)», «(далі – Порядок)», «(далі – КУпАП)», «(далі – постанова № 376)»', () => {
  const idx = makeIndex();
  const t = [
    'Відповідно до Закону України «Про доступ до публічної інформації» (далі – Закон) вигаданий орган оприлюднює дані.',
    'Частиною першою статті 5 Закону та статтею 7 Закону визначено. Проєкт Закону і норми Законодавства — не скорочення; відповідно до Закону — без елемента.',
    'Порядок ведення реєстру, затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376 (далі – Порядок), визначає.',
    'Пункт 5 Порядку не враховано, а пункт 6 порядку — з малої літери, не скорочення.',
    'Кодексу України про адміністративні правопорушення (далі – КУпАП). Статтею 14 КУпАП встановлено.',
    'Згідно з постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376 (далі – постанова № 376) і пунктом 2 постанови № 376.',
  ].join('\n');
  const r = findReferences(t, { codes: idx.codes() });
  const rows = resolveAll(r.mentions, idx, DICTS).filter(({ m }) => m.aliasOf);
  assert.deepEqual(rows.map(({ m, r: x }) => [m.raw, m.elements, x.doc?.nreg]), [
    ['Частиною першою статті 5 Закону', ['частиною першою статті 5'], '2939-17'],
    ['статтею 7 Закону', ['статтею 7'], '2939-17'],
    ['Пункт 5 Порядку', ['пункт 5 Порядку'], '376-2001-п'],
    ['Статтею 14 КУпАП', ['статтею 14'], '8073-10'],
    ['пунктом 2 постанови № 376', ['пунктом 2'], '376-2001-п'],
  ]);
});

test('скорочення: найближче попереднє визначення; довше скорочення першим; «Закон» не для постанови; «(далі – МБРР)» — не акт', () => {
  const idx = makeIndex();
  const t = [
    'Закон України «Про доступ до публічної інформації» (далі – Закон) і Закон України «Про стандартизацію» (далі – Закон про стандартизацію).',
    'Статтею 3 Закону про стандартизацію і статтею 4 Закону.',
    'Закон України «Про стандартизацію» (далі – Закон) діє. Статтею 8 Закону.',
    'Постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376 (далі – Закон) і пунктом 1 Закону.',
    'Вигаданим міжнародним банком (далі – МБРР) і статтею 2 МБРР.',
  ].join('\n');
  const rows = resolveAll(findReferences(t, { codes: idx.codes() }).mentions, idx, DICTS).filter(({ m }) => m.aliasOf);
  assert.deepEqual(rows.map(({ m, r: x }) => [m.raw, x.doc?.nreg]), [
    ['Статтею 3 Закону про стандартизацію', '1315-18'],
    ['статтею 4 Закону', '2939-17'],
    ['Статтею 8 Закону', '1315-18'], // нове визначення «Закон» — ближче
    // «(далі – Закон)» для постанови не прийнято (вид не збігається), але й попередній «Закон» після нього не діє:
    // «пунктом 1 Закону» — сумнів, не згадка.
  ]);
});

test('скорочення: акт, до якого воно належить, не визначено — згадка «не визначено» з причиною', () => {
  const idx = makeIndex();
  const t = 'Закупівлі регулюються Законом України «Про публічні закупівлі» (далі – Закон). Згідно з частиною четвертою статті 3 Закону.';
  const rows = resolveAll(findReferences(t, { codes: idx.codes() }).mentions, idx, DICTS);
  const alias = rows.find(({ m }) => m.aliasOf);
  assert.equal(alias.r.state, 'not_found');
  assert.match(alias.r.reason, /скорочено названий «Закон» \(законів із такою назвою два: .*№ 922-VIII.* і .*№ 4888-IX/);
});

test('скорочення: запобіжники — частина іншої згадки, власна назва після слова, «цього Закону», «(надалі – …)», документ після закону', () => {
  const idx = makeIndex();
  const aliasRows = (t) => resolveAll(findReferences(t, { codes: idx.codes() }).mentions, idx, DICTS)
    .filter(({ m }) => m.aliasOf).map(({ m, r: x }) => [m.raw, m.elements, x.doc?.nreg]);
  // Інше положення з тим самим першим словом і назва змінювальної постанови — не скорочення.
  assert.deepEqual(aliasRows([
    'Положення про вигадане міністерство А, затверджене постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376 (далі – Положення).',
    'Пункт 4 Положення про вигадане міністерство Б, затвердженого постановою Кабінету Міністрів України від 1 січня 2020 р. № 2, і пункт 5 Положення.',
    'Постановою Кабінету Міністрів України від 1 лютого 2020 р. № 3 «Про внесення змін до пункту 3 Положення» змінено.',
    'Пункт 6 Положення про інше вигадане міністерство теж інший документ.',
  ].join('\n')), [['пункт 5 Положення', ['пункт 5 Положення'], '376-2001-п']]);
  // Інший закон: без лапок, іноземний, з назвою; «цього Закону», «зазначеного Закону»; «(надалі – …)».
  assert.deepEqual(aliasRows([
    'Закон України «Про доступ до публічної інформації» (надалі – Закон) визначає.',
    'Статті 12 Закону про вигадані закупівлі, статті 3 Закону Республіки Вигаданія, статті 4 Закону України «Про стандартизацію»,',
    'пункт 1 цього Закону і пункт 2 зазначеного Закону — не скорочення; статті 6 Закону — скорочення.',
  ].join('\n')), [['статті 6 Закону', ['статті 6'], '2939-17']]);
  // Документ із кількох слів: для пошуку — слово документа; документ після закону — сам закон, без слова документа.
  assert.deepEqual(aliasRows([
    'Технічний регламент вигаданих виробів, затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376 (далі – Технічний регламент).',
    'Пункт 5 Технічного регламенту.',
    'Закон України «Про доступ до публічної інформації» (далі – Регламент) і статтею 5 Регламенту.',
  ].join('\n')), [
    ['Пункт 5 Технічного регламенту', ['пункт 5 регламенту'], '376-2001-п'],
    ['статтею 5 Регламенту', ['статтею 5'], '2939-17'],
  ]);
});
