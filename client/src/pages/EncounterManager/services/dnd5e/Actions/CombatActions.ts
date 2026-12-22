import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

export class DnD5eCombatActions {
  constructor(
    private emitEvent: (event: DnD5eEncounterEvent) => void,
    private sendEvent: (event: DnD5eEncounterEvent) => Promise<boolean>,
  ) {}

  /** Resolves whether the server accepted the mark. It sets a named state, so a repeat never flips it back. */
  setReactionUsed = (targetId: number, used: boolean): Promise<boolean> =>
    this.sendEvent({ type: "setReactionUsed", values: { targetId, used } });

  moveToGrave = (targetId: number): void => {
    this.emitEvent({ type: "moveToGrave", values: { targetId } });
  };

  /** Resolves whether the server accepted it. `expectedVersion` is the board whose turn timing the GM saw. */
  restoreFromGrave = (targetId: number, hp: number, expectedVersion?: number): Promise<boolean> =>
    this.sendEvent({ type: "restoreFromGrave", values: { targetId, hp, ...(expectedVersion !== undefined && { expectedVersion }) } });

  setHidden = (targetId: number, hidden: boolean): void => {
    this.emitEvent({ type: "setHidden", values: { targetId, hidden } });
  };

  setDeathSaves = (targetId: number, successes: number, failures: number): void => {
    this.emitEvent({ type: "setDeathSaves", values: { targetId, successes, failures } });
  };
}
