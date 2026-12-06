import { useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { call, type Bootstrap, type Forecast, type ForecastRow, type RenderedReport, type ReportView, type SnapshotMeta } from '../api';
import { Badge, Card, Delta, Status } from '../components';
import { pct, shortDate, usd } from '../format';
import { useResolver } from '../hooks';

const STATUS: Record<ForecastRow['status'], { label: string; kind: 'high' | 'medium' | 'good' | 'neutral' }> = {
  likely_miss: { label: 'Likely to miss', kind: 'high' },
  at_risk: { label: 'At risk', kind: 'medium' },
  on_track: { label: 'On track', kind: 'good' },
  no_target: { label: 'No target set', kind: 'neutral' },
  insufficient_data: { label: 'Not enough history', kind: 'neutral' },
};

export function ReportsPage({ boot }: { boot: Bootstrap }) {
  return (
    <>
      <ForecastCard boot={boot} />
      <ReportBuilder boot={boot} />
    </>
  );
}

function ForecastCard({ boot }: { boot: Bootstrap }) {
  const state = useResolver<Forecast>('forecast', {}, 'forecast');
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <Card title="Will stores hit their targets?" subtitle="Trend projection of weekly revenue for the next 4 weeks. An estimate with a range, not a certainty.">
      <Status state={state}>
        {(f) => {
          const sel = f.rows.find((r) => r.locationId === selected) ?? f.rows[0];
          return (
            <>
              <div className="scroll">
                <table className="table">
                  <thead><tr><th>Store</th><th>Status</th><th className="num">Weekly target</th><th className="num">Projected / week</th><th className="num">Range (80%)</th><th className="num">Trend / week</th><th className="num">Chance of miss</th></tr></thead>
                  <tbody>
                    {f.rows.map((r) => {
                      const avg = r.projections.length ? r.projections.reduce((s, p) => s + p.point, 0) / r.projections.length : null;
                      const lo = r.projections.length ? Math.min(...r.projections.map((p) => p.low)) : null;
                      const hi = r.projections.length ? Math.max(...r.projections.map((p) => p.high)) : null;
                      return (
                        <tr key={r.locationId} className={`clickable${sel?.locationId === r.locationId ? ' selected' : ''}`} onClick={() => setSelected(r.locationId)}>
                          <td><strong>{r.name}</strong><div className="muted small">{r.manager}</div></td>
                          <td><Badge kind={STATUS[r.status].kind}>{STATUS[r.status].label}</Badge></td>
                          <td className="num">{r.target === null ? 'not set' : usd(r.target)}</td>
                          <td className="num">{avg === null ? 'n/a' : usd(avg)}</td>
                          <td className="num">{lo === null ? 'n/a' : `${usd(lo)} to ${usd(hi)}`}</td>
                          <td className="num">{r.trendPerWeek === null ? 'n/a' : <Delta value={r.trendPerWeek / 1000} suffix="K" />}</td>
                          <td className="num">{r.missChance === null ? 'n/a' : `about ${Math.round(r.missChance * 10) * 10}%`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {sel && sel.projections.length > 0 && <ForecastChart row={sel} />}
              {f.rows.some((r) => r.target === null) && (
                <div className="notice">
                  {boot.isAdmin ? 'Set weekly revenue targets in Settings to see which stores may miss.' : 'Ask a Jira administrator to set weekly revenue targets in Settings.'}
                </div>
              )}
              <div className="caveats">
                <strong>Assumptions</strong>
                <ul>{f.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
              </div>
            </>
          );
        }}
      </Status>
    </Card>
  );
}

function ForecastChart({ row }: { row: ForecastRow }) {
  const last = row.history[row.history.length - 1];
  const data = [
    ...row.history.map((h) => ({ label: shortDate(h.weekStart), actual: h.revenue, forecast: undefined as number | undefined, range: undefined as [number, number] | undefined })),
    ...row.projections.map((p, i) => ({
      label: shortDate(p.weekStart),
      actual: undefined as number | undefined,
      forecast: p.point,
      range: [p.low, p.high] as [number, number],
      ...(i === 0 && last ? {} : {}),
    })),
  ];
  // Connect the forecast line to the last actual point.
  if (last) data[row.history.length - 1].forecast = last.revenue;
  return (
    <div className="chart">
      <h4>{row.name}: weekly revenue and projection</h4>
      <ResponsiveContainer width="100%" height={260}>
        <ComposedChart data={data}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" fontSize={12} />
          <YAxis fontSize={12} tickFormatter={(v: number) => usd(v, true)} width={56} domain={[0, 'auto']} />
          <Tooltip formatter={(v) => (Array.isArray(v) ? `${usd(Number(v[0]))} to ${usd(Number(v[1]))}` : usd(Number(v)))} />
          <Legend />
          <Area dataKey="range" name="80% range" stroke="none" fill="#12a89c" fillOpacity={0.18} isAnimationActive={false} />
          <Line dataKey="actual" name="Actual" stroke="#1d70b8" strokeWidth={2} dot />
          <Line dataKey="forecast" name="Projection" stroke="#12a89c" strokeWidth={2} strokeDasharray="5 4" dot={false} />
          {row.target !== null && <ReferenceLine y={row.target} stroke="#c43d3d" strokeDasharray="4 4" label={{ value: 'Target', fill: '#c43d3d', fontSize: 12, position: 'insideTopRight' }} />}
        </ComposedChart>
      </ResponsiveContainer>
      {row.note && <p className="muted small">{row.note}</p>}
    </div>
  );
}

function ReportBuilder({ boot }: { boot: Bootstrap }) {
  const [type, setType] = useState<'weekly' | 'monthly'>('weekly');
  const [locationId, setLocationId] = useState('');
  const [report, setReport] = useState<RenderedReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [recurring, setRecurring] = useState(false);
  const views = useResolver<ReportView[]>('reportViews', undefined, 'views');
  const snaps = useResolver<SnapshotMeta[]>('reportSnapshots', undefined, 'snaps');

  const generate = async (t = type, loc = locationId) => {
    setBusy(true);
    setError(null);
    try {
      setReport(await call<RenderedReport>('report', { type: t, locationId: loc }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openSnapshot = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      setReport(await call<RenderedReport>('reportSnapshot', { id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveView = async () => {
    setError(null);
    try {
      await call('saveReportView', { name, type, locationId, recurring });
      setName('');
      setRecurring(false);
      views.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const removeView = async (id: string) => {
    setError(null);
    try {
      await call('deleteReportView', { id });
      views.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <Card title="Reports" subtitle="Weekly (last 7 days) or monthly (last 28 days) operations report. Save a view to reuse it; recurring views are also generated every week.">
        <div className="toolbar">
          <label className="inline">Type
            <select value={type} onChange={(e) => setType(e.target.value as 'weekly' | 'monthly')}>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly (28 days)</option>
            </select>
          </label>
          <label className="inline">Store
            <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All stores</option>
              {boot.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <button className="btn" disabled={busy} onClick={() => generate()}>{busy ? 'Working...' : 'Generate report'}</button>
        </div>
        {error && <div className="notice error" role="alert">{error}</div>}
        <div className="toolbar">
          <input placeholder="Name this view to save it" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <label className="inline"><input type="checkbox" checked={recurring} onChange={(e) => setRecurring(e.target.checked)} /> Generate weekly</label>
          <button className="btn ghost" disabled={!name.trim()} onClick={saveView}>Save view</button>
        </div>
        <Status state={views}>
          {(list) =>
            list.length === 0 ? (
              <p className="muted small">No saved views yet.</p>
            ) : (
              <div className="chips">
                {list.map((v) => (
                  <span key={v.id} className="chip view">
                    <button className="linkish" onClick={() => { setType(v.type); setLocationId(v.locationId ?? ''); void generate(v.type, v.locationId ?? ''); }}>
                      {v.name}{v.recurring ? ' (weekly)' : ''}
                    </button>
                    <button className="linkish bad" aria-label={`Delete view ${v.name}`} onClick={() => removeView(v.id)}>x</button>
                  </span>
                ))}
              </div>
            )
          }
        </Status>
      </Card>

      {report && <ReportDocument r={report} />}

      <Card title="Scheduled snapshots" subtitle="Generated automatically each week without a user. Jira issue details are not included in snapshots.">
        <Status state={snaps}>
          {(list) =>
            list.length === 0 ? (
              <p className="muted">No snapshots yet. The first one is created within a week of installing or updating the app.</p>
            ) : (
              <table className="table compact">
                <thead><tr><th>Report</th><th>Period</th><th>Generated</th><th /></tr></thead>
                <tbody>
                  {list.map((s) => (
                    <tr key={s.id}>
                      <td>{s.name}</td>
                      <td>{s.period.from} to {s.period.to}</td>
                      <td>{s.generatedAt.slice(0, 16).replace('T', ' ')}</td>
                      <td><button className="btn ghost" onClick={() => openSnapshot(s.id)}>Open</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          }
        </Status>
      </Card>
    </>
  );
}

function ReportDocument({ r: { report: r, markdown } }: { r: RenderedReport }) {
  const [msg, setMsg] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setMsg('Copied.');
    } catch {
      setMsg('Copy is blocked here. Select the text below and copy it.');
    }
  };
  const download = () => {
    try {
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `storepulse-${r.type}-${r.period.to}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setMsg('Download is blocked here. Select the text below and copy it.');
    }
  };
  const k = r.kpis;
  return (
    <Card title={r.title} subtitle={`Period ${r.period.from} to ${r.period.to}. Source: ${r.dataSource}.`} actions={<span className="toolbar"><button className="btn ghost" onClick={copy}>Copy text</button><button className="btn ghost" onClick={download}>Download .md</button></span>}>
      {msg && <div className="notice">{msg}</div>}
      <div className="kpis small">
        <div className="kpi blue"><span className="kpi-label">Revenue</span><span className="kpi-value">{usd(k.revenue.value, true)}</span><span className="kpi-sub flat"><Delta value={k.revenue.changePct} suffix="%" /> vs prior</span></div>
        <div className="kpi purple"><span className="kpi-label">Gross margin</span><span className="kpi-value">{pct(k.grossMargin.value)}</span><span className="kpi-sub flat"><Delta value={k.grossMargin.changePts} suffix=" pts" /></span></div>
        <div className="kpi amber"><span className="kpi-label">Inventory at risk</span><span className="kpi-value">{usd(r.inventorySummary.valueAtRisk, true)}</span><span className="kpi-sub flat">{r.inventorySummary.flagged} flagged</span></div>
        <div className="kpi red"><span className="kpi-label">Open issues</span><span className="kpi-value">{r.issues.open}</span><span className="kpi-sub flat">{r.issues.overdue} overdue</span></div>
      </div>
      {r.findings.length > 0 && (
        <>
          <h4>What changed and why</h4>
          {r.findings.map((f) => (
            <article key={f.store} className="driver">
              <p><strong>{f.store}.</strong> {f.summary}</p>
              <ul>{f.drivers.map((d) => <li key={d.headline}>{d.headline}{d.estimatedImpact !== null ? ` (about ${usd(d.estimatedImpact)})` : ''}</li>)}</ul>
            </article>
          ))}
        </>
      )}
      {r.alerts.length > 0 && (
        <>
          <h4>Alerts</h4>
          <ul>{r.alerts.map((a) => <li key={a.id}><Badge kind={a.severity}>{a.severity}</Badge> {a.title}</li>)}</ul>
        </>
      )}
      {r.replenish.length > 0 && (
        <>
          <h4>Replenish first</h4>
          <ul>{r.replenish.map((i) => <li key={`${i.locationId}-${i.sku}`}>{i.name} at {i.locationName}: {i.onHand} on hand, order about {i.recommendedQty}</li>)}</ul>
        </>
      )}
      <details>
        <summary>Text version</summary>
        <textarea className="mdbox" readOnly value={markdown} rows={14} onFocus={(e) => e.currentTarget.select()} />
      </details>
      <div className="caveats"><strong>Caveats</strong><ul>{r.caveats.map((c) => <li key={c}>{c}</li>)}</ul></div>
    </Card>
  );
}
