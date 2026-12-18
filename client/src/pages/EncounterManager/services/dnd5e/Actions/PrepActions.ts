import type { PrepCommand, PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";

export class PrepActions {
  constructor(private send: (version: number, commands: PrepCommand[]) => Promise<boolean>) {}

  add(openingVersion: number, picks: readonly PrepPick[]): Promise<boolean> {
    return this.send(openingVersion, picks.map(pick => ({ ...pick, type: "add", quantity: pick.quantity ?? 1 })));
  }

  reroll(openingVersion: number, instanceId: number): Promise<boolean> {
    return this.send(openingVersion, [{ type: "initiative", instanceId, initiative: null, roll: "reroll" }]);
  }

  /** Include staged reserves. Only the server knows which slots may still roll. */
  rollMissing(board: DnD5eEncounterState): Promise<boolean> {
    const state = rosterState(board);
    const seen = new Set<number>();
    const commands: PrepCommand[] = [];
    for (const member of state.entityStates) {
      const { instanceId } = member;
      if (member.inGrave || member.initiativeEntered || seen.has(instanceId)) continue;
      const group = state.roster.groups.find(entry => entry.memberIds.includes(instanceId));
      group?.memberIds.forEach(id => seen.add(id));
      commands.push({ type: "initiative", instanceId, initiative: null, roll: "missing" });
    }
    return this.send(board.version, commands);
  }
}
