// A stand-in for Ollama (local or Cloud) for the tests: /api/tags and the OpenAI-compatible
// /v1/chat/completions. Checks the bearer key, and records the last request body so tests can inspect what
// the gateway forwarded. Special model names trigger failures: "boom" (500), "slow" (never answers).
import { createServer, type Server } from 'node:http';

export type Mock = { url: string; last: () => Record<string, unknown> | null; close: () => Promise<void> };

export async function startMockOllama(expectedKey: string): Promise<Mock> {
  let last: Record<string, unknown> | null = null;
  const server: Server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${expectedKey}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [
        { name: 'llama3.2:3b', model: 'llama3.2:3b', size: 2_000_000_000, details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' } },
        { name: 'boom', model: 'boom', details: {} },
        { name: 'slow', model: 'slow', details: {} },
      ] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as Record<string, unknown> & { model: string; stream?: boolean; tools?: unknown[]; messages: { content: string }[] };
      last = body;
      if (body.model === 'boom') { res.writeHead(500); res.end('{"error":{"message":"kaput"}}'); return; }
      if (body.model === 'slow') { req.socket.setTimeout(0); return; }
      if (body.model === 'missing') { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"message":"model \\"missing\\" not found"}}'); return; }
      // Like Ollama Cloud: JSON mode is accepted but the JSON still comes back inside a markdown fence.
      const content = body.response_format
        ? '```json\n' + JSON.stringify({ echo: body.messages.at(-1)?.content ?? '' }, null, 2) + '\n```'
        : `echo: ${body.messages.at(-1)?.content ?? ''}`;
      const toolCalls = body.tools?.length ? [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] : undefined;
      const usage = { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 };
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: toolCalls ? '' : content, ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls ? 'tool_calls' : 'stop' }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (choices: unknown[], extra: Record<string, unknown> = {}) =>
        `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: body.model, choices, ...extra })}\n\n`;
      for (const part of content.match(/[\s\S]{1,4}/g) ?? []) {
        res.write(chunk([{ index: 0, delta: { role: 'assistant', content: part } }]));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      res.write(chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]));
      const options = body.stream_options as { include_usage?: boolean } | undefined;
      if (options?.include_usage) res.write(chunk([], { usage }));
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    last: () => last,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
