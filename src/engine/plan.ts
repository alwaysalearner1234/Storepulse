import { analyzeMetric, type Driver } from './analysis';
import { analyzeInventory } from './inventory';
import { isOpen, isOverdue } from './metrics';
import type { Dataset, EvidenceItem, Range, Settings } from './types';

export interface PlanAction {
  /** Stable id (`<locationId>-<kind>`), so approvals refer to server-generated content only. */
  id: string;
  kind: 'replenish' | 'pricing' | 'returns' | 'supplier_cost' | 'escalate_issues';
  priority: 'High' | 'Medium';
  title: string;
  rationale: string;
  evidence: EvidenceItem[];
  ownerHint: string;
  dueInDays: number;
  successMeasure: string;
  relatedIssueKeys: string[];
  jiraDraft: { summary: string; description: string; priority: 'High' | 'Medium' };
}

export interface ActionPlan {
  locationId: string;
  locationName: string;
  period: Range;
  actions: PlanAction[];
  caveats: string[];
}

export function generateActionPlan(ds: Dataset, settings: Settings, locationId: string, range: Range): ActionPlan {
  const loc = ds.locationById.get(locationId);
  if (!loc) throw new Error(`Unknown location "${locationId}".`);
  const scope = { locationId };
  const rev = analyzeMetric(ds, settings, { metric: 'revenue', range, scope });
  const mar = analyzeMetric(ds, settings, { metric: 'gross_margin', range, scope });
  const driverOf = (id: string): Driver | undefined => rev.drivers.find((d) => d.id === id) ?? mar.drivers.find((d) => d.id === id);
  const inv = analyzeInventory(ds, settings, scope, range.to);
  const actions: PlanAction[] = [];
  const issues = ds.issues.filter((i) => i.locationId === locationId && isOpen(i));
  const issuesFor = (cats: string[]) => issues.filter((i) => cats.includes(i.category)).map((i) => i.key);

  const short = inv.items.filter((i) => i.status === 'stockout' || i.status === 'low').slice(0, 6);
  if (short.length > 0) {
    const list = short.map((i) => `${i.name} (${i.sku}): on hand ${i.onHand}, order about ${i.recommendedQty}`);
    const avail = driverOf('availability');
    actions.push(
      mk(loc.name, locationId, 'replenish', 'High', `Expedite replenishment of ${short.length} short SKUs`,
        `${inv.summary.counts.stockout} SKUs are out of stock and ${inv.summary.counts.low} are low. ${avail ? avail.headline + '.' : ''}`,
        [...(avail?.evidence ?? []), ...short.map((i) => ({ label: `${i.name} (${i.sku})`, value: `${i.onHand} on hand, ${i.daysCover ?? 'n/a'} days cover, ~${i.recommendedQty} to order`, source: `Inventory snapshot ${inv.summary.asOf}` }))],
        `Store manager ${loc.manager}`, 3,
        `In-stock availability at or above ${settings.availabilityTargetPct}% within 14 days; revenue for the affected categories back to the prior-period level.`,
        issuesFor(['Replenishment delay']),
        list.join('\n') + `\n\nQuantities target ${settings.targetCoverDays} days of cover and ignore supplier delays.`),
    );
  }

  const disc = driverOf('discount');
  if (disc) {
    actions.push(
      mk(loc.name, locationId, 'pricing', 'High', 'Review markdown approvals and discount depth', disc.headline + '. ' + disc.detail,
        disc.evidence, `Store manager ${loc.manager} with finance`, 5,
        `Discount rate back under ${settings.discountDepthAlertPct}% of gross sales and gross margin recovering toward ${settings.marginTargetPct}%.`,
        issuesFor(['Pricing']), disc.records.map((r) => `${r.category}: ${r.priorDiscountRate}% to ${r.discountRate}%`).join('\n')),
    );
  }

  const ret = driverOf('returns');
  if (ret) {
    actions.push(
      mk(loc.name, locationId, 'returns', 'High', 'Investigate rising returns and quarantine suspect stock', ret.headline + '. ' + ret.detail,
        ret.evidence, `Store manager ${loc.manager} with QA`, 7,
        `Return rate back under ${settings.returnRateAlertPct}% of net sales within 4 weeks.`,
        issuesFor(['Product quality']), ret.records.map((r) => `${r.category}: ${r.priorReturnRate}% to ${r.returnRate}%`).join('\n')),
    );
  }

  const cost = driverOf('cost');
  if (cost) {
    actions.push(
      mk(loc.name, locationId, 'supplier_cost', 'Medium', 'Review supplier cost increases and retail pricing', cost.headline + '. ' + cost.detail,
        cost.evidence, 'Purchasing / category manager', 10,
        'Cost per unit renegotiated or retail price adjusted so category margin returns to the prior level.',
        [], cost.records.map((r) => `${r.category}: unit cost ${r.priorUnitCost} to ${r.unitCost}`).join('\n')),
    );
  }

  const overdue = issues.filter((i) => isOverdue(i, range.to) && i.priority === 'High');
  if (overdue.length > 0) {
    actions.push(
      mk(loc.name, locationId, 'escalate_issues', 'High', `Escalate ${overdue.length} overdue high-priority issue${overdue.length > 1 ? 's' : ''}`,
        'Open high-priority work past its due date overlaps with the period under review.',
        overdue.map((i) => ({ label: `${i.key}: ${i.summary}`, value: `due ${i.dueDate}, ${i.status}, owner ${i.owner}`, source: i.source === 'jira' ? 'Jira' : 'Sample operational issues' })),
        `Regional manager`, 2, 'All listed issues resolved or re-planned with a new committed date within 1 week.',
        overdue.map((i) => i.key), overdue.map((i) => `${i.key} ${i.summary} (due ${i.dueDate})`).join('\n')),
    );
  }

  actions.sort((a, b) => Number(b.priority === 'High') - Number(a.priority === 'High'));
  return {
    locationId,
    locationName: loc.name,
    period: range,
    actions,
    caveats: [
      'Recommendations are advisory. A manager decides what to approve.',
      'Evidence shows association, not proven cause. Estimates are labelled as such.',
      ...rev.caveats.filter((c) => c.startsWith('The prior')),
    ],
  };
}

function mk(
  locName: string,
  locationId: string,
  kind: PlanAction['kind'],
  priority: 'High' | 'Medium',
  title: string,
  rationale: string,
  evidence: EvidenceItem[],
  ownerHint: string,
  dueInDays: number,
  successMeasure: string,
  relatedIssueKeys: string[],
  body: string,
): PlanAction {
  const description = [
    rationale,
    '',
    body,
    '',
    'Evidence:',
    ...evidence.map((e) => `- ${e.label}: ${e.value} (${e.source})`),
    '',
    `Suggested owner: ${ownerHint}. Due in ${dueInDays} days.`,
    `Success measure: ${successMeasure}`,
    relatedIssueKeys.length ? `Related issues: ${relatedIssueKeys.join(', ')}` : '',
    '',
    'Created from a StorePulse recommendation after manager approval.',
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  return {
    id: `${locationId}-${kind}`,
    kind,
    priority,
    title,
    rationale,
    evidence,
    ownerHint,
    dueInDays,
    successMeasure,
    relatedIssueKeys,
    jiraDraft: { summary: `[StorePulse] ${locName}: ${title}`.slice(0, 250), description, priority },
  };
}
