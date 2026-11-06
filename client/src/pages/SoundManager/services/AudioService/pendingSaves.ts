/**
 * Debounces saves per persisted target, so edits to two targets inside one window both save. A
 * new edit to the same target replaces its pending save.
 */
export class KeyedDebouncer {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  schedule(key: string, delayMs: number, save: () => void): void {
    const pending = this.timers.get(key);
    if (pending !== undefined) clearTimeout(pending);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        save();
      }, delayMs),
    );
  }

  /** Drop every pending save. */
  cancelAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
