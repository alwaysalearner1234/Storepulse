/*
 * Maps Shopify Admin REST payloads to StorePulse import rows (the same canonical
 * fields the file import uses, so they go through the same validation).
 * Pure functions: no network, no Forge APIs.
 */

export interface ShopifyLocation { id: number; name: string; province?: string | null; country_name?: string | null; active?: boolean }
export interface ShopifyLineItem {
  id?: number;
  sku?: string | null;
  name?: string;
  quantity: number;
  price: string | number;
  variant_id?: number | null;
  product_id?: number | null;
  total_discount?: string | number;
  discount_allocations?: Array<{ amount: string | number }>;
}
export interface ShopifyRefundLineItem { quantity: number; subtotal?: string | number | null; line_item_id?: number; line_item?: ShopifyLineItem; location_id?: number | null }
export interface ShopifyRefund { created_at: string; note?: string | null; refund_line_items?: ShopifyRefundLineItem[] }
export interface ShopifyOrder {
  id: number;
  created_at: string;
  cancelled_at?: string | null;
  location_id?: number | null;
  line_items: ShopifyLineItem[];
  refunds?: ShopifyRefund[];
}
export interface ShopifyVariant { id: number; sku?: string | null; price?: string | number; inventory_item_id?: number }
export interface ShopifyProduct { id: number; title?: string; product_type?: string | null; vendor?: string | null; variants?: ShopifyVariant[] }
export interface ShopifyInventoryItem { id: number; sku?: string | null; cost?: string | number | null }
export interface ShopifyLevel { inventory_item_id: number; location_id: number; available: number | null }

export interface ShopifyInput {
  locations: ShopifyLocation[];
  orders: ShopifyOrder[];
  products: ShopifyProduct[];
  items: ShopifyInventoryItem[];
  levels: ShopifyLevel[];
  /** Snapshot date (YYYY-MM-DD) for inventory levels. */
  today: string;
}

export interface ShopifyMapped {
  sales: Array<Record<string, unknown>>;
  returns: Array<Record<string, unknown>>;
  inventory: Array<Record<string, unknown>>;
  products: Array<Record<string, unknown>>;
  locations: Array<Record<string, unknown>>;
  notes: string[];
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export const ONLINE_STORE = 'Online';

export function mapShopify(input: ShopifyInput): ShopifyMapped {
  const notes: string[] = [];
  const locName = new Map<number, string>();
  for (const l of input.locations) locName.set(l.id, l.name);
  const store = (id: number | null | undefined) => (id != null ? (locName.get(id) ?? `Location ${id}`) : ONLINE_STORE);

  // variant -> product / inventory item, item -> cost
  const productById = new Map<number, ShopifyProduct>();
  const variantInfo = new Map<number, { sku: string; itemId?: number; product: ShopifyProduct; price: number }>();
  const itemSku = new Map<number, string>();
  for (const p of input.products) {
    productById.set(p.id, p);
    for (const v of p.variants ?? []) {
      const sku = (v.sku ?? '').trim() || `variant-${v.id}`;
      variantInfo.set(v.id, { sku, itemId: v.inventory_item_id, product: p, price: num(v.price) });
      if (v.inventory_item_id) itemSku.set(v.inventory_item_id, sku);
    }
  }
  const itemCost = new Map<number, number>();
  for (const it of input.items) {
    if (it.cost != null && it.cost !== '') itemCost.set(it.id, num(it.cost));
  }

  const skuOf = (li: ShopifyLineItem): string | null => {
    const s = (li.sku ?? '').trim();
    if (s) return s;
    if (li.variant_id) return variantInfo.get(li.variant_id)?.sku ?? `variant-${li.variant_id}`;
    return null;
  };
  const costOf = (li: ShopifyLineItem): number | null => {
    const v = li.variant_id ? variantInfo.get(li.variant_id) : undefined;
    return v?.itemId !== undefined && itemCost.has(v.itemId) ? (itemCost.get(v.itemId) as number) : null;
  };

  /* Sales: aggregate line items by date, store and SKU. */
  type SalesAgg = { date: string; store: string; sku: string; qty: number; gross: number; discount: number; costTotal: number; costQty: number; name: string; category: string };
  const sales = new Map<string, SalesAgg>();
  const refunds = new Map<string, { date: string; store: string; sku: string; qty: number; amount: number; reason: string }>();
  let skippedNoSku = 0;
  let cancelled = 0;

  for (const o of input.orders) {
    if (o.cancelled_at) {
      cancelled++;
      continue;
    }
    const date = (o.created_at ?? '').slice(0, 10);
    const st = store(o.location_id);
    for (const li of o.line_items ?? []) {
      const sku = skuOf(li);
      const qty = num(li.quantity);
      if (!sku) {
        skippedNoSku++;
        continue;
      }
      if (qty <= 0) continue;
      const gross = num(li.price) * qty;
      const allocated = (li.discount_allocations ?? []).reduce((s, d) => s + num(d.amount), 0);
      const discount = Math.min(gross, allocated > 0 ? allocated : num(li.total_discount));
      const key = `${date}|${st}|${sku}`;
      const a = sales.get(key) ?? { date, store: st, sku, qty: 0, gross: 0, discount: 0, costTotal: 0, costQty: 0, name: '', category: '' };
      a.qty += qty;
      a.gross += gross;
      a.discount += discount;
      const c = costOf(li);
      if (c !== null) {
        a.costTotal += c * qty;
        a.costQty += qty;
      }
      a.name ||= li.name ?? '';
      a.category ||= (li.product_id ? productById.get(li.product_id)?.product_type : '') ?? '';
      sales.set(key, a);
    }

    for (const rf of o.refunds ?? []) {
      const rdate = (rf.created_at ?? '').slice(0, 10);
      for (const rli of rf.refund_line_items ?? []) {
        const li = rli.line_item ?? o.line_items.find((x) => x.id === rli.line_item_id);
        const sku = li ? skuOf(li) : null;
        const qty = num(rli.quantity);
        if (!sku || qty <= 0) continue;
        const st2 = store(rli.location_id ?? o.location_id);
        const key = `${rdate}|${st2}|${sku}`;
        const e = refunds.get(key) ?? { date: rdate, store: st2, sku, qty: 0, amount: 0, reason: (rf.note ?? '').trim() || 'Refund' };
        e.qty += qty;
        e.amount += num(rli.subtotal);
        refunds.set(key, e);
      }
    }
  }
  if (skippedNoSku > 0) notes.push(`${skippedNoSku} order lines had no SKU or variant and were skipped.`);
  if (cancelled > 0) notes.push(`${cancelled} cancelled orders were excluded.`);

  const salesRows = [...sales.values()].map((a) => {
    const row: Record<string, unknown> = {
      date: a.date,
      store: a.store,
      sku: a.sku,
      quantity: a.qty,
      grossSales: r2(a.gross),
      discount: r2(a.discount),
      netSales: r2(a.gross - a.discount),
    };
    // Cost is only supplied when known for every unit on the row; otherwise it stays missing.
    if (a.costQty === a.qty && a.qty > 0) row.unitCost = r2(a.costTotal / a.qty);
    if (a.name) row.productName = a.name;
    if (a.category) row.category = a.category;
    return row;
  });
  const noCostRows = salesRows.filter((r) => r.unitCost === undefined).length;
  if (noCostRows > 0) notes.push(`${noCostRows} sales rows have no cost in Shopify (item cost not set) and will be excluded from margin analysis.`);

  const returnRows = [...refunds.values()].map((r) => ({ date: r.date, store: r.store, sku: r.sku, quantity: r.qty, amount: r2(r.amount), reason: r.reason }));

  const products: Array<Record<string, unknown>> = [];
  for (const p of input.products) {
    for (const v of p.variants ?? []) {
      const info = variantInfo.get(v.id)!;
      products.push({
        sku: info.sku,
        name: p.title ?? info.sku,
        category: p.product_type || 'Uncategorized',
        brand: p.vendor ?? '',
        cost: info.itemId !== undefined && itemCost.has(info.itemId) ? itemCost.get(info.itemId) : undefined,
        price: info.price || undefined,
      });
    }
  }

  const inventory: Array<Record<string, unknown>> = [];
  for (const lv of input.levels) {
    const sku = itemSku.get(lv.inventory_item_id);
    if (!sku || lv.available === null || lv.available === undefined) continue;
    inventory.push({ date: input.today, store: store(lv.location_id), sku, onHand: Math.max(0, num(lv.available)) });
  }
  if (inventory.length > 0) notes.push('Inventory comes from a single snapshot taken at sync time, so stockout history is not available.');

  const locations = input.locations
    .filter((l) => l.active !== false)
    .map((l) => ({ store: l.name, region: l.province || l.country_name || 'Unassigned' }));
  if (salesRows.some((r) => r.store === ONLINE_STORE)) locations.push({ store: ONLINE_STORE, region: 'Online' });

  return { sales: salesRows, returns: returnRows, inventory, products, locations, notes };
}
