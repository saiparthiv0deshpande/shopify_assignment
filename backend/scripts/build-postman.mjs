// Regenerates postman_collection.json.
import { writeFileSync } from 'node:fs';

const auth = { key: 'x-api-key', value: '{{apiKey}}' };
const request = (name, method, path, body, test) => ({
  name,
  request: {
    method,
    header: [auth, ...(body ? [{ key: 'Content-Type', value: 'application/json' }] : [])],
    url: `{{baseUrl}}${path}`,
    ...(body && { body: { mode: 'raw', raw: JSON.stringify(body, null, 2) } }),
  },
  ...(test && { event: [{ listen: 'test', script: { exec: test } }] }),
});

const signedWebhook = {
  name: 'Webhook: signed products/update (send twice to see duplicate protection)',
  event: [{ listen: 'prerequest', script: { exec: [
    "const hmac = CryptoJS.HmacSHA256(pm.request.body.raw, pm.variables.get('clientSecret'));",
    "pm.request.headers.upsert({ key: 'X-Shopify-Hmac-Sha256', value: CryptoJS.enc.Base64.stringify(hmac) });",
  ] } }],
  request: {
    method: 'POST',
    url: '{{baseUrl}}/api/webhooks/products-update',
    header: [
      { key: 'Content-Type', value: 'application/json' },
      { key: 'X-Shopify-Topic', value: 'products/update' },
      { key: 'X-Shopify-Shop-Domain', value: '{{shop}}' },
      { key: 'X-Shopify-Webhook-Id', value: 'postman-delivery-1' },
    ],
    body: { mode: 'raw', raw: '{"id":1,"admin_graphql_api_id":"gid://shopify/Product/1","title":"Sample","status":"active"}' },
  },
};

const collection = {
  info: { name: 'Shopify Product API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  variable: [
    ['baseUrl', 'http://localhost:3000'], ['apiKey', ''], ['clientSecret', ''], ['shop', 'your-store.myshopify.com'],
    ['productId', ''], ['variantId', ''], ['locationId', ''], ['cursor', ''],
  ].map(([key, value]) => ({ key, value })),
  item: [
    request('Health', 'GET', '/health'),
    request('List locations (saves locationId)', 'GET', '/api/locations', null, [
      "pm.collectionVariables.set('locationId', pm.response.json().data[0].id);",
    ]),
    request('List products (saves cursor)', 'GET', '/api/products?limit=5&status=active', null, [
      "pm.collectionVariables.set('cursor', pm.response.json().pageInfo.endCursor);",
    ]),
    request('List products: next page', 'GET', '/api/products?limit=5&status=active&cursor={{cursor}}'),
    request('Create product (saves IDs)', 'POST', '/api/products', {
      title: 'API Test Tee', description: '<p>Created by the API</p>', vendor: 'mCraft', productType: 'Apparel',
      tags: ['api-test'], optionName: 'Size', locationId: '{{locationId}}',
      variants: [
        { optionValue: 'S', price: '499.00', sku: 'TEE-S', quantity: 10 },
        { optionValue: 'M', price: '499.00', compareAtPrice: '599.00', sku: 'TEE-M', quantity: 5 },
      ],
    }, [
      'const product = pm.response.json().data;',
      "pm.collectionVariables.set('productId', product.id.split('/').pop());",
      "pm.collectionVariables.set('variantId', product.variants[0].id);",
    ]),
    request('Update product, price and stock', 'PUT', '/api/products/{{productId}}', {
      title: 'API Test Tee (updated)', status: 'ACTIVE',
      variants: [{ id: '{{variantId}}', price: '449.00' }],
      inventory: [{ variantId: '{{variantId}}', locationId: '{{locationId}}', quantity: 25 }],
    }),
    request('Validation error (400)', 'POST', '/api/products', { colour: 'red' }),
    signedWebhook,
    request('Recorded webhook events', 'GET', '/api/webhook-events'),
  ],
};

writeFileSync(new URL('../postman_collection.json', import.meta.url), JSON.stringify(collection, null, 2) + '\n');
