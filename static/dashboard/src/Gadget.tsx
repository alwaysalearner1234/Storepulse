import { view } from '@forge/bridge';
import { useState } from 'react';
import type { Bootstrap, Overview } from './api';
import { Status } from './components';
import { pct, signed, usd } from './format';
import { useResolver } from './hooks';

interface GadgetContext {
  extension: { entryPoint?: string; gadgetConfiguration?: { locationId?: string } };
}

/** Compact summary for Jira dashboards, with an edit view to pick a store. */
export function Gadget({ context }: { context: GadgetContext }) {
  return context.extension.entryPoint === 'edit' ? <Edit current={context.extension.gadgetConfiguration?.locationId ?? ''} /> : <Summary locationId={context.extension.gadgetConfiguration?.locationId ?? ''} />;
}

function Summary({ locationId }: { locationId: string }) {
  const payload = locationId ? { locationId } : {};
  const state = useResolver<Overview>('overview', payload, locationId || 'all');
  return (
    <div className="gadget">
      <Status state={state}>
        {(o) => (
          <>
            <div className="gadget-title">{locationId ? 'Store' : 'All stores'}, {o.range.from} to {o.range.to}</div>
            <div className="gadget-grid">
              <Tile label="Revenue" value={usd(o.kpis.revenue.value, true)} sub={o.kpis.revenue.changePct === null ? '' : signed(o.kpis.revenue.changePct, '%')} bad={(o.kpis.revenue.changePct ?? 0) < 0} />
              <Tile label="Gross margin" value={pct(o.kpis.grossMargin.value)} sub={o.kpis.grossMargin.changePts === null ? '' : signed(o.kpis.grossMargin.changePts, ' pts')} bad={(o.kpis.grossMargin.changePts ?? 0) < 0} />
              <Tile label="Inventory at risk" value={usd(o.inventory.valueAtRisk, true)} sub={`${o.inventory.flagged} items`} bad={false} />
              <Tile label="Alerts" value={String(o.alertCount)} sub={`${o.highAlertCount} high`} bad={o.highAlertCount > 0} />
            </div>
          </>
        )}
      </Status>
    </div>
  );
}

function Tile({ label, value, sub, bad }: { label: string; value: string; sub: string; bad: boolean }) {
  return (
    <div className="gadget-tile">
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
      <span className={`kpi-sub ${bad ? 'bad' : 'flat'}`}>{sub}</span>
    </div>
  );
}

function Edit({ current }: { current: string }) {
  const boot = useResolver<Bootstrap>('bootstrap', undefined, 'boot');
  const [store, setStore] = useState(current);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await view.submit({ locationId: store, refresh: 15 });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="gadget">
      <Status state={boot}>
        {(b) => (
          <div className="form">
            <label className="field">Store
              <select value={store} onChange={(e) => setStore(e.target.value)}>
                <option value="">All stores</option>
                {b.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
            <div><button className="btn" disabled={saving} onClick={save}>Save</button></div>
          </div>
        )}
      </Status>
    </div>
  );
}

