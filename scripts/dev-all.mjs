import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';

// A workstation may open a remote development terminal instead of starting a local pair.
if (existsSync('.env')) process.loadEnvFile();
const launcher = process.env.TTRPG_DEV_LAUNCHER;
if (launcher && !isAbsolute(launcher)) throw new Error('TTRPG_DEV_LAUNCHER must be an absolute path');

const result = launcher
  ? spawnSync(launcher, [], { stdio: 'inherit' })
  : spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'dev:local'], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? (result.signal === 'SIGINT' ? 130 : 1);
