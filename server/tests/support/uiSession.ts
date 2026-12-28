/** Own the disposable server outside Vite, which installs its own process exit handlers. */
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { installFakeObsidian } from './fakeObsidian.js';
import { testDatabaseEnv } from './env.js';
import { installScriptedAgent } from './scriptedAgent.js';
import { processInfo, startTestServers, type ServerLoad } from './testServers.js';
import { hasRoomForUi } from './workerCount.js';

const abort = new AbortController();
const { signal } = abort;
for (const stop of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(stop, () => abort.abort());

// A shell wrapper can keep waiting after the host that launched it dies. Watch every
// original ancestor, even across process groups, and include start times for PID reuse.
function watchCallers(caller: number) {
  const ancestors = new Map<number, string>();
  for (let pid = caller; pid > 1;) {
    const info = processInfo(pid);
    if (!info) {
      abort.abort();
      break;
    }
    ancestors.set(pid, info.started);
    pid = info.parent;
  }
  return setInterval(() => {
    if (process.ppid !== caller || [...ancestors].some(([pid, started]) => processInfo(pid)?.started !== started)) {
      abort.abort();
    }
  }, 1000).unref();
}

function requestServer({ owners, startingUi, availableMiB }: ServerLoad): number {
  const free = Math.floor(availableMiB);
  if (hasRoomForUi(free, owners.length, startingUi)) return 1;
  const waitingFor = [...new Set(owners)].join(', ') || 'other processes';
  console.log(`UI waiting for memory (${free} MiB available) to be released by ${waitingFor}`);
  return 0;
}

async function run(file: string): Promise<void> {
  signal.throwIfAborted();
  const child = fork(file);
  const stop = () => child.kill('SIGTERM');
  signal.addEventListener('abort', stop);
  try {
    const [code, reason] = await once(child, 'exit');
    if (code !== 0) throw new Error(`${file} exited with ${reason ?? code}`);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Who moves files in Notes, `app` or `obsidian`, for a session that is to try the other one. */
const moveWith = process.env.NOTES_MOVE_WITH ?? '';

async function session(): Promise<void> {
  const servers = await startTestServers(requestServer, signal, 'ui');
  try {
    const tmp = `/tmp/${servers.project}`;
    const audioDirs = ['music', 'sfx', 'ambience', 'upload'].map((folder) => `public/audio/${folder}`);
    for (const dir of [...audioDirs, 'gallery', 'vault', 'vault-backups']) mkdirSync(`${tmp}/${dir}`, { recursive: true });
    Object.assign(process.env, testDatabaseEnv, {
      DB_PORT: servers.ports[0], TTRPG_PUBLIC_DIR: tmp + '/public', NOTES_VAULT_DIR: tmp + '/vault',
      NOTES_BACKUP_DIR: tmp + '/vault-backups', NOTES_MOVE_WITH: moveWith, TTRPG_GALLERY_DIR: tmp + '/gallery',
      // Moves in Notes run against a stand-in; its behaviour.json can make them fail (support/fakeObsidian.ts).
      ...(await installFakeObsidian(`${tmp}/obsidian`, `${tmp}/vault`)).env,
      // The chat talks to a stand-in too; what it understands is said in fixtures/scriptedAgent.mjs.
      AI_CLAUDE_COMMAND: (await installScriptedAgent(`${tmp}/agent`)).command,
      AI_ANTIGRAVITY_COMMAND: (await installScriptedAgent(`${tmp}/agent-antigravity`)).command,
      AI_CODEX_COMMAND: (await installScriptedAgent(`${tmp}/agent-codex`)).command,
    });
    await run('tests/support/uiSeed.ts');
    await run('tests/support/uiApp.ts');
  } finally {
    await servers.stop();
  }
}

const watchdog = watchCallers(Number(process.argv[2]));
try {
  await session();
} catch (error) {
  if (!signal.aborted) throw error;
} finally {
  clearInterval(watchdog);
}
