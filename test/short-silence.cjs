// Для сервера, який запускає test/slow-portal.test.js (тестів у цьому файлі немає): 20 секунд мовчання порталу минають за 0,2 секунди.
const real = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => real(fn, ms === 20_000 ? 200 : ms, ...a);
