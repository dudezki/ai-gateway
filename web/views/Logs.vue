<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { api, dateTime, errorText, fmt } from '../api.ts';
import PageHeader from './PageHeader.vue';

type Log = { id: number; createdAt: string; requestId: string; source: string; model: string | null; stream: boolean; status: number; error: string | null;
  promptTokens: number | null; completionTokens: number | null; latencyMs: number; ttfbMs: number | null; keyName: string | null; keyPrefix: string | null; provider: string | null };

const logs = ref<Log[]>([]);
const next = ref<number | null>(null);
const status = ref('');
const model = ref('');
const error = ref('');
const loading = ref(false);

async function load(more = false) {
  loading.value = true;
  const params = new URLSearchParams();
  if (status.value) params.set('status', status.value);
  if (model.value.trim()) params.set('model', model.value.trim());
  if (more && next.value) params.set('before', String(next.value));
  try {
    const data = await api<{ logs: Log[]; next: number | null }>(`/logs?${params}`);
    logs.value = more ? [...logs.value, ...data.logs] : data.logs;
    next.value = data.next; error.value = '';
  } catch (cause) { error.value = errorText(cause); } finally { loading.value = false; }
}
onMounted(() => load());
watch(status, () => load());

const badge = (code: number) => code < 400 ? 'badge-ok' : code === 429 || code === 499 ? 'badge-warn' : 'badge-bad';
</script>

<template>
  <PageHeader title="Request log" description="Metadata for each request. Prompts and answers are never stored.">
    <button class="btn" @click="load()">Refresh</button>
  </PageHeader>
  <p v-if="error" class="mb-4 text-red-600 dark:text-red-400" role="alert">{{ error }}</p>

  <form class="mb-3 flex flex-wrap gap-2" @submit.prevent="load()">
    <select v-model="status" class="input w-36" aria-label="Status"><option value="">All statuses</option><option value="ok">Succeeded</option><option value="errors">Failed</option></select>
    <input v-model="model" class="input w-56 font-mono" placeholder="Model id" aria-label="Model id" />
    <button class="btn">Filter</button>
  </form>

  <div class="card overflow-x-auto">
    <table class="table">
      <thead><tr><th>Time</th><th>Status</th><th>Key</th><th>Model</th><th class="text-right">Tokens in / out</th><th class="text-right">First byte</th><th class="text-right">Total</th><th>Request id</th></tr></thead>
      <tbody>
        <tr v-for="log in logs" :key="log.id">
          <td class="text-xs whitespace-nowrap">{{ dateTime(log.createdAt) }}</td>
          <td class="whitespace-nowrap"><span class="badge" :class="badge(log.status)">{{ log.status }}</span> <span v-if="log.error" class="text-xs muted">{{ log.error }}</span></td>
          <td class="text-xs whitespace-nowrap">{{ log.source === 'playground' ? 'Playground' : log.keyName ?? 'Deleted key' }}</td>
          <td class="font-mono text-xs">{{ log.model ?? '—' }}<span v-if="log.stream" class="ml-1 font-sans muted">stream</span></td>
          <td class="text-right text-xs tabular-nums">{{ fmt(log.promptTokens) }} / {{ fmt(log.completionTokens) }}</td>
          <td class="text-right text-xs tabular-nums">{{ log.ttfbMs === null ? '—' : `${fmt(log.ttfbMs)} ms` }}</td>
          <td class="text-right text-xs tabular-nums">{{ fmt(log.latencyMs) }} ms</td>
          <td class="font-mono text-xs muted">{{ log.requestId }}</td>
        </tr>
        <tr v-if="!logs.length && !loading"><td colspan="8" class="py-6 text-center muted">No requests match.</td></tr>
      </tbody>
    </table>
  </div>
  <div v-if="next" class="mt-3 text-center"><button class="btn" :disabled="loading" @click="load(true)">Load older</button></div>
</template>
