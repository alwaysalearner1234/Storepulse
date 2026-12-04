import type { ReactNode } from 'react';
import type { MetricAnalysis } from './api';
import type { Async } from './hooks';
import { pct, signed, tone, usd } from './format';

export function Status<T>({ state, children }: { state: Async<T>; children: (data: T) => ReactNode }) {
  if (state.error) return <div className="notice error" role="alert">{state.error}</div>;
  if (!state.data) return <div className="notice">Loading...</div>;
  return (
    <div className={state.loading ? 'stale' : undefined} aria-busy={state.loading}>
      {children(state.data)}
    </div>
  );
}

export function Card({ title, subtitle, actions, children }: { title?: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <p className="muted small">{subtitle}</p>}
          </div>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function Kpi(props: {
  label: string;
  value: string;
  sub?: string;
  subTone?: 'good' | 'bad' | 'flat';
  color: 'blue' | 'purple' | 'amber' | 'red' | 'green';
  onClick?: () => void;
  selected?: boolean;
}) {
  const body = (
    <>
      <span className="kpi-label">{props.label}</span>
      <span className="kpi-value">{props.value}</span>
      {props.sub && <span className={`kpi-sub ${props.subTone ?? 'flat'}`}>{props.sub}</span>}
    </>
  );
  const cls = `kpi ${props.color}${props.selected ? ' selected' : ''}`;
  return props.onClick ? (
    <button type="button" className={cls} onClick={props.onClick} aria-pressed={props.selected}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Badge({ kind, children }: { kind: 'high' | 'medium' | 'low' | 'good' | 'info' | 'neutral'; children: ReactNode }) {
  return <span className={`badge ${kind}`}>{children}</span>;
}

export function Delta({ value, suffix, invert }: { value: number | null | undefined; suffix: string; invert?: boolean }) {
  return <span className={`delta ${tone(value, invert)}`}>{signed(value, suffix)}</span>;
}

export function EvidenceList({ items }: { items: Array<{ label: string; value: string; source: string }> }) {
  if (items.length === 0) return null;
  return (
    <ul className="evidence">
      {items.map((e, i) => (
        <li key={i}>
          <span className="ev-label">{e.label}</span>
          <span className="ev-value">{e.value}</span>
          <span className="ev-source">Source: {e.source}</span>
        </li>
      ))}
    </ul>
  );
}

const CONF: Record<string, 'good' | 'medium' | 'low'> = { high: 'good', medium: 'medium', low: 'low' };

/** Evidence-backed explanation of a metric change. */
export function AnalysisView({ a }: { a: MetricAnalysis }) {
  const money = a.metric === 'revenue';
  return (
    <div className="analysis">
      <p className="lead">{a.summary}</p>
      {a.drivers.length === 0 && <p className="muted">No contributing factor exceeded the detection thresholds for this period.</p>}
      {a.drivers.map((d) => (
        <article key={d.id} className="driver">
          <header>
            <h4>{d.headline}</h4>
            <span className="driver-meta">
              {d.estimatedImpact !== null && <strong className={d.estimatedImpact < 0 ? 'bad' : 'good'}>{usd(d.estimatedImpact)} est.</strong>}
              <Badge kind={CONF[d.confidence]}>{d.confidence} confidence</Badge>
            </span>
          </header>
          <p>{d.detail}</p>
          {d.records.length > 0 && <RecordsTable rows={d.records} />}
          <details>
            <summary>Evidence ({d.evidence.length})</summary>
            <EvidenceList items={d.evidence} />
          </details>
        </article>
      ))}
      {a.byCategory.length > 0 && (
        <details>
          <summary>By category</summary>
          <table className="table compact">
            <thead>
              <tr><th>Category</th><th className="num">Current</th><th className="num">Prior</th><th className="num">Change</th></tr>
            </thead>
            <tbody>
              {a.byCategory.map((c) => (
                <tr key={c.category}>
                  <td>{c.category}</td>
                  <td className="num">{money ? usd(c.current) : pct(c.current)}</td>
                  <td className="num">{money ? usd(c.prior) : pct(c.prior)}</td>
                  <td className="num"><Delta value={c.delta} suffix={money ? '' : ' pts'} invert={a.metric === 'return_rate'} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      <div className="caveats">
        <strong>Caveats and assumptions</strong>
        <ul>
          {[...a.caveats, ...a.assumptions].map((c, i) => <li key={i}>{c}</li>)}
        </ul>
      </div>
    </div>
  );
}

function RecordsTable({ rows }: { rows: Array<Record<string, string | number>> }) {
  const cols = Object.keys(rows[0]);
  const label = (c: string) => c.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase());
  return (
    <table className="table compact">
      <thead>
        <tr>{cols.map((c) => <th key={c}>{label(c)}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>{cols.map((c) => <td key={c} className={typeof r[c] === 'number' ? 'num' : undefined}>{r[c]}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}
