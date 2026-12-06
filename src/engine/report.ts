import { analyzeMetric, compareStores, getBusinessOverview, type StoreRow } from './analysis';
import { evaluateAlerts, type Alert } from './alerts';
import { addDays } from './dates';
import { forecastTargets, type ForecastRow } from './forecast';
import { analyzeInventory, type InventoryItem } from './inventory';
import { isOpen, isOverdue } from './metrics';
import type { Dataset, OperationalIssue, Range, Settings } from './types';

export type ReportType = 'weekly' | 'monthly';

export interface Report {
  type: ReportType;
  title: string;
  generatedAt: string;
  period: Range;
  scope: { locationId?: string; name: string };
  dataSource: string;
  kpis: ReturnType<typeof getBusinessOverview>['kpis'];
  issues: ReturnType<typeof getBusinessOverview>['issues'];
  inventorySummary: { valueAtRisk: number; flagged: number; stockout: number; low: number; overstock: number };
  stores: StoreRow[];
  alerts: Alert[];
  findings: Array<{ store: string; summary: string; drivers: Array<{ headline: string; estimatedImpact: number | null }> }>;
  replenish: InventoryItem[];
  overdueIssues: OperationalIssue[];
  forecast: ForecastRow[];
  caveats: string[];
}

export function reportRange(ds: Dataset, type: ReportType): Range {
  const days = type === 'weekly' ? 7 : 28;
  const from = addDays(ds.endDate, -(days - 1));
  return { from: from < ds.startDate ? ds.startDate : from, to: ds.endDate };
}

export function buildReport(ds: Dataset, settings: Settings, opts: { type: ReportType; locationId?: string }): Report {
  const range = reportRange(ds, opts.type);
  const scope = opts.locationId ? { locationId: opts.locationId } : {};
  const loc = opts.locationId ? ds.locationById.get(opts.locationId) : undefined;
  if (opts.locationId && !loc) throw new Error(`Unknown location "${opts.locationId}".`);
  const name = loc?.name ?? 'All stores';

  const ov = getBusinessOverview(ds, settings, range, scope);
  const stores = compareStores(ds, settings, range, 'attention').filter((s) => !opts.locationId || s.locationId === opts.locationId);
  const alerts = evaluateAlerts(ds, settings, range).filter((a) => !opts.locationId || a.locationId === opts.locationId);
  const inv = analyzeInventory(ds, settings, scope, range.to);
  const attention = stores.filter((s) => s.attentionScore > 0).slice(0, 2);

  const findings = attention.map((s) => {
    const a = analyzeMetric(ds, settings, { metric: 'revenue', range, scope: { locationId: s.locationId } });
    return {
      store: s.name,
      summary: a.summary,
      drivers: a.drivers.filter((d) => d.kind !== 'operational').slice(0, 3).map((d) => ({ headline: d.headline, estimatedImpact: d.estimatedImpact })),
    };
  });

  const caveats = [
    'Drivers are associated factors with estimated effects, not proven causes.',
    ds.source === 'sample' ? 'Figures come from the built-in sample retailer and are fictional.' : 'Figures come from imported data. See the data-quality notes.',
    ...ds.quality,
  ];

  return {
    type: opts.type,
    title: `${opts.type === 'weekly' ? 'Weekly' : 'Monthly (28-day)'} operations report: ${name}`,
    generatedAt: new Date().toISOString(),
    period: range,
    scope: { locationId: opts.locationId, name },
    dataSource: ds.source === 'sample' ? 'Built-in sample retailer' : 'Imported data',
    kpis: ov.kpis,
    issues: ov.issues,
    inventorySummary: { valueAtRisk: inv.summary.valueAtRisk, flagged: inv.summary.flagged, stockout: inv.summary.counts.stockout, low: inv.summary.counts.low, overstock: inv.summary.counts.overstock },
    stores: stores.slice(0, 6),
    alerts: alerts.slice(0, 10),
    findings,
    replenish: inv.items.filter((i) => i.status === 'stockout' || i.status === 'low').slice(0, 5),
    overdueIssues: ds.issues.filter((i) => isOpen(i) && isOverdue(i, range.to) && (!opts.locationId || i.locationId === opts.locationId)).slice(0, 8),
    forecast: forecastTargets(ds, settings, scope).rows,
    caveats,
  };
}

const money = (n: number | null) => (n === null ? 'n/a' : `$${Math.round(n).toLocaleString('en-US')}`);
const pct = (n: number | null, d = 1) => (n === null ? 'n/a' : `${n.toFixed(d)}%`);
const chg = (n: number | null, unit: string) => (n === null ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}${unit}`);

/** Plain-text/Markdown rendering for copying into Confluence, email or chat. */
export function reportToMarkdown(r: Report): string {
  const k = r.kpis;
  const L: string[] = [];
  L.push(`# ${r.title}`, '', `Period: ${r.period.from} to ${r.period.to}. Source: ${r.dataSource}. Generated ${r.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`, '');
  L.push('## Key figures', '');
  L.push(`- Revenue: ${money(k.revenue.value)} (${chg(k.revenue.changePct, '%')} vs prior period)`);
  L.push(`- Gross margin: ${pct(k.grossMargin.value)} (${chg(k.grossMargin.changePts, ' pts')})`);
  L.push(`- Return rate: ${pct(k.returnRate.value)}; discount depth: ${pct(k.discountRate.value)}; availability: ${pct(k.availability.value)}`);
  L.push(`- Inventory at risk: ${money(r.inventorySummary.valueAtRisk)} (${r.inventorySummary.stockout} out of stock, ${r.inventorySummary.low} low, ${r.inventorySummary.overstock} overstock)`);
  L.push(`- Open issues: ${r.issues.open} (${r.issues.high} high priority, ${r.issues.overdue} overdue)`, '');
  if (r.stores.length > 1) {
    L.push('## Stores', '', '| Store | Revenue | vs prior | Margin | Returns | Availability | Flags |', '| --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const s of r.stores) L.push(`| ${s.name} | ${money(s.revenue)} | ${chg(s.revenueChangePct, '%')} | ${pct(s.margin)} | ${pct(s.returnRate)} | ${pct(s.availability)} | ${s.reasons.join('; ') || 'none'} |`);
    L.push('');
  }
  if (r.findings.length) {
    L.push('## What changed and why', '');
    for (const f of r.findings) {
      L.push(`**${f.store}.** ${f.summary}`);
      for (const d of f.drivers) L.push(`- ${d.headline}${d.estimatedImpact !== null ? ` (about ${money(d.estimatedImpact)})` : ''}`);
      L.push('');
    }
  }
  if (r.alerts.length) {
    L.push('## Alerts', '');
    for (const a of r.alerts) L.push(`- [${a.severity}] ${a.title}`);
    L.push('');
  }
  if (r.replenish.length) {
    L.push('## Replenish first', '');
    for (const i of r.replenish) L.push(`- ${i.name} (${i.sku}) at ${i.locationName}: ${i.onHand} on hand, order about ${i.recommendedQty}`);
    L.push('');
  }
  if (r.overdueIssues.length) {
    L.push('## Overdue issues', '');
    for (const i of r.overdueIssues) L.push(`- ${i.key}: ${i.summary} (due ${i.dueDate}, ${i.owner})`);
    L.push('');
  }
  const withForecast = r.forecast.filter((f) => f.projections.length > 0).slice(0, 6);
  if (withForecast.length) {
    L.push('## Outlook (estimate)', '');
    for (const f of withForecast) {
      const avg = f.projections.reduce((s, p) => s + p.point, 0) / f.projections.length;
      L.push(`- ${f.name}: about ${money(avg)} per week over the next ${f.projections.length} weeks${f.target !== null ? `, target ${money(f.target)} (${f.status.replace('_', ' ')})` : ''}`);
    }
    L.push('');
  }
  L.push('## Caveats', '', ...r.caveats.map((c) => `- ${c}`), '');
  return L.join('\n');
}
