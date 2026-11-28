# Shopify Technical Assignment

| Part | Folder | Notes | Status |
|---|---|---|---|
| 1. Theme and frontend | [`theme/`](theme) | [PART1.md](theme/PART1.md) | Built and checked in the preview |
| 2. Backend and Shopify APIs | [`backend/`](backend) | [README](backend/README.md) | Built, checked against a development store, deployed, and receiving real webhooks |
| 3. Centralized audit logs | [`audit-logs/`](audit-logs) | [README](audit-logs/README.md) | Prototype deployed and receiving real webhooks |

## Live links

- Product API: https://shopify-assignment-4e8c.onrender.com
- Master Logs dashboard: https://shopify-master-logs.onrender.com
- Theme preview: https://mcraft-mjdbgo4g.myshopify.com?preview_theme_id=160812859532 (development store, password protected)

API keys and the store password are shared separately. Free Render services sleep when idle, so the first request can take a minute.

`scripts/seed.mjs` adds sample content and metafields to a development store.

`theme/` is based on Shopify's Skeleton theme (see `theme/LICENSE.md`).

No credentials are committed. Copy `backend/.env.example` to `backend/.env`.
