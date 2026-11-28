# Shopify Product Management API

Node.js (Express 5) service over the Shopify **Admin GraphQL API, version 2026-10**.

## Setup

Requires Node 22.13 or later.

1. In the Shopify Dev Dashboard, create an app, add the scopes below, release the version and install it on a development store owned by the same organisation.
2. Copy `.env.example` to `.env` and fill it in.
3. Run:

```
npm install
npm start
```

### Scopes

| Scope | Used for |
|---|---|
| `read_products`, `write_products` | List, create and update products and variants; `products/update` webhook |
| `read_inventory`, `write_inventory` | Inventory items, levels and quantities |
| `read_locations` | Finding the location that holds stock |

### Environment variables

| Name | Meaning |
|---|---|
| `SHOPIFY_STORE` | `your-store.myshopify.com` |
| `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | App credentials. The secret also verifies webhooks |
| `SHOPIFY_API_VERSION` | Defaults to `2026-10` |
| `SHOPIFY_LOCATION_ID` | Optional default Location GID |
| `API_KEY` | Callers send it as `x-api-key` |
| `PORT`, `DATABASE_PATH` | Server port and SQLite file |
| `PUBLIC_URL` | Public HTTPS address, used only to register the webhook |

## Endpoints

All `/api` routes except the webhook need the `x-api-key` header.

| Method and path | Description |
|---|---|
| `GET /health` | Liveness check |
| `GET /api/products?limit&cursor&status` | `limit` 1-50 (default 20); `status` is ACTIVE, DRAFT or ARCHIVED. Returns `data` and `pageInfo` |
| `POST /api/products` | `title` required. Optional `description`, `vendor`, `productType`, `tags`, `status` (default DRAFT), `optionName`, `locationId`, `variants[{optionValue, price, compareAtPrice, sku, quantity}]` |
| `PUT /api/products/:id` | Any of the product fields, `variants[{id, price, compareAtPrice, sku}]`, `inventory[{variantId, locationId, quantity, changeFromQuantity}]` |
| `GET /api/locations` | Location IDs |
| `POST /api/webhooks/products-update` | Shopify webhook receiver (HMAC authenticated) |
| `GET /api/webhook-events` | Last 50 recorded events |

`:id` is the numeric product ID. Each list item includes the first 10 variants; `hasMoreVariants` says when there are more.

Errors look like `{ "error": { "code", "message", "details", "applied" } }`.

| Status | Meaning |
|---|---|
| 400 | Invalid input |
| 401 | Bad API key or webhook signature |
| 404 | Product or route not found |
| 409 | Stock changed since `changeFromQuantity` |
| 422 | Shopify `userErrors` |
| 502 / 503 | Shopify failure / rate limited |

## Architecture

```
client  -> Express route -> validation -> Shopify client -> Admin GraphQL API
Shopify -> webhook route -> HMAC check -> validation -> SQLite (unique webhook ID)
```

`src/shopify/queries.js` holds every query and mutation.

### API 2026-10 decisions

- **Create** uses `productSet` (synchronous): product, options, variants and stock in one operation.
- **Update** uses `productUpdate`, `productVariantsBulkUpdate` and the inventory mutations. `productSet` is avoided here because omitted list entries would be removed.
- **Inventory** is not a product field. A quantity belongs to an inventory item at a location. The API sets the `available` quantity with `inventorySetQuantities`, or `inventoryActivate` if the item is not yet stocked there.
- Inventory mutations carry an `@idempotent` key.
- `changeFromQuantity` is optional. Without it the quantity is overwritten; with it, a stale value returns 409.

### Reliability

- 15 second timeout, exponential backoff with jitter, up to 4 retries.
- Throttling waits for `Retry-After` or the bucket refill time.
- Creation is not retried after a network failure, to avoid duplicate products.
- Webhooks are verified against the raw body, deduplicated by `X-Shopify-Webhook-Id`, and duplicates return 200.
- Tokens come from the client credentials grant, cached in memory and renewed before expiry. Secrets and bodies are not logged.

## Webhook setup

Deploy the service (or use a tunnel), set `PUBLIC_URL`, then:

```
npm run webhook:register
```

Edit a product in the Shopify admin, then call `GET /api/webhook-events`.

## Testing

- `npm test`: 16 tests with Shopify replaced by fakes (validation, auth, pagination, create/update, retries, HMAC, duplicates).
- All GraphQL operations were validated against the 2026-10 schema of a development store.
- Checked live against a development store on 28 Nov 2026: authentication, locations, two pages of cursor pagination with a status filter, creating a two-variant product with stock, updating title, status, price and quantity, activating stock at a second location, and a stale `changeFromQuantity` returning 409. Real `products/update` webhooks from Shopify reached the deployed Render service, passed signature verification and were recorded. Duplicate protection was checked with signed local requests.
- `postman_collection.json`: set `apiKey`, `clientSecret` and `shop` in the collection variables, then run the requests in order. Do not export the filled-in values.

## Deploying to Render

Web service, root directory `backend`, build `npm install`, start `npm start`, plus the environment variables above.

## Assumptions and limitations

- One store per deployment.
- Updates span several mutations with no transaction; on failure, `applied` lists what succeeded.
- A single `API_KEY` protects the API; there are no per-user roles.
- SQLite on Render's default disk is lost on redeploy or restart. Use a persistent disk or Postgres for durable records.
- Webhooks are stored synchronously with no queue. Event ordering is not reconciled.
- Creating a product does not publish it to a sales channel.
- Products with more than one option, media upload and deletion are not supported.
- `node:sqlite` prints an experimental warning on some Node versions.
