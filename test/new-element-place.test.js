// Куди стає новий пункт, підпункт чи абзац (#294): за номером — одразу після попереднього; не видно, чий абзац без номера стоїть після нього, — «перевірте
// місце», а не «можна застосувати» з новим підпунктом після загального абзацу. Усі акти вигадані. Без мережі.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { checkAmendments, reportText, reportView } from '../src/check-amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { IndexStore } from '../src/index-store.js';
import { parseLinks } from '../src/links.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { parseStructure } from '../src/structure.js';
import { encodeCp1251 } from './fake-rada.js';

const ORDER_TOP = ['ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 лютого 2020 р. № 10', 'ПОРЯДОК', 'ведення вигаданого реєстру'];
const order = (...lines) => [...ORDER_TOP, '1. Цей Порядок визначає правила ведення реєстру.', ...lines].join('\n');
const law = (...lines) => ['ЗАКОН УКРАЇНИ', 'Про вигадані гарантії', ...lines].join('\n');
const KMU = 'Внести до Порядку ведення вигаданого реєстру, затвердженого постановою Кабінету Міністрів України від 1 лютого 2020 р. № 10, такі зміни:';
const ZAKON = 'Внести до Закону України «Про вигадані гарантії» такі зміни:';

const run = (text, ...changes) => applyAll(parseStructure(text), parseInstructions([text.startsWith('ЗАКОН') ? ZAKON : KMU, ...changes].join('\n')).instructions, { edition: '20260101' });
const show = (rs) => JSON.stringify([rs].flat().map((x) => ({ status: x.status, label: x.label, problems: x.problems, newText: x.newText })), null, 1);

/** «Можна застосувати», а в новому тексті ці рядки стоять поспіль. */
function fits(r, ...lines) {
  assert.equal(r.status, 'ok', show(r));
  assert.ok(`\n${r.newText}\n`.includes(`\n${lines.join('\n')}\n`), show(r));
}
/** «Перевірте місце»: названо абзац, через який місце непевне, а показане місце — одразу за попереднім номером. */
function unsure(r, row, ...lines) {
  assert.deepEqual([r.status, r.label], ['check_element', 'перевірте місце'], show(r));
  assert.ok(r.problems.join(' ').includes(`«${row}`), show(r));
  assert.ok(`\n${r.newText}\n`.includes(`\n${lines.join('\n')}\n`), show(r));
}

const POINT4 = ['4. Держатель:', '1) веде реєстр;', '2) зберігає записи.'];
const COMMON = 'Держатель звітує щороку.';
const THIRD = 'пункт 4 доповнити підпунктом 3 такого змісту: «3) видає витяги.».';

// ─── 1. Новий номер і абзац без номера після останнього підпункту ──────────

test('новий підпункт 3 — одразу за підпунктом 2; чий далі абзац, не видно — «перевірте місце», і абзац названо', () => {
  const [r] = run(order(...POINT4, COMMON, '5. Реєстр відкритий.'), `1) ${THIRD}`);
  unsure(r, COMMON, '2) зберігає записи.', '3) видає витяги.', COMMON);
  assert.match(r.problems.join(' '), /після підпункту 2 стоїть абзац без номера.*загальний це абзац пункту 4 чи продовження підпункту 2/u);
  // Перелік закрито «;», а абзац починається з великої — те саме.
  const [open] = run(order('4. Держатель:', '1) веде реєстр;', '2) зберігає записи;', COMMON, '5. Реєстр відкритий.'), `1) ${THIRD}`);
  unsure(open, COMMON, '2) зберігає записи;', '3) видає витяги.', COMMON);
});

test('кілька нових підпунктів, частина статті, стаття, підпункт із літерою — те саме', () => {
  const [two] = run(order(...POINT4, COMMON, '5. Реєстр відкритий.'), '1) пункт 4 доповнити підпунктами 3 і 4 такого змісту:', '«3) видає витяги;', '4) веде архів.».');
  unsure(two, COMMON, '2) зберігає записи.', '3) видає витяги;', '4) веде архів.', COMMON);
  const LAW = law('Стаття 5. Фонд', '1. Фонд діє постійно.', '2. Фонд:', '1) збирає внески;', '2) веде облік.', 'Фонд звітує щороку.', '3. Фонд має статут.', 'Стаття 6. Кінцеве', '1. Закон діє.');
  const [part] = run(LAW, '1) частину другу статті 5 доповнити пунктом 3 такого змісту: «3) готує звіт.».');
  unsure(part, 'Фонд звітує щороку.', '2) веде облік.', '3) готує звіт.', 'Фонд звітує щороку.');
  const [letter] = run(order('4. Держатель:', 'а) веде реєстр;', 'б) зберігає записи.', COMMON, '5. Реєстр відкритий.'), '1) пункт 4 доповнити підпунктом «в» такого змісту: «в) видає витяги.».');
  unsure(letter, COMMON, 'б) зберігає записи.', 'в) видає витяги.', COMMON);
});

test('нові елементи на різних місцях — кожен за своїм номером', () => {
  const [r] = run(order('2. Реєстр ведуть щодня.', '3. Реєстр відкритий.'), '1) доповнити Порядок пунктами 1¹ і 4 такого змісту:', '«1¹. Реєстр є єдиним.', '4. Реєстр зберігають три роки.».');
  fits(r, '1. Цей Порядок визначає правила ведення реєстру.', '1¹. Реєстр є єдиним.', '2. Реєстр ведуть щодня.', '3. Реєстр відкритий.', '4. Реєстр зберігають три роки.');
});

test('пункт розділу і стаття в кінці глави — одразу за попереднім номером, а не після заголовка наступного розділу', () => {
  const [r] = run(order('Розділ I. Загальне', '2. Реєстр ведуть щодня.', '3. Реєстр відкритий.', 'Розділ II. Кінцеве', '1. Порядок діє.'), '1) розділ I доповнити пунктом 4 такого змісту: «4. Реєстр зберігають три роки.».');
  fits(r, '3. Реєстр відкритий.', '4. Реєстр зберігають три роки.');
  const LAW = law('Розділ I. Загальне', 'Стаття 1. Фонд', '1. Фонд діє.', 'Стаття 2. Рада', '1. Рада діє.', 'Розділ II. Кінцеве', 'Стаття 3. Дія', '1. Закон діє.');
  const [article] = run(LAW, '1) доповнити статтею 2¹ такого змісту:', '«Стаття 2¹. Архів', '1. Архів діє.».');
  fits(article, '1. Рада діє.', 'Стаття 2¹. Архів', '1. Архів діє.', 'Розділ II. Кінцеве');
  assert.match(article.problems.join(' '), /одразу після статті 2, перед «Розділ II/u);
});

test('місце однозначне — «можна застосувати»: абзацу немає, далі є більший номер або абзац сам каже, чий він', () => {
  const END = '5. Реєстр відкритий.';
  // Абзацу без номера немає.
  fits(run(order(...POINT4, END), `1) ${THIRD}`)[0], '2) зберігає записи.', '3) видає витяги.');
  // Далі — підпункт із більшим номером.
  fits(run(order(...POINT4.slice(0, 2), '2) зберігає записи;', '3) веде архів.', COMMON, END), '1) пункт 4 доповнити підпунктом 2¹ такого змісту: «2¹) видає витяги;».')[0], '2) зберігає записи;', '2¹) видає витяги;', '3) веде архів.');
  // «Цей підпункт» — абзац належить підпункту 2.
  const OWN = 'Строк зберігання, визначений цим підпунктом, — три роки.';
  fits(run(order(...POINT4, OWN, END), `1) ${THIRD}`)[0], '2) зберігає записи.', OWN, '3) видає витяги.');
  // Перелік у самому підпункті 2.
  fits(run(order('4. Держатель:', '1) веде реєстр;', '2) зберігає:', 'записи;', 'витяги.', END), '1) пункт 4 доповнити підпунктом 3 такого змісту: «3) видає довідки.».')[0], 'записи;', 'витяги.', '3) видає довідки.');
});

test('проєкт сам показує місце: ставить «;» у кінці підпункту 2 або дає абзацу новий номер', () => {
  const ACT = order(...POINT4, COMMON, '5. Реєстр відкритий.');
  const semi = run(ACT, '1) у пункті 4:', 'підпункт 2 викласти в такій редакції: «2) зберігає записи й витяги;»;', 'доповнити підпунктом 3 такого змісту: «3) видає довідки.».');
  assert.equal(semi[0].status, 'ok', show(semi));
  fits(semi[1], '2) зберігає записи й витяги;', '3) видає довідки.', COMMON);
  const moved = run(ACT, '1) у пункті 4:', 'доповнити підпунктом 3 такого змісту: «3) видає витяги.»;', 'у зв’язку з цим абзац четвертий вважати абзацом п’ятим.');
  fits(moved[0], '2) зберігає записи.', '3) видає витяги.', COMMON);
  assert.notEqual(moved[1].status, 'numbering', show(moved));
});

test('абзац, який вище додає сам проєкт, — теж абзац без номера: «перевірте місце»', () => {
  const rs = run(order(...POINT4, '5. Реєстр відкритий.'), '1) у пункті 4:', `доповнити абзацом такого змісту: «${COMMON}»;`, 'доповнити підпунктом 3 такого змісту: «3) видає витяги.».');
  assert.equal(rs[0].status, 'ok', show(rs));
  unsure(rs[1], COMMON, '2) зберігає записи.', '3) видає витяги.', COMMON);
  assert.match(rs[1].problems.join(' '), /який додає сам проєкт/u);
});

// ─── 2. Перелік без номерів ────────────────────────────────────────────────

const GROUP = ['4. До складу комісії входять:', 'представники держателя;', 'представник Держвигадки.'];
const REMOTE = 'Комісія може приймати рішення дистанційно.';
const ADD = 'доповнити пункт абзацом такого змісту: «представник громадськості.».';

test('перелік без номерів, після якого є звичайний абзац: новий елемент не стає мовчки в кінець пункту', () => {
  const [r] = run(order(...GROUP, REMOTE, '5. Реєстр відкритий.'), '1) у пункті 4:', ADD);
  unsure(r, REMOTE, 'представник Держвигадки.', 'представник громадськості.', REMOTE);
  const replaced = run(order(...GROUP, REMOTE, '5. Реєстр відкритий.'), '1) у пункті 4:', 'абзац третій викласти в такій редакції: «представник Держвигадки;»;', ADD);
  const last = replaced.at(-1);
  assert.ok(last.status === 'ok' || last.label === 'перевірте місце', show(replaced));
  assert.ok(last.newText.includes(`представник Держвигадки;\nпредставник громадськості.\n${REMOTE}`), show(replaced));
});

test('«доповнити пункт абзацом», коли переліку перед останнім абзацом немає або новий абзац — речення: у кінець, як і раніше', () => {
  const SENTENCE = 'доповнити пункт абзацом такого змісту: «Рішення оприлюднюють.».';
  fits(run(order('4. Комісія діє постійно.', REMOTE, '5. Реєстр відкритий.'), '1) у пункті 4:', SENTENCE)[0], REMOTE, 'Рішення оприлюднюють.');
  fits(run(order(...GROUP, REMOTE, '5. Реєстр відкритий.'), '1) у пункті 4:', SENTENCE)[0], REMOTE, 'Рішення оприлюднюють.');
  fits(run(order(...GROUP, '5. Реєстр відкритий.'), '1) у пункті 4:', ADD)[0], 'представник Держвигадки.', 'представник громадськості.');
  // Пункт закінчується ще одним переліком — новий елемент продовжує його.
  fits(run(order(...GROUP, 'Комісія:', 'розглядає заяви;', 'ухвалює рішення.', '5. Реєстр відкритий.'), '1) у пункті 4:', 'доповнити пункт абзацом такого змісту: «веде протокол.».')[0], 'ухвалює рішення.', 'веде протокол.');
});

// ─── 3. Злитий надрядковий номер ───────────────────────────────────────────

test('«161.» — це 16¹: новий пункт 17 — після нього, а не перед ним', () => {
  const NEW = '1) доповнити Порядок пунктом 17 такого змісту: «17. Архів ведуть окремо.».';
  const TO16 = Array.from({ length: 15 }, (_, k) => `${k + 2}. Вигадане правило ${k + 2}.`);
  const [r] = run(order(...TO16, '161. Копію видають безоплатно.'), NEW);
  assert.deepEqual([r.status, r.label], ['check_element', 'перевірте місце'], show(r));
  assert.match(r.problems.join(' '), /номер «161» у тексті бази — мабуть, 16¹/u);
  assert.ok(r.newText.includes('161. Копію видають безоплатно.\n17. Архів ведуть окремо.'), show(r));
  // Далі є пункт 18, а 17 виключено: 161 між 16 і 18 — точно 16¹.
  const [sure] = run(order(...TO16, '161. Копію видають безоплатно.', '{Пункт 17 виключено на підставі Постанови КМ № 5 від 01.02.2021}', '18. Порядок діє.'), NEW);
  assert.ok(sure.newText.includes('161. Копію видають безоплатно.\n17. Архів ведуть окремо.\n18. Порядок діє.'), show(sure));
});

// ─── 4. Наступні зміни і чотири інструменти ────────────────────────────────

test('непевне місце не робить наступні зміни того самого пункту помилками', () => {
  const rs = run(order(...POINT4, COMMON, '5. Реєстр відкритий.'), '1) у пункті 4:', 'доповнити підпунктом 3 такого змісту: «3) видає витяги;»;', 'доповнити підпунктом 4 такого змісту: «4) веде архів.»;',
    'у підпункті 1 слово «веде» замінити словом «формує».', '2) у пункті 5 слово «відкритий» замінити словом «публічний».');
  assert.deepEqual(rs.map((x) => x.label ?? x.status).slice(0, 2), ['перевірте місце', 'перевірте місце'], show(rs));
  assert.deepEqual(rs.slice(2).map((x) => x.status), ['ok', 'ok'], show(rs));
  assert.ok(rs[1].newText.includes(`3) видає витяги;\n4) веде архів.\n${COMMON}`), show(rs[1]));
  // Номер, якого не може бути, — помилка й тоді, коли місце непевне.
  const [bad] = run(order(...POINT4, COMMON, '5. Реєстр відкритий.'), '1) пункт 4 доповнити підпунктом 7 такого змісту: «7) видає витяги.».');
  assert.equal(bad.status, 'numbering', show(bad));
});

test('загублена маленька цифра: «пункт 4», а йдеться про 4¹, — «не розпізнано» з підказкою, а не помилка, хоч місце в пункті 4¹ і непевне', () => {
  const ACT = order('4. Реєстр ведуть:', 'щоранку;', 'щовечора.', '4-1. Держатель:', ...POINT4.slice(1), COMMON, '5. Реєстр відкритий.');
  for (const num of ['4', '41']) {
    const [r] = run(ACT, `1) ${THIRD.replace('пункт 4', `пункт ${num}`)}`);
    assert.equal(r.status, 'unrecognized', show(r));
    assert.match(r.problems.join(' '), /пункт 4¹» ця зміна виконується — можливо, у тексті загубився/u);
  }
});

const NREG = '910-2020-п';
const DATE = '20250101';
const DICTS = { types: new Map([[2, 'Постанова'], [25, 'Порядок']]), organs: new Map([[2, 'Кабінет Міністрів України']]) };
function tools(text) {
  const card = { nreg: NREG, nazva: 'Про затвердження Порядку ведення вигаданого реєстру', status: 5, orgdat: 20200201, orgnum: '10', poddat: Number(DATE), types: '2|25', org: 2, eds: [{ datred: 20200201 }, { datred: Number(DATE) }] };
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-place-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(`1\t${NREG}\t${card.nazva}\t5\t2|25\t2:20200201:10\t\t1\t${DATE}`));
  const got = new Set();
  const client = {
    estimateWaitMs: () => 0,
    peekCard: (n) => (got.has(n) ? card : null),
    hasText: () => got.has('text'),
    getCard: async (n) => { got.add(n); return card; },
    getText: async (n, edition) => { got.add('text'); return { text, edition }; },
  };
  return { client, index, dicts: DICTS, links: { table: parseLinks(Buffer.from('from,to,typ,vid\n')) }, linksState: 'ready' };
}

test('місце однакове в check_amendments, check_project, make_comparison_table і check_amendment_effects', async () => {
  const project = (...changes) => [KMU, ...changes].join('\n');
  const all = async (act, text) => {
    const opts = () => ({ ...tools(act), text });
    return {
      amendments: reportView(await checkAmendments(opts())),
      project: projectView(await checkProject(opts())),
      table: tableReportView(await makeComparisonTable(opts())),
      effects: effectsView(await checkAmendmentEffects(opts())),
    };
  };
  // Місце непевне: скрізь «перевірте місце» з тим самим абзацом, у таблиці нового підпункту немає.
  const act = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 лютого 2020 р. № 10', 'Про затвердження Порядку ведення вигаданого реєстру', '1. Затвердити Порядок, що додається.', order(...POINT4, COMMON, '5. Реєстр відкритий.')].join('\n');
  const doubt = await all(act, project(`1) ${THIRD}`));
  assert.equal(doubt.amendments.placeWarnings, 1);
  assert.match(reportText(doubt.amendments), /Перевірте місце[^]*після підпункту 2 стоїть абзац без номера: «Держатель звітує щороку/u);
  assert.deepEqual(doubt.project.amendments.items.map((x) => [x.status, x.label]), [['check_element', 'перевірте місце']]);
  assert.match(projectText(doubt.project), /після підпункту 2 стоїть абзац без номера: «Держатель звітує щороку/u);
  assert.match(tableReportText(doubt.table), /Не складено автоматично: зміна № 1 — перевірте місце \(після підпункту 2/u);
  // Номерів інших елементів новий підпункт не зсуває, тож посилання на них перевірено й без певного місця.
  assert.deepEqual(doubt.effects.unverified, [], effectsText(doubt.effects));
  // Місце певне: новий підпункт — одразу за підпунктом 2 і в таблиці.
  const clear = await all(act, project('1) у пункті 4:', 'підпункт 2 викласти в такій редакції: «2) зберігає записи й витяги;»;', 'доповнити підпунктом 3 такого змісту: «3) видає довідки.».'));
  assert.equal(clear.amendments.placeWarnings, 0);
  assert.deepEqual(clear.project.amendments.items.map((x) => x.status), ['ok', 'ok'], projectText(clear.project));
  const right = tableReportText(clear.table).replace(/\*\*/g, '');
  assert.ok(right.includes('| 4. Держатель:<br>…<br>2) зберігає записи й витяги;<br>3) видає довідки.<br>… |'), right);
});
