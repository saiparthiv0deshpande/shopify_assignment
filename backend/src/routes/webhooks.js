import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { ApiError } from '../lib/errors.js';

// Shopify signs the exact bytes it sends: base64(HMAC-SHA256(rawBody, client secret)).
export function isValidHmac(rawBody, header, secret) {
  if (!header || !Buffer.isBuffer(rawBody)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(header, 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function webhookRoutes({ config, events }) {
  const router = Router();

  // express.raw keeps the body unparsed so the signature can be checked.
  router.post('/products-update', express.raw({ type: () => true, limit: '5mb' }), (req, res) => {
    if (!isValidHmac(req.body, req.get('x-shopify-hmac-sha256'), config.clientSecret)) {
      throw new ApiError(401, 'INVALID_SIGNATURE', 'Webhook signature verification failed');
    }

    const webhookId = req.get('x-shopify-webhook-id');
    const topic = req.get('x-shopify-topic');
    const shopDomain = req.get('x-shopify-shop-domain');
    if (!webhookId || topic !== 'products/update' || shopDomain !== config.store) {
      throw new ApiError(400, 'INVALID_WEBHOOK', 'Missing or unexpected webhook headers');
    }

    let payload;
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Body is not valid JSON');
    }
    if (!Number.isInteger(payload?.id) || typeof payload.title !== 'string') {
      throw new ApiError(400, 'INVALID_PAYLOAD', 'Payload is not a product');
    }

    // Only the fields needed for the record are kept.
    const recorded = events.record({
      webhookId,
      topic,
      shopDomain,
      productId: payload.admin_graphql_api_id ?? `gid://shopify/Product/${payload.id}`,
      title: payload.title,
      status: payload.status ?? null,
      updatedAt: payload.updated_at ?? null,
      triggeredAt: req.get('x-shopify-triggered-at') ?? null,
    });

    // Duplicates also get 200, otherwise Shopify would keep resending them.
    res.status(200).json({ received: true, duplicate: !recorded });
  });

  return router;
}
