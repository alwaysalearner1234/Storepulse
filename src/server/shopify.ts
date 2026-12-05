import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { addDays, todayUtc } from '../engine/dates';
import {
  mapShopify,
  type ShopifyInventoryItem,
  type ShopifyLevel,
  type ShopifyLocation,
  type ShopifyOrder,
  type ShopifyProduct,
} from '../engine/shopifyMap';
import { clearTable, ImportError, replaceTable, type TableMeta } from './dataStore';

/** Latest stable Shopify API version at the time of writing. Shopify falls forward if it is retired. */
const API_VERSION = '2026-10';
const CONFIG_KEY = 'shopify:config';
const SECRET_KEY = 'shopify:secret';
const TIME_BUDGET_MS = 21_000;
const MAX_PAGES = 20;

export interface ShopifyConfig {
  shop: string;
  mode: 'token' | 'client_credentials';
  clientId?: string;
  savedAt: string;
}

export const SHOP_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** Public view: never includes secrets. */
export async function getShopifyStatus(): Promise<{ configured: boolean; shop?: string; mode?: string; savedAt?: string }> {
  const cfg = await kvs.get<ShopifyConfig>(CONFIG_KEY);
  return cfg ? { configured: true, shop: cfg.shop, mode: cfg.mode, savedAt: cfg.savedAt } : { configured: false };
}

export async function saveShopifyConfig(input: Record<string, unknown>): Promise<void> {
  const shop = String(input.shop ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!SHOP_PATTERN.test(shop)) throw new ImportError('Enter the store domain, for example my-store.myshopify.com.');
  const mode = input.mode === 'client_credentials' ? 'client_credentials' : 'token';
  if (mode === 'token') {
    const token = String(input.token ?? '').trim();
    if (token.length < 10 || token.length > 200 || /\s/.test(token)) throw new ImportError('Enter the Admin API access token.');
    await kvs.setSecret(SECRET_KEY, JSON.stringify({ token }));
    await kvs.set(CONFIG_KEY, { shop, mode, savedAt: new Date().toISOString() } satisfies ShopifyConfig);
  } else {
    const clientId = String(input.clientId ?? '').trim();
    const clientSecret = String(input.clientSecret ?? '').trim();
    if (clientId.length < 8 || clientSecret.length < 8 || /\s/.test(clientId + clientSecret)) {
      throw new ImportError('Enter the app client ID and client secret.');
    }
    await kvs.setSecret(SECRET_KEY, JSON.stringify({ clientSecret }));
    await kvs.set(CONFIG_KEY, { shop, mode, clientId, savedAt: new Date().toISOString() } satisfies ShopifyConfig);
  }
}

export async function clearShopifyConfig(): Promise<void> {
  await kvs.delete(CONFIG_KEY);
  await kvs.deleteSecret(SECRET_KEY);
}

async function accessToken(cfg: ShopifyConfig): Promise<string> {
  const secret = await kvs.getSecret<string>(SECRET_KEY);
  if (!secret) throw new ImportError('Shopify credentials are missing. Save them again.');
  const parsed = JSON.parse(secret) as { token?: string; clientSecret?: string };
  if (cfg.mode === 'token') {
    if (!parsed.token) throw new ImportError('Shopify access token is missing.');
    return parsed.token;
  }
  const res = await api.fetch(`https://${cfg.shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: cfg.clientId, client_secret: parsed.clientSecret, grant_type: 'client_credentials' }),
  });
  if (!res.ok) throw new ImportError(`Shopify rejected the client credentials (HTTP ${res.status}).`);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new ImportError('Shopify did not return an access token.');
  return body.access_token;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Client {
  private start = Date.now();
  constructor(private shop: string, private token: string) {}

  private check() {
    if (Date.now() - this.start > TIME_BUDGET_MS) {
      throw new ImportError('The sync ran out of time. Try fewer days.');
    }
  }

  private async get(url: string, attempt = 0): Promise<{ body: unknown; next: string | null }> {
    this.check();
    const u = new URL(url);
    // Only ever talk to the configured shop (guards pagination links).
    if (u.protocol !== 'https:' || u.host !== this.shop) throw new ImportError('Unexpected Shopify URL.');
    const res = await api.fetch(url, { headers: { 'X-Shopify-Access-Token': this.token, Accept: 'application/json' } });
    if (res.status === 429 && attempt < 2) {
      await sleep(Math.min(Number(res.headers.get('retry-after') ?? 1) * 1000, 3000));
      return this.get(url, attempt + 1);
    }
    if (res.status === 401) throw new ImportError('Shopify rejected the access token (401). Check the token or client credentials.');
    if (res.status === 403) throw new ImportError('The Shopify app lacks a required access scope (read_orders, read_products, read_inventory, read_locations).');
    if (!res.ok) throw new ImportError(`Shopify returned HTTP ${res.status}.`);
    const link = res.headers.get('link') ?? '';
    const next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    return { body: await res.json(), next };
  }

  /** Follow cursor pagination, collecting `key` arrays. */
  async list<T>(path: string, key: string, maxPages = MAX_PAGES): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = `https://${this.shop}/admin/api/${API_VERSION}/${path}`;
    for (let page = 0; url && page < maxPages; page++) {
      const { body, next } = await this.get(url);
      out.push(...(((body as Record<string, unknown>)[key] as T[] | undefined) ?? []));
      url = next;
    }
    if (url) throw new ImportError('Too many records to sync at once. Try fewer days.');
    return out;
  }
}

const batches = <T>(arr: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

export interface SyncResult {
  shop: string;
  days: number;
  orders: number;
  tables: Record<string, number>;
  notes: string[];
  metas: Partial<Record<string, TableMeta>>;
}

/**
 * Pull recent orders, products, costs and stock from Shopify and replace the imported tables.
 * Shopify only exposes the last 60 days of orders unless the app has read_all_orders.
 */
export async function syncShopify(daysInput: unknown, by: string): Promise<SyncResult> {
  const cfg = await kvs.get<ShopifyConfig>(CONFIG_KEY);
  if (!cfg) throw new ImportError('Connect Shopify first.');
  const days = Math.min(Math.max(Math.floor(Number(daysInput) || 28), 7), 60);
  const client = new Client(cfg.shop, await accessToken(cfg));
  const since = `${addDays(todayUtc(), -days)}T00:00:00Z`;

  const locations = await client.list<ShopifyLocation>('locations.json', 'locations', 3);
  const orders = await client.list<ShopifyOrder>(
    `orders.json?status=any&limit=250&created_at_min=${encodeURIComponent(since)}&fields=id,created_at,cancelled_at,location_id,line_items,refunds`,
    'orders',
  );
  if (orders.length === 0) throw new ImportError(`Shopify returned no orders for the last ${days} days.`);

  const productIds = [...new Set(orders.flatMap((o) => o.line_items.map((l) => l.product_id).filter((x): x is number => !!x)))];
  const products: ShopifyProduct[] = [];
  for (const ids of batches(productIds, 100)) {
    products.push(...(await client.list<ShopifyProduct>(`products.json?limit=250&ids=${ids.join(',')}&fields=id,title,product_type,vendor,variants`, 'products', 2)));
  }
  const itemIds = [...new Set(products.flatMap((p) => (p.variants ?? []).map((v) => v.inventory_item_id).filter((x): x is number => !!x)))];
  const items: ShopifyInventoryItem[] = [];
  for (const ids of batches(itemIds, 100)) {
    items.push(...(await client.list<ShopifyInventoryItem>(`inventory_items.json?limit=100&ids=${ids.join(',')}&fields=id,sku,cost`, 'inventory_items', 1)));
  }
  const levels: ShopifyLevel[] = [];
  for (const ids of batches(itemIds, 50)) {
    levels.push(...(await client.list<ShopifyLevel>(`inventory_levels.json?limit=250&inventory_item_ids=${ids.join(',')}`, 'inventory_levels', 2)));
  }

  const mapped = mapShopify({ locations, orders, products, items, levels, today: todayUtc() });
  const label = `Shopify ${cfg.shop}`;
  const metas: SyncResult['metas'] = {};
  metas.locations = await replaceTable('locations', mapped.locations, label, by, 'shopify');
  if (mapped.products.length) metas.products = await replaceTable('products', mapped.products, label, by, 'shopify');
  else await clearTable('products');
  metas.sales = await replaceTable('sales', mapped.sales, label, by, 'shopify');
  if (mapped.returns.length) metas.returns = await replaceTable('returns', mapped.returns, label, by, 'shopify');
  else await clearTable('returns');
  if (mapped.inventory.length) metas.inventory = await replaceTable('inventory', mapped.inventory, label, by, 'shopify');
  else await clearTable('inventory');

  return {
    shop: cfg.shop,
    days,
    orders: orders.length,
    tables: { sales: mapped.sales.length, returns: mapped.returns.length, inventory: mapped.inventory.length, products: mapped.products.length, locations: mapped.locations.length },
    notes: mapped.notes,
    metas,
  };
}
