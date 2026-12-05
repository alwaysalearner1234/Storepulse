import { diffDays } from './dates';
import { evaluateAlerts, type Alert } from './alerts';
import { analyzeInventory } from './inventory';
import {
  changePct,
  changePts,
  computeAvailability,
  computeTotals,
  groupBy,
  isOpen,
  isOverdue,
  priorRange,
  summarizeIssues,
  weeklySeries,
} from './metrics';
import type { Dataset, EvidenceItem, OperationalIssue, Range, Scope, Settings, Totals } from './types';

const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const f1 = (n: number | null) => (n === null ? 'n/a' : n.toFixed(1));
const r1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

export function priorCoverage(ds: Dataset, range: Range): { covered: boolean; coveredDays: number; totalDays: number } {
  const prior = priorRange(range);
  const total = diffDays(prior.from, prior.to) + 1;
  const start = prior.from < ds.startDate ? ds.startDate : prior.from;
  const days = Math.max(0, diffDays(start, prior.to) + 1);
  return { covered: days === total, coveredDays: days, totalDays: total };
}

/* ------------------------------------------------------------------ */
/* Executive overview                                                  */
/* ------------------------------------------------------------------ */

export function getBusinessOverview(ds: Dataset, settings: Settings, range: Range, scope: Scope = {}) {
  const prior = priorRange(range);
  const cov = priorCoverage(ds, range);
  const cur = computeTotals(ds, range, scope);
  const pri = cov.covered ? computeTotals(ds, prior, scope) : null;
  const availCur = computeAvailability(ds, range, scope);
  const availPri = cov.covered ? computeAvailability(ds, prior, scope) : null;
  const inv = analyzeInventory(ds, settings, scope, range.to);
  const alerts = evaluateAlerts(ds, settings, range).filter((a) => !scope.locationId || a.locationId === scope.locationId);

  return {
    range,
    priorRange: prior,
    priorCoverage: cov,
    kpis: {
      revenue: { value: cur.revenue, prior: pri?.revenue ?? null, changePct: r1(changePct(cur.revenue, pri?.revenue ?? null)) },
      grossMargin: { value: r1(cur.margin), prior: r1(pri?.margin ?? null), changePts: r1(changePts(cur.margin, pri?.margin ?? null)) },
      units: { value: cur.units, prior: pri?.units ?? null, changePct: r1(changePct(cur.units, pri?.units ?? null)) },
      returnRate: { value: r1(cur.returnRate), prior: r1(pri?.returnRate ?? null), changePts: r1(changePts(cur.returnRate, pri?.returnRate ?? null)) },
      discountRate: { value: r1(cur.discountRate), prior: r1(pri?.discountRate ?? null), changePts: r1(changePts(cur.discountRate, pri?.discountRate ?? null)) },
      availability: { value: r1(availCur.pct), prior: r1(availPri?.pct ?? null), changePts: r1(changePts(availCur.pct, availPri?.pct ?? null)) },
    },
    issues: summarizeIssues(ds.issues, range.to, scope),
    inventory: {
      valueAtRisk: inv.summary.valueAtRisk,
      lowStockRevenue7d: inv.summary.lowStockRevenue7d,
      overstockExcessValue: inv.summary.overstockExcessValue,
      flagged: inv.summary.flagged,
      counts: inv.summary.counts,
    },
    alertCount: alerts.length,
    highAlertCount: alerts.filter((a) => a.severity === 'high').length,
    trend: weeklySeries(ds, range, scope),
    byCategory: groupBy(ds, range, 'category', scope).map((g) => ({
      category: g.key,
      revenue: g.totals.revenue,
      priorRevenue: cov.covered ? g.prior.revenue : null,
      changePct: cov.covered ? r1(changePct(g.totals.revenue, g.prior.revenue)) : null,
      margin: r1(g.totals.margin),
    })),
    byLocation: groupBy(ds, range, 'location', scope).map((g) => ({
      locationId: g.key,
      name: g.label,
      revenue: g.totals.revenue,
      changePct: cov.covered ? r1(changePct(g.totals.revenue, g.prior.revenue)) : null,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Store comparison                                                    */
/* ------------------------------------------------------------------ */

export type RankBy = 'attention' | 'revenue' | 'growth' | 'margin';

export interface StoreRow {
  locationId: string;
  name: string;
  region: string;
  manager: string;
  revenue: number;
  priorRevenue: number | null;
  revenueChangePct: number | null;
  margin: number | null;
  marginChangePts: number | null;
  marginVsTarget: number | null;
  returnRate: number | null;
  discountRate: number | null;
  availability: number | null;
  openIssues: number;
  overdueIssues: number;
  alerts: Array<Pick<Alert, 'id' | 'rule' | 'severity' | 'title'>>;
  attentionScore: number;
  reasons: string[];
}

export function compareStores(ds: Dataset, settings: Settings, range: Range, rankBy: RankBy = 'attention'): StoreRow[] {
  const prior = priorRange(range);
  const cov = priorCoverage(ds, range);
  const alerts = evaluateAlerts(ds, settings, range);
  const rows: StoreRow[] = ds.locations.map((loc) => {
    const cur = computeTotals(ds, range, { locationId: loc.id });
    const pri = cov.covered ? computeTotals(ds, prior, { locationId: loc.id }) : null;
    const avail = computeAvailability(ds, range, { locationId: loc.id });
    const locAlerts = alerts.filter((a) => a.locationId === loc.id);
    const marginMiss = cur.margin !== null && cur.margin < settings.marginTargetPct;
    const score =
      locAlerts.reduce((s, a) => s + (a.severity === 'high' ? 3 : 1.5), 0) + (marginMiss ? 1 : 0);
    const issues = ds.issues.filter((i) => i.locationId === loc.id && isOpen(i));
    return {
      locationId: loc.id,
      name: loc.name,
      region: loc.region,
      manager: loc.manager,
      revenue: cur.revenue,
      priorRevenue: pri?.revenue ?? null,
      revenueChangePct: r1(changePct(cur.revenue, pri?.revenue ?? null)),
      margin: r1(cur.margin),
      marginChangePts: r1(changePts(cur.margin, pri?.margin ?? null)),
      marginVsTarget: cur.margin === null ? null : r1(cur.margin - settings.marginTargetPct),
      returnRate: r1(cur.returnRate),
      discountRate: r1(cur.discountRate),
      availability: r1(avail.pct),
      openIssues: issues.length,
      overdueIssues: issues.filter((i) => isOverdue(i, range.to)).length,
      alerts: locAlerts.map(({ id, rule, severity, title }) => ({ id, rule, severity, title })),
      attentionScore: score,
      reasons: [
        ...locAlerts.map((a) => a.title),
        ...(marginMiss ? [`Gross margin ${f1(cur.margin)}% is below the ${settings.marginTargetPct}% target`] : []),
      ],
    };
  });
  const sorters: Record<RankBy, (a: StoreRow, b: StoreRow) => number> = {
    attention: (a, b) => b.attentionScore - a.attentionScore || (a.revenueChangePct ?? 0) - (b.revenueChangePct ?? 0),
    revenue: (a, b) => b.revenue - a.revenue,
    growth: (a, b) => (b.revenueChangePct ?? -Infinity) - (a.revenueChangePct ?? -Infinity),
    margin: (a, b) => (b.margin ?? -Infinity) - (a.margin ?? -Infinity),
  };
  return rows.sort(sorters[rankBy]);
}

/* ------------------------------------------------------------------ */
/* Metric investigation                                                */
/* ------------------------------------------------------------------ */

export type MetricKey = 'revenue' | 'gross_margin' | 'return_rate';

export interface Driver {
  id: string;
  kind: 'availability' | 'returns' | 'discount' | 'cost' | 'mix' | 'volume' | 'operational';
  headline: string;
  detail: string;
  /** Estimated dollar effect on the metric period (negative hurts). Null when not quantifiable. */
  estimatedImpact: number | null;
  confidence: 'high' | 'medium' | 'low';
  evidence: EvidenceItem[];
  records: Array<Record<string, string | number>>;
}

export interface MetricAnalysis {
  metric: MetricKey;
  scope: { locationId?: string; locationName: string; category?: string };
  period: Range;
  priorPeriod: Range;
  unit: '$' | '%';
  current: number | null;
  prior: number | null;
  change: number | null;
  changeUnit: '%' | 'pts';
  summary: string;
  byCategory: Array<{ category: string; current: number | null; prior: number | null; delta: number | null }>;
  drivers: Driver[];
  relatedIssues: OperationalIssue[];
  caveats: string[];
  assumptions: string[];
}

interface PairStat {
  units: number;
  net: number;
  stockoutDays: number;
  days: number;
}

function pairStats(ds: Dataset, range: Range, scope: Scope): Map<string, PairStat> {
  const out = new Map<string, PairStat>();
  const ok = (loc: string, sku: string) =>
    (!scope.locationId || scope.locationId === loc) &&
    (!scope.category || ds.productBySku.get(sku)?.category === scope.category);
  const get = (k: string) => {
    let v = out.get(k);
    if (!v) out.set(k, (v = { units: 0, net: 0, stockoutDays: 0, days: 0 }));
    return v;
  };
  for (const s of ds.sales) {
    if (s.date < range.from || s.date > range.to || !ok(s.locationId, s.sku)) continue;
    const v = get(`${s.locationId}|${s.sku}`);
    v.units += s.qty;
    v.net += s.net;
  }
  for (const i of ds.inventory) {
    if (i.date < range.from || i.date > range.to || !ok(i.locationId, i.sku)) continue;
    const v = get(`${i.locationId}|${i.sku}`);
    v.days++;
    if (i.onHand <= 0) v.stockoutDays++;
  }
  // Snapshots may be sparse (imported data): scale to days-equivalent over the period.
  const periodDays = diffDays(range.from, range.to) + 1;
  for (const v of out.values()) {
    if (v.days > 0 && v.days !== periodDays) {
      v.stockoutDays = Math.round((v.stockoutDays / v.days) * periodDays);
      v.days = periodDays;
    }
  }
  return out;
}

export function analyzeMetric(
  ds: Dataset,
  settings: Settings,
  opts: { metric: MetricKey; range: Range; scope?: Scope },
): MetricAnalysis {
  const { metric, range } = opts;
  const scope = opts.scope ?? {};
  const prior = priorRange(range);
  const cov = priorCoverage(ds, range);
  const cur = computeTotals(ds, range, scope);
  const pri = computeTotals(ds, prior, scope);
  const locName = scope.locationId ? (ds.locationById.get(scope.locationId)?.name ?? scope.locationId) : 'All stores';
  const days = diffDays(range.from, range.to) + 1;
  const periodLabel = `${range.from} to ${range.to}`;
  const priorLabel = `${prior.from} to ${prior.to}`;
  const drivers: Driver[] = [];

  const value = (t: Totals) => (metric === 'revenue' ? t.revenue : metric === 'gross_margin' ? t.margin : t.returnRate);
  const curV = value(cur);
  const priV = cov.covered ? value(pri) : null;
  const change = metric === 'revenue' ? changePct(curV, priV) : changePts(curV, priV);

  /* Availability */
  if (metric === 'revenue') {
    const curPairs = pairStats(ds, range, scope);
    const priPairs = cov.covered ? pairStats(ds, prior, scope) : new Map<string, PairStat>();
    const rows: Array<Record<string, string | number>> = [];
    let missed = 0;
    let curOutDays = 0;
    let priOutDays = 0;
    for (const [k, c] of curPairs) {
      const p = priPairs.get(k);
      curOutDays += c.stockoutDays;
      priOutDays += p?.stockoutDays ?? 0;
      const extra = c.stockoutDays - (p?.stockoutDays ?? 0);
      if (extra <= 0) continue;
      const baseUnits = p && p.days - p.stockoutDays > 0 ? p.units / (p.days - p.stockoutDays) : c.days - c.stockoutDays > 0 ? c.units / (c.days - c.stockoutDays) : 0;
      const baseUnitNet = p && p.units > 0 ? p.net / p.units : c.units > 0 ? c.net / c.units : 0;
      const est = baseUnits * extra * baseUnitNet;
      if (est <= 0) continue;
      missed += est;
      const [locId, sku] = k.split('|');
      rows.push({
        store: ds.locationById.get(locId)?.name ?? locId,
        sku,
        product: ds.productBySku.get(sku)?.name ?? sku,
        category: ds.productBySku.get(sku)?.category ?? '',
        outOfStockDays: c.stockoutDays,
        priorOutOfStockDays: p?.stockoutDays ?? 0,
        estimatedMissedSales: Math.round(est),
      });
    }
    rows.sort((a, b) => Number(b.estimatedMissedSales) - Number(a.estimatedMissedSales));
    if (missed >= 0.005 * Math.max(1, pri.revenue) && missed >= 300) {
      drivers.push({
        id: 'availability',
        kind: 'availability',
        headline: `Stockouts rose: ${curOutDays} out-of-stock SKU-days vs ${priOutDays} in the prior period`,
        detail: `Items that were out of stock more often than before could have sold an estimated ${money(missed)} based on their in-stock sales rate. This is an estimate, not observed demand.`,
        estimatedImpact: -Math.round(missed),
        confidence: 'medium',
        evidence: [
          { label: 'Out-of-stock SKU-days (current)', value: String(curOutDays), source: `Inventory snapshots, ${periodLabel}` },
          { label: 'Out-of-stock SKU-days (prior)', value: String(priOutDays), source: `Inventory snapshots, ${priorLabel}` },
          { label: 'Estimated missed sales', value: money(missed), source: 'In-stock sales rate x extra stockout days x average net price' },
        ],
        records: rows.slice(0, 8),
      });
    }
  }

  /* Discounting */
  const dDisc = changePts(cur.discountRate, pri.discountRate);
  if ((metric === 'revenue' || metric === 'gross_margin') && cov.covered && dDisc !== null && dDisc >= 1) {
    const extra = (dDisc / 100) * cur.gross;
    const cats = groupBy(ds, range, 'category', scope)
      .map((g) => ({ category: g.key, cur: g.totals.discountRate, pri: g.prior.discountRate }))
      .map((g) => ({ ...g, delta: changePts(g.cur, g.pri) ?? 0 }))
      .sort((a, b) => b.delta - a.delta);
    drivers.push({
      id: 'discount',
      kind: 'discount',
      headline: `Discount depth rose from ${f1(pri.discountRate)}% to ${f1(cur.discountRate)}% of gross sales`,
      detail: `At current gross sales this is about ${money(extra)} of additional markdowns. ${cats[0] ? `${cats[0].category} moved most (${f1(cats[0].pri)}% to ${f1(cats[0].cur)}%).` : ''}`,
      estimatedImpact: -Math.round(extra),
      confidence: 'high',
      evidence: [
        { label: 'Discount rate (current vs prior)', value: `${f1(cur.discountRate)}% vs ${f1(pri.discountRate)}%`, source: 'Sales records' },
        { label: 'Discounts given (current)', value: money(cur.discount), source: `Sales records, ${periodLabel}` },
      ],
      records: cats.slice(0, 4).map((c) => ({ category: c.category, discountRate: r1(c.cur) ?? 0, priorDiscountRate: r1(c.pri) ?? 0 })),
    });
  }

  /* Returns */
  const dRet = changePts(cur.returnRate, pri.returnRate);
  if (cov.covered && dRet !== null && dRet >= 0.75) {
    const extra = (dRet / 100) * cur.netSales;
    const cats = groupBy(ds, range, 'category', scope)
      .map((g) => ({ category: g.key, cur: g.totals.returnRate, pri: g.prior.returnRate, refunds: g.totals.refunds }))
      .map((g) => ({ ...g, delta: changePts(g.cur, g.pri) ?? 0 }))
      .sort((a, b) => b.delta - a.delta);
    const reasons = new Map<string, number>();
    for (const r of ds.returns) {
      if (r.date < range.from || r.date > range.to) continue;
      if (scope.locationId && r.locationId !== scope.locationId) continue;
      if (cats[0] && ds.productBySku.get(r.sku)?.category !== cats[0].category) continue;
      reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + r.qty);
    }
    const topReason = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0];
    drivers.push({
      id: 'returns',
      kind: 'returns',
      headline: `Returns rose from ${f1(pri.returnRate)}% to ${f1(cur.returnRate)}% of net sales`,
      detail: `Extra refunds are about ${money(extra)}. ${cats[0] ? `${cats[0].category} moved most (${f1(cats[0].pri)}% to ${f1(cats[0].cur)}%)` : ''}${topReason ? `; the most common reason there is "${topReason[0]}" (${topReason[1]} units).` : '.'}`,
      estimatedImpact: -Math.round(extra),
      confidence: 'high',
      evidence: [
        { label: 'Refunds (current vs prior)', value: `${money(cur.refunds)} vs ${money(pri.refunds)}`, source: 'Return records' },
        ...(topReason ? [{ label: `Top return reason in ${cats[0]?.category}`, value: `${topReason[0]} (${topReason[1]} units)`, source: `Return records, ${periodLabel}` }] : []),
      ],
      records: cats.slice(0, 4).map((c) => ({ category: c.category, returnRate: r1(c.cur) ?? 0, priorReturnRate: r1(c.pri) ?? 0 })),
    });
  }

  /* Unit cost */
  if (metric === 'gross_margin' && cov.covered) {
    const costByCat = new Map<string, { cur: number; pri: number; curUnits: number; priUnits: number; impact: number }>();
    const perSku = (r: Range) => {
      const m = new Map<string, { qty: number; cogs: number }>();
      for (const s of ds.sales) {
        if (s.date < r.from || s.date > r.to) continue;
        if (scope.locationId && s.locationId !== scope.locationId) continue;
        const v = m.get(s.sku) ?? { qty: 0, cogs: 0 };
        v.qty += s.qty;
        v.cogs += s.cogs;
        m.set(s.sku, v);
      }
      return m;
    };
    const a = perSku(range);
    const b = perSku(prior);
    let total = 0;
    for (const [sku, c] of a) {
      const p = b.get(sku);
      if (!p || p.qty === 0 || c.qty === 0) continue;
      const uc = c.cogs / c.qty;
      const up = p.cogs / p.qty;
      if (uc / up - 1 < 0.02) continue;
      const impact = (uc - up) * c.qty;
      total += impact;
      const cat = ds.productBySku.get(sku)?.category ?? 'Other';
      const e = costByCat.get(cat) ?? { cur: 0, pri: 0, curUnits: 0, priUnits: 0, impact: 0 };
      e.cur += c.cogs;
      e.curUnits += c.qty;
      e.pri += p.cogs;
      e.priUnits += p.qty;
      e.impact += impact;
      costByCat.set(cat, e);
    }
    if (total >= 0.005 * Math.max(1, cur.revenue)) {
      const rows = [...costByCat.entries()].map(([category, e]) => ({
        category,
        unitCost: Math.round((e.cur / e.curUnits) * 100) / 100,
        priorUnitCost: Math.round((e.pri / e.priUnits) * 100) / 100,
        costIncrease: Math.round(e.impact),
      }));
      drivers.push({
        id: 'cost',
        kind: 'cost',
        headline: `Unit costs rose on ${rows.map((r) => r.category).join(', ')}`,
        detail: `Higher cost per unit on products whose cost rose 2% or more added about ${money(total)} to cost of goods sold at current volumes.`,
        estimatedImpact: -Math.round(total),
        confidence: 'high',
        evidence: [{ label: 'Added cost of goods', value: money(total), source: `Sales cost records, ${periodLabel} vs ${priorLabel}` }],
        records: rows,
      });
    }
  }

  /* Mix and rate decomposition of margin */
  const byCat = groupBy(ds, range, 'category', scope);
  if (metric === 'gross_margin' && cov.covered && cur.revenue > 0 && pri.revenue > 0) {
    let mix = 0;
    const priorTotalMargin = (pri.grossProfit / pri.revenue) * 100;
    for (const g of byCat) {
      const s1 = g.totals.revenue / cur.revenue;
      const s0 = g.prior.revenue / pri.revenue;
      const m0 = g.prior.margin ?? priorTotalMargin;
      mix += (s1 - s0) * m0;
    }
    if (Math.abs(mix) >= 0.3) {
      const shifts = byCat
        .map((g) => ({ category: g.key, share: (g.totals.revenue / cur.revenue) * 100, priorShare: (g.prior.revenue / pri.revenue) * 100 }))
        .map((g) => ({ ...g, delta: g.share - g.priorShare }))
        .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
      drivers.push({
        id: 'mix',
        kind: 'mix',
        headline: `Product mix ${mix < 0 ? 'lowered' : 'raised'} gross margin by ${Math.abs(mix).toFixed(1)} pts`,
        detail: `Revenue shifted between categories with different margins. The biggest share change was ${shifts[0]?.category} (${f1(shifts[0]?.priorShare ?? null)}% to ${f1(shifts[0]?.share ?? null)}% of revenue).`,
        estimatedImpact: Math.round((mix / 100) * cur.revenue),
        confidence: 'medium',
        evidence: [{ label: 'Mix effect', value: `${mix.toFixed(1)} pts`, source: 'Category revenue shares weighted by prior-period category margin' }],
        records: shifts.slice(0, 4).map((s) => ({ category: s.category, revenueShare: r1(s.share) ?? 0, priorRevenueShare: r1(s.priorShare) ?? 0 })),
      });
    }
  }

  /* Volume and price (revenue) */
  if (metric === 'revenue' && cov.covered && pri.units > 0 && cur.units > 0) {
    const du = changePct(cur.units, pri.units);
    const price = changePct(cur.netSales / cur.units, pri.netSales / pri.units);
    if (du !== null && Math.abs(du) >= 3) {
      drivers.push({
        id: 'volume',
        kind: 'volume',
        headline: `Units sold ${du < 0 ? 'fell' : 'rose'} ${f1(Math.abs(du))}% while average net price per unit changed ${f1(price)}%`,
        detail: `Units: ${pri.units.toLocaleString('en-US')} to ${cur.units.toLocaleString('en-US')}.`,
        estimatedImpact: null,
        confidence: 'high',
        evidence: [{ label: 'Units sold (current vs prior)', value: `${cur.units} vs ${pri.units}`, source: 'Sales records' }],
        records: [],
      });
    }
  }

  /* Operational context */
  const related = ds.issues
    .filter((i) => isOpen(i) && (!scope.locationId || i.locationId === scope.locationId))
    .sort((a, b) => Number(isOverdue(b, range.to)) - Number(isOverdue(a, range.to)) || (a.priority === 'High' ? -1 : 1));
  if (related.length > 0) {
    const top = related.slice(0, 5);
    drivers.push({
      id: 'operational',
      kind: 'operational',
      headline: `${related.length} open operational issue${related.length > 1 ? 's' : ''}${scope.locationId ? ` at ${locName}` : ''}, ${related.filter((i) => isOverdue(i, range.to)).length} overdue`,
      detail: 'These issues overlap with the period. Review whether they plausibly explain the metric movement; the data does not prove it.',
      estimatedImpact: null,
      confidence: 'low',
      evidence: top.map((i) => ({
        label: `${i.key}: ${i.summary}`,
        value: `${i.priority}, ${i.status}, due ${i.dueDate}${isOverdue(i, range.to) ? ' (overdue)' : ''}`,
        source: i.source === 'jira' ? 'Jira' : 'Sample operational issues',
      })),
      records: top.map((i) => ({ key: i.key, category: i.category, owner: i.owner })),
    });
  }

  drivers.sort((a, b) => {
    if (a.estimatedImpact === null && b.estimatedImpact === null) return 0;
    if (a.estimatedImpact === null) return 1;
    if (b.estimatedImpact === null) return -1;
    return Math.abs(b.estimatedImpact) - Math.abs(a.estimatedImpact);
  });

  const catRows = byCat.map((g) => {
    const c = metric === 'revenue' ? g.totals.revenue : metric === 'gross_margin' ? g.totals.margin : g.totals.returnRate;
    const p = metric === 'revenue' ? g.prior.revenue : metric === 'gross_margin' ? g.prior.margin : g.prior.returnRate;
    return { category: g.key, current: r1(c), prior: cov.covered ? r1(p) : null, delta: cov.covered && c !== null && p !== null ? r1(c - p) : null };
  });
  catRows.sort((a, b) => (metric === 'return_rate' ? (b.delta ?? 0) - (a.delta ?? 0) : (a.delta ?? 0) - (b.delta ?? 0)));

  const label = metric === 'revenue' ? 'Revenue' : metric === 'gross_margin' ? 'Gross margin' : 'Return rate';
  const fmtV = (v: number | null) => (v === null ? 'n/a' : metric === 'revenue' ? money(v) : `${v.toFixed(1)}%`);
  const chg = change === null ? 'no comparison available' : metric === 'revenue' ? `${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(1)}%` : `${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(1)} pts`;
  const worst = catRows.find((c) => c.delta !== null);
  const summary = `${label} for ${locName} was ${fmtV(curV)} in ${periodLabel}, ${chg} versus ${fmtV(priV)} in ${priorLabel}.${
    worst && worst.delta !== null ? ` Biggest ${metric === 'return_rate' ? 'rise' : 'decline'} by category: ${worst.category} (${metric === 'revenue' ? money(worst.delta) : `${worst.delta > 0 ? '+' : ''}${worst.delta} pts`}).` : ''
  }`;

  const caveats: string[] = [
    'Drivers are associated factors ranked by estimated dollar effect. They are not proof of cause.',
    ds.source === 'sample'
      ? 'Data source is the built-in sample retailer, not live POS or inventory data.'
      : 'Data comes from the files or connector you imported. Check the data-quality notes below.',
    ...ds.quality,
  ];
  if (!cov.covered) {
    caveats.push(
      `The prior comparison period is only ${cov.coveredDays} of ${cov.totalDays} days covered by data, so changes are not shown. Choose a shorter period.`,
    );
  }
  if (days < 7) caveats.push('Periods shorter than 7 days are noisy because of weekday effects.');

  return {
    metric,
    scope: { locationId: scope.locationId, locationName: locName, category: scope.category },
    period: range,
    priorPeriod: prior,
    unit: metric === 'revenue' ? '$' : '%',
    current: curV === null ? null : Math.round(curV * 100) / 100,
    prior: priV === null ? null : Math.round(priV * 100) / 100,
    change: r1(change),
    changeUnit: metric === 'revenue' ? '%' : 'pts',
    summary,
    byCategory: catRows,
    drivers,
    relatedIssues: related.slice(0, 10),
    caveats,
    assumptions: [
      'Revenue = net sales (after discounts) minus refunds.',
      'Gross margin = (revenue minus cost of goods) / revenue; returned units are assumed restocked.',
      'Prior period = the same number of days immediately before the selected period.',
    ],
  };
}
