<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, errorText } from '../api.ts';
import { navigate } from '../router.ts';
import PageHeader from './PageHeader.vue';

type Provider = { id: string; name: string; type: 'ollama' | 'openai'; baseUrl: string; enabled: boolean; timeoutMs: number;
  hasApiKey: boolean; keyFromEnv: boolean; headerNames: string[]; models: number; enabledModels: number };

const providers = ref<Provider[]>([]);
const error = ref('');
const notice = ref<Record<string, { ok: boolean; text: string }>>({});
const working = ref<Record<string, string>>({});

const editor = ref<HTMLDialogElement>();
const editing = ref<Provider | null>(null);
const form = ref({ name: '', type: 'ollama' as Provider['type'], baseUrl: '', apiKey: '', clearKey: false, timeoutSeconds: '120', headers: '' });
const formError = ref('');
const busy = ref(false);

const presets = [
  { label: 'Ollama Cloud', name: 'ollama-cloud', type: 'ollama' as const, baseUrl: 'https://ollama.com' },
  { label: 'Self-hosted Ollama', name: 'ollama-self', type: 'ollama' as const, baseUrl: 'https://ollama.example.com' },
  { label: 'OpenAI-compatible', name: 'compatible', type: 'openai' as const, baseUrl: 'https://api.example.com/v1' },
];

async function load() {
  try { providers.value = (await api<{ providers: Provider[] }>('/providers')).providers; error.value = ''; } catch (cause) { error.value = errorText(cause); }
}
onMounted(load);

function openEditor(provider: Provider | null, preset = presets[0]) {
  editing.value = provider; formError.value = '';
  form.value = provider
    ? { name: provider.name, type: provider.type, baseUrl: provider.baseUrl, apiKey: '', clearKey: false, timeoutSeconds: String(provider.timeoutMs / 1000), headers: '' }
    : { name: preset.name, type: preset.type, baseUrl: preset.baseUrl, apiKey: '', clearKey: false, timeoutSeconds: '120', headers: '' };
  editor.value?.showModal();
}

// "Name: value" per line. Empty text keeps the saved headers when editing.
function parseHeaders(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split('\n').map((item) => item.trim()).filter(Boolean)) {
    const at = line.indexOf(':');
    if (at < 1) throw new Error(`"${line}" is not "Header-Name: value".`);
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

async function save() {
  busy.value = true; formError.value = '';
  try {
    const headers = form.value.headers.trim() ? parseHeaders(form.value.headers) : undefined;
    const body: Record<string, unknown> = { baseUrl: form.value.baseUrl, timeoutMs: Math.round(Number(form.value.timeoutSeconds) * 1000) };
    if (form.value.apiKey) body.apiKey = form.value.apiKey;
    else if (form.value.clearKey) body.apiKey = null;
    if (headers) body.headers = headers;
    if (editing.value) await api(`/providers/${editing.value.id}`, { method: 'PATCH', body });
    else await api('/providers', { method: 'POST', body: { ...body, name: form.value.name, type: form.value.type } });
    editor.value?.close();
    await load();
  } catch (cause) { formError.value = errorText(cause); } finally { busy.value = false; form.value.apiKey = ''; }
}

async function run(provider: Provider, action: 'test' | 'discover') {
  working.value[provider.id] = action;
  try {
    if (action === 'test') {
      const result = await api<{ ok: boolean; models?: number; latencyMs: number; problem?: string }>(`/providers/${provider.id}/test`, { method: 'POST' });
      notice.value[provider.id] = result.ok
        ? { ok: true, text: `Connected in ${result.latencyMs} ms. ${result.models} models available.` }
        : { ok: false, text: result.problem ?? 'Failed.' };
    } else {
      const result = await api<{ found: number; added: number }>(`/providers/${provider.id}/discover`, { method: 'POST' });
      notice.value[provider.id] = { ok: true, text: `Found ${result.found} models, ${result.added} new. Enable the ones clients may use on the Models page.` };
      await load();
    }
  } catch (cause) {
    notice.value[provider.id] = { ok: false, text: errorText(cause) };
  } finally { delete working.value[provider.id]; }
}

async function toggle(provider: Provider) {
  try { await api(`/providers/${provider.id}`, { method: 'PATCH', body: { enabled: !provider.enabled } }); await load(); } catch (cause) { error.value = errorText(cause); }
}

async function remove(provider: Provider) {
  if (!confirm(`Delete "${provider.name}" and its ${provider.models} models? Keys that use those models will get "model not found".`)) return;
  try { await api(`/providers/${provider.id}`, { method: 'DELETE' }); await load(); } catch (cause) { error.value = errorText(cause); }
}
</script>

<template>
  <PageHeader title="Providers" description="Inference servers the gateway calls. Credentials are encrypted at rest and never shown again.">
    <button v-for="preset in presets" :key="preset.label" class="btn" :class="{ 'btn-primary': preset === presets[0] }" @click="openEditor(null, preset)">Add {{ preset.label }}</button>
  </PageHeader>
  <p v-if="error" class="mb-4 text-red-600 dark:text-red-400" role="alert">{{ error }}</p>

  <div class="space-y-3">
    <article v-for="provider in providers" :key="provider.id" class="card p-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="font-medium">{{ provider.name }}</h2>
            <span class="badge badge-off">{{ provider.type === 'ollama' ? 'Ollama' : 'OpenAI-compatible' }}</span>
            <span class="badge" :class="provider.enabled ? 'badge-ok' : 'badge-off'">{{ provider.enabled ? 'On' : 'Off' }}</span>
          </div>
          <p class="mt-1 truncate font-mono text-xs muted">{{ provider.baseUrl }}</p>
          <p class="mt-1 text-xs muted">
            {{ provider.hasApiKey ? 'API key saved' : provider.keyFromEnv ? 'API key from OLLAMA_API_KEY' : 'No API key' }}
            <template v-if="provider.headerNames.length"> · headers: {{ provider.headerNames.join(', ') }}</template>
            · timeout {{ provider.timeoutMs / 1000 }} s ·
            <a href="/models" class="underline" @click.prevent="navigate('/models')">{{ provider.enabledModels }} of {{ provider.models }} models enabled</a>
          </p>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button class="btn btn-sm" :disabled="!!working[provider.id]" @click="run(provider, 'test')">{{ working[provider.id] === 'test' ? 'Testing…' : 'Test' }}</button>
          <button class="btn btn-sm" :disabled="!!working[provider.id]" @click="run(provider, 'discover')">{{ working[provider.id] === 'discover' ? 'Discovering…' : 'Discover models' }}</button>
          <button class="btn btn-sm" @click="openEditor(provider)">Edit</button>
          <button class="btn btn-sm" @click="toggle(provider)">{{ provider.enabled ? 'Turn off' : 'Turn on' }}</button>
          <button class="btn btn-sm btn-danger" @click="remove(provider)">Delete</button>
        </div>
      </div>
      <p v-if="notice[provider.id]" class="mt-3 text-xs" :class="notice[provider.id].ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'" role="status">{{ notice[provider.id].text }}</p>
    </article>
    <div v-if="!providers.length" class="card p-6 text-center muted">
      No providers yet. Add Ollama Cloud with an API key from <a class="underline" href="https://ollama.com/settings/keys" target="_blank" rel="noopener">ollama.com/settings/keys</a>,
      or a self-hosted Ollama behind HTTPS.
    </div>
  </div>

  <dialog ref="editor" aria-labelledby="provider-editor-title">
    <form class="p-5" @submit.prevent="save">
      <h2 id="provider-editor-title" class="mb-4 font-semibold">{{ editing ? `Edit ${editing.name}` : 'Add provider' }}</h2>
      <div class="space-y-3">
        <div v-if="!editing" class="grid grid-cols-2 gap-3">
          <div><label class="label" for="p-name">Name</label><input id="p-name" v-model="form.name" class="input font-mono" pattern="[a-z0-9][a-z0-9-]{0,39}" required /></div>
          <div>
            <label class="label" for="p-type">Type</label>
            <select id="p-type" v-model="form.type" class="input"><option value="ollama">Ollama</option><option value="openai">OpenAI-compatible</option></select>
          </div>
        </div>
        <div>
          <label class="label" for="p-url">Base URL</label>
          <input id="p-url" v-model="form.baseUrl" class="input font-mono" required />
          <p class="mt-1 text-xs muted">{{ form.type === 'ollama' ? 'Ollama Cloud is https://ollama.com. Self-hosted Ollama must sit behind HTTPS and an auth proxy.' : 'Include the version path, such as /v1.' }}</p>
        </div>
        <div>
          <label class="label" for="p-key">API key</label>
          <input id="p-key" v-model="form.apiKey" class="input font-mono" type="password" autocomplete="off" :placeholder="editing?.hasApiKey ? 'Saved. Type to replace.' : 'Sent as Authorization: Bearer'" />
          <label v-if="editing?.hasApiKey" class="mt-1 flex items-center gap-2 text-xs"><input v-model="form.clearKey" type="checkbox" /> Remove the saved key</label>
        </div>
        <div>
          <label class="label" for="p-headers">Extra headers <span class="font-normal">(optional, one "Name: value" per line)</span></label>
          <textarea id="p-headers" v-model="form.headers" class="input font-mono text-xs" rows="2" :placeholder="editing?.headerNames.length ? 'Saved. Type to replace all.' : 'CF-Access-Client-Id: …'"></textarea>
        </div>
        <div class="w-40"><label class="label" for="p-timeout">Timeout (seconds)</label><input id="p-timeout" v-model="form.timeoutSeconds" class="input" type="number" min="1" max="290" required /></div>
      </div>
      <p v-if="formError" class="mt-3 text-xs text-red-600 dark:text-red-400" role="alert">{{ formError }}</p>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="editor?.close()">Cancel</button>
        <button class="btn btn-primary" :disabled="busy">{{ editing ? 'Save' : 'Add provider' }}</button>
      </div>
    </form>
  </dialog>
</template>
