import type { DnD5eEncounter, DnD5eEncounterState } from "./encounter.js";
import { rosterState } from "./combat/rosterReplay.js";
import { expandedOrder, scheduledSuccessor, turnSlots } from "./combat/turnSlots.js";

/** Start combat in descending initiative, retaining the saved order of tied slots. */
export function sortedInitiativeOrder(state: DnD5eEncounterState): number[] {
  return expandedOrder(turnSlots(rosterState(state)).sort((a, b) => b.initiative - a.initiative));
}

/** The next slot's representative for the GM dock, including a queued Act next at round end. */
export function nextActorId(board: DnD5eEncounterState | DnD5eEncounter): number | undefined {
  const state = "entityStates" in board ? board : { ...board, entityStates: board.entities };
  return scheduledSuccessor(rosterState(state))?.memberIds[0];
}
