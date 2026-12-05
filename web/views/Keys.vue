<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ago, api, copy, dateTime, errorText, fmt } from '../api.ts';
import PageHeader from './PageHeader.vue';

type Key = { id: string; name: string; prefix: string; rpm: number | null; dailyTokens: number | null; allowedModels: string[] | null;
  expiresAt: string | null; createdAt: string; rotatedAt: string | null; revokedAt: string | null; lastUsedAt: string | null; previousValidUntil: string | null };

const keys = ref<Key[]>([]);
const defaultRpm = ref(60);
const models = ref<string[]>([]);
const error = ref('');
const busy = ref(false);

const editor = ref<HTMLDialogElement>();
const editing = ref<Key | null>(null);
const form = ref({ name: '', rpm: '', dailyTokens: '', expiresAt: '', restrict: false, allowedModels: [] as string[] });
const formError = ref('');

const reveal = ref<HTMLDialogElement>();
const secret = ref('');
const copied = ref(false);

const rotator = ref<HTMLDialogElement>();
const rotating = ref<Key | null>(null);
const grace = ref('60');

const active = computed(() => keys.value.filter((key) => !key.revokedAt));
const revoked = computed(() => keys.value.filter((key) => key.revokedAt));

async function load() {
  try {
    const [data, modelData] = await Promise.all([
      api<{ keys: Key[]; defaultRpm: number }>('/keys'),
      api<{ models: { id: string; enabled: boolean }[] }>('/models'),
    ]);
    keys.value = data.keys; defaultRpm.value = data.defaultRpm;
    models.value = modelData.models.filter((model) => model.enabled).map((model) => model.id);
    error.value = '';
  } catch (cause) { error.value = errorText(cause); }
}
onMounted(load);

function openEditor(key: Key | null) {
  editing.value = key;
  formError.value = '';
  form.value = key
    ? { name: key.name, rpm: key.rpm?.toString() ?? '', dailyTokens: key.dailyTokens?.toString() ?? '', expiresAt: key.expiresAt?.slice(0, 10) ?? '',
        restrict: Boolean(key.allowedModels?.length), allowedModels: [...(key.allowedModels ?? [])] }
    : { name: '', rpm: '', dailyTokens: '', expiresAt: '', restrict: false, allowedModels: [] };
  editor.value?.showModal();
}

const intOrNull = (value: string) => value.trim() ? Number(value) : null;

async function save() {
  busy.value = true; formError.value = '';
  const body = {
    name: form.value.name,
    rpm: intOrNull(form.value.rpm),
    dailyTokens: intOrNull(form.value.dailyTokens),
    expiresAt: form.value.expiresAt ? new Date(form.value.expiresAt + 'T23:59:59').toISOString() : null,
    allowedModels: form.value.restrict ? form.value.allowedModels : null,
  };
  try {
    if (editing.value) {
      await api(`/keys/${editing.value.id}`, { method: 'PATCH', body });
      editor.value?.close();
    } else {
      const result = await api<{ secret: string }>('/keys', { method: 'POST', body });
      editor.value?.close();
      showSecret(result.secret);
    }
    await load();
  } catch (cause) { formError.value = errorText(cause); } finally { busy.value = false; }
}

function showSecret(value: string) {
  secret.value = value; copied.value = false;
  reveal.value?.showModal();
}

function closeSecret() {
  secret.value = '';
  reveal.value?.close();
}

async function copySecret() { copied.value = await copy(secret.value); }

function openRotate(key: Key) { rotating.value = key; grace.value = '60'; rotator.value?.showModal(); }

async function rotate() {
  if (!rotating.value) return;
  busy.value = true;
  try {
    const result = await api<{ secret: string }>(`/keys/${rotating.value.id}/rotate`, { method: 'POST', body: { graceMinutes: Number(grace.value) } });
    rotator.value?.close();
    showSecret(result.secret);
    await load();
  } catch (cause) { error.value = errorText(cause); rotator.value?.close(); } finally { busy.value = false; }
}

async function revoke(key: Key) {
  if (!confirm(`Revoke "${key.name}"? Clients using it stop working at once. This cannot be undone.`)) return;
  try { await api(`/keys/${key.id}/revoke`, { method: 'POST' }); await load(); } catch (cause) { error.value = errorText(cause); }
}

function limits(key: Key) {
  const parts = [`${fmt(key.rpm ?? defaultRpm.value)} req/min${key.rpm ? '' : ' (default)'}`];
  if (key.dailyTokens) parts.push(`${fmt(key.dailyTokens)} tokens/day`);
  return parts.join(' · ');
}
</script>

<template>
  <PageHeader title="API keys" description="Each client gets its own key. The full key is shown once, when it is created or rotated.">
    <button class="btn btn-primary" @click="openEditor(null)">Create key</button>
  </PageHeader>
  <p v-if="error" class="mb-4 text-red-600 dark:text-red-400" role="alert">{{ error }}</p>

  <div class="card overflow-x-auto">
    <table class="table">
      <thead><tr><th>Name</th><th>Key</th><th>Limits</th><th>Models</th><th>Last used</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>
        <tr v-for="key in active" :key="key.id">
          <td class="font-medium">
            {{ key.name }}
            <span v-if="key.expiresAt" class="badge badge-warn ml-1">expires {{ new Date(key.expiresAt).toLocaleDateString() }}</span>
          </td>
          <td class="font-mono text-xs whitespace-nowrap">
            {{ key.prefix }}…
            <div v-if="key.previousValidUntil" class="font-sans muted">old key valid until {{ dateTime(key.previousValidUntil) }}</div>
          </td>
          <td class="text-xs whitespace-nowrap">{{ limits(key) }}</td>
          <td class="text-xs">{{ key.allowedModels?.length ? key.allowedModels.join(', ') : 'All enabled' }}</td>
          <td class="text-xs whitespace-nowrap muted" :title="key.lastUsedAt ? dateTime(key.lastUsedAt) : ''">{{ ago(key.lastUsedAt) }}</td>
          <td class="text-right whitespace-nowrap">
            <button class="btn btn-sm" @click="openEditor(key)">Edit</button>
            <button class="btn btn-sm ml-1" @click="openRotate(key)">Rotate</button>
            <button class="btn btn-sm btn-danger ml-1" @click="revoke(key)">Revoke</button>
          </td>
        </tr>
        <tr v-if="!active.length"><td colspan="6" class="py-6 text-center muted">No active keys. Create one for each app that calls the gateway.</td></tr>
      </tbody>
    </table>
  </div>

  <details v-if="revoked.length" class="mt-5">
    <summary class="cursor-pointer muted">Revoked keys ({{ revoked.length }})</summary>
    <div class="card mt-2 overflow-x-auto">
      <table class="table">
        <tbody>
          <tr v-for="key in revoked" :key="key.id" class="muted">
            <td>{{ key.name }}</td><td class="font-mono text-xs">{{ key.prefix }}…</td><td class="text-xs">revoked {{ dateTime(key.revokedAt!) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </details>

  <dialog ref="editor" aria-labelledby="key-editor-title">
    <form class="p-5" @submit.prevent="save">
      <h2 id="key-editor-title" class="mb-4 font-semibold">{{ editing ? 'Edit key' : 'Create key' }}</h2>
      <div class="space-y-3">
        <div><label class="label" for="key-name">Name</label><input id="key-name" v-model="form.name" class="input" maxlength="80" required placeholder="Contact Center Pro production" /></div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="label" for="key-rpm">Requests per minute</label><input id="key-rpm" v-model="form.rpm" class="input" type="number" min="1" max="100000" :placeholder="`${defaultRpm} (default)`" /></div>
          <div><label class="label" for="key-tokens">Tokens per day</label><input id="key-tokens" v-model="form.dailyTokens" class="input" type="number" min="1" placeholder="No limit" /></div>
        </div>
        <div><label class="label" for="key-expires">Expires on</label><input id="key-expires" v-model="form.expiresAt" class="input" type="date" /></div>
        <div>
          <label class="flex items-center gap-2"><input v-model="form.restrict" type="checkbox" /> Limit to specific models</label>
          <fieldset v-if="form.restrict" class="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
            <legend class="sr-only">Allowed models</legend>
            <label v-for="model in models" :key="model" class="flex items-center gap-2 font-mono text-xs"><input v-model="form.allowedModels" type="checkbox" :value="model" /> {{ model }}</label>
            <p v-if="!models.length" class="text-xs muted">No enabled models yet.</p>
          </fieldset>
        </div>
      </div>
      <p v-if="formError" class="mt-3 text-xs text-red-600 dark:text-red-400" role="alert">{{ formError }}</p>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="editor?.close()">Cancel</button>
        <button class="btn btn-primary" :disabled="busy">{{ editing ? 'Save' : 'Create key' }}</button>
      </div>
    </form>
  </dialog>

  <dialog ref="reveal" aria-labelledby="secret-title" @cancel.prevent>
    <div class="p-5">
      <h2 id="secret-title" class="font-semibold">Copy the key now</h2>
      <p class="mt-1 muted">It is not stored and will not be shown again. Store it in your client's secret settings.</p>
      <div class="mt-4 flex gap-2">
        <input :value="secret" readonly class="input font-mono text-xs" aria-label="API key" @focus="($event.target as HTMLInputElement).select()" />
        <button class="btn" @click="copySecret">{{ copied ? 'Copied' : 'Copy' }}</button>
      </div>
      <div class="mt-5 flex justify-end"><button class="btn btn-primary" @click="closeSecret">I have stored it</button></div>
    </div>
  </dialog>

  <dialog ref="rotator" aria-labelledby="rotate-title">
    <form class="p-5" @submit.prevent="rotate">
      <h2 id="rotate-title" class="font-semibold">Rotate "{{ rotating?.name }}"</h2>
      <p class="mt-1 muted">A new key is issued. Keep the old one working for a while so clients can switch without downtime.</p>
      <label class="label mt-4" for="grace">Old key keeps working for</label>
      <select id="grace" v-model="grace" class="input">
        <option value="0">No time: stop it now</option>
        <option value="15">15 minutes</option>
        <option value="60">1 hour</option>
        <option value="1440">24 hours</option>
        <option value="10080">7 days</option>
      </select>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="rotator?.close()">Cancel</button>
        <button class="btn btn-primary" :disabled="busy">Rotate key</button>
      </div>
    </form>
  </dialog>
</template>
