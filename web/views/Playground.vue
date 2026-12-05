<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { api, copy, errorText, fmt } from '../api.ts';
import PageHeader from './PageHeader.vue';

type Message = { role: 'user' | 'assistant'; content: string };

const models = ref<string[]>([]);
const model = ref('');
const system = ref('You are a helpful assistant.');
const temperature = ref(0.7);
const maxTokens = ref('');
const stream = ref(true);
const messages = ref<Message[]>([]);
const draft = ref('');
const busy = ref(false);
const error = ref('');
const stats = ref<{ ttfbMs?: number; totalMs?: number; promptTokens?: number; completionTokens?: number; requestId?: string } | null>(null);
const transcript = ref<HTMLElement>();
let controller: AbortController | null = null;

onMounted(async () => {
  try {
    const data = await api<{ models: { id: string; enabled: boolean; providerEnabled: boolean }[] }>('/models');
    models.value = data.models.filter((item) => item.enabled && item.providerEnabled).map((item) => item.id);
    model.value = models.value[0] ?? '';
  } catch (cause) { error.value = errorText(cause); }
});

const requestBody = computed(() => ({
  model: model.value,
  messages: [...(system.value.trim() ? [{ role: 'system', content: system.value.trim() }] : []), ...messages.value],
  temperature: temperature.value,
  ...(maxTokens.value ? { max_tokens: Number(maxTokens.value) } : {}),
  stream: stream.value,
  ...(stream.value ? { stream_options: { include_usage: true } } : {}),
}));

const curl = computed(() => {
  const body = { ...requestBody.value, messages: requestBody.value.messages.length ? requestBody.value.messages : [{ role: 'user', content: 'Hello' }] };
  return `curl ${location.origin}/v1/chat/completions \\\n  -H "Authorization: Bearer $GATEWAY_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body).replaceAll("'", "'\\''")}'`;
});

const scroll = () => nextTick(() => transcript.value?.scrollTo({ top: transcript.value.scrollHeight }));

async function send() {
  const text = draft.value.trim();
  if (!text || !model.value || busy.value) return;
  messages.value.push({ role: 'user', content: text });
  draft.value = ''; error.value = ''; busy.value = true; stats.value = null;
  const started = performance.now();
  controller = new AbortController();
  const reply: Message = { role: 'assistant', content: '' };
  try {
    const response = await fetch('/api/admin/playground/chat', {
      method: 'POST', credentials: 'same-origin', signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-gateway-admin': '1' },
      body: JSON.stringify(requestBody.value),
    });
    const requestId = response.headers.get('x-request-id') ?? undefined;
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error?.message ?? `Request failed (${response.status})`);
    }
    messages.value.push(reply);
    const live = messages.value[messages.value.length - 1];
    if (!stream.value) {
      const data = await response.json();
      live.content = data.choices?.[0]?.message?.content ?? '';
      stats.value = { totalMs: Math.round(performance.now() - started), promptTokens: data.usage?.prompt_tokens, completionTokens: data.usage?.completion_tokens, requestId };
    } else {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      stats.value = { requestId };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        for (const event of events) {
          const data = event.replace(/^data: ?/gm, '').trim();
          if (!data || data === '[DONE]') continue;
          const chunk = JSON.parse(data);
          if (chunk.error) throw new Error(chunk.error.message);
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            if (stats.value.ttfbMs === undefined) stats.value.ttfbMs = Math.round(performance.now() - started);
            live.content += delta;
            scroll();
          }
          if (chunk.usage) { stats.value.promptTokens = chunk.usage.prompt_tokens; stats.value.completionTokens = chunk.usage.completion_tokens; }
        }
      }
      stats.value.totalMs = Math.round(performance.now() - started);
    }
  } catch (cause) {
    if ((cause as Error).name !== 'AbortError') error.value = errorText(cause);
  } finally {
    busy.value = false; controller = null; scroll();
  }
}

function stop() { controller?.abort(); }
function reset() { stop(); messages.value = []; stats.value = null; error.value = ''; }
const copied = ref(false);
async function copyCurl() { copied.value = await copy(curl.value); setTimeout(() => { copied.value = false; }, 1500); }

function onKey(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
}
</script>

<template>
  <PageHeader title="Playground" description="Runs through the same pipeline as API keys, and is logged as Playground.">
    <button class="btn" @click="reset">New chat</button>
  </PageHeader>

  <div class="grid gap-4 lg:grid-cols-[1fr_18rem]">
    <section class="card flex h-[calc(100dvh-11rem)] min-h-96 flex-col">
      <div ref="transcript" class="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
        <p v-if="!messages.length" class="pt-10 text-center muted">{{ models.length ? 'Send a message to try the selected model.' : 'Enable a model on the Models page first.' }}</p>
        <div v-for="(message, index) in messages" :key="index" :class="message.role === 'user' ? 'flex justify-end' : ''">
          <div :class="message.role === 'user' ? 'max-w-[85%] rounded-lg bg-zinc-100 px-3 py-2 dark:bg-zinc-800' : 'max-w-full'">
            <div class="mb-0.5 text-xs font-medium muted">{{ message.role === 'user' ? 'You' : model }}</div>
            <div class="leading-relaxed whitespace-pre-wrap">{{ message.content }}<span v-if="busy && index === messages.length - 1 && message.role === 'assistant'" class="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-zinc-400 align-text-bottom"></span></div>
          </div>
        </div>
        <p v-if="error" class="text-red-600 dark:text-red-400" role="alert">{{ error }}</p>
      </div>
      <div v-if="stats" class="border-t border-zinc-100 px-4 py-1.5 text-xs muted tabular-nums dark:border-zinc-800">
        <span v-if="stats.ttfbMs !== undefined">first token {{ fmt(stats.ttfbMs) }} ms · </span>
        <span v-if="stats.totalMs !== undefined">total {{ fmt(stats.totalMs) }} ms · </span>
        <span v-if="stats.promptTokens !== undefined">{{ fmt(stats.promptTokens) }} in / {{ fmt(stats.completionTokens) }} out · </span>
        <span class="font-mono">{{ stats.requestId }}</span>
      </div>
      <form class="flex gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800" @submit.prevent="send">
        <textarea v-model="draft" class="input resize-none" rows="2" placeholder="Message (Enter to send, Shift+Enter for a new line)" aria-label="Message" @keydown="onKey"></textarea>
        <button v-if="busy" type="button" class="btn self-end" @click="stop">Stop</button>
        <button v-else class="btn btn-primary self-end" :disabled="!draft.trim() || !model">Send</button>
      </form>
    </section>

    <aside class="space-y-3">
      <div class="card space-y-3 p-4">
        <div>
          <label class="label" for="pg-model">Model</label>
          <select id="pg-model" v-model="model" class="input font-mono text-xs"><option v-for="item in models" :key="item" :value="item">{{ item }}</option></select>
        </div>
        <div><label class="label" for="pg-system">System prompt</label><textarea id="pg-system" v-model="system" class="input text-xs" rows="3"></textarea></div>
        <div>
          <label class="label flex justify-between" for="pg-temp"><span>Temperature</span><span class="tabular-nums">{{ temperature.toFixed(1) }}</span></label>
          <input id="pg-temp" v-model.number="temperature" type="range" min="0" max="2" step="0.1" class="w-full accent-[var(--color-accent)]" />
        </div>
        <div><label class="label" for="pg-max">Max tokens</label><input id="pg-max" v-model="maxTokens" type="number" min="1" class="input" placeholder="Model default" /></div>
        <label class="flex items-center gap-2"><input v-model="stream" type="checkbox" /> Stream the answer</label>
      </div>
      <div class="card p-4">
        <div class="mb-2 flex items-center justify-between"><h2 class="text-xs font-medium">Same request with curl</h2><button class="btn btn-sm" @click="copyCurl">{{ copied ? 'Copied' : 'Copy' }}</button></div>
        <pre class="code max-h-56 text-[11px]">{{ curl }}</pre>
      </div>
    </aside>
  </div>
</template>
