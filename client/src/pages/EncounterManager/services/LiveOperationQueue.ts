import type { EncounterOperation } from "shared/sockets/encounters/types.js";

/** Receive-only buffer: snapshots and socket operations can arrive in either order. */
export class LiveOperationQueue<TEvent> {
  private pending = new Map<number, EncounterOperation<TEvent>>();
  private timer?: ReturnType<typeof setTimeout>;
  private resyncing = false;
  private failedVersion?: number;
  private disposed = false;

  constructor(private callbacks: {
    getVersion: () => number | undefined;
    isReady: () => boolean;
    apply: (operation: EncounterOperation<TEvent>) => void;
    resync: () => Promise<void>;
    onError: (error: unknown) => void;
  }) {}

  receive(operation: EncounterOperation<TEvent>): void {
    if (this.disposed || operation.version <= (this.callbacks.getVersion() ?? -1)) return;
    if (this.pending.size >= 500) this.pending.clear();
    this.pending.set(operation.version, operation);
    this.flush();
  }

  /**
   * Remove and return, in version order, the received operations a snapshot at `version` already
   * holds. They are not applied again; the caller may still need to know what they did.
   */
  takeThrough(version: number): EncounterOperation<TEvent>[] {
    if (this.failedVersion !== undefined && version >= this.failedVersion) this.failedVersion = undefined;
    const taken = [...this.pending.values()]
      .filter(operation => operation.version <= version)
      .sort((a, b) => a.version - b.version);
    for (const operation of taken) this.pending.delete(operation.version);
    return taken;
  }

  flush(): void {
    if (this.disposed || this.resyncing || !this.callbacks.isReady()) return;
    let version = this.callbacks.getVersion();
    if (version === undefined) return;
    for (const pendingVersion of this.pending.keys()) {
      if (pendingVersion <= version) this.pending.delete(pendingVersion);
    }
    let next = this.pending.get(version + 1);
    while (next && next.version !== this.failedVersion) {
      try {
        this.callbacks.apply(next);
      } catch (error) {
        if (this.callbacks.getVersion() !== version) {
          this.callbacks.onError(error);
          return;
        }
        // Keep the evidence for takeThrough, but only a snapshot can bridge this gap.
        this.failedVersion = next.version;
        break;
      }
      this.pending.delete(next.version);
      version = next.version;
      next = this.pending.get(version + 1);
    }
    if (this.pending.size && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (!this.pending.size || this.disposed || !this.callbacks.isReady()) return;
        void this.resync();
      }, 250);
    }
  }

  private async resync(): Promise<void> {
    const before = this.callbacks.getVersion();
    this.resyncing = true;
    try {
      await this.callbacks.resync();
    } catch (error) {
      this.callbacks.onError(error);
      return;
    } finally {
      this.resyncing = false;
    }
    // A superseded join can resolve without installing a snapshot. Wait for new traffic.
    const next = before === undefined ? undefined : this.pending.get(before + 1);
    if (this.callbacks.getVersion() !== before || (next && next.version !== this.failedVersion)) this.flush();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.pending.clear();
  }
}
