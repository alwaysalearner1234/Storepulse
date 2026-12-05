import { kvs } from '@forge/kvs';
import { buildImportedDataset, type Tables } from '../engine/buildDataset';
import {
  IMPORT_KINDS,
  IMPORT_SCHEMA,
  validateRows,
  type ImportKind,
  type RowError,
  type RowTypes,
} from '../engine/importSchema';
import type { Dataset } from '../engine/types';

/** Largest JSON value we write. Forge KVS rejects values over 240 KiB. */
const MAX_VALUE_BYTES = 230_000;

export interface TableMeta {
  importId: string;
  rows: number;
  rejected: number;
  chunks: number;
  importedAt: string;
  fileName: string;
  by: string;
  origin: 'file' | 'shopify';
}

export interface HistoryEntry extends TableMeta {
  kind: ImportKind;
}

interface StagePointer {
  importId: string;
  chunks: number;
  rows: number;
  rejected: number;
}

const metaKey = (k: ImportKind) => `data:meta:${k}`;
const chunkKey = (k: ImportKind, id: string, i: number) => `data:${k}:${id}:${i}`;
const stageKey = (k: ImportKind) => `data:stage:${k}`;
const HISTORY_KEY = 'data:history';

export class ImportError extends Error {}

function assertKind(kind: unknown): ImportKind {
  if (typeof kind !== 'string' || !(IMPORT_KINDS as string[]).includes(kind)) {
    throw new ImportError(`Unknown import type. Use one of: ${IMPORT_KINDS.join(', ')}.`);
  }
  return kind as ImportKind;
}

function assertId(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(id)) throw new ImportError('Invalid import id.');
  return id;
}

async function putChunk(kind: ImportKind, id: string, index: number, rows: unknown[]): Promise<void> {
  const size = JSON.stringify(rows).length;
  if (size > MAX_VALUE_BYTES) throw new ImportError('Chunk is too large to store. Reduce the number of rows per upload.');
  await kvs.set(chunkKey(kind, id, index), rows);
}

async function deleteChunks(kind: ImportKind, id: string, count: number): Promise<void> {
  await Promise.all(Array.from({ length: count }, (_, i) => kvs.delete(chunkKey(kind, id, i))));
}

async function pushHistory(entry: HistoryEntry): Promise<void> {
  const h = (await kvs.get<HistoryEntry[]>(HISTORY_KEY)) ?? [];
  await kvs.set(HISTORY_KEY, [entry, ...h].slice(0, 50));
}

export async function loadHistory(): Promise<HistoryEntry[]> {
  return (await kvs.get<HistoryEntry[]>(HISTORY_KEY)) ?? [];
}

export function newImportId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------ chunked upload ------------------------------ */

export interface ChunkResult {
  accepted: number;
  rejected: number;
  totalAccepted: number;
  errors: RowError[];
}

/** Validate and store one chunk of a file upload. Chunks must arrive in order. */
export async function writeChunk(input: {
  kind: unknown;
  importId: unknown;
  index: unknown;
  firstRow: unknown;
  rows: unknown;
}): Promise<ChunkResult> {
  const kind = assertKind(input.kind);
  const id = assertId(input.importId);
  const index = Number(input.index);
  const def = IMPORT_SCHEMA[kind];
  if (!Number.isInteger(index) || index < 0 || index > 200) throw new ImportError('Invalid chunk index.');
  if (!Array.isArray(input.rows)) throw new ImportError('Rows must be an array.');
  if (input.rows.length > def.chunkSize) throw new ImportError(`At most ${def.chunkSize} rows per chunk for ${kind}.`);
  const firstRow = Number.isInteger(Number(input.firstRow)) && Number(input.firstRow) > 0 ? Number(input.firstRow) : 1;

  let pointer: StagePointer;
  if (index === 0) {
    const previous = await kvs.get<StagePointer>(stageKey(kind));
    if (previous && previous.importId !== id) await deleteChunks(kind, previous.importId, previous.chunks);
    pointer = { importId: id, chunks: 0, rows: 0, rejected: 0 };
  } else {
    const p = await kvs.get<StagePointer>(stageKey(kind));
    if (!p || p.importId !== id || p.chunks !== index) throw new ImportError('Upload is out of sequence. Start the import again.');
    pointer = p;
  }

  const result = validateRows(kind, input.rows, firstRow);
  if (pointer.rows + result.rows.length > def.maxRows) {
    throw new ImportError(`${def.label} are limited to ${def.maxRows.toLocaleString('en-US')} rows. Split the file or reduce the date range.`);
  }
  await putChunk(kind, id, index, result.rows);
  pointer = { ...pointer, chunks: pointer.chunks + 1, rows: pointer.rows + result.rows.length, rejected: pointer.rejected + result.rejected };
  await kvs.set(stageKey(kind), pointer);
  return { accepted: result.rows.length, rejected: result.rejected, totalAccepted: pointer.rows, errors: result.errors.slice(0, 20) };
}

/** Make a staged upload the live table for its kind. */
export async function finalizeImport(input: { kind: unknown; importId: unknown; fileName: unknown }, by: string): Promise<TableMeta> {
  const kind = assertKind(input.kind);
  const id = assertId(input.importId);
  const p = await kvs.get<StagePointer>(stageKey(kind));
  if (!p || p.importId !== id) throw new ImportError('No staged upload found. Start the import again.');
  if (p.rows === 0) throw new ImportError('No valid rows were found, so nothing was imported.');
  return activate(kind, p, String(input.fileName ?? 'upload').slice(0, 120), by, 'file');
}

async function activate(kind: ImportKind, p: StagePointer, fileName: string, by: string, origin: 'file' | 'shopify'): Promise<TableMeta> {
  const old = await kvs.get<TableMeta>(metaKey(kind));
  const meta: TableMeta = { importId: p.importId, rows: p.rows, rejected: p.rejected, chunks: p.chunks, importedAt: new Date().toISOString(), fileName, by, origin };
  await kvs.set(metaKey(kind), meta);
  if (old && old.importId !== p.importId) await deleteChunks(kind, old.importId, old.chunks);
  await kvs.delete(stageKey(kind));
  await pushHistory({ ...meta, kind });
  return meta;
}

/** Replace a table with already-mapped rows (connector sync). Rows are still validated. */
export async function replaceTable(kind: ImportKind, rows: unknown[], fileName: string, by: string, origin: 'file' | 'shopify'): Promise<TableMeta> {
  const def = IMPORT_SCHEMA[kind];
  const result = validateRows(kind, rows, 1);
  if (result.rows.length === 0) throw new ImportError(`No valid ${kind} rows to store.`);
  if (result.rows.length > def.maxRows) {
    throw new ImportError(`${def.label} are limited to ${def.maxRows.toLocaleString('en-US')} rows (found ${result.rows.length}). Sync a shorter period.`);
  }
  const id = newImportId();
  let chunks = 0;
  for (let i = 0; i < result.rows.length; i += def.chunkSize) {
    await putChunk(kind, id, chunks++, result.rows.slice(i, i + def.chunkSize));
  }
  return activate(kind, { importId: id, chunks, rows: result.rows.length, rejected: result.rejected }, fileName, by, origin);
}

export async function clearTable(kind: unknown): Promise<void> {
  const k = assertKind(kind);
  const meta = await kvs.get<TableMeta>(metaKey(k));
  if (meta) {
    await deleteChunks(k, meta.importId, meta.chunks);
    await kvs.delete(metaKey(k));
  }
}

/* ------------------------------ reading ------------------------------ */

export async function loadStatus(): Promise<{ tables: Partial<Record<ImportKind, TableMeta>>; history: HistoryEntry[] }> {
  const entries = await Promise.all(IMPORT_KINDS.map(async (k) => [k, await kvs.get<TableMeta>(metaKey(k))] as const));
  const tables: Partial<Record<ImportKind, TableMeta>> = {};
  for (const [k, m] of entries) if (m) tables[k] = m;
  return { tables, history: await loadHistory() };
}

async function loadRows<K extends ImportKind>(kind: K, meta: TableMeta | undefined): Promise<Array<RowTypes[K]>> {
  if (!meta) return [];
  const parts = await Promise.all(Array.from({ length: meta.chunks }, (_, i) => kvs.get<Array<RowTypes[K]>>(chunkKey(kind, meta.importId, i))));
  return parts.flatMap((p) => p ?? []);
}

/** Build the analysis dataset from imported tables, or null when no sales have been imported. */
export async function loadImportedDataset(): Promise<{ ds: Dataset; origins: string[] } | null> {
  const { tables } = await loadStatus();
  if (!tables.sales) return null;
  const [sales, returns, inventory, products, locations] = await Promise.all([
    loadRows('sales', tables.sales),
    loadRows('returns', tables.returns),
    loadRows('inventory', tables.inventory),
    loadRows('products', tables.products),
    loadRows('locations', tables.locations),
  ]);
  const t: Tables = { sales, returns, inventory, products, locations };
  const ds = buildImportedDataset(t);
  const origins = [...new Set(Object.values(tables).map((m) => (m.origin === 'shopify' ? 'Shopify sync' : m.fileName)))];
  return { ds, origins };
}
