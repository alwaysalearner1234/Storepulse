import { addDays } from './dates';
import { computeTotals } from './metrics';
import type { Dataset, Scope, Settings } from './types';

/*
 * Simple, transparent forecast: ordinary least-squares line through recent weekly
 * revenue, projected 4 weeks ahead with an 80% prediction interval. It is a trend
 * extrapolation, not a model of promotions, seasonality or stock recovery, and is
 * always presented as an estimate with its assumptions.
 */

export const HORIZON_WEEKS = 4;
const MAX_HISTORY_WEEKS = 8;
const MIN_HISTORY_WEEKS = 5;
const Z80 = 1.2816;

export type ForecastStatus = 'likely_miss' | 'at_risk' | 'on_track' | 'no_target' | 'insufficient_data';

export interface ForecastRow {
  locationId: string;
  name: string;
  manager: string;
  history: Array<{ weekStart: string; revenue: number }>;
  projections: Array<{ weekStart: string; point: number; low: number; high: number }>;
  /** Weekly revenue target configured for this store, or null. */
  target: number | null;
  /** Estimated chance (0 to 1) that a projected week falls short of the target, averaged over the horizon. */
  missChance: number | null;
  status: ForecastStatus;
  /** Fitted change in weekly revenue per week. */
  trendPerWeek: number | null;
  note: string;
}

export interface Forecast {
  asOf: string;
  horizonWeeks: number;
  interval: string;
  rows: ForecastRow[];
  assumptions: string[];
}

/** Standard normal CDF (Abramowitz and Stegun 7.1.26). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

const round0 = (n: number) => Math.round(n);

export function forecastTargets(ds: Dataset, settings: Settings, scope: Scope = {}): Forecast {
  const rows: ForecastRow[] = [];
  const locations = ds.locations.filter((l) => !scope.locationId || l.id === scope.locationId);

  for (const loc of locations) {
    // Whole weeks ending on the last day of data, oldest first.
    const history: Array<{ weekStart: string; revenue: number }> = [];
    for (let w = MAX_HISTORY_WEEKS - 1; w >= 0; w--) {
      const to = addDays(ds.endDate, -7 * w);
      const from = addDays(to, -6);
      if (from < ds.startDate) continue;
      history.push({ weekStart: from, revenue: computeTotals(ds, { from, to }, { locationId: loc.id }).revenue });
    }
    const target = settings.weeklyRevenueTargets[loc.id] ?? null;
    const base = { locationId: loc.id, name: loc.name, manager: loc.manager, history, target };

    if (history.length < MIN_HISTORY_WEEKS) {
      rows.push({ ...base, projections: [], missChance: null, status: 'insufficient_data', trendPerWeek: null, note: `Needs at least ${MIN_HISTORY_WEEKS} weeks of history; ${history.length} available.` });
      continue;
    }

    const n = history.length;
    const ys = history.map((h) => h.revenue);
    const xbar = (n - 1) / 2;
    const ybar = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      sxx += (i - xbar) ** 2;
      sxy += (i - xbar) * (ys[i] - ybar);
    }
    const slope = sxx > 0 ? sxy / sxx : 0;
    const intercept = ybar - slope * xbar;
    let sse = 0;
    for (let i = 0; i < n; i++) sse += (ys[i] - (intercept + slope * i)) ** 2;
    const s = Math.sqrt(sse / (n - 2));

    const lastStart = history[n - 1].weekStart;
    const projections: ForecastRow['projections'] = [];
    const chances: number[] = [];
    for (let k = 1; k <= HORIZON_WEEKS; k++) {
      const x = n - 1 + k;
      const point = Math.max(0, intercept + slope * x);
      const se = s * Math.sqrt(1 + 1 / n + (x - xbar) ** 2 / sxx);
      projections.push({ weekStart: addDays(lastStart, 7 * k), point: round0(point), low: round0(Math.max(0, point - Z80 * se)), high: round0(point + Z80 * se) });
      if (target !== null) chances.push(se > 0 ? normalCdf((target - point) / se) : point < target ? 1 : 0);
    }
    const missChance = target !== null ? chances.reduce((a, b) => a + b, 0) / chances.length : null;
    const status: ForecastStatus = missChance === null ? 'no_target' : missChance >= 0.6 ? 'likely_miss' : missChance >= 0.35 ? 'at_risk' : 'on_track';
    const noisy = ybar > 0 && s / ybar > 0.15;
    rows.push({
      ...base,
      projections,
      missChance: missChance === null ? null : Math.round(missChance * 100) / 100,
      status,
      trendPerWeek: round0(slope),
      note: noisy ? 'Weekly revenue is volatile, so the range is wide.' : '',
    });
  }

  const order: Record<ForecastStatus, number> = { likely_miss: 0, at_risk: 1, on_track: 2, no_target: 3, insufficient_data: 4 };
  rows.sort((a, b) => order[a.status] - order[b.status] || (b.missChance ?? 0) - (a.missChance ?? 0));

  return {
    asOf: ds.endDate,
    horizonWeeks: HORIZON_WEEKS,
    interval: '80% prediction interval',
    rows,
    assumptions: [
      `A straight-line trend is fitted to the last ${MAX_HISTORY_WEEKS} weeks of revenue and projected ${HORIZON_WEEKS} weeks ahead.`,
      'Seasonality, promotions, holidays, price changes and stock recovery are not modelled, and no upcoming events are available to the model.',
      'The range shows where about 80% of outcomes would fall if the recent pattern and its variability continue. Actual results can fall outside it.',
      'The chance of missing a target is a rough estimate from a short history and should be read as a band (likely, at risk, on track), not a precise probability.',
      'Targets are the weekly revenue targets set in Settings. Stores without a target show a forecast only.',
    ],
  };
}

/** Average weekly revenue over the last full weeks of data, used to prefill target fields. */
export function suggestWeeklyTargets(ds: Dataset): Record<string, number> {
  const out: Record<string, number> = {};
  for (const loc of ds.locations) {
    const weeks: number[] = [];
    for (let w = 0; w < MAX_HISTORY_WEEKS; w++) {
      const to = addDays(ds.endDate, -7 * w);
      const from = addDays(to, -6);
      if (from < ds.startDate) break;
      weeks.push(computeTotals(ds, { from, to }, { locationId: loc.id }).revenue);
    }
    if (weeks.length > 0) out[loc.id] = round0(weeks.reduce((a, b) => a + b, 0) / weeks.length);
  }
  return out;
}
