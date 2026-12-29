// Два закони з тією самою назвою (#229) — старий і новий: котрий із них, видно з «Відомостей Верховної Ради» після назви (рік). Не видно — сервер каже
// «законів із такою назвою два», а не бере один із них. Без мережі; усі закони вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { checkAmendmentEffects, effectsText, effectsView, externalHits } from '../src/amendment-effects.js';
import { checkAmendments, reportText as changesText, reportView as changesView } from '../src/check-amendments.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { draftAmendments, draftText, draftView } from '../src/draft-amendments.js';
import { IndexStore } from '../src/index-store.js';
import { parseLinks } from '../src/links.js';
import { makeComparisonTable } from '../src/make-table.js';
import { locate, parseStructure } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const SERVICE = 'Про вигадану службу';
const MARKET = 'Про вигаданий ринок';
const FAIR = 'Про вигадані ярмарки';
const YARD = 'Про вигаданий двір';
const LEVY = 'Про вигаданий збір';
const COUNCIL = 'Про вигадану раду';
const WATCH = 'Про вигаданий нагляд';
const ROAD = 'Про вигаданий шлях';
const BRIDGE = 'Про вигаданий міст';
const ACTS = [
  // Старий ще чинний, новий ухвалено йому на заміну.
  { nreg: '9401-14', title: SERVICE, num: '9401-III', date: 20010607, status: 5, body: ['Стаття 1. Служба', '1. Служба є вигаданою.', 'Стаття 2. Облік', '1. Облік веде рада.'] },
  { nreg: '9402-20', title: SERVICE, num: '9402-IX', date: 20230502, status: 2, body: ['Стаття 1. Служба', '1. Служба є новою.', 'Стаття 40. Звіт', '1. Рада звітує щороку.'] },
  // Обидва чинні.
  { nreg: '9403-19', title: MARKET, num: '9403-VIII', date: 20151225, status: 5, body: ['Стаття 1. Ринок', '1. Ринок є вигаданим.'] },
  { nreg: '9404-20', title: MARKET, num: '9404-IX', date: 20260527, status: 5, body: ['Стаття 1. Ринок', '1. Ринок є новим.'] },
  // Старий втратив чинність.
  { nreg: '9405-12', title: FAIR, num: '9405-XII', date: 19930316, status: 1, body: ['Стаття 9. Ярмарок', '1. Ярмарок проводить рада.'] },
  { nreg: '9407-19', title: YARD, num: '9407-VIII', date: 20150610, status: 5, body: ['Стаття 1. Двір', '1. Двір є вигаданим.'] },
  { nreg: '9408-20', title: YARD, num: '9408-IX', date: 20260110, status: 6, body: ['Стаття 1. Двір', '1. Двір є новим.'] },
  // Той самий акт у базі двічі.
  { nreg: '9410-20', title: LEVY, num: '9410-IX', date: 20200505, status: 5, body: ['Стаття 1. Збір', '1. Збір є вигаданим.'] },
  { nreg: '9411-20', title: LEVY, num: '9410-IX', date: 20200505, status: 5, body: ['Стаття 1. Збір', '1. Збір є вигаданим.'] },
  { nreg: '9406-19', title: FAIR, num: '9406-VIII', date: 20151210, status: 5, body: ['Стаття 1. Ярмарок', '1. Ярмарок проводить громада.'] },
  { nreg: '9412-20', title: 'Про вигаданий звіт', num: '9412-IX', date: 20240110, status: 5, body: ['Стаття 1. Звіт', `1. Рада звітує відповідно до статті 40 Закону України «${SERVICE}».`] },
  // Новий набрав чинності частково.
  { nreg: '9413-14', title: COUNCIL, num: '9413-III', date: 20010607, status: 5, body: ['Стаття 1. Рада', '1. Рада є вигаданою.'] },
  { nreg: '9414-20', title: COUNCIL, num: '9414-IX', date: 20230502, status: 8, body: ['Стаття 1. Рада', '1. Рада є новою.'] },
  // Старий втратив чинність, крім окремих положень.
  { nreg: '9415-12', title: WATCH, num: '9415-XII', date: 19911105, status: 9, body: ['Стаття 1. Нагляд', '1. Нагляд є вигаданим.'] },
  { nreg: '9416-18', title: WATCH, num: '9416-VII', date: 20141014, status: 5, body: ['Стаття 1. Нагляд', '1. Нагляд є новим.'] },
  // Дію одного з них відновлено.
  { nreg: '9419-14', title: BRIDGE, num: '9419-III', date: 20010607, status: 4, body: ['Стаття 1. Міст', '1. Міст є вигаданим.'] },
  { nreg: '9421-20', title: BRIDGE, num: '9421-IX', date: 20230502, status: 5, body: ['Стаття 1. Міст', '1. Міст є новим.'] },
  // Чинного цілком немає: старий набрав чинності частково, новий іще не набрав.
  { nreg: '9417-14', title: ROAD, num: '9417-III', date: 20010607, status: 8, body: ['Стаття 1. Шлях', '1. Шлях є вигаданим.'] },
  { nreg: '9418-20', title: ROAD, num: '9418-IX', date: 20230502, status: 6, body: ['Стаття 1. Шлях', '1. Шлях є новим.'] },
];
const byNreg = new Map(ACTS.map((a) => [a.nreg, a]));
const cardOf = (n) => { const a = byNreg.get(n); return { nreg: n, nazva: a.title, status: a.status, orgdat: a.date, orgnum: a.num, poddat: a.date, types: '1', org: 1, eds: [{ datred: a.date }] }; };
function makeIndex() {
  const idx = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-same-')), indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251([DOC_TXT, ...ACTS.map((a, k) => `${9200001 + k}\t${a.nreg}\t${a.title}\t${a.status}\t1\t1:${a.date}:${a.num}\t\t1\t${a.date}`)].join('\r\n')));
  return idx;
}
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };
const deps = () => ({
  client: { peekCard: () => null, hasText: () => true, getCard: async (n) => cardOf(n), getText: async (n, ed) => ({ text: ['ЗАКОН УКРАЇНИ', byNreg.get(n).title, ...byNreg.get(n).body].join('\r\n'), edition: String(ed), card: cardOf(n) }) },
  index: makeIndex(), dicts: DICTS, date: '20261201',
});
const check = async (text) => {
  const rep = await checkReferences({ text, ...deps() });
  const view = reportView(rep);
  const el = rep.rows.flatMap((r) => (r.elements || []).map((e) => [r.r.doc.nreg, e.ref, e.found ? 'є' : e.unverifiable ? 'перевірте' : 'НЕМАЄ']));
  return { view, el, acts: rep.rows.flatMap((r) => r.r.doc?.nreg || []), out: reportText(view) };
};
const law = (title, source = '') => `Закону України «${title}»${source && ` (${source})`}`;

test('«(Відомості …, 2023 р., № 72, ст. 249)» — закон 2023 року, «(…, 2001 р., № 33, ст. 175)» — 2001 року', async () => {
  for (const [year, no, nreg, article] of [['2023', '72, ст. 249', '9402-20', 'статті 40'], ['2001', '33, ст. 175', '9401-14', 'статті 2']]) {
    for (const source of [`Відомості Верховної Ради України, ${year} р., № ${no}`, `Відомості Верховної Ради України, ${year}, № ${no} із наступними змінами`, `Відомості Верховної Ради України (ВВР), ${year}, № ${no}`, `Відомості Верховної Ради, ${year} р., № ${no}`, `ВВР, ${year} р., № ${no}`]) {
      const { el, out } = await check(`Відповідно до ${article} ${law(SERVICE, source)} рада звітує.`);
      assert.deepEqual(el, [[nreg, article, 'є']], `${source}\n${out}`);
    }
  }
});

test('лише назва — «законів із такою назвою два», обидва названо, елементи не перевірено', async () => {
  for (const [title, a, b] of [[SERVICE, '9401-III', '9402-IX'], [MARKET, '9403-VIII', '9404-IX'], [YARD, '9407-VIII', '9408-IX'], [COUNCIL, '9413-III', '9414-IX'], [ROAD, '9417-III', '9418-IX'], [BRIDGE, '9419-III', '9421-IX']]) {
    const { view, el, out } = await check(`Відповідно до статті 40 ${law(title)} рада звітує.`);
    assert.deepEqual(el, [], out);
    assert.match(view.unresolved[0].reason, /законів із такою назвою два/);
    for (const num of [a, b]) assert.ok(view.unresolved[0].reason.includes(`№ ${num}`), out);
    assert.doesNotMatch(out, /НЕМАЄ/);
    assert.match(out, /Не перевірено:.*нерозпізнаних згадок: 1/);
  }
});

test('«зазначений Закон» після закону з «Відомостями» — той самий; скорочення «(далі – Закон)», коли законів два, — не визначено', async () => {
  const known = await check(`Відповідно до ${law(SERVICE, 'Відомості Верховної Ради України, 2023 р., № 72, ст. 249')} рада працює. Згідно зі статтею 40 зазначеного Закону подають звіт.`);
  assert.deepEqual(known.el, [['9402-20', 'статтею 40', 'є']], known.out);
  const { view, el, out } = await check(`Відповідно до ${law(SERVICE)} (далі – Закон) рада працює. Статтею 40 Закону визначено звіт.`);
  assert.deepEqual(el, [], out);
  assert.match(view.unresolved.at(-1).reason, /скорочено названий «Закон» \(законів із такою назвою два/);
});

test('кожен можливий закон — окремим рядком з офіційним посиланням, після якого немає розділових знаків', async () => {
  const { out } = await check(`Відповідно до ${law(SERVICE)} рада звітує.`);
  for (const nreg of ['9401-14', '9402-20']) assert.match(out, new RegExp(`^  – ${nreg} — .*https://zakon\\.rada\\.gov\\.ua/laws/show/${nreg}$`, 'm'));
});

test('старий закон втратив чинність — за самою назвою чинний, як і раніше; за «Відомостями» 1993 року — старий', async () => {
  assert.deepEqual((await check(`Відповідно до статті 1 ${law(FAIR)} громада звітує.`)).el, [['9406-19', 'статті 1', 'є']]);
  const old = await check(`Відповідно до статті 9 ${law(FAIR, 'Відомості Верховної Ради України, 1993 р., № 52, ст. 490')} рада звітує.`);
  assert.deepEqual(old.el, [['9405-12', 'статті 9', 'є']], old.out);
  assert.match(old.out, /втратив чинність/);
});

test('рік «Відомостей» не збігається з роком закону: найближчий попередній закон або «перевірте», а не відмова від обох', async () => {
  const nregOf = async (title, year) => { const { view } = await check(`Відповідно до ${law(title, `Відомості Верховної Ради України, ${year} р., № 1, ст. 1`)} рада звітує.`); return view.items[0]?.nreg || view.unresolved[0].reason; };
  assert.equal(await nregOf(SERVICE, 2024), '9402-20'); // опубліковано наступного року
  assert.equal(await nregOf(SERVICE, 2002), '9401-14');
  assert.equal(await nregOf(SERVICE, 2006), '9401-14'); // нова редакція старого закону
  assert.equal(await nregOf(MARKET, 2016), '9403-19');
  assert.match(await nregOf(SERVICE, 1999), /законів із такою назвою два.*1999/); // обидва пізніші за публікацію
  assert.match(await nregOf(FAIR, 1990), /законів із такою назвою два.*1990/);
  assert.match(await nregOf(SERVICE, 2030), /законів із такою назвою два.*2030/); // могли надрукувати й старий, і новий
});

test('дата чи номер закону вирішують, як і раніше, навіть якщо «Відомості» не ті', async () => {
  for (const [req, nreg] of [['від 7 червня 2001 р. № 9401-III', '9401-14'], ['від 02.05.2023 № 9402-IX', '9402-20'], ['№ 9402-IX', '9402-20']]) {
    const { view, out } = await check(`Відповідно до Закону України ${req} «${SERVICE}» (Відомості Верховної Ради України, 2010 р., № 1, ст. 1) рада звітує.`);
    assert.deepEqual(view.items.map((x) => x.nreg), [nreg], out);
  }
});

test('перевірка проєкту: два закони з такою назвою — у «перевірити самостійно», назву не повторено', async () => {
  const text = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'Про вигадану звітність', `Відповідно до статті 40 ${law(SERVICE)} Кабінет Міністрів України постановляє:`, '1. Раді звітувати щороку.', '2. Ця постанова набирає чинності з дня її опублікування.'].join('\n');
  const out = projectText(projectView(await checkProject({ text, ...deps() })));
  assert.match(out, /Акти, які сервер не розпізнав.*законів із такою назвою два.*№ 9401-III.*№ 9402-IX/u);
  assert.doesNotMatch(out, /можливо: «Про вигадану службу»|НЕМАЄ/);
});

test('перевірка проєкту: у тексті лише дата й номер або інша назва — назву можливого акта показано, один раз', async () => {
  for (const other of ['', ' «Про вигадану плату»']) {
    const text = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'Про вигадану звітність', `Відповідно до Закону України від 5 травня 2020 р. № 9410-IX${other} Кабінет Міністрів України постановляє:`, '1. Раді звітувати щороку.', '2. Ця постанова набирає чинності з дня її опублікування.'].join('\n');
    const out = projectText(projectView(await checkProject({ text, ...deps() })));
    assert.match(out, /можливо: «Про вигаданий збір»\)/u);
  }
});

test('«зазначеного Закону» після такої згадки — теж не визначено, а не закон, названий раніше', async () => {
  const before = `Відповідно до ${law(FAIR)} та ${law(SERVICE)} рада звітує.`;
  const { view, el, out } = await check(`${before} Згідно зі статтею 1 зазначеного Закону звіт оприлюднюють.`);
  assert.deepEqual(el, [], out);
  assert.match(view.unresolved.at(-1).reason, /законів із такою назвою два/);
  // Закон після неї визначено — «зазначений» знову він.
  assert.deepEqual((await check(`Відповідно до ${law(SERVICE)} та ${law(FAIR)} рада звітує. Згідно зі статтею 1 зазначеного Закону звіт оприлюднюють.`)).el, [['9406-19', 'статтею 1', 'є']]);
});

test('наслідки змін: посилання іншого акта лише за назвою не губиться ні для старого, ні для нового закону; за роком — лише до свого', () => {
  const source = (year) => `Відомості Верховної Ради України, ${year} р., № 1, ст. 1`;
  for (const [nreg, article, own, alien] of [['9401-14', '2', 2001, 2023], ['9402-20', '40', 2023, 2001]]) {
    const doc = parseStructure(['ЗАКОН УКРАЇНИ', SERVICE, ...byNreg.get(nreg).body].join('\r\n'));
    const at = locate(doc, `стаття ${article}`).node;
    const to = `Рада звітує відповідно до статті ${article}`;
    // [посилання, скільки знайдено, чи не видно, котрий закон]
    for (const [line, count, twin] of [
      [`${to} ${law(SERVICE)}.`, 1, true],
      [`Рада працює за ${law(SERVICE)} (далі – Закон). ${to} Закону.`, 1, true],
      [`Рада працює за ${law(SERVICE)}. ${to} зазначеного Закону.`, 1, true],
      [`${to} ${law(SERVICE, source(own))}.`, 1, false],
      [`Рада працює за ${law(SERVICE, source(own))}. ${to} зазначеного Закону.`, 1, false],
      [`${to} ${law(SERVICE, source(alien))}.`, 0],
      [`${to} ${law(SERVICE, source(2030))}.`, 1, true],
    ]) {
      const text = ['ЗАКОН УКРАЇНИ', 'Про вигаданий звіт', 'Стаття 1. Звіт', `1. ${line}`].join('\r\n');
      const hits = externalHits({ text, doc, nreg, targets: [{ eId: at.eId, node: at }], index: makeIndex(), dicts: DICTS, codes: [] });
      assert.equal(hits.length, count, `${nreg}: ${line}`);
      if (count) assert.equal(Boolean(hits[0].twin), twin, `${nreg}: ${line}`);
    }
  }
});

// ─── Зміни (check_amendments) ───────────────────────────────────────────────

const changes = async (text, table = null) => {
  const rep = await checkAmendments({ text, table, ...deps() });
  const view = changesView(rep);
  return { view, out: changesText(view), got: rep.results.map(({ r, nreg }) => [nreg ?? null, r.status]) };
};
const YEAR = (year, no = '72, ст. 249') => `Відомості Верховної Ради України, ${year} р., № ${no}`;
const REPORT_40 = 'у статті 40 слово «щороку» замінити словом «щомісяця».';
const RECORD_2 = 'у статті 2 слово «рада» замінити словом «громада».';

test('зміни: за роком «Відомостей» — закон 2023 чи 2001 року, хоч як записано заголовок', async () => {
  for (const [year, no, nreg, change] of [['2023', '72, ст. 249', '9402-20', REPORT_40], ['2001', '33, ст. 175', '9401-14', RECORD_2]]) {
    for (const source of [YEAR(year, no), `${YEAR(year, no)} із наступними змінами`, `Відомості Верховної Ради України (ВВР), ${year}, № ${no}`, `ВВР, ${year} р., № ${no}`]) {
      for (const text of [
        `1. У Законі України «${SERVICE}» (${source}):\n1) ${change}`,
        `Внести до Закону України «${SERVICE}» (${source}) такі зміни:\n1) ${change}`,
        `Про внесення змін до Закону України «${SERVICE}»\nВерховна Рада України постановляє:\nІ. Внести до Закону України «${SERVICE}» (${source.replace(' Ради', '\nРади')}) такі зміни:\n1. ${change}`,
      ]) {
        const { got, out } = await changes(text);
        assert.deepEqual(got, [[nreg, 'ok']], `${text}\n${out}`);
      }
    }
  }
});

test('зміни: лише назва — «законів із такою назвою два», а не «немає» і не старий закон', async () => {
  for (const [title, a, b] of [[SERVICE, '9401-14', '9402-20'], [MARKET, '9403-19', '9404-20'], [YARD, '9407-19', '9408-20'], [COUNCIL, '9413-14', '9414-20'], [ROAD, '9417-14', '9418-20'], [BRIDGE, '9419-14', '9421-20']]) {
    // Стаття 1 є в обох законах, статті 40 у старому немає: ні «можна застосувати», ні «немає такого елемента».
    for (const change of ['статтю 1 виключити.', REPORT_40]) {
      const { got, view, out } = await changes(`1. У Законі України «${title}»:\n1) ${change}`);
      assert.deepEqual(got, [[null, 'unrecognized']], out);
      assert.equal(view.errors, 0);
      assert.deepEqual(view.acts, []);
      const [u] = view.unresolvedActs;
      assert.match(u.reason, /законів із такою назвою два: від .+ № 94\d\d-\p{L}+ \(.+\) і від .+ № 94\d\d-IX \(.+\)\. Допишіть дату й номер закону/u);
      for (const nreg of [a, b]) assert.match(out, new RegExp(`https://zakon\\.rada\\.gov\\.ua/laws/show/${nreg}$`, 'm'));
    }
  }
});

test('зміни: рік «Відомостей», що не збігається з роком закону, — найближчий попередній або «перевірте»', async () => {
  const by = async (title, year) => { const { got, view } = await changes(`1. У Законі України «${title}» (${YEAR(year)}):\n1) у статті 1 слово «є» виключити.`); return got[0][0] || view.unresolvedActs[0].reason; };
  assert.equal(await by(SERVICE, 2024), '9402-20'); // опубліковано наступного року
  assert.equal(await by(SERVICE, 2006), '9401-14'); // нова редакція старого закону
  assert.equal(await by(MARKET, 2016), '9403-19');
  for (const year of [1999, 2030]) assert.match(await by(SERVICE, year), new RegExp(`законів із такою назвою два.*${year}`));
});

test('зміни: дата чи номер закону вирішують, як і раніше; старий закон без чинності — за самою назвою чинний', async () => {
  for (const [req, nreg] of [['від 7 червня 2001 р. № 9401-III', '9401-14'], ['від 02.05.2023 № 9402-IX', '9402-20'], ['№ 9402-IX', '9402-20']]) {
    const { got, out } = await changes(`1. У Законі України ${req} «${SERVICE}» (${YEAR(2010)}):\n1) у статті 1 слово «є» виключити.`);
    assert.deepEqual(got, [[nreg, 'ok']], out);
  }
  assert.deepEqual((await changes(`1. У Законі України «${FAIR}»:\n1) у статті 1 слово «громада» замінити словом «рада».`)).got, [['9406-19', 'ok']]);
});

test('зміни до обох законів в одному проєкті: кожна — у своєму', async () => {
  const { got, out } = await changes([`1. У Законі України «${SERVICE}» (${YEAR(2001, '33, ст. 175')}):`, RECORD_2, `2. У Законі України «${SERVICE}» (${YEAR(2023)}):`, REPORT_40, `3. У Законі України «${SERVICE}»:`, REPORT_40].join('\n'));
  assert.deepEqual(got, [['9401-14', 'ok'], ['9402-20', 'ok'], [null, 'unrecognized']], out);
});

const ROWS = '1. Рада звітує щороку.\t1. Рада звітує щомісяця.';
const TEXT_2023 = `1. У Законі України «${SERVICE}» (${YEAR(2023)}):\n1) ${REPORT_40}`;

test('порівняльна таблиця: закон — за роком «Відомостей» у її заголовку', async () => {
  const { view, out } = await changes(TEXT_2023, `Закон України «${SERVICE}» (${YEAR(2023)})\n${ROWS}`);
  assert.deepEqual(view.table.blocks.map((b) => [b.nreg, b.checked, b.matched]), [['9402-20', 2, 2]], out);
});

test('порівняльна таблиця: у заголовку лише назва — закон, який змінює проєкт; не видно, котрий, — «акт не визначено»', async () => {
  const table = `Закон України «${SERVICE}»\n${ROWS}`;
  const one = await changes(TEXT_2023, table);
  assert.deepEqual(one.view.table.blocks.map((b) => [b.nreg, b.checked, b.matched]), [['9402-20', 2, 2]], one.out);
  assert.match(one.out, /У заголовку таблиці — лише назва, а законів із такою назвою кілька: таблицю звірено з тим, який змінює проєкт \(від 02\.05\.2023 № 9402-IX\)\./);
  // Те саме застереження — і в перевірці проєкту.
  const project = projectText(projectView(await checkProject({ text: TEXT_2023, table, ...deps() })));
  assert.match(project, /\*\*Порівняльна таблиця\*\*: у заголовку таблиці — лише назва, .* який змінює проєкт \(від 02\.05\.2023 № 9402-IX\)/);
  assert.doesNotMatch(project, /Без зауважень[\s\S]*Порівняльна таблиця/);
  // Тексту закону не отримано — таблицю ні з чим не звірено, тож і не кажемо, що звірено.
  const d = deps();
  const rep = await checkAmendments({ text: TEXT_2023, table, ...d, client: { ...d.client, getText: async () => { throw new Error('немає зв’язку'); } } });
  assert.doesNotMatch(changesText(changesView(rep)), /таблицю звірено/);
  for (const text of [
    `1. У Законі України «${SERVICE}»:\n1) ${REPORT_40}`, // і в тексті змін не видно
    `${TEXT_2023}\n2. У Законі України «${SERVICE}» (${YEAR(2001)}):\n1) ${RECORD_2}`, // змінюють обидва
    `${TEXT_2023}\n2. У Законі України «${SERVICE}»:\n1) ${RECORD_2}`, // і той, і невідомо котрий
    `1. У Законі України «${FAIR}»:\n1) у статті 1 слово «громада» замінити словом «рада».`, // жодного з них
  ]) {
    const { view, out } = await changes(text, table);
    assert.deepEqual(view.table.blocks, [], out);
    assert.match(view.table.unresolved[0].reason, /законів із такою назвою два/);
  }
});

test('порівняльна таблиця: за самою назвою — чинний закон, а проєкт змінює інший, старий, — таблицю звірено зі змінюваним', async () => {
  const table = `Закон України «${WATCH}»\n1. Нагляд є вигаданим.\t1. Нагляд є дієвим.`;
  const change = (year, word) => `У Законі України «${WATCH}» (${YEAR(year)}):\n1) у статті 1 слово «${word}» замінити словом «дієвим».`;
  const old = await changes(`1. ${change(1991, 'вигаданим')}`, table);
  assert.deepEqual(old.view.table.blocks.map((b) => [b.nreg, b.checked, b.matched]), [['9415-12', 2, 2]], old.out);
  assert.match(old.out, /таблицю звірено з тим, який змінює проєкт \(від 05\.11\.1991 № 9415-XII\)\./);
  // Проєкт змінює саме чинний — застереження не потрібне.
  const now = await changes(`1. ${change(2014, 'новим')}`, table.replace('вигаданим', 'новим'));
  assert.deepEqual(now.view.table.blocks.map((b) => [b.nreg, b.checked, b.matched]), [['9416-18', 2, 2]], now.out);
  assert.doesNotMatch(now.out, /лише назва/);
  // Змінює обидва — котрого стосується таблиця, не видно.
  const both = await changes(`1. ${change(1991, 'вигаданим')}\n2. ${change(2014, 'новим')}`, table);
  assert.deepEqual(both.view.table.blocks, [], both.out);
  assert.match(both.view.table.unresolved[0].reason, /законів із такою назвою кілька, і не видно, котрого стосується таблиця/);
});

test('порівняльна таблиця: у заголовку рік або номер, що не вказують на один закон, — сервер не підставляє змінюваного', async () => {
  const market = `1. У Законі України «${MARKET}» (${YEAR(2016)}):\n1) у статті 1 слово «є» виключити.`;
  for (const [text, heading] of [
    [TEXT_2023, `Закон України «${SERVICE}» (${YEAR(2030)})`],
    [market, `Закон України № 9999-IX «${MARKET}»`],
    [TEXT_2023, `Закон України «${SERVICE}»\n(${YEAR(2030)})`], // те саме окремим рядком
    [market, `Закон України «${MARKET}»\n№ 9999-IX`],
    [TEXT_2023, `Закон України «${SERVICE}» (${YEAR(2001).replace(' Ради', '\nРади')})`], // рік розірвано на два рядки: не вгадуємо
  ]) {
    const { view, got, out } = await changes(text, `${heading}\n${ROWS}`);
    assert.equal(got[0][1], 'ok', out);
    assert.deepEqual(view.table.blocks, [], out);
    assert.equal(view.table.unresolved.length, 1, out);
  }
});

test('порівняльна таблиця: рік, дата чи номер окремим рядком під назвою — той самий закон, що й в одному рядку', async () => {
  const old = `1. У Законі України «${WATCH}» (${YEAR(1991)}):\n1) у статті 1 слово «вигаданим» замінити словом «дієвим».`;
  for (const [text, title, lines] of [
    [TEXT_2023, SERVICE, [`(${YEAR(2001)})`, 'від 7 червня 2001 р. № 9401-III', 'від 07.06.2001 № 9401-III', '(від 7 червня 2001 р. № 9401-III)', '7 червня 2001 р. № 9401-III', '№ 9401-III',
      'N 9401-III', 'від 7.6.2001 № 9401-III', YEAR(2001)]],
    [old, WATCH, ['від 14 жовтня 2014 р. № 9416-VII', '№ 9416-VII']], // за назвою знайдено чинний, а проєкт змінює старий
  ]) {
    for (const line of lines) {
      const { view, out } = await changes(text, `Закон України «${title}»\n${line}\n${ROWS}`);
      assert.deepEqual(view.table.blocks.map((b) => [b.nreg, b.checked, b.line]), [[title === SERVICE ? '9401-14' : '9416-18', 2, 1]], `${line}\n${out}`);
      assert.deepEqual(view.table.unresolved, [], line);
      assert.doesNotMatch(out, /лише назва/u, line);
    }
  }
  // «від» лишилося в рядку з назвою.
  const cut = await changes(TEXT_2023, `Закон України «${SERVICE}» від\n7 червня 2001 р. № 9401-III\n${ROWS}`);
  assert.deepEqual(cut.view.table.blocks.map((b) => [b.nreg, b.checked]), [['9401-14', 2]], cut.out);
  // Реквізити саме того закону, який змінює проєкт: таблиця збігається, застережень немає.
  for (const line of [`(${YEAR(2023)})`, 'від 2 травня 2023 р. № 9402-IX', '(від 2 травня 2023 року № 9402-IX)', '№ 9402-IX']) {
    const { view, out } = await changes(TEXT_2023, `Закон України «${SERVICE}»\n${line}\n${ROWS}`);
    assert.deepEqual(view.table.blocks.map((b) => [b.nreg, b.checked, b.matched, b.items.length]), [['9402-20', 2, 2, 0]], `${line}\n${out}`);
  }
  // Дату чи номер розірвано на два рядки (PDF).
  for (const heading of [`Закон України «${SERVICE}» від 7 червня\n2001 р. № 9401-III`, `Закон України «${SERVICE}» №\n9401-III`, `Закон України «${SERVICE}», від 7 червня\n2001 р. № 9401-III`]) {
    const { view, out } = await changes(TEXT_2023, `${heading}\n${ROWS}`);
    assert.deepEqual(view.table.blocks, [], `${heading}\n${out}`);
    assert.match(view.table.unresolved[0].reason, /законів із такою назвою кілька.*в одному рядку з назвою/u, heading);
  }
  // Норма, що починається з «від», числа чи слова «Відомості», — не реквізити закону: заголовок справді лише з назвою.
  for (const norm of ['Від 5 до 10 звітів рада подає щороку.', 'Від 5 до 1000 звітів рада подає щороку.', 'Відомості про службу є відкритими.']) {
    const { view, out } = await changes(TEXT_2023, `Закон України «${SERVICE}»\n${norm}\n${ROWS}`);
    assert.equal(view.table.blocks[0]?.nreg, '9402-20', `${norm}\n${out}`);
  }
});

test('перевірка проєкту: зміни до закону, названого лише за назвою, — «перевірити самостійно», назву не повторено', async () => {
  const text = ['ЗАКОН УКРАЇНИ', `Про внесення змін до Закону України «${SERVICE}»`, 'Верховна Рада України постановляє:', `І. Внести до Закону України «${SERVICE}» такі зміни:`, `1. ${REPORT_40}`, 'ІІ. Цей Закон набирає чинності з дня, наступного за днем його опублікування.'].join('\n');
  const out = projectText(projectView(await checkProject({ text, ...deps() })));
  assert.match(out, /сервер не визначив, який це акт.*законів із такою назвою два.*№ 9401-III.*№ 9402-IX/u);
  assert.doesNotMatch(out, /Можливо: «Про вигадану службу»|НЕМАЄ|немає такого елемента/u);
});

test('складання порівняльної таблиці: за роком «Відомостей» — новий закон, без року — «акт не визначено»', async () => {
  const known = await makeComparisonTable({ text: TEXT_2023, ...deps() });
  assert.deepEqual([...known.acts.keys()], ['9402-20']);
  const unknown = await makeComparisonTable({ text: TEXT_2023.replace(/ \(Відомості[^)]*\)/u, ''), ...deps() });
  assert.deepEqual([...unknown.acts.keys()], []);
});

test('наслідки змін: не видно, котрий із двох законів, — «не перевірено», а не «посилань немає»', async () => {
  const rep = await checkAmendmentEffects({ text: `1. У Законі України «${SERVICE}»:\n1) статтю 1 виключити.`, ...deps() });
  const view = effectsView(rep);
  const out = effectsText(view);
  assert.deepEqual(view.acts, [], out);
  assert.match(out, /законів із такою назвою два/);
});

test('наслідки змін: закон-тезка в іншому стані — посилання лише за назвою показано із застереженням, а рік чи єдиний чинний вирішують', () => {
  const hitsOf = (nreg, title, source) => {
    const doc = parseStructure(['ЗАКОН УКРАЇНИ', title, ...byNreg.get(nreg).body].join('\r\n'));
    const [article] = byNreg.get(nreg).body[0].match(/\d+/);
    const at = locate(doc, `стаття ${article}`).node;
    const text = ['ЗАКОН УКРАЇНИ', 'Про вигаданий звіт', 'Стаття 1. Звіт', `1. Рада звітує відповідно до статті ${article} ${law(title, source)}.`].join('\r\n');
    return externalHits({ text, doc, nreg, targets: [{ eId: at.eId, node: at }], index: makeIndex(), dicts: DICTS, codes: [] }).map((h) => Boolean(h.twin));
  };
  const year = (y) => `Відомості Верховної Ради України, ${y} р., № 1, ст. 1`;
  assert.deepEqual(['9413-14', '9414-20'].map((n) => hitsOf(n, COUNCIL)), [[true], [true]]);
  assert.deepEqual(['9403-19', '9404-20'].map((n) => hitsOf(n, MARKET)), [[true], [true]]); // чинні обидва
  assert.deepEqual(['9403-19', '9404-20'].map((n) => hitsOf(n, MARKET, year(1990))), [[true], [true]]); // рік раніший за обидва
  assert.deepEqual(['9403-19', '9404-20'].map((n) => hitsOf(n, MARKET, year(2016))), [[false], []]);
  assert.deepEqual(['9415-12', '9416-18'].map((n) => hitsOf(n, WATCH)), [[true], [false]]);
  assert.deepEqual(['9415-12', '9416-18'].map((n) => hitsOf(n, WATCH, year(1991))), [[false], []]);
  assert.deepEqual(['9415-12', '9416-18'].map((n) => hitsOf(n, WATCH, year(2014))), [[], [false]]);
  assert.deepEqual(['9405-12', '9406-19'].map((n) => hitsOf(n, FAIR)), [[], [false]]); // старий зовсім утратив чинність
});

test('виключено статтю нового закону, а інший акт посилається на неї лише за назвою закону — посилання показано, із застереженням', async () => {
  const links = { table: parseLinks(Buffer.from('from,to,typ,vid\n9200011,9200002,p,6')) };
  const d = deps();
  const client = { ...d.client, getCard: async (n) => ({ ...cardOf(n), dokid: 9200001 + ACTS.findIndex((a) => a.nreg === n), ...(n === '9402-20' && { links: '1000##6:1#' }) }) };
  const args = { text: `1. У Законі України «${SERVICE}» (${YEAR(2023)}):\n1) статтю 40 виключити.`, ...d, client, links };
  const out = effectsText(effectsView(await checkAmendmentEffects(args)));
  assert.match(out, /9412-20 — Про вигаданий звіт/);
  assert.match(out, /законів із такою назвою кілька — перевірте, чи про цей закон мова/);
  assert.doesNotMatch(out, /посилань не знайдено/);
  // Чи це посилання на новий закон, не видно: не «виправити», а «перевірити самостійно».
  const project = projectText(projectView(await checkProject(args)));
  assert.match(project, /виправити — 0,/);
  assert.match(project, /Перевірити самостійно[\s\S]*Про вигаданий звіт[\s\S]*законів із такою назвою кілька — перевірте, чи про цей закон мова/);
  assert.match(project, /можливо, посилається [\s\S]*Якщо мова про цей закон, після виключення посилання вестиме в нікуди/);
  // Те саме, коли статтю перенумеровують чи викладають у новій редакції.
  const other = async (change) => projectText(projectView(await checkProject({ ...args, text: `1. У Законі України «${SERVICE}» (${YEAR(2023)}):\n${change}` })));
  const { body } = byNreg.get('9412-20');
  const was = body[1];
  body[1] = `1. Рада звітує відповідно до частини першої статті 1 ${law(SERVICE)}.`;
  const moved = await other('1) статтю 1 доповнити новою частиною першою такого змісту:\n«1. Служба є вигаданою.».\nУ зв’язку з цим частину першу вважати частиною другою.').finally(() => { body[1] = was; });
  assert.match(moved, /виправити — 0,/, moved);
  assert.match(moved, /на старі номери, можливо, посилається [\s\S]*чи про цей закон мова\)\. Якщо мова про цей закон, після перенумерації посилання вкаже не на той елемент/, moved);
  const restated = await other('1) статтю 40 викласти в такій редакції:\n«Стаття 40. Звіт\n1. Рада звітує щомісяця.».');
  assert.match(restated, /виправити — 0,/, restated);
  assert.match(restated, /чи про цей закон мова\)\. Після нової редакції посилання лишаться/, restated);
});

test('складені зміни, перевірка змін, перевірка посилань і проєкту на тому самому тексті кажуть те саме', async () => {
  for (const [nreg, element, text] of [['9401-14', 'стаття 2', 'Стаття 2. Облік\n1. Облік веде громада.'], ['9402-20', 'стаття 40', 'Стаття 40. Звіт\n1. Рада звітує щомісяця.']]) {
    const v = draftView(await draftAmendments({ nreg, changes: [{ element, text }], ...deps() }));
    assert.equal(v.actRecognized, false, v.text);
    const own = byNreg.get(nreg);
    assert.match(draftText(v), new RegExp(`Законів із такою назвою кілька: допишіть у перший рядок дату й номер цього — від .+ № ${own.num}\\. Без них check_amendments не визначить закону або візьме інший, із тією самою назвою\\.`));
    // Дописали — перевірка змін бере саме його.
    const written = v.text.replace('Закону України «', `Закону України від ${String(own.date).replace(/(\d{4})(\d\d)(\d\d)/, '$3.$2.$1')} № ${own.num} «`);
    assert.deepEqual([...(await checkAmendments({ text: written, ...deps() })).acts.keys()], [nreg]);
    const two = /законів із такою назвою два/;
    assert.match(changesView(await checkAmendments({ text: v.text, ...deps() })).unresolvedActs[0].reason, two);
    assert.match(reportView(await checkReferences({ text: v.text, ...deps() })).unresolved[0].reason, two);
    assert.match(projectText(projectView(await checkProject({ text: v.text, ...deps() }))), two);
  }
  // За самою назвою розбір бере чинний закон, а складаємо зміни до старого: дата й номер потрібні так само.
  const old = draftView(await draftAmendments({ nreg: '9415-12', changes: [{ element: 'стаття 1', text: 'Стаття 1. Нагляд\n1. Нагляд є дієвим.' }], ...deps() }));
  assert.match(draftText(old), /Законів із такою назвою кілька: допишіть у перший рядок дату й номер цього — від 05\.11\.1991 № 9415-XII\./);
  // Назва одна — акт упізнано, як і раніше.
  assert.equal(draftView(await draftAmendments({ nreg: '9406-19', changes: [{ element: 'стаття 1', text: 'Стаття 1. Ярмарок\n1. Ярмарок проводить рада.' }], ...deps() })).actRecognized, true);
});

test('той самий проєкт крізь усі інструменти: рік указано — потрібний закон, без року — «законів два, допишіть», а не старий і не «немає»', async () => {
  const two = /законів із такою назвою два/u;
  const run = async (text) => {
    const amend = await changes(text);
    const refs = await check(text);
    const effects = effectsView(await checkAmendmentEffects({ text, ...deps() }));
    const table = await makeComparisonTable({ text, ...deps() });
    return {
      amend: amend.got,
      refs: refs.acts,
      effects: effects.acts.map((a) => a.nreg),
      table: [...table.acts.keys()],
      project: projectText(projectView(await checkProject({ text, ...deps() }))),
      outs: [amend.out, refs.out, effectsText(effects)],
    };
  };
  for (const [year, no, nreg, other, article] of [[2023, '72, ст. 249', '9402-20', '9401-14', 40], [2001, '33, ст. 175', '9401-14', '9402-20', 2]]) {
    // Елемент — у рядку під назвою закону або одразу після неї (#238).
    for (const tail of [`:\n1) частину першу статті ${article} виключити.`, ` частину першу статті ${article} виключити.`]) {
      const known = `1. У Законі України «${SERVICE}» (${YEAR(year, no)})${tail}`;
      const a = await run(known);
      assert.deepEqual([a.amend, a.refs, a.effects, a.table], [[[nreg, 'ok']], [nreg], [nreg], [nreg]], known);
      assert.match(a.project, new RegExp(nreg), known);
      for (const out of [...a.outs, a.project]) { assert.doesNotMatch(out, two, known); assert.doesNotMatch(out, new RegExp(other), known); }
      const bare = `1. У Законі України «${SERVICE}»${tail}`;
      const b = await run(bare);
      assert.deepEqual([b.amend, b.refs, b.effects, b.table], [[[null, 'unrecognized']], [], [], []], bare);
      for (const out of [...b.outs, b.project]) { assert.match(out, two, bare); assert.doesNotMatch(out, /НЕМАЄ|немає такого елемента|посилань не знайдено/u, bare); }
    }
  }
});

test('назва самого проєкту «Про внесення змін до Закону …» — той закон, рік якого вказано в змінах; не видно — «законів два»', async () => {
  const two = /законів із такою назвою два/u;
  const project = (title, ...body) => ['ЗАКОН УКРАЇНИ', title, 'Верховна Рада України постановляє:', ...body, 'ІІ. Цей Закон набирає чинності з дня, наступного за днем його опублікування.'].join('\n');
  const change = (source, words) => `І. У Законі України «${SERVICE}»${source && ` (${source})`}:\n1. ${words}`;
  const [NEW, OLD] = [YEAR(2023), YEAR(2001, '33, ст. 175')];
  for (const title of [`Про внесення змін до Закону України «${SERVICE}»`, `Про внесення зміни до статті 40 Закону України\n«${SERVICE}» щодо вигаданого звіту`]) {
    const text = project(title, change(NEW, REPORT_40));
    const { view, el, acts, out } = await check(text);
    assert.deepEqual([view.unresolved, acts], [[], ['9402-20', '9402-20']], out);
    if (/статті 40/.test(title)) assert.deepEqual(el[0], ['9402-20', el[0][1], 'є'], out);
    assert.doesNotMatch(projectText(projectView(await checkProject({ text, ...deps() }))), two);
  }
  const title = `Про внесення змін до Закону України «${SERVICE}»`;
  assert.deepEqual((await check(project(title, change(OLD, RECORD_2)))).acts, ['9401-14', '9401-14']);
  for (const [text, lines] of [
    [project(title, change(NEW, REPORT_40), change(OLD, RECORD_2)), [2]], // змінює обидва
    [project(title, change('', REPORT_40), `2. Визнати таким, що втратив чинність, Закон України «${SERVICE}» (${OLD}).`), [2, 4]], // рік — не того, що змінюють
    [project(title, change('', REPORT_40)), [2, 4]],
    [`Закон України «${SERVICE}» застосовують щороку.\n${change(NEW, REPORT_40)}`, [1]], // не назва проєкту
    // Преамбула під назвою постанови (крапки між ними немає) і закон, названий у назві не як змінюваний.
    [`ПОСТАНОВА\nПро внесення змін до Порядку ведення вигаданого реєстру\nВідповідно до статті 2 Закону України «${SERVICE}» Кабінет Міністрів України постановляє:\n${change(NEW, REPORT_40)}`, [3]],
    ...['деяких законів', 'законів'].map((laws) => [project(`Про внесення змін до ${laws} України у зв’язку з прийняттям Закону України «${SERVICE}»`, change(OLD, RECORD_2)), [2, 2]]),
    [`Комітет розглянув проєкт «Про внесення змін до Закону України «${SERVICE}»».\n${change(NEW, REPORT_40)}`, [1]], // назва іншого проєкту
  ]) {
    const { view, out } = await check(text);
    assert.deepEqual(view.unresolved.map((u) => u.line), lines, out);
    for (const u of view.unresolved) assert.match(u.reason, two);
  }
});

test('перевірка проєкту: акт лише в таблиці, під двома заголовками — рік в одному не ховає хибного номера в іншому', async () => {
  const table = [`Закон України «${SERVICE}» (${YEAR(2023)})`, '1. Служба є новою.\t1. Служба є новою.', `Закон України від 2 травня 2023 р. № 9999-IX «${SERVICE}»`, ROWS].join('\n');
  const out = projectText(projectView(await checkProject({ text: `1. У Законі України «${FAIR}»:\n1) у статті 1 слово «громада» замінити словом «рада».`, table, ...deps() })));
  assert.match(out, /Реквізити не збігаються: у тексті від 02\.05\.2023 № 9999-IX/u);
});

test('перевірка проєкту: певні посилання — перед непевними, а про сховані непевні сказано', async () => {
  const other = (k, source) => ({ nreg: `942${k}-20`, title: `Про вигаданий звіт ${k}`, num: `942${k}-IX`, date: 20240110 + k, status: 5, body: ['Стаття 1. Звіт', `1. Рада звітує відповідно до статті 40 ${law(SERVICE, source)}.`] });
  const more = [other(1, YEAR(2023)), other(2), other(3), other(4), other(5)];
  const first = 9200001 + ACTS.length;
  ACTS.push(...more);
  for (const a of more) byNreg.set(a.nreg, a);
  try {
    const d = deps();
    const table = parseLinks(Buffer.from(['from,to,typ,vid', ...more.map((_, k) => `${first + k},9200002,p,6`)].join('\n')));
    const client = { ...d.client, getCard: async (n) => ({ ...cardOf(n), dokid: 9200001 + ACTS.findIndex((a) => a.nreg === n), ...(n === '9402-20' && { links: '1000##6:5#' }) }) };
    const out = projectText(projectView(await checkProject({ text: `1. У Законі України «${SERVICE}» (${YEAR(2023)}):\n1) статтю 40 виключити.`, ...d, client, links: { table } })));
    assert.match(out, /виправити — 1,/);
    assert.match(out, /посилаються: [^|]*?звіт 1[^|]*?ще 2 \(з них 2 — перевірте, чи про цей закон мова\)/u);
  } finally {
    ACTS.splice(-more.length);
    for (const a of more) byNreg.delete(a.nreg);
  }
});
