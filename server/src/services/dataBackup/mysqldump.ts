import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { DatabaseConfig } from '../../config/server-config.js';

/** Connection and consistency arguments every dump uses, and the environment that carries the password. */
export function mysqldumpCommand(config: DatabaseConfig): { args: string[]; env: NodeJS.ProcessEnv } {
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

/**
 * Dumps `schemas` from one snapshot into `file`, and resolves once the whole dump is on disk.
 * The output passes through this process, so a mysqldump whose server was stopped cannot keep
 * writing: its pipe is closed and it exits.
 */
export async function dumpSchemas(config: DatabaseConfig, schemas: readonly string[], file: string): Promise<void> {
  const { args, env } = mysqldumpCommand(config);
  const dump = spawn('mysqldump', [...args, '--databases', ...schemas], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  // Listens for a failed start before anything else: unhandled, it would stop the server.
  const closing = once(dump, 'close').catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT'
      ? new Error('mysqldump was not found in PATH. Install mysql-client.', { cause: error })
      : error;
  });
  // Without a process there may be no output streams either.
  if (dump.pid === undefined) {
    await closing;
    throw new Error('mysqldump did not start.');
  }
  let messages = '';
  dump.stderr.setEncoding('utf8').on('data', (text: string) => { messages += text; });

  const [closed, written] = await Promise.allSettled([
    closing,
    pipeline(dump.stdout, createWriteStream(file, { flags: 'wx', mode: 0o600, flush: true })),
  ]);
  if (closed.status === 'rejected') throw closed.reason;
  if (written.status === 'rejected') throw written.reason;
  const [code, signal] = closed.value;
  if (code !== 0) throw new Error(`mysqldump stopped with ${signal ?? `exit code ${code}`}: ${messages.trim()}`);
}
