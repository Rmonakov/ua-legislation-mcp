// Правила воріт (scripts/gate.mjs): що вважати погіршенням проти main. Лише обчислення — ні файлів, ні запусків.
//
// Машина не знає, чи нове «є» або «можна застосувати» правильне. Тому кожне нове — «непідтверджене», доки його не звірено
// з офіційним текстом і не записано у файл підтверджень. Так само підтверджують і нові помилки та «НЕМАЄ»: справжня помилка
// в проєкті — це користь, а не погіршення (рішення власника 16.12.2026; дух правила 8 у CLAUDE.md).

/** Межі. Перші три — обов'язкові; решта — запас на дрібні зміни розбору. Змінювати — лише через PR. */
export const LIMITS = {
  newPositive: 0, // нових непідтверджених «можна застосувати» / «є» / «дослівно»
  moreErrors: 0, // на скільки більше непідтверджених помилок check_amendments, ніж у main
  moreMissing: 0, // на скільки більше непідтверджених «НЕМАЄ» в check_references, ніж у main
  newWrong: 10, // скільки нових непідтверджених помилок чи нових «НЕМАЄ» допустимо, навіть якщо разом їх не побільшало
  lost: { amendment: 10, element: 10, quote: 2 }, // скільки «так» може зникнути
  softened: 10, // скільки помилок (і окремо «НЕМАЄ») може стати «перевірте» / «не розпізнано» / «не перевірено» чи зникнути
  moreUnrecognized: 10, // на скільки більше «не розпізнано»
  fewerChecks: 10, // на скільки менше інструкцій, згадок актів чи згаданих статей може бути у відповіді
  changed: { acts: 10, quotes: 3, warnings: 10 }, // скільки відповідей про акт чи цитату може стати іншими; скільки застережень при «так» — зникнути
  table: 50, // на скільки більше чи менше абзаців порівняльних таблиць може збігатися
  // Яка частка може лишитися неперевіреною, бо в кеші немає тексту акта. Корпус 16.12.2026: зміни — 0,6 %, посилання — 25 %.
  // Межа ловить зникнення кешу; саме охоплення ворота показують щоразу.
  offlineShare: { amendments: 0.05, references: 0.3 },
};

const ERRORS = new Set(['no_element', 'no_words', 'many_words', 'numbering']);
const STATUSES = new Set(['ok', 'check_element', 'unrecognized', 'unsupported', 'not_checked', 'offline', 'failed', ...ERRORS]);
const STATES = new Set(['found', 'missing', 'unchecked', 'offline', 'failed']);
const isError = (x) => ERRORS.has(x.status);
const isManual = (x) => x.status === 'unrecognized' || x.status === 'unsupported';
const isMissing = (x) => x.state === 'missing';
/** Збій коду, а не відповідь про акт. */
const isFailed = (x) => x.failed || (x.status || x.state) === 'failed';

/**
 * Твердження «так» і чого саме воно стосується. Те саме твердження — той самий рядок, акт, елемент і його текст (hash),
 * а для змін ще й та сама дія, слова (change) і однаковий результат (result). Будь-що інше — нове твердження.
 */
const POSITIVE = {
  amendment: { label: '«можна застосувати»', test: (x) => x.status === 'ok', key: (x) => [x.line, x.nreg, x.eId || x.element, x.op, x.change, x.hash, x.result].join('|') },
  element: { label: '«є»', test: (x) => x.state === 'found', key: (x) => [x.line, x.nreg, x.ref, x.eId, x.hash].join('|') },
  quote: { label: '«дослівно»', test: (x) => x.status === 'exact' || x.status === 'forms', key: (x) => [x.line, x.nreg, x.status, x.quote, x.hash].join('|') },
};

/** Усе, що можна підтвердити. Помилка чи «НЕМАЄ» — твердження про певну редакцію акта (тексту елемента може й не бути). */
const CLAIMS = {
  ...POSITIVE,
  error: { label: 'помилка', key: (x) => [x.line, x.nreg, x.eId || x.element, x.op, x.change, x.status, x.hash, x.edition].join('|') },
  missing: { label: '«НЕМАЄ»', key: (x) => [x.line, x.nreg, x.ref, x.edition].join('|') },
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

/** Відповіді, яких не було: інша відповідь про те саме місце, нове місце або місце, про яке більше не сказано нічого. */
function differences(a, b, place, answer) {
  const full = (x) => [place(x), answer(x)].join('|');
  const gone = group(extra(b, a, full), place);
  const out = extra(a, b, full).map((after) => ({ before: gone.get(place(after))?.shift() || null, after }));
  return [...out, ...[...gone.values()].flat().map((before) => ({ before, after: null }))];
}

/** Чого в b більше, ніж в a (однакові рахуються поштучно). */
function extra(a, b, key) {
  const had = group(a, key);
  return [...group(b, key)].flatMap(([k, xs]) => xs.slice(had.get(k)?.length || 0));
}

/**
 * Те саме, але спершу — ті, яких у a немає і за повним ключем (у рядку може бути кілька помилок), і кожна — з номером
 * серед однакових у b (для ключа підтвердження).
 */
function newClaims(a, b, place, key) {
  const places = group(a, place);
  const keys = new Set(a.map(key));
  const seen = new Map();
  const nth = new Map(b.map((x) => [x, seen.set(key(x), (seen.get(key(x)) || 0) + 1).get(key(x))]));
  return [...group(b, place)].flatMap(([k, xs]) => {
    const more = Math.max(0, xs.length - (places.get(k)?.length || 0));
    return [...xs.filter((x) => !keys.has(key(x))), ...xs.filter((x) => keys.has(key(x))).reverse()].slice(0, more).map((x) => [x, nth.get(x)]);
  });
}

const textOf = (x) => x.raw ?? x.ref ?? x.quote ?? x.mention;
/** Що інша версія каже про те саме місце: той самий текст у рядку, інакше — будь-що з цього рядка (для прикладів у звіті). */
const near = (xs, x) => xs.find((y) => y.line === x.line && textOf(y) === textOf(x) && y.change === x.change) || xs.find((y) => y.line === x.line) || null;
const byLine = (x) => x.line;

/**
 * Ключ підтвердження: справа, саме твердження разом із відбитком тексту елемента і його номер серед однакових.
 * Тому запис про одну відповідь не покриває другої такої самої.
 */
export const confirmKey = (kind, id, x, n = 1) => `${[kind, id, CLAIMS[kind].key(x)].join('|')}#${n}`;

/** «хибно» діє на всі однакові твердження, «правильно» — лише на те, про яке запис. */
function verdictsOf(confirmed) {
  const same = (key) => key.replace(/#\d+$/, '');
  const right = new Set(confirmed.filter((c) => c.verdict === 'правильно').map((c) => c.key));
  const wrong = new Set(confirmed.filter((c) => c.verdict === 'хибно').map((c) => same(c.key)));
  return (key) => (wrong.has(same(key)) ? 'хибно' : right.has(key) ? 'правильно' : null);
}

const count = (items, f) => items.filter(f).length;
const duplicates = (cases) => cases.length - new Set(cases.map((c) => c.id)).size;

const SECTIONS = [
  { name: 'amendments', title: 'перевірка змін', kinds: [['amendment', 'items']] },
  { name: 'references', title: 'перевірка посилань', kinds: [['element', 'items'], ['quote', 'quotes']] },
];

/**
 * Порівнює результати main (base) і гілки (head).
 * @param {{amendments: {cases}, references: {cases}}} base, head — вивід eval-*.mjs --json
 * @param {{amendments: Array, references: Array}} list — список справ (щоб помітити втрачені справи і взяти розмітку)
 * @param {Array<{key, verdict}>} confirmed — підтвердження: verdict «правильно» | «хибно»
 * @returns {{code: 0|1|2, worse: string[], unverifiable: string[], numbers, lists}}
 */
export function compare(base, head, list, confirmed = [], limits = LIMITS) {
  const worse = [];
  const unverifiable = [];
  const lists = { rejected: [], newPositives: [], newErrors: [], newMissing: [], softErrors: [], softMissing: [], lost: [], labels: [], warnings: [], acts: [], quotes: [], crashes: [], offline: [] };
  const verdict = verdictsOf(confirmed);
  const real = { error: 0, missing: 0 }; // нові помилки й «НЕМАЄ», підтверджені як справжні
  const numbers = {};

  for (const { name, title, kinds } of SECTIONS) {
    const want = list[name] || [];
    if (!want.length) unverifiable.push(`${title}: у списку немає жодної справи`);
    if ([want, base[name].cases, head[name].cases].some(duplicates)) unverifiable.push(`${title}: є справи з однаковим позначенням — їх не розрізнити`);
    const before = new Map(base[name].cases.map((c) => [c.id, c]));
    const after = new Map(head[name].cases.map((c) => [c.id, c]));
    const gone = count(want, (c) => !before.has(c.id) || !after.has(c.id));
    if (gone) unverifiable.push(`${title}: немає результату для ${gone} справ зі списку`);
    if (base[name].indexDate !== head[name].indexDate) unverifiable.push(`${title}: main і гілка перевірялися за різними переліками документів`);

    for (const c of want) {
      const a = before.get(c.id);
      const b = after.get(c.id);
      if (!a || !b) continue;
      if (a.error) {
        lists.offline.push({ id: c.id, after: `збій у main: ${a.error}${b.error ? `; у гілці: ${b.error}` : ''}` });
        continue; // порівняти нема з чим — це «не вдалося перевірити»
      }
      if (b.error) {
        lists.crashes.push({ id: c.id, after: b.error });
        continue;
      }
      const errors = name === 'amendments';
      const wrongKind = errors ? 'error' : 'missing';
      const [wrong, positive, newWrong, soft] = errors ? [isError, POSITIVE.amendment.test, lists.newErrors, lists.softErrors] : [isMissing, POSITIVE.element.test, lists.newMissing, lists.softMissing];
      const wrongA = a.items.filter(wrong);
      const wrongB = b.items.filter(wrong);
      const realAt = []; // рядки з підтвердженими помилками: «так» там зникло слушно
      for (const [x, n] of newClaims(wrongA, wrongB, (y) => [y.line, errors ? y.status : y.ref].join('|'), CLAIMS[wrongKind].key)) {
        const full = confirmKey(wrongKind, c.id, x, n);
        const v = verdict(full);
        if (v === 'правильно') {
          real[wrongKind]++;
          realAt.push(x);
        } else (v === 'хибно' ? lists.rejected : newWrong).push({ key: full, kind: wrongKind, id: c.id, before: near(a.items, x), after: x });
      }

      for (const [kind, field] of kinds) {
        const { test, key } = POSITIVE[kind];
        const prev = a[field].filter(test);
        const next = b[field].filter(test);
        const had = group(prev, key);
        for (const [k, xs] of group(next, key)) {
          const old = had.get(k) || [];
          xs.forEach((x, i) => {
            if (i < old.length) return;
            const full = confirmKey(kind, c.id, x, i + 1);
            const v = verdict(full);
            if (v !== 'правильно') (v === 'хибно' ? lists.rejected : lists.newPositives).push({ key: full, kind, id: c.id, before: near(a[field], x), after: x });
          });
          const warned = (ys) => count(ys, (y) => y.warn);
          if (warned(old) > warned(xs)) lists.warnings.push({ id: c.id, before: old.find((y) => y.warn), after: xs.find((y) => !y.warn) || null });
        }
        // Зникло — коли «так» у цьому рядку стало менше (інше «так» на тому самому місці — серед нових).
        const replaced = group(field === 'items' ? realAt : [], byLine);
        for (const x of extra(next, prev, byLine)) if (!replaced.get(x.line)?.pop()) lists.lost.push({ kind, id: c.id, before: x, after: near(b[field], x) });
      }
      for (const field of ['items', 'acts']) {
        if (count(b[field] || [], isFailed) <= count(a[field] || [], isFailed)) continue;
        const x = b[field].find(isFailed);
        lists.crashes.push({ id: c.id, before: near(a[field], x), after: x });
        break;
      }
      const isOffline = (x) => (x.status || x.state) === 'offline';
      const offline = count(b.items, isOffline) - count(a.items, isOffline);
      if (offline > 0) lists.offline.push({ id: c.id, n: offline, after: b.items.find(isOffline) });

      // Помилка стала «так» — це вже серед нових тверджень; тут — коли про неї просто перестали казати.
      const gained = group(extra(a.items.filter(positive), b.items.filter(positive), byLine), byLine);
      for (const x of extra(wrongB, wrongA, byLine)) if (!gained.get(x.line)?.pop()) soft.push({ id: c.id, before: x, after: near(b.items, x) });

      if (errors) {
        for (const l of c.labels || []) {
          const at = (items) => items.filter((x) => x.line === l.line);
          if (l.verdict === 'справжня' && at(a.items).some(isError) && !at(b.items).some(isError)) lists.labels.push({ id: c.id, before: at(a.items).find(isError), after: at(b.items)[0] || null });
        }
      } else {
        // Який це акт, його статус і скільки до нього зауважень. Нове «визначено» — теж твердження; слова зауважень можуть мінятися.
        for (const d of differences(a.acts, b.acts, (x) => [x.line, x.mention].join('|'), (x) => [x.nreg, x.status, x.notes.length].join('|'))) lists.acts.push({ id: c.id, ...d });
        const quotes = differences(a.quotes, b.quotes, (x) => [x.line, x.quote].join('|'), (x) => [x.nreg, x.status].join('|'));
        for (const d of quotes) if (!d.after || !POSITIVE.quote.test(d.after)) lists.quotes.push({ id: c.id, ...d }); // нове «дослівно» — вище
      }
    }

    const row = (f, field = 'items') => [base, head].map((side) => side[name].cases.reduce((s, c) => s + count(c[field] || [], f), 0));
    const sum = (f) => [base, head].map((side) => side[name].cases.reduce((s, c) => s + (f(c) || 0), 0));
    const known = name === 'amendments' ? (x) => STATUSES.has(x.status) : (x) => STATES.has(x.state);
    const strange = row((x) => !known(x)).reduce((s, n) => s + n, 0);
    if (strange) unverifiable.push(`${title}: ${strange} відповідей зі статусом, якого ворота не знають, — доповніть scripts/lib/gate-compare.mjs`);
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
            'інша помилка': row((x) => x.status === 'failed'),
            'абзаців таблиць збігаються': sum((c) => c.table?.matched),
          }
        : {
            текстів: [base[name].cases.length, head[name].cases.length],
            'актів визначено': row(() => true, 'acts'),
            'актів із зауваженнями': row((x) => x.notes.length > 0, 'acts'),
            'згадок не розпізнано': sum((c) => c.unresolved),
            'статей і пунктів': row(() => true),
            є: row((x) => x.state === 'found'),
            НЕМАЄ: row(isMissing),
            'не перевірено': row((x) => x.state === 'unchecked'),
            'бракує кешу': row((x) => x.state === 'offline'),
            'інша помилка': row((x) => x.state === 'failed'),
            'цитат дослівно': row(POSITIVE.quote.test, 'quotes'),
            'цитат із зауваженнями': row((x) => !POSITIVE.quote.test(x) && x.status !== 'not_checked', 'quotes'),
            'цитат не перевірено': row((x) => x.status === 'not_checked', 'quotes'),
          };
    const [off] = numbers[name]['бракує кешу'];
    const [total] = row(() => true);
    if (want.length && (!total || off / total > limits.offlineShare[name])) {
      unverifiable.push(`${title}: у main не перевірено ${off} з ${total} — бракує кешу (межа ${Math.round(limits.offlineShare[name] * 100)} %)`);
    }
  }

  const A = numbers.amendments;
  const R = numbers.references;
  const up = ([a, b]) => b - a;
  const was = ([a, b]) => `${a} → ${b}`;
  const of = (kind, rows) => count(rows, (x) => x.kind === kind);
  const byKind = (rows) => Object.entries(CLAIMS).map(([k, { label }]) => [of(k, rows), label]).filter(([n]) => n).map(([n, label]) => `${label} — ${n}`).join(', ');
  const over = (value, limit, message) => {
    if (value > limit) worse.push(message);
  };

  over(lists.rejected.length, 0, `нові відповіді, які людина визнала хибними: ${byKind(lists.rejected)}`);
  // Місце те саме й раніше теж було «так», але елемент, його межі чи результат зміни — інші.
  const changed = count(lists.newPositives, ({ before: x, after: y }) => x && (x.status || x.state) === (y.status || y.state) && textOf(x) === textOf(y));
  over(
    lists.newPositives.length,
    limits.newPositive,
    `нові непідтверджені відповіді: ${byKind(lists.newPositives)}${changed ? `; з них ${changed} — «так» було й раніше, але елемент, його текст чи результат зміни тепер інший` : ''} (звірте з офіційним текстом)`,
  );
  const said = (n) => (n ? `, з них підтверджено ${n}` : '');
  over(up(A.помилки) - real.error, limits.moreErrors, `помилок у перевірці змін більше, ніж у main: ${was(A.помилки)}${said(real.error)} (звірте нові з офіційним текстом)`);
  over(up(R.НЕМАЄ) - real.missing, limits.moreMissing, `«НЕМАЄ» більше, ніж у main: ${was(R.НЕМАЄ)}${said(real.missing)} (звірте нові з офіційним текстом)`);
  over(lists.newErrors.length, limits.newWrong, `нових помилок у перевірці змін: ${lists.newErrors.length} (межа ${limits.newWrong})`);
  over(lists.newMissing.length, limits.newWrong, `нових «НЕМАЄ»: ${lists.newMissing.length} (межа ${limits.newWrong})`);
  over(lists.softErrors.length, limits.softened, `помилки в перевірці змін більше не показано як помилки: ${lists.softErrors.length} (межа ${limits.softened})`);
  over(lists.softMissing.length, limits.softened, `«НЕМАЄ» більше не показано: ${lists.softMissing.length} (межа ${limits.softened})`);
  for (const [kind, { label }] of Object.entries(POSITIVE)) over(of(kind, lists.lost), limits.lost[kind], `зникло ${label}: ${of(kind, lists.lost)} (межа ${limits.lost[kind]})`);
  over(up(A['не розпізнано']), limits.moreUnrecognized, `«не розпізнано» більше, ніж у main: ${was(A['не розпізнано'])} (межа +${limits.moreUnrecognized})`);
  const mentions = R['актів визначено'].map((n, i) => n + R['згадок не розпізнано'][i]);
  for (const [what, pair] of [['інструкцій змін', A.інструкцій], ['згадок актів', mentions], ['статей і пунктів', R['статей і пунктів']]]) {
    over(-up(pair), limits.fewerChecks, `у відповіді менше ${what}, ніж у main: ${was(pair)} (межа −${limits.fewerChecks})`);
  }
  over(lists.warnings.length, limits.changed.warnings, `зникли застереження при відповідях «так»: ${lists.warnings.length} (межа ${limits.changed.warnings})`);
  over(lists.acts.length, limits.changed.acts, `інша відповідь про акт (який це акт, статус, зауваження): згадок ${lists.acts.length} (межа ${limits.changed.acts})`);
  over(lists.quotes.length, limits.changed.quotes, `інша відповідь про цитату: ${lists.quotes.length} (межа ${limits.changed.quotes})`);
  const tables = A['абзаців таблиць збігаються'];
  over(Math.abs(up(tables)), limits.table, `у порівняльних таблицях збігається інша кількість абзаців: ${was(tables)} (межа ±${limits.table})`);
  over(lists.labels.length, 0, `зникли помилки, які людина визнала справжніми: ${lists.labels.length}`);
  over(lists.crashes.length, 0, `збої, яких немає в main: справ ${lists.crashes.length}`);
  const offline = lists.offline.filter((x) => x.n);
  if (offline.length) unverifiable.push(`гілці бракує кешу там, де main його вистачило: справ ${offline.length}, перевірок ${offline.reduce((s, x) => s + x.n, 0)}`);
  if (lists.offline.length > offline.length) unverifiable.push(`збій у main, порівняти нема з чим: справ ${lists.offline.length - offline.length}`);

  return { code: worse.length ? 1 : unverifiable.length ? 2 : 0, worse, unverifiable, numbers, lists };
}
