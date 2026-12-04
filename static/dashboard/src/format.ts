export const usd = (n: number | null | undefined, compact = false): string => {
  if (n === null || n === undefined) return 'n/a';
  if (compact && Math.abs(n) >= 1000) return `$${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}K`;
  return `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
};

export const pct = (n: number | null | undefined, digits = 1): string =>
  n === null || n === undefined ? 'n/a' : `${n.toFixed(digits)}%`;

export const signed = (n: number | null | undefined, suffix: string): string =>
  n === null || n === undefined ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}${suffix}`;

export const shortDate = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

export const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Tone for a change: positive is good unless `invert` (e.g. returns, discounts). */
export const tone = (n: number | null | undefined, invert = false): 'good' | 'bad' | 'flat' => {
  if (n === null || n === undefined || Math.abs(n) < 0.05) return 'flat';
  return (n > 0) !== invert ? 'good' : 'bad';
};
