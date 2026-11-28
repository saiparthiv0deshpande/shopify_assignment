import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { createEventStore } from '../src/lib/eventStore.js';
import * as q from '../src/shopify/queries.js';

const config = { store: 'test-store.myshopify.com', clientSecret: 'test-secret', apiKey: 'test-key', locationId: null };
const PRODUCT = 'gid://shopify/Product/1';
const VARIANT = 'gid://shopify/ProductVariant/11';
const events = createEventStore(':memory:');

let calls = [];
let responses = new Map();
const shopify = async (query, variables) => {
  calls.push({ query, variables });
  if (!responses.has(query)) throw new Error('unexpected Shopify call');
  return responses.get(query);
};
const node = { id: PRODUCT, title: 'Tee', descriptionHtml: '<p>x</p>', variants: { nodes: [], pageInfo: { hasNextPage: false } } };

let server;
let base;
before(async () => {
  server = createApp({ config, shopify, events, log: { error() {} } }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  events.close();
});
beforeEach(() => {
  calls = [];
  responses = new Map();
});

const api = (path, { method = 'GET', body, key = 'test-key' } = {}) =>
  fetch(base + path, {
    method,
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

function webhook(payload, { id = 'delivery-1', secret = config.clientSecret, shop = config.store } = {}) {
  const body = JSON.stringify(payload);
  return fetch(`${base}/api/webhooks/products-update`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-shopify-hmac-sha256': createHmac('sha256', secret).update(body).digest('base64'),
      'x-shopify-webhook-id': id,
      'x-shopify-topic': 'products/update',
      'x-shopify-shop-domain': shop,
    },
    body,
  });
}

test('rejects requests without the API key', async () => {
  const res = await api('/api/products', { key: 'wrong' });
  assert.equal(res.status, 401);
  assert.equal(calls.length, 0);
});

test('lists products with cursor and status filter', async () => {
  responses.set(q.LIST_PRODUCTS, { products: { nodes: [node], pageInfo: { hasNextPage: true, endCursor: 'abc' } } });
  const res = await api('/api/products?limit=5&status=active&cursor=xyz');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data[0].description, '<p>x</p>');
  assert.equal(body.pageInfo.endCursor, 'abc');
  assert.deepEqual(calls[0].variables, { first: 5, after: 'xyz', query: 'status:active' });
});

test('validates input before calling Shopify', async () => {
  for (const [path, options] of [
    ['/api/products?limit=500', {}],
    ['/api/products?status=sold', {}],
    ['/api/products', { method: 'POST', body: {} }],
    ['/api/products', { method: 'POST', body: { title: 'A', colour: 'red' } }],
    ['/api/products', { method: 'POST', body: { title: 'A', variants: [{ price: '-1' }] } }],
    ['/api/products', { method: 'POST', body: '{bad json' }],
    ['/api/products/1', { method: 'PUT', body: {} }],
    ['/api/products/abc', { method: 'PUT', body: { title: 'A' } }],
    ['/api/products/1', { method: 'PUT', body: { inventory: [{ variantId: VARIANT, quantity: -2 }] } }],
  ]) {
    const res = await api(path, options);
    assert.equal(res.status, 400, `${path} ${JSON.stringify(options.body)}`);
  }
  assert.equal(calls.length, 0);
});

test('creates a product with variants and stock at a location', async () => {
  responses.set(q.LIST_LOCATIONS, { locations: { nodes: [{ id: 'gid://shopify/Location/5', isActive: true }] } });
  responses.set(q.CREATE_PRODUCT, { productSet: { product: node, userErrors: [] } });
  const res = await api('/api/products', {
    method: 'POST',
    body: { title: 'Tee', optionName: 'Size', variants: [{ optionValue: 'S', price: 499, quantity: 3 }, { optionValue: 'M', price: '499.00' }] },
  });
  assert.equal(res.status, 201);
  const { input } = calls.at(-1).variables;
  assert.equal(input.status, 'DRAFT');
  assert.deepEqual(input.variants[0].inventoryQuantities, [{ locationId: 'gid://shopify/Location/5', name: 'available', quantity: 3 }]);
  assert.equal(input.variants[1].inventoryQuantities, undefined);
});

test('asks for a location when the store has several', async () => {
  responses.set(q.LIST_LOCATIONS, { locations: { nodes: [{ id: 'a', isActive: true }, { id: 'b', isActive: true }] } });
  const res = await api('/api/products', { method: 'POST', body: { title: 'Tee', variants: [{ price: 1, quantity: 1 }] } });
  assert.equal(res.status, 400);
});

test('maps Shopify userErrors to 422', async () => {
  responses.set(q.CREATE_PRODUCT, { productSet: { product: null, userErrors: [{ field: ['title'], message: 'bad' }] } });
  const res = await api('/api/products', { method: 'POST', body: { title: 'Tee' } });
  assert.equal(res.status, 422);
});

test('returns 404 for an unknown product', async () => {
  responses.set(q.PRODUCT_EXISTS, { product: null });
  const res = await api('/api/products/999', { method: 'PUT', body: { title: 'A' } });
  assert.equal(res.status, 404);
});

test('refuses a variant belonging to another product, changing nothing', async () => {
  responses.set(q.PRODUCT_EXISTS, { product: { id: PRODUCT } });
  responses.set(q.GET_VARIANTS, { nodes: [{ id: VARIANT, product: { id: 'gid://shopify/Product/2' } }] });
  const res = await api('/api/products/1', { method: 'PUT', body: { title: 'A', variants: [{ id: VARIANT, price: 5 }] } });
  assert.equal(res.status, 400);
  assert.equal(calls.some((c) => c.query.includes('mutation')), false);
});

test('updates price and sets inventory with an idempotency key', async () => {
  responses.set(q.PRODUCT_EXISTS, { product: { id: PRODUCT } });
  responses.set(q.GET_VARIANTS, { nodes: [{ id: VARIANT, product: { id: PRODUCT }, inventoryItem: { id: 'item-1', tracked: false } }] });
  responses.set(q.UPDATE_VARIANTS, { productVariantsBulkUpdate: { userErrors: [] } });
  responses.set(q.INVENTORY_LEVEL, { inventoryItem: { inventoryLevel: { id: 'level' } } });
  responses.set(q.SET_INVENTORY, { inventorySetQuantities: { userErrors: [] } });
  responses.set(q.GET_PRODUCT, { product: node });
  const res = await api('/api/products/1', {
    method: 'PUT',
    body: { variants: [{ id: VARIANT, price: 5 }], inventory: [{ variantId: VARIANT, locationId: 'gid://shopify/Location/5', quantity: 7 }] },
  });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).applied, ['variants', 'inventory']);
  const bulk = calls.find((c) => c.query === q.UPDATE_VARIANTS).variables.variants[0];
  assert.deepEqual(bulk, { id: VARIANT, price: '5', inventoryItem: { tracked: true } });
  const set = calls.find((c) => c.query === q.SET_INVENTORY).variables;
  assert.ok(set.key);
  assert.equal(set.input.quantities[0].changeFromQuantity, null);
});

test('records a signed webhook once', async () => {
  const payload = { id: 1, admin_graphql_api_id: PRODUCT, title: 'Tee', status: 'active' };
  assert.deepEqual(await (await webhook(payload)).json(), { received: true, duplicate: false });
  const again = await webhook(payload);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { received: true, duplicate: true });
  assert.equal(events.list().length, 1);
});

test('rejects bad signatures, other shops and invalid payloads', async () => {
  assert.equal((await webhook({ id: 2, title: 'x' }, { id: 'd2', secret: 'wrong' })).status, 401);
  assert.equal((await webhook({ id: 2, title: 'x' }, { id: 'd3', shop: 'other.myshopify.com' })).status, 400);
  assert.equal((await webhook({ nope: true }, { id: 'd4' })).status, 400);
  assert.equal(events.list().length, 1);
});
