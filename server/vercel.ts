// Vercel function entry, bundled by scripts/build-vercel.ts into .vercel/output/functions/api.func/index.mjs.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { secrets } from './config.ts';
import { handle } from './app.ts';

secrets();

export default function vercel(req: IncomingMessage, res: ServerResponse) {
  // The routes pass the original path as __path in case the platform hands the function its rewritten URL.
  const url = new URL(req.url ?? '/', 'http://function.invalid');
  const original = url.searchParams.get('__path');
  if (original !== null) {
    url.searchParams.delete('__path');
    req.url = `/${original.replace(/^\/+/, '')}${url.search}`;
  }
  return handle(req, res);
}
