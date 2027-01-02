import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Офіційний портал відкритих даних Верховної Ради (машинний канал бази «Законодавство України»). */
export const OFFICIAL_BASE = 'https://data.rada.gov.ua';
/** Сайт для людей: посилання, які показуємо користувачам. */
export const SITE_BASE = 'https://zakon.rada.gov.ua';
/** User-Agent, який портал вимагає для анонімного доступу до TXT/JSON. */
export const USER_AGENT = 'OpenData';
/** Нижня межа паузи між запитами до офіційного порталу (секунди). */
export const MIN_PACE_SECONDS = 5;
/**
 * Портал мовчить стільки від миті, коли запит справді пішов, — людина дістає збережену копію, а запит доходить у фоні (рішення власника 02.01.2027).
 * Це число стоїть і в словах для людини (SLOW у saved-copy.js). Змінної середовища для нього немає.
 */
export const SILENCE_MS = 20_000;

export const PACKAGE_NAME = 'ua-legislation-mcp';
/** Версія — лише в package.json (manifest.json оновлює scripts/sync-version.mjs). */
export const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

/**
 * Порожні значення і незамінені шаблони на кшталт «${user_config.cache_dir}»
 * (так Claude Desktop передає незаповнені необов'язкові поля) вважаємо не заданими.
 */
export function clean(value) {
  if (value === undefined || value === null) return '';
  const s = String(value).trim();
  if (/^\$\{[^}]*\}$/.test(s)) return '';
  return s;
}

const flag = (value) => ['on', '1', 'true'].includes(clean(value).toLowerCase());

function num(value, fallback) {
  const s = clean(value);
  if (s === '') return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

export function defaultCacheDir() {
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, PACKAGE_NAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Caches', PACKAGE_NAME);
  }
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, PACKAGE_NAME);
}

/**
 * Налаштування читаються зі змінних середовища, щоб однаково працювати
 * в усіх клієнтах MCP (Claude, ChatGPT, Cursor, VS Code, Codex, Gemini CLI тощо).
 */
export function loadConfig(env = process.env) {
  const baseUrl = (clean(env.RADA_BASE_URL) || OFFICIAL_BASE).replace(/\/+$/, '');
  const cacheDirRaw = clean(env.RADA_CACHE_DIR);
  // Відносний шлях залежав би від робочої теки клієнта (у Windows це може бути C:\Windows\System32).
  const cacheDir = cacheDirRaw && path.isAbsolute(cacheDirRaw) ? cacheDirRaw : defaultCacheDir();
  const official = baseUrl === OFFICIAL_BASE;

  let paceSeconds = num(env.RADA_PACE_SECONDS, 6);
  // До офіційного порталу — не частіше одного запиту на 5 секунд, хоч би що задав користувач.
  if (official && paceSeconds < MIN_PACE_SECONDS) paceSeconds = MIN_PACE_SECONDS;
  if (paceSeconds < 0) paceSeconds = 0;

  const dailyLimit = Math.max(1, Math.min(num(env.RADA_DAILY_LIMIT, 2000), 100000));
  const dailyMb = Math.max(1, Math.min(num(env.RADA_DAILY_MB, 150), 200));

  return {
    baseUrl,
    official,
    paceMs: Math.round(paceSeconds * 1000),
    cacheDir,
    dailyRequestLimit: dailyLimit,
    dailyByteLimit: dailyMb * 1024 * 1024,
    cardTtlMs: Math.max(0, num(env.RADA_CARD_TTL_MINUTES, 360)) * 60_000,
    updatesTtlMs: 30 * 60_000,
    dictTtlMs: 30 * 86_400_000,
    indexMaxAgeMs: Math.max(1, num(env.RADA_INDEX_MAX_AGE_DAYS, 7)) * 86_400_000,
    // links.csv (~25 МБ) портал оновлює щодня; копія перевіряється умовним запитом не частіше цього строку.
    linksMaxAgeMs: Math.max(1, num(env.RADA_LINKS_MAX_AGE_HOURS, 24)) * 3_600_000,
    // HTTP-режим: типова добова квота запитів до порталу на особистий ключ (0 — без квоти; для окремого ключа — daily_limit у файлі ключів).
    keyDailyLimit: Math.max(0, Math.floor(num(env.RADA_KEY_DAILY_LIMIT, 0))),
    // Додаткові методики адміністратора сервера (get_guide): тека з підтеками <тема>/SKILL.md; порожньо — немає.
    guidesDir: clean(env.RADA_GUIDES_DIR) ? path.resolve(clean(env.RADA_GUIDES_DIR)) : '',
    // Файл відгуків людей (інструмент send_feedback); порожньо — відгуки вимкнено, інструмента немає.
    feedbackFile: clean(env.RADA_FEEDBACK_FILE) ? path.resolve(clean(env.RADA_FEEDBACK_FILE)) : '',
    // HTTP-режим: журнал звернень — ще й у файлі поруч із кешем (UsageLog у usage-report.js); типово вимкнено.
    accessLogSave: flag(env.RADA_ACCESS_LOG_SAVE),
    // HTTP-режим: проба порталу раз на годину, якщо за цю годину не було справжнього запиту (PortalProbe у rada-client.js); типово вимкнено.
    portalProbe: flag(env.RADA_PORTAL_PROBE),
    // HTTP-режим: щовечора потроху зберігати тексти найуживаніших актів (Preloader у preload.js); типово вимкнено.
    preload: flag(env.RADA_PRELOAD),
    timeoutMs: Math.max(10, num(env.RADA_TIMEOUT_SECONDS, 120)) * 1000,
    // check_references: скільки секунд один виклик може чекати на нові запити до порталу (решта — у наступному виклику).
    checkBudgetMs: Math.max(10, Math.min(num(env.RADA_CHECK_BUDGET_SECONDS, 40), 600)) * 1000,
    // auto: інструменти search/fetch для ChatGPT вмикаються лише в режимі HTTP.
    compatTools: (clean(env.RADA_COMPAT_TOOLS) || 'auto').toLowerCase(),
  };
}
