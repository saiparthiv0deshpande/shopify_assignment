// All settings come from environment variables. Nothing secret is hardcoded.
export function loadConfig(env = process.env) {
  const missing = ['SHOPIFY_STORE', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'API_KEY'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  if (!/^[a-z0-9-]+\.myshopify\.com$/.test(env.SHOPIFY_STORE)) {
    throw new Error('SHOPIFY_STORE must look like your-store.myshopify.com');
  }
  return {
    store: env.SHOPIFY_STORE,
    clientId: env.SHOPIFY_CLIENT_ID,
    clientSecret: env.SHOPIFY_CLIENT_SECRET,
    apiVersion: env.SHOPIFY_API_VERSION || '2026-10',
    locationId: env.SHOPIFY_LOCATION_ID || null,
    apiKey: env.API_KEY,
    port: Number(env.PORT) || 3000,
    databasePath: env.DATABASE_PATH || './data/events.db',
  };
}
