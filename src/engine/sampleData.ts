import { addDays, todayUtc } from './dates';
import { mulberry32 } from './rng';
import type {
  Dataset,
  InventoryDay,
  Location,
  OperationalIssue,
  Product,
  ReturnRecord,
  SalesRecord,
} from './types';

/** Days of history in the sample retailer (12 weeks). */
export const SAMPLE_DAYS = 84;

// Day index at which the planted stories begin (28 days before the end).
const STORY_START = 56;
const COST_CHANGE_START = 63;

const LOCATIONS: Array<Location & { factor: number }> = [
  { id: 'birmingham', name: 'Birmingham', region: 'Central', manager: 'Dana Whitfield', status: 'open', factor: 1.4 },
  { id: 'hoover', name: 'Hoover', region: 'Central', manager: 'Marcus Bell', status: 'open', factor: 1.0 },
  { id: 'montgomery', name: 'Montgomery', region: 'South', manager: 'Priya Nair', status: 'open', factor: 1.0 },
  { id: 'huntsville', name: 'Huntsville', region: 'North', manager: 'Tom Alvarez', status: 'open', factor: 1.2 },
  { id: 'mobile', name: 'Mobile', region: 'South', manager: 'Keisha Grant', status: 'open', factor: 0.9 },
  { id: 'tuscaloosa', name: 'Tuscaloosa', region: 'West', manager: 'Owen Park', status: 'open', factor: 0.7 },
];

type ProductSeed = Product & { base: number };

function p(
  sku: string,
  name: string,
  category: string,
  brand: string,
  cost: number,
  price: number,
  base: number,
): ProductSeed {
  return { sku, name, category, brand, cost, price, base, active: true };
}

const PRODUCTS: ProductSeed[] = [
  p('ELE-1001', 'Wireless Earbuds Pro', 'Electronics', 'Aurio', 38, 79.99, 3.2),
  p('ELE-1002', '4K Action Camera', 'Electronics', 'Trekview', 92, 179, 1.2),
  p('ELE-1003', 'Smart Speaker Mini', 'Electronics', 'Aurio', 22, 49.99, 3.0),
  p('ELE-1004', 'Portable Charger 20K', 'Electronics', 'Voltix', 14, 34.99, 4.2),
  p('ELE-1005', 'Smartwatch Fit 2', 'Electronics', 'Trekview', 70, 149, 1.6),
  p('HOM-2001', 'Air Fryer 5qt', 'Home & Kitchen', 'Cookwell', 48, 99.99, 2.4),
  p('HOM-2002', 'Cordless Vacuum', 'Home & Kitchen', 'Sweepr', 110, 229, 1.1),
  p('HOM-2003', 'Nonstick Cookware Set', 'Home & Kitchen', 'Cookwell', 55, 119, 1.5),
  p('HOM-2004', 'Memory Foam Pillow', 'Home & Kitchen', 'Restora', 12, 29.99, 4.0),
  p('HOM-2005', 'Stand Mixer', 'Home & Kitchen', 'Cookwell', 130, 279, 0.8),
  p('APP-3001', 'Performance Hoodie', 'Apparel', 'Northfield', 18, 54.99, 3.5),
  p('APP-3002', 'Slim Denim Jeans', 'Apparel', 'Northfield', 20, 64.99, 3.0),
  p('APP-3003', 'Cotton Crew Tee 3-pack', 'Apparel', 'Basic Co', 8, 24.99, 5.5),
  p('APP-3004', 'Rain Shell Jacket', 'Apparel', 'Northfield', 30, 89.99, 1.6),
  p('APP-3005', 'Merino Socks 4-pack', 'Apparel', 'Basic Co', 7, 22.99, 4.5),
  p('FTW-4001', 'Trail Runner', 'Footwear', 'Stride', 35, 89.99, 2.2),
  p('FTW-4002', 'Everyday Sneaker', 'Footwear', 'Stride', 24, 69.99, 3.0),
  p('FTW-4003', 'Leather Boot', 'Footwear', 'Ridgeline', 52, 139, 1.0),
  p('FTW-4004', 'Slip-on Sandal', 'Footwear', 'Basic Co', 9, 29.99, 3.4),
  p('FTW-4005', 'Court Shoe', 'Footwear', 'Stride', 30, 79.99, 1.8),
  p('BEA-5001', 'Vitamin C Serum', 'Beauty', 'Lumina', 7, 24.99, 4.0),
  p('BEA-5002', 'Daily SPF 50', 'Beauty', 'Lumina', 6, 18.99, 4.6),
  p('BEA-5003', 'Hydrating Cleanser', 'Beauty', 'Pure & Co', 5, 16.99, 4.2),
  p('BEA-5004', 'Hair Repair Mask', 'Beauty', 'Pure & Co', 8, 26.99, 2.6),
  p('BEA-5005', 'Fragrance Discovery Set', 'Beauty', 'Lumina', 14, 44.99, 1.4),
  p('TOY-6001', 'Building Block Set 500pc', 'Toys', 'Brickly', 16, 39.99, 2.8),
  p('TOY-6002', 'Remote Control Car', 'Toys', 'Zoomer', 18, 44.99, 2.0),
  p('TOY-6003', 'Family Board Game', 'Toys', 'Playhaus', 11, 29.99, 2.6),
  p('TOY-6004', 'Plush Animal Large', 'Toys', 'Playhaus', 7, 21.99, 3.2),
  p('TOY-6005', 'Science Experiment Kit', 'Toys', 'Brickly', 12, 34.99, 1.7),
];

const WEEKDAY = [0.85, 0.8, 0.85, 0.9, 1.0, 1.3, 1.25];

const BASE_RETURN_RATE: Record<string, number> = {
  Electronics: 0.03,
  'Home & Kitchen': 0.03,
  Apparel: 0.07,
  Footwear: 0.07,
  Beauty: 0.02,
  Toys: 0.03,
};

// Birmingham's best-selling Electronics and Home SKUs lose their normal
// replenishment lead time during the story window.
const BIRMINGHAM_DELAYED = new Set(['ELE-1001', 'ELE-1002', 'ELE-1003', 'ELE-1004', 'ELE-1005', 'HOM-2001', 'HOM-2003', 'HOM-2004']);

const REASONS: Record<string, string[]> = {
  Apparel: ['Wrong size', 'Changed mind', 'Quality'],
  Footwear: ['Wrong size', 'Changed mind', 'Quality'],
  default: ['Changed mind', 'Damaged', 'Not as described'],
};

let cache: { key: string; ds: Dataset } | null = null;

export function getSampleDataset(endDate: string = addDays(todayUtc(), -1)): Dataset {
  if (cache && cache.key === endDate) return cache.ds;
  const ds = buildSampleDataset(endDate);
  cache = { key: endDate, ds };
  return ds;
}

export function buildSampleDataset(endDate: string): Dataset {
  const startDate = addDays(endDate, -(SAMPLE_DAYS - 1));
  const rand = mulberry32(20260301);
  const dateOf = (d: number) => addDays(startDate, d);

  const sales: SalesRecord[] = [];
  const returns: ReturnRecord[] = [];
  const inventory: InventoryDay[] = [];

  for (const loc of LOCATIONS) {
    for (const prod of PRODUCTS) {
      const daily = prod.base * loc.factor;
      let onHand = Math.round(daily * 10);
      const pending: Array<{ arrive: number; qty: number }> = [];

      for (let d = 0; d < SAMPLE_DAYS; d++) {
        // 1. Receive deliveries due today.
        for (let i = pending.length - 1; i >= 0; i--) {
          if (pending[i].arrive <= d) {
            onHand += pending[i].qty;
            pending.splice(i, 1);
          }
        }

        // 2. Demand.
        let trend = 1;
        if (loc.id === 'huntsville') trend = 1 + 0.0025 * d;
        if (loc.id === 'mobile' && d >= STORY_START) trend = 0.93;
        let promoLift = 1;
        const hooverMarkdown = loc.id === 'hoover' && prod.category === 'Apparel' && d >= STORY_START;
        if (hooverMarkdown) promoLift = 1.2;
        const expected = daily * WEEKDAY[d % 7] * trend * promoLift * (0.75 + 0.5 * rand());
        const demand = Math.floor(expected + rand());
        const qty = Math.min(demand, onHand);
        onHand -= qty;

        // 3. Sale, discount, returns.
        if (qty > 0) {
          let discRate = 0.03 + 0.04 * rand();
          if (hooverMarkdown) discRate = 0.25 + 0.07 * rand();
          if (loc.id === 'birmingham' && prod.category === 'Electronics' && d >= STORY_START) {
            discRate = 0.09 + 0.05 * rand();
          }
          const gross = round2(qty * prod.price);
          const discount = round2(gross * discRate);
          const net = round2(gross - discount);
          const unitCost = prod.category === 'Home & Kitchen' && d >= COST_CHANGE_START ? prod.cost * 1.09 : prod.cost;
          sales.push({
            date: dateOf(d),
            locationId: loc.id,
            sku: prod.sku,
            qty,
            gross,
            discount,
            net,
            cogs: round2(qty * unitCost),
          });

          let retRate = BASE_RETURN_RATE[prod.category] ?? 0.03;
          const elevated = loc.id === 'birmingham' && prod.category === 'Electronics' && d >= STORY_START;
          if (elevated) retRate = 0.12;
          let rq = 0;
          for (let i = 0; i < qty; i++) if (rand() < retRate) rq++;
          if (rq > 0) {
            const reasons = elevated ? ['Defective', 'Defective', 'Changed mind'] : (REASONS[prod.category] ?? REASONS.default);
            returns.push({
              date: dateOf(d),
              locationId: loc.id,
              sku: prod.sku,
              qty: rq,
              amount: round2((net / qty) * rq),
              cogs: round2(unitCost * rq),
              reason: reasons[Math.floor(rand() * reasons.length)],
            });
          }
        }

        // 4. Reorder policy. Lead time is 3 days, except for Birmingham's delayed SKUs.
        let lead = 3;
        if (loc.id === 'birmingham' && BIRMINGHAM_DELAYED.has(prod.sku) && d >= STORY_START - 10) lead = 21;
        const inbound = pending.reduce((s, o) => s + o.qty, 0);
        const reorderPoint = Math.round(daily * (3 + 5));
        if (onHand + inbound <= reorderPoint) {
          pending.push({ arrive: d + lead, qty: Math.max(1, Math.round(daily * 21)) });
        }

        inventory.push({
          date: dateOf(d),
          locationId: loc.id,
          sku: prod.sku,
          onHand,
          inbound: pending.reduce((s, o) => s + o.qty, 0),
        });
      }
    }
  }

  const locations: Location[] = LOCATIONS.map(({ factor: _f, ...l }) => l);
  const products: Product[] = PRODUCTS.map(({ base: _b, ...pr }) => pr);

  return {
    startDate,
    endDate,
    locations,
    products,
    sales,
    returns,
    inventory,
    issues: buildIssues(endDate),
    productBySku: new Map(products.map((x) => [x.sku, x])),
    locationById: new Map(locations.map((x) => [x.id, x])),
    source: 'sample',
    quality: [],
  };
}

function buildIssues(end: string): OperationalIssue[] {
  const ago = (n: number) => addDays(end, -n);
  const fwd = (n: number) => addDays(end, n);
  const s = (
    key: string,
    summary: string,
    locationId: string,
    category: string,
    priority: OperationalIssue['priority'],
    owner: string,
    dueDate: string,
    status: string,
    created: string,
  ): OperationalIssue => ({ key, summary, locationId, category, priority, owner, dueDate, status, created, source: 'sample' });

  return [
    s('SPD-101', 'Supplier delay: Aurio Electronics purchase order #4471 not received', 'birmingham', 'Replenishment delay', 'High', 'Dana Whitfield', ago(10), 'In Progress', ago(27)),
    s('SPD-102', 'Receiving dock scheduling backlog causing late put-away', 'birmingham', 'Replenishment delay', 'Medium', 'Dana Whitfield', ago(4), 'To Do', ago(21)),
    s('SPD-103', 'Customer complaints: earbuds failing within a week of purchase', 'birmingham', 'Product quality', 'High', 'Regional QA', ago(2), 'To Do', ago(14)),
    s('SPD-104', 'Back-of-house freezer unit repair', 'birmingham', 'Maintenance', 'Low', 'Facilities', fwd(6), 'In Progress', ago(5)),
    s('SPD-111', 'Unapproved clearance markdowns on Apparel', 'hoover', 'Pricing', 'High', 'Marcus Bell', ago(3), 'To Do', ago(17)),
    s('SPD-112', 'POS discount override audit', 'hoover', 'Pricing', 'Medium', 'Finance Ops', fwd(4), 'In Progress', ago(9)),
    s('SPD-121', 'Replace damaged shelving in aisle 4', 'montgomery', 'Maintenance', 'Low', 'Facilities', fwd(10), 'To Do', ago(6)),
    s('SPD-131', 'Add weekend staffing for fall launch', 'huntsville', 'Staffing', 'Medium', 'Tom Alvarez', fwd(7), 'In Progress', ago(8)),
    s('SPD-141', 'Card reader intermittently failing at register 2', 'mobile', 'Equipment', 'Medium', 'IT Support', ago(1), 'To Do', ago(12)),
    s('SPD-142', 'Footwear wall display not refreshed', 'mobile', 'Merchandising', 'Low', 'Owen Park', fwd(3), 'To Do', ago(4)),
    s('SPD-151', 'Cycle count variance in Home & Kitchen stockroom', 'tuscaloosa', 'Inventory accuracy', 'Medium', 'Owen Park', fwd(2), 'In Progress', ago(7)),
    s('SPD-152', 'Roof leak near receiving door', 'tuscaloosa', 'Maintenance', 'High', 'Facilities', ago(5), 'To Do', ago(13)),
  ];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
