import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

// The SPA lives in web/ and builds to dist/, which server/app.ts serves locally and the Vercel build copies
// to static output. `npm run dev` proxies the API to a local `npm start` on PORT (default 8787).
const api = `http://127.0.0.1:${process.env.PORT ?? 8787}`;
export default defineConfig({
  root: 'web',
  plugins: [vue(), tailwindcss()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: { proxy: { '/api': api, '/v1': api, '/healthz': api } },
});
