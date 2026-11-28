// Connects a store to a running Master Logs service and registers its webhooks.
// Run from audit-logs/:
//   node --env-file=../backend/.env --env-file=.env scripts/connect-store.js https://your-service.onrender.com
const url = process.argv[2];
const { ADMIN_API_KEY, SHOPIFY_STORE, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET } = process.env;
if (!url || !ADMIN_API_KEY || !SHOPIFY_STORE || !SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) {
  console.error('Need the service URL, ADMIN_API_KEY and the SHOPIFY_STORE, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET variables');
  process.exit(1);
}

const res = await fetch(new URL('/api/stores/connect', url), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-api-key': ADMIN_API_KEY },
  body: JSON.stringify({ shopDomain: SHOPIFY_STORE, clientId: SHOPIFY_CLIENT_ID, clientSecret: SHOPIFY_CLIENT_SECRET }),
});
console.log(res.status, JSON.stringify(await res.json(), null, 2));
process.exitCode = res.ok ? 0 : 1;
