// Переліки «а) …: / 1) …: / а) …» з відомою будовою (#198): сотні вигаданих статей із виключеними пунктами й абзацами посеред переліку. Сервер
// може сказати «є» лише про справжній елемент; коли з тексту не видно, чий пункт, — «неоднозначно». Генератор сталий (той самий щоразу).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locate, parseStructure } from '../src/structure.js';

const LETTERS = 'абвгд';
const PARTS = ['першої', 'другої'];

function randomFrom(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Стаття з однією чи двома частинами → {text, truth: [{ref, first}]}; first — перший рядок елемента, null — такого елемента немає. */
function randomArticle(rnd) {
  const chance = (x) => rnd() < x;
  const upTo = (n) => 1 + Math.floor(rnd() * n);
  let k = 0;
  const words = () => `вигаданий захід № ${++k}`;
  const list = (kinds, depth) => {
    const items = Array.from({ length: upTo(3) }, (_, i) => {
      const it = { num: kinds[depth] === 'а' ? LETTERS[i] : String(i + 1), text: words(), kids: [], gone: chance(0.18) };
      if (kinds[depth + 1] && chance(0.5)) it.kids = list(kinds, depth + 1);
      return it;
    });
    if (items.every((x) => x.gone)) items[upTo(items.length) - 1].gone = false;
    items.forEach((x, i) => { x.tail = !x.gone && chance(0.12) && items.slice(i + 1).some((y) => !y.gone); });
    return items;
  };
  const refTo = (path, part, quote) => {
    const names = [['пункт'], ['підпункт', 'пункту'], ['підпункт', 'підпункту', 'пункту']][path.length - 1];
    return `${[...path].reverse().map((n, i) => `${names[i]} ${/\d/.test(n) ? n : quote(n)}`).join(' ')} частини ${PARTS[part]} статті 28`;
  };
  const lines = ['ЗАКОН УКРАЇНИ', 'Про вигадані гарантії', 'Стаття 28. Повноваження'];
  const truth = [];
  const put = (it, path, part, last) => {
    const ref = refTo(path, part, (n) => `«${n}»`);
    if (it.gone) {
      const named = refTo(path, part, (n) => `"${n}"`);
      lines.push(`{${named[0].toUpperCase()}${named.slice(1)} виключено на підставі Закону № 3-IX від 01.01.2020}`);
      truth.push({ ref, first: null });
      return;
    }
    const first = `${it.num}) ${it.text}${it.kids.length ? ':' : last ? '.' : ';'}`;
    lines.push(first);
    truth.push({ ref, first });
    it.kids.forEach((x, i) => put(x, [...path, x.num], part, last && i === it.kids.length - 1));
    if (it.tail) lines.push(`Плани щодо ${words()} оприлюднюють.`);
  };
  const numbered = chance(0.3);
  const parts = upTo(2);
  for (let part = 0; part < parts; part++) {
    const kinds = chance(0.7) ? ['а', '1', 'а'] : ['1', 'а'];
    const items = list(kinds, 0);
    const intro = part ? 'Рада не може:' : 'До відання ради належать:';
    lines.push(numbered ? `${part + 1}. ${intro}` : intro);
    items.forEach((x, i) => put(x, [x.num], part, i === items.length - 1));
    for (const n of kinds[0] === 'а' ? LETTERS : '12345') if (!items.some((x) => x.num === n)) truth.push({ ref: refTo([n], part, (x) => `«${x}»`), first: null });
  }
  lines.push('Стаття 90. Прикінцева', '1. Цей Закон набирає чинності з дня опублікування.');
  return { text: lines.join('\n'), truth };
}

test('вкладені переліки з виключеними пунктами: «є» — лише про справжній елемент', () => {
  const rnd = randomFrom(198);
  let found = 0;
  let real = 0;
  for (let i = 0; i < 1500; i++) {
    const { text, truth } = randomArticle(rnd);
    const doc = parseStructure(text);
    for (const t of truth) {
      const r = locate(doc, t.ref);
      if (t.first) real++;
      if (!r.found) continue;
      assert.equal(r.text.split('\n')[0], t.first, `${t.ref}\n${text}`);
      found++;
    }
  }
  // Обережність не має перетворитися на суцільне «неоднозначно».
  assert.ok(found / real > 0.85, `знайдено лише ${Math.round((found / real) * 100)} % справжніх елементів`);
});
