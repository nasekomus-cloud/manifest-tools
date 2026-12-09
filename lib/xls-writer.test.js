import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeXls, excelDate, packCompoundFile } from './xls-writer.js';
import { readXls } from './xls-read.test.js';

function book(cells, extra = {}) {
  return writeXls({ defaultFont: { name: 'Arial', size: 8 }, sheets: [{ name: 'Лист', cells, ...extra }] });
}

test('excelDate: дни Excel в системе 1900', () => {
  assert.equal(excelDate(2026, 12, 12), 46368);
  assert.equal(excelDate(1900, 3, 1), 61);
  assert.equal(excelDate(2000, 1, 1), 36526);
});

test('составной файл: подпись OLE2, поток Workbook не короче 4096 байт', () => {
  const bytes = book([{ r: 0, c: 0, v: 'а' }]);
  assert.deepEqual([...bytes.subarray(0, 8)], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.equal(bytes.length % 512, 0);
  const { sheets } = readXls(bytes);
  assert.equal(sheets[0].name, 'Лист');
  assert.equal(sheets[0].cells.get('A1').value, 'а');
});

test('packCompoundFile: поток длиннее одного сектора FAT читается целиком', () => {
  // 70 000 байт — больше 128 секторов, нужен второй сектор FAT
  const stream = new Uint8Array(70000);
  stream.set([0x0a, 0x00, 0x00, 0x00]); // EOF, дальше нули
  const bytes = packCompoundFile(stream);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(44, true), 2); // секторов FAT
});

test('значения: строки по-русски, числа, пустые ячейки с оформлением', () => {
  const { sheets } = readXls(book([
    { r: 0, c: 0, v: 'ООО "ТрансЭксИм"' },
    { r: 0, c: 1, v: 2620.5 },
    { r: 1, c: 0, v: -3 },
    { r: 1, c: 2, v: null, s: { border: { left: true, right: true, top: true, bottom: true } } },
    { r: 2, c: 3, v: 'двух\nстрочный' },
    { r: 3, c: 0, v: 'ООО "ТрансЭксИм"' }, // та же строка — один элемент SST
  ]));
  const cells = sheets[0].cells;
  assert.equal(cells.get('A1').value, 'ООО "ТрансЭксИм"');
  assert.equal(cells.get('B1').value, 2620.5);
  assert.equal(cells.get('A2').value, -3);
  assert.equal(cells.get('C2').type, 'blank');
  assert.deepEqual(cells.get('C2').style.border, { left: true, right: true, top: true, bottom: true });
  assert.equal(cells.get('D3').value, 'двух\nстрочный');
  assert.equal(cells.get('A4').value, 'ООО "ТрансЭксИм"');
});

test('стили: шрифт, жирность, формат числа, выравнивание, перенос, заливка своим цветом', () => {
  const { sheets } = readXls(book([
    { r: 0, c: 0, v: 'Заголовок', s: { font: { name: 'Arial Narrow', size: 12, bold: true }, h: 'center', v: 'center', wrap: true, fill: 'C3D9DD' } },
    { r: 1, c: 0, v: 3850, s: { numFmt: '#,##0.000' } },
    { r: 2, c: 0, v: 46368, s: { numFmt: 'm/d/yy' } },
    { r: 3, c: 0, v: 1, s: { fill: 'FFFF00', h: 'left' } },
    { r: 4, c: 0, v: 2 },
  ]));
  const cells = sheets[0].cells;
  assert.deepEqual(cells.get('A1').style.font, { name: 'Arial Narrow', size: 12, bold: true });
  assert.equal(cells.get('A1').style.h, 'center');
  assert.equal(cells.get('A1').style.v, 'center');
  assert.equal(cells.get('A1').style.wrap, true);
  assert.equal(cells.get('A1').style.fill, 'C3D9DD');
  assert.equal(cells.get('A2').style.numFmt, '#,##0.000');
  assert.equal(cells.get('A3').style.numFmt, 'm/d/yy');
  assert.equal(cells.get('A4').style.fill, 'FFFF00');
  assert.equal(cells.get('A4').style.h, 'left');
  assert.deepEqual(cells.get('A5').style.font, { name: 'Arial', size: 8, bold: false });
  assert.equal(cells.get('A5').style.fill, null);
  assert.equal(cells.get('A5').style.v, 'bottom');
});

test('формула суммы ссылок: ссылки и готовый результат', () => {
  const { sheets } = readXls(book([
    { r: 0, c: 2, v: 1 },
    { r: 1, c: 2, v: 2 },
    { r: 2, c: 2, v: 3 },
    { r: 3, c: 0, v: { sumOf: [[0, 2], [1, 2], [2, 2]], result: 6 } },
  ]));
  const cell = sheets[0].cells.get('A4');
  assert.equal(cell.type, 'formula');
  assert.equal(cell.formula, 'C1+C2+C3');
  assert.equal(cell.value, 6);
});

test('ширины колонок, высоты строк, объединения, печать', () => {
  const { sheets } = readXls(book(
    [{ r: 0, c: 0, v: 'а' }, { r: 4, c: 0, v: 'б' }],
    {
      colWidths: [3114, 5077],
      rowHeights: { 0: 1515, 2: 225 },
      defaultRowHeight: 225,
      merges: [[4, 0, 4, 8]],
      landscape: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  ));
  const sheet = sheets[0];
  assert.deepEqual(sheet.colWidths.slice(0, 2), [3114, 5077]);
  assert.equal(sheet.rowHeights.get(1), 1515);
  assert.equal(sheet.rowHeights.get(3), 225);
  assert.deepEqual(sheet.merges, ['A5:I5']);
  assert.deepEqual(sheet.setup, { paperSize: 9, fitToWidth: 1, fitToHeight: 0, landscape: true, fitToPage: true });
});

test('SST: длинные строки переходят в CONTINUE и читаются без потерь', () => {
  const cells = [];
  const expected = [];
  for (let i = 0; i < 300; i++) {
    const text = `Строка ${i} ${'Ж'.repeat((i % 40) * 11)}`;
    expected.push(text);
    cells.push({ r: i, c: 0, v: text });
  }
  const huge = 'Ё'.repeat(9000); // 18 000 байт — одна строка через несколько CONTINUE
  cells.push({ r: 300, c: 0, v: huge });
  const { sheets, records } = readXls(book(cells));
  assert.ok(records.filter((type) => type === 0x003c).length >= 3);
  expected.forEach((text, i) => assert.equal(sheets[0].cells.get(`A${i + 1}`).value, text));
  assert.equal(sheets[0].cells.get('A301').value, huge);
});

test('несколько листов: BOUNDSHEET указывает на свой лист', () => {
  const bytes = writeXls({ sheets: [
    { name: 'Первый', cells: [{ r: 0, c: 0, v: 1 }] },
    { name: 'Второй', cells: [{ r: 0, c: 0, v: 2 }] },
  ] });
  const { sheets } = readXls(bytes);
  assert.deepEqual(sheets.map((s) => [s.name, s.cells.get('A1').value]), [['Первый', 1], ['Второй', 2]]);
});

test('ошибки: пустая книга, плохое имя листа, ячейка вне листа, непонятное значение', () => {
  assert.throws(() => writeXls({ sheets: [] }), /нет ни одного листа/);
  assert.throws(() => writeXls({ sheets: [{ name: 'a/b', cells: [] }] }), /имя листа/);
  assert.throws(() => book([{ r: 70000, c: 0, v: 1 }]), /вне листа/);
  assert.throws(() => book([{ r: 0, c: 300, v: 1 }]), /вне листа/);
  assert.throws(() => book([{ r: 0, c: 0, v: { foo: 1 } }]), /неподдерживаемое/);
  assert.throws(() => book([{ r: 0, c: 0, v: NaN }]), /не число/);
});
