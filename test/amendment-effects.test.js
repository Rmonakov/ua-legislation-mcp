// check_amendment_effects (етап 0.2д, пункт 2): посилання на елементи, які проєкт виключає, перенумеровує чи викладає наново.
// Без мережі: усі акти, номери й тексти — вигадані (номери постанов 9001… не існують); зв'язки — рядки у форматі links.csv.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../src/index-store.js';
import { checkAmendmentEffects, effectsText, effectsView, relativeHits } from '../src/amendment-effects.js';
import { reportText, reportView, checkAmendments } from '../src/check-amendments.js';
import { parseLinks } from '../src/links.js';
import { RadaError } from '../src/rada-client.js';
import { locate, parseStructure } from '../src/structure.js';
import { ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const DOC_TXT = [
  '101\t9001-2023-п\tПро затвердження Порядку ведення реєстру зразків\t5\t2\t2:20230301:9001\t\t0\t20250605',
  '102\t9002-2024-п\tПро затвердження Методики оцінювання зразків\t5\t2\t2:20240312:9002\t\t0\t20260312',
  '103\t9003-2025-п\tПро затвердження форми заяви про внесення зразка\t5\t2\t2:20250202:9003\t\t0\t20260202',
  '104\t9004-2019-п\tПро затвердження тимчасового порядку (втратив чинність)\t1\t2\t2:20190101:9004\t\t0\t20200101',
  '105\t9005-2022-п\tПро затвердження Плану заходів щодо реєстру зразків\t5\t2\t2:20220505:9005\t\t0\t20220505',
  '106\t9006-2026-п\tПро внесення змін до Порядку ведення реєстру зразків\t5\t2\t2:20260101:9006\t\t0\t20260101',
].join('\r\n');

const TARGET = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 1 березня 2023 р. № 9001',
  'Київ',
  'Про затвердження Порядку ведення реєстру зразків',
  'Кабінет Міністрів України постановляє:',
  '1. Затвердити Порядок ведення реєстру зразків, що додається.',
  '2. Тестовому міністерству забезпечити внесення зразків у строк, визначений пунктом 5 Порядку, затвердженого цією постановою.',
  "Прем'єр-міністр України ТЕСТ",
  'ЗАТВЕРДЖЕНО',
  'постановою Кабінету Міністрів України',
  'від 1 березня 2023 р. № 9001',
  'ПОРЯДОК',
  'ведення реєстру зразків',
  '1. Цей Порядок визначає тестові правила ведення реєстру зразків.',
  '2. Реєстр веде тестовий орган.',
  '3. Зразки вносяться до реєстру за заявою.',
  '4. Заява розглядається безоплатно.',
  "5. Зразок вноситься до реєстру протягом п'яти робочих днів.",
  '6. Строк, визначений пунктом 5 цього Порядку, може бути продовжено.',
  // Примітка в дужках, розірвана на два рядки (так буває в текстах бази): парсер бере її рядки як текст пункту.
  '(Пункт 6 із змінами, внесеними відповідно до пункту 5;',
  'в редакції Постанови КМ № 9006 від 01.01.2026)',
  '7. Відомості реєстру відкриті.',
  '8. Форму заяви затверджує тестовий орган.',
  '9. Заява за формою, зазначеною в пункті 8, подається особисто.',
  '10. Реєстр ведеться в електронній формі.',
  '11. Відомості оновлюються щодня.',
  '12. Зразок виключається з реєстру за рішенням тестового органу.',
].join('\n');

const METHOD = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 12 березня 2024 р. № 9002',
  'Про затвердження Методики оцінювання зразків',
  'Кабінет Міністрів України постановляє:',
  '1. Затвердити Методику оцінювання зразків, що додається.',
  "Прем'єр-міністр України ТЕСТ",
  'ЗАТВЕРДЖЕНО',
  'постановою Кабінету Міністрів України',
  'від 12 березня 2024 р. № 9002',
  'МЕТОДИКА',
  'оцінювання зразків',
  '1. Ця Методика визначає тестові правила оцінювання.',
  '2. Оцінювання проводиться після виключення зразка відповідно до пункту 12 та за заявою, поданою згідно з пунктом 3 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001.',
  '3. Оцінювання завершується у строк, визначений пунктом 5 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001.',
  '{Пункт 4 виключено на підставі Постанови КМ № 9001 від 01.03.2023}',
].join('\n');

const FORM = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 2 лютого 2025 р. № 9003',
  'Про затвердження форми заяви про внесення зразка',
  '1. Затвердити форму заяви, передбачену пунктом 8 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001.',
  '2. Ця постанова набирає чинності з дня її опублікування.',
].join('\n');

const PLAN = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 5 травня 2022 р. № 9005',
  'Про затвердження Плану заходів щодо реєстру зразків',
  '1. Затвердити План заходів, спрямованих на виконання постанови Кабінету Міністрів України від 1 березня 2023 р. № 9001.',
].join('\n');

// Акт, що сам змінював Порядок: згадка пункту 5 — інструкція змін, а не посилання.
const AMENDING = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 1 січня 2026 р. № 9006',
  'Про внесення змін до Порядку ведення реєстру зразків',
  '1. Пункт 5 Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001, викласти в такій редакції: «5. Зразок вноситься до реєстру протягом п\'яти робочих днів.»',
].join('\n');

const card = (nreg, title, ed, extra = {}) => ({ nreg, nazva: title, status: 5, poddat: Number(ed), types: '2', org: 2, eds: [{ datred: Number(ed) }], ...extra });
const CARDS = {
  // Картка рахує 5 документів, що посилаються (вид 6); у links.csv — лише 4 з них.
  '9001-2023-п': card('9001-2023-п', 'Про затвердження Порядку ведення реєстру зразків', '20250605', { dokid: 101, links: '1000##6:5#' }),
  '9002-2024-п': card('9002-2024-п', 'Про затвердження Методики оцінювання зразків', '20260312'),
  '9003-2025-п': card('9003-2025-п', 'Про затвердження форми заяви про внесення зразка', '20260202'),
  '9005-2022-п': card('9005-2022-п', 'Про затвердження Плану заходів щодо реєстру зразків', '20220505'),
  '9006-2026-п': card('9006-2026-п', 'Про внесення змін до Порядку ведення реєстру зразків', '20260101'),
};
const TEXTS = {
  '9001-2023-п@20250605': TARGET,
  '9002-2024-п@20260312': METHOD,
  '9003-2025-п@20260202': FORM,
  '9005-2022-п@20220505': PLAN,
  '9006-2026-п@20260101': AMENDING,
};
// 102, 103, 105, 106 посилаються на 101; 104 — нечинний; 777 — немає в переліку документів; 101 → 102 — у зворотний бік.
const LINKS = parseLinks(Buffer.from(['from,to,typ,vid', '102,101,p,6', '103,101,p,6', '105,101,p,6', '106,101,p,6', '106,101,p,1', '104,101,p,6', '777,101,p,6', '101,102,p,6'].join('\n')));

function makeIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-eff-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(DOC_TXT));
  return idx;
}
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };

function stubClient({ clock, perRequestMs = 0, failText = null, failErr = null } = {}) {
  const requests = [];
  const got = new Set();
  const hit = (key) => {
    if (got.has(key)) return;
    requests.push(key);
    got.add(key);
    if (clock) clock.t += perRequestMs;
  };
  return {
    requests,
    estimateWaitMs: () => 0,
    peekCard: (n) => (got.has(`card ${n}`) ? CARDS[n] : null),
    hasText: (n, ed) => got.has(`text ${n}@${ed}`),
    async getCard(n) {
      hit(`card ${n}`);
      if (!CARDS[n]) throw new RadaError('not_found', `Документ з кодом «${n}» не знайдено в базі.`);
      return CARDS[n];
    },
    async getText(n, ed) {
      if (failText === n) throw failErr || new RadaError('daily_limit', 'Досягнуто добового ліміту запитів до порталу.');
      hit(`text ${n}@${ed}`);
      const t = TEXTS[`${n}@${ed}`];
      if (!t) throw new RadaError('not_found', `немає тексту ${n}@${ed}`);
      return { text: t, edition: ed };
    },
  };
}

const PROJECT = [
  'ЗМІНИ, що вносяться до Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001',
  '1. Пункт 5 виключити.',
  '2. У зв\'язку з цим пункти 6–12 вважати відповідно пунктами 5–11.',
  '3. Пункт 3 викласти в такій редакції:',
  '«3. Зразки вносяться до реєстру за заявою, поданою в електронній формі.»',
].join('\n');

const run = (opts = {}) => {
  const index = makeIndex();
  const client = opts.client || stubClient();
  return checkAmendmentEffects({ text: opts.text || PROJECT, client, index, links: { table: LINKS }, linksState: opts.linksState || 'ready', dicts: DICTS, ...opts.extra });
};

test('наслідки змін: виключення, перенумерація, нова редакція — посилання в самому акті й в інших актах', async () => {
  const client = stubClient();
  const v = effectsView(await run({ client }));
  const a = v.acts[0];
  assert.equal(a.nreg, '9001-2023-п');
  const kinds = a.targets.map((t) => `${t.kind}:${t.element}`);
  assert.ok(kinds.includes('delete:Порядок ведення реєстру зразків → пункт 5'), kinds.join('; '));
  assert.ok(kinds.some((k) => k.startsWith('renumber:') && k.endsWith('пункт 8')));
  assert.ok(kinds.some((k) => k.startsWith('restate:') && k.endsWith('пункт 3')));
  assert.equal(a.targets.find((t) => t.eId.endsWith('point_12')).kind, 'renumber');

  const p5 = a.targets.find((t) => t.kind === 'delete');
  const p5hits = p5.hits.map((h) => `${h.self ? 'self' : h.nreg}|${h.where}`);
  // У постанові: «пунктом 5 Порядку, затвердженого цією постановою»; у Порядку — «пунктом 5 цього Порядку» (пункт 6).
  assert.ok(p5hits.includes('self|пункт 2'), p5hits.join('; '));
  assert.ok(p5hits.includes('self|Порядок ведення реєстру зразків → пункт 6'), p5hits.join('; '));
  assert.ok(p5hits.includes('9002-2024-п|Методика оцінювання зразків → пункт 3'), p5hits.join('; '));
  // Примітка в дужках «(Пункт 6 із змінами … пункту 5 …)» — не посилання.
  assert.equal(p5.hits.length, 3, p5hits.join('; '));
  // Інструкція змін в іншому акті («пункт 5 … викласти») — не посилання.
  assert.ok(!p5hits.some((h) => h.startsWith('9006-2026-п')));

  const p8 = a.targets.find((t) => t.kind === 'renumber' && t.eId.endsWith('point_8'));
  assert.equal(p8.newLabel, 'пункт 7');
  const p8hits = p8.hits.map((h) => `${h.self ? 'self' : h.nreg}|${h.where}`);
  // «у пункті 8» без назви документа в тексті Порядку — посилання на його ж пункт 8.
  assert.ok(p8hits.includes('self|Порядок ведення реєстру зразків → пункт 9'), p8hits.join('; '));
  assert.ok(p8hits.includes('9003-2025-п|пункт 1'), p8hits.join('; '));
  // «відповідно до пункту 12 та … згідно з пунктом 3 Порядку …» — перелік елементів одного акта.
  const p3 = a.targets.find((t) => t.kind === 'restate');
  assert.deepEqual(p3.hits.map((h) => h.nreg), ['9002-2024-п']);
  // Посилання з посиланням на редакцію і уривком.
  const h = p5.hits.find((x) => x.nreg === '9002-2024-п');
  assert.equal(h.link, 'https://zakon.rada.gov.ua/laws/show/9002-2024-п/ed20260312');
  assert.match(h.snippet, /пунктом 5 Порядку ведення реєстру зразків/);
  assert.ok(h.snippet.length <= 230);

  // Перелік неповний: картка рахує 5, у links.csv — 6 (з них 1 нечинний, 1 поза переліком).
  assert.equal(a.linked.inLinks, 6);
  assert.equal(a.linked.inactive, 1);
  assert.equal(a.linked.notInIndex, 1);
  assert.equal(a.linked.eligible, 4);
  assert.equal(a.linked.reviewed.length, 4);
  assert.equal(a.complete, false, 'документ поза переліком — переглянуто не все');
  // Нечинний акт не запитували.
  assert.ok(!client.requests.some((r) => r.includes('9004')));

  const t = effectsText(v);
  assert.match(t, /Пункт 5 ВИКЛЮЧАЄТЬСЯ|пункт 5 ВИКЛЮЧАЄТЬСЯ/);
  assert.match(t, /СТАЄ: пункт 7/);
  assert.match(t, /→ після змін: пункт 7/);
  assert.match(t, /пункт 3 ВИКЛАДАЄТЬСЯ В НОВІЙ РЕДАКЦІЇ \(зміна № 3, рядок 4\) — посилання залишаться/);
  assert.match(t, /• У самому акті, пункт 2: «Тестовому міністерству/);
  assert.match(t, /Висновку «інших посилань немає» зробити не можна/);
  assert.match(t, /нечинних: 1 — не переглядали/);
  assert.match(t, /немає в локальному переліку документів/);
  assert.doesNotMatch(t, /в усіх актах/i);
  assert.doesNotMatch(t, /після зупинки/);
});

// ─── Задача 159: відносні посилання («пункті 3 цього розділу», «підпунктів 1 і 2 цього пункту») ───

// Порядок із розділами: у кожному розділі пункти починаються з 1.
const SECTIONS = [
  ...TARGET.split('\n').slice(0, 14),
  'I. Загальні положення',
  '1. Цей Порядок визначає тестові правила ведення реєстру зразків.',
  '2. Реєстр веде тестовий орган.',
  '3. Реєстр ведеться в електронній формі.',
  'II. Облік зразків',
  '1. Для обліку заявник подає:',
  '1) заяву;',
  '2) опис зразка;',
  '3) відомості про сховище. Дія підпунктів 1 і 2 цього пункту не поширюється на знищені зразки.',
  '2. Заява розглядається безоплатно. Строк розгляду, встановлений цим пунктом, може бути продовжено.',
  '3. Відомості, зазначені в пункті 1 цього розділу, є відкритими.',
  'III. Зберігання зразків',
  '1. Зразки зберігаються у сховищі.',
  '2. Сховище має бути сухим.',
  '3. Зразок оглядають за потреби. Огляд, передбачений пунктом 3 цього розділу, є безоплатним.',
  '4. Огляд проводить тестовий орган.',
  '5. За результатами огляду складають акт.',
  '6. Зразок передають до іншого сховища у випадках, зазначених у пункті 3 цього розділу.',
].join('\n');
/** Той самий набір актів, але Порядок — із розділами; links — повний перелік, у якому на Порядок ніхто не посилається. */
async function sections(changes, { all = false } = {}) {
  const key = '9001-2023-п@20250605';
  const keep = [TEXTS[key], CARDS['9001-2023-п'].links];
  try {
    TEXTS[key] = SECTIONS;
    if (all) CARDS['9001-2023-п'].links = '1000##6:0#';
    const res = await run({ text: [PROJECT.split('\n')[0], ...changes].join('\n'), ...(all && { extra: { links: { table: parseLinks(Buffer.from('from,to,typ,vid\n')) } } }) });
    const v = effectsView(res);
    return { v, t: effectsText(v), target: (eId) => v.acts[0].targets.find((x) => x.eId.endsWith(eId)) };
  } finally {
    [TEXTS[key], CARDS['9001-2023-п'].links] = keep;
  }
}
const noneLine = (t) => t.split('\n').filter((l) => /посилань не знайдено на:/.test(l)).join('\n');
const RELATIVE = /Можливі відносні посилання/;

test('відносне посилання: «у пункті 3 цього розділу» на пункт, який викладають наново, — названо окремо, а не «посилань не знайдено»', async () => {
  const change = ['1. Пункт 3 розділу III викласти в такій редакції:', '«3. Зразок оглядають щороку.»'];
  for (const all of [false, true]) { // перелік актів неповний і повний
    const { v, t, target } = await sections([...change, '2. Пункт 4 розділу III викласти в такій редакції:', '«4. Огляд проводить заявник.»'], { all });
    const p3 = target('sec_III__point_3');
    assert.deepEqual(p3.hits, [], 'доведеним посиланням не вважаємо');
    assert.deepEqual(p3.relative, [{
      nreg: '9001-2023-п', edition: '20250605', link: 'https://zakon.rada.gov.ua/laws/show/9001-2023-п/ed20250605',
      where: 'Порядок ведення реєстру зразків → розділ III → пункт 6', snippet: 'Зразок передають до іншого сховища у випадках, зазначених у пункті 3 цього розділу.',
    }], t);
    assert.deepEqual([v.hits, v.selfHits, v.relativeHits], [0, 0, 1]);
    assert.match(t, /Знайдено посилань на них: 0 \(в інших актах — 0, у самому акті — 0\)\. Крім того, можливих відносних посилань у самому акті — 1: перевірте їх \(нижче\)\./);
    const at = t.split('\n').findIndex((l) => RELATIVE.test(l));
    assert.match(t.split('\n')[at], /^Можливі відносні посилання в самому акті.*не доведено, що вони саме про ці елементи — перевірте/);
    assert.match(t.split('\n')[at + 1], /розділ III → пункт 3 ВИКЛАДАЄТЬСЯ В НОВІЙ РЕДАКЦІЇ \(зміна № 1, рядок 2\):$/i);
    assert.match(t.split('\n')[at + 2], /^ {3}• .*розділ III → пункт 6: «Зразок передають до іншого сховища у випадках, зазначених у пункті 3 цього розділу\.»$/);
    // Пункту 4 ніхто не згадує — він у рядку «не знайдено», а пункту 3 там немає.
    assert.match(noneLine(t), /пункт 4/);
    assert.doesNotMatch(noneLine(t), /пункт 3/);
  }
});

test('відносне посилання: «дія підпунктів 1 і 2 цього пункту» на підпункт, який виключають; перенумерація — з новим номером', async () => {
  const del = await sections(['1. Підпункт 1 пункту 1 розділу II виключити.']);
  const s1 = del.target('sec_II__point_1__subpoint_1');
  assert.deepEqual(s1.relative.map((h) => h.where), ['Порядок ведення реєстру зразків → розділ II → пункт 1 → підпункт 3'], del.t);
  assert.match(s1.relative[0].snippet, /Дія підпунктів 1 і 2 цього пункту/);
  assert.equal(noneLine(del.t), '', 'про єдиний елемент «не знайдено» не кажемо');
  assert.doesNotMatch(del.t, /посилань не знайдено/);

  const moved = await sections(['1. Розділ III доповнити новим пунктом 3 такого змісту:', '«3. Огляд призначає тестовий орган.»', "У зв'язку з цим пункти 3–6 вважати відповідно пунктами 4–7."]);
  const p3 = moved.target('sec_III__point_3');
  assert.equal(p3.newLabel, 'пункт 4 розділу III', moved.t);
  assert.match(moved.t, /• [^\n]*пункт 3 СТАЄ: пункт 4 розділу III \(зміна № 2, рядок 4\):\n {3}• /);
});

test('відносне посилання в самому змінюваному елементі, що зникає чи переїжджає разом із ним, — не показуємо', async () => {
  // «цим пунктом» у пункті 2 розділу II; «пунктом 3 цього розділу» в самому пункті 3 розділу III.
  for (const change of ['1. Пункт 2 розділу II виключити.', '1. Пункт 2 розділу II викласти в такій редакції: «2. Заява розглядається протягом дня.»']) {
    const { v, t } = await sections([change]);
    assert.equal(v.targets, 1, t);
    assert.equal(v.relativeHits, 0, t);
    assert.doesNotMatch(t, RELATIVE);
    assert.match(noneLine(t), /пункт 2/);
  }
  const { target, t } = await sections(['1. Пункт 3 розділу III виключити.']);
  assert.deepEqual(target('sec_III__point_3').relative.map((h) => h.where), ['Порядок ведення реєстру зразків → розділ III → пункт 6'], t);
});

/** Де в акті relativeHits бачить посилання на елемент ref, який виключають. */
function placesOf(lines, ref) {
  const doc = parseStructure(lines.join('\n'));
  const loc = locate(doc, ref);
  assert.ok(loc.found, ref);
  return relativeHits(doc, [{ kind: 'delete', eId: loc.eId, path: loc.path, hits: [] }]).map((h) => h.where);
}

test('відносне посилання: «цієї статті» там, де статті немає (прикінцеві положення цитують інший закон), — не про змінювану статтю', () => {
  const law = [
    'ЗАКОН УКРАЇНИ', 'Про зразки', 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
    'Стаття 1. Облік', '1. Облік зразків ведуть щодня.', '2. Порушення частини першої цієї статті тягне відповідальність.',
    'Розділ II', 'ПРИКІНЦЕВІ ПОЛОЖЕННЯ', '1. Цей Закон набирає чинності з дня опублікування.', '2. Внести зміни до таких законодавчих актів України:',
    '1) статтю 10 Кодексу вигаданих правопорушень доповнити частиною такого змісту:', '"Дії, передбачені частиною першою цієї статті, вчинені повторно, тягнуть накладення штрафу";',
    '2) підпункт 5 викласти в такій редакції:', '"5) строки, зазначені в абзаці першому цієї частини".',
  ];
  assert.deepEqual(placesOf(law, 'частина перша статті 1'), ['розділ I → стаття 1 → частина 2']);
});

test('відносне посилання: «цього Статуту» — не «цієї статті», «попередній статус» — не «попередня стаття»', () => {
  assert.deepEqual(placesOf(['ЗАКОН УКРАЇНИ', 'Про зразки', 'Стаття 1. Облік', '1. Облік ведуть щодня.', 'Стаття 2. Статус', '1. Попередній статус зразка зберігають.', '2. Зміни вносять за попередньою статтею.'], 'стаття 1'), ['стаття 2 → частина 2']);
  assert.deepEqual(placesOf(['СТАТУТ', '1. Члени товариства:', '1) платять внески;', '2) діють за зазначеними у підпункті правилами цього Статуту.'], 'підпункт 1 пункту 1'), []);
});

test('відносне посилання: перелік чи проміжок словами перед назвою пункту — посилання на той пункт, а не на свій', () => {
  const order = (words) => ['ПОРЯДОК', '1. Кошти надають на:', '1) облік;', '2) зберігання;', '2. Заяву подають особисто.', 'Строк подання — місяць.', `Заявників, визначених ${words}, повідомляють письмово.`];
  const second = 'абзац другий пункту 2';
  for (const words of ['в абзацах другому - шостому підпункту 1 пункту 1 цього Порядку', 'в абзацах другому і третьому підпункту 1 пункту 1', 'в абзацах другому, третьому та п’ятому пункту 1 цього Порядку', 'в абзацах другому - дев’ятнадцятому підпункту 1 пункту 1 цього Порядку', 'в абзацах другому - двадцять першому підпункту 1 пункту 1 цього Порядку', 'в абзацах другому та/або третьому підпункту 1 пункту 1 цього Порядку']) assert.deepEqual(placesOf(order(words), second), [], words);
  for (const words of ['в абзаці другому цього пункту', 'в абзацах другому і третьому цього пункту', 'в абзаці другому']) assert.deepEqual(placesOf(order(words), second), ['пункт 2'], words);
});

test('відносне посилання: номери названо, але перелік незвичний — лише ці номери, а не всі сусідні елементи', () => {
  const order = (words) => ['ПОРЯДОК', '1. Кошти надають на:', '1) облік;', '2) зберігання;', '3) перевезення;', '4) огляд;', '5) ремонт.', `Залишок використовують відповідно до ${words} цього пункту.`, '2. Реєстр відкритий.'];
  const found = (words) => [1, 2, 3, 4, 5].filter((n) => placesOf(order(words), `підпункт ${n} пункту 1`).length);
  assert.deepEqual(found('підпунктів 1 та/або 5'), [1, 5]);
  assert.deepEqual(found('підпунктів 2 -4'), [2, 3, 4]);
  assert.deepEqual(found('підпунктів другого -четвертого'), [2, 3, 4]);
  // Номерів не названо — не видно, про котрі мова: показуємо всі.
  assert.deepEqual(found('підпунктів, зазначених вище,'), [1, 2, 3, 4, 5]);
  assert.deepEqual(found('підпунктів 1 та/або 5 і наступних'), [1, 2, 3, 4, 5]);
});

test('відносне посилання: рядок-цитата («цієї частини» іншого закону) в прикінцевих положеннях — не про пункт того самого розділу', () => {
  const law = (line) => ['ЗАКОН УКРАЇНИ', 'Про зразки', 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ', 'Стаття 1. Облік', '1. Облік ведуть щодня.', 'Розділ II', 'ПРИКІНЦЕВІ ПОЛОЖЕННЯ', '1. Цей Закон набирає чинності з дня опублікування.', '2. Зразки, зібрані раніше, обліковують за заявою.', '3. Органам влади:', '1) привести свої акти у відповідність;', '2) забезпечити перегляд актів;', line];
  assert.deepEqual(placesOf(law('"Вимоги пунктів 1, 2 і 4 цієї частини не поширюються на копії";'), 'пункт 2 розділу II'), []);
  assert.equal(placesOf(law('Вимоги пунктів 1, 2 і 4 цієї частини не поширюються на копії.'), 'пункт 2 розділу II').length, 1);
});

test('відносне посилання: «підпунктом «а» цього пункту» — підпункт «а» поруч, а не однойменний в іншому підпункті', () => {
  const order = (last) => ['ПОРЯДОК', '1. Облік ведуть:', '1) для зразків:', 'а) щодня;', 'б) за заявою;', '2) для копій:', 'а) щороку;', 'б) за рішенням;', last, '2. Реєстр відкритий.'];
  const eIds = ['point_1__subpoint_1__item_а', 'point_1__subpoint_2__item_а'];
  const found = (last) => eIds.map((end) => {
    const doc = parseStructure(order(last).join('\n'));
    const eId = [end, `att_1__${end}`].find((x) => locate(doc, x).found);
    assert.ok(eId, end);
    return relativeHits(doc, [{ kind: 'delete', eId, path: end, hits: [] }]).map((h) => h.where);
  });
  assert.deepEqual(found('в) у порядку, передбаченому підпунктом «а» цього пункту.'), [[], ['пункт 1 → підпункт 2 → підпункт в']]);
  // Поруч такого немає — не видно, про котрий мова: показуємо для обох, а не мовчимо.
  assert.deepEqual(found('3) в інших випадках, крім передбачених підпунктом «а» цього пункту.'), [['пункт 1 → підпункт 3'], ['пункт 1 → підпункт 3']]);
});

test('відносне посилання: одне місце — один рядок, а доведене посилання вдруге як можливе не показуємо', async () => {
  const key = '9001-2023-п@20250605';
  const keep = TEXTS[key];
  try {
    TEXTS[key] = SECTIONS.replace('4. Огляд проводить тестовий орган.', '4. Огляд, передбачений пунктом 6 цього Порядку і пунктом 6 цього розділу, проводить тестовий орган за пунктом 6 цього розділу.');
    const v = effectsView(await run({ text: [PROJECT.split('\n')[0], '1. Пункт 6 розділу III виключити.', '2. Пункт 3 розділу III виключити.'].join('\n') }));
    const p6 = v.acts[0].targets.find((x) => x.eId.endsWith('sec_III__point_6'));
    assert.deepEqual([p6.hits.length, p6.relative.length], [1, 0], effectsText(v));
    assert.equal(v.acts[0].targets.find((x) => x.eId.endsWith('sec_III__point_3')).relative.length, 1);
  } finally {
    TEXTS[key] = keep;
  }
});

test('відносних посилань немає — відповідь про них нічого не каже, крім загального застереження', async () => {
  const v = effectsView(await run());
  assert.equal(v.relativeHits, 0);
  const t = effectsText(v);
  assert.doesNotMatch(t, RELATIVE);
  assert.match(t, /Знайдено посилань на них: \d+ \(в інших актах — \d+, у самому акті — \d+\)\.\n/);
  assert.match(t, /Відносні посилання в самому акті \(«пункті 3 цього розділу», «попередній пункт»\) сервер показує окремо, як привід перевірити, і може помітити не всі\./);
});

test('наслідки змін: межа кількості актів і ліміт часу — «не переглянуто», без висновку «посилань немає»', async () => {
  const limited = effectsView(await run({ extra: { perActLimit: 1 } }));
  const l = limited.acts[0].linked;
  assert.equal(l.reviewed.length, 1);
  assert.equal(l.overLimit.length, 3);
  const t = effectsText(limited);
  assert.match(t, /понад межу перегляду: 3 \(1 актів на змінюваний акт, 30 — на весь текст змін\)/);
  assert.match(t, /Це не означає, що посилань немає/);

  // Ліміт часу: кожен запит — 10 с, бюджет 25 с; решта — «викличте ще раз».
  const clock = { t: 0 };
  const client = stubClient({ clock, perRequestMs: 10000 });
  const index = makeIndex();
  const args = { text: PROJECT, client, index, links: { table: LINKS }, dicts: DICTS, budgetMs: 25000, now: () => clock.t };
  const first = effectsView(await checkAmendmentEffects(args));
  assert.ok(first.acts[0].linked.notReviewedTime > 0);
  assert.match(effectsText(first), /через ліміт часу цього виклику: \d+\. Викличте check_amendment_effects ще раз/);
  // Повторні виклики просуваються: переглянуте береться з кешу, нових запитів на нього немає.
  let v = first;
  for (let k = 0; k < 6 && v.acts[0].linked.notReviewedTime; k++) {
    clock.t = 0;
    v = effectsView(await checkAmendmentEffects(args));
  }
  assert.equal(v.acts[0].linked.notReviewedTime, 0);
  assert.equal(v.acts[0].linked.reviewed.length, 4);
  assert.equal(new Set(client.requests).size, client.requests.length, 'жоден документ не запитано двічі');
});

test('наслідки змін: повний перелік переглянуто — «у всіх N актах не знайдено»; добовий ліміт зупиняє перегляд', async () => {
  const links = parseLinks(Buffer.from(['from,to,typ,vid', '105,101,p,6'].join('\n')));
  const saved = CARDS['9001-2023-п'].links;
  CARDS['9001-2023-п'].links = '1000##6:1#';
  try {
    const v = effectsView(await checkAmendmentEffects({ text: PROJECT, client: stubClient(), index: makeIndex(), links: { table: links }, dicts: DICTS }));
    assert.equal(v.acts[0].complete, true);
    assert.match(effectsText(v), /в усіх чинних і ще не чинних актах \(1\), що за офіційним набором зв'язків посилаються на нього, посилань не знайдено на: Порядок ведення реєстру зразків: пункт 6 \(стає: пункт 5\),.* пункт 3 \(нова редакція\)\./);

    const stop = effectsView(await checkAmendmentEffects({ text: PROJECT, client: stubClient({ failText: '9005-2022-п' }), index: makeIndex(), links: { table: links }, dicts: DICTS }));
    assert.equal(stop.acts[0].complete, false);
    assert.match(effectsText(stop), /9005-2022-п — не вдалося отримати текст: Досягнуто добового ліміту/);
    assert.match(effectsText(stop), /Перегляд зупинено/);
    assert.doesNotMatch(effectsText(stop), /через ліміт часу/);
  } finally {
    CARDS['9001-2023-п'].links = saved;
  }
});

/** Порада викликати інструмент ще раз: після ліміту, квоти чи відмови повтор нічого не дасть (задача 254). */
const AGAIN = /повторіть виклик|[Вв]икличте|ще раз з тим самим/;

test('наслідки змін: портал зупинив запити посеред перегляду — скільки актів не переглянуто після зупинки', async () => {
  // Власна таблиця: лише чотири чинні акти посилаються на 9001, і картка рахує саме їх — без зупинки перелік повний.
  // Тоді висновок «інших посилань немає» зникає лише через зупинку, а не через неповний перелік.
  const links = parseLinks(Buffer.from(['from,to,typ,vid', '102,101,p,6', '103,101,p,6', '105,101,p,6', '106,101,p,6'].join('\n')));
  const saved = CARDS['9001-2023-п'].links;
  CARDS['9001-2023-п'].links = '1000##6:4#';
  const go = (client) => checkAmendmentEffects({ text: PROJECT, client, index: makeIndex(), links: { table: links }, dicts: DICTS });
  try {
    const full = effectsView(await go(stubClient()));
    assert.equal(full.acts[0].complete, true);
    assert.match(effectsText(full), /в усіх чинних і ще не чинних актах \(4\)/);

    // Акти переглядаються від новішого: 9006 — перший; на ньому добовий ліміт, решта три лишаються непереглянутими.
    const res = await go(stubClient({ failText: '9006-2026-п' }));
    const v = effectsView(res);
    const l = v.acts[0].linked;
    assert.equal(l.errors.length, 1);
    assert.equal(l.errors[0].nreg, '9006-2026-п');
    assert.equal(l.notReviewedStopped, 3);
    assert.equal(v.acts[0].complete, false);
    const t = effectsText(v, { stopKind: res.stopKind });
    assert.match(t, /після зупинки на добовому ліміті запитів до порталу: 3 — ліміт оновиться завтра; переглянуте збережено в кеші\./);
    assert.doesNotMatch(t, AGAIN);
    assert.match(t, /Висновку «інших посилань немає» зробити не можна/);
    assert.match(t, /Це не означає, що посилань немає/);
    assert.doesNotMatch(t, /в усіх чинних і ще не чинних актах/);
  } finally {
    CARDS['9001-2023-п'].links = saved;
  }
});

test('наслідки змін: після зупинки — справжня причина й жодної поради викликати ще раз', async () => {
  const cases = [
    [new RadaError('daily_limit', 'Досягнуто добового ліміту запитів до порталу.'), 'daily_limit', /після зупинки на добовому ліміті запитів до порталу: 3 — ліміт оновиться завтра; переглянуте збережено в кеші\./],
    [new RadaError('key_quota', 'Вичерпано добову квоту вашого ключа.'), 'key_quota', /після зупинки на добовій квоті вашого ключа: 3 — квота оновиться завтра; якщо її замало, зверніться до адміністратора сервера\. Переглянуте збережено в кеші\./],
    [new RadaError('rate_limited', 'Портал повернув 429 (забагато запитів).', 429), 'rate_limited', /після зупинки, бо портал тимчасово не віддає даних: 3 — скільки чекати, сказано в рядку «Перегляд зупинено»; переглянуте збережено в кеші\./],
    [new RadaError('forbidden', 'Портал повернув 403 (доступ заборонено).', 403), 'forbidden', /після зупинки, бо портал відмовив у доступі \(403\): 3 — що робити, сказано в рядку «Перегляд зупинено»; переглянуте збережено в кеші\./],
  ];
  for (const [err, kind, advice] of cases) {
    const res = await run({ client: stubClient({ failText: '9006-2026-п', failErr: err }) });
    assert.equal(res.stopKind, kind, kind);
    const v = effectsView(res);
    assert.equal(v.acts[0].linked.notReviewedStopped, 3, kind);
    assert.ok(!Object.hasOwn(v, 'stopKind'), 'структуровані дані без нового поля');
    const t = effectsText(v, { stopKind: res.stopKind });
    assert.match(t, advice, kind);
    assert.match(t, /Перегляд зупинено: /, kind);
    assert.doesNotMatch(t, AGAIN, kind);
    // Без виду причини — нейтральні слова, теж без поради викликати ще раз.
    const plain = effectsText(v);
    assert.match(plain, /після зупинки запитів до порталу: 3 — чому, сказано в рядку «Перегляд зупинено»; переглянуте збережено в кеші\./, kind);
    assert.doesNotMatch(plain, AGAIN, kind);
  }
});

test('наслідки змін: частину актів не встигли, а далі портал відмовив — викликати ще раз не радимо', async () => {
  const res = await run({ client: stubClient({ failText: '9006-2026-п' }) });
  res.acts[0].linked.skipped = 2;
  const t = effectsText(effectsView(res), { stopKind: res.stopKind });
  assert.match(t, /• через ліміт часу цього виклику: 2\.\n/);
  assert.doesNotMatch(t, AGAIN);
});

test('наслідки змін: зупинка на другому змінюваному акті — рядок і число для нього, висновку «інших посилань немає» немає', async () => {
  const text = [
    '1. У Порядку ведення реєстру зразків, затвердженому постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001:',
    '1) пункт 5 виключити.',
    '2. У Методиці оцінювання зразків, затвердженій постановою Кабінету Міністрів України від 12 березня 2024 р. № 9002:',
    '1) пункт 3 виключити.',
  ].join('\n');
  // На Порядок (101) посилається 106; на Методику (102) — 103 і 105.
  const links = parseLinks(Buffer.from(['from,to,typ,vid', '106,101,p,6', '103,102,p,6', '105,102,p,6'].join('\n')));
  const saved = [CARDS['9001-2023-п'].links, CARDS['9002-2024-п'].links];
  CARDS['9001-2023-п'].links = '1000##6:1#';
  CARDS['9002-2024-п'].links = '1000##6:2#';
  const go = (client) => checkAmendmentEffects({ text, client, index: makeIndex(), links: { table: links }, dicts: DICTS });
  const of = (v, nreg) => v.acts.find((a) => a.nreg === nreg);
  try {
    // Контроль: без зупинки обидва переліки повні.
    const full = effectsView(await go(stubClient()));
    assert.equal(of(full, '9001-2023-п').complete, true);
    assert.equal(of(full, '9002-2024-п').complete, true);
    assert.equal(of(full, '9002-2024-п').linked.reviewed.length, 2);

    // Зупинка на першому акті, що посилається на Методику (9003): 9005 лишається непереглянутим; Порядок — повний.
    const r1 = await go(stubClient({ failText: '9003-2025-п', failErr: new RadaError('rate_limited', 'Портал повернув 429 (забагато запитів).', 429) }));
    const v1 = effectsView(r1);
    assert.equal(of(v1, '9001-2023-п').complete, true);
    assert.equal(of(v1, '9002-2024-п').complete, false);
    assert.equal(of(v1, '9002-2024-п').linked.notReviewedStopped, 1);
    const t1 = effectsText(v1, { stopKind: r1.stopKind });
    assert.match(t1, /після зупинки, бо портал тимчасово не віддає даних: 1 — /);
    assert.match(t1, /Повнота \(9002-2024-п\): .*Висновку «інших посилань немає» зробити не можна/);
    assert.doesNotMatch(t1, /Повнота \(9001-2023-п\): .*Висновку «інших посилань немає»/);
    assert.doesNotMatch(t1.slice(t1.indexOf('Змінюваний акт: 9002-2024-п')), /в усіх чинних і ще не чинних актах/);

    // Зупинка ще на Порядку (9006): обидва акти, що посилаються на Методику, не переглянуто.
    const r2 = await go(stubClient({ failText: '9006-2026-п', failErr: new RadaError('key_quota', 'Вичерпано добову квоту вашого ключа.') }));
    const v2 = effectsView(r2);
    assert.equal(of(v2, '9001-2023-п').complete, false);
    assert.equal(of(v2, '9002-2024-п').complete, false);
    assert.equal(of(v2, '9002-2024-п').linked.notReviewedStopped, 2);
    const t2 = effectsText(v2, { stopKind: r2.stopKind });
    assert.match(t2, /після зупинки на добовій квоті вашого ключа: 2 — /);
    assert.match(t2, /Повнота \(9002-2024-п\): .*Висновку «інших посилань немає» зробити не можна/);
    assert.doesNotMatch(t2, /в усіх чинних і ще не чинних актах/);
    assert.doesNotMatch(t2, /скидання добового ліміту/);
  } finally {
    [CARDS['9001-2023-п'].links, CARDS['9002-2024-п'].links] = saved;
  }
});

test('наслідки змін: набір зв\'язків ще завантажується — лише сам акт, так і сказано', async () => {
  const v = effectsView(await run({ linksState: 'building' }));
  assert.ok(v.selfHits > 0);
  assert.equal(v.hits, v.selfHits);
  assert.match(effectsText(v), /набір зв'язків links\.csv ще завантажується — повторіть виклик/);
  assert.equal(v.acts[0].complete, false);
});

test('наслідки змін: немає виключень, перенумерації чи нової редакції — так і сказано; check_amendments підказує інструмент', async () => {
  const words = 'ЗМІНИ, що вносяться до Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001\n1. У пункті 7 слово «відкриті» замінити словом «публічні».';
  const v = effectsView(await run({ text: words }));
  assert.equal(v.targets, 0);
  assert.match(effectsText(v), /немає виключення, перенумерації чи нової редакції елементів/);

  const index = makeIndex();
  const rep = await checkAmendments({ text: PROJECT, client: stubClient(), index, dicts: DICTS });
  assert.match(reportText(reportView(rep)), /check_amendment_effects з тим самим текстом/);
  const rep2 = await checkAmendments({ text: words, client: stubClient(), index, dicts: DICTS });
  assert.doesNotMatch(reportText(reportView(rep2)), /check_amendment_effects/);
});

test('наслідки змін: діапазон у множині («пунктах 2-4 цього Порядку») охоплює змінюваний пункт; «пунктами 1-1 – 1-5» — ні', async () => {
  const key = '9001-2023-п@20250605';
  const keep = TEXTS[key];
  TEXTS[key] = keep
    .replace('7. Відомості реєстру відкриті.', '7. Відомості, зазначені в пунктах 2-4 цього Порядку, відкриті.')
    .replace('11. Відомості оновлюються щодня.', '11. Відомості за пунктами 1-1 – 1-5 цього Порядку оновлюються щодня.');
  try {
    const a = effectsView(await run()).acts[0];
    const p3 = a.targets.find((t) => t.kind === 'restate');
    const hits = p3.hits.map((h) => `${h.self ? 'self' : h.nreg}|${h.where}`);
    assert.ok(hits.includes('self|Порядок ведення реєстру зразків → пункт 7'), hits.join('; '));
    assert.ok(!hits.some((h) => h.endsWith('пункт 11')), hits.join('; '));
  } finally {
    TEXTS[key] = keep;
  }
});

test('наслідки змін у статті без назви: посилання в реченні після «Стаття N.» належить частині першій, а не статті', async () => {
  const { parseStructure } = await import('../src/structure.js');
  const { internalHits } = await import('../src/amendment-effects.js');
  const doc = parseStructure([
    'ЗАКОН УКРАЇНИ',
    'Про вигадане бджільництво',
    'Стаття 1. Цей Закон визначає правові засади утримання бджіл на присадибних ділянках у населених пунктах.',
    'Пасічники зобов\'язані реєструвати вулики у виконавчому органі місцевої ради.',
    'Стаття 2. Реєстрація вуликів безоплатна і здійснюється протягом десяти днів з дня звернення пасічника.',
    'Стаття 3. Обов\'язок, передбачений частиною другою статті 1 цього Закону, не поширюється на пасічників з трьома вуликами.',
  ].join('\n'));
  const hits = internalHits(doc, [{ kind: 'delete', eId: 'art_1__para_2', path: 'Стаття 1 → частина друга', hits: [] }]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].where, 'стаття 3 → частина 1');
});

// ─── Зміни, які сервер не застосував: їхніх наслідків не перевірено, і це сказано з переліком (правило 8) ───

const ORDER_HEAD = 'ЗМІНИ, що вносяться до Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001';
const UNVERIFIED = /Наслідків цих змін не перевірено/;
const ACT_LINE = 'Змінюваний акт: 9001-2023-п — Про затвердження Порядку ведення реєстру зразків (чинний), редакція від 05.06.2025: https://zakon.rada.gov.ua/laws/show/9001-2023-п/ed20250605';
/** Блок про неперевірене: рядок-заголовок і рядки «•» одразу під ним. */
function unverifiedBlock(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => UNVERIFIED.test(l));
  if (at < 0) return [];
  let end = at + 1;
  while (end < lines.length && lines[end].startsWith('•')) end++;
  return lines.slice(at, end);
}

test('наслідки змін: новий абзац після пункту, за яким є ще пункти, — «перевірте місце»: названо в переліку неперевіреного', async () => {
  const key = '9001-2023-п@20250605';
  const keep = TEXTS[key];
  TEXTS[key] = keep.replace('7. Відомості реєстру відкриті.', ['7. Відомості реєстру:', '1) відкриті;', '2) оновлюються щодня.'].join('\n'));
  try {
    const v = effectsView(await run({ text: [ORDER_HEAD, '1. Пункт 5 виключити.', '2. Пункт 7 після підпункту 1 доповнити абзацом такого змісту: «Їх оприлюднюють.».'].join('\n') }));
    assert.deepEqual(v.unverified.map((u) => [u.instruction, u.status, u.label]), [[2, 'check_element', 'перевірте місце']]);
    assert.match(effectsText(v), /• зміна № 2, рядок 3 \(9001-2023-п\) — пункт 7: перевірте місце/);
  } finally {
    TEXTS[key] = keep;
  }
});

test('наслідки змін: два виключення, одне — «перевірте лічбу абзаців»: його названо в переліку неперевіреного з номером рядка', async () => {
  const key = '9001-2023-п@20250605';
  const keep = TEXTS[key];
  TEXTS[key] = keep.replace('7. Відомості реєстру відкриті.', [
    '7. Відомості реєстру:',
    'відкриті;',
    '{Абзац третій пункту 7 виключено на підставі Постанови КМ № 9006 від 01.01.2026}',
    'оновлюються щодня.',
  ].join('\n'));
  try {
    const v = effectsView(await run({ text: [ORDER_HEAD, '1. Пункт 5 виключити.', '2. Абзац третій пункту 7 виключити.'].join('\n') }));
    assert.deepEqual(v.acts[0].targets.map((t) => t.element), ['Порядок ведення реєстру зразків → пункт 5']);
    const block = unverifiedBlock(effectsText(v));
    assert.equal(block.length, 2, effectsText(v));
    assert.match(block[0], /\(сервер їх не застосував; чому — дивіться check_amendments\): 1\. Посилання на ці елементи звірте вручну:$/);
    // Шапка акта з редакцією й посиланням уже є нижче, з його цілями, — у блоці її не повторюємо.
    assert.equal(effectsText(v).split(ACT_LINE).length - 1, 1, effectsText(v));
    assert.equal(block[1], '• зміна № 2, рядок 3 (9001-2023-п) — абзац 3 пункту 7: перевірте лічбу абзаців');
    assert.doesNotMatch(block.join('\n'), /рядок 2/);
    assert.equal(v.unverified.length, 1);
    const { problem, ...rest } = v.unverified[0];
    assert.deepEqual(rest, { instruction: 2, line: 3, nreg: '9001-2023-п', element: 'абзац 3 пункту 7', status: 'check_element', label: 'перевірте лічбу абзаців' });
    assert.match(problem, /виключені абзаци/);
    // У переліку — лише те, що розбір упізнав як інструкцію змін, тому загальне застереження в кінці лишається.
    assert.match(effectsText(v), /Враховано лише зміни, які сервер зміг застосувати/);
  } finally {
    TEXTS[key] = keep;
  }
});

test('наслідки змін: усе застосовано — рядка про неперевірене немає', async () => {
  const v = effectsView(await run());
  assert.deepEqual(v.unverified, []);
  assert.doesNotMatch(effectsText(v), UNVERIFIED);
});

test('наслідки змін: жодної зміни не застосовано — перелік неперевіреного, а не «посилань для перевірки немає»', async () => {
  const v = effectsView(await run({ text: [ORDER_HEAD, '1. Пункт 55 виключити.', '2. У зв\'язку з цим пункти 56–57 вважати відповідно пунктами 55–56.'].join('\n') }));
  assert.equal(v.targets, 0);
  const t = effectsText(v);
  assert.doesNotMatch(t, /посилань для перевірки немає/);
  const block = unverifiedBlock(t);
  assert.equal(block.length, 3, t);
  assert.match(block[0], /: 2\. Посилання/);
  assert.match(block[1], /^• зміна № 1, рядок 2 \(9001-2023-п\) — пункт 55: немає такого елемента/);
  assert.match(block[2], /^• зміна № 2, рядок 3 \(9001-2023-п\) — «.*пункти 56–57 вважати відповідно пунктами 55–56»: /);
  assert.match(t, /Зміни, які сервер не застосував .* тут не враховано/);
  // Про акт — один раз, з датою редакції й офіційним посиланням на неї.
  assert.equal(t.split(ACT_LINE).length - 1, 1, t);
});

test('наслідки змін: два акти, в одному нічого не застосовано — його редакція й посилання теж є, кожна шапка один раз', async () => {
  const v = effectsView(await run({ text: [
    '1. У Порядку ведення реєстру зразків, затвердженому постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001:',
    '1) пункт 5 виключити.',
    '2. У постанові Кабінету Міністрів України від 2 лютого 2025 р. № 9003 «Про затвердження форми заяви про внесення зразка»:',
    '1) пункт 55 виключити;',
    '2) пункт 56 виключити.',
  ].join('\n') }));
  assert.deepEqual(v.unverified.map((u) => u.nreg), ['9003-2025-п', '9003-2025-п']);
  const t = effectsText(v);
  assert.equal(t.split(ACT_LINE).length - 1, 1, t);
  assert.equal(t.split('Змінюваний акт: 9003-2025-п — Про затвердження форми заяви про внесення зразка (чинний), редакція від 02.02.2026: https://zakon.rada.gov.ua/laws/show/9003-2025-п/ed20260202').length - 1, 1, t);
});

test('наслідки змін: незастосована заміна елементів («пункти 5 і 8 замінити пунктом 5 …») — у переліку неперевіреного', async () => {
  for (const [change, status] of [
    ['Пункти 5 і 8 замінити пунктом 5 такого змісту: «5. Новий текст.»', 'unrecognized'],
    ['Пункти 55 і 56 замінити пунктом 55 такого змісту: «55. Новий текст.»', 'no_element'],
    ['Пункти 5 і 6 замінити пунктом 7 такого змісту: «7. Новий текст.»', 'numbering'],
  ]) {
    const v = effectsView(await run({ text: `${ORDER_HEAD}\n1. ${change}` }));
    assert.deepEqual(v.unverified.map((u) => u.status), [status], change);
    const t = effectsText(v);
    assert.doesNotMatch(t, /посилань для перевірки немає/, change);
    assert.match(unverifiedBlock(t)[1], /^• зміна № 1, рядок 2 \(9001-2023-п\) — пункт 55?; пункт \d+: /, change);
  }
});

test('наслідки змін: нерозпізнане дієслово («вилучити», «визнати таким, що втратив чинність») — у переліку; зміни слів і доповнення — ні', async () => {
  const changes = [
    'пункт 5 визнати таким, що втратив чинність',
    'пункт 5 вилучити',
    'до пункту 5 внести зміни, виклавши його в такій редакції: «5. Новий текст.»',
    'пункти 1–3 переставити місцями',
    'пункт 4 доповнити абзацом, а пункт 5 вилучити',
    'пункт 4 доповнити абзацом, а пункт 5 втрачає чинність',
  ];
  const items = (list) => [ORDER_HEAD, ...list.map((c, k) => `${k + 1}) ${c};`)].join('\n');
  const v = effectsView(await run({ text: items(changes) }));
  assert.deepEqual(v.unverified.map((u) => [u.line, u.element]), changes.map((c, k) => [k + 2, `«${c}»`]));
  assert.doesNotMatch(effectsText(v), /посилань для перевірки немає/);

  const safe = effectsView(await run({ text: items([
    'пункт 4 доповнити якимось абзацом',
    'у тексті Порядку слова «тестовий орган» замінити словами «уповноважений орган»',
    'у тексті Порядку слово «безоплатно» виключити',
  ]) }));
  assert.equal(safe.instructions, 3);
  assert.deepEqual(safe.unverified, []);
  assert.match(effectsText(safe), /посилань для перевірки немає/);
});

test('наслідки змін: застосована заміна елементів («пункти 5 і 6 замінити пунктом 5») — посилань не шукали, тож сказано про це', async () => {
  const swap = '1) пункти 5 і 6 замінити пунктом 5 такого змісту: «5. Новий текст.»';
  const alone = effectsView(await run({ text: [ORDER_HEAD, `${swap}.`].join('\n') }));
  assert.equal(alone.targets, 0);
  assert.deepEqual(alone.unverified.map((u) => [u.line, u.status]), [[2, 'ok']]);
  assert.match(effectsText(alone), /Наслідків цих змін не перевірено: 1\. .*\n• зміна № 1, рядок 2 .*посилань на замінені елементи сервер не шукає/);
  assert.doesNotMatch(effectsText(alone), /посилань для перевірки немає|сервер їх не застосував/);

  const both = effectsText(effectsView(await run({ text: [ORDER_HEAD, `${swap};`, '2) пункт 12 виключити;', '3) пункт 77 виключити.'].join('\n') })));
  assert.match(both, /Наслідків цих змін не перевірено \(незастосовані — чому, дивіться check_amendments\): 2\./);
});

test('наслідки змін: новий абзац посередині зсуває наступні — посилань на них не шукали; зсув, про який сказано, і вставка в кінці — без застереження', async () => {
  const view = async (...lines) => effectsView(await run({ text: [ORDER_HEAD, ...lines].join('\n') }));
  const mid = await view('1) пункт 6 після абзацу першого доповнити новим абзацом такого змісту: «Новий абзац.».');
  assert.deepEqual(mid.unverified.map((u) => [u.line, u.status]), [[2, 'ok']]);
  assert.match(effectsText(mid), /номери наступних абзаців у ньому зсуваються, а посилань на них сервер не шукає/);
  assert.doesNotMatch(effectsText(mid), /посилань для перевірки немає/);

  const end = await view('1) пункт 4 доповнити новим абзацом такого змісту: «Новий абзац.»;', '2) доповнити Порядок пунктом 13 такого змісту: «13. Новий пункт.».');
  assert.deepEqual(end.unverified, []);
  assert.match(effectsText(end), /посилань для перевірки немає/);
});

test('наслідки змін: вставка посередині, де лічба абзаців непевна (пункти «1) …»), — про зсув і непошукані посилання теж сказано', async () => {
  const base = stubClient();
  const client = { ...base, getText: async (n, ed) => {
    const r = await base.getText(n, ed);
    return { ...r, text: r.text.replace('10. Реєстр ведеться в електронній формі.', '10. Реєстр містить:\n1) номер зразка;\n2) дату внесення.\nВідомості звіряють щороку.\nЗвірку проводить комісія.') };
  } };
  const v = effectsView(await run({ client, text: [ORDER_HEAD, '1) пункт 10 після абзацу другого доповнити новим абзацом такого змісту: «Новий абзац.».'].join('\n') }));
  assert.deepEqual(v.unverified.map((u) => [u.line, u.status, u.label]), [[2, 'check_element', 'перевірте лічбу абзаців']]);
  assert.doesNotMatch(effectsText(v), /посилань для перевірки немає/);
  // «Після абзацу першого»: без рядків пунктів зсуваються лише абзаци після них, а разом із ними — й самі пункти.
  const first = effectsView(await run({ client, text: [ORDER_HEAD, '1) пункт 10 після абзацу першого доповнити новим абзацом такого змісту: «Новий абзац.».'].join('\n') }));
  assert.deepEqual(first.unverified.map((u) => u.status), ['check_element']);
  assert.doesNotMatch(effectsText(first), /посилань для перевірки немає/);
});

test('наслідки змін: нова редакція постановляючої частини — посилань на неї не шукали, тож сказано про це', async () => {
  const v = effectsView(await run({ text: ['Внести до постанови Кабінету Міністрів України від 1 березня 2023 р. № 9001 такі зміни:', '1) постановляючу частину постанови викласти в такій редакції:', '«Кабінет Міністрів України постановляє:', '1. Затвердити Порядок ведення реєстру зразків, що додається.».'].join('\n') }));
  assert.equal(v.targets, 0);
  assert.deepEqual(v.unverified.map((u) => [u.element, u.status]), [['постановляюча частина постанови', 'ok']]);
  assert.doesNotMatch(effectsText(v), /посилань для перевірки немає/);
});

test('наслідки змін: перенумерацію шукали всю, хоч один її елемент виключає інша зміна, — застереження немає', async () => {
  const v = effectsView(await run({ text: [ORDER_HEAD, '1) пункт 8 виключити;', '2) пункти 9–12 вважати відповідно пунктами 8–11;', '3) пункт 12 виключити.'].join('\n') }));
  assert.equal(v.targets, 5);
  assert.deepEqual(v.unverified, []);
});

test('наслідки змін: щось не перевірено з іншої причини — «посилань для перевірки немає» не пишемо', async () => {
  const annexed = effectsText(effectsView(await run({ text: 'Внести до Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001, зміни, що додаються.' })));
  assert.match(annexed, /Змін, викладених окремим документом/);
  assert.doesNotMatch(annexed, /посилань для перевірки немає/);
  const failed = effectsText(effectsView(await run({ client: stubClient({ failText: '9001-2023-п' }) })));
  assert.match(failed, /його наслідки не перевірено/);
  assert.doesNotMatch(failed, /посилань для перевірки немає/);
});

test('наслідки змін: акт не визначено чи інструкцію не розібрано — у переліку з причиною; виключення слів — ні', async () => {
  const unknown = effectsView(await run({ text: 'ЗМІНИ, що вносяться до Порядку видачі вигаданих карток, затвердженого постановою Кабінету Міністрів України від 7 травня 2023 р. № 9999\n1. Пункт 5 виключити.' }));
  assert.equal(unknown.unverified[0]?.nreg, null);
  const block = unverifiedBlock(effectsText(unknown));
  assert.equal(block.length, 2, effectsText(unknown));
  assert.match(block[1], /^• зміна № 1, рядок 2 — пункт 5: не розпізнано — акт не визначено: /);
  // Акт не визначено — редакції й посилання не вигадуємо.
  assert.doesNotMatch(effectsText(unknown), /редакція від|zakon\.rada\.gov\.ua/);

  // Виключення слів нумерації не змінює: на слова не посилаються як на елемент.
  const words = effectsView(await run({ text: `${ORDER_HEAD}\n1. У тексті Порядку слово «безоплатно» виключити.` }));
  assert.equal(words.instructions, 1);
  assert.deepEqual(words.unverified, []);
  assert.doesNotMatch(effectsText(words), UNVERIFIED);
});

test('наслідки змін: інструкцію не розібрано — показуємо, якщо вона може стосуватися елемента; слова в лапках не рахуємо', () => {
  const view = (raw, extra = {}) => effectsView({
    date: null, acts: [], stopReason: null, limits: { perAct: 15, total: 30 },
    rep: { results: [{ ins: { n: 1, line: 7, raw, op: null, ...extra }, r: { status: 'unrecognized', problems: ['вид зміни не розпізнано'] }, nreg: '9001-2023-п' }] },
  }).unverified.length;
  for (const raw of [
    'Пункт 5 разом із приміткою виключити',
    'Додаток 2 викласти в такій редакції: «Додаток 2 …',
    'Пункти 6, 7 вважати пунктом 5',
    // Після слів названо й елемент — у сумніві показуємо.
    'У пункті 4 слово «безоплатно» та абзац другий виключити',
    'У пункті 4 слово «безоплатно» виключити, а пункт 5 виключити',
    'У пункті 4 слово «безоплатно» замінити словом «щодня», пункт 5 втрачає чинність',
    'Пункт 5 втрачає чинність, у пункті 4 слово «безоплатно» виключити',
    // Незнайоме дієслово — може стосуватися елемента.
    'Пункт 5 переставити',
    'У пункті 4 слово «безоплатно» вилучити',
    'Пункт 4 доповнити словами «щодня», виклавши його в новій редакції',
    'Пункт 5 скасувати, пункт 6 доповнити абзацом',
  ]) assert.equal(view(raw), 1, raw);
  for (const raw of [
    'У пункті 4 слово «безоплатно» виключити',
    'У пункті 4 цифри «10» і знак «;» виключити',
    'У пункті 4 слова «пункт 5 виключити» замінити словами «абзац «а» викласти»',
    'Пункт 5 доповнити словами «які виключити неможливо…',
    'Доповнити пункт 5 після абзацу першого новими абзацами',
    'Після пункту 5 доповнити пунктами 5-1, 5-2',
  ]) assert.equal(view(raw), 0, raw);
  // Зміни окремим документом мають власний рядок, а на речення, назву, вступну частину не посилаються як на елемент.
  assert.equal(view('Порядок викласти в редакції, що додається', { annexed: true }), 0);
  for (const type of ['sentence', 'heading', 'title', 'preamble']) assert.equal(view('…', { op: 'restate', target: [{ type, num: '1' }] }), 0, type);
  for (const type of ['operative', 'parts']) assert.equal(view('…', { op: 'restate', target: [{ type, num: '' }] }), 1, type);
});

test('наслідки змін: текст акта не отримано — сказано про акт загалом, без повтору кожної його зміни', async () => {
  const v = effectsView(await run({ client: stubClient({ failText: '9001-2023-п' }) }));
  assert.deepEqual(v.unverified, []);
  const t = effectsText(v);
  assert.match(t, /Змінюваний акт 9001-2023-п — .*його наслідки не перевірено/);
  assert.doesNotMatch(t, UNVERIFIED);
});

test('наслідки змін: документ «перевірте, чи це той документ» — виключення й вставку посередині названо неперевіреними, а не пропущено', async () => {
  const key = '9001-2023-п@20250605';
  const keep = TEXTS[key];
  TEXTS[key] = keep.replace('7. Відомості реєстру відкриті.', ['7. Відомості реєстру:', 'відкриті;', 'оновлюються щодня.'].join('\n'));
  try {
    const v = effectsView(await run({ text: [
      'Кабінет Міністрів України постановляє: Внести до Порядку ведення реєстру зразків, затвердженого постановою Кабінету Міністрів України від 1 березня 2023 р. № 9001, зміни, що додаються.',
      'ЗМІНИ, що вносяться до Порядку ведення реєстру зразків у вигаданих органах',
      '1. Пункт 5 виключити.',
      '2. Пункт 7 після абзацу першого доповнити новим абзацом такого змісту: «упорядковуються за датою;».',
    ].join('\n') }));
    assert.equal(v.targets, 0);
    assert.deepEqual(v.unverified.map((u) => [u.instruction, u.status, u.label]), [
      [1, 'check_element', 'перевірте, чи це той документ'],
      [2, 'check_element', 'перевірте, чи це той документ'],
    ]);
    assert.match(effectsText(v), /Наслідків цих змін не перевірено/);
  } finally {
    TEXTS[key] = keep;
  }
});

test('наслідки змін: постанова змінює акт цілий, а заголовок змін називає документ коротше, ніж в акті, — виключення й вставку посередині названо неперевіреними', async () => {
  // #172: «перевірте, чи це той документ» за назвою документа в офіційному тексті акта (а не в постанові).
  const key = '9001-2023-п@20250605';
  const keep = TEXTS[key];
  TEXTS[key] = keep.replace('7. Відомості реєстру відкриті.', ['7. Відомості реєстру:', 'відкриті;', 'оновлюються щодня.'].join('\n'));
  try {
    const v = effectsView(await run({ text: [
      'Кабінет Міністрів України постановляє: Внести до постанови Кабінету Міністрів України від 1 березня 2023 р. № 9001 «Про затвердження Порядку ведення реєстру зразків» зміни, що додаються.',
      'ЗМІНИ, що вносяться до Порядку ведення реєстру',
      '1. Пункт 5 виключити.',
      '2. Пункт 7 після абзацу першого доповнити новим абзацом такого змісту: «упорядковуються за датою;».',
    ].join('\n') }));
    assert.equal(v.targets, 0);
    assert.deepEqual(v.unverified.map((u) => [u.instruction, u.status, u.label]), [
      [1, 'check_element', 'перевірте, чи це той документ'],
      [2, 'check_element', 'перевірте, чи це той документ'],
    ]);
    assert.match(effectsText(v), /Наслідків цих змін не перевірено/);
  } finally {
    TEXTS[key] = keep;
  }
});
