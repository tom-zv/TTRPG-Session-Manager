import type { PcCatalogLinkedOption, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureChoiceSelection } from "shared/DTO/pcSheets/types.js";
import { isLinkedChoice, pcBranchChoices, visibleTargets } from "./branches.js";
import { CLASS_FEATURE_KINDS, same } from "./origins.js";

// ─── One answer, several features ─────────────────────────────────────────────
// Storm Soul and Raging Storm are "based on the environment you chose for your Storm Aura". The later feature lists its
// own Desert, Sea and Tundra, and mentions the earlier one (as that one mentions it): its pick is the target named as the
// earlier feature's saved answer, never a second question. An answer given on its own before the link existed stays.
// Perfected Armor follows the armor model the same way, by a pick or by the package its counters belong to.

type Follower = Pick<PcCatalogOptionDetail, "kind" | "level" | "references" | "choices">;

/** The class features an option mentions, at an earlier (`-1`) or a later (`1`) level than its own. */
function mentioned(option: Follower, side: -1 | 1): Set<number> {
  const { level } = option;
  if (level === undefined || !CLASS_FEATURE_KINDS.includes(option.kind)) return new Set();
  return new Set(option.references.flatMap(({ relation, option: target }) => relation === "mention" && CLASS_FEATURE_KINDS.includes(target.kind)
    && target.level !== undefined && Math.sign(target.level - level) === side ? [target.id] : []));
}

/** Held copies of these options, of one class when it is known. A copy without a class link counts for every class. */
const heldAs = (build: Pick<PcBuild, "features">, ids: ReadonlySet<number>, classId: PcClassId | undefined) =>
  build.features.filter(({ source, classId: of }) => source.catalogId !== undefined && ids.has(source.catalogId)
    && (classId === undefined || of === undefined || of === classId));

/** What the features an option mentions at an earlier level were answered, one label per pick. */
function followedLabels(option: Follower, build: Pick<PcBuild, "features">, classId?: PcClassId): (name: string) => boolean {
  const answers = heldAs(build, mentioned(option, -1), classId).flatMap(feature => feature.choices.flatMap(choice => choice.selections.map(pick => pick.label)));
  return name => answers.some(label => same(label, name));
}

/**
 * The one target each of the option's choices takes from the answer it follows, by choice key. A choice is left out, and
 * asked as any other, while that answer is open or names nothing the choice lists and shows. `classId`: the class that
 * holds the option, whose own answer it follows.
 */
export function pcFollowedPicks(option: Follower, build: Pick<PcBuild, "features">, classId?: PcClassId): Map<string, PcCatalogLinkedOption> {
  const named = followedLabels(option, build, classId);
  return new Map(option.choices.flatMap(choice => {
    if (!isLinkedChoice(choice) || choice.branch || choice.count !== 1) return [];
    const targets = visibleTargets(choice).filter(target => named(target.name));
    return targets.length === 1 ? [[choice.key, targets[0]] as const] : [];
  }));
}

/** The alternative each package question of the option takes from the answer it follows, named like it, by question key. */
export function pcFollowedPackages(option: PcCatalogOptionDetail, build: Pick<PcBuild, "features">, classId?: PcClassId): Map<string, PcFeatureChoiceSelection> {
  const named = followedLabels(option, build, classId);
  return new Map(pcBranchChoices(option).flatMap(choice => {
    const values = choice.kind === "proficiency" ? choice.values.filter(value => named(value.label)) : [];
    return values.length === 1 ? [[choice.key, { key: values[0].value, label: values[0].label }] as const] : [];
  }));
}

/** Later features that may need this answer during the same level-up. */
export const pcFollowerIds = (option: Follower) => mentioned(option, 1);

/** The held features whose picks may follow this option's answer. */
export const pcFollowers = (option: Follower, build: Pick<PcBuild, "features">, classId?: PcClassId): PcFeature[] => heldAs(build, pcFollowerIds(option), classId);
