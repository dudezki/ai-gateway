# AI Gateway

A small, OpenAI-compatible inference gateway. Clients call `/v1/chat/completions` and `/v1/models` with a
gateway API key; the gateway checks the key and its limits, forwards the request to an external inference
provider (Ollama Cloud, a self-hosted Ollama, or any OpenAI-compatible server), streams the answer back, and
logs metadata. An admin dashboard manages keys, providers and models, and includes a playground and docs.

Live: https://ai-gateway-kappa-eight.vercel.app · API docs: https://ai-gateway-kappa-eight.vercel.app/docs

## What it does

- **OpenAI-compatible API**: `POST /v1/chat/completions` (streaming and non-streaming, tools, JSON mode,
  images where the model supports them), `GET /v1/models`, `GET /v1/models/{id}`. Errors use OpenAI's shape.
- **API keys**: `gw_` + 256 random bits, stored only as SHA-256 hashes and shown once. Per-key requests per
  minute, optional daily token quota, optional model allow-list, optional expiry. Rotation can keep the old key
  valid for a grace period (0 minutes to 7 days); revocation is immediate.
- **Providers**: `ollama` (native `/api/tags` for discovery, OpenAI-compatible `/v1/chat/completions` for chat)
  and `openai` (any OpenAI-compatible server). Keys and extra headers are encrypted with AES-256-GCM.
- **Models**: discovered from providers, off until an admin enables them; renameable public ids (aliases).
  Names written the way a local Ollama app spells cloud models (`glm-5.3-flash:cloud`, `gpt-oss:120b-cloud`)
  reach the same model as the plain name. `GET /api/tags` lists the models in Ollama's format, with a key.
- **JSON mode clean-up**: when a request sets `response_format` to `json_object` or `json_schema`, the
  gateway removes the markdown fence (```json … ```) some providers wrap around the JSON, including Ollama
  Cloud, so the content parses directly. Streamed and non-streamed replies; other replies are untouched.
- **Rate limits** in Postgres (fixed one-minute windows shared by every function instance), `x-ratelimit-*`
  headers and `Retry-After` on 429.
- **Request log**: status, model, key, tokens, time to first byte, total latency, request id. Prompts and
  answers are never stored. Retention defaults to 30 days.
- **Dashboard**: overview, keys, providers, models, request log, streaming playground, developer docs.

## Architecture

```
client ──Bearer gw_…──▶ Vercel Function (Node.js, streaming) ──Bearer provider key──▶ Ollama Cloud / your server
                              │
                              └── Neon Postgres: keys (hashes), providers (sealed), models, rate windows, logs
```

- `server/app.ts` routes `/v1/*` (key auth), `/api/admin/*` (dashboard session) and `/healthz`. The same
  handler runs locally (`server/index.ts`) and on Vercel (`server/vercel.ts`, bundled by
  `scripts/build-vercel.ts` into one function via the Build Output API).
- `server/gateway.ts` is the one pipeline for API and playground requests: validate, allow-list body fields,
  resolve the model, call the adapter, rewrite the model name, relay SSE, record usage.
- `server/providers/` holds the adapter boundary. A new provider type is an object with `chat()` and
  `listModels()` registered in `providers/index.ts` (plus the `type` check in `db/schema.sql`).
- `db/schema.sql` is idempotent and applied on every Vercel build (`scripts/migrate.ts`, over the unpooled URL).
- Stack: Node.js 24+ with native TypeScript, `pg`, Vue 3 + Vite + Tailwind CSS 4. No server framework.

Inference never runs on Vercel: the function only proxies to external providers.

## Security notes

- `/v1` has no anonymous access. The playground runs only for a signed-in admin.
- Admin session: HMAC-signed, HttpOnly, `SameSite=Strict`, `Secure` in production, 12 hours. Writes also need
  the `x-gateway-admin` header and a same-origin `Origin`. Sign-in is limited to 5 attempts a minute per IP.
- The dashboard is served with a strict CSP (`script-src 'self'; style-src 'self'`) and `frame-ancestors 'none'`.
- Provider addresses must be `https` in production and must not resolve to private or loopback addresses
  (override with `ALLOW_PRIVATE_UPSTREAMS=1`). Upstream redirects are refused.
- Provider credential failures surface to clients as `upstream_auth_failed` without upstream details.
- CORS on `/v1` is off unless `CORS_ORIGINS` lists an origin. Keep keys on servers.
- A self-hosted Ollama has no authentication of its own: put it behind HTTPS and an auth proxy (bearer token
  or e.g. Cloudflare Access headers, which the provider's "extra headers" can carry).

## Environment variables

| Name | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres. Neon on Vercel sets it (and `DATABASE_URL_UNPOOLED`, used for migrations). |
| `ADMIN_PASSWORD` | yes | Dashboard sign-in, 12+ characters. Changing it signs everyone out. |
| `GATEWAY_SECRET` | yes | 32+ characters (`openssl rand -base64 48`). Derives the encryption and session keys. Changing it makes saved provider keys unreadable. |
| `OLLAMA_API_KEY` | no | Creates the `ollama` provider for Ollama Cloud on first deploy; read at request time, never stored. |
| `OLLAMA_BASE_URL` | no | Same, for another Ollama address. |
| `DEFAULT_RPM`, `LOG_RETENTION_DAYS`, `UPSTREAM_TIMEOUT_MS`, `MAX_BODY_BYTES`, `CORS_ORIGINS`, `ALLOW_PRIVATE_UPSTREAMS` | no | See `.env.example`. |

## Deploy to Vercel

1. `vercel link`, then add Postgres: `vercel integration add neon` (sets `DATABASE_URL`).
2. Set `ADMIN_PASSWORD` and `GATEWAY_SECRET` (sensitive) and, for Ollama Cloud, `OLLAMA_API_KEY` from
   https://ollama.com/settings/keys.
3. `vercel deploy --prod`. The build (`npm run build:vercel`) builds the dashboard, bundles the function
   (300 s max duration, response streaming) and migrates the database.
4. Sign in at `/login`, open **Providers → Discover models**, enable models on **Models**, create keys on
   **API keys**.

## Run locally

```sh
npm install
cp .env.example .env   # fill DATABASE_URL, ADMIN_PASSWORD, GATEWAY_SECRET; OLLAMA_BASE_URL=http://127.0.0.1:11434 for local Ollama
npm run db:migrate
npm run build && npm start        # http://127.0.0.1:8787
npm run dev                       # optional: Vite dev server on 5173, proxying the API to npm start
```

Checks: `npm run typecheck` and `npm test` (end-to-end against a throwaway Postgres cluster started with
`initdb`/`pg_ctl` from PATH, or `TEST_DATABASE_URL`, and a mock Ollama in `tests/mock-ollama.ts`).

## Connect Contact Center Pro

You need three values: **base URL** `https://ai-gateway-kappa-eight.vercel.app`, an **API key** from
the API keys page (a "Contact Center Pro" key exists), and a **model id** that is enabled, such as
`gpt-oss:120b` (supports tools) or `gpt-oss:20b`.

**Option A, per workspace (no platform change):** Settings → Integrations → provider **Ollama**. Server
address `https://ai-gateway-kappa-eight.vercel.app` (without `/v1`; that provider appends
`/v1/chat/completions`), API key `gw_…`, model `gpt-oss:120b`.

**Option B, platform-wide:** Platform → Model providers → new provider, key `ai-gateway`, definition:

```json
{
  "format": "openai-chat",
  "endpoint": "fixed",
  "baseUrl": "https://ai-gateway-kappa-eight.vercel.app",
  "path": "/v1/chat/completions",
  "query": {},
  "auth": { "type": "bearer" },
  "headers": {},
  "body": {},
  "modelInBody": true,
  "keyRequired": true,
  "models": null,
  "suggestedModel": "gpt-oss:120b",
  "pdfInput": false,
  "usage": {}
}
```

Then each workspace enters the gateway key and a model in Settings → Integrations. Use the editor's Test first.

Any other OpenAI client: base URL `https://ai-gateway-kappa-eight.vercel.app/v1`, API key `gw_…`, model id.

## Limitations and next steps

- One admin identity (a shared password). Multiple admins with their own sign-in would need a users table.
- Only chat completions and model listing are proxied; embeddings and the Responses API are not.
- Rate limits are fixed windows, so a burst can reach twice the limit across a minute boundary.
- No automatic failover between providers; a model belongs to one provider.
- Log retention runs on the request path at most every 10 minutes per instance.
