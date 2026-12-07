// The OpenAI-compatible surface: GET /v1/models, GET /v1/models/:id and POST /v1/chat/completions.
// One pipeline serves API keys and the dashboard playground: validate, resolve the model, call the provider,
// stream or return the answer under the public model name, and log metadata (never content).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config, isVercel } from './config.ts';
import { query } from './db.ts';
import { fail, HttpError, isObject, readJson, sendError, sendJson } from './http.ts';
import { authenticate, type ApiKey } from './keys.ts';
import { sweep, takeRequest, tokensToday } from './limits.ts';
import { FenceStripper, stripJsonFence, wantsJson } from './jsonfence.ts';
import { adapters } from './providers/index.ts';
import { nameVariants, resolveModel } from './providers/store.ts';

const ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool']);
// Request fields passed to the provider. Anything else is dropped, so a client cannot reach provider-specific
// options the gateway has not reviewed.
const PASSTHROUGH = ['messages', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'seed',
  'presence_penalty', 'frequency_penalty', 'response_format', 'tools', 'tool_choice', 'parallel_tool_calls', 'user',
  'logprobs', 'top_logprobs', 'n', 'reasoning_effort'];
const RESPONSE_LIMIT = 8 * 1024 * 1024;
// Leave room under Vercel's 300 s function limit to write the log row.
const HARD_LIMIT_MS = isVercel ? 290_000 : 30 * 60_000;

type Caller = { source: 'api' | 'playground'; key: ApiKey | null };
type Outcome = { status: number; error?: string; promptTokens?: number; completionTokens?: number; ttfbMs?: number };

function validate(body: unknown) {
  if (!isObject(body)) return fail(400, 'invalid_body', 'The body must be a JSON object.');
  if (typeof body.model !== 'string' || !body.model) fail(400, 'missing_model', 'Set "model" to one of the ids from GET /v1/models.');
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) fail(400, 'missing_messages', '"messages" must be a non-empty array.');
  if ((messages as unknown[]).length > 2000) fail(400, 'too_many_messages', '"messages" may hold at most 2000 items.');
  for (const [index, message] of (messages as unknown[]).entries()) {
    if (!isObject(message) || typeof message.role !== 'string' || !ROLES.has(message.role)) {
      fail(400, 'invalid_message', `messages[${index}] needs a role of system, developer, user, assistant or tool.`);
    }
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail(400, 'invalid_stream', '"stream" must be true or false.');
  for (const field of ['max_tokens', 'max_completion_tokens', 'n']) {
    const value = body[field];
    if (value !== undefined && value !== null && (!Number.isInteger(value) || (value as number) < 1)) fail(400, `invalid_${field}`, `"${field}" must be a positive integer.`);
  }
  if (body.tools !== undefined && !Array.isArray(body.tools)) fail(400, 'invalid_tools', '"tools" must be an array.');
  return body as Record<string, unknown> & { model: string; stream?: boolean };
}

// Upstream failures, mapped so a client sees the gateway's view and never the provider's credentials problem.
function upstreamFailure(status: number, text: string): HttpError {
  let message = '';
  try {
    const data = JSON.parse(text) as { error?: { message?: string } | string };
    message = typeof data.error === 'string' ? data.error : data.error?.message ?? '';
  } catch { message = ''; }
  message = message.slice(0, 300);
  if (status === 401 || status === 403) return new HttpError(502, 'upstream_auth_failed', 'The inference provider rejected the gateway credentials. An admin needs to check the provider API key.', 'upstream_error');
  if (status === 404) return new HttpError(404, 'model_not_found', message || 'The provider does not have this model.', 'invalid_request_error');
  if (status === 429) return new HttpError(429, 'upstream_rate_limited', 'The inference provider is rate limiting the gateway. Try again shortly.', 'rate_limit_error');
  if (status >= 400 && status < 500) return new HttpError(400, 'upstream_rejected', message || `The provider refused the request (${status}).`, 'invalid_request_error');
  return new HttpError(502, 'upstream_error', `The inference provider failed (${status}).`, 'upstream_error');
}

async function readCapped(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > RESPONSE_LIMIT) { await reader.cancel(); throw new HttpError(502, 'upstream_response_too_large', 'The provider response was too large.', 'upstream_error'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function writeLog(entry: { requestId: string; caller: Caller; model: string | null; providerId: string | null; stream: boolean; started: number } & Outcome) {
  await query(
    `insert into request_logs (request_id, source, key_id, model, provider_id, stream, status, error, prompt_tokens, completion_tokens, latency_ms, ttfb_ms)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [entry.requestId, entry.caller.source, entry.caller.key?.id ?? null, entry.model, entry.providerId, entry.stream, entry.status,
      entry.error ?? null, entry.promptTokens ?? null, entry.completionTokens ?? null, Date.now() - entry.started, entry.ttfbMs ?? null],
  ).catch((error) => console.error('request log failed', error));
  await sweep().catch((error) => console.error('sweep failed', error));
}

export async function chatCompletions(req: IncomingMessage, res: ServerResponse, caller: Caller, requestId: string, extraHeaders: Record<string, string> = {}) {
  const started = Date.now();
  let model: string | null = null;
  let providerId: string | null = null;
  let stream = false;
  let outcome: Outcome = { status: 500 };
  const controller = new AbortController();
  // Abort the upstream call when the client goes away, so an abandoned stream stops costing tokens.
  const onClose = () => { if (!res.writableFinished) controller.abort(new Error('client_closed')); };
  res.on('close', onClose);
  const headers = { 'x-request-id': requestId, ...extraHeaders };
  try {
    const body = validate(await readJson(req, config.maxBodyBytes));
    model = body.model;
    stream = body.stream === true;
    if (caller.key?.daily_tokens && await tokensToday(caller.key.id) >= caller.key.daily_tokens) {
      fail(429, 'token_quota_exceeded', `This key has used its ${caller.key.daily_tokens} tokens for today (UTC).`, 'rate_limit_error');
    }
    const target = await resolveModel(body.model);
    // A key's allow-list names public ids, so it is checked against the model the name resolved to.
    if (!target || (caller.key?.allowed_models?.length && !caller.key.allowed_models.includes(target.publicId))) {
      fail(404, 'model_not_found', `The model "${body.model}" does not exist or this key may not use it.`);
    }
    model = target!.publicId;
    providerId = target!.provider.id;

    const upstreamBody: Record<string, unknown> = { model: target!.upstream, stream };
    for (const field of PASSTHROUGH) if (body[field] !== undefined) upstreamBody[field] = body[field];
    const wantsUsage = isObject(body.stream_options) && body.stream_options.include_usage === true;
    if (stream) upstreamBody.stream_options = { include_usage: true };
    const json = wantsJson(body);

    // Idle timer: the provider's timeout between bytes, plus an absolute cap for the whole request.
    let idle: NodeJS.Timeout | undefined;
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(new Error('timeout')), target!.provider.timeoutMs); };
    const hard = setTimeout(() => controller.abort(new Error('timeout')), HARD_LIMIT_MS);
    touch();
    try {
      let upstream: Response;
      try {
        upstream = await adapters[target!.provider.type].chat(target!.provider, upstreamBody, controller.signal);
      } catch (error) {
        throw abortReason(controller) ?? new HttpError(502, 'upstream_unreachable', 'The inference provider could not be reached.', 'upstream_error');
      }
      touch();
      if (!upstream.ok) throw upstreamFailure(upstream.status, await readCapped(upstream).catch(() => ''));

      if (!stream) {
        const text = await readCapped(upstream);
        let data: Record<string, unknown>;
        try { data = JSON.parse(text); } catch { throw new HttpError(502, 'upstream_invalid_response', 'The provider returned a response the gateway could not read.', 'upstream_error'); }
        data.model = target!.publicId;
        if (json && Array.isArray(data.choices)) {
          for (const choice of data.choices) {
            const message = isObject(choice) && isObject(choice.message) ? choice.message : null;
            if (message && typeof message.content === 'string') message.content = stripJsonFence(message.content);
          }
        }
        const usage = isObject(data.usage) ? data.usage : {};
        outcome = { status: 200, promptTokens: num(usage.prompt_tokens), completionTokens: num(usage.completion_tokens), ttfbMs: Date.now() - started };
        sendJson(res, 200, data, headers);
        return;
      }

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no', ...headers });
      res.flushHeaders?.();
      outcome = { status: 200 };
      const decoder = new TextDecoder();
      const reader = upstream.body!.getReader();
      let buffer = '';
      let sawDone = false;
      // JSON mode: one fence stripper per choice (server/jsonfence.ts), flushed when the choice finishes.
      const strippers = new Map<number, FenceStripper>();
      let template: Record<string, unknown> = {};
      const stripChoices = (chunk: Record<string, unknown>) => {
        if (!json || !Array.isArray(chunk.choices)) return;
        for (const choice of chunk.choices) {
          if (!isObject(choice)) continue;
          const index = typeof choice.index === 'number' ? choice.index : 0;
          let stripper = strippers.get(index);
          if (!stripper) { stripper = new FenceStripper(); strippers.set(index, stripper); }
          const delta = isObject(choice.delta) ? choice.delta : null;
          if (delta && typeof delta.content === 'string') delta.content = stripper.push(delta.content);
          if (choice.finish_reason) {
            const rest = stripper.end();
            strippers.delete(index);
            if (rest) {
              if (delta) delta.content = (typeof delta.content === 'string' ? delta.content : '') + rest;
              else choice.delta = { content: rest };
            }
          }
        }
      };
      // Text still held when a stream ends without a finish_reason goes out in one last chunk.
      const flushStrippers = () => {
        for (const [index, stripper] of strippers) {
          const rest = stripper.end();
          if (rest && !res.destroyed) res.write(`data: ${JSON.stringify({ ...template, choices: [{ index, delta: { content: rest }, finish_reason: null }] })}\n\n`);
        }
        strippers.clear();
      };
      const emit = (event: string) => {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (!data) return;
        if (data === '[DONE]') { flushStrippers(); sawDone = true; res.write('data: [DONE]\n\n'); return; }
        let chunk: Record<string, unknown>;
        try { chunk = JSON.parse(data); } catch { return; }
        if (isObject(chunk.error)) outcome.error = String(chunk.error.message ?? 'upstream stream error').slice(0, 300);
        if (isObject(chunk.usage)) {
          outcome.promptTokens = num(chunk.usage.prompt_tokens);
          outcome.completionTokens = num(chunk.usage.completion_tokens);
          if (!wantsUsage) {
            // The client did not ask for usage: drop the usage-only chunk, and the field from any other.
            if (Array.isArray(chunk.choices) && chunk.choices.length === 0) return;
            delete chunk.usage;
          }
        }
        chunk.model = target!.publicId;
        template = { id: chunk.id, object: chunk.object, created: chunk.created, model: chunk.model };
        stripChoices(chunk);
        if (outcome.ttfbMs === undefined) outcome.ttfbMs = Date.now() - started;
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          touch();
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() ?? '';
          for (const event of events) emit(event);
        }
        if (buffer.trim()) emit(buffer);
      } catch {
        const reason = abortReason(controller);
        outcome.status = reason?.status ?? 502;
        outcome.error = reason?.code ?? 'upstream_stream_failed';
        if (!res.destroyed) res.write(`data: ${JSON.stringify({ error: { message: reason?.message ?? 'The provider stream failed.', type: 'upstream_error', code: outcome.error } })}\n\n`);
      }
      if (!sawDone && !res.destroyed) { flushStrippers(); res.write('data: [DONE]\n\n'); }
      res.end();
    } finally {
      clearTimeout(idle);
      clearTimeout(hard);
    }
  } catch (error) {
    if (error instanceof HttpError) outcome = { status: error.status, error: error.code };
    else outcome = { status: 500, error: 'internal_error' };
    if (!res.headersSent) {
      if (error instanceof HttpError) error.headers = { ...headers, ...error.headers };
      sendError(res, error);
    } else res.end();
  } finally {
    res.off('close', onClose);
    await writeLog({ requestId, caller, model, providerId, stream, started, ...outcome });
  }
}

function abortReason(controller: AbortController): HttpError | null {
  if (!controller.signal.aborted) return null;
  const reason = controller.signal.reason as Error | undefined;
  if (reason?.message === 'client_closed') return new HttpError(499, 'client_closed', 'The client closed the connection.', 'upstream_error');
  return new HttpError(504, 'upstream_timeout', 'The inference provider took too long to answer.', 'upstream_error');
}

const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined;

async function listModels(key: ApiKey | null) {
  const rows = await query<{ id: string; created_at: Date; provider: string }>(
    `select m.id, m.created_at, p.name as provider from models m join providers p on p.id = m.provider_id
      where m.enabled and p.enabled order by m.id`);
  return rows
    .filter((row) => !key?.allowed_models?.length || key.allowed_models.includes(row.id))
    .map((row) => ({ id: row.id, object: 'model', created: Math.floor(row.created_at.getTime() / 1000), owned_by: row.provider }));
}

export async function handleV1(req: IncomingMessage, res: ServerResponse, pathname: string, requestId: string, cors: Record<string, string>) {
  try {
    const key = await authenticate(req);
    const limits = await takeRequest(`key:${key.id}`, key.rpm ?? config.defaultRpm);
    const headers = { ...cors, ...limits, 'x-request-id': requestId };
    if (req.method === 'GET' && pathname === '/v1/models') {
      sendJson(res, 200, { object: 'list', data: await listModels(key) }, headers);
      return;
    }
    const single = pathname.match(/^\/v1\/models\/(.+)$/);
    if (req.method === 'GET' && single) {
      const id = decodeURIComponent(single[1]);
      const variants = nameVariants(id);
      const models = await listModels(key);
      const found = models.find((item) => item.id === id) ?? models.find((item) => variants.includes(item.id));
      if (!found) fail(404, 'model_not_found', `The model "${id}" does not exist or this key may not use it.`);
      sendJson(res, 200, found, headers);
      return;
    }
    // Ollama's model list, for clients that discover models the Ollama way. Same models as /v1/models.
    if (req.method === 'GET' && pathname === '/api/tags') {
      const models = await listModels(key);
      sendJson(res, 200, { models: models.map((item) => ({ name: item.id, model: item.id, modified_at: new Date(item.created * 1000).toISOString(), details: {} })) }, headers);
      return;
    }
    if (pathname === '/v1/chat/completions') {
      if (req.method !== 'POST') fail(405, 'method_not_allowed', 'Use POST for /v1/chat/completions.');
      await chatCompletions(req, res, { source: 'api', key }, requestId, { ...cors, ...limits });
      return;
    }
    fail(404, 'not_found', `${req.method} ${pathname} is not a gateway endpoint. See GET /v1/models and POST /v1/chat/completions.`);
  } catch (error) {
    if (error instanceof HttpError) error.headers = { ...cors, 'x-request-id': requestId, ...error.headers };
    sendError(res, error);
  }
}
