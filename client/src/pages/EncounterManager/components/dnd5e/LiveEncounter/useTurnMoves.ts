import { useCallback, useRef, useState } from "react";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";

/** Which turn a board is in. Undoing an advance brings the same one back. */
export const turnKey = (board: RosterState) => {
  const { occurrence } = board.roster.schedule;
  return [board.currentRound, occurrence?.id ?? board.turnGeneration, currentSlot(board)?.id].join("/");
};

/**
 * Counts how often this page knows the turn to have moved, also when it came back before anything was drawn. A board
 * read whole can hide moves: there another generation counts as one. Between two boards without such a gap it does
 * not, because undoing a burial raises the generation as well.
 */
export function useTurnMoves(scope: string | undefined) {
  const [moves, setMoves] = useState(0);
  const known = useRef(0);
  const last = useRef<{ scope: string; turn: string; generation: number }>(undefined);
  const receive = useCallback((state: DnD5eEncounterState, operation?: EncounterOperation<DnD5eEncounterEvent>) => {
    if (!scope) return;
    const before = last.current?.scope === scope ? last.current : undefined;
    if (state.phase !== "running") {
      last.current = undefined;
      return;
    }
    const live = rosterState(state), turn = turnKey(live), generation = live.turnGeneration;
    last.current = { scope, turn, generation };
    if (before && (before.turn !== turn || (!operation && before.generation !== generation))) setMoves(++known.current);
  }, [scope]);
  /** The count by now, for a request that waited while boards came in. */
  const latest = useCallback(() => known.current, []);
  return { moves, latest, receive };
}
