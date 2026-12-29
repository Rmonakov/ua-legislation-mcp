import crypto from 'node:crypto';
import { KeyStore } from './keys.js';

/**
 * Перевірка доступу до HTTP-кінцевої точки MCP.
 *
 * Три способи (можна поєднувати):
 * - без секрету і без файлу ключів — відкрита адреса /mcp (особистий режим на своєму комп'ютері);
 * - спільний секрет (--secret / RADA_MCP_SECRET) — /mcp/<секрет> або /mcp із заголовком Authorization: Bearer <секрет>;
 * - особисті ключі з файлу RADA_KEYS_FILE — /mcp/<ключ> або /mcp із заголовком Authorization: Bearer <ключ>.
 *
 * Результат check(): { ok: true, key } — key: id особистого ключа, 'secret' для спільного секрету, null для відкритої адреси;
 * або { ok: false } — тоді сервер відповідає 404 без пояснень (на 401 клієнти Claude і ChatGPT запускають OAuth).
 *
 * quotaFor(key) — добова квота запитів до порталу для особистого ключа: власна з файлу ключів (daily_limit) або
 * типова (keyDailyLimit, змінна RADA_KEY_DAILY_LIMIT); 0 — без квоти. Спільний секрет і відкрита адреса квоти не мають
 * (там немає окремих людей), для них діє лише спільний добовий ліміт сервера.
 *
 * mayReport(key) — чи показувати зведення роботи сервера (usage_report): лише особистому ключу з позначкою у файлі ключів;
 * спільному секрету й відкритій адресі — ніколи.
 *
 * isPersonal(key) — чи це особистий ключ: за спільним секретом і відкритою адресою окремої людини не видно.
 */
export function createAccess({ secret = '', keysFile = '', keyDailyLimit = 0, log = () => {} } = {}) {
  const secretHash = secret ? crypto.createHash('sha256').update(secret, 'utf8').digest() : null;
  const keys = keysFile ? new KeyStore(keysFile, { log }) : null;
  const open = !secretHash && !keys;

  function matchSecret(token) {
    if (!secretHash || !token) return false;
    const h = crypto.createHash('sha256').update(String(token), 'utf8').digest();
    return crypto.timingSafeEqual(h, secretHash);
  }

  function resolve(token) {
    if (!token) return null;
    if (keys) {
      const id = keys.match(token);
      if (id) return id;
    }
    if (matchSecret(token)) return 'secret';
    return null;
  }

  /** pathname — без кінцевої «/». */
  function check(req, pathname) {
    if (open) return pathname === '/mcp' ? { ok: true, key: null } : { ok: false };
    let token = '';
    if (pathname.startsWith('/mcp/')) {
      // Решта шляху цілком: спільний секрет міг містити «/» і до появи ключів працював у шляху.
      token = pathname.slice(5);
      if (!token) return { ok: false };
    } else if (pathname === '/mcp') {
      const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
      token = m ? m[1].trim() : '';
    } else {
      return { ok: false };
    }
    const key = resolve(token);
    return key ? { ok: true, key } : { ok: false };
  }

  const isPersonal = (key) => Boolean(keys && key && key !== 'secret');

  function quotaFor(key) {
    if (!isPersonal(key)) return 0;
    return keys.limitOf(key) || keyDailyLimit || 0;
  }

  function mayReport(key) {
    return isPersonal(key) && keys.canReport(key);
  }

  return {
    open,
    hasSecret: !!secretHash,
    keys,
    check,
    isPersonal,
    quotaFor,
    mayReport,
  };
}
