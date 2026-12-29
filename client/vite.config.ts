import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The UI runs only inside the Tauri app (`npx tauri dev` uses this dev server); all
// networking goes through Rust (pinned TLS), so there is no API proxy for a plain browser.
export default defineConfig({
  plugins: [react()],
  resolve: {
    // Monaco's internal modules (incl. CSS) are not all in its package exports
    alias: { 'monaco-vs': fileURLToPath(new URL('../node_modules/monaco-editor/esm/vs', import.meta.url)) },
  },
  // pre-bundling would break Monaco's ?worker import and its CSS side-effect imports
  optimizeDeps: { exclude: ['monaco-vs', 'monaco-editor'] },
  clearScreen: false,
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 6000 },
  server: {
    port: 5174,
    strictPort: true,
  },
});
