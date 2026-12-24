import { turnSlots } from "./combat/turnSlots.js";
import { openingTurns } from "./combat/openingOrder.js";
import type { RosterState, TurnSlot } from "./combat/rosterTypes.js";

/** Start combat in descending initiative, retaining the saved order of tied positions.
 * With `blanksLast`, turns that never got a score follow every entered one, even a negative one.
 * Boards recorded before that rule keep their order on replay. */
export function openingSlots(board: RosterState, blanksLast = false): TurnSlot[] {
  if (blanksLast) return openingTurns(board).map(turn => turn.slot);
  return turnSlots(board).sort((a, b) => b.initiative - a.initiative);
}
