import type {
  PcCatalogChoice, PcCatalogDefense, PcCatalogKind, PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogResource, PcCatalogSpellcasting, PcCatalogSuggestion, PcCatalogValue,
} from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcAcquireEntity, PcAcquireLine, PcAcquirePlan, PcBuild, PcBuildOrigin, PcBuildPatch, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureChoiceSelection,
  PcFeatureId, PcManualPoolId, PcOrigin, PcOriginCustom, PcOriginRef, PcPoolDefinition, PcPoolId, PcRank, PcSkill, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { PC_SPELL_MARK, PC_SPELL_POOL, isPcBookChoice, pcBookChoiceOwns, pcBookRankFits, pcFixedSpell, pcSlotRank, pcSpellKey, pcSpellMark, pcSpellMarks, pcSpellPool, pcSpellResourcePool, pcWithSpellPool, type PcGrantSpell } from "./pcSpellGrants.js";
import { classCasting, hasArcaneRecovery } from "./pcClassRules.js";
import { ABILITY_KEYS } from "./playerCharacter.js";
import { pcVitalEffects } from "./pcVitals.js";
import { PC_FEATURE_DICE_MARK, pcFeatureDiceMark } from "./pcFeatureDice.js";
import { isPcMasteryChoice, PC_MASTERY_MARK } from "./pcMastery.js";
import {
  calculatePcSheet, initialPcPlayState, PC_ATTUNEMENT_MARK, PC_EFFECT_MARK, PC_LIMITS, PC_SKILL_ABILITIES, pcEffectMark, pcWalkingMark,
} from "./pcSheet.js";
import {
  PC_TRAINING_LISTS, pcFixedIdentity, pcHeldIdentity, pcHoldsExpertise, pcHoldsTraining, pcLegacyChoiceCategory, pcSaveOf, pcSkillOf,
  pcTrainingIdentity, pcTrainingKey, pcTypedAnswer, pcTypedFallback, pcTypedTraining, type PcTrainingCategory, type PcTrainingList,
} from "./pcTraining.js";

// ─── Acquiring catalog options ────────────────────────────────────────────────
// A character keeps a snapshot of what it acquires. resolveAcquirePlan lists what one option adds to
// a build, for the client's preview and again on the server, which applies only the confirmed lines.
// refreshPcOrigin brings one held origin up to its option's current version.

/** The feature category a catalog kind is filed under on the sheet. */
export const PC_KIND_CATEGORY: Record<PcCatalogKind, PcFeature["category"]> = {
  class: "class", subclass: "subclass", classFeature: "class", subclassFeature: "subclass", species: "species",
  lineage: "species", background: "background", feat: "feat", optionalFeature: "class",
};

export const pcCatalogOrigin = (option: PcCatalogOptionDetail): PcOrigin => ({
  name: option.name, book: option.source, ...(option.page !== undefined ? { page: option.page } : {}), catalogId: option.id,
  ...(option.revision !== undefined ? { catalogRevision: option.revision } : {}),
});

/** A class, subclass, species or background newly linked to an option: it has answered none of its choices yet. */
export const pcBuildOrigin = (option: PcCatalogOptionDetail): PcBuildOrigin => ({ ...pcCatalogOrigin(option), catalogId: option.id, choices: [] });

/** An origin placed on the build in place of another: linked, it starts with no answers; typed, it has none. */
export function pcNewBuildOrigin(origin: PcOrigin): PcBuildOrigin {
  const { catalogId, ...rest } = origin;
  delete rest.choices;
  return catalogId === undefined ? rest : { ...rest, catalogId, choices: [] };
}

export const pcCatalogParagraphs = (option: PcCatalogOptionDetail): string[] =>
  option.sections.map(section => section.title ? `${section.title}. ${section.text}` : section.text);

// ─── Origins ──────────────────────────────────────────────────────────────────

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const replaceWhere = <T>(list: T[], matches: (entry: T) => boolean, update: (entry: T) => T): T[] =>
  list.map(entry => matches(entry) ? update(entry) : entry);

/** Every origin of a build that can link the catalog. */
export function pcBuildOrigins(build: PcBuild): { ref: PcOriginRef; origin: PcOrigin }[] {
  return [
    ...build.classes.flatMap(entry => [
      { ref: `class:${entry.id}` as const, origin: entry.origin },
      ...(entry.subclass ? [{ ref: `subclass:${entry.id}` as const, origin: entry.subclass }] : []),
    ]),
    ...(build.species ? [{ ref: "species" as const, origin: build.species }] : []),
    ...(build.background ? [{ ref: "background" as const, origin: build.background }] : []),
    ...build.features.map(feature => ({ ref: `feature:${feature.id}` as const, origin: feature.source })),
    ...build.spellSources.map(source => ({ ref: `spellSource:${source.id}` as const, origin: source.origin })),
    ...build.pools.map(pool => ({ ref: `pool:${pool.id}` as const, origin: pool.source })),
  ];
}

export const pcOriginAt = (build: PcBuild, ref: PcOriginRef): PcOrigin | undefined =>
  pcBuildOrigins(build).find(entry => entry.ref === ref)?.origin;

/** An origin reference's kind and local ID, which can contain colons itself. */
export function parsePcOriginRef(ref: string): { kind: string; id: string } {
  const at = ref.indexOf(":");
  return at < 0 ? { kind: ref, id: "" } : { kind: ref.slice(0, at), id: ref.slice(at + 1) };
}

function updateOwnerOrigin(build: PcBuild, ref: PcOriginRef, update: <T extends PcOrigin>(origin: T) => T): PcBuild {
  const { kind, id } = parsePcOriginRef(ref);
  switch (kind) {
    case "class": return { ...build, classes: replaceWhere(build.classes, entry => entry.id === id, entry => ({ ...entry, origin: update(entry.origin) })) };
    case "subclass": return { ...build, classes: replaceWhere(build.classes, entry => entry.id === id,
      entry => entry.subclass ? { ...entry, subclass: update(entry.subclass) } : entry) };
    case "species": return build.species ? { ...build, species: update(build.species) } : build;
    case "background": return build.background ? { ...build, background: update(build.background) } : build;
    default: return { ...build, features: replaceWhere(build.features, feature => feature.id === id,
      feature => ({ ...feature, source: update(feature.source) })) };
  }
}

/** Whether a reference names one of the build's own origins: a class, subclass, species or background (they hold `choices`). */
export const isPcBuildOriginRef = (ref: string | undefined): ref is PcOriginRef =>
  ref === "species" || ref === "background" || ref?.startsWith("class:") === true || ref?.startsWith("subclass:") === true;

/**
 * The build with answers stored on the class, subclass, species or background they answer (10-r7): each replaces the
 * stored answer to the same choice key, the rest stay. Any other reference stores nothing here.
 */
export function pcWithOriginAnswers(build: PcBuild, ref: PcOriginRef, answers: readonly PcFeatureChoice[]): PcBuild {
  if (!isPcBuildOriginRef(ref) || answers.length === 0) return build;
  return updateOwnerOrigin(build, ref, origin => ({
    ...origin, choices: [...new Map([...origin.choices ?? [], ...answers].map(choice => [choice.key, choice])).values()],
  }));
}

/** The build with these answers of a class, subclass, species or background gone, and their `choice.<key>.` marks. */
export function pcWithoutOriginAnswers(build: PcBuild, ref: PcOriginRef, keys: ReadonlySet<string>): PcBuild {
  if (!isPcBuildOriginRef(ref) || keys.size === 0) return build;
  return updateOwnerOrigin(build, ref, origin => {
    const kept = { ...origin, applied: (origin.applied ?? []).filter(mark => !markOf(mark, keys)) };
    if ("choices" in origin && Array.isArray(origin.choices)) Object.assign(kept, { choices: origin.choices.filter(answer => !keys.has(answer.key)) });
    if (kept.applied.length === 0) delete (kept as PcOrigin).applied;
    return kept;
  });
}

/**
 * `next`, a save of `previous`, without the stored picks whose feature or spell it no longer holds (10r7-R1): a feature
 * acquired for a choice (`from`) or a spell a choice gave, removed from the build or relinked, no longer answers that choice, which
 * reopens; the answer's other picks stay. Only while the origin links the same option on both sides: a replaced origin
 * starts again with no answers.
 */
export function pcWithoutLostPicks(previous: PcBuild, next: PcBuild): PcBuild {
  const same = (ref: PcOriginRef) => {
    const now = pcOriginAt(next, ref)?.catalogId;
    return now !== undefined && pcOriginAt(previous, ref)?.catalogId === now;
  };
  const lost = new Map<PcOriginRef, (choice: string, selection: PcFeatureChoiceSelection) => boolean>();
  const drop = (ref: PcOriginRef, test: (choice: string, selection: PcFeatureChoiceSelection) => boolean) => {
    const before = lost.get(ref);
    lost.set(ref, before ? (choice, selection) => before(choice, selection) || test(choice, selection) : test);
  };
  // A feature relinked to another option no longer holds its pick either (14b-R8).
  const held = new Map(next.features.map(feature => [feature.id, feature.source.catalogId]));
  for (const feature of previous.features) {
    const { from } = feature;
    if (!from || (held.has(feature.id) && held.get(feature.id) === feature.source.catalogId) || !same(from.ref)) continue;
    drop(from.ref, (choice, selection) => choice === from.choice && selection.catalogId !== undefined && selection.catalogId === feature.source.catalogId);
  }
  // Releasing one local copy reopens only the pick that created it. A manual copy of
  // the same compendium spell on that very source cannot answer the choice.
  const remaining = new Set(next.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const old = new Map(previous.spellSources.flatMap(source => source.spells.map(spell => [spell.id, spell.spellId] as const)));
  for (const { ref, origin } of pcTrainingOwners(previous)) {
    if (!same(ref)) continue;
    for (const mark of pcSpellMarks(origin)) {
      if (!mark.choice || remaining.has(mark.id)) continue;
      drop(ref, (choice, selection) => pcSpellKey(choice) === mark.choice && old.get(mark.id) === selection.spellId);
    }
  }
  let build = next;
  for (const [ref, test] of lost) {
    if (ref.startsWith("feature:")) {
      build = { ...build, features: replaceWhere(build.features, feature => `feature:${feature.id}` === ref, feature => ({
        ...feature, choices: feature.choices.map(choice => ({ ...choice, selections: choice.selections.filter(pick => !test(choice.key, pick)) }))
          .filter((choice, index) => choice.selections.length || !feature.choices[index].selections.length),
      })) };
      continue;
    }
    build = updateOwnerOrigin(build, ref, origin => origin.choices ? {
      ...origin, choices: origin.choices
        .map(choice => ({ ...choice, selections: choice.selections.filter(selection => !test(choice.key, selection)) }))
        .filter((choice, index) => choice.selections.length > 0 || origin.choices![index].selections.length === 0),
    } : origin);
  }
  return build;
}

// ─── Class rules ──────────────────────────────────────────────────────────────

/** Whether a class gets spells at some level, whatever its level now. */
const isCaster = (entry: PcClass) => classCasting({ ...entry, level: PC_LIMITS.level }).maxSpellLevel >= 0;
const withoutSubclass = (entry: PcClass): PcClass => ({ ...entry, subclass: undefined });

/** A build saved before class rules, such as a Fighter that casts because its subclass is named Eldritch Knight. */
const castsBySubclassName = (entry: PcClass) => !entry.rules && isCaster(entry) && !isCaster(withoutSubclass(entry));

function hasRules(entry: PcClass, block: "spellcasting" | "subclassSpellcasting", spellcasting: PcCatalogSpellcasting | undefined): boolean {
  if (block === "spellcasting") {
    return entry.rules ? !spellcasting || entry.rules.spellcasting !== undefined : !spellcasting && castsBySubclassName(entry);
  }
  // A rules block switches off the class-name tables, so a subclass never adds one to a class that casts by name.
  return entry.rules?.subclassSpellcasting !== undefined || (!entry.rules && isCaster(withoutSubclass(entry)));
}

/** The class block also carries the class's own capabilities: Arcane Recovery (06) and Unarmored Movement (08). */
function withRules(
  entry: PcClass, block: "spellcasting" | "subclassSpellcasting", spellcasting: PcCatalogSpellcasting | undefined,
  { arcaneRecovery, unarmoredMovementByLevel }: Pick<PcCatalogMetadata, "arcaneRecovery" | "unarmoredMovementByLevel"> = {},
): PcClass {
  const rules = { ...entry.rules };
  if (spellcasting) rules[block] = spellcasting;
  else delete rules[block];
  if (block === "spellcasting") {
    if (arcaneRecovery) rules.arcaneRecovery = true;
    else delete rules.arcaneRecovery;
    if (unarmoredMovementByLevel) rules.unarmoredMovementByLevel = [...unarmoredMovementByLevel];
    else delete rules.unarmoredMovementByLevel;
  }
  return { ...entry, rules };
}

// ─── Links to pools ───────────────────────────────────────────────────────────

const ANY_ENTITY: Parameters<typeof calculatePcSheet>[0] = { ac: 10, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } };

// A parent may be the only acquisition request. Keep the child's resource key on its own source
// so a pool confirmed after the feature can still be linked, without matching display names.
const CONSUMES = "consumes.";
const UNLINKED = "unlinked.";
/** The reviewed shared dice (catalog-resource-costs D1, D2): a cost links them only at one die. */
const SHARED_DICE: ReadonlySet<string> = new Set(["superiority-dice", "psionic-energy-dice"]);
/**
 * The dice a subclass keeps to itself (D2): a holder whose option belongs to a subclass (`PC_SUBCLASS_MARK`) pays or
 * provides them only on a class of exactly that subclass. Superiority Dice follow the class across copies (D1).
 */
const SUBCLASS_DICE: ReadonlySet<string> = new Set(["psionic-energy-dice"]);
/** Server-owned on a feature whose option is a subclass's and pays or provides its subclass's dice: `subclass.<catalogId>`. */
export const PC_SUBCLASS_MARK = "subclass.";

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
function linkCosts(previous: PcBuild | null, build: PcBuild): PcBuild {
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
function withoutSubmittedSharedLinks(previous: PcBuild, next: PcBuild): PcBuild {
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
function withoutRetiredPools(previous: PcBuild, next: PcBuild): PcBuild {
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
function lostBuiltInPools(before: PcBuild, after: PcBuild): Set<string> {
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

// ─── The plan ─────────────────────────────────────────────────────────────────

export interface PcAcquireContext {
  build: PcBuild;
  /** Shows which speeds and senses the character already has. */
  entity?: PcAcquireEntity;
  classId?: PcClassId;
  /** Defaults to the class's level in `build`. */
  classLevel?: number;
  characterLevel: number;
  /** The feature that holds the option, for one that can be taken twice. Defaults to the last one. */
  featureId?: PcFeatureId;
  /** Answers by choice key. Defaults to the holding feature's. */
  selections?: PcFeatureChoice[];
  /**
   * The answers are ones the character already took, re-read for what they gave (a change plan): a value they made
   * held is not judged ineligible again (02). Without it every pick is judged before it is taken.
   */
  answered?: boolean;
  /**
   * The owner's saved answers, given by the client's preview only. A substitute whose picks are exactly the saved ones,
   * all made, is read again for what it gave: the training it gave itself does not rule it out. Other picks are judged.
   */
  saved?: readonly PcFeatureChoice[];
  /** Visible held feat details when resolving Potent Dragonmark. */
  options?: ReadonlyMap<number, PcCatalogOptionDetail>;
}

const CLASS_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "classFeature", "subclassFeature"];
const ORIGIN_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "species", "background"];
/** Held as an origin of the build itself. Every other kind is held as a feature. */
export const isPcOriginKind = (kind: PcCatalogKind) => ORIGIN_KINDS.includes(kind);

export function pcAcquireOwner(option: PcCatalogOptionDetail, { build, classId, featureId }: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcOriginRef | undefined {
  const ref = option.kind === "class" || option.kind === "subclass" ? classId && `${option.kind}:${classId}` as const
    : option.kind === "species" || option.kind === "background" ? option.kind
      : undefined;
  if (isPcOriginKind(option.kind)) return ref && pcOriginAt(build, ref)?.catalogId === option.id ? ref : undefined;
  const copies = build.features.filter(entry => entry.source.catalogId === option.id && (!featureId || entry.id === featureId));
  const feature = classId && !featureId ? copies.filter(entry => entry.classId === classId).at(-1) ?? copies.filter(entry => !entry.classId).at(-1) : copies.at(-1);
  return feature && `feature:${feature.id}`;
}

const ownerFeature = (build: PcBuild, owner: PcOriginRef | undefined) =>
  owner?.startsWith("feature:") ? build.features.find(feature => `feature:${feature.id}` === owner) : undefined;

/**
 * Costs, counters, per-class-level maximum HP and dice by class level (`featureDice`, catalog-effects-gaps 04) count only
 * toward one class, so they need an unambiguous owner.
 */
const followsOneClass = ({ metadata, choices }: PcCatalogOptionDetail) =>
  metadata.spellSuggestions?.some(spell => spell.spellGrant?.terms && spell.spellGrant.levelBasis === "classLevel")
  || choices.some(choice => choice.kind === "spell" && choice.spellGrant?.terms && choice.spellGrant.levelBasis === "classLevel")
  || !!metadata.consumes?.length || !!metadata.resources?.length || metadata.hitPointBonus?.by === "class" || !!metadata.featureDice?.length;

/** The class a class option belongs to: the one named, else the one that links its parent. */
function owningClass(option: PcCatalogOptionDetail, { build, classId, featureId }: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcClass | undefined {
  const linked = featureId && build.features.find(feature => feature.id === featureId)?.classId;
  if (linked || classId) return build.classes.find(entry => entry.id === (linked || classId));
  const parent = option.parent?.id;
  if (parent === undefined) return undefined;
  const owners = build.classes.filter(entry => entry.origin.catalogId === parent || entry.subclass?.catalogId === parent);
  if (owners.length > 1 && followsOneClass(option)) return undefined;
  return owners[0];
}

/**
 * The class a class option with costs, counters, maximum HP per class level or dice by class level follows when the player
 * names none ("Its own class"): the one class that holds its parent, so its costs reach that class's pools (13-F001), its
 * HP counts that class's levels (catalog-vitals 02) and its dice read that class's level (catalog-effects-gaps 04). An ambiguous owner, or an option with nothing to link, names none.
 */
export function pcOwningClassId(option: PcCatalogOptionDetail, build: PcBuild): PcClassId | undefined {
  if (!followsOneClass(option)) return undefined;
  return owningClass(option, { build })?.id;
}

/** A progression heading (e.g. Champion) passes its class on to the class features it grants in turn. */
export function pcGrantClassId(owner: PcCatalogKind, target: PcCatalogKind, classId: PcClassId | undefined) {
  if (owner === "class" || owner === "subclass") return classId;
  if ((owner === "classFeature" || owner === "subclassFeature") && (target === "classFeature" || target === "subclassFeature")) return classId;
  return undefined;
}

const abilityOf = (value: string | undefined): PcAbility | undefined => ABILITY_KEYS.find(key => key === value?.trim().toLowerCase().slice(0, 3));
const signed = (amount: number) => amount >= 0 ? `+${amount}` : String(amount);

const selectionsOf = (choice: Pick<PcCatalogChoice, "key">, selections: PcFeatureChoice[]) =>
  selections.find(entry => entry.key === choice.key)?.selections ?? [];
const isCastingAbilityChoice = (choice: PcCatalogChoice) => choice.kind === "ability" && choice.context === "spellcasting";
const selectedCastingChoice = (option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>) =>
  option.choices.find(choice => isCastingAbilityChoice(choice) && inSelected(selected)(choice));

type SpellOffer = Pick<PcCatalogSuggestion, "spellGrant" | "mode" | "level">;
const spellGroup = (option: PcCatalogOptionDetail, offer: SpellOffer) =>
  option.metadata.spellGroups?.find(group => group.id === offer.spellGrant?.groupId);

// The owner holds this mark. A pick's key includes the choice and spell ID.
// A suggestion's key includes the spell and printing. Gates and payments can change on refresh.
function spellLine(key: string, { spellGrant, branch }: PcGrantSpell) {
  return spellGrant ? pcSpellKey(key, spellGrant.groupId, branch?.groupId, branch?.alternativeId) : pcSpellKey(key);
}

/** The lists the character's classes cast from, as a Level stop picks them (`classSpellAsk`): what `ownList` reads. */
export function pcCastingListIds({ classes }: Pick<PcBuild, "classes">): number[] {
  return classes.flatMap(({ rules, origin, subclass }) => {
    const { spellcasting, subclassSpellcasting } = rules ?? {};
    if (!spellcasting && !subclassSpellcasting) return [];
    const own = spellcasting !== undefined && spellcasting.progression !== "none";
    const id = own || !subclassSpellcasting ? origin.catalogId : subclass?.catalogId;
    return id === undefined ? [] : [id];
  });
}

/** A spell pick may inherit its branch without repeating it on the choice itself. */
export function pcChoiceBranch(option: PcCatalogOptionDetail, choice: PcCatalogChoice) {
  return choice.branch ?? (choice.kind === "spell" ? spellGroup(option, choice)?.branch : undefined);
}

function spellOffered(option: PcCatalogOptionDetail, offer: SpellOffer, selected: ReadonlyMap<string, string>, context: PcAcquireContext, limit: number) {
  const group = spellGroup(option, offer);
  if (offer.mode === "expanded" || (offer.spellGrant && (!group || !inSelected(selected)(group)))) return false;
  if (offer.spellGrant?.terms?.kind === "resource" && !owningClass(option, context)) return false;
  const basis = offer.spellGrant?.levelBasis;
  const level = basis === "classLevel" ? context.classLevel ?? owningClass(option, context)?.level ?? 0
    : basis === "characterLevel" ? context.characterLevel : basis === "slotLevel" ? pcSlotRank(context.build.classes) : limit;
  return offer.level === undefined || offer.level <= level;
}

function groupAbility(option: PcCatalogOptionDetail, answers: PcFeatureChoice[], group: NonNullable<PcCatalogMetadata["spellGroups"]>[number]) {
  const choice = option.choices.find(entry => entry.key === group.abilityChoiceKey && isCastingAbilityChoice(entry));
  return group.ability ?? (choice && abilityOf(selectionsOf(choice, answers)[0]?.key));
}

/** The ability of a spell source that follows no class. */
function castingAbility(option: PcCatalogOptionDetail, selections: PcFeatureChoice[], choice: PcCatalogChoice | undefined): PcAbility | undefined {
  const selected = pcSelectedBranches(option, selections);
  const groups = option.metadata.spellGroups?.filter(inSelected(selected));
  if (groups?.length === 1 && (groups[0].ability || groups[0].abilityChoiceKey)) return groupAbility(option, selections, groups[0]);
  const fixed = option.metadata.spellcasting?.ability ?? abilityOf(option.metadata.spellcastingAbility);
  return fixed ?? (choice && abilityOf(selectionsOf(choice, selections)[0]?.key));
}

/**
 * Whether a held feature's stored choice is answered. An answer to its spellcasting ability that never reached the
 * feature's own spell source (made before the answer, so without an ability) is not: it is asked again, and the
 * answer then sets the source's ability (P7-origin-R1).
 */
export function pcFeatureChoiceAnswered(build: PcBuild, option: PcCatalogOptionDetail, feature: PcFeature, choice: PcCatalogChoice): boolean {
  const stored = feature.choices.find(entry => entry.key === choice.key);
  if (!stored) return false;
  // A typed training answer is answered by its count of real, distinct values, not by any stored pick (09-R6).
  if (choice.kind === "manual" && choice.training) {
    const texts = stored.selections.flatMap(pick => (pick.label || pick.key).split(/\r?\n/));
    return pcTypedAnswer(choice.training.kind, texts, choice.training.count).entries.length >= choice.training.count;
  }
  if (choice.kind === "spell") return stored.selections.length >= choice.count;
  // A weapon mastery award, as its plan judges it: by the distinct offered kinds it holds (09-R3).
  if (isPcMasteryChoice(choice)) return new Set(stored.selections.map(pick => pick.key).filter(key => choice.values.some(value => value.value === key))).size >= choice.count;
  if (!isCastingAbilityChoice(choice)) return true;
  return !build.spellSources.some(source => ownSource(option, `feature:${feature.id}`)(source) && source.ability === undefined);
}

/** The key prefix of a class's or subclass's optional-feature progression picks (`optionalfeatureProgression-<group>-<level>`). */
const PROGRESSION_PICK = "optionalfeatureProgression-";

/**
 * What one of an owner's optional-feature progression picks cannot take: the optional features of the pick's families
 * that the owner grants outright (its `grant` links, the 2014 Way of the Four Elements' Elemental Attunement). The pick
 * keeps the live family otherwise. Only links this read can see count, so an unavailable target is never named, and
 * no other choice, owner or family is affected.
 */
export function pcProgressionGrantIds(owner: Pick<PcCatalogOptionDetail, "references">, choice: PcCatalogChoice): ReadonlySet<number> {
  if (choice.kind !== "optionalFeature" || !choice.key.startsWith(PROGRESSION_PICK)) return new Set();
  const { families } = choice.filter;
  return new Set(owner.references
    .filter(({ relation, option }) => relation === "grant" && option.kind === "optionalFeature" && !option.hidden
      && (option.families ?? []).some(family => families.includes(family)))
    .map(reference => reference.option.id));
}

/**
 * The spells a package's spell choice never takes, by lower-case name (Q72). In a group of exactly two packages, where
 * the choice's package names no spell and the other names its spells and asks for none, the choice is that grant's
 * "if you already know it, a different spell" (Cold Caster's Ray of Frost, Light Bringer's Light): the named spell,
 * in any printing, is not offered there. Any other shape excludes nothing.
 */
export function pcSiblingNamedSpells(option: Pick<PcCatalogOptionDetail, "metadata" | "choices">, choice: PcCatalogChoice): ReadonlySet<string> {
  const branch = choice.kind === "spell" ? choice.branch : undefined;
  const group = branch && option.metadata.groups?.find(entry => entry.id === branch.groupId);
  if (!branch || group?.alternatives.length !== 2) return new Set();
  const packages = (own: boolean) => new Set((option.metadata.spellGroups ?? [])
    .filter(entry => entry.branch?.groupId === branch.groupId && (entry.branch.alternativeId === branch.alternativeId) === own).map(entry => entry.id));
  const named = (ids: Set<string>) => (option.metadata.spellSuggestions ?? [])
    .filter(spell => spell.mode !== "expanded" && spell.spellGrant && ids.has(spell.spellGrant.groupId));
  const asks = option.choices.some(entry => entry.kind === "spell" && entry.branch?.groupId === branch.groupId && entry.branch.alternativeId !== branch.alternativeId);
  if (asks || named(packages(true)).length > 0) return new Set();
  return new Set(named(packages(false)).map(spell => spell.name.toLowerCase()));
}

/** A stored progression pick its owner now grants outright, and the pick's own feature, which stays once as that grant. */
export interface PcPickNowGranted {
  choiceKey: string;
  selection: PcFeatureChoiceSelection;
  featureId?: PcFeatureId;
  /** The grant's level, where the kept feature now sits. */
  level?: number;
  /** For `refreshIssues`: the answer no longer counts, and the choice is open again. */
  message: string;
}

/**
 * The stored progression picks of a held class or subclass that `option`, its current version, grants outright at a
 * level the class has reached (design §1, 05-R4): a mandatory grant cannot answer a free pick. Only the owner's own
 * answers and the features picked for them count, matched by catalog ID, never by name. A hidden or missing grant, an
 * unreached one, another owner's pick and an independent copy name nothing.
 */
export function pcPicksNowGranted(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail): PcPickNowGranted[] {
  const { kind, id } = parsePcOriginRef(ref);
  const entry = build.classes.find(candidate => candidate.id === id);
  const origin = kind === "class" ? entry?.origin : kind === "subclass" ? entry?.subclass : undefined;
  if (!entry || origin?.catalogId !== option.id) return [];
  const grantLevels = new Map<number, number | undefined>();
  for (const { relation, option: target, level } of option.references) {
    if (relation === "grant" && (level === undefined || level <= entry.level) && !grantLevels.has(target.id)) grantLevels.set(target.id, level);
  }
  const used = new Set<PcFeatureId>();
  return (origin.choices ?? []).flatMap(choice => {
    const definition = option.choices.find(candidate => candidate.key === choice.key);
    const granted = definition ? pcProgressionGrantIds(option, definition) : new Set<number>();
    return choice.selections.flatMap(selection => {
      const catalogId = selection.catalogId;
      if (catalogId === undefined || !granted.has(catalogId) || !grantLevels.has(catalogId)) return [];
      const feature = build.features.find(candidate => !used.has(candidate.id) && candidate.source.catalogId === catalogId
        && candidate.from?.ref === ref && candidate.from.choice === choice.key);
      if (feature) used.add(feature.id);
      const level = grantLevels.get(catalogId);
      return [{
        choiceKey: choice.key, selection, ...(feature ? { featureId: feature.id } : {}), ...(level !== undefined ? { level } : {}),
        message: `${definition!.label}: ${option.name} now grants ${selection.label}, which stays as that grant and no longer counts as a pick. Choose another.`,
      }];
    });
  });
}

/** `build` with those picks' answers removed from the owner (reopening the choice) and each pick's feature kept as the grant. */
function withPicksAsGrants(build: PcBuild, ref: PcOriginRef, picks: readonly PcPickNowGranted[]): PcBuild {
  if (picks.length === 0) return build;
  const kept = updateOwnerOrigin(build, ref, origin => origin.choices ? {
    ...origin, choices: origin.choices
      .map(choice => ({ ...choice, selections: choice.selections.filter(selection => !picks.some(pick => pick.choiceKey === choice.key && pick.selection === selection)) }))
      .filter((choice, index) => choice.selections.length > 0 || origin.choices![index].selections.length === 0),
  } : origin);
  return {
    ...kept, features: kept.features.map(feature => {
      const pick = picks.find(entry => entry.featureId === feature.id);
      if (!pick) return feature;
      const grant = { ...feature, ...(pick.level !== undefined ? { level: pick.level } : {}) };
      delete grant.from;
      return grant;
    }),
  };
}

/** Whether the option's spells belong to its class's own spell source. */
function castsWithClass(option: PcCatalogOptionDetail, entry: PcClass | undefined): entry is PcClass {
  if (!entry || !CLASS_KINDS.includes(option.kind)) return false;
  if (option.choices.some(isPcBookChoice)) return true;
  const { spellcasting } = option.metadata;
  const block = option.kind === "class" ? "spellcasting" : option.kind === "subclass" ? "subclassSpellcasting" : undefined;
  return isCaster(block && !hasRules(entry, block, spellcasting) && (spellcasting || block === "spellcasting") ? withRules(entry, block, spellcasting) : entry);
}

const ownSource = (option: PcCatalogOptionDetail, owner: PcOriginRef | undefined) => (source: PcSpellSource) =>
  source.origin.catalogId === option.id && source.classId === undefined
  && (owner?.startsWith("feature:") ? `feature:${source.featureId}` === owner : source.featureId === undefined);

/**
 * The spell sources that hold a class's own spells. Without a linked one, that is the source made
 * before class links existed or left by a removed class, which is linked once the plan is applied.
 */
export function pcClassSpellSources(build: PcBuild, entry: PcClass): PcSpellSource[] {
  const linked = build.spellSources.filter(source => source.classId === entry.id && !source.featureId);
  if (linked.length > 0) return linked;
  const unlinked = build.spellSources.find(({ classId, featureId, origin }) => classId === undefined && featureId === undefined
    && [entry.origin, entry.subclass].some(link => link && (origin.catalogId !== undefined
      ? origin.catalogId === link.catalogId : same(origin.name, link.name))));
  return unlinked ? [unlinked] : [];
}

/** The destination of one finite value of a choice: its typed category, else the choice's own (design §2). */
function valueCategory(choice: PcCatalogChoice, value: Pick<PcCatalogValue, "value" | "category">): PcTrainingCategory | undefined {
  return pcTypedTraining(value)?.category ?? (value.category === undefined ? pcLegacyChoiceCategory(choice) : undefined);
}
/** Whether every value of a proficiency choice is a tool (a typed tool pool, or an older choice named for tools). */
const isToolValues = (choice: PcCatalogChoice) => choice.kind === "proficiency"
  && (choice.values.length === 0 ? pcLegacyChoiceCategory(choice) === "tool" : choice.values.every(value => valueCategory(choice, value) === "tool"));

export const sensePattern = (sense: string) => new RegExp(`^\\s*${sense}\\b\\D*(\\d+)`, "i");
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The custom parts of the background an option is, when the build holds it as its background. */
function backgroundCustomOf(option: PcCatalogOptionDetail, build: PcBuild): PcOriginCustom | undefined {
  return option.kind === "background" && build.background?.catalogId === option.id ? build.background.custom : undefined;
}

/** A background's choice of tools: its training list is tools, or it is typed under a tool-like key ("Choose 1 musical instrument"). */
export const isPcToolChoice = (choice: PcCatalogChoice) => isToolValues(choice)
  || (choice.kind === "manual" && (choice.training ? choice.training.kind === "tool" : /tool|instrument|gaming|kit/i.test(choice.key)));

/** A skill by name or typed answer (`skill:arcana`). */
const skillOf = (value: string) => pcSkillOf(value.replace(/^skill:/i, ""));

/**
 * The skills a choice of Expertise may raise (N2): those the character is proficient in, and those at Expertise set by
 * hand (as on a character built before the choice existed), so a held Expertise can be named as the answer, leaving out
 * every skill another answer claims for Expertise: a feature's, or a class's, subclass's, species' or background's stored
 * one, even before its rank is raised (a claim stored by the same save, 10cut-A1, A3). `asker` is who asks: a feature's
 * own answers are offered again, and an origin's answers to `choiceKeys` (the choice asking, and the others its request
 * answers, which the plan judges in order). `granted` are the skills the asking plan gives before the choice (a feat's
 * own skill pick): they count as held, and a claim elsewhere still leaves them out (10cut-A3).
 */
export function pcExpertiseSkills(build: PcBuild, asker?: PcOriginRef, choiceKeys?: string | readonly string[], granted: Iterable<PcSkill> = []): Set<PcSkill> {
  const answers = [
    ...build.features.flatMap(feature => feature.choices.map(choice => ({ ref: `feature:${feature.id}` as const, choice }))),
    ...pcBuildOrigins(build).flatMap(({ ref, origin }) => isPcBuildOriginRef(ref) ? (origin.choices ?? []).map(choice => ({ ref, choice })) : []),
  ];
  const keys = new Set(typeof choiceKeys === "string" ? [choiceKeys] : choiceKeys);
  const own = (ref: PcOriginRef, key: string) => ref === asker && (ref.startsWith("feature:") || keys.has(key));
  const claimed = new Set(answers.filter(({ ref, choice }) => choice.rank === "expertise" && !own(ref, choice.key))
    .flatMap(({ choice }) => choice.selections.flatMap(selection => skillOf(selection.key) ?? [])));
  const given = new Set(granted);
  return new Set((Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).filter(skill => {
    const rank = build.skills[skill]?.rank;
    return (rank === "proficient" || rank === "expertise" || given.has(skill)) && !claimed.has(skill);
  }));
}

/** The skill an Expertise answer names, plain (`stealth`) or typed (`skill:stealth`). */
export const pcExpertiseSkillOf = (key: string): PcSkill | undefined => skillOf(key);

/**
 * Whether an Expertise choice offers a value: a skill among `eligible` (pcExpertiseSkills), or a tool the character
 * holds or this plan gives (`toolsGiven`, by name), as the plan judges it. `own` are the values the edited answer already
 * holds, which stay offered.
 */
export function pcExpertiseOffers(value: PcCatalogValue, eligible: ReadonlySet<PcSkill>, build: PcBuild, toolsGiven: readonly string[] = [], own: readonly string[] = []): boolean {
  const typed = pcTypedTraining(value);
  if (typed?.category === "tool") {
    const identity = pcTrainingIdentity("tool", typed.key);
    // A tool already at Expertise is not raised again, unless the answer being edited is the one that raised it (09-R5).
    if (pcHoldsExpertise(build, "tool", typed.key) && !own.includes(value.value)) return false;
    return pcHoldsTraining(build, "tool", typed.key) || toolsGiven.some(name => pcTrainingIdentity("tool", name) === identity);
  }
  if (typed && typed.category !== "skill") return false;
  const skill = skillOf(value.value);
  return skill !== undefined && eligible.has(skill);
}

/**
 * As many skills and tools as a background grants, fixed and chosen: what Other proficiencies replaces, so
 * its custom lists hold as many (two skills and one tool for a typed background, which has no entry).
 */
export function pcBackgroundGrantCounts(option: PcCatalogOptionDetail | undefined, answers: readonly PcFeatureChoice[] = []): { skills: number; tools: number } {
  if (!option) return { skills: 2, tools: 1 };
  // Only one alternative of a group is held (14b-R5): the selected one counts, else the largest while none is chosen.
  const selected = pcSelectedBranches(option, answers);
  const count = (kind: "skill" | "tool", member: (entry: Branched) => boolean) =>
    (option.metadata.proficiencies ?? []).filter(entry => entry.kind === kind && member(entry)).length
    + option.choices.filter(choice => member(choice) && (kind === "skill" ? choice.kind === "skill" : isPcToolChoice(choice)))
      .reduce((sum, choice) => sum + ("count" in choice ? choice.count : 1), 0);
  const total = (kind: "skill" | "tool") => count(kind, entry => entry.branch === undefined)
    + (option.metadata.groups ?? []).reduce((sum, group) => {
      const of = (alternativeId: string) => count(kind, entry => entry.branch?.groupId === group.id && entry.branch.alternativeId === alternativeId);
      const picked = selected.get(group.id);
      return sum + (picked !== undefined ? of(picked) : Math.max(0, ...group.alternatives.map(alternative => of(alternative.id))));
    }, 0);
  return { skills: total("skill"), tools: total("tool") };
}

/**
 * Why a Compendium background's custom part cannot replace its standard part, or undefined: a part saved
 * blank or short would take the standard part away with nothing in its place (p4e-R2). Only a part that
 * changed from the stored one is checked, so a later change to the background refuses no unrelated save.
 */
export function pcCustomPartIssue(
  custom: PcOriginCustom, stored: PcOriginCustom | undefined, option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[] = [],
): { part: "abilities" | "skills" | "tools"; message: string } | undefined {
  const changed = (part: "abilities" | "skills" | "tools") => custom[part] !== undefined && JSON.stringify(custom[part]) !== JSON.stringify(stored?.[part]);
  if (changed("abilities") && custom.abilities?.length === 0) return { part: "abilities", message: "Place the increases, or turn Any ability off." };
  const counts = pcBackgroundGrantCounts(option, answers);
  for (const part of ["skills", "tools"] as const) {
    const count = counts[part];
    if (changed(part) && custom[part]?.length !== count) {
      return { part, message: `Choose ${count} ${part === "skills" ? (count === 1 ? "skill" : "skills") : (count === 1 ? "tool" : "tools")}, as many as the background grants, or turn Other proficiencies off.` };
    }
  }
  return undefined;
}

/** Whether a background's choice is one of the standard parts its custom parts replace (a present key replaces). */
export function pcReplacedByCustom(choice: PcCatalogChoice, custom: PcOriginCustom): boolean {
  return (custom.abilities !== undefined && (choice.kind === "weightedAbility" || (choice.kind === "ability" && !isCastingAbilityChoice(choice))))
    || (custom.feat !== undefined && (choice.kind === "feat" || (choice.kind === "catalog" && choice.options.every(target => target.kind === "feat"))))
    || (custom.skills !== undefined && choice.kind === "skill")
    || (custom.tools !== undefined && isPcToolChoice(choice));
}

/** The converter reserves this choice for EFA's Potent Dragonmark. Look up held feats by ID, never by display name. */
export function pcDragonmarkSources(option: PcCatalogOptionDetail, build: PcBuild): number[] {
  if (option.kind !== "feat" || !option.choices.some(choice => choice.key === "dragonmark-ability")) return [];
  return [...new Set(build.features.flatMap(feature => feature.source.catalogId !== option.id && feature.source.catalogId !== undefined
    && feature.category === "feat" ? [feature.source.catalogId] : []))];
}

function dragonmarkAbility({ build, options }: PcAcquireContext): PcAbility | undefined {
  const abilities = new Set<PcAbility | undefined>();
  for (const feature of build.features) {
    const mark = feature.source.catalogId === undefined ? undefined : options?.get(feature.source.catalogId);
    if (mark?.kind !== "feat" || !mark.families?.includes("D")) continue;
    const choice = selectedCastingChoice(mark, pcSelectedBranches(mark, feature.choices));
    abilities.add(castingAbility(mark, feature.choices, choice));
  }
  return abilities.size === 1 ? [...abilities][0] : undefined;
}

// ─── Exclusive packages (14b) ─────────────────────────────────────────────────
// A group of alternatives (`metadata.groups`: Haunted One's Survivor or a Dark Gift, House Agent's thirteen houses) is
// one question, `branch.<groupId>`, answered with an alternative's ID and stored with the owner's other answers. Only
// the selected alternative's grants and choices are in the plan; none is while the question is open. A linked pick of
// one visible target (Rewarded's PHB Lucky) comes with its alternative and is not asked again. An alternative whose
// linked pick has no visible target (the PHB feat not imported, or hidden from players) is not offered: when none is,
// the question stays open with nothing to pick, for the player to set aside.

export const PC_BRANCH_CHOICE = "branch.";
export const isPcBranchChoice = (key: string) => key.startsWith(PC_BRANCH_CHOICE);

type Branched = { branch?: { groupId: string; alternativeId: string } };
const LINKED_KINDS = new Set<PcCatalogChoice["kind"]>(["lineage", "variant", "catalog"]);
type LinkedChoice = Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }>;
const isLinkedChoice = (choice: PcCatalogChoice): choice is LinkedChoice => LINKED_KINDS.has(choice.kind);
/** The choices whose picks the build holds as features (`from`). */
const PICKED_FEATURE_KINDS = new Set<PcCatalogChoice["kind"]>(["lineage", "variant", "catalog", "feat", "optionalFeature"]);
/** The targets a player may take: a GM's read marks the hidden ones. */
const visibleTargets = (choice: LinkedChoice) => choice.options.filter(target => !target.hidden);

/** The grants and choices one alternative holds. */
function branchMembers(option: PcCatalogOptionDetail, groupId: string, alternativeId: string): { choices: PcCatalogChoice[]; fixed: number } {
  const of = (entry: Branched) => entry.branch?.groupId === groupId && entry.branch.alternativeId === alternativeId;
  const { metadata } = option;
  const fixed = [...metadata.proficiencies ?? [], ...metadata.abilityIncreases ?? [], ...metadata.defenses ?? [], ...metadata.spellGroups ?? []]
    .filter(of).length;
  return { choices: option.choices.filter(of), fixed };
}

/** An alternative can be taken when it holds something and each of its linked picks has enough visible targets. */
function branchAvailable(option: PcCatalogOptionDetail, groupId: string, alternativeId: string): boolean {
  const { choices, fixed } = branchMembers(option, groupId, alternativeId);
  return (choices.length > 0 || fixed > 0) && choices.every(choice => !isLinkedChoice(choice) || visibleTargets(choice).length >= choice.count);
}

/** The linked picks the alternative makes by itself: exactly as many visible targets as it asks. */
const autoPicked = (choice: PcCatalogChoice): choice is LinkedChoice =>
  choice.branch !== undefined && isLinkedChoice(choice) && visibleTargets(choice).length === choice.count;

/** The questions an option's groups ask, one per group, offering the alternatives that can be taken. */
export function pcBranchChoices(option: PcCatalogOptionDetail): PcCatalogChoice[] {
  return (option.metadata.groups ?? []).map(group => {
    const values = group.alternatives.filter(alternative => branchAvailable(option, group.id, alternative.id)).map(alternative => {
      // A feat package is named by its feat, as the player sees it; a house or a family pick by its own label.
      const { choices, fixed } = branchMembers(option, group.id, alternative.id);
      const named = fixed === 0 && choices.length > 0 && choices.every(autoPicked)
        ? choices.flatMap(choice => visibleTargets(choice as LinkedChoice).map(target => target.name)).join(" and ") : undefined;
      return { value: alternative.id, label: named || alternative.label };
    });
    return {
      kind: "proficiency" as const, key: `${PC_BRANCH_CHOICE}${group.id}`, count: 1, values,
      label: values.length > 0 ? group.label : `${group.label}: none of its options is available here`,
    };
  });
}

/**
 * Whether a background's custom parts stand in for everything each alternative of a group holds (14b-R6): Another feat
 * for a feat package. Its question is not asked and none of it is planned. A group of skills or tools (House Agent's
 * houses) is still asked under Other proficiencies: the package chosen sets the custom quotas (14b-R5).
 */
function groupReplacedByCustom(option: PcCatalogOptionDetail, groupId: string, custom: PcOriginCustom | undefined): boolean {
  if (!custom) return false;
  const inGroup = (entry: Branched) => entry.branch?.groupId === groupId;
  const { metadata } = option;
  const proficiencies = (metadata.proficiencies ?? []).filter(inGroup);
  const increases = (metadata.abilityIncreases ?? []).filter(inGroup);
  const choices = option.choices.filter(inGroup);
  if ([...metadata.defenses ?? [], ...metadata.spellGroups ?? []].some(inGroup)) return false;
  if (proficiencies.some(({ kind }) => kind === "skill" || kind === "tool") || choices.some(choice => choice.kind === "skill" || isPcToolChoice(choice))) return false;
  if (proficiencies.length + increases.length + choices.length === 0) return false;
  return proficiencies.every(({ kind }) => (kind === "skill" && custom.skills !== undefined) || (kind === "tool" && custom.tools !== undefined))
    && (increases.length === 0 || custom.abilities !== undefined)
    && choices.every(choice => pcReplacedByCustom(choice, custom));
}

/** Whether a background's custom parts stand in for this choice of it: its own (`pcReplacedByCustom`), or a group's question whose alternatives they replace whole. */
export function pcChoiceReplacedByCustom(option: PcCatalogOptionDetail, choice: PcCatalogChoice, custom: PcOriginCustom): boolean {
  return isPcBranchChoice(choice.key) ? groupReplacedByCustom(option, choice.key.slice(PC_BRANCH_CHOICE.length), custom) : pcReplacedByCustom(choice, custom);
}

/** Whether a grant or choice of the option is held by its answers: unbranched, or in its group's selected alternative (14b-R5). */
export const pcInSelectedBranch = (option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[]) => inSelected(pcSelectedBranches(option, answers));

/** A choice of the option by key: its own, or the question one of its groups asks. */
export function pcChoiceDefinition(option: PcCatalogOptionDetail, key: string): PcCatalogChoice | undefined {
  return option.choices.find(choice => choice.key === key)
    ?? (isPcBranchChoice(key) ? pcBranchChoices(option).find(choice => choice.key === key) : undefined);
}

/**
 * The alternative selected in each of the option's groups: the answer in `selections`, else the owner's stored one. An
 * answer naming no alternative of its group selects none.
 */
export function pcSelectedBranches(option: PcCatalogOptionDetail, selections: readonly PcFeatureChoice[], stored: readonly PcFeatureChoice[] = []): Map<string, string> {
  const selected = new Map<string, string>();
  for (const group of option.metadata.groups ?? []) {
    const key = `${PC_BRANCH_CHOICE}${group.id}`;
    const picked = (selections.find(answer => answer.key === key) ?? stored.find(answer => answer.key === key))?.selections[0]?.key;
    if (picked !== undefined && group.alternatives.some(alternative => alternative.id === picked)) selected.set(group.id, picked);
  }
  return selected;
}

/** Whether a grant or choice is in the plan: unbranched, or in its group's selected alternative. */
const inSelected = (selected: ReadonlyMap<string, string>) => (entry: Branched) =>
  entry.branch === undefined || selected.get(entry.branch.groupId) === entry.branch.alternativeId;

/** The stored answers of the owner that asks the plan: an origin's own, or a feature's. */
function storedAnswers(option: PcCatalogOptionDetail, context: Pick<PcAcquireContext, "build" | "classId" | "featureId">): PcFeatureChoice[] {
  const owner = pcAcquireOwner(option, context);
  if (!owner) return [];
  return owner.startsWith("feature:") ? ownerFeature(context.build, owner)?.choices ?? [] : pcOriginAt(context.build, owner)?.choices ?? [];
}

/** The selected alternatives of the option as this plan reads them. */
const selectedBranches = (option: PcCatalogOptionDetail, context: PcAcquireContext) =>
  pcSelectedBranches(option, context.selections ?? [], storedAnswers(option, context));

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
 * whose target the choice no longer names was replaced too (a catalog edit from one feat to another, 14b-R1).
 * `accepted`: the selected package's picks this acquisition takes, by choice key, with the targets its plan names for
 * that choice now. The owner's other copies of that choice are replaced, answered again or not (Q54).
 */
export function pcDisplacedFeatures(
  build: PcBuild, owner: PcOriginRef, option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>, answers: readonly PcFeatureChoice[] = [],
  full = false, accepted?: ReadonlyMap<string, ReadonlySet<number>>,
): PcFeature[] {
  if (!isPcBuildOriginRef(owner) || pcOriginAt(build, owner)?.catalogId !== option.id) return [];
  const keys = pcDisplacedBranchKeys(option, selected);
  const linkedKeys = new Set(option.choices.filter(choice => PICKED_FEATURE_KINDS.has(choice.kind)).map(choice => choice.key));
  const stored = pcOriginAt(build, owner)?.choices ?? [];
  const retargeted = (feature: PcFeature, key: string) => {
    const choice = full ? option.choices.find(entry => entry.key === key) : undefined;
    return choice !== undefined && choice.branch !== undefined && inSelected(selected)(choice) && isLinkedChoice(choice)
      && !stored.some(answer => answer.key === key) && !answers.some(answer => answer.key === key)
      && !choice.options.some(target => target.id === feature.source.catalogId);
  };
  return build.features.filter(feature => {
    const { from } = feature;
    if (from?.ref !== owner) return false;
    if (keys.has(from.choice) || retargeted(feature, from.choice)) return true;
    const kept = accepted?.get(from.choice);
    if (kept && (feature.source.catalogId === undefined || !kept.has(feature.source.catalogId))) return true;
    const answer = linkedKeys.has(from.choice) ? answers.find(entry => entry.key === from.choice) : undefined;
    return answer !== undefined && !answer.selections.some(pick => pick.catalogId !== undefined && pick.catalogId === feature.source.catalogId);
  });
}

/**
 * `state` without what the owner's displaced alternatives gave by answer (14b, Q39): their stored answers and typed
 * answer marks, and the features left behind (`pcDisplacedFeatures`) by the normal removal rules (design §1). A feature
 * the player wrote or whose text they changed stays as their own, no longer the choice's pick. Any other goes with its
 * pools and spells, and gives back the points it applied (`pcReleaseIncreaseMarks`, its option in `options`), less
 * what the save's `decrease` already took. Unrelated answers, marks and contributions stay. Training the dropped
 * features and answers gave is released by the caller's claims (`BuildResolver.released`).
 */
export function pcWithoutDisplacedBranches(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>,
  { answers = [], options, decrease, full = false, accepted }: {
    answers?: readonly PcFeatureChoice[]; options?: ReadonlyMap<number, PcCatalogOptionDetail>; decrease?: PcScoreDecrease; full?: boolean;
    accepted?: ReadonlyMap<string, ReadonlySet<number>>;
  } = {},
): { build: PcBuild; entity: PcAcquireEntity } {
  if (!isPcBuildOriginRef(owner)) return state;
  const origin = pcOriginAt(state.build, owner);
  if (!origin || origin.catalogId !== option.id) return state;
  const keys = pcDisplacedBranchKeys(option, selected);
  const features = pcDisplacedFeatures(state.build, owner, option, selected, answers, full, accepted);
  const answered = (origin.choices ?? []).some(answer => keys.has(answer.key)) || (origin.applied ?? []).some(mark => markOf(mark, keys));
  if (!answered && features.length === 0) return state;
  let build = !answered ? state.build : updateOwnerOrigin(state.build, owner, held => {
    const kept: typeof held = { ...held, applied: (held.applied ?? []).filter(mark => !markOf(mark, keys)) };
    if (held.choices) kept.choices = held.choices.filter(answer => !keys.has(answer.key));
    if (kept.applied?.length === 0) delete kept.applied;
    return kept;
  });
  let { entity } = state;
  for (const feature of features) {
    if (feature.source.catalogId === undefined || feature.sourceParagraphs) {
      build = { ...build, features: replaceWhere(build.features, entry => entry.id === feature.id, entry => {
        const kept = { ...entry };
        delete kept.from;
        return kept;
      }) };
      continue;
    }
    const detail = options?.get(feature.source.catalogId);
    if (detail) ({ build, entity } = pcReleaseIncreaseMarks({ build, entity }, `feature:${feature.id}`, feature.source, detail, feature.choices, decrease));
    build = withoutFeature(build, feature.id);
  }
  return pcReconcileTraits(state.build, { build, entity });
}

// ─── Lineage replacement (14b) ────────────────────────────────────────────────
// A lineage's `replacesParentGrants` names the species grants it overwrites (Draconblood: Dragonborn's STR +2; Fleet of
// Foot: Half-Elf's Skill Versatility). While the lineage is held or picked, the species plan leaves them out. The species
// records each with a server-owned `replaced.<id>` mark, `replaced.<id>=<points>` when it gave back points it had
// applied, so its plan, its claims and a change plan read the same thing without the lineage's detail. When the lineage
// goes, the marks go and the points come back; a replaced answer's picks were given up and its choice asks again.

export const PC_REPLACED_MARK = "replaced.";

/** A replaced mark's grant ID and the points it gave back. */
function replacedMark(mark: string): { id: string; points?: number } | undefined {
  if (!mark.startsWith(PC_REPLACED_MARK)) return undefined;
  const [id, points] = mark.slice(PC_REPLACED_MARK.length).split("=");
  return { id, ...(points !== undefined && Number.isInteger(Number(points)) ? { points: Number(points) } : {}) };
}

/**
 * A species' fixed increases and proficiencies by grant ID: the catalog's own, else the one the importer gives a replaced
 * grant (`ability-str`, `skill-perception`, with `-2` on a repeat), so a parent imported without the IDs still matches.
 */
export function pcParentGrants(option: PcCatalogOptionDetail): {
  increases: { id: string; ability: PcAbility; amount: number }[]; proficiencies: { id: string; entry: PcCatalogProficiency }[];
} {
  const { abilityIncreases = [], proficiencies = [] } = option.metadata;
  const nth = <T>(list: readonly T[], index: number, sameAs: (entry: T) => boolean) => list.slice(0, index).filter(sameAs).length;
  const suffix = (repeat: number) => repeat ? `-${repeat + 1}` : "";
  return {
    increases: abilityIncreases.flatMap((entry, index) => {
      const ability = abilityOf(entry.ability);
      if (!ability) return [];
      const id = entry.grantId ?? `ability-${entry.ability}${suffix(nth(abilityIncreases, index, other => other.ability === entry.ability))}`;
      return [{ id, ability, amount: entry.amount }];
    }),
    proficiencies: proficiencies.map((entry, index) => ({
      id: entry.grantId ?? `${entry.kind}-${pcTrainingKey(entry.value)}${suffix(nth(proficiencies, index, other => other.kind === entry.kind && other.value === entry.value))}`,
      entry,
    })),
  };
}

/**
 * The lineages a species' plan reads, for their details: the one picked in `selections`, else the one its stored answer
 * names (the feature held for that answer), then the lineage answered on that lineage's feature (SCAG's Fleet of Foot
 * under Wood Elf Descent, which a feature's pick holds as its answer), and so on while the build holds that one as a
 * feature of its parent's pick too. A second feature held for the same choice is not the current one (14b-R8).
 */
export function pcSpeciesLineageIds(species: PcCatalogOptionDetail, build: PcBuild, selections?: readonly PcFeatureChoice[]): number[] {
  const choice = species.choices.find(entry => entry.kind === "lineage");
  return choice ? pcSelectedLineages(build, species.id, choice.key, selections).map(row => row.id) : [];
}

export const PC_LINEAGE_DEPTH = 4;

/** The linked feature carries the selected package. An explicit answer supersedes an older feature. */
export function pcSelectedLineages(
  build: Pick<PcBuild, "species" | "features">, speciesId: number, key: string, selections?: readonly PcFeatureChoice[],
): { id: number; feature?: PcFeature }[] {
  const origin = build.species?.catalogId === speciesId ? build.species : undefined;
  const answer = (answers: readonly PcFeatureChoice[] | undefined) => answers?.find(entry => entry.key === key)?.selections[0]?.catalogId;
  const picked = (ref: string, catalogId?: number) => build.features.find(feature => feature.from?.ref === ref && feature.from.choice === key
    && feature.source.catalogId !== undefined && (catalogId === undefined || feature.source.catalogId === catalogId));
  const direct = answer(selections) ?? answer(origin?.choices) ?? (origin ? picked("species")?.source.catalogId : undefined);
  if (direct === undefined) return [];
  let feature = origin ? picked("species", direct) : undefined;
  const chain = [{ id: direct, feature }];
  while (feature && chain.length < PC_LINEAGE_DEPTH) {
    const nested = answer(feature.choices);
    if (nested === undefined || chain.some(row => row.id === nested)) break;
    feature = picked(`feature:${feature.id}`, nested);
    chain.push({ id: nested, feature });
  }
  return chain;
}

export function pcOffersLineage(parent: PcCatalogOptionDetail, id: number, key?: string): boolean {
  return parent.choices.some(choice => choice.kind === "lineage" && (key === undefined || choice.key === key)
    && choice.options.some(target => target.id === id));
}

/**
 * The lineages of `ids` (`pcSpeciesLineageIds`) the species really holds, `known` when each one's detail is in `options`:
 * each must be a target of its parent's lineage choice, the species' for the first (14b-R8). A lineage relinked to
 * another species' ends the chain: it replaces nothing here.
 */
export function pcLineageChain(
  species: PcCatalogOptionDetail, ids: readonly number[], options: ReadonlyMap<number, PcCatalogOptionDetail> | undefined,
): { details: PcCatalogOptionDetail[]; known: boolean } {
  const details: PcCatalogOptionDetail[] = [];
  let parent = species;
  for (const id of ids) {
    const detail = options?.get(id);
    if (detail?.kind !== "lineage") return { details: [], known: false };
    if (!pcOffersLineage(parent, id)) break;
    details.push(detail);
    parent = detail;
  }
  return { details, known: true };
}

/** The lineages the species plan reads, `known` when each one's detail is in `options` (none: no lineage). */
function speciesLineage(
  species: PcCatalogOptionDetail, build: PcBuild, selections: readonly PcFeatureChoice[] | undefined, options: ReadonlyMap<number, PcCatalogOptionDetail> | undefined,
): { details: PcCatalogOptionDetail[]; known: boolean } {
  return pcLineageChain(species, pcSpeciesLineageIds(species, build, selections), options);
}

/** The species grants and choices replaced for this plan: by its lineage when known, else by the species' marks. */
function speciesReplaced(species: PcCatalogOptionDetail, context: Pick<PcAcquireContext, "build" | "selections" | "options">): Set<string> {
  const lineage = speciesLineage(species, context.build, context.selections, context.options);
  if (lineage.known) return new Set(lineage.details.flatMap(detail => detail.metadata.replacesParentGrants ?? []));
  const origin = context.build.species?.catalogId === species.id ? context.build.species : undefined;
  return new Set((origin?.applied ?? []).flatMap(mark => replacedMark(mark)?.id ?? []));
}

/**
 * The build with its species' replaced marks matching its `lineages` (the chain it holds; none: no lineage). A grant
 * newly replaced gives back the points its increase applied (never below the base score, or the score when already
 * lower) and records them, zero included (`replaced.<id>=<points>`), and a replaced answer gives up its picks; a grant
 * no longer replaced takes back only the points it recorded (14b-R7). `offered`: the species' increases were decided in
 * this same acquisition, with the replaced ones never offered (a species taken with its lineage): those record no
 * points and come back with the species' other increases. Training a replaced grant or answer gave is released by the
 * caller's claims. The server calls this when the lineage chain changes and on an explicit refresh; the plan does on
 * taking a lineage.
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
    applied = applied.filter(entry => entry !== mark);
    // Points given back come back, none when it gave none back; a grant replaced before it was offered comes with the
    // species' other increases.
    const increase = increases.find(entry => entry.id === id);
    const restored = points ?? (increase && (origin.applied ?? []).some(entry => entry.startsWith("fixed.")) ? increase.amount : 0);
    if (!increase || !restored) continue;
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
  const keys = new Set(dropped.map(answer => answer.key));
  return pcReconcileTraits(state.build, keys.size === 0 ? next : {
    ...next, build: updateOwnerOrigin(next.build, "species", held => {
      const kept = { ...held, applied: (held.applied ?? []).filter(mark => !markOf(mark, keys) && !isPcPriorMarkOf(mark, keys)) };
      if (kept.applied.length === 0) delete (kept as PcOrigin).applied;
      return kept;
    }),
  });
}

/**
 * The choices that can be answered at the context's level. A class asks either its starting or its
 * multiclass questions.
 */
export function pcAcquireChoices(option: PcCatalogOptionDetail, context: PcAcquireContext): PcCatalogChoice[] {
  const entry = owningClass(option, context);
  const classLevel = context.classLevel ?? entry?.level;
  const limit = CLASS_KINDS.includes(option.kind) && classLevel !== undefined ? classLevel : context.characterLevel;
  const starting = isStartingClass(option, context.build, entry);
  const custom = backgroundCustomOf(option, context.build);
  // A group's question comes first; then only the selected alternative's choices, less the picks it makes itself (14b).
  const selected = selectedBranches(option, context);
  const replaced = option.kind === "species" ? speciesReplaced(option, context) : undefined;
  const own = option.choices.filter(choice => inSelected(selected)(choice) && !autoPicked(choice) && !replaced?.has(choice.key));
  // A catalog imported before expanded spell lists were dropped still holds them as typed "Choose spells".
  const reached = [...pcBranchChoices(option), ...own].filter(choice => !(choice.kind === "manual" && choice.key.includes("-expanded-"))
    && !(custom && pcChoiceReplacedByCustom(option, choice, custom))
    && (choice.kind === "spell" ? spellOffered(option, choice, selected, context, limit) : choice.level === undefined || choice.level <= limit)
    && !("context" in choice && (choice.context === "starting" || choice.context === "multiclass") && (choice.context === "starting") !== starting));
  if (context.answered) return reached;
  const owner = pcAcquireOwner(option, context);
  const marks = owner ? pcOriginAt(context.build, owner)?.applied : undefined;
  return reached.map(choice => {
    if (choice.kind !== "ability") return choice;
    const dragonmark = option.kind === "feat" && choice.key === "dragonmark-ability";
    if (!dragonmark && choice.linkedSave !== "untrained") return choice;
    const casting = dragonmark ? dragonmarkAbility(context) : undefined;
    const values = choice.values.filter(({ value }) => {
      const ability = pcSaveOf(value);
      if (!ability) return false;
      if (marks?.includes(`choice.${choice.key}.${ability}`)) return true;
      return dragonmark ? ability === casting : !pcHoldsTraining(context.build, "save", ability);
    });
    return { ...choice, values, ...(dragonmark && !values.length ? { label: "Resolve your Dragonmark feat’s spellcasting ability first" } : {}) };
  });
}

// ─── Training ownership ───────────────────────────────────────────────────────
// Server-owned marks on the owning origin (design §1, 06-F003). `prior.<line>` names one training line of the owner's
// plan (its key without the option ID: `skill:perception`, `training:choice.tools-2.tool:lute`) that the owner does not
// own: the character held that value as its own (no other catalog owner claimed it) when the line was decided, or the
// line was declined. Removing the owner keeps such a value, and the owner is no evidence for keeping it either. A line
// applied later loses its mark. `grant.<grantId>=<identity>` says the option gave its named fixed grant itself, so a
// substitute for it is not asked again, and names the training it gave so a refresh that drops the grant can release it.
// `share.<grantId>=<identity>` says the owner accepted its named fixed grant while another owner already gave that value
// (a second claim, Q57): it names the app-owned training the owner claims through the last release, so a refresh that
// drops the grant releases it after the first owner left, and it never touches a substitute's trigger, which reads
// `grant.` alone. `claim.<identity>` (`skill:arcana`, `tool:drum`) keeps the owner's claim on a proficiency
// its answer gave after a partial retake reopened that answer for its Expertise alone (Q39, 02-R22): the owner's removal
// releases it, unless another owner claims it, until the pick is acquired again. The server writes all three
// (`BuildResolver`); a request can neither add nor drop one.

/** The identity of a training line: `skill:perception`, `save:wis`, `tool:smith-s-tools`, with `expertise.` for a rank. */
export function pcTrainingMark(apply: PcBuildPatch | undefined): string | undefined {
  if (apply?.kind === "skill") return `${apply.rank ? "expertise." : ""}skill:${apply.skill}`;
  if (apply?.kind === "save") return `save:${apply.ability}`;
  if (apply?.kind === "training") return `${apply.rank ? "expertise." : ""}${pcHeldIdentity(apply.list, apply.value)}`;
  return undefined;
}
export const PC_PRIOR_MARK = "prior.";
export const PC_GRANT_MARK = "grant.";
export const PC_CLAIM_MARK = "claim.";
export const PC_SHARE_MARK = "share.";
/** A fixed award, distinct from a picked feature (`from`) or an independently linked copy.
 * Only the local owner reference is recorded. A redacted source exposes neither the mark nor a catalog ID. */
export const PC_AWARD_MARK = "award.";
/**
 * A package pick Another feat set aside, on the background: `aside.<choice key>=<catalog ID>` (17-R1–R3). Only the server
 * writes it, from the owned copy the custom feat displaced, and only it restores that exact target to that slot when the
 * same background gives Another feat up. A response leaves it out where the viewer cannot read the target.
 */
export const PC_ASIDE_MARK = "aside.";
export const pcAsideMark = (key: string, id: number): string => `${PC_ASIDE_MARK}${key}=${id}`;
/** An aside mark's choice key and target. */
export function pcAsideOf(mark: string): { key: string; id: number } | undefined {
  if (!mark.startsWith(PC_ASIDE_MARK)) return undefined;
  const at = mark.lastIndexOf("=");
  const id = Number(mark.slice(at + 1));
  return at > PC_ASIDE_MARK.length && Number.isInteger(id) && id > 0 ? { key: mark.slice(PC_ASIDE_MARK.length, at), id } : undefined;
}
/** Marks only the server writes: a save keeps the stored ones and refuses new ones (`BuildResolver.origin`). */
export const isPcOwnershipMark = (mark: string) => mark.startsWith(PC_PRIOR_MARK) || mark.startsWith(PC_GRANT_MARK) || mark.startsWith(PC_CLAIM_MARK)
  || mark.startsWith(PC_AWARD_MARK) || mark.startsWith(PC_SHARE_MARK) || mark.startsWith(CONSUMES) || mark.startsWith(UNLINKED) || mark.startsWith(PC_SUBCLASS_MARK)
  || mark.startsWith(PC_REPLACED_MARK) || mark.startsWith(TRAIT_MARK) || mark.startsWith(PC_ATTUNEMENT_MARK) || mark.startsWith(PC_RANK_MARK)
  || mark.startsWith(PC_EFFECT_MARK) || mark.startsWith(PC_SPELL_MARK) || mark.startsWith(PC_ASIDE_MARK) || mark.startsWith(PC_MASTERY_MARK);

/** The mark a fixed grant the option gave itself leaves on its owner: `grant.<grantId>=<identity>` (`grant.save-wis=save:wis`). */
export const pcGrantMark = (grant: PcCatalogProficiency & { grantId: string }): string => `${PC_GRANT_MARK}${grant.grantId}=${pcFixedIdentity(grant)}`;

/** The mark a fixed grant accepted as a second claim leaves on its owner: `share.<grantId>=<identity>` (`share.weapon-martial=weapon:martial`). */
export const pcShareMark = (grant: PcCatalogProficiency & { grantId: string }): string => `${PC_SHARE_MARK}${grant.grantId}=${pcFixedIdentity(grant)}`;

/** Whether an owner's marks say its option gave the fixed grant `grantId` itself. */
const hasGrantMark = (marks: readonly string[], grantId: string) => marks.some(mark => mark.startsWith(`${PC_GRANT_MARK}${grantId}=`));

/**
 * The grant and share marks an owner holds for fixed grants its option no longer has (15-R4, Q57): each with the training
 * identity it names, for a refresh to release unless another owner claims it.
 */
export function pcObsoleteGrantMarks(origin: PcOrigin | undefined, option: PcCatalogOptionDetail): { mark: string; identity: string }[] {
  const current = new Set(pcGrantMarks(option).flatMap(({ mark, share }) => [mark, share]));
  return (origin?.applied ?? []).flatMap(mark => {
    const at = mark.indexOf("=");
    const named = mark.startsWith(PC_GRANT_MARK) || mark.startsWith(PC_SHARE_MARK);
    return named && at > 0 && !current.has(mark) ? [{ mark, identity: mark.slice(at + 1) }] : [];
  });
}

/**
 * `build` with a share mark on `ref` for each named fixed grant of `option` whose line is among `lines` (Q57): lines the
 * owner accepted as a second claim (held already, another owner claiming the value). An owner that gave the grant itself
 * keeps its grant mark alone.
 */
export function pcWithShareMarks(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, lines: readonly PcAcquireLine[]): PcBuild {
  const origin = pcOriginAt(build, ref);
  if (!origin || origin.catalogId !== option.id || lines.length === 0) return build;
  const keys = new Set(lines.map(line => line.key));
  const held = origin.applied ?? [];
  const add = pcGrantMarks(option).filter(({ mark, share, grant }) => keys.has(fixedLineKey(option, grant)) && !held.includes(mark) && !held.includes(share))
    .map(({ share }) => share);
  if (add.length === 0) return build;
  return updateOwnerOrigin(build, ref, entry => ({ ...entry, applied: [...entry.applied ?? [], ...add] }));
}

/** `build` with these marks gone from one owner (a refresh's obsolete grant marks, 15-R4). */
export function pcWithoutOwnerMarks(build: PcBuild, ref: PcOriginRef, marks: ReadonlySet<string>): PcBuild {
  if (marks.size === 0 || !pcOriginAt(build, ref)?.applied?.some(mark => marks.has(mark))) return build;
  return updateOwnerOrigin(build, ref, origin => {
    const next = { ...origin, applied: (origin.applied ?? []).filter(mark => !marks.has(mark)) };
    if (next.applied.length === 0) delete (next as PcOrigin).applied;
    return next;
  });
}

/**
 * `rank.<identity>=<rank>` (`rank.save:wis=half`, `rank.skill:insight=half`): the rank a save or skill had below
 * proficiency when a grant raised it (15-R9, R11). It names the proficiency only, never a separate Expertise rank. The
 * release of the last claim gives that rank back instead of none. While the value is held, one owner that still claims
 * it carries the mark (`pcWithCarriedRanks`).
 */
export const PC_RANK_MARK = "rank.";

const rankMarkOf = (mark: string): { identity: string; rank: PcRank } | undefined => {
  const at = mark.lastIndexOf("=");
  const rank = mark.slice(at + 1);
  return mark.startsWith(PC_RANK_MARK) && at > PC_RANK_MARK.length && rank === "half" ? { identity: mark.slice(PC_RANK_MARK.length, at), rank } : undefined;
};

/** The ranks the given owners' grants raised, by training identity (`save:wis` → `half`). */
export function pcPriorRanks(origins: Iterable<PcOrigin | undefined>): Map<string, PcRank> {
  const ranks = new Map<string, PcRank>();
  for (const origin of origins) {
    for (const mark of origin?.applied ?? []) {
      const read = rankMarkOf(mark);
      if (read) ranks.set(read.identity, read.rank);
    }
  }
  return ranks;
}

/** Whether `build` holds a save or skill identity (`save:wis`, `skill:insight`) at proficiency or above. */
function holdsProficiency(build: PcBuild, identity: string): boolean {
  const [category, key] = identity.split(":");
  const rank = category === "save" ? build.saves[key as PcAbility]?.rank : category === "skill" ? build.skills[key as PcSkill]?.rank : undefined;
  return rank === "proficient" || rank === "expertise";
}

/**
 * `build` with each baseline rank of `stored` or `build` (`rank.` marks) on one owner that claims its value now (15-R9):
 * an owner that leaves, or loses the grant (a changed answer, a refresh), hands it to a surviving claimant, so the last
 * release gives the baseline back. An owner already carrying it keeps it; else the first claimant `preferred` accepts,
 * else the first claimant. A baseline goes when no owner claims the value or the build no longer holds it at proficiency
 * (released, or lowered or raised past it by hand and then released). `claims` is each owner's claims now (by ref);
 * undefined when an owner cannot be read, which moves nothing.
 */
export function pcWithCarriedRanks(
  stored: PcBuild | null | undefined, build: PcBuild, claims: ReadonlyMap<PcOriginRef, ReadonlySet<string>> | undefined,
  preferred: (owner: PcTrainingOwner) => boolean = () => true,
): PcBuild {
  const baselines = new Map<string, string>();
  for (const owner of [...stored ? pcTrainingOwners(stored) : [], ...pcTrainingOwners(build)]) {
    for (const mark of owner.origin.applied ?? []) {
      const read = rankMarkOf(mark);
      if (read && !baselines.has(read.identity)) baselines.set(read.identity, mark);
    }
  }
  if (baselines.size === 0 || !claims) return build;
  let next = build;
  for (const [identity, mark] of baselines) {
    const owners = pcTrainingOwners(next);
    const carries = (owner: PcTrainingOwner) => (owner.origin.applied ?? []).some(entry => rankMarkOf(entry)?.identity === identity);
    const claimants = holdsProficiency(next, identity) ? owners.filter(owner => claims.get(owner.ref)?.has(identity)) : [];
    const keeper = claimants.find(carries) ?? claimants.find(preferred) ?? claimants[0];
    for (const owner of owners) {
      if (owner === keeper ? carries(owner) : !carries(owner)) continue;
      next = updateOwnerOrigin(next, owner.ref, origin => {
        const applied = (origin.applied ?? []).filter(entry => rankMarkOf(entry)?.identity !== identity);
        if (owner === keeper) applied.push(mark);
        const result = { ...origin, applied };
        if (applied.length === 0) delete (result as PcOrigin).applied;
        return result;
      });
    }
  }
  return next;
}

/**
 * An owner's origin with the marks of what its option grants while held: its attunement limit as its one
 * `attunement.<limit>` mark (15), and its initiative and Jack of All Trades as `effect.initiative=` and `effect.jack=` marks
 * (08), or none when the option grants none. The sheet reads the held marks (`pcAttunementLimit`, `pcGrantedEffects`), so
 * each goes with its owner. A speed equal to the walking speed is accepted by its own line; its mark stays only while
 * the option still grants that speed with that restriction. Its vitals (catalog-vitals 02) are automatic too: maximum HP
 * `effect.hp=<by>:<n>`, each armor formula by ID `effect.armor=<id>`, an additive `effect.armorBonus=<when>:<n>` and a
 * species' `effect.size=<size>@<level>,…`. A feature's dice by class level are `effect.dice=` (`pcFeatureDice.ts`). A refresh that
 * drops one drops its mark.
 */
export function pcWithOptionMarks<T extends PcOrigin>(origin: T, option: PcCatalogOptionDetail): T {
  const { attunementLimit, initiative, jackOfAllTrades, walkingSpeeds, hitPointBonus, armorFormulas, armorBonus, sizeByLevel, featureDice } = option.metadata;
  const walking = new Set((walkingSpeeds ?? []).map(pcWalkingMark));
  const automatic = [...(["initiative", "jack", "hp", "armor", "armorBonus", "size"] as const).map(effect => pcEffectMark(effect, "")), PC_FEATURE_DICE_MARK];
  const kept = (origin.applied ?? []).filter(mark => !mark.startsWith(PC_ATTUNEMENT_MARK) && !automatic.some(prefix => mark.startsWith(prefix))
    && (!mark.startsWith(pcEffectMark("walking", "")) || walking.has(mark)));
  const applied = [
    ...kept, ...attunementLimit === undefined ? [] : [`${PC_ATTUNEMENT_MARK}${attunementLimit}`],
    ...initiative ? [pcEffectMark("initiative", initiative)] : [], ...jackOfAllTrades ? [pcEffectMark("jack", jackOfAllTrades)] : [],
    ...hitPointBonus ? [pcEffectMark("hp", `${hitPointBonus.by}:${hitPointBonus.amount}`)] : [],
    ...[...new Set((armorFormulas ?? []).map(entry => entry.id))].map(id => pcEffectMark("armor", id)),
    ...armorBonus ? [pcEffectMark("armorBonus", `${armorBonus.when}:${armorBonus.amount}`)] : [],
    ...sizeByLevel?.length ? [pcEffectMark("size", sizeByLevel.map(entry => `${entry.size}@${entry.level}`).join(","))] : [],
    ...featureDice?.length ? [pcFeatureDiceMark(featureDice)] : [],
  ];
  if (applied.length === (origin.applied ?? []).length && applied.every((mark, index) => mark === origin.applied?.[index])) return origin;
  const next: T = { ...origin, applied };
  if (applied.length === 0) delete next.applied;
  return next;
}

/** The training an origin still claims apart from its answers (`claim.` marks), by `pcTrainingMark`. */
export const pcClaimedTraining = (origin: PcOrigin | undefined): string[] =>
  (origin?.applied ?? []).filter(mark => mark.startsWith(PC_CLAIM_MARK)).map(mark => mark.slice(PC_CLAIM_MARK.length));

/** A plan line's key without its option ID: what a `prior.` mark names. */
export const pcLineMark = (key: string): string => key.slice(key.indexOf(":") + 1);

/** The plan lines an origin does not own (its `prior.` marks), by `pcLineMark`. */
export const pcPriorTraining = (origin: PcOrigin | undefined): Set<string> =>
  new Set((origin?.applied ?? []).filter(mark => mark.startsWith(PC_PRIOR_MARK)).map(mark => mark.slice(PC_PRIOR_MARK.length)));

/** Whether a `prior.` mark names a line of one of these choices' answers (`…:choice.<key>.…`). */
export const isPcPriorMarkOf = (mark: string, choiceKeys: Iterable<string>): boolean =>
  mark.startsWith(PC_PRIOR_MARK) && [...choiceKeys].some(key => mark.includes(`:choice.${key}.`));

/**
 * The training lines of one acquisition its owner does not own (design §1, 02-R1, R3): of the lines `decided` now, one
 * the build held already that no other catalog owner claims (`claimed`, by `pcTrainingMark`), and one declined (neither
 * held nor applied). A held value another owner claims is a second claim, owned too: it stays with either owner.
 */
export function pcUnownedLines(
  lines: readonly PcAcquireLine[], applied: ReadonlySet<string>, decided: (line: PcAcquireLine) => boolean, claimed: ReadonlySet<string>,
): PcAcquireLine[] {
  return lines.filter(line => {
    const identity = pcTrainingMark(line.apply);
    if (identity === undefined || applied.has(line.key) || !decided(line)) return false;
    return !line.alreadyPresent || !claimed.has(identity);
  });
}

/**
 * `build` with these lines marked `prior.` on their owner and these other lines' marks dropped (they are the owner's now):
 * their `prior.` marks, and a `claim.` mark on the same training, which the line claims itself again (Q39).
 */
export function pcWithOwnershipMarks(build: PcBuild, owner: PcOriginRef, unowned: readonly PcAcquireLine[], owned: readonly PcAcquireLine[] = []): PcBuild {
  const add = unowned.map(line => `${PC_PRIOR_MARK}${pcLineMark(line.key)}`);
  const drop = new Set(owned.flatMap(line => {
    const identity = pcTrainingMark(line.apply);
    return [`${PC_PRIOR_MARK}${pcLineMark(line.key)}`, ...identity !== undefined ? [`${PC_CLAIM_MARK}${identity}`] : []];
  }));
  const origin = pcOriginAt(build, owner);
  const before = origin?.applied ?? [];
  if (!origin || (add.every(mark => before.includes(mark)) && !before.some(mark => drop.has(mark)))) return build;
  return updateOwnerOrigin(build, owner, held => {
    const applied = [...new Set([...(held.applied ?? []).filter(mark => !drop.has(mark)), ...add])];
    const next: typeof held = { ...held, applied };
    if (applied.length === 0) delete next.applied;
    return next;
  });
}

/** What a partial retake gives up of an origin (`pcWithReleasedLines`). */
export interface PcReleasedLines {
  /** The training lines it gives up. */
  lines: readonly PcAcquireLine[];
  /** Released increase, grant and claim marks. */
  marks?: ReadonlySet<string>;
  /** The training lines the origin owns that the request still holds. */
  retained?: readonly PcAcquireLine[];
  /** The origin's option, to match a typed answer to its line. */
  option?: PcCatalogOptionDetail | null;
}

/**
 * An origin after a partial retake gives up these training lines and `marks` (design §1, Q39). A pick of a stored answer
 * leaves that answer and reopens its slot, and so does a typed answer, stored as a selection or as its `choice.<key>.<text>`
 * mark (02-R20). The answer's other picks stay. A reopened pick's line the request still holds stays the origin's claim
 * (`claim.`, 02-R22): giving up only an Expertise keeps the proficiency the pick gave attributed to its owner. Any other
 * line is declined (`prior.`), so a value set by hand later stays the character's own until the line is acquired again.
 * The rest of the origin, other typed answers and notes among them, is kept.
 */
export function pcWithReleasedLines<T extends PcOrigin>(origin: T, { lines, marks = new Set(), retained = [], option }: PcReleasedLines): T {
  // The line detail a typed answer's text makes (`resolveAcquirePlan`), by its choice.
  const typedDetail = (choiceKey: string, text: string): string | undefined => {
    const choice = option?.choices.find(entry => entry.key === choiceKey);
    const value = choice?.kind === "manual" && choice.training ? pcTypedFallback(choice.training.kind, text, PC_LIMITS.label) : undefined;
    return value === undefined ? undefined : `choice.${choiceKey}.${pcTrainingKey(value)}`;
  };
  const ofDetail = (key: string, detail: string) => key.endsWith(`:${detail}`) || key.endsWith(`:${detail}.expertise`);
  const ofPick = (key: string, answer: PcFeatureChoice, pick: PcFeatureChoiceSelection) => {
    const typed = typedDetail(answer.key, pick.label || pick.key);
    return ofDetail(key, `choice.${answer.key}.${pick.key}`) || (typed !== undefined && ofDetail(key, typed));
  };
  // A typed answer stored as its mark: `choice.<key>.<text>` of a manual training choice.
  const typedMarks = new Map<string, string>();
  for (const mark of origin.applied ?? []) {
    const choice = option?.choices.find(entry => entry.kind === "manual" && entry.training && mark.startsWith(`choice.${entry.key}.`));
    const detail = choice && typedDetail(choice.key, mark.slice(`choice.${choice.key}.`.length));
    if (detail) typedMarks.set(mark, detail);
  }
  const reopened: string[] = [];
  const releasedMark = (mark: string) => {
    const detail = typedMarks.get(mark);
    if (detail === undefined || !lines.some(line => ofDetail(line.key, detail))) return false;
    reopened.push(detail);
    return true;
  };
  const choices = origin.choices?.flatMap(answer => {
    const selections = answer.selections.filter(pick => {
      const gone = lines.some(line => ofPick(line.key, answer, pick));
      const typed = typedDetail(answer.key, pick.label || pick.key);
      if (gone) reopened.push(`choice.${answer.key}.${pick.key}`, ...typed !== undefined ? [typed] : []);
      return !gone;
    });
    if (selections.length === answer.selections.length) return [answer];
    return selections.length > 0 ? [{ ...answer, selections }] : [];
  });
  const kept = (origin.applied ?? []).filter(mark => !releasedMark(mark));
  const ofReopened = (key: string) => reopened.some(detail => ofDetail(key, detail));
  const declined = lines.filter(line => !ofReopened(line.key));
  // A reopened pick's own `prior.` marks go with it.
  const stale = (mark: string) => marks.has(mark) || (mark.startsWith(PC_PRIOR_MARK) && ofReopened(mark));
  const claims = retained.filter(line => ofReopened(line.key)).flatMap(line => pcTrainingMark(line.apply) ?? []);
  const applied = [...new Set([
    ...kept.filter(mark => !stale(mark)), ...declined.map(line => `${PC_PRIOR_MARK}${pcLineMark(line.key)}`), ...claims.map(identity => `${PC_CLAIM_MARK}${identity}`),
  ])];
  const next: T = { ...origin, applied, ...(choices ? { choices } : {}) };
  if (applied.length === 0) delete next.applied;
  return next;
}

/** An owner of training on the build: a class, subclass, species, background or feature, with its stored answers. */
export interface PcTrainingOwner {
  ref: PcOriginRef;
  origin: PcOrigin;
  classId?: PcClassId;
  featureId?: PcFeatureId;
  selections: PcFeatureChoice[];
}

export function pcTrainingOwners(build: PcBuild): PcTrainingOwner[] {
  return [
    ...build.classes.flatMap(entry => [
      { ref: `class:${entry.id}` as const, origin: entry.origin, classId: entry.id, selections: entry.origin.choices ?? [] },
      ...(entry.subclass ? [{ ref: `subclass:${entry.id}` as const, origin: entry.subclass, classId: entry.id, selections: entry.subclass.choices ?? [] }] : []),
    ]),
    ...(build.species ? [{ ref: "species" as const, origin: build.species, selections: build.species.choices ?? [] }] : []),
    ...(build.background ? [{ ref: "background" as const, origin: build.background, selections: build.background.choices ?? [] }] : []),
    ...build.features.map(feature => ({
      ref: `feature:${feature.id}` as const, origin: feature.source, featureId: feature.id, selections: feature.choices,
      ...(feature.classId !== undefined ? { classId: feature.classId } : {}),
    })),
  ];
}

// A redacted feature has no package marks. Its protected rows still identify grants to
// remove locally. Only the locked build can distinguish other grants from manual additions.
const protectedSpell = (spell: PcSpell) => spell.binding !== undefined || spell.freeUsePoolId?.startsWith(PC_SPELL_POOL);

/** Remove only the local copies the lost owner, gate or answer actually awarded. Use the same
 * evidence in Change, on a direct save and on refresh. A hidden owner is settled on the locked build. */
export function pcReconcileSpellGrants(before: PcBuild | null, next: PcBuild): PcBuild {
  const previous = before ? pcTrainingOwners(before) : [];
  const owners = pcTrainingOwners(next);
  const prior = new Map(previous.flatMap(owner => pcSpellMarks(owner.origin).map(mark => [mark.id, owner] as const)));
  const removed = new Set(prior.keys());
  const spells = new Map(next.spellSources.flatMap(source => source.spells.map(spell => [spell.id, spell] as const)));
  const total = Math.max(1, next.classes.reduce((sum, entry) => sum + entry.level, 0));
  let build = next;
  for (const { ref, origin, selections, classId } of owners) {
    const entry = next.classes.find(candidate => candidate.id === classId);
    const lost = new Set<string>();
    for (const grant of pcSpellMarks(origin)) {
      const spell = spells.get(grant.id);
      const record = grant.line === "fixed" || grant.line === "level";
      const reached = grant.line === "level"
        || grant.level <= (grant.slotLevel ? pcSlotRank(next.classes) : grant.classLevel ? entry?.level ?? 0 : total);
      // A moved feature or a different class reusing the local class ID cannot inherit the old payment.
      const was = prior.get(grant.id);
      const moved = spell?.binding && was?.classId !== undefined && (was.classId !== classId
        || before?.classes.find(old => old.id === classId)?.origin.catalogId !== entry?.origin.catalogId);
      const fits = spell && reached && !moved
        && (grant.line !== "book" || !before?.classes.some(old => old.id === classId && old.origin.catalogId !== entry?.origin.catalogId
          && pcSpellMarks(old.subclass).some(mark => mark.id === grant.id)))
        && (!record || next.levels?.some(row => row.classId === classId && row.spells.includes(spell.spellId!)))
        && (grant.line !== "fixed" || (entry && pcFixedSpell(entry, spell)))
        && (!grant.branch || selections.some(answer => pcSpellKey(answer.key, answer.selections[0]?.key) === grant.branch))
        && (!grant.choice || selections.some(answer => pcSpellKey(answer.key) === grant.choice
          && answer.selections.some(pick => pick.spellId === spell.spellId)));
      if (fits) removed.delete(grant.id);
      else {
        lost.add(grant.mark);
        removed.add(grant.id);
      }
    }
    if (lost.size) build = updateOwnerOrigin(build, ref, held => {
      const kept = { ...held, applied: held.applied?.filter(mark => !lost.has(mark)) };
      if (!kept.applied?.length) delete kept.applied;
      return kept;
    });
  }
  const spellSources = build.spellSources.flatMap(source => {
    const detached = source.featureId && !build.features.some(feature => feature.id === source.featureId)
      ? before?.features.find(feature => feature.id === source.featureId) : undefined;
    if (detached && !pcSpellMarks(detached.source).length) {
      const granted = source.spells.filter(protectedSpell);
      if (!granted.length) return []; // Legacy lists belong to the feature as a whole.
      for (const spell of granted) removed.add(spell.id);
    }
    const kept = source.spells.filter(spell => !removed.has(spell.id));
    const lostOrigin = !source.classId && !source.featureId && source.origin.catalogId !== undefined
      && previous.some(owner => owner.origin.catalogId === source.origin.catalogId)
      && !owners.some(owner => owner.origin.catalogId === source.origin.catalogId);
    if (detached || lostOrigin) {
      if (!kept.length) return [];
      const manual = { ...source, spells: kept, origin: { name: source.origin.name } };
      delete manual.featureId;
      return [manual];
    }
    return [{ ...source, spells: kept }];
  });
  const used = new Set(spellSources.flatMap(source => source.spells.map(spell => spell.freeUsePoolId)));
  const gone = new Set(build.pools.filter(pool => pool.id.startsWith(PC_SPELL_POOL) && !used.has(pool.id)).map(pool => pool.id));
  const attacks = build.attacks.map(attack => {
    const { roll } = attack;
    if (roll.kind !== "spell" || !removed.has(roll.spellId)) return attack;
    const spell = before?.spellSources.find(source => source.id === roll.sourceId)?.spells.find(entry => entry.id === roll.spellId);
    return { ...attack, roll: { kind: "manual" as const, text: spell?.name ?? attack.name } };
  });
  const kept = withoutPoolLinks({ ...build, attacks, spellSources, pools: build.pools.filter(pool => !gone.has(pool.id)) }, gone);
  return before && removed.size ? pcWithoutLostPicks(before, kept) : kept;
}

// ─── Accepted defenses and senses ─────────────────────────────────────────────
// Each source records the actual grant, not a lookup into today's catalog. The first manual
// value travels with every overlapping claim, so removal order cannot turn a grant into a
// permanent manual entry. Item effects are calculated separately and never enter this list.
const TRAIT_MARK = "trait.";

// A sheet read can carry SQL NULL. A write accepts an omitted note or text.
const writableDefense = <T extends { conditionNote?: string }>({ conditionNote, ...row }: T) =>
  conditionNote == null ? row : { ...row, conditionNote };

/** The only stat-block fields a plan may carry through a build write. */
export function pcAcquireEntity({ abilityScores, speeds, senses, resistances, immunities, vulnerabilities, conditionImmunities }: PcAcquireEntity): PcAcquireEntity {
  return {
    abilityScores, speeds, ...(senses && { senses }),
    ...(resistances && { resistances: resistances.map(writableDefense) }), ...(immunities && { immunities: immunities.map(writableDefense) }),
    ...(vulnerabilities && { vulnerabilities: vulnerabilities.map(writableDefense) }),
    ...(conditionImmunities && { conditionImmunities: conditionImmunities.map(writableDefense) }),
  };
}
type Defense = Extract<PcBuildPatch, { kind: "defense" }>;
type Sense = Extract<PcBuildPatch, { kind: "sense" }>;
type Trait = Defense | Sense;
type AcceptedTrait = (Defense & { prior?: true }) | (Sense & { prior?: string });

const defenseLabels: Record<PcCatalogDefense, string> = {
  resistances: "resistance", immunities: "immunity", vulnerabilities: "vulnerability", conditionImmunities: "immunity",
};

export function pcDefenseValue(value: PcCatalogValue): value is PcCatalogValue & { category: PcCatalogDefense } {
  return value.category !== undefined && Object.hasOwn(defenseLabels, value.category)
    && value.value.startsWith(`${value.category}:`) && value.value.length > value.category.length + 1;
}

export function pcTraitLabel(trait: Trait): string {
  const label = trait.kind === "sense" ? `${titleCase(trait.sense)} ${trait.mode === "add" ? "+" : ""}${trait.distance} ft.`
    : `${titleCase(trait.value)} ${defenseLabels[trait.category]}`;
  return trait.conditionNote ? `${label} (${trait.conditionNote})` : label;
}

/** Only the server writes these marks. The wire validator bounds each applied mark. */
function readTrait(mark: string): AcceptedTrait[] {
  if (!mark.startsWith(TRAIT_MARK)) return [];
  const trait: AcceptedTrait = JSON.parse(mark.slice(TRAIT_MARK.length));
  return [trait];
}

const sameDefense = (a: Defense, b: Defense) => a.category === b.category && same(a.value, b.value) && a.conditionNote === b.conditionNote;
function sameTrait(a: Trait, b: Trait): boolean {
  if (a.grantId !== b.grantId) return false;
  if (a.kind === "sense") return b.kind === "sense" && a.sense === b.sense && a.distance === b.distance && a.mode === b.mode && a.conditionNote === b.conditionNote;
  return b.kind === "defense" && sameDefense(a, b) && a.choice === b.choice
    && a.branch?.groupId === b.branch?.groupId && a.branch?.alternativeId === b.branch?.alternativeId;
}

export function pcHasDefense(entity: PcAcquireEntity, grant: Defense): boolean {
  return !!entity[grant.category]?.some(entry => same("damageType" in entry ? entry.damageType : entry.conditionName, grant.value)
    && (entry.conditionNote ?? undefined) === grant.conditionNote);
}

function setDefense(entity: PcAcquireEntity, grant: Defense, give: boolean): PcAcquireEntity {
  const { category, value, conditionNote } = grant;
  if (pcHasDefense(entity, grant) === give) return entity;
  const note = conditionNote ? { conditionNote } : {};
  if (category === "conditionImmunities") {
    const rows = entity.conditionImmunities ?? [];
    return { ...entity, conditionImmunities: give ? [...rows, { conditionName: value, ...note }]
      : rows.filter(entry => !same(entry.conditionName, value) || (entry.conditionNote ?? undefined) !== conditionNote) };
  }
  const rows = entity[category] ?? [];
  return { ...entity, [category]: give ? [...rows, { damageType: value, ...note }]
    : rows.filter(entry => !same(entry.damageType, value) || (entry.conditionNote ?? undefined) !== conditionNote) };
}

export function pcAcceptedTraits(build: PcBuild, exceptHeldBy?: PcBuild): AcceptedTrait[] {
  return pcTrainingOwners(build).flatMap(({ ref, origin }) => {
    const marks = origin.applied ?? [];
    const other = exceptHeldBy && pcOriginAt(exceptHeldBy, ref);
    const retained = other?.catalogId === origin.catalogId ? other?.applied : undefined;
    return marks.filter(mark => !retained?.includes(mark)).flatMap(readTrait)
      .filter(grant => !grant.grantId || !marks.includes(PC_REPLACED_MARK + grant.grantId));
  });
}

const senseText = (entity: PcAcquireEntity, sense: string) => entity.senses?.find(text => sensePattern(sense).test(text));

function recordTrait(build: PcBuild, ref: PcOriginRef, entity: PcAcquireEntity, grant: Trait): PcBuild {
  const others = pcAcceptedTraits(build);
  let prior: true | string | undefined;
  if (grant.kind === "defense") {
    const held = others.find(other => other.kind === "defense" && sameDefense(grant, other));
    prior = held ? held.prior : pcHasDefense(entity, grant) || undefined;
  } else if (!grant.conditionNote) {
    const held = others.find(other => other.kind === "sense" && !other.conditionNote && other.sense === grant.sense);
    prior = held ? held.prior : senseText(entity, grant.sense);
  }
  const mark = TRAIT_MARK + JSON.stringify({ ...grant, prior });
  return updateOwnerOrigin(build, ref, origin => ({ ...origin, applied: [...new Set([...origin.applied ?? [], mark])] }));
}

/** An explicit refresh discards obsolete lines. Ordinary saves only release displaced answers. */
function retainedTraits(build: PcBuild, refresh?: { ref: PcOriginRef; lines: PcAcquireLine[] }): PcBuild {
  for (const { ref, origin, selections } of pcTrainingOwners(build)) {
    if (!origin.applied?.some(mark => mark.startsWith(TRAIT_MARK))) continue;
    const picked = (key: string, value: string) => selections.some(answer => answer.key === key && answer.selections.some(pick => pick.key === value));
    const applied = origin.applied.filter(mark => {
      const [grant] = readTrait(mark);
      if (!grant) return true;
      if (refresh?.ref === ref && !refresh.lines.some(({ apply }) => (apply?.kind === "sense" || apply?.kind === "defense") && sameTrait(grant, apply))) return false;
      if (grant.kind === "sense") return true;
      if (grant.branch && !picked(PC_BRANCH_CHOICE + grant.branch.groupId, grant.branch.alternativeId)) return false;
      return !grant.choice || picked(grant.choice, `${grant.category}:${grant.value}`);
    });
    if (applied.length !== origin.applied.length) build = updateOwnerOrigin(build, ref, held => {
      const next = { ...held, applied };
      if (!applied.length) delete (next as PcOrigin).applied;
      return next;
    });
  }
  return build;
}

/** Restore a manual line verbatim. Only replace the range, leaving any qualifications intact. */
function bestSense(sense: string, entries: Sense[], prior?: string): string | undefined {
  if (!entries.length) return prior;
  const pattern = sensePattern(sense);
  const baseline = prior && pattern.exec(prior)?.[1];
  let greatest = Number(baseline ?? 0);
  let bonus = 0;
  for (const grant of entries) {
    if (grant.mode === "add") bonus += grant.distance;
    else greatest = Math.max(greatest, grant.distance);
  }
  const range = greatest + bonus;
  return prior && baseline ? prior.replace(pattern, match => match.slice(0, -baseline.length) + range) : `${sense} ${range} ft.`;
}

/** Settle only affected values. A changed or removed manual line is never overwritten by a release. */
export function pcReconcileTraits(
  before: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity }, refresh?: { ref: PcOriginRef; lines: PcAcquireLine[] },
): { build: PcBuild; entity: PcAcquireEntity } {
  const build = retainedTraits(state.build, refresh);
  let { entity } = state;
  const was = before ? pcAcceptedTraits(before) : [];
  const now = pcAcceptedTraits(build);
  for (const grant of was) {
    if (grant.kind === "defense" && !grant.prior && !now.some(other => other.kind === "defense" && sameDefense(grant, other))) {
      entity = setDefense(entity, grant, false);
    }
  }
  for (const grant of now) {
    if (grant.kind === "defense" && !was.some(other => other.kind === "defense" && sameDefense(grant, other))) {
      entity = setDefense(entity, grant, true);
    }
  }
  const ranges = (traits: AcceptedTrait[]) => traits.filter((grant): grant is Sense & { prior?: string } => grant.kind === "sense" && !grant.conditionNote);
  const oldRanges = ranges(was);
  const newRanges = ranges(now);
  for (const sense of new Set([...oldRanges, ...newRanges].map(entry => entry.sense))) {
    const old = oldRanges.filter(entry => entry.sense === sense);
    const next = newRanges.filter(entry => entry.sense === sense);
    const prior = (old[0] ?? next[0]).prior;
    const current = senseText(entity, sense);
    const target = bestSense(sense, next, prior);
    if (current === target || current !== bestSense(sense, old, prior)) continue;
    const senses = entity.senses ?? [];
    entity = { ...entity, senses: current === undefined ? [...senses, target!]
      : senses.flatMap(text => text === current ? target ?? [] : text) };
  }
  return build === state.build && entity === state.entity ? state : { build, entity };
}

/** The catalog options `pcTrainingClaims` reads: every linked owner's. */
export const pcTrainingOwnerIds = (build: PcBuild): number[] =>
  [...new Set(pcTrainingOwners(build).flatMap(owner => owner.origin.catalogId ?? []))];

/**
 * The training the build's owners claim (design §1), by `pcTrainingMark` (`skill:perception`, `expertise.skill:stealth`,
 * `save:wis`, `tool:lute`): each linked owner's reached plan lines with its stored answers except the lines it marks
 * `prior.`, each owner's `claim.` marks, and a background's custom skills and tools. `only` limits the owners read. `incomplete` when an owner's
 * option is not in `options`.
 */
export function pcTrainingClaims(
  build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, only?: (owner: PcTrainingOwner) => boolean,
): { identities: Set<string>; incomplete: boolean } {
  const identities = new Set<string>();
  let incomplete = false;
  const characterLevel = Math.max(1, build.classes.reduce((sum, entry) => sum + entry.level, 0));
  if (!only || (build.background && only(pcTrainingOwners(build).find(owner => owner.ref === "background")!))) {
    build.background?.custom?.skills?.forEach(skill => identities.add(`skill:${skill}`));
    build.background?.custom?.tools?.forEach(tool => identities.add(pcTrainingIdentity("tool", tool)));
  }
  for (const owner of pcTrainingOwners(build)) {
    const { origin, classId, featureId, selections } = owner;
    if (only && !only(owner)) continue;
    pcClaimedTraining(origin).forEach(identity => identities.add(identity));
    if (origin.catalogId === undefined) continue;
    const option = options.get(origin.catalogId);
    if (!option) {
      incomplete = true;
      continue;
    }
    const prior = pcPriorTraining(origin);
    const { lines } = resolveAcquirePlan(option, { build, characterLevel, classId, featureId, selections, answered: true });
    for (const { key, apply } of lines) {
      const identity = pcTrainingMark(apply);
      if (identity !== undefined && !prior.has(pcLineMark(key))) identities.add(identity);
    }
  }
  return { identities, incomplete };
}

/** The fixed proficiency a substitute choice names by `grantId`. */
function substitutePrimary(option: PcCatalogOptionDetail, grantId: string): PcCatalogProficiency | undefined {
  const { metadata } = option;
  return [...metadata.proficiencies ?? [], ...metadata.startingProficiencies ?? [], ...metadata.multiclassProficiencies ?? []]
    .find(entry => entry.grantId === grantId);
}

/**
 * Whether a substitute is asked (policy 1): the character holds the primary and this option did not give it. Once the
 * option gave it (`grant.<grantId>`), reopening asks nothing; a primary held before stays the trigger.
 */
function substituteOpen(build: PcBuild, owner: PcOriginRef | undefined, primary: PcCatalogProficiency): boolean {
  const marks = (owner && pcOriginAt(build, owner)?.applied) ?? [];
  return pcHoldsTraining(build, primary.kind, primary.value || primary.label) && !(primary.grantId && hasGrantMark(marks, primary.grantId));
}

/** Whether a substitute the owner answered stays its own while its trigger is gone: the option did not give the primary itself. */
function keptSubstitute(build: PcBuild, owner: PcOriginRef | undefined, primary: PcCatalogProficiency): boolean {
  const marks = (owner && pcOriginAt(build, owner)?.applied) ?? [];
  return !(primary.grantId && hasGrantMark(marks, primary.grantId));
}

/**
 * The substitute choices asked now, by key (policy 1, 15): one per named fixed grant the character held before this option
 * gave it. Each takes one untrained value of its own destination, and two slots never take the same value. Step 09 shows
 * these and leaves the closed ones out; the plan ignores an answer to a closed one.
 */
export function pcOpenSubstitutes(option: PcCatalogOptionDetail, context: PcAcquireContext): string[] {
  const owner = pcAcquireOwner(option, context);
  return pcAcquireChoices(option, context).flatMap(choice => {
    if (choice.kind !== "proficiency" || !choice.substituteFor) return [];
    const primary = substitutePrimary(option, choice.substituteFor);
    return primary && substituteOpen(context.build, owner, primary) ? [choice.key] : [];
  });
}

/**
 * The substitute choices the owner answered whose trigger is gone (policy 1, 15-R3): the character no longer holds the
 * primary. The accepted pick stays the owner's (claims, removal and Undo still read it) until the player changes or
 * releases it; step 09 flags these keys for review instead of swapping the pick. A new pick still needs an open trigger.
 */
export function pcSubstitutesForReview(option: PcCatalogOptionDetail, context: PcAcquireContext): string[] {
  const owner = pcAcquireOwner(option, context);
  const answers = context.selections ?? ownerFeature(context.build, owner)?.choices ?? (isPcBuildOriginRef(owner) ? pcOriginAt(context.build, owner)?.choices : undefined) ?? [];
  return pcAcquireChoices(option, { ...context, answered: true }).flatMap(choice => {
    if (choice.kind !== "proficiency" || !choice.substituteFor || selectionsOf(choice, answers).length === 0) return [];
    const primary = substitutePrimary(option, choice.substituteFor);
    return primary && !substituteOpen(context.build, owner, primary) && keptSubstitute(context.build, owner, primary) ? [choice.key] : [];
  });
}

/** The line key a fixed proficiency's grant has in its option's plan. */
const fixedLineKey = (option: PcCatalogOptionDetail, { kind, value }: PcCatalogProficiency) =>
  kind === "save" ? `${option.id}:save:${value}` : kind === "skill" ? `${option.id}:skill:${value}` : `${option.id}:training:${kind}.${value}`;

/** A manual choice's typed answers: the request's selections, else the origin's `choice.<key>.<text>` marks. */
function typedAnswers(choice: PcCatalogChoice, selections: PcFeatureChoice[], origin: PcOrigin | undefined): string[] {
  const answered = selectionsOf(choice, selections).map(selection => selection.label || selection.key);
  if (answered.length > 0) return answered;
  const prefix = `choice.${choice.key}.`;
  return (origin?.applied ?? []).filter(mark => mark.startsWith(prefix)).map(mark => mark.slice(prefix.length));
}

const isStartingClass = (option: PcCatalogOptionDetail, build: PcBuild, entry: PcClass | undefined) =>
  option.kind === "class" && (build.startingClassId ?? build.classes[0]?.id) === entry?.id;

/**
 * What an option adds to a build, in the order it is applied. A line the build already satisfies is
 * marked `alreadyPresent`, so levelling up is the same call with the next class level.
 */
export function resolveAcquirePlan(option: PcCatalogOptionDetail, context: PcAcquireContext): PcAcquirePlan {
  const { build, entity } = context;
  const { metadata } = option;
  const entry = owningClass(option, context);
  const classLevel = context.classLevel ?? entry?.level;
  const limit = CLASS_KINDS.includes(option.kind) && classLevel !== undefined ? classLevel : context.characterLevel;
  const reached = (level: number | undefined) => level === undefined || level <= limit;
  const owner = pcAcquireOwner(option, context);
  const held = ownerFeature(build, owner);
  const selections = context.selections ?? held?.choices ?? [];
  const spellAnswers = [...selections, ...storedAnswers(option, context)];
  const lines = new Map<string, PcAcquireLine>();
  const add = (kind: PcAcquireLine["kind"], detail: string, label: string, line: {
    apply?: PcBuildPatch; present?: boolean; unticked?: PcAcquireLine["unticked"]; level?: number;
  }) => {
    const key = `${option.id}:${kind}:${detail}`;
    if (lines.has(key)) return;
    lines.set(key, {
      key, kind, label, ...(line.apply ? { apply: line.apply } : {}), ...(line.level !== undefined ? { level: line.level } : {}),
      ...(line.present ? { alreadyPresent: true } : line.unticked ? { unticked: line.unticked } : {}),
    });
  };
  const choices = pcAcquireChoices(option, context);

  // A class or subclass plan counts its own class's copies, so another class's copy of a shared option
  // does not stand in for this one's. A copy without a class link counts for every class.
  const grantClass = isPcOriginKind(option.kind) ? entry?.id : held?.classId;
  const heldCount = (id: number, planClass: PcClassId | undefined) => build.features.filter(feature => feature.source.catalogId === id
    && (planClass === undefined || feature.classId === undefined || feature.classId === planClass)).length;
  const seen = new Map<number, number>();
  const addFeature = (target: { id: number; name: string; kind: PcCatalogKind }, level: number | undefined, choice?: string) => {
    // A pick is released by its owner and choice. Another answer's copy cannot satisfy it.
    let detail: string;
    let present: boolean;
    if (choice !== undefined) {
      detail = `choice.${choice}.${target.id}`;
      present = build.features.some(feature => feature.source.catalogId === target.id
        && feature.from?.choice === choice && feature.from.ref === owner);
    } else {
      const nth = (seen.get(target.id) ?? 0) + 1;
      seen.set(target.id, nth);
      detail = nth > 1 ? `${target.id}.${nth}` : String(target.id);
      present = heldCount(target.id, pcGrantClassId(option.kind, target.kind, grantClass)) >= nth;
    }
    add("feature", detail, target.name, {
      apply: { kind: "feature", optionId: target.id, name: target.name, optionKind: target.kind, ...(level !== undefined ? { level } : {}) },
      present, level,
    });
  };
  if (!isPcOriginKind(option.kind)) {
    add("feature", String(option.id), option.name, {
      apply: { kind: "feature", optionId: option.id, name: option.name, optionKind: option.kind, ...(option.level !== undefined ? { level: option.level } : {}) },
      present: owner !== undefined, level: option.level,
    });
  }

  if (option.kind === "class" && entry) {
    const rulesHeld = hasRules(entry, "spellcasting", metadata.spellcasting);
    if (metadata.hitDie) {
      const { faces } = metadata.hitDie;
      add("hitDie", "class", `Hit Die d${faces}`, { apply: { kind: "hitDie", hitDie: faces }, present: entry.hitDie === faces || rulesHeld });
    }
    add("classRules", "class", `${option.name} rules`, {
      apply: { kind: "classRules", block: "spellcasting", ...(metadata.spellcasting ? { spellcasting: metadata.spellcasting } : {}) }, present: rulesHeld,
    });
  }
  if (option.kind === "subclass" && entry && metadata.spellcasting) {
    add("classRules", "subclass", `${option.name} spellcasting`, {
      apply: { kind: "classRules", block: "subclassSpellcasting", spellcasting: metadata.spellcasting },
      present: hasRules(entry, "subclassSpellcasting", metadata.spellcasting),
    });
  }

  // Saving throws and full proficiencies come from the starting class only.
  const starting = isStartingClass(option, build, entry);
  // A saving throw names its exact code or ability, and keeps the level it arrives at, as every other line (02-R3, R12).
  const addSave = (value: string, detail = value, level?: number) => {
    const ability = pcSaveOf(value);
    if (ability) add("save", detail, `${ability.toUpperCase()} saving throws`, {
      apply: { kind: "save", ability }, present: ["proficient", "expertise"].includes(build.saves[ability]?.rank ?? ""), level,
    });
  };
  const addSkill = (value: string, detail = value, level?: number) => {
    const skill = skillOf(value);
    if (skill) add("skill", detail, titleCase(skill), {
      apply: { kind: "skill", skill }, present: ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? ""), level,
    });
  };
  const addExpertise = (skill: PcSkill, detail: string, level?: number) => add("skill", detail, `${titleCase(skill)} Expertise`, {
    apply: { kind: "skill", skill, rank: "expertise" }, present: build.skills[skill]?.rank === "expertise", level,
  });
  /** `value` is the name written to the list; `key` the value's stable key when it has one (a typed answer), which identifies it. */
  const addTraining = (list: PcTrainingList, value: string, detail: string, level?: number, rank?: "expertise", key = value) => add("training", detail, rank ? `${value} Expertise` : value, {
    apply: { kind: "training", list, value, ...(rank ? { rank } : {}) },
    present: rank ? list === "tools" && pcHoldsExpertise(build, "tool", key)
      : build.training[list].some(known => pcHeldIdentity(list, known) === pcHeldIdentity(list, key)),
    level,
  });
  /** One training value into its destination, at its rank (Expertise after the proficiency). */
  const addTo = (category: PcTrainingCategory, value: string, label: string, detail: string, level?: number, rank?: PcCatalogProficiency["rank"]) => {
    if (category === "save") return addSave(value, detail, level);
    if (category === "skill") {
      const skill = skillOf(value);
      if (!skill) return;
      if (rank !== "expertise" || !grantedInPlan("skill", skill)) addSkill(skill, detail, level);
      if (rank === "expertise") addExpertise(skill, `${detail}.expertise`, level);
      return;
    }
    const list = PC_TRAINING_LISTS[category];
    if (rank !== "expertise" || !grantedInPlan("tool", value)) addTraining(list, label, detail, level, undefined, value);
    if (rank === "expertise" && category === "tool") addTraining(list, label, `${detail}.expertise`, level, "expertise", value);
  };
  /** Whether an earlier line of this plan gives this training (a fixed grant before the choice that needs it). */
  const grantedInPlan = (category: PcTrainingCategory, value: string) => {
    const identity = pcTrainingIdentity(category, value);
    return [...lines.values()].some(({ apply }) => (apply?.kind === "skill" && !apply.rank && `skill:${apply.skill}` === identity)
      || (apply?.kind === "save" && `save:${apply.ability}` === identity)
      || (apply?.kind === "training" && !apply.rank && pcHeldIdentity(apply.list, apply.value) === identity));
  };
  const holds = (category: PcTrainingCategory, value: string) => pcHoldsTraining(build, category, value) || grantedInPlan(category, value);
  const addProficiency = ({ kind, value, label, rank }: PcCatalogProficiency) =>
    addTo(kind, value, label, kind === "save" || kind === "skill" ? value : `${kind}.${value}`, undefined, rank);
  if (starting) metadata.savingThrows?.forEach(value => addSave(value));
  if (option.kind === "class") (starting ? metadata.startingProficiencies : metadata.multiclassProficiencies)?.forEach(addProficiency);
  // A background's custom part stands in for its standard one: the replaced lines are not offered.
  const custom = backgroundCustomOf(option, build);
  // Only the selected alternative's grants (14b), and a species' grants its lineage does not replace.
  const selected = selectedBranches(option, context);
  const replaced = option.kind === "species" ? speciesReplaced(option, context) : new Set<string>();
  const parentGrants = replaced.size > 0 ? pcParentGrants(option) : undefined;
  const kept = <T extends Branched>(list: readonly T[] | undefined, ids?: readonly { id: string }[]) =>
    (list ?? []).filter((entry, index) => inSelected(selected)(entry) && !(ids && replaced.has(ids[index].id)));
  kept(metadata.proficiencies, parentGrants?.proficiencies)
    .filter(({ kind }) => !(kind === "skill" && custom?.skills) && !(kind === "tool" && custom?.tools)).forEach(addProficiency);

  const applied = (owner && pcOriginAt(build, owner)?.applied) ?? [];
  for (const [mode, distance] of Object.entries(metadata.speeds ?? {})) {
    // A species or lineage sets the walking speed once and marks it (`speed.walk.<distance>`), so a raised
    // or typed speed is not lowered on later opens while a Compendium speed change offers the new value once.
    const exact = mode === "walk" && (option.kind === "species" || option.kind === "lineage");
    const current = entity?.speeds[mode];
    const mark = exact ? `speed.walk.${distance}` : undefined;
    add("speed", mode, `${titleCase(mode)} speed ${distance} ft.`, {
      apply: { kind: "speed", mode, distance },
      present: mark !== undefined ? applied.includes(mark) || current === distance : current !== undefined && current >= distance,
    });
  }
  // A speed equal to the walking speed is a relation the sheet derives while the line's mark is held (08).
  for (const relation of metadata.walkingSpeeds ?? []) {
    const barred = relation.restriction === "noHeavyArmor" ? "heavy armor" : relation.restriction ? "medium or heavy armor" : undefined;
    add("speed", `${relation.mode}.walking`, `${titleCase(relation.mode)} speed equal to walking speed${barred ? ` (not in ${barred})` : ""}`, {
      apply: { kind: "speed", mode: relation.mode, relativeTo: "walk", ...(relation.restriction ? { restriction: relation.restriction } : {}) },
      present: applied.includes(pcWalkingMark(relation)),
    });
  }
  const traits = applied.flatMap(readTrait);
  const addTrait = (apply: Trait, detail: string, level?: number) => {
    if (apply.grantId && replaced.has(apply.grantId)) return;
    add(apply.kind, detail, pcTraitLabel(apply), { apply, present: traits.some(entry => sameTrait(entry, apply)), level });
  };
  for (const [sense, distance] of Object.entries(metadata.senses ?? {})) addTrait({ kind: "sense", sense, distance }, `${sense}.${distance}`);
  for (const [index, effect] of (metadata.senseEffects ?? []).entries()) {
    const grantId = effect.grantId ?? `${effect.sense}-${effect.mode}-${index + 1}`;
    addTrait({ kind: "sense", ...effect, grantId }, `${grantId}.${effect.distance}`);
  }
  for (const [index, grant] of (metadata.defenses ?? []).entries()) {
    if (inSelected(selected)(grant)) addTrait({ kind: "defense", ...grant }, grant.grantId ?? `${grant.category}.${grant.value}.${index + 1}`);
  }

  const addIncrease = (ability: PcAbility, amount: number, mark: string, level?: number) => add("abilityIncrease", mark, `${ability.toUpperCase()} ${signed(amount)}`, {
    apply: { kind: "abilityIncrease", ability, amount, mark }, present: applied.includes(mark), unticked: "abilityIncrease", level,
  });
  for (const ability of custom?.abilities ? [] : ABILITY_KEYS) {
    const fixed = kept(metadata.abilityIncreases, parentGrants?.increases.length === metadata.abilityIncreases?.length ? parentGrants?.increases : undefined)
      .filter(increase => abilityOf(increase.ability) === ability);
    const amount = fixed.reduce((sum, increase) => sum + increase.amount, 0);
    if (amount === 0) continue;
    const mark = `fixed.${ability}`;
    if (!context.answered && !applied.includes(mark) && entity && fixed.some(entry => entry.ceiling && entity.abilityScores[ability] + amount > entry.ceiling)) continue;
    addIncrease(ability, amount, mark);
  }

  // Options offered by a choice are links of the option too, but only a pick grants one.
  const offered = new Set(option.choices.flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []));
  for (const reference of option.references) {
    if (reference.relation !== "progression" && reference.relation !== "feature" && reference.relation !== "grant") continue;
    if (custom?.feat !== undefined && reference.option.kind === "feat") continue;
    const level = reference.level ?? (reference.relation === "grant" ? undefined : reference.option.level);
    if (reached(level) && !offered.has(reference.option.id)) addFeature(reference.option, level);
  }

  const withClass = castsWithClass(option, entry);
  const sources = withClass ? pcClassSpellSources(build, entry) : build.spellSources.filter(ownSource(option, owner));
  // Number repeated grants within a package before filtering by level, so reaching a
  // second copy cannot change the identity of one already held.
  const repeats = new Map<string, Set<string>>();
  const suggestions = (metadata.spellSuggestions ?? []).flatMap(suggestion => {
    const { name, source, group, spellGrant, mode, level } = suggestion;
    if (mode === "expanded") return [];
    let detail = [group, name, source].filter(Boolean).join("|").toLowerCase();
    if (spellGrant) {
      detail = "grant." + pcSpellKey(spellGrant.groupId, name.toLowerCase(), source.toLowerCase());
      const variants = repeats.get(detail) ?? new Set<string>();
      // Deduplicate the same offer within this revision only. Keep payment out of the saved key.
      const variant = JSON.stringify([mode, spellGrant.levelBasis, level, spellGrant.daily?.per]);
      if (variants.has(variant)) return [];
      repeats.set(detail, variants.add(variant));
      if (variants.size > 1) detail += `.${variants.size}`;
    }
    return spellOffered(option, suggestion, selected, context, limit) ? [{ suggestion, detail }] : [];
  });
  const spellChoices = choices.filter(choice => choice.kind === "spell" && !choice.filter.known && !choice.key.includes("-expanded-"));
  const castingChoice = withClass ? undefined : choices.find(isCastingAbilityChoice);
  const grantsCasting = withClass ? metadata.spellcasting !== undefined
    : suggestions.length > 0 || spellChoices.length > 0 || castingChoice !== undefined
      || (metadata.spellcasting !== undefined && !CLASS_KINDS.includes(option.kind));
  if (grantsCasting) {
    add("spellSource", withClass ? "class" : "own", `${option.name} spells`, {
      apply: { kind: "spellSource" }, present: sources.some(source => !withClass || source.classId !== undefined),
      unticked: castingChoice && !castingAbility(option, spellAnswers, castingChoice) ? "choice" : undefined,
    });
  }
  const marks = pcSpellMarks(owner && pcOriginAt(build, owner));
  const addSpell = (spell: PcGrantSpell, detail: string, offer: SpellOffer, unticked?: "choice") => {
    const group = spellGroup(option, offer);
    const ability = group && groupAbility(option, spellAnswers, group);
    const grant = {
      ...spell, ...(offer.level ? { level: offer.level } : {}), ...(offer.spellGrant ? { spellGrant: offer.spellGrant } : {}),
      ...(group?.branch ? { branch: group.branch } : {}), ...(ability ? { ability } : {}),
    };
    const line = spellLine(`${option.id}:spell:${detail}`, grant);
    const present = spell.choice && spell.spellId !== undefined && isPcBookChoice(pcChoiceDefinition(option, spell.choice))
      ? pcBookChoiceOwns(marks, sources, spell.choice, spell.spellId)
      : marks.some(mark => mark.line === line && sources.some(source => source.spells.some(entry => entry.id === mark.id)))
      || (!offer.spellGrant && sources.some(source => source.spells.some(known =>
        spell.spellId !== undefined && known.spellId !== undefined ? known.spellId === spell.spellId
          : same(known.name, spell.name) && (!spell.source || !known.source || same(known.source, spell.source)))));
    // A line's level places it on a Level stop: a slot grant's is a spell rank, so its line carries none.
    const at = offer.spellGrant?.levelBasis === "slotLevel" ? undefined : offer.level;
    add("spell", detail, spell.name, { apply: { kind: "spell", spell: grant }, unticked, level: at, present });
  };
  const packages = option.choices.some(choice => choice.key === "spell-package");
  for (const { suggestion, detail } of suggestions) {
    const { name, source, mode } = suggestion;
    addSpell({ name, source, mode: mode === "known" || mode === "innate" ? mode : "prepared" }, detail, suggestion, packages ? "choice" : undefined);
  }

  const reservedExpertise = new Set<PcSkill>();
  const reservedTools = new Set<string>();
  const substitutes = new Set<string>();
  for (const choice of choices) {
    // A group's question makes no line of its own: open until answered, then its alternative's grants are the plan's.
    if (isPcBranchChoice(choice.key)) {
      if (!selected.has(choice.key.slice(PC_BRANCH_CHOICE.length))) add("feature", `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
      continue;
    }
    if (choice.kind === "manual") {
      // A typed fallback answer is written to its destination, trimmed and checked (design §2). Other notes grant nothing.
      if (choice.training) {
        const { kind: category } = choice.training;
        // Real, distinct values first, then the quota (09-R1): a repeat or a typo never uses up a place.
        pcTypedAnswer(category, typedAnswers(choice, selections, owner ? pcOriginAt(build, owner) : undefined), choice.training.count).entries
          .forEach(({ value, key }) => addTo(category, value, value, `choice.${choice.key}.${key}`, choice.level));
      }
      continue;
    }
    if (isCastingAbilityChoice(choice)) continue;
    // A weapon mastery award (design §5) grants nothing: its picks are saved answers, checked by `pcMasteryIssue`, and
    // never reach the training below. It stays open until it holds as many distinct offered kinds as it asks for.
    if (isPcMasteryChoice(choice)) {
      const kinds = new Set(selectionsOf(choice, selections).map(pick => pick.key).filter(key => choice.values.some(value => value.value === key)));
      if (kinds.size < choice.count) add("training", `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
      continue;
    }
    // A substitute is asked only when the character already had its primary grant before this option gave it.
    const primary = choice.kind === "proficiency" && choice.substituteFor ? substitutePrimary(option, choice.substituteFor) : undefined;
    // A replay of stored answers (`answered`) keeps a substitute already taken after its trigger goes (15-R3). One the
    // option's own grant closed was never taken.
    if (choice.kind === "proficiency" && choice.substituteFor
      && (!primary || (!substituteOpen(build, owner, primary) && !(context.answered && keptSubstitute(build, owner, primary) && selectionsOf(choice, selections).length > 0)))) continue;
    if (choice.kind === "spell" && !spellChoices.includes(choice)) continue;
    let picks = selectionsOf(choice, selections);
    const at = (value: string | number) => `choice.${choice.key}.${value}`;
    const saved = primary && context.saved?.find(answer => answer.key === choice.key)?.selections;
    const replayed = choice.kind === "proficiency" && saved?.length === choice.count && picks.length === choice.count
      && picks.every(pick => saved.some(entry => entry.key === pick.key));
    /**
     * A typed value's pick, by one rule for skill and proficiency choices (design §2, 02-R7, R11): only a real eligible
     * answer counts, judged before this answer with what the plan gave earlier, and compared by its stable key, never its
     * label. An answer already taken made its own value held, so only a new one is judged on what the character holds.
     */
    const takeTyped = (pick: PcFeatureChoiceSelection, value: PcCatalogValue, typed: { category: PcTrainingCategory; key: string }) => {
      const identity = pcTrainingIdentity(typed.category, typed.key);
      const judged = !context.answered && !replayed;
      const has = holds(typed.category, typed.key);
      if (judged && value.eligibility === "untrained" && has) return false;
      // Expertise on a value the character lacks gives the proficiency first (design §2), unless it must be held already.
      if (value.eligibility === "proficient" && !has) return false;
      if (judged && value.rank === "expertise" && pcHoldsExpertise(build, typed.category, typed.key)) return false;
      if (primary) {
        // A substitute is a different value than its primary, untrained, and fills one slot.
        if (identity === pcFixedIdentity(primary) || (judged && has) || substitutes.has(identity)) return false;
        substitutes.add(identity);
      }
      addTo(typed.category, typed.key, value.label, at(pick.key), choice.level, value.rank === "expertise" ? "expertise" : undefined);
      return true;
    };
    let kind: PcAcquireLine["kind"];
    switch (choice.kind) {
      case "skill":
        kind = "skill";
        picks = picks.filter(pick => {
          const value = choice.values.find(entry => entry.value === pick.key);
          const typed = value && pcTypedTraining(value);
          if (typed) return typed.category === "skill" && takeTyped(pick, value!, typed);
          if (value?.category !== undefined) return false;
          addSkill(pick.key, at(pick.key), choice.level);
          return true;
        });
        break;
      case "expertise": {
        kind = "skill";
        // A skill this plan gives before the choice counts as held (a feat's own skill pick), unless another answer
        // claims it, held or not (10cut-A3). A pick the
        // character is not proficient in adds nothing and leaves the choice open. The request's own answers are judged
        // in order: a skill an earlier Expertise choice of this plan took is taken (10cut-A3).
        const granted = [...lines.values()].flatMap(line => line.apply?.kind === "skill" && !line.apply.rank ? [line.apply.skill] : []);
        const eligible = pcExpertiseSkills(build, owner, [choice.key, ...selections.map(answer => answer.key)], granted);
        reservedExpertise.forEach(skill => eligible.delete(skill));
        picks = picks.filter(pick => {
          const value = choice.values.find(entry => entry.value === pick.key);
          const typed = value && pcTypedTraining(value);
          if (value?.category !== undefined && !typed) return false;
          // A tool at Expertise (PHB Rogue's thieves' tools): held or given earlier in this plan, not raised already.
          if (typed?.category === "tool") {
            const identity = pcTrainingIdentity("tool", typed.key);
            if (!holds("tool", typed.key) || reservedTools.has(identity)) return false;
            if (!context.answered && pcHoldsExpertise(build, "tool", typed.key)) return false;
            addTraining("tools", value!.label, at(pick.key), choice.level, "expertise", typed.key);
            reservedTools.add(identity);
            return true;
          }
          const skill = skillOf(typed?.key ?? pick.key);
          if (!skill || !eligible.has(skill)) return false;
          addExpertise(skill, at(typed ? pick.key : skill), choice.level);
          reservedExpertise.add(skill);
          return true;
        });
        break;
      }
      case "proficiency":
        kind = choice.values.length && choice.values.every(pcDefenseValue) ? "defense" : "training";
        if (kind === "defense" && (picks.length > choice.count || new Set(picks.map(pick => pick.key)).size !== picks.length)) picks = [];
        picks = picks.filter(pick => {
          const value = choice.values.find(entry => entry.value === pick.key);
          if (value && pcDefenseValue(value)) {
            const { category } = value;
            addTrait({ kind: "defense", category, value: value.value.slice(category.length + 1), choice: choice.key, branch: choice.branch }, at(pick.key), choice.level);
            return true;
          }
          const typed = value && pcTypedTraining(value);
          if (!typed) {
            // An older untyped value goes where its choice says: a save to saves (07-F002), anything else to its list.
            if (value?.category !== undefined || (!value && choice.values.length > 0)) return false;
            const category = pcLegacyChoiceCategory(choice) ?? "tool";
            if (category === "save") addSave(pick.key, at(pick.key), choice.level);
            else if (category === "skill") addSkill(pick.key, at(pick.key), choice.level);
            else addTraining(PC_TRAINING_LISTS[category], pick.label, at(pick.key), choice.level);
            return true;
          }
          return takeTyped(pick, value!, typed);
        });
        break;
      case "ability":
      case "weightedAbility": {
        kind = "abilityIncrease";
        const answer = selections.find(entry => entry.key === choice.key);
        const abilities = picks.map(pick => pcSaveOf(pick.key));
        const weights = choice.kind === "weightedAbility" ? choice.distributions.find(distribution =>
          distribution.length === picks.length && distribution.every((weight, i) => weight === picks[i].weight && (context.answered || weight === answer?.distribution?.[i]))
          && (context.answered || answer?.distribution?.length === distribution.length)) : undefined;
        const linked = choice.kind === "ability" && choice.linkedSave;
        const amount = (i: number) => weights?.[i] ?? ("amount" in choice ? choice.amount : undefined) ?? 1;
        // Judge the whole distribution before making either line. A stale or malformed answer leaves one open choice.
        const complete = choice.kind === "weightedAbility" ? !!weights
          : picks.length <= choice.count && !answer?.distribution && picks.every(pick => pick.weight === undefined);
        const conflicting = !context.answered && pcAbilityAward(option, choice.key)
          && selections.some(entry => !option.choices.some(definition => definition.key === entry.key));
        const legal = complete && !conflicting && new Set(abilities).size === picks.length
          && selections.filter(entry => entry.key === choice.key).length === 1
          && abilities.every((ability, i) => ability && choice.values.some(value => value.value === picks[i].key)
            && (context.answered || applied.includes(at(ability)) || (
              !(linked === "untrained" && holds("save", ability))
              && (!entity || !choice.ceiling || entity.abilityScores[ability] + amount(i) <= choice.ceiling)
            )));
        if (!legal) picks = [];
        else abilities.forEach((ability, i) => {
          if (!ability) return;
          addIncrease(ability, amount(i), at(ability), choice.level);
          if (linked) addSave(ability, at(ability), choice.level);
        });
        break;
      }
      case "spell":
        kind = "spell";
        picks.forEach(pick => {
          const mode = choice.mode ?? /-(innate|prepared)-/.exec(choice.key)?.[1];
          if (pick.spellId !== undefined) addSpell({ name: pick.label, spellId: pick.spellId, mode: mode === "innate" || mode === "prepared" ? mode : "known", choice: choice.key }, at(pick.spellId), choice);
        });
        break;
      default:
        kind = "feature";
        // A feature already shows its picks. A class, species or background keeps none, so each becomes a feature.
        if (!held && isPcOriginKind(option.kind)) picks.forEach(pick => {
          if (pick.catalogId === undefined) return;
          const target = "options" in choice ? choice.options.find(offer => offer.id === pick.catalogId) : undefined;
          addFeature({ id: pick.catalogId, name: pick.label, kind: target?.kind ?? (choice.kind === "feat" ? "feat" : "optionalFeature") }, choice.level, choice.key);
        });
    }
    const count = choice.kind === "weightedAbility" ? 1 : choice.count;
    if (picks.length < count) add(kind, `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
  }

  // The selected alternative's linked pick of exactly its visible targets comes with it, as a pick of its choice would.
  if (!held && isPcOriginKind(option.kind)) {
    for (const choice of option.choices) {
      if (!autoPicked(choice) || !inSelected(selected)(choice) || !reached(choice.level) || (custom && pcReplacedByCustom(choice, custom))) continue;
      for (const target of visibleTargets(choice)) addFeature(target, choice.level, choice.key);
    }
  }

  for (const resource of metadata.resources ?? []) {
    const { capacity } = resource;
    const byClass = "by" in capacity && capacity.by === "classLevel";
    // A table resource that starts at a later level joins the plan then.
    if (capacity.kind === "table") {
      const level = byClass ? classLevel : context.characterLevel;
      if (level !== undefined && capacity.table[Math.min(Math.max(level, 1), capacity.table.length) - 1] === 0) continue;
    }
    const manual = pcManualClassPool(build, option, resource);
    const present = build.pools.some(pool => pool !== manual && isPoolOf(pool, option, resource, entry?.id) && !detachedElsewhere(build, pool, entry?.id));
    if (byClass && !entry) add("pool", resource.key, resource.label, { present, unticked: "class" });
    // Restoring scaling is an explicit choice. A later level must not restore it by default.
    else add("pool", resource.key, resource.label, { present, apply: { kind: "pool", resource }, unticked: manual ? "choice" : undefined });
  }
  return { lines: [...lines.values()] };
}

/** The awards with one indivisible answer, including authored ceilings on plain increases. */
export function pcAbilityAward(option: PcCatalogOptionDetail, key: string): Extract<PcCatalogChoice, { ceiling?: number }> | undefined {
  const choice = option.choices.find(entry => entry.key === key);
  if (choice?.kind === "ability" && (choice.linkedSave || choice.ceiling)) return choice;
  if (choice?.kind === "weightedAbility" && (choice.ceiling || option.kind === "feat")) return choice;
  return undefined;
}

/**
 * A save's per-ability decrease of the scores it sends below the held ones (`held − sent`), which the releases of that
 * save consume: points the request lowered already are not taken again, and each point of the decrease counts once,
 * across the background's and every feature's releases (14-R1, Q51).
 */
export type PcScoreDecrease = Map<PcAbility, number>;

/** Lowers one ability by the points released, less what the save's decrease already took (consumed here). */
function releasePoints(scores: Record<PcAbility, number>, build: PcBuild, ability: PcAbility, amount: number, decrease?: PcScoreDecrease) {
  const taken = Math.min(amount, decrease?.get(ability) ?? 0);
  if (taken > 0) decrease!.set(ability, decrease!.get(ability)! - taken);
  const score = scores[ability];
  const floor = Math.min(build.originScores?.base[ability] ?? 1, score);
  scores[ability] = Math.max(floor, score - (amount - taken));
}

/**
 * Release only points actually applied by these answers (their `choice.<key>.<ability>` marks). A refresh can remove
 * their definitions entirely. `all`: every ability answer (a direct removal, 14b), else only awards and linked saves.
 */
export function pcReleaseAbilityAnswers(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, origin: PcOrigin,
  option: PcCatalogOptionDetail, dropped: readonly PcFeatureChoice[], decrease?: PcScoreDecrease, all = false,
) {
  const remove = new Set<string>();
  const abilityScores = { ...state.entity.abilityScores };
  for (const answer of dropped) {
    const choice = pcAbilityAward(option, answer.key);
    const definition = option.choices.find(entry => entry.key === answer.key);
    const plain = all && (definition ? (definition.kind === "ability" && !isCastingAbilityChoice(definition)) || definition.kind === "weightedAbility" : true);
    if (!plain && !choice && !answer.distribution && answer.category !== "save" && answer.key !== "dragonmark-ability") continue;
    for (const pick of answer.selections) {
      const ability = pcSaveOf(pick.key);
      const mark = `choice.${answer.key}.${ability}`;
      if (!ability || !origin.applied?.includes(mark)) continue;
      const amount = pick.weight ?? (definition?.kind === "ability" ? definition.amount : undefined) ?? 1;
      releasePoints(abilityScores, state.build, ability, amount, decrease);
      remove.add(mark);
      remove.add(`prior.save:${mark}`);
    }
  }
  if (!remove.size) return state;
  return { build: withoutMarks(state.build, owner, origin, remove), entity: { ...state.entity, abilityScores } };
}

/** The owner without these marks, while it still links the same option. */
function withoutMarks(build: PcBuild, owner: PcOriginRef, origin: PcOrigin, remove: ReadonlySet<string>): PcBuild {
  return updateOwnerOrigin(build, owner, current => {
    if (current.catalogId !== origin.catalogId) return current;
    const next = { ...current, applied: current.applied?.filter(mark => !remove.has(mark)) };
    if (!next.applied?.length) delete next.applied;
    return next;
  });
}

/**
 * Releases what an owner the save removed outright applied (design §1, 14b): its `fixed.<ability>` increases and every
 * kind of ability answer, by its stored `answers` (their weights) and, for marks no answer names, the amounts its option
 * names now.
 */
export function pcReleaseIncreaseMarks(
  state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, origin: PcOrigin, option: PcCatalogOptionDetail,
  answers: readonly PcFeatureChoice[], decrease?: PcScoreDecrease,
) {
  const answered = new Set(answers.flatMap(answer => answer.selections.map(pick => `choice.${answer.key}.${pcSaveOf(pick.key)}`)));
  const next = pcReleaseAbilityAnswers(state, owner, origin, option, answers, decrease, true);
  const increases = standardIncreases(origin, option).filter(({ mark }) => !answered.has(mark));
  if (!increases.length) return next;
  const abilityScores = { ...next.entity.abilityScores };
  for (const { ability, amount } of increases) releasePoints(abilityScores, next.build, ability, amount, decrease);
  const remove = new Set(increases.flatMap(({ mark }) => [mark, `prior.save:${mark}`]));
  return { build: withoutMarks(next.build, owner, origin, remove), entity: { ...next.entity, abilityScores } };
}

/** One accepted answer spends the entire award. A player cannot tick just one point or just the save. */
export function pcAbilityIssue(
  option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[], lines: readonly PcAcquireLine[], selected: ReadonlySet<string>,
): { key: string; message: string } | undefined {
  for (const answer of answers) {
    const choice = pcAbilityAward(option, answer.key);
    if (!choice) continue;
    const linked = choice.kind === "ability" && choice.linkedSave;
    const required = answer.selections.flatMap(pick => {
      const mark = `choice.${answer.key}.${pcSaveOf(pick.key)}`;
      return [`${option.id}:abilityIncrease:${mark}`, ...(linked ? [`${option.id}:save:${mark}`] : [])];
    });
    if (!required.length || required.some(key => !lines.some(line => line.key === key && line.apply))) {
      const limit = choice.ceiling ? ` The increase cannot take a score above ${choice.ceiling}.` : "";
      return { key: answer.key, message: `Choose an eligible ability.${limit}` };
    }
    if (required.some(key => !selected.has(key) && !lines.some(line => line.key === key && line.alreadyPresent))) {
      return { key: answer.key, message: linked ? "Take the increase and its saving throw together." : "Take every point of the chosen increase." };
    }
  }
  return undefined;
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
const detachedElsewhere = (build: PcBuild, pool: PcPoolDefinition, classId: PcClassId | undefined) =>
  classId !== undefined && pool.scaling === undefined && pool.resourceKey !== undefined && SHARED_DICE.has(pool.resourceKey)
  && !build.features.some(feature => feature.classId === classId && feature.source.catalogId === pool.source.catalogId && feature.poolIds?.includes(pool.id));

/** The pool tracking this resource, also one the player made manual. */
function isPoolOf(pool: PcPoolDefinition, option: PcCatalogOptionDetail, resource: PcCatalogResource, classId: PcClassId | undefined): boolean {
  return pool.source.catalogId === option.id && pool.resourceKey === resource.key
    && (classId === undefined || pool.scaling?.classId === undefined || pool.scaling.classId === classId);
}

// ─── Applying lines ───────────────────────────────────────────────────────────

function grantedSpell(spell: Omit<PcSpell, "availability">, offer: PcGrantSpell, source: PcSpellSource, entry?: PcClass): PcSpell {
  const learned = spell.level === 0 || (offer.mode === "known" && source.classId !== undefined && entry && classCasting(entry).knowsSpells);
  const withSlot = offer.spellGrant?.withSlot ?? (offer.spellGrant?.daily || offer.mode === "innate" ? false : undefined);
  return {
    ...spell, availability: learned ? "learned" : "alwaysPrepared",
    ...(withSlot !== undefined ? { withSlot } : {}),
    ...(source.classId && offer.ability ? { ability: offer.ability } : {}),
  };
}

/** Set the payment on a fresh local copy, both for a confirmed line and for explicit refresh. */
function bindSpell(
  build: PcBuild, owner: PcOriginRef, option: PcCatalogOptionDetail, spell: PcSpell, line: string, offer: PcGrantSpell, entry?: PcClass,
): PcBuild {
  const terms = offer.spellGrant?.terms;
  const pool = pcSpellPool(owner, pcCatalogOrigin(option), spell, line, offer);
  if (pool) {
    spell.freeUsePoolId = pool.id;
    if (terms?.kind === "limited") spell.binding = { ...terms, poolId: pool.id, withSlot: spell.withSlot === true };
    return pcWithSpellPool(build, pool);
  }
  if (terms?.kind === "resource" && entry) spell.binding = { ...terms, classId: entry.id };
  if (terms?.kind === "ritual" || terms?.kind === "chain") spell.binding = terms;
  return build;
}

/** The catalog data a plan line names but does not hold. */
export interface PcAcquireData {
  /** The server records who awarded the actual copy, never a preview's temporary ID. */
  recordAwards?: boolean;
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  /** By line key. */
  spells: ReadonlyMap<string, Omit<PcSpell, "id" | "availability">>;
  newId: (prefix: "feature" | "pool" | "source" | "spell") => string;
  /**
   * The build the save starts from, when known (the server's stored build, the preview's saved one). A species it held
   * replays its lineage answer only when the chain changed (14b-R9), and records a declined increase the lineage
   * replaces as zero points (14b-R7). Without it, every lineage answer applies and a species is judged new.
   */
  stored?: PcBuild | null;
}

/**
 * Applies confirmed plan lines in plan order. The caller has checked the keys and loaded `data` for them. `prior`: the
 * plan's training lines the owner does not own (`pcUnownedLines`), recorded as `prior.` marks.
 */
export function applyAcquireLines(
  option: PcCatalogOptionDetail, context: PcAcquireContext & { entity: PcAcquireEntity }, lines: readonly PcAcquireLine[], data: PcAcquireData,
  prior: readonly PcAcquireLine[] = [],
): { build: PcBuild; entity: PcAcquireEntity } {
  let { build, entity } = context;
  const classId = owningClass(option, context)?.id;
  const classEntry = () => build.classes.find(entry => entry.id === classId);
  const editClass = (update: (entry: PcClass) => PcClass) => {
    build = { ...build, classes: replaceWhere(build.classes, entry => entry.id === classId, update) };
  };
  let owner = pcAcquireOwner(option, context);
  // A held feature added with its own class records the class it follows, so its costs link that class's pools (13-F001)
  // and its maximum HP counts that class's levels.
  const held = ownerFeature(build, owner);
  if (held && held.classId === undefined && classId !== undefined && followsOneClass(option)) {
    build = { ...build, features: replaceWhere(build.features, feature => feature.id === held.id, feature => ({ ...feature, classId })) };
  }
  const selections = context.selections ?? ownerFeature(build, owner)?.choices ?? [];
  const castingChoice = selectedCastingChoice(option, selectedBranches(option, context));
  const spellAnswers = [...selections, ...storedAnswers(option, context)];

  // Preview and direct callers also apply a subset of the plan. Never apply half a linked award.
  if (selections.some(answer => pcAbilityAward(option, answer.key)) && lines.some(line => line.kind === "abilityIncrease" || line.kind === "save")) {
    const plan = resolveAcquirePlan(option, context);
    if (pcAbilityIssue(option, selections, plan.lines, new Set(lines.map(line => line.key)))) return { build, entity };
  }

  const ensureSource = (): PcSpellSourceId => {
    const entry = classEntry();
    const withClass = castsWithClass(option, entry);
    const [existing] = withClass ? pcClassSpellSources(build, entry) : build.spellSources.filter(ownSource(option, owner));
    if (existing) {
      if (withClass && existing.classId === undefined) {
        build = { ...build, spellSources: replaceWhere(build.spellSources, source => source === existing, source => ({ ...source, classId })) };
      }
      return existing.id;
    }
    const id = data.newId("source") as PcSpellSourceId;
    const ability = withClass ? undefined : castingAbility(option, spellAnswers, castingChoice);
    const featureId = withClass ? undefined : ownerFeature(build, owner)?.id;
    // Class features and school awards use the class's source. The class's marks and answers
    // stay on the class alone: a copy here would be read past the class's redaction (10cut-A2).
    const origin = withClass && (!isPcOriginKind(option.kind) || option.choices.some(isPcBookChoice))
      ? { ...entry.origin, applied: undefined, choices: undefined } : pcCatalogOrigin(option);
    build = { ...build, spellSources: [...build.spellSources, {
      id, origin, ...(withClass ? { classId } : {}), ...(featureId ? { featureId } : {}), ...(ability ? { ability } : {}), spells: [],
    }] };
    return id;
  };

  const rankMarks: string[] = [];
  for (const { key, apply, alreadyPresent } of lines) {
    if (!apply || alreadyPresent) continue;
    switch (apply.kind) {
      case "hitDie":
        editClass(entry => ({ ...entry, hitDie: apply.hitDie }));
        break;
      case "classRules":
        editClass(entry => withRules(entry, apply.block, apply.spellcasting, option.metadata));
        break;
      case "save":
        // A half rank set by hand comes back when the grant goes (15-R9).
        if (build.saves[apply.ability]?.rank === "half") rankMarks.push(`${PC_RANK_MARK}save:${apply.ability}=half`);
        build = { ...build, saves: { ...build.saves, [apply.ability]: { ...build.saves[apply.ability], rank: "proficient" } } };
        break;
      case "skill": {
        // Expertise needs the proficiency: one the confirmed lines left out is not raised.
        const rank = build.skills[apply.skill]?.rank;
        if (apply.rank === "expertise" && rank !== "proficient" && rank !== "expertise") break;
        // A half rank set by hand comes back when the proficiency goes (15-R11). An Expertise line raises no baseline.
        if (!apply.rank && rank === "half") rankMarks.push(`${PC_RANK_MARK}skill:${apply.skill}=half`);
        build = { ...build, skills: { ...build.skills, [apply.skill]: { ...build.skills[apply.skill], rank: apply.rank ?? "proficient" } } };
        break;
      }
      case "training": {
        const identity = pcHeldIdentity(apply.list, apply.value);
        const held = build.training[apply.list].find(known => pcHeldIdentity(apply.list, known) === identity);
        if (apply.rank === "expertise") {
          // Expertise needs the proficiency: a tool the confirmed lines left out is not raised.
          if (apply.list !== "tools" || held === undefined || (build.toolExpertise ?? []).some(known => pcHeldIdentity("tools", known) === identity)) break;
          build = { ...build, toolExpertise: [...build.toolExpertise ?? [], held] };
        } else if (held === undefined) {
          build = { ...build, training: { ...build.training, [apply.list]: [...build.training[apply.list], apply.value] } };
        }
        break;
      }
      case "speed":
        if ("relativeTo" in apply) {
          // One mark per mode on its owner; the stat block keeps its own value, which wins over the derived one.
          const mark = pcWalkingMark(apply);
          const mode = pcEffectMark("walking", apply.mode);
          if (owner) build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [
            ...(origin.applied ?? []).filter(entry => entry !== mode && !entry.startsWith(`${mode}/`)), mark,
          ] }));
          break;
        }
        entity = { ...entity, speeds: { ...entity.speeds, [apply.mode]: apply.distance } };
        if (owner && apply.mode === "walk" && (option.kind === "species" || option.kind === "lineage")) {
          const mark = `speed.walk.${apply.distance}`;
          build = updateOwnerOrigin(build, owner, origin => {
            const kept = (origin.applied ?? []).filter(entry => !entry.startsWith("speed.walk."));
            return { ...origin, applied: [...kept, mark] };
          });
        }
        break;
      case "defense":
      case "sense":
        if (owner) build = recordTrait(build, owner, entity, apply);
        break;
      case "abilityIncrease":
        if (!owner) break;
        entity = { ...entity, abilityScores: {
          ...entity.abilityScores, [apply.ability]: Math.min(30, Math.max(1, entity.abilityScores[apply.ability] + apply.amount)),
        } };
        build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...origin.applied ?? [], apply.mark] }));
        break;
      case "feature": {
        const detail = data.options.get(apply.optionId);
        if (!detail) break;
        const entry = classEntry();
        // Only a feature of the level just reached was surely gained at the character's current level.
        const gainedNow = apply.optionId === option.id
          || (entry !== undefined && apply.level === entry.level && (context.classLevel ?? entry.level) === entry.level);
        const id = data.newId("feature") as PcFeatureId;
        const isOwner = apply.optionId === option.id;
        const grantClass = isPcOriginKind(option.kind) ? classId : ownerFeature(build, owner)?.classId;
        const classSpells = CLASS_KINDS.includes(detail.kind) && (detail.metadata.spellSuggestions?.length || detail.choices.some(choice => choice.kind === "spell"));
        // Costs, counters and per-class-level HP follow one class, also on a feature acquired fresh (catalog-vitals 02-R1).
        const resourceClass = classSpells || followsOneClass(detail) ? (isOwner ? classId : grantClass) : undefined;
        const featureClassId = isOwner ? resourceClass : pcGrantClassId(option.kind, detail.kind, grantClass) ?? resourceClass;
        // A pick of a class's, subclass's, species' or background's choice names that choice (10-r7).
        const pickPrefix = `${option.id}:feature:choice.`;
        const choice = isPcBuildOriginRef(owner) && key.startsWith(pickPrefix) && key.endsWith(`.${apply.optionId}`)
          ? key.slice(pickPrefix.length, key.length - `.${apply.optionId}`.length) : undefined;
        const walk = detail.kind === "lineage" ? detail.metadata.speeds?.walk : undefined;
        // A granted feature carries its own option's attunement limit from creation (15-R1): no request of its own needed.
        const source = pcWithFeatureMarks(walk !== undefined && entity.speeds.walk === walk
          ? { ...pcCatalogOrigin(detail), applied: [`speed.walk.${walk}`] }
          : pcCatalogOrigin(detail), detail);
        if (data.recordAwards && owner && !isOwner && !key.startsWith(pickPrefix)) {
          source.applied = [...source.applied ?? [], PC_AWARD_MARK + owner];
        }
        build = { ...build, features: [...build.features, {
          id, name: detail.name, source, category: PC_KIND_CATEGORY[detail.kind],
          ...(apply.level !== undefined ? { level: apply.level } : {}),
          ...(gainedNow && build.classes.length > 0 ? { acquiredAtLevel: context.characterLevel } : {}),
          ...(featureClassId !== undefined ? { classId: featureClassId } : {}),
          ...(choice && owner ? { from: { ref: owner, choice } } : {}),
          choices: isOwner ? selections : [], paragraphs: pcCatalogParagraphs(detail),
        }] };
        if (isOwner) owner = `feature:${id}`;
        break;
      }
      case "spellSource":
        ensureSource();
        break;
      case "spell": {
        const spell = data.spells.get(key);
        if (!spell) break;
        const sourceId = ensureSource();
        const source = build.spellSources.find(entry => entry.id === sourceId);
        const entry = classEntry();
        if (!owner || !source) break;
        const book = apply.spell.choice && isPcBookChoice(pcChoiceDefinition(option, apply.spell.choice));
        const line = book ? "book" : spellLine(key, apply.spell);
        const copy = { ...spell, id: data.newId("spell") as PcSpellId };
        const added: PcSpell = book ? { ...copy, availability: "preparable", inSpellbook: true } : grantedSpell(copy, apply.spell, source, entry);
        build = bindSpell(build, owner, option, added, line, apply.spell, entry);
        const basis = apply.spell.spellGrant?.levelBasis ?? (CLASS_KINDS.includes(option.kind) ? "classLevel" : "characterLevel");
        const mark = pcSpellMark(added.id, line, apply.spell.level, basis, apply.spell.choice, apply.spell.branch);
        build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...origin.applied ?? [], mark] }));
        build = { ...build, spellSources: replaceWhere(build.spellSources, entry => entry.id === sourceId, entry => ({
          ...entry, ...(book ? { ritualFromSpellbook: true } : {}), spells: [...entry.spells, added],
        })) };
        break;
      }
      case "pool": {
        const { resource } = apply;
        // Reuse the manual pool's id so every feature and spell still points to the restored counter.
        const manual = pcManualClassPool(build, option, resource);
        const id = manual?.id ?? data.newId("pool") as PcManualPoolId;
        const restored: PcPoolDefinition = {
          id, label: resource.label, capacity: 0, scaling: { ...resource.capacity, ...(classId ? { classId } : {}) },
          source: pcCatalogOrigin(option), resourceKey: resource.key, recovery: resource.recovery,
        };
        build = { ...build, pools: manual ? build.pools.map(pool => pool === manual ? restored : pool) : [...build.pools, restored] };
        // A class resource belongs to the feature it is named after: Rages to Rage.
        const granted = new Set(option.references.map(reference => reference.option.id));
        const feature = ownerFeature(build, owner) ?? build.features.find(candidate => candidate.source.catalogId !== undefined
          && candidate.classId === classId && granted.has(candidate.source.catalogId)
          && (same(candidate.source.name, resource.label) || same(`${candidate.source.name}s`, resource.label)));
        build = { ...build, features: replaceWhere(build.features, candidate => candidate === feature && !candidate.poolIds?.includes(id),
          candidate => ({ ...candidate, poolIds: [...candidate.poolIds ?? [], id] })) };
      }
    }
  }
  // Ownership marks: fixed grants the option gave itself (`grant.`), the lines it does not own (`prior.`, `pcUnownedLines`),
  // and no `prior.` mark on a line applied now.
  const appliedLines = lines.filter(line => line.apply && !line.alreadyPresent);
  const applied = new Set(appliedLines.map(line => line.key));
  const marks = [...option.metadata.proficiencies ?? [], ...option.metadata.startingProficiencies ?? [], ...option.metadata.multiclassProficiencies ?? []]
    .flatMap(entry => entry.grantId && applied.has(fixedLineKey(option, entry)) ? [pcGrantMark({ ...entry, grantId: entry.grantId })] : []);
  marks.push(...rankMarks);
  if (owner && marks.length > 0) {
    build = updateOwnerOrigin(build, owner, origin => ({ ...origin, applied: [...new Set([...origin.applied ?? [], ...marks])] }));
  }
  if (owner) build = pcWithOwnershipMarks(build, owner, prior, appliedLines.filter(line => pcTrainingMark(line.apply) !== undefined));
  // The option's attunement limit and effects are its owner's while held (15, 08). An owner of another option is never
  // marked. Only a first link takes them from the catalog as it is now: an owner the stored build already held for this
  // option keeps what it accepted through an acquisition of other lines, and only an explicit refresh
  // (`refreshPcOrigin`) reconciles them, with its revision (08-R5). A speed line accepted here still sets its own mark.
  const heldBefore = owner !== undefined && data.stored != null && pcOriginAt(data.stored, owner)?.catalogId === option.id;
  if (owner && !heldBefore && pcOriginAt(build, owner)?.catalogId === option.id) {
    build = updateOwnerOrigin(build, owner, origin => pcWithOptionMarks(origin, option));
  }
  // A casting ability answered after the option's own spell source was made (its spells added before the answer) reaches
  // that source, which had none: with or without lines, so the answer alone repairs it. An ability the source holds stays.
  const answered = castingChoice && selectionsOf(castingChoice, selections).length > 0;
  const ability = (answered || option.metadata.spellGroups?.length) && !castsWithClass(option, classEntry()) ? castingAbility(option, spellAnswers, castingChoice) : undefined;
  if (ability) {
    build = { ...build, spellSources: replaceWhere(build.spellSources, source => ownSource(option, owner)(source) && (source.ability === undefined || !!option.metadata.spellGroups?.length),
      source => ({ ...source, ability })) };
  }
  // A species taken with its lineage, or given one by its answer here, records what the lineage replaces (14b). Only a
  // species new to the stored build had its increases decided here, never offering the replaced ones (14b-R7). A held
  // species replays an unchanged chain without effect: only an explicit refresh reads the catalog's edits (14b-R9).
  const lineageKey = option.kind === "species" ? option.choices.find(choice => choice.kind === "lineage")?.key : undefined;
  if (lineageKey !== undefined && selections?.some(answer => answer.key === lineageKey)) {
    const held = data.stored?.species?.catalogId === option.id ? data.stored : undefined;
    const ids = pcSpeciesLineageIds(option, build, selections);
    const before = held ? pcSpeciesLineageIds(option, held) : undefined;
    const changed = !before || before.length !== ids.length || before.some((id, at) => id !== ids[at]);
    const lineage = speciesLineage(option, build, selections, new Map([...context.options ?? [], ...data.options]));
    const offered = !held && lines.some(line => line.apply?.kind === "abilityIncrease" && line.apply.mark.startsWith("fixed."));
    if (changed && lineage.known) ({ build, entity } = pcWithLineageReplacement({ build, entity }, option, lineage.details, offered));
  }
  if (owner && option.metadata.spellGroups?.length) {
    const displaced = pcDisplacedBranchKeys(option, selectedBranches(option, context));
    const keep = (answer: PcFeatureChoice) => !displaced.has(answer.key);
    if (isPcBuildOriginRef(owner)) build = pcWithoutOriginAnswers(build, owner, displaced);
    else build = { ...build, features: replaceWhere(build.features, feature => `feature:${feature.id}` === owner,
      feature => ({ ...feature, choices: feature.choices.filter(keep) })) };
  }
  if (owner && (option.metadata.spellGroups?.length || option.choices.some(isPcBookChoice))) {
    build = pcReconcileSpellGrants(context.build, build);
  }
  return pcReconcileTraits(context.build, { build: linkCosts(context.build, withoutLostPoolLinks(context.build, build)), entity });
}

// ─── Refreshing an origin ─────────────────────────────────────────────────────

/** An origin at its option's current version. What the build keeps beside the link stays: the applied marks, a background's custom parts, whose effects the build still holds, and the stored answers. */
const refreshedOrigin = (option: PcCatalogOptionDetail, { applied, custom }: PcOrigin): PcOrigin =>
  ({ ...pcCatalogOrigin(option), ...(applied ? { applied } : {}), ...(custom ? { custom } : {}) });

/** A held class, subclass, species or background at its option's current version, with its stored answers or the ones that still fit (`choices`). */
const refreshedBuildOrigin = (option: PcCatalogOptionDetail, origin: PcBuildOrigin, choices?: PcFeatureChoice[]): PcBuildOrigin =>
  pcWithOptionMarks({ ...refreshedOrigin(option, origin), catalogId: option.id, choices: origin.catalogId === undefined ? [] : choices ?? origin.choices }, option);

/** The player's own text stays in `paragraphs`, beside the new acquired text. */
function refreshedFeature(feature: PcFeature, option: PcCatalogOptionDetail, choices: PcFeatureChoice[]): PcFeature {
  const acquired = pcCatalogParagraphs(option);
  return {
    ...feature, choices, source: pcWithFeatureMarks(refreshedOrigin(option, feature.source), option),
    name: feature.name === feature.source.name ? option.name : feature.name,
    ...(feature.sourceParagraphs ? { sourceParagraphs: acquired } : { paragraphs: acquired }),
  };
}

/**
 * One origin at its option's current version: its text, and for a class its Hit Die and casting. The
 * option's pools and spell sources follow, except those tied to another class. A pool the player made
 * manual keeps its number. `choices` are the feature's or the class's, subclass's, species' or background's
 * answers that still fit (02-R5). Undefined when the origin does not link this option.
 */
export function refreshPcOrigin(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, choices?: PcFeatureChoice[]): PcBuild | undefined {
  const refreshed = refreshedPcOrigin(build, ref, option, choices);
  // A refresh that drops the selected formula from its last owner clears the selection with it.
  return refreshed && pcWithoutLostArmorFormula(build, refreshed);
}

function refreshedPcOrigin(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, choices?: PcFeatureChoice[]): PcBuild | undefined {
  const updated = refreshSnapshot(build, ref, option, choices);
  if (!updated) return undefined;
  const owner = pcTrainingOwners(updated).find(candidate => candidate.ref === ref);
  if (!owner) return updated;
  const { classId, featureId, selections } = owner;
  const marks = pcSpellMarks(owner.origin);
  if (!marks.length) return updated;
  const entry = updated.classes.find(row => row.id === classId);
  const characterLevel = Math.max(1, updated.classes.reduce((sum, row) => sum + row.level, 0));
  const { lines } = resolveAcquirePlan(option, { build: updated, classId, featureId, characterLevel, selections, answered: true });
  const offers = new Map(lines.flatMap(({ key, apply }) => apply?.kind === "spell" ? [[spellLine(key, apply.spell), apply.spell] as const] : []));
  const ability = castingAbility(option, selections, selectedCastingChoice(option, pcSelectedBranches(option, selections)));
  let next = updated;
  const retained = new Map<string, string>();
  const spellSources = updated.spellSources.map(source => {
    const spells = source.spells.map(spell => {
      const mark = marks.find(candidate => candidate.id === spell.id);
      if (!mark || mark.line === "level" || mark.line === "fixed") return spell;
      if (mark.line === "book") {
        const choice = option.choices.find(candidate => pcSpellKey(candidate.key) === mark.choice);
        if (entry && isPcBookChoice(choice) && pcBookRankFits(entry, choice, spell.level)) {
          retained.set(mark.mark, pcSpellMark(spell.id, "book", choice.level, "classLevel", choice.key));
        }
        return spell;
      }
      const offer = offers.get(mark.line);
      if (!offer) return spell;
      const basis = offer.spellGrant?.levelBasis ?? (CLASS_KINDS.includes(option.kind) ? "classLevel" : "characterLevel");
      retained.set(mark.mark, pcSpellMark(spell.id, mark.line, offer.level, basis, offer.choice, offer.branch));
      const copy = { ...spell };
      delete copy.freeUsePoolId;
      delete copy.withSlot;
      delete copy.ability;
      delete copy.binding;
      const refreshed = grantedSpell(copy, offer, source, entry);
      next = bindSpell(next, ref, option, refreshed, mark.line, offer, entry);
      return refreshed;
    });
    return { ...source, spells, ...(ownSource(option, ref)(source) ? { ability } : {}) };
  });
  const old = new Set(marks.filter(mark => mark.line !== "level" && mark.line !== "fixed").map(mark => mark.mark));
  next = updateOwnerOrigin({ ...next, spellSources }, ref, origin => ({
    ...origin, applied: origin.applied?.flatMap(mark => old.has(mark) ? retained.get(mark) ?? [] : mark),
  }));
  return pcReconcileSpellGrants(build, next);
}

function refreshSnapshot(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, choices?: PcFeatureChoice[]): PcBuild | undefined {
  if (pcOriginAt(build, ref)?.catalogId !== option.id) return undefined;
  const granted = pcPicksNowGranted(build, ref, option);
  const { kind, id } = parsePcOriginRef(ref);
  const { metadata } = option;
  const classId = kind === "class" || kind === "subclass" ? id : ownerFeature(build, ref)?.classId;
  const single = kind === "pool" || kind === "spellSource";
  const follows = (linked: PcClassId | undefined) => linked === undefined || classId === undefined || linked === classId;

  const obsolete = new Set<string>();
  const pools = build.pools.map(pool => {
    // Refresh a spell allowance with its owning line below. Other copies of this option
    // keep their own payment rules and revision until explicitly refreshed.
    if (pool.id.startsWith(PC_SPELL_POOL)) return pool;
    if (pool.source.catalogId !== option.id || (single ? kind !== "pool" || pool.id !== id : !follows(pool.scaling?.classId))) return pool;
    const source = refreshedOrigin(option, pool.source);
    const resource = metadata.resources?.find(entry => entry.key === pool.resourceKey);
    if (!resource && pool.scaling && pool.resourceKey !== undefined) obsolete.add(pool.id);
    if (!resource || !pool.scaling) return { ...pool, source };
    const owner = pool.scaling.classId ?? classId as PcClassId | undefined ?? owningClass(option, { build })?.id;
    if ("by" in resource.capacity && resource.capacity.by === "classLevel" && !owner) return { ...pool, source };
    return { ...pool, source, scaling: { ...resource.capacity, ...(owner ? { classId: owner } : {}) }, recovery: resource.recovery };
  });
  const ability = metadata.spellcasting?.ability ?? abilityOf(metadata.spellcastingAbility);
  const spellSources = build.spellSources.map(source => {
    if (kind === "feature" && source.featureId !== id) return source;
    if (source.origin.catalogId !== option.id || (single ? kind !== "spellSource" || source.id !== id : !follows(source.classId))) return source;
    return { ...source, origin: refreshedOrigin(option, source.origin), ...(ability && source.classId === undefined ? { ability } : {}) };
  });
  const next = withoutPoolLinks({ ...build, pools: pools.filter(pool => !obsolete.has(pool.id)), spellSources }, obsolete);
  if (single) return next;
  const withClasses = (classes: PcClass[]): PcBuild => {
    const refreshed = withPicksAsGrants({ ...next, classes }, ref, granted);
    return linkCosts(build, withoutLostPoolLinks(build, refreshed));
  };
  switch (kind) {
    case "class":
      return withClasses(replaceWhere(build.classes, entry => entry.id === id, entry => {
        const refreshed = { ...entry, origin: refreshedBuildOrigin(option, entry.origin, choices), hitDie: metadata.hitDie?.faces ?? entry.hitDie };
        return !metadata.spellcasting && castsBySubclassName(entry) ? refreshed : withRules(refreshed, "spellcasting", metadata.spellcasting, metadata);
      }));
    case "subclass":
      return withClasses(replaceWhere(build.classes, entry => entry.id === id, entry => {
        // Checked under the old name, which can be what makes an older build cast.
        const keepsTables = !entry.rules && (!metadata.spellcasting || isCaster(withoutSubclass(entry)));
        const subclass = entry.subclass && refreshedBuildOrigin(option, entry.subclass, choices);
        return keepsTables ? { ...entry, subclass } : withRules({ ...entry, subclass }, "subclassSpellcasting", metadata.spellcasting);
      }));
    case "species":
    case "background": {
      const held = build[kind];
      return held ? { ...next, [kind]: refreshedBuildOrigin(option, held, choices) } : next;
    }
    default: {
      // A feature refreshed to maximum HP per class level follows the one class holding its parent, as a direct add does.
      const follows = classId === undefined && metadata.hitPointBonus?.by === "class" ? owningClass(option, { build })?.id : undefined;
      return linkCosts(build, { ...next, features: replaceWhere(next.features, feature => feature.id === id,
        feature => ({ ...refreshedFeature(feature, option, choices ?? feature.choices), ...(follows !== undefined ? { classId: follows } : {}) })) });
    }
  }
}

// ─── Removing a class ─────────────────────────────────────────────────────────

/**
 * Removing a feature or untracking a hidden cost can omit its last linked pool. The class, its subclass, a feature still
 * granting it on that class, or the species still owns it.
 */
function keepConsumedPools(previous: PcBuild, next: PcBuild): PcBuild {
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

/**
 * Settles what a removed class leaves behind, so the build stays valid. Uses acquired with the class (or
 * with a subclass or class option replaced in place) go with it. Uses the player made keep their last
 * maximum as a manual number, spell sources keep their spells, and both they and features lose the class
 * link. Links to
 * the pools that went, also built-in ones such as spell slots, are dropped.
 */
/**
 * The build without a selected catalog armor formula whose last granting owner left between `previous` and `next`
 * (catalog-vitals design §4): the save that removes the owner clears it, so no later save is refused for it. A typed
 * option's ID, a formula still granted, and an ID `previous` never granted (refused by `validatePcBuild`) stay.
 */
export function pcWithoutLostArmorFormula(previous: PcBuild | null, next: PcBuild): PcBuild {
  const id = next.armor.selectedId;
  if (!previous || id === undefined || next.armor.options.some(option => option.id === id)) return next;
  const grants = (build: PcBuild) => pcVitalEffects(build).armor?.some(entry => entry.id === id) ?? false;
  if (grants(next) || !grants(previous)) return next;
  const armor = { ...next.armor };
  delete armor.selectedId;
  return { ...next, armor };
}

export function detachRemovedClasses(previous: PcBuild | null, next: PcBuild, entity: DnD5eEntityDetails): PcBuild {
  // Settle direct Compendium links after restoring omitted counters, even on saves without acquire requests.
  // A provider the save removed takes its pool and every link to it, also a borrower's (catalog-resource-costs §3).
  next = previous ? withoutRetiredPools(previous, keepConsumedPools(previous, withoutSubmittedSharedLinks(previous, next))) : next;
  next = pcWithoutLostArmorFormula(previous, linkCosts(previous, next));
  if (!previous) return next;
  const current = new Map(next.classes.map(entry => [entry.id, entry]));
  const before = new Map(previous.classes.map(entry => [entry.id, entry]));
  const isGone = (classId: PcClassId | undefined) => classId !== undefined && before.has(classId) && !current.has(classId);
  const isReplaced = ({ scaling, source }: PcPoolDefinition) => {
    const [was, now] = scaling?.classId ? [before.get(scaling.classId), current.get(scaling.classId)] : [];
    const links = (entry: PcClass | undefined) => source.catalogId !== undefined
      && [entry?.origin.catalogId, entry?.subclass?.catalogId].includes(source.catalogId);
    return now !== undefined && links(was) && !links(now);
  };
  const removed = new Set<string>(next.pools
    .filter(pool => pool.resourceKey !== undefined && (isGone(pool.scaling?.classId) || isReplaced(pool))).map(pool => pool.id));
  const classGone = previous.classes.some(entry => isGone(entry.id));
  if (removed.size === 0 && !classGone) return next;

  const detached = next.pools.some(pool => !removed.has(pool.id) && isGone(pool.scaling?.classId));
  const capacities = detached ? new Map(calculatePcSheet(entity, previous, initialPcPlayState()).pools.map(pool => [pool.id, pool.capacity])) : undefined;
  const settled = {
    ...next,
    pools: next.pools.filter(pool => !removed.has(pool.id)).map(pool => {
      if (!isGone(pool.scaling?.classId)) return pool;
      const manual = { ...pool, capacity: capacities?.get(pool.id) ?? pool.capacity };
      delete manual.scaling;
      return manual;
    }),
    spellSources: next.spellSources.map(source => {
      if (!isGone(source.classId)) return source;
      const unlinked = { ...source };
      delete unlinked.classId;
      return unlinked;
    }),
    features: next.features.map(feature => {
      if (!isGone(feature.classId)) return feature;
      const unlinked = { ...feature };
      delete unlinked.classId;
      return unlinked;
    }),
  };
  return withoutPoolLinks(settled, new Set([...removed, ...(classGone ? lostBuiltInPools(previous, next) : [])]));
}

// ─── A background's custom parts ──────────────────────────────────────────────

/** The background an origin is again: the same Compendium entry, or the same typed name. */
const sameBackground = (a: PcOrigin | undefined, b: PcOrigin | undefined) => a !== undefined && b !== undefined
  && (a.catalogId !== undefined || b.catalogId !== undefined ? a.catalogId === b.catalogId : same(a.name, b.name));

const clampScore = (score: number) => Math.min(30, Math.max(1, score));

/**
 * A feature with what only it owns: the spell sources it grants and manual pools nothing else refers to
 * (the shared twin of the sheet's own removal, for a part the save takes away).
 */
export function withoutFeature(build: PcBuild, id: PcFeatureId): PcBuild {
  const feature = build.features.find(entry => entry.id === id);
  if (!feature) return build;
  const features = build.features.filter(entry => entry.id !== id);
  // Only legacy lists go wholesale. Reconciliation removes individual grants on the others.
  const marked = pcSpellMarks(feature.source).length > 0;
  const gone = new Set(build.spellSources.filter(source => !marked && source.featureId === id && !source.spells.some(protectedSpell))
    .map(source => source.id));
  const spellSources = build.spellSources.filter(source => !gone.has(source.id));
  const attacks = build.attacks
    .filter(attack => attack.roll.kind !== "spell" || !gone.has(attack.roll.sourceId))
    .map(attack => attack.featureId === id ? { ...attack, featureId: undefined } : attack);
  const used = new Set<string>([...features.flatMap(entry => entry.poolIds ?? []),
    ...spellSources.flatMap(source => source.spells.flatMap(spell => spell.freeUsePoolId ? [spell.freeUsePoolId] : []))]);
  const borrowed = pcCostPools(build, feature);
  const owned = new Set<string>(feature.poolIds?.filter(id => !borrowed.has(id)) ?? []);
  const next = { ...build, features, spellSources, attacks, pools: build.pools.filter(pool => !owned.has(pool.id) || used.has(pool.id)) };
  return pcReconcileSpellGrants(build, withoutRetiredPools(build, keepConsumedPools(build, next)));
}

/**
 * The skills and tools a build's other held sources give, besides its background (p4e-R3): what a background's
 * part may not take away when it goes. A class, subclass or species keeps no answers to its choices, only the
 * skills and tools they gave, so each such choice is kept as its list and count: as many of its values stay
 * held as it asks.
 */
export interface PcOtherGrants {
  /** Given outright by another held option, or picked in a choice a held feature keeps. */
  skills: ReadonlySet<PcSkill>;
  tools: readonly string[];
  choices: readonly { skills?: readonly PcSkill[]; tools?: readonly string[]; count: number }[];
}

export const NO_OTHER_GRANTS: PcOtherGrants = { skills: new Set(), tools: [], choices: [] };

/** The catalog options `pcOtherGrants` reads: every held class, subclass, species and catalog feature but the background. */
export function pcOtherGrantIds(build: PcBuild): number[] {
  const ids = [
    ...build.classes.flatMap(entry => [entry.origin.catalogId, entry.subclass?.catalogId]), build.species?.catalogId,
    ...build.features.map(feature => feature.source.catalogId),
  ];
  return [...new Set(ids.filter((id): id is number => id !== undefined && id !== build.background?.catalogId))];
}

/** What the build's other held sources give in skills and tools, from their options (`pcOtherGrantIds`); one not read gives nothing. */
export function pcOtherGrants(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcOtherGrants {
  const skills = new Set<PcSkill>();
  const tools: string[] = [];
  const choices: PcOtherGrants["choices"][number][] = [];
  const characterLevel = build.classes.reduce((sum, entry) => sum + entry.level, 0);
  const fixed = (list: readonly PcCatalogProficiency[] | undefined) => list?.forEach(({ kind, value, label }) => {
    const skill = kind === "skill" ? skillOf(value) : undefined;
    if (skill) skills.add(skill);
    else if (kind === "tool") tools.push(label);
  });
  const asked = (option: PcCatalogOptionDetail, classId?: PcClassId) => {
    for (const choice of pcAcquireChoices(option, { build, classId, characterLevel })) {
      if (choice.kind === "skill") {
        const values = choice.values.length > 0 ? choice.values.flatMap(value => skillOf(value.value) ?? skillOf(value.label) ?? []) : Object.keys(PC_SKILL_ABILITIES) as PcSkill[];
        choices.push({ skills: values, count: choice.count });
      } else if (choice.kind === "proficiency") {
        // A mixed pick (Skilled) can keep a skill or a tool; each value counts in its own destination.
        const offered = choice.values.flatMap(value => valueCategory(choice, value) === "skill" ? skillOf(value.value) ?? [] : []);
        const instruments = choice.values.flatMap(value => valueCategory(choice, value) === "tool" ? [value.label] : []);
        if (offered.length > 0 || instruments.length > 0) {
          choices.push({ ...(offered.length ? { skills: offered } : {}), ...(instruments.length ? { tools: instruments } : {}), count: choice.count });
        }
      }
    }
  };
  for (const entry of build.classes) {
    const own = entry.origin.catalogId === undefined ? undefined : options.get(entry.origin.catalogId);
    if (own) {
      fixed(isStartingClass(own, build, entry) ? own.metadata.startingProficiencies : own.metadata.multiclassProficiencies);
      fixed(own.metadata.proficiencies);
      asked(own, entry.id);
    }
    const subclass = entry.subclass?.catalogId === undefined ? undefined : options.get(entry.subclass.catalogId);
    if (subclass) {
      fixed(subclass.metadata.proficiencies);
      asked(subclass, entry.id);
    }
  }
  const species = build.species?.catalogId === undefined ? undefined : options.get(build.species.catalogId);
  if (species) {
    fixed(species.metadata.proficiencies);
    asked(species);
  }
  for (const feature of build.features) {
    const option = feature.source.catalogId === undefined || feature.source.catalogId === build.background?.catalogId ? undefined : options.get(feature.source.catalogId);
    if (!option) continue;
    fixed(option.metadata.proficiencies);
    for (const answer of feature.choices) {
      const choice = option.choices.find(entry => entry.key === answer.key);
      for (const pick of answer.selections) {
        const value = choice?.kind === "proficiency" ? choice.values.find(entry => entry.value === pick.key) ?? { value: pick.key } : undefined;
        const category = choice?.kind === "skill" ? "skill" : choice && value ? valueCategory(choice, value) : undefined;
        const skill = category === "skill" ? skillOf(pick.key) ?? skillOf(pick.label) : undefined;
        if (skill) skills.add(skill);
        else if (category === "tool") tools.push(pick.label);
      }
    }
  }
  return { skills, tools, choices };
}

const holdsSkill = (build: PcBuild, skill: PcSkill) => ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? "");
const holdsTool = (build: PcBuild, tool: string) => build.training.tools.some(known => same(known, tool));

/** Whether another held source still gives a skill or tool, so taking it away would take theirs. */
function givenElsewhere(build: PcBuild, others: PcOtherGrants, what: { skill: PcSkill } | { tool: string }): boolean {
  if ("skill" in what) {
    return others.skills.has(what.skill) || others.choices.some(choice => choice.skills?.includes(what.skill)
      && choice.skills.filter(skill => skill !== what.skill && holdsSkill(build, skill)).length < choice.count);
  }
  return others.tools.some(tool => same(tool, what.tool)) || others.choices.some(choice => choice.tools?.some(tool => same(tool, what.tool))
    && choice.tools.filter(tool => !same(tool, what.tool) && holdsTool(build, tool)).length < choice.count);
}

const withSkill = (build: PcBuild, skill: PcSkill, held: boolean, others: PcOtherGrants = NO_OTHER_GRANTS): PcBuild => {
  const rank = build.skills[skill]?.rank;
  if (held ? rank === "proficient" || rank === "expertise" : rank !== "proficient") return build;
  if (!held && givenElsewhere(build, others, { skill })) return build;
  return { ...build, skills: { ...build.skills, [skill]: { ...build.skills[skill], rank: held ? "proficient" : "none" } } };
};
const withoutTool = (build: PcBuild, tool: string, others: PcOtherGrants): PcBuild => {
  const at = build.training.tools.findIndex(known => same(known, tool));
  if (at < 0 || givenElsewhere(build, others, { tool })) return build;
  return { ...build, training: { ...build.training, tools: build.training.tools.filter((_, index) => index !== at) } };
};
const withTool = (build: PcBuild, tool: string): PcBuild =>
  build.training.tools.some(known => same(known, tool)) ? build : { ...build, training: { ...build.training, tools: [...build.training.tools, tool] } };

/** `choice.<key>.<value>` of one of these choices. */
const markOf = (mark: string, keys: ReadonlySet<string>) => [...keys].some(key => mark.startsWith(`choice.${key}.`));

/**
 * The increase each of a background's standard ability marks stands for (`fixed.<ability>`, `choice.<key>.<ability>`),
 * as the sheet reads them: a split gives its weights in the order the abilities were chosen.
 */
function standardIncreases(origin: PcOrigin, option: PcCatalogOptionDetail): { mark: string; ability: PcAbility; amount: number }[] {
  const marks = origin.applied ?? [];
  return marks.flatMap(mark => {
    const fixed = /^fixed\.(\w+)$/.exec(mark);
    if (fixed) {
      const ability = abilityOf(fixed[1]);
      // Less what a lineage replaced and what another alternative holds (14b).
      const replaced = new Set(marks.flatMap(entry => replacedMark(entry)?.id ?? []));
      const selected = pcSelectedBranches(option, [], origin.choices ?? []);
      const ids = pcParentGrants(option).increases;
      const amount = (option.metadata.abilityIncreases ?? []).reduce((sum, entry, index) => abilityOf(entry.ability) === ability
        && inSelected(selected)(entry) && !(ids.length === option.metadata.abilityIncreases?.length && replaced.has(ids[index].id)) ? sum + entry.amount : sum, 0);
      return ability ? [{ mark, ability, amount }] : [];
    }
    const picked = /^choice\.(.+)\.(\w+)$/.exec(mark);
    const choice = picked ? option.choices.find(entry => entry.key === picked[1]) : undefined;
    const ability = abilityOf(picked?.[2]);
    if (!picked || !ability || !choice || (choice.kind !== "weightedAbility" && (choice.kind !== "ability" || isCastingAbilityChoice(choice)))) return [];
    if (choice.kind !== "weightedAbility") return [{ mark, ability, amount: "amount" in choice ? choice.amount ?? 1 : 1 }];
    const ofChoice = marks.filter(entry => entry.startsWith(`choice.${picked[1]}.`));
    const weights = choice.distributions.find(distribution => distribution.length === ofChoice.length) ?? [];
    return [{ mark, ability, amount: weights[ofChoice.indexOf(mark)] ?? 1 }];
  });
}

/** A background's standard ability marks (`fixed.<ability>`, `choice.<key>.<ability>`), the ability each increased and by how much. */
export function pcStandardIncreaseMarks(origin: PcOrigin, option: PcCatalogOptionDetail): { mark: string; ability: PcAbility; amount: number }[] {
  return standardIncreases(origin, option);
}

/**
 * An option's fixed grants with a `grantId`, by the ownership mark applying them leaves (`grant.<grantId>=<identity>`)
 * and the one accepting them as a second claim leaves (`share.`, Q57).
 */
export function pcGrantMarks(option: PcCatalogOptionDetail): { mark: string; share: string; grant: PcCatalogProficiency }[] {
  const { metadata } = option;
  return [...metadata.proficiencies ?? [], ...metadata.startingProficiencies ?? [], ...metadata.multiclassProficiencies ?? []]
    .flatMap(grant => grant.grantId ? [{ mark: pcGrantMark({ ...grant, grantId: grant.grantId }), share: pcShareMark({ ...grant, grantId: grant.grantId }), grant }] : []);
}

/**
 * A background's custom parts, applied once as the difference from the stored build (design: one rule for
 * the save and its preview). Run by the server on every build save and by the client over its preview, both
 * with the build as sent: the scores sent (or held) are those before this save's custom change.
 *
 * - The same background as stored: what its custom parts were comes off and what they are goes on, so a
 *   part saved again adds nothing, one reset takes it off once, and one changed moves it.
 * - A part turned on replaces the standard part it held, given the background's `option`: the increases its
 *   marks stand for (marks dropped), its fixed skills and tools, its granted feat.
 * - A new background (none stored, or another one): its custom parts go on. What a replaced background
 *   added, custom parts included, is taken away by the caller that replaces it (`resolveChangePlan`,
 *   `withoutPcBackgroundCustom`), as its standard parts are.
 */
export function applyPcBackgroundCustom(
  stored: PcBuild | null, build: PcBuild, entity: PcAcquireEntity, option?: PcCatalogOptionDetail, others: PcOtherGrants = NO_OTHER_GRANTS,
): { build: PcBuild; entity: PcAcquireEntity } {
  const now = build.background;
  const again = sameBackground(stored?.background, now);
  const was: PcOriginCustom = again ? stored?.background?.custom ?? {} : {};
  const next: PcOriginCustom = now?.custom ?? {};
  let result = build;
  const delta = new Map<PcAbility, number>();
  const bump = (ability: PcAbility, amount: number) => delta.set(ability, (delta.get(ability) ?? 0) + amount);
  const standard = again && option?.id === now?.catalogId ? option : undefined;

  if (JSON.stringify(was.abilities ?? []) !== JSON.stringify(next.abilities ?? [])) {
    was.abilities?.forEach(({ ability, amount }) => bump(ability, -amount));
    next.abilities?.forEach(({ ability, amount }) => bump(ability, amount));
  }
  if (now && standard && next.abilities && !was.abilities) {
    const gone = standardIncreases(now, standard);
    gone.forEach(({ ability, amount }) => bump(ability, -amount));
    const marks = (now.applied ?? []).filter(mark => !gone.some(entry => entry.mark === mark));
    const background: PcBuildOrigin = { ...now, applied: marks };
    if (marks.length === 0) delete background.applied;
    result = { ...result, background };
  }

  // A skill or tool another held source still gives stays (`others`). A part saved again adds only what it did not
  // have before, so a skill or tool the player took away in Details stays away (p4e-R4).
  // Only the selected alternative of a group gave anything (14b-R5), and only what the background owns: a fixed grant or
  // pick it found held or declined (`prior.`) stays the character's own.
  const held = standard && now ? inSelected(pcSelectedBranches(standard, [], now.choices ?? [])) : () => true;
  const prior = pcPriorTraining(now);
  const owned = (entry: PcCatalogProficiency) => standard !== undefined && !prior.has(pcLineMark(fixedLineKey(standard, entry)));
  const ownedPick = (key: string, pick: string) => ![...prior].some(mark => mark.endsWith(`:choice.${key}.${pick}`));
  if (standard && next.skills && !was.skills) {
    for (const entry of (standard.metadata.proficiencies ?? []).filter(held)) {
      const skill = skillOf(entry.value);
      if (entry.kind === "skill" && skill && owned(entry)) result = withSkill(result, skill, false, others);
    }
  }
  for (const skill of was.skills ?? []) if (!next.skills?.includes(skill)) result = withSkill(result, skill, false, others);
  for (const skill of next.skills ?? []) if (!was.skills?.includes(skill)) result = withSkill(result, skill, true);

  if (standard && next.tools && !was.tools) {
    for (const entry of (standard.metadata.proficiencies ?? []).filter(held)) if (entry.kind === "tool" && owned(entry)) result = withoutTool(result, entry.label, others);
    const choices = standard.choices.filter(choice => isPcToolChoice(choice) && held(choice));
    for (const choice of choices) {
      if (choice.kind !== "proficiency") continue;
      // Only the picks its stored answer names go, none another source needs; an unanswered choice gave nothing (14b-R5).
      for (const pick of now?.choices?.find(entry => entry.key === choice.key)?.selections ?? []) {
        const value = choice.values.find(entry => entry.value === pick.key);
        if (value && ownedPick(choice.key, pick.key)) result = withoutTool(result, value.label, others);
      }
    }
    const keys = new Set(choices.map(choice => choice.key));
    const background = result.background;
    if (background?.applied?.some(mark => markOf(mark, keys))) {
      const marks = background.applied.filter(mark => !markOf(mark, keys));
      const kept: PcBuildOrigin = { ...background, applied: marks };
      if (marks.length === 0) delete kept.applied;
      result = { ...result, background: kept };
    }
  }
  for (const tool of was.tools ?? []) if (!next.tools?.some(entry => same(entry, tool))) result = withoutTool(result, tool, others);
  for (const tool of next.tools ?? []) if (!was.tools?.some(entry => same(entry, tool))) result = withTool(result, tool);

  if (standard && next.feat !== undefined && was.feat === undefined) {
    // A package's feat is a pick of its choice (14b-R6): only the copy the background took for it goes, never another copy.
    const picked = new Set(standard.choices.flatMap(choice => choice.branch !== undefined && "options" in choice ? choice.options.map(target => target.id) : []));
    const granted = standard.references.filter(reference => GIVEN.has(reference.relation) && reference.option.kind === "feat" && !picked.has(reference.option.id))
      .map(reference => reference.option.id);
    for (const id of granted) {
      const copy = result.features.find(feature => feature.source.catalogId === id && feature.id !== next.feat && feature.classId === undefined && !feature.from);
      if (copy) result = withoutFeature(result, copy.id);
    }
    for (const feature of result.features.filter(entry => entry.from?.ref === "background" && entry.id !== next.feat)) {
      const choice = standard.choices.find(entry => entry.key === feature.from!.choice);
      // A pick whose choice the campaign now hides is still the package's feat.
      const replaced = choice ? choice.branch !== undefined && pcReplacedByCustom(choice, next) : Boolean(standard.metadata.groups?.length) && feature.category === "feat";
      if (!replaced) continue;
      // One whose text the player changed stays as theirs, as a removal keeps it (design §1).
      result = feature.sourceParagraphs ? { ...result, features: replaceWhere(result.features, entry => entry.id === feature.id, entry => {
        const kept = { ...entry };
        delete kept.from;
        return kept;
      }) } : withoutFeature(result, feature.id);
    }
  }
  if (was.feat !== undefined && was.feat !== next.feat) result = withoutFeature(result, was.feat);

  if (delta.size === 0) return { build: result, entity };
  const abilityScores = { ...entity.abilityScores };
  delta.forEach((amount, ability) => { abilityScores[ability] = clampScore(abilityScores[ability] + amount); });
  return { build: result, entity: { ...entity, abilityScores } };
}

/** What a background gives outright. */
const GIVEN = new Set(["grant", "feature", "progression"]);

/**
 * The build and scores without the background's custom parts: what replacing the background (or linking a
 * typed one to the Compendium) takes away besides its standard parts. The background itself stays.
 */
export function withoutPcBackgroundCustom(
  build: PcBuild, entity: PcAcquireEntity, others: PcOtherGrants = NO_OTHER_GRANTS,
): { build: PcBuild; entity: PcAcquireEntity } {
  const background = build.background;
  if (!background?.custom) return { build, entity };
  const kept: PcBuildOrigin = { ...background };
  delete kept.custom;
  return applyPcBackgroundCustom(build, { ...build, background: kept }, entity, undefined, others);
}

/** Whether a save could take a skill or tool away for the background's custom parts: only then are the other sources read. */
export function pcBackgroundCustomTakes(stored: PcBuild | null, build: PcBuild): boolean {
  const was = sameBackground(stored?.background, build.background) ? stored?.background?.custom ?? {} : {};
  const next = build.background?.custom ?? {};
  return (next.skills !== undefined && was.skills === undefined) || (next.tools !== undefined && was.tools === undefined)
    || (was.skills ?? []).some(skill => !next.skills?.includes(skill)) || (was.tools ?? []).some(tool => !next.tools?.some(entry => same(entry, tool)));
}
