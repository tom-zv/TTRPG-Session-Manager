import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireEntity, PcBuild, PcBuildOrigin, PcFeature, PcFeatureChoice, PcOrigin, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { inSelected, isCastingAbilityChoice, isLinkedChoice, pcDisplacedPools } from "./branches.js";
import { ownSource, pcChoiceBranch } from "./casting.js";
import { isPcBuildOriginRef, markOf, ownerFeature, pcKeepsOwnText, pcOriginAt, pcPickAncestors, pcPickedFrom, pcTrainingOwnerIds, pcTrainingOwners, pcWithoutPickLink, updateOwnerOrigin } from "./origins.js";
import { clampScore, pcReleaseAbilityAnswers, pcReleaseIncreaseMarks, type PcScoreDecrease } from "./scores.js";
import { withoutFeature } from "./refresh.js";
import { pcReconcileTraits } from "./traits.js";
import { PC_SPECIES_SPELLS, pcParentGrants, pcResourceGrant, replacedMark } from "./lineage.js";
import { pcReconcileSpellGrants } from "./grants.js";
import { withoutPoolLinks } from "./pools.js";
import { PC_SPELL_POOL, pcSpellMarks } from "../pcSpellGrants.js";
import { pcRestingMark, pcRestingPools } from "../pcSheet.js";
import { isPcPriorMarkOf, PC_REPLACED_MARK, pcPickedSpeedMark } from "./marks.js";

// ─── Replacements ─────────────────────────────────────────────────────────────

/** The choices whose picks the build holds as features (`from`). */
const PICKED_FEATURE_KINDS = new Set<PcCatalogChoice["kind"]>(["lineage", "variant", "catalog", "feat", "optionalFeature"]);

/**
 * Which answers of the option belong to an alternative its groups do not select: the choices of every other
 * alternative, by key. A switch of package (`selections` answer a group anew) gives these up (14b, Q39).
 */
export function pcDisplacedBranchKeys(option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>): Set<string> {
  return new Set(option.choices.filter(choice => !inSelected(selected)({ branch: pcChoiceBranch(option, choice) })).map(choice => choice.key));
}

/**
 * The features the owner's picks made (`from`) that these answers leave behind (14b-R1): a displaced alternative's, and
 * a linked answer's previous picks when `answers` gives that answer anew without them. `option` names every choice's
 * alternative, hidden targets included, so a pick whose choice the campaign now hides is still known. `full`: `option`
 * is the server's read with every target, hidden ones included, so a selected package's own pick (no stored answer)
 * whose target the choice no longer names was replaced too (a catalog edit from one feat to another, 14b-R1), as was a
 * feature's own pick whose choice the option no longer has.
 * `accepted`: the selected package's picks this acquisition takes, by choice key, with the targets its plan names for
 * that choice now. The owner's other copies of that choice are replaced, answered again or not (Q54). A feature keeps
 * one its stored answer still selects: the plan does not name a target the viewer cannot see, and does not fill a
 * feature's answered slot by itself, as it may an origin's.
 */
export function pcDisplacedFeatures(
  build: PcBuild, owner: PcOriginRef, option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>, answers: readonly PcFeatureChoice[] = [],
  full = false, accepted?: ReadonlyMap<string, ReadonlySet<number>>,
): PcFeature[] {
  if (pcOriginAt(build, owner)?.catalogId !== option.id) return [];
  const keys = pcDisplacedBranchKeys(option, selected);
  const linkedKeys = new Set(option.choices.filter(choice => PICKED_FEATURE_KINDS.has(choice.kind)).map(choice => choice.key));
  const stored = ownerFeature(build, owner)?.choices ?? pcOriginAt(build, owner)?.choices ?? [];
  const retargeted = (feature: PcFeature, key: string) => {
    if (!full || [...stored, ...answers].some(answer => answer.key === key)) return false;
    const choice = option.choices.find(entry => entry.key === key);
    if (!choice) return owner.startsWith("feature:");
    return choice.branch !== undefined && inSelected(selected)(choice) && isLinkedChoice(choice)
      && !choice.options.some(target => target.id === feature.source.catalogId);
  };
  const selects = (answer: PcFeatureChoice, feature: PcFeature) =>
    answer.selections.some(pick => pick.catalogId !== undefined && pick.catalogId === feature.source.catalogId);
  return build.features.filter(feature => {
    const { from } = feature;
    if (from?.ref !== owner) return false;
    if (keys.has(from.choice) || retargeted(feature, from.choice)) return true;
    const kept = accepted?.get(from.choice);
    if (kept && (feature.source.catalogId === undefined || !kept.has(feature.source.catalogId))
      && !(owner.startsWith("feature:") && stored.some(answer => answer.key === from.choice && selects(answer, feature)))) return true;
    const answer = linkedKeys.has(from.choice) ? answers.find(entry => entry.key === from.choice) : undefined;
    return answer !== undefined && !selects(answer, feature);
  });
}

/**
 * `state` without what the owner's displaced alternatives gave by answer (14b, Q39): their stored answers and typed
 * answer marks, and the features left behind (`pcDisplacedFeatures`) by the normal removal rules (design §1). A feature
 * the player wrote or whose text they changed stays as their own, no longer the choice's pick. Any other goes with its
 * pools and spells, and gives back the points it applied (`pcReleaseIncreaseMarks`, its option in `options`), less
 * what the save's `decrease` already took. Unrelated answers, marks and contributions stay. Training the dropped
 * features and answers gave is released by the caller's claims (`BuildResolver.released`). A feature as the owner loses the
 * features held for its picks alone: its own answers are its request's to change.
 */
export function pcWithoutDisplacedBranches(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>,
  { answers = [], options, decrease, full = false, accepted }: {
    answers?: readonly PcFeatureChoice[]; options?: ReadonlyMap<number, PcCatalogOptionDetail>; decrease?: PcScoreDecrease; full?: boolean;
    accepted?: ReadonlyMap<string, ReadonlySet<number>>;
  } = {},
): { build: PcBuild; entity: PcAcquireEntity } {
  const origin = pcOriginAt(state.build, owner);
  if (!origin || origin.catalogId !== option.id) return state;
  const keys = pcDisplacedBranchKeys(option, selected);
  const features = pcDisplacedFeatures(state.build, owner, option, selected, answers, full, accepted);
  const answered = isPcBuildOriginRef(owner)
    && ((origin.choices ?? []).some(answer => keys.has(answer.key)) || (origin.applied ?? []).some(mark => markOf(mark, keys)));
  const pools = pcDisplacedPools(state.build, owner, option, selected);
  if (!answered && features.length === 0 && pools.length === 0) return state;
  let build = !answered ? state.build : updateOwnerOrigin(state.build, owner, held => {
    const kept: typeof held = { ...held, applied: (held.applied ?? []).filter(mark => !markOf(mark, keys)) };
    if (held.choices) kept.choices = held.choices.filter(answer => !keys.has(answer.key));
    if (kept.applied?.length === 0) delete kept.applied;
    return kept;
  });
  if (pools.length > 0) {
    const gone = new Set<string>(pools.map(pool => pool.id));
    build = withoutPoolLinks({ ...build, pools: build.pools.filter(pool => !gone.has(pool.id)) }, gone);
    // Only a species keeps the uses it set aside: answered back before a long rest, they return as spent as they were.
    const resting = owner === "species" ? pools.filter(pool => pool.recovery.length > 0 && pool.recovery.every(rule => rule.on === "long")) : [];
    if (resting.length > 0) build = updateOwnerOrigin(build, owner, held => ({ ...held, applied: [...new Set([...held.applied ?? [],
      ...resting.map(pool => pcRestingMark(pcResourceGrant(pool.resourceKey!), pool.id))])] }));
  }
  const { entity } = state;
  return pcReconcileTraits(state.build, pcWithoutPickedFeatures({ build, entity }, features, options, decrease));
}

/**
 * `state` without these features, held for a pick that is gone, by the normal removal rules (design §1): one the player
 * wrote or changed stays as their own (`pcKeepsOwnText`), any other goes with what only it owned and the features held for
 * its own picks, and each gives back the points it applied and the speed it gave.
 */
export function pcWithoutPickedFeatures(
  state: { build: PcBuild; entity: PcAcquireEntity }, features: readonly PcFeature[], options?: ReadonlyMap<number, PcCatalogOptionDetail>, decrease?: PcScoreDecrease,
): { build: PcBuild; entity: PcAcquireEntity } {
  let { build, entity } = state;
  for (const feature of features) {
    if (!build.features.some(entry => entry.id === feature.id)) continue;
    if (pcKeepsOwnText(feature)) {
      build = pcWithoutPickLink(build, new Set([feature.id]));
      continue;
    }
    for (const gone of [feature, ...pcPickedFrom(build, feature.id).gone]) {
      const detail = options?.get(gone.source.catalogId!);
      if (detail) ({ build, entity } = pcReleaseIncreaseMarks({ build, entity }, `feature:${gone.id}`, gone.source, detail, gone.choices, decrease));
    }
    const left = withoutFeature(build, feature.id);
    entity = pcReleasePickedSpeeds(build, { build: left, entity }, options);
    build = left;
  }
  return { build, entity };
}

const WALK_MARK = "speed.walk.";

/** The options to read before a speed these features gave may go: every owner's, as any other could name it too. */
export const pcPickedSpeedOwnerIds = (build: PcBuild, gone: readonly PcFeature[]): number[] =>
  gone.some(feature => feature.source.applied?.some(mark => mark.startsWith("speed."))) ? pcTrainingOwnerIds(build) : [];

/** The features of `before` that `after` no longer holds, or holds for another option. */
export const pcGoneFeatures = (before: PcBuild, after: PcBuild): PcFeature[] =>
  before.features.filter(feature => !after.features.some(entry => entry.id === feature.id && entry.source.catalogId === feature.source.catalogId));

/**
 * A speed the features gone since `before` gave, by their marks, goes while the sheet still shows it unchanged and no
 * option the character keeps names that mode. An owner that cannot be read could: the speed stays. The walking speed is never
 * taken off, only given back (`pcReleasePickedWalk`).
 */
export function pcReleasePickedSpeeds(
  before: PcBuild, { build, entity }: { build: PcBuild; entity: PcAcquireEntity }, options?: ReadonlyMap<number, PcCatalogOptionDetail>,
): PcAcquireEntity {
  const gone = pcGoneFeatures(before, build);
  entity = pcReleasePickedWalk(before, { build, entity }, gone);
  const marks = new Set(gone.flatMap(feature => feature.source.applied ?? []));
  const given = Object.entries(entity.speeds).filter(([mode, distance]) => mode !== "walk" && marks.has(pcPickedSpeedMark(mode, distance))).map(([mode]) => mode);
  if (given.length === 0) return entity;
  const kept = pcTrainingOwnerIds(build).map(id => options?.get(id));
  if (kept.some(option => !option)) return entity;
  const going = given.filter(mode => !kept.some(option => option?.metadata.speeds?.[mode] !== undefined));
  return going.length === 0 ? entity : { ...entity, speeds: Object.fromEntries(Object.entries(entity.speeds).filter(([mode]) => !going.includes(mode))) };
}

/**
 * A walking speed a gone pick gave (Fleet of Foot's 35) goes back, while the sheet still shows it, to what the nearest owner it
 * was picked in marked as its own: the lineages above it, then the species. Without such a mark, or while another owner
 * marked the same speed, it stays.
 */
function pcReleasePickedWalk(before: PcBuild, { build, entity }: { build: PcBuild; entity: PcAcquireEntity }, gone: readonly PcFeature[]): PcAcquireEntity {
  const walkOf = (origin: PcOrigin | undefined) => origin?.applied?.find(mark => mark.startsWith(WALK_MARK));
  const shown = pcPickedSpeedMark("walk", entity.speeds.walk ?? 0);
  const pick = gone.find(feature => feature.from?.ref.startsWith("feature:") && walkOf(feature.source) === shown);
  if (!pick || pcTrainingOwners(build).some(({ origin }) => walkOf(origin) === shown)) return entity;
  const above = pcPickAncestors(before, pick).map(feature => build.features.find(entry => entry.id === feature.id)?.source);
  const [own] = [...above, build.species].flatMap(origin => walkOf(origin) ?? []);
  return own === undefined ? entity : { ...entity, speeds: { ...entity.speeds, walk: Number(own.slice(WALK_MARK.length)) } };
}

/**
 * `build` without the spells its species gave (`PC_SPECIES_SPELLS`) or the counters of the replaced `resource-<key>` grants:
 * the copies the species' marks name, their answers, free casts and links. A spell or counter the player added, or
 * another owner gave, stays. A counter with a long rest leaves a `resting.` mark, so its spent uses wait for the grant.
 */
function withoutReplacedPackages(build: PcBuild, species: PcCatalogOptionDetail, ids: ReadonlySet<string>): PcBuild {
  const before = build;
  const own = ownSource(species, "species");
  if (ids.has(PC_SPECIES_SPELLS)) {
    const given = new Set(pcSpellMarks(build.species).map(entry => entry.mark));
    const asked = new Set(species.choices.filter(choice => choice.kind === "spell" || isCastingAbilityChoice(choice)).map(choice => choice.key));
    const released = updateOwnerOrigin(build, "species", held => ({
      ...held, applied: held.applied?.filter(mark => !given.has(mark)), ...(held.choices ? { choices: held.choices.filter(answer => !asked.has(answer.key)) } : {}),
    }));
    build = pcReconcileSpellGrants(build, released);
    build = { ...build, spellSources: build.spellSources.filter(source => !own(source) || source.spells.length > 0) };
  }
  const counters = new Map((species.metadata.resources ?? []).map(resource => [resource.key, pcResourceGrant(resource.key)]));
  const replaced = new Set(build.pools.filter(pool => pool.scaling && pool.source.catalogId === species.id
    && pool.resourceKey !== undefined && ids.has(counters.get(pool.resourceKey) ?? "")).map(pool => pool.id as string));
  if (replaced.size > 0) build = withoutPoolLinks({ ...build, pools: build.pools.filter(pool => !replaced.has(pool.id)) }, replaced);
  const resting = before.pools.filter(pool => !build.pools.some(entry => entry.id === pool.id) && pool.recovery.length > 0 && pool.recovery.every(rule => rule.on === "long"))
    .map(pool => pcRestingMark(pool.id.startsWith(PC_SPELL_POOL) ? PC_SPECIES_SPELLS : counters.get(pool.resourceKey ?? "") ?? "", pool.id));
  return resting.length === 0 ? build
    : updateOwnerOrigin(build, "species", held => ({ ...held, applied: [...new Set([...held.applied ?? [], ...resting])] }));
}

/**
 * The build with its species' replaced marks matching its `lineages` (the chain it holds; none: no lineage). A grant
 * newly replaced gives back the points its increase applied (never below the base score, or the score when already
 * lower) and records them, zero included (`replaced.<id>=<points>`), and a replaced answer gives up its picks; a grant
 * no longer replaced takes back only the points it recorded (14b-R7). `offered`: the species' increases were decided in
 * this same acquisition, with the replaced ones never offered (a species taken with its lineage): those record no
 * points and come back with the species' other increases. A replaced spell package or counter
 * goes with its marks (`withoutReplacedPackages`); the caller gives a returning one back. Training a replaced grant or
 * answer gave is released by the caller's claims. The server calls this when the lineage chain changes and on an explicit
 * refresh; the plan does on taking a lineage.
 */
export function pcWithLineageReplacement(
  state: { build: PcBuild; entity: PcAcquireEntity }, species: PcCatalogOptionDetail, lineages: readonly PcCatalogOptionDetail[], offered = false,
): { build: PcBuild; entity: PcAcquireEntity } {
  const origin = state.build.species;
  if (!origin || origin.catalogId !== species.id) return state;
  const now = new Set(lineages.flatMap(lineage => lineage.metadata.replacesParentGrants ?? []));
  const marks = new Map((origin.applied ?? []).flatMap(mark => {
    const parsed = replacedMark(mark);
    return parsed ? [[parsed.id, { mark, points: parsed.points }] as const] : [];
  }));
  if ([...now].every(id => marks.has(id)) && [...marks.keys()].every(id => now.has(id))) return state;
  const { increases } = pcParentGrants(species);
  let applied = [...origin.applied ?? []];
  let choices = origin.choices;
  const abilityScores = { ...state.entity.abilityScores };
  const base = state.build.originScores?.base;
  const stillGiven = (ability: PcAbility, replaced: ReadonlySet<string>) =>
    increases.some(entry => entry.ability === ability && !replaced.has(entry.id));
  // The increases left after this change name the `fixed.<ability>` marks that stay.
  for (const [id, { mark, points }] of marks) {
    if (now.has(id)) continue;
    const rested = new Set(pcRestingPools(state.build).filter(entry => entry.grantId === id).map(entry => entry.mark));
    applied = applied.filter(entry => entry !== mark && !rested.has(entry));
    // Points given back come back, none when it gave none back; a grant replaced before it was offered comes with the
    // species' other increases.
    const increase = increases.find(entry => entry.id === id);
    const restored = points ?? (increase && (origin.applied ?? []).some(entry => entry.startsWith("fixed.")) ? increase.amount : 0);
    if (!increase || !restored) continue;
    // The player took it as a line of this same acquisition: its mark is there with no other increase to explain it.
    if (origin.applied?.includes(`fixed.${increase.ability}`) && !stillGiven(increase.ability, new Set(marks.keys()))) continue;
    abilityScores[increase.ability] = clampScore(abilityScores[increase.ability] + restored);
    if (!applied.includes(`fixed.${increase.ability}`)) applied.push(`fixed.${increase.ability}`);
  }
  const dropped: PcFeatureChoice[] = [];
  for (const id of now) {
    if (marks.has(id)) continue;
    const increase = increases.find(entry => entry.id === id);
    let points: number | undefined;
    if (increase && applied.includes(`fixed.${increase.ability}`)) {
      const score = abilityScores[increase.ability];
      const floor = Math.min(base?.[increase.ability] ?? 1, score);
      abilityScores[increase.ability] = Math.max(floor, score - increase.amount);
      points = score - abilityScores[increase.ability];
      if (!stillGiven(increase.ability, now)) applied = applied.filter(entry => entry !== `fixed.${increase.ability}`);
    } else if (increase && !offered) points = 0;
    if (!increase) {
      const answer = choices?.find(entry => entry.key === id);
      if (answer) dropped.push(answer);
      choices = choices?.filter(entry => entry.key !== id);
    }
    applied.push(`${PC_REPLACED_MARK}${id}${points !== undefined ? `=${points}` : ""}`);
  }
  const held: PcBuildOrigin = { ...origin, applied, ...(choices ? { choices } : {}) };
  if (applied.length === 0) delete held.applied;
  let next: { build: PcBuild; entity: PcAcquireEntity } = { build: { ...state.build, species: held }, entity: { ...state.entity, abilityScores } };
  // A replaced ability answer gives its points back as a removed answer does; its marks go with it.
  if (dropped.length) next = pcReleaseAbilityAnswers(next, "species", origin, species, dropped, undefined, true);
  const packages = new Set([...now].filter(id => !marks.has(id)));
  next = { ...next, build: withoutReplacedPackages(next.build, species, packages) };
  const keys = new Set(dropped.map(answer => answer.key));
  return pcReconcileTraits(state.build, keys.size === 0 ? next : {
    ...next, build: updateOwnerOrigin(next.build, "species", held => {
      const kept = { ...held, applied: (held.applied ?? []).filter(mark => !markOf(mark, keys) && !isPcPriorMarkOf(mark, keys)) };
      if (kept.applied.length === 0) delete (kept as PcOrigin).applied;
      return kept;
    }),
  });
}
