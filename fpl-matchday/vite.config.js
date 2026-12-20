import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: {
        matchday: fileURLToPath(new URL('./index.html', import.meta.url)),
        cards: fileURLToPath(new URL('./cards/index.html', import.meta.url)),
      },
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        configure(proxy) { proxy.on('proxyReq', request => request.removeHeader('Origin')); },
      },
    },
  },
});
