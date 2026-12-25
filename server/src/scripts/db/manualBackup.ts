import { randomUUID } from 'node:crypto';
import { link, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import type { DatabaseConfig } from 'src/config/server-config.js';
import { dumpSchema } from 'src/services/dataBackup/mysqldump.js';

export async function schemaExists(connection: Connection, schema: string): Promise<boolean> {
  const [rows] = await connection.query<RowDataPacket[]>(
    'SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [schema]);
  return rows.length > 0;
}

/** Claim the first free name atomically, even when two dumps finish in the same second. */
async function publish(partial: string, base: string): Promise<string> {
  for (let index = 1; ; index++) {
    const file = index === 1 ? `${base}.sql` : `${base}-${index}.sql`;
    try {
      await link(partial, file);
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/** One snapshot per schema. Keep earlier backups if a later dump fails. */
export async function backup(
  connection: Connection,
  config: DatabaseConfig,
  schemas: readonly string[],
  directory: string,
): Promise<string[]> {
  const present: string[] = [];
  for (const schema of schemas) if (await schemaExists(connection, schema)) present.push(schema);
  await mkdir(directory, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const files: string[] = [];
  for (const schema of present) {
    const base = path.join(directory, `${schema}-backup-${timestamp}`);
    const partial = `${base}-${randomUUID()}.partial`;
    await dumpSchema(config, schema, partial);
    try {
      const file = await publish(partial, base);
      console.log(`Backup: ${file}`);
      files.push(file);
    } finally {
      // A leftover partial changes neither a successful publication nor its failure reason.
      await unlink(partial).catch(() => {});
    }
  }
  for (const schema of schemas.filter(schema => !present.includes(schema))) console.log(`Backup: ${schema} does not exist, skipped.`);
  return files;
}
