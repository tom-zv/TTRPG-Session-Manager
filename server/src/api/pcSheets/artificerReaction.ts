import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";

type Decision = Pick<ArtificerState, "classId" | "cast" | "last">;
export interface ArtificerReaction {
  build: number;
  before?: Decision;
  after: Decision;
}

function decision({ classId, cast, last }: ArtificerState): Decision {
  return { classId, cast, last };
}

/** Private reaction history. Include an at-will or retained-slot cast even when no pool moved. */
export function artificerReaction(before: PcPlayState, after: PcPlayState, build: number): ArtificerReaction | undefined {
  if (!after.artificer?.cast || sameJson(before.artificer?.cast, after.artificer.cast)) return;
  return { build, before: before.artificer && decision(before.artificer), after: decision(after.artificer) };
}

/** Actions are already in reversal order. Keep a newer cast, independently updated messages and all unrelated workshop state. */
export function restoreArtificerReactions(play: PcPlayState, build: number, casts: readonly ArtificerReaction[], redo: boolean) {
  for (const change of casts) {
    if (change.build !== build) continue;
    const from = redo ? change.before : change.after;
    const to = redo ? change.after : change.before;
    const state = play.artificer;
    if ((state && state.classId !== change.after.classId) || !sameJson(state?.cast, from?.cast)) continue;
    const restored: ArtificerState = { ...state, classId: change.after.classId };
    if (to?.cast) restored.cast = to.cast;
    else delete restored.cast;
    if (state?.last === from?.last) {
      if (to?.last) restored.last = to.last;
      else delete restored.last;
    }
    play = { ...play };
    if (!to && Object.keys(restored).length === 1) delete play.artificer;
    else play.artificer = restored;
  }
  return play;
}
