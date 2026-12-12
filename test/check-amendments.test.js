// check_amendments (етап 0.2в, крок 3а): акти, редакції, майбутні редакції, ліміт часу, звіт. Без мережі:
// перелік документів і тексти — test/fake-rada.js і test/fixtures; проєкт змін — вигаданий.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IndexStore } from '../src/index-store.js';
import { checkAmendments, reportText, reportView } from '../src/check-amendments.js';
import { RadaError } from '../src/rada-client.js';
import { CARD_1315, DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TEXT_1315_CURRENT, TEXT_1315_FUTURE, TYP_TXT, encodeCp1251 } from './fake-rada.js';

function makeIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-am-'));
  const idx = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251(DOC_TXT));
  return idx;
}
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };

function stubClient({ clock, perRequestMs = 0, cached = new Set() } = {}) {
  const cards = { '1315-18': CARD_1315, ...Object.fromEntries(Object.entries(EXTRA_ACTS).map(([k, v]) => [k, v.card])) };
  const texts = { '1315-18@20250828': TEXT_1315_CURRENT, '1315-18@30000101': TEXT_1315_FUTURE };
  for (const [k, v] of Object.entries(EXTRA_ACTS)) for (const [ed, t] of Object.entries(v.texts)) texts[`${k}@${ed}`] = t;
  const requests = [];
  const got = new Set(cached);
  const hit = (what, key) => {
    if (got.has(key)) return;
    requests.push(what);
    got.add(key);
    if (clock) clock.t += perRequestMs;
  };
  return {
    requests,
    peekCard: (n) => (got.has(`card ${n}`) ? cards[n] : null),
    hasText: (n, ed) => got.has(`text ${n}@${ed}`),
    async getCard(n) {
      hit(`card ${n}`, `card ${n}`);
      if (!cards[n]) throw new RadaError('not_found', `Документ з кодом «${n}» не знайдено в базі.`);
      return cards[n];
    },
    async getText(n, ed) {
      hit(`text ${n}@${ed}`, `text ${n}@${ed}`);
      const t = texts[`${n}@${ed}`];
      if (!t) throw new RadaError('not_found', `немає тексту ${n}@${ed}`);
      return { text: t, edition: ed };
    },
  };
}

const PROJECT = [
  'ЗМІНИ, що вносяться до актів',
  '1. У Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженому постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376:',
  '1) в абзаці першому пункту 6 слова «Акта проголошення незалежності України» замінити словами «Акта проголошення незалежності України від 24 серпня 1991 року»;',
  '2) у пункті 6 слова «закони Республіки» виключити;',
  '3) пункт 4 переставити.',
  '2. У Законі України від 05.06.2014 № 1315-VII «Про стандартизацію»:',
  '1) частину другу статті 23 викласти в такій редакції:',
  '«2. Друга частина тестової статті зі змінами.»;',
  '2) статтю 2 доповнити частиною другою такого змісту:',
  '«2. Нова частина.».',
  '3. У постанові Кабінету Міністрів України від 01.01.2020 № 9999:',
  '1) пункт 1 виключити.',
].join('\n');

test('check_amendments: статус кожної інструкції, eId, редакція й посилання, майбутні редакції, нерозпізнане окремо', async () => {
  const client = stubClient();
  const v = reportView(await checkAmendments({ text: PROJECT, client, index: makeIndex(), dicts: DICTS }));
  assert.equal(v.total, 6);
  assert.deepEqual(v.items.map((x) => [x.n, x.status]), [[1, 'ok'], [2, 'no_words'], [4, 'ok'], [5, 'ok']]);
  assert.deepEqual(v.unrecognized.map((x) => x.n), [3, 6]);
  const [first] = v.items;
  assert.equal(first.nreg, '376-2001-п');
  assert.equal(first.eId, 'att_1__point_6__subpara_1');
  assert.equal(first.edition, '20251011');
  assert.equal(first.link, 'https://zakon.rada.gov.ua/laws/show/376-2001-п/ed20251011');
  const part2 = v.items.find((x) => x.n === 4);
  assert.equal(part2.eId, 'art_23__para_2');
  assert.equal(part2.edition, '20250828');
  assert.equal(part2.future.length, 1);
  assert.match(part2.future[0], /ЗМІНЮЄТЬСЯ/);
  assert.deepEqual(v.items.find((x) => x.n === 5).future, []);
  assert.equal(v.unresolvedActs.length, 1);
  assert.deepEqual(v.unresolvedActs[0].instructions, [6]);
  const t = reportText(v);
  assert.match(t, /Інструкцій: 6\. Можна застосувати: 3; перевірте, чи це той елемент: 0; з помилками: 1; не розпізнано або не перевіряється автоматично: 2\./);
  assert.match(t, /• 376-2001-п — .*редакція від 11\.10\.2025: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/376-2001-п\/ed20251011/);
  assert.match(t, /\| 2 \| 4 \| 376-2001-п \| .* \| виключити слова \| немає таких слів \|/);
  assert.match(t, /Майбутні редакції зачіпають змінювані елементи:\n• № 4 — .*ЗМІНЮЄТЬСЯ/);
  assert.match(t, /Не розпізнано або не перевіряється автоматично[\s\S]*рядок 5 — пункт 4 переставити: вид зміни не розпізнано/);
  assert.match(t, /Акт не визначено — «постанові Кабінету Міністрів України від 01\.01\.2020 № 9999»/);
});

test('check_amendments: ліміт часу — решта актів «не перевірено», повторний виклик бере з кешу', async () => {
  const clock = { t: 0 };
  const client = stubClient({ clock, perRequestMs: 30000 });
  const v1 = reportView(await checkAmendments({ text: PROJECT, client, index: makeIndex(), dicts: DICTS, budgetMs: 40000, now: () => clock.t }));
  assert.ok(v1.notChecked > 0);
  assert.match(reportText(v1), /Викличте check_amendments ще раз з тим самим текстом/);
  const before = client.requests.length;
  clock.t = 0;
  const v2 = reportView(await checkAmendments({ text: PROJECT, client, index: makeIndex(), dicts: DICTS, budgetMs: 1e9, now: () => clock.t }));
  assert.equal(v2.notChecked, 0);
  assert.equal(v2.ok, 3);
  assert.ok(client.requests.length > before);
});

test('check_amendments: редакція на дату; акта на дату ще не було — так і сказано', async () => {
  const v = reportView(await checkAmendments({ text: PROJECT, date: '20100101', client: stubClient(), index: makeIndex(), dicts: DICTS }));
  // Закон прийнято 2014 року — на 01.01.2010 редакції немає; обидві інструкції до нього — у «не розпізнано» з поясненням.
  const law = v.unrecognized.filter((x) => x.nreg === '1315-18');
  assert.equal(law.length, 2);
  assert.ok(law.every((x) => /на 01\.01\.2010 акта ще не було/.test(x.problems.join())));
  // Порядок: редакція на дату — 23.04.2001; її тексту в імітації порталу немає → «не вдалося перевірити», а не текст іншої редакції.
  const kmu = v.unrecognized.filter((x) => x.nreg === '376-2001-п');
  assert.ok(kmu.length >= 2);
  assert.ok(kmu.every((x) => /не вдалося перевірити: немає тексту 376-2001-п@20010423/.test(x.problems.join())));
  assert.match(reportText(v), /Редакції: чинні на 01\.01\.2010\./);
  assert.equal(v.ok, 0);
});

test('check_amendments: у звіті «Перевірте, чи це той елемент» — причина, чинний текст і нова редакція', async () => {
  const v = reportView(await checkAmendments({ text: PROJECT, client: stubClient(), index: makeIndex(), dicts: DICTS }));
  const first = v.items[0];
  first.status = 'check_element';
  first.problems = ['нова редакція значно ближча до абзацу 2 («…»), ніж до абзацу 1 — перевірте, чи це той абзац'];
  first.currentText = 'чинний текст';
  first.newText = 'нова редакція';
  const t = reportText(v);
  assert.match(t, /Перевірте, чи це той елемент \(зміна виконується, але сервер не певен/);
  assert.match(t, /• № 1 \(рядок \d+\) — .*\n {2}Чому: нова редакція значно ближча до абзацу 2.*\n {2}Чинний текст: чинний текст\n {2}Нова редакція: нова редакція/);
  assert.doesNotMatch(t, /майже не схожа на чинну/);
});
