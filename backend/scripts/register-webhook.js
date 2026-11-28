// Subscribes this app to products/update. Usage: npm run webhook:register
import { loadConfig } from '../src/config.js';
import { createTokenProvider } from '../src/shopify/auth.js';
import { createShopifyClient, unwrap } from '../src/shopify/client.js';
import { CREATE_WEBHOOK } from '../src/shopify/queries.js';

const config = loadConfig();
const base = process.env.PUBLIC_URL;
if (!base?.startsWith('https://')) throw new Error('Set PUBLIC_URL to the public HTTPS address of this server');

const shopify = createShopifyClient(config, createTokenProvider(config));
const { webhookSubscriptionCreate } = await shopify(CREATE_WEBHOOK, {
  topic: 'PRODUCTS_UPDATE',
  webhookSubscription: { uri: new URL('/api/webhooks/products-update', base).href, format: 'JSON' },
});
console.log(unwrap(webhookSubscriptionCreate).webhookSubscription);
