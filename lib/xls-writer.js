// Запись книги в старом формате Excel 97–2003 (.xls, BIFF8) — без библиотек.
//
// ExcelJS, которым пользуются остальные инструменты, умеет только .xlsx, а
// бесплатная SheetJS пишет .xls без оформления (шрифтов, рамок, заливки).
// Здесь — ровно то подмножество BIFF8, которое нужно для таблицы с оформлением:
// шрифты, числовые форматы, выравнивание и перенос, тонкие рамки, сплошная
// заливка, ширина колонок, высота строк, объединённые ячейки, формула-сумма
// ссылок, параметры печати. Книга упаковывается в составной файл (CFB, OLE2)
// с одним потоком «Workbook».
//
// Чистый модуль: ни DOM, ни ExcelJS, только Uint8Array — работает и в
// браузере, и в Node (тесты).
//
// Описание формата — [MS-XLS] и [MS-CFB] (открытые спецификации Microsoft).

const MAX_RECORD_DATA = 8224; // больше в одну запись BIFF8 не помещается — дальше CONTINUE
const SECTOR = 512;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const NOSTREAM = 0xffffffff;

// Встроенные числовые форматы Excel: их номера не записываются записью FORMAT.
const BUILTIN_FORMATS = {
  General: 0,
  '0': 1,
  '0.00': 2,
  '#,##0': 3,
  '#,##0.00': 4,
  'm/d/yy': 14,
  '@': 49,
};
const FIRST_CUSTOM_FORMAT = 164;

// Стандартная палитра BIFF8, индексы 8–63 (цвет — 'RRGGBB').
const DEFAULT_PALETTE = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
];
const PALETTE_OFFSET = 8;
const AUTO_COLOR = 64; // «авто» — для рамок означает чёрный

const H_ALIGN = { general: 0, left: 1, center: 2, right: 3 };
const V_ALIGN = { top: 0, center: 1, bottom: 2 };

/* ——— байты ——— */

class ByteWriter {
  constructor(size = 1024) {
    this.buf = new Uint8Array(size);
    this.view = new DataView(this.buf.buffer);
    this.length = 0;
  }

  ensure(extra) {
    if (this.length + extra <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(value) {
    this.ensure(1);
    this.view.setUint8(this.length, value);
    this.length += 1;
  }

  u16(value) {
    this.ensure(2);
    this.view.setUint16(this.length, value, true);
    this.length += 2;
  }

  u32(value) {
    this.ensure(4);
    this.view.setUint32(this.length, value >>> 0, true);
    this.length += 4;
  }

  f64(value) {
    this.ensure(8);
    this.view.setFloat64(this.length, value, true);
    this.length += 8;
  }

  bytes(array) {
    this.ensure(array.length);
    this.buf.set(array, this.length);
    this.length += array.length;
  }

  // Символы строки как UTF-16LE (без длины и флагов).
  utf16(text) {
    this.ensure(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      this.view.setUint16(this.length, text.charCodeAt(i), true);
      this.length += 2;
    }
  }

  result() {
    return this.buf.slice(0, this.length);
  }
}

function body(build) {
  const writer = new ByteWriter(64);
  build(writer);
  return writer.result();
}

// XLUnicodeString: длина (2 байта), флаг 1 (UTF-16), символы.
function unicodeString(writer, text) {
  writer.u16(text.length);
  writer.u8(1);
  writer.utf16(text);
}

// ShortXLUnicodeString: длина (1 байт), флаг 1, символы.
function shortUnicodeString(writer, text) {
  writer.u8(text.length);
  writer.u8(1);
  writer.utf16(text);
}

/* ——— стили ——— */

function normalizeColor(color) {
  const hex = String(color).replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(hex)) throw new Error(`Цвет «${color}» — нужен вид RRGGBB`);
  return hex;
}

class StyleTable {
  constructor(defaultFont) {
    this.defaultFont = { name: defaultFont.name, size: defaultFont.size, bold: false };
    this.fonts = [];
    this.fontIndex = new Map();
    this.formats = [];
    this.formatIndex = new Map();
    this.palette = DEFAULT_PALETTE.slice();
    this.paletteChanged = false;
    this.nextCustomColor = this.palette.length - 1; // свои цвета — с конца палитры, где редко используемые
    this.xfs = [];
    this.xfIndex = new Map();
  }

  font(font = {}) {
    const name = font.name || this.defaultFont.name;
    const size = font.size || this.defaultFont.size;
    const bold = Boolean(font.bold);
    const key = `${name}|${size}|${bold}`;
    if (!this.fontIndex.has(key)) {
      this.fonts.push({ name, size, bold });
      // Индекс 4 в BIFF не существует: пятая запись FONT получает номер 5.
      // Первые четыре — шрифты по умолчанию (0–3), свои начинаются с 5.
      this.fontIndex.set(key, 5 + this.fonts.length - 1);
    }
    return this.fontIndex.get(key);
  }

  format(numFmt) {
    if (numFmt === undefined || numFmt === null) return 0;
    if (typeof numFmt === 'number') return numFmt;
    if (Object.prototype.hasOwnProperty.call(BUILTIN_FORMATS, numFmt)) return BUILTIN_FORMATS[numFmt];
    if (!this.formatIndex.has(numFmt)) {
      const index = FIRST_CUSTOM_FORMAT + this.formats.length;
      this.formats.push({ index, code: numFmt });
      this.formatIndex.set(numFmt, index);
    }
    return this.formatIndex.get(numFmt);
  }

  color(color) {
    const hex = normalizeColor(color);
    const found = this.palette.indexOf(hex);
    if (found !== -1) return PALETTE_OFFSET + found;
    if (this.nextCustomColor < 16) throw new Error('Слишком много своих цветов для палитры .xls');
    this.palette[this.nextCustomColor] = hex;
    this.paletteChanged = true;
    return PALETTE_OFFSET + this.nextCustomColor--;
  }

  // Номер XF для стиля ячейки; одинаковые стили — один XF.
  xf(style = {}) {
    const key = JSON.stringify(style);
    if (this.xfIndex.has(key)) return this.xfIndex.get(key);

    const border = style.border || {};
    const borderColor = border.color ? this.color(border.color) : AUTO_COLOR;
    const xf = {
      font: this.font(style.font),
      format: this.format(style.numFmt),
      h: H_ALIGN[style.h || 'general'],
      v: V_ALIGN[style.v || 'bottom'],
      wrap: Boolean(style.wrap),
      left: border.left ? 1 : 0,
      right: border.right ? 1 : 0,
      top: border.top ? 1 : 0,
      bottom: border.bottom ? 1 : 0,
      borderColor,
      fill: style.fill ? this.color(style.fill) : null,
    };
    if (xf.h === undefined) throw new Error(`Неизвестное выравнивание «${style.h}»`);
    if (xf.v === undefined) throw new Error(`Неизвестное выравнивание «${style.v}»`);
    // 0–14 — стилевые XF, 15 — XF ячейки по умолчанию, свои — с 16.
    const index = 16 + this.xfs.length;
    this.xfs.push(xf);
    this.xfIndex.set(key, index);
    return index;
  }
}

/* ——— записи BIFF ——— */

class BiffStream {
  constructor() {
    this.out = new ByteWriter(64 * 1024);
  }

  get position() {
    return this.out.length;
  }

  record(type, data = new Uint8Array(0)) {
    if (data.length > MAX_RECORD_DATA) throw new Error(`Запись 0x${type.toString(16)} длиннее ${MAX_RECORD_DATA} байт`);
    this.out.u16(type);
    this.out.u16(data.length);
    this.out.bytes(data);
  }
}

function bof(type) {
  // Версия BIFF8, сборка и год — как у Excel 2003.
  return body((w) => {
    w.u16(0x0600);
    w.u16(type);
    w.u16(0x4f5a);
    w.u16(0x07cd);
    w.u32(0x000200c9);
    w.u32(0x00000806);
  });
}

function fontRecord(font) {
  return body((w) => {
    w.u16(Math.round(font.size * 20)); // высота в двадцатых долях пункта
    w.u16(font.bold ? 1 : 0); // бит 0 — жирный (так пишет Excel); не курсив, не зачёркнутый
    w.u16(0x7fff); // цвет — авто
    w.u16(font.bold ? 700 : 400);
    w.u16(0); // ни верхнего, ни нижнего индекса
    w.u8(0); // без подчёркивания
    w.u8(0); // семейство
    w.u8(204); // кириллица
    w.u8(0);
    shortUnicodeString(w, font.name);
  });
}

function formatRecord(format) {
  return body((w) => {
    w.u16(format.index);
    unicodeString(w, format.code);
  });
}

function xfRecord(xf, { style, parent = 0 }) {
  return body((w) => {
    w.u16(xf.font);
    w.u16(xf.format);
    // защита: ячейка заблокирована; стилевой XF — бит 2 и родитель 0xFFF
    w.u16(style ? 0xfff5 : (parent << 4) | 0x0001);
    w.u8(xf.h | (xf.wrap ? 0x08 : 0) | (xf.v << 4));
    w.u8(0); // поворот
    w.u8(0); // отступ
    // У XF ячейки биты 2–7 — «свой» формат/шрифт/выравнивание/рамка/заливка/защита.
    w.u8(style ? 0x00 : 0xfc);
    const color = xf.borderColor;
    w.u32(
      xf.left
        | (xf.right << 4)
        | (xf.top << 8)
        | (xf.bottom << 12)
        | ((xf.left ? color : 0) << 16)
        | ((xf.right ? color : 0) << 23),
    );
    w.u32(
      (xf.top ? color : 0)
        | ((xf.bottom ? color : 0) << 7)
        | ((xf.fill !== null ? 1 : 0) << 26), // сплошная заливка
    );
    w.u16((xf.fill !== null ? xf.fill : AUTO_COLOR) | (65 << 7)); // цвет заливки | фон — авто
  });
}

const DEFAULT_XF = {
  font: 0,
  format: 0,
  h: 0,
  v: 2,
  wrap: false,
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
  borderColor: 0,
  fill: null,
};

function cellKey(row, col) {
  return row * 256 + col;
}

/* ——— SST: общая таблица строк ——— */

// Пишет SST и CONTINUE, возвращает данные для EXTSST.
function writeSst(stream, strings, totalRefs) {
  const buckets = [];
  const perBucket = Math.max(8, Math.ceil(strings.length / 128));

  let chunks = [];
  let current = new ByteWriter(MAX_RECORD_DATA);
  let currentStart = stream.position; // где начнётся текущая запись (заголовок)
  const header = body((w) => {
    w.u32(totalRefs);
    w.u32(strings.length);
  });
  current.bytes(header);

  const flush = () => {
    chunks.push(current.result());
    current = new ByteWriter(MAX_RECORD_DATA);
  };

  // Позиции считаются заранее: каждая запись — 4 байта заголовка + данные.
  let written = 0; // байт в уже закрытых записях, вместе с заголовками
  const recordOffset = () => currentStart + written + 4;

  strings.forEach((text, i) => {
    // Заголовок строки (длина + флаг) и хотя бы один символ не разрываются.
    if (MAX_RECORD_DATA - current.length < 5) {
      written += 4 + current.length;
      flush();
    }
    if (i % perBucket === 0) {
      buckets.push({ ib: recordOffset() + current.length, cbOffset: current.length + 4 });
    }
    current.u16(text.length);
    current.u8(1);
    let rest = text;
    while (rest.length) {
      const room = Math.floor((MAX_RECORD_DATA - current.length) / 2);
      if (room === 0) {
        written += 4 + current.length;
        flush();
        current.u8(1); // продолжение строки в CONTINUE начинается с флага
        continue;
      }
      const part = rest.slice(0, room);
      current.utf16(part);
      rest = rest.slice(part.length);
    }
  });
  flush();

  chunks.forEach((chunk, i) => stream.record(i === 0 ? 0x00fc : 0x003c, chunk));

  stream.record(0x00ff, body((w) => {
    w.u16(perBucket);
    for (const bucket of buckets) {
      w.u32(bucket.ib);
      w.u16(bucket.cbOffset);
      w.u16(0);
    }
  }));
}

/* ——— лист ——— */

function prepareSheet(sheet, styles, sst) {
  const cells = new Map();
  for (const cell of sheet.cells || []) {
    const { r, c } = cell;
    if (!Number.isInteger(r) || r < 0 || r > 65535) throw new Error(`Строка ${r} вне листа .xls (до 65 536)`);
    if (!Number.isInteger(c) || c < 0 || c > 255) throw new Error(`Колонка ${c} вне листа .xls (до 256)`);
    const value = cell.v;
    const prepared = { r, c, xf: styles.xf(cell.s) };
    if (value === null || value === undefined || value === '') {
      prepared.kind = 'blank';
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error(`Ячейка R${r + 1}C${c + 1}: не число`);
      prepared.kind = 'number';
      prepared.value = value;
    } else if (typeof value === 'string') {
      prepared.kind = 'string';
      prepared.sst = sst.add(value);
    } else if (value && Array.isArray(value.sumOf)) {
      prepared.kind = 'formula';
      prepared.refs = value.sumOf;
      prepared.value = Number(value.result) || 0;
    } else {
      throw new Error(`Ячейка R${r + 1}C${c + 1}: неподдерживаемое значение`);
    }
    cells.set(cellKey(r, c), prepared);
  }
  const sorted = [...cells.values()].sort((a, b) => a.r - b.r || a.c - b.c);

  const rowHeights = new Map(Object.entries(sheet.rowHeights || {}).map(([r, h]) => [Number(r), h]));
  const rowNumbers = new Set([...rowHeights.keys(), ...sorted.map((cell) => cell.r)]);
  return { sheet, cells: sorted, rows: [...rowNumbers].sort((a, b) => a - b), rowHeights };
}

function writeSheet(stream, prepared) {
  const { sheet, cells, rows, rowHeights } = prepared;
  const defaultRowHeight = sheet.defaultRowHeight || 255;

  stream.record(0x0809, bof(0x0010));
  stream.record(0x000d, body((w) => w.u16(1))); // CALCMODE — автоматически
  stream.record(0x000c, body((w) => w.u16(100))); // CALCCOUNT
  stream.record(0x000f, body((w) => w.u16(1))); // REFMODE — A1
  stream.record(0x0011, body((w) => w.u16(0))); // ITERATION
  stream.record(0x0010, body((w) => w.f64(0.001))); // DELTA
  stream.record(0x005f, body((w) => w.u16(1))); // SAVERECALC
  stream.record(0x002a, body((w) => w.u16(0))); // PRINTHEADERS
  stream.record(0x002b, body((w) => w.u16(0))); // PRINTGRIDLINES
  stream.record(0x0082, body((w) => w.u16(1))); // GRIDSET
  stream.record(0x0080, body((w) => { w.u32(0); w.u32(0); })); // GUTS
  stream.record(0x0225, body((w) => { w.u16(0); w.u16(defaultRowHeight); })); // DEFAULTROWHEIGHT

  const fitToPage = Boolean(sheet.fitToWidth || sheet.fitToHeight);
  // WSBOOL: показывать символы структуры; бит 8 — вписать при печати в страницы
  stream.record(0x0081, body((w) => w.u16(0x0400 | (fitToPage ? 0x0100 : 0))));
  stream.record(0x0014, new Uint8Array(0)); // HEADER — пустой колонтитул
  stream.record(0x0015, new Uint8Array(0)); // FOOTER
  stream.record(0x0083, body((w) => w.u16(sheet.centerHorizontally ? 1 : 0))); // HCENTER
  stream.record(0x0084, body((w) => w.u16(0))); // VCENTER

  const margins = sheet.margins || {};
  const marginRecords = [[0x0026, margins.left], [0x0027, margins.right], [0x0028, margins.top], [0x0029, margins.bottom]];
  for (const [type, value] of marginRecords) {
    if (value !== undefined) stream.record(type, body((w) => w.f64(value)));
  }

  stream.record(0x00a1, body((w) => { // SETUP
    w.u16(sheet.paperSize || 9); // 9 — A4
    w.u16(sheet.scale || 100);
    w.u16(1); // первая страница
    w.u16(sheet.fitToWidth || 0);
    w.u16(sheet.fitToHeight || 0);
    // бит 1 — книжная; бит 2 — настройки принтера не заданы
    w.u16(sheet.landscape ? 0x0000 : 0x0002);
    w.u16(600);
    w.u16(600);
    w.f64(margins.header ?? 0.5);
    w.f64(margins.footer ?? 0.5);
    w.u16(1); // копий
  }));

  stream.record(0x0055, body((w) => w.u16(sheet.defaultColWidth || 8))); // DEFCOLWIDTH
  (sheet.colWidths || []).forEach((width, col) => {
    if (!width) return;
    stream.record(0x007d, body((w) => { // COLINFO
      w.u16(col);
      w.u16(col);
      w.u16(Math.round(width));
      w.u16(15);
      w.u16(0);
      w.u16(0);
    }));
  });

  const lastRow = rows.length ? rows[rows.length - 1] : 0;
  const lastCol = cells.reduce((max, cell) => Math.max(max, cell.c), 0);
  stream.record(0x0200, body((w) => { // DIMENSIONS
    w.u32(0);
    w.u32(cells.length ? lastRow + 1 : 0);
    w.u16(0);
    w.u16(cells.length ? lastCol + 1 : 0);
    w.u16(0);
  }));

  const cellsByRow = new Map();
  for (const cell of cells) {
    if (!cellsByRow.has(cell.r)) cellsByRow.set(cell.r, []);
    cellsByRow.get(cell.r).push(cell);
  }

  // Строки — блоками по 32: сначала записи ROW блока, потом его ячейки.
  for (let start = 0; start < rows.length; start += 32) {
    const block = rows.slice(start, start + 32);
    for (const r of block) {
      const rowCells = cellsByRow.get(r) || [];
      const height = rowHeights.get(r);
      stream.record(0x0208, body((w) => {
        w.u16(r);
        w.u16(rowCells.length ? rowCells[0].c : 0);
        w.u16(rowCells.length ? rowCells[rowCells.length - 1].c + 1 : 0);
        w.u16(height || defaultRowHeight);
        w.u16(0);
        w.u16(0);
        w.u16(0x0100 | (height ? 0x0040 : 0)); // высота задана вручную
        w.u16(15);
      }));
    }
    for (const r of block) {
      for (const cell of cellsByRow.get(r) || []) writeCell(stream, cell);
    }
  }

  stream.record(0x023e, body((w) => { // WINDOW2
    w.u16(0x06b6); // сетка, заголовки, нули, лист выбран и активен
    w.u16(0);
    w.u16(0);
    w.u32(64);
    w.u16(0);
    w.u16(0);
    w.u32(0);
  }));

  const merges = sheet.merges || [];
  for (let i = 0; i < merges.length; i += 1000) {
    const part = merges.slice(i, i + 1000);
    stream.record(0x00e5, body((w) => { // MERGEDCELLS
      w.u16(part.length);
      for (const [r1, c1, r2, c2] of part) {
        w.u16(r1);
        w.u16(r2);
        w.u16(c1);
        w.u16(c2);
      }
    }));
  }

  stream.record(0x000a); // EOF
}

function writeCell(stream, cell) {
  if (cell.kind === 'blank') {
    stream.record(0x0201, body((w) => { w.u16(cell.r); w.u16(cell.c); w.u16(cell.xf); }));
  } else if (cell.kind === 'number') {
    stream.record(0x0203, body((w) => { w.u16(cell.r); w.u16(cell.c); w.u16(cell.xf); w.f64(cell.value); }));
  } else if (cell.kind === 'string') {
    stream.record(0x00fd, body((w) => { w.u16(cell.r); w.u16(cell.c); w.u16(cell.xf); w.u32(cell.sst); }));
  } else {
    // Формула «ссылка + ссылка + …»: ptgRefV (0x44) и ptgAdd (0x03), ссылки относительные.
    const tokens = body((w) => {
      cell.refs.forEach(([r, c], i) => {
        w.u8(0x44);
        w.u16(r);
        w.u16(0xc000 | c);
        if (i > 0) w.u8(0x03);
      });
    });
    stream.record(0x0006, body((w) => {
      w.u16(cell.r);
      w.u16(cell.c);
      w.u16(cell.xf);
      w.f64(cell.value); // посчитанный результат — виден сразу, до пересчёта
      w.u16(0);
      w.u32(0);
      w.u16(tokens.length);
      w.bytes(tokens);
    }));
  }
}

/* ——— книга ——— */

/**
 * Собирает книгу .xls (BIFF8).
 *
 * Ячейка: `{r, c, v, s}` — строка и колонка с нуля, значение (число, строка,
 * пусто — ячейка только с оформлением, `{sumOf: [[r, c], …], result}` — формула
 * суммы ссылок с готовым результатом) и стиль:
 * `{font: {name, size, bold}, numFmt, h: 'left'|'center'|'right', v: 'top'|'center'|'bottom',
 *   wrap, border: {left, right, top, bottom, color}, fill: 'RRGGBB'}`.
 * Даты — числом дней Excel (см. `excelDate`) с форматом 'm/d/yy'.
 *
 * Лист: `{name, cells, colWidths: [1/256 ширины символа, по колонке с A],
 * defaultColWidth, defaultRowHeight, rowHeights: {строка: twips}, merges: [[r1, c1, r2, c2]],
 * landscape, paperSize, scale, fitToWidth, fitToHeight, centerHorizontally,
 * margins: {left, right, top, bottom, header, footer} (в дюймах)}`.
 *
 * @param {{sheets: object[], defaultFont?: {name: string, size: number}}} book
 * @returns {Uint8Array} файл .xls целиком
 */
export function writeXls(book) {
  if (!book || !Array.isArray(book.sheets) || book.sheets.length === 0) {
    throw new Error('В книге нет ни одного листа');
  }
  const defaultFont = book.defaultFont || { name: 'Arial', size: 10 };
  const styles = new StyleTable(defaultFont);

  const strings = [];
  const stringIndex = new Map();
  let stringRefs = 0;
  const sst = {
    add(text) {
      stringRefs++;
      if (!stringIndex.has(text)) {
        stringIndex.set(text, strings.length);
        strings.push(text);
      }
      return stringIndex.get(text);
    },
  };
  const prepared = book.sheets.map((sheet) => {
    const name = String(sheet.name || '');
    if (!name || name.length > 31 || /[\\/?*[\]:]/.test(name)) throw new Error(`Недопустимое имя листа «${name}»`);
    return prepareSheet(sheet, styles, sst);
  });

  const stream = new BiffStream();
  stream.record(0x0809, bof(0x0005));
  stream.record(0x00e1, body((w) => w.u16(1200))); // INTERFACEHDR
  stream.record(0x00c1, body((w) => w.u16(0))); // MMS
  stream.record(0x00e2); // INTERFACEEND
  stream.record(0x0042, body((w) => w.u16(1200))); // CODEPAGE — UTF-16
  stream.record(0x0161, body((w) => w.u16(0))); // DSF
  stream.record(0x0019, body((w) => w.u16(0))); // WINDOWPROTECT
  stream.record(0x0012, body((w) => w.u16(0))); // PROTECT
  stream.record(0x0013, body((w) => w.u16(0))); // PASSWORD
  stream.record(0x003d, body((w) => { // WINDOW1
    w.u16(0);
    w.u16(0);
    w.u16(0x4000);
    w.u16(0x2000);
    w.u16(0x0038);
    w.u16(0);
    w.u16(0);
    w.u16(1);
    w.u16(600);
  }));
  stream.record(0x0040, body((w) => w.u16(0))); // BACKUP
  stream.record(0x008d, body((w) => w.u16(0))); // HIDEOBJ
  stream.record(0x0022, body((w) => w.u16(0))); // DATEMODE — 1900
  stream.record(0x000e, body((w) => w.u16(1))); // PRECISION
  stream.record(0x00da, body((w) => w.u16(0))); // BOOKBOOL

  const baseFont = { name: defaultFont.name, size: defaultFont.size, bold: false };
  for (let i = 0; i < 4; i++) stream.record(0x0031, fontRecord(baseFont));
  for (const font of styles.fonts) stream.record(0x0031, fontRecord(font));
  for (const format of styles.formats) stream.record(0x041e, formatRecord(format));

  for (let i = 0; i < 15; i++) stream.record(0x00e0, xfRecord(DEFAULT_XF, { style: true }));
  stream.record(0x00e0, xfRecord(DEFAULT_XF, { style: false }));
  for (const xf of styles.xfs) stream.record(0x00e0, xfRecord(xf, { style: false }));

  stream.record(0x0293, body((w) => { w.u16(0x8000); w.u8(0); w.u8(0xff); })); // STYLE «Обычный»

  if (styles.paletteChanged) {
    stream.record(0x0092, body((w) => { // PALETTE
      w.u16(styles.palette.length);
      for (const hex of styles.palette) {
        w.u8(parseInt(hex.slice(0, 2), 16));
        w.u8(parseInt(hex.slice(2, 4), 16));
        w.u8(parseInt(hex.slice(4, 6), 16));
        w.u8(0);
      }
    }));
  }

  // BOUNDSHEET хранит позицию BOF листа — она станет известна позже, вписываем потом.
  const sheetPointers = prepared.map(({ sheet }) => {
    const at = stream.position + 4;
    stream.record(0x0085, body((w) => {
      w.u32(0);
      w.u8(0); // видимый
      w.u8(0); // рабочий лист
      shortUnicodeString(w, sheet.name);
    }));
    return at;
  });

  stream.record(0x008c, body((w) => { w.u16(7); w.u16(7); })); // COUNTRY — Россия
  writeSst(stream, strings, stringRefs);
  stream.record(0x000a); // EOF

  prepared.forEach((sheet, i) => {
    stream.out.view.setUint32(sheetPointers[i], stream.position, true);
    writeSheet(stream, sheet);
  });

  return packCompoundFile(stream.out.result());
}

/* ——— составной файл (CFB) ——— */

function directoryEntry(writer, { name, type, child = NOSTREAM, start = ENDOFCHAIN, size = 0 }) {
  const begin = writer.length;
  if (name) {
    writer.utf16(name);
    writer.u16(0);
  }
  while (writer.length < begin + 64) writer.u8(0);
  writer.u16(name ? (name.length + 1) * 2 : 0);
  writer.u8(type);
  writer.u8(name ? 1 : 0); // чёрный узел
  writer.u32(NOSTREAM); // левый сосед
  writer.u32(NOSTREAM); // правый сосед
  writer.u32(child);
  for (let i = 0; i < 16 + 4 + 8 + 8; i++) writer.u8(0); // CLSID, флаги, даты
  writer.u32(start);
  writer.u32(size);
  writer.u32(0);
}

/**
 * Упаковывает поток «Workbook» в составной файл. Поток короче 4096 байт пришлось
 * бы класть в «мини-поток» — вместо этого он дополняется нулями до 4096 (так
 * делает и xlwt: после EOF Excel ничего не читает).
 *
 * @param {Uint8Array} workbook
 * @returns {Uint8Array}
 */
export function packCompoundFile(workbook) {
  const size = Math.max(workbook.length, 4096);
  const dataSectors = Math.ceil(size / SECTOR);
  const dirSectors = 1;
  let fatSectors = 1;
  while (fatSectors * (SECTOR / 4) < dataSectors + dirSectors + fatSectors) fatSectors++;
  if (fatSectors > 109) throw new Error('Файл слишком большой для .xls (больше ~7 МБ)');

  const dirStart = dataSectors;
  const fatStart = dataSectors + dirSectors;
  const totalSectors = fatStart + fatSectors;

  const out = new ByteWriter(SECTOR * (totalSectors + 1));

  // Заголовок
  out.bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  for (let i = 0; i < 16; i++) out.u8(0);
  out.u16(0x003e);
  out.u16(0x0003);
  out.u16(0xfffe);
  out.u16(9); // сектор 512 байт
  out.u16(6); // мини-сектор 64 байта
  for (let i = 0; i < 6; i++) out.u8(0);
  out.u32(0); // секторов каталога (в версии 3 — 0)
  out.u32(fatSectors);
  out.u32(dirStart);
  out.u32(0);
  out.u32(4096);
  out.u32(ENDOFCHAIN); // мини-FAT нет
  out.u32(0);
  out.u32(ENDOFCHAIN); // DIFAT за пределами заголовка нет
  out.u32(0);
  for (let i = 0; i < 109; i++) out.u32(i < fatSectors ? fatStart + i : FREESECT);

  // Поток книги
  out.bytes(workbook);
  for (let i = workbook.length; i < dataSectors * SECTOR; i++) out.u8(0);

  // Каталог: корень, Workbook и два пустых места
  directoryEntry(out, { name: 'Root Entry', type: 5, child: 1 });
  directoryEntry(out, { name: 'Workbook', type: 2, start: 0, size });
  directoryEntry(out, { name: '', type: 0, start: 0 });
  directoryEntry(out, { name: '', type: 0, start: 0 });

  // FAT
  const fat = new Array(fatSectors * (SECTOR / 4)).fill(FREESECT);
  for (let i = 0; i < dataSectors; i++) fat[i] = i === dataSectors - 1 ? ENDOFCHAIN : i + 1;
  fat[dirStart] = ENDOFCHAIN;
  for (let i = 0; i < fatSectors; i++) fat[fatStart + i] = FATSECT;
  for (const entry of fat) out.u32(entry);

  return out.result();
}

/**
 * Дата → число дней Excel (система 1900), без времени. Месяц — с 1.
 *
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {number}
 */
export function excelDate(year, month, day) {
  return Date.UTC(year, month - 1, day) / 86400000 + 25569;
}
