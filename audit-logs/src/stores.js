// Connecting stores. Shopify auth and GraphQL code is shared with Part 2.
import { createTokenProvider } from '../../backend/src/shopify/auth.js';
import { createShopifyClient } from '../../backend/src/shopify/client.js';
import { ACTOR_QUERY, UNKNOWN, pickActor } from './actor.js';
import { decrypt, encrypt } from './crypto.js';
import { SHOPIFY_TOPICS } from './normalize.js';

const SUBSCRIBE = `
  mutation Subscribe($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
      webhookSubscription { id }
      userErrors { message }
    }
  }
`;

export function createStoreService({ db, config, clientFactory }) {
  const clients = new Map();
  const makeClient = clientFactory ?? ((store) => {
    const settings = { store: store.shopDomain, clientId: store.clientId, clientSecret: store.clientSecret, apiVersion: config.apiVersion };
    return createShopifyClient(settings, createTokenProvider(settings));
  });

  async function findByDomain(shopDomain) {
    const [row] = await db.query(`SELECT * FROM stores WHERE shop_domain = $1 AND installation_status = 'connected'`, [shopDomain]);
    return row && { ...row, clientSecret: decrypt(row.token_reference, config.encryptionKey) };
  }

  async function register(graphql) {
    const uri = new URL('/api/webhooks/shopify', config.publicUrl).href;
    const results = [];
    for (const topic of SHOPIFY_TOPICS) {
      try {
        const data = await graphql(SUBSCRIBE, { topic: topic.toUpperCase().replace('/', '_'), sub: { uri, format: 'JSON' } });
        const errors = data.webhookSubscriptionCreate.userErrors.map((e) => e.message);
        const exists = errors.some((m) => /already been taken/i.test(m));
        results.push({ topic, ok: !errors.length || exists, error: errors.length && !exists ? errors.join('; ') : undefined });
      } catch (err) {
        results.push({ topic, ok: false, error: [err.message, ...(err.details ?? [])].join(' ') });
      }
    }
    return results;
  }

  return {
    findByDomain,

    async connect({ shopDomain, clientId, clientSecret }) {
      const graphql = makeClient({ shopDomain, clientId, clientSecret });
      // Proves the credentials work before anything is saved.
      const { shop } = await graphql('query ShopName { shop { name } }');
      const [store] = await db.query(
        `INSERT INTO stores (store_name, shop_domain, client_id, token_reference) VALUES ($1,$2,$3,$4)
         ON CONFLICT (shop_domain) DO UPDATE SET store_name = $1, client_id = $3, token_reference = $4,
           installation_status = 'connected', connected_at = now()
         RETURNING id, store_name, shop_domain, installation_status, connected_at`,
        [shop.name, shopDomain, clientId, encrypt(clientSecret, config.encryptionKey)],
      );
      clients.delete(store.id);
      const webhooks = config.publicUrl ? await register(graphql) : [];
      return { store, webhooks };
    },

    async disconnect(id) {
      const rows = await db.query(
        `UPDATE stores SET installation_status = 'disconnected', token_reference = NULL WHERE id = $1 RETURNING id`, [id]);
      clients.delete(id);
      return rows.length > 0;
    },

    async resolveActor(storeId, activity) {
      if (!activity.resourceId || !['Product', 'Collection', 'Discount'].includes(activity.resourceType)) return UNKNOWN;
      if (!clients.has(storeId)) {
        const [row] = await db.query('SELECT * FROM stores WHERE id = $1 AND token_reference IS NOT NULL', [storeId]);
        if (!row) return UNKNOWN;
        clients.set(storeId, makeClient({
          shopDomain: row.shop_domain, clientId: row.client_id, clientSecret: decrypt(row.token_reference, config.encryptionKey),
        }));
      }
      const data = await clients.get(storeId)(ACTOR_QUERY, { id: activity.resourceId });
      return pickActor(data.node?.events?.nodes ?? [], { action: activity.action, at: activity.eventAt });
    },
  };
}
