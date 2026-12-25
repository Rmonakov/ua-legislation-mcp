// Зведення журналу звернень HTTP-режиму і відгуків за період (команда `report`): хто й як користується сервером,
// які інструменти, що вони знаходять, де люди повторюють виклики, що пишуть у відгуках. Лише числа з журналу —
// текстів документів у журналі немає. Тут же — журнал у файлі поруч із кешем (UsageLog) і те саме зведення для інструмента usage_report
// (usageText): без підписів, коментарів і будь-яких слів, що їх міг написати користувач.
import fs from 'node:fs';
import { FEEDBACK_FIXES, FEEDBACK_SCENARIOS, FEEDBACK_TIME, FEEDBACK_USEFUL, readFeedback } from './feedback.js';
import { dayOf, momentOf } from './saved-copy.js';

const DAY_MS = 86_400_000;
// Виклики одного ключа з перервами до 30 хв — одна робоча сесія.
const SESSION_GAP_MS = 30 * 60_000;
// Повтор перевірки тим самим ключем протягом 15 хв: той самий обсяг тексту — найімовірніше повтор (сервер просив
// повторити чи людина не дочекалася), інший — перевірка виправленого тексту.
const REPEAT_MS = 15 * 60_000;
const CHECK_TOOLS = new Set(['check_project', 'check_references', 'check_amendments', 'check_amendment_effects', 'make_comparison_table', 'draft_amendments']);

/** Рядки JSON із полем time і полем field → записи, впорядковані за часом. */
function parseLines(text, field) {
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
    if (!e || typeof e.time !== 'string' || !(field in e)) continue;
    const t = Date.parse(e.time);
    if (Number.isFinite(t)) out.push({ ...e, t });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Рядки журналу (stdout сервера, `docker logs`, з префіксами `docker compose logs` чи без) → записи, впорядковані за часом. */
export const parseAccessLog = (text) => parseLines(text, 'result');

/** Рядки того самого файлу про портал: { t, portal: 'card' | 'text', ok, code } (див. UsageLog.note). У stdout їх немає. */
export const parsePortalLog = (text) => parseLines(text, 'portal').filter((e) => Object.hasOwn(KINDS, String(e.portal)) && typeof e.ok === 'boolean');

/** Коли востаннє запис у файл загубився (позначки UsageLog), мс; 0 — позначок немає. */
export const parseLostAt = (text) => parseLines(text, 'lost').at(-1)?.t ?? 0;

// Дати — за київським часом, як і збої порталу.
const fmtDate = (t) => dayOf(t);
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

/** Відмови порталу Ради: скільки разів і з якими кодами HTTP (404 «такого документа немає» сервер до них не рахує). */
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

// ─── Збої порталу (час київський) ──────────────────────────────────────────

/** Проба — раз на годину; довший проміжок без жодної відповіді порталу означає «не перевірялося». */
const GAP_MS = 90 * 60_000;
const SHORT_MS = 5 * 60_000;
const OUTAGES_MAX = 20;
const GAPS_MAX = 5;
/** Що питали в порталу: у називному відмінку і в родовому. */
const KINDS = { card: ['картки актів', 'карток'], text: ['тексти актів', 'текстів'] };

const hm = (t) => momentOf(t).slice(-5);
/** «02:16», а якщо день інший, ніж base, — «02:16 25.12». */
const when = (t, base) => (fmtDay(t) === fmtDay(base) ? hm(t) : `${hm(t)} ${fmtDay(t)}`);

function codesOf(codes) {
  const http = codes.filter((c) => /^\d{3}$/.test(String(c))).sort();
  return [
    http.length ? `${http.length > 1 ? 'коди' : 'код'} ${http.join(', ')}` : '',
    codes.includes('format') ? 'замість даних — інша сторінка' : '',
    http.length + codes.includes('format') < codes.length ? 'портал не відповів, без коду' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

/**
 * Проміжки, коли портал не відповідав. Межі — лише те, що справді бачили: first і last — перша й остання невдала відповідь, before — попередня
 * відповідь на такий самий запит, end — перша вдала після збою. Картки й тексти портал може віддавати нарізно, тому збій закінчує лише вдала
 * відповідь того виду, який не працював (main): картка, якщо не віддавав і карток, інакше текст. next — перша відповідь після last, яка збою
 * не закінчує: іншого виду (тоді про свій вид невідомо) або після мовчання, довшого за GAP_MS (чи тривав збій весь цей час, невідомо).
 */
function outagesOf(list) {
  const out = [];
  const prev = {};
  let cur = null;
  for (const o of list) {
    if (cur && o.t - cur.last > GAP_MS) {
      cur.next ??= o;
      cur = null;
    }
    // Текстів портал не віддавав, картку віддав, а тепер не віддає й картки — це вже інший збій.
    if (cur && !o.ok && o.portal === 'card' && cur.main === 'text' && cur.mixed) cur = null;
    if (!o.ok) {
      if (!cur) out.push((cur = { first: o.t, before: prev[o.portal] ?? null, main: o.portal, kinds: [], codes: [], mixed: false, end: null, next: null }));
      if (o.portal === 'card') cur.main = 'card';
      if (!cur.kinds.includes(o.portal)) cur.kinds.push(o.portal);
      if (!cur.codes.includes(o.code)) cur.codes.push(o.code);
      Object.assign(cur, { last: o.t, next: null, partly: cur.mixed });
    } else if (cur && o.portal === cur.main) {
      cur.end = o.t;
      cur = null;
    } else if (cur) {
      cur.next ??= o;
      cur.mixed = true;
    }
    prev[o.portal] = o;
  }
  return out;
}

function outageLine(o, now) {
  const at = (t) => when(t, o.first);
  const between = (a, b) => (at(a) === at(b) ? `о ${at(b)}` : `між ${at(a)} і ${at(b)}`);
  const [, whose] = KINDS[o.main];
  // «Не відповідав» — коли за цей час не віддав нічого; partly — інше тим часом віддавав.
  const verb = (all, some) => (o.main === 'card' && !o.partly ? all : `${some} ${whose} актів`);
  const started = o.before?.ok
    ? `Збій почався ${between(o.before.t, o.first)}`
    : `Коли почався збій, невідомо${o.before ? `: попередня перевірка, о ${at(o.before.t)}, теж показала помилку` : ''}`;
  const line = (what, rest) => `  • ${fmtDay(o.first)}: ${what} (${codesOf(o.codes)}). ${started}${rest}.`;
  if (o.end) {
    const only = o.main === 'card' && o.kinds.includes('text') ? ' (картки; текстів тоді не питали)' : '';
    return line(`${verb('портал не відповідав', 'портал не віддавав')} з ${at(o.first)} до ${at(o.end)}`, `, закінчився ${between(o.last, o.end)}${only}`);
  }
  if (!o.next && now - o.last <= GAP_MS) return line(`${verb('портал не відповідає', 'портал не віддає')} з ${at(o.first)} і досі`, `; остання перевірка — ${at(o.last)}`);
  const next = o.next && at(o.next.t);
  return line(
    at(o.first) === at(o.last) ? `${verb('портал не відповів', 'портал не віддав')} о ${at(o.first)}` : `${verb('портал не відповідав', 'портал не віддавав')} з ${at(o.first)} щонайменше до ${at(o.last)}`,
    !next
      ? `; востаннє перевірено о ${at(o.last)}, далі не перевірялося`
      : o.next.ok && o.next.portal !== o.main
        ? `; о ${next} ${KINDS[o.next.portal][0]} портал віддавав, а ${whose} тоді не питали`
        : `; далі до ${next} не перевірялося, о ${next} портал ${o.next.ok ? 'уже відповідав' : 'знову не відповідав'}`,
  );
}

/** Проміжки в межах from–to, коли сервер не мав від порталу жодної відповіді довше за GAP_MS. */
function uncheckedOf(list, from, to) {
  const out = [];
  let a = null;
  for (const b of [...list.map((o) => o.t).filter((t) => t <= to), null]) {
    const [lo, hi] = [a ?? from, b ?? to];
    if (hi - lo > GAP_MS && hi > from) out.push([Math.max(lo, from), hi]);
    a = b;
  }
  return out;
}

function outageSection(list, from, to) {
  const seen = list.filter((o) => o.t >= from && o.t <= to);
  if (!seen.length) {
    return ['Портал Ради: не перевірялося — за цей період у журналі немає жодної відповіді порталу на запит картки чи тексту акта. Чи працював портал, невідомо.'];
  }
  const known = list.filter((o) => o.t <= to);
  const all = outagesOf(known).filter((o) => (o.end ?? o.last) >= from);
  // Короткий — лише коли це справді видно: між двома вдалими відповідями минуло менше за 5 хвилин.
  const isShort = (o) => o.end !== null && o.before?.ok && o.end - o.before.t < SHORT_MS;
  const long = all.filter((o) => !isShort(o));
  const short = all.filter(isShort);
  const out = ['Портал Ради (час київський):'];
  if (!all.length) out.push('  Збоїв не помічено.');
  if (long.length > OUTAGES_MAX) out.push(`  Збоїв — ${long.length}; останні ${OUTAGES_MAX}:`);
  out.push(...long.slice(-OUTAGES_MAX).map((o) => outageLine(o, to)));
  if (short.length) out.push(`  Коротких збоїв, до 5 хвилин: ${short.length} (${tally(short.map((o) => codesOf(o.codes))).map(([c, n]) => `${c} — ${n}`).join('; ')}).`);
  const gaps = uncheckedOf(known, from, to);
  const span = ([a, b]) => `з ${when(a, b)} до ${hm(b)} ${fmtDay(b)}`;
  const hours = (ms) => Math.round(ms / 3_600_000);
  if (gaps.length > GAPS_MAX) {
    const longest = gaps.reduce((x, y) => (y[1] - y[0] > x[1] - x[0] ? y : x));
    out.push(`  Не перевірялося: разом ${hours(sum(gaps, ([a, b]) => b - a))} год із ${hours(to - from)}, проміжків — ${gaps.length}; найдовший — ${span(longest)}.`);
  } else if (gaps.length) out.push(`  Не перевірялося: ${gaps.map(span).join('; ')}.`);
  return out;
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

const headLine = (from, to, days) => `Зведення роботи сервера за ${fmtDate(from)} – ${fmtDate(to)} (днів: ${days})`;
// Значення з журналу й відгуків (назви, коментарі) не можуть підробити рядки звіту чи керувати терміналом.
const joinLines = (lines) => lines.map((l) => l.replace(/\p{Cc}/gu, ' ')).join('\n');

/** Хто й як користувався сервером за період. */
function usageSection(entries, from, to) {
  const inRange = entries.filter((e) => e.t >= from && e.t <= to);
  const calls = inRange.filter((e) => e.method === 'tools/call' && e.tool);
  const out = [];

  // У файлі відмови за хвилину зведено в один запис із count.
  const denied = sum(inRange.filter((e) => e.result === 'denied'), (e) => (Number.isInteger(e.count) && e.count > 0 ? e.count : 1));
  if (!calls.length) {
    out.push(`Звернень до інструментів за цей період немає.${denied ? ` Відмов у доступі: ${denied}.` : ''}`);
  } else {
    const keys = tally(calls.map((c) => c.key ?? '—'));
    const errors = calls.filter((c) => c.result === 'error' || c.result === 'exception').length;
    const aborted = calls.filter((c) => c.result === 'aborted').length;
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

  return out;
}

const lostSection = (lostAt, from) =>
  lostAt >= from ? ['', `Частину записів зберегти не вдалося (востаннє — ${momentOf(lostAt)}), тож зведення неповне. Причина — у журналі сервера.`] : [];

/**
 * Текст зведення для команди report. entries — з parseAccessLog; feedback — записи файлу відгуків або null (файл не задано);
 * portal — з parsePortalLog: рядки про збої є лише тоді, коли вони є в журналі (у stdout їх немає); lostAt — з parseLostAt.
 */
export function buildReport({ entries, feedback = null, days = 7, now = new Date(), portal = [], lostAt = 0 }) {
  const to = now.getTime();
  const from = to - days * DAY_MS;
  return joinLines([
    headLine(from, to, days),
    '',
    ...(portal.length ? [...outageSection(portal, from, to), ''] : []),
    ...usageSection(entries, from, to),
    ...lostSection(lostAt, from),
    '',
    ...feedbackSection(feedback, from, to),
  ]);
}

// ─── Зведення для інструмента usage_report ─────────────────────────────────

/**
 * Записи журналу без жодного слова, яке міг написати користувач чи адміністратор: номер ключа — лише «k1» чи «secret», інструмент — лише з
 * тих, що є на сервері (назву виклику надсилає клієнт), назви помічника немає.
 */
function safeEntries(entries, tools) {
  const others = new Map();
  const safeKey = (key) => {
    if (key === null || key === undefined || key === 'secret' || /^k\d{1,9}$/.test(key)) return key;
    if (!others.has(key)) others.set(key, `інший ключ ${others.size + 1}`);
    return others.get(key);
  };
  return entries.map((e) => ({ ...e, key: safeKey(e.key), tool: e.tool && (tools.includes(e.tool) ? e.tool : 'невідомий інструмент'), client: undefined }));
}

/** Відгуки — лише відповіді зі списків: без коментарів і номерів ключів. */
function safeFeedback(list) {
  const known = (dict, v, other) => (Object.hasOwn(dict, String(v)) ? v : other);
  return list.map((f) => ({
    time: f.time,
    scenario: known(FEEDBACK_SCENARIOS, f.scenario, 'other'),
    useful: known(FEEDBACK_USEFUL, f.useful, 'не вказано'),
    fixes: (Array.isArray(f.fixes) ? f.fixes : []).filter((x) => known(FEEDBACK_FIXES, x, null)),
    time_saved: known(FEEDBACK_TIME, f.time_saved, undefined),
  }));
}

function toolFeedback(file, from, to) {
  if (!file) return [];
  try {
    return ['', ...feedbackSection(safeFeedback(readFeedback(file)), from, to)];
  } catch {
    return ['', 'Відгуки: файл відгуків прочитати не вдалося.'];
  }
}

/**
 * Відповідь інструмента usage_report: лише числа, назви інструментів і номери ключів. log — UsageLog або null; saved, probe — чи ввімкнено
 * RADA_ACCESS_LOG_SAVE і RADA_PORTAL_PROBE; tools — назви інструментів сервера. Чого сервер не записував, так і назване: «не зберігається»,
 * «не перевірялося», а не «немає».
 */
export function usageText({ log, saved, probe, feedbackFile, days, tools, now = new Date() }) {
  const to = now.getTime();
  const from = to - days * DAY_MS;
  const { entries, portal, lostAt, unread } = log ? log.read() : { entries: [], portal: [], lostAt: 0, unread: false };
  const out = [headLine(from, to, days), ''];
  if (!log) out.push('Портал Ради: чи він відповідав, цей сервер не записує, тож про збої нічого не відомо.');
  else if (unread) out.push('Портал Ради: про збої нічого не відомо — журнал прочитати не вдалося.');
  else out.push(...outageSection(portal, from, to));
  if (!log) out.push('  Записувати й перевіряти щогодини вмикає адміністратор: RADA_PORTAL_PROBE=on.');
  else if (!probe) out.push('  Щогодинну пробу порталу вимкнено (вмикає адміністратор: RADA_PORTAL_PROBE=on), тож його стан відомий лише із запитів людей.');
  out.push('');
  if (unread) out.push('Журнал звернень прочитати не вдалося — причина в журналі сервера.');
  else if (!saved) out.push('Журнал звернень на цьому сервері не зберігається, тож хто й як ним користувався, невідомо. Вмикає адміністратор: RADA_ACCESS_LOG_SAVE=on.');
  else {
    if (!entries.length) out.push('Журнал порожній: жодного звернення ще не записано.', '');
    else if (entries[0].t > from) out.push(`Перше записане звернення — ${momentOf(entries[0].t)}. Чи були звернення раніше, з журналу не видно.`, '');
    out.push(...usageSection(safeEntries(entries, tools), from, to));
  }
  out.push(...lostSection(lostAt, from));
  return joinLines([...out, ...toolFeedback(feedbackFile, from, to)]);
}

// ─── Журнал у файлі ────────────────────────────────────────────────────────

/** Файл у теці кешу: рядки журналу звернень (RADA_ACCESS_LOG_SAVE) і відповіді порталу (RADA_PORTAL_PROBE чи запити людей). */
export const USAGE_LOG_FILE = 'access-log.jsonl';
const KEEP_MS = 35 * DAY_MS;
/** Незмінний стан порталу записуємо не частіше: запитів за добу — до тисяч, а важить лише, коли він змінився. */
const SAME_STATE_MS = 10 * 60_000;

/**
 * Журнал поруч із кешем: переживає перестворення контейнера, старше за 35 днів видаляється. Жоден метод не кидає винятку: журнал не має
 * ламати відповіді людині. Про помилку запису — один рядок у журнал сервера (log), доки запис не відновиться; тоді у файл дописується
 * позначка { time, lost: true } — коли востаннє запис загубився, щоб зведення і після перезапуску не видавало себе за повне.
 */
export class UsageLog {
  constructor(file, { log = () => {}, now = () => Date.now() } = {}) {
    this.file = file;
    this.log = log;
    this.now = now;
    this._lostAt = 0;
    this._failing = false;
    this._denied = null;
    this._portal = {};
    this._prunedAt = null;
    this.tick();
  }

  /** Рядок журналу звернень. Відмови в доступі зводяться в один запис на хвилину: інакше файл міг би роздути будь-хто без ключа. */
  add(line) {
    // Назву методу надсилає клієнт: у файл, що живе 35 днів, довгий чужий текст під її виглядом не потрапляє.
    if (typeof line.method === 'string' && line.method.length > 64) line = { ...line, method: line.method.slice(0, 64) };
    if (line.result !== 'denied') this._write(line);
    else if (this._denied) this._denied.count = (this._denied.count || 1) + 1;
    else this._denied = { ...line };
  }

  /** Відповідь порталу на запит картки чи тексту: { kind, ok, code } (RadaClient.onPortal). Адреси й номера акта тут немає. */
  note({ kind, ok, code = null }) {
    const t = this.now();
    const line = { time: new Date(t).toISOString(), portal: kind, ok, ...(ok ? {} : { code: code ?? 'none' }) };
    const s = (this._portal[kind] ??= { saved: null, savedAt: 0, last: null });
    const same = s.saved && s.saved.ok === line.ok && s.saved.code === line.code;
    if (same && t - s.savedAt < SAME_STATE_MS) {
      s.last = line;
      return;
    }
    // Стан змінився: межа збою — остання відповідь перед зміною, тож записуємо і її.
    if (s.last) this._write(s.last);
    this._write(line);
    Object.assign(s, { saved: line, savedAt: t, last: null });
  }

  /** Щохвилини: дописує зведені відмови, раз на добу видаляє старе. */
  tick() {
    this._flushDenied();
    if (this._prunedAt === null || this.now() - this._prunedAt >= DAY_MS) this._prune();
  }

  /** Дописує все, що ще в пам'яті (перед зупинкою сервера і перед читанням). */
  flush() {
    this._flushDenied();
    for (const s of Object.values(this._portal)) {
      if (s.last) this._write(s.last);
      s.last = null;
    }
  }

  /** { entries, portal, lostAt, unread } — lostAt: коли востаннє запис загубився (0 — ні разу); unread: файл є, але не читається. */
  read() {
    this.flush();
    try {
      const raw = this._raw();
      return { entries: parseAccessLog(raw), portal: parsePortalLog(raw), lostAt: Math.max(this._lostAt, parseLostAt(raw)), unread: false };
    } catch (err) {
      this._fail(err);
      return { entries: [], portal: [], lostAt: this._lostAt, unread: true };
    }
  }

  _raw() {
    try {
      return fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return '';
      throw err;
    }
  }

  _flushDenied() {
    if (this._denied) this._write(this._denied);
    this._denied = null;
  }

  _write(line) {
    const append = (x) => fs.appendFileSync(this.file, `${JSON.stringify(x)}\n`, { encoding: 'utf8', mode: 0o640 });
    try {
      append(line);
      if (this._lostAt) append({ time: new Date(this._lostAt).toISOString(), lost: true });
      this._lostAt = 0;
      this._failing = false;
    } catch (err) {
      this._lostAt = this.now();
      this._fail(err);
    }
  }

  _fail(err) {
    if (!this._failing) this.log(`Журнал звернень не записано чи не прочитано: ${err.message}`);
    this._failing = true;
  }

  /** Видаляє записи, старші за 35 днів, і рядки, обірвані посеред запису. Заміна — через тимчасовий файл: або старий вміст, або новий. */
  _prune() {
    this._prunedAt = this.now();
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      const raw = this._raw();
      const cutoff = this._prunedAt - KEEP_MS;
      const body = raw
        .split('\n')
        .filter((l) => {
          try {
            return Date.parse(JSON.parse(l).time) >= cutoff;
          } catch {
            return false;
          }
        })
        .map((l) => `${l}\n`)
        .join('');
      if (body === raw) return;
      fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o640 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      this._fail(err);
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* тимчасовий файл лишиться до наступного прибирання */
      }
    }
  }
}
