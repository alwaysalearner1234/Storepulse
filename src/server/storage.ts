import { kvs } from '@forge/kvs';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../engine/settings';
import type { Settings } from '../engine/types';

const SETTINGS_KEY = 'settings';
const ALERT_STATUS_KEY = 'alertStatus';
const TASK_LOG_KEY = 'taskLog';

export interface AlertStatus {
  status: 'acknowledged';
  by: string;
  at: string;
}

export interface TaskLogEntry {
  issueKey: string;
  actionId: string;
  locationId: string;
  summary: string;
  createdBy: string;
  createdAt: string;
}

export async function loadSettings(): Promise<Settings> {
  const stored = await kvs.get<Partial<Settings>>(SETTINGS_KEY);
  try {
    return sanitizeSettings(stored ?? {}, DEFAULT_SETTINGS);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(patch: unknown): Promise<Settings> {
  const current = await loadSettings();
  const next = sanitizeSettings(patch, current);
  await kvs.set(SETTINGS_KEY, next);
  return next;
}

export async function loadAlertStatuses(): Promise<Record<string, AlertStatus>> {
  return (await kvs.get<Record<string, AlertStatus>>(ALERT_STATUS_KEY)) ?? {};
}

export async function acknowledgeAlert(alertId: string, accountId: string): Promise<void> {
  const all = await loadAlertStatuses();
  all[alertId] = { status: 'acknowledged', by: accountId, at: new Date().toISOString() };
  // Keep the record bounded.
  const keys = Object.keys(all);
  if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete all[k];
  await kvs.set(ALERT_STATUS_KEY, all);
}

export async function clearAcks(keys: string[]): Promise<void> {
  const all = await loadAlertStatuses();
  let changed = false;
  for (const k of keys) if (k in all) { delete all[k]; changed = true; }
  if (changed) await kvs.set(ALERT_STATUS_KEY, all);
}

export async function loadTaskLog(): Promise<TaskLogEntry[]> {
  return (await kvs.get<TaskLogEntry[]>(TASK_LOG_KEY)) ?? [];
}

export async function appendTaskLog(entries: TaskLogEntry[]): Promise<void> {
  const log = await loadTaskLog();
  await kvs.set(TASK_LOG_KEY, [...log, ...entries].slice(-200));
}
