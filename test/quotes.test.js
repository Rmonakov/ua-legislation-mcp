// Перевірка цитат у check_references (етап 0.2д, пункт 1). Без мережі: вигаданий закон «Про вигаданий облік кіз»
// у двох редакціях (у новій змінено частину другу статті 2), перелік документів — test/fake-rada.js плюс цей закон.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../src/index-store.js';
import { RadaError } from '../src/rada-client.js';
import { findReferences } from '../src/references.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { checkQuote, closestDiff, findQuotes, quoteParts, tokenize } from '../src/quotes.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const NREG = '9001-20';
const DOC_LINE = `901\t${NREG}\tПро вигаданий облік кіз\t5\t1\t1:20230315:9001-IX\t\t0\t20250301`;
const CARD = {
  nreg: NREG, nazva: 'Про вигаданий облік кіз', status: 5, orgdat: 20230315, orgnum: '9001-IX', poddat: 20250301, types: '1', org: 1,
  eds: [{ datred: 20230315, pidstava: '' }, { datred: 20250301, pidstava: '9100-20' }],
};
const TEXT_NEW = [
  'ЗАКОН УКРАЇНИ',
  'Про вигаданий облік кіз',
  'Цей Закон визначає вигадані засади обліку кіз.',
  'Стаття 1. Визначення термінів',
  '1. У цьому Законі терміни вживаються в такому значенні:',
  '1) коза - свійська тварина, внесена до реєстру;',
  '2) реєстр - вигадана база даних про кіз.',
  'Стаття 2. Ведення реєстру',
  '1. Реєстр веде центральний орган виконавчої влади.',
  "2. Реєстр оновлюється протягом п'яти робочих днів з дня надходження заяви.",
  '{Частина друга статті 2 в редакції Закону № 9100-IX від 01.02.2025}',
  'Стаття 3. Права власника',
  '1. Власник кози має право на безоплатну довідку з реєстру.',
  '2. Довідка видається протягом трьох днів.',
].join('\r\n');
const TEXT_OLD = TEXT_NEW.replace("протягом п'яти робочих днів", 'протягом десяти днів').replace(/\{Частина друга[^}]*\}\r\n/, '');
const TEXTS = { 20250301: TEXT_NEW, 20230315: TEXT_OLD };

// Другий вигаданий акт — щоб перевірити, що буде з цитатою акта, на який не вистачило часу.
const NREG2 = '9002-20';
const DOC_LINE2 = `902\t${NREG2}\tПро вигадане утримання овець\t5\t1\t1:20230316:9002-IX\t\t0\t20230316`;
const CARD2 = { ...CARD, nreg: NREG2, nazva: 'Про вигадане утримання овець', orgdat: 20230316, orgnum: '9002-IX', poddat: 20230316, eds: [{ datred: 20230316, pidstava: '' }] };

function makeIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-quotes-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(`${DOC_TXT}\r\n${DOC_LINE}\r\n${DOC_LINE2}`));
  return idx;
}
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };

/** Клієнт без мережі: кожен «запит» просуває годинник на perRequestMs. */
function stubClient({ clock = { t: 0 }, perRequestMs = 0, estimate = false, failOld = null } = {}) {
  const requests = [];
  return {
    requests,
    peekCard: () => null,
    hasText: () => false,
    ...(estimate ? { estimateWaitMs: (n) => n * perRequestMs } : {}),
    async getCard(n) {
      requests.push(`card ${n}`);
      clock.t += perRequestMs;
      if (n === NREG2) return CARD2;
      if (n !== NREG) throw new Error(`немає картки ${n}`);
      return CARD;
    },
    async getText(n, ed) {
      requests.push(`text ${n}@${ed}`);
      clock.t += perRequestMs;
      if (failOld && String(ed) !== '20250301') throw failOld;
      if (n === NREG2) return { text: 'ЗАКОН УКРАЇНИ\r\nПро вигадане утримання овець\r\nСтаття 1. Вівці утримуються.', edition: String(ed), card: CARD2 };
      return { text: TEXTS[ed], edition: String(ed), card: CARD };
    },
  };
}

const LAW = 'Закону України від 15.03.2023 № 9001-IX «Про вигаданий облік кіз»';
const CONCLUSION = [
  `1. Частиною першою статті 2 ${LAW} визначено, що «реєстр веде центральний орган виконавчої влади».`,
  `2. Частиною другою статті 2 ${LAW} встановлено: «Реєстр оновлюється протягом десяти днів з дня надходження заяви».`,
  `3. Частиною першою статті 2 ${LAW} передбачено, що «власник кози має право на безоплатну довідку з реєстру».`,
  `4. Пунктом 2 частини першої статті 1 ${LAW} визначено, що «реєстр – вигадана база даних про кіз».`,
  `5. Статтею 3 ${LAW} передбачено, що «довідка видається протягом трьох робочих днів».`,
  `6. Законом України «Про вигаданий облік кіз» визначено, що «реєстр веде центральний орган виконавчої влади».`,
  '7. Законодавством визначено, що «облік кіз здійснюється щоденно в усіх областях».',
  `8. У частині другій статті 2 ${LAW} слова «п'яти робочих» замінити словами «семи».`,
  `9. Статтею 3 ${LAW} встановлено, що власник має «право на безоплатні довідки з реєстру».`,
  `10. У статті 1 ${LAW} визначено термін «коза».`,
  `11. Закон передбачає, що «реєстр веде центральний орган виконавчої влади» (частина перша статті 2 ${LAW}).`,
  '12. Проєкт постанови «Про затвердження вигаданого порядку обліку кіз» погоджено.',
].join('\n');

test('цитати: які лапки — цитати і до якої згадки належать', () => {
  const found = findReferences(CONCLUSION);
  const qs = findQuotes(found.text, found.mentions, found.lineAt);
  const lines = qs.map((q) => q.line);
  // рядок 8 — інструкція змін, рядок 12 — назва проєкту: не цитати.
  assert.deepEqual(lines, [1, 2, 3, 4, 5, 6, 7, 9, 10, 11]);
  const byLine = Object.fromEntries(qs.map((q) => [q.line, q]));
  assert.equal(byLine[7].mention, null);
  assert.equal(byLine[7].reason, 'не названо акт чи статтю');
  assert.deepEqual(byLine[1].mention.elements, ['частиною першою статті 2']);
  assert.deepEqual(byLine[11].mention.elements, ['частина перша статті 2']);
  assert.deepEqual(byLine[6].mention.elements, []);
});

test('цитати: звірка з чинною і попередньою редакціями, звіт', async () => {
  const client = stubClient();
  const rep = await checkReferences({ text: CONCLUSION, client, index: makeIndex(), dicts: DICTS, budgetMs: 40000 });
  const v = reportView(rep);
  const byLine = Object.fromEntries(v.quotes.map((q) => [q.line, q]));
  assert.equal(byLine[1].status, 'exact');
  assert.equal(byLine[4].status, 'exact'); // тире «–» і «-» — однаково
  assert.equal(byLine[10].status, 'exact'); // короткий вираз — лише в названому елементі
  assert.equal(byLine[11].status, 'exact'); // згадка в дужках після цитати
  assert.deepEqual([byLine[6].status, byLine[6].where], ['exact', 'Стаття 2 → частина перша']);
  // Застаріла: у чинній редакції інакше, у попередній — дослівно.
  assert.equal(byLine[2].status, 'old');
  assert.match(byLine[2].note, /у чинній редакції інакше; у редакції від 15\.03\.2023 такий текст був \(дослівно; шукали в усьому тексті тієї редакції\) \(змінено редакцією від 01\.03\.2025, підстава — № 9100-IX \(nreg 9100-20\)\)/);
  assert.match(byLine[2].diff.official, /\*\*п'яти робочих\*\*/);
  // В іншому елементі.
  assert.equal(byLine[3].status, 'elsewhere');
  assert.match(byLine[3].note, /дослівно є: Стаття 3 → частина перша — перевірте номер елемента/);
  // З відмінностями (і в попередній редакції так само немає).
  assert.equal(byLine[5].status, 'diff');
  assert.equal(byLine[5].diff.quote, 'довідка видається протягом трьох **робочих** днів');
  assert.equal(byLine[5].diff.official, 'Довідка видається протягом трьох днів');
  assert.equal(byLine[9].status, 'forms');
  assert.match(byLine[9].note, /«безоплатні» → «безоплатну»; «довідки» → «довідку»/);
  assert.equal(byLine[7].status, 'not_checked');
  // Попередню редакцію завантажено один раз на всі цитати.
  assert.equal(client.requests.filter((r) => r === `text ${NREG}@20230315`).length, 1);

  const text = reportText(v);
  assert.match(text, /Цитати: 10 — дослівно 5, дослівно, крім форм слів 1, з відмінностями 1, в іншому місці акта 1, застарілі 1, не перевірено 1\. Переказ без лапок сервер не перевіряє\./);
  assert.match(text, /• рядок 5 — Статтею 3 Закону .*\(9001-20, ред\. від 01\.03\.2025\): з відмінностями\.\n {2}У тексті: «довідка видається протягом трьох \*\*робочих\*\* днів»\n {2}Офіційний: «Довідка видається протягом трьох днів»/);
  assert.match(text, /• рядок 7 — «облік кіз здійснюється щоденно в усіх областях»: не перевірено — не названо акт чи статтю\./);
  assert.match(text, /\| 6 \| 6 \| .* \| дослівно \(Стаття 2 → частина перша\) \| 01\.03\.2025 https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/9001-20\/ed20250301 \|/);
  // Згадки й елементи перевіряються, як і раніше.
  assert.ok(v.items.some((x) => x.nreg === NREG && /статті 2: є/.test(x.elements)));
});

test('цитати: попередні редакції — у межах ліміту часу; що не встигло — повторний виклик', async () => {
  const clock = { t: 0 };
  const client = stubClient({ clock, perRequestMs: 15000, estimate: true });
  const text = `Частиною другою статті 2 ${LAW} встановлено: «Реєстр оновлюється протягом десяти днів з дня надходження заяви».`;
  const v = reportView(await checkReferences({ text, client, index: makeIndex(), dicts: DICTS, budgetMs: 40000, now: () => clock.t }));
  assert.equal(v.quotes[0].status, 'diff');
  assert.equal(v.quotes[0].oldSkipped, true);
  assert.match(reportText(v), /з відмінностями; попередні редакції в цьому виклику не перевірено — викличте check_references ще раз з тим самим текстом\./);
  assert.ok(!client.requests.includes(`text ${NREG}@20230315`));
});

test('цитата до елемента з розірваним номером («статті 2 1» = 2¹?) — не перевірено з правильною причиною; акт не «потребує уваги»', async () => {
  const text = `Статтею 2 1 ${LAW} встановлено: «Реєстр оновлюється протягом десяти днів з дня надходження заяви».`;
  const v = reportView(await checkReferences({ text, client: stubClient(), index: makeIndex(), dicts: DICTS, budgetMs: 40000 }));
  assert.equal(v.quotes[0].status, 'not_checked');
  assert.match(v.quotes[0].note, /номер згаданого елемента неоднозначний/);
  assert.equal(v.items[0].elements, 'статтею 2 1: не перевірено');
  assert.equal(v.summary.acts.problems, 0);
  assert.equal(v.summary.elements.unchecked, 1);
});

test('понад 20 елементів в одній згадці («статтями 1-25») — решта «не перевірено», а не відкинута мовчки', async () => {
  const v = reportView(await checkReferences({ text: `Статтями 1-25 ${LAW} урегульовано ведення реєстру.`, client: stubClient(), index: makeIndex(), dicts: DICTS, budgetMs: 40000 }));
  const it = v.items[0];
  assert.match(it.elements, /; ще 5: не перевірено$/);
  assert.ok(it.issues.includes('елемент «Статтями 1-25» — перевірено перші 20 елементів переліку, ще 5 не перевірено — звірте вручну'), it.issues.join('; '));
  // У вигаданому законі три статті: 17 з перших 20 — «немає»; решта 5 — у «не перевірено» довідки.
  assert.deepEqual([v.summary.elements.total, v.summary.elements.missing, v.summary.elements.unchecked], [25, 17, 1]);
  assert.match(reportText(v), /статей і пунктів у згадках: 1/);
});

test('цитати без згадок і в тексті без цитат', async () => {
  const v = reportView(await checkReferences({ text: `Статтею 2 ${LAW} урегульовано ведення реєстру.`, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  assert.deepEqual(v.quotes, []);
  assert.match(reportText(v), /Цитати: у тексті не знайдено цитат норм .* Переказ без лапок сервер не перевіряє\./);
});

test('звірка: пропуски «…», надрядкові номери, багатоабзацна цитата', () => {
  const hay = tokenize(TEXT_NEW.replace(/\r\n/g, '\n'));
  const t = [{ label: 'акт', toks: hay }];
  const res = (q) => checkQuote(quoteParts(q), { targets: t, docToks: hay, actOnly: false }).status;
  assert.equal(res('Реєстр оновлюється … з дня надходження заяви'), 'exact');
  assert.equal(res('з дня надходження … реєстр оновлюється'), 'diff'); // частини не в тому порядку — не дослівно
  assert.equal(res('1) коза – свійська тварина, внесена до реєстру;\n2) реєстр – вигадана база даних про кіз'), 'exact');
  // «14¹», «14-1» і злите «141» порталу — те саме число.
  const sup = tokenize('статтею 141 Кодексу');
  assert.equal(checkQuote(quoteParts('статтею 14¹ Кодексу'), { targets: [{ label: 'x', toks: sup }], docToks: sup, actOnly: false }).status, 'exact');
  assert.equal(checkQuote(quoteParts('статтею 14-1 Кодексу'), { targets: [{ label: 'x', toks: sup }], docToks: sup, actOnly: false }).status, 'exact');
  // Різниця: незмінене довге — «…», змінене — жирним.
  const d = closestDiff(quoteParts('Реєстр оновлюється протягом десяти днів'), hay);
  assert.deepEqual([d.quote, d.official], ['Реєстр оновлюється протягом **десяти** днів', "Реєстр оновлюється протягом **п'яти робочих** днів"]);
});

test('цитати: назви, заперечення, текст проєкту і таблиці — не цитати норм', () => {
  const text = [
    `1. Статтею 2 ${LAW} визначено, що реєстр веде державне підприємство «Вигаданий центр обліку кіз».`,
    `2. Статтею 1 ${LAW} не визначено термін «електронний паспорт кози».`,
    `3. Видатки передбачено ${LAW} за бюджетною програмою 9999999 «Вигадана субвенція на облік кіз».`,
    '4. Пунктом 5 проєкту Порядку визначено, що «заява подається в електронній формі через кабінет».',
    `5. Статтею 2 ${LAW} визначено: «реєстр веде | центральний орган виконавчої влади».`,
    `6. Статтею 2 ${LAW} визначено, що «реєстр веде центральний орган виконавчої влади».`,
  ].join('\n');
  const found = findReferences(text);
  assert.deepEqual(findQuotes(found.text, found.mentions, found.lineAt).map((q) => q.line), [6]);
});

test('звірка: форми слів, дефіс, злитий з PDF', () => {
  const hay = tokenize('Нормативно-правових актів, інженерно-технічних заходів і діяльності суб’єктів');
  const t = [{ label: 'x', toks: hay }];
  const res = (q) => checkQuote(quoteParts(q), { targets: t, docToks: hay, actOnly: false });
  // 1–2 слова (термін) в іншій формі — «крім форм слів», але без «потребують уваги» (див. тест звіту).
  assert.equal(res('нормативно-правові акти').status, 'forms');
  assert.equal(res('нормативно-правові акти').short, true);
  assert.equal(res('нормативно-правові акти, інженерно-технічних').status, 'forms');
  assert.deepEqual(res('нормативно-правові акти, інженерно-технічних').forms, [['нормативно-правові', 'Нормативно-правових'], ['акти', 'актів']]);
  assert.equal(res('інженернотехнічних заходів і діяльності').status, 'exact');
  assert.equal(res('заходів і діяльність суб\'єктів').status, 'forms');
  // Інше слово з тим самим початком — не форма.
  assert.notEqual(res('нормативи актів, інженерно-технічних').status, 'forms');
});

test('цитати: помилка порталу на попередній редакції — без марного «викличте ще раз»; ліміт — з ним', async () => {
  const text = `Частиною другою статті 2 ${LAW} встановлено: «Реєстр оновлюється протягом десяти днів з дня надходження заяви».`;
  const run = async (failOld) => reportView(await checkReferences({ text, client: stubClient({ failOld }), index: makeIndex(), dicts: DICTS }));
  const v1 = await run(new RadaError('not_found', 'Тексту цієї редакції на порталі немає', 404));
  assert.equal(v1.quotes[0].status, 'diff');
  assert.match(v1.quotes[0].note, /попередню редакцію отримати не вдалося: Тексту цієї редакції на порталі немає/);
  assert.doesNotMatch(v1.quotes[0].note, /викличте/);
  const v2 = await run(new RadaError('daily_limit', 'Вичерпано добовий ліміт'));
  assert.equal(v2.quotes[0].oldSkipped, true);
  assert.match(v2.quotes[0].note, /викличте check_references ще раз/);
});

test('цитати: акт, на який не вистачило часу, — «не перевірено в цьому виклику»', async () => {
  const clock = { t: 0 };
  const text = `Статтею 1 Закону України від 16.03.2023 № 9002-IX «Про вигадане утримання овець» урегульовано утримання овець.\nЧастиною другою статті 2 ${LAW} встановлено: «Реєстр оновлюється протягом п'яти робочих днів».`;
  const v = reportView(await checkReferences({ text, client: stubClient({ clock, perRequestMs: 50000, estimate: true }), index: makeIndex(), dicts: DICTS, budgetMs: 40000, now: () => clock.t }));
  assert.equal(v.quotes[0].status, 'not_checked');
  assert.match(v.quotes[0].note, /не перевірено — не перевірено в цьому виклику/);
});

// ─── Довідка про перевірку (рішення власника 11.12.2026) ───────────────────

test('довідка: першим блоком; ⚠ з рядками для цитат і елементів; неперевірене перелічено завжди', async () => {
  const v = reportView(await checkReferences({ text: CONCLUSION, client: stubClient(), index: makeIndex(), dicts: DICTS, budgetMs: 40000 }));
  const t = reportText(v);
  assert.match(t, /^Довідка про перевірку \(офіційна база «Законодавство України», data\.rada\.gov\.ua; \d\d\.\d\d\.\d{4}\)\n/);
  assert.match(t, /\n✔ Акти: \d+ згадок — реквізити, назви й чинність збігаються з базою\./);
  assert.match(t, /\n✔ Статті й пункти: \d+ — є в редакціях\./);
  // Рядки 2, 3, 5 — застаріла, в іншому місці, з відмінностями; рядок 9 — форми слів; рядок 7 — не перевірено.
  assert.match(t, /\n⚠ Цитати: 10 — дослівно 5; дослівно, крім форм слів, 1 — перевірте пари слів; не збігаються з офіційним текстом 3 \(рядки 2, 3, 5\)\./);
  assert.match(t, /\nНе перевірено: цитат: 1; .*зміст, висновки й оцінки — це робота юриста\./);
  assert.equal(v.summary.quotes.problems, 3);
  // Довідка — до решти звіту.
  assert.ok(t.indexOf('Довідка про перевірку') < t.indexOf('Перевірка посилань на акти України'));
});

test('довідка: усе збігається — лише ✔; переказ без лапок і акти ЄС — у «Не перевірено»', async () => {
  const text = [
    `1. Частиною першою статті 2 ${LAW} визначено, що «реєстр веде центральний орган виконавчої влади».`,
    `2. Відповідно до статті 3 ${LAW} довідку видають безоплатно.`,
    '3. Див. також Регламент (ЄС) 2016/679.',
  ].join('\n');
  const v = reportView(await checkReferences({ text, client: stubClient(), index: makeIndex(), dicts: DICTS, budgetMs: 40000 }));
  const t = reportText(v);
  assert.match(t, /\n✔ Акти: 2 згадок — реквізити, назви й чинність збігаються з базою\./);
  assert.match(t, /\n✔ Статті й пункти: 2 — є в редакціях\./);
  assert.match(t, /\n✔ Цитати: 1 — дослівно 1\./);
  assert.match(t, /\nНе перевірено: посилань на статті й пункти без цитати: 1 — зміст переказу сервер не звіряє; актів ЄС: 1; зміст, висновки й оцінки — це робота юриста\./);
  assert.doesNotMatch(t, /⚠/);
  assert.doesNotMatch(t, /Через скорочену назву/, 'скорочень немає — і рядка про них немає');
});

test('довідка: згадки через «(далі – Закон)» — окремий рядок з кількістю і рядками: акт визначено за скороченням', async () => {
  const text = [
    'Закон України від 15.03.2023 № 9001-IX «Про вигаданий облік кіз» (далі – Закон) визначає засади обліку.',
    'Статтею 2 Закону врегульовано ведення реєстру.',
    'Відповідно до статті 3 Закону довідку видають безоплатно.',
  ].join('\n');
  const v = reportView(await checkReferences({ text, client: stubClient(), index: makeIndex(), dicts: DICTS, budgetMs: 40000 }));
  const t = reportText(v);
  assert.equal(v.summary.alias, 2);
  assert.deepEqual(v.summary.aliasLines, [2, 3]);
  // ✔ для акта і статей лишається (їх звірено з базою), але людина бачить, що акт визначено не за реквізитами.
  assert.match(t, /\n✔ Статті й пункти: 2 — є в редакціях\.\n• Через скорочену назву \(«\(далі – …\)»\): 2 згадок \(рядки 2, 3\) — акт визначено за скороченням, а не за реквізитами в згадці; звірте, чи це той акт\.\n/);
  assert.ok(t.indexOf('Через скорочену назву') < t.indexOf('Не перевірено:'));
});

test('довідка: немає статті, інша назва, нерозпізнана згадка — ⚠ з рядками', async () => {
  const text = [
    `1. Статтею 99 ${LAW} нічого не встановлено.`,
    '2. Закон України від 15.03.2023 № 9001-IX «Про вигаданий облік овець» діє.',
    '3. Закон України від 01.01.2001 № 1-IX «Про неіснуюче» діє.',
  ].join('\n');
  const v = reportView(await checkReferences({ text, client: stubClient(), index: makeIndex(), dicts: DICTS, budgetMs: 40000 }));
  const t = reportText(v);
  assert.match(t, /\n⚠ Акти: \d+ згадок — потребують уваги 1 \(рядки 2\): реквізити, назва чи чинність не збігаються з базою або не перевірено\./);
  assert.match(t, /\n⚠ Статті й пункти: 1 — немає в редакції: 1 \(рядки 1\)\./);
  assert.match(t, /нерозпізнаних згадок: 1 \(рядки 3\)/);
  assert.doesNotMatch(t, /✔ Цитати/);
});

test('довідка: акти не перевірено в цьому виклику — про це в «Не перевірено», ✔ для них не ставиться', async () => {
  const clock = { t: 0 };
  const text = `Статтею 2 ${LAW} і статтею 1 Закону України від 16.03.2023 № 9002-IX «Про вигадане утримання овець» визначено порядок.`;
  const v = reportView(await checkReferences({ text, client: stubClient({ clock, perRequestMs: 30000, estimate: true }), index: makeIndex(), dicts: DICTS, budgetMs: 40000, now: () => clock.t }));
  const t = reportText(v);
  assert.match(t, /Не перевірено: актів у цьому виклику: 1 — викличте check_references ще раз з тим самим текстом; .*статей і пунктів у згадках: 1/);
  assert.match(t, /\n• Акти: 2 згадок — розбіжностей не знайдено, але 1 з них звірено лише з переліком документів, без картки акта/);
  assert.doesNotMatch(t, /✔ Акти|✔ Статті й пункти/);
});

test('довідка: портал відмовив (добовий ліміт) — акти без картки не отримують ✔, причина — у «Не перевірено»', async () => {
  const client = stubClient();
  const limit = new RadaError('daily_limit', 'Вичерпано добовий ліміт запитів до порталу');
  const getCard = client.getCard;
  client.getCard = async (n) => {
    if (n === NREG2) throw limit;
    return getCard(n);
  };
  const text = [`Закон України від 15.03.2023 № 9001-IX «Про вигаданий облік кіз» діє.`, 'Закон України від 16.03.2023 № 9002-IX «Про вигадане утримання овець» діє.', 'Згідно з цим Законом і проєктом постанови «Про вигадане» усе гаразд.'].join('\n');
  const t = reportText(reportView(await checkReferences({ text, client, index: makeIndex(), dicts: DICTS, budgetMs: 40000 })));
  assert.doesNotMatch(t, /✔ Акти/);
  assert.match(t, /\n⚠ Акти: 2 згадок — потребують уваги 1 \(рядки 2\)/);
  assert.match(t, /згадок, які не вдалося перевірити: 1/);
  // Відмова на першому акті — решту не запитуємо; причина — у «Не перевірено».
  const c2 = stubClient();
  c2.getCard = async () => {
    throw limit;
  };
  const t2 = reportText(reportView(await checkReferences({ text, client: c2, index: makeIndex(), dicts: DICTS, budgetMs: 40000 })));
  assert.match(t2, /Не перевірено: актів: 1 — Вичерпано добовий ліміт запитів до порталу; згадок, які не вдалося перевірити: 1; статус і назву без картки акта \(лише за переліком документів\): згадок 2/);
  assert.doesNotMatch(t2, /✔ Акти/);
});
