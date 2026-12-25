import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { dbConfig } from 'src/config/server-config.js';
import { corePool } from 'src/db.js';
import { backup } from 'src/scripts/db/manualBackup.js';

test('a manual backup restores its rows into a different database selected at load time', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'manual-backup-'));
  const connection = await corePool.getConnection();
  try {
    await connection.query('CREATE DATABASE manual_source');
    await connection.query('CREATE TABLE manual_source.heroes (id INT PRIMARY KEY, name VARCHAR(80))');
    await connection.query("INSERT INTO manual_source.heroes VALUES (1, 'Lin'), (2, 'Ünther 🜂')");
    const [before] = await connection.query('SELECT * FROM manual_source.heroes ORDER BY id');

    const [file] = await backup(connection, dbConfig, ['manual_source'], directory);
    await connection.query('CREATE DATABASE manual_target');
    execFileSync('mysql', [
      '--protocol=tcp', `--host=${dbConfig.host}`, `--port=${dbConfig.port}`, `--user=${dbConfig.user}`, 'manual_target',
    ], { env: { ...process.env, MYSQL_PWD: dbConfig.password }, input: await readFile(file) });

    const [after] = await connection.query('SELECT * FROM manual_target.heroes ORDER BY id');
    expect(after).toEqual(before);
  } finally {
    connection.release();
    await Promise.all([
      corePool.query('DROP DATABASE IF EXISTS manual_source'),
      corePool.query('DROP DATABASE IF EXISTS manual_target'),
      rm(directory, { recursive: true, force: true }),
    ]);
  }
});
