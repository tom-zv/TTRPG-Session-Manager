import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { DnD5eEncounterEvent, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";

export class EffectActions {
  constructor(private send: (events: DnD5eEncounterEvent[], expectedVersion?: number) => Promise<boolean>) {}

  /** Keep the opening version alongside the draft. Only independent additions
   * can proceed across unrelated changes. Refusals require explicit review. */
  apply(openingVersion: number, command: ApplicationIntent): Promise<boolean> {
    const independent = (command.type === "apply" || command.type === "preset") && command.concentration !== "replace";
    return this.send([{ type: "effect", values: command }], independent ? undefined : openingVersion);
  }

  /** Turn-bound results use the same opening version as the reviewed saves. */
  advance(openingVersion: number, values: TurnAdvance): Promise<boolean> {
    return this.send([{ type: "advanceTurn", values }], openingVersion);
  }
}
