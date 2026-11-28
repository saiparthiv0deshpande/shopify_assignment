// Client credentials grant: for an app and a store owned by the same organisation.
// The token lasts about 24 hours, so it is cached in memory and renewed before expiry.
import { ApiError } from '../lib/errors.js';

export function createTokenProvider(config, fetchImpl = fetch) {
  let cached = null;
  let pending = null;

  async function request() {
    const res = await fetchImpl(`https://${config.store}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: config.clientId,
        client_secret: config.clientSecret,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    // The response body is not logged: it can contain credentials.
    if (!res.ok) {
      throw new ApiError(502, 'SHOPIFY_AUTH_FAILED', `Shopify rejected the app credentials (HTTP ${res.status}). Check the keys and that the app is installed.`);
    }
    const body = await res.json();
    cached = { token: body.access_token, expiresAt: Date.now() + (body.expires_in - 300) * 1000 };
    return cached.token;
  }

  return {
    async getToken() {
      if (cached && Date.now() < cached.expiresAt) return cached.token;
      // Concurrent requests share one token call.
      pending ??= request().finally(() => (pending = null));
      return pending;
    },
    invalidate() {
      cached = null;
    },
  };
}
