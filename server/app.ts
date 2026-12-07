// One request handler for the local server (server/index.ts) and the Vercel function (server/vercel.ts).
//   /v1/*         OpenAI-compatible API, API key required (server/gateway.ts)
//   /api/admin/*  dashboard API, admin session required (server/admin.ts)
//   /healthz      liveness and database reachability, no details
//   anything else the dashboard SPA from dist/ (on Vercel the CDN serves these before the function)
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { handleAdmin } from './admin.ts';
import { config } from './config.ts';
import { one } from './db.ts';
import { handleV1 } from './gateway.ts';
import { requestId, sendError, sendJson } from './http.ts';

export const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};
export const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function corsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = req.headers.origin;
  if (!origin || !config.corsOrigins.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, content-type, x-api-key',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-expose-headers': 'x-request-id, x-ratelimit-limit-requests, x-ratelimit-remaining-requests, x-ratelimit-reset-requests, retry-after',
    'access-control-max-age': '600',
    vary: 'origin',
  };
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
};
const dist = join(import.meta.dirname, '..', 'dist');

async function serveStatic(res: ServerResponse, pathname: string) {
  const file = normalize(join(dist, decodeURIComponent(pathname)));
  let target = join(dist, 'index.html');
  if (file.startsWith(dist + '/') && extname(file)) {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
    target = file;
  }
  const body = await readFile(target).catch(() => null);
  if (!body) { res.writeHead(503, { 'content-type': 'text/plain' }); res.end('Dashboard not built. Run npm run build.'); return; }
  const isIndex = target.endsWith('index.html');
  res.writeHead(200, {
    'content-type': types[extname(target)] ?? 'application/octet-stream',
    'cache-control': isIndex ? 'no-store' : 'public, max-age=31536000, immutable',
    ...(isIndex ? { 'content-security-policy': csp } : {}),
  });
  res.end(body);
}

export async function handle(req: IncomingMessage, res: ServerResponse) {
  for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
  const id = requestId();
  try {
    const url = new URL(req.url ?? '/', 'http://gateway.invalid');
    const { pathname } = url;
    if (pathname.startsWith('/v1/') || pathname === '/v1') {
      const cors = corsHeaders(req);
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
      return await handleV1(req, res, pathname, id, cors);
    }
    if (pathname.startsWith('/api/admin/')) return await handleAdmin(req, res, url, id);
    if (pathname === '/api/tags') return await handleV1(req, res, pathname, id, corsHeaders(req));
    if (pathname === '/healthz') {
      const ok = await one('select 1 as ok').then(() => true, () => false);
      return sendJson(res, ok ? 200 : 503, { ok, database: ok ? 'reachable' : 'unreachable' });
    }
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: { message: 'Not found', type: 'invalid_request_error', code: 'not_found' } });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    return await serveStatic(res, pathname);
  } catch (error) {
    sendError(res, error);
  }
}
