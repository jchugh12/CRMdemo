/*
 * Warehouse inventory core logic. No DOM access, so it can be unit-tested in Node.
 * Items are plain objects:
 *   { sku, name, category, location, quantity, unit_cost, reorder_level, updated_at }
 */
(function (root) {
  'use strict';

  var COLUMNS = ['sku', 'name', 'category', 'location', 'quantity', 'unit_cost', 'reorder_level', 'updated_at'];

  // ---------- CSV ----------

  function parseCSV(text) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    text = String(text || '').replace(/^\uFEFF/, '');

    while (i < text.length) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { inQuotes = true; i++; continue; }
      if (ch === ',') { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++;
    }
    if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
    return rows.filter(function (r) { return !(r.length === 1 && r[0].trim() === ''); });
  }

  function escapeCSV(value) {
    var s = value === null || value === undefined ? '' : String(value);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(items) {
    var lines = [COLUMNS.join(',')];
    items.forEach(function (item) {
      lines.push(COLUMNS.map(function (c) { return escapeCSV(item[c]); }).join(','));
    });
    return lines.join('\n') + '\n';
  }

  // Returns { items, errors }. Rows with problems are skipped and reported.
  function fromCSV(text) {
    var rows = parseCSV(text);
    var errors = [];
    if (rows.length === 0) return { items: [], errors: ['File is empty.'] };

    var header = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    var missing = COLUMNS.filter(function (c) { return header.indexOf(c) === -1; });
    if (missing.length) {
      return { items: [], errors: ['Missing columns: ' + missing.join(', ')] };
    }

    var items = [];
    var seen = {};
    for (var r = 1; r < rows.length; r++) {
      var get = function (name) { return (rows[r][header.indexOf(name)] || '').trim(); };
      var parsed = normalize({
        sku: get('sku'), name: get('name'), category: get('category'), location: get('location'),
        quantity: get('quantity'), unit_cost: get('unit_cost'), reorder_level: get('reorder_level'),
        updated_at: get('updated_at')
      });
      if (parsed.error) { errors.push('Row ' + (r + 1) + ': ' + parsed.error); continue; }
      if (seen[parsed.item.sku]) { errors.push('Row ' + (r + 1) + ': duplicate SKU ' + parsed.item.sku); continue; }
      seen[parsed.item.sku] = true;
      items.push(parsed.item);
    }
    return { items: items, errors: errors };
  }

  // ---------- Validation ----------

  // Validates and coerces raw input. Returns { item } or { error }.
  function normalize(input, now) {
    var sku = String(input.sku || '').trim();
    var name = String(input.name || '').trim();
    if (!sku) return { error: 'SKU is required.' };
    if (!name) return { error: 'Name is required.' };

    var qty = toNumber(input.quantity, 0);
    var cost = toNumber(input.unit_cost, 0);
    var reorder = toNumber(input.reorder_level, 0);
    if (qty === null || qty < 0 || Math.floor(qty) !== qty) return { error: 'Quantity must be a whole number ≥ 0.' };
    if (cost === null || cost < 0) return { error: 'Unit cost must be a number ≥ 0.' };
    if (reorder === null || reorder < 0 || Math.floor(reorder) !== reorder) return { error: 'Reorder level must be a whole number ≥ 0.' };

    return {
      item: {
        sku: sku,
        name: name,
        category: String(input.category || '').trim(),
        location: String(input.location || '').trim(),
        quantity: qty,
        unit_cost: cost,
        reorder_level: reorder,
        updated_at: input.updated_at || now || new Date().toISOString()
      }
    };
  }

  function toNumber(value, fallback) {
    if (value === undefined || value === null || String(value).trim() === '') return fallback;
    var n = Number(value);
    return isFinite(n) ? n : null;
  }

  // ---------- Operations (all return new arrays; never mutate input) ----------

  function findIndex(items, sku) {
    for (var i = 0; i < items.length; i++) if (items[i].sku === sku) return i;
    return -1;
  }

  function addItem(items, input, now) {
    var parsed = normalize(input, now);
    if (parsed.error) return { items: items, error: parsed.error };
    if (findIndex(items, parsed.item.sku) !== -1) return { items: items, error: 'SKU ' + parsed.item.sku + ' already exists.' };
    return { items: items.concat([parsed.item]) };
  }

  function updateItem(items, sku, input, now) {
    var idx = findIndex(items, sku);
    if (idx === -1) return { items: items, error: 'Item not found.' };
    var merged = Object.assign({}, items[idx], input, { sku: sku });
    var parsed = normalize(merged, now);
    if (parsed.error) return { items: items, error: parsed.error };
    var next = items.slice();
    next[idx] = Object.assign(parsed.item, { updated_at: now || new Date().toISOString() });
    return { items: next };
  }

  // Receive (delta > 0) or issue (delta < 0) stock.
  function adjustQuantity(items, sku, delta, now) {
    var idx = findIndex(items, sku);
    if (idx === -1) return { items: items, error: 'Item not found.' };
    var newQty = items[idx].quantity + delta;
    if (newQty < 0) return { items: items, error: 'Not enough stock: only ' + items[idx].quantity + ' on hand.' };
    return updateItem(items, sku, { quantity: newQty }, now);
  }

  function deleteItem(items, sku) {
    return items.filter(function (it) { return it.sku !== sku; });
  }

  function isLow(item) {
    return item.quantity <= item.reorder_level;
  }

  function filterItems(items, opts) {
    opts = opts || {};
    var q = String(opts.query || '').trim().toLowerCase();
    return items.filter(function (it) {
      if (opts.category && it.category !== opts.category) return false;
      if (opts.lowOnly && !isLow(it)) return false;
      if (!q) return true;
      return [it.sku, it.name, it.category, it.location].join(' ').toLowerCase().indexOf(q) !== -1;
    });
  }

  function summarize(items) {
    return items.reduce(function (acc, it) {
      acc.count += 1;
      acc.units += it.quantity;
      acc.value += it.quantity * it.unit_cost;
      if (isLow(it)) acc.low += 1;
      return acc;
    }, { count: 0, units: 0, value: 0, low: 0 });
  }

  function categories(items) {
    var set = {};
    items.forEach(function (it) { if (it.category) set[it.category] = true; });
    return Object.keys(set).sort();
  }

  var api = {
    COLUMNS: COLUMNS,
    parseCSV: parseCSV,
    toCSV: toCSV,
    fromCSV: fromCSV,
    normalize: normalize,
    addItem: addItem,
    updateItem: updateItem,
    adjustQuantity: adjustQuantity,
    deleteItem: deleteItem,
    isLow: isLow,
    filterItems: filterItems,
    summarize: summarize,
    categories: categories
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Inventory = api;
})(typeof window !== 'undefined' ? window : globalThis);
