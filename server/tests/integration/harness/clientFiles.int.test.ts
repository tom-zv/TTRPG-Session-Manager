import express from 'express';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import supertest from 'supertest';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { clientFiles } from '../../../src/app.js';

const root = await mkdtemp(path.join(tmpdir(), 'client-files-'));
const http = supertest(express().use(clientFiles(root)));
const script = '/assets/Notes-AB_12-xz.js';

beforeAll(async () => {
  await mkdir(path.join(root, 'assets'));
  for (const [file, body] of [['index.html', '<html>app</html>'], [script, 'start()']]) {
    await writeFile(path.join(root, file), body);
    await writeFile(path.join(root, file + '.gz'), gzipSync(body));
    await writeFile(path.join(root, file + '.br'), brotliCompressSync(body));
  }
  await writeFile(path.join(root, 'assets/base.css'), 'body {}');
});
afterAll(async () => { await rm(root, { recursive: true }); });

test('hashed chunks vary by accepted encoding and keep their script type and immutable cache policy', async () => {
  await http.get(script).set('Accept-Encoding', 'gzip, deflate, br, zstd').expect(200)
    .expect('Content-Encoding', 'br');
  await http.get(script).set('Accept-Encoding', 'gzip, br;q=0.5').expect(200)
    .expect('Content-Encoding', 'gzip');
  await http.get(script).set('Accept-Encoding', 'gzip, br;q=0').expect(200, 'start()')
    .expect('Content-Encoding', 'gzip').expect('Content-Type', /javascript/)
    .expect('Cache-Control', /max-age=31536000, immutable/).expect('Vary', /Accept-Encoding/);
  const raw = await http.get(script).set('Accept-Encoding', 'identity').expect(200, 'start()');
  expect(raw.headers['content-encoding']).toBeUndefined();
  const css = await http.get('/assets/base.css').set('Accept-Encoding', 'br, gzip').expect(200, 'body {}');
  expect(css.headers['content-encoding']).toBeUndefined();
  expect(css.headers['cache-control']).not.toContain('immutable');
});

test('deep links and the entry document use the same revalidated, compressed HTML', async () => {
  const entry = await http.get('/index.html').set('Accept-Encoding', 'br').expect(200)
    .expect('Content-Encoding', 'br').expect('Content-Type', /html/).expect('Cache-Control', 'no-cache');
  expect(entry.headers.etag).toBeTruthy();
  await http.get('/gallery').set('Accept-Encoding', 'identity').expect(200, '<html>app</html>');
  await http.get('/encounter-manager/1/2').set('Accept-Encoding', 'br')
    .set('If-None-Match', entry.headers.etag).expect(304).expect('Cache-Control', 'no-cache');
  await http.get('/').set('Accept-Encoding', 'gzip').expect(200, '<html>app</html>').expect('Content-Encoding', 'gzip');
});

test('an obsolete chunk returns 404 instead of the app document', async () => {
  const missing = await http.get('/assets/Notes-old.js').set('Accept-Encoding', 'br, gzip').expect(404);
  expect(missing.headers['content-type']).not.toMatch(/html/);
});
