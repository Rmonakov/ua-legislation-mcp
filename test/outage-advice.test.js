// Портал Ради не відповідає (500–504 або мовчить), а часу виклику вже немає (#299): «повторіть перевірку» не радимо — повтор дасть той самий звіт;
// усе, що є в збереженому, перевірено за ним у тому самому виклику. Портал працює, а забракло лише часу — порада лишається слово в слово.
// Без мережі: імітація порталу (test/fake-rada.js) і віртуальний годинник; акти вигадані.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { checkAmendments, reportText as amendmentsText, reportView as amendmentsView } from '../src/check-amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { checkReferences, reportText as referencesText, reportView as referencesView } from '../src/check-references.js';
import { loadConfig } from '../src/config.js';
import { safeName } from '../src/format.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { RadaClient } from '../src/rada-client.js';
import { startFakeRada } from './fake-rada.js';
import { stampFiles, startClock, stopClock } from './clock.js';
import { ACT } from './four-tools.js';

const PACE = 6000;
const BUDGET = 40000;
const ED = '20250101';
const NEXT_ED = '20270601'; // майбутня редакція
const NEW_ED = '20270101'; // набрала чинності вчора
const OLD_ED = '20230101'; // попередня редакція
const ORDER = '910-2020-п';
const ORDER_REF = 'Порядку ведення вигаданого реєстру, затвердженого постановою Кабінету Міністрів України від 1 лютого 2020 р. № 10';
const cardOf = (nreg) => `/laws/card/${nreg}.json`;
const textPath = (nreg, ed = ED) => `/laws/show/${nreg}/ed${ed}.txt`;

/** Вигадана постанова № k, яка посилається на пункт 3 того самого Порядку. */
const other = (k) => `${900 + k}-2021-п`;
const otherText = (k) => ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', `від 5 березня 2021 р. № ${k}`, `Вигадане питання ${k}`, `1. Записи вносять відповідно до пункту 3 ${ORDER_REF}.`, '2. Записи зберігають рік.'].join('\n');
const MANY = [21, 22, 23, 24, 25, 26];
const RENEWED = 27; // постанова, чинна редакція якої — NEW_ED
const CHANGING = 28; // постанова, у якої є й попередня редакція, і майбутня
const OLD_QUOTE = "Записи про зміну адреси зберігають п'ять років від дня внесення";
const card = (nreg, title, orgdat, orgnum, eds = [ED]) => ({ nreg, nazva: title, status: 5, orgdat, orgnum, poddat: Number(eds.filter((d) => d !== NEXT_ED).at(-1)), types: '2', org: 2, eds: eds.map((d) => ({ datred: Number(d) })) });
const ACTS = {
  [ORDER]: { card: { ...card(ORDER, 'Про затвердження Порядку ведення вигаданого реєстру', 20200201, '10'), types: '2|25' }, texts: { [ED]: ACT, [NEXT_ED]: ACT.replace('щодня', 'щотижня') } },
  ...Object.fromEntries(MANY.map((k) => [other(k), { card: card(other(k), `Вигадане питання ${k}`, 20210305, String(k)), texts: { [ED]: otherText(k) } }])),
  [other(RENEWED)]: { card: card(other(RENEWED), `Вигадане питання ${RENEWED}`, 20210305, String(RENEWED), [ED, NEW_ED]), texts: { [ED]: otherText(RENEWED), [NEW_ED]: otherText(RENEWED) } },
  [other(CHANGING)]: {
    card: card(other(CHANGING), `Вигадане питання ${CHANGING}`, 20210305, String(CHANGING), [OLD_ED, ED, NEXT_ED]),
    texts: { [OLD_ED]: otherText(CHANGING).replace('Записи зберігають рік', OLD_QUOTE), [ED]: otherText(CHANGING), [NEXT_ED]: otherText(CHANGING) },
  },
};
const DOCS = Object.keys(ACTS).map((nreg, i) => `${i + 1}\t${nreg}\t${ACTS[nreg].card.nazva}\t5\t${ACTS[nreg].card.types}\t2:${ACTS[nreg].card.orgdat}:${ACTS[nreg].card.orgnum}\t\t1\t${ACTS[nreg].card.poddat}`).join('\r\n');

let fake;
let tmp;
before(async () => {
  stopClock('2027-01-02T12:00:00+02:00');
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-outage-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  startClock();
});
beforeEach(() => {
  Object.assign(fake.state, { fail: {}, down: 0, docTxt: DOCS, acts: ACTS, linksCsv: 'from,to,typ,vid\n' });
  fake.requests.length = 0;
});

const paths = () => fake.requests.map((r) => r.path);

/**
 * Сервер, який уже працював: saved — акти, картку й текст яких збережено (картки застаріли — усі, крім fresh); cards — акти, від яких є лише свіжа картка;
 * bare — ті із saved, від яких лишилася тільки картка; changed — картка показує, що чинну редакцію № 27 відтоді змінено; next — у № 27 є й майбутня редакція; linked — номери постанов, що посилаються на Порядок за links.csv; future — у Порядку є майбутня редакція. Годинник віртуальний: пауза його
 * пересуває, а збій порталу триває cost мс.
 */
async function world({ saved = [], fresh = [], cards = [], linked = [], bare = [], future = false, changed = false, next = false, cost = 0, budgetMs = BUDGET } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
  const ids = Object.keys(ACTS);
  fake.state.linksCsv = ['from,to,typ,vid', ...linked.map((k) => `${ids.indexOf(other(k)) + 1},1,p,6`)].join('\n');
  fake.state.acts = future ? { ...ACTS, [ORDER]: { ...ACTS[ORDER], card: { ...ACTS[ORDER].card, eds: [{ datred: Number(ED) }, { datred: Number(NEXT_ED), pidstava: '1-2027-п' }] } } } : ACTS;
  if (next) fake.state.acts = { ...fake.state.acts, [other(RENEWED)]: { ...ACTS[other(RENEWED)], card: { ...ACTS[other(RENEWED)].card, eds: [ED, NEW_ED, NEXT_ED].map((d) => ({ datred: Number(d) })) } } };
  const client = new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir }));
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  assert.equal(await index.ensure(), 'ready');
  assert.equal(await links.ensure(), 'ready');
  const dicts = await client.getDicts();
  for (const nreg of saved) await client.getText(nreg);
  for (const nreg of cards) await client.getCard(nreg);
  stampFiles(dir);
  for (const nreg of bare) fs.rmSync(path.join(dir, 'texts', `${safeName(nreg)}@${ED}.txt`));
  // Чинну редакцію збережено ще до того, як вона набрала чинності: відтоді її текст міг змінитися.
  if (saved.includes(other(RENEWED))) {
    const meta = path.join(dir, 'texts', `${safeName(other(RENEWED))}@${NEW_ED}.txt.meta.json`);
    fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, 'utf8')), ...(changed && { own: 'інша підстава' }), savedAt: '2026-12-30T10:00:00.000Z' }));
  }
  const old = new Date(Date.now() - 2 * 864e5);
  for (const nreg of saved) if (!fresh.includes(nreg)) fs.utimesSync(path.join(dir, 'cards', `${safeName(nreg)}.json`), old, old);
  const clock = { t: 0 };
  let last = -PACE;
  client._waitTurn = async () => {
    clock.t = Math.max(clock.t, last + PACE);
    last = clock.t;
  };
  client.estimateWaitMs = (n = 1) => (n <= 0 ? 0 : Math.max(0, last + PACE - clock.t) + (n - 1) * PACE);
  const real = client._fetch.bind(client);
  client._fetch = async (...a) => {
    try {
      return await real(...a);
    } catch (err) {
      if (err.status !== 404) clock.t += cost;
      throw err;
    }
  };
  fake.requests.length = 0;
  return { client, index, links, linksState: 'ready', dicts, budgetMs, now: () => clock.t, clock };
}

const TOOLS = {
  check_project: async (p) => { const view = projectView(await checkProject(p)); return { view, text: projectText(view) }; },
  check_amendments: async (p) => { const view = amendmentsView(await checkAmendments(p)); return { view, text: amendmentsText(view) }; },
  check_references: async (p) => { const view = referencesView(await checkReferences(p)); return { view, text: referencesText(view) }; },
  check_amendment_effects: async (p) => { const res = await checkAmendmentEffects(p); const view = effectsView(res); return { view, text: effectsText(view, res) }; },
  make_comparison_table: async (p) => { const view = tableReportView(await makeComparisonTable(p)); return { view, text: tableReportText(view) }; },
};

/**
 * Порада повторити зараз. «Пізніше» — не вона. «Не перевірено в цьому виклику» — теж вона: навички кажуть після цих слів викликати ще раз. Про перелік
 * зв'язків і «Викличте ще раз» з іншої причини тут мови немає.
 */
const NOW = /ще раз|продовжиться|[Пп]овторіть (?:перевірку|виклик|запит)(?! пізніше)|[ву] цьому виклику|цього виклику|не більше одного документа/u;
/** Усі рядки даних відповіді: асистент може бачити лише їх. */
const strings = (x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(strings) : []);
function noRetryNow({ view, text }) {
  assert.doesNotMatch(text, NOW, text);
  for (const s of strings(view)) assert.doesNotMatch(s, NOW, text);
}

const change = (nregRef, n = 1) => `${n}. Внести до ${nregRef} такі зміни:`;
const PROJECT = [change(ORDER_REF), '1) пункт 3 виключити.'].join('\n');
const byNumber = (k) => `постанови Кабінету Міністрів України від 5 березня 2021 р. № ${k} «Вигадане питання ${k}»`;
/** Зміни до кількох постанов: кожна — свій акт. */
const changesTo = (ks) => ks.map((k, i) => `${i + 1}. Внести до ${byNumber(k)} такі зміни:\n1) пункт 2 виключити.`).join('\n');
const mentions = (ks) => ks.map((k) => `Відповідно до пункту 1 ${byNumber(k)} ведуть записи.`).join('\n');

const PIN = (k) => `Відповідно до пункту 1 ${byNumber(k)} ведуть записи.`;
const statuses = (rep) => Object.fromEntries([...rep.acts.values()].map((a) => [a.nreg, a.skipped ?? a.error ?? (a.summary.copy ? 'зі збереженого' : 'із порталу')]));

test('збій на тексті, а не на картці: решту актів перевірено за збереженим у тому самому виклику', async () => {
  // Порядок свіжий, не отримано лише тексту його майбутньої редакції — і на це пішов увесь час.
  const w = await world({ saved: [ORDER, other(21), other(22), other(23)], fresh: [ORDER], linked: [21, 22], future: true, cost: 60000 });
  fake.state.fail[textPath(ORDER, NEXT_ED)] = [504];
  const res = await checkProject({ ...w, text: `${PROJECT}\n${PIN(23)}` });
  assert.deepEqual(statuses(res.refs), { [ORDER]: 'із порталу', [other(23)]: 'зі збереженого' });
  const { linked } = res.eff.acts[0];
  assert.deepEqual([linked.skipped, linked.reviewed.map((x) => x.nreg).sort()], [0, [other(21), other(22)]]);
  assert.deepEqual(paths(), [textPath(ORDER, NEXT_ED)]);
});

test('картка свіжа, а збережений текст міг змінитися: портал не відповідає — акт перевірено за цим текстом, з позначкою', async () => {
  const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], cost: 60000 });
  fake.state.down = 504;
  const text = [21, RENEWED].map(PIN).join('\n');
  const rep = await checkReferences({ ...w, text });
  const a = rep.acts.get(other(RENEWED));
  assert.deepEqual([a.skipped, a.error, a.rows[0].elements[0].found], [undefined, undefined, true]);
  assert.match(a.summary.copy.text.reason, /504/u);
  assert.deepEqual(paths(), [cardOf(other(21))]);
});

// 21 — портал відповів; 22 потребує двох запитів, і на них часу немає; 23 — одного, і на ньому портал перестав відповідати.
const SHORT = { budgetMs: 8000, cost: 60000 };
for (const [tool, run] of Object.entries({
  check_amendments: (w) => checkAmendments({ ...w, text: changesTo([21, 22, 23, 24]) }),
  check_references: (w) => checkReferences({ ...w, text: mentions([21, 22, 23, 24]) }),
})) {
  test(`${tool}: акт, на який не вистачило часу ще до збою, узято зі збереженого`, async () => {
    const w = await world({ ...SHORT, saved: [other(22)], cards: [other(21), other(23)] });
    fake.state.fail[textPath(other(23))] = [504];
    const s = statuses(await run(w));
    assert.deepEqual([s[other(21)], s[other(22)], s[other(24)]], ['із порталу', 'зі збереженого', 'time']);
    assert.match(s[other(23)], /504/u);
    assert.deepEqual(paths(), [textPath(other(21)), textPath(other(23))], 'запитів не більше, ніж було');
  });
}

test('check_amendment_effects: пов\'язаний акт, на який не вистачило часу ще до збою, переглянуто за збереженим', async () => {
  const w = await world({ ...SHORT, saved: [ORDER, other(25)], fresh: [ORDER], cards: [other(26), other(24)], linked: [23, 24, 25, 26] });
  fake.state.fail[textPath(other(24))] = [504];
  const { linked } = (await checkAmendmentEffects({ ...w, text: PROJECT })).acts[0];
  assert.deepEqual(linked.reviewed.map((x) => [x.nreg, Boolean(x.copy)]), [[other(26), false], [other(25), true]]);
  assert.deepEqual([linked.errors.map((x) => x.nreg), linked.skipped], [[other(24)], 1]);
  assert.deepEqual(paths(), [textPath(other(26)), textPath(other(24))]);
});

test('check_project: портал перестав відповідати вже на посиланнях — зміни, на які не вистачило часу, перевірено за збереженим', async () => {
  const w = await world({ ...SHORT, saved: [other(22)], cards: [other(21)] });
  fake.state.fail[cardOf(other(22))] = [504];
  const res = await checkProject({ ...w, text: changesTo([21, 22]) });
  assert.deepEqual(statuses(res.rep), { [other(21)]: 'із порталу', [other(22)]: 'зі збереженого' });
  assert.deepEqual(res.rep.results.map((x) => x.r.status), ['ok', 'ok']);
  assert.deepEqual(paths(), [textPath(other(21)), cardOf(other(22))]);
});

for (const [name, bare] of Object.entries({ 'є лише давня картка': [other(24)], 'немає нічого': [] })) {
  test(`check_project: портал замовк уже на посиланнях, а від акта, про який його не питали, ${name} — «не відповідає … пізніше», а не чужа помилка`, async () => {
    const w = await world({ ...SHORT, saved: [other(22), ...bare], bare, cards: [other(21)] });
    fake.state.fail[cardOf(other(22))] = ['timeout'];
    const res = await checkProject({ ...w, text: changesTo([21, 22, 24]) });
    const { [other(24)]: why, ...read } = statuses(res.rep);
    assert.deepEqual(read, { [other(21)]: 'із порталу', [other(22)]: 'зі збереженого' });
    assert.match(why, bare.length ? /Збереженого тексту цієї редакції на сервері немає/u : /^time$/u);
    const view = projectView(res);
    const text = projectText(view);
    noRetryNow({ view, text });
    assert.match(text, /^Перевірку не завершено: перевірено 2 з 3 актів; портал Ради зараз не відповідає, тож решту \(1\) не перевірено — повторіть перевірку пізніше, коли портал запрацює(?:\.|; не вдалося отримати: постанова № 24\.)$/mu, text);
    assert.doesNotMatch(text, /не відповів \(|IP-адрес/u);
    assert.equal(text.match(/^- \*\*Не перевірено\*\*/gmu).length, 1, text);
    assert.deepEqual(paths(), [textPath(other(21)), cardOf(other(22))]);
  });
}

test('check_project: зміну перевірено за збереженим текстом, а портал замовк ще раз на посиланнях — результат не губиться', async () => {
  const w = await world({ saved: [other(RENEWED), other(22)], fresh: [other(RENEWED)], cards: [other(21)], budgetMs: 14000 });
  fake.state.fail[textPath(other(RENEWED), NEW_ED)] = [504];
  fake.state.fail[cardOf(other(22))] = [504];
  const res = await checkProject({ ...w, text: changesTo([RENEWED, 21, 22]) });
  assert.deepEqual(res.rep.results.map((x) => x.r.status), ['ok', 'ok', 'ok'], JSON.stringify(statuses(res.rep)));
  assert.match(res.rep.acts.get(other(RENEWED)).summary.copy.text.reason, /504/u);
});

test('збережений текст за карткою вже змінено, а портал не відповідає: не обіцяємо «завтра»', async () => {
  const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], cost: 60000, changed: true });
  fake.state.down = 504;
  const text = [21, RENEWED].map(PIN).join('\n');
  const rep = await checkReferences({ ...w, text });
  const error = rep.acts.get(other(RENEWED)).error;
  assert.match(error, /застарів/u);
  assert.doesNotMatch(error, /завтра/u);
  assert.deepEqual(paths(), [cardOf(other(21))]);
});

test('check_project: акта, на який портал відповів 404, збоєм не пояснюємо', async () => {
  const w = await world({ cards: [other(21)], cost: 60000 });
  fake.state.down = 504;
  fake.state.fail[textPath(other(21))] = [404];
  const view = projectView(await checkProject({ ...w, text: changesTo([21, 23, 24]) }));
  assert.match(projectText(view), /^Перевірку не завершено: перевірено 0 з 3 актів; портал Ради зараз не відповідає, через це не перевірено: 2 — повторіть перевірку пізніше, коли портал запрацює; не вдалося отримати: /mu, projectText(view));
});

test("акт, узятий зі збереженого вже без часу, нових запитів за собою не тягне: ні про пов'язані акти, ні про інші його редакції", async () => {
  // Два запити тексту № 21 — і на Порядок часу вже немає; на один запит (текст пов'язаної № 23) його ще вистачило б.
  const setup = { saved: [ORDER], cards: [other(21), other(23)], linked: [23], budgetMs: 14000 };
  for (const tool of ['check_amendment_effects', 'check_project']) {
    fake.state.down = 0;
    const w = await world(setup);
    fake.state.down = 504;
    const r = await TOOLS[tool]({ ...w, text: `${changesTo([21])}\n${change(ORDER_REF, 2)}\n1) пункт 3 виключити.` });
    noRetryNow(r);
    assert.deepEqual(paths(), [textPath(other(21)), textPath(other(21))], tool);
  }
  // Картка № 27 свіжа, а збережений текст міг змінитися: майбутньої редакції теж не просимо.
  for (const tool of ['check_amendments', 'check_project']) {
    fake.state.down = 0;
    const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], cards: [other(21)], budgetMs: 11000, next: true });
    fake.state.down = 504;
    const r = await TOOLS[tool]({ ...w, text: changesTo([21, RENEWED]) });
    noRetryNow(r);
    assert.deepEqual(paths(), [textPath(other(21)), textPath(other(21))], tool);
  }
  // Те саме, коли портал не віддав картки, а не тексту.
  for (const tool of ['check_amendments', 'check_project']) {
    fake.state.down = 0;
    const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], budgetMs: 5000, next: true });
    fake.state.down = 504;
    const r = await TOOLS[tool]({ ...w, text: changesTo([21, RENEWED]) });
    noRetryNow(r);
    assert.deepEqual(paths(), [cardOf(other(21))], tool);
  }
});

test('check_project: свіжий текст не вдалося записати на диск, а портал замовк уже на посиланнях — перевірене лишається', async () => {
  const w = await world({ ...SHORT, saved: [other(22)], cards: [other(21)] });
  w.client._writeCached = () => false;
  fake.state.fail[cardOf(other(22))] = [504];
  const table = 'Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта\nПостанова Кабінету Міністрів України від 5 березня 2021 р. № 21 «Вигадане питання 21»\n2. Записи зберігають рік.\tПоложення виключено';
  const res = await checkProject({ ...w, text: changesTo([21, 22]), table });
  assert.deepEqual(res.rep.results.map((x) => x.r.status), ['ok', 'ok'], JSON.stringify(statuses(res.rep)));
  assert.equal(res.rep.table.blocks[0].result.matched, res.rep.table.blocks[0].result.checked);
  assert.ok(res.rep.table.blocks[0].result.checked > 0);
});

test('портал не віддав однієї картки, а далі знову віддає тексти — застарілий текст іншого акта просимо свіжий, а не беремо зі збереженого', async () => {
  for (const changed of [true, false]) {
    for (const tool of ['check_amendments', 'check_project']) {
      const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], cards: [other(23)], changed });
      fake.state.fail[cardOf(other(21))] = [504, 504];
      const r = await TOOLS[tool]({ ...w, text: changesTo([21, 23, RENEWED]) });
      assert.ok(paths().some((p) => p.startsWith(`/laws/show/${other(RENEWED)}/`)), `${tool}: ${paths().join(' ')}`);
      assert.doesNotMatch(r.text, new RegExp(`${other(RENEWED)}[^\n]*збережено`, 'u'), r.text);
    }
  }
});

test('портал не віддав картки, а час іще є — свіжого тексту іншого акта просимо один раз, як і раніше (#254); немає часу — беремо збережений', async () => {
  for (const tool of ['check_amendments', 'check_project']) {
    for (const [budgetMs, asked] of [[40000, true], [5000, false]]) {
      fake.state.down = 0;
      const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], budgetMs });
      fake.state.down = 504;
      const r = await TOOLS[tool]({ ...w, text: changesTo([21, RENEWED]) });
      noRetryNow(r);
      assert.match(r.text, /За збереженим раніше текстом перевірено актів: 1 з 2/u);
      const texts = paths().filter((p) => p.startsWith(`/laws/show/${other(RENEWED)}/`));
      assert.equal(texts.length, asked ? 1 : 0, `${tool}, межа ${budgetMs}: ${paths().join(' ')}`);
    }
  }
});

test('одна швидка помилка 500 на картці, коли часу вже немає: давнього тексту іншого акта не беремо, порада «повторіть» лишається', async () => {
  for (const tool of ['check_amendments', 'check_project']) {
    const w = await world({ saved: [other(RENEWED)], fresh: [other(RENEWED)], budgetMs: 5000 });
    fake.state.fail[cardOf(other(21))] = [500];
    const r = await TOOLS[tool]({ ...w, text: changesTo([21, RENEWED]) });
    assert.match(r.text, NOW, r.text);
    assert.doesNotMatch(r.text, /коли портал запрацює/u);
  }
});

test('check_project: на диску лише давня картка, а щойно отриманого записати не вдалося — перевірене лишається', async () => {
  const w = await world({ saved: [other(24)], bare: [other(24)], budgetMs: 20000 });
  w.client._writeCached = () => false;
  const turn = w.client._waitTurn;
  w.client._waitTurn = async () => {
    await turn();
    if (paths().includes(textPath(other(24)))) fake.state.down = 504; // текст № 24 уже віддав — і замовк на посиланнях
  };
  const res = await checkProject({ ...w, text: changesTo([24, 22, 23]) });
  assert.deepEqual(res.rep.results.map((x) => x.r.status), ['ok', 'not_checked', 'not_checked'], `${JSON.stringify(statuses(res.rep))} ${paths().join(' ')}`);
});

test('check_project: збережений текст застарів, а свіжого портал не дав — це теж «через збій»', async () => {
  for (const [saved, line] of [
    [[], /^Перевірку не завершено: перевірено 0 з 2 актів; портал Ради зараз не відповідає, тож решту \(2\) не перевірено — повторіть перевірку пізніше, коли портал запрацює; /mu],
    [[other(21)], /^Перевірку не завершено: перевірено 1 з 2 актів; портал Ради зараз не відповідає, тож решту \(1\) не перевірено — повторіть перевірку пізніше, коли портал запрацює; /mu],
  ]) {
    fake.state.down = 0;
    const w = await world({ saved: [other(RENEWED), ...saved], fresh: [other(RENEWED)], changed: true });
    fake.state.down = 504;
    const r = await TOOLS.check_project({ ...w, text: [21, RENEWED].map(PIN).join('\n') });
    noRetryNow(r);
    assert.match(r.text, line, r.text);
  }
});

/** Збій порталу: 504 приходить за хвилину, а тайм-аут — через відведені 120 с. */
const OUTAGES = { 504: [504, 60000], 'мовчить до кінця відведеного часу': ['timeout', 120000] };

for (const [name, [down, cost]] of Object.entries(OUTAGES)) {
  const SAVED = [other(21), other(22)];

  test(`${name}: check_project — причина, скільки не перевірено і «пізніше», а збережене перевірено`, async () => {
    const w = await world({ saved: [ORDER, ...SAVED], linked: [21, 22, 23, 24], cost });
    fake.state.down = down;
    const r = await TOOLS.check_project({ ...w, text: `${PROJECT}\n${mentions([25, 26])}` });
    noRetryNow(r);
    assert.match(r.text, /^Перевірку не завершено: перевірено 3 з 7 актів; портал Ради зараз не відповідає, тож решту \(4\) не перевірено — повторіть перевірку пізніше, коли портал запрацює\.$/mu, r.text);
    assert.deepEqual(r.view.effects.acts[0].linked.reviewed.map((x) => x.nreg).sort(), SAVED, r.text);
    assert.deepEqual(paths(), [cardOf(ORDER)], 'один запит: далі портал у цьому виклику не питаємо');
  });

  for (const [tool, text, said] of [
    ['check_amendments', changesTo([23, 21, 24, 25]), /Не перевірено актів: 2 \(924-2021-п, 925-2021-п\) — портал Ради зараз не відповідає\. Повторіть виклик пізніше, коли портал запрацює/u],
    ['make_comparison_table', changesTo([23, 21, 24, 25]), /Не опрацьовано актів: 2 \(924-2021-п, 925-2021-п\) — портал Ради зараз не відповідає\. Повторіть виклик пізніше, коли портал запрацює/u],
    ['check_references', mentions([23, 21, 24, 25]), /Не перевірено: 924-2021-п, 925-2021-п — портал Ради зараз не відповідає; повторіть перевірку пізніше, коли портал запрацює/u],
    ['check_amendment_effects', PROJECT, /портал Ради зараз не відповідає: 2 — повторіть виклик пізніше, коли портал запрацює/u],
  ]) {
    test(`${name}: ${tool} не радить повторити зараз — ні в підсумку, ні біля акта, ні в даних`, async () => {
      const w = await world({ saved: [ORDER, ...SAVED], linked: [21, 22, 23, 24], cost });
      fake.state.down = down;
      // Першим питають акт, якого в збереженому немає, — у check_amendment_effects першим іде сам Порядок.
      const r = await TOOLS[tool]({ ...w, text });
      noRetryNow(r);
      assert.match(r.text, said, r.text);
      assert.equal(paths().length, 1, 'запитів не більше, ніж було');
    });
  }
}

const QUOTE = `Пунктом 2 ${byNumber(CHANGING)} встановлено: «${OLD_QUOTE}».`;
/** Портал перестає відповідати (504), коли сервер уже має те, що в setup. */
const inOutage = async (tool, setup, args) => {
  fake.state.down = 0;
  const w = await world({ cost: 60000, ...setup });
  fake.state.down = 504;
  const r = await TOOLS[tool]({ ...w, ...args });
  noRetryNow(r);
  return r;
};

test('майбутню редакцію не порівняно, попередньої не переглянуто: у звітах причина, а не «повторіть»', async () => {
  const setup = { saved: [ORDER, other(CHANGING)], fresh: [ORDER, other(CHANGING)], future: true };
  const text = [PROJECT, change(byNumber(CHANGING), 2), '1) пункт 2 виключити.', QUOTE].join('\n');
  const project = await inOutage('check_project', setup, { text });
  assert.match(project.text, /^Перевірку не завершено: не всі редакції переглянуто; портал Ради зараз не відповідає — повторіть перевірку пізніше, коли портал запрацює\.$/mu);
  assert.match(project.text, /не порівняно, бо портал Ради не відповідає/u);
  assert.match(project.text, /Попередніх редакцій не переглянуто, бо портал Ради не відповідає/u);
  for (const tool of ['check_amendments', 'make_comparison_table']) {
    const r = await inOutage(tool, setup, { text });
    assert.match(r.text, /928-2021-п, 01\.06\.2027[^:]*: не перевірено: портал Ради зараз не відповідає/u, r.text);
  }
  const refs = await inOutage('check_references', setup, { text: `${PIN(21)}\n${QUOTE}` });
  assert.match(refs.text, /попередніх редакцій не перевірено: портал Ради зараз не відповідає; повторіть перевірку пізніше, коли портал запрацює/u, refs.text);
});

test('акта, якого не перевірено, стосуються ще й таблиця та цитата: і там — причина, а не «повторіть»', async () => {
  const table = `Зміст положення акта законодавства\tЗміст відповідного положення проєкту акта\nПостанова Кабінету Міністрів України від 5 березня 2021 р. № 22 «Вигадане питання 22»\n2. Записи зберігають рік.\tПоложення виключено`;
  const r = await inOutage('check_amendments', {}, { text: changesTo([21, 22]), table });
  assert.equal(r.view.table.blocks[0].error, 'не перевірено: портал Ради зараз не відповідає');
  const refs = await inOutage('check_references', {}, { text: `${PIN(21)}\n${QUOTE}` });
  assert.equal(refs.view.quotes[0].note, 'не перевірено — портал Ради зараз не відповідає');
});

/** Слова, які лишаються незмінними, коли портал працює, а забракло лише часу. */
const AGAIN = {
  check_project: ['Портал Ради віддає не більше одного документа на кілька секунд — повторіть перевірку з тим самим текстом, і вона продовжиться', 'сервер не встиг отримати. Повторіть перевірку з тим самим текстом — вона продовжиться'],
  check_amendments: ['| не перевірено в цьому виклику |', '; не перевірено в цьому виклику', 'Викличте check_amendments ще раз з тим самим текстом — уже отримане береться з кешу.'],
  check_references: ['викличте check_references ще раз з тим самим текстом', 'Викличте check_references ще раз з тим самим текстом — уже перевірене береться з кешу, і перевірка продовжиться.'],
  check_amendment_effects: ['• через ліміт часу цього виклику: ', '. Викличте check_amendment_effects ще раз з тим самим текстом: уже переглянуте береться з кешу.'],
  make_comparison_table: ['; не перевірено в цьому виклику', 'Викличте make_comparison_table ще раз з тим самим текстом — уже отримане береться з кешу.'],
};
const TEXT = { check_project: changesTo([21, 22, 23, 24]), check_amendments: changesTo([21, 22, 23, 24]), check_references: mentions([21, 22, 23, 24]), check_amendment_effects: PROJECT, make_comparison_table: changesTo([21, 22, 23, 24]) };
// Перший запит: у check_amendment_effects — про пов'язану постанову № 24 (новіші — першими), у решті — про № 21.
const first = (tool) => (tool === 'check_amendment_effects' ? 24 : 21);

// Портал працює, але на останній запит виклику одразу відповів 500, а на повтор і решту актів часу вже немає: повторний виклик допоможе.
for (const tool of ['check_project', 'check_amendments', 'check_references', 'make_comparison_table']) {
  test(`одна швидка помилка 500 наприкінці виклику: ${tool} радить повторити, як і раніше`, async () => {
    const w = await world({ cards: [21, 22, 23].map(other), budgetMs: 7000 });
    fake.state.fail[textPath(other(22))] = [500];
    const r = await TOOLS[tool]({ ...w, text: tool === 'check_references' ? mentions([21, 22, 23]) : changesTo([21, 22, 23]) });
    assert.deepEqual(paths(), [textPath(other(21)), textPath(other(22))]);
    assert.match(r.text, NOW, r.text);
    assert.doesNotMatch(r.text, /коли портал запрацює/u);
  });

  test(`одна швидка помилка 500 наприкінці виклику, а решту актів збережено: ${tool} теж радить повторити й не каже, що портал не відповідає`, async () => {
    const w = await world({ cards: [21, 22].map(other), saved: [other(23)], budgetMs: 7000 });
    fake.state.fail[textPath(other(22))] = [500];
    const r = await TOOLS[tool]({ ...w, text: tool === 'check_references' ? mentions([21, 22, 23]) : changesTo([21, 22, 23]) });
    assert.match(r.text, NOW, r.text);
    assert.doesNotMatch(r.text, /зараз не відповідає|коли портал запрацює/u);
  });
}

for (const [tool, words] of Object.entries(AGAIN)) {
  for (const [name, fail] of Object.entries({ 'портал працює, а часу забракло': [], 'портал один раз відповів помилкою, а далі працює': [504], 'портал не віддав одного акта, а далі працює': [500, 500] })) {
    test(`${name}: ${tool} радить повторити — слово в слово`, async () => {
      const w = await world({ saved: [ORDER], fresh: [ORDER], linked: [21, 22, 23, 24], budgetMs: 25000 });
      fake.state.fail[cardOf(other(first(tool)))] = [...fail];
      const r = await TOOLS[tool]({ ...w, text: TEXT[tool] });
      for (const s of words) assert.ok(r.text.includes(s), `немає «${s}»:\n${r.text}`);
      assert.doesNotMatch(r.text, /зараз не відповідає|коли портал запрацює/u);
      assert.ok(!('outage' in r.view));
      assert.ok(paths().length > fail.length, 'після помилки портал відповів');
    });
  }
}
