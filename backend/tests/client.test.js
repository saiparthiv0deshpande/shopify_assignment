import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShopifyClient } from '../src/shopify/client.js';

const config = { store: 'test-store.myshopify.com', apiVersion: '2026-10' };
const tokens = { getToken: async () => 'token', invalidate() {} };
const json = (body, status = 200, headers) => new Response(JSON.stringify(body), { status, headers });
const throttled = {
  errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
  extensions: { cost: { requestedQueryCost: 200, throttleStatus: { currentlyAvailable: 100, restoreRate: 100 } } },
};

// Each step is a Response to return or an Error to throw.
function setup(...steps) {
  const waits = [];
  let count = 0;
  const graphql = createShopifyClient(config, tokens, {
    fetchImpl: async () => {
      const step = steps[Math.min(count++, steps.length - 1)];
      if (step instanceof Error) throw step;
      return step.clone();
    },
    wait: async (ms) => waits.push(ms),
  });
  return { graphql, waits, count: () => count };
}

test('waits for the bucket to refill when throttled', async () => {
  const { graphql, waits } = setup(json(throttled), json({ data: { ok: 1 } }));
  assert.deepEqual(await graphql('query { ok }'), { ok: 1 });
  assert.deepEqual(waits, [1000]);
});

test('honours Retry-After on HTTP 429', async () => {
  const { graphql, waits } = setup(json({}, 429, { 'retry-after': '2' }), json({ data: {} }));
  await graphql('query { ok }');
  assert.deepEqual(waits, [2000]);
});

test('retries a query after a network failure', async () => {
  const { graphql, count } = setup(new TypeError('fetch failed'), json({ data: {} }));
  await graphql('query { ok }');
  assert.equal(count(), 2);
});

test('does not retry an unsafe mutation after a network failure', async () => {
  const { graphql, count } = setup(new TypeError('fetch failed'));
  await assert.rejects(graphql('mutation { create }'), { code: 'SHOPIFY_UNREACHABLE' });
  assert.equal(count(), 1);
});

test('gives up after the retry limit', async () => {
  const { graphql, count } = setup(json({}, 503));
  await assert.rejects(graphql('query { ok }'), { status: 502 });
  assert.equal(count(), 5);
});
