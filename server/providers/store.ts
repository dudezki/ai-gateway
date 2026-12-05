// Provider and model rows, with secrets sealed at rest (server/crypto.ts).
import { BOOTSTRAP_NAME, bootstrapProvider, envOllamaKey } from '../config.ts';
import { seal, unseal } from '../crypto.ts';
import { one, query } from '../db.ts';
import type { ProviderConfig, ProviderType } from './types.ts';

type ProviderRow = { id: string; name: string; type: ProviderType; base_url: string; secret: string | null; enabled: boolean; timeout_ms: number };
type Secret = { apiKey?: string; headers?: Record<string, string> };

export function sealSecret(secret: Secret) {
  return secret.apiKey || (secret.headers && Object.keys(secret.headers).length) ? seal(secret) : null;
}

export function readSecret(sealed: string | null): Secret {
  return sealed ? unseal<Secret>(sealed) : {};
}

export function toConfig(row: ProviderRow): ProviderConfig {
  const secret = readSecret(row.secret);
  return { id: row.id, name: row.name, type: row.type, baseUrl: row.base_url, apiKey: secret.apiKey ?? envKey(row), headers: secret.headers, timeoutMs: row.timeout_ms };
}

// The bootstrap Ollama provider falls back to OLLAMA_API_KEY from the environment.
const envKey = (row: { name: string; type: ProviderType }) => row.name === BOOTSTRAP_NAME && row.type === 'ollama' ? envOllamaKey() : undefined;

export async function providerById(id: string) {
  const row = await one<ProviderRow>('select * from providers where id = $1', [id]);
  return row ? { row, config: toConfig(row) } : null;
}

// The enabled model with this public id on an enabled provider.
export async function resolveModel(publicId: string) {
  const row = await one<ProviderRow & { model_id: string; upstream: string }>(
    `select p.*, m.id as model_id, m.upstream from models m join providers p on p.id = m.provider_id
      where m.id = $1 and m.enabled and p.enabled`, [publicId]);
  return row ? { publicId: row.model_id, upstream: row.upstream, provider: toConfig(row) } : null;
}

export async function ensureBootstrapProvider() {
  const boot = bootstrapProvider();
  if (!boot) return null;
  const row = await one<{ name: string }>(
    `insert into providers (name, type, base_url, secret)
     select $1, $2, $3, $4 where not exists (select 1 from providers) returning name`,
    [boot.name, boot.type, boot.baseUrl.replace(/\/+$/, ''), null]);
  return row?.name ?? null;
}

export async function listProviders() {
  const rows = await query<ProviderRow & { models: number; enabled_models: number; created_at: Date }>(
    `select p.*, count(m.id)::int as models, count(m.id) filter (where m.enabled)::int as enabled_models
       from providers p left join models m on m.provider_id = p.id group by p.id order by p.created_at`);
  return rows.map((row) => {
    const secret = readSecret(row.secret);
    return {
      id: row.id, name: row.name, type: row.type, baseUrl: row.base_url, enabled: row.enabled, timeoutMs: row.timeout_ms,
      hasApiKey: Boolean(secret.apiKey), keyFromEnv: !secret.apiKey && Boolean(envKey(row)), headerNames: Object.keys(secret.headers ?? {}),
      models: row.models, enabledModels: row.enabled_models, createdAt: row.created_at,
    };
  });
}
