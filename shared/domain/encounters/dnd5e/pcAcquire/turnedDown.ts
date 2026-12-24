import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireLine, PcBuild, PcClassId, PcFeatureId, PcOriginRef, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcHeldFeatSources } from "./casting.js";
import { pcSpeciesLineageIds } from "./lineage.js";
import { PC_AWARD_MARK } from "./marks.js";
import {
  ownerFeature, type PcAcquireContext, pcFamilyPickIds, pcOriginAt, pcPickedLine, type PcTrainingOwner, pcTrainingOwners, parsePcOriginRef,
} from "./origins.js";
import { resolveAcquirePlan } from "./plan.js";
import { pcReplacesTyped } from "./traits.js";

// ─── What an Update can still add ─────────────────────────────────────────────
// The review of an Update lists the lines of a held origin's plan that the character lacks. They start ticked, except
// the ones the player turned down (`pcTurnedDownMark`). The server judges and marks the same lines.

/** The other options a held origin's plan reads: its picks, a class's subclass, a species' lineages and the feats another one follows. */
export function pcReviewOptionIds(option: PcCatalogOptionDetail, ref: PcOriginRef, build: PcBuild): number[] {
  const subclass = option.kind === "class" ? build.classes.find(entry => `class:${entry.id}` === ref)?.subclass?.catalogId : undefined;
  return [...new Set([
    ...pcFamilyPickIds(option, ownerFeature(build, ref)?.choices ?? []),
    ...(subclass === undefined ? [] : [subclass]),
    ...(option.kind === "species" ? pcSpeciesLineageIds(option, build) : []),
    ...pcHeldFeatSources(option, build),
  ])];
}

/** The plan a review of the held origin `ref` reads. `options`: the ones `pcReviewOptionIds` names. */
export function pcReviewLines(
  option: PcCatalogOptionDetail, ref: PcOriginRef, { build, ...context }: Pick<PcAcquireContext, "build" | "entity" | "options" | "leftOut">,
): PcAcquireLine[] {
  const { kind, id } = parsePcOriginRef(ref);
  return resolveAcquirePlan(option, {
    build, ...context, characterLevel: Math.max(1, build.classes.reduce((sum, entry) => sum + entry.level, 0)),
    ...(kind === "class" || kind === "subclass" ? { classId: id as PcClassId } : {}),
    ...(kind === "feature" ? { featureId: id as PcFeatureId } : {}),
  }).lines;
}

/** Whether an Update can still add the line: missing, and waiting for no answer. */
export const isPcMissingLine = (option: PcCatalogOptionDetail, line: PcAcquireLine): boolean =>
  !!line.apply && !line.alreadyPresent && !line.unticked && line.key !== `${option.id}:feature:${option.id}`;

/**
 * Which of the lines an Update can add to `sheet`, read as it is before that Update, its review starts unticked: the ones
 * turned down, and the ones that would replace a value the player typed (`pcReplacesTyped`).
 */
export const pcUntickedLines = (
  { build, entity, turnedDownLines }: Pick<PcSheet, "build" | "entity" | "turnedDownLines">, ref: PcOriginRef, option: PcCatalogOptionDetail, lines: readonly PcAcquireLine[],
): Set<string> => new Set([
  ...turnedDownLines?.[ref] ?? [], ...lines.flatMap(({ key, apply }) => apply && pcReplacesTyped({ build, entity }, ref, option, apply) ? [key] : []),
]);

/** What a player deletes from the sheet itself. */
const DELETED_KINDS: readonly PcAcquireLine["kind"][] = ["spell", "spellSource", "pool", "skill", "save", "training"];

/**
 * Which of an owner's lines, held in `stored` and missing from `build`, a save took away by hand. What went with another
 * owner, or by taking a level back, did not. What goes with a feature deleted by hand (its counter) goes by hand too, for
 * the owner that grants that feature.
 */
export function pcRemovedByHand(stored: PcBuild, build: PcBuild): (option: PcCatalogOptionDetail, ref: PcOriginRef, lost: readonly PcAcquireLine[]) => PcAcquireLine[] {
  if (stored.classes.some(was => (build.classes.find(entry => entry.id === was.id)?.level ?? 0) < was.level)) return () => [];
  const left = pcTrainingOwners(stored).filter(({ ref, origin }) => origin.catalogId !== undefined && pcOriginAt(build, ref)?.catalogId !== origin.catalogId);
  const gone = new Set<string>(left.map(owner => owner.ref));
  /** Gone with every owner that gave it. */
  const followed = ({ ref, origin }: PcTrainingOwner) => {
    const from = ownerFeature(stored, ref)?.from?.ref;
    const givers = from ? [from] : (origin.applied ?? []).flatMap(mark => mark.startsWith(PC_AWARD_MARK) ? [mark.slice(PC_AWARD_MARK.length)] : []);
    return givers.length > 0 && givers.every(giver => gone.has(giver));
  };
  const removed = left.filter(owner => !followed(owner));
  return (option, ref, lost) => {
    /** A held pick counts for the pick line of its own choice alone. It also stood for what an owner grants outright. */
    const deleted = lost.filter(({ key, apply }) => apply?.kind === "feature" && removed.some(owner => {
      const from = ownerFeature(stored, owner.ref)?.from;
      const picked = pcPickedLine(option.id, key, apply.optionId);
      return owner.origin.catalogId === apply.optionId && (!from || !picked || (from.ref === ref && picked.choice === from.choice));
    }));
    const targets = new Set(deleted.flatMap(({ apply }) => apply?.kind === "feature" ? [apply.optionId] : []));
    const otherLeft = removed.some(({ origin }) => !targets.has(origin.catalogId!));
    return lost.filter(line => deleted.includes(line) || (!otherLeft && DELETED_KINDS.includes(line.kind)));
  };
}
