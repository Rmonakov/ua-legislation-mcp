// Два закони з тією самою назвою (#229) — старий і новий: котрий із них, видно з «Відомостей Верховної Ради» після назви (рік). Не видно — сервер каже
// «законів із такою назвою два», а не бере один із них. Без мережі; усі закони вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { externalHits } from '../src/amendment-effects.js';
import { checkReferences, reportText, reportView, resolveMention } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { findReferences } from '../src/references.js';
import { locate, parseStructure } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const SERVICE = 'Про вигадану службу';
const MARKET = 'Про вигаданий ринок';
const FAIR = 'Про вигадані ярмарки';
const YARD = 'Про вигаданий двір';
const LEVY = 'Про вигаданий збір';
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
  return { view, el, out: reportText(view) };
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
  for (const [title, a, b] of [[SERVICE, '9401-III', '9402-IX'], [MARKET, '9403-VIII', '9404-IX'], [YARD, '9407-VIII', '9408-IX']]) {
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

test('наслідки змін: посилання іншого акта лише за назвою не губиться, хоч законів із такою назвою два', () => {
  const doc = parseStructure(['ЗАКОН УКРАЇНИ', SERVICE, ...byNreg.get('9401-14').body].join('\r\n'));
  const at = locate(doc, 'стаття 2').node;
  const text = ['ЗАКОН УКРАЇНИ', 'Про вигаданий звіт', 'Стаття 1. Звіт', `1. Рада звітує відповідно до статті 2 ${law(SERVICE)}.`].join('\r\n');
  const hits = externalHits({ text, doc, nreg: '9401-14', targets: [{ eId: at.eId, node: at }], index: makeIndex(), dicts: DICTS, codes: [] });
  assert.equal(hits.length, 1);
});

test('розбір змін поки бере акт, як і раніше: рік «Відомостей» читає лише перевірка посилань', () => {
  const [m] = findReferences(`${law(SERVICE)} змінюється.`).mentions;
  assert.equal(resolveMention(m, makeIndex(), DICTS).doc.nreg, '9401-14');
});
