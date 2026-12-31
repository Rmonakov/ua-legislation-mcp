// Відповіді самих інструментів на елементи, які розбір пропускав (#227, #228, #187): маленька цифра через дефіс і злита, «III. …:», «5. МОН»,
// «б)» поза статтею, книги кодексу. Розбір перевіряють dotted-sup, headings і letters-outside. Тексти вигадані. Без мережі.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { createMcpServer } from '../src/server.js';
import { DOC_TXT, ORGANS_TXT, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const NAME = 'Закону України від 1 січня 2020 р. № 9227-IX «Про вигадані хмари»';
const TEXT = [
  'ЗАКОН УКРАЇНИ', 'Про вигадані хмари',
  'Стаття 42. Листування', '42.1. Лист надсилають поштою.', '42.2. Лист вручають особисто.',
  'Стаття 42-1. Електронний кабінет', '42-1.1. Кабінет веде рада.', '42-1.2. Кабінет дає людині вигадані можливості.',
  'ЗАТВЕРДЖЕНО', 'Законом України', 'ПОРЯДОК', 'обліку хмар',
  'І. Органи, діяльність яких координує перший посадовець:', '1. Вигадане бюро хмар.', '2. Вигадане бюро вітру.',
  'ІІ. Органи, діяльність яких координує другий посадовець:', '1. Вигадана служба мостів.', '2. МОН', 'вигаданий облік шкіл', '3. Рада:', 'а) веде облік;', 'б) видає картки.',
].join('\r\n');

/** Виклики інструментів сервера з одним вигаданим законом: tool(name, args) → текст відповіді. */
async function withServer(run, text = TEXT) {
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-227-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT, '9000227\t9227-20\tПро вигадані хмари\t5\t1\t1:20200101:9227-IX\t\t1\t20200101'].join('\r\n')));
  const card = { nreg: '9227-20', nazva: 'Про вигадані хмари', status: 5, orgdat: 20200101, orgnum: '9227-IX', poddat: 20200101, types: '1', org: 1, eds: [{ datred: 20200101 }] };
  const dict = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));
  const client = { getDicts: async () => ({ types: dict(TYP_TXT), organs: dict(ORGANS_TXT) }), peekCard: () => null, hasText: () => true, getCard: async () => card, getText: async () => ({ text, edition: '20200101', card }) };
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ client, index, links: new LinksStore(client, { cacheDir: os.tmpdir() }) }).connect(a);
  const mcp = new Client({ name: 'test', version: '1.0.0' });
  await mcp.connect(b);
  try {
    await run(async (name, args) => (await mcp.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n'));
  } finally {
    await mcp.close();
  }
}

test('get_act_text: пункт 42¹.2, злитий «421.2» з поясненням, пункт розділу «ІІ. …:», «2. МОН», «б)» у Порядку', async () => {
  await withServer(async (tool) => {
    const get = (element) => tool('get_act_text', { nreg: '9227-20', element });
    const exact = await get('пункт 42¹.2 статті 42¹');
    assert.match(exact, /Елемент: .*пункт 42¹\.2\n/, exact);
    assert.match(exact, /вигадані можливості/);
    assert.doesNotMatch(exact, /прочитано як/);
    const fused = await get('пункт 421.2 статті 421');
    assert.match(fused, /Елемент: .*пункт 42¹\.2\n[^]*Номер «421\.2» прочитано як 42¹\.2: у тексті — «42-1\.2\.»/, fused);
    assert.match(await get('пункт 1 розділу II Порядку'), /1\. Вигадана служба мостів\./);
    assert.match(await get('пункт 2 розділу II Порядку'), /2\. МОН\nвигаданий облік шкіл/);
    const letter = await get('підпункт «б» пункту 3 розділу II Порядку');
    assert.match(letter, /\nб\) видає картки\./, letter);
    assert.doesNotMatch(letter, /веде облік/);
    assert.match(await get('пункт 42¹.9 статті 42¹'), /не знайдено/);
  });
});

test('check_amendments: зміна в пункті 42¹.2 і в «б)» Порядку — «можна застосувати»; загублена маленька цифра — «перевірте номер»', async () => {
  await withServer(async (tool) => {
    const amend = async (to, where, from) => tool('check_amendments', { text: `1. Внести до ${to} такі зміни:\n1) у ${where} слова «${from}» замінити словами «інші слова».` });
    const exact = await amend(NAME, 'пункті 42¹.2 статті 42¹', 'вигадані можливості');
    assert.match(exact, /можна застосувати/i, exact);
    assert.doesNotMatch(exact, /перевірте номер/);
    const lost = await amend(NAME, 'пункті 42.2 статті 42', 'вигадані можливості');
    assert.match(lost, /пункт 42¹\.2[^]*перевірте номер/, lost);
    const letter = await amend(`Порядку обліку хмар, затвердженого Законом України від 1 січня 2020 р. № 9227-IX`, 'підпункті «б» пункту 3 розділу II', 'видає картки');
    assert.match(letter, /можна застосувати/i, letter);
  });
});

test('check_references: пункт розділу «ІІ. …:», «2. МОН» і «б)» Порядку — «є»; відсутні — «НЕМАЄ»', async () => {
  await withServer(async (tool) => {
    const refs = async (ref) => tool('check_references', { text: `Рада діє відповідно до ${ref} розділу II Порядку обліку хмар, затвердженого Законом України від 1 січня 2020 р. № 9227-IX.` });
    for (const ref of ['пункту 1', 'пункту 2', 'підпункту «б» пункту 3']) assert.match(await refs(ref), new RegExp(`${ref} розділу II Порядку: є \\|`), ref);
    for (const ref of ['пункту 9', 'підпункту «в» пункту 3']) assert.match(await refs(ref), new RegExp(`${ref} розділу II Порядку: НЕМАЄ`), ref);
  });
});

test('кодекс із книгами: draft_amendments складає зміну без назви книги, check_amendment_effects пише «книга», а не ідентифікатор', async () => {
  const code = [
    'ЗАКОН УКРАЇНИ', 'Про вигадані хмари',
    'КНИГА ПЕРША', 'ЗАГАЛЬНІ НОРМИ', 'Розділ I', 'ОСНОВНІ ПОЛОЖЕННЯ', 'Глава 1', 'ХМАРИ', 'Стаття 1. Хмара', '1. Хмара є вигаданою.', '2. Хмару обліковує рада.',
    'КНИГА ДРУГА', 'ОБЛІК', 'Розділ I', 'ЖУРНАЛ', 'Глава 2', 'ЗАПИСИ', 'Стаття 2. Запис', '1. Запис робить рада.', '2. Рада діє відповідно до частини другої статті 1 цього Закону.',
  ].join('\r\n');
  await withServer(async (tool) => {
    const draft = await tool('draft_amendments', { nreg: '9227-20', changes: [{ element: 'частина перша статті 2', text: '1. Запис робить вигадана рада.' }] });
    assert.match(draft, /частині першій статті 2/, draft);
    assert.doesNotMatch(draft, /НЕ СКЛАДЕНО|book/, draft);
    const chapter = await tool('get_act_text', { nreg: '9227-20', element: 'розділ I книги другої' });
    assert.match(chapter, /Елемент: Книга 2 → Розділ I/, chapter);
    const effects = await tool('check_amendment_effects', { text: `1. Внести до ${NAME} такі зміни:\n1) частину другу статті 1 виключити.` });
    assert.match(effects, /книга 2 → розділ I → глава 2 → стаття 2/i, effects);
    assert.doesNotMatch(effects, /book/, effects);
  }, code);
});

test('draft_amendments: «§ 1» є в главах різних книг — у посиланні глава й розділ, але не книга: її розбір змін не читає', async () => {
  const part = (book, chapter, art) => [
    `КНИГА ${book}`, 'ВИГАДАНІ НОРМИ', 'Розділ I', 'ПЕРЕЛІК', `Глава ${chapter}`, 'ХМАРИ', '§ 1. Загальні положення', `Стаття ${art}. Хмара`, '1. Хмара є вигаданою.', '§ 2. Особливі положення', `Стаття ${art + 1}. Дощ`, '1. Дощ є вигаданим.',
  ];
  const code = ['ЗАКОН УКРАЇНИ', 'Про вигадані хмари', ...part('ПЕРША', 1, 1), ...part('ДРУГА', 2, 3)].join('\r\n');
  await withServer(async (tool) => {
    const draft = await tool('draft_amendments', { nreg: '9227-20', changes: [{ element: 'параграф 1 глави 2', text: '§ 1. Загальні положення\nСтаття 3. Хмара\n1. Хмара є цілком вигаданою.' }] });
    assert.match(draft, /параграф[іа]? 1 глави 2/, draft);
    assert.doesNotMatch(draft, /НЕ СКЛАДЕНО/, draft);
    assert.doesNotMatch(draft, /параграф[іа]? 1 [^\n]*книг/, draft);
  }, code);
});

test('пункт у незакритій примітці й «2.Текст» без пробілу: get_act_text і check_references не кажуть «немає» (#289)', async () => {
  const note = '{Пункт 3 із змінами, внесеними згідно із Законом № 9228-IX від 01.02.2021';
  const body = (...rows) => ['ЗАКОН УКРАЇНИ', 'Про вигадані хмари', 'Стаття 1. Облік', '1. Облік ведуть.', ...rows].join('\r\n');
  const ask = `Рішення ухвалюють відповідно до частини четвертої статті 1 ${NAME}.`;
  // Дужку загублено, а далі починається інша примітка: частини 2 і 4 — звичайні.
  await withServer(async (tool) => {
    assert.match(await tool('get_act_text', { nreg: '9227-20', element: 'частина друга статті 1' }), /Елемент: .*частина друга\n[\s\S]*2\.Хмари рахують щодня/u);
    assert.match(await tool('get_act_text', { nreg: '9227-20', element: 'частина четверта статті 1' }), /4\. Витяг видають за день/u);
    assert.match(await tool('check_references', { text: ask }), /частини четвертої статті 1: є/u);
  }, body('2.Хмари рахують щодня.', '3. Запис вносять щотижня.', note, '4. Витяг видають за день.', '{Частина четверта статті 1 в редакції Закону № 9229-IX від 01.03.2021}', '5. Облік закривають.'));
  // Де мала закінчитися примітка, не видно: рядок показано, а «немає» не сказано.
  await withServer(async (tool) => {
    const one = await tool('get_act_text', { nreg: '9227-20', element: 'частина четверта статті 1' });
    assert.match(one, /не вдалося прочитати.*«4\. Витяг видають за день\.».*перевірте за офіційним текстом/u, one);
    assert.doesNotMatch(one, /не знайдено/u);
    const refs = await tool('check_references', { text: ask });
    assert.match(refs, /не вдалося прочитати.*«4\. Витяг видають за день\.»/u, refs);
    assert.doesNotMatch(refs, /НЕМАЄ/u);
    // Частини 9 немає зовсім — так і сказано.
    assert.match(await tool('get_act_text', { nreg: '9227-20', element: 'частина дев’ята статті 1' }), /не знайдено/u);
  }, body('2. Хмари рахують щодня.', '3. Запис вносять щотижня.', note, '4. Витяг видають за день.', '5. Облік закривають.}', '6. Облік зберігають.'));
});
