// Скільки тексту отримує асистент: повний текст акта проти одного елемента (get_act_text з element).
// Працює лише з локальним кешем сервера, до порталу не звертається. Акт має бути в кеші:
// перед вимірюванням попросіть у асистента потрібну статтю (get_act_text), щоб сервер завантажив текст.
//
//   node scripts/measure-sizes.mjs                       — приклади з README
//   node scripts/measure-sizes.mjs 2939-17 "стаття 6"    — свій акт і елемент
import fs from 'node:fs';
import path from 'node:path';
import { defaultCacheDir } from '../src/config.js';
import { parseStructure, locate } from '../src/structure.js';
import { safeName } from '../src/format.js';

// Заголовок відповіді: назва, nreg, редакція, статус, посилання, джерело, шлях елемента.
// Довжина залежить від акта (особливо від приміток про майбутні редакції); тут — виміряне типове значення.
const HEADER_CHARS = 730;

const DEFAULT_CASES = [
  ['8073-10', 'стаття 185-3'],
  ['1861-17', 'стаття 93'],
  ['950-2007-п', 'пункт 3'],
  ['2155-19', 'стаття 17'],
  ['2939-17', 'частина перша статті 6'],
];

const args = process.argv.slice(2);
const cases = args.length >= 2 ? [[args[0], args[1]]] : DEFAULT_CASES;
const cacheDir = process.env.RADA_CACHE_DIR || defaultCacheDir();
const textsDir = path.join(cacheDir, 'texts');
const files = fs.existsSync(textsDir) ? fs.readdirSync(textsDir) : [];
const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const fmt = (n) => n.toLocaleString('uk-UA');

console.log('| nreg | Редакція | Елемент | Весь текст, символів | Відповідь сервера, символів | Менше в |');
console.log('|---|---|---|---:|---:|---:|');
for (const [nreg, element] of cases) {
  const key = safeName(nreg);
  // Чинна редакція — найпізніша з тих, що вже набрали чинності (майбутні в кеші пропускаємо).
  const edition = files
    .filter((f) => f.startsWith(`${key}@`) && f.endsWith('.txt')) // поруч лежать записи дати збереження (*.meta.json)
    .map((f) => f.slice(key.length + 1, -4))
    .filter((d) => d <= today)
    .sort()
    .at(-1);
  if (!edition) {
    console.log(`| ${nreg} | — | ${element} | немає в кеші | | |`);
    continue;
  }
  const text = fs.readFileSync(path.join(textsDir, `${key}@${edition}.txt`), 'utf8');
  const r = locate(parseStructure(text), element);
  if (!r.found) {
    console.log(`| ${nreg} | ${edition} | ${element} | ${fmt(text.length)} | не знайдено | |`);
    continue;
  }
  const reply = HEADER_CHARS + r.text.length;
  console.log(`| ${nreg} | ${edition} | ${element} | ${fmt(text.length)} | ${fmt(reply)} | ~${Math.round(text.length / reply)} |`);
}
