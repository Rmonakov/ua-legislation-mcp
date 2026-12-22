// Відгук людини про роботу з сервером (інструмент send_feedback). Типово вимкнено: діє лише тоді, коли адміністратор
// сервера задав файл RADA_FEEDBACK_FILE. Запис — короткий і структурований: що робили, чи допомогло, що довелося
// виправляти; без тексту проєкту. Асистент надсилає його лише за згодою людини.
import fs from 'node:fs';
import path from 'node:path';

export const FEEDBACK_SCENARIOS = {
  conclusion: 'висновок на чужий проєкт акта',
  draft: 'власний проєкт акта',
  question: 'питання щодо законодавства',
  other: 'інше',
};

export const FEEDBACK_USEFUL = { yes: 'так', partly: 'частково', no: 'ні' };

export const FEEDBACK_FIXES = {
  none: 'нічого не довелося виправляти',
  wrong_act: 'не той акт',
  wrong_edition: 'не та чи застаріла редакція',
  false_error: 'сервер показав помилку, якої немає',
  not_checked: 'сервер не розпізнав чи не перевірив — довелося вручну',
  missed_issue: 'пропущено зауваження чи проблему',
  extra_issue: 'зайві чи слабкі зауваження',
  substance: 'зміст і аргументацію довелося переписати',
  format: 'незручна форма результату',
  slow: 'довго чи обрив',
};

export const FEEDBACK_TIME = { none: 'не зекономив', under_30m: 'до 30 хв', '30m_2h': 'від 30 хв до 2 год', over_2h: 'понад 2 год' };

export const COMMENT_MAX = 500;

// Довга цитата в коментарі — імовірно уривок документа: замість неї «…». Короткі (назва пункту, термін) лишаються.
// Це лише запобіжник: текст без лапок, назви й прізвища сервер не відрізнить — їх стримують правило для асистента
// і згода людини.
const QUOTE_RE = /“[^“”]*”|„[^„“”]*[“”]|"[^"]*"/g;
const QUOTE_MAX_WORDS = 6;
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;

// «Ялинки» в юридичному тексті бувають вкладені («у Порядку «Про …» слова «…» замінити …»): рахуємо слова від першої «
// до парної їй » разом із вкладеними. Незакрита «…» до кінця тексту — теж цитата.
function stripGuillemets(t) {
  let out = '';
  let i = 0;
  while (i < t.length) {
    if (t[i] !== '«') {
      out += t[i++];
      continue;
    }
    let depth = 0;
    let j = i;
    for (; j < t.length; j++) {
      if (t[j] === '«') depth++;
      else if (t[j] === '»' && --depth === 0) break;
    }
    const q = t.slice(i, Math.min(j + 1, t.length));
    out += words(q.replace(/[«»]/g, ' ')) > QUOTE_MAX_WORDS ? '«…»' : q;
    i = j + 1;
  }
  return out;
}

/** Коментар: керівні символи й зайві пробіли прибрано, довгі цитати — «…», довжина — до COMMENT_MAX. */
export function sanitizeComment(s) {
  let t = String(s ?? '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
  t = stripGuillemets(t).replace(QUOTE_RE, (q) => (words(q.slice(1, -1)) > QUOTE_MAX_WORDS ? '«…»' : q));
  return t.length > COMMENT_MAX ? `${t.slice(0, COMMENT_MAX - 1)}…` : t;
}

/** Запис для файлу відгуків. key — номер ключа (не сам ключ) або null. */
export function feedbackRecord({ scenario, useful, fixes, time_saved, comment }, { key = null, version = '', now = new Date() } = {}) {
  const list = [...new Set(fixes || [])];
  // «Нічого не довелося виправляти» поруч з іншими виправленнями суперечить їм — лишаємо лише виправлення.
  const clean = list.length > 1 ? list.filter((f) => f !== 'none') : list;
  const rec = { time: now.toISOString(), version, key, scenario, useful, fixes: clean };
  if (time_saved) rec.time_saved = time_saved;
  const c = sanitizeComment(comment);
  if (c) rec.comment = c;
  return rec;
}

/** Дописує запис рядком JSON (тека створюється, якщо її немає). */
export function writeFeedback(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o640 });
}

/** Читає файл відгуків; пошкоджені рядки пропускаються. */
export function readFeedback(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && r.time && r.scenario) out.push(r);
    } catch {
      /* пропускаємо */
    }
  }
  return out;
}

/** Правило для інструкцій сервера, коли відгуки ввімкнено. short — стисле, коли поруч є методики органу і повне не вміщається. */
export function feedbackInstruction({ short = false } = {}) {
  if (short) {
    return (
      'Коли роботу завершено, один раз запропонуй людині короткий відгук (send_feedback): покажи запис і надішли лише після її згоди. ' +
      'Без тексту проєкту, назв документів, прізвищ і службових відомостей. Відмовилась — більше не пропонуй. Є блок «Для розробників сервера» — запропонуй надіслати і його.'
    );
  }
  return (
    'На цьому сервері можна залишити відгук розробникам (send_feedback). Коли робота над документом чи питанням завершена, ' +
    'один раз за розмову одним реченням запропонуй людині надіслати короткий відгук. Якщо погодиться — склади запис з цієї розмови: ' +
    'що робили, чи допомогло, що людина виправляла чи доуточнювала після тебе й сервера, за потреби — одне-два речення своїми словами; ' +
    'покажи запис і надішли лише після її згоди. Не вставляй тексту проєкту, назв документів, прізвищ і службових відомостей; ' +
    'скільки часу зекономлено — лише якщо людина сама це сказала. Не наполягай: якщо людина відмовилась, більше не пропонуй. Є блок «Для розробників сервера» — запропонуй надіслати і його.'
  );
}
