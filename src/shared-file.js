// Маленькі файли, спільні для копій сервера з однією текою кешу: pace.json (коли почався останній запит) і portal-pause.json (пауза після 429).
// Windows не дає замінити файл, поки його читає хоч би й інша копія сервера (EPERM), а відкритий монопольно — ще й прочитати (EBUSY). Загублений
// запис порушив би паузу для інших копій, тому поруч є запасний файл (….spare): коли основний зайнятий, пишемо в нього, а читаємо завжди обидва.

import fs from 'node:fs';
import path from 'node:path';

/** Так Windows відповідає, коли файл зайнято: за мить може вийти. */
export const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* не створився або теж зайнятий */
    }
    throw err;
  }
}

export class SharedFile {
  /** tries — скільки спроб дати основному файлу і стільки ж — запасному, якщо зайнятий і він; warn — рядок у журнал сервера. */
  constructor(file, { tries, warn }) {
    this.files = [file, `${file}.spare`];
    this._tries = tries;
    this._warn = warn;
    this._last = [null, null];
    this._saved = 'main'; // куди пішов останній запис: main, spare або nowhere
  }

  /** raws — вміст основного файла й запасного (null — немає); busy — якийсь із них зараз не прочитати: на його місці — останній відомий вміст. */
  read() {
    let busy = false;
    this._last = this.files.map((file, i) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        busy ||= BUSY_CODES.has(err.code);
        return this._last[i];
      }
    });
    return { raws: this._last, busy };
  }

  /**
   * Спроба запису номер attempt (від 1; Infinity — остання); викликати під замком одразу після read(), врахувавши в data все прочитане.
   * false — файл зайнятий, спробуйте за мить. Поки основний не запрацює, запис іде в запасний одразу — і в копії, яка бачить, що запасний уже є;
   * коли не записався й він, наступні записи не чекають. У журнал сервера — рядок лише тоді, коли щось змінилося, а не щоразу.
   */
  save(data, attempt) {
    const [file, spare] = this.files;
    try {
      writeFileAtomic(file, data);
    } catch (err) {
      if (BUSY_CODES.has(err.code) && attempt < this._tries && this._saved === 'main' && this._last[1] === null) return false;
      let saved = 'spare';
      try {
        writeFileAtomic(spare, data);
      } catch (err2) {
        if (BUSY_CODES.has(err2.code) && attempt < 2 * this._tries && this._saved !== 'nowhere') return false;
        saved = 'nowhere';
      }
      if (this._saved !== saved) {
        const where = saved === 'spare' ? `записано в запасний файл ${path.basename(spare)}` : 'запасний файл теж не записується, тож інші копії сервера цього не побачать';
        this._warn(`${path.basename(file)}: ${err.code || err.message}; ${where}`);
      }
      this._saved = saved;
      return true;
    }
    this._saved = 'main';
    try {
      fs.rmSync(spare, { force: true });
    } catch {
      /* зайнятий — приберемо після наступного запису */
    }
    return true;
  }
}

const HOUR_MS = 3_600_000;

/** Прибирає pace.json.*.tmp, що лишилися від невдалих записів. Новіші за годину не чіпає: їх може саме писати інша копія сервера. */
export function removeStalePaceTmp(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => /^pace\.json\..+\.tmp$/.test(name));
  } catch {
    /* теки немає */
  }
  for (const name of names) {
    try {
      const file = path.join(dir, name);
      if (Date.now() - fs.statSync(file).mtimeMs > HOUR_MS) fs.unlinkSync(file);
    } catch {
      /* зайнятий або вже прибраний */
    }
  }
}
