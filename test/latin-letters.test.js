// Латинські літери, схожі на українські, в тексті порталу (#196): «Cтаття 22.», «Pозділ II», «{Cтаття 29 …}», «a) …» в українському
// переліку. Розпізнаємо як українські, а показуємо так, як подає портал. Тексти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { suspensionOf } from '../src/check-references.js';
import { draftAmendments, draftView } from '../src/draft-amendments.js';
import { locate, parseStructure } from '../src/structure.js';
import { cyrillicLook, extractArticle, outline } from '../src/text.js';

// Латинські літери — через коди, щоб їх було видно в тесті.
const C = '\u0043'; // латинська «C»
const P = '\u0050'; // латинська «P»
const a = '\u0061';
const e = '\u0065';
const found = (doc, ref) => {
  const r = locate(doc, ref);
  assert.equal(r.found, true, `${ref}: ${r.error}`);
  return r;
};

const LAW = [
  'ЗАКОН УКРАЇНИ', 'Про вигадану підтримку',
  'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
  'Стаття 21. Програми', '1. Програми затверджує міністерство.',
  `${C}таття 22. Державна підтримка`, '1. Підтримка надається за договором.', '2. Договір укладається на рік.',
  `${P}озділ II`, 'ПРИКІНЦЕВІ ПОЛОЖЕННЯ',
  `Гл${a}ва 1. Набрання чинності`,
  'Стаття 23. Чинність', '1. Цей Закон набирає чинності з дня опублікування.',
].join('\n');

test('«Cтаття 22.» з латинською «C» — окрема стаття: знаходиться, не лишається в статті 21, є у змісті', () => {
  const doc = parseStructure(LAW);
  assert.match(found(doc, 'частина друга статті 22').text, /^2\. Договір укладається/);
  assert.doesNotMatch(found(doc, 'стаття 21').text, /підтримка|договір/iu);
  assert.equal(found(doc, 'стаття 22').node.heading, 'Державна підтримка');
  assert.ok(outline(LAW).items.some((x) => x.kind === 'article' && x.text === `${C}таття 22. Державна підтримка`));
  assert.equal(extractArticle(LAW, '22').found, true);
  assert.doesNotMatch(extractArticle(LAW, '21').text, /Державна/);
});

test('«Pозділ II», «Глaва 1» з латинськими літерами — розділ і глава', () => {
  const doc = parseStructure(LAW);
  assert.match(found(doc, 'стаття 23 розділу II').path, /^Розділ II → Глава 1 → Стаття 23$/);
  assert.equal(outline(LAW).items.filter((x) => x.kind === 'section').length, 3);
});

test('текст показуємо так, як подає портал: латинська літера лишається латинською', () => {
  assert.equal(found(parseStructure(LAW), 'стаття 22').text.split('\n')[0], `${C}таття 22. Державна підтримка`);
  assert.equal(extractArticle(LAW, '22').text.split('\n')[0], `${C}таття 22. Державна підтримка`);
  // Стаття без назви: і мітка статті, і перше речення — з того самого рядка порталу.
  const text = `${C}таття 5. Вигадана рада складається з дев'яти членів, яких призначає вигаданий з'їзд строком на чотири роки без права на повторне призначення.`;
  const r = found(parseStructure(text), 'стаття 5');
  assert.equal(r.text, `${C}таття 5.\nВигадана рада${text.split('Вигадана рада')[1]}`);
});

test('cyrillicLook: лише слова з суто українською літерою; латинські слова й римські числа не змінюються', () => {
  assert.equal(cyrillicLook(`${C}таття ${P}озділ XX ІV Article ISO ${C}`), `Стаття Розділ XX ІV Article ISO ${C}`);
});

test('примітки з латинською літерою читаються: виключена стаття, зупинена дія', () => {
  const law = parseStructure([
    'ЗАКОН УКРАЇНИ', 'Про вигадану підтримку',
    'Стаття 1. Мета', '1. Закон визначає мету.', '2. Мету уточнює міністерство.',
    `{Дi${'ю'} ${C.toLowerCase()}татті 1 зупинено до 1 січня 2027 року згідно із Законом № 1-IX від 01.01.2026}`, // і «i» в «Дію» — латинська
    `{${C}таттю 2 виключено на підставі Закону № 2-IX від 01.02.2026}`,
    'Стаття 3. Чинність', '1. Закон набирає чинності з дня опублікування.',
  ].join('\n'));
  assert.match(suspensionOf(law, found(law, 'частина перша статті 1').node), /зупинено до 1 січня 2027 року/);
  // Примітку показуємо дослівно — з тими самими латинськими літерами, що на порталі.
  assert.ok(suspensionOf(law, found(law, 'частина перша статті 1').node).includes(`Дi${'ю'} ${C.toLowerCase()}татті 1`));
  const [ins] = applyAll(law, parseInstructions('1. Внести до Закону України «Про вигадану підтримку» такі зміни:\n1) доповнити статтею 2 такого змісту:\n«Стаття 2. Засади\n1. Засади визначає міністерство.»;').instructions);
  assert.match(ins.problems.join(' '), /раніше виключено/);
});

test('«a)», «e)» з латинською літерою в українському переліку — підпункти «а», «е»', () => {
  const line = (l, t) => `${l}) ${t};`;
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану підтримку', 'Стаття 1. Умови', '1. Умовами підтримки є:', '1) для підприємств:',
    line(a, 'реєстрація'), line('б', 'звітність'), line('в', 'відсутність боргу'), line('г', 'договір'), line('д', 'банківський рахунок'), line(e, 'план робіт'),
    '2) для громад — рішення ради.'].join('\n'));
  assert.equal(found(doc, 'підпункт «а» пункту 1 частини першої статті 1').text, `${a}) реєстрація;`);
  assert.equal(found(doc, 'підпункт «е» пункту 1 частини першої статті 1').text, `${e}) план робіт;`);
  assert.equal(found(doc, 'підпункт «д» пункту 1 частини першої статті 1').text, 'д) банківський рахунок;');
});

test('решта схожих літер — «i)», «o)», «p)», «c)», «x)» — теж українські', () => {
  const letters = [['и', 'и'], ['\u0069', 'і'], ['н', 'н'], ['\u006f', 'о'], ['п', 'п'], ['\u0070', 'р'], ['\u0063', 'с'], ['\u0078', 'х']];
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану підтримку', 'Стаття 1. Умови', '1. Умовами підтримки є:', '1) для громад:', ...letters.map(([l, u]) => `${l}) вигадана умова ${u};`)].join('\n'));
  for (const [, u] of letters) assert.match(found(doc, `підпункт «${u}» пункту 1 частини першої статті 1`).text, new RegExp(`вигадана умова ${u};`));
});

test('перелік, де всі літери латинські («a), b), c)»), не змінюється', () => {
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану підтримку', 'Стаття 1. Умови', '1. Умовами підтримки є:', '1) для підприємств:',
    `${a}) registration;`, 'b) reporting;', `${C.toLowerCase()}) contract;`, '2) для громад — рішення ради.'].join('\n'));
  const p1 = found(doc, 'пункт 1 частини першої статті 1').node;
  assert.equal(p1.children.length, 0);
  assert.equal(p1.own.length, 4);
});

test('римські «i)», «ii)» між «а)» і «б)» — не підпункт «і»: літера стоїть не за абеткою', () => {
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану підтримку', 'Стаття 1. Умови', '1. Умовами підтримки є:', '1) для підприємств:',
    'а) вигаданий внесок:', '\u0069) у грошах;', '\u0069\u0069) у майні;', 'б) вигадана звітність.'].join('\n'));
  assert.equal(locate(doc, 'підпункт «і» пункту 1 частини першої статті 1').found, false);
  assert.match(found(doc, 'підпункт «а» пункту 1 частини першої статті 1').text, /у грошах;\nii\) у майні;$/);
  // Так само під останньою літерою переліку, де порядок літер нічого не каже: поруч є «ii)».
  const last = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану підтримку', 'Стаття 1. Умови', '1. Умовами підтримки є:', '1) для підприємств:',
    'а) вигадана звітність;', 'б) вигаданий внесок:', '\u0069) у грошах;', '\u0069\u0069) у майні.'].join('\n'));
  assert.equal(locate(last, 'підпункт «і» пункту 1 частини першої статті 1').found, false);
});

/** Текст змін за новою редакцією елемента вигаданого закону LAW. */
async function drafted(element, text, law = LAW) {
  const card = { nreg: '9000-20', nazva: 'Про вигадану підтримку', status: 5, orgdat: 20200101, orgnum: '9000-IX', poddat: 20200101, types: '1', org: 1, eds: [{ datred: 20200101 }] };
  const client = { peekCard: () => card, hasText: () => true, getCard: async () => card, getText: async () => ({ text: law, edition: '20200101' }) };
  return draftView(await draftAmendments({ nreg: '9000-20', changes: [{ element, text }], client }));
}

test('draft_amendments: стаття, набрана з латинською «C», — номер не подвоюється і сама літера не стає зміною', async () => {
  for (const first of [C, 'С']) { // скопійовано з порталу (латинська) чи набрано українською
    const v = await drafted('стаття 22', `${first}таття 22. Державна підтримка\n1. Підтримка надається за договором.\n2. Договір укладається на три роки.`);
    assert.equal(v.items[0].verified, true, JSON.stringify(v.items[0]));
    assert.match(v.text, /слово «рік» замінити словами «три роки»/);
    assert.doesNotMatch(v.text, /таття 22\.|[A-Za-z]таття/u);
  }
  // Стаття викладається повністю — з українською літерою.
  const full = await drafted('стаття 22', `${C}таття 22. Державна підтримка\n1. Підтримка надається за договором на рік.`);
  assert.match(full.text, /викласти в такій редакції:\n«Стаття 22\. Державна підтримка\n1\. Підтримка надається за договором на рік\.»/);
  assert.equal(full.items[0].verified, true, JSON.stringify(full.items[0]));
});

test('draft_amendments: підпункт «a)» з латинською літерою і нова редакція з українською «а)» — той самий номер', async () => {
  const law = ['ЗАКОН УКРАЇНИ', 'Про вигадану підтримку', 'Стаття 1. Умови', '1. Умовами підтримки є:', '1) для підприємств:', `${a}) реєстрація у вигаданому реєстрі;`, 'б) вигадана звітність.'].join('\n');
  const v = await drafted('підпункт «а» пункту 1 частини першої статті 1', 'а) реєстрація у вигаданому кадастрі;', law);
  assert.equal(v.items[0].verified, true, JSON.stringify(v.items[0]));
  assert.match(v.text, /слово «реєстрі» замінити словом «кадастрі»/);
});

test('check_amendments: назва статті з латинською «C» — номер у новій назві не подвоюється', () => {
  const law = parseStructure(LAW);
  const restate = (name) => applyAll(law, parseInstructions(`1. Внести до Закону України «Про вигадану підтримку» такі зміни:\n1) назву статті 22 викласти в такій редакції:\n«${name}».`).instructions)[0];
  for (const name of ['Вигадані гранти', 'Стаття 22. Вигадані гранти', `${C}таття 22. Вигадані гранти`]) {
    const r = restate(name);
    assert.equal(r.status, 'ok', JSON.stringify(r.problems));
    assert.match(r.newText, /^.таття 22\. Вигадані гранти$/u);
  }
  assert.equal(restate(`${C}таття 23. Вигадані гранти`).status, 'numbering');
});

test('цифри в номері статті з латинською «C» — не входження цифр у тексті', () => {
  const law = parseStructure(LAW.replace('на рік.', 'на 22 дні.'));
  const [r] = applyAll(law, parseInstructions('1. Внести до Закону України «Про вигадану підтримку» такі зміни:\n1) у статті 22 цифри «22» замінити цифрами «30».').instructions);
  assert.equal(r.status, 'ok', JSON.stringify(r.problems));
  assert.match(r.newText, /таття 22\. Державна підтримка[^]*на 30 дні\.$/);
});
