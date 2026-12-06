import { addDays, diffDays } from './dates';
import { analyzeInventory } from './inventory';
import {
  changePct,
  changePts,
  computeAvailability,
  computeTotals,
  isOverdue,
  isOpen,
  priorRange,
} from './metrics';
import type { Dataset, EvidenceItem, Range, Settings } from './types';

export type AlertRule =
  | 'revenue_drop'
  | 'margin_drop'
  | 'high_returns'
  | 'deep_discounting'
  | 'low_availability'
  | 'overdue_issues';

export interface Alert {
  /** Period-specific id, unique per evaluation. */
  id: string;
  /** Stable condition key (rule + store). Acknowledgements and notifications use this, so they survive a sliding window. */
  key: string;
  rule: AlertRule;
  severity: 'high' | 'medium';
  locationId: string;
  locationName: string;
  metric: string;
  observed: number;
  threshold: number;
  unit: '%' | 'pts' | 'count';
  period: Range;
  title: string;
  message: string;
  evidence: EvidenceItem[];
}

export function defaultAlertRange(ds: Dataset, settings: Settings): Range {
  const from = addDays(ds.endDate, -(settings.alertWindowDays - 1));
  return { from: from < ds.startDate ? ds.startDate : from, to: ds.endDate };
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const fmt = (n: number | null, d = 1) => (n === null ? 'n/a' : n.toFixed(d));

export function evaluateAlerts(ds: Dataset, settings: Settings, range?: Range): Alert[] {
  const period = range ?? defaultAlertRange(ds, settings);
  const prior = priorRange(period);
  const priorCovered = prior.from >= ds.startDate;
  const alerts: Alert[] = [];
  const src = `Sales and returns records, ${period.from} to ${period.to}`;

  for (const loc of ds.locations) {
    const cur = computeTotals(ds, period, { locationId: loc.id });
    const pri = computeTotals(ds, prior, { locationId: loc.id });
    const base = { locationId: loc.id, locationName: loc.name, period };
    const id = (rule: AlertRule) => `${rule}:${loc.id}:${period.from}_${period.to}`;
    const key = (rule: AlertRule) => `${rule}:${loc.id}`;
    const sev = (observed: number, threshold: number): 'high' | 'medium' =>
      Math.abs(observed) >= Math.abs(threshold) * 2 ? 'high' : 'medium';

    const revChange = priorCovered ? changePct(cur.revenue, pri.revenue) : null;
    if (revChange !== null && revChange <= -settings.revenueDropAlertPct) {
      alerts.push({
        ...base,
        id: id('revenue_drop'),
        key: key('revenue_drop'),
        rule: 'revenue_drop',
        severity: sev(revChange, settings.revenueDropAlertPct),
        metric: 'Revenue change vs prior period',
        observed: round(revChange),
        threshold: -settings.revenueDropAlertPct,
        unit: '%',
        title: `${loc.name}: revenue down ${fmt(-revChange)}%`,
        message: `Revenue was ${money(cur.revenue)} versus ${money(pri.revenue)} in the prior ${diffDays(prior.from, prior.to) + 1} days.`,
        evidence: [
          { label: 'Revenue (current)', value: money(cur.revenue), source: src },
          { label: 'Revenue (prior period)', value: money(pri.revenue), source: `Sales and returns records, ${prior.from} to ${prior.to}` },
        ],
      });
    }

    const marginDelta = priorCovered ? changePts(cur.margin, pri.margin) : null;
    if (marginDelta !== null && marginDelta <= -settings.marginDropAlertPts) {
      alerts.push({
        ...base,
        id: id('margin_drop'),
        key: key('margin_drop'),
        rule: 'margin_drop',
        severity: sev(marginDelta, settings.marginDropAlertPts),
        metric: 'Gross margin change (points)',
        observed: round(marginDelta),
        threshold: -settings.marginDropAlertPts,
        unit: 'pts',
        title: `${loc.name}: gross margin down ${fmt(-marginDelta)} pts`,
        message: `Gross margin was ${fmt(cur.margin)}% versus ${fmt(pri.margin)}% in the prior period.`,
        evidence: [
          { label: 'Gross margin (current)', value: `${fmt(cur.margin)}%`, source: src },
          { label: 'Gross margin (prior)', value: `${fmt(pri.margin)}%`, source: 'Prior-period sales records' },
          { label: 'Discount rate (current vs prior)', value: `${fmt(cur.discountRate)}% vs ${fmt(pri.discountRate)}%`, source: src },
        ],
      });
    }

    if (cur.returnRate !== null && cur.returnRate >= settings.returnRateAlertPct) {
      alerts.push({
        ...base,
        id: id('high_returns'),
        key: key('high_returns'),
        rule: 'high_returns',
        severity: sev(cur.returnRate, settings.returnRateAlertPct),
        metric: 'Returns as % of net sales',
        observed: round(cur.returnRate),
        threshold: settings.returnRateAlertPct,
        unit: '%',
        title: `${loc.name}: returns at ${fmt(cur.returnRate)}% of sales`,
        message: `Refunds were ${money(cur.refunds)} on ${money(cur.netSales)} of net sales (prior period ${fmt(pri.returnRate)}%).`,
        evidence: [
          { label: 'Refunds', value: money(cur.refunds), source: src },
          { label: 'Return rate (prior period)', value: `${fmt(pri.returnRate)}%`, source: 'Prior-period returns records' },
        ],
      });
    }

    if (cur.discountRate !== null && cur.discountRate >= settings.discountDepthAlertPct) {
      alerts.push({
        ...base,
        id: id('deep_discounting'),
        key: key('deep_discounting'),
        rule: 'deep_discounting',
        severity: sev(cur.discountRate, settings.discountDepthAlertPct),
        metric: 'Discount as % of gross sales',
        observed: round(cur.discountRate),
        threshold: settings.discountDepthAlertPct,
        unit: '%',
        title: `${loc.name}: discounting at ${fmt(cur.discountRate)}% of gross sales`,
        message: `Discounts totalled ${money(cur.discount)} (prior period ${fmt(pri.discountRate)}%).`,
        evidence: [
          { label: 'Discounts given', value: money(cur.discount), source: src },
          { label: 'Discount rate (prior period)', value: `${fmt(pri.discountRate)}%`, source: 'Prior-period sales records' },
        ],
      });
    }

    const avail = computeAvailability(ds, period, { locationId: loc.id });
    if (avail.pct !== null && avail.pct < settings.availabilityTargetPct) {
      const inv = analyzeInventory(ds, settings, { locationId: loc.id }, period.to);
      alerts.push({
        ...base,
        id: id('low_availability'),
        key: key('low_availability'),
        rule: 'low_availability',
        severity: avail.pct < settings.availabilityTargetPct - 5 ? 'high' : 'medium',
        metric: 'In-stock availability',
        observed: round(avail.pct),
        threshold: settings.availabilityTargetPct,
        unit: '%',
        title: `${loc.name}: availability ${fmt(avail.pct)}% (target ${settings.availabilityTargetPct}%)`,
        message: `${avail.stockoutDays} SKU-days were out of stock; ${inv.summary.counts.stockout} SKUs are out of stock now.`,
        evidence: [
          { label: 'Out-of-stock SKU-days', value: `${avail.stockoutDays} of ${avail.totalDays}`, source: `Inventory snapshots, ${period.from} to ${period.to}` },
          { label: 'SKUs out of stock on last day', value: String(inv.summary.counts.stockout), source: `Inventory snapshot ${period.to}` },
        ],
      });
    }

    const overdueHigh = ds.issues.filter(
      (i) => i.locationId === loc.id && isOpen(i) && i.priority === 'High' && isOverdue(i, period.to),
    );
    if (overdueHigh.length > 0) {
      alerts.push({
        ...base,
        id: id('overdue_issues'),
        key: key('overdue_issues'),
        rule: 'overdue_issues',
        severity: 'high',
        metric: 'Overdue high-priority issues',
        observed: overdueHigh.length,
        threshold: 1,
        unit: 'count',
        title: `${loc.name}: ${overdueHigh.length} overdue high-priority issue${overdueHigh.length > 1 ? 's' : ''}`,
        message: overdueHigh.map((i) => `${i.key} ${i.summary}`).join('; '),
        evidence: overdueHigh.map((i) => ({
          label: `${i.key} (due ${i.dueDate})`,
          value: `${i.status}, owner ${i.owner}`,
          source: i.source === 'jira' ? 'Jira' : 'Sample operational issues',
        })),
      });
    }
  }

  const weight = { high: 0, medium: 1 } as const;
  alerts.sort((a, b) => weight[a.severity] - weight[b.severity] || a.locationName.localeCompare(b.locationName));
  return alerts;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
