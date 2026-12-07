import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Файл особистих ключів доступу для HTTP-режиму (змінна RADA_KEYS_FILE).
 *
 * Самих ключів у файлі немає — лише їхні SHA-256. Формат:
 *   { "version": 1, "keys": [ { "id": "k1", "label": "…", "sha256": "<64 hex>",
 *                               "created": "2026-12-07T10:00:00.000Z", "disabled": false } ] }
 * Інші поля запису (на майбутнє — добова квота) зберігаються як є.
 */

export const KEYS_FILE_VERSION = 1;

/** Новий ключ: 32 випадкові байти = 64 шістнадцяткові символи. */
export function generateKey() {
  return crypto.randomBytes(32).toString('hex');
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function emptyData() {
  return { version: KEYS_FILE_VERSION, keys: [] };
}

/** Перевіряє будову файлу; повертає дані або кидає помилку з поясненням українською. */
export function parseKeysJson(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('файл ключів не є коректним JSON');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.keys)) throw new Error('у файлі ключів немає переліку "keys"');
  const seen = new Set();
  for (const k of data.keys) {
    if (!k || typeof k !== 'object') throw new Error('запис у "keys" — не об\'єкт');
    if (typeof k.id !== 'string' || !k.id) throw new Error('запис без "id"');
    if (seen.has(k.id)) throw new Error(`id «${k.id}» повторюється`);
    seen.add(k.id);
    if (typeof k.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(k.sha256)) throw new Error(`у ключа ${k.id} немає коректного "sha256"`);
  }
  return data;
}

/** Читає файл ключів. Немає файлу — порожній перелік. */
export function readKeysFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return emptyData();
    throw err;
  }
  return parseKeysJson(raw);
}

/**
 * Атомарний запис: тимчасовий файл у тій самій теці (права 600) → fsync → rename.
 * Сервер, що читає файл одночасно, бачить або стару, або нову версію, а не половину.
 */
export function writeKeysFile(file, data) {
  const dir = path.dirname(path.resolve(file));
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const body = JSON.stringify(data, null, 2) + '\n';
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, body, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function nextId(keys) {
  let max = 0;
  for (const k of keys) {
    const m = /^k(\d+)$/.exec(k.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `k${max + 1}`;
}

/** Створює ключ і записує його хеш. Повертає { id, label, key } — key показують людині один раз. */
export function addKey(file, label, { now = new Date() } = {}) {
  const lbl = String(label ?? '').trim();
  if (!lbl) throw new Error('потрібен підпис ключа, наприклад: keys add "Юридичний департамент, працівник 1"');
  if (lbl.length > 200) throw new Error('підпис задовгий (понад 200 символів)');
  const data = readKeysFile(file);
  const key = generateKey();
  const id = nextId(data.keys);
  data.version = data.version || KEYS_FILE_VERSION;
  data.keys.push({ id, label: lbl, sha256: sha256Hex(key), created: now.toISOString(), disabled: false });
  writeKeysFile(file, data);
  return { id, label: lbl, key };
}

/** Перелік без ключів і хешів. */
export function listKeys(file) {
  return readKeysFile(file).keys.map((k) => ({ id: k.id, label: k.label || '', created: k.created || '', disabled: k.disabled === true }));
}

/** Вимикає ключ. Повертає { id, label, already } або кидає помилку, якщо такого id немає. */
export function disableKey(file, id, { now = new Date() } = {}) {
  const data = readKeysFile(file);
  const k = data.keys.find((x) => x.id === id);
  if (!k) throw new Error(`ключа з номером «${id}» немає (перелік: keys list)`);
  if (k.disabled === true) return { id: k.id, label: k.label || '', already: true };
  k.disabled = true;
  k.disabledAt = now.toISOString();
  writeKeysFile(file, data);
  return { id: k.id, label: k.label || '', already: false };
}

/**
 * Ключі для перевірки запитів. Файл перечитується без перезапуску: перед кожною перевіркою
 * порівнюються розмір, час зміни й inode файлу (stat). Це працює і з томом Docker, і з
 * файлом, який замінюють через rename (на відміну від fs.watch, що стежить за старим inode).
 * Пошкоджений файл — жоден ключ не приймається, доки його не виправлять (безпечніше, ніж
 * далі пускати ключ, який, можливо, саме вимикали).
 */
export class KeyStore {
  constructor(file, { log = () => {} } = {}) {
    this.file = file;
    this.log = log;
    this._sig = null;
    this._active = [];
    this.error = null;
    this.refresh();
  }

  refresh() {
    let st;
    try {
      st = fs.statSync(this.file);
    } catch (err) {
      if (this._sig !== 'missing') {
        this._sig = 'missing';
        this._active = [];
        this.error = err.code === 'ENOENT' ? null : err.message;
        this.log(err.code === 'ENOENT' ? 'Файл ключів не знайдено: жоден особистий ключ не приймається.' : `Файл ключів не прочитано: ${err.message}`);
      }
      return;
    }
    const sig = `${st.size}:${st.mtimeMs}:${st.ino}`;
    if (sig === this._sig) return;
    this._sig = sig;
    try {
      const data = parseKeysJson(fs.readFileSync(this.file, 'utf8'));
      this._active = data.keys.filter((k) => k.disabled !== true).map((k) => ({ id: k.id, hash: Buffer.from(k.sha256, 'hex') }));
      this.error = null;
      this.log(`Файл ключів прочитано: активних ключів — ${this._active.length}.`);
    } catch (err) {
      this._active = [];
      this.error = err.message;
      this.log(`Файл ключів пошкоджено (${err.message}): жоден особистий ключ не приймається, доки файл не виправлено.`);
    }
  }

  get activeCount() {
    return this._active.length;
  }

  /** id ключа або null. Порівнюються хеші (timingSafeEqual), перебираються всі записи. */
  match(token) {
    this.refresh();
    if (!token) return null;
    const h = crypto.createHash('sha256').update(String(token), 'utf8').digest();
    let found = null;
    for (const k of this._active) {
      if (crypto.timingSafeEqual(h, k.hash) && found === null) found = k.id;
    }
    return found;
  }
}
