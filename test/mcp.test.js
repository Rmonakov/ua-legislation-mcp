import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startFakeRada } from './fake-rada.js';
import { startHttp as startHttpServer } from './http-server.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
let fake;
let tmp;

before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-mcp-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Секрет, ключі й RADA_REQUIRE_SECRET з оточення розробника на тести не впливають.
const env = (dir) => {
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, ...rest } = process.env;
  return { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: dir };
};
const text = (r) => r.content.map((c) => c.text).join('\n');

test('stdio: інструменти, інструкції й робочі виклики', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI], env: env(fs.mkdtempSync(path.join(tmp, 's-'))) });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  try {
    assert.match(client.getInstructions() || '', /Законодавство України/);
    // Значок сервера — вбудований PNG 512×512 (data: URI), без звернень за адресою.
    const icon = client.getServerVersion()?.icons?.[0];
    assert.equal(icon?.mimeType, 'image/png');
    assert.match(icon.src, /^data:image\/png;base64,/);
    const png = Buffer.from(icon.src.split(',')[1], 'base64');
    assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47], 'PNG');
    assert.equal(png.readUInt32BE(16), 512);
    assert.equal(png.readUInt32BE(20), 512);
    assert.ok(png.length <= 10 * 1024, 'до 10 КБ — щоб той самий файл приймав ChatGPT');
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['check_act_editions', 'check_amendment_effects', 'check_amendments', 'check_project', 'check_references', 'draft_amendments', 'get_act_card', 'get_act_links', 'get_act_text', 'get_guide', 'list_recent_updates', 'make_comparison_table', 'search_acts', 'service_status']);
    const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
    assert.deepEqual(manifest.tools.map((t) => t.name).sort(), names, 'перелік інструментів у manifest.json (Claude Desktop) — той самий, що в сервера');
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
    // Інструкції сервера деякі асистенти бачать лише частково — нагадування про методику й фінальну перевірку є і в описах інструментів, з яких починають.
    for (const name of ['get_act_card', 'get_act_text']) {
      const d = tools.find((t) => t.name === name).description;
      assert.match(d, /get_guide \(vysnovok \/ perevirka\)/, name);
      assert.match(d, /наприкінці передай у check_references/, name);
    }
    // Подробиці, що з інструкцій сервера перейшли в описи інструментів.
    const desc = (name) => tools.find((t) => t.name === name).description;
    assert.match(desc('check_amendment_effects'), /це зауваження до проєкту/);
    assert.match(desc('make_comparison_table'), /«до таблиці не увійшли», людина заповнює сама/);
    assert.match(desc('draft_amendments'), /«НЕ СКЛАДЕНО» — так і скажи/);
    // Асистент, який бачить лише дані відповіді, має знати, де в них готова довідка і що її подають дослівно.
    assert.match(desc('check_references'), /«Довідка про перевірку»[^.]*summaryText[^.]*дослівно/);

    // Методика висновку — для асистентів без навичок Claude (ChatGPT): текст навички без заголовка YAML.
    const guide = text(await client.callTool({ name: 'get_guide', arguments: { topic: 'vysnovok' } }));
    assert.match(guide, /^Методика: Висновок на проєкт акта/);
    assert.ok(guide.includes('npa-ofitsiini-dzherela → get_guide(topic: "dzherela")'));
    assert.ok(guide.includes('Допоміжний інструмент; не офіційний документ і не замінює фахової перевірки.'));
    assert.match(guide, /погоджено із зауваженнями/);
    assert.doesNotMatch(guide, /^name: "npa-vysnovok"/m);
    const badGuide = await client.callTool({ name: 'get_guide', arguments: { topic: 'nope' } });
    assert.ok(badGuide.isError, 'невідома тема — помилка');

    const s = await client.callTool({ name: 'search_acts', arguments: { query: 'про стандартизацію' } });
    assert.match(text(s), /1315-18 — Про стандартизацію/);
    assert.match(text(s), /Закон \| Верховна Рада України \| від 05\.06\.2014 № 1315-VII/);
    // слово в іншій формі, ніж у назві
    assert.match(text(await client.callTool({ name: 'search_acts', arguments: { query: 'стандартизація' } })), /^Знайдено[\s\S]*1315-18 — Про стандартизацію/);
    // повного збігу немає — найближчі за частиною слів, з тим, яких слів немає
    const near = text(await client.callTool({ name: 'search_acts', arguments: { query: 'порядок тестування бджіл' } }));
    assert.match(near, /у назві якого є всі слова запиту «порядок тестування бджіл» \(як є чи в іншій формі\), не знайдено/);
    assert.match(near, /1178-2022-п — Про затвердження Порядку тестування[\s\S]*немає в назві: «бджіл»/);
    assert.match(near, /не означає, що акта немає/);
    // нічого — сказано, що перевірено і що це не доказ відсутності акта
    const none = text(await client.callTool({ name: 'search_acts', arguments: { query: 'зовсім вигадана назва' } }));
    assert.match(none, /у назвах актів нічого не знайдено/);
    // 15 документів, один із них — архівна копія давньої редакції
    assert.match(none, /Що перевірено: назви 14 документів бази «Законодавство України» \(перелік станом на \d\d\.\d\d\.\d{4}; без архівних копій давніх редакцій\)\./);
    assert.match(none, /Слова запиту шукали як є і в інших формах \(за основою слова; слова до 3 літер — лише як є\): «зовсім», «вигадана», «назва»\./);
    const noneNum = text(await client.callTool({ name: 'search_acts', arguments: { query: '9999-IX', in_force_only: true } }));
    assert.match(noneNum, /Що перевірено: назви, номери й дати \d+ чинних документів/);
    assert.doesNotMatch(noneNum, /Слова запиту/);
    assert.match(none, /Це не означає, що такого акта немає/);

    const card = await client.callTool({ name: 'get_act_card', arguments: { nreg: 'https://zakon.rada.gov.ua/laws/show/1315-18' } });
    const ct = text(card);
    assert.match(ct, /Статус: Чинний/);
    assert.match(ct, /Поточна редакція: від 28\.08\.2025, підстава № 4196-IX \(nreg 4196-20\)/);
    assert.match(ct, /Майбутні редакції \(ще не набрали чинності\): «з дня припинення чи скасування воєнного стану» \(дата не визначена\), підстава № 3153-IX \(nreg 3153-20\)/);
    assert.doesNotMatch(ct, /3000/);
    assert.doesNotMatch(ct, /Дата набрання чинності поточною редакцією/);
    assert.match(ct, /Вид: Закон/);
    // справжня картка: is_archive = 0, опублікування з довідника видань, англійська назва, законопроєкт
    assert.doesNotMatch(ct, /архівна копія/);
    assert.match(ct, /Офіційне опублікування:\n  • 03\.07\.2014 — Голос України, № 124\n/);
    assert.match(ct, /  • 01\.08\.2014 — Відомості Верховної Ради України, 2014 р\., № 31, стор\. 2405, стаття 1058/);
    assert.match(ct, /Назва англійською: On Standardization/);
    assert.match(ct, /Законопроєкт: № 4585 від 27\.03\.2014/);

    const art = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', article: '23' } });
    const at = text(art);
    assert.match(at, /Редакція від 28\.08\.2025/);
    assert.match(at, /Офіційний текст: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828/);
    assert.match(at, /Увага: є майбутні редакції — «з дня припинення чи скасування воєнного стану» \(дата не визначена\), підстава № 3153-IX \(nreg 3153-20\)\. Перевірте/);
    assert.doesNotMatch(at, /архівна копія/);
    assert.match(at, /Стаття 23\. Тестова стаття[\s\S]*добровільно/);
    assert.doesNotMatch(at, /Стаття 24/);

    const old = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', article: '23', edition: '19.04.2020' } });
    assert.match(text(old), /не поточна; поточна — від 28\.08\.2025/);
    assert.match(text(old), /обов'язково/);

    const f = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', find: 'добровільно' } });
    assert.match(text(f), /\[Стаття 23\. Тестова стаття\]/);

    const o = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', outline: true } });
    assert.match(text(o), /Зміст \(7\)/);

    const el = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', element: 'частина перша статті 23' } });
    const et = text(el);
    assert.match(et, /Офіційний текст: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828/);
    assert.match(et, /Елемент: Розділ II → Стаття 23 → частина перша\nІдентифікатор: art_23__para_1/);
    assert.match(et, /---\n1\. Національні стандарти застосовуються добровільно\.\n---\nПримітки про зміни до цього елемента:\n\{Частина перша статті 23 в редакції Закону № 4196-IX\}/);
    assert.doesNotMatch(et, /Друга частина/);
    // Майбутня редакція (умова «з дня припинення чи скасування воєнного стану») — частина перша не змінюється.
    assert.match(et, /---\nМайбутні редакції — перевірено порівнянням цього елемента:\n• «з дня припинення чи скасування воєнного стану» \(дата не визначена\), підстава № 3153-IX \(nreg 3153-20\): не змінюється\./);

    const byId = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', element: 'art_23__para_2' } });
    const bt = text(byId);
    assert.match(bt, /Елемент: Розділ II → Стаття 23 → частина друга[\s\S]*2\. Друга частина тестової статті\./);
    assert.match(
      bt,
      /підстава № 3153-IX \(nreg 3153-20\): ЗМІНЮЄТЬСЯ\.\n  Було:\n    2\. Друга частина тестової статті\.\n  Стане:\n    2\. Друга частина тестової статті в новій редакції\.\n  Повністю: get_act_text з edition=30000101 і element=art_23__para_2; офіційний текст: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed30000101/,
    );

    // Без порівняння — на вимогу; і для вже майбутньої редакції порівнювати нема з чим.
    const noFut = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', element: 'art_23__para_2', future_editions: false } });
    assert.doesNotMatch(text(noFut), /Майбутні редакції — перевірено/);
    const inFut = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', element: 'art_23__para_2', edition: '30000101' } });
    assert.match(text(inFut), /майбутня редакція[\s\S]*в новій редакції\./);
    assert.doesNotMatch(text(inFut), /Майбутні редакції — перевірено/);

    const noEl = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', element: "частина п'ята статті 23" } });
    assert.notEqual(noEl.isError, true);
    assert.match(text(noEl), /Елемент «частина п'ята статті 23» не знайдено\. У «Розділ II → Стаття 23» немає: частина п'ята\. Наявні частини: 1, 2\./);
    // Перш ніж казати «елемента немає», модель має переглянути статтю цілком: розбір структури може помилитися.
    assert.match(text(noEl), /Перш ніж стверджувати, що такого елемента немає, перегляньте цілком статтю \(article\)/);

    // Параграф «§» (вигаданий текст за будовою 950-2007-п): пункт 5 саме § 33 Регламенту, а не пункт 5 Переліку.
    const reg = (element) => client.callTool({ name: 'get_act_text', arguments: { nreg: '950-2007-п', element, future_editions: false } }).then(text);
    const p533 = await reg('пункт 5 § 33');
    assert.match(p533, /Офіційний текст: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/950-2007-п\/ed20261208/);
    assert.match(p533, /Елемент: Регламент Кабінету Міністрів України → Розділ 4 → Глава 2 → Параграф 33 → пункт 5\nІдентифікатор: att_1__subchp_33__point_5\n/);
    assert.match(p533, /---\n5\. П’ятий пункт параграфа 33, абзац перший\.\nАбзац другий пункту 5 параграфа 33\.\n---\nПримітки про зміни/);
    assert.doesNotMatch(p533, /Перелік постанов|тестова постанова/);
    const p599 = await reg('пункт 5 § 99');
    assert.match(p599, /Елемент «пункт 5 § 99» не знайдено\. У «Регламент Кабінету Міністрів України» немає: Параграф 99\. Наявні параграфи: 1, 32, 33, 37, 37¹, 38\./);
    assert.match(p599, /У тексті: пункти \(постанова\): 1, 2; Регламент Кабінету Міністрів України \(att_1\): параграфи 1–38; Перелік .* \(att_2\): пункти 1–5\./);
    assert.doesNotMatch(p599, /Ідентифікатор:|тестова постанова/);
    assert.match(await reg('пункт 5 пар. 33'), /Елемент «пункт 5 пар\. 33» не знайдено\. Не вдалося розпізнати частину посилання «пар\. 33»/);
    assert.match(await reg('§ 33 п. 5'), /Ідентифікатор: att_1__subchp_33__point_5\n/);
    // Без «§» — як раніше: «пункт 5» є лише в Переліку, і сервер каже, де знайшов; а що в Регламенті таких кілька — попереджає.
    assert.match(
      await reg('пункт 5'),
      /Елемент: Перелік постанов Кабінету Міністрів України, що втратили чинність → пункт 5\nІдентифікатор: att_2__point_5\nЗнайдено в затвердженому документі «Перелік постанов .*»\. Увага: у «Регламент Кабінету Міністрів України» таких елементів кілька/,
    );

    const sup = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', article: '23¹' } });
    assert.match(text(sup), /Стаття 23-1\. Додаткова стаття/);

    // check_references: згадки в тексті проєкту → nreg, статус, назва, елементи, посилання на редакцію.
    const projectText =
      'Відповідно до частини першої статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію», статті 99 Закону України «Про стандартизацію» ' +
      'і пункту 14 Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним, затвердженого постановою Кабінету Міністрів України від 23 квітня 2001 р. № 376.\n' +
      'Згідно з постановою Кабінету Міністрів України від 01.01.2020 № 9999 і статтею 5 цього Закону.';
    const cr = await client.callTool({ name: 'check_references', arguments: { text: projectText } });
    const crt = text(cr);
    assert.notEqual(cr.isError, true);
    assert.match(crt, /Згадок актів: 4 \(різних актів: 2; перевірено за карткою: 2\)\. Посилань на сам документ \(«цього Закону» тощо\): 1/);
    assert.match(crt, /\| 1315-18 \| Чинний \| збігаються \| збігається \| частини першої статті 23: є \| 28\.08\.2025 https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828 \|/);
    assert.match(crt, /статті 99: НЕМАЄ/);
    assert.match(crt, /\| 376-2001-п \| Чинний \| збігаються \| — \| пункту 14 Порядку: є \| 11\.10\.2025 /);
    assert.match(crt, /Нерозпізнані згадки \(перевірте вручну\):\n• рядок 2 — постановою Кабінету Міністрів України від 01\.01\.2020 № 9999/);
    assert.equal(cr.structuredContent.items.length, 3);
    assert.equal(cr.structuredContent.unresolved.length, 1);
    // Довідка про перевірку — і в даних: дослівно той самий текст, що на початку текстової відповіді, разом з «⚠» і «Не перевірено».
    const summaryEnd = crt.indexOf('\n\nПеревірка посилань на акти України');
    assert.ok(summaryEnd > 0, 'довідка — першим блоком текстової відповіді');
    const summaryData = cr.structuredContent.summaryText;
    assert.equal(summaryData, crt.slice(0, summaryEnd));
    assert.match(summaryData, /^Довідка про перевірку \(/);
    assert.match(summaryData, /\n• Передано на перевірку текст: 2 рядки, /);
    assert.match(summaryData, /\n⚠ Статті й пункти: 3 — немає в редакції: 1 \(рядки 1\)\./);
    assert.match(summaryData, /\nНе перевірено: [^\n]*нерозпізнаних згадок: 1 \(рядки 2\)[^\n]*$/);
    const crDate = await client.callTool({ name: 'check_references', arguments: { text: projectText, date: 'вчора' } });
    // Перевірки не було — немає й довідки.
    assert.match(text(crDate), /Не вдалося прочитати дату «вчора»/);
    assert.equal(crDate.structuredContent, undefined);

    // check_amendments: інструкції змін → статус у редакції, eId, посилання; майбутня редакція; нерозпізнане окремо.
    const amendText = [
      '1. У Законі України від 05.06.2014 № 1315-VII «Про стандартизацію»:',
      '1) у частині першій статті 23 слово «добровільно» замінити словами «добровільно, якщо інше не встановлено законом»;',
      '2) частину другу статті 23 викласти в такій редакції:',
      '«2. Друга частина тестової статті зі змінами.»;',
      '3) у статті 99 слова «тест» виключити;',
      '4) статтю 1 переставити.',
    ].join('\n');
    const ca = await client.callTool({ name: 'check_amendments', arguments: { text: amendText } });
    const cat = text(ca);
    assert.notEqual(ca.isError, true);
    assert.match(cat, /Інструкцій: 4\. Можна застосувати: 2; перевірте, чи це той елемент: 0; з помилками: 1; не розпізнано або не перевіряється автоматично: 1\./);
    assert.match(cat, /• 1315-18 — Про стандартизацію \(Чинний\); редакція від 28\.08\.2025: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828/);
    assert.match(cat, /\| 1 \| 2 \| 1315-18 \| частина 1 статті 23 \(art_23__para_1\) \| замінити слова \| можна застосувати \|/);
    assert.match(cat, /\| 3 \| 5 \| 1315-18 \| стаття 99 \| виключити слова \| немає такого елемента \|/);
    assert.match(cat, /Майбутні редакції зачіпають змінювані елементи:\n• № 2 — частина 2 статті 23: .*ЗМІНЮЄТЬСЯ/);
    assert.match(cat, /рядок 6 — статтю 1 переставити: вид зміни не розпізнано/);
    assert.equal(ca.structuredContent.items.length, 3);
    assert.equal(ca.structuredContent.items[0].eId, 'art_23__para_1');
    assert.match(cat, /виклич check_amendment_effects з тим самим текстом/);

    // check_amendment_effects: частина 2 статті 23 викладається наново — посилання на неї; перелік зв'язків неповний (картка — 2124).
    const ef = await client.callTool({ name: 'check_amendment_effects', arguments: { text: amendText } });
    const eft = text(ef);
    assert.notEqual(ef.isError, true);
    assert.match(eft, /^Наслідки змін для інших актів/);
    assert.match(eft, /викладаються в новій редакції — 1/);
    assert.match(eft, /перелік зв'язків неповний \(у картці акта — 2124, у відкритому наборі — 2\)/);
    assert.match(eft, /Висновку «інших посилань немає» зробити не можна/);
    assert.doesNotMatch(eft, /в усіх актах/);
    assert.equal(ef.structuredContent.acts[0].complete, false);

    // check_project: ті самі перевірки одним викликом — підсумок першим; у даних — готовий текст і повні відповіді окремих перевірок.
    const cp = await client.callTool({ name: 'check_project', arguments: { text: amendText } });
    const cpt = text(cp);
    assert.notEqual(cp.isError, true);
    assert.match(cpt, /^\*\*Перевірка проєкту: виправити — 1, перевірити самостійно — 3, без зауважень — 1 зміна з 4\*\*\n/);
    assert.match(cpt, /\| 1 \| підпункт 3, рядок 5 \(стаття 99 — виключити слова\) \| Статті 99 в чинному Законі немає: /);
    assert.match(cpt, /### Перевірити самостійно — сервер цього не зміг[\s\S]*Підпункт 4, рядок 6[\s\S]*Висновку «ніхто не посилається» робити не можна/);
    assert.equal(cp.structuredContent.reportText, cpt);
    assert.deepEqual(cp.structuredContent.amendments, ca.structuredContent);
    assert.deepEqual(cp.structuredContent.effects, ef.structuredContent);
    assert.equal(cp.structuredContent.counts.total, 4);
    assert.match(text(await client.callTool({ name: 'check_project', arguments: { text: amendText, date: 'вчора' } })), /Не вдалося прочитати дату «вчора»/);
    assert.match(text(await client.callTool({ name: 'check_project', arguments: { text: 'а'.repeat(150_000), table: 'б'.repeat(60_000) } })), /задовгі: 210000 символів/);
    // Опис: що подати людині без змін і що робити, коли перевірку не завершено.
    assert.match(desc('check_project'), /подай людині без змін/);
    assert.match(desc('check_project'), /виклич інструмент ще раз з тим самим текстом/);

    // make_comparison_table: порівняльна таблиця з офіційного тексту й тих самих змін; незастосоване — не вигадано.
    const mt = await client.callTool({ name: 'make_comparison_table', arguments: { text: amendText } });
    const mtt = text(mt);
    assert.notEqual(mt.isError, true);
    assert.match(mtt, /^ПОРІВНЯЛЬНА ТАБЛИЦЯ\nдо проєкту акта\n\n\| Зміст положення акта законодавства \| Зміст відповідного положення проєкту акта \|/);
    assert.match(mtt, /\| \*\*Закон України «Про стандартизацію»\*\* \| \|\n\| Стаття 23\. Тестова стаття<br>1\. Національні стандарти застосовуються добровільно\.<br>/);
    assert.match(mtt, /застосовуються добровільно, \*\*якщо інше не встановлено законом\*\*\.<br>2\. Друга частина тестової статті \*\*зі змінами\*\*\. \|/);
    assert.match(mtt, /\| \[У чинній редакції не знайдено: стаття 99\] \| \*\*\[Не складено автоматично: зміна № 3 — немає такого елемента/);
    assert.match(mtt, /• 1315-18 — Про стандартизацію \(Чинний\); редакція від 28\.08\.2025: https:\/\/zakon\.rada\.gov\.ua\/laws\/show\/1315-18\/ed20250828/);
    assert.match(mtt, /До таблиці не увійшли .*:\n• рядок 6 — статтю 1 переставити: вид зміни не розпізнано/);
    // Майбутня редакція змінює частину 2 статті 23 — попередження.
    assert.match(mtt, /Увага: майбутні редакції змінюють положення з цієї таблиці:\n• 1315-18: .* — змінюються положень: 1\./);
    assert.equal(mt.structuredContent.blocks[0].rows.length, 2);
    assert.equal(mt.structuredContent.applied, 2);
    // Дата набрання чинності — як у check_amendments; нечитана дата і задовгий текст — пояснення без звернень до порталу.
    const mtd = await client.callTool({ name: 'make_comparison_table', arguments: { text: amendText, date: '01.09.2025' } });
    assert.match(text(mtd), /редакції, чинні на 01\.09\.2025/);
    assert.match(text(await client.callTool({ name: 'make_comparison_table', arguments: { text: amendText, date: 'вчора' } })), /Не вдалося прочитати дату «вчора»/);
    assert.match(text(await client.callTool({ name: 'make_comparison_table', arguments: { text: 'а'.repeat(200001) } })), /Текст змін задовгий: 200001 символів/);

    // draft_amendments: текст змін з нової редакції частини; перевірено тим самим розбором; таблиця й майбутні редакції.
    const da = await client.callTool({
      name: 'draft_amendments',
      arguments: { nreg: '1315-18', changes: [{ element: 'частина перша статті 23', text: '1. Національні стандарти застосовуються добровільно, якщо інше не встановлено законом.' }] },
    });
    const dat = text(da);
    assert.notEqual(da.isError, true);
    assert.match(dat, /ТЕКСТ ЗМІН\n\nВнести до Закону України «Про стандартизацію» таку зміну:\nчастину першу статті 23 доповнити словами «, якщо інше не встановлено законом»\./);
    assert.match(dat, /частина перша — зміни слів: результат збігається з наданою редакцією/);
    assert.match(dat, /<br>1\. Національні стандарти застосовуються добровільно, \*\*якщо інше не встановлено законом\*\*\.<br>… \|/);
    assert.equal(da.structuredContent.items[0].verified, true);
    assert.match(text(await client.callTool({ name: 'draft_amendments', arguments: { nreg: '1315-18', changes: [{ element: 'стаття 23', text: 'x' }], date: 'вчора' } })), /Не вдалося прочитати дату «вчора»/);

    // check_amendments з таблицею (текст із Word: клітинки через табуляцію).
    const tbl = [
      'Закон України «Про стандартизацію»',
      '1. Національні стандарти застосовуються добровільно.\t1. Національні стандарти застосовуються добровільно, якщо інше не встановлено законом.',
      '2. Друга частина тестової статті.\t2. Друга частина тестової статті зі змінами.',
      '1. Тестова сфера дії закону.\t1. Тестова сфера дії закону.',
    ].join('\n');
    const cTab = await client.callTool({ name: 'check_amendments', arguments: { text: amendText, table: tbl } });
    const ctt = text(cTab);
    assert.match(ctt, /Порівняльна таблиця — звірка з офіційним текстом:\n• Закон України «Про стандартизацію» \(1315-18, редакція від 28\.08\.2025/);
    // Права колонка рядка 4 відрізняється від незміненого абзацу, а дві зміни з проєкту не застосовано — рахуємо окремо.
    assert.match(ctt, /Абзаців звірено: 6; збігаються: 4; розбіжностей: 1\.\n {2}Ще 1 абз\. нової редакції з таблиці стосуються змін, які сервер не застосував/);
    assert.match(ctt, /рядок таблиці 4 \(«Зміст положення акта законодавства»\): не збігається з офіційним текстом\.\n {4}У таблиці: .*\[дії закону\.\]/);
    assert.equal(cTab.structuredContent.table.blocks[0].matched, 4);
    assert.match(text(crDate), /Не вдалося прочитати дату «вчора»/);

    const pg = await client.callTool({ name: 'get_act_text', arguments: { nreg: '1315-18', max_chars: 1000 } });
    assert.match(text(pg), /ЗАКОН УКРАЇНИ/);

    const chk = await client.callTool({ name: 'check_act_editions', arguments: { acts: [{ nreg: '1315-18', edition: '20200419' }, { nreg: '254к/96-вр', edition: '20200101' }] } });
    const kt = text(chk);
    assert.match(kt, /змінилось: 1/);
    assert.match(kt, /ЗМІНИЛОСЬ: у документі редакція від 19\.04\.2020, поточна — від 28\.08\.2025/);
    assert.match(kt, /Конституція України[\s\S]*= поточна/);
    assert.match(kt, /Майбутні редакції: «з дня припинення чи скасування воєнного стану» \(дата не визначена\), підстава № 3153-IX/);

    const upd = await client.callTool({ name: 'list_recent_updates', arguments: { nregs: ['1315-18'] } });
    assert.match(text(upd), /Про стандартизацію — Верховна Рада України; Закон від 05\.06\.2014 № 1315-VII\n   nreg 1315-18 \| Чинний \| редакція від 28\.08\.2025/);
    assert.match(text(upd), /збігів: 1/);

    // #197: абзац після підпунктів «а) …» — «восьмий» разом із ними (офіційний текст Положення, пункт 5).
    const eighth = text(await client.callTool({ name: 'get_act_text', arguments: { nreg: '731-92-п', element: 'абзац восьмий пункту 5 Положення' } }));
    assert.match(eighth, /---\n(?!\p{L}\d?\))[^\n]+\n---/u);
    assert.match(eighth, /рахувати абзаци разом із рядками пунктів .* а без них абзаців тут 2\. Перевірте, чи це той абзац/);

    const bad = await client.callTool({ name: 'get_act_card', arguments: { nreg: 'no-such' } });
    assert.equal(bad.isError, true);
    assert.match(text(bad), /не знайдено/);

    const st = await client.callTool({ name: 'service_status', arguments: {} });
    assert.match(text(st), /Запитів сьогодні: \d+/);
  } finally {
    await client.close();
  }
});

test('get_act_text: межі затверджених документів — гриф «ЗАТВЕРДЖЕНЕ», зразки грифа в пунктах, підписи find (#183)', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI], env: env(fs.mkdtempSync(path.join(tmp, 'b-'))) });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  try {
    const p12 = text(await client.callTool({ name: 'get_act_text', arguments: { nreg: '731-92-п', element: 'абзац четвертий пункту 12 Положення про державну реєстрацію нормативно-правових актів міністерств, інших органів виконавчої влади' } }));
    assert.match(p12, /Елемент: Положення про державну реєстрацію нормативно-правових актів міністерств, інших органів виконавчої влади → пункт 12 → абзац четвертий\n/);
    assert.match(p12, /---\nУ разі подання нормативно-правового акта в електронній формі/);
    const p2 = text(await client.callTool({ name: 'get_act_text', arguments: { nreg: '731-92-п', element: 'пункт 2 постанови' } }));
    assert.match(p2, /Елемент: Постанова → пункт 2\n/);

    const f = text(await client.callTool({ name: 'get_act_text', arguments: { nreg: '55-2018-п', find: 'Проект акта, супровідні матеріали' } }));
    assert.match(f, /• \[Типова інструкція з документування управлінської інформації в електронній формі[^\]]*\] \(рядок 107\)/);
    assert.doesNotMatch(f, /\[Додаток/);
    // Елемента немає — переліки поруч не суперечать: пункти Інструкції в розділах є і в «Наявні пункти», і в «У тексті».
    const none = text(await client.callTool({ name: 'get_act_text', arguments: { nreg: '55-2018-п', element: 'пункт 300 Типової інструкції з документування управлінської інформації в електронній формі' } }));
    assert.match(none, /Наявні пункти: 1, 77, 78/);
    assert.match(none, /\(att_1\): пункти 1–217/);
    assert.doesNotMatch(none, /\(att_1\): пункти немає/);
  } finally {
    await client.close();
  }
});

async function startHttp(dir, extraArgs = [], extraEnv = {}) {
  return startHttpServer({ args: extraArgs, env: { ...env(dir), ...extraEnv }, stdout: 'ignore' });
}

test('HTTP: з --port 0 сервер повідомляє справжній порт', async () => {
  const { port, stop, out } = await startHttp(fs.mkdtempSync(path.join(tmp, 'h-')));
  try {
    const mcpPort = Number(out.stderr.match(/MCP: http:\/\/127\.0\.0\.1:(\d+)\/mcp/)?.[1]);
    const healthPort = Number(out.stderr.match(/Стан: http:\/\/127\.0\.0\.1:(\d+)\/health/)?.[1]);
    assert.ok(mcpPort > 0, `у рядку MCP немає справжнього порту: ${out.stderr}`);
    assert.equal(mcpPort, healthPort, 'порт у рядках MCP і «Стан:» однаковий');
    assert.equal(port, healthPort);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
  } finally {
    await stop();
  }
});

test('запуск сервера (stdio і HTTP) і --check не оновлюють збережених текстів: лише коли до них звернуться (задача 254)', async () => {
  /** Кеш давнішої версії: текст редакції, пізнішої за 24.11.2026, без дати збереження. */
  const cache = (prefix) => {
    const dir = fs.mkdtempSync(path.join(tmp, prefix));
    fs.mkdirSync(path.join(dir, 'texts'));
    fs.writeFileSync(path.join(dir, 'texts', '1315-18@20261201.txt'), 'Збережений текст');
    return dir;
  };
  const texts = () => fake.requests.filter((r) => r.path.startsWith('/laws/show/')).length;
  const before = texts();
  const [s, h, c] = ['s-', 'h-', 'c-'].map(cache);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: env(s) }));
  await client.close();
  await (await startHttp(h, ['--secret', 's3cr3t'])).stop();
  await new Promise((resolve) => spawn(process.execPath, [CLI, '--check'], { env: env(c), stdio: 'ignore' }).on('exit', resolve));
  assert.equal(texts(), before);
  for (const dir of [s, h, c]) assert.deepEqual(fs.readdirSync(path.join(dir, 'texts')), ['1315-18@20261201.txt']);
});

test('HTTP: секрет не друкується в журналі запуску', async () => {
  const { stop, out } = await startHttp(fs.mkdtempSync(path.join(tmp, 'h-')), ['--secret', 'top-s3cr3t-value']);
  try {
    assert.doesNotMatch(out.stderr, /top-s3cr3t-value/);
    assert.match(out.stderr, /MCP: http:\/\/127\.0\.0\.1:\d+\/mcp\/<секрет>/);
    assert.match(out.stderr, /Секрет — значення --secret; у журнал не виводиться/);
  } finally {
    await stop();
  }
  const r = await startHttp(fs.mkdtempSync(path.join(tmp, 'h-')), [], { RADA_MCP_SECRET: 'env-s3cr3t-value', RADA_DEBUG: '1' });
  try {
    const ok = await fetch(`http://127.0.0.1:${r.port}/mcp/env-s3cr3t-value`);
    assert.equal(ok.status, 405, 'секретний шлях працює');
    const wrong = await fetch(`http://127.0.0.1:${r.port}/mcp/wrong`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(wrong.status, 404);
    assert.doesNotMatch(r.out.stderr, /env-s3cr3t-value/);
    assert.match(r.out.stderr, /Секрет — значення RADA_MCP_SECRET/);
  } finally {
    await r.stop();
  }
});

test('HTTP з RADA_REQUIRE_SECRET=1 (як в образі Docker): без секрету не запускається, із секретом — запускається', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'h-'));
  const child = spawn(process.execPath, [CLI, '--http', '--port', '0'], { env: { ...env(dir), RADA_REQUIRE_SECRET: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 2);
  assert.match(stderr, /Секрет не задано: HTTP-сервер не запущено/);
  assert.match(stderr, /RADA_MCP_SECRET/);
  assert.doesNotMatch(stderr, /HTTP-сервер запущено\./);

  const r = await startHttp(dir, [], { RADA_REQUIRE_SECRET: '1', RADA_MCP_SECRET: 'req-s3cr3t' });
  try {
    assert.equal((await fetch(`http://127.0.0.1:${r.port}/health`)).status, 200);
    assert.doesNotMatch(r.out.stderr, /req-s3cr3t/);
  } finally {
    await r.stop();
  }
});

test('HTTP (для ChatGPT): секретний шлях, search/fetch, стан', async () => {
  const { port, stop } = await startHttp(fs.mkdtempSync(path.join(tmp, 'h-')), ['--secret', 's3cr3t']);
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.ok, true);
    const wrong = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(wrong.status, 404);
    const get = await fetch(`http://127.0.0.1:${port}/mcp/s3cr3t`);
    assert.equal(get.status, 405);
    assert.match((await get.json()).error.message, /MCP-сервер працює/);

    const client = new Client({ name: 'test-http', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/s3cr3t`)));
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes('search') && names.includes('fetch') && names.includes('get_act_text'));

    const s = await client.callTool({ name: 'search', arguments: { query: 'стандартизацію' } });
    assert.ok(s.structuredContent.results.length >= 1);
    assert.deepEqual(JSON.parse(s.content[0].text), s.structuredContent);
    const first = s.structuredContent.results[0];
    assert.equal(first.id, '1315-18');
    assert.equal(first.url, 'https://zakon.rada.gov.ua/laws/show/1315-18/ed20250828');
    // слово в іншій формі знаходиться; неповних збігів search не віддає (їх ніде позначити як неповні)
    assert.equal((await client.callTool({ name: 'search', arguments: { query: 'стандартизація' } })).structuredContent.results[0].id, '1315-18');
    assert.deepEqual((await client.callTool({ name: 'search', arguments: { query: 'порядок тестування бджіл' } })).structuredContent.results, []);

    const f = await client.callTool({ name: 'fetch', arguments: { id: '1315-18@20200419' } });
    assert.equal(f.structuredContent.id, '1315-18@20200419');
    assert.match(f.structuredContent.text, /обов'язково/);
    assert.equal(f.structuredContent.url, 'https://zakon.rada.gov.ua/laws/show/1315-18/ed20200419');
    assert.equal(f.structuredContent.metadata.future_editions, '30000101');
    assert.equal(f.structuredContent.metadata.future_editions_text, '«з дня припинення чи скасування воєнного стану» (дата не визначена), підстава № 3153-IX (nreg 3153-20)');
    await client.close();

    // Bearer-токен на /mcp теж приймається
    const c2 = new Client({ name: 'test-bearer', version: '1.0.0' });
    await c2.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: 'Bearer s3cr3t' } } }));
    assert.ok((await c2.listTools()).tools.length >= 8);
    await c2.close();
  } finally {
    await stop();
  }
});

test('--check повідомляє про доступність порталу', async () => {
  const run = (baseUrl) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [CLI, '--check'], { env: { ...env(fs.mkdtempSync(path.join(tmp, 'k-'))), RADA_BASE_URL: baseUrl, RADA_TIMEOUT_SECONDS: '10' } });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out })); // не 'exit': тоді вивід ще не дочитано
    });
  const okRun = await run(fake.url);
  assert.equal(okRun.code, 0, okRun.out);
  assert.match(okRun.out, /Конституція України/);
  const badRun = await run('http://127.0.0.1:9');
  assert.equal(badRun.code, 1);
  assert.match(badRun.out, /НЕ ВДАЛОСЯ/);
});

test('HTTP (як ChatGPT): довгий текст з повідомленнями про хід роботи — цілісна відповідь; завеликий запит — 413 з поясненням', async () => {
  const { port, stop, out } = await startHttp(fs.mkdtempSync(path.join(tmp, 'h-')), ['--secret', 's3cr3t-progress']);
  try {
    const client = new Client({ name: 'test-progress', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/s3cr3t-progress`)));
    // ~150 тис. знаків кирилиці з кількома згадками акта (у JSON — сотні КБ).
    const para = 'Відповідно до частини першої статті 23 Закону України від 05.06.2014 № 1315-VII «Про стандартизацію» встановлено вимоги. ';
    const filler = 'Текст пояснення без посилань на акти, що займає місце в документі. '.repeat(40);
    const text = Array.from({ length: 50 }, () => para + filler).join('\n');
    assert.ok(text.length > 140000 && text.length < 200000, `довжина ${text.length}`);
    const progress = [];
    for (const name of ['check_references', 'check_amendments']) {
      const r = await client.callTool({ name, arguments: { text } }, undefined, { onprogress: (p) => progress.push(p), timeout: 60000 });
      assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text?.slice(0, 200)}`);
      assert.ok(r.content[0].text.length > 0);
    }
    await client.close();

    // Понад 4 МБ: зрозуміла відповідь 413, а не обрив з'єднання (проксі перед сервером показав би 502).
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_references', arguments: { text: 'а'.repeat(2.2 * 1024 * 1024) } } });
    const res = await fetch(`http://127.0.0.1:${port}/mcp/s3cr3t-progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: big,
    });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error.message, /Запит завеликий \(понад 4 МБ\)/);
    assert.doesNotMatch(out.stderr, /s3cr3t-progress/);
  } finally {
    await stop();
  }
});
