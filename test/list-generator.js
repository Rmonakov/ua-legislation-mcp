// Генератор вигаданих статей із переліками, будова яких відома (#198): вкладені «а) …: / 1) …: / а) …», виключені пункти (лишилася примітка),
// «а-1)», рядки без номера посеред переліку, примітка в одному рядку з пунктом, перелік без двокрапки. Для test/list-structure.test.js.

const LETTERS = ['а', 'б', 'в', 'г', 'д'];
const PARTS = ['першої', 'другої'];
const LAW = 'на підставі Закону № 3-IX від 01.01.2020';

/** Сталий генератор випадкових чисел (0…1): той самий seed — ті самі статті. */
export function randomFrom(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Стаття 28 з однією чи двома частинами.
 * @returns {{text: string, truth: {ref: string, lines: string[]|null}[], loose: Set<string>, comma: boolean}} lines — усі рядки елемента, null —
 *   такого елемента немає; loose — рядки без номера посеред переліку (чиї вони, буває, не видно й людині); comma — є перелік без «:».
 */
export function randomArticle(rnd) {
  const chance = (x) => rnd() < x;
  const upTo = (n) => 1 + Math.floor(rnd() * n);
  let k = 0;
  let comma = false;
  const loose = new Set();
  const words = () => `вигаданий захід № ${++k}`;
  const isLetter = (n) => !/^\d/.test(n);
  const list = (kinds, depth) => {
    const nums = kinds[depth] === 'а' ? LETTERS.slice(0, upTo(3)) : Array.from({ length: upTo(3) }, (_, i) => String(i + 1));
    if (kinds[depth] === 'а' && chance(0.06)) nums.splice(1, 0, 'а-1');
    const items = nums.map((num) => {
      const it = { num, text: words(), kids: [], gone: chance(0.18), paused: chance(0.03), after: null };
      if (kinds[depth + 1] && chance(0.5)) {
        it.kids = list(kinds, depth + 1);
        it.end = chance(0.96) ? ':' : ', а саме';
      }
      return it;
    });
    if (items.every((x) => x.gone)) items[upTo(items.length) - 1].gone = false;
    items.forEach((x, i) => {
      if (items.slice(i + 1).some((y) => !y.gone) && items.slice(0, i + 1).some((y) => !y.gone) && chance(0.12)) x.after = chance(0.7) ? `Плани щодо ${words()} оприлюднюють.` : `для осіб групи № ${++k}:`;
    });
    return items;
  };
  const refTo = (path, part, quote) => {
    const names = [['пункт'], ['підпункт', 'пункту'], ['підпункт', 'підпункту', 'пункту']][path.length - 1];
    return `${[...path].reverse().map((n, i) => `${names[i]} ${isLetter(n) ? quote(n) : n}`).join(' ')} частини ${PARTS[part]} статті 28`;
  };
  const text = ['ЗАКОН УКРАЇНИ', 'Про вигадані гарантії', 'Стаття 28. Повноваження'];
  const truth = [];
  const ask = (path, part, lines) => truth.push({ ref: refTo(path, part, (n) => `«${n}»`), lines });
  const askAbsent = (items, path, part, kind) => {
    for (const n of kind === 'а' ? [...LETTERS, 'а-1'] : ['1', '2', '3', '4']) if (!items.some((x) => x.num === n)) ask([...path, n], part, null);
  };
  const put = (it, path, part, kinds, last) => {
    const out = [];
    const named = refTo(path, part, (n) => `"${n}"`);
    if (it.gone) {
      text.push(`{${named[0].toUpperCase()}${named.slice(1)} виключено ${LAW}}`);
      ask(path, part, null);
    } else {
      const first = `${it.num}) ${it.text}${it.kids.length ? it.end : last ? '.' : ';'}`;
      if (it.kids.length && it.end !== ':') comma = true;
      text.push(`${it.paused ? `{Дію ${named.replace(/^(\p{L}+?)(?= )/u, '$1у')} зупинено на 2020 рік згідно із Законом № 4-IX від 01.02.2020} ` : ''}${first}`);
      out.push(first);
      it.kids.forEach((x, i) => out.push(...put(x, [...path, x.num], part, kinds, last && i === it.kids.length - 1)));
      if (kinds[path.length]) askAbsent(it.kids, path, part, kinds[path.length]);
      ask(path, part, [...out]);
    }
    if (it.after) {
      text.push(it.after);
      loose.add(it.after);
      out.push(it.after);
    }
    return out;
  };
  const numbered = chance(0.3);
  const parts = upTo(2);
  for (let part = 0; part < parts; part++) {
    const kinds = chance(0.7) ? ['а', '1', 'а'] : ['1', 'а'];
    const intro = `${numbered ? `${part + 1}. ` : ''}${part ? 'Рада не може:' : 'До відання ради належать:'}`;
    const items = list(kinds, 0);
    text.push(intro);
    const lines = [intro, ...items.flatMap((x, i) => put(x, [x.num], part, kinds, i === items.length - 1))];
    askAbsent(items, [], part, kinds[0]);
    if (kinds[0] === 'а') ask(['1'], part, null);
    truth.push({ ref: `частина ${['перша', 'друга'][part]} статті 28`, lines, part: true });
  }
  if (parts === 1) truth.push({ ref: 'частина друга статті 28', lines: null, part: true });
  text.push('Стаття 90. Прикінцева', '1. Цей Закон набирає чинності з дня опублікування.');
  return { text: text.join('\n'), truth, loose, comma };
}
