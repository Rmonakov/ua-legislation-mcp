import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('Dockerfile: точна версія базового образу, npm ci без dev-залежностей, не root, кеш у /data', () => {
  const df = read('../Dockerfile');
  assert.match(df, /^ARG NODE_IMAGE=node:\d+\.\d+\.\d+-alpine\d+\.\d+$/m, 'базовий образ — точна версія, не тег на кшталт 22-alpine');
  assert.match(df, /^FROM \$\{NODE_IMAGE\}$/m);
  assert.match(df, /npm ci --omit=dev --ignore-scripts/);
  assert.match(df, /^USER node$/m, 'процес не від root');
  assert.match(df, /RADA_CACHE_DIR=\/data/);
  assert.match(df, /HOST=0\.0\.0\.0/);
  assert.match(df, /RADA_REQUIRE_SECRET=1/, 'без секрету контейнер не запускається');
  assert.match(df, /^RUN mkdir -p \/data \/keys && chown node:node \/data \/keys$/m, 'тека для файлу ключів належить користувачу контейнера');
  assert.match(df, /^EXPOSE 8000$/m);
  assert.match(df, /^ENTRYPOINT \["node", "bin\/cli\.js"\]$/m);
  assert.match(df, /^CMD \["--http"\]$/m);
  const instructions = df.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(instructions, /RADA_MCP_SECRET/, 'секрет не вшивається в образ');
  assert.doesNotMatch(instructions, /:latest\b/);
});

test('.dockerignore: до образу потрапляє лише код сервера (і методики skills/; без private/, test/, docs/)', () => {
  const lines = read('../.dockerignore')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  assert.equal(lines[0], '*', 'спершу виключено все');
  const allowed = lines.filter((l) => l.startsWith('!')).sort();
  assert.deepEqual(allowed, ['!LICENSE', '!bin/', '!package-lock.json', '!package.json', '!skills/', '!src/']);
});

test('реліз публікує образ лише з точною версією', () => {
  const yml = read('../.github/workflows/release.yml');
  assert.match(yml, /docker push "\$IMAGE:\$VERSION"/);
  assert.doesNotMatch(yml, /:latest\b/);
});

test('пакет .mcpb не містить файлів Docker', () => {
  const ignore = read('../.mcpbignore').split('\n');
  assert.ok(ignore.includes('/Dockerfile'));
  assert.ok(ignore.includes('/.dockerignore'));
  assert.ok(!ignore.includes('/skills/'), 'методики (skills/) потрібні інструменту get_guide');
});
