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

  restoreFromGrave = (targetId: number, hp: number): void => {
    this.emitEvent({ type: "restoreFromGrave", values: { targetId, hp } });
  };

  setHidden = (targetId: number, hidden: boolean): void => {
    this.emitEvent({ type: "setHidden", values: { targetId, hidden } });
  };

  setDeathSaves = (targetId: number, successes: number, failures: number): void => {
    this.emitEvent({ type: "setDeathSaves", values: { targetId, successes, failures } });
  };
}
