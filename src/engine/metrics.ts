import { addDays, diffDays } from './dates';
import type { Dataset, OperationalIssue, Range, Scope, Totals } from './types';

/*
 * KPI definitions (documented so every number is traceable):
 *   gross          = sum(qty * list price)
 *   discount       = sum(markdowns and promotions)
 *   netSales       = gross - discount
 *   refunds        = sum(return amounts)
 *   revenue        = netSales - refunds
 *   cogs           = cost of units sold - cost of units returned (returns assumed restocked)
 *   margin %       = (revenue - cogs) / revenue
 *   returnRate %   = refunds / netSales
 *   discountRate % = discount / gross
 */

const pct = (num: number, den: number): number | null => (den > 0 ? (num / den) * 100 : null);
const r2 = (n: number) => Math.round(n * 100) / 100;

export function priorRange(range: Range): Range {
  const n = diffDays(range.from, range.to) + 1;
  return { from: addDays(range.from, -n), to: addDays(range.from, -1) };
}

function inScope(ds: Dataset, locationId: string, sku: string, scope: Scope): boolean {
  if (scope.locationId && scope.locationId !== locationId) return false;
  if (scope.category && ds.productBySku.get(sku)?.category !== scope.category) return false;
  return true;
}

export function computeTotals(ds: Dataset, range: Range, scope: Scope = {}): Totals {
  let gross = 0;
  let discount = 0;
  let netSales = 0;
  let units = 0;
  let soldCogs = 0;
  for (const s of ds.sales) {
    if (s.date < range.from || s.date > range.to) continue;
    if (!inScope(ds, s.locationId, s.sku, scope)) continue;
    gross += s.gross;
    discount += s.discount;
    netSales += s.net;
    units += s.qty;
    soldCogs += s.cogs;
  }
  let refunds = 0;
  let returnUnits = 0;
  let returnCogs = 0;
  for (const r of ds.returns) {
    if (r.date < range.from || r.date > range.to) continue;
    if (!inScope(ds, r.locationId, r.sku, scope)) continue;
    refunds += r.amount;
    returnUnits += r.qty;
    returnCogs += r.cogs;
  }
  const revenue = netSales - refunds;
  const cogs = soldCogs - returnCogs;
  const grossProfit = revenue - cogs;
  return {
    gross: r2(gross),
    discount: r2(discount),
    netSales: r2(netSales),
    refunds: r2(refunds),
    revenue: r2(revenue),
    cogs: r2(cogs),
    grossProfit: r2(grossProfit),
    margin: pct(grossProfit, revenue),
    units,
    returnUnits,
    returnRate: pct(refunds, netSales),
    discountRate: pct(discount, gross),
    unitCost: units - returnUnits > 0 ? cogs / (units - returnUnits) : null,
  };
}

export function changePct(cur: number | null, prior: number | null): number | null {
  if (cur === null || prior === null || prior === 0) return null;
  return ((cur - prior) / Math.abs(prior)) * 100;
}

export function changePts(cur: number | null, prior: number | null): number | null {
  if (cur === null || prior === null) return null;
  return cur - prior;
}

export interface Availability {
  /** Percent of store-SKU days with stock on hand. */
  pct: number | null;
  stockoutDays: number;
  totalDays: number;
}

export function computeAvailability(ds: Dataset, range: Range, scope: Scope = {}): Availability {
  let total = 0;
  let out = 0;
  for (const i of ds.inventory) {
    if (i.date < range.from || i.date > range.to) continue;
    if (!inScope(ds, i.locationId, i.sku, scope)) continue;
    total++;
    if (i.onHand <= 0) out++;
  }
  return { pct: total > 0 ? ((total - out) / total) * 100 : null, stockoutDays: out, totalDays: total };
}

export interface TrendPoint {
  weekStart: string;
  revenue: number;
  margin: number | null;
  units: number;
}

/** Revenue and margin in consecutive 7-day buckets, last bucket may be partial. */
export function weeklySeries(ds: Dataset, range: Range, scope: Scope = {}): TrendPoint[] {
  const out: TrendPoint[] = [];
  let start = range.from;
  while (start <= range.to) {
    const end = addDays(start, 6) > range.to ? range.to : addDays(start, 6);
    const t = computeTotals(ds, { from: start, to: end }, scope);
    out.push({ weekStart: start, revenue: t.revenue, margin: t.margin, units: t.units });
    start = addDays(end, 1);
  }
  return out;
}

export interface GroupRow {
  key: string;
  label: string;
  totals: Totals;
  prior: Totals;
}

export function groupBy(
  ds: Dataset,
  range: Range,
  by: 'category' | 'location' | 'sku',
  scope: Scope = {},
): GroupRow[] {
  const prior = priorRange(range);
  const keys = new Map<string, string>();
  if (by === 'category') for (const p of ds.products) keys.set(p.category, p.category);
  if (by === 'location') for (const l of ds.locations) keys.set(l.id, l.name);
  if (by === 'sku') for (const p of ds.products) keys.set(p.sku, p.name);
  const rows: GroupRow[] = [];
  const buckets = by === 'sku' ? skuBuckets(ds) : null;
  for (const [key, label] of keys) {
    const s: Scope = { ...scope };
    if (by === 'category') {
      if (scope.category && scope.category !== key) continue;
      s.category = key;
    } else if (by === 'location') {
      if (scope.locationId && scope.locationId !== key) continue;
      s.locationId = key;
    } else {
      const prod = ds.productBySku.get(key);
      if (scope.category && prod?.category !== scope.category) continue;
      rows.push({ key, label, totals: skuTotals(ds, buckets!, range, key, scope), prior: skuTotals(ds, buckets!, prior, key, scope) });
      continue;
    }
    rows.push({ key, label, totals: computeTotals(ds, range, s), prior: computeTotals(ds, prior, s) });
  }
  return rows;
}

/** Per-SKU totals computed from pre-bucketed records (one pass over the data, not one per SKU). */
function skuBuckets(ds: Dataset) {
  const sales = new Map<string, Dataset['sales']>();
  const returns = new Map<string, Dataset['returns']>();
  for (const s of ds.sales) (sales.get(s.sku) ?? sales.set(s.sku, []).get(s.sku)!).push(s);
  for (const r of ds.returns) (returns.get(r.sku) ?? returns.set(r.sku, []).get(r.sku)!).push(r);
  return { sales, returns };
}

function skuTotals(ds: Dataset, buckets: ReturnType<typeof skuBuckets>, range: Range, sku: string, scope: Scope): Totals {
  const sub: Dataset = { ...ds, sales: buckets.sales.get(sku) ?? [], returns: buckets.returns.get(sku) ?? [] };
  return computeTotals(sub, range, scope);
}

export function isOverdue(issue: OperationalIssue, asOf: string): boolean {
  return issue.dueDate < asOf && !/^(done|closed|resolved)$/i.test(issue.status);
}

export function isOpen(issue: OperationalIssue): boolean {
  return !/^(done|closed|resolved)$/i.test(issue.status);
}

export interface IssueSummary {
  open: number;
  high: number;
  overdue: number;
}

export function summarizeIssues(issues: OperationalIssue[], asOf: string, scope: Scope = {}): IssueSummary {
  const rel = issues.filter((i) => isOpen(i) && (!scope.locationId || i.locationId === scope.locationId));
  return {
    open: rel.length,
    high: rel.filter((i) => i.priority === 'High').length,
    overdue: rel.filter((i) => isOverdue(i, asOf)).length,
  };
}
