// Частини без номерів (#208): вигадані історії статті — закони по черзі виключають, доповнюють і змінюють частини, інколи перенумеровуючи решту.
// Справжній номер кожної частини відомий, у тексті лишаються тільки примітки, як у порталі. Номер, який сервер вважає певним, — завжди справжній;
// «є» без застереження — лише про справжню частину, «немає» без застереження — лише про ту, якої немає.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomFrom } from './list-generator.js';
import { locate, parseStructure } from '../src/structure.js';

const WHICH = ['', 'перша', 'друга', 'третя', 'четверта', "п'ята", 'шоста', 'сьома', 'восьма', "дев'ята", 'десята', 'одинадцята', 'дванадцята',
  'тринадцята', 'чотирнадцята', "п'ятнадцята"];
const what = (n) => WHICH[n].replace(/тя$/, 'тю').replace(/ьома$/, 'ьому').replace(/а$/, 'у');
const withWhat = (n) => WHICH[n].replace(/тя$/, 'тьою').replace(/а$/, 'ою');

/**
 * Стаття 5 після кількох законів: рядки {text, num, note, gone, free} у порядку тексту. num — справжній номер (у виключеної — той, що був);
 * free — номер виключеної вже зайнято: решту перенумеровано або на її місце стала нова частина.
 */
function randomHistory(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const rows = Array.from({ length: 2 + Math.floor(rnd() * 4) }, (_, i) => ({ text: `Текст ${i + 1} картки.`, num: i + 1 }));
  const steps = 1 + Math.floor(rnd() * 5);
  let year = 2005;
  const exclude = (law) => {
    const live = rows.filter((r) => !r.gone);
    if (live.length < 2) return;
    const from = Math.floor(rnd() * live.length);
    const out = live.slice(from, from + (rnd() < 0.3 ? 2 : 1)).slice(0, live.length - 1);
    for (const r of out) Object.assign(r, { gone: true, note: `{Частину ${rnd() < 0.15 ? '' : `${what(r.num)} `}статті 5 виключено на підставі Закону ${law}}` });
    if (rnd() >= 0.3) return;
    for (const r of rows.slice(rows.indexOf(out.at(-1)) + 1)) if (!r.free) r.num -= out.length;
    for (const r of out) r.free = true;
  };
  const amend = (law) => {
    const r = pick(rows.filter((x) => !x.gone));
    const tail = `із змінами, внесеними згідно із Законом ${law}}`;
    // Слід, що частину додано, портал зберігає («{Статтю … доповнено частиною …; із змінами …}»: так у 99 % приміток у текстах кешу).
    r.note = r.added ? `${r.added}; ${tail}` : `{Частина ${WHICH[r.num]} статті 5 ${tail}`;
  };
  const add = (law, how) => {
    let at = rows.length;
    let num = Math.max(...rows.filter((r) => !r.free).map((r) => r.num)) + 1;
    if (how === 'instead') { // на місце виключеної
      const empty = rows.filter((r) => r.gone && !r.free);
      if (!empty.length) return;
      const r = pick(empty);
      r.free = true;
      num = r.num;
      at = rows.indexOf(r) + (rnd() < 0.8 ? 1 : 0);
      if (rnd() < 0.3) while (rows[at]?.gone) at++; // після кількох виключених поспіль
    } else if (how === 'middle') { // у середину, наступні зсуваються
      const r = pick(rows.filter((x) => !x.gone));
      num = r.num;
      at = rows.indexOf(r);
      for (const x of rows.slice(at)) if (!x.free) x.num++;
    }
    const added = `{Статтю 5 доповнено частиною ${withWhat(num)} згідно із Законом ${law}`;
    rows.splice(at, 0, { text: `Текст ${rows.length + 1} картки.`, num, added, note: `${added}}` });
  };
  for (let s = 0; s < steps; s++) {
    if (!s || rnd() < 0.85) year++; // інколи два закони одного дня
    const law = `№ ${100 + s}-IX від 01.02.${year}${rnd() < 0.1 ? ` - вводиться в дію з 01.06.${year}` : ''}`;
    const acts = rnd() < 0.25 ? ['exclude', pick(['end', 'instead'])] : [pick(['exclude', 'exclude', 'amend', 'amend', 'end', 'instead', 'middle'])];
    for (const act of acts) {
      if (act === 'exclude') exclude(law);
      else if (act === 'amend') amend(law);
      else add(law, act);
    }
  }
  return rows;
}

test('історія змін статті без номерів частин: жодного хибного певного номера, «є» чи «немає»', () => {
  const rnd = randomFrom(208);
  let certain = 0;
  let total = 0;
  for (let i = 0; i < 1500; i++) {
    const rows = randomHistory(rnd);
    const live = rows.filter((r) => !r.gone);
    if (live.length === rows.length || live.some((r, i) => r.num >= WHICH.length || r.num <= (live[i - 1]?.num ?? 0))) continue;
    const text = ['Стаття 5. Картка', ...rows.flatMap((r) => [!r.gone && r.text, r.note].filter(Boolean)), 'Стаття 6. Прикінцеве', 'Цей Закон діє.'].join('\n');
    const doc = parseStructure(text);
    const parts = doc.root.children.find((a) => a.num === '5').children.filter((c) => c.type === 'para');
    assert.equal(parts.length, live.length, text);
    for (const [k, p] of parts.entries()) {
      total++;
      if (p.partRange) {
        assert.ok(live[k].num >= p.partRange[0] && live[k].num <= p.partRange[1], `«${live[k].text}» — частина ${live[k].num}, а межі ${p.partRange.join('–')}\n\n${text}`);
        continue;
      }
      certain++;
      assert.equal(p.num, String(live[k].num), `«${live[k].text}» — частина ${live[k].num}, а сервер певен, що ${p.num}\n\n${text}`);
    }
    for (let n = 1; n < WHICH.length; n++) {
      const r = locate(doc, `частина ${n} статті 5`);
      if (r.countNote) continue; // «перевірте» або «не перевірено»
      const real = live.find((x) => x.num === n);
      assert.equal(r.found ? r.text.includes(real?.text) : !real, true, `хибне ${r.found ? '«є»' : '«немає»'}: частина ${n}\n\n${text}`);
    }
  }
  // Обережність не має перетворитися на суцільне «перевірте».
  assert.ok(certain / total > 0.7, `певних номерів лише ${Math.round((certain / total) * 100)} %`);
});
