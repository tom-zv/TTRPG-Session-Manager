// The rules live in pcAcquire/. This file only passes their public names on until every importer names its module.
export {
  isPcBuildOriginRef, isPcOriginKind, parsePcOriginRef, PC_KIND_CATEGORY, type PcAcquireContext, pcAcquireOwner, pcBuildOrigin, pcBuildOrigins,
  pcCatalogOrigin, pcCatalogParagraphs, pcGrantClassId, pcNewBuildOrigin, pcOriginAt, pcOwningClassId, type PcTrainingOwner, pcTrainingOwnerIds,
  pcTrainingOwners, pcWithOriginAnswers, pcWithoutOriginAnswers,
} from "./pcAcquire/origins.js";
export {
  isPcOwnershipMark, isPcPriorMarkOf, PC_ASIDE_MARK, PC_AWARD_MARK, PC_CLAIM_MARK, PC_GRANT_MARK, PC_PRIOR_MARK, PC_RANK_MARK, PC_REPLACED_MARK,
  PC_SHARE_MARK, PC_SUBCLASS_MARK, pcAsideMark, pcAsideOf, pcClaimedTraining, pcGrantMark, pcGrantMarks, pcLineMark, pcObsoleteGrantMarks, pcPriorRanks,
  pcPriorTraining, type PcReleasedLines, pcShareMark, pcTrainingMark, pcUnownedLines, pcWithCarriedRanks, pcWithOptionMarks, pcWithoutOwnerMarks,
  pcWithOwnershipMarks, pcWithReleasedLines, pcWithShareMarks,
} from "./pcAcquire/marks.js";
export { pcCostPools, pcManualClassPool, pcSubclassMarkOf, pcWithFeatureMarks, withoutLostPoolLinks, withoutPoolLinks } from "./pcAcquire/pools.js";
export {
  isPcBranchChoice, isPcToolChoice, PC_BRANCH_CHOICE, pcBackgroundGrantCounts, pcBranchChoices, pcChoiceDefinition, pcChoiceReplacedByCustom,
  pcCustomPartIssue, pcInSelectedBranch, pcReplacedByCustom, pcSelectedBranches,
} from "./pcAcquire/branches.js";
export { PC_LINEAGE_DEPTH, pcLineageChain, pcOffersLineage, pcParentGrants, pcSelectedLineages, pcSpeciesLineageIds } from "./pcAcquire/lineage.js";
export { pcCastingListIds, pcChoiceBranch, pcClassSpellSources, pcDragonmarkSources, pcFeatureChoiceAnswered, pcSiblingNamedSpells } from "./pcAcquire/casting.js";
export { pcAcquireChoices, pcExpertiseOffers, pcExpertiseSkillOf, pcExpertiseSkills, pcOpenSubstitutes, pcSubstitutesForReview } from "./pcAcquire/choices.js";
export { type PcPickNowGranted, pcPicksNowGranted, pcProgressionGrantIds, pcReconcileSpellGrants, pcWithoutLostPicks } from "./pcAcquire/grants.js";
export { pcAcceptedTraits, pcAcquireEntity, pcDefenseValue, pcHasDefense, pcReconcileTraits, pcTraitLabel, sensePattern } from "./pcAcquire/traits.js";
export { pcAbilityAward, pcAbilityIssue, pcReleaseAbilityAnswers, pcReleaseIncreaseMarks, type PcScoreDecrease, pcStandardIncreaseMarks } from "./pcAcquire/scores.js";
export { pcTrainingClaims, resolveAcquirePlan } from "./pcAcquire/plan.js";
export { detachRemovedClasses, pcWithoutLostArmorFormula, refreshPcOrigin, withoutFeature } from "./pcAcquire/refresh.js";
export { pcDisplacedBranchKeys, pcDisplacedFeatures, pcWithLineageReplacement, pcWithoutDisplacedBranches } from "./pcAcquire/replacements.js";
export { applyPcBackgroundCustom, NO_OTHER_GRANTS, pcBackgroundCustomTakes, pcOtherGrantIds, pcOtherGrants, type PcOtherGrants, withoutPcBackgroundCustom } from "./pcAcquire/background.js";
export { applyAcquireLines, type PcAcquireData } from "./pcAcquire/apply.js";
