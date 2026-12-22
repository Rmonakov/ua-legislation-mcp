// Укази й статути, де статті записано «1. …», без слова «Стаття» (#203): «стаття 2 Указу» знаходиться, і сказано, як її записано.
// Постанова чи порядок — ні: там пункти, тож «перевірте». Без мережі; усі акти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { internalHits } from '../src/amendment-effects.js';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { draftAmendments, draftText, draftView } from '../src/draft-amendments.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { checkAmendments, reportText as amendmentsText, reportView as amendmentsView } from '../src/check-amendments.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { locate, parseStructure } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const DECREE = [
  'Указ', 'Президента України', 'Про вигадану раду', 'З метою розвитку вигаданої справи постановляю:',
  '1. Утворити вигадану раду.',
  '2. Раді:', '1) скласти план роботи;', '2) звітувати щороку.', 'Звіт ради оприлюднюють.',
  '3. Уряду забезпечити раду приміщенням.',
  '4. Цей Указ набирає чинності з дня його опублікування.',
  'Президент України', 'І.ПЕТРЕНКО', 'м. Київ', '1 березня 2023 року', '№ 93/2023',
];
const STATUTE = [
  'ЗАКОН УКРАЇНИ', 'Про вигаданий статут варти', 'Верховна Рада України постановляє:',
  '1. Затвердити Статут варти (додається).', '2. Цей Закон набирає чинності з дня його опублікування.',
  'Голова Верховної Ради України', 'І.ПЕТРЕНКО', '№ 9203-IX',
  'ЗАТВЕРДЖЕНО', 'Законом України', 'від 1 лютого 2023 року № 9203-IX',
  'СТАТУТ', 'варти',
  '1. Варта охороняє вигадані склади.',
  'Заохочення варти',
  '2. До вартових застосовують такі заохочення:', 'а) подяка;', 'б) грамота;', 'в) відпустка.',
  '3. Відпустку надають один раз на рік.', 'Про відпустку оголошують наказом.', 'Наказ зберігають рік.',
  'Обов’язки начальника варти',
  '4. Начальник варти перевіряє пости.',
];
const RULES = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 березня 2023 р. № 9204', 'Київ', 'Про затвердження Порядку ведення вигаданого обліку',
  'Кабінет Міністрів України постановляє:', '1. Затвердити Порядок ведення вигаданого обліку, що додається.',
  "Прем'єр-міністр України", 'І. ПЕТРЕНКО',
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 березня 2023 р. № 9204', 'ПОРЯДОК', 'ведення вигаданого обліку',
  ...Array.from({ length: 6 }, (_, i) => `${i + 1}. Журнал ${i + 1} веде рада.`),
];
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };
const act = (nreg, nazva, orgdat, orgnum, types, org, text) => ({ card: { nreg, nazva, status: 5, orgdat, orgnum, poddat: orgdat, types, org, eds: [{ datred: orgdat }] }, text: text.join('\r\n') });
const ACTS = {
  '93/2023': act('93/2023', 'Про вигадану раду', 20230301, '93/2023', '3', 3, DECREE),
  '9203-20': act('9203-20', 'Про вигаданий статут варти', 20230201, '9203-IX', '1', 1, STATUTE),
  '9204-2023-п': act('9204-2023-п', 'Про затвердження Порядку ведення вигаданого обліку', 20230301, '9204', '2', 2, RULES),
};
const deps = () => {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-bare-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT, '9000301\t93/2023\tПро вигадану раду\t5\t3\t3:20230301:93/2023\t\t1\t20230301', '9000302\t9203-20\tПро вигаданий статут варти\t5\t1\t1:20230201:9203-IX\t\t1\t20230201',
    '9000304\t9205-20\tПро вигаданий збір\t5\t1\t1:20230201:9205-IX\t\t1\t20230201',
    '9000305\t9207-20\tПро вигадану плату\t5\t1\t1:20230201:9207-IX\t\t1\t20230201',
    '9000303\t9204-2023-п\tПро затвердження Порядку ведення вигаданого обліку\t5\t2\t2:20230301:9204\t\t1\t20230301'].join('\r\n')));
  const client = { dicts: async () => DICTS, peekCard: () => null, hasText: () => true, getCard: async (n) => ACTS[n].card, getText: async (n, ed) => ({ text: ACTS[n].text, edition: String(ed || ACTS[n].card.orgdat), card: ACTS[n].card }) };
  return { client, index, dicts: DICTS, date: '20260601' };
};
const show = (x) => JSON.stringify(x, (k, v) => (['edit', 'info'].includes(k) ? undefined : v), 1);
const UKAZ = 'Указу Президента України від 1 березня 2023 р. № 93/2023 «Про вигадану раду»';
const check = async (text) => {
  const rep = await checkReferences({ text, ...deps() });
  return { out: reportText(reportView(rep)), el: rep.rows.flatMap((r) => r.elements || []) };
};
const doc = (lines) => parseStructure(lines.join('\n'));

test('указ без жодної «Стаття N»: «стаття 2» знайдено, і сказано, що в тексті це «2.»', async () => {
  const { out, el } = await check(`Рада звітує відповідно до статті 2 ${UKAZ}.`);
  assert.deepEqual([el[0]?.found, el[0]?.eId], [true, 'art_2'], show(el));
  assert.match(out, /статті 2: є — у тексті це «2\.», слова «Стаття» немає/);
  const more = await check(`Рада звітує відповідно до пункту 2 статті 2 ${UKAZ} та частини другої статті 2 ${UKAZ}.`);
  assert.deepEqual(more.el.map((e) => e.eId), ['art_2__para_1__point_2', 'art_2__para_2'], show(more.el));
  // Чого в указі немає, того немає.
  const none = await check(`Рада звітує відповідно до статті 9 ${UKAZ}.`);
  assert.deepEqual([none.el[0].found, none.el[0].unverifiable], [false, false], show(none.el));
  assert.match(none.out, /Наявні статті: 1, 2, 3, 4\. Статті тут записано без слова «Стаття»/i);
  // «Пункт 2 Указу» — як і раніше.
  assert.equal(locate(doc(DECREE), 'пункт 2').eId, 'point_2');
});

test('get_act_text: article і element знаходять таку статтю й кажуть, як її записано', async () => {
  const { client, index } = deps();
  const server = createMcpServer({ client, index, links: new LinksStore(client, { cacheDir: os.tmpdir() }) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(b);
  try {
    for (const args of [{ article: '2' }, { element: 'стаття 2' }]) {
      const t = (await mcp.callTool({ name: 'get_act_text', arguments: { nreg: '93/2023', ...args } })).content.map((c) => c.text).join('\n');
      assert.match(t, /Елемент: Стаття 2 \(«2\.» без слова «Стаття»\)/, t);
      assert.match(t, /скласти план роботи/);
      assert.doesNotMatch(t, /Уряду забезпечити/);
    }
    const t = (await mcp.callTool({ name: 'get_act_text', arguments: { nreg: '9204-2023-п', element: 'стаття 5 Порядку' } })).content.map((c) => c.text).join('\n');
    assert.match(t, /немає статей, є пункт 5/);
    assert.doesNotMatch(t, /Журнал 5 веде/);
    const byArticle = (await mcp.callTool({ name: 'get_act_text', arguments: { nreg: '9204-2023-п', article: '5' } })).content.map((c) => c.text).join('\n');
    assert.match(byArticle, /Статтю «5» не знайдено\. В акті немає рядків «Стаття N»: можливо, це пункт — спробуйте element «пункт 5» або «пункт 5 Порядку»/);
    const own = (await mcp.callTool({ name: 'get_act_text', arguments: { nreg: '9204-2023-п', article: '1' } })).content.map((c) => c.text).join('\n');
    assert.match(own, /Статтю «1» не знайдено\. В акті[^\n]* немає статей, є пункт 1/);
    // В указі статті є, просто не ця.
    const none = (await mcp.callTool({ name: 'get_act_text', arguments: { nreg: '93/2023', article: '9' } })).content.map((c) => c.text).join('\n');
    assert.match(none, /Статтю «9» не знайдено\. Перевірте номер/);
    assert.doesNotMatch(byArticle, /Журнал 5 веде/);
  } finally {
    await mcp.close();
  }
});

test('check_amendments: зміни до статей указу застосовуються, у звіті — як статтю записано', async () => {
  const text = [`Внести до ${UKAZ} такі зміни:`, '1) у статті 1 слово «вигадану» замінити словом «громадську»;', '2) частину другу статті 2 викласти в такій редакції:', '«Звіт ради оприлюднюють на сайті.»;',
    '3) частину першу статті 3 викласти в такій редакції:', '«Уряду забезпечити раду кімнатою.»;', '4) статтю 9 виключити.'].join('\n');
  const rep = await checkAmendments({ text, ...deps() });
  const out = amendmentsText(amendmentsView(rep));
  assert.match(out, /\| стаття 1 \(art_1\); у тексті — «1\.» без слова «Стаття» \|/);
  const rs = applyAll(doc(DECREE), parseInstructions(text).instructions, { edition: '20230301' });
  assert.deepEqual(rs.map((r) => r.status), ['ok', 'ok', 'ok', 'no_element'], show(rs));
  assert.equal(rs[0].newText, '1. Утворити громадську раду.');
  assert.equal(rs[1].newText, 'Звіт ради оприлюднюють на сайті.');
  assert.equal(rs[2].newText, '3. Уряду забезпечити раду кімнатою.'); // номер статті лишається
  // Те саме з номером статті в новій редакції: частина перша статті 3 і починається з «3.».
  const own = (body) => applyAll(doc(DECREE), parseInstructions([`Внести до ${UKAZ} такі зміни:`, '1) частину першу статті 3 викласти в такій редакції:', body].join('\n')).instructions, { edition: '20230301' })[0];
  assert.deepEqual([own('«3. Уряду забезпечити раду кімнатою.».').status, own('«3. Уряду забезпечити раду кімнатою.».').newText], ['ok', '3. Уряду забезпечити раду кімнатою.']);
  assert.equal(own('«4. Уряду забезпечити раду кімнатою.».').status, 'numbering');
});

test('нова стаття указу: місце й номер — за сусідніми «N.»', () => {
  const run = (...l) => applyAll(doc(DECREE), parseInstructions([`Внести до ${UKAZ} такі зміни:`, ...l].join('\n')).instructions, { edition: '20230301' })[0];
  const end = run('1) доповнити статтею 5 такого змісту:', '«5. Контроль покласти на раду.».');
  assert.equal(end.status, 'ok', show(end));
  assert.match(end.newText, /набирає чинності з дня його опублікування\.\n5\. Контроль покласти на раду\./);
  const mid = run('1) після статті 2 доповнити статтею 2-1 такого змісту:', '«2-1. Рада працює безоплатно.».');
  assert.equal(mid.status, 'ok', show(mid));
  assert.match(mid.newText, /оприлюднюють\.\n2-1\. Рада працює безоплатно\.\n3\. Уряду/);
  assert.equal(run('1) доповнити статтею 7 такого змісту:', '«7. Контроль покласти на раду.».').status, 'numbering');
});

test('статут, затверджений законом: стаття, її частина й пункт з літерою — у статуті, а не в законі', () => {
  const d = doc(STATUTE);
  const found = (ref) => {
    const l = locate(d, ref);
    assert.equal(l.found, true, `${ref}: ${l.error}`);
    return l;
  };
  assert.deepEqual([found('стаття 3 Статуту').eId, found('стаття 3 Статуту').text.split('\n').length], ['att_1__art_3', 3]);
  assert.equal(found('частина друга статті 3 Статуту').text, 'Про відпустку оголошують наказом.');
  assert.equal(found('пункт «в» статті 2 Статуту').text, 'в) відпустка.');
  // Стаття 2 є і в законі («2. Цей Закон …»), але названо Статут.
  assert.match(found('стаття 2 Статуту').text, /заохочення/);
  // Підзаголовок між статтями — не частина попередньої статті.
  assert.equal(found('стаття 1 Статуту').text, '1. Варта охороняє вигадані склади.');
  assert.equal(locate(d, 'частина четверта статті 3 Статуту').found, false);
  // Документа не названо: стаття 3 є лише в статуті — «перевірте», а не «є».
  const unnamed = locate(d, 'стаття 3');
  assert.deepEqual([unnamed.found, unnamed.unverifiable], [false, true], show(unnamed.path));
  assert.match(unnamed.error, /У самому акті статті 3 немає, є в документі «Статут варти»/);
  assert.equal(locate(d, 'стаття 9').unverifiable, undefined);
  assert.equal(locate(d, 'стаття 99 Статуту').found, false);
});

test('check_references: названо статут — береться статут; названо закон, а стаття лише в статуті — сказано, у якому документі', async () => {
  const LAW = 'Закону України «Про вигаданий статут варти» від 1 лютого 2023 року № 9203-IX';
  const { el } = await check(`Відпустку надають відповідно до частини першої статті 3 Статуту варти, затвердженого Законом України від 1 лютого 2023 року № 9203-IX, та статті 2 Статуту варти, затвердженого Законом України від 1 лютого 2023 року № 9203-IX.`);
  assert.deepEqual(el.map((e) => [e.eId, e.bareArticle]), [['att_1__art_3__para_1', '3'], ['att_1__art_2', '2']], show(el));
  const law = await check(`Відпустку надають відповідно до статті 3 ${LAW}.`);
  assert.deepEqual([law.el[0].found, law.el[0].unverifiable], [false, true], show(law.el));
  assert.match(law.out, /статті 3: перевірте — у самому акті її немає, є в документі «Статут варти»/);
  // Стаття 1 є в самому законі; частини п'ятої в ній немає — і статут тут ні до чого.
  const own = await check(`Статут затверджено відповідно до статті 1 ${LAW} та частини другої статті 1 ${LAW}.`);
  assert.deepEqual(own.el.map((e) => [e.found, e.eId, Boolean(e.unverifiable)]), [[true, 'art_1', false], [false, undefined, false]], show(own.el));
  // Зміна до закону не стає мовчки на статут.
  const change = (target) => applyAll(doc(STATUTE), parseInstructions([`Внести до ${target} такі зміни:`, '1) у статті 3 слово «зберігають» замінити словом «тримають»;', '2) статтю 3 виключити.'].join('\n')).instructions, { edition: '20230201' }).map((r) => r.status);
  assert.deepEqual(change(LAW), ['unrecognized', 'unrecognized']);
  assert.equal(change('Статуту варти, затвердженого Законом України від 1 лютого 2023 року № 9203-IX,')[0], 'ok');
});

test('гриф одним рядком («ЗАТВЕРДЖЕНО Указом …»): пункт Положення — не стаття указу', () => {
  const lines = [...DECREE.slice(0, 11), 'Президент України І.ПЕТРЕНКО', 'ЗАТВЕРДЖЕНО Указом Президента України від 1 березня 2023 року № 93/2023', 'ПОЛОЖЕННЯ', 'про вигадану раду', ...Array.from({ length: 6 }, (_, i) => `${i + 1}. Склад ${i + 1} охороняє варта.`)];
  for (const text of [lines, lines.filter((l) => !/ЗАТВЕРДЖЕНО|І\.ПЕТРЕНКО/.test(l))]) {
    const d = doc(text);
    for (const ref of ['стаття 5', 'стаття 5 Указу']) assert.equal(locate(d, ref).found, false, ref);
    assert.match(locate(d, 'стаття 2').text, /скласти план роботи/);
    assert.equal(locate(d, 'стаття 3').text, '3. Уряду забезпечити раду приміщенням.');
    assert.equal(locate(d, 'частина друга статті 3').found, false);
    const [r] = applyAll(d, parseInstructions([`Внести до ${UKAZ} такі зміни:`, '1) у статті 5 слово «варта» замінити словом «рада».'].join('\n')).instructions, { edition: '20230301' });
    assert.notEqual(r.status, 'ok', show(r));
    // Нова стаття указу — після статті 4, а не після пунктів Положення.
    const [add] = applyAll(d, parseInstructions([`Внести до ${UKAZ} такі зміни:`, '1) доповнити статтею 5 такого змісту:', '«5. Контроль покласти на раду.».'].join('\n')).instructions, { edition: '20230301' });
    assert.equal(add.status, 'ok', show(add));
    assert.match(add.newText, /набирає чинності з дня його опублікування\.\n5\. Контроль покласти на раду\./);
  }
});

test('указ затвердив два документи: «стаття 9», якої немає, — «немає», а пункти документів статтями не називаються', () => {
  const part = (word, n) => ['ЗАТВЕРДЖЕНО', 'Указом Президента України', 'від 1 березня 2023 року № 93/2023', word, 'про вигадані склади', ...Array.from({ length: n }, (_, i) => `${i + 1}. Склад ${i + 1} охороняє варта.`)];
  const d = doc([...DECREE, ...part('ПОЛОЖЕННЯ', 10), ...part('ПОРЯДОК', 10)]);
  const r = locate(d, 'стаття 9');
  assert.deepEqual([r.found, Boolean(r.unverifiable), Boolean(r.ambiguous)], [false, false, false], show(r.error));
  assert.equal(locate(d, 'стаття 2').eId, 'art_2');
});

test('рядок нового тексту в указі («6. …» перед «2. …») — не стаття 6', () => {
  const d = doc([...DECREE.slice(0, 4), '1. Внести до Указу про іншу раду такі зміни:', 'пункт 5 викласти в такій редакції:', '«5. Рада діє.', '6. Рада звітує;', '2. Цей Указ набирає чинності з дня його опублікування.']);
  const r = locate(d, 'стаття 6');
  assert.deepEqual([r.found, r.unverifiable], [false, true], r.path || r.error);
  assert.match(r.error, /рядок «6\.», але він стоїть не за порядком номерів/);
  assert.equal(locate(d, 'стаття 2').found, true);
});

test('нумерація почалася знову (додаток без грифа) чи закон про внесення змін без розділів — «перевірте», а не «є»', () => {
  const annex = doc([...DECREE, 'ДОДАТОК', 'до Указу Президента України', ...Array.from({ length: 6 }, (_, i) => `${i + 1}. Склад ${i + 1} охороняє варта.`)]);
  const amending = (what) => doc(['ЗАКОН УКРАЇНИ', `Про внесення ${what} до вигаданого закону`, 'Верховна Рада України постановляє:', '1. Внести зміни до вигаданого закону.', '2. Цей Закон набирає чинності з дня його опублікування.']);
  for (const [d, ref, error] of [[annex, 'стаття 6', /Серед статей акта статті 6 немає, є пункт 6 далі в тексті/], ...['змін', 'зміни', 'доповнень', 'доповнення'].map((w) => [amending(w), 'стаття 1', /немає статей, є пункт 1/])]) {
    const r = locate(d, ref);
    assert.deepEqual([r.found, r.unverifiable], [false, true], `${ref}: ${r.path || r.error}`);
    assert.match(r.error, error);
  }
});

test('названо інший документ, якого указ не затверджував, — не стаття самого указу', async () => {
  const two = doc([...DECREE, ...['ПОЛОЖЕННЯ', 'ПОРЯДОК'].flatMap((w) => ['ЗАТВЕРДЖЕНО', 'Указом Президента України', 'від 1 березня 2023 року № 93/2023', w, 'про вигадані склади', '1. Склад охороняє варта.'])]);
  for (const d of [two, doc(DECREE)]) for (const title of ['Доктрини вигаданої безпеки', 'Кодексу честі вартового', 'Засад вигаданої політики']) assert.equal(locate(d, 'стаття 3', { title }).found, false, title);
  for (const title of ['Указу Президента України', 'Про вигадану раду', '«Про вигадану раду»', 'ЗУ «Про вигадану раду»']) assert.equal(locate(two, 'стаття 3', { title }).eId, 'art_3', title);
  // Те саме, коли посилання подано повністю (get_act_text): слово «Указом» — не про статтю указу.
  for (const name of ['Доктрини вигаданої безпеки, затвердженої', 'Кодексу честі вартового, затвердженого', 'Умов постановки на облік, затверджених', 'Кодексу законів про вигадане, затвердженого']) {
    for (const d of [two, doc(DECREE)]) assert.equal(locate(d, `стаття 3 ${name} Указом Президента України`).found, false, name);
  }
  for (const ref of ['стаття 3 Указу', 'стаття 3 Указу Президента України', 'стаття 3 цього Указу', 'стаття 3 Указу Президента України «Про вигадану раду»']) assert.equal(locate(two, ref).eId, 'art_3', ref);
  const { el } = await check('Раду утворено відповідно до статті 3 Доктрини вигаданої безпеки, затвердженої Указом Президента України від 1 березня 2023 р. № 93/2023.');
  assert.notEqual(el[0]?.found, true, show(el));
});

test('поруч стоїть відірвана цифра, а в акті є й стаття з нею («2.» і «21.», тобто 2¹) — «перевірте номер», а не «є» чи «можна застосувати»', async () => {
  const LAW = 'Закону України «Про вигаданий збір» від 1 лютого 2023 року № 9205-IX';
  const lines = ['ЗАКОН УКРАЇНИ', 'Про вигаданий збір', 'Верховна Рада України постановляє:', '1. Збір сплачує громада.', '2. Збір сплачують щороку.', '21. Збір вносять готівкою.',
    '{Закон доповнено статтею 21 згідно із Законом № 9206-IX від 01.02.2024}', '3. Цей Закон набирає чинності з дня його опублікування.'];
  const run = (...x) => applyAll(doc(lines), parseInstructions([`Внести до ${LAW} такі зміни:`, ...x].join('\n')).instructions, { edition: '20240201' });
  const [torn] = run('1', '1) статтю 2 викласти в такій редакції:', '«2. Збір вносять карткою.».');
  assert.equal(torn.status, 'unrecognized', show(torn));
  assert.match(torn.problems.join(' '), /перевірте номер: в акті є й стаття 2¹.*поруч окремо стоїть «1»/);
  // Цифра стоїть над заголовком «У статті 2:», а не біля самої зміни.
  const above = run('1', '1. У статті 2:', '1) частину першу викласти в такій редакції:', '«2. Збір вносять карткою.»;', '2) доповнити частиною другою такого змісту:', '«Збір повертають.».');
  assert.deepEqual(above.map((r) => r.status), ['unrecognized', 'unrecognized'], show(above));
  assert.match(above[0].problems.join(' '), /перевірте номер: в акті є й .*статт[яі] 2¹.*поруч окремо стоїть «1»/);
  assert.equal(run('1. У статті 2:', '1) частину першу викласти в такій редакції:', '«2. Збір сплачують щомісяця.».')[0].status, 'ok');
  // Кілька статей в одній зміні: сумнівна друга.
  assert.deepEqual(run('1', '1) у статтях 1 і 2 слово «Збір» замінити словом «Внесок»;').map((r) => r.status), ['ok', 'unrecognized']);
  // Кілька статей замінюють однією зміною: 2¹ стосується лише другої з них.
  const SWAP = ['1) статті 1 і 2 замінити статтями 1 та 2 такого змісту:', '«1. Збір сплачує область.', '2. Збір вносять карткою.».'];
  assert.deepEqual([run('1', ...SWAP), run(...SWAP)].map((x) => x.map((r) => r.status)), [['unrecognized'], ['ok']]);
  // «Перевірте, чи це той елемент» лишається з обома текстами, застереження про номер додано.
  const LONG = ['ЗАКОН УКРАЇНИ', 'Про вигаданий збір', 'Верховна Рада України постановляє:', '1. Збір сплачує громада.',
    '2. Збирач: веде облік квитанцій за вигаданий збір у паперовому журналі громади;', 'контролює чистоту приміщень вигаданого складу, їдальні та господарських служб;',
    'готує щорічний звіт про надходження вигаданого збору до бюджету громади.', '21. Збирач:', 'веде журнал;', 'готує звіт.', '3. Цей Закон набирає чинності з дня його опублікування.'];
  const [el] = applyAll(doc(LONG), parseInstructions([`Внести до ${LAW} такі зміни:`, '1', '1) абзац третій статті 2 викласти в такій редакції:',
    '«контролює чистоту приміщень вигаданого складу, їдальні, пральні та господарських служб;».'].join('\n')).instructions, { edition: '20240201' });
  assert.equal(el.status, 'check_element', show(el));
  assert.ok(el.oldText && el.newText, show(el));
  assert.match(el.problems.join(' '), /перевірте номер: в акті є й .*стат\S+ 2¹/);
  // Цифри поруч немає або статті з нею немає — зміна до статті 2.
  assert.equal(run('1) статтю 2 викласти в такій редакції:', '«2. Збір сплачують щомісяця.».')[0].status, 'ok');
  assert.equal(run('5', '1) статтю 2 викласти в такій редакції:', '«2. Збір сплачують щомісяця.».')[0].status, 'ok');
  ACTS['9205-20'] = act('9205-20', 'Про вигаданий збір', 20230201, '9205-IX', '1', 1, lines);
  const near = await check(`Збір вносять відповідно до\n1\nстатті 2 ${LAW}.`);
  assert.deepEqual([near.el[0].found, near.el[0].unverifiable, near.el[0].lostSup], [false, true, 'стаття 2¹'], show(near.el));
  // Довідка не каже, що статті 2 немає: є обидві.
  assert.match(near.out, /загублено маленьку цифру номера .*: 1 \(рядки 3\)\. За написаним номером елемент є, але є й такий самий із маленькою цифрою — перевірте номер/);
  assert.doesNotMatch(near.out, /За написаним номером такого елемента немає/);
  // В одному тексті обидва випадки: тут «є обидва», а в законі зі словом «Стаття» за написаним номером немає — два речення, з рядком.
  const OTHER = 'Закону України «Про вигадану плату» від 1 лютого 2023 року № 9207-IX';
  ACTS['9207-20'] = act('9207-20', 'Про вигадану плату', 20230201, '9207-IX', '1', 1, ['ЗАКОН УКРАЇНИ', 'Про вигадану плату', 'Стаття 1. Платник', 'Плату вносить громада.', 'Стаття 2. Строк',
    'Плату вносять щороку.', 'Стаття 21. Спосіб', '1. Плату вносять готівкою.', '2. Плату вносять карткою.', '{Закон доповнено статтею 2-1 згідно із Законом № 9206-IX від 01.02.2024}', 'Стаття 3. Чинність', 'Закон набирає чинності.']);
  const both = await check(`Збір вносять відповідно до\n1\nстатті 2 ${LAW}.\n\nПлату вносять відповідно до\n1\nчастини другої статті 2 ${OTHER}.`);
  assert.deepEqual(both.el.map((e) => [e.found, e.lostSup]), [[false, 'стаття 2¹'], [false, 'стаття 2¹']], both.out);
  assert.match(both.out, /: 2 \(рядки 3, 7\)\. За написаним номером такого елемента немає, а з маленькою цифрою він є\. За написаним номером елемент є \(рядки 3\), але є й такий самий/);
  const plain = await check(`Збір вносять відповідно до статті 2 ${LAW}.`);
  assert.equal(plain.el[0].found, true, show(plain.el));
});

test('ідентифікатор статті указу не веде в затверджений ним документ зі справжніми «Стаття N»', () => {
  const d = doc([...DECREE, 'ЗАТВЕРДЖЕНО', 'Указом Президента України', 'від 1 березня 2023 року № 93/2023', 'КОДЕКС', 'вигаданої ради', 'Стаття 1. Рада', 'Рада діє.', 'Стаття 2. Збори', 'Збори відкриті.']);
  const own = locate(d, 'стаття 2 Указу');
  assert.equal(own.eId, 'art_2', own.error);
  assert.equal(locate(d, own.eId).text, own.text);
  assert.match(locate(d, 'att_1__art_2').text, /Збори відкриті/);
});

test('акт зі справжніми «Стаття N»: «стаття 99» — «немає», хоч десь є рядок «99.»', () => {
  const law = doc(['ЗАКОН УКРАЇНИ', 'Про вигадане', 'Стаття 1. Рада', 'Рада діє.', 'Стаття 2. Перелік', 'До переліку належать:', '99. Журнали.', 'Стаття 3. Кінець', 'Кінець.']);
  const r = locate(law, 'стаття 99');
  assert.deepEqual([r.found, Boolean(r.unverifiable)], [false, false], show(r.error));
  // Те саме, коли «99.» — у затвердженому статуті, а статті є в самому законі.
  const both = doc(['ЗАКОН УКРАЇНИ', 'Про вигадане', 'Стаття 1. Статут', 'Затвердити Статут варти.', 'ЗАТВЕРДЖЕНО', 'Законом України', 'від 1 лютого 2023 року № 9-IX', 'СТАТУТ', 'варти', '98. Варта діє.', '99. Варта звітує.']);
  assert.equal(locate(both, 'стаття 99').found, false);
  assert.equal(locate(both, 'стаття 99 Статуту').found, true);
});

test('назва самого акта — не назва його статуту: «стаття 99 Закону «Про вигадане»» зі справжніми статтями — не «є»', () => {
  const both = doc(['ЗАКОН УКРАЇНИ', 'Про вигадане', 'Стаття 1. Статут', 'Затвердити Статут варти.', 'ЗАТВЕРДЖЕНО', 'Законом України', 'від 1 лютого 2023 року № 9-IX', 'СТАТУТ', 'варти', '98. Варта діє.', '99. Варта звітує.']);
  for (const title of ['Про вигадане', 'Закон України «Про вигадане»']) {
    const r = locate(both, 'стаття 99', { title });
    assert.equal(r.found, false);
    assert.doesNotMatch(r.error, /є пункт/);
  }
});

test('пункт розділу закону про внесення змін — не стаття; «Зміни до Статуту» й додаток до Статуту — не статут', () => {
  const law = doc(['ЗАКОН УКРАЇНИ', 'Про внесення змін до вигаданих законів', 'Верховна Рада України постановляє:', 'I. Внести зміни до таких законів України:', '1. У Законі України «Про вигадане» статтю 5 виключити.', '2. У Законі України «Про інше» статтю 7 виключити.',
    'II. Прикінцеві положення', '1. Цей Закон набирає чинності з дня його опублікування.']);
  assert.notEqual(locate(law, 'стаття 2').found, true);
  for (const heading of [['ЗМІНИ', 'до Статуту варти'], ['ДОДАТОК', 'до Статуту варти']]) {
    const d = doc(['ЗАКОН УКРАЇНИ', 'Про вигадане', 'Верховна Рада України постановляє:', '1. Затвердити зміни (додаються).', '№ 9-IX', 'ЗАТВЕРДЖЕНО', 'Законом України', 'від 1 лютого 2023 року № 9-IX', ...heading, '1. Перше.', '2. Друге.', '3. Третє.']);
    assert.notEqual(locate(d, 'стаття 3').found, true, heading[0]);
  }
});

test('постанова чи порядок: «стаття 5 Порядку» — «перевірте: статей немає, є пункт 5», а не мовчазне «є»', async () => {
  const KMU = 'Порядку ведення вигаданого обліку, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9204';
  const { out, el } = await check(`Журнал ведуть відповідно до статті 5 ${KMU}.`);
  assert.deepEqual([el[0].found, el[0].unverifiable, el[0].noArticles], [false, true, 'статей там немає, є пункт 5'], show(el));
  assert.match(out, /статті 5[^|\n]*: перевірте — статей там немає, є пункт 5/);
  assert.doesNotMatch(out, /НЕМАЄ/);
  const [a] = applyAll(doc(RULES), parseInstructions([`Внести до ${KMU}, такі зміни:`, '1) у статті 5 слово «рада» замінити словом «громада».'].join('\n')).instructions, { edition: '20230301' });
  assert.equal(a.status, 'unrecognized', show(a));
  assert.match(a.problems.join(' '), /немає статей, є пункт 5/);
  // Пункту 77 у Порядку теж немає.
  const none = locate(doc(RULES), 'стаття 77 Порядку');
  assert.deepEqual([none.found, Boolean(none.unverifiable)], [false, false], show(none.error));
});

test('примітки бази самі називають пункти документа статтями — «є»; «ст. 38» Відомостей чи стаття іншого закону — не доказ', () => {
  const rules = (note) => doc([...RULES.slice(0, 14), '1. Журнал веде рада.', '2. Архів веде громада.', note, '3. Архів відкритий.']);
  assert.equal(locate(rules('{Статтю 2 доповнено частиною другою згідно із Законом № 1-IX від 01.02.2024}'), 'стаття 3 Порядку').found, true);
  assert.equal(locate(rules('{Частину другу статті 2 виключено на підставі Закону № 1-IX від 01.02.2024}'), 'стаття 3 Порядку').found, true);
  // Описка бази серед приміток про пункти.
  const slip = doc([...RULES.slice(0, 14), '1. Журнал веде рада.', '{Пункт 1 в редакції Постанови КМ № 9 від 01.02.2024}', '2. Архів веде громада.', '{Абзац перший статті 2 із змінами, внесеними згідно з Постановою КМ № 9 від 01.02.2024}', '3. Архів відкритий.', '{Пункт 3 із змінами, внесеними згідно з Постановою КМ № 9 від 01.02.2024}']);
  assert.deepEqual([locate(slip, 'стаття 3 Порядку').found, locate(slip, 'стаття 3 Порядку').unverifiable], [false, true]);
  for (const note of ['{Із змінами, внесеними згідно із Законом № 1-IX від 01.02.2024, ВВР, 2024, № 7, ст.38}', '{Пункт 2 із змінами, внесеними згідно із статтею 5 Закону № 1-IX від 01.02.2024}', '{Пункт 2 виключено на підставі Постанови КМ № 9 від 01.02.2024}']) {
    const r = locate(rules(note), 'стаття 3 Порядку');
    assert.deepEqual([r.found, r.unverifiable], [false, true], note);
  }
});

test('сусідні інструменти: чернетка змін, порівняльна таблиця, посилання в самому акті, звіт проєкту', async () => {
  const draft = draftText(draftView(await draftAmendments({ nreg: '93/2023', changes: [{ element: 'стаття 3', text: '3. Уряду забезпечити раду кімнатою.' }], ...deps() })));
  assert.match(draft, /у статті 3 слово «приміщенням» замінити словом «кімнатою»/, draft);
  const text = [`Внести до ${UKAZ} такі зміни:`, '1) частину другу статті 2 викласти в такій редакції:', '«Звіт ради оприлюднюють на сайті.»;', '2) статтю 3 виключити.'].join('\n');
  const table = tableReportText(tableReportView(await makeComparisonTable({ text, ...deps() })));
  assert.match(table, /\| 2\. Раді:<br>…<br>Звіт ради оприлюднюють\. \| 2\. Раді:<br>…<br>Звіт ради оприлюднюють \*\*на сайті\*\*\. \|/);
  const project = projectText(projectView(await checkProject({ text, ...deps(), links: null })));
  assert.match(project, /на статтю 3, частину другу статті 2:/);
  // Стаття 3 статуту, на яку посилається сам статут.
  const own = doc([...STATUTE, '5. Відпустку, передбачену статтею 3 цього Статуту, оформлюють наказом.']);
  const l = locate(own, 'стаття 3 Статуту');
  const hits = internalHits(own, [{ kind: 'delete', eId: l.eId, path: l.path, n: 1, line: 1, hits: [] }]);
  assert.equal(hits.length, 1, show(hits.map((h) => h.ref)));
});
