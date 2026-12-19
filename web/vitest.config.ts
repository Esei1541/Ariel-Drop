import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

function resolveFromConfig(relativePath: string): string {
  return decodeURIComponent(new URL(relativePath, import.meta.url).pathname).replace(/\/$/, '');
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': resolveFromConfig('./src'),
      '@assets': resolveFromConfig('../assets'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
