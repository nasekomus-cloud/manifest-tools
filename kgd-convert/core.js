// «BSC выгрузка» (манифест для Калининграда): манифест системы (.xlsx, формат lib/manifest-format.js)
// → манифест ТрансЭксИм в старом формате Excel (.xls, лист TDSheet).
//
// Раскладка выходного файла восстановлена по образцу пользователя (2026-12-09,
// FULLONG CY003W, 171 контейнер: все колонки всех строк совпали с правилами ниже):
// шапка ТрансЭксИм в строках 1–10, заголовки — 13-я строка, 14-я всегда пустая
// (с рамкой), данные с 15-й, под ними итоги по 20/40/45 футам.
//
// Тот же код делает «BSC транзит» (bsc-transit/, профиль `transit`): манифест по
// форме БСК на транзитный груз — образец пользователя 2026-12-10 (TENDA CY003W,
// 5 контейнеров): реквизиты ООО «МЕТРОНОМ ШИППИНГ», линия OVP, без пустой
// 14-й строки (данные с 14-й), без логотипа и автофильтра, порт отправления без
// страны («QINGDAO, CHINA» → QINGDAO), HS code не заполняется вовсе. Отличия
// профилей — только в PROFILES ниже.
//
// Чистый модуль: ExcelJS не импортирует (книгу даёт вызывающий), .xls пишет
// lib/xls-writer.js.

import {
  SHEET_NAME,
  COLUMN_HEADER_ROW,
  DATA_START_ROW,
  readVoyageHeader,
} from '../lib/manifest-format.js?v=202609121930';
import { writeXls, excelDate } from '../lib/xls-writer.js?v=202612101800';
import { COUNTRY_BY_CODE, COUNTRY_ALIASES } from './countries.js?v=202612101500';
import { PORT_BY_CODE } from './ports.js?v=202612101900';
import { LOGO_JPEG_BASE64 } from './logo.js?v=202612101800';

export const OUTPUT_SHEET_NAME = 'TDSheet';

// Шапка — как в образце, одна для всех рейсов.
export const COMPANY_LINES = ['ООО "ТрансЭксИм"', 'ОГРН 1023900771916', 'ИНН 3905031995, КПП 390601001'];
export const LINE_NAME = 'ТрансЭксИм';
export const CUSTOMER_NAME = 'ООО "ТрансЭксИм"';

/**
 * Чем отличаются выходные файлы двух инструментов.
 * emptyRow — пустая строка с рамкой между заголовками и данными;
 * logo/autoFilter — логотип ТрансЭксИм и автофильтр;
 * hsCode — HS code из русского наименования (иначе колонка всегда пустая, без заливки);
 * portWithoutCountry — «QINGDAO, CHINA» → QINGDAO (страна и так в соседней колонке);
 * fileSuffix — дописывается к имени результата перед .xls.
 */
export const PROFILES = {
  kaliningrad: {
    companyLines: COMPANY_LINES,
    lineName: LINE_NAME,
    customerName: CUSTOMER_NAME,
    emptyRow: true,
    logo: true,
    autoFilter: true,
    hsCode: true,
    portWithoutCountry: false,
    fileSuffix: '',
  },
  transit: {
    companyLines: ['ООО "МЕТРОНОМ ШИППИНГ"', 'ОГРН 1257800092494', 'ИНН 7838133940, КПП 783801001'],
    lineName: 'OVP',
    customerName: 'ООО "МЕТРОНОМ ШИППИНГ"',
    emptyRow: false,
    logo: false,
    autoFilter: false,
    hsCode: false,
    portWithoutCountry: true,
    fileSuffix: '_BSC_TRANSIT',
  },
};

function profileOf(name) {
  const profile = PROFILES[name || 'kaliningrad'];
  if (!profile) throw new Error(`Неизвестный профиль выгрузки: ${name}`);
  return profile;
}

export const OUTPUT_HEADERS = [
  '№\nп/п', 'Коносамент', 'Контейнер', 'Номер пломбы', 'Разм.', 'Тип', 'Вес\nгруза,\nкг.', 'Вес\nКНТР,\nкг.',
  'Кол-во\nмест', 'Ед. изм.\nместа', 'Наименование\nгруза на русском языке', 'Наименование\nгруза на английском языке',
  'Отправитель,\n(англ.)', 'Получатель,\n(англ.)', 'Порт отправления,\n(англ.)', 'Страна отправления,\n(англ.)',
  'Температурный режим', 'IMO class', 'UN number', 'Mother vessel', 'HS code', 'Дата коносамента',
];

// Колонки манифеста системы: ключ → заголовок в 5-й строке.
const INPUT_COLUMNS = {
  num: '№п/п',
  container: '№ контейнера',
  type: 'Футность',
  pol: 'Порт отправления',
  cargo: 'Веc груза',
  tare: 'Веc тары',
  dangerous: 'Опасные грузы',
  temperature: 'Темп-ра(для RF)',
  bl: '№ коносамента',
  seal: 'Пломбы',
  cargoEn: 'Груз',
  cargoRu: 'Груз (перевод)',
  places: 'Количество мест',
  packType: 'Тип мест',
  shipper: 'Отправитель',
  consignee: 'Получатель',
};

const SIZES = [20, 40, 45];

/* ——— чтение манифеста ——— */

function cellValue(cell) {
  const value = cell.value;
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('');
    if ('result' in value) return value.result ?? null;
    if ('text' in value) return value.text;
    if ('error' in value) return null;
    return null;
  }
  return value;
}

function text(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/_x000D_/g, '\r');
}

function normalizeHeader(value) {
  return text(value).toLowerCase().replace(/c/g, 'с').replace(/\s+/g, '');
}

function toNumber(value) {
  if (typeof value === 'number') return value;
  const trimmed = text(value).trim().replace(/\s/g, '').replace(',', '.');
  if (trimmed === '') return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : null;
}

// Число, если это число (в том числе записанное текстом «171»), иначе текст как есть.
function numberOrText(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  return value;
}

function findColumns(sheet) {
  const wanted = new Map(Object.entries(INPUT_COLUMNS).map(([key, title]) => [normalizeHeader(title), key]));
  const columns = {};
  const row = sheet.getRow(COLUMN_HEADER_ROW);
  const last = Math.max(sheet.columnCount || 0, row.cellCount || 0);
  for (let col = 1; col <= last; col++) {
    const key = wanted.get(normalizeHeader(cellValue(row.getCell(col))));
    if (key && !columns[key]) columns[key] = col;
  }
  return columns;
}

/**
 * Строки манифеста системы: по одной на строку листа с номером контейнера
 * (строка-довесок с СУММ() под данными и пустые строки пропускаются).
 *
 * @param {import('exceljs').Workbook} workbook
 * @returns {{ok: true, rows: object[], vessel: string, voyage: string} | {ok: false, error: string}}
 */
export function readManifest(workbook) {
  const sheet = workbook.getWorksheet(SHEET_NAME);
  if (!sheet) return { ok: false, error: `В файле нет листа "${SHEET_NAME}" — это не манифест из системы.` };

  const columns = findColumns(sheet);
  const missing = Object.keys(INPUT_COLUMNS).filter((key) => !columns[key]).map((key) => `«${INPUT_COLUMNS[key]}»`);
  if (missing.length) {
    return {
      ok: false,
      error: `В ${COLUMN_HEADER_ROW}-й строке листа "${SHEET_NAME}" нет ${missing.length > 1 ? 'колонок' : 'колонки'} ${missing.join(', ')}.`,
    };
  }

  const rows = [];
  for (let r = DATA_START_ROW; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const get = (key) => cellValue(row.getCell(columns[key]));
    const container = text(get('container')).trim();
    if (!container) continue;
    const entry = { sourceRow: r };
    for (const key of Object.keys(INPUT_COLUMNS)) entry[key] = get(key);
    entry.container = container;
    rows.push(entry);
  }
  if (!rows.length) return { ok: false, error: 'В манифесте не найдено ни одной строки с номером контейнера.' };

  const header = readVoyageHeader(workbook);
  return { ok: true, rows, ports: departurePorts(rows), vessel: header.vessel || '', voyage: header.voyage || '' };
}

/** Ключ порта отправления: текст ячейки без пробелов по краям и без двойных пробелов. */
export function portKey(value) {
  return text(value).trim().replace(/\s+/g, ' ');
}

/**
 * Порты отправления манифеста в порядке первого появления, с числом строк:
 * для каждого на странице спрашивается своя дата коносамента.
 *
 * @param {Array<{pol: any}>} rows строки readManifest
 * @returns {Array<{port: string, rows: number}>} port '' — порт в строке не указан
 */
export function departurePorts(rows) {
  const counts = new Map();
  for (const row of rows) {
    const key = portKey(row.pol);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].map(([port, count]) => ({ port, rows: count }));
}

/** Подпись порта для сообщений и страницы. */
export function portLabel(port) {
  if (!port) return '(порт не указан)';
  const known = PORT_BY_CODE[port.toUpperCase()];
  return known ? `${port} — ${known.port}` : port;
}

/* ——— правила колонок ——— */

/** «40HC» → {size: 40, kind: 'HC'}; не разобрался — размер null, тип как есть. */
export function splitContainerType(value) {
  const raw = text(value).trim();
  const match = raw.match(/^(\d{2})\s*([A-Za-z0-9]*)$/);
  if (!match) return { size: null, kind: raw };
  return { size: Number(match[1]), kind: match[2].toUpperCase() };
}

// Название страны без пробелов и знаков — для сравнения текста после запятой
// со справочником («Turkey» ≡ TURKEY, «Hong Kong» ≡ HONG KONG).
const compactName = (value) => value.toUpperCase().replace(/[^A-Z]/g, '');
const COUNTRY_BY_NAME = new Map([
  ...Object.values(COUNTRY_BY_CODE).map((name) => [compactName(name), name]),
  ...Object.entries(COUNTRY_ALIASES),
]);

/**
 * Страна отправления по порту. Сначала — по коду порта UN/LOCODE (первые две
 * буквы — код страны ISO 3166) в скобках в конце: «Port Klang (MYPKG)» → MALAYSIA.
 * Голый код без скобок не принимается: «GENOA» иначе стал бы Грузией (GE).
 * Кода нет или он неизвестен — текст после последней запятой, но только если это
 * страна из справочника («NANSHA,CHINA» → CHINA; «QINGDAO,SHANDONG» — провинция,
 * не страна → пусто).
 */
export function countryOfPort(value) {
  const raw = text(value).trim();
  const code = raw.match(/\(\s*([A-Za-z]{2})[A-Za-z0-9]{3}\s*\)\s*$/);
  if (code) {
    const country = COUNTRY_BY_CODE[code[1].toUpperCase()];
    if (country) return country;
  }
  const name = raw.replace(/\([^)]*\)\s*$/, '').trim();
  if (name.includes(',')) {
    return COUNTRY_BY_NAME.get(compactName(name.slice(name.lastIndexOf(',') + 1))) || '';
  }
  return '';
}

/**
 * «IMO 9 UN 3268;» → {imoClass: 9, un: 3268}. Несколько записей («IMO 9 UN 3077,3082»,
 * «IMO 3 UN 1263; IMO 8 UN 1760») — текстом через запятую. Нет опасного груза — пусто.
 */
export function parseDangerousGoods(value) {
  const classes = [];
  const uns = [];
  for (const match of text(value).matchAll(/IMO\s*:?\s*([\d.]+)\s*UN\s*:?\s*([\d,\s]+)/gi)) {
    if (!classes.includes(match[1])) classes.push(match[1]);
    for (const un of match[2].split(/[,\s]+/).filter(Boolean)) if (!uns.includes(un)) uns.push(un);
  }
  const asValue = (list) => {
    if (!list.length) return null;
    if (list.length === 1 && /^\d+(\.\d+)?$/.test(list[0]) && !/^0\d/.test(list[0])) return Number(list[0]);
    return list.join(', ');
  };
  return { imoClass: asValue(classes), un: asValue(uns) };
}

// Порт отправления записан одним кодом («CNNSA»), а не названием.
const PORT_CODE = /^[A-Z]{2}[A-Z0-9]{3}$/;

/**
 * Порт и страна отправления для колонок O и P. Сокращённое обозначение из
 * таблицы пользователя (`PORT_BY_CODE`: «CNNSA» → NANSHA, CHINA) заменяется
 * названием; код не из таблицы остаётся как есть, страна пустая (`unknownCode`).
 * Иначе — название как в манифесте и страна по `countryOfPort`.
 */
export function departurePort(value, { withoutCountry = false } = {}) {
  const raw = text(value).trim();
  const known = PORT_BY_CODE[raw.toUpperCase()];
  if (known) return { port: known.port, country: known.country, unknownCode: false };
  if (PORT_CODE.test(raw)) return { port: raw, country: '', unknownCode: true };
  const country = countryOfPort(raw);
  return { port: withoutCountry ? portWithoutCountry(raw) : raw, country, unknownCode: false };
}

/**
 * «QINGDAO, CHINA» → QINGDAO: страна после последней запятой отрезается, только
 * если это действительно страна из справочника («QINGDAO,SHANDONG» — провинция,
 * остаётся как есть). Код порта в скобках остаётся: «Port Klang (MYPKG)».
 */
export function portWithoutCountry(value) {
  const raw = text(value).trim();
  const codeMatch = raw.match(/\s*\([^)]*\)\s*$/);
  const code = codeMatch ? codeMatch[0].trim() : '';
  const name = codeMatch ? raw.slice(0, codeMatch.index).trim() : raw;
  const comma = name.lastIndexOf(',');
  if (comma < 0 || !COUNTRY_BY_NAME.has(compactName(name.slice(comma + 1)))) return raw;
  const port = name.slice(0, comma).trim();
  return code ? `${port} ${code}` : port;
}

/**
 * Код ТН ВЭД — только из русского наименования («… код ТН ВЭД 8708999709», иначе
 * любые 10 цифр подряд). Английское наименование не используется (решение
 * пользователя 2026-12-10: коды в двух графах бывают разными); нет кода — null,
 * ячейка остаётся пустой и заливается жёлтым. Числом, как в образце; код с
 * ведущим нулём — текстом, иначе ноль пропадёт.
 */
export function hsCode(cargoRu) {
  const patterns = [/ТН\s*ВЭД\D{0,10}(\d{6,10})/i, /(?<!\d)(\d{10})(?!\d)/];
  for (const pattern of patterns) {
    const match = text(cargoRu).match(pattern);
    if (match) return match[1].startsWith('0') ? match[1] : Number(match[1]);
  }
  return null;
}

/* ——— выходной лист ——— */

const FONT_TITLE = { name: 'Arial', size: 12, bold: true };
const FONT_VALUE = { name: 'Arial', size: 12 };
const FONT_NARROW = { name: 'Arial Narrow', size: 12 };
const FONT_NARROW_BOLD = { name: 'Arial Narrow', size: 12, bold: true };
const FONT_DATA = { name: 'Arial', size: 8 };
const WEIGHT_FORMAT = '#,##0.000';
const DATE_FORMAT = 'm/d/yy'; // встроенный формат 14 — Excel показывает дату по-русски (12.12.2026)
const FILL_GREY = 'C0C0C0';
const FILL_BLUE = 'C3D9DD';
const FILL_YELLOW = 'FFFF00';
const BLACK = '000000';
const ALL_BORDERS = { left: true, right: true, top: true, bottom: true };

const HEADER_ROW = 13; // номера строк — как в Excel, с 1
const EMPTY_ROW = 14; // только в профиле с emptyRow, иначе данные начинаются с неё
const COLUMN_WIDTHS = [
  3114, 5077, 4181, 4693, 3797, 2176, 3541, 3370, 2688, 3925, 9898, 15232, 13482, 13141, 4138, 3072, 2688, 2048,
  4352, 2474, 6784, 3840,
];
const ROW_HEIGHT = 315; // 15,75 пт
const LOW_ROW_HEIGHT = 225;
const HEADER_ROW_HEIGHT = 1515;

function headerStyle(col) {
  const blue = col >= 4 && col <= 9; // E:J
  const wrap = col === 0 || col >= 6; // A и G:V — заголовки в несколько строк
  return {
    font: FONT_NARROW_BOLD, h: 'center', v: 'center', wrap,
    border: { left: true, right: true, top: true, color: BLACK },
    fill: blue ? FILL_BLUE : FILL_GREY,
  };
}

function dataStyle(col) {
  const style = { font: FONT_DATA, border: ALL_BORDERS };
  if (col === 6 || col === 7) style.numFmt = WEIGHT_FORMAT; // G, H
  if (col === 20) style.h = 'left'; // U
  if (col === 21) style.numFmt = DATE_FORMAT; // V
  return style;
}

/** «2026-12-12» → {year, month, day} или null. */
function parseIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day };
}

const COL_COUNTRY = 15; // P
const COL_HS = 20; // U

function outputRow(entry, index, billDateSerial, profile) {
  const type = splitContainerType(entry.type);
  const dangerous = parseDangerousGoods(entry.dangerous);
  const departure = departurePort(entry.pol, { withoutCountry: profile.portWithoutCountry });
  const hs = profile.hsCode ? hsCode(entry.cargoRu) : null;
  // Пустые страна и HS code — жёлтым: их надо вписать руками.
  const highlight = new Set();
  if (!departure.country) highlight.add(COL_COUNTRY);
  if (profile.hsCode && hs === null) highlight.add(COL_HS);
  return {
    highlight,
    unknownCode: departure.unknownCode ? departure.port : null,
    size: type.size,
    container: entry.container,
    cargo: toNumber(entry.cargo) ?? 0,
    tare: toNumber(entry.tare) ?? 0,
    values: [
      toNumber(entry.num) ?? index + 1,
      text(entry.bl).trim(),
      entry.container,
      numberOrText(entry.seal),
      type.size,
      type.kind,
      toNumber(entry.cargo),
      toNumber(entry.tare),
      numberOrText(entry.places),
      numberOrText(entry.packType),
      numberOrText(entry.cargoRu),
      numberOrText(entry.cargoEn),
      numberOrText(entry.shipper),
      numberOrText(entry.consignee),
      departure.port || null,
      departure.country || null,
      numberOrText(entry.temperature),
      dangerous.imoClass,
      dangerous.un,
      null, // Mother vessel — в образце пусто
      hs,
      billDateSerial,
    ],
  };
}

function summarize(rows) {
  const containers = new Set();
  const bySize = { 20: new Set(), 40: new Set(), 45: new Set() };
  const cargoBySize = { 20: 0, 40: 0, 45: 0 };
  let tareTotal = 0;
  let cargoTotal = 0;
  const otherSizes = new Set();
  for (const row of rows) {
    containers.add(row.container);
    tareTotal += row.tare;
    cargoTotal += row.cargo;
    if (SIZES.includes(row.size)) {
      bySize[row.size].add(row.container);
      cargoBySize[row.size] += row.cargo;
    } else {
      otherSizes.add(row.container);
    }
  }
  const round = (n) => Math.round(n * 1000) / 1000;
  return {
    rows: rows.length,
    containers: containers.size,
    bySize: { 20: bySize[20].size, 40: bySize[40].size, 45: bySize[45].size },
    cargoBySize: { 20: round(cargoBySize[20]), 40: round(cargoBySize[40]), 45: round(cargoBySize[45]) },
    cargoTotal: round(cargoTotal),
    tareTotal: round(tareTotal),
    otherSizes: [...otherSizes],
  };
}

/** Текст итоговой строки — дословно как в образце (у «40-ка футовых -171» без пробела). */
export function totalsLine(summary) {
  return `Всего: ${summary.containers}; 20-ти футовых - ${summary.bySize[20]}; `
    + `40-ка футовых -${summary.bySize[40]}; 45-ти футовых - ${summary.bySize[45]}`;
}

/**
 * Описание листа для lib/xls-writer.js: ячейки (строки и колонки с нуля),
 * высоты, ширины, объединения, печать.
 */
export function buildSheet({ vessel, voyage, rows, summary, dateSerial, profile: profileName }) {
  const profile = profileOf(profileName);
  const firstDataRow = profile.emptyRow ? EMPTY_ROW + 1 : EMPTY_ROW;
  const cells = [];
  const rowHeights = {};
  const put = (row, col, v, s) => cells.push({ r: row - 1, c: col, v, s });
  const height = (row, h) => { rowHeights[row - 1] = h; };

  for (let row = 1; row <= 11; row++) height(row, ROW_HEIGHT);
  height(12, LOW_ROW_HEIGHT);
  height(HEADER_ROW, HEADER_ROW_HEIGHT);
  if (profile.emptyRow) height(EMPTY_ROW, LOW_ROW_HEIGHT);

  profile.companyLines.forEach((line, i) => put(1 + i, 2, line, { font: FONT_TITLE }));
  put(5, 4, 'МАНИФЕСТ ', { font: FONT_TITLE });
  put(7, 0, 'Линия', { font: FONT_TITLE });
  put(7, 3, profile.lineName, { font: FONT_VALUE });
  put(8, 0, 'Заказчик', { font: FONT_TITLE });
  put(8, 3, profile.customerName, { font: FONT_VALUE });
  put(9, 0, 'Судно', { font: FONT_TITLE });
  put(9, 3, vessel || null, { font: FONT_VALUE });
  put(10, 0, 'Рейс судна, дата судозахода', { font: FONT_TITLE });
  put(10, 3, voyage || null, { font: FONT_VALUE });
  put(10, 4, dateSerial, { font: FONT_VALUE, numFmt: DATE_FORMAT });

  OUTPUT_HEADERS.forEach((title, col) => {
    put(HEADER_ROW, col, title, headerStyle(col));
    // 14-я строка всегда пустая — только рамка
    if (profile.emptyRow) put(EMPTY_ROW, col, null, {
      font: FONT_NARROW_BOLD, h: 'center', v: 'center', wrap: headerStyle(col).wrap, border: ALL_BORDERS,
    });
  });

  rows.forEach((row, i) => {
    const rowNumber = firstDataRow + i;
    height(rowNumber, ROW_HEIGHT);
    row.values.forEach((value, col) => {
      const style = dataStyle(col);
      put(rowNumber, col, value, row.highlight.has(col) ? { ...style, fill: FILL_YELLOW } : style);
    });
  });

  // Итоги — те же места относительно последней строки данных, что в образце.
  const last = firstDataRow + rows.length - 1;
  const footer = (offset) => last + offset;
  const narrow = { font: FONT_NARROW, h: 'left' };
  const black = (sides) => ({ ...sides, color: BLACK });
  for (let offset = 1; offset <= 12; offset++) height(footer(offset), offset === 1 ? LOW_ROW_HEIGHT : ROW_HEIGHT);

  put(footer(2), 0, null, { ...narrow, border: black({ bottom: true }) });
  put(footer(2), 1, null, { ...narrow, border: black({ bottom: true }) });

  const totalStyle = { ...narrow, fill: FILL_YELLOW };
  put(footer(3), 0, totalsLine(summary), totalStyle);
  for (let col = 1; col <= 8; col++) put(footer(3), col, null, totalStyle);

  put(footer(5), 0, 'Общий вес тары по рейсу', { ...narrow, border: black({ bottom: true }) });
  put(footer(5), 1, null, { ...narrow, border: black({ bottom: true }) });
  put(footer(6), 0, summary.tareTotal, { ...narrow, numFmt: WEIGHT_FORMAT, fill: FILL_YELLOW });
  put(footer(6), 2, 'кг', narrow);

  put(footer(8), 0, 'Общий вес груза по рейсу', narrow);
  const sumStyle = { ...narrow, numFmt: WEIGHT_FORMAT, fill: FILL_YELLOW, border: black(ALL_BORDERS) };
  const sizeRows = SIZES.map((size, i) => ({ size, row: footer(10 + i) }));
  const cargoSum = SIZES.reduce((sum, size) => sum + summary.cargoBySize[size], 0);
  put(footer(9), 0, { sumOf: sizeRows.map(({ row }) => [row - 1, 2]), result: cargoSum }, sumStyle);
  put(footer(9), 1, null, sumStyle);
  put(footer(9), 2, null, { ...narrow, border: black({ left: true, bottom: true }) });
  sizeRows.forEach(({ size, row }, i) => {
    const lastLine = i === SIZES.length - 1;
    put(row, 0, `${size} футовые:`, {
      ...narrow, border: black({ left: true, right: !lastLine, top: true, bottom: true }),
    });
    put(row, 1, null, { ...narrow, border: black(ALL_BORDERS) });
    put(row, 2, summary.cargoBySize[size], {
      ...narrow, numFmt: WEIGHT_FORMAT, fill: FILL_YELLOW, border: black({ left: true, right: true, bottom: true }),
    });
  });

  return {
    name: OUTPUT_SHEET_NAME,
    cells,
    colWidths: COLUMN_WIDTHS,
    defaultColWidth: 8,
    defaultRowHeight: LOW_ROW_HEIGHT,
    rowHeights,
    merges: [
      [footer(3) - 1, 0, footer(3) - 1, 8], // «Всего: …» — A:I
      [footer(9) - 1, 0, footer(9) - 1, 1], // общий вес груза — A:B
    ],
    // Логотип — в тех же границах, что в образце: от A1 до B5 со сдвигами внутри ячеек.
    ...(profile.logo
      ? { images: [{ jpeg: logoBytes(), from: { r: 0, c: 0, dx: 267, dy: 85 }, to: { r: 4, c: 1, dx: 757, dy: 110 } }] }
      : {}),
    // Стрелки автофильтра — в пустой 14-й строке (как в образце), область — до последней строки данных.
    ...(profile.autoFilter
      ? { autoFilter: { r: EMPTY_ROW - 1, c1: 0, c2: OUTPUT_HEADERS.length - 1, lastRow: last - 1 } }
      : {}),
    landscape: true,
    paperSize: 9,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.3937, right: 0.3937, top: 0.3937, bottom: 0.3937, header: 0, footer: 0 },
  };
}

let logo = null;
function logoBytes() {
  if (!logo) logo = Uint8Array.from(atob(LOGO_JPEG_BASE64), (ch) => ch.charCodeAt(0));
  return logo;
}

/** Имя результата — как у входного файла (у транзита — с «_BSC_TRANSIT»), с расширением .xls. */
export function outputFileName(fileName, profile) {
  const base = String(fileName || 'manifest').replace(/\.xlsx?$/i, '');
  return `${base}${profileOf(profile).fileSuffix}.xls`;
}

/**
 * Манифест системы → файл .xls для Калининграда (профиль по умолчанию)
 * или транзитный манифест БСК (`profile: 'transit'`).
 *
 * @param {import('exceljs').Workbook} workbook
 * @param {{date: string, billDates: Object<string, string>}} options date — дата
 *   судозахода «ГГГГ-ММ-ДД» (шапка, E10); billDates — дата коносамента по порту
 *   отправления (ключ — portKey, как в departurePorts), идёт в колонку V строк
 *   этого порта. Ни той, ни другой в манифесте нет — их вводят на странице.
 * @returns {{ok: true, bytes: Uint8Array, vessel: string, voyage: string, summary: object, warnings: string[]}
 *   | {ok: false, error: string}}
 */
export function convertForKaliningrad(workbook, { date, billDates = {}, profile: profileName } = {}) {
  const profile = profileOf(profileName);
  const parsedDate = parseIsoDate(date);
  if (!parsedDate) return { ok: false, error: 'Укажите дату судозахода.' };

  const manifest = readManifest(workbook);
  if (!manifest.ok) return manifest;

  const billSerials = new Map();
  const missing = [];
  for (const { port } of manifest.ports) {
    const parsed = parseIsoDate(billDates[port]);
    if (parsed) billSerials.set(port, excelDate(parsed.year, parsed.month, parsed.day));
    else missing.push(portLabel(port));
  }
  if (missing.length) {
    return {
      ok: false,
      error: `Укажите дату коносамента для ${missing.length > 1 ? 'портов' : 'порта'} отправления: ${missing.join('; ')}.`,
    };
  }

  const dateSerial = excelDate(parsedDate.year, parsedDate.month, parsedDate.day);
  const rows = manifest.rows.map((entry, i) => outputRow(entry, i, billSerials.get(portKey(entry.pol)), profile));
  const summary = summarize(rows);

  const warnings = [];
  if (!manifest.vessel) warnings.push('В шапке манифеста не нашлось название судна («т/х …») — в файле строка «Судно» пустая.');
  if (!manifest.voyage) warnings.push('В шапке манифеста не нашёлся номер рейса («Рейс …») — в файле строка «Рейс» пустая.');
  if (summary.otherSizes.length) {
    warnings.push(
      `Не 20/40/45 футов (в итогах по размерам не учтены): ${summary.otherSizes.join(', ')}.`,
    );
  }

  const noHs = rows.filter((row) => row.highlight.has(COL_HS)).length;
  if (noHs) {
    warnings.push(`В ${noHs} ${noHs === 1 ? 'строке' : 'строках'} в русском наименовании груза нет кода ТН ВЭД — ячейки HS code пустые и залиты жёлтым.`);
  }
  const unknownCodes = [...new Set(rows.map((row) => row.unknownCode).filter(Boolean))];
  if (unknownCodes.length) {
    warnings.push(`Порт отправления указан кодом, которого нет в таблице портов: ${unknownCodes.join(', ')} — страна пустая и залита жёлтым.`);
  }
  const noCountry = rows.filter((row) => row.highlight.has(COL_COUNTRY) && !row.unknownCode).length;
  if (noCountry) {
    warnings.push(`В ${noCountry} ${noCountry === 1 ? 'строке' : 'строках'} не удалось определить страну отправления — ячейки пустые и залиты жёлтым.`);
  }

  const sheet = buildSheet({
    vessel: manifest.vessel, voyage: manifest.voyage, rows, summary, dateSerial, profile: profileName,
  });
  const bytes = writeXls({ defaultFont: { name: 'Arial', size: 8 }, sheets: [sheet] });
  return { ok: true, bytes, vessel: manifest.vessel, voyage: manifest.voyage, summary, warnings };
}
