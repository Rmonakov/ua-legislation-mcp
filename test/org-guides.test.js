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
  const { RADA_MCP_SECRET: _s, RADA_REQUIRE_SECRET: _r, RADA_KEYS_FILE: _k, RADA_ACCESS_LOG: _l, RADA_GUIDES_DIR: _g, ...rest } = process.env;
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
