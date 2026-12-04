import { defineConfig } from 'vite';
import { resolve } from 'node:path';
// /api is proxied to the local bridge (npm run bridge) during `npm run dev`: /api/sign and /api/portal.
// Two entries: the admin app (index.html) and the holder portal (portal.html, no admin code or company data).
export default defineConfig({
  base: './',
  build: { outDir: 'dist', rollupOptions: { input: { main: resolve(__dirname, 'index.html'), portal: resolve(__dirname, 'portal.html') } } },
  server: { proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false }, '^/p/': { target: 'http://127.0.0.1:8787', changeOrigin: false } } },
});
