import { addDays } from './dates';
import type { Dataset, Scope, Settings } from './types';

export type StockStatus = 'stockout' | 'low' | 'ok' | 'overstock';

export interface InventoryItem {
  locationId: string;
  locationName: string;
  sku: string;
  name: string;
  category: string;
  onHand: number;
  inbound: number;
  /** Units per in-stock day over the velocity window. Null when it cannot be measured. */
  velocity: number | null;
  daysCover: number | null;
  status: StockStatus;
  stockoutDaysInWindow: number;
  price: number;
  /** Estimated sales per day at stake while the item is short. */
  dailyRevenueAtRisk: number;
  recommendedQty: number;
  priorityScore: number;
  notes: string[];
}

export interface InventorySummary {
  asOf: string;
  velocityWindowDays: number;
  counts: Record<StockStatus, number>;
  flagged: number;
  /** Estimated next-7-day sales at stake for stockout and low-stock items. */
  lowStockRevenue7d: number;
  /** Cost of units above the target cover for overstocked items. */
  overstockExcessValue: number;
  /** lowStockRevenue7d + overstockExcessValue. */
  valueAtRisk: number;
}

export interface InventoryAnalysis {
  summary: InventorySummary;
  items: InventoryItem[];
  missingData: string[];
}

export const VELOCITY_WINDOW_DAYS = 28;

export function analyzeInventory(
  ds: Dataset,
  settings: Settings,
  scope: Scope = {},
  asOf: string = ds.endDate,
): InventoryAnalysis {
  const winFrom = addDays(asOf, -(VELOCITY_WINDOW_DAYS - 1));
  const unitsByPair = new Map<string, number>();
  for (const s of ds.sales) {
    if (s.date < winFrom || s.date > asOf) continue;
    const k = `${s.locationId}|${s.sku}`;
    unitsByPair.set(k, (unitsByPair.get(k) ?? 0) + s.qty);
  }
  // Snapshots may be sparse (imported data). Use the latest snapshot on or before asOf,
  // and scale out-of-stock snapshots to days-equivalent over the velocity window.
  const outSnaps = new Map<string, number>();
  const snaps = new Map<string, number>();
  const latest = new Map<string, { onHand: number; inbound: number; date: string }>();
  for (const i of ds.inventory) {
    if (i.date > asOf) continue;
    const k = `${i.locationId}|${i.sku}`;
    const prev = latest.get(k);
    if (!prev || i.date > prev.date) latest.set(k, { onHand: i.onHand, inbound: i.inbound, date: i.date });
    if (i.date >= winFrom) {
      snaps.set(k, (snaps.get(k) ?? 0) + 1);
      if (i.onHand <= 0) outSnaps.set(k, (outSnaps.get(k) ?? 0) + 1);
    }
  }
  const outDays = new Map<string, number>();
  for (const [k, n] of outSnaps) {
    const total = snaps.get(k) ?? 0;
    outDays.set(k, total > 0 ? Math.round((n / total) * VELOCITY_WINDOW_DAYS) : 0);
  }

  const items: InventoryItem[] = [];
  for (const loc of ds.locations) {
    if (scope.locationId && scope.locationId !== loc.id) continue;
    for (const prod of ds.products) {
      if (scope.category && scope.category !== prod.category) continue;
      const k = `${loc.id}|${prod.sku}`;
      const snap = latest.get(k);
      if (!snap) continue;
      const stockoutDays = outDays.get(k) ?? 0;
      const inStockDays = VELOCITY_WINDOW_DAYS - stockoutDays;
      const units = unitsByPair.get(k) ?? 0;
      const velocity = inStockDays > 0 ? units / inStockDays : null;
      const daysCover = velocity !== null && velocity > 0 ? snap.onHand / velocity : null;
      const notes: string[] = [];

      let status: StockStatus = 'ok';
      if (snap.onHand <= 0) status = 'stockout';
      else if (daysCover !== null && daysCover < settings.lowStockDays) status = 'low';
      else if (daysCover !== null && daysCover > settings.overstockDays) status = 'overstock';
      else if (velocity === 0) status = 'overstock';

      if (velocity === null) notes.push('Out of stock for the whole window, so sales velocity cannot be measured.');
      if (stockoutDays > 0) notes.push(`Out of stock on ${stockoutDays} of the last ${VELOCITY_WINDOW_DAYS} days.`);
      if (snap.inbound > 0) notes.push(`${snap.inbound} units inbound; expected arrival date is not in the data.`);
      if (snap.date !== asOf) notes.push(`Latest snapshot is from ${snap.date}.`);

      const recommendedQty =
        velocity !== null && (status === 'stockout' || status === 'low')
          ? Math.max(0, Math.ceil(velocity * settings.targetCoverDays - snap.onHand - snap.inbound))
          : 0;
      const dailyRevenueAtRisk = velocity !== null ? velocity * prod.price : 0;
      const urgency =
        status === 'stockout' ? 1.5 : status === 'low' && daysCover !== null ? Math.max(0.1, 1 - daysCover / settings.lowStockDays) : 0;
      items.push({
        locationId: loc.id,
        locationName: loc.name,
        sku: prod.sku,
        name: prod.name,
        category: prod.category,
        onHand: snap.onHand,
        inbound: snap.inbound,
        velocity: velocity === null ? null : round(velocity, 2),
        daysCover: daysCover === null ? null : round(daysCover, 1),
        status,
        stockoutDaysInWindow: stockoutDays,
        price: prod.price,
        dailyRevenueAtRisk: round(dailyRevenueAtRisk, 2),
        recommendedQty,
        priorityScore: round(dailyRevenueAtRisk * urgency, 2),
        notes,
      });
    }
  }

  const counts: Record<StockStatus, number> = { stockout: 0, low: 0, ok: 0, overstock: 0 };
  let lowStockRevenue7d = 0;
  let overstockExcessValue = 0;
  for (const it of items) {
    counts[it.status]++;
    if (it.status === 'stockout' || it.status === 'low') lowStockRevenue7d += it.dailyRevenueAtRisk * 7;
    if (it.status === 'overstock') {
      const target = (it.velocity ?? 0) * settings.targetCoverDays;
      const cost = ds.productBySku.get(it.sku)?.cost ?? 0;
      overstockExcessValue += Math.max(0, it.onHand - target) * cost;
    }
  }
  items.sort((a, b) => b.priorityScore - a.priorityScore || b.dailyRevenueAtRisk - a.dailyRevenueAtRisk);

  return {
    summary: {
      asOf,
      velocityWindowDays: VELOCITY_WINDOW_DAYS,
      counts,
      flagged: counts.stockout + counts.low + counts.overstock,
      lowStockRevenue7d: round(lowStockRevenue7d, 0),
      overstockExcessValue: round(overstockExcessValue, 0),
      valueAtRisk: round(lowStockRevenue7d + overstockExcessValue, 0),
    },
    items,
    missingData: [
      ...(ds.inventory.length === 0 ? ['No inventory snapshots have been provided, so no stock analysis is possible.'] : []),
      ...ds.quality,
      'Supplier lead times and purchase-order arrival dates are not in the dataset. Replenishment quantities target the configured days of cover and do not account for supplier delays.',
      'Sales velocity is measured over in-stock days only. Demand lost while an item was out of stock is estimated, not observed.',
    ],
  };
}

function round(n: number, digits: number): number {
  const m = 10 ** digits;
  return Math.round(n * m) / m;
}
