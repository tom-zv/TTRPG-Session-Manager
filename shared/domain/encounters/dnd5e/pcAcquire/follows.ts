import type { PcCatalogLinkedOption, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature } from "shared/DTO/pcSheets/types.js";
import { isLinkedChoice, visibleTargets } from "./branches.js";
import { CLASS_FEATURE_KINDS, same } from "./origins.js";

// ─── One answer, several features ─────────────────────────────────────────────
// Storm Soul and Raging Storm are "based on the environment you chose for your Storm Aura". The later feature lists its
// own Desert, Sea and Tundra, and mentions the earlier one (as that one mentions it): its pick is the target named as the
// earlier feature's saved answer, never a second question. An answer given on its own before the link existed stays.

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

/**
 * The one target each of the option's choices takes from the answer it follows, by choice key. A choice is left out, and
 * asked as any other, while that answer is open or names nothing the choice lists and shows. `classId`: the class that
 * holds the option, whose own answer it follows.
 */
export function pcFollowedPicks(option: Follower, build: Pick<PcBuild, "features">, classId?: PcClassId): Map<string, PcCatalogLinkedOption> {
  const answers = heldAs(build, mentioned(option, -1), classId).flatMap(feature => feature.choices.flatMap(choice => choice.selections.map(pick => pick.label)));
  return new Map(answers.length === 0 ? [] : option.choices.flatMap(choice => {
    if (!isLinkedChoice(choice) || choice.branch || choice.count !== 1) return [];
    const targets = visibleTargets(choice).filter(target => answers.some(label => same(label, target.name)));
    return targets.length === 1 ? [[choice.key, targets[0]] as const] : [];
  }));
}

/** The held features whose picks may follow this option's answer. */
export const pcFollowers = (option: Follower, build: Pick<PcBuild, "features">, classId?: PcClassId): PcFeature[] => heldAs(build, mentioned(option, 1), classId);
