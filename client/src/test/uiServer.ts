import { resolve } from 'node:path';
import { createServer } from 'vite';
import config from '../../vite.config.js';

export async function startUiServer(host: string, target: string, cacheDir: string): Promise<string> {
  // Keep the browser's Host header for the API's same-origin check, including on POST.
  for (const proxy of Object.values(config.server!.proxy!)) {
    if (typeof proxy === 'string') throw new Error('Expected a configurable proxy');
    Object.assign(proxy, { target, changeOrigin: false });
  }
  const ui = await createServer({
    ...config, root: resolve(import.meta.dirname, '../..'), configFile: false, cacheDir,
    server: { ...config.server, host, port: 0, strictPort: true },
  });
  await ui.listen();
  return ui.resolvedUrls!.local[0];
}
