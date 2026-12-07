// Методики роботи з проєктами актів для асистентів без навичок Claude (ChatGPT тощо).
// Джерело — ті самі файли skills/*/SKILL.md, що й навички: одна методика для всіх, без копій.
import fs from 'node:fs';

const SKILLS_DIR = new URL('../skills/', import.meta.url);

export const GUIDES = {
  vysnovok: { skill: 'npa-vysnovok', title: 'Висновок на проєкт акта, підготовлений іншим органом' },
  perevirka: { skill: 'npa-perevirka-proektu', title: 'Перевірка проєкту акта, що вносить зміни до інших актів' },
  dzherela: { skill: 'npa-ofitsiini-dzherela', title: 'Офіційні джерела, редакції і цитування НПА' },
};

export const GUIDE_TOPICS = Object.keys(GUIDES);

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
  return raw.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n+/, '').trim();
}

/** Відповідь інструмента: пояснення, як навички відповідають темам, і сам текст. */
export function guideText(topic) {
  const body = readGuide(topic);
  if (body === null) return null;
  const map = GUIDE_TOPICS.map((t) => `${GUIDES[t].skill} → get_guide(topic: "${t}")`).join('; ');
  return [
    `Методика: ${GUIDES[topic].title} (topic "${topic}"; те саме, що навичка Claude ${GUIDES[topic].skill}).`,
    `Де методика згадує іншу навичку, її текст можна отримати цим самим інструментом: ${map}.`,
    'Дотримуйся порядку роботи і будови результату з методики.',
    '',
    body,
  ].join('\n');
}
