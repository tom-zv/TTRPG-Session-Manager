import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import express from 'express';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { compressJson } from 'src/middleware/compressJson.js';
import { createCompendium } from '../../support/compendium.js';

const long = { rows: Array.from({ length: 2000 }, (_, id) => ({ id, name: `Dämmerung ${id}` })) };
const app = express();
app.use(compressJson);
app.get('/long', (_req, res) => { res.json(long); });
app.get('/short', (_req, res) => { res.json({ id: 1 }); });
app.get('/refused', (_req, res) => { res.status(409).json(long); });
const server = createServer(app);

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
afterAll(async () => { await server[Symbol.asyncDispose](); });

/** The bytes as sent: supertest would undo the compression. */
async function get(path: string, headers: Record<string, string> = {}, method = 'GET') {
  const { port } = server.address() as { port: number };
  const sent = request({ port, host: '127.0.0.1', path, headers, method }).end();
  const [response] = await once(sent, 'response') as [IncomingMessage];
  return { status: response.statusCode, headers: response.headers, body: await buffer(response) };
}

test.each([
  ['gzip, deflate, br', 'br', brotliDecompressSync],
  ['gzip, deflate', 'gzip', gunzipSync],
] as const)('a long answer to a browser that accepts "%s" is sent as %s', async (accepts, encoding, open) => {
  const { headers, body } = await get('/long', { 'accept-encoding': accepts });
  expect(headers['content-encoding']).toBe(encoding);
  expect(headers['content-type']).toBe('application/json; charset=utf-8');
  expect(headers.vary).toContain('Accept-Encoding');
  expect(Number(headers['content-length'])).toBe(body.length);
  expect(body.length).toBeLessThan(JSON.stringify(long).length / 4);
  expect(JSON.parse(open(body).toString())).toEqual(long);
});

test('a client that accepts no compression, or refuses it, reads plain JSON', async () => {
  for (const accepts of [undefined, { 'accept-encoding': 'br;q=0, gzip;q=0' }]) {
    const { headers, body } = await get('/long', accepts);
    expect(headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(body.toString())).toEqual(long);
  }
});

test('a short answer is sent as it is', async () => {
  const { headers, body } = await get('/short', { 'accept-encoding': 'gzip, br' });
  expect(headers['content-encoding']).toBeUndefined();
  expect(body.toString()).toBe('{"id":1}');
});

test('a long answer keeps its status', async () => {
  const { status, body } = await get('/refused', { 'accept-encoding': 'gzip' });
  expect(status).toBe(409);
  expect(JSON.parse(gunzipSync(body).toString())).toEqual(long);
});

test('an answer the browser already holds is not sent again', async () => {
  const first = await get('/long', { 'accept-encoding': 'gzip' });
  const again = await get('/long', { 'accept-encoding': 'gzip', 'if-none-match': first.headers.etag! });
  expect(again.status).toBe(304);
  expect(again.body).toHaveLength(0);
});

test('asking for the headers alone names the compressed length and sends no body', async () => {
  const accepts = { 'accept-encoding': 'gzip' };
  const head = await get('/long', accepts, 'HEAD');
  expect(head.body).toHaveLength(0);
  expect(head.headers['content-encoding']).toBe('gzip');
  expect(head.headers['content-length']).toBe((await get('/long', accepts)).headers['content-length']);
});

test('the app compresses a long API answer', async () => {
  const { send, createOption } = await createCompendium();
  const description = 'Long rules. '.repeat(1000).trim();
  const { id } = await createOption('Tome', { description });
  const answer = await send('get', `/pc-options/${id}`).set('Accept-Encoding', 'gzip').expect(200);
  expect(answer.headers['content-encoding']).toBe('gzip');
  expect(answer.body).toMatchObject({ id });
  expect(JSON.stringify(answer.body)).toContain(description);
});
