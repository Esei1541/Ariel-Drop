import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

function resolveFromConfig(relativePath: string): string {
  return decodeURIComponent(new URL(relativePath, import.meta.url).pathname).replace(/\/$/, '');
}

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolveFromConfig('./src'),
      '@assets': resolveFromConfig('../assets'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    fs: {
      allow: [resolveFromConfig('..')],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8780',
        changeOrigin: false,
      },
      '/healthz': {
        target: 'http://127.0.0.1:8780',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
