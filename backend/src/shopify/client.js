// GraphQL client with timeouts, retries and error mapping.
//
// Retry rules:
//  - Throttled (HTTP 429 or THROTTLED): Shopify did not run the operation, so always retry.
//  - Network error or 5xx: the operation MAY have run. Retry only if `safeToRetry`
//    (queries, "set value" updates, and mutations carrying an @idempotent key).
import { ApiError } from '../lib/errors.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createShopifyClient(config, tokens, { fetchImpl = fetch, wait = sleep, maxRetries = 4 } = {}) {
  const url = `https://${config.store}/admin/api/${config.apiVersion}/graphql.json`;
  const backoff = (attempt) => Math.min(500 * 2 ** attempt, 8000) + Math.random() * 250;

  return async function graphql(query, variables = {}, { safeToRetry = !/^\s*mutation/.test(query) } = {}) {
    let refreshed = false;

    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < maxRetries;
      let res;
      let body;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': await tokens.getToken() },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) body = await res.json();
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (safeToRetry && canRetry) {
          await wait(backoff(attempt));
          continue;
        }
        throw new ApiError(502, 'SHOPIFY_UNREACHABLE', safeToRetry
          ? 'Could not reach Shopify'
          : 'Could not reach Shopify. The change may or may not have been applied; check before retrying.');
      }

      if (res.status === 401 && !refreshed) {
        refreshed = true;
        tokens.invalidate();
        continue;
      }
      if (res.status === 429) {
        if (canRetry) {
          await wait(Number(res.headers.get('retry-after')) * 1000 || backoff(attempt));
          continue;
        }
        throw new ApiError(503, 'SHOPIFY_THROTTLED', 'Shopify rate limit reached. Try again shortly.');
      }
      if (res.status >= 500 && safeToRetry && canRetry) {
        await wait(backoff(attempt));
        continue;
      }
      if (!res.ok) throw new ApiError(502, 'SHOPIFY_HTTP_ERROR', `Shopify returned HTTP ${res.status}`);

      if (body.errors?.length) {
        const codes = body.errors.map((e) => e.extensions?.code);
        if (codes.includes('THROTTLED')) {
          if (canRetry) {
            // Wait until the leaky bucket has refilled enough for this query.
            const cost = body.extensions?.cost;
            const deficit = cost ? cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable : 0;
            await wait(deficit > 0 ? (deficit / cost.throttleStatus.restoreRate) * 1000 : backoff(attempt));
            continue;
          }
          throw new ApiError(503, 'SHOPIFY_THROTTLED', 'Shopify rate limit reached. Try again shortly.');
        }
        if (codes.includes('INTERNAL_SERVER_ERROR') && safeToRetry && canRetry) {
          await wait(backoff(attempt));
          continue;
        }
        throw new ApiError(502, codes.includes('ACCESS_DENIED') ? 'SHOPIFY_ACCESS_DENIED' : 'SHOPIFY_GRAPHQL_ERROR',
          'Shopify rejected the request', body.errors.map((e) => e.message));
      }
      return body.data;
    }
  };
}

// Mutations report business-rule failures in userErrors with HTTP 200.
export function unwrap(payload) {
  if (payload.userErrors?.length) {
    const conflict = payload.userErrors.some((e) => /CHANGE_FROM_QUANTITY_STALE|COMPARE_QUANTITY_STALE/.test(e.code ?? ''));
    throw new ApiError(conflict ? 409 : 422, conflict ? 'INVENTORY_CONFLICT' : 'SHOPIFY_USER_ERROR',
      'Shopify did not accept the change',
      payload.userErrors.map(({ field, message, code }) => ({ field: field?.join('.'), message, code })));
  }
  return payload;
}
