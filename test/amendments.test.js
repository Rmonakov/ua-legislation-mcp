// Рушій змін (етап 0.2в), крок 1: розбір інструкцій змін. Без мережі.
// Усі речення вигадані за зразком розділу 5.3 docs/DEVELOPMENT.md; службові тексти сюди не потрапляють.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Draft, applyAll, compose, findWords, parseInstructions, parseTargets, sentenceSpans, toRef } from '../src/amendments.js';
import { locate, parseStructure } from '../src/structure.js';
import { quoteMatcher, readQuoted, stripStamps } from '../src/references.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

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

test('акт названо лише в заголовку документа: «У постанові:», «затвердженому зазначеною постановою», «зазначеної постанови»', () => {
  const text = [
    'ЗМІНИ, що вносяться до постанови Кабінету Міністрів України від 1 березня 2001 р. № 376',
    '1. У постанові:',
    '1) пункт 2 виключити;',
    '2. У Порядку ведення Реєстру, затвердженому зазначеною постановою:',
    '1) у пункті 3 слова «до Реєстру» замінити словами «до Єдиного реєстру»;',
    '3. У пункті 4 зазначеної постанови:',
    'слово «щороку» виключити.',
    '4. У Порядку обміну даними, затвердженому зазначеним наказом:',
    '1) пункт 5 виключити.',
  ].join('\n');
  const [del, words, inPoint, otherKind] = parsed(text);
  for (const i of [del, words, inPoint]) {
    assert.equal(i.status, 'parsed', JSON.stringify(i));
    assert.equal(i.act.num, '376');
  }
  assert.equal(del.attachment, null);
  assert.equal(del.targetRef, 'пункт 2');
  assert.equal(words.attachment.word, 'порядку');
  assert.equal(words.targetRef, 'пункт 3');
  assert.equal(inPoint.attachment, null);
  assert.equal(inPoint.targetRef, 'пункт 4');
  // Вид акта не збігається з названим («наказом» — а названо постанову): не вгадуємо.
  assert.equal(otherKind.status, 'unrecognized');
  assert.equal(otherKind.act, null);
  // Два акти в заголовку документа — «У постанові:» не можна однозначно прив'язати.
  const two = parsed('ЗМІНИ, що вносяться до постанов Кабінету Міністрів України від 1 березня 2001 р. № 376 і від 2 квітня 2002 р. № 400\n1. У постанові:\n1) пункт 2 виключити.');
  assert.equal(two[0].status, 'unrecognized');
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
  const ins = parsed(`${KMU_HEAD}\n1) абзаци п'ятий і шостий пункту 2 замінити абзацом такого змісту:\n«Новий абзац.»;\n2) у додатку 1 до Порядку пункти 1 і 2 викласти в такій редакції:\n«1. Текст.»;\n3) пункт 4 переставити.`);
  assert.equal(ins.length, 3);
  assert.equal(ins[0].op, 'replace_elements');
  assert.deepEqual(ins[0].targets.map(toRef), ['абзац 5 пункту 2', 'абзац 6 пункту 2']);
  assert.deepEqual(ins[0].content, ['Новий абзац.']);
  assert.equal(ins[0].count, 1);
  assert.ok(ins.slice(1).every((x) => x.status === 'unrecognized'));
  const noAct = only('1) у пункті 3 слова «А» замінити словами «Б».');
  assert.equal(noAct.status, 'unrecognized');
  assert.match(noAct.reason, /акта/);
  // Підпис, «ЗАТВЕРДЖЕНО …», назва — не інструкції.
  assert.equal(parsed('ЗАТВЕРДЖЕНО\nпостановою Кабінету Міністрів України\nвід ____ 2026 р. № ____\n____________').length, 0);
});

// ─── Крок 2: застосування до офіційного тексту (test/fixtures) ─────────────

const PORYADOK = parseStructure(fixture('376-2001-p.ed20251011.txt'));
const LAW = parseStructure(fixture('1315-18.ed20250828.txt'));
const PORYADOK_HEAD = '1. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:';
const run = (doc, body, head = PORYADOK_HEAD) => applyAll(doc, parsed(`${head}\n${body}`), { edition: '20251011' });

test('normalizeForMatch / findWords: лапки, апострофи, пробіли, надрядкові номери, цілі слова', () => {
  assert.equal(findWords('акти Мін\'юсту «А»', 'Мін’юсту "А"').length, 1);
  assert.equal(findWords('пункту 26-5 цього', 'пункту 26⁵').length, 1);
  assert.equal(findWords('пункту 265 цього', 'пункту 26⁵').length, 1);
  assert.equal(findWords('інформаційно -  комунікаційної системи', 'інформаційно - комунікаційної системи').length, 1);
  assert.equal(findWords('технологіями', 'технологій').length, 0);
  assert.equal(findWords('реєстру і Реєстру', 'Реєстру').length, 1);
});

test('слова: можна застосувати лише при одному входженні; інакше — немає слів / кілька разів', () => {
  const [ok] = run(PORYADOK, '1) в абзаці першому пункту 6 слова «Акта проголошення незалежності України» замінити словами «Акта проголошення незалежності України від 24 серпня 1991 року»;');
  assert.equal(ok.status, 'ok');
  assert.equal(ok.eId, 'att_1__point_6__subpara_1');
  assert.equal(ok.edition, '20251011');
  assert.match(ok.newText, /Акта проголошення незалежності України від 24 серпня 1991 року \(24 серпня/);
  const [none] = run(PORYADOK, '1) у пункті 6 слова «закони Республіки» виключити;');
  assert.equal(none.status, 'no_words');
  const [many] = run(PORYADOK, '1) у пункті 2 слово «Реєстру» замінити словом «реєстру»;');
  assert.equal(many.status, 'many_words');
  assert.match(many.label, /14 рази/);
  const [noEl] = run(PORYADOK, '1) в абзаці десятому пункту 6 слова «акти» виключити;');
  assert.equal(noEl.status, 'no_element');
  assert.match(noEl.problems[0], /Абзаців у цьому елементі: 2/);
});

test('кілька змін того самого елемента накопичуються; виключення слів без зайвих пробілів', () => {
  const r = run(PORYADOK, '1) в абзаці першому пункту 6 після слів «Акта проголошення незалежності України» доповнити словами «, ухваленого Верховною Радою»;\n2) в абзаці першому пункту 6 слова «у тому числі з обмежувальними грифами,» виключити;');
  assert.deepEqual(r.map((x) => x.status), ['ok', 'ok']);
  assert.match(r[1].newText, /незалежності України, ухваленого Верховною Радою \(24 серпня/);
  assert.match(r[1].newText, /неопубліковані, закони України/);
  const [app] = run(PORYADOK, '1) пункт 3 доповнити словами «, а також веде облік користувачів»;');
  assert.equal(app.status, 'ok');
  assert.match(app.newText, /, а також веде облік користувачів\.$/);
});

test('викласти в редакції: номер нового тексту має збігатися з номером елемента', () => {
  const [ok, bad, noEl] = run(PORYADOK, '1) пункт 8 викласти в такій редакції:\n«8. Новий текст пункту.»;\n2) пункт 9 викласти в такій редакції:\n«10. Інший текст.»;\n3) пункт 7 викласти в такій редакції:\n«7. Текст.».');
  assert.equal(ok.status, 'ok');
  assert.equal(ok.newText, '8. Новий текст пункту.');
  assert.equal(bad.status, 'numbering');
  assert.match(bad.problems[0], /пункт 9.*«10»/);
  assert.equal(noEl.status, 'no_element');
});

test('доповнити абзацом у середину і перенумерація: узгоджена, неузгоджена, відсутня', () => {
  const add = '1) доповнити пункт 2 після абзацу третього новим абзацом такого змісту:\n«Новий фонд Реєстру - тестовий фонд;».';
  const good = run(PORYADOK, `${add}\nУ зв'язку з цим абзаци четвертий – дев'ятий вважати відповідно абзацами п'ятим – десятим;`);
  assert.deepEqual(good.map((x) => x.status), ['ok', 'ok']);
  assert.equal(good[0].problems.length, 0);
  assert.equal(good[0].newText.split('\n')[3], 'Новий фонд Реєстру - тестовий фонд;');
  const bad = run(PORYADOK, `${add}\nУ зв'язку з цим абзаци четвертий – восьмий вважати відповідно абзацами п'ятим – дев'ятим;`);
  assert.equal(bad[1].status, 'numbering');
  assert.match(bad[1].problems[0], /абзаци 4–9 → 5–10/);
  const silent = run(PORYADOK, add);
  assert.equal(silent[0].status, 'ok');
  assert.match(silent[0].problems[0], /абзаци 4–9 стають 5–10/);
});

test('доповнити абзацами в кінці; нумерованими елементами (пункт, частина)', () => {
  const [ab] = run(PORYADOK, '1) доповнити пункт 6 абзацами третім та четвертим такого змісту:\n«перший новий абзац; другий новий абзац.».');
  assert.equal(ab.status, 'ok');
  assert.deepEqual(ab.newText.split('\n').slice(-2), ['перший новий абзац;', 'другий новий абзац.']);
  const [abBad] = run(PORYADOK, "1) доповнити пункт 6 абзацами четвертим та п'ятим такого змісту:\n«перший; другий.».");
  assert.equal(abBad.status, 'numbering');
  const [p19, p8, p20, p14a] = run(PORYADOK, '1) доповнити пунктом 19 такого змісту:\n«19. Новий пункт.»;\n2) доповнити пунктом 8 такого змісту:\n«8. Текст.»;\n3) доповнити пунктом 20 такого змісту:\n«20. Текст.»;\n4) доповнити пунктом 14¹ такого змісту:\n«14¹. Текст.».');
  assert.equal(p19.status, 'ok');
  assert.equal(p8.status, 'numbering');
  assert.match(p8.problems[0], /пункт 8 уже є/);
  assert.equal(p20.status, 'ok'); // пункт 20 — після пункту 19, доданого попередньою зміною цього ж проєкту
  assert.equal(p14a.status, 'ok');
  const lawHead = 'Внести до Закону України «Про стандартизацію» (Відомості Верховної Ради України, 2014 р., № 31, ст. 1058) такі зміни:';
  const [c2, c3] = run(LAW, '1) статтю 5 доповнити частиною другою такого змісту:\n«2. Нова частина.»;\n2) статтю 5 доповнити частиною третьою такого змісту:\n«3. Нова частина.».', lawHead);
  assert.equal(c2.status, 'ok');
  assert.equal(c3.status, 'ok'); // частина третя — після щойно доданої другої
});

test('виключення елемента і перенумерація; заміна абзаців одним', () => {
  const [del, ren] = run(PORYADOK, "1) пункт 16 виключити. У зв'язку з цим пункти 17 і 18 вважати відповідно пунктами 16 і 17;");
  assert.deepEqual([del.status, ren.status], ['ok', 'ok']);
  const [delSilent] = run(PORYADOK, '1) пункт 16 виключити;');
  assert.match(delSilent.problems[0], /17–18/);
  const [tail] = run(PORYADOK, "1) абзаци восьмий і дев'ятий пункту 2 замінити абзацом такого змісту:\n«Новий останній абзац.».");
  assert.equal(tail.status, 'ok');
  assert.equal(tail.newText.split('\n').length, 8);
  assert.equal(tail.problems.length, 0);
  const [mid] = run(PORYADOK, '1) абзаци другий і третій пункту 2 замінити абзацом такого змісту:\n«Новий абзац.».');
  assert.equal(mid.status, 'ok');
  assert.match(mid.problems[0], /абзаци 4–9 змінять номери/);
});

test('нерозпізнане і «в усіх відмінках» не стають «можна застосувати»', () => {
  const r = run(PORYADOK, '1) у тексті Порядку слова «Реєстр» в усіх відмінках замінити словами «Єдиний реєстр» у відповідному відмінку;\n2) пункт 4 переставити.');
  assert.deepEqual(r.map((x) => x.status), ['unsupported', 'unrecognized']);
  assert.ok(r.every((x) => !x.ok));
});

test('кілька затверджених документів з однаковим першим словом: вибір за назвою', () => {
  const two = [
    'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
    'ПОСТАНОВА',
    'від 1 січня 2020 р. № 1',
    'Київ',
    'Про тестові порядки',
    'Кабінет Міністрів України постановляє:',
    '1. Затвердити порядки, що додаються.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'від 1 січня 2020 р. № 1',
    'ПОРЯДОК',
    'ведення тестового реєстру',
    '1. Цей Порядок визначає ведення тестового реєстру.',
    '2. Реєстр веде держатель.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'від 1 січня 2020 р. № 1',
    'ПОРЯДОК',
    'надання тестових послуг',
    '1. Цей Порядок визначає надання тестових послуг.',
    '2. Послуги надає центр.',
  ].join('\n');
  const doc = parseStructure(two);
  assert.deepEqual(doc.attachments.map((a) => a.heading), ['Порядок ведення тестового реєстру', 'Порядок надання тестових послуг']);
  const [r] = applyAll(doc, parsed('1. У Порядку надання тестових послуг, затвердженому постановою Кабінету Міністрів України від 1 січня 2020 р. № 1:\n1) у пункті 2 слово «центр» замінити словом «орган»;'));
  assert.equal(r.status, 'ok');
  assert.equal(r.eId, 'att_2__point_2');
  assert.equal(r.newText, '2. Послуги надає орган.');
});

test('викласти в редакції: нова редакція не схожа на чинну — «перевірити елемент»; номер пункту в абзаці першому лишається', () => {
  const [odd] = run(PORYADOK, '1) пункт 3 викласти в такій редакції:\n«3. Пасічники утримують вулики з бджолами на присадибних ділянках у селах і містах.».');
  assert.equal(odd.status, 'check_element');
  assert.ok(!odd.ok);
  const [first] = run(PORYADOK, '1) абзац перший пункту 8 викласти в такій редакції:\n«Для включення до Реєстру повні офіційні тексти рішень Конституційного Суду України надсилаються Мін\'юсту.».');
  assert.equal(first.status, 'ok');
  assert.match(first.newText, /^8\. Для включення до Реєстру/);
});

test('«перевірте, чи це той елемент» — попередження з обома текстами; короткі елементи (до 8 слів) не перевіряються', () => {
  const [odd] = run(PORYADOK, '1) пункт 3 викласти в такій редакції:\n«3. Пасічники утримують вулики з бджолами на присадибних ділянках у селах і містах.».');
  assert.equal(odd.status, 'check_element');
  assert.equal(odd.warning, true);
  assert.equal(odd.label, 'перевірте, чи це той елемент');
  assert.match(odd.oldText, /^3\. Держатель Реєстру/);
  assert.match(odd.newText, /^3\. Пасічники/);
  const mini = parseStructure(['ЗАКОН УКРАЇНИ', 'Про тест', 'Стаття 1. Назва', '1. Цей Закон діє в Україні.', '2. Друга частина.', 'Стаття 2. Інша', '1. Текст.'].join('\n'));
  const [short] = applyAll(mini, parsed('Внести до Закону України «Про тест» такі зміни:\n1) частину першу статті 1 викласти в такій редакції:\n«1. Пасічники утримують вулики з бджолами.»;'));
  assert.equal(short.status, 'ok');
  assert.equal(short.newText, '1. Пасічники утримують вулики з бджолами.');
});

// ─── Назва, вступна й постановляюча частини, речення, позиції (корпус проєктів КМУ) ───

const ZMINY_376 = 'ЗМІНИ, що вносяться до постанови Кабінету Міністрів України від 23 квітня 2001 р. № 376';

test('назва постанови, назва Порядку, вступна й постановляюча частини', () => {
  const r = run(
    PORYADOK,
    [
      '1. Назву постанови викласти в такій редакції:',
      '«Деякі питання ведення Єдиного державного реєстру нормативно-правових актів».',
      '2. У назві та постановляючій частині постанови слово «ведення» замінити словом «формування».',
      '3. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому зазначеною постановою:',
      '1) у назві Порядку слова «та користування ним» виключити;',
    ].join('\n'),
    ZMINY_376,
  );
  const [title, inTitle, inOperative, attTitle] = r;
  assert.equal(title.status, 'ok', JSON.stringify(title));
  assert.equal(title.ref, 'назва постанови');
  assert.equal(title.newText, 'Деякі питання ведення Єдиного державного реєстру нормативно-правових актів');
  // «У назві та постановляючій частині постанови слово …» — дві окремі перевірки; назву вже змінено інструкцією 1.
  assert.equal(inTitle.ref, 'назва постанови');
  assert.equal(inTitle.status, 'ok', JSON.stringify(inTitle));
  assert.match(inTitle.newText, /^Деякі питання формування Єдиного/);
  assert.equal(inOperative.ref, 'постановляюча частина постанови');
  assert.equal(inOperative.status, 'ok', JSON.stringify(inOperative));
  assert.match(inOperative.newText, /^1\. Затвердити Порядок формування Єдиного/);
  assert.equal(attTitle.ref, 'назва Порядку');
  assert.equal(attTitle.status, 'ok', JSON.stringify(attTitle));
  assert.match(attTitle.newText, /^ПОРЯДОК\nведення Єдиного державного реєстру нормативно-правових актів$/);

  const [both] = run(PORYADOK, '1. Вступну та постановляючу частини постанови викласти в такій редакції:\n«Кабінет Міністрів України постановляє:\nЗатвердити Порядок.».', ZMINY_376);
  assert.equal(both.status, 'ok', JSON.stringify(both));
  assert.equal(both.ref, 'вступна частина і постановляюча частина постанови');
  assert.equal(both.newText, 'Кабінет Міністрів України постановляє:\nЗатвердити Порядок.');
  // У законі назву й частини постанови не шукаємо — «не розпізнано», а не «немає елемента».
  const [inLaw] = applyAll(LAW, parsed('Внести до Закону України «Про стандартизацію» такі зміни:\n1) назву постанови викласти в такій редакції:\n«Нова».'));
  assert.equal(inLaw.status, 'unrecognized');
});

test('речення: слова шукаються лише в названому реченні; номер пункту — не окреме речення', () => {
  assert.equal(sentenceSpans('12. Перше речення, м. Київ, 2012 р. № 5. Друге речення.').length, 2);
  // Пункт 10: «… у паперовій формі. Копія нормативно-правового акта повинна бути підписана …».
  const [ok] = run(PORYADOK, '1) у другому реченні абзацу першого пункту 10 слово «підписана» замінити словом «засвідчена»;');
  assert.equal(ok.ref, 'речення 2 абзацу 1 пункту 10');
  assert.equal(ok.status, 'ok', JSON.stringify(ok));
  assert.match(ok.newText, /повинна бути засвідчена відповідальною особою/);
  const [miss] = run(PORYADOK, '1) у першому реченні абзацу першого пункту 10 слово «підписана» замінити словом «засвідчена»;');
  assert.equal(miss.status, 'no_words');
  assert.match(miss.problems[0], /у реченні 1/);
  const [noSent] = run(PORYADOK, '1) у третьому реченні абзацу першого пункту 10 слово «підписана» виключити;');
  assert.equal(noSent.status, 'no_element');
  const [restate] = run(PORYADOK, '1) друге речення абзацу першого пункту 10 викласти в такій редакції:\n«Нове речення.»;');
  assert.equal(restate.status, 'ok', JSON.stringify(restate));
  assert.match(restate.newText, /у паперовій формі\. Нове речення\.$/);
});

test('позиції переліків і новий документ — «не перевіряється»; їхній текст не стає інструкціями', () => {
  const ins = parsed(
    [
      ZMINY_376,
      '1. У переліку органів, затвердженому зазначеною постановою:',
      '1) позицію',
      '«Комітет з питань',
      'бюджету Мінфін»',
      'замінити такою позицією:',
      '«Комітет з питань',
      'стор. 4',
      '2) у пункті 3 слово «Реєстру» виключити;',
      '2. Доповнити постанову Порядком обміну даними такого змісту:',
      '«ЗАТВЕРДЖЕНО',
      '1. Цей Порядок визначає механізм.',
      '2. Обмін здійснюється щомісяця.»',
    ].join('\n'),
  );
  assert.deepEqual(
    ins.map((x) => [x.status, x.op]),
    // «позицію «…» замінити такою позицією: «…»» — одна інструкція; рядок колонтитула «стор. 4» і текст нової позиції — не інструкції.
    [
      ['unsupported', null],
      ['parsed', 'delete_words'],
      ['unsupported', null],
    ],
  );
  assert.match(ins[0].reason, /позицій/);
  assert.match(ins[2].reason, /новим документом/);
});

test('нова редакція всього документа — «не перевіряється»; інструкція з номером блоку бере акт із себе', () => {
  const ins = parsed(
    [
      'ЗМІНИ, що вносяться до постанов Кабінету Міністрів України від 23 квітня 2001 р. № 376 і від 6 жовтня 2021 р. № 1068',
      '1. Порядок ведення Реєстру, затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, викласти в такій редакції:',
      '«ЗАТВЕРДЖЕНО',
      'ПОРЯДОК ведення Реєстру',
      '1. Цей Порядок визначає механізм.',
      '2. Реєстр веде Мін\'юст.»',
      '2. Підпункт 25 пункту 6 Положення про Бюро економічної безпеки України, затвердженого постановою Кабінету Міністрів України від 6 жовтня 2021 р. № 1068, викласти в такій редакції:',
      '«25) здійснює міжнародне співробітництво;».',
    ].join('\n'),
  );
  assert.equal(ins.length, 2, JSON.stringify(ins.map((x) => x.raw)));
  assert.equal(ins[0].status, 'unsupported');
  assert.equal(ins[1].status, 'parsed');
  assert.equal(ins[1].act.num, '1068');
  assert.equal(ins[1].attachment.word, 'положення');
  assert.equal(ins[1].targetRef, 'підпункт 25 пункту 6');
  assert.deepEqual(ins[1].content, ['25) здійснює міжнародне співробітництво;']);
});

test('«пункт 2 після підпункту 3 доповнити підпунктом»; перенумерація без «відповідно»; латинські двійники літер', () => {
  const [ins] = parsed(`${KMU_HEAD}\n1) пункт 2 після підпункту 3 доповнити підпунктом 3¹ такого змісту:\n«3¹) новий підпункт;»;`);
  assert.equal(ins.op, 'insert_element');
  assert.equal(ins.targetRef, 'пункт 2');
  assert.deepEqual(ins.insert.after, [{ type: 'point', num: '2' }, { type: 'subpoint', num: '3' }]);
  const [ren] = parsed(`${KMU_HEAD}\n1) у пункті 3 абзаци другий та третій вважати абзацами третім та четвертим;`).filter((x) => x.op === 'renumber');
  assert.equal(ren.status, 'parsed');
  assert.equal(parsed(`${KMU_HEAD}\n1) пункти 2 і 3 вважати такими, що втратили чинність;`)[0].op, null);
  // «MBC» латиницею (текст із PDF) і «МВС» кирилицею — ті самі слова.
  assert.equal(findWords('сервісних послуг МВС.', 'послуг MBC').length, 1);
});

test('перенумерація з «відповідно» в кінці; діапазони «другий-третій», «перший - другий», «4-13»', () => {
  const refs = (s) => parseTargets(s).list.map(toRef);
  assert.deepEqual(refs('абзац другий-третій'), ['абзац 2', 'абзац 3']);
  assert.deepEqual(refs('абзаци перший - другий'), ['абзац 1', 'абзац 2']);
  // Звичайний дефіс після назви в множині — діапазон; в однині — надрядковий номер (як і було).
  assert.deepEqual(refs('підпункти 4-6'), ['підпункт 4', 'підпункт 5', 'підпункт 6']);
  assert.deepEqual(refs('підпунктами 5-7'), ['підпункт 5', 'підпункт 6', 'підпункт 7']);
  assert.deepEqual(refs('підпункт 4-1'), ['підпункт 4-1']);
  assert.deepEqual(refs('пункт 26-5'), ['пункт 26-5']);
  assert.deepEqual(refs('статті 5-1'), ['стаття 5-1']);

  for (const tail of [
    "абзаци другий та третій вважати абзацами третім та четвертим відповідно",
    "абзаци другий-третій вважати абзацами третім - четвертим відповідно",
    "абзаци другий та третій вважати відповідно абзацами третім та четвертим",
  ]) {
    const [, ren] = parsed(`${KMU_HEAD}\n1) пункт 45 доповнити абзацом другим такого змісту:\n«новий абзац;».\nУ зв'язку з цим ${tail};`);
    assert.equal(ren.op, 'renumber', tail);
    assert.deepEqual(ren.renumber.from.map(toRef), ['абзац 2 пункту 45', 'абзац 3 пункту 45'], tail);
    assert.deepEqual(ren.renumber.to.map(toRef), ['абзац 3 пункту 45', 'абзац 4 пункту 45'], tail);
  }
  const [, sp] = parsed(`${KMU_HEAD}\n1) пункт 5 доповнити новим підпунктом 4 такого змісту:\n«4) новий підпункт;».\nУ зв'язку з цим підпункти 4-13 вважати підпунктами 5-14 відповідно;`);
  assert.equal(sp.op, 'renumber');
  assert.equal(sp.renumber.from.length, 10);
  assert.equal(toRef(sp.renumber.to[9]), 'підпункт 14 пункту 5');
});

test('«доповнити абзацом другим» + «… вважати … відповідно»: вставка в середину, без хибного «нумерація не узгоджена»', () => {
  const add = '1) пункт 2 доповнити новим абзацом другим такого змісту:\n«Новий другий абзац;».';
  const good = run(PORYADOK, `${add}\nУ зв'язку з цим абзаци другий – дев'ятий вважати абзацами третім – десятим відповідно;`);
  assert.deepEqual(good.map((x) => x.status), ['ok', 'ok']);
  assert.equal(good[0].problems.length, 0);
  assert.equal(good[0].newText.split('\n')[1], 'Новий другий абзац;');
  const bad = run(PORYADOK, `${add}\nУ зв'язку з цим абзаци другий – восьмий вважати абзацами третім – дев'ятим відповідно;`);
  assert.equal(bad[1].status, 'numbering');
  assert.match(bad[1].problems[0], /абзаци 2–9 → 3–10/);
  // Без перенумерації — вставка застосовна, але з попередженням.
  const [silent] = run(PORYADOK, add);
  assert.equal(silent.status, 'ok');
  assert.match(silent.problems[0], /абзаци 2–9 стають 3–10/);
});

test('новий пункт у середину переліку + «пункти 4-22 вважати пунктами 5-23 відповідно»; кількість не збігається', () => {
  const add = '1) частину першу статті 1 доповнити новим пунктом 4 такого змісту:\n«4) вигаданий термін - вигадане визначення;».';
  const [ins, ren] = run(LAW, `${add}\nУ зв'язку з цим пункти 4-22 вважати пунктами 5-23 відповідно;`, LAW_HEAD);
  assert.deepEqual([ins.status, ren.status], ['ok', 'ok']);
  const lines = ins.newText.split('\n');
  assert.equal(lines[4], '4) вигаданий термін - вигадане визначення;');
  assert.match(lines[5], /^4\) кодекс усталеної практики/);
  // У тексті після змін (для звірки порівняльної таблиці) зсунуті пункти мають нові номери.
  const out = run(LAW, `${add}\nУ зв'язку з цим пункти 4-22 вважати пунктами 5-23 відповідно;`, LAW_HEAD);
  const after = out.draft.textOf(locate(LAW, 'частина 1 статті 1').node).split('\n');
  assert.match(after[5], /^5\) кодекс усталеної практики/);
  assert.match(after[after.length - 1], /^23\) технічні умови/);
  // «4-22 → 5-24»: 19 пунктів отримують 20 номерів.
  const [, wrong] = run(LAW, `${add}\nУ зв'язку з цим пункти 4-22 вважати пунктами 5-24 відповідно;`, LAW_HEAD);
  assert.equal(wrong.status, 'numbering');
  assert.match(wrong.problems.join(' '), /19 елементів отримують 20 нових номерів/);
  // Без перенумерації новий пункт 4 — уже наявний номер.
  const [alone] = run(LAW, add, LAW_HEAD);
  assert.equal(alone.status, 'numbering');
  assert.match(alone.problems[0], /пункт 4 уже є/);
  // Новий пункт у кінці не потребує перенумерації.
  const [, extra] = run(LAW, "1) частину першу статті 1 доповнити пунктом 23 такого змісту:\n«23) термін;».\nУ зв'язку з цим пункти 4-22 вважати пунктами 5-23 відповідно;", LAW_HEAD);
  assert.equal(extra.status, 'numbering');
  assert.match(extra.problems[0], /перенумерація не потрібна/);
});

test('PDF: новий зміст у лапках на кількох рядках — не інструкції; вкладені «…» у кінці рядка не закривають його', () => {
  const ins = parsed([
    LAW_HEAD,
    '1) статтю 3 викласти в такій редакції: «Стаття 3. Права учасників',
    '1. Учасники мають право:',
    '1) отримувати інформацію;',
    '2) після закінчення строку звертатися до «Вигаданого центру»',
    '2. Порядок звернення визначає Кабінет Міністрів України»;',
    '2) статтю 4 виключити.',
  ].join('\n'));
  assert.deepEqual(ins.map((x) => [x.op, x.targetRef]), [['restate', 'стаття 3'], ['delete_element', 'стаття 4']]);
  assert.equal(ins[0].content[0].split('\n').length, 5);
  assert.match(ins[0].content[0], /Кабінет Міністрів України$/);
});

test('PDF: текст нерозпізнаної інструкції теж забирається; без закривної лапки — не ковтає наступний блок', () => {
  const ins = parsed([
    LAW_HEAD,
    '1) примітку до розділу викласти в такій редакції: «Примітка. Вигаданий текст:',
    '1) перший;',
    '2) другий»;',
    '2) статтю 4 виключити.',
  ].join('\n'));
  assert.equal(ins.length, 2);
  assert.equal(ins[0].status, 'unrecognized');
  assert.deepEqual([ins[1].op, ins[1].targetRef], ['delete_element', 'стаття 4']);
  // Лапку загублено, далі — новий блок змін: його інструкції лишаються інструкціями.
  const lost = parsed([
    LAW_HEAD,
    '1) статтю 3 викласти в такій редакції: «Стаття 3. Вигаданий текст',
    'без закривної лапки.',
    '2. У Законі України «Про вигадані реєстри» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1):',
    'статтю 7 виключити.',
  ].join('\n'));
  assert.ok(lost.some((x) => x.op === 'delete_element' && x.targetRef === 'стаття 7' && /реєстри/.test(x.act.title || x.act.raw)));
});

test('новий закон із прикінцевими положеннями: його статті й переліки — не інструкції', () => {
  const ins = parsed([
    'З А К О Н У К Р А Ї Н И «Про вигадану допомогу»',
    'Стаття 11. Огляд після звернення',
    '1. Огляд проводиться з метою з’ясування:',
    '1) наявності чи відсутності підстав;',
    '2) потреби в допомозі після її припинення.',
    'Стаття 12. Прикінцеві положення',
    '1. Внести зміни до таких законів України:',
    '1) у Законі України «Про вигадані реєстри» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1):',
    'статтю 7 виключити;',
  ].join('\n'));
  assert.deepEqual(ins.map((x) => [x.status, x.op, x.targetRef]), [['parsed', 'delete_element', 'стаття 7']]);
});

test('«Внести до Порядку …, затвердженого постановою …, зміни, що додаються» — акт і документ для «Зміни, що вносяться до Порядку …»', () => {
  const ins = parsed([
    'Кабінет Міністрів України постановляє: Внести до Порядку ведення Реєстру, затвердженого постановою Кабінету Міністрів України від 1 березня 2001 р. № 376 (Офіційний вісник України, 2001 р., № 10, ст. 409), зміни, що додаються.',
    'ЗАТВЕРДЖЕНО постановою Кабінету Міністрів України',
    'Зміни, що вносяться до Порядку ведення Реєстру',
    '1. Пункт 2 виключити.',
    '2. У пункті 4 слова «один» замінити словами «два».',
  ].join('\n'));
  assert.equal(ins.length, 2);
  for (const x of ins) {
    assert.equal(x.status, 'parsed', x.reason);
    assert.equal(x.act.num, '376');
    assert.equal(x.attachment?.word, 'порядку');
  }
});

test('«у типовому договорі …, затвердженому зазначеною постановою:» — зміни до затвердженого договору, а не до постанови', () => {
  const ins = parsed([
    '1. У постанові Кабінету Міністрів України від 1 березня 2001 р. № 376 (Офіційний вісник України, 2001 р., № 10, ст. 409):',
    '1) у типовому договорі про надання вигаданої послуги, затвердженому зазначеною постановою:',
    'пункт 6 доповнити абзацом такого змісту: «новий обов’язок сторони;»;',
  ].join('\n'));
  assert.equal(ins.length, 1);
  assert.equal(ins[0].act.num, '376');
  assert.equal(ins[0].attachment?.word, 'договорі');
});

test('затверджений документ іншого виду: зміни до типового договору не шукаються в Правилах', () => {
  const rules = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 січня 2020 р. № 1', 'Київ', 'Про вигадану послугу', 'Кабінет Міністрів України постановляє:',
    '1. Затвердити Правила і типовий договір, що додаються.', 'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 січня 2020 р. № 1',
    'ПРАВИЛА', 'надання вигаданої послуги', '1. Ці Правила визначають порядок надання вигаданої послуги.', '2. Послугу надає виконавець.'];
  const contract = ['ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 січня 2020 р. № 1', 'ТИПОВИЙ ДОГОВІР', 'про надання вигаданої послуги',
    '1. Виконавець зобов’язується надавати послугу.', '2. Споживач має право:', '1) отримувати послугу;', '2) отримувати інформацію.'];
  const changes = parsed([
    '1. У постанові Кабінету Міністрів України від 1 січня 2020 р. № 1:',
    '1) у типовому договорі про надання вигаданої послуги, затвердженому зазначеною постановою:',
    'пункт 2 доповнити підпунктом 3 такого змісту: «3) на перерахунок плати.»;',
  ].join('\n'));
  // Договору в тексті немає (лише Правила з майже тією самою назвою) — не вгадуємо, а не «нумерація не узгоджена» в Правилах.
  const [miss] = applyAll(parseStructure(rules.join('\n')), changes, { edition: '20200101' });
  // Це межа сервера (договір може бути додатком до Правил без «ЗАТВЕРДЖЕНО»), а не вада проєкту: «не розпізнано».
  assert.equal(miss.status, 'unrecognized');
  assert.match(miss.problems[0], /не вдалося однозначно визначити затверджений документ/i);
  const [hit] = applyAll(parseStructure([...rules, ...contract].join('\n')), changes, { edition: '20200101' });
  assert.equal(hit.status, 'ok');
  assert.equal(hit.eId, 'att_2__point_2');
});

test('частина з пунктами: новий абзац після пунктів; один текст у лапках на дві частини ділиться за номерами', () => {
  const law = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадані процедури', 'Стаття 1. Обов’язки суду', "1. Суд зобов'язаний:", '1) вести облік;', '2) повідомляти сторони;',
    '3) зберігати матеріали.', '2. Суд розглядає заяву протягом місяця.', '3. Копію ухвали надсилають сторонам.', '4. Четверта частина.'].join('\n'));
  const head = 'Внести до Закону України «Про вигадані процедури» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1) такі зміни:';
  const [abz, c2, c3] = applyAll(law, parsed([
    head,
    "1) частину першу статті 1 доповнити абзацом п'ятим такого змісту: «Суд також веде реєстр.»;",
    '2) частини другу та третю статті 1 викласти в такій редакції: «2. Суд розглядає заяву протягом десяти днів.',
    'Заяву подають письмово.',
    '3. Копію ухвали надсилають сторонам наступного дня.»;',
  ].join('\n')), { edition: '20200101' });
  // Абзаци рахують разом із пунктами: вступ + 3 пункти = 4, новий — п'ятий, після пунктів.
  assert.equal(abz.status, 'ok');
  assert.equal(abz.newText.split('\n').at(-1), 'Суд також веде реєстр.');
  assert.deepEqual([c2.status, c3.status], ['ok', 'ok']);
  assert.equal(c2.newText, '2. Суд розглядає заяву протягом десяти днів.\nЗаяву подають письмово.');
  assert.equal(c3.newText, '3. Копію ухвали надсилають сторонам наступного дня.');
  const [bad] = applyAll(law, parsed(`${head}\n1) частину першу статті 1 доповнити абзацом сьомим такого змісту: «Текст.»;`), { edition: '20200101' });
  assert.equal(bad.status, 'numbering');
  assert.match(bad.problems[0], /разом із пунктами — 4/);
});

// Вигаданий штамп системи документообігу (як у PDF): орган, підписувач і номери — вигадані.
const STAMP = [
  'ДОКУМЕНТ СЕД Міністерство вигаданих справ',
  'України Підписувач Тестенко Тест Тестович Сертифікат 0A1B2C3D4E5F60718293A4B5C6D7E8F901234567 Дійсний з 01.01.2026 10:00:00 по 01.01.2027 10:00:00',
  '123/4/56-26 від 02.02.2026',
  '',
  '7',
];

test('PDF: штамп електронного підпису посеред тексту в лапках — прибирається, текст нового змісту цілий', () => {
  const ins = parsed([
    'Внести до Закону України «Про вигадані процедури» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1) такі зміни:',
    '1) статтю 5 доповнити частиною третьою такого змісту:',
    '«3. Суд повідомляє сторони про дату розгляду',
    ...STAMP,
    'не пізніше ніж за три дні.»;',
    '2) у частині першій статті 6 слово «місяць» замінити словом «тиждень».',
  ].join('\n'));
  assert.equal(ins.length, 2, JSON.stringify(ins.map((x) => x.raw)));
  assert.equal(ins[0].content[0], '3. Суд повідомляє сторони про дату розгляду не пізніше ніж за три дні.');
  assert.equal(ins[1].op, 'replace_words');
  assert.ok(ins.every((x) => x.act?.title?.includes('вигадані процедури')));
});

test('stripStamps: рядки штампа стають порожніми, звичайний текст про сертифікати лишається', () => {
  const text = ['Колонка 1\tКолонка 2', 'Перший абзац ДОКУМЕНТ СЕД Міністерство вигаданих справ', ...STAMP.slice(1), '3.6. Сертифікат у двох примірниках підписується власником.'].join('\n');
  const out = stripStamps(text).split('\n');
  assert.equal(out.length, text.split('\n').length);
  assert.equal(out[1], 'Перший абзац');
  assert.equal(out[2], '');
  assert.equal(out[3], '');
  assert.equal(out.at(-1), '3.6. Сертифікат у двох примірниках підписується власником.');
});

test('«І. Внести до Закону … такі зміни: 1. … 2. У статті 5: 1) … 2) …» — акт для всіх пунктів, стаття — для «1)», «2)»', () => {
  const ins = parsed([
    'Верховна Рада України постановляє: І. Внести до Закону України «Про вигадані процедури» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1) такі зміни:',
    '1. Частину першу статті 2 викласти в такій редакції: «1. Новий текст.»',
    '2. У статті 5:',
    '1) у назві слово «строки» замінити словом «терміни»;',
    '2) у частині третій слово «місяць» замінити словом «тиждень».',
    'II. Прикінцеві положення',
    '1. Цей Закон набирає чинності з дня, наступного за днем його опублікування.',
  ].join('\n'));
  assert.ok(ins.every((x) => x.act?.title?.includes('вигадані процедури')), JSON.stringify(ins.map((x) => [x.raw, x.reason])));
  assert.equal(ins[0].targetRef, 'частина 1 статті 2');
  assert.equal(ins.at(-1).targetRef, 'частина 3 статті 5');
});

test('пункти з літерами «а) б)» під «1) у Законі …:»; уточнення області «у статті 7: … у частині третій: …»', () => {
  const ins = parsed([
    'Внести зміни до таких законодавчих актів України:',
    '1) у Законі України «Про вигадані процедури» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1):',
    'а) у статті 12: абзац перший частини третьої викласти в такій редакції: «3. Новий текст.»;',
    'б) частину другу статті 25 виключити;',
    'в) у статті 7: пункт 3 частини першої виключити; у частині третій: пункт 1 виключити; у пункті 2 слово «А» замінити словом «Б»;',
    "г) у частині п ' ятій статті 9 слово «В» замінити словом «Г»;",
    '2) у Законі України «Про інші вигадані процедури» (Відомості Верховної Ради України, 2021 р., № 2, ст. 3):',
    'а) статтю 4 виключити.',
  ].join('\n'));
  assert.deepEqual(ins.map((x) => x.targetRef), [
    'абзац 1 частини 3 статті 12',
    'частина 2 статті 25',
    'пункт 3 частини 1 статті 7',
    'пункт 1 частини 3 статті 7',
    'пункт 2 частини 3 статті 7',
    'частина 5 статті 9',
    'стаття 4',
  ]);
  assert.ok(ins.slice(0, 6).every((x) => x.act?.title === 'Про вигадані процедури'), JSON.stringify(ins.map((x) => x.act)));
  assert.equal(ins[6].act?.title, 'Про інші вигадані процедури');
});

test('PDF: розірвані номери «4 )», «1 3)»; надрядкові номери на початку рядка — відновлюються або «не розпізнано»', () => {
  const head = 'Внести до Закону України «Про вигадані процедури» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1) такі зміни:';
  const ins = parsed([
    head,
    '4 ) статтю 4 виключити;',
    '1 3) статтю 13 виключити;',
    '1 д) доповнити статтею 135 такого змісту:',
    '1 “Стаття 135 . Нова стаття',
    '1. Текст нової статті.”;',
    '1 2 е) розділ II доповнити главами 1 та 1 такого змісту: «Глава 1. Перша»; «Глава 1. Друга»;',
    '1 у частині першій статті 20 пункт 5 замінити пунктами 5 та 5 такого змісту: «5) перший; 5) другий»;',
    '16. У постанові суду, ухваленій за результатами розгляду, зазначаються:',
  ].join('\n'));
  assert.deepEqual(ins.map((x) => x.targetRef || null).slice(0, 2), ['стаття 4', 'стаття 13']);
  assert.deepEqual(ins[2].insert.nums, ['135-1']);
  assert.match(ins[2].content[0], /^Стаття 135 \. Нова стаття\n1\. Текст нової статті\.$/);
  assert.deepEqual(ins[3].insert.nums, ['1-1', '1-2']);
  assert.equal(ins[4].status, 'unrecognized');
  assert.match(ins[4].reason, /надрядкові номери/);
  assert.equal(ins.length, 5);
});

test('текст нової статті з «16. У постанові суду … зазначаються:» — не заголовок блоку, акт не губиться', () => {
  const ins = parsed([
    'Внести зміни до таких законодавчих актів України:',
    '1) у Законі України «Про вигадані процедури» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1):',
    'а) статтю 29 викласти в такій редакції: «Стаття 29. Зразкова справа',
    '1. Суд розглядає зразкову справу.',
    '16. У постанові суду, ухваленій за результатами розгляду, додатково зазначаються:',
    '1) ознаки типових справ;',
    '2) обставини справи.»;',
    'б) статтю 30 виключити.',
  ].join('\n'));
  assert.equal(ins.length, 2, JSON.stringify(ins.map((x) => x.raw)));
  assert.equal(ins[1].act?.title, 'Про вигадані процедури');
  assert.match(ins[0].content[0], /2\) обставини справи\.$/);
});

test('PDF: надрядковий номер у тексті нового пункту («1 « 24 ) …»); «у пункті 4: …» не стає місцем для нового пункту 4¹', () => {
  const ins = parsed([
    '1. Внести до постанови Кабінету Міністрів України від 1 березня 2001 р. № 376 такі зміни:',
    '1',
    '1) пункт 2 доповнити новим підпунктом 1 такого змісту:',
    '1 «1 ) новий підпункт;»;',
    '2) у пункті 4: слова «старий текст» замінити словами «новий текст»;',
    '1 доповнити новим пунктом 4 такого змісту:',
    '1 «4 . Новий пункт.»;',
  ].join('\n'));
  const adds = ins.filter((x) => x.op === 'insert_element');
  assert.deepEqual(adds.map((x) => [x.targetRef, x.insert.nums]), [['пункт 2', ['1-1']], [null, ['4-1']]]);
});

test('«… вважати …» після нерозібраної заміни не приписується попередній вставці', () => {
  const ins = parsed([
    LAW_HEAD,
    '1) статтю 5 доповнити частиною третьою такого змісту: «3. Нова частина.»;',
    '2) у статті 6: пункти 1–3 частини другої переставити місцями; У зв’язку з цим пункт 4 вважати пунктом 3;',
  ].join('\n'));
  const ren = ins.find((x) => /вважати/.test(x.raw));
  assert.equal(ren.renumber.after, null, JSON.stringify(ren));
  // «замінити пунктами 1 та 2» тепер розбирається — «вважати» стосується саме заміни.
  const ins2 = parsed([
    LAW_HEAD,
    '1) статтю 5 доповнити частиною третьою такого змісту: «3. Нова частина.»;',
    '2) у статті 6: пункти 1–3 частини другої замінити пунктами 1 та 2 такого змісту: «1) перший; 2) другий»; У зв’язку з цим пункт 4 вважати пунктом 3;',
  ].join('\n'));
  const rep = ins2.find((x) => x.op === 'replace_elements');
  assert.equal(ins2.find((x) => /вважати/.test(x.raw)).renumber.after, rep.n);
});

test('доповнити пунктом з номером виключеного: на його місці, з попередженням', () => {
  // У Порядку пункт 13 виключено (лишилася примітка), далі є пункти 14–18.
  const [p13] = run(PORYADOK, '1) доповнити пунктом 13 такого змісту:\n«13. Новий пункт на місці виключеного.».');
  assert.equal(p13.status, 'ok', p13.problems.join('; '));
  assert.match(p13.problems.join(' '), /пункт 13 .*раніше виключено/);
  assert.match(p13.newText, /13\. Новий пункт на місці виключеного\.\n14\. /);
});

test('зміни до статті без назви (Закон № 3392-VI, уривок з порталу): частини рахуються від речення після номера', () => {
  const doc = parseStructure(fixture('3392-17.ed20261022.excerpt.txt'));
  const head = 'Внести до Закону України «Про Перелік документів дозвільного характеру у сфері господарської діяльності» такі зміни:\n';
  const [words] = applyAll(doc, parsed(`${head}1) у частині третій статті 1 слова «суб'єктів господарювання» замінити словами «суб'єктів господарювання та громадян»;`));
  assert.equal(words.status, 'ok');
  assert.equal(words.eId, 'art_1__para_3');
  assert.match(words.newText, /^Забороняється вимагати від суб'єктів господарювання та громадян/);
  // Нова редакція частини першої не забирає номера статті.
  const draft = new Draft(doc);
  const [first] = applyAll(doc, parsed(`${head}1) частину першу статті 1 викласти в такій редакції:\n«Затвердити Перелік документів дозвільного характеру у сфері господарської діяльності згідно з додатком.»;`), { draft });
  assert.equal(first.status, 'ok');
  assert.match(draft.textOf(locate(doc, 'стаття 1').node), /^Стаття 1\.\nЗатвердити Перелік документів дозвільного характеру у сфері господарської діяльності згідно з додатком\.\nТермін/);
  // Назви в такої статті немає — сервер не видає номер статті за назву.
  const [title] = applyAll(doc, parsed(`${head}1) назву статті 1 викласти в такій редакції:\n«Стаття 1. Перелік»;`));
  assert.notEqual(title.status, 'ok');
  assert.match(title.problems.join(' '), /немає назви/);
});

test('зміни до прикінцевих положень статтею: нумерація нового пункту — за «4.», а не за «5)» усередині пункту 2', () => {
  const doc = parseStructure([
    'Стаття 16. Відповідальність',
    '1. Особи несуть відповідальність.',
    '2. Підстави відповідальності:',
    '1) порушення строку;',
    '2) порушення порядку;',
    '3) неподання звіту.',
    'Стаття 17. Прикінцеві та перехідні положення',
    '1. Цей Закон набирає чинності з дня опублікування.',
    '2. Внести зміни до таких законів:',
    '1) у першому вигаданому законі слово "один" замінити словом "два";',
    '2) у другому вигаданому законі статтю 5 виключити;',
    '3) третій вигаданий закон визнати таким, що втратив чинність;',
    '4) у четвертому вигаданому законі слова "рік" замінити словами "два роки";',
    '5) у п\'ятому вигаданому законі частину другу виключити.',
    '3. Вигаданий орган подає звіт щороку.',
    '4. Кабінету Міністрів України привести акти у відповідність.',
  ].join('\n'));
  const one = (t) => applyAll(doc, parsed(`Внести до Закону України «Про вигадане» такі зміни:\n${t}`));
  const [add] = one('1) статтю 17 доповнити пунктом 5 такого змісту:\n«5. Новий пункт.».');
  assert.equal(add.status, 'ok', add.problems.join('; '));
  assert.match(add.newText, /4\. Кабінету Міністрів України привести акти у відповідність\.\n5\. Новий пункт\.$/);
  const [gap] = one('1) статтю 17 доповнити пунктом 6 такого змісту:\n«6. Новий пункт.».');
  assert.equal(gap.status, 'numbering');
  assert.match(gap.problems.join(' '), /останній пункт .* має номер 4; новий мав би бути 5, а не 6/);
  const [sub] = one('1) пункт 2 статті 17 доповнити підпунктом 6 такого змісту:\n«6) новий підпункт.».');
  assert.equal(sub.status, 'ok', sub.problems.join('; '));
  assert.match(sub.newText, /5\) у п'ятому вигаданому законі частину другу виключити\.\n6\) новий підпункт\./);
  const [del, ren] = one('1) пункт 3 статті 17 виключити.\nУ зв\'язку з цим пункт 4 вважати пунктом 3.');
  assert.equal(del.status, 'ok', del.problems.join('; '));
  assert.doesNotMatch(del.newText, /третій вигаданий закон/);
  assert.equal(del.eId, 'art_17__para_3');
  assert.equal(ren?.status, 'ok', ren?.problems.join('; '));
  // Новий пункт на місці чинного, решта зсувається.
  const [mid, shift] = one('1) статтю 17 доповнити новим пунктом 3 такого змісту:\n«3. Новий пункт.».\nУ зв\'язку з цим пункти 3 і 4 вважати відповідно пунктами 4 і 5.');
  assert.equal(mid.status, 'ok', mid.problems.join('; '));
  assert.match(mid.newText, /\n3\. Новий пункт\.\n3\. Вигаданий орган/);
  assert.equal(shift?.status, 'ok', shift?.problems.join('; '));
  // Заміна пунктів: «пункти», а не «частини».
  const [rep] = one('1) пункти 3 і 4 статті 17 замінити пунктом 3 такого змісту:\n«3. Вигаданий орган подає звіт, а Кабінет Міністрів України приводить акти у відповідність.»;');
  assert.equal(rep.status, 'ok', rep.problems.join('; '));
  assert.doesNotMatch(rep.newText, /\n4\. /);
});

// ─── Лапки за один прохід (#150) ────────────────────────────────────────────

test('quoteMatcher дає те саме, що readQuoted, для кожної позиції (псевдовипадкові рядки)', () => {
  let seed = 150;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const alphabet = ['«', '»', '„', '“', '”', '"', '‟', 'а', 'Б', 'в', '1', '7', ' ', ' ', '(', ':', '\n'];
  for (let n = 0; n < 400; n++) {
    const len = 1 + Math.floor(rnd() * 40);
    let t = '';
    for (let i = 0; i < len; i++) t += alphabet[Math.floor(rnd() * alphabet.length)];
    for (const maxLen of [3, 10, 1000]) {
      const m = quoteMatcher(t, maxLen);
      for (let i = 0; i <= t.length; i++) assert.deepEqual(m(i), readQuoted(t, i, maxLen), `${JSON.stringify(t)}, i=${i}, maxLen=${maxLen}`);
    }
  }
});

test('quoteMatcher: закривна лапка рівно на межі maxLen і за нею — як у readQuoted', () => {
  for (const len of [99_999, 100_000, 100_001]) {
    const t = `«${'а'.repeat(len - 1)}» далі`;
    const expected = readQuoted(t, 0, 100_000);
    assert.deepEqual(quoteMatcher(t, 100_000)(0), expected);
    assert.equal(expected === null, len > 100_000, `закривна на відстані ${len}`);
  }
});

test('розбір змін не сповільнюється квадратично на тисячах вкладених чи незакритих лапок', () => {
  const cpu = (text) => {
    const t0 = process.cpuUsage();
    parseInstructions(text);
    const d = process.cpuUsage(t0);
    return (d.user + d.system) / 1000;
  };
  const n = 33_000;
  const cases = {
    'вкладені лапки': ['«а '.repeat(n) + 'б» '.repeat(n), 'ва '.repeat(n) + 'бг '.repeat(n)],
    'незакриті лапки': ['«'.repeat(n), 'а'.repeat(n)],
    'незакриті лапки зі словами': [`Пункт 2 доповнити словами ${'«а '.repeat(n)}`, `Пункт 2 доповнити словами ${'ва '.repeat(n)}`],
  };
  for (const [name, [hard, plain]] of Object.entries(cases)) {
    assert.equal(hard.length, plain.length);
    const base = cpu(plain);
    const spent = cpu(hard);
    assert.ok(spent <= Math.max(1500, 5 * base), `${name}: ${Math.round(spent)} мс процесора проти ${Math.round(base)} мс на звичайному тексті тієї самої довжини`);
  }
});
