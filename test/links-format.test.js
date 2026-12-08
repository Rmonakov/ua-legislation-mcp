// Формат файлу зв'язків links.csv і довідника видів відношень vidnosh (етап 0.3).
// Зразки — справжні відкриті дані порталу Ради (test/fixtures), отримані 08.12.2026:
// links.sample.csv — перші 200 рядків links.csv (як є, ASCII); vidnosh.txt — довідник цілком, перекодований
// з Windows-1251 в UTF-8. Опис формату — docs/DEVELOPMENT.md, розділ 3.10. Без мережі.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const lines = (text) => text.split(/\r?\n/).filter((l) => l !== '');

const LINKS = lines(fixture('links.sample.csv'));
const ROWS = LINKS.slice(1).map((l) => {
  const [from, to, typ, vid] = l.split(',');
  return { from: Number(from), to: Number(to), typ, vid: Number(vid), raw: l };
});
const VIDNOSH = new Map(
  lines(fixture('vidnosh.txt')).map((l) => {
    const [code, direct, reverse, ...rest] = l.split('\t');
    return [Number(code), { direct, reverse, rest }];
  }),
);

test('links.csv: заголовок from,to,typ,vid і чотири поля в кожному рядку', () => {
  assert.equal(LINKS[0], 'from,to,typ,vid');
  assert.equal(LINKS.length, 200);
  for (const r of ROWS) {
    assert.equal(r.raw.split(',').length, 4, r.raw);
    assert.ok(Number.isInteger(r.from) && r.from > 0, r.raw);
    assert.ok(Number.isInteger(r.to) && r.to > 0, r.raw);
    assert.match(r.typ, /^[pz]$/, r.raw);
    assert.ok(Number.isInteger(r.vid), r.raw);
  }
});

test('links.csv: лише ASCII (цифри, коми, p/z) — кодування не впливає на розбір', () => {
  assert.match(LINKS.join('\n'), /^[0-9a-z,\n]+$/);
});

test('links.csv: рядки згруповано за from (кожен документ — одним блоком)', () => {
  const seen = new Set();
  let prev = null;
  for (const r of ROWS) {
    if (r.from !== prev) {
      assert.ok(!seen.has(r.from), `документ ${r.from} трапляється не одним блоком`);
      seen.add(r.from);
      prev = r.from;
    }
  }
});

test('vidnosh: 31 вид, коди 0–30 поспіль, три колонки «код⇥пряма назва⇥зворотна назва»', () => {
  assert.equal(VIDNOSH.size, 31);
  assert.deepEqual([...VIDNOSH.keys()], [...Array(31).keys()]);
  for (const [code, v] of VIDNOSH) {
    assert.ok(v.direct && v.reverse, `код ${code}: дві назви`);
    assert.deepEqual(v.rest, [], `код ${code}: рівно три колонки`);
  }
  assert.deepEqual(VIDNOSH.get(1), { direct: 'Змінює документ', reverse: 'Змінюється документом', rest: [] });
  assert.equal(VIDNOSH.get(2).reverse, 'Прийнятий на виконання');
  assert.equal(VIDNOSH.get(3).direct, 'Вводить в дію');
  assert.equal(VIDNOSH.get(6).direct, 'Відсилає до');
  assert.equal(VIDNOSH.get(22).reverse, 'Втрачає чинність');
});

test('коди відношень у links.csv є в довіднику vidnosh', () => {
  for (const r of ROWS) assert.ok(VIDNOSH.has(r.vid), r.raw);
});

test('z — зворотний запис: для «вводиться в дію» у зразку є і прямий рядок p з тими ж документами', () => {
  const z3 = ROWS.filter((r) => r.typ === 'z' && r.vid === 3);
  assert.ok(z3.length >= 2);
  for (const z of z3) {
    assert.ok(
      ROWS.some((p) => p.typ === 'p' && p.vid === 3 && p.from === z.to && p.to === z.from),
      `немає прямого рядка до ${z.raw}`,
    );
  }
});

test('поле links картки: «число#прямі вид:кількість#зворотні вид:кількість#», коди — з vidnosh', () => {
  const card = JSON.parse(fixture('1315-18.card.json'));
  const m = card.links.match(/^(\d+)#([^#]*)#([^#]*)#$/);
  assert.ok(m, card.links);
  const parse = (g) => (g ? g.split('|').map((p) => p.split(':').map(Number)) : []);
  const direct = parse(m[2]);
  const reverse = parse(m[3]);
  assert.deepEqual(direct, [[1, 6], [2, 8], [6, 8], [22, 1]]);
  assert.deepEqual(reverse, [[1, 13], [6, 2124]]);
  for (const [code, n] of [...direct, ...reverse]) {
    assert.ok(VIDNOSH.has(code), `код ${code}`);
    assert.ok(n > 0);
  }
});
