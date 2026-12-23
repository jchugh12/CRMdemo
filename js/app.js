(function () {
  'use strict';
  var I = window.Inventory;
  var STORAGE_KEY = 'warehouse-inventory-v1';
  var SEED_URL = 'data/inventory.csv';

  var state = { items: [], editing: null, filters: { query: '', category: '', lowOnly: false } };

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    summary: $('summary'), tbody: $('rows'), empty: $('empty'),
    query: $('query'), category: $('category'), lowOnly: $('lowOnly'),
    addBtn: $('addBtn'), exportBtn: $('exportBtn'), importInput: $('importInput'),
    dialog: $('itemDialog'), form: $('itemForm'), formTitle: $('formTitle'), formError: $('formError'),
    adjustDialog: $('adjustDialog'), adjustForm: $('adjustForm'), adjustTitle: $('adjustTitle'),
    adjustQty: $('adjustQty'), adjustError: $('adjustError'),
    message: $('message')
  };

  function money(n) { return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function notify(text, isError) {
    els.message.textContent = text;
    els.message.className = 'message' + (isError ? ' error' : '');
    clearTimeout(notify.t);
    notify.t = setTimeout(function () { els.message.textContent = ''; }, 4000);
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, I.toCSV(state.items)); } catch (e) { notify('Could not save in this browser.', true); }
  }

  function render() {
    var s = I.summarize(state.items);
    els.summary.innerHTML =
      '<div class="stat"><span>Items</span><strong>' + s.count + '</strong></div>' +
      '<div class="stat"><span>Units on hand</span><strong>' + s.units.toLocaleString('en-US') + '</strong></div>' +
      '<div class="stat"><span>Inventory value</span><strong>' + money(s.value) + '</strong></div>' +
      '<div class="stat' + (s.low ? ' warn' : '') + '"><span>Low stock</span><strong>' + s.low + '</strong></div>';

    var cats = I.categories(state.items);
    var current = state.filters.category;
    els.category.innerHTML = '<option value="">All categories</option>' +
      cats.map(function (c) { return '<option' + (c === current ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
    $('categoryList').innerHTML = cats.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');

    var rows = I.filterItems(state.items, state.filters);
    els.empty.hidden = rows.length > 0;
    els.empty.textContent = state.items.length ? 'No items match your filters.' : 'No items yet. Click “Add item” to start.';
    els.tbody.innerHTML = rows.map(function (it) {
      var low = I.isLow(it);
      return '<tr' + (low ? ' class="low"' : '') + '>' +
        '<td class="sku">' + esc(it.sku) + '</td>' +
        '<td>' + esc(it.name) + '</td>' +
        '<td>' + esc(it.category) + '</td>' +
        '<td>' + esc(it.location) + '</td>' +
        '<td class="num">' + it.quantity + (low ? ' <span class="badge">Low</span>' : '') + '</td>' +
        '<td class="num">' + money(it.unit_cost) + '</td>' +
        '<td class="num">' + it.reorder_level + '</td>' +
        '<td class="actions">' +
          '<button data-act="in" data-sku="' + esc(it.sku) + '" title="Receive stock">+ In</button>' +
          '<button data-act="out" data-sku="' + esc(it.sku) + '" title="Issue stock">− Out</button>' +
          '<button data-act="edit" data-sku="' + esc(it.sku) + '">Edit</button>' +
          '<button data-act="delete" data-sku="' + esc(it.sku) + '" class="danger">Delete</button>' +
        '</td></tr>';
    }).join('');
  }

  // ----- Item form (add / edit) -----
  function openForm(sku) {
    var item = sku ? state.items.filter(function (i) { return i.sku === sku; })[0] : null;
    state.editing = item ? item.sku : null;
    els.formTitle.textContent = item ? 'Edit item' : 'Add item';
    els.formError.textContent = '';
    var f = els.form.elements;
    f.sku.value = item ? item.sku : '';
    f.sku.readOnly = !!item;
    f.name.value = item ? item.name : '';
    f.category.value = item ? item.category : '';
    f.location.value = item ? item.location : '';
    f.quantity.value = item ? item.quantity : 0;
    f.unit_cost.value = item ? item.unit_cost : 0;
    f.reorder_level.value = item ? item.reorder_level : 0;
    f.quantity.disabled = !!item; // existing stock changes go through In/Out buttons
    els.dialog.showModal();
    f.name.focus();
  }

  els.form.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = {};
    new FormData(els.form).forEach(function (v, k) { data[k] = v; });
    var res = state.editing
      ? I.updateItem(state.items, state.editing, data)
      : I.addItem(state.items, data);
    if (res.error) { els.formError.textContent = res.error; return; }
    state.items = res.items;
    save(); render();
    els.dialog.close();
    notify(state.editing ? 'Item updated.' : 'Item added.');
  });

  // ----- Stock in / out -----
  var adjusting = null;
  function openAdjust(sku, direction) {
    var item = state.items.filter(function (i) { return i.sku === sku; })[0];
    if (!item) return;
    adjusting = { sku: sku, dir: direction };
    els.adjustTitle.textContent = (direction > 0 ? 'Receive stock: ' : 'Issue stock: ') + item.name + ' (on hand ' + item.quantity + ')';
    els.adjustQty.value = 1;
    els.adjustError.textContent = '';
    els.adjustDialog.showModal();
    els.adjustQty.focus();
  }

  els.adjustForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var qty = parseInt(els.adjustQty.value, 10);
    if (!(qty > 0)) { els.adjustError.textContent = 'Enter a whole number greater than 0.'; return; }
    var res = I.adjustQuantity(state.items, adjusting.sku, adjusting.dir * qty);
    if (res.error) { els.adjustError.textContent = res.error; return; }
    state.items = res.items;
    save(); render();
    els.adjustDialog.close();
    notify((adjusting.dir > 0 ? 'Received ' : 'Issued ') + qty + ' unit(s).');
  });

  // ----- Delete -----
  function remove(sku) {
    var item = state.items.filter(function (i) { return i.sku === sku; })[0];
    if (!item) return;
    if (!confirm('Delete ' + item.name + ' (' + item.sku + ')? This cannot be undone.')) return;
    state.items = I.deleteItem(state.items, sku);
    save(); render();
    notify('Item deleted.');
  }

  // ----- Table actions -----
  els.tbody.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var sku = btn.getAttribute('data-sku');
    var act = btn.getAttribute('data-act');
    if (act === 'in') openAdjust(sku, 1);
    else if (act === 'out') openAdjust(sku, -1);
    else if (act === 'edit') openForm(sku);
    else if (act === 'delete') remove(sku);
  });

  // ----- Filters -----
  els.query.addEventListener('input', function () { state.filters.query = els.query.value; render(); });
  els.category.addEventListener('change', function () { state.filters.category = els.category.value; render(); });
  els.lowOnly.addEventListener('change', function () { state.filters.lowOnly = els.lowOnly.checked; render(); });

  // ----- CSV export / import -----
  els.exportBtn.addEventListener('click', function () {
    var blob = new Blob([I.toCSV(state.items)], { type: 'text/csv' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'inventory.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
    notify('Exported inventory.csv. Commit it to the repo to keep it in GitHub.');
  });

  els.importInput.addEventListener('change', function () {
    var file = els.importInput.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var res = I.fromCSV(String(reader.result));
      if (res.items.length === 0) { notify('Import failed: ' + res.errors.join(' '), true); return; }
      if (!confirm('Replace the current ' + state.items.length + ' items with ' + res.items.length + ' from this file?')) return;
      state.items = res.items;
      save(); render();
      notify('Imported ' + res.items.length + ' items.' + (res.errors.length ? ' Skipped ' + res.errors.length + ' bad row(s).' : ''));
    };
    reader.readAsText(file);
    els.importInput.value = '';
  });

  els.addBtn.addEventListener('click', function () { openForm(null); });

  document.querySelectorAll('[data-close]').forEach(function (b) {
    b.addEventListener('click', function () { b.closest('dialog').close(); });
  });

  // ----- Boot: saved browser copy wins; otherwise seed from data/inventory.csv -----
  function boot() {
    var saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) { /* storage blocked */ }
    if (saved) {
      state.items = I.fromCSV(saved).items;
      render();
      return;
    }
    fetch(SEED_URL, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(function (text) {
        var res = I.fromCSV(text);
        state.items = res.items;
        save(); render();
        if (res.errors.length) notify('Seed file had ' + res.errors.length + ' bad row(s).', true);
      })
      .catch(function () {
        state.items = [];
        render();
        notify('Could not load ' + SEED_URL + '. Starting empty; use Import CSV to load data.', true);
      });
  }

  boot();
})();
