import type { PcCatalogBranch } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureChoice } from "shared/DTO/pcSheets/types.js";

// ─── Effects of one alternative of a group ────────────────────────────────────
// An effect only one answer gives names that answer at the end of its mark: `effect.walking=climb|aspect:panther`. The
// answer's change or removal takes the mark (`pcReconcileTraits`), with nothing to look up. A reader drops the ending.

const BRANCH_END = "|";
/** The effects an alternative can give. No other mark is read for an ending. */
const BRANCHED = /^effect\.(?:walking|change|unarmed|speedBonus|saveSwap)=/;

/** `mark`, an `effect.` mark, given by one alternative. Without a branch it is the option's own. */
export const pcBranchedMark = (mark: string, branch: PcCatalogBranch | undefined): string =>
  branch ? `${mark}${BRANCH_END}${encodeURIComponent(branch.groupId)}:${encodeURIComponent(branch.alternativeId)}` : mark;

/** The mark without the alternative it names. */
export const pcPlainMark = (mark: string): string => {
  const at = mark.lastIndexOf(BRANCH_END);
  return at < 0 || !BRANCHED.test(mark) ? mark : mark.slice(0, at);
};

/** Whether the mark is some alternative's. */
export const isPcBranchedMark = (mark: string): boolean => pcPlainMark(mark) !== mark;

/**
 * Whether the owner's answers still select the alternative a mark names. True for a mark that names none. The first answer
 * to the question counts: a request's own comes before the saved one it changes.
 */
export function pcMarkSelected(mark: string, answers: readonly PcFeatureChoice[]): boolean {
  if (!isPcBranchedMark(mark)) return true;
  const [groupId, alternativeId] = mark.slice(mark.lastIndexOf(BRANCH_END) + 1).split(":").map(decodeURIComponent);
  return pcBranchSelected({ groupId, alternativeId }, answers);
}

export function pcBranchSelected({ groupId, alternativeId }: PcCatalogBranch, answers: readonly PcFeatureChoice[]): boolean {
  return answers.find(({ key }) => key === `branch.${groupId}`)?.selections[0]?.key === alternativeId;
}
