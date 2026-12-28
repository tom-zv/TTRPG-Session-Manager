/**
 * No test may write to the backup location in the developer's `server/.env`, or reach the Obsidian
 * named there, or have files moved another way than it expects, or start a real AI agent. An empty value counts as set, so dotenv leaves it alone,
 * and the app reads it as "not set up". Tests set their own.
 */
export const noVaultToolsEnv = {
  NOTES_BACKUP_DIR: '', NOTES_MOVE_WITH: '', NOTES_OBSIDIAN_CLI: '', NOTES_OBSIDIAN_VAULT: '', AI_CLAUDE_COMMAND: '',
  AI_ANTIGRAVITY_COMMAND: '', AI_CODEX_COMMAND: '',
  TTRPG_GALLERY_DIR: '', TTRPG_GALLERY_TIME_ZONE: 'UTC',
};

/** The shared test server on :3307: standalone UI seeding, `npm run db:diff` and `db:* --test`. */
export const testDatabaseEnv = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '3307',
  DB_USER: 'root',
  // Strictly for ephemeral local test containers; never used in other environments.
  DB_PASSWORD: 'ttrpg-test-only',
  NODE_ENV: 'test',
  // Links a test or a browser session hands out never lead to the developer's own address.
  APP_PUBLIC_URL: '',
  ...noVaultToolsEnv,
};

/**
 * A port nothing listens on, for a process whose server is not known yet. Not 0: mysql2 reads that
 * as unset and connects to 3306, the development database.
 */
export const NO_DATABASE_PORT = '1';

/** Leave CPU time for the other suite when two checks share the machine. */
export const parallelSuites = process.env.TEST_PARALLEL_SUITES === '1';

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
