import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { BadFilter, exportCsv, getActivity, listActivities, summarize } from './activities.js';
import { hmacBase64, safeEqual } from './crypto.js';
import { SHOPIFY_TOPICS } from './normalize.js';

const SHOP = /^[a-z0-9-]+\.myshopify\.com$/;
const fail = (res, status, message) => res.status(status).json({ error: message });

export function createApp({ db, config, stores, worker, log = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': "default-src 'self'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  app.get('/health', (req, res) => res.json({ ok: true }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  // Stores the raw event and answers immediately. Processing happens afterwards.
  async function enqueue(res, store, source, topic, deliveryId, payload, triggeredAt) {
    const rows = await db.query(
      `INSERT INTO webhook_deliveries (store_id, source, topic, delivery_id, payload, triggered_at) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (store_id, source, delivery_id) DO NOTHING RETURNING id`,
      [store.id, source, topic, deliveryId, payload, triggeredAt],
    );
    res.json({ received: true, duplicate: rows.length === 0 });
    worker.drain().catch((err) => log.error(err.message));
  }

  const raw = express.raw({ type: () => true, limit: '5mb' });
  const parse = (buffer) => {
    try {
      const value = JSON.parse(buffer.toString('utf8'));
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  };

  app.post('/api/webhooks/shopify', raw, async (req, res) => {
    const shop = req.get('x-shopify-shop-domain');
    // The shop header only selects which secret to check; the HMAC proves it.
    const store = SHOP.test(shop ?? '') ? await stores.findByDomain(shop) : null;
    const signature = req.get('x-shopify-hmac-sha256');
    if (!store || !Buffer.isBuffer(req.body) || !signature || !safeEqual(signature, hmacBase64(req.body, store.clientSecret))) {
      return fail(res, 401, 'Signature verification failed');
    }
    const topic = req.get('x-shopify-topic');
    const deliveryId = req.get('x-shopify-webhook-id');
    if (!SHOPIFY_TOPICS.includes(topic) || !deliveryId || !parse(req.body)) return fail(res, 400, 'Unsupported webhook');
    await enqueue(res, store, 'shopify', topic, deliveryId, req.body.toString('utf8'), req.get('x-shopify-triggered-at') ?? null);
  });

  // Called by a CI/CD pipeline after a theme deployment.
  app.post('/api/webhooks/deployments', raw, async (req, res) => {
    if (!config.deploySecret) return fail(res, 404, 'Deployment events are not enabled');
    const signature = req.get('x-signature-sha256');
    if (!Buffer.isBuffer(req.body) || !signature || !safeEqual(signature, hmacBase64(req.body, config.deploySecret))) {
      return fail(res, 401, 'Signature verification failed');
    }
    const body = parse(req.body);
    const required = ['shopDomain', 'themeId', 'commit', 'author', 'branch', 'status'];
    if (!body || required.some((k) => typeof body[k] !== 'string' || !body[k])) {
      return fail(res, 400, `Required text fields: ${required.join(', ')}`);
    }
    if (body.deployedAt && Number.isNaN(Date.parse(body.deployedAt))) return fail(res, 400, 'deployedAt must be an ISO date');
    const store = await stores.findByDomain(body.shopDomain);
    if (!store) return fail(res, 404, 'Store is not connected');
    const id = createHash('sha256').update(req.body).digest('hex');
    await enqueue(res, store, 'deployment', 'theme/deployed', id, req.body.toString('utf8'), null);
  });

  // Tenant authorisation: each key maps to the stores it may read.
  app.use('/api', (req, res, next) => {
    const key = req.get('x-api-key') ?? '';
    if (safeEqual(key, config.adminKey)) {
      req.access = { admin: true, domains: null };
    } else {
      const viewer = Object.entries(config.viewers).find(([k]) => safeEqual(key, k));
      if (!viewer) return fail(res, 401, 'Missing or invalid x-api-key');
      req.access = { admin: false, domains: viewer[1] };
    }
    next();
  });
  app.use('/api', express.json({ limit: '100kb' }));
  const adminOnly = (req, res, next) => (req.access.admin ? next() : fail(res, 403, 'Admin key required'));

  app.post('/api/stores/connect', adminOnly, async (req, res) => {
    const { shopDomain, clientId, clientSecret } = req.body ?? {};
    if (!SHOP.test(shopDomain ?? '') || typeof clientId !== 'string' || typeof clientSecret !== 'string' || !clientId || !clientSecret) {
      return fail(res, 400, 'shopDomain (x.myshopify.com), clientId and clientSecret are required');
    }
    try {
      res.status(201).json(await stores.connect({ shopDomain, clientId, clientSecret }));
    } catch (err) {
      if (!err.status) throw err;
      fail(res, err.status, err.message);
    }
  });

  app.delete('/api/stores/:id', adminOnly, async (req, res) => {
    const ok = /^\d{1,9}$/.test(req.params.id) && (await stores.disconnect(Number(req.params.id)));
    if (!ok) return fail(res, 404, 'Store not found');
    res.json({ disconnected: true });
  });

  app.get('/api/stores', async (req, res) => {
    const rows = await db.query('SELECT id, store_name, shop_domain, installation_status, connected_at FROM stores ORDER BY id');
    res.json({ data: rows.filter((s) => req.access.admin || req.access.domains.includes(s.shop_domain)) });
  });

  // Fixed paths are declared before /:id.
  app.get('/api/activities/summary', async (req, res) => res.json(await summarize(db, req.query, req.access.domains)));
  app.get('/api/activities/export', async (req, res) => {
    const csv = await exportCsv(db, req.query, req.access.domains);
    res.type('text/csv').attachment('activities.csv').send(csv);
  });
  app.get('/api/activities', async (req, res) => res.json(await listActivities(db, req.query, req.access.domains)));
  app.get('/api/activities/:id', async (req, res) => {
    const activity = await getActivity(db, req.params.id, req.access.domains);
    if (!activity) return fail(res, 404, 'Activity not found');
    res.json({ data: activity });
  });

  // Dead-letter queue.
  app.get('/api/deliveries/failed', adminOnly, async (req, res) => {
    res.json({ data: await db.query(`SELECT id, store_id, topic, retry_count, error_summary, received_at FROM webhook_deliveries WHERE processing_status = 'dead' ORDER BY id DESC LIMIT 100`) });
  });
  app.post('/api/deliveries/:id/retry', adminOnly, async (req, res) => {
    const rows = /^\d{1,9}$/.test(req.params.id) ? await db.query(
      `UPDATE webhook_deliveries SET processing_status = 'pending', retry_count = 0, next_attempt_at = now()
       WHERE id = $1 AND processing_status = 'dead' RETURNING id`, [Number(req.params.id)]) : [];
    if (!rows.length) return fail(res, 404, 'No failed delivery with that ID');
    res.json({ queued: true });
    worker.drain().catch((err) => log.error(err.message));
  });

  app.use((req, res) => fail(res, 404, 'Route not found'));
  app.use((err, req, res, next) => {
    if (err instanceof BadFilter) return fail(res, 400, err.message);
    if (err.status >= 400 && err.status < 500) return fail(res, err.status, 'The request could not be read');
    log.error(err.stack);
    return fail(res, 500, 'Unexpected server error');
  });
  return app;
}
