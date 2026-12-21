// Хибні відповіді перевірок, знайдені на реальній справі (14.12.2026, крок 3 у docs/HISTORY.md): «інструкцій не знайдено» для змін
// окремим документом; елементи поруч із «додатком» мовчки випадали; «п. 5 § 33 Регламенту КМУ» зникав; назва системи в
// лапках — «цитата норми»; у «Довідці» не було видно, який текст перевірено. Без мережі; акти й тексти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseInstructions } from '../src/amendments.js';
import * as checkAmend from '../src/check-amendments.js';
import { checkReferences, coverageOf, reportText, reportView } from '../src/check-references.js';
import { IndexStore } from '../src/index-store.js';
import { findQuotes } from '../src/quotes.js';
import { findReferences } from '../src/references.js';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { DOC_TXT, EXTRA_ACTS, ORGANS_TXT, TEXT_950, TYP_TXT, encodeCp1251 } from './fake-rada.js';

const parsed = (text) => parseInstructions(text).instructions;
const ORDER = 'Порядку обліку вигаданих кіз, затвердженого постановою Кабінету Міністрів України від 3 березня 2021 р. № 901';

// ─── check_amendments: нова редакція чи зміни окремим документом ───────────

test('«виклавши її в редакції, що додається» — не «інструкцій не знайдено», а «не перевіряється автоматично» з поясненням', () => {
  for (const text of [
    'Внести до статті 5 Закону України «Про вигадані пасіки» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1) зміну, виклавши її в редакції, що додається.',
    'Внести до Закону України «Про вигадані пасіки» зміни, виклавши його в новій редакції, що додається.',
    'Частину третю статті 5 Закону України «Про вигадані пасіки» викласти в редакції, що додається.',
    '1. Внести до постанови Кабінету Міністрів України від 3 березня 2021 р. № 901 «Про затвердження Порядку обліку вигаданих кіз» такі зміни:\n1) додаток 1 викласти в такій редакції, що додається;',
  ]) {
    const ins = parsed(text);
    assert.equal(ins.length, 1, text);
    assert.equal(ins[0].status, 'unsupported', text);
    assert.match(ins[0].reason, /нову редакцію викладено окремим документом, що додається/);
    assert.ok(ins[0].act, `акт визначено: ${text}`);
  }
});

test('«зміни, що додаються» без самого документа змін — попередження; з документом — звичайна перевірка', () => {
  for (const text of [
    `Внести до ${ORDER}, зміни, що додаються.`,
    `Затвердити зміни, що вносяться до ${ORDER}, що додаються.`,
  ]) {
    const ins = parsed(text);
    assert.equal(ins.length, 1, text);
    assert.equal(ins[0].status, 'unsupported');
    assert.match(ins[0].reason, /передайте в check_amendments і текст цього документа/);
    assert.equal(ins[0].act?.num, '901');
  }
  // Документ зі змінами є, але інструкцій у ньому не розпізнано — не «тексту немає», а «перевірте вручну».
  const unread = parsed([`Внести до ${ORDER}, зміни, що додаються.`, 'ЗМІНИ, що вносяться до Порядку обліку вигаданих кіз', '1. Пункт 5 переставити на початок Порядку.'].join('\n'));
  assert.equal(unread.filter((x) => x.annexed).length, 1);
  assert.match(unread.find((x) => x.annexed).reason, /документ у тексті є, але жодної інструкції змін у ньому сервер не розпізнав/);
  const full = parsed([`Внести до ${ORDER}, зміни, що додаються.`, 'ЗМІНИ, що вносяться до Порядку обліку вигаданих кіз', '1. У пункті 5 слово «щороку» замінити словом «щокварталу».'].join('\n'));
  assert.deepEqual(full.map((x) => [x.status, x.op]), [['parsed', 'replace_words']]);
  // Інші зміни в тому самому тексті й нова редакція окремим документом — нумерація за порядком рядків.
  const mixed = parsed([
    '1. Внести до Закону України «Про вигадані пасіки» такі зміни:',
    '1) у статті 2 слово «пасіка» замінити словом «пасіки»;',
    '2) статтю 3 викласти в редакції, що додається;',
    '3) статтю 4 виключити.',
  ].join('\n'));
  assert.deepEqual(mixed.map((x) => [x.n, x.line, x.status]), [[1, 2, 'parsed'], [2, 3, 'unsupported'], [3, 4, 'parsed']]);
});

test('однина «зміну, що додається»; заголовок «ЗМІНА, що вноситься»; інші зміни нижче не ховають примітки', () => {
  const one = parsed(`Внести до ${ORDER} зміну, що додається.`);
  assert.equal(one.length, 1);
  assert.equal(one[0].annexed, true);
  assert.match(one[0].reason, /передайте в check_amendments і текст цього документа/);
  // Документ змін є (заголовок розірвано на два рядки) — його інструкції перевіряються, примітки немає.
  const withDoc = parsed([`Внести до ${ORDER} зміну, що додається.`, 'ЗМІНА,', 'що вноситься до Порядку обліку вигаданих кіз', '1. У пункті 5 слово «щороку» замінити словом «щокварталу».'].join('\n'));
  assert.deepEqual(withDoc.map((x) => [x.status, x.op]), [['parsed', 'replace_words']]);
  // Нижче — інша зміна, а документа змін немає: рядок 1 не зникає мовчки.
  const mixed = parsed([`1. Затвердити зміни, що вносяться до ${ORDER}, що додаються.`, '2. Пункт 3 постанови Кабінету Міністрів України від 3 березня 2021 р. № 901 виключити.'].join('\n'));
  assert.deepEqual(mixed.map((x) => [x.line, x.status]), [[1, 'unsupported'], [2, 'parsed']]);
  assert.match(mixed[0].reason, /заголовка такого документа в тексті не знайдено/);
});

test('check_amendment_effects: зміни окремим документом — окремий рядок «не перевірено», а не лише «посилань немає»', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-step3e-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(DOC_TXT));
  const fail = async () => { throw new Error('запит до порталу'); };
  const client = { peekCard: () => null, hasText: () => false, getCard: fail, getText: fail };
  const text = 'Внести до статті 5 Закону України «Про вигадані пасіки» (Відомості Верховної Ради України, 2020 р., № 1, ст. 1) зміну, виклавши її в редакції, що додається.';
  const t = effectsText(effectsView(await checkAmendmentEffects({ text, client, index, links: { table: [] }, dicts: { types: new Map(), organs: new Map() } })));
  assert.doesNotMatch(t, /У тексті не знайдено інструкцій змін/);
  assert.match(t, /Змін, викладених окремим документом \(«в редакції, що додається», «зміни, що додаються»\): 1\. Їх сервер не застосовував.*не перевірено — звірте вручну\./);
});

test('check_amendments: зміна окремим документом — у звіті з поясненням, без запитів до порталу', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-step3a-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(DOC_TXT));
  const calls = [];
  const client = {
    peekCard: () => null,
    hasText: () => false,
    getCard: async (n) => { calls.push(n); throw new Error('запит до порталу'); },
    getText: async (n) => { calls.push(n); throw new Error('запит до порталу'); },
  };
  const v = checkAmend.reportView(await checkAmend.checkAmendments({ text: `Внести до ${ORDER}, зміни, що додаються.`, client, index, dicts: { types: new Map(), organs: new Map() } }));
  const t = checkAmend.reportText(v);
  assert.deepEqual(calls, []);
  assert.doesNotMatch(t, /У тексті не знайдено інструкцій змін/);
  assert.match(t, /Інструкцій: 1\. .*не розпізнано або не перевіряється автоматично: 1\./);
  assert.match(t, /рядок 1 — .*передайте в check_amendments і текст цього документа/);
});

// ─── check_references: розбір згадок ──────────────────────────────────────

test('«частини першої статті 3 і додатка до Закону» — елемент не випадає, додаток — «не перевірено»', () => {
  const opt = { annexes: true };
  const [a] = findReferences('Проєкт узгоджується з вимогами частини першої статті 3 і додатка до Закону України «Про вигадані пасіки».', opt).mentions;
  assert.deepEqual(a.elements, ['частини першої статті 3']);
  assert.equal(a.elementsAnnex, 'додатка');
  const [b] = findReferences('Відповідно до статті 3, додатка до Закону України «Про вигадані пасіки» облік ведуть.', opt).mentions;
  assert.deepEqual(b.elements, ['статті 3']);
  // Елемент самого додатка — як написано, «не перевірено» з причиною (а не пошук «пункту 2» у тексті постанови).
  const [c] = findReferences('Згідно з пунктом 2 додатка 1 до постанови Кабінету Міністрів України від 3 березня 2021 р. № 901 облік ведуть щороку.', opt).mentions;
  assert.deepEqual(c.elements, ['пунктом 2 додатка 1']);
  assert.match(c.elementsUncertain, /елемент додатка до акта/);
  const [d] = findReferences('Форму наведено в додатку 2 до постанови Кабінету Міністрів України від 3 березня 2021 р. № 901.', opt).mentions;
  assert.deepEqual(d.elements, []);
  assert.equal(d.elementsAnnex, 'додатку 2');
  assert.match(d.raw, /^постанови/, 'згадка без елементів — від назви акта, як і раніше');
  // Розбір змін і наслідків змін — як раніше (там «додаток … до» читає parseHeader).
  const [e] = findReferences('частини першої статті 3 і додатка до Закону України «Про вигадані пасіки»').mentions;
  assert.deepEqual(e.elements, []);
  assert.equal(e.elementsAnnex, undefined);
});

test('скорочена назва «(далі – Закон)»: «статті 3 і додатка до Закону» — стаття не випадає', () => {
  const t = 'Закон України «Про вигадані пасіки» (далі – Закон) регулює облік пасік. Проєкт узгоджується з вимогами статті 3 і додатка до Закону.';
  const al = findReferences(t, { annexes: true }).mentions.find((m) => m.aliasOf);
  assert.ok(al, 'згадку через скорочену назву знайдено');
  assert.deepEqual(al.elements, ['статті 3']);
  assert.equal(al.elementsAnnex, 'додатка');
});

test('«п. 5 § 33 Регламенту КМУ» без реквізитів — згадка Регламенту (950-2007-п) з елементом у ньому', () => {
  const opt = { regulation: true };
  for (const t of ['Відповідно до п. 5 § 33 Регламенту КМУ проєкт погоджено.', 'Відповідно до пункту 5 параграфа 33 Регламенту Кабінету Міністрів України проєкт погоджено.']) {
    const ms = findReferences(t, opt).mentions;
    assert.equal(ms.length, 1, t);
    assert.deepEqual(ms[0].codeCandidates, ['950-2007-п']);
    assert.deepEqual(ms[0].elements, ['пункту 5 параграфа 33 Регламенту']);
    assert.equal(ms[0].date, null, 'реквізитів у тексті немає — і не вигадуємо');
  }
  // З реквізитами — одна згадка, як і раніше.
  const full = findReferences('Відповідно до п. 5 § 33 Регламенту Кабінету Міністрів України, затвердженого постановою Кабінету Міністрів України від 18 липня 2007 р. № 950, проєкт погоджено.', opt).mentions;
  assert.equal(full.length, 1);
  assert.equal(full[0].num, '950');
  // Назва в лапках у реквізитах постанови — не окрема згадка.
  assert.equal(findReferences('Постанова Кабінету Міністрів України від 18 липня 2007 р. № 950 «Про затвердження Регламенту Кабінету Міністрів України».', opt).mentions.length, 1);
  // Без опції (розбір змін) — як раніше.
  assert.equal(findReferences('Відповідно до п. 5 § 33 Регламенту КМУ проєкт погоджено.').mentions.length, 0);
});

test('назва системи в лапках після прийменника — не цитата норми; цитата після «що» — цитата', () => {
  const lead = `Пунктом 4 ${ORDER},`;
  const quotes = (t) => {
    const f = findReferences(t);
    return findQuotes(f.text, f.mentions, f.lineAt).map((q) => q.inner);
  };
  assert.deepEqual(quotes(`${lead} передбачає відображення даних про кіз в «Козосистемі».`), []);
  assert.deepEqual(quotes(`${lead} передбачено подання заяв через «Вигаданий кабінет».`), []);
  assert.deepEqual(quotes(`${lead} передбачено, що «Облік кіз ведеться щороку».`), ['Облік кіз ведеться щороку']);
  assert.deepEqual(quotes(`${lead} передбачено «облік кіз у журналі».`), ['облік кіз у журналі']);
});

// ─── check_references: звіт і «Довідка» ───────────────────────────────────

const NREG = '9001-20';
const CARD = { nreg: NREG, nazva: 'Про вигадані пасіки', status: 5, orgdat: 20200115, orgnum: '9001-IX', poddat: 20250101, types: '1', org: 1, eds: [{ datred: 20250101, pidstava: '' }] };
const LAW_TEXT = ['ЗАКОН УКРАЇНИ', 'Про вигадані пасіки', 'Стаття 1. Сфера дії', '1. Цей Закон регулює пасіки.', 'Стаття 3. Облік пасік', '1. Пасіки підлягають обліку.',
  'Президент України І. ВИГАДАНИЙ', 'Додаток', 'до Закону України', '«Про вигадані пасіки»', 'ПЕРЕЛІК', 'вигаданих порід бджіл', '1. Карпатська.'].join('\r\n');
const dictOf = (txt) => new Map(txt.split(/\r?\n/).filter(Boolean).map((l) => [Number(l.split('\t')[0]), l.split('\t')[1]]));

test('звіт: «додатка: не перевірено» в колонці елемента і в «Довідці»; рядок охоплення — який текст перевірено', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-step3-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(`${DOC_TXT}\r\n901\t${NREG}\tПро вигадані пасіки\t5\t1\t1:20200115:9001-IX\t\t0\t20250101`));
  const client = {
    peekCard: () => null,
    hasText: () => false,
    getCard: async () => CARD,
    getText: async (n, ed) => ({ text: LAW_TEXT, edition: String(ed), card: CARD }),
  };
  const text = [
    'Висновок на вигаданий проєкт',
    'Проєкт узгоджується з вимогами частини першої статті 3 і додатка до Закону України від 15.01.2020 № 9001-IX «Про вигадані пасіки».',
    'Зауважень немає.',
  ].join('\n');
  const v = reportView(await checkReferences({ text, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } }));
  const t = reportText(v);
  assert.equal(v.items.length, 1);
  assert.equal(v.items[0].elements, 'частини першої статті 3: є; додатка: не перевірено (додатки в посиланнях сервер не шукає)');
  assert.equal(v.summary.elements.total, 2);
  assert.equal(v.summary.elements.unchecked, 1);
  assert.match(t, /\n• Статті й пункти: 2 — відсутніх не знайдено, але частину не перевірено/);
  assert.match(t, /\n• Передано на перевірку текст: 3 рядки, \d+ знаків — від «Висновок на вигаданий проєкт» до «Зауважень немає\.»\. Якщо це не весь текст, решту не перевірено\./);
});

test('охоплення: довгі рядки скорочено до шести слів з кожного краю', () => {
  const c = coverageOf('  Перший рядок тексту висновку на вигаданий проєкт постанови\n\n\nОстанній рядок: проєкт погоджено без зауважень і пропозицій.  ');
  assert.equal(c.lines, 4, 'порожні рядки всередині теж рахуються — як у номерах рядків');
  assert.equal(c.first, 'Перший рядок тексту висновку на вигаданий …');
  assert.equal(c.last, '… проєкт погоджено без зауважень і пропозицій.');
  assert.deepEqual(coverageOf(''), { lines: 0, chars: 0, first: '', last: '' });
});

test('звіт: «п. 5 § 33 Регламенту КМУ» — Регламент за назвою, пункт знайдено; елемент додатка — без завантаження тексту', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-step3r-'));
  const index = new IndexStore(null, { cacheDir: dir, indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251([DOC_TXT,
    `901\t${NREG}\tПро вигадані пасіки\t5\t1\t1:20200115:9001-IX\t\t0\t20250101`,
    '902\t950-2007-п\tПро затвердження Регламенту Кабінету Міністрів України\t5\t2\t2:20070718:950\t\t0\t20261208'].join('\r\n')));
  const REG = EXTRA_ACTS['950-2007-п'].card;
  const texts = [];
  const client = {
    peekCard: () => null,
    hasText: () => false,
    getCard: async (n) => (n === '950-2007-п' ? REG : CARD),
    getText: async (n, ed) => {
      texts.push(n);
      return { text: n === '950-2007-п' ? TEXT_950 : LAW_TEXT, edition: String(ed), card: n === '950-2007-п' ? REG : CARD };
    },
  };
  const text = [
    'Відповідно до п. 5 § 33 Регламенту КМУ проєкт погоджено.',
    'Перелік порід наведено в пункті 1 додатка до Закону України від 15.01.2020 № 9001-IX «Про вигадані пасіки».',
  ].join('\n');
  const v = reportView(await checkReferences({ text, client, index, dicts: { types: dictOf(TYP_TXT), organs: dictOf(ORGANS_TXT) } }));
  const reg = v.items.find((x) => x.nreg === '950-2007-п');
  assert.ok(reg, 'Регламент визначено');
  assert.equal(reg.elements, 'пункту 5 параграфа 33 Регламенту: є');
  assert.equal(reg.requisites, '—', 'реквізитів у тексті немає — і не «збігаються»');
  const law = v.items.find((x) => x.nreg === NREG);
  assert.match(law.elements, /пункті 1 додатка: не перевірено/);
  assert.deepEqual(texts, ['950-2007-п'], 'текст закону для елемента додатка не завантажували');
});
