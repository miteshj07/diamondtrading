import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The built page runs only its own files and can send nothing anywhere, so even
// a bad script or backup file could not leak the books. PGlite needs wasm.
// A page's meta policy does not reach its workers: see db.worker.ts.
const policy = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export default defineConfig({
  // Relative paths, so the built site works at any address, including
  // https://<user>.github.io/<repo>/ on GitHub Pages.
  base: './',
  plugins: [
    react(),
    {
      name: 'content-security-policy',
      apply: 'build',
      transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
    },
  ],
  // PGlite ships its own WebAssembly and data files; pre-bundling breaks them.
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  worker: { format: 'es' },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
