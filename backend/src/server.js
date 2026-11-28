import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createEventStore } from './lib/eventStore.js';
import { createTokenProvider } from './shopify/auth.js';
import { createShopifyClient } from './shopify/client.js';

const config = loadConfig();
const shopify = createShopifyClient(config, createTokenProvider(config));
const events = createEventStore(config.databasePath);

createApp({ config, shopify, events }).listen(config.port, () => {
  console.log(`API listening on port ${config.port} (store ${config.store}, API ${config.apiVersion})`);
});
