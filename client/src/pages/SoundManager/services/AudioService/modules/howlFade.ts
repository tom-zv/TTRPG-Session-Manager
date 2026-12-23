import type { Howl } from "howler";

/** Time between two volume steps of a fade. */
const FADE_STEP_MS = 10;

/**
 * How loud one Howl plays: its own level, from 0 (silent) to 1 (full), times a master volume that is
 * read at every step. Howler's `fade` runs between two fixed volumes, so moving the master during one
 * would end it, and a call that cuts it short first jumps to its end. Here a fade always continues
 * from the level the Howl has now.
 *
 * Fade times are for the whole range: a sound at half level is silent in half the time. Rapid track
 * changes therefore do not pile up sounds that each take the full time to leave.
 */
export class HowlFade {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly howl: Howl,
    private readonly master: () => number,
    private level = 1
  ) {}

  /** Set the level at once and end a running fade. */
  setLevel(level: number): void {
    this.cancel();
    this.level = level;
    this.apply();
  }

  /** Move to `level`, replacing a running fade and its `onDone`. */
  fadeTo(level: number, fullRangeMs: number, onDone?: () => void): void {
    this.cancel();
    const from = this.level;
    const durationMs = Math.abs(level - from) * fullRangeMs;
    const startedAt = performance.now();
    const step = () => {
      const progress = durationMs === 0 ? 1 : Math.min(1, (performance.now() - startedAt) / durationMs);
      this.level = progress === 1 ? level : from + (level - from) * progress;
      this.apply();
      if (progress < 1) return;
      this.cancel();
      onDone?.();
    };
    this.timer = setInterval(step, FADE_STEP_MS);
  }

  /** Play at the current level and master volume. */
  apply(): void {
    this.howl.volume(this.level * this.master());
  }

  /** End a running fade where it is; its `onDone` is not called. */
  cancel(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}
