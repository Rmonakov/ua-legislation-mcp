// Структура тексту (Akoma Ntoso): дерево елементів, розбір посилань, пошук елемента.
// Справжні тексти з порталу data.rada.gov.ua (відкриті дані) — у test/fixtures:
//   1315-18.ed20250828.txt — Закон «Про стандартизацію» (повністю);
//   8073-10.ed20261115.excerpt.txt — КУпАП, уривок: назва і розділ I — початок глави 4 (статті 1–33);
//   376-2001-p.ed20251011.txt — постанова КМУ № 376 і затверджений нею Порядок (повністю).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { changedFragment, comparableText, diffLines, displayNum, locate, nodeLabel, normalizeNum, ordinalValue, parseReference, parseStructure } from '../src/structure.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const LAW = parseStructure(fixture('1315-18.ed20250828.txt'));
const CODE = parseStructure(fixture('8073-10.ed20261115.excerpt.txt'));
const CMU = parseStructure(fixture('376-2001-p.ed20251011.txt'));

const found = (doc, ref) => {
  const r = locate(doc, ref);
  assert.equal(r.found, true, `${ref}: ${r.error}`);
  return r;
};
const missing = (doc, ref) => {
  const r = locate(doc, ref);
  assert.equal(r.found, false, `${ref} несподівано знайдено: ${r.eId}`);
  return r.error;
};

test('порядкові слова в родах і відмінках', () => {
  for (const [w, n] of [
    ['перша', 1], ['першої', 1], ['першій', 1], ['першу', 1], ['перший', 1], ['першого', 1],
    ['друга', 2], ['другої', 2], ['другому', 2], ['третя', 3], ['третьої', 3], ['третій', 3], ['третю', 3],
    ["п'ята", 5], ['п’ятої', 5], ["п'ятнадцятої", 15], ['сьомий', 7], ['восьмого', 8], ["дев'ятнадцята", 19], ['двадцятий', 20],
  ]) {
    assert.equal(ordinalValue(w), n, w);
  }
  assert.equal(ordinalValue('статті'), null);
  assert.equal(ordinalValue('перевірка'), null);
});

test('розбір посилання: від більшого до меншого, eId, помилки', () => {
  assert.deepEqual(parseReference('пункт 3 частини першої статті 23').steps, [
    { type: 'article', num: '23' },
    { type: 'para', num: '1' },
    { type: 'point', num: '3' },
  ]);
  assert.deepEqual(parseReference('підпункт «а» пункту 2 частини другої статті 23¹').steps, [
    { type: 'article', num: '23-1' },
    { type: 'para', num: '2' },
    { type: 'point', num: '2' },
    { type: 'subpoint', num: 'а' },
  ]);
  assert.deepEqual(parseReference('абзац двадцять перший пункту 4 розділу VI').steps, [
    { type: 'section', num: 'VI' },
    { type: 'point', num: '4' },
    { type: 'subpara', num: '21' },
  ]);
  assert.deepEqual(parseReference('пункт 14 Порядку, затвердженого постановою').steps, [
    { type: 'attachment', name: 'порядку' },
    { type: 'point', num: '14' },
  ]);
  assert.deepEqual(parseReference('art_14-2__para_1__point_3').steps, [
    { type: 'article', num: '14-2' },
    { type: 'para', num: '1' },
    { type: 'point', num: '3' },
  ]);
  assert.equal(parseReference('').ok, false);
  assert.equal(parseReference('про стандартизацію').ok, false);
  assert.match(parseReference('статті нуль').error, /номер після «статті»/);
  assert.equal(normalizeNum('23¹'), '23-1');
  assert.equal(displayNum('14-1'), '14¹');
  assert.equal(displayNum('172-1-1'), '172¹⁻¹');
  assert.equal(displayNum('212-21'), '212²¹');
  assert.equal(displayNum('VI'), 'VI');
  assert.equal(displayNum('13-А'), '13-А');
  assert.equal(nodeLabel({ type: 'article', num: '30-1' }), 'Стаття 30¹');
  assert.equal(nodeLabel({ type: 'para', num: '2' }), 'частина друга');
  assert.equal(nodeLabel({ type: 'subpoint', num: 'б' }), 'підпункт «б»');
});

test('вигаданий текст: нумеровані частини, пункти, підпункти, абзаци, примітки, підпис', () => {
  const doc = parseStructure([
    'ЗАКОН УКРАЇНИ',
    'Про тестування',
    'Розділ I',
    'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
    'Стаття 1. Терміни',
    '1. У цьому Законі терміни вживаються в такому значенні:',
    '1) перший термін;',
    '2) другий термін, що охоплює:',
    'а) складник один;',
    'б) складник два;',
    '{Пункт 2 частини першої статті 1 із змінами (тестові дані)}',
    '3) третій термін.',
    '2. Друга частина:',
    'абзац другий частини другої;',
    'абзац третій частини другої.',
    'Стаття 2. Без нумерації частин',
    'Перша частина без номера.',
    'Друга частина без номера містить перелік:',
    '1) пункт один;',
    '2) пункт два.',
    'Третя частина без номера.',
    'Примітка. Тестова примітка до статті.',
    'Президент України',
    'І.ПРІЗВИЩЕ',
    'м. Київ',
  ].join('\n'));
  assert.equal(found(doc, 'пункт 2 частини першої статті 1').text.split('\n')[0], '2) другий термін, що охоплює:');
  const sub = found(doc, 'підпункт «б» пункту 2 частини першої статті 1');
  assert.equal(sub.eId, 'art_1__para_1__point_2__subpoint_б');
  assert.equal(sub.text, 'б) складник два;');
  assert.deepEqual(found(doc, 'пункт 2 частини першої статті 1').notes, ['{Пункт 2 частини першої статті 1 із змінами (тестові дані)}']);
  assert.equal(found(doc, 'абзац третій частини другої статті 1').text, 'абзац третій частини другої.');
  assert.equal(found(doc, 'частина третя статті 2').text, 'Третя частина без номера.');
  assert.equal(found(doc, 'пункт 2 частини другої статті 2').text, '2) пункт два.');
  assert.equal(found(doc, 'примітка до статті 2').text, 'Примітка. Тестова примітка до статті.');
  // Підпис не потрапляє до норми.
  assert.doesNotMatch(found(doc, 'стаття 2').text, /Президент|Київ/);
  assert.match(missing(doc, 'частина четверта статті 2'), /Наявні частини: 1, 2, 3\./);
  assert.match(missing(doc, 'абзац п\'ятий частини другої статті 1'), /Абзаців у цьому елементі: 3/);
});

test('злиті надрядкові номери: лише якщо послідовність продовжується', () => {
  const nums = (doc) => doc.root.children.map((a) => a.num);
  const arts = (...ns) => parseStructure(ns.map((n) => `Стаття ${n}. Назва\nТекст.`).join('\n'));
  assert.deepEqual(nums(arts('14', '141', '142', '15')), ['14', '14-1', '14-2', '15']);
  assert.deepEqual(nums(arts('1', '2', '23', '23-1', '24')), ['1', '2', '23', '23-1', '24']);
  assert.deepEqual(nums(arts('9', '10', '11')), ['9', '10', '11']);
  assert.deepEqual(nums(arts('212', '2121', '21221', '213')), ['212', '212-1', '212-21', '213']);
  // Останній у переліку злитий номер не відновити напевно — лишається як на порталі, але знаходиться і як «32¹».
  const last = arts('31', '32', '321');
  assert.deepEqual(nums(last), ['31', '32', '321']);
  assert.equal(locate(last, 'стаття 32¹').eId, 'art_321');
  // КУпАП: «Стаття 1721-1» — це 172¹⁻¹.
  const k = arts('172', '1721', '1721-1', '1722', '173');
  assert.deepEqual(nums(k), ['172', '172-1', '172-1-1', '172-2', '173']);
  assert.equal(locate(k, 'стаття 172¹⁻¹').eId, 'art_172-1-1');
  // Виключена стаття і нова з тим самим номером (так у КУпАП зі статтею 163): береться чинна.
  const dup = parseStructure('Стаття 162. Назва\nТекст.\nСтаття 163. {Статтю 163 виключено}\nСтаття 163. Нова назва\nНовий текст.\nСтаття 164. Назва\nТекст.');
  assert.equal(locate(dup, 'стаття 163').text, 'Стаття 163. Нова назва\nНовий текст.');
});

test('порівняння редакцій: злиті номери й апострофи — не зміна', () => {
  // Поточна редакція КУпАП і майбутні записують те саме по-різному (перевірено на 8073-10, 28.11.2026).
  assert.equal(comparableText('Стаття 1721-1. Порушення'), comparableText('Стаття 172-1-1. Порушення'));
  assert.equal(comparableText("статтями 411 - 413, пов'язані"), comparableText('статтями 41-1 - 41-3, пов’язані'));
  assert.deepEqual(diffLines('Стаття 141. Назва\nТекст.', 'Стаття 14-1. Назва\nТекст.'), { same: true, removed: [], added: [] });
  const d = diffLines('Стаття 413. Назва\nколективних угод, договорів\nКінець.', 'Стаття 41-3. Назва\nколективних договорів, угод\nКінець.');
  assert.equal(d.same, false);
  assert.deepEqual(d.removed, ['колективних угод, договорів']);
  assert.deepEqual(d.added, ['колективних договорів, угод']);
  assert.deepEqual(diffLines('а\nб', 'а\nб\nв'), { same: false, removed: [], added: ['в'] });
  // Довгий рядок: лише змінений фрагмент (ст. 212³ КУпАП за Законом № 3077-IX).
  const f = changedFragment(
    "оприлюднення якої передбачено законами України \"Про доступ до публічної інформації\" та \"Про запобігання корупції\", -",
    'оприлюднення якої передбачено законами України "Про доступ до публічної інформації", "Про службу в органах місцевого самоврядування" та "Про запобігання корупції", -',
    2,
  );
  assert.equal(f.old, '…до публічної [інформації"] та "Про…');
  assert.equal(f.new, '…до публічної [інформації", "Про службу в органах місцевого самоврядування"] та "Про…');
  assert.deepEqual(changedFragment('а б в', 'а б х в', 5), { old: 'а б [немає] в', new: 'а б [х] в' });
});

test('закон 1315-18: частини, пункти, розділ «Прикінцеві та перехідні положення»', () => {
  const p = found(LAW, 'пункт 1 частини першої статті 1');
  assert.equal(p.eId, 'art_1__para_1__point_1');
  assert.equal(p.path, 'Розділ I → Стаття 1 → частина перша → пункт 1');
  assert.match(p.text, /^1\) європейський стандарт - регіональний стандарт/);

  const part = found(LAW, 'частина друга статті 1');
  assert.match(part.text, /^2\. Терміни "розумне пристосування"/);
  assert.match(part.notes[0], /^\{Частина друга статті 1 із змінами/);

  // Примітка до пункту 10 стоїть у тексті одразу після нього — і прив'язується до нього.
  assert.match(found(LAW, 'пункт 10 частини першої статті 1').notes[0], /^\{Пункт 10 частини першої статті 1/);

  // Сам портал пише: «{Абзац сьомий пункту 3 розділу VI … із змінами}» — примітка після того самого абзацу.
  const ab7 = found(LAW, 'абзац сьомий пункту 3 розділу VI');
  assert.equal(ab7.eId, 'sec_VI__point_3__subpara_7');
  assert.match(ab7.text, /^Центральні органи виконавчої влади мають право замовляти/);
  assert.match(ab7.notes[0], /^\{Абзац сьомий пункту 3 розділу VI/);

  assert.match(found(LAW, 'підпункт 4 пункту 5 розділу VI').text, /^4\) у частині другій статті 9 Закону України "Про регулювання містобудівної діяльності"/);
  assert.match(missing(LAW, 'підпункт 1 пункту 5 розділу VI'), /Наявні підпункти: 2, 4, 5\./);
  assert.match(missing(LAW, "частина п'ята статті 1"), /У «Розділ I → Стаття 1» немає: частина п'ята\. Наявні частини: 1, 2\./);
  assert.match(missing(LAW, 'стаття 99'), /Наявні статті: 1, 2, 3/);
  // Підпис Президента не є абзацом пункту 6.
  assert.doesNotMatch(found(LAW, 'пункт 6 розділу VI').text, /ПОРОШЕНКО|Київ/);

  // «частина N статті M» знаходиться в усіх статтях з нумерованими частинами.
  for (const art of LAW.root.children.flatMap((s) => s.children).filter((x) => x.type === 'article')) {
    for (const para of art.children.filter((c) => c.type === 'para')) {
      assert.equal(found(LAW, `${nodeLabel(para)} статті ${art.num}`).eId, para.eId);
    }
  }
});

test('КУпАП: ненумеровані частини, злиті надрядкові номери (141 = 14¹), примітки', () => {
  const a = found(CODE, 'частина друга статті 14¹');
  assert.equal(a.eId, 'art_14-1__para_2');
  assert.equal(a.path, 'Розділ II → Глава 2 → Стаття 14¹ → частина друга'); // для людини — як у документах
  assert.match(a.text, /^За наявності обставин, які свідчать про вчинення порушення/);
  // Те саме за номером, як його пише портал, і за ідентифікатором.
  assert.equal(found(CODE, 'статті 141').eId, 'art_14-1');
  assert.equal(found(CODE, 'art_14-1__para_2').eId, 'art_14-1__para_2');

  assert.equal(found(CODE, 'стаття 2').node.children.filter((c) => c.type === 'para').length, 5);
  assert.match(found(CODE, 'частина п\'ята статті 2').text, /^Питання щодо адміністративної відповідальності за порушення митних правил/);

  const p = found(CODE, 'пункт 5¹ частини першої статті 24');
  assert.equal(p.eId, 'art_24__para_1__point_5-1');
  assert.equal(p.text, '51) громадські роботи;');
  assert.equal(found(CODE, 'абзац другий пункту 5 частини першої статті 24').text, 'позбавлення права обіймати певні посади або займатися певною діяльністю;');
  assert.match(found(CODE, 'частина друга статті 24').text, /^Законами України може бути встановлено й інші/);
  // «пункт 3 статті 24» — без частини: у статті одна частина з пунктами, тож однозначно.
  assert.equal(found(CODE, 'пункт 3 статті 24').eId, 'art_24__para_1__point_3');
  assert.match(missing(CODE, 'пункт 9 частини першої статті 24'), /Наявні пункти: 1, 2, 3, 4, 5, 5¹, 6, 6¹, 7, 8\./);

  assert.match(found(CODE, 'примітка до статті 22').text, /^Примітка\. Положення цієї статті не застосовуються/);
  // Примітка — не частина статті: у статті 22 одна частина.
  assert.match(missing(CODE, 'частина друга статті 22'), /Наявні частини: 1\./);

  for (const [ref, eId] of [['стаття 27-1', 'art_27-1'], ['стаття 30¹', 'art_30-1'], ['стаття 32-1', 'art_32-1'], ['глава 3', 'chp_3'], ['розділ II', 'sec_II']]) {
    assert.equal(found(CODE, ref).eId, eId, ref);
  }
  assert.match(missing(CODE, 'частина шоста статті 2'), /Наявні частини: 1, 2, 3, 4, 5\./);
});

test('постанова КМУ 376-2001-п: пункти постанови й затвердженого Порядку, 1¹', () => {
  assert.equal(CMU.attachments.length, 1);
  assert.match(CMU.attachments[0].heading, /^Порядок ведення Єдиного державного реєстру нормативно-правових актів/);

  // Пункти постанови.
  assert.deepEqual(CMU.root.children.map((c) => c.num), ['1', '1-1', '2']);
  const p11 = found(CMU, 'пункт 1¹ постанови');
  assert.equal(p11.eId, 'point_1-1');
  assert.equal(p11.path, 'Постанова → пункт 1¹');
  assert.equal(found(CMU, 'пункт 14 Порядку').path, 'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним → пункт 14');
  assert.equal(found(CMU, 'пункт 11').eId, 'point_1-1'); // так номер записано на порталі
  const p2 = found(CMU, 'пункт 2 постанови');
  assert.equal(p2.text.split('\n').length, 3);
  assert.doesNotMatch(p2.text, /ЄХАНУРОВ|Перший/); // підпис — не норма

  // Пункти Порядку.
  const p14 = found(CMU, 'пункт 14 Порядку');
  assert.equal(p14.eId, 'att_1__point_14');
  assert.equal(p14.text.split('\n').length, 7);
  assert.equal(found(CMU, 'абзац третій пункту 14 Порядку').text, 'назва акта;');
  // Без уточнення: у постанові пункту 14 немає — знайдено в Порядку, з поясненням.
  const auto = found(CMU, 'пункт 14');
  assert.equal(auto.eId, 'att_1__point_14');
  assert.match(auto.scopeNote, /Знайдено в затвердженому документі «Порядок ведення/);
  assert.equal(found(CMU, 'att_1__point_6').text.split('\n').length, 2);
  // Підзаголовки («Склад Реєстру») — не абзаци попереднього пункту.
  assert.doesNotMatch(found(CMU, 'пункт 5 Порядку').text, /Склад Реєстру/);
  assert.match(missing(CMU, 'пункт 7 Порядку'), /Наявні пункти: 1, 2, 3, 4, 5, 6, 8, 9/);
});

test('затверджений документ за словом не з початку назви («пункт 2 … вимог»)', () => {
  const text = [
    'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
    'ПОСТАНОВА',
    '1. Затвердити Обов’язкові вимоги і Порядок, що додаються.',
    'Прем’єр-міністр України',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'від 1 січня 2025 р. № 1',
    'ОБОВ’ЯЗКОВІ ВИМОГИ',
    'до тестового засобу',
    '1. Перший пункт вимог.',
    '2. Другий пункт вимог:',
    'абзац другий пункту 2 вимог.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'від 1 січня 2025 р. № 1',
    'ПОРЯДОК',
    'тестовий',
    '1. Перший пункт порядку.',
  ].join('\n');
  const doc = parseStructure(text);
  const r = locate(doc, 'абзацу другого пункту 2 вимог');
  assert.ok(r.found, r.error);
  assert.match(r.path, /вимоги.*→ пункт 2 → абзац другий/i);
  assert.equal(locate(doc, 'пункт 1 Порядку').text, '1. Перший пункт порядку.');
});
