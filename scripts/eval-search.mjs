#!/usr/bin/env node
// Офлайн-замір пошуку актів за назвою (search_acts) на повному переліку документів бази з кешу сервера.
// До порталу НЕ звертається: бере index/doc.txt з теки кешу (спершу хоч раз скористайтеся пошуком у сервері).
//
// Використання (Git Bash):
//   node scripts/eval-search.mjs                 # поточний код
//   node scripts/eval-search.mjs --src <тека>    # інший код (напр. git archive main src | tar -x -C /tmp/main)
//   node scripts/eval-search.mjs --show          # кожен запит набору «звичні»
//
// Для програм (ворота, scripts/gate.mjs):
//   node scripts/eval-search.mjs --json [--src <тека>] [--queries <тека>]
// друкує в stdout один JSON: для кожного запиту — на якому місці потрібний акт. --queries — код, яким складено автоматичні
// набори: ворота складають їх кодом main, щоб обидві версії відповідали на ті самі запити. Наборів — менше, ніж без --json.
//
// Набори:
//   звичні — запити, як їх пишуть люди («державна служба», «оцінка впливу на довкілля»), і акт, який має знайтися;
//   «Порядок …» — з назв «Про затвердження Порядку (Положення, Програми …) …»: перше слово в називному відмінку;
//   «Стратегія …» — з назв «Про Стратегію (Національну поліцію …) …»: слова в знахідному відмінку → у називному;
//   «№ … від …» — номер і дата акта або його код nreg (`1178-2022-п`).
// Усі, крім першого, складаються з переліку автоматично (той самий вибір при тому самому переліку).
// Для кожного: скільки разів потрібний акт перший, у перших 10, серед перших 50, і скільки відповідей порожні.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { option } from './lib/offline.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Звичні запити: [запит, nreg потрібного акта (кілька — через «|»)]. Назви — оприлюднених актів.
const HAND = [
  ['Стратегія кібербезпеки України', 'n0055525-21|n0003525-16'],
  ['Стратегія кібербезпеки', 'n0055525-21|n0003525-16'],
  ['Регламент Кабінету Міністрів', '950-2007-п'],
  ['закон про публічні закупівлі', '922-19|4888-20'],
  ['публічних закупівель', '922-19|4888-20'],
  ['Концепція розвитку цифрових компетентностей', '167-2021-р'],
  ['Національна програма інформатизації', '2807-20'],
  ['електронна ідентифікація та електронні довірчі послуги', '2155-19'],
  ['закон про державну службу', '889-19'],
  ['державна служба', '889-19'],
  ['державна реєстрація юридичних осіб', '755-15'],
  ['адміністративна процедура', '2073-20'],
  ["державна допомога суб'єктам господарювання", '1555-18'],
  ['технічні регламенти та оцінка відповідності', '124-19'],
  ['закон про стандартизацію', '1315-18'],
  ['стандартизація', '1315-18'],
  ['метрологія та метрологічна діяльність', '1314-18'],
  ['оцінка впливу на довкілля', '2059-19'],
  ['закон про інформацію', '2657-12'],
  ['основні засади забезпечення кібербезпеки', '2163-19'],
  ['кібербезпека', '2163-19'],
  ['засади державної регуляторної політики', '1160-15'],
  ['регуляторна політика', '1160-15'],
  ['положення про набори даних', '835-2015-п'],
  ['набори відкритих даних', '835-2015-п'],
  ['охорона праці', '2694-12'],
  ['зовнішньоекономічна діяльність', '959-12'],
  ['звернення громадян', '393/96-вр'],
  ['доступ до публічної інформації', '2939-17'],
  ['запобігання корупції', '1700-18'],
  ['податковий кодекс', '2755-17'],
  ['захист персональних даних', '2297-17'],
  ['ринок електричної енергії', '2019-19'],
  ['хмарні послуги', '2075-20'],
  ['оренда державного та комунального майна', '157-20'],
  ['приватизація державного і комунального майна', '2269-19'],
  ['місцеве самоврядування', '280/97-вр'],
  ['центральні органи виконавчої влади', '3166-17'],
  ['закон про Кабінет Міністрів', '794-18|1093-19'],
  ['національна безпека України', '2469-19'],
  ['вища освіта', '1556-18'],
  ['енергетична ефективність', '1818-20'],
  ['закон про санкції', '1644-18'],
  ['електронні документи та електронний документообіг', '851-15'],
  ['ліцензування видів господарської діяльності', '222-19'],
].map(([q, nreg]) => ({ q, nreg }));

function rng(seed) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

// «Про затвердження Порядку видачі …» → «Порядок видачі …»
const NOM = {
  порядку: 'Порядок', концепції: 'Концепція', стратегії: 'Стратегія', програми: 'Програма', інструкції: 'Інструкція',
  правил: 'Правила', методики: 'Методика', плану: 'План', переліку: 'Перелік', статуту: 'Статут', положення: 'Положення',
  вимог: 'Вимоги', регламенту: 'Регламент', типового: 'Типовий', типової: 'Типова', державної: 'Державна',
  національної: 'Національна', загальнодержавної: 'Загальнодержавна', тимчасового: 'Тимчасовий', тимчасової: 'Тимчасова',
  критеріїв: 'Критерії', класифікатора: 'Класифікатор', кодексу: 'Кодекс', ліцензійних: 'Ліцензійні',
};
function setApproved(docs, size) {
  const r = rng(7);
  const pool = docs.filter((d) => d.status === 5 && /^Про (затвердження|схвалення) \S+ /.test(d.title) && NOM[d.title.split(' ')[2].toLowerCase()]);
  const out = [];
  for (let tries = 0; pool.length && out.length < size && tries < 20 * size; tries++) {
    const d = pool[Math.floor(r() * pool.length)];
    const w = d.title.split(' ');
    const rest = w.slice(3).filter((x) => !/["«»]/.test(x)).slice(0, 4);
    if (rest.length < 2) continue;
    out.push({ q: [NOM[w[2].toLowerCase()], ...rest].join(' '), nreg: d.nreg });
  }
  return out;
}

// «Про Стратегію кібербезпеки України» → «Стратегія кібербезпеки України»
function setAccusative(docs, size) {
  const r = rng(11);
  const pool = docs.filter((d) => d.status === 5 && /^Про \S+[ую] /.test(d.title) && !/^Про (затвердження|внесення|схвалення|утворення)/.test(d.title));
  const out = [];
  const seen = new Set();
  while (seen.size < pool.length && out.length < size) {
    const d = pool[Math.floor(r() * pool.length)];
    if (seen.has(d.nreg)) continue;
    seen.add(d.nreg);
    const w = d.title.split(' ').slice(1).filter((x) => !/["«»]/.test(x));
    const q = [];
    let conv = true;
    for (const x of w.slice(0, 4)) {
      if (conv && /[уюУЮ]$/.test(x)) q.push(x.replace(/у$/, 'а').replace(/ю$/, 'я'));
      else {
        conv = false;
        q.push(x);
      }
    }
    if (q.length >= 2) out.push({ q: q.join(' '), nreg: d.nreg });
  }
  return out;
}

// Номер і дата («№ 1178 від 18.10.2022») або код nreg («1178-2022-п»), по черзі.
function setRequisites(docs, size) {
  const r = rng(13);
  const pool = docs.filter((d) => d.status === 5 && !/\(редакц/i.test(d.title) && /^\d{8}$/.test(d.organs[0]?.date || '') && /^[\p{L}\d][\p{L}\d/-]*$/u.test(d.organs[0].num) && /\d/.test(d.organs[0].num));
  const out = [];
  const seen = new Set();
  while (seen.size < pool.length && out.length < size) {
    const d = pool[Math.floor(r() * pool.length)];
    if (seen.has(d.nreg)) continue;
    seen.add(d.nreg);
    const { num, date } = d.organs[0];
    out.push({ q: out.length % 2 ? d.nreg : `№ ${num} від ${date.slice(6)}.${date.slice(4, 6)}.${date.slice(0, 4)}`, nreg: d.nreg });
  }
  return out;
}

/** Скільки запитів у автоматичних наборах: повний замір і ворота (там кожен запит — двічі, і кожен — ~0,2 с). */
const SIZES = { full: { approved: 400, accusative: 300, requisites: 200 }, gate: { approved: 80, accusative: 60, requisites: 40 } };

/** Набори запитів: [назва, [{ q, nreg }]]. */
export function buildSets(docs, sizes = SIZES.full) {
  return [
    ['звичні', HAND],
    ['«Порядок …»', setApproved(docs, sizes.approved)],
    ['«Стратегія …»', setAccusative(docs, sizes.accusative)],
    ['«№ … від …»', setRequisites(docs, sizes.requisites)],
  ];
}

/** Відповіді на запити — як у search_acts (найближчі за частиною слів, коли повного збігу немає), але перші 50. */
export function askAll(idx, sets) {
  return sets.flatMap(([set, qs]) =>
    qs.map(({ q, nreg }) => {
      const want = nreg.split('|');
      const r = idx.searchEx(q, { limit: 50, partial: true });
      return { set, q, want: nreg, pos: r.docs.findIndex((d) => want.includes(d.nreg)), found: r.docs.length, partial: Boolean(r.partial), first: r.docs[0]?.nreg || null };
    }),
  );
}

/** Перелік документів з кешу, прочитаний кодом із теки repo. */
async function openIndex(repo) {
  const mod = (p) => import(pathToFileURL(path.join(repo, 'src', p)).href);
  const { IndexStore } = await mod('index-store.js');
  const { loadConfig } = await mod('config.js');
  const idx = new IndexStore(null, { ...loadConfig(), indexMaxAgeMs: Infinity });
  if (!fs.existsSync(idx.file)) throw Object.assign(new Error(`Немає переліку документів у кеші (${idx.file}). Спершу скористайтеся пошуком у сервері.`), { kind: 'no_index' });
  idx._load();
  return idx;
}

async function main(argv) {
  const src = path.resolve(option(argv, '--src') || REPO);
  const idx = await openIndex(src);
  if (argv.includes('--json')) {
    const by = path.resolve(option(argv, '--queries') || src);
    const { docs } = by === src ? idx : await openIndex(by);
    const result = { tool: 'search_acts', indexDate: idx.loadedFrom || null, indexFile: idx.file, docs: idx.docs.length, cases: askAll(idx, buildSets(docs, SIZES.gate)) };
    await new Promise((done) => process.stdout.write(JSON.stringify(result), done));
    return;
  }
  const asOf = idx.loadedFrom instanceof Date ? idx.loadedFrom.toISOString().slice(0, 10) : '?';
  console.log(`Код: ${src}\nПерелік: ${idx.docs.length} документів, файл від ${asOf}`);
  const t0 = Date.now();
  for (const set of buildSets(idx.docs)) {
    const rows = askAll(idx, [set]);
    const n = (f) => rows.filter(f).length;
    if (argv.includes('--show') && set[0] === 'звичні') for (const { pos, q } of rows) console.log(`  ${pos < 0 ? '✗' : pos < 10 ? '✓' : '~'} ${String(pos).padStart(3)}  ${q}`);
    console.log(`${set[0]}: запитів ${rows.length}; акт першим ${n((x) => x.pos === 0)}, у перших 10 — ${n((x) => x.pos >= 0 && x.pos < 10)}, серед 50 — ${n((x) => x.pos >= 0)}; без повного збігу ${n((x) => x.partial || !x.found)}, порожніх відповідей ${n((x) => !x.found)}`);
  }
  console.log(`Час: ${Math.round((Date.now() - t0) / 1000)} с`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err?.kind === 'no_index' ? err.message : err?.stack || err);
    process.exit(err?.kind === 'no_index' ? 2 : 1);
  });
}
