import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

type EffectCommand = Exclude<ApplicationIntent, { type: "resolve" }>;

export class EffectActions {
  constructor(private send: (events: DnD5eEncounterEvent[], expectedVersion?: number) => Promise<boolean>) {}

  /** Keep the opening version alongside the draft. Only independent additions
   * can proceed across unrelated changes. Refusals require explicit review. */
  apply(openingVersion: number, command: EffectCommand): Promise<boolean> {
    const independent = (command.type === "apply" || command.type === "preset") && command.concentration !== "replace";
    return this.send([{ type: "effect", values: command }], independent ? undefined : openingVersion);
  }
}
