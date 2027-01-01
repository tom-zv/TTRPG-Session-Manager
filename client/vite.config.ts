import { catalogIcons } from '../shared/domain/encounters/dnd5e/catalogIcons.js';
import { gameIconChunks } from './src/pages/Compendium/components/entities/art/gameIconChunks.js';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { defineConfig, type HttpProxy } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

/**
 * Every request reaches the API from this machine, so the API believes what its headers say about the
 * caller. A caller on another machine is named here and cannot claim to be somebody Tailscale let in.
 * One on this machine (a browser, or Tailscale itself) passes unchanged.
 */
function nameOutsideCallers(proxy: HttpProxy.ProxyServer) {
  const name = (proxied: ClientRequest, { headers, socket: { remoteAddress = 'unknown' } }: IncomingMessage) => {
    if (/^(::1|(::ffff:)?127\..*)$/.test(remoteAddress)) return;
    const before = headers['x-forwarded-for'];
    proxied.setHeader('X-Forwarded-For', before ? `${String(before)}, ${remoteAddress}` : remoteAddress);
    for (const header of Object.keys(headers)) if (header.startsWith('tailscale-')) proxied.removeHeader(header);
  };
  proxy.on('proxyReq', name);
  proxy.on('proxyReqWs', name);
}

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
    host: process.env.TTRPG_DEV_HOST || true,
    strictPort: !!process.env.TTRPG_DEV_HOST,
    port: 5173,
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        configure: nameOutsideCallers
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
        ws: true,
        configure: nameOutsideCallers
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
