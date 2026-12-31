import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decodeCp1251, decodeCp1251Fallback, charsetOf, decodeText } from '../src/cp1251.js';
import { classifyLines, normalizeArticleId, extractArticle, findInText, headingOf, outline, page } from '../src/text.js';
import { parseStructure } from '../src/structure.js';
import { parseDocRef, normalizeEdition, summarizeCard, cardToText, encodeNregPath, siteLink, fmtDate, basisLabel, fmtEditionDate, fmtFutureEdition, parsePublications, publicationLabel } from '../src/format.js';
import { loadConfig, defaultCacheDir, VERSION } from '../src/config.js';
import { parseDocLine, normalizeForSearch } from '../src/index-store.js';
import { TEXT_1315_CURRENT, CARD_1315, encodeCp1251 } from './fake-rada.js';

test('cp1251: резервний декодер збігається з вбудованим і правильно читає українські літери', () => {
  const all = Buffer.from([...Array(256).keys()]);
  const fb = decodeCp1251Fallback(all);
  assert.equal(fb.length, 256);
  let native = null;
  try {
    native = new TextDecoder('windows-1251').decode(all);
  } catch {
    /* без ICU */
  }
  if (native) assert.equal(fb, native);
  const s = 'Ґанок, їжак, єнот, Іван — № 5 «тест»';
  assert.equal(decodeCp1251(encodeCp1251(s)), s);
});

test('номер статті нормалізується', () => {
  assert.equal(normalizeArticleId('23'), '23');
  assert.equal(normalizeArticleId('Стаття 23.'), '23');
  assert.equal(normalizeArticleId('23¹'), '23-1');
  assert.equal(normalizeArticleId('23 – 1'), '23-1');
  assert.equal(normalizeArticleId('ст. 23-1'), '23-1');
});

test('витяг статті: межі, примітки, розділ', () => {
  const a = extractArticle(TEXT_1315_CURRENT, '23');
  assert.equal(a.found, true);
  assert.match(a.text, /^Стаття 23\. Тестова стаття/);
  assert.match(a.text, /в редакції Закону № 4196-IX/);
  assert.match(a.text, /Друга частина/);
  assert.doesNotMatch(a.text, /Стаття 23-1/);
  assert.equal(a.section, 'Розділ II. ОРГАНИ СТАНДАРТИЗАЦІЇ');
  const b = extractArticle(TEXT_1315_CURRENT, '23¹');
  assert.equal(b.found, true);
  assert.match(b.text, /Додаткова стаття/);
  const c = extractArticle(TEXT_1315_CURRENT, '25');
  assert.equal(c.found, false);
  const d = extractArticle(TEXT_1315_CURRENT, '23-5');
  assert.equal(d.found, false);
  assert.ok(d.suggestions.some((s) => s.startsWith('Стаття 23')));
});

test('пошук у тексті показує статтю і контекст; зміст; сторінки', () => {
  const r = findInText(TEXT_1315_CURRENT, 'добровільно');
  assert.equal(r.total, 1);
  assert.equal(r.matches[0].article, 'Стаття 23. Тестова стаття');
  assert.match(r.matches[0].snippet, /добровільно/);
  const o = outline(TEXT_1315_CURRENT);
  assert.deepEqual(
    o.items.map((i) => i.text),
    ['Розділ I. ЗАГАЛЬНІ ПОЛОЖЕННЯ', 'Стаття 1. Визначення термінів', 'Стаття 2. Сфера дії Закону', 'Розділ II. ОРГАНИ СТАНДАРТИЗАЦІЇ', 'Стаття 23. Тестова стаття', 'Стаття 23-1. Додаткова стаття', 'Стаття 24. Прикінцеві положення'],
  );
  const sec = findInText(TEXT_1315_CURRENT, 'органи');
  assert.equal(sec.matches[0].article, 'Розділ II. ОРГАНИ СТАНДАРТИЗАЦІЇ', 'назва розділу не належить попередній статті');
  const p = page('abcdef', 2, 3);
  assert.deepEqual([p.chunk, p.start, p.end, p.more], ['cde', 2, 5, true]);
});

test('розбір посилань і кодів документів', () => {
  assert.deepEqual(parseDocRef('1315-18'), { nreg: '1315-18', edition: null });
  assert.deepEqual(parseDocRef('1315-18@20200419'), { nreg: '1315-18', edition: '20200419' });
  assert.deepEqual(parseDocRef('https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828#n123'), { nreg: '1315-18', edition: '20250828' });
  assert.deepEqual(parseDocRef('https://zakon.rada.gov.ua/laws/show/254%D0%BA/96-%D0%B2%D1%80'), { nreg: '254к/96-вр', edition: null });
  assert.deepEqual(parseDocRef('https://zakon.rada.gov.ua/go/1178-2022-п'), { nreg: '1178-2022-п', edition: null });
  assert.deepEqual(parseDocRef('https://zakon.rada.gov.ua/laws/show/1315-18/print'), { nreg: '1315-18', edition: null });
  assert.equal(encodeNregPath('254к/96-вр'), '254%D0%BA/96-%D0%B2%D1%80');
  assert.equal(siteLink('1315-18', '20250828'), 'https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828');
  assert.equal(normalizeEdition('28.08.2025'), '20250828');
  assert.equal(normalizeEdition('ed20250828'), '20250828');
  assert.equal(normalizeEdition('2025-08-28'), '20250828');
  assert.equal(normalizeEdition(undefined), null);
  assert.throws(() => normalizeEdition('вчора'));
  assert.equal(fmtDate('20250828'), '28.08.2025');
});

test('картка: поточна і майбутні редакції', () => {
  const s = summarizeCard(CARD_1315, { today: '20261124' });
  assert.equal(s.currentEdition, '20250828');
  assert.equal(s.status.label, 'Чинний');
  assert.deepEqual(s.futureEditions.map((e) => e.date), ['30000101']);
  assert.equal(s.futureEditions[0].basis, '3153-20');
  assert.equal(fmtEditionDate('30000101'), 'дата набрання чинності ще не визначена');
  assert.equal(fmtEditionDate('20270101'), '01.01.2027');
  assert.equal(basisLabel('4196-20'), '№ 4196-IX (nreg 4196-20)');
  assert.equal(basisLabel('2581-19'), '№ 2581-VIII (nreg 2581-19)');
  assert.equal(basisLabel('4196-IX'), '№ 4196-IX');
  assert.equal(basisLabel('1178-2022-п'), 'nreg 1178-2022-п');
  assert.equal(basisLabel(null), '');
  assert.equal(s.link, 'https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828');
});

test('налаштування: до офіційного порталу пауза не менша за 5 с', () => {
  assert.equal(loadConfig({ RADA_PACE_SECONDS: '1' }).paceMs, 5000);
  assert.equal(loadConfig({}).paceMs, 6000);
  assert.equal(loadConfig({ RADA_PACE_SECONDS: '' }).paceMs, 6000);
  assert.equal(loadConfig({ RADA_BASE_URL: 'http://127.0.0.1:1', RADA_PACE_SECONDS: '0' }).paceMs, 0);
  assert.equal(loadConfig({ RADA_DAILY_LIMIT: '999999' }).dailyRequestLimit, 100000);
});

test('налаштування: незамінені шаблони Claude Desktop і відносні шляхи ігноруються', () => {
  const c = loadConfig({ RADA_CACHE_DIR: '${user_config.cache_dir}', RADA_PACE_SECONDS: '${user_config.pace_seconds}', RADA_DAILY_LIMIT: '${user_config.daily_limit}' });
  assert.equal(c.cacheDir, defaultCacheDir());
  assert.equal(c.paceMs, 6000);
  assert.equal(c.dailyRequestLimit, 2000);
  assert.equal(loadConfig({ RADA_CACHE_DIR: 'relative/dir' }).cacheDir, defaultCacheDir());
});

test('рядок дампу doc.txt: назва з табуляціями, видавник, номер', () => {
  const d = parseDocLine('8\t100-20\tПро\tтест\tз табуляцією\t5\t1\t1:20200101:100-IX\t\t0\t20200101');
  assert.equal(d.nreg, '100-20');
  assert.equal(d.title, 'Про тест з табуляцією');
  assert.equal(d.status, 5);
  assert.deepEqual(d.organs, [{ org: 1, date: '20200101', num: '100-IX' }]);
  assert.equal(normalizeForSearch('Про «Тест» — №5'), 'про тест - 5');
});

const clone = (o) => JSON.parse(JSON.stringify(o));
const PUBS = new Map([[1, 'Відомості Верховної Ради України'], [8, 'Голос України'], [9, "Урядовий кур'єр"], [19, 'Офіційний вісник України']]);

test('1. is_archive: портал віддає 0 | 1 (а не isArchive: true)', () => {
  assert.equal(CARD_1315.is_archive, 0, 'фікстура — справжня картка');
  assert.equal(summarizeCard(CARD_1315).isArchive, false);
  assert.doesNotMatch(cardToText(summarizeCard(CARD_1315)), /архівна копія/);
  const arch = { ...clone(CARD_1315), is_archive: 1 };
  assert.equal(summarizeCard(arch).isArchive, true);
  assert.match(cardToText(summarizeCard(arch)), /Увага: картка позначена як архівна копія документа\./);
  assert.equal(summarizeCard({ ...clone(CARD_1315), is_archive: '1' }).isArchive, true);
  const old = clone(CARD_1315);
  delete old.is_archive;
  old.isArchive = true; // такого поля портал не має
  assert.equal(summarizeCard(old).isArchive, false);
});

test('2. коментар до майбутньої редакції: eds[].comment, запасний — hist[].comments', () => {
  const s = summarizeCard(CARD_1315, { today: '20261128' });
  assert.equal(s.futureEditions.length, 1);
  const fe = s.futureEditions[0];
  assert.deepEqual([fe.date, fe.basis, fe.comment], ['30000101', '3153-20', 'з дня припинення чи скасування воєнного стану']);
  assert.equal(fmtFutureEdition(fe), '«з дня припинення чи скасування воєнного стану» (дата не визначена)');
  const text = cardToText(s);
  assert.match(text, /Майбутні редакції \(ще не набрали чинності\): «з дня припинення чи скасування воєнного стану» \(дата не визначена\), підстава № 3153-IX \(nreg 3153-20\)/);
  assert.match(text, /  • «з дня припинення чи скасування воєнного стану» \(дата не визначена\) — підстава № 3153-IX \(nreg 3153-20\) ← майбутня/);

  // Якщо в eds коментаря немає — береться з hist[].comments без службового «! ».
  const noEdsComment = clone(CARD_1315);
  for (const e of noEdsComment.eds) delete e.comment;
  assert.equal(summarizeCard(noEdsComment, { today: '20261128' }).futureEditions[0].comment, 'з дня припинення чи скасування воєнного стану');

  // Без коментаря ніде — як раніше.
  const bare = clone(noEdsComment);
  for (const h of bare.hist) delete h.comments;
  const b = summarizeCard(bare, { today: '20261128' }).futureEditions[0];
  assert.equal(b.comment, null);
  assert.equal(fmtFutureEdition(b), 'дата набрання чинності ще не визначена');
  assert.equal(fmtFutureEdition({ date: '20270101', comment: null }), '01.01.2027');
  assert.equal(fmtFutureEdition({ date: '20270101', comment: 'крім статті 5' }), '01.01.2027 («крім статті 5»)');
  // Минулі редакції без коментарів — без змін.
  assert.ok(s.editions.filter((e) => e.date !== '30000101').every((e) => e.comment === null));
});

test('3. офіційне опублікування: publics «дата:код_видання:реквізити|…» і довідник pubs', () => {
  const list = parsePublications(CARD_1315.publics);
  assert.deepEqual(list, [
    { date: '20140703', source: '8', ref: '№ 124' },
    { date: '20140709', source: '9', ref: '№ 121' },
    { date: '20140715', source: '19', ref: '2014 р., № 54, стор. 32, стаття 1440, код акта 73066/2014' },
    { date: '20140801', source: '1', ref: '2014 р., № 31, стор. 2405, стаття 1058' },
  ]);
  assert.deepEqual(parsePublications(''), []);
  assert.deepEqual(parsePublications(undefined), []);
  assert.deepEqual(parsePublications('Тестова публікація'), [{ date: null, source: null, ref: 'Тестова публікація' }]);

  // Без довідника видань: дата й реквізити, код видання — у дужках, назв не вигадуємо.
  const bare = summarizeCard(CARD_1315);
  assert.equal(publicationLabel(bare.publications[0]), '03.07.2014 — № 124 (код видання 8)');
  assert.match(cardToText(bare), /Офіційне опублікування:\n  • 03\.07\.2014 — № 124 \(код видання 8\)\n  • 09\.07\.2014 — № 121 \(код видання 9\)/);

  // З довідником pubs.txt — назви видань.
  const s = summarizeCard(CARD_1315, { dicts: { pubs: PUBS } });
  assert.deepEqual(s.publications.map(publicationLabel), [
    '03.07.2014 — Голос України, № 124',
    "09.07.2014 — Урядовий кур'єр, № 121",
    '15.07.2014 — Офіційний вісник України, 2014 р., № 54, стор. 32, стаття 1440, код акта 73066/2014',
    '01.08.2014 — Відомості Верховної Ради України, 2014 р., № 31, стор. 2405, стаття 1058',
  ]);
  // Код, якого немає в довіднику, показується як код.
  assert.equal(publicationLabel(summarizeCard({ ...clone(CARD_1315), publics: '20200101:77:№ 5' }, { dicts: { pubs: PUBS } }).publications[0]), '01.01.2020 — № 5 (код видання 77)');
  // Картка без publics — рядка немає.
  assert.doesNotMatch(cardToText(summarizeCard({ ...clone(CARD_1315), publics: '' })), /опублікування/);
});

test('4. англійська назва (anots[].ann_nam) і законопроєкт (projs[])', () => {
  const s = summarizeCard(CARD_1315);
  assert.equal(s.englishTitle, 'On Standardization');
  assert.deepEqual(s.bills, [{ number: '4585', date: '27.03.2014', title: 'Проект Закону про стандартизацію' }]);
  const t = cardToText(s);
  assert.match(t, /Назва англійською: On Standardization/);
  assert.match(t, /Законопроєкт: № 4585 від 27\.03\.2014/);
  const none = summarizeCard({ ...clone(CARD_1315), anots: [], projs: [] });
  assert.equal(none.englishTitle, null);
  assert.deepEqual(none.bills, []);
  assert.doesNotMatch(cardToText(none), /Назва англійською|Законопроєкт/);
  // Інші поля справжньої картки читаються як раніше.
  assert.equal(s.currentEdition, '20250828');
  assert.equal(s.currentBasis, '4196-20');
  assert.equal(s.editions.length, 15);
  assert.equal(s.number, '1315-VII');
});

test('кодування за Content-Type; евристика «�» — лише якщо charset не зазначено', () => {
  assert.equal(charsetOf('text/plain; charset=widows-1251'), 'cp1251', 'так (з помилкою) пише портал');
  assert.equal(charsetOf('text/plain; charset=windows-1251'), 'cp1251');
  assert.equal(charsetOf('text/plain; charset="CP1251"'), 'cp1251');
  assert.equal(charsetOf('text/tab-separated-values; charset=UTF-8'), 'utf8');
  assert.equal(charsetOf('text/plain'), null);
  assert.equal(charsetOf(null), null);
  const cp = encodeCp1251('Про стандартизацію');
  const utf = Buffer.from('Про стандартизацію', 'utf8');
  assert.equal(decodeText(cp, 'text/plain; charset=widows-1251'), 'Про стандартизацію');
  assert.equal(decodeText(utf, 'text/plain; charset=utf-8'), 'Про стандартизацію');
  // Заголовок має перевагу: справжній «�» у UTF-8 тексті не перемикає на Windows-1251.
  const withReplacement = Buffer.from('Тест \uFFFD символ', 'utf8');
  assert.equal(decodeText(withReplacement, 'text/plain; charset=utf-8'), 'Тест \uFFFD символ');
  // Без charset — евристика.
  assert.equal(decodeText(cp, 'text/plain'), 'Про стандартизацію');
  assert.equal(decodeText(utf, null), 'Про стандартизацію');
});

test('версія — лише в package.json; manifest.json синхронізовано', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.equal(manifest.version, pkg.version, 'запустіть npm run version:sync');
  assert.doesNotMatch(fs.readFileSync(new URL('../src/config.js', import.meta.url), 'utf8'), /VERSION = '\d/);
});

test('ідентифікатор розширення незмінний — інакше Claude Desktop поставить нову версію поруч зі старою', () => {
  // Claude Desktop впізнає розширення за автором і назвою з manifest.json: тека «Claude Extensions\local.mcpb.rmonakov.ua-legislation-mcp»
  // (author.name → «rmonakov», name → «ua-legislation-mcp»), а не за назвою файлу .mcpb.
  // Перевірено 28.11.2026: стара локальна збірка з author.name «Автори ua-legislation-mcp» стала окремим розширенням
  // «local.mcpb.ua-legislation-mcp.ua-legislation-mcp», і після встановлення 0.1.4 у Claude Desktop було два сервери.
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'ua-legislation-mcp');
  assert.equal(manifest.author?.name, 'Rmonakov');
  // Значок розширення — той самий файл, що й значок сервера (serverInfo.icons).
  assert.equal(manifest.icon, 'src/icon.png');
  assert.ok(fs.existsSync(new URL('../src/icon.png', import.meta.url)));
});

test('навички й інструкції сервера: застереження і нові можливості', async () => {
  // CLAUDE.md: кожна публічна навичка містить застереження.
  const dir = new URL('../skills/', import.meta.url);
  for (const name of fs.readdirSync(dir)) {
    const skill = fs.readFileSync(new URL(`${name}/SKILL.md`, dir), 'utf8');
    assert.match(skill, /Допоміжний інструмент; не офіційний документ і не замінює фахової перевірки\./, name);
  }
  const base = fs.readFileSync(new URL('npa-ofitsiini-dzherela/SKILL.md', dir), 'utf8');
  assert.match(base, /get_act_text з element/);
  assert.match(base, /не вдалося перевірити/);
  const { SERVER_INSTRUCTIONS } = await import('../src/server.js');
  assert.match(SERVER_INSTRUCTIONS, /element/);
  assert.match(SERVER_INSTRUCTIONS, /Стаття 141\.» = стаття 14¹/);
  // 0.2б: модель має знати, коли викликати check_references.
  assert.match(base, /check_references/);
  assert.match(SERVER_INSTRUCTIONS, /check_references/);
  // 0.2д: навичка пояснює кожен результат звірки цитат.
  const { QUOTE_LABEL } = await import('../src/check-references.js');
  for (const label of Object.values(QUOTE_LABEL)) assert.ok(base.includes(`«${label}»`), label);
  assert.match(SERVER_INSTRUCTIONS, /цитати норм/);
  // 0.2в: і коли викликати check_amendments.
  assert.match(SERVER_INSTRUCTIONS, /check_amendments/);
  // Підготовка проєкту: порівняльну таблицю складає сервер; незастосоване людина заповнює сама.
  assert.match(SERVER_INSTRUCTIONS, /make_comparison_table/);
  assert.match(SERVER_INSTRUCTIONS, /Не складено автоматично/);
  assert.match(base, /make_comparison_table/);
  // Навичка перевірки проєкту: обидва інструменти і всі статуси check_amendments.
  const check = fs.readFileSync(new URL('npa-perevirka-proektu/SKILL.md', dir), 'utf8');
  assert.match(check, /^---\r?\nname: "npa-perevirka-proektu"\r?\n/);
  assert.match(check, /check_amendments/);
  assert.match(check, /check_references/);
  assert.match(check, /make_comparison_table/);
  assert.match(check, /Не складено автоматично/);
  const { STATUS_LABEL } = await import('../src/amendments.js');
  for (const label of Object.values(STATUS_LABEL)) assert.ok(check.includes(label), label);
  // Напис, яким сервер називає прочитані зміни до акта без тексту (#281): своє значення в таблиці статусів і окремий перелік у результаті.
  const NO_TEXT = 'не перевірено, бо немає тексту акта';
  assert.ok(fs.readFileSync(new URL('../src/check-amendments.js', import.meta.url), 'utf8').includes(`; ${NO_TEXT}: `), 'напис у звіті сервера — такий самий');
  assert.match(check, new RegExp(`^\\| \\*\\*${NO_TEXT}\\*\\* \\|`, 'mu'));
  assert.match(check, new RegExp(`\\*\\*Не перевірено автоматично\\*\\* — два окремі переліки: «не розпізнано».*«${NO_TEXT}»`, 'u'));
  assert.ok(check.includes(`Зміни з написом **«${NO_TEXT}»** — не вада проєкту`), 'і в порівняльній таблиці — не серед місць, які «треба виправити»');
  assert.ok(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8').includes(`«${NO_TEXT}»`));
  // 0.2г: навичка висновку спирається на обидві навички, розрізняє перевірене сервером і оцінки, дає позиції за Регламентом.
  const vysnovok = fs.readFileSync(new URL('npa-vysnovok/SKILL.md', dir), 'utf8');
  assert.match(vysnovok, /^---\r?\nname: "npa-vysnovok"\r?\n/);
  // 0.2д, пункт 2: наслідки змін — у всіх навичках і в інструкціях сервера, з правилом «не писати «посилань немає»».
  assert.match(SERVER_INSTRUCTIONS, /check_amendment_effects/);
  assert.match(SERVER_INSTRUCTIONS, /не кажи людині, що посилань немає/);
  assert.match(base, /check_amendment_effects/);
  assert.match(check, /check_amendment_effects/);
  assert.match(check, /Це не означає, що посилань немає/);
  assert.match(vysnovok, /check_amendment_effects/);
  // Результат для рішення: підсумок першим і коротким; відбір — за доказом і наслідком (розділ 4а); технічні — за роллю органу (§ 37 п. 3 Регламенту).
  assert.match(vysnovok, /## 4а\. Відбір: що в текст для підпису/);
  assert.match(vysnovok, /\*\*Підсумок для рішення — першим/);
  for (const s of ['**Суперечить закону?**', '**Норма не спрацює?**', '**Хибна сама ідея?**', '**Має істотний наслідок, якого проєкт не бачить, не обґрунтовує чи не усуває?**', '**Зачіпає орган, від імені якого висновок?**', 'одним пунктом наприкінці', 'не можуть стосуватися нормопроєктувальної техніки', 'передати їх розробникові робочим порядком', 'значні перешкоди для державної політики', '**Технічні — за роллю органу.**', 'це вже не форма, а питання 2', 'Попередження сервера «перевірте, чи це той елемент» — ще не доказ', 'поза текстом для підпису', '**Передумова — завжди першою:**', 'лише попередження сервера', 'разом з підсумком для рішення і блоком «на розсуд»', 'назви людині обидва варіанти']) assert.ok(vysnovok.includes(s), s);
  // Глибина (рішення власника 15.12.2026): коротким є підсумок, а не аналіз; кількість зауважень не обмежено і не підганяється під звичну.
  for (const s of ['Аналіз — на повну глибину', 'те, чого інші не помітили, — найцінніше', '**Як іти вглиб.**', 'Кількості не обмежуємо і під звичну не підганяємо', 'зауваження, що пройшло відбір, з тексту не зникає', '**Норму читаємо до кінця:**', '**зауваження витримало спробу спростувати його:**', 'не випадає лише тому, що в ньому не назвали норму', 'Знімаємо зауваження лише за текстом проєкту або офіційним текстом норми', 'Зняте — одним рядком у робочих матеріалах', 'Доведеної суперечності закону (питання 1) досить самої по собі', 'Порівнюємо завжди з чинною редакцією', 'прогноз впливу не відображає істотного впливу', '**Зауваження не суперечать одне одному.**', 'якщо норму буде збережено', 'Супутні документи самого органу', 'до 250 слів']) assert.ok(vysnovok.includes(s), s);
  // Компетенцію без тексту положення не звужувати; вада — за наслідком; «не підтримано» — завжди розглянуто.
  for (const s of ['**Компетенцію не встановлено — не звужуємо її.**', 'Компетенцію не перевірено (чому)', 'Вирішує наслідок, а не місце', 'посилання веде до елемента, якого немає', '**Схоже на ваду витягу з PDF — питання людині, а не «на розсуд».**', 'до підпису звірте з Word', 'Дивимося на всі зауваження, і на ті, що «на розсуд»', '**Рядок про «не підтримано» в підсумку — завжди:**', 'Вага й кількість зауважень, які усуваються доопрацюванням, підставою для «не підтримано» не є', 'рядок про варіант «не підтримано» (розділ 7) — завжди', '«Чи є підстави для «не підтримано», не перевірено: …»', 'можливий, якщо підтвердите компетенцію', 'Першим став «не підтримано», якщо', 'зв\'язок із повноваженнями непрямий', '«на розсуд» з позначкою «не перевірено» і рядком у підсумку']) assert.ok(vysnovok.includes(s), s);
  // #216: звірена норма із сумнівом лише в поширенні — умовно; у текст — лише про головне (рішення власника 24.12.2026), інше й без доказу — «на розсуд».
  for (const s of ['**Умовне зауваження — у текст лише про головне.**', 'коли норму звірено, а сумнів лише в тому, чи поширюється вона на цей орган, цих людей чи цей випадок: «просимо обґрунтувати, чому … не поширюється»', 'лише якщо від відповіді розробника залежить головна норма проєкту (та, заради якої його розроблено) або позиція у висновку', 'Інакше — «на розсуд».', 'а умовні — лише про головне', 'Виняток — консультації з громадськістю й аналіз регуляторного впливу: завжди «на розсуд», навіть коли невиконання доведено (тоді ще й рядком у підсумку)', 'Так само — «проєкт фактично регуляторний» і «не погоджено з Державною регуляторною службою».', 'далі доведене невиконання щодо консультацій чи аналізу регуляторного впливу і решти винятку,', '(не проводили, не потрібно, обов\'язкового розділу немає)', '(скажи: перенесли — перегляньте позицію)', 'так чи не встановлено — «на розсуд», ні — знімаємо', 'вимоги до такого проєкту (наприклад, розрахунки)', 'і всі такі вади одним зауваженням', 'Наслідок є, хоч би що відповів розробник, — це звичайне зауваження', 'Офіційний текст прямо каже, що не поширюється, — знімаємо', 'Зауважень у тексті немає (і лише тоді)', 'якщо [норма] поширюється', 'якщо невиконання обов\'язкової вимоги (питання 1) видно із записки чи проєкту', 'різні терміни, за якими, схоже, одне поняття', 'прогалина, яку інша норма закриває лише частково', '**Немає доказу (зокрема норму не звірено) — «на розсуд».**', 'тут лише «не перевірено» чи «умовне», якщо це так', 'номери умовних у тексті', 'Лише умовне зауваження (розділ 4а) «не підтримано» першим не робить', 'Чи належить питання до компетенції органу — інший сумнів']) assert.ok(vysnovok.includes(s), s);
  // #216: чотири запитання — окремий крок після відбору і до перевірки сервером, з видимим результатом.
  const order = vysnovok.slice(vysnovok.indexOf('## 2. Порядок роботи'), vysnovok.indexOf('## 2а.'));
  const steps = ['4. **Відібрати зауваження', '5. **Чотири запитання', 'кого проєкт оминає', 'власну сферу органу', 'сусідні норми', 'правова підстава акта', 'перелік **усіх** змін проєкту з позначкою «розібрано», **за правилами, а не за статтями**', 'хто, що має зробити чи що йому дозволено або заборонено', 'У статті кілька правил — кілька рядків', 'однотипні — одним, з номерами', '«без зауважень» або «не перевірено» (чому)', '6. **Скласти чернетку', '8. **Остання дія — перевірка чернетки сервером'].map((s) => order.indexOf(s));
  assert.ok(steps.every((n, i) => n > (i ? steps[i - 1] : -1)), `порядок кроків: ${steps}`);
  // #216: що послаблює зауваження — графа таблиці, а знайдене — реченням у самому зауваженні; графа порожня чи зауваження мовчить — не готово.
  for (const s of ['| Що послаблює (або де шукали) |', 'або «не знайдено» і де саме шукали', '(для «на розсуд» знайдене — лише в самому зауваженні)', '**Знайдене проти нас — у саме зауваження:** називаємо його там одним реченням', 'Якщо після цього зауваження не тримається — «на розсуд» або знімаємо', 'Графа порожня або зауваження про знайдене мовчить — воно не готове до видачі', 'графою «Що послаблює»; знайдене — і в самому зауваженні', '**Чотири запитання і перелік змін проєкту** (розділ 2, крок 5)']) assert.ok(vysnovok.includes(s), s);
  // «Не перевірено, бо немає тексту акта» (#281, #291): не вада проєкту і не «не розпізнано».
  assert.ok(vysnovok.includes('«Не перевірено, бо немає тексту акта» — не вада проєкту і не «не розпізнано»') && vysnovok.includes(`«${NO_TEXT}» (з причиною)`));
  // Відносні посилання (#159, #291): навичка називає перелік так само, як звіт сервера.
  assert.ok(check.includes('Можливі відносні посилання в самому акті') && fs.readFileSync(new URL('../src/amendment-effects.js', import.meta.url), 'utf8').includes('Можливі відносні посилання в самому акті'));
  // Позначка «перевірте місце» (#233): і в ручній перевірці, і в переліку для людини.
  for (const s of ['«Перевірте місце» — сервер показує, куди стане абзац, а вирішує людина', '«не перевіряється автоматично», «перевірте місце».']) assert.ok(vysnovok.includes(s), s);
  // #216, п. 4: старі формулювання не повертаються — ні замість нових, ні поруч.
  assert.doesNotMatch(vysnovok, /у текст, умовно|у текст ідуть|кандидат у зауваження|змін чи пунктів проєкту|Порожня графа|так — зауваження, не встановлено|аналіз регуляторного впливу, консультації\)/u);
  // Старі ознаки й орієнтир кількості не повертаються.
  assert.doesNotMatch(vysnovok, /ознак[аиуою]+ (?:[1-5]|головн)|5–7 пунктів|Зазвичай проходять/u);
  for (const s of ['npa-perevirka-proektu', 'npa-ofitsiini-dzherela', '§ 33 п. 5', 'форми, яку встановив цей орган', 'check_references', 'check_amendments', 'перевірено сервером', 'не перевірено', 'погоджено без зауважень', 'погоджено із зауваженнями', 'не підтримано']) assert.ok(vysnovok.includes(s), s);
});

test('інструкції сервера: головне — у перших 512 символах, усе — менше 4096', async () => {
  // Claude Code обрізає instructions на 4096 символах, ChatGPT (за його словами) — на 512.
  const { SERVER_INSTRUCTIONS } = await import('../src/server.js');
  const head = SERVER_INSTRUCTIONS.slice(0, 512);
  for (const s of ['лише з інструментів сервера', 'get_guide', 'vysnovok', 'perevirka', 'dzherela', 'check_references', 'Довідку про перевірку']) assert.ok(head.includes(s), s);
  assert.ok(SERVER_INSTRUCTIONS.length <= 4000, `${SERVER_INSTRUCTIONS.length} символів`);
  // Разом із правилом про відгук (спільний сервер) — теж у межах 4096.
  const { feedbackInstruction } = await import('../src/feedback.js');
  assert.ok(SERVER_INSTRUCTIONS.length + 1 + feedbackInstruction().length < 4096);
  // Правила, що раніше обрізалися на 4096 (наслідки змін, текст змін до власного проєкту, агрегатори), і решта підказок про інструменти.
  for (const s of ['Агрегатори', 'check_amendment_effects', 'draft_amendments', 'get_act_links', 'search_acts']) assert.ok(SERVER_INSTRUCTIONS.includes(s), s);
  // «НЕМАЄ» від будь-якої перевірки — ще не зауваження: спершу find у тій самій редакції; помилився сервер — блок для розробників.
  const rule6 = SERVER_INSTRUCTIONS.split('\n').find((l) => l.startsWith('6. '));
  for (const s of ['НЕМАЄ', 'check_references', 'check_project', 'find', 'у тій самій редакції', 'зауваження не пиши', '«Для розробників сервера»', 'nreg', 'без тексту людини', 'перш ніж казати, що немає, чи писати зауваження', 'з урахуванням попередніх змін проєкту', 'Є на своєму місці дослівно — зауваження не пиши']) assert.ok(rule6.includes(s), s);
  // Навичка: «елемента немає» — лише після перегляду статті цілком.
  const base = fs.readFileSync(new URL('../skills/npa-ofitsiini-dzherela/SKILL.md', import.meta.url), 'utf8');
  assert.match(base, /спершу переглядаємо цілком статтю \(get_act_text з article\)/);
  assert.doesNotMatch(base, /не шукаємо його іншими способами/);
});

test('методики: «немає» від сервера — спершу перевірка пошуком і блок «Для розробників сервера», однаково в усіх темах', async () => {
  const { GUIDE_TOPICS, guideText } = await import('../src/guides.js');
  const sections = [];
  for (const t of GUIDE_TOPICS) {
    const text = guideText(t).replace(/\r\n/g, '\n');
    const m = text.match(/\n## (\d+[а-я])\. («Немає» від сервера — спершу перевірити пошуком\n[\s\S]*?)(?=\n## )/u);
    assert.ok(m, `${t}: розділ є`);
    const [whole, num, body] = m;
    assert.match(body, /get_act_text` з `find`/, t);
    assert.match(body, /ту саму редакцію/, t);
    assert.match(body, /зауваження не пишемо/, t);
    assert.match(body, /«не перевірено», а не «немає» і не «є»/, t);
    // Збіг у find — ще не ті самі слова: «протягом десяти» є і в «протягом десяти календарних днів», а регістру find не розрізняє.
    const step = (re) => body.split('\n').find((l) => /^\d\. /.test(l) && re.test(l)) || '';
    const search = step(/через `get_act_text` з `find`/);
    assert.match(search, /не розрізняє великих і малих літер/, t);
    assert.match(search, /коротший фрагмент та інші форми слів лише допомагають знайти місце/, t);
    assert.match(search, /лише перші 40 збігів[^;]*уточнюємо фрагмент, а не робимо висновку «немає»/, t);
    assert.doesNotMatch(body, /точний збіг/, t);
    const wrong = step(/помилився сервер/);
    assert.match(wrong, /сам елемент, а якщо йшлося про слова — саме ці слова, дослівно, з тими самими літерами й розділовими знаками/, t);
    assert.match(wrong, /зауваження не пишемо/, t);
    const other = step(/слова в елементі інші/);
    assert.match(other, /форма, регістр, пропущене слово/, t);
    assert.match(other, /сервер не помилився: зауваження пишемо й наводимо чинний текст/, t);
    // Зразок блоку: рівно п'ять полів, без тексту людини.
    const sample = body.match(/```\nДля розробників сервера\n([\s\S]*?)\n```/);
    assert.ok(sample, `${t}: зразок блоку`);
    assert.deepEqual(sample[1].split('\n').map((l) => l.split(':')[0]), ['- Інструмент', '- Акт (nreg)', '- Редакція', '- Елемент', '- Що показав find'], t);
    assert.match(body, /Тексту людини в блоці немає/, t);
    assert.match(body, /send_feedback/, t);
    // Крок стоїть у порядку роботи, а не лише в окремому розділі.
    assert.match(text.replace(whole, ''), new RegExp(`розділ(?:у|ом)? ${num}(?![\\p{L}\\d])`, 'u'), `${t}: посилання на розділ ${num}`);
    sections.push(body.trim());
  }
  for (const s of sections) assert.equal(s, sections[0], 'текст розділу однаковий в усіх навичках');
});

test('методики кажуть про find правду: регістру не розрізняє, показує перші 40 збігів, а перевірка змін шукає слова дослівно', async () => {
  const { findInText } = await import('../src/text.js');
  const { findWords } = await import('../src/amendments.js');
  const act = '1. Уповноважений орган розглядає заяву протягом десяти календарних днів.';
  assert.equal(findInText(act, 'уповноважений орган').total, 1);
  assert.equal(findWords(act, 'уповноважений орган').length, 0);
  assert.equal(findInText(act, 'протягом десяти').total, 1);
  assert.equal(findWords(act, 'протягом десяти днів').length, 0);
  const many = findInText(Array.from({ length: 45 }, (_, i) => `${i + 1}. Заява.`).join('\n'), 'заява');
  assert.deepEqual([many.total, many.matches.length], [45, 40]);
});

test('методики в сервері: кожна навичка доступна через get_guide, без заголовка YAML', async () => {
  const { GUIDES, GUIDE_TOPICS, guideText, readGuide } = await import('../src/guides.js');
  const skills = fs.readdirSync(new URL('../skills/', import.meta.url)).sort();
  assert.deepEqual(GUIDE_TOPICS.map((t) => GUIDES[t].skill).sort(), skills, 'кожна публічна навичка має тему get_guide');
  for (const t of GUIDE_TOPICS) {
    const body = readGuide(t);
    assert.ok(body && !body.startsWith('---'), t);
    assert.match(body, /^# /, t);
    assert.match(guideText(t), /Допоміжний інструмент; не офіційний документ/, t);
  }
  assert.equal(readGuide('nope'), null);
  assert.equal(guideText('nope'), null);
  const { SERVER_INSTRUCTIONS } = await import('../src/server.js');
  assert.match(SERVER_INSTRUCTIONS, /get_guide з topic «vysnovok»/);
});

test('реліз додає архів кожної навички', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  for (const name of fs.readdirSync(new URL('../skills/', import.meta.url))) assert.ok(yml.includes(`zip -r ../dist/${name}.zip ${name}`), name);
});

test('пошук у додатку до закону підписує збіг додатком, а не останньою статтею закону', () => {
  const text = fs.readFileSync(new URL('./fixtures/3855-20.ed20240716.excerpt.txt', import.meta.url), 'utf8');
  const scopes = parseStructure(text).attachments.map((a) => ({ line: a.lineStart, label: a.heading }));
  const inAnnex = findInText(text, '50 МВт', { scopes });
  assert.equal(inAnnex.total, 1);
  assert.match(inAnnex.matches[0].article, /^Додаток до Закону України/);
  const inLaw = findInText(text, 'набирає чинності', { scopes });
  assert.equal(inLaw.matches[0].article, 'Стаття 29. Прикінцеві та перехідні положення');
  // Без scopes — як раніше (виклики, яким додатки не потрібні).
  assert.equal(findInText(text, '50 МВт').matches[0].article, 'Стаття 29. Прикінцеві та перехідні положення');
});

test('розділ «I. Внести зміни …:» — назва в самому рядку; рядок великими літерами після нього не стає назвою розділу', () => {
  const lines = classifyLines([
    'I. Внести зміни до Закону України "Про вигадане", виклавши його в такій редакції:',
    '"ЗАКОН УКРАЇНИ',
    'Про вигадане',
    'Цей Закон визначає вигадані правила."',
    'II. Прикінцеві положення',
    '1. Цей Закон набирає чинності з дня його опублікування.',
  ].join('\n'));
  assert.deepEqual(lines.map((l) => l.kind), ['section', 'text', 'text', 'text', 'section', 'text']);
});

test('заголовок статті чи розділу, а не рядок переліку або речення', () => {
  for (const t of ['Стаття 23. Бюджетні призначення', 'Стаття 23', 'СТАТТЯ 5', 'Стаття 5 Визначення термінів', 'Стаття 12 Дія Закону', 'Стаття 6 (1)', 'Стаття 6 bis', 'Стаття 7 виключена']) {
    assert.equal(headingOf(t)?.kind, 'article', t);
  }
  for (const t of ['Розділ III', 'РОЗДІЛ ІV ПРАВА', 'Розділ II. Права', 'Глава 13-А', 'Глава III-А', 'ГЛАВА 1 виключена.', 'КНИГА ПЕРША. ЗАГАЛЬНА ЧАСТИНА', 'Книга перша. Загальна частина', 'Розділ', 'КНИГА обліку посвідчень', '§ 32. Загальні вимоги', 'Розділ V "Прикінцеві положення"',
    'Розділ I – Загальні положення', 'Розділ II - Права та обов’язки сторін', 'Глава одинадцята', 'Розділ двадцять перший. Інше']) {
    assert.equal(headingOf(t)?.kind, 'section', t);
  }
  for (const t of [
    'стаття 55;', 'стаття 23 щодо погодження з Комітетом', 'розділ III виключити;', 'Розділ перший доповнити статтею 5', 'розділ II доповнити статтею 9 такого змісту:', 'глава держави, уряду, міністри;',
    'Стаття 29 цього Закону втрачає чинність з 1 травня', 'Стаття 9 Конституції України передбачає', 'Стаття 127 Кримінального кодексу України передбачає',
    'Розділ V "Акти громадянського стану" зберігає свою чинність', 'Підрозділ внутрішнього аудиту здійснює такі функції:', 'Книга обліку об’єктів є допоміжним документом',
  ]) {
    assert.equal(headingOf(t), null, t);
  }
});

test('стаття цілком: речення «Підрозділ внутрішнього аудиту …» її не обриває', () => {
  const a = extractArticle([
    'Стаття 45. Внутрішній аудит',
    'Банк створює підрозділ внутрішнього аудиту.',
    'Підрозділ внутрішнього аудиту здійснює такі функції:',
    '1) перевіряє звітність.',
    'Стаття 46. Інше',
    'Інший текст.',
  ].join('\n'), '45');
  assert.match(a.text, /1\) перевіряє звітність\.$/);
});
