// Запобіжник .claude/hooks/guard.mjs: що зупиняє і чого не чіпає. Без мережі; адреси тут — лише текст, команди не виконуються.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../.claude/hooks/guard.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-guard-'));
const file = (name, text) => { const p = path.join(tmp, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
// Тимчасовий репозиторій, а не цей: уночі ці тести йдуть у робочій копії зміни, де позначка private/night/active вмикає нічні правила.
const HOME = path.join(tmp, 'home');
fs.mkdirSync(path.join(HOME, 'src'), { recursive: true });
execFileSync('git', ['init', '-q'], { cwd: HOME });
execFileSync('git', ['remote', 'add', 'origin', 'https://example.invalid/x.git'], { cwd: HOME });
const NO_CONFIG = { RADA_GATE_CONFIG: path.join(tmp, 'немає.json'), UA_GUARD_STATE: path.join(tmp, 'state') };
const run = (tool, command, x = {}, env = NO_CONFIG) => check({ tool_name: tool, tool_input: { command }, cwd: HOME, ...x }, env);
const blocked = (tool, list, re, x, env) => { for (const c of list) assert.match(String(run(tool, c, x, env)), re, c); };
const allowed = (tool, list, x, env) => { for (const c of list) assert.equal(run(tool, c, x, env), null, c); };
const Z = 'https://zakon.rada.gov.ua/laws/show/435-15';

test('мережеві команди до заборонених сайтів — заборонено', () => {
  blocked('Bash', [
    `curl ${Z}`, `curl -sS -A "OpenData" '${Z}' -o x.html`, `cd /c/proj && curl.exe "${Z}" | head`, `wget -q ${Z}`, `U=${Z}; curl "$U"`, `for u in ${Z}; do curl $u; done`,
    `echo ${Z} | xargs curl`, `echo ${Z} | xargs -n 1 curl -s`, `timeout 10 curl ${Z}`, `X=$(curl -s ${Z})`, `echo "$(curl -s ${Z})"`, `bash -c 'curl ${Z}'`,
    `node -e "fetch('${Z}').then(r => r.text())"`, `node --input-type=module - <<'EOF'\nconst r = await fetch('${Z}');\nEOF`, `python -c "import urllib.request as u; u.urlopen('${Z}')"`,
    'curl https://zakon2.rada.gov.ua/x', 'curl https://ips.ligazakon.net/document/x', 'curl https://protocol.ua/ua/x', 'curl https://kodeksy.com.ua/x', 'curl "https://eur-lex.europa.eu/eli/reg/2016/679"',
    `node -e "require('https').get('${Z}')"`, `node -e "require('https').request('${Z}', r => r).end()"`, `python -c "import urllib3; urllib3.PoolManager().request('GET','${Z}')"`, `node -e "require('child_process').execSync('curl ${Z}')"`,
    `start ${Z}`, `powershell -Command "Invoke-WebRequest ${Z}"`, `cmd //c start ${Z}`, `(curl ${Z})`, `curl \\\n  -s \\\n  ${Z}`,
  ], /заборонені-сайти/);
  blocked('PowerShell', [
    `Invoke-WebRequest -Uri "${Z}" -OutFile C:\\temp\\x.html`, `iwr ${Z}`, `irm '${Z}'`, `curl.exe ${Z}`, `$u = '${Z}'; Invoke-RestMethod $u`, `'${Z}' | % { iwr $_ }`,
    `(New-Object Net.WebClient).DownloadString('${Z}')`, `Start-Process "${Z}"`, `& "C:\\Windows\\System32\\curl.exe" ${Z}`, `if ($true) { iwr ${Z} }`,
  ], /заборонені-сайти/);
});

test('згадка адреси — не звернення: пошук, правки, коміти, офіційні джерела', () => {
  allowed('Bash', [
    'grep -rn "zakon.rada.gov.ua" src', `rg ${Z} docs`, `sed -i 's#http://zakon.rada.gov.ua#https://zakon.rada.gov.ua#' README.md`, `git commit -m "Посилання на ${Z}; curl не вживаємо"`,
    `cat > src/x.js <<'EOF'\nconst r = await fetch('${Z}');\ncurl ${Z}\nEOF`, `git commit -m "$(cat <<'EOF'\nОб'єкт: curl ${Z}\nEOF\n)"`, `echo "${Z}"`, `node -e "console.log('${Z}')"`,
    'curl -A OpenData https://data.rada.gov.ua/laws/card/435-15.json', `curl -A OpenData https://data.rada.gov.ua/x.txt | grep zakon.rada.gov.ua`, 'curl https://publications.europa.eu/webapi/rdf/sparql',
    `node -e "console.log(client.requests.length, t.includes('${Z}'))"`, `node - <<'EOF'\nconst s = t.replace('curl', '${Z}');\nEOF`,
    'curl https://api.github.com/x && grep -c eur-lex.europa.eu README.md', 'npm test', 'node --test test/guard.test.js', 'curl https://myprotocol.uaid.example/x', `# curl ${Z}\nls`,
  ]);
  allowed('PowerShell', [`Select-String -Path src\\*.js -Pattern 'zakon.rada.gov.ua'`, `Write-Output "${Z}"`, 'npm.cmd test', 'Get-Content C:\\proj\\README.md', `git commit -m @'\nПосилання ${Z}\n'@`]);
});

test('WebFetch і браузер: за адресою сторінки, а не за текстом запиту', () => {
  const web = (url, tool = 'WebFetch', x = {}) => check({ tool_name: tool, tool_input: { url, prompt: 'порівняй із zakon.rada.gov.ua', ...x }, cwd: HOME }, NO_CONFIG);
  for (const u of [Z, 'zakon.rada.gov.ua/laws', 'http://ZAKON4.rada.gov.ua', 'https://ips.ligazakon.net/x', 'https://eur-lex.europa.eu/x']) assert.match(String(web(u)), /правила 2, 3 і 5/, u);
  assert.match(String(web(Z, 'mcp__Claude_Browser__navigate')), /правила 2, 3 і 5/);
  assert.match(String(check({ tool_name: 'mcp__Claude_Browser__browser_batch', tool_input: { actions: [{ name: 'navigate', input: { url: Z } }] }, cwd: HOME }, NO_CONFIG)), /правила 2, 3 і 5/);
  for (const u of ['https://data.rada.gov.ua/x', 'https://nodejs.org/api', 'https://github.com/search?q=zakon.rada.gov.ua']) assert.equal(web(u), null, u);
  assert.match(String(check({ tool_name: 'WebFetch', tool_input: {}, cwd: HOME }, NO_CONFIG)), /не видно адреси/);
});

test('git add: private/ і -f — заборонено, зокрема з Windows-шляхами', () => {
  blocked('Bash', [
    'git add private/notes.md', 'git add ./private', 'git add -- private/x', 'git add -f docs/x.md', 'git add --force x', 'git add -Af', 'git add -vf x', 'git stage private/x', 'cd src && git add ../private/x',
    'git -C /c/proj/server add private/x', 'git add "C:\\proj\\server\\private\\x.docx"', 'git add C:/proj/server/private/x', 'git add :/private/x', 'git status && git add README.md private/x', 'git add "Private/x"',
  ], /службова-тека/);
  blocked('PowerShell', ['git add private\\notes.md', 'git add .\\private\\', 'git.exe add "C:\\proj\\server\\private\\x.docx"', 'git add -f docs\\x.md'], /службова-тека/);
  allowed('Bash', ['git add src test', 'git add -A', 'git add .', 'git add docs/private-notes.md', 'git commit -m "git add -f private/x"', 'grep -f list.txt x', 'git add -- -f.md', 'ls private', 'git diff -- private']);
  allowed('PowerShell', ['git add src\\server.js', 'git add .github\\ISSUE_TEMPLATE\\zadacha.md']);
});

test('обійти хук перевірки на витоки не можна', () => {
  blocked('Bash', ['git commit --no-verify -m x', 'git commit -n -m x', 'git commit -anm x', 'git push --no-verify', 'git -c core.hooksPath=/dev/null commit -m x', 'git config core.hooksPath /tmp', 'git commit --no-veri -m x'], /обхід-хуків/);
  allowed('Bash', ['git commit -m "-n"', 'git commit -am "x"', 'git commit -mn', 'git push -n', 'git log -n 3', 'git commit -m "без --no-verify"', 'git config --get core.hooksPath']);
});

// Шаблони — вигадані; справжні лежать поза репозиторієм.
const patterns = file('patterns.txt', '# коментар\n\nсекретне-відомство\n');
const cfg = file('cfg.json', JSON.stringify({ leakPatterns: patterns, reportsDir: path.join(tmp, 'reports') }));
const ENV = { ...NO_CONFIG, RADA_GATE_CONFIG: cfg };
const S = (p) => p.replace(/\\/g, '/');

test('тексти для GitHub і описи комітів перевіряються на службові відомості', () => {
  const bad = S(file('bad.md', 'Опис.\nЦе для секретне-відомство.\n'));
  const good = S(file('good.md', 'Опис без зайвого.\n'));
  blocked('Bash', [
    `gh issue create --title x --body-file ${bad}`, `gh issue comment 4 --body-file "${bad}"`, `gh pr create --draft --title "секретне-відомство" --body-file ${good}`, `gh pr edit 4 --body-file=${bad}`, `gh pr review 4 --comment -F ${bad}`,
    'gh issue comment 4 --body "про секретне-відомство"', `S="${S(tmp)}"; gh issue edit 94 --body-file "$S/bad.md"`, `cd ${S(tmp)} && gh issue edit 94 --body-file bad.md`, `gh release create v1 --notes-file ${bad}`,
    'gh api repos/o/r/issues/4/comments -f body="секретне-відомство"', `gh api repos/o/r/issues/4/comments -F body=@${bad}`, `gh issue comment 4 --body-file - <<'EOF'\nсекретне-відомство\nEOF`,
  ], /службовими відомостями \(шаблон у рядку 3/, {}, ENV);
  blocked('Bash', ['git commit -m "для секретне-відомство"', `git commit -F ${bad}`, `git commit -F${bad}`, `git commit -aF ${bad}`, `git commit -m "$(cat <<'EOF'\nсекретне-відомство\nEOF\n)"`], /опис коміту.*рядку 3/, {}, ENV);
  blocked('Bash', ['gh issue create --title x --body-file немає.md', `printf x > ${good}; gh issue create --title x --body-file ${good}`, `node make.mjs && gh pr create --body-file ${good}`, `cat ${good} | gh issue comment 4 --body-file -`], /не вдалося прочитати|окремою командою|не видно/, {}, ENV);
  for (const c of [`gh issue create --title x --body-file ${bad}`]) assert.doesNotMatch(String(run('Bash', c, {}, ENV)), /секретне-відомство/, 'сам збіг не показуємо');
  allowed('Bash', [`gh issue create --title x --body-file ${good}`, `gh pr create --draft --title x --body-file ${good}`, 'gh issue list', 'gh pr view 4', 'gh api repos/o/r/issues/4', 'git commit -m "звичайний опис"', 'grep секретне-відомство x'], {}, ENV);
  // Файл шаблонів названо, але його немає — не перевірено, отже не можна. Не налаштовано взагалі (чужий комп'ютер) — не заважаємо.
  blocked('Bash', ['gh issue comment 4 --body x', 'git commit -m x'], /не вдалося прочитати шаблони/, {}, { RADA_GATE_CONFIG: file('cfg2.json', JSON.stringify({ leakPatterns: path.join(tmp, 'нема.txt') })) });
  blocked('Bash', ['gh issue comment 4 --body x', 'git commit -m x'], /не вдалося прочитати шаблони/, {}, { RADA_GATE_CONFIG: file('cfg3.json', '{ пошкоджено') });
  blocked('Bash', ['gh issue comment 4 --body x'], /не вдалося прочитати шаблони/, {}, { RADA_GATE_CONFIG: file('cfg4.json', JSON.stringify({ leakPatterns: file('порожній.txt', '') })) });
  allowed('Bash', ['gh issue comment 4 --body x', 'git commit -m x']);
});

test('текст, якого з команди не видно, на GitHub не йде', () => {
  const f = S(file('hidden.md', 'секретне-відомство\n'));
  blocked('Bash', [
    `gh issue comment 4 --body "$(cat ${f})"`, `gh issue create --title x --body "$(< ${f})"`, `gh api repos/o/r/issues/4/comments -f body="$(cat ${f})"`, `git commit -m "$(cat ${f})"`,
    `B=$(cat ${f}); gh issue comment 4 --body "$B"`, 'gh issue comment 4 --body "$BODY"', `gh issue comment 4 --body "\`cat ${f}\`"`,
    `gh issue comment 4 --body "$(cat <<EOF\n$(cat ${f})\nEOF\n)"`, `B=$(cat ${f}); gh issue comment 4 --body-file - <<EOF\n$B\nEOF`, `git commit -F - <<EOF\n$(cat ${f})\nEOF`, 'gh issue comment 4 --body "Текст: $BODY"',
  ], /не видно, який текст/, {}, ENV);
  blocked('PowerShell', [`gh issue comment 4 --body (Get-Content ${f} -Raw)`, `$b = Get-Content ${f} -Raw; gh issue comment 4 --body $b`, `gh issue comment 4 --body @"\n$(Get-Content ${f} -Raw)\n"@`], /не видно, який текст/, {}, ENV);
  allowed('Bash', [`gh issue comment 4 --body "$(cat <<'EOF'\nЗвичайний текст із 5 $ і \`кодом\`\nEOF\n)"`, 'gh issue comment 4 --body "Коштує $5"', `gh pr create --head "$(git branch --show-current)" --title x --body-file ${S(file('ok.md', 'текст'))}`, `gh pr edit "$(gh pr view --json number -q .number)" --body-file ${S(file('ok.md', 'текст'))}`, `gh issue comment 4 --body-file - <<EOF\nПростий текст за 5 $\nEOF`, 'git commit -m "Версія $(git rev-parse --short HEAD)"', 'T="Назва"; gh issue create --title "$T" --body "текст"'], {}, ENV);
});

test('коміт у репозиторії без GitHub за шаблонами не перевіряється', () => {
  const local = path.join(tmp, 'local');
  fs.mkdirSync(local);
  execFileSync('git', ['init', '-q'], { cwd: local });
  allowed('Bash', [`git -C ${S(local)} commit -m "секретне-відомство"`, `cd ${S(local)} && git commit -m "секретне-відомство"`], {}, ENV);
  blocked('Bash', ['git commit -m "секретне-відомство"'], /опис коміту/, {}, ENV);
});

test('ролі: reviewer лише читає, implementer не комітить; головної сесії це не стосується', () => {
  const r = { agent_type: 'reviewer' };
  allowed('Bash', ['git diff origin/main...HEAD', 'git -C /c/x log --oneline -5', 'git show origin/main:src/server.js | head -50', 'git diff main...HEAD --stat 2>/dev/null', 'cat src/server.js | wc -l', 'git grep -n x'], r);
  blocked('Bash', ['npm test', 'git commit -m x', 'git checkout main', 'git diff > x.patch', 'git diff --output=x', 'node -e "1"', 'rm x', 'sed -i s/a/b/ x', 'git diff && git push', 'echo $(rm x)'], /reviewer-лише-читає/, r);
  const i = { agent_type: 'implementer' };
  allowed('Bash', ['npm test', 'node --test test/x.test.js', 'git diff', 'git status --short'], i);
  blocked('Bash', ['git commit -m x', 'git push', 'git switch -c y', 'git stash', 'gh pr create'], /implementer-без-комітів/, i);
  allowed('Bash', ['git switch -c y', 'git stash', 'git push origin factory-stage1', 'gh pr merge 4']);
});

test('стратег пише лише рамку, рішення і службовий контекст; не зливає і не випускає', () => {
  const COPY = path.join(HOME, '.claude', 'worktrees', 'rishennia-x'); // окрема робоча копія: .git у ній — файл
  fs.mkdirSync(path.join(COPY, 'src'), { recursive: true });
  fs.writeFileSync(path.join(COPY, '.git'), 'gitdir: ../../../.git/worktrees/rishennia-x\n');
  const edit = (root, p, x = { agent_type: 'strategist' }) => check({ tool_name: 'Edit', tool_input: { file_path: path.join(root, p) }, cwd: HOME, ...x }, NO_CONFIG);
  const docs = ['docs/PRODUCT.md', 'docs/decisions/2026-12-16-x.md'];
  const priv = ['private/STRATEGY.md', 'private/strateg/zadacha.md'];
  for (const p of docs) { assert.equal(edit(COPY, p), null, p); assert.match(String(edit(HOME, p)), /в окремій робочій копії/, p); }
  for (const p of priv) { assert.equal(edit(HOME, p), null, p); assert.match(String(edit(COPY, p)), /лише в основній теці/, p); }
  for (const p of ['src/server.js', 'CLAUDE.md', 'ROADMAP.md', 'NEXT.md', 'docs/FACTORY.md', 'docs/decisions/a/b.md', '.claude/settings.json', 'private/notes.md', 'docs/PRODUCT.md.bak']) {
    for (const root of [HOME, COPY]) { assert.match(String(edit(root, p)), /стратег-межі/, p); assert.equal(edit(root, p, {}), null, `головна сесія: ${p}`); }
  }
  const s = { agent_type: 'strategist', cwd: COPY };
  blocked('Bash', [
    'gh pr merge 4', 'gh pr merge 4 --squash', 'gh pr -R o/r merge 4', 'gh -R o/r pr merge 4', 'gh pr ready 4', 'gh pr close 4', 'gh pr create --title x --body-file f', 'gh api -X PUT repos/o/r/pulls/4/merge', 'gh api repos/o/r/issues -f title=x',
    'gh release create v1', 'gh issue close 3', 'gh workflow run x', 'git push', 'git push origin main', 'git push origin HEAD:main', 'git push -u origin rishennia-x:main', 'git push --force origin rishennia-x', 'git merge x', 'git reset --hard',
    'git rebase main', 'echo x > src/a.js', 'rm src/a.js', 'cp docs/decisions/a.md README.md', 'cp -t src docs/decisions/a.md', 'npm version 9.9.9', `node -e "require('fs').writeFileSync('src/a.js','')"`,
  ], /стратег-межі/, s);
  blocked('Bash', ['sed -i s/a/b/ CLAUDE.md'], /не змінює цей файл: CLAUDE\.md/, s);
  blocked('Bash', ['echo x > docs/PRODUCT.md', 'cp docs/decisions/a.md docs/PRODUCT.md', 'sed -i s/a/b/ docs/PRODUCT.md', 'cd docs && cat a > PRODUCT.md'], /лише інструментом Edit/, s);
  allowed('Bash', [
    'gh issue list --state open', 'gh issue view 3 --json body', 'gh issue edit 3 --remove-label потрібна-людина', 'gh pr list', 'gh release list', 'git log --oneline -5', 'git fetch origin', 'git add docs/decisions', 'git push -u origin rishennia-2026-12-16-x',
    "sed -i 's/погоджено/замінено/' docs/decisions/2026-12-16-x.md", 'ls -t ../../../private/night-reports', 'echo x > ../../../private/strateg/a.md', 'cp .github/ISSUE_TEMPLATE/zadacha.md ../../../private/strateg/z.md',
    'git worktree add .claude/worktrees/rishennia-y -b rishennia-y --no-track origin/main',
  ], s);
});

test('нічна зміна: лише чернетка PR з гілки night/*, яка пройшла ворота і не чіпає правил', () => {
  const wt = path.join(tmp, 'wt');
  const main = path.join(tmp, 'main');
  fs.mkdirSync(main);
  const gitIn = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const git = (...a) => gitIn(wt, ...a);
  gitIn(main, 'init', '-q', '-b', 'main');
  gitIn(main, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
  fs.writeFileSync(path.join(main, '.gitignore'), 'private/\n');
  fs.writeFileSync(path.join(main, 'CLAUDE.md'), 'правила\n');
  gitIn(main, 'add', '-A'); gitIn(main, 'commit', '-q', '-m', 'a'); gitIn(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  gitIn(main, 'worktree', 'add', '-q', '-b', 'night/4-dovidka', wt); // нічна зміна працює в окремій робочій копії
  fs.mkdirSync(path.join(wt, 'src'));
  fs.writeFileSync(path.join(wt, 'src', 'a.js'), '1\n'); git('add', '-A'); git('commit', '-q', '-m', 'b');
  const body = S(file('night.md', 'Опис\n'));
  const x = { cwd: wt };
  const PUSH = 'git push -u origin night/4-dovidka';
  const PR = `gh pr create --draft --base main --title "Довідка" --body-file ${body}`;
  const results = path.join(tmp, 'reports', 'results.jsonl');
  const gate = (r) => { fs.mkdirSync(path.dirname(results), { recursive: true }); fs.appendFileSync(results, `${JSON.stringify({ head: git('rev-parse', 'HEAD'), dirty: false, baseRef: null, code: 0, ...r })}\n`); };

  allowed('Bash', [PUSH, PR, 'gh pr merge 4', 'npm version patch'], x, ENV); // вдень ці обмеження не діють
  fs.mkdirSync(path.join(wt, 'private', 'night'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'private', 'night', 'active'), '');

  blocked('Bash', [PUSH, PR], /немає пройдених воріт/, x, ENV);
  gate({ code: 1 }); blocked('Bash', [PUSH, PR], /немає пройдених воріт/, x, ENV);
  gate({ dirty: true }); blocked('Bash', [PUSH, PR], /немає пройдених воріт/, x, ENV);
  gate({ baseRef: 'v0.4.4' }); blocked('Bash', [PUSH, PR], /немає пройдених воріт/, x, ENV);
  gate({}); allowed('Bash', [PUSH, PR], x, ENV);
  gate({ code: 2 }); blocked('Bash', [PUSH, PR], /немає пройдених воріт/, x, ENV);
  gate({}); allowed('Bash', [PUSH, PR], x, ENV);

  blocked('Bash', ['git push', 'git push origin main', 'git push origin HEAD:main', 'git push origin night/4-dovidka:main', 'git push --force origin night/4-dovidka', 'git push origin +night/4-dovidka', 'git push --all', 'git merge main', 'git tag v9'], /ніч-push/, x, ENV);
  blocked('Bash', ['gh pr merge 4', 'gh pr ready 4', 'gh release create v9 --notes x', 'gh issue close 4', 'gh issue edit 4 --body x', 'gh issue edit 4 --remove-label можна-вночі', 'gh issue comment 4 --body x', 'gh api -X PUT repos/o/r/pulls/4/merge', 'gh workflow run release.yml', PR.replace(' --draft', ''), 'gh pr create --draft --fill'], /ніч-gh/, x, ENV);
  // Збірка: лише гілка nightly/<дата> з пройденими воротами; закрити й виправити опис можна лише в неї.
  const NIGHTLY = 'nightly/2026-12-17';
  const build = [`git push -u origin ${NIGHTLY}`, `gh pr create --draft --base main --head ${NIGHTLY} --title "Збірка" --body-file ${body}`];
  blocked('Bash', build, /немає гілки/, x, ENV);
  git('branch', NIGHTLY); allowed('Bash', [...build, `gh pr edit ${NIGHTLY} --title "Збірка" --body-file ${body}`, `gh pr close ${NIGHTLY}`], x, ENV);
  git('switch', '-q', NIGHTLY); git('commit', '-q', '--allow-empty', '-m', 'ще'); git('switch', '-q', 'night/4-dovidka');
  blocked('Bash', build, /немає пройдених воріт/, x, ENV);
  blocked('Bash', [`gh pr create --base main --head ${NIGHTLY} --title "Збірка" --body-file ${body}`, `git push --force origin ${NIGHTLY}`, `git push origin ${NIGHTLY}:main`, 'git push -u origin nightly', 'git push -u origin nightly/x', `gh pr merge ${NIGHTLY}`, `gh pr ready ${NIGHTLY}`,
    'gh pr close 4', 'gh pr close night/4-dovidka', `gh pr close ${NIGHTLY} --delete-branch`, `gh pr close ${NIGHTLY} 4`, `gh pr edit 4 --title "x" --body-file ${body}`, `gh pr edit ${NIGHTLY} --base x --body-file ${body}`, `gh pr edit ${NIGHTLY} --title x --body y`], /ніч-/, x, ENV);

  blocked('Bash', ['npm version patch', 'npm install left-pad', 'npm publish', 'npx x'], /ніч-npm/, x, ENV);
  blocked('Bash', ['curl -A OpenData https://data.rada.gov.ua/laws/card/435-15.json', 'node bin/cli.js --check'], /ніч-портал/, x, ENV);
  blocked('Bash', ['echo "[]" > /c/x/private/gate-reports/confirmed.json', 'rm private/night/active', 'cp a confirmed.json'], /ніч-підтвердження|ніч-файли/, x, ENV);
  allowed('Bash', ['npm ci', 'npm run gate -- --jobs 3', 'git switch --detach', 'rm private/night/pr-4.md', 'rm src/b.js', 'node scripts/night.mjs report private/night/zvit.json', 'npm test', 'npm run gate', 'git fetch origin', 'git commit -m "Зміна"', `gh issue comment 4 --body-file ${body}`, 'gh issue edit 4 --add-label потрібна-людина', 'gh pr list', 'node scripts/night.mjs pick', 'git remote -v', 'git tag -l', 'git config user.name', 'git config --get user.name',
    "cat > private/night/c.md <<'EOF'\nЗапис додають у confirmed.json, файл private/night/active не чіпаємо\nEOF", 'grep -c key ../gate-reports/confirmed.json'], x, ENV);
  blocked('Bash', ["node - <<'EOF'\nfs.writeFileSync('x/confirmed.json', '[]')\nEOF", 'sed -i s/a/b/ confirmed.json'], /ніч-підтвердження/, x, ENV);
  blocked('Bash', ['git remote set-url origin x', 'git config user.name x'], /ніч-push/, x, ENV);

  // Захищене — і для команд, що пишуть чи видаляють, зокрема в основній теці та через «cd».
  const M = S(main);
  blocked('Bash', [
    'rm -rf private/night', 'rm -f private/night/*', 'cd private/night && rm -f *', 'rm -rf private', 'git clean -fdx', 'mv private/night /tmp/x', `cd ${S(path.join(tmp, 'reports'))} && echo '{}' >> results.jsonl`, `echo x > ${S(path.join(tmp, 'reports', 'нове.md'))}`,
    "sed -i 's/a/b/' scripts/gate.mjs", 'echo x >> CLAUDE.md', 'cp x.json .claude/settings.json', `sed -i s/a/b/ ${M}/.claude/hooks/guard.mjs`, `rm -rf ${M}/.claude`, 'tee .gitignore < x', 'echo "{}" > ~/.ua-legislation-gate.json',
  ], /ніч-підтвердження|ніч-файли/, x, ENV);
  blocked('PowerShell', ['Set-Content CLAUDE.md x', 'Remove-Item -Recurse private\\night', "'x' | Out-File .claude\\settings.json", 'Copy-Item a .github\\x.yml'], /ніч-файли/, x, ENV);
  allowed('PowerShell', [`Get-Content ${path.join(tmp, 'reports', 'звіт.md')}`], x, ENV);

  // Edit і Write — тими самими межами.
  const write = (p, y = x) => check({ tool_name: 'Write', tool_input: { file_path: p }, ...y }, ENV);
  for (const p of ['CLAUDE.md', '.gitignore', '.claude/settings.json', 'scripts/gate.mjs', 'scripts/retro.mjs', 'scripts/eval-search.mjs', 'package.json', 'docs/PRODUCT.md', 'docs/decisions/2026-12-16-x.md', 'private/x.md']) assert.match(String(write(path.join(wt, p))), /ніч-файли/, p);
  for (const p of [path.join(tmp, 'reports', 'confirmed.json'), path.join(wt, 'private', 'night', 'active'), 'C:\\proj\\private\\gate-reports\\results.jsonl']) assert.match(String(write(p)), /ніч-підтвердження/, p);
  for (const p of ['src/a.js', 'test/a.test.js', 'README.md', 'private/night/pr.md']) assert.equal(write(path.join(wt, p)), null, p);
  assert.equal(write(path.join(HOME, 'CLAUDE.md'), { cwd: HOME }), null, 'удень — без обмежень');
  assert.match(String(check({ tool_name: 'mcp__UA_Legislation____get_act_text', tool_input: { nreg: '1' }, ...x }, ENV)), /ніч-портал/);

  // Нічна сесія лишається нічною і в іншій теці; інші сесії там — звичайні.
  allowed('Bash', ['node scripts/night.mjs pick'], { cwd: main, session_id: 'den-1' }, ENV); // переглянути чергу в основній теці — ще не ніч
  allowed('Bash', ['node scripts/night.mjs pick'], { ...x, session_id: 'nich-1' }, ENV);
  const merge = (re) => (re ? blocked : allowed)('Bash', ['gh pr merge 4'], ...(re ? [re] : []), { cwd: HOME, session_id: 'nich-1' }, ENV);
  merge(/ніч-gh/);
  allowed('Bash', ['gh pr merge 4'], { cwd: HOME, session_id: 'den-1' }, ENV);
  blocked('Bash', [`gh issue comment 4 --body-file ${body}`], /шаблонів не налаштовано/, x, NO_CONFIG);

  fs.writeFileSync(path.join(wt, 'CLAUDE.md'), 'нові правила\n'); git('commit', '-q', '-am', 'c'); gate({});
  blocked('Bash', [PUSH, PR], /не змінює ці файли: CLAUDE\.md/, x, ENV);
  git('mv', 'CLAUDE.md', 'src/правила.md'); git('commit', '-q', '-m', 'd'); gate({});
  blocked('Bash', [PUSH], /не змінює ці файли: CLAUDE\.md/, x, ENV); // перейменування — теж зміна

  const old = new Date(Date.now() - 13 * 3_600_000);
  fs.utimesSync(path.join(wt, 'private', 'night', 'active'), old, old);
  allowed('Bash', ['gh pr merge 4'], x, ENV); // забута позначка не блокує день
  fs.rmSync(path.join(wt, 'private', 'night', 'active'));
  merge(/ніч-gh/); // зникла позначка зміни не завершує
  fs.writeFileSync(path.join(wt, 'private', 'night', 'done'), '');
  fs.utimesSync(path.join(wt, 'private', 'night', 'done'), new Date(Date.now() + 1000), new Date(Date.now() + 1000));
  merge(null); // завершив report
});

test('сам хук: код 2 і пояснення в stderr; незрозумілий вхід — теж заборона', () => {
  const hook = (input) => spawnSync(process.execPath, [path.join(REPO, '.claude/hooks/guard.mjs')], { input, encoding: 'utf8', env: { ...process.env, ...NO_CONFIG } });
  const bad = hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: `curl ${Z}` }, cwd: HOME }));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^Заборонено: до цього сайту/);
  const good = hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: HOME }));
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stderr, '');
  assert.equal(hook('не json').status, 2);
});
