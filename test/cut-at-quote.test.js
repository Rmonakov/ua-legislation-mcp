// Новий текст, обірваний на лапці (#296): лапку закрито посеред переліку чи відкрито без пробілу — решта тексту не зникає мовчки. Усі акти й тексти вигадані.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAll, parseInstructions } from '../src/amendments.js';
import { parseStructure } from '../src/structure.js';
import { ACT, KMU, allTools, ORDER_LINES, plain } from './four-tools.js';

const ORDER = parseStructure(ORDER_LINES.join('\n'));
const order = (...body) => applyAll(ORDER, parseInstructions([KMU, ...body].join('\n')).instructions, { edition: '20200101' });
const show = (rs) => JSON.stringify([rs].flat().map((r) => ({ status: r.status, label: r.label, ref: r.ref, problems: r.problems, newText: r.newText })), null, 1);
const said = (r) => (r.problems || []).join(' ');
const NEXT = '2) пункт 7 виключити.';
const RESTATE = '1) пункт 5 викласти в такій редакції:';

/** «Перевірте», готового нового тексту немає, а рядок, який інакше зник би, названо; наступна зміна — своя. */
function lost(rs, row, next = true) {
  assert.equal(rs[0].status, 'unrecognized', show(rs));
  assert.ok(!rs[0].newText && !rs[0].edit, show(rs));
  assert.match(said(rs[0]), /перевірте/u, show(rs));
  if (row) assert.ok(said(rs[0]).includes(row), show(rs));
  if (next) assert.deepEqual([rs.length, rs[1].status, rs[1].ref.startsWith('пункт 7')], [2, 'ok', true], show(rs));
}

test('лапку закрито посеред переліку: останній рядок не зникає — «перевірте» з цим рядком', () => {
  const ROW = 'до першого обліку вуликів';
  for (const end of ['.».', '.»;', '.»', '»;']) {
    // Новий текст — у рядку самої зміни, окремим рядком і весь в одному рядку.
    lost(order(`${RESTATE} «5. Огляд вуликів проводять:`, `1) на пасіці${end}`, `${ROW};`, NEXT), ROW);
    lost(order(RESTATE, '«5. Огляд вуликів проводять:', `1) на пасіці${end}`, `${ROW};`, NEXT), ROW);
    lost(order(`${RESTATE} «5. Огляд вуликів проводять на пасіці${end}`, `${ROW};`, NEXT), ROW);
  }
  lost(order(`${RESTATE} «5. Огляд вуликів проводять:`, '1) на пасіці.».', `${ROW};`), ROW, false);
  lost(order('1) доповнити Порядок пунктом 9 такого змісту: «9. Огляд вуликів проводять:', '1) на пасіці.».', `${ROW};`, NEXT), ROW);
});

test('за закритою лапкою — наступний номер переліку чи кілька рядків, а лапку закрито ще раз: теж «перевірте»', () => {
  lost(order(`${RESTATE} «5. Огляд вуликів проводять:`, '1) на пасіці;»;', '2) у громаді;', NEXT), '2) у громаді');
  for (const end of ['.»', '.»;', '.».']) lost(order(RESTATE, `«5. Огляд вуликів проводять щороку${end}`, 'Записи про огляд вуликів зберігають рік.', NEXT), 'Записи про огляд вуликів');
  for (const first of [`${RESTATE} «5. Огляд вуликів проводять:`, [RESTATE, '«5. Огляд вуликів проводять:']]) {
    lost(order(...[first].flat(), '1) на пасіці.».', 'до першого обліку вуликів;', 'після обліку.»;', NEXT), 'до першого обліку вуликів');
    lost(order(...[first].flat(), '1) на пасіці.».', 'Записи зберігають рік.»;', NEXT), 'Записи зберігають рік');
  }
});

test('за закритою лапкою — речення норми, хоч починається як розпорядчий пункт чи як місце зміни: «перевірте»', () => {
  for (const row of ['Держатель реєстру зберігає записи протягом року.', 'Цей строк може бути продовжено на рік.', 'Міністерство зберігає записи протягом року.', 'Департамент громади веде журнал обліку.', 'Держателю реєстру подають записи щороку.', 'Записи зберігають рік.', 'Записи зберігають рік. Витяг безоплатний.', 'Витяг безоплатний;', 'Документи про огляд зберігають протягом року.', 'Результати огляду вносять до журналу.', 'Контроль за веденням реєстру здійснює громада.', 'Міністерству вигаданих справ надсилають результати огляду.']) {
    lost(order(RESTATE, '«5. Огляд вуликів проводять щороку.».', row, NEXT), row);
    lost(order(`${RESTATE} «5. Огляд вуликів проводять щороку.».`, row, NEXT), row);
  }
  const rs = order(RESTATE, '«5. Огляд вуликів проводять:', '1) на пасіці.».', '2) у пункті обігріву;', NEXT);
  assert.deepEqual([rs[0].status, rs[0].newText ?? null], ['unrecognized', null], show(rs));
  assert.ok(said(rs[0]).includes('2) у пункті обігріву'), show(rs));
});

test('за новим текстом у тому самому рядку — прикінцеві положення проєкту: у новий текст вони не потрапляють', () => {
  for (const rows of [[RESTATE, '«5. Запис вносять щодня.» II. Прикінцеві положення', '1. Ця постанова набирає чинності з дня опублікування.'], [RESTATE, '«5. Запис вносять:', '1) щодня.» II. Прикінцеві положення', '1. Ця постанова набирає чинності з дня опублікування.']]) {
    const [r] = order(...rows);
    assert.ok(r.status === 'unrecognized' ? said(r).includes('Прикінцеві положення') : !/Прикінцеві|чинності/u.test(r.newText), show(r));
  }
});

test('лапка без пробілу перед нею: «пишуть:“–”, а на заселеному …» — не обрізаний текст', () => {
  for (const [a, b] of [['“', '”'], ['«', '»'], ['"', '"']]) {
    for (const mid of [':“–”', '“–”', ':«–»', ':"–"', ',“–”']) {
      if (a === '"' && !mid.includes('"')) continue;
      const text = `5. На порожньому вулику пишуть${mid}, а на заселеному – номер.`;
      for (const rows of [[RESTATE, `${a}${text}${b};`], [`${RESTATE} ${a}${text}${b};`]]) {
        const rs = order(...rows, NEXT);
        if (rs[0].status === 'ok') assert.equal(rs[0].newText, text, show(rs));
        else lost(rs, 'пишуть');
        assert.equal(rs.at(-1).status, 'ok', show(rs));
      }
    }
  }
});

test('звичайний кінець нового тексту — відповідь та сама', () => {
  const TEXT = '5. Запис вносять щодня.';
  const whole = (...rows) => {
    const rs = order(...rows);
    assert.deepEqual([rs[0].status, rs[0].newText], ['ok', TEXT], show(rs));
    return rs;
  };
  for (const end of ['»;', '».', '»']) {
    for (const next of [NEXT, 'у пункті 7 слово «день» замінити словом «тиждень»;', 'пункт 7 виключити;', '2) у пункті 7:']) {
      whole(`${RESTATE} «${TEXT}${end}`, next);
      whole(RESTATE, `«${TEXT}${end}`, next);
    }
  }
  // Підпис, номер сторінки, прикінцевий пункт постанови, зміна, якої сервер не читає, — не новий текст.
  for (const next of [['Прем’єр-міністр України', 'Т. ТЕСТЕНКО'], ['', '12', ''], ['2. Ця постанова набирає чинності з дня опублікування.'], ['Ця постанова набирає чинності з дня опублікування.'], ['2) позицію «Мед» виключити;']]) {
    whole(`${RESTATE} «${TEXT}».`, ...next);
    whole(RESTATE, `«${TEXT}».`, ...next);
  }
  // Зміна, якої сервер не читає, але вид її названо; доручення органові.
  for (const next of ['2) пункт 7 визнати таким, що втратив чинність.', '2) пункт 7 скасувати;', '2) підпункт 3 пункту 4 перенести до пункту 6;', '2) скасувати пункт 7;', '2) визнати таким, що втратив чинність, пункт 7;', '2) перенести пункт 7 до розділу II;', 'Рекомендувати органам місцевого самоврядування вести реєстри.', 'Реорганізувати держателя реєстру до кінця року.', 'пункт 7 скасувати.', 'б) абзац другий пункту 3 перемістити до пункту 6.', 'Міністерству вигаданих справ забезпечити ведення реєстру.', 'Установити, що записи зберігають рік.', 'Контроль за виконанням цієї постанови покласти на держателя.']) {
    whole(`${RESTATE} «${TEXT}»;`, next);
    whole(RESTATE, `«${TEXT}»;`, next);
  }
  // Лапки назви всередині тексту.
  const NAMED = '5. Запис вносить товариство «Рій» щодня.';
  for (const rows of [[RESTATE, `«${NAMED}»;`, NEXT], [`${RESTATE} «${NAMED}»;`, NEXT]]) assert.deepEqual(order(...rows).map((r) => r.status), ['ok', 'ok']);
  // Два елементи, кожному — свій текст у лапках.
  const two = order('1) пункти 5 і 6 викласти в такій редакції:', `«${TEXT}»;`, '«6. Реєстр містить записи.»;', NEXT);
  assert.deepEqual(two.map((r) => r.status), ['ok', 'ok', 'ok'], show(two));
});

test('рядок, що лишився за лапкою, однаково названо в усіх чотирьох інструментах', async () => {
  const got = await allTools(ACT, plain(`${RESTATE} «5. Огляд вуликів проводять:`, '1) на пасіці.».', 'до першого обліку вуликів;', NEXT));
  for (const tool of ['amendments', 'project', 'table', 'effects']) assert.match(got.text[tool], /до першого обліку вуликів/u, `${tool}: ${got.text[tool]}`);
  assert.deepEqual(got.view.project.amendments.items.map((x) => x.status), ['ok'], got.text.project); // лише зміна № 2
  assert.match(got.text.table, /Не складено автоматично: зміна № 1/u);
  assert.doesNotMatch(got.text.table, /Огляд вуликів проводять:<br>1\) на пасіці\.<br>/u);
});
