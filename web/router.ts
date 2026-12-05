// History routing without a router dependency: the paths are few and flat. They must match the SPA fallback
// in scripts/build-vercel.ts.
import { ref } from 'vue';

export const routes = ['/', '/keys', '/providers', '/models', '/logs', '/playground', '/docs', '/login'] as const;
export const path = ref(location.pathname);

export function navigate(to: string, replace = false) {
  if (to === path.value) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  path.value = to;
  window.scrollTo(0, 0);
}

window.addEventListener('popstate', () => { path.value = location.pathname; });
