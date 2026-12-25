import type { Connection } from 'mysql2/promise';
import type { DatabaseConfig } from 'src/config/server-config.js';
import { applyCreateScripts, dropSchemas } from './createScripts.js';
import { backup } from './manualBackup.js';
import type { DbOptions } from './options.js';

export async function resetAfterConfirmation(
  connection: Connection,
  config: DatabaseConfig,
  options: DbOptions,
  directory: string,
): Promise<void> {
  if (options.test) {
    console.log('Skipping backup (test container).');
  } else if (options.backup) {
    const files = await backup(connection, config, options.schemas, directory);
    if (files.length === 0) console.log('Nothing to back up.');
  } else {
    console.log('Skipping backup (--no-backup).');
  }
  console.log(`Dropping: ${options.schemas.join(', ')}`);
  await dropSchemas(connection, options.schemas);
  console.log(`Creating: ${options.schemas.join(', ')}`);
  await applyCreateScripts(connection, options.schemas, console.log);
}
