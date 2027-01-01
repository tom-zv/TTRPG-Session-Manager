import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { DnD5eEncounterEvent, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";

export class EffectActions {
  constructor(private send: (events: DnD5eEncounterEvent[], expectedVersion?: number, openingVersion?: number, draftKey?: symbol) => Promise<boolean>) {}

  /** Keep the opening version alongside the draft. Only additions can proceed
   * across other changes, and one that replaces concentration must name what it ends.
   * They still carry the opening version. Refusals require explicit review. */
  apply(openingVersion: number, command: ApplicationIntent, draftKey?: symbol): Promise<boolean> {
    const independent = (command.type === "apply" || command.type === "preset") && (command.concentration !== "replace" || !!command.replaces);
    const events: DnD5eEncounterEvent[] = [{ type: "effect", values: command }];
    return independent ? this.send(events, undefined, openingVersion, draftKey) : this.send(events, openingVersion, undefined, draftKey);
  }

  /** Turn-bound results use the same opening version as the reviewed saves. */
  advance(openingVersion: number, values: TurnAdvance, draftKey?: symbol): Promise<boolean> {
    return this.send([{ type: "advanceTurn", values }], openingVersion, undefined, draftKey);
  }
}
