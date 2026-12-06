import { rovo, showFlag } from '@forge/bridge';
import { useCallback, useEffect, useState } from 'react';
import { call, type AlertSummary, type Bootstrap, type Filters, type Settings } from './api';
import { Status } from './components';
import { addDays } from './format';
import { useResolver } from './hooks';
import { InventoryPage, OverviewPage, ProductsPage, StoresPage, type PageProps } from './pages/Analytics';
import { DataPage } from './pages/Data';
import { ReportsPage } from './pages/Reports';
import { AlertsPage, PlanPage, SettingsPage } from './pages/Operations';

const TABS = [
  ['overview', 'Executive overview'],
  ['stores', 'Store intelligence'],
  ['products', 'Product intelligence'],
  ['inventory', 'Inventory & fulfillment'],
  ['alerts', 'Alerts & operations'],
  ['plan', 'Insights & action plan'],
  ['reports', 'Reports & forecast'],
  ['data', 'Data & imports'],
  ['settings', 'Settings'],
] as const;

type Tab = (typeof TABS)[number][0];

export default function App() {
  const boot = useResolver<Bootstrap>('bootstrap', undefined, 'boot');
  return (
    <div className="app">
      <Status state={boot}>{(b) => <Shell initial={b} />}</Status>
    </div>
  );
}

function Shell({ initial }: { initial: Bootstrap }) {
  const [boot, setBoot] = useState(initial);
  const [tab, setTab] = useState<Tab>('overview');
  const [filters, setFiltersState] = useState<Filters>({
    from: initial.defaultRange.from,
    to: initial.defaultRange.to,
    locationId: '',
    category: '',
  });
  const [rovoMsg, setRovoMsg] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [summary, setSummary] = useState<AlertSummary | null>(null);

  // Notify about alert conditions that appeared since this user last looked.
  useEffect(() => {
    let cancelled = false;
    call<AlertSummary>('alertSummary')
      .then((s) => {
        if (cancelled) return;
        setSummary(s);
        if (s.newCount > 0) {
          const top = s.newItems.slice(0, 3).map((i) => `${i.title}${i.manager ? ` (manager: ${i.manager})` : ''}`).join('; ');
          showFlag({
            id: 'storepulse-new-alerts',
            type: s.newItems.some((i) => i.severity === 'high') ? 'warning' : 'info',
            title: `${s.newCount} new StorePulse alert${s.newCount > 1 ? 's' : ''}`,
            description: top,
            isAutoDismiss: false,
            actions: [{ text: 'View alerts', onClick: () => setTab('alerts') }],
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const setFilters = useCallback((patch: Partial<Filters>) => setFiltersState((f) => ({ ...f, ...patch })), []);

  // Keep the date inputs inside the data range and ordered.
  useEffect(() => {
    if (filters.from > filters.to) setFiltersState((f) => ({ ...f, from: f.to }));
  }, [filters.from, filters.to]);

  /** Reload bootstrap after the data source changes and reset filters to the new data range. */
  const refreshBoot = async () => {
    const b = await call<Bootstrap>('bootstrap');
    setBoot(b);
    setFiltersState({ from: b.defaultRange.from, to: b.defaultRange.to, locationId: '', category: '' });
    setDataVersion((v) => v + 1);
  };

  const preset = (days: number) => {
    const to = boot.dataRange.to;
    const from = addDays(to, -(days - 1));
    setFilters({ from: from < boot.dataRange.from ? boot.dataRange.from : from, to });
  };

  const askRovo = async () => {
    setRovoMsg(null);
    const store = boot.locations.find((l) => l.id === filters.locationId);
    const prompt = store ? `Why did ${store.name} revenue change recently?` : 'Which three stores need attention?';
    try {
      await rovo.open({ type: 'forge', agentKey: 'retail-analyst', agentName: 'Retail Analyst', prompt });
    } catch (e) {
      setRovoMsg(e instanceof Error ? e.message : 'Could not open Rovo chat. Open Rovo from the top navigation and choose Retail Analyst.');
    }
  };

  const pageProps: PageProps = { filters, boot, setFilters, goto: (t) => setTab(t as Tab) };
  const days = Math.round((Date.parse(filters.to) - Date.parse(filters.from)) / 86_400_000) + 1;

  return (
    <>
      <header className="masthead">
        <div className="brand">STORE<span>PULSE</span><small>Retail business intelligence</small></div>
        <button className="btn rovo" onClick={askRovo}>Ask Retail Analyst</button>
      </header>
      {rovoMsg && <div className="notice error">{rovoMsg}</div>}
      <nav className="tabs" aria-label="StorePulse sections">
        {TABS.map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)} aria-current={tab === id ? 'page' : undefined}>{label}{id === 'alerts' && summary && summary.openHigh > 0 && <span className="nav-badge" title="Unacknowledged high-severity alerts">{summary.openHigh}</span>}</button>
        ))}
      </nav>
      {boot.dataSource.warning && tab !== 'data' && <div className="notice error">{boot.dataSource.warning}</div>}
      {tab !== 'settings' && tab !== 'data' && tab !== 'reports' && (
        <div className="filters" role="group" aria-label="Filters">
          <label>From <input type="date" value={filters.from} min={boot.dataRange.from} max={filters.to} onChange={(e) => e.target.value && setFilters({ from: e.target.value })} /></label>
          <label>To <input type="date" value={filters.to} min={filters.from} max={boot.dataRange.to} onChange={(e) => e.target.value && setFilters({ to: e.target.value })} /></label>
          <span className="presets">
            {[7, 14, 28, 56].map((d) => <button key={d} className={`chip${days === d && filters.to === boot.dataRange.to ? ' on' : ''}`} onClick={() => preset(d)}>{d}d</button>)}
          </span>
          <label>Store
            <select value={filters.locationId} onChange={(e) => setFilters({ locationId: e.target.value })}>
              <option value="">All stores</option>
              {boot.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <label>Category
            <select value={filters.category} onChange={(e) => setFilters({ category: e.target.value })}>
              <option value="">All categories</option>
              {boot.categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <span className="muted small">Compared with the {days} days before {filters.from}</span>
        </div>
      )}
      <main key={dataVersion}>
        {tab === 'overview' && <OverviewPage {...pageProps} />}
        {tab === 'stores' && <StoresPage {...pageProps} />}
        {tab === 'products' && <ProductsPage {...pageProps} />}
        {tab === 'inventory' && <InventoryPage {...pageProps} />}
        {tab === 'alerts' && <AlertsPage {...pageProps} />}
        {tab === 'plan' && <PlanPage {...pageProps} />}
        {tab === 'reports' && <ReportsPage boot={boot} />}
        {tab === 'data' && <DataPage boot={boot} onDataChanged={refreshBoot} />}
        {tab === 'settings' && <SettingsPage boot={boot} onSaved={(s: Settings) => setBoot({ ...boot, settings: s })} />}
      </main>
      <footer className="foot">
        Data source: {boot.dataSource.note} Covers {boot.dataRange.from} to {boot.dataRange.to}. Recommendations are advisory; managers decide.
      </footer>
    </>
  );
}
