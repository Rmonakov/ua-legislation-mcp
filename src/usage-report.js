// Зведення журналу звернень HTTP-режиму і відгуків за період (команда `report`): хто й як користується сервером,
// які інструменти, що вони знаходять, де люди повторюють виклики, що пишуть у відгуках. Лише числа з журналу —
// текстів документів у журналі немає.
import { FEEDBACK_FIXES, FEEDBACK_SCENARIOS, FEEDBACK_TIME, FEEDBACK_USEFUL } from './feedback.js';

const DAY_MS = 86_400_000;
// Виклики одного ключа з перервами до 30 хв — одна робоча сесія.
const SESSION_GAP_MS = 30 * 60_000;
// Повтор перевірки тим самим ключем протягом 15 хв: той самий обсяг тексту — найімовірніше повтор (сервер просив
// повторити чи людина не дочекалася), інший — перевірка виправленого тексту.
const REPEAT_MS = 15 * 60_000;
const CHECK_TOOLS = new Set(['check_project', 'check_references', 'check_amendments', 'check_amendment_effects', 'make_comparison_table', 'draft_amendments']);

/** Рядки журналу (stdout сервера, `docker logs`, з префіксами `docker compose logs` чи без) → записи, впорядковані за часом. */
export function parseAccessLog(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const i = line.indexOf('{');
    if (i < 0) continue;
    let e;
    try {
      e = JSON.parse(line.slice(i));
    } catch {
      continue;
    }
    if (!e || typeof e.time !== 'string' || !('result' in e)) continue;
    const t = Date.parse(e.time);
    if (Number.isFinite(t)) out.push({ ...e, t });
  }
  return out.sort((a, b) => a.t - b.t);
}

const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (t) => {
  const d = new Date(t);
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
};
const fmtDay = (t) => fmtDate(t).slice(0, 5);
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const secs = (ms) => (ms < 10_000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} с` : `${Math.round(ms / 1000)} с`);
const sum = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
// Частоти за спаданням; рівні — у порядку order (ключі довідника), інакше за абеткою.
const tally = (arr, order = null) => {
  const m = new Map();
  for (const x of arr) m.set(x, (m.get(x) || 0) + 1);
  const rank = (k) => (order && order.includes(k) ? order.indexOf(k) : Infinity);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]) || String(a[0]).localeCompare(String(b[0])));
};

function sessionsOf(calls) {
  const byKey = new Map();
  for (const c of calls) {
    const k = c.key ?? '—';
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(c);
  }
  const sessions = [];
  for (const [key, list] of byKey) {
    let cur = null;
    for (const c of list) {
      // Час у журналі — кінець виклику (рядок пишеться, коли відповідь закрито); початок — на ms раніше.
      const begin = c.t - (c.ms || 0);
      if (!cur || begin - cur.end > SESSION_GAP_MS) {
        cur = { key, start: begin, end: c.t, calls: [] };
        sessions.push(cur);
      }
      cur.end = Math.max(cur.end, c.t);
      cur.calls.push(c);
    }
  }
  return sessions;
}

function repeatsOf(calls) {
  const same = [];
  const changed = [];
  const last = new Map();
  for (const c of calls) {
    if (!CHECK_TOOLS.has(c.tool)) continue;
    const k = `${c.key ?? '—'}|${c.tool}`;
    const prev = last.get(k);
    if (prev && c.t - prev.t <= REPEAT_MS) {
      if ((prev.stats?.in ?? -1) === (c.stats?.in ?? -2)) same.push(c.tool);
      else changed.push(c.tool);
    }
    last.set(k, c);
  }
  return { same, changed };
}

function checksSection(calls) {
  const out = [];
  const of = (tool) => calls.filter((c) => c.tool === tool && c.result === 'ok' && c.stats);
  const p = of('check_project');
  if (p.length) {
    const total = sum(p, (c) => c.stats.instructions);
    const clean = sum(p, (c) => c.stats.clean);
    const unrec = sum(p, (c) => c.stats.unrecognized);
    out.push(
      `  check_project: викликів ${p.length} (з таблицею ${sum(p, (c) => c.stats.table)}); змін ${total}: без зауважень ${clean} (${pct(clean, total)}), ` +
        `не розібрано ${unrec} (${pct(unrec, total)}); «виправити» ${sum(p, (c) => c.stats.fix)}, «перевірити самостійно» ${sum(p, (c) => c.stats.self)}; ` +
        `не встигли перевірити все (просив повторити) ${p.filter((c) => c.stats.retry > 0).length}`,
    );
  }
  const r = of('check_references');
  if (r.length) {
    out.push(
      `  check_references: викликів ${r.length}; згадок актів ${sum(r, (c) => c.stats.mentions)}; ` +
        `з проблемами ${r.filter((c) => c.stats.problems > 0).length}; з неперевіреним ${r.filter((c) => c.stats.unchecked > 0).length}; ` +
        `не встигли перевірити все (просив повторити) ${r.filter((c) => c.stats.retry > 0).length}`,
    );
  }
  const a = of('check_amendments');
  if (a.length) {
    const total = sum(a, (c) => c.stats.instructions);
    const unrec = sum(a, (c) => c.stats.unrecognized);
    out.push(
      `  check_amendments: викликів ${a.length} (з таблицею ${sum(a, (c) => c.stats.table)}); інструкцій змін ${total}: ` +
        `можна застосувати ${sum(a, (c) => c.stats.ok)} (${pct(sum(a, (c) => c.stats.ok), total)}), помилок ${sum(a, (c) => c.stats.errors)}, ` +
        `«перевірте» ${sum(a, (c) => c.stats.warnings)}, не розпізнано ${unrec} (${pct(unrec, total)}), не перевірено ${sum(a, (c) => c.stats.notChecked)}`,
    );
  }
  const e = of('check_amendment_effects');
  if (e.length) {
    out.push(
      `  check_amendment_effects: викликів ${e.length}; змінюваних елементів ${sum(e, (c) => c.stats.targets)}; ` +
        `знайдено посилань ${sum(e, (c) => c.stats.hits)} (у самому акті ${sum(e, (c) => c.stats.selfHits)}); зупинено межею чи часом ${sum(e, (c) => c.stats.stopped)}`,
    );
  }
  const t = of('make_comparison_table');
  if (t.length) {
    out.push(
      `  make_comparison_table: викликів ${t.length}; змін ${sum(t, (c) => c.stats.instructions)}: у таблиці ${sum(t, (c) => c.stats.applied)}, ` +
        `«не складено автоматично» ${sum(t, (c) => c.stats.notMade)}, поза таблицею ${sum(t, (c) => c.stats.unplaced)}`,
    );
  }
  const d = of('draft_amendments');
  if (d.length) {
    out.push(
      `  draft_amendments: викликів ${d.length}; елементів ${sum(d, (c) => c.stats.elements)}: перевірено зворотним застосуванням ${sum(d, (c) => c.stats.verified)}, ` +
        `з проблемами ${sum(d, (c) => c.stats.problems)}; акт чи текст не вдалося отримати ${sum(d, (c) => c.stats.failed)}`,
    );
  }
  const s = calls.filter((c) => c.tool === 'search_acts' && c.result === 'ok' && c.stats && 'found' in c.stats);
  if (s.length) {
    out.push(`  search_acts: пошуків ${s.length}; нічого не знайдено ${s.filter((c) => c.stats.found === 0 && !c.stats.partial).length}; лише частковий збіг ${s.filter((c) => c.stats.partial).length}`);
  }
  return out;
}

/** Відмови порталу Ради: скільки разів і з якими кодами HTTP (404 — «такого документа немає» — сервер до них не рахує). */
function portalSection(entries) {
  const codes = new Map();
  const hit = [];
  for (const e of entries) {
    const own = Object.entries(e.portalErrors && typeof e.portalErrors === 'object' ? e.portalErrors : {}).filter(([code, n]) => /^\d{3}$/.test(code) && Number.isInteger(n) && n > 0);
    if (!own.length) continue;
    hit.push(e);
    for (const [code, n] of own) codes.set(code, (codes.get(code) || 0) + n);
  }
  if (!hit.length) return [];
  const list = [...codes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return [
    `Портал Ради відповідав помилкою: ${sum(list, ([, n]) => n)} (${list.map(([code, n]) => `код ${code} — ${n}`).join(', ')}); ` +
      `звернень людей, під час яких це сталося, — ${hit.length}, з них закінчилися помилкою чи обривом — ${hit.filter((e) => e.result !== 'ok').length} ` +
      '(перевірки, у звіті яких через це є «не вдалося перевірити», сюди не входять).',
  ];
}

function feedbackSection(feedback, from, to) {
  if (feedback === null) return ['Відгуки: файл відгуків не задано (параметр --feedback або змінна RADA_FEEDBACK_FILE).'];
  const list = feedback.filter((f) => {
    const t = Date.parse(f.time);
    return t >= from && t <= to;
  });
  if (!list.length) return ['Відгуки: за цей період немає.'];
  const out = [];
  const useful = tally(list.map((f) => f.useful), Object.keys(FEEDBACK_USEFUL));
  out.push(`Відгуки: ${list.length} (допомогло: ${useful.map(([k, n]) => `${FEEDBACK_USEFUL[k] || k} — ${n}`).join(', ')})`);
  out.push(`  Що робили: ${tally(list.map((f) => f.scenario), Object.keys(FEEDBACK_SCENARIOS)).map(([k, n]) => `${FEEDBACK_SCENARIOS[k] || k} — ${n}`).join('; ')}`);
  const fixes = tally(list.flatMap((f) => f.fixes || []), Object.keys(FEEDBACK_FIXES));
  if (fixes.length) out.push(`  Що виправляли: ${fixes.map(([k, n]) => `${FEEDBACK_FIXES[k] || k} — ${n}`).join('; ')}`);
  const saved = tally(list.filter((f) => f.time_saved).map((f) => f.time_saved), Object.keys(FEEDBACK_TIME));
  if (saved.length) out.push(`  Зекономлено (за словами людей): ${saved.map(([k, n]) => `${FEEDBACK_TIME[k] || k} — ${n}`).join('; ')}`);
  const comments = list.filter((f) => f.comment);
  if (comments.length) {
    out.push('  Коментарі:');
    for (const f of comments) {
      out.push(`  • ${fmtDay(Date.parse(f.time))} ${f.key || '—'}, ${FEEDBACK_SCENARIOS[f.scenario] || f.scenario}, допомогло: ${FEEDBACK_USEFUL[f.useful] || f.useful} — ${f.comment}`);
    }
  }
  return out;
}

/**
 * Текст зведення. entries — з parseAccessLog; feedback — записи файлу відгуків або null (файл не задано).
 */
export function buildReport({ entries, feedback = null, days = 7, now = new Date() }) {
  const to = now.getTime();
  const from = to - days * DAY_MS;
  const inRange = entries.filter((e) => e.t >= from && e.t <= to);
  const calls = inRange.filter((e) => e.method === 'tools/call' && e.tool);
  const out = [`Зведення роботи сервера за ${fmtDate(from)} – ${fmtDate(to)} (днів: ${days})`, ''];

  if (!calls.length) {
    out.push('Звернень до інструментів за цей період немає.');
  } else {
    const keys = tally(calls.map((c) => c.key ?? '—'));
    const errors = calls.filter((c) => c.result === 'error' || c.result === 'exception').length;
    const aborted = calls.filter((c) => c.result === 'aborted').length;
    const denied = inRange.filter((e) => e.result === 'denied').length;
    out.push(`Ключів з роботою: ${keys.length}. Звернень до інструментів: ${calls.length} (помилок ${errors}, обривів ${aborted}). Відмов у доступі: ${denied}.`);
    const clients = tally(inRange.filter((e) => e.method === 'initialize' && e.client).map((e) => e.client));
    if (clients.length) out.push(`Помічники (підключень): ${clients.map(([k, n]) => `${k} — ${n}`).join('; ')}`);

    const sessions = sessionsOf(calls);
    out.push('', 'За ключами (викликів; робочих сесій; останнє звернення):');
    for (const [k, n] of keys) {
      const own = sessions.filter((s) => s.key === k);
      out.push(`  ${k}: ${n}; ${own.length}; ${fmtDate(Math.max(...own.map((s) => s.end)))}`);
    }

    out.push('', 'Інструменти (викликів; помилок; середній час):');
    for (const [tool, n] of tally(calls.map((c) => c.tool))) {
      const list = calls.filter((c) => c.tool === tool);
      const bad = list.filter((c) => c.result !== 'ok').length;
      out.push(`  ${tool}: ${n}; ${bad}; ${secs(sum(list, (c) => c.ms) / n)}`);
    }

    const portal = portalSection(calls);
    if (portal.length) out.push('', ...portal);

    const avgCalls = (calls.length / sessions.length).toFixed(1).replace('.', ',');
    const avgMin = Math.round(sum(sessions, (s) => s.end - s.start) / sessions.length / 60_000);
    out.push('', `Робочі сесії (виклики одного ключа з перервами до 30 хв): ${sessions.length}; у середньому викликів — ${avgCalls}, тривалість — ${avgMin} хв.`);
    const paths = tally(
      sessions.map((s) => {
        const seq = s.calls.map((c) => c.tool).filter((t, i, all) => i === 0 || t !== all[i - 1]);
        return seq.length > 6 ? `${seq.slice(0, 6).join(' → ')} → …` : seq.join(' → ');
      }),
    ).slice(0, 3);
    out.push('  Найчастіший порядок інструментів:');
    for (const [p, n] of paths) out.push(`  • ${p} — ${n}`);

    const rep = repeatsOf(calls);
    if (rep.same.length || rep.changed.length) {
      const fmt = (arr) => tally(arr).map(([k, n]) => `${k} ${n}`).join(', ') || '—';
      out.push(
        `Повторні перевірки тим самим ключем протягом 15 хв: з тим самим обсягом тексту ${rep.same.length} (${fmt(rep.same)}); ` +
          `зі зміненим текстом ${rep.changed.length} (${fmt(rep.changed)}).`,
      );
    }

    const checks = checksSection(calls);
    if (checks.length) out.push('', 'Що знаходять перевірки:', ...checks);
  }

  out.push('', ...feedbackSection(feedback, from, to));
  // Значення з журналу й відгуків (назви, коментарі) не можуть підробити рядки звіту чи керувати терміналом.
  return out.map((l) => l.replace(/\p{Cc}/gu, ' ')).join('\n');
}
