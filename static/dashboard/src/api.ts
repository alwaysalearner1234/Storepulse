import { invoke } from '@forge/bridge';
import type { Alert } from '../../../src/engine/alerts';
import type { getBusinessOverview, MetricAnalysis, StoreRow } from '../../../src/engine/analysis';
import type { Forecast, ForecastRow } from '../../../src/engine/forecast';
import type { InventoryAnalysis } from '../../../src/engine/inventory';
import type { ActionPlan } from '../../../src/engine/plan';
import type { Report } from '../../../src/engine/report';
import type { ImportKind } from '../../../src/engine/importSchema';
import type { Location, OperationalIssue, Range, Settings } from '../../../src/engine/types';

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/** Calls a resolver and throws a readable Error when the backend reports a failure. */
export async function call<T>(name: string, payload?: Record<string, unknown>): Promise<T> {
  const res = await invoke<Result<T>>(name, payload);
  if (!res || typeof res !== 'object' || !('ok' in res)) throw new Error('Unexpected response from StorePulse backend.');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

export interface Filters {
  from: string;
  to: string;
  locationId: string;
  category: string;
}

export interface Bootstrap {
  settings: Settings;
  dataRange: Range;
  defaultRange: Range;
  locations: Location[];
  categories: string[];
  dataSource: { type: string; note: string; warning: string | null; quality: string[] };
  isAdmin: boolean;
  accountId: string | null;
}

export type Overview = ReturnType<typeof getBusinessOverview>;
export type { Forecast, ForecastRow, Report, Alert, ActionPlan, InventoryAnalysis, MetricAnalysis, StoreRow, Settings, Range };

export type AlertRow = Alert & { status: 'open' | 'acknowledged'; acknowledgedAt: string | null };
export type IssueRow = OperationalIssue & { locationName: string; open: boolean; overdue: boolean };

export interface ProductRow {
  sku: string;
  name: string;
  category: string;
  revenue: number;
  priorRevenue: number;
  units: number;
  margin: number | null;
  returnRate: number | null;
  discountRate: number | null;
}

export interface TaskPreview {
  locationName: string;
  projectKey: string | null;
  tasks: Array<{ actionId: string; summary: string; priority: string; owner: string; dueInDays: number }>;
  availableActionIds: string[];
}

export interface CreateResult {
  projectKey: string;
  created: Array<{ key: string; actionId: string; summary: string }>;
  failures: Array<{ actionId: string; error: string }>;
}

export interface TableMeta {
  importId: string;
  rows: number;
  rejected: number;
  chunks: number;
  importedAt: string;
  fileName: string;
  by: string;
  origin: 'file' | 'shopify';
}

export interface ImportStatus {
  tables: Partial<Record<ImportKind, TableMeta>>;
  history: Array<TableMeta & { kind: ImportKind }>;
  shopify: { configured: boolean; shop?: string; mode?: string; savedAt?: string };
}

export interface SyncResult {
  shop: string;
  days: number;
  orders: number;
  tables: Record<string, number>;
  notes: string[];
}

export interface Playbook {
  title: string;
  url: string;
  space: string | null;
  excerpt: string;
  lastModified: string | null;
}

export type PlaybookResult =
  | { available: true; label: string; query: string; playbooks: Playbook[] }
  | { available: false; message: string };

export interface TaskLogEntry {
  issueKey: string;
  actionId: string;
  locationId: string;
  summary: string;
  createdBy: string;
  createdAt: string;
}

/** Strip empty filter values before sending to the backend. */
export function filterPayload(f: Filters, extra: Record<string, unknown> = {}) {
  const p: Record<string, unknown> = { from: f.from, to: f.to, ...extra };
  if (f.locationId) p.locationId = f.locationId;
  if (f.category) p.category = f.category;
  return p;
}

export interface RenderedReport {
  report: Report;
  markdown: string;
}

export interface ReportView {
  id: string;
  name: string;
  type: 'weekly' | 'monthly';
  locationId?: string;
  recurring: boolean;
  createdBy: string;
  createdAt: string;
}

export interface SnapshotMeta {
  id: string;
  name: string;
  type: 'weekly' | 'monthly';
  period: Range;
  generatedAt: string;
}

export interface AlertSummary {
  openHigh: number;
  openTotal: number;
  newCount: number;
  newItems: Array<{ key: string; title: string; severity: 'high' | 'medium'; locationName: string; manager: string; firstSeen: string }>;
}