/* Verifies forecasting, targets and report generation. Run: npm run check:reports */
import assert from 'node:assert/strict';
import { forecastTargets, normalCdf, suggestWeeklyTargets } from '../src/engine/forecast';
import { buildReport, reportToMarkdown } from '../src/engine/report';
import { getSampleDataset } from '../src/engine/sampleData';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/engine/settings';

let failures = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    console.log('PASS', name);
  } catch (e) {
    failures++;
    console.log('FAIL', name, '-', (e as Error).message);
  }
};

const ds = getSampleDataset();

check('normal CDF is accurate', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normalCdf(1.2816) - 0.9) < 1e-3);
  assert.ok(Math.abs(normalCdf(-1.96) - 0.025) < 1e-3);
});

check('target settings are validated', () => {
  assert.deepEqual(sanitizeSettings({ weeklyRevenueTargets: { birmingham: 50000.4, hoover: 0 } }).weeklyRevenueTargets, { birmingham: 50000 });
  assert.throws(() => sanitizeSettings({ weeklyRevenueTargets: { 'Bad Id!': 5 } }), /Invalid store id/);
  assert.throws(() => sanitizeSettings({ weeklyRevenueTargets: { hoover: -5 } }), /between/);
  assert.throws(() => sanitizeSettings({ weeklyRevenueTargets: [1] }), /object/);
});

const targets = suggestWeeklyTargets(ds);
const settings = { ...DEFAULT_SETTINGS, weeklyRevenueTargets: targets };

check('forecast has 4 weeks, ordered ranges, and flags the declining store', () => {
  const f = forecastTargets(ds, settings);
  assert.equal(f.rows.length, 6);
  for (const r of f.rows) {
    assert.equal(r.projections.length, 4);
    for (const p of r.projections) assert.ok(p.low <= p.point && p.point <= p.high, `${r.name} range`);
  }
  const bham = f.rows.find((r) => r.locationId === 'birmingham')!;
  const hunts = f.rows.find((r) => r.locationId === 'huntsville')!;
  assert.ok((bham.trendPerWeek ?? 0) < 0, 'Birmingham trends down');
  assert.ok((hunts.trendPerWeek ?? 0) > 0, 'Huntsville trends up');
  assert.ok((bham.missChance ?? 0) > (hunts.missChance ?? 1), 'Birmingham more likely to miss than Huntsville');
  assert.ok(['likely_miss', 'at_risk'].includes(bham.status), `Birmingham status ${bham.status}`);
  assert.equal(hunts.status, 'on_track');
});

check('no target means forecast only; short history is reported', () => {
  const f = forecastTargets(ds, DEFAULT_SETTINGS, { locationId: 'hoover' });
  assert.equal(f.rows[0].status, 'no_target');
  assert.equal(f.rows[0].missChance, null);
  const short = { ...ds, startDate: ds.endDate };
  assert.equal(forecastTargets(short, settings).rows[0].status, 'insufficient_data');
});

check('weekly and monthly reports build and render', () => {
  for (const type of ['weekly', 'monthly'] as const) {
    const r = buildReport(ds, settings, { type });
    assert.equal(r.scope.name, 'All stores');
    assert.ok(r.stores.length > 0 && r.caveats.length > 0);
    const md = reportToMarkdown(r);
    assert.ok(md.startsWith('# '));
    assert.ok(md.includes('## Key figures') && md.includes('## Caveats'));
    assert.ok(md.includes('Outlook (estimate)'));
  }
  const store = buildReport(ds, settings, { type: 'monthly', locationId: 'birmingham' });
  assert.equal(store.stores.length, 1);
  assert.ok(store.findings.length > 0, 'a flagged store gets findings');
  assert.ok(reportToMarkdown(store).includes('What changed and why'));
  assert.throws(() => buildReport(ds, settings, { type: 'weekly', locationId: 'nowhere' }), /Unknown location/);
});

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
