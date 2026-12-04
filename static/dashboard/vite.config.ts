import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Forge serves Custom UI from a sub-path, so assets must use relative URLs.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
});
