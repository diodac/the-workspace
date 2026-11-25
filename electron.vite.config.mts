import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const resolve = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  main: { build: { rollupOptions: { input: { index: resolve('./src/electron/main.ts') } } } },
  preload: { build: { rollupOptions: { input: { index: resolve('./src/electron/preload.ts') } } } },
  renderer: {
    root: resolve('./src/client'),
    resolve: { alias: { '@': resolve('./src/client') } },
    plugins: [react(), tailwindcss()],
    build: { rollupOptions: { input: resolve('./src/client/index.html') } },
  },
});
