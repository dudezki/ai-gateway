<script setup lang="ts">
import { ref } from 'vue';
import { api, errorText, signedIn } from '../api.ts';

const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit() {
  busy.value = true; error.value = '';
  try {
    await api('/login', { method: 'POST', body: { password: password.value } });
    password.value = '';
    signedIn.value = true;
  } catch (cause) {
    error.value = errorText(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="grid min-h-dvh place-items-center px-4">
    <form class="card w-full max-w-sm p-6" @submit.prevent="submit">
      <div class="mb-5 flex items-center gap-2">
        <img src="/favicon.svg" alt="" class="size-7" />
        <h1 class="text-base font-semibold">AI Gateway admin</h1>
      </div>
      <label class="label" for="password">Admin password</label>
      <input id="password" v-model="password" type="password" class="input" autocomplete="current-password" required autofocus />
      <p v-if="error" class="mt-2 text-xs text-red-600 dark:text-red-400" role="alert">{{ error }}</p>
      <button class="btn btn-primary mt-4 w-full" :disabled="busy || !password">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
      <p class="mt-4 text-center text-xs muted"><a href="/docs" class="hover:underline">API documentation</a></p>
    </form>
  </main>
</template>
