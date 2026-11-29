// Маленький читач .docx без сторонніх бібліотек (ZIP + word/document.xml): абзаци й таблиці.
// Таблицю віддаємо текстом так, як її дає Word при копіюванні: клітинки через табуляцію, рядки — новим рядком,
// абзаци однієї клітинки — теж окремими рядками; надрядкові й підрядкові цифри просто злиті з текстом («26⁵» → «265»).
// Автоматичну нумерацію списків (w:numPr) не відтворюємо — лише рахуємо такі абзаци, щоб про це попередити.

import zlib from 'node:zlib';

/** Вміст одного файлу з ZIP-архіву (центральний каталог; методи 0 і 8). */
export function readZipEntry(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('файл не схожий на .docx (не ZIP-архів)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`невідомий метод стиснення ZIP (${method})`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const ENTITY = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITY[e] ?? m;
  });

// Вміст, якого Word не вставляє як текст абзацу: видалене у режимі правок, запасні копії малюнків, написи (текстові поля).
const SKIP = new Set(['w:del', 'w:moveFrom', 'mc:Fallback', 'w:txbxContent', 'w:pPr', 'w:rPr']);
// Але номер списку лежить саме в w:pPr — його помічаємо до пропуску.

/**
 * Розбір word/document.xml у блоки.
 * @returns {{blocks: Array<{type: 'p', text: string, numbered: boolean} | {type: 'tbl', rows: Array<Array<{blocks}>>}>}}
 */
export function parseDocumentXml(xml) {
  const root = { blocks: [] };
  const containers = [root];
  const tables = [];
  let para = null;
  let inRun = false;
  let inText = false;
  let skip = 0;
  const tokens = String(xml).match(/<[^>]*>|[^<]+/g) || [];
  for (const tok of tokens) {
    if (tok[0] !== '<') {
      if (!skip && inText && para) para.text += decode(tok);
      continue;
    }
    if (tok[1] === '?' || tok[1] === '!') continue;
    const close = tok[1] === '/';
    const selfClose = tok.endsWith('/>');
    const name = (close ? tok.slice(2) : tok.slice(1)).match(/^[^\s/>]+/)?.[0] || '';
    if (SKIP.has(name)) {
      if (name === 'w:pPr' && !close && !selfClose && para) para.inPPr = true;
      if (name === 'w:pPr' && close && para) para.inPPr = false;
      if (!selfClose) skip += close ? -1 : 1;
      continue;
    }
    if (skip) {
      if (name === 'w:numPr' && para?.inPPr && skip === 1) para.numbered = true;
      continue;
    }
    const cont = containers[containers.length - 1];
    switch (name) {
      case 'w:p':
        if (selfClose) cont.blocks.push({ type: 'p', text: '', numbered: false });
        else if (!close) para = { text: '', numbered: false };
        else if (para) {
          cont.blocks.push({ type: 'p', text: para.text, numbered: para.numbered });
          para = null;
        }
        break;
      case 'w:r':
        if (!selfClose) inRun = !close;
        break;
      case 'w:t':
        if (!selfClose) inText = !close;
        break;
      case 'w:tab':
        if (inRun && para) para.text += '\t';
        break;
      case 'w:br':
      case 'w:cr':
        // Розрив сторінки чи колонки Word не вставляє як новий рядок.
        if (inRun && para && !/w:type="(?:page|column)"/.test(tok)) para.text += '\n';
        break;
      case 'w:noBreakHyphen':
        if (inRun && para) para.text += '-';
        break;
      case 'w:tbl':
        if (close) tables.pop();
        else if (!selfClose) {
          const t = { type: 'tbl', rows: [] };
          cont.blocks.push(t);
          tables.push(t);
        }
        break;
      case 'w:tr':
        if (!close && !selfClose && tables.length) tables[tables.length - 1].rows.push([]);
        break;
      case 'w:tc':
        if (close) {
          if (containers.length > 1) containers.pop();
        } else if (tables.length) {
          const rows = tables[tables.length - 1].rows;
          if (!rows.length) rows.push([]);
          const c = { blocks: [] };
          rows[rows.length - 1].push(c);
          if (!selfClose) containers.push(c);
        }
        break;
      default:
        break;
    }
  }
  return root;
}

function cellText(cell) {
  return blocksText(cell.blocks);
}

/** Блоки → текст «як із Word»: абзац — рядок; рядок таблиці — клітинки через табуляцію (абзаци клітинки — новими рядками). */
export function blocksText(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type === 'p') out.push(b.text);
    else for (const row of b.rows) out.push(row.map(cellText).join('\t'));
  }
  return out.join('\n');
}

function countNumbered(blocks) {
  let n = 0;
  for (const b of blocks) {
    if (b.type === 'p') n += b.numbered ? 1 : 0;
    else for (const row of b.rows) for (const c of row) n += countNumbered(c.blocks);
  }
  return n;
}

/**
 * Текст документа .docx (Buffer) «як із Word».
 * @returns {{text: string, tables: number, numbered: number}}
 */
export function docxToText(buf) {
  const xml = readZipEntry(buf, 'word/document.xml');
  if (!xml) throw new Error('у файлі .docx немає word/document.xml');
  const root = parseDocumentXml(xml.toString('utf8'));
  const tables = (function count(bs) {
    return bs.reduce((s, b) => s + (b.type === 'tbl' ? 1 + b.rows.flat().reduce((t, c) => t + count(c.blocks), 0) : 0), 0);
  })(root.blocks);
  return { text: blocksText(root.blocks), tables, numbered: countNumbered(root.blocks) };
}
