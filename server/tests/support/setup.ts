import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
// First: it points this worker at its own server before the config is read.
import './workerDatabase.js';
import { audioPool, corePool, dnd5ePool } from '../../src/db.js';
import { startHttpServer, stopHttpServer } from './http.js';
import { forgetLogins } from '../../src/api/auth/loginGuard.js';
import { closeSocketServers } from './socket.js';
import { resetData } from './testDb.js';

beforeAll(startHttpServer);
beforeEach(resetData);
// A reset database hands out the same user IDs again.
beforeEach(forgetLogins);
afterEach(closeSocketServers);
afterAll(async () => {
  await stopHttpServer();
  await Promise.all([audioPool.end(), corePool.end(), dnd5ePool.end()]);
});
