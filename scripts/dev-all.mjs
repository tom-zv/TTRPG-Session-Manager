import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';

// A workstation may open a remote development terminal instead of starting a local pair.
if (existsSync('.env')) process.loadEnvFile();
const launcher = process.env.TTRPG_DEV_LAUNCHER;
if (launcher && !isAbsolute(launcher)) throw new Error('TTRPG_DEV_LAUNCHER must be an absolute path');

// Ctrl+C reaches the foreground process group. Keep the terminal alive until the server drains.
process.on('SIGINT', () => {});
const child = launcher
  ? spawn(launcher, [], { stdio: 'inherit' })
  : spawn(process.execPath, [process.env.npm_execpath, 'run', 'dev:local'], { stdio: 'inherit' });
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
});
