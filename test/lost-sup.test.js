// Загублена маленька цифра номера (#202): PDF відриває її («статті 4¹» → «1» рядком вище і «статті 4») або зливає з номером («статті 312»).
// Відповідь — «перевірте номер» з можливим номером, ніколи не «є» чи «можна застосувати» і не «немає». Без мережі; усі акти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { findReferences, tornDigits } from '../src/references.js';
import { locate, lostSup, parseStructure } from '../src/structure.js';
import { statsOf } from '../src/usage-stats.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const parts = (from, to, word) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}. ${word} ${from + i}.`);
const LAW_TEXT = [
  'ЗАКОН УКРАЇНИ', 'Про вигаданий облік зразків',
  'Стаття 4. Облік зразків', ...parts(1, 3, 'Зразок записують до журналу'),
  'Стаття 4-1. Електронний облік', ...parts(1, 7, 'Електронний запис перевіряє рада'),
  'Стаття 5. Рада', '1. Рада діє щороку.', '2. Рада звітує.',
  'Стаття 31. Звіт', '1. Звіт подають щороку.',
  'Стаття 31-1. Форма звіту', '1. Форму звіту затверджує рада.',
  'Стаття 31-2. Строк звіту', '1. Звіт подають до 1 березня.', '2. Звіт зберігають рік.',
  'Стаття 32. Прикінцеве', '1. Закон діє.',
];
const KMU_TEXT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 березня 2023 р. № 9202', 'Київ', 'Про вигадані журнали', 'Кабінет Міністрів України постановляє:',
  ...Array.from({ length: 13 }, (_, i) => `${i + 1}. Журнал ${i + 1} веде рада.`),
  ...[1, 2, 3, 4].map((k) => `13-${k}. Додатковий журнал ${k} веде громада.`),
  '14. Журнал 14 веде рада.', '15. Журнал 15 веде рада.', '16. Журнал 16 веде рада.', '16-1. Електронний журнал веде громада.', '17. Журнали зберігають.',
  "Прем'єр-міністр України", 'І. ПЕТРЕНКО',
];
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };
const ACTS = {
  '9201-20': { card: { nreg: '9201-20', nazva: 'Про вигаданий облік зразків', status: 5, orgdat: 20230201, orgnum: '9201-IX', poddat: 20230201, types: '1', org: 1, eds: [{ datred: 20230201 }] }, text: LAW_TEXT.join('\r\n') },
  '9202-2023-п': { card: { nreg: '9202-2023-п', nazva: 'Про вигадані журнали', status: 5, orgdat: 20230301, orgnum: '9202', poddat: 20230301, types: '2', org: 2, eds: [{ datred: 20230301 }] }, text: KMU_TEXT.join('\r\n') },
};
function makeIndex() {
  const idx = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-sup-')), indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251([DOC_TXT, '9000201\t9201-20\tПро вигаданий облік зразків\t5\t1\t1:20230201:9201-IX\t\t1\t20230201',
    '9000202\t9202-2023-п\tПро вигадані журнали\t5\t2\t2:20230301:9202\t\t1\t20230301'].join('\r\n')));
  return idx;
}
const deps = () => ({ client: { peekCard: () => null, hasText: () => true, getCard: async (n) => ACTS[n].card, getText: async (n, ed) => ({ text: ACTS[n].text, edition: String(ed), card: ACTS[n].card }) }, index: makeIndex(), dicts: DICTS, date: '20260601' });
const check = async (text) => {
  const rep = await checkReferences({ text, ...deps() });
  const view = reportView(rep);
  return { view, out: reportText(view), el: rep.rows.flatMap((r) => r.elements || []) };
};
const LAW = 'Закону України «Про вигаданий облік зразків»';
const KMU = 'постанови Кабінету Міністрів України від 1 березня 2023 р. № 9202 «Про вигадані журнали»';
const show = (x) => JSON.stringify(x, null, 1);

test('«1» рядком вище і «частини сьомої статті 4», а частин у статті 4 лише три: «перевірте — можливо, стаття 4¹», а не «немає»', async () => {
  for (const text of [`Рада звітує про роботу громади відповідно до\n1\nчастини сьомої статті 4 ${LAW}.`, `Рада звітує про роботу громади відповідно до\n1 частини сьомої статті 4 ${LAW}.`]) {
    const { view, out, el } = await check(text);
    assert.equal(el.length, 1, out);
    assert.deepEqual([el[0].found, el[0].unverifiable, el[0].lostSup], [false, true, 'стаття 4¹'], show(el));
    assert.match(out, /частини сьомої статті 4: перевірте — можливо, стаття 4¹/);
    assert.match(out, /Можливо, стаття 4¹|можливо, стаття 4¹: біля посилання в тексті окремо стоїть «1»/);
    assert.match(out, /наявні частини: 1, 2, 3/i);
    assert.doesNotMatch(out, /НЕМАЄ|статті 4: є|немає в редакції|✔ Статті й пункти/);
    assert.deepEqual([view.summary.elements.missing, view.summary.elements.unchecked, view.summary.elements.lostSup], [0, 0, 1]);
  }
});

test('«статті 312», якої немає, а є 31² — «перевірте: можливо, стаття 31²»; є і 312, і 31² — береться 312', async () => {
  const { out, el } = await check(`Звіт подають відповідно до частини другої статті 312 ${LAW}.`);
  assert.deepEqual([el[0].found, el[0].lostSup], [false, 'стаття 31²'], show(el));
  assert.match(out, /статті 312: перевірте — можливо, стаття 31²/);
  assert.doesNotMatch(out, /НЕМАЄ/);

  const both = parseStructure(['КОДЕКС УКРАЇНИ', 'Вигаданий кодекс', 'Стаття 31. Рада', 'Рада діє.', 'Стаття 31-2. Звіт ради', 'Рада звітує.', 'Стаття 310. Облік', 'Облік ведуть.', 'Стаття 311. Журнал', 'Журнал ведуть.', 'Стаття 312. Архів', 'Архів зберігають.'].join('\n'));
  const loc = locate(both, 'стаття 312');
  assert.deepEqual([loc.found, loc.eId], [true, 'art_312'], show(loc.path));
  assert.match(loc.text, /Архів/);
  assert.equal(locate(both, 'стаття 31²').found, true);
});

test('те саме для пунктів: «пункт 161» → 16¹, «пункт 134» → 13⁴', async () => {
  const { out, el } = await check(`Журнали ведуть відповідно до пункту 161 ${KMU}. Записи звіряють згідно з пунктом 134 ${KMU}.`);
  assert.deepEqual(el.map((e) => [e.found, e.lostSup]), [[false, 'пункт 16¹'], [false, 'пункт 13⁴']], show(el));
  assert.doesNotMatch(out, /НЕМАЄ/);
  assert.match(out, /загублено маленьку цифру номера[^\n]*: 2 /);
});

test('без ознак відірваної цифри і без схожого номера — «немає», як і раніше', async () => {
  // «Частина сьома статті 4» без цифри поруч: стаття 4 є, тож частіше це помилка автора; «стаття 77» — схожого номера в законі немає.
  for (const ref of ['частини сьомої статті 4', 'статті 77', 'частини п’ятої статті 5', 'частини п’ятої статті 312']) {
    const { out, el } = await check(`Рада звітує відповідно до ${ref} ${LAW}.`);
    assert.deepEqual([el[0].found, el[0].unverifiable, el[0].lostSup], [false, false, undefined], `${ref}: ${show(el)}`);
    assert.match(out, /НЕМАЄ/);
  }
  // Цифра є, а такого елемента з нею в законі немає.
  const { el } = await check(`Рада звітує відповідно до\n3\nчастини сьомої статті 4 ${LAW}.`);
  assert.deepEqual([el[0].found, el[0].unverifiable], [false, false], show(el));
});

test('елемент є за написаним номером — «є», хоч поруч і стоїть цифра', async () => {
  const { el } = await check(`Рада звітує відповідно до\n1\nчастини другої статті 4 ${LAW}.`);
  assert.deepEqual([el[0].found, el[0].lostSup], [true, undefined], show(el));
});

test('пункт виключено за приміткою, а є такий самий з маленькою цифрою: підказка лише з цифрою поруч', () => {
  const doc = parseStructure([...KMU_TEXT.slice(0, 6), '1. Журнал веде рада.', '{Пункт 2 виключено на підставі Постанови КМ № 9 від 01.02.2024}', '2-1. Електронний журнал веде громада.', '3. Журнали зберігають.'].join('\n'));
  assert.equal(locate(doc, 'пункт 2').found, false);
  assert.equal(lostSup(doc, 'пункт 2'), null);
  assert.deepEqual([lostSup(doc, 'пункт 2', { digits: ['1'] })?.label, lostSup(doc, 'пункт 2', { digits: ['1'] })?.byDigits], ['пункт 2¹', ['1']]);
});

test('цифра біля посилання: рядок вище або початок рядка; номер сторінки, дата й нумерація тексту — не вона', () => {
  assert.deepEqual(tornDigits(['текст', '1 2', 'статті 4 Закону'], 3), ['1', '2']);
  assert.deepEqual(tornDigits(['1 статті 4 Закону'], 1), ['1']);
  assert.deepEqual(tornDigits(['текст', '', '7', 'статті 4 Закону'], 4), []);
  for (const line of ['1. Статті 4 Закону', '1) статті 4 Закону', '12 лютого 2024 року статті 4', '2024 статті 4', 'статті 4 Закону']) assert.deepEqual(tornDigits([line], 1), [], line);
  const [m] = findReferences(`відповідно до\n1\nчастини сьомої статті 4 ${LAW}`, { codes: [] }).mentions;
  assert.deepEqual(m.elementsDigits, ['1']);
});

test('перевірка проєкту: таке посилання — у «перевірити самостійно» з можливим номером, а не помилка й не «без зауважень»', async () => {
  const text = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'Про вигадану звітність', `Відповідно до частини другої статті 312 ${LAW} Кабінет Міністрів України постановляє:`, '1. Раді звітувати щороку.', '2. Ця постанова набирає чинності з дня її опублікування.'].join('\n');
  const out = projectText(projectView(await checkProject({ text, ...deps() })));
  assert.match(out, /можливо, стаття 31²/i);
  assert.doesNotMatch(out, /НЕМАЄ/);
});

// ─── Зміни (check_amendments) ──────────────────────────────────────────────

// Стаття 166 без частин; у 166¹, 166² і 166¹⁰ частини різні: частини другої немає ніде, є лише 2² у статті 166¹⁰.
const CODE = parseStructure([
  'КОДЕКС УКРАЇНИ', 'Вигаданий кодекс про облік',
  'Стаття 166. Облік', 'Облік ведуть безоплатно.',
  'Стаття 166-1. Журнал', '1. Журнал веде рада.', '3. Журнал зберігають рік.',
  'Стаття 166-10. Архів', '1. Архів веде громада.', '2-1. Архів відкритий.', '2-2. Архів зберігають довіку.', '3. Архів звіряють.',
  'Стаття 167. Рада', '1. Рада діє.',
].join('\n'));
const apply = (doc, act, ...lines) => applyAll(doc, parseInstructions([`Внести до ${act} такі зміни:`, ...lines].join('\n')).instructions, { edition: '20260101' });
const CODE_ACT = 'Закону України «Про вигаданий кодекс про облік»';

test('відірвано цифри у двох номерах: «частина 2 статті 166» — названо всі варіанти, жодного не вибрано', () => {
  const [a] = apply(CODE, CODE_ACT, '1) частину другу статті 166 викласти в такій редакції:', '«2. Архів зберігають сто років.».');
  assert.equal(a.status, 'unrecognized', show(a));
  assert.equal(a.ok, false);
  assert.match(a.problems.join(' '), /частина 2¹ статті 166¹⁰/);
  assert.match(a.problems.join(' '), /частина 2² статті 166¹⁰/);
  assert.match(a.problems.join(' '), /перевірте номер за оригіналом/);
  assert.equal(a.eId ?? null, null);
});

test('обидві цифри стоять рядком вище — перший варіант за ними, решту теж названо', () => {
  const [a] = apply(CODE, CODE_ACT, '2 10', '1) частину другу статті 166 викласти в такій редакції:', '«2. Архів зберігають сто років.».');
  assert.equal(a.status, 'unrecognized', show(a));
  assert.match(a.problems.join(' '), /номер — частина 2² статті 166¹⁰: .*поруч окремо стоїть «10», «2»|номер — частина 2² статті 166¹⁰: .*поруч окремо стоїть «2», «10»/);
  assert.match(a.problems.join(' '), /ще тут: частина 2¹ статті 166¹⁰/);
});

test('цифра рядком вище заголовка «У статті 166:» належить усім змінам під ним', () => {
  const law = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадані гарантії', 'Стаття 7. Рада', 'Рада діє.',
    ...[1, 2, 3].flatMap((k) => [`Стаття 7-${k}. Звіт ${k}`, '1. Звіт є.', '2. Звіт подають щороку.', '3. Звіт відкритий.']), 'Стаття 8. Закон', 'Закон діє.'].join('\n'));
  const act = 'Закону України «Про вигадані гарантії»';
  const body = ['1. У статті 7:', '1) у частині другій слово «щороку» замінити словом «щомісяця»;', '2) у частині третій слово «відкритий» замінити словом «публічний».'];
  const without = applyAll(law, parseInstructions([`Внести до ${act} такі зміни:`, ...body].join('\n')).instructions, { edition: '20260101' });
  const rs = applyAll(law, parseInstructions([`Внести до ${act} такі зміни:`, '2', ...body].join('\n')).instructions, { edition: '20260101' });
  assert.deepEqual(rs.map((r) => r.status), ['unrecognized', 'unrecognized'], show(rs));
  for (const r of rs) assert.match(r.problems.join(' '), /у «Стаття 7²[^»]*» ця зміна виконується/);
  // Без цифри зміна виконується в усіх трьох: жодної не вибрано, названо всі.
  assert.deepEqual(without.map((r) => r.status), ['unrecognized', 'unrecognized'], show(without));
  for (const r of without) assert.match(r.problems.join(' '), /стаття 7¹, 7², 7³/);
});

test('зміни: немає ні схожого номера, ні цифри — «немає такого елемента»; пояснено не всі елементи — теж', () => {
  const [a] = apply(CODE, CODE_ACT, '1) частину п’яту статті 167 виключити.');
  assert.equal(a.status, 'no_element', show(a));
  const [b] = apply(CODE, CODE_ACT, '1) статтю 99 виключити.');
  assert.equal(b.status, 'no_element', show(b));
});

test('підказка ніколи не стає «можна застосувати»: жодна зміна з нею не ok і не має місця в акті', () => {
  for (const digit of [[], ['1'], ['10']]) {
    for (const line of ['1) частину третю статті 166 виключити.', '1) у частині третій статті 166 слово «Архів» замінити словом «Журнал».', '1) частину четверту статті 166 виключити.']) {
      const [a] = apply(CODE, CODE_ACT, ...digit, line);
      assert.ok(['unrecognized', 'no_element'].includes(a.status) && !a.ok, `${digit} ${line}: ${show(a)}`);
    }
  }
});

// ─── Межі підказки ─────────────────────────────────────────────────────────

test('пункт 21, який додає сам проєкт, — не загублена цифра номера 2¹', async () => {
  const points = Array.from({ length: 20 }, (_, i) => `${i + 1}. Зразок ${i + 1} зберігає рада.`);
  const text = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 квітня 2023 р. № 9203', 'Київ', 'Про вигадані зразки', 'Кабінет Міністрів України постановляє:',
    ...points.slice(0, 2), '2-1. Додатковий зразок зберігає громада.', ...points.slice(2)].join('\r\n');
  const card = { nreg: '9203-2023-п', nazva: 'Про вигадані зразки', status: 5, orgdat: 20230401, orgnum: '9203', poddat: 20230401, types: '2', org: 2, eds: [{ datred: 20230401 }] };
  const d = deps();
  d.client.getCard = async () => card;
  d.client.getText = async (n, ed) => ({ text, edition: String(ed), card });
  d.index._load(encodeCp1251([DOC_TXT, '9000203\t9203-2023-п\tПро вигадані зразки\t5\t2\t2:20230401:9203\t\t1\t20230401'].join('\r\n')));
  const act = 'постанови Кабінету Міністрів України від 1 квітня 2023 р. № 9203 «Про вигадані зразки»';
  const project = (n) => ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'Про вигадані зміни', 'Кабінет Міністрів України постановляє:',
    `1. Внести до ${act} такі зміни:`, `1) доповнити постанову пунктом ${n} такого змісту:`, `«${n}. Зразок ${n} зберігає архів.».`,
    `2. Раді щороку звітувати про виконання пункту 21 ${act}.`, "Прем'єр-міністр України", 'І. ПЕТРЕНКО'].join('\n');
  const own = projectView(await checkProject({ text: project(21), ...d }));
  assert.doesNotMatch(projectText(own), /можливо, пункт 2¹/i);
  // Проєкт додає інший пункт — підказка лишається.
  assert.match(projectText(projectView(await checkProject({ text: project(22), ...d }))), /можливо, пункт 2¹/i);
});

test('частину виключено за приміткою, а у статті з маленькою цифрою вона є: без цифри поруч — «немає такого елемента»', () => {
  const law = (note) => parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану раду', 'Стаття 23. Рада', '1. Рада є.', '2. Рада діє.', note, '6. Рада спить.',
    'Стаття 23-1. Звіт', ...parts(1, 6, 'Звіт подають до дня'), 'Стаття 23-2. Архів', ...parts(1, 6, 'Архів ведуть до дня'), 'Стаття 24. Кінець', 'Кінець.'].join('\n'));
  const act = 'Закону України «Про вигадану раду»';
  const change = ['1) частину четверту статті 23 викласти в такій редакції:', '«4. Рада працює щодня.».'];
  for (const note of ['{Частину четверту статті 23 виключено на підставі Закону № 1-IX від 01.02.2024}', '{Частини третю - п’яту статті 23 виключено на підставі Закону № 1-IX від 01.02.2024}',
    '{Частини третю, четверту і п’яту статті 23 виключено на підставі Закону № 1-IX від 01.02.2024}']) {
    assert.equal(apply(law(note), act, ...change)[0].status, 'no_element', note);
    const [near] = apply(law(note), act, '1', ...change);
    assert.equal(near.status, 'unrecognized', note);
    assert.match(near.problems.join(' '), /23¹/);
  }
  // Виключено іншу частину — номер міг загубити цифру.
  assert.equal(apply(law('{Частину третю статті 23 виключено на підставі Закону № 1-IX від 01.02.2024}'), act, ...change)[0].status, 'unrecognized');
});

test('цифра над інструкцією після порожнього рядка (так PDF ділить абзаци) лише вибирає з варіантів, які є в акті', () => {
  const [a] = apply(CODE, CODE_ACT, '', '10', '1) статтю 166 доповнити частиною п’ятою такого змісту:', '«5. Архів відкритий.».');
  assert.notEqual(a.status, 'no_element', show(a));
  const [b] = apply(CODE, CODE_ACT, '', '10', '1) у частині третій статті 166 слово «звіряють» замінити словом «перевіряють».');
  assert.equal(b.status, 'unrecognized', show(b));
  assert.match(b.problems.join(' '), /166¹⁰/);
});

test('зведення звернень: посилання з можливим номером рахуються як не перевірені, а не зникають', async () => {
  const view = reportView(await checkReferences({ text: `Звіт подають відповідно до частини другої статті 312 ${LAW}.`, ...deps() }));
  const s = statsOf('check_references', {}, { structuredContent: view });
  assert.deepEqual([s.problems, s.unchecked], [0, 1], show(s));
});

test('база пише номер злито («Стаття 312.» — це 31²): «є», і сказано, яка це стаття; Word теж зливає цифри, тож це не помилка', async () => {
  const text = LAW_TEXT.map((l) => l.replace(/^Стаття 31-(\d)/, 'Стаття 31$1')).join('\r\n');
  const d = deps();
  d.client.getText = async (n, ed) => ({ text, edition: String(ed), card: ACTS[n].card });
  const run = async (ref) => {
    const rep = await checkReferences({ text: `Звіт подають відповідно до ${ref} ${LAW}.`, ...d });
    return { out: reportText(reportView(rep)), el: rep.rows.flatMap((r) => r.elements || []) };
  };
  const { out, el } = await run('частини другої статті 312');
  assert.deepEqual([el[0].found, el[0].eId], [true, 'art_31-2__para_2'], show(el));
  assert.match(out, /частини другої статті 312: є — це стаття 31²/);
  assert.match(out, /Номер без маленької цифри, як його пише база: «частини другої статті 312» — стаття 31² \(рядок 1\)\. Перевірте/);
  for (const ref of ['частини другої статті 31²', 'статті 31']) assert.doesNotMatch((await run(ref)).out, /це стаття/, ref);
  // У перевірці проєкту таке посилання — один рядок у «Перевірити самостійно»: сумніву в «Без зауважень» людина не побачила б.
  const project = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'Про вигадану звітність', `Відповідно до частини другої статті 312 ${LAW} Кабінет Міністрів України постановляє:`, '1. Раді подати звіт.', "Прем'єр-міністр України", 'І. ПЕТРЕНКО'].join('\n');
  const shown = projectText(projectView(await checkProject({ text: project, ...d })));
  assert.match(shown, /перевірити самостійно — 1/);
  assert.match(shown, /\*\*Номер без маленької цифри[^\n]*рядок 4 — частин[^\n]*статті 312[^\n]*у базі це стаття 31²\. Перевірте, чи в документі маленька цифра є/);
  assert.doesNotMatch(shown, /застереження|НЕМАЄ/);
});

test('двоцифрова маленька цифра теж серед варіантів: «статті 166» — і 166¹, і 166¹⁰, жодного не вибрано; цифра поруч — вона перша, решту названо', () => {
  const [a] = apply(CODE, CODE_ACT, '1) частину третю статті 166 виключити.');
  assert.equal(a.status, 'unrecognized', show(a));
  assert.match(a.problems.join(' '), /стаття 166¹, 166¹⁰/);
  const [b] = apply(CODE, CODE_ACT, '10', '1) частину третю статті 166 виключити.');
  assert.equal(b.status, 'unrecognized', show(b));
  assert.match(b.problems.join(' '), /у «Стаття 166¹⁰[^»]*» ця зміна виконується.*поруч окремо стоїть «10».*з іншою маленькою цифрою: стаття 166¹\)/);
});

test('цифра біля самої інструкції важить більше, ніж цифра над заголовком', () => {
  const doc = parseStructure([...KMU_TEXT.slice(0, 6), '1. Журнал веде рада.', '2. Рада діє.', '2-1. Записи зберігають на сайті.', '2-2. Записи зберігають на сайті.', '3. Рада звітує.'].join('\n'));
  const line = '1) у пункті 2 слова «на сайті» замінити словами «в архіві»;';
  const run = (...l) => applyAll(doc, parseInstructions(l.join('\n')).instructions, { edition: '20260101' })[0];
  const r = run('1', `1. Внести до ${KMU} такі зміни:`, '2', line);
  assert.equal(r.status, 'unrecognized', show(r));
  assert.match(r.problems.join(' '), /у «пункт 2²» ця зміна виконується.*поруч окремо стоїть «2».*з іншою маленькою цифрою: пункт 2¹/);
  // Цифри вказують на обидва — названо обидва, жодного не вибрано.
  const both = run(`1. Внести до ${KMU} такі зміни:`, '1 2', line);
  assert.match(both.problems.join(' '), /у «пункт 2¹», «пункт 2²» ця зміна виконується/);
});

test('номер, перенесений на новий рядок («… до частини» / «2 статті 5»), — не маленька цифра', async () => {
  assert.deepEqual(tornDigits(['відповідно до частини', '2 статті 5 Закону'], 2), []);
  assert.deepEqual(tornDigits(['відповідно до частини', '2', 'статті 5 Закону'], 3), []);
  assert.deepEqual(tornDigits(['відповідно до ч.', '2 ст. 5 Закону'], 2), []);
  // Кома після номера акта — не обірваний перелік.
  assert.deepEqual(tornDigits(['відповідно до постанови від 1 березня 2023 р. № 9202,', '1', 'частини сьомої статті 4 Закону'], 3), ['1']);
  assert.deepEqual(tornDigits(['відповідно до постанови від 1 березня 2023 р. № 9202,', '1 частини сьомої статті 4 Закону'], 2), ['1']);
  assert.deepEqual(tornDigits(['відповідно до пунктів 1 і', '2 статті 5 Закону'], 2), []);
  assert.deepEqual(tornDigits(['відповідно до частини', '1', 'сьомої статті 4 Закону'], 3), ['1']);
  assert.deepEqual(tornDigits(['відповідно до Статуту', '1', 'частини сьомої статті 4 Закону'], 3), ['1']);
  const { el } = await check(`Рада звітує відповідно до частини\n1 статті 77 ${LAW}.`);
  assert.deepEqual([el[0].found, el[0].unverifiable], [false, false], show(el));
});

test('статтю виключено за приміткою, а є така сама з маленькою цифрою — «немає»; з цифрою поруч — «перевірте»', () => {
  for (const note of ['{Статтю 17 виключено на підставі Закону № 1-IX від 01.02.2024}', '{Статті 16 - 18 виключено на підставі Закону № 1-IX від 01.02.2024}']) {
    const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану раду', 'Стаття 15. Рада', 'Рада є.', note, 'Стаття 17-1. Звіт', 'Звіт є.', 'Стаття 19. Кінець', 'Кінець.'].join('\n'));
    assert.equal(lostSup(doc, 'стаття 17', { absentOnly: true }), null, note);
    assert.equal(lostSup(doc, 'стаття 17', { absentOnly: true, digits: ['1'] })?.label, 'стаття 17¹', note);
  }
  // Від статті лишився заголовок із приміткою: у ній немає жодної частини — теж не загублена цифра.
  const stub = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану раду', 'Стаття 17. {Статтю 17 виключено на підставі Закону № 1-IX від 01.02.2024}', 'Стаття 17-1. Звіт', '1. Звіт є.', '2. Звіт подають.', 'Стаття 19. Кінець', 'Кінець.'].join('\n'));
  assert.equal(lostSup(stub, 'частина друга статті 17'), null);
  assert.equal(lostSup(stub, 'частина друга статті 17', { digits: ['1'] })?.label, 'стаття 17¹');
});

test('злитий номер у кінці переліку («161.» після «16.»): з цифрою поруч — 16¹; справжній пункт 161 — ні', () => {
  const list = (n) => [...KMU_TEXT.slice(0, 6), ...Array.from({ length: n }, (_, i) => `${i + 1}. Журнал ${i + 1} веде рада.`)];
  const tail = parseStructure([...list(16), '161. Архів веде громада.', 'Архів відкритий.'].join('\n'));
  assert.equal(lostSup(tail, 'абзац другий пункту 16', { digits: ['1'] })?.label, 'пункт 16¹');
  // Без цифри поруч: у змінах — підказка («Архів відкритий» є лише в 16¹); у перевірці посилань сам пункт 16 є — «немає».
  assert.equal(lostSup(tail, 'абзац другий пункту 16')?.label, 'пункт 16¹');
  assert.equal(lostSup(tail, 'абзац другий пункту 16', { absentOnly: true }), null);
  const [ins] = apply(tail, 'постанови Кабінету Міністрів України від 1 березня 2023 р. № 1', '1) в абзаці другому пункту 16 слово «закритий» замінити словом «вільний».');
  assert.equal(ins.status, 'unrecognized', show(ins));
  assert.match(ins.problems.join(' '), /пункт 16¹/);
  // Пункт 10 виключено (лишилася примітка чи й нічого): «11.» після «9.» — справжній пункт 11, а не 1¹.
  for (const gone of [['{Пункт 10 виключено на підставі Постанови КМ № 9 від 01.02.2024}'], []]) {
    const gap = parseStructure([...list(9), ...gone, '11. Архів веде громада.', 'Архів відкритий.'].join('\n'));
    assert.equal(locate(gap, 'абзац другий пункту 11').found, true);
    assert.equal(lostSup(gap, 'абзац другий пункту 1'), null, String(gone));
    assert.equal(lostSup(gap, 'абзац другий пункту 1', { digits: ['1'] }), null, String(gone));
  }
  const allGone = parseStructure([...list(1), '{Пункти 2-10 виключено на підставі Постанови КМ № 9 від 01.02.2024}', '11. Архів веде громада.', 'Архів відкритий.'].join('\n'));
  assert.equal(lostSup(allGone, 'абзац другий пункту 1'), null);
  // Два злиті номери поспіль: 16¹ і 16².
  const two = parseStructure([...list(16), '161. Архів веде громада.', '162. Архів веде рада.', 'Архів відкритий.'].join('\n'));
  assert.equal(lostSup(two, 'абзац другий пункту 16')?.label, 'пункт 16²');
  const real = parseStructure([...list(161), 'Архів відкритий.'].join('\n'));
  assert.equal(lostSup(real, 'абзац другий пункту 16', { digits: ['1'] }), null);
});

test('справжні пункти 11 і 15 — не 1¹ і 1⁵: сусідній пункт виключено; наскрізна нумерація за розділами', async () => {
  const two = new Set([15, 17]);
  const items = Array.from({ length: 20 }, (_, i) => i + 1).flatMap((n) => (n === 14 ? ['{Пункт 14 виключено на підставі Постанови КМ № 9 від 01.02.2024}'] : [`${n}. Журнал ${n} веде рада.`, ...(two.has(n) ? ['Журнал закритий.'] : [])]));
  const gap = parseStructure([...KMU_TEXT.slice(0, 6), ...items].join('\n'));
  const [a] = apply(gap, 'постанови Кабінету Міністрів України від 1 березня 2023 р. № 1', '1) в абзаці другому пункту 1 слово «закритий» замінити словом «вільний».');
  assert.equal(a.status, 'no_element', show(a));
  const parted = parseStructure([...KMU_TEXT.slice(0, 6), 'I. Облік', ...Array.from({ length: 10 }, (_, i) => `${i + 1}. Журнал ${i + 1} веде рада.`), 'II. Архів', '11. Архів веде громада.', 'Архів відкритий.', '12. Архів звіряють.'].join('\n'));
  assert.equal(locate(parted, 'пункт 11 розділу II').found, true);
  for (const digits of [[], ['1']]) for (const absentOnly of [true, false]) assert.equal(lostSup(parted, 'пункт 1 розділу II', { digits, absentOnly }), null);
  assert.equal(lostSup(parted, 'абзац другий пункту 1'), null);
  // А 16¹, з якого починається розділ II після пункту 16 розділу I, — підказка.
  const start = parseStructure([...KMU_TEXT.slice(0, 6), 'I. Облік', ...Array.from({ length: 16 }, (_, i) => `${i + 1}. Журнал ${i + 1} веде рада.`), 'II. Архів', '161. Архів веде громада.', 'Архів відкритий.', '17. Архів звіряють.'].join('\n'));
  assert.equal(lostSup(start, 'абзац другий пункту 16', { digits: ['1'], absentOnly: true })?.label, 'пункт 16¹');
  assert.equal(lostSup(start, 'абзац другий пункту 16')?.label, 'пункт 16¹');
  // Виключено пункти 2–10 (чи 2–9), далі справжні 11 і 12 (чи 10 і 11).
  for (const [note, ...rest] of [['{Пункти 2-10 виключено на підставі Постанови КМ № 9 від 01.02.2024}', 11, 12], ['{Пункти 2-9 виключено на підставі Постанови КМ № 9 від 01.02.2024}', 10, 11]]) {
    const cut = parseStructure([...KMU_TEXT.slice(0, 6), '1. Журнал веде рада.', note, ...rest.map((n) => `${n}. Архів ${n} веде громада.`), 'Архів відкритий.'].join('\n'));
    assert.equal(locate(cut, `абзац другий пункту ${rest[1]}`).found, true);
    for (const digits of [[], ['1'], ['2']]) assert.equal(lostSup(cut, 'абзац другий пункту 1', { digits }), null, `${note} ${digits}`);
  }
});

test('цифри «2 10» складаються у два номери, хоч зміна виконується і в 166¹; елемент є і з одною, і з іншою маленькою цифрою — названо всі', () => {
  const code = parseStructure(['КОДЕКС УКРАЇНИ', 'Вигаданий кодекс про облік', 'Стаття 166. Облік', 'Облік ведуть безоплатно.', 'Стаття 166-1. Журнал', '1. Журнал веде рада.', '2. Журнал зберігають рік.',
    'Стаття 166-10. Архів', '1. Архів веде громада.', '2-1. Архів відкритий.', '2-2. Архів зберігають довіку.', '3. Архів звіряють.', 'Стаття 167. Рада', '1. Рада діє.'].join('\n'));
  const change = ['1) частину другу статті 166 викласти в такій редакції:', '«2. Архів зберігають сто років.».'];
  const [a] = apply(code, CODE_ACT, '2 10', ...change);
  assert.equal(a.status, 'unrecognized', show(a));
  assert.match(a.problems.join(' '), /номер — частина 2² статті 166¹⁰/);
  // Цифр поруч немає: зміна виконується в 166¹, але названо й решту номерів.
  const [c] = apply(code, CODE_ACT, ...change);
  assert.equal(c.status, 'unrecognized', show(c));
  assert.match(c.problems.join(' '), /Стаття 166¹ → частина друга» ця зміна виконується.*є й за іншим номером: частина 2¹ статті 166¹⁰, частина 2² статті 166¹⁰/);
  const law = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану раду', 'Стаття 17. Рада', '1. Рада є.', '2-1. Рада діє.', '3. Рада звітує.', 'Стаття 17-1. Звіт', '1. Звіт є.', '2. Звіт подають.', 'Стаття 18. Кінець', '1. Кінець.'].join('\n'));
  const [b] = apply(law, 'Закону України «Про вигадану раду»', '1) частину другу статті 17 виключити.');
  assert.equal(b.status, 'unrecognized', show(b));
  assert.match(b.problems.join(' '), /частина 2¹/);
  assert.match(b.problems.join(' '), /стаття 17¹/);
});

test('документа не визначено (Порядків два) — без збою; номер з маленькою цифрою лише в одному з них — підказка є', () => {
  const act = (n, ...l) => ['ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 березня 2023 р. № 1', 'ПОРЯДОК', n, ...l];
  const doc = parseStructure(['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 березня 2023 р. № 1', 'Про вигадане', '1. Затвердити документи.', ...act('обліку', '1. Раз.', '4-1. Два.'), ...act('архіву', '1. Раз.', '4-1. Два.', '5-1. Три.')].join('\n'));
  assert.equal(lostSup(doc, 'пункт 4 Порядку', { digits: ['1'] }), null);
  assert.equal(lostSup(doc, 'пункт 4 Правил'), null);
  assert.match(lostSup(doc, 'пункт 5 Порядку').label, /5¹/);
});

test('попередню вставку не застосовано — підказка про маленьку цифру лишається поруч із цією причиною', () => {
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадану раду', 'Стаття 17. Рада', '1. Рада є.', 'Стаття 17-1. Звіт', '1. Звіт є.', '2. Звіт подають.', '3. Звіт читають.', '4. Звіт зберігають.', 'Стаття 18. Кінець', '1. Кінець.'].join('\n'));
  const rs = apply(doc, 'Закону України «Про вигадану раду»', '1) статтю 17 після частини третьої доповнити частиною четвертою такого змісту:', '«4. Рада звітує.»;', '2) частину четверту статті 17 виключити.');
  assert.equal(rs[1].status, 'unrecognized', show(rs[1]));
  assert.match(rs[1].problems.join(' '), /17¹/);
});

test('справжній пункт 21 частини статті — не 2¹, хоч поруч і стоїть «1»', () => {
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', 'Про вигадані повноваження', 'Стаття 5. Повноваження', '1. Рада:', ...Array.from({ length: 25 }, (_, i) => `${i + 1}) веде журнал ${i + 1};${i === 20 ? '\nжурнал відкритий;' : ''}`), 'Стаття 6. Кінець', '1. Кінець.'].join('\n'));
  assert.equal(locate(doc, 'абзац другий пункту 21 частини першої статті 5').found, true);
  assert.equal(lostSup(doc, 'абзац другий пункту 2 частини першої статті 5', { digits: ['1'] }), null);
});
