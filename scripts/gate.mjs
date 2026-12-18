#!/usr/bin/env node
// Ворота: чи не стало гірше, ніж у main. Тести (npm test) і прогін обох версій коду на корпусі справ — лише з кешу, без мережі
// (зі знімка кешу на час прогону: інший процес сервера, що дописує кеш, на результат не впливає):
// перевірка змін, перевірка посилань, наслідки змін (на справах, де їх може бути) і пошук актів (на наборі запитів).
//
//   npm run gate                      — порівняти цю робочу копію з main
//   npm run gate -- --base v1.2.3     — порівняти з іншою версією (перед релізом — з останнім релізом)
//   npm run gate -- --full            — прогнати корпус, навіть якщо код сервера не змінився
//   npm run gate -- --jobs 3          — не більше 3 процесів (1–8): легше для комп'ютера, але довше
//
// Код виходу:
//   0 — пройдено;
//   1 — гірше, ніж у main, або є нові непідтверджені відповіді: «є», «можна застосувати», помилки, «НЕМАЄ», знайдені й зниклі
//       посилання в наслідках змін (перелік — у звіті);
//   2 — не вдалося перевірити (немає конфігурації, корпусу чи кешу, код однієї з версій писав у знімок кешу тощо). Це НЕ «пройдено».
//
// Конфігурація — поза git: файл ~/.ua-legislation-gate.json або шлях у змінній RADA_GATE_CONFIG. Усі шляхи — абсолютні:
//   { "cases": "…/список-справ.json",   список справ (формат — scripts/lib/offline.mjs)
//     "mainDir": "…/private/gate-main", сюди ворота самі кладуть копію коду, з яким порівнюють
//     "reportsDir": "…/private/gate-reports",
//     "nightDir": "…/private/night-reports",   звіти нічної зміни (scripts/night.mjs); воротам не потрібне
//     "nightMaxTasks": 1,               задач за ніч, якщо менше, ніж у scripts/night.mjs; воротам не потрібне
//     "leakPatterns": "…/leak-patterns.txt",   шаблони службових відомостей (.claude/hooks/guard.mjs); воротам не потрібне
//     "minAmendments": <число>, "minReferences": <число>,   скільки справ має бути в списку; менше — код 2 (розміри корпусу публічно не наводимо)
//     "minHits": 300, "minFound": 150 } скільки посилань у наслідках змін і потрібних актів у пошуку щонайменше має знайти main;
//                                       необов'язкові (типові — LIMITS у scripts/lib/gate-compare.mjs), менші — лише для тестів
//
// У stdout — лише зміни відносно main і відсотки, без розмірів корпусу прикладів (кількості справ, проєктів, текстів), цитат, назв і номерів справ:
// цей вивід іде в опис PR. Абсолютні числа й приклади — у звіті в reportsDir.
// Підтвердження нових відповідей — <reportsDir>/confirmed.json: [{ "key": …, "verdict": "правильно" | "хибно", … }];
// готові записи з ключами ворота кладуть поруч зі звітом у файл «…-nepidtverdzheni.json».

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS, compare, effectsCases } from './lib/gate-compare.mjs';
import { REPO } from './lib/offline.mjs';
import { LINKED_ACTS } from './eval-effects.mjs';
import { note } from './lib/factory-log.mjs';

const EXAMPLES = 5;
/** Від чого залежать відповіді перевірок: якщо це не змінилося, результати на корпусі ті самі. */
const CODE_PATHS = ['src', 'package.json', 'package-lock.json'];
/** Самі ворота і читання файлів справ: якщо гілка їх змінює, вона судить себе за новими правилами — про це треба сказати. */
const GATE_PATHS = ['scripts/gate.mjs', 'scripts/lib', 'scripts/eval-amendments.mjs', 'scripts/eval-references.mjs', 'scripts/eval-effects.mjs', 'scripts/eval-search.mjs', 'src/docx.js', 'src/rtf.js'];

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
    throw new Unverifiable(err.code === 'ENOENT' ? 'немає файлу конфігурації (~/.ua-legislation-gate.json або RADA_GATE_CONFIG); приклад — на початку scripts/gate.mjs' : 'не вдалося прочитати файл конфігурації', `${file}: ${err.message}`);
  }
  for (const k of ['cases', 'mainDir', 'reportsDir']) {
    if (typeof cfg[k] !== 'string' || !path.isAbsolute(cfg[k])) throw new Unverifiable(`у конфігурації поле «${k}» має бути абсолютним шляхом`);
  }
  for (const k of ['minAmendments', 'minReferences']) {
    if (!Number.isInteger(cfg[k]) || cfg[k] < 1) throw new Unverifiable(`у конфігурації поле «${k}» має бути числом, не меншим за 1`);
  }
  for (const k of ['minHits', 'minFound']) {
    if (cfg[k] !== undefined && (!Number.isInteger(cfg[k]) || cfg[k] < 1)) throw new Unverifiable(`у конфігурації поле «${k}» має бути числом, не меншим за 1`);
  }
  return cfg;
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

/** Чи відрізняються ці файли від коміту (разом із незакоміченим і новими файлами). */
function changedSince(repo, sha, paths) {
  if (git(repo, ['diff', '--name-only', sha, '--', ...paths])) return true;
  return Boolean(git(repo, ['ls-files', '--others', '--exclude-standard', '--', ...paths]));
}

/** Стан коду гілки: процеси читають його впродовж кількох хвилин, тож правка посеред прогону змішала б дві версії. */
function codeState(repo) {
  const paths = [...CODE_PATHS, ...GATE_PATHS];
  const files = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths]).split('\0').filter(Boolean);
  const stat = (f) => {
    try {
      const s = fs.statSync(path.join(repo, f));
      return `${f}:${s.size}:${s.mtimeMs}`;
    } catch {
      return `${f}:—`;
    }
  };
  return [git(repo, ['rev-parse', 'HEAD']), ...[...new Set(files)].sort().map(stat)].join('\n');
}

/** Звіти й проміжні результати містять уривки справ: якщо тека в репозиторії, вона має бути в .gitignore. */
export function checkPrivateDir(name, dir) {
  fs.mkdirSync(dir, { recursive: true });
  try {
    git(dir, ['rev-parse', '--show-toplevel']);
  } catch {
    return; // не в репозиторії
  }
  try {
    git(dir, ['check-ignore', '-q', path.join(dir, 'report.md')]);
  } catch {
    throw new Unverifiable(`тека «${name}» з конфігурації лежить у репозиторії, але не в .gitignore: уривки справ могли б потрапити в git`);
  }
}

/**
 * Прибрати тимчасову теку прогону. На Windows її може на мить тримати інша програма (антивірус, індексація): кілька спроб, а не вийшло —
 * лишити наступному прогонові. Результат перевірки від прибирання не залежить.
 */
function removeRun(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

/** Проміжні результати перерваних прогонів (старші за добу — щоб не зачепити прогін, який іде зараз). */
function removeStaleRuns(dir, log) {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (n.startsWith('run-') && Date.now() - fs.statSync(p).mtimeMs > 86_400_000 && !removeRun(p)) log('Увага: залишок давнього прогону воріт (уривки справ, поза git) не вдалося прибрати — його тримає інша програма');
  }
}

function parseArgs(argv) {
  const out = { base: null, full: false, jobs: 8 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--full') out.full = true;
    else if (argv[i] === '--base' && argv[i + 1] && !argv[i + 1].startsWith('-')) out.base = argv[++i];
    else if (argv[i] === '--jobs' && /^[1-8]$/.test(argv[i + 1] || '')) out.jobs = Number(argv[++i]);
    else throw new Unverifiable(`незрозумілий параметр «${argv[i]}»: є лише --base <версія>, --full і --jobs <1–8>`);
  }
  return out;
}

/**
 * Знімок кешу порталу на час прогону: обидві версії коду читають той самий незмінний набір, хоч би що тим часом дописував у кеш
 * інший процес сервера. Сервер пише в кеш лише через тимчасовий файл і перейменування (writeFileAtomic у src/rada-client.js), тож
 * жорстке посилання зберігає ту версію файла, яку ми застали: заміна в кеші створює новий файл, а не переписує цей. Посилання
 * зробити не вдалося (інший диск, файлова система без них) — копія. Кешу немає — порожній знімок: тоді ворота скажуть, що бракує кешу.
 * Код гілки й раніше міг дістати справжній кеш, тож посилання нового ризику не додають: переписаний на місці файл знімка змінився б і
 * там, але ворота це помічають (cacheState) і кажуть перевірити справжній кеш.
 */
export function snapshotCache(from, to) {
  const out = { linked: 0, copied: 0 };
  const walk = (rel) => {
    fs.mkdirSync(path.join(to, rel), { recursive: true });
    for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      if (e.name.endsWith('.tmp') || e.name.startsWith('.write-test-')) continue; // недописаний файл чи проба запису
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        const [a, b] = [path.join(from, r), path.join(to, r)];
        try {
          fs.linkSync(a, b);
          out.linked++;
        } catch (err) {
          if (err.code === 'ENOENT') continue; // файл саме прибрали
          try {
            fs.copyFileSync(a, b);
            out.copied++;
          } catch (e) {
            if (e.code !== 'ENOENT') throw e; // прибрали, поки копіювали
          }
        }
      }
    }
  };
  if (fs.existsSync(from)) walk('');
  else fs.mkdirSync(to, { recursive: true });
  return out;
}

/** Чи лежить файл у теці (на Windows регістр літер у шляхах не важить). */
const within = (file, dir) => typeof file === 'string' && path.resolve(file).toLowerCase().startsWith(`${path.resolve(dir).toLowerCase()}${path.sep}`);

/** Стан кешу порталу: якщо під час прогону його змінив код однієї з версій, main і гілка могли бачити різне. */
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
  return [one(path.join(dir, 'index', 'doc.txt')), one(path.join(dir, 'index', 'links.csv')), all('texts'), all('cards'), all('dicts')].join(' ');
}

/** npm test у робочій копії. Ворота можна запускати і з тесту, тож позначку вкладеного запуску node --test прибираємо. */
function runTests(repo) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const npm = env.npm_execpath && /\.c?js$/.test(env.npm_execpath) ? [process.execPath, [env.npm_execpath, 'test']] : null;
  const opts = { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 28 };
  const r = npm ? spawnSync(npm[0], npm[1], opts) : spawnSync('npm test', { ...opts, shell: true });
  if (r.error) throw new Unverifiable('не вдалося запустити npm test', r.error.message);
  const out = `${r.stdout}\n${r.stderr}`;
  const num = (word) => Number(out.match(new RegExp(`^\\S+ ${word} (\\d+)`, 'm'))?.[1] ?? NaN);
  const failed = [...out.matchAll(/^\s*(?:✖|not ok \d+ -) (.+?)(?: \([\d.]+ms\))?$/gm)].map((m) => m[1]).filter((x) => x !== 'failing tests:');
  return { ok: r.status === 0, pass: num('pass'), fail: num('fail'), failed: [...new Set(failed)] };
}

function runWorker({ script, src, args, out, cacheDir }) {
  return new Promise((resolve, reject) => {
    const fd = fs.openSync(out, 'w');
    const child = spawn(process.execPath, [path.join(REPO, 'scripts', script), '--json', '--src', src, ...args], {
      stdio: ['ignore', fd, 'pipe'],
      // Клієнт і так працює лише з кешу; неробоча адреса — запобіжник на випадок, якщо код гілки обійде його.
      env: { ...process.env, RADA_BASE_URL: 'http://127.0.0.1:9', RADA_CACHE_DIR: cacheDir },
    });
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

/**
 * Обидві версії коду на всіх справах: паралельно, по кілька процесів. Наслідки змін — щойно завершилася перевірка змін: вона
 * показує, у яких справах є що виключати, перенумеровувати чи викладати наново.
 */
async function runCorpus({ base, head, list, cases, work, cacheDir, jobs, shards, onProgress = () => {} }) {
  const sides = [['base', base], ['head', head]];
  const sharded = (kind, file) => sides.flatMap(([side, src]) => Array.from({ length: shards }, (_, i) => ({ side, kind, script: `eval-${kind}.mjs`, src, args: ['--cases', file, '--shard', `${i + 1}/${shards}`] })));
  const result = { base: {}, head: {} };
  const first = sharded('amendments', cases);
  const queue = [
    ...first,
    ...sides.map(([side, src]) => ({ side, kind: 'references', script: 'eval-references.mjs', src, args: ['--cases', cases] })),
    ...sides.map(([side, src]) => ({ side, kind: 'search', script: 'eval-search.mjs', src, args: ['--queries', base] })),
  ];
  const total = queue.length + 2 * shards; // і наслідки змін, які додадуться згодом
  let done = 0;
  let chosen = [];
  const addEffects = () => {
    chosen = effectsCases(list, result.base, result.head);
    const abs = (f) => path.resolve(path.dirname(cases), f);
    const file = path.join(work, 'effects.json');
    fs.writeFileSync(file, JSON.stringify({ amendments: chosen.map((c) => ({ id: c.id, date: c.date, changes: c.changes.map(abs) })) }));
    queue.unshift(...sharded('effects', file)); // довші — першими
  };

  let failure = null;
  let left = first.length;
  let release;
  const effectsReady = new Promise((r) => (release = r));
  let n = 0;
  const next = async () => {
    for (;;) {
      if (!queue.length) await effectsReady;
      const t = queue.shift();
      if (!t || failure) return;
      const r = await runWorker({ ...t, cacheDir, out: path.join(work, `${n++}.json`) });
      onProgress(++done, total);
      const prev = result[t.side][t.kind];
      // Код версії, який не зважає на RADA_CACHE_DIR, читав би справжній кеш, а не знімок: тоді main і гілка бачили б різне.
      if (!within(r.indexFile, cacheDir)) throw new Unverifiable('код однієї з версій читав не знімок кешу порталу, а іншу теку — потрібен погляд людини');
      if (prev && (prev.indexDate !== r.indexDate || prev.linksDate !== r.linksDate)) throw new Unverifiable('перелік документів або набір зв\'язків різний у процесах прогону: у знімок писав код однієї з версій — потрібен погляд людини');
      result[t.side][t.kind] = { ...r, cases: [...(prev?.cases || []), ...r.cases] };
      if (t.kind === 'amendments' && --left === 0) {
        addEffects();
        release();
      }
    }
  };
  const stop = (err) => {
    failure ||= err;
    release();
  };
  // Чекаємо на всі процеси навіть після збою: інакше робочу теку видалили б, поки вони в неї пишуть.
  await Promise.all(Array.from({ length: jobs }, () => next().catch(stop)));
  if (failure) throw failure;
  return { ...result, list: { ...list, effects: chosen } };
}

// ─── Звіт ─────────────────────────────────────────────────────────────────

const SECTION = { amendments: 'Перевірка змін (check_amendments)', references: 'Перевірка посилань (check_references)', effects: 'Наслідки змін (check_amendment_effects)', search: 'Пошук (search_acts)' };
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

/**
 * Числа для stdout і опису PR: розмірів корпусу прикладів публічно не наводимо (рішення власника 17.12.2026), тож лише «як у main» або зміна.
 * Відсотка поруч зі зміною немає: разом вони видали б розмір. Абсолютні числа — numbersText, у звіті поза git.
 */
export function publicNumbersText(numbers, pad = '  ') {
  return Object.entries(numbers).flatMap(([name, rows]) => {
    const changed = Object.entries(rows).filter(([, [a, b]]) => a !== b);
    return changed.length ? [`${SECTION[name]}: зміни відносно main`, ...changed.map(([k, [a, b]]) => `${pad}${k}: ${signed(b - a)}`)] : [`${SECTION[name]}: усі числа як у main`];
  });
}

function numbersText(numbers, pad = '  ') {
  return Object.entries(numbers).flatMap(([name, rows]) => [`${SECTION[name]}: main → гілка`, ...Object.entries(rows).map(([k, [a, b]]) => `${pad}${k}: ${a} → ${b}${a === b ? '' : ` (${signed(b - a)})`}`)]);
}

const VERDICT = { 0: 'ПРОЙДЕНО', 1: 'НЕ ПРОЙДЕНО', 2: 'НЕ ВДАЛОСЯ ПЕРЕВІРИТИ (це не «пройдено»)' };

const KIND = { delete: 'виключається', renumber: 'перенумеровується', restate: 'нова редакція' };
/** Відповіді з наслідків змін і пошуку — своїми словами; решта — статус, елемент, зауваження. */
function sayEffect(x) {
  if (x.place) return `потрібний акт (${x.want}) — ${x.place}${x.pos >= 0 ? ` (місце ${x.pos + 1})` : ''}; першим показано ${x.first || 'нічого'}`;
  const target = `${x.element} (${KIND[x.kind] || ''}${x.newLabel ? `, стає: ${x.newLabel}` : ''})`;
  if (x.source) return `є посилання на ${target}: акт ${x.source}${x.where ? `, ${x.where}` : ''}`;
  return `${target}: ${x.hits ? `посилань ${x.hits}` : x.none ? 'посилань немає, переглянуто все' : 'посилань не знайдено, переглянуто не все'}`;
}

function exampleText({ id, before, after }) {
  const say = (x) => (x ? (typeof x === 'string' ? x : x.place || x.kind ? sayEffect(x) : `${x.status || x.state}${x.element || x.ref ? ` — ${x.element || x.ref}` : ''}${x.problem ? ` (${x.problem})` : ''}${x.notes ? ` ${x.nreg}${x.notes.length ? `: ${x.notes.join('; ')}` : ', зауважень немає'}` : ''}${x.hash ? ` [текст ${x.hash}${x.result ? `, після зміни ${x.result}` : ''}]` : ''}`) : '—');
  const x = typeof after === 'string' ? before : after || before;
  const link = x?.nreg && x.edition ? ` https://zakon.rada.gov.ua/laws/show/${x.source || x.nreg}/ed${x.edition}` : '';
  return [`- ${id}${x?.line ? `, рядок ${x.line}` : ''}${x?.nreg ? `, акт ${x.nreg}` : ''}${link}`, ...(x?.raw || x?.mention || x?.quote ? [`  - текст: ${x.raw || x.mention || x.quote}`] : []), `  - main: ${say(before)}`, `  - гілка: ${say(after)}`];
}

const LISTS = {
  rejected: 'Визнані хибними',
  newPositives: 'Нові непідтверджені «так»',
  newErrors: 'Нові помилки в перевірці змін',
  newMissing: 'Нові «НЕМАЄ»',
  softErrors: 'Помилки, про які гілка більше не каже',
  softMissing: '«НЕМАЄ», про які гілка більше не каже',
  lost: 'Зниклі «так»',
  labels: 'Зникли справжні помилки',
  warnings: 'Зникли застереження при «так»',
  acts: 'Інша відповідь про акт',
  quotes: 'Інша відповідь про цитату',
  goneHits: 'Наслідки змін: зниклі посилання',
  newHits: 'Наслідки змін: нові посилання',
  newNone: 'Наслідки змін: нові «посилань немає»',
  silent: 'Наслідки змін: елементи, про які гілка нічого не каже',
  unnamed: 'Наслідки змін: неперевірені зміни, яких більше не названо',
  fewerActs: "Наслідки змін: пов'язані акти, яких гілка не переглядає",
  lower: 'Пошук: потрібний акт нижче, ніж у main',
  crashes: 'Збої, яких немає в main',
  offline: 'Бракує кешу або збій у main',
};

function writeReport(cfg, { branch, head, dirty, base, baseRef, warnings, tests, result, corpusNote, reasons, code }) {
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
    ...warnings.map((x) => `- Увага: ${x}`),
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
    const toConfirm = ['newPositives', 'newErrors', 'newMissing', 'goneHits', 'newHits', 'newNone', 'silent', 'lower'].flatMap((k) => result.lists[k]);
    if (toConfirm.length) {
      const file = `${name}-nepidtverdzheni.json`;
      const rows = toConfirm.map((x) => ({ key: x.key, verdict: '', note: '', kind: x.kind, id: x.id, before: x.before, after: x.after }));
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
    throw new Unverifiable('не вдалося прочитати confirmed.json: файл пошкоджено', err.message);
  }
}

/** Список справ: є, не порожній, не менший за очікуваний, усі файли на місці. */
function checkList(cfg) {
  let list;
  try {
    list = JSON.parse(fs.readFileSync(cfg.cases, 'utf8'));
  } catch (err) {
    throw new Unverifiable(`не вдалося прочитати список справ${err.code === 'ENOENT' ? ': файлу немає' : ''}`, err.message);
  }
  const amendments = list.amendments || [];
  const references = list.references || [];
  const need = [['minAmendments', amendments, 'змін'], ['minReferences', references, 'посилань']];
  for (const [k, xs, what] of need) if (xs.length < cfg[k]) throw new Unverifiable(`у списку справ для перевірки ${what} менше, ніж задає поле «${k}» конфігурації`, `у списку ${xs.length}, а має бути не менше ${cfg[k]}`);
  const dir = path.dirname(cfg.cases);
  const files = [...amendments.flatMap((c) => [...c.changes, ...(c.tables || [])]), ...references.map((c) => c.file)];
  const missing = files.filter((f) => !fs.existsSync(path.resolve(dir, f))).length;
  if (missing) throw new Unverifiable(`немає ${missing === files.length ? 'жодного файла' : 'частини файлів'} зі списку справ — оновіть список`, `бракує ${missing} з ${files.length}`);
  return { amendments, references };
}

/** Сторінка «Заводик»: початок, поступ і кінець прогону. На результат воріт не впливає. */
const RUN_ID = `gate-${process.pid}-${Date.now()}`;
const trace = (event) => note({ id: RUN_ID, ...event });

async function gate(argv, log) {
  const { base: baseRef, full, jobs: maxJobs } = parseArgs(argv);
  const repo = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  const cfg = loadGateConfig();
  for (const k of ['reportsDir', 'mainDir']) checkPrivateDir(k, cfg[k]);
  removeStaleRuns(cfg.mainDir, log);
  const list = checkList(cfg);
  const confirmed = readConfirmed(cfg.reportsDir);
  const base = baseCommit(repo, baseRef);
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  if (Object.keys(pkg.dependencies || {}).length && !fs.existsSync(path.join(repo, 'node_modules'))) throw new Unverifiable('немає node_modules — спершу виконайте npm ci');

  const info = {
    branch: git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    head: git(repo, ['rev-parse', 'HEAD']),
    dirty: Boolean(git(repo, ['status', '--porcelain'])),
    base,
    baseRef,
    warnings: [],
  };
  const state = codeState(repo);
  if (changedSince(repo, base, GATE_PATHS)) info.warnings.push('гілка змінює самі ворота — правила перевірки не ті, що в main; потрібен погляд людини');
  if (JSON.parse(git(repo, ['show', `${base}:package.json`])).scripts?.test !== pkg.scripts?.test) info.warnings.push('гілка змінює команду npm test');
  const removed = git(repo, ['diff', '--numstat', base, '--', 'test']).split('\n').reduce((s, l) => s + (Number(l.split('\t')[1]) || 0), 0);
  if (removed) info.warnings.push(`у тестах вилучено чи змінено рядків: ${removed}`);
  log(`Ворота: ${info.branch} (${info.head.slice(0, 7)}${info.dirty ? ' + незакомічені зміни' : ''}) проти ${baseRef || 'main'} (${base.slice(0, 7)})`);
  for (const x of info.warnings) log(`Увага: ${x}`);
  trace({ kind: 'gate-start', branch: info.branch });
  trace({ kind: 'gate-progress', phase: 'tests' });
  const tests = runTests(repo);
  log(tests.ok ? `Тести: пройдено${Number.isNaN(tests.pass) ? '' : ` ${tests.pass}`}` : `Тести: НЕ пройдено ${Number.isNaN(tests.fail) ? '(npm test завершився з помилкою)' : tests.fail}`);

  let result = null;
  let corpusNote = '';
  const reasons = { worse: [], unverifiable: [] };
  if (!tests.ok) {
    reasons.worse.push('тести не пройдено');
    corpusNote = 'не запускався, бо тести не пройдено';
  } else if (!full && !changedSince(repo, base, CODE_PATHS)) {
    corpusNote = 'не запускався: код сервера (src, залежності) той самий, що в main, тож і відповіді ті самі';
  } else {
    const { loadConfig } = await import(pathToFileURL(path.join(repo, 'src', 'config.js')).href);
    const { cacheDir: liveCache } = loadConfig();
    const work = fs.mkdtempSync(path.join(cfg.mainDir, 'run-'));
    const cacheDir = path.join(work, 'cache');
    const started = Date.now();
    let cacheChanged = false;
    trace({ kind: 'gate-progress', phase: 'corpus' });
    try {
      let snap;
      try {
        snap = snapshotCache(liveCache, cacheDir);
      } catch (err) {
        throw new Unverifiable('не вдалося зробити знімок кешу порталу для прогону', err?.stack || String(err));
      }
      const before = cacheState(cacheDir);
      log(`Кеш порталу: знімок на час прогону, файлів ${snap.linked + snap.copied}${snap.copied ? `, з них скопійовано ${snap.copied}` : ''}`);
      const shards = list.amendments.length < 50 ? 1 : 3;
      const jobs = Math.max(Math.min(2, maxJobs), Math.min(maxJobs, 2 * shards + 2, os.availableParallelism?.() ?? os.cpus().length, Math.floor(os.freemem() / 1.2e9)));
      log(`Корпус прикладів: обидві версії коду, процесів ${jobs}…`);
      const mainCopy = extractBase(repo, base, cfg.mainDir);
      // Найдовша частина прогону триває кілька хвилин: щохвилинний слід показує, що ворота живі.
      let progress = {};
      const beat = setInterval(() => trace({ kind: 'gate-progress', phase: 'corpus', ...progress }), 60000);
      beat.unref(); // слід — не причина тримати процес
      const run = await runCorpus({ base: mainCopy, head: repo, list, cases: cfg.cases, work, cacheDir, jobs, shards, onProgress: (done, total) => trace({ kind: 'gate-progress', phase: 'corpus', ...(progress = { done, total }) }) }).finally(() => clearInterval(beat));
      const limits = { ...LIMITS, effects: { ...LIMITS.effects, minHits: cfg.minHits ?? LIMITS.effects.minHits }, search: { ...LIMITS.search, minFound: cfg.minFound ?? LIMITS.search.minFound } };
      cacheChanged = cacheState(cacheDir) !== before;
      result = compare(run.base, run.head, run.list, confirmed, limits);
    } finally {
      if (!removeRun(work)) log('  тимчасову теку воріт не вдалося прибрати — це зробить наступний прогін, коли їй мине доба');
    }
    if (cacheChanged) result.unverifiable.push('кеш порталу змінився під час прогону: у знімок писав код однієї з версій — повторний запуск не допоможе, потрібен погляд людини; переписаний на місці файл змінився й у справжньому кеші, перевірте його');
    if (codeState(repo) !== state) result.unverifiable.push('код змінився під час прогону — запустіть ще раз, коли правки завершено');
    reasons.worse.push(...result.worse);
    reasons.unverifiable.push(...result.unverifiable);
    corpusNote = `${Math.round((Date.now() - started) / 1000)} с, лише зі знімка кешу, без мережі`;
    for (const x of publicNumbersText(result.numbers)) log(x);
    const covered = (rows, all) => `${Math.round(100 - (100 * rows['бракує кешу'][1]) / (rows[all][1] || 1))} %`;
    const { effects } = result.numbers;
    const reviewed = effects["пов'язаних актів переглянуто"][1];
    log(`  охоплення (решті бракує текстів у кеші): зміни ${covered(result.numbers.amendments, 'інструкцій')}, посилання ${covered(result.numbers.references, 'статей і пунктів')}, пов'язані акти в наслідках змін ${Math.round((100 * reviewed) / (reviewed + effects['бракує кешу'][1] || 1))} %`);
    log(`  наслідки змін перевірено частково: на всіх справах, де розпізнано виключення, перенумерацію чи нову редакцію, але пов'язаних актів — до ${LINKED_ACTS} на змінюваний акт (людині сервер переглядає більше); пошук — на наборі запитів`);
    const n = (k) => result.lists[k].length;
    if (confirmed.length) log(`  записів у confirmed.json (відповіді, підтверджені людиною): ${confirmed.length}`);
    if (n('warnings')) log(`  зникли застереження при «так»: ${n('warnings')}`);
    log(`  наслідки змін: нових посилань ${n('newHits')}, зникло ${n('goneHits')}; нових «посилань немає» ${n('newNone')}; більше не названо неперевіреними ${n('unnamed')}; пошук: потрібний акт нижче в ${n('lower')} запитах`);
    log(`  нових помилок ${n('newErrors')}, зникло ${n('softErrors')}; нових «НЕМАЄ» ${n('newMissing')}, зникло ${n('softMissing')}; зникло «так» ${n('lost')}; інша відповідь про акт ${n('acts')}, про цитату ${n('quotes')}`);
  }
  log(`Корпус: ${corpusNote}`);
  const code = reasons.worse.length ? 1 : reasons.unverifiable.length ? 2 : 0;
  for (const x of reasons.worse) log(`Гірше: ${x}`);
  for (const x of reasons.unverifiable) log(`Не перевірено: ${x}`);
  const report = writeReport(cfg, { ...info, tests, result, corpusNote, reasons, code });
  // Для запобіжника (.claude/hooks/guard.mjs): уночі на GitHub іде лише коміт, який пройшов ворота.
  fs.appendFileSync(path.join(cfg.reportsDir, 'results.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), head: info.head, dirty: info.dirty, base, baseRef: baseRef || null, code })}\n`);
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
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); // за цим комп'ютером працює людина; дочірні процеси успадковують
  } catch { /* не критично */ }
  try {
    code = await gate(process.argv.slice(2), (s) => console.log(s));
  } catch (err) {
    // Будь-яка несподівана помилка самих воріт — теж «не вдалося перевірити», а не «пройдено».
    const known = err instanceof Unverifiable;
    console.log(`Не перевірено: ${known ? err.message : 'несподівана помилка воріт'}`);
    const details = known ? err.details : err?.stack || String(err);
    if (details) console.log(saveDetails(details) ? 'Подробиці: gate-reports/last-error.log (поза git)' : 'Подробиці не збережено: немає конфігурації.');
    code = 2;
  }
  trace({ kind: 'gate-end', code });
  console.log(`Підсумок: ${VERDICT[code]}, код ${code}`);
  process.exitCode = code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
