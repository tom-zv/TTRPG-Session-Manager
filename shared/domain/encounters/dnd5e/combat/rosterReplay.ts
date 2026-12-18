import type { DnD5eEncounterState } from "../encounter.js";
import { normalizeDnD5eEncounterState } from "../normalizeEncounterState.js";
import { applyRosterChange } from "./roster.js";
import type { RosterEdit } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";

/** Loaded boards are already normalized. Direct replay of a legacy board upgrades it once. */
export function hasRoster(state: DnD5eEncounterState): state is RosterState {
  return state.roster?.version === 1 && state.turnGeneration !== undefined;
}

export function rosterState(state: DnD5eEncounterState): RosterState {
  return hasRoster(state) ? state : normalizeDnD5eEncounterState(state);
}

/** Only replay resolved changes. An invalid canonical change must not partially update the board. */
export function replayRosterChange(state: DnD5eEncounterState, change: RosterEdit): void {
  const next = applyRosterChange(rosterState(state), change);
  if (!next) throw new Error("Roster changed. Refresh the encounter and try again.");
  Object.assign(state, next);
}
