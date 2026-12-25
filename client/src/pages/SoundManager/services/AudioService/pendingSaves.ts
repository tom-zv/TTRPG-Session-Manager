/**
 * Debounces saves per persisted target, so edits to two targets inside one window both save. A
 * new edit to the same target replaces its pending save.
 */
export class KeyedDebouncer {
  private pending = new Map<string, { timer: ReturnType<typeof setTimeout>; save: () => void }>();

  schedule(key: string, delayMs: number, save: () => void): void {
    this.cancel(key);
    this.pending.set(key, { timer: setTimeout(() => this.flush(key), delayMs), save });
  }

  /** Save one target's pending change now, if it has one. */
  flush(key: string): void {
    const entry = this.pending.get(key);
    if (!entry) return;
    this.cancel(key);
    entry.save();
  }

  /** Drop one target's pending save. */
  cancel(key: string): void {
    clearTimeout(this.pending.get(key)?.timer);
    this.pending.delete(key);
  }

  /** Drop every pending save. */
  cancelAll(): void {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }
}
