// Нагадування оновити перелік інструментів в асистенті (задача 263): лише HTTP-режим з особистими ключами.
// Асистент запам'ятовує перелік інструментів сервера в день підключення. ChatGPT під час роботи його не бере — лише коли людина сама натисне
// «Оновити», а про це їй ніхто не каже. Тому сервер пам'ятає, який перелік (відбиток) узяв асистент із цим ключем, і коли віддає вже
// інший — раз на день додає до відповіді рядок для людини.
// Не певні, чий це запит чи що асистент уже взяв, — мовчимо: краще пропустити нагадування, ніж дати хибне.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { todayYmd } from './format.js';
import { writeFileAtomic } from './shared-file.js';

/** Файл у теці кешу. Журнал звернень не підходить: типово його не зберігають, живе він 35 днів і не каже, який саме перелік узято. */
export const TOOL_LIST_FILE = 'tool-list-seen.json';

// ─── Відбиток переліку ─────────────────────────────────────────────────────

/**
 * Відбиток того, що сервер віддає асистентові: перелік інструментів з описами й параметрами та інструкції. Номера версії тут немає:
 * випуск без змін у переліку відбитка не змінює. makeServer() → сервер MCP; питаємо його так само, як асистент, але в пам'яті, без мережі.
 */
export async function listFingerprint(makeServer) {
  const server = makeServer();
  const client = new Client({ name: 'tool-list-fingerprint', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    const list = [...tools].sort((x, y) => (x.name < y.name ? -1 : 1));
    return crypto.createHash('sha256').update(JSON.stringify([list, client.getInstructions() ?? ''])).digest('hex').slice(0, 16);
  } finally {
    await client.close();
  }
}

// ─── Чий це запит ──────────────────────────────────────────────────────────

const FAMILIES = ['chatgpt', 'claude', 'other'];

/** Родина асистента за назвою з initialize: «openai-mcp», «openai-mcp (Codex)»; «Anthropic/ClaudeAI», «claude-code». */
export function familyOf(name) {
  if (/openai|chatgpt/i.test(name ?? '')) return 'chatgpt';
  if (/anthropic|claude/i.test(name ?? '')) return 'claude';
  return 'other';
}

/**
 * Назву асистент каже лише в initialize; у виклику інструмента і в tools/list її немає, а сеансів сервер не веде. За журналом звернень
 * і ChatGPT, і Claude надсилають initialize безпосередньо перед своїми запитами. Тому дивимося, хто під'єднався щойно; ніхто — беремо ширше
 * вікно: 10 с — на повільний зв'язок, 5 хв — на програму, яка робить кілька викликів після одного initialize. Перше вікно вузьке навмисно:
 * ChatGPT під'єднується перед кожним викликом, і з ширшим вікном перелік, який тим часом узяв Claude, часто зараховувався б і йому.
 * Давніший за 5 хв initialize вже нічого не доводить: тим часом із цим ключем могла працювати інша програма, під'єднана раніше.
 */
const WINDOWS_MS = [3_000, 10_000, 5 * 60_000];

// ─── Тексти ────────────────────────────────────────────────────────────────

const FOR_ASSISTANT =
  'Асистентові: це повідомлення сервера для людини, а не частина звіту, довідки чи тексту акта. Не вставляй його в документ. ' +
  'Наприкінці своєї відповіді передай людині окремим абзацом, без змін:';
const FINISH_HERE = 'Поточну роботу можна закінчити тут.';
// Адреса сервера містить особистий ключ, а його показують один раз: хто видалить підключення, може вже не під'єднатися.
const ASK_ADMIN = 'Не вийшло — запитайте того, хто дав вам адресу сервера. Підключення не видаляйте: без його адреси знову під\'єднатися не вийде, а в ній ваш особистий ключ.';
// Назву кнопки знаємо лише з довідки OpenAI (Refresh); як вона підписана українською і чи є така в Claude, не перевірено — так і пишемо.
// Адресу сторінки перевірено в роботі (29.12.2026); OpenAI може її змінити, тому поруч є й словесний шлях.
const CHATGPT_PAGE = 'https://chatgpt.com/settings/plugins-settings';
const FOR_HUMAN = {
  chatgpt:
    `Сервер законодавства оновився, але ваш ChatGPT ще не взяв нового переліку його інструментів. Що зробити: відкрийте сторінку плагінів ${CHATGPT_PAGE} — ` +
    'виберіть там цей сервер і натисніть кнопку оновлення (англійською — Refresh; у вас вона може називатися інакше). Потім почніть нову розмову. ' +
    `Сторінка не відкрилася — знайдіть сервер у налаштуваннях ChatGPT, серед плагінів чи застосунків. ${ASK_ADMIN}`,
  claude:
    'Сервер законодавства оновився, але ваш Claude ще не взяв нового переліку його інструментів. Що зробити: у налаштуваннях Claude знайдіть цей сервер ' +
    'серед конекторів (Connectors) і оновіть його, якщо там є така кнопка. Потім почніть нову розмову. Кнопки немає — запитайте того, хто дав вам адресу сервера. ' +
    'Підключення не видаляйте, якщо не маєте збереженої адреси: у ній ваш особистий ключ.',
  other:
    'Сервер законодавства оновився, але ваш асистент ще не взяв нового переліку його інструментів. Що зробити: у налаштуваннях знайдіть цей сервер ' +
    `і оновіть його, якщо там є така кнопка. У ChatGPT він зазвичай на сторінці плагінів ${CHATGPT_PAGE} (кнопка оновлення, англійською — Refresh), у Claude — серед конекторів. ` +
    `Потім почніть нову розмову. ${ASK_ADMIN}`,
};

export const noticeText = (family) => `${FOR_ASSISTANT}\n${FOR_HUMAN[family]} ${FINISH_HERE}`;

// ─── Стан ──────────────────────────────────────────────────────────────────

/** Після невдалого читання пробуємо знову не частіше. */
const RETRY_MS = 60_000;

const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

/** Записи файла; кидає помилку без коду (code), якщо будова не та: частково зіпсований файл теж не доводить, хто що брав. */
function parseState(raw) {
  const keys = JSON.parse(raw)?.keys;
  const good = (k) => isObject(k) && typeof k.first === 'string' && isObject(k.seen) && Object.values(k.seen).every((r) => isObject(r) && typeof r.list === 'string');
  if (!isObject(keys) || !Object.values(keys).every(good)) throw new Error('не та будова');
  return keys;
}

/**
 * Хто який перелік узяв: { version, keys: { k1: { first, seen: { chatgpt: { list, reminded } } } } }. Лише номери ключів, відбитки й дні.
 * first — точка відліку: перелік, який сервер віддавав, коли вперше побачив цей ключ. Що асистенти брали до того, невідомо, тож про це
 * мовчимо; але якщо відтоді перелік змінився, а асистент його не брав, — у нього точно старий.
 * Окремо для кожної родини асистентів: Claude бере перелік сам, і інакше ChatGPT із тим самим ключем не отримав би нагадування ніколи.
 * Жоден метод не кидає винятку: нагадування не має ламати відповіді. Стан не читається чи не записується — мовчимо.
 */
export class ToolListNotice {
  constructor(file, { log = () => {}, now = () => Date.now() } = {}) {
    this.file = file;
    this.log = log;
    this.now = now;
    this._keys = {};
    this._inits = new Map(); // ключ → { родина: коли був initialize }; лише в пам'яті: після перезапуску — невідомо
    this._ready = false; // файл прочитано (чи його ще немає)
    this._triedAt = -Infinity;
    this._unsaved = false;
    this._failing = false;
    this._load();
  }

  /** Асистент під'єднався (initialize). */
  connected(key, clientName) {
    this._inits.set(key, { ...this._inits.get(key), [familyOf(clientName)]: this.now() });
    if (this._unsaved && this._load()) this._save();
  }

  /** Чий це запит: одна родина — певні; кілька чи жодної — ні. Питати, коли запит надійшов, а не коли відповідь готова. */
  families(key) {
    const at = this._inits.get(key) ?? {};
    const now = this.now();
    return WINDOWS_MS.map((ms) => FAMILIES.filter((f) => now - at[f] <= ms)).find((who) => who.length) ?? [];
  }

  /** Точка відліку для ключів, яких ще немає в стані: { k1: відбиток }. */
  seed(lists) {
    this._load();
    const fresh = Object.keys(lists).filter((key) => !this._keys[key]);
    for (const key of fresh) this._keys[key] = { first: lists[key], seen: {} };
    if (fresh.length) this._save();
  }

  /** Асистент отримав перелік. families — чий це був запит; невідомо — вважаємо, що кожен, хто міг. */
  taken(key, families, list) {
    this._load();
    const k = (this._keys[key] ??= { first: list, seen: {} });
    const who = (families.length ? families : FAMILIES).filter((f) => k.seen[f]?.list !== list);
    for (const f of who) k.seen[f] = { list };
    if (who.length) this._save();
  }

  /**
   * Чи нагадати зараз: null або { text, undo }. Перевірка й позначка «сьогодні вже нагадано» — один крок, тож з одночасних викликів рядок
   * дістане один. Позначку спершу записуємо: інакше після перезапуску рядок повторився б. undo() — відповідь до асистента не дійшла.
   */
  claim(key, family, list) {
    if (!this._load()) return null;
    if (!this._keys[key]) {
      this.seed({ [key]: list });
      return null;
    }
    const { first, seen } = this._keys[key];
    const before = seen[family];
    const today = todayYmd(new Date(this.now()));
    if ((before?.list ?? first) === list || before?.reminded === today) return null;
    const mark = { list: before?.list ?? first, reminded: today };
    const undo = () => {
      if (seen[family] !== mark) return; // тим часом асистент узяв перелік
      if (before) seen[family] = before;
      else delete seen[family];
      this._save();
    };
    seen[family] = mark;
    if (this._save()) return { text: noticeText(family), undo };
    undo();
    return null;
  }

  /** true — стан прочитано. Те, що сталося, доки файл не читався, новіше за записане в ньому. */
  _load() {
    if (this._ready) return true;
    if (this.now() - this._triedAt < RETRY_MS) return false;
    this._triedAt = this.now();
    let saved = {};
    try {
      saved = parseState(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code && err.code !== 'ENOENT') {
        this._fail(`не прочитано: ${err.message}; нагадувань оновити перелік інструментів поки немає`);
        return false;
      }
      if (!err.code) this.log(`${path.basename(this.file)}: файл пошкоджено (${err.message}); відлік заново — нагадування будуть після наступної зміни переліку`);
    }
    for (const [key, k] of Object.entries(saved)) this._keys[key] = { first: k.first, seen: { ...k.seen, ...this._keys[key]?.seen } };
    this._ready = true;
    this._failing = false;
    return true;
  }

  _save() {
    this._unsaved = true;
    if (!this._ready) return false; // не затираємо того, чого не прочитали
    try {
      writeFileAtomic(this.file, JSON.stringify({ version: 1, keys: this._keys }));
      this._unsaved = false;
      this._failing = false;
      return true;
    } catch (err) {
      this._fail(`не записано: ${err.message}; нагадувань оновити перелік інструментів поки немає`);
      return false;
    }
  }

  _fail(why) {
    if (!this._failing) this.log(`${path.basename(this.file)}: ${why}`);
    this._failing = true;
  }
}
