// Імітація порталу data.rada.gov.ua для тестів.
// Тексти актів вигадані (тестові). Картка 1315-18 — справжня, отримана з порталу (test/fixtures).
import crypto from 'node:crypto';
import diagnostics from 'node:diagnostics_channel';
import fs from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import { decodeCp1251Fallback } from '../src/cp1251.js';

let REVERSE = null;
export function encodeCp1251(str) {
  if (!REVERSE) {
    REVERSE = new Map();
    const all = Buffer.from([...Array(256).keys()]);
    const dec = decodeCp1251Fallback(all);
    for (let i = 0; i < 256; i++) REVERSE.set(dec[i], i);
  }
  const out = Buffer.alloc(str.length);
  for (let i = 0; i < str.length; i++) out[i] = REVERSE.get(str[i]) ?? 0x3f;
  return out;
}

// Коди видів (types) і видавців (organs) — як у справжніх довідниках typ і organs порталу.
// Поле видавців — «коди:дати:номери» (кілька видавців через «|», як у справжньому doc.txt).
export const DOC_TXT = [
  '1\t1315-18\tПро стандартизацію\t5\t1\t1:20140605:1315-VII\t\t0\t20250828',
  '2\t254к/96-вр\tКонституція України\t5\t216|100|1\t1:19960628:254к/96-ВР\t\t0\t20200101',
  '3\t1178-2022-п\tПро затвердження Порядку тестування\t5\t2\t2:20221018:1178\t\t0\t20241115',
  '4\t435-15\tЦивільний кодекс України\t5\t21|1|124\t1:20030116:435-IV\t\t0\t20251001',
  '5\t435-15a\tЦивільний кодекс України (редакції до 01.01.2004)\t5\t21|1|124\t1:20030116:435-IV\t\t0\t20031231',
  '6\t2939-17\tПро доступ до публічної інформації\t5\t1\t1:20110113:2939-VI\t\t0\t20240601',
  '7\t999-18\tПро стандартизацію продукції (тестовий, втратив чинність)\t1\t1\t1:20100101:999-VII\t\t0\t20100101',
  '8\t100-20\tПро\tтест\tз табуляцією\t5\t1\t1:20200101:100-IX\t\t0\t20200101',
  // Для check_references: постанова з Порядком, кодекс, указ із номером «493/92», наказ із реєстрацією в Мін'юсті,
  // спільний наказ двох міністерств, два чинні закони з однаковою назвою.
  '9\t376-2001-п\tПро затвердження Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним\t5\t2|25\t2:20010423:376\t\t1\t20251011',
  '10\t8073-10\tКодекс України про адміністративні правопорушення\t5\t21|1|124\t600:19841207:8073-X\t\t17\t20261115',
  '11\t493/92\tПро державну реєстрацію нормативно-правових актів міністерств та інших органів виконавчої влади\t0\t3\t4:19921003:493/92\t\t1\t19980521',
  '12\tz0982-25\tПро внесення змін до наказу Міністерства освіти і науки України від 03 червня 2025 року № 808\t5\t9\t1206:20250623:899\t60:20250625:982/44388\t1\t20250623',
  '13\tz1736-25\tПро затвердження тестового Порядку взаємодії\t5\t9|25\t60|1361:20251120:3179/5/601\t60:20251124:1736/45142\t1\t20251120',
  '14\t4888-20\tПро публічні закупівлі\t5\t1\t1:20260527:4888-IX\t\t17\t20260527',
  '15\t922-19\tПро публічні закупівлі\t5\t1\t1:20151225:922-VIII\t\t17\t20260824',
].join('\r\n');

export const TYP_TXT =
  '1\tЗакон\r\n2\tПостанова\r\n3\tУказ\r\n6\tРозпорядження\r\n9\tНаказ\r\n21\tКодекс України\r\n22\tРішення\r\n25\tПорядок\r\n' +
  '100\tКонституція\r\n124\tКодекс\r\n216\tКонституція України\r\n';
export const ORGANS_TXT =
  '1\tВерховна Рада України\r\n2\tКабінет Міністрів України\r\n4\tПрезидент України\r\n60\tМіністерство юстиції України\r\n' +
  "600\tВерховна Рада Української Радянської Соціалістичної Республіки\r\n1206\tМіністерство освіти і науки України\r\n1361\tМіністерство охорони здоров'я України\r\n";
// Фрагмент довідника видань pubs.txt (коди, що трапляються в полі publics картки).
export const PUBS_TXT = "1\tВідомості Верховної Ради України\r\n8\tГолос України\r\n9\tУрядовий кур'єр\r\n19\tОфіційний вісник України\r\n";

// Зв'язки links.csv — тестові (вигадані) рядки у справжньому форматі `from,to,typ,vid` (docs/DEVELOPMENT.md, розділ 3.10);
// from і to — dokid з DOC_TXT вище (1 — 1315-18, 2 — Конституція, 3 — 1178-2022-п, 6 — 2939-17, 7 — 999-18, 14 — 4888-20).
export const LINKS_CSV = [
  'from,to,typ,vid',
  '999999,1,p,6', // документ, якого ще немає в doc.txt
  '14,1,p,1', // 4888-20 змінює 1315-18
  '7,1,z,22', // дзеркало рядка 1,7,p,22 — той самий зв'язок
  '6,1,p,6', // 2939-17 відсилає до 1315-18
  '3,1,z,2', // 1178-2022-п прийнята на виконання 1315-18
  '1,7,p,22', // 1315-18 визнає нечинним 999-18
  '1,4,x,6', // невідомий тип запису — не вгадуємо
  '1,2,p,6', // 1315-18 відсилає до Конституції
].join('\n');
// Довідник видів відношень — справжній (test/fixtures/vidnosh.txt, UTF-8; портал віддає Windows-1251).
export const VIDNOSH_TXT = fs.readFileSync(new URL('./fixtures/vidnosh.txt', import.meta.url), 'utf8');

/** Справжня картка /laws/card/1315-18.json (is_archive, eds[].comment, hist[].comments, publics, anots, projs). */
export const CARD_1315 = JSON.parse(fs.readFileSync(new URL('./fixtures/1315-18.card.json', import.meta.url), 'utf8'));

export const CARD_CONST = {
  nreg: '254к/96-вр',
  nazva: 'Конституція України',
  status: 5,
  orgdat: 19960628,
  orgnum: '254к/96-ВР',
  poddat: 20200101,
  eds: [{ datred: 19960628 }, { datred: 20200101 }],
  types: '3',
  org: 1,
};

export const TEXT_1315_CURRENT = [
  'ЗАКОН УКРАЇНИ',
  'Про стандартизацію',
  '{Відомості Верховної Ради (ВВР), 2014, № 31, ст.1058}',
  '{Із змінами, внесеними згідно із Законом',
  ' № 4196-IX від 01.01.2025 (тестові дані)}',
  'Цей Закон установлює тестові правові засади.',
  'Розділ I',
  'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
  'Стаття 1. Визначення термінів',
  '1. Тестове визначення стандарту.',
  'Стаття 2. Сфера дії Закону',
  '1. Тестова сфера дії.',
  'Розділ II',
  'ОРГАНИ СТАНДАРТИЗАЦІЇ',
  'Стаття 23. Тестова стаття',
  '1. Національні стандарти застосовуються добровільно.',
  '{Частина перша статті 23 в редакції Закону № 4196-IX}',
  '2. Друга частина тестової статті.',
  'Стаття 23-1. Додаткова стаття',
  '1. Текст додаткової статті.',
  'Стаття 24. Прикінцеві положення',
  '1. Кінець тестового тексту.',
].join('\r\n');

export const TEXT_1315_2020 = TEXT_1315_CURRENT.replace('застосовуються добровільно', "застосовуються обов'язково").replace(/Стаття 23-1[\s\S]*?(?=Стаття 24)/, '');

// Майбутня редакція (картка 1315-18: datred 30000101 «з дня припинення чи скасування воєнного стану»).
// Як на справжньому порталі: інший апостроф і номери через дефіс; по суті змінюється лише частина друга статті 23.
export const TEXT_1315_FUTURE = TEXT_1315_CURRENT.replace('2. Друга частина тестової статті.', '2. Друга частина тестової статті в новій редакції.');

export const TEXT_CONST ='КОНСТИТУЦІЯ УКРАЇНИ\r\nСтаття 1. Тестова стаття конституції.\r\n';

// Вигаданий текст за будовою постанови 950-2007-п: постанова, затверджений Регламент з параграфами («§ 33.», злитий
// «§ 371» = § 37¹) і Перелік, де теж є пункт 5. Пункт 5 є і в § 32, і в § 33 — як у справжньому Регламенті.
export const TEXT_950 = [
  'КАБІНЕТ МІНІСТРІВ УКРАЇНИ',
  'ПОСТАНОВА',
  'від 18 липня 2007 р. № 950',
  'Київ',
  'Про затвердження Регламенту Кабінету Міністрів України',
  'Кабінет Міністрів України постановляє:',
  '1. Затвердити Регламент Кабінету Міністрів України, що додається.',
  '2. Визнати такими, що втратили чинність, постанови Кабінету Міністрів України згідно з переліком, що додається.',
  'Прем’єр-міністр України',
  'ЗАТВЕРДЖЕНО',
  'постановою Кабінету Міністрів України',
  'від 18 липня 2007 р. № 950',
  'РЕГЛАМЕНТ',
  'Кабінету Міністрів України',
  'Розділ 1',
  'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
  '§ 1. Тестовий перший параграф',
  '1. Перший пункт параграфа 1.',
  'Розділ 4',
  'ТЕСТОВИЙ РОЗДІЛ',
  'Глава 2. Тестова глава',
  '§ 32. Тестовий параграф 32',
  '1. Перший пункт параграфа 32.',
  '2. Другий пункт параграфа 32.',
  '3. Третій пункт параграфа 32.',
  '4. Четвертий пункт параграфа 32.',
  '5. П’ятий пункт параграфа 32.',
  '§ 33. Тестовий параграф 33',
  '1. Перший пункт параграфа 33.',
  '2. Другий пункт параграфа 33.',
  '3. Третій пункт параграфа 33.',
  '4. Четвертий пункт параграфа 33.',
  '5. П’ятий пункт параграфа 33, абзац перший.',
  'Абзац другий пункту 5 параграфа 33.',
  '{Пункт 5 параграфа 33 в редакції Постанови КМ № 1 від 01.01.2025 (тестові дані)}',
  '§ 37. Тестовий параграф 37',
  '1. Перший пункт параграфа 37.',
  '2. Другий пункт параграфа 37.',
  '3. Третій пункт параграфа 37:',
  'абзац другий пункту 3 параграфа 37.',
  '§ 371. Тестовий параграф 37¹',
  '1. Перший пункт параграфа 37¹.',
  '§ 38. Тестовий параграф 38',
  '1. Перший пункт параграфа 38.',
  'ЗАТВЕРДЖЕНО',
  'постановою Кабінету Міністрів України',
  'від 18 липня 2007 р. № 950',
  'ПЕРЕЛІК',
  'постанов Кабінету Міністрів України, що втратили чинність',
  '1. Перша тестова постанова.',
  '2. Друга тестова постанова.',
  '3. Третя тестова постанова.',
  '4. Четверта тестова постанова.',
  '5. П’ята тестова постанова.',
].join('\r\n');

// Справжні тексти з test/fixtures (постанова КМУ з Порядком; уривок КУпАП, статті 1–33) і стислі картки до них.
const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
export const EXTRA_ACTS = {
  '950-2007-п': {
    card: {
      nreg: '950-2007-п',
      nazva: 'Про затвердження Регламенту Кабінету Міністрів України',
      status: 5, orgdat: 20070718, orgnum: '950', poddat: 20261208, types: '2', org: 2,
      eds: [{ datred: 20070718 }, { datred: 20261208 }],
    },
    texts: { 20261208: TEXT_950 },
  },
  '376-2001-п': {
    card: {
      nreg: '376-2001-п',
      nazva: 'Про затвердження Порядку ведення Єдиного державного реєстру нормативно-правових актів та користування ним',
      status: 5, orgdat: 20010423, orgnum: '376', poddat: 20251011, types: '2|25', org: 2,
      eds: [{ datred: 20010423 }, { datred: 20251011 }],
    },
    texts: { 20251011: fixture('376-2001-p.ed20251011.txt') },
  },
  '8073-10': {
    card: {
      nreg: '8073-10',
      nazva: 'Кодекс України про адміністративні правопорушення',
      status: 5, orgdat: 19841207, orgnum: '8073-X', poddat: 20261115, types: '21|1|124', org: 600,
      eds: [{ datred: 19841207 }, { datred: 20261115 }],
    },
    texts: { 20261115: fixture('8073-10.ed20261115.excerpt.txt') },
  },
  // Межі затверджених документів (#183): Положення з грифом «ЗАТВЕРДЖЕНЕ» і типові інструкції зі зразками грифа в пунктах.
  '731-92-п': {
    card: {
      nreg: '731-92-п',
      nazva: 'Про затвердження Положення про державну реєстрацію нормативно-правових актів міністерств та інших органів виконавчої влади',
      status: 5, orgdat: 19921228, orgnum: '731', poddat: 20250808, types: '2', org: 2,
      eds: [{ datred: 19921228 }, { datred: 20250808 }],
    },
    texts: { 20250808: fixture('731-92-p.ed20250808.txt') },
  },
  '55-2018-п': {
    card: {
      nreg: '55-2018-п',
      nazva: 'Деякі питання документування управлінської діяльності',
      status: 5, orgdat: 20180117, orgnum: '55', poddat: 20260702, types: '2', org: 2,
      eds: [{ datred: 20180117 }, { datred: 20260702 }],
    },
    texts: { 20260702: fixture('55-2018-p.ed20260702.excerpt.txt') },
  },
  // Для check_project: картка й стислий вигаданий текст (24 статті) — щоб перевірити посилання на статтю, якої немає.
  '2939-17': {
    card: {
      nreg: '2939-17',
      nazva: 'Про доступ до публічної інформації',
      status: 5, orgdat: 20110113, orgnum: '2939-VI', poddat: 20250808, types: '1', org: 1,
      eds: [{ datred: 20110113 }, { datred: 20250808 }],
    },
    texts: {
      20250808: [
        'ЗАКОН УКРАЇНИ', 'Про доступ до публічної інформації', 'Розділ I', 'ЗАГАЛЬНІ ПОЛОЖЕННЯ',
        ...Array.from({ length: 24 }, (_, i) => [`Стаття ${i + 1}. Тестова стаття`, `1. Тестова норма статті ${i + 1}.`]).flat(),
      ].join('\r\n'),
    },
  },
};

export const R_TSV = [
  'num\tcard\tnazva\tstatus\tpublics\tlink\tsize\tfile',
  '1.\tВерховна Рада України; Закон від 05.06.2014 № 1315-VII\tПро стандартизацію\tЧинний\tТестова публікація\thttps://zakon.rada.gov.ua/go/1315-18/ed20250828\t1000\td1.htm',
  '2.\tВерховна Рада України; Закон від 13.01.2011 № 2939-VI\tПро доступ до публічної інформації\tЧинний\t\thttps://zakon.rada.gov.ua/go/2939-17/ed20240601\t2000\td6.htm',
  '3.\tКабінет Міністрів України; Постанова від 18.10.2022 № 1178\tПро затвердження Порядку тестування\tЧинний\t\thttps://zakon.rada.gov.ua/go/1178-2022-%D0%BF/ed20241115\t500\td3.htm',
  '4.\tНаціональний банк; Повідомлення від 24.11.2026\tПро тестовий курс\tНе визначено\tНе опубліковано\thttps://zakon.rada.gov.ua/go/v0001500-26/ed20261124\t300\td9.htm',
].join('\n');

export function startFakeRada({ gzip = true } = {}) {
  const requests = [];
  // Змінний стан для тестів: вміст файлів, кодування стрічки оновлень, ETag і Last-Modified.
  const state = {
    docTxt: DOC_TXT,
    rTsv: R_TSV,
    linksCsv: LINKS_CSV,
    rTsvCharset: 'utf-8', // 'utf-8' | 'widows-1251' (так пише портал) | null — без charset
    etag: true,
    lastModified: new Date('2026-07-27T07:57:35Z'),
    // Збої порталу: шлях → що відповісти на наступні запити по черзі: код HTTP (500), { status, headers } — код із заголовками (429 з
    // Retry-After), 'hang' — не відповідати взагалі, 'timeout' — теж не відповідати, а клієнтові (в цьому самому процесі) час вийде, щойно запит
    // дійшов: за подією, а не за годинником, 'cut' — обірвати зв'язок посеред відповіді; { after, status } — те саме, але через after секунд (за
    // setTimeout, тож і за підставним годинником), без status — звичайна відповідь із запізненням; { drip } — звичайна відповідь, тіло якої йде
    // стільки секунд, шматок на секунду; коли вичерпано — звичайна відповідь.
    fail: {},
    acts: {}, // акти, які додає чи змінює сам тест: nreg → { card, texts: { РРРРММДД: текст } }, як в EXTRA_ACTS
    down: 0, // код HTTP на всі картки й тексти (портал не працює, а стрічка оновлень і переліки — так); 0 — портал працює
    hold: {}, // шлях → проміс: відповісти лише тоді, коли він здійсниться
  };
  const sent = new Map(); // останній запит цього процесу на кожну адресу — для 'timeout'
  let open = 0; // запити цього процесу, на які ще немає повної відповіді
  let parked = 0; // з них ті, на які імітація відповість лише згодом (after)
  const onRequest = ({ request }) => {
    sent.set(`${request.getHeader('host')}${request.path}`, request);
    open++;
    request.once('close', () => open--);
  };
  diagnostics.subscribe('http.client.request.start', onRequest);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    requests.push({
      path: p,
      query: url.search,
      ua: req.headers['user-agent'],
      inm: req.headers['if-none-match'],
      ims: req.headers['if-modified-since'],
      at: Date.now(),
    });
    if (state.hold[p]) await state.hold[p];

    let drip = 0;
    const send = async (status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
      let buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
      const headers = { 'Content-Type': type, ...extra };
      if (gzip && /gzip/.test(req.headers['accept-encoding'] || '')) {
        buf = zlib.gzipSync(buf);
        headers['Content-Encoding'] = 'gzip';
      }
      headers['Content-Length'] = buf.length;
      res.writeHead(status, headers);
      for (let left = drip; left > 0; left--) {
        const part = Math.floor(buf.length / (left + 1));
        await new Promise((r) => res.write(buf.subarray(0, part), r));
        buf = buf.subarray(part);
        parked++;
        await new Promise((r) => setTimeout(r, 1000));
        parked--;
      }
      res.end(buf);
    };

    // Великі файли й довідники: ETag / Last-Modified і відповідь 304 на умовний запит.
    const sendConditional = (body, type) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
      const etag = `"${crypto.createHash('md5').update(buf).digest('hex').slice(0, 12)}"`;
      const extra = { 'Last-Modified': state.lastModified.toUTCString() };
      if (state.etag) extra.ETag = etag;
      const inm = req.headers['if-none-match'];
      const ims = req.headers['if-modified-since'];
      let notModified = false;
      if (inm && state.etag) notModified = inm === etag;
      else if (ims) notModified = new Date(ims).getTime() >= state.lastModified.getTime();
      if (notModified) {
        res.writeHead(304, extra);
        return res.end();
      }
      return send(200, buf, type, extra);
    };

    if (req.headers['user-agent'] !== 'OpenData') return send(403, 'Forbidden');
    let fail = state.fail[p]?.length ? state.fail[p].shift() : /^\/laws\/(?:card|show)\//.test(p) ? state.down : 0;
    if (fail?.after !== undefined) {
      parked++;
      await Promise.race([new Promise((r) => setTimeout(r, fail.after * 1000)), new Promise((r) => res.once('close', r))]);
      parked--;
      if (res.destroyed) return; // клієнт не дочекався
      fail = fail.status ?? 0;
    }
    if (fail?.drip) [drip, fail] = [fail.drip, 0];
    if (fail === 'timeout') sent.get(`${req.headers.host}${req.url}`).emit('timeout');
    if (fail === 'hang' || fail === 'timeout') return;
    if (fail === 'cut') {
      const body = zlib.gzipSync(crypto.randomBytes(4000));
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': body.length });
      res.write(body.subarray(0, 2000), () => setTimeout(() => res.destroy(), 20));
      return;
    }
    if (fail) return send(fail.status ?? fail, fail.body ?? '<html><body>Error</body></html>', 'text/html; charset=utf-8', fail.headers);

    if (p === '/laws/card/1315-18.json') return send(200, JSON.stringify(CARD_1315), 'application/json');
    if (p === '/laws/card/254к/96-вр.json') return send(200, JSON.stringify(CARD_CONST), 'application/json');
    if (p === '/laws/card/rate-limit.json') return send(429, 'Too Many Requests');
    if (p === '/laws/show/1315-18.txt') return send(200, `﻿${TEXT_1315_CURRENT}`);
    if (p === '/laws/show/1315-18/ed20200419.txt') return send(200, TEXT_1315_2020);
    if (p === '/laws/show/1315-18/ed20250828.txt') return send(200, TEXT_1315_CURRENT);
    if (p === '/laws/show/1315-18/ed30000101.txt') return send(200, TEXT_1315_FUTURE);
    if (p === '/laws/show/254к/96-вр.txt') return send(200, TEXT_CONST);
    {
      const m = p.match(/^\/laws\/(?:card|show)\/(.+?)(?:\/ed(\d{8}))?\.(json|txt)$/);
      const extra = m && (state.acts[m[1]] ?? EXTRA_ACTS[m[1]]);
      if (extra && m[3] === 'json' && !m[2]) return send(200, JSON.stringify(extra.card), 'application/json');
      if (extra && m[3] === 'txt' && m[2] && extra.texts[m[2]]) return send(200, extra.texts[m[2]]);
    }
    if (p === '/laws/main/r.tsv') {
      if (state.rTsvCharset === 'widows-1251') return sendConditional(encodeCp1251(state.rTsv), 'text/plain; charset=widows-1251');
      if (state.rTsvCharset === 'utf-8') return sendConditional(state.rTsv, 'text/tab-separated-values; charset=utf-8');
      return sendConditional(state.rTsv, 'text/tab-separated-values');
    }
    if (p === '/ogd/zak/laws/data/csv/doc.txt') return sendConditional(encodeCp1251(state.docTxt), 'text/plain; charset=widows-1251');
    if (p === '/ogd/zak/laws/data/csv/typ.txt') return sendConditional(encodeCp1251(TYP_TXT), 'text/plain; charset=widows-1251');
    if (p === '/ogd/zak/laws/data/csv/organs.txt') return sendConditional(encodeCp1251(ORGANS_TXT), 'text/plain; charset=widows-1251');
    if (p === '/ogd/zak/laws/data/csv/links.csv') return sendConditional(state.linksCsv, 'text/csv');
    if (p === '/ogd/zak/laws/data/csv/vidnosh.txt') return sendConditional(encodeCp1251(VIDNOSH_TXT), 'text/plain; charset=widows-1251');
    if (p === '/ogd/zak/laws/data/csv/pubs.txt') return sendConditional(encodeCp1251(PUBS_TXT), 'text/plain; charset=widows-1251');
    if (p === '/laws/find/a') {
      const text = url.searchParams.get('text') || '';
      if (/стандартиз/i.test(text)) {
        res.writeHead(302, { Location: '/laws/main/1315-18' });
        return res.end();
      }
      if (/відсутн/i.test(text)) return send(200, '<html><body></body></html>', 'text/html; charset=utf-8');
      return send(
        200,
        '<html><body><a href="/laws/show/2939-17">Про доступ до <b>публічної</b> інформації</a>' +
          '<a href="/laws/show/1178-2022-%D0%BF">Про затвердження Порядку тестування</a></body></html>',
        'text/html; charset=utf-8',
      );
    }
    return send(404, 'Not found');
  });
  // Типово сервер закриває вільне з'єднання за кілька секунд. Якщо процес тесту стояв довше (зайнятий комп'ютер), клієнт брав саме таке
  // з'єднання, і запит обривався (ECONNRESET) — щоразу в іншому тесті.
  server.keepAliveTimeout = 0;
  const close = () =>
    new Promise((r) => {
      diagnostics.unsubscribe('http.client.request.start', onRequest);
      server.close(r);
      server.closeIdleConnections();
    });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, requests, state, close, busy: () => open > parked });
    });
  });
}
