// Страница «BSC выгрузка» (манифест для Калининграда): один манифест системы → файл .xls.
// Вся логика — в core.js (convertForKaliningrad), запись .xls — lib/xls-writer.js;
// панель, шаги и полоса действия — общий каркас assets/shell.js. Строка файла,
// плитки и зона — по образцу merge/app.js.
//
// Шаг 1 — нет файла, 2 — файл есть, результата нет, 3 — результат показан.
// Смена файла или любой даты прячет готовый результат: даты входят в сам файл.
//
// Дата судозахода — одна (шапка), даты коносаментов — по порту отправления
// (колонка V). Даты коносаментов запоминаются по паре «судно|рейс», как в
// «Файлах для АРМ»: в другой рейс чужие даты не подставляются.
//
// Этот же файл грузит страница «BSC транзит» (bsc-transit/index.html,
// <body data-profile="transit">): отличается только профиль выгрузки (PROFILES
// в core.js) и ключи памяти полей — второй копии кода нет.

import { convertForKaliningrad, outputFileName, readManifest, portLabel } from './core.js?v=202612102100';
import { countDataRows, readVoyageHeader } from '../lib/manifest-format.js?v=202609121930';

const Shell = window.Shell;

const fileInput = document.getElementById('file-input');
const pickFileBtn = document.getElementById('pick-file-btn');
const dropzone = document.getElementById('dropzone');
const fileList = document.getElementById('file-list');
const dateInput = document.getElementById('date-input');
const convertBtn = document.getElementById('convert-btn');
const downloadBtn = document.getElementById('download-btn');
const errorBox = document.getElementById('error-box');
const summaryBox = document.getElementById('summary-box');
const resultStats = document.getElementById('result-stats');
const resultLine = document.getElementById('result-line');
const warningsBox = document.getElementById('warnings-box');
const billDatesSection = document.getElementById('bill-dates-section');
const billDatesGrid = document.getElementById('bill-dates-grid');

const PROFILE = document.body.dataset.profile || 'kaliningrad';
const MEMORY_NAME = PROFILE === 'transit' ? 'bsc-transit' : 'kgd-convert';
const BILL_MEMORY_KEY = `manifest-tools:${MEMORY_NAME}:bill-dates`;
const BILL_MEMORY_LIMIT = 30; // рейсов

function voyageKey(entry) {
  return `${entry.vessel || ''}|${entry.voyage || ''}`;
}

function loadBillMemory() {
  try {
    const parsed = JSON.parse(localStorage.getItem(BILL_MEMORY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rememberedBillDates(entry) {
  const found = loadBillMemory().find((item) => item && item.voyage === voyageKey(entry));
  return (found && found.dates) || {};
}

function saveBillDates(entry, dates) {
  try {
    const key = voyageKey(entry);
    const rest = loadBillMemory().filter((item) => item && item.voyage !== key);
    localStorage.setItem(BILL_MEMORY_KEY, JSON.stringify([{ voyage: key, dates }, ...rest].slice(0, BILL_MEMORY_LIMIT)));
  } catch {
    // без хранилища всё работает, просто без памяти
  }
}

// Последняя введённая дата подставляется при открытии страницы.
Shell.remember(MEMORY_NAME, [dateInput]);

/** entry: {file, status: 'probing'|'ready'|'error', rows, vessel, voyage, ports, error} */
const state = { entry: null, result: null };
let busy = false;
let setVersion = 0; // растёт при каждом изменении — результат старого набора не показываем

function rowsLabel(n) {
  return `${n} ${Shell.plural(n, 'строка', 'строки', 'строк')}`;
}

function formatWeight(n) {
  const [intPart, fracPart] = Math.abs(n).toFixed(3).split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 ? '-' : ''}${grouped},${fracPart}`;
}

function formatDate(iso) {
  const [year, month, day] = iso.split('-');
  return `${day}.${month}.${year}`;
}

function hintText() {
  const { entry } = state;
  if (!entry) return 'Добавьте манифест';
  if (entry.status === 'probing') return 'Читаю файл…';
  if (entry.status === 'error') return 'Файл не читается — замените его';
  if (!dateInput.value) return 'Укажите дату судозахода';
  if (!allBillDatesFilled()) return 'Укажите даты коносаментов';
  return null;
}

function billInputs() {
  return [...billDatesGrid.querySelectorAll('input[type="date"]')];
}

function allBillDatesFilled() {
  return billInputs().every((input) => input.value);
}

function currentBillDates() {
  return Object.fromEntries(billInputs().map((input) => [input.dataset.port, input.value]));
}

// Поля дат коносаментов строятся заново только при смене файла — не при каждой
// правке, иначе поле теряло бы фокус посреди ввода.
function renderBillDates() {
  billDatesGrid.innerHTML = '';
  const { entry } = state;
  if (!entry || entry.status !== 'ready' || !entry.ports.length) {
    billDatesSection.hidden = true;
    return;
  }
  const remembered = rememberedBillDates(entry);
  entry.ports.forEach(({ port, rows }, i) => {
    const label = document.createElement('label');
    label.className = 'field';
    const caption = document.createElement('span');
    caption.textContent = `${portLabel(port)} · ${rowsLabel(rows)}`;
    const input = document.createElement('input');
    input.type = 'date';
    input.required = true;
    input.id = `bill-date-${i}`;
    input.dataset.port = port;
    input.value = remembered[port] || '';
    const onEdit = () => {
      saveBillDates(entry, currentBillDates());
      setChanged();
    };
    input.addEventListener('input', onEdit);
    input.addEventListener('change', onEdit);
    label.append(caption, input);
    billDatesGrid.appendChild(label);
  });
  billDatesSection.hidden = false;
}

function updateUi() {
  const { entry } = state;
  const ready = Boolean(entry && entry.status === 'ready' && dateInput.value && allBillDatesFilled());
  convertBtn.disabled = !ready || busy;
  let info = 'Файл не выбран';
  if (entry) {
    info = entry.status === 'ready' ? `${entry.file.name} · ${rowsLabel(entry.rows)}` : entry.file.name;
  }
  Shell.setAction({ info, hint: hintText() });
  Shell.setStep(state.result ? 3 : entry ? 2 : 1);
}

function fileMeta(entry) {
  if (entry.status === 'probing') return { text: 'читаю…', error: false };
  if (entry.status === 'error') return { text: entry.error, error: true };
  const voyage = [entry.vessel && `т/х ${entry.vessel}`, entry.voyage && `рейс ${entry.voyage}`].filter(Boolean);
  return { text: [rowsLabel(entry.rows), ...voyage].join(' · '), error: false };
}

function renderFileList() {
  fileList.innerHTML = '';
  const { entry } = state;
  if (!entry) return;

  const li = document.createElement('li');
  const name = document.createElement('span');
  name.className = 'file-list__name';
  name.textContent = entry.file.name;

  const meta = document.createElement('span');
  const { text, error } = fileMeta(entry);
  meta.className = error ? 'file-list__meta file-list__meta--error' : 'file-list__meta';
  meta.textContent = text;

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'file-list__remove';
  removeBtn.textContent = '✕';
  removeBtn.setAttribute('aria-label', `Убрать файл ${entry.file.name}`);
  removeBtn.addEventListener('click', () => setFile(null));

  li.append(name, meta, removeBtn);
  fileList.appendChild(li);
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function clearError() {
  errorBox.hidden = true;
  errorBox.textContent = '';
}

function hideSummary() {
  summaryBox.hidden = true;
  resultStats.innerHTML = '';
  resultLine.textContent = '';
  warningsBox.hidden = true;
  warningsBox.innerHTML = '';
  state.result = null;
  Shell.setResultShown(false);
}

// Любое изменение файла или даты делает показанный результат устаревшим.
function setChanged() {
  setVersion++;
  clearError();
  hideSummary();
  renderFileList();
  updateUi();
}

async function loadWorkbook(file) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(await file.arrayBuffer());
  } catch (err) {
    throw new Error(`Не удалось прочитать файл «${file.name}» как .xlsx: ${err.message}`);
  }
  return workbook;
}

async function probe(entry) {
  try {
    const workbook = await loadWorkbook(entry.file);
    if (state.entry !== entry) return; // файл уже убрали или заменили
    const rows = countDataRows(workbook);
    const manifest = readManifest(workbook);
    if (rows === null) {
      entry.status = 'error';
      entry.error = 'нет листа «Manifest» — это не манифест из системы';
    } else if (!manifest.ok) {
      entry.status = 'error';
      entry.error = manifest.error;
    } else {
      const header = readVoyageHeader(workbook);
      entry.status = 'ready';
      entry.rows = rows;
      entry.vessel = header.vessel;
      entry.voyage = header.voyage;
      entry.ports = manifest.ports;
    }
  } catch (err) {
    if (state.entry !== entry) return;
    entry.status = 'error';
    entry.error = err.message;
  }
  renderFileList();
  renderBillDates();
  updateUi();
}

function setFile(file) {
  state.entry = file ? { file, status: 'probing' } : null;
  setChanged();
  renderBillDates();
  if (state.entry) probe(state.entry);
}

function isFileDrag(event) {
  return Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types || []).includes('Files');
}

pickFileBtn.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('dragover', (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dropzone.classList.add('dropzone--active');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dropzone--active'));
dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropzone.classList.remove('dropzone--active');
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) setFile(file);
});
fileInput.addEventListener('change', () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) setFile(file);
  fileInput.value = '';
});
dateInput.addEventListener('input', setChanged);
dateInput.addEventListener('change', setChanged);

function addStat(value, label) {
  const stat = document.createElement('div');
  stat.className = 'stat';
  const valueEl = document.createElement('span');
  valueEl.className = 'stat__value';
  valueEl.textContent = value;
  const labelEl = document.createElement('span');
  labelEl.className = 'stat__label';
  labelEl.textContent = label;
  stat.append(valueEl, labelEl);
  resultStats.appendChild(stat);
}

function renderSummary(result, date) {
  const { summary } = result;
  resultStats.innerHTML = '';
  addStat(String(summary.containers), Shell.plural(summary.containers, 'контейнер', 'контейнера', 'контейнеров'));
  addStat(String(summary.bySize[20]), '20 футов');
  addStat(String(summary.bySize[40]), '40 футов');
  addStat(String(summary.bySize[45]), '45 футов');
  addStat(formatWeight(summary.cargoTotal), 'Вес груза, кг');
  addStat(formatWeight(summary.tareTotal), 'Вес тары, кг');

  const voyage = [result.vessel && `т/х ${result.vessel}`, result.voyage && `рейс ${result.voyage}`].filter(Boolean);
  resultLine.textContent = `${[...voyage, `дата судозахода ${formatDate(date)}`].join(', ')}. `
    + `В файле ${rowsLabel(summary.rows)} данных, лист «TDSheet».`;

  warningsBox.innerHTML = '';
  for (const text of result.warnings) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    warningsBox.appendChild(paragraph);
  }
  warningsBox.hidden = result.warnings.length === 0;
  summaryBox.hidden = false;
}

convertBtn.addEventListener('click', async () => {
  const { entry } = state;
  if (!entry || entry.status !== 'ready' || !dateInput.value || !allBillDatesFilled() || busy) return;
  clearError();
  hideSummary();

  const version = setVersion;
  const date = dateInput.value;
  const billDates = currentBillDates();
  const label = convertBtn.textContent;
  busy = true;
  convertBtn.textContent = 'Конвертирую…';
  updateUi();
  try {
    const workbook = await loadWorkbook(entry.file);
    if (version !== setVersion) return; // пока читали, файл или дату поменяли

    const result = convertForKaliningrad(workbook, { date, billDates, profile: PROFILE });
    if (!result.ok) {
      showError(result.error);
      return;
    }
    state.result = { bytes: result.bytes, fileName: outputFileName(entry.file.name, PROFILE) };
    renderSummary(result, date);
    Shell.setResultShown(true);
  } catch (err) {
    if (version === setVersion) showError(err.message);
  } finally {
    busy = false;
    convertBtn.textContent = label;
    updateUi();
  }
});

downloadBtn.addEventListener('click', () => {
  if (!state.result) return;
  const blob = new Blob([state.result.bytes], { type: 'application/vnd.ms-excel' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = state.result.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
});

renderFileList();
updateUi();
