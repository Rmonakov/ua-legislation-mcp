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

/**
 * Скільки мілісекунд чекання (setTimeout) попросив код, поки працювала fn. Скільки минуло за годинником, залежить ще й від того, чим зайнятий комп'ютер.
 * Таймер, який зняли до його часу (межа мовчання порталу), нікого не затримав — його не рахуємо.
 */
export async function askedToWait(fn) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const asked = new Map();
  globalThis.setTimeout = (f, t, ...a) => {
    const timer = real.setTimeout(f, t, ...a);
    asked.set(timer, Number(t) || 0);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    asked.delete(timer);
    real.clearTimeout(timer);
  };
  try {
    await fn();
  } finally {
    Object.assign(globalThis, real);
  }
  return [...asked.values()].reduce((a, b) => a + b, 0);
}

/**
 * Підставний годинник для довгих чекань (мовчання порталу, 120 секунд до тайм-ауту): і Date, і setTimeout. Час рухається сам до наступного таймера, але лише
 * тоді, коли все почате вже скінчилося: busy() — чи є запити, які ще в дорозі (fake.busy з fake-rada.js), а не чекають часу. Тож дві хвилини минають за
 * мить, а порядок подій — як у житті. Наприкінці — stop().
 */
export function virtualClock(at, { busy = () => false } = {}) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers = new Map();
  let id = 0;
  stopClock(at);
  let now = Date.now();
  Date.now = () => now;
  globalThis.setTimeout = (fn, ms = 0, ...a) => {
    const timer = { id: ++id, at: now + Math.max(0, Number(ms) || 0), fire: () => fn(...a), ref: () => timer, unref: () => timer, hasRef: () => true };
    timers.set(timer.id, timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && !timers.delete(timer.id)) real.clearTimeout(timer);
  };
  /** Чекає, доки код зробить усе, що може без плину часу: запити дійдуть, файли прочитаються, проміси здійсняться. */
  const settle = async () => {
    const from = performance.now(); // справжній час: запит, на який імітація не відповідає й часу не просить, інакше крутив би цикл вічно
    for (let calm = 0; calm < 8; ) {
      if (performance.now() - from > 60_000) throw new Error('підставний годинник: запит завис, а часу не чекає');
      await new Promise((r) => setImmediate(r));
      calm = busy() || process.getActiveResourcesInfo().some((x) => /^(?:FSReq|ZLIB)/i.test(x)) ? 0 : calm + 1;
    }
  };
  /** Один крок: до найближчого таймера, не далі за until. false — таймерів до того часу немає. Кілька timed водночас ходять по черзі (done — уже не треба). */
  let turn = Promise.resolve();
  const step = (until = Infinity, done = () => false) => (turn = turn.then(() => done() || walk(until)));
  const walk = async (until) => {
    const [next] = [...timers.values()].sort((a, b) => a.at - b.at || a.id - b.id);
    if (!next || next.at > until) return false;
    timers.delete(next.id);
    now = Math.max(now, next.at);
    next.fire();
    await settle();
    return true;
  };
  return {
    now: () => now,
    /** Минає ms мілісекунд. */
    async pass(ms) {
      const until = now + ms;
      await settle();
      while (await step(until));
      now = until;
    },
    /** Час іде, доки не здійсниться fn(): { value або error, ms } — чим скінчилося і скільки чекали. */
    async timed(fn) {
      const from = now;
      let out = null;
      Promise.resolve(fn()).then((value) => (out = { value, ms: now - from }), (error) => (out = { error, ms: now - from }));
      await settle();
      while (!out) if (!(await step(Infinity, () => Boolean(out)))) throw new Error('годинник став: чекати нема на що, а відповіді немає');
      return out;
    },
    /** Час іде, доки є чого чекати: фонові запити доходять кінця. */
    async drain() {
      await settle();
      while (await step());
    },
    stop() {
      Object.assign(globalThis, real);
      startClock();
    },
  };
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
