<script setup lang="ts">
import { computed, onMounted, watch, type Component } from 'vue';
import { api, signedIn } from './api.ts';
import { navigate, path } from './router.ts';
import Login from './views/Login.vue';
import Overview from './views/Overview.vue';
import Keys from './views/Keys.vue';
import Providers from './views/Providers.vue';
import Models from './views/Models.vue';
import Logs from './views/Logs.vue';
import Playground from './views/Playground.vue';
import Docs from './views/Docs.vue';

const nav: { to: string; label: string; view: Component }[] = [
  { to: '/', label: 'Overview', view: Overview },
  { to: '/keys', label: 'API keys', view: Keys },
  { to: '/providers', label: 'Providers', view: Providers },
  { to: '/models', label: 'Models', view: Models },
  { to: '/logs', label: 'Request log', view: Logs },
  { to: '/playground', label: 'Playground', view: Playground },
  { to: '/docs', label: 'Docs', view: Docs },
];
// Docs hold no secrets and are readable without signing in, for developers who only have a key.
const isPublic = computed(() => path.value === '/docs');
const current = computed(() => nav.find((item) => item.to === path.value));

onMounted(async () => {
  const session = await api<{ signedIn: boolean }>('/session').catch(() => ({ signedIn: false }));
  signedIn.value = session.signedIn;
});

watch([signedIn, path], ([value]) => {
  if (value === false && !isPublic.value && path.value !== '/login') navigate('/login', true);
  if (value === true && path.value === '/login') navigate('/', true);
  if (value !== null && !current.value && path.value !== '/login') navigate('/', true);
  document.title = current.value ? `${current.value.label} · AI Gateway` : 'AI Gateway';
}, { immediate: true });

async function signOut() {
  await api('/logout', { method: 'POST' }).catch(() => {});
  signedIn.value = false;
}

function go(event: MouseEvent, to: string) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  navigate(to);
}
</script>

<template>
  <Login v-if="path === '/login'" />
  <div v-else-if="signedIn !== null" class="min-h-dvh md:grid md:grid-cols-[13rem_1fr]">
    <aside class="border-b border-zinc-200 bg-white md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0 dark:border-zinc-800 dark:bg-zinc-900">
      <div class="flex h-14 items-center gap-2 px-4">
        <img src="/favicon.svg" alt="" class="size-6" />
        <span class="font-semibold tracking-tight">AI Gateway</span>
      </div>
      <nav aria-label="Main" class="flex gap-0.5 overflow-x-auto px-2 pb-2 md:flex-col md:pb-0">
        <template v-for="item in nav" :key="item.to">
          <a v-if="signedIn || item.to === '/docs'" :href="item.to" @click="go($event, item.to)"
             :aria-current="path === item.to ? 'page' : undefined"
             class="rounded-md px-3 py-1.5 whitespace-nowrap text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 aria-[current=page]:bg-zinc-100 aria-[current=page]:font-medium aria-[current=page]:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 dark:aria-[current=page]:bg-zinc-800 dark:aria-[current=page]:text-zinc-100">
            {{ item.label }}
          </a>
        </template>
      </nav>
      <div class="hidden px-4 py-4 md:absolute md:bottom-0 md:block">
        <button v-if="signedIn" class="text-xs muted hover:underline" @click="signOut">Sign out</button>
        <a v-else href="/login" class="text-xs muted hover:underline" @click="go($event, '/login')">Admin sign in</a>
      </div>
    </aside>
    <main class="mx-auto w-full max-w-6xl px-4 py-6 md:px-8">
      <component :is="current.view" v-if="current && (signedIn || isPublic)" :key="current.to" />
    </main>
  </div>
</template>
