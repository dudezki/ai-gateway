<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, compact, errorText, fmt } from '../api.ts';
import { navigate } from '../router.ts';
import PageHeader from './PageHeader.vue';

type Overview = {
  last24h: { requests: number; errors: number; promptTokens: number; completionTokens: number; avgLatencyMs: number; p95LatencyMs: number };
  daily: { day: string; requests: number; errors: number; tokens: number }[];
  models: { model: string; requests: number; tokens: number }[];
  keys: { name: string; requests: number; tokens: number }[];
  counts: { activeKeys: number; enabledModels: number; providers: number };
};

const data = ref<Overview | null>(null);
const error = ref('');
const load = async () => {
  try { data.value = await api<Overview>('/overview'); error.value = ''; } catch (cause) { error.value = errorText(cause); }
};
onMounted(load);

const peak = computed(() => Math.max(1, ...(data.value?.daily.map((day) => day.requests) ?? [1])));
const errorRate = computed(() => {
  const totals = data.value?.last24h;
  return totals && totals.requests ? `${((totals.errors / totals.requests) * 100).toFixed(1)}%` : '0%';
});
const setupNeeded = computed(() => data.value && (data.value.counts.providers === 0 || data.value.counts.enabledModels === 0 || data.value.counts.activeKeys === 0));
const dayLabel = (day: string) => new Date(day + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
</script>

<template>
  <PageHeader title="Overview" description="The last 24 hours, and requests per day for two weeks.">
    <button class="btn" @click="load">Refresh</button>
  </PageHeader>
  <p v-if="error" class="mb-4 text-red-600 dark:text-red-400" role="alert">{{ error }}</p>

  <section v-if="setupNeeded" class="card mb-5 p-4">
    <h2 class="font-medium">Finish setting up</h2>
    <ol class="mt-2 space-y-1.5 muted">
      <li :class="{ 'line-through': data!.counts.providers > 0 }">1. <a href="/providers" class="underline" @click.prevent="navigate('/providers')">Add a provider</a> such as Ollama Cloud.</li>
      <li :class="{ 'line-through': data!.counts.enabledModels > 0 }">2. <a href="/models" class="underline" @click.prevent="navigate('/models')">Discover and enable models</a>.</li>
      <li :class="{ 'line-through': data!.counts.activeKeys > 0 }">3. <a href="/keys" class="underline" @click.prevent="navigate('/keys')">Create an API key</a> for each client.</li>
    </ol>
  </section>

  <template v-if="data">
    <div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
      <div v-for="stat in [
        { label: 'Requests', value: fmt(data.last24h.requests) },
        { label: 'Error rate', value: errorRate },
        { label: 'Tokens in / out', value: `${compact(data.last24h.promptTokens)} / ${compact(data.last24h.completionTokens)}` },
        { label: 'Latency avg / p95', value: `${fmt(data.last24h.avgLatencyMs)} / ${fmt(data.last24h.p95LatencyMs)} ms` },
        { label: 'Keys · models · providers', value: `${data.counts.activeKeys} · ${data.counts.enabledModels} · ${data.counts.providers}` },
      ]" :key="stat.label" class="card p-4">
        <div class="text-xs muted">{{ stat.label }}</div>
        <div class="mt-1 text-lg font-semibold tabular-nums">{{ stat.value }}</div>
      </div>
    </div>

    <section class="card mt-5 p-4">
      <h2 class="mb-3 font-medium">Requests per day</h2>
      <div class="flex h-36 items-end gap-1.5" role="img" :aria-label="`Requests per day, peak ${peak}`">
        <div v-for="day in data.daily" :key="day.day" class="group relative flex h-full flex-1 flex-col justify-end">
          <div class="rounded-t bg-accent/80 group-hover:bg-accent" :style="{ height: `${(day.requests / peak) * 100}%`, minHeight: day.requests ? '2px' : '0' }"></div>
          <div class="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded bg-zinc-900 px-2 py-1 text-xs whitespace-nowrap text-white group-hover:block">
            {{ dayLabel(day.day) }}: {{ fmt(day.requests) }} requests, {{ fmt(day.errors) }} errors, {{ compact(day.tokens) }} tokens
          </div>
        </div>
      </div>
      <div class="mt-1.5 flex justify-between text-xs muted">
        <span>{{ dayLabel(data.daily[0].day) }}</span><span>Today</span>
      </div>
    </section>

    <div class="mt-5 grid gap-5 lg:grid-cols-2">
      <section v-for="block in [{ title: 'Top models, 7 days', rows: data.models.map((row) => ({ name: row.model, ...row })) }, { title: 'Top keys, 7 days', rows: data.keys }]" :key="block.title" class="card">
        <h2 class="px-4 pt-4 pb-2 font-medium">{{ block.title }}</h2>
        <table class="table">
          <thead><tr><th>Name</th><th class="text-right">Requests</th><th class="text-right">Tokens</th></tr></thead>
          <tbody>
            <tr v-for="row in block.rows" :key="row.name"><td class="max-w-0 truncate font-mono text-xs">{{ row.name }}</td><td class="text-right tabular-nums">{{ fmt(row.requests) }}</td><td class="text-right tabular-nums">{{ compact(row.tokens) }}</td></tr>
            <tr v-if="!block.rows.length"><td colspan="3" class="muted">No requests yet.</td></tr>
          </tbody>
        </table>
      </section>
    </div>
  </template>
</template>
