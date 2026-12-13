import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// In Tauri all networking goes through Rust (pinned TLS). Running the UI in a plain browser
// (npm run dev, http://localhost:5174) uses fetch/WebSocket through this proxy instead,
// e.g. to the Pi via: ssh -L 8443:192.168.10.10:443 pisomkar@192.168.100.53
const target = process.env.API_TARGET ?? 'https://127.0.0.1:8443';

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
    proxy: {
      '/api': { target, secure: false, changeOrigin: true },
      '/ws': { target, secure: false, ws: true, changeOrigin: true },
    },
  },
});
