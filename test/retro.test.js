// Ретроспектива: лічба повторень і перевірка доказів. Головне — не вигадати висновку і не дати заводику послабити власні ворота.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lastRetro } from '../scripts/lib/factory-log.mjs';
import { FINDING_KINDS, reportProblems } from '../scripts/night.mjs';
import { RETRO, proposalProblems, reportText, summarize, unknowns, whoDoes, worthAsking } from '../scripts/retro.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NOW = Date.parse('2026-12-20T10:00:00+02:00');
const f = (kind, level = 'блокує', text = 'вигаданий приклад') => ({ kind, level, text });
const task = (number, x = {}) => ({ number, title: `Задача ${number}`, result: 'pr', gate: 0, rounds: 0, blocks: 0, findings: [], ...x });
const shift = (name, start, tasks, x = {}) => ({ shift: name, start, end: start, stopped: null, skipped: [], tasks, ...x });
const A = shift('2026-12-17', '2026-12-17T01:34:00+02:00', [task(96, { rounds: 1, findings: [f('тест'), f('тест'), f('текст', 'бажано')] })], { usage: { week: { before: 10, after: 14 } } });
const B = shift('2026-12-18', '2026-12-18T14:00:00+02:00', [task(99, { findings: [f('тест')] }), task(101, { result: 'потрібна-людина', gate: 1, note: 'нові «є»' })], { skipped: [{ number: 105, reason: 'src/x.js уже змінює задача 99' }] });
const OLD = shift('2026-12-10', '2026-12-10T02:00:00+02:00', [task(80, { findings: [f('тест')] }), task(81, { findings: [f('тест')] }), task(82, { findings: [f('тест')] })]);
const sum = (x = {}) => summarize({ shifts: [OLD, A, B], prs: [], missed: [], now: NOW, ...x });
const good = (x = {}) => ({ title: 'Тест на старому коді', what: 'Новий тест має падати на старому коді.', kind: 'тест', files: ['test/a.test.js'], metric: 'тест', evidence: [{ shift: '2026-12-17', task: 96 }, { shift: '2026-12-18', task: 99 }], ...x });

test('лічба: повторення — це різні задачі, а не два зауваження до однієї; порівняння з попереднім періодом', () => {
  const d = sum();
  const t = d.findings.find((k) => k.kind === 'тест');
  assert.deepEqual([t.count, t.tasks, t.tasksBefore], [3, [96, 99], 3]);
  assert.deepEqual(d.repeated, ['тест']);
  assert.deepEqual([d.shifts.count, d.shifts.nights, d.tasks.taken, d.tasks.pr, d.tasks.share, d.tasks.weekPercent], [2, 1, 3, 2, 67, 4]);
  // Київська ніч, записана в UTC, — теж ніч.
  assert.equal(sum({ shifts: [{ ...A, start: '2026-12-16T23:34:00Z' }] }).shifts.nights, 1);
  assert.deepEqual(d.notPassed.map((x) => x.task), [101]);
  assert.deepEqual(d.waited.map((x) => x.task), [105]);
  // Попереднього періоду не було або зауважень тоді не записували — не «0».
  assert.equal(sum({ shifts: [A, B] }).findings[0].tasksBefore, null);
  assert.equal(sum({ shifts: [shift('old', OLD.start, [task(80, { findings: undefined })]), A, B] }).findings[0].tasksBefore, null);
  // Одна задача минулого тижня й одна цього — теж повторення.
  const across = sum({ shifts: [shift('old', OLD.start, [task(80, { findings: [f('текст')] })]), A] });
  assert.deepEqual(across.repeated, ['текст']);
  // Давня вада коду, яку рецензент побачив двічі, — не повторення в роботі заводика.
  assert.deepEqual(sum({ shifts: [shift('a', A.start, [task(1, { findings: [f('мовчання', 'поза-задачею')] }), task(2, { findings: [f('мовчання', 'поза-задачею')] })])] }).findings, []);
  // «Інше» двічі — це ще не та сама вада.
  const other = sum({ shifts: [shift('a', A.start, [task(1, { findings: [f('інше')] }), task(2, { findings: [f('інше')] })])] });
  assert.deepEqual(other.repeated, []);
});

test('лічба: дві спроби однієї задачі — одна задача; буденна зупинка — не зміна й не вада', () => {
  const d = sum({ shifts: [shift('a', A.start, [task(100, { result: 'не-завершено', gate: 2, note: 'x' })]), shift('b', B.start, [task(100)]), shift('c', B.start, [], { stopped: 'ніч пропущено: запуск о 9:10' }), shift('d', B.start, [task(5)], { stopped: 'ліміт підписки' })] });
  assert.deepEqual([d.tasks.taken, d.tasks.tries, d.tasks.pr, d.shifts.count, d.shifts.stopped], [2, 3, 2, 3, []]);
});

test('лічба: чисті зміни — лише з PR, про які вже вирішено, і лише після останньої пропущеної вади; GitHub мовчить — не знаємо', () => {
  assert.deepEqual(sum().clean, { shifts: 3, nights: 2 });
  // PR ще ніхто не дивився — рано казати, що вади не пропустили.
  const open = { number: 96, state: 'OPEN', headRefName: 'night/96-a' };
  const withPr = { ...A, tasks: A.tasks.map((t) => ({ ...t, pr: 'https://github.com/o/r/pull/96' })) };
  assert.equal(sum({ shifts: [withPr], prs: [open] }).clean.shifts, 0);
  assert.equal(sum({ shifts: [withPr], prs: [{ ...open, state: 'MERGED' }] }).clean.shifts, 1);
  assert.equal(sum({ shifts: [withPr], prs: [{ ...open, state: 'CLOSED', closedAt: '2026-12-19T10:00:00Z' }] }).clean.shifts, 0);
  assert.deepEqual(sum({ missed: [{ number: 130, title: 'x', createdAt: '2026-12-17T09:00:00Z' }] }).clean, { shifts: 1, nights: 0 });
  assert.deepEqual(sum({ shifts: [shift('a', A.start, [task(1, { result: 'питання' })])] }).clean, { shifts: 0, nights: 0 });
  const silent = sum({ prs: null, missed: null });
  assert.deepEqual([silent.clean, silent.rejected, silent.missed], [null, null, null]);
  assert.match(reportText([], silent, '2026-12-20'), /не порахувати: GitHub не відповів або там немає мітки/);
});

test('лічба: відхилені PR — лише закриті без злиття, із гілок зміни, за цей період', () => {
  const pr = (number, state, headRefName, closedAt) => ({ number, state, headRefName, closedAt });
  const d = sum({ prs: [pr(1, 'CLOSED', 'night/96-a', '2026-12-19T10:00:00Z'), pr(2, 'MERGED', 'night/99-a', '2026-12-19T10:00:00Z'), pr(3, 'CLOSED', 'moya', '2026-12-19T10:00:00Z'), pr(4, 'CLOSED', 'night/80-a', '2026-12-01T10:00:00Z'), { ...pr(5, 'CLOSED', 'night/97-a', '2026-12-19T10:00:00Z'), isCrossRepository: true }] });
  assert.deepEqual(d.rejected, [{ pr: 1, task: 96 }]);
});

test('агента не запускають, коли нема про що думати', () => {
  assert.equal(worthAsking(sum()), true);
  const quiet = sum({ shifts: [shift('a', A.start, [task(1, { findings: [f('текст', 'бажано')] })])] });
  assert.equal(worthAsking(quiet), false);
  assert.match(reportText([], quiet, '2026-12-20'), /нічого не повторилося/);
  // Зауважень не записували — це не «все гаразд».
  const blind = sum({ shifts: [shift('a', A.start, [task(1, { findings: undefined })])] });
  assert.match(reportText([], blind, '2026-12-20'), /записано для 0 з 1[\s\S]*сказати не можна/);
  for (const x of [{ prs: null }, { missed: null }, { shifts: [] }]) {
    const d = sum({ shifts: [shift('a', A.start, [task(1)])], ...x });
    assert.equal(worthAsking(d), false);
    assert.ok(unknowns(d).length);
    assert.doesNotMatch(reportText([], d, '2026-12-20'), /: нічого не повторилося/, JSON.stringify(Object.keys(x)));
  }
});

test('докази: лише те, що є в даних; одного випадку замало, крім пропущеної вади, відхиленого PR і зміни, що стала', () => {
  const d = sum({ missed: [{ number: 130, title: 'x', createdAt: '2026-12-19T09:00:00Z' }], prs: [{ number: 7, state: 'CLOSED', headRefName: 'night/96-a', closedAt: '2026-12-19T10:00:00Z' }], shifts: [A, { ...B, stopped: 'ворота двічі не змогли перевірити' }] });
  const said = (p) => proposalProblems([p], d).join('; ');
  assert.equal(said(good()), '');
  assert.match(said(good({ evidence: [{ shift: '2026-12-17', task: 96 }] })), /замало доказів/);
  assert.match(said(good({ evidence: [{ shift: '2026-12-17', task: 96 }, { shift: '2026-12-17', task: 96 }] })), /замало доказів/);
  assert.match(said(good({ evidence: [{ shift: '2026-12-17', task: 96 }, { shift: '2026-12-17', task: 500 }] })), /доказу немає в даних/);
  for (const e of [{ issue: 130 }, { pr: 7 }, { shift: '2026-12-18' }]) assert.equal(said(good({ evidence: [e] })), '', JSON.stringify(e));
  for (const e of [{ issue: 131 }, { pr: 8 }, { shift: '2026-12-17' }]) assert.notEqual(said(good({ evidence: [e] })), '', JSON.stringify(e));
  // Буденна зупинка доказом не є.
  const calm = sum({ shifts: [A, { ...B, stopped: 'ліміт підписки: 82 %' }] });
  assert.notEqual(proposalProblems([good({ evidence: [{ shift: '2026-12-18' }] })], calm).length, 0);
  // Повторення — це те саме зауваження, а не просто дві задачі, які десь згадано.
  assert.match(said(good({ evidence: [{ shift: '2026-12-17', task: 96 }, { shift: '2026-12-18', task: 101 }] })), /там немає зауваження «тест»/);
  assert.match(said(good({ metric: 'мовчання' })), /там немає зауваження «мовчання»/);
  assert.match(said(good({ evidence: [{ shift: '2026-12-17', task: 96 }, { shift: '2026-12-17', task: '96' }] })), /доказу немає в даних/);
  assert.match(said(good({ metric: null, evidence: [{ shift: '2026-12-17', task: 96 }, { shift: '2026-12-18', task: 105 }] })), /замало доказів/); // одна перероблялася, інша чекала
  for (const file of ['../../x', './scripts/gate.mjs', 'a/../scripts/gate.mjs', '.claude', 'scripts/lib', 'docs/decisions', 'scripts/', '/etc/x.y']) assert.match(said(good({ files: [file] })), /files/, file);
  for (const file of ['.gitignore', '.claude/hooks/guard.mjs', 'CLAUDE.md', 'test/a.test.js']) assert.doesNotMatch(said(good({ files: [file] })), /files/, file);
  assert.match(said(good({ metric: 'якість' })), /metric/);
  assert.match(said(good({ what: ' ' })), /немає поля what/);
  assert.match(said(good({ what: 'довго '.repeat(40) })), /скажіть коротше/);
  assert.match(proposalProblems(Array(RETRO.maxProposals + 1).fill(good()), d).join(), /не більше 5/);
  assert.deepEqual(proposalProblems([], d), []);
  assert.equal(proposalProblems({}, d).length, 1);
});

test('межа самополіпшення: ворота, пороги, запобіжник, ролі й сама ретроспектива — лише разом із власником', () => {
  assert.equal(whoDoes(good()), 'можна-вночі');
  for (const file of ['scripts/gate.mjs', 'scripts/lib/gate-compare.mjs', 'scripts/night.mjs', 'scripts/retro.mjs', '.claude/hooks/guard.mjs', '.claude/agents/reviewer.md', 'CLAUDE.md', 'package.json', 'docs/PRODUCT.md', 'docs/FACTORY.md', 'test/gate.test.js', 'test/guard.test.js', './scripts/gate.mjs', 'src/../scripts/lib/x.mjs', 'scripts', 'scripts/lib', '.claude', 'docs/decisions/', 'SCRIPTS/GATE.MJS', '.']) {
    assert.equal(whoDoes(good({ files: ['test/a.test.js', file] })), 'зі-мною', file);
  }
  for (const kind of ['поріг', 'інструкція']) assert.equal(whoDoes(good({ kind })), 'зі-мною', kind);
});

test('звіт: до 15 рядків, із доказами й тим, хто робитиме', () => {
  const list = [good(), good({ title: 'Поріг', kind: 'поріг', files: ['scripts/lib/gate-compare.mjs'] }), good(), good(), good()];
  const text = reportText(list, sum(), '2026-12-20');
  assert.ok(text.trim().split('\n').length <= 15, text);
  assert.match(text, /^# Ретроспектива 20\.12\.2026 \(за 7 днів\)/);
  assert.match(text, /До PR дійшло 2 з 3 задач \(67 %\)/);
  assert.match(text, /Поспіль без записаних пропущених вад: змін 3 з 5, нічних 2 з 2/);
  assert.match(text, /Повторюється: тест нічого не доводить — задач 2 \(попередні 7 днів — 3\)/);
  assert.match(text, /1\. Тест на старому коді\. .*Доказ: №96, №99\. Заводик зробить сам\./);
  assert.match(text, /2\. Поріг\. .*Робити разом із вами\./);
});

test('контур замкнуто: наступна ретроспектива каже, чи поменшало; не видно — так і каже', () => {
  const past = [{ date: '2026-12-13', days: 7, proposals: [{ title: 'Тест на старому коді', metric: 'тест' }, { title: 'Без міри', metric: null }], counts: { тест: 4 } }];
  const d = sum({ past });
  assert.deepEqual(d.followUp, [{ date: '2026-12-13', title: 'Тест на старому коді', metric: 'тест', then: 4, now: 2 }]);
  assert.match(reportText([], d, '2026-12-20'), /Після пропозиції 13\.12\.2026 «Тест на старому коді»: задач із цією вадою було 4, стало 2 \(чи її виконано/);
  // Минулого разу рахували за місяць або записано було не все — числа не порівнянні.
  assert.deepEqual(sum({ past: [{ ...past[0], days: 30 }] }).followUp, []);
  assert.deepEqual(sum({ past: [{ ...past[0], counts: null }] }).followUp, []);
  // Вада зникла зовсім — це й є успіх, про який варто сказати.
  assert.equal(sum({ past, shifts: [shift('a', A.start, [task(1)])] }).followUp[0].now, 0);
  assert.match(reportText([], sum({ past, shifts: [shift('a', A.start, [task(1, { findings: null })])] }), '2026-12-20'), /скільки тепер — не видно/);
});

test('загублені зауваження записують як null, а не як «не було»', () => {
  const t = { ...task(1), branch: 'night/1-a', pr: 'https://github.com/o/r/pull/9', start: A.start, end: A.start };
  const said = (x) => reportProblems({ start: A.start, end: A.start, tasks: [{ ...t, ...x }] }).join('; ');
  assert.match(said({ findings: null }), /не збереглися — null і чому в note/);
  assert.equal(said({ findings: null, note: 'розмову стиснуто, зауважень не збережено' }), '');
  assert.deepEqual(sum({ shifts: [shift('a', A.start, [task(1, { findings: null })])] }).recorded, { tasks: 0, of: 1 });
});

test('види зауважень однакові в рецензента і в скрипті', () => {
  const role = fs.readFileSync(path.join(REPO, '.claude/agents/reviewer.md'), 'utf8');
  assert.deepEqual([...role.matchAll(/`\[([^\]]+)\]`/g)].map((m) => m[1]).sort(), Object.keys(FINDING_KINDS).sort());
});

test('report: недоведене не записується; доведене — у теку поза git, сторінка «Заводик» його бачить', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-retro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = path.join(dir, 'cfg.json');
  const nightDir = path.join(dir, 'reports');
  const retroDir = path.join(dir, 'retro');
  fs.mkdirSync(retroDir);
  fs.writeFileSync(cfg, JSON.stringify({ cases: path.join(dir, 'c'), mainDir: path.join(dir, 'm'), reportsDir: path.join(dir, 'r'), minAmendments: 1, minReferences: 1, nightDir }));
  fs.writeFileSync(path.join(retroDir, 'dani.json'), JSON.stringify(sum()));
  const file = path.join(retroDir, 'propozytsii.json');
  const run = (list) => {
    fs.writeFileSync(file, JSON.stringify(list));
    return spawnSync(process.execPath, [path.join(REPO, 'scripts/retro.mjs'), 'report', file], { encoding: 'utf8', timeout: 60000, env: { ...process.env, RADA_GATE_CONFIG: cfg } });
  };
  const bad = run([good({ evidence: [] })]);
  assert.equal(bad.status, 1, bad.stdout);
  assert.deepEqual(fs.readdirSync(retroDir).sort(), ['dani.json', 'propozytsii.json']);
  const ok = run([good({ files: ['scripts/gate.mjs'] })]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /Ретроспектива/);
  assert.equal(run([]).status, 0);
  assert.equal(fs.readdirSync(retroDir).filter((x) => x.endsWith('.md')).length, 2, 'другий звіт того самого дня не затирає першого');
  assert.deepEqual(lastRetro(nightDir).proposals, []);
  assert.match(fs.readFileSync(path.join(dir, 'zavodyk', 'stan.js'), 'utf8'), /"retro":\{"date"/);
  assert.equal(lastRetro(path.join(dir, 'немає', 'reports')), null);
});
