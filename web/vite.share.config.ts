import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The page behind a share link. Links have an address of their own, so all of its files are relative. */
export default defineConfig({
  root: fromHere('./share'),
  base: './',
  publicDir: false,
  plugins: [react()],
  build: {
    outDir: fromHere('./dist-share'),
    emptyOutDir: true,
    // The page may only load its fonts from files.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
