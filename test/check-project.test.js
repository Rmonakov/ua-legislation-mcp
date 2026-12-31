// check_project (задача 102): увесь проєкт одним викликом — що виправити, що перевірити самостійно, що без зауважень.
// Без мережі. Проєкти, акти 9101…9106 і їхні тексти вигадані; Порядок № 376 і закон № 2939-VI — з імітації порталу (fake-rada.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../src/index-store.js';
import { checkAmendments, reportView as amendmentsView } from '../src/check-amendments.js';
import { checkReferences, reportView as referencesView } from '../src/check-references.js';
import { checkAmendmentEffects, effectsView, relativeHits } from '../src/amendment-effects.js';
import { parseInstructions } from '../src/amendments.js';
import { REPORT_FIELDS, checkProject, projectText, projectView, similarPhrase } from '../src/check-project.js';
import { parseLinks } from '../src/links.js';
import { missedChanges } from '../src/missed-changes.js';
import { RadaError } from '../src/rada-client.js';
import { locate, parseStructure } from '../src/structure.js';
import { DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };

// ─── Вигадана база ─────────────────────────────────────────────────────────

const ORDER = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 1 березня 2023 р. № 9101',
  'Про затвердження Порядку ведення реєстру зразків',
  'Кабінет Міністрів України постановляє:',
  '1. Затвердити Порядок ведення реєстру зразків, що додається.',
  "Прем'єр-міністр України ТЕСТ",
  'ЗАТВЕРДЖЕНО',
  'постановою Кабінету Міністрів України',
  'від 1 березня 2023 р. № 9101',
  'ПОРЯДОК',
  'ведення реєстру зразків',
  '1. Цей Порядок визначає тестові правила ведення реєстру зразків.',
  '2. Реєстр веде тестовий орган.',
  '3. Зразки вносяться до реєстру за заявою заявника.',
  '4. Заява розглядається безоплатно.',
  "5. Зразок вноситься до реєстру протягом п'яти робочих днів.",
  '6. Строк, визначений пунктом 5 цього Порядку, може бути продовжено.',
  '7. Відомості реєстру відкриті.',
  '8. Форму заяви затверджує тестовий орган.',
  '9. Заява подається особисто.',
  '10. Реєстр ведеться в електронній формі.',
  '11. Відомості оновлюються щодня.',
  '12. Зразок виключається з реєстру за рішенням тестового органу.',
];
const METHOD = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 12 березня 2024 р. № 9102', 'Про затвердження Методики оцінювання зразків',
  'Кабінет Міністрів України постановляє:', '1. Затвердити Методику оцінювання зразків, що додається.', "Прем'єр-міністр України ТЕСТ",
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 12 березня 2024 р. № 9102', 'МЕТОДИКА', 'оцінювання зразків',
  '1. Ця Методика визначає тестові правила оцінювання.',
  '2. Оцінювання завершується у строк, визначений пунктом 5 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101.',
  '3. Результат оцінювання оприлюднюється.',
];
const FORM = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 2 лютого 2025 р. № 9103', 'Про затвердження форми заяви про внесення зразка',
  '1. Затвердити форму заяви, передбачену пунктом 8 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101.',
  '2. Ця постанова набирає чинності з дня її опублікування.',
];
const LAW = [
  'ЗАКОН УКРАЇНИ', 'Про облік зразків', 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
  'Стаття 1. Облік', '1. Облік зразків ведеться у порядку, визначеному законом.',
  'Стаття 2. Заявник', '1. Заявником є особа, яка подала заяву про облік зразка.', '2. Заявник відповідає за достовірність поданих відомостей.',
  'Стаття 3. Відомості', '1. Відомості про зразки є відкритими.',
  'Стаття 4. Відповідальність', '1. Порушення правил обліку зразків тягне відповідальність за законом.',
  'Стаття 5. Прикінцеві положення', '1. Цей Закон набирає чинності з дня його опублікування.',
];
const OLD_LAW = ['ЗАКОН УКРАЇНИ', 'Про тимчасовий облік зразків', 'Стаття 1. Облік', '1. Тимчасовий облік зразків ведеться протягом року.'];
// Порядок, що його «через рік» змінює вже ухвалена редакція: іншим буде пункт 2.
const RULES = (second) => [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 3 квітня 2022 р. № 9106', 'Про затвердження Правил зберігання зразків',
  '1. Затвердити Правила зберігання зразків, що додаються.', "Прем'єр-міністр України ТЕСТ",
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 3 квітня 2022 р. № 9106', 'ПРАВИЛА', 'зберігання зразків',
  '1. Ці Правила визначають умови зберігання зразків.', second, '3. Доступ до сховища обмежено.',
];

const ACTS = [
  { dokid: 201, nreg: '9101-2023-п', title: 'Про затвердження Порядку ведення реєстру зразків', date: '20230301', num: '9101', editions: { 20250605: ORDER }, links: '1000##6:2#' },
  { dokid: 202, nreg: '9102-2024-п', title: 'Про затвердження Методики оцінювання зразків', date: '20240312', num: '9102', editions: { 20260312: METHOD } },
  { dokid: 203, nreg: '9103-2025-п', title: 'Про затвердження форми заяви про внесення зразка', date: '20250202', num: '9103', editions: { 20250202: FORM } },
  { dokid: 204, nreg: '9104-20', title: 'Про тимчасовий облік зразків', date: '20200101', num: '9104-IX', status: 1, law: true, editions: { 20210101: OLD_LAW } },
  { dokid: 205, nreg: '9105-20', title: 'Про облік зразків', date: '20200505', num: '9105-IX', law: true, editions: { 20250101: LAW } },
  {
    dokid: 206, nreg: '9106-2022-п', title: 'Про затвердження Правил зберігання зразків', date: '20220403', num: '9106', current: '20240101', links: '1000##6:0#',
    editions: { 20240101: RULES('2. Зразки зберігаються у тестовому сховищі.'), 30000101: RULES('2. Зразки зберігаються в державному сховищі.') },
  },
];

/** Перелік документів, картки, тексти й зв'язки — у форматі порталу. */
function world(acts, linkRows = []) {
  const last = (a) => a.current || Object.keys(a.editions).at(-1);
  const docTxt = acts.map((a) => [a.dokid, a.nreg, a.title, a.status ?? 5, a.law ? '1' : '2', `${a.law ? 1 : 2}:${a.date}:${a.num}`, '', '0', last(a)].join('\t')).join('\r\n');
  const cards = Object.fromEntries(acts.map((a) => [a.nreg, {
    nreg: a.nreg, nazva: a.title, status: a.status ?? 5, orgdat: Number(a.date), orgnum: a.num, poddat: Number(last(a)), types: a.law ? '1' : '2', org: a.law ? 1 : 2,
    dokid: a.dokid, eds: Object.keys(a.editions).map((d) => ({ datred: Number(d) })), ...(a.links ? { links: a.links } : {}),
  }]));
  const texts = Object.fromEntries(acts.flatMap((a) => Object.entries(a.editions).map(([d, t]) => [`${a.nreg}@${d}`, t.join('\n')])));
  return { docTxt, cards, texts, links: { table: parseLinks(Buffer.from(['from,to,typ,vid', ...linkRows].join('\n'))) } };
}
const SAMPLES = world(ACTS, ['202,201,p,6', '203,201,p,6']);
const REGISTER = {
  docTxt: DOC_TXT,
  cards: Object.fromEntries(Object.entries(EXTRA_ACTS).map(([n, a]) => [n, a.card])),
  texts: Object.fromEntries(Object.entries(EXTRA_ACTS).flatMap(([n, a]) => Object.entries(a.texts).map(([ed, t]) => [`${n}@${ed}`, t]))),
  links: { table: parseLinks(Buffer.from('from,to,typ,vid\n')) },
};

function indexOf(w) {
  if (!w.index) {
    w.index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-prj-')), indexMaxAgeMs: 7 * 86400000 });
    w.index._load(encodeCp1251(w.docTxt));
  }
  return w.index;
}

/** Імітація клієнта порталу: кеш, пауза між запитами за власним годинником, відмова на запит fail(key, номер). */
function portal(w, { paceMs = 0, fail = null } = {}) {
  const clock = { t: 0 };
  const got = new Set();
  const requests = [];
  const take = (key, value) => {
    if (got.has(key)) return value;
    requests.push(key);
    clock.t += paceMs;
    const err = fail?.(key, requests.length);
    if (err) throw err;
    if (!value) throw new RadaError('not_found', `Документ «${key}» не знайдено в базі.`);
    got.add(key);
    return value;
  };
  return {
    clock, requests,
    estimateWaitMs: (n = 1) => n * paceMs,
    peekCard: (n) => (got.has(`картка ${n}`) ? w.cards[n] : null),
    hasText: (n, ed) => got.has(`текст ${n}@${ed}`),
    getCard: async (n) => take(`картка ${n}`, w.cards[n]),
    getText: async (n, ed) => ({ text: take(`текст ${n}@${ed}`, w.texts[`${n}@${ed}`]), edition: ed }),
  };
}

/** Портал не відповідає: усі картки — зі збережених копій (позначка savedCopy, як її ставить RadaClient). */
function savedPortal(w) {
  const base = portal(w);
  const at = Date.UTC(2026, 11, 22, 10);
  return { ...base, getCard: async (n) => ({ ...(await base.getCard(n)), savedCopy: { savedAt: at, indexDate: at, feedDate: at, noIndex: false } }) };
}

const common = (w, client) => ({ client, index: indexOf(w), dicts: DICTS, now: () => client.clock.t });
async function check(w, text, { table = null, date = null, client = portal(w), linksState = 'ready', budgetMs = 40000 } = {}) {
  const v = projectView(await checkProject({ ...common(w, client), text, table, date, links: w.links, linksState, budgetMs }));
  return { v, t: projectText(v), client };
}
const head = (t) => t.split('\n').find((l) => l.startsWith('**Перевірка проєкту'));
const section = (t, name) => (t.split(`### ${name}`)[1] || '').split('\n### ')[0];

// ─── 1. Погоджена форма ────────────────────────────────────────────────────

const REGISTER_PROJECT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'Про внесення змін до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним',
  'Відповідно до статті 99 Закону України «Про доступ до публічної інформації» Кабінет Міністрів України постановляє:',
  'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, такі зміни:',
  '1) у пункті 3 слова «методологічні принципи» замінити словами «методичні засади»;',
  '2) абзац другий пункту 6 виключити;',
  '3) пункт 7 викласти в такій редакції:',
  '«7. Реєстр ведеться державною мовою.»;',
  '4) у пункті 10 слова «скріплена печаткою органу» замінити словами «підписана керівником органу»;',
  '5) доповнити пунктом 18 такого змісту:',
  '«18. Доступ до Реєстру є безоплатним.»;',
  '6) у тексті Порядку слово «Мін’юст» в усіх відмінках замінити словом «Міністерство юстиції» у відповідному відмінку.',
].join('\n');
const POINT_10 = (words, tail = 'МЗС') =>
  `10. Для включення до Реєстру нормативно-правові акти подаються Мін'юсту через систему електронної взаємодії органів виконавчої влади або у паперовій формі. Копія нормативно-правового акта повинна бути підписана відповідальною особою та ${words}, що його видав, копія міжнародного договору України - ${tail}.`;
const REGISTER_HEAD = [
  'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта',
  'Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затверджений постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376',
];
const REGISTER_TABLE = [...REGISTER_HEAD, `${POINT_10('скріплена печаткою органу')}\t${POINT_10('підписана керівником органу')}`].join('\n');

test('погоджена форма: підсумок першим, найважливіше спершу, три розділи й тексти, за якими перевірено', async () => {
  const { v, t } = await check(REGISTER, REGISTER_PROJECT, { table: REGISTER_TABLE });
  const lines = t.split('\n');
  assert.equal(lines[0], '**Перевірка проєкту: виправити — 5, перевірити самостійно — 2, без зауважень — 1 зміна з 6**');
  assert.deepEqual(lines.filter((l) => l.startsWith('### ')), ['### Виправити', '### Перевірити самостійно — сервер цього не зміг', '### Без зауважень', '### За якими текстами перевірено']);
  assert.ok(lines.includes('| | Де в проєкті | Що не так | Що зробити |'));
  const rows = lines.filter((l) => /^\| \d/.test(l)).map((l) => l.split('|').slice(1, -1).map((x) => x.trim()));
  assert.deepEqual(rows, [
    ['1', 'підпункт 2, рядок 7 (абзац другий пункту 6 — виключити)',
      'На цей абзац посилається пункт 8 того самого Порядку: «Органи державної влади, зазначені в абзаці другому пункту 6 цього Порядку…». Після виключення посилання веде в нікуди',
      'Змінити й пункт 8 або не виключати абзацу'],
    ['2', 'підпункт 3, рядок 8 (пункт 7 — викласти)', 'Пункту 7 в чинному Порядку немає: після пункту 6 іде пункт 8. Посилань на цей пункт сервер теж не перевіряв', 'Уточнити номер або доповнити новим пунктом'],
    ['3', 'підпункт 4, рядок 10 (пункт 10 — замінити слова) і рядок 3 таблиці',
      'Слів «скріплена печаткою органу» у пункті 10 немає. Офіційно: «**засвідчена** печаткою органу». У таблиці та сама помилка', 'Виправити слово в проєкті й таблиці'],
    ['4', 'підпункт 5, рядок 11 (доповнити пунктом 18)', 'Пункт 18 уже є', 'Дати інший номер або викласти пункт 18 в новій редакції'],
    ['5', 'вступ, рядок 4: «статті 99 Закону України „Про доступ до публічної інформації“»', 'Такої статті немає: остання — 24', 'Виправити підставу'],
  ]);
  const self = section(t, 'Перевірити самостійно').split('\n').filter((l) => l.startsWith('- '));
  assert.equal(self.length, 2);
  assert.match(self[0], /^- \*\*Підпункт 6, рядок 13\*\* \(«.*Мін’юст.*»\): заміни в усіх відмінках .*сервер не перевіряє\.$/);
  assert.match(self[1], /^- \*\*Посилання з інших актів\*\* на абзац другий пункту 6: .*перелік може бути неповним.*\. Висновку «ніхто не посилається» робити не можна\.$/);
  const clean = section(t, 'Без зауважень').split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(clean, [
    '- Підпункт 1, рядок 6 (пункт 3 — замінити слова): слова є в чинному тексті рівно один раз.',
    '- Обидва згадані акти чинні, наведені назви й реквізити правильні.',
  ]);
  const sources = section(t, 'За якими текстами перевірено');
  assert.ok(sources.includes('- Порядок, затверджений постановою № 376, — редакція від 11.10.2025: https://zakon.rada.gov.ua/laws/show/376-2001-п/ed20251011'));
  assert.ok(sources.includes('- Закон «Про доступ до публічної інформації» — редакція від 08.08.2025: https://zakon.rada.gov.ua/laws/show/2939-17/ed20250808'));
  assert.match(sources, /Отримано текст: 13 рядків, від «КАБІНЕТ МІНІСТРІВ УКРАЇНИ» до «.*відмінку\.?». Якщо це не весь проєкт, решту не перевірено\./);
  assert.ok(sources.includes('\nЗміст змін і правильність формулювань сервер не оцінює: це рішення людини.\n'));
  assert.match(lines.at(-1), /^\*Можна попросити: .*«склади порівняльну таблицю».*\*$/);
  // Жодних службових позначень: кодів, номерів змін, назв інструментів.
  assert.doesNotMatch(t, /att_|point_|no_words|no_element|зміна № \d|check_|get_act/);
  // У даних — готовий текст і ті самі лічильники.
  assert.deepEqual([v.counts.fix, v.counts.self, v.counts.clean, v.counts.total], [5, 2, 1, 6]);
  assert.deepEqual([v.fix[2].changes, v.fix[2].tableLines], [[4], [3]]);
});

// ─── 2. Збіг з окремими інструментами ──────────────────────────────────────

const ORDER_ACT = 'Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101';
const ORDER_HEAD = `Внести до ${ORDER_ACT}, такі зміни:`;
const RULES_HEAD = 'Внести до Правил зберігання зразків, затверджених постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9106, такі зміни:';
const TABLE_HEAD = ['Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта', 'Порядок ведення реєстру зразків, затверджений постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101'];

const MIXED = [
  'Відповідно до статті 3 Закону України «Про тимчасовий облік зразків» та частини другої статті 2 Закону України «Про облік зразків» Кабінет Міністрів України постановляє:',
  `1. ${ORDER_HEAD}`,
  '1) пункт 5 виключити;',
  '2) пункт 8 викласти в такій редакції:',
  '«8. Форму заяви розміщує на своєму вебсайті тестовий орган.»;',
  '3) у пункті 3 слова «за заявою» замінити словами «за електронною заявою»;',
  '4) пункт 12 виключити;',
  '5) пункт 2 переставити;',
  '6) у пункті 11 слово «щодня» виключити;',
  `2. ${RULES_HEAD}`,
  '1) у пункті 2 слово «тестовому» замінити словом «основному»;',
  '2) у пункті 3 слово «обмежено» замінити словом «закрито».',
  '3. Статтею 4 Закону України «Про облік зразків» визначено, що «Порушення правил обліку зразків не тягне відповідальності за законом».',
  '4. Врахувати Регламент (ЄС) 2016/679 та постанову Кабінету Міністрів України від 7 липня 2021 р. № 9199.',
].join('\n');
const MIXED_TABLE = [
  ...TABLE_HEAD,
  '4. Заява розглядається платно.\t4. Заява розглядається безоплатно.',
  '7. Відомості реєстру відкриті.\t7. Відомості реєстру відкриті.',
  'Зовсім сторонній текст про погоду та врожай яблук.\t…',
].join('\n');

/** Окремі інструменти на тому самому тексті. */
async function separately(w, text, table = null) {
  const client = portal(w);
  const c = common(w, client);
  const rep = await checkAmendments({ ...c, text, table });
  return {
    amendments: amendmentsView(rep),
    references: referencesView(await checkReferences({ ...c, text })),
    effects: effectsView(await checkAmendmentEffects({ ...c, text, links: w.links, linksState: 'ready' })),
    notApplied: (rep.table?.blocks || []).flatMap((b) => (b.result?.items || []).filter((x) => x.status === 'not_applied').map((x) => x.line)),
  };
}

for (const [name, w, text, table] of [
  ['приклад із реєстром', REGISTER, REGISTER_PROJECT, REGISTER_TABLE],
  ['два акти, посилання й цитата', SAMPLES, MIXED, MIXED_TABLE],
  ['застереження: лічба абзаців, форми слів, зупинена дія, відносне посилання', () => CAVEATS, () => WITH_CAVEATS, null],
  ['лише посилання', SAMPLES, 'Статтею 9 Закону України «Про облік зразків» та пунктом 4 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101, передбачено облік.', null],
]) {
  test(`збіг з окремими інструментами: ${name}`, async () => {
    const [base, project] = [w, text].map((x) => (typeof x === 'function' ? x() : x));
    const { v, t } = await check(base, project, { table });
    const s = await separately(base, project, table);
    // Подробиці — ті самі дані, що дають окремі інструменти.
    assert.deepEqual(v.amendments, s.amendments);
    assert.deepEqual(v.references, s.references);
    assert.deepEqual(v.effects, s.effects);

    const noted = [...v.fix, ...v.self];
    const inNotes = new Set(noted.flatMap((x) => x.changes));
    const all = [...s.amendments.items, ...s.amendments.unrecognized];
    assert.equal(all.length, v.counts.total);
    for (const it of all) {
      const hits = s.effects.acts.flatMap((a) => a.targets).filter((x) => x.instruction === it.n && x.hits.length);
      assert.ok(inNotes.has(it.n) !== v.clean.changes.includes(it.n), `зміна ${it.n} — або в зауваженнях, або без них`);
      if (it.status !== 'ok' || it.problems.length || it.future.length || hits.length || s.effects.unverified.some((u) => u.instruction === it.n)) {
        assert.ok(!v.clean.changes.includes(it.n), `зміна ${it.n} має зауваження окремого інструмента`);
      }
    }
    // Посилання: кожна згадка із зауваженням, нерозпізнана згадка, акт ЄС і негаразд із цитатою — на своєму рядку у звіті.
    const lines = new Set(noted.flatMap((x) => x.lines));
    const bad = [
      ...s.references.items.filter((x) => x.issues.length).flatMap((x) => x.lines), ...s.references.unresolved.map((x) => x.line), ...s.references.euActs.map((x) => x.line),
      ...s.references.quotes.filter((q) => q.status !== 'exact').map((q) => q.line),
    ];
    for (const l of bad) assert.ok(lines.has(l), `рядок ${l} — зауваження до посилання`);
    // Застереження до знайденого елемента («є (перевірте лічбу …)», «є (примітка бази …)») — теж зауваження, а не «статті й пункти є».
    for (const x of s.references.items.filter((y) => /: є \(/u.test(y.elements))) {
      for (const l of x.lines) assert.ok(noted.some((y) => ['recount', 'suspended'].includes(y.kind) && y.lines.includes(l)), `рядок ${l} — застереження до елемента`);
    }
    const sm = s.references.summary.elements;
    const said = Number(t.match(/статті й пункти в текстах актів є \((\d+)\)/u)?.[1] || 0);
    assert.ok(said <= sm.total - sm.missing - sm.unchecked - Math.max(sm.recount, sm.suspended), `«є» — ${said} з ${sm.total}`);
    // Наслідки: кожен акт, що посилається, названо.
    for (const h of s.effects.acts.flatMap((a) => a.targets).flatMap((x) => x.hits)) assert.ok(noted.some((x) => x.acts.includes(h.nreg)), h.nreg);
    // Таблиця: кожен рядок із розбіжністю.
    const tableLines = new Set(noted.flatMap((x) => x.tableLines));
    for (const l of [...(s.amendments.table?.blocks || []).flatMap((b) => b.items.map((x) => x.line)), ...s.notApplied]) assert.ok(tableLines.has(l), `рядок ${l} таблиці`);
    assert.ok(!t.includes('undefined') && !t.includes('NaN') && !t.includes('[object'), t);
  });
}

test('два акти: наслідки в інших актах, майбутня редакція, втрата чинності, цитата, таблиця — кожне у своєму розділі', async () => {
  const { v, t } = await check(SAMPLES, MIXED, { table: MIXED_TABLE });
  const fix = section(t, 'Виправити');
  const self = section(t, 'Перевірити самостійно');
  // Пункт 5 виключають — на нього посилаються і сам Порядок, і Методика; спершу — той самий акт. Один рядок на зміну.
  const p5 = v.fix.find((x) => x.changes.includes(1));
  assert.match(p5.wrong, /^На цей пункт посилаються: пункт 6 того самого Порядку: «.*»; пункт 2 постанови № 9102: «.*»\. Після виключення посилання ведуть в нікуди/);
  assert.equal(v.fix.filter((x) => x.changes.includes(1)).length, 1);
  // Нова редакція пункту, на який посилаються, — не помилка, але людина має глянути.
  assert.match(self, /Підпункт 2, рядок 4 \(пункт 8 — викласти\)\*\*: на цей пункт посилається пункт 1 постанови № 9103/);
  // Слово зміниться в уже ухваленій майбутній редакції.
  assert.match(self, /Майбутня редакція.*змінюється — пункт 2 \(підпункт 1, рядок 11\)/);
  assert.match(self, /Підпункт 5, рядок 8\*\* \(«пункт 2 переставити»\): сервер не зрозумів, яку зміну вносять/);
  assert.match(self, /Регламент \(ЄС\) 2016\/679/);
  assert.match(self, /від 7 липня 2021 р\. № 9199/);
  assert.match(fix, /Акт втратив чинність/);
  assert.match(fix, /Порушення правил обліку/);
  assert.match(fix, /рядок 3 таблиці \(ліва колонка\) \| У таблиці: «.*\*\*платно\*\*.*»\. Офіційно: «.*\*\*безоплатно\*\*/);
  assert.match(self, /рядок 5 \(ліва колонка\) — «Зовсім сторонній текст про погоду та врожай яблук\.»/);
  // Без зауважень — лише те, що перевірено до кінця: пункт 12 (переглянуто всі акти), слова в пунктах 3, 11 і в Правилах.
  assert.deepEqual(v.clean.changes, [3, 4, 6, 8]);
  assert.match(section(t, 'Без зауважень'), /Підпункт 4, рядок 7 \(пункт 12 — виключити\): такий елемент у чинному тексті є; посилань на нього з назвою акта й номером не знайдено ні в самому акті, ні в 2 переглянутих актах\. Записаних інакше .* сервер міг не помітити/);
});

// ─── 3. Час, повторні виклики, ліміт порталу, помилка ──────────────────────

test('час: увесь виклик — в одному ліміті, повторні виклики доходять до повної перевірки', async () => {
  const full = await check(SAMPLES, MIXED, { table: MIXED_TABLE });
  const client = portal(SAMPLES, { paceMs: 6000 });
  let last;
  let calls = 0;
  for (; calls < 30; calls++) {
    const before = client.requests.length;
    const from = client.clock.t;
    last = await check(SAMPLES, MIXED, { table: MIXED_TABLE, client, budgetMs: 10000 });
    const made = client.requests.length - before;
    // Понад ліміт може вийти лише один акт (картка й текст) на весь виклик, а не по одному на кожну перевірку.
    assert.ok(made <= 2 && client.clock.t - from <= 12000, `виклик ${calls + 1}: запитів ${made}`);
    if (!last.v.incomplete.length) break;
    assert.ok(made >= 1, `виклик ${calls + 1} не отримав нічого нового`);
    assert.match(last.t, /^Перевірку не завершено: перевірено \d+ з \d+ акт|^Перевірку не завершено: не всі редакції переглянуто/);
    assert.match(last.t.split('\n')[0], /повторіть перевірку з тим самим текстом/);
    assert.doesNotMatch(section(last.t, 'Без зауважень'), /Порівняльна таблиця: усі/);
  }
  assert.ok(calls >= 3 && calls < 30, `викликів: ${calls + 1}`);
  assert.equal(last.t, full.t);
});

test('час: поки акт не отримано, його зміни — у «Перевірити самостійно», а «посилань не знайдено» не пишемо', async () => {
  const text = [ORDER_HEAD, '1) пункт 12 виключити;', '2) у пункті 3 слова «за заявою» замінити словами «за електронною заявою».'].join('\n');
  const client = portal(SAMPLES, { paceMs: 6000 });
  const first = await check(SAMPLES, text, { client, budgetMs: 10000 });
  assert.match(first.t, /^Перевірку не завершено: перевірено 1 з 3 актів/);
  // Змінюваний акт уже є, пов'язаних ще не переглянуто: виключення пункту — не «без зауважень».
  assert.deepEqual(first.v.clean.changes, [2]);
  assert.match(section(first.t, 'Перевірити самостійно'), /Посилання з інших актів\*\* на пункт 12: .*переглянуто 0 з 2 актів; не встигли — 2, повторіть перевірку\)\. Висновку «ніхто не посилається» робити не можна/);
  assert.doesNotMatch(first.t, /посилань на нього .*не знайдено/);
  let last = first;
  for (let k = 0; k < 5 && last.v.incomplete.length; k++) last = await check(SAMPLES, text, { client, budgetMs: 10000 });
  assert.equal(last.t.split('\n')[0], '**Перевірка проєкту: зауважень у сервера немає; без зауважень — 2 зміни з 2**');
  assert.match(last.t, /посилань на нього з назвою акта й номером не знайдено ні в самому акті, ні в 2 переглянутих актах/);
});

test('ліміт порталу в одній перевірці: решта — лише з кешу, без нових запитів; сказано, коли повторити', async () => {
  const limit = () => new RadaError('daily_limit', 'Досягнуто добового ліміту запитів до порталу.');
  const text = [MIXED, 'Статтею 1 Закону України «Про облік зразків» передбачено облік.'].join('\n');
  const client = portal(SAMPLES, { fail: (key, n) => (n > 3 ? limit() : null) });
  const { v, t } = await check(SAMPLES, text, { client });
  assert.equal(client.requests.length, 4, 'після відмови порталу — жодного нового запиту');
  assert.match(t, /^Перевірку не завершено: перевірено \d+ з \d+ акт[^\n]*вичерпано ліміт запитів до порталу Ради; повторіть перевірку завтра\.\n\n\*\*Перевірка проєкту/);
  assert.match(section(t, 'Перевірити самостійно'), /Не перевірено\*\*: зміни \(рядки 11, 12\D.*постанова № 9106.*повторіть перевірку завтра/);
  assert.ok(!v.clean.changes.includes(7) && !v.clean.changes.includes(8));
});

test('відмова порталу 429 на пов’язаному акті: «портал не віддав», а не «ліміт порталу»', async () => {
  const refused = () => Object.assign(new RadaError('rate_limited', 'Портал Ради тимчасово не віддає текстів актів (HTTP 429).', 429), { pause: { texts: true, named: false } });
  const client = portal(SAMPLES, { fail: (key) => (/^текст 910[23]-/.test(key) ? refused() : null) });
  const { t } = await check(SAMPLES, [ORDER_HEAD, '1) пункт 5 виключити;', '2) пункт 8 виключити.'].join('\n'), { client });
  assert.match(t, /портал не віддав — \d/);
  assert.doesNotMatch(t, /ліміт порталу/);
});

test('помилка одного акта: решту перевірено, а про цей акт сказано першим рядком', async () => {
  const client = portal(SAMPLES, { fail: (key) => (key.startsWith('текст 9106-2022-п') ? new RadaError('network', 'Не вдалося з’єднатися з порталом.') : null) });
  const { v, t } = await check(SAMPLES, MIXED, { client });
  assert.match(t, /^Перевірку не завершено: не вдалося отримати: постанова № 9106/);
  assert.match(section(t, 'Перевірити самостійно'), /Не перевірено\*\*: зміни \(рядки 11, 12\)[^\n]*портал Ради не відповів/);
  assert.ok(v.clean.changes.includes(3), 'зміни до іншого акта перевірено');
  assert.ok(!v.clean.changes.some((n) => n > 6));
});

test('положення з посиланням проєкт теж змінює — не «посилання веде в нікуди», а «перевірте, чи враховано»', async () => {
  const text = [ORDER_HEAD, '1) пункт 8 виключити;', '2) у пункті 12 слово «тестового» замінити словом «уповноваженого»;', '3) пункт 5 виключити;', '4) пункт 6 виключити.'].join('\n');
  const w = world(ACTS.filter((a) => a.dokid === 201).map((a) => ({ ...a, links: '1000##6:0#' })));
  const { v, t } = await check(w, text);
  assert.ok(!v.fix.length, t);
  const p5 = v.self.find((x) => x.changes.includes(3));
  assert.match(p5.text, /^на цей пункт посилається пункт 6 того самого Порядку: «.*» \(це положення проєкт теж змінює — рядок 5\)\. Перевірте, чи ця зміна прибирає посилання/);
  assert.deepEqual(v.clean.changes, [2], t);
});

// ─── 4. Без дублів ─────────────────────────────────────────────────────────

test('без дублів: елемент, якого немає, — один рядок, а не «зміна» і «посилання»', async () => {
  const text = ['1. У статті 9 Закону України «Про облік зразків»:', '1) частину першу виключити.', '2. У пункті 20 ' + ORDER_ACT + ', слова «за заявою» виключити.'].join('\n');
  const { v, t } = await check(SAMPLES, text);
  assert.equal(v.fix.length, 2, t);
  assert.deepEqual(v.fix.map((x) => x.changes.length), [1, 1]);
  assert.match(t, /Пункту 20 в чинному Порядку немає: останній — 12/);
});

test('новий елемент: посилання на статтю, яку проєкт сам додає, — не помилка', async () => {
  const text = [
    '1. У Законі України «Про облік зразків»:',
    '1) доповнити статтею 5¹ такого змісту:',
    '«Стаття 5¹. Строк обліку',
    '1. Облік ведеться протягом року.».',
    '2. Строк обліку визначається статтею 5¹ Закону України «Про облік зразків».',
    '3. Строк зберігання визначається статтею 6 Закону України «Про облік зразків».',
  ].join('\n');
  const { v, t } = await check(SAMPLES, text);
  assert.equal(v.fix.length, 1, t);
  assert.match(v.fix[0].where, /рядок 6: «статтею 6 Закону/);
  assert.match(v.fix[0].wrong, /^Такої статті немає: остання — 5$/);
  assert.match(section(t, 'Без зауважень'), /Посилання на нові елементи, які додає сам проєкт: стаття 5¹ \(рядок 5\)/);
});

test('таблиця повторює помилку зміни — один рядок; має ще іншу розбіжність — окремий', async () => {
  const again = await check(REGISTER, REGISTER_PROJECT, { table: [...REGISTER_HEAD, `${POINT_10('скріплена печаткою органу', 'МВС')}\t…`].join('\n') });
  assert.equal(again.v.counts.fix, 6);
  assert.doesNotMatch(again.t, /та сама помилка/);
  assert.match(section(again.t, 'Виправити'), /\| 6 \| рядок 3 таблиці \(ліва колонка\) \|/);
});

test('схожа фраза в офіційному тексті — лише коли сумніву немає', () => {
  const official = 'Копія повинна бути підписана особою та засвідчена печаткою органу, що її видав.';
  assert.equal(similarPhrase('скріплена печаткою органу', official)?.shown, '**засвідчена** печаткою органу');
  assert.equal(similarPhrase('печаткою установи', official), null, 'двох слів замало');
  assert.equal(similarPhrase('подається керівником протягом року', official), null, 'нічого схожого');
  assert.equal(similarPhrase('скріплена печаткою органу', `${official} Витяг має бути підтверджена печаткою органу.`), null, 'таких місць два');
});

// ─── 5. Окремі випадки ─────────────────────────────────────────────────────

test('текст без змін: третя частина підсумку — «змін не знайдено», таблиці й нових текстів не просимо', async () => {
  const { v, t } = await check(SAMPLES, 'Згідно з частиною другою статті 2 Закону України «Про облік зразків» заявник відповідає за відомості.');
  assert.equal(head(t), '**Перевірка проєкту: зауважень у сервера немає; змін до інших актів сервер не впізнав**');
  assert.equal(v.counts.total, 0);
  assert.match(t, /Згаданий акт чинний, наведені назва й реквізити правильні\./);
  assert.match(t, /Сервер також не звіряв: чи правильно переказано норми без лапок \(рядок 1\)\./);
  assert.doesNotMatch(t, /усе правильно|помилок немає|Порівняльної таблиці не передано/);
});

test('у тексті немає ні змін, ні актів — так і сказано, а не «зауважень немає»', async () => {
  const { t } = await check(SAMPLES, 'Просимо розглянути наш лист.');
  assert.match(head(t), /не впізнав у тексті ні змін до актів, ні посилань на акти — перевіряти не було чого/);
  assert.doesNotMatch(t, /зауважень у сервера немає/);
});

test('таблицю не передано — сказано наприкінці', async () => {
  const { t } = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.'].join('\n'));
  assert.match(t, /Порівняльної таблиці не передано\./);
});

test('розбіжностей у таблиці понад п’ять — перші п’ять і «ще N» з номерами рядків', async () => {
  const rows = [4, 6, 7, 8, 9, 10, 11].map((n) => {
    const line = ORDER.findLast((l) => l.startsWith(`${n}. `));
    return `${line.replace(/\p{L}+\.$/u, 'хибно.')}\t${line}`;
  });
  const { v, t } = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слова «за заявою» замінити словами «за електронною заявою».'].join('\n'), { table: [...TABLE_HEAD, ...rows].join('\n') });
  assert.equal(v.counts.fix, 6, t);
  assert.match(section(t, 'Виправити'), /\| 6 \| рядки 8, 9 таблиці \| Ще 2 розбіжності \(постанова № 9101\) \| Звірити ці рядки \|/);
  assert.equal(v.amendments.table.blocks[0].items.length, 7, 'у даних — усі');
});

test('таблиця з PDF (без колонок): розбіжності приблизні — у «Перевірити самостійно»', async () => {
  const title = 'Порядок ведення реєстру зразків, затверджений постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101';
  const project = [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.'].join('\n');
  const bad = await check(SAMPLES, project, { table: [title, "5. Зразок вноситься до реєстру протягом п'яти", 'календарних днів.', '7. Відомості реєстру відкриті.'].join('\n') });
  assert.equal(bad.v.amendments.table.blocks[0].noColumns, true);
  assert.equal(bad.v.amendments.table.blocks[0].items[0]?.status, 'differs', 'розбіжність є');
  assert.ok(!bad.v.fix.some((x) => x.tableLines.length), bad.t);
  assert.match(section(bad.t, 'Перевірити самостійно'), /Порівняльна таблиця\*\*: схоже, скопійована з PDF, тож звірка приблизна: збігаються 1 з 2 абзаців\. Не збігаються рядок 2 — у таблиці «.*\*\*календарних\*\* днів\.», офіційно «.*\*\*робочих\*\* днів\.»\. Для точної звірки вставте таблицю з Word/);
  // Усе збігається — теж не мовчимо: колонок не видно, тож звірка приблизна.
  const same = await check(SAMPLES, project, { table: [title, '4. Заява розглядається', 'безоплатно.', '7. Відомості реєстру відкриті.'].join('\n') });
  assert.match(section(same.t, 'Перевірити самостійно'), /Порівняльна таблиця\*\*.*звірка приблизна: збігаються 2 з 2 абзаців/);
  assert.doesNotMatch(section(same.t, 'Без зауважень'), /Порівняльна таблиця/);
});

test('таблиця, у якій під назвою акта немає положень, чи назви акта немає — сказано, що її не звірено', async () => {
  const project = [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.'].join('\n');
  for (const [table, said] of [[TABLE_HEAD.join('\n'), /звіряти не було чого/], ['Графа 1\tГрафа 2', /Порівняльна таблиця\*\*/]]) {
    const { v, t } = await check(SAMPLES, project, { table });
    assert.match(section(t, 'Перевірити самостійно'), said);
    assert.ok(v.tableGiven && !/Порівняльна таблиця: усі/.test(t), t);
  }
});

test('зміни окремим документом — «Перевірити самостійно», а не мовчання', async () => {
  const { v, t } = await check(SAMPLES, `1. Внести зміни до ${ORDER_ACT}, виклавши його в новій редакції, що додається.`);
  assert.equal(v.counts.clean, 0);
  assert.equal(v.counts.total, 1, t);
  assert.match(section(t, 'Перевірити самостійно'), /окремим документом/);
});

test('понад п’ять змін без зауважень — одним рядком; не розібрано кілька — окреме попередження', async () => {
  const words = [['2', 'тестовий'], ['3', 'заявника'], ['4', 'безоплатно'], ['7', 'відкриті'], ['9', 'особисто'], ['11', 'щодня']];
  const text = [
    ORDER_HEAD, ...words.map(([n, x], k) => `${k + 1}) у пункті ${n} слово «${x}» замінити словом «перевірено»;`),
    '7) пункт 1 переставити;', '8) пункт 12 переробити.',
  ].join('\n');
  const { v, t } = await check(SAMPLES, text);
  assert.equal(v.counts.clean, 6, t);
  assert.match(section(t, 'Без зауважень'), /^- 6 змін \(рядки 2–7\): потрібні елементи й слова в тексті акта є, номери узгоджено\.$/m);
  assert.match(t, /\n\nСервер не розібрав 2 зміни із 8 — їх перевіряє людина\.\n/);
});

test('«Сервер не розібрав N змін»: зміни, для яких у базі немає тексту документа чи акта, — не серед них, а окремим пунктом із причиною', async () => {
  // Типовий договір: у тексті постанови — лише гриф і назва, самого договору в базі немає.
  const w = world([...ACTS, {
    dokid: 211, nreg: '9111-2021-п', title: 'Про затвердження Типового договору обліку зразків', date: '20210404', num: '9111', links: '1000##6:0#',
    editions: {
      20210404: [
        'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 4 квітня 2021 р. № 9111', 'Про затвердження Типового договору обліку зразків', 'Кабінет Міністрів України постановляє:',
        '1. Затвердити Типовий договір обліку зразків, що додається.', 'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 4 квітня 2021 р. № 9111', 'ТИПОВИЙ ДОГОВІР', 'обліку зразків',
      ],
    },
  }]);
  const contract = ['2. У Типовому договорі обліку зразків, затвердженому постановою Кабінету Міністрів України від 4 квітня 2021 р. № 9111:', '1) пункт 5 виключити;', '2) пункт 7 виключити.'];
  const order = ['1) пункт 7 переставити;', '2) пункт 8 переробити;', '3) пункт 12 виключити.'];
  const { v, t } = await check(w, [`1. ${ORDER_HEAD}`, ...order, ...contract].join('\n'));
  assert.deepEqual([v.counts.total, v.counts.unparsed, v.counts.missed], [5, 2, 0], t);
  assert.match(t, /\n\nСервер не розібрав 2 зміни із 5 — їх перевіряє людина\.\n/);
  const item = v.self.find((x) => x.lines.includes(6));
  assert.deepEqual(item.lines, [6, 7], t);
  assert.match(item.text, /^текст документа «Типовому договорі обліку зразків» у базі Ради не наведено/u);
  // Не розібрано одну, а для двох немає тексту — «не розібрав 3 зміни» було б неправдою.
  const one = await check(w, [`1. ${ORDER_HEAD}`, order[0], ...contract].join('\n'));
  assert.deepEqual([one.v.counts.total, one.v.counts.unparsed], [3, 1], one.t);
  assert.doesNotMatch(one.t, /Сервер не розібрав/);
  // Самого акта на порталі немає — теж окремо, з причиною.
  const gone = await check(w, [`1. ${ORDER_HEAD}`, order[0], ...contract].join('\n'), { client: portal(w, { fail: (key) => (key.includes('9111') ? new RadaError('not_found', 'Документ не знайдено в базі.') : null) }) });
  assert.equal(gone.v.counts.unparsed, 1, gone.t);
  assert.match(section(gone.t, 'Перевірити самостійно'), /\*\*Не перевірено\*\*: зміни \(рядки 4, 5\).*№ 9111 — на порталі Ради немає/u);
});

test('портал відмовив: зміни до всіх актів без тексту — одним пунктом з однією причиною, і серед нерозібраних їх немає', async () => {
  const text = [
    `1. ${ORDER_HEAD}`, '1) пункт 5 виключити;', '2) пункт 7 переставити;',
    `2. ${RULES_HEAD}`, '1) пункт 1 виключити;', '2) пункт 3 переставити;',
    '3. Внести до Методики оцінювання зразків, затвердженої постановою Кабінету Міністрів України від 12 березня 2024 р. № 9102, такі зміни:', '1) пункт 3 виключити.',
  ].join('\n');
  for (const refusal of [
    new RadaError('daily_limit', 'Досягнуто добового ліміту запитів (100).'),
    new RadaError('key_quota', 'Вичерпано вашу добову квоту звернень до порталу Ради (5).'),
    Object.assign(new RadaError('http', 'Портал повернув 403 (доступ заборонено).'), { status: 403 }),
    new RadaError('rate_limited', 'Портал Ради тимчасово не віддає даних.'),
  ]) for (const from of [1, 2]) { // відмова на картці першого акта і на його тексті
    const { v, t } = await check(SAMPLES, text, { client: portal(SAMPLES, { fail: (key, n) => (n >= from ? refusal : null) }) });
    assert.deepEqual([v.counts.total, v.counts.unparsed, v.counts.self], [5, 0, 1], t);
    assert.equal(v.self[0].changes.length, 5, t);
    assert.match(section(t, 'Перевірити самостійно'), /\*\*Не перевірено\*\*: зміни \(рядки 2, 3, 5, 6, 8\)/u);
    assert.doesNotMatch(t, /Сервер не розібрав/);
  }
});

test('довгий перелік скорочено: решту пораховано й названо їхні рядки; нумерація після кількох виключень — одним пунктом', async () => {
  const text = [
    RULES_HEAD.replace(/Правил зберігання.*№ 9106/u, 'Методики оцінювання зразків, затвердженої постановою Кабінету Міністрів України від 12 березня 2024 р. № 9102'),
    '1) пункт 1 виключити;', '2) пункт 2 виключити;',
    ...[1, 2, 3, 4, 5, 6, 7].map((k) => `${k}. Врахувати постанову Кабінету Міністрів України від 7 липня 2021 р. № 920${k}.`),
  ].join('\n');
  const { v, t } = await check(SAMPLES, text);
  const self = section(t, 'Перевірити самостійно');
  assert.match(self, /Нумерація після виключення\*\*: номери наступних елементів не змінено: підпункт 1, рядок 2 \(пункт 1 — виключити\); підпункт 2, рядок 3 \(пункт 2 — виключити\)\./);
  assert.match(self, /Акти, які сервер не розпізнав\*\*: рядок 4 — .*; ще 2 — рядки 9, 10\./);
  assert.deepEqual(v.self.find((x) => x.kind === 'unresolved').lines, [4, 5, 6, 7, 8, 9, 10]);
  assert.equal(v.self.find((x) => x.kind === 'unresolved').all.length, 7, 'у даних — усі');
});

test('перелік зв’язків недоступний чи неповний — виключення пункту не «без зауважень»', async () => {
  const text = [ORDER_HEAD, '1) пункт 12 виключити.'].join('\n');
  for (const linksState of ['failed', 'building']) {
    const { v, t } = await check(SAMPLES, text, { linksState });
    assert.equal(v.counts.clean, 0, t);
    assert.match(section(t, 'Перевірити самостійно'), /Посилання з інших актів\*\* на пункт 12: інших актів сервер не переглядав/);
    assert.match(t, /Висновку «ніхто не посилається» робити не можна/);
  }
});

test('акт, який змінюють, втратив чинність — жодна зміна до нього не «без зауважень»', async () => {
  const { v, t } = await check(SAMPLES, ['У Законі України «Про тимчасовий облік зразків»:', '1) у статті 1 слово «року» замінити словом «місяця».'].join('\n'));
  assert.equal(v.counts.clean, 0, t);
  assert.match(section(t, 'Виправити'), /Акт втратив чинність\. Від цього залежать і зміни до нього \(рядок 2\)/);
});

test('перевірка на дату: у відповіді сказано, на яку, і слова «чинний» про цю редакцію немає', async () => {
  const { t } = await check(SAMPLES, [ORDER_HEAD, '1) пункт 20 виключити.'].join('\n'), { date: '20251001' });
  assert.match(t, /Редакції, чинні на 01\.10\.2025\./);
  assert.match(t, /Пункту 20 в Порядку немає: останній — 12/);
});

// ─── 6. Застереження окремих перевірок не губляться ────────────────────────

// Вигадані акти: Порядок із виключеним абзацом, відносними посиланнями й зупиненим пунктом; закон із «цієї статті»; акт із попередньою редакцією.
const APPROVED = (num, title, doc, name, body) => [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', `від 5 травня 2023 р. № ${num}`, title, 'Кабінет Міністрів України постановляє:', `1. Затвердити ${doc}, що додається.`, "Прем'єр-міністр України ТЕСТ",
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', `від 5 травня 2023 р. № ${num}`, ...name, ...body,
];
const REPORTS = APPROVED('9107', 'Про затвердження Порядку звітування про зразки', 'Порядок звітування про зразки', ['ПОРЯДОК', 'звітування про зразки'], [
  '1. Цей Порядок визначає тестові правила звітування.',
  '2. Звіт про зразки містить:',
  'відомості про заявника;',
  '{Абзац третій пункту 2 виключено на підставі Постанови КМ № 9102 від 12.03.2024}',
  'відомості про зразок;',
  'відомості про строк обліку.',
  '3. Звіт подають щороку. Строк подання звіту становить 3 дні.',
  '4. Звіт розглядають протягом місяця.',
  'Заявника повідомляють про результат розгляду.',
  'Повідомлення, передбачене абзацом другим цього пункту, надсилають поштою.',
  '5. Копію звіту зберігають протягом року.',
  '{Дію пункту 5 зупинено до 1 січня 2027 року згідно з Постановою КМ № 9102 від 12.03.2024}',
  '6. Відомості зі звіту оприлюднюють. Такі відомості є відкритими.',
  '7. Звіт підписує заявник.',
  '8. Форма звіту є довільною.',
]);
const REPORTING_LAW = [
  'ЗАКОН УКРАЇНИ', 'Про звітність щодо зразків',
  'Стаття 1. Звітність', '1. Звітність ведуть заявники, крім випадків, визначених частиною третьою цієї статті.', '2. Звітність подають щороку.', '3. Звітність не подають щодо зразків, знищених до внесення в реєстр.',
  'Стаття 2. Набрання чинності', '1. Цей Закон набирає чинності з дня його опублікування.',
];
const STORE = (body) => APPROVED('9109', 'Про затвердження Порядку знищення зразків', 'Порядок знищення зразків', ['ПОРЯДОК', 'знищення зразків'], body);
const CAVEATS = world([
  ...ACTS,
  { dokid: 207, nreg: '9107-2023-п', title: 'Про затвердження Порядку звітування про зразки', date: '20230505', num: '9107', editions: { 20250101: REPORTS }, links: '1000##6:0#' },
  { dokid: 208, nreg: '9108-22', title: 'Про звітність щодо зразків', date: '20220606', num: '9108-IX', law: true, editions: { 20250101: REPORTING_LAW }, links: '1000##6:0#' },
  {
    dokid: 209, nreg: '9109-2023-п', title: 'Про затвердження Порядку знищення зразків', date: '20230505', num: '9109', current: '20250101', links: '1000##6:0#',
    editions: {
      20240101: STORE(['1. Зразок знищують за рішенням тестового органу у присутності двох свідків.', '2. Про знищення складають акт.']),
      20250101: STORE(['1. Зразок знищують за висновком комісії та фіксують це на відео протягом доби.', '2. Про знищення складають акт.']),
    },
  },
], ['202,201,p,6', '203,201,p,6']);
const REPORTS_ACT = 'Порядку звітування про зразки, затвердженого постановою Кабінету Міністрів України від 5 травня 2023 р. № 9107';
const REPORTS_HEAD = `Внести до ${REPORTS_ACT}, такі зміни:`;
const WITH_CAVEATS = [
  `Згідно з абзацом третім пункту 2 ${REPORTS_ACT}, подають звіт, а згідно з пунктом 7 ${REPORTS_ACT}, його підписують.`,
  `Згідно з пунктом 5 ${REPORTS_ACT}, зберігають копію.`,
  'У статті 2 Закону України «Про облік зразків» вжито термін «заявкою».',
  REPORTS_HEAD,
  '1) абзац другий пункту 4 виключити;',
  '2) в абзаці третьому пункту 2 слово «зразок» замінити словом «проба»;',
  '3) пункт 8 виключити.',
].join('\n');
const selfOf = (t) => section(t, 'Перевірити самостійно');
const cleanOf = (t) => section(t, 'Без зауважень');

test('лічба абзаців: перед абзацом є виключені — «перевірте самостійно», а не «статті й пункти є»', async () => {
  const { v, t } = await check(CAVEATS, `Згідно з абзацом третім пункту 2 ${REPORTS_ACT}, подають звіт.`);
  assert.match(v.references.items[0].elements, /перевірте лічбу/, 'передумова: застереження окремого інструмента');
  assert.doesNotMatch(cleanOf(t), /статті й пункти/);
  assert.match(selfOf(t), /рядок 1 — абзац третій пункту 2 \(постанова № 9107\).*є виключені/);
  assert.match(head(t), /перевірити самостійно — 1/);
});

test('цитата з одного-двох слів у іншій формі — не «збігається», а пара слів для людини', async () => {
  const { v, t } = await check(CAVEATS, 'У статті 2 Закону України «Про облік зразків» вжито термін «заявкою».');
  assert.equal(v.references.quotes[0]?.status, 'forms', JSON.stringify(v.references.quotes));
  assert.equal(v.references.quotes[0].short, true);
  assert.doesNotMatch(t, /збігаються з офіційним текстом/);
  assert.match(selfOf(t), /«заявкою» \(офіційно «[^»]+»\)/);
});

test('відносне посилання («абзацом другим цього пункту», «частиною третьою цієї статті») на виключене — не «без зауважень»', async () => {
  const point = await check(CAVEATS, [REPORTS_HEAD, '1) абзац другий пункту 4 виключити.'].join('\n'));
  assert.equal(point.v.amendments.items[0].status, 'ok', point.t);
  assert.deepEqual(point.v.clean.changes, [], point.t);
  assert.match(selfOf(point.t), /Повідомлення, передбачене абзацом другим цього пункту/);
  const law = await check(CAVEATS, ['У Законі України «Про звітність щодо зразків»:', '1) частину третю статті 1 виключити.'].join('\n'));
  assert.equal(law.v.amendments.items[0].status, 'ok', law.t);
  assert.deepEqual(law.v.clean.changes, [], law.t);
  assert.match(selfOf(law.t), /визначених частиною третьою цієї статті/);
  // Де відносних посилань немає — «без зауважень», але прямо сказано, що саме шукали.
  const none = await check(CAVEATS, [REPORTS_HEAD, '1) пункт 8 виключити.'].join('\n'));
  assert.deepEqual(none.v.clean.changes, [1], none.t);
  assert.match(cleanOf(none.t), /посилань на нього з назвою акта й номером/);
});

test('«визнати таким, що втратив чинність», «вилучити», «скасувати» — у «Перевірити самостійно», і заголовок не каже, що змін не знайдено', async () => {
  for (const line of [`1. Визнати пункт 5 ${ORDER_ACT}, таким, що втратив чинність.`, `1. Вилучити пункт 9 ${ORDER_ACT}.`, `1. Пункт 9 ${ORDER_ACT}, вилучити.`, `1. Скасувати пункт 2 ${ORDER_ACT}.`, '1. Визнати такою, що втратила чинність, постанову Кабінету Міністрів України від 12 березня 2024 р. № 9102.']) {
    const { v, t } = await check(CAVEATS, line);
    // Такої зміни сервер не розбирає, але й не мовчить про неї: check_amendments — «не перевіряється автоматично» (задача 130).
    assert.deepEqual([v.amendments.items.length, v.amendments.unrecognized.map((x) => [x.line, x.status])], [0, [[1, 'unsupported']]], line);
    assert.doesNotMatch(head(t), /змін до інших актів сервер не впізнав|зауважень у сервера немає/, line);
    assert.match(selfOf(t), /рядок 1/i, line);
  }
});

test('слова в іншому реченні, число — номер самого пункту: «попередню зміну» не вигадуємо', async () => {
  const { v, t } = await check(CAVEATS, [REPORTS_HEAD, '1) у першому реченні пункту 3 слово «Строк» замінити словом «Термін»;', '2) у пункті 4 цифру «4» замінити цифрою «5»;', '3) у пункті 3 цифру «3» замінити цифрою «5».'].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['no_words', 'no_words', 'ok'], t);
  assert.doesNotMatch(t, /попередн/, t);
});

test('дата: пов’язані акти взято в поточній редакції — їх названо окремо від редакцій на дату', async () => {
  const { t } = await check(CAVEATS, [ORDER_HEAD, '1) пункт 5 виключити;', '2) пункт 12 виключити.'].join('\n'), { date: '20251001' });
  const sources = section(t, 'За якими текстами перевірено');
  const [atDate, now] = sources.split(/^.*поточн.*$/imu);
  assert.match(atDate, /постановою № 9101, — редакція від 05\.06\.2025/);
  assert.doesNotMatch(atDate, /9102/, 'редакція від 12.03.2026 на 01.10.2025 ще не діяла');
  assert.match(now || '', /9102.* — редакція від 12\.03\.2026/);
  assert.match(cleanOf(t), /переглянутих актах \(у їхніх поточних редакціях\)/);
});

test('майбутня редакція змінюваного акта: зміну не розпізнано чи елемента немає — попередження не зникає', async () => {
  for (const line of ['1) пункт 2 переставити.', '1) пункт 20 виключити.']) {
    const { v, t } = await check(CAVEATS, [RULES_HEAD, line].join('\n'));
    assert.notEqual([...v.amendments.items, ...v.amendments.unrecognized][0].status, 'ok');
    assert.match(selfOf(t), /Майбутн[яі] редакці[яї].*9106.*не порівн/, `${line}\n${t}`);
  }
});

test('рядки, яких розбір змін не показує: що вважаємо зміною, а що — ні', () => {
  const lines = (...text) => missedChanges(text.join('\n'), parseInstructions(text.join('\n')).instructions).map((x) => x.line);
  // Посеред розібраних змін теж: «без зауважень — 1 з 1» було б неправдою.
  assert.deepEqual(lines(ORDER_HEAD, '1) пункт 12 виключити;', '2) визнати пункт 5 таким, що втратив чинність;'), [3]);
  assert.deepEqual(lines('1. Визнати такими, що втратили чинність:', 'постанову Кабінету Міністрів України від 12 березня 2024 р. № 9102.'), [1]);
  assert.deepEqual(lines('2. Визнати такою, що втратила', 'чинність, постанову Кабінету Міністрів України від 12 березня 2024 р. № 9102.'), [1], 'рядок розірвано в PDF');
  assert.deepEqual(lines('Скасувати наказ Міністерства зразків України від 5 травня 2020 р. № 5.'), [1]);
  assert.deepEqual(lines(ORDER_HEAD, 'Графа перша без змісту.'), [1], '«такі зміни:», а жодної не розібрано');
  // Те, що розбір уже показав нерозібраним, удруге не називаємо.
  assert.deepEqual(lines(ORDER_HEAD, '1) пункт 9 вилучити.'), []);
  // Нова редакція в лапках, згадка в дужках, правило самого проєкту — не зміни.
  assert.deepEqual(lines(ORDER_HEAD, '1) пункт 5 викласти в такій редакції:', '«5. Визнати пункт 5 таким, що втратив чинність.', 'Вилучити пункт 9.»;', '2) пункт 12 виключити.'), []);
  assert.deepEqual(lines('Постанова Кабінету Міністрів України від 1 березня 2023 р. № 9101 (втратила чинність) діяла рік.'), []);
  assert.deepEqual(lines('Закон України «Про облік зразків», що втратив чинність, не застосовується.'), []);
  assert.deepEqual(lines('5. Тестовий орган може скасувати рішення, прийняте відповідно до пункту 5 цього Порядку.', '6. Дозвіл втрачає чинність через рік.', '7. Вилучити зразок із реєстру.', '8. Цей Закон втрачає чинність 1 січня 2030 року.'), []);
});

test('нова частина чи абзац посередині зсуває наступні — це не «без зауважень»; у кінці — без зауважень', async () => {
  const w = world([...ACTS, {
    dokid: 210, nreg: '9110-22', title: 'Про зберігання зразків', date: '20220606', num: '9110-IX', law: true, links: '1000##6:0#',
    editions: { 20250101: ['ЗАКОН УКРАЇНИ', 'Про зберігання зразків', 'Стаття 1. Цей Закон визначає правила зберігання зразків.', 'Зразок зберігають у сховищі.', 'Сховище має бути сухим.', 'Стаття 2. Вимогу частини третьої статті 1 цього Закону виконує власник сховища.'] },
  }]);
  const law = (change) => `Внести до Закону України «Про зберігання зразків» від 6 червня 2022 р. № 9110-IX такі зміни:\n1) ${change} такого змісту: «Зразок можна оглянути.».`;
  const part = await check(w, law('статтю 1 після частини першої доповнити новою частиною'));
  assert.equal(part.v.counts.clean, 0, part.t);
  assert.doesNotMatch(head(part.t), /зауважень у сервера немає/);
  assert.match(selfOf(part.t), /рядок 2.*номери наступних .*зсуваються.*сервер не перевіряє/);
  const last = await check(w, law('статтю 1 доповнити новою частиною'));
  assert.equal(last.v.counts.clean, 1, last.t);

  const para = await check(CAVEATS, [REPORTS_HEAD, '1) пункт 4 після абзацу першого доповнити новим абзацом такого змісту: «Звіт можна оновити.».'].join('\n'));
  assert.equal(para.v.counts.clean, 0);
  assert.match(selfOf(para.t), /номери наступних .*зсуваються.*сервер не перевіряє/);
});

test('рядок, якого розбір не показав, рахується в підсумку: «без зауважень — 1 зміна з 2»', async () => {
  const { v, t } = await check(CAVEATS, [ORDER_HEAD, '1) пункт 12 виключити;', '2) визнати пункт 5 таким, що втратив чинність.'].join('\n'));
  // Рядок 3 check_amendments показує нерозібраним (задача 130) — тут він серед змін, а не серед «схожих на зміни».
  assert.deepEqual([v.counts.total, v.counts.unparsed, v.counts.missed, v.counts.clean], [2, 1, 0, 1]);
  assert.match(head(t), /без зауважень — 1 зміна з 2\*\*$/);
  assert.match(selfOf(t), /Підпункт 2, рядок 3\*\* \(«визнати пункт 5 таким, що втратив чинність\.?»\): сервер таких змін не розбирає/);
});

test('відносні посилання: на сам змінюваний пункт не рахуємо, «попередньої частини» й «підпунктом 1 цієї частини» — так', () => {
  const doc = parseStructure([
    'ЗАКОН УКРАЇНИ', 'Про зразки',
    'Стаття 1. Облік', '1. Облік ведуть, крім випадків, визначених частиною третьою цієї статті.', '2. Порушення частини першої тягне відповідальність.', '3. Облік не ведуть щодо знищених зразків.',
    'Стаття 2. Орган', '1. Орган:', '1) веде облік;', '2) надає відомості, крім випадку, передбаченого підпунктом 1 цієї частини.', '2. Вимоги попередньої частини діють завжди.', '3. Вимоги цієї частини є окремими.',
  ].join('\n'));
  const where = (ref, kind = 'delete') => {
    const loc = locate(doc, ref);
    assert.ok(loc.found, ref);
    return relativeHits(doc, [{ kind, eId: loc.eId, path: loc.path, hits: [] }]).map((h) => h.where);
  };
  assert.deepEqual(where('частина третя статті 1'), ['стаття 1 → частина 1']);
  assert.deepEqual(where('частина перша статті 1'), ['стаття 1 → частина 2']);
  assert.deepEqual(where('пункт 1 частини першої статті 2'), ['стаття 2 → частина 1 → пункт 2']);
  assert.deepEqual(where('частина перша статті 2'), ['стаття 2 → частина 2']);
  // «Вимоги цієї частини» в самій частині 3 зникають або переїжджають разом із нею.
  assert.deepEqual(where('частина третя статті 2'), []);
  assert.deepEqual(where('частина третя статті 2', 'renumber'), []);
});

// ─── 7. Таблиця — один пункт; довгі переліки — з межею ─────────────────────

const tableItems = (v) => v.self.filter((x) => x.kind === 'table');

test('таблиця з PDF: один пункт на акт — лічба, рядки діапазонами, до трьох прикладів; усі рядки — в даних', async () => {
  const rows = [];
  for (let k = 0; k < 60; k++) {
    const line = ORDER.findLast((l) => l.startsWith(`${(k % 12) + 1}. `));
    rows.push(k % 3 === 0 ? line : k % 3 === 1 ? line.replace(/(\p{L}+) (\p{L}+)\.$/u, '$1 хибне.') : `Сторонній абзац ${k} про погоду, врожай та яблука в саду, яких у жодному акті немає.`);
  }
  const { v, t } = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.'].join('\n'), { table: [TABLE_HEAD[1], ...rows].join('\n') });
  const [item, ...others] = tableItems(v);
  assert.equal(others.length, 0, t);
  const b = v.amendments.table.blocks[0];
  assert.ok(b.items.length > 30, 'передумова: розбіжностей багато');
  assert.ok(b.items.some((x) => x.status === 'differs') && b.items.some((x) => x.status === 'not_found'));
  assert.deepEqual([...item.tableLines].sort((x, y) => x - y), [...new Set(b.items.map((x) => x.line))].sort((x, y) => x - y), 'tableLines — усі рядки');
  assert.match(item.text, new RegExp(`^схоже, скопійована з PDF, тож звірка приблизна: збігаються ${b.matched} з ${b.checked} абзаців\\. Не збігаються рядки [\\d, –]+, наприклад: .*Не зіставлено рядки .* і ще \\d+\\. Для точної звірки вставте таблицю з Word$`));
  assert.equal(item.text.match(/у таблиці «/g).length, 3);
  assert.ok(item.text.length < 1400, `пункт завдовжки ${item.text.length} знаків`);
  assert.ok(!v.fix.some((x) => x.tableLines.length), 'приблизне — не «виправити»');
});

test('звичайна таблиця: усе, крім точних розбіжностей, — одним пунктом', async () => {
  const table = [
    'Порядок роботи колегії тестового органу\tЗовсім інше', ...TABLE_HEAD,
    '4. Заява розглядається платно.\t4. Заява розглядається безоплатно.',
    ...[1, 2, 3, 4].map((k) => `Сторонній ${k} про погоду та яблука.\t7. Відомості реєстру закриті.`),
    'Порядок нарахування балів, затверджений постановою Кабінету Міністрів України від 7 липня 2021 р. № 9199', '1. Бали.\t2. Бали.',
  ].join('\n');
  const { v, t } = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити;', '2) пункт 7 переставити.'].join('\n'), { table });
  assert.equal(tableItems(v).length, 1, t);
  const [{ text, tableLines }] = tableItems(v);
  assert.match(text, /^подібних абзаців немає ні в офіційному тексті, ні після змін: рядки 5–8, наприклад: (?:рядок \d \(ліва колонка\) — «[^»]+»(?:; )?){3}\. /);
  assert.match(text, /Нову редакцію до змін, яких сервер не вніс, не звірено — рядки 5–8\./);
  assert.match(text, /Не звірено абзаци до першої назви акта — рядок 1:/);
  assert.match(text, /не визначив акт, — рядок 9 «Порядок нарахування балів/);
  assert.deepEqual([...tableLines].sort((a, b) => a - b), [1, 5, 6, 7, 8, 9]);
  // Точна розбіжність — як і була, окремим рядком.
  assert.deepEqual(v.fix.map((x) => x.tableLines), [[4]]);
});

test('таблиця про акт, якого проєкт не змінює: названо акт, його редакцію й посилання', async () => {
  const rule = '3. Доступ до сховища обмежено.';
  const { t } = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.'].join('\n'), {
    table: [...TABLE_HEAD, '4. Заява розглядається безоплатно.\t4. Заява розглядається безоплатно.', 'Правила зберігання зразків, затверджені постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9106', `${rule}\t${rule}`].join('\n'),
  });
  assert.match(cleanOf(t), /Порівняльна таблиця \(у ній є постанова № 9106, змін до цього акта сервер у проєкті не знайшов\)/);
  assert.match(section(t, 'За якими текстами перевірено'), /9106.*редакція від 01\.01\.2024: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/9106-2022-п\/ed20240101/);
});

// Задача 144: акт названо лише в таблиці — його стан і реквізити звіт каже так само, як окрема перевірка змін.
const ONLY_ORDER = [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.'].join('\n');
const TABLE_ORDER = [...TABLE_HEAD, '4. Заява розглядається безоплатно.\t4. Заява розглядається безоплатно.'];
const RULE_3 = '3. Доступ до сховища обмежено.';
const tableOnly = (heading, row) => [...TABLE_ORDER, heading, `${row}\t${row}`].join('\n');
const blockLine = (table, heading) => table.split('\n').indexOf(heading) + 1;
const noJunk = (t) => assert.ok(!t.includes('undefined') && !t.includes('NaN') && !t.includes('[object'), t);

test('акт лише в таблиці втратив чинність — «Виправити», як в окремій перевірці змін', async () => {
  const heading = 'Закон України «Про тимчасовий облік зразків»';
  const table = tableOnly(heading, OLD_LAW[3]);
  const { v, t } = await check(SAMPLES, ONLY_ORDER, { table });
  const s = await separately(SAMPLES, ONLY_ORDER, table);
  assert.match(s.amendments.acts.find((a) => a.nreg === '9104-20').status, /втратив чинність/iu, 'передумова: окрема перевірка про це каже');
  const row = v.fix.find((x) => x.acts.includes('9104-20'));
  assert.ok(row, t);
  assert.match(row.wrong, /^Акт втратив чинність/u);
  assert.deepEqual([row.tableLines, row.lines], [[blockLine(table, heading)], []]);
  assert.match(row.where, new RegExp(`рядок ${blockLine(table, heading)} таблиці`, 'u'));
  assert.match(section(t, 'Виправити'), /Акт втратив чинність/u);
  // Зауваження є, тож підсумок не каже «зауважень немає» (без задачі 144 акт із таблиці мовчки минав би «Виправити»).
  assert.ok(v.counts.fix >= 1, t);
  assert.doesNotMatch(head(t), /зауважень у сервера немає/u);
  assert.match(head(t), /виправити — [1-9]/u);
  noJunk(t);
});

test('акт лише в таблиці: реквізити не збігаються з базою — «Виправити дату або номер акта»', async () => {
  const heading = 'Правила зберігання зразків, затверджені постановою Кабінету Міністрів України від 4 квітня 2022 р. № 9106';
  const table = tableOnly(heading, RULE_3);
  const s = await separately(SAMPLES, ONLY_ORDER, table);
  assert.ok(s.amendments.acts.find((a) => a.nreg === '9106-2022-п')?.issues.some((x) => /^реквізити не збігаються/u.test(x)), 'передумова: окрема перевірка про це каже');
  const { v, t } = await check(SAMPLES, ONLY_ORDER, { table });
  const row = v.fix.find((x) => x.acts.includes('9106-2022-п') && /^Реквізити не збігаються/u.test(x.wrong));
  assert.ok(row, t);
  assert.equal(row.todo, 'Виправити дату або номер акта');
  assert.deepEqual(row.tableLines, [blockLine(table, heading)]);
  noJunk(t);
});

test('акт лише в таблиці: стан у базі не визначено — «Чинність акта» з рядком таблиці', async () => {
  const w = world(ACTS.map((a) => (a.nreg === '9106-2022-п' ? { ...a, status: 0 } : a)), ['202,201,p,6', '203,201,p,6']);
  const heading = 'Правила зберігання зразків, затверджені постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9106';
  const table = tableOnly(heading, RULE_3);
  const { v, t } = await check(w, ONLY_ORDER, { table });
  const item = v.self.find((x) => x.kind === 'status');
  assert.ok(item, t);
  assert.ok(item.acts.includes('9106-2022-п'));
  assert.match(item.text, /Не визначено/u);
  assert.deepEqual(item.tableLines, [blockLine(table, heading)]);
  // Стан — той самий, що каже окрема перевірка змін на тих самих даних.
  const s = await separately(w, ONLY_ORDER, table);
  const status = s.amendments.acts.find((a) => a.nreg === '9106-2022-п')?.status;
  assert.ok(status, 'передумова: окрема перевірка називає стан');
  assert.ok(item.text.toLowerCase().includes(`«${status.toLowerCase()}»`), `${status}\n${item.text}`);
  noJunk(t);
});

test('акт лише в таблиці: довгий перелік стану — і в згорнутому кінці рядок таблиці названо рядком таблиці', async () => {
  const laws = Array.from({ length: 6 }, (_, k) => ({ dokid: 400 + k, nreg: `95${10 + k}-20`, title: `Про облік зразків групи ${k + 1}`, date: `202002${10 + k}`, num: `95${10 + k}-IX`, status: 0, law: true, editions: { 20250101: LAW } }));
  const w = world([...ACTS, ...laws], ['202,201,p,6', '203,201,p,6']);
  const text = [ONLY_ORDER, ...laws.slice(0, 5).map((a) => `Врахувати Закон України «${a.title}».`)].join('\n');
  const heading = `Закон України «${laws[5].title}»`;
  const table = tableOnly(heading, LAW[5]);
  const { v, t } = await check(w, text, { table });
  const item = v.self.find((x) => x.kind === 'status');
  assert.ok(item, t);
  assert.ok(item.acts.includes(laws[5].nreg), t);
  assert.deepEqual(item.tableLines, [blockLine(table, heading)]);
  assert.match(item.text, new RegExp(`; ще 1 — рядок ${blockLine(table, heading)} таблиці\\.`, 'u'), item.text);
  noJunk(t);
});

// Той самий акт у таблиці названо двома заголовками: один правильний, другий — з іншим номером.
const RULES_RIGHT = 'Правила зберігання зразків, затверджені постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9106';
const RULES_WRONG = 'Правила зберігання зразків, затверджені постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9116';
for (const [name, first, second] of [['правильний перший', RULES_RIGHT, RULES_WRONG], ['неправильний перший', RULES_WRONG, RULES_RIGHT]]) {
  test(`акт лише в таблиці під двома заголовками (${name}): зауваження — лише до неправильного, з його рядком`, async () => {
    const table = [...TABLE_ORDER, first, `${RULE_3}\t${RULE_3}`, second, `${RULE_3}\t${RULE_3}`].join('\n');
    const { v, t } = await check(SAMPLES, ONLY_ORDER, { table });
    const rows = v.fix.filter((x) => x.acts.includes('9106-2022-п') && /^Реквізити не збігаються/u.test(x.wrong));
    assert.equal(rows.length, 1, t);
    const [right, wrong] = [blockLine(table, RULES_RIGHT), blockLine(table, RULES_WRONG)];
    assert.deepEqual(rows[0].tableLines, [wrong], t);
    assert.deepEqual(rows[0].references, [RULES_WRONG]);
    assert.match(rows[0].where, new RegExp(`^рядок ${wrong} таблиці`, 'u'));
    assert.ok(!rows[0].where.includes(`рядок ${right} `) && !rows[0].where.includes(`рядки ${right},`), rows[0].where);
    // Правильний заголовок зауваження не отримує.
    assert.ok(!v.fix.some((x) => x.tableLines?.includes(right)), t);
    noJunk(t);
  });
}

test('акт і в тексті, і в таблиці втратив чинність — один пункт, і в ньому рядок таблиці', async () => {
  const heading = 'Закон України «Про тимчасовий облік зразків»';
  const text = [ONLY_ORDER, 'Відповідно до статті 1 Закону України «Про тимчасовий облік зразків».'].join('\n');
  const table = tableOnly(heading, OLD_LAW[3]);
  const { v, t } = await check(SAMPLES, text, { table });
  const rows = v.fix.filter((x) => x.acts.includes('9104-20') && /^Акт втратив чинність/u.test(x.wrong));
  assert.equal(rows.length, 1, t);
  assert.deepEqual([rows[0].lines, rows[0].tableLines], [[3], [blockLine(table, heading)]]);
  noJunk(t);
});

test('довгі пункти: нерозібрані зміни однієї причини й майбутні редакції — п’ять прикладів словами, далі рядки', async () => {
  const many = (h, n, say) => [h, ...Array.from({ length: n }, (_, k) => `${k + 1}) ${say(k + 1)};`)].join('\n');
  const a = await check(SAMPLES, many(ORDER_HEAD, 12, (k) => `пункт ${k} переставити`));
  assert.match(selfOf(a.t), /^- \*\*12 змін\*\* \(підпункт 1, рядок 2 — «пункт 1 переставити»; .*підпункт 5, рядок 6 — «пункт 5 переставити»; ще 7 — рядки 7–13\): сервер не зрозумів/m);
  assert.deepEqual(a.v.self[0].lines, Array.from({ length: 12 }, (_, k) => k + 2), 'у даних — усі');
  const b = await check(SAMPLES, many(RULES_HEAD, 9, () => 'у пункті 2 слово «сховищі» замінити словом «архіві»'));
  assert.match(selfOf(b.t), /Майбутня редакція.*змінюється — (?:пункт 2 \(підпункт \d, рядок \d\); ){5}ще 4 — рядки 7–10\./);
});

test('понад 15 актів без зауважень: решту названо коротко, кожен — із датою редакції і посиланням', async () => {
  const laws = Array.from({ length: 19 }, (_, k) => ({ dokid: 300 + k, nreg: `94${10 + k}-20`, title: `Про облік зразків виду ${k + 1}`, date: `202001${10 + k}`, num: `94${10 + k}-IX`, law: true, editions: { 20250101: LAW } }));
  const { t } = await check(world(laws), laws.map((a) => `Врахувати Закон України «${a.title}».`).join('\n'));
  const sources = section(t, 'За якими текстами перевірено');
  assert.match(sources, /^- ще 4 — без зауважень: Закон «Про облік зразків виду 16» \(01\.01\.2025/m);
  for (const a of laws) assert.ok(sources.includes(`/laws/show/${a.nreg}/ed20250101`), a.nreg);
});

// ─── 8. Решта станів ───────────────────────────────────────────────────────

const DESTROY_ACT = 'Порядку знищення зразків, затвердженого постановою Кабінету Міністрів України від 5 травня 2023 р. № 9109';
const QUOTES = [
  'Статтею 3 Закону України «Про облік зразків» визначено, що «Заявник відповідає за достовірність поданих відомостей».',
  'Статтею 3 Закону України «Про облік зразків» визначено, що «заявники відповідають за достовірності поданих відомостей».',
  'Статтею 3 Закону України «Про облік зразків» визначено, що «реєстрація суден здійснюється морською адміністрацією порту».',
  `Пунктом 1 ${DESTROY_ACT}, визначено, що «Зразок знищують за рішенням тестового органу у присутності двох свідків».`,
  `Абзацом третім пункту 2 ${REPORTS_ACT}, визначено, що «звіт містить детальні відомості про строк обліку».`,
].join('\n');

test('цитати: в іншому місці, в іншій формі, відсутня, застаріла; за непевної лічби абзаців — не «виправити»', async () => {
  const { v, t } = await check(CAVEATS, QUOTES);
  assert.deepEqual(v.references.quotes.map((q) => q.status), ['elsewhere', 'elsewhere', 'absent', 'old', 'absent']);
  const wrong = (line) => v.fix.find((x) => x.lines.includes(line))?.wrong;
  assert.equal(wrong(1), 'У статті 3 такого тексту немає, він є в іншому місці: частина друга статті 2');
  assert.match(wrong(2), /частина друга статті 2 \(там збігаються не всі форми слів\)$/);
  assert.equal(wrong(3), 'У статті 3 такого тексту немає');
  assert.match(wrong(4), /^У чинній редакції інакше: такий текст був у редакції від 01\.01\.2024 \(шукали в усьому акті\), його змінено 01\.01\.2025$/);
  assert.equal(wrong(5), undefined, 'лічба абзаців непевна — «такого тексту немає» не доведено');
  assert.match(selfOf(t), /рядок 5 — «звіт містить детальні.*лічба абзаців тут непевна \(перед ним є виключені абзаци\)/);
  assert.doesNotMatch(t, /збігаються з офіційним текстом/);
});

test('сервер не певен, що це той елемент; слова трапляються кілька разів; дію норми зупинено', async () => {
  const { v, t } = await check(CAVEATS, [
    `Відповідно до пункту 5 ${REPORTS_ACT}:`,
    `1. ${ORDER_HEAD}`,
    '1) пункт 5 викласти в такій редакції:', '«5. Автомобілі паркують біля головного входу щоранку безкоштовно для відвідувачів музею.».',
    '2. У статті 1 Закону України «Про облік зразків»:', 'слово «Облік» замінити словом «Реєстрація».',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element', 'many_words'], t);
  assert.match(selfOf(t), /\(пункт 5 — викласти\)\*\*: зміну можна внести, але сервер не певен, що це той елемент: .* Чинний текст: «5\. Зразок вноситься.*Після зміни: «5\. Автомобілі/);
  assert.match(section(t, 'Виправити'), /Слова «Облік» трапляються 2 рази у статті 1 \| Уточнити, у якому саме абзаці чи реченні їх змінити/);
  assert.match(selfOf(t), /Дію норми зупинено\*\* \(за приміткою бази\): рядок 1 — пункт 5 \(постанова № 9107\): «Дію пункту 5 зупинено до 1 січня 2027 року/);
  // «Є» — лише стаття 1 закону: зупинений пункт 5 сюди не входить.
  assert.match(cleanOf(t), /Інші згадані статті й пункти в текстах актів є \(1\)/);
  assert.equal(v.counts.clean, 0);
});

test('абзац, який є лише разом із рядками пунктів: у звіті — «Лічба абзаців» з текстом абзацу; зміна до нього — «перевірте», а не помилка', async () => {
  const body = ['1. Цей Порядок визначає тестові правила обліку.', '2. Картка містить:', '1) номер зразка;', '2) дату внесення.', 'Картку зберігають протягом року.', '3. Картку підписує заявник.'];
  const cards = world([...ACTS, { dokid: 210, nreg: '9110-2023-п', title: 'Про затвердження Порядку обліку карток', date: '20230505', num: '9110', links: '1000##6:0#',
    editions: { 20250101: APPROVED('9110', 'Про затвердження Порядку обліку карток', 'Порядок обліку карток', ['ПОРЯДОК', 'обліку карток'], body) } }]);
  const act = 'Порядку обліку карток, затвердженого постановою Кабінету Міністрів України від 5 травня 2023 р. № 9110';
  const { v, t } = await check(cards, [`Згідно з абзацом четвертим пункту 2 ${act}, картку зберігають.`, `Внести до ${act}, такі зміни:`,
    '1) в абзаці четвертому пункту 2 слова «протягом року» замінити словами «протягом двох років».'].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => [x.status, x.label]), [['check_element', 'перевірте лічбу абзаців']], t);
  assert.match(t, /Лічба абзаців\*\*: рядок 1 — .*сервер узяв «Картку зберігають протягом року\.» \(рахунок разом із рядками пунктів\)\. За іншою лічбою номер може вказувати на інший абзац/);
  assert.doesNotMatch(t, /немає такого елемента|⚠ Статті й пункти/);
});

test('частина без номера в статті, де є виключена: у звіті — «Лічба частин» з текстом, зміна до неї — «перевірте лічбу частин»', async () => {
  const cards = world([...ACTS, { dokid: 211, nreg: '9111-20', title: 'Про вигадані картки', date: '20200505', num: '9111-IX', law: true,
    editions: { 20250101: ['ЗАКОН УКРАЇНИ', 'Про вигадані картки', 'Стаття 5. Картки', 'Картку ведуть безоплатно.', '{Частину статті 5 виключено на підставі Закону № 3-IX від 01.01.2020}', 'Картку підписує заявник.', 'Картку зберігають три роки.'] } }]);
  const act = 'Закону України від 5 травня 2020 р. № 9111-IX «Про вигадані картки»';
  const { v, t } = await check(cards, [`Згідно з частиною третьою статті 5 ${act} картку підписують.`, `Внести до ${act} такі зміни:`,
    '1) у частині четвертій статті 5 слова «три роки» замінити словами «два роки».'].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => [x.status, x.label]), [['check_element', 'перевірте лічбу частин']], t);
  assert.match(t, /Лічба частин\*\*: рядок 1 — .*сервер узяв «Картку підписує заявник\.» \(у статті є виключені частини\)\. За іншою лічбою номер може вказувати на іншу частину\. Перевірте, чи це та частина/);
  assert.doesNotMatch(t, /немає такого елемента|⚠ Статті й пункти/);
});

test('новий абзац після пункту, за яким є ще пункти: у звіті — що сервер не певен саме в місці, з рядком, перед яким він став би', async () => {
  const cards = world([...ACTS, { dokid: 212, nreg: '9112-20', title: 'Про вигадані картки', date: '20200505', num: '9112-IX', law: true,
    editions: { 20250101: ['ЗАКОН УКРАЇНИ', 'Про вигадані картки', 'Стаття 5. Картки', '1. Картка містить:', '1) номер;', '2) дату;', '3) підпис.'] } }]);
  const { v, t } = await check(cards, ['Внести до Закону України від 5 травня 2020 р. № 9112-IX «Про вигадані картки» такі зміни:',
    '1) частину першу статті 5 після пункту 2 доповнити абзацом такого змісту: «Картку ведуть безоплатно.».'].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => [x.status, x.label]), [['check_element', 'перевірте місце']], t);
  assert.match(selfOf(t), /сервер не певен, що це те місце: після пункту 2 .*стоїть «3\) підпис\.»/);
  assert.doesNotMatch(selfOf(t), /той елемент/);
});

test('назва документа в заголовку змін лише схожа на назву з постанови — один пункт на документ, а не на кожну зміну', async () => {
  // Постанова називає справжній Порядок № 376 з імітації порталу, а заголовок документа змін — вигадану схожу назву.
  const { v, t } = await check(REGISTER, [
    'Кабінет Міністрів України постановляє:',
    'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, зміни, що додаються.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'ЗМІНИ, що вносяться до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним у вигаданих органах',
    '1. У пункті 3 слова «методологічні принципи» замінити словами «методичні засади».',
    '2. У пункті 16 слово «публічною» замінити словом «відкритою».',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element', 'check_element'], t);
  const doc = v.self.filter((x) => x.kind === 'check_element');
  assert.equal(doc.length, 1, t);
  assert.deepEqual([doc[0].changes, doc[0].lines], [[1, 2], [6, 7]]);
  assert.match(selfOf(t), /\*\*2 зміни\*\* \(пункт 1, рядок 6 — .*; пункт 2, рядок 7 — .*\): у документі, названому в постанові, ці зміни виконуються, але сервер не певен, що це той документ: у заголовку документа змін — «Порядку ведення .* користування ним у вигаданих органах», у постанові — «Порядку ведення .* користування ним»/);
  assert.doesNotMatch(selfOf(t), /не певен, що це той елемент/);
  // Новий лічильник звіт знає: жодного «сервер має до цього застереження».
  assert.doesNotMatch(t, /має до цього застереження/);
  assert.equal(v.counts.clean, 0);
});

test('акт цілий чи реквізити в заголовку змін, а назва документа лише схожа на назву в офіційному тексті акта — один пункт з обома назвами', async () => {
  // #172: постанова змінює Порядок № 376 з імітації порталу як акт цілий (чи заголовок змін має реквізити постанови), а заголовок
  // документа змін — вигадане скорочення назви.
  const short = 'Порядку ведення Єдиного державного реєстру';
  for (const head of [
    ['Внести до постанови Кабінету Міністрів України від 23 квітня 2001 р. № 376 «Про затвердження Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним» зміни, що додаються.', `ЗМІНИ, що вносяться до ${short}`],
    [`ЗМІНИ, що вносяться до ${short}, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376`],
  ]) {
    const { v, t } = await check(REGISTER, [
      'Кабінет Міністрів України постановляє:',
      ...head,
      '1. У пункті 3 слова «методологічні принципи» замінити словами «методичні засади».',
      '2. У пункті 16 слово «публічною» замінити словом «відкритою».',
    ].join('\n'));
    assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element', 'check_element'], t);
    const doc = v.self.filter((x) => x.kind === 'check_element');
    assert.equal(doc.length, 1, t);
    assert.match(selfOf(t), new RegExp(`\\*\\*2 зміни\\*\\* \\(пункт 1, рядок \\d+ — .*; пункт 2, рядок \\d+ — .*\\): у документі з офіційного тексту акта ці зміни виконуються, але сервер не певен, що це той документ: у заголовку документа змін — «${short}», в офіційному тексті акта — «Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним»`, 'u'));
    assert.doesNotMatch(selfOf(t), /названому в постанові|у постанові —/);
    assert.doesNotMatch(t, /має до цього застереження/);
    assert.equal(v.counts.clean, 0);
  }
});

test('назву документа в заголовку змін з реквізитами прочитано не повністю — пункт так і каже, з обома назвами', async () => {
  // #172: прикметника з малої літери перед словом документа («вигаданого Порядку …») розбір заголовка не бере.
  const full = 'Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним';
  const { v, t } = await check(REGISTER, [
    'Кабінет Міністрів України постановляє:',
    `ЗМІНИ, що вносяться до вигаданого ${full}, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376`,
    '1. У пункті 3 слова «методологічні принципи» замінити словами «методичні засади».',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element'], t);
  assert.match(selfOf(t), new RegExp(`: у документі з офіційного тексту акта ця зміна виконується, але сервер не певен, що це той документ: назву прочитано не повністю: у заголовку документа змін сервер прочитав лише «${full}», в офіційному тексті акта — «Порядок ведення Єдиного державного реєстру нормативно-правових актів та користування ним»`, 'u'));
  assert.doesNotMatch(selfOf(t), /у постанові/);
  assert.doesNotMatch(t, /має до цього застереження/);
});

test('перенумерація: посилання на старі номери — «виправити»; номер, який проєкт сам звільняє, — не «ще немає»', async () => {
  const bad = await check(SAMPLES, [ORDER_HEAD, '1) пункт 4 виключити.', 'У зв’язку з цим пункти 5–12 вважати відповідно пунктами 4–11;', '2) у пункті 6 слово «відкриті» виключити;', '3) у пункті 10 слово «щодня» виключити.'].join('\n'));
  assert.match(bad.v.fix[0].wrong, /^На старі номери посилаються: на пункт 5 \(стане пункт 4\) — пункт 6 того самого Порядку: «.*»; .*пункт 2 постанови № 9102.*; .*на пункт 8 \(стане пункт 7\) — пункт 1 постанови № 9103.*Після перенумерації посилання вкажуть не на той елемент/);
  // Номери після перенумерації — нові: людина має бачити, якого чинного пункту стосується зміна.
  assert.match(cleanOf(bad.t), /\(пункт 6 — виключити слова\): .* \(у чинному тексті це пункт 7: проєкт змінив нумерацію\)/);
  const ok = await check(SAMPLES, [ORDER_HEAD, '1) доповнити новим пунктом 9 такого змісту:', '«9. Новий пункт.».', 'У зв’язку з цим пункти 9–12 вважати відповідно пунктами 10–13.'].join('\n'));
  assert.equal(ok.v.counts.clean, 2, ok.t);
  assert.match(cleanOf(ok.t), /\(доповнити пунктом 9\): такий номер зараз зайнятий, але проєкт сам його звільняє \(рядок 4\)/);
  assert.doesNotMatch(ok.t, /такого номера ще немає/);
});

test('дві заміни в одному рядку розрізнено словами; слова вже змінила попередня зміна — названо її рядок', async () => {
  const two = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слова «за заявою» замінити словами «за зверненням», слово «заявника» замінити словом «особи».'].join('\n'));
  assert.match(cleanOf(two.t), /пункт 3 — замінити слова «за заявою»\)[\s\S]*пункт 3 — замінити слова «заявника»\)/);
  const again = await check(SAMPLES, [ORDER_HEAD, '1) у пункті 3 слово «Зразки» замінити словом «Проби»;', '2) у пункті 3 слово «заявника» замінити словом «особи»;', '3) у пункті 3 слово «заявника» виключити.'].join('\n'));
  assert.match(again.v.fix[0].wrong, /є в чинному тексті, але їх уже змінює попередня зміна цього проєкту \(рядок 3\)/);
});

// ─── 9. Жодне поле-застереження не губиться ────────────────────────────────

/** Усі ключі записів, які повертають три перевірки, — за видами з REPORT_FIELDS. */
function recordsOf({ rep, refs, eff }) {
  const linked = effectsView(eff).acts.map((e) => e.linked).filter(Boolean);
  const blocks = (rep.table?.blocks || []).map((b) => b.result).filter(Boolean);
  return {
    element: refs.rows.flatMap((r) => r.elements || []), mention: refs.rows.map((r) => r.m), resolved: refs.rows.map((r) => r.r), quote: refs.quotes.map((q) => q.result), refAct: [...refs.acts.values()],
    references: [refs], amendments: [rep], effects: [eff], referencesView: [referencesView(refs)], amendmentsView: [amendmentsView(rep)], effectsView: [effectsView(eff)],
    table: [rep.table].filter(Boolean), tableView: [amendmentsView(rep).table].filter(Boolean), effectAct: effectsView(eff).acts,
    change: rep.results.map((x) => x.r), amendAct: [...rep.acts.values()], future: [...rep.acts.values()].flatMap((a) => a.future || []), tableBlock: blocks, tableItem: blocks.flatMap((b) => b.items), linked,
  };
}
const run = (w, text, { table = null, date = null, client = portal(w), budgetMs = 40000 } = {}) => checkProject({ ...common(w, client), text, table, date, links: w.links, linksState: 'ready', budgetMs });

test('нове поле в елементі, зміні, цитаті, акті чи таблиці — тест падає, доки звіт його не знає', async () => {
  const seen = {};
  for (const [w, text, o] of [
    [REGISTER, REGISTER_PROJECT, { table: REGISTER_TABLE }], [SAMPLES, MIXED, { table: MIXED_TABLE }], [CAVEATS, WITH_CAVEATS], [CAVEATS, QUOTES], [SAMPLES, MIXED, { date: '20251001' }], [SAMPLES, MIXED, { date: '20200101' }],
    [SAMPLES, MIXED, { client: portal(SAMPLES, { paceMs: 6000 }), budgetMs: 10000 }], [SAMPLES, MIXED, { client: portal(SAMPLES, { fail: () => new RadaError('network', 'немає зв’язку') }) }],
    [SAMPLES, MIXED, { client: savedPortal(SAMPLES), table: MIXED_TABLE }], [CAVEATS, WITH_CAVEATS, { client: savedPortal(CAVEATS) }],
    [CAVEATS, [ORDER_HEAD, '1) пункт 4 виключити.', 'У зв’язку з цим пункти 5–12 вважати відповідно пунктами 4–11;', '2) пункт 20 виключити;', '3) пункт 5 переставити;', '4) у пункті 10 слова «немає таких» виключити.'].join('\n')],
  ]) {
    for (const [kind, list] of Object.entries(recordsOf(await run(w, text, o)))) for (const x of list) for (const k of Object.keys(x)) (seen[kind] ||= new Set()).add(k);
  }
  assert.deepEqual(Object.keys(seen).sort(), Object.keys(REPORT_FIELDS).sort(), 'кожен вид записів трапився');
  for (const [kind, keys] of Object.entries(seen)) {
    const unknown = [...keys].filter((k) => !Object.hasOwn(REPORT_FIELDS[kind], k));
    assert.deepEqual(unknown, [], `${kind}: додайте поле в REPORT_FIELDS і скажіть про нього у звіті`);
  }
});

test('кількість зв’язків не звірено з карткою акта — причину названо, а зміна не «без зауважень»', async () => {
  const res = await run(SAMPLES, [ORDER_HEAD, '1) пункт 12 виключити.'].join('\n'));
  assert.equal(projectView(res).counts.clean, 1, 'передумова: з повною карткою зауважень немає');
  for (const e of res.eff.acts) e.linked.inCard = null;
  const v = projectView(res);
  assert.equal(v.counts.clean, 0);
  assert.match(selfOf(projectText(v)), /Посилання з інших актів\*\* на пункт 12: .*кількість зв'язків не звірено з карткою акта.*Висновку «ніхто не посилається» робити не можна/);
});

test('застереження, якого звіт не знає, не дає нічому стати «без зауважень»', async () => {
  const text = [ORDER_HEAD, '1) у пункті 3 слова «за заявою» виключити.', 'Статтею 3 Закону України «Про облік зразків» визначено, що «Відомості про зразки є відкритими».'].join('\n');
  const table = [...TABLE_HEAD, '4. Заява розглядається безоплатно.\t4. Заява розглядається безоплатно.'].join('\n');
  const fresh = () => run(SAMPLES, text, { table });
  const plain = projectText(projectView(await fresh()));
  assert.match(cleanOf(plain), /рядок 2/);
  assert.match(cleanOf(plain), /статті й пункти в текстах актів є \(1\)/);
  assert.match(cleanOf(plain), /Цитати збігаються з офіційним текстом \(1\)/);
  const NEW = 'зовсім нове застереження';
  for (const [name, put, gone] of [
    ['елемент', (r) => (r.refs.rows.find((x) => x.elements).elements[0].novelty = NEW), /статті й пункти/],
    ['зміна', (r) => (r.rep.results[0].r.novelty = NEW), /рядок 2/],
    ['цитата', (r) => (r.refs.quotes[0].result.novelty = NEW), /Цитати збігаються/],
    ['акт у посиланнях', (r) => ([...r.refs.acts.values()][0].novelty = NEW), /Обидва згадані акти/],
    ['згадка акта', (r) => (r.refs.rows[0].m.novelty = NEW), /Обидва згадані акти/],
    ['зауваження до акта', (r) => r.refs.rows[0].r.issues.push(NEW), /Обидва згадані акти/],
    ['змінюваний акт', (r) => ([...r.rep.acts.values()][0].novelty = NEW), /рядок 2/],
    ['таблиця', (r) => (r.rep.table.blocks[0].result.novelty = NEW), /усі абзаци \(\d+\) збігаються/],
    ['верхній рівень: посилання', (r) => (r.refs.novelty = [{ line: 3, note: NEW }]), null],
    ['верхній рівень: зміни', (r) => (r.rep.novelty = [NEW]), null],
    ['верхній рівень: наслідки', (r) => (r.eff.novelty = NEW), null],
    ['верхній рівень: таблиця', (r) => (r.rep.table.novelty = [{ line: 2, note: NEW }]), null],
    ['невідомий стан цитати', (r) => Object.assign(r.refs.quotes[0].result, { status: 'novelty' }), /Цитати збігаються/],
  ]) {
    const res = await fresh();
    put(res);
    const t = projectText(projectView(res));
    assert.match(selfOf(t), name === 'невідомий стан цитати' ? /сервер позначив її/ : new RegExp(NEW), `${name}\n${t}`);
    if (gone) {
      assert.match(cleanOf(plain), gone, `${name}: передумова — без застереження це було б у «Без зауважень»`);
      assert.doesNotMatch(cleanOf(t), gone, name);
    }
    assert.doesNotMatch(head(t), /зауважень у сервера немає/, name);
  }
});

// ─── 10. «Змін не знайдено» — лише коли їх справді немає ───────────────────

const missedLines = (...text) => missedChanges(text.join('\n'), parseInstructions(text.join('\n')).instructions).map((x) => x.line);
const ACT_9101 = 'затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101';

test('назва акта не впливає на відповідь: «дозволів», «нормативно-правових», «слідчих» — не «може» й не «право»', async () => {
  for (const name of [
    'Порядку видачі дозволів на зберігання зразків', 'Порядку обліку нормативно-правових актів', 'Порядку надання правової допомоги', 'Порядку взаємодії правоохоронних органів', 'Положення про міграційну картку',
    'Порядку роботи слідчих підрозділів', 'Порядку реалізації права на відшкодування', 'Порядку визначення осіб, які мають право на зразки', 'Положення про орган, що може скасувати рішення',
    'Порядку, за яким орган зобов’язаний вилучити зразок', 'Порядку визначення строку, протягом якого можуть подати заяву', 'Порядку забезпечення можливості доступу', 'Порядку допуску осіб, яким дозволено відвідування',
  ]) {
    for (const tail of ['визнати таким, що втратив чинність', 'скасувати', 'вилучити']) {
      assert.deepEqual(missedLines(`2. Пункт 5 ${name}, ${ACT_9101}, ${tail}.`), [1], `${name} — ${tail}`);
    }
    assert.deepEqual(missedLines(`2. Визнати таким, що втратив чинність, пункт 5 ${name}, ${ACT_9101}.`), [1], name);
    // Без реквізитів назву закінчує лише кома.
    assert.deepEqual(missedLines(`2. Пункт 5 ${name}, визнати таким, що втратив чинність.`), [1], `без реквізитів: ${name}`);
  }
  const { v, t } = await check(CAVEATS, `2. Пункт 5 Порядку видачі дозволів на зберігання зразків, ${ACT_9101}, визнати таким, що втратив чинність.`);
  assert.deepEqual([v.counts.unparsed, v.counts.missed], [1, 0]);
  assert.match(head(t), /без зауважень — 0 змін з 1/);
  assert.doesNotMatch(t, /змін до інших актів сервер не впізнав/);
});

test('правило самого проєкту — не зміна: «може скасувати», «має право вилучити», «зобов’язаний зупинити дію»', () => {
  for (const rule of [
    'Тестовий орган може скасувати рішення, прийняте відповідно до пункту 5 цього Порядку.', 'Тестовий орган має право вилучити зразок відповідно до пункту 5 цього Порядку.', 'Орган не має права скасувати рішення за пунктом 5.',
    'Орган зобов’язаний зупинити дію дозволу згідно з пунктом 5.', "Орган зобов'язаний зупинити дію дозволу згідно з пунктом 5.", 'Органи можуть відмовити в дозволі, зупинити або скасувати рішення за пунктом 5.',
    'Органу дозволяється вилучити зразок, зазначений у пункті 5.', 'Забороняється скасувати рішення за пунктом 5.', 'Орган може, крім випадків, визначених пунктом 5, скасувати рішення.',
    `Орган може у порядку, визначеному постановою Кабінету Міністрів України від 1 березня 2023 р. № 9101, скасувати рішення.`,
    'Порядок визначає випадки, у яких орган може визнати дозвіл таким, що втратив чинність.', 'Комісія, яка розглядає скаргу, повинна скасувати рішення за пунктом 5.', 'Слід вилучити зразок, зазначений у пункті 5.',
    'У разі порушення вимог пункту 5 цього Порядку рішення скасувати.',
  ]) assert.deepEqual(missedLines(`5. ${rule}`), [], rule);
});

test('теперішній і майбутній час: «втрачають чинність постанови …», ціль — і після дієслова; про сам проєкт — не зміна', () => {
  const act = 'Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  for (const change of [
    `Визнати таким, що втрачає чинність, пункт 5 Порядку ведення реєстру зразків, ${ACT_9101}.`, `Визнати такою, що втратить чинність з 1 січня 2030 року, постанову ${act}.`,
    `З дня набрання чинності цією постановою втрачають чинність постанови ${act}.`, `Постанова ${act} втрачає чинність.`, `З 1 січня 2030 року постанова ${act} втрачає чинність.`,
    `Втрачає чинність з 1 січня 2030 року постанова ${act}.`, `Ця постанова набирає чинності з дня її опублікування, а постанова ${act} втрачає чинність.`,
    `Відповідно до статті 5 цього Закону втрачає чинність постанова ${act}.`, `Пункт 5 Порядку ведення реєстру зразків, ${ACT_9101}, втрачає чинність.`, `Порядок ведення реєстру зразків, ${ACT_9101.replace('ого', 'ий')}, втрачає чинність.`,
    `Вважаються такими, що втратили чинність, постанови ${act}.`, `Постанова Кабінету Міністрів України від 12 березня 2024 р. N 9102 втрачає чинність.`, 'З дня набрання чинності цим Законом втрачають чинність:',
  ]) assert.deepEqual(missedLines(`3. ${change}`), [1], change);
  for (const own of [
    'Ця постанова втрачає чинність 1 січня 2030 року.', 'Ця постанова, крім пункту 5, втрачає чинність 1 січня 2030 року.', 'Пункт 5 цієї постанови втрачає чинність 1 січня 2030 року.', 'Втрачає чинність цей Закон через рік.',
    'Ця постанова втрачає чинність з дня набрання чинності Законом України від 5 травня 2026 р. № 9105.', 'Ця постанова набирає чинності з дня її опублікування і втрачає чинність 1 січня 2030 року.',
    'Дозвіл, виданий відповідно до пункту 5 цього Порядку, втрачає чинність через рік.', 'У разі порушення вимог пункту 5 цього Порядку дозвіл втрачає чинність.', 'Дозвіл вважається таким, що втратив чинність, через рік.',
  ]) assert.deepEqual(missedLines(`3. ${own}`), [], own);
});

test('«Установити, що пункт 3 … втрачає чинність» — зміна: «що» тут не починає підрядного речення про щось інше', () => {
  const act = 'Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  for (const change of [
    `Установити, що пункт 3 Порядку ведення реєстру зразків, ${ACT_9101}, втрачає чинність з 1 січня 2030 року.`,
    `Встановити, що з 1 січня 2030 року втрачає чинність пункт 3 Порядку ведення реєстру зразків, ${ACT_9101}.`,
    `Визначити, що постанова ${act} втрачає чинність з 1 січня 2030 року.`, `Установити що постанови ${act} втрачають чинність.`,
    'Установити, що абзац другий пункту 4 Порядку ведення реєстру зразків втрачає чинність.',
  ]) assert.deepEqual(missedLines(`3. ${change}`), [1], change);
  for (const own of [
    'Установити, що дозвіл, виданий відповідно до пункту 5 цього Порядку, втрачає чинність через рік.', 'Установити, що ця постанова втрачає чинність 1 січня 2030 року.',
    'Установити, що пункт 5 цієї постанови втрачає чинність 1 січня 2030 року.', 'Установити, що орган може скасувати рішення, прийняте відповідно до пункту 5 Порядку.',
  ]) assert.deepEqual(missedLines(`3. ${own}`), [], own);
});

test('акт названо інакше, ніж «постанова» чи «порядок»; «призупинити»; дата перед назвою акта; одна дія — двічі в рядку', () => {
  const act = 'Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  for (const change of [
    `Державна цільова програма розвитку, затверджена постановою ${act}, втрачає чинність.`, `Вимоги до зразків, затверджені постановою ${act}, втрачають чинність.`,
    `Призупинити дію пункту 5 Порядку ведення реєстру зразків, ${ACT_9101}.`, `Втрачає чинність з дня набрання чинності цією постановою наказ ${act}.`,
  ]) assert.deepEqual(missedLines(`3. ${change}`), [1], change);
  // Розбір показав одну зміну цього рядка — друга, такими самими словами, не зникає.
  const twice = '1) пункти 5 і 6 визнати такими, що втратили чинність; визнати такими, що втратили чинність, пункти 8 і 9.';
  assert.equal(missedChanges(twice, [{ line: 1, raw: 'пункти 5 і 6 визнати такими, що втратили чинність', op: null }]).length, 1);
});

test('«Ця постанова набирає чинності …, одночасно втрачає чинність постанова …» — друга частина не про сам проєкт', () => {
  const act = 'Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  for (const change of [
    `Ця постанова набирає чинності з дня її опублікування, одночасно втрачає чинність постанова ${act}.`,
    `Ця постанова набирає чинності з 1 січня 2030 року, і з цієї дати втрачають чинність постанови ${act}.`,
    `Цей Порядок діє до 1 січня 2030 року, після чого втрачає чинність постанова ${act}.`,
  ]) assert.deepEqual(missedLines(`2. ${change}`), [1], change);
  for (const own of ['Ця постанова набирає чинності з дня її опублікування і втрачає чинність 1 січня 2030 року.', 'Ця постанова втрачає чинність з дня набрання чинності Законом України від 5 травня 2026 р. № 9105.'])
    assert.deepEqual(missedLines(`2. ${own}`), [], own);
});

test('зміни «що додаються», а додатка немає: про це сказано, хоч би які зміни були нижче', async () => {
  const act = 'постанови Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  const other = [`2. ${ORDER_HEAD}`, '1) пункт 12 виключити.'];
  for (const head of [`1. Внести зміни до ${act}, що додаються.`, `1. Затвердити зміни до ${act}, що додаються.`, `1. Затвердити зміни, що вносяться до ${act}, що додаються.`]) {
    const { v, t } = await check(SAMPLES, [head, ...other].join('\n'));
    assert.ok(v.self.some((x) => ['missed', 'unrecognized', 'annexed'].includes(x.kind) && x.lines.includes(1)), `${head}\n${t}`);
    assert.doesNotMatch(t, /зауважень у сервера немає/);
  }
  // Додаток є — зайвого рядка немає.
  assert.deepEqual(missedLines(`1. Внести зміни до ${act}, що додаються.`, 'ЗМІНИ, що вносяться до постанови Кабінету Міністрів України від 12 березня 2024 р. № 9102', '1. Пункт 5 виключити.'), []);
  for (const title of ['ЗМІНИ ДО ПОРЯДКУ ВЕДЕННЯ РЕЄСТРУ', 'ЗМІНИ до Порядку ведення реєстру зразків', 'ЗМІНА, що вноситься до Порядку ведення реєстру зразків', 'З М І Н И', 'ЗМІНИ щодо ведення реєстру', 'Зміни до Порядку ведення реєстру зразків', 'Зміни'])
    assert.deepEqual(missedLines(`1. Внести зміни до ${act}, що додаються.`, title, '1. Пункт 5 виключити.'), [], title);
  assert.deepEqual(missedLines(`1. Внести зміни до ${act}, що додаються.`, '2. Зміни до Порядку набирають чинності з 1 січня 2030 року.', `3. ${ORDER_HEAD}`, '1) пункт 12 виключити.'), [1]);
  assert.deepEqual(missedLines('1. Затвердити Порядок внесення змін до реєстру зразків, що додається.'), []);
});

test('додатків передано менше, ніж названо: список «Затвердити такі, що додаються:», два пункти, пояснювальна записка', () => {
  const [a, b] = ['9102', '9103'].map((n) => `постанови Кабінету Міністрів України від 12 березня 2024 р. № ${n}`);
  const annex = ['ЗМІНИ, що вносяться до Порядку ведення реєстру зразків', '1. Пункт 5 виключити.'];
  assert.deepEqual(missedLines('1. Затвердити такі, що додаються:', 'Порядок обліку зразків;', `зміни, що вносяться до ${a}.`, `2. ${ORDER_HEAD}`, '1) пункт 12 виключити.'), [3]);
  assert.deepEqual(missedLines('1. Затвердити такі, що додаються:', 'Порядок обліку зразків;', `зміни, що вносяться до ${a}.`, ...annex), []);
  for (const item of [`2) Зміни до ${a}.`, `Зміни до ${a}.`]) {
    assert.deepEqual(missedLines('1. Затвердити такі, що додаються:', '1) Порядок обліку зразків;', item, `2. ${ORDER_HEAD}`, '1) пункт 12 виключити.'), [3], item);
    assert.deepEqual(missedLines('1. Затвердити такі, що додаються:', '1) Порядок обліку зразків;', item, 'Зміни до Порядку ведення реєстру зразків', '1. Пункт 5 виключити.'), [], item);
  }
  assert.deepEqual(missedLines(`1. Внести зміни до ${a}, що додаються.`, `2. Внести зміни до ${b}, що додаються.`, ...annex), [1, 2], 'який саме не передано, сервер не знає');
  assert.deepEqual(missedLines(`1. Внести зміни до ${a}, що додаються.`, `2. Внести зміни до ${b}, що додаються.`, ...annex, ...annex), []);
  assert.deepEqual(missedLines(`1. Внести зміни до ${a}, що додаються.`, 'Зміни до Методики передбачають спрощення обліку зразків.'), [1]);
});

test('«викласти в такій редакції:» без номера чи після незакритої лапки — не зникає', () => {
  const head = `1. ${ORDER_HEAD}`;
  const free = [head, 'пункт 3 викласти в такій редакції:', '«3. Перше речення.', 'Друге речення.»;', 'пункт 5 викласти в такій редакції:', '«5. Облік веде орган.»;', 'пункт 8 виключити.'];
  const open = [head, '1) пункт 3 викласти в такій редакції:', '«3. Перше речення.;', '2) пункт 5 викласти в такій редакції:', '«5. Облік веде орган.»;', '3) пункт 8 виключити.'];
  for (const [text, lines] of [[free, [2, 5, 7]], [open, [2, 4, 6]]]) {
    const seen = [...parseInstructions(text.join('\n')).instructions.map((x) => x.line), ...missedLines(...text)];
    for (const n of lines) assert.ok(seen.includes(n), `рядок ${n} «${text[n - 1]}» не показано ні розбором, ні тут: ${seen}`);
  }
  assert.deepEqual(missedLines(head, '1) у пункті 12:', 'в абзаці першому слово «зразок» виключити;').filter((n) => n === 2), [], 'заголовок без дії — не зміна');
});

test('довгий рядок ріжемо лише між реченнями: «з 1 січня 2027 р.» не відриває зміну від дієслова', () => {
  const act = 'Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  for (const change of [`Визнати з 1 січня 2027 р. такою, що втратила чинність, постанову ${act}.`, `Зупинити з 1 січня 2027 р. дію постанови ${act}.`])
    for (let pad = 2700; pad <= 3100; pad += 7) {
      const text = `${'Орган розглядає заяву. '.repeat(140).slice(0, pad - 1)}. ${change} ${'Орган надсилає відповідь. '.repeat(60)}`;
      assert.equal(missedChanges(text, []).length, 1, `${change.slice(0, 40)}, зсув ${pad}`);
    }
});

test('дуже довгий текст не зупиняє сервер: 200 тисяч знаків — секунди; чого не переглянуто — сказано', async () => {
  const act = 'постанови Кабінету Міністрів України від 12 березня 2024 р. № 9102';
  const fill = (s, n = 195_000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  const texts = {
    'визнати × N': `1. ${fill('пункт 5 визнати таким, що втратив чинність; ')}`,
    'орган може × N': `1. Внести до ${act} такі зміни:\n${fill('Орган може змінити строк розгляду. ')}`,
    'орган може через кому': `1. Внести до ${act} такі зміни:\n${fill('у пункті 5 орган може змінити строк розгляду, ')}`,
    'перенести × N рядків': `1. Внести до ${act} такі зміни:\n${fill('1) перенести пункт 5 до розділу II;\n')}`,
    'заголовки × N': fill(`1. Внести до ${act} такі зміни:\n`),
    'звичайний текст одним рядком': `${fill('Орган розглядає заяву, перевіряє документи та надсилає відповідь заявнику; рішення приймає комісія. ')} Внести до ${act} такі зміни: пункт 5 виключити.`,
    'внести зміни глава як': fill('внести зміни глава як глава як '),
    'вилучити глава як': `вилучити ${fill('глава як ')}`,
    'вилучити глава × N': fill('вилучити глава як '),
    'перенести глава у блоці': `1. Внести до ${act} такі зміни:\n1) перенести ${fill('глава як ')}`,
    'вкладені лапки': `${'«а '.repeat(3000)}${'б» '.repeat(3000)}`, // більше — повільний уже сам розбір змін
    'одна літера в рядку': fill('а\n'),
    'може × N': `${fill('орган може розглянути, ')} скасувати наказ № 5`,
  };
  for (const [name, text] of Object.entries(texts)) {
    const { instructions } = parseInstructions(text);
    // Час процесора, а не годинник: на завантаженому комп'ютері він майже не росте.
    const started = process.cpuUsage();
    const found = missedChanges(text, instructions);
    const ms = Math.round(process.cpuUsage(started).user / 1000);
    if (process.env.SHOW_MS) console.log(`${name}: ${ms} мс, ${found.length}${found.some((x) => x.rest) ? ', не до кінця' : ''}`);
    assert.ok(ms < 6000, `${name}: ${ms} мс`); // на вільному комп'ютері — до 1,5 с
  }
  // Зміну в кінці довгого рядка видно: її або помічено, або сказано, що переглянуто не все.
  const tail = `${fill('Орган розглядає заяву та надсилає відповідь; ')} наказ Міністерства зразків України від 5 травня 2020 р. № 5 скасувати.`;
  assert.equal(missedChanges(tail, []).length, 1);
});

test('текст переглянуто не до кінця — звіт каже, з якого рядка, і не каже «зауважень немає»', async () => {
  const long = Array.from({ length: 60 }, () => 'вилучити глава як '.repeat(160)).join('.\n');
  const { v, t } = await check(SAMPLES, [`1. ${ORDER_HEAD}`, '1) пункт 12 виключити.', long].join('\n'));
  const item = v.self.find((x) => /^Текст від рядка \d+$/.test(x.title));
  assert.ok(item && item.lines[0] > 2, t.slice(0, 600));
  assert.match(t, /сервер тут не шукав\. Перевірте його частинами/);
  assert.doesNotMatch(t, /зауважень у сервера немає/);
  assert.equal(v.counts.missed, v.self.filter((x) => x.kind === 'missed').flatMap((x) => x.all || []).length); // сам цей рядок — не зміна
});

test('назву акта розірвано на рядки з великої літери: «Скасувати наказ / Міністерства …»', () => {
  assert.deepEqual(missedLines('3. Скасувати наказ', 'Міністерства зразків України від 5 травня 2020 р. № 5.'), [1]);
  assert.deepEqual(missedLines('3. Втрачає чинність постанова', 'Кабінету Міністрів України від 12 березня 2024 р. № 9102.'), [1]);
});

test('блок, у якому нічого не розібрано, помічено, навіть коли нижче є розібрані; підпункт, зниклий усередині блоку, — теж', async () => {
  const text = [`1. ${ORDER_HEAD}`, '1) перенести пункт 5 до розділу II;', `2. ${RULES_HEAD}`, '1) пункт 2 виключити.'];
  assert.deepEqual(missedLines(...text), [2]);
  const { v, t } = await check(SAMPLES, text.join('\n'));
  assert.deepEqual([v.counts.total, v.counts.unparsed, v.counts.missed], [2, 1, 0]);
  assert.match(head(t), /з 2\*\*$/);
  assert.match(selfOf(t), /рядок 2\*\* \(«перенести пункт 5 до розділу II/);
  // Змісту блоку не впізнано зовсім — називаємо сам заголовок.
  assert.deepEqual(missedLines(`1. ${ORDER_HEAD}`, 'Графа перша без змісту.', `2. ${RULES_HEAD}`, '1) пункт 2 виключити.'), [1]);
  assert.deepEqual(missedLines(`1. ${RULES_HEAD}`, '1) пункт 2 виключити;', `2. ${ORDER_HEAD}`, 'Графа перша без змісту.'), [3]);
  // Блок закінчує і наступний номер, а не лише наступне «Внести».
  assert.deepEqual(missedLines(`1. ${ORDER_HEAD}`, 'Графа перша без змісту.', `2. Визнати таким, що втратив чинність, пункт 2 Порядку знищення зразків, ${ACT_9101}.`), [1, 3]);
  assert.deepEqual(missedLines(`1. ${ORDER_HEAD}`, 'Графа перша без змісту.', '2. У Правилах зберігання зразків, затверджених постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9106:', '1) пункт 2 виключити.'), [1]);
  assert.deepEqual(missedLines(ORDER_HEAD, 'Графа перша без змісту.', 'У Правилах зберігання зразків, затверджених постановою Кабінету Міністрів України від 3 квітня 2022 р. № 9106:', '1) пункт 2 виключити.'), [1]);
  // Нумерація всередині блоку починається знову з «1.» — це ще той самий блок.
  assert.deepEqual(missedLines(`1. ${ORDER_HEAD}`, '1. Пункт 12 виключити.', '2. Пункт 11 виключити.'), []);
  // Серед розібраних.
  assert.deepEqual(missedLines(`1. ${ORDER_HEAD}`, '1) пункт 12 виключити;', '2) перенести пункт 5 до розділу II;', '3) у пункті 8:', 'абзац перший виключити.'), [3]);
  // Заголовок над кількома блоками й «зміни, що додаються» — не порожні блоки.
  assert.deepEqual(missedLines('1. Внести до постанов Кабінету Міністрів України такі зміни:', `1) ${ORDER_HEAD.replace('Внести', 'внести')}`, 'пункт 12 виключити;', `2) ${RULES_HEAD.replace('Внести', 'внести')}`, 'пункт 2 виключити.'), []);
  assert.deepEqual(missedLines(`1. ${ORDER_HEAD.replace('такі зміни:', 'зміни, що додаються.')}`, '2. Ця постанова набирає чинності з дня її опублікування.', 'ЗМІНИ,', 'що вносяться до Порядку ведення реєстру зразків', '1. Пункт 12 виключити.'), []);
});

test('одна зміна не рахується двічі, а друга в тому самому рядку не зникає', async () => {
  const start = `2. У пункті 5 Порядку ведення реєстру зразків, ${ACT_9101}, слова «за заявою» вилучити`;
  assert.deepEqual(missedLines(`${start}.`), []);
  const one = await check(SAMPLES, `${start}.`);
  assert.deepEqual([one.v.counts.total, one.v.counts.missed], [1, 0]);
  assert.doesNotMatch(one.t, /не розібрав 2/);
  // Другу розбір сховав у тому самому записі — показуємо її окремо й лише її слова.
  const text = `${start}, а пункт 6 визнати таким, що втратив чинність.`;
  const second = missedChanges(text, parseInstructions(text).instructions);
  assert.equal(second.length, 1);
  assert.match(second[0].text, /^(?:а )?пункт 6 визнати таким, що втратив чинність/);
  assert.deepEqual(missedLines(`${start}; пункт 6 скасувати; пункт 7 визнати таким, що втратив чинність.`), [], 'усі три розбір показує сам');
  // Дві пропущені в одному рядку — дві.
  assert.deepEqual(missedLines(`1. Скасувати наказ Міністерства зразків України від 5 травня 2020 р. № 5; визнати такою, що втратила чинність, постанову Кабінету Міністрів України від 12 березня 2024 р. № 9102.`), [1, 1]);
});

test('шум: «вважати недійсними» не про акт; доручення внести зміни до своїх актів', async () => {
  for (const s of ['Сертифікати, видані раніше, вважати недійсними.', 'Вважати недійсними сертифікати, видані за пунктом 5 цього Порядку.']) {
    assert.deepEqual(missedChanges(`4. ${s}`, []).length, 0, s);
  }
  assert.equal(missedChanges('4. Визнати нечинним пункт 5 Порядку ведення реєстру зразків.', []).length, 1);
  assert.equal(missedChanges('4. Наказ Міністерства зразків України від 5 травня 2020 р. № 5 вважати недійсним.', []).length, 1);
  const { v, t } = await check(SAMPLES, [ORDER_HEAD, '1) пункт 12 виключити.', '2. Міністерству зразків України у тримісячний строк внести зміни до своїх актів.'].join('\n'));
  assert.deepEqual([v.counts.total, v.counts.missed], [1, 0], t);
});

test('перенумерація: «попереднього пункту» — не зауваження, коли обидва пункти зсунулися разом', () => {
  const doc = parseStructure(['Порядок', '1. Перший пункт.', '2. Другий пункт.', '3. Вимоги попереднього пункту діють завжди.', '4. Четвертий пункт.'].join('\n'));
  const target = (num, to) => ({ kind: 'renumber', eId: locate(doc, `пункт ${num}`).eId, path: `пункт ${num}`, newLabel: `пункт ${to}`, hits: [] });
  const where = (...list) => relativeHits(doc, list).map((h) => h.where);
  assert.deepEqual(where(target(2, 3), target(3, 4), target(4, 5)), []);
  // Між ними тепер інший пункт, або зсунувся лише один із двох — посилання вказує не туди.
  assert.deepEqual(where(target(2, 3), target(3, 6)), ['пункт 3']);
  assert.deepEqual(where(target(2, 7)), ['пункт 3']);
});

// ─── Задача 155: таблиця і зміна, яку сервер не прив'язав до акта ──────────────────────────────────────────

const ACT_376 = 'Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376';
const P3_376 = locate(parseStructure(REGISTER.texts['376-2001-п@20251011']), 'пункт 3 порядку').text;
const P5_376 = locate(parseStructure(REGISTER.texts['376-2001-п@20251011']), 'пункт 5 порядку').text;
const P5_NEW = P5_376.replace('інформаційного фонду', 'вигаданого фонду');
// Рядок 2 («зазначеного Порядку» без реквізитів) сервер не прив'язує до жодного акта і не застосовує.
const UNBOUND = [
  `1. У пункті 3 ${ACT_376}, слова «методологічні принципи» замінити словами «методичні засади».`,
  '2. Пункт 5 зазначеного Порядку викласти в такій редакції:',
  `«${P5_NEW}».`,
].join('\n');
const UNBOUND_ROWS = [`${P3_376}\t${P3_376.replace('методологічні принципи', 'методичні засади')}`, `${P5_376}\t${P5_NEW}`];

test('таблиця: нова редакція до зміни, яку сервер не прив\'язав до акта, — у «Перевірити самостійно», а не «Узгодити таблицю»', async () => {
  const { v, t } = await check(REGISTER, UNBOUND, { table: [...REGISTER_HEAD, ...UNBOUND_ROWS].join('\n') });
  assert.ok(v.amendments.unrecognized.some((x) => x.line === 2 && !x.nreg), 'передумова: рядок 2 не прив\'язано');
  // Рядок 4 таблиці (п. 5) — не розбіжність; рядок 3 (п. 3) збігається.
  assert.ok(!v.fix.some((x) => x.tableLines.includes(4) || x.tableLines.includes(3)), JSON.stringify(v.fix));
  assert.doesNotMatch(t, /Узгодити таблицю з текстом змін/u);
  const table = v.self.find((x) => x.kind === 'table');
  assert.ok(table?.tableLines.includes(4));
  assert.match(table.text, /нову редакцію до змін, яких сервер не вніс, не звірено — рядок 4/u);
  // Без нерозібраного рядка та сама таблиця — розбіжність, як і досі.
  const plain = await check(REGISTER, UNBOUND.split('\n')[0], { table: [...REGISTER_HEAD, ...UNBOUND_ROWS].join('\n') });
  assert.ok(plain.v.fix.some((x) => x.tableLines.includes(4) && x.todo === 'Узгодити таблицю з текстом змін'));
});

test('таблиця без назви акта, проєкт містить неприв\'язані рядки змін: сказано, з яким актом звірено, і чому це треба перевірити', async () => {
  const { v } = await check(REGISTER, UNBOUND, { table: ['ПОРІВНЯЛЬНА ТАБЛИЦЯ', ...UNBOUND_ROWS].join('\n') });
  const table = v.self.find((x) => x.kind === 'table');
  assert.match(table.text, /звірив її з єдиним актом, який змінює проєкт \([^)]*\); перевірте, чи це той акт: проєкт містить рядки змін, які сервер не розібрав чи не прив'язав до акта/u);
  const plain = await check(REGISTER, UNBOUND.split('\n')[0], { table: ['ПОРІВНЯЛЬНА ТАБЛИЦЯ', ...UNBOUND_ROWS].join('\n') });
  assert.doesNotMatch(plain.v.self.find((x) => x.kind === 'table')?.text || '', /не розібрав чи не прив'язав/u);
});

test('помилка в документі, щодо якого сервер не певен, — у «Виправити» з тим самим застереженням про документ наприкінці', async () => {
  const { v, t } = await check(REGISTER, [
    'Кабінет Міністрів України постановляє:',
    'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, зміни, що додаються.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'ЗМІНИ, що вносяться до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним у вигаданих органах',
    '1. У пункті 3 слова «вигадані неіснуючі слова» замінити словами «інші слова».',
    '2. Пункт 99 виключити.',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['no_words', 'no_element'], t);
  const rows = t.split('\n').filter((l) => /^\| \d/.test(l));
  assert.equal(rows.length, 2, t);
  for (const row of rows) assert.match(row, /Перевірте, чи це той документ: у заголовку документа змін — «Порядку ведення .* користування ним у вигаданих органах», у постанові — «Порядку ведення .* користування ним»/);
  // Застереження не повторюється «сервер має до цього застереження» і не губиться серед підказок.
  assert.doesNotMatch(t, /має до цього застереження/);
});

test('документ «перевірте, чи це той документ»: слова, які вже змінила попередня зміна того самого документа, — «їх уже змінює попередня зміна», а не «слів немає»', async () => {
  const { v, t } = await check(REGISTER, [
    'Кабінет Міністрів України постановляє:',
    'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, зміни, що додаються.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'ЗМІНИ, що вносяться до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним у вигаданих органах',
    '1. У пункті 3 слова «методологічні принципи» замінити словами «методичні засади».',
    '2. У пункті 3 слова «методологічні принципи» виключити.',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element', 'no_words'], t);
  const row = t.split('\n').find((l) => /^\| \d/.test(l) && /рядок 7/.test(l));
  assert.ok(row, t);
  assert.match(row, /Слова «методологічні принципи» є в чинному тексті, але їх уже змінює попередня зміна цього проєкту \(рядок 6\)/);
  assert.match(row, /Узгодити ці зміни між собою/);
  assert.match(row, /Перевірте, чи це той документ/);
});

test('зміна з іншого документа змін, що залежить від змін «перевірте, чи це той документ», — пояснення з рядками, а не з номерами змін', async () => {
  const { v, t } = await check(REGISTER, [
    'Кабінет Міністрів України постановляє:',
    'Внести до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376, зміни, що додаються.',
    'ЗАТВЕРДЖЕНО',
    'постановою Кабінету Міністрів України',
    'ЗМІНИ, що вносяться до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним у вигаданих органах',
    '1. У пункті 3 слова «методологічні принципи» замінити словами «методичні засади».',
    'ЗМІНИ, що вносяться до Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376',
    '1. У пункті 3 слова «методологічні принципи» виключити.',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element'], t);
  assert.match(selfOf(t), /лише без попередніх змін у рядку 6, яких сервер не вніс/);
  assert.doesNotMatch(t, /змін № \d/);
});

test('розділ, названий заголовком, і абзац без частини: у звіті — потрібне місце, а номер зміни — рядком (#279)', async () => {
  const w = world([...ACTS,
    { dokid: 220, nreg: '9120-2023-п', title: 'Про затвердження Порядку обліку вуликів', date: '20230505', num: '9120', editions: { 20240101: [
      'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 5 травня 2023 р. № 9120', 'Про затвердження Порядку обліку вуликів', 'Кабінет Міністрів України постановляє:',
      '1. Затвердити Порядок обліку вуликів, що додається.', "Прем'єр-міністр України ТЕСТ", 'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 5 травня 2023 р. № 9120',
      'ПОРЯДОК', 'обліку вуликів', 'I. Загальні положення', '1. Порядок визначає облік.', 'II. Облік', '2. Облік ведуть щороку.', 'III. Звітність', '3. Звіт подають щороку.',
    ] } },
    { dokid: 221, nreg: '9121-20', title: 'Про вигадані пасіки', date: '20200505', num: '9121-IX', law: true, editions: { 20250101: [
      'ЗАКОН УКРАЇНИ', 'Про вигадані пасіки', 'Стаття 7. Облік', '1. Облік ведуть.', '2. Облік безоплатний.', '3. Дані містять:', 'назву пасіки;', 'адресу пасіки;', 'кількість вуликів.',
    ] } },
  ]);
  const { v, t } = await check(w, [
    'Кабінет Міністрів України постановляє:',
    '1. Внести до розділу «Облік» Порядку обліку вуликів, затвердженого постановою Кабінету Міністрів України від 5 травня 2023 р. № 9120, такі зміни:',
    'доповнити пунктом 2-1 такого змісту:', '«2-1. Облік безоплатний.».',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => [x.status, x.element]), [['ok', v.amendments.items[0].element]], t);
  assert.match(v.amendments.items[0].element, /розділ[уі]? II/u, t);
  const law = await check(w, [
    'Верховна Рада України постановляє:', 'I. Внести до статті 7 Закону України «Про вигадані пасіки» такі зміни:',
    '1) в абзаці другому частини третьої слово «назву» замінити словом «ім’я»;', '2) абзац третій виключити;', '3) в абзаці четвертому слово «кількість» замінити словом «число».',
  ].join('\n'));
  assert.deepEqual(law.v.amendments.items.map((x) => x.status), ['ok', 'check_element', 'ok'], law.t);
  assert.match(law.t, /зміна в рядку 3 перед нею/u);
  assert.doesNotMatch(law.t, /№ 1(?!\d)/u);
});

test('документ в акті зветься інакше, додаток — до іншого документа: у звіті «перевірте, чи це той документ» з обома назвами (#175, #176)', async () => {
  const w = world([...ACTS,
    { dokid: 222, nreg: '9122-2023-п', title: 'Про вигадані вулики', date: '20230505', num: '9122', editions: { 20240101: [
      'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 5 травня 2023 р. № 9122', 'Про вигадані вулики', 'Кабінет Міністрів України постановляє:',
      '1. Затвердити Порядок обліку вуликів і Положення про облік пасік, що додаються.', "Прем'єр-міністр України ТЕСТ",
      'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 5 травня 2023 р. № 9122', 'ПОРЯДОК', 'обліку вуликів', 'і рамок', '1. Порядок визначає облік.', '2. Облік ведуть щороку.',
      'Додаток 1', 'до Порядку обліку вуликів і рамок', 'ПЕРЕЛІК', 'вуликів', '1. Дерев’яний.', '2. Глиняний.',
      'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 5 травня 2023 р. № 9122', 'ПОЛОЖЕННЯ', 'про облік пасік', '1. Положення визначає облік.', '2. Пасіку обліковують.',
    ] } },
  ]);
  const by = 'постановою Кабінету Міністрів України від 5 травня 2023 р. № 9122';
  const { v, t } = await check(w, [
    'Кабінет Міністрів України постановляє:',
    `1. У Порядку обліку вуликів, затвердженому ${by}:`, 'пункт 2 виключити.',
    `2. У Положенні про облік пасік, затвердженому ${by}:`, '1) пункт 2 виключити;', '2) у додатку 1 до Положення:', 'пункт 1 виключити.',
  ].join('\n'));
  assert.deepEqual(v.amendments.items.map((x) => x.status), ['check_element', 'ok', 'check_element'], t);
  assert.match(t, /«Порядку обліку вуликів», в офіційному тексті акта — «Порядок обліку вуликів і рамок»/u);
  assert.match(t, /«додаток 1 до Положення про облік пасік», в офіційному тексті акта — «додаток 1 до Порядку обліку вуликів і рамок»/u);
});
