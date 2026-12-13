import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: proxy API + websocket to the Pi through an SSH tunnel on localhost:8443
// (ssh -L 8443:192.168.10.10:443 pisomkar@192.168.100.53). The server's certificate is
// self-signed for 192.168.10.10, hence secure: false for the dev proxy only.
const target = process.env.API_TARGET ?? 'https://127.0.0.1:8443';

export default defineConfig({
  plugins: [react()],
  base: '/',
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target, secure: false, changeOrigin: true },
      '/ws': { target, secure: false, ws: true, changeOrigin: true },
    },
  },
});
