import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";

/** Only what an ordinary reaction cast can change. Never store whole sheets in history. */
export interface ReactionCast {
  build: number;
  mage?: { before?: PcPlayState["mageCast"]; after?: PcPlayState["mageCast"] };
  recall?: { before?: PcPlayState["spellRecall"]; after: NonNullable<PcPlayState["spellRecall"]> };
}

export function reactionCast(before: PcPlayState, after: PcPlayState, build: number): ReactionCast | undefined {
  const mage = sameJson(before.mageCast, after.mageCast) ? undefined : { before: before.mageCast, after: after.mageCast };
  const recall = after.spellRecall && !sameJson(before.spellRecall, after.spellRecall)
    ? { before: before.spellRecall, after: after.spellRecall } : undefined;
  return recall || mage ? { build, recall, mage } : undefined;
}

/** A newer roll wins. Replaying the original roll never draws another die.
 * The pool planner separately verifies current counts, stamps and retained payments. */
export function reverseReactionCasts(play: PcPlayState, build: number, casts: readonly ReactionCast[], redo: boolean) {
  const [from, to] = redo ? ["before", "after"] as const : ["after", "before"] as const;
  for (const cast of casts) {
    if (cast.build !== build) continue;
    if (cast.mage && sameJson(play.mageCast, cast.mage[from])) {
      play = { ...play, mageCast: cast.mage[to] };
      if (!play.mageCast) delete play.mageCast;
    }
    if (cast.recall && sameJson(play.spellRecall, cast.recall[from])) {
      play = { ...play, spellRecall: cast.recall[to] };
      if (!play.spellRecall) delete play.spellRecall;
    }
  }
  return play;
}
