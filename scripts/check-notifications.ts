/* Verifies the alert feed: notify once per condition, reset when it clears. Run: npm run check:notifications */
import assert from 'node:assert/strict';
import { getSampleDataset } from '../src/engine/sampleData';
import { DEFAULT_SETTINGS } from '../src/engine/settings';
import { refreshAlertFeed, takeNewFeedItems, type FeedDeps } from '../src/server/reports';

const store = new Map<string, unknown>();
let acks = new Set<string>(['revenue_drop:birmingham', 'margin_drop:hoover']);
const deps: FeedDeps = {
  kv: {
    get: async <T,>(k: string) => store.get(k) as T | undefined,
    set: async (k: string, v: unknown) => void store.set(k, JSON.parse(JSON.stringify(v))),
  },
  clearAcks: async (keys) => keys.forEach((k) => acks.delete(k)),
};

const ds = getSampleDataset();
const ctx = { ds, settings: DEFAULT_SETTINGS };
let failures = 0;
const check = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn();
    console.log('PASS', name);
  } catch (e) {
    failures++;
    console.log('FAIL', name, '-', (e as Error).message);
  }
};

async function main() {
await check('first run adds every current alert once', async () => {
  const r = await refreshAlertFeed(ctx, deps);
  assert.ok(r.added > 0);
  assert.equal(r.cleared, 0);
});

await check('a second run adds nothing (no repeat notifications)', async () => {
  const r = await refreshAlertFeed(ctx, deps);
  assert.equal(r.added, 0);
  assert.equal(r.cleared, 0);
});

await check('a user sees new items once, then none', async () => {
  const first = await takeNewFeedItems(ctx, 'user-1', deps);
  assert.ok(first.length > 0);
  assert.ok(first.every((i) => i.title && i.locationName && i.manager));
  const second = await takeNewFeedItems(ctx, 'user-1', deps);
  assert.equal(second.length, 0);
  // A different user has their own read position.
  assert.ok((await takeNewFeedItems(ctx, 'user-2', deps)).length > 0);
});

await check('cleared conditions are forgotten, their acknowledgements removed, and recurrence notifies again', async () => {
  const active = store.get('alerts:active') as Record<string, unknown>;
  active['revenue_drop:hoover'] = { firstSeen: 'x' }; // a condition that is no longer true
  acks.add('revenue_drop:hoover');
  const cleared = await refreshAlertFeed(ctx, deps);
  assert.equal(cleared.cleared, 1);
  assert.ok(!acks.has('revenue_drop:hoover'));
  assert.ok(acks.has('revenue_drop:birmingham'), 'acknowledgement of a still-active alert is kept');

  delete (store.get('alerts:active') as Record<string, unknown>)['revenue_drop:birmingham'];
  const again = await refreshAlertFeed(ctx, deps);
  assert.equal(again.added, 1, 'a condition that returns is announced again');
});

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
}

void main();
