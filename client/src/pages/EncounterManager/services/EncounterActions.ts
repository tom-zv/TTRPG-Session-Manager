import { LocalStateManager } from "./LocalStateManager.js";

/** A form whose displayed values can change without an edit may ask to replay the original
 * events until the server confirms them or specifically rejects them after checking the ID. */
export type DraftKey = symbol | { retryOriginal: symbol; rejected: (error: string) => boolean };

/** `expectedVersion` refuses the batch unless the board is still at that version. `openingVersion` only
 * tells the server which board the user acted on, for a change that others' actions do not invalidate.
 * A draft keeps its key across attempts, so an unanswered request can be identified at send time. */
export type TransmitBatch<TEvent> = (events: TEvent[], expectedVersion?: number, openingVersion?: number, draftKey?: DraftKey) => Promise<void>;

/**
 * Base class for encounter actions
 * Each game system should extend this with their specific action modules
 * 
 * @template TState - The encounter state type for this system
 * @template TEvent - The event type for this system
 */
export abstract class EncounterActions<TState extends { version: number }, TEvent> {
  constructor(
    protected stateManager: LocalStateManager<TState, TEvent>,
    protected encounterId: number,
    protected transmit: (event: TEvent) => Promise<void>,
    private transmitBatch?: TransmitBatch<TEvent>
  ) {}

  /**
   * Apply a server-confirmed operation to the encounter state.
   */
  applyOperation(events: TEvent[], version: number): void {
    this.stateManager.applyOperation(this.encounterId, events, version);
  }

  /**
   * Send an event to the server. The change shows up when the server broadcasts the
   * resulting operation; a rejected event rejects the promise.
   */
  async dispatch(event: TEvent): Promise<void> {
    await this.transmit(event);
  }

  /** Sends one event for the board version the user acted on. A refusal rejects with the server's words. */
  protected async dispatchFrom(event: TEvent, openingVersion: number, draftKey?: DraftKey): Promise<void> {
    if (!this.transmitBatch) throw new Error("Not connected to the encounter");
    await this.transmitBatch([event], undefined, openingVersion, draftKey);
  }

  /** A single-event transport must never fall back to sending a prefix of a batch. */
  protected async dispatchBatch(events: TEvent[], expectedVersion?: number, openingVersion?: number, draftKey?: DraftKey): Promise<boolean> {
    if (!this.transmitBatch || !events.length) return false;
    try {
      await this.transmitBatch(events, expectedVersion, openingVersion, draftKey);
      return true;
    } catch {
      // The live session reports the refusal or connection failure.
      return false;
    }
  }
}
