// Замір check_project (задача 129, scripts/eval-project.mjs): знахідки окремих інструментів, яких немає у звіті «перевірити проєкт»,
// і «Без зауважень» всупереч їм. Без мережі. Проєкт вигаданий; Порядок № 376 і закон № 2939-VI — з імітації порталу (fake-rada.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../src/index-store.js';
import { parseLinks } from '../src/links.js';
import { RadaError } from '../src/rada-client.js';
import { checkCase, mentionRemarks, projectLosses, publicText, quoteLinesOf, share, summarize } from '../scripts/eval-project.mjs';
import { DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };

/** Клієнт порталу з імітації: усе береться з пам'яті, а «отримане» запам'ятовується, як у кеші. */
function portal() {
  const got = new Set();
  const take = (key, value) => {
    if (!value) throw new RadaError('not_found', `Документ «${key}» не знайдено в базі.`);
    got.add(key);
    return value;
  };
  return {
    estimateWaitMs: () => 0,
    peekCard: (n) => (got.has(`картка ${n}`) ? EXTRA_ACTS[n]?.card : null),
    hasText: (n, ed) => got.has(`текст ${n}@${ed}`),
    getCard: async (n) => take(`картка ${n}`, EXTRA_ACTS[n]?.card),
    getText: async (n, ed) => ({ text: take(`текст ${n}@${ed}`, EXTRA_ACTS[n]?.texts[ed]), edition: ed }),
  };
}

let index = null;
function world() {
  if (!index) {
    index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-evalprj-')), indexMaxAgeMs: 7 * 86400000 });
    index._load(encodeCp1251(DOC_TXT));
  }
  // Зв'язків між актами немає: перелік неповний, і check_project має про це сказати.
  return { index, dicts: DICTS, links: { table: parseLinks(Buffer.from('from,to,typ,vid\n')) } };
}

const ORDER = 'Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376';
const PROJECT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'Про внесення змін до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним',
  // Дата закону — не та, і статті 99 немає: два різні рядки «Виправити» про той самий рядок проєкту.
  'Відповідно до статті 99 Закону України від 14 січня 2011 р. № 2939-VI «Про доступ до публічної інформації» Кабінет Міністрів України постановляє:',
  `Внести до ${ORDER}, такі зміни:`,
  '1) у пункті 3 слова «методологічні принципи» замінити словами «методичні засади»;',
  '2) абзац другий пункту 6 виключити;',
  '3) пункт 7 викласти в такій редакції:',
  '«7. Реєстр ведеться державною мовою.»;',
  '4) у тексті Порядку слово «Мін’юст» в усіх відмінках замінити словом «Міністерство юстиції» у відповідному відмінку;',
  '5) у пункті 10 слова «скріплена печаткою органу» замінити словами «підписана керівником органу»;',
  '6) доповнити пунктом 18 такого змісту:',
  '«18. Доступ до Реєстру є безоплатним.».',
  'Врахувати Регламент (ЄС) 2016/679 та постанову Кабінету Міністрів України від 7 липня 2021 р. № 9199.',
].join('\n');
const TABLE = [
  'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
  ORDER.replace('Порядку', 'Порядок').replace('затвердженого', 'затверджений'),
  'Зовсім сторонній текст про погоду та врожай яблук.\t…',
].join('\n');

let checked = null;
const run = async () => (checked ||= await checkCase({ ...world(), client: portal, text: PROJECT, table: TABLE, date: null }));
const tools = (xs) => [...new Set(xs.map((x) => x.tool))].sort();

test('справжній звіт: знахідки всіх трьох інструментів названо, «Без зауважень» нічому не суперечить', async () => {
  const { v, s, same } = await run();
  assert.deepEqual(same, { amendments: true, references: true, effects: true }, 'check_project бачить ті самі дані, що й окремі інструменти');
  const r = projectLosses(v, s);
  assert.deepEqual(tools(r.findings), ['check_amendment_effects', 'check_amendments', 'check_references']);
  // Кожен вид знахідки, який має бути в цьому прикладі.
  const what = new Set(r.findings.map((x) => `${x.tool}: ${x.what}`));
  for (const w of [
    'check_amendments: зміна', 'check_amendments: рядок таблиці',
    'check_references: згадка', 'check_references: нерозпізнана згадка', 'check_references: акт ЄС',
    'check_amendment_effects: посилання на змінюваний елемент', 'check_amendment_effects: переглянуто не всі акти',
  ]) assert.ok(what.has(w), w);
  // Помилки змін усіх видів: елемента немає, слів немає, номер зайнятий; і зміна, якої сервер не розбирає.
  const statuses = new Set(s.amendments.items.concat(s.amendments.unrecognized).map((x) => x.status));
  for (const st of ['no_element', 'no_words', 'numbering', 'unsupported']) assert.ok(statuses.has(st), st);
  assert.deepEqual(r.lost, []);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.stray, []);
  assert.ok(r.cleanEntries >= 2, 'у «Без зауважень» є зміна й акти');
});

test('звіт без розділу «Перевірити самостійно» — замір називає знахідки, які зникли', async () => {
  const { v, s } = await run();
  const r = projectLosses({ ...v, self: [] }, s);
  assert.deepEqual(tools(r.lost), ['check_amendment_effects', 'check_amendments', 'check_references']);
  const lost = new Set(r.lost.map((x) => x.what));
  for (const w of ['зміна', 'рядок таблиці', 'нерозпізнана згадка', 'акт ЄС', 'переглянуто не всі акти']) assert.ok(lost.has(w), w);
  // Нерозібрана зміна («в усіх відмінках») тепер ніде: ні серед зауважень, ні в «Без зауважень».
  assert.ok(r.stray.some((x) => x.line === 10));
  assert.ok(r.lost.length < r.findings.length);
});

test('звіт без розділу «Виправити» — зниклі помилки змін, посилань і наслідків', async () => {
  const { v, s } = await run();
  const r = projectLosses({ ...v, fix: [] }, s);
  const lost = new Set(r.lost.map((x) => `${x.tool}: ${x.what}`));
  for (const w of ['check_amendments: зміна', 'check_references: згадка', 'check_amendment_effects: посилання на змінюваний елемент', 'check_amendment_effects: наслідків не перевірено']) {
    assert.ok(lost.has(w), w);
  }
  assert.ok(r.lost.some((x) => x.what === 'згадка' && x.line === 4), 'стаття 99, якої немає');
});

test('рядок 4 має два рядки «Виправити»: прибрано лише той, що про дату закону, — одна втрата виду «акт»', async () => {
  const { v, s } = await run();
  const rows = v.fix.filter((f) => f.lines.includes(4));
  assert.equal(rows.length, 2);
  const dateRow = rows.find((f) => /^Реквізити не збігаються/u.test(f.wrong));
  assert.ok(dateRow);
  const r = projectLosses({ ...v, fix: v.fix.filter((f) => f !== dateRow) }, s);
  assert.deepEqual(r.lost.map((x) => [x.tool, x.remark, x.line]), [['check_references', 'act', 4]]);
});

test('пункт, що перелічує всі зміни до акта («є ще пізніші редакції»), не заміняє рядків «Виправити» про помилки змін', async () => {
  const { v, s } = await run();
  const all = [...s.amendments.items, ...s.amendments.unrecognized].map((x) => x.n);
  const future = { kind: 'future', changes: all, lines: [], tableLines: [], acts: ['376-2001-п'], title: 'Майбутня редакція', text: 'є ще пізніші редакції' };
  const r = projectLosses({ ...v, fix: [], self: [...v.self, future] }, s);
  const errors = v.fix.filter((f) => f.group >= 2 && f.group <= 4).flatMap((f) => f.changes);
  assert.equal(errors.length, 3);
  assert.deepEqual(r.lost.filter((x) => x.what === 'зміна').map((x) => x.n).sort(), errors.sort());
});

test('зміна із зауваженням у «Без зауважень» — суперечність, а не лише втрата', async () => {
  const { v, s } = await run();
  const row = v.fix.find((f) => f.changes.length && /пункт 7/u.test(f.where));
  assert.ok(row, 'пункт 7 — серед «Виправити»');
  const [n] = row.changes;
  const spoiled = { ...v, fix: v.fix.filter((f) => f !== row), clean: { ...v.clean, changes: [...v.clean.changes, n] } };
  const r = projectLosses(spoiled, s);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].n, n);
  assert.match(r.conflicts[0].note, /^check_amendments: /u);
  assert.ok(r.lost.some((x) => x.n === n));
  // Та сама зміна і серед зауважень, і без них — теж суперечність.
  const twice = projectLosses({ ...v, clean: { ...v.clean, changes: [...v.clean.changes, n] } }, s);
  assert.equal(twice.conflicts.length, 1);
  assert.match(twice.conflicts[0].note, /серед зауважень/u);
});

test('«статті й пункти є», «цитати збігаються» — не більше, ніж без зауважень в окремому інструменті', async () => {
  const { v, s } = await run();
  const text = [...v.clean.text, 'Згадані статті й пункти в текстах актів є (40).', 'Цитати збігаються з офіційним текстом (3).'];
  const r = projectLosses({ ...v, clean: { ...v.clean, text } }, s);
  assert.deepEqual(r.conflicts.map((x) => x.what), ['статті й пункти', 'цитати']);
  assert.equal(r.cleanEntries, projectLosses(v, s).cleanEntries + 2);
});

test('зауваження до згадки — кожне окремо: пункт «статті немає» не покриває «скорочену назву» чи «дію зупинено»', () => {
  const mention = {
    nreg: '9105-20', lines: [5], via: 'alias', elements: 'статті 9: НЕМАЄ; статті 2: є (примітка бази: «Дію статті зупинено»)',
    issues: ['елемент «статті 9» — у тексті немає: Стаття 9.', 'назва інша: в базі «Про облік зразків»'],
  };
  assert.deepEqual(mentionRemarks(mention).map(([k]) => k), ['element-missing', 'act', 'suspended', 'alias']);
  const s = {
    amendments: { items: [], unrecognized: [], acts: [], table: null },
    references: {
      items: [mention], unresolved: [], euActs: [], quotes: [], skipped: [], future: [], selfRefs: 0, drafts: 0,
      summary: { elements: { total: 2, missing: 1, unchecked: 0, recount: 0, suspended: 1 }, quotes: { exact: 0 } },
    },
    effects: { acts: [], unverified: [] },
  };
  const note = (x) => ({ lines: [5], acts: ['9105-20'], changes: [], tableLines: [], ...x });
  const report = (fix, self) => ({ fix, self, clean: { changes: [], acts: [], text: [] }, notCompared: { selfRefs: 0, drafts: 0 } });
  // Рядки «Виправити» про посилання (група 5): «статті немає» і «назва інша» — різні рядки, і один не покриває іншого.
  const elementRow = note({ group: 5, references: ['Закону «Про облік»'], todo: 'Виправити посилання' });
  const actRow = note({ group: 5, references: ['Закону «Про облік»'], todo: 'Виправити назву' });
  assert.deepEqual(projectLosses(report([elementRow], []), s).lost.map((x) => x.remark), ['act', 'suspended', 'alias']);
  assert.deepEqual(projectLosses(report([actRow], []), s).lost.map((x) => x.remark), ['element-missing', 'suspended', 'alias']);
  const fix = [elementRow, actRow];
  assert.deepEqual(projectLosses(report(fix, []), s).lost.map((x) => x.remark), ['suspended', 'alias']);
  assert.deepEqual(projectLosses(report(fix, [note({ kind: 'suspended' }), note({ kind: 'alias' })]), s).lost, []);
  // Пункт того самого виду, але про інший акт чи інший рядок, — не те саме.
  assert.equal(projectLosses(report(fix, [note({ kind: 'suspended', acts: ['9101-2023-п'] }), note({ kind: 'alias', lines: [6] })]), s).lost.length, 2);
});

test('акт у «Без зауважень» («чинний, назва й реквізити правильні»): суперечить зауваження до самого акта, а не те, що тексту для змін не отримано', () => {
  const act = { nreg: '9105-20', status: 'Чинний', issues: [], error: 'немає в кеші', skipped: false, future: [] };
  const mention = { nreg: '9105-20', lines: [3], via: 'number', elements: '—', issues: [] };
  const tools = (a, m = mention) => ({
    amendments: { items: [], unrecognized: [], acts: [a], table: null },
    references: {
      items: [m], unresolved: [], euActs: [], quotes: [], skipped: [], future: [], selfRefs: 0, drafts: 0,
      summary: { elements: { total: 0, missing: 0, unchecked: 0, recount: 0, suspended: 0 }, quotes: { exact: 0 } },
    },
    effects: { acts: [], unverified: [] },
  });
  const v = {
    fix: [], self: [{ kind: 'error', acts: ['9105-20'], lines: [], changes: [], tableLines: [] }],
    clean: { changes: [], acts: ['9105-20'], text: [] }, notCompared: { selfRefs: 0, drafts: 0 },
  };
  const conflicts = (s) => projectLosses(v, s).conflicts.map((x) => x.note);
  assert.deepEqual(conflicts(tools(act)), [], 'текст не отримано — про це пункт «Не перевірено», а стан і реквізити звірено за карткою');
  assert.deepEqual(conflicts(tools({ ...act, error: null, status: 'Втратив чинність' })), ['check_amendments: Втратив чинність']);
  assert.deepEqual(conflicts(tools(act, { ...mention, issues: ['назва інша: в базі «Про облік зразків»'] })), ['check_references: назва інша: в базі «Про облік зразків»']);
});

/** Відповіді окремих інструментів для синтетичних прикладів: лише те, що задано. */
const toolsOf = ({ items = [], acts = [], mentions = [] } = {}) => ({
  amendments: { items, unrecognized: [], acts, table: null },
  references: {
    items: mentions, unresolved: [], euActs: [], quotes: [], skipped: [], future: [], selfRefs: 0, drafts: 0,
    summary: { elements: { total: 0, missing: 0, unchecked: 0, recount: 0, suspended: 0 }, quotes: { exact: 0 } },
  },
  effects: { acts: [], unverified: [] },
});
const reportOf = ({ clean = [], text = [] } = {}) => ({ fix: [], self: [], clean: { changes: clean, acts: [], text }, notCompared: { selfRefs: 0, drafts: 0 } });
const change = (x) => ({ n: 1, line: 7, nreg: '9101-2023-п', status: 'ok', label: 'можна застосувати', problems: [], future: [], instruction: 'у пункті 3 слова …', ...x });

test('правила «зведено» — кожне лише на своєму випадку, решта не названого — втрата', () => {
  const verdict = (s, v, pick = () => true) => {
    const found = projectLosses(v, s).findings.filter(pick);
    assert.equal(found.length, 1);
    return found[0].explained || (found[0].place ? 'у звіті' : 'втрата');
  };
  // Елемента немає в чинній редакції, але його додає сам проєкт: звіт називає це посилання в «Без зауважень».
  const added = toolsOf({ mentions: [{ nreg: '376-2001-п', lines: [5], via: 'number', elements: 'пункту 18: НЕМАЄ', issues: ['елемент «пункту 18» — у тексті немає: Пункт 18.'] }] });
  const newLine = (l) => reportOf({ text: [`Посилання на нові елементи, які додає сам проєкт: пункт 18 (рядок ${l}).`] });
  assert.match(verdict(added, newLine(5)), /^новий елемент/u);
  assert.equal(verdict(added, newLine(6)), 'втрата');
  // Елемент, який перевірка посилань не визначила, знайшла перевірка зміни на тому самому рядку (зміну можна внести).
  const twin = (x) => toolsOf({ items: [change(x)], mentions: [{ nreg: '9101-2023-п', lines: [7], via: 'number', elements: 'пункту 3: не перевірено', issues: ['елемент «пункту 3» не перевірено: неоднозначно'] }] });
  const mention = (x) => x.tool === 'check_references';
  assert.match(verdict(twin(), reportOf({ clean: [1] }), mention), /^елемент знайдено/u);
  assert.match(verdict(twin({ future: ['07.02.2026: ЗМІНЮЄТЬСЯ'] }), reportOf(), mention), /^елемент знайдено/u, 'зміна не без зауважень, але елемент знайдено');
  assert.equal(verdict(twin({ status: 'no_element', label: 'немає такого елемента' }), reportOf(), mention), 'втрата', 'перевірка зміни елемента не знайшла');
  assert.equal(verdict(twin({ nreg: '9106-2022-п' }), reportOf({ clean: [1] }), mention), 'втрата', 'зміна до іншого акта — не та сама ціль');
  // Майбутні редакції понад п'ять — у акта, якого проєкт не змінює (лише в таблиці): порівнювати нічого.
  const act = { nreg: '9102-2024-п', status: 'Чинний', issues: [], error: null, skipped: false, future: [{ more: 6 }] };
  assert.match(verdict(toolsOf({ acts: [act] }), reportOf()), /^майбутні редакції акта/u);
  assert.equal(verdict(toolsOf({ acts: [act], items: [change({ nreg: '9102-2024-п' })] }), reportOf({ clean: [1] })), 'втрата', 'акт зі змінами — правило не діє');
  // Майбутні редакції змінюваного акта, з якими перевірка змін порівняла всі зміни й нічого не знайшла, звіт не повторює.
  const changed = (future, elements = '—') => {
    const t = toolsOf({ acts: [{ ...act, future }], items: [change({ nreg: '9102-2024-п' })], mentions: [{ nreg: '9102-2024-п', lines: [2], via: 'number', elements, issues: [] }] });
    t.references.future = [{ nreg: '9102-2024-п', editions: ['01.01.2027'] }];
    return t;
  };
  const one = [{ edition: '01.01.2027', changed: 0, missing: 0, error: null }];
  const ref = (x) => x.tool === 'check_references';
  assert.match(verdict(changed(one), reportOf({ clean: [1] }), ref), /^майбутні редакції змінюваного акта/u);
  assert.equal(verdict(changed(one, 'пункту 2: є'), reportOf({ clean: [1] }), ref), 'втрата', 'згадано й інші елементи акта — звіт мав сказати');
  assert.equal(verdict(changed([{ more: 6 }]), reportOf({ clean: [1] }), ref), 'втрата', 'не всі редакції порівняно');
});

test('зміна до акта, що втратив чинність, у «Без зауважень» — суперечність', () => {
  const act = { nreg: '9101-2023-п', status: 'Втратив чинність', issues: [], error: null, skipped: false, future: [] };
  const r = projectLosses(reportOf({ clean: [1] }), toolsOf({ items: [change()], acts: [act] }));
  assert.deepEqual(r.conflicts.map((x) => x.note), ['check_amendments: акт — Втратив чинність']);
  assert.equal(r.lost.length, 1, 'і сам стан акта — не названо');
});

test('цитату до елемента, якого немає, названо в рядку про цей елемент — не втрата', () => {
  const s = toolsOf();
  s.references.quotes = [{ line: 9, nreg: '376-2001-п', status: 'not_checked', label: 'не перевірено' }];
  const row = (wrong) => ({ group: 5, references: ['Порядку'], todo: 'Виправити посилання', lines: [8], acts: ['376-2001-п'], changes: [], tableLines: [], wrong });
  const v = (wrong) => ({ ...reportOf(), fix: [row(wrong)] });
  assert.deepEqual(projectLosses(v('Пункту 99 немає. Цитату (рядок 9) через це не звірено'), s).lost, []);
  assert.deepEqual(projectLosses(v('Пункту 99 немає. Цитату (рядки 5–12, 40) через це не звірено'), s).lost, [], 'рядок усередині діапазону');
  assert.equal(projectLosses(v('Пункту 99 немає. Цитату (рядки 10–12) через це не звірено'), s).lost.length, 1, 'іншої цитати');
  assert.deepEqual(quoteLinesOf('… Цитату (рядки 3, 5–7 і ще 4) через це не звірено'), [3, 5, 6, 7]);
  assert.equal(projectLosses(v('Пункту 99 немає'), s).lost.length, 1);
});

test('частки: без розмірів корпусу, мала частка не зникає в округленні', () => {
  assert.equal(share(0, 10), '0 %');
  assert.equal(share(1, 3), '33,33 %');
  assert.equal(share(1, 1e6), 'менше 0,01 %');
  assert.equal(share(0, 0), '—');
  // Частки справ — до цілого відсотка: з точної частки однієї справи видно, скільки їх усього.
  assert.equal(share(1, 3, 0), '33 %');
  assert.equal(share(1, 400, 0), 'менше 1 %');
});

test('підсумок для людини — лише частки: жодного числа без «%»', () => {
  const finding = (tool, place = null) => ({ tool, what: 'зміна', place });
  const cases = [
    { id: 'a', findings: [finding('check_amendments', 'self'), finding('check_references', 'fix')], lost: [], explained: [], conflicts: [], stray: [], cleanEntries: 3, same: { amendments: true, references: true, effects: true } },
    { id: 'b', findings: [finding('check_amendment_effects')], lost: [finding('check_amendment_effects')], explained: [], conflicts: [{ what: 'зміна', note: 'x' }], stray: [], cleanEntries: 1, same: { amendments: true, references: false, effects: true } },
    { id: 'c', error: 'збій' },
  ];
  const t = summarize(cases);
  assert.equal(t.cases, 3);
  assert.equal(t.failed, 1);
  assert.equal(t.findings, 3);
  assert.equal(t.lost, 1);
  assert.equal(t.conflicts, 1);
  assert.equal(t.cleanEntries, 4);
  assert.equal(t.dataDiff, 1);
  const text = publicText(t);
  assert.match(text, /немає у звіті check_project: 33,33 %/u);
  assert.match(text, /check_amendment_effects 100 %/u);
  assert.match(text, /всупереч окремому інструменту: 25 %/u);
  // Розміри корпусу публічно не наводимо: кожне число в тексті — частка.
  assert.deepEqual(text.match(/(?<![\d,])\d+(?:,\d+)?(?![\d,]| ?%)/gu) || [], []);
});

test('рядки змін, яких розбір не показав (задача 130): є і в check_amendments, і в звіті — по одному разу, без суперечностей', async () => {
  // Рядки 5 і 7 — зміни без номера після нової редакції в лапках; 8 — «визнати таким, що втратив чинність»; 9 — «вилучити».
  const text = [
    `Внести до ${ORDER}, такі зміни:`,
    '1) пункт 7 викласти в такій редакції:',
    '«7. Реєстр ведеться державною мовою.',
    'Дані Реєстру відкриті.»;',
    'пункт 5 викласти в такій редакції:',
    '«5. Користувачі Реєстру — усі охочі.»;',
    'пункт 9 виключити;',
    '2) визнати пункт 10 таким, що втратив чинність;',
    '3) вилучити пункт 11.',
  ].join('\n');
  const unparsed = [5, 7, 8, 9];
  const { v, s, same } = await checkCase({ ...world(), client: portal, text, date: null });
  assert.deepEqual(same, { amendments: true, references: true, effects: true });
  assert.deepEqual(s.amendments.unrecognized.map((x) => x.line), unparsed);
  // Наслідки змін: посилань на ці елементи сервер не шукав — і каже про це.
  assert.deepEqual(s.effects.unverified.map((x) => x.line).filter((l) => unparsed.includes(l)), unparsed);
  for (const line of unparsed) {
    const said = v.self.filter((x) => x.lines.includes(line) && ['unrecognized', 'unsupported', 'annexed', 'missed'].includes(x.kind));
    assert.equal(said.length, 1, `рядок ${line}: ${JSON.stringify(v.self.map((x) => [x.kind, x.title, x.lines]))}`);
  }
  assert.equal(v.counts.missed, 0, 'той самий рядок — не ще раз як «схожий на зміну»');
  assert.ok(!v.self.some((x) => x.title === 'Перевірка в цілому'), 'нових полів, яких звіт не знає, немає');
  const r = projectLosses(v, s);
  assert.deepEqual(r.lost, []);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.stray, []);
});
