import { createApp } from './app.js';
import { openDatabase } from './db.js';
import { createStoreService } from './stores.js';
import { createWorker } from './worker.js';

const env = process.env;
const missing = ['ADMIN_API_KEY', 'ENCRYPTION_KEY'].filter((k) => !env[k]);
if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);

const config = {
  port: Number(env.PORT) || 3100,
  apiVersion: env.SHOPIFY_API_VERSION || '2026-10',
  publicUrl: env.PUBLIC_URL || null,
  adminKey: env.ADMIN_API_KEY,
  viewers: JSON.parse(env.VIEWER_KEYS || '{}'),
  encryptionKey: env.ENCRYPTION_KEY,
  deploySecret: env.DEPLOY_WEBHOOK_SECRET || null,
};

const db = await openDatabase({ databaseUrl: env.DATABASE_URL, dataDir: env.DATA_DIR || './data' });
const stores = createStoreService({ db, config });
const worker = createWorker({ db, resolveActor: stores.resolveActor });

createApp({ db, config, stores, worker }).listen(config.port, () => {
  console.log(`Master logs on port ${config.port} (${env.DATABASE_URL ? 'Postgres' : 'embedded PGlite'})`);
});

// Picks up retries and anything left over from a restart.
setInterval(() => worker.drain().catch((err) => console.error(err.message)), 5000);
