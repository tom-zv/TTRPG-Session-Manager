import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { uiSessionPort } from './env.js';

// Let the owner clean up immediately even with open WebSockets or a busy Vite optimizer.
process.on('disconnect', () => process.exit());
process.on('SIGTERM', () => process.exit());
const port = uiSessionPort();
const tmp = resolve(process.env.TTRPG_PUBLIC_DIR!, '..');
const host = '127.0.0.1';
// Home reads the backup directory even though a UI session never runs automatic backups.
const { serverConfig } = await import('../../src/config/server-config.js');
serverConfig.automaticBackupDir = tmp + '/auto';
const { createServer } = await import('../../src/app.js');
const { httpServer } = createServer();
httpServer.listen(0, host);
await once(httpServer, 'listening');
const address = httpServer.address();
if (!address || typeof address === 'string') throw new Error('Missing API port');
const target = `http://${host}:${address.port}`;
const { startUiServer } = await import('../../../client/src/test/uiServer.js');
const origin = await startUiServer(host, target, tmp + '/vite');
writeFileSync(tmp + '/ready', origin);
console.log(`UI ready ${origin} · API ${target} · MySQL :${port} · files ${tmp} · Ctrl-C or kill ${process.ppid}`);
