import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Define path aliases here to match your tsconfig.json
      'src': path.resolve(import.meta.dirname, './src'),
      'shared': path.resolve(import.meta.dirname, '../shared')
    }
  },
  server: {
    host: true,
    port: 5173,
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/audio': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/images': {
        target: 'http://localhost:3000',
        changeOrigin: true
      },
      '/socket.io': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        ws: true
      }
      
    }
  },
  build: {
    outDir: 'dist',
  
    // rollupOptions: {
    //   input: {
    //     main: './src/app/main.tsx',
    //   },
    // },
  },
});
