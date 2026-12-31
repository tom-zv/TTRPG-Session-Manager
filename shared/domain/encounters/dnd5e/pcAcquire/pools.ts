import type { PcCatalogOptionDetail, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureId, PcOrigin, PcPoolDefinition, PcPoolId, PcPoolSharer } from "shared/DTO/pcSheets/types.js";
import { paysFor, pcSpellResourcePool } from "../pcSpellGrants.js";
import { hasArcaneRecovery, poolClasses, poolClassUses } from "../pcClassRules.js";
import { calculatePcSheet, initialPcPlayState } from "../pcSheet.js";
import { CONSUMES, PC_AWARD_MARK, PC_SUBCLASS_MARK, pcWithOptionMarks, UNLINKED } from "./marks.js";
import { pcCatalogOrigin, replaceWhere, same } from "./origins.js";

// ─── One pool across classes ──────────────────────────────────────────────────

/**
 * A pool several classes fill together (PHB p. 164: a Cleric 6 / Paladin 4 has one Channel Divinity of two uses). The class
 * that gave it first is its `scaling.classId` and source, the others its `sharers`.
 */
const isAcrossClasses = (capacity: PcPoolDefinition["scaling"]): capacity is Extract<NonNullable<PcPoolDefinition["scaling"]>, { kind: "table" }> & { acrossClasses: true } =>
  capacity?.kind === "table" && capacity.by === "classLevel" && capacity.acrossClasses === true;

/** The held pool a class would share for this resource. One the player made manual is not joined. */
const pcSharedPool = (build: PcBuild, resource: PcCatalogResource) =>
  isAcrossClasses(resource.capacity) ? build.pools.find(pool => pool.resourceKey === resource.key && isAcrossClasses(pool.scaling)) : undefined;

const joined = (scaling: NonNullable<PcPoolDefinition["scaling"]>, more: readonly PcPoolSharer[]): NonNullable<PcPoolDefinition["scaling"]> => {
  const held = new Set(poolClasses(scaling).map(({ classId }) => classId));
  const added = more.filter(({ classId }) => !held.has(classId));
  return added.length && scaling.kind === "table" ? { ...scaling, sharers: [...scaling.sharers ?? [], ...added] } : scaling;
};

/** The scaling a class or subclass resource gets once it is added for `classId`, also when it joins a held pool. */
export function pcAddedScaling(build: PcBuild, resource: PcCatalogResource, classId: PcClassId | undefined): NonNullable<PcPoolDefinition["scaling"]> {
  const own = { ...resource.capacity, ...(classId ? { classId } : {}) };
  const shared = classId && pcSharedPool(build, resource)?.scaling;
  return shared ? joined(shared, poolClasses(own)) : own;
}

/** One pool for each shared key: the first keeps its ID and spent count, the later ones' classes and links move to it. */
export function joinSharedPools(build: PcBuild): PcBuild {
  const first = new Map<string, PcPoolDefinition>();
  const moved = new Map<PcPoolId, PcPoolId>();
  for (const pool of build.pools) {
    if (pool.resourceKey === undefined || !isAcrossClasses(pool.scaling)) continue;
    const held = first.get(pool.resourceKey);
    if (held) moved.set(pool.id, held.id);
    first.set(pool.resourceKey, held ? { ...held, scaling: joined(held.scaling!, poolClasses(pool.scaling)) } : pool);
  }
  if (!moved.size) return build;
  const settled = new Map([...first.values()].map(pool => [pool.id, pool]));
  return {
    ...build,
    pools: build.pools.filter(pool => !moved.has(pool.id)).map(pool => settled.get(pool.id) ?? pool),
    features: replaceWhere(build.features, feature => feature.poolIds?.some(id => moved.has(id)) ?? false,
      feature => ({ ...feature, poolIds: [...new Set(feature.poolIds?.map(id => moved.get(id) ?? id))] })),
    spellSources: build.spellSources.map(source => ({ ...source, spells: replaceWhere(source.spells,
      spell => spell.freeUsePoolId !== undefined && moved.has(spell.freeUsePoolId), spell => ({ ...spell, freeUsePoolId: moved.get(spell.freeUsePoolId!) })) })),
  };
}

/** The pool filled by `kept` only: another class takes over, as the pool's source too, when the first one is not among them. */
function filledBy(pool: PcPoolDefinition, kept: readonly PcPoolSharer[], classes: PcBuild["classes"]): PcPoolDefinition {
  const { scaling } = pool;
  if (scaling?.kind !== "table") return pool;
  const [{ classId, table }, ...sharers] = kept;
  const rest = { ...scaling };
  delete rest.sharers;
  const origin = classes.find(entry => entry.id === classId)?.origin;
  const source = classId === scaling.classId || !origin ? pool.source : {
    name: origin.name, ...(origin.book !== undefined ? { book: origin.book } : {}), ...(origin.page !== undefined ? { page: origin.page } : {}),
    ...(origin.catalogId !== undefined ? { catalogId: origin.catalogId } : {}), ...(origin.catalogRevision !== undefined ? { catalogRevision: origin.catalogRevision } : {}),
  };
  return { ...pool, source, scaling: { ...rest, classId, table, ...(sharers.length ? { sharers } : {}) } };
}

/** `next` with its shared pools filled only by the classes it still holds as `previous` did. The ID, links and spent count stay. */
export function releaseSharedPools(previous: PcBuild, next: PcBuild): PcBuild {
  const holds = (classId: PcClassId) => {
    const [was, now] = [previous, next].map(build => build.classes.find(entry => entry.id === classId));
    return now !== undefined && (!was || was.origin.catalogId === now.origin.catalogId);
  };
  const lost = new Set<string>();
  const pools = next.pools.flatMap(pool => {
    const from = isAcrossClasses(pool.scaling) ? poolClasses(pool.scaling) : [];
    const kept = from.filter(({ classId }) => holds(classId));
    // A pool of one class is settled with that class.
    if (from.length < 2 || kept.length === from.length) return [pool];
    if (poolClassUses(kept, next.classes) > 0) return [filledBy(pool, kept, next.classes)];
    lost.add(pool.id);
    return [];
  });
  return pools.every((pool, index) => pool === next.pools[index]) && !lost.size ? next : withoutPoolLinks({ ...next, pools }, lost);
}

/** A shared pool after its class `classId` reads its option again: with the new table, or without the class when the option no longer shares it. */
export function refreshedSharedPool(build: PcBuild, pool: PcPoolDefinition, classId: string, resource: PcCatalogResource | undefined): PcPoolDefinition | undefined {
  const from = isAcrossClasses(pool.scaling) ? poolClasses(pool.scaling) : [];
  if (from.length < 2 || !from.some(row => row.classId === classId)) return undefined;
  const capacity = resource && isAcrossClasses(resource.capacity) ? resource.capacity : undefined;
  return filledBy(pool, from.flatMap(row => row.classId !== classId ? [row] : capacity ? [{ ...row, table: capacity.table }] : []), build.classes);
}

// ─── Links to pools ───────────────────────────────────────────────────────────

const ANY_ENTITY: Parameters<typeof calculatePcSheet>[0] = { ac: 10, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } };

/** The reviewed counters that one feature gives and others spend (catalog-resource-costs D1, D2), dice, Bardic Inspiration and the Arcane Shots: a cost links them only at one. */
const SHARED_DICE: ReadonlySet<string> = new Set(["superiority-dice", "psionic-energy-dice", "bardic-inspiration", "arcane-shot"]);

/**
 * The dice a subclass keeps to itself (D2): a holder whose option belongs to a subclass (`PC_SUBCLASS_MARK`) pays or
 * provides them only on a class of exactly that subclass. Superiority Dice follow the class across copies (D1).
 */
const SUBCLASS_DICE: ReadonlySet<string> = new Set(["psionic-energy-dice"]);

/** The one superiority die Martial Adept and Superior Technique give, under their own keys. */
export const PC_FEAT_DICE: ReadonlySet<string> = new Set(["martial-adept-die", "superior-technique-die"]);

export function pcWithFeatureMarks(origin: PcOrigin, detail: PcCatalogOptionDetail): PcOrigin {
  const source = pcWithOptionMarks(origin, detail);
  const before = source.applied ?? [];
  const kept = before.filter(mark => !mark.startsWith(CONSUMES) && !mark.startsWith(PC_SUBCLASS_MARK));
  // A larger or variable payment of shared dice is never recorded, so it cannot link a one-die spend.
  const prices = [...detail.metadata.consumes ?? [], ...detail.metadata.uses?.flatMap(({ cost }) => cost ? [{ resourceKey: cost.pool, amount: cost.amount }] : []) ?? []];
  const costs = [...new Set(prices.filter(cost => !SHARED_DICE.has(cost.resourceKey) || cost.amount === 1).map(cost => cost.resourceKey))];
  const shared = costs.some(key => SUBCLASS_DICE.has(key)) || (detail.metadata.resources ?? []).some(resource => SUBCLASS_DICE.has(resource.key));
  const parent = detail.parent?.kind === "subclass" && shared ? [PC_SUBCLASS_MARK + detail.parent.id] : [];
  const applied = [...kept, ...costs.map(key => CONSUMES + key), ...parent];
  if (applied.length === before.length && applied.every((mark, index) => mark === before[index])) return source;
  return { ...source, applied };
}

/** The subclass catalog ID a `subclass.<catalogId>` mark names. */
export function pcSubclassMarkOf(mark: string): number | undefined {
  if (!mark.startsWith(PC_SUBCLASS_MARK)) return undefined;
  const id = Number(mark.slice(PC_SUBCLASS_MARK.length));
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/** The subclass a feature's option belongs to, when it pays or provides its subclass's dice. */
function boundSubclass(feature: PcFeature): number | undefined {
  for (const mark of feature.source.applied ?? []) {
    const id = pcSubclassMarkOf(mark);
    if (id !== undefined) return id;
  }
  return undefined;
}

/**
 * A subclass's dice (D2) need positive evidence (02-R1): the feature carries the server's mark of its subclass, and the class
 * holds exactly that subclass. A feature without the mark (no subclass parent, or a redacted preview) never pays or provides them.
 */
const fitsSubclass = (feature: PcFeature, entry: PcClass, key: string | undefined) => {
  if (key === undefined || !SUBCLASS_DICE.has(key)) return true;
  const bound = boundSubclass(feature);
  return bound !== undefined && entry.subclass?.catalogId === bound;
};

/** Whether a feature pays or provides its subclass's dice, so it needs the evidence `fitsSubclass` reads. */
const needsSubclass = (build: PcBuild, feature: PcFeature) =>
  feature.source.applied?.some(mark => mark.startsWith(PC_SUBCLASS_MARK) || (mark.startsWith(CONSUMES) && SUBCLASS_DICE.has(mark.slice(CONSUMES.length))))
  || build.pools.some(pool => pool.resourceKey !== undefined && SUBCLASS_DICE.has(pool.resourceKey)
    && pool.source.catalogId !== undefined && pool.source.catalogId === feature.source.catalogId && feature.poolIds?.includes(pool.id));

/** The awards (`award.<owner>`) lead from the feature, through the features that granted it, to its class's subclass. */
function awardedBySubclass(build: PcBuild, feature: PcFeature, seen: ReadonlySet<string> = new Set()): boolean {
  return (feature.source.applied ?? []).some(mark => {
    if (!mark.startsWith(PC_AWARD_MARK)) return false;
    const owner = mark.slice(PC_AWARD_MARK.length);
    if (owner === `subclass:${feature.classId}`) return true;
    const giver = build.features.find(entry => `feature:${entry.id}` === owner && entry.classId === feature.classId);
    return giver !== undefined && !seen.has(giver.id) && awardedBySubclass(build, giver, new Set([...seen, feature.id]));
  });
}

const withSubclassMarks = (feature: PcFeature, marks: readonly string[], keepAwards = true): PcFeature => {
  const before = feature.source.applied ?? [];
  const applied = [...before.filter(mark => !mark.startsWith(PC_SUBCLASS_MARK) && (keepAwards || !mark.startsWith(PC_AWARD_MARK))), ...marks];
  return applied.length === before.length && applied.every(mark => before.includes(mark)) ? feature : { ...feature, source: { ...feature.source, applied } };
};

/**
 * `award.subclass:<classId>` names the class, not the subclass, so it ends with the subclass that gave it: on every feature that
 * needs its subclass's dice and on the features that granted those, also one on another class (or none) at the time, which could
 * come back later. Only a mark the feature already held ends: the new subclass's own awards arrive in the same step.
 */
function withoutEndedAwards(previous: PcBuild | null, build: PcBuild): PcBuild {
  const ended = new Set(previous?.classes.filter(was => was.subclass && was.subclass.catalogId !== build.classes.find(entry => entry.id === was.id)?.subclass?.catalogId)
    .map(was => `${PC_AWARD_MARK}subclass:${was.id}`));
  if (!previous || !ended.size) return build;
  const evidence = new Set<string>();
  const follow = (feature: PcFeature) => {
    if (evidence.has(feature.id)) return;
    evidence.add(feature.id);
    build.features.filter(giver => feature.source.applied?.includes(`${PC_AWARD_MARK}feature:${giver.id}`)).forEach(follow);
  };
  build.features.filter(feature => needsSubclass(build, feature)).forEach(follow);
  return { ...build, features: build.features.map(feature => {
    if (!evidence.has(feature.id)) return feature;
    const held = previous.features.find(row => row.id === feature.id && row.source.catalogId === feature.source.catalogId)?.source.applied;
    const applied = feature.source.applied?.filter(mark => !(ended.has(mark) && held?.includes(mark)));
    return applied?.length === feature.source.applied?.length ? feature : { ...feature, source: { ...feature.source, applied } };
  }) };
}

/**
 * A printed copy of a subclass (Psi Warrior on the 2024 Fighter) grants the original's features, whose parent is the original
 * or, when that is not in play, missing. What the held subclass awarded is its own, so the award replaces the parent as the
 * evidence. It lasts while the class keeps that subclass, also when a feature between them goes. Another subclass on the class
 * ends it (`withoutEndedAwards`): a feature kept from the old one (own text) never pays with the new one's dice.
 */
function withAwardedSubclass(previous: PcBuild | null, submitted: PcBuild): PcBuild {
  const build = withoutEndedAwards(previous, submitted);
  const features = build.features.map(feature => {
    const entry = feature.classId && build.classes.find(candidate => candidate.id === feature.classId);
    if (!entry || !needsSubclass(build, feature)) return feature;
    const held = previous?.features.find(row => row.id === feature.id && row.classId === entry.id && row.source.catalogId === feature.source.catalogId);
    const was = held && previous?.classes.find(candidate => candidate.id === entry.id);
    const marks = held?.source.applied?.filter(mark => mark.startsWith(PC_SUBCLASS_MARK)) ?? [];
    if (was && was.subclass?.catalogId !== entry.subclass?.catalogId) return withSubclassMarks(feature, marks, false);
    if (entry.subclass?.catalogId === undefined) return feature;
    const mark = PC_SUBCLASS_MARK + entry.subclass.catalogId;
    return awardedBySubclass(build, feature) || marks.includes(mark) ? withSubclassMarks(feature, [mark]) : feature;
  });
  return features.some((feature, index) => feature !== build.features[index]) ? { ...build, features } : build;
}

/** A keyed catalog pool of the reviewed shared dice that still scales: a detached (manual) copy is the player's own. */
const isSharedDicePool = (pool: PcPoolDefinition) =>
  pool.scaling !== undefined && pool.source.catalogId !== undefined && pool.resourceKey !== undefined && SHARED_DICE.has(pool.resourceKey);

/**
 * The held features on this class instance that were granted this exact pool (Combat Superiority's Superiority Dice): of the
 * pool's option, holding its ID from the accepted grant (02-R2). A borrower never counts: its option is not the pool's. A copy
 * of the option the grant skipped (already present) holds no ID and owns nothing. Only the reviewed shared dice (02-R3).
 */
const poolProviders = (build: PcBuild, entry: PcClass, pool: PcPoolDefinition, except?: PcFeatureId) =>
  pool.resourceKey === undefined || !SHARED_DICE.has(pool.resourceKey) ? [] : build.features.filter(feature => feature.id !== except
    && feature.classId === entry.id && feature.source.catalogId !== undefined && feature.source.catalogId === pool.source.catalogId
    && feature.poolIds?.includes(pool.id) && fitsSubclass(feature, entry, pool.resourceKey));

/**
 * Whether a keyed catalog pool belongs to this class instance: any class that fills a pool shared across classes, its class or its subclass, or, for the reviewed shared dice, a
 * still-held feature on it that was granted the pool. A subclass's dice only come from such a feature (02-R1). A manual
 * (detached) pool or one whose granting feature went never does.
 */
function ownedByClass(build: PcBuild, entry: PcClass, pool: PcPoolDefinition, except?: PcFeatureId): boolean {
  if (isAcrossClasses(pool.scaling)) return poolClasses(pool.scaling).some(({ classId }) => classId === entry.id);
  if (pool.source.catalogId === undefined || pool.scaling?.classId !== entry.id) return false;
  if (pool.resourceKey !== undefined && SUBCLASS_DICE.has(pool.resourceKey)) return poolProviders(build, entry, pool, except).length > 0;
  if (pool.source.catalogId === entry.origin.catalogId || pool.source.catalogId === entry.subclass?.catalogId) return true;
  return poolProviders(build, entry, pool, except).length > 0;
}

/** Pool ID to resource key for costs borrowed from a class, its subclass, a feature granted on that class, or a species. */
export function pcCostPools(build: PcBuild, feature: PcFeature): Map<PcPoolId, string> {
  const entry = feature.classId && build.classes.find(candidate => candidate.id === feature.classId);
  const species = feature.category === "species" && build.species?.catalogId;
  const ids = new Map<PcPoolId, string>();
  for (const mark of feature.source.applied ?? []) {
    if (!mark.startsWith(CONSUMES)) continue;
    const key = mark.slice(CONSUMES.length);
    if (key === "arcane-recovery" && entry && hasArcaneRecovery(entry)) {
      ids.set(`arcane-recovery:${entry.id}`, key);
      continue;
    }
    if (entry && !fitsSubclass(feature, entry, key)) continue;
    // Exactly one candidate within the owner: two providers on one class wait until the player resolves them.
    let matches = build.pools.filter(pool => paysFor(pool.resourceKey, key) && pool.source.catalogId !== undefined
      && (entry ? ownedByClass(build, entry, pool, feature.id) : species === pool.source.catalogId));
    // A maneuver learned from a feat, with no Superiority Dice to reach, spends the die that feat gives.
    if (!matches.length && key === "superiority-dice") {
      const parent = build.features.find(candidate => `feature:${candidate.id}` === feature.from?.ref);
      matches = build.pools.filter(pool => PC_FEAT_DICE.has(pool.resourceKey ?? "") && parent?.poolIds?.includes(pool.id));
    }
    if (matches.length === 1) ids.set(matches[0].id, key);
  }
  return ids;
}

/**
 * A first match links automatically, even when the pool is confirmed after the feature.
 * Remember an explicit unlink by resource key so it also survives a pool going away and returning.
 * A new feature or catalog link starts with its own marks. Only a link the feature held before and lost now is an
 * unlink: an available pool it never linked (a provider gained, a stored build from before the link existed) links.
 */
export function linkCosts(previous: PcBuild | null, submitted: PcBuild): PcBuild {
  const build = withAwardedSubclass(previous, submitted);
  const before = new Map(previous?.features.map(feature => [feature.id, feature]));
  const hasCosts = (feature?: PcFeature) => feature?.source.applied?.some(mark => mark.startsWith(CONSUMES));
  const features = build.features.map(feature => {
    const held = before.get(feature.id);
    if (!hasCosts(feature) && !hasCosts(held)) return feature;
    const old = previous && held ? pcCostPools(previous, held) : undefined;
    const current = pcCostPools(build, feature);
    if (!current.size && !old?.size) return feature;

    const sameSource = held?.source.catalogId === feature.source.catalogId;
    // Drop a retired cost, but preserve a counter the player changed to manual.
    const kept = feature.poolIds?.filter(id => !old?.has(id) || current.has(id)
      || (sameSource && build.pools.some(pool => pool.id === id && !pool.scaling)));
    const added: PcPoolId[] = [];
    const unlinked: string[] = [];
    for (const [id, key] of current) {
      if (kept?.includes(id) || feature.source.applied?.includes(UNLINKED + key)) continue;
      if (sameSource && old?.get(id) === key && held?.poolIds?.includes(id)) unlinked.push(UNLINKED + key);
      else added.push(id);
    }
    if (!added.length && !unlinked.length && kept?.length === feature.poolIds?.length) return feature;
    return {
      ...feature, poolIds: [...kept ?? [], ...added],
      ...(unlinked.length ? { source: { ...feature.source, applied: [...feature.source.applied ?? [], ...unlinked] } } : {}),
    };
  });
  return { ...build, features };
}

/**
 * A save never links a feature to the reviewed shared dice itself (02-R5): a link to such a pool the feature did not hold in
 * `previous` goes, and the reconcile (`linkCosts`) adds only the eligible ones, honoring an explicit unlink. The guarded pools
 * are the scaled shared dice sent and the locked ones the save omits, so a claim cannot prove ownership to `keepConsumedPools`
 * (02-R2) nor slip past an unlink (02-R5) by leaving the definition out. A pool sent without scaling (made manual in this
 * save), a feature's own counter and other keys stay as sent.
 */
export function withoutSubmittedSharedLinks(previous: PcBuild, next: PcBuild): PcBuild {
  const sent = new Set<string>(next.pools.map(pool => pool.id));
  const shared = new Set<string>([...next.pools.filter(isSharedDicePool), ...previous.pools.filter(pool => !sent.has(pool.id) && isSharedDicePool(pool))]
    .map(pool => pool.id));
  if (!shared.size) return next;
  const held = new Map(previous.features.map(feature => [feature.id, feature.poolIds ?? []]));
  let changed = false;
  const features = next.features.map(feature => {
    const before = held.get(feature.id) ?? [];
    const poolIds = feature.poolIds?.filter(id => !shared.has(id) || before.includes(id));
    if (poolIds?.length === feature.poolIds?.length) return feature;
    changed = true;
    return { ...feature, poolIds };
  });
  return changed ? { ...next, features } : next;
}

/** `next` without the pools its removed providers granted (`retiredProviderPools`) and every link to them. */
export function withoutRetiredPools(previous: PcBuild, next: PcBuild): PcBuild {
  const retired = retiredProviderPools(previous, next);
  return retired.size ? withoutPoolLinks({ ...next, pools: next.pools.filter(pool => !retired.has(pool.id)) }, retired) : next;
}

/**
 * Pools whose granting feature `next` no longer holds on their class (the provider removed by a save or Undo), retired
 * even while borrowers point at them. A detached manual copy, and a pool of a class, subclass or species, stay.
 */
function retiredProviderPools(previous: PcBuild, next: PcBuild): Set<string> {
  const retired = new Set<string>();
  for (const pool of next.pools) {
    const classId = pool.scaling?.classId;
    if (classId === undefined || pool.resourceKey === undefined || pool.source.catalogId === undefined) continue;
    const was = previous.classes.find(entry => entry.id === classId);
    const now = next.classes.find(entry => entry.id === classId);
    if (!was || !now || [now.origin.catalogId, now.subclass?.catalogId].includes(pool.source.catalogId)) continue;
    if (poolProviders(previous, was, pool).length > 0 && poolProviders(next, now, pool).length === 0) retired.add(pool.id);
  }
  return retired;
}

/** Hit Dice, spell slots and the other pools the classes bring without a definition. Which ones exist depends on the classes only. */
const builtInPoolIds = (build: PcBuild): string[] =>
  calculatePcSheet(ANY_ENTITY, { ...build, pools: [] }, initialPcPlayState()).pools.map(pool => pool.id);

/** The built-in pools a change took away, such as Arcane Recovery once a Wizard gets a rules block. */
export function lostBuiltInPools(before: PcBuild, after: PcBuild): Set<string> {
  const left = new Set(builtInPoolIds(after));
  return new Set(builtInPoolIds(before).filter(id => !left.has(id)));
}

/** `next` without links to the built-in pools it no longer has, such as a slot level lost with a lower class level. */
export const withoutLostPoolLinks = (previous: PcBuild, next: PcBuild): PcBuild => withoutPoolLinks(next, lostBuiltInPools(previous, next));

export function withoutPoolLinks(build: PcBuild, lost: ReadonlySet<string>): PcBuild {
  if (lost.size === 0) return build;
  return {
    ...build,
    features: replaceWhere(build.features, feature => feature.poolIds?.some(id => lost.has(id)) ?? false,
      feature => ({ ...feature, poolIds: feature.poolIds?.filter(id => !lost.has(id)) })),
    spellSources: build.spellSources.map(source => ({
      ...source,
      spells: replaceWhere(source.spells, spell => spell.freeUsePoolId !== undefined && lost.has(spell.freeUsePoolId), spell => {
        const kept = { ...spell };
        delete kept.freeUsePoolId;
        return kept;
      }),
    })),
  };
}

/** Make manual keeps the resource identity. A hand-made replacement has only its name. */
export function pcManualClassPool(build: PcBuild, option: PcCatalogOptionDetail, resource: PcCatalogResource) {
  if (option.kind !== "class" && option.kind !== "subclass") return undefined;
  // A pool shared across classes that still scales is joined. One made manual counts for every class of its book.
  if (pcSharedPool(build, resource)) return undefined;
  return build.pools.find(pool => !pool.scaling && pool.source.catalogId === option.id && pool.resourceKey === resource.key)
    ?? (isAcrossClasses(resource.capacity) ? build.pools.find(pool => !pool.scaling && pool.resourceKey === resource.key
      && pool.source.catalogId !== undefined && pool.source.book === pcCatalogOrigin(option).book) : undefined)
    ?? build.pools.find(pool => !pool.scaling && pool.resourceKey === undefined && same(pool.label, resource.label));
}

/**
 * A detached copy of a feature's shared dice another class instance's feature keeps (02-R4): it stays that class's, with its ID,
 * links and spend, and this class gets its own grant. A copy this class's feature holds still counts, so a replay adds none.
 */
export const detachedElsewhere = (build: PcBuild, pool: PcPoolDefinition, classId: PcClassId | undefined) =>
  classId !== undefined && pool.scaling === undefined && pool.resourceKey !== undefined && SHARED_DICE.has(pool.resourceKey)
  && !build.features.some(feature => feature.classId === classId && feature.source.catalogId === pool.source.catalogId && feature.poolIds?.includes(pool.id));

/** The pool tracking this resource, also one the player made manual. */
export function isPoolOf(pool: PcPoolDefinition, option: PcCatalogOptionDetail, resource: PcCatalogResource, classId: PcClassId | undefined): boolean {
  if (isAcrossClasses(pool.scaling)) {
    return pool.resourceKey === resource.key && isAcrossClasses(resource.capacity)
      && (classId === undefined || poolClasses(pool.scaling).some(row => row.classId === classId));
  }
  return pool.source.catalogId === option.id && pool.resourceKey === resource.key
    && (classId === undefined || pool.scaling?.classId === undefined || pool.scaling.classId === classId);
}

/**
 * Removing a feature or untracking a hidden cost can omit its last linked pool. The class, its subclass, a feature still
 * granting it on that class, or the species still owns it.
 */
export function keepConsumedPools(previous: PcBuild, next: PcBuild): PcBuild {
  const kept = new Set(next.pools.map(pool => pool.id));
  const omitted = previous.pools.filter(pool => !kept.has(pool.id));
  if (!omitted.length) return next;
  const costs = new Set(previous.features.flatMap(feature => {
    const borrowed = pcCostPools(previous, feature);
    return feature.poolIds?.filter(id => borrowed.has(id)) ?? [];
  }));
  for (const source of previous.spellSources) {
    for (const { binding } of source.spells) {
      if (binding?.kind !== "resource") continue;
      const pool = pcSpellResourcePool(previous, binding);
      if (pool) costs.add(pool.id);
    }
  }
  const missing = omitted.filter(pool => {
    if (!costs.has(pool.id)) return false;
    if (isAcrossClasses(pool.scaling)) {
      return next.classes.some(candidate => ownedByClass(next, candidate, pool)) && poolClassUses(poolClasses(pool.scaling), next.classes) > 0;
    }
    const entry = next.classes.find(candidate => candidate.id === pool.scaling?.classId);
    const owner = pool.source.catalogId;
    if (entry ? !ownedByClass(next, entry, pool) : next.species?.catalogId !== owner) return false;
    const { scaling } = pool;
    if (scaling?.kind !== "table") return true;
    const level = scaling.by === "classLevel" ? entry?.level : next.classes.reduce((sum, candidate) => sum + candidate.level, 0);
    return !!level && scaling.table[Math.min(level, scaling.table.length) - 1] > 0;
  });
  return missing.length ? { ...next, pools: [...next.pools, ...missing] } : next;
}
