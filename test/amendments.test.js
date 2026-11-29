// Рушій змін (етап 0.2в), крок 1: розбір інструкцій змін. Без мережі.
// Усі речення вигадані за зразком розділу 5.3 docs/DEVELOPMENT.md; службові тексти сюди не потрапляють.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, parseInstructions, parseTargets, toRef } from '../src/amendments.js';

const parsed = (text) => parseInstructions(text).instructions;
const only = (text) => {
  const list = parsed(text);
  assert.equal(list.length, 1, JSON.stringify(list, null, 1));
  return list[0];
};

const KMU_HEAD = '1. У Порядку ведення Реєстру, затвердженому постановою Кабінету Міністрів України від 1 березня 2001 р. № 376 (Офіційний вісник України, 2001 р., № 10, ст. 409; 2005 р., № 3, ст. 12):';
const LAW_HEAD = 'Внести до Закону України «Про стандартизацію» (Відомості Верховної Ради України, 2014 р., № 31, ст. 1058) такі зміни:';

test('parseTargets: відмінки, переліки, діапазони, надрядкові номери', () => {
  const refs = (s) => parseTargets(s).list.map(toRef);
  assert.deepEqual(refs('в абзаці третьому пункту 9'), ['абзац 3 пункту 9']);
  assert.deepEqual(refs('абзаци третій-четвертий пункту 26⁵'), ['абзац 3 пункту 26-5', 'абзац 4 пункту 26-5']);
  assert.deepEqual(refs('абзаци двадцятий – двадцять третій'), ['абзац 20', 'абзац 21', 'абзац 22', 'абзац 23']);
  assert.deepEqual(refs('пункти 4–7'), ['пункт 4', 'пункт 5', 'пункт 6', 'пункт 7']);
  assert.deepEqual(refs('абзац четвертий підпункту 1 пункту 8, підпункт 2¹ пункту 9 та підпункт 3 пункту 10'), [
    'абзац 4 підпункту 1 пункту 8',
    'підпункт 2-1 пункту 9',
    'підпункт 3 пункту 10',
  ]);
  assert.deepEqual(refs('пункт 3 частини першої статті 23'), ['пункт 3 частини 1 статті 23']);
  assert.deepEqual(refs('підпункт «а» пункту 2'), ['підпункт «а» пункту 2']);
  // Незрозуміле слово — відмова, а не вгадування.
  assert.equal(parseTargets('у додатку 1 до Порядку пункти 1 і 2').ok, false);
  assert.equal(parseTargets('пункти').ok, false);
});

test('compose: область із заголовка доповнює елемент інструкції', () => {
  const [p9] = parseTargets('у пункті 9').list;
  const [a3] = parseTargets('абзац третій').list;
  const [p10] = parseTargets('пункт 10').list;
  assert.equal(toRef(compose(p9, a3)), 'абзац 3 пункту 9');
  assert.equal(toRef(compose(p9, p10)), 'пункт 10');
  assert.equal(toRef(compose([], a3)), 'абзац 3');
});

test('блок змін до затвердженого документа: акт, документ, джерела опублікування в дужках', () => {
  const ins = parsed(`${KMU_HEAD}\n1) в абзаці другому пункту 5 слова «до Реєстру» замінити словами «до Єдиного реєстру»;\n2) пункт 7 виключити.`);
  assert.equal(ins.length, 2);
  for (const i of ins) {
    assert.equal(i.act.kind, 'resolution');
    assert.equal(i.act.num, '376');
    assert.equal(i.act.date, '20010301');
    assert.equal(i.attachment.word, 'порядку');
  }
  assert.equal(ins[0].op, 'replace_words');
  assert.equal(ins[0].targetRef, 'абзац 2 пункту 5');
  assert.deepEqual(ins[0].words, { old: 'до Реєстру', new: 'до Єдиного реєстру' });
  assert.equal(ins[0].line, 2);
  assert.equal(ins[1].op, 'delete_element');
  assert.equal(ins[1].targetRef, 'пункт 7');
});

test('операції зі словами; кілька в одному реченні; вкладені лапки', () => {
  const head = `${LAW_HEAD}\n`;
  let i = only(`${head}1) у частині першій статті 3 слово "стандарт" виключити;`);
  assert.equal(i.op, 'delete_words');
  assert.equal(i.targetRef, 'частина 1 статті 3');
  assert.deepEqual(i.words, { old: 'стандарт' });
  assert.equal(i.act.kind, 'law');
  assert.equal(i.act.title, 'Про стандартизацію');

  i = only(`${head}1) абзац другий частини третьої статті 5 доповнити словами «, крім випадків, визначених законом»;`);
  assert.equal(i.op, 'append_words');
  assert.equal(i.words.new, ', крім випадків, визначених законом');

  const two = parsed(`${head}1) частину другу статті 4 після слів «національний орган» доповнити словами «зі стандартизації», а після слів «Закону України „Про технічні регламенти“» доповнити словами «та інших законів»;`);
  assert.equal(two.length, 2);
  assert.deepEqual(two.map((x) => x.op), ['insert_after_words', 'insert_after_words']);
  assert.deepEqual(two[0].words, { after: 'національний орган', new: 'зі стандартизації' });
  assert.equal(two[1].words.after, 'Закону України „Про технічні регламенти“');
  assert.ok(two.every((x) => x.targetRef === 'частина 2 статті 4'));

  i = only(`${head}1) у пункті 3 частини першої статті 1 слова “технічний комітет” замінити словами “технічний комітет стандартизації”.`);
  assert.equal(i.op, 'replace_words');
  assert.equal(i.targetRef, 'пункт 3 частини 1 статті 1');
});

test('кілька актів: інструкція успадковує акт і елемент від заголовків над нею', () => {
  const text = [
    'Внести зміни до таких законодавчих актів України:',
    '1. У Законі України «Про стандартизацію» (Відомості Верховної Ради України, 2014 р., № 31, ст. 1058):',
    '1) у статті 5:',
    'частину другу викласти в такій редакції:',
    '«2. Національний орган стандартизації діє відповідно до цього Закону.»;',
    'у частині третій слова «Кабінет Міністрів» замінити словами «Кабінет Міністрів України»;',
    '2) доповнити статтею 5¹ такого змісту:',
    '«Стаття 5¹. Технічні комітети',
    '1. Технічні комітети створюються національним органом.',
    '2. Порядок їх роботи визначає національний орган.»;',
    '2. У Кодексі України про адміністративні правопорушення (Відомості Верховної Ради УРСР, 1984 р., додаток до № 51, ст. 1122):',
    '1) статтю 14 доповнити частиною третьою такого змісту:',
    '«Положення цієї статті не застосовуються до неповнолітніх.»;',
    '2) у тексті Кодексу слова «громадянин» в усіх відмінках замінити словами «фізична особа» у відповідному відмінку.',
  ].join('\n');
  const codes = [{ nreg: '8073-10', title: 'Кодекс України про адміністративні правопорушення', status: 5 }];
  const ins = parseInstructions(text, { codes }).instructions;
  assert.equal(ins.length, 5, JSON.stringify(ins.map((x) => [x.op, x.reason])));
  // Без переліку кодексів акт другого блоку не визначено — і він не успадковує закон з першого блоку.
  const noCodes = parsed(text);
  assert.equal(noCodes[3].status, 'unrecognized');
  assert.equal(noCodes[3].act, null);
  const [restate, words, addArt, addPart, everywhere] = ins;
  assert.equal(restate.op, 'restate');
  assert.equal(restate.targetRef, 'частина 2 статті 5');
  assert.deepEqual(restate.content, ['2. Національний орган стандартизації діє відповідно до цього Закону.']);
  assert.equal(restate.act.title, 'Про стандартизацію');
  assert.equal(words.op, 'replace_words');
  assert.equal(words.targetRef, 'частина 3 статті 5');
  assert.equal(addArt.op, 'insert_element');
  assert.equal(addArt.targetRef, null);
  assert.deepEqual(addArt.insert, { type: 'article', nums: ['5-1'], count: 1, after: null });
  assert.equal(addArt.content[0].split('\n').length, 3);
  assert.match(addArt.content[0], /^Стаття 5¹\. Технічні комітети\n/);
  assert.match(addArt.content[0], /визначає національний орган\.$/);
  assert.equal(addPart.op, 'insert_element');
  assert.equal(addPart.act.kind, 'code');
  assert.equal(addPart.targetRef, 'стаття 14');
  assert.deepEqual(addPart.insert.nums, ['3']);
  assert.equal(addPart.insert.type, 'para');
  assert.equal(everywhere.status, 'unsupported');
});

test('доповнення абзацом після абзацу і перенумерація (тире або дефіс)', () => {
  for (const dash of ['–', '-']) {
    const ins = parsed(`${KMU_HEAD}\n1) доповнити пункт 3 після абзацу дев'ятнадцятого новим абзацом такого змісту:\n“державна реєстрація нових реєстрів;”.\nУ зв'язку з цим абзаци двадцятий ${dash} двадцять третій вважати відповідно абзацами двадцять першим ${dash} двадцять четвертим;`);
    assert.equal(ins.length, 2);
    const [add, ren] = ins;
    assert.equal(add.op, 'insert_element');
    assert.equal(add.targetRef, 'пункт 3');
    assert.equal(toRef(add.insert.after), 'абзац 19 пункту 3');
    assert.equal(add.insert.type, 'subpara');
    assert.deepEqual(add.content, ['державна реєстрація нових реєстрів;']);
    assert.equal(ren.op, 'renumber');
    assert.deepEqual(ren.renumber.from.map(toRef), ['абзац 20 пункту 3', 'абзац 21 пункту 3', 'абзац 22 пункту 3', 'абзац 23 пункту 3']);
    assert.deepEqual(ren.renumber.to.map(toRef), ['абзац 21 пункту 3', 'абзац 22 пункту 3', 'абзац 23 пункту 3', 'абзац 24 пункту 3']);
    assert.equal(ren.renumber.after, add.n);
  }
  // Виключення і перенумерація в одному абзаці.
  const ins = parsed(`${KMU_HEAD}\n1) пункт 3 виключити. У зв'язку з цим пункти 4–7 вважати відповідно пунктами 3–6;`);
  assert.deepEqual(ins.map((x) => x.op), ['delete_element', 'renumber']);
  assert.deepEqual(ins[1].renumber.from.map(toRef), ['пункт 4', 'пункт 5', 'пункт 6', 'пункт 7']);
});

test('«Внести до пункту 1 Порядку … такі зміни:»: інструкції через «;» в одному абзаці, абзаци в орудному відмінку', () => {
  const text = [
    'ЗМІНИ, що вносяться до постанови Кабінету Міністрів України від 1 березня 2001 р. № 376',
    'Внести до пункту 1 Порядку ведення Реєстру, затвердженого постановою Кабінету Міністрів України від 1 березня 2001 р. № 376 (Офіційний вісник України, 2001 р., № 10, ст. 409) такі зміни:',
    'абзац десятий викласти в такій редакції: “реєстрація потужностей;”; доповнити абзацами чотирнадцятим та п’ятнадцятим такого змісту: “видача дозволу; затвердження потужності;”.',
  ].join('\n');
  const ins = parsed(text);
  assert.equal(ins.length, 2);
  assert.equal(ins[0].op, 'restate');
  assert.equal(ins[0].targetRef, 'абзац 10 пункту 1');
  assert.deepEqual(ins[0].content, ['реєстрація потужностей;']);
  assert.equal(ins[1].op, 'insert_element');
  assert.equal(ins[1].targetRef, 'пункт 1');
  assert.deepEqual(ins[1].insert.nums, ['14', '15']);
  assert.deepEqual(ins[1].content, ['видача дозволу; затвердження потужності;']);
  assert.equal(ins[0].attachment.word, 'порядку');
});

test('PDF: заголовок зшито з інструкцією; текст нової редакції зшито з наступною інструкцією', () => {
  const text = `${KMU_HEAD}\n1) у пункті 9: абзац перший викласти в такій редакції:\n«Під час переміщення системи:»; в абзаці третьому слова «відповідає рішенням» замінити словами «не змінився»;\n2) пункт 10 викласти в такій редакції:\n«10. Новий текст.».`;
  const ins = parsed(text);
  assert.deepEqual(ins.map((x) => [x.op, x.targetRef]), [
    ['restate', 'абзац 1 пункту 9'],
    ['replace_words', 'абзац 3 пункту 9'],
    ['restate', 'пункт 10'],
  ]);
  assert.deepEqual(ins[0].content, ['Під час переміщення системи:']);
  assert.deepEqual(ins[2].content, ['10. Новий текст.']);
});

test('«викласти» кількох елементів: по тексту на кожен; невідповідність кількості — не розпізнано', () => {
  const ok = parsed(`${KMU_HEAD}\n1) підпункт 2 пункту 8 і підпункт 3 пункту 9 викласти в такій редакції:\n“2) перший текст;”;\n“3) другий текст;”.`);
  assert.deepEqual(ok.map((x) => [x.targetRef, x.content[0]]), [['підпункт 2 пункту 8', '2) перший текст;'], ['підпункт 3 пункту 9', '3) другий текст;']]);
  const bad = parsed(`${KMU_HEAD}\n1) підпункт 2 пункту 8, підпункт 3 пункту 9 та підпункт 4 пункту 9 викласти в такій редакції:\n“2) перший;”;\n“3) другий;”.`);
  assert.equal(bad.length, 3);
  assert.ok(bad.every((x) => x.status === 'unrecognized'));
});

test('не вгадує: невідомий вид зміни, невідомий елемент, акт не названо', () => {
  const ins = parsed(`${KMU_HEAD}\n1) абзаци п'ятий і шостий замінити абзацом такого змісту:\n«Новий абзац.»;\n2) у додатку 1 до Порядку пункти 1 і 2 викласти в такій редакції:\n«1. Текст.»;`);
  assert.equal(ins.length, 2);
  assert.ok(ins.every((x) => x.status === 'unrecognized'));
  const noAct = only('1) у пункті 3 слова «А» замінити словами «Б».');
  assert.equal(noAct.status, 'unrecognized');
  assert.match(noAct.reason, /акта/);
  // Підпис, «ЗАТВЕРДЖЕНО …», назва — не інструкції.
  assert.equal(parsed('ЗАТВЕРДЖЕНО\nпостановою Кабінету Міністрів України\nвід ____ 2026 р. № ____\n____________').length, 0);
});
