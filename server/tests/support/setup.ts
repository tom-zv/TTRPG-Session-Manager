import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
// First: it points this worker at its own server before the config is read.
import './workerDatabase.js';
import { audioPool, corePool, dnd5ePool } from '../../src/db.js';
import { startHttpServer, stopHttpServer } from './http.js';
import { closeSocketServers } from './socket.js';
import { resetData } from './testDb.js';

beforeAll(startHttpServer);
beforeEach(resetData);
afterEach(closeSocketServers);
afterAll(async () => {
  await stopHttpServer();
  await Promise.all([audioPool.end(), corePool.end(), dnd5ePool.end()]);
});
