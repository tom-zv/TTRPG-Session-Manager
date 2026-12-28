/**
 * npm run test:int [-- <vitest arguments>]: starts one disposable MySQL server per worker, builds
 * the server, runs the integration project and removes the servers again. Runs in different
 * worktrees share nothing. Within one checkout npm run test:int holds a lock on tests/integration,
 * because every run rebuilds server/dist.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { globSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { NO_DATABASE_PORT, parallelSuites, testDatabaseEnv, WORKER_PORTS } from './env.js';
import { startTestServers, type TestServers } from './testServers.js';
import { selectedFiles, workerCount } from './workerCount.js';

// Before the config is read, so server/.env never supplies a port.
Object.assign(process.env, testDatabaseEnv, { DB_PORT: NO_DATABASE_PORT });
const { loadSchema } = await import('./testDb.js');
const { dbConfig } = await import('../../src/config/server-config.js');

const root = fileURLToPath(new URL('../../../', import.meta.url));
const args = process.argv.slice(2);

const children = new Set<ChildProcess>();
async function exitCode(command: string, commandArgs: string[], env = process.env): Promise<number> {
  const child = spawn(command, commandArgs, { cwd: root, env, stdio: 'inherit' });
  children.add(child);
  const [code] = await once(child, 'exit') as [number | null];
  children.delete(child);
  return code ?? 1;
}

const abort = new AbortController();
const starting = startTestServers(({ owners, startingUi, availableMiB }) => {
  const files = selectedFiles(globSync('server/tests/integration/**/*.int.test.ts', { cwd: root }), args).length;
  const count = workerCount({ availableMiB, cpus: availableParallelism(), othersRunning: owners.length, startingUi, files, parallelSuites });
  console.log(`Integration tests: ${files} file(s) on ${count} worker(s), each with its own MySQL server`);
  return count;
}, abort.signal);

let stopping: Promise<void> | undefined;
const stopServers = () => stopping ??= starting.then((servers: TestServers) => servers.stop(), () => {});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    abort.abort();
    for (const child of children) child.kill(signal);
    void stopServers().finally(() => process.exit(1));
  });
}

try {
  const ready = starting.then(async ({ ports }) => {
    await Promise.all(ports.map(port => loadSchema({ ...dbConfig, port: Number(port) })));
    return ports;
  });
  const building = exitCode('npm', ['run', '--silent', 'build:server']);
  // Waited for even when the servers fail to start: this checkout's lock must outlive the build.
  const [build] = await Promise.all([building, ready.catch(() => {})]);
  const ports = await ready;
  process.exitCode = build || await exitCode('node_modules/.bin/vitest', ['run', '--project', 'server-int', ...args], {
    ...process.env, [WORKER_PORTS]: ports.join(','),
  });
} finally {
  await stopServers();
}
