import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the built site works at any address, including
  // https://<user>.github.io/<repo>/ on GitHub Pages.
  base: './',
  plugins: [react()],
  // PGlite ships its own WebAssembly and data files; pre-bundling breaks them.
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
