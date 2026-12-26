// «Глава IV розділу II» (#244): глави з римськими номерами знаходять і get_act_text, і check_references, і check_amendments. Глава з тим самим
// номером у кількох розділах — «перевірте» з переліком, а не перша-ліпша. Без мережі; усі акти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { collectTargets, internalHits } from '../src/amendment-effects.js';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { checkAmendments, reportText as amendmentsText, reportView as amendmentsView } from '../src/check-amendments.js';
import { checkReferences, reportText, reportView } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { locate, parseReference, parseStructure } from '../src/structure.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const article = (n, name) => [`Стаття ${n}. ${name}`, `1. ${name} обліковують.`, `2. ${name} ремонтують щороку.`];
const chapter = (num, name, n) => [`Глава ${num}`, name.toUpperCase(), ...article(n, name)];
const HEAD = ['ЛІСОВИЙ МОСТОВИЙ КОДЕКС УКРАЇНИ', '(Відомості Верховної Ради України (ВВР), 2017, № 1, ст. 1)'];
/** Кодекс, де глави нумеровано в кожному розділі заново: num(k) — як записано номер глави k. */
const codeOf = (num) => [...HEAD,
  'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ', ...chapter(num(1), 'Мости', 1), ...chapter(num(2), 'Стежки', 2),
  'Розділ II', 'ОБЛІК', ...chapter(num(1), 'Книги', 3), ...chapter(num(2), 'Звіти', 4), ...chapter(num(3), 'Архіви', 5), ...chapter(num(4), 'Ваги', 6),
];
const LATIN = ['', 'I', 'II', 'III', 'IV'];
const CYRILLIC = ['', 'І', 'ІІ', 'ІІІ', 'ІV'];
const ROMAN = codeOf((k) => LATIN[k]);
const doc = parseStructure(ROMAN.join('\n'));
const at = (ref, d = doc) => {
  const r = locate(d, ref);
  return r.found ? r.eId : r.ambiguous ? 'перевірте' : 'немає';
};

// ─── Пошук елемента ────────────────────────────────────────────────────────

test('«глава IV розділу II» — римською, арабською, словом, скорочено: та сама глава', () => {
  for (const ref of ['глава IV розділу II', 'глава 4 розділу II', 'глава 4 розділу 2', 'глава четверта розділу другого', 'гл. IV розд. II', 'глава IV']) assert.equal(at(ref), 'chp_IV', ref);
  assert.equal(at('стаття 6 глави IV розділу II'), 'art_6');
  assert.equal(at('частина друга статті 6 глави IV'), 'art_6__para_2');
  assert.equal(locate(doc, 'глава IV розділу II').path, 'Розділ II → Глава IV');
});

test('римський номер кирилицею («ІІ») і латиницею («II») — та сама відповідь, і в посиланні, і в тексті акта', () => {
  const cyr = parseStructure(codeOf((k) => CYRILLIC[k]).join('\n'));
  for (const [a, b] of [['глава ІV розділу ІІ', 'глава IV розділу II'], ['глава І розділу ІІ', 'глава I розділу II'], ['розділ І', 'розділ I'], ['розділ ІІ', 'розділ II'], ['глава ІІ', 'глава II'], ['глава ІХ розділу ІІ', 'глава IX розділу II']]) {
    for (const d of [doc, cyr]) {
      const [x, y] = [locate(d, a), locate(d, b)];
      assert.deepEqual([x.found, x.path, x.ambiguous, x.error], [y.found, y.path, y.ambiguous, y.error], a);
    }
  }
  assert.equal(at('розділ І'), 'sec_I');
  assert.equal(locate(cyr, 'глава IV розділу II').found, true);
  // Підрозділ і книга — так само.
  for (const [word, type] of [['підрозділ', 'subsection'], ['книга', 'book']]) for (const num of ['ІІ', 'II']) assert.deepEqual(parseReference(`${word} ${num}`).steps, [{ type, num: 'II' }], word);
  // Літера пункту — не римський номер, а пунктів, частин і статей римськими не нумерують.
  for (const word of ['пункт', 'частина', 'стаття']) assert.equal(parseReference(`${word} II`).ok, false, word);
  assert.deepEqual(parseReference('пункт і частини першої статті 6').steps.at(-1), { type: 'point', num: 'і' });
});

test('заголовок «Розділ ІХ» українськими літерами — розділ, а не рядок попереднього', () => {
  const act = (num) => parseStructure([...HEAD, 'Розділ VIII', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ', ...article(1, 'Мости'), `Розділ ${num}`, 'ПРИКІНЦЕВІ ПОЛОЖЕННЯ', '1. Цей Кодекс набирає чинності з 1 січня 2018 року.', 'Розділ X. ПЕРЕХІДНІ ПОЛОЖЕННЯ', '1. Мости оглядають до 1 лютого 2018 року.'].join('\n'));
  for (const num of ['ІХ', 'ІX', 'IХ', 'IX']) {
    for (const ref of ['розділ IX', 'розділ ІХ', 'розділ 9']) assert.equal(at(ref, act(num)), 'sec_IX', `${num} | ${ref}`);
    assert.equal(at('пункт 1 розділу IX', act(num)), 'sec_IX__point_1', num);
    assert.doesNotMatch(locate(act(num), 'стаття 1').text, /набирає чинності/, num);
  }
});

test('глава з тим самим номером у кількох розділах, а розділу не названо, — «перевірте» з переліком', () => {
  for (const ref of ['глава II', 'глава ІІ', 'глава 2', 'глава друга']) {
    const r = locate(doc, ref);
    assert.deepEqual([r.found, r.ambiguous], [false, true], ref);
    assert.match(r.error, /Розділ I → Глава II; Розділ II → Глава II\. Уточніть посилання/, ref);
  }
  // Решта посилання каже, котра: стаття 4 — лише в главі II розділу II.
  assert.equal(at('стаття 4 глави II'), 'art_4');
});

test('в одному розділі «Глава II», в іншому «Глава 2»: котру названо, не видно — «перевірте»', () => {
  const mixed = parseStructure([...HEAD, 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ', ...chapter('I', 'Мости', 1), ...chapter('II', 'Стежки', 2), 'Розділ II', 'ОБЛІК', ...chapter('1', 'Книги', 3), ...chapter('2', 'Звіти', 4)].join('\n'));
  for (const ref of ['глава II', 'глава 2']) assert.equal(at(ref, mixed), 'перевірте', ref);
  assert.match(locate(mixed, 'глава II розділу II').path, /^Розділ II → Глава 2$/);
  assert.match(locate(mixed, 'глава 2 розділу I').path, /^Розділ I → Глава II$/);
  // Ідентифікатор — теж: за «chp_2» обидві.
  for (const ref of ['глава 2 розділу I', 'глава 2 розділу II']) assert.equal(locate(mixed, locate(mixed, ref).eId).path, locate(mixed, ref).path, ref);
});

test('глави, якої немає, сервер і далі не знаходить; арабські номери — як раніше', () => {
  for (const ref of ['глава VII розділу II', 'глава 7 розділу II', 'глава III розділу I', 'глава IV розділу I', 'глава IV розділу III']) assert.equal(at(ref), 'немає', ref);
  assert.match(locate(doc, 'глава VII розділу II').error, /^У «Розділ II» немає: Глава VII\. Наявні глави: I, II, III, IV\.$/);
  const arabic = parseStructure(codeOf((k) => String(k)).join('\n'));
  assert.equal(at('глава 4 розділу II', arabic), 'chp_4');
  assert.equal(at('глава IV розділу II', arabic), 'chp_4');
  assert.equal(at('глава 7 розділу II', arabic), 'немає');
  assert.equal(at('глава 2', arabic), 'перевірте');
  // «Глава 3¹» — не «Глава III».
  const sup = parseStructure([...HEAD, ...chapter('1', 'Мости', 1), ...chapter('2', 'Стежки', 2), ...chapter('3', 'Книги', 3), ...chapter('3-1', 'Звіти', 4)].join('\n'));
  assert.equal(at('глава 3-1', sup), 'chp_3-1');
  assert.equal(at('глава III', sup), 'chp_3');
});

test('однойменні глави різних розділів мають різні ідентифікатори, і за ідентифікатором знаходиться саме та глава', () => {
  for (const d of [doc, parseStructure(codeOf((k) => String(k)).join('\n'))]) {
    for (const section of ['I', 'II']) {
      const r = locate(d, `глава 2 розділу ${section}`);
      assert.match(r.eId, new RegExp(`^sec_${section}__chp_(?:2|II)$`));
      assert.equal(locate(d, r.eId).path, r.path);
    }
  }
  // Підрозділи теж нумеровано заново.
  const deep = parseStructure([...HEAD, 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ', 'Підрозділ 1', 'ОСНОВИ', ...chapter('1', 'Мости', 1), 'Розділ II', 'ОБЛІК', 'Підрозділ 1', 'ЖУРНАЛИ', ...chapter('1', 'Книги', 2)].join('\n'));
  assert.deepEqual(['I', 'II'].map((s) => at(`глава 1 підрозділу 1 розділу ${s}`, deep)), ['sec_I__subsec_1__chp_1', 'sec_II__subsec_1__chp_1']);
  // Глава з таким номером одна — ідентифікатор, як був.
  assert.equal(at('глава III'), 'chp_III');
  const sup = parseStructure([...HEAD, 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ', ...chapter('1', 'Мости', 1), ...chapter('1-1', 'Стежки', 2), ...chapter('2', 'Книги', 3), ...chapter('2-1', 'Звіти', 4)].join('\n'));
  assert.equal(at('глава 2-1', sup), 'chp_2-1');
});

test('проєкт виключає главу II розділу II: посилання на главу II розділу I — не на неї', () => {
  const text = [...ROMAN, '3. Ваги фарбують згідно з главою II розділу I цього Кодексу.', '4. Ваги миють згідно з главою II розділу II цього Кодексу.'].join('\n');
  const structure = parseStructure(text);
  const { instructions: list } = parseInstructions('Внести до Лісового мостового кодексу України такі зміни:\n1) главу II розділу II виключити.', { codes: [{ nreg: '9001-17', title: 'Лісовий мостовий кодекс України', status: 5 }] });
  const results = applyAll(structure, list, { edition: '20170101' });
  assert.deepEqual(results.map((r) => [r.status, r.path]), [['ok', 'Розділ II → Глава II']]);
  assert.deepEqual(internalHits(structure, collectTargets({ structure, list, results })).map((h) => h.ref), ['главою II розділу II']);
});

// ─── Інструменти ───────────────────────────────────────────────────────────

const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
const DICTS = { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) };
const CARD = { nreg: '9001-17', nazva: 'Лісовий мостовий кодекс України', status: 5, orgdat: 20170101, orgnum: '9001-VIII', poddat: 20170101, types: '21|1|124', org: 1, eds: [{ datred: 20170101 }] };
const deps = () => {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-roman-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT, '9000501\t9001-17\tЛісовий мостовий кодекс України\t5\t21|1|124\t1:20170101:9001-VIII\t\t0\t20170101'].join('\r\n')));
  const client = { dicts: async () => DICTS, peekCard: () => null, hasText: () => true, getCard: async () => CARD, getText: async (n, ed) => ({ text: ROMAN.join('\r\n'), edition: String(ed || CARD.orgdat), card: CARD }) };
  return { client, index, dicts: DICTS, date: '20260601' };
};

test('get_act_text з element «глава IV розділу II» дає текст глави', async () => {
  const { client, index } = deps();
  const server = createMcpServer({ client, index, links: new LinksStore(client, { cacheDir: os.tmpdir() }) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(b);
  const ask = async (element) => (await mcp.callTool({ name: 'get_act_text', arguments: { nreg: '9001-17', element } })).content.map((c) => c.text).join('\n');
  try {
    for (const element of ['глава IV розділу II', 'глава ІV розділу ІІ']) {
      const t = await ask(element);
      assert.match(t, /Елемент: Розділ II → Глава IV\n/, t);
      assert.match(t, /Ваги обліковують\./);
      assert.doesNotMatch(t, /Архіви обліковують\./);
    }
    assert.match(await ask('глава II'), /не знайдено\..*Таких елементів кілька: Розділ I → Глава II; Розділ II → Глава II/s);
  } finally {
    await mcp.close();
  }
});

test('check_references: глава з римським номером — «є», «НЕМАЄ» або «перевірте»', async () => {
  const check = async (what) => {
    const v = reportView(await checkReferences({ text: `Облік ведуть відповідно до ${what} Лісового мостового кодексу України.`, ...deps() }));
    return { elements: v.items[0].elements, text: reportText(v) };
  };
  for (const what of ['глави IV розділу II', 'статті 6 глави IV розділу II']) assert.equal((await check(what)).elements, `${what}: є`);
  assert.match((await check('глави ІV розділу ІІ')).elements, /: є$/);
  assert.match((await check('глави VII розділу II')).elements, /^глави VII розділу II: НЕМАЄ/);
  const twice = await check('глави II');
  assert.equal(twice.elements, 'глави II: не перевірено');
  assert.match(twice.text, /Розділ I → Глава II; Розділ II → Глава II/);
});

test('check_amendments: зміни до глави з римським номером', async () => {
  const check = async (change) => amendmentsText(amendmentsView(await checkAmendments({ text: ['Внести до Лісового мостового кодексу України такі зміни:', `1) ${change}`].join('\n'), ...deps() })));
  for (const change of ['главу IV розділу II виключити.', 'главу ІV розділу ІІ виключити.', 'у главі IV розділу II слова «Ваги обліковують» замінити словами «Ваги оглядають».', 'главу IV розділу II доповнити статтею 7 такого змісту:\n«Стаття 7. Човни\n1. Човни обліковують.».']) {
    const out = await check(change);
    assert.match(out, /глава IV розділу II \(chp_IV\)/, `${change}\n${out}`);
    assert.match(out, /можна застосувати/i, change);
  }
  const none = await check('главу VII розділу II виключити.');
  assert.match(none, /«Розділ II» немає: Глава VII/);
  const twice = await check('главу II виключити.');
  assert.match(twice, /Розділ I → Глава II; Розділ II → Глава II/);
  assert.doesNotMatch(twice, /\| можна застосувати/i);
});
