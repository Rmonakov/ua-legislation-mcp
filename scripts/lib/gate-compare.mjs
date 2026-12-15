// Правила воріт (scripts/gate.mjs): що вважати погіршенням проти main. Лише обчислення — ні файлів, ні запусків.
//
// Машина не знає, чи нове «є» або «можна застосувати» правильне. Тому кожне нове — «непідтверджене», доки його не звірено
// з офіційним текстом і не записано у файл підтверджень (рішення власника 16.12.2026; дух правила 8 у CLAUDE.md).

/** Межі. Обов'язкові — нулі; решта — запас на дрібні зміни розбору. Змінювати — лише через PR. */
export const LIMITS = {
  newPositive: 0, // нових непідтверджених «можна застосувати» / «є» / «дослівно»
  moreErrors: 0, // на скільки більше помилок check_amendments, ніж у main
  moreMissing: 0, // на скільки більше «НЕМАЄ» в check_references, ніж у main
  lostApplicable: 10, // скільки «можна застосувати» може зникнути
  lostFound: 10, // скільки «є» може зникнути
  moreUnrecognized: 10, // на скільки більше «не розпізнано»
  // Яка частка може лишитися неперевіреною, бо в кеші немає тексту акта. Корпус 16.12.2026: зміни — 0,6 %, посилання — 25 %.
  // Межа ловить зникнення кешу; саме охоплення ворота показують щоразу.
  offlineShare: { amendments: 0.05, references: 0.3 },
};

const ERRORS = new Set(['no_element', 'no_words', 'many_words', 'numbering']);
const isError = (x) => ERRORS.has(x.status);
const isManual = (x) => x.status === 'unrecognized' || x.status === 'unsupported';

/** Твердження «так» і чого саме воно стосується: той самий рядок, акт, елемент і дія — те саме твердження. */
const POSITIVE = {
  amendment: { test: (x) => x.status === 'ok', key: (x) => [x.line, x.nreg, x.eId || x.element, x.op].join('|') },
  element: { test: (x) => x.state === 'found', key: (x) => [x.line, x.nreg, x.ref, x.eId || ''].join('|') },
  quote: { test: (x) => x.status === 'exact' || x.status === 'forms', key: (x) => [x.line, x.nreg, x.quote].join('|') },
};

const group = (items, key) => {
  const map = new Map();
  for (const x of items) {
    const k = key(x);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(x);
  }
  return map;
};

/** Твердження, яких у b більше, ніж в a (кілька однакових рахуються поштучно). */
function extra(kind, a, b) {
  const { test, key } = POSITIVE[kind];
  const had = group(a.filter(test), key);
  const out = [];
  for (const [k, xs] of group(b.filter(test), key)) {
    const before = had.get(k) || [];
    if (xs.length <= before.length) continue;
    // Котре з однакових нове: спершу те, чийого тексту раніше не було.
    const raws = before.map((x) => x.raw);
    const fresh = [...xs].sort((x, y) => Number(raws.includes(x.raw)) - Number(raws.includes(y.raw)));
    out.push(...fresh.slice(0, xs.length - before.length));
  }
  return out;
}

/** Що інша версія каже про те саме місце (для прикладів у звіті): той самий текст у рядку, інакше — будь-що з цього рядка. */
const near = (xs, x) => xs.find((y) => y.line === x.line && (y.raw ?? y.ref ?? y.quote) === (x.raw ?? x.ref ?? x.quote)) || xs.find((y) => y.line === x.line) || null;

/** Ключ підтвердження: справа, твердження і відбиток тексту елемента — зміниться текст, підтвердження вже не діє. */
export const confirmKey = (kind, id, x) => [kind, id, POSITIVE[kind].key(x), x.hash || ''].join('|');

const count = (items, f) => items.filter(f).length;

/**
 * Порівнює результати main (base) і гілки (head).
 * @param {{amendments: {cases}, references: {cases}}} base, head — вивід eval-*.mjs --json
 * @param {{amendments: Array, references: Array}} list — список справ (щоб помітити втрачені справи і взяти розмітку)
 * @param {Array<{key, verdict}>} confirmed — підтвердження: verdict «правильно» | «хибно»
 * @returns {{code: 0|1|2, worse: string[], unverifiable: string[], numbers, lists, newPositives}}
 */
export function compare(base, head, list, confirmed = [], limits = LIMITS) {
  const worse = [];
  const unverifiable = [];
  const lists = { newPositives: [], rejected: [], newErrors: [], newMissing: [], lost: [], labels: [], crashes: [], offline: [], moved: [] };
  const verdicts = new Map(confirmed.map((c) => [c.key, c.verdict]));
  const numbers = {};

  const sections = [
    { name: 'amendments', title: 'перевірка змін', kinds: [['amendment', 'items']] },
    { name: 'references', title: 'перевірка посилань', kinds: [['element', 'items'], ['quote', 'quotes']] },
  ];
  for (const { name, title, kinds } of sections) {
    const want = list[name] || [];
    const before = new Map(base[name].cases.map((c) => [c.id, c]));
    const after = new Map(head[name].cases.map((c) => [c.id, c]));
    if (!want.length) unverifiable.push(`${title}: у списку немає жодної справи`);
    const gone = want.filter((c) => !before.has(c.id) || !after.has(c.id)).length;
    if (gone) unverifiable.push(`${title}: немає результату для ${gone} справ зі списку`);
    if (base[name].indexDate !== head[name].indexDate) unverifiable.push(`${title}: main і гілка перевірялися за різними переліками документів`);

    for (const c of want) {
      const a = before.get(c.id);
      const b = after.get(c.id);
      if (!a || !b) continue;
      if (b.error && !a.error) lists.crashes.push({ id: c.id, after: b.error });
      if (a.error && b.error) lists.offline.push({ id: c.id, after: `збій і в main: ${b.error}` });
      const from = a.error ? { items: [], quotes: [] } : a;
      const to = b.error ? { items: [], quotes: [] } : b;
      for (const [kind, field] of kinds) {
        const prev = from[field] || [];
        const next = to[field] || [];
        for (const x of extra(kind, prev, next)) {
          const key = confirmKey(kind, c.id, x);
          const row = { key, kind, id: c.id, before: near(prev, x), after: x };
          if (verdicts.get(key) === 'правильно') continue;
          (verdicts.get(key) === 'хибно' ? lists.rejected : lists.newPositives).push(row);
        }
        if (!b.error) for (const x of extra(kind, next, prev)) lists.lost.push({ kind, id: c.id, before: x, after: near(next, x) });
        // Те саме твердження, але про інший текст елемента (змінилися його межі) — не погіршення саме собою, лише показуємо.
        const { test, key } = POSITIVE[kind];
        const was = group(prev.filter(test), key);
        for (const x of next.filter(test)) {
          const same = was.get(key(x));
          if (same && x.hash && !same.some((y) => y.hash === x.hash)) lists.moved.push({ kind, id: c.id, before: same[0], after: x });
        }
      }
      // Кешу вистачило main, а гілці — ні: порівняти нічого.
      const off = (x) => (x.status || x.state) === 'offline';
      const more = count(to.items, off) - count(from.items, off);
      if (!a.error && !b.error && more > 0) lists.offline.push({ id: c.id, n: more, after: to.items.find(off) });
      if (name === 'amendments') {
        const errKey = (x) => `${x.line}|${x.raw}`;
        const had = new Set(from.items.filter(isError).map(errKey));
        for (const x of to.items.filter(isError)) if (!had.has(errKey(x))) lists.newErrors.push({ kind: 'amendment', id: c.id, before: near(from.items, x), after: x });
        for (const l of c.labels || []) {
          if (l.verdict !== 'справжня' || b.error) continue;
          const at = (items) => items.filter((x) => x.line === l.line);
          if (at(from.items).some(isError) && !at(to.items).some(isError)) lists.labels.push({ kind: 'amendment', id: c.id, before: at(from.items).find(isError), after: at(to.items)[0] || null });
        }
      } else {
        const missKey = (x) => `${x.line}|${x.nreg}|${x.ref}`;
        const had = new Set(from.items.filter((x) => x.state === 'missing').map(missKey));
        for (const x of to.items.filter((y) => y.state === 'missing')) if (!had.has(missKey(x))) lists.newMissing.push({ kind: 'element', id: c.id, before: near(from.items, x), after: x });
      }
    }

    const all = (side, field) => side[name].cases.flatMap((c) => c[field] || []);
    const row = (f, field = 'items') => [count(all(base, field), f), count(all(head, field), f)];
    const sum = (f) => [base, head].map((side) => side[name].cases.reduce((s, c) => s + (f(c) || 0), 0));
    numbers[name] =
      name === 'amendments'
        ? {
            справ: [base[name].cases.length, head[name].cases.length],
            інструкцій: row(() => true),
            'можна застосувати': row((x) => x.status === 'ok'),
            'перевірте елемент': row((x) => x.status === 'check_element'),
            помилки: row(isError),
            'не розпізнано': row(isManual),
            'не перевірено': row((x) => x.status === 'not_checked'),
            'бракує кешу': row((x) => x.status === 'offline'),
            'абзаців таблиць збігаються': sum((c) => c.table?.matched),
          }
        : {
            текстів: [base[name].cases.length, head[name].cases.length],
            'актів визначено': sum((c) => c.acts),
            'згадок не розпізнано': sum((c) => c.unresolved),
            є: row((x) => x.state === 'found'),
            НЕМАЄ: row((x) => x.state === 'missing'),
            'не перевірено': row((x) => x.state === 'unchecked'),
            'бракує кешу': row((x) => x.state === 'offline'),
            'цитат дослівно': row(POSITIVE.quote.test, 'quotes'),
          };
    const [off] = numbers[name]['бракує кешу'];
    const total = all(base, 'items').length;
    const share = limits.offlineShare[name];
    if (want.length && (!total || off / total > share)) {
      unverifiable.push(`${title}: у main не перевірено ${off} з ${total} — бракує кешу (межа ${Math.round(share * 100)} %)`);
    }
  }

  const up = ([a, b]) => b - a;
  const A = numbers.amendments;
  const R = numbers.references;
  const of = (kind, rows) => rows.filter((x) => x.kind === kind).length;
  const kinds = (rows) => [['amendment', '«можна застосувати»'], ['element', '«є»'], ['quote', '«дослівно»']].map(([k, label]) => [of(k, rows), label]).filter(([n]) => n).map(([n, label]) => `${label} — ${n}`).join(', ');
  const was = ([a, b]) => `${a} → ${b}`;
  if (lists.rejected.length) worse.push(`нові відповіді, які людина визнала хибними: ${kinds(lists.rejected)}`);
  if (lists.newPositives.length > limits.newPositive) worse.push(`нові непідтверджені відповіді: ${kinds(lists.newPositives)} (звірте з офіційним текстом)`);
  if (up(A.помилки) > limits.moreErrors) worse.push(`помилок у перевірці змін більше, ніж у main: ${was(A.помилки)}`);
  if (up(R.НЕМАЄ) > limits.moreMissing) worse.push(`«НЕМАЄ» більше, ніж у main: ${was(R.НЕМАЄ)}`);
  if (of('amendment', lists.lost) > limits.lostApplicable) worse.push(`зникло «можна застосувати»: ${of('amendment', lists.lost)} (межа ${limits.lostApplicable})`);
  if (of('element', lists.lost) > limits.lostFound) worse.push(`зникло «є»: ${of('element', lists.lost)} (межа ${limits.lostFound})`);
  if (up(A['не розпізнано']) > limits.moreUnrecognized) worse.push(`«не розпізнано» більше, ніж у main: ${was(A['не розпізнано'])} (межа +${limits.moreUnrecognized})`);
  if (lists.labels.length) worse.push(`зникли помилки, які людина визнала справжніми: ${lists.labels.length}`);
  if (lists.crashes.length) worse.push(`збої, яких немає в main: ${lists.crashes.length}`);
  const offline = lists.offline.filter((x) => x.n);
  if (offline.length) unverifiable.push(`гілці бракує кешу там, де main його вистачило: справ ${offline.length}, перевірок ${offline.reduce((s, x) => s + x.n, 0)}`);
  const both = lists.offline.length - offline.length;
  if (both) unverifiable.push(`збій і в main, і в гілці: справ ${both}`);

  return { code: worse.length ? 1 : unverifiable.length ? 2 : 0, worse, unverifiable, numbers, lists };
}
