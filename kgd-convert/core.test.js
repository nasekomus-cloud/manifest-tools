import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  convertForKaliningrad,
  readManifest,
  splitContainerType,
  countryOfPort,
  parseDangerousGoods,
  hsCode,
  departurePort,
  portLabel,
  totalsLine,
  outputFileName,
  departurePorts,
  portKey,
  portWithoutCountry,
  OUTPUT_HEADERS,
} from './core.js';
import { readXls } from '../lib/xls-read.test.js';

// Заголовки манифеста системы — как в файле заказчика (C5:Z5, «Веc» с латинской c).
const HEADERS = [
  '№п/п', '№ контейнера', 'Футность', 'Порт отправления', 'Порт назначения', 'Веc груза', 'Веc тары', 'Общий Веc',
  'Опасные грузы', 'Темп-ра(для RF)', 'Негабаритные грузы(см)', '№ букинга', '№ коносамента', 'Пломбы', 'Груз',
  'Груз (перевод)', 'Количество мест', 'Тип мест', 'Экспедитор', 'Отправитель', 'Получатель', 'Вет.контроль',
  'Порт погрузки', 'Порт выгрузки',
];

const SHIPPER = 'GUANGDONG LANTONG IMPORT AND EXPORT TRADE CO., LTD. GUANGZHOU, CHINA';
const CONSIGNEE = 'AVTOTOR TERMINAL LIMITED LIABILITY 236013, KALININGRAD, RUSSIA';

function row(values) {
  return {
    num: 1, container: 'AMFU8647316', type: '40HC', pol: 'NANSHA,CHINA (CNNSA)', cargo: 2620, tare: 3850,
    dangerous: '', temperature: null, bl: 'OVPB26S000962A', seal: 'OVP-685975',
    cargoEn: 'BODY AND PARTS HS CODE: 8707109000',
    cargoRu: 'комплектующие для производства автомобилей код ТН ВЭД 8708999709',
    places: '11', packType: 'PACKAGES', shipper: SHIPPER, consignee: CONSIGNEE,
    ...values,
  };
}

function manifest(rows, { title = 'Список на выгрузку т/х FULLONG', voyage = 'Рейс №CY003W', sumRow = true } = {}) {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Manifest');
  if (title) sheet.getCell('C3').value = title;
  if (voyage) sheet.getCell('J3').value = voyage;
  HEADERS.forEach((h, i) => { sheet.getRow(5).getCell(3 + i).value = h; });
  rows.forEach((r, i) => {
    const values = [
      r.num, r.container, r.type, r.pol, 'KALININGRAD (RUKGD)', r.cargo, r.tare, r.cargo + r.tare, r.dangerous,
      r.temperature, null, null, r.bl, r.seal, r.cargoEn, r.cargoRu, r.places, r.packType, 'Неноминированный',
      r.shipper, r.consignee, null, 'Port Klang', 'KALININGRAD',
    ];
    values.forEach((v, k) => { if (v !== null && v !== '') sheet.getRow(6 + i).getCell(3 + k).value = v; });
  });
  if (sumRow) {
    const last = 5 + rows.length;
    const sum = 6 + rows.length;
    for (const col of ['H', 'I', 'J']) sheet.getCell(`${col}${sum}`).value = { formula: `SUM(${col}6:${col}${last})`, result: 0 };
  }
  return wb;
}

const ROWS = [
  row({}),
  row({ num: 2, container: 'BMOU4247032', cargo: 2720, tare: 3860, seal: 'OVP-685972', places: '9' }),
  row({
    num: 3, container: 'TRLU6890830', cargo: 4700, tare: 3860, bl: 'OVPB26SDG000172', dangerous: 'IMO 9 UN 3268;_x000D_',
    cargoEn: 'ENGINE AND PARTS HS CODE:8708999709',
  }),
  row({ num: 4, container: 'TGHU1234567', type: '20GP', cargo: 18000, tare: 2200, temperature: -18 }),
];

// Даты коносаментов: всем портам манифеста — 12.12.2026, если не задано иначе.
function billDatesFor(rows, overrides = {}) {
  return Object.fromEntries(departurePorts(rows.map((r) => ({ pol: r.pol }))).map(({ port }) => [port, overrides[port] || '2026-12-12']));
}

function convert(rows = ROWS, options = {}, billOverrides = {}) {
  const result = convertForKaliningrad(manifest(rows, options), { date: '2026-12-12', billDates: billDatesFor(rows, billOverrides) });
  assert.equal(result.ok, true, result.error);
  return { result, sheet: readXls(result.bytes).sheets[0] };
}

const value = (sheet, address) => sheet.cells.get(address)?.value ?? null;

/* ——— правила колонок ——— */

test('splitContainerType: размер числом и тип буквами', () => {
  assert.deepEqual(splitContainerType('40HC'), { size: 40, kind: 'HC' });
  assert.deepEqual(splitContainerType('20gp'), { size: 20, kind: 'GP' });
  assert.deepEqual(splitContainerType('45G1'), { size: 45, kind: 'G1' });
  assert.deepEqual(splitContainerType('FLAT'), { size: null, kind: 'FLAT' });
});

test('countryOfPort: по коду порта в скобках (полный ISO 3166), иначе страна после запятой', () => {
  assert.equal(countryOfPort('NANSHA,CHINA (CNNSA)'), 'CHINA');
  assert.equal(countryOfPort('ISTANBUL, Turkey (TRIST)'), 'TURKEY');
  assert.equal(countryOfPort('Port Klang (MYPKG)'), 'MALAYSIA');
  assert.equal(countryOfPort('El Dekheila(EGEDK)'), 'EGYPT');
  assert.equal(countryOfPort('Busan ( KRPUS )'), 'SOUTH KOREA');
  assert.equal(countryOfPort('Haiphong (VNHPH)'), 'VIETNAM');
  assert.equal(countryOfPort('Mersin (TRMER)'), 'TURKEY');
  assert.equal(countryOfPort('Durban (ZADUR)'), 'SOUTH AFRICA');
  // код важнее текста после запятой: там бывает провинция
  assert.equal(countryOfPort('QINGDAO,SHANDONG (CNTAO)'), 'CHINA');
  // без кода — только если после запятой страна из справочника
  assert.equal(countryOfPort('NANSHA,CHINA'), 'CHINA');
  assert.equal(countryOfPort('Kaohsiung, Taiwan'), 'TAIWAN');
  assert.equal(countryOfPort('Busan, Korea'), 'SOUTH KOREA');
  assert.equal(countryOfPort('Mersin, Türkiye'.normalize('NFD').replace(/[\u0300-\u036f]/g, '')), 'TURKEY');
  assert.equal(countryOfPort('QINGDAO,SHANDONG'), '');
  assert.equal(countryOfPort('Port Klang'), '');
  assert.equal(countryOfPort('GENOA'), '');
  // неизвестный код — пробуем название
  assert.equal(countryOfPort('Somewhere, India (XXABC)'), 'INDIA');
  assert.equal(countryOfPort('Somewhere (XXABC)'), '');
});

test('parseDangerousGoods: класс и UN числами, несколько — текстом', () => {
  assert.deepEqual(parseDangerousGoods('IMO 9 UN 3268;\r'), { imoClass: 9, un: 3268 });
  assert.deepEqual(parseDangerousGoods('IMO 2.1 UN 1950;'), { imoClass: 2.1, un: 1950 });
  assert.deepEqual(parseDangerousGoods('IMO 9 UN 3077,3082'), { imoClass: 9, un: '3077, 3082' });
  assert.deepEqual(parseDangerousGoods('IMO 3 UN 1263;\rIMO 8 UN 1760;'), { imoClass: '3, 8', un: '1263, 1760' });
  assert.deepEqual(parseDangerousGoods(''), { imoClass: null, un: null });
  assert.deepEqual(parseDangerousGoods(null), { imoClass: null, un: null });
});

test('hsCode: только из русского наименования; ведущий ноль — текстом', () => {
  assert.equal(hsCode('комплектующие код ТН ВЭД 8708999709'), 8708999709);
  assert.equal(hsCode('чай код ТН ВЭД 0902300000'), '0902300000');
  assert.equal(hsCode('мебель 9401610000'), 9401610000);
  assert.equal(hsCode('МЕБЕЛЬ'), null);
  // английский код не берётся, даже если русского нет
  assert.equal(hsCode('МЕБЕЛЬ', 'FURNITURE HS CODE: 9401610000'), null);
});

test('departurePort: сокращение из таблицы портов → порт и страна; неизвестный код — как есть, без страны', () => {
  assert.deepEqual(departurePort('CNNSA'), { port: 'NANSHA', country: 'CHINA', unknownCode: false });
  assert.deepEqual(departurePort(' egedk '), { port: 'EL DEKHEILA (Alexandria Old Port)', country: 'EGYPT', unknownCode: false });
  assert.deepEqual(departurePort('TRIST'), { port: 'ISTANBUL', country: 'TURKEY', unknownCode: false });
  assert.deepEqual(departurePort('CNXMN'), { port: 'CNXMN', country: '', unknownCode: true });
  assert.deepEqual(departurePort('NANSHA,CHINA (CNNSA)'), { port: 'NANSHA,CHINA (CNNSA)', country: 'CHINA', unknownCode: false });
  assert.deepEqual(departurePort('Port Klang'), { port: 'Port Klang', country: '', unknownCode: false });
  assert.equal(portLabel('CNSHA'), 'CNSHA — SHANGHAI');
  assert.equal(portLabel('Port Klang'), 'Port Klang');
});

test('порт кодом: в O и P — название и страна по таблице; пустые страна и HS code — жёлтым', () => {
  const rows = [
    row({ pol: 'CNQIN' }),
    row({ num: 2, container: 'BMOU4247032', pol: 'CNXMN', cargoRu: 'мебель', cargoEn: 'FURNITURE HS CODE: 9401610000' }),
  ];
  const { result, sheet } = convert(rows);
  assert.equal(value(sheet, 'O15'), 'QINGDAO');
  assert.equal(value(sheet, 'P15'), 'CHINA');
  assert.equal(value(sheet, 'U15'), 8708999709);
  assert.equal(sheet.cells.get('P15').style.fill, null);
  assert.equal(sheet.cells.get('U15').style.fill, null);
  assert.equal(value(sheet, 'O16'), 'CNXMN');
  assert.equal(value(sheet, 'P16'), null);
  assert.equal(value(sheet, 'U16'), null);
  assert.equal(sheet.cells.get('P16').style.fill, 'FFFF00');
  assert.equal(sheet.cells.get('U16').style.fill, 'FFFF00');
  assert.ok(result.warnings.some((w) => w.includes('нет кода ТН ВЭД')));
  assert.ok(result.warnings.some((w) => w.includes('CNXMN')));
});

test('totalsLine и outputFileName — как в образце', () => {
  assert.equal(
    totalsLine({ containers: 171, bySize: { 20: 0, 40: 171, 45: 0 } }),
    'Всего: 171; 20-ти футовых - 0; 40-ка футовых -171; 45-ти футовых - 0',
  );
  assert.equal(outputFileName('man_ FULLONG CY003W_PORT_KLANG_RUKGD_.xlsx'), 'man_ FULLONG CY003W_PORT_KLANG_RUKGD_.xls');
  assert.equal(outputFileName('a.XLSX'), 'a.xls');
});

test('departurePorts: порты в порядке появления, пробелы не плодят дублей', () => {
  const ports = departurePorts([
    { pol: 'NANSHA,CHINA (CNNSA)' }, { pol: ' Port Klang  (MYPKG)' }, { pol: 'NANSHA,CHINA (CNNSA) ' }, { pol: null },
  ]);
  assert.deepEqual(ports, [
    { port: 'NANSHA,CHINA (CNNSA)', rows: 2 }, { port: 'Port Klang (MYPKG)', rows: 1 }, { port: '', rows: 1 },
  ]);
  assert.equal(portKey('  a   b '), 'a b');
});

test('readManifest отдаёт порты отправления', () => {
  const read = readManifest(manifest([row({}), row({ num: 2, container: 'BMOU4247032', pol: 'Port Klang (MYPKG)' })]));
  assert.deepEqual(read.ports, [{ port: 'NANSHA,CHINA (CNNSA)', rows: 1 }, { port: 'Port Klang (MYPKG)', rows: 1 }]);
});

test('дата коносамента — своя у каждого порта отправления, дата судозахода — в шапке', () => {
  const rows = [
    row({}),
    row({ num: 2, container: 'BMOU4247032', pol: 'Port Klang (MYPKG)' }),
    row({ num: 3, container: 'CCLU6937567' }),
  ];
  const { sheet } = convert(rows, {}, { 'NANSHA,CHINA (CNNSA)': '2026-11-20', 'Port Klang (MYPKG)': '2026-11-27' });
  assert.equal(value(sheet, 'E10'), 46368); // 12.12.2026 — дата судозахода
  assert.equal(value(sheet, 'V15'), 46346); // 20.11.2026
  assert.equal(value(sheet, 'V16'), 46353); // 27.11.2026
  assert.equal(value(sheet, 'V17'), 46346);
});

test('порт без даты коносамента — ошибка с названием порта', () => {
  const rows = [row({}), row({ num: 2, container: 'BMOU4247032', pol: 'Port Klang (MYPKG)' })];
  const result = convertForKaliningrad(manifest(rows), {
    date: '2026-12-12', billDates: { 'NANSHA,CHINA (CNNSA)': '2026-11-20', 'Port Klang (MYPKG)': '' },
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /дату коносамента для порта отправления: Port Klang \(MYPKG\)/);
});

/* ——— файл целиком ——— */

test('шапка: ТрансЭксИм, судно и рейс из манифеста, дата судозахода', () => {
  const { result, sheet } = convert();
  assert.equal(result.vessel, 'FULLONG');
  assert.equal(result.voyage, 'CY003W');
  assert.equal(sheet.name, 'TDSheet');
  assert.equal(value(sheet, 'C1'), 'ООО "ТрансЭксИм"');
  assert.equal(value(sheet, 'C2'), 'ОГРН 1023900771916');
  assert.equal(value(sheet, 'C3'), 'ИНН 3905031995, КПП 390601001');
  assert.equal(value(sheet, 'E5'), 'МАНИФЕСТ ');
  assert.equal(value(sheet, 'A7'), 'Линия');
  assert.equal(value(sheet, 'D7'), 'ТрансЭксИм');
  assert.equal(value(sheet, 'D8'), 'ООО "ТрансЭксИм"');
  assert.equal(value(sheet, 'D9'), 'FULLONG');
  assert.equal(value(sheet, 'D10'), 'CY003W');
  assert.equal(value(sheet, 'E10'), 46368);
  assert.equal(sheet.cells.get('E10').style.numFmt, 'm/d/yy');
  assert.equal(sheet.cells.get('C1').style.font.bold, true);
});

test('заголовки в 13-й строке, 14-я пустая с рамкой, данные с 15-й', () => {
  const { sheet } = convert();
  OUTPUT_HEADERS.forEach((title, col) => {
    const address = `${String.fromCharCode(65 + col)}13`;
    assert.equal(value(sheet, address), title, address);
    assert.equal(sheet.cells.get(`${String.fromCharCode(65 + col)}14`).type, 'blank');
  });
  assert.equal(sheet.cells.get('A13').style.fill, 'C0C0C0');
  assert.equal(sheet.cells.get('E13').style.fill, 'C3D9DD');
  assert.equal(sheet.cells.get('J13').style.fill, 'C3D9DD');
  assert.equal(sheet.cells.get('K13').style.fill, 'C0C0C0');
  assert.deepEqual(sheet.cells.get('B14').style.border, { left: true, right: true, top: true, bottom: true });
  assert.equal(sheet.rowHeights.get(13), 1515);
  assert.equal(sheet.rowHeights.get(14), 225);
  assert.equal(value(sheet, 'A15'), 1);
});

test('строка данных: колонки как в образце', () => {
  const { sheet } = convert();
  const expected = {
    A15: 1, B15: 'OVPB26S000962A', C15: 'AMFU8647316', D15: 'OVP-685975', E15: 40, F15: 'HC', G15: 2620, H15: 3850,
    I15: '11', J15: 'PACKAGES', K15: 'комплектующие для производства автомобилей код ТН ВЭД 8708999709',
    L15: 'BODY AND PARTS HS CODE: 8707109000', M15: SHIPPER, N15: CONSIGNEE, O15: 'NANSHA,CHINA (CNNSA)',
    P15: 'CHINA', Q15: null, R15: null, S15: null, T15: null, U15: 8708999709, V15: 46368,
  };
  for (const [address, v] of Object.entries(expected)) assert.equal(value(sheet, address), v, address);
  assert.equal(sheet.cells.get('G15').style.numFmt, '#,##0.000');
  assert.equal(sheet.cells.get('V15').style.numFmt, 'm/d/yy');
  assert.equal(sheet.cells.get('U15').style.h, 'left');
  assert.deepEqual(sheet.cells.get('T15').style.font, { name: 'Arial', size: 8, bold: false });
  assert.deepEqual(sheet.cells.get('T15').style.border, { left: true, right: true, top: true, bottom: true });
});

test('опасный груз, температура и 20-футовый', () => {
  const { sheet } = convert();
  assert.equal(value(sheet, 'R17'), 9);
  assert.equal(value(sheet, 'S17'), 3268);
  assert.equal(value(sheet, 'L17'), 'ENGINE AND PARTS HS CODE:8708999709');
  assert.equal(value(sheet, 'E18'), 20);
  assert.equal(value(sheet, 'F18'), 'GP');
  assert.equal(value(sheet, 'Q18'), -18);
});

test('строка-довесок с СУММ() и пустые строки в данные не попадают', () => {
  const { result, sheet } = convert();
  assert.equal(result.summary.rows, 4);
  assert.equal(value(sheet, 'C19'), null); // сразу под данными — пусто
});

test('итоги под таблицей: число контейнеров по футам, тара, груз по футам формулой', () => {
  const { result, sheet } = convert();
  // данные — строки 15–18, последняя 18
  assert.equal(value(sheet, 'A21'), 'Всего: 4; 20-ти футовых - 1; 40-ка футовых -3; 45-ти футовых - 0');
  assert.ok(sheet.merges.includes('A21:I21'));
  assert.equal(sheet.cells.get('A21').style.fill, 'FFFF00');
  assert.equal(value(sheet, 'A23'), 'Общий вес тары по рейсу');
  assert.equal(value(sheet, 'A24'), 3850 + 3860 + 3860 + 2200);
  assert.equal(value(sheet, 'C24'), 'кг');
  assert.equal(value(sheet, 'A26'), 'Общий вес груза по рейсу');
  assert.equal(sheet.cells.get('A27').formula, 'C28+C29+C30');
  assert.equal(value(sheet, 'A27'), 2620 + 2720 + 4700 + 18000);
  assert.ok(sheet.merges.includes('A27:B27'));
  assert.deepEqual([value(sheet, 'A28'), value(sheet, 'C28')], ['20 футовые:', 18000]);
  assert.deepEqual([value(sheet, 'A29'), value(sheet, 'C29')], ['40 футовые:', 2620 + 2720 + 4700]);
  assert.deepEqual([value(sheet, 'A30'), value(sheet, 'C30')], ['45 футовые:', 0]);
  assert.equal(result.summary.tareTotal, 13770);
  assert.equal(sheet.rowHeights.get(19), 225);
});

test('контейнер под двумя коносаментами считается в итогах один раз, вес — по строкам', () => {
  const rows = [
    row({}),
    row({ num: 2, bl: 'OVPB26S000962B', cargo: 1000, tare: 0 }),
  ];
  const { result, sheet } = convert(rows);
  assert.equal(result.summary.containers, 1);
  assert.equal(result.summary.bySize[40], 1);
  assert.equal(result.summary.cargoBySize[40], 3620);
  assert.equal(value(sheet, 'A19'), 'Всего: 1; 20-ти футовых - 0; 40-ка футовых -1; 45-ти футовых - 0');
});

test('логотип ТрансЭксИм в углу и автофильтр в 14-й строке до последней строки данных', () => {
  const { result } = convert();
  const { raw } = readXls(result.bytes);
  const group = raw.findIndex((r) => r.type === 0x00eb);
  assert.ok(group > 0, 'есть MSODRAWINGGROUP');
  // начало JPEG логотипа в общей части рисунков
  const head = raw[group].data;
  const jpegAt = head.findIndex((b, i) => b === 0xff && head[i + 1] === 0xd8 && head[i + 2] === 0xff);
  assert.ok(jpegAt > 0);
  const objs = raw.filter((r) => r.type === 0x005d).map((r) => r.data[4]);
  assert.deepEqual(objs, [8, ...Array(22).fill(0x14)]); // картинка и 22 стрелки A:V
  const name = raw.find((r) => r.type === 0x0018).data;
  const area = new DataView(name.buffer, name.byteOffset + 16);
  assert.equal(area.getUint16(3, true), 13); // 14-я строка
  assert.equal(area.getUint16(5, true), 14 + ROWS.length - 1); // последняя строка данных (с нуля)
  assert.equal(area.getUint16(9, true), 21); // колонка V
});

test('печать: A4 альбомная, в ширину одной страницы; ширины колонок как в образце', () => {
  const { sheet } = convert();
  assert.deepEqual(sheet.setup, { paperSize: 9, fitToWidth: 1, fitToHeight: 0, landscape: true, fitToPage: true });
  assert.deepEqual(sheet.colWidths.slice(0, 3), [3114, 5077, 4181]);
  assert.equal(sheet.colWidths[21], 3840);
});

test('нестандартный размер — в итогах по футам не считается, есть предупреждение', () => {
  const { result } = convert([row({}), row({ num: 2, container: 'ABCU0000001', type: 'FLAT' })]);
  assert.equal(result.summary.containers, 2);
  assert.equal(result.summary.bySize[40], 1);
  assert.match(result.warnings.join(' '), /ABCU0000001/);
});

test('нет судна и рейса в шапке — пустые строки и предупреждения', () => {
  const { result, sheet } = convert(ROWS, { title: null, voyage: null });
  assert.equal(value(sheet, 'D9'), null);
  assert.equal(value(sheet, 'D10'), null);
  assert.equal(result.warnings.length, 2);
});

test('ошибки: нет даты, неверная дата, не тот файл, нет колонок, нет строк', () => {
  const wb = manifest(ROWS);
  assert.match(convertForKaliningrad(wb, {}).error, /дату судозахода/);
  assert.match(convertForKaliningrad(wb, { date: '2026-02-30' }).error, /дату судозахода/);

  const other = new ExcelJS.Workbook();
  other.addWorksheet('Лист1');
  assert.match(convertForKaliningrad(other, { date: '2026-12-12', billDates: {} }).error, /нет листа "Manifest"/);

  const noColumns = manifest(ROWS);
  noColumns.getWorksheet('Manifest').getCell('P5').value = 'Что-то';
  assert.match(readManifest(noColumns).error, /«Пломбы»/);

  assert.match(convertForKaliningrad(manifest([]), { date: '2026-12-12' }).error, /ни одной строки/);
});

/* ——— «BSC транзит» (профиль transit) — по образцу пользователя TENDA CY003W ——— */

function convertTransit(rows = ROWS, options = {}) {
  const result = convertForKaliningrad(manifest(rows, options), {
    date: '2026-12-28', billDates: billDatesFor(rows), profile: 'transit',
  });
  assert.equal(result.ok, true, result.error);
  return { result, sheet: readXls(result.bytes).sheets[0] };
}

test('portWithoutCountry: страна после запятой отрезается, только если это страна', () => {
  assert.equal(portWithoutCountry('QINGDAO, CHINA'), 'QINGDAO');
  assert.equal(portWithoutCountry('NANSHA,CHINA (CNNSA)'), 'NANSHA (CNNSA)');
  assert.equal(portWithoutCountry('QINGDAO,SHANDONG'), 'QINGDAO,SHANDONG');
  assert.equal(portWithoutCountry('Port Klang (MYPKG)'), 'Port Klang (MYPKG)');
  assert.equal(portWithoutCountry('BUSAN'), 'BUSAN');
});

test('транзит: шапка МЕТРОНОМ ШИППИНГ, линия OVP, данные сразу с 14-й строки', () => {
  const { sheet } = convertTransit();
  assert.equal(value(sheet, 'C1'), 'ООО "МЕТРОНОМ ШИППИНГ"');
  assert.equal(value(sheet, 'C2'), 'ОГРН 1257800092494');
  assert.equal(value(sheet, 'C3'), 'ИНН 7838133940, КПП 783801001');
  assert.equal(value(sheet, 'D7'), 'OVP');
  assert.equal(value(sheet, 'D8'), 'ООО "МЕТРОНОМ ШИППИНГ"');
  assert.equal(value(sheet, 'D9'), 'FULLONG');
  assert.equal(value(sheet, 'E10'), 46384);
  assert.equal(value(sheet, 'A13'), OUTPUT_HEADERS[0]);
  assert.equal(value(sheet, 'A14'), 1);
  assert.equal(value(sheet, 'C14'), 'AMFU8647316');
  assert.equal(sheet.rowHeights.get(14), 315);
  assert.equal(value(sheet, 'C17'), 'TGHU1234567'); // 4 строки — 14…17
  assert.equal(value(sheet, 'A20'), 'Всего: 4; 20-ти футовых - 1; 40-ка футовых -3; 45-ти футовых - 0');
});

test('транзит: HS code не заполняется и не красится, порт — без страны', () => {
  const { result, sheet } = convertTransit([
    row({ pol: 'QINGDAO, CHINA' }),
    row({ num: 2, container: 'BMOU4247032', pol: 'QINGDAO, CHINA', cargoRu: 'мебель' }),
  ]);
  for (const r of [14, 15]) {
    assert.equal(value(sheet, `U${r}`), null);
    assert.equal(sheet.cells.get(`U${r}`).style.fill, null);
    assert.equal(value(sheet, `O${r}`), 'QINGDAO');
    assert.equal(value(sheet, `P${r}`), 'CHINA');
  }
  assert.ok(!result.warnings.some((w) => w.includes('ТН ВЭД')));
});

test('транзит: без логотипа и автофильтра; имя файла с _BSC_TRANSIT', () => {
  const { result } = convertTransit();
  const { raw } = readXls(result.bytes);
  assert.equal(raw.some((r) => r.type === 0x00eb || r.type === 0x005d || r.type === 0x0018), false);
  assert.equal(
    outputFileName('man_import OVP_TENDA CY003W_NICT-RUPLP.xlsx', 'transit'),
    'man_import OVP_TENDA CY003W_NICT-RUPLP_BSC_TRANSIT.xls',
  );
  assert.throws(() => outputFileName('a.xlsx', 'nope'), /Неизвестный профиль/);
});
