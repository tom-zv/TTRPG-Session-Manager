import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { NO_DATABASE_PORT, noVaultToolsEnv, parallelSuites, testDatabaseEnv, workerPorts } from './server/tests/support/env.js';
import react from './client/node_modules/@vitejs/plugin-react/dist/index.js';

const fromRoot = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const shared = fromRoot('./shared');

export default defineConfig({
  test: {
    // Flag expensive cases in the reporter independently of the deadline for a stuck test.
    slowTestThreshold: 2_000,
    // Concurrent jsdom workers can exhaust memory on high-core-count machines. More workers than
    // CPUs (CI has 4) finish no sooner, but slow each test down until it reaches its time limit.
    maxWorkers: Math.min(parallelSuites ? 7 : 8, availableParallelism()),
    // Reuse Node's compiled dependencies across isolated workers. Vitest disables this for V8 coverage.
    env: { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? fromRoot('./.cache/vitest-node') },
    coverage: {
      provider: 'v8',
    },
    projects: [
      {
        resolve: { alias: { shared } },
        test: {
          name: 'shared',
          testTimeout: 10_000,
          include: ['shared/**/*.test.ts'],
          exclude: ['**/node_modules/**'],
          environment: 'node',
        },
      },
      {
        resolve: { alias: { src: fromRoot('./server/src'), shared } },
        test: {
          name: 'server',
          testTimeout: 10_000,
          env: noVaultToolsEnv,
          // The encounter properties are CPU-bound. Give them their own worker limit when
          // another check is running. Vitest requires one worker limit per sequence group.
          ...(parallelSuites ? { maxWorkers: Math.min(4, availableParallelism()), sequence: { groupOrder: 1 } } : {}),
          // server/tests/unit is legacy: those files move next to their code during their areas.
          include: ['server/src/**/*.test.ts', 'server/tests/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        resolve: { alias: { src: fromRoot('./server/src'), shared } },
        test: {
          name: 'server-int',
          testTimeout: 15_000,
          // Each worker replaces the port with its own server's (support/workerDatabase.ts).
          env: { ...testDatabaseEnv, DB_PORT: NO_DATABASE_PORT },
          globalSetup: ['server/tests/support/globalSetup.ts'],
          setupFiles: ['server/tests/support/setup.ts'],
          include: ['server/tests/integration/**/*.int.test.ts'],
          environment: 'node',
          // One worker per server that npm run test:int started.
          maxWorkers: Math.max(1, workerPorts().length),
          sequence: { groupOrder: 2 },
        },
      },
      {
        plugins: [react()],
        resolve: { alias: { src: fromRoot('./client/src'), shared } },
        test: {
          name: 'client',
          testTimeout: 10_000,
          include: ['client/src/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['client/src/test/setup.ts'],
          // Node 25 ships a global localStorage that shadows jsdom's and is unusable without a file.
          execArgv: ['--no-experimental-webstorage'],
          css: { modules: { classNameStrategy: 'non-scoped' } },
        },
      },
    ],
  },
});
