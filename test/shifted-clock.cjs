// Для сервера, який запускає test/preload.test.js (тестів у цьому файлі немає): годинник процесу стартує з TEST_CLOCK_START і йде далі.
// Без нього перевірити вечірню роботу сервера можна було б лише ввечері.
const start = Date.parse(process.env.TEST_CLOCK_START || '');
if (Number.isFinite(start)) {
  const RealDate = Date;
  const shift = start - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) {
      super(...(a.length ? a : [RealDate.now() + shift]));
    }
    static now() {
      return RealDate.now() + shift;
    }
  };
}
