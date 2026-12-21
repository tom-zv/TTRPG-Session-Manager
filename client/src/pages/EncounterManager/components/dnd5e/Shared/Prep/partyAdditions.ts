import type { DnD5eEncounter, DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";

/** What the GM could still change on a copy after it arrived. Compared again before removal. */
interface Fingerprint {
  currentHp: number; maxHp: number; tempHp: number;
  initiative: string; hidden: boolean; names: string; affiliation: string;
  placement: string; effects: number; group: string;
}

function fingerprintMembers(state: DnD5eEncounterState, members: readonly DnD5eEntityState[]): Map<number, Fingerprint> {
  const board = rosterState(state);
  const prints = new Map<number, Fingerprint>();
  for (const member of members) {
    const group = board.roster.groups.find(entry => entry.memberIds.includes(member.instanceId));
    prints.set(member.instanceId, {
      currentHp: member.currentHp, maxHp: member.maxHp, tempHp: member.tempHp,
      initiative: member.initiativeEntered === false ? "" : String(member.initiative),
      hidden: member.hidden, names: `${member.displayName ?? ""}/${member.privateLabel ?? ""}`,
      affiliation: member.affiliation ?? "enemy",
      placement: `${member.inReserve ? "reserve" : ""}${member.inGrave ? "grave" : ""}`,
      effects: member.conditions?.length ?? 0,
      group: group ? `${group.id}:${group.memberIds.join(",")}` : "",
    });
  }
  return prints;
}

export function fingerprints(encounter: DnD5eEncounter): Map<number, Fingerprint> {
  return fingerprintMembers({ ...encounter, entityStates: encounter.entities }, encounter.entities);
}

/** What one accepted party request brought: the copies its own operation created and how they looked
 * when it was applied. */
export interface AdditionReceipt {
  encounterId: number;
  ids: number[];
  added: ReadonlyMap<number, Fingerprint>;
}

/** The copies a party request added, read from the operation that request caused: none when the
 * server found every PC already present. Another GM's
 * addition of the same PC is a different operation, and a request the server refused has none. */
export function additionReceipt(
  operation: EncounterOperation<DnD5eEncounterEvent>, requested: readonly DnD5eEncounterEvent[], state: DnD5eEncounterState,
): AdditionReceipt | undefined {
  if (!requested.some(event => event.type === "addParty")) return undefined;
  const present = new Set(state.entityStates.map(member => member.instanceId));
  const ids = operation.appliedEvents.flatMap(event =>
    event.type === "rosterChange" && event.values.type === "edit" && event.values.affiliation === "party" && present.has(event.values.instanceId)
      ? [event.values.instanceId] : []);
  const prints = fingerprintMembers(state, state.entityStates);
  return { encounterId: operation.encounterId, ids, added: new Map(ids.map(id => [id, prints.get(id)!])) };
}

const labels: Record<keyof Fingerprint, string> = {
  currentHp: "HP", maxHp: "maximum HP", tempHp: "temporary HP", initiative: "initiative", hidden: "visibility",
  names: "name", affiliation: "side", placement: "placement", effects: "effects", group: "turn sharing",
};

export function changedFields(before: Fingerprint | undefined, after: Fingerprint | undefined): string[] {
  if (!before || !after) return [];
  return (Object.keys(labels) as (keyof Fingerprint)[]).filter(key => before[key] !== after[key]).map(key => labels[key]);
}

export interface AddedPc {
  instanceId: number;
  name: string;
  /** What changed since the party action added it. Empty means it is exactly as added. */
  edited: string[];
  /** Every other combatant whose turn or grouping this copy takes part in, fellow additions included. */
  dependents: { instanceId: number; name: string }[];
}

export function reviewAdded(encounter: DnD5eEncounter, ids: readonly number[], added: ReadonlyMap<number, Fingerprint>): AddedPc[] {
  const now = fingerprints(encounter);
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const byId = new Map(encounter.entities.map(member => [member.instanceId, member]));
  const label = (member: Pick<DnD5eEncounter["entities"][number], "privateLabel" | "displayName" | "name">) => member.privateLabel || member.displayName || member.name;
  return ids.flatMap(instanceId => {
    const member = byId.get(instanceId);
    if (!member) return [];
    const group = board.roster.groups.find(entry => entry.memberIds.includes(instanceId));
    const others = (group?.memberIds ?? []).filter(id => id !== instanceId);
    return [{
      instanceId, name: label(member),
      edited: changedFields(added.get(instanceId), now.get(instanceId)),
      dependents: others.flatMap(id => { const other = byId.get(id); return other ? [{ instanceId: id, name: label(other) }] : []; }),
    }];
  });
}
