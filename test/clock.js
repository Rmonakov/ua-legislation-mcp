// Час у тестах (тестів у цьому файлі немає). Справжній годинник іде, поки тест працює: на зайнятому комп'ютері пауза порталу після 429 (хвилина)
// минала посеред тесту, а близько півночі «сьогодні» ставало вчорашнім. Тому час задаємо явно, а чекання міряємо не годинником.
import fs from 'node:fs';
import path from 'node:path';

const RealDate = Date;

/** Зупиняє годинник цього процесу на часі at («2026-12-28T12:00:00+02:00» або мілісекунди). Далі його рухає лише сам тест: Date.now = () => …, і new Date() — теж. */
export function stopClock(at) {
  const now = typeof at === 'number' ? at : RealDate.parse(at);
  globalThis.Date = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [globalThis.Date.now()]));
    }
    static now() {
      return now;
    }
  };
}

/** Знову справжній годинник. */
export function startClock() {
  globalThis.Date = RealDate;
}

/** Диск записує файлам справжній час; тут — час годинника тесту, ніби їх щойно збережено. */
export function stampFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) stampFiles(p);
    else fs.utimesSync(p, new Date(), new Date());
  }
}

/** Скільки мілісекунд чекання (setTimeout) попросив код, поки працювала fn. Скільки минуло за годинником, залежить ще й від того, чим зайнятий комп'ютер. */
export async function askedToWait(fn) {
  const real = globalThis.setTimeout;
  let ms = 0;
  globalThis.setTimeout = (f, t, ...a) => {
    ms += Number(t) || 0;
    return real(f, t, ...a);
  };
  try {
    await fn();
  } finally {
    globalThis.setTimeout = real;
  }
  return ms;
}

/** Скільки мілісекунд працював процесор, поки йшла fn. Чекання черги до процесора сюди не входить, а його швидкість — входить (див. withinCpu). */
export function cpuMs(fn) {
  const from = process.cpuUsage();
  fn();
  const { user, system } = process.cpuUsage(from);
  return Math.round((user + system) / 1000);
}

/** Стала робота з рядками: на вільному комп'ютері — близько 160 мс процесора. */
const yardstick = () => {
  let n = 0;
  for (let i = 0; i < 100_000; i++) n += `пункт ${i} статті ${i % 97}`.replace(/\d+/gu, (d) => `«${d}»`).split(' ').length;
  return n;
};
const slowness = () => Math.max(1, cpuMs(yardstick) / 160);

/**
 * fn вкладається в limit мс часу процесора. Під навантаженням повільнішає й сам процесор (спільні ядра, нижча частота), тож межа росте разом із
 * часом сталої роботи, виміряної до й після; на вільному комп'ютері вона рівно limit. Справжнє сповільнення не вкладеться й утретє.
 */
export function withinCpu(limit, fn, what = 'розбір') {
  const tries = [];
  for (let k = 0; k < 3; k++) {
    const before = slowness();
    const ms = cpuMs(fn);
    const max = Math.round(limit * Math.max(before, slowness()));
    if (ms < max) return;
    tries.push(`${ms} мс процесора за межі ${max}`);
  }
  throw new Error(`${what}: ${tries.join('; ')}`);
}
