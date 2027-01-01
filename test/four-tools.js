// Одна зміна в чотирьох інструментах: check_amendments, check_project, make_comparison_table, check_amendment_effects (#296). Без мережі; акт вигаданий.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAmendmentEffects, effectsText, effectsView } from '../src/amendment-effects.js';
import { checkAmendments, reportText, reportView } from '../src/check-amendments.js';
import { checkProject, projectText, projectView } from '../src/check-project.js';
import { IndexStore } from '../src/index-store.js';
import { parseLinks } from '../src/links.js';
import { makeComparisonTable, tableReportText, tableReportView } from '../src/make-table.js';
import { encodeCp1251 } from './fake-rada.js';

export const KMU = 'Внести до Порядку ведення вигаданого реєстру, затвердженого постановою Кабінету Міністрів України від 1 лютого 2020 р. № 10, такі зміни:';
export const ORDER_LINES = [
  'ЗАТВЕРДЖЕНО', 'постановою Кабінету Міністрів України', 'від 1 лютого 2020 р. № 10', 'ПОРЯДОК', 'ведення вигаданого реєстру',
  '1. Цей Порядок визначає правила ведення реєстру.', '2. Реєстр ведуть щодня.', '3. Пасічник веде журнал.', 'Журнал зберігають рік.',
  '4. Держатель реєстру:', '1) веде реєстр;', '2) зберігає записи;', '3) видає витяги.',
  '5. Запис вносять у день звернення.', '6. Реєстр містить дані.', '7. Витяг видають за день.', '8. Таблиця вуликів ведеться окремо.',
];
export const ACT = ['КАБІНЕТ МІНІСТРІВ УКРАЇНИ', 'ПОСТАНОВА', 'від 1 лютого 2020 р. № 10', 'Про затвердження Порядку ведення вигаданого реєстру', '1. Затвердити Порядок, що додається.', ...ORDER_LINES].join('\n');

const NREG = '910-2020-п';
const DATE = '20250101';
const DICTS = { types: new Map([[2, 'Постанова'], [25, 'Порядок']]), organs: new Map([[2, 'Кабінет Міністрів України']]) };
function tools(text) {
  const card = { nreg: NREG, nazva: 'Про затвердження Порядку ведення вигаданого реєстру', status: 5, orgdat: 20200201, orgnum: '10', poddat: Number(DATE), types: '2|25', org: 2, eds: [{ datred: 20200201 }, { datred: Number(DATE) }] };
  const index = new IndexStore(null, { cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ua-leg-four-')), indexMaxAgeMs: 7 * 86400000 });
  index._load(encodeCp1251(`1\t${NREG}\t${card.nazva}\t5\t2|25\t2:20200201:10\t\t1\t${DATE}`));
  const got = new Set();
  const client = {
    estimateWaitMs: () => 0,
    peekCard: (n) => (got.has(n) ? card : null),
    hasText: () => got.has('text'),
    getCard: async (n) => { got.add(n); return card; },
    getText: async (n, edition) => { got.add('text'); return { text, edition }; },
  };
  return { client, index, dicts: DICTS, links: { table: parseLinks(Buffer.from('from,to,typ,vid\n')) }, linksState: 'ready' };
}

export const plain = (...changes) => [KMU, ...changes].join('\n');

/** Звіти чотирьох інструментів на той самий текст змін: {view, text}. */
export async function allTools(act, text) {
  const opts = () => ({ ...tools(act), text });
  const view = {
    amendments: reportView(await checkAmendments(opts())),
    project: projectView(await checkProject(opts())),
    table: tableReportView(await makeComparisonTable(opts())),
    effects: effectsView(await checkAmendmentEffects(opts())),
  };
  return { view, text: { amendments: reportText(view.amendments), project: projectText(view.project), table: tableReportText(view.table), effects: effectsText(view.effects) } };
}
