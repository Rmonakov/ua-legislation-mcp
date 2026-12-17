// Запобіжник Claude Code (PreToolUse): зупиняє команди, які порушили б правила CLAUDE.md, ще до виконання.
// Підключення — .claude/settings.json. Код виходу: 0 — можна, 2 — заборонено (причина — у stderr, її бачить Claude).
//
// Правила — таблиця RULES унизу: when — завжди чи лише під час нічної зміни, agents — лише для названих ролей.
// Нічна зміна триває, доки в робочій копії є private/night/active (створює `night.mjs pick`, прибирає `night.mjs report`; діє до 12 год).
//
// Це захист від помилок, а не від зловмисника: команд усередині скриптів хук не бачить.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// ─── Розбір команди ───────────────────────────────────────────────────────────────────────────────────────────────────────

const SPACE = /[ \t\r]/;
/** Місце в тексті, якого з команди не видно: $(cat файл), підстановка в heredoc без лапок. */
const UNSEEN = '\u0000';
const seen = (x) => (x.words[0] === 'cat' && x.words.length === 1 && x.heredoc && !x.heredoc.includes(UNSEEN)) || ['echo', 'printf', 'date'].includes(x.words[0])
  || /^git (rev-parse|branch --show-current)\b/.test(x.words.join(' '));
const EXPANDS = /\$\(|`|\$\{?[A-Za-z_]/;

/**
 * Розбиває рядок команди (Bash або PowerShell) на прості команди, зокрема вкладені $(…), (…) і { … }.
 * Текст у лапках лишається частиною слова, тож «git commit -m "curl …"» — це git, а не curl.
 */
export function parseCommand(src, shell = 'bash') {
  const ps = shell === 'powershell';
  const out = [];
  let i = 0;
  let pipeline = 0;

  function list(until) {
    let seg;
    let word = null;
    let redirect = false;
    const pending = [];
    const fresh = () => { seg = { words: [], quoted: [], out: [], heredoc: '', pipeline, shell }; };
    const add = (s, q = false) => { word ??= { s: '', q: false }; word.s += s; word.q ||= q; };
    const endWord = () => {
      if (!word) return;
      if (redirect) seg.out.push(word.s);
      else { seg.words.push(word.s); seg.quoted.push(word.q); }
      redirect = false;
      word = null;
    };
    const endSeg = (samePipe = false) => {
      endWord();
      if (seg.words.length || seg.heredoc || seg.out.length) out.push(seg);
      if (!samePipe) pipeline += 1;
      fresh();
    };
    const nested = (close) => { // вміст $(…): окремі команди, а сам текст — ще й частина слова
      const from = i;
      const keep = pipeline;
      const first = out.length;
      pipeline += 1;
      list(close);
      pipeline += 1;
      seg.pipeline = keep;
      add(src.slice(from, i - 1) + (out.slice(first).every(seen) ? '' : UNSEEN), true);
    };
    fresh();

    while (i < src.length) {
      const c = src[i];
      const two = src.slice(i, i + 2);
      if (until && c === until && !(until === '}' && !ps && word)) { i += 1; endSeg(); return; }
      if (ps && (two === "@'" || two === '@"') && /^@['"][ \t]*\r?\n/.test(src.slice(i, i + 80))) {
        const end = src.indexOf(`\n${two[1]}@`, i);
        const body = src.slice(i + 2, end < 0 ? src.length : end);
        add(body + (two[1] === '"' && EXPANDS.test(body.replace(/`[`"$]/g, '')) ? UNSEEN : ''), true);
        i = end < 0 ? src.length : end + 3;
      } else if (c === "'") {
        let end = src.indexOf("'", i + 1);
        while (ps && end > 0 && src[end + 1] === "'") end = src.indexOf("'", end + 2);
        if (end < 0) end = src.length;
        add(src.slice(i + 1, end), true);
        i = end + 1;
      } else if (c === '"') {
        i += 1;
        add('', true);
        while (i < src.length && src[i] !== '"') {
          if (!ps && src[i] === '\\' && /["\\$`\n]/.test(src[i + 1] || '')) { add(src[i + 1] === '\n' ? '' : src[i + 1]); i += 2; }
          else if (ps && src[i] === '`') { add(src[i + 1] || ''); i += 2; }
          else if (src.startsWith('$(', i)) { i += 2; nested(')'); }
          else if (!ps && src[i] === '`') { i += 1; nested('`'); }
          else { add(src[i]); i += 1; }
        }
        i += 1;
      } else if (!ps && c === '\\') {
        const n = src[i + 1] || '';
        if (n === '\n' || src.slice(i + 1, i + 3) === '\r\n') i += n === '\n' ? 2 : 3;
        else if (/[\s'"\\$`;&|<>(){}*?#!]/.test(n)) { add(n); i += 2; }
        else { add('\\'); i += 1; } // шлях Windows без лапок
      } else if (ps && c === '`') {
        if (/^`\r?\n/.test(src.slice(i, i + 3))) i = src.indexOf('\n', i) + 1;
        else { add(src[i + 1] || ''); i += 2; }
      } else if (two === '$(') {
        i += 2;
        nested(')');
      } else if (!ps && c === '`') {
        i += 1;
        nested('`');
      } else if (c === '#' && !word) {
        const end = src.indexOf('\n', i);
        i = end < 0 ? src.length : end;
      } else if (!ps && two === '<<' && src[i + 2] !== '<') {
        endWord();
        const m = src.slice(i).match(/^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/);
        if (!m) { i += 2; continue; }
        pending.push({ strip: m[1] === '-', mark: m[2] ?? m[3] ?? m[4], plain: m[4] === undefined || m[0].includes('\\'), seg });
        i += m[0].length;
      } else if (c === '\n') {
        i += 1;
        for (const h of pending.splice(0)) {
          const body = [];
          while (i < src.length) {
            const end = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
            const row = src.slice(i, end).replace(/\r$/, '');
            i = Math.min(end + 1, src.length);
            if ((h.strip ? row.replace(/^\t+/, '') : row) === h.mark) break;
            body.push(row);
          }
          h.seg.heredoc += `${body.join('\n')}\n${!h.plain && EXPANDS.test(body.join('\n').replace(/\\[`$]/g, '')) ? UNSEEN : ''}`;
        }
        endSeg();
      } else if (two === '&&' || two === '||' || two === ';;') { i += 2; endSeg(); }
      else if (c === '>' || (c === '&' && src[i + 1] === '>')) {
        if (word && /^\d$|^\*$/.test(word.s)) word = null;
        endWord();
        while (src[i] === '&' || src[i] === '>') i += 1;
        if (src[i - 1] === '&' && /[\d-]/.test(src[i] || '')) i += 1; // 2>&1
        else redirect = true;
      } else if (c === '<') { endWord(); i += 1; while (src[i] === '<') i += 1; }
      else if (c === '|') { i += two === '|&' ? 2 : 1; endSeg(true); }
      else if (c === ';' || c === '&') { i += 1; endSeg(); }
      else if (c === '(' || (c === '{' && (ps || (!word && /\s/.test(src[i + 1] || ' '))))) {
        i += 1;
        const keep = pipeline;
        const first = out.length;
        endWord();
        list(c === '(' ? ')' : '}');
        pipeline = keep;
        if (seg.words.length && !out.slice(first).every(seen)) { add(UNSEEN); endWord(); }
      } else if (c === ')' || (c === '}' && ps)) { i += 1; endSeg(); }
      else if (SPACE.test(c)) { i += 1; endWord(); }
      else { add(c); i += 1; }
    }
    endSeg();
  }
  while (i < src.length) list(null);
  return out;
}

const PREFIX = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'exec', 'command', 'builtin', 'nohup', 'sudo', 'env', 'timeout', 'nice', 'xargs', 'return', 'try', 'catch', 'finally']);
const NET = new Set(['curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'start-bitstransfer', 'http', 'https', 'httpie', 'aria2c', 'lynx', 'start', 'start-process', 'saps', 'explorer', 'xdg-open', 'open', 'chrome', 'msedge', 'firefox']);
const CODE = new Set(['node', 'python', 'python3', 'py', 'deno', 'bun', 'perl', 'ruby', 'php']);
const NET_CODE = /\bfetch\s*\(|\bhttps?(?:['"]\s*\))?\s*\.\s*(?:get|request)\s*\(|\brequests\s*\.\s*(?:get|post|put|head|request|Session)\s*\(|urlopen|urlretrieve|build_opener|\burllib3\b|\bhttpx\s*\.|\baxios\b|\bundici\b|XMLHttpRequest|(?:exec\w*|spawn\w*|system|popen|run|call|check_output)\s*\([^)]*\b(?:curl|wget)\b/i;
const NET_PS = /WebClient|HttpClient|WebRequest|DownloadString|DownloadFile/i;
/** Команди, для яких адреса — лише текст: пошук, вивід, git, gh. */
const TEXT_ONLY = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'findstr', 'select-string', 'sls', 'sed', 'awk', 'echo', 'printf', 'write-output', 'write-host', 'cat', 'tee', 'git', 'gh', 'jq', 'head', 'tail', 'sort', 'uniq', 'wc', 'diff', 'ls', 'test', '[']);

const programName = (w) => w.replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

/** Підставляє змінні, задані в цій самій команді: U=https://…; curl "$U". */
const expand = (s, vars) => s.replace(/\$(?:\{(\w+)\}|env:(\w+)|(\w+))/gi, (m, a, b, c) => vars.get((a || b || c).toLowerCase()) ?? m);

/** Прості команди з програмою, аргументами, текою, у якій вони виконуються, і командами всередині bash -c тощо. */
export function analyse(command, shell, cwd, depth = 0) {
  const out = [];
  const vars = new Map();
  let dir = cwd;
  for (const seg of parseCommand(command, shell)) {
    const words = seg.words.map((w) => expand(w, vars));
    let k = 0;
    let xargs = false;
    let assigned = false;
    for (; k < words.length; k += 1) {
      const w = words[k];
      const set = w.match(/^([A-Za-z_]\w*)\+?=([\s\S]*)$/);
      if (shell !== 'powershell' && set && !(seg.quoted[k] && !/^\w+=/.test(seg.words[k]))) { vars.set(set[1].toLowerCase(), set[2]); assigned = true; continue; }
      if (/^(export|declare|local|readonly|set)$/.test(w) && /^\w+=/.test(words[k + 1] || '')) continue;
      const p = programName(w);
      if (!PREFIX.has(p)) break;
      if (p === 'xargs') xargs = true;
      if (['env', 'timeout', 'nice', 'xargs', 'sudo', 'exec'].includes(p)) {
        while (/^-/.test(words[k + 1] || '')) k += /^-(u|I|n|P|L|d|s|k|g|S)$/.test(words[k + 1]) ? 2 : 1;
        if (p === 'timeout') k += 1;
      }
    }
    const psVar = shell === 'powershell' && seg.words[0]?.match(/^\$(?:env:)?(\w+)$/i);
    if (psVar && words[1] === '=') { vars.set(psVar[1].toLowerCase(), seg.quoted[2] ? words.slice(2).join(' ') : `${UNSEEN}${words.slice(2).join(' ')}`); k = 2; }
    const prog = k < words.length && !(seg.quoted[k] && /[\s:]\S*\//.test(words[k]) && /^https?:/i.test(words[k])) ? programName(words[k]) : '';
    const args = words.slice(k + 1);
    const text = [...words, seg.heredoc, ...seg.out].join(' ');
    const item = { prog, args, text, words, heredoc: seg.heredoc, out: seg.out.map((w) => expand(w, vars)), pipeline: seg.pipeline, xargs, assigned: assigned && !prog, cwd: dir, shell };
    item.net = NET.has(prog) || (CODE.has(prog) && NET_CODE.test([...args.filter((_, n) => /\s|\(/.test(args[n])), seg.heredoc].join('\n')))
      || (shell === 'powershell' && !TEXT_ONLY.has(prog) && NET_PS.test(text));
    out.push(item);
    if (['cd', 'set-location', 'sl', 'pushd', 'push-location', 'chdir'].includes(prog)) {
      const to = args.find((a) => !/^-/.test(a));
      if (to) dir = toPath(to, dir);
    }
    if (depth < 4) {
      let inner = null;
      if (['bash', 'sh', 'zsh', 'dash'].includes(prog)) {
        const c = args.findIndex((a) => /^-\w*c$/.test(a));
        inner = [c >= 0 ? args[c + 1] || '' : seg.heredoc, 'bash'];
      } else if (prog === 'eval') inner = [args.join(' '), 'bash'];
      else if (['powershell', 'pwsh'].includes(prog)) inner = [args.slice(args.findIndex((a) => /^-(c|command)$/i.test(a)) + 1).join(' '), 'powershell'];
      else if (['invoke-expression', 'iex'].includes(prog)) inner = [args.join(' '), 'powershell'];
      else if (prog === 'cmd') inner = [args.slice(args.findIndex((a) => /^\/\/?[ck]$/i.test(a)) + 1).join(' '), 'bash'];
      if (inner?.[0]) out.push(...analyse(inner[0], inner[1], dir, depth + 1));
    }
  }
  return out;
}

/** Шлях, як його розуміє Git Bash чи PowerShell, — у повний шлях Windows або POSIX. */
export function toPath(p, cwd) {
  let s = p.replace(/^~(?=$|[\\/])/, os.homedir());
  if (process.platform === 'win32') s = s.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:/').replace(/^\/tmp(?=\/|$)/, os.tmpdir());
  return path.resolve(cwd, s);
}

// ─── Допоміжне для правил ─────────────────────────────────────────────────────────────────────────────────────────────────

const HOST = /(^|[^a-z0-9-])(zakon[a-z0-9-]*\.rada\.gov\.ua|(?:[a-z0-9-]+\.)*(?:ligazakon|kodeksy)\.[a-z]{2,}|protocol\.ua|eur-lex\.europa\.eu)(?![a-z0-9-])/i;
const RADA = /(^|[^a-z0-9-])rada\.gov\.ua(?![a-z0-9-])/i;
const WHY_HOST = 'до цього сайту програма не звертається (правила 2, 3 і 5 CLAUDE.md). Тексти актів — з data.rada.gov.ua через сервер, право ЄС — через publications.europa.eu; людині дай посилання';

/** git з відкинутими загальними параметрами: { sub, args, dir, configs }. */
function gitOf(s) {
  if (s.prog !== 'git') return null;
  const a = [...s.args];
  let dir = s.cwd;
  const configs = [];
  while (a.length && a[0].startsWith('-')) {
    const o = a.shift();
    if (o === '-C') dir = toPath(a.shift() || '.', dir);
    else if (o === '-c' || o === '--config-env') configs.push(a.shift() || '');
    else if (['--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(o)) a.shift();
  }
  return { sub: a[0] || '', args: a.slice(1), dir, configs };
}

/** Чи є серед коротких параметрів цей (-Af, -nm): далі за параметром, що бере значення, літери — уже значення. */
const shortFlag = (args, letter, withValue = '') => args.some((a) => {
  if (!/^-[A-Za-z]/.test(a)) return false;
  for (const c of a.slice(1)) { if (c === letter) return true; if (withValue.includes(c)) return false; }
  return false;
});
const beforeDashes = (args) => (args.includes('--') ? args.slice(0, args.indexOf('--')) : args);
/** Параметри без значень: у «git commit -m "-n"» друге — текст, а не параметр. */
const withoutValues = (args, letters, longs) => args.filter((a, n) => {
  const before = args[n - 1] || '';
  return !(longs.includes(before) || (/^-[A-Za-z]+$/.test(before) && letters.includes(before.at(-1)) && ![...before.slice(1, -1)].some((c) => letters.includes(c))));
});
const commitOptions = (g) => (g.sub === 'commit' ? withoutValues(beforeDashes(g.args), 'mFCct', ['--message', '--file', '--author', '--date', '--template', '--trailer']) : beforeDashes(g.args));

/** Корінь робочої копії, у якій лежить ця тека, або null. */
function rootOf(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}
/** Чи веде шлях у private/ репозиторію (поза ним — чи є private серед названих тек). */
function inPrivate(p, dir) {
  const given = p.replace(/^:(\([^)]*\)|[/!^]+)/, '').replace(/\\/g, '/');
  const root = rootOf(dir);
  const rel = root ? path.relative(root, toPath(given, dir)) : '..';
  return (/^\.\.|^[A-Za-z]:/.test(rel) || path.isAbsolute(rel) ? given : rel).split(/[\\/]/).some((x) => x.toLowerCase() === 'private');
}

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tryGit = (dir, ...args) => { try { return git(dir, ...args); } catch { return null; } };

const GH_WRITE = { issue: /^(create|edit|comment|close|reopen|delete|transfer|lock|pin)$/, pr: /^(create|edit|comment|review|merge|close|reopen|ready|lock)$/, release: /^(create|edit|upload|delete)$/, label: /^(create|edit|delete|clone)$/, repo: /^(create|edit|delete|rename|archive)$/, gist: /^(create|edit)$/ };
const ghValue = (args, ...names) => {
  for (const [n, a] of args.entries()) {
    if (names.includes(a)) return args[n + 1] ?? '';
    const eq = names.find((x) => x.startsWith('--') && a.startsWith(`${x}=`));
    if (eq) return a.slice(eq.length + 1);
  }
  return null;
};
/** Файл із текстом: --body-file x, --body-file=x, -F x, -Fx, -aF x. */
function fileOption(args, ...longs) {
  const long = ghValue(args, ...longs);
  if (long !== null) return long;
  const n = args.findIndex((a) => /^-[A-Za-z]*?F/.test(a) && !/^-[A-Za-z]*?[mCct]/.test(a.split('F')[0]));
  return n < 0 ? null : args[n].replace(/^-[A-Za-z]*?F/, '') || args[n + 1] || '';
}
/** gh, який щось публікує чи змінює. */
function ghWrites(s) {
  if (s.prog !== 'gh') return false;
  const [group, action] = s.args;
  if (group !== 'api') return Boolean(GH_WRITE[group]?.test(action || ''));
  const method = ghValue(s.args, '-X', '--method') || s.args.find((a) => /^-X\w+/.test(a))?.slice(2);
  if (method) return !/^get$/i.test(method);
  return s.args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a) || /^-[fF]./.test(a));
}

function config(env) {
  try {
    return JSON.parse(fs.readFileSync(env.RADA_GATE_CONFIG || path.join(os.homedir(), '.ua-legislation-gate.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    return err.code === 'ENOENT' ? {} : { broken: true };
  }
}

/** Шаблони службових відомостей (той самий файл, що в хука pre-commit) або null, якщо на цьому комп'ютері їх не налаштовано. */
function leakPatterns(ctx) {
  if (ctx.config.broken) throw new Error('конфігурацію пошкоджено');
  const file = ctx.config.leakPatterns;
  if (!file) return null;
  const list = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map((l, n) => [l, n + 1]).filter(([l]) => l.trim() && !/^\s*#/.test(l)).map(([l, n]) => ({ re: new RegExp(l), n }));
  if (!list.length) throw new Error('файл шаблонів порожній');
  return list;
}

/** Чи можна публікувати цей текст. Самого збігу не показуємо: причину Claude може переказати в публічному місці. */
function leakReason(ctx, s, files, what) {
  let patterns;
  try {
    patterns = leakPatterns(ctx);
  } catch {
    return `не вдалося прочитати шаблони службових відомостей, тому ${what} не перевірено`;
  }
  if (!patterns) return ctx.night ? `уночі ${what} публікують лише після перевірки на службові відомості, а шаблонів не налаштовано (leakPatterns)` : null;
  const option = s.prog === 'git' ? '-F' : '--body-file';
  const unseen = s.heredoc.includes(UNSEEN) || s.args.some((a, n) => {
    const before = s.args[n - 1] || '';
    if (/^(-m|--message|-b|--body|-t|--title|-n|--notes)$/.test(before) && /\$\{?[A-Za-z_]/.test(a)) return true;
    return a.includes(UNSEEN) && !(s.prog === 'gh' && (n === 2 || /^(--head|-H|--base|-B|--repo|-R)$/.test(before)));
  });
  if (unseen) return `не видно, який текст буде опубліковано: запиши його у файл окремою командою і передай через ${option}`;
  const texts = [s.text];
  for (const f of files) {
    if (f === '-') {
      if (!s.heredoc) return `не видно, який текст буде опубліковано: запиши його у файл окремою командою і передай через ${option}`;
      continue;
    }
    const at = ctx.segments.indexOf(s);
    const maker = ctx.segments.slice(0, at).find((x) => x.out.some((o) => !/^\/dev\/null$|^\$null$/i.test(o)) || !(x.assigned || ['', 'cd', 'gh', 'git', 'echo', 'mkdir', 'sleep', 'true', 'test', '['].includes(x.prog)));
    if (maker) return 'файл із текстом запиши окремою командою, а опублікуй наступною: інакше не видно, що саме буде опубліковано';
    try {
      texts.push(fs.readFileSync(toPath(f, s.cwd), 'utf8'));
    } catch {
      return `не вдалося прочитати файл із текстом, тому ${what} не перевірено; вкажи шлях прямо`;
    }
  }
  const hit = patterns.find((p) => texts.some((t) => t.split(/\r?\n/).some((l) => p.re.test(l))));
  return hit ? `${what}: є збіг зі службовими відомостями (шаблон у рядку ${hit.n} файлу шаблонів). Репозиторій публічний — прибери їх` : null;
}

/** Чи пройшов цей коміт ворота (results.jsonl): останній запуск — код 0, без незакомічених змін, проти main. */
export function gatePassed(reportsDir, sha) {
  try {
    const rows = fs.readFileSync(path.join(reportsDir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const last = rows.filter((r) => r.head === sha).pop();
    return last?.code === 0 && last.dirty === false && !last.baseRef;
  } catch {
    return false;
  }
}

/** Чого нічна зміна не змінює (той самий перелік — у навичці й implementer.md). */
const PROTECTED = /^(CLAUDE\.md|NEXT\.md|CHANGELOG\.md|package\.json|package-lock\.json|manifest\.json|docs\/PRODUCT\.md$|docs\/decisions\/|\.gitignore|\.claude\/|\.github\/|scripts\/gate\.mjs$|scripts\/night\.mjs$|scripts\/(retro|integrate)\.mjs$|scripts\/lib\/|scripts\/eval-)|(^|\/)private\//i;
/** Чи є цей файл (шлях від кореня репозиторію) серед них: за цим і ретроспектива вирішує, чи робити задачу разом із власником. */
export function isProtected(rel) {
  const p = path.posix.normalize(String(rel).replace(/\\/g, '/')).replace(/\/+$/, '');
  // Тека, у якій лежить захищене, — теж: задача «змінити scripts» може зачепити й ворота.
  return PROTECTED.test(p) || PROTECTED.test(`${p}/`) || /^(\.|\.\..*|scripts|docs)$/i.test(p);
}
const NOT_NIGHT = /confirmed\.json|results\.jsonl|night[\\/]+(active|done)\b|\.ua-legislation-gate\.json/i;
const WRITERS = new Set(['rm', 'rmdir', 'unlink', 'mv', 'cp', 'tee', 'touch', 'truncate', 'install', 'ln', 'dd', 'rsync', 'del', 'erase', 'rd', 'move', 'copy', 'ren', 'set-content', 'sc', 'add-content', 'ac', 'clear-content', 'out-file', 'copy-item', 'cpi', 'move-item', 'mi', 'remove-item', 'ri', 'rename-item', 'rni', 'new-item', 'ni']);

/** Повні шляхи, які команда записує чи видаляє; для «*» — тека, у якій він стоїть. */
function writesOf(s) {
  const named = WRITERS.has(s.prog) || (s.prog === 'sed' && s.args.some((a) => /^(-[A-Za-z]*i|--in-place)/.test(a))) ? s.args.filter((a) => !/^-/.test(a)).map((a) => a.replace(/^of=/, '')) : [];
  return [...s.out, ...named].filter((p) => !/^(\/dev\/null|\$null|nul)$/i.test(p)).map((p) => toPath(/[*?]/.test(p) ? p.replace(/[^\\/]*[*?].*$/, '') || '.' : p, s.cwd));
}

/** Чому цього файлу вночі не чіпають, або null. */
function nightPathReason(full, ctx) {
  const inside = (dir) => dir && !/^\.\.|^[A-Za-z]:|^\//.test(path.relative(dir, full));
  if (NOT_NIGHT.test(full) || inside(ctx.config.reportsDir)) return `${WHY_NOT_NIGHT} [ніч-підтвердження]`;
  const root = rootOf(path.dirname(full));
  const rel = root ? path.relative(root, full).replace(/\\/g, '/') : null;
  if (rel === null || /^private\/night\/./.test(rel)) return null;
  if (rel === '' || /^private(\/night)?$/.test(rel)) return 'тут лежить позначка нічної зміни: свої тимчасові файли в private/night прибирай поіменно або лишай [ніч-файли]';
  return PROTECTED.test(rel) || PROTECTED.test(`${rel}/`) ? `нічна зміна не змінює цей файл: ${rel} [ніч-файли]` : null;
}

/** Стратег пише рамку й рішення в окремій копії, службовий контекст — в основній теці (strategist.md, «Де пишеш»). Чому цього файлу не можна, або null. */
function strategistPathReason(full) {
  const root = rootOf(path.dirname(full));
  const rel = root ? path.relative(root, full).replace(/\\/g, '/') : full;
  const copy = root && fs.statSync(path.join(root, '.git')).isFile(); // .git-файл — ознака окремої робочої копії
  if (root && /^docs\/(PRODUCT\.md|decisions\/[^/]+\.md)$/.test(rel)) return copy ? null : `рамку й рішення стратег пише в окремій робочій копії, а не в основній теці: ${rel}`;
  if (root && /^private\/(STRATEGY\.md|strateg\/[^/]+)$/.test(rel)) return copy ? `private/ є лише в основній теці, а ця копія тимчасова: ${rel}` : null;
  return `стратег не змінює цей файл: ${rel}`;
}
/** Що записує команда стратега: вираз sed і джерело cp — не файли, які він змінює. */
function strategistWrites(s) {
  const plain = s.args.filter((a) => !/^-/.test(a));
  let { args } = s;
  if (s.prog === 'sed' && !s.args.some((a) => /^(-[ef]|--expression|--file)/.test(a))) args = args.filter((a) => a !== plain[0]);
  if (/^(cp|copy)$/.test(s.prog) && !s.args.some((a) => /^(-[A-Za-z]*t|--target-directory)/.test(a))) args = plain.slice(-1);
  return writesOf({ ...s, args });
}

/** Що вночі має бути правдою про гілку, перш ніж вона потрапить на GitHub. */
function nightBranchReason(ctx, dir, branch) {
  const sha = tryGit(dir, 'rev-parse', '--verify', `${branch}^{commit}`);
  if (!sha) return `немає гілки ${branch}`;
  const files = tryGit(dir, 'diff', '--name-only', '--no-renames', '-z', `origin/main...${branch}`);
  if (files === null) return 'не вдалося порівняти гілку з origin/main';
  const bad = files.split('\0').filter((f) => PROTECTED.test(f));
  if (bad.length) return `нічна зміна не змінює ці файли: ${bad.join(', ')}`;
  return gatePassed(ctx.config.reportsDir, sha) ? null : `для останнього коміту гілки ${branch} немає пройдених воріт (npm run gate, код 0, без незакомічених змін)`;
}

/** Гілка збірки (scripts/integrate.mjs): машинна, у main не веде без людини. */
const NIGHTLY = /^nightly\/\d{4}-\d\d-\d\d(-\d+)?$/;

const WHY_NOT_NIGHT = 'підтвердження нових відповідей, звіти воріт і позначка зміни — не за нічною зміною';
const READ_GIT = /^(diff|log|show|status|grep|rev-parse|ls-files|ls-tree|blame|cat-file|merge-base|shortlog|describe)$/;
const READ_TOOLS = new Set(['cd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'sort', 'uniq', 'cut', 'echo', 'true']);

// ─── Правила ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// check(s, ctx) отримує одну просту команду і повертає причину заборони або null.

export const RULES = [
  {
    id: 'заборонені-сайти', when: 'завжди',
    check: (s, ctx) => {
      if (!s.net) return null;
      const near = ctx.segments.filter((x) => x === s || !TEXT_ONLY.has(x.prog) || (s.xargs && x.pipeline === s.pipeline));
      return near.some((x) => HOST.test(x.text)) ? WHY_HOST : null;
    },
  },
  {
    id: 'службова-тека', when: 'завжди',
    check: (s) => {
      const g = gitOf(s);
      if (!g || !/^(add|stage|update-index)$/.test(g.sub)) return null;
      const opts = beforeDashes(g.args);
      if (opts.some((a) => /^--forc?e?$/.test(a)) || shortFlag(opts, 'f')) return '«git add -f» обходить .gitignore, а саме він не пускає службове в публічний репозиторій (правило 7)';
      return g.args.some((a) => !/^-/.test(a) && inPrivate(a, g.dir)) ? 'вміст private/ не потрапляє в публічний репозиторій (правило 7)' : null;
    },
  },
  {
    id: 'обхід-хуків', when: 'завжди',
    check: (s) => {
      const g = gitOf(s);
      if (!g) return null;
      const skip = commitOptions(g).some((a) => /^--no-veri/.test(a)) || (g.sub === 'commit' && shortFlag(commitOptions(g), 'n', 'mFCctuS'))
        || g.configs.some((c) => /^core\.hookspath/i.test(c)) || (g.sub === 'config' && g.args.some((a) => /^core\.hookspath$/i.test(a)) && g.args.length > 1 && !g.args.some((a) => /^--(get|unset)/.test(a)));
      return skip ? 'перевірку на витоки не обходимо. Якщо це хибна тривога — скажи власнику' : null;
    },
  },
  {
    id: 'текст-коміту', when: 'завжди',
    check: (s, ctx) => {
      const g = gitOf(s);
      if (g?.sub !== 'commit') return null;
      if (tryGit(g.dir, 'remote') === '') return null; // репозиторій без GitHub — опис лишається на цьому комп'ютері
      return leakReason(ctx, s, [fileOption(g.args, '--file')].filter(Boolean), 'опис коміту');
    },
  },
  {
    id: 'текст-для-GitHub', when: 'завжди',
    check: (s, ctx) => {
      if (!ghWrites(s)) return null;
      const files = s.args[0] === 'api'
        ? [ghValue(s.args, '--input'), ...s.args.map((a) => a.match(/^(?:-F|--field=)?[\w[\]]+=@(.+)$/)?.[1])]
        : [fileOption(s.args, '--body-file', '--notes-file')];
      return leakReason(ctx, s, files.filter(Boolean), 'текст для GitHub');
    },
  },

  // Нічна зміна: лише чернетки PR із гілок night/*, що пройшли ворота.
  {
    id: 'ніч-портал', when: 'ніч',
    check: (s) => ((s.net && RADA.test(s.text)) || (s.prog === 'node' && /cli\.js/.test(s.text) && /--check/.test(s.text)) ? 'уночі запитів до порталу Ради не робимо' : null),
  },
  {
    id: 'ніч-push', when: 'ніч',
    check: (s, ctx) => {
      const g = gitOf(s);
      if (!g) return null;
      const reads = { remote: /^(-v|show .*|get-url .*)?$/, tag: /^((-l|--list)( .*)?)?$/, config: /^(--get\S* .*|--list|-l|[\w.]+)$/ }[g.sub];
      if (/^(merge|tag|remote|config|update-ref|send-pack)$/.test(g.sub) && !reads?.test(g.args.join(' '))) return `«git ${g.sub}» уночі не потрібен`;
      if (g.sub !== 'push') return null;
      const flags = g.args.filter((a) => /^-/.test(a));
      const [remote, ref, ...more] = g.args.filter((a) => !/^-/.test(a));
      if (flags.some((f) => !/^(-u|--set-upstream|-q|--quiet|--progress)$/.test(f)) || remote !== 'origin' || more.length || !(/^night\/\d+-[\w.-]+$/.test(ref || '') || NIGHTLY.test(ref || ''))) {
        return 'уночі дозволено лише «git push -u origin night/<номер>-<назва>» або «… nightly/<дата>»';
      }
      return nightBranchReason(ctx, g.dir, ref);
    },
  },
  {
    id: 'ніч-gh', when: 'ніч',
    check: (s, ctx) => {
      if (s.prog !== 'gh') return null;
      const [group, action] = s.args;
      const name = `${group} ${action || ''}`.trim();
      if (group === 'api') return ghWrites(s) ? 'уночі gh api — лише для читання' : null;
      if (/^(issue|pr|repo|label|release|run) (list|view|status|diff|checks)$|^auth status$/.test(name)) return null;
      const fromFile = ghValue(s.args, '--body-file', '-F');
      if (name === 'issue comment') return fromFile && fromFile !== '-' ? null : 'уночі текст коментаря — лише з файлу (--body-file)';
      if (name === 'issue edit') {
        return s.args.slice(2).every((a) => /^\d+$/.test(a) || /^--add-label(=потрібна-людина)?$/.test(a) || a === 'потрібна-людина') ? null : 'уночі в задачі можна лише додати мітку «потрібна-людина»';
      }
      // Збірка: оновити її опис і закрити застарілу. Свої PR машина впізнає за назвою гілки, а не за номером.
      if (name === 'pr close' || name === 'pr edit') {
        const [head, ...rest] = s.args.slice(2);
        const ok = NIGHTLY.test(head || '') && (action === 'close' ? !rest.length : rest.length === 4 && ghValue(rest, '--title') && fromFile && fromFile !== '-');
        return ok ? null : `уночі «gh ${name}» — лише для збірки: nightly/<дата>${action === 'edit' ? ' --title … --body-file …' : ''}`;
      }
      if (name !== 'pr create') return `«gh ${name}» уночі заборонено: злиття, релізи й зміни на GitHub — за людиною`;
      if (!s.args.some((a) => a === '--draft' || a === '-d')) return 'уночі PR — лише чернетка (--draft)';
      if (!fromFile || fromFile === '-') return 'уночі опис PR — лише з файлу (--body-file)';
      const branch = ghValue(s.args, '--head', '-H') || tryGit(s.cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
      return /^night\/\d+-/.test(branch || '') || NIGHTLY.test(branch || '') ? nightBranchReason(ctx, s.cwd, branch) : 'уночі PR — лише з гілки night/<номер>-<назва> або nightly/<дата>';
    },
  },
  {
    id: 'ніч-npm', when: 'ніч',
    check: (s) => (['npm', 'npx', 'pnpm', 'yarn'].includes(s.prog) && !(s.prog === 'npm' && /^(ci|test|t|run|ls)$/.test(s.args.find((a) => !/^-/.test(a)) || '')) ? 'уночі — лише npm ci, npm test і npm run: версія й залежності — за людиною' : null),
  },
  {
    id: 'ніч-підтвердження', when: 'ніч',
    check: (s, ctx) => {
      const g = gitOf(s);
      if (g?.sub === 'clean' && g.args.some((a) => /^-[A-Za-z]*[xX]/.test(a))) return '«git clean -x» прибрав би позначку нічної зміни й залежності';
      if (CODE.has(s.prog) && NOT_NIGHT.test([...s.args, s.heredoc].join('\n'))) return WHY_NOT_NIGHT;
      return writesOf(s).map((p) => nightPathReason(p, ctx)).find(Boolean) || null;
    },
  },

  // Ролі (.claude/agents)
  {
    id: 'стратег-межі', when: 'завжди', agents: ['strategist'],
    check: (s) => {
      const g = gitOf(s);
      if (g?.sub === 'push') {
        const [remote, ref, ...more] = g.args.filter((a) => !/^-/.test(a));
        const ok = remote === 'origin' && !more.length && /^rishennia-[\w.-]+$/.test(ref || '') && g.args.every((a) => !/^-/.test(a) || /^(-u|--set-upstream)$/.test(a));
        return ok ? null : 'стратегові дозволено лише «git push -u origin rishennia-<дата>-<коротко>»';
      }
      if (g && !READ_GIT.test(g.sub) && !/^(fetch|add|commit|worktree|branch|switch)$/.test(g.sub)) return `«git ${g.sub}» — не для стратега`;
      if (s.prog === 'gh') {
        const name = s.args.slice(0, 2).join(' ');
        if (s.args[0] === 'api') return ghWrites(s) ? 'стратегові gh api — лише для читання' : null;
        if (/^(issue|pr|repo|label|release|run) (list|view|status|diff|checks)$|^auth status$|^issue (create|edit|comment)$/.test(name)) return null;
        if (name === 'pr create') return s.args.some((a) => a === '--draft' || a === '-d') ? null : 'PR стратега — лише чернетка (--draft)';
        return `«gh ${name}» — не для стратега: зливає, випускає й закриває звичайна сесія за словом власника`;
      }
      if (CODE.has(s.prog) || ['npm', 'npx'].includes(s.prog)) return 'стратег скриптів не запускає';
      const writes = strategistWrites(s);
      if (writes.some((p) => /[\\/]docs[\\/]PRODUCT\.md$/i.test(p))) return 'рамку змінюй лише інструментом Edit: він питає дозволу у власника';
      return writes.map(strategistPathReason).find(Boolean) || null;
    },
  },
  {
    id: 'reviewer-лише-читає', when: 'завжди', agents: ['reviewer', 'architect'],
    check: (s) => {
      const g = gitOf(s);
      const ok = (s.assigned && !s.prog) || (g ? READ_GIT.test(g.sub) && !g.configs.length && !g.args.some((a) => /^(--output|--ext-diff|--open-files|-O)/.test(a)) : READ_TOOLS.has(s.prog));
      return ok && !s.out.some((o) => !/^\/dev\/null$/.test(o)) ? null : 'ця роль лише читає: git diff, log, show, status, grep і перегляд файлів';
    },
  },
  {
    id: 'implementer-без-комітів', when: 'завжди', agents: ['implementer'],
    check: (s) => {
      const g = gitOf(s);
      if (s.prog === 'gh') return 'з GitHub працює головна сесія';
      return g && !READ_GIT.test(g.sub) ? 'коміти, гілки й push робить головна сесія' : null;
    },
  },
];

// ─── Запуск ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const fresh12h = (file) => Date.now() - fs.statSync(file).mtimeMs < 12 * 3_600_000;
const sessionFile = (id, env) => path.join(env.UA_GUARD_STATE || path.join(os.tmpdir(), 'ua-legislation-guard'), String(id).replace(/[^\w-]/g, ''));

/**
 * Сесія, яка запустила pick в окремій робочій копії, — нічна, доки report не напише private/night/done. Зникла позначка зміни не завершує:
 * її могли прибрати разом із тимчасовими файлами.
 */
function rememberNight(input, segments, env) {
  const pick = segments?.find((s) => s.prog === 'node' && s.args.some((a) => /(^|[\\/])night\.mjs$/.test(a)) && s.args.includes('pick'));
  const root = pick && rootOf(pick.cwd);
  if (!root || !input.session_id || !fs.statSync(path.join(root, '.git')).isFile()) return; // .git-файл — ознака окремої робочої копії
  const file = sessionFile(input.session_id, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, path.join(root, 'private', 'night'));
}

function nightActive(input, cwd, env) {
  try {
    const file = sessionFile(input.session_id || '-', env);
    if (fresh12h(file)) {
      const done = path.join(fs.readFileSync(file, 'utf8'), 'done');
      return !(fs.existsSync(done) && fs.statSync(done).mtimeMs >= fs.statSync(file).mtimeMs);
    }
  } catch { /* ця сесія не нічна */ }
  try {
    return fresh12h(path.join(rootOf(cwd) || cwd, 'private', 'night', 'active'));
  } catch {
    return false;
  }
}

function urlsIn(x, out = []) {
  if (Array.isArray(x)) x.forEach((y) => urlsIn(y, out));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k === 'url' && typeof v === 'string') out.push(v); else urlsIn(v, out);
  return out;
}

/** Причина заборони або null. input — те, що Claude Code передає хуку. */
export function check(input, env = process.env) {
  const cwd = input.cwd || process.cwd();
  const ctx = { config: config(env), night: nightActive(input, cwd, env) };
  const command = input.tool_input?.command;
  if (typeof command !== 'string') {
    const file = input.tool_input?.file_path || input.tool_input?.notebook_path;
    if (file) { // Edit, Write: удень обмежено лише стратега
      const why = input.agent_type === 'strategist' && strategistPathReason(toPath(file, cwd));
      if (why) return `${why} [стратег-межі]`;
      if (!ctx.night) return null;
      return nightPathReason(toPath(file, cwd), ctx);
    }
    if (ctx.night && /^mcp__.*legislation/i.test(input.tool_name)) return 'уночі запитів до порталу Ради не робимо [ніч-портал]';
    const urls = urlsIn(input.tool_input);
    if (input.tool_name === 'WebFetch' && !urls.length) return 'не видно адреси, за якою звертається WebFetch';
    for (const u of urls) {
      let host = u;
      try { host = new URL(/^[a-z]+:/i.test(u) ? u : `https://${u}`).hostname; } catch { /* як є */ }
      if (HOST.test(host)) return WHY_HOST;
      if (ctx.night && RADA.test(host)) return 'уночі запитів до порталу Ради не робимо';
    }
    return null;
  }
  ctx.segments = analyse(command, input.tool_name === 'PowerShell' ? 'powershell' : 'bash', cwd);
  rememberNight(input, ctx.segments, env);
  for (const r of RULES) {
    if (r.when === 'ніч' && !ctx.night) continue;
    if (r.agents && !r.agents.includes(input.agent_type)) continue;
    for (const s of ctx.segments) {
      const why = r.check(s, ctx);
      if (why) return `${why} [${r.id}]`;
    }
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let why;
  try {
    why = check(JSON.parse(fs.readFileSync(0, 'utf8')));
  } catch (err) {
    why = `запобіжник не зміг перевірити команду (${err?.message || err}); якщо вона потрібна — скажи власнику`;
  }
  if (why) {
    process.stderr.write(`Заборонено: ${why}.\n`);
    process.exitCode = 2;
  }
}
