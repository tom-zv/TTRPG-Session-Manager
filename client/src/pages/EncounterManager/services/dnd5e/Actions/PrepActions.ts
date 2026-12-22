import type { EncounterComposition } from "shared/DTO/encounterLibrary.js";
import type { PrepCommand, PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";

type CompositionRef = Pick<EncounterComposition, "id" | "revision">;

export class PrepActions {
  constructor(private send: (version: number, commands: PrepCommand[]) => Promise<boolean>) {}

  applyComposition(openingVersion: number, { id, revision }: CompositionRef): Promise<boolean> {
    return this.send(openingVersion, [{ type: "applyComposition", id, revision }]);
  }

  /** Keep the normal create result even on a failed join or lost acknowledgement.
   * Rejoin this ID and retry at version zero only if it is still untouched. */
  static async createFromComposition(
    { id, revision }: CompositionRef, create: () => Promise<number>, join: (id: number) => Promise<PrepActions>,
  ) {
    const encounterId = await create();
    try {
      const prep = await join(encounterId);
      return { encounterId, applied: await prep.applyComposition(0, { id, revision }) };
    } catch {
      return { encounterId, applied: false };
    }
  }

  add(openingVersion: number, picks: readonly PrepPick[]): Promise<boolean> {
    return this.send(openingVersion, picks.map(pick => ({ ...pick, type: "add", quantity: pick.quantity ?? 1 })));
  }

  /** `extra` rolls the second turn of this combatant. */
  reroll(openingVersion: number, instanceId: number, extra?: boolean): Promise<boolean> {
    return this.send(openingVersion, [{ type: "initiative", instanceId, initiative: null, roll: "reroll", ...(extra && { extra }) }]);
  }

  /** Include staged reserves. Only the server knows which slots may still roll. */
  rollMissing(board: DnD5eEncounterState): Promise<boolean> {
    const state = rosterState(board);
    const seen = new Set<number>();
    const commands: PrepCommand[] = [];
    for (const member of state.entityStates) {
      const { instanceId } = member;
      if (member.inGrave || seen.has(instanceId)) continue;
      const roll = { type: "initiative", instanceId, initiative: null, roll: "missing" } as const;
      const group = state.roster.groups.find(entry => entry.memberIds.includes(instanceId));
      group?.memberIds.forEach(id => seen.add(id));
      if (!member.initiativeEntered) commands.push(roll);
      // The two turns of one combatant are blank or entered apart from each other.
      if (state.roster.extraTurns?.some(turn => turn.instanceId === instanceId && !turn.initiativeEntered)) commands.push({ ...roll, extra: true });
    }
    return this.send(board.version, commands);
  }
}
