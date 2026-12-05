// Environment, read once at start. Missing required values fail loudly instead of running half-configured.
const env = process.env;

function int(name: string, fallback: number, min: number, max: number) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  return value;
}

export const isVercel = Boolean(env.VERCEL);
export const isProduction = isVercel || env.NODE_ENV === 'production';

export function databaseUrl() {
  const url = env.DATABASE_URL ?? env.POSTGRES_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

export const config = {
  port: int('PORT', 8787, 1, 65535),
  defaultRpm: int('DEFAULT_RPM', 60, 1, 100000),
  logRetentionDays: int('LOG_RETENTION_DAYS', 30, 1, 3650),
  upstreamTimeoutMs: int('UPSTREAM_TIMEOUT_MS', 120000, 1000, 290000),
  maxBodyBytes: int('MAX_BODY_BYTES', 4 * 1024 * 1024, 1024, 4.4 * 1024 * 1024),
  // Self-hosted Ollama on a LAN or localhost. Off in production so an admin typo cannot point the gateway at
  // internal services; on for local development and tests.
  allowPrivateUpstreams: env.ALLOW_PRIVATE_UPSTREAMS === '1' || (!isProduction && env.ALLOW_PRIVATE_UPSTREAMS !== '0'),
  corsOrigins: (env.CORS_ORIGINS ?? '').split(/[\s,]+/).filter(Boolean),
};

// The admin password and the master secret every derived key comes from (server/crypto.ts).
export function secrets() {
  const adminPassword = env.ADMIN_PASSWORD ?? '';
  const gatewaySecret = env.GATEWAY_SECRET ?? '';
  if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters');
  if (gatewaySecret.length < 32) throw new Error('GATEWAY_SECRET must be at least 32 characters (openssl rand -base64 48)');
  return { adminPassword, gatewaySecret };
}

// Optional first provider "ollama", created once when the providers table is empty: OLLAMA_BASE_URL, or
// Ollama Cloud (https://ollama.com) when only OLLAMA_API_KEY is set. Its key is not copied into the database:
// the provider reads OLLAMA_API_KEY at request time (server/providers/store.ts), so rotating the variable
// in Vercel takes effect on the next deploy. A key saved in the dashboard takes precedence.
export const BOOTSTRAP_NAME = 'ollama';
export function bootstrapProvider() {
  const baseUrl = env.OLLAMA_BASE_URL || (env.OLLAMA_API_KEY ? 'https://ollama.com' : '');
  if (!baseUrl) return null;
  return { name: BOOTSTRAP_NAME, type: 'ollama' as const, baseUrl };
}

export const envOllamaKey = () => env.OLLAMA_API_KEY || undefined;
