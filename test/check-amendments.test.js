// check_amendments (етап 0.2в, крок 3а): акти, редакції, майбутні редакції, ліміт часу, звіт. Без мережі:
// перелік документів і тексти — test/fake-rada.js і test/fixtures; проєкт змін — вигаданий.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../src/index-store.js';
import { parseInstructions } from '../src/amendments.js';
import { missedChanges } from '../src/missed-changes.js';
import { checkAmendments, reportText, reportView } from '../src/check-amendments.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { checkAmendmentEffects, effectsView } from '../src/amendment-effects.js';
import { parseLinks } from '../src/links.js';
import { RadaError } from '../src/rada-client.js';
import { CARD_1315, DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TEXT_1315_CURRENT, TEXT_1315_FUTURE, TYP_TXT, encodeCp1251 } from './fake-rada.js';

function makeIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-am-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(DOC_TXT));
  return idx;
}
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };

function stubClient({ clock, perRequestMs = 0, cached = new Set() } = {}) {
  const cards = { '1315-18': CARD_1315, ...Object.fromEntries(Object.entries(EXTRA_ACTS).map(([k, v]) => [k, v.card])) };
  const texts = { '1315-18@20250828': TEXT_1315_CURRENT, '1315-18@30000101': TEXT_1315_FUTURE };
  for (const [k, v] of Object.entries(EXTRA_ACTS)) for (const [ed, t] of Object.entries(v.texts)) texts[`${k}@${ed}`] = t;
  const requests = [];
  const got = new Set(cached);
  const hit = (what, key) => {
    if (got.has(key)) return;
    requests.push(what);
    got.add(key);
    if (clock) clock.t += perRequestMs;
  };
  return {
    requests,
    peekCard: (n) => (got.has(`card ${n}`) ? cards[n] : null),
    hasText: (n, ed) => got.has(`text ${n}@${ed}`),
    async getCard(n) {
      hit(`card ${n}`, `card ${n}`);
      if (!cards[n]) throw new RadaError('not_found', `Документ з кодом «${n}» не знайдено в базі.`);
      return cards[n];
    },
    async getText(n, ed) {
      hit(`text ${n}@${ed}`, `text ${n}@${ed}`);
      const t = texts[`${n}@${ed}`];
      if (!t) throw new RadaError('not_found', `немає тексту ${n}@${ed}`);
      return { text: t, edition: ed };
    },
  };
}

const PROJECT = [
  'ЗМІНИ, що вносяться до актів',
  '1. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:',
  '1) в абзаці першому пункту 6 слова «Акта проголошення незалежності України» замінити словами «Акта проголошення незалежності України від 24 серпня 1991 року»;',
  '2) у пункті 6 слова «закони Республіки» виключити;',
  '3) пункт 4 переставити.',
  '2. У Законі України від 05.06.2014 № 1315-VII «Про стандартизацію»:',
  '1) частину другу статті 23 викласти в такій редакції:',
  '«2. Друга частина тестової статті зі змінами.»;',
  '2) статтю 2 доповнити частиною другою такого змісту:',
  '«2. Нова частина.».',
  '3. У постанові Кабінету Міністрів України від 01.01.2020 № 9999:',
  '1) пункт 1 виключити.',
].join('\n');

test('check_amendments: статус кожної інструкції, eId, редакція й посилання, майбутні редакції, нерозпізнане окремо', async () => {
  const client = stubClient();
  const v = reportView(await checkAmendments({ text: PROJECT, client, index: makeIndex(), dicts: DICTS }));
  assert.equal(v.total, 6);
  assert.deepEqual(v.items.map((x) => [x.n, x.status]), [[1, 'ok'], [2, 'no_words'], [4, 'ok'], [5, 'ok']]);
  assert.deepEqual(v.unrecognized.map((x) => x.n), [3, 6]);
  const [first] = v.items;
  assert.equal(first.nreg, '376-2001-п');
  assert.equal(first.eId, 'att_1__point_6__subpara_1');
  assert.equal(first.edition, '20251011');
  assert.equal(first.link, 'https://zakon.rada.gov.ua/laws/show/376-2001-п/ed20251011');
  const part2 = v.items.find((x) => x.n === 4);
  assert.equal(part2.eId, 'art_23__para_2');
  assert.equal(part2.edition, '20250828');
  assert.equal(part2.future.length, 1);
  assert.match(part2.future[0], /ЗМІНЮЄТЬСЯ/);
  assert.deepEqual(v.items.find((x) => x.n === 5).future, []);
  assert.equal(v.unresolvedActs.length, 1);
  assert.deepEqual(v.unresolvedActs[0].instructions, [6]);
  const t = reportText(v);
  assert.match(t, /Інструкцій: 6\. Можна застосувати: 3; перевірте, чи це той елемент: 0; з помилками: 1; не розпізнано або не перевіряється автоматично: 2\./);
  assert.match(t, /• 376-2001-п — .*редакція від 11\.10\.2025: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/376-2001-п\/ed20251011/);
  assert.match(t, /\| 2 \| 4 \| 376-2001-п \| .* \| виключити слова \| немає таких слів \|/);
  assert.match(t, /Майбутні редакції зачіпають змінювані елементи:\n• № 4 — .*ЗМІНЮЄТЬСЯ/);
  assert.match(t, /Не розпізнано або не перевіряється автоматично[\s\S]*рядок 5 — пункт 4 переставити: вид зміни не розпізнано/);
  assert.match(t, /Акт не визначено — «постанові Кабінету Міністрів України від 01\.01\.2020 № 9999»/);
});

test('check_amendments: ліміт часу — решта актів «не перевірено», повторний виклик бере з кешу', async () => {
  const clock = { t: 0 };
  const client = stubClient({ clock, perRequestMs: 30000 });
  const v1 = reportView(await checkAmendments({ text: PROJECT, client, index: makeIndex(), dicts: DICTS, budgetMs: 40000, now: () => clock.t }));
  assert.ok(v1.notChecked > 0);
  assert.match(reportText(v1), /Викличте check_amendments ще раз з тим самим текстом/);
  const before = client.requests.length;
  clock.t = 0;
  const v2 = reportView(await checkAmendments({ text: PROJECT, client, index: makeIndex(), dicts: DICTS, budgetMs: 1e9, now: () => clock.t }));
  assert.equal(v2.notChecked, 0);
  assert.equal(v2.ok, 3);
  assert.ok(client.requests.length > before);
});

test('check_amendments: редакція на дату; акта на дату ще не було — так і сказано', async () => {
  const v = reportView(await checkAmendments({ text: PROJECT, date: '20100101', client: stubClient(), index: makeIndex(), dicts: DICTS }));
  // Закон прийнято 2014 року — на 01.01.2010 редакції немає; обидві інструкції до нього — у «не розпізнано» з поясненням.
  const law = v.unrecognized.filter((x) => x.nreg === '1315-18');
  assert.equal(law.length, 2);
  assert.ok(law.every((x) => /на 01\.01\.2010 акта ще не було/.test(x.problems.join())));
  // Порядок: редакція на дату — 23.04.2001; її тексту в імітації порталу немає → «не вдалося перевірити», а не текст іншої редакції.
  const kmu = v.unrecognized.filter((x) => x.nreg === '376-2001-п');
  assert.ok(kmu.length >= 2);
  assert.ok(kmu.every((x) => /не вдалося перевірити: немає тексту 376-2001-п@20010423/.test(x.problems.join())));
  assert.match(reportText(v), /Редакції: чинні на 01\.01\.2010\./);
  assert.equal(v.ok, 0);
});

test('check_amendments: у звіті «Перевірте, чи це той елемент» — причина, чинний текст і нова редакція', async () => {
  const v = reportView(await checkAmendments({ text: PROJECT, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const first = v.items[0];
  first.status = 'check_element';
  first.problems = ['нова редакція значно ближча до абзацу 2 («…»), ніж до абзацу 1 — перевірте, чи це той абзац'];
  first.currentText = 'чинний текст';
  first.newText = 'нова редакція';
  const t = reportText(v);
  assert.match(t, /Перевірте, чи це той елемент \(зміна виконується, але сервер не певен/);
  assert.match(t, /• № 1 \(рядок \d+\) — .*\n {2}Чому: нова редакція значно ближча до абзацу 2.*\n {2}Чинний текст: чинний текст\n {2}Нова редакція: нова редакція/);
  assert.doesNotMatch(t, /майже не схожа на чинну/);
});

test('check_amendments: «перевірте місце» — окремо від «чи це той елемент»', async () => {
  const v = reportView(await checkAmendments({ text: PROJECT, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const [first] = v.items;
  Object.assign(first, { status: 'check_element', label: 'перевірте місце', placeDoubt: true, problems: ['після пункту 2 стоїть «3) …»: сервер ставить новий абзац перед цим рядком; перевірте, чи там його місце'], currentText: 'чинний текст', newText: 'нова редакція' });
  v.warnings = 1;
  v.placeWarnings = 1;
  const t = reportText(v);
  assert.match(t, /перевірте, чи це той елемент: 0; перевірте місце: 1;/);
  assert.match(t, /Перевірте місце \(зміну можна внести, але куди саме, з тексту змін не видно\):\n• № 1 \(рядок \d+\) — .*\n {2}Чому: після пункту 2 стоїть.*\n {2}Чинний текст: чинний текст\n {2}Нова редакція: нова редакція/);
  assert.doesNotMatch(t, /Перевірте, чи це той елемент \(/);
});

// #168: постанова називає справжній Порядок № 376 з імітації порталу, а заголовок документа змін — вигадану схожу назву.
const SIMILAR_HEAD = [
  'Кабінет Міністрів України постановляє:',
  'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, зміни, що додаються.',
  'ЗАТВЕРДЖЕНО',
  'постановою Кабінету Міністрів України',
  'ЗМІНИ, що вносяться до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним у вигаданих органах',
  '1. В абзаці першому пункту 6 слова «Акта проголошення незалежності України» замінити словами «Акта проголошення незалежності України від 24 серпня 1991 року».',
  '2. Пункт 17 виключити.',
  "У зв'язку з цим пункт 18 вважати пунктом 17.",
  '3. Пункт 99 виключити.',
].join('\n');

test('check_amendments: назва документа в заголовку змін лише схожа — «перевірте, чи це той документ» з обома назвами, а не «можна застосувати»', async () => {
  const v = reportView(await checkAmendments({ text: SIMILAR_HEAD, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.deepEqual(v.items.map((x) => [x.n, x.status, x.label]), [
    [1, 'check_element', 'перевірте, чи це той документ'],
    [2, 'check_element', 'перевірте, чи це той документ'],
    [3, 'check_element', 'перевірте, чи це той документ'],
    [4, 'no_element', 'немає такого елемента'],
  ]);
  assert.deepEqual([v.ok, v.warnings, v.docWarnings, v.errors], [0, 3, 3, 1]);
  const t = reportText(v);
  assert.match(t, /Інструкцій: 4\. Можна застосувати: 0; перевірте, чи це той елемент: 0; перевірте, чи це той документ: 3; з помилками: 1; /);
  // Один рядок на пару назв — з номерами змін і рядків.
  assert.match(t, /\nПеревірте, чи це той документ \(.*\):\n• у заголовку документа змін — «Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним у вигаданих органах», у постанові — «Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним»: зміни № 1, 2, 3 \(рядки 6, 7, 8\)\.\n/);
  // Помилка лишається помилкою — з тією самою приміткою.
  assert.match(t, /• № 4 \(рядок 9\) — .*немає такого елемента — .*; перевірте, чи це той документ: у заголовку документа змін — «.*у вигаданих органах», у постанові — «.*користування ним»/);
  // Перенумерація тексту не має: порожніх «Чинний текст:» і «Нова редакція:» немає.
  assert.doesNotMatch(t, /(?:Чинний текст|Нова редакція): *$/mu);
  assert.doesNotMatch(t, /\(null\)/);
  assert.match(t, /• № 1 \(рядок 6\) — .*\(att_1__point_6__subpara_1\):\n {2}Чому: сервер не певен, що це той документ — див\. вище\n {2}Чинний текст: .*Акта проголошення/);
});

// #172: постанова змінює Порядок № 376 з імітації порталу як акт цілий (чи заголовок змін має реквізити постанови), а заголовок документа
// змін — вигадане скорочення назви: документ сервер знаходить в акті не за назвою з постанови, тож звіряє назву з офіційним текстом акта.
const WHOLE_376 = 'Внести до постанови Кабінету Міністрів України від 23 квітня 2001 р. № 376 «Про затвердження Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним» зміни, що додаються.';
const BY_376 = ', затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376';
const SHORT_376 = 'Порядку ведення Єдиного державного реєстру';
const FULL_376 = 'Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним';

test('check_amendments: акт цілий чи реквізити в заголовку змін, а назва документа лише схожа на назву в акті — «перевірте, чи це той документ» з обома назвами', async () => {
  const check = async (...head) => reportView(await checkAmendments({
    text: ['Кабінет Міністрів України постановляє:', ...head, '1. Пункт 17 виключити.'].join('\n'), client: stubClient(), index: makeIndex(), dicts: DICTS,
  }));
  for (const head of [[WHOLE_376, `ЗМІНИ, що вносяться до ${SHORT_376}`], [`ЗМІНИ, що вносяться до ${SHORT_376}${BY_376}`]]) {
    const v = await check(...head);
    assert.deepEqual(v.items.map((x) => [x.status, x.label, x.eId]), [['check_element', 'перевірте, чи це той документ', 'att_1__point_17']], head.join(' / '));
    assert.deepEqual([v.ok, v.docWarnings], [0, 1]);
    const t = reportText(v);
    assert.match(t, /перевірте, чи це той документ: 1; /);
    assert.match(t, new RegExp(`\\nПеревірте, чи це той документ \\(зміни виконуються в документі з офіційного тексту акта, але сервер не певен, що заголовок документа змін називає саме його\\):\\n• у заголовку документа змін — «${SHORT_376}», в офіційному тексті акта — «Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним»: зміна № 1 \\(рядок ${head.length + 2}\\)\\.\\n`, 'u'));
    assert.doesNotMatch(t, /у постанові —/);
  }
  // Повна назва — «можна застосувати», як і раніше.
  for (const head of [[WHOLE_376, `ЗМІНИ, що вносяться до ${FULL_376}`], [`ЗМІНИ, що вносяться до ${FULL_376}${BY_376}`]]) {
    const v = await check(...head);
    assert.deepEqual([v.items.map((x) => x.status), v.docWarnings], [['ok'], 0], head.join(' / '));
  }
});

test('check_amendments: документ назвала сама постанова, а в акті назва лише схожа — «перевірте, чи це той документ» з обома назвами (#175)', async () => {
  const check = async (...l) => reportView(await checkAmendments({ text: l.join('\n'), client: stubClient(), index: makeIndex(), dicts: DICTS }));
  for (const head of [[`Внести до ${SHORT_376}${BY_376}, такі зміни:`, '1. Пункт 17 виключити.'], [`Внести до ${SHORT_376}${BY_376}, зміни, що додаються.`, `ЗМІНИ, що вносяться до ${SHORT_376}`, '1. Пункт 17 виключити.']]) {
    const v = await check(...head);
    assert.deepEqual(v.items.map((x) => [x.status, x.label, x.eId]), [['check_element', 'перевірте, чи це той документ', 'att_1__point_17']], head.join(' / '));
    assert.deepEqual([v.ok, v.docWarnings], [0, 1]);
    const t = reportText(v);
    assert.match(t, /сервер не певен, що проєкт називає саме його\):\n• у проєкті — «Порядку [^»]+», в офіційному тексті акта — «[^»]+»: зміна № 1 /u);
    assert.doesNotMatch(t, /у заголовку документа змін —/u);
    const same = await check(...head.map((l) => l.replaceAll(SHORT_376, FULL_376)));
    assert.deepEqual([same.items.map((x) => x.status), same.docWarnings], [['ok'], 0]);
  }
});

test('check_amendments: назву в заголовку змін з реквізитами прочитано не повністю — так і сказано; пари назв з постанови й з акта разом — загальніший заголовок', async () => {
  const run = async (...l) => reportView(await checkAmendments({ text: l.join('\n'), client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const DOC_376 = 'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним';
  // Прикметника з малої літери перед словом документа («вигаданого Порядку …») розбір заголовка не бере — назву прочитано не всю.
  const cut = await run('Кабінет Міністрів України постановляє:', `ЗМІНИ, що вносяться до вигаданого ${FULL_376}${BY_376}`, '1. Пункт 17 виключити.');
  assert.deepEqual(cut.items.map((x) => [x.status, x.label]), [['check_element', 'перевірте, чи це той документ']]);
  assert.deepEqual(cut.items[0].docUnsure, { head: FULL_376, doc: DOC_376, truncated: true, inAct: true });
  assert.match(reportText(cut), new RegExp(`\\nПеревірте, чи це той документ \\(зміни виконуються в документі з офіційного тексту акта, .*\\):\\n• назву прочитано не повністю: у заголовку документа змін сервер прочитав лише «${FULL_376}», в офіційному тексті акта — «${DOC_376}»: зміна № 1 \\(рядок 3\\)\\.\\n`, 'u'));
  // Документ змін з пари назв з постанови (#168) і документ змін з пари назв з офіційного тексту акта (#172) в одному тексті.
  const mixed = await run(SIMILAR_HEAD, `ЗМІНИ, що вносяться до ${SHORT_376}${BY_376}`, '1. Пункт 16 виключити.');
  assert.deepEqual(mixed.items.map((x) => [x.n, x.status, Boolean(x.docUnsure?.inAct)]), [
    [1, 'check_element', false], [2, 'check_element', false], [3, 'check_element', false], [4, 'no_element', false], [5, 'check_element', true],
  ]);
  const t = reportText(mixed);
  assert.match(t, /\nПеревірте, чи це той документ \(зміни виконуються в документі, названому в постанові чи знайденому в офіційному тексті акта, але сервер не певен, що заголовок документа змін називає саме його\):\n• у заголовку документа змін — «.*у вигаданих органах», у постанові — «.*користування ним»: зміни № 1, 2, 3 .*\n• у заголовку документа змін — «Порядку ведення Єдиного державного реєстру», в офіційному тексті акта — «Порядок ведення .*користування ним»: зміна № 5 \(рядок 11\)\.\n/u);
});

// #171: назва документа зі словом «затвердження» всередині. Вигаданий акт — лише в цих тестах: перелік документів спільної імітації порталу
// рахують інші тести.
const PLANS_NREG = '7001-2001-п';
const PLANS_NAME = 'Порядку погодження та затвердження вигаданих планів';
const PLANS_BY = ', затвердженого постановою Кабінету Міністрів України від 1 березня 2001 р. № 7001';
const PLANS_TEXT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 березня 2001 р. № 7001', 'Київ', 'Про затвердження Порядку погодження та затвердження вигаданих планів',
  'Кабінет Міністрів України постановляє:', '1. Затвердити Порядок погодження та затвердження вигаданих планів, що додається.',
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 березня 2001 р. № 7001', 'ПОРЯДОК', 'погодження та затвердження вигаданих планів',
  '1. Цей Порядок визначає процедуру погодження вигаданих планів.', '2. План погоджує вигадана служба.', '3. План подається у паперовій формі.',
  '4. План погоджується протягом тижня.',
].join('\r\n');
const PLANS_CARD = {
  nreg: PLANS_NREG, nazva: 'Про затвердження Порядку погодження та затвердження вигаданих планів',
  status: 5, orgdat: 20010301, orgnum: '7001', poddat: 20251011, types: '2|25', org: 2, eds: [{ datred: 20010301 }, { datred: 20251011 }],
};
function plansIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-am-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(`${DOC_TXT}\r\n16\t${PLANS_NREG}\t${PLANS_CARD.nazva}\t5\t2|25\t2:20010301:7001\t\t1\t20251011`));
  return idx;
}
function plansClient() {
  const base = stubClient();
  return {
    ...base,
    peekCard: (n) => (n === PLANS_NREG ? null : base.peekCard(n)),
    hasText: (n, ed) => (n === PLANS_NREG ? false : base.hasText(n, ed)),
    getCard: async (n) => (n === PLANS_NREG ? PLANS_CARD : base.getCard(n)),
    getText: async (n, ed) => (n === PLANS_NREG && String(ed) === '20251011' ? { text: PLANS_TEXT, edition: '20251011' } : base.getText(n, ed)),
  };
}

test('check_amendments: заголовок документа змін дослівно повторює назву зі словом «затвердження» — «можна застосувати», а не «назву прочитано не повністю»', async () => {
  const run = async (...l) => reportView(await checkAmendments({ text: l.join('\n'), client: plansClient(), index: plansIndex(), dicts: DICTS }));
  for (const head of [
    // Постанова називає документ, заголовок змін — без реквізитів (#168).
    ['Кабінет Міністрів України постановляє:', `Внести до ${PLANS_NAME}${PLANS_BY}, зміни, що додаються.`, `ЗМІНИ, що вносяться до ${PLANS_NAME}`],
    // Заголовок змін з реквізитами (#172).
    ['Кабінет Міністрів України постановляє:', `ЗМІНИ, що вносяться до ${PLANS_NAME}${PLANS_BY}`],
  ]) {
    const v = await run(...head, '1. Пункт 4 виключити.');
    assert.deepEqual(v.items.map((x) => [x.status, x.eId, x.docUnsure]), [['ok', 'att_1__point_4', undefined]], head.join(' / '));
    assert.deepEqual([v.ok, v.docWarnings], [1, 0], head.join(' / '));
    assert.doesNotMatch(reportText(v), /прочитано не повністю|чи це той документ/u, head.join(' / '));
  }
});

// ─── Задача 130: рядки змін, яких розбір не показав, — «не розібрано», а не мовчки ─────────────────────────────

const REGISTER_ACT = 'Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376';
// Рядки 6 і 8 — зміни без номера після нової редакції в лапках: з #272 їх розібрано (раніше — «не розібрано»); 9 і 11 — «визнати таким,
// що втратив чинність»; 10 — «вилучити».
const UNPARSED = [
  `1. Внести до ${REGISTER_ACT}, такі зміни:`,
  '1) у пункті 6 слова «закони Республіки» виключити;',
  '2) пункт 4 викласти в такій редакції:',
  '«4. Перше речення нової редакції.',
  'Друге речення нової редакції.»;',
  'пункт 5 викласти в такій редакції:',
  '«5. Нова редакція пункту.»;',
  'пункт 9 виключити;',
  '3) визнати пункт 10 таким, що втратив чинність;',
  '4) вилучити пункт 11.',
  `2. Визнати таким, що втратив чинність, пункт 12 ${REGISTER_ACT}.`,
];
const UNPARSED_LINES = [9, 10, 11];

test('check_amendments: «визнати таким, що втратив чинність», «вилучити» — «не розібрано» з номером рядка; зміну без номера після нової редакції розібрано', async () => {
  const v = reportView(await checkAmendments({ text: UNPARSED.join('\n'), client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const said = v.unrecognized.filter((x) => UNPARSED_LINES.includes(x.line));
  assert.deepEqual(said.map((x) => x.line), UNPARSED_LINES);
  for (const x of said) {
    assert.ok(['unrecognized', 'unsupported'].includes(x.status), `рядок ${x.line}: ${x.status}`);
    assert.match(x.problems.join('; '), /(?:не розбирає|не розібрав).*не перевірено$/u, `рядок ${x.line}`);
    assert.equal(x.nreg, null);
  }
  assert.match(said.find((x) => x.line === 9).problems[0], /визнати таким, що втратив чинність/u);
  // Зміни без номера після нової редакції в лапках — кожна до свого пункту; нерозібрані рахуються в підсумку.
  assert.deepEqual(v.items.map((x) => [x.line, x.eId]), [[2, 'att_1__point_6'], [3, 'att_1__point_4'], [6, 'att_1__point_5'], [8, 'att_1__point_9']]);
  assert.match(v.items[2].instruction, /^пункт 5 викласти в такій редакції/u);
  assert.equal(v.total, 4 + UNPARSED_LINES.length);
  assert.equal(v.unrecognizedCount, UNPARSED_LINES.length);
  const t = reportText(v);
  assert.match(t, /не розпізнано або не перевіряється автоматично: 3\./u);
  const manual = t.split('Не розпізнано або не перевіряється автоматично (перевірте вручну):')[1] || '';
  for (const line of UNPARSED_LINES) assert.match(manual, new RegExp(`• рядок ${line} — \\S`, 'u'), `рядок ${line}\n${t}`);
  assert.doesNotMatch(t, /У тексті не знайдено інструкцій змін/u);
});

test('check_amendments: нерозібрані рядки не змінюють статусів розібраних інструкцій', async () => {
  // Розбір того самого тексту: з рядками «не розібрано» і без них — розібрані інструкції ті самі, змінилися лише номери.
  const text = UNPARSED.join('\n');
  // Номери теж ті самі: на них посилаються перенумерації («вважати відповідно …» — renumber.after). Нові записи — після них.
  const plain = parseInstructions(text).instructions;
  const all = parseInstructions(text, { missed: true }).instructions;
  assert.deepEqual(all.slice(0, plain.length), plain);
  assert.deepEqual(all.slice(plain.length).map((x) => [x.n, x.line, x.missed]), UNPARSED_LINES.map((l, k) => [plain.length + k + 1, l, true]));
  const renumbered = `1. Внести до ${REGISTER_ACT}, такі зміни:\n1) визнати пункт 10 таким, що втратив чинність;\n2) пункт 4 виключити.\nУ зв'язку з цим пункти 5–9 вважати відповідно пунктами 4–8;\n3) доповнити пунктом 19 такого змісту:\n«19. Новий пункт.».`;
  const [a, b] = [parseInstructions(renumbered).instructions, parseInstructions(renumbered, { missed: true }).instructions];
  assert.ok(a.some((x) => x.op === 'renumber' && x.renumber.after === 1), 'передумова: перенумерація посилається на зміну № 1');
  assert.deepEqual(b.slice(0, a.length), a);
  assert.deepEqual(b.slice(a.length).map((x) => x.line), [2]);

  // Перевірка: ті самі зміни з нерозібраними рядками між ними й після них — статуси, елементи, застереження ті самі.
  const lines = PROJECT.split('\n');
  const at = lines.indexOf('3) пункт 4 переставити.');
  const more = [...lines.slice(0, at + 1), '4) визнати пункт 10 таким, що втратив чинність;', ...lines.slice(at + 1), `4. Вилучити пункт 11 ${REGISTER_ACT}.`].join('\n');
  const keep = ({ instruction, op, nreg, element, eId, status, label, problems, edition, link, future }) => ({ op, nreg, element, eId, status, label, problems, edition, link, future, instruction });
  const view = async (t) => reportView(await checkAmendments({ text: t, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const before = await view(PROJECT);
  const after = await view(more);
  const byText = (v) => new Map([...v.items, ...v.unrecognized].map((x) => [x.instruction, keep(x)]));
  const was = byText(before);
  const now = byText(after);
  assert.equal(was.size, before.total);
  for (const [k, x] of was) assert.deepEqual(now.get(k), x, k);
  assert.equal(after.total, before.total + 2);
  assert.deepEqual([after.ok, after.warnings, after.errors], [before.ok, before.warnings, before.errors]);
});

test('записи «не розібрано» передано далі (check_project): missedChanges тих самих рядків удруге не називає', () => {
  const kmu = 'постанову Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  const start = `2. У пункті 5 ${REGISTER_ACT}, слова «за заявою» вилучити`;
  for (const text of [
    UNPARSED.join('\n'),
    `1. Скасувати наказ Міністерства зразків України від 5 травня 2020 р. № 5; визнати такою, що втратила чинність, ${kmu}.`,
    `${start}, а пункт 6 визнати таким, що втратив чинність.`,
    `2. Визнати такою, що втратила\nчинність, ${kmu}.`,
    `1. Визнати такими, що втратили чинність:\n${kmu};\nпункт 3 ${REGISTER_ACT}.`,
    `1. Внести до ${REGISTER_ACT}, такі зміни:\n1) перенести пункт 5 до розділу II;\n2) пункт 6 виключити.`,
    `Призупинити дію пункту 5 ${REGISTER_ACT}. Пункт 7 ${REGISTER_ACT}, вилучити; скасувати пункт 8 ${REGISTER_ACT}.`,
  ]) {
    const lines = (xs) => xs.filter((x) => !x.head && !x.rest).map((x) => x.line);
    const before = lines(missedChanges(text, parseInstructions(text).instructions));
    const all = parseInstructions(text, { missed: true }).instructions;
    assert.ok(before.length, `передумова: є що називати — ${text}`);
    assert.deepEqual(all.filter((x) => x.missed).map((x) => x.line), before, text);
    assert.deepEqual(lines(missedChanges(text, all)), [], text);
  }
});

test('порівняльна таблиця (make_comparison_table): нерозібрані рядки — у «До таблиці не увійшли», а не мовчки', async () => {
  const v = tableReportView(await makeComparisonTable({ text: UNPARSED.join('\n'), client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.deepEqual(v.unplaced.map((x) => x.line), UNPARSED_LINES);
  const t = tableReportText(v);
  for (const line of UNPARSED_LINES) assert.match(t, new RegExp(`• рядок ${line} — [^\\n]*не перевірено`, 'u'), `рядок ${line}`);
});

test('нерозібраний рядок вище за розібрану зміну — у переліках на своєму місці: check_amendments, таблиця, наслідки змін', async () => {
  // Рядок 2 — запис «не розібрано» (номер після розібраних), рядок 3 — розібрана зміна, якої сервер не розпізнав.
  const text = [`1. Внести до ${REGISTER_ACT}, такі зміни:`, '1) визнати пункт 10 таким, що втратив чинність;', '2) пункт 4 переставити;', '3) пункт 9 виключити.'].join('\n');
  const rep = await checkAmendments({ text, client: stubClient(), index: makeIndex(), dicts: DICTS });
  assert.deepEqual(rep.results.map((x) => [x.ins.line, x.ins.n]), [[2, 3], [3, 1], [4, 2]], 'номери розібраних — як були, порядок — за рядками');
  assert.deepEqual(reportView(rep).unrecognized.map((x) => x.line), [2, 3]);
  const table = tableReportView(await makeComparisonTable({ text, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.deepEqual(table.unplaced.map((x) => x.line), [2, 3]);
  const effects = effectsView(await checkAmendmentEffects({ text, client: stubClient(), index: makeIndex(), dicts: DICTS, links: { table: parseLinks(Buffer.from('from,to,typ,vid\n')) }, linksState: 'ready' }));
  assert.deepEqual(effects.unverified.map((x) => x.line).filter((l) => l < 4), [2, 3]);
});

// ─── Задача 155: рядок таблиці до зміни, якої сервер не розібрав, — «не застосовано», а не «не збігається» ─────────

const P3_376 = "3. Держатель Реєстру - Мін'юст, який розробляє організаційні та методологічні принципи ведення Реєстру, приймає рішення про включення нормативно-правових актів до Реєстру, здійснює їх опрацювання, ідентифікацію, класифікацію, відповідає за автентичність та контрольний стан еталонних текстів, забезпечує внесення нормативно-правових актів до еталонного фонду і його збереження та здійснює контроль за наданням інформації з Реєстру.";
const P5_376 = '5. Користувачі Реєстру - будь-які юридичні і фізичні особи, які мають доступ до інформаційного фонду Реєстру.';
const P5_NEW = '5. Користувачі Реєстру - будь-які юридичні і фізичні особи, які мають доступ до вигаданого фонду Реєстру.';
// Рядок 2 сервер не прив'язує до жодного акта («зазначеного Порядку» без реквізитів) — і цієї зміни не застосовує.
const UNBOUND_PROJECT = [
  `1. У пункті 3 ${REGISTER_ACT}, слова «методологічні принципи» замінити словами «методичні засади».`,
  '2. Пункт 5 зазначеного Порядку викласти в такій редакції:',
  `«${P5_NEW}».`,
];
const UNBOUND_TABLE = [
  'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
  'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376',
  `${P3_376}\t${P3_376.replace('методологічні принципи', 'методичні засади')}`,
  `${P5_376}\t${P5_NEW}`,
].join('\n');

test('таблиця: рядок до зміни, яку сервер не розібрав і не прив\'язав до акта, — «не застосовано», а не «не збігається»; пункт 3 звірено', async () => {
  const rep = await checkAmendments({ text: UNBOUND_PROJECT.join('\n'), table: UNBOUND_TABLE, client: stubClient(), index: makeIndex(), dicts: DICTS });
  const v = reportView(rep);
  assert.deepEqual(v.items.map((x) => [x.line, x.status]), [[1, 'ok']], 'передумова: зміну до п. 3 застосовано');
  assert.deepEqual(v.unrecognized.map((x) => [x.line, x.nreg]), [[2, null]], 'передумова: рядок 2 не прив\'язано до акта');
  const [b] = rep.table.blocks;
  const byLine = new Map(b.result.items.map((x) => [x.line, x.status]));
  assert.equal(byLine.get(4), 'not_applied', 'права колонка п. 5 — до незастосованої зміни');
  assert.ok(!byLine.has(3), 'п. 3 збігається');
  const [tb] = v.table.blocks;
  assert.equal(tb.notApplied, 1);
  assert.deepEqual(tb.items, []);
  const t = reportText(v);
  assert.doesNotMatch(t, /рядок таблиці 4 [^\n]*не збігається/u);
  assert.match(t, /Ще 1 абз\. нової редакції з таблиці стосуються змін, які сервер не застосував/u);
});

test('таблиця: без нерозібраного рядка та сама нова редакція п. 5 — розбіжність, як і досі', async () => {
  const text = UNBOUND_PROJECT[0];
  const v = reportView(await checkAmendments({ text, table: UNBOUND_TABLE, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.equal(v.unrecognized.length, 0);
  const [tb] = v.table.blocks;
  assert.deepEqual(tb.items.map((x) => [x.line, x.status]), [[4, 'differs']]);
  assert.equal(tb.notApplied, 0);
  assert.match(reportText(v), /рядок таблиці 4 \(«[^»]+»\): не збігається з текстом після застосування змін з проєкту/u);
});

test('таблиця без назви акта, проєкт містить нерозібрані рядки: сказано, з яким актом звірено, і що це треба перевірити', async () => {
  const table = ['ПОРІВНЯЛЬНА ТАБЛИЦЯ', `${P3_376}\t${P3_376.replace('методологічні принципи', 'методичні засади')}`, `${P5_376}\t${P5_NEW}`].join('\n');
  const v = reportView(await checkAmendments({ text: UNBOUND_PROJECT.join('\n'), table, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const [tb] = v.table.blocks;
  assert.equal(tb.implicit, true);
  assert.equal(tb.implicitUnsure, true);
  const t = reportText(v);
  assert.match(t, /• [^\n]*\(376-2001-п, редакція від 11\.10\.2025[^\n]*\n {2}Назви акта в таблиці не знайдено — таблицю звірено з актом, який змінює проєкт; текст змін містить рядки, які сервер не розібрав чи не прив'язав до акта, — перевірте, чи таблиця стосується саме цього акта\./u);
  assert.doesNotMatch(t, /інших змінюваних актів у тексті змін немає/u);
  // Без нерозібраних рядків — як і досі.
  const plain = reportView(await checkAmendments({ text: UNBOUND_PROJECT[0], table, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.equal(plain.table.blocks[0].implicitUnsure, false);
  assert.match(reportText(plain), /\(інших змінюваних актів у тексті змін немає\)/u);
});

test('make_comparison_table: помилка в документі «перевірте, чи це той документ» — застереження з обома назвами і в таблиці, і в переліку', async () => {
  const v = tableReportView(await makeComparisonTable({ text: SIMILAR_HEAD, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const t = tableReportText(v);
  const item = t.split('\n').find((l) => /^• зміна № 4 /u.test(l));
  assert.ok(item, t);
  assert.match(item, /немає такого елемента — .*; перевірте, чи це той документ: у заголовку документа змін — «Порядку ведення .* користування ним у вигаданих органах», у постанові — «Порядку ведення .* користування ним»$/u);
  // Позначка в самій таблиці — з тим самим застереженням.
  const marks = v.blocks.flatMap((b) => b.rows).filter((r) => r.instructions?.includes(4)).flatMap((r) => r.right).map((x) => (typeof x === 'string' ? x : x.plain || x.md));
  assert.match(marks.join(' '), /Не складено автоматично: зміна № 4 — немає такого елемента \(.*\); перевірте, чи це той документ: у заголовку документа змін — «.*у вигаданих органах», у постанові — «.*користування ним»/u);
});

// ─── Задача 185: пояснення про перенумерацію у звіті — повністю, скорочується лише назва документа ─────────────

const NOTE_185 = ' (у тексті змін — пункт 17, з урахуванням перенумерації)';
const NAME_185 = 'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним';
// Третя зміна — до пункту 17 у нових номерах, тобто до чинного пункту 18.
const renumbered185 = async (words) => {
  const text = [`Внести до ${REGISTER_ACT}, такі зміни:`, '1) пункт 17 виключити.', "У зв'язку з цим пункт 18 вважати пунктом 17;", `2) у пункті 17 слова «${words}» виключити.`].join('\n');
  const v = reportView(await checkAmendments({ text, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  // Передумова: задовгі і весь елемент, і частина до пояснення; у структурованих даних елемент повний.
  const { element } = v.items[2];
  assert.equal(element, `пункт 18 (${NAME_185})${NOTE_185}`);
  assert.ok(element.length - NOTE_185.length > 90, 'передумова: частина до пояснення довша за 90 знаків');
  return v;
};
const lineOf = (t, start) => t.split('\n').find((l) => l.startsWith(start)) || '';
// Назву документа скорочено («…»), а пояснення одразу за нею — повне.
const assertNote185 = (line, t) => {
  assert.ok(line.includes(`…${NOTE_185}`), line || t);
  assert.ok(!line.includes(NAME_185), line);
};

test('check_amendments: у таблиці пояснення про перенумерацію — повністю, скорочено лише назву документа', async () => {
  const v = await renumbered185('Верховний Суд');
  assert.equal(v.items[2].status, 'ok');
  const t = reportText(v);
  const row = lineOf(t, '| 3 | 4 |');
  assertNote185(row, t);
  assert.ok(row.includes(`${NOTE_185} (att_1__point_18) |`), row);
});

test('check_amendments: у «Потребують уваги» пояснення про перенумерацію — повністю', async () => {
  const v = await renumbered185('вигадані слова');
  assert.equal(v.items[2].status, 'no_words');
  const t = reportText(v);
  assertNote185(lineOf(t, '• № 3 (рядок 4) — '), t);
});

test('check_amendments: у «Майбутні редакції» пояснення про перенумерацію — повністю', async () => {
  const v = await renumbered185('Верховний Суд');
  v.items[2].future = ['редакція від 01.01.2030: елемент ЗМІНЮЄТЬСЯ'];
  const t = reportText(v);
  assertNote185(lineOf(t, '• № 3 — '), t);
});

test('check_amendments: без перенумерації задовгий елемент скорочено, як і досі', async () => {
  const v = await renumbered185('Верховний Суд');
  const [first] = v.items;
  assert.ok(first.element.length > 90);
  const el = lineOf(reportText(v), '| 1 | 2 |').split(' | ')[3].replace(/ \(att_1__point_17\)$/u, '');
  assert.equal(el, `${first.element.slice(0, 89)}…`);
});

// ─── «Не перевірено: немає тексту акта» — окремо від «не розпізнано» (#272) ───

test('тексту акта не отримано — «не перевірено: немає тексту акта», а не «не розпізнано»', async () => {
  const PLAN = '1. У Плані вигаданих заходів, затвердженому постановою Кабінету Міністрів України від 1 березня 2001 р. № 376:';
  const text = [PLAN, '1) пункт 2 виключити;', '2) пункт 3 виключити;', '3) пункт 4 переставити.',
    '2. У Порядку вигаданого обліку, затвердженому постановою Кабінету Міністрів України від 7 липня 2003 р. № 90909:', '1) пункт 5 виключити.'].join('\n');
  const v = reportView(await checkAmendments({ text, client: stubClient(), index: makeIndex(), dicts: DICTS, date: '20020101' }));
  assert.deepEqual([v.total, v.ok, v.unrecognizedCount, v.notChecked], [4, 0, 2, 2], JSON.stringify(v.unrecognized));
  // У переліку для програм — усі, яких не звірено; ті, яким бракує тексту, позначено.
  assert.deepEqual(v.unrecognized.map((x) => [x.line, Boolean(x.noText), x.label]), [
    [2, true, 'не перевірено: немає тексту акта'], [3, true, 'не перевірено: немає тексту акта'], [4, false, 'не розпізнано'], [6, false, 'не розпізнано'],
  ]);
  const t = reportText(v);
  assert.match(t, /не розпізнано або не перевіряється автоматично: 2; не перевірено, бо немає тексту акта: 2\.\n/);
  const block = (head) => t.split(`${head}\n`)[1]?.split('\n\n')[0].split('\n') ?? [];
  const noText = block('Не перевірено, бо немає тексту акта (зміни прочитано, а звірити їх немає з чим — перевірте вручну):');
  assert.deepEqual(noText.map((x) => x.replace(/@\d+/, '')), [
    '• рядок 2 — пункт 2 виключити: не вдалося перевірити: немає тексту 376-2001-п', '• рядок 3 — пункт 3 виключити: не вдалося перевірити: немає тексту 376-2001-п',
  ], t);
  // Зміна, якої не прочитано, лишається «не розпізнано» — зі своєю причиною; акт не визначено — теж.
  const manual = block('Не розпізнано або не перевіряється автоматично (перевірте вручну):');
  assert.match(manual[0], /^• рядок 4 — пункт 4 переставити: вид зміни не розпізнано/, t);
  assert.match(manual[1], /^• рядок 6 — пункт 5 виключити: акт не визначено: /, t);
});

test('текст затвердженого документа в базі Ради не наведено (подано окремим файлом) — теж «немає тексту», а не «не розпізнано»', async () => {
  const client = stubClient();
  const getText = client.getText;
  const act = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 23 квітня 2001 р. № 376', 'Київ', 'Про вигаданий облік', 'Кабінет Міністрів України постановляє:', '1. Затвердити Типовий договір вигаданого обліку, що додається.',
    'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 23 квітня 2001 р. № 376', 'ТИПОВИЙ ДОГОВІР', 'вигаданого обліку'].join('\n');
  client.getText = async (n, ed) => (n === '376-2001-п' ? { text: act, edition: ed } : getText(n, ed));
  const text = ['1. У Типовому договорі вигаданого обліку, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:', '1) пункт 5 виключити.'].join('\n');
  const v = reportView(await checkAmendments({ text, client, index: makeIndex(), dicts: DICTS }));
  assert.deepEqual([v.total, v.unrecognizedCount, v.notChecked], [1, 0, 1], JSON.stringify(v.unrecognized));
  assert.match(v.unrecognized[0].problems[0], /у базі Ради не наведено/);
  assert.match(reportText(v), /не розпізнано або не перевіряється автоматично: 0; не перевірено, бо немає тексту акта: 1\./);
});
