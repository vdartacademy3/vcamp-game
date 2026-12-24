import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  assetsInclude: ['**/*.glb', '**/*.gltf'],
  optimizeDeps: {
    entries: ['index.html'],
    include: ['react', 'react-dom', 'zustand', 'lucide-react'],
  },
  server: {
    port: 3000,
    watch: {
      ignored: [
        '**/dist/**',
        '**/dist-electron/**',
        '**/node_modules/**',
        '**/.git/**',
        '**/backend/**',
        '**/release/**',
        '**/.test-*/**',
        '**/desktop/public/characters/**',
      ],
    },
  },
  build: {
    sourcemap: false,
    minify: 'esbuild',
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/zustand')) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'ui-icons';
          }
        },
      },
    },
  },
});
