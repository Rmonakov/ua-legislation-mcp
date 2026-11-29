// Маленький читач .rtf без сторонніх бібліотек: абзаци й таблиці, текст «як із Word» — так само, як src/docx.js
// (клітинки через табуляцію, рядки таблиці — новим рядком, абзаци клітинки — окремими рядками, надрядкові цифри злито).
// Кирилиця: \uN (Юнікод) або \'xx у кодовій сторінці шрифту (\fcharset204 → cp1251) чи документа (\ansicpg1251).
// Пропускаємо службові групи (шрифти, стилі, колонтитули, малюнки, коди полів, виноски) і видалене в режимі правок.
// Номер списку ({\listtext 1)\tab}) Word вставляє як текст — лишаємо, але табуляцію після номера замінюємо пробілом,
// щоб у таблиці не з'являлася зайва «клітинка».

import { decodeCp1251 } from './cp1251.js';

// Групи, вміст яких не є текстом документа.
const SKIP_DEST = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'header', 'headerl', 'headerr', 'headerf',
  'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'annotation', 'atnid', 'atnauthor', 'fldinst', 'xmlnstbl',
  'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'themedata', 'colorschememapping', 'latentstyles',
  'datastore', 'filetbl', 'revtbl', 'pgdsctbl', 'mmathPr', 'shpinst', 'shppict', 'nonshppict', 'sp', 'sn', 'sv',
  'bkmkstart', 'bkmkend', 'template', 'userprops', 'docvar', 'pnseclvl', 'nesttableprops', 'txe', 'xe', 'tc',
  'background', 'ftnsep', 'ftnsepc', 'ftncn', 'aftnsep', 'aftnsepc', 'aftncn', 'wgrffmtfilter', 'fchars', 'lchars',
]);

const SYMBOL = {
  tab: '\t', line: '\n', emdash: '—', endash: '–', emspace: ' ', enspace: ' ', qmspace: ' ', bullet: '•',
  lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', zwj: '', zwnj: '', ltrmark: '', rtlmark: '',
};

const CHARSET_CP = { 0: 1252, 204: 1251, 238: 1250, 161: 1253, 162: 1254, 186: 1257 };

function decodeBytes(bytes, cp) {
  const buf = Buffer.from(bytes);
  if (cp === 1251) return decodeCp1251(buf);
  return buf.toString('latin1'); // 1252 і решта: латиниця, для кирилиці в таких документах Word пише \uN
}

/**
 * Розбір RTF у рядки тексту «як із Word».
 * @param {Buffer|string} input
 * @returns {{text: string, tables: number}}
 */
export function rtfToText(input) {
  const s = Buffer.isBuffer(input) ? input.toString('latin1') : String(input);
  if (!/^\s*\{\\rtf/.test(s)) throw new Error('файл не схожий на .rtf');
  let docCp = 1252;
  const fonts = new Map(); // номер шрифту → кодова сторінка
  let st = { skip: false, dest: null, font: null, uc: 1, deleted: false, hidden: false, intbl: false, listtext: false };
  const stack = [];
  let groupStart = false; // щойно відкрито групу: перше керівне слово може бути назвою групи
  let star = false;
  let fontNum = null; // у таблиці шрифтів — номер поточного шрифту
  let pendingSkip = 0; // скільки символів-замінників після \uN ще пропустити
  let bytes = [];

  const out = [];
  let cur = '';
  let cellParas = [];
  let cells = [];
  let tables = 0;
  let inTable = false;

  let defFont = null;
  const cpNow = () => {
    const f = st.font ?? defFont;
    return f != null && fonts.has(f) ? fonts.get(f) : docCp;
  };
  const flush = () => {
    if (bytes.length) {
      emit(decodeBytes(bytes, cpNow()));
      bytes = [];
    }
  };
  function emit(t) {
    if (st.skip || st.deleted || st.hidden) return;
    cur += st.listtext ? t.replace(/\t/g, ' ') : t;
  }
  const endPara = () => {
    if (st.intbl) cellParas.push(cur);
    else {
      if (inTable && cellParas.length + cells.length === 0) inTable = false;
      out.push(cur);
    }
    cur = '';
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') {
      flush();
      stack.push(st);
      st = { ...st };
      groupStart = true;
      star = false;
      continue;
    }
    if (c === '}') {
      flush();
      if (stack.length) st = stack.pop();
      groupStart = false;
      continue;
    }
    if (c === '\\') {
      const n = s[i + 1];
      if (n === "'") {
        const hex = s.slice(i + 2, i + 4);
        i += 3;
        groupStart = false;
        if (pendingSkip > 0) {
          pendingSkip--;
          continue;
        }
        if (!st.skip) bytes.push(parseInt(hex, 16));
        continue;
      }
      if (/[a-zA-Z]/.test(n || '')) {
        const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(s.slice(i + 1, i + 40));
        const word = m[1];
        const param = m[2] != null ? Number(m[2]) : null;
        i += m[0].length;
        flush();
        const first = groupStart;
        groupStart = false;
        if (first && (star || SKIP_DEST.has(word))) {
          // Таблицю шрифтів розбираємо (кодові сторінки), решту службових груп — пропускаємо.
          st.skip = true;
          if (word === 'fonttbl') st.dest = 'fonttbl';
          continue;
        }
        if (word === 'bin' && param > 0) {
          i += param;
          continue;
        }
        if (st.dest === 'fonttbl') {
          if (word === 'f') fontNum = param;
          else if (word === 'fcharset' && fontNum != null && CHARSET_CP[param]) fonts.set(fontNum, CHARSET_CP[param]);
          continue;
        }
        if (st.skip) continue;
        switch (word) {
          case 'ansicpg':
            if (param) docCp = param;
            break;
          case 'f':
            st.font = param;
            break;
          case 'uc':
            st.uc = param ?? 1;
            break;
          case 'u': {
            emit(String.fromCharCode(param < 0 ? param + 65536 : param));
            pendingSkip = st.uc;
            continue;
          }
          case 'listtext':
          case 'pntext':
            st.listtext = true;
            break;
          case 'deleted':
            st.deleted = param !== 0;
            break;
          case 'v':
            st.hidden = param !== 0;
            break;
          case 'plain':
            st.deleted = false;
            st.hidden = false;
            st.font = null;
            break;
          case 'deff':
            defFont = param;
            break;
          case 'pard':
            st.intbl = false;
            break;
          case 'intbl':
            st.intbl = true;
            break;
          case 'par':
            endPara();
            break;
          case 'cell':
            cellParas.push(cur);
            cur = '';
            cells.push(cellParas.join('\n'));
            cellParas = [];
            break;
          // Вкладена таблиця: її рядок — один абзац зовнішньої клітинки, клітинки через табуляцію (як у src/docx.js).
          case 'nestcell':
            cur += '\t';
            break;
          case 'nestrow':
            cellParas.push(cur.replace(/\t$/, ''));
            cur = '';
            break;
          case 'row':
            if (!inTable) tables++;
            inTable = true;
            out.push(cells.join('\t'));
            cells = [];
            cellParas = [];
            break;
          default:
            if (word in SYMBOL) emit(SYMBOL[word]);
        }
        pendingSkip = 0;
        continue;
      }
      // Керівний символ: \* \{ \} \\ \~ \_ \- тощо.
      i++;
      groupStart = false;
      if (n === '*') {
        star = true;
        groupStart = true; // наступне слово — назва службової групи
        continue;
      }
      if (st.skip) continue;
      if (pendingSkip > 0 && (n === '{' || n === '}' || n === '\\')) {
        pendingSkip--;
        continue;
      }
      flush();
      if (n === '{' || n === '}' || n === '\\') emit(n);
      else if (n === '~') emit(' ');
      else if (n === '_') emit('-');
      else if (n === '\n' || n === '\r') endPara(); // «\» + кінець рядка = \par
      continue;
    }
    if (c === '\r' || c === '\n') continue;
    groupStart = false;
    if (pendingSkip > 0) {
      pendingSkip--;
      continue;
    }
    if (st.dest === 'fonttbl' || st.skip) continue;
    bytes.push(c.charCodeAt(0) & 0xff);
  }
  flush();
  if (cur) out.push(cur);
  if (cells.length) out.push(cells.join('\t'));
  return { text: out.join('\n'), tables };
}
