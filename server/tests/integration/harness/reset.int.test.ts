import mysql, { type RowDataPacket } from 'mysql2/promise';
import { beforeAll, expect, test } from 'vitest';
import { dbConfig } from 'src/config/server-config.js';
import { corePool, dnd5ePool } from 'src/db.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { rebuildSchema, resetData } from '../../support/testDb.js';

/** Every table's definition, next ID and rows. Creation times differ between two builds, so they are left out. */
async function contents(): Promise<Record<string, unknown>> {
  const connection = await mysql.createConnection(dbConfig);
  try {
    const [tables] = await connection.query<(RowDataPacket & { name: string })[]>(
      "SELECT CONCAT(TABLE_SCHEMA, '.', TABLE_NAME) AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ('core', 'dnd5e', 'audio') ORDER BY name",
    );
    const result: Record<string, unknown> = {};
    for (const { name } of tables) {
      const [[definition]] = await connection.query<RowDataPacket[]>(`SHOW CREATE TABLE ${name}`);
      const [rows] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${name} ORDER BY 1`);
      result[name] = { definition, rows: rows.map(row => ({ ...row, created_at: undefined })) };
    }
    return result;
  } finally {
    await connection.end();
  }
}

let rebuilt: Record<string, unknown>;
beforeAll(async () => {
  await rebuildSchema();
  rebuilt = await contents();
});

const changes: Record<string, () => Promise<unknown>> = {
  'accounts and a campaign': async () => {
    await createCampaign((await createGm()).user, { members: [(await createPlayer()).user] });
  },
  'a row added and deleted again, which still uses up an ID': async () => {
    await corePool.query("INSERT INTO core.tags (name) VALUES ('gone')");
    await corePool.query('DELETE FROM core.tags');
  },
  'an insert that was rolled back, which still uses up an ID': async () => {
    const connection = await corePool.getConnection();
    await connection.beginTransaction();
    await connection.query("INSERT INTO core.tags (name) VALUES ('never')");
    await connection.rollback();
    connection.release();
  },
  'rows added beside the seeds': async () => {
    await corePool.query("INSERT INTO core.systems (name) VALUES ('other')");
    await corePool.query("INSERT INTO audio.folders (name, parent_id) VALUES ('table music', 2)");
    await dnd5ePool.query("INSERT INTO dnd5e.sources (code, name, kind) VALUES ('table', 'Our table', 'homebrew')");
  },
  'an official source a test registered': () =>
    dnd5ePool.query("INSERT INTO dnd5e.sources (code, name, kind) VALUES ('NEWBOOK', 'New book', 'official')"),
  'an added source and an edited official source together': async () => {
    await dnd5ePool.query("INSERT INTO dnd5e.sources (code, name, kind) VALUES ('NEWBOOK', 'New book', 'official')");
    await dnd5ePool.query("UPDATE dnd5e.sources SET name = 'Edited' WHERE code = 'PHB'");
  },
  'an edited seed row': () => dnd5ePool.query("UPDATE dnd5e.sources SET name = 'Edited' WHERE code = 'homebrew'"),
  'a deleted seed row': () => corePool.query("DELETE FROM core.systems WHERE name = 'dnd5e'"),
};

test.each(Object.entries(changes))('a reset leaves what a full rebuild leaves, after %s', async (_name, change) => {
  await change();
  expect(await contents()).not.toEqual(rebuilt);
  await resetData();
  expect(await contents()).toEqual(rebuilt);
});
