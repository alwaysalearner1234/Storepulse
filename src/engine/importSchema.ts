/*
 * Import schema shared by the UI (field mapping) and the backend (validation).
 * The backend never trusts the UI: every row is re-validated with validateRows().
 * Missing or conflicting values are rejected with a reason, not guessed.
 */

export type ImportKind = 'sales' | 'returns' | 'inventory' | 'products' | 'locations';

export const IMPORT_KINDS: ImportKind[] = ['sales', 'returns', 'inventory', 'products', 'locations'];

export interface FieldDef {
  key: string;
  label: string;
  required: boolean;
  description: string;
  /** Normalised header names (lowercase, letters and digits only) used for auto-mapping. */
  synonyms: string[];
}

export interface KindDef {
  label: string;
  description: string;
  fields: FieldDef[];
  /** Max rows stored per kind, bounded by Forge storage limits. */
  maxRows: number;
  /** Rows per stored chunk (each chunk must stay under the 240 KiB value limit). */
  chunkSize: number;
}

const f = (key: string, label: string, required: boolean, description: string, synonyms: string[]): FieldDef => ({
  key,
  label,
  required,
  description,
  synonyms,
});

export const IMPORT_SCHEMA: Record<ImportKind, KindDef> = {
  sales: {
    label: 'Sales records',
    description: 'One row per store, SKU and date (or per line item). Needs a price and a cost source.',
    maxRows: 20_000,
    chunkSize: 400,
    fields: [
      f('date', 'Date', true, 'Sale date (YYYY-MM-DD or M/D/YYYY)', ['date', 'saledate', 'orderdate', 'day', 'transactiondate', 'createdat']),
      f('store', 'Store', true, 'Store or location name', ['store', 'storename', 'location', 'locationname', 'branch', 'shop']),
      f('sku', 'SKU', true, 'Product identifier', ['sku', 'productid', 'itemid', 'itemcode', 'productcode', 'upc']),
      f('quantity', 'Quantity', true, 'Units sold (greater than 0)', ['quantity', 'qty', 'units', 'unitssold', 'qtysold']),
      f('grossSales', 'Gross sales', false, 'Quantity x list price, before discounts', ['grosssales', 'gross', 'grossamount', 'grossrevenue', 'listtotal']),
      f('unitPrice', 'Unit price', false, 'List price per unit (used when gross sales is missing)', ['unitprice', 'price', 'listprice', 'sellingprice']),
      f('discount', 'Discount', false, 'Total discount on the row', ['discount', 'discounts', 'discountamount', 'markdown', 'totaldiscount']),
      f('netSales', 'Net sales', false, 'Gross sales minus discount', ['netsales', 'net', 'netamount', 'netrevenue', 'revenue', 'sales', 'total']),
      f('unitCost', 'Unit cost', false, 'Cost per unit', ['unitcost', 'cost', 'costprice', 'cogsperunit']),
      f('totalCost', 'Total cost', false, 'Cost of goods for the row (used when unit cost is missing)', ['totalcost', 'cogs', 'costofgoods', 'costofgoodssold']),
      f('productName', 'Product name', false, 'Optional product name', ['productname', 'name', 'item', 'itemname', 'description', 'title']),
      f('category', 'Category', false, 'Optional product category', ['category', 'productcategory', 'department', 'producttype', 'type']),
    ],
  },
  returns: {
    label: 'Returns and refunds',
    description: 'One row per return or refund.',
    maxRows: 10_000,
    chunkSize: 800,
    fields: [
      f('date', 'Date', true, 'Return date', ['date', 'returndate', 'refunddate', 'day', 'createdat']),
      f('store', 'Store', true, 'Store or location name', ['store', 'storename', 'location', 'locationname', 'branch', 'shop']),
      f('sku', 'SKU', true, 'Product identifier', ['sku', 'productid', 'itemid', 'itemcode', 'productcode', 'upc']),
      f('quantity', 'Quantity', true, 'Units returned (greater than 0)', ['quantity', 'qty', 'units', 'unitsreturned', 'returnqty']),
      f('amount', 'Refund amount', true, 'Amount refunded', ['amount', 'refund', 'refundamount', 'returnamount', 'value', 'total']),
      f('reason', 'Reason', false, 'Return reason', ['reason', 'returnreason', 'note', 'notes']),
      f('unitCost', 'Unit cost', false, 'Cost per unit (otherwise taken from products or sales)', ['unitcost', 'cost', 'costprice']),
    ],
  },
  inventory: {
    label: 'Inventory snapshots',
    description: 'On-hand quantity per store and SKU on a date. Daily snapshots give the best availability figures.',
    maxRows: 30_000,
    chunkSize: 1000,
    fields: [
      f('date', 'Snapshot date', true, 'Date of the snapshot', ['date', 'snapshotdate', 'asof', 'asofdate', 'day', 'timestamp']),
      f('store', 'Store', true, 'Store or location name', ['store', 'storename', 'location', 'locationname', 'branch', 'shop']),
      f('sku', 'SKU', true, 'Product identifier', ['sku', 'productid', 'itemid', 'itemcode', 'productcode', 'upc']),
      f('onHand', 'On hand', true, 'Units on hand', ['onhand', 'quantityonhand', 'qtyonhand', 'stock', 'available', 'inventory', 'quantity', 'qty']),
      f('inbound', 'Inbound', false, 'Units on order or in transit', ['inbound', 'onorder', 'intransit', 'incoming', 'qtyonorder']),
    ],
  },
  products: {
    label: 'Products',
    description: 'Product catalogue with category and standard cost. Recommended so categories and margins are accurate.',
    maxRows: 2_000,
    chunkSize: 800,
    fields: [
      f('sku', 'SKU', true, 'Product identifier', ['sku', 'productid', 'itemid', 'itemcode', 'productcode', 'upc']),
      f('name', 'Name', false, 'Product name', ['name', 'productname', 'itemname', 'title', 'description']),
      f('category', 'Category', false, 'Category', ['category', 'productcategory', 'department', 'producttype', 'type']),
      f('brand', 'Brand', false, 'Brand or vendor', ['brand', 'vendor', 'manufacturer', 'supplier']),
      f('cost', 'Unit cost', false, 'Standard cost per unit', ['cost', 'unitcost', 'costprice', 'standardcost']),
      f('price', 'List price', false, 'List price per unit', ['price', 'unitprice', 'listprice', 'sellingprice', 'retailprice']),
    ],
  },
  locations: {
    label: 'Stores',
    description: 'Optional store list with region and manager. Stores are otherwise taken from the other files.',
    maxRows: 100,
    chunkSize: 100,
    fields: [
      f('store', 'Store', true, 'Store or location name', ['store', 'storename', 'location', 'locationname', 'branch', 'shop', 'name']),
      f('region', 'Region', false, 'Region or district', ['region', 'district', 'area', 'state']),
      f('manager', 'Manager', false, 'Store manager', ['manager', 'storemanager', 'owner']),
    ],
  },
};

export interface SalesRow { date: string; store: string; sku: string; qty: number; gross: number; discount: number; net: number; unitCost: number | null; name?: string; category?: string }
export interface ReturnRow { date: string; store: string; sku: string; qty: number; amount: number; reason: string; unitCost: number | null }
export interface InventoryRow { date: string; store: string; sku: string; onHand: number; inbound: number | null }
export interface ProductRow { sku: string; name: string; category: string; brand: string; cost: number | null; price: number | null }
export interface LocationRow { name: string; region: string; manager: string }

export interface RowTypes {
  sales: SalesRow;
  returns: ReturnRow;
  inventory: InventoryRow;
  products: ProductRow;
  locations: LocationRow;
}

export interface RowError {
  /** 1-based row number within the uploaded data (header excluded). */
  row: number;
  field: string;
  message: string;
}

export interface ValidationResult<K extends ImportKind> {
  rows: Array<RowTypes[K]>;
  errors: RowError[];
  rejected: number;
}

const normHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Suggest a mapping from canonical field key to source column header. */
export function guessMapping(kind: ImportKind, headers: string[]): Record<string, string> {
  const used = new Set<string>();
  const out: Record<string, string> = {};
  const normalized = headers.map((h) => ({ h, n: normHeader(h) }));
  for (const field of IMPORT_SCHEMA[kind].fields) {
    // Exact synonym match first, in synonym priority order.
    for (const syn of field.synonyms) {
      const hit = normalized.find((x) => x.n === syn && !used.has(x.h));
      if (hit) {
        out[field.key] = hit.h;
        used.add(hit.h);
        break;
      }
    }
  }
  return out;
}

/* ------------------------------ parsing helpers ------------------------------ */

export function parseDate(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
  if (match) {
    y = +match[1]; m = +match[2]; d = +match[3];
  } else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) {
    // US format M/D/YYYY. Documented assumption; ambiguous dates are not auto-detected.
    m = +match[1]; d = +match[2]; y = +match[3];
  } else {
    return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 2000 || y > 2100) return null;
  return dt.toISOString().slice(0, 10);
}

type Num = { ok: true; value: number | null } | { ok: false };

export function parseNumber(v: unknown): Num {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v === 'number') return Number.isFinite(v) ? { ok: true, value: v } : { ok: false };
  if (typeof v !== 'string') return { ok: false };
  let s = v.trim();
  if (s === '' || s === '-') return { ok: true, value: null };
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$€£,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return { ok: false };
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false };
  return { ok: true, value: negative ? -n : n };
}

const text = (v: unknown, max: number): string => {
  if (v === undefined || v === null) return '';
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
};

const money = (n: number) => Math.round(n * 100) / 100;

/** URL- and label-safe id for a store name. */
export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'store';
}

/* ------------------------------ row validation ------------------------------ */

type Raw = Record<string, unknown>;

export function validateRows<K extends ImportKind>(kind: K, raw: unknown, firstRowNumber = 1): ValidationResult<K> {
  const errors: RowError[] = [];
  const rows: Array<RowTypes[K]> = [];
  const input = Array.isArray(raw) ? (raw as unknown[]) : [];
  let rejected = 0;

  input.forEach((item, idx) => {
    const rowNo = firstRowNumber + idx;
    const before = errors.length;
    const r: Raw = item && typeof item === 'object' ? (item as Raw) : {};
    const err = (field: string, message: string) => errors.push({ row: rowNo, field, message });
    const date = (field: string): string => {
      const d = parseDate(r[field]);
      if (!d) err(field, `Invalid or missing date "${text(r[field], 30)}". Use YYYY-MM-DD or M/D/YYYY.`);
      return d ?? '';
    };
    const req = (field: string, max: number): string => {
      const s = text(r[field], max);
      if (!s) err(field, 'Required value is missing.');
      return s;
    };
    const num = (field: string, opts: { required?: boolean; min?: number; positive?: boolean; integer?: boolean } = {}): number | null => {
      const p = parseNumber(r[field]);
      if (!p.ok) {
        err(field, `"${text(r[field], 30)}" is not a number.`);
        return null;
      }
      if (p.value === null) {
        if (opts.required) err(field, 'Required value is missing.');
        return null;
      }
      if (opts.positive && p.value <= 0) err(field, 'Must be greater than 0.');
      else if (opts.min !== undefined && p.value < opts.min) err(field, `Must be at least ${opts.min}.`);
      if (opts.integer && !Number.isInteger(p.value)) err(field, 'Must be a whole number.');
      return p.value;
    };

    let out: unknown = null;
    if (kind === 'sales') {
      const date_ = date('date');
      const store = req('store', 60);
      const sku = req('sku', 40);
      const qty = num('quantity', { required: true, positive: true });
      const grossIn = num('grossSales', { min: 0 });
      const unitPrice = num('unitPrice', { min: 0 });
      const discountIn = num('discount', { min: 0 });
      const netIn = num('netSales', { min: 0 });
      const unitCostIn = num('unitCost', { min: 0 });
      const totalCost = num('totalCost', { min: 0 });
      if (errors.length === before && qty !== null) {
        let gross = grossIn ?? (unitPrice !== null ? unitPrice * qty : null);
        let discount = discountIn;
        let net = netIn;
        if (gross === null && net !== null) gross = net + (discount ?? 0);
        if (gross === null) err('grossSales', 'Provide gross sales, unit price or net sales.');
        else {
          if (discount === null) discount = net !== null ? Math.max(0, gross - net) : 0;
          if (net === null) net = gross - discount;
          // Conflicting amounts are rejected, not silently reconciled.
          if (Math.abs(gross - discount - net) > Math.max(0.05, gross * 0.01)) {
            err('netSales', `Gross ${money(gross)} minus discount ${money(discount)} does not equal net ${money(net)}.`);
          }
        }
        let unitCost: number | null = unitCostIn;
        if (unitCost === null && totalCost !== null) unitCost = totalCost / qty;
        if (errors.length === before && gross !== null && discount !== null && net !== null) {
          const row: SalesRow = { date: date_, store, sku, qty, gross: money(gross), discount: money(discount), net: money(net), unitCost: unitCost === null ? null : Math.round(unitCost * 10000) / 10000 };
          const name = text(r.productName, 100);
          const category = text(r.category, 50);
          if (name) row.name = name;
          if (category) row.category = category;
          out = row;
        }
      }
    } else if (kind === 'returns') {
      const date_ = date('date');
      const store = req('store', 60);
      const sku = req('sku', 40);
      const qty = num('quantity', { required: true, positive: true });
      const amount = num('amount', { required: true, min: 0 });
      const unitCost = num('unitCost', { min: 0 });
      if (errors.length === before && qty !== null && amount !== null) {
        out = { date: date_, store, sku, qty, amount: money(amount), reason: text(r.reason, 60) || 'Not provided', unitCost } satisfies ReturnRow;
      }
    } else if (kind === 'inventory') {
      const date_ = date('date');
      const store = req('store', 60);
      const sku = req('sku', 40);
      const onHand = num('onHand', { required: true, min: 0 });
      const inbound = num('inbound', { min: 0 });
      if (errors.length === before && onHand !== null) {
        out = { date: date_, store, sku, onHand, inbound } satisfies InventoryRow;
      }
    } else if (kind === 'products') {
      const sku = req('sku', 40);
      const cost = num('cost', { min: 0 });
      const price = num('price', { min: 0 });
      if (errors.length === before) {
        out = { sku, name: text(r.name, 100) || sku, category: text(r.category, 50) || 'Uncategorized', brand: text(r.brand, 60), cost, price } satisfies ProductRow;
      }
    } else {
      const name = req('store', 60);
      if (errors.length === before) out = { name, region: text(r.region, 60) || 'Unassigned', manager: text(r.manager, 60) } satisfies LocationRow;
    }

    if (out && errors.length === before) rows.push(out as RowTypes[K]);
    else rejected++;
  });

  return { rows, errors, rejected };
}
