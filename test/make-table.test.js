// Порівняльна таблиця до проєкту акта (make_comparison_table): сервер складає її з тексту змін. Без мережі.
// Тексти актів вигадані; назви й номери — вигадані або з відкритих даних порталу.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Draft, applyAll, nodeLines, parseInstructions } from '../src/amendments.js';
import { checkAmendments, reportText as amendmentsText, reportView } from '../src/check-amendments.js';
import { compareBlock, parseTable } from '../src/compare-table.js';
import { loadConfig } from '../src/config.js';
import { IndexStore } from '../src/index-store.js';
import { buildRows, makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { RadaClient } from '../src/rada-client.js';
import { prepareText } from '../src/references.js';
import { runWithKey } from '../src/request-context.js';
import { parseStructure } from '../src/structure.js';
import { DOC_TXT as FAKE_DOC_TXT, encodeCp1251, startFakeRada } from './fake-rada.js';

// ─── Вигадані акти ─────────────────────────────────────────────────────────

const LAW_TEXT = [
  'ЗАКОН УКРАЇНИ', 'Про вигадані пасіки',
  'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
  'Стаття 1. Сфера дії Закону',
  '1. Цей Закон регулює утримання бджіл на пасіках.',
  '2. Дія Закону не поширюється на дикі рої.',
  'Стаття 2. Терміни',
  '1. У цьому Законі терміни вживаються в такому значенні:',
  '1) пасіка - місце утримання бджолиних сімей;',
  '2) пасічник - особа, яка доглядає бджіл;',
  "3) вулик - житло бджолиної сім'ї.",
  'Стаття 3. Облік пасік',
  '1. Пасіки підлягають обліку в сільській раді.',
  'Облік ведеться в паперовій формі.',
  '2. Пасічник подає заяву протягом місяця.',
  'Стаття 4. Ветеринарний нагляд',
  '1. Ветеринарний нагляд здійснюється щороку.',
  'Стаття 5. Відповідальність',
  '1. Порушення цього Закону тягне відповідальність.',
].join('\n');

const RES_TEXT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 3 березня 2021 р. № 901', 'Київ',
  'Про затвердження Порядку обліку вигаданих кіз',
  'Кабінет Міністрів України постановляє:',
  '1. Затвердити Порядок обліку вигаданих кіз, що додається.',
  '2. Міністерству вигаданих справ забезпечити облік кіз у тримісячний строк.',
  'Прем\'єр-міністр України І. ВИГАДАНИЙ',
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 3 березня 2021 р. № 901',
  'ПОРЯДОК', 'обліку вигаданих кіз',
  '1. Цей Порядок визначає механізм обліку кіз у господарствах.',
  '2. Облік кіз ведеться власником господарства.',
  '3. Власник господарства зобов\'язаний:',
  '1) вести журнал обліку;',
  '2) повідомляти про народження козенят;',
  '3) зберігати журнал п\'ять років.',
  '4. Журнал обліку ведеться за формою, затвердженою Мінвигадки.',
  '5. Інформація з журналу подається щороку до 1 лютого.',
  '6. Відомості про кіз є відкритими.',
  '7. Контроль за обліком здійснює Держвигадка.',
  'Додаток', 'до Порядку',
  'ФОРМА', 'журналу обліку вигаданих кіз',
  '1. Кличка кози.',
  '2. Дата народження кози.',
].join('\n');

const DOC_TXT = [
  '1\t9001-20\tПро вигадані пасіки\t5\t1\t1:20200115:9001-IX\t\t0\t20250101',
  '2\t901-2021-п\tПро затвердження Порядку обліку вигаданих кіз\t5\t2|25\t2:20210303:901\t\t1\t20250201',
].join('\r\n');
const CARDS = {
  '9001-20': { nreg: '9001-20', nazva: 'Про вигадані пасіки', status: 5, orgdat: 20200115, orgnum: '9001-IX', poddat: 20250101, types: '1', org: 1, eds: [{ datred: 20200115 }, { datred: 20250101 }] },
  '901-2021-п': { nreg: '901-2021-п', nazva: 'Про затвердження Порядку обліку вигаданих кіз', status: 5, orgdat: 20210303, orgnum: '901', poddat: 20250201, types: '2|25', org: 2, eds: [{ datred: 20210303 }, { datred: 20250201 }] },
};
const TEXTS = { '9001-20@20250101': LAW_TEXT, '901-2021-п@20250201': RES_TEXT };

function makeIndex(docTxt = DOC_TXT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-mt-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(docTxt));
  return idx;
}
const DICTS = { types: new Map([[1, 'Закон'], [2, 'Постанова'], [25, 'Порядок']]), organs: new Map([[1, 'Верховна Рада України'], [2, 'Кабінет Міністрів України']]) };

function stubClient(cards = CARDS, texts = TEXTS) {
  const got = new Set();
  return {
    peekCard: (n) => (got.has(`card ${n}`) ? cards[n] : null),
    hasText: (n, ed) => got.has(`text ${n}@${ed}`),
    async getCard(n) {
      got.add(`card ${n}`);
      return cards[n];
    },
    async getText(n, ed) {
      got.add(`text ${n}@${ed}`);
      return { text: texts[`${n}@${ed}`], edition: ed };
    },
  };
}

const make = async (text) => tableReportView(await makeComparisonTable({ text, client: stubClient(), index: makeIndex(), dicts: DICTS }));
const plain = (s) => s.replace(/\*\*/g, '');

// ─── Закон: усі основні види змін ──────────────────────────────────────────

const LAW_CHANGES = [
  'Внести до Закону України «Про вигадані пасіки» такі зміни:',
  '1) у частині першій статті 1 слова «на пасіках» замінити словами «на пасіках і в кочових вуликах»;',
  '2) частину першу статті 2 доповнити пунктом 4 такого змісту:',
  "«4) рій - група бджіл, що відокремилася від сім'ї.»;",
  '3) у статті 3:',
  'абзац другий частини першої викласти в такій редакції:',
  '«Облік ведеться в електронній формі.»;',
  'у частині другій слова «протягом місяця» виключити;',
  '4) доповнити Закон статтею 4¹ такого змісту:',
  '«Стаття 4¹. Кочування',
  'Пасічник повідомляє громаду про кочування пасіки.»;',
  '5) статтю 5 виключити.',
].join('\n');

test('таблиця: замінити слова, викласти в редакції, доповнити пунктом і статтею, виключити — змінені слова жирним', async () => {
  const v = await make(LAW_CHANGES);
  assert.equal(v.applied, 6);
  assert.deepEqual(v.notMade, []);
  assert.equal(v.blocks.length, 1);
  const [b] = v.blocks;
  assert.equal(b.heading, 'Закон України «Про вигадані пасіки»');
  assert.equal(b.link, 'https://zakon.rada.gov.ua/laws/show/9001-20/ed20250101');
  const row = (el) => b.rows.find((r) => r.element.endsWith(el));
  // Замінити слова: лише змінене жирним; незмінене продовження статті — «…».
  assert.deepEqual(row('Стаття 1').left, ['Стаття 1. Сфера дії Закону', '1. Цей Закон регулює утримання бджіл на пасіках.', '…']);
  assert.deepEqual(row('Стаття 1').right, ['Стаття 1. Сфера дії Закону', '1. Цей Закон регулює утримання бджіл на пасіках **і в кочових вуликах**.', '…']);
  // Доповнити пунктом: ліворуч — «Положення відсутнє», праворуч — новий текст жирним.
  assert.deepEqual(row('Стаття 2').left, ['Стаття 2. Терміни', '…', 'Положення відсутнє']);
  assert.deepEqual(row('Стаття 2').right, ['Стаття 2. Терміни', '…', "**4) рій - група бджіл, що відокремилася від сім'ї.**"]);
  // Викласти абзац у новій редакції і виключити слова — в одному рядку статті.
  assert.deepEqual(row('Стаття 3').left, ['Стаття 3. Облік пасік', '…', 'Облік ведеться в **паперовій** формі.', '2. Пасічник подає заяву **протягом місяця**.']);
  assert.deepEqual(row('Стаття 3').right, ['Стаття 3. Облік пасік', '…', 'Облік ведеться в **електронній** формі.', '2. Пасічник подає заяву.']);
  // Нова стаття — окремим рядком між статтями 4 і 5 (а не в кінці закону), назва і текст — окремими абзацами.
  const k = b.rows.findIndex((r) => r.element === 'стаття 4¹ (нова)');
  assert.ok(k > 0, JSON.stringify(b.rows.map((r) => r.element)));
  assert.deepEqual(b.rows[k].left, ['Положення відсутнє']);
  assert.deepEqual(b.rows[k].right, ['**Стаття 4¹. Кочування**', '**Пасічник повідомляє громаду про кочування пасіки.**']);
  assert.match(b.rows[k + 1].element, /Стаття 5$/);
  // Виключити статтю: ліворуч чинний текст жирним, праворуч — «Положення виключено».
  assert.deepEqual(row('Стаття 5').left, ['**Стаття 5. Відповідальність**', '**1. Порушення цього Закону тягне відповідальність.**']);
  assert.deepEqual(row('Стаття 5').right, ['Положення виключено']);
  // Статті без змін (4) до таблиці не потрапляють.
  assert.equal(b.rows.some((r) => /Стаття 4$/.test(r.element)), false);
});

test('таблиця: незастосовану зміну не вигадано — офіційний текст і «Не складено автоматично»; нерозпізнане — під таблицею', async () => {
  const v = await make([
    'Внести до Закону України «Про вигадані пасіки» такі зміни:',
    '1) у статті 4 слова «двічі на рік» замінити словами «щокварталу»;',
    '2) у частині першій статті 1 слово «бджіл» замінити словами «медоносних бджіл»;',
    '3) статтю 2 переставити;',
    '4) у статті 9 слова «пасіка» виключити.',
  ].join('\n'));
  const rows = v.blocks[0].rows;
  const art4 = rows.find((r) => /Стаття 4$/.test(r.element));
  assert.deepEqual(art4.left, ['Стаття 4. Ветеринарний нагляд', '1. Ветеринарний нагляд здійснюється щороку.']);
  assert.equal(art4.right.length, 1);
  assert.match(art4.right[0], /^\*\*\[Не складено автоматично: зміна № 1 — немає таких слів .*двічі на рік.*; заповніть вручну\]\*\*$/);
  assert.equal(art4.notMade, true);
  // Елемента немає в чинній редакції — так і сказано, а праворуч та сама позначка.
  const art9 = rows.find((r) => r.instructions.includes(4));
  assert.match(art9.left[0], /^\[У чинній редакції не знайдено: стаття 9\]$/);
  assert.match(art9.right[0], /Не складено автоматично: зміна № 4/);
  // Застосована зміна — у таблиці як звичайно.
  assert.match(rows.find((r) => /Стаття 1$/.test(r.element)).right[1], /\*\*медоносних\*\* бджіл/);
  assert.deepEqual(v.notMade.map((x) => x.n), [1, 4]);
  assert.deepEqual(v.unplaced.map((x) => x.n), [3]);
  const text = tableReportText(v);
  assert.match(text, /Не складено автоматично \(у таблиці позначено — заповніть ці рядки вручну\):\n• зміна № 1/);
  assert.match(text, /До таблиці не увійшли .*:\n• рядок 4 — статтю 2 переставити: вид зміни не розпізнано/);
  // Застосована зміна — показано; незастосовані — не вигадано.
  assert.doesNotMatch(text, /щокварталу/);
});

test('таблиця: новий абзац після пункту, за яким є ще пункт, — «Не складено автоматично: … перевірте місце»', async () => {
  const PLACE = ['Внести до Закону України «Про вигадані пасіки» такі зміни:',
    '1) частину першу статті 2 після пункту 1 доповнити абзацом такого змісту: «Пасіка може бути кочовою.».'].join('\n');
  const v = await make(PLACE);
  const [row] = v.blocks[0].rows;
  assert.equal(row.notMade, true);
  // Так само в check_amendments: окремий розділ, а не «чи це той елемент».
  const amendments = reportView(await checkAmendments({ text: PLACE, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.equal(amendments.placeWarnings, 1);
  assert.match(amendmentsText(amendments), /перевірте, чи це той елемент: 0; перевірте місце: 1;[^]*\nПеревірте місце \(зміну можна внести[^]*Чому: після пункту 1 /);
  assert.match(row.right[0], /Не складено автоматично: зміна № 1 — перевірте місце \(після пункту 1 .*стоїть «2\) пасічник/);
  assert.doesNotMatch(row.right.join(' '), /кочовою/);
});

test('таблиця: цифри «1 000» у статті, де є лише «1 000 000», — «Не складено автоматично», а не застосовано', async () => {
  const texts = { ...TEXTS, '9001-20@20250101': LAW_TEXT.replace('1. Ветеринарний нагляд здійснюється щороку.', '1. Ветеринарний нагляд коштує 1 000 000 гривень.') };
  const v = tableReportView(await makeComparisonTable({
    text: 'Внести до Закону України «Про вигадані пасіки» такі зміни:\n1) у статті 4 цифри «1 000» замінити цифрами «2 000».',
    client: stubClient(CARDS, texts), index: makeIndex(), dicts: DICTS,
  }));
  assert.equal(v.applied, 0);
  assert.deepEqual(v.notMade.map((x) => x.n), [1]);
  const art4 = v.blocks[0].rows.find((r) => /Стаття 4$/.test(r.element));
  assert.match(art4.right[0], /Не складено автоматично: зміна № 1 — немає таких слів/);
  assert.doesNotMatch(tableReportText(v), /2 000 000/);
});

// ─── Постанова з Порядком: перенумерація, кілька документів одного акта ────

const RES_CHANGES = [
  'ЗМІНИ, що вносяться до постанови Кабінету Міністрів України від 3 березня 2021 р. № 901',
  '1. У пункті 2 постанови слово «тримісячний» замінити словом «шестимісячний».',
  '2. У Порядку обліку вигаданих кіз, затвердженому зазначеною постановою:',
  '1) після пункту 2 доповнити новим пунктом 3 такого змісту:',
  '«3. Облік кіз ведеться в електронній формі.»;',
  'у зв\'язку з цим пункти 3–7 вважати відповідно пунктами 4–8;',
  '2) у пункті 3 підпункт 3 викласти в такій редакції:',
  '«3) зберігати журнал десять років.»;',
].join('\n');

test('таблиця: постанова і затверджений нею Порядок — окремі блоки; перенумерацію показано стисло', async () => {
  const v = await make(RES_CHANGES);
  assert.equal(v.notMade.length, 0, JSON.stringify(v.notMade));
  assert.deepEqual(v.blocks.map((b) => b.heading), [
    'Постанова Кабінету Міністрів України від 03.03.2021 № 901 «Про затвердження Порядку обліку вигаданих кіз»',
    'Порядок обліку вигаданих кіз, затверджений постановою Кабінету Міністрів України від 03.03.2021 № 901',
  ]);
  const [res, order] = v.blocks;
  assert.deepEqual(res.rows[0].right, ['2. Міністерству вигаданих справ забезпечити облік кіз у **шестимісячний** строк.']);
  const rows = order.rows.map((r) => [r.left, r.right]);
  // Новий пункт 3.
  assert.deepEqual(rows[0], [['Положення відсутнє'], ['**3. Облік кіз ведеться в електронній формі.**']]);
  // Чинний пункт 3 (тепер 4): новий номер і змінений підпункт 3 — в одному рядку.
  assert.deepEqual(rows[1], [
    ["**3**. Власник господарства зобов'язаний:", '…', "3) зберігати журнал **п'ять** років."],
    ["**4**. Власник господарства зобов'язаний:", '…', '3) зберігати журнал **десять** років.'],
  ]);
  // Пункти 4–7 змінили лише номер — один рядок: перший, «…», останній (скорочено).
  assert.equal(order.rows.length, 3);
  assert.deepEqual(rows[2][0], ['**4**. Журнал обліку ведеться за формою, …', '…', '**7**. Контроль за обліком здійснює Держвигадка.']);
  assert.deepEqual(rows[2][1], ['**5**. Журнал обліку ведеться за формою, …', '…', '**8**. Контроль за обліком здійснює Держвигадка.']);
});

// ─── Звірка: складена сервером таблиця збігається з офіційним текстом ──────

test('таблицю, складену сервером, звірка порівняльної таблиці приймає без розбіжностей (Markdown: <br>, жирний)', async () => {
  for (const changes of [LAW_CHANGES, RES_CHANGES]) {
    const rep = await makeComparisonTable({ text: changes, client: stubClient(), index: makeIndex(), dicts: DICTS });
    // Людина копіює саму таблицю (рядки з «|»).
    const md = tableReportText(tableReportView(rep)).split('\n').filter((l) => l.startsWith('|')).join('\n');
    const t = parseTable(md);
    assert.ok(t.blocks.length >= 1, md);
    const a = [...rep.acts.values()][0];
    for (const block of t.blocks) {
      const scope = block.attachment ? a.structure.attachments[0] : a.structure.root;
      const r = compareBlock(block, a.results.draft.textOf(scope, new Map()), a.results.draft.textOf(scope));
      assert.equal(r.items.length, 0, `${block.heading}: ${JSON.stringify(r.items)}`);
      assert.ok(r.matched > 0);
    }
  }
});

test('таблиця: назва і додаток затвердженого документа; зауваження до застосованих змін — під таблицею; звірка без розбіжностей', async () => {
  const text = [
    'Внести до Порядку обліку вигаданих кіз, затвердженого постановою Кабінету Міністрів України від 3 березня 2021 р. № 901, такі зміни:',
    '1) у назві Порядку слово «кіз» замінити словами «кіз і овець»;',
    '2) пункт 6 виключити;',
    "3) у пункті 1 додатка до Порядку слово «Кличка» замінити словом «Ім'я».",
  ].join('\n');
  const v = await make(text);
  assert.equal(v.applied, 3);
  assert.deepEqual(v.blocks.map((b) => b.heading), [
    'Порядок обліку вигаданих кіз, затверджений постановою Кабінету Міністрів України від 03.03.2021 № 901',
    // Додаток — з реквізитами акта: інакше звірка таблиці не знає, до якого документа він належить.
    'Додаток до Порядку, затвердженого постановою Кабінету Міністрів України від 03.03.2021 № 901',
  ]);
  // Назва документа: слово «ПОРЯДОК» перед зміненим рядком назви — як є, а не «…».
  const title = v.blocks[0].rows[0];
  assert.deepEqual(title.left, ['…', 'ПОРЯДОК', 'обліку вигаданих кіз']);
  assert.deepEqual(title.right, ['…', 'ПОРЯДОК', 'обліку вигаданих кіз **і овець**']);
  assert.deepEqual(v.blocks[1].rows[0].right, ["1. **Ім'я** кози."]);
  // Пункт 6 виключено без перенумерації пункту 7: зміну показано, а зауваження сервера — під таблицею.
  assert.deepEqual(v.remarks.map((x) => x.n), [2]);
  const out = tableReportText(v);
  assert.match(out, /Застосовано, але перевірте \(зауваження сервера до цих змін\):\n• зміна № 2 \(рядок 3\) — пункт 6 .*нумерацію наступних \(7\) не змінено/);
  // Таблиця, скопійована з чату, проходить звірку check_amendments: назва (рядки до пункту 1) і додаток — у своїх блоках.
  const md = out.split('\n').filter((l) => l.startsWith('|')).join('\n');
  const rt = reportView(await checkAmendments({ text, table: md, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.equal(rt.table.blocks.length, 2);
  for (const b of rt.table.blocks) {
    assert.equal(b.items.length, 0, `${b.heading}: ${JSON.stringify(b.items)}`);
    assert.ok(b.matched > 0);
  }
});

test('звірка таблиці: жирна назва в таблиці сервера — заголовок блоку, хоч би як називався документ', () => {
  const heading = 'Державний вигаданий стандарт, затверджений постановою Кабінету Міністрів України від 03.03.2021 № 901';
  const t = parseTable(`| **${heading}** | |\n| 1. Текст. | 1. Текст **новий**. |`);
  assert.equal(t.blocks.length, 1);
  assert.equal(t.blocks[0].attachment.name, 'Державний вигаданий стандарт');
  assert.deepEqual(t.blocks[0].paras.map((p) => [p.side, p.text]), [['left', '1. Текст.'], ['right', '1. Текст новий.']]);
  // Без жирного (і не звичне слово на початку) — звичайний абзац, а не назва.
  assert.equal(parseTable(`| ${heading} | |`).blocks.length, 0);
});

test('майбутня редакція, у якій положення з таблиці вже немає, — попередження, як у check_amendments', async () => {
  const cards = { ...CARDS, '9001-20': { ...CARDS['9001-20'], eds: [...CARDS['9001-20'].eds, { datred: 20300101 }] } };
  const future = LAW_TEXT.replace('Стаття 4. Ветеринарний нагляд\n1. Ветеринарний нагляд здійснюється щороку.\n', '');
  const texts = { ...TEXTS, '9001-20@20300101': future };
  const text = 'Внести до Закону України «Про вигадані пасіки» такі зміни:\n1) у статті 4 слово «щороку» замінити словами «двічі на рік».';
  const v = tableReportView(await makeComparisonTable({ text, client: stubClient(cards, texts), index: makeIndex(), dicts: DICTS }));
  assert.equal(v.applied, 1);
  assert.match(tableReportText(v), /Увага: майбутні редакції змінюють положення з цієї таблиці:\n• 9001-20: .* — немає положень: 1\./);
});

test('текст відповіді: заголовок, колонки офіційної форми, джерело й редакція, застереження', async () => {
  const rep = await makeComparisonTable({ text: LAW_CHANGES, client: stubClient(), index: makeIndex(), dicts: DICTS, title: 'Закону України «Про внесення змін до Закону України «Про вигадані пасіки»»' });
  const text = tableReportText(tableReportView(rep));
  assert.match(text, /^ПОРІВНЯЛЬНА ТАБЛИЦЯ\nдо проєкту Закону України «Про внесення змін/);
  assert.match(text, /\| Зміст положення акта законодавства \| Зміст відповідного положення проєкту акта \|\n\|---\|---\|\n\| \*\*Закон України «Про вигадані пасіки»\*\* \| \|/);
  assert.match(text, /\| Стаття 1\. Сфера дії Закону<br>1\. Цей Закон/);
  assert.match(text, /9001-20 — Про вигадані пасіки \(Чинний\); редакція від 01\.01\.2025: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/9001-20\/ed20250101/);
  assert.match(text, /Зміст і формулювання змін сервер не оцінює/);
  assert.match(text, /Подайте таблицю людині без змін/);
});

test('таблиця без застосовних змін — чесно: «Таблицю не складено»', async () => {
  const v = await make('Внести до Закону України «Про вигадані пасіки» такі зміни:\n1) у статті 4 слова «двічі на рік» замінити словами «щокварталу».');
  const text = tableReportText(v);
  // Рядок «Не складено автоматично» є — таблиця не порожня, але жодної вигаданої редакції.
  assert.equal(v.applied, 0);
  assert.equal(v.blocks[0].rows.length, 1);
  assert.doesNotMatch(text, /щокварталу/);
  const none = tableReportText(await make('Якийсь текст без інструкцій змін.'));
  assert.match(none, /Таблицю не складено/);
  // Жодного акта не визначено — без порожнього переліку джерел.
  assert.doesNotMatch(none, /Складено з офіційного тексту/);
});

// ─── Чернетка змін: вставлене належить своєму елементу ─────────────────────

test('чернетка: нова стаття перед виключеною статтею 5 лишається; текст статті 5 не містить нової статті', () => {
  const doc = parseStructure(LAW_TEXT);
  const ins = parseInstructions([
    'Внести до Закону України «Про вигадані пасіки» такі зміни:',
    '1) доповнити Закон статтею 4¹ такого змісту:',
    '«Стаття 4¹. Кочування',
    'Пасічник повідомляє громаду про кочування пасіки.»;',
    '2) у статті 5 слово «кочування» замінити словом «переміщення»;',
    '3) статтю 5 виключити.',
  ].join('\n')).instructions;
  const rs = applyAll(doc, ins);
  // Слово є лише в новій статті 4¹, тож у статті 5 його немає.
  assert.deepEqual(rs.map((r) => r.status), ['ok', 'no_words', 'ok']);
  const after = rs.draft.textOf(doc.root);
  assert.match(after, /Стаття 4\. Ветеринарний нагляд\n1\. Ветеринарний нагляд здійснюється щороку\.\nСтаття 4¹\. Кочування\nПасічник повідомляє/);
  assert.doesNotMatch(after, /Стаття 5\./);
});

test('чернетка: кілька вставок біля одного рядка — у порядку інструкцій; заміна абзацу не стирає вставленого поруч', () => {
  const doc = parseStructure(RES_TEXT);
  const att = doc.attachments[0];
  const d = new Draft(doc);
  const p3 = att.children.find((c) => c.num === '3');
  const first = p3.items.find((it) => it.kind === 'line').n;
  // Вставки належать пункту 3 (як у applyInsert: owner — неперелічувана властивість правки).
  const owned = (edit, key, node) => Object.defineProperty(edit, key, { value: node, enumerable: false });
  d.apply(owned({ kind: 'after', line: first, add: ['А.'] }, 'owner', p3));
  d.apply(owned({ kind: 'after', line: first, add: ['Б.'] }, 'owner', p3));
  d.apply(owned({ kind: 'before', line: first + 1, add: ['В.'] }, 'owner', p3));
  d.apply(owned({ kind: 'before', line: first + 1, add: ['Г.'] }, 'owner', p3));
  assert.deepEqual(d.textOf(p3).split('\n').slice(0, 5), ["3. Власник господарства зобов'язаний:", 'А.', 'Б.', 'В.', 'Г.']);
  // Абзац перший пункту 3 викладено в новій редакції (cover — сам абзац): вставлене в пункт після нього лишається.
  const sub1 = { type: 'subpara', num: '1', eId: `${p3.eId}__subpara_1`, parent: p3, items: [{ kind: 'line', n: first }] };
  d.apply(owned({ kind: 'replace', lines: [first], text: "3. Власник зобов'язаний:" }, 'cover', sub1));
  assert.deepEqual(d.textOf(p3).split('\n').slice(0, 3), ["3. Власник зобов'язаний:", 'А.', 'Б.']);
  // Пункт 3 викладено в новій редакції (cover — пункт): вставлене в нього замінюється разом із ним.
  d.apply(owned({ kind: 'replace', lines: nodeLines(p3), text: '3. Новий текст.' }, 'cover', p3));
  assert.equal(d.textOf(p3), '3. Новий текст.');
});

test('текст змін: назва нової статті без крапки не зливається з її текстом; перенесений рядок PDF — зливається', () => {
  assert.equal(prepareText('«Стаття 4¹. Кочування\nПасічник повідомляє громаду.»').text, '«Стаття 4¹. Кочування\nПасічник повідомляє громаду.»');
  assert.equal(prepareText('«Стаття 4¹. Кочування пасік у межах\nтериторіальної громади').text, '«Стаття 4¹. Кочування пасік у межах територіальної громади');
  assert.equal(prepareText('Пасічник повідомляє\nГромаду про кочування.').text, 'Пасічник повідомляє Громаду про кочування.');
  // Без лапок — це не нова стаття, а перенос рядка: «Стаття 1. Внести до Закону» + «України …».
  assert.equal(prepareText('Стаття 1. Внести до Закону\nУкраїни «Про вигадані пасіки» такі зміни:').text, 'Стаття 1. Внести до Закону України «Про вигадані пасіки» такі зміни:');
  // Назва нової статті, перенесена на «України», — одна назва.
  assert.equal(prepareText('«Стаття 5. Повноваження Кабінету Міністрів\nУкраїни\nКабінет Міністрів України затверджує порядок.»').text, '«Стаття 5. Повноваження Кабінету Міністрів України\nКабінет Міністрів України затверджує порядок.»');
});

test('buildRows: без змін — порожньо; рядки не містять службових позначок звірки', () => {
  const doc = parseStructure(LAW_TEXT);
  const rs = applyAll(doc, []);
  assert.deepEqual(buildRows(doc, [], rs), { rows: [], unplaced: [] });
});

test('таблиця: зміна «перевірте, чи це той документ» — «Не складено автоматично» з обома назвами повністю, без повтору підпису', () => {
  const lines = (...l) => l.join('\n');
  const name = 'ведення вигаданого реєстру боржників і кредиторів';
  const doc = parseStructure(lines(
    'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 березня 2001 р. № 376', 'Київ', 'Про вигаданий реєстр', 'Кабінет Міністрів України постановляє:',
    `1. Затвердити Порядок ${name}, що додається.`,
    'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 березня 2001 р. № 376', 'ПОРЯДОК', name,
    '1. Цей документ визначає процедуру ведення вигаданого реєстру.', '2. Реєстр є відкритим.',
  ));
  const list = parseInstructions(lines(
    `Кабінет Міністрів України постановляє: Внести до Порядку ${name}, затвердженого постановою Кабінету Міністрів України від 1 березня 2001 р. № 376, зміни, що додаються.`,
    'ЗМІНИ, що вносяться до Порядку ведення вигаданого реєстру боржників',
    '1. У пункті 2 слово «відкритим» замінити словом «закритим».',
  )).instructions;
  const results = applyAll(doc, list, { edition: '20200101' });
  const { rows } = buildRows(doc, list, results);
  const row = rows.find((r) => r.instructions?.includes(1) || r.ins?.includes(1));
  assert.ok(row);
  const mark = row.right.map((x) => (typeof x === 'string' ? x : x.md || x.plain)).join(' ');
  assert.match(mark, /Не складено автоматично: зміна № 1 — перевірте, чи це той документ: у заголовку документа змін — «Порядку ведення вигаданого реєстру боржників», у постанові — «Порядку ведення вигаданого реєстру боржників і кредиторів»; заповніть вручну/);
  assert.doesNotMatch(mark, /той документ \(перевірте/);
  // Офіційний текст ліворуч — без змін: до чернетки зміну не внесено.
  assert.match(row.left.map((x) => (typeof x === 'string' ? x : x.plain || x.md)).join(' '), /Реєстр є відкритим/);
});

test('таблиця: акт цілий чи реквізити в заголовку змін (#172), назва не збігається з документом в акті — «Не складено автоматично» з обома назвами', () => {
  const lines = (...l) => l.join('\n');
  const name = 'ведення вигаданого реєстру боржників і кредиторів';
  const doc = parseStructure(lines(
    'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 березня 2001 р. № 376', 'Київ', 'Про вигаданий реєстр', 'Кабінет Міністрів України постановляє:',
    `1. Затвердити Порядок ${name}, що додається.`,
    'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 березня 2001 р. № 376', 'ПОРЯДОК', name,
    '1. Цей документ визначає процедуру ведення вигаданого реєстру.', '2. Реєстр є відкритим.',
  ));
  const BY = ', затвердженого постановою Кабінету Міністрів України від 1 березня 2001 р. № 376';
  for (const [head, said] of [
    [['Кабінет Міністрів України постановляє: Внести до постанови Кабінету Міністрів України від 1 березня 2001 р. № 376 «Про вигаданий реєстр» зміни, що додаються.', 'ЗМІНИ, що вносяться до Порядку ведення вигаданого реєстру'],
      'перевірте, чи це той документ: у заголовку документа змін — «Порядку ведення вигаданого реєстру», в офіційному тексті акта —'],
    [[`ЗМІНИ, що вносяться до вигаданого Порядку ${name}${BY}`],
      `назву прочитано не повністю; перевірте, чи це той документ: у заголовку документа змін сервер прочитав лише «Порядку ${name}», в офіційному тексті акта —`],
  ]) {
    const list = parseInstructions(lines(...head, '1. У пункті 2 слово «відкритим» замінити словом «закритим».')).instructions;
    const results = applyAll(doc, list, { edition: '20200101' });
    const { rows } = buildRows(doc, list, results);
    const row = rows.find((r) => r.instructions?.includes(1) || r.ins?.includes(1));
    assert.ok(row, head.join(' / '));
    const mark = row.right.map((x) => (typeof x === 'string' ? x : x.md || x.plain)).join(' ');
    assert.ok(mark.includes(`Не складено автоматично: зміна № 1 — ${said} «Порядок ${name}»; заповніть вручну`), mark);
    assert.doesNotMatch(mark, /той документ \(перевірте/);
    assert.match(row.left.map((x) => (typeof x === 'string' ? x : x.plain || x.md)).join(' '), /Реєстр є відкритим/);
  }
});

// ─── Тексту акта не отримано (#250): справжній клієнт, імітація порталу ────

const TWO_LAWS = [
  'ЗМІНИ, що вносяться до деяких законів України',
  '1. У Законі України від 05.06.2014 № 1315-VII «Про стандартизацію»:',
  '1) частину другу статті 23 виключити.',
  '2. У Законі України від 13.01.2011 № 2939-VI «Про доступ до публічної інформації»:',
  '1) статтю 5 виключити;',
  '2) статтю 6 виключити.',
].join('\n');
const ONE_LAW = ['Внести до Закону України від 13.01.2011 № 2939-VI «Про доступ до публічної інформації» такі зміни:', '1) статтю 5 виключити;', '2) статтю 6 виключити.'].join('\n');
const FIRST_TEXT = '/laws/show/1315-18/ed20250828.txt';
const SECOND_TEXT = '/laws/show/2939-17/ed20250808.txt';
const SECOND_CARD = '/laws/card/2939-17.json';
const FIRST_LINE = '• 1315-18 — Про стандартизацію (Чинний); редакція від 28.08.2025: https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828';
const SECOND = '• 2939-17 — Про доступ до публічної інформації (Чинний); ';
const SECOND_LINK = 'редакція від 08.08.2025: https://zakon.rada.gov.ua/laws/show/2939-17/ed20250808';
const MADE = 'Складено з офіційного тексту (портал відкритих даних ВРУ, data.rada.gov.ua):';
const MISSING = 'Тексту не отримано — змін до цих актів у таблиці немає:';
const REFUSED = 'Портал Ради тимчасово не віддає текстів актів (HTTP 429)';
const UNREAD = 'Не перевірено, бо немає тексту акта:';
const BY_HAND = 'До таблиці не увійшли (не розпізнано чи не перевіряється автоматично — допишіть вручну):';
const NOTHING_APPLIED = 'Таблицю не складено: у тексті немає змін, які сервер зміг застосувати до офіційного тексту.';
const REFUSED_MORE = 'Портал не сказав, скільки чекати; це може тривати й понад пів години.';

const TIME = 'в цьому виклику, щоб не перевищити час відповіді (портал віддає не більше одного документа на кілька секунд). Викличте';
const CACHED = 'ще раз з тим самим текстом — уже отримане береться з кешу.';
const LATE_TABLE = `Частину актів не опрацьовано ${TIME} make_comparison_table ${CACHED}`;

let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-mt-portal-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fake.state.fail = {};
});

const onPortal = (text, { env = {}, ...extra } = {}) => ({
  text,
  client: new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'd-')), ...env })),
  index: makeIndex(FAKE_DOC_TXT),
  dicts: DICTS,
  now: () => 0, // межу часу задає budgetMs, а не те, як швидко йде тест
  ...extra,
});
const tableOf = async (...args) => tableReportText(tableReportView(await makeComparisonTable(onPortal(...args))));
const amendmentsOf = async (...args) => amendmentsText(reportView(await checkAmendments(onPortal(...args))));
/** Рядки під заголовком — до порожнього рядка; заголовка немає — null. */
const under = (text, head) => {
  const lines = text.split('\n');
  const at = lines.indexOf(head);
  return at < 0 ? null : lines.slice(at + 1, lines.indexOf('', at));
};
const times = (text, part) => text.split(part).length - 1;

test('таблиця: портал відмовив у тексті одного з двох актів (429) — такий акт окремо, з причиною й посиланням, пояснення — один раз', async () => {
  fake.state.fail = { [SECOND_TEXT]: [429] };
  const t = await tableOf(TWO_LAWS);
  assert.deepEqual(under(t, MADE), [FIRST_LINE]);
  assert.deepEqual(under(t, MISSING), [`${SECOND}${REFUSED}; ${SECOND_LINK}`, `Докладніше (2939-17): ${REFUSED}. ${REFUSED_MORE}`]);
  assert.equal(times(t, REFUSED_MORE), 1, t);
  // Зміни до такого акта — не «допишіть вручну»: їх не перевірено, бо немає тексту.
  assert.deepEqual(under(t, UNREAD), [5, 6].map((n) => `• рядок ${n} — статтю ${n} виключити: не вдалося перевірити: ${REFUSED}`));
  assert.doesNotMatch(t, /допишіть вручну/);
});

test('таблиця: 503 і обрив зв’язку на тексті одного з двох актів — те саме, з кодом чи «не відповів»', async () => {
  for (const [fail, reason, more] of [
    [[503, 503], /^Портал повернув помилку HTTP 503, повторний запит теж не вдався$/, 'Збереженого тексту цієї редакції на сервері немає.'],
    [['cut'], /^Сервер 127\.0\.0\.1:\d+ не відповів \([^)]+\)$/, 'Сервер Ради може не приймати з\'єднань з-за кордону'],
  ]) {
    fake.state.fail = { [SECOND_TEXT]: fail };
    const t = await tableOf(TWO_LAWS);
    assert.deepEqual(under(t, MADE), [FIRST_LINE], t);
    const [line, full, ...rest] = under(t, MISSING);
    assert.ok(line.startsWith(SECOND) && line.endsWith(`; ${SECOND_LINK}`), line);
    assert.match(line.slice(SECOND.length, -SECOND_LINK.length - 2), reason);
    assert.ok(full.startsWith('Докладніше (2939-17): ') && full.includes(more), full);
    assert.deepEqual(rest, []);
    assert.equal(times(t, more), 1, t);
  }
});

test('таблиця: тексту єдиного акта не отримано — рядка «Складено з офіційного тексту…» немає', async () => {
  for (const fail of [{ [SECOND_TEXT]: [429] }, { [SECOND_TEXT]: [503, 503] }, { [SECOND_CARD]: [503, 503] }]) {
    fake.state.fail = fail;
    const t = await tableOf(ONE_LAW);
    assert.doesNotMatch(t, /Складено з офіційного тексту/, JSON.stringify(fail));
    assert.match(t, /\nТаблицю не складено: сервер не отримав тексту акта 2939-17: Портал [^\n]+ (?:\(HTTP 429\)|HTTP 503, повторний запит теж не вдався)\.\n/);
    assert.doesNotMatch(t, /у тексті немає змін|допишіть вручну/);
    assert.equal(under(t, UNREAD).length, 2, t);
    assert.equal(under(t, MISSING).length, 2, t);
  }
});

test('таблиця: не отримано й картки — редакція невідома, посилання на неї не вигадано', async () => {
  fake.state.fail = { [SECOND_CARD]: [503, 503] };
  const t = await tableOf(TWO_LAWS);
  assert.deepEqual(under(t, MADE), [FIRST_LINE]);
  assert.deepEqual(under(t, MISSING), [
    '• 2939-17 — Про доступ до публічної інформації; Портал повернув помилку HTTP 503, повторний запит теж не вдався',
    'Докладніше (2939-17): Портал повернув помилку HTTP 503, повторний запит теж не вдався. Збереженої копії цього акта на сервері немає.',
  ]);
});

test('таблиця: акт, який сервер не встиг узяти, і акт, про який після відмови вже не питав, — не під «Складено…»', async () => {
  const late = await tableOf(TWO_LAWS, { budgetMs: -1 }); // часу немає вже після першого акта
  assert.deepEqual(under(late, MADE), [FIRST_LINE]);
  assert.deepEqual(under(late, MISSING), ['• 2939-17 — Про доступ до публічної інформації; не перевірено в цьому виклику']);
  assert.ok(late.includes(`\n${LATE_TABLE}\n`), late);
  assert.equal(under(late, UNREAD), null, 'зміни до цього акта з’являться після повторного виклику');
  fake.state.fail = { [FIRST_TEXT]: [429] };
  const refused = await tableOf(TWO_LAWS);
  assert.equal(under(refused, MADE), null, refused);
  assert.deepEqual(under(refused, MISSING), [
    `• 1315-18 — Про стандартизацію (Чинний); ${REFUSED}; редакція від 28.08.2025: https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828`,
    `• 2939-17 — Про доступ до публічної інформації; не перевірено: ${REFUSED}`,
    `Докладніше (1315-18): ${REFUSED}. ${REFUSED_MORE}`,
  ]);
  assert.equal(times(refused, REFUSED_MORE), 1, refused);
});

test('таблиця: акт, редакції якого на дату ще немає, — не під «Складено…»', async () => {
  const text = [
    '1. У Законі України «Про вигадані пасіки»:',
    '1) у частині першій статті 1 слова «на пасіках» замінити словами «на пасіках і в кочових вуликах».',
    '2. У Порядку обліку вигаданих кіз, затвердженому постановою Кабінету Міністрів України від 3 березня 2021 р. № 901:',
    '1) пункт 1 виключити.',
  ].join('\n');
  const client = stubClient(CARDS, { ...TEXTS, '9001-20@20200115': LAW_TEXT });
  const t = tableReportText(tableReportView(await makeComparisonTable({ text, client, index: makeIndex(), dicts: DICTS, date: '20200601' })));
  assert.deepEqual(under(t, MADE.replace(':', ', редакції, чинні на 01.06.2020:')), ['• 9001-20 — Про вигадані пасіки (Чинний); редакція від 15.01.2020: https://zakon.rada.gov.ua/laws/show/9001-20/ed20200115']);
  assert.deepEqual(under(t, MISSING), ['• 901-2021-п — Про затвердження Порядку обліку вигаданих кіз (Чинний); редакції на дату немає']);
  assert.deepEqual(under(t, UNREAD), ['• рядок 4 — пункт 1 виключити: на 01.06.2020 акта ще не було']);
  assert.doesNotMatch(t, /допишіть вручну/);
});

test('таблиця й check_amendments: усі тексти отримано — перелік актів і дані відповіді без змін', async () => {
  const v = tableReportView(await makeComparisonTable(onPortal(TWO_LAWS)));
  const t = tableReportText(v);
  assert.deepEqual(under(t, MADE), [FIRST_LINE, `${SECOND}${SECOND_LINK}`]);
  assert.doesNotMatch(t, /Тексту не отримано|Докладніше/);
  const a = reportView(await checkAmendments(onPortal(TWO_LAWS)));
  assert.deepEqual(under(amendmentsText(a), 'Змінювані акти:'), [FIRST_LINE, `${SECOND}${SECOND_LINK}`]);
  for (const x of [...v.acts, ...a.acts]) assert.equal('noText' in x, false);
});

test('check_amendments: біля кожного акта без тексту — причина, чому його не перевірено', async () => {
  const acts = async (fail, extra) => {
    fake.state.fail = fail;
    return under(await amendmentsOf(TWO_LAWS, extra), 'Змінювані акти:');
  };
  const failed503 = 'Портал повернув помилку HTTP 503, повторний запит теж не вдався';
  assert.deepEqual(await acts({ [SECOND_TEXT]: [429] }), [FIRST_LINE, `${SECOND}${SECOND_LINK}; тексту не перевірено: ${REFUSED}`]);
  assert.deepEqual(await acts({ [SECOND_TEXT]: [503, 503] }), [FIRST_LINE, `${SECOND}${SECOND_LINK}; тексту не перевірено: ${failed503}`]);
  assert.match((await acts({ [SECOND_TEXT]: ['cut'] }))[1], /ed20250808; тексту не перевірено: Сервер 127\.0\.0\.1:\d+ не відповів \([^)]+\)$/);
  assert.deepEqual(await acts({ [SECOND_CARD]: [503, 503] }), [FIRST_LINE, `• 2939-17 — Про доступ до публічної інформації; не вдалося перевірити: ${failed503}`]);
  assert.deepEqual(await acts({}, { budgetMs: -1 }), [FIRST_LINE, '• 2939-17 — Про доступ до публічної інформації; не перевірено в цьому виклику']);
  // Після відмови на першому акті другого портал уже не питали: причина — відмова, а не «цей виклик».
  assert.deepEqual(await acts({ [FIRST_TEXT]: [429] }), [`${FIRST_LINE}; тексту не перевірено: ${REFUSED}`, `• 2939-17 — Про доступ до публічної інформації; не перевірено: ${REFUSED}`]);
});

test('таблиці немає, бо не отримано текстів: перший рядок називає акти й причину, а не «у тексті немає змін»', async () => {
  const first = (t) => t.split('\n')[3];
  // Обидва акти без тексту: на першому портал відмовив, другого вже не питали.
  fake.state.fail = { [FIRST_TEXT]: [429] };
  const both = await tableOf(TWO_LAWS);
  assert.equal(first(both), `Таблицю не складено: сервер не отримав тексту актів 1315-18, 2939-17: ${REFUSED}.`);
  assert.deepEqual(under(both, UNREAD), [
    `• рядок 3 — частину другу статті 23 виключити: не вдалося перевірити: ${REFUSED}`,
    ...[5, 6].map((n) => `• рядок ${n} — статтю ${n} виключити: не перевірено: портал тимчасово не віддає даних (HTTP 429)`),
  ]);
  assert.doesNotMatch(both, /у тексті немає змін|допишіть вручну/);
  // Різні причини — обидві.
  fake.state.fail = { [FIRST_TEXT]: [404], [SECOND_TEXT]: [503, 503] };
  assert.equal(
    first(await tableOf(TWO_LAWS)),
    'Таблицю не складено: сервер не отримав тексту актів 1315-18, 2939-17: Портал не віддав тексту редакції від 28.08.2025 (HTTP 404), хоча в картці «1315-18» ця редакція є; ' +
      'Портал повернув помилку HTTP 503, повторний запит теж не вдався.',
  );
});

test('таблиці немає: текст одного акта є, але змін не застосовано, другого — не отримано; названо обидві причини', async () => {
  const text = TWO_LAWS.replace('частину другу статті 23 виключити', 'статтю 2 переставити');
  fake.state.fail = { [SECOND_TEXT]: [429] };
  const t = await tableOf(text);
  assert.equal(t.split('\n')[3], `Таблицю не складено: сервер не отримав тексту акта 2939-17: ${REFUSED}. Решту змін сервер застосувати не зміг — причини нижче.`);
  assert.deepEqual(under(t, MADE), [FIRST_LINE]);
  assert.deepEqual(under(t, BY_HAND), ['• рядок 3 — статтю 2 переставити: вид зміни не розпізнано']);
  assert.equal(under(t, UNREAD).length, 2, t);
  // Усі тексти отримано, а змін застосувати не вдалося — речення, як було.
  const read = await tableOf(text.split('\n').slice(0, 3).join('\n'));
  assert.equal(read.split('\n')[3], NOTHING_APPLIED);
  assert.deepEqual(under(read, BY_HAND), ['• рядок 3 — статтю 2 переставити: вид зміни не розпізнано']);
});

test('добовий ліміт, квота ключа, 403: причина є, а поради викликати ще раз немає — в обох інструментах', async () => {
  const TABLE = 'Закон України «Про доступ до публічної інформації»\n1. Тестова норма статті 5.\tПоложення виключено';
  for (const [name, reason, opts, prepare] of [
    ['добовий ліміт', 'Досягнуто добового ліміту запитів (1)', { env: { RADA_DAILY_LIMIT: '1' } }],
    ['квота ключа', 'Вичерпано вашу добову квоту звернень до порталу Ради (1)', {}, (o) => (o.client.quotaFor = () => 1)],
    ['403', 'Портал повернув 403 (доступ заборонено)', {}, () => (fake.state.fail = { [FIRST_TEXT]: [403] })],
  ]) {
    const run = async (check) => {
      const o = onPortal(TWO_LAWS, opts);
      prepare?.(o);
      return runWithKey('k1', () => check(o));
    };
    const table = await run(async (o) => tableReportText(tableReportView(await makeComparisonTable(o))));
    const amendments = await run(async (o) => amendmentsText(reportView(await checkAmendments({ ...o, table: TABLE }))));
    for (const t of [table, amendments]) {
      assert.doesNotMatch(t, /ще раз з тим самим|[Вв]икличте|повторіть виклик|в цьому виклику|час відповіді/, `${name}\n${t}`);
      assert.ok(t.includes(`• 2939-17 — Про доступ до публічної інформації; не перевірено: ${reason}\n`), `${name}\n${t}`);
    }
    assert.equal(table.split('\n')[3], `Таблицю не складено: сервер не отримав тексту актів 1315-18, 2939-17: ${reason}.`);
    assert.match(amendments, /не розпізнано або не перевіряється автоматично: 0; не перевірено, бо немає тексту акта: 1; не перевірено: 2\.\n/, name);
    assert.match(amendments, /\| 2 \| 5 \| 2939-17 \|[^\n]*\| не перевірено \|\n/, name);
    assert.ok(amendments.includes(`(2939-17)\n  не перевірено: ${reason}`), `${name}\n${amendments}`);
  }
});

test('на один акт не вистачило часу, тексту іншого на порталі немає (404): викликати ще раз радимо лише про перший', async () => {
  const REG = '376-2001-п';
  const text = `${TWO_LAWS}\n3. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:\n1) пункт 10 виключити.`;
  const run = async (check) => {
    const o = onPortal(text, { budgetMs: 1500, now: () => 0 });
    await o.client.getCard(REG);
    o.client.estimateWaitMs = (n) => n * 1000;
    fake.state.fail = { [`/laws/show/${REG}/ed20251011.txt`]: [404], [`/laws/show/${REG}.txt`]: [404] };
    return check(o);
  };
  const table = await run(async (o) => tableReportText(tableReportView(await makeComparisonTable(o))));
  assert.ok(table.includes(`\nЧастину актів (2939-17) не опрацьовано ${TIME} make_comparison_table ${CACHED}\n`), table);
  const amendments = await run(async (o) => amendmentsText(reportView(await checkAmendments(o))));
  assert.ok(amendments.includes(`\nЧастину актів (2939-17) не перевірено ${TIME} check_amendments ${CACHED}\n`), amendments);
});

test('на один акт не вистачило часу, а на наступному портал відмовив (403): викликати ще раз не радимо, причина в обох — відмова', async () => {
  const REG = '376-2001-п';
  const text = `${TWO_LAWS}\n3. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:\n1) пункт 10 виключити.`;
  // Перший акт беремо завжди; на картку й текст другого часу вже немає, а на один лише текст третього — ще є.
  const run = async (check) => {
    const o = onPortal(text, { budgetMs: 1500, now: () => 0 });
    await o.client.getCard(REG);
    o.client.estimateWaitMs = (n) => n * 1000;
    fake.state.fail = { [`/laws/show/${REG}/ed20251011.txt`]: [403] };
    return check(o);
  };
  const table = await run(async (o) => tableReportText(tableReportView(await makeComparisonTable(o))));
  assert.deepEqual(under(table, MADE), [FIRST_LINE]);
  assert.ok(table.includes('\n• 2939-17 — Про доступ до публічної інформації; не перевірено: Портал повернув 403 (доступ заборонено)\n'), table);
  assert.equal(under(table, UNREAD).length, 3, table);
  assert.doesNotMatch(table, /ще раз|в цьому виклику/);
  const amendments = await run(async (o) => amendmentsText(reportView(await checkAmendments(o))));
  assert.doesNotMatch(amendments, /ще раз|в цьому виклику/);
  assert.match(amendments, /; не перевірено: 2\.\n/);
});
