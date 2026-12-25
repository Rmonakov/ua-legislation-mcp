// Разом: два закони з тією самою назвою (#229), пункти з крапкою в номері («42.3») і елемент, названий після назви закону (#238). Кожне окремо —
// у same-title.test.js, dotted-references.test.js і after-act-name.test.js. Без мережі; закони вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAmendments } from '../src/check-amendments.js';
import { checkProject, projectView } from '../src/check-project.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const TITLE = 'Про вигаданий мостовий збір';
const OTHER = 'Про вигаданий річковий збір';
const points = (n, word) => ['Стаття 14. Терміни', '14.1. Терміни:', '14.1.1. міст - споруда;', `14.1.2. тин - ${word};`, 'Стаття 42. Збір',
  ...Array.from({ length: n }, (_, i) => `42.${i + 1}. ${['Перша', 'Друга', 'Третя'][i]} ${word} норма.`)];
const ACTS = {
  '9501-14': { title: TITLE, num: '9501-III', date: 20010607, status: 5, body: points(2, 'давня') }, // ще чинний; пункту 42.3 немає
  '9502-20': { title: TITLE, num: '9502-IX', date: 20230502, status: 2, body: points(3, 'нова') },
  '9503-20': { title: OTHER, num: '9503-IX', date: 20210302, status: 5, body: points(2, 'річкова') },
};
const [OLD, NEW] = ['Відомості Верховної Ради України, 2001 р., № 33, ст. 175', 'Відомості Верховної Ради України, 2023 р., № 72, ст. 249'];
const law = (source, title = TITLE, word = 'Закону') => `${word} України «${title}»${source && ` (${source})`}`;

const cardOf = (n) => ({ nreg: n, nazva: ACTS[n].title, status: ACTS[n].status, orgdat: ACTS[n].date, orgnum: ACTS[n].num, poddat: ACTS[n].date, types: '1', org: 1, eds: [{ datred: ACTS[n].date }] });
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };
const client = { peekCard: () => null, hasText: () => true, getCard: async (n) => cardOf(n), getText: async (n, ed) => ({ text: ['ЗАКОН УКРАЇНИ', ACTS[n].title, ...ACTS[n].body].join('\r\n'), edition: String(ed), card: cardOf(n) }) };
function makeIndex() {
  const idx = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-both-')), indexMaxAgeMs: 7 * 86400000 });
  idx._load(encodeCp1251([DOC_TXT, ...Object.entries(ACTS).map(([n, a], k) => `${9500001 + k}\t${n}\t${a.title}\t${a.status}\t1\t1:${a.date}:${a.num}\t\t1\t${a.date}`)].join('\r\n')));
  return idx;
}
const deps = () => ({ client, index: makeIndex(), dicts: DICTS, date: '20261201' });
async function refs(text) {
  const rep = await checkReferences({ text, ...deps() });
  const view = reportView(rep);
  return {
    el: rep.rows.flatMap((r) => (r.elements || []).map((e) => [r.r.doc.nreg, e.ref, e.found ? 'є' : e.unverifiable ? 'перевірте' : 'НЕМАЄ'])),
    acts: rep.rows.flatMap((r) => r.r.doc?.nreg || []), unresolved: view.unresolved, out: reportText(view),
  };
}
const changes = async (text) => (await checkAmendments({ text, ...deps() })).results.map(({ r, nreg }) => [nreg ?? null, r.status]);

test('пункт із крапкою шукаємо в тому із двох законів, рік якого вказано; року немає — не перевірено, а не «немає»', async () => {
  const at = async (what, source) => refs(`Збір сплачують відповідно до ${what} ${law(source)}.`);
  for (const [what, source, want] of [
    ['пункту 42.3 статті 42', NEW, [['9502-20', 'пункту 42.3 статті 42', 'є']]],
    ['пункту 42.3 статті 42', OLD, [['9501-14', 'пункту 42.3 статті 42', 'НЕМАЄ']]],
    ['пунктів 42.1, 42.3 статті 42', NEW, [['9502-20', 'пунктів 42.1 статті 42', 'є'], ['9502-20', 'пунктів 42.3 статті 42', 'є']]],
    ['підпункту 14.1.2 та пункту 42.3 статті 42', NEW, [['9502-20', 'підпункту 14.1.2', 'є'], ['9502-20', 'пункту 42.3 статті 42', 'є']]],
  ]) {
    const { el, out } = await at(what, source);
    assert.deepEqual(el, want, `${what} | ${source}\n${out}`);
  }
  const { el, unresolved, out } = await at('пункту 42.3 статті 42', '');
  assert.deepEqual(el, [], out);
  assert.match(unresolved[0].reason, /законів із такою назвою два/u);
  assert.doesNotMatch(out, /НЕМАЄ/u);
});

test('номери «Відомостей» одного закону не стають елементами наступного', async () => {
  const { el, out } = await refs(`Збір сплачують відповідно до пункту 42.3 статті 42 ${law(NEW)}, підпункту 14.1.2 пункту 14.1 статті 14 ${law('', OTHER)}.`);
  assert.deepEqual(el, [['9502-20', 'пункту 42.3 статті 42', 'є'], ['9503-20', 'підпункту 14.1.2 пункту 14.1 статті 14', 'є']], out);
});

test('назва проєкту з пунктом із крапкою — той закон, що в змінах; елемент після назви закону — у ньому ж', async () => {
  for (const change of [`1. У ${law(NEW, TITLE, 'Законі')} пункт 42.3 статті 42 виключити.`, `1. Пункт 42.3 статті 42 ${law(NEW)} виключити.`]) {
    const text = ['ЗАКОН УКРАЇНИ', `Про внесення зміни до пункту 42.3 статті 42 Закону України «${TITLE}»`, 'Верховна Рада України постановляє:', change].join('\n');
    const { acts, unresolved, out } = await refs(text);
    assert.deepEqual([unresolved, [...new Set(acts)]], [[], ['9502-20']], out);
    assert.doesNotMatch(out, /НЕМАЄ/u);
    assert.deepEqual(await changes(text), [['9502-20', 'ok']], change);
  }
  assert.deepEqual(await changes(`1. У ${law(OLD, TITLE, 'Законі')} пункт 42.3 статті 42 виключити.`), [['9501-14', 'no_element']]);
  assert.deepEqual(await changes(`1. У ${law('', TITLE, 'Законі')} пункт 42.3 статті 42 виключити.`), [[null, 'unrecognized']]);
});

test('проєкт додає пункт 42.4 до одного із двох законів: посилання на нього — не помилка, а на такий самий пункт другого — помилка', async () => {
  const project = async (source) => projectView(await checkProject({
    text: `1. У ${law(NEW, TITLE, 'Законі')}:\n1) статтю 42 доповнити пунктом 42.4 такого змісту:\n«42.4. Четверта нова норма.».\n2. Збір сплачують відповідно до пункту 42.4 статті 42 ${law(source)}.`, links: null, ...deps(),
  }));
  const own = await project(NEW);
  assert.doesNotMatch(JSON.stringify(own.fix), /42\.4/u);
  assert.match(JSON.stringify(own), /Посилання на нові елементи, які додає сам проєкт: пункт 42\.4/u);
  const other = await project(OLD);
  assert.match(JSON.stringify(other.fix), /42\.4/u);
  assert.doesNotMatch(JSON.stringify(other), /Посилання на нові елементи, які додає сам проєкт/u);
});
