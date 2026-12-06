import {
  analyzeMetric,
  compareStores,
  getBusinessOverview,
  type MetricKey,
  type RankBy,
} from '../engine/analysis';
import { evaluateAlerts } from '../engine/alerts';
import { addDays, diffDays, isIsoDate } from '../engine/dates';
import { analyzeInventory } from '../engine/inventory';
import { groupBy, isOpen, isOverdue } from '../engine/metrics';
import { generateActionPlan } from '../engine/plan';
import { getSampleDataset } from '../engine/sampleData';
import type { Dataset, Range, Scope, Settings } from '../engine/types';
import { loadImportedDataset } from './dataStore';
import { createIssue, withLiveIssues } from './jira';
import { appendTaskLog, loadAlertStatuses, loadSettings } from './storage';

/** Validation error that is safe to show to the user. */
export class InputError extends Error {}

export interface Context {
  ds: Dataset;
  settings: Settings;
  /** Set when the requested data mode could not be used and the sample is shown instead. */
  warning?: string;
  origins?: string[];
}

/** live: false skips Jira lookups, for scheduled runs that have no user. */
export async function loadContext(opts: { live?: boolean } = {}): Promise<Context> {
  const settings = await loadSettings();
  let base = getSampleDataset();
  let warning: string | undefined;
  let origins: string[] | undefined;
  if (settings.dataMode === 'imported') {
    try {
      const imported = await loadImportedDataset();
      if (imported) {
        base = imported.ds;
        origins = imported.origins;
      } else {
        warning = 'Imported data is selected but no sales have been imported yet. Showing the sample retailer.';
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : 'unknown error';
      warning = `Imported data could not be used (${reason}). Showing the sample retailer.`;
    }
  }
  const ds = opts.live === false ? base : await withLiveIssues(base);
  return { ds, settings, warning, origins };
}

export interface RawFilters {
  from?: unknown;
  to?: unknown;
  locationId?: unknown;
  category?: unknown;
}

const MAX_SPAN_DAYS = 366;

/** Validate user- or LLM-supplied filters. Defaults to the last 28 days of data. */
export function parseFilters(ds: Dataset, raw: RawFilters = {}): { range: Range; scope: Scope } {
  const blank = (v: unknown) => v === undefined || v === null || v === '' || v === 'all';
  let to = ds.endDate;
  let from = addDays(ds.endDate, -27);
  if (!blank(raw.to)) {
    if (!isIsoDate(raw.to)) throw new InputError('"to" must be a date in YYYY-MM-DD format.');
    to = raw.to;
  }
  if (!blank(raw.from)) {
    if (!isIsoDate(raw.from)) throw new InputError('"from" must be a date in YYYY-MM-DD format.');
    from = raw.from;
  } else if (!blank(raw.to)) {
    from = addDays(to, -27);
  }
  if (to > ds.endDate) to = ds.endDate;
  if (from < ds.startDate) from = ds.startDate;
  if (from > to) throw new InputError(`No data in that range. Data covers ${ds.startDate} to ${ds.endDate}.`);
  if (diffDays(from, to) + 1 > MAX_SPAN_DAYS) throw new InputError(`Choose a range of at most ${MAX_SPAN_DAYS} days.`);

  const scope: Scope = {};
  if (!blank(raw.locationId)) {
    const id = resolveLocation(ds, String(raw.locationId));
    if (!id) throw new InputError(`Unknown store "${String(raw.locationId)}". Known stores: ${ds.locations.map((l) => l.name).join(', ')}.`);
    scope.locationId = id;
  }
  if (!blank(raw.category)) {
    const wanted = String(raw.category).trim().toLowerCase();
    const cat = [...new Set(ds.products.map((p) => p.category))].find((c) => c.toLowerCase() === wanted);
    if (!cat) throw new InputError(`Unknown category "${String(raw.category)}".`);
    scope.category = cat;
  }
  return { range: { from, to }, scope };
}

/** Accepts an id ("birmingham") or a display name ("Birmingham"), case-insensitively. */
export function resolveLocation(ds: Dataset, value: string): string | null {
  const v = value.trim().toLowerCase();
  const loc = ds.locations.find((l) => l.id === v || l.name.toLowerCase() === v);
  return loc ? loc.id : null;
}

export function bootstrap(ctx: Context) {
  const { ds, settings } = ctx;
  return {
    settings,
    dataRange: { from: ds.startDate, to: ds.endDate },
    defaultRange: parseFilters(ds).range,
    locations: ds.locations,
    categories: [...new Set(ds.products.map((p) => p.category))],
    dataSource: {
      type: ds.source,
      note: ds.source === 'sample' ? 'Built-in sample retailer. Figures are fictional.' : `Imported data: ${(ctx.origins ?? []).join(', ') || 'uploaded files'}.`,
      warning: ctx.warning ?? null,
      quality: ds.quality,
    },
  };
}

export function overview(ctx: Context, raw: RawFilters) {
  const { range, scope } = parseFilters(ctx.ds, raw);
  return getBusinessOverview(ctx.ds, ctx.settings, range, scope);
}

export function stores(ctx: Context, raw: RawFilters, rankBy: unknown) {
  const { range } = parseFilters(ctx.ds, raw);
  const valid: RankBy[] = ['attention', 'revenue', 'growth', 'margin'];
  const rank = valid.includes(rankBy as RankBy) ? (rankBy as RankBy) : 'attention';
  return { range, rows: compareStores(ctx.ds, ctx.settings, range, rank) };
}

export function metric(ctx: Context, raw: RawFilters, metricName: unknown) {
  const valid: MetricKey[] = ['revenue', 'gross_margin', 'return_rate'];
  if (!valid.includes(metricName as MetricKey)) throw new InputError(`Metric must be one of: ${valid.join(', ')}.`);
  const { range, scope } = parseFilters(ctx.ds, raw);
  return analyzeMetric(ctx.ds, ctx.settings, { metric: metricName as MetricKey, range, scope });
}

export function inventory(ctx: Context, raw: RawFilters) {
  const { range, scope } = parseFilters(ctx.ds, raw);
  return analyzeInventory(ctx.ds, ctx.settings, scope, range.to);
}

export function products(ctx: Context, raw: RawFilters) {
  const { range, scope } = parseFilters(ctx.ds, raw);
  const rows = groupBy(ctx.ds, range, 'sku', scope)
    .map((g) => ({
      sku: g.key,
      name: g.label,
      category: ctx.ds.productBySku.get(g.key)?.category ?? '',
      revenue: g.totals.revenue,
      priorRevenue: g.prior.revenue,
      units: g.totals.units,
      margin: g.totals.margin === null ? null : Math.round(g.totals.margin * 10) / 10,
      returnRate: g.totals.returnRate === null ? null : Math.round(g.totals.returnRate * 10) / 10,
      discountRate: g.totals.discountRate === null ? null : Math.round(g.totals.discountRate * 10) / 10,
    }))
    .sort((a, b) => b.revenue - a.revenue);
  return { range, rows };
}

export async function alerts(ctx: Context, raw: RawFilters) {
  const { range, scope } = parseFilters(ctx.ds, raw.from || raw.to ? raw : {});
  const statuses = await loadAlertStatuses();
  const list = evaluateAlerts(ctx.ds, ctx.settings, raw.from || raw.to ? range : undefined)
    .filter((a) => !scope.locationId || a.locationId === scope.locationId)
    .map((a) => ({ ...a, status: (statuses[a.key] ? 'acknowledged' : 'open') as 'open' | 'acknowledged', acknowledgedAt: statuses[a.key]?.at ?? null }));
  return list;
}

export function issues(ctx: Context, raw: RawFilters) {
  const { range, scope } = parseFilters(ctx.ds, raw);
  return ctx.ds.issues
    .filter((i) => !scope.locationId || i.locationId === scope.locationId)
    .map((i) => ({
      ...i,
      locationName: ctx.ds.locationById.get(i.locationId)?.name ?? i.locationId,
      open: isOpen(i),
      overdue: isOverdue(i, range.to),
    }))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.dueDate.localeCompare(b.dueDate));
}

export function plan(ctx: Context, raw: RawFilters) {
  const { range, scope } = parseFilters(ctx.ds, raw);
  if (!scope.locationId) throw new InputError('Choose a store to build an action plan.');
  return generateActionPlan(ctx.ds, ctx.settings, scope.locationId, range);
}

export interface CreateTasksInput extends RawFilters {
  actionIds?: unknown;
  projectKey?: unknown;
}

/**
 * Create Jira work from a server-generated plan. Callers must have obtained
 * explicit manager approval; the content comes only from the regenerated plan,
 * never from caller-supplied text.
 */
export async function createTasks(ctx: Context, input: CreateTasksInput, accountId: string) {
  const p = plan(ctx, input);
  const wanted = parseActionIds(input.actionIds);
  const chosen = wanted === 'all' ? p.actions : p.actions.filter((a) => wanted.includes(a.id));
  if (chosen.length === 0) {
    throw new InputError(
      `No matching actions. Available action ids for ${p.locationName}: ${p.actions.map((a) => a.id).join(', ') || 'none'}.`,
    );
  }
  if (chosen.length > 10) throw new InputError('Create at most 10 tasks at a time.');

  let projectKey = ctx.settings.jiraProjectKey;
  if (input.projectKey !== undefined && input.projectKey !== null && String(input.projectKey).trim() !== '') {
    projectKey = String(input.projectKey).trim().toUpperCase();
  }
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(projectKey)) {
    throw new InputError('No valid Jira project key. Set a default project in StorePulse settings or provide one.');
  }

  const created: Array<{ key: string; actionId: string; summary: string }> = [];
  const failures: Array<{ actionId: string; error: string }> = [];
  for (const a of chosen) {
    try {
      const issue = await createIssue(projectKey, ctx.settings.jiraIssueType, {
        summary: a.jiraDraft.summary,
        description: a.jiraDraft.description,
        labels: [`sp-store-${p.locationId}`, `sp-kind-${a.kind}`],
      });
      created.push({ key: issue.key, actionId: a.id, summary: a.jiraDraft.summary });
    } catch (e) {
      failures.push({ actionId: a.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (created.length > 0) {
    const now = new Date().toISOString();
    await appendTaskLog(
      created.map((c) => ({ issueKey: c.key, actionId: c.actionId, locationId: p.locationId, summary: c.summary, createdBy: accountId, createdAt: now })),
    );
  }
  return { projectKey, created, failures };
}

export function previewTasks(ctx: Context, input: CreateTasksInput) {
  const p = plan(ctx, input);
  const wanted = parseActionIds(input.actionIds);
  const chosen = wanted === 'all' ? p.actions : p.actions.filter((a) => wanted.includes(a.id));
  return {
    locationName: p.locationName,
    projectKey: String(input.projectKey ?? '').trim() || ctx.settings.jiraProjectKey || null,
    tasks: chosen.map((a) => ({ actionId: a.id, summary: a.jiraDraft.summary, priority: a.priority, owner: a.ownerHint, dueInDays: a.dueInDays })),
    availableActionIds: p.actions.map((a) => a.id),
  };
}

function parseActionIds(v: unknown): string[] | 'all' {
  if (v === undefined || v === null || v === '' || String(v).trim().toLowerCase() === 'all') return 'all';
  return String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
}
