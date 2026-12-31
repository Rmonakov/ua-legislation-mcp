// Спільний запуск сервера в HTTP-режимі для тестів (тестів у цьому файлі немає).
// Сервер стартує з --port 0: вільний порт дає система, тож паралельні тести не зіткнуться на одному порту.
// Справжній порт беремо з повідомлення сервера про запуск (рядок «Стан: http://127.0.0.1:N/health»).
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'bin', 'cli.js');
const KEEP_ALIVE = path.join(HERE, 'keep-alive.cjs');
const STARTED = /HTTP-сервер запущено[\s\S]*Стан: http:\/\/127\.0\.0\.1:(\d+)\/health\r?\n/;

/** Запобіжник для waitFor: стільки ж чекаємо й на запуск сервера. */
const WAIT_MS = 180_000;

/**
 * Чекає на подію, а не на годинник: доки fn() не поверне щось істинне (рядок у журналі, запит до імітації порталу). Сервер — окремий процес,
 * і скільки мине до події, залежить від того, чим зайнятий комп'ютер. Не дочекалися за три хвилини — помилка з назвою події.
 */
export async function waitFor(fn, what) {
  const end = performance.now() + WAIT_MS;
  for (;;) {
    const got = fn();
    if (got) return got;
    if (performance.now() > end) throw new Error(`не дочекалися: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Рядки журналу звернень, які сервер r уже написав у stdout. */
export const logLines = (r) => r.out.stdout.split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));

/**
 * Виконує запит fn до сервера r і чекає, доки в журналі додасться рядок про нього (own — чий він). Журнал, і хто який перелік інструментів узяв,
 * сервер записує вже після відповіді, тож без цього наступний запит чи перевірка може випередити запис.
 */
export async function logged(r, own, fn) {
  const count = () => logLines(r).filter(own).length;
  const before = count();
  const got = await fn();
  await waitFor(() => count() > before, 'рядок про запит у журналі');
  return got;
}

/** Стільки чекаємо, доки сервер завершиться сам; далі — SIGKILL. Так само робить `docker stop`. */
const STOP_MS = 10_000;

/**
 * Зупиняє процес сервера і чекає, доки він справді завершиться. kill() повертається одразу, а процес живе ще якусь мить: у Linux і macOS
 * дописує журнал звернень, у Windows тримає відкритим файл, який саме писав. Тека, яку прибирають у цю мить, буває «не порожня» (ENOTEMPTY).
 * Повертає { code, signal } — чим завершився процес.
 */
async function stopServer(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const closed = new Promise((resolve) => child.once('close', resolve)); // 'close', а не 'exit': вивід сервера теж дочитано
    child.kill();
    const t = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
    await closed;
    clearTimeout(t);
  }
  return { code: child.exitCode, signal: child.signalCode };
}

/**
 * Запускає `node bin/cli.js --http --port 0 ...args` і чекає повідомлення про запуск.
 * stdout: 'pipe' (типово) чи 'ignore'. Повертає { port, base, out, stop }; out.stderr і out.stdout доповнюються й далі.
 * Зупиняти — лише `await stop()`: самого процесу не віддаємо, щоб тест не послав йому kill() і не пішов далі, не дочекавшись.
 */
export async function startHttp({ args = [], env = process.env, stdout = 'pipe', timeoutMs = WAIT_MS } = {}) {
  const child = spawn(process.execPath, ['--require', KEEP_ALIVE, CLI, '--http', '--port', '0', ...args], { env, stdio: ['ignore', stdout, 'pipe'] });
  const out = { stdout: '', stderr: '' };
  if (child.stdout) child.stdout.on('data', (d) => (out.stdout += d));
  const port = await new Promise((resolve, reject) => {
    // На завантаженому комп'ютері запуск триває довго; покинутий процес не дав би файлу тестів завершитися.
    const t = setTimeout(() => {
      child.kill();
      reject(new Error(`HTTP server did not start: ${out.stderr}`));
    }, timeoutMs);
    const onExit = (c) => {
      clearTimeout(t);
      reject(new Error(`exited ${c}: ${out.stderr}`));
    };
    child.stderr.on('data', (d) => {
      out.stderr += d;
      const m = out.stderr.match(STARTED);
      if (!m) return;
      clearTimeout(t);
      child.off('exit', onExit);
      const n = Number(m[1]);
      if (!(n > 0)) {
        child.kill();
        reject(new Error(`server reported port ${m[1]}: ${out.stderr}`));
      } else resolve(n);
    });
    child.on('exit', onExit);
  });
  return { port, base: `http://127.0.0.1:${port}`, out, stop: () => stopServer(child) };
}
