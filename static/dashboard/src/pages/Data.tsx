import Papa from 'papaparse';
import { readSheet } from 'read-excel-file/universal';
import { useState } from 'react';
import { call, type Bootstrap, type ImportStatus, type SyncResult } from '../api';
import { Badge, Card, Status } from '../components';
import { useResolver } from '../hooks';
import { guessMapping, IMPORT_KINDS, IMPORT_SCHEMA, type ImportKind, type RowError } from '../../../../src/engine/importSchema';

type RawRow = Record<string, unknown>;

interface Parsed {
  fileName: string;
  headers: string[];
  rows: RawRow[];
}

const MAX_FILE_BYTES = 15 * 1024 * 1024;

async function parseFile(file: File): Promise<Parsed> {
  if (file.size > MAX_FILE_BYTES) throw new Error('File is larger than 15 MB. Export a shorter period.');
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'csv' || ext === 'txt') {
    return new Promise((resolve, reject) => {
      Papa.parse<RawRow>(file, {
        header: true,
        skipEmptyLines: 'greedy',
        transformHeader: (h) => h.trim(),
        complete: (r) => {
          const headers = (r.meta.fields ?? []).filter((h) => h !== '');
          if (headers.length === 0) return reject(new Error('The file has no header row.'));
          resolve({ fileName: file.name, headers, rows: r.data });
        },
        error: (e) => reject(new Error(e.message)),
      });
    });
  }
  if (ext === 'xlsx') {
    const data = await readSheet(file);
    if (data.length < 2) throw new Error('The first sheet needs a header row and at least one data row.');
    const headers = data[0].map((c, i) => (c === null || c === undefined || String(c).trim() === '' ? `Column ${i + 1}` : String(c).trim()));
    const rows = data.slice(1)
      .filter((r) => r.some((c) => c !== null && c !== undefined && String(c).trim() !== ''))
      .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? null])) as RawRow);
    return { fileName: file.name, headers, rows };
  }
  throw new Error('Use a .csv or .xlsx file. (Save older .xls files as .xlsx first.)');
}

/** Apply the column mapping and flatten spreadsheet dates. */
function mapRows(kind: ImportKind, rows: RawRow[], mapping: Record<string, string>): RawRow[] {
  const fields = IMPORT_SCHEMA[kind].fields;
  return rows.map((row) => {
    const out: RawRow = {};
    for (const f of fields) {
      const col = mapping[f.key];
      if (!col) continue;
      const v = row[col];
      out[f.key] = v instanceof Date ? v.toISOString().slice(0, 10) : v;
    }
    return out;
  });
}

interface ValidationSummary {
  accepted: number;
  rejected: number;
  errors: RowError[];
}

export function DataPage({ boot, onDataChanged }: { boot: Bootstrap; onDataChanged: () => Promise<void> }) {
  const status = useResolver<ImportStatus>('importStatus', undefined, 'import-status');
  const [kind, setKind] = useState<ImportKind>('sales');
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<ValidationSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const def = IMPORT_SCHEMA[kind];
  const missing = parsed ? def.fields.filter((f) => f.required && !mapping[f.key]) : [];

  const reset = () => {
    setParsed(null);
    setMapping({});
    setValidation(null);
    setError(null);
  };

  const onFile = async (file: File | undefined) => {
    reset();
    setDone(null);
    if (!file) return;
    setBusy('Reading file...');
    try {
      const p = await parseFile(file);
      if (p.rows.length === 0) throw new Error('The file has no data rows.');
      if (p.rows.length > def.maxRows) throw new Error(`${def.label} are limited to ${def.maxRows.toLocaleString('en-US')} rows (this file has ${p.rows.length.toLocaleString('en-US')}). Export a shorter period.`);
      setParsed(p);
      setMapping(guessMapping(kind, p.headers));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const validate = async () => {
    if (!parsed) return;
    setBusy('Validating...');
    setError(null);
    setValidation(null);
    try {
      const mapped = mapRows(kind, parsed.rows, mapping);
      const sum: ValidationSummary = { accepted: 0, rejected: 0, errors: [] };
      for (let i = 0; i < mapped.length; i += 1000) {
        const r = await call<ValidationSummary>('importValidate', { kind, rows: mapped.slice(i, i + 1000), firstRow: i + 2 });
        sum.accepted += r.accepted;
        sum.rejected += r.rejected;
        sum.errors.push(...r.errors);
        setProgress(`Checked ${Math.min(i + 1000, mapped.length).toLocaleString('en-US')} of ${mapped.length.toLocaleString('en-US')} rows`);
      }
      sum.errors = sum.errors.slice(0, 30);
      setValidation(sum);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const runImport = async () => {
    if (!parsed) return;
    setBusy('Importing...');
    setError(null);
    try {
      const mapped = mapRows(kind, parsed.rows, mapping);
      const importId = crypto.randomUUID();
      const size = def.chunkSize;
      let index = 0;
      for (let i = 0; i < mapped.length; i += size) {
        await call('importChunk', { kind, importId, index, firstRow: i + 2, rows: mapped.slice(i, i + size) });
        index++;
        setProgress(`Uploaded ${Math.min(i + size, mapped.length).toLocaleString('en-US')} of ${mapped.length.toLocaleString('en-US')} rows`);
      }
      await call('importFinalize', { kind, importId, fileName: parsed.fileName });
      setDone(`${def.label} imported from ${parsed.fileName}. ${boot.isAdmin ? 'Use "Switch to imported data" below to analyse it.' : 'A Jira administrator can switch the app to use it.'}`);
      reset();
      status.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const setMode = async (mode: 'sample' | 'imported') => {
    setBusy('Switching data...');
    setError(null);
    try {
      await call('saveSettings', { dataMode: mode });
      await onDataChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const clear = async (k: ImportKind) => {
    if (!window.confirm(`Delete the imported ${IMPORT_SCHEMA[k].label.toLowerCase()}? This cannot be undone.`)) return;
    setBusy('Deleting...');
    try {
      await call('importClear', { kind: k });
      status.reload();
      if (k === 'sales' && boot.settings.dataMode === 'imported') await onDataChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {boot.dataSource.warning && <div className="notice error">{boot.dataSource.warning}</div>}
      {error && <div className="notice error" role="alert">{error}</div>}
      {done && <div className="notice">{done}</div>}

      <Card
        title="Active data"
        subtitle={boot.dataSource.note}
        actions={
          boot.isAdmin ? (
            boot.settings.dataMode === 'sample' ? (
              <button className="btn" disabled={busy !== null || !status.data?.tables.sales} onClick={() => setMode('imported')} title={status.data?.tables.sales ? '' : 'Import sales first'}>Switch to imported data</button>
            ) : (
              <button className="btn ghost" disabled={busy !== null} onClick={() => setMode('sample')}>Switch to sample data</button>
            )
          ) : (
            <span className="muted small">Only Jira administrators can switch data sources.</span>
          )
        }
      >
        <Status state={status}>
          {(s) => (
            <>
              <table className="table compact">
                <thead><tr><th>Imported table</th><th className="num">Rows</th><th className="num">Rejected</th><th>Source</th><th>Imported</th><th /></tr></thead>
                <tbody>
                  {IMPORT_KINDS.map((k) => {
                    const m = s.tables[k];
                    return (
                      <tr key={k}>
                        <td>{IMPORT_SCHEMA[k].label}</td>
                        <td className="num">{m ? m.rows.toLocaleString('en-US') : '-'}</td>
                        <td className="num">{m ? m.rejected : '-'}</td>
                        <td>{m ? <>{m.fileName} <Badge kind={m.origin === 'shopify' ? 'info' : 'neutral'}>{m.origin}</Badge></> : <span className="muted">not imported</span>}</td>
                        <td>{m ? m.importedAt.slice(0, 16).replace('T', ' ') : ''}</td>
                        <td>{m && boot.isAdmin && <button className="btn ghost" disabled={busy !== null} onClick={() => clear(k)}>Delete</button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {boot.dataSource.quality.length > 0 && (
                <div className="caveats">
                  <strong>Data-quality notes for the active data</strong>
                  <ul>{boot.dataSource.quality.map((q) => <li key={q}>{q}</li>)}</ul>
                </div>
              )}
            </>
          )}
        </Status>
      </Card>

      <Card title="Import a file" subtitle="CSV or XLSX. Map your columns, check the validation, then import. Each import replaces that table.">
        <div className="form">
          <label className="field">What are you importing?
            <select value={kind} onChange={(e) => { setKind(e.target.value as ImportKind); reset(); setDone(null); }} disabled={busy !== null}>
              {IMPORT_KINDS.map((k) => <option key={k} value={k}>{IMPORT_SCHEMA[k].label}</option>)}
            </select>
            <span className="muted small">{def.description}</span>
          </label>
          <label className="field">File
            <input type="file" accept=".csv,.txt,.xlsx" disabled={busy !== null} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
            <span className="muted small">Up to {def.maxRows.toLocaleString('en-US')} rows and 15 MB. Dates as YYYY-MM-DD or M/D/YYYY.</span>
          </label>
        </div>
        {busy && <div className="notice">{busy} {progress}</div>}

        {parsed && (
          <>
            <h4>Map columns ({parsed.rows.length.toLocaleString('en-US')} rows in {parsed.fileName})</h4>
            <table className="table compact">
              <thead><tr><th>StorePulse field</th><th>Column in your file</th><th>First rows</th></tr></thead>
              <tbody>
                {def.fields.map((f) => {
                  const col = mapping[f.key] ?? '';
                  return (
                    <tr key={f.key}>
                      <td><strong>{f.label}</strong>{f.required && <span className="bad"> *</span>}<div className="muted small">{f.description}</div></td>
                      <td>
                        <select value={col} onChange={(e) => { setMapping({ ...mapping, [f.key]: e.target.value }); setValidation(null); }}>
                          <option value="">{f.required ? 'Select a column' : 'Not in my file'}</option>
                          {parsed.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                        </select>
                      </td>
                      <td className="small muted">{col ? parsed.rows.slice(0, 3).map((r) => String(r[col] instanceof Date ? (r[col] as Date).toISOString().slice(0, 10) : r[col] ?? '')).join(' | ') : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {missing.length > 0 && <div className="notice error">Map the required fields: {missing.map((m) => m.label).join(', ')}.</div>}
            <div className="toolbar">
              <button className="btn ghost" disabled={busy !== null || missing.length > 0} onClick={validate}>Check my data</button>
              <button className="btn" disabled={busy !== null || missing.length > 0 || (validation !== null && validation.accepted === 0)} onClick={runImport}>
                {validation ? `Import ${validation.accepted.toLocaleString('en-US')} valid rows` : 'Import'}
              </button>
              <button className="btn ghost" disabled={busy !== null} onClick={reset}>Cancel</button>
            </div>
            {validation && (
              <div className={`notice ${validation.rejected > 0 ? 'error' : ''}`}>
                {validation.accepted.toLocaleString('en-US')} rows are valid and {validation.rejected.toLocaleString('en-US')} will be skipped.
                {validation.errors.length > 0 && (
                  <table className="table compact">
                    <thead><tr><th>Row</th><th>Field</th><th>Problem</th></tr></thead>
                    <tbody>{validation.errors.map((e, i) => <tr key={i}><td>{e.row}</td><td>{e.field}</td><td>{e.message}</td></tr>)}</tbody>
                  </table>
                )}
              </div>
            )}
          </>
        )}
        <div className="caveats">
          <strong>How imports are treated</strong>
          <ul>
            <li>Invalid rows are skipped and reported. Missing or conflicting amounts are never filled in.</li>
            <li>Sales rows need a cost from the file or a products file. Rows without a cost are left out of totals and margin, and the app says how many.</li>
            <li>Import products for categories and standard cost, sales for revenue, returns for refunds, and inventory snapshots for availability.</li>
          </ul>
        </div>
      </Card>

      {boot.isAdmin && <ShopifyCard status={status.data?.shopify} reload={status.reload} onDataChanged={onDataChanged} />}

      <Card title="Import history">
        <Status state={status}>
          {(s) =>
            s.history.length === 0 ? (
              <p className="muted">No imports yet.</p>
            ) : (
              <table className="table compact">
                <thead><tr><th>When</th><th>Table</th><th>Source</th><th className="num">Rows</th><th className="num">Rejected</th></tr></thead>
                <tbody>
                  {s.history.slice(0, 20).map((h) => (
                    <tr key={`${h.kind}-${h.importId}`}>
                      <td>{h.importedAt.slice(0, 16).replace('T', ' ')}</td>
                      <td>{IMPORT_SCHEMA[h.kind].label}</td>
                      <td>{h.fileName}</td>
                      <td className="num">{h.rows.toLocaleString('en-US')}</td>
                      <td className="num">{h.rejected}</td>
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

function ShopifyCard({ status, reload, onDataChanged }: { status: ImportStatus['shopify'] | undefined; reload: () => void; onDataChanged: () => Promise<void> }) {
  const [mode, setMode] = useState<'token' | 'client_credentials'>('token');
  const [form, setForm] = useState({ shop: '', token: '', clientId: '', clientSecret: '' });
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [result, setResult] = useState<SyncResult | null>(null);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run('Saving...', async () => {
      await call('shopifySave', { mode, ...form });
      setForm({ shop: '', token: '', clientId: '', clientSecret: '' });
      setMsg({ ok: true, text: 'Credentials saved in encrypted app storage.' });
      reload();
    });
  const sync = () =>
    run('Syncing from Shopify...', async () => {
      const r = await call<SyncResult>('shopifySync', { days });
      setResult(r);
      setMsg({ ok: true, text: `Synced ${r.orders.toLocaleString('en-US')} orders from ${r.shop}. The app now uses the imported data.` });
      reload();
      await onDataChanged();
    });
  const disconnect = () =>
    run('Disconnecting...', async () => {
      await call('shopifyDisconnect');
      setResult(null);
      reload();
    });

  return (
    <Card title="Shopify connector" subtitle="Pulls orders, refunds, costs and stock levels from Shopify with the Admin API. Administrators only.">
      {status?.configured ? (
        <>
          <p>Connected to <strong>{status.shop}</strong> ({status.mode === 'token' ? 'access token' : 'client credentials'}).</p>
          <div className="toolbar">
            <label className="inline">Sync last
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[14, 30, 45, 60].map((d) => <option key={d} value={d}>{d} days</option>)}
              </select>
            </label>
            <button className="btn" disabled={busy !== null} onClick={sync}>Sync now</button>
            <button className="btn ghost" disabled={busy !== null} onClick={disconnect}>Disconnect</button>
          </div>
        </>
      ) : (
        <div className="form">
          <label className="field">Store domain
            <input value={form.shop} placeholder="my-store.myshopify.com" onChange={(e) => setForm({ ...form, shop: e.target.value })} />
          </label>
          <label className="field">Authentication
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="token">Admin API access token</option>
              <option value="client_credentials">App client ID and secret</option>
            </select>
          </label>
          {mode === 'token' ? (
            <label className="field">Access token
              <input type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
            </label>
          ) : (
            <>
              <label className="field">Client ID
                <input value={form.clientId} autoComplete="off" onChange={(e) => setForm({ ...form, clientId: e.target.value })} />
              </label>
              <label className="field">Client secret
                <input type="password" autoComplete="off" value={form.clientSecret} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} />
              </label>
            </>
          )}
          <div><button className="btn" disabled={busy !== null} onClick={save}>Save and connect</button></div>
        </div>
      )}
      {busy && <div className="notice">{busy}</div>}
      {msg && <div className={`notice ${msg.ok ? '' : 'error'}`}>{msg.text}</div>}
      {result && (
        <div className="caveats">
          <strong>Last sync</strong>
          <ul>
            <li>{Object.entries(result.tables).map(([k, n]) => `${n.toLocaleString('en-US')} ${k}`).join(', ')}</li>
            {result.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </div>
      )}
      <div className="caveats">
        <strong>Requirements</strong>
        <ul>
          <li>The Shopify app needs the scopes read_orders, read_products, read_inventory and read_locations. Orders older than 60 days need read_all_orders.</li>
          <li>Sync replaces the sales, returns, inventory, products and stores tables. Items without a cost in Shopify are left out of margin analysis.</li>
          <li>Credentials are kept in Forge secret storage and are never shown again or sent to the browser.</li>
        </ul>
      </div>
    </Card>
  );
}
