// Returns null when the inputs can't produce a valid cost.
function filamentCost(spoolPrice, spoolWeight, gramsUsed) {
  const valid = [spoolPrice, spoolWeight, gramsUsed].every(Number.isFinite);
  if (!valid || spoolPrice < 0 || spoolWeight <= 0 || gramsUsed < 0) return null;
  return (spoolPrice / spoolWeight) * gramsUsed;
}

// Uniform scaling changes volume by the cube of the scale. This is an estimate:
// walls keep their thickness, so real usage is usually somewhat higher.
function scaledGrams(gramsUsed, scalePercent) {
  return gramsUsed * (scalePercent / 100) ** 3;
}

// Plain percentage of the filament: 50% means half the grams.
function portionGrams(gramsUsed, percent) {
  return gramsUsed * (percent / 100);
}

// Watts are converted to kW and minutes to hours. No print time means no energy
// cost; a print time without a tariff or power can't be priced (null).
function energyCost(minutes, watts, kwhPrice) {
  if (minutes === 0) return 0;
  const valid = [minutes, watts, kwhPrice].every((n) => Number.isFinite(n) && n >= 0);
  return valid && watts > 0 ? (watts / 1000) * (minutes / 60) * kwhPrice : null;
}

function addEnergy(filament, energy) {
  if (!filament || energy === null) return null;
  return { grams: filament.grams, filament: filament.cost, energy, cost: filament.cost + energy };
}

// Returns null unless there is at least one row and every row is complete.
// `toGrams` adjusts the grams of each row before pricing it.
function estimate(rows, toGrams = (grams) => grams) {
  if (rows.length === 0) return null;
  let cost = 0;
  let grams = 0;
  for (const { filament, grams: used } of rows) {
    if (!filament) return null;
    const rowGrams = toGrams(used);
    const rowCost = filamentCost(filament.price, filament.weight, rowGrams);
    if (rowCost === null) return null;
    cost += rowCost;
    grams += rowGrams;
  }
  return { cost, grams };
}

// Swaps the filament of a single row, keeping every other row as is.
// Blank (null) grams in the alternative mean the same grams as the row.
function withAlternative(rows, rowIndex, { filament, grams }) {
  return rows.map((row, index) => (
    index === rowIndex ? { filament, grams: grams ?? row.grams } : row
  ));
}

const STORAGE_KEY = '3dcost.filaments';
const ESTIMATES_KEY = '3dcost.estimates';
const ENERGY_KEY = '3dcost.energy';

function isFilament(item) {
  return Boolean(item) && typeof item.id === 'string' && typeof item.name === 'string'
    && Number.isFinite(item.price) && item.price >= 0
    && Number.isFinite(item.weight) && item.weight > 0;
}

function isDimension(value) {
  return value === null || (Number.isFinite(value) && value > 0);
}

function isAlternative(item) {
  return Boolean(item) && typeof item.filamentId === 'string' && typeof item.filamentName === 'string'
    && (item.grams === null || (Number.isFinite(item.grams) && item.grams >= 0))
    && Number.isFinite(item.cost) && item.cost >= 0;
}

function isItem(row) {
  return Boolean(row) && typeof row.filamentId === 'string'
    && typeof row.filamentName === 'string' && Number.isFinite(row.grams) && row.grams >= 0
    // Estimates saved before alternatives existed don't have them.
    && (row.alternatives === undefined
      || (Array.isArray(row.alternatives) && row.alternatives.every(isAlternative)));
}

function isPlate(plate) {
  return Boolean(plate) && Number.isFinite(plate.minutes) && plate.minutes >= 0
    && Array.isArray(plate.items) && plate.items.length > 0 && plate.items.every(isItem);
}

// Estimates saved before plates existed keep their items and print time at the
// top level: they become a single plate.
function normalizeEstimate(item) {
  if (!item || item.plates !== undefined || !Array.isArray(item.items)) return item;
  const { items, ...rest } = item;
  return { ...rest, plates: [{ minutes: item.minutes ?? 0, items }] };
}

// Every item of every plate, in order.
function estimateItems(saved) {
  return saved.plates.flatMap((plate) => plate.items);
}

// The costs are stored as they were when the estimate was saved. `minutes` is
// the print time of all plates together.
function isEstimate(item) {
  return Boolean(item) && typeof item.id === 'string'
    && typeof item.model === 'string' && item.model !== ''
    && isDimension(item.width) && isDimension(item.length)
    // Estimates saved before height existed don't have it.
    && isDimension(item.height ?? null)
    && Number.isFinite(item.percent) && item.percent >= 1 && item.percent <= 100
    && [item.cost, item.scaledCost, item.portionCost, item.grams].every((n) => Number.isFinite(n) && n >= 0)
    // Estimates saved before print time existed don't have these two.
    && [item.minutes ?? 0, item.energyCost ?? 0].every((n) => Number.isFinite(n) && n >= 0)
    && Array.isArray(item.plates) && item.plates.length > 0 && item.plates.every(isPlate);
}

// Ignores missing or corrupted data instead of breaking the calculator.
function parseList(json, isValid, normalize = (item) => item) {
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list.map(normalize).filter(isValid) : [];
  } catch {
    return [];
  }
}

// Records this version can't read may come from a newer one (another tab, or
// a deploy the browser hasn't picked up yet). Writing back only `list` would
// delete them, so they are kept as they are, unless `list` holds the same id.
function keepUnreadable(json, list, isValid, normalize = (item) => item) {
  let stored;
  try {
    stored = JSON.parse(json);
  } catch {
    return list;
  }
  if (!Array.isArray(stored)) return list;
  const unreadable = stored.filter((item) => !isValid(normalize(item))
    && !list.some(({ id }) => item?.id !== undefined && id === item.id));
  return [...list, ...unreadable];
}

// Versions before plates only read `items`, and drop estimates without it.
// The flat copy keeps plate estimates alive if one of them saves.
function withLegacyItems(saved) {
  return { ...saved, items: estimateItems(saved) };
}

function upsert(list, item) {
  const exists = list.some(({ id }) => id === item.id);
  return exists
    ? list.map((current) => (current.id === item.id ? item : current))
    : [...list, item];
}

const CSV_COLUMNS = [
  'tipo', 'id', 'estimativa_id', 'placa', 'item', 'alternativa', 'nome', 'filamento_id',
  'preco_carretel', 'peso_carretel_g', 'largura_mm', 'comprimento_mm', 'altura_mm',
  'tempo_min', 'porcentagem', 'gramas', 'custo_total', 'custo_escala',
  'custo_porcentagem', 'custo_energia', 'preco_kwh', 'potencia_w',
];
// Backups made before plates existed don't have these columns.
const OPTIONAL_CSV_COLUMNS = ['placa'];

// One row per record; plates, items and alternatives point back to their
// estimate. Items are numbered across the whole estimate and name their plate.
function toCsvRecords({ energy, filaments, estimates }) {
  const records = [{ tipo: 'energia', preco_kwh: energy.kwhPrice, potencia_w: energy.watts }];
  filaments.forEach(({ id, name, price, weight }) => {
    records.push({ tipo: 'filamento', id, nome: name, preco_carretel: price, peso_carretel_g: weight });
  });
  estimates.forEach((saved) => {
    records.push({
      tipo: 'estimativa',
      id: saved.id,
      nome: saved.model,
      largura_mm: saved.width,
      comprimento_mm: saved.length,
      altura_mm: saved.height,
      tempo_min: saved.minutes,
      porcentagem: saved.percent,
      gramas: saved.grams,
      custo_total: saved.cost,
      custo_escala: saved.scaledCost,
      custo_porcentagem: saved.portionCost,
      custo_energia: saved.energyCost,
    });
    let itemNumber = 0;
    saved.plates.forEach((plate, plateIndex) => {
      const placa = plateIndex + 1;
      records.push({ tipo: 'placa', estimativa_id: saved.id, placa, tempo_min: plate.minutes });
      plate.items.forEach((item) => {
        itemNumber += 1;
        const base = { estimativa_id: saved.id, placa, item: itemNumber };
        records.push({
          ...base, tipo: 'item', nome: item.filamentName, filamento_id: item.filamentId, gramas: item.grams,
        });
        (item.alternatives ?? []).forEach((alternative, altIndex) => {
          records.push({
            ...base,
            tipo: 'alternativa',
            alternativa: altIndex + 1,
            nome: alternative.filamentName,
            filamento_id: alternative.filamentId,
            gramas: alternative.grams,
            custo_total: alternative.cost,
          });
        });
      });
    });
  });
  return records;
}

// Semicolons and decimal commas, so Excel in pt-BR opens it correctly.
function toCsv(records) {
  const cell = (value) => {
    if (value === null || value === undefined || Number.isNaN(value)) return '';
    const text = typeof value === 'number' ? String(value).replace('.', ',') : String(value);
    return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = records.map((record) => CSV_COLUMNS.map((column) => cell(record[column])).join(';'));
  return [CSV_COLUMNS.join(';'), ...lines].join('\r\n') + '\r\n';
}

// Splits CSV text into rows of cells, honoring quotes and line breaks inside them.
function parseCsv(text) {
  const source = text.replace(/^﻿/, '');
  const header = source.split(/\r?\n/, 1)[0];
  // Spreadsheets may save with another separator, depending on their language.
  const separator = [';', ',', '\t'].find((option) => header.includes(option)) ?? ';';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); rows.push(row); row = []; };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === separator) endCell();
    else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  if (quoted) throw new Error('O arquivo está incompleto: falta fechar aspas.');
  if (cell !== '' || row.length > 0) endRow();
  return rows.filter((cells) => cells.some((value) => value !== ''));
}

// Reverses toCsv(toCsvRecords(data)). Throws on the first problem, so a damaged
// backup is never partially imported.
function fromCsv(text) {
  const [header = [], ...rows] = parseCsv(text);
  const required = CSV_COLUMNS.filter((column) => !OPTIONAL_CSV_COLUMNS.includes(column));
  if (!required.every((column) => header.includes(column))) {
    throw new Error('O arquivo não é um backup do 3DCost.');
  }

  const energy = { kwhPrice: null, watts: null };
  const filaments = [];
  const estimates = new Map();
  const filamentIds = new Set();
  const itemsOf = new Map();
  const platesOf = new Map();
  const alternatives = [];

  rows.forEach((cells, index) => {
    const record = Object.fromEntries(header.map((column, i) => [column, cells[i] ?? '']));
    const fail = (reason) => { throw new Error(`Registro ${index + 2}: ${reason}.`); };
    const num = (column) => {
      const value = (record[column] ?? '').trim().replace(',', '.');
      if (value === '') return null;
      if (!/^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value)) fail(`valor inválido em "${column}"`);
      return Number(value);
    };

    if (record.tipo === 'energia') {
      energy.kwhPrice = num('preco_kwh');
      energy.watts = num('potencia_w');
    } else if (record.tipo === 'filamento') {
      const filament = {
        id: record.id, name: record.nome, price: num('preco_carretel'), weight: num('peso_carretel_g'),
      };
      if (!filament.id || !filament.name || !isFilament(filament)) fail('filamento inválido');
      if (filamentIds.has(filament.id)) fail('filamento repetido');
      filamentIds.add(filament.id);
      filaments.push(filament);
    } else if (record.tipo === 'estimativa') {
      if (!record.id) fail('estimativa sem id');
      if (estimates.has(record.id)) fail('estimativa repetida');
      estimates.set(record.id, {
        id: record.id,
        model: record.nome,
        width: num('largura_mm'),
        length: num('comprimento_mm'),
        height: num('altura_mm'),
        percent: num('porcentagem'),
        minutes: num('tempo_min'),
        energyCost: num('custo_energia'),
        plates: [],
        grams: num('gramas'),
        cost: num('custo_total'),
        scaledCost: num('custo_escala'),
        portionCost: num('custo_porcentagem'),
      });
    } else if (record.tipo === 'item' || record.tipo === 'alternativa') {
      const part = { filamentId: record.filamento_id, filamentName: record.nome, grams: num('gramas') };
      const order = num('item');
      if (!record.estimativa_id || order === null) fail(`${record.tipo} incompleto`);
      if (record.tipo === 'alternativa') {
        alternatives.push({
          fail, order, altOrder: num('alternativa'), estimateId: record.estimativa_id,
          value: { ...part, cost: num('custo_total') },
        });
      } else {
        const items = itemsOf.get(record.estimativa_id) ?? new Map();
        if (items.has(order)) fail('item repetido');
        items.set(order, { fail, plate: num('placa') ?? 1, value: { ...part, alternatives: [] } });
        itemsOf.set(record.estimativa_id, items);
      }
    } else if (record.tipo === 'placa') {
      const order = num('placa');
      if (!record.estimativa_id || order === null) fail('placa incompleta');
      const plates = platesOf.get(record.estimativa_id) ?? new Map();
      if (plates.has(order)) fail('placa repetida');
      plates.set(order, { fail, minutes: num('tempo_min') ?? 0 });
      platesOf.set(record.estimativa_id, plates);
    } else {
      fail(`tipo desconhecido "${record.tipo}"`);
    }
  });

  // Linked afterwards, so a file sorted in a spreadsheet still works.
  alternatives.sort((a, b) => a.altOrder - b.altOrder).forEach(({ fail, order, estimateId, value }) => {
    const item = itemsOf.get(estimateId)?.get(order);
    if (!item) fail('alternativa sem item');
    item.value.alternatives.push(value);
  });
  platesOf.forEach((plates, estimateId) => {
    if (!estimates.has(estimateId)) plates.values().next().value.fail('placa sem estimativa');
  });
  itemsOf.forEach((items, estimateId) => {
    const sorted = [...items].sort(([a], [b]) => a - b).map(([, item]) => item);
    if (!estimates.has(estimateId)) sorted[0].fail('item sem estimativa');
    const saved = estimates.get(estimateId);
    const plateRecords = platesOf.get(estimateId);
    const plateNumbers = [...new Set([...sorted.map(({ plate }) => plate), ...(plateRecords?.keys() ?? [])])]
      .sort((a, b) => a - b);
    saved.plates = plateNumbers.map((number) => {
      const plateItems = sorted.filter(({ plate }) => plate === number);
      if (plateItems.length === 0) plateRecords.get(number).fail('placa sem itens');
      // Backups made before plates existed only have the estimate's print time.
      const minutes = plateRecords ? (plateRecords.get(number)?.minutes ?? 0) : (saved.minutes ?? 0);
      return { minutes, items: plateItems.map(({ value }) => value) };
    });
  });
  estimates.forEach((saved) => {
    if (!isEstimate(saved)) throw new Error(`Estimativa inválida ou incompleta: "${saved.model}".`);
  });
  return { energy, filaments, estimates: [...estimates.values()] };
}

if (typeof document !== 'undefined') {
  const byId = (id) => document.getElementById(id);
  const field = (row, name) => row.querySelector(`[data-field="${name}"]`);

  const filamentForm = byId('filament-form');
  const estimateForm = byId('estimate-form');
  const platesContainer = byId('plates');
  const status = byId('status');
  const estimateStatus = byId('estimate-status');
  const { filament: select, name: nameInput, price: priceInput, weight: weightInput } = filamentForm.elements;

  const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const formatCost = (result) => (result ? money.format(result.cost) : '–');

  // --- Storage ---

  // Always read fresh so changes made in another tab aren't overwritten.
  const read = (key, isValid) => {
    try {
      return parseList(localStorage.getItem(key), isValid);
    } catch {
      return [];
    }
  };
  const load = () => read(STORAGE_KEY, isFilament);
  const loadEstimates = () => {
    try {
      return parseList(localStorage.getItem(ESTIMATES_KEY), isEstimate, normalizeEstimate);
    } catch {
      return [];
    }
  };

  const write = (key, list, statusElement) => {
    try {
      localStorage.setItem(key, JSON.stringify(list));
      return true;
    } catch {
      statusElement.textContent = 'Não foi possível salvar neste navegador.';
      return false;
    }
  };
  const stored = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const filamentsToStore = (list) => keepUnreadable(stored(STORAGE_KEY), list, isFilament);
  const estimatesToStore = (list) => keepUnreadable(
    stored(ESTIMATES_KEY), list.map(withLegacyItems), isEstimate, normalizeEstimate,
  );
  const store = (list) => write(STORAGE_KEY, filamentsToStore(list), status);
  const storeEstimates = (list) => write(ESTIMATES_KEY, estimatesToStore(list), estimateStatus);

  const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const energyForm = byId('energy-form');
  const { kwhPrice: kwhInput, watts: wattsInput } = energyForm.elements;

  const loadEnergy = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(ENERGY_KEY));
      const valid = (n) => (Number.isFinite(n) && n >= 0 ? n : '');
      kwhInput.value = valid(saved?.kwhPrice);
      wattsInput.value = valid(saved?.watts);
    } catch {
      // Missing or corrupted settings: leave the fields as they are.
    }
  };

  // Empty fields are stored as null, since JSON has no NaN.
  const saveEnergy = () => {
    const status = byId('energy-status');
    status.textContent = '';
    write(ENERGY_KEY, { kwhPrice: kwhInput.valueAsNumber, watts: wattsInput.valueAsNumber }, status);
  };

  const findFilament = (id) => load().find((item) => item.id === id);

  const renderOptions = (target, placeholder, selectedId) => {
    const list = load();
    target.replaceChildren(
      new Option(placeholder, ''),
      ...list.map(({ id, name, price, weight }) =>
        new Option(`${name} – ${money.format(price)} / ${number.format(weight)} g`, id)),
    );
    target.value = list.some(({ id }) => id === selectedId) ? selectedId : '';
  };

  // --- Estimate ---

  let currentEstimateId = null;
  let dirty = false;

  const getPlates = () => [...platesContainer.children];
  const getPlateRows = (plate) => [...field(plate, 'rows').children];
  // Rows of every plate, in order. Alternatives are priced against this list.
  const getRows = () => getPlates().flatMap(getPlateRows);

  const getAlternatives = (row) => [...field(row, 'alternatives').children];

  const readRows = (rowElements = getRows()) => {
    const list = load();
    return rowElements.map((row) => ({
      filament: list.find(({ id }) => id === field(row, 'filament').value),
      grams: field(row, 'grams').valueAsNumber,
      alternatives: getAlternatives(row).map((alternative) => ({
        filament: list.find(({ id }) => id === field(alternative, 'alt-filament').value),
        grams: readOptional(field(alternative, 'alt-grams')),
      })),
    }));
  };

  // An empty field counts as zero; invalid or negative values give NaN.
  const readTime = (input) => {
    if (input.value === '' && !input.validity.badInput) return 0;
    return input.valueAsNumber >= 0 ? input.valueAsNumber : NaN;
  };
  const readPlateMinutes = (plate) => (
    readTime(field(plate, 'hours')) * 60 + readTime(field(plate, 'minutes'))
  );
  // Energy grows linearly with time, so the plates can share one total.
  const readMinutes = () => getPlates().reduce((sum, plate) => sum + readPlateMinutes(plate), 0);

  const calculate = (rows, minutes = readMinutes()) => {
    const percent = estimateForm.elements.scale.valueAsNumber;
    const energy = energyCost(minutes, wattsInput.valueAsNumber, kwhInput.valueAsNumber);
    // Print time is assumed to change in proportion to the filament used.
    const price = (toGrams) => addEnergy(estimate(rows, toGrams), energy === null ? null : toGrams(energy));
    return {
      percent,
      minutes,
      energy,
      total: price((amount) => amount),
      scaled: price((amount) => scaledGrams(amount, percent)),
      portion: price((amount) => portionGrams(amount, percent)),
    };
  };

  // Empty becomes null; unparseable input becomes NaN.
  const readOptional = (input) => (
    input.value === '' && !input.validity.badInput ? null : input.valueAsNumber
  );

  const readDimensions = () => {
    const { width, modelLength, modelHeight } = estimateForm.elements;
    return [width, modelLength, modelHeight].map(readOptional);
  };

  // Blank or invalid dimensions show as "–"; returns null when there are none.
  const formatDimensions = (dimensions, percent = 100) => {
    const isFilled = (value) => value !== null && isDimension(value);
    if (!dimensions.some(isFilled)) return null;
    const values = dimensions.map((value) => (isFilled(value) ? number.format(value * percent / 100) : '–'));
    return `${values.join(' × ')} mm (L × C × A)`;
  };

  const describeCost = (result, prefix = '') => {
    const lines = [`${prefix}${number.format(result.grams)} g de filamento`];
    if (result.energy > 0) {
      lines.push(`Filamento: ${money.format(result.filament)} · Energia: ${money.format(result.energy)}`);
    }
    return lines.join('\n');
  };

  // Totals for the whole print using the alternative in place of the row's filament.
  const describeAlternative = (rows, rowIndex, alternative) => {
    const { percent, total, scaled, portion } = calculate(withAlternative(rows, rowIndex, alternative));
    if (!total) return 'Total: –';
    const current = calculate(rows).total;
    const lines = [`Total: ${money.format(total.cost)}`];
    if (current) {
      const difference = total.cost - current.cost;
      lines[0] += ` (${difference < 0 ? '-' : '+'}${money.format(Math.abs(difference))})`;
    }
    if (percent !== 100) {
      lines.push(`Em ${percent}%: ${money.format(scaled.cost)} (escala) · ${money.format(portion.cost)} (filamento)`);
    }
    return lines.join('\n');
  };

  const missingMessage = (minutes, energy) => {
    if (Number.isNaN(minutes)) return 'O tempo de impressão deve ser zero ou maior.';
    if (energy === null) return 'Informe o preço do kWh e a potência para calcular a energia.';
    return load().length === 0
      ? 'Salve um filamento para começar.'
      : 'Escolha o filamento e informe os gramas em cada item.';
  };

  const updateEstimate = () => {
    const rows = readRows();
    getRows().forEach((row, index) => {
      field(row, 'cost').textContent = formatCost(estimate([rows[index]]));
      getAlternatives(row).forEach((element, altIndex) => {
        field(element, 'alt-cost').textContent = describeAlternative(rows, index, rows[index].alternatives[altIndex]);
      });
    });
    getPlates().forEach((plate) => {
      const { total } = calculate(readRows(getPlateRows(plate)), readPlateMinutes(plate));
      field(plate, 'plate-cost').textContent = formatCost(total);
    });

    const { percent, minutes, energy, total, scaled, portion } = calculate(rows);
    byId('result').textContent = formatCost(total);
    byId('hint').textContent = total ? describeCost(total) : missingMessage(minutes, energy);
    byId('percent').textContent = `${percent}%`;
    byId('scaled-result').textContent = formatCost(scaled);
    byId('portion-result').textContent = formatCost(portion);
    byId('portion-detail').textContent = portion ? describeCost(portion) : '';
    byId('scaled-detail').textContent = [
      formatDimensions(readDimensions(), percent),
      scaled && describeCost(scaled, 'Aprox. '),
    ].filter(Boolean).join('\n');
  };

  const refreshRows = () => {
    const plates = getPlates();
    plates.forEach((plate, plateIndex) => {
      plate.querySelector('legend').textContent = `Placa ${plateIndex + 1}`;
      plate.querySelector('[data-action="remove-plate"]').disabled = plates.length === 1;
      // A single plate's cost is already the total.
      field(plate, 'plate-summary').hidden = plates.length === 1;
      const rows = getPlateRows(plate);
      rows.forEach((row, index) => {
        const rowSelect = field(row, 'filament');
        renderOptions(rowSelect, 'Selecione um filamento', rowSelect.value);
        getAlternatives(row).forEach((alternative) => {
          const altSelect = field(alternative, 'alt-filament');
          renderOptions(altSelect, 'Selecione um filamento', altSelect.value);
        });
        row.querySelector('legend').textContent = `Item ${index + 1}`;
        row.querySelector('[data-action="remove-row"]').disabled = rows.length === 1;
      });
    });
    updateEstimate();
  };

  const addRow = (plate) => {
    field(plate, 'rows').append(byId('row-template').content.cloneNode(true));
    refreshRows();
    return field(plate, 'rows').lastElementChild;
  };

  // Starts empty: callers add its rows.
  const addPlate = () => {
    platesContainer.append(byId('plate-template').content.cloneNode(true));
    return platesContainer.lastElementChild;
  };

  const addAlternative = (row) => {
    field(row, 'alternatives').append(byId('alternative-template').content.cloneNode(true));
    refreshRows();
    return field(row, 'alternatives').lastElementChild;
  };

  byId('add-plate').addEventListener('click', () => {
    dirty = true;
    const plate = addPlate();
    addRow(plate);
    field(plate, 'hours').focus();
  });

  platesContainer.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    dirty = true;
    const plate = button.closest('.plate');
    const row = button.closest('.row');
    const { action } = button.dataset;
    if (action === 'add-alternative') {
      field(addAlternative(row), 'alt-filament').focus();
    } else if (action === 'remove-alternative') {
      button.closest('.alternative').remove();
      refreshRows();
      row.querySelector('[data-action="add-alternative"]').focus();
    } else if (action === 'remove-row') {
      row.remove();
      refreshRows();
      plate.querySelector('[data-action="add-row"]').focus();
    } else if (action === 'add-row') {
      field(addRow(plate), 'filament').focus();
    } else if (action === 'remove-plate') {
      plate.remove();
      refreshRows();
      byId('add-plate').focus();
    }
  });

  energyForm.addEventListener('input', () => {
    saveEnergy();
    updateEstimate();
  });
  energyForm.addEventListener('submit', (event) => event.preventDefault());

  estimateForm.addEventListener('input', () => {
    dirty = true;
    estimateStatus.textContent = '';
    updateEstimate();
  });
  estimateForm.addEventListener('submit', (event) => event.preventDefault());

  // --- Saved estimates ---

  const highlightCurrent = () => {
    [...byId('estimates').children].forEach((card) => {
      card.setAttribute('aria-current', String(card.dataset.id === currentEstimateId));
    });
  };

  const setCurrentEstimate = (saved) => {
    currentEstimateId = saved?.id ?? null;
    byId('estimate-title').textContent = saved ? 'Editar modelo' : 'Nova estimativa';
    byId('save-estimate').textContent = saved ? 'Atualizar estimativa' : 'Salvar estimativa';
    dirty = false;
    highlightCurrent();
  };

  const showEstimate = (saved) => {
    const { model, width, modelLength, modelHeight, scale } = estimateForm.elements;
    model.value = saved?.model ?? '';
    width.value = saved?.width ?? '';
    modelLength.value = saved?.length ?? '';
    modelHeight.value = saved?.height ?? '';
    scale.value = saved?.percent ?? 100;

    platesContainer.replaceChildren();
    (saved?.plates ?? [{ minutes: 0, items: [null] }]).forEach(({ minutes, items }) => {
      const plate = addPlate();
      field(plate, 'hours').value = minutes ? Math.floor(minutes / 60) : '';
      field(plate, 'minutes').value = minutes ? minutes % 60 : '';
      items.forEach((item) => {
        const row = addRow(plate);
        if (!item) return;
        const rowSelect = field(row, 'filament');
        rowSelect.value = findFilament(item.filamentId) ? item.filamentId : '';
        field(row, 'grams').value = item.grams;
        (item.alternatives ?? []).forEach(({ filamentId, grams }) => {
          const alternative = addAlternative(row);
          field(alternative, 'alt-filament').value = findFilament(filamentId) ? filamentId : '';
          field(alternative, 'alt-grams').value = grams ?? '';
        });
      });
    });
    refreshRows();
    setCurrentEstimate(saved);
  };

  const describeEstimate = (saved) => {
    const { width, length, height = null, grams, plates, percent, scaledCost, portionCost, minutes, energyCost } = saved;
    const items = estimateItems(saved);
    const lines = [];
    const dimensions = formatDimensions([width, length, height]);
    if (dimensions) lines.push(dimensions);
    if (plates.length > 1) lines.push(`${plates.length} placas`);
    lines.push(`${number.format(grams)} g: ${items.map((item) => item.filamentName).join(', ')}`);
    if (minutes > 0) {
      const time = `${Math.floor(minutes / 60)}h ${number.format(minutes % 60)}min`;
      lines.push(`${time} · Energia: ${money.format(energyCost ?? 0)}`);
    }
    if (percent !== 100) {
      lines.push(`Em ${percent}%: ${money.format(scaledCost)} (escala) · ${money.format(portionCost)} (filamento)`);
    }
    items.forEach(({ filamentName, alternatives = [] }) => {
      alternatives.forEach((alternative) => {
        lines.push(`Alternativa: ${alternative.filamentName} no lugar de ${filamentName}: ${money.format(alternative.cost)}`);
      });
    });
    return lines.join('\n');
  };

  const renderEstimates = () => {
    const list = loadEstimates();
    byId('no-estimates').hidden = list.length > 0;
    byId('estimates').replaceChildren(...list.map((saved) => {
      const card = byId('estimate-template').content.firstElementChild.cloneNode(true);
      card.dataset.id = saved.id;
      field(card, 'model').textContent = saved.model;
      field(card, 'cost').textContent = money.format(saved.cost);
      field(card, 'details').textContent = describeEstimate(saved);
      return card;
    }));
    highlightCurrent();
  };

  const confirmDiscard = () => !dirty || confirm('Descartar as alterações não salvas?');

  byId('save-estimate').addEventListener('click', () => {
    const { elements } = estimateForm;
    const model = elements.model.value.trim();
    const [width, length, height] = readDimensions();
    const rows = readRows();
    const { percent, minutes, energy, total, scaled, portion } = calculate(rows);

    if (!model) {
      estimateStatus.textContent = 'Informe o nome do modelo.';
      return;
    }
    if (![width, length, height].every(isDimension)) {
      estimateStatus.textContent = 'Largura, comprimento e altura devem ser maiores que zero.';
      return;
    }
    if (!total) {
      estimateStatus.textContent = missingMessage(minutes, energy);
      return;
    }

    const alternatives = rows.map((row, index) => row.alternatives.map((alternative) => ({
      filament: alternative.filament,
      grams: alternative.grams,
      total: calculate(withAlternative(rows, index, alternative)).total,
    })));
    if (alternatives.flat().some((alternative) => !alternative.total)) {
      estimateStatus.textContent = 'Complete ou remova os filamentos alternativos.';
      return;
    }

    const items = rows.map(({ filament, grams }, index) => ({
        filamentId: filament.id,
        filamentName: filament.name,
        grams,
        alternatives: alternatives[index].map((alternative) => ({
          filamentId: alternative.filament.id,
          filamentName: alternative.filament.name,
          grams: alternative.grams,
          cost: alternative.total.cost,
        })),
      }));
    let firstItem = 0;
    const plates = getPlates().map((plate) => {
      const count = getPlateRows(plate).length;
      firstItem += count;
      return { minutes: readPlateMinutes(plate), items: items.slice(firstItem - count, firstItem) };
    });

    const saved = {
      id: currentEstimateId ?? newId(),
      model,
      width,
      length,
      height,
      percent,
      minutes,
      energyCost: total.energy,
      plates,
      grams: total.grams,
      cost: total.cost,
      scaledCost: scaled.cost,
      portionCost: portion.cost,
    };
    if (!storeEstimates(upsert(loadEstimates(), saved))) return;
    setCurrentEstimate(saved);
    renderEstimates();
    estimateStatus.textContent = 'Estimativa salva.';
  });

  byId('new-estimate').addEventListener('click', () => {
    if (!confirmDiscard()) return;
    showEstimate(null);
    estimateStatus.textContent = '';
    estimateForm.elements.model.focus();
  });

  byId('estimates').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const saved = loadEstimates().find(({ id }) => id === button.closest('.estimate').dataset.id);
    if (!saved) return;

    if (button.dataset.action === 'open') {
      if (!confirmDiscard()) return;
      showEstimate(saved);
      const missing = estimateItems(saved)
        .flatMap((item) => [item, ...(item.alternatives ?? [])])
        .filter(({ filamentId }) => !findFilament(filamentId));
      const total = calculate(readRows()).total;
      if (missing.length > 0) {
        estimateStatus.textContent = `Filamento excluído: ${missing.map((item) => item.filamentName).join(', ')}. Escolha outro.`;
      } else if (!total) {
        const { minutes, energy } = calculate(readRows());
        estimateStatus.textContent = `${missingMessage(minutes, energy)} Valor salvo: ${money.format(saved.cost)}.`;
      } else if (Math.abs(total.cost - saved.cost) >= 0.005) {
        estimateStatus.textContent = `Recalculado com os preços atuais. Valor salvo: ${money.format(saved.cost)}.`;
      } else {
        estimateStatus.textContent = '';
      }
      byId('estimate-title').focus();
      byId('estimate-title').scrollIntoView();
      return;
    }

    if (!confirm(`Excluir "${saved.model}"?`)) return;
    if (!storeEstimates(loadEstimates().filter(({ id }) => id !== saved.id))) return;
    if (saved.id === currentEstimateId) {
      setCurrentEstimate(null);
      dirty = true; // Its values are still in the form, now unsaved.
    }
    renderEstimates();
    estimateStatus.textContent = 'Estimativa excluída.';
  });

  // --- Filament manager ---

  const renderManager = (selectedId) => {
    renderOptions(select, 'Novo filamento', selectedId);
    byId('remove').disabled = !select.value;
    byId('save').textContent = select.value ? 'Atualizar filamento' : 'Salvar filamento';
  };

  const fillFields = (filament) => {
    nameInput.value = filament?.name ?? '';
    priceInput.value = filament?.price ?? '';
    weightInput.value = filament?.weight ?? 1000;
  };

  select.addEventListener('change', () => {
    status.textContent = '';
    renderManager(select.value);
    fillFields(findFilament(select.value));
  });

  filamentForm.noValidate = true;
  filamentForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const isNew = !select.value;
    const filament = {
      id: select.value || newId(),
      name: nameInput.value.trim(),
      price: priceInput.valueAsNumber,
      weight: weightInput.valueAsNumber,
    };
    if (!filament.name || !isFilament(filament)) {
      status.textContent = 'Informe o nome, o preço e um peso maior que zero.';
      return;
    }
    if (!store(upsert(load(), filament))) return;

    // Clear after adding so several filaments can be entered in sequence.
    renderManager(isNew ? '' : filament.id);
    if (isNew) fillFields();
    refreshRows();
    if (isNew) {
      const emptyRow = getRows().find((row) => !field(row, 'filament').value);
      if (emptyRow) field(emptyRow, 'filament').value = filament.id;
      updateEstimate();
    }
    status.textContent = `Filamento "${filament.name}" salvo.`;
  });

  byId('remove').addEventListener('click', () => {
    const filament = findFilament(select.value);
    if (!filament || !confirm(`Excluir "${filament.name}"?`)) return;
    if (!store(load().filter(({ id }) => id !== filament.id))) return;
    renderManager('');
    fillFields();
    refreshRows();
    status.textContent = 'Filamento excluído.';
  });

  // --- Backup ---

  byId('export').addEventListener('click', () => {
    const csv = toCsv(toCsvRecords({
      energy: { kwhPrice: kwhInput.valueAsNumber, watts: wattsInput.valueAsNumber },
      filaments: load(),
      estimates: loadEstimates(),
    }));
    // The BOM makes Excel read the file as UTF-8.
    const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
      .map((part) => String(part).padStart(2, '0')).join('-');
    const link = document.createElement('a');
    link.href = url;
    link.download = `3dcost-backup-${date}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  const decodeFile = (buffer) => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      return new TextDecoder('windows-1252').decode(buffer); // Older Excel formats.
    }
  };

  // Saves everything or nothing: puts the previous data back if any write fails.
  const storeAll = (entries) => {
    const previous = [];
    try {
      entries.forEach(([key, value]) => {
        previous.push([key, localStorage.getItem(key)]);
        localStorage.setItem(key, JSON.stringify(value));
      });
    } catch {
      previous.forEach(([key, value]) => {
        try {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        } catch {
          // Nothing else can be done if storage is unavailable.
        }
      });
      throw new Error('Não foi possível salvar neste navegador.');
    }
  };

  const importBackup = async (file) => {
    const data = fromCsv(decodeFile(await file.arrayBuffer()));
    const { energy, filaments, estimates } = data;
    const replaced = (current, incoming) => (
      incoming.filter(({ id }) => current.some((item) => item.id === id)).length
    );
    const count = replaced(load(), filaments) + replaced(loadEstimates(), estimates);
    const hasEnergy = energy.kwhPrice !== null || energy.watts !== null;
    const question = [
      `Importar ${filaments.length} filamento(s) e ${estimates.length} estimativa(s)?`,
      count > 0 && `${count} registro(s) já existente(s) serão substituídos pelos do arquivo.`,
      hasEnergy && 'As configurações de energia serão atualizadas.',
      'Os demais dados salvos serão mantidos.',
      dirty && 'As alterações não salvas no formulário serão descartadas.',
    ].filter(Boolean).join('\n');
    if (!confirm(question)) return;

    storeAll([
      [STORAGE_KEY, filamentsToStore(filaments.reduce(upsert, load()))],
      [ESTIMATES_KEY, estimatesToStore(estimates.reduce(upsert, loadEstimates()))],
      ...(hasEnergy ? [[ENERGY_KEY, {
        kwhPrice: energy.kwhPrice ?? kwhInput.valueAsNumber,
        watts: energy.watts ?? wattsInput.valueAsNumber,
      }]] : []),
    ]);
    if (hasEnergy) loadEnergy();
    status.textContent = '';
    estimateStatus.textContent = '';
    renderManager('');
    fillFields();
    showEstimate(null);
    renderEstimates();
    byId('backup-status').textContent = `Importados: ${filaments.length} filamento(s) e ${estimates.length} estimativa(s).`;
  };

  const importInput = byId('import-file');
  byId('import').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', async () => {
    const [file] = importInput.files;
    if (!file) return;
    byId('backup-status').textContent = '';
    try {
      await importBackup(file);
    } catch (error) {
      byId('backup-status').textContent = `Nada foi importado. ${error.message}`;
    } finally {
      importInput.value = ''; // Allows choosing the same file again.
    }
  });

  // --- Other tabs ---

  window.addEventListener('storage', (event) => {
    if (event.key !== null && ![STORAGE_KEY, ESTIMATES_KEY, ENERGY_KEY].includes(event.key)) return;
    loadEnergy();
    renderEstimates();
    renderManager(select.value);
    refreshRows();
  });

  byId('manager').open = load().length === 0;
  loadEnergy();
  byId('energy').open = kwhInput.value === '' || wattsInput.value === '';
  renderManager('');
  renderEstimates();
  showEstimate(null);
}

if (typeof module !== 'undefined') module.exports = { filamentCost, scaledGrams, portionGrams, energyCost, addEnergy, estimate, withAlternative, parseList, isFilament, isEstimate, normalizeEstimate, estimateItems, keepUnreadable, withLegacyItems, upsert, toCsvRecords, toCsv, fromCsv };
