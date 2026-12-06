import { kvs } from '@forge/kvs';
import { evaluateAlerts } from '../engine/alerts';
import { buildReport, reportToMarkdown, type Report, type ReportType } from '../engine/report';
import { clearAcks } from './storage';
import { InputError, resolveLocation, type Context } from './service';

const VIEWS_KEY = 'reports:views';
const INDEX_KEY = 'reports:index';
const snapKey = (id: string) => `reports:snap:${id}`;
const MAX_VIEWS = 20;
const MAX_SNAPSHOTS = 12;
const MAX_RECURRING = 5;

export interface ReportView {
  id: string;
  name: string;
  type: ReportType;
  locationId?: string;
  /** Included in the weekly scheduled snapshot run. */
  recurring: boolean;
  createdBy: string;
  createdAt: string;
}

export interface SnapshotMeta {
  id: string;
  name: string;
  type: ReportType;
  period: { from: string; to: string };
  generatedAt: string;
}

const randomId = () => {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

export function renderReport(report: Report) {
  return { report, markdown: reportToMarkdown(report) };
}

export function parseType(v: unknown): ReportType {
  if (v !== 'weekly' && v !== 'monthly') throw new InputError('Report type must be weekly or monthly.');
  return v;
}

/* ------------------------------ saved views ------------------------------ */

export async function listViews(): Promise<ReportView[]> {
  return (await kvs.get<ReportView[]>(VIEWS_KEY)) ?? [];
}

export async function saveView(ctx: Context, input: Record<string, unknown>, accountId: string): Promise<ReportView[]> {
  // eslint-disable-next-line no-control-regex
  const name = String(input.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60);
  if (!name) throw new InputError('Give the report view a name.');
  const type = parseType(input.type);
  let locationId: string | undefined;
  if (input.locationId !== undefined && input.locationId !== null && input.locationId !== '') {
    const id = resolveLocation(ctx.ds, String(input.locationId));
    if (!id) throw new InputError('Unknown store.');
    locationId = id;
  }
  const views = await listViews();
  if (views.length >= MAX_VIEWS) throw new InputError(`You can save up to ${MAX_VIEWS} report views. Delete one first.`);
  const recurring = input.recurring === true;
  if (recurring && views.filter((v) => v.recurring).length >= MAX_RECURRING) {
    throw new InputError(`At most ${MAX_RECURRING} views can be recurring.`);
  }
  const view: ReportView = { id: randomId(), name, type, locationId, recurring, createdBy: accountId, createdAt: new Date().toISOString() };
  const next = [...views, view];
  await kvs.set(VIEWS_KEY, next);
  return next;
}

export async function deleteView(id: unknown, accountId: string, isAdmin: boolean): Promise<ReportView[]> {
  const views = await listViews();
  const v = views.find((x) => x.id === id);
  if (!v) throw new InputError('Report view not found.');
  if (v.createdBy !== accountId && !isAdmin) throw new InputError('Only the creator or a Jira administrator can delete this view.');
  const next = views.filter((x) => x.id !== id);
  await kvs.set(VIEWS_KEY, next);
  return next;
}

/* ------------------------------ scheduled snapshots ------------------------------ */

export async function listSnapshots(): Promise<SnapshotMeta[]> {
  return (await kvs.get<SnapshotMeta[]>(INDEX_KEY)) ?? [];
}

export async function getSnapshot(id: unknown): Promise<ReturnType<typeof renderReport>> {
  if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id)) throw new InputError('Invalid snapshot id.');
  const r = await kvs.get<Report>(snapKey(id));
  if (!r) throw new InputError('Snapshot not found.');
  return renderReport(r);
}

/** Generate the company-wide weekly report plus every recurring saved view. Safe to run twice. */
export async function generateSnapshots(ctx: Context): Promise<number> {
  const views = (await listViews()).filter((v) => v.recurring).slice(0, MAX_RECURRING);
  const jobs: Array<{ name: string; type: ReportType; locationId?: string }> = [
    { name: 'All stores (weekly)', type: 'weekly' },
    ...views.map((v) => ({ name: v.name, type: v.type, locationId: v.locationId })),
  ];
  let index = await listSnapshots();
  let created = 0;
  for (const job of jobs) {
    const report = buildReport(ctx.ds, ctx.settings, { type: job.type, locationId: job.locationId });
    if (index.some((m) => m.name === job.name && m.type === job.type && m.period.to === report.period.to)) continue;
    const id = randomId();
    await kvs.set(snapKey(id), report);
    index = [{ id, name: job.name, type: job.type, period: report.period, generatedAt: report.generatedAt }, ...index];
    created++;
  }
  // Keep the newest snapshots only.
  const drop = index.slice(MAX_SNAPSHOTS);
  await Promise.all(drop.map((m) => kvs.delete(snapKey(m.id))));
  await kvs.set(INDEX_KEY, index.slice(0, MAX_SNAPSHOTS));
  return created;
}

/* ------------------------------ alert feed ------------------------------ */

const ACTIVE_KEY = 'alerts:active';
const FEED_KEY = 'alerts:feed';
const LAST_RUN_KEY = 'alerts:lastRun';
const lastSeenKey = (accountId: string) => `alerts:lastSeen:${accountId}`;
const REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;

/** Storage used by the alert feed. Injectable so the logic can be tested without Forge. */
export interface FeedDeps {
  kv: { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<unknown> };
  clearAcks: (keys: string[]) => Promise<void>;
}
const defaultDeps: FeedDeps = { kv: kvs as FeedDeps['kv'], clearAcks };

export interface FeedItem {
  key: string;
  title: string;
  severity: 'high' | 'medium';
  locationId: string;
  locationName: string;
  /** The store manager the alert is for, as recorded in the store data. */
  manager: string;
  firstSeen: string;
}

/**
 * Compare current alert conditions with those already known. New conditions enter
 * the feed once; conditions that have cleared are forgotten (and their
 * acknowledgement removed) so a recurrence notifies again.
 */
export async function refreshAlertFeed(ctx: Context, deps: FeedDeps = defaultDeps): Promise<{ added: number; cleared: number }> {
  const { kv } = deps;
  const now = new Date().toISOString();
  const alerts = evaluateAlerts(ctx.ds, ctx.settings);
  const active = (await kv.get<Record<string, { firstSeen: string }>>(ACTIVE_KEY)) ?? {};
  const feed = (await kv.get<FeedItem[]>(FEED_KEY)) ?? [];
  const current = new Set(alerts.map((a) => a.key));
  const added: FeedItem[] = [];
  for (const a of alerts) {
    if (active[a.key]) continue;
    active[a.key] = { firstSeen: now };
    added.push({
      key: a.key,
      title: a.title,
      severity: a.severity,
      locationId: a.locationId,
      locationName: a.locationName,
      manager: ctx.ds.locationById.get(a.locationId)?.manager ?? '',
      firstSeen: now,
    });
  }
  const gone = Object.keys(active).filter((k) => !current.has(k));
  for (const k of gone) delete active[k];
  if (gone.length) await deps.clearAcks(gone);
  await kv.set(ACTIVE_KEY, active);
  await kv.set(FEED_KEY, [...added, ...feed].slice(0, 100));
  await kv.set(LAST_RUN_KEY, now);
  return { added: added.length, cleared: gone.length };
}

/** Feed items this user has not seen yet; marks them seen. Refreshes the feed if it is stale. */
export async function takeNewFeedItems(ctx: Context, accountId: string, deps: FeedDeps = defaultDeps): Promise<FeedItem[]> {
  const { kv } = deps;
  const last = await kv.get<string>(LAST_RUN_KEY);
  if (!last || Date.now() - Date.parse(last) > REFRESH_AFTER_MS) await refreshAlertFeed(ctx, deps);
  const feed = (await kv.get<FeedItem[]>(FEED_KEY)) ?? [];
  const seen = await kv.get<string>(lastSeenKey(accountId));
  const fresh = feed.filter((f) => !seen || f.firstSeen > seen);
  await kv.set(lastSeenKey(accountId), new Date().toISOString());
  return fresh.slice(0, 20);
}
