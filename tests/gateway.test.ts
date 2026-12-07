// End-to-end: a throwaway PostgreSQL cluster (initdb on PATH) or TEST_DATABASE_URL, the mock Ollama, and the
// real server process. Run with `npm test`.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import pg from 'pg';
import { startMockOllama, type Mock } from './mock-ollama.ts';

const root = join(import.meta.dirname, '..');
const OLLAMA_KEY = 'mock-ollama-secret-value';
const ADMIN_PASSWORD = 'correct horse battery staple';
let dir = '';
let databaseUrl = process.env.TEST_DATABASE_URL ?? '';
let server: ChildProcess | null = null;
let mock: Mock;
let base = '';
let cookie = '';

const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
});

async function startPostgres() {
  dir = mkdtempSync(join(tmpdir(), 'gw-test-'));
  const data = join(dir, 'data');
  const port = await freePort();
  // macOS Postgres refuses to start without a valid locale in the environment ("became multithreaded").
  const pgEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
  execFileSync('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--no-locale'], { stdio: 'ignore', env: pgEnv });
  execFileSync('pg_ctl', ['-D', data, '-o', `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1`, '-l', join(dir, 'pg.log'), '-w', 'start'], { stdio: 'ignore', env: pgEnv });
  databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
}

const env = () => ({
  ...process.env, DATABASE_URL: databaseUrl, ADMIN_PASSWORD, GATEWAY_SECRET: 'x'.repeat(48), NODE_ENV: 'test',
  OLLAMA_BASE_URL: mock.url, OLLAMA_API_KEY: OLLAMA_KEY, DEFAULT_RPM: '1000', VERCEL: '', POSTGRES_URL: '',
});

before(async () => {
  mock = await startMockOllama(OLLAMA_KEY);
  if (!databaseUrl) await startPostgres();
  execFileSync(process.execPath, ['scripts/migrate.ts'], { cwd: root, env: env(), stdio: 'pipe' });
  // Twice: the schema must be idempotent.
  execFileSync(process.execPath, ['scripts/migrate.ts'], { cwd: root, env: env(), stdio: 'pipe' });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server/index.ts'], { cwd: root, env: { ...env(), PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (chunk) => process.stderr.write(chunk));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/healthz`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('server did not start');
});

after(async () => {
  server?.kill();
  await mock?.close();
  if (dir) {
    try { execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', 'stop'], { stdio: 'ignore' }); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

const admin = async (path: string, method = 'GET', body?: unknown) => {
  const response = await fetch(`${base}/api/admin${path}`, {
    method, headers: { cookie, 'x-gateway-admin': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() as any };
};

const chat = (key: string, body: Record<string, unknown>) => fetch(`${base}/v1/chat/completions`, {
  method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const hello = [{ role: 'user', content: 'hello there' }];

async function sse(response: Response) {
  const text = await response.text();
  return text.split('\n\n').filter(Boolean).map((event) => event.replace(/^data: /, ''));
}

let key = '';
let keyId = '';
let providerId = '';

describe('gateway', () => {
  test('health check and SPA', async () => {
    assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), { ok: true, database: 'reachable' });
    const page = await fetch(`${base}/keys`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.match(await page.text(), /<div id="app">/);
  });

  test('v1 refuses requests without a valid key, in OpenAI error shape', async () => {
    const none = await fetch(`${base}/v1/models`);
    assert.equal(none.status, 401);
    assert.equal((await none.json() as any).error.code, 'missing_api_key');
    const wrong = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer gw_${'A'.repeat(43)}` } });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json() as any).error.type, 'authentication_error');
  });

  test('admin sign-in: CSRF header, wrong password, then success', async () => {
    const noHeader = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ADMIN_PASSWORD }) });
    assert.equal(noHeader.status, 403);
    assert.equal((await admin('/login', 'POST', { password: 'nope' })).status, 401);
    assert.equal((await admin('/overview')).status, 401);
    const response = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-gateway-admin': '1' }, body: JSON.stringify({ password: ADMIN_PASSWORD }) });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    cookie = setCookie.split(';')[0];
    assert.equal((await admin('/session')).data.signedIn, true);
    const tampered = await fetch(`${base}/api/admin/overview`, { headers: { cookie: cookie.slice(0, -2) + 'xx' } });
    assert.equal(tampered.status, 401);
  });

  test('bootstrap provider from env: tested, discovered, key never exposed', async () => {
    const { data } = await admin('/providers');
    assert.equal(data.providers.length, 1);
    const provider = data.providers[0];
    providerId = provider.id;
    assert.equal(provider.name, 'ollama');
    assert.equal(provider.keyFromEnv, true);
    assert.ok(!JSON.stringify(data).includes(OLLAMA_KEY));
    const tested = await admin(`/providers/${providerId}/test`, 'POST');
    assert.equal(tested.data.ok, true);
    assert.equal(tested.data.models, 3);
    const discovered = await admin(`/providers/${providerId}/discover`, 'POST');
    assert.deepEqual(discovered.data, { found: 3, added: 3 });
    const again = await admin(`/providers/${providerId}/discover`, 'POST');
    assert.equal(again.data.added, 0);
    const models = (await admin('/models')).data.models;
    assert.ok(models.every((model: any) => model.enabled === false), 'discovered models start disabled');
  });

  test('provider secrets are encrypted at rest; a wrong provider key fails its test', async () => {
    const created = await admin('/providers', 'POST', { name: 'second', type: 'ollama', baseUrl: mock.url, apiKey: 'wrong-key-123' });
    assert.equal(created.status, 201);
    assert.equal(created.data.provider.hasApiKey, true);
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    const { rows } = await client.query(`select secret from providers where name = 'second'`);
    await client.end();
    assert.ok(rows[0].secret.startsWith('v1.'));
    assert.ok(!rows[0].secret.includes('wrong-key-123'));
    const tested = await admin(`/providers/${created.data.provider.id}/test`, 'POST');
    assert.deepEqual([tested.data.ok, tested.data.problem], [false, 'The provider rejected the API key.']);
    assert.equal((await admin(`/providers/${created.data.provider.id}`, 'DELETE')).status, 200);
    assert.equal((await admin('/providers', 'POST', { name: 'bad', type: 'ollama', baseUrl: 'ftp://x' })).status, 400);
  });

  test('keys: create returns the secret once; listing shows only the prefix', async () => {
    for (const id of ['llama3.2:3b', 'boom', 'slow']) assert.equal((await admin(`/models/${encodeURIComponent(id)}`, 'PATCH', { enabled: true })).status, 200);
    const created = await admin('/keys', 'POST', { name: 'Contact Center Pro' });
    assert.equal(created.status, 201);
    key = created.data.secret;
    keyId = created.data.key.id;
    assert.match(key, /^gw_[A-Za-z0-9_-]{43}$/);
    const listed = await admin('/keys');
    assert.ok(!JSON.stringify(listed.data).includes(key));
    assert.equal(listed.data.keys[0].prefix, key.slice(0, 10));
  });

  test('GET /v1/models lists enabled models', async () => {
    const response = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('x-ratelimit-limit-requests'));
    const data = await response.json() as any;
    assert.equal(data.object, 'list');
    assert.deepEqual(data.data.map((item: any) => item.id).sort(), ['boom', 'llama3.2:3b', 'slow']);
    assert.equal(data.data[0].owned_by, 'ollama');
    const one = await fetch(`${base}/v1/models/llama3.2:3b`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal((await one.json() as any).id, 'llama3.2:3b');
  });

  test('non-streaming chat is forwarded with an allow-listed body and logged', async () => {
    const response = await chat(key, { model: 'llama3.2:3b', messages: hello, temperature: 0.2, secret_provider_option: 1 });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('x-request-id') ?? '', /^req_/);
    const data = await response.json() as any;
    assert.equal(data.choices[0].message.content, 'echo: hello there');
    assert.equal(data.model, 'llama3.2:3b');
    assert.equal(data.usage.total_tokens, 12);
    const forwarded = mock.last()!;
    assert.equal(forwarded.temperature, 0.2);
    assert.equal(forwarded.stream, false);
    assert.equal(forwarded.secret_provider_option, undefined);
  });

  test('streaming chat relays SSE; usage only when asked', async () => {
    const plain = await sse(await chat(key, { model: 'llama3.2:3b', messages: hello, stream: true }));
    assert.equal(plain.at(-1), '[DONE]');
    const chunks = plain.slice(0, -1).map((item) => JSON.parse(item));
    assert.equal(chunks.map((c) => c.choices[0]?.delta?.content ?? '').join(''), 'echo: hello there');
    assert.ok(chunks.every((c) => !c.usage), 'no usage chunk unless requested');
    assert.deepEqual(mock.last()!.stream_options, { include_usage: true }, 'gateway always asks upstream for usage');
    const withUsage = await sse(await chat(key, { model: 'llama3.2:3b', messages: hello, stream: true, stream_options: { include_usage: true } }));
    const usage = withUsage.slice(0, -1).map((item) => JSON.parse(item)).find((c) => c.usage);
    assert.equal(usage.usage.completion_tokens, 5);
  });

  test('tools pass through', async () => {
    const response = await chat(key, { model: 'llama3.2:3b', messages: hello, tool_choice: 'auto', tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }] });
    const data = await response.json() as any;
    assert.equal(data.choices[0].finish_reason, 'tool_calls');
    assert.equal(data.choices[0].message.tool_calls[0].function.name, 'lookup');
    assert.equal(mock.last()!.tool_choice, 'auto');
  });

  test('local Ollama cloud spellings (:cloud, -cloud) reach the same model; /api/tags lists models', async () => {
    for (const name of ['llama3.2:3b-cloud', 'llama3.2:3b:cloud']) {
      const response = await chat(key, { model: name, messages: hello });
      assert.equal(response.status, 200, name);
      assert.equal((await response.json() as any).model, 'llama3.2:3b');
      assert.equal(mock.last()!.model, 'llama3.2:3b', 'the provider gets its own name');
    }
    const one = await fetch(`${base}/v1/models/llama3.2:3b-cloud`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal((await one.json() as any).id, 'llama3.2:3b');
    assert.equal((await chat(key, { model: 'nothing-cloud', messages: hello })).status, 404);
    const tags = await fetch(`${base}/api/tags`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(tags.status, 200);
    assert.deepEqual((await tags.json() as any).models.map((item: any) => item.name).sort(), ['boom', 'llama3.2:3b', 'slow']);
    assert.equal((await fetch(`${base}/api/tags`)).status, 401, '/api/tags needs a key');
  });

  test('JSON mode: markdown fences are removed, streamed or not', async () => {
    const format = { type: 'json_object' };
    const plain = await (await chat(key, { model: 'llama3.2:3b', messages: hello, response_format: format })).json() as any;
    assert.deepEqual(JSON.parse(plain.choices[0].message.content), { echo: 'hello there' });
    assert.deepEqual(mock.last()!.response_format, format, 'response_format is still forwarded');
    const events = await sse(await chat(key, { model: 'llama3.2:3b', messages: hello, stream: true, response_format: format }));
    assert.equal(events.at(-1), '[DONE]');
    const text = events.slice(0, -1).map((item) => JSON.parse(item).choices[0]?.delta?.content ?? '').join('');
    assert.deepEqual(JSON.parse(text), { echo: 'hello there' });
    const untouched = await (await chat(key, { model: 'llama3.2:3b', messages: hello })).json() as any;
    assert.equal(untouched.choices[0].message.content, 'echo: hello there');
  });

  test('validation and unknown models', async () => {
    assert.equal((await chat(key, { messages: hello })).status, 400);
    assert.equal((await chat(key, { model: 'llama3.2:3b', messages: [] })).status, 400);
    assert.equal((await chat(key, { model: 'llama3.2:3b', messages: [{ role: 'wizard', content: 'x' }] })).status, 400);
    const unknown = await chat(key, { model: 'gpt-9', messages: hello });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json() as any).error.code, 'model_not_found');
    const wrongType = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'text/plain' }, body: 'hi' });
    assert.equal(wrongType.status, 415);
  });

  test('upstream failures map to gateway errors', async () => {
    const boom = await chat(key, { model: 'boom', messages: hello });
    assert.equal(boom.status, 502);
    assert.equal((await boom.json() as any).error.code, 'upstream_error');
    assert.equal((await admin(`/providers/${providerId}`, 'PATCH', { timeoutMs: 1000 })).status, 200);
    const slow = await chat(key, { model: 'slow', messages: hello });
    assert.equal(slow.status, 504);
    await admin(`/providers/${providerId}`, 'PATCH', { timeoutMs: 120000 });
  });

  test('allowed models restrict a key', async () => {
    const created = await admin('/keys', 'POST', { name: 'restricted', allowedModels: ['boom'] });
    const restricted = created.data.secret;
    const listed = await (await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${restricted}` } })).json() as any;
    assert.deepEqual(listed.data.map((item: any) => item.id), ['boom']);
    assert.equal((await chat(restricted, { model: 'llama3.2:3b', messages: hello })).status, 404);
    assert.equal((await chat(restricted, { model: 'llama3.2:3b-cloud', messages: hello })).status, 404, 'a spelling variant cannot get around the allow-list');
  });

  test('requests per minute and daily tokens are enforced', async () => {
    const limited = (await admin('/keys', 'POST', { name: 'limited', rpm: 2 })).data.secret;
    assert.equal((await chat(limited, { model: 'llama3.2:3b', messages: hello })).status, 200);
    assert.equal((await chat(limited, { model: 'llama3.2:3b', messages: hello })).status, 200);
    const third = await chat(limited, { model: 'llama3.2:3b', messages: hello });
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) > 0);
    assert.equal((await third.json() as any).error.code, 'rate_limit_exceeded');

    const quota = (await admin('/keys', 'POST', { name: 'quota', dailyTokens: 10 })).data.secret;
    assert.equal((await chat(quota, { model: 'llama3.2:3b', messages: hello })).status, 200);
    const over = await chat(quota, { model: 'llama3.2:3b', messages: hello });
    assert.equal(over.status, 429);
    assert.equal((await over.json() as any).error.code, 'token_quota_exceeded');
  });

  test('rotation with a grace period, rotation without, and revocation', async () => {
    const graced = await admin(`/keys/${keyId}/rotate`, 'POST', { graceMinutes: 60 });
    const next = graced.data.secret;
    assert.ok(graced.data.key.previousValidUntil);
    assert.equal((await chat(key, { model: 'llama3.2:3b', messages: hello })).status, 200, 'old key works during grace');
    assert.equal((await chat(next, { model: 'llama3.2:3b', messages: hello })).status, 200);
    const hard = await admin(`/keys/${keyId}/rotate`, 'POST', { graceMinutes: 0 });
    assert.equal((await chat(next, { model: 'llama3.2:3b', messages: hello })).status, 401, 'no grace: previous key stops');
    assert.equal((await chat(hard.data.secret, { model: 'llama3.2:3b', messages: hello })).status, 200);
    await admin(`/keys/${keyId}/revoke`, 'POST');
    assert.equal((await chat(hard.data.secret, { model: 'llama3.2:3b', messages: hello })).status, 401);
    key = hard.data.secret;
  });

  test('model rename keeps key allow-lists in step', async () => {
    const created = await admin('/keys', 'POST', { name: 'rename', allowedModels: ['llama3.2:3b'] });
    assert.equal((await admin(`/models/${encodeURIComponent('llama3.2:3b')}`, 'PATCH', { id: 'support-small' })).status, 200);
    const keys = (await admin('/keys')).data.keys;
    assert.deepEqual(keys.find((item: any) => item.id === created.data.key.id).allowedModels, ['support-small']);
    assert.equal((await chat(created.data.secret, { model: 'support-small', messages: hello })).status, 200);
    assert.equal(mock.last()!.model, 'llama3.2:3b', 'the upstream name is unchanged');
  });

  test('playground uses the admin session', async () => {
    const anonymous = await fetch(`${base}/api/admin/playground/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-gateway-admin': '1' }, body: JSON.stringify({ model: 'support-small', messages: hello }) });
    assert.equal(anonymous.status, 401);
    const response = await admin('/playground/chat', 'POST', { model: 'support-small', messages: hello });
    assert.equal(response.status, 200);
    assert.equal(response.data.choices[0].message.content, 'echo: hello there');
  });

  test('logs and overview record metadata only', async () => {
    const { data } = await admin('/logs');
    assert.ok(data.logs.length >= 10);
    assert.ok(data.logs.some((log: any) => log.status === 429));
    assert.ok(data.logs.some((log: any) => log.source === 'playground'));
    assert.ok(data.logs.some((log: any) => log.stream && log.completionTokens === 5), 'streamed usage is captured');
    assert.ok(!JSON.stringify(data).includes('hello there'));
    const errors = await admin('/logs?status=errors');
    assert.ok(errors.data.logs.every((log: any) => log.status >= 400));
    const overview = (await admin('/overview')).data;
    assert.ok(overview.last24h.requests >= 10);
    assert.equal(overview.daily.length, 14);
  });

  test('CORS is off unless configured', async () => {
    const preflight = await fetch(`${base}/v1/chat/completions`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  });
});
