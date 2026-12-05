// Fixed one-minute windows in Postgres, so every function instance shares one count without a separate store.
import { config } from './config.ts';
import { one, query } from './db.ts';
import { fail } from './http.ts';

export async function takeRequest(bucket: string, limit: number) {
  const row = await one<{ count: number; reset: number }>(
    `insert into rate_windows (bucket, window_start, count) values ($1, date_trunc('minute', now()), 1)
     on conflict (bucket, window_start) do update set count = rate_windows.count + 1
     returning count, ceil(extract(epoch from (date_trunc('minute', now()) + interval '1 minute' - now())))::int as reset`,
    [bucket]);
  const count = row?.count ?? 1;
  const reset = Math.max(1, row?.reset ?? 60);
  const headers = {
    'x-ratelimit-limit-requests': String(limit),
    'x-ratelimit-remaining-requests': String(Math.max(0, limit - count)),
    'x-ratelimit-reset-requests': `${reset}s`,
  };
  if (count > limit) fail(429, 'rate_limit_exceeded', `Rate limit reached: ${limit} requests per minute. Try again in ${reset}s.`, 'rate_limit_error', { ...headers, 'retry-after': String(reset) });
  return headers;
}

export async function tokensToday(keyId: string) {
  const row = await one<{ total: number }>(
    `select coalesce(sum(coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0)), 0)::bigint as total
       from request_logs where key_id = $1 and created_at >= date_trunc('day', now())`, [keyId]);
  return row?.total ?? 0;
}

// Old windows and logs past retention are removed now and then on the request path: Vercel has no timers
// here, and a scheduled job would be one more moving part for two cheap deletes.
let lastSweep = 0;
export async function sweep() {
  if (Date.now() - lastSweep < 10 * 60_000) return;
  lastSweep = Date.now();
  await query(`delete from rate_windows where window_start < now() - interval '10 minutes'`);
  await query(`delete from request_logs where created_at < now() - make_interval(days => $1)`, [config.logRetentionDays]);
}
