# Part 3: Master Logs (prototype)

Central activity log for several Shopify stores. Admin API and webhooks, version **2026-10**.

## Architecture

```mermaid
flowchart LR
  A[Shopify store A] -->|signed webhooks| I
  B[Shopify store B] -->|signed webhooks| I
  C[CI/CD or deploy script] -->|signed deployment event| I
  I[Ingestion: verify HMAC, validate] -->|insert, unique delivery ID| Q[(webhook_deliveries<br>inbox and queue)]
  Q --> W[Worker: normalize, classify,<br>diff, attribute, retry]
  W <--> S[(snapshots)]
  W -->|events timeline lookup| API[Shopify Admin GraphQL]
  W --> D[(activities)]
  D --> R[Read API with<br>store-level authorization]
  R --> UI[Dashboard in IST, CSV export]
```

**Flow.** A webhook is verified with that store's secret, saved, and answered immediately. A worker then processes it. Failures retry with exponential backoff; after 5 attempts the delivery is marked `dead` and can be retried through the API.

**Database.** Postgres: relational filtering and pagination, unique constraints for idempotency, transactions, and `JSONB` for varying before/after values. Without `DATABASE_URL` it runs on embedded PGlite, so local setup needs no server. Schema: [schema.sql](schema.sql).

Shopify auth and the GraphQL client are shared with `../backend/src/shopify`.

## Event coverage

| Category | Status | Source |
|---|---|---|
| Products | Implemented | `products/create`, `update`, `delete` |
| Collections | Implemented | `collections/create`, `update`, `delete` |
| Discounts | Implemented, not tested against live deliveries | `discounts/create`, `update`, `delete` |
| Themes | Implemented, not tested against live deliveries | `themes/create`, `update`, `publish`, `delete` |
| Theme code deployments | Implemented | Signed deployment webhook from a script or CI |
| App removal | Implemented, not tested against live deliveries | `app/uninstalled` |
| Pages, blogs, articles | Proposed | No webhook topic was found for these in 2026-10. Poll the Admin API and compare, and read the `events` timeline |
| Navigation menus | Proposed | Scheduled snapshot of menus and compare |
| Store settings | Partial at best | Compare periodic `shop` snapshots; many settings are not exposed |
| Staff, roles, permissions | Not covered | Access to staff data is restricted to certain plans and permissions |

This is not complete coverage of admin activity.

## Actor identification

Resource webhooks do not identify who made a change. The worker then looks at the resource's Shopify `events` timeline:

- A match needs a compatible action within 15 seconds. `attributeToApp` gives actor type `app` with the app title; `attributeToUser` gives `staff` with the author name.
- Otherwise the actor is stored as `unknown` and shown as "Unknown / not supplied by event source". The store owner is never assumed.
- The match is by time, so it is evidence rather than proof; the record says how it was found.
- The timeline does not record every edit, so many updates stay unknown. Deleted resources cannot be queried.
- Collaborators are not distinguished from staff.

## Before and after values

Webhooks carry the new state only. The service keeps a snapshot per resource and compares.

- The first event for a resource has no previous values, and the record says so.
- Deletions show the last known values, if any.
- Only listed fields are compared (see `src/normalize.js`). Collection product membership is not in the payload.
- A future improvement is a baseline sync when a store connects.

## Theme and code changes

| Path | What is captured |
|---|---|
| Theme editor or Admin | `themes/*` webhooks: the theme changed, not which file or line |
| Theme files through APIs | Not captured as file diffs. Proposed: snapshot file checksums and compare |
| Git / CI deployment | Commit, author, branch, files, target theme and status from the deployment webhook. The source diff stays in Git |

Record a deployment after `shopify theme push`, with `PUBLIC_URL` and `DEPLOY_WEBHOOK_SECRET` set:

```
npm run deploy:record -- your-store.myshopify.com <themeId>
```

The reported author is the Git commit author, not necessarily who ran the deployment. In CI, the same script would run as a step after the push.

## Setup

1. App scopes: `read_products`, `read_discounts`, `read_themes` (plus those of Part 2 if it is the same app). Release the version and approve the new scopes on the store.
2. Copy `.env.example` to `.env` and set long random values.
3. `npm install`, then `npm start`. Open `http://localhost:3100` and enter `ADMIN_API_KEY`.
4. Connect a store (this registers the webhooks when `PUBLIC_URL` is set):

```
node --env-file=../backend/.env --env-file=.env scripts/connect-store.js <service URL>
```

The response lists each topic and whether registration worked.

### Render

Web service from the repository with an **empty root directory** (it imports from `backend/`):

- Build: `npm install --prefix audit-logs`
- Start: `npm start --prefix audit-logs`
- Environment: `ADMIN_API_KEY`, `ENCRYPTION_KEY`, `DEPLOY_WEBHOOK_SECRET`, `PUBLIC_URL` (this service's URL), `DATABASE_URL` (Render Postgres), `NODE_VERSION=22.14.0`

## API

All routes except `/health` and the two webhooks need `x-api-key`.

| Method and path | Purpose |
|---|---|
| `POST /api/stores/connect` | `{shopDomain, clientId, clientSecret}`, admin |
| `GET /api/stores`, `DELETE /api/stores/:id` | List, disconnect (admin; the secret is erased) |
| `POST /api/webhooks/shopify` | Shopify deliveries |
| `POST /api/webhooks/deployments` | Deployment events |
| `GET /api/activities` | Filters `storeId, category, action, actorType, from, to, q`; `page`, `limit` |
| `GET /api/activities/:id`, `/summary`, `/export` | Detail, metrics, CSV (5000 rows at most) |
| `GET /api/deliveries/failed`, `POST /api/deliveries/:id/retry` | Dead letters, admin |

Sample payloads: [samples/events.json](samples/events.json).

## Testing

- `npm test`: signatures, encryption, duplicates, out-of-order events, diffs, deletion, store-level access, deployments, CSV safety, dead-lettering, actor matching.
- Checked locally on 28 Nov 2026 with a development store: connect, a real product creation attributed through the events timeline, an update correctly left unknown, before/after display and a deployment record. The webhook deliveries in that run were signed locally, not sent by Shopify.

Checked on the deployed service on 28 Nov 2026: all 14 webhook topics registered, and real Shopify deliveries for product updates and a collection creation appeared on the dashboard. A second rename showed the title before and after. The product updates had an unknown actor; the collection creation was attributed to the app "Shopify Web", Shopify's label for its web admin, which does not identify the person.

## Walkthrough questions

1. **Onboarding and disconnecting.** Each store is connected with its own credentials, verified before saving, and the secret is AES-256-GCM encrypted. Disconnecting or uninstalling erases it. This works for apps and stores in one organisation. Other merchants would need the OAuth install flow and a managed secret store. Disconnecting does not remove webhook subscriptions yet; their deliveries are rejected.
2. **Verify, deduplicate, process.** HMAC over the raw body with the store's secret; unique `(store, source, delivery ID)`; inbox table, then worker; activity, snapshot and status written in one transaction.
3. **Late or out-of-order events.** Event time and received time are stored separately. An update older than the snapshot is recorded, flagged and not applied.
4. **Missing actor.** Timeline match, else unknown. Never guessed.
5. **Git/CI versus Admin.** Separate sources, see the table above.
6. **Scaling.** Run workers separately using a managed queue, partitioned by store and resource to keep order; partition `activities` by month; replace offset with cursor pagination; cache summaries; add read replicas; stay within each store's API rate limit.
7. **Retention and access.** Proposed: activities for 12 months, then archive or delete; processed payloads are already cleared; dead payloads should expire after 30 days. Admins see all stores, viewers only theirs; exports follow the same rule. Actor names are personal data and need a deletion process.

## Limitations and roadmap

- One in-process worker; run a single instance.
- API keys instead of user accounts, roles and access logs.
- No automatic retention job, baseline sync or reconciliation of missed webhooks.
- The dashboard refreshes by polling every 5 seconds.

Next: baseline sync and scheduled reconciliation, polling for pages, blogs and menus, theme file checksums, OAuth install, user accounts, alerts.
