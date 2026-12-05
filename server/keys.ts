// API key authentication for /v1. Keys are looked up by hash; a rotated key's previous hash keeps working
// until its grace period ends.
import type { IncomingMessage } from 'node:http';
import { sha256 } from './crypto.ts';
import { one, query } from './db.ts';
import { fail } from './http.ts';

export type ApiKey = { id: string; name: string; rpm: number | null; daily_tokens: number | null; allowed_models: string[] | null };

export function bearer(req: IncomingMessage) {
  const header = req.headers.authorization;
  if (typeof header === 'string' && /^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  const alt = req.headers['x-api-key'];
  return typeof alt === 'string' ? alt.trim() : '';
}

export async function authenticate(req: IncomingMessage): Promise<ApiKey> {
  const token = bearer(req);
  if (!token) fail(401, 'missing_api_key', 'Send your gateway API key as "Authorization: Bearer <key>".', 'authentication_error');
  if (!/^gw_[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'invalid_api_key', 'The API key is not valid.', 'authentication_error');
  const hash = sha256(token);
  const key = await one<ApiKey & { last_used_at: Date | null }>(
    `select id, name, rpm, daily_tokens, allowed_models, last_used_at from api_keys
      where revoked_at is null and (expires_at is null or expires_at > now())
        and (hash = $1 or (previous_hash = $1 and previous_expires_at > now()))`, [hash]);
  if (!key) fail(401, 'invalid_api_key', 'The API key is not valid, has expired or was revoked.', 'authentication_error');
  // Record use at most once a minute per key, to keep a write off most requests.
  if (!key!.last_used_at || Date.now() - key!.last_used_at.getTime() > 60_000) {
    await query('update api_keys set last_used_at = now() where id = $1', [key!.id]);
  }
  return key!;
}
