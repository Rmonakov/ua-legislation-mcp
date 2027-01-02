// Інструмент check_project (задача 102): перевірка проєкту акта одним викликом. Форму відповіді погодив власник 16.12.2026.
// Сам модуль нічого не перевіряє: він викликає check_amendments, check_references і check_amendment_effects в одному ліміті часу
// і розкладає кожну їхню знахідку в один із трьох розділів — «Виправити», «Перевірити самостійно», «Без зауважень».
// Правило 8: те, що прочитають у «Без зауважень», удруге не перевіряють, тож кожен сумнів — у «Перевірити самостійно».

import { findWords } from './amendments.js';
import { PER_ACT_LIMIT, TOTAL_LIMIT, checkAmendmentEffects, effectsView, twinNote } from './amendment-effects.js';
import { checkAmendments, reportView as amendmentsView, settleOutage } from './check-amendments.js';
import { checkReferences, coverageOf, resolveMention, reportView as referencesView } from './check-references.js';
import { fmtDate, siteLink } from './format.js';
import { titleKey } from './index-store.js';
import { missedChanges } from './missed-changes.js';
import { closestDiff, quoteParts, tokenize } from './quotes.js';
import { stopOf } from './rada-client.js';
import { refusalReason } from './portal-pause.js';
import { Copies, cardCopy, copiedAct, copiesLine, copyMark, copyWords, downAdvice, downWhy, fullCopies, isOutage, refusalShort, savedWord, staleMark, whenUp } from './saved-copy.js';
import { childrenNamed, containerValue, displayNum, locate, nodeLabel, normalizeNum, ordinalValue, parseReference, plainPath } from './structure.js';

/** Скільки показувати в тексті відповіді; решту пораховано в тексті й повністю наведено в structuredContent. */
const SHOW_HITS = 3;
const SHOW_TABLE = 5;
const SHOW_CLEAN = 5;
const SHOW_LIST = 5;
const SHOW_ACTS = 15;
const SHOW_EXAMPLES = 3;
const SHOW_RANGES = 12;

/**
 * Усі поля, які повертають три перевірки, і де кожне видно у звіті. Це не довідка, а запобіжник: поле з непорожнім значенням,
 * якого тут немає, означає застереження, якого звіт не вміє показати, — такий елемент, зміна, цитата чи акт ніколи не
 * потрапляє в «Без зауважень», а йде в «Перевірити самостійно» (unknownNote). Додаєш поле в перевірку — додай і сюди, і в звіт.
 */
export const REPORT_FIELDS = {
  // check_references: згаданий елемент
  element: {
    ref: 'місце', found: '«статті й пункти є» / «немає»', path: '—', eId: '—', text: 'приклад до лічби абзаців', error: '«Виправити» або «сервер не перевірив»',
    suspended: '«Дію норми зупинено»', countNote: '«Лічба абзаців» чи «Лічба частин»', count: '«Лічба абзаців» чи «Лічба частин» (коротко, чим непевна)', unverifiable: '«Посилання, які сервер не перевірив»', inDoc: '—', cutTail: '«Цитати, які сервер не звірив» (лише коли цитата — з рядка після пункту)', fusedSup: '«Номер без маленької цифри»', bareArticle: '—', noArticles: '«Посилання, які сервер не перевірив»', unclear: '«Посилання, які сервер не перевірив» (докладно — в error)', lostSup: '«Посилання, які сервер не перевірив» (можливий номер)', lostSupBoth: '— (те саме, що lostSup; різне лише речення в довідці)',
  },
  // check_references: згадка акта
  mention: {
    kind: '—', start: '—', end: '—', line: 'місце', raw: 'місце', issuer: '—', date: '—', num: '—', title: 'зауваження до назви', minjust: 'зауваження до реєстрації',
    elements: 'елементи', elementsRaw: '«перелік довгий»', elementsUncertain: '«сервер не перевірив»', elementsMore: '«перелік довгий»', elementsAnnex: '«додатків … не шукає»', elementsUnread: '«частину посилання не прочитано»', elementsDigits: '—', elementsStray: '—', elementsStrayNote: '«число … не перевірено»', unsure: '«не розпізнав» (причина — в reason)',
    elementsDoc: '—', elementsDocUnsure: '—', elementsDocFull: '—', approvedDocs: '—', approvedFull: '—', anaphor: '«Скорочені назви актів»', aliasOf: '«Скорочені назви актів»', aliasName: '«Скорочені назви актів»', codeCandidates: '—', titleFromCode: '—', gazette: '—',
  },
  // check_references: який це акт
  resolved: { state: '«не розпізнав»', doc: '—', via: '«Скорочені назви актів»', candidates: '«можливо: …»', reason: '«не розпізнав»', issues: '«Виправити» або «Реєстрація в Мін’юсті»' },
  // check_references: цитата
  quote: {
    status: 'розділ', where: '«є в іншому місці»', short: '«такого виразу немає»', forms: '«Цитати збігаються не в усіх словах»', exact: '«крім форм слів»', diff: '«У проєкті … Офіційно …»', needOld: '—',
    oldSkipped: '«повторіть перевірку»', oldError: '«попередню редакцію отримати не вдалося»', oldEdition: '«був у редакції від …»', oldMatch: '«крім форм слів»', oldStale: '«за збереженим текстом від …»', changedIn: '«його змінено …»', reason: '«не звірив»',
  },
  refAct: {
    nreg: '—', doc: '—', rows: '—', needsText: '—', summary: 'стан, назва, майбутні редакції', edition: '«За якими текстами перевірено»',
    noEditionAtDate: '«Не перевірено»', skipped: '«Не перевірено»', error: '«Не перевірено»', conflict: '«Не перевірено» — причина в error',
  },
  // check_amendments: результат зміни
  change: {
    n: '—', status: 'розділ', ok: 'розділ', label: 'розділ', problems: 'текст пункту', ref: '«у чинному тексті це …»', eId: '—', path: '—', oldText: '«Чинний текст»', newText: '«Після зміни»',
    edit: '—', placeEdit: '—', info: '«номер звільняє сам проєкт»', warning: 'розділ (status check_element)', edition: '«За якими текстами перевірено»', excludedCount: 'текст пункту (problems)', wholeCount: 'текст пункту (problems)', partsCount: 'текст пункту (problems)', placeDoubt: 'текст пункту (problems)', remap: '—',
    docNote: '«не певен, що це той документ» (пункт на документ; у помилках — наприкінці)', docUnsure: '«не певен, що це той документ» (обидві назви)',
    shadowApplied: '«їх уже змінює попередня зміна»', numNote: 'текст пункту (problems; у помилках — наприкінці)', skipNote: 'текст пункту (problems); кілька — одним пунктом', tornNums: '—',
  },
  amendAct: {
    nreg: '—', doc: '—', list: '—', issues: '«Виправити»', blocks: 'таблиця', skipped: '«Не перевірено»', summary: 'стан, назва', edition: '«За якими текстами перевірено»', noEdition: '«Не перевірено»',
    structure: '—', results: 'зміни', future: '«Майбутня редакція»', error: '«Не перевірено»', unapplied: '«нову редакцію до змін, яких сервер не вніс, не звірено»',
  },
  future: { edition: '—', outdated: '«збережений текст цієї редакції застарів»', label: 'заголовок пункту', changed: '«змінюється»', missing: '«у ній уже немає»', unparsed: '«не вдалося порівняти»', error: '«не встигли / не вдалося порівняти»', stale: '«у збереженому тексті така сама»', more: '«є ще пізніші редакції»' },
  tableBlock: { checked: '«збігаються X з Y»', matched: '«збігаються X з Y»', items: 'рядки таблиці', noColumns: '«звірка приблизна»' },
  tableItem: { line: 'рядок', side: 'колонка', text: 'приклад', against: '«Після змін» / «Офіційно»', status: '«не збігаються», «не зіставлено», «не звірено»', official: 'приклад', fragment: 'приклад' },
  // Верхній рівень трьох відповідей — як їх повертає перевірка і як бачать програми (reportView).
  references: {
    date: 'дата редакцій', rows: 'згадки', acts: 'акти', quotes: 'цитати', selfRefs: '«посилання на сам проєкт»', drafts: '«згадки інших проєктів»', euActs: '«Акти ЄС»', indexDate: '«станом на …»', coverage: '«Отримано текст»', outage: '«портал Ради зараз не відповідає»',
  },
  referencesView: {
    summaryText: '— (довідка окремого інструмента)', date: 'дата редакцій', mentions: '—', acts: '—', checkedActs: '—', items: 'згадки', unresolved: '«не розпізнав»', selfRefs: '«посилання на сам проєкт»', drafts: '«згадки інших проєктів»',
    euActs: '«Акти ЄС»', future: '«Майбутня редакція»', quotes: 'цитати', skipped: '«Не перевірено»', indexDate: '«станом на …»', summary: '— (лічильники тих самих записів)', outage: '«портал Ради зараз не відповідає»',
  },
  amendments: { stopReason: '«ліміт порталу»', outage: '«портал Ради зараз не відповідає»', date: 'дата редакцій', table: 'таблиця', instructions: '—', results: 'зміни', acts: 'акти', unresolvedActs: '«акт не визначено»', indexDate: '«станом на …»' },
  amendmentsView: {
    date: 'дата редакцій', total: 'підсумок', ok: '—', warnings: '—', docWarnings: '«не певен, що це той документ» (зміни)', placeWarnings: '«не певен, що це те місце» (зміни)', errors: '—', notChecked: '—', unrecognizedCount: '—', effects: '—', acts: 'акти', items: 'зміни', unrecognized: 'нерозібрані зміни',
    unresolvedActs: '«акт не визначено»', table: 'таблиця', indexDate: '«станом на …»', outage: '«портал Ради зараз не відповідає»', copies: 'перший рядок і позначки «за збереженою копією»',
  },
  table: { blocks: 'таблиця', unresolved: '«не визначив акт»', wide: '«з кількома колонками»', orphans: '«до першої назви акта»', orphanParas: '«до першої назви акта»', orphanMarks: '— («Виключити», «Рядок відсутній»: звіряти нічого)', pdfLike: '«скопійована з PDF»' },
  tableView: { blocks: 'таблиця', unresolved: '«не визначив акт»', wide: '«з кількома колонками»', orphans: '«до першої назви акта»' },
  effects: { date: 'дата редакцій', rep: 'зміни', acts: 'акти', stopReason: '«ліміт порталу»', stopKind: '«ліміт порталу»', outage: '«портал Ради зараз не відповідає»', limits: '—' },
  effectsView: {
    date: 'дата редакцій', targets: '—', hits: '—', selfHits: '—', relativeHits: '«схоже, посилається»', acts: 'акти', instructions: '—', notChecked: 'зміни', annexed: 'зміни (annexed)', unverified: '«чи посилаються… теж не перевірено»', stopReason: '«ліміт порталу»', outage: '«портал Ради зараз не відповідає»', limits: '—', copies: 'перший рядок і позначки «за збереженою копією»',
  },
  effectAct: {
    nreg: '—', title: '—', status: '—', edition: '«За якими текстами перевірено»', link: '—', notChecked: '«Не перевірено»', targets: 'посилання на елементи', linked: '«Посилання з інших актів»', complete: '«без зауважень» лише коли так', copy: 'позначки «за збереженою копією»',
    byCopy: 'позначки «за збереженою копією»', seenAll: '«Посилання з інших актів» (повноту рахує сам звіт)',
  },
  // check_amendment_effects
  linked: {
    state: '«інших актів сервер не переглядав»', inLinks: '«у відкритому переліку — …»', inCard: '«у картці акта … — …»', listIncomplete: '«у картці акта …»', cardUnknown: '«перелік може бути неповним»', notInIndex: '«нових актів …»',
    inactive: '«нечинних не переглядали»', eligible: '«переглянуто X з Y»', reviewed: '«переглянуто X з Y»', notReviewedTime: '«не встигли»', notReviewedStopped: '«через ліміт порталу»', overLimit: '«понад межу перегляду»', errors: '«не вдалося отримати»',
  },
};
const unknownFields = (kind, x) => Object.keys(x || {}).filter((k) => !Object.hasOwn(REPORT_FIELDS[kind], k) && x[k] != null && x[k] !== false && x[k] !== '' && !(Array.isArray(x[k]) && !x[k].length));
/** Застереження, якого звіт не знає, — словами для людини; '' — таких немає. */
const unknownNote = (kind, x) => {
  const said = unknownFields(kind, x).map((k) => x[k]);
  // Перелік — це рядки або записи з рядками: «[{line, note}]».
  const texts = (y) => (typeof y === 'string' ? [y] : Array.isArray(y) ? y.flatMap(texts) : y && typeof y === 'object' ? Object.values(y).filter((z) => typeof z === 'string') : []);
  return said.length ? `сервер має до цього застереження${firstOf(said.flatMap(texts).map((y) => `: ${noDot(short(noTools(y), 260))}`), SHOW_LIST, '')}` : '';
};

// ─── Запуск ────────────────────────────────────────────────────────────────

/** Майбутню редакцію не порівняно, бо не вистачило часу (futureCheck у check-amendments.js). */
const LATE = /\(час\)/u;


/**
 * Клієнт порталу на один спільний виклик: рахує звернення до порталу і після відмови через ліміт більше його не смикає —
 * решта перевірок бере лише кеш.
 */
function meter(client) {
  // stop — більше в порталу нічого не просимо; paused — портал не віддає лише текстів, а картки ще можна просити.
  const m = { fetched: 0, stop: null, paused: null, errors: new Map(), failed: new Map() };
  const guard = async (what, cached, call) => {
    if (!cached) {
      if (m.stop) throw m.stop;
      m.fetched++;
    }
    try {
      const got = await call();
      if (got.stale?.stop) m.stop = got.stale.stop; // свіжого тексту портал не дав і далі питати його не слід, хоч старий текст і є
      return got;
    } catch (err) {
      const stop = stopOf(err);
      if (stop) m.stop = stop;
      else if (err?.kind === 'rate_limited') m.paused = err;
      m.errors.set(String(err?.message || err), err);
      m.failed.set(what, err);
      throw err;
    }
  };
  const peek = (nreg, opts) => client.peekCard(nreg, opts?.copies); // зі збереженої копії (портал не відповідає) — теж без запиту
  m.client = {
    peekCard: (nreg, copies) => client.peekCard(nreg, copies),
    hasText: (nreg, edition, down) => client.hasText(nreg, edition, down),
    estimateWaitMs: (requests) => client.estimateWaitMs?.(requests) ?? 0,
    getCard: (nreg, opts) => guard(nreg, Boolean(peek(nreg, opts)), () => client.getCard(nreg, opts)),
    getText: (nreg, edition, opts) => guard(`${nreg}@${edition}`, Boolean(peek(nreg, opts)) && (client.hasText(nreg, edition, opts?.copies?.downTexts) || Boolean(peek(nreg, opts).savedCopy)), () => client.getText(nreg, edition, opts)),
  };
  /** Те саме, але лише з диска: чого там немає, на те — помилка, яку портал уже дав у цьому виклику, а не новий запит. */
  const onDisk = (what, cached, call, refusal) => (cached ? call() : Promise.reject(m.failed.get(what) ?? refusal));
  m.offline = (refusal) => ({
    ...m.client,
    getCard: (nreg, opts) => onDisk(nreg, Boolean(peek(nreg, opts)), () => client.getCard(nreg, opts), refusal),
    getText: (nreg, edition, opts) => onDisk(`${nreg}@${edition}`, client.hasText(nreg, edition), () => client.getText(nreg, edition, opts), refusal),
  });
  return m;
}

/**
 * Параметри — як у checkAmendments і checkAmendmentEffects. budgetMs — один на весь виклик: зміни → посилання → наслідки,
 * кожній наступній перевірці — те, що лишилося. Узяти акт понад бюджет («перший — завжди») можна лише раз на виклик.
 */
export async function checkProject({
  text, table = null, date = null, client, index, links = null, linksState = 'ready', dicts = null, budgetMs = 40000,
  onProgress = () => {}, now = () => Date.now(),
}) {
  const started = now();
  const left = () => {
    const ms = budgetMs - (now() - started);
    return ms > 0 ? ms : -1;
  };
  const portal = meter(client);
  const stage = (k) => (done, total, message) => onProgress(k * 100 + Math.round((100 * done) / (total || 1)), 300, message);
  const copies = new Copies({ listed: !date });
  const common = { date, client: portal.client, index, dicts, copies, now };
  let rep = await checkAmendments({ ...common, text, table, budgetMs, onProgress: stage(0) });
  const { textsRefused, silent: wasDown } = copies;
  copies.resume(); // портал не віддає лише текстів — стан і назви згаданих актів звіряємо за свіжими картками, як і без змін
  const refs = await checkReferences({ ...common, text, budgetMs: left(), mayOverrun: !portal.fetched, onProgress: stage(1) });
  const refusal = copies.refused ?? textsRefused;
  copies.noTexts(refusal); // наслідки змін — знову зі збереженого: текстів портал не віддає
  // Зміни до акта перевірено за збереженою карткою, а свіжа вже є: у ній може бути новіша редакція чи інший статус. Або на зміни до акта не вистачило часу,
  // а тепер портал відмовив чи перестав відповідати (#299): чекати його марно. Перевіряємо зміни ще раз — лише з диска. Чого на диску немає, після збою
  // лишається «не вистачило часу»: помилка, яку портал дав на інший акт, — не про цей.
  const nowDown = !refusal && !wasDown && copies.silent;
  if ((refusal || nowDown) && [...rep.acts.values()].some((a) => a.skipped === 'time' || (refusal && cardCopy(a.summary?.copy) && client.peekCard(a.nreg)))) {
    const first = rep;
    if (nowDown) {
      copies.late();
      for (const a of first.acts.values()) if (a.skipped === 'time') copies.rescued.add(a.nreg);
    }
    rep = await checkAmendments({ ...common, ...(nowDown ? { savedOnly: true } : { client: portal.offline(refusal) }), text, table, budgetMs: Infinity });
    // Чого немає на диску, на те вдруге відповідь одна — відмова. Причину, відому з першого разу (404, на дату акта ще не було), лишаємо.
    // Після збою те саме й з уже перевіреним: щойно прочитаного могло й не записатися на диск.
    const known = (nreg) => {
      const [was, a] = [first.acts.get(nreg), rep.acts.get(nreg)];
      return (a?.skipped && (was?.error || was?.noEdition)) || (nowDown && was?.results && !a?.results);
    };
    rep.results = rep.results.map((x) => (known(x.nreg) && first.results.find((y) => y.ins.n === x.ins.n)) || x);
    if (nowDown && rep.table) rep.table.blocks = rep.table.blocks.map((b, k) => (known(b.nreg) ? first.table.blocks[k] : b));
    for (const [nreg, a] of first.acts) if (known(nreg)) rep.acts.set(nreg, a);
    // Майбутні редакції так само: чому не порівняно з першого разу, знаємо точніше.
    if (nowDown) for (const a of rep.acts.values()) a.future = a.future?.map((f) => (LATE.test(f.error || '') && first.acts.get(a.nreg)?.future?.find((x) => x.label === f.label)) || f);
  }
  const eff = await checkAmendmentEffects({ ...common, text, rep, links, linksState, budgetMs: left(), mayOverrun: !portal.fetched, onProgress: stage(2) });
  onProgress(300, 300, 'Готово');
  // Відмову покрили копії, тож помилки не дістала жодна перевірка, а щось через неї чи через брак часу до неї не перевірено — причину називаємо й тоді.
  const acts = [...rep.acts.values(), ...refs.acts.values()];
  const undone = acts.some((a) => a.skipped || a.future?.some((f) => LATE.test(f.error || ''))) || eff.acts.some((e) => e.linked?.stopped || e.linked?.skipped)
    || refs.quotes.some((q) => q.result.oldSkipped || q.result.oldError === copies.refused?.message);
  const stop = portal.stop ?? (copies.refused && undone ? copies.refused : portal.paused);
  // Після відмови «повторіть перевірку» не радимо й для актів, на які не вистачило часу ще до неї.
  if (stopOf(stop)) for (const a of acts) if (a.skipped === 'time') a.skipped = stopOf(stop).message;
  // Портал міг перестати відповідати чи запрацювати вже після першої з трьох перевірок: порада в усьому звіті — за останньою його відповіддю (#299).
  const outage = stopOf(stop) ? false : copies.state;
  settleOutage(rep, outage);
  refs.outage = outage;
  eff.outage = outage;
  return { text, table, date, rep, refs, eff, stop, outage, errors: portal.errors, index, dicts };
}

// ─── Слова: відмінки елементів і документів ────────────────────────────────

// [називний, родовий, знахідний, орудний, місцевий, рід]
const CASE = { nom: 0, gen: 1, acc: 2, ins: 3, loc: 4 };
const NOUN = {
  book: ['книга', 'книги', 'книгу', 'книгою', 'книзі', 'f'],
  section: ['розділ', 'розділу', 'розділ', 'розділом', 'розділі', 'm'],
  subsection: ['підрозділ', 'підрозділу', 'підрозділ', 'підрозділом', 'підрозділі', 'm'],
  chapter: ['глава', 'глави', 'главу', 'главою', 'главі', 'f'],
  paragraph: ['параграф', 'параграфа', 'параграф', 'параграфом', 'параграфі', 'm'],
  article: ['стаття', 'статті', 'статтю', 'статтею', 'статті', 'f'],
  para: ['частина', 'частини', 'частину', 'частиною', 'частині', 'f'],
  point: ['пункт', 'пункту', 'пункт', 'пунктом', 'пункті', 'm'],
  subpoint: ['підпункт', 'підпункту', 'підпункт', 'підпунктом', 'підпункті', 'm'],
  item: ['підпункт', 'підпункту', 'підпункт', 'підпунктом', 'підпункті', 'm'],
  subpara: ['абзац', 'абзацу', 'абзац', 'абзацом', 'абзаці', 'm'],
  note: ['примітка', 'примітки', 'примітку', 'приміткою', 'примітці', 'f'],
  sentence: ['речення', 'речення', 'речення', 'реченням', 'реченні', 'n'],
  heading: ['назва', 'назви', 'назву', 'назвою', 'назві', 'f'],
};
const PLURAL_INS = { article: 'статтями', para: 'частинами', point: 'пунктами', subpoint: 'підпунктами', item: 'підпунктами', subpara: 'абзацами', section: 'розділами', chapter: 'главами' };
const PLURAL_NOM = { article: 'статті', para: 'частини', point: 'пункти', subpoint: 'підпункти', item: 'підпункти', subpara: 'абзаци', section: 'розділи', chapter: 'глави' };
// Закінчення порядкового слова: тверда основа («друг-»), м'яка («трет-»).
const ORD_END = {
  m: { hard: ['ий', 'ого', 'ий', 'им', 'ому'], soft: ['ій', 'ього', 'ій', 'ім', 'ьому'] },
  n: { hard: ['е', 'ого', 'е', 'им', 'ому'], soft: ['є', 'ього', 'є', 'ім', 'ьому'] },
  f: { hard: ['а', 'ої', 'у', 'ою', 'ій'], soft: ['я', 'ьої', 'ю', 'ьою', 'ій'] },
};
const ORDINAL = new Set(['para', 'subpara', 'sentence']);

function numIn(type, num, c) {
  const n = displayNum(num);
  if (/^[ivxlc]+$/iu.test(n)) return n.toUpperCase(); // розділ II
  if (/^\p{L}$/u.test(n)) return `«${n}»`;
  if (!ORDINAL.has(type)) return n;
  const word = nodeLabel({ type: 'subpara', num: String(num) }).split(' ')[1]; // «другий»; понад 20 — цифри
  if (!/(?:ий|ій)$/u.test(word || '')) return n;
  return word.slice(0, -2) + ORD_END[NOUN[type][5]][word.endsWith('ій') ? 'soft' : 'hard'][CASE[c]];
}
const stepIn = (s, c) => `${NOUN[s.type][CASE[c]]}${s.num === '' || s.num == null ? '' : ` ${numIn(s.type, s.num, c)}`}`;

/** Кроки від більшого до меншого → «абзац другий пункту 6»; null — якщо це не звичайні елементи (назва постанови тощо). */
function describe(steps, c = 'nom') {
  if (!steps?.length || steps.some((s) => !NOUN[s.type] || (!s.num && s.type !== 'heading' && s.type !== 'note'))) return null;
  // Нумерація статей наскрізна — розділ, у якому стоїть стаття, зайвий.
  const at = steps.findIndex((s) => s.type === 'article');
  return steps.slice(Math.max(at, 0)).reverse().map((s, k) => stepIn(s, k ? 'gen' : c)).join(' ');
}
/** Кілька елементів у знахідному відмінку: «пункти 5–12, абзац другий пункту 3». */
function describeAll(list) {
  const groups = new Map();
  for (const steps of list) {
    const last = steps?.at(-1);
    const one = describe(steps, 'acc');
    const outer = steps?.length > 1 ? describe(steps.slice(0, -1), 'gen') : '';
    const key = last && PLURAL_NOM[last.type] && /^\d+$/.test(last.num) ? `${last.type}|${outer}` : `=${one}`;
    if (!groups.has(key)) groups.set(key, { one, outer, type: last?.type, nums: [] });
    groups.get(key).nums.push(Number(last?.num));
  }
  return [...groups.values()].map((g) => (g.nums.length > 1 && g.nums.every(Boolean) ? `${PLURAL_NOM[g.type]} ${ranges(g.nums)}${g.outer ? ` ${g.outer}` : ''}` : g.one)).filter(Boolean);
}

const TYPE_OF = Object.entries(NOUN).filter(([t]) => t !== 'item' && t !== 'heading').map(([t, n]) => [n[0], t]);

/** «Порядок ведення … → пункт 6 → абзац другий» → {doc: 'Порядок ведення …' | null, steps}. */
function pathSteps(path) {
  const parts = plainPath(path).split(' → ').map((x) => x.trim()).filter(Boolean);
  const steps = [];
  let doc = null;
  for (const p of parts) {
    const w = p.split(/\s+/);
    const type = TYPE_OF.find(([word]) => word === w[0].toLowerCase())?.[1];
    if (!type) {
      if (steps.length) return { doc, steps: null };
      doc = p;
      continue;
    }
    const raw = w.slice(1).join(' ').replace(/[«»]/g, '');
    steps.push({ type, num: normalizeNum(String(ordinalValue(raw) ?? raw)) });
  }
  return { doc, steps };
}

const elementSteps = (ref) => {
  const p = parseReference(ref);
  return p.ok ? p.steps.filter((s) => s.type !== 'attachment' && s.type !== 'body') : null;
};
const refWords = (ref, c = 'nom') => describe(elementSteps(ref), c) || String(ref ?? '');

const typeKey = (t) => (t === 'item' ? 'subpoint' : t);
const stepNum = (s) => String((s.type === 'chapter' && containerValue(s.num)) || normalizeNum(s.num)); // «глава II» і «глава 2» — та сама
const sameStep = (a, b) => typeKey(a.type) === typeKey(b.type) && stepNum(a) === stepNum(b);
const startsWithSteps = (steps, head) => head.length > 0 && head.length <= steps.length && head.every((s, k) => sameStep(s, steps[k]));
const sameSteps = (a, b) => a.length === b.length && startsWithSteps(a, b);
/**
 * «Підпункт 14.1.6 пункту 14.1 статті 14» і «підпункт 14.1.6 статті 14» — той самий елемент: номер із крапкою повний, а вищі кроки пишуть не завжди.
 * Названі кроки мають не суперечити йому: «підпункт 14.1.6 пункту 14.2» — інший. Глибший номер («42.4.1» у новому 42.4) і крок під ним
 * («підпункт «а» підпункту 14.1.4») — теж усередині нового елемента: звичайні номери звіряємо лише зі звичайними.
 */
const inDotted = (steps, head) => {
  const own = normalizeNum(head[head.length - 1]?.num ?? '');
  const along = (n) => n === own || own.startsWith(`${n}.`) || n.startsWith(`${own}.`);
  const inside = (n) => n === own || n.startsWith(`${own}.`);
  return /\d\.\d/.test(own) && steps.some((s) => inside(normalizeNum(s.num)))
    && steps.every((s) => (/\d\.\d/.test(s.num) ? along(normalizeNum(s.num)) : head.every((h) => /\d\.\d/.test(h.num) || typeKey(s.type) !== typeKey(h.type) || normalizeNum(s.num) === normalizeNum(h.num))));
};

/** Номер, з якого починається рядок нового тексту: «42.4.1. щороку;» → 42.4.1, «а) листом» → а; звичайний рядок — null. */
const leadNum = (line) => {
  const [, t] = line.match(/^[«"„“\s]*(\S+)/u) || [];
  const n = t ? normalizeNum(t.replace(/[.)]+$/u, '')) : '';
  return /\d\.\d/.test(n) || /^(?:\d+\S{0,3}|\p{L})[.)]$/u.test(t ?? '') ? n : null;
};
/**
 * Чи є в тексті, який додає проєкт, те, що посилання називає глибше за сам новий елемент із номером із крапкою: «підпункт 42.4.1» у новому 42.4,
 * «підпункт «а» підпункту 14.1.4». Не видно — людина звіряє сама: новий пункт є, а такого підпункту в ньому може й не бути.
 */
const writtenInside = (content, own, steps) => {
  if (!/\d\.\d/.test(own)) return true; // звичайні номери — як і раніше
  const at = steps.findIndex((s) => normalizeNum(s.num) === own || normalizeNum(s.num).startsWith(`${own}.`));
  let rows = (content || []).flatMap((t) => String(t).split('\n')).map((t) => t.trim()).filter(Boolean).map((t) => ({ num: leadNum(t) }));
  /** Рядок із номером num і все під ним: до наступного номера того самого виду, який не починається з num. */
  const block = (num) => {
    const from = rows.findIndex((x) => x.num === num);
    if (from < 0) return null;
    const kind = (n) => (/\d\.\d/.test(n) ? 'dotted' : /^\d/.test(n) ? 'digit' : 'letter');
    const len = rows.slice(from + 1).findIndex((x) => x.num && (kind(x.num) === 'dotted' || kind(x.num) === kind(num)) && !x.num.startsWith(`${num}.`));
    return rows.slice(from, len < 0 ? undefined : from + 1 + len);
  };
  const first = block(own);
  if (first) rows = first;
  for (const s of steps.slice(at)) {
    const num = normalizeNum(s.num);
    if (num === own) continue;
    if (s.type === 'subpara') {
      const next = rows.slice(1).findIndex((x) => x.num); // абзаци — рядки до першого вкладеного номера
      return Number(num) <= (next < 0 ? rows.length : next + 1);
    }
    const found = block(num);
    if (!found) return false;
    rows = found;
  }
  return true;
};

// Документ: називний, родовий, місцевий, орудний, рід (p — множина).
const DOC = [
  [/^порядк|^порядок/iu, ['Порядок', 'Порядку', 'Порядку', 'Порядком', 'm']],
  [/^положенн/iu, ['Положення', 'Положення', 'Положенні', 'Положенням', 'n']],
  [/^правил/iu, ['Правила', 'Правил', 'Правилах', 'Правилами', 'p']],
  [/^інструкці/iu, ['Інструкція', 'Інструкції', 'Інструкції', 'Інструкцією', 'f']],
  [/^перелік/iu, ['Перелік', 'Переліку', 'Переліку', 'Переліком', 'm']],
  [/^статут/iu, ['Статут', 'Статуту', 'Статуті', 'Статутом', 'm']],
  [/^регламент/iu, ['Регламент', 'Регламенту', 'Регламенті', 'Регламентом', 'm']],
  [/^методик/iu, ['Методика', 'Методики', 'Методиці', 'Методикою', 'f']],
  [/^вимог/iu, ['Вимоги', 'Вимог', 'Вимогах', 'Вимогами', 'p']],
  [/^закон/iu, ['Закон', 'Закону', 'Законі', 'Законом', 'm']],
  [/^кодекс/iu, ['Кодекс', 'Кодексу', 'Кодексі', 'Кодексом', 'm']],
  [/^конституці/iu, ['Конституція', 'Конституції', 'Конституції', 'Конституцією', 'f']],
  [/^постанов/iu, ['постанова', 'постанови', 'постанові', 'постановою', 'f']],
  [/^розпорядженн/iu, ['розпорядження', 'розпорядження', 'розпорядженні', 'розпорядженням', 'n']],
  [/^наказ/iu, ['наказ', 'наказу', 'наказі', 'наказом', 'm']],
  [/^указ/iu, ['указ', 'указу', 'указі', 'указом', 'm']],
  [/^рішенн/iu, ['рішення', 'рішення', 'рішенні', 'рішенням', 'n']],
];
const ACT = ['акт', 'акта', 'акті', 'актом', 'm'];
const docForms = (word) => DOC.find(([re]) => re.test(String(word ?? '').trim()))?.[1] || null;
const KIND_BY_TYPE = { 1: 'закон', 2: 'постанова', 3: 'указ', 6: 'розпорядження', 9: 'наказ', 21: 'кодекс', 22: 'рішення', 100: 'конституція', 124: 'кодекс', 216: 'конституція' };
const SAME_GEN = { m: 'того самого', n: 'того самого', f: 'тієї самої', p: 'тих самих' };
const CURRENT_LOC = { m: 'чинному', n: 'чинному', f: 'чинній', p: 'чинних' };
const APPROVED = { m: 'затверджений', f: 'затверджена', n: 'затверджене', p: 'затверджені' };

// ─── Дрібниці ──────────────────────────────────────────────────────────────

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const low = (s) => (s && !/^\p{Lu}{2}/u.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const short = (s, n) => {
  const t = flat(s);
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const noDot = (s) => flat(s).replace(/[.;,\s]+$/u, '');
/** Текст усередині «…»: вкладені лапки — „…“. */
const inner = (s) => flat(s).replace(/[«"](?=[\p{L}\d„(])/gu, '„').replace(/[»"”]/gu, '“');
const inQuotes = (s, n = 120) => `«${inner(short(s, n))}»`;
const uniq = (xs) => [...new Set(xs)];
/** Можливі акти для згадки. Назву, яка вже є в самій згадці, не повторюємо: дати й номери — у причині. */
const maybeTitles = (m, docs = []) => (m.title && docs.length > 1 && docs.every((d) => titleKey(d.title) === titleKey(m.title)) ? [] : uniq(docs.map((d) => inQuotes(d.title, 70))));
const plural = (n, one, few, many) => {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};
/** «з 1 акта», «з 3 актів». */
const ofActs = (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'акта' : 'актів'}`;
const changesWord = (n) => `${n} ${plural(n, 'зміна', 'зміни', 'змін')}`;
/** «4, 6–9, 12» — діапазон лише там, де в ньому справді всі номери. */
function ranges(list) {
  const xs = uniq(list).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < xs.length;) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    if (j - i >= 2) out.push(`${xs[i]}–${xs[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(xs[k]));
    i = j + 1;
  }
  return out.join(', ');
}
/** «рядок 5», «рядки 5–12, 40»; дуже довгий перелік — перші діапазони й «ще N» (повний — у даних). */
const atLines = (list) => {
  const xs = uniq(list).sort((a, b) => a - b);
  if (xs.length === 1) return `рядок ${xs[0]}`;
  const all = ranges(xs).split(', ');
  if (all.length <= SHOW_RANGES + 1) return `рядки ${all.join(', ')}`;
  const last = all[SHOW_RANGES - 1].split('–').at(-1);
  return `рядки ${all.slice(0, SHOW_RANGES).join(', ')} і ще ${xs.filter((x) => x > Number(last)).length}`;
};
/** Перші n записів через «; », решта — «ще N». */
const firstOf = (xs, n = SHOW_LIST, sep = '; ') => `${xs.slice(0, n).join(sep)}${xs.length > n ? `${sep}ще ${xs.length - n}` : ''}`;
/** Те саме для рядків проєкту: у решти названо хоча б рядки, щоб людина могла їх знайти. */
/** inTable(x) — запис стосується рядка порівняльної таблиці: такі рядки в кінці названо окремо («і рядок 12 таблиці»). */
const listed = (xs, say, line = (x) => x.line, inTable = null) => {
  if (xs.length <= SHOW_LIST) return xs.map(say).join('; ');
  const rest = xs.slice(SHOW_LIST);
  const tbl = inTable ? rest.filter(inTable).map(line) : [];
  const txt = inTable ? rest.filter((x) => !inTable(x)).map(line) : rest.map(line);
  const at = [txt.length ? atLines(txt) : '', tbl.length ? `${atLines(tbl)} таблиці` : ''].filter(Boolean).join(' і ');
  return `${xs.slice(0, SHOW_LIST).map(say).join('; ')}; ще ${xs.length - SHOW_LIST} — ${at}`;
};
/** «1, 2, 3, …, 17, 18»: середину пропущено, але не стверджено, що там усі номери. */
const shortNums = (nums) => (nums.length <= 6 ? nums.join(', ') : `${nums.slice(0, 3).join(', ')}, …, ${nums.slice(-2).join(', ')}`);
/** Назви інструментів і параметрів у тексті для людини не потрібні. */
const noTools = (s) => flat(s)
  .replace(/зміна (№ \d+) не застосовна/gu, 'зміну $1 внести не можна')
  .replace(/не застосовано(?=[,;]|$)/gu, 'не внесено')
  .replace(/передайте в check_\w+ і\s/gu, 'передайте й ')
  .replace(/\s*\([^()]*\b(?:get|check|make|search|draft)_\w+[^()]*\)/gu, '')
  .replace(/\b(?:get|check|make|search|draft)_\w+/gu, 'окремою перевіркою')
  .replace(/(?<![\p{L}\d_])(?:att|art|sec|chp|point|para)_\w+\s+—\s+/gu, '');
/** Уривок довкола відмінності, виділеної в [дужках]: до n знаків. */
const around = (s, n = 90) => {
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (s.length <= n || a < 0 || b < a) return short(s, n);
  const mid = short(s.slice(a + 1, b), n - 20);
  const room = Math.max(10, Math.floor((n - mid.length) / 2));
  const left = s.slice(0, a);
  const right = s.slice(b + 1);
  const l = left.length > room ? `…${left.slice(-room).replace(/^\S*\s/u, '')}` : left;
  const r = right.length > room ? `${right.slice(0, room).replace(/\s\S*$/u, '')}…` : right;
  return `${l}[${mid}]${r}`;
};
/** Виділене в [дужках] слово з порівняння абзаців → жирним (лише коли дужки — наші, а не з тексту). */
const boldMark = (s) => ((s.match(/\[/g) || []).length === 1 && (s.match(/\]/g) || []).length === 1 ? s.replace(/\[([^\]]*)\]/u, (_, x) => (x === 'немає' ? '**[слів немає]**' : x.replace(/^(.*?)([.,;:]*)$/u, '**$1**$2'))) : s);

const MARK = /^\s*(?:(\d+(?:[.-]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*|[а-щьюяєіїґ])\)|(\d+(?:[.-]\d+)*[⁰¹²³⁴⁵⁶⁷⁸⁹]*)\.)(?=\s|\p{L})/u;
const INTRO = /^\s*(?:Відповідно|Згідно|Керуючись|На\s+(?:підставі|виконання|реалізацію)|З\s+метою)(?![\p{L}])/u;

/**
 * Схожа фраза в офіційному тексті замість слів, яких там немає. Лише коли сумніву немає: щонайменше три слова, дві третини
 * збігаються, серед них два змістовні, довжина майже та сама, і другого такого місця в елементі немає. Інакше — null.
 */
export function similarPhrase(words, text) {
  const parts = quoteParts(words);
  if (parts.length !== 1) return null;
  const want = parts[0].filter((t) => t.word);
  if (want.length < 3) return null;
  const hay = tokenize(text);
  const d = closestDiff(parts, hay);
  if (!d || d.sim < 0.66 || !d.official.includes('**') || d.official.includes('…')) return null;
  const off = tokenize(d.official.replace(/\*\*/g, ''));
  const keys = new Set(off.map((t) => t.key));
  if (want.filter((t) => t.key.length >= 4 && keys.has(t.key)).length < 2) return null;
  if (Math.abs(off.filter((t) => t.word).length - want.length) > Math.max(1, Math.floor(want.length / 3))) return null;
  const at = hay.findIndex((_, i) => off.every((t, k) => hay[i + k]?.key === t.key));
  if (at < 0) return null;
  for (const rest of [hay.slice(0, at), hay.slice(at + off.length)]) {
    const other = closestDiff(parts, rest);
    if (other && other.sim >= d.sim) return null;
  }
  return { shown: d.official, tokens: off };
}

/** Чи абзац таблиці — це офіційний абзац, у якому лише слова words стоять замість official. */
function onlyTheseWords(cell, words, official, line) {
  const t = tokenize(cell);
  const w = tokenize(words);
  if (!w.length) return false;
  const want = tokenize(line).map((x) => x.key).join(' ');
  for (let i = 0; i + w.length <= t.length; i++) {
    if (!w.every((x, k) => t[i + k].key === x.key)) continue;
    const now = [...t.slice(0, i), ...official, ...t.slice(i + w.length)].map((x) => x.key).join(' ');
    if (now === want) return true;
  }
  return false;
}

// ─── Розкладання знахідок ──────────────────────────────────────────────────

const GROUP = { effects: 1, element: 2, words: 3, numbering: 4, reference: 5, table: 6 };
const OP_TEXT = {
  replace_words: 'замінити слова', delete_words: 'виключити слова', insert_after_words: 'доповнити словами', append_words: 'доповнити словами',
  restate: 'викласти', replace_elements: 'замінити', insert_sentence: 'доповнити реченням', delete_element: 'виключити', renumber: 'перенумерувати',
};
/** Порядок у «Перевірити самостійно»: спершу зміни, далі їхні наслідки, посилання, таблиця. */
const SELF_ORDER = ['check_element', 'unrecognized', 'unsupported', 'annexed', 'missed', 'time', 'error', 'date', 'note', 'other', 'future', 'effects', 'effects_relative', 'effects_partial', 'effects_unseen', 'status', 'elements', 'fused_sup', 'recount', 'suspended', 'unresolved', 'registration', 'alias', 'quotes', 'eu', 'table'];
/** На ці частини акта не посилаються як на елемент — наслідків для посилань зміна не має. */
const NOT_REFERENCED = new Set(['sentence', 'heading', 'title', 'preamble']);
const IN_FORCE = new Set([4, 5]);
const REASONS = [
  [/^не вдалося визначити, до якого акта зміна$/u, 'сервер не визначив, чи це зміна до акта і до якого саме'],
  [/в усіх відмінках/u, 'заміни в усіх відмінках і «по всьому тексту» сервер не перевіряє'],
  [/^вид зміни не розпізнано$/u, 'сервер не зрозумів, яку зміну вносять'],
  [/нову редакцію викладено окремим документом/u, 'нову редакцію викладено окремим документом, що додається: з чинним текстом сервер її не порівнює'],
];

export function projectView(res) {
  const { rep, refs, eff, date } = res;
  const amendments = amendmentsView(rep);
  const references = referencesView(refs);
  const effects = effectsView(eff);
  const srcLines = String(res.text ?? '').split(/\r?\n/);
  const fix = [];
  const self = [];
  const touched = new Set();
  // Портал не відповідає: акти, картку й текст яких узято зі збереженої копії. Кожен рядок звіту, що спирається на них, — з позначкою.
  const checkedActs = new Map();
  const keep = (nreg, act) => {
    const had = checkedActs.get(nreg);
    checkedActs.set(nreg, had && act ? { ...had, cardOnly: had.cardOnly || act.cardOnly, noEdition: had.noEdition || act.noEdition } : had || act); // хоч одна перевірка не мала тексту — «лише картка»
  };
  for (const a of rep.acts.values()) keep(a.nreg, copiedAct(a.summary, a.edition, { cardOnly: !a.results, noEdition: a.noEdition }));
  for (const a of refs.acts.values()) keep(a.nreg, copiedAct(a.summary, a.edition, { cardOnly: a.error, noEdition: a.noEditionAtDate }));
  for (const r of eff.acts.flatMap((e) => e.linked?.reviewed || [])) keep(r.nreg, copiedAct(r, r.edition));
  for (const x of eff.acts.flatMap((e) => e.linked?.errors || [])) keep(x.nreg, null);
  const copied = [...checkedActs.values()].filter(Boolean);
  const copyOf = (nreg) => checkedActs.get(nreg)?.copy || null;
  /** «за збереженою копією від …», а якщо з копії взято лише частину актів — ще й які саме; копій немає — ''. */
  const byCopy = (nregs) => {
    const all = uniq(nregs.filter(Boolean));
    const from = all.filter(copyOf);
    if (!from.length) return '';
    const words = uniq(from.map((n) => copyWords(copyOf(n))));
    const head = (w) => w.replace(/\S+$/u, '');
    const days = words.map((w, k) => (k && head(w) === head(words[0]) ? w.slice(head(w).length) : w)).join(', '); // «… від 22.12.2026, 23.12.2026»
    return from.length === all.length ? days : `з них ${days}: ${firstOf(from.map((n) => actIn(n, 0, 60)))}`;
  };
  const mark = (nregs) => byCopy(nregs).replace(/^(?=з них)/u, '; ').replace(/^(?=за )/u, ' — ');
  /** Та сама позначка в дужках — у кінці зауважень і застережень, де речень кілька. */
  const noteCopy = (s, nregs) => (byCopy(nregs) ? `${noDot(s)} (${byCopy(nregs)})` : s);
  const named = new Set(); // акти, названі в розділах

  const addFix = (f) => {
    const row = { lines: [], tableLines: [], changes: [], acts: [], ...f };
    row.changes.forEach((n) => touched.add(n));
    row.acts.forEach((n) => named.add(n));
    fix.push(row);
    return row;
  };
  const addSelf = (s) => {
    const item = { lines: [], tableLines: [], changes: [], acts: [], ...s };
    item.changes.forEach((n) => touched.add(n));
    item.acts.forEach((n) => named.add(n));
    self.push(item);
    return item;
  };

  // ── Назви актів ──
  const docOf = (nreg) => rep.acts.get(nreg)?.doc || refs.acts.get(nreg)?.doc || res.index?.byNreg?.(nreg) || null;
  const kindForms = (nreg) => {
    const d = docOf(nreg);
    const code = d?.types.find((t) => KIND_BY_TYPE[t]);
    return docForms(code ? KIND_BY_TYPE[code] : d?.types.map((t) => res.dicts?.types?.get(t)).find(Boolean)) || ACT;
  };
  const statusOf = (nreg) => refs.acts.get(nreg)?.summary?.status || rep.acts.get(nreg)?.summary?.status || null;
  const titleOf = (nreg) => rep.acts.get(nreg)?.summary?.title || refs.acts.get(nreg)?.summary?.title || docOf(nreg)?.title || nreg;
  const numOf = (nreg) => docOf(nreg)?.organs?.[0]?.num || '';
  const isLaw = (nreg) => ['Закон', 'Кодекс', 'Конституція'].includes(kindForms(nreg)[0]);
  const actIn = (nreg, c = 0, n = 90) => {
    const f = kindForms(nreg);
    if (f[0] === 'Кодекс' || f[0] === 'Конституція') return short(titleOf(nreg), n);
    if (f[0] === 'Закон') return `${f[c]} ${inQuotes(titleOf(nreg), n)}`;
    return numOf(nreg) ? `${f[c]} № ${numOf(nreg)}` : `${f[c]} ${inQuotes(titleOf(nreg), n)}`;
  };
  /** Затверджений документ, якого стосуються всі зміни до акта («Порядок»), або null. */
  const changedDoc = (nreg) => {
    const list = rep.acts.get(nreg)?.list || [];
    const words = uniq(list.map((ins) => (ins.attachment && ins.attachment.annex == null ? docForms(ins.attachment.name)?.[0] : null)));
    return words.length === 1 && words[0] ? docForms(words[0]) : null;
  };
  const sourceName = (nreg) => {
    const d = changedDoc(nreg);
    return d && !isLaw(nreg) ? `${d[0]}, ${APPROVED[d[4]]} ${actIn(nreg, 3)},` : cap(isLaw(nreg) || !numOf(nreg) ? actIn(nreg, 0, 140) : `${actIn(nreg)} ${inQuotes(titleOf(nreg), 110)}`);
  };

  // ── Зміни: де вони в проєкті ──
  const viewOf = new Map([...amendments.items, ...amendments.unrecognized].map((x) => [x.n, x]));
  const perLine = new Map();
  for (const { ins } of rep.results) perLine.set(ins.line, (perLine.get(ins.line) || 0) + 1);
  const label = (line) => {
    const m = String(srcLines[line - 1] ?? '').match(MARK);
    if (!m) return null;
    return m[1] ? `підпункт ${/^\p{L}$/u.test(m[1]) ? `«${m[1]}»` : m[1]}` : `пункт ${m[2]}`;
  };
  const insertText = (i) => {
    const nums = i.nums.filter(Boolean);
    if (i.count > 1 || nums.length > 1) return `доповнити ${PLURAL_INS[i.type] || 'елементами'}${nums.length ? ` ${nums.map((x) => numIn(i.type, x, 'ins')).join(', ')}` : ''}`;
    if (nums.length && NOUN[i.type]) return `доповнити ${stepIn({ type: i.type, num: nums[0] }, 'ins')}`;
    return `доповнити ${NOUN[i.type]?.[5] === 'f' ? 'новою' : 'новим'} ${NOUN[i.type]?.[3] || 'елементом'}`;
  };
  const renumberText = (ins) => {
    const from = ins.renumber?.from || [];
    const last = (x) => x?.[x.length - 1];
    if (!from.length || !last(from[0])) return 'перенумерувати';
    const type = last(from[0]).type;
    const a = displayNum(last(from[0]).num);
    const b = displayNum(last(from[from.length - 1]).num);
    const outer = describe(from[0].slice(0, -1), 'gen');
    return `${from.length > 1 ? `${PLURAL_NOM[type] || 'елементи'} ${a}–${b}` : describe([last(from[0])]) || 'елемент'}${outer ? ` ${outer}` : ''} — перенумерувати`;
  };
  const what = (ins) => {
    if (ins.op === 'renumber') return renumberText(ins);
    let el = ins.op === 'replace_elements' ? (ins.targets || []).map((t) => describe(t)).filter(Boolean).join(', ') : describe(ins.target) || (ins.target?.length ? ins.targetRef : '');
    if (el && ins.attachment?.annex != null) el += ` додатка${/^\d+$/.test(ins.attachment.annex) ? ` ${ins.attachment.annex}` : ''}`;
    const op = ins.op === 'insert_element' ? insertText(ins.insert) : OP_TEXT[ins.op];
    return [el, op].filter(Boolean).join(' — ');
  };
  /** Слова зміни; якщо розбір лишив від них одне дієслово — увесь рядок проєкту. */
  const wording = (ins) => noDot(ins.raw.length < 20 ? String(srcLines[ins.line - 1] ?? ins.raw).replace(MARK, '') : ins.raw);
  const changes = rep.results.map(({ ins, r, nreg }) => {
    const l = label(ins.line);
    const w = ins.op ? what(ins) : '';
    const start = inQuotes(wording(ins), 70);
    const c = { n: ins.n, ins, r, nreg: nreg || null, a: nreg ? rep.acts.get(nreg) : null, it: viewOf.get(ins.n), line: ins.line, label: l, steps: ins.target || [] };
    c.place = `${l ? `${l}, ` : ''}рядок ${ins.line}`;
    c.where = l ? `${c.place}${w ? ` (${w})` : `: ${start}`}` : `${c.place}: ${start}${w && perLine.get(ins.line) > 1 ? ` (${w})` : ''}`;
    return c;
  });
  // Дві зміни з однаковим підписом («пункт 3 — замінити слова» двічі в рядку) розрізняє лише те, які слова змінюють.
  const sameWhere = new Map();
  for (const c of changes) sameWhere.set(c.where, (sameWhere.get(c.where) || 0) + 1);
  for (const c of changes.filter((x) => sameWhere.get(x.where) > 1 && x.ins.words)) {
    const w = c.ins.words;
    const said = c.ins.op === 'insert_after_words' ? `після ${inQuotes(w.after, 50)}` : inQuotes(w.old ?? w.new, 50);
    c.where = `${c.place}${c.label ? '' : `: ${inQuotes(wording(c.ins), 70)}`} (${what(c.ins)} ${said})`;
  }
  const byN = new Map(changes.map((c) => [c.n, c]));
  /** Попередні зміни проєкту, які вже змінили текст цього самого елемента. */
  const within = (a, b) => a === b || a.startsWith(`${b}__`);
  const earlier = (c, official) => {
    if (!c.r.eId || c.r.oldText == null || flat(official) === flat(c.r.oldText)) return [];
    // Зміну з документа «перевірте, чи це той документ» (#168) теж: сервер рахує наступні зміни того самого документа разом з нею.
    return changes.filter((x) => x.n < c.n && x.nreg === c.nreg && (x.r.status === 'ok' || (c.r.docNote && x.r.shadowApplied)) && x.r.eId && (within(x.r.eId, c.r.eId) || within(c.r.eId, x.r.eId)));
  };
  /** Після перенумерації в проєкті «пункт 5» — це чинний пункт 6: інакше людина шукатиме не там. */
  const asNow = (c) => {
    const now = /\(у тексті змін — /u.test(c.r.ref || '') ? describe(elementSteps(c.r.ref.split(' (у тексті змін — ')[0])) : null;
    return now ? ` (у чинному тексті це ${now}: проєкт змінив нумерацію)` : '';
  };
  const of = (nreg) => changes.filter((c) => c.nreg === nreg);
  const firstChange = changes.length ? Math.min(...changes.map((c) => c.line)) : null;

  /** Тексти перевірок — словами для людини: без кодів, номерів змін і шляху з повною назвою документа. */
  const human = (s, c = null) => {
    // «змін № 1, 3», «змінами № 1» (#168) — рядками, як і «зміна № N»: номерів змін звіт не показує.
    let t = noTools(s).replace(/(змін(?:ами)?) № (\d+(?:, \d+)*)/gu, (m, w, list) => {
      const ls = list.split(', ').map((n) => byN.get(Number(n))?.line);
      if (ls.some((x) => x == null)) return w;
      const u = [...new Set(ls)];
      return `${w} ${w === 'змінами' ? 'в' : 'у'} ${u.length > 1 ? 'рядках' : 'рядку'} ${u.join(', ')}`;
    }).replace(/(змін[ау]) № (\d+)/gu, (m, w, n) => (byN.get(Number(n)) ? `${w} в рядку ${byN.get(Number(n)).line}` : m.replace(/ №.*/u, '')));
    const heads = (c?.a?.structure?.attachments || []).map((x) => x.heading).filter(Boolean);
    for (const h of heads) {
      const f = docForms(h);
      t = t.split(`${h} → `).join('').replace(/(^|[\s(])([ву]) «([^«»]*(?:«[^«»]*»[^«»]*)*)»/giu, (m, b, p, x) => (x === h ? `${b}${p} ${f ? f[2] : 'документі'}` : m));
    }
    t = t.replace(/(^|[\s(])([ву]) «([^«»]+)»/giu, (m, b, p, x) => {
      const path = pathSteps(x);
      const loc = path.steps?.length ? describe(path.steps, 'loc') : null;
      return loc ? `${b}${/^[ВУ]$/u.test(p) ? (loc.startsWith('а') ? 'В' : 'У') : loc.startsWith('а') ? 'в' : 'у'} ${loc}` : m;
    });
    return noDot(t);
  };
  /** Збережений текст застарів за карткою: причину, годину й посилання вже названо в самому повідомленні. */
  const outdated = (message) => Boolean(res.errors.get(String(message))?.outdated);
  /**
   * Порада повторити зараз — лише поки портал не відмовив: після ліміту, квоти, 403 чи 429 причину й «завтра» чи «пізніше» сказано в portalReason.
   * Портал не відповідає — замість поради причина; «пізніше, коли запрацює» — у першому рядку.
   */
  const silent = (slow) => (slow ? downWhy('slow') : 'портал Ради не відповідає');
  const again = (advice) => (stopOf(res.stop) ? '' : res.outage ? `, бо ${silent(res.outage === 'slow')}` : advice);
  /** Причина помилки порталу — словами для людини. */
  const portalReason = (message) => {
    const err = res.errors.get(String(message)) || (res.stop && res.stop.message === message ? res.stop : null);
    // Збережена копія є, але відомо, що вона застаріла (чи звірити її нема з чим), — причина вже названа словами, з посиланням.
    if (err?.conflict || err?.noCopy === 'unchecked' || err?.outdated) return low(noDot(message));
    if (isOutage(err) && err.noCopy === 'text') return `${silent(err.slow)}, а збереженого тексту цієї редакції на сервері немає; повторіть перевірку пізніше`;
    if (isOutage(err) && err.noCopy === 'card') return `${silent(err.slow)}, а збереженої копії на сервері немає; повторіть перевірку пізніше`;
    if (err?.kind === 'daily_limit') return 'на сьогодні вичерпано ліміт запитів до порталу Ради; повторіть перевірку завтра';
    if (err?.kind === 'key_quota') return 'вичерпано вашу добову квоту звернень до порталу Ради; повторіть перевірку завтра або зверніться до адміністратора сервера';
    if (err?.kind === 'rate_limited') return refusalReason(err.pause ?? {});
    if (err?.status === 403) return 'портал Ради тимчасово не дає доступу; повторіть перевірку пізніше';
    if (err?.kind === 'not_found') return 'на порталі Ради немає картки або тексту цієї редакції';
    if (err?.kind === 'network') return 'портал Ради не відповів; повторіть перевірку пізніше';
    if (err?.noText) return `${low(noDot(message))}; повторіть перевірку пізніше`;
    if (err?.kind) return 'портал Ради відповів помилкою; повторіть перевірку пізніше';
    return human(message);
  };

  /** Чому цитати не звірено з попередньою редакцією — після крапки. */
  const noOld = (message) => `. Попередню редакцію отримати не вдалося${outdated(message) ? `: ${portalReason(message)}` : ''}`;

  // ── Чого немає: «після пункту 6 іде пункт 8», «остання — 24» ──
  const missing = (error, c, own = null) => {
    const e = noTools(error);
    const want = pathSteps((e.match(/немає: (.+?)\. (?=\p{Lu})/u) || [])[1] || '').steps;
    if (!want || want.length !== 1) return null;
    const [w] = want;
    const at = pathSteps((e.match(/^У «(.+)» немає: /u) || [])[1] || '');
    if (at.steps === null) return null;
    const g = NOUN[w.type][5];
    const doc = docForms(at.doc) || (at.doc ? null : kindForms(c.nreg));
    const inside = at.steps.length
      ? `${/^а/u.test(NOUN[at.steps[at.steps.length - 1].type][4]) ? 'в' : 'у'} ${describe(at.steps, 'loc')}`
      : doc ? `в ${!date && IN_FORCE.has(statusOf(c.nreg)?.code) ? `${CURRENT_LOC[doc[4]]} ` : ''}${doc[2]}` : 'у тексті документа';
    const such = own && sameSteps(own, want);
    const head = such ? `${g === 'f' ? 'Такої' : 'Такого'} ${NOUN[w.type][1]} немає` : `${cap(describe(want, 'gen'))} ${inside} немає`;
    const count = e.match(/Абзаців у цьому елементі: (\d+)/u);
    if (count) return { head, have: `абзаців тут — ${count[1]}`, type: w.type };
    const list = e.match(/Наявні \p{L}+: (.+?)(?: … \(усього (\d+)\))?\.(?:\s|$)/u);
    if (!list) return { head, have: '', type: w.type };
    const nums = list[1].split(', ');
    const key = (x) => {
      const k = normalizeNum(x).split('-').map(Number);
      return k.some((v) => !Number.isFinite(v)) ? null : k;
    };
    const cmp = (a, b) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? -1) !== (b[i] ?? -1)) return (a[i] ?? -1) - (b[i] ?? -1);
      return 0;
    };
    const keys = nums.map(key);
    const me = key(w.num);
    const ordered = me && keys.every((k, i) => k && (!i || cmp(keys[i - 1], k) < 0));
    const word = (i, cs) => stepIn({ type: w.type, num: normalizeNum(nums[i]) }, cs);
    if (ordered) {
      const next = keys.findIndex((k) => cmp(k, me) > 0);
      if (next > 0) return { head, have: `після ${word(next - 1, 'gen')} іде ${word(next, 'nom')}`, type: w.type };
      if (next < 0 && !list[2]) return { head, have: `${g === 'f' ? 'остання' : g === 'n' ? 'останнє' : 'останній'} — ${numIn(w.type, normalizeNum(nums[nums.length - 1]), 'nom')}`, type: w.type };
    }
    return { head, have: list[2] ? `усього їх ${list[2]}, перші номери: ${nums.slice(0, 3).join(', ')}` : `є такі номери: ${shortNums(nums)}`, type: w.type };
  };

  // ── Наслідки: чи переглянуто посилання на елемент, який змінюють ──
  const unverified = new Set(effects.unverified.filter((u) => u.status !== 'ok').map((u) => u.instruction)); // про застосовані каже «effects_unseen»
  const shifting = new Set(effects.unverified.filter((u) => u.status === 'ok').map((u) => u.instruction)); // зокрема вставки, після яких номери наступних зсуваються
  const effActs = effects.acts.filter((e) => of(e.nreg).length);
  const rawTargets = new Map(eff.acts.flatMap((e) => (e.targets || []).map((t) => [`${e.nreg}|${t.eId}`, t])));
  const targetOf = (nreg, eId) => effActs.find((e) => e.nreg === nreg)?.targets.find((t) => t.eId === eId) || null;
  /** 'none' — на таке не посилаються; 'clear' — переглянуто все, посилань не знайдено; 'hits'; 'partial'; 'unseen' — не шукали. */
  const effectState = (c) => {
    const { ins, r } = c;
    if (ins.op === 'insert_element' && shifting.has(c.n)) return 'unseen';
    if (!['delete_element', 'restate', 'renumber', 'replace_elements'].includes(ins.op)) return 'none';
    if (ins.op !== 'renumber' && ins.op !== 'replace_elements' && NOT_REFERENCED.has(ins.target?.at(-1)?.type)) return 'none';
    const act = effActs.find((e) => e.nreg === c.nreg);
    if (!act || ins.op === 'replace_elements') return 'unseen';
    if (act.linked && unknownFields('linked', act.linked).length) return 'partial';
    let targets;
    if (ins.op === 'renumber') {
      targets = act.targets.filter((t) => t.instruction === c.n);
      if (targets.length !== ins.renumber?.from?.length) return 'unseen';
    } else targets = [targetOf(c.nreg, r.eId)].filter(Boolean);
    if (!targets.length) return 'unseen';
    if (targets.some((t) => t.hits.length)) return 'hits';
    return act.complete ? 'clear' : 'partial';
  };
  /** Короткий уривок довкола посилання: «Органи державної влади, зазначені в абзаці другому пункту 6 цього Порядку…». */
  const excerpt = (h, ref) => {
    const s = flat(h.snippet);
    if (s.length <= 130) return s;
    const i = ref ? s.toLowerCase().indexOf(flat(ref).toLowerCase()) : -1;
    if (i < 0) return short(s, 130);
    let to = i + ref.length;
    const tail = s.slice(to, to + 45).match(/^[^,.;:)]*/u)[0];
    to += tail.length < 45 ? tail.length : tail.lastIndexOf(' ');
    let from = Math.max(0, to - 130);
    if (from > 0) from = Math.min(s.indexOf(' ', from) + 1 || from, i);
    return `${from ? '…' : ''}${s.slice(from, to).trim()}${to < s.length ? '…' : ''}`;
  };
  const hitPlace = (nreg, t, h, c = 'nom') => {
    const p = pathSteps(h.where || '');
    const el = describe(p.steps, c);
    if (!h.self) return `${el ? `${el} ` : ''}${actIn(h.nreg, el ? 1 : 0, 60)}`;
    const own = pathSteps(t.element).doc;
    const same = (p.doc || null) === (own && docForms(own)?.[0] !== kindForms(nreg)[0] && cap(kindForms(nreg)[0]) !== own ? own : null);
    const f = p.doc ? docForms(p.doc) || ACT : kindForms(nreg);
    return `${el || 'текст'} ${same ? SAME_GEN[f[4]] : f[4] === 'f' ? 'самої' : 'самого'} ${f[1]}`;
  };
  const hitText = (nreg, t, h) => {
    const raw = rawTargets.get(`${nreg}|${t.eId}`)?.hits[t.hits.indexOf(h)];
    return `${hitPlace(nreg, t, h)}${date && !h.self ? ' (поточна редакція)' : ''}: «${inner(excerpt(h, raw?.ref))}»${twinNote(h)}${h.self ? '' : copyMark(copyOf(h.nreg))}`;
  };
  // Положення з посиланням проєкт теж змінює — можливо, посилання вже враховано.
  const alsoChanged = (nreg, h) => changes.find((c) => {
    if (c.nreg !== (h.self ? nreg : h.nreg) || !c.r.path || !h.where || !['delete_element', 'restate', 'replace_elements', 'replace_words', 'delete_words'].includes(c.ins.op)) return false;
    return c.r.path === h.where || h.where.startsWith(`${c.r.path} → `) || c.r.path.startsWith(`${h.where} → `);
  });
  const bySelfFirst = (xs) => [...xs].sort((x, y) => Number(y.h.self) - Number(x.h.self));
  const oneOrMore = (n) => (n === 1 ? 'посилається' : 'посилаються:');

  // ── 1. Зміни, які можна внести: наслідки ──
  for (const c of changes) {
    if (c.r.status !== 'ok') continue;
    const act = effActs.find((e) => e.nreg === c.nreg);
    const own = (act?.targets || []).filter((t) => t.instruction === c.n && t.hits.length);
    if (!own.length) continue;
    const hits = bySelfFirst(own.flatMap((t) => t.hits.map((h) => ({ t, h })))).sort((x, y) => Number(Boolean(x.h.twin)) - Number(Boolean(y.h.twin)));
    const handled = new Map(hits.map(({ h }) => [h, alsoChanged(c.nreg, h)?.line]).filter(([, line]) => line && line !== c.line));
    const kind = own[0].kind;
    const last = c.ins.target?.at(-1);
    const noun = NOUN[last?.type] || NOUN.point;
    const source = { changes: [c.n], lines: [c.line], acts: [c.nreg, ...hits.filter((x) => !x.h.self).map((x) => x.h.nreg)], hits: hits.map((x) => x.h) };
    const shown = hits.slice(0, SHOW_HITS).map(({ t, h }) => (kind === 'renumber' ? `на ${describe(pathSteps(t.element).steps, 'acc') || t.element} (стане ${refWords(t.newLabel)}) — ` : '') + hitText(c.nreg, t, h) + (handled.has(h) ? ` (це положення проєкт теж змінює — рядок ${handled.get(h)})` : ''));
    const allHandled = hits.every((x) => handled.has(x.h));
    const hiddenTwins = hits.slice(SHOW_HITS).filter((x) => x.h.twin).length;
    const more = hits.length > SHOW_HITS ? `; ще ${hits.length - SHOW_HITS}${hiddenTwins ? ` (з них ${hiddenTwins} — перевірте, чи про цей закон мова)` : ''}` : '';
    const also = c.r.problems?.length ? `. Крім того, ${c.r.problems.map((p) => human(p, c)).join('; ')}` : '';
    if (kind === 'restate') {
      addSelf({ kind: 'effects', ...source, title: cap(c.where), text: `на ${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]} ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Після нової редакції посилання лишаться — перевірте, чи вони досі слушні${also}` });
    } else if (allHandled) {
      addSelf({ kind: 'effects', ...source, title: cap(c.where), text: `на ${kind === 'delete' ? `${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]}` : 'старі номери'} ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Перевірте, чи ця зміна прибирає посилання${also}` });
    } else if (hits.every((x) => handled.has(x.h) || x.h.twin)) {
      // Чи це посилання саме на змінюваний закон, не видно (#229): не «виправити», а «перевірити».
      addSelf({ kind: 'effects', ...source, title: cap(c.where), text: `на ${kind === 'delete' ? `${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]}` : 'старі номери'}, можливо, ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Якщо мова про цей закон, ${kind === 'delete' ? 'після виключення посилання вестиме в нікуди' : 'після перенумерації посилання вкаже не на той елемент'}${also}` });
    } else if (kind === 'delete') {
      addFix({
        group: GROUP.effects, ...source, where: c.where,
        wrong: `На ${noun[5] === 'f' ? 'цю' : 'цей'} ${noun[2]} ${oneOrMore(hits.length)} ${shown.join('; ')}${more}. Після виключення ${hits.length === 1 ? 'посилання веде' : 'посилання ведуть'} в нікуди${also}`,
        todo: `Змінити й ${hits.length === 1 ? (hits[0].h.self ? describe(pathSteps(hits[0].h.where).steps, 'acc') || 'це положення' : hitPlace(c.nreg, hits[0].t, hits[0].h, 'acc')) : 'ці положення'} або не виключати ${noun[1]}`,
      });
    } else {
      addFix({
        group: GROUP.effects, ...source, where: c.where,
        wrong: `На старі номери ${hits.length === 1 ? 'посилається' : 'посилаються'}: ${shown.join('; ')}${more}. Після перенумерації ${hits.length === 1 ? 'посилання вкаже' : 'посилання вкажуть'} не на той елемент${also}`,
        todo: hits.length === 1 ? 'Оновити номер у цьому посиланні' : 'Оновити номер у цих посиланнях',
      });
    }
  }

  // ── 2–4. Помилки змін ──
  const alsoUnseen = (c) => (unverified.has(c.n) ? `. Посилань на ${c.steps.length ? ({ f: 'цю', n: 'це' }[NOUN[c.steps.at(-1).type]?.[5]] || 'цей') : 'цей'} ${NOUN[c.steps.at(-1)?.type]?.[2] || 'елемент'} сервер теж не перевіряв` : '');
  const inElement = (c) => {
    const el = describe(c.steps, 'loc');
    return el ? `${el.startsWith('а') ? 'в' : 'у'} ${el}${asNow(c)}` : `в елементі «${c.ins.targetRef || c.it.element}»`;
  };
  const phrases = new Map(); // n → схожа фраза в офіційному тексті
  for (const c of changes) {
    const { r, ins } = c;
    const base = { changes: [c.n], lines: [c.line], acts: [c.nreg], where: c.where };
    // Застереження «перевірте, чи це той документ» (#168) — окремо, наприкінці пункту: інакше воно губилося б серед підказок.
    // Так само «номер … прочитано як 17¹» (#291): без нього порада лишається конкретною («Дати інший номер …»).
    const problems = (r.problems || []).filter((p) => p !== r.docNote && p !== r.numNote).map((p) => human(p, c));
    const docTail = [r.numNote, r.docNote].filter(Boolean).map((x) => `. ${cap(x)}`).join('');
    if (r.status === 'no_element') {
      const m = missing(r.problems?.[0], c);
      addFix({
        ...base, group: GROUP.element,
        wrong: `${m ? `${m.head}${m.have ? `: ${m.have}` : ''}${problems.length > 1 ? `; ${problems.slice(1).join('; ')}` : ''}` : cap(problems.join('; '))}${alsoUnseen(c)}${docTail}`,
        todo: ins.op === 'restate' && m && NOUN[m.type] ? `Уточнити номер або доповнити ${NOUN[m.type][5] === 'f' ? 'новою' : 'новим'} ${NOUN[m.type][3]}` : 'Уточнити номер',
      });
    } else if (r.status === 'no_words') {
      const words = (ins.op === 'insert_after_words' ? ins.words?.after : ins.words?.old) ?? '';
      const loc = c.a?.structure && r.eId ? locate(c.a.structure, r.eId) : null;
      const official = loc?.found ? loc.text : r.oldText || '';
      const hint = problems[1] || '';
      const head = `Слів ${inQuotes(words, 160)} ${inElement(c)} немає`;
      let wrong = head;
      let todo = 'Звірити слова з офіційним текстом';
      const prior = findWords(official, words).length && !findWords(r.oldText ?? '', words).length ? earlier(c, official) : [];
      // Саме ті попередні зміни, що зачепили ці слова (а не будь-які зміни в тому самому пункті).
      const same = prior.filter((x) => !x.ins.words || [x.ins.words.old, x.ins.words.after].some((w) => w && (findWords(w, words).length || findWords(words, w).length)));
      const before = same.length ? same : prior;
      const last = c.steps.at(-1)?.type;
      if (before.length) {
        wrong = `Слова ${inQuotes(words, 160)} є в чинному тексті, але їх уже ${before.length > 1 ? 'змінюють попередні зміни' : 'змінює попередня зміна'} цього проєкту (${atLines(before.map((x) => x.line))})`;
        todo = 'Узгодити ці зміни між собою';
      } else if (last === 'sentence' && findWords(r.oldText ?? official, words).length) {
        wrong = `${head}: вони в іншому реченні`;
        todo = 'Уточнити, у якому реченні змінити слова';
      } else if (findWords(r.oldText ?? official, words).length) {
        // Розбір знайшов ці цифри лише в номері самого елемента («4. …») і зміною слів цього не вважає.
        wrong = `У тексті ${describe(c.steps, 'gen') || 'цього елемента'}${asNow(c)} ${inQuotes(words, 160)} немає: це лише номер на початку`;
      } else if (/^в елементі є: /u.test(hint)) {
        wrong = `${head}. Офіційно: ${hint.replace(/^в елементі є: /u, '')}`;
        todo = 'Записати слова так, як в офіційному тексті';
      } else {
        const ph = similarPhrase(words, official);
        if (ph) {
          phrases.set(c.n, ph.tokens);
          wrong = `${head}. Офіційно: «${inner(ph.shown)}»`;
          todo = `Виправити ${(ph.shown.match(/\*\*/g) || []).length === 2 && !/\*\*\S+\s[^*]*\*\*/u.test(ph.shown) ? 'слово' : 'слова'} в проєкті`;
        }
        const at = hint.match(/^ці слова є в: (.+) — можливо/u);
        if (at) {
          const list = at[1].split('; ').map((p) => describe(pathSteps(p).steps, 'nom') || p);
          wrong = `${wrong}. Такі слова є тут: ${list.join('; ')}`;
          if (!ph) todo = 'Звірити номер: можливо, ідеться про інше місце';
        } else if (hint) wrong = `${wrong}; ${hint}`;
      }
      addFix({ ...base, group: GROUP.words, wrong: `${wrong}${alsoUnseen(c)}${docTail}`, todo });
    } else if (r.status === 'many_words') {
      const words = (ins.op === 'insert_after_words' ? ins.words?.after : ins.words?.old) ?? '';
      const k = Number((r.problems?.[0]?.match(/(\d+) рази$/u) || [])[1]) || 2;
      addFix({
        ...base, group: GROUP.words,
        wrong: `Слова ${inQuotes(words, 160)} трапляються ${k} ${plural(k, 'раз', 'рази', 'разів')} ${inElement(c)}${alsoUnseen(c)}${docTail}`,
        todo: 'Уточнити, у якому саме абзаці чи реченні їх змінити',
      });
    } else if (r.status === 'numbering') {
      const taken = problems.map((p) => p.match(/^(.+?) уже є(?= в )/u)?.[1]);
      const next = problems.length === 1 && problems[0].match(/новий мав би бути (\S+), а не/u);
      let wrong = cap(problems.join('; '));
      let todo = 'Узгодити номери з чинним текстом';
      if (taken.length && taken.every(Boolean)) {
        wrong = `${cap(taken.join(', '))} уже є${c.steps.length ? ` ${inElement(c)}` : ''}`;
        todo = taken.length === 1 ? `Дати інший номер або викласти ${refWords(taken[0], 'acc')} в новій редакції` : 'Дати інші номери або викласти ці елементи в новій редакції';
      } else if (next) todo = `Дати новому елементу номер ${next[1]}`;
      else if (ins.op === 'restate') todo = 'Виправити номер елемента або номер на початку нової редакції';
      else if (ins.op === 'renumber') todo = 'Виправити перенумерацію';
      addFix({ ...base, group: GROUP.numbering, wrong: `${wrong}${alsoUnseen(c)}${docTail}`, todo });
    }
  }

  // ── Зміни, які має перевірити людина ──
  const unseenTail = (list) => {
    const xs = list.filter((c) => c.nreg && unverified.has(c.n));
    if (!xs.length) return '';
    return `. Чи посилаються на ${list.length > 1 ? 'ці елементи' : 'цей елемент'} інші норми, теж не перевірено${xs.length < list.length ? ` (${atLines(xs.map((c) => c.line))})` : ''}`;
  };
  // Заголовок документа змін назвав документ лише схоже на назву з постанови (ins.docUnsure, #168) чи з офіційного тексту акта
  // (r.docUnsure, inAct, #172) — одним пунктом на документ.
  const docUnsure = new Map();
  for (const c of changes.filter((x) => x.r.status === 'check_element')) {
    const u = c.ins.docUnsure || c.r.docUnsure;
    if (u) {
      const key = JSON.stringify([c.nreg, u.head, u.doc, Boolean(u.truncated), Boolean(u.inAct)]);
      if (!docUnsure.has(key)) docUnsure.set(key, { u, list: [] });
      docUnsure.get(key).list.push(c);
      continue;
    }
    addSelf({
      kind: 'check_element', changes: [c.n], lines: [c.line], acts: [c.nreg], title: cap(c.where),
      text: [
        `зміну можна внести, але сервер не певен, що це ${c.r.placeDoubt ? 'те місце' : 'той елемент'}: ${(c.r.problems || []).map((p) => human(p, c)).join('; ')}`,
        c.it.currentText ? `. Чинний текст: ${inQuotes(c.it.currentText, 350)}` : '', c.it.newText ? `. Після зміни: ${inQuotes(c.it.newText, 350)}` : '', unseenTail([c]),
      ].join(''),
    });
  }
  for (const { u, list } of docUnsure.values()) {
    const [first] = list;
    const one = list.length === 1;
    const names = u.truncated && u.inAct
      ? `назву прочитано не повністю: у заголовку документа змін сервер прочитав лише ${inQuotes(u.head, 300)}, в офіційному тексті акта — ${inQuotes(u.doc, 300)}`
      : u.truncated
        ? `назву документа в постанові прочитано не повністю: у заголовку документа змін — ${inQuotes(u.head, 300)}, а в постанові сервер прочитав лише ${inQuotes(u.doc, 300)}`
        : `у заголовку документа змін — ${inQuotes(u.head, 300)}, ${u.inAct ? 'в офіційному тексті акта' : 'у постанові'} — ${inQuotes(u.doc, 300)}`;
    // Інші застереження до цих змін (перша причина кожної — сам сумнів щодо документа).
    const other = list.flatMap((c) => (c.r.problems || []).slice(1).map((p) => `${one ? '' : `${c.place}: `}${human(p, c)}`));
    addSelf({
      kind: 'check_element', changes: list.map((c) => c.n), lines: list.map((c) => c.line), acts: uniq(list.map((c) => c.nreg)),
      title: one ? cap(first.where) : cap(changesWord(list.length)),
      after: one ? '' : ` (${listed(list, (c) => `${c.place} — ${inQuotes(wording(c.ins), 60)}`)})`,
      text: [
        `${u.inAct ? 'у документі з офіційного тексту акта' : 'у документі, названому в постанові,'} ${one ? 'ця зміна виконується' : 'ці зміни виконуються'}, але сервер не певен, що це той документ: ${names}`,
        other.length ? `. Крім того: ${other.join('; ')}` : '',
        one && first.it.currentText ? `. Чинний текст: ${inQuotes(first.it.currentText, 350)}` : '', one && first.it.newText ? `. Після зміни: ${inQuotes(first.it.newText, 350)}` : '',
        unseenTail(list),
      ].join(''),
    });
  }
  // Акт, якого сервер не отримав чи не визначив, — одним пунктом з усім, що від нього залежить.
  const unavailable = new Map(); // ключ причини → {reason, time, acts, changes, refLines, quoteLines, table}
  const lost = (key, reason) => {
    if (!unavailable.has(key)) unavailable.set(key, { key, reason, acts: new Set(), changes: [], refLines: [], quoteLines: [], tableLines: [] });
    return unavailable.get(key);
  };
  const lostReason = (a) => {
    if (!a) return null;
    if (a.skipped === 'time') return ['time', res.outage ? downAdvice(res.outage) : 'сервер не встиг отримати. Повторіть перевірку з тим самим текстом — вона продовжиться'];
    const failed = a.skipped || a.error;
    if (failed) return [`error:${portalReason(failed)}`, portalReason(failed)];
    if (a.noEdition || a.noEditionAtDate) return ['date', `на ${fmtDate(date)} такого тексту ще не було`];
    return null;
  };
  for (const c of changes) {
    const why = c.a && !c.a.results ? lostReason(c.a) : null;
    if (!why) continue;
    const u = lost(...why);
    u.acts.add(c.nreg);
    u.changes.push(c.n);
  }
  const groups = new Map();
  for (const c of changes) {
    if (!['unrecognized', 'unsupported'].includes(c.r.status) || (c.a && !c.a.results)) continue;
    const raw = (c.r.problems || []).join('; ');
    const unresolved = !c.nreg && !c.ins.annexed && /^акт не визначено: /u.test(raw);
    const reason = unresolved
      ? `сервер не визначив, який це акт — ${inQuotes(c.ins.act?.raw, 120)}: ${human(raw.replace(/^акт не визначено: /u, ''), c)}`
      : REASONS.find(([re]) => re.test(raw))?.[1] || human(raw, c) || 'сервер не розібрав цієї зміни';
    if (!groups.has(reason)) groups.set(reason, { reason, list: [], act: unresolved ? c.ins.act : null });
    groups.get(reason).list.push(c);
  }
  for (const g of groups.values()) {
    const [first] = g.list;
    const one = g.list.length === 1;
    const candidates = g.act ? amendments.unresolvedActs.find((u) => u.instructions.includes(first.n))?.candidates || [] : [];
    g.item = addSelf({
      kind: first.ins.annexed ? 'annexed' : first.r.status, changes: g.list.map((c) => c.n), lines: g.list.map((c) => c.line), acts: uniq(g.list.map((c) => c.nreg).filter(Boolean)),
      title: one ? `${cap(first.place)}` : cap(changesWord(g.list.length)),
      after: one ? ` (${inQuotes(wording(first.ins), 110)})` : ` (${listed(g.list, (c) => `${c.place} — ${inQuotes(wording(c.ins), 60)}`)})`,
      text: `${g.reason}${candidates.length ? `. Можливо: ${firstOf(candidates.map((x) => inQuotes(x.replace(/^\S+ — /u, ''), 90)), 3)}` : ''}${first.ins.annexed ? '. Чи посилаються інші норми на те, що він змінює, теж не перевірено' : unseenTail(g.list)}`,
    });
  }

  const looked = missedChanges(res.text, rep.instructions || []);
  const missed = looked.filter((x) => !x.rest);
  const rest = looked.find((x) => x.rest);
  if (rest) addSelf({ kind: 'missed', lines: [rest.line], title: `Текст від рядка ${rest.line}`, text: 'він задовгий, тож змін на кшталт «вилучити», «скасувати», «визнати таким, що втратив чинність» сервер тут не шукав. Перевірте його частинами' });
  for (const [is, text] of [
    [(x) => !x.head, 'сервер таких змін не розбирає («вилучити», «скасувати», «визнати таким, що втратив чинність» тощо), тож чи є цей елемент або акт і чи посилаються на нього інші норми, не перевірено'],
    [(x) => x.head && !x.annex, 'сказано про зміни, але жодної з них сервер не розпізнав'],
    [(x) => x.annex, 'зміни додаються окремим документом, а серед переданого тексту сервер побачив не всі такі документи. Перевірте, чи передано цей: без нього змін не перевірено'],
  ]) {
    const list = missed.filter(is);
    if (!list.length) continue;
    const [first] = list;
    addSelf({
      kind: 'missed', lines: list.map((x) => x.line), all: list, text,
      title: list.length === 1 ? `${cap(label(first.line) ? `${label(first.line)}, ` : '')}${label(first.line) ? 'рядок' : 'Рядок'} ${first.line}` : `${list.length} ${plural(list.length, 'рядок, схожий', 'рядки, схожі', 'рядків, схожих')} на зміни`,
      after: ` (${list.length === 1 ? inQuotes(first.text, 110) : listed(list, (x) => `рядок ${x.line} — ${inQuotes(x.text, 60)}`)})`,
    });
  }

  // Зміна виконується, але сервер має застереження. Найчастіше — «нумерацію наступних не змінено»: такі разом.
  // Лічба абзаців: перед цим абзацом є виключені, а check_amendments з якоїсь причини про це не сказав — теж застереження.
  const changeNotes = new Map();
  for (const c of changes) {
    const extra = [...(c.r.problems || []).map((p) => human(p, c))];
    const loc = c.r.status === 'ok' && c.r.eId && c.a?.structure ? locate(c.a.structure, c.r.eId) : null;
    if (loc?.found && loc.countNote && !extra.length) extra.push(human(low(loc.countNote), c));
    const unknown = unknownNote('change', c.r);
    if (unknown) extra.push(unknown);
    changeNotes.set(c.n, extra);
    if (unknown && c.r.status !== 'ok') addSelf({ kind: 'note', changes: [c.n], lines: [c.line], acts: [c.nreg].filter(Boolean), title: cap(c.where), text: unknown });
  }
  const noted = changes.filter((x) => x.r.status === 'ok' && changeNotes.get(x.n).length && !touched.has(x.n));
  const gaps = noted.filter((c) => c.r.problems?.length && changeNotes.get(c.n).length === c.r.problems.length && c.r.problems.every((p) => /^після виключення .+ нумерацію наступних \([^()]*\) не змінено$/u.test(p)));
  if (gaps.length > 1) {
    addSelf({
      kind: 'note', changes: gaps.map((c) => c.n), lines: gaps.map((c) => c.line), acts: uniq(gaps.map((c) => c.nreg)), title: 'Нумерація після виключення',
      text: `номери наступних елементів не змінено: ${listed(gaps, (c) => c.where)}. Перевірте, чи пропуск у нумерації — навмисний`,
    });
  }
  // Номери сторінок і відмітки про підпис у нових текстах (#296): у проєкті з PDF таких змін багато, тож одним пунктом.
  const skips = noted.filter((c) => !touched.has(c.n) && c.r.skipNote && c.r.problems.length === 1 && changeNotes.get(c.n).length === 1);
  if (skips.length > 1) {
    addSelf({
      kind: 'note', changes: skips.map((c) => c.n), lines: skips.map((c) => c.line), acts: uniq(skips.map((c) => c.nreg)), title: 'Чужі рядки в новому тексті',
      text: `${listed(skips, (c) => `${c.where} — ${c.r.skipNote.replace(/^у новому тексті /u, '')}`)}. Ці зміни можна внести; перевірте, чи пропущені рядки справді не належать до тексту`,
    });
  }
  for (const c of noted.filter((x) => !touched.has(x.n))) {
    addSelf({ kind: 'note', changes: [c.n], lines: [c.line], acts: [c.nreg], title: cap(c.where), text: `зміну можна внести, але ${changeNotes.get(c.n).join('; ')}` });
  }

  // ── Майбутні редакції змінюваних актів ──
  const futureOpen = new Set(); // зміни, для яких майбутню редакцію не звірено чи вона їх зачіпає
  const futureSaid = new Set(); // змінювані акти, про майбутні редакції яких уже сказано або з якими порівняно всі зміни
  // Порівнюють лише знайдений елемент: нерозібрану зміну чи елемент, якого зараз немає, з майбутньою редакцією ніхто не звіряв.
  const compared = (c) => !['unrecognized', 'unsupported', 'not_checked'].includes(c.r.status) && (c.r.eId || c.r.status === 'ok');
  for (const a of rep.acts.values()) {
    const mine = of(a.nreg).filter(compared);
    const rest = of(a.nreg).filter((c) => !compared(c));
    if (!a.future || !(mine.length + rest.length)) continue;
    futureSaid.add(a.nreg);
    for (const f of a.future) {
      const parts = [];
      const hit = new Set();
      const put = (list, text) => {
        if (!list.length) return;
        list.forEach((c) => hit.add(c.n));
        parts.push(`${text} — ${listed(list, (c) => `${describe(c.steps) || 'зміна'} (${c.place})`)}`);
      };
      if (f.more) put([...mine, ...rest], `є ще пізніші редакції (${f.more}), яких сервер не порівнював: зміни`);
      else {

        put(mine.filter((c) => f.changed.includes(c.r.eId)), 'змінюється');
        put(mine.filter((c) => f.missing.includes(c.r.eId)), 'у ній уже немає');
        const bad = f.error && !f.unparsed.length;
        // Старий текст (stale): «не змінюється» за ним — ще не перевірено, тож так і кажемо про кожну зміну.
        if (f.stale) {
          put(mine.filter((c) => f.unparsed.includes(c.r.eId) || !c.r.eId), 'не вдалося порівняти');
          put(mine.filter((c) => !hit.has(c.n)), 'у збереженому тексті така сама, а свіжого сервер не отримав');
        } else put(mine.filter((c) => (bad ? !hit.has(c.n) && (c.r.eId || c.r.status === 'ok') : f.unparsed.includes(c.r.eId) || (!c.r.eId && c.r.status === 'ok'))), f.outdated ? `не порівняно: ${low(noDot(f.outdated))}` : bad && LATE.test(f.error) ? `${res.outage ? 'не порівняно' : 'не встигли порівняти'}${again(' (повторіть перевірку)')}` : 'не вдалося порівняти');
        put(rest, 'не порівняно, бо сервер не розібрав зміни або не знайшов елемента');
      }
      const unknown = unknownNote('future', f);
      if (unknown) put([...mine, ...rest].filter((c) => !hit.has(c.n)), unknown);
      if (!parts.length) continue;
      hit.forEach((n) => futureOpen.add(n));
      addSelf({
        kind: 'future', changes: [...hit], lines: uniq([...hit].map((n) => byN.get(n).line)), acts: [a.nreg],
        title: `Майбутня редакція${f.more ? '' : /^\d/.test(f.label) ? ` від ${f.label}` : f.label.startsWith('«') ? ` ${f.label}` : ` (${f.label})`}`, after: ` (${actIn(a.nreg)})`,
        text: `${parts.join('; ')}. Звірте ці зміни з текстом, який діятиме пізніше`,
      });
    }
  }

  // ── Відносні посилання («абзацом другим цього пункту») ──
  // Знайдене (relativeHits) — привід перевірити, а не доведена помилка.
  const relative = new Map(); // n → [{t, h}]
  for (const e of eff.acts) {
    for (const h of e.relative || []) {
      const t = targetOf(e.nreg, h.target.eId);
      if (!t || !byN.has(t.instruction)) continue;
      if (!relative.has(t.instruction)) relative.set(t.instruction, []);
      relative.get(t.instruction).push({ t, h });
    }
  }
  for (const [n, hits] of relative) {
    const c = byN.get(n);
    const noun = NOUN[c.ins.target?.at(-1)?.type] || NOUN.point;
    const { kind } = hits[0].t;
    const say = ({ t, h }) => {
      const too = alsoChanged(c.nreg, h);
      return `${kind === 'renumber' ? `на ${describe(pathSteps(t.element).steps, 'acc') || t.element} — ` : ''}${hitPlace(c.nreg, t, h)}: «${inner(excerpt(h, h.ref))}»${too && too.n !== n ? ` (це положення проєкт теж змінює — рядок ${too.line})` : ''}`;
    };
    addSelf({
      kind: 'effects_relative', changes: [n], lines: [c.line], acts: [c.nreg], title: cap(c.where), all: hits.map(({ t, h }) => ({ element: t.element, where: h.where, snippet: h.snippet })),
      text: `${kind === 'renumber' ? 'на старі номери' : `на ${noun[5] === 'f' ? 'цю' : noun[5] === 'n' ? 'це' : 'цей'} ${noun[2]}`}, схоже, посилається${hits.length > 1 ? ' і сусідній текст:' : ''} ${firstOf(hits.map(say), SHOW_HITS)}. Перевірте, чи буде посилання слушним після ${kind === 'delete' ? 'виключення' : kind === 'renumber' ? 'перенумерації' : 'нової редакції'}`,
    });
  }

  // ── Посилання, яких сервер не побачив ──
  for (const e of effActs) {
    if (!e.targets.length || (e.complete && !unknownFields('linked', e.linked).length)) continue;
    const names = describeAll(e.targets.map((t) => pathSteps(t.element).steps));
    const external = e.targets.flatMap((t) => t.hits).filter((h) => !h.self).length;
    const l = e.linked;
    const details = [];
    let head;
    if (!l || l.state !== 'ready') {
      head = `інших актів сервер не переглядав, бо ${l?.state === 'building' ? "офіційний перелік зв'язків між актами ще завантажується — повторіть перевірку за хвилину" : l?.state === 'no_dokid' ? 'не вдалося знайти цей акт у переліку зв’язків' : "офіційний перелік зв'язків між актами зараз недоступний"}`;
    } else {
      head = external ? `знайдені названо вище, але перелік може бути неповним` : l.eligible ? 'у переглянутому немає, але перелік може бути неповним' : "в офіційному переліку зв'язків таких актів не вказано, але перелік може бути неповним";
      if (l.eligible) details.push(`переглянуто ${l.reviewed.length} з ${ofActs(l.eligible)}`);
      const old = l.reviewed.filter((r) => cardCopy(r.copy)).length;
      if (old) details.push(`за збереженими копіями — ${old}, їхніх новіших редакцій сервер не бачив`);
      const oldTexts = l.reviewed.filter((r) => r.copy && !cardCopy(r.copy)).length;
      if (oldTexts) details.push(`за збереженим раніше текстом — ${oldTexts}, свіжого сервер не отримав`);
      if (l.notReviewedTime) details.push(`${res.outage ? 'не переглянуто' : 'не встигли'} — ${l.notReviewedTime}${again(', повторіть перевірку')}`);
      const limited = l.errors.filter((x) => x.message === res.stop?.message);
      if (l.notReviewedStopped + limited.length) details.push(`${(res.stop?.kind !== 'rate_limited' && refusalShort(res.stop)) || 'портал не віддав'} — ${l.notReviewedStopped + limited.length}`);
      if (l.overLimit.length) details.push(`понад межу перегляду — ${l.overLimit.length}, перевірте їх вручну: ${firstOf(l.overLimit.map((d) => actIn(d.nreg, 0, 60)), 3, ', ')}`);
      const failed = l.errors.filter((x) => !limited.includes(x));
      const lost = failed.filter((x) => !outdated(x.message));
      if (lost.length) details.push(`не вдалося отримати: ${firstOf(lost.map((x) => actIn(x.nreg, 0, 60)), 3, ', ')}`);
      const aged = failed.filter((x) => outdated(x.message));
      if (aged.length) details.push(`не перевірено: ${firstOf(aged.map((x) => `${actIn(x.nreg, 0, 60)} — ${portalReason(x.message)}`), 3, '; ')}`);
      if (l.notInIndex) details.push(`нових актів, яких сервер ще не знає, — ${l.notInIndex}`);
      if (date && l.reviewed.length) details.push('ці акти — у поточних редакціях, а не на дату');
      if (l.inactive) details.push(`нечинних, яких не переглядали, — ${l.inactive}`);
      const unknown = unknownNote('linked', l);
      if (unknown) details.push(unknown);
      if (l.cardUnknown) details.push("кількість зв'язків не звірено з карткою акта");
      if (l.listIncomplete) details.push(`у картці акта таких зв'язків ${l.inCard}, у відкритому переліку — ${l.inLinks}`);
    }
    const ns = of(e.nreg).filter((c) => c.r.status === 'ok' && ['delete_element', 'restate', 'renumber'].includes(c.ins.op) && effectState(c) !== 'none').map((c) => c.n);
    addSelf({
      kind: 'effects_partial', changes: ns, lines: uniq(ns.map((n) => byN.get(n).line)), acts: [e.nreg],
      title: 'Посилання з інших актів', after: ` на ${firstOf(names, SHOW_LIST, ', ')}`,
      text: `${head}${details.length ? ` (${details.join('; ')})` : ''}. Висновку «ніхто не посилається» робити не можна`,
    });
  }
  const allUnseen = changes.filter((c) => c.r.status === 'ok' && effectState(c) === 'unseen');
  const moved = allUnseen.filter((c) => c.ins.op === 'insert_element');
  if (moved.length) {
    addSelf({
      kind: 'effects_unseen', changes: moved.map((c) => c.n), lines: moved.map((c) => c.line), acts: uniq(moved.map((c) => c.nreg)),
      title: 'Посилання після вставки', after: ` (${listed(moved, (c) => c.where)})`,
      text: 'номери наступних абзаців чи частин зсуваються. Чи посилаються на них інші норми, для таких змін сервер не перевіряє',
    });
  }
  const unseen = allUnseen.filter((c) => c.ins.op !== 'insert_element');
  if (unseen.length) {
    addSelf({
      kind: 'effects_unseen', changes: unseen.map((c) => c.n), lines: unseen.map((c) => c.line), acts: uniq(unseen.map((c) => c.nreg)),
      title: 'Посилання на змінені елементи', after: ` (${listed(unseen, (c) => c.where)})`,
      text: 'чи посилаються на них інші норми, для таких змін сервер не перевіряє',
    });
  }

  // ── 5. Посилання на акти ──
  const refItem = (row) => references.items.find((x) => x.nreg === row.r.doc.nreg && x.lines.includes(row.m.line) && titleKey(x.mention) === titleKey(row.m.raw));
  const found = refs.rows.filter((row) => row.r.state === 'found');
  const linesOf = (nreg) => uniq(found.filter((row) => row.r.doc.nreg === nreg).map((row) => row.m.line));
  const isIntro = (line) => firstChange !== null && line < firstChange && INTRO.test(srcLines[line - 1] ?? '');
  const refWhere = (lines, mention) => {
    const l = lines.length > 1 ? null : isIntro(lines[0]) ? 'вступ' : label(lines[0]);
    return `${l ? `${l}, ` : ''}${atLines(lines)}: ${inQuotes(mention, 130)}`;
  };
  // Нові елементи, які додає сам проєкт: посилання на них — не помилка, хоч у чинній редакції їх немає.
  const added = changes.filter((c) => c.ins.op === 'insert_element' && c.nreg).flatMap((c) => c.ins.insert.nums.map((num) => ({ c, steps: [...(c.ins.target || []), { type: c.ins.insert.type, num }] })));
  const newElement = (nreg, steps) => added.find((x) => x.c.nreg === nreg && (startsWithSteps(steps, x.steps) || inDotted(steps, x.steps))) || null;
  // Ціль зміни, яку вже перевірено як зміну: той самий акт, рядок (або заголовок блоку цих змін) і елемент.
  const asChange = (nreg, line, steps) => {
    const same = changes.find((c) => c.nreg === nreg && c.line === line && sameSteps(c.steps, steps));
    if (same) return same;
    if (!/:\s*$/u.test(srcLines[line - 1] ?? '')) return null;
    const next = changes.find((c) => c.line > line);
    return next && next.nreg === nreg && startsWithSteps(next.steps, steps) ? next : null;
  };

  const elementRows = new Map();
  const doubtful = []; // елементи, яких сервер не перевірив
  const suspended = [];
  const recount = []; // знайдені абзаци, перед якими є виключені: за іншою лічбою це інший абзац
  const newOk = [];
  const fusedSups = []; // «статті 312» знайдено як 31²: у базі номер злитий
  let elementsAll = 0;
  let elementsOk = 0; // знайдено, і жодного застереження до елемента немає
  const okActs = { elements: [], quotes: [] }; // у яких актах
  const openElements = new Set(); // акти, у яких згадано елементи, не охоплені перевіркою змін
  for (const row of found) {
    const { m, r } = row;
    const { nreg } = r.doc;
    const a = refs.acts.get(nreg);
    const say = (element, why) => doubtful.push({ line: m.line, nreg, element, why });
    if (m.elements.length) openElements.add(nreg);
    elementsAll += m.elements.length + (m.elementsMore || 0) + (m.elementsAnnex ? 1 : 0) + (m.elementsUnread ? 1 : 0) + (m.elementsStrayNote ? 1 : 0);
    const odd = [unknownNote('mention', m), unknownNote('resolved', r)].filter(Boolean).join('; ');
    if (odd) say(m.elementsRaw || m.raw, odd);
    if (m.elementsUncertain) say(m.elements.map((x) => refWords(x)).join('; '), human(m.elementsUncertain));
    if (m.elementsMore) say(m.elementsRaw || m.raw, `перелік довгий: перевірено перші ${m.elements.length}, ще ${m.elementsMore} — ні`);
    if (m.elementsAnnex) say(m.elementsAnnex, 'додатків у посиланнях сервер не шукає');
    if (m.elementsUnread) say([m.elementsUnread, m.elementsRaw].filter(Boolean).join(' '), `частину посилання не прочитано: «${m.elementsUnread}», перевірте самі`);
    if (m.elementsStrayNote) say(m.elementsStrayNote, 'з тексту не видно, чи це окремий номер, чи зайва цифра');
    for (const e of row.elements || []) {
      const steps = elementSteps(e.ref) || [];
      const twin = asChange(nreg, m.line, steps);
      if (e.found) {
        const unknown = unknownNote('element', e);
        if (unknown) say(refWords(e.ref), unknown);
        if (e.suspended) suspended.push({ line: m.line, nreg, element: refWords(e.ref), note: e.suspended });
        if (e.countNote) {
          const own = twin && self.find((x) => x.kind === 'check_element' && x.changes.includes(twin.n));
          if (own) own.lines = uniq([...own.lines, m.line]);
          else recount.push({ line: m.line, nreg, element: refWords(e.ref), text: e.text, note: e.countNote, short: e.count?.short || 'перед ним є виключені абзаци', parts: ['parts', 'note'].includes(e.count?.kind) });
        }
        if (e.fusedSup) fusedSups.push({ line: m.line, nreg, element: refWords(e.ref), sup: e.fusedSup });
        if (!unknown && !e.suspended && !e.countNote && !e.fusedSup) {
          elementsOk++;
          okActs.elements.push(nreg);
        }
        continue;
      }
      if (twin && twin.r.status !== 'ok') {
        const own = [...fix, ...self].find((x) => x.changes.includes(twin.n));
        if (own) {
          own.lines = uniq([...own.lines, m.line]);
          (own.references ||= []).push(refItem(row)?.mention || m.raw);
          continue;
        }
      }
      if (twin && e.unverifiable) continue; // елемент знайдено, коли перевіряли саму зміну
      // «Пункт 21», який додає сам проєкт, — не загублена цифра номера 2¹.
      if (e.unverifiable && !((e.lostSup || e.unclear) && newElement(nreg, steps))) {
        say(refWords(e.ref), human(low(e.error)));
        continue;
      }
      const fresh = newElement(nreg, steps);
      if (fresh) {
        const sure = fresh.c.r.status === 'ok' && !(fresh.c.ins.attachment && !m.elementsDoc && !parseReference(e.ref).steps?.some((s) => s.type === 'attachment'));
        const own = fresh.steps.at(-1);
        if (!writtenInside(fresh.c.ins.content, normalizeNum(own.num), steps)) say(refWords(e.ref), `${describe([own], 'acc')} додає сам проєкт, але в новому тексті такого елемента сервер не знайшов (${fresh.c.place})`);
        else if (sure) newOk.push({ line: m.line, nreg, element: refWords(e.ref), change: fresh.c.n });
        else say(refWords(e.ref), `у чинній редакції його немає; проєкт сам додає такий елемент (${fresh.c.place}), але чи це він, сервер не певен`);
        continue;
      }
      if (twin) {
        say(refWords(e.ref), 'сервер знайшов елемент, коли перевіряв саму зміну, але не знайшов за посиланням');
        continue;
      }
      const key = `${nreg}|${titleKey(m.raw)}`;
      if (!elementRows.has(key)) elementRows.set(key, { nreg, mention: m.raw, lines: [], errors: new Map(), mentions: new Set(), quoteLines: [] });
      const x = elementRows.get(key);
      x.lines = uniq([...x.lines, m.line]);
      x.mentions.add(m);
      x.errors.set(e.ref, { error: e.error, steps });
    }
    const why = lostReason(a);
    if (why && !(row.elements && !a.error)) {
      const u = lost(...why);
      u.acts.add(nreg);
      u.refLines.push(m.line);
    }
  }
  const ACT_ISSUE = [
    [/^акт втратив чинність/u, () => ['Акт втратив чинність', 'Послатися на чинний акт або прибрати посилання']],
    [/^акт не набрав чинності/u, () => ['Акт ще не набрав чинності', 'Звірити, коли він набирає чинності']],
    [/^дію акта зупинено/u, () => ['Дію акта зупинено', 'Звірити, чи можна на нього спиратися']],
    [/^назва інша: в базі «([\s\S]+)»$/u, (m) => [`Назва інша. Офіційно: ${inQuotes(m[1], 250)}`, 'Виправити назву']],
    [/^вид акта /u, (m) => [cap(m.input), 'Виправити вид акта']],
    [/^реєстрація /u, (m) => [cap(m.input), 'Виправити дату або номер реєстрації']],
    [/^реквізити /u, (m) => [cap(m.input), 'Виправити дату або номер акта']],
  ];
  const actRows = new Map(); // акт + зауваження → рядки тексту
  const regMissing = [];
  const oddIssues = []; // зауваження, якого звіт не знає: не вгадуємо, що виправити
  for (const row of found) {
    const item = refItem(row);
    for (const issue of item?.issues || []) {
      if (/^(?:елемент «|не вдалося перевірити|на дату перевірки)/u.test(issue)) continue;
      const rec = { nreg: row.r.doc.nreg, issue, mention: row.m.raw, lines: [], tableLines: [] };
      if (/^у базі немає відомостей/u.test(issue)) {
        regMissing.push({ ...rec, line: row.m.line });
        continue;
      }
      if (!ACT_ISSUE.some(([re]) => re.test(issue))) {
        oddIssues.push({ ...rec, line: row.m.line });
        continue;
      }
      const key = `${rec.nreg}|${issue}`;
      if (!actRows.has(key)) actRows.set(key, rec);
      actRows.get(key).lines = uniq([...actRows.get(key).lines, row.m.line]);
    }
  }
  // Акт, названий лише в порівняльній таблиці: змін до нього в тексті немає, тож місце зауваження — рядок таблиці з його назвою.
  const tableOnly = new Map(); // акт → { tableLines, heading, heads }
  for (const b of rep.table?.blocks || []) {
    if (!b.nreg || rep.acts.get(b.nreg)?.list.length) continue;
    if (!tableOnly.has(b.nreg)) tableOnly.set(b.nreg, { tableLines: [], heading: b.heading, heads: [] });
    tableOnly.get(b.nreg).tableLines.push(b.line);
    tableOnly.get(b.nreg).heads.push({ heading: b.heading, line: b.line, act: b.act });
  }
  // Той самий акт названо в таблиці різними заголовками: реквізити кожного звіряємо окремо (за переліком документів, без мережі).
  // Не вдалося — як і раніше, зауваження перевірки змін (за першим заголовком) стосується всіх рядків.
  for (const [nreg, only] of tableOnly) {
    const each = uniq(only.heads.map((h) => h.heading)).length > 1 && res.index && only.heads.every((h) => h.act)
      ? only.heads.map((h) => ({ ...h, r: resolveMention({ ...h.act, elements: [] }, res.index, res.dicts, { twins: true }) }))
      : null;
    only.heads = each?.every((h) => h.r.state === 'found' && h.r.doc.nreg === nreg) ? each.map(({ heading, line, r }) => ({ heading, line, issues: r.issues || [] })) : null;
  }
  // Де зауваження до акта лише з таблиці: стан — для всього акта; реквізити — лише заголовки, у яких вони хибні.
  const tablePlace = (only, issue) => {
    const hs = only.heads && !/^(?:акт |дію )/u.test(issue) ? only.heads.filter((h) => h.issues.includes(issue)) : [];
    return hs.length ? { mention: hs[0].heading, tableLines: uniq(hs.map((h) => h.line)) } : { mention: only.heading, tableLines: only.tableLines };
  };
  const tableWhere = (tableLines, heading) => `${atLines(tableLines)} таблиці: ${inQuotes(heading, 130)}`;
  // Змінюваний акт (чи акт лише з таблиці), якого перевірка посилань не побачила: його стан і реквізити — з перевірки змін.
  for (const a of rep.acts.values()) {
    const only = a.list.length ? null : tableOnly.get(a.nreg);
    if (!a.list.length && !only) continue;
    const seen = [...actRows.values()].filter((x) => x.nreg === a.nreg);
    const status = { 1: 'акт втратив чинність', 3: 'дію акта зупинено', 6: 'акт не набрав чинності' }[a.summary?.status?.code ?? a.doc.status];
    const issues = only?.heads ? uniq(only.heads.flatMap((h) => h.issues)) : a.issues || [];
    for (const issue of [...issues, ...(status ? [status] : [])]) {
      const place = only ? tablePlace(only, issue) : null;
      const had = seen.find((x) => x.issue === issue);
      if (had) {
        // Те саме вже сказала перевірка посилань: не дублюємо, лише дописуємо рядки таблиці.
        if (only) had.tableLines = uniq([...had.tableLines, ...place.tableLines]);
        continue;
      }
      if (/^у базі немає відомостей/u.test(issue)) {
        if (only && !regMissing.some((x) => x.nreg === a.nreg)) regMissing.push({ nreg: a.nreg, issue, mention: place.mention, line: place.tableLines[0], table: true });
        continue;
      }
      if (!ACT_ISSUE.some(([re]) => re.test(issue))) {
        if (!oddIssues.some((x) => x.nreg === a.nreg && x.issue === issue)) {
          oddIssues.push(only ? { nreg: a.nreg, issue, mention: place.mention, line: place.tableLines[0], table: true } : { nreg: a.nreg, issue, mention: a.list[0].act?.raw || a.doc.title, line: a.list[0].line });
        }
        continue;
      }
      actRows.set(`${a.nreg}|${issue}`, only
        ? { nreg: a.nreg, issue, mention: place.mention, lines: [], tableLines: place.tableLines }
        : { nreg: a.nreg, issue, mention: a.list[0].act?.raw || a.doc.title, lines: uniq(a.list.map((ins) => ins.line)), tableLines: [] });
    }
  }
  const lineWord = (x) => `рядок ${x.line}${x.table ? ' таблиці' : ''}`;
  const badActs = new Set();
  for (const x of actRows.values()) {
    badActs.add(x.nreg);
    const [wrong, todo] = ACT_ISSUE.map(([re, f]) => [x.issue.match(re), f]).find(([m]) => m).map((m, k, all) => (k ? m(all[0]) : null))[1];
    // Зміни до цього акта перевірено за актом, який знайшов сервер: якщо акт не той чи нечинний, «без зауважень» вони не є.
    const status = /^(?:акт |дію )/u.test(x.issue);
    const hang = of(x.nreg).filter((c) => {
      if (status) return true;
      const near = found.filter((row) => row.r.doc.nreg === x.nreg && row.m.line <= c.line).map((row) => row.m.line);
      return !near.length || x.lines.includes(Math.max(...near));
    });
    const where = x.lines.length ? `${refWhere(x.lines, x.mention)}${x.tableLines.length ? ` і ${atLines(x.tableLines)} таблиці` : ''}` : tableWhere(x.tableLines, x.mention);
    addFix({
      group: GROUP.reference, lines: x.lines, tableLines: x.tableLines, acts: [x.nreg], changes: hang.map((c) => c.n), references: [x.mention], where,
      wrong: `${wrong}${hang.length ? `. Від цього залежать і зміни до нього (${atLines(hang.map((c) => c.line))})` : ''}`, todo,
    });
  }
  const unresolvedQuotes = [];
  refs.quotes.forEach((q, k) => {
    if (q.result.status !== 'not_checked') return;
    const home = [...elementRows.values()].find((x) => x.mentions.has(q.mention));
    if (home) home.quoteLines.push(q.line);
    else unresolvedQuotes.push({ q, v: references.quotes[k] });
  });
  for (const x of elementRows.values()) {
    const texts = [...x.errors.values()].map(({ error, steps }) => {
      const m = missing(error, x, steps);
      return m ? `${m.head}${m.have ? `: ${m.have}` : ''}` : cap(human(error));
    });
    addFix({
      group: GROUP.reference, lines: x.lines, acts: [x.nreg], references: [x.mention], where: refWhere(x.lines, x.mention),
      wrong: `${uniq(texts).join('; ')}${x.quoteLines.length ? `. Цитату (${atLines(x.quoteLines)}) через це не звірено` : ''}`,
      todo: x.lines.every(isIntro) ? 'Виправити підставу' : 'Виправити посилання',
    });
  }
  // Цитати.
  let quotesOk = 0;
  const formQuotes = [];
  const doubtfulQuotes = [];
  refs.quotes.forEach((q, k) => {
    const r = q.result;
    const v = references.quotes[k];
    if (r.status === 'not_checked') return;
    const unknown = unknownNote('quote', r);
    if (r.status === 'exact' && !unknown) {
      quotesOk++;
      okActs.quotes.push(q.act?.nreg);
      return;
    }
    // «крім форм слів» ніколи не «збігається»: чи змінено лише відмінок, вирішує людина — навіть для одного-двох слів.
    if (r.status === 'forms' && !unknown) {
      formQuotes.push({ q, v });
      return;
    }
    const at = q.targetLabels?.length ? q.targetLabels.map((x) => describe(pathSteps(x).steps, 'loc') || x).join(', ') : '';
    const place = at ? `${at.startsWith('а') ? 'В' : 'У'} ${at}` : 'В акті';
    const later = r.oldSkipped ? `. Попередніх редакцій ${res.outage ? '' : 'ще '}не переглянуто${again(' — повторіть перевірку')}` : r.oldError ? noOld(r.oldError) : r.oldStale && r.status !== 'old' ? `. Попередню редакцію звірено${staleMark(r.oldStale)}` : '';
    const there = describe(pathSteps(r.where).steps) || r.where;
    const forms = ' (там збігаються не всі форми слів)';
    const say = {
      diff: () => [`У проєкті: «${inner(r.diff.quote)}». Офіційно: «${inner(r.diff.official)}»`, 'Виправити цитату за офіційним текстом'],
      elsewhere: () => [`${place} такого тексту немає, він є в іншому місці: ${there}${r.exact === false ? forms : ''}`, 'Виправити номер елемента'],
      old: () => [`У чинній редакції інакше: такий текст був у редакції від ${fmtDate(r.oldEdition)} (шукали в усьому акті${r.oldMatch === 'forms' ? '; збігаються не всі форми слів' : ''})${r.changedIn ? `, його змінено ${fmtDate(r.changedIn.date)}` : ''}${staleMark(r.oldStale)}`, 'Оновити цитату за чинною редакцією'],
      absent: () => [`${place} такого ${r.short ? 'виразу' : 'тексту'} немає`, 'Звірити цитату з офіційним текстом'],
    }[r.status];
    const [wrong, todo] = unknown || !say ? [unknown || `сервер позначив її «${v.label || r.status}»`, null] : say();
    // Лічба абзаців непевна: «такого тексту немає» — лише за лічбою сервера, тож помилкою цього не називаємо.
    const shaky = q.row?.elements?.find((e) => e.found && e.countNote);
    if (!todo || shaky) {
      doubtfulQuotes.push({ q, v, why: `${todo ? low(wrong) : wrong}${shaky ? `. Але лічба ${['parts', 'note'].includes(shaky.count?.kind) ? 'частин' : 'абзаців'} тут непевна (${shaky.count?.short || 'перед ним є виключені абзаци'}) — можливо, йдеться про ${['parts', 'note'].includes(shaky.count?.kind) ? 'іншу частину' : 'інший абзац'}` : ''}`, later });
      return;
    }
    addFix({ group: GROUP.reference, lines: [q.line], acts: [v.nreg].filter(Boolean), quotes: [v.quote], where: `${label(q.line) ? `${label(q.line)}, ` : ''}рядок ${q.line}: цитата ${inQuotes(v.quote, 100)}`, wrong: `${wrong}${later}`, todo });
  });

  if (doubtfulQuotes.length) {
    addSelf({
      kind: 'quotes', lines: uniq(doubtfulQuotes.map((x) => x.q.line)), acts: uniq(doubtfulQuotes.map((x) => x.v.nreg).filter(Boolean)), title: 'Цитати, про які сервер не певен',
      text: listed(doubtfulQuotes, ({ q, v, why, later }) => `рядок ${q.line} — ${inQuotes(v.quote, 70)}: ${noDot(short(why, 360))}${later}`, (x) => x.q.line),
    });
  }

  // Що перевірити самостійно серед посилань.
  if (doubtful.length) {
    addSelf({
      kind: 'elements', lines: uniq(doubtful.map((x) => x.line)), acts: uniq(doubtful.map((x) => x.nreg)), title: 'Посилання, які сервер не перевірив',
      text: listed(doubtful, (x) => `рядок ${x.line} — ${short(x.element, 90)} (${actIn(x.nreg, 0, 60)}): ${noDot(short(x.why, 260))}`), all: doubtful,
    });
  }
  if (fusedSups.length) {
    addSelf({
      kind: 'fused_sup', lines: uniq(fusedSups.map((x) => x.line)), acts: uniq(fusedSups.map((x) => x.nreg)), title: 'Номер без маленької цифри', all: fusedSups,
      text: `${listed(fusedSups, (x) => `рядок ${x.line} — ${x.element} (${actIn(x.nreg, 0, 60)}): у базі це ${x.sup}`)}. Перевірте, чи в документі маленька цифра є: копіювання з Word і PDF її зливає`,
    });
  }
  if (recount.length) {
    const parts = recount.filter((x) => x.parts).length; // частини без номерів, серед яких є виключені (#208), рядки після примітки (#210)
    const [many, one, those] = !parts ? ['абзаців', 'інший абзац', 'ті абзаци'] : parts === recount.length ? ['частин', 'іншу частину', 'ті частини'] : ['частин і абзаців', 'іншу частину чи абзац', 'ті частини й абзаци'];
    addSelf({
      kind: 'recount', lines: uniq(recount.map((x) => x.line)), acts: uniq(recount.map((x) => x.nreg)), title: `Лічба ${many}`, all: recount,
      text: `${listed(recount, (x) => `рядок ${x.line} — ${x.element} (${actIn(x.nreg, 0, 60)}): сервер узяв ${inQuotes(x.text, 90)} (${x.short})`)}. За іншою лічбою номер може вказувати на ${one}. Перевірте, чи це ${recount.length > 1 ? those : parts ? 'та частина' : 'той абзац'}`,
    });
  }
  if (oddIssues.length) {
    addSelf({
      kind: 'other', lines: uniq(oddIssues.filter((x) => !x.table).map((x) => x.line)), tableLines: uniq(oddIssues.filter((x) => x.table).map((x) => x.line)),
      acts: uniq(oddIssues.map((x) => x.nreg)), title: 'Зауваження до згаданих актів', all: oddIssues,
      text: listed(oddIssues, (x) => `${lineWord(x)} — ${actIn(x.nreg, 0, 60)}: ${human(x.issue)}`, undefined, (x) => x.table),
    });
  }
  // Застереження до самого акта, якого звіт не знає.
  const oddActs = [...[...refs.acts.values()].map((a) => [a.nreg, unknownNote('refAct', a)]), ...[...rep.acts.values()].map((a) => [a.nreg, unknownNote('amendAct', a)]), ...effActs.map((e) => [e.nreg, unknownNote('effectAct', e)])].filter(([, x]) => x);
  // Новий перелік застережень на верхньому рівні відповіді, про який звіт ще не знає: мовчки не зникає.
  const oddTop = uniq([
    ['references', refs], ['referencesView', references], ['amendments', rep], ['amendmentsView', amendments], ['table', rep.table], ['tableView', amendments.table], ['effects', eff], ['effectsView', effects],
  ].map(([kind, x]) => unknownNote(kind, x)).filter(Boolean));
  for (const text of oddTop) addSelf({ kind: 'other', title: 'Перевірка в цілому', text });
  const doubtedActs = new Set([...oddIssues.map((x) => x.nreg), ...oddActs.map(([nreg]) => nreg), ...found.filter((row) => unknownNote('mention', row.m) || unknownNote('resolved', row.r)).map((row) => row.r.doc.nreg)]);
  for (const [nreg, text] of oddActs) addSelf({ kind: 'other', acts: [nreg], changes: of(nreg).map((c) => c.n), lines: linesOf(nreg), title: cap(actIn(nreg)), text });
  if (suspended.length) {
    addSelf({
      kind: 'suspended', lines: uniq(suspended.map((x) => x.line)), acts: uniq(suspended.map((x) => x.nreg)), title: 'Дію норми зупинено',
      after: ' (за приміткою бази)', text: listed(suspended, (x) => `рядок ${x.line} — ${x.element} (${actIn(x.nreg, 0, 60)}): «${inner(x.note)}»`), all: suspended,
    });
  }
  // Нерозпізнані згадки: якщо той самий акт уже названо серед змін — не повторюємо.
  const inGroups = (m) => [...groups.values()].filter((g) => g.act && g.act.kind === m.kind && g.act.num === m.num && g.act.date === m.date && titleKey(g.act.title) === titleKey(m.title));
  const unknown = refs.rows.filter((row) => {
    if (row.r.state === 'found') return false;
    const same = inGroups(row.m);
    for (const g of same) g.item.lines = uniq([...g.item.lines, row.m.line]);
    return !same.length;
  });
  if (unknown.length) {
    const base = references.indexDate ? `. Перелік документів бази — станом на ${fmtDate(references.indexDate.replace(/-/g, ''))}: новіших актів у ньому ще немає` : '';
    addSelf({
      kind: 'unresolved', lines: uniq(unknown.map(({ m }) => m.line)), title: 'Акти, які сервер не розпізнав',
      text: listed(unknown, ({ m, r }) => `рядок ${m.line} — ${inQuotes(m.raw, 110)}: ${human(r.reason)}${maybeTitles(m, r.candidates).length ? ` (можливо: ${firstOf(maybeTitles(m, r.candidates), 2)})` : ''}`, (x) => x.m.line) + base,
      all: unknown.map(({ m, r }) => ({ line: m.line, mention: m.raw, reason: r.reason })),
    });
  }
  if (regMissing.length) {
    addSelf({
      kind: 'registration', lines: uniq(regMissing.filter((x) => !x.table).map((x) => x.line)), tableLines: uniq(regMissing.filter((x) => x.table).map((x) => x.line)),
      acts: uniq(regMissing.map((x) => x.nreg)), title: "Реєстрація в Мін'юсті",
      text: `${listed(regMissing, (x) => `${lineWord(x)} — ${actIn(x.nreg, 0, 60)}`, undefined, (x) => x.table)}: у базі немає відомостей про неї, звірити дату й номер реєстрації нема з чим`,
    });
  }
  const viaOther = found.filter((row) => row.r.via === 'alias' || row.r.via === 'context');
  if (viaOther.length) {
    const byName = new Map();
    for (const { m, r } of viaOther) {
      const name = r.via === 'alias' ? m.aliasName : 'зазначений';
      const key = `${name}|${r.doc.nreg}`;
      if (!byName.has(key)) byName.set(key, { name, nreg: r.doc.nreg, lines: [] });
      byName.get(key).lines.push(m.line);
    }
    addSelf({
      kind: 'alias', lines: uniq(viaOther.map(({ m }) => m.line)), acts: uniq(viaOther.map(({ r }) => r.doc.nreg)), title: 'Скорочені назви актів',
      text: `${listed([...byName.values()], (x) => `«${x.name}» (${atLines(x.lines)}) — сервер вважає, що це ${isLaw(x.nreg) ? actIn(x.nreg) : `${actIn(x.nreg)} ${inQuotes(titleOf(x.nreg), 70)}`}`, (x) => x.lines[0])}. Звірте, чи це той акт`,
    });
  }
  if (formQuotes.length) {
    addSelf({
      kind: 'quotes', lines: uniq(formQuotes.map((x) => x.q.line)), acts: uniq(formQuotes.map((x) => x.v.nreg).filter(Boolean)), title: 'Цитати збігаються не в усіх словах',
      text: `${listed(formQuotes, ({ q, v }) => `рядок ${q.line} — ${inQuotes(v.quote, 70)}: ${q.result.forms.map(([x, y]) => `«${x}» (офіційно «${y}»)`).join(', ')}`, (x) => x.q.line)}. Перевірте, чи лише відмінок змінено`,
    });
  }
  for (const { q, v } of unresolvedQuotes) {
    const a = q.act || (v.nreg ? refs.acts.get(v.nreg) : null);
    const why = lostReason(a);
    if (why) lost(...why).quoteLines.push(q.line);
  }
  const loose = unresolvedQuotes.filter(({ q, v }) => !lostReason(q.act || (v.nreg ? refs.acts.get(v.nreg) : null)));
  if (loose.length) {
    addSelf({
      kind: 'quotes', lines: uniq(loose.map((x) => x.q.line)), acts: uniq(loose.map((x) => x.v.nreg).filter(Boolean)), title: 'Цитати, які сервер не звірив',
      text: listed(loose, ({ q, v }) => `рядок ${q.line} — ${inQuotes(v.quote, 70)}: ${human(q.result.reason)}${q.result.diff ? `. В останньому акті: «${inner(q.result.diff.official)}»` : ''}${q.result.oldError ? noOld(q.result.oldError) : q.result.oldStale ? `. Попередню редакцію звірено${staleMark(q.result.oldStale)}` : ''}`, (x) => x.q.line),
    });
  }
  // Стан акта, який не означає ні «чинний», ні «втратив чинність».
  const odd = uniq([...refs.acts.keys(), ...[...rep.acts.values()].filter((a) => a.list.length).map((a) => a.nreg), ...tableOnly.keys()]).filter((n) => statusOf(n) && !IN_FORCE.has(statusOf(n).code) && ![1, 3, 6].includes(statusOf(n).code));
  if (odd.length) {
    addSelf({
      kind: 'status', acts: odd, changes: odd.flatMap((n) => of(n).map((c) => c.n)), lines: uniq(found.filter((x) => odd.includes(x.r.doc.nreg)).map((x) => x.m.line)),
      tableLines: uniq(odd.flatMap((n) => tableOnly.get(n)?.tableLines || [])), title: 'Чинність акта',
      text: `${listed(odd, (n) => `${actIn(n)} — у базі стан «${statusOf(n).label}»`, (n) => linesOf(n)[0] ?? of(n)[0]?.line ?? tableOnly.get(n)?.tableLines[0], (n) => linesOf(n)[0] === undefined && of(n)[0]?.line === undefined && tableOnly.has(n))}. Звірте, чи діють згадані норми`,
    });
  }
  // Змінюваний акт тут не повторюємо, лише якщо про нього вже сказано вище (а елементів, згаданих поза змінами, немає).
  const futureActs = references.future.filter((f) => !futureSaid.has(f.nreg) || openElements.has(f.nreg));
  if (futureActs.length) {
    addSelf({
      kind: 'future', acts: futureActs.map((f) => f.nreg), title: 'Майбутні редакції згаданих актів',
      text: `${listed(futureActs, (f) => `${actIn(f.nreg)} — ${firstOf(f.editions, 3, ', ')}`, (f) => linesOf(f.nreg)[0])}. Чи змінять вони згадані норми, сервер не порівнював`, all: futureActs,
    });
  }
  if (references.euActs.length) {
    const eu = new Map();
    for (const e of references.euActs) {
      const key = e.raw.replace(/^\p{L}+/u, (w) => w.slice(0, 5).toLowerCase());
      if (!eu.has(key)) eu.set(key, { raw: e.raw, lines: [] });
      eu.get(key).lines.push(e.line);
    }
    addSelf({ kind: 'eu', lines: uniq(references.euActs.map((e) => e.line)), title: 'Акти ЄС', text: `${listed([...eu.values()], (e) => `${short(e.raw, 80)} (${atLines(e.lines)})`, (e) => e.lines[0])}. У базі Ради їх немає, тож сервер їх не перевіряє` });
  }

  // ── 6. Порівняльна таблиця ──
  // Точні розбіжності — рядками у «Виправити». Усе інше про таблицю одного акта — одним пунктом: інакше за нотатками про
  // таблицю людина не побачить решти. Усі рядки таблиці — у tableLines, подробиці — в all.
  const t = amendments.table;
  const tableOk = { checked: 0, matched: 0, noColumns: false, acts: [] };
  if (t) {
    const blocks = rep.table.blocks.filter((b) => b.nreg);
    const groups = new Map(); // акт → його частини таблиці
    blocks.forEach((b, k) => {
      const a = rep.acts.get(b.nreg);
      const why = !a.results ? lostReason(a) : null;
      if (why) {
        const u = lost(...why);
        u.acts.add(b.nreg);
        u.tableLines.push(b.line);
        return;
      }
      if (!groups.has(b.nreg)) groups.set(b.nreg, []);
      groups.get(b.nreg).push({ b, v: t.blocks[k], a });
    });
    const column = (x) => ({ left: ' (ліва колонка)', right: ' (права колонка)' }[x.side] || '');
    const pair = (x) => `У таблиці: «${inner(boldMark(x.fragment.new))}». ${x.against === 'after' ? 'Після змін проєкту' : 'Офіційно'}: «${inner(boldMark(x.fragment.old))}»`;
    const brief = (x) => `рядок ${x.line}${column(x)} — у таблиці «${inner(boldMark(around(x.fragment.new)))}», ${x.against === 'after' ? 'після змін' : 'офіційно'} «${inner(boldMark(around(x.fragment.old)))}»`;
    /** Речення про таблицю в цілому: початок без назви акта, частини з невизначеним актом, рядки з кількома колонками. */
    const whole = { say: [], lines: [] };
    if (!t.blocks.length && !t.unresolved.length) whole.say.push('сервер не знайшов у ній назви акта, тож не звіряв. Вставте таблицю з Word разом із рядком, де названо акт');
    if (t.orphans) {
      const ls = rep.table.orphanParas.map((p) => p.line);
      whole.lines.push(...ls);
      whole.say.push(`не звірено абзаци до першої назви акта — ${atLines(ls)}: незрозуміло, якого акта вони стосуються`);
    }
    if (t.unresolved.length) {
      whole.lines.push(...t.unresolved.map((u) => u.line));
      whole.say.push(`не звірено частини, у яких сервер не визначив акт, — ${t.unresolved.slice(0, SHOW_EXAMPLES).map((u) => `рядок ${u.line} «${inner(short(u.heading, 90))}»: ${human(u.reason)}`).join('; ')}${t.unresolved.length > SHOW_EXAMPLES ? `; ще ${atLines(t.unresolved.slice(SHOW_EXAMPLES).map((u) => u.line))}` : ''}`);
    }
    if (t.wide) whole.say.push(`не звірено рядки з кількома колонками (зазвичай це таблиці з додатків) — ${t.wide}`);
    for (const [nreg, parts] of groups) {
      const { a } = parts[0];
      const say = [];
      const lines = [];
      const all = [];
      const rest = [];
      let checked = 0;
      let matched = 0;
      let empty = false;
      let sureMatch = 0; // абзаци частин, до яких немає невідомого звіту застереження
      const noColumns = parts.some((x) => x.v.noColumns);
      for (const { b, v } of parts) {
        if (v.implicit) {
          say.push(`назви акта в ній немає — сервер звірив її з єдиним актом, який змінює проєкт (${actIn(nreg)}); перевірте, чи це той акт${v.implicitUnsure ? ": проєкт містить рядки змін, які сервер не розібрав чи не прив'язав до акта" : ''}`);
          lines.push(b.line);
        }
        if (!b.result) {
          say.push(`не звірено: ${human(v.error || 'текст акта не отримано')}`);
          lines.push(b.line);
          continue;
        }
        const unknown = [unknownNote('tableBlock', b.result), ...b.result.items.map((x) => unknownNote('tableItem', x))].filter(Boolean);
        if (unknown.length) {
          say.push(...uniq(unknown).slice(0, SHOW_EXAMPLES));
          lines.push(b.line, ...b.result.items.filter((x) => unknownNote('tableItem', x)).map((x) => x.line));
        }
        // Заголовок — лише назва, а законів із нею кілька (#229): з яким звірено, каже звіт, а «без зауважень» — ні.
        if (v.twin) {
          say.push(v.twin);
          lines.push(b.line);
        }
        checked += v.checked;
        matched += v.matched;
        if (!unknown.length && !v.twin) sureMatch += v.matched;
        if (!v.checked) {
          empty = true;
          lines.push(b.line);
        }
        // Та сама помилка, що в словах зміни: рядок таблиці дописуємо до неї — лише коли іншої розбіжності в абзаці немає.
        rest.push(...b.result.items.filter((x) => {
          if (!x.official || v.noColumns) return true;
          const c = changes.find((y) => y.nreg === nreg && phrases.has(y.n) && [y.ins.words?.old, y.ins.words?.after, y.ins.words?.new].some((w) => w && onlyTheseWords(x.text, w, phrases.get(y.n), x.official)));
          if (!c) return true;
          const row = fix.find((f) => f.group === GROUP.words && f.changes.includes(c.n));
          row.tableLines = uniq([...row.tableLines, x.line]);
          return false;
        }));
      }
      tableOk.checked += checked;
      tableOk.matched += sureMatch;
      tableOk.noColumns ||= noColumns;
      tableOk.acts.push(nreg);
      // Те саме, що в check_amendments: і нерозібрані рядки, не прив'язані до жодного акта.
      const unapplied = Boolean(a.unapplied);
      const differs = rest.filter((x) => x.status === 'differs');
      const sure = noColumns ? [] : differs.filter((x) => x.side !== 'unknown' || !unapplied);
      for (const x of sure.slice(0, SHOW_TABLE)) {
        addFix({ group: GROUP.table, tableLines: [x.line], acts: [nreg], where: `рядок ${x.line} таблиці${column(x)}`, wrong: pair(x), todo: x.against === 'after' ? 'Узгодити таблицю з текстом змін' : 'Виправити таблицю за офіційним текстом' });
      }
      if (sure.length > SHOW_TABLE) {
        const more = sure.slice(SHOW_TABLE);
        addFix({ group: GROUP.table, tableLines: more.map((x) => x.line), acts: [nreg], where: `${atLines(more.map((x) => x.line))} таблиці`, wrong: `Ще ${more.length} ${plural(more.length, 'розбіжність', 'розбіжності', 'розбіжностей')} (${actIn(nreg)})`, todo: 'Звірити ці рядки', items: more });
      }
      const approx = differs.filter((x) => !sure.includes(x));
      const absent = rest.filter((x) => x.status === 'not_found');
      const waiting = rest.filter((x) => x.status === 'not_applied');
      const other = rest.filter((x) => !['differs', 'not_found', 'not_applied'].includes(x.status));
      if (empty) say.push('під назвою акта сервер не знайшов жодного положення, тож звіряти не було чого. Вставте таблицю з Word разом із положеннями');
      if (noColumns && checked) say.push(`схоже, скопійована з PDF, тож звірка приблизна: збігаються ${matched} з ${checked} абзаців`);
      let examples = SHOW_EXAMPLES;
      const list = (head, xs, show) => {
        if (!xs.length) return;
        const shown = show ? xs.slice(0, examples) : [];
        examples -= shown.length;
        const where = shown.length === xs.length ? '' : `${atLines(xs.map((x) => x.line))}${shown.length ? ', наприклад: ' : ''}`;
        say.push(`${head} ${where}${shown.map((x) => show(x)).join('; ')}`);
        lines.push(...xs.map((x) => x.line));
        all.push(...xs);
      };
      list(noColumns ? 'не збігаються' : 'не збігаються (приблизно: колонку цих абзаців не визначено, а частину змін сервер не вніс)', approx, (x) => brief(x));
      list(noColumns ? 'не зіставлено' : 'подібних абзаців немає ні в офіційному тексті, ні після змін:', absent, noColumns ? null : (x) => `рядок ${x.line}${column(x)} — «${inner(short(x.text, 70))}»`);
      list('нову редакцію до змін, яких сервер не вніс, не звірено —', waiting, null);
      list('не звірено', other, null);
      if (noColumns && checked) say.push('для точної звірки вставте таблицю з Word');
      if (groups.size === 1) {
        say.push(...whole.say.splice(0));
        lines.push(...whole.lines.splice(0));
      }
      if (say.length) addSelf({ kind: 'table', acts: [nreg], tableLines: uniq(lines), title: 'Порівняльна таблиця', after: groups.size > 1 || !a.list.length ? ` (${actIn(nreg)})` : '', text: say.map((x, k) => (k ? cap(x) : x)).join('. '), all });
      // Таблиця про акт, якого проєкт не змінює: людина має побачити, що це за акт і яка редакція.
      if (!a.list.length) named.add(nreg);
    }
    if (whole.say.length) addSelf({ kind: 'table', tableLines: uniq(whole.lines), title: 'Порівняльна таблиця', text: whole.say.map((x, k) => (k ? cap(x) : x)).join('. ') });
  }
  for (const f of fix.filter((x) => x.group === GROUP.words && x.tableLines.length)) {
    f.where += ` і ${atLines(f.tableLines)} таблиці`;
    f.wrong += '. У таблиці та сама помилка';
    f.todo += ' й таблиці';
  }

  // ── Чого сервер не отримав ──
  for (const u of unavailable.values()) {
    const ls = uniq(u.changes.map((n) => byN.get(n).line));
    const rl = uniq(u.refLines);
    const deps = [
      ls.length ? `зміни (${atLines(ls)})` : '', rl.length ? `посилання (${atLines(rl)})` : '',
      u.quoteLines.length ? `цитати (${atLines(u.quoteLines)})` : '', u.tableLines.length ? 'порівняльна таблиця' : '',
    ].filter(Boolean);
    addSelf({
      kind: u.key === 'time' ? 'time' : u.key.split(':')[0], changes: u.changes, lines: uniq([...ls, ...rl, ...u.quoteLines]), tableLines: u.tableLines, acts: [...u.acts], title: 'Не перевірено',
      after: deps.length ? `: ${deps.join(', ')}` : '', text: `${firstOf([...u.acts].map((n) => actIn(n)), SHOW_LIST, ', ')} — ${u.reason}`,
    });
  }

  // ── Без зауважень ──
  const isClean = (c) => c.r.status === 'ok' && !c.r.problems?.length && !c.it.future.length && !futureOpen.has(c.n) && ['none', 'clear'].includes(effectState(c)) && !touched.has(c.n);
  // Запобіжник: зміна, яка не «без зауважень» і нікуди не потрапила, — до людини.
  const stray = changes.filter((c) => !touched.has(c.n) && !isClean(c));
  if (stray.length) {
    addSelf({ kind: 'other', changes: stray.map((c) => c.n), lines: stray.map((c) => c.line), acts: uniq(stray.map((c) => c.nreg).filter(Boolean)), title: 'Зміни, у яких сервер не певен', text: `${listed(stray, (c) => c.where)} — перевірте їх самостійно` });
  }
  const checkedWhat = (c) => {
    const { ins, r } = c;
    const inText = date ? `тексті редакції на ${fmtDate(date)}` : 'чинному тексті';
    const reviewed = effActs.find((e) => e.nreg === c.nreg)?.linked?.reviewed.length ?? 0;
    const idle = effActs.find((e) => e.nreg === c.nreg)?.linked?.inactive ?? 0;
    const others = reviewed
      ? `, ні в ${reviewed} ${plural(reviewed, 'переглянутому акті', 'переглянутих актах', 'переглянутих актах')}${date ? ` (у ${reviewed === 1 ? 'його поточній редакції' : 'їхніх поточних редакціях'})` : ''}`
      : "; інших чинних актів, що на нього посилаються, в офіційному переліку зв'язків немає";
    const seen = effectState(c) === 'clear'
      ? `; посилань на ${ins.op === 'renumber' ? 'старі номери' : NOUN[ins.target?.at(-1)?.type]?.[5] === 'f' ? 'неї' : 'нього'} з назвою акта й номером не знайдено${reviewed ? ' ні' : ''} в самому акті${others}${idle ? `; нечинних актів (${idle}) не переглядали` : ''}. Записаних інакше («зазначений пункт» тощо) сервер міг не помітити`
      : '';
    if (ins.op === 'replace_words' || ins.op === 'delete_words' || ins.op === 'insert_after_words') {
      const words = ins.op === 'insert_after_words' ? ins.words.after : ins.words.old;
      const loc = locate(c.a.structure, r.eId);
      const before = loc.found ? earlier(c, loc.text) : [];
      if (ins.target.at(-1).type === 'sentence') return `слова є в цьому реченні рівно один раз${before.length ? `, якщо врахувати попередні зміни проєкту (${atLines(before.map((x) => x.line))})` : ''}`;
      if (!loc.found || findWords(loc.text, words).length === 1) return `слова є в ${loc.found ? inText : 'цьому місці'} рівно один раз${asNow(c)}`;
      if (before.length) return `слова є рівно один раз, якщо врахувати попередні зміни проєкту (${atLines(before.map((x) => x.line))})`;
      // Ті самі цифри в номері елемента («3. … 3 дні») чи слова у вкладених підпунктах сервер свідомо не рахує.
      return /^[\d\s.,-]+$/u.test(words) ? `${inQuotes(words, 40)} є в ${inText} рівно один раз, не рахуючи номера на початку` : `слова є у власному тексті цього елемента рівно один раз, не рахуючи вкладених`;
    }
    if (ins.op === 'insert_element') {
      const shift = changes.filter((x) => x.ins.op === 'renumber' && x.ins.renumber?.after === c.n);
      const moved = shift.length ? ` (${atLines(shift.map((x) => x.line))})` : '';
      if (r.info?.type === 'subpara') return `місце для нового абзацу визначено${moved ? `, наступні абзаци проєкт перенумеровує${moved}` : ''}`;
      if (!ins.insert.nums.length) return 'елемент, який доповнюють, є; місце для нового визначено';
      // Номер зараз зайнятий, але проєкт сам зсуває наступні елементи або виключає старий.
      const now = r.info?.parent ? childrenNamed(r.info.parent, r.info.type).map((x) => normalizeNum(x.num)) : [];
      if (ins.insert.nums.some((x) => now.includes(normalizeNum(x)))) return `такий номер зараз зайнятий, але проєкт сам його звільняє${moved}; нумерація узгоджена`;
      return 'такого номера ще немає, нумерація узгоджена';
    }
    if (ins.op === 'renumber') return `нові номери узгоджено з попередньою зміною${seen}`;
    if (ins.op === 'restate') return `такий елемент у ${inText} є${asNow(c)}, номер у новій редакції не суперечить${seen}`;
    return `такий елемент у ${inText} є${asNow(c)}${seen}`;
  };
  const clean = changes.filter(isClean);
  const searched = clean.filter((c) => effectState(c) === 'clear');
  const cleanLines = clean.length > SHOW_CLEAN
    ? [`${cap(changesWord(clean.length))} (${atLines(clean.map((c) => c.line))}): потрібні елементи й слова в тексті акта є, номери узгоджено${mark(clean.map((c) => c.nreg))}.`,
        ...(searched.length ? [`Посилань з назвою акта й номером на те, що проєкт виключає, перенумеровує чи викладає наново (${atLines(searched.map((c) => c.line))}), не знайдено в самому акті й переглянутих актах${date ? ' (у їхніх поточних редакціях)' : ''}. Записаних інакше сервер міг не помітити.`] : [])]
    : clean.map((c) => `${cap(c.where)}${mark([c.nreg])}: ${checkedWhat(c)}.`);
  // Згадані акти.
  const mentioned = [...refs.acts.keys()];
  const cleanActs = mentioned.filter((n) => refs.acts.get(n).summary && !refs.acts.get(n).error && !refs.acts.get(n).noEditionAtDate && IN_FORCE.has(statusOf(n).code) && !badActs.has(n) && !doubtedActs.has(n) && !regMissing.some((x) => x.nreg === n));
  if (cleanActs.length) {
    // З датою: назву, реквізити й стан база дає на сьогодні, а не на цю дату.
    // «Наведені»: проєкт міг назвати акт лише за номером або лише за назвою — решти сервер не звіряв.
    const one = `чинний${date ? ' сьогодні' : ''}, наведені назва й реквізити правильні`;
    const many = `чинні${date ? ' сьогодні' : ''}, наведені назви й реквізити правильні`;
    const others = cleanActs.length < mentioned.length || refs.rows.some((row) => row.r.state !== 'found') || references.euActs.length;
    if (others) cleanLines.push(`${firstOf(cleanActs.map((n) => cap(actIn(n, 0, 70))))} — ${cleanActs.length === 1 ? one.replace('чинний', { m: 'чинний', f: 'чинна', n: 'чинне', p: 'чинні' }[kindForms(cleanActs[0])[4]]) : many}${mark(cleanActs)}.`);
    else if (cleanActs.length === 1) cleanLines.push(`Згаданий акт ${one}${mark(cleanActs)}.`);
    else cleanLines.push(`${cleanActs.length === 2 ? 'Обидва згадані акти' : `Усі згадані акти (${cleanActs.length})`} ${many}${mark(cleanActs)}.`);
  }
  if (newOk.length) cleanLines.push(`Посилання на нові елементи, які додає сам проєкт: ${firstOf(newOk.map((x) => `${x.element} (рядок ${x.line})`))}.`);
  if (elementsOk) cleanLines.push(`${elementsOk < elementsAll ? 'Інші згадані' : 'Згадані'} статті й пункти в текстах актів є (${elementsOk})${mark(okActs.elements)}.`);

  if (quotesOk) cleanLines.push(`${quotesOk < refs.quotes.length ? 'Інші цитати' : 'Цитати'} збігаються з офіційним текстом (${quotesOk})${mark(okActs.quotes)}.`);
  const tableActs = tableOk.acts.filter((n) => !of(n).length).map((n) => actIn(n));
  if (tableOk.matched && !tableOk.noColumns) cleanLines.push(`Порівняльна таблиця${tableActs.length ? ` (у ній є ${firstOf(tableActs, 3, ', ')}, змін до ${tableActs.length > 1 ? 'цих актів' : 'цього акта'} сервер у проєкті не знайшов)` : ''}: ${tableOk.matched < tableOk.checked ? `інші абзаци (${tableOk.matched})` : `усі абзаци (${tableOk.matched})`} збігаються з текстом акта до і після змін${mark(tableOk.acts)}.`);

  // ── За якими текстами перевірено ──
  const textRead = (nreg) => Boolean(rep.acts.get(nreg)?.results || refs.acts.get(nreg)?.rows.some((row) => row.elements) || refs.quotes.some((q) => q.act?.nreg === nreg && q.result.status !== 'not_checked'));
  const editionOf = (nreg) => rep.acts.get(nreg)?.edition || refs.acts.get(nreg)?.edition || effects.acts.flatMap((e) => e.linked?.reviewed || []).find((x) => x.nreg === nreg)?.edition || null;
  const inLinked = new Set(effects.acts.flatMap((e) => (e.linked?.reviewed || []).map((x) => x.nreg)));
  for (const a of rep.acts.values()) if (a.list.length) named.add(a.nreg);
  const all = uniq([...[...rep.acts.keys()].filter((n) => named.has(n)), ...[...refs.acts.keys()].filter((n) => named.has(n)), ...named, ...mentioned]).filter((n) => editionOf(n));
  // З датою: акти, у яких шукали посилання, взято в поточній редакції, а не в редакції на дату, — окремим переліком.
  const dated = (nreg) => rep.acts.get(nreg)?.edition || refs.acts.get(nreg)?.edition || null;
  const source = (n, edition, current) => ({ nreg: n, title: titleOf(n), name: sourceName(n), short: cap(actIn(n, 0, 60)), edition, link: siteLink(n, edition), cardOnly: !current && !textRead(n) && !inLinked.has(n), named: named.has(n), current, ...(copyOf(n) && { savedCopy: copyWords(copyOf(n)) }) });
  const quoting = date ? uniq(effects.acts.flatMap((e) => e.targets.flatMap((x) => x.hits.filter((h) => !h.self).map((h) => h.nreg)))) : [];
  const current = quoting.map((n) => source(n, effects.acts.flatMap((e) => e.linked?.reviewed || []).find((x) => x.nreg === n)?.edition, true)).filter((x) => x.edition && x.edition !== dated(x.nreg));
  const sources = [...all.filter((n) => !date || dated(n)).map((n) => source(n, editionOf(n), false)), ...current];

  // ── Чи завершено перевірку ──
  const linked = effActs.filter((e) => e.targets.length && e.linked).map((e) => e.linked);
  const linkedErrors = linked.flatMap((l) => l.errors);
  const timeLeft = [...rep.acts.values(), ...refs.acts.values()].some((a) => a.skipped === 'time') || linked.some((l) => l.notReviewedTime)
    || [...rep.acts.values()].some((a) => (a.future || []).some((f) => LATE.test(f.error || ''))) || (!res.stop && refs.quotes.some((q) => q.result.oldSkipped));
  const wanted = new Map();
  const want = (nreg, ok) => wanted.set(nreg, (wanted.get(nreg) ?? true) && ok);
  for (const a of rep.acts.values()) want(a.nreg, Boolean(a.results || a.noEdition));
  for (const a of refs.acts.values()) want(a.nreg, !a.skipped && !a.error);
  const inner2 = linked.reduce((s, l) => ({ done: s.done + l.reviewed.length, all: s.all + l.reviewed.length + l.notReviewedTime + l.notReviewedStopped + l.errors.length }), { done: 0, all: 0 });
  const progress = { done: [...wanted.values()].filter(Boolean).length + inner2.done, all: wanted.size + inner2.all };
  const incomplete = [];
  const count = progress.done < progress.all ? `перевірено ${progress.done} з ${ofActs(progress.all)}` : 'не всі редакції переглянуто';
  const failed = uniq([...rep.acts.values(), ...refs.acts.values()].filter((a) => a.error && !(res.stop && a.error === res.stop.message)).map((a) => a.nreg).concat(linkedErrors.filter((x) => !(res.stop && x.message === res.stop.message)).map((x) => x.nreg)));
  // Скільки актів не перевірено через збій: часу не лишилося або портал не віддав, а збереженого немає чи воно вже застаріло.
  const notGiven = (message) => isOutage(res.errors.get(message)) || Boolean(res.errors.get(message)?.outdated?.lost);
  const unheard = (a) => a?.skipped === 'time' || notGiven(a?.error);
  const down = [...wanted].filter(([n, ok]) => !ok && (unheard(rep.acts.get(n)) || unheard(refs.acts.get(n)))).length
    + linked.reduce((n, l) => n + l.notReviewedTime + l.errors.filter((x) => notGiven(x.message)).length, 0);
  if (res.stop) incomplete.push(`${count}; ${portalReason(res.stop.message)}`);
  else if (res.outage && (timeLeft || down)) {
    // На решту портал міг і відповісти («немає такої редакції»): їх збоєм не пояснюємо, причина — у самому пункті.
    const rest = down === progress.all - progress.done ? `, тож решту (${down}) не перевірено` : `, через це не перевірено: ${down}`;
    incomplete.push(`${count}; ${downWhy(res.outage)}${down ? rest : ''} — повторіть перевірку ${whenUp(res.outage)}`);
  } else if (timeLeft) incomplete.push(`${count}. Портал Ради віддає не більше одного документа на кілька секунд — повторіть перевірку з тим самим текстом, і вона продовжиться`);
  if (failed.length) incomplete.push(`не вдалося отримати: ${firstOf(failed.map((n) => actIn(n, 0, 70)), 3, ', ')}`);
  if (effActs.some((e) => e.targets.length && e.linked?.state === 'building')) incomplete.push("перелік зв'язків між актами ще завантажується — повторіть перевірку за хвилину");

  // ── Підсумок ──
  // Зауваження й застереження, знайдені за збереженою копією. «Не перевірено» — ні: там причина, а не висновок за текстом.
  const actsOf = (x) => [...x.acts, ...x.changes.map((n) => byN.get(n)?.nreg)];
  for (const f of fix) f.wrong = noteCopy(f.wrong, actsOf(f));
  for (const s of self) if (s.title !== 'Не перевірено') s.text = noteCopy(s.text, actsOf(s));
  fix.sort((a, b) => a.group - b.group || (a.lines[0] ?? a.tableLines[0] ?? 0) - (b.lines[0] ?? b.tableLines[0] ?? 0));
  fix.forEach((f, k) => (f.n = k + 1));
  self.sort((a, b) => SELF_ORDER.indexOf(a.kind) - SELF_ORDER.indexOf(b.kind));
  const total = changes.length;
  // Зміни, для яких немає тексту акта чи затвердженого документа (noText), сервер прочитав: їх названо окремо, з причиною.
  const unparsed = changes.filter((c) => ['unrecognized', 'unsupported'].includes(c.r.status) && !(c.a && !c.a.results) && !c.it.noText).length;
  const lineOfMissing = new Set([...elementRows.values()].flatMap((x) => x.lines));
  const quoted = new Set(refs.quotes.map((q) => q.mention).filter(Boolean));
  const paraphrase = uniq(found.filter(({ m }) => m.elements.length && !quoted.has(m) && !lineOfMissing.has(m.line) && !(total && /:\s*$/u.test(srcLines[m.line - 1] ?? '')) && !changes.some((c) => c.line === m.line)).map(({ m }) => m.line));
  return {
    date,
    ...(copied.length && { copies: { line: copiesLine(copied, checkedActs.size), acts: fullCopies(copied) } }),
    incomplete,
    // missed — рядки, схожі на зміни, яких розбір не показав: total їх не містить, а підсумок для людини рахує.
    counts: { fix: fix.length, self: self.length, clean: clean.length, total, unparsed, missed: missed.length, mentions: references.mentions, acts: mentioned.length },
    fix,
    self,
    clean: { changes: clean.map((c) => c.n), lines: clean.map((c) => c.line), acts: cleanActs, text: cleanLines },
    sources,
    coverage: coverageOf(res.text),
    tableGiven: Boolean(res.table),
    notCompared: { paraphrase, selfRefs: references.selfRefs, drafts: references.drafts },
    limits: { linkedPerAct: PER_ACT_LIMIT, linkedTotal: TOTAL_LIMIT },
    amendments,
    references,
    effects,
  };
}

// ─── Текст відповіді (форму погоджено) ─────────────────────────────────────

const cell = (s) => flat(s).replace(/\|/g, '/');

export function projectText(v) {
  const c = v.counts;
  const out = v.copies ? [v.copies.line, ''] : [];
  if (v.incomplete.length) out.push(`Перевірку не завершено: ${v.incomplete.join('; ')}.`, '');
  const nothing = !c.total && !c.mentions && !c.fix && !c.self;
  if (nothing) {
    out.push('**Перевірка проєкту: сервер не впізнав у тексті ні змін до актів, ні посилань на акти — перевіряти не було чого**');
  } else {
    const all = c.total + c.missed;
    const third = all ? `без зауважень — ${changesWord(c.clean)} з ${all}` : 'змін до інших актів сервер не впізнав';
    const saved = v.copies?.acts ? `; актів ${savedWord(v.copies.line)} — ${v.copies.acts}` : '';
    out.push(!c.fix && !c.self && !v.incomplete.length ? `**Перевірка проєкту: зауважень у сервера немає; ${third}${saved}**` : `**Перевірка проєкту: виправити — ${c.fix}, перевірити самостійно — ${c.self}, ${third}${saved}**`);
  }
  if (c.unparsed + c.missed > 1) out.push('', `Сервер не розібрав ${changesWord(c.unparsed + c.missed).replace(/ зміна$/u, ' зміну')} із ${c.total + c.missed} — їх перевіряє людина.`);
  if (v.fix.length) {
    out.push('', '### Виправити', '', '| | Де в проєкті | Що не так | Що зробити |', '|---|---|---|---|');
    for (const f of v.fix) out.push(`| ${f.n} | ${cell(f.where)} | ${cell(noDot(f.wrong))} | ${cell(f.todo)} |`);
  }
  if (v.self.length) {
    out.push('', '### Перевірити самостійно — сервер цього не зміг', '');
    for (const s of v.self) out.push(`- **${flat(s.title)}**${s.after || ''}: ${noDot(s.text).replace(/(?<!…)$/u, '.')}`);
  }
  if (v.clean.text.length) out.push('', '### Без зауважень', '', ...v.clean.text.map((x) => `- ${x}`));
  if (v.sources.length) {
    out.push('', '### За якими текстами перевірено', '');
    if (v.date) out.push(`Редакції, чинні на ${fmtDate(v.date)}.`, '');
    const line = (s) => `- ${s.name} — редакція від ${fmtDate(s.edition)}${s.savedCopy ? `, ${s.savedCopy}` : ''}${s.cardOnly ? ' (звірено лише назву, реквізити й чинність)' : ''}: ${s.link}`;
    const list = v.sources.filter((s) => !s.current);
    const rest = list.filter((s) => !s.named);
    out.push(...[...list.filter((s) => s.named), ...rest.slice(0, SHOW_ACTS)].map(line));
    // Решта — коротко, але кожен акт із датою редакції і посиланням: без них не видно, за яким текстом його перевірено.
    const more = rest.slice(SHOW_ACTS);
    if (more.length) out.push(`- ще ${more.length} — без зауважень: ${more.map((s) => `${s.short} (${fmtDate(s.edition)}${s.savedCopy ? `, ${s.savedCopy}` : ''}${s.cardOnly ? ', без тексту' : ''}) ${s.link}`).join('; ')}`);
    const now = v.sources.filter((s) => s.current);
    if (now.length) out.push('', 'Поточні редакції актів, у яких сервер шукав посилання (не на вказану дату):', '', ...now.map(line));
  }
  const cov = v.coverage;
  out.push('', `Отримано текст: ${cov.lines} ${plural(cov.lines, 'рядок', 'рядки', 'рядків')}, від «${inner(cov.first)}» до «${inner(cov.last)}». Якщо це не весь проєкт, решту не перевірено.${c.total + c.missed && !v.tableGiven ? ' Порівняльної таблиці не передано.' : ''}`);
  const n = v.notCompared;
  const not = [
    n.paraphrase.length ? `чи правильно переказано норми без лапок (${atLines(n.paraphrase)})` : '',
    n.selfRefs ? `посилання на сам проєкт («цього Закону» тощо) — ${n.selfRefs}` : '', n.drafts ? `згадки інших проєктів актів — ${n.drafts}` : '',
  ].filter(Boolean);
  if (not.length) out.push('', `Сервер також не звіряв: ${not.join('; ')}.`);
  // Вичерпного переліку форм немає, тож «N з N» — лише про впізнані зміни (правило 8 CLAUDE.md).
  out.push('', `Зміни сервер упізнає за звичними словами («замінити», «доповнити», «викласти», «виключити», «втратив чинність»); записану інакше міг не помітити.${c.total + c.missed ? ` Звірте їх кількість із проєктом: тут ${c.total + c.missed}.` : ''}`);
  out.push('', 'Зміст змін і правильність формулювань сервер не оцінює: це рішення людини.');
  const ask = [v.fix.length ? `«покажи докладно пункт ${Math.min(3, v.fix.length)}»` : '', c.total ? '«склади порівняльну таблицю»' : '', nothing ? '' : '«підготуй зауваження для висновку»'].filter(Boolean);
  if (ask.length) out.push('', `*Можна попросити: ${ask.join(', ')}.*`);
  return out.join('\n');
}
