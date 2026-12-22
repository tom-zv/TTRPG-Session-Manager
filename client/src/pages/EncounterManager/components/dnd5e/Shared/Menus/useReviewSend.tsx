import type { ReactNode } from "react";
import type { MembershipRequest } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { DraftDoubt, useBoardDraft, type Doubt } from "../useBoardDraft.js";
import { sharingHolds, type SharingBoard } from "./sharedTurns.js";
import { SendFailure, type useRosterSend } from "./useRosterSend.js";

/** How a review is sent: in preparation from the board it was opened on, in play from the board shown. */
export interface Sending {
  prep?: { send: ReturnType<typeof useRosterSend>; onLatest: (ids: readonly number[]) => void };
  live?: { held: boolean; told?: string; startOver: (doubt: Doubt) => void; done: () => void;
    apply: (version: number, commands: MembershipRequest[]) => Promise<boolean> };
}

export function useReviewSend({ prep, live }: Sending, board: SharingBoard, review: { outcome: (board: SharingBoard) => unknown; moved: boolean; ids: readonly number[] }): {
  held: boolean; send: (command: MembershipRequest) => void; notice: ReactNode; edited: () => void;
} {
  const draft = useBoardDraft<SharingBoard, MembershipRequest>({
    board, offline: !!live?.held, outcome: review.outcome, holds: sharingHolds, moved: !!live && review.moved,
    startOver: doubt => live?.startOver(doubt), done: () => live?.done(), apply: async (version, commands) => !!live && live.apply(version, commands),
  });
  if (live) return { held: draft.held, send: command => void draft.send([command]), notice: <DraftDoubt draft={draft} told={live.told} />, edited: draft.edited };
  return { held: !!prep?.send.busy, send: command => { if (!prep?.send.busy) void prep?.send.send([command]); },
    notice: prep && <SendFailure send={prep.send} onLatest={() => prep.onLatest(review.ids)} />, edited: () => undefined };
}
