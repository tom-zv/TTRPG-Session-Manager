import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

export class RosterActions {
  constructor(private sendEvent: (event: DnD5eEncounterEvent) => Promise<boolean>) {}

  apply(expectedVersion: number, command: RosterRequest): Promise<boolean> {
    return this.sendEvent({ type: "roster", values: { expectedVersion, command } });
  }
}
