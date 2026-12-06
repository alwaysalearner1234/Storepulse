import type { Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  currency: 'USD',
  revenueDropAlertPct: 10,
  marginDropAlertPts: 2,
  returnRateAlertPct: 6,
  discountDepthAlertPct: 8,
  availabilityTargetPct: 95,
  marginTargetPct: 55,
  lowStockDays: 7,
  overstockDays: 90,
  targetCoverDays: 21,
  alertWindowDays: 28,
  jiraProjectKey: '',
  jiraIssueType: 'Task',
  dataMode: 'sample',
  playbookLabel: 'storepulse-playbook',
  weeklyRevenueTargets: {},
};

type NumericKey = Exclude<keyof Settings, 'currency' | 'jiraProjectKey' | 'jiraIssueType' | 'dataMode' | 'playbookLabel' | 'weeklyRevenueTargets'>;

const LIMITS: Record<NumericKey, [number, number]> = {
  revenueDropAlertPct: [1, 90],
  marginDropAlertPts: [0.1, 50],
  returnRateAlertPct: [0.5, 50],
  discountDepthAlertPct: [1, 80],
  availabilityTargetPct: [50, 100],
  marginTargetPct: [1, 95],
  lowStockDays: [1, 60],
  overstockDays: [14, 365],
  targetCoverDays: [3, 120],
  alertWindowDays: [7, 56],
};

/** Merge untrusted input over the current settings, validating every field. */
export function sanitizeSettings(input: unknown, current: Settings = DEFAULT_SETTINGS): Settings {
  const out: Settings = { ...current };
  if (!input || typeof input !== 'object') return out;
  const src = input as Record<string, unknown>;
  for (const key of Object.keys(LIMITS) as NumericKey[]) {
    if (src[key] === undefined) continue;
    const n = Number(src[key]);
    const [min, max] = LIMITS[key];
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new Error(`Setting "${key}" must be a number between ${min} and ${max}.`);
    }
    out[key] = n;
  }
  if (out.lowStockDays >= out.overstockDays) {
    throw new Error('"lowStockDays" must be smaller than "overstockDays".');
  }
  if (src.jiraProjectKey !== undefined) {
    const k = String(src.jiraProjectKey).trim().toUpperCase();
    if (k !== '' && !/^[A-Z][A-Z0-9_]{1,9}$/.test(k)) throw new Error('Jira project key looks invalid.');
    out.jiraProjectKey = k;
  }
  if (src.jiraIssueType !== undefined) {
    const t = String(src.jiraIssueType).trim();
    if (t.length === 0 || t.length > 60) throw new Error('Jira issue type must be 1 to 60 characters.');
    out.jiraIssueType = t;
  }
  if (src.dataMode !== undefined) {
    if (src.dataMode !== 'sample' && src.dataMode !== 'imported') throw new Error('Data mode must be sample or imported.');
    out.dataMode = src.dataMode;
  }
  if (src.weeklyRevenueTargets !== undefined) {
    const t = src.weeklyRevenueTargets;
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('Revenue targets must be an object of store id to amount.');
    const next: Record<string, number> = {};
    const entries = Object.entries(t as Record<string, unknown>);
    if (entries.length > 200) throw new Error('Too many revenue targets.');
    for (const [id, v] of entries) {
      if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error('Invalid store id in revenue targets.');
      if (v === null || v === '' || Number(v) === 0) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) throw new Error('Revenue targets must be between 0 and 1,000,000,000.');
      next[id] = Math.round(n);
    }
    out.weeklyRevenueTargets = next;
  }
  if (src.playbookLabel !== undefined) {
    const l = String(src.playbookLabel).trim();
    if (!/^[a-zA-Z0-9_-]{1,50}$/.test(l)) throw new Error('Playbook label may contain letters, digits, - and _ (max 50).');
    out.playbookLabel = l;
  }
  return out;
}
