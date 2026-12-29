import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = promisify(execFile);
const PROJECT = /^ttrpg-(?:int|ui)-(\d+)-(\d+)$/;
/** Covers counting and starting servers, never a test run. */
const START_LOCK = '/tmp/ttrpg-int-start.lock';

const composeArgs = (project: string, args: string[]) => ['compose', '-p', project, '-f', 'docker-compose.test.yml', ...args];
// Rootless Docker can pick a port already used by an outgoing connection on the host.
// Let Docker allocate each replica below the host's ephemeral range (32768 and up).
const composeOptions = { cwd: root, env: { ...process.env, TEST_DB_PORT: '24000-24999' } };

function availableMiB(): number {
  // MemAvailable counts reclaimable cache, unlike os.freemem().
  return Number(/^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'))![1]) / 1024;
}

/**
 * Removes a run's servers. In its own session, because Ctrl-C reaches every process of the
 * terminal's group and would stop the removal halfway. A failure is reported and not thrown, so it
 * never hides why a run failed. The next run tries again.
 */
async function removeServers(project: string): Promise<void> {
  const args = ['--wait', 'docker', ...composeArgs(project, ['down', '--volumes', '--timeout', '0'])];
  await run('setsid', args, composeOptions)
    .catch((error: unknown) => console.error(`The test servers of ${project} may still be running:`, error));
  if (project.startsWith('ttrpg-ui-')) rmSync(`/tmp/${project}`, { recursive: true, force: true });
}

/** Kernel start time of a process, so a reused PID is not mistaken for the run that owned it. */
export function processInfo(pid: number | string): { started: string; parent: number } | undefined {
  try {
    // Field 22; the command name before it may hold spaces, so count from its closing bracket.
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ');
    return fields[0] === 'Z' ? undefined : { started: fields[19], parent: Number(fields[1]) };
  } catch (error) {
    // A read error is not proof that another session exited.
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ESRCH') throw error;
    return undefined;
  }
}

/** Runs `task` while no other test run is counting or starting servers. */
async function withStartLock<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
  const holder = spawn('flock', ['-w', '120', START_LOCK, 'sh', '-c', 'echo held; cat'], { stdio: ['pipe', 'pipe', 'inherit'], signal });
  const exited = once(holder, 'exit');
  const [held] = await Promise.race([once(holder.stdout, 'data'), exited]) as [Buffer | number | null];
  if (!Buffer.isBuffer(held)) throw new Error(`Another run held ${START_LOCK} for two minutes`);
  try {
    return await task();
  } finally {
    holder.stdin.end();
    await exited;
  }
}

/** Removes the servers of runs that were killed; returns one owner per live server. */
async function otherServers(): Promise<string[]> {
  const { stdout } = await run('docker', ['ps', '-a', '--format', '{{.Label "com.docker.compose.project"}}']);
  const projects = stdout.split('\n').filter(name => PROJECT.test(name));
  // A crash can leave just the session directory, even if Docker has been reset.
  const dirs = readdirSync('/tmp').filter(name => name.startsWith('ttrpg-ui-') && PROJECT.test(name));
  const orphans = new Set([...projects, ...dirs].filter(name => {
    const [, pid, started] = PROJECT.exec(name)!;
    return processInfo(pid)?.started !== started;
  }));
  await Promise.all([...orphans].map(removeServers));
  return projects.filter(name => !orphans.has(name));
}

export interface ServerLoad {
  owners: string[];
  availableMiB: number;
  startingUi: number;
}

export interface TestServers {
  project: string;
  ports: string[];
  stop(): Promise<void>;
}

/**
 * Starts as many disposable MySQL servers as `decide` asks for, on free loopback ports. Aborting
 * `signal` gives up on a start that is still running and removes what it created.
 */
export async function startTestServers(
  decide: (load: ServerLoad) => number, signal: AbortSignal, kind: 'int' | 'ui' = 'int',
): Promise<TestServers> {
  const started = processInfo(process.pid)?.started;
  if (!started) throw new Error('Cannot identify the owner of the test servers');
  const project = `ttrpg-${kind}-${process.pid}-${started}`;
  const compose = async (...args: string[]) => (await run('docker', composeArgs(project, args), { ...composeOptions, signal })).stdout;
  try {
    // Started servers count for the next run at once; waiting for them needs no lock.
    let scale: string[] | undefined;
    while (!scale) {
      scale = await withStartLock(signal, async () => {
        const owners = await otherServers();
        const startingUi = owners.filter(name => name.startsWith('ttrpg-ui-') && !existsSync(`/tmp/${name}/ready`)).length;
        const count = decide({ owners, startingUi, availableMiB: availableMiB() });
        if (!count) return undefined;
        signal.throwIfAborted();
        if (kind === 'ui') mkdirSync(`/tmp/${project}`, { mode: 0o700 });
        const servers = ['--scale', `mysql=${count}`];
        await compose('up', '-d', ...servers);
        return servers;
      });
      // Do not hold the lock while waiting for memory to become available.
      if (!scale) await delay(5000, undefined, { signal });
    }
    await compose('up', '-d', '--no-recreate', '--wait', '--wait-timeout', '180', ...scale);
    const listed = await compose('ps', '--format', '{{(index .Publishers 0).PublishedPort}}');
    return { project, ports: listed.trim().split('\n'), stop: () => removeServers(project) };
  } catch (error) {
    await removeServers(project);
    throw error;
  }
}
