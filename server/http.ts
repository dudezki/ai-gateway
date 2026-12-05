import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { isVercel } from './config.ts';

// Every error leaves the gateway in OpenAI's shape, so OpenAI clients show the message as they would OpenAI's.
export class HttpError extends Error {
  status: number; code: string; type: string; headers?: Record<string, string>;
  constructor(status: number, code: string, message: string, type = 'invalid_request_error', headers?: Record<string, string>) {
    super(message);
    this.status = status; this.code = code; this.type = type; this.headers = headers;
  }
}

export const fail = (status: number, code: string, message: string, type?: string, headers?: Record<string, string>): never => {
  throw new HttpError(status, code, message, type, headers);
};

export const requestId = () => 'req_' + randomBytes(12).toString('hex');

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  if (res.headersSent) { res.end(); return; }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(text);
}

export function sendError(res: ServerResponse, error: unknown) {
  if (error instanceof HttpError) {
    sendJson(res, error.status, { error: { message: error.message, type: error.type, code: error.code } }, error.headers);
    return;
  }
  console.error(error);
  sendJson(res, 500, { error: { message: 'The gateway hit an unexpected error.', type: 'server_error', code: 'internal_error' } });
}

export async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json\b/i.test(type)) fail(415, 'unsupported_media_type', 'Send the body as application/json.');
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) fail(413, 'body_too_large', `The request body is over ${limit} bytes.`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) fail(413, 'body_too_large', `The request body is over ${limit} bytes.`);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return fail(400, 'invalid_json', 'The request body is not valid JSON.');
  }
}

export function cookies(req: IncomingMessage) {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim());
  }
  return out;
}

// On Vercel the platform sets x-real-ip; elsewhere trust only the socket, since forwarded headers can be forged.
export function clientIp(req: IncomingMessage) {
  const real = req.headers['x-real-ip'];
  if (isVercel && typeof real === 'string' && real) return real;
  return req.socket.remoteAddress ?? 'unknown';
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
