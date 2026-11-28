// Run after `shopify theme push` (locally or in CI) to record a theme deployment.
// Usage: npm run deploy:record -- <shop>.myshopify.com <themeId>
import { execFileSync } from 'node:child_process';
import { hmacBase64 } from '../src/crypto.js';

const [shopDomain, themeId] = process.argv.slice(2);
const { PUBLIC_URL, DEPLOY_WEBHOOK_SECRET, GITHUB_REF_NAME } = process.env;
if (!shopDomain || !themeId || !PUBLIC_URL || !DEPLOY_WEBHOOK_SECRET) {
  console.error('Need <shop> <themeId> arguments plus PUBLIC_URL and DEPLOY_WEBHOOK_SECRET');
  process.exit(1);
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const body = JSON.stringify({
  shopDomain,
  themeId,
  commit: git('rev-parse', 'HEAD'),
  author: git('log', '-1', '--format=%an'),
  branch: GITHUB_REF_NAME || git('rev-parse', '--abbrev-ref', 'HEAD'),
  message: git('log', '-1', '--format=%s'),
  files: git('show', '--name-only', '--format=', 'HEAD', '--', ':/theme').split('\n').filter(Boolean).slice(0, 50),
  status: 'succeeded',
  deployedAt: new Date().toISOString(),
});

const res = await fetch(new URL('/api/webhooks/deployments', PUBLIC_URL), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature-sha256': hmacBase64(body, DEPLOY_WEBHOOK_SECRET) },
  body,
});
console.log(res.status, await res.text());
process.exitCode = res.ok ? 0 : 1;
