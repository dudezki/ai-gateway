// Applies db/schema.sql (idempotent) and creates the bootstrap provider from OLLAMA_BASE_URL when there is
// none. Runs locally with `npm run db:migrate` and on every Vercel build.
import { readFile } from 'node:fs/promises';
import { closeDb, db } from '../server/db.ts';
import { ensureBootstrapProvider } from '../server/providers/store.ts';

// Migrate over a direct connection when the platform provides one: session advisory locks and DDL do not
// belong on a transaction-mode pooler (Neon's default DATABASE_URL).
const direct = process.env.DATABASE_URL_UNPOOLED ?? process.env.POSTGRES_URL_NON_POOLING;
if (direct) process.env.DATABASE_URL = direct;
if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
  console.error('DATABASE_URL is not set: skipping migration.');
  process.exit(process.env.VERCEL ? 1 : 0);
}
const sql = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
const client = await db().connect();
try {
  // One migration at a time across concurrent builds.
  await client.query('select pg_advisory_lock(7310421)');
  await client.query(sql);
  await client.query('select pg_advisory_unlock(7310421)');
} finally {
  client.release();
}
const created = await ensureBootstrapProvider();
if (created) console.log(`Created provider "${created}" from OLLAMA_BASE_URL / OLLAMA_API_KEY.`);
await closeDb();
console.log('Database schema is up to date.');
