import type { PcCatalogOptionDetail, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureId, PcOrigin, PcPoolDefinition, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { pcSpellResourcePool } from "../pcSpellGrants.js";
import { hasArcaneRecovery } from "../pcClassRules.js";
import { calculatePcSheet, initialPcPlayState } from "../pcSheet.js";
import { CONSUMES, PC_SUBCLASS_MARK, pcWithOptionMarks, UNLINKED } from "./marks.js";
import { replaceWhere, same } from "./origins.js";

// ─── Links to pools ───────────────────────────────────────────────────────────

const ANY_ENTITY: Parameters<typeof calculatePcSheet>[0] = { ac: 10, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } };

/** The reviewed shared dice (catalog-resource-costs D1, D2): a cost links them only at one die. */
const SHARED_DICE: ReadonlySet<string> = new Set(["superiority-dice", "psionic-energy-dice"]);

/**
 * The dice a subclass keeps to itself (D2): a holder whose option belongs to a subclass (`PC_SUBCLASS_MARK`) pays or
 * provides them only on a class of exactly that subclass. Superiority Dice follow the class across copies (D1).
 */
const SUBCLASS_DICE: ReadonlySet<string> = new Set(["psionic-energy-dice"]);

export function pcWithFeatureMarks(origin: PcOrigin, detail: PcCatalogOptionDetail): PcOrigin {
  const source = pcWithOptionMarks(origin, detail);
  const before = source.applied ?? [];
  const kept = before.filter(mark => !mark.startsWith(CONSUMES) && !mark.startsWith(PC_SUBCLASS_MARK));
  // A larger or variable payment of shared dice is never recorded, so it cannot link a one-die spend.
  const costs = (detail.metadata.consumes ?? []).filter(cost => !SHARED_DICE.has(cost.resourceKey) || cost.amount === 1);
  const shared = costs.some(cost => SUBCLASS_DICE.has(cost.resourceKey)) || (detail.metadata.resources ?? []).some(resource => SUBCLASS_DICE.has(resource.key));
  const parent = detail.parent?.kind === "subclass" && shared ? [PC_SUBCLASS_MARK + detail.parent.id] : [];
  const applied = [...kept, ...costs.map(cost => CONSUMES + cost.resourceKey), ...parent];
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
 * Whether a keyed catalog pool belongs to this class instance: its class or its subclass, or, for the reviewed shared dice, a
 * still-held feature on it that was granted the pool. A subclass's dice only come from such a feature (02-R1). A manual
 * (detached) pool or one whose granting feature went never does.
 */
function ownedByClass(build: PcBuild, entry: PcClass, pool: PcPoolDefinition, except?: PcFeatureId): boolean {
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
    const matches = build.pools.filter(pool => pool.resourceKey === key && pool.source.catalogId !== undefined
      && (entry ? ownedByClass(build, entry, pool, feature.id) : species === pool.source.catalogId));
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
export function linkCosts(previous: PcBuild | null, build: PcBuild): PcBuild {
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
  return build.pools.find(pool => !pool.scaling && pool.source.catalogId === option.id && pool.resourceKey === resource.key)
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
