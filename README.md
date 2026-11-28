# Shopify Technical Assignment

| Part | Folder | Notes | Status |
|---|---|---|---|
| 1. Theme and frontend | [`theme/`](theme) | [PART1.md](theme/PART1.md) | Built and checked in the preview |
| 2. Backend and Shopify APIs | [`backend/`](backend) | [README](backend/README.md) | Built, checked against a development store, deployed, and receiving real webhooks |
| 3. Centralized audit logs | [`audit-logs/`](audit-logs) | [README](audit-logs/README.md) | Prototype checked locally; not yet deployed |

`scripts/seed.mjs` adds sample content and metafields to a development store.

`theme/` is based on Shopify's Skeleton theme (see `theme/LICENSE.md`).

No credentials are committed. Copy `backend/.env.example` to `backend/.env`.
