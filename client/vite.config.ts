import { catalogIcons } from '../shared/domain/encounters/dnd5e/catalogIcons.js';
import { gameIconChunks } from './src/pages/Compendium/components/entities/art/gameIconChunks.js';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

export default defineConfig({
  plugins: [
    react(),
    gameIconChunks(catalogIcons),
    {
      name: 'precompress-client',
      apply: 'build',
      async writeBundle({ dir }, bundle) {
        if (!dir) return;
        await Promise.all(Object.keys(bundle).filter(name => /\.(js|css|html)$/.test(name)).map(async name => {
          const file = path.join(dir, name);
          const source = await readFile(file);
          const [br, gz] = await Promise.all([
            compressBrotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
            compressGzip(source),
          ]);
          await Promise.all([writeFile(file + '.br', br), writeFile(file + '.gz', gz)]);
        }));
      },
    },
  ],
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
