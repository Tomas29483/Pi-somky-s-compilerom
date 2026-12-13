import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: proxy the API to the teacher side of the Pi, on its internet-side (Wi-Fi) address.
// The certificate is self-signed, hence secure: false for the dev proxy only.
const target = process.env.API_TARGET ?? 'https://192.168.100.53';

export default defineConfig({
  plugins: [react()],
  base: '/',
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target, secure: false, changeOrigin: true },
    },
  },
});
