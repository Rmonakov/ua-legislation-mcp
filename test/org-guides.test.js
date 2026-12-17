// Методики органу з теки адміністратора (RADA_GUIDES_DIR): видаються через get_guide лише з цього сервера.
// Приклад методики — вигаданий.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadExtraGuides, guideText, extraGuidesInstruction } from '../src/guides.js';
import { loadConfig } from '../src/config.js';
import { feedbackInstruction } from '../src/feedback.js';
import { SERVER_INSTRUCTIONS } from '../src/server.js';
import { startFakeRada } from './fake-rada.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
let fake;
let tmp;
before(async () => {
  fake = await startFakeRada();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-guides-'));
});
after(async () => {
  await fake.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const SAMPLE = [
  '---',
  'name: "zrazok-forma"',
  'description: "Використовуй, коли готуєш висновок Вигаданого відомства: форма з розділами «Суть» і «Позиція»."',
  '---',
  '',
  '# Висновок Вигаданого відомства (зразок форми)',
  '',
  '> Допоміжний інструмент; не офіційний документ і не замінює фахової перевірки.',
  '',
  'ВИСНОВОК Вигаданого відомства до проєкту «[назва]»',
  '',
].join('\r\n');

function guidesDir(files) {
  const dir = fs.mkdtempSync(path.join(tmp, 'g-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

test('теку методик прочитано: назва — з теки, заголовок — з тексту, опис — з YAML; зайве пропущено', () => {
  const dir = guidesDir({
    'zrazok-forma/SKILL.md': SAMPLE,
    'vysnovok/SKILL.md': '# Підміна вбудованої\n', // вбудована тема — не підміняється
    'Погана Назва/SKILL.md': '# x\n',
    'porozhnia/SKILL.md': '---\nname: x\n---\n',
    'bez-skill/README.md': 'не методика',
    'velyka/SKILL.md': `# Велика\n${'а'.repeat(300 * 1024)}`,
    'okremyi-fail.md': '# файл, а не тека',
  });
  const logs = [];
  const extras = loadExtraGuides(dir, { log: (m) => logs.push(m) });
  assert.deepEqual(extras.map((g) => g.topic), ['zrazok-forma']);
  const [g] = extras;
  assert.equal(g.title, 'Висновок Вигаданого відомства (зразок форми)');
  assert.match(g.description, /^Використовуй, коли готуєш висновок Вигаданого відомства: форма з розділами «Суть» і «Позиція»\.$/);
  assert.ok(g.body.startsWith('# Висновок'), 'без заголовка YAML');
  assert.ok(!g.body.includes('\r'));
  assert.ok(logs.some((m) => /«vysnovok» пропущено/.test(m)), 'про вбудовану тему — у журнал');
  assert.ok(logs.some((m) => /«Погана Назва» пропущено/.test(m)));
  assert.ok(logs.some((m) => /«velyka» пропущено/.test(m)));
  // Багаторядковий опис YAML (description: >) і задовгий опис.
  const multi = loadExtraGuides(
    guidesDir({
      'bagatoriadkova/SKILL.md': '---\nname: x\ndescription: >\n  Перший рядок опису\n  і другий.\n---\n# Назва\nТекст\n',
      'dovga/SKILL.md': `---\ndescription: "${'д'.repeat(2000)}"\n---\n# Назва\nТекст\n`,
    }),
  );
  assert.equal(multi.find((x) => x.topic === 'bagatoriadkova').description, 'Перший рядок опису і другий.');
  assert.ok(multi.find((x) => x.topic === 'dovga').description.length <= 600);
  // Немає теки або не задано — порожньо, без винятку.
  assert.deepEqual(loadExtraGuides(path.join(dir, 'nema')), []);
  assert.deepEqual(loadExtraGuides(''), []);
});

test('тексти get_guide і інструкцій: методика органу має перевагу щодо форми; загальна підказує про неї', () => {
  const extras = loadExtraGuides(guidesDir({ 'zrazok-forma/SKILL.md': SAMPLE }));
  const own = guideText('zrazok-forma', extras);
  assert.match(own, /^Методика органу: Висновок Вигаданого відомства \(зразок форми\) \(topic "zrazok-forma"; додав адміністратор цього сервера\)\./);
  assert.match(own, /дотримуйся цієї/);
  assert.ok(own.includes('npa-vysnovok → get_guide(topic: "vysnovok")'));
  assert.ok(own.includes('ВИСНОВОК Вигаданого відомства'));
  const general = guideText('vysnovok', extras);
  assert.match(general, /На цьому сервері є також методики органу \(форма документа, усталені формулювання\): «zrazok-forma» — Висновок Вигаданого відомства/);
  assert.doesNotMatch(guideText('vysnovok'), /методики органу/, 'без теки — як раніше');
  assert.equal(guideText('nema', extras), null);
  const note = extraGuidesInstruction(extras);
  assert.match(note, /^Методики органу на цьому сервері \(додав адміністратор\)\./);
  assert.match(note, /«zrazok-forma» — Використовуй, коли готуєш висновок Вигаданого відомства/);
  assert.equal(extraGuidesInstruction([]), '');
  assert.equal(loadConfig({ RADA_GUIDES_DIR: '  ' }).guidesDir, '');
  assert.ok(path.isAbsolute(loadConfig({ RADA_GUIDES_DIR: 'guides' }).guidesDir));
});

const env = (extra) => {
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, RADA_GUIDES_DIR: _g, RADA_FEEDBACK_FILE: _f, ...rest } = process.env;
  return { ...rest, RADA_BASE_URL: fake.url, RADA_PACE_SECONDS: '0', RADA_CACHE_DIR: fs.mkdtempSync(path.join(tmp, 'c-')), ...extra };
};
const text = (r) => r.content.map((c) => c.text).join('\n');

test('stdio: методика органу в get_guide, інструкціях і стані сервера; без теки — лише вбудовані теми', async () => {
  const dir = guidesDir({ 'zrazok-forma/SKILL.md': SAMPLE });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: env({ RADA_GUIDES_DIR: dir }) }));
  try {
    assert.match(client.getInstructions(), /Методики органу на цьому сервері[\s\S]*«zrazok-forma»/);
    const { tools } = await client.listTools();
    const guide = tools.find((t) => t.name === 'get_guide');
    assert.deepEqual(guide.inputSchema.properties.topic.enum, ['vysnovok', 'perevirka', 'dzherela', 'zrazok-forma']);
    assert.match(guide.description, /методики органу на цьому сервері: «zrazok-forma»/);
    assert.match(text(await client.callTool({ name: 'get_guide', arguments: { topic: 'zrazok-forma' } })), /^Методика органу: Висновок Вигаданого відомства/);
    assert.match(text(await client.callTool({ name: 'service_status', arguments: {} })), /Методики органу \(get_guide\): zrazok-forma/);
  } finally {
    await client.close();
  }

  const plain = new Client({ name: 'test', version: '1.0.0' });
  await plain.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: env({}) }));
  try {
    assert.doesNotMatch(plain.getInstructions(), /Методики органу/);
    const { tools } = await plain.listTools();
    assert.deepEqual(tools.find((t) => t.name === 'get_guide').inputSchema.properties.topic.enum, ['vysnovok', 'perevirka', 'dzherela']);
    assert.doesNotMatch(text(await plain.callTool({ name: 'service_status', arguments: {} })), /Методики органу/);
  } finally {
    await plain.close();
  }
});

test('HTTP: нова методика діє з наступного підключення, без перезапуску; при старті — перелік', async () => {
  const dir = guidesDir({});
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [CLI, '--http', '--port', String(port)], { env: env({ RADA_GUIDES_DIR: dir }), stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  await new Promise((resolve, reject) => {
    // На завантаженому комп'ютері запуск триває довго; покинутий процес не дав би файлу тестів завершитися.
    const t = setTimeout(() => {
      child.kill();
      reject(new Error(`HTTP server did not start: ${stderr}`));
    }, 60000);
    child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.includes('Стан:')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.on('exit', (c) => {
      clearTimeout(t);
      reject(new Error(`exited ${c}: ${stderr}`));
    });
  });
  const topics = async () => {
    const c = new Client({ name: 'q', version: '1.0.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const { tools } = await c.listTools();
    await c.close();
    return tools.find((t) => t.name === 'get_guide').inputSchema.properties.topic.enum;
  };
  try {
    assert.match(stderr, /Методики органу \(get_guide\) з теки .+: немає; файли читаються без перезапуску\./);
    assert.deepEqual(await topics(), ['vysnovok', 'perevirka', 'dzherela']);
    fs.mkdirSync(path.join(dir, 'zrazok-forma'));
    fs.writeFileSync(path.join(dir, 'zrazok-forma', 'SKILL.md'), SAMPLE);
    assert.deepEqual(await topics(), ['vysnovok', 'perevirka', 'dzherela', 'zrazok-forma']);
  } finally {
    child.kill();
  }
});

// Claude Code читає лише перші 4096 знаків інструкцій сервера: усе, що далі, асистент не побачить.
const LIMIT = 4096;
const LAST_BASE_RULE = SERVER_INSTRUCTIONS.split('\n').at(-1);

/** n вигаданих методик: тема — 48 знаків (найдовша дозволена), опис — рівно 600, назва — довга. */
function longGuides(n) {
  const guides = Array.from({ length: n }, (_, i) => {
    const id = String(i + 1).padStart(2, '0');
    const description = `Вигадана методика ${id}: коли її брати. `.padEnd(590, 'опис ') + `кінець-${id}.`;
    return { topic: `metodyka-${id}-`.padEnd(48, 'x'), description, title: `Вигадана методика ${id} `.padEnd(180, 'н') };
  });
  for (const g of guides) assert.deepEqual([g.topic.length, g.description.length], [48, 600]);
  const dir = guidesDir(Object.fromEntries(guides.map((g) => [`${g.topic}/SKILL.md`, `---\ndescription: "${g.description}"\n---\n# ${g.title}\nТекст\n`])));
  return { guides, dir };
}

/** Інструкції та параметр topic інструмента get_guide — так, як їх отримує асистент. */
async function connectInfo(extra) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: env(extra) }));
  try {
    const { tools } = await client.listTools();
    return { instructions: client.getInstructions(), topic: tools.find((t) => t.name === 'get_guide').inputSchema.properties.topic };
  } finally {
    await client.close();
  }
}
const feedbackFile = () => path.join(tmp, 'feedback.jsonl');

function assertFeedbackRule(s) {
  assert.match(s, /send_feedback/);
  assert.match(s, /один раз/);
  assert.match(s, /покажи запис і надішли лише після її згоди/);
  assert.match(s, /тексту проєкту, назв документів, прізвищ і службових відомостей/);
  assert.match(s, /більше не пропонуй/);
}

test('інструкції до 4096 знаків: чотири методики з описом по 600 і відгуки — усі теми названо, описи — в get_guide', async () => {
  const { guides, dir } = longGuides(4);
  const { instructions, topic } = await connectInfo({ RADA_GUIDES_DIR: dir, RADA_FEEDBACK_FILE: feedbackFile() });
  assert.ok(instructions.length <= LIMIT, `${instructions.length} знаків`);
  assert.ok(instructions.startsWith(`${SERVER_INSTRUCTIONS}\n`), 'базові правила не скорочено');
  assert.match(LAST_BASE_RULE, /^Агрегатори/);
  for (const g of guides) {
    assert.ok(instructions.includes(g.topic), g.topic);
    assert.ok(topic.description.includes(g.description), `повний опис ${g.topic} — в описі topic`);
  }
  assert.match(instructions, /адміністратор/);
  assert.match(instructions, /в описі topic у get_guide/, 'сказано, де описи');
  assert.match(instructions, /разом із загальною/);
  assert.match(instructions, /форм[аи] й формулювання/);
  assert.doesNotMatch(instructions, /і ще \d+/, 'перелік повний');
  assertFeedbackRule(instructions);
});

test('інструкції до 4096 знаків: ті самі методики без відгуків', async () => {
  const { guides, dir } = longGuides(4);
  const { instructions, topic } = await connectInfo({ RADA_GUIDES_DIR: dir });
  assert.ok(instructions.length <= LIMIT, `${instructions.length} знаків`);
  assert.ok(instructions.startsWith(`${SERVER_INSTRUCTIONS}\n`));
  for (const g of guides) {
    assert.ok(instructions.includes(g.topic), g.topic);
    assert.ok(topic.description.includes(g.description), g.topic);
  }
  assert.doesNotMatch(instructions, /send_feedback/);
});

test('інструкції до 4096 знаків: 30 методик — сказано, скільки тем не вмістилося і де їх узяти', async () => {
  const { guides, dir } = longGuides(30);
  for (const extra of [{}, { RADA_FEEDBACK_FILE: feedbackFile() }]) {
    const { instructions, topic } = await connectInfo({ RADA_GUIDES_DIR: dir, ...extra });
    assert.ok(instructions.length <= LIMIT, `${instructions.length} знаків`);
    assert.ok(instructions.startsWith(`${SERVER_INSTRUCTIONS}\n`));
    const shown = guides.filter((g) => instructions.includes(g.topic)).length;
    assert.ok(shown > 0);
    const more = instructions.match(/і ще (\d+) — у переліку topic інструмента get_guide/);
    assert.ok(more, 'про решту сказано');
    assert.equal(Number(more[1]), 30 - shown);
    assert.deepEqual(topic.enum.slice(3), guides.map((g) => g.topic));
    if (extra.RADA_FEEDBACK_FILE) assertFeedbackRule(instructions);
  }
});

test('інструкції до 4096 знаків: одна методика з коротким описом і відгуки — опис цілий, правило про відгук коротке', async () => {
  const dir = guidesDir({ 'zrazok-forma/SKILL.md': SAMPLE });
  const { instructions, topic } = await connectInfo({ RADA_GUIDES_DIR: dir, RADA_FEEDBACK_FILE: feedbackFile() });
  assert.ok(instructions.length <= LIMIT, `${instructions.length} знаків`);
  assert.ok(instructions.startsWith(`${SERVER_INSTRUCTIONS}\n${extraGuidesInstruction(loadExtraGuides(dir))}\n`));
  assert.ok(!instructions.includes(feedbackInstruction()));
  assertFeedbackRule(instructions);
  assert.doesNotMatch(topic.description, /Використовуй, коли/, 'опис уже в інструкціях — не повторюємо');
});

test('без методик інструкції такі, як були: базові, а з відгуками — з повним правилом', async () => {
  assert.equal((await connectInfo({})).instructions, SERVER_INSTRUCTIONS);
  assert.equal((await connectInfo({ RADA_FEEDBACK_FILE: feedbackFile() })).instructions, `${SERVER_INSTRUCTIONS}\n${feedbackInstruction()}`);
});

test('складання інструкцій: за будь-якої кількості й довжини описів — у межах, і опис або тут, або в get_guide', async () => {
  const { composeInstructions } = await import('../src/server.js');
  for (const feedback of [false, true]) {
    for (let n = 1; n <= 12; n++) {
      for (let len = 0; len <= 600; len += 20) {
        const extras = Array.from({ length: n }, (_, i) => ({ topic: `tema-${i + 1}-kinets`, title: `Назва ${i + 1}`, description: 'о'.repeat(len) }));
        const { text: s, hasDescriptions } = composeInstructions(extras, { feedback });
        const at = `n=${n} len=${len} feedback=${feedback}`;
        assert.ok(s.length <= LIMIT, `${at}: ${s.length}`);
        assert.ok(s.startsWith(`${SERVER_INSTRUCTIONS}\n`), at);
        const shown = extras.filter((g) => s.includes(`«${g.topic}»`)).length;
        assert.equal(Number(s.match(/і ще (\d+)/)?.[1] || 0), n - shown, at);
        assert.equal(hasDescriptions, s.includes(extraGuidesInstruction(extras)), at);
        assert.equal(s.includes('send_feedback'), feedback, at);
      }
    }
  }
});
