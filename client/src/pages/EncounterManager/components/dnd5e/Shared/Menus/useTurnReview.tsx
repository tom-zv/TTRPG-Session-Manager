import { useEffect, useState } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { SharedTurnDialog } from "./SharedTurnDialog.js";
import type { PrepFacts, SharedTurnRequest } from "./sharedTurns.js";

/** The review of who shares a turn, opened from a roster's menus. It belongs to the roster rather than to a
 * row, so it keeps its text while others change or empty the board under it. */
export function useTurnReview({ encounter, facts, actions, held = false, rowOf, applied }: {
  encounter: DnD5eEncounter | undefined;
  facts?: PrepFacts;
  actions: DnD5eEncounterActions;
  /** The board cannot be changed now. */
  held?: boolean;
  /** What takes focus for a combatant once an accepted change has rebuilt its row. */
  rowOf: (instanceId: number) => HTMLElement | null | undefined;
  applied?: () => void;
}) {
  const [review, setReview] = useState<{ request: SharedTurnRequest; opened: number }>();
  const [refocus, setRefocus] = useState<number>();
  const version = encounter?.version;
  useEffect(() => {
    if (refocus === undefined || review) return;
    const timer = setTimeout(() => {
      const row = rowOf(refocus);
      if (!row) return;
      if (document.activeElement === document.body || !document.activeElement) row.focus();
      setRefocus(undefined);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rowOf only reads the page when it runs
  }, [refocus, review, version]);
  return {
    share: (request: SharedTurnRequest) => setReview({ request, opened: Date.now() }),
    dialog: review && encounter && <SharedTurnDialog key={review.opened} request={review.request} encounter={encounter} facts={facts} actions={actions} held={held}
      cancel={() => setReview(undefined)} applied={() => {
        setRefocus(review.request.memberIds[0] ?? encounter.roster?.groups.find(group => group.id === review.request.groupId)?.memberIds[0]);
        setReview(undefined);
        applied?.();
      }} />,
  };
}
