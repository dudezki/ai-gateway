// Admin API under /api/admin, for the dashboard. One admin identity: ADMIN_PASSWORD signs in and gets an
// HttpOnly, SameSite=Strict session cookie. Writes also need the x-gateway-admin header (a custom header a
// cross-site form or fetch cannot send without a CORS preflight the gateway never grants).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config, isProduction, secrets } from './config.ts';
import { equalText, newApiKey, signSession, verifySession } from './crypto.ts';
import { one, query, transaction } from './db.ts';
import { chatCompletions } from './gateway.ts';
import { clientIp, cookies, fail, HttpError, isObject, readJson, sendError, sendJson } from './http.ts';
import { takeRequest } from './limits.ts';
import { assertPublicHost, normalizeBaseUrl } from './net.ts';
import { adapters, providerTypes } from './providers/index.ts';
import { listProviders, providerById, readSecret, sealSecret } from './providers/store.ts';
import type { ProviderType } from './providers/types.ts';

const COOKIE = 'gw_admin';
const SESSION_SECONDS = 12 * 60 * 60;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// Header names an admin may not set as provider extras: the gateway owns these.
const RESERVED_HEADERS = new Set(['authorization', 'content-type', 'content-length', 'host', 'accept', 'cookie', 'connection', 'transfer-encoding']);

function sessionCookie(req: IncomingMessage, value: string, maxAge: number) {
  const secure = isProduction || req.headers['x-forwarded-proto'] === 'https';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function audit(req: IncomingMessage, action: string, target?: string | null) {
  await query('insert into admin_events (action, target, ip) values ($1, $2, $3)', [action, target ?? null, clientIp(req)]);
}

// Text fields: trimmed strings within a length, or a 400 naming the field.
function text(body: Record<string, unknown>, field: string, max: number, required = true) {
  const value = body[field];
  if (value === undefined || value === null || value === '') {
    if (required) fail(400, `missing_${field}`, `"${field}" is required.`);
    return undefined;
  }
  if (typeof value !== 'string' || value.trim().length > max) fail(400, `invalid_${field}`, `"${field}" must be text of at most ${max} characters.`);
  return (value as string).trim();
}

function optionalInt(body: Record<string, unknown>, field: string, min: number, max: number) {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) fail(400, `invalid_${field}`, `"${field}" must be a whole number from ${min} to ${max}.`);
  return value as number;
}

async function body(req: IncomingMessage) {
  const value = await readJson(req, 256 * 1024);
  if (!isObject(value)) fail(400, 'invalid_body', 'The body must be a JSON object.');
  return value as Record<string, unknown>;
}

// ---- keys -------------------------------------------------------------------------------------------------

const keyColumns = `id, name, prefix, rpm, daily_tokens as "dailyTokens", allowed_models as "allowedModels", expires_at as "expiresAt",
  created_at as "createdAt", rotated_at as "rotatedAt", revoked_at as "revokedAt", last_used_at as "lastUsedAt",
  case when previous_expires_at > now() then previous_expires_at end as "previousValidUntil"`;

async function keySettings(input: Record<string, unknown>) {
  const allowed = input.allowedModels;
  if (allowed !== undefined && allowed !== null && (!Array.isArray(allowed) || allowed.length > 200 || allowed.some((item) => typeof item !== 'string' || !item || item.length > 128))) {
    fail(400, 'invalid_allowedModels', '"allowedModels" must be a list of model ids, or null for all models.');
  }
  let expiresAt: Date | null | undefined;
  if (input.expiresAt === null || input.expiresAt === '') expiresAt = null;
  else if (input.expiresAt !== undefined) {
    expiresAt = new Date(String(input.expiresAt));
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() < Date.now()) fail(400, 'invalid_expiresAt', '"expiresAt" must be a future date.');
  }
  return {
    rpm: optionalInt(input, 'rpm', 1, 100000),
    dailyTokens: optionalInt(input, 'dailyTokens', 1, 2_000_000_000),
    allowedModels: allowed === undefined ? undefined : (allowed as string[] | null)?.length ? [...new Set(allowed as string[])] : null,
    expiresAt,
  };
}

async function keysRoutes(req: IncomingMessage, res: ServerResponse, path: string) {
  if (path === '/keys' && req.method === 'GET') {
    return sendJson(res, 200, { keys: await query(`select ${keyColumns} from api_keys order by revoked_at nulls first, created_at desc`), defaultRpm: config.defaultRpm });
  }
  if (path === '/keys' && req.method === 'POST') {
    const input = await body(req);
    const name = text(input, 'name', 80)!;
    const settings = await keySettings(input);
    const created = newApiKey();
    const row = await one<{ id: string }>(
      `insert into api_keys (name, prefix, hash, rpm, daily_tokens, allowed_models, expires_at) values ($1, $2, $3, $4, $5, $6, $7) returning ${keyColumns}`,
      [name, created.prefix, created.hash, settings.rpm ?? null, settings.dailyTokens ?? null, settings.allowedModels ?? null, settings.expiresAt ?? null]);
    await audit(req, 'key.create', row!.id);
    // The only time the full key leaves the server.
    return sendJson(res, 201, { key: row, secret: created.key });
  }
  const match = path.match(new RegExp(`^/keys/(${UUID})(?:/(rotate|revoke))?$`));
  if (!match) return false;
  const [, id, action] = match;
  if (!action && req.method === 'PATCH') {
    const input = await body(req);
    const settings = await keySettings(input);
    const name = text(input, 'name', 80, false);
    const row = await one(
      `update api_keys set name = coalesce($2, name),
         rpm = case when $3 then $4 else rpm end, daily_tokens = case when $5 then $6 else daily_tokens end,
         allowed_models = case when $7 then $8 else allowed_models end, expires_at = case when $9 then $10 else expires_at end
       where id = $1 and revoked_at is null returning ${keyColumns}`,
      [id, name ?? null, settings.rpm !== undefined, settings.rpm ?? null, settings.dailyTokens !== undefined, settings.dailyTokens ?? null,
        settings.allowedModels !== undefined, settings.allowedModels ?? null, settings.expiresAt !== undefined, settings.expiresAt ?? null]);
    if (!row) fail(404, 'key_not_found', 'No active key with this id.');
    await audit(req, 'key.update', id);
    return sendJson(res, 200, { key: row });
  }
  if (action === 'rotate' && req.method === 'POST') {
    const input = await body(req);
    const grace = optionalInt(input, 'graceMinutes', 0, 7 * 24 * 60) ?? 0;
    const created = newApiKey();
    const row = await one(
      `update api_keys set previous_hash = case when $3 > 0 then hash end,
         previous_expires_at = case when $3 > 0 then now() + make_interval(mins => $3) end,
         hash = $2, prefix = $4, rotated_at = now()
       where id = $1 and revoked_at is null returning ${keyColumns}`, [id, created.hash, grace, created.prefix]);
    if (!row) fail(404, 'key_not_found', 'No active key with this id.');
    await audit(req, 'key.rotate', id);
    return sendJson(res, 200, { key: row, secret: created.key });
  }
  if (action === 'revoke' && req.method === 'POST') {
    const row = await one(`update api_keys set revoked_at = coalesce(revoked_at, now()), previous_hash = null, previous_expires_at = null where id = $1 returning ${keyColumns}`, [id]);
    if (!row) fail(404, 'key_not_found', 'No key with this id.');
    await audit(req, 'key.revoke', id);
    return sendJson(res, 200, { key: row });
  }
  return false;
}

// ---- providers and models ---------------------------------------------------------------------------------

function headersInput(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return {};
  if (!isObject(value) || Object.keys(value).length > 10) fail(400, 'invalid_headers', '"headers" must be an object of at most 10 header names and values.');
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    const lower = name.toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(lower) || RESERVED_HEADERS.has(lower)) fail(400, 'invalid_headers', `The header "${name}" cannot be set here.`);
    if (typeof raw !== 'string' || raw.length > 2048 || /[\r\n]/.test(raw)) fail(400, 'invalid_headers', `The value of "${name}" is not valid.`);
    out[lower] = raw as string;
  }
  return out;
}

async function discover(providerId: string) {
  const found = await providerById(providerId);
  if (!found) fail(404, 'provider_not_found', 'No provider with this id.');
  await assertPublicHost(found!.config.baseUrl);
  let upstream;
  try {
    upstream = await adapters[found!.config.type].listModels(found!.config, AbortSignal.timeout(15000));
  } catch (error) {
    const status = (error as { status?: number }).status;
    fail(502, 'discovery_failed', status === 401 || status === 403 ? 'The provider rejected the API key.' : `Could not list models: ${(error as Error).message}`.slice(0, 300), 'upstream_error');
  }
  return transaction(async (client) => {
    let added = 0;
    for (const model of upstream!) {
      const existing = await client.query('select id from models where provider_id = $1 and upstream = $2', [providerId, model.id]);
      if (existing.rowCount) {
        await client.query('update models set details = $3 where provider_id = $1 and upstream = $2', [providerId, model.id, { ...model.details, available: true }]);
        continue;
      }
      // Public id: the provider's name for it, or "<provider>/<name>" if another provider already uses that id.
      const taken = await client.query('select 1 from models where id = $1', [model.id]);
      const publicId = taken.rowCount ? `${found!.config.name}/${model.id}` : model.id;
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(publicId)) continue;
      await client.query('insert into models (id, provider_id, upstream, details) values ($1, $2, $3, $4) on conflict do nothing', [publicId, providerId, model.id, { ...model.details, available: true }]);
      added += 1;
    }
    const names = upstream!.map((item) => item.id);
    await client.query(`update models set details = details || '{"available": false}' where provider_id = $1 and not (upstream = any($2))`, [providerId, names]);
    return { found: names.length, added };
  });
}

async function providerRoutes(req: IncomingMessage, res: ServerResponse, path: string) {
  if (path === '/providers' && req.method === 'GET') return sendJson(res, 200, { providers: await listProviders(), types: providerTypes });
  if (path === '/providers' && req.method === 'POST') {
    const input = await body(req);
    const name = text(input, 'name', 40)!.toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) fail(400, 'invalid_name', 'Use lowercase letters, digits and hyphens for the name.');
    const type = input.type as ProviderType;
    if (!providerTypes.includes(type)) fail(400, 'invalid_type', `"type" must be one of ${providerTypes.join(', ')}.`);
    const baseUrl = normalizeBaseUrl(text(input, 'baseUrl', 500)!);
    await assertPublicHost(baseUrl);
    const timeoutMs = optionalInt(input, 'timeoutMs', 1000, 290000) ?? config.upstreamTimeoutMs;
    const secret = sealSecret({ apiKey: text(input, 'apiKey', 4096, false), headers: headersInput(input.headers) });
    const row = await one<{ id: string }>('insert into providers (name, type, base_url, secret, timeout_ms) values ($1, $2, $3, $4, $5) on conflict (name) do nothing returning id',
      [name, type, baseUrl, secret, timeoutMs]);
    if (!row) fail(409, 'provider_exists', `A provider named "${name}" already exists.`);
    await audit(req, 'provider.create', row!.id);
    return sendJson(res, 201, { provider: (await listProviders()).find((item) => item.id === row!.id) });
  }
  const match = path.match(new RegExp(`^/providers/(${UUID})(?:/(test|discover))?$`));
  if (!match) return false;
  const [, id, action] = match;
  if (!action && req.method === 'PATCH') {
    const input = await body(req);
    const found = await providerById(id);
    if (!found) fail(404, 'provider_not_found', 'No provider with this id.');
    const baseUrl = input.baseUrl !== undefined ? normalizeBaseUrl(text(input, 'baseUrl', 500)!) : found!.row.base_url;
    if (input.baseUrl !== undefined) await assertPublicHost(baseUrl);
    const current = readSecret(found!.row.secret);
    // apiKey: omitted keeps it, "" or null clears it, a value replaces it. Same for headers.
    const apiKey = input.apiKey === undefined ? current.apiKey : text(input, 'apiKey', 4096, false);
    const headers = headersInput(input.headers) ?? current.headers;
    const enabled = input.enabled === undefined ? found!.row.enabled : input.enabled === true;
    const timeoutMs = optionalInt(input, 'timeoutMs', 1000, 290000) ?? found!.row.timeout_ms;
    await query('update providers set base_url = $2, secret = $3, enabled = $4, timeout_ms = $5, updated_at = now() where id = $1',
      [id, baseUrl, sealSecret({ apiKey, headers }), enabled, timeoutMs]);
    await audit(req, 'provider.update', id);
    return sendJson(res, 200, { provider: (await listProviders()).find((item) => item.id === id) });
  }
  if (!action && req.method === 'DELETE') {
    const row = await one('delete from providers where id = $1 returning id', [id]);
    if (!row) fail(404, 'provider_not_found', 'No provider with this id.');
    await audit(req, 'provider.delete', id);
    return sendJson(res, 200, { ok: true });
  }
  if (action === 'test' && req.method === 'POST') {
    const found = await providerById(id);
    if (!found) fail(404, 'provider_not_found', 'No provider with this id.');
    const started = Date.now();
    try {
      await assertPublicHost(found!.config.baseUrl);
      const models = await adapters[found!.config.type].listModels(found!.config, AbortSignal.timeout(15000));
      return sendJson(res, 200, { ok: true, models: models.length, latencyMs: Date.now() - started });
    } catch (error) {
      const status = (error as { status?: number }).status;
      const problem = error instanceof HttpError ? error.message
        : status === 401 || status === 403 ? 'The provider rejected the API key.'
        : status ? `The provider answered ${status}.` : 'The provider could not be reached.';
      return sendJson(res, 200, { ok: false, problem, latencyMs: Date.now() - started });
    }
  }
  if (action === 'discover' && req.method === 'POST') {
    const result = await discover(id);
    await audit(req, 'provider.discover', id);
    return sendJson(res, 200, result);
  }
  return false;
}

async function modelRoutes(req: IncomingMessage, res: ServerResponse, path: string) {
  if (path === '/models' && req.method === 'GET') {
    return sendJson(res, 200, { models: await query(
      `select m.id, m.upstream, m.enabled, m.details, m.created_at as "createdAt", p.id as "providerId", p.name as provider, p.enabled as "providerEnabled"
         from models m join providers p on p.id = m.provider_id order by p.name, m.id`) });
  }
  const match = path.match(/^\/models\/(.+)$/);
  if (!match) return false;
  const id = decodeURIComponent(match[1]);
  if (req.method === 'PATCH') {
    const input = await body(req);
    const rename = text(input, 'id', 128, false);
    if (rename && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(rename)) fail(400, 'invalid_id', 'Model ids may use letters, digits and . _ : / -');
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') fail(400, 'invalid_enabled', '"enabled" must be true or false.');
    const row = await transaction(async (client) => {
      if (rename && rename !== id && (await client.query('select 1 from models where id = $1', [rename])).rowCount) fail(409, 'model_exists', `The id "${rename}" is already in use.`);
      const updated = await client.query('update models set id = coalesce($2, id), enabled = coalesce($3, enabled) where id = $1 returning id, enabled', [id, rename ?? null, input.enabled ?? null]);
      // Keep key allow-lists pointing at the renamed model.
      if (updated.rowCount && rename && rename !== id) await client.query('update api_keys set allowed_models = array_replace(allowed_models, $1, $2) where $1 = any(allowed_models)', [id, rename]);
      return updated.rows[0];
    });
    if (!row) fail(404, 'model_not_found', 'No model with this id.');
    await audit(req, 'model.update', id);
    return sendJson(res, 200, { model: row });
  }
  if (req.method === 'DELETE') {
    const row = await one('delete from models where id = $1 returning id', [id]);
    if (!row) fail(404, 'model_not_found', 'No model with this id.');
    await audit(req, 'model.delete', id);
    return sendJson(res, 200, { ok: true });
  }
  return false;
}

// ---- usage and logs ---------------------------------------------------------------------------------------

async function overview() {
  const [totals, daily, models, keys, counts] = await Promise.all([
    one(`select count(*)::int as requests, count(*) filter (where status >= 400)::int as errors,
            coalesce(sum(prompt_tokens), 0)::bigint as "promptTokens", coalesce(sum(completion_tokens), 0)::bigint as "completionTokens",
            coalesce(round(avg(latency_ms)), 0)::int as "avgLatencyMs",
            coalesce(percentile_disc(0.95) within group (order by latency_ms), 0)::int as "p95LatencyMs"
           from request_logs where created_at > now() - interval '24 hours'`),
    query(`select to_char(d, 'YYYY-MM-DD') as day, count(l.id)::int as requests, count(l.id) filter (where l.status >= 400)::int as errors,
              coalesce(sum(coalesce(l.prompt_tokens, 0) + coalesce(l.completion_tokens, 0)), 0)::bigint as tokens
             from generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') d
             left join request_logs l on l.created_at >= d and l.created_at < d + interval '1 day'
            group by d order by d`),
    query(`select model, count(*)::int as requests, coalesce(sum(coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0)), 0)::bigint as tokens
             from request_logs where created_at > now() - interval '7 days' and model is not null group by model order by requests desc limit 8`),
    query(`select coalesce(k.name, case when l.source = 'playground' then 'Playground' else 'Deleted key' end) as name, count(*)::int as requests,
              coalesce(sum(coalesce(l.prompt_tokens, 0) + coalesce(l.completion_tokens, 0)), 0)::bigint as tokens
             from request_logs l left join api_keys k on k.id = l.key_id where l.created_at > now() - interval '7 days'
            group by 1 order by requests desc limit 8`),
    one(`select (select count(*) from api_keys where revoked_at is null and (expires_at is null or expires_at > now()))::int as "activeKeys",
            (select count(*) from models m join providers p on p.id = m.provider_id where m.enabled and p.enabled)::int as "enabledModels",
            (select count(*) from providers where enabled)::int as providers`),
  ]);
  return { last24h: totals, daily, models, keys, counts };
}

async function logs(url: URL) {
  const where: string[] = [];
  const values: unknown[] = [];
  const add = (sql: string, value: unknown) => { values.push(value); where.push(sql.replace('?', `$${values.length}`)); };
  const keyId = url.searchParams.get('keyId');
  if (keyId && new RegExp(`^${UUID}$`).test(keyId)) add('l.key_id = ?', keyId);
  const model = url.searchParams.get('model');
  if (model) add('l.model = ?', model.slice(0, 128));
  const status = url.searchParams.get('status');
  if (status === 'errors') where.push('l.status >= 400');
  if (status === 'ok') where.push('l.status < 400');
  const before = Number(url.searchParams.get('before'));
  if (Number.isInteger(before) && before > 0) add('l.id < ?', before);
  const rows = await query(
    `select l.id, l.created_at as "createdAt", l.request_id as "requestId", l.source, l.model, l.stream, l.status, l.error,
            l.prompt_tokens as "promptTokens", l.completion_tokens as "completionTokens", l.latency_ms as "latencyMs", l.ttfb_ms as "ttfbMs",
            k.name as "keyName", k.prefix as "keyPrefix", p.name as provider
       from request_logs l left join api_keys k on k.id = l.key_id left join providers p on p.id = l.provider_id
      ${where.length ? 'where ' + where.join(' and ') : ''} order by l.id desc limit 100`, values);
  return { logs: rows, next: rows.length === 100 ? (rows[99] as { id: number }).id : null };
}

// ---- entry ------------------------------------------------------------------------------------------------

export async function handleAdmin(req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) {
  const path = url.pathname.slice('/api/admin'.length) || '/';
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.headers['x-gateway-admin'] !== '1') fail(403, 'csrf', 'Missing the x-gateway-admin header.', 'permission_error');
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) fail(403, 'csrf', 'Cross-origin admin requests are refused.', 'permission_error');
    }
    if (path === '/login' && req.method === 'POST') {
      await takeRequest(`login:${clientIp(req)}`, 5);
      const input = await body(req);
      if (typeof input.password !== 'string' || !equalText(input.password, secrets().adminPassword)) {
        await audit(req, 'login.failed');
        fail(401, 'invalid_password', 'The password is not correct.', 'authentication_error');
      }
      await audit(req, 'login');
      return sendJson(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req, signSession(SESSION_SECONDS), SESSION_SECONDS) });
    }
    if (path === '/logout' && req.method === 'POST') return sendJson(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req, '', 0) });
    const signedIn = verifySession(cookies(req)[COOKIE]);
    if (path === '/session' && req.method === 'GET') return sendJson(res, 200, { signedIn });
    if (!signedIn) fail(401, 'not_signed_in', 'Sign in to the dashboard first.', 'authentication_error');

    if (path === '/overview' && req.method === 'GET') return sendJson(res, 200, await overview());
    if (path === '/logs' && req.method === 'GET') return sendJson(res, 200, await logs(url));
    if (path === '/events' && req.method === 'GET') {
      return sendJson(res, 200, { events: await query(`select id, created_at as "createdAt", action, target, ip from admin_events order by id desc limit 100`) });
    }
    if (path === '/playground/chat' && req.method === 'POST') {
      const headers = await takeRequest('playground', 60);
      return await chatCompletions(req, res, { source: 'playground', key: null }, requestId, headers);
    }
    if (path.startsWith('/keys') && (await keysRoutes(req, res, path)) !== false) return;
    if (path.startsWith('/providers') && (await providerRoutes(req, res, path)) !== false) return;
    if (path.startsWith('/models') && (await modelRoutes(req, res, path)) !== false) return;
    fail(404, 'not_found', 'No such admin endpoint.');
  } catch (error) {
    sendError(res, error);
  }
}
