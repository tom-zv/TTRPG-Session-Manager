import { once } from 'node:events';
import { Agent, createServer, type RequestListener } from 'node:http';
import supertest, { type Test } from 'supertest';
import { createApp } from '../../src/app.js';

// One listening server and reused connections for a whole test file. Left alone, supertest opens a
// server and a connection per request. Each closed one holds its port for a minute, and WSL's
// mirrored networking has only about 4,000 to give, so parallel files would run out.
// Keeping them open also protects refusals of large uploads. The server answers those without reading
// the body, and on a connection it is about to close the reset can reach the client before the answer
// (EPIPE or ECONNRESET). On a kept one Node reads and discards the rest.
let app: RequestListener | undefined;
const server = createServer((req, res) => app!(req, res));
// The default closes an idle connection after 5 s, possibly just as a request reuses it.
server.keepAliveTimeout = 0;
const connections = new Agent({ keepAlive: true });

export async function startHttpServer(): Promise<void> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}

export async function stopHttpServer(): Promise<void> {
  connections.destroy();
  server.closeAllConnections();
  await server[Symbol.asyncDispose]();
}

/**
 * Requests to a new app. Every agent in the file reaches the newest one, which changes nothing for
 * the older agents: an app keeps no state of its own, it only reads the config when it is created.
 */
export const createHttpAgent = () => {
  app = createApp();
  return supertest.agent(server).use((request: Test) => { request.agent(connections); });
};

export const asToken = (request: Test, token: string): Test =>
  request.set('Authorization', `Bearer ${token}`);
