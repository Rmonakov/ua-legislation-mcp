// Переліки «а) …: / 1) …: / а) …» з відомою будовою (#198, генератор — list-generator.js). Сервер каже «є» лише про справжній елемент і з його
// власним текстом, «немає» — лише про той, якого немає; коли з тексту не видно, чий пункт, — «неоднозначно».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomArticle, randomFrom } from './list-generator.js';
import { locate, parseStructure } from '../src/structure.js';

test('вкладені переліки з виключеними пунктами: жодного хибного «є» і хибного «немає»', () => {
  const rnd = randomFrom(198);
  let found = 0;
  let real = 0;
  for (let i = 0; i < 1500; i++) {
    const { text, truth, loose } = randomArticle(rnd);
    const doc = parseStructure(text);
    for (const t of truth) {
      const r = locate(doc, t.ref);
      const why = `${t.ref}\n${r.found ? r.text : r.error}\n\n${text}`;
      if (t.lines) real++;
      if (!r.found) {
        assert.ok(!t.lines || r.ambiguous, `хибне «немає»: ${why}`);
        continue;
      }
      assert.ok(t.lines, `хибне «є»: ${why}`);
      // Рядок без номера посеред переліку: до пункту він належить чи до підпункту, не видно й людині — звіряємо його лише в частині.
      const own = (lines) => (t.part ? lines : lines.filter((l) => !loose.has(l))).join('\n');
      assert.equal(own(r.text.split('\n').map((l) => l.replace(/^\{[^}]*\}\s*/, ''))), own(t.lines), why);
      found++;
    }
  }
  // Обережність не має перетворитися на суцільне «неоднозначно».
  assert.ok(found / real > 0.85, `знайдено лише ${Math.round((found / real) * 100)} % справжніх елементів`);
});
