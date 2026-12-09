// Пошук актів за словами назви в будь-якій формі і чесна відповідь, коли повного збігу немає.
// Назви вигадані.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sameWord, splitWords, stemCandidates } from '../src/stem.js';
import { IndexStore, MAX_FORM_WORDS, normalizeForSearch } from '../src/index-store.js';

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
