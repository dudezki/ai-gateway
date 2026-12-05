// Upstream address checks. The gateway calls only the provider addresses an admin saved, and in production
// refuses ones that resolve to loopback, private or link-local addresses (ALLOW_PRIVATE_UPSTREAMS=1 lifts it).
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { config, isProduction } from './config.ts';
import { fail } from './http.ts';

function privateAddress(address: string) {
  const v4 = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = address.toLowerCase();
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

export function normalizeBaseUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return fail(400, 'invalid_base_url', 'Enter the provider address as a full URL, such as https://ollama.com.'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail(400, 'invalid_base_url', 'The provider address must use https.');
  if (url.protocol === 'http:' && isProduction && !config.allowPrivateUpstreams) fail(400, 'insecure_base_url', 'The provider address must use https in production.');
  if (url.username || url.password) fail(400, 'invalid_base_url', 'Put credentials in the API key field, not in the address.');
  url.hash = ''; url.search = '';
  return url.toString().replace(/\/+$/, '');
}

export async function assertPublicHost(baseUrl: string) {
  if (config.allowPrivateUpstreams) return;
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => fail(400, 'unresolvable_host', `The provider host ${host} does not resolve.`));
  if (addresses.some((item) => privateAddress(item.address))) {
    fail(400, 'private_upstream', 'The provider address resolves to a private network. Set ALLOW_PRIVATE_UPSTREAMS=1 to allow it.');
  }
}
