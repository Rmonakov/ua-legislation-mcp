// Римський номер, розірваний у PDF пробілом (#234): «розділу І V» — це розділ IV, а не розділи I і V. Без мережі; акт вигаданий.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { findReferences, prepareText } from '../src/references.js';
import { parseStructure } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI'];
const NREG = '9601-2020-п';
const TITLE = 'Про затвердження Порядку обліку вигаданих пасік';
// У розділі I один пункт, в інших — по три: «пункту 3 розділу I» немає, а «пункт 3 розділу IV» і «пункт 3 розділу V» — різні.
const TEXT = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 червня 2020 р. № 9601', 'Київ', TITLE, 'Кабінет Міністрів України постановляє:', '1. Затвердити Порядок обліку вигаданих пасік, що додається.',
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 червня 2020 р. № 9601', 'ПОРЯДОК', 'обліку вигаданих пасік',
  ...ROMAN.flatMap((r, i) => [`${r}. Вигадана частина ${r}`, ...(i ? [1, 2, 3] : [1]).map((n) => `${n}. Правило ${r}-${n} про облік.`)]),
].join('\r\n');
const RQ = 'Кабінету Міністрів України від 1 червня 2020 р. № 9601';
const OF = `Порядку обліку вигаданих пасік, затвердженого постановою ${RQ}`;
const elementsOf = (text) => findReferences(text, { unsure: true }).mentions.flatMap((m) => m.elements);

const CARD = { nreg: NREG, nazva: TITLE, status: 5, orgdat: 20200601, orgnum: '9601', poddat: 20200601, types: '2', org: 2, eds: [{ datred: 20200601 }] };
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const check = async (text) => {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-roman-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT, `9300001\t${NREG}\t${TITLE}\t5\t2\t2:20200601:9601\t\t1\t20200601`].join('\r\n')));
  const client = { peekCard: () => null, hasText: () => true, getCard: async () => CARD, getText: async (n, ed) => ({ text: TEXT, edition: String(ed), card: CARD }) };
  const rep = await checkReferences({ text, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) }, date: '20260601' });
  return { el: rep.rows.flatMap((r) => r.elements || []), out: reportText(reportView(rep)) };
};
// «І» в переліку розділів сервер читає як латинську «I» (на вигляд те саме): порівнюємо, чи не з'єднано номери.
const latin = (s) => s.replace(/І/g, 'I');
const apart = (s) => assert.equal(latin(prepareText(s).text), latin(s));
const change = (text) => {
  const { instructions } = parseInstructions(text, { codes: [] });
  const results = applyAll(parseStructure(TEXT), instructions);
  return instructions.map((ins, k) => `${ins.targetRef ?? '—'}: ${results[k].status}`);
};

test('«розділу І V» — розділ IV: літери українські, латинські й упереміш, хоч скільки частин', () => {
  for (const [torn, whole] of [
    ['І V', 'IV'], ['I V', 'IV'], ['І  V', 'IV'], ['І\u00a0V', 'IV'], ['І\nV', 'IV'], ['V І', 'VI'], ['V I', 'VI'], ['Х І І', 'XII'], ['X I I', 'XII'], ['Х II', 'XII'],
    ['І І', 'II'], ['ІІ I', 'III'], ['VII І', 'VIII'], ['І Х', 'IX'], ['Х V', 'XV'], ['Х І V', 'XIV'],
  ]) {
    const at = (num) => elementsOf(`Згідно з пунктом 3 розділу ${num} ${OF} рада звітує.`);
    assert.deepEqual(at(whole), [`пунктом 3 розділу ${whole} Порядку`]);
    assert.deepEqual(at(torn), at(whole), JSON.stringify(torn));
  }
  assert.deepEqual(elementsOf(`Згідно з пунктом 3 глави І V ${OF} рада звітує.`), ['пунктом 3 глави IV Порядку']);
  assert.deepEqual(elementsOf(`Згідно з пунктом 3 підрозділу V І ${OF} рада звітує.`), ['пунктом 3 підрозділу VI Порядку']);
  assert.equal(prepareText('пункт 3 розд. V І, у книзі І V та главі Х І').text, 'пункт 3 розд. VІ, у книзі ІV та главі ХІ');
});

test('перевірка посилань: пункт 3 розділу IV є, його текст — з розділу IV, а не V; слова «НЕМАЄ» немає', async () => {
  for (const [torn, whole] of [['І V', 'IV'], ['Х І І', 'XII'], ['V I', 'VI']]) {
    const { el, out } = await check(`Відповідно до пункту 3 розділу ${torn} ${OF} рада звітує.`);
    assert.deepEqual(el.map((e) => e.found), [true], out);
    assert.match(el[0].text, new RegExp(`Правило ${whole}-3 `), out);
    assert.doesNotMatch(out, /НЕМАЄ/);
  }
});

test('перевірка змін: «у розділі І V» і «пункт 3 розділу Х І І» — розділи IV і XII', () => {
  const head = `1. У Порядку обліку вигаданих пасік, затвердженому постановою ${RQ}:`;
  for (const [iv, xii] of [['IV', 'XII'], ['І V', 'Х І І'], ['I V', 'X I I']]) {
    assert.deepEqual(change(`${head}\n1) у розділі ${iv}:\nпункт 3 виключити;\nу пункті 2 слова «про облік» замінити словами «про лік»;\n2) пункт 3 розділу ${xii} виключити.`), ['пункт 3 розділу IV: ok', 'пункт 2 розділу IV: ok', 'пункт 3 розділу XII: ok'], iv);
  }
});

test('кілька розділів лишаються кількома: «розділів І, V», «І та V», «І V та V І», «V І – V ІІ»', () => {
  const at = (s) => elementsOf(`Відповідно до ${s} ${OF} рада звітує.`).map((x) => x.match(/[IVX]+/)[0]);
  for (const [text, nums] of [
    ['розділів І, V', ['I', 'V']], ['розділів І та V', ['I', 'V']], ['розділів І і V', ['I', 'V']], ['розділів VIII і IX', ['VIII', 'IX']],
    ['розділів І V та V І', ['IV', 'VI']], ['розділів І V, V І та Х', ['IV', 'VI', 'X']], ['розділу І V та розділу V І', ['IV', 'VI']],
  ]) assert.deepEqual(at(text), nums, text);
  assert.equal(prepareText('розділи V І – V ІІ вважати розділами І Х – Х І').text, 'розділи VІ – VІІ вважати розділами ІХ – ХІ');
  assert.equal(prepareText('вважати розділами І Х\n– Х І;').text, 'вважати розділами ІХ\n– ХІ;'); // рядок обірвано перед тире
});

test('перелік зшивається цілком або зовсім не зшивається — і після «глави», «розділ»', () => {
  for (const [src, text] of [
    ['глави V І та V ІІ виключити', 'глави VІ та VІІ виключити'], ['розділ І V та V І виключити', 'розділ ІV та VІ виключити'], ['пункт 3 глави V І та V ІІ', 'пункт 3 глави VІ та VІІ'],
    ['розділи І, І V та Х І виключити', 'розділи I, ІV та ХІ виключити'],
    ['пункт 3 розділу І V та VІ', 'пункт 3 розділу ІV та VІ'], // однина: перше — один номер
  ]) assert.equal(prepareText(src).text, text);
  // Пропущена кома: номери й так ідуть за зростанням — це різні розділи, а не один.
  for (const s of ['розділи І ІІ та V виключити', 'пункту 1 розділів І ІІ та ІІІ', 'розділи І ІІ та ІІІ виключити', 'розділів І V та Х', 'розділу V І та VІ', 'глави І V виключити', '2) глави І V виключити']) apart(s);
});

test('зміни в кількох розділах: «розділ І V та V І» — IV і VI, а не чужі V і I; пропущена кома не зливає два розділи в третій', () => {
  const head = `1. У Порядку обліку вигаданих пасік, затвердженому постановою ${RQ}:`;
  for (const list of ['розділ І V та V І', 'розділи І V та V І', 'розділ IV та VI']) assert.deepEqual(change(`${head}\n1) ${list} виключити.`), ['розділ IV: ok', 'розділ VI: ok'], list);
  assert.deepEqual(change(`${head}\n1) розділи І ІІ та V виключити.`), ['розділ «I»: ok', 'розділ II: ok', 'розділ «V»: ok']);
});

test('перевірка змін: «розділи І, V» і «розділи І та V» — два розділи, українська «І» — номер, а не сполучник', () => {
  const head = `1. У Порядку обліку вигаданих пасік, затвердженому постановою ${RQ}:`;
  for (const list of ['розділи І, V', 'розділи І та V', 'розділи I, V', 'розділи І і V']) assert.deepEqual(change(`${head}\n1) ${list} виключити.`), ['розділ «I»: ok', 'розділ «V»: ok'], list);
  assert.deepEqual(change(`${head}\n1) розділи V, І Х та Х виключити.`), ['розділ «V»: ok', 'розділ IX: ok', 'розділ «X»: ok']);
  for (const how of ['виключити.', 'викласти в такій редакції:\n«1. Нове правило.»;']) assert.deepEqual(change(`${head}\n1) пункт 1 розділів І та V ${how}`), ['пункт 1 розділу «I»: ok', 'пункт 1 розділу «V»: ok'], how);
  const own = 'після слів «про облік» доповнити словами «та затвердження»;';
  assert.deepEqual(change(`${head}\n1) пункт 1 розділів І та V ${own}`), ['пункт 1 розділу «I»: ok', 'пункт 1 розділу «V»: ok']);
  assert.deepEqual(change(`${head}\n1) розділи І та V доповнити пунктом 4 такого змісту: «4. Облік ведуть за формою, затвердженою радою.».`), ['—: unrecognized']);
  // Зміни під заголовком «у розділах І, V:» — у котрому з двох розділів, не видно.
  assert.deepEqual(change(`${head}\n1) у розділах І, V:\nпункт 1 виключити.`), ['—: unrecognized']);
});

test('заголовок із назвою акта «У розділах І, V Порядку …:» — область зміни не губиться: нового пункту не приміряємо до всього Порядку', () => {
  const act = `Порядку обліку вигаданих пасік, затвердженого постановою ${RQ}`;
  const add = 'Доповнити пунктом 4 такого змісту:\n«4. Нове правило.»;';
  for (const text of [`1. У розділах І, V ${act}:\n1) ${add}`, `1. У розділах І та V ${act}:\n1) ${add}`, `1. Розділи І, V ${act}:\n1) ${add}`, `1. Розділи І, V ${act}, ${add}`,
    `ЗМІНИ, що вносяться до розділів І, V ${act}\n1. ${add}`, `1. Внести до розділів І, V ${act}, зміни, що додаються.\nЗМІНИ, що вносяться до Порядку обліку вигаданих пасік\n1. ${add}`,
    `1. У розділах І, V ${act.replace('затвердженого', 'за твердженого')}:\n1) ${add}`, `1. У розділах І, V ${act}:\nпункт 4 виключити.`,
    `1. У Порядку обліку вигаданих пасік, затвердженому постановою ${RQ}:\n1) розділи І, V:\n${add}`]) {
    const got = change(text);
    assert.ok(got.length && !got.some((x) => /^(?:—|пункт 4): ok/.test(x)), `${text.slice(0, 60)}: ${got.join('; ')}`);
  }
});

test('перевірка посилань: не видно, один це номер чи два («розділів І V» без коми) — «звірте вручну», а не «НЕМАЄ»', async () => {
  for (const s of ['пункту 3 розділів І V', 'пункту 3 розділів V І та І V']) {
    const { el, out } = await check(`Відповідно до ${s} ${OF} рада звітує.`);
    assert.ok(!el.some((e) => e.found), out);
    assert.doesNotMatch(out, /НЕМАЄ/);
    assert.match(out, /: не перевірено/);
    assert.match(out, /один номер/);
  }
  // Решта переліку не зникає зі звіту, а три частини — не лише перша пара.
  assert.match((await check(`Відповідно до пункту 1 розділів І ІІ та V ${OF} рада звітує.`)).out, /пункту 1 розділів I II, V Порядку/);
  assert.match((await check(`Відповідно до пункту 1 розділів Х І І ${OF} рада звітує.`)).out, /один номер XII/);
  // Де місця для «звірте вручну» немає (пошук посилань в інших актах), обидва розділи лишаються.
  assert.equal(findReferences(`Згідно з пунктом 3 розділів І V ${OF} рада звітує.`).mentions[0].elements.length, 2);
  const { el } = await check(`Відповідно до пункту 1 розділів І, V ${OF} рада звітує.`);
  assert.deepEqual(el.map((e) => e.found), [true, true]);
});

test('ініціали й позначки пунктів не стають частиною номера', () => {
  const same = (s) => assert.equal(prepareText(s).text, s);
  for (const s of [
    'І. В. Петренко', 'І. І. Петренко', 'автор розділу І. В. Петренко', 'автор розділу V І. В. Петренко', 'автор розділу V І. Петренко', 'автор розділу І І.Х. Петренко', 'автор розділу І Х. Петренко',
    'автори розділів ІІ, І. Петренко', 'РОЗДІЛИ ІІ, І ДОДАТОК', 'у розділі V І) слова', 'у розділі І і) слова', 'підпункт «і» розділу V', 'розділу V і підпункту «х»', 'розділу V «І»',
  ]) same(s);
  assert.equal(prepareText('Рада звітує (пункт 3 розділу V І) щороку').text, 'Рада звітує (пункт 3 розділу VІ) щороку');
});

test('лапки: слова в лапках лишаються, а назва в лапках раніше в рядку не заважає прочитати номер', () => {
  for (const title of ['„Про пасіки“', '“Про пасіки”', '«Про «Пасіки»', '«Про пасіки»', '"Про пасіки"']) {
    assert.equal(prepareText(`Закону ${title} та пункту 3 розділу І V Порядку`).text, `Закону ${title} та пункту 3 розділу ІV Порядку`);
  }
  for (const s of ['слова «пункт 3 розділу І V» виключити', 'слова „пункт 3 розділу І V“ виключити', 'слова “пункт 3 розділу І V” виключити', 'слова "пункт 3 розділу І V" виключити']) assert.equal(prepareText(s).text, s);
});

test('не склеюється: не римське число, інше слово, лапки, кілька розділів без коми, заголовок великими літерами зі сполучником', () => {
  const same = (s) => assert.equal(prepareText(s).text, s);
  for (const s of [
    'розділу І В', 'розділу І В Порядку', 'розділу I Закону', 'розділу І Vст', 'розділу І С', 'розділу І. V', 'слова «розділу І V» замінити словами «розділу V»', 'за підписом І V', 'розподілу І V', 'розділення І V', 'пункту 3 Х І І',
    'ЗМІНИ ДО РОЗДІЛУ ІІ І ДОДАТКА',
  ]) same(s);
  for (const s of ['розділу V Х', 'розділу І І І І', 'розділу І V І', 'розділу І, V', 'розділу І та V', 'розділів І V Порядку']) apart(s);
});

test('заголовок наступного розділу з нового рядка — не продовження номера: «… розділу І» + «V. Прикінцеві положення»', () => {
  assert.equal(prepareText('Зміни до розділу І\nV. Прикінцеві положення').text, 'Зміни до розділу І V. Прикінцеві положення');
  assert.equal(prepareText('Рада діє за правилами розділу І\r\nV. Прикінцеві положення').text, 'Рада діє за правилами розділу І V. Прикінцеві положення');
  // Кінець речення в тому самому рядку і номер, перенесений усередині речення, — один номер.
  assert.equal(prepareText('Рада діє за правилами розділу І V. Громада звітує.').text, 'Рада діє за правилами розділу ІV. Громада звітує.');
  assert.equal(prepareText('Рада діє за правилами розділу І\nV Порядку').text, 'Рада діє за правилами розділу ІV Порядку');
});

test('позиції в тексті людини не зсуваються', () => {
  const src = 'Пункт 3 розділу Х І І Порядку, за твердженого радою';
  const { text, map } = prepareText(src);
  assert.equal(text, 'Пункт 3 розділу ХІІ Порядку, затвердженого радою');
  for (const word of ['розділу', 'Порядку', 'радою']) assert.equal(map[text.indexOf(word)], src.indexOf(word), word);
});
