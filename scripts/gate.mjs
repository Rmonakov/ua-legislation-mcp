#!/usr/bin/env node
// Ворота: чи не стало гірше, ніж у main. Тести (npm test) і прогін обох версій коду на корпусі справ — лише з кешу, без мережі.
//
//   npm run gate                      — порівняти цю робочу копію з main
//   npm run gate -- --base v1.2.3     — порівняти з іншою версією (перед релізом — з останнім релізом)
//   npm run gate -- --full            — прогнати корпус, навіть якщо код сервера не змінився
//
// Код виходу:
//   0 — пройдено;
//   1 — гірше, ніж у main, або є нові непідтверджені «є» / «можна застосувати» (перелік — у звіті);
//   2 — не вдалося перевірити (немає конфігурації, корпусу чи кешу, кеш змінився під час прогону тощо). Це НЕ «пройдено».
//
// Конфігурація — поза git: файл ~/.ua-legislation-gate.json або шлях у змінній RADA_GATE_CONFIG. Усі шляхи — абсолютні:
//   { "cases": "…/список-справ.json",   список справ (формат — scripts/lib/offline.mjs)
//     "mainDir": "…/private/gate-main", сюди ворота самі кладуть копію коду, з яким порівнюють
//     "reportsDir": "…/private/gate-reports",
//     "minAmendments": 1181, "minReferences": 5265 }   за бажанням: менше справ у списку — код 2
//
// У stdout — лише числа, без цитат, назв і номерів справ (цей вивід іде в опис PR). Приклади — у звіті в reportsDir.
// Підтвердження нових відповідей — <reportsDir>/confirmed.json: [{ "key": …, "verdict": "правильно" | "хибно", … }];
// готові записи з ключами ворота кладуть поруч зі звітом у файл «…-nepidtverdzheni.json».

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS, compare } from './lib/gate-compare.mjs';
import { REPO, option } from './lib/offline.mjs';

const EXAMPLES = 5;
/** Від чого залежать відповіді перевірок: якщо це не змінилося, результати на корпусі ті самі. */
const CODE_PATHS = ['src', 'package.json', 'package-lock.json'];

/** Не вдалося перевірити — код 2. details — подробиці лише для файлу поза git: у них можуть бути назви справ. */
class Unverifiable extends Error {
  constructor(message, details = '') {
    super(message);
    this.details = details;
  }
}

export function loadGateConfig(env = process.env) {
  const file = env.RADA_GATE_CONFIG || path.join(os.homedir(), '.ua-legislation-gate.json');
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    throw new Unverifiable(err.code === 'ENOENT' ? `немає файлу конфігурації (${file}); приклад — на початку scripts/gate.mjs` : `не вдалося прочитати конфігурацію ${file}: ${err.message}`);
  }
  for (const k of ['cases', 'mainDir', 'reportsDir']) {
    if (typeof cfg[k] !== 'string' || !path.isAbsolute(cfg[k])) throw new Unverifiable(`у конфігурації ${file} поле «${k}» має бути абсолютним шляхом`);
  }
  return { ...cfg, file };
}

const git = (cwd, args, opts = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();

/** Коміт, з яким порівнюємо: типово — той, від якого відгалужено гілку (щоб чужі зміни в main не плуталися з нашими). */
function baseCommit(repo, ref) {
  const tries = ref ? [['rev-parse', '--verify', `${ref}^{commit}`]] : [['merge-base', 'HEAD', 'origin/main'], ['merge-base', 'HEAD', 'main']];
  for (const args of tries) {
    try {
      return git(repo, args);
    } catch {
      /* далі */
    }
  }
  throw new Unverifiable(ref ? `немає версії «${ref}» у цьому репозиторії` : 'не знайдено main у цьому репозиторії');
}

/** Копія коду сервера з коміту: <mainDir>/<коміт>/src. Робиться один раз на коміт; незавершена — переробляється. */
function extractBase(repo, sha, mainDir) {
  const dir = path.join(mainDir, sha.slice(0, 12));
  const mark = path.join(dir, '.complete');
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').trim() === sha) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const index = path.join(dir, '.index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  git(repo, ['read-tree', sha], { env });
  const files = git(repo, ['ls-files', '-z', '--', 'src', 'package.json'], { env });
  git(repo, ['checkout-index', '--force', `--prefix=${dir.replace(/\\/g, '/')}/`, '-z', '--stdin'], { env, input: files, stdio: ['pipe', 'pipe', 'pipe'] });
  fs.rmSync(index, { force: true });
  fs.writeFileSync(mark, `${sha}\n`);
  return dir;
}

/** Чи змінився код сервера проти коміту (разом із незакоміченим і новими файлами). */
function codeChanged(repo, sha) {
  if (git(repo, ['diff', '--name-only', sha, '--', ...CODE_PATHS])) return true;
  return Boolean(git(repo, ['ls-files', '--others', '--exclude-standard', '--', ...CODE_PATHS]));
}

/** Стан кешу порталу: якщо під час прогону його змінив інший процес, main і гілка могли бачити різне. */
function cacheState(dir) {
  const one = (f) => {
    try {
      const s = fs.statSync(f);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return '—';
    }
  };
  const all = (sub) => {
    try {
      const names = fs.readdirSync(path.join(dir, sub));
      return `${names.length}:${names.reduce((max, n) => Math.max(max, fs.statSync(path.join(dir, sub, n)).mtimeMs), 0)}`;
    } catch {
      return '—';
    }
  };
  return [one(path.join(dir, 'index', 'doc.txt')), all('texts'), all('cards'), all('dicts')].join(' ');
}

/** npm test у робочій копії. Ворота можна запускати і з тесту, тож позначку вкладеного запуску node --test прибираємо. */
function runTests(repo) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const npm = env.npm_execpath && /\.c?js$/.test(env.npm_execpath) ? [process.execPath, [env.npm_execpath, 'test']] : null;
  const opts = { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 28 };
  const r = npm ? spawnSync(npm[0], npm[1], opts) : spawnSync('npm test', { ...opts, shell: true });
  if (r.error) throw new Unverifiable(`не вдалося запустити npm test: ${r.error.message}`);
  const out = `${r.stdout}\n${r.stderr}`;
  const num = (word) => Number(out.match(new RegExp(`^\\S+ ${word} (\\d+)`, 'm'))?.[1] ?? NaN);
  const failed = [...out.matchAll(/^\s*(?:✖|not ok \d+ -) (.+?)(?: \([\d.]+ms\))?$/gm)].map((m) => m[1]).filter((x) => x !== 'failing tests:');
  return { ok: r.status === 0, pass: num('pass'), fail: num('fail'), failed: [...new Set(failed)] };
}

function runWorker({ script, src, cases, shard, out }) {
  return new Promise((resolve, reject) => {
    const fd = fs.openSync(out, 'w');
    const child = spawn(process.execPath, [path.join(REPO, 'scripts', script), '--json', '--src', src, '--cases', cases, '--shard', shard], { stdio: ['ignore', fd, 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) => {
      fs.closeSync(fd);
      if (code !== 0) return reject(new Unverifiable(`${script}: перевірка на корпусі зупинилася (код ${code})`, err));
      try {
        resolve(JSON.parse(fs.readFileSync(out, 'utf8')));
      } catch (e) {
        reject(new Unverifiable(`${script}: не вдалося прочитати результат`, e.message));
      }
    });
  });
}

/** Обидві версії коду на всіх справах: паралельно, по кілька процесів. */
async function runCorpus({ base, head, cases, work, jobs, shards }) {
  const tasks = [];
  for (const [side, src] of [['base', base], ['head', head]]) {
    for (let i = 1; i <= shards; i++) tasks.push({ side, kind: 'amendments', script: 'eval-amendments.mjs', src, cases, shard: `${i}/${shards}` });
    tasks.push({ side, kind: 'references', script: 'eval-references.mjs', src, cases, shard: '1/1' });
  }
  const result = { base: {}, head: {} };
  const queue = tasks.map((t, i) => ({ ...t, out: path.join(work, `${i}.json`) }));
  const next = async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const r = await runWorker(t);
      const prev = result[t.side][t.kind];
      if (prev && prev.indexDate !== r.indexDate) throw new Unverifiable('перелік документів змінився під час прогону — запустіть ще раз');
      result[t.side][t.kind] = { indexDate: r.indexDate, cases: [...(prev?.cases || []), ...r.cases] };
    }
  };
  await Promise.all(Array.from({ length: jobs }, next));
  return result;
}

// ─── Звіт ─────────────────────────────────────────────────────────────────

const SECTION = { amendments: 'Перевірка змін (check_amendments)', references: 'Перевірка посилань (check_references)' };
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

function numbersText(numbers, pad = '  ') {
  return Object.entries(numbers).flatMap(([name, rows]) => [`${SECTION[name]}: main → гілка`, ...Object.entries(rows).map(([k, [a, b]]) => `${pad}${k}: ${a} → ${b}${a === b ? '' : ` (${signed(b - a)})`}`)]);
}

const VERDICT = { 0: 'ПРОЙДЕНО', 1: 'НЕ ПРОЙДЕНО', 2: 'НЕ ВДАЛОСЯ ПЕРЕВІРИТИ (це не «пройдено»)' };

function exampleText({ id, before, after }) {
  const say = (x) => (x ? (typeof x === 'string' ? x : `${x.status || x.state}${x.element || x.ref ? ` — ${x.element || x.ref}` : ''}${x.problem ? ` (${x.problem})` : ''}`) : '—');
  const x = typeof after === 'string' ? before : after || before;
  const link = x?.nreg && x.edition ? ` https://zakon.rada.gov.ua/laws/show/${x.nreg}/ed${x.edition}` : '';
  return [`- ${id}${x?.line ? `, рядок ${x.line}` : ''}${x?.nreg ? `, акт ${x.nreg}` : ''}${link}`, ...(x?.raw || x?.mention || x?.quote ? [`  - текст: ${x.raw || x.mention || x.quote}`] : []), `  - main: ${say(before)}`, `  - гілка: ${say(after)}`];
}

const LISTS = {
  rejected: 'Визнані хибними',
  newPositives: 'Нові непідтверджені «так»',
  newErrors: 'Нові помилки в перевірці змін',
  newMissing: 'Нові «НЕМАЄ»',
  lost: 'Зниклі «так»',
  labels: 'Зникли справжні помилки',
  crashes: 'Збої, яких немає в main',
  offline: 'Бракує кешу або збій в обох версіях',
  moved: 'Той самий елемент, але інші межі тексту (для відома)',
};

function writeReport(cfg, { branch, head, dirty, base, baseRef, tests, result, corpusNote, reasons, code }) {
  fs.mkdirSync(cfg.reportsDir, { recursive: true });
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  const name = `${stamp}_${branch.replace(/[^\p{L}\d.-]+/gu, '-')}`;
  const out = [
    `# Ворота: ${VERDICT[code]}`,
    '',
    'Службовий файл: у прикладах — уривки справ. Не переносити в репозиторій, issues чи PR.',
    '',
    `- Гілка: ${branch}, коміт ${head.slice(0, 12)}${dirty ? ' + незакомічені зміни' : ''}`,
    `- Порівняно з: ${baseRef || 'main'}, коміт ${base.slice(0, 12)}`,
    `- Тести: ${tests.ok ? 'пройдено' : 'не пройдено'}${Number.isNaN(tests.ok ? tests.pass : tests.fail) ? '' : ` ${tests.ok ? tests.pass : tests.fail}`}`,
    ...(corpusNote ? [`- Корпус: ${corpusNote}`] : []),
  ];
  if (reasons.worse.length) out.push('', '## Що гірше', ...reasons.worse.map((x) => `- ${x}`));
  if (reasons.unverifiable.length) out.push('', '## Що не вдалося перевірити', ...reasons.unverifiable.map((x) => `- ${x}`));
  if (tests.failed.length) out.push('', '## Тести, що не пройшли', ...tests.failed.slice(0, 20).map((x) => `- ${x}`));
  if (result) {
    out.push('', '## Числа', '```', ...numbersText(result.numbers), '```');
    for (const [k, title] of Object.entries(LISTS)) {
      const rows = result.lists[k];
      if (!rows.length) continue;
      out.push('', `## ${title}: ${rows.length}${rows.length > EXAMPLES ? ` (перші ${EXAMPLES})` : ''}`, ...rows.slice(0, EXAMPLES).flatMap(exampleText));
    }
    if (result.lists.newPositives.length) {
      const file = `${name}-nepidtverdzheni.json`;
      const rows = result.lists.newPositives.map((x) => ({ key: x.key, verdict: '', note: '', kind: x.kind, id: x.id, before: x.before, after: x.after }));
      fs.writeFileSync(path.join(cfg.reportsDir, file), `${JSON.stringify(rows, null, 1)}\n`);
      out.push('', `Усі нові непідтверджені — ${file}. Після звірки з офіційним текстом записи з verdict «правильно» або «хибно» додають у confirmed.json.`);
    }
  }
  fs.writeFileSync(path.join(cfg.reportsDir, `${name}.md`), `${out.join('\n')}\n`);
  return `${name}.md`;
}

function readConfirmed(dir) {
  const file = path.join(dir, 'confirmed.json');
  if (!fs.existsSync(file)) return [];
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    throw new Unverifiable(`не вдалося прочитати confirmed.json: ${err.message}`);
  }
}

/** Список справ: є, не порожній, не менший за очікуваний, усі файли на місці. */
function checkList(cfg) {
  let list;
  try {
    list = JSON.parse(fs.readFileSync(cfg.cases, 'utf8'));
  } catch (err) {
    throw new Unverifiable(`не вдалося прочитати список справ: ${err.code === 'ENOENT' ? 'файлу немає' : err.message}`);
  }
  const amendments = list.amendments || [];
  const references = list.references || [];
  const need = [['minAmendments', amendments, 'змін'], ['minReferences', references, 'посилань']];
  for (const [k, xs, what] of need) if (xs.length < Math.max(1, cfg[k] || 0)) throw new Unverifiable(`у списку ${xs.length} справ для перевірки ${what}, а має бути не менше ${Math.max(1, cfg[k] || 0)}`);
  const dir = path.dirname(cfg.cases);
  const files = [...amendments.flatMap((c) => [...c.changes, ...(c.tables || [])]), ...references.map((c) => c.file)];
  const missing = files.filter((f) => !fs.existsSync(path.resolve(dir, f))).length;
  if (missing) throw new Unverifiable(`немає ${missing} файлів зі списку справ — оновіть список`);
  return { amendments, references };
}

async function gate(argv, log) {
  const repo = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const cfg = loadGateConfig();
  const list = checkList(cfg);
  const confirmed = readConfirmed(cfg.reportsDir);
  const baseRef = option(argv, '--base');
  const base = baseCommit(repo, baseRef);
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  if (Object.keys(pkg.dependencies || {}).length && !fs.existsSync(path.join(repo, 'node_modules'))) throw new Unverifiable('немає node_modules — спершу виконайте npm ci');

  const info = {
    branch: git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    head: git(repo, ['rev-parse', 'HEAD']),
    dirty: Boolean(git(repo, ['status', '--porcelain'])),
    base,
    baseRef,
  };
  log(`Ворота: ${info.branch} (${info.head.slice(0, 7)}${info.dirty ? ' + незакомічені зміни' : ''}) проти ${baseRef || 'main'} (${base.slice(0, 7)})`);
  const tests = runTests(repo);
  log(tests.ok ? `Тести: пройдено${Number.isNaN(tests.pass) ? '' : ` ${tests.pass}`}` : `Тести: НЕ пройдено ${Number.isNaN(tests.fail) ? '(npm test завершився з помилкою)' : tests.fail}`);

  let result = null;
  let corpusNote = '';
  const reasons = { worse: [], unverifiable: [] };
  if (!tests.ok) {
    reasons.worse.push('тести не пройдено');
    corpusNote = 'не запускався, бо тести не пройдено';
  } else if (!argv.includes('--full') && !codeChanged(repo, base)) {
    corpusNote = 'не запускався: код сервера (src, залежності) той самий, що в main, тож і відповіді ті самі';
  } else {
    const { loadConfig } = await import(pathToFileURL(path.join(repo, 'src', 'config.js')).href);
    const { cacheDir } = loadConfig();
    const before = cacheState(cacheDir);
    fs.mkdirSync(cfg.mainDir, { recursive: true });
    const work = fs.mkdtempSync(path.join(cfg.mainDir, 'run-'));
    const started = Date.now();
    try {
      const shards = list.amendments.length < 50 ? 1 : 3;
      const jobs = Math.max(2, Math.min(2 * shards + 2, os.availableParallelism?.() ?? os.cpus().length, Math.floor(os.freemem() / 1.2e9)));
      log(`Корпус: ${list.amendments.length} справ зі змінами, ${list.references.length} текстів із посиланнями; процесів ${jobs}…`);
      result = compare(...Object.values(await runCorpus({ base: extractBase(repo, base, cfg.mainDir), head: repo, cases: cfg.cases, work, jobs, shards })), list, confirmed, LIMITS);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    if (cacheState(cacheDir) !== before) result.unverifiable.push('кеш порталу змінився під час прогону (працював інший процес сервера) — запустіть ще раз');
    reasons.worse.push(...result.worse);
    reasons.unverifiable.push(...result.unverifiable);
    corpusNote = `${Math.round((Date.now() - started) / 1000)} с, запитів до порталу 0`;
    for (const x of numbersText(result.numbers)) log(x);
    const covered = ({ 'бракує кешу': [, off], ...rows }, all) => `${Math.round(100 - (100 * off) / all(rows))} %`;
    log(`  охоплення (решті бракує текстів у кеші): зміни ${covered(result.numbers.amendments, (r) => r.інструкцій[1])}, посилання ${covered(result.numbers.references, (r) => r.є[1] + r.НЕМАЄ[1] + r['не перевірено'][1] + result.numbers.references['бракує кешу'][1])}`);
    log(`  межі тексту елемента змінилися: ${result.lists.moved.length}; нових «НЕМАЄ»: ${result.lists.newMissing.length}; нових помилок: ${result.lists.newErrors.length}`);
  }
  log(`Корпус: ${corpusNote}`);
  const code = reasons.worse.length ? 1 : reasons.unverifiable.length ? 2 : 0;
  for (const x of reasons.worse) log(`Гірше: ${x}`);
  for (const x of reasons.unverifiable) log(`Не перевірено: ${x}`);
  const report = writeReport(cfg, { ...info, tests, result, corpusNote, reasons, code });
  log(`Звіт: gate-reports/${report} (поза git)`);
  return code;
}

/** Подробиці збою — у файл поза git: stdout іде в PR, а в тексті помилки може бути назва справи. */
function saveDetails(text) {
  try {
    const { reportsDir } = loadGateConfig();
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(path.join(reportsDir, 'last-error.log'), `${new Date().toISOString()}\n${text}\n`);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  let code;
  try {
    code = await gate(process.argv.slice(2), (s) => console.log(s));
  } catch (err) {
    // Будь-яка несподівана помилка самих воріт — теж «не вдалося перевірити», а не «пройдено».
    const known = err instanceof Unverifiable;
    const home = os.homedir();
    console.log(`Не перевірено: ${known ? err.message.split(home).join('~') : 'несподівана помилка воріт'}`);
    const details = known ? err.details : err?.stack || String(err);
    if (details) console.log(saveDetails(details) ? 'Подробиці: gate-reports/last-error.log (поза git)' : 'Подробиці не збережено: немає конфігурації.');
    code = 2;
  }
  console.log(`Підсумок: ${VERDICT[code]}, код ${code}`);
  process.exitCode = code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
