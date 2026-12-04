/* Sanity check: prints key engine outputs for the sample retailer. Run: npm run check:engine */
import { addDays } from '../src/engine/dates';
import { analyzeMetric, compareStores, getBusinessOverview } from '../src/engine/analysis';
import { evaluateAlerts } from '../src/engine/alerts';
import { generateActionPlan } from '../src/engine/plan';
import { getSampleDataset } from '../src/engine/sampleData';
import { DEFAULT_SETTINGS } from '../src/engine/settings';

const ds = getSampleDataset();
const range = { from: addDays(ds.endDate, -27), to: ds.endDate };
const t0 = Date.now();

console.log('data', ds.startDate, '->', ds.endDate, 'sales', ds.sales.length, 'returns', ds.returns.length, 'inv', ds.inventory.length);
const ov = getBusinessOverview(ds, DEFAULT_SETTINGS, range);
console.log('overview', JSON.stringify({ kpis: ov.kpis, issues: ov.issues, inventory: ov.inventory, alerts: ov.alertCount }, null, 1));
console.table(
  compareStores(ds, DEFAULT_SETTINGS, range).map((r) => ({
    store: r.name, rev: Math.round(r.revenue), chg: r.revenueChangePct, margin: r.margin, mΔ: r.marginChangePts,
    ret: r.returnRate, disc: r.discountRate, avail: r.availability, score: r.attentionScore,
  })),
);
console.table(evaluateAlerts(ds, DEFAULT_SETTINGS, range).map((a) => ({ sev: a.severity, title: a.title })));
for (const [loc, metric] of [['birmingham', 'revenue'], ['hoover', 'gross_margin'], [undefined, 'gross_margin']] as const) {
  const a = analyzeMetric(ds, DEFAULT_SETTINGS, { metric, range, scope: { locationId: loc } });
  console.log('\n', a.summary);
  for (const d of a.drivers) console.log(' -', d.kind, d.estimatedImpact, d.headline);
}
const plan = generateActionPlan(ds, DEFAULT_SETTINGS, 'birmingham', range);
console.log('\nplan', plan.actions.map((a) => `${a.id} [${a.priority}] ${a.title}`));
console.log('ms', Date.now() - t0);
