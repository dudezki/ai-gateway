-- Gateway schema. Idempotent: scripts/migrate.ts applies it on every deploy, so every statement must be safe
-- to run again. Add columns with `add column if not exists`; never drop data here.

create table if not exists providers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  type text not null check (type in ('ollama', 'openai')),
  base_url text not null,
  -- AES-256-GCM sealed JSON {apiKey?, headers?} (server/crypto.ts). Never returned by the API.
  secret text,
  enabled boolean not null default true,
  timeout_ms integer not null default 120000 check (timeout_ms between 1000 and 290000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Models the gateway exposes. `id` is the public model name clients send; `upstream` is the provider's name.
create table if not exists models (
  id text primary key check (id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  provider_id uuid not null references providers(id) on delete cascade,
  upstream text not null,
  enabled boolean not null default false,
  details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (provider_id, upstream)
);

create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  prefix text not null,
  -- SHA-256 of the full key. Keys carry 256 bits of randomness, so a fast hash is sufficient.
  hash text not null unique,
  -- A rotated key's old hash stays valid until previous_expires_at, so clients can switch without downtime.
  previous_hash text unique,
  previous_expires_at timestamptz,
  rpm integer check (rpm is null or rpm between 1 and 100000),
  daily_tokens integer check (daily_tokens is null or daily_tokens > 0),
  allowed_models text[],
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  rotated_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);

-- Fixed one-minute windows for rate limits, shared by every function instance.
create table if not exists rate_windows (
  bucket text not null,
  window_start timestamptz not null,
  count integer not null,
  primary key (bucket, window_start)
);

-- Metadata only. Prompts and completions are never stored.
create table if not exists request_logs (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  request_id text not null,
  source text not null check (source in ('api', 'playground')),
  key_id uuid references api_keys(id) on delete set null,
  model text,
  provider_id uuid references providers(id) on delete set null,
  stream boolean not null default false,
  status integer not null,
  error text,
  prompt_tokens integer,
  completion_tokens integer,
  latency_ms integer,
  ttfb_ms integer
);
create index if not exists request_logs_created_idx on request_logs (created_at desc);
create index if not exists request_logs_key_idx on request_logs (key_id, created_at desc);

create table if not exists admin_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  action text not null,
  target text,
  ip text
);
create index if not exists admin_events_created_idx on admin_events (created_at desc);
