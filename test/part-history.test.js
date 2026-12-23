// Частини без номерів (#208): вигадані історії статті — закони по черзі виключають, доповнюють і змінюють частини, інколи перенумеровуючи решту.
// Справжній номер кожної частини відомий, у тексті лишаються тільки примітки, як у порталі. Номер, який сервер вважає певним, — завжди справжній.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomFrom } from './list-generator.js';
import { parseStructure } from '../src/structure.js';

const WHICH = ['', 'перша', 'друга', 'третя', 'четверта', "п'ята", 'шоста', 'сьома', 'восьма', "дев'ята", 'десята', 'одинадцята', 'дванадцята', 'тринадцята'];
const what = (n) => WHICH[n].replace(/тя$/, 'тю').replace(/ьома$/, 'ьому').replace(/а$/, 'у');
const withWhat = (n) => WHICH[n].replace(/тя$/, 'тьою').replace(/а$/, 'ою');

/** Стаття 5 після кількох законів: рядки {text, num, note, gone} у порядку тексту; num — справжній номер. */
function randomHistory(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const rows = Array.from({ length: 2 + Math.floor(rnd() * 5) }, (_, i) => ({ text: `Текст ${i + 1} картки.`, num: i + 1 }));
  let next = rows.length + 1;
  const steps = 1 + Math.floor(rnd() * 5);
  for (let s = 0; s < steps; s++) {
    const law = `№ ${100 + s}-IX від 01.02.${2006 + s}`;
    // Інколи той самий закон і виключає частину, і доповнює статтю новою.
    for (const act of rnd() < 0.3 ? ['exclude', 'add'] : [pick(['exclude', 'exclude', 'amend', 'amend', 'add'])]) {
      const live = rows.filter((r) => !r.gone);
      if (act === 'exclude' && live.length > 1) {
        const from = Math.floor(rnd() * live.length);
        const out = live.slice(from, from + (rnd() < 0.3 ? 2 : 1)).slice(0, live.length - 1);
        for (const r of out) Object.assign(r, { gone: true, note: `{Частину ${rnd() < 0.15 ? '' : `${what(r.num)} `}статті 5 виключено на підставі Закону ${law}}` });
        if (rnd() < 0.3) { // решту частин перенумеровано
          for (const r of rows.slice(rows.indexOf(out.at(-1)) + 1)) if (!r.gone) r.num -= out.length;
          next -= out.length;
        }
      } else if (act === 'amend') {
        const r = pick(live);
        r.note = `{Частина ${WHICH[r.num]} статті 5 із змінами, внесеними згідно із Законом ${law}}`;
      } else if (act === 'add') {
        rows.push({ text: `Текст ${rows.length + 1} картки.`, num: next, note: `{Статтю 5 доповнено частиною ${withWhat(next)} згідно із Законом ${law}}` });
        next++;
      }
    }
  }
  return rows;
}

test('історія змін статті без номерів частин: певний номер — завжди справжній, непевний — у межах', () => {
  const rnd = randomFrom(208);
  let certain = 0;
  let total = 0;
  for (let i = 0; i < 1500; i++) {
    const rows = randomHistory(rnd);
    if (!rows.some((r) => r.gone)) continue;
    const text = ['Стаття 5. Картка', ...rows.flatMap((r) => [!r.gone && r.text, r.note].filter(Boolean)), 'Стаття 6. Прикінцеве', 'Цей Закон діє.'].join('\n');
    const parts = parseStructure(text).root.children.find((a) => a.num === '5').children.filter((c) => c.type === 'para');
    const live = rows.filter((r) => !r.gone);
    assert.equal(parts.length, live.length, text);
    for (const [k, p] of parts.entries()) {
      const why = `«${live[k].text}» — частина ${live[k].num}, а сервер каже ${p.num} [${p.partRange || 'певно'}]\n\n${text}`;
      total++;
      if (!p.partRange) assert.equal(p.num, String(live[k].num), why);
      else assert.ok(live[k].num >= p.partRange[0] && live[k].num <= p.partRange[1], why);
      if (!p.partRange) certain++;
    }
  }
  // Обережність не має перетворитися на суцільне «перевірте».
  assert.ok(certain / total > 0.8, `певних номерів лише ${Math.round((certain / total) * 100)} %`);
});
