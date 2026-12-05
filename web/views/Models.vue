<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, errorText } from '../api.ts';
import { navigate } from '../router.ts';
import PageHeader from './PageHeader.vue';

type Model = { id: string; upstream: string; enabled: boolean; provider: string; providerEnabled: boolean;
  details: { family?: string; parameterSize?: string; quantization?: string; sizeBytes?: number; available?: boolean } };

const models = ref<Model[]>([]);
const error = ref('');
const filter = ref('');
const show = ref<'all' | 'enabled'>('all');

async function load() {
  try { models.value = (await api<{ models: Model[] }>('/models')).models; error.value = ''; } catch (cause) { error.value = errorText(cause); }
}
onMounted(load);

const visible = computed(() => models.value.filter((model) =>
  (show.value === 'all' || model.enabled) && (!filter.value || `${model.id} ${model.upstream} ${model.provider}`.toLowerCase().includes(filter.value.toLowerCase()))));

async function update(model: Model, body: Record<string, unknown>) {
  try { await api(`/models/${encodeURIComponent(model.id)}`, { method: 'PATCH', body }); await load(); } catch (cause) { error.value = errorText(cause); }
}

function rename(model: Model) {
  const next = prompt('Public model id clients send (letters, digits, . _ : / -):', model.id);
  if (next && next !== model.id) void update(model, { id: next.trim() });
}

async function remove(model: Model) {
  if (!confirm(`Remove "${model.id}"? Discover again to bring it back.`)) return;
  try { await api(`/models/${encodeURIComponent(model.id)}`, { method: 'DELETE' }); await load(); } catch (cause) { error.value = errorText(cause); }
}

async function setAll(enabled: boolean) {
  for (const model of visible.value.filter((item) => item.enabled !== enabled)) {
    await api(`/models/${encodeURIComponent(model.id)}`, { method: 'PATCH', body: { enabled } }).catch((cause) => { error.value = errorText(cause); });
  }
  await load();
}

const size = (bytes?: number) => bytes ? `${(bytes / 1e9).toFixed(1)} GB` : '';
</script>

<template>
  <PageHeader title="Models" description="Only enabled models are listed by /v1/models and accepted in requests. The id is what clients send.">
    <button class="btn" @click="navigate('/providers')">Discover from providers</button>
  </PageHeader>
  <p v-if="error" class="mb-4 text-red-600 dark:text-red-400" role="alert">{{ error }}</p>

  <div class="mb-3 flex flex-wrap items-center gap-2">
    <input v-model="filter" class="input max-w-xs" type="search" placeholder="Filter models" aria-label="Filter models" />
    <div class="flex rounded-md border border-zinc-300 p-0.5 dark:border-zinc-700" role="group" aria-label="Show">
      <button v-for="option in (['all', 'enabled'] as const)" :key="option" class="rounded px-2.5 py-1 text-xs capitalize" :class="show === option ? 'bg-zinc-200 font-medium dark:bg-zinc-700' : ''" :aria-pressed="show === option" @click="show = option">{{ option }}</button>
    </div>
    <span class="flex-1"></span>
    <button class="btn btn-sm" :disabled="!visible.length" @click="setAll(true)">Enable shown</button>
    <button class="btn btn-sm" :disabled="!visible.length" @click="setAll(false)">Disable shown</button>
  </div>

  <div class="card overflow-x-auto">
    <table class="table">
      <thead><tr><th>Enabled</th><th>Model id</th><th>Provider</th><th>Upstream name</th><th>Details</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>
        <tr v-for="model in visible" :key="model.id">
          <td>
            <label class="inline-flex cursor-pointer items-center">
              <input type="checkbox" class="peer sr-only" :checked="model.enabled" :aria-label="`Enable ${model.id}`" @change="update(model, { enabled: !model.enabled })" />
              <span class="relative h-5 w-9 rounded-full bg-zinc-300 transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-accent after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4 dark:bg-zinc-700"></span>
            </label>
          </td>
          <td class="font-mono text-xs">{{ model.id }}</td>
          <td class="text-xs">{{ model.provider }} <span v-if="!model.providerEnabled" class="badge badge-off">off</span></td>
          <td class="font-mono text-xs muted">{{ model.upstream }}</td>
          <td class="text-xs muted">
            {{ [model.details.family, model.details.parameterSize, model.details.quantization, size(model.details.sizeBytes)].filter(Boolean).join(' · ') }}
            <span v-if="model.details.available === false" class="badge badge-warn">no longer listed</span>
          </td>
          <td class="text-right whitespace-nowrap">
            <button class="btn btn-sm" @click="rename(model)">Rename</button>
            <button class="btn btn-sm btn-danger ml-1" @click="remove(model)">Remove</button>
          </td>
        </tr>
        <tr v-if="!visible.length"><td colspan="6" class="py-6 text-center muted">{{ models.length ? 'No models match.' : 'No models yet. Open Providers and choose Discover models.' }}</td></tr>
      </tbody>
    </table>
  </div>
</template>
