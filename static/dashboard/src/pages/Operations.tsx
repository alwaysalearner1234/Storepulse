import { useEffect, useState } from 'react';
import { call, filterPayload, type ActionPlan, type AlertRow, type Bootstrap, type CreateResult, type IssueRow, type PlaybookResult, type Settings, type TaskLogEntry, type TaskPreview } from '../api';
import { Badge, Card, EvidenceList, Status } from '../components';
import { useResolver } from '../hooks';
import type { PageProps } from './Analytics';

export function AlertsPage({ filters }: PageProps) {
  const payload = filterPayload(filters);
  const key = JSON.stringify(payload);
  const alerts = useResolver<AlertRow[]>('alerts', payload, key);
  const issues = useResolver<IssueRow[]>('issues', payload, key);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const ack = async (id: string) => {
    setBusy(id);
    setErr(null);
    try {
      await call('acknowledgeAlert', { alertKey: id });
      alerts.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card title="Alerts" subtitle="Created when a configured threshold is crossed in the selected period. Every alert lists its evidence.">
        {err && <div className="notice error">{err}</div>}
        <Status state={alerts}>
          {(list) =>
            list.length === 0 ? (
              <p className="muted">No thresholds were crossed for these filters.</p>
            ) : (
              <div className="alerts">
                {list.map((a) => (
                  <article key={a.id} className={`alert ${a.severity}${a.status === 'acknowledged' ? ' acked' : ''}`}>
                    <header>
                      <div>
                        <Badge kind={a.severity}>{a.severity}</Badge> <strong>{a.title}</strong>
                      </div>
                      {a.status === 'acknowledged' ? (
                        <span className="muted small">Acknowledged</span>
                      ) : (
                        <button className="btn ghost" disabled={busy === a.key} onClick={() => ack(a.key)}>Acknowledge</button>
                      )}
                    </header>
                    <p>{a.message}</p>
                    <p className="muted small">
                      Rule: {a.metric}. Observed {a.observed}{a.unit === 'count' ? '' : a.unit === '%' ? '%' : ' pts'} against threshold {a.threshold}{a.unit === 'count' ? '' : a.unit === '%' ? '%' : ' pts'}. Period {a.period.from} to {a.period.to}. Alert id {a.id}.
                    </p>
                    <details><summary>Evidence ({a.evidence.length})</summary><EvidenceList items={a.evidence} /></details>
                  </article>
                ))}
              </div>
            )
          }
        </Status>
      </Card>
      <Card title="Operational intelligence" subtitle="Issues linked to stores, with owner, due date and status. Jira issues created by StorePulse appear here live.">
        <Status state={issues}>
          {(rows) => (
            <div className="scroll">
              <table className="table">
                <thead><tr><th>Issue</th><th>Store</th><th>Category</th><th>Priority</th><th>Owner</th><th>Due</th><th>Status</th><th>Source</th></tr></thead>
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.key} className={i.overdue && i.open ? 'late' : undefined}>
                      <td><strong>{i.key}</strong><div className="small">{i.summary}</div></td>
                      <td>{i.locationName}</td>
                      <td>{i.category}</td>
                      <td><Badge kind={i.priority === 'High' ? 'high' : i.priority === 'Medium' ? 'medium' : 'low'}>{i.priority}</Badge></td>
                      <td>{i.owner}</td>
                      <td>{i.dueDate === '9999-12-31' ? 'none' : i.dueDate}{i.overdue && i.open && <span className="bad"> overdue</span>}</td>
                      <td>{i.status}</td>
                      <td>{i.source === 'jira' ? <Badge kind="info">Jira</Badge> : <Badge kind="neutral">sample</Badge>}</td>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={8} className="muted">No issues for these filters.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </Status>
      </Card>
    </>
  );
}

export function PlanPage({ filters, boot, setFilters }: PageProps) {
  const payload = filterPayload(filters);
  const state = useResolver<ActionPlan>('plan', payload, JSON.stringify(payload), Boolean(filters.locationId));
  const log = useResolver<TaskLogEntry[]>('taskLog', undefined, 'log');
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState(false);

  useEffect(() => {
    if (state.data) setSelected(state.data.actions.map((a) => a.id));
  }, [state.data]);

  if (!filters.locationId) {
    return (
      <Card title="Recommendations and action plan" subtitle="Choose a store to build a prioritized recovery plan.">
        <div className="chips">
          {boot.locations.map((l) => (
            <button key={l.id} className="chip" onClick={() => setFilters({ locationId: l.id })}>{l.name}</button>
          ))}
        </div>
      </Card>
    );
  }

  return (
    <>
      <Status state={state}>
        {(plan) => (
          <Card
            title={`Recovery plan: ${plan.locationName}`}
            subtitle={`Period ${plan.period.from} to ${plan.period.to}. Recommendations are advisory.`}
            actions={<button className="btn" disabled={selected.length === 0} onClick={() => setReview(true)}>Review and create Jira tasks ({selected.length})</button>}
          >
            {plan.actions.length === 0 && <p className="muted">No actions are recommended for this store in this period.</p>}
            {plan.actions.map((a, idx) => (
              <article key={a.id} className="action">
                <header>
                  <label>
                    <input type="checkbox" checked={selected.includes(a.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, a.id] : selected.filter((x) => x !== a.id))} />{' '}
                    <strong>{idx + 1}. {a.title}</strong>
                  </label>
                  <Badge kind={a.priority === 'High' ? 'high' : 'medium'}>{a.priority}</Badge>
                </header>
                <p>{a.rationale}</p>
                <dl className="facts">
                  <dt>Suggested owner</dt><dd>{a.ownerHint}</dd>
                  <dt>Due in</dt><dd>{a.dueInDays} days</dd>
                  <dt>How we will know it worked</dt><dd>{a.successMeasure}</dd>
                  {a.relatedIssueKeys.length > 0 && (<><dt>Related issues</dt><dd>{a.relatedIssueKeys.join(', ')}</dd></>)}
                </dl>
                <details><summary>Evidence ({a.evidence.length})</summary><EvidenceList items={a.evidence} /></details>
              </article>
            ))}
            <div className="caveats"><strong>Caveats</strong><ul>{plan.caveats.map((c) => <li key={c}>{c}</li>)}</ul></div>
            {review && (
              <ReviewDialog
                boot={boot}
                filters={filters}
                actionIds={selected}
                onClose={() => setReview(false)}
                onCreated={() => log.reload()}
              />
            )}
          </Card>
        )}
      </Status>
      <PlaybooksCard topics={state.data?.actions.map((a) => PLAYBOOK_TOPIC[a.kind]) ?? []} />
      <Card title="Tasks created by StorePulse" subtitle="Audit log of approved follow-up work.">
        <Status state={log}>
          {(rows) =>
            rows.length === 0 ? (
              <p className="muted">No tasks created yet.</p>
            ) : (
              <table className="table compact">
                <thead><tr><th>Issue</th><th>Summary</th><th>Created</th></tr></thead>
                <tbody>
                  {[...rows].reverse().slice(0, 15).map((r) => (
                    <tr key={r.issueKey}><td><strong>{r.issueKey}</strong></td><td>{r.summary}</td><td>{r.createdAt.slice(0, 16).replace('T', ' ')}</td></tr>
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

const PLAYBOOK_TOPIC: Record<string, string> = {
  replenish: 'replenishment',
  pricing: 'markdown',
  returns: 'returns',
  supplier_cost: 'supplier',
  escalate_issues: 'escalation',
};

function PlaybooksCard({ topics }: { topics: string[] }) {
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [started, setStarted] = useState(false);
  const payload = { query: submitted };
  const res = useResolver<PlaybookResult>('playbooks', payload, JSON.stringify(payload), started);
  const search = (q: string) => {
    setQuery(q);
    setSubmitted(q);
    setStarted(true);
  };
  return (
    <Card title="Related playbooks" subtitle="Approved Confluence procedures. Only pages you can view, with the configured playbook label, are shown.">
      <div className="toolbar">
        <input value={query} placeholder="Topic, for example replenishment" maxLength={80} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search(query)} />
        <button className="btn ghost" onClick={() => search(query)}>Search</button>
        {[...new Set(topics)].map((t) => <button key={t} className="chip" onClick={() => search(t)}>{t}</button>)}
      </div>
      {started && (
        <Status state={res}>
          {(r) =>
            !r.available ? (
              <div className="notice">{r.message}</div>
            ) : r.playbooks.length === 0 ? (
              <p className="muted">No playbooks found with the label "{r.label}"{r.query ? ` matching "${r.query}"` : ''}. Add the label to approved procedure pages in Confluence.</p>
            ) : (
              <ul className="playbooks">
                {r.playbooks.map((p) => (
                  <li key={p.url || p.title}>
                    {p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer">{p.title}</a> : <strong>{p.title}</strong>}
                    {p.space && <span className="muted small"> in {p.space}</span>}
                    {p.excerpt && <div className="small muted">{p.excerpt}</div>}
                  </li>
                ))}
              </ul>
            )
          }
        </Status>
      )}
    </Card>
  );
}

function ReviewDialog(props: { boot: Bootstrap; filters: PageProps['filters']; actionIds: string[]; onClose: () => void; onCreated: () => void }) {
  const [projectKey, setProjectKey] = useState(props.boot.settings.jiraProjectKey);
  const projects = useResolver<Array<{ key: string; name: string }>>('projects', undefined, 'projects');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CreateResult | null>(null);
  const base = filterPayload(props.filters, { actionIds: props.actionIds.join(','), projectKey });
  const preview = useResolver<TaskPreview>('previewTasks', base, JSON.stringify(base));

  const approve = async () => {
    setCreating(true);
    setError(null);
    try {
      const r = await call<CreateResult>('createTasks', base);
      setResult(r);
      props.onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Review Jira tasks">
      <div className="dialog">
        <h3>{result ? 'Tasks created' : 'Approve Jira tasks'}</h3>
        {result ? (
          <>
            <ul>{result.created.map((c) => <li key={c.key}><strong>{c.key}</strong> {c.summary}</li>)}</ul>
            {result.failures.map((f) => <div key={f.actionId} className="notice error">{f.actionId}: {f.error}</div>)}
            <p className="muted small">Project {result.projectKey}. Created as you, with the labels storepulse and the store name.</p>
            <div className="dialog-actions"><button className="btn" onClick={props.onClose}>Done</button></div>
          </>
        ) : (
          <>
            <label className="field">Jira project
              {projects.data && projects.data.length > 0 ? (
                <select value={projectKey} onChange={(e) => setProjectKey(e.target.value)}>
                  <option value="">Select a project</option>
                  {projects.data.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
                </select>
              ) : (
                <input value={projectKey} onChange={(e) => setProjectKey(e.target.value.toUpperCase())} placeholder="e.g. OPS" maxLength={10} />
              )}
            </label>
            <Status state={preview}>
              {(p) => (
                <table className="table compact">
                  <thead><tr><th>Task to create</th><th>Priority</th><th>Suggested owner</th></tr></thead>
                  <tbody>{p.tasks.map((t) => <tr key={t.actionId}><td>{t.summary}</td><td>{t.priority}</td><td>{t.owner}</td></tr>)}</tbody>
                </table>
              )}
            </Status>
            <p className="muted small">Nothing is created until you press Approve. Tasks are created with your Jira permissions.</p>
            {error && <div className="notice error">{error}</div>}
            <div className="dialog-actions">
              <button className="btn ghost" onClick={props.onClose}>Cancel</button>
              <button className="btn" disabled={creating || !projectKey || !preview.data || preview.data.tasks.length === 0} onClick={approve}>{creating ? 'Creating...' : 'Approve and create'}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const FIELDS: Array<{ key: keyof Settings; label: string; hint: string; step?: number }> = [
  { key: 'revenueDropAlertPct', label: 'Revenue drop alert (%)', hint: 'Alert when store revenue falls at least this much vs the prior period.' },
  { key: 'marginDropAlertPts', label: 'Margin drop alert (points)', hint: 'Alert when gross margin falls at least this many points.', step: 0.1 },
  { key: 'returnRateAlertPct', label: 'Return rate alert (% of net sales)', hint: 'Alert when refunds exceed this share of net sales.', step: 0.5 },
  { key: 'discountDepthAlertPct', label: 'Discount depth alert (% of gross)', hint: 'Alert when discounts exceed this share of gross sales.', step: 0.5 },
  { key: 'availabilityTargetPct', label: 'Availability target (%)', hint: 'Alert when in-stock availability falls below this.' },
  { key: 'marginTargetPct', label: 'Gross margin target (%)', hint: 'Stores below this are flagged in the attention ranking.' },
  { key: 'lowStockDays', label: 'Low stock (days of cover)', hint: 'Below this many days of cover an item is low stock.' },
  { key: 'overstockDays', label: 'Overstock (days of cover)', hint: 'Above this many days of cover an item is overstocked.' },
  { key: 'targetCoverDays', label: 'Replenishment target (days of cover)', hint: 'Order quantities aim for this much cover.' },
  { key: 'alertWindowDays', label: 'Alert window (days)', hint: 'Period used by alerts that are not tied to a selected range.' },
];

export function SettingsPage({ boot, onSaved }: { boot: Bootstrap; onSaved: (s: Settings) => void }) {
  const [form, setForm] = useState<Settings>(boot.settings);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const projects = useResolver<Array<{ key: string; name: string }>>('projects', undefined, 'projects');

  const suggest = async () => {
    try {
      const t = await call<Record<string, number>>('suggestTargets');
      setForm({ ...form, weeklyRevenueTargets: t });
      setMsg({ ok: true, text: 'Targets filled from each store\'s average weekly revenue over the last 8 weeks. Edit them, then save.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const saved = await call<Settings>('saveSettings', form as unknown as Record<string, unknown>);
      onSaved(saved);
      setMsg({ ok: true, text: 'Settings saved.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Targets and thresholds" subtitle={boot.isAdmin ? 'These drive alerts, rankings and inventory flags.' : 'Read only. Only Jira administrators can change settings.'}>
      <div className="form">
        {FIELDS.map((f) => (
          <label key={f.key} className="field">
            {f.label}
            <input type="number" step={f.step ?? 1} disabled={!boot.isAdmin} value={form[f.key] as number} onChange={(e) => setForm({ ...form, [f.key]: Number(e.target.value) })} />
            <span className="muted small">{f.hint}</span>
          </label>
        ))}
        <label className="field">Default Jira project for follow-up tasks
          {projects.data && projects.data.length > 0 ? (
            <select disabled={!boot.isAdmin} value={form.jiraProjectKey} onChange={(e) => setForm({ ...form, jiraProjectKey: e.target.value })}>
              <option value="">Ask each time</option>
              {projects.data.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
            </select>
          ) : (
            <input disabled={!boot.isAdmin} value={form.jiraProjectKey} maxLength={10} onChange={(e) => setForm({ ...form, jiraProjectKey: e.target.value.toUpperCase() })} />
          )}
        </label>
        <label className="field">Confluence playbook label
          <input disabled={!boot.isAdmin} value={form.playbookLabel} maxLength={50} onChange={(e) => setForm({ ...form, playbookLabel: e.target.value })} />
          <span className="muted small">Pages with this label count as approved playbooks.</span>
        </label>
        <label className="field">Issue type for follow-up tasks
          <input disabled={!boot.isAdmin} value={form.jiraIssueType} maxLength={60} onChange={(e) => setForm({ ...form, jiraIssueType: e.target.value })} />
        </label>
      </div>
      <h4>Weekly revenue targets</h4>
      <p className="muted small">Used by the forecast to judge which stores may miss. Leave blank for no target.</p>
      <table className="table compact">
        <thead><tr><th>Store</th><th className="num">Weekly revenue target ($)</th></tr></thead>
        <tbody>
          {boot.locations.map((l) => (
            <tr key={l.id}>
              <td>{l.name}</td>
              <td className="num">
                <input type="number" min={0} step={1000} disabled={!boot.isAdmin} value={form.weeklyRevenueTargets[l.id] ?? ''} onChange={(e) => setForm({ ...form, weeklyRevenueTargets: { ...form.weeklyRevenueTargets, [l.id]: e.target.value === '' ? 0 : Number(e.target.value) } })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {boot.isAdmin && <button className="btn ghost" type="button" onClick={suggest}>Fill with each store's recent weekly average</button>}
      {msg && <div className={`notice ${msg.ok ? '' : 'error'}`}>{msg.text}</div>}
      {boot.isAdmin && <button className="btn" disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save settings'}</button>}
      <div className="caveats">
        <strong>Data lineage and metric definitions</strong>
        <ul>
          <li>Source: {boot.dataSource.note} Data covers {boot.dataRange.from} to {boot.dataRange.to}.</li>
          <li>Revenue = net sales after discounts minus refunds.</li>
          <li>Gross margin = (revenue minus cost of goods) / revenue. Returned units are assumed restocked.</li>
          <li>Return rate = refunds / net sales. Discount depth = discounts / gross sales.</li>
          <li>Availability = share of store-SKU days with stock on hand at end of day.</li>
          <li>Inventory at risk = estimated next-7-day sales for low and out-of-stock items, plus the cost of units above target cover for overstocked items.</li>
        </ul>
      </div>
    </Card>
  );
}
