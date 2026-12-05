// Writes a Vercel Build Output API (v3) bundle after `vite build`: the dashboard as static files, and the
// gateway as one streaming Node.js function bundled with its dependencies.
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'vite';
import { csp } from '../server/app.ts';

const output = '.vercel/output';
const fn = `${output}/functions/api.func`;
await rm(output, { recursive: true, force: true });
await cp('dist', `${output}/static`, { recursive: true });

await build({
  configFile: false,
  logLevel: 'warn',
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'server/vercel.ts',
    outDir: fn,
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rolldownOptions: {
      external: ['pg-native'],
      output: { format: 'es', entryFileNames: 'index.mjs', codeSplitting: false },
    },
  },
});

const runtime = `nodejs${process.versions.node.split('.')[0]}.x`;
await writeFile(`${fn}/.vc-config.json`, JSON.stringify({
  runtime, handler: 'index.mjs', maxDuration: 300, launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true,
}, null, 2));
await writeFile(`${fn}/package.json`, JSON.stringify({ type: 'module' }));

const security = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=63072000',
};
await mkdir(output, { recursive: true });
await writeFile(`${output}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '/(.*)', headers: security, continue: true },
    { src: '^/assets/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/(v1(?:/.*)?|api/.*|healthz)$', dest: '/api?__path=$1' },
    { handle: 'filesystem' },
    { src: '^/(?:login|keys|providers|models|logs|playground|docs)?$', headers: { 'Cache-Control': 'no-store', 'Content-Security-Policy': csp }, dest: '/index.html' },
  ],
}, null, 2));
console.log(`Vercel output written to ${output} (${runtime})`);
