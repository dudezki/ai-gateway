<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { copy } from '../api.ts';

const base = location.origin;
const model = ref('gpt-oss:120b');
const copiedId = ref('');

// Show a real model id when the reader is signed in to the dashboard; otherwise keep the example.
onMounted(async () => {
  const response = await fetch('/api/admin/models', { credentials: 'same-origin' }).catch(() => null);
  if (!response?.ok) return;
  const data = await response.json() as { models: { id: string; enabled: boolean }[] };
  const first = data.models.find((item) => item.enabled);
  if (first) model.value = first.id;
});

const sections = [
  { id: 'quickstart', title: 'Quick start' },
  { id: 'auth', title: 'Authentication' },
  { id: 'endpoints', title: 'Endpoints' },
  { id: 'examples', title: 'Examples' },
  { id: 'streaming', title: 'Streaming' },
  { id: 'errors', title: 'Errors and limits' },
  { id: 'contact-center-pro', title: 'Contact Center Pro' },
];

const snippets = computed(() => ({
  curl: `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $GATEWAY_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model.value}",
    "messages": [{"role": "user", "content": "Say hello in five words."}]
  }'`,
  models: `curl ${base}/v1/models -H "Authorization: Bearer $GATEWAY_API_KEY"`,
  node: `import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: '${base}/v1',
  apiKey: process.env.GATEWAY_API_KEY,
});

const completion = await client.chat.completions.create({
  model: '${model.value}',
  messages: [{ role: 'user', content: 'Summarize this call in one line.' }],
});
console.log(completion.choices[0].message.content);`,
  python: `from openai import OpenAI
import os

client = OpenAI(base_url="${base}/v1", api_key=os.environ["GATEWAY_API_KEY"])

stream = client.chat.completions.create(
    model="${model.value}",
    messages=[{"role": "user", "content": "Write a haiku about queues."}],
    stream=True,
)
for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)`,
  fetch: `const response = await fetch('${base}/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: \`Bearer \${process.env.GATEWAY_API_KEY}\`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ model: '${model.value}', stream: true, messages: [{ role: 'user', content: 'Hi' }] }),
});
const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  const events = buffer.split('\\n\\n');
  buffer = events.pop();
  for (const event of events) {
    const data = event.replace(/^data: /, '');
    if (data === '[DONE]') continue;
    process.stdout.write(JSON.parse(data).choices[0]?.delta?.content ?? '');
  }
}`,
  sse: `data: {"id":"chatcmpl-1","object":"chat.completion.chunk","model":"${model.value}","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"}}]}

data: {"id":"chatcmpl-1","object":"chat.completion.chunk","model":"${model.value}","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]`,
  error: `{
  "error": {
    "message": "Rate limit reached: 60 requests per minute. Try again in 12s.",
    "type": "rate_limit_error",
    "code": "rate_limit_exceeded"
  }
}`,
  ccpDefinition: `{
  "format": "openai-chat",
  "endpoint": "fixed",
  "baseUrl": "${base}",
  "path": "/v1/chat/completions",
  "query": {},
  "auth": { "type": "bearer" },
  "headers": {},
  "body": {},
  "modelInBody": true,
  "keyRequired": true,
  "models": null,
  "suggestedModel": "${model.value}",
  "pdfInput": false,
  "usage": {}
}`,
}));

const errors = [
  ['400', 'invalid_body, missing_model, missing_messages, invalid_message, upstream_rejected', 'Fix the request. upstream_rejected carries the provider\'s reason, such as a model that does not support tools.'],
  ['401', 'missing_api_key, invalid_api_key', 'The key is missing, wrong, expired or revoked.'],
  ['404', 'model_not_found', 'The model is not enabled, or this key may not use it. List models with GET /v1/models.'],
  ['413', 'body_too_large', 'Requests are capped at 4 MB.'],
  ['429', 'rate_limit_exceeded, token_quota_exceeded, upstream_rate_limited', 'Wait for Retry-After seconds, or for the next UTC day for token quotas.'],
  ['502', 'upstream_error, upstream_unreachable, upstream_auth_failed', 'The provider failed or is unreachable. Safe to retry with backoff.'],
  ['504', 'upstream_timeout', 'The provider did not answer within its timeout.'],
];

async function copyText(id: string, text: string) {
  if (await copy(text)) { copiedId.value = id; setTimeout(() => { copiedId.value = ''; }, 1500); }
}
</script>

<template>
  <div class="lg:grid lg:grid-cols-[1fr_11rem] lg:gap-10">
    <article class="min-w-0 space-y-10 leading-relaxed [&_h2]:mb-3 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:font-medium [&_p]:mb-3 [&_p_code]:rounded [&_p_code]:bg-zinc-100 [&_p_code]:px-1 [&_p_code]:text-xs dark:[&_p_code]:bg-zinc-800 [&_li_code]:rounded [&_li_code]:bg-zinc-100 [&_li_code]:px-1 [&_li_code]:text-xs dark:[&_li_code]:bg-zinc-800">
      <header>
        <h1 class="text-xl font-semibold tracking-tight">AI Gateway API</h1>
        <p class="mt-1 muted">An OpenAI-compatible chat API. Any OpenAI SDK or tool works by changing its base URL and key.</p>
      </header>

      <section id="quickstart">
        <h2>Quick start</h2>
        <dl class="card mb-4 grid grid-cols-[8rem_1fr] gap-y-2 p-4 text-sm">
          <dt class="muted">Base URL</dt><dd class="font-mono text-xs">{{ base }}/v1</dd>
          <dt class="muted">API key</dt><dd>Ask the gateway admin. Keys start with <code class="font-mono text-xs">gw_</code>.</dd>
          <dt class="muted">Model</dt><dd>An id from <code class="font-mono text-xs">GET /v1/models</code>, such as <code class="font-mono text-xs">{{ model }}</code>.</dd>
        </dl>
        <div class="relative"><pre class="code">{{ snippets.curl }}</pre><button class="btn btn-sm absolute top-2 right-2" @click="copyText('curl', snippets.curl)">{{ copiedId === 'curl' ? 'Copied' : 'Copy' }}</button></div>
      </section>

      <section id="auth">
        <h2>Authentication</h2>
        <p>Send the key as a bearer token: <code>Authorization: Bearer gw_…</code>. <code>x-api-key: gw_…</code> is accepted too. Every <code>/v1</code> endpoint needs a key; there is no anonymous access.</p>
        <p>Keep keys on servers, never in browser code or mobile apps. When an admin rotates a key, the old one can keep working for a grace period so you can switch without downtime.</p>
      </section>

      <section id="endpoints">
        <h2>Endpoints</h2>
        <div class="card overflow-x-auto">
          <table class="table">
            <thead><tr><th>Method and path</th><th>Purpose</th></tr></thead>
            <tbody>
              <tr><td class="font-mono text-xs whitespace-nowrap">POST /v1/chat/completions</td><td>Chat completion, streaming or not. Supports <code>messages</code> (text and image parts), <code>temperature</code>, <code>top_p</code>, <code>max_tokens</code>, <code>stop</code>, <code>seed</code>, <code>response_format</code> (JSON mode), <code>tools</code> and <code>tool_choice</code>, where the model supports them.</td></tr>
              <tr><td class="font-mono text-xs whitespace-nowrap">GET /v1/models</td><td>Models this key may use.</td></tr>
              <tr><td class="font-mono text-xs whitespace-nowrap">GET /v1/models/{id}</td><td>One model, or 404.</td></tr>
              <tr><td class="font-mono text-xs whitespace-nowrap">GET /api/tags</td><td>The same models in Ollama's format (<code>{"models": [{"name": …}]}</code>), for clients that look for models the Ollama way.</td></tr>
              <tr><td class="font-mono text-xs whitespace-nowrap">GET /healthz</td><td>Liveness and database reachability. No key needed, no details.</td></tr>
            </tbody>
          </table>
        </div>
        <pre class="code mt-3">{{ snippets.models }}</pre>
        <p class="mt-3">Model names may also be written the way a local Ollama app spells cloud models, with <code>:cloud</code> or <code>-cloud</code> at the end (<code>glm-5.3-flash:cloud</code>, <code>gpt-oss:120b-cloud</code>): they reach the same model.</p>
      </section>

      <section id="examples">
        <h2>Examples</h2>
        <h3>Node.js (openai package)</h3>
        <pre class="code">{{ snippets.node }}</pre>
        <h3>Python (openai package), streaming</h3>
        <pre class="code">{{ snippets.python }}</pre>
      </section>

      <section id="streaming">
        <h2>Streaming</h2>
        <p>Set <code>"stream": true</code> to receive server-sent events in OpenAI's chunk format, ending with <code>data: [DONE]</code>. Add <code>"stream_options": {"include_usage": true}</code> for a final chunk with token counts. If the provider fails mid-stream, a chunk with an <code>error</code> object is sent before <code>[DONE]</code>.</p>
        <pre class="code">{{ snippets.sse }}</pre>
        <h3>JSON mode</h3>
        <p>With <code>"response_format": {"type": "json_object"}</code> (or <code>json_schema</code>), the content is plain JSON you can parse directly. Some models wrap JSON in a markdown fence; the gateway removes it, streamed or not. Say in the prompt which keys you want: not every model enforces a schema.</p>
                <h3>Without an SDK</h3>
        <pre class="code">{{ snippets.fetch }}</pre>
      </section>

      <section id="errors">
        <h2>Errors and limits</h2>
        <p>Errors use OpenAI's shape, so SDKs raise them as usual. Every response carries <code>x-request-id</code>; quote it when reporting a problem.</p>
        <pre class="code mb-4">{{ snippets.error }}</pre>
        <div class="card overflow-x-auto">
          <table class="table">
            <thead><tr><th>Status</th><th>Codes</th><th>What to do</th></tr></thead>
            <tbody><tr v-for="row in errors" :key="row[0]"><td class="font-mono text-xs">{{ row[0] }}</td><td class="font-mono text-xs">{{ row[1] }}</td><td>{{ row[2] }}</td></tr></tbody>
          </table>
        </div>
        <p class="mt-3">Each key has a requests-per-minute limit and may have a daily token quota. Responses include <code>x-ratelimit-limit-requests</code>, <code>x-ratelimit-remaining-requests</code> and <code>x-ratelimit-reset-requests</code>; a 429 adds <code>Retry-After</code>.</p>
      </section>

      <section id="contact-center-pro">
        <h2>Connect Contact Center Pro</h2>
        <p>Contact Center Pro speaks the OpenAI chat format with tools, which the gateway passes through. Create a key named for it first, and enable the model it should use.</p>
        <h3>Option A: the built-in Ollama provider (per workspace)</h3>
        <ol class="mb-3 list-decimal space-y-1 pl-5">
          <li>In the workspace, open <strong>Settings → Integrations</strong> and choose the <strong>Ollama</strong> provider.</li>
          <li>Server address: <code>{{ base }}</code> (no <code>/v1</code>; the provider adds <code>/v1/chat/completions</code>).</li>
          <li>API key: the gateway key (<code>gw_…</code>). Model: <code>{{ model }}</code>.</li>
        </ol>
        <h3>Option B: a platform-wide provider</h3>
        <p>As a platform admin, open <strong>Platform → Model providers</strong>, add a provider with key <code>ai-gateway</code> and this definition, then give each workspace the gateway key in Settings → Integrations:</p>
        <pre class="code">{{ snippets.ccpDefinition }}</pre>
        <p class="mt-3">Use the provider editor's Test to confirm before saving. The gateway records Contact Center Pro's requests under its key on the Request log.</p>
      </section>
    </article>

    <nav aria-label="On this page" class="hidden lg:block">
      <div class="sticky top-6 space-y-1 text-xs">
        <div class="mb-2 font-medium muted">On this page</div>
        <a v-for="section in sections" :key="section.id" :href="`#${section.id}`" class="block muted hover:text-zinc-900 dark:hover:text-zinc-100">{{ section.title }}</a>
      </div>
    </nav>
  </div>
</template>
