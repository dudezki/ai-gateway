// Key generation and hashing, provider secret sealing, and admin session signing. Every key is derived from
// GATEWAY_SECRET with HKDF under its own label, so one compromised purpose does not expose another.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { secrets } from './config.ts';

let derived: { seal: Buffer; session: Buffer } | null = null;
function keys() {
  if (!derived) {
    const master = Buffer.from(secrets().gatewaySecret, 'utf8');
    const derive = (label: string) => Buffer.from(hkdfSync('sha256', master, 'ai-gateway', label, 32));
    derived = { seal: derive('provider-secrets'), session: derive('admin-session') };
  }
  return derived;
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function equalText(a: string, b: string) {
  // Compare digests so the comparison takes the same time whatever the lengths.
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

// API keys: "gw_" + 43 base64url characters (32 random bytes). The prefix shown in the dashboard is not secret.
export function newApiKey() {
  const key = 'gw_' + randomBytes(32).toString('base64url');
  return { key, hash: sha256(key), prefix: key.slice(0, 10) };
}

export function seal(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys().seal, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function unseal<T>(sealed: string): T {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('unknown secret format');
  const decipher = createDecipheriv('aes-256-gcm', keys().seal, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')) as T;
}

// Admin sessions are stateless signed tokens: "<expiry>.<nonce>.<hmac>". Changing GATEWAY_SECRET or
// ADMIN_PASSWORD ends every session, because the password digest is part of what is signed.
function sessionMac(payload: string) {
  return createHmac('sha256', keys().session).update(payload + '|' + sha256(secrets().adminPassword)).digest('base64url');
}

export function signSession(ttlSeconds: number) {
  const payload = `${Math.floor(Date.now() / 1000) + ttlSeconds}.${randomBytes(9).toString('base64url')}`;
  return `${payload}.${sessionMac(payload)}`;
}

export function verifySession(token: string | undefined) {
  if (!token) return false;
  const last = token.lastIndexOf('.');
  if (last < 0) return false;
  const payload = token.slice(0, last);
  const expiry = Number(payload.split('.')[0]);
  if (!Number.isFinite(expiry) || expiry < Date.now() / 1000) return false;
  return equalText(token.slice(last + 1), sessionMac(payload));
}
