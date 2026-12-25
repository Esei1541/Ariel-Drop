import { cpSync, createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function resolveFromConfig(relativePath: string): string {
  return decodeURIComponent(new URL(relativePath, import.meta.url).pathname).replace(/\/$/, '');
}

const PDFJS_DIR = fileURLToPath(new URL('./node_modules/pdfjs-dist', import.meta.url));
const PDFJS_ASSETS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const PDFJS_BASE = '/assets/pdfjs/';

/** Serves the files that pdf.js loads by name, for fonts and pictures a PDF does not hold itself. */
function pdfjsAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'pdfjs-assets',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use(PDFJS_BASE, (request, response, next) => {
        const [folder, name] = (request.url ?? '').split('?', 1)[0]!.slice(1).split('/');
        const file = path.join(PDFJS_DIR, folder ?? '', path.basename(name ?? ''));
        if (!PDFJS_ASSETS.includes(folder ?? '') || !name || !existsSync(file)) return next();
        createReadStream(file).pipe(response);
      });
    },
    writeBundle() {
      for (const folder of PDFJS_ASSETS) {
        cpSync(path.join(PDFJS_DIR, folder), path.join(outDir, PDFJS_BASE, folder), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), pdfjsAssets()],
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
