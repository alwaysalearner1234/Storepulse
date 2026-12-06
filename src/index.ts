import Resolver from '@forge/resolver';
import { forecastTargets as projectTargets, suggestWeeklyTargets } from './engine/forecast';
import { IMPORT_KINDS, validateRows, type ImportKind } from './engine/importSchema';
import { buildReport } from './engine/report';
import { sanitizeSettings } from './engine/settings';
import { searchPlaybooks as findPlaybooks } from './server/confluence';
import { clearTable, finalizeImport, ImportError, loadStatus, writeChunk } from './server/dataStore';
import { isJiraAdmin, listProjects } from './server/jira';
import * as svc from './server/service';
import {
  deleteView,
  generateSnapshots,
  getSnapshot,
  listSnapshots,
  listViews,
  parseType,
  refreshAlertFeed,
  renderReport,
  saveView,
  takeNewFeedItems,
} from './server/reports';
import { clearShopifyConfig, getShopifyStatus, saveShopifyConfig, syncShopify } from './server/shopify';
import { acknowledgeAlert, loadSettings, loadTaskLog, saveSettings } from './server/storage';

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function safe<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof svc.InputError || e instanceof ImportError) return { ok: false, error: e.message };
    console.error('StorePulse error', e instanceof Error ? e.stack : e);
    return { ok: false, error: e instanceof Error && e.message ? e.message : 'Unexpected error. Check the app logs.' };
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/* ------------------------------------------------------------------ */
/* Custom UI resolver                                                  */
/* ------------------------------------------------------------------ */

const resolver = new Resolver();

resolver.define('bootstrap', ({ context }) =>
  safe(async () => {
    const ctx = await svc.loadContext();
    return { ...svc.bootstrap(ctx), isAdmin: await isJiraAdmin(), accountId: context.accountId ?? null };
  }),
);
resolver.define('overview', ({ payload }) => safe(async () => svc.overview(await svc.loadContext(), obj(payload))));
resolver.define('stores', ({ payload }) =>
  safe(async () => svc.stores(await svc.loadContext(), obj(payload), obj(payload).rankBy)),
);
resolver.define('products', ({ payload }) => safe(async () => svc.products(await svc.loadContext(), obj(payload))));
resolver.define('inventory', ({ payload }) => safe(async () => svc.inventory(await svc.loadContext(), obj(payload))));
resolver.define('metric', ({ payload }) =>
  safe(async () => svc.metric(await svc.loadContext(), obj(payload), obj(payload).metric)),
);
resolver.define('alerts', ({ payload }) => safe(async () => svc.alerts(await svc.loadContext(), obj(payload))));
resolver.define('issues', ({ payload }) => safe(async () => svc.issues(await svc.loadContext(), obj(payload))));
resolver.define('plan', ({ payload }) => safe(async () => svc.plan(await svc.loadContext(), obj(payload))));
resolver.define('previewTasks', ({ payload }) => safe(async () => svc.previewTasks(await svc.loadContext(), obj(payload))));
resolver.define('createTasks', ({ payload, context }) =>
  safe(async () => svc.createTasks(await svc.loadContext(), obj(payload), context.accountId ?? 'unknown')),
);
resolver.define('taskLog', () => safe(() => loadTaskLog()));
resolver.define('projects', () => safe(() => listProjects()));
resolver.define('acknowledgeAlert', ({ payload, context }) =>
  safe(async () => {
    const id = String(obj(payload).alertKey ?? '');
    if (!/^[a-z_]+:[a-z0-9-]+$/.test(id)) throw new svc.InputError('Invalid alert key.');
    await acknowledgeAlert(id, context.accountId ?? 'unknown');
    return { alertKey: id };
  }),
);
resolver.define('saveSettings', ({ payload }) =>
  safe(async () => {
    if (!(await isJiraAdmin())) throw new svc.InputError('Only Jira administrators can change StorePulse settings.');
    const current = await loadSettings();
    sanitizeSettings(obj(payload), current); // validate before persisting
    return saveSettings(obj(payload));
  }),
);

async function requireAdmin(action: string): Promise<void> {
  if (!(await isJiraAdmin())) throw new svc.InputError(`Only Jira administrators can ${action}.`);
}

// Data imports. Any user with access to the app can upload data (recorded in the history);
// only administrators can switch the app to use it, clear it, or connect Shopify.
resolver.define('importStatus', () =>
  safe(async () => ({ ...(await loadStatus()), shopify: await getShopifyStatus() })),
);
resolver.define('importValidate', ({ payload }) =>
  safe(() => {
    const p = obj(payload);
    if (!(IMPORT_KINDS as string[]).includes(String(p.kind))) throw new svc.InputError('Unknown import type.');
    const rows = Array.isArray(p.rows) ? p.rows.slice(0, 2000) : [];
    const r = validateRows(p.kind as ImportKind, rows, Number(p.firstRow) > 0 ? Number(p.firstRow) : 1);
    return { accepted: r.rows.length, rejected: r.rejected, errors: r.errors.slice(0, 20) };
  }),
);
resolver.define('importChunk', ({ payload }) => safe(() => writeChunk(obj(payload) as Parameters<typeof writeChunk>[0])));
resolver.define('importFinalize', ({ payload, context }) =>
  safe(() => finalizeImport(obj(payload) as Parameters<typeof finalizeImport>[0], context.accountId ?? 'unknown')),
);
resolver.define('importClear', ({ payload }) =>
  safe(async () => {
    await requireAdmin('delete imported data');
    await clearTable(obj(payload).kind);
    return { cleared: String(obj(payload).kind) };
  }),
);
resolver.define('shopifySave', ({ payload }) =>
  safe(async () => {
    await requireAdmin('connect Shopify');
    await saveShopifyConfig(obj(payload));
    return getShopifyStatus();
  }),
);
resolver.define('shopifyDisconnect', () =>
  safe(async () => {
    await requireAdmin('disconnect Shopify');
    await clearShopifyConfig();
    return getShopifyStatus();
  }),
);
resolver.define('shopifySync', ({ payload, context }) =>
  safe(async () => {
    await requireAdmin('sync Shopify data');
    const result = await syncShopify(obj(payload).days, context.accountId ?? 'unknown');
    await saveSettings({ dataMode: 'imported' });
    return result;
  }),
);
resolver.define('playbooks', ({ payload }) =>
  safe(async () => findPlaybooks((await loadSettings()).playbookLabel, obj(payload).query, 5)),
);

// Forecast, reports and notifications.
resolver.define('forecast', ({ payload }) =>
  safe(async () => {
    const ctx = await svc.loadContext();
    return projectTargets(ctx.ds, ctx.settings, svc.parseFilters(ctx.ds, obj(payload)).scope);
  }),
);
resolver.define('suggestTargets', () => safe(async () => suggestWeeklyTargets((await svc.loadContext()).ds)));
resolver.define('report', ({ payload }) =>
  safe(async () => {
    const ctx = await svc.loadContext();
    const p = obj(payload);
    const { scope } = svc.parseFilters(ctx.ds, { locationId: p.locationId });
    return renderReport(buildReport(ctx.ds, ctx.settings, { type: parseType(p.type), locationId: scope.locationId }));
  }),
);
resolver.define('reportViews', () => safe(() => listViews()));
resolver.define('saveReportView', ({ payload, context }) =>
  safe(async () => saveView(await svc.loadContext({ live: false }), obj(payload), context.accountId ?? 'unknown')),
);
resolver.define('deleteReportView', ({ payload, context }) =>
  safe(async () => deleteView(obj(payload).id, context.accountId ?? 'unknown', await isJiraAdmin())),
);
resolver.define('reportSnapshots', () => safe(() => listSnapshots()));
resolver.define('reportSnapshot', ({ payload }) => safe(() => getSnapshot(obj(payload).id)));
resolver.define('alertSummary', ({ context }) =>
  safe(async () => {
    const ctx = await svc.loadContext();
    const newItems = await takeNewFeedItems(ctx, context.accountId ?? 'unknown');
    const open = (await svc.alerts(ctx, {})).filter((a) => a.status === 'open');
    return { openHigh: open.filter((a) => a.severity === 'high').length, openTotal: open.length, newItems: newItems.slice(0, 5), newCount: newItems.length };
  }),
);

export const handler = resolver.getDefinitions();

/* ------------------------------------------------------------------ */
/* Rovo actions (Retail Analyst tools)                                 */
/* ------------------------------------------------------------------ */
// Inputs are produced by an LLM, so everything is validated in the service layer.
// Authorization never relies on inputs; Jira calls run as the invoking user.

type ActionArgs = Record<string, unknown>;
type ActionContext = { accountId?: string };

const truncate = <T>(rows: T[], n: unknown, fallback: number): T[] => {
  const limit = Number.isInteger(Number(n)) && Number(n) > 0 ? Math.min(Number(n), 50) : fallback;
  return rows.slice(0, limit);
};

async function run<T>(fn: () => Promise<T> | T) {
  const r = await safe(fn);
  return r.ok ? r.data : { error: r.error };
}

export function getBusinessOverview(payload: ActionArgs) {
  return run(async () => {
    const o = svc.overview(await svc.loadContext(), payload);
    return { ...o, trend: o.trend.map((t) => ({ weekStart: t.weekStart, revenue: t.revenue, margin: t.margin })) };
  });
}

export function compareStores(payload: ActionArgs) {
  return run(async () => {
    const r = svc.stores(await svc.loadContext(), payload, payload.rankBy);
    return { period: r.range, rankedBy: payload.rankBy ?? 'attention', stores: truncate(r.rows, payload.limit, 6) };
  });
}

export function analyzeMetric(payload: ActionArgs) {
  return run(async () => svc.metric(await svc.loadContext(), payload, payload.metric));
}

export function analyzeInventory(payload: ActionArgs) {
  return run(async () => {
    const r = svc.inventory(await svc.loadContext(), payload);
    const flagged = r.items.filter((i) => i.status !== 'ok');
    return { summary: r.summary, missingData: r.missingData, topItems: truncate(flagged, payload.limit, 10) };
  });
}

export function findOperationalIssues(payload: ActionArgs) {
  return run(async () => {
    const all = svc.issues(await svc.loadContext(), payload).filter((i) => i.open);
    return { count: all.length, issues: truncate(all, payload.limit, 15) };
  });
}

export function searchPlaybooks(payload: ActionArgs) {
  return run(async () => findPlaybooks((await loadSettings()).playbookLabel, payload.query, Number(payload.limit) || 5));
}

export function forecastTargets(payload: ActionArgs) {
  return run(async () => {
    const ctx = await svc.loadContext();
    return projectTargets(ctx.ds, ctx.settings, svc.parseFilters(ctx.ds, { locationId: payload.locationId }).scope);
  });
}

export function generateReport(payload: ActionArgs) {
  return run(async () => {
    const ctx = await svc.loadContext();
    const { scope } = svc.parseFilters(ctx.ds, { locationId: payload.locationId });
    return buildReport(ctx.ds, ctx.settings, { type: parseType(payload.type ?? 'weekly'), locationId: scope.locationId });
  });
}

export function generateActionPlan(payload: ActionArgs) {
  return run(async () => svc.plan(await svc.loadContext(), payload));
}

/**
 * Two-step: without confirmed=true this only returns a preview. The model is
 * instructed to ask the manager and only then call again with confirmed=true.
 */
export function createJiraTasks(payload: ActionArgs, context?: ActionContext) {
  return run(async () => {
    const ctx = await svc.loadContext();
    if (payload.confirmed !== true && String(payload.confirmed).toLowerCase() !== 'true') {
      return {
        status: 'confirmation_required',
        message:
          'No tasks were created. Show this preview to the manager and ask for explicit approval, then call again with confirmed=true.',
        preview: svc.previewTasks(ctx, payload),
      };
    }
    const accountId = context?.accountId ?? obj(payload.context).accountId;
    const result = await svc.createTasks(ctx, payload, typeof accountId === 'string' ? accountId : 'unknown');
    return { status: 'created', ...result };
  });
}

/* ------------------------------------------------------------------ */
/* Scheduled triggers (no user context: Jira lookups are skipped)       */
/* ------------------------------------------------------------------ */

export async function dailyAlerts() {
  const result = await refreshAlertFeed(await svc.loadContext({ live: false }));
  console.log('StorePulse alert refresh', JSON.stringify(result));
}

export async function weeklyReports() {
  const created = await generateSnapshots(await svc.loadContext({ live: false }));
  console.log('StorePulse report snapshots created', created);
}
