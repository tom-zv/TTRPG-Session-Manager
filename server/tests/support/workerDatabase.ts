import { workerPorts } from './env.js';

// Imported before anything that reads the database config. Each Vitest worker slot has its own
// server, so files running side by side never see each other's rows. The pool ID is 1 to maxWorkers.
const port = workerPorts()[Number(process.env.VITEST_POOL_ID) - 1];
if (!port) throw new Error('No test database for this worker. Run integration tests with npm run test:int.');
process.env.DB_PORT = port;
