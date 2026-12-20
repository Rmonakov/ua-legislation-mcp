// Спільний запуск сервера в HTTP-режимі для тестів (тестів у цьому файлі немає).
// Сервер стартує з --port 0: вільний порт дає система, тож паралельні тести не зіткнуться на одному порту.
// Справжній порт беремо з повідомлення сервера про запуск (рядок «Стан: http://127.0.0.1:N/health»).
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
const STARTED = /HTTP-сервер запущено[\s\S]*Стан: http:\/\/127\.0\.0\.1:(\d+)\/health\r?\n/;

/**
 * Запускає `node bin/cli.js --http --port 0 ...args` і чекає повідомлення про запуск.
 * stdout: 'pipe' (типово) чи 'ignore'. Повертає { port, base, child, out }; out.stderr і out.stdout доповнюються й далі.
 */
export async function startHttp({ args = [], env = process.env, stdout = 'pipe', timeoutMs = 60000 } = {}) {
  const child = spawn(process.execPath, [CLI, '--http', '--port', '0', ...args], { env, stdio: ['ignore', stdout, 'pipe'] });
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
  return { port, base: `http://127.0.0.1:${port}`, child, out };
}
