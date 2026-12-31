// Пошук актів за словами назви в будь-якій формі і чесна відповідь, коли повного збігу немає.
// Назви вигадані.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { sameWord, splitWords, stemCandidates } from '../src/stem.js';
import { IndexStore, MAX_FORM_WORDS, expandAbbreviations, normalizeForSearch } from '../src/index-store.js';
import { createMcpServer } from '../src/server.js';

test('основа слова: усі форми одного слова мають спільну основу', () => {
  const groups = [
    ['стратегія', 'стратегію', 'стратегії', 'стратегією', 'стратегій', 'стратегіями', 'Стратегіях'],
    ['порядок', 'порядку', 'порядком', 'порядків', 'порядки'],
    ['дохід', 'доходу', 'доходів', 'доходи'],
    ['земля', 'землі', 'земель', 'землями'],
    ['закупівля', 'закупівлі', 'закупівель', 'закупівлю'],
    ['державна', 'державну', 'державної', 'державній', 'державний', 'державного', 'державних', 'державними'],
    ['оцінка', 'оцінки', 'оцінку', 'оцінок'],
    ['затвердження', 'затвердженні', 'затвердженням', 'затверджень'],
    ['особа', 'особи', 'осіб', 'особам'],
    ['діяльність', 'діяльності', 'діяльністю'],
    ['енергія', 'енергії', 'енергій'],
    ["суб'єкт", "суб'єкта", "суб'єктів", "суб'єктам"],
    ['виконавець', 'виконавця', 'виконавців'],
    // закінчення без словника неоднозначне: «програм-и» чи «прогр-ами»
    ['програма', 'програми', 'програм', 'програмою'],
    ['основа', 'основі', 'основу'],
    // к / ц перед «і»
    ['економіка', 'економіки', 'економіці'],
  ];
  for (const g of groups) {
    const common = g.map(stemCandidates).reduce((a, b) => a.filter((s) => b.includes(s)));
    assert.ok(common.length, `${g.join(', ')}: ${g.map((w) => stemCandidates(w).join('/')).join(', ')}`);
  }
});

test('основа слова: різні слова лишаються різними; короткі слова й числа — без змін', () => {
  assert.equal(sameWord('стратегія', 'статистика'), false);
  assert.equal(sameWord('закон', 'закупівля'), false);
  assert.equal(sameWord('охорона', 'оборона'), false);
  assert.equal(sameWord('праця', 'практика'), false);
  assert.equal(sameWord('стратегію', 'Стратегії'), true);
  assert.deepEqual(stemCandidates('від'), ['від']);
  assert.deepEqual(stemCandidates('про'), ['про']);
  assert.deepEqual(stemCandidates('2024'), ['2024']);
  assert.deepEqual(splitWords("про стратегію, план (суб'єктів) «веб-сайт»"), ['про', 'стратегію', 'план', "суб'єктів", 'веб-сайт']);
});

function store(titles) {
  const idx = new IndexStore(null, { cacheDir: '.', indexMaxAgeMs: Infinity });
  idx.docs = titles.map(([nreg, title, status = 5], i) => ({
    dokid: i + 1,
    nreg,
    title,
    status,
    types: [],
    organs: [],
    edition: '20260101',
    norm: normalizeForSearch(title),
    numsNorm: [],
  }));
  return idx;
}

const TITLES = [
  ['t1', 'Про Стратегію розвитку бджільництва'],
  ['t2', 'Про План реалізації Стратегії розвитку бджільництва'],
  ['t3', 'Про затвердження Порядку видачі довідок про доходи громадян'],
  ['t4', 'Про затвердження Положення про облік земель громад'],
  ['t5', 'Про охорону лісових насаджень'],
  ['t6', 'Про стратегічні запаси пального'],
];

test('пошук: слова запиту в іншій формі, ніж у назві', () => {
  const idx = store(TITLES);
  assert.deepEqual(idx.search('Стратегія розвитку бджільництва').map((d) => d.nreg), ['t1', 't2']);
  assert.equal(idx.search('порядок видачі довідки про дохід')[0].nreg, 't3');
  assert.equal(idx.search('облік земля громада')[0].nreg, 't4');
  assert.equal(idx.search('охорона лісових насаджень')[0].nreg, 't5');
  // частина слова, як і раніше, теж збігається
  assert.deepEqual(idx.search('бджіл').map((d) => d.nreg).sort(), ['t1', 't2']);
});

test('пошук: назва, що дослівно збігається із запитом, — вище', () => {
  const idx = store([...TITLES].reverse());
  assert.equal(idx.search('Стратегія розвитку бджільництва')[0].nreg, 't1');
  assert.equal(idx.search('план реалізації стратегії')[0].nreg, 't2');
});

test('пошук: повного збігу немає — найближчі за частиною слів, і сказано, яких слів немає', () => {
  const idx = store(TITLES);
  assert.deepEqual(idx.search('Стратегія розвитку ковальства'), [], 'звичайний пошук не підмішує неповних збігів');
  const r = idx.searchEx('Стратегія розвитку ковальства', { partial: true });
  assert.equal(r.partial, true);
  assert.deepEqual(r.docs.map((d) => d.nreg), ['t1', 't2']);
  assert.deepEqual(r.missing.get('t1'), ['ковальства']);
  assert.deepEqual(r.words, ['стратегія', 'розвитку', 'ковальства']);
  // менше половини слів — не «найближчий»
  const few = idx.searchEx('стратегія ковальства гончарства', { partial: true });
  assert.equal(few.docs.length, 0);
  assert.equal(few.partial, false);
  assert.deepEqual(few.words, ['стратегія', 'ковальства', 'гончарства']);
  // одне слово — без неповних збігів
  assert.equal(idx.searchEx('ковальство', { partial: true }).docs.length, 0);
  // повний збіг є — partial не вмикається
  assert.equal(idx.searchEx('стратегія бджільництва', { partial: true }).partial, false);
});

test('пошук: у довгому запиті в інших формах шукаються лише перші слова, решта — як є', () => {
  const idx = store([['t7', `Про ${'слово '.repeat(12)}стратегію`]]);
  const long = `${'слово '.repeat(12)}стратегія`;
  const r = idx.searchEx(long);
  assert.equal(r.words.length, 13);
  assert.equal(r.formWords.length, MAX_FORM_WORDS);
  assert.deepEqual(r.docs, [], '13-те слово в іншій формі вже не шукається');
  assert.equal(idx.search(`${'слово '.repeat(12)}стратегію`)[0].nreg, 't7');
  assert.equal(idx.searchEx('стратегія').searched, 1);
  assert.deepEqual(idx.searchEx('стратегія 2024 05.06.2014 10-IX').requisites, ['10-ix', '2024', '05.06.2014']);
});

// --- Звичні скорочення («ПКУ», «КУпАП», «ЗУ про …»). Назви кодексів і Регламенту — офіційні, решта вигадані.
const CODES = [
  ['2755-17', 'Податковий кодекс України'],
  ['435-15', 'Цивільний кодекс України'],
  ['2341-14', 'Кримінальний кодекс України'],
  ['2947-14', 'Сімейний кодекс України'],
  ['2768-14', 'Земельний кодекс України'],
  ['2456-17', 'Бюджетний кодекс України'],
  ['8073-10', 'Кодекс України про адміністративні правопорушення'],
  ['322-08', 'Кодекс законів про працю України'],
  ['4651-17', 'Кримінальний процесуальний кодекс України'],
  ['1618-15', 'Цивільний процесуальний кодекс України'],
  ['1798-12', 'Господарський процесуальний кодекс України'],
  ['2747-15', 'Кодекс адміністративного судочинства України'],
  ['2597-19', 'Кодекс України з процедур банкрутства'],
  ['950-2007-п', 'Про затвердження Регламенту Кабінету Міністрів України'],
];
const WITH_CODES = [
  ['v1', 'Про закупку вигаданого обладнання'],
  ['v2', 'Про внесення змін до Податкового кодексу України щодо вигаданого збору'],
  ['v3', 'Про внесення змін до Кодексу України про адміністративні правопорушення щодо вигаданих порушень'],
  ['v4', 'Про стандартизацію вигаданої продукції'],
  ['v5', 'Про порядок ведення кас у вигаданих установах'],
  ['v6', 'Про внесення змін до Регламенту Кабінету Міністрів України щодо вигаданих справ'],
  ['1315-18', 'Про стандартизацію'],
  ...CODES,
];

test('скорочення: той самий перший акт, що й за повною назвою', () => {
  const idx = store(WITH_CODES);
  const regulation = 'Регламент Кабінету Міністрів України';
  const title = (nreg) => CODES.find((c) => c[0] === nreg)[1];
  const wrong = [];
  for (const [nreg, ...abbrs] of [
    ['2755-17', 'ПКУ', 'пку', 'ПК України'],
    ['435-15', 'ЦКУ', 'ЦК України'],
    ['2341-14', 'ККУ', 'КК України'],
    ['2947-14', 'СКУ', 'СК України'],
    ['2768-14', 'ЗКУ', 'ЗК України'],
    ['2456-17', 'БКУ', 'БК України'],
    ['8073-10', 'КУпАП', 'КУПАП', 'купап', '«КУпАП»'],
    ['322-08', 'КЗпП', 'КЗпП України'],
    ['4651-17', 'КПК', 'КПК України'],
    ['1618-15', 'ЦПК', 'ЦПК України'],
    ['1798-12', 'ГПК', 'ГПК України'],
    ['2747-15', 'КАС', 'КАСУ', 'КАС України'],
    ['2597-19', 'КУзПБ'],
    ['950-2007-п', 'Регламент КМУ', 'Регламенту КМУ', 'регламентом КМУ'],
  ]) {
    const full = nreg === '950-2007-п' ? regulation : title(nreg);
    assert.equal(idx.search(full)[0]?.nreg, nreg, full);
    for (const a of abbrs) {
      const first = idx.search(a)[0]?.nreg;
      if (first !== nreg) wrong.push(`${a}: ${first ?? 'порожньо'} замість ${nreg}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('скорочення серед інших слів і поруч із повною назвою — як запит без скорочення', () => {
  const idx = store(WITH_CODES);
  for (const [short, full, nreg] of [
    ['ЗУ про стандартизацію', 'Закон України про стандартизацію', '1315-18'],
    ['ЗУ «Про стандартизацію»', 'Закон України «Про стандартизацію»', '1315-18'],
    ['зміни до ПКУ', 'зміни до Податкового кодексу України', 'v2'],
    ['зміни до Регламенту КМУ', 'зміни до Регламенту Кабінету Міністрів України', 'v6'],
    ['Податковий кодекс України (ПКУ)', 'Податковий кодекс України', '2755-17'],
    ['Податкового кодексу (ПКУ)', 'Податкового кодексу', '2755-17'],
    ['Кодекс про адміністративні правопорушення, КУпАП', 'Кодекс про адміністративні правопорушення', '8073-10'],
    ['КАС 2747-15', 'Кодекс адміністративного судочинства України 2747-15', '2747-15'],
  ]) {
    assert.equal(idx.search(full)[0]?.nreg, nreg, full);
    assert.deepEqual(idx.search(short).map((d) => d.nreg), idx.search(full).map((d) => d.nreg), short);
  }
});

test('скорочення: що і як розкрито; багатозначні й частини слів — ні', () => {
  const PKU = { from: 'ПКУ', to: 'Податковий кодекс України' };
  assert.deepEqual(expandAbbreviations('ПКУ'), { query: 'Податковий кодекс України', expanded: [PKU] });
  assert.deepEqual(expandAbbreviations('ЗУ про зміни до ПКУ'), {
    query: 'Закон України про зміни до Податковий кодекс України',
    expanded: [{ from: 'ЗУ', to: 'Закон України' }, PKU],
  });
  // повна назва вже є (у будь-якому відмінку) чи скорочення повторено — назва в запиті лишається одна
  assert.deepEqual(expandAbbreviations('Податковий кодекс України (ПКУ)'), { query: 'Податковий кодекс України', expanded: [PKU] });
  assert.deepEqual(expandAbbreviations('зміни до Податкового кодексу (ПКУ)'), { query: 'зміни до Податкового кодексу', expanded: [PKU] });
  assert.deepEqual(expandAbbreviations('ПКУ, ПКУ зі змінами'), { query: 'Податковий кодекс України, зі змінами', expanded: [PKU] });
  // «Цивільний кодекс» у запиті — не «Цивільний процесуальний кодекс»
  assert.equal(expandAbbreviations('Цивільний кодекс і ЦПК').query, 'Цивільний кодекс і Цивільний процесуальний кодекс України');
  for (const q of [
    'порядок ведення кас', 'облік у касу', 'Каса', 'ПОРЯДОК ВЕДЕННЯ КАС', // форми слова «каса»
    '5-КПК', 'КПК-5', '12/КПК', 'КПК2', 'закупку', "КПК'у", 'КПК’у', // не ціле слово
    'КВК', 'ЦК', 'КК', // багатозначні; про ті, для яких сервер називає значення («МКУ», «ДПС»), — test/search-short.test.js
    'Про стандартизацію', '1315-VII', '',
  ]) assert.deepEqual(expandAbbreviations(q), { query: q, expanded: [] }, q);
});

test('скорочення: назви, де воно стоїть як є, лишаються в результатах — після знайдених за повною назвою', () => {
  const idx = store([
    ['v7', 'Про застосування статті 5 КПК України у вигаданих справах'],
    ['v8', 'Про вигаданий зразок 5-КПК'],
    ...WITH_CODES,
  ]);
  const r = idx.searchEx('КПК', { partial: true });
  assert.deepEqual(r.docs.map((d) => d.nreg), ['4651-17', 'v7']);
  assert.deepEqual(r.expanded, [{ from: 'КПК', to: 'Кримінальний процесуальний кодекс України' }]);
  assert.equal(r.asIsOnly, false);
  assert.deepEqual(idx.searchEx('КПК', { limit: 1 }).docs.map((d) => d.nreg), ['4651-17'], 'не більше limit');
  // за повною назвою нічого — лише «як є», і це позначено
  const asIs = idx.searchEx('застосування статті КПК', { partial: true });
  assert.deepEqual(asIs.docs.map((d) => d.nreg), ['v7']);
  assert.equal(asIs.asIsOnly, true);
  assert.equal(asIs.partial, false);
  // ні так, ні так — найближчі за розкритим запитом
  const near = idx.searchEx('КПК ковальство', { partial: true });
  assert.equal(near.partial, true);
  assert.equal(near.docs[0].nreg, '4651-17');
  assert.deepEqual(near.missing.get('4651-17'), ['ковальство']);
  // немає скорочення — нічого нового в результаті
  assert.equal(idx.searchEx('стандартизація').expanded, undefined);
});

/** Сервер на вигаданому переліку (або без нього) — без мережі; found — що відповів би пошук порталу. */
async function connect({ index, found = null, compat = false }) {
  const asked = [];
  const client = {
    cfg: { cacheDir: '.' },
    getDicts: async () => ({ types: new Map(), organs: new Map() }),
    findByName: async (text) => {
      asked.push(text);
      return found;
    },
  };
  const server = createMcpServer({ client, index, compat });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(b);
  const call = (name, query) => mcp.callTool({ name, arguments: { query } });
  return { asked, call, search: async (query) => (await call('search_acts', query)).content.map((c) => c.text).join('\n'), close: () => mcp.close() };
}

test('search_acts: відповідь каже, як розкрито скорочення, — у кожному випадку', async () => {
  const idx = store([['v7', 'Про застосування статті 5 КПК України у вигаданих справах'], ...WITH_CODES.filter(([n]) => n !== '322-08')]);
  idx.ensure = async () => 'ready';
  const s = await connect({ index: idx, compat: true });
  const note = (from, to) => `Скорочення розкрито: «${from}» — «${to}». Якщо йдеться про інше, напишіть повну назву.`;
  const KUPAP = note('КУпАП', 'Кодекс України про адміністративні правопорушення');

  const found = (await s.search('КУпАП')).split('\n');
  assert.match(found[0], /^Знайдено \(2\):$/, 'за першим рядком рахує зведення звернень');
  assert.equal(found[1], KUPAP);
  assert.match(found[2], /^8073-10 — /);

  const near = (await s.search('КУпАП ковальство')).split('\n');
  assert.match(near[0], /не знайдено\.$/);
  assert.equal(near[1], KUPAP);
  assert.match(near[2], /^Найближчі за частиною слів/);

  const none = (await s.search('КЗпП')).split('\n');
  assert.equal(none[0], 'За запитом «КЗпП» у назвах актів нічого не знайдено.');
  assert.equal(none[1], note('КЗпП', 'Кодекс законів про працю України'));
  assert.match(none.join('\n'), /Це не означає, що такого акта немає/);

  const asIs = (await s.search('застосування статті КПК')).split('\n');
  assert.equal(asIs[0], 'Знайдено (1):');
  assert.equal(asIs[1], 'Скорочення розкрито: «КПК» — «Кримінальний процесуальний кодекс України», але за повною назвою нічого не знайдено; нижче — назви, де скорочення стоїть як є. Якщо йдеться про інше, напишіть повну назву.');
  assert.match(asIs[2], /^v7 — /);

  // «Регламент КМУ» знайдено — блок «Документ на кшталт …» зайвий
  const reg = await s.search('Регламент КМУ');
  assert.ok(reg.includes(`\n${note('Регламент КМУ', 'Регламент Кабінету Міністрів України')}\n950-2007-п — `), reg);
  assert.doesNotMatch(reg, /Документ на кшталт/);
  // без скорочень — без рядка
  assert.doesNotMatch(await s.search('стандартизація'), /Скорочення/);

  // search (ChatGPT): теж розуміє скорочення, формат відповіді — той самий
  const { results } = (await s.call('search', 'ПКУ')).structuredContent;
  assert.equal(results[0].id, '2755-17');
  assert.deepEqual(Object.keys(results[0]), ['id', 'title', 'url']);
  assert.deepEqual(s.asked, [], 'до порталу не звертається');
  await s.close();
});

test('search_acts: переліку ще немає — пошук порталу отримує повну назву одним запитом, і це сказано', async () => {
  const index = { ensure: async () => 'building' };
  const line = '\nСкорочення розкрито: «ПКУ» — «Податковий кодекс України». Якщо йдеться про інше, напишіть повну назву.\n';
  for (const [found, rest] of [
    [{ nreg: '2755-17', candidates: [] }, 'Однозначний збіг: nreg 2755-17.'],
    [{ nreg: null, candidates: [{ nreg: '2755-17', title: 'Податковий кодекс України' }] }, 'Можливі збіги:'],
    [{ nreg: null, candidates: [] }, 'Нічого не знайдено.'],
  ]) {
    const s = await connect({ index, found });
    const t = await s.search('ПКУ');
    assert.ok(t.includes(line + rest), t);
    assert.deepEqual(s.asked, ['Податковий кодекс України']);
    assert.doesNotMatch(await s.search('податки'), /Скорочення/);
    assert.deepEqual(s.asked.slice(1), ['податки'], 'запит без скорочень — як є');
    await s.close();
  }
});
