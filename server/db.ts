import pg from 'pg';
import { databaseUrl, isVercel } from './config.ts';

// bigint counts (sum, count) come back as strings by default; the values here stay far below 2^53.
pg.types.setTypeParser(20, (value) => Number(value));

let pool: pg.Pool | null = null;
export function db() {
  if (!pool) {
    const url = databaseUrl();
    const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
    pool = new pg.Pool({
      connectionString: url,
      // Fluid Compute shares an instance between concurrent requests, so keep a small pool and let idle
      // connections go quickly; a pooled (PgBouncer) URL is recommended on Vercel.
      max: isVercel ? 5 : 10,
      idleTimeoutMillis: isVercel ? 5000 : 30000,
      ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: !/sslmode=no-verify/.test(url) },
    });
    pool.on('error', () => { /* a dropped idle connection is replaced on the next query */ });
  }
  return pool;
}

export async function query<T extends pg.QueryResultRow = Record<string, unknown>>(text: string, values: unknown[] = []) {
  return (await db().query<T>(text, values)).rows;
}

export async function one<T extends pg.QueryResultRow = Record<string, unknown>>(text: string, values: unknown[] = []) {
  return (await query<T>(text, values))[0] as T | undefined;
}

export async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>) {
  const client = await db().connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function closeDb() {
  await pool?.end();
  pool = null;
}
