import type { DuplicateLine } from "../../../../DTO/encounterDuplicate.js";
import type { CompositionMember, CompositionReminder } from "../../../../DTO/encounterLibrary.js";
import type { DnD5eEncounterState } from "../encounter.js";
import { rosterParts, type CompositionParts } from "./composition.js";
import { scheduleOf } from "./encounterSchedule.js";
import { reserveEntryOf } from "./reserves.js";
import { rosterState } from "./rosterReplay.js";
import type { RosterState } from "./rosterTypes.js";

export interface DuplicateRoster {
  parts: Pick<CompositionParts, "members" | "groups">;
  /** Keys of the members whose side the GM chose. An entry cannot tell that from a default, which for a character
   * says nothing about who it fights for. */
  chosenSides: string[];
  /** Every planned reminder, linked by member key. What came up or was settled stays with the fight. */
  reminders: CompositionReminder[];
  /** The linked names whose members no longer form exactly one reserve entry, so no link can be made for them. */
  brokenLinks: string[];
}

/** Whether these are all the members of one entry, and all of them still wait in it. */
function isReserveEntry(board: RosterState, memberIds: readonly number[]) {
  const entry = reserveEntryOf(board, memberIds[0]);
  if (!entry) return false;
  const waiting = new Set(entry.members.map(member => member.instanceId));
  return waiting.size === (entry.group?.memberIds.length ?? 1) && waiting.size === new Set(memberIds).size &&
    memberIds.every(id => waiting.has(id));
}

/**
 * The lineup of a finished fight as it can be set up again, by the Library's own rules. Unlike an entry it has
 * everyone: the fallen stand on the field again. No HP, initiative or effect comes along, and the board given
 * stays as it is.
 */
export function duplicateRoster(state: DnD5eEncounterState,
  templateOf: (templateId: number) => Pick<CompositionMember, "templateName" | "role"> | undefined): DuplicateRoster {
  const source = rosterState(state);
  const board: RosterState = { ...source, entityStates: source.entityStates.map(member =>
    member.inGrave ? { ...member, inGrave: false, inReserve: false } : member) };
  const keys = new Map(board.entityStates.map(({ instanceId }) => [instanceId, "m" + instanceId]));
  const { parts: { members, groups, reminders = [] } } = rosterParts(board, templateOf, { keys, includeReminders: true });
  return {
    parts: { members, groups }, reminders,
    chosenSides: board.entityStates.flatMap(({ instanceId, affiliationSource }) => affiliationSource === "explicit" ? [keys.get(instanceId)!] : []),
    brokenLinks: scheduleOf(board).reminders.flatMap(({ link }) => link && !isReserveEntry(board, link.memberIds) ? [link.name] : []),
  };
}

/** The lineup as the GM reads it, like combatants together. */
export function lineupOf(members: readonly CompositionMember[]): { field: DuplicateLine[]; reserve: DuplicateLine[] } {
  const lines = (inReserve: boolean) => {
    const counts = new Map<string, number>();
    for (const member of members) {
      if (!!member.inReserve !== inReserve) continue;
      const name = member.privateLabel || member.displayName || member.templateName;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count }));
  };
  return { field: lines(false), reserve: lines(true) };
}
