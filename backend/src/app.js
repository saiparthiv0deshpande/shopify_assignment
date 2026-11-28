import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { ApiError } from './lib/errors.js';
import { productRoutes } from './routes/products.js';
import { webhookRoutes } from './routes/webhooks.js';

const digest = (value) => createHash('sha256').update(String(value)).digest();

// Dependencies are passed in so tests can replace Shopify and the database.
export function createApp({ config, shopify, events, log = console }) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (req, res) => res.json({ ok: true }));

  // Mounted before the JSON parser and the API key check: authenticated by HMAC instead.
  app.use('/api/webhooks', webhookRoutes({ config, events }));

  // The API can change store data, so callers must present the API key.
  app.use('/api', (req, res, next) => {
    if (!timingSafeEqual(digest(req.get('x-api-key')), digest(config.apiKey))) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid x-api-key header');
    }
    next();
  });
  app.use('/api', express.json({ limit: '1mb' }));
  app.get('/api/webhook-events', (req, res) => res.json({ data: events.list() }));
  app.use('/api', productRoutes({ config, shopify }));

  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

  app.use((err, req, res, next) => {
    if (err instanceof ApiError) {
      if (err.status >= 500) log.error(`${req.method} ${req.path} -> ${err.status} ${err.code}`);
      if (err.status === 503) res.set('Retry-After', '5');
      return res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details, applied: err.applied },
      });
    }
    // Errors raised by Express body parsers carry a 4xx status.
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: { code: 'BAD_REQUEST', message: 'The request body could not be read' } });
    }
    // Only the stack is logged: never headers, bodies or tokens.
    log.error(err.stack);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
  });

  return app;
}
