// Порада повторити виклик — лише коли повтор справді допоможе (задача 254, частина 2). Перелік документів чи набір зв'язків не завантажився —
// коли сервер спробує знову (він чекає пів години), а не «за хвилину»; після ліміту, квоти чи 403 наслідки змін «викличте ще раз» не радять.
// Без мережі: імітація порталу (test/fake-rada.js); час переводимо підміною Date.now.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { checkAmendments } from '../src/check-amendments.js';
import { loadConfig } from '../src/config.js';
import { IndexStore } from '../src/index-store.js';
import { LinksStore } from '../src/links.js';
import { RadaClient } from '../src/rada-client.js';
import { runWithKey } from '../src/request-context.js';
import { createMcpServer } from '../src/server.js';
import { startFakeRada } from './fake-rada.js';

const SOON = /за (?:одну |дві |кілька )?хвилин/u;
const DOCS = '/ogd/zak/laws/data/csv/doc.txt';
const LINKS = '/ogd/zak/laws/data/csv/links.csv';
const LOADING = /завантажується/;
const AGAIN = /ще раз|[Вв]икличте|[Пп]овторіть/;
const realNow = Date.now;
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-retry-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fake.state.fail = {};
  fake.requests.length = 0;
});
afterEach(() => {
  Date.now = realNow;
});

/** 28.12.2026 за Києвом (UTC+2). */
const setTime = (hm) => (Date.now = () => Date.parse(`2026-12-28T${hm.padEnd(8, ':00')}+02:00`));
const count = (p) => fake.requests.filter((r) => r.path === p).length;
const allText = (r) => r.content.map((c) => c.text).join('\n');
const mk = () => new RadaClient(loadConfig({ RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'd-')) }));

async function connect() {
  const client = mk();
  const index = new IndexStore(client, client.cfg);
  const links = new LinksStore(client, client.cfg);
  const server = createMcpServer({ client, index, links });
  const mcp = new Client({ name: 't', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  return { client, index, links, call: (name, args = {}) => mcp.callTool({ name, arguments: args }), close: () => mcp.close() };
}

/** Повідомлення порталу вставлено в дужки: крапка — одна, після дужки. */
const NEXT = /Сервер знову проситиме цей перелік не раніше 12:30 \(за Києвом\)\)\./;
const DRAFT = 'Внести до Закону України від 13.01.2011 № 2939-VI «Про доступ до публічної інформації» такі зміни:\n1) статтю 5 виключити.';

for (const [name, fail, reason] of [
  ['500', 500, /HTTP 500/],
  ['503', 503, /HTTP 503/],
  ['403', 403, /403/],
  ['немає зв’язку', 'cut', /не відповів/],
]) {
  test(`перелік документів не завантажився (${name}): search_acts, get_act_links і перевірки кажуть, коли сервер спробує знову`, async () => {
    setTime('12:00');
    const s = await connect();
    fake.state.fail = { [DOCS]: Array(3).fill(fail) };
    const asked = async () => [
      allText(await s.call('search_acts', { query: 'відсутній акт' })),
      allText(await s.call('get_act_links', { nreg: '1315-18' })),
      ...(await Promise.all(['check_references', 'check_project', 'check_amendment_effects'].map((t) => s.call(t, { text: DRAFT })))).map(allText),
    ];
    let requests = 0;
    for (const at of ['12:00', '12:10']) {
      setTime(at);
      for (const t of await asked()) {
        assert.match(t, reason, at);
        assert.match(t, NEXT, at);
        assert.doesNotMatch(t, SOON, at);
        assert.doesNotMatch(t, LOADING, at);
      }
      requests ||= count(DOCS); // на 5xx клієнт сам пробує ще раз
    }
    const search = allText(await s.call('search_acts', { query: 'відсутній акт' }));
    assert.match(search, /Нічого не знайдено, але це не означає, що акта немає: повного пошуку зараз немає/);
    const links = await s.call('get_act_links', { nreg: '1315-18' });
    assert.equal(links.isError, true);
    assert.match(allText(links), /не робіть висновків/);
    assert.match(allText(links), /https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18/);
    assert.equal(count(DOCS), requests, 'до 12:30 — жодного нового запиту');
    fake.state.fail = {};
    setTime('12:30:01');
    assert.notEqual((await s.call('get_act_links', { nreg: '1315-18' })).isError, true);
    assert.equal(count(DOCS), requests + 1);
    await s.close();
  });
}

test('набір зв’язків не завантажився (503): get_act_links каже, коли сервер спробує знову', async () => {
  setTime('12:00');
  const s = await connect();
  fake.state.fail = { [LINKS]: [503, 503] };
  const r = await s.call('get_act_links', { nreg: '1315-18' });
  assert.equal(r.isError, true);
  assert.match(allText(r), /HTTP 503/);
  assert.match(allText(r), NEXT);
  assert.doesNotMatch(allText(r), SOON);
  await s.close();
});

test('переліки не завантажилися через добовий ліміт: без «за хвилину»; ліміт оновиться завтра, тож години не називаємо', async () => {
  setTime('12:00');
  const s = await connect();
  s.client.cfg.dailyRequestLimit = 0;
  const t = allText(await s.call('get_act_links', { nreg: '1315-18' }));
  assert.match(t, /добового ліміту запитів \(0\)\. Ліміт оновиться завтра/);
  assert.doesNotMatch(t, SOON);
  assert.doesNotMatch(t, /не раніше/);
  await s.close();
});

test('завантаження справді триває: порада «за хвилину» лишається', async () => {
  const s = await connect();
  s.index.ensure = async () => 'building';
  const search = allText(await s.call('search_acts', { query: 'відсутній акт' }));
  assert.match(search, /ще завантажується/);
  assert.match(search, /Спробуйте ще раз за хвилину/);
  assert.match(allText(await s.call('get_act_links', { nreg: '1315-18' })), /завантажується[^\n]*за хвилину/);
  s.links.ensure = async () => 'building';
  assert.match(allText(await s.call('get_act_links', { nreg: '1315-18' })), /links\.csv ще завантажується[^\n]*за хвилину/);
  await s.close();
});

// ─── check_amendment_effects ───────────────────────────────────────────────

const TWO_LAWS = [
  'ЗМІНИ, що вносяться до деяких законів України',
  '1. У Законі України від 05.06.2014 № 1315-VII «Про стандартизацію»:',
  '1) частину другу статті 23 виключити.',
  '2. У Законі України від 13.01.2011 № 2939-VI «Про доступ до публічної інформації»:',
  '1) статтю 5 виключити;',
  '2) статтю 6 виключити.',
].join('\n');

for (const [name, reason, prepare] of [
  ['добовий ліміт', 'Досягнуто добового ліміту запитів (N)', (c) => (c.cfg.dailyRequestLimit = c.usage.requests + 1)],
  ['квота ключа', 'Вичерпано вашу добову квоту звернень до порталу Ради (1)', (c) => (c.quotaFor = () => 1)],
  ['403', 'Портал повернув 403 (доступ заборонено)', () => (fake.state.fail = { '/laws/show/1315-18/ed20250828.txt': [403] })],
]) {
  test(`check_amendment_effects, змінюваний акт не прочитано (${name}): причина є, а поради викликати ще раз немає`, async () => {
    const client = mk();
    const index = new IndexStore(client, client.cfg);
    const links = new LinksStore(client, client.cfg);
    await index.ensure();
    await links.ensure();
    prepare(client);
    const go = (extra) => runWithKey('k1', () => checkAmendmentEffects({ text: TWO_LAWS, client, index, links, ...extra }));
    const res = await go();
    const v = effectsView(res);
    const t = effectsText(v, { stopKind: res.stopKind });
    assert.doesNotMatch(t, AGAIN, t);
    assert.doesNotMatch(t, /в цьому виклику/, t);
    assert.ok(t.includes(`• Змінюваний акт 2939-17 — не вдалося перевірити (${reason.replace('N', client.cfg.dailyRequestLimit)}); його наслідки не перевірено.`), t);
    assert.ok(v.acts.every((a) => a.notChecked?.startsWith('error: ')), JSON.stringify(v.acts.map((a) => a.notChecked)));
  });
}

test('check_amendment_effects: на акт не вистачило часу — порада викликати ще раз лишається', async () => {
  const client = mk();
  const index = new IndexStore(client, client.cfg);
  await index.ensure();
  client.estimateWaitMs = (n) => n * 1000;
  const res = await checkAmendmentEffects({ text: TWO_LAWS, client, index, budgetMs: 1500, now: () => 0 });
  assert.match(effectsText(effectsView(res), { stopKind: res.stopKind }), /• Змінюваний акт 2939-17 — не перевірено в цьому виклику — викличте ще раз з тим самим текстом/);
});

test('добовий ліміт обсягу: пошук і зв’язки кажуть, що він оновиться завтра, а години не вигадують', async () => {
  setTime('12:00');
  const s = await connect();
  s.client.cfg.dailyByteLimit = 0;
  for (const [tool, args] of [['search_acts', { query: 'відсутній акт' }], ['get_act_links', { nreg: '1315-18' }]]) {
    const text = allText(await s.call(tool, args));
    assert.match(text, /добового ліміту обсягу/, tool);
    assert.match(text, /оновиться завтра/, tool);
    assert.doesNotMatch(text, /не раніше \d/, tool);
    assert.doesNotMatch(text, SOON, tool);
  }
  await s.close();
});

test('портал відмовив (403) ще на змінюваних актах, а час вийшов: пов’язаних не просимо й повторити виклик не радимо', async () => {
  const s = await connect();
  await s.index.ensure();
  await s.links.ensure();
  await s.client.getText('1315-18', '20250828');
  fake.requests.length = 0;
  fake.state.fail = { '/laws/card/2939-17.json': [403] };
  const res = await checkAmendmentEffects({
    text: `${DRAFT}\nВнести до Закону України «Про стандартизацію» такі зміни:\n1) статтю 2 виключити.`,
    client: s.client, index: s.index, links: s.links, budgetMs: -1,
  });
  const text = effectsText(effectsView(res), res);
  assert.match(text, /Перегляд зупинено: Портал повернув 403/);
  assert.doesNotMatch(text, /[Вв]икличте (?:check_amendment_effects )?ще раз/);
  assert.deepEqual(fake.requests.map((r) => r.path).filter((p) => p.startsWith('/laws/')), ['/laws/card/2939-17.json']);
  await s.close();
});

test('на один змінюваний акт забракло часу, а на пов’язаних портал відмовив (403): повторити виклик не радимо', async () => {
  const s = await connect();
  await s.index.ensure();
  await s.links.ensure();
  await s.client.getText('1315-18', '20250828');
  fake.state.fail = { '/laws/card/2939-17.json': [403] };


  const rep = await checkAmendments({ text: 'Внести до Закону України «Про стандартизацію» такі зміни:\n1) частину другу статті 23 виключити.', client: s.client, index: s.index });
  const other = { doc: { title: 'Про публічні закупівлі' }, nreg: '922-19', list: [], skipped: 'time' };
  rep.acts.set('922-19', other);
  const res = await checkAmendmentEffects({ text: '', rep, client: s.client, index: s.index, links: s.links });

  const text = effectsText(effectsView(res), res);
  assert.match(text, /Перегляд зупинено: Портал повернув 403/);
  assert.match(text.split('\n').find((l) => /Змінюваний акт 922-19/.test(l)) || '', /не вистачило часу/);
  assert.doesNotMatch(text, /ще раз/);
  await s.close();
});
