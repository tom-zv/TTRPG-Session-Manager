import type { Howl } from "howler";

/**
 * How a start request ended. `started` means Howler reported `play`; `cancelled` means a later
 * action (another toggle, a pause, stop, teardown, a library edit) took the work over first;
 * `failed` means the source could not be resolved or the media failed.
 */
export type StartResult = "started" | "cancelled" | "failed";

/** What a toggle did: a start request, or a pause or stop that needs no confirmation. */
export type PlaybackResult = StartResult | "paused" | "stopped";

/** One start request. Settles exactly once; later calls are ignored. */
export class PendingStart {
  readonly promise: Promise<StartResult>;
  private resolve!: (result: StartResult) => void;
  private done = false;

  constructor() {
    const { promise, resolve } = Promise.withResolvers<StartResult>();
    this.promise = promise;
    this.resolve = resolve;
  }

  settle(result: StartResult): void {
    if (this.done) return;
    this.done = true;
    this.resolve(result);
  }
}

/**
 * The result of a group (an ambience collection, a macro): `started` as soon as one member
 * starts playback, or `failed` if no member started and at least one failed. Otherwise the result
 * is `cancelled`. An empty group counts as started.
 */
export function settleGroup(members: Promise<StartResult>[]): Promise<StartResult> {
  if (members.length === 0) return Promise.resolve("started");
  return new Promise<StartResult>((resolve) => {
    let remaining = members.length;
    let failed = false;
    for (const member of members) {
      void member.then((result) => {
        if (result === "started") {
          resolve("started");
          return;
        }
        if (result === "failed") failed = true;
        remaining -= 1;
        if (remaining === 0) resolve(failed ? "failed" : "cancelled");
      });
    }
  });
}

/** Stop and unload. A Howl that is dropped without `unload` keeps its media element alive. */
export function releaseHowl(howl: Howl): void {
  howl.stop();
  howl.unload();
}

/**
 * Fade, or set the volume at once when there is nothing to fade. Howler never finishes a fade
 * whose start equals its end: it steps the volume towards 1 and never emits `fade`.
 */
export function fadeVolume(howl: Howl, from: number, to: number, durationMs: number): void {
  if (from === to) {
    howl.volume(to);
    return;
  }
  howl.fade(from, to, durationMs);
}

export function isYouTubeUrl(url: string | undefined): boolean {
  return !!url && (url.includes("youtube.com") || url.includes("youtu.be"));
}
