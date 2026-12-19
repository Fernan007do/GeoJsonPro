import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  // Publicada en la raíz del sitio de Netlify.
  base: '/',
  plugins: [preact()],
  // MapLibre ocupa la mayor parte del paquete; para esta app está bien.
  build: { chunkSizeWarningLimit: 2500 },
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
