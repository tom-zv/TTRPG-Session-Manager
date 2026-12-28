/** Measured peak of one worker with its MySQL server on a full run, rounded up. */
const MIB_PER_WORKER = 950;
/** Includes the Vite dependency optimizer peak, API and disposable MySQL. */
const MIB_PER_UI = 1792;
/** What a server that another run started may still take, so it is not counted as free. */
const MIB_STILL_GROWING = 600;
/** Left free for whatever else the machine is doing. */
const MIB_RESERVED = 2048;
/** A worker and its server together keep about one and a half CPUs busy. */
const CPUS_PER_WORKER = 1.5;

interface Capacity {
  availableMiB: number;
  cpus: number;
  /** Servers of other runs on this machine. */
  othersRunning: number;
  startingUi?: number;
  files: number;
  parallelSuites?: boolean;
}

/** Allow for servers that have started but whose clients are still loading. */
function spareMiB(availableMiB: number, othersRunning: number, startingUi = 0): number {
  return availableMiB - MIB_RESERVED - (othersRunning - startingUi) * MIB_STILL_GROWING - startingUi * MIB_PER_UI;
}

export function hasRoomForUi(availableMiB: number, othersRunning: number, startingUi: number): boolean {
  return spareMiB(availableMiB, othersRunning, startingUi) >= MIB_PER_UI;
}

/** How many workers to run: at least one, and never more than there are files. */
export function workerCount({ availableMiB, cpus, othersRunning, startingUi, files, parallelSuites }: Capacity): number {
  // With seven unit workers on a 16-CPU machine, five databases left room for server restarts.
  const limit = parallelSuites ? 5 : 6;
  const byMemory = Math.floor(spareMiB(availableMiB, othersRunning, startingUi) / MIB_PER_WORKER);
  const byCpu = Math.floor(cpus / CPUS_PER_WORKER) - othersRunning;
  return Math.max(1, Math.min(limit, byMemory, byCpu, files));
}

/** Files a run's positional arguments select, by Vitest's own rule: the path contains a filter. */
export function selectedFiles(files: readonly string[], args: readonly string[]): string[] {
  // The word after `--flag` or `-t` may be its value, so it does not count as a filter.
  const filters = args.filter((arg, index) => !arg.startsWith('-') && !/^-[^=]*$/.test(args[index - 1] ?? ''))
    .map(filter => filter.replace(/^\.\//, ''));
  const selected = files.filter(file => filters.some(filter => file.includes(filter) || filter.endsWith(file)));
  return selected.length > 0 ? selected : [...files];
}
