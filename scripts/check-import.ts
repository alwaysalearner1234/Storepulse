/* Verifies file-import validation, dataset building and the Shopify mapper. Run: npm run check:import */
import assert from 'node:assert/strict';
import { analyzeMetric, compareStores, getBusinessOverview } from '../src/engine/analysis';
import { buildImportedDataset } from '../src/engine/buildDataset';
import { addDays } from '../src/engine/dates';
import { guessMapping, validateRows } from '../src/engine/importSchema';
import { analyzeInventory } from '../src/engine/inventory';
import { getSampleDataset } from '../src/engine/sampleData';
import { DEFAULT_SETTINGS } from '../src/engine/settings';
import { mapShopify } from '../src/engine/shopifyMap';

let failures = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    console.log('PASS', name);
  } catch (e) {
    failures++;
    console.log('FAIL', name, '-', (e as Error).message);
  }
};

/* ---------- validation rules ---------- */
check('header auto-mapping', () => {
  const m = guessMapping('sales', ['Order Date', 'Store Name', 'SKU', 'Qty', 'Unit Price', 'Discount', 'Unit Cost']);
  assert.equal(m.store, 'Store Name');
  assert.equal(m.quantity, 'Qty');
  assert.equal(m.unitPrice, 'Unit Price');
  assert.equal(m.unitCost, 'Unit Cost');
  assert.equal(m.date, 'Order Date'); // normalises to "orderdate", a known synonym
  assert.equal(m.sku, 'SKU');
  assert.equal(m.discount, 'Discount');
});

check('sales validation accepts good rows and rejects bad ones with reasons', () => {
  const r = validateRows('sales', [
    { date: '2026-03-01', store: 'A', sku: 'X', quantity: '2', unitPrice: '$10.00', discount: '1', unitCost: 4 },
    { date: '03/02/2026', store: 'A', sku: 'X', quantity: 1, grossSales: 10, netSales: 10, totalCost: 4 },
    { date: '2026-02-30', store: 'A', sku: 'X', quantity: 1, grossSales: 10 }, // impossible date
    { date: '2026-03-01', store: 'A', sku: 'X', quantity: -1, grossSales: 10 }, // negative qty
    { date: '2026-03-01', store: 'A', sku: 'X', quantity: 1, grossSales: 10, discount: 2, netSales: 20 }, // conflicting amounts
    { date: '2026-03-01', store: '', sku: 'X', quantity: 1, grossSales: 10 }, // missing store
    { date: '2026-03-01', store: 'A', sku: 'X', quantity: 1 }, // no price at all
    { date: '2026-03-01', store: 'A', sku: 'X', quantity: 'abc', grossSales: 10 },
  ]);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rejected, 6);
  assert.equal(r.rows[0].gross, 20);
  assert.equal(r.rows[0].net, 19);
  assert.equal(r.rows[1].date, '2026-03-02');
  assert.equal(r.rows[1].unitCost, 4);
  assert.ok(r.errors.every((e) => e.row >= 3 && e.message.length > 0));
});

check('row numbers follow firstRowNumber and oversize text is capped', () => {
  const r = validateRows('products', [{ sku: 'A'.repeat(200) }, { sku: '' }], 101);
  assert.equal(r.rows[0].sku.length, 40);
  assert.equal(r.errors[0].row, 102);
});

check('injection-style text is stored as plain text', () => {
  const r = validateRows('products', [{ sku: '<script>x</script>', name: '"; DROP', category: '=cmd|calc' }]);
  assert.equal(r.rows.length, 1); // stored as data; the UI renders through React, which escapes it
});

/* ---------- build a dataset from exported sample data ---------- */
const sample = getSampleDataset();
const from = addDays(sample.endDate, -55);
const salesRaw = sample.sales
  .filter((s) => s.date >= from)
  .map((s) => ({
    date: s.date,
    store: sample.locationById.get(s.locationId)!.name,
    sku: s.sku,
    quantity: s.qty,
    grossSales: s.gross,
    discount: s.discount,
    netSales: s.net,
    totalCost: s.cogs,
  }));
const returnsRaw = sample.returns
  .filter((r) => r.date >= from)
  .map((r) => ({ date: r.date, store: sample.locationById.get(r.locationId)!.name, sku: r.sku, quantity: r.qty, amount: r.amount, reason: r.reason }));
const weekly = sample.inventory.filter((i) => i.date >= from && sample.inventory.indexOf(i) >= 0 && new Date(i.date).getUTCDay() === 0);
const inventoryRaw = weekly.map((i) => ({ date: i.date, store: sample.locationById.get(i.locationId)!.name, sku: i.sku, onHand: i.onHand }));
const productsRaw = sample.products.map((p) => ({ sku: p.sku, name: p.name, category: p.category, brand: p.brand, cost: p.cost, price: p.price }));

const tables = {
  sales: validateRows('sales', salesRaw).rows,
  returns: validateRows('returns', returnsRaw).rows,
  inventory: validateRows('inventory', inventoryRaw).rows,
  products: validateRows('products', productsRaw).rows,
  locations: [],
};

check('all exported sample rows validate', () => {
  assert.equal(tables.sales.length, salesRaw.length);
  assert.equal(tables.returns.length, returnsRaw.length);
  assert.equal(tables.inventory.length, inventoryRaw.length);
});

const imported = buildImportedDataset(tables);
const range = { from: addDays(imported.endDate, -27), to: imported.endDate };

check('imported dataset reproduces sample KPIs (same inputs, same engine)', () => {
  const a = getBusinessOverview(sample, DEFAULT_SETTINGS, { from: range.from, to: sample.endDate });
  const b = getBusinessOverview(imported, DEFAULT_SETTINGS, range);
  assert.equal(imported.endDate, sample.endDate);
  assert.equal(b.kpis.revenue.value, a.kpis.revenue.value);
  assert.equal(b.kpis.grossMargin.value, a.kpis.grossMargin.value);
  assert.equal(imported.locations.length, 6);
});

check('analysis, ranking and inventory run on sparse weekly snapshots', () => {
  const rows = compareStores(imported, DEFAULT_SETTINGS, range);
  assert.equal(rows.length, 6);
  const a = analyzeMetric(imported, DEFAULT_SETTINGS, { metric: 'revenue', range, scope: { locationId: 'birmingham' } });
  assert.ok(a.drivers.length > 0);
  const inv = analyzeInventory(imported, DEFAULT_SETTINGS, {}, range.to);
  assert.ok(inv.items.length > 0);
  assert.ok(imported.quality.some((q) => q.includes('Inventory snapshots cover')));
});

check('sales without any cost source are excluded and reported, not guessed', () => {
  const noCost = validateRows('sales', [
    { date: '2026-03-01', store: 'A', sku: 'S1', quantity: 1, unitPrice: 10, unitCost: 4 },
    { date: '2026-03-02', store: 'A', sku: 'S2', quantity: 1, unitPrice: 10 },
  ]).rows;
  const ds = buildImportedDataset({ sales: noCost, returns: [], inventory: [], products: [], locations: [] });
  assert.equal(ds.sales.length, 1);
  assert.ok(ds.quality.some((q) => q.includes('1 of 2 sales rows were excluded')));
  assert.ok(ds.quality.some((q) => q.includes('No inventory file')));
  assert.ok(ds.quality.some((q) => q.includes('No returns file')));
});

check('a products file supplies cost for sales rows that lack it', () => {
  const sales = validateRows('sales', [{ date: '2026-03-01', store: 'A', sku: 'S2', quantity: 2, unitPrice: 10 }]).rows;
  const products = validateRows('products', [{ sku: 'S2', name: 'Thing', category: 'Toys', cost: 3, price: 10 }]).rows;
  const ds = buildImportedDataset({ sales, returns: [], inventory: [], products, locations: [] });
  assert.equal(ds.sales[0].cogs, 6);
  assert.equal(ds.productBySku.get('S2')?.category, 'Toys');
});

check('all sales lacking cost fails loudly', () => {
  const sales = validateRows('sales', [{ date: '2026-03-01', store: 'A', sku: 'S2', quantity: 2, unitPrice: 10 }]).rows;
  assert.throws(() => buildImportedDataset({ sales, returns: [], inventory: [], products: [], locations: [] }), /lacks a cost/);
});

/* ---------- Shopify mapper ---------- */
check('Shopify mapper output passes the same validation', () => {
  const m = mapShopify({
    today: '2026-03-10',
    locations: [{ id: 1, name: 'Downtown', province: 'Alabama', active: true }],
    products: [{ id: 100, title: 'Mug', product_type: 'Kitchen', vendor: 'Acme', variants: [{ id: 11, sku: 'MUG-1', price: '12.00', inventory_item_id: 501 }, { id: 12, sku: '', price: '8.00', inventory_item_id: 502 }] }],
    items: [{ id: 501, cost: '4.50' }, { id: 502, cost: null }],
    levels: [{ inventory_item_id: 501, location_id: 1, available: 7 }, { inventory_item_id: 502, location_id: 1, available: null }],
    orders: [
      {
        id: 1, created_at: '2026-03-01T10:00:00-06:00', location_id: 1,
        line_items: [
          { id: 9, sku: 'MUG-1', name: 'Mug', quantity: 2, price: '12.00', variant_id: 11, product_id: 100, discount_allocations: [{ amount: '2.00' }] },
          { id: 10, sku: '', name: 'Plain', quantity: 1, price: '8.00', variant_id: 12, product_id: 100 },
        ],
        refunds: [{ created_at: '2026-03-03T09:00:00Z', note: 'Damaged', refund_line_items: [{ quantity: 1, subtotal: '10.00', line_item_id: 9 }] }],
      },
      { id: 2, created_at: '2026-03-02T10:00:00Z', location_id: null, line_items: [{ id: 11, sku: 'MUG-1', quantity: 1, price: '12.00', variant_id: 11, product_id: 100 }] },
      { id: 3, created_at: '2026-03-02T10:00:00Z', cancelled_at: '2026-03-02T11:00:00Z', location_id: 1, line_items: [{ sku: 'MUG-1', quantity: 5, price: '12.00' }] },
    ],
  });
  assert.equal(m.sales.length, 3); // MUG-1 downtown, variant-12 downtown, MUG-1 online
  const mug = m.sales.find((r) => r.sku === 'MUG-1' && r.store === 'Downtown')!;
  assert.equal(mug.grossSales, 24);
  assert.equal(mug.netSales, 22);
  assert.equal(mug.unitCost, 4.5);
  const noCost = m.sales.find((r) => r.sku === 'variant-12')!;
  assert.equal(noCost.unitCost, undefined);
  assert.equal(m.returns.length, 1);
  assert.equal(m.returns[0].amount, 10);
  assert.equal(m.inventory.length, 1);
  assert.ok(m.notes.some((n) => n.includes('cancelled')));
  for (const kind of ['sales', 'returns', 'inventory', 'products', 'locations'] as const) {
    const r = validateRows(kind, m[kind]);
    assert.equal(r.errors.length, 0, `${kind}: ${JSON.stringify(r.errors[0])}`);
    assert.equal(r.rows.length, m[kind].length);
  }
});

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
