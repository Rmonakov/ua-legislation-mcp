// Правило 8 CLAUDE.md: сервер не видає неперевірене за перевірене. Вади з повторного прогону висновків (14.12.2026):
// «елемента немає» в майбутній редакції через збитий розбір, «можна застосувати» за іншою лічбою абзаців, упевнені «є» і
// «НЕМАЄ» у check_references для абзаців після виключених. Без мережі.
// Тексти вигадані; будова — як у тексті бази Ради (лапки без пари, примітки про виключені абзаци).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { futureCheck } from '../src/check-amendments.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { draftAmendments, draftText, draftView } from '../src/draft-amendments.js';
import { IndexStore } from '../src/index-store.js';
import { futureEditionsCheck } from '../src/server.js';
import { locate, parseStructure, unparsedHeading } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const parsed = (text) => parseInstructions(text).instructions;
const show = (r) => JSON.stringify((Array.isArray(r) ? r : [r]).map((x) => ({ status: x.status, problems: x.problems })));

// Абзац, який закон про зміни доповнив, а портал переніс у текст акта з відкривальними лапками без пари («"Каталог …»).
// Пізніше в тексті трапляється непарна кількість лапок — раніше від «"Каталог» до неї все вважалося цитатою змін.
const LAW = (stray) => [
  'ЗАКОН УКРАЇНИ', 'Про вигадану службу',
  'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
  'Стаття 1. Каталог посад',
  '1. Каталог посад затверджує міністр.',
  `${stray}Каталог посад в апараті затверджує керівник апарату.`,
  '{Частину першу статті 1 доповнено новим абзацом згідно із Законом № 1-IX від 01.01.2026}',
  '2. Методику класифікації посад затверджує міністр.',
  'Стаття 2. Надбавки',
  '1. Надбавка за вислугу років встановлюється на рівні 2 відсотків посадового окладу.',
  '2. Розмір надбавки для посад категорій "А" і "Б" (категорія "В) визначає міністр.',
  'Стаття 3. Відпустки',
  '1. За кожний рік служби надається один день додаткової відпустки.',
  'Розділ II', 'ПРИКІНЦЕВІ ПОЛОЖЕННЯ',
  '1. Цей Закон набирає чинності з дня його опублікування.',
].join('\n');

test('лапки без пари на початку абзацу акта не роблять решту закону «цитатою змін»', () => {
  const doc = parseStructure(LAW('"'));
  for (const [ref, re] of [['частина перша статті 2', /^1\. Надбавка за вислугу/], ['частина перша статті 3', /^1\. За кожний рік/], ['пункт 1 розділу II', /^1\. Цей Закон набирає/]]) {
    const r = locate(doc, ref);
    assert.ok(r.found, `${ref}: ${r.error}`);
    assert.match(r.text, re, ref);
  }
  assert.match(locate(doc, 'частина перша статті 1').text, /Каталог посад в апараті/);
});

test('майбутня редакція зі збитим розбором: «не вдалося перевірити», а не «елемента немає»', async () => {
  const now = parseStructure(LAW(''));
  // Майбутня редакція, у якій розбір не виділяє статей 2 і 3 (тут — справжній цитований блок після «такого змісту:»,
  // що закривається лише в статті 3), хоча рядки з ними в тексті є.
  const futText = LAW('').replace('1. Каталог посад затверджує міністр.', '1. Каталог посад затверджує міністр такого змісту:').replace('Каталог посад в апараті', '"Каталог посад в апараті');
  const fut = parseStructure(futText);
  assert.equal(locate(fut, 'art_2__para_1').found, false, 'передумова: розбір майбутньої редакції не виділив статті 2');
  assert.equal(unparsedHeading(now, fut, 'art_2__para_1'), '1. Надбавка за вислугу років встановлюється на рівні 2 відсотків посадового окладу.');
  // Сама стаття (рядок заголовка короткий, але це заголовок статті).
  assert.equal(unparsedHeading(now, fut, 'art_3'), 'Стаття 3. Відпустки');
  // Справді виключена частина (стаття є, частини немає) — «немає» лишається.
  const cut = parseStructure(LAW('').replace(/\n2\. Методику класифікації[^\n]*/, ''));
  assert.equal(locate(cut, 'art_1__para_2').found, false);
  assert.equal(unparsedHeading(now, cut, 'art_1__para_2'), null);

  const client = { hasText: () => true, getText: async (nreg, ed) => ({ text: ed === '20270101' ? futText : LAW('').replace(/\n2\. Методику класифікації[^\n]*/, '') }) };
  const a = { nreg: '1-20', edition: '20260101', summary: { editions: [{ date: '20260101' }, { date: '20270101' }, { date: '20280101' }] }, results: [{ eId: 'art_2__para_1' }, { eId: 'art_1__para_2' }] };
  const [f1, f2] = await futureCheck({ client, a, doc: now, overBudget: () => false });
  // У тій редакції цитований блок захопив і частину другу статті 1: рядок з нею в тексті є — теж «не вдалося перевірити».
  assert.deepEqual(f1.unparsed, ['art_2__para_1', 'art_1__para_2']);
  assert.deepEqual(f1.missing, []);
  assert.match(f1.error, /не вдалося перевірити елементів: 2/);
  assert.deepEqual(f2.missing, ['art_1__para_2']);
  assert.deepEqual(f2.unparsed, []);
  assert.equal(f2.error, null);
});

test('майбутня редакція, де місце елемента неоднозначне: «не вдалося перевірити», а не «елемента немає»', async () => {
  const text = (...tail) => ['ЗАКОН УКРАЇНИ', 'Про вигадані гарантії', 'Стаття 28. Повноваження', 'До відання ради належать:', 'а) власні:', '1) ведення реєстру;', ...tail, 'Стаття 29. Прикінцева', '1. Цей Закон набирає чинності з дня опублікування.'].join('\n');
  const now = parseStructure(text('2) складання планів.'));
  // У майбутній редакції після останнього «2) …:» додано «а)», «б)»: де закінчується пункт «а», з тексту не видно.
  const future = text('2) складання планів:', 'а) річних;', 'б) місячних.');
  const r = locate(now, 'пункт «а» частини першої статті 28');
  assert.ok(r.found, r.error);
  assert.equal(locate(parseStructure(future), r.eId).ambiguous, true, 'передумова: у майбутній редакції межа пункту «а» непевна');
  const client = { hasText: () => true, getText: async () => ({ text: future }) };
  const said = await futureEditionsCheck({ client, nreg: '1-20', editions: [{ date: '20270101' }], mayRetry: () => () => true }, r, now);
  assert.match(said, /не вдалося перевірити — .*неоднозначно\. З тексту не видно, до чого належить «б\)»/);
  assert.doesNotMatch(said, /в редакції немає/);
  const a = { nreg: '1-20', edition: '20260101', summary: { editions: [{ date: '20260101' }, { date: '20270101' }] }, results: [{ eId: r.eId }] };
  const [f] = await futureCheck({ client, a, doc: now, overBudget: () => false });
  assert.deepEqual([f.unparsed, f.missing], [[r.eId], []]);
  assert.match(f.error, /не вдалося перевірити елементів: 1/);
});

// Пункт 2: чинні абзаци 1–4; за лічбою з виключеними (як у примітках порталу) — 1, 2, [3], 4, [5, 6], 7.
const ORDER_TEXT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 січня 2020 р. № 1', 'Київ', 'Про вигадану послугу', 'Кабінет Міністрів України постановляє:',
  '1. Затвердити Порядок звітування про вигадані послуги, що додається.', 'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 січня 2020 р. № 1',
  'ПОРЯДОК', 'звітування про вигадані послуги', '1. Цей Порядок визначає процедуру.',
  '2. Надавач послуг подає:', 'звіт за перше півріччя;', '{Абзац третій пункту 2 виключено на підставі Постанови КМ № 9 від 01.02.2021}',
  'звіт за рік;', '{Абзаци п’ятий і шостий пункту 2 виключено на підставі Постанови КМ № 9 від 01.02.2021}', 'Звіти оприлюднюють на сайті.',
  '3. Послуги безоплатні.',
].join('\n');
const ORDER = parseStructure(ORDER_TEXT);
const HEAD = '1. Внести до Порядку звітування про вигадані послуги, затвердженого постановою Кабінету Міністрів України від 1 січня 2020 р. № 1, такі зміни:';

test('абзац після виключених: зміна виконується за лічбою сервера — «перевірте лічбу абзаців», а не «можна застосувати»', () => {
  // Абзац 4 за лічбою сервера — «Звіти оприлюднюють …»; за лічбою з виключеними абзац 4 — «звіт за рік;», де цих слів немає.
  const [a] = applyAll(ORDER, parsed([HEAD, '1) в абзаці четвертому пункту 2 слова «на сайті» замінити словами «на офіційному вебсайті»;'].join('\n')), { edition: '20200101' });
  assert.equal(a.status, 'check_element', show(a));
  assert.equal(a.label, 'перевірте лічбу абзаців');
  assert.equal(a.edit, null, 'до чернетки (порівняльної таблиці) не йде');
  assert.match(a.problems.join(' '), /виключені абзаци \(3, 5, 6\)/);
  assert.match(a.problems.join(' '), /абзац 4 — «Звіти оприлюднюють на сайті\.»/);
  assert.match(a.problems.join(' '), /абзац 4 — чинний абзац 3 \(«звіт за рік;»\), і зміна там не виконується/);
  // За лічбою з виключеними абзац 3 — сам виключений.
  const [b] = applyAll(ORDER, parsed([HEAD, '1) в абзаці третьому пункту 2 слова «за рік» замінити словами «за календарний рік»;'].join('\n')), { edition: '20200101' });
  assert.equal(b.status, 'check_element', show(b));
  assert.match(b.problems.join(' '), /абзац 3 — виключений/);
  // До першого виключеного абзацу лічби збігаються — «можна застосувати».
  const [c] = applyAll(ORDER, parsed([HEAD, '1) в абзаці другому пункту 2 слова «перше півріччя» замінити словами «перший квартал»;'].join('\n')), { edition: '20200101' });
  assert.equal(c.status, 'ok', show(c));
  // draft_amendments: абзац називає сама людина, текст змін складає сервер — без попередження.
  const [d] = applyAll(ORDER, parsed([HEAD, '1) в абзаці четвертому пункту 2 слова «на сайті» замінити словами «на офіційному вебсайті»;'].join('\n')), { edition: '20200101', excludedCheck: false });
  assert.equal(d.status, 'ok', show(d));
});

test('get_act_text з element: абзац після виключених — підказка, що лічба може бути іншою', () => {
  const after = locate(ORDER, 'абзац четвертий пункту 2 Порядку');
  assert.ok(after.found, after.error);
  assert.match(after.text, /^Звіти оприлюднюють/);
  assert.match(after.scopeNote, /Перед цим абзацом .* є виключені абзаци/);
  const before = locate(ORDER, 'абзац другий пункту 2 Порядку');
  assert.ok(before.found, before.error);
  assert.equal(before.scopeNote, undefined);
});

test('draft_amendments: абзац після виключених — текст змін складено, але з попередженням про лічбу', async () => {
  const card = { nreg: '1-2020-п', nazva: 'Про вигадану послугу', status: 5, orgdat: 20200101, orgnum: '1', poddat: 20200101, types: '2', org: 2, eds: [{ datred: 20200101 }] };
  const client = { peekCard: () => card, hasText: () => true, getCard: async () => card, getText: async () => ({ text: ORDER_TEXT, edition: '20200101' }) };
  const v = draftView(await draftAmendments({ nreg: '1-2020-п', changes: [{ element: 'абзац четвертий пункту 2 Порядку', text: 'Звіти оприлюднюють на офіційному вебсайті.' }], client }));
  assert.equal(v.items[0].verified, true, JSON.stringify(v.items[0]));
  assert.match(v.items[0].note, /Перед цим абзацом .* є виключені абзаци/);
  assert.match(draftText(v), /результат збігається з наданою редакцією\.\n  Увага: Перед цим абзацом/);
});

test('вставка абзацу за неоднозначною лічбою не застосована — наступна зміна з номером після неї «не перевірено», а не помилка', () => {
  const rs = applyAll(ORDER, parsed([HEAD, '1) пункт 2 після абзацу четвертого доповнити новим абзацом такого змісту:', '«Звіти зберігають три роки.»;',
    '2) в абзаці п’ятому пункту 2 слово «зберігають» замінити словом «архівують».'].join('\n')), { edition: '20200101' });
  assert.equal(rs[0].label, 'перевірте лічбу абзаців', show(rs));
  assert.equal(rs[1].status, 'unrecognized', show(rs));
  assert.match(rs[1].problems.join(' '), /попередню вставку \(зміна № 1\) не застосовано/);
});

// ─── check_references: абзаци після виключених ─────────────────────────────

// Вигаданий закон за будовою пункту 28 розділу VI Бюджетного кодексу: чинних абзаців 3, ще два виключено.
const EXCLUDED_28 = [
  '{Абзац третій пункту 28 розділу II виключено на підставі Закону № 9001-IX від 01.02.2021}',
  '{Абзац четвертий пункту 28 розділу II виключено на підставі Закону № 9001-IX від 01.02.2021}',
];
const FUND_TEXT = (notes) => [
  'ЗАКОН УКРАЇНИ', 'Про вигаданий фонд', 'Стаття 1. Фонд', '1. Фонд є вигаданим.',
  'Розділ II', 'ПРИКІНЦЕВІ ТА ПЕРЕХІДНІ ПОЛОЖЕННЯ', '1. Цей Закон набирає чинності з дня його опублікування.',
  '28. Установити, що у вигаданому році:', 'кошти фонду розподіляє рада фонду;', ...notes, 'звіт фонду оприлюднюють на його сайті.',
  '29. Рада фонду звітує щороку.',
].join('\n');
const FUND_REF = 'Закону України від 1 січня 2020 р. № 9000-IX «Про вигаданий фонд»';
const ORDER_REF = 'Порядку звітування про вигадані послуги, затвердженого постановою Кабінету Міністрів України від 1 січня 2020 р. № 1,';

/** Звіт check_references щодо двох вигаданих актів: закону про фонд (текст — fund) і постанови з Порядком (ORDER_TEXT). */
async function checked(text, fund = FUND_TEXT(EXCLUDED_28)) {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-rule8-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([
    DOC_TXT,
    '9901\t9000-20\tПро вигаданий фонд\t5\t1\t1:20200101:9000-IX\t\t0\t20200101',
    '9902\t1-2020-п\tПро вигадану послугу\t5\t2\t2:20200101:1\t\t0\t20200101',
  ].join('\r\n')));
  const base = { status: 5, orgdat: 20200101, poddat: 20200101, eds: [{ datred: 20200101, pidstava: '' }] };
  const cards = {
    '9000-20': { ...base, nreg: '9000-20', nazva: 'Про вигаданий фонд', orgnum: '9000-IX', types: '1', org: 1 },
    '1-2020-п': { ...base, nreg: '1-2020-п', nazva: 'Про вигадану послугу', orgnum: '1', types: '2', org: 2 },
  };
  const client = {
    peekCard: () => null, hasText: () => false, getCard: async (n) => cards[n],
    getText: async (n, ed) => ({ text: n === '9000-20' ? fund : ORDER_TEXT, edition: String(ed), card: cards[n] }),
  };
  const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const v = reportView(await checkReferences({ text, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } }));
  return { v, elements: v.items.map((x) => x.elements).join(' | '), issues: v.items.flatMap((x) => x.issues).join(' | '), text: reportText(v) };
}

test('check_references: абзацу з таким номером серед чинних немає, але є виключені — «не перевірено» з поясненням, а не «НЕМАЄ»', async () => {
  const r = await checked(`Відповідно до абзацу п'ятого пункту 28 розділу II ${FUND_REF} рада звітує.`);
  assert.match(r.elements, /^абзацу п'ятого пункту 28 розділу II: не перевірено$/);
  assert.doesNotMatch(r.text, /НЕМАЄ/);
  assert.match(r.issues, /^елемент «абзацу п'ятого пункту 28 розділу II» не перевірено: чинних абзаців тут 3, але є виключені/);
  assert.doesNotMatch(r.issues, /немає/, 'пояснення не суперечить «не перевірено»');
  assert.equal(r.v.summary.elements.missing, 0);
  assert.equal(r.v.summary.elements.unchecked, 1);
  assert.equal(r.v.summary.acts.problems, 0, 'це питання до елемента, а не до реквізитів акта');
  assert.doesNotMatch(r.v.summaryText, /✔ Статті й пункти/);
});

test('check_references: виключених абзаців немає — «НЕМАЄ» лишається', async () => {
  const r = await checked(`Відповідно до абзацу п'ятого пункту 28 розділу II ${FUND_REF} рада звітує.`, FUND_TEXT([]));
  assert.match(r.elements, /^абзацу п'ятого пункту 28 розділу II: НЕМАЄ$/);
  assert.match(r.issues, /Абзаців у цьому елементі: 3/);
  assert.deepEqual([r.v.summary.elements.missing, r.v.summary.elements.unchecked], [1, 0]);
});

// Частина з пунктами (#197): без рядків пунктів абзаців два, разом із ними — шість; абзац шостий стоїть після пунктів.
const LISTED = ['ЗАКОН УКРАЇНИ', 'Про вигаданий фонд', 'Стаття 1. Фонд', '1. Фонд є вигаданим.', '2. Рада фонду:', '1) розподіляє кошти;', '2) веде облік;',
  '3) готує звіт;', '4) оприлюднює звіт.', 'Засідання ради проводять щомісяця.', '3. Рада звітує щороку.'].join('\n');

test('check_references: абзац, який є лише разом із рядками пунктів, — не «НЕМАЄ», а «є» з текстом і поясненням лічби', async () => {
  const six = await checked(`Згідно з абзацом шостим частини другої статті 1 ${FUND_REF} рада засідає.`, LISTED);
  assert.match(six.elements, /: є \(перевірте лічбу: рахунок разом із рядками пунктів\)$/);
  assert.match(six.issues, /перевірте лічбу: якщо рахувати абзаци разом із рядками пунктів .* це «Засідання ради проводять щомісяця\.», а без них абзаців тут 2/);
  assert.deepEqual([six.v.summary.elements.missing, six.v.summary.elements.recount], [0, 1]);
  assert.doesNotMatch(six.v.summaryText, /✔ Статті й пункти/);
  // Абзац другий — перший пункт чи абзац після пунктів: сервер не вибирає мовчки.
  const two = await checked(`Згідно з абзацом другим частини другої статті 1 ${FUND_REF} рада засідає.`, LISTED);
  assert.match(two.elements, /: є \(перевірте лічбу: разом із рядками пунктів це інший абзац\)$/);
  assert.match(two.issues, /без рядків пунктів .* це «Засідання ради проводять щомісяця\.», а разом із ними, .* — «1\) розподіляє кошти;»/);
  // Перший абзац — той самий за будь-якою лічбою; сьомого немає за жодною.
  const one = await checked(`Згідно з абзацом першим частини другої статті 1 ${FUND_REF} рада діє.`, LISTED);
  assert.match(one.elements, /: є$/);
  const seven = await checked(`Згідно з абзацом сьомим частини другої статті 1 ${FUND_REF} рада діє.`, LISTED);
  assert.match(seven.elements, /: НЕМАЄ$/);
  assert.match(seven.issues, /Абзаців у цьому елементі: 2 \(разом із рядками пунктів — 6\)/i);
});

// Стаття без номерів частин (#208): частину виключено, а номера наступної ніщо не підтверджує.
const UNNUMBERED = (...after) => ['ЗАКОН УКРАЇНИ', 'Про вигаданий фонд', 'Стаття 1. Фонд', 'Фонд є вигаданим.', '{Частину другу статті 1 виключено на підставі Закону № 9001-IX від 01.02.2021}',
  'Рада фонду засідає щомісяця.', ...after, 'Рада фонду щороку звітує про вигадані кошти.'].join('\n');

test('check_references: частини без номерів, серед яких є виключена, — номер із примітки порталу «є», непевний — «перевірте лічбу», виключена — «не перевірено»', async () => {
  const sure = UNNUMBERED('{Частина третя статті 1 в редакції Закону № 9002-IX від 01.02.2022}');
  const three = await checked(`Згідно з частиною третьою статті 1 ${FUND_REF} рада засідає.`, sure);
  assert.match(three.elements, /: є$/);
  const four = await checked(`Згідно з частиною четвертою статті 1 ${FUND_REF} рада звітує.`, sure);
  assert.match(four.elements, /: є$/);
  const two = await checked(`Згідно з частиною другою статті 1 ${FUND_REF} рада засідає.`, sure);
  assert.match(two.elements, /: не перевірено$/);
  assert.match(two.issues, /За приміткою порталу частина друга виключена: .*Якщо рахувати лише чинні, частина друга — «Рада фонду засідає щомісяця\.»/);
  // Примітка не називає номера виключеної частини — чи зберегли решта свої, не видно.
  const loose = UNNUMBERED().replace('Частину другу статті 1', 'Частину статті 1');
  const doubt = await checked(`Згідно з частиною третьою статті 1 ${FUND_REF} рада засідає.`, loose);
  assert.match(doubt.elements, /: є \(перевірте лічбу: у статті є виключені частини\)$/);
  assert.match(doubt.issues, /частина третя — «Рада фонду засідає щомісяця\.», а якщо лише чинні, — «Рада фонду щороку звітує/);
  assert.match(doubt.v.summaryText, /\n• Лічба частин може бути іншою: 1 \(рядки 1\) — .*перевірте, чи це ті частини\./);
  assert.doesNotMatch(doubt.v.summaryText, /✔ Статті й пункти|Лічба абзаців/);
  // Цитата збігається з частиною за другою лічбою: «немає» не кажемо.
  const quote = await checked(`У частині третій статті 1 ${FUND_REF} встановлено: «Рада фонду щороку звітує про вигадані кошти».`, loose);
  assert.equal(quote.v.quotes[0].status, 'exact', JSON.stringify(quote.v.quotes));
});

test('check_references: лічба разом із рядками пунктів — цитата збігається з другим можливим абзацом; зупинену дію пункту видно', async () => {
  const fund = LISTED.replace('1) розподіляє кошти;', ['1) розподіляє кошти фонду між вигаданими установами за заявами:', 'а) невеликими частинами;', 'б) щокварталу;',
    '{Дію пункту 1 частини другої статті 1 зупинено до 1 січня 2030 року згідно із Законом № 9001-IX від 01.02.2021}'].join('\n'));
  // Абзац другий без рядків пунктів — «Засідання …», разом із ними — «1) …»: цитата є в одному з двох, тож «немає» не кажемо.
  const quote = await checked(`В абзаці другому частини другої статті 1 ${FUND_REF} встановлено: «розподіляє кошти фонду між вигаданими установами за заявами».`, fund);
  assert.equal(quote.v.quotes[0].status, 'exact', JSON.stringify(quote.v.quotes));
  const third = await checked(`Згідно з абзацом третім частини другої статті 1 ${FUND_REF} рада діє.`, fund);
  assert.match(third.elements, /: є \(примітка бази: «Дію пункту 1 [^»]*зупинено[^»]*»\) \(перевірте лічбу: рахунок разом із рядками пунктів\)$/);
});

test('check_references: абзац знайдено, але перед ним є виключені — «є» із застереженням, у довідці без «✔»', async () => {
  const r = await checked(`Згідно з абзацом четвертим пункту 2 ${ORDER_REF} звіти оприлюднюють.`);
  assert.match(r.elements, /: є \(перевірте лічбу: перед ним є виключені абзаци\)$/);
  assert.match(r.issues, /^елемент «[^»]+» — перевірте лічбу: перед цим абзацом є виключені/);
  assert.match(r.text, /Потребують уваги:\n• рядок 1 — /);
  assert.deepEqual([r.v.summary.elements.missing, r.v.summary.elements.unchecked, r.v.summary.elements.recount], [0, 0, 1]);
  assert.equal(r.v.summary.acts.problems, 0);
  assert.doesNotMatch(r.v.summaryText, /✔ Статті й пункти/);
  assert.match(r.v.summaryText, /\n• Статті й пункти: 1 — /);
  assert.match(r.v.summaryText, /\n• Лічба абзаців може бути іншою: 1 \(рядки 1\) — в елементі є виключені абзаци чи рядки пунктів \(«1\) …»\); перевірте, чи це ті абзаци\./);
  // Перед абзацом другим виключених немає — чисте «є».
  const clean = await checked(`Згідно з абзацом другим пункту 2 ${ORDER_REF} звіти подають.`);
  assert.match(clean.elements, /: є$/);
  assert.equal(clean.issues, '');
  assert.equal(clean.v.summary.elements.recount, 0);
  assert.match(clean.v.summaryText, /✔ Статті й пункти: 1 — є в редакціях\./);
  assert.doesNotMatch(clean.v.summaryText, /Лічба абзаців/);
  // Рядок про лічбу є і тоді, коли в тому самому тексті є справжнє «НЕМАЄ».
  const both = await checked(`Згідно з абзацом четвертим пункту 2 ${ORDER_REF} звіти оприлюднюють.\nЗгідно з пунктом 9 ${ORDER_REF} звіти зберігають.`);
  assert.match(both.v.summaryText, /⚠ Статті й пункти: 2 — немає в редакції: 1 \(рядки 2\)\./);
  assert.match(both.v.summaryText, /• Лічба абзаців може бути іншою: 1 \(рядки 1\)/);
});

test('check_references: цитату з неперевіреного абзацу не звірено — причина не стверджує, що елемента немає', async () => {
  const text = `В абзаці п'ятому пункту 28 розділу II ${FUND_REF} встановлено: «звіт фонду оприлюднюють на його сайті».`;
  const r = await checked(text);
  assert.equal(r.v.quotes.length, 1);
  assert.equal(r.v.quotes[0].status, 'not_checked');
  assert.equal(r.v.quotes[0].note, 'не перевірено — згаданий елемент не перевірено (див. посилання)');
  const gone = await checked(text, FUND_TEXT([]));
  assert.match(gone.v.quotes[0].note, /згаданого елемента в акті немає/);
});

test('Бюджетний кодекс: абзац двадцятий підпункту 1 пункту 22 (примітка порталу його називає, чинних — 17) — «не перевірено»', () => {
  const doc = parseStructure(fs.readFileSync(new URL('./fixtures/2456-17.ed20260101.excerpt.txt', import.meta.url), 'utf8'));
  const r = locate(doc, 'абзац двадцятий підпункту 1 пункту 22 розділу VI');
  assert.equal(r.found, false);
  assert.equal(r.unverifiable, true);
  assert.match(r.countNote, /^Чинних абзаців тут 17, але є виключені/);
  // Пояснення для check_amendments і get_act_text — те саме, що й було.
  assert.match(r.error, /^У «Розділ VI → пункт 22 → підпункт 1» немає: абзац двадцятий\. Абзаців у цьому елементі: 17\.$/);
  // У підпункті 2 того самого пункту виключених немає.
  const none = locate(doc, 'абзац дев’ятий підпункту 2 пункту 22 розділу VI');
  assert.deepEqual([none.found, none.unverifiable, none.countNote], [false, undefined, undefined]);
});

test('виключені абзаци в статті без нумерованих частин, у крапковому пункті й у примітці всередині підпункту', () => {
  const doc = parseStructure([
    'Стаття 5. Поняття', 'Фонд — вигадана установа.', '{Абзац другий статті 5 виключено на підставі Закону № 9001-IX від 01.02.2021}', 'Рада — орган фонду.',
    'Стаття 73. Відомості', '73.1. Рада збирає відомості:', '1) про внески;',
    '{Абзац третій пункту 73.1 статті 73 виключено на підставі Закону № 9001-IX від 01.02.2021}', '2) про видатки.',
    '73.2. Рада не збирає інших відомостей.',
    'Стаття 74. Прикінцеві положення', '1. Цей Закон набирає чинності з дня його опублікування.',
    '2. Раді фонду:', '1) подати звіт;', '2) оприлюднити звіт.', '{Абзац четвертий пункту 2 статті 74 виключено на підставі Закону № 9001-IX від 01.02.2021}', 'Звіт зберігають три роки.',
    'Розділ II', 'ПРИКІНЦЕВІ ПОЛОЖЕННЯ',
    '2. Рада фонду:', '1) збирає внески;', '2) веде облік внесків.', '{Абзац четвертий пункту 2 розділу II виключено на підставі Закону № 9001-IX від 01.02.2021}',
    'Облік ведуть щодня.', 'Внески повертають щороку.', '3. Рада фонду подає звіт.', 'Звіт є відкритим.',
  ].join('\n'));
  const at = (ref) => locate(doc, ref);
  const before = /^Перед цим абзацом є виключені/;
  // Стаття без нумерованих частин: абзаци — рядки її частин.
  assert.equal(at('абзац перший статті 5').countNote, undefined);
  assert.equal(at('абзац другий статті 5').text, 'Рада — орган фонду.');
  assert.match(at('абзац другий статті 5').countNote, before);
  assert.equal(at('абзац третій статті 5').unverifiable, true);
  // Крапковий пункт: абзаци — разом із рядками «1)», «2)».
  assert.equal(at('абзац другий пункту 73.1').countNote, undefined);
  assert.match(at('абзац третій пункту 73.1').countNote, before);
  assert.equal(at('абзац четвертий пункту 73.1').unverifiable, true);
  assert.equal(at('абзац другий пункту 73.2').unverifiable, undefined, 'у пункті 73.2 виключених немає');
  // Примітка про абзац пункту 2 стоїть після «2) …», і розбір чіпляє її до підпункту 2.
  assert.equal(at('абзац перший пункту 2 розділу II').countNote, undefined);
  // Абзац другий тут ще й непевний через рядки пунктів (#197); п’ятий є лише за лічбою разом із ними, а перед ним — виключений.
  assert.match(at('абзац другий пункту 2 розділу II').countNote, /^Абзаци тут рахують по-різному: .* Перед цим абзацом є виключені/);
  assert.equal(at('абзац п’ятий пункту 2 розділу II').unverifiable, true);
  // … але стосується вона пункту, а не підпунктів: у них виключених абзаців немає.
  for (const ref of ['абзац третій підпункту 1 пункту 2 розділу II', 'абзац третій підпункту 2 пункту 2 розділу II']) assert.deepEqual([at(ref).found, at(ref).unverifiable], [false, undefined], ref);
  assert.equal(at('абзац другий пункту 3 розділу II').countNote, undefined);
  // Так само в «Прикінцевих положеннях» статтею: закон називає її «2.» пунктом, а в розборі це частина.
  assert.equal(at('абзац другий пункту 2 статті 74').text, 'Звіт зберігають три роки.');
  assert.match(at('абзац другий пункту 2 статті 74').countNote, /^Абзаци тут рахують по-різному: .* Перед цим абзацом є виключені/);
  // get_act_text і draft_amendments у цих випадках відповідають, як і раніше.
  for (const ref of ['абзац другий статті 5', 'абзац третій пункту 73.1']) assert.equal(at(ref).scopeNote, undefined, ref);
});

test('однакові глави: вибрано ту, де є решта посилання, — застереження про виключені абзаци не губиться', () => {
  const doc = parseStructure([
    'Розділ I. ЗАГАЛЬНІ ПОЛОЖЕННЯ', 'Глава 1. Перша', '1. Перший вигаданий пункт.', 'Глава 2. Друга', '2. Другий вигаданий пункт.',
    'Розділ II. ІНШІ ПОЛОЖЕННЯ', 'Глава 2. Третя', '3. Рада фонду:', 'веде облік;', '{Абзац третій пункту 3 глави 2 виключено на підставі Закону № 9001-IX від 01.02.2021}', 'подає звіт.',
  ].join('\n'));
  const hit = locate(doc, 'абзац третій пункту 3 глави 2');
  assert.equal(hit.text, 'подає звіт.', hit.error);
  assert.match(hit.scopeNote, /є в кількох місцях/);
  assert.match(hit.countNote, /^Перед цим абзацом є виключені/);
  assert.equal(locate(doc, 'абзац другий пункту 3 глави 2').countNote, undefined);
  const no = locate(doc, 'абзац четвертий пункту 3 глави 2');
  assert.deepEqual([no.found, no.unverifiable], [false, true]);
  assert.match(no.countNote, /^Чинних абзаців тут 3, але є виключені/);
});

test('check_references: «пункт 2», який насправді — підпункт під літерою, — «не перевірено» з назвою підпункту, а не «є» і не «НЕМАЄ» (#198)', async () => {
  const fund = ['ЗАКОН УКРАЇНИ', 'Про вигаданий фонд', 'Стаття 1. Повноваження', 'До повноважень фонду належать:', 'а) власні:', '1) облік внесків;', 'б) делеговані:', '1) контроль за цінами;', '2) сприяння інвестиціям.'].join('\n');
  const r = await checked(`Відповідно до пункту 2 частини першої статті 1 ${FUND_REF} фонд сприяє інвестиціям.`, fund);
  assert.match(r.elements, /^пункту 2 частини першої статті 1: не перевірено$/);
  assert.match(r.issues, /пункт «б» → підпункт 2/);
  assert.doesNotMatch(r.text, /НЕМАЄ/);
});
