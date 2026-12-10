// Читатель .xls (BIFF8) для тестов: ровно то, что пишет lib/xls-writer.js, —
// чтобы тесты проверяли сам файл, а не только описание листа. Тестов здесь нет;
// имя *.test.js — чтобы файл не уезжал на сервер (деплой исключает *.test.js).
//
// Разбор независим от записи: составной файл — по цепочке FAT из заголовка,
// стили — из записей FONT/FORMAT/XF/PALETTE, строки — из SST с CONTINUE.

const BUILTIN_FORMATS = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 14: 'm/d/yy', 49: '@' };

const DEFAULT_PALETTE = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
];

export function columnName(col) {
  let name = '';
  let n = col + 1;
  while (n > 0) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function readStream(bytes, wanted) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  signature.forEach((b, i) => {
    if (bytes[i] !== b) throw new Error('Не составной файл OLE2');
  });
  const sectorSize = 1 << view.getUint16(30, true);
  const fatCount = view.getUint32(44, true);
  const dirStart = view.getUint32(48, true);
  const sector = (n) => 512 + n * sectorSize;

  const fat = [];
  for (let i = 0; i < fatCount; i++) {
    const at = sector(view.getUint32(76 + i * 4, true));
    for (let j = 0; j < sectorSize / 4; j++) fat.push(view.getUint32(at + j * 4, true));
  }
  const chain = (start) => {
    const list = [];
    for (let s = start; s !== 0xfffffffe; s = fat[s]) {
      if (list.length > fat.length) throw new Error('Петля в FAT');
      list.push(s);
    }
    return list;
  };
  const readChain = (start, size) => {
    const out = new Uint8Array(chain(start).length * sectorSize);
    chain(start).forEach((s, i) => out.set(bytes.subarray(sector(s), sector(s) + sectorSize), i * sectorSize));
    return size === undefined ? out : out.subarray(0, size);
  };

  const dir = readChain(dirStart);
  const dirView = new DataView(dir.buffer);
  for (let at = 0; at < dir.length; at += 128) {
    const nameLength = dirView.getUint16(at + 64, true);
    let name = '';
    for (let i = 0; i < nameLength / 2 - 1; i++) name += String.fromCharCode(dirView.getUint16(at + i * 2, true));
    if (name === wanted) {
      const size = dirView.getUint32(at + 120, true);
      if (size < 4096) throw new Error('Поток в мини-потоке — читатель не поддерживает');
      return readChain(dirView.getUint32(at + 116, true), size);
    }
  }
  throw new Error(`Нет потока ${wanted}`);
}

function records(stream) {
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const list = [];
  let at = 0;
  while (at + 4 <= stream.length) {
    const type = view.getUint16(at, true);
    const length = view.getUint16(at + 2, true);
    if (type === 0 && length === 0) break; // дополнение нулями после последнего EOF
    list.push({ type, data: stream.subarray(at + 4, at + 4 + length), offset: at });
    at += 4 + length;
  }
  return list;
}

function dv(data) {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function utf16(data, at, count) {
  const view = dv(data);
  let text = '';
  for (let i = 0; i < count; i++) text += String.fromCharCode(view.getUint16(at + i * 2, true));
  return text;
}

function latin1(data, at, count) {
  let text = '';
  for (let i = 0; i < count; i++) text += String.fromCharCode(data[at + i]);
  return text;
}

function readString(data, at, lengthBytes) {
  const view = dv(data);
  const count = lengthBytes === 1 ? data[at] : view.getUint16(at, true);
  const flags = data[at + lengthBytes];
  const start = at + lengthBytes + 1;
  return flags & 1 ? utf16(data, start, count) : latin1(data, start, count);
}

// SST: строки могут переходить в CONTINUE, каждая часть — со своим флагом.
function readSst(parts) {
  const strings = [];
  let part = 0;
  let at = 8;
  const total = dv(parts[0]).getUint32(4, true);
  while (strings.length < total) {
    if (at >= parts[part].length) {
      part++;
      at = 0;
    }
    const data = parts[part];
    const count = dv(data).getUint16(at, true);
    let flags = data[at + 2];
    at += 3;
    let text = '';
    while (text.length < count) {
      if (at >= parts[part].length) {
        part++;
        at = 0;
        flags = parts[part][0];
        at = 1;
      }
      const chunk = parts[part];
      const wide = flags & 1;
      const room = Math.floor((chunk.length - at) / (wide ? 2 : 1));
      const take = Math.min(room, count - text.length);
      text += wide ? utf16(chunk, at, take) : latin1(chunk, at, take);
      at += take * (wide ? 2 : 1);
    }
    strings.push(text);
  }
  return strings;
}

function rkValue(rk) {
  const value = rk & 2
    ? rk >> 2
    : new DataView(new Uint32Array([0, rk & 0xfffffffc]).buffer).getFloat64(0, true);
  return rk & 1 ? value / 100 : value;
}

/**
 * @param {Uint8Array} bytes файл .xls
 * @returns {{sheets: Array<{name, cells: Map<string, {value, type, style, formula?}>, merges: string[],
 *   colWidths: number[], rowHeights: Map<number, number>, setup: object}>, records: number[],
 *   raw: Array<{type, data: Uint8Array, offset}>}}
 */
export function readXls(bytes) {
  const stream = readStream(bytes, 'Workbook');
  const list = records(stream);

  const fonts = [];
  const formats = { ...BUILTIN_FORMATS };
  const xfs = [];
  const palette = DEFAULT_PALETTE.slice();
  const sheetInfo = [];
  let strings = [];

  let i = 0;
  for (; i < list.length; i++) {
    const { type, data } = list[i];
    const view = dv(data);
    if (type === 0x0031) {
      fonts.push({
        size: view.getUint16(0, true) / 20,
        bold: view.getUint16(6, true) >= 700,
        name: readString(data, 14, 1),
      });
      if (fonts.length === 4) fonts.push(null); // индекса 4 нет
    } else if (type === 0x041e) {
      formats[view.getUint16(0, true)] = readString(data, 2, 2);
    } else if (type === 0x00e0) {
      const border1 = view.getUint32(10, true);
      const border2 = view.getUint32(14, true);
      const align = data[6];
      xfs.push({
        font: view.getUint16(0, true),
        format: view.getUint16(2, true),
        h: align & 7,
        wrap: Boolean(align & 8),
        v: (align >> 4) & 7,
        border: {
          left: border1 & 0xf,
          right: (border1 >> 4) & 0xf,
          top: (border1 >> 8) & 0xf,
          bottom: (border1 >> 12) & 0xf,
        },
        pattern: border2 >>> 26,
        fillIndex: view.getUint16(18, true) & 0x7f,
      });
    } else if (type === 0x0092) {
      const count = view.getUint16(0, true);
      for (let c = 0; c < count; c++) {
        palette[c] = [0, 1, 2].map((k) => data[2 + c * 4 + k].toString(16).padStart(2, '0')).join('').toUpperCase();
      }
    } else if (type === 0x0085) {
      sheetInfo.push({ offset: view.getUint32(0, true), name: readString(data, 6, 1) });
    } else if (type === 0x00fc) {
      const parts = [data];
      while (list[i + 1] && list[i + 1].type === 0x003c) parts.push(list[++i].data);
      strings = readSst(parts);
    } else if (type === 0x000a) {
      break;
    }
  }

  const styleOf = (index) => {
    const xf = xfs[index];
    const font = fonts[xf.font];
    return {
      font: { name: font.name, size: font.size, bold: font.bold },
      numFmt: formats[xf.format],
      h: ['general', 'left', 'center', 'right'][xf.h],
      v: ['top', 'center', 'bottom'][xf.v],
      wrap: xf.wrap,
      border: Object.fromEntries(Object.entries(xf.border).map(([side, style]) => [side, style > 0])),
      fill: xf.pattern === 1 ? palette[xf.fillIndex - 8] : null,
    };
  };

  const sheets = sheetInfo.map(({ offset, name }) => {
    const start = list.findIndex((r) => r.offset === offset);
    if (start === -1 || list[start].type !== 0x0809) throw new Error(`BOUNDSHEET «${name}» указывает не на BOF`);
    const sheet = { name, cells: new Map(), merges: [], colWidths: [], rowHeights: new Map(), setup: {} };
    for (let k = start + 1; k < list.length && list[k].type !== 0x000a; k++) {
      const { type, data } = list[k];
      const view = dv(data);
      const put = (value, valueType, extra = {}) => {
        const address = `${columnName(view.getUint16(2, true))}${view.getUint16(0, true) + 1}`;
        sheet.cells.set(address, { value, type: valueType, style: styleOf(view.getUint16(4, true)), ...extra });
      };
      if (type === 0x00fd) put(strings[view.getUint32(6, true)], 'string');
      else if (type === 0x0203) put(view.getFloat64(6, true), 'number');
      else if (type === 0x027e) put(rkValue(view.getUint32(6, true)), 'number');
      else if (type === 0x0201) put(null, 'blank');
      else if (type === 0x0006) {
        const size = view.getUint16(20, true);
        const refs = [];
        for (let t = 22; t < 22 + size;) {
          const token = data[t];
          if (token === 0x44 || token === 0x24) {
            refs.push(`${columnName(view.getUint16(t + 3, true) & 0x3fff)}${view.getUint16(t + 1, true) + 1}`);
            t += 5;
          } else if (token === 0x03) {
            t += 1;
          } else {
            throw new Error(`Неизвестный токен формулы 0x${token.toString(16)}`);
          }
        }
        put(view.getFloat64(6, true), 'formula', { formula: refs.join('+') });
      } else if (type === 0x00e5) {
        const count = view.getUint16(0, true);
        for (let m = 0; m < count; m++) {
          const [r1, r2, c1, c2] = [0, 1, 2, 3].map((n) => view.getUint16(2 + m * 8 + n * 2, true));
          sheet.merges.push(`${columnName(c1)}${r1 + 1}:${columnName(c2)}${r2 + 1}`);
        }
      } else if (type === 0x007d) {
        for (let c = view.getUint16(0, true); c <= view.getUint16(2, true); c++) sheet.colWidths[c] = view.getUint16(4, true);
      } else if (type === 0x0208) {
        sheet.rowHeights.set(view.getUint16(0, true) + 1, view.getUint16(6, true) & 0x7fff);
      } else if (type === 0x00a1) {
        Object.assign(sheet.setup, {
          paperSize: view.getUint16(0, true),
          fitToWidth: view.getUint16(6, true),
          fitToHeight: view.getUint16(8, true),
          landscape: !(view.getUint16(10, true) & 2),
        });
      } else if (type === 0x0081) {
        sheet.setup.fitToPage = Boolean(view.getUint16(0, true) & 0x0100);
      }
    }
    return sheet;
  });

  return { sheets, records: list.map((r) => r.type), raw: list };
}
