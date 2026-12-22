// Підсумкові числа відповіді інструмента — для журналу звернень HTTP-режиму і зведення (`report`).
// Лише лічильники: без тексту документів, назв, номерів актів (nreg) і запитів людини.

const len = (s) => (typeof s === 'string' ? s.length : 0);
const textOf = (r) => (r?.content || []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
const count = (arr, fn) => (Array.isArray(arr) ? arr.filter(fn).length : 0);

const BY_TOOL = {
  check_references(v) {
    const s = v.summary || {};
    return {
      mentions: v.mentions ?? 0,
      acts: v.acts ?? 0,
      // acts.problems містить і «не вдалося перевірити» — їх рахуємо лише в unchecked.
      problems: Math.max(0, (s.acts?.problems ?? 0) - (s.acts?.unchecked ?? 0)) + (s.elements?.missing ?? 0) + (s.quotes?.problems ?? 0),
      unchecked: (s.acts?.unchecked ?? 0) + (s.elements?.unchecked ?? 0) + (s.elements?.lostSup ?? 0) + (s.quotes?.unchecked ?? 0),
      unresolved: s.unresolved ?? (Array.isArray(v.unresolved) ? v.unresolved.length : 0),
      quotes: s.quotes?.total ?? 0,
      // Акти, які не встигли перевірити за цей виклик: сервер просить повторити виклик.
      retry: count(v.skipped, (x) => x.reason === 'time'),
    };
  },
  check_amendments(v) {
    return {
      instructions: v.total ?? 0,
      ok: v.ok ?? 0,
      errors: v.errors ?? 0,
      warnings: v.warnings ?? 0,
      unrecognized: v.unrecognizedCount ?? 0,
      notChecked: v.notChecked ?? 0,
      table: v.table ? 1 : 0,
    };
  },
  check_project(v) {
    const c = v.counts || {};
    // missed — зміни, яких розбір не показав: для журналу вони теж «не розібрано».
    return {
      instructions: (c.total ?? 0) + (c.missed ?? 0),
      fix: c.fix ?? 0,
      self: c.self ?? 0,
      clean: c.clean ?? 0,
      unrecognized: (c.unparsed ?? 0) + (c.missed ?? 0),
      mentions: c.mentions ?? 0,
      // Перевірку не завершено: сервер просить повторити виклик.
      retry: v.incomplete?.length ? 1 : 0,
      table: v.tableGiven ? 1 : 0,
    };
  },
  check_amendment_effects(v) {
    return {
      targets: v.targets ?? 0,
      hits: v.hits ?? 0,
      selfHits: v.selfHits ?? 0,
      notChecked: v.notChecked ?? 0,
      stopped: v.stopReason ? 1 : 0,
    };
  },
  make_comparison_table(v) {
    return {
      instructions: v.total ?? 0,
      applied: v.applied ?? 0,
      notMade: Array.isArray(v.notMade) ? v.notMade.length : 0,
      unplaced: Array.isArray(v.unplaced) ? v.unplaced.length : 0,
    };
  },
  draft_amendments(v) {
    const items = Array.isArray(v.items) ? v.items : [];
    return {
      elements: items.length,
      verified: count(items, (x) => x.verified),
      problems: count(items, (x) => x.problem),
      failed: v.error ? 1 : 0,
    };
  },
};

/**
 * Лічильники для одного виклику інструмента. args — аргументи виклику (беруться лише довжини текстів),
 * result — відповідь інструмента. Ніколи не кидає винятку: журнал не має ламати відповідь.
 */
export function statsOf(tool, args, result) {
  try {
    const stats = {};
    const changes = Array.isArray(args?.changes) ? args.changes.reduce((s, c) => s + len(c?.text), 0) : 0;
    const input = len(args?.text) + len(args?.table) + changes;
    if (input) stats.in = input;
    stats.out = len(textOf(result));
    const v = result?.structuredContent;
    if (!result?.isError && v && BY_TOOL[tool]) Object.assign(stats, BY_TOOL[tool](v));
    if (!result?.isError && tool === 'search_acts') {
      const t = textOf(result);
      const m = /^Знайдено \((\d+)\)/.exec(t);
      if (m) stats.found = Number(m[1]);
      else if (/^Найближчі за частиною слів/m.test(t)) {
        stats.found = 0;
        stats.partial = 1;
      } else if (/нічого не знайдено/i.test(t)) stats.found = 0;
    }
    return stats;
  } catch {
    return null;
  }
}
