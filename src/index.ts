import Resolver from '@forge/resolver';
import { sanitizeSettings } from './engine/settings';
import { isJiraAdmin, listProjects } from './server/jira';
import * as svc from './server/service';
import { acknowledgeAlert, loadSettings, loadTaskLog, saveSettings } from './server/storage';

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function safe<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof svc.InputError) return { ok: false, error: e.message };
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
    const id = String(obj(payload).alertId ?? '');
    if (!/^[a-z_]+:[a-z0-9_-]+:\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(id)) throw new svc.InputError('Invalid alert id.');
    await acknowledgeAlert(id, context.accountId ?? 'unknown');
    return { alertId: id };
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
