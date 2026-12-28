import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { DatabaseConfig } from '../../config/server-config.js';

/** Connection and consistency arguments every dump uses, and the environment that carries the password. */
function mysqldumpCommand(config: DatabaseConfig): { args: string[]; env: NodeJS.ProcessEnv } {
  return {
    args: [
      `--host=${config.host}`,
      `--port=${String(config.port ?? 3306)}`,
      `--user=${config.user}`,
      // Connect as the server's own pools do. For "localhost" the default is the Unix socket, which
      // ignores the port and could reach another MySQL server.
      '--protocol=tcp',
      ...(config.allowPublicKeyRetrieval ? ['--get-server-public-key'] : []),
      '--single-transaction',
      '--routines',
      '--triggers',
    ],
    env: { ...process.env, ...(config.password ? { MYSQL_PWD: config.password } : {}) },
  };
}

/** An automatic set restores all schemas from one snapshot, including their database names. */
export function dumpSchemas(config: DatabaseConfig, schemas: readonly string[], file: string, signal?: AbortSignal): Promise<void> {
  return writeDump(config, ['--databases', ...schemas], file, 'mysqldump was not found in PATH. Install mysql-client.', signal);
}

/** A manual dump loads into whichever database the user selects. */
export function dumpSchema(config: DatabaseConfig, schema: string, file: string): Promise<void> {
  return writeDump(config, [schema], file, 'mysqldump CLI not found in PATH. Install mysql-client or pass --no-backup.');
}

/**
 * Resolves once the whole dump is on disk. Removes its own incomplete file on failure.
 * `signal` breaks it off.
 * The output passes through this process, so a mysqldump whose server was stopped cannot keep
 * writing: its pipe is closed and it exits.
 */
async function writeDump(config: DatabaseConfig, schemaArgs: string[], file: string, missingCli: string, signal?: AbortSignal): Promise<void> {
  const { args, env } = mysqldumpCommand(config);
  const dump = spawn('mysqldump', [...args, ...schemaArgs], { env, stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
  // Listens for a failed start before anything else: unhandled, it would stop the server.
  const closing = once(dump, 'close').catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT'
      ? new Error(missingCli, { cause: error })
      : error;
  });
  // Without a process there may be no output streams either.
  if (dump.pid === undefined) {
    await closing;
    throw new Error('mysqldump did not start.');
  }
  let messages = '';
  dump.stderr.setEncoding('utf8').on('data', (text: string) => { messages += text; });

  const output = createWriteStream(file, { flags: 'wx', mode: 0o600, flush: true });
  let created = false;
  output.once('open', () => { created = true; });
  try {
    const writing = pipeline(dump.stdout, output).catch((error: unknown) => {
      // A quiet dump may not notice a broken pipe while we hold the backup lock.
      dump.kill('SIGKILL');
      throw error;
    });
    const [closed, written] = await Promise.allSettled([closing, writing]);
    if (written.status === 'rejected') throw written.reason;
    if (closed.status === 'rejected') throw closed.reason;
    const [code, signal] = closed.value;
    if (code !== 0) throw new Error(`mysqldump stopped with ${signal ?? `exit code ${code}`}: ${messages.trim()}`);
  } catch (error) {
    // If the exclusive open failed, this name may belong to another dump.
    if (created) await unlink(file).catch(() => {});
    throw error;
  }
}
