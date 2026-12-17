// Методики роботи з проєктами актів для асистентів без навичок Claude (ChatGPT тощо).
// Джерело — ті самі файли skills/*/SKILL.md, що й навички: одна методика для всіх, без копій.
// Додатково адміністратор власного сервера може покласти методики свого органу (форму висновку тощо) у теку
// RADA_GUIDES_DIR: вони видаються тим самим інструментом лише з цього сервера і в репозиторій не потрапляють.
import fs from 'node:fs';
import path from 'node:path';

const SKILLS_DIR = new URL('../skills/', import.meta.url);

export const GUIDES = {
  vysnovok: { skill: 'npa-vysnovok', title: 'Висновок на проєкт акта, підготовлений іншим органом' },
  perevirka: { skill: 'npa-perevirka-proektu', title: 'Перевірка проєкту акта, що вносить зміни до інших актів' },
  dzherela: { skill: 'npa-ofitsiini-dzherela', title: 'Офіційні джерела, редакції і цитування НПА' },
};

export const GUIDE_TOPICS = Object.keys(GUIDES);

/** Назва теки додаткової методики = тема get_guide: латиниця в нижньому регістрі, цифри, дефіс. */
const EXTRA_TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_GUIDE_BYTES = 256 * 1024;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 600;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Розбирає SKILL.md: прості поля заголовка YAML (name, description) і текст без заголовка. */
function splitSkill(raw) {
  const s = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = s.match(/^---\n([\s\S]*?)\n---\n+/);
  const meta = {};
  if (m) {
    const lines = m[1].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const kv = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (!kv) continue;
      let value = kv[2].trim();
      // Багаторядкове значення YAML (description: > або |): наступні рядки з відступом — одним рядком.
      if (/^[>|][+-]?$/.test(value)) {
        const parts = [];
        while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
        value = parts.join(' ');
      }
      meta[kv[1]] = value.replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1').replace(/\\"/g, '"');
    }
  }
  return { meta, body: (m ? s.slice(m[0].length) : s).trim() };
}

/** Текст методики без службового заголовка YAML; null, якщо файлу немає в цій збірці. */
export function readGuide(topic) {
  const g = GUIDES[topic];
  if (!g) return null;
  let raw;
  try {
    raw = fs.readFileSync(new URL(`${g.skill}/SKILL.md`, SKILLS_DIR), 'utf8');
  } catch {
    return null;
  }
  return splitSkill(raw).body;
}

/**
 * Додаткові методики з теки адміністратора: <dir>/<тема>/SKILL.md (та сама будова, що й навичка Claude).
 * Повертає [{ topic, title, description, body }] за абеткою. Тема, що збігається з вбудованою, неправильна назва теки,
 * порожній чи завеликий файл — пропускаються із записом у журнал. Немає теки — порожній перелік.
 */
export function loadExtraGuides(dir, { log = () => {} } = {}) {
  if (!dir) return [];
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch (err) {
    log(`guides: теку ${dir} не прочитано (${err.code || err.message})`);
    return [];
  }
  const out = [];
  for (const topic of names) {
    if (topic.startsWith('.')) continue;
    const file = path.join(dir, topic, 'SKILL.md');
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue; // не тека методики
    }
    if (!EXTRA_TOPIC_RE.test(topic) || Object.hasOwn(GUIDES, topic)) {
      log(`guides: «${topic}» пропущено — назва теки має бути латиницею в нижньому регістрі (a-z, 0-9, -) і не збігатися з ${GUIDE_TOPICS.join(', ')}`);
      continue;
    }
    if (!st.isFile() || st.size > MAX_GUIDE_BYTES) {
      log(`guides: «${topic}» пропущено — SKILL.md не файл або більший за ${MAX_GUIDE_BYTES / 1024} КБ`);
      continue;
    }
    let parsed;
    try {
      parsed = splitSkill(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      log(`guides: «${topic}» не прочитано (${err.code || err.message})`);
      continue;
    }
    if (!parsed.body) continue;
    // Назва й опис ідуть в інструкції сервера і в опис get_guide — обрізаємо, щоб не роздувати їх.
    const title = clip((parsed.body.match(/^#\s+(.+)$/m)?.[1] || topic).trim(), MAX_TITLE);
    out.push({ topic, title, description: clip(parsed.meta.description || '', MAX_DESCRIPTION), body: parsed.body });
  }
  return out;
}

const builtinMap = () => GUIDE_TOPICS.map((t) => `${GUIDES[t].skill} → get_guide(topic: "${t}")`).join('; ');
const extraList = (extras) => extras.map((g) => `«${g.topic}» — ${g.title}`).join('; ');

/** Відповідь інструмента: пояснення, як навички відповідають темам, і сам текст. extras — методики органу на цьому сервері. */
export function guideText(topic, extras = []) {
  const extra = extras.find((g) => g.topic === topic);
  if (extra) {
    return [
      `Методика органу: ${extra.title} (topic "${extra.topic}"; додав адміністратор цього сервера).`,
      `Вона доповнює загальні методики сервера: де вони розходяться щодо форми документа, будови й усталених формулювань — дотримуйся цієї. ` +
        `Загальні методики, на які вона може посилатися: ${builtinMap()}.`,
      '',
      extra.body,
    ].join('\n');
  }
  const body = readGuide(topic);
  if (body === null) return null;
  return [
    `Методика: ${GUIDES[topic].title} (topic "${topic}"; те саме, що навичка Claude ${GUIDES[topic].skill}).`,
    `Де методика згадує іншу навичку, її текст можна отримати цим самим інструментом: ${builtinMap()}.`,
    ...(extras.length
      ? [`На цьому сервері є також методики органу (форма документа, усталені формулювання): ${extraList(extras)}. Якщо робота стосується такої методики — отримай і її (get_guide) і дотримуйся її форми.`]
      : []),
    'Дотримуйся порядку роботи і будови результату з методики.',
    '',
    body,
  ].join('\n');
}

/**
 * Рядок для інструкцій сервера: які методики органу є на цьому сервері і коли їх брати.
 * level: 'full' — з описами; стислі, коли описи не вміщаються (тоді вони в описі topic інструмента get_guide):
 * 'titles' — теми з назвами, 'topics' — лише теми. shown — скільки тем назвати; про решту сказано числом.
 */
export function extraGuidesInstruction(extras, level = 'full', shown = extras.length) {
  if (!extras.length) return '';
  if (level !== 'full') {
    const list = extras.slice(0, shown);
    const rest = extras.length - list.length;
    return (
      'Методики органу від адміністратора (коли яку брати — в описі topic у get_guide). Потрібну бери через get_guide разом із загальною; форма й формулювання — за методикою органу: ' +
      (level === 'titles' ? extraList(list) : list.map((g) => `«${g.topic}»`).join(', ')) +
      (rest > 0 ? ` і ще ${rest} — у переліку topic інструмента get_guide` : '')
    );
  }
  const items = extras.map((g) => `«${g.topic}»${g.description ? ` — ${g.description}` : ` — ${g.title}`}`).join('\n');
  return (
    'Методики органу на цьому сервері (додав адміністратор). Якщо робота стосується однієї з них, отримай її через get_guide разом із загальною методикою і дотримуйся її форми та формулювань:\n' +
    items
  );
}
