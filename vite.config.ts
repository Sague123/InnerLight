import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vite';

// Окно приложения: собирается в dist/app/renderer и грузится из файла (без сервера).
export default defineConfig({
  root: path.join(import.meta.dirname, 'src/app/renderer'),
  base: './',
  plugins: [react()],
  build: {
    outDir: path.join(import.meta.dirname, 'dist/app/renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    chunkSizeWarningLimit: 2000,
    // два окна: редактор и скрытое окно экспорта
    rollupOptions: { input: { main: path.join(import.meta.dirname, 'src/app/renderer/index.html'), export: path.join(import.meta.dirname, 'src/app/renderer/export.html') } },
  },
  worker: { format: 'es' },
});
