import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig(() => ({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  assetsInclude: ['**/*.glb', '**/*.gltf'],
  optimizeDeps: {
    entries: ['index.html'],
    include: ['react', 'react-dom', 'zustand', 'three', '@react-three/fiber', '@react-three/drei'],
    exclude: ['lucide-react'],
  },
  clearScreen: false,
  build: {
    sourcemap: false,
    minify: 'esbuild',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three') || id.includes('node_modules/@react-three')) {
            return 'three-engine';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'ui-icons';
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/zustand')) {
            return 'react-vendor';
          }
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: {
      ignored: [
        '**/dist/**',
        '**/dist-electron/**',
        '**/public/characters/**',
        '**/backend/**',
        '**/release/**',
        '**/.git/**',
        '**/.test-*/**',
      ],
    },
  },
}));
