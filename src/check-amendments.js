// Інструмент check_amendments (етап 0.2в, крок 3а): інструкції змін у тексті проєкту → статус кожної в офіційному тексті.
// Розбір і застосування — amendments.js (без мережі); акт — з локального переліку документів (resolveMention);
// картка й текст редакції — через RadaClient (паузи, ліміти, кеш), з тим самим лімітом часу на виклик, що в check_references.
// Неперевірене прямо позначається як неперевірене (правило 8 CLAUDE.md).

import { OP_LABEL, STATUS_LABEL, applyAll, findAttachment, headLines, nodeLines, parseInstructions, toRef } from './amendments.js';
import { COLUMN_NEW, COLUMN_OLD, compareBlock, parseTable } from './compare-table.js';
import { KIND_TYPES, editionAt, resolveMention } from './check-references.js';
import { fmtDate, fmtFutureEdition, isUndeterminedDate, siteLink, statusLabel, summarizeCard } from './format.js';
import { titleKey } from './index-store.js';
import { RadaError, retryInBudget, stopOf } from './rada-client.js';
import { REFUSED_SHORT, saysRefused } from './portal-pause.js';
import { Copies, cardCopy, copiedAct, copiesLine, copyCount, copyMark, copyView, downWhy, editionsLine, fromSaved, fullCopies, markStale, refusalMessage, takeText, whenUp, withLate } from './saved-copy.js';
import { bareWritten, countDiffers, diffLines, locate, parseStructure, unparsedHeading, unreadRow } from './structure.js';

const FUTURE_MAX = 3;
const SHOW_TEXT = 700;

const actKey = (a) => JSON.stringify([a.kind, a.issuer, a.date, a.num, a.title, a.minjust?.num, a.codeCandidates, a.gazette]);
/** Закони з тією самою назвою, що в тексті (#229): котрий із них, не видно. */
const sameTitle = (act, docs) => act.kind === 'law' && docs.length > 1 && docs.every((d) => titleKey(d.title) === titleKey(act.title));
// Заголовок таблиці, у якому «(Відомості …)», дату чи номер закону розірвано на два рядки, і перший абзац під назвою — самі вони, але в записі,
// якого parseTable не прочитав (звичайні «(Відомості …)», «від 2 травня 2023 р. № 5-IX», «№ 5-IX» під назвою він бере в заголовок).
const TORN_REQUISITES = /\(\s*(?:Відомост|ВВР)|[»”"][\s,]*(?:від(?!\p{L})|№|N(?!\p{L}))/iu;
const OWN_LINE_REQUISITES = /^\(\s*(?:Відомост|ВВР)|^\(?\s*(?:Відомост\p{L}+\s+Верховної\s+Ради|ВВР(?!\p{L})|(?:від\s+)?\d{1,2}(?:\.\d{1,2}\.|\s+(?:січ|лют|берез|квіт|трав|черв|лип|серп|верес|жовт|листопад|груд)\p{L}*\s+)\d{4}(?!\d)|(?:№|N)\s*\d)/iu;

/** Перше речення повідомлення про помилку — що сталося, з кодом HTTP; далі в ньому йдуть пояснення й поради. */
const firstSentence = (message) => String(message).split(/\.\s+(?=\p{Lu})/u)[0].replace(/\.$/, '');

/** Коротка причина біля акта: від «Портал Ради не відповідає (чи: тимчасово не віддає …, вичерпано …), а збережена копія застаріла: …» (saved-copy.js) — без подробиць після двокрапки. */
const briefReason = (message) => firstSentence(message).replace(/^((?:Портал|Вичерпано) [^:]+, а [^:]+):.*$/su, '$1');

/**
 * Чому акт пропущено, словами. Повторити виклик радимо, лише коли не вистачило часу: після відмови порталу, ліміту чи квоти це нічого не дасть, а коли
 * портал не відповідає (outage) — дасть те саме.
 */
const skippedWhy = (skipped, outage) =>
  skipped === 'time' ? (outage ? `не перевірено: ${downWhy(outage)}` : 'не перевірено в цьому виклику — повторіть виклик') : `не перевірено: ${saysRefused(String(skipped)) ? REFUSED_SHORT : firstSentence(skipped)}`;

/**
 * Чому тексту акта немає, коротко — для переліку актів; null — текст отримано. Ознака — застосовані зміни (a.results), а не a.edition чи a.error:
 * дату редакції відомо ще до того, як портал віддасть або не віддасть текст (правило 8 CLAUDE.md).
 */
export function noTextReason(a, outage = false) {
  if (a.results) return null;
  if (a.skipped) return a.skipped === 'time' ? (outage ? skippedWhy('time', outage) : 'не перевірено в цьому виклику') : `не перевірено: ${firstSentence(a.skipped)}`;
  return a.error ? briefReason(a.error) : 'редакції на дату немає';
}

/**
 * Чому решту змін не перевірено, — за останньою відповіддю порталу в усьому виклику (outage): поки перевірка йшла, він міг і перестати відповідати, і
 * запрацювати. check_project викликає ще раз наприкінці своїх трьох перевірок.
 */
export function settleOutage(rep, outage) {
  rep.outage = outage;
  for (const { r, nreg } of rep.results) if (r.status === 'not_checked' && rep.acts.get(nreg)?.skipped === 'time') r.problems = [skippedWhy('time', rep.outage)];
  return rep;
}

const LATE_FUTURE = 'не перевірено в цьому виклику (час)';
/** Чому майбутньої редакції не порівняно — для звіту: f — запис futureCheck. */
export const futureError = (f, outage) => (outage && f.error === LATE_FUTURE ? skippedWhy('time', outage) : f.error);

/**
 * Кінець обох звітів, коли частини актів не взято. Викликати ще раз радимо лише про акти, на які не вистачило часу (late): після відмови, ліміту
 * чи квоти повтор нічого не дасть, а причину вже названо біля акта. Портал не відповідає (outage) — скільки таких актів, причина й «пізніше». done — «перевірено» чи «опрацьовано»; said — звіт до цього місця, без рядка про
 * збережені копії: відмова, названа лише в ньому, не означає, що чогось не взято.
 */
export function unreadTail(acts, { done, tool, said, outage = false }) {
  if (saysRefused(said)) return ['', `Частину актів не ${done}: ${REFUSED_SHORT}. Уже отримане збережено в кеші.`];
  const late = acts.filter((a) => a.late);
  if (!late.length) return [];
  if (outage) return ['', `Не ${done} актів: ${late.length} (${late.map((a) => a.nreg).join(', ')}) — ${downWhy(outage)}. Повторіть виклик ${whenUp(outage)}: уже отримане збережено в кеші.`];
  const which = acts.some((a) => a.noText && !a.late) ? ` (${late.map((a) => a.nreg).join(', ')})` : ''; // є й такі, яким повтор не допоможе
  return ['', `Частину актів${which} не ${done} в цьому виклику, щоб не перевищити час відповіді (портал віддає не більше одного документа на кілька секунд). Викличте ${tool} ще раз з тим самим текстом — уже отримане береться з кешу.`];
}

/**
 * @param {object} p
 * @param {string} p.text — текст проєкту змін
 * @param {string|null} p.table — порівняльна таблиця (текст із Word: клітинки через табуляцію)
 * @param {string|null} p.date — РРРРММДД: перевіряти в редакції, чинній на цю дату (типово — поточна)
 * @param {RadaClient} p.client
 * @param {IndexStore} p.index — уже завантажений
 * @param {object|null} p.dicts — довідники typ, organs
 * @param {number} p.budgetMs — скільки часу можна чекати на нові запити до порталу
 * @param {Copies} [p.copies] — збої порталу в цьому виклику (saved-copy.js); для check_project — спільні з іншими перевірками
 * @param {boolean} [p.savedOnly] — портал не відповідає, і питати його вже не будемо: що збережено — перевіряємо, решта — «не вистачило часу»
 */
export async function checkAmendments({ text, table = null, date = null, client, index, dicts = null, budgetMs = 40000, copies = new Copies({ listed: !date }), savedOnly = false, onProgress = () => {}, now = () => Date.now() }) {
  const started = now();
  // missed — і рядки, схожі на зміни, яких розбір не показав: «не розібрано», а не мовчки (правило 8 CLAUDE.md).
  const { instructions } = parseInstructions(text, { codes: index.codes(), missed: true });
  const acts = new Map(); // nreg → {nreg, doc, list}
  const unresolvedActs = new Map(); // ключ акта → {act, reason, candidates, list}
  const results = new Map(); // n → {ins, r, nreg?}
  const resolved = new Map();
  const resolve = (act) => {
    const key = actKey(act);
    // twins — два закони з тією самою назвою: за роком «Відомостей», а без нього — не визначено (не старий і не «немає»).
    if (!resolved.has(key)) resolved.set(key, resolveMention({ ...act, elements: [] }, index, dicts, { twins: true }));
    return resolved.get(key);
  };
  for (const ins of instructions) {
    // Нова редакція чи зміни окремим документом (annexed): не перевіряються — і текст акта для них не завантажуємо.
    if (!ins.act || ins.annexed) {
      results.set(ins.n, { ins, r: { n: ins.n, status: ins.status === 'unsupported' ? 'unsupported' : 'unrecognized', problems: [ins.reason] } });
      continue;
    }
    const r = resolve(ins.act);
    if (r.state !== 'found') {
      const key = actKey(ins.act);
      if (!unresolvedActs.has(key)) unresolvedActs.set(key, { act: ins.act, reason: r.reason, candidates: r.candidates || [], list: [] });
      unresolvedActs.get(key).list.push(ins);
      results.set(ins.n, { ins, r: { n: ins.n, status: 'unrecognized', problems: [`акт не визначено: ${r.reason}`] } });
      continue;
    }
    const nreg = r.doc.nreg;
    if (!acts.has(nreg)) acts.set(nreg, { nreg, doc: r.doc, list: [], issues: r.issues });
    acts.get(nreg).list.push(ins);
  }
  // Рядки змін, яких сервер не розібрав чи не прив'язав до акта: невідомо, якого акта вони стосуються, тож для звірки
  // таблиці вважаємо їх незастосованими змінами до кожного змінюваного акта (правило 8: не «не збігається», а «не звірено»).
  // Зміни до названого, але не визначеного акта (unresolvedActs) стосуються іншого акта — їх тут не рахуємо.
  const unbound = [...results.values()].filter(({ ins }) => !ins.act || ins.annexed);

  // Порівняльна таблиця: блоки за назвами актів; акт визначається так само, як для інструкцій.
  const tbl = table ? parseTable(table, { codes: index.codes() }) : null;
  const tableUnresolved = [];
  // У заголовку таблиці закон часто названо без «Відомостей». Законів із такою назвою кілька, а проєкт змінює рівно один із них — таблиця про нього
  // (навіть якщо за самою назвою знайдено інший, чинний).
  const resolveHeading = (b) => {
    const { act } = b;
    const r = resolve(act);
    const same = (title) => titleKey(title) === titleKey(act.title);
    if (act.kind !== 'law' || act.gazette || act.date || act.num || !act.title || r.state === 'not_found') return r;
    if (!(r.state === 'found' ? [r.doc] : r.candidates).every((d) => same(d.title))) return r;
    const own = [...acts.values()].filter((a) => a.list.length && same(a.doc.title) && a.doc.types.some((t) => KIND_TYPES.law.includes(t)));
    if (r.state === 'found' && own.every((a) => a.doc === r.doc)) return r;
    // «(Відомості …)» чи «від … № …» розірвано або записано незвично — parseTable їх не прочитав: у таблиці вони є, тож не вгадуємо.
    if (TORN_REQUISITES.test(b.heading) || OWN_LINE_REQUISITES.test(b.paras[0]?.text || '')) {
      return { state: 'ambiguous', reason: 'законів із такою назвою кілька, а дати, номера чи року «Відомостей» у заголовку сервер не прочитав. Запишіть їх в одному рядку з назвою закону' };
    }
    if (own.length === 1 && ![...unresolvedActs.values()].some((u) => same(u.act.title))) {
      const org = own[0].doc.organs[0];
      b.twin = `у заголовку таблиці — лише назва, а законів із такою назвою кілька: таблицю звірено з тим, який змінює проєкт (від ${fmtDate(String(org?.date))} № ${org?.num})`;
      return { state: 'found', doc: own[0].doc, issues: [] };
    }
    return r.state === 'found' ? { state: 'ambiguous', reason: 'законів із такою назвою кілька, і не видно, котрого стосується таблиця. Допишіть у її заголовок дату й номер закону' } : r;
  };
  for (const b of tbl?.blocks || []) {
    const r = resolveHeading(b);
    if (r.state !== 'found') {
      tableUnresolved.push({ heading: b.heading, line: b.line, reason: r.reason });
      continue;
    }
    if (!acts.has(r.doc.nreg)) acts.set(r.doc.nreg, { nreg: r.doc.nreg, doc: r.doc, list: [], issues: r.issues });
    const a = acts.get(r.doc.nreg);
    (a.blocks ||= []).push(b);
    b.nreg = r.doc.nreg;
    // Акт, який змінює проєкт, уже визначено за його текстом: дату чи номер, хибні лише в заголовку таблиці, інакше ніде не видно.
    if (a.list.length) b.headIssues = r.issues.filter((x) => /не збіга(?:є|ю)ться/u.test(x) && !a.issues.includes(x));
  }
  // Назви акта в таблиці немає (у PDF акт часто названо лише в заголовку таблиці), а інструкції змінюють один акт —
  // таблиця стосується його. Затверджений документ — той, що в усіх інструкціях; якщо їх кілька — увесь текст акта.
  const changed = [...acts.values()].filter((a) => a.list.length);
  // Лише коли інших змінюваних актів справді немає: і визначених, і невизначених (інакше позначка у звіті була б неправдивою).
  if (tbl && !tbl.blocks.length && tbl.orphanParas.length && changed.length === 1 && !unresolvedActs.size) {
    const a = changed[0];
    const atts = [...new Set(a.list.map((ins) => JSON.stringify(ins.attachment ?? null)))];
    const b = { heading: a.doc.title, line: tbl.orphanParas[0].line, implicit: true, pdf: tbl.pdfLike, attachment: atts.length === 1 ? JSON.parse(atts[0]) : null, wholeAct: atts.length !== 1, paras: tbl.orphanParas, marks: tbl.orphanMarks, nreg: a.nreg, unsure: unbound.length > 0 };
    tbl.blocks.push(b);
    tbl.orphans = 0;
    (a.blocks ||= []).push(b);
  }

  const editionOf = (s) => (date ? editionAt(s.editions, date) : s.currentEdition);
  const isCached = (a) => {
    const card = client.peekCard(a.nreg);
    return Boolean(card) && client.hasText(a.nreg, editionOf(summarizeCard(card)));
  };
  const order = [...acts.values()].map((a) => ({ a, cached: isCached(a) })).sort((x, y) => Number(y.cached) - Number(x.cached));
  let stopReason = null;
  let done = 0;
  const overBudget = () => Boolean(copies.slow) || now() - started > budgetMs; // портал промовчав — нових запитів у цьому виклику вже не робимо
  let fetched = 0;
  // Як у check_references: акт, якому ще чекати порталу довше, ніж лишилося бюджету, — у наступний виклик
  // (перший акт виклику — завжди). Потрібні запити: картка, якщо її немає в кеші, і текст редакції.
  const wouldOverrun = (a) => Boolean(copies.slow) || now() - started + (client.estimateWaitMs?.((client.peekCard(a.nreg) ? 0 : 1) + 1) ?? 0) > budgetMs;
  const mayRetry = retryInBudget({ client, started, budgetMs, now }); // повтор після помилки порталу — теж у межах бюджету
  for (const { a, cached: inCache, late = savedOnly } of withLate(order, acts.values(), copies)) {
    onProgress(done, order.length, `Перевірка змін: ${a.doc.title.slice(0, 80)}`);
    // Після відмови старий збережений текст свіжим не замінити — він теж уже без запиту.
    const cached = inCache || (stopReason && isCached(a)) || fromSaved(client, a.nreg, copies, (card) => editionOf(summarizeCard(card)), () => wouldOverrun(a)); // портал не відповідає чи відмовив — копія запиту не потребує
    stopReason ??= copies.refused?.message ?? null;
    if (!cached && (stopReason || late || (fetched > 0 && wouldOverrun(a)))) {
      a.skipped = stopReason || 'time';
    } else {
      if (!cached) fetched++;
      try {
        const s = summarizeCard(await client.getCard(a.nreg, { mayRetry: mayRetry(1), copies, edition: (card) => editionOf(summarizeCard(card)) }));
        a.summary = s;
        a.edition = editionOf(s);
        if (!a.edition) a.noEdition = true;
        else {
          const doc = parseStructure(takeText(s, await client.getText(a.nreg, a.edition, { mayRetry: mayRetry(), copies })));
          if (s.copy?.text?.stop) stopReason = s.copy.text.stop.message;
          a.structure = doc; // для порівняльної таблиці (make-table.js)
          a.results = applyAll(doc, a.list, { edition: a.edition });
          // Частину змін до акта сервер не застосував: і серед розібраних, і серед рядків, не прив'язаних до жодного акта.
          a.unapplied = a.list.some((ins, k) => a.results[k]?.status !== 'ok') || unbound.length > 0;
          a.future = await futureCheck({ client, a, doc, overBudget: () => stopReason || late || copies.rescued.has(a.nreg) || overBudget(), mayRetry: mayRetry(), copies, onStop: (why) => (stopReason = why) });
          // Нові елементи, номер яких сервер доповнив («17 .» → «17¹.», #291): таблицю могли скопіювати з того самого PDF.
          const torn = a.results.flatMap((r) => r.tornNums || []);
          // Новий елемент, місце якого перевіряє людина (#294): текст його відомий, а місця звірка таблиці не порівнює — тож звіряємо й ці абзаци.
          const held = a.results.filter((r) => r.placeEdit && !r.docUnsure);
          const work = held.length ? new Map(a.results.draft.work) : null;
          for (const r of held) a.results.draft.apply(r.placeEdit, work);
          for (const b of a.blocks || []) {
            const scope = b.attachment ? findAttachment(doc, b.attachment) : doc.root;
            if (!scope) {
              b.error = `не вдалося однозначно визначити затверджений документ «${b.attachment.name}»`;
              continue;
            }
            const draft = a.results.draft;
            // Разом із шапкою затвердженого документа: зміни назви («назву Порядку викласти …») — теж рядки таблиці.
            // Таблиця без назви акта, а інструкції — до різних документів акта: увесь текст (постанова і затверджені документи).
            const ns = b.wholeAct
              ? [...nodeLines(doc.root), ...doc.attachments.flatMap((att) => [...headLines(doc, att), ...nodeLines(att)])]
              : [...headLines(doc, scope), ...nodeLines(scope)];
            const textOf = (work) => ns.flatMap((n) => draft.line(n, work, b.wholeAct ? null : scope)).join('\n');
            b.result = compareBlock(b, textOf(new Map()), textOf(draft.work), { unapplied: a.unapplied, torn, placed: work && textOf(work) });
            if (b.headIssues?.length) b.result.notes = [{ line: b.line, note: `у заголовку таблиці ${b.headIssues.join('; ')}` }, ...(b.result.notes || [])];
          }
        }
      } catch (err) {
        a.error = err instanceof RadaError ? err.message : String(err?.message || err);
        if (err instanceof RadaError && (err.kind === 'daily_limit' || err.kind === 'key_quota' || err.kind === 'rate_limited' || err.status === 403)) stopReason = refusalMessage(err);
        copies.noTexts(err);
        if (err?.outdated?.stop) stopReason = err.outdated.stop.message;
      }
    }
    a.list.forEach((ins, k) => {
      let r = a.results?.[k];
      if (!r) {
        const why = a.skipped ? 'not_checked' : 'unrecognized';
        const problem = a.skipped
          ? skippedWhy(a.skipped)
          : a.noEdition
            ? `на ${fmtDate(date)} акта ще не було`
            : `не вдалося перевірити: ${a.error}`;
        // Самої зміни не прочитано — «не розпізнано» і з текстом акта: причина розбору — першою.
        r = { n: ins.n, status: why, problems: ins.status !== 'parsed' && ins.reason && !a.skipped ? [ins.reason, problem] : [problem] };
      }
      results.set(ins.n, { ins, r, nreg: a.nreg });
    });
    done++;
    // Відмова — після того, як на якийсь акт не вистачило часу: чекати порталу марно, тож беремо такий акт зі збереженого, а немає його — причина та сама.
    if (stopReason ?? copies.refused) for (const x of acts.values()) if (x.skipped === 'time') order.push({ a: Object.assign(x, { skipped: null }), cached: false });
  }
  onProgress(order.length, order.length, 'Готово');
  // За порядком рядків: рядки, схожі на зміни, яких розбір не показав (missed), мають номери після розібраних, а людині — і в
  // check_amendments, і в таблиці, наслідках змін, check_project — їх треба бачити на своєму місці.
  const sorted = [...results.values()].sort((x, y) => x.ins.line - y.ins.line || x.ins.n - y.ins.n);
  return settleOutage({ date, table: tbl ? { ...tbl, unresolved: tableUnresolved } : null, instructions, results: sorted, acts, unresolvedActs, indexDate: index.loadedFrom || null, stopReason }, copies.state);
}

/**
 * Майбутні редакції (пізніші за перевірену): чи змінюється в них кожен знайдений елемент — порівняння за eId, як у get_act_text.
 * Тексти майбутніх редакцій великі, тож лише в межах ліміту часу; що не встигли — так і кажемо.
 */
export async function futureCheck({ client, a, doc, overBudget, mayRetry, copies = null, onStop = () => {} }) {
  const later = a.summary.editions.filter((e) => e.date !== a.edition && (isUndeterminedDate(e.date) || e.date > a.edition));
  if (!later.length) return [];
  const withEid = a.results.filter((r) => r.eId);
  const out = [];
  for (const e of later.slice(0, FUTURE_MAX)) {
    const f = { edition: e, label: fmtFutureEdition(e), changed: [], missing: [], unparsed: [], error: null };
    out.push(f);
    if (!withEid.length) continue;
    const late = overBudget();
    if (late === true) copies?.late();
    const over = !cardCopy(a.summary.copy) && !client.hasText(a.nreg, String(e.date), copies?.downTexts) && late; // true — час, рядок — чому портал більше не питаємо
    if (over) {
      f.error = over === true ? LATE_FUTURE : saysRefused(over) ? REFUSED_SHORT : `не перевірено: ${firstSentence(over)}`;
      continue;
    }
    try {
      const got = await client.getText(a.nreg, String(e.date), { mayRetry, copies });
      const fdoc = parseStructure(got.text);
      const seen = new Set();
      for (const r of withEid) {
        if (seen.has(r.eId)) continue;
        seen.add(r.eId);
        const now = locate(doc, r.eId);
        const fut = locate(fdoc, r.eId);
        // Розбір редакції не виділив елемента, хоча рядок з ним у тексті є, або його місце неоднозначне: «не вдалося перевірити», а не
        // «немає» (правило 8).
        if (countDiffers(now, fut) || (!fut.found && (fut.ambiguous || fut.unverifiable || unparsedHeading(doc, fdoc, r.eId) || unreadRow(fdoc, r.eId)))) f.unparsed.push(r.eId);
        else if (!fut.found) f.missing.push(r.eId);
        else if (now.found && !diffLines(now.text, fut.text).same) f.changed.push(r.eId);
      }
      if (f.unparsed.length) f.error = `не вдалося перевірити елементів: ${f.unparsed.length} — розбір цієї редакції їх не виділив, виділив неоднозначно, лічба абзаців чи частин у ній непевна або інший лише текст одразу після елемента; перевірте вручну (get_act_text з edition і find)`;
      if (got.stale) markStale(f, got.stale);
      if (got.stale?.stop) onStop(got.stale.stop.message); // після 403 решти в цьому виклику не просимо
    } catch (err) {
      f.error = err?.portal && saysRefused(err.message) ? REFUSED_SHORT : `не вдалося перевірити (${err?.message || err})`; // копія без цього тексту: чому, вже сказано на початку звіту
      if (stopOf(err)) onStop(stopOf(err).message);
      if (err?.outdated) f.outdated = err.message; // для check_project: чому не порівняно
    }
  }
  if (later.length > FUTURE_MAX) out.push({ more: later.length - FUTURE_MAX });
  return out;
}

// ─── Подання результату ────────────────────────────────────────────────────

const LABEL = { ...STATUS_LABEL, not_checked: 'не перевірено в цьому виклику' };
const NO_TEXT = 'не перевірено: немає тексту акта';
/**
 * Зміну прочитано, але звірити її немає з чим: тексту акта портал не віддав, на дату його ще не було або текст затвердженого документа подано
 * окремим файлом. Це не «не розпізнано» (#272). Статус лишається 'unrecognized': за ним інші інструменти знають, що зміни не застосовано.
 */
const lacksText = (a, ins, r) => r.status === 'unrecognized' && ins.status === 'parsed'
  && Boolean((a && !a.results) || (r.problems || []).some((p) => /^текст документа «.*» у базі Ради не наведено/su.test(p)));
const short = (s, n = 140) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// Елемент у звіті: скорочується назва документа, а не пояснення про перенумерацію (#185) — без нього незрозуміло, чому номер не такий,
// як у проєкті. Формат пояснення задає applyAll (src/amendments.js, «r.ref = …»): зміниться там — змінити й тут.
const RENUMBER_NOTE = [' (у тексті змін — ', ', з урахуванням перенумерації)'];
const shortElement = (s, n = 90) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  const at = t.endsWith(RENUMBER_NOTE[1]) ? t.lastIndexOf(RENUMBER_NOTE[0]) : -1;
  return at < 0 ? short(t, n) : short(t.slice(0, at), n) + t.slice(at);
};
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

/** Звіт як структура (для structuredContent). */
export function reportView(rep) {
  const items = [];
  const unrecognized = [];
  for (const { ins, r, nreg } of rep.results) {
    const a = nreg ? rep.acts.get(nreg) : null;
    const copy = a?.results ? a.summary?.copy : null; // портал не відповідає: зміну застосовано до збереженої копії
    const element = r.ref || r.path || ins.targetRef || (ins.target ? toRef(ins.target) : '');
    const future = (a?.future || []).filter((f) => !f.more && (f.changed.includes(r.eId) || f.missing.includes(r.eId) || f.unparsed?.includes(r.eId))).map((f) => `${f.label}: ${f.unparsed?.includes(r.eId) ? 'не вдалося перевірити' : f.missing.includes(r.eId) ? 'елемента немає' : 'ЗМІНЮЄТЬСЯ'}`);
    const noText = lacksText(a, ins, r);
    const it = {
      n: ins.n,
      line: ins.line,
      instruction: short(ins.raw, 220).replace(/[s.;]+$/, ''),
      op: OP_LABEL[ins.op] || null,
      nreg: nreg || null,
      element,
      eId: r.eId || null,
      // Стаття указу чи статуту, де в тексті «2. …»: людина має знайти її без слова «Стаття».
      written: bareWritten(r.path),
      status: r.status,
      label: `${r.label || (noText ? NO_TEXT : a?.skipped && (a.skipped !== 'time' || rep.outage) ? 'не перевірено' : LABEL[r.status]) || r.status}${copyMark(copy)}`,
      ...(noText && { noText }),
      problems: r.problems || [],
      edition: r.edition || a?.edition || null,
      link: nreg && (r.edition || a?.edition) ? siteLink(nreg, r.edition || a.edition) : null,
      future,
      ...(copy && { copy: copyView(copy) }),
    };
    // Заголовок документа змін назвав документ лише схоже на назву з постанови (#168) чи з офіційного тексту акта (r.docUnsure, inAct,
    // #172): {head, doc, truncated, inAct?}.
    if (ins.docUnsure || r.docUnsure) it.docUnsure = ins.docUnsure || r.docUnsure;
    if (r.placeDoubt) it.placeDoubt = true;
    if (r.status === 'check_element') {
      it.currentText = short(r.oldText, SHOW_TEXT);
      it.newText = short(r.newText, SHOW_TEXT);
    }
    if (r.status === 'unrecognized' || r.status === 'unsupported') unrecognized.push(it);
    else items.push(it);
  }
  const acts = [...rep.acts.values()].map((a) => ({
    nreg: a.nreg,
    title: a.summary?.title || a.doc.title,
    status: a.summary?.status?.label || null,
    edition: a.edition || null,
    link: a.edition ? siteLink(a.nreg, a.edition) : null,
    issues: a.issues || [],
    skipped: Boolean(a.skipped),
    ...(a.skipped === 'time' && { late: true }),
    error: a.error || null,
    ...(!a.results && { noText: noTextReason(a, rep.outage) }),
    future: (a.future || []).map((f) => (f.more ? { more: f.more } : { edition: f.label, changed: f.changed.length, missing: f.missing.length, error: futureError(f, rep.outage) })),
    ...(a.summary?.copy && { copy: copyView(a.summary.copy) }),
  }));
  const copied = [...rep.acts.values()].map((a) => copiedAct(a.summary, a.edition, { cardOnly: !a.results, noEdition: a.noEdition })).filter(Boolean);
  const count = (st) => rep.results.filter((x) => x.r.status === st).length;
  return {
    date: rep.date,
    ...(rep.outage && { outage: rep.outage }),
    ...(copied.length && { copies: { line: copiesLine(copied, rep.acts.size), acts: fullCopies(copied), items: items.filter((x) => x.copy).length } }),
    total: rep.results.length,
    ok: count('ok'),
    warnings: count('check_element'),
    // З них — «перевірте, чи це той документ» (#168, #172).
    docWarnings: rep.results.filter((x) => x.r.status === 'check_element' && (x.ins.docUnsure || x.r.docUnsure)).length,
    // «Перевірте місце» (#233): елемент той, а куди саме вставити новий абзац, не видно.
    placeWarnings: rep.results.filter((x) => x.r.placeDoubt && !(x.ins.docUnsure || x.r.docUnsure)).length,
    errors: ['no_element', 'no_words', 'many_words', 'numbering'].reduce((s, st) => s + count(st), 0),
    // Разом із тими, для яких немає тексту акта (noText у переліку unrecognized): сервер їх прочитав, а звірити не мав з чим.
    notChecked: count('not_checked') + unrecognized.filter((x) => x.noText).length,
    unrecognizedCount: unrecognized.filter((x) => !x.noText).length,
    // Виключення, перенумерація, нова редакція: на ці елементи можуть посилатися інші акти (check_amendment_effects).
    // «Перевірте, чи це той документ» (#168) — теж: check_amendment_effects назве їх неперевіреними, а не промовчить.
    effects: items.filter((x) => (x.status === 'ok' || (x.status === 'check_element' && x.docUnsure)) && ['delete_element', 'renumber', 'restate'].includes(rep.results.find((y) => y.ins.n === x.n)?.ins.op)).length,
    acts,
    items,
    unrecognized,
    unresolvedActs: [...rep.unresolvedActs.values()].map((u) => {
      // Закони з тією самою назвою: дати й номери — у причині, назва — у тексті; людині потрібні посилання на кожен.
      const laws = sameTitle(u.act, u.candidates) ? u.candidates.map((d) => ({ nreg: d.nreg, title: d.title, status: statusLabel(d.status), link: siteLink(d.nreg) })) : null;
      return { act: u.act.raw, reason: u.reason, candidates: laws ? [] : u.candidates.map((d) => `${d.nreg} — ${d.title}`), ...(laws && { laws }), instructions: u.list.map((i) => i.n) };
    }),
    table: tableView(rep),
    indexDate: rep.indexDate ? new Date(rep.indexDate).toISOString().slice(0, 10) : null,
  };
}

function tableView(rep) {
  if (!rep.table) return null;
  const t = rep.table;
  return {
    blocks: t.blocks.filter((b) => b.nreg).map((b) => {
      const a = rep.acts.get(b.nreg);
      return {
        heading: short(b.heading, 160),
        line: b.line,
        nreg: b.nreg,
        edition: a?.edition || null,
        link: a?.edition ? siteLink(b.nreg, a.edition) : null,
        checked: b.result?.checked ?? null,
        matched: b.result?.matched ?? null,
        items: (b.result?.items || []).filter((x) => x.status !== 'not_applied'),
        notApplied: (b.result?.items || []).filter((x) => x.status === 'not_applied').length,
        noColumns: Boolean(b.result?.noColumns),
        ...(b.result?.notes && { notes: b.result.notes.map((x) => x.note) }),
        implicit: Boolean(b.implicit),
        implicitUnsure: Boolean(b.unsure),
        ...(b.twin && { twin: b.twin }),
        ...(a?.summary?.copy && { copy: copyView(a.summary.copy) }),
        error: b.error || (a?.skipped ? skippedWhy(a.skipped, rep.outage) : a?.error ? `не вдалося перевірити: ${a.error}` : a?.noEdition ? 'редакції на дату немає' : null),
      };
    }),
    unresolved: t.unresolved,
    wide: t.wide,
    orphans: t.orphans,
  };
}

const SIDE = { left: `«${COLUMN_OLD}»`, right: `«${COLUMN_NEW}»`, unknown: 'колонку не визначено' };

function tableText(tv) {
  const out = ['', 'Порівняльна таблиця — звірка з офіційним текстом:'];
  if (!tv.blocks.length && !tv.unresolved.length) {
    out.push('У таблиці не знайдено рядків із назвою акта («Порядок …, затверджений постановою … від … № …», «Закон України …»). Таблицю вставляйте з Word: клітинки через табуляцію, рядки — з нового рядка.');
    return out;
  }
  for (const b of tv.blocks) {
    out.push(`• ${b.heading} (${b.nreg}${b.edition ? `, редакція від ${fmtDate(b.edition)}${copyMark(b.copy)}: ${b.link}` : ''})`);
    if (b.implicit) {
      out.push(b.implicitUnsure
        ? "  Назви акта в таблиці не знайдено — таблицю звірено з актом, який змінює проєкт; текст змін містить рядки, які сервер не розібрав чи не прив'язав до акта, — перевірте, чи таблиця стосується саме цього акта."
        : '  Назви акта в таблиці не знайдено — таблицю звірено з актом, який змінює проєкт (інших змінюваних актів у тексті змін немає).');
    }
    if (b.error) {
      out.push(`  ${b.error}`);
      continue;
    }
    if (b.twin) out.push(`  ${b.twin.charAt(0).toUpperCase()}${b.twin.slice(1)}.`);
    // Абзаци без табуляції, яким немає подібних ніде (підписи, назви додатків), — лише підраховуємо.
    const loose = b.items.filter((x) => x.side === 'unknown' && x.status === 'not_found');
    const shown = b.items.filter((x) => !loose.includes(x));
    out.push(`  Абзаців звірено: ${b.checked}; збігаються: ${b.matched}; розбіжностей: ${shown.length}${loose.length ? `; не вдалося зіставити: ${loose.length}` : ''}${copyMark(b.copy)}.`);
    if (b.noColumns) out.push('  Колонки таблиці не розпізнано (схоже, текст скопійовано з PDF): рядки склеєно в абзаци, кожен абзац звірено з текстом до і після змін, тож розбіжності приблизні. Для точної звірки вставте таблицю з Word.');
    if (b.notApplied) out.push(`  Ще ${b.notApplied} абз. нової редакції з таблиці стосуються змін, які сервер не застосував (не розпізнано чи з помилкою), — не звірено; звірте разом із цими змінами.`);
    for (const x of shown) {
      const where = x.against === 'after' ? 'з текстом після застосування змін з проєкту' : 'з офіційним текстом';
      if (x.status === 'differs') {
        out.push(`  – рядок таблиці ${x.line} (${SIDE[x.side]}): не збігається ${where}.`, `    У таблиці:  ${x.fragment.new}`, `    ${x.against === 'after' ? 'Після змін: ' : 'Офіційно:   '}${x.fragment.old}`);
      } else {
        out.push(`  – рядок таблиці ${x.line} (${SIDE[x.side]}): подібного абзацу немає ні в офіційному тексті, ні в тексті після змін — «${short(x.text, 120)}»`);
      }
    }
    for (const note of b.notes || []) out.push(`  – ${note.charAt(0).toUpperCase()}${note.slice(1)}.`);
    if (loose.length) {
      out.push(`  Не вдалося зіставити (колонку не визначено, подібних абзаців немає — це можуть бути підписи чи назви): ${loose.slice(0, 3).map((x) => `р. ${x.line} «${short(x.text, 60)}»`).join('; ')}${loose.length > 3 ? ` і ще ${loose.length - 3}` : ''}.`);
    }
  }
  for (const u of tv.unresolved) out.push(`• рядок таблиці ${u.line} — «${short(u.heading, 120)}»: акт не визначено (${u.reason}); цей блок не звірено.`);
  if (tv.wide) out.push(`Рядків із кількома колонками (таблиці в додатках): ${tv.wide} — не звіряються.`);
  if (tv.orphans) out.push(`Абзаців до першої назви акта: ${tv.orphans} — не звірено (незрозуміло, до якого акта вони належать).`);
  return out;
}

export function reportText(v) {
  const out = v.copies ? [v.copies.line] : [];
  out.push('Перевірка інструкцій змін — офіційна база «Законодавство України» (портал відкритих даних ВРУ, data.rada.gov.ua)');
  out.push(editionsLine(v.date, v.copies));
  if (!v.total) {
    out.push('', 'У тексті не знайдено інструкцій змін («слова … замінити словами …», «викласти в такій редакції», «доповнити …», «виключити» тощо).');
    if (v.table) out.push(...tableText(v.table));
    return out.join('\n');
  }
  const docWarnings = v.docWarnings || 0;
  const placeWarnings = v.placeWarnings || 0;
  const noText = v.unrecognized.filter((x) => x.noText);
  const notRead = v.unrecognized.filter((x) => !x.noText);
  const pending = (v.notChecked || 0) - noText.length;
  out.push(`Інструкцій: ${v.total}. Можна застосувати: ${v.ok}; перевірте, чи це той елемент: ${v.warnings - docWarnings - placeWarnings}${placeWarnings ? `; перевірте місце: ${placeWarnings}` : ''}${docWarnings ? `; перевірте, чи це той документ: ${docWarnings}` : ''}; з помилками: ${v.errors}; не розпізнано або не перевіряється автоматично: ${v.unrecognizedCount}${noText.length ? `; не перевірено, бо немає тексту акта: ${noText.length}` : ''}${pending ? `; не перевірено${v.acts.some((a) => a.late) && !v.outage ? ' в цьому виклику' : ''}: ${pending}` : ''}${copyCount(v.copies?.items, v.copies)}.`);
  if (v.acts.length) {
    out.push('', 'Змінювані акти:');
    for (const a of v.acts) {
      const ed = a.edition ? `редакція від ${fmtDate(a.edition)}: ${a.link}${a.noText ? `; тексту не перевірено: ${a.noText}` : ''}` : a.error ? `не вдалося перевірити: ${a.noText}` : a.noText;
      out.push(`• ${a.nreg} — ${short(a.title, 120)}${a.status ? ` (${a.status})` : ''}; ${ed}${a.issues.length ? `; ${a.issues.join('; ')}` : ''}`);
    }
  }
  if (v.items.length) {
    out.push('', '| № | Рядок | Акт | Елемент (eId) | Зміна | Результат |', '|---|---|---|---|---|---|');
    for (const x of v.items) out.push(`| ${x.n} | ${x.line} | ${x.nreg || '—'} | ${cell(shortElement(x.element))}${x.eId ? ` (${x.eId})` : ''}${x.written ? `; у тексті — ${x.written}` : ''} | ${cell(x.op || '—')} | ${cell(x.label)} |`);
  }
  const errs = v.items.filter((x) => ['no_element', 'no_words', 'many_words', 'numbering'].includes(x.status) || (x.status === 'ok' && x.problems.length));
  if (errs.length) {
    out.push('', 'Потребують уваги:');
    for (const x of errs) out.push(`• № ${x.n} (рядок ${x.line}) — ${shortElement(x.element)}: ${x.label} — ${x.problems.join('; ')}`);
  }
  // Заголовок документа змін назвав документ лише схоже на назву з постанови (#168) чи з офіційного тексту акта (inAct, #172): одна пара
  // назв — один рядок.
  const docPairs = new Map();
  for (const x of v.items.filter((y) => y.status === 'check_element' && y.docUnsure)) {
    const u = x.docUnsure;
    const k = JSON.stringify([u.head, u.doc, Boolean(u.truncated), Boolean(u.inAct)]);
    if (!docPairs.has(k)) docPairs.set(k, { u, list: [] });
    docPairs.get(k).list.push(x);
  }
  if (docPairs.size) {
    const inAct = [...docPairs.values()].map((p) => Boolean(p.u.inAct));
    const where = !inAct.includes(false) ? 'в документі з офіційного тексту акта'
      : !inAct.includes(true) ? 'в документі, названому в постанові' : 'в документі, названому в постанові чи знайденому в офіційному тексті акта';
    out.push('', `Перевірте, чи це той документ (зміни виконуються ${where}, але сервер не певен, що ${[...docPairs.values()].every((p) => p.u.said) ? 'проєкт' : 'заголовок документа змін'} називає саме його):`);
    for (const { u, list } of docPairs.values()) {
      const names = u.truncated && u.inAct
        ? `назву прочитано не повністю: у заголовку документа змін сервер прочитав лише «${short(u.head, 300)}», в офіційному тексті акта — «${short(u.doc, 300)}»`
        : u.truncated
          ? `назву прочитано не повністю: у заголовку документа змін — «${short(u.head, 300)}», у постанові сервер прочитав лише «${short(u.doc, 300)}»`
          : `${u.said ? 'у проєкті' : 'у заголовку документа змін'} — «${short(u.head, 300)}», ${u.inAct ? 'в офіційному тексті акта' : 'у постанові'} — «${short(u.doc, 300)}»`;
      const lines = [...new Set(list.map((x) => x.line))];
      out.push(`• ${names}: ${list.length === 1 ? 'зміна' : 'зміни'} № ${list.map((x) => x.n).join(', ')} (${lines.length === 1 ? 'рядок' : 'рядки'} ${lines.join(', ')}).`);
    }
  }
  const doubted = v.items.filter((x) => x.status === 'check_element');
  for (const [warn, head] of [
    [doubted.filter((x) => !x.placeDoubt), `Перевірте, чи це той елемент (зміна виконується, але сервер не певен, що проєкт мав на увазі саме його${docPairs.size ? ' чи саме цей документ' : ''}):`],
    [doubted.filter((x) => x.placeDoubt), 'Перевірте місце (зміну можна внести, але куди саме, з тексту змін не видно):'],
  ]) {
    if (!warn.length) continue;
    out.push('', head);
    for (const x of warn) {
      out.push(`• № ${x.n} (рядок ${x.line}) — ${x.element}${x.eId ? ` (${x.eId})` : ''}:`);
      // Причину «не той документ» (першу) сказано вище — тут лише посилання на неї.
      const why = x.docUnsure ? ['сервер не певен, що це той документ — див. вище', ...(x.problems || []).slice(1)] : x.problems || [];
      if (why.length) out.push(`  Чому: ${why.join('; ')}`);
      // Перенумерація й лічба абзаців тексту не мають — порожніх рядків не друкуємо.
      if (x.currentText) out.push(`  Чинний текст${copyMark(x.copy)}: ${x.currentText}`);
      if (x.newText) out.push(`  Нова редакція: ${x.newText}`);
    }
  }
  const fut = v.items.filter((x) => x.future.length);
  if (fut.length) {
    out.push('', 'Майбутні редакції зачіпають змінювані елементи:');
    for (const x of fut) out.push(`• № ${x.n} — ${shortElement(x.element)}: ${x.future.join('; ')}${copyMark(x.copy)}`);
  }
  const futErr = v.acts.flatMap((a) => a.future.filter((f) => f.error).map((f) => `${a.nreg}, ${f.edition}: ${f.error}`));
  const futMore = v.acts.filter((a) => a.future.some((f) => f.more)).map((a) => a.nreg);
  if (futErr.length || futMore.length) {
    out.push('', `Майбутні редакції, які не перевірено: ${[...futErr, ...futMore.map((n) => `${n}: є ще пізніші редакції — дивіться get_act_card`)].join('; ')}.`);
  }
  for (const [list, head] of [
    [noText, 'Не перевірено, бо немає тексту акта (зміни прочитано, а звірити їх немає з чим — перевірте вручну):'],
    [notRead, 'Не розпізнано або не перевіряється автоматично (перевірте вручну):'],
  ]) {
    if (!list.length) continue;
    out.push('', head);
    for (const x of list) out.push(`• рядок ${x.line} — ${short(x.instruction, 160)}: ${x.problems.join('; ') || x.label}`);
  }
  for (const u of v.unresolvedActs) {
    out.push('', `Акт не визначено — «${short(u.act, 160)}»: ${u.reason}.${u.candidates.length ? ` Можливо: ${u.candidates.join('; ')}.` : ''} Інструкції № ${u.instructions.join(', ')} не перевірено.${u.laws ? ` Закони з такою назвою:${u.laws.map((d) => `\n  – ${d.nreg} — ${short(d.title, 90)} (${d.status}) ${d.link}`).join('')}` : ''}`);
  }
  if (v.table) out.push(...tableText(v.table));
  if (v.effects) {
    out.push('', `Проєкт виключає, перенумеровує чи викладає в новій редакції елементи (${v.effects}). Щоб побачити, які акти посилаються саме на них, виклич check_amendment_effects з тим самим текстом${v.date ? ' і датою' : ''}.`);
  }
  if (pending) out.push(...unreadTail(v.acts, { done: 'перевірено', tool: 'check_amendments', said: out.slice(v.copies ? 1 : 0).join('\n'), outage: v.outage }));
  out.push('', 'Перевірено автоматично: чи є елемент у редакції, чи трапляються слова рівно один раз, нумерація нових і перенумерованих елементів, номер на початку нової редакції. Зміст змін і правильність формулювань сервер не оцінює.');
  return out.join('\n');
}
