/** The shared test server on :3307: standalone UI seeding, `npm run db:diff` and `db:* --test`. */
export const testDatabaseEnv = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '3307',
  DB_USER: 'root',
  // Strictly for ephemeral local test containers; never used in other environments.
  DB_PASSWORD: 'ttrpg-test-only',
  NODE_ENV: 'test',
};

/**
 * A port nothing listens on, for a process whose server is not known yet. Not 0: mysql2 reads that
 * as unset and connects to 3306, the development database.
 */
export const NO_DATABASE_PORT = '1';

/** Set by runIntegration.ts: the port of each worker's own server, comma-separated. */
export const WORKER_PORTS = 'TEST_DB_WORKER_PORTS';

export const workerPorts = (): string[] => (process.env[WORKER_PORTS] ?? '').split(',').filter(Boolean);

/** Only the session's forked processes may use the port published by Docker. */
export function uiSessionPort(): string {
  const port = process.env.DB_PORT;
  if (!process.connected || !port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535
    || port === '3306' || port === testDatabaseEnv.DB_PORT) {
    throw new Error('Expected a dedicated database port from the UI session');
  }
  return port;
}
