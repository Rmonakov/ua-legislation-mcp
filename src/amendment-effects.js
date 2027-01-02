// Інструмент check_amendment_effects (етап 0.2д, пункт 2): наслідки змін для інших актів.
// Елементи, які проєкт виключає, перенумеровує («вважати відповідно …») чи викладає в новій редакції, — з результату
// check_amendments. Посилання на них: у самому змінюваному акті (текст уже отримано) і в актах, що посилаються на нього за
// офіційним набором зв'язків links.csv (лише вони — у всій базі не шукаємо). Кожен текст — через RadaClient (черга, пауза,
// кеш), з межею кількості актів і тим самим лімітом часу, що в check_references. Що не переглянуто — так і кажемо;
// «посилань немає» — лише коли переглянуто всі акти повного переліку (правило 8 CLAUDE.md). Форму погодив власник 10.12.2026.

import { STATUS_LABEL, findTarget, nodeLines, toRef } from './amendments.js';
import { checkAmendments } from './check-amendments.js';
import { resolveAll } from './check-references.js';
import { fmtDate, siteLink, statusLabel, summarizeCard } from './format.js';
import { parseCardLinks, relationsOf } from './links.js';
import { RadaError, retryInBudget } from './rada-client.js';
import { elementsBefore, findReferences } from './references.js';
import { Copies, cardCopy, copiedAct, copiesLine, copyCount, copyMark, copyView, downWhy, editionsLine, firstSentence, fromSaved, fullCopies, refusalMessage, takeText, whenUp } from './saved-copy.js';
import { childrenNamed, lawType, locate, locateScoped, normalizeNum, ordinalValue, parseReference, parseStructure } from './structure.js';

/** Скільки пов'язаних актів переглядати на один змінюваний акт і на весь текст змін (погоджено власником 10.12.2026). */
export const PER_ACT_LIMIT = 15;
export const TOTAL_LIMIT = 30;
/** Види відношень «посилається» (довідник vidnosh: 0 — має посилання в тексті, 6 — відсилає до). */
const REF_VIDS = new Set([0, 6]);
/** Нечинні — не переглядаємо: посилання в них ні на що не впливають (довідник stan: 1 — втратив чинність, 7 — не застосовується). */
const INACTIVE = new Set([1, 7]);
/** Порядок перегляду за станом: чинні, частково чинні, зупинені, невідомі, ще не чинні. */
const STATUS_RANK = { 5: 0, 4: 0, 8: 1, 9: 1, 3: 2, 0: 3, 2: 4, 6: 4 };
const SNIPPET = 220;

const KIND_ORDER = { delete: 0, renumber: 1, restate: 2 };
const adoptDate = (d) => d?.organs?.map((o) => o.date).filter(Boolean).sort()[0] || '';

/**
 * @param {object} p — як у checkAmendments, а також:
 * @param {object|null} p.links — LinksStore (уже завантажений) або null, якщо набір зв'язків недоступний
 * @param {string|null} p.linksState — 'ready' | 'building' | 'failed'
 * @param {object|null} [p.rep] — готовий результат checkAmendments на тому самому тексті (check_project): щоб не розбирати вдруге
 * @param {boolean|null} [p.mayOverrun] — як у checkReferences
 * @param {Copies} [p.copies] — як у checkAmendments
 */
export async function checkAmendmentEffects({
  text, date = null, client, index, links = null, linksState = 'ready', dicts = null, budgetMs = 40000, rep: ready = null, mayOverrun = null, copies = new Copies({ listed: !date }),
  perActLimit = PER_ACT_LIMIT, totalLimit = TOTAL_LIMIT, onProgress = () => {}, now = () => Date.now(),
}) {
  const started = now();
  const rep = ready || await checkAmendments({ text, date, client, index, dicts, budgetMs, copies, now, onProgress });
  const codes = index.codes();
  const acts = [];
  for (const a of rep.acts.values()) {
    const e = { nreg: a.nreg, title: a.summary?.title || a.doc.title, status: a.summary?.status?.label || null, edition: a.edition || null, a };
    acts.push(e);
    if (!a.structure) {
      // «Викличте ще раз» — лише коли не вистачило часу; після відмови порталу, ліміту чи квоти повтор нічого не дасть, тож називаємо причину.
      const why = a.error || (a.skipped && a.skipped !== 'time' ? firstSentence(a.skipped) : null);
      e.notChecked = why ? `error: ${why}` : a.skipped ? 'time' : 'no_edition';
      continue;
    }
    e.unsearched = new Map();
    e.targets = collectTargets(a, (ins, label) => e.unsearched.set(ins.n, label));
    if (!e.targets.length) continue;
    // Посилання в самому акті: текст уже є, запитів до порталу немає.
    for (const h of internalHits(a.structure, e.targets)) h.target.hits.push(h);
    // Відносні («пункті 3 цього розділу») — окремо від доведених: лише привід перевірити.
    e.relative = relativeHits(a.structure, e.targets).filter((h) => !h.target.hits.some((x) => x.where === h.where && x.snippet === h.snippet));
  }

  // Пов'язані акти за links.csv: спершу з кешу, далі чинні (новіші першими), ще не чинні; нечинні лише рахуємо.
  // Портал уже відмовив (ліміт, квота, 403, 429) на самих змінюваних актах — пов'язаних у цьому виклику теж не просимо.
  let stopReason = rep.stopReason || null;
  // Вид зупинки (з err.kind / err.status, не з тексту) — для поради в рядку «після зупинки»; null — порада загальна.
  let stopKind = null;
  const kindOf = (err) => (err.status === 403 ? 'forbidden' : err.kind);
  let fetched = 0;
  let total = 0;
  const overBudget = () => Boolean(copies.slow) || now() - started > budgetMs; // портал промовчав — нових запитів у цьому виклику вже не робимо
  const wouldOverrun = (need) => overBudget() || now() - started + (client.estimateWaitMs?.(need) ?? 0) > budgetMs;
  const mayRetry = retryInBudget({ client, started, budgetMs, now }); // повтор після помилки порталу — теж у межах бюджету
  const cached = (d) => Boolean(client.peekCard(d.nreg)) && client.hasText(d.nreg, currentEdition(client.peekCard(d.nreg), d));
  const noteRefusal = () => {
    if (copies.refused && !stopReason) [stopReason, stopKind] = [copies.refused.message, kindOf(copies.refused)];
  };
  const late = []; // на що не вистачило часу
  /** Шукає посилання на змінювані елементи акта e у тексті пов'язаного документа d. */
  const review = async (e, d) => {
    onProgress(0, 1, `Наслідки змін: ${d.title.slice(0, 80)}`);
    try {
      const card = await client.getCard(d.nreg, { mayRetry: mayRetry(1), copies, edition: (c) => currentEdition(c, d) });
      const s = summarizeCard(card);
      const ed = s.currentEdition;
      if (!ed) throw new RadaError('not_found', 'у картці немає поточної редакції');
      const t = takeText(s, await client.getText(d.nreg, ed, { mayRetry: mayRetry(), copies }));
      const stop = s.copy?.text?.stop;
      if (stop) [stopReason, stopKind] = [stop.message, kindOf(stop)];
      const r = { nreg: d.nreg, title: s.title || d.title, status: s.status.label, edition: ed, ...(s.copy && { copy: s.copy }) };
      e.linked.reviewed.push(r);
      for (const h of externalHits({ text: t, doc: e.a.structure, nreg: e.nreg, targets: e.targets, index, dicts, codes })) {
        h.target.hits.push({ ...h, act: r });
      }
    } catch (err) {
      const msg = err instanceof RadaError ? err.message : String(err?.message || err);
      e.linked.errors.push({ nreg: d.nreg, title: d.title, message: msg });
      if (err instanceof RadaError && (err.kind === 'daily_limit' || err.kind === 'key_quota' || err.kind === 'rate_limited' || err.status === 403)) {
        stopReason = refusalMessage(err);
        stopKind = kindOf(err);
        copies.noTexts(err);
      }
      const stop = err?.outdated?.stop;
      if (stop) [stopReason, stopKind] = [stop.message, kindOf(stop)];
    }
  };
  const withTargets = acts.filter((e) => e.targets?.length);
  for (const e of withTargets) {
    const l = (e.linked = { state: linksState, ids: 0, inCard: null, notInIndex: 0, inactive: 0, eligible: 0, reviewed: [], skipped: 0, stopped: 0, overLimit: [], errors: [] });
    if (linksState !== 'ready' || !links?.table) continue;
    const self = index.byNreg(e.nreg)?.dokid ?? Number(client.peekCard(e.nreg)?.dokid || 0);
    if (!self) {
      l.state = 'no_dokid';
      continue;
    }
    const ids = [...new Set(relationsOf(links.table, self).relations.filter((r) => r.dir === 'reverse' && REF_VIDS.has(r.vid)).map((r) => r.other))].filter((id) => id !== self);
    l.ids = ids.length;
    const counts = parseCardLinks(client.peekCard(e.nreg)?.links);
    if (counts) l.inCard = [...REF_VIDS].reduce((s, v) => s + (counts.reverse.get(v) || 0), 0);
    const docs = [];
    for (const id of ids) {
      const d = index.byDokid(id);
      if (!d) l.notInIndex++;
      else if (INACTIVE.has(d.status)) l.inactive++;
      else docs.push(d);
    }
    l.eligible = docs.length;
    const order = docs
      .map((d) => ({ d, cached: cached(d) }))
      .sort((x, y) => Number(y.cached) - Number(x.cached) || (STATUS_RANK[x.d.status] ?? 3) - (STATUS_RANK[y.d.status] ?? 3) || adoptDate(y.d).localeCompare(adoptDate(x.d)) || y.d.dokid - x.d.dokid);
    let taken = 0;
    for (const { d, cached: ready } of order) {
      if (taken >= perActLimit || total >= totalLimit) {
        l.overLimit.push(d);
        continue;
      }
      taken++;
      total++;
      const need = (client.peekCard(d.nreg) ? 0 : 1) + (ready ? 0 : 1);
      const inCache = ready || (stopReason && cached(d)) || fromSaved(client, d.nreg, copies, (card) => currentEdition(card, d), () => wouldOverrun(need)); // портал не відповідає чи відмовив — копія запиту не потребує
      noteRefusal();
      if (!inCache && stopReason) {
        l.stopped++;
        continue;
      }
      if (!inCache && (copies.rescued.has(e.nreg) || (mayOverrun === null ? overBudget() || (fetched > 0 && wouldOverrun(need)) : (fetched > 0 || !mayOverrun) && wouldOverrun(need)))) {
        l.skipped++;
        late.push({ e, d });
        continue;
      }
      if (!inCache) fetched++;
      await review(e, d);
    }
  }
  // Відмова — після того, як на якийсь документ не вистачило часу: чекати порталу марно, тож беремо його зі збереженого, а немає — «після зупинки».
  noteRefusal();
  if (stopReason) for (const { e, d } of late) {
    e.linked.skipped--;
    if (cached(d) || fromSaved(client, d.nreg, copies, (card) => currentEdition(card, d))) await review(e, d);
    else e.linked.stopped++;
  }
  // Так само, коли портал перестав відповідати (#299); чого немає в збереженому, на те й далі «не вистачило часу».
  else if (copies.silent) for (const { e, d } of late) {
    if (!fromSaved(client, d.nreg, copies, (card) => currentEdition(card, d), () => true)) continue;
    e.linked.skipped--;
    await review(e, d);
  }
  return { date, rep, acts, stopReason, stopKind, outage: copies.state, limits: { perAct: perActLimit, total: totalLimit } };
}

/** Поточна редакція документа: з картки (якщо є) або з переліку документів. */
function currentEdition(card, d) {
  if (card) return summarizeCard(card).currentEdition;
  return d?.edition || null;
}

/**
 * Змінювані елементи з результату check_amendments: лише застосовні зміни («можна застосувати»).
 * Один елемент — один запис; виключення важливіше за перенумерацію, а та — за нову редакцію.
 * unsearched(ins, label) — застосована зміна, для якої посилань не шукаємо, хоч вона й змінює елементи чи їхні номери.
 */
export function collectTargets(a, unsearched = () => {}) {
  const doc = a.structure;
  const byEid = new Map();
  const add = (t) => {
    if (!t.eId) return;
    const was = byEid.get(t.eId);
    if (!was || KIND_ORDER[t.kind] < KIND_ORDER[was.kind]) byEid.set(t.eId, t);
  };
  a.list.forEach((ins, k) => {
    const r = a.results?.[k];
    if (!r || r.status !== 'ok') return;
    if (ins.op === 'delete_element' || ins.op === 'restate') {
      const last = ins.target?.[ins.target.length - 1];
      // Назва, речення, вступна частина — на них не посилаються як на елемент; постановляючу частину цілою не шукаємо.
      if (/__heading$/.test(r.eId || '') || NOT_REFERENCED.has(last?.type)) return;
      if (!r.eId || ['operative', 'parts'].includes(last?.type)) return unsearched(ins, 'посилань на цей елемент сервер не шукає');
      add({ kind: ins.op === 'delete_element' ? 'delete' : 'restate', eId: r.eId, path: r.path || r.ref, n: ins.n, line: ins.line, hits: [] });
      return;
    }
    if (ins.op === 'renumber') {
      const { from = [], to = [] } = ins.renumber || {};
      from.forEach((steps, j) => {
        const loc = to[j] ? findTarget(doc, ins, steps) : null;
        if (!loc?.found || !loc.eId) return unsearched(ins, 'посилань на ці елементи сервер шукав не всі');
        add({ kind: 'renumber', eId: loc.eId, path: loc.path, newLabel: toRef(to[j]), n: ins.n, line: ins.line, hits: [] });
      });
      return;
    }
    if (ins.op === 'replace_elements') return unsearched(ins, 'посилань на замінені елементи сервер не шукає');
    // Новий елемент посередині, а «… вважати відповідно …» немає: наступні дістають інші номери.
    const mid = ins.op === 'insert_element' && (r.info?.mid || (r.info?.type === 'subpara' && r.info.pos < r.info.total));
    if (mid && !a.list.some((x) => x.op === 'renumber' && x.renumber?.after === ins.n)) unsearched(ins, `номери наступних ${{ subpara: 'абзаців', para: 'частин' }[r.info.type] || 'елементів'} у ньому зсуваються, а посилань на них сервер не шукає`);
  });
  return [...byEid.values()].sort((x, y) => KIND_ORDER[x.kind] - KIND_ORDER[y.kind] || x.n - y.n);
}

/** На речення, назву, вступну частину не посилаються як на елемент акта. */
const NOT_REFERENCED = new Set(['sentence', 'heading', 'title', 'preamble']);
const ELEMENT_OPS = new Set(['delete_element', 'restate', 'renumber', 'replace_elements']);
const WORDS_MARK = /(?<![\p{L}])(?:слова|слово|цифри|цифру|число|знаки|знак)(?![\p{L}])/iu;
const WORDS_VERB = /(?<![\p{L}])(?:виключити|замінити)(?![\p{L}])/giu;
const INSERT_VERB = /(?<![\p{L}])доповнити(?![\p{L}])/iu;
/** Будь-яке інше дієслово чи дієприслівник («вилучити», «визнати», «виклавши»), зокрема «викласти» й «вважати». */
const OTHER_VERB = /(?<![\p{L}])(?!(?:доповнити|виключити|замінити|доповнивши|(?:під)?пункти)(?![\p{L}]))\p{L}+(?:ти|тися|вши|вшись)(?![\p{L}])/iu;
const ELEMENT_WORD = /(?<![\p{L}])(?:(?:під)?пункт|абзац|стат(?:т|ей)|частин|(?:під)?розділ|глав|додат|позиці|приміт|речен)/iu;
/** Елемент на початку інструкції чи її частини: «…, а пункт 5 втрачає чинність» — окрема зміна, хоч дієслова й не впізнано. */
const ELEMENT_FIRST = /(^|[,;.:]\s*)(?:(?:а|та|і|й|також)\s+)*(?:(?:під)?пункти?|абзаци?|статт[яю]|частин[ау]|(?:під)?розділи?|глав[ау]|додат(?:ок|ки))(?![\p{L}])/giu;

/**
 * Чи може нерозібрана інструкція виключати, перенумеровувати чи викладати елемент. «Ні» — лише для явних змін самих слів
 * («слова «…» замінити / виключити», елемента після них не названо) і доповнень («доповнити …»); усе інше, зокрема з
 * незнайомим дієсловом, — «може». Текст у лапках не рахуємо.
 */
function mayTouchElement(raw) {
  let t = String(raw ?? '');
  for (let was = ''; was !== t;) {
    was = t;
    t = t.replace(/«[^«»]*»/gu, ' ');
  }
  t = t.replace(/«[^«»]*…$/u, ' '); // текст у лапках триває в наступних рядках
  t = t.trim();
  if (OTHER_VERB.test(t)) return true;
  const first = [...t.matchAll(ELEMENT_FIRST)];
  const verbs = [...t.matchAll(WORDS_VERB)];
  if (!verbs.length) return !INSERT_VERB.test(t) || first.some((m) => m[1]);
  let from = 0;
  for (const m of verbs) {
    if (!WORDS_MARK.test(t.slice(from, m.index))) return true; // виключають чи замінюють не слова
    from = m.index + m[0].length;
  }
  return first.length > 0 || ELEMENT_WORD.test(t.slice(t.search(WORDS_MARK)));
}

/**
 * Виключення, перенумерації, заміни елементів і нові редакції, яких сервер не застосував: цілями вони не стали, тож посилань
 * на ці елементи ніхто не шукав — називаємо кожну (правило 8). Рядок, у якому розбір (parseInstructions) не впізнав
 * інструкції змін, сюди не потрапляє — тому у відповіді лишається й загальне застереження. Не повторюємо того, про що є
 * власний рядок: зміни окремим документом (annexed) і акти, не перевірені цілком (notCheckedActs). Сюди ж — застосовані
 * зміни, для яких посилань не шукали (collectTargets): заміна елементів («пункти 5 і 6 замінити пунктом 5»), вставка зі зсувом номерів.
 */
function unverifiedChanges(res) {
  const skippedActs = new Set(res.acts.filter((e) => e.notChecked).map((e) => e.nreg));
  const unsearched = new Map(res.acts.flatMap((e) => [...(e.unsearched || [])]));
  return res.rep.results
    .filter(({ ins, r, nreg }) => {
      if (r.status === 'not_checked' || ins.annexed || skippedActs.has(nreg)) return false;
      if (r.status === 'ok') return unsearched.has(ins.n);
      // Вставка посередині з документа «перевірте, чи це той документ» (#168, #172): номери наступних зсуваються, а посилань на них не шукали.
      // Так само — коли непевна лише лічба абзаців (#197) чи частин (#208) або місце нового абзацу (placeDoubt, #233). Новий пункт чи підпункт із
      // номером (#294), де б він не став, номерів інших не змінює.
      const place = r.placeDoubt && !r.info?.nums;
      if (r.status === 'check_element' && (ins.docUnsure || r.docUnsure || r.wholeCount || r.partsCount || r.placeDoubt) && ins.op === 'insert_element') {
        return Boolean(r.info?.mid || r.wholeCount || place || (r.info?.type === 'subpara' && r.info.pos < r.info.total)) && !res.rep.results.some((x) => x.ins.op === 'renumber' && x.ins.renumber?.after === ins.n);
      }
      if (NOT_REFERENCED.has(ins.target?.at(-1)?.type)) return false;
      return ins.op ? ELEMENT_OPS.has(ins.op) : mayTouchElement(ins.raw);
    })
    .map(({ ins, r, nreg }) => ({
      instruction: ins.n,
      line: ins.line,
      nreg: nreg || null,
      // Слова проєкту, а не r.path: за іншої лічби абзаців там може бути інший абзац.
      element: (ins.op && ins.op !== 'renumber' && ins.targetRef) || `«${short(ins.raw).replace(/[\s.;]+$/u, '')}»`,
      status: r.status,
      label: (r.status === 'ok' && unsearched.get(ins.n)) || r.label || STATUS_LABEL[r.status] || r.status,
      problem: r.problems?.[0] || null,
    }));
}

/** Рядки, що не є текстом норми: примітки бази «{…}» і такі самі примітки в дужках («(Абзац перший пункту 2 із змінами, внесеними згідно з …»). */
const NOTE_LINE = /^\s*\((?:[^)]{0,200}?)(?:із змінами|зі змінами|згідно з|згідно із|в редакції|виключено|доповнено|втратив чинність)/iu;
const noteLines = (doc) => new Set(doc.lines.filter((l) => l.kind === 'meta' || NOTE_LINE.test(l.text)).map((l) => l.n));

const within = (eId, target) => eId === target || eId.startsWith(`${target}__`);

/** Найглибший елемент для кожного рядка тексту. */
function lineOwners(doc) {
  const map = new Map();
  const seen = new Set();
  const walk = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    for (const it of node.items || []) {
      if (it.kind === 'child') walk(it.node);
      else if (it.n != null) {
        map.set(it.n, node);
        // Частина перша статті без назви — логічний рядок «n + 0.5» на тому самому рядку тексту: посилання в цьому
        // рядку належить частині, а не статті.
        if (!Number.isInteger(it.n)) map.set(Math.floor(it.n), node);
      }
    }
  };
  walk(doc.root);
  for (const a of doc.attachments || []) walk(a);
  return map;
}

/** Номер рядка (з 1) для позиції у вихідному тексті — так само, як рахує classifyLines. */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Речення навколо згадки, не довше SNIPPET символів. */
function snippet(text, s, e) {
  let a = s;
  while (a > 0 && s - a < 140 && !/[\n;]/.test(text[a - 1]) && !(text[a - 1] === ' ' && text[a - 2] === '.' && /\p{Lu}/u.test(text[a] || ''))) a--;
  let b = e;
  while (b < text.length && b - e < 140 && !/[\n;]/.test(text[b]) && !(text[b] === '.' && (b + 1 >= text.length || /\s/.test(text[b + 1])))) b++;
  let out = text.slice(a, b + (text[b] === '.' || text[b] === ';' ? 1 : 0)).replace(/\s+/g, ' ').trim();
  if (out.length > SNIPPET) {
    const mid = text.slice(s, e).replace(/\s+/g, ' ').trim();
    const at = Math.max(0, out.indexOf(mid));
    let from = Math.max(0, Math.min(at - 60, out.length - SNIPPET));
    if (from > 0) from = out.indexOf(' ', from) + 1 || from;
    let to = Math.min(out.length, from + SNIPPET);
    if (to < out.length) to = out.lastIndexOf(' ', to) > from ? out.lastIndexOf(' ', to) : to;
    out = `${from > 0 ? '…' : ''}${out.slice(from, to).trim()}${to < out.length ? '…' : ''}`;
  } else {
    if (s - a >= 140) out = `…${out}`;
    if (b - e >= 140) out = `${out}…`;
  }
  return out;
}

/** Згадка — частина інструкції змін («пункт 5 … виключити»), а не посилання: такі не рахуємо. */
const AMEND_VERB = /(?<![\p{L}])(?:викласти|виключити|замінити|доповнити|вважати|внести)(?![\p{L}])/iu;
function inAmendment(text, s, e) {
  const end = text.slice(e, e + 400).search(/[\n;]|\.\s/);
  const tail = text.slice(e, end < 0 ? e + 400 : e + end);
  return AMEND_VERB.test(tail);
}

function matchTargets(loc, targets, ownerEid) {
  const out = [];
  if (!loc.found || !loc.eId) return out;
  for (const t of targets) {
    if (!within(loc.eId, t.eId)) continue;
    // Посилання всередині виключеного чи викладеного наново елемента зникає разом із ним.
    if (ownerEid != null && t.kind !== 'renumber' && within(ownerEid, t.eId)) continue;
    out.push(t);
  }
  return out;
}

/** «пункт 5 Порядку» — у посиланні вже названо затверджений документ (elementsBefore додає його слово в кінці). */
const namesDocument = (ref) => {
  const last = ref.slice(ref.lastIndexOf(' ') + 1);
  return /^\p{Lu}/u.test(last) && !/^[IVXLCІХ]+$/u.test(last);
};

/** Документ, у якому стоїть елемент: затверджений (додаток) чи сам акт. */
const scopeOf = (doc, node) => {
  let x = node;
  while (x && x.type !== 'attachment' && x.type !== 'body') x = x.parent;
  return x || doc.root;
};

const SELF_SCAN = /(?<![\p{L}'’])(?:цього|цієї|цим|цією|цьому|цій|даного|даної|даним|даною)\s+(?:Порядк|Положенн|Закон|Кодекс|Інструкці|Правил|Методик|Регламент|Статут|Перелік|Вимог|Умов|Програм|Стратегі|Концепці|постанов|наказ|указ|розпорядженн|рішенн)\p{L}*/gu;
const CHAIN_SCAN = /(?<![\p{L}'’])(?:підпункт|пункт|абзац|стат|частин|розділ|підрозділ|глав)\p{L}*\s+(?:\d+(?:[.\-–—]\d+)*[¹²³⁴⁵⁶⁷⁸⁹⁰]*|[IVXLC]+|[а-яієїґ]+(?:ому|ого|ій|ої|им|ою|ий|а|у|і))(?=[\s,;.)]|$)/giu;
const NEXT_ELEM = /^\s*(?:,\s*|і\s+|та\s+|й\s+|або\s+|[–—-]\s*)?(?:підпункт|пункт|абзац|стат|частин|розділ|підрозділ|глав|\d)/iu;
const NEXT_OTHER = /^\s*(?:цього|цієї|цим|цією|цьому|цій|даного|даної|зазначен|вказан|назван|вищезазначен|Закон|Кодекс|Конституці|Порядк|Положенн|Інструкці|Правил|Методик|Регламент|Статут|Перелік|Вимог|Умов|Програм|постанов|наказ|указ|розпорядженн|рішенн|Директив|Угод|Конвенці|додатк|таблиц|форм)/iu;

/**
 * Посилання в самому змінюваному акті: «пунктом 5 цього Порядку», «пункту 5 Порядку, затвердженого цією постановою» і
 * «відповідно до пункту 5» без назви документа (тоді — у межах того самого затвердженого документа). Відносні посилання
 * («абзацом другим цього пункту», «частиною першою цієї статті») шукає relativeHits.
 */
export function internalHits(doc, targets) {
  const text = doc.lines.map((l) => l.text).join('\n');
  const lineAt = lineIndex(text);
  const owners = lineOwners(doc);
  const meta = noteLines(doc);
  const hits = [];
  const seen = new Set();
  const consider = (pos, refs, start, scoped) => {
    const line = lineAt(start);
    if (meta.has(line)) return;
    const owner = owners.get(line);
    for (const ref of refs) {
      const loc = scoped ? locateScoped(doc, scopeOf(doc, owner), ref) : locate(doc, ref);
      for (const t of matchTargets(loc, targets, owner?.eId ?? null)) {
        const key = `${t.eId}|${start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ target: t, self: true, where: owner ? nodePathOf(owner) : '', ref, snippet: snippet(text, start, pos) });
      }
    }
  };
  // Тут нічого не показуємо поелементно, лише шукаємо збіг із ціллю — тож переліки й діапазони беремо цілком, без ліміту 20.
  for (const m of text.matchAll(SELF_SCAN)) {
    const el = elementsBefore(text, m.index, { limit: Infinity });
    if (!el.refs.length || el.start == null) continue;
    if (inAmendment(text, el.start, m.index + m[0].length)) continue;
    // «пункту 5 Порядку, затвердженого цією постановою» — у ref уже є документ; «пункту 5 цього Порядку» — у межах свого документа.
    consider(m.index + m[0].length, el.refs, el.start, !el.refs.some(namesDocument));
  }
  for (const m of text.matchAll(CHAIN_SCAN)) {
    const end = m.index + m[0].length;
    const rest = text.slice(end, end + 60);
    if (NEXT_ELEM.test(rest) || NEXT_OTHER.test(rest)) continue;
    const el = elementsBefore(text, end, { limit: Infinity });
    if (!el.refs.length || el.start == null) continue;
    if (inAmendment(text, el.start, end)) continue;
    consider(end, el.refs, el.start, true);
  }
  return hits;
}

const TYPE_BY_STEM = { підпункт: 'subpoint', пункт: 'point', абзац: 'subpara', стат: 'article', частин: 'para', підрозділ: 'subsection', розділ: 'section', глав: 'chapter', параграф: 'paragraph' };
const NUMBERED = new Set(['point', 'subpoint', 'item']);
const TITLED = new Set(['section', 'subsection', 'chapter', 'paragraph']);
/** Рядок від початку до посилання — ще не закрита цитата: так портал подає слова іншого закону, до якого вносять зміни. */
const OPEN_QUOTE = /^\s*(?:"[^"]*|[“„«][^”»“]*)$/u;
const CONTAINER_SCAN = /(?<![\p{L}'’])(?:цього|цієї|цим|цією|цьому|цій|даного|даної|даним|даною)\s+(підпункт|пункт|стат(?=т|ей)|частин|підрозділ|розділ|глав|параграф)\p{L}*/giu;
const NEIGHBOUR_SCAN = /(?<![\p{L}'’])(попередн|наступн)(\p{L}*)\s+(підпункт|пункт|абзац|стат(?=т|ей)|частин)\p{L}*/giu;
/** Решта переліку чи проміжку після першого номера: «абзацах другому - шостому підпункту 1», «пунктів 1, 2 та 3 частини першої». */
const LIST_SEP = "\\s*(?:,|[-–—]|(?:та\\s*/\\s*або|і|й|та|або|чи)(?!\\p{L}))\\s*";
const LIST_NUM = "(?:\\d+(?:[.-]\\d+)*(?!\\p{L})|(?:(?:двадцять|тридцять|сорок|п['’]ятдесят)\\s+)?(?:перш|друг|трет|четверт|п['’]ят|шост|сьом|восьм|дев['’]ят|десят|одинадцят|сороков|[\\p{L}'’]+(?:надцят|дцят|сят))(?:ому|ьому|ого|ього|ій|ої|ьої|им|ім|ою|ьою|ий|а|я|у|ю|і|их|іх|ими|іми)(?!\\p{L}))";
const LIST_SPAN = new RegExp(`(${LIST_NUM})\\s*[-–—]\\s*(?=(${LIST_NUM}))`, 'giu');
const LIST_TAIL = new RegExp(`^(?:${LIST_SEP}${LIST_NUM})+`, 'iu');
/** Перед «цього пункту» є назва елемента, але розібрати її не вдалося: «підпунктами, зазначеними вище, цього пункту». */
/** Злите посилання сумнівного переліку — за видами: «частини другої», «пунктів 1-2, 4, 5», «частини третьої». */
const KIND_GROUP = /(?<!\p{L})(підпункт|пункт|абзац|стат(?=т|ей)|частин|підрозділ|розділ|глав|параграф)\p{L}*\s+(.*?)(?=\s+(?:підпункт|пункт|абзац|стат(?:т|ей)|частин|підрозділ|розділ|глав|параграф)\p{L}*\s|$)/giu;
const ELEMENT_NEAR = /(?<![\p{L}'’])(підпункт|пункт|абзац|стат(?=т|ей)|частин)\p{L}*(?![\p{L}])[^.;:]{0,60}$/iu;

const RANGE_REF = /^(.*?)(\S+) (\S+) – (\S+)(?=\s|$)/u;
/** Місце номера в переліку: 5¹ — між 5 і 6, «б» — між «а» і «в»; римський чи складний — null. */
const orderOf = (num) => {
  const [, n, sup] = normalizeNum(num).match(/^(\d+|\p{Ll})(?:-(\d+))?$/u) || [];
  if (!n) return null;
  return (/\d/.test(n) ? Number(n) : 1e6 + 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя'.indexOf(n)) * 1000 + Number(sup || 0);
};
const lastNum = (ref) => normalizeNum(parseReference(ref).steps?.at(-1)?.num);
/** Посилання переліку el, що можуть бути про номер num: сам перелік і num у його проміжку («підпунктів «а» – «в»» — і «б», «4-6» — і 5¹). */
function askedFor(el, num) {
  const at = orderOf(num);
  const out = el.refs.flatMap((ref) => {
    const m = ref.match(RANGE_REF);
    if (!m) return [ref];
    const one = (n) => `${m[1]}${m[2]} ${n}${ref.slice(m[0].length)}`;
    const [from, to] = [m[3], m[4]].map((n) => orderOf(lastNum(`${m[2]} ${n}`)));
    return [m[3], m[4], ...(at !== null && from <= at && at <= to ? [/^\d/.test(num) ? num : `«${num}»`] : [])].map(one);
  });
  // «4-6», «другій – четвертій» elementsBefore уже розгорнув: 4, 5, 6 — а 5¹ бачить лише той, хто знає акт.
  const base = Number(num.match(/^(\d+)-\d+$/)?.[1]);
  const low = base && el.raw && out.find((ref) => lastNum(ref) === String(base));
  const spans = low ? [...el.raw.replace(/(\d)[-–—](?=\d)/gu, '$1 – ').matchAll(LIST_SPAN)].map((m) => m.slice(1).map((n) => Number(lastNum(`абзац ${n}`)))) : [];
  if (spans.some(([a, b]) => a <= base && base < b)) out.push(low.replace(/(?<=^\S+ )\S+/u, num));
  return out;
}

/**
 * Відносні посилання в самому акті, яких internalHits не розбирає: «абзацом другим цього пункту», «частиною третьою цієї
 * статті», «підпункту 2» без назви пункту, «попереднього абзацу». Такий збіг — привід перевірити, а не доведена помилка, тож у відповіді
 * він окремо від hits (e.relative; його ж бере check_project). Посилання, що зникає чи переміщується разом зі змінюваним елементом
 * («цього пункту» в самому пункті), не рахуємо.
 */
export function relativeHits(doc, targets) {
  /** Елемент і все, у чому він стоїть, — від найближчого; без самого документа. */
  const up = (node) => {
    const out = [];
    for (let x = node; x && x.type !== 'body' && x.type !== 'attachment'; x = x.parent) out.push(x);
    return out;
  };
  const list = targets.filter((t) => t.eId).map((t) => {
    const node = locate(doc, t.eId).node;
    return node ? { t, node, lines: new Set(nodeLines(node)), num: normalizeNum(node.num), parent: node.parent?.eId ?? null, up: up(node).slice(1) } : null;
  }).filter(Boolean);
  if (!list.length) return [];
  const text = doc.lines.map((l) => l.text).join('\n');
  const lineAt = lineIndex(text);
  const owners = lineOwners(doc);
  const meta = noteLines(doc);
  const named = (node, type) => node.type === type || lawType(node) === type || (type === 'subpoint' && node.type === 'item');
  /** Пункт і підпункт у посиланнях плутають: «підпунктом 1 цієї частини», а в розборі це пункт 1. */
  const sameKind = (node, type) => named(node, type) || (NUMBERED.has(type) && NUMBERED.has(node.type));
  const hits = [];
  const seen = new Set();
  const put = (x, owner, start, end, ref) => {
    // Рядок самого виключеного чи викладеного наново елемента зникає разом із ним.
    if (x.t.kind !== 'renumber' && x.lines.has(lineAt(start))) return;
    // Той самий уривок двічі («пункту 3 цього розділу … пункту 3 цього розділу») — одне місце для людини.
    const hit = { target: x.t, self: true, where: nodePathOf(owner), ref, snippet: snippet(text, start, end) };
    const key = `${x.t.eId}|${hit.where}|${hit.snippet}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };
  // За предками, а не за eId: в eId статті немає ні глави, ні розділу.
  const isDoc = (node) => node.type === 'body' || node.type === 'attachment';
  const inside = (node) => list.filter((x) => (isDoc(node) ? scopeOf(doc, x.node) === node : x.up.some((y) => y.eId === node.eId)));
  const at = (m) => {
    const line = lineAt(m.index);
    return meta.has(line) ? null : owners.get(line) || null;
  };
  /** Ціль стоїть просто в одному з елементів, у яких стоїть і рядок. */
  const beside = (owner) => {
    const around = new Set(up(owner).map((y) => y.eId));
    return (x) => around.has(x.parent);
  };
  /**
   * «підпунктом 1 цієї частини», а в розборі це пункт 1; «пунктом 1 цієї статті», а таких у статті кілька: точного елемента немає, але
   * збігаються номери — і самої цілі, і названого вище («підпунктом «а» пункту 1» — і про сам пункт 1, «пунктом 2 статті 5» — і про статтю). Пункти статей за «пунктом 3 цього розділу» не рахуємо.
   */
  const alike = (x, steps, box) => {
    const to = x.up.findIndex((y) => y.eId === box.eId);
    // «Пункт 2 цього розділу» — не пункт 2 якоїсь статті в розділі; інша річ, коли статтю названо («пункт 2 статті 5 цього розділу»).
    return (steps.some((s) => s.type === 'article') || !x.up.slice(0, to < 0 ? undefined : to).some((y) => y.type === 'article'))
      && steps.some((step, i) => sameKind(x.node, step.type) && normalizeNum(step.num) === x.num
        && steps.slice(0, i).every((s) => x.up.some((y) => normalizeNum(y.num) === normalizeNum(s.num))));
  };
  const resolve = (el, box, owner, end) => {
    for (const x of inside(box)) {
      for (const ref of askedFor(el, x.num)) {
        const loc = locateScoped(doc, box, ref);
        const steps = loc.found ? [] : parseReference(ref).steps || [];
        if (loc.found ? loc.eId && within(loc.eId, x.t.eId) : steps.length && alike(x, steps, box)) put(x, owner, el.start, end, ref);
      }
    }
  };
  // Відносне посилання — лише привід перевірити, тож читаємо й те, що без unsure лишається непрочитаним («пунктом 1.1»), а також
  // «1 та/або 5» і «абзаці сорок третьому». Довжину рядка бережемо: за місцями в ньому беремо уривок зі справжнього тексту.
  const simple = text.replace(/та\s?\/\s?або/giu, (s) => 'або'.padEnd(s.length))
    .replace(/(?<!\p{L})(сорок|п['’ʼ]ятдесят|шістдесят)\s+(\p{L}+)/giu, (s, tens, word) => (ordinalValue(word) < 10 && ordinalValue(word) ? String({ с: 40, п: 50, ш: 60 }[tens[0].toLowerCase()] + ordinalValue(word)).padEnd(s.length) : s));
  const read = (pos) => {
    const el = elementsBefore(simple, pos, { limit: Infinity, unsure: true });
    if (!el.refs.length || el.start == null) return null;
    if (!el.uncertain) return el;
    // Сумнівний перелік («підпунктів 1-2, 4 – 5») приходить одним злитим посиланням, якого в акті не знайти. Додаємо те, що читається
    // без здогадів, і кожен названий номер окремо: «1-2» — і 1, і 2.
    const each = [...el.refs[0].matchAll(KIND_GROUP)].flatMap(([whole, , nums]) => [...nums.matchAll(/(?<![\d.-])(\d+)(?:-(\d+))?(?![\d.-])/gu)]
      .flatMap(([, a, b = a]) => Array.from({ length: Math.min(Math.max(b - a, 0), 99) + 1 }, (_, i) => whole.replace(nums, String(Number(a) + i)))));
    return { ...el, refs: [...new Set([...el.refs, ...elementsBefore(simple, pos, { limit: Infinity }).refs, ...each])] };
  };
  /**
   * «підпунктів 1-2, 4 – 5»: 1² чи від 1 до 2, не видно, — показуємо всі елементи цього виду, а не мовчимо. Поруч може бути названо й інший вид із
   * чітким номером («… частини першої»): його — лише з цим номером.
   */
  const doubtful = (el, pool, owner, end) => {
    const groups = [...el.refs[0].matchAll(KIND_GROUP)].map(([, stem, nums]) => {
      const list = nums.trim().split(', ').map((n) => (/[\s–-]/u.test(n) ? '' : lastNum(`пункт ${n}`)));
      return { type: TYPE_BY_STEM[stem.toLowerCase()], nums: list.every(Boolean) ? list : null };
    });
    const clear = groups.some((g) => !g.nums);
    for (const x of pool) if (groups.some((g) => sameKind(x.node, g.type) && (!clear || !g.nums || g.nums.includes(x.num)))) put(x, owner, el.start, end, el.refs[0]);
  };
  for (const m of text.matchAll(CONTAINER_SCAN)) {
    const owner = at(m);
    if (!owner) continue;
    const type = TYPE_BY_STEM[m[1].toLowerCase()];
    const end = m.index + m[0].length;
    // Розділи, що мають лише назву без номера, розбір елементами не вважає: «пунктом 4 цього розділу» шукаємо в усьому документі.
    // «Цей пункт» у рядку пункту 1.2 — він сам або пункт 1, у якому він стоїть: дивимося в обох.
    const boxes = [
      type === 'point' && up(owner).find((x) => x.dotted && /^[^.]+\.[^.]+$/.test(x.num)),
      up(owner).find((x) => named(x, type)) || (TITLED.has(type) && scopeOf(doc, owner)),
    ].filter((x, i, all) => x && all.indexOf(x) === i);
    if (boxes.length && !boxes.some((box) => inside(box).length)) continue;
    if (OPEN_QUOTE.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index))) continue;
    const el = read(m.index);
    if (el) {
      if (inAmendment(text, el.start, end)) continue;
      for (const box of boxes) resolve(el, box, owner, end);
      // Розбір не виділив цього пункту чи статті: збіг виду й номера поруч (у тому самому елементі) — уже привід перевірити. Деінде — ні:
      // «частиною першою цієї статті» в прикінцевих положеннях — здебільшого слова іншого закону, до якого вносять зміни.
      for (const x of boxes.length ? [] : list.filter(beside(owner))) {
        const hit = askedFor(el, x.num).find((ref) => parseReference(ref).steps?.some((s) => named(x.node, s.type) && normalizeNum(s.num) === x.num));
        if (hit) put(x, owner, el.start, end, hit);
      }
      if (el.uncertain) doubtful(el, boxes.length ? boxes.flatMap(inside) : list.filter(beside(owner)), owner, end);
      continue;
    }
    const from = text.lastIndexOf('\n', m.index) + 1;
    const near = text.slice(Math.max(from, m.index - 90), m.index).match(ELEMENT_NEAR);
    if (!near || inAmendment(text, m.index, end)) continue;
    const want = TYPE_BY_STEM[near[1].toLowerCase()];
    for (const box of boxes) if (!isDoc(box)) for (const x of inside(box)) if (named(x.node, want)) put(x, owner, m.index - near[0].length, end, flatRef(near[0]));
  }
  // «відповідно до підпункту 2» усередині пункту, «частиною першою» усередині статті: у межах усього документа таких кілька.
  for (const m of text.matchAll(CHAIN_SCAN)) {
    const owner = at(m);
    if (!owner) continue;
    const end = m.index + m[0].length;
    const rest = text.slice(end, end + 160);
    if ([rest, rest.replace(LIST_TAIL, '')].some((x) => NEXT_ELEM.test(x) || NEXT_OTHER.test(x))) continue;
    // Не далі своєї статті: «пункт 2 частини другої» без назви статті — не про сусідню статтю тієї самої глави.
    const all = up(owner);
    const boxes = all.slice(0, all.findIndex((x) => x.type === 'article') + 1 || undefined);
    if (!boxes.some((x) => inside(x).length)) continue;
    const el = read(end);
    if (!el || inAmendment(text, el.start, end)) continue;
    const root = scopeOf(doc, owner);
    for (const ref of el.refs) {
      if (locateScoped(doc, root, ref).found) continue; // таке знаходить internalHits (крапкові номери — ще ні: NEXT.md)
      const box = boxes.find((x) => locateScoped(doc, x, ref).found);
      if (box) resolve({ ...el, refs: [ref] }, box, owner, end);
    }
  }
  for (const m of text.matchAll(NEIGHBOUR_SCAN)) {
    const owner = at(m);
    if (!owner) continue;
    const back = m[1].toLowerCase() === 'попередн';
    const many = /^(?:і|их|іх|им|ім|ими|іми)$/iu.test(m[2]) && !/^(?:им|ім)$/iu.test(m[2]);
    const type = TYPE_BY_STEM[m[3].toLowerCase()];
    const line = lineAt(m.index);
    const here = type === 'subpara' ? owner : up(owner).find((x) => named(x, type));
    if (!here) continue;
    const moved = list.find((x) => x.t.kind === 'renumber' && x.t.eId === here.eId);
    for (const x of list) {
      if (!named(x.node, type) || x.parent !== (type === 'subpara' ? here.eId : here.parent?.eId ?? null)) continue;
      // Сусід — за порядком у тексті: абзаци — рядки пункту, інші елементи — сусідні елементи того самого виду.
      const order = type === 'subpara' ? here.own.map((l) => l.n) : childrenNamed(here.parent, type).map((c) => c.eId);
      const i = order.indexOf(type === 'subpara' ? line : here.eId);
      const j = order.indexOf(type === 'subpara' ? x.node.lineStart : x.t.eId);
      const gap = back ? i - j : j - i;
      // Обидва пункти зсунулися разом: «попередній» і після перенумерації — той самий.
      if (gap === 1 && !many && moved && x.t.kind === 'renumber' && shiftOf(moved) !== null && shiftOf(moved) === shiftOf(x)) continue;
      if (i < 0 || j < 0 ? x.t.kind !== 'renumber' : gap === 1 || (many && gap > 0)) put(x, owner, m.index, m.index + m[0].length, flatRef(m[0]));
    }
  }
  return hits;
}
/** На скільки зсунувся номер: «пункт 4» → «пункт 5» — 1; null — номери не прості числа. */
const shiftOf = (x) => {
  const to = String(parseReference(x.t.newLabel || '').steps?.at(-1)?.num ?? '');
  return /^\d+$/.test(x.num) && /^\d+$/.test(to) ? Number(to) - Number(x.num) : null;
};
const flatRef = (s) => s.replace(/\s+/gu, ' ').trim();

function nodePathOf(node) {
  const parts = [];
  for (let x = node; x && x.type !== 'body'; x = x.parent) parts.unshift(x);
  return parts.length ? parts.map(labelOf).join(' → ') : '';
}

const LABEL = { book: 'книга', section: 'розділ', subsection: 'підрозділ', chapter: 'глава', article: 'стаття', para: 'частина', point: 'пункт', subpoint: 'підпункт', item: 'підпункт', subpara: 'абзац' };
function labelOf(x) {
  if (x.type === 'attachment') return x.heading || 'додаток';
  const word = LABEL[x.type] || x.type;
  return `${word} ${x.num}`;
}

/** Посилання на змінювані елементи в тексті іншого акта (згадки змінюваного акта з елементом). */
export function externalHits({ text, doc, nreg, targets, index, dicts, codes }) {
  const found = findReferences(text, { codes, elementLimit: Infinity });
  const rows = resolveAll(found.mentions, index, dicts, { twins: true, prefer: nreg }).filter((x) => x.r.state === 'found' && x.r.doc.nreg === nreg && x.m.elements.length);
  if (!rows.length) return [];
  const other = parseStructure(text);
  const owners = lineOwners(other);
  const meta = noteLines(other);
  const hits = [];
  const seen = new Set();
  for (const { m, r } of rows) {
    if (meta.has(m.line)) continue;
    if (inAmendment(found.text, m.start, m.end)) continue;
    const owner = owners.get(m.line);
    for (const ref of m.elements) {
      for (const t of matchTargets(locate(doc, ref, { title: m.elementsDoc }), targets, null)) {
        const key = `${t.eId}|${m.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ target: t, self: false, where: owner ? nodePathOf(owner) : '', ref, snippet: snippet(found.text, m.start, m.end), ...(r.twin && { twin: true }) });
      }
    }
  }
  return hits;
}

// ─── Подання результату ────────────────────────────────────────────────────

const KIND_TEXT = {
  delete: { head: 'ВИКЛЮЧАЄТЬСЯ', tail: 'посилання стануть битими' },
  renumber: { head: 'ПЕРЕНУМЕРОВУЄТЬСЯ', tail: 'посилання вказуватимуть не на той елемент' },
  restate: { head: 'ВИКЛАДАЄТЬСЯ В НОВІЙ РЕДАКЦІЇ', tail: 'посилання залишаться; перевірте, чи вони досі слушні' },
};
const short = (s, n = 120) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Звіт як структура (для structuredContent). */
export function effectsView(res) {
  const acts = res.acts.map((e) => {
    const l = e.linked || null;
    const targets = (e.targets || []).map((t) => ({
      kind: t.kind,
      element: t.path,
      eId: t.eId,
      newLabel: t.newLabel || null,
      instruction: t.n,
      line: t.line,
      hits: t.hits.map((h) => ({
        self: h.self,
        nreg: h.self ? e.nreg : h.act.nreg,
        title: h.self ? null : h.act.title,
        status: h.self ? null : h.act.status,
        edition: h.self ? e.edition : h.act.edition,
        link: siteLink(h.self ? e.nreg : h.act.nreg, h.self ? e.edition : h.act.edition),
        ...(h.act?.copy?.text && { copy: copyView(h.act.copy) }),
        where: h.where || null,
        snippet: h.snippet,
        ...(h.twin && { twin: true }),
      })),
      // Можливі відносні посилання в самому акті — привід перевірити, а не доведені: до hits не входять.
      relative: (e.relative || []).filter((h) => h.target === t).map((h) => ({ nreg: e.nreg, edition: e.edition, link: siteLink(e.nreg, e.edition), where: h.where || null, snippet: h.snippet })),
    }));
    const linked = l
      ? {
          state: l.state,
          inLinks: l.ids,
          inCard: l.inCard,
          listIncomplete: l.inCard != null && l.inCard > l.ids,
          cardUnknown: l.inCard == null,
          notInIndex: l.notInIndex,
          inactive: l.inactive,
          eligible: l.eligible,
          reviewed: l.reviewed.map((r) => ({ nreg: r.nreg, title: r.title, status: r.status, edition: r.edition, link: siteLink(r.nreg, r.edition), ...(r.copy && { copy: copyView(r.copy) }) })),
          notReviewedTime: l.skipped,
          notReviewedStopped: l.stopped,
          overLimit: l.overLimit.map((d) => ({ nreg: d.nreg, title: d.title, status: statusLabel(d.status), link: siteLink(d.nreg) })),
          errors: l.errors,
        }
      : null;
    const copy = e.a?.summary?.copy;
    // «Посилань не знайдено» — лише якщо переглянуто всі акти повного переліку, і жодного — за збереженою копією (портал не відповідає).
    const byCopy = Boolean(copy || linked?.reviewed.some((r) => r.copy));
    const seenAll = Boolean(
      linked && linked.state === 'ready' && !linked.cardUnknown && !linked.listIncomplete && !linked.notInIndex &&
        linked.reviewed.length === linked.eligible && !linked.errors.length,
    );
    const complete = seenAll && !byCopy;
    return {
      nreg: e.nreg,
      title: e.title,
      status: e.status,
      edition: e.edition,
      link: e.edition ? siteLink(e.nreg, e.edition) : null,
      notChecked: e.notChecked === 'time' && res.outage ? 'outage' : e.notChecked || null,
      targets,
      linked,
      complete,
      ...(byCopy && { byCopy, seenAll }),
      ...(copy && { copy: copyView(copy) }),
    };
  });
  // Акти зі збереженої копії: змінювані й пов'язані; той самий акт — один раз. Акти, яких не отримано, — теж у загальному числі.
  const seen = new Map();
  for (const e of res.acts) seen.set(e.nreg, copiedAct(e.a?.summary, e.edition, { cardOnly: e.notChecked, noEdition: e.a?.noEdition }));
  for (const r of res.acts.flatMap((e) => e.linked?.reviewed || [])) if (!seen.has(r.nreg)) seen.set(r.nreg, copiedAct(r, r.edition));
  for (const x of res.acts.flatMap((e) => e.linked?.errors || [])) if (!seen.has(x.nreg)) seen.set(x.nreg, null);
  const copied = [...seen.values()].filter(Boolean);
  const all = acts.flatMap((a) => a.targets);
  const hits = all.flatMap((t) => t.hits);
  return {
    date: res.date,
    ...(copied.length && { copies: { line: copiesLine(copied, seen.size), acts: fullCopies(copied) } }),
    targets: all.length,
    hits: hits.length,
    selfHits: hits.filter((h) => h.self).length,
    relativeHits: all.reduce((n, t) => n + t.relative.length, 0),
    acts,
    instructions: res.rep.results.length,
    notChecked: res.rep.results.filter((x) => x.r.status === 'not_checked').length,
    annexed: res.rep.results.filter((x) => x.ins?.annexed).length,
    unverified: unverifiedChanges(res),
    stopReason: res.stopReason || null,
    ...(res.outage && { outage: res.outage }),
    limits: res.limits,
  };
}

const actLine = (a) => `Змінюваний акт: ${a.nreg} — ${short(a.title, 140)}${a.status ? ` (${a.status.toLowerCase()})` : ''}, редакція від ${fmtDate(a.edition)}${a.copy?.text ? copyMark(a.copy) : ''}: ${a.link}`;

/**
 * Неперевірені зміни — усі з v.unverified, без «і ще N»: пропущене людина прочитала б як перевірене. Акт із редакцією й
 * посиланням — під переліком, якщо своєї шапки (з цілями) він у відповіді не має.
 */
function unverifiedNote(v) {
  if (!v.unverified.length) return [];
  const applied = v.unverified.filter((u) => u.status === 'ok').length;
  const reason = !applied ? ' (сервер їх не застосував; чому — дивіться check_amendments)' : applied < v.unverified.length ? ' (незастосовані — чому, дивіться check_amendments)' : '';
  return [
    '',
    `Наслідків цих змін не перевірено${reason}: ${v.unverified.length}. Посилання на ці елементи звірте вручну:`,
    ...v.unverified.map((u) => {
      const why = u.problem && (u.status === 'unrecognized' || u.status === 'unsupported') ? ` — ${u.problem}` : '';
      return `• зміна № ${u.instruction}, рядок ${u.line}${u.nreg ? ` (${u.nreg})` : ''} — ${u.element}: ${u.label}${why}`;
    }),
    ...v.acts.filter((a) => a.link && !a.targets.length && v.unverified.some((u) => u.nreg === a.nreg)).map(actLine),
  ];
}

/** Посилання лише за назвою, а законів із нею кілька (#229): чи на змінюваний воно, з тексту не видно. */
export const twinNote = (h) => (h.twin ? ' (законів із такою назвою кілька — перевірте, чи про цей закон мова)' : '');
const hitLine = (h) => `${h.where ? `${h.where}: ` : ''}«${h.snippet}»${twinNote(h)}`;
/** «пункт 5 ВИКЛЮЧАЄТЬСЯ (зміна № 1, рядок 2)». */
const changeHead = (t) => `${t.element} ${t.kind === 'renumber' ? `СТАЄ: ${t.newLabel}` : KIND_TEXT[t.kind].head} (зміна № ${t.instruction}, рядок ${t.line})`;

/** stopKind — вид зупинки з checkAmendmentEffects (у effectsView його немає): від нього залежить порада в рядку «після зупинки». */
export function effectsText(v, { stopKind = null } = {}) {
  const out = [...(v.copies ? [v.copies.line] : []), 'Наслідки змін для інших актів — офіційна база «Законодавство України» (портал відкритих даних ВРУ, data.rada.gov.ua)'];
  out.push(v.date ? `Змінювані акти — у редакції, чинній на ${fmtDate(v.date)}; пов'язані акти — у поточній редакції.` : editionsLine(null, v.copies));
  if (!v.instructions) {
    out.push('', 'У тексті не знайдено інструкцій змін («виключити», «вважати відповідно …», «викласти в такій редакції» тощо). Перевірте текст через check_amendments.');
    return out.join('\n');
  }
  // Нова редакція чи зміни окремим документом («що додається») сервер не застосовує — і їхніх наслідків не бачить.
  const annexedNote = v.annexed ? ['', `Змін, викладених окремим документом («в редакції, що додається», «зміни, що додаються»): ${v.annexed}. Їх сервер не застосовував, тож посилання на елементи, які вони викладають наново, виключають чи перенумеровують, не перевірено — звірте вручну.`] : [];
  if (!v.targets) {
    // Щось не перевірено — не пишемо, що перевіряти нічого.
    const gaps = v.unverified.length || v.annexed || v.notChecked || v.acts.some((a) => a.notChecked);
    out.push('', `Серед змін, які сервер зміг застосувати, немає виключення, перенумерації чи нової редакції елементів${gaps ? '' : ' — посилань для перевірки немає'}.`);
    out.push(...annexedNote, ...unverifiedNote(v));
    const pending = v.acts.filter((a) => a.notChecked);
    if (pending.length || v.notChecked) out.push(...notCheckedActs(v));
    out.push('', 'Зміни, які сервер не застосував (помилки, «не розпізнано»), тут не враховано — дивіться check_amendments.');
    return out.join('\n');
  }

  // Підсумок і повнота.
  const counts = v.acts.flatMap((a) => a.targets).reduce((s, t) => ({ ...s, [t.kind]: (s[t.kind] || 0) + 1 }), {});
  const sev = (counts.delete || 0) + (counts.renumber || 0);
  out.push('', `Підсумок: виключаються чи перенумеровуються елементів — ${sev}; викладаються в новій редакції — ${counts.restate || 0}.`);
  out.push(`Знайдено посилань на них: ${v.hits} (в інших актах — ${v.hits - v.selfHits}, у самому акті — ${v.selfHits}).${v.relativeHits ? ` Крім того, можливих відносних посилань у самому акті — ${v.relativeHits}: перевірте їх (нижче).` : ''}`);
  for (const a of v.acts.filter((x) => x.targets.length)) out.push(`Повнота (${a.nreg}): ${completeness(a, v.copies)}`);
  out.push(...annexedNote, ...unverifiedNote(v));

  for (const a of v.acts) {
    if (!a.targets.length) continue;
    out.push('', actLine(a));
    let k = 0;
    for (const t of a.targets) {
      if (!t.hits.length) continue;
      k++;
      out.push(`${k}. ${changeHead(t)} — ${KIND_TEXT[t.kind].tail}:`);
      const byAct = new Map();
      for (const h of t.hits) {
        const key = h.self ? '' : h.nreg;
        if (!byAct.has(key)) byAct.set(key, []);
        byAct.get(key).push(h);
      }
      for (const [key, hs] of byAct) {
        if (!key) {
          for (const h of hs) out.push(`   • У самому акті, ${hitLine(h)}${t.kind === 'renumber' ? ` → після змін: ${t.newLabel}` : ''}`);
          continue;
        }
        const h0 = hs[0];
        out.push(`   • ${h0.nreg} — ${short(h0.title, 110)} (${String(h0.status || '').toLowerCase()}), редакція від ${fmtDate(h0.edition)}${copyMark(h0.copy)}: ${h0.link}`);
        for (const h of hs) out.push(`     ${hitLine(h)}${t.kind === 'renumber' ? ` → після змін: ${t.newLabel}` : ''}`);
      }
    }
    const related = a.targets.filter((t) => t.relative.length);
    if (related.length) {
      out.push('Можливі відносні посилання в самому акті, як-от «у пункті 3 цього розділу» чи «попередній пункт» (не доведено, що вони саме про ці елементи — перевірте):');
      for (const t of related) out.push(`• ${changeHead(t)}:`, ...t.relative.map((h) => `   • ${hitLine(h)}`));
    }
    const none = a.targets.filter((t) => !t.hits.length && !t.relative.length);
    if (none.length) {
      const list = shortList(none);
      const n = a.linked?.reviewed.length ?? 0;
      if (a.complete) {
        out.push(`У самому акті і в усіх чинних і ще не чинних актах (${n}), що за офіційним набором зв'язків посилаються на нього, посилань не знайдено на: ${list}.`);
      } else {
        out.push(`У самому акті${n ? ` і в переглянутих актах (${n})` : ''} посилань не знайдено на: ${list}.`, `Це не означає, що посилань немає: ${[...savedWhy(a), !a.seenAll && 'переглянуто не все (див. «Не переглянуто»)'].filter(Boolean).join('; ')}.`);
      }
    }
    out.push(...notReviewed(a, v, stopKind));
  }
  if (v.acts.some((a) => a.notChecked) || v.notChecked) out.push(...notCheckedActs(v));
  // Усе потрібне було в кеші — відмова порталу перегляду не зупинила.
  const missed = v.notChecked || v.acts.some((a) => a.notChecked || a.linked?.notReviewedStopped || a.linked?.notReviewedTime || a.linked?.errors.length);
  if (v.stopReason && missed) out.push('', `Перегляд зупинено: ${v.stopReason}`);
  out.push(
    '',
    'Сервер шукає згадки з назвою чи реквізитами змінюваного акта, а в самому акті — «цього Порядку (Закону …)» і посилання без назви документа.',
    'Відносні посилання в самому акті («пункті 3 цього розділу», «попередній пункт») сервер показує окремо, як привід перевірити, і може помітити не всі.',
    'Згадки, записані інакше (наприклад, «зазначеного Порядку» далеко від назви), можуть лишитися непоміченими. Посилання в інструкціях змін («… виключити», «… викласти») не враховуються.',
    'Враховано лише зміни, які сервер зміг застосувати; виклад усього акта чи документа в новій редакції тут не аналізується — перевірте вручну.',
  );
  return out.join('\n');
}

/** «Порядок …: пункт 6 (стає пункт 5), пункт 7 (стає пункт 6)» — елементи одного документа разом. */
function shortList(targets) {
  const groups = new Map();
  for (const t of targets) {
    // Назва затвердженого документа — першою частиною шляху; елементи всередині нього — разом.
    const parts = t.element.split(' → ');
    const named = parts.length > 1 && !/^(?:розділ|підрозділ|глава|стаття|частина|пункт|підпункт|абзац)\b/iu.test(parts[0]);
    const doc = named ? parts[0] : '';
    const own = named ? parts.slice(1).join(' → ') : t.element;
    const note = t.kind === 'delete' ? 'виключається' : t.kind === 'renumber' ? `стає: ${t.newLabel}` : 'нова редакція';
    if (!groups.has(doc)) groups.set(doc, []);
    groups.get(doc).push(`${own} (${note})`);
  }
  return [...groups].map(([doc, list]) => (doc ? `${doc}: ${list.join(', ')}` : list.join(', '))).join('; ');
}

/** Чому за збереженим «посилань немає» сказати не можна: копія картки — не видно новіших редакцій, старий лише текст — він міг змінитися. */
function savedWhy(a) {
  const all = [a.copy, ...(a.linked?.reviewed || []).map((r) => r.copy)].filter(Boolean);
  return [
    all.some(cardCopy) && 'частину актів переглянуто за збереженими копіями, а їхніх новіших редакцій сервер не бачив',
    all.some((c) => !cardCopy(c)) && 'частину актів переглянуто за збереженим раніше текстом, а свіжого сервер не отримав',
  ];
}

function completeness(a, copies) {
  const l = a.linked;
  if (!l) return 'пов\'язані акти не переглядались.';
  if (l.state === 'no_dokid') return 'не вдалося визначити внутрішній номер акта — інші акти не переглянуто.';
  if (l.state === 'building') return "набір зв'язків links.csv ще завантажується — повторіть виклик за хвилину; поки переглянуто лише сам акт.";
  if (l.state !== 'ready') return "офіційний набір зв'язків links.csv недоступний — інші акти не переглянуто, переглянуто лише сам акт.";
  const parts = [`переглянуто ${l.reviewed.length} з ${l.eligible} чинних і ще не чинних актів, що посилаються на нього за links.csv${copyCount(l.reviewed.filter((r) => r.copy).length, copies)}`];
  if (l.listIncomplete) parts.push(`перелік зв'язків неповний (у картці акта — ${l.inCard}, у відкритому наборі — ${l.inLinks})`);
  else if (l.cardUnknown) parts.push("кількість зв'язків з карткою акта не звірено — перелік може бути неповним");
  return `${parts.join('; ')}.${a.complete ? '' : ' Висновку «інших посилань немає» зробити не можна.'}`;
}

/** Що сказати про решту актів після зупинки — за видом причини. Викликати ще раз не радимо: повтор зараз нічого не дасть. */
const STOP_ADVICE = {
  daily_limit: (n) => `після зупинки на добовому ліміті запитів до порталу: ${n} — ліміт оновиться завтра; переглянуте збережено в кеші.`,
  key_quota: (n) => `після зупинки на добовій квоті вашого ключа: ${n} — квота оновиться завтра; якщо її замало, зверніться до адміністратора сервера. Переглянуте збережено в кеші.`,
  rate_limited: (n) => `після зупинки, бо портал тимчасово не віддає даних: ${n} — скільки чекати, сказано в рядку «Перегляд зупинено»; переглянуте збережено в кеші.`,
  forbidden: (n) => `після зупинки, бо портал відмовив у доступі (403): ${n} — що робити, сказано в рядку «Перегляд зупинено»; переглянуте збережено в кеші.`,
};
const stopAdvice = (kind, n) => STOP_ADVICE[kind]?.(n) ?? `після зупинки запитів до порталу: ${n} — чому, сказано в рядку «Перегляд зупинено»; переглянуте збережено в кеші.`;

function notReviewed(a, { limits, stopReason, outage }, stopKind) {
  const l = a.linked;
  if (!l || l.state !== 'ready') return [];
  const out = [];
  if (l.notReviewedTime && outage) out.push(`• ${downWhy(outage)}: ${l.notReviewedTime} — повторіть виклик ${whenUp(outage)}: уже переглянуте збережено в кеші.`);
  else if (l.notReviewedTime) out.push(`• через ліміт часу цього виклику: ${l.notReviewedTime}.${stopReason ? '' : ' Викличте check_amendment_effects ще раз з тим самим текстом: уже переглянуте береться з кешу.'}`);
  if (l.notReviewedStopped) out.push(`• ${stopAdvice(stopKind, l.notReviewedStopped)}`);
  if (l.overLimit.length) {
    const shown = l.overLimit.slice(0, 10).map((d) => `${d.nreg} (${d.status.toLowerCase()})`).join(', ');
    out.push(`• понад межу перегляду: ${l.overLimit.length} (${limits.perAct} актів на змінюваний акт, ${limits.total} — на весь текст змін); перевірте вручну: ${shown}${l.overLimit.length > 10 ? ` і ще ${l.overLimit.length - 10}` : ''}.`);
  }
  for (const e of l.errors) out.push(`• ${e.nreg} — не вдалося отримати текст: ${e.message}`);
  if (l.inactive) out.push(`• нечинних: ${l.inactive} — не переглядали: посилання в нечинних актах ні на що не впливають.`);
  if (l.notInIndex) out.push(`• немає в локальному переліку документів (імовірно, нові): ${l.notInIndex}; повторіть пізніше.`);
  if (l.listIncomplete) out.push(`• рахує картка акта, але немає у відкритому наборі: ${l.inCard - l.inLinks} — сервер їх не бачить. Повний перелік — на сторінці акта: ${siteLink(a.nreg)}`);
  return out.length ? ['Не переглянуто:', ...out] : [];
}

function notCheckedActs(v) {
  const out = [];
  for (const a of v.acts.filter((x) => x.notChecked)) {
    const why = a.notChecked === 'outage' ? `не перевірено: ${downWhy(v.outage)}; повторіть виклик ${whenUp(v.outage)}` : a.notChecked === 'time' ? (v.stopReason ? 'не перевірено: не вистачило часу цього виклику' : 'не перевірено в цьому виклику — викличте ще раз з тим самим текстом') : a.notChecked === 'no_edition' ? 'редакції на дату немає' : `не вдалося перевірити (${a.notChecked.replace(/^error: /, '')})`;
    out.push(`• Змінюваний акт ${a.nreg} — ${why}; його наслідки не перевірено.`);
  }
  if (v.notChecked && !out.length) out.push(`• Інструкцій, не перевірених${v.outage ? '' : ' у цьому виклику'}: ${v.notChecked}.`);
  return out.length ? ['', 'Не перевірено:', ...out] : [];
}
