import { diffDays } from './dates';
import { slugify, type InventoryRow, type LocationRow, type ProductRow, type ReturnRow, type SalesRow } from './importSchema';
import type { Dataset, InventoryDay, Location, Product, ReturnRecord, SalesRecord } from './types';

export interface Tables {
  sales: SalesRow[];
  returns: ReturnRow[];
  inventory: InventoryRow[];
  products: ProductRow[];
  locations: LocationRow[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Turn imported tables into the engine's Dataset. Anything that cannot be
 * computed without guessing (for example a sale with no cost source) is
 * excluded and reported in `quality`, never silently filled in.
 */
export function buildImportedDataset(t: Tables): Dataset {
  if (t.sales.length === 0) throw new Error('No sales rows have been imported yet.');
  const quality: string[] = [];

  /* Locations */
  const locByName = new Map<string, Location>();
  const addLocation = (name: string, region = 'Unassigned', manager = '') => {
    const id = slugify(name);
    const existing = locByName.get(id);
    if (existing) {
      if (existing.region === 'Unassigned' && region !== 'Unassigned') existing.region = region;
      if (!existing.manager && manager) existing.manager = manager;
      return id;
    }
    locByName.set(id, { id, name: name.trim(), region, manager: manager || 'Not provided', status: 'open' });
    return id;
  };
  for (const l of t.locations) addLocation(l.name, l.region, l.manager);
  for (const s of t.sales) addLocation(s.store);
  for (const r of t.returns) addLocation(r.store);
  for (const i of t.inventory) addLocation(i.store);

  /* Products: the products table wins; other SKUs are derived from sales. */
  const products = new Map<string, Product>();
  const tableCost = new Map<string, number>();
  for (const p of t.products) {
    products.set(p.sku, { sku: p.sku, name: p.name, category: p.category, brand: p.brand, cost: p.cost ?? 0, price: p.price ?? 0, active: true });
    if (p.cost !== null) tableCost.set(p.sku, p.cost);
  }
  const derive = new Map<string, { gross: number; qty: number; name?: string; category?: string }>();
  const salesCost = new Map<string, { cost: number; qty: number }>();
  for (const s of t.sales) {
    const d = derive.get(s.sku) ?? { gross: 0, qty: 0 };
    d.gross += s.gross;
    d.qty += s.qty;
    d.name ||= s.name;
    d.category ||= s.category;
    derive.set(s.sku, d);
    if (s.unitCost !== null) {
      const c = salesCost.get(s.sku) ?? { cost: 0, qty: 0 };
      c.cost += s.unitCost * s.qty;
      c.qty += s.qty;
      salesCost.set(s.sku, c);
    }
  }
  for (const [sku, d] of derive) {
    const existing = products.get(sku);
    const avgPrice = d.qty > 0 ? r2(d.gross / d.qty) : 0;
    if (!existing) {
      const c = salesCost.get(sku);
      products.set(sku, { sku, name: d.name || sku, category: d.category || 'Uncategorized', brand: '', cost: c && c.qty > 0 ? r2(c.cost / c.qty) : 0, price: avgPrice, active: true });
    } else if (existing.price === 0) {
      existing.price = avgPrice;
    }
  }
  if (t.products.length === 0 && [...products.values()].every((p) => p.category === 'Uncategorized')) {
    quality.push('No products file or category column: all items are in "Uncategorized", so category breakdowns are not informative.');
  }

  /* Sales */
  const sales: SalesRecord[] = [];
  let noCost = 0;
  for (const s of t.sales) {
    const unitCost = s.unitCost ?? tableCost.get(s.sku) ?? null;
    if (unitCost === null) {
      noCost++;
      continue;
    }
    sales.push({ date: s.date, locationId: slugify(s.store), sku: s.sku, qty: s.qty, gross: s.gross, discount: s.discount, net: s.net, cogs: r2(unitCost * s.qty) });
  }
  if (noCost > 0) {
    quality.push(`${noCost} of ${t.sales.length} sales rows were excluded because no cost was provided (add a cost column or a products file with cost). Totals exclude them.`);
  }
  if (sales.length === 0) throw new Error('Every sales row lacks a cost, so nothing can be analysed. Add a cost column or import a products file with unit costs.');

  /* Returns */
  const returns: ReturnRecord[] = [];
  let retNoCost = 0;
  let retAvgCost = 0;
  for (const r of t.returns) {
    let unitCost = r.unitCost ?? tableCost.get(r.sku) ?? null;
    if (unitCost === null) {
      const c = salesCost.get(r.sku);
      if (c && c.qty > 0) {
        unitCost = c.cost / c.qty;
        retAvgCost++;
      }
    }
    if (unitCost === null) {
      retNoCost++;
      continue;
    }
    returns.push({ date: r.date, locationId: slugify(r.store), sku: r.sku, qty: r.qty, amount: r.amount, cogs: r2(unitCost * r.qty), reason: r.reason });
  }
  if (retNoCost > 0) quality.push(`${retNoCost} return rows were excluded because no unit cost could be found for their SKU.`);
  if (retAvgCost > 0) quality.push(`${retAvgCost} return rows had no cost and use the SKU's average cost from sales.`);
  if (t.returns.length === 0) quality.push('No returns file: return rate shows 0% and is not a real measurement.');

  /* Inventory */
  const inventory: InventoryDay[] = [];
  let unknownSku = 0;
  for (const i of t.inventory) {
    if (!products.has(i.sku)) {
      unknownSku++;
      continue;
    }
    inventory.push({ date: i.date, locationId: slugify(i.store), sku: i.sku, onHand: i.onHand, inbound: i.inbound ?? 0 });
  }
  if (t.inventory.length === 0) {
    quality.push('No inventory file: availability, stockout and replenishment analysis are unavailable.');
  } else {
    if (unknownSku > 0) quality.push(`${unknownSku} inventory rows were ignored because their SKU has no sales or product record.`);
    if (t.inventory.every((i) => i.inbound === null)) quality.push('Inbound quantities were not provided, so inbound stock is treated as 0.');
  }

  /* Date range comes from sales. */
  let startDate = sales[0].date;
  let endDate = sales[0].date;
  for (const s of sales) {
    if (s.date < startDate) startDate = s.date;
    if (s.date > endDate) endDate = s.date;
  }
  if (inventory.length > 0) {
    const dates = new Set(inventory.filter((i) => i.date >= startDate && i.date <= endDate).map((i) => i.date));
    const span = diffDays(startDate, endDate) + 1;
    if (span > 1 && dates.size / span < 0.8) {
      quality.push(`Inventory snapshots cover ${dates.size} of ${span} days. Availability and stockout days are scaled from the snapshots provided.`);
    }
  }

  const locations = [...locByName.values()];
  const productList = [...products.values()];
  return {
    startDate,
    endDate,
    locations,
    products: productList,
    sales,
    returns,
    inventory,
    issues: [],
    productBySku: new Map(productList.map((p) => [p.sku, p])),
    locationById: new Map(locations.map((l) => [l.id, l])),
    source: 'imported',
    quality,
  };
}
