// Core data model. Mirrors the "Core data entities" table in the product concept.

export interface Location {
  id: string;
  name: string;
  region: string;
  manager: string;
  status: 'open';
}

export interface Product {
  sku: string;
  name: string;
  category: string;
  brand: string;
  /** Standard unit cost (before any supplier change recorded in sales). */
  cost: number;
  price: number;
  active: boolean;
}

export interface SalesRecord {
  date: string; // YYYY-MM-DD
  locationId: string;
  sku: string;
  qty: number;
  gross: number;
  discount: number;
  net: number;
  /** Total cost of goods for qty units at the unit cost in force that day. */
  cogs: number;
}

export interface ReturnRecord {
  date: string;
  locationId: string;
  sku: string;
  qty: number;
  amount: number;
  /** Cost of the returned units (assumed restocked, so removed from COGS). */
  cogs: number;
  reason: string;
}

/** End-of-day inventory snapshot. */
export interface InventoryDay {
  date: string;
  locationId: string;
  sku: string;
  onHand: number;
  inbound: number;
}

export interface OperationalIssue {
  key: string;
  summary: string;
  locationId: string;
  category: string;
  priority: 'High' | 'Medium' | 'Low';
  owner: string;
  dueDate: string;
  status: string;
  created: string;
  source: 'sample' | 'jira';
  url?: string;
}

export interface Dataset {
  startDate: string;
  endDate: string;
  locations: Location[];
  products: Product[];
  sales: SalesRecord[];
  returns: ReturnRecord[];
  inventory: InventoryDay[];
  issues: OperationalIssue[];
  productBySku: Map<string, Product>;
  locationById: Map<string, Location>;
  source: 'sample' | 'imported';
  /** Human-readable data-quality notes shown as caveats (missing fields, excluded rows). */
  quality: string[];
}

export interface Settings {
  currency: string;
  /** Alert when store revenue falls by at least this % vs the prior period. */
  revenueDropAlertPct: number;
  /** Alert when gross margin falls by at least this many points. */
  marginDropAlertPts: number;
  /** Alert when returns exceed this % of net sales. */
  returnRateAlertPct: number;
  /** Alert when average discount depth exceeds this % of gross sales. */
  discountDepthAlertPct: number;
  /** Alert when in-stock availability falls below this %. */
  availabilityTargetPct: number;
  /** Gross margin target used in rankings (%). */
  marginTargetPct: number;
  /** Items with fewer days of cover than this are "low stock". */
  lowStockDays: number;
  /** Items with more days of cover than this are "overstock". */
  overstockDays: number;
  /** Replenishment recommendations aim for this many days of cover. */
  targetCoverDays: number;
  /** Window (days) used when evaluating alerts. */
  alertWindowDays: number;
  /** Jira project that receives follow-up tasks. Empty means "ask". */
  jiraProjectKey: string;
  jiraIssueType: string;
  /** Which dataset the app analyses. */
  dataMode: 'sample' | 'imported';
  /** Confluence label that marks approved playbook pages. */
  playbookLabel: string;
  /** Weekly revenue target per store id, in the store currency. Missing means no target. */
  weeklyRevenueTargets: Record<string, number>;
}

export interface Range {
  from: string;
  to: string;
}

export interface Scope {
  locationId?: string;
  category?: string;
}

export interface Totals {
  gross: number;
  discount: number;
  netSales: number;
  refunds: number;
  /** Net sales minus refunds. */
  revenue: number;
  cogs: number;
  grossProfit: number;
  /** Gross margin % of revenue, null when revenue is zero. */
  margin: number | null;
  units: number;
  returnUnits: number;
  /** Refunds as % of net sales. */
  returnRate: number | null;
  /** Discount as % of gross sales. */
  discountRate: number | null;
  /** Average unit cost of units sold. */
  unitCost: number | null;
}

export interface EvidenceItem {
  label: string;
  value: string;
  source: string;
}
