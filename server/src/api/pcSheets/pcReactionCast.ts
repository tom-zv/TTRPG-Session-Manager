import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { WizardState } from "shared/DTO/pcSheets/wizard.js";
import { withWizard } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { sameJson } from "shared/domain/sameJson.js";

/** Only the decisions an ordinary reaction cast can change. Never store whole sheets in history. */
export function castDecisions({ classId, cast, illusions, prepare, cantrip, mastery, scrivener, awaken, stoneReady, volumes, lastVolume, alteration, memory, bead, overchannel }: WizardState) {
  // A cast can end the Libram's semblance or close an unclaimed offer. Keep written pages out of history.
  const timed = volumes?.flatMap(({ rowId, semblance, offeredHp }) => semblance || offeredHp ? [{ rowId, semblance, offeredHp }] : []);
  return { classId, cast, illusions, prepare, cantrip, mastery, scrivener, awaken, stoneReady, lastVolume, alteration, memory, bead, overchannel, timed: timed?.length ? timed : undefined };
}

type Decision = ReturnType<typeof castDecisions>;

export interface ReactionCast {
  build: number;
  mage?: { before?: PcPlayState["mageCast"]; after?: PcPlayState["mageCast"] };
  recall?: { before?: PcPlayState["spellRecall"]; after: NonNullable<PcPlayState["spellRecall"]> };
  wizards: { before: Decision; after: Decision }[];
}

const forWizard = (play: PcPlayState, { classId }: Pick<WizardState, "classId">) => play.wizards?.find(state => state.classId === classId) ?? { classId };

export function reactionCast(before: PcPlayState, after: PcPlayState, build: number): ReactionCast | undefined {
  const mage = sameJson(before.mageCast, after.mageCast) ? undefined : { before: before.mageCast, after: after.mageCast };
  const recall = after.spellRecall && !sameJson(before.spellRecall, after.spellRecall)
    ? { before: before.spellRecall, after: after.spellRecall } : undefined;
  const ids = new Set([...before.wizards ?? [], ...after.wizards ?? []].map(state => state.classId));
  const wizards = [...ids].flatMap(classId => {
    const from = castDecisions(forWizard(before, { classId }));
    const to = castDecisions(forWizard(after, { classId }));
    return sameJson(from, to) ? [] : [{ before: from, after: to }];
  });
  return recall || mage || wizards.length ? { build, recall, mage, wizards } : undefined;
}

/** A newer roll or decision wins. Replaying the original roll never draws another die.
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
    for (const change of cast.wizards) {
      const current = forWizard(play, change[from]);
      if (!sameJson(castDecisions(current), change[from])) continue;
      // Project missing stored fields back to undefined so a reversal can also clear them.
      const { timed, ...restore } = change[to];
      const volumes = current.volumes?.map(row => {
        const original = timed?.find(held => held.rowId === row.rowId);
        return { ...row, semblance: original?.semblance, offeredHp: original?.offeredHp };
      });
      play = withWizard(play, { ...current, ...castDecisions(restore), volumes });
    }
  }
  return play;
}
