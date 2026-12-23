'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const I = require('../js/core.js');

const NOW = '2026-12-22T10:00:00.000Z';
const seedText = fs.readFileSync(path.join(__dirname, '..', 'data', 'inventory.csv'), 'utf8');

test('seed CSV loads with no errors', () => {
  const { items, errors } = I.fromCSV(seedText);
  assert.deepEqual(errors, []);
  assert.equal(items.length, 6);
  assert.equal(items[0].sku, 'SKU-1001');
  assert.equal(items[0].quantity, 24);
  assert.equal(typeof items[0].unit_cost, 'number');
});

test('CSV round-trips, including commas, quotes and newlines', () => {
  const items = [{
    sku: 'X-1', name: 'Bolt, "heavy"\nduty', category: 'Hardware', location: 'A-1',
    quantity: 5, unit_cost: 2.5, reorder_level: 1, updated_at: NOW
  }];
  const back = I.fromCSV(I.toCSV(items));
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.items, items);
});

test('CSV handles CRLF line endings and a BOM', () => {
  const text = '\uFEFF' + I.toCSV([]).replace(/\n/g, '\r\n') + 'A1,Thing,,,2,1,0,' + NOW + '\r\n';
  const { items, errors } = I.fromCSV(text);
  assert.deepEqual(errors, []);
  assert.equal(items[0].sku, 'A1');
});

test('CSV import reports missing columns', () => {
  const { items, errors } = I.fromCSV('sku,name\nA1,Thing\n');
  assert.equal(items.length, 0);
  assert.match(errors[0], /Missing columns/);
});

test('CSV import skips bad rows and duplicate SKUs, keeps good ones', () => {
  const text = I.toCSV([]) +
    'A1,Good,,,1,1,0,' + NOW + '\n' +
    'A2,,,,1,1,0,' + NOW + '\n' +          // no name
    'A3,Neg,,,-4,1,0,' + NOW + '\n' +      // negative qty
    'A1,Dup,,,1,1,0,' + NOW + '\n';        // duplicate sku
  const { items, errors } = I.fromCSV(text);
  assert.deepEqual(items.map(i => i.sku), ['A1']);
  assert.equal(errors.length, 3);
});

test('addItem rejects duplicate SKU and invalid values', () => {
  const { items } = I.fromCSV(seedText);
  assert.match(I.addItem(items, { sku: 'SKU-1001', name: 'x' }, NOW).error, /already exists/);
  assert.match(I.addItem(items, { sku: '', name: 'x' }, NOW).error, /SKU is required/);
  assert.match(I.addItem(items, { sku: 'N', name: '' }, NOW).error, /Name is required/);
  assert.match(I.addItem(items, { sku: 'N', name: 'x', quantity: 1.5 }, NOW).error, /whole number/);
  assert.match(I.addItem(items, { sku: 'N', name: 'x', unit_cost: -1 }, NOW).error, /Unit cost/);
});

test('addItem appends a valid item and does not mutate input', () => {
  const { items } = I.fromCSV(seedText);
  const before = items.length;
  const res = I.addItem(items, { sku: 'NEW-1', name: 'Widget', quantity: '7', unit_cost: '2', reorder_level: '3' }, NOW);
  assert.equal(res.error, undefined);
  assert.equal(res.items.length, before + 1);
  assert.equal(items.length, before);
  const added = res.items[res.items.length - 1];
  assert.equal(added.quantity, 7);
  assert.equal(added.updated_at, NOW);
});

test('adjustQuantity receives and issues stock, and blocks going negative', () => {
  const { items } = I.fromCSV(seedText);
  const received = I.adjustQuantity(items, 'SKU-1001', 10, NOW);
  assert.equal(received.items.find(i => i.sku === 'SKU-1001').quantity, 34);

  const issued = I.adjustQuantity(items, 'SKU-1001', -4, NOW);
  assert.equal(issued.items.find(i => i.sku === 'SKU-1001').quantity, 20);

  const over = I.adjustQuantity(items, 'SKU-1003', -5, NOW);
  assert.match(over.error, /Not enough stock/);
  assert.equal(over.items.find(i => i.sku === 'SKU-1003').quantity, 3);

  assert.match(I.adjustQuantity(items, 'NOPE', 1, NOW).error, /not found/);
});

test('updateItem changes fields and refreshes updated_at; rejects bad edits', () => {
  const { items } = I.fromCSV(seedText);
  const res = I.updateItem(items, 'SKU-1002', { location: 'Z-09-99', unit_cost: '13' }, NOW);
  const it = res.items.find(i => i.sku === 'SKU-1002');
  assert.equal(it.location, 'Z-09-99');
  assert.equal(it.unit_cost, 13);
  assert.equal(it.updated_at, NOW);
  assert.match(I.updateItem(items, 'SKU-1002', { name: '' }, NOW).error, /Name is required/);
});

test('deleteItem removes only the matching SKU', () => {
  const { items } = I.fromCSV(seedText);
  const next = I.deleteItem(items, 'SKU-1004');
  assert.equal(next.length, items.length - 1);
  assert.equal(next.some(i => i.sku === 'SKU-1004'), false);
});

test('filterItems matches text, category and low-stock flag', () => {
  const { items } = I.fromCSV(seedText);
  assert.ok(I.filterItems(items, { query: 'drill' }).some(i => i.sku === 'SKU-1001'));
  assert.equal(I.filterItems(items, { query: 'sku-1005' }).length, 1); // case-insensitive
  assert.deepEqual(I.filterItems(items, { category: 'Tools' }).map(i => i.sku), ['SKU-1001']);
  const low = I.filterItems(items, { lowOnly: true }).map(i => i.sku).sort();
  assert.deepEqual(low, ['SKU-1004', 'SKU-1006']); // SKU-1003: 3 on hand > reorder 2, not low
});

test('summarize computes counts, units, value and low-stock count', () => {
  const items = [
    { sku: 'a', quantity: 2, unit_cost: 10, reorder_level: 5 },
    { sku: 'b', quantity: 10, unit_cost: 1.5, reorder_level: 5 }
  ];
  const s = I.summarize(items);
  assert.equal(s.count, 2);
  assert.equal(s.units, 12);
  assert.equal(s.value, 35);
  assert.equal(s.low, 1);
});

test('categories returns sorted unique non-empty values', () => {
  const items = [{ category: 'Tools' }, { category: '' }, { category: 'Hardware' }, { category: 'Tools' }];
  assert.deepEqual(I.categories(items), ['Hardware', 'Tools']);
});
