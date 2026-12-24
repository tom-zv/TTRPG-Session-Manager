import type { PcCatalogLinkedOption, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureId, PcOriginRef, PcSheet } from "shared/DTO/pcSheets/types.js";
import { asiFeatLevel, PC_OUTSIDE_PREFIX } from "../pcLevels.js";
import { pcMayRepeat } from "../pcRepeats.js";
import { PC_AWARD_MARK } from "./marks.js";
import { pcOriginAt, pcPickAncestors, pcPickedFrom, pcPickIsFeature, pcWithoutPickLink } from "./origins.js";

// ─── A feat several owners give ───────────────────────────────────────────────
// A feat that cannot repeat is held once, so the Human's Tough is the Farmer's and the one of Lessons of the First Ones
// too. The copy names one of them; when that one goes, another that still gives the feat takes the copy over.

/** What a species or background gives outright. */
export const GIVEN = new Set(["grant", "feature", "progression"]);

/** The answer or grant a copy was acquired for: its pick's owner, or the one its `award.` mark names. */
export const pcCopyOwner = ({ from, source }: Pick<PcFeature, "from" | "source">): string | undefined =>
  from?.ref ?? source.applied?.find(mark => mark.startsWith(PC_AWARD_MARK))?.slice(PC_AWARD_MARK.length);

/** The species or background whose printed grant a copy is, by its mark. */
export const pcPrintingOrigin = (feature: PcFeature): "species" | "background" | undefined =>
  feature.from ? undefined : (["species", "background"] as const).find(ref => pcCopyOwner(feature) === ref);

/** The same in its build, where a background's Another feat is the background's. */
const ownerIn = (build: Pick<PcBuild, "background">, feature: PcFeature): string | undefined =>
  pcCopyOwner(feature) ?? (build.background?.custom?.feat === feature.id ? "background" : undefined);

/** A feat taken for an ability improvement or outside a choice's list: its ID is the record of that decision, so no other answer shares it. */
const recordsDecision = ({ id }: Pick<PcFeature, "id">) => asiFeatLevel(id) !== undefined || id.startsWith(PC_OUTSIDE_PREFIX);

/** Whether the build holds a copy that counts for any answer naming this feat, which cannot repeat. */
export const pcHoldsSharedFeat = (build: Pick<PcBuild, "features">, catalogId: number): boolean =>
  build.features.some(feature => feature.source.catalogId === catalogId && !recordsDecision(feature));

/** The owner that takes a copy over: the choice it answers there, or none for a printed grant and for the background's Another feat (`custom`). */
export interface PcFeatHeir { ref: PcOriginRef; choice?: string; custom?: true }

type FeatTarget = Pick<PcCatalogLinkedOption, "name" | "repeatable">;
type Options = ReadonlyMap<number, PcCatalogOptionDetail>;

/** The option a feature links, as far as it can be read. */
export const pcFeatTarget = (options: Options, { source }: PcFeature): FeatTarget | undefined => {
  const detail = options.get(source.catalogId ?? -1);
  return detail && { name: detail.name, repeatable: detail.metadata.repeatable };
};

/** Whether `feature`, a held feat whose own owner goes, is one for another owner to take over: it cannot repeat, and no other copy stays. */
function isShared(build: PcBuild, feature: PcFeature, target: FeatTarget | undefined, goes: (ref: PcOriginRef) => boolean, owner: string | undefined): boolean {
  const { catalogId } = feature.source;
  return catalogId !== undefined && owner !== undefined && feature.category === "feat" && !feature.extra && target !== undefined && !pcMayRepeat(target)
    && !recordsDecision(feature)
    && !build.features.some(entry => entry.id !== feature.id && entry.source.catalogId === catalogId && !recordsDecision(entry) && !goes(`feature:${entry.id}`));
}

const answerNaming = (answers: PcFeature["choices"] | undefined, catalogId: number | undefined) =>
  answers?.find(choice => choice.selections.some(pick => pick.catalogId !== undefined && pick.catalogId === catalogId));

/**
 * The owner that also gives `feature`, a held feat whose own owner goes: a species, background, feat or optional feature whose
 * stored answer names it, or a species or background that prints it. A background whose Another feat stands for both gives only that one.
 * None while another copy stays. `target` says whether the feat repeats; one that does has a copy per source and is never
 * handed over. `goes`: the owners and features (`feature:<id>`) that go too. An owner hidden from the viewer still shows its answers.
 */
export function pcFeatHeir(
  build: PcBuild, feature: PcFeature, target: FeatTarget | undefined, goes: (ref: PcOriginRef) => boolean, options: Options,
  owner = ownerIn(build, feature),
): PcFeatHeir | undefined {
  const { catalogId } = feature.source;
  if (!isShared(build, feature, target, goes, owner)) return undefined;
  for (const ref of ["species", "background"] as const) {
    const origin = build[ref];
    if (!origin || owner === ref || goes(ref)) continue;
    if (origin.custom?.feat === feature.id) return { ref, custom: true };
    if (origin.custom?.feat !== undefined) continue;
    const answer = answerNaming(origin.choices, catalogId);
    if (answer) return { ref, choice: answer.key };
    if (origin.catalogId === undefined) continue;
    const option = options.get(origin.catalogId);
    const offered = option?.choices.some(choice => "options" in choice && choice.options.some(entry => entry.id === catalogId));
    if (!offered && option?.references.some(({ relation, option: given }) => GIVEN.has(relation) && given.id === catalogId)) return { ref };
  }
  for (const entry of build.features) {
    const ref = `feature:${entry.id}` as const;
    const answer = entry.id !== feature.id && owner !== ref && !goes(ref) ? answerNaming(entry.choices, catalogId) : undefined;
    const kind = answer && (options.get(entry.source.catalogId ?? -1)?.kind ?? (entry.category === "feat" ? "feat" : undefined));
    // A class feature's pick of a feat stays its answer and never makes a copy.
    if (answer && kind && pcPickIsFeature(kind, "feat")) return { ref, choice: answer.key };
  }
  return undefined;
}

/**
 * Whether an owner hidden from the viewer (`states`, `PcSheet.catalogStates`) may be the one that takes `feature` over, where
 * `pcFeatHeir` finds none: a species or background that can print it, or a feature whose answer names it. Only the server can tell.
 */
export function pcMayHaveUnseenHeir(
  build: PcBuild, feature: PcFeature, target: FeatTarget | undefined, goes: (ref: PcOriginRef) => boolean, states: PcSheet["catalogStates"],
  owner = ownerIn(build, feature),
): boolean {
  if (!isShared(build, feature, target, goes, owner)) return false;
  const unseen = (ref: PcOriginRef, catalogId: number | undefined) => catalogId === undefined && states?.[ref] !== undefined && owner !== ref && !goes(ref);
  return (["species", "background"] as const).some(ref => build[ref] !== undefined && build[ref].custom?.feat === undefined && unseen(ref, build[ref].catalogId))
    || build.features.some(entry => entry.id !== feature.id && unseen(`feature:${entry.id}`, entry.source.catalogId)
      && answerNaming(entry.choices, feature.source.catalogId) !== undefined);
}

/** The options `pcFeatHeir` reads for these features, and for the ones held for their picks. */
export function pcHeirOptionIds(build: PcBuild, going: readonly PcFeature[]): number[] {
  const feats = new Set(going.flatMap(feature => [feature, ...pcPickedFrom(build, feature.id).gone, ...pcPickedFrom(build, feature.id).kept])
    .flatMap(({ category, source }) => category === "feat" ? source.catalogId ?? [] : []));
  if (!feats.size) return [];
  const naming = build.features.filter(({ choices }) => choices.some(answer => answer.selections.some(pick => feats.has(pick.catalogId ?? -1))));
  return [...new Set([...feats, ...[build.species, build.background, ...naming.map(({ source }) => source)].flatMap(origin => origin?.catalogId ?? [])])];
}

/** A copy of the feature without the mark of what printed it. */
export function pcWithoutAward(feature: PcFeature): PcFeature {
  const applied = feature.source.applied?.filter(mark => !mark.startsWith(PC_AWARD_MARK));
  const next: PcFeature = { ...feature, source: { ...feature.source, applied } };
  if (!applied?.length) delete next.source.applied;
  return next;
}

/** The copy as its new owner's, with its ID, answers and text. A level or class it was gained with was the old owner's. */
export function pcHandedOver(feature: PcFeature, { ref, choice, custom }: PcFeatHeir): PcFeature {
  const next = pcWithoutAward(feature);
  if (choice === undefined && !custom) next.source.applied = [...next.source.applied ?? [], PC_AWARD_MARK + ref];
  for (const field of ["from", "level", "acquiredAtLevel", "classId"] as const) delete next[field];
  return choice === undefined ? next : { ...next, from: { ref, choice } };
}

const withHeir = (build: PcBuild, id: string, heir: PcFeatHeir): PcBuild =>
  ({ ...build, features: build.features.map(feature => feature.id === id ? pcHandedOver(feature, heir) : feature) });

/**
 * `build` with each feat that would go with `going`, or is one of them, under the owner that still gives it, and which of
 * `going` still go. `held`: only what is held for their picks changes hands, as the player removes these by hand. `unseen`: the
 * feats the save settles (`states`, `pcMayHaveUnseenHeir`), which stay in the build without their pick.
 */
export function pcWithFeatHeirs(
  build: PcBuild, going: readonly PcFeature[], options: Options, { held = false, states }: { held?: boolean; states?: PcSheet["catalogStates"] } = {},
): { build: PcBuild; going: PcFeature[]; unseen: PcFeature[] } {
  const unseen: PcFeature[] = [];
  let left = going.filter(({ id }) => build.features.some(feature => feature.id === id));
  for (;;) {
    const picked = left.map(({ id }) => pcPickedFrom(build, id));
    const gone = new Set<string>([...left, ...picked.flatMap(entry => entry.gone)].map(({ id }) => `feature:${id}`));
    const candidates = new Set([...held ? [] : left.map(({ id }) => id), ...picked.flatMap(entry => [...entry.gone, ...entry.kept]).map(({ id }) => id)]);
    const goes = (ref: PcOriginRef) => gone.has(ref);
    const found = build.features.flatMap(feature => {
      if (!candidates.has(feature.id)) return [];
      const heir = pcFeatHeir(build, feature, pcFeatTarget(options, feature), goes, options);
      return heir || pcMayHaveUnseenHeir(build, feature, pcFeatTarget(options, feature), goes, states) ? [{ feature, heir }] : [];
    })[0];
    if (!found) return { build, going: left, unseen };
    const { feature, heir } = found;
    if (heir) build = withHeir(build, feature.id, heir);
    else {
      unseen.push(feature);
      build = pcWithoutPickLink(build, new Set([feature.id]));
    }
    left = left.filter(({ id }) => id !== feature.id);
  }
}

/**
 * `stored` and `next`, a save of it, with each such copy under its new owner on both sides, so the save compares it with
 * itself. A copy changes hands only when the save keeps it and its owner went, links another option or no longer names it.
 */
export function pcWithHandedOverFeats(stored: PcBuild, next: PcBuild, options: Options): { stored: PcBuild; next: PcBuild } {
  const losing = new Set(pcFeatsLosingOwner(stored, next).map(({ id }) => id as string));
  const unchanged = (ref: PcOriginRef) => pcOriginAt(next, ref)?.catalogId === pcOriginAt(stored, ref)?.catalogId;
  const goes = (ref: PcOriginRef): boolean => {
    const feature = next.features.find(entry => `feature:${entry.id}` === ref);
    if (!feature) return !unchanged(ref);
    return [feature, ...pcPickAncestors(next, feature)].some(({ id, from }) => losing.has(id) || (from?.ref.startsWith("feature:") && !unchanged(from.ref)));
  };
  for (const id of [...losing]) {
    const [held, kept] = [stored, next].map(({ features }) => features.find(feature => feature.id === id)!);
    const heir = pcFeatHeir(next, kept, pcFeatTarget(options, held), goes, options, ownerIn(stored, held));
    if (!heir) continue;
    losing.delete(id);
    [stored, next] = [withHeir(stored, id, heir), withHeir(next, id, heir)];
  }
  return { stored, next };
}

/** The shared copies of `stored` that `next`, a save of it, holds no more, and holds no other copy of: the player deleted the feat. */
export const pcDeletedSharedFeats = (stored: PcBuild, next: PcBuild): PcFeature[] =>
  stored.features.filter(feature => feature.category === "feat" && feature.source.catalogId !== undefined && !recordsDecision(feature)
    && !pcHoldsSharedFeat(next, feature.source.catalogId));

/**
 * `build` without the picks that name one of these deleted feats, whichever owner holds the answer, so each question is open
 * again. Only for a feat that cannot repeat: a copy of any other is one owner's (`pcWithoutLostPicks`). An answer that the
 * background's Another feat stands in for asks nothing, and stays for Reset.
 */
export function pcWithoutDeletedFeatPicks(build: PcBuild, deleted: readonly PcFeature[], options: Options): PcBuild {
  const ids = new Set(deleted.flatMap(feature => {
    const target = pcFeatTarget(options, feature);
    return target && !pcMayRepeat(target) ? feature.source.catalogId ?? [] : [];
  }));
  const open = <T extends { choices?: PcFeature["choices"] }>(owner: T): T => {
    const names = (pick: { catalogId?: number }) => pick.catalogId !== undefined && ids.has(pick.catalogId);
    if (!owner.choices?.some(answer => answer.selections.some(names))) return owner;
    return { ...owner, choices: owner.choices.flatMap(answer => {
      const selections = answer.selections.filter(pick => !names(pick));
      return selections.length || !answer.selections.length ? [{ ...answer, selections }] : [];
    }) };
  };
  if (!ids.size) return build;
  return {
    ...build, ...(build.species ? { species: open(build.species) } : {}), ...(build.background ? { background: build.background.custom?.feat === undefined ? open(build.background) : build.background } : {}),
    features: build.features.map(feature => {
      const kind = options.get(feature.source.catalogId ?? -1)?.kind;
      return kind && pcPickIsFeature(kind, "feat") ? open(feature) : feature;
    }),
  };
}

/**
 * `build` whose Another feat, newly chosen as the feature `added`, is one a pick or printed grant holds already: that
 * copy counts for both, as it does for any other origin's pick. One the player added by hand stays beside it.
 */
export function pcWithSharedAnotherFeat(build: PcBuild, added: PcFeatureId, options: Options): PcBuild {
  const { background } = build;
  const feature = build.features.find(entry => entry.id === added);
  const target = feature && pcFeatTarget(options, feature);
  if (!background || !target || pcMayRepeat(target)) return build;
  const held = build.features.find(entry => entry.id !== added && entry.source.catalogId === feature.source.catalogId && !recordsDecision(entry)
    && pcCopyOwner(entry) !== undefined);
  return held ? { ...build, background: { ...background, custom: { ...background.custom, feat: held.id } }, features: build.features.filter(entry => entry !== feature) } : build;
}

/** The held feats a save keeps whose owner it removes, links to another option or answers without them. */
export function pcFeatsLosingOwner(stored: PcBuild, next: PcBuild): PcFeature[] {
  const names = (build: PcBuild, ref: PcOriginRef, { source }: PcFeature) => (ref.startsWith("feature:") ? build.features.find(entry => `feature:${entry.id}` === ref) : pcOriginAt(build, ref))
    ?.choices?.some(answer => answer.selections.some(pick => pick.catalogId === source.catalogId)) === true;
  return stored.features.filter(feature => {
    const owner = ownerIn(stored, feature) as PcOriginRef | undefined;
    return owner !== undefined && feature.category === "feat" && feature.source.catalogId !== undefined
      && ((ownerIn(stored, feature) !== pcCopyOwner(feature) && ownerIn(next, feature) !== owner) || pcOriginAt(next, owner)?.catalogId !== pcOriginAt(stored, owner)?.catalogId || (names(stored, owner, feature) && !names(next, owner, feature)))
      && next.features.some(({ id, source }) => id === feature.id && source.catalogId === feature.source.catalogId);
  });
}
