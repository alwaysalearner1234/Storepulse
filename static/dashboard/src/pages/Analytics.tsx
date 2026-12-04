import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Area, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { filterPayload, type Bootstrap, type Filters, type InventoryAnalysis, type MetricAnalysis, type Overview, type ProductRow, type StoreRow } from '../api';
import { AnalysisView, Badge, Card, Delta, Kpi, Status } from '../components';
import { pct, shortDate, tone, usd } from '../format';
import { useResolver } from '../hooks';

export interface PageProps {
  filters: Filters;
  boot: Bootstrap;
  setFilters: (patch: Partial<Filters>) => void;
  goto: (tab: string) => void;
}

type MetricKey = 'revenue' | 'gross_margin' | 'return_rate';
const METRIC_LABEL: Record<MetricKey, string> = { revenue: 'Revenue', gross_margin: 'Gross margin', return_rate: 'Return rate' };

export function MetricDrilldown({ filters, metric, onClose }: { filters: Filters; metric: MetricKey; onClose?: () => void }) {
  const payload = filterPayload(filters, { metric });
  const state = useResolver<MetricAnalysis>('metric', payload, JSON.stringify(payload));
  return (
    <Card title={`Why did ${METRIC_LABEL[metric].toLowerCase()} change?`} subtitle="Contributing factors ranked by estimated effect. Associations, not proven causes." actions={onClose && <button className="btn ghost" onClick={onClose}>Close</button>}>
      <Status state={state}>{(a) => <AnalysisView a={a} />}</Status>
    </Card>
  );
}

export function OverviewPage({ filters, setFilters, goto }: PageProps) {
  const payload = filterPayload(filters);
  const state = useResolver<Overview>('overview', payload, JSON.stringify(payload));
  const [metric, setMetric] = useState<MetricKey | null>(null);

  return (
    <Status state={state}>
      {(o) => {
        const k = o.kpis;
        return (
          <>
            <div className="kpis">
              <Kpi color="blue" label="Total revenue" value={usd(k.revenue.value, true)} sub={k.revenue.changePct === null ? 'no prior period in data' : `${k.revenue.changePct > 0 ? '+' : ''}${k.revenue.changePct}% vs prior period`} subTone={tone(k.revenue.changePct)} selected={metric === 'revenue'} onClick={() => setMetric(metric === 'revenue' ? null : 'revenue')} />
              <Kpi color="purple" label="Gross margin" value={pct(k.grossMargin.value)} sub={k.grossMargin.changePts === null ? 'no prior period in data' : `${k.grossMargin.changePts > 0 ? '+' : ''}${k.grossMargin.changePts} pts vs prior period`} subTone={tone(k.grossMargin.changePts)} selected={metric === 'gross_margin'} onClick={() => setMetric(metric === 'gross_margin' ? null : 'gross_margin')} />
              <Kpi color="amber" label="Inventory at risk" value={usd(o.inventory.valueAtRisk, true)} sub={`${o.inventory.flagged} items flagged (${o.inventory.counts.stockout} out, ${o.inventory.counts.low} low)`} subTone="flat" onClick={() => goto('inventory')} />
              <Kpi color="red" label="Open issues" value={String(o.issues.open)} sub={`${o.issues.high} high priority, ${o.issues.overdue} overdue`} subTone={o.issues.overdue > 0 ? 'bad' : 'flat'} onClick={() => goto('alerts')} />
            </div>
            <div className="kpis small">
              <Kpi color="green" label="Availability" value={pct(k.availability.value)} sub={k.availability.changePts === null ? undefined : `${k.availability.changePts > 0 ? '+' : ''}${k.availability.changePts} pts`} subTone={tone(k.availability.changePts)} />
              <Kpi color="green" label="Return rate" value={pct(k.returnRate.value)} sub={k.returnRate.changePts === null ? undefined : `${k.returnRate.changePts > 0 ? '+' : ''}${k.returnRate.changePts} pts`} subTone={tone(k.returnRate.changePts, true)} selected={metric === 'return_rate'} onClick={() => setMetric(metric === 'return_rate' ? null : 'return_rate')} />
              <Kpi color="green" label="Discount depth" value={pct(k.discountRate.value)} sub={k.discountRate.changePts === null ? undefined : `${k.discountRate.changePts > 0 ? '+' : ''}${k.discountRate.changePts} pts`} subTone={tone(k.discountRate.changePts, true)} />
              <Kpi color="green" label="Units sold" value={k.units.value.toLocaleString('en-US')} sub={k.units.changePct === null ? undefined : `${k.units.changePct > 0 ? '+' : ''}${k.units.changePct}%`} subTone={tone(k.units.changePct)} />
            </div>
            {!o.priorCoverage.covered && (
              <div className="notice">The prior comparison period is only {o.priorCoverage.coveredDays} of {o.priorCoverage.totalDays} days covered by data, so changes are hidden. Choose a shorter range.</div>
            )}
            {metric && <MetricDrilldown filters={filters} metric={metric} onClose={() => setMetric(null)} />}
            <div className="grid2">
              <Card title="Weekly revenue and margin" subtitle={`${shortDate(o.range.from)} to ${shortDate(o.range.to)}`}>
                <div className="chart">
                  <ResponsiveContainer width="100%" height={260}>
                    <ComposedChart data={o.trend.map((t) => ({ ...t, label: shortDate(t.weekStart) }))}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="label" fontSize={12} />
                      <YAxis yAxisId="l" fontSize={12} tickFormatter={(v: number) => usd(v, true)} width={56} />
                      <YAxis yAxisId="r" orientation="right" fontSize={12} domain={['auto', 'auto']} tickFormatter={(v: number) => `${v}%`} width={44} />
                      <Tooltip formatter={(v, name) => (name === 'Gross margin' ? pct(Number(v)) : usd(Number(v)))} />
                      <Legend />
                      <Area yAxisId="l" type="monotone" dataKey="revenue" name="Revenue" stroke="#1d70b8" fill="#1d70b81f" strokeWidth={2} />
                      <Line yAxisId="r" type="monotone" dataKey="margin" name="Gross margin" stroke="#7c5cc4" strokeWidth={2} dot={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </Card>
              <Card title="Revenue by store" subtitle="Click a bar to filter to that store">
                <div className="chart">
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart data={o.byLocation} layout="vertical" margin={{ left: 16 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                      <XAxis type="number" fontSize={12} tickFormatter={(v: number) => usd(v, true)} />
                      <YAxis type="category" dataKey="name" fontSize={12} width={86} />
                      <Tooltip formatter={(v) => usd(Number(v))} />
                      <Bar dataKey="revenue" name="Revenue" cursor="pointer" onClick={(d: unknown) => { const row = d as { locationId?: string; payload?: { locationId?: string } }; const id = row.payload?.locationId ?? row.locationId; if (id) setFilters({ locationId: id }); }}>
                        {o.byLocation.map((r) => (
                          <Cell key={r.locationId} fill={filters.locationId === r.locationId ? '#0f9d8f' : (r.changePct ?? 0) < -5 ? '#d64545' : '#1d70b8'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>
            </div>
            <Card title="Category performance" subtitle="Revenue and change vs prior period">
              <table className="table">
                <thead><tr><th>Category</th><th className="num">Revenue</th><th className="num">Change</th><th className="num">Gross margin</th></tr></thead>
                <tbody>
                  {o.byCategory.map((c) => (
                    <tr key={c.category} className="clickable" onClick={() => setFilters({ category: filters.category === c.category ? '' : c.category })}>
                      <td>{c.category}{filters.category === c.category && <Badge kind="info">filtered</Badge>}</td>
                      <td className="num">{usd(c.revenue)}</td>
                      <td className="num"><Delta value={c.changePct} suffix="%" /></td>
                      <td className="num">{pct(c.margin)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        );
      }}
    </Status>
  );
}

export function StoresPage({ filters, setFilters, goto }: PageProps) {
  const [rankBy, setRankBy] = useState('attention');
  const [metric, setMetric] = useState<MetricKey>('revenue');
  const payload = filterPayload({ ...filters, locationId: '' }, { rankBy });
  const state = useResolver<{ range: { from: string; to: string }; rows: StoreRow[] }>('stores', payload, JSON.stringify(payload));
  return (
    <>
      <Card
        title="Store intelligence"
        subtitle="Ranked with reasons. Select a store to investigate."
        actions={
          <label className="inline">Rank by{' '}
            <select value={rankBy} onChange={(e) => setRankBy(e.target.value)}>
              <option value="attention">Needs attention</option>
              <option value="revenue">Revenue</option>
              <option value="growth">Growth</option>
              <option value="margin">Gross margin</option>
            </select>
          </label>
        }
      >
        <Status state={state}>
          {({ rows }) => (
            <div className="scroll">
              <table className="table">
                <thead>
                  <tr><th>#</th><th>Store</th><th className="num">Revenue</th><th className="num">vs prior</th><th className="num">Margin</th><th className="num">Returns</th><th className="num">Avail.</th><th className="num">Issues</th><th>Why it needs attention</th></tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.locationId} className={`clickable${filters.locationId === r.locationId ? ' selected' : ''}`} onClick={() => setFilters({ locationId: r.locationId })}>
                      <td>{i + 1}</td>
                      <td><strong>{r.name}</strong><div className="muted small">{r.region}, {r.manager}</div></td>
                      <td className="num">{usd(r.revenue)}</td>
                      <td className="num"><Delta value={r.revenueChangePct} suffix="%" /></td>
                      <td className="num">{pct(r.margin)} <Delta value={r.marginChangePts} suffix="" /></td>
                      <td className="num">{pct(r.returnRate)}</td>
                      <td className="num">{pct(r.availability)}</td>
                      <td className="num">{r.openIssues}{r.overdueIssues > 0 && <span className="bad"> ({r.overdueIssues} late)</span>}</td>
                      <td className="reasons">{r.reasons.length === 0 ? <span className="muted">No flags</span> : r.reasons.map((x) => <div key={x}>{x}</div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Status>
      </Card>
      {filters.locationId ? (
        <>
          <div className="toolbar">
            {(Object.keys(METRIC_LABEL) as MetricKey[]).map((m) => (
              <button key={m} className={`chip${metric === m ? ' on' : ''}`} onClick={() => setMetric(m)}>{METRIC_LABEL[m]}</button>
            ))}
            <span className="spacer" />
            <button className="btn" onClick={() => goto('plan')}>Build action plan</button>
          </div>
          <MetricDrilldown filters={filters} metric={metric} />
        </>
      ) : (
        <div className="notice">Select a store above to see the evidence behind its numbers.</div>
      )}
    </>
  );
}

export function ProductsPage({ filters }: PageProps) {
  const payload = filterPayload(filters);
  const state = useResolver<{ rows: ProductRow[] }>('products', payload, JSON.stringify(payload));
  return (
    <Card title="Product intelligence" subtitle="Ranked by revenue. Respects the store and category filters.">
      <Status state={state}>
        {({ rows }) => (
          <div className="scroll">
            <table className="table">
              <thead><tr><th>Product</th><th>Category</th><th className="num">Revenue</th><th className="num">vs prior</th><th className="num">Units</th><th className="num">Margin</th><th className="num">Returns</th><th className="num">Discount</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.sku}>
                    <td><strong>{r.name}</strong><div className="muted small">{r.sku}</div></td>
                    <td>{r.category}</td>
                    <td className="num">{usd(r.revenue)}</td>
                    <td className="num"><Delta value={r.priorRevenue ? ((r.revenue - r.priorRevenue) / r.priorRevenue) * 100 : null} suffix="%" /></td>
                    <td className="num">{r.units}</td>
                    <td className="num">{pct(r.margin)}</td>
                    <td className={`num ${(r.returnRate ?? 0) > 8 ? 'bad' : ''}`}>{pct(r.returnRate)}</td>
                    <td className={`num ${(r.discountRate ?? 0) > 10 ? 'bad' : ''}`}>{pct(r.discountRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Status>
    </Card>
  );
}

const STATUS_BADGE = { stockout: 'high', low: 'medium', overstock: 'info', ok: 'good' } as const;

export function InventoryPage({ filters }: PageProps) {
  const payload = filterPayload(filters);
  const state = useResolver<InventoryAnalysis>('inventory', payload, JSON.stringify(payload));
  const [showAll, setShowAll] = useState(false);
  return (
    <Status state={state}>
      {(inv) => {
        const rows = (showAll ? inv.items : inv.items.filter((i) => i.status !== 'ok')).slice(0, 80);
        const c = inv.summary.counts;
        return (
          <>
            <div className="kpis small">
              <Kpi color="red" label="Out of stock" value={String(c.stockout)} />
              <Kpi color="amber" label="Low stock" value={String(c.low)} />
              <Kpi color="blue" label="Overstock" value={String(c.overstock)} sub={usd(inv.summary.overstockExcessValue, true) + ' excess cost'} />
              <Kpi color="purple" label="Sales at stake (7 days)" value={usd(inv.summary.lowStockRevenue7d, true)} sub="estimate" />
            </div>
            <Card title="Inventory and fulfillment" subtitle={`As of ${inv.summary.asOf}. Velocity measured over the last ${inv.summary.velocityWindowDays} days on in-stock days.`} actions={<label className="inline"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show healthy items</label>}>
              <div className="scroll">
                <table className="table">
                  <thead><tr><th>Status</th><th>Product</th><th>Store</th><th className="num">On hand</th><th className="num">Inbound</th><th className="num">Units/day</th><th className="num">Days cover</th><th className="num">Order</th><th>Notes</th></tr></thead>
                  <tbody>
                    {rows.map((i) => (
                      <tr key={`${i.locationId}-${i.sku}`}>
                        <td><Badge kind={STATUS_BADGE[i.status]}>{i.status}</Badge></td>
                        <td><strong>{i.name}</strong><div className="muted small">{i.sku}, {i.category}</div></td>
                        <td>{i.locationName}</td>
                        <td className="num">{i.onHand}</td>
                        <td className="num">{i.inbound}</td>
                        <td className="num">{i.velocity ?? 'n/a'}</td>
                        <td className="num">{i.daysCover ?? 'n/a'}</td>
                        <td className="num">{i.recommendedQty > 0 ? <strong>{i.recommendedQty}</strong> : ''}</td>
                        <td className="small muted">{i.notes.join(' ')}</td>
                      </tr>
                    ))}
                    {rows.length === 0 && <tr><td colSpan={9} className="muted">Nothing flagged for the current filters.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="caveats">
                <strong>Missing data</strong>
                <ul>{inv.missingData.map((m) => <li key={m}>{m}</li>)}</ul>
              </div>
            </Card>
          </>
        );
      }}
    </Status>
  );
}
