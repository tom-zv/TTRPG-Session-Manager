import type { DnD5eEncounter, DnD5eEncounterState } from "./encounter.js";
import { rosterState } from "./combat/rosterReplay.js";
import { expandedOrder, scheduledSuccessor, turnSlots } from "./combat/turnSlots.js";
import { openingTurns } from "./combat/openingOrder.js";

/** Start combat in descending initiative, retaining the saved order of tied slots.
 * With `blanksLast`, turns that never got a score follow every entered one, even a negative one.
 * Boards recorded before that rule keep their order on replay. */
export function sortedInitiativeOrder(state: DnD5eEncounterState, blanksLast = false): number[] {
  const board = rosterState(state);
  if (blanksLast) return expandedOrder(openingTurns(board).map(turn => turn.slot));
  return expandedOrder(turnSlots(board).sort((a, b) => b.initiative - a.initiative));
}

/** The next slot's representative for the GM dock, including a queued Act next at round end. */
export function nextActorId(board: DnD5eEncounterState | DnD5eEncounter): number | undefined {
  const state = "entityStates" in board ? board : { ...board, entityStates: board.entities };
  return scheduledSuccessor(rosterState(state))?.memberIds[0];
}
