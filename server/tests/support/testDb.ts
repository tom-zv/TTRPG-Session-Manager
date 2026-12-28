import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { dbConfig, type DatabaseConfig } from '../../src/config/server-config.js';
import {
  applyCreateScripts, createScriptsHash, dropSchemas, readTestSchemaHash, SCHEMAS, TEST_SCHEMA_STATE,
} from '../../src/scripts/db/createScripts.js';

function assertTestPort(config: DatabaseConfig): void {
  const port = config.port ?? 3306;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 3306) {
    throw new Error('Test database must use an explicit port other than 3306');
  }
}

async function assertMarker(connection: Connection): Promise<void> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'ttrpg_test_marker'",
  );
  if (rows.length !== 1) {
    throw new Error('Refusing to use a database without ttrpg_test_marker');
  }
}

export async function assertTestDatabase(config: DatabaseConfig = dbConfig): Promise<void> {
  assertTestPort(config);
  const connection = await mysql.createConnection(config);
  try {
    await assertMarker(connection);
  } finally {
    await connection.end();
  }
}

/** What the create scripts leave behind, recorded by the build so a reset can compare with it. */
interface BuiltState {
  tables: string[];
  /** Imports register additional sources, including official books. */
  sourceCodes: string[];
  /** The tables the scripts put rows in. Every other table is built empty. */
  seeds: Record<string, { checksum: number; autoIncrement: number }>;
}

/** The next AUTO_INCREMENT value of every table, read live. 0 or 1 when none was ever used. */
async function readAutoIncrements(connection: Connection): Promise<Map<string, number>> {
  const [rows] = await connection.query<(RowDataPacket & { name: string; next: number })[]>(
    "SELECT REPLACE(NAME, '/', '.') AS name, AUTOINC AS next FROM information_schema.INNODB_TABLESTATS",
  );
  return new Map(rows.map(row => [row.name, row.next]));
}

async function readChecksums(connection: Connection, tables: readonly string[]): Promise<Map<string, number>> {
  const [rows] = await connection.query<(RowDataPacket & { Table: string; Checksum: number })[]>(
    `CHECKSUM TABLE ${tables.join(', ')}`,
  );
  return new Map(rows.map(row => [row.Table, row.Checksum]));
}

async function readFilledTables(connection: Connection, tables: readonly string[]): Promise<Set<string>> {
  const [rows] = await connection.query<(RowDataPacket & { name: string })[]>(
    tables.map(table => `SELECT '${table}' AS name FROM DUAL WHERE EXISTS (SELECT 1 FROM ${table})`).join(' UNION ALL '),
  );
  return new Set(rows.map(row => row.name));
}

async function readBuiltState(connection: Connection): Promise<BuiltState> {
  const [rows] = await connection.query<(RowDataPacket & { name: string })[]>(
    "SELECT CONCAT(TABLE_SCHEMA, '.', TABLE_NAME) AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA IN (?) AND TABLE_TYPE = 'BASE TABLE' ORDER BY name",
    [SCHEMAS],
  );
  const tables = rows.map(row => row.name);
  const filled = [...await readFilledTables(connection, tables)];
  const checksums = await readChecksums(connection, filled);
  const autoIncrements = await readAutoIncrements(connection);
  const [sources] = await connection.query<(RowDataPacket & { code: string })[]>('SELECT code FROM dnd5e.sources');
  return {
    tables,
    sourceCodes: sources.map(source => source.code),
    seeds: Object.fromEntries(filled.map(table => [
      table, { checksum: checksums.get(table)!, autoIncrement: autoIncrements.get(table) ?? 0 },
    ])),
  };
}

/** The state the build recorded, or undefined for a server that an older checkout built. */
async function readRecordedState(connection: Connection): Promise<BuiltState | undefined> {
  const [rows] = await connection.query<(RowDataPacket & { built_state?: BuiltState })[]>(
    `SELECT * FROM ${TEST_SCHEMA_STATE} WHERE id = 1`,
  );
  const built = rows[0]?.built_state;
  return built?.sourceCodes ? built : undefined;
}

/**
 * Builds core, dnd5e and audio from the create scripts. The marker records the hash of the scripts
 * the build came from; when they have changed since, the three schemas are dropped and rebuilt, so
 * an edited create script never leaves a stale test schema. It also records the rows and next IDs
 * of the build, which is what resetData() restores.
 */
export async function loadSchema(config: DatabaseConfig = dbConfig): Promise<void> {
  // Must refuse the development port before connecting.
  assertTestPort(config);
  const connection = await mysql.createConnection({ ...config, multipleStatements: true });
  try {
    await connection.query('CREATE DATABASE IF NOT EXISTS ttrpg_test_marker');
    await assertMarker(connection);
    const sourceHash = await createScriptsHash();
    if (await readTestSchemaHash(connection) === sourceHash && await readRecordedState(connection)) return;

    // Cleared first, so an interrupted rebuild is redone on the next load.
    await connection.query(`DROP TABLE IF EXISTS ${TEST_SCHEMA_STATE}, ttrpg_test_marker.schema_loaded`);
    await dropSchemas(connection, SCHEMAS);
    await applyCreateScripts(connection, SCHEMAS);
    await connection.query(`CREATE TABLE ${TEST_SCHEMA_STATE} (id TINYINT PRIMARY KEY, source_hash CHAR(64) NOT NULL, built_state JSON NOT NULL)`);
    await connection.query(`INSERT INTO ${TEST_SCHEMA_STATE} (id, source_hash, built_state) VALUES (1, ?, ?)`, [
      sourceHash, JSON.stringify(await readBuiltState(connection)),
    ]);
  } finally {
    await connection.end();
  }
}

/** Drops and rebuilds core, dnd5e and audio from the create scripts, whatever state they are in. */
export async function rebuildSchema(): Promise<void> {
  await assertTestDatabase();
  const connection = await mysql.createConnection(dbConfig);
  try {
    // Without a recorded hash, loadSchema treats the schemas as stale and rebuilds them.
    await connection.query(`DROP TABLE IF EXISTS ${TEST_SCHEMA_STATE}`);
  } finally {
    await connection.end();
  }
  await loadSchema();
}

/** Rows that tests add to a seeded table. Any other difference there takes a full rebuild. */
const addedSeedRows: Record<string, string> = {
  'core.systems': "name <> 'dnd5e'",
  'dnd5e.vocabulary_terms': 'built_in = 0',
  'audio.folders': 'id NOT IN (1, 2, 3, 4, 5)',
};

/** The tables whose rows or next ID differ from the build. Everything else is left alone. */
async function readChanges(connection: Connection, built: BuiltState) {
  const filled = await readFilledTables(connection, built.tables);
  const autoIncrements = await readAutoIncrements(connection);
  const checksums = await readChecksums(connection, Object.keys(built.seeds));
  const changed = built.tables.filter(table => {
    const seed = built.seeds[table];
    const next = autoIncrements.get(table) ?? 0;
    return seed
      ? checksums.get(table) !== seed.checksum || next !== seed.autoIncrement
      : filled.has(table) || next > 1;
  });
  return { changed, autoIncrements };
}

/** Puts back what the create scripts built, IDs included, by touching only the tables that differ. */
export async function resetData(): Promise<void> {
  assertTestPort(dbConfig);
  const connection = await mysql.createConnection(dbConfig);
  let restored = false;
  try {
    await assertMarker(connection);
    const built = await readRecordedState(connection);
    if (built) {
      // Cross-schema foreign keys require a single connection with checks disabled.
      await connection.query('SET FOREIGN_KEY_CHECKS = 0');
      const { changed, autoIncrements } = await readChanges(connection, built);
      for (const table of changed) {
        const seed = built.seeds[table];
        if (!seed) {
          // DELETE avoids rebuilding the table when there is no counter to reset.
          if (autoIncrements.get(table) === 0) await connection.query(`DELETE FROM ${table}`);
          else await connection.query(`TRUNCATE TABLE ${table}`);
        } else if (table === 'dnd5e.sources') {
          await connection.query('DELETE FROM dnd5e.sources WHERE code NOT IN (?)', [built.sourceCodes]);
        } else if (addedSeedRows[table]) {
          await connection.query(`DELETE FROM ${table} WHERE ${addedSeedRows[table]}`);
          if (seed.autoIncrement > 0) await connection.query(`ALTER TABLE ${table} AUTO_INCREMENT = ${seed.autoIncrement}`);
        }
      }
      // Seeds that a test edited or removed are still different here.
      restored = !changed.some(table => table in built.seeds) || (await readChanges(connection, built)).changed.length === 0;
    }
  } finally {
    await connection.end();
  }
  if (!restored) await rebuildSchema();
}
