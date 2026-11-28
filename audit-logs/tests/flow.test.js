import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { pickActor } from '../src/actor.js';
import { hmacBase64 } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { createStoreService } from '../src/stores.js';
import { createWorker } from '../src/worker.js';

const config = {
  apiVersion: '2026-10', publicUrl: null, adminKey: 'admin', encryptionKey: 'enc', deploySecret: 'deploy',
  viewers: { 'viewer-b': ['b.myshopify.com'] },
};
const quiet = { error() {} };
let db;
let server;
let base;
let worker;

before(async () => {
  db = await openDatabase({});
  const stores = createStoreService({ db, config, clientFactory: (s) => async () => ({ shop: { name: s.shopDomain } }) });
  worker = createWorker({ db, log: quiet });
  server = createApp({ db, config, stores, worker, log: quiet }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const shop of ['a.myshopify.com', 'b.myshopify.com']) {
    const res = await api('/api/stores/connect', { method: 'POST', body: { shopDomain: shop, clientId: 'id', clientSecret: `secret-${shop}` } });
    assert.equal(res.status, 201);
  }
});
after(async () => {
  server.close();
  await db.close();
});

const api = (path, { method = 'GET', key = 'admin', body } = {}) => fetch(base + path, {
  method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
});
const list = async (query = '', key) => (await api(`/api/activities?${query}`, { key })).json();

async function hook(topic, payload, id, { shop = 'a.myshopify.com', secret = `secret-${shop}` } = {}) {
  const body = JSON.stringify(payload);
  const res = await fetch(`${base}/api/webhooks/shopify`, {
    method: 'POST',
    headers: {
      'x-shopify-topic': topic, 'x-shopify-shop-domain': shop, 'x-shopify-webhook-id': id,
      'x-shopify-hmac-sha256': hmacBase64(body, secret),
    },
    body,
  });
  const result = [res.status, await res.json()];
  await worker.drain();
  return result;
}
const product = (title, updated_at, price = '10.00') => ({
  id: 1, admin_graphql_api_id: 'gid://shopify/Product/1', title, updated_at, variants: [{ id: 9, title: 'S', price }],
});

test('stores the client secret encrypted', async () => {
  const [row] = await db.query(`SELECT token_reference FROM stores WHERE shop_domain = 'a.myshopify.com'`);
  assert.ok(!row.token_reference.includes('secret-'));
});

test('rejects a signature made with another store secret', async () => {
  const [status] = await hook('products/update', product('x', '2026-11-28T10:00:00Z'), 'bad', { secret: 'secret-b.myshopify.com' });
  assert.equal(status, 401);
});

test('shows before and after only once a snapshot exists', async () => {
  await hook('products/update', product('Tee', '2026-11-28T10:00:00Z'), 'u1');
  await hook('products/update', product('Tee', '2026-11-28T11:00:00Z', '8.00'), 'u2');
  const { data } = await list('storeId=1');
  assert.match(data[1].diff_note, /previous values are unavailable/);
  assert.deepEqual(data[0].previous_values, { 'variant S (9) / price': '10.00' });
  assert.deepEqual(data[0].updated_values, { 'variant S (9) / price': '8.00' });
  assert.equal(data[0].actor_type, 'unknown');
});

test('ignores a duplicate delivery', async () => {
  const [, body] = await hook('products/update', product('Tee', '2026-11-28T11:00:00Z', '8.00'), 'u2');
  assert.equal(body.duplicate, true);
  assert.equal((await list('storeId=1')).pagination.total, 2);
});

test('flags an out-of-order event and keeps the newer snapshot', async () => {
  await hook('products/update', product('Old', '2026-11-28T09:00:00Z'), 'late');
  assert.equal((await list('q=Old')).data[0].out_of_order, true);
  const [snapshot] = await db.query('SELECT data FROM snapshots');
  assert.equal(snapshot.data.title, 'Tee');
});

test('keeps last known values for a deletion', async () => {
  await hook('products/delete', { id: 1 }, 'd1');
  const { data } = await list('action=deleted');
  assert.equal(data[0].resource_name, 'Tee');
  assert.equal(data[0].previous_values.title, 'Tee');
});

test('limits a viewer key to its own stores', async () => {
  await hook('collections/create', { id: 2, title: 'B only', updated_at: '2026-11-28T10:00:00Z' }, 'c1', { shop: 'b.myshopify.com' });
  const viewer = await list('', 'viewer-b');
  assert.deepEqual(viewer.data.map((a) => a.shop_domain), ['b.myshopify.com']);
  const other = (await list('storeId=1')).data[0].id;
  assert.equal((await api(`/api/activities/${other}`, { key: 'viewer-b' })).status, 404);
  assert.equal((await api('/api/stores/1', { method: 'DELETE', key: 'viewer-b' })).status, 403);
  assert.equal((await api('/api/activities', { key: 'nope' })).status, 401);
});

test('records a signed deployment event', async () => {
  const body = JSON.stringify({ shopDomain: 'a.myshopify.com', themeId: '5', commit: 'abc', author: 'Dev', branch: 'main', status: 'succeeded' });
  const send = (signature) => fetch(`${base}/api/webhooks/deployments`, { method: 'POST', headers: { 'x-signature-sha256': signature }, body });
  assert.equal((await send('wrong')).status, 401);
  assert.equal((await send(hmacBase64(body, 'deploy'))).status, 200);
  await worker.drain();
  const { data } = await list('actorType=deployment');
  assert.equal(data[0].source, 'Deployment pipeline');
});

test('exports CSV without live formulas and validates filters', async () => {
  await hook('collections/create', { id: 3, title: '=1+1', updated_at: '2026-11-28T10:00:00Z' }, 'f1');
  const csv = await (await api('/api/activities/export')).text();
  assert.ok(csv.includes(`"'=1+1"`));
  assert.equal((await api('/api/activities?from=yesterday')).status, 400);
  assert.equal((await api('/api/activities/summary')).status, 200);
});

test('retries a failing delivery and then dead-letters it', async () => {
  await hook('products/update', { title: 'no id' }, 'broken');
  for (let i = 0; i < 5; i++) {
    await db.query(`UPDATE webhook_deliveries SET next_attempt_at = now() WHERE delivery_id = 'broken'`);
    await worker.drain();
  }
  const { data } = await (await api('/api/deliveries/failed')).json();
  assert.equal(data[0].retry_count, 5);
});

test('attributes an actor only on a close time match', () => {
  const events = [{ action: 'create', createdAt: '2026-11-28T10:00:05Z', attributeToUser: true, author: 'Asha' }];
  assert.equal(pickActor(events, { action: 'created', at: '2026-11-28T10:00:00Z' }).actorName, 'Asha');
  assert.equal(pickActor(events, { action: 'created', at: '2026-11-28T11:00:00Z' }).actorType, 'unknown');
  // A creation entry must not be used to attribute a later edit.
  assert.equal(pickActor(events, { action: 'updated', at: '2026-11-28T10:00:00Z' }).actorType, 'unknown');
});
