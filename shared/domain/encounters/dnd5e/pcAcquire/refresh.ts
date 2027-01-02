import { poolNeedsClass } from "../pcClassRules.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcBuildOrigin, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcOrigin, PcOriginRef, PcPoolDefinition, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { isPcBookChoice, PC_SPELL_POOL, pcBookRankFits, pcSpellKey, pcSpellMark, pcSpellMarks } from "../pcSpellGrants.js";
import { sameFavoredEnemyOffer } from "../pcRanger.js";
import { pcHeldPoolRule, pcRenamedPoolRule } from "../pcPoolRules.js";
import { pcVitalEffects } from "../pcVitals.js";
import { calculatePcSheet, initialPcPlayState } from "../pcSheet.js";
import {
  abilityOf, CLASS_KINDS, isPcOriginText, ownerFeature, owningClass, parsePcOriginRef, pcCatalogOrigin, pcIsAcquiredText, pcCatalogParagraphs, pcOriginAt, pcPickedFrom,
  pcTrainingOwners, pcWithoutPickLink, replaceWhere, same,
  updateOwnerOrigin,
} from "./origins.js";
import { pcValueFollowsClass } from "../pcFeatureValueMarks.js";
import { pcWithBranchEffects, pcWithOptionMarks } from "./marks.js";
import {
  joinSharedPools, keepConsumedPools, linkCosts, lostBuiltInPools, pcCostPools, pcWithFeatureMarks, refreshedSharedPool, releaseSharedPools, withoutLostPoolLinks, withoutPoolLinks, withoutRetiredPools,
  withoutSubmittedSharedLinks,
} from "./pools.js";
import { pcHidesSlotFeat, pcWithFeatSpellSlot } from "../pcFeatSpellSlot.js";
import { resolveAcquirePlan } from "./plan.js";
import {
  bindSpell, castingAbility, grantedSpell, isCaster, ownSource, PC_INITIATE_ABILITY, pcAdoptedSpellChoices, pcEditedScionCantrip, pcGivenBranch, pcGivenCopy,
  pcHeldFeatSources, pcReleaseScionPick, pcRetireScionCantrip, pcSlotFeats, SCION_LINE, selectedCastingChoice, spellLine, withRules,
} from "./casting.js";
import { pcSelectedBranches } from "./branches.js";
import { pcGoingClassFeatures } from "./classReplacements.js";
import { pcWithFeatHeirs } from "./sharedFeats.js";
import { pcHasLegacySpellList, pcPicksNowGranted, pcReconcileSpellGrants, protectedSpell, withPicksAsGrants } from "./grants.js";

// ─── Refreshing and removing ──────────────────────────────────────────────────

/** An origin at its option's current version. What the build keeps beside the link stays: the applied marks, a background's custom parts, whose effects the build still holds, and the stored answers. */
const refreshedOrigin = (option: PcCatalogOptionDetail, { applied, custom }: PcOrigin): PcOrigin =>
  ({ ...pcCatalogOrigin(option), ...(applied ? { applied } : {}), ...(custom ? { custom } : {}) });

/** A held class, subclass, species or background at its option's current version, with its stored answers or the ones that still fit (`choices`). */
const refreshedBuildOrigin = (option: PcCatalogOptionDetail, origin: PcBuildOrigin, choices?: PcFeatureChoice[]): PcBuildOrigin => {
  const answers = origin.catalogId === undefined ? [] : choices ?? origin.choices;
  return pcWithBranchEffects(pcWithOptionMarks({ ...refreshedOrigin(option, origin), catalogId: option.id, choices: answers }, option), option, answers);
};

/** The player's own text stays in `paragraphs`, beside the new acquired text, unless the option now says the same. */
function refreshedFeature(feature: PcFeature, option: PcCatalogOptionDetail, choices: PcFeatureChoice[]): PcFeature {
  const acquired = pcCatalogParagraphs(option);
  const { sourceParagraphs, ...held } = feature;
  const own = sourceParagraphs !== undefined && !pcIsAcquiredText(feature.paragraphs, acquired);
  return {
    ...held, choices, source: pcWithBranchEffects(pcWithFeatureMarks(refreshedOrigin(option, feature.source), option), option, choices),
    name: feature.name === feature.source.name ? option.name : feature.name,
    ...(own ? { sourceParagraphs: acquired } : { paragraphs: acquired }),
  };
}

/**
 * One origin at its option's current version: its text, and for a class its Hit Die and casting. The
 * option's pools and spell sources follow, except those tied to another class. A pool the player made
 * manual keeps its number. `choices` are the feature's or the class's, subclass's, species' or background's
 * answers that still fit (02-R5). `heldFeats` are the feats a feat's slot reads its table from (`pcHeldFeatSources`): with
 * all of them the table of a mark no longer held goes (C14-4-R2), else what the feat holds stays. `unlisted`
 * (`pcUnlistedSpells`) are spells a preview keeps for the save to settle. Undefined when the origin does not link this option.
 */
export function refreshPcOrigin(
  build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, choices?: PcFeatureChoice[], heldFeats?: ReadonlyMap<number, PcCatalogOptionDetail>,
  unlisted: readonly PcSpell[] = [], ranger?: PcSheet["ranger"],
): PcBuild | undefined {
  const refreshed = refreshedPcOrigin(build, ref, option, choices, heldFeats, unlisted, ranger);
  // A refresh that drops the selected formula from its last owner clears the selection with it.
  return refreshed && pcWithoutLostArmorFormula(build, withRuleNames(build, refreshed, ref));
}

/**
 * The held spells an origin was granted outright that its option's record no longer lists. A player's record leaves out a
 * spell the campaign cannot use, so there only the save can tell whether the option still grants one.
 */
export function pcUnlistedSpells(
  build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, heldFeats?: ReadonlyMap<number, PcCatalogOptionDetail>,
): PcSpell[] {
  if (option.metadata.psionicSorcery) return [];
  const listed = new Set([option, ...heldFeats?.values() ?? []].flatMap(({ metadata, choices }) => [
    ...(metadata.spellSuggestions ?? []).map(({ name }) => name.trim().toLowerCase()),
    ...choices.flatMap(choice => choice.kind === "spell" && choice.startsAs ? [choice.startsAs.name.trim().toLowerCase()] : []),
  ]));
  const granted = new Set(pcSpellMarks(pcOriginAt(build, ref))
    .filter(mark => !mark.choice && !["level", "fixed", "book"].includes(mark.line)).map(mark => mark.id));
  return build.spellSources.flatMap(source => source.spells.filter(spell => granted.has(spell.id) && !listed.has(spell.name.trim().toLowerCase())));
}

/**
 * A counter's rule names its earlier option as printed (a Greater Mark its Mark, `pcPoolRules.ts`). A GM's new name reaches
 * the counter with this Update, so the rules held on it follow (C14-2-R5), and an Update of the later option keeps the name
 * its counter has here.
 */
function withRuleNames(before: PcBuild, after: PcBuild, ref: PcOriginRef): PcBuild {
  const [was, now] = [pcOriginAt(before, ref), pcOriginAt(after, ref)];
  if (!was || !now) return after;
  const renamed = was.name !== now.name || was.book !== now.book;
  const names = new Set(after.pools.map(pool => JSON.stringify([pool.source.name, pool.source.book])));
  const ofRule = (mark: string) => {
    const rule = pcHeldPoolRule(mark)?.rule;
    return rule && "of" in rule ? { rule: { ...rule, of: undefined }, of: rule.of } : undefined;
  };
  const held = (was.applied ?? []).flatMap(mark => ofRule(mark) ?? []);
  const follow = (mark: string, own: boolean) => {
    const read = ofRule(mark);
    if (!read) return mark;
    const kept = own && !names.has(JSON.stringify([read.of.name, read.of.book]))
      ? held.find(entry => JSON.stringify(entry.rule) === JSON.stringify(read.rule) && names.has(JSON.stringify([entry.of.name, entry.of.book]))) : undefined;
    const next = kept ? pcRenamedPoolRule(mark, read.of, kept.of) : mark;
    return renamed ? pcRenamedPoolRule(next, was, now) : next;
  };
  return pcTrainingOwners(after).reduce((build, owner) => {
    const applied = owner.origin.applied?.map(mark => follow(mark, owner.ref === ref));
    return !applied || applied.every((mark, at) => mark === owner.origin.applied![at]) ? build : updateOwnerOrigin(build, owner.ref, origin => ({ ...origin, applied }));
  }, after);
}

/** Either Update can come first. Move the subclass's marked copy to its feature, leaving the spell in place
 * until the feature's review compares it with the selected branch. Keep source IDs, overrides and manual spells. */
function withScionCantrip(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail): PcBuild {
  const old = pcReleaseScionPick(build, ref, option);
  if (!old) return build;
  const { next, transfer, id } = old;
  // With no answered feature, retire the pick before normal refresh can clear the list's Intelligence.
  if (!transfer) return pcReconcileSpellGrants(build, pcRetireScionCantrip(next, id));
  const { feature, classId, alternativeId } = transfer;
  const grant = pcSpellMark(id, SCION_LINE, 3, "classLevel", undefined, { groupId: "dread-allegiance", alternativeId });
  return {
    ...next,
    features: replaceWhere(next.features, row => row === feature, row => ({
      ...row, classId, source: { ...row.source, applied: [...row.source.applied ?? [], grant] },
    })),
    spellSources: replaceWhere(next.spellSources, source => source.spells.some(spell => spell.id === id),
      source => ({ ...source, featureId: feature.id, origin: { ...feature.source, applied: undefined } })),
  };
}

function refreshedPcOrigin(
  build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, choices: PcFeatureChoice[] | undefined, heldFeats: ReadonlyMap<number, PcCatalogOptionDetail> | undefined,
  unlisted: readonly PcSpell[], ranger?: PcSheet["ranger"],
): PcBuild | undefined {
  const snapshot = refreshSnapshot(withScionCantrip(build, ref, option), ref, option, choices);
  if (!snapshot) return undefined;
  const { featSpellSlot } = option.metadata;
  const slotRead = featSpellSlot !== undefined && heldFeats !== undefined && !pcHidesSlotFeat(pcOriginAt(snapshot, ref)!)
    && pcHeldFeatSources(option, snapshot).every(id => heldFeats.has(id));
  let updated = !slotRead ? snapshot : updateOwnerOrigin(snapshot, ref, origin => pcWithFeatSpellSlot(origin, featSpellSlot.resourceKey,
    pcSlotFeats(option, { build: snapshot, options: heldFeats, characterLevel: 1 }).map(feat => feat.id)));
  const owner = pcTrainingOwners(updated).find(candidate => candidate.ref === ref);
  if (!owner) return updated;
  const { classId, featureId } = owner;
  let { selections } = owner;
  const marks = pcSpellMarks(owner.origin);
  if (!marks.length) return updated;
  const entry = updated.classes.find(row => row.id === classId);
  const characterLevel = Math.max(1, updated.classes.reduce((sum, row) => sum + row.level, 0));
  const limit = CLASS_KINDS.includes(option.kind) ? entry?.level ?? 0 : characterLevel;
  // Adopt old fixed spells that the new catalog revision moved into `startsAs` choices, keeping their local rows and IDs.
  const adopted = pcAdoptedSpellChoices(updated, ref, option)
    .filter(({ choice, spell }) => spell.spellId !== undefined && (choice.level === undefined || choice.level <= limit));
  if (adopted.length > 0) {
    selections = [...selections, ...adopted.map(({ choice, spell }): PcFeatureChoice => ({
      key: choice.key, selections: [{ key: "pick-1", label: spell.name, spellId: spell.spellId! }],
    }))];
    updated = ref.startsWith("feature:")
      ? { ...updated, features: replaceWhere(updated.features, feature => `feature:${feature.id}` === ref, feature => ({ ...feature, choices: selections })) }
      : updateOwnerOrigin(updated, ref, origin => ({ ...origin, choices: selections }));
  }
  const { lines } = resolveAcquirePlan(option, { build: updated, classId, featureId, characterLevel, selections, answered: true, ...(slotRead ? { options: heldFeats } : {}) });
  const offers = new Map(lines.flatMap(({ key, apply }) => apply?.kind === "spell" ? [[spellLine(key, apply.spell), apply.spell] as const] : []));
  const adoptedLines = new Map(adopted.flatMap(({ choice, mark, spell }) => {
    const found = [...offers].find(([, offer]) => offer.choice === choice.key && offer.spellId === spell.spellId);
    return found ? [[mark.id, found[0]] as const] : [];
  }));
  const ability = castingAbility(option, selections, selectedCastingChoice(option, pcSelectedBranches(option, selections)));
  // The spells of a feat's slot come from other held feats: they stay as they are unless each of those was read. Its ability stays.
  const fromOthers = (featSpellSlot !== undefined && !slotRead)
    // A follower with no answer: the feat it follows is not held or not shown, so what it gave stays until answered.
    || (option.choices.some(choice => choice.key === PC_INITIATE_ABILITY) && !selections.some(answer => answer.key === PC_INITIATE_ABILITY));
  let next = updated;
  const retained = new Map<string, string>();
  const spellSources = updated.spellSources.map(source => {
    const spells = source.spells.map(spell => {
      const mark = marks.find(candidate => candidate.id === spell.id);
      if (!mark || mark.line === "level" || (mark.line === "fixed" && !adoptedLines.has(mark.id))) return spell;
      if (mark.line === "book") {
        const choice = option.choices.find(candidate => pcSpellKey(candidate.key) === mark.choice);
        if (entry && isPcBookChoice(choice) && pcBookRankFits(entry, choice, spell.level)) {
          retained.set(mark.mark, pcSpellMark(spell.id, "book", choice.level, "classLevel", choice.key));
        }
        return spell;
      }
      // Adopt a matching old cantrip or fixed starting spell under its new line without replacing its ID or the player's edits.
      let line = mark.line === SCION_LINE
        ? [...offers].find(([, offer]) => offer.branch?.groupId === "dread-allegiance" && same(offer.name, spell.name))?.[0] ?? mark.line
        : adoptedLines.get(mark.id) ?? mark.line;
      // A GM rename updates both spell references, leaving the held award under its old key.
      // Match the current suggestion only after the server identifies this exact printed copy.
      const favored = option.kind === "class" && ranger?.marks.some(row => row.sourceId === source.id && row.spellId === spell.id);
      if (favored && !offers.has(line)) {
        const matches = [...offers].filter(([, offer]) => sameFavoredEnemyOffer(offer, spell));
        if (matches.length === 1) line = matches[0][0];
      }
      const offer = offers.get(line);
      if (!offer) {
        if (fromOthers || unlisted.some(({ id }) => id === spell.id)) retained.set(mark.mark, mark.mark);
        else if (mark.line === SCION_LINE) return pcEditedScionCantrip(spell);
        return spell;
      }
      const basis = offer.spellGrant?.levelBasis ?? (CLASS_KINDS.includes(option.kind) ? "classLevel" : "characterLevel");
      retained.set(mark.mark, pcSpellMark(spell.id, line, offer.level, basis, offer.choice, pcGivenBranch(option, ref, offer.branch)));
      const copy = { ...spell };
      // A pre-existing manual payment on the fixed mark still belongs to the player.
      const manual = spell.freeUsePoolId && !spell.freeUsePoolId.startsWith(PC_SPELL_POOL) && !spell.binding;
      if (!manual || !favored || offer.spellGrant?.terms || offer.spellGrant?.daily) {
        delete copy.freeUsePoolId;
      }
      delete copy.withSlot;
      delete copy.castLevel;
      delete copy.castTerms;
      delete copy.ability;
      delete copy.binding;
      const refreshed = grantedSpell(copy, offer, source, entry);
      next = bindSpell(next, ref, option, refreshed, line, offer, entry);
      return refreshed;
    });
    return { ...source, spells, ...(ownSource(option, ref)(source) && (ability || !(fromOthers || featSpellSlot)) ? { ability } : {}) };
  });
  // A school's named cantrip stays as it was when no line grants it now: another package answered, or a grant from before them.
  const given = new Set(pcGivenCopy(option, updated, ref));
  const old = new Set(marks.filter(mark => mark.line !== "level" && (mark.line !== "fixed" || adoptedLines.has(mark.id)) && (retained.has(mark.mark) || !given.has(mark.id)))
    .map(mark => mark.mark));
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
    const resource = metadata.resources?.find(entry => entry.key === pool.resourceKey);
    const shared = kind === "class" && id !== undefined ? refreshedSharedPool(build, pool, id, resource) : undefined;
    if (shared) return shared.source.catalogId === option.id ? { ...shared, source: refreshedOrigin(option, shared.source), recovery: resource?.recovery ?? shared.recovery } : shared;
    if (pool.source.catalogId !== option.id || (single ? kind !== "pool" || pool.id !== id : !follows(pool.scaling?.classId))) return pool;
    const source = refreshedOrigin(option, pool.source);
    if (!resource && pool.scaling && pool.resourceKey !== undefined) obsolete.add(pool.id);
    if (!resource || !pool.scaling) return { ...pool, source };
    const owner = pool.scaling.classId ?? classId as PcClassId | undefined ?? owningClass(option, { build })?.id;
    if (poolNeedsClass(resource.capacity) && !owner) return { ...pool, source };
    return { ...pool, source, scaling: {
      ...resource.capacity, ...(owner ? { classId: owner } : {}),
      ...(pool.scaling.sharers && "acrossClasses" in resource.capacity ? { sharers: pool.scaling.sharers } : {}),
    }, recovery: resource.recovery };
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
    return linkCosts(build, joinSharedPools(withoutLostPoolLinks(build, refreshed)));
  };
  switch (kind) {
    case "class":
      return withClasses(replaceWhere(build.classes, entry => entry.id === id, entry => {
        const refreshed = { ...entry, origin: refreshedBuildOrigin(option, entry.origin, choices), hitDie: metadata.hitDie?.faces ?? entry.hitDie };
        return withRules(refreshed, "spellcasting", metadata.spellcasting, metadata);
      }));
    case "subclass": {
      const updated = withClasses(replaceWhere(build.classes, entry => entry.id === id, entry => {
        const keepsOverrides = !entry.rules && (!metadata.spellcasting || isCaster(entry));
        const subclass = entry.subclass && refreshedBuildOrigin(option, entry.subclass, choices);
        return keepsOverrides ? { ...entry, subclass } : withRules({ ...entry, subclass }, "subclassSpellcasting", metadata.spellcasting);
      }));
      // A class feature this update says the subclass replaces goes, with its line in the preview.
      return withoutReplacedClassFeatures(updated, id as PcClassId, option);
    }
    case "species":
    case "background": {
      const held = build[kind];
      if (!held) return next;
      // The entry that shows its text follows it.
      const features = replaceWhere(next.features, feature => feature.source.catalogId === option.id && isPcOriginText(build, feature),
        feature => ({ ...refreshedFeature(feature, option, []), source: pcCatalogOrigin(option) }));
      return { ...next, features, [kind]: refreshedBuildOrigin(option, held, choices) };
    }
    default: {
      // A feature refreshed to maximum HP, dice or values, attacks per action or spell slot prices by class level, or to
      // a use, follows the one class holding its parent, as a direct add does.
      const byClass = metadata.hitPointBonus?.by === "class" || metadata.attacksByLevel?.length || metadata.slotConversion || metadata.useRestores?.length || metadata.pactRecovery || metadata.psionicSorcery
        || metadata.featureDice?.length || metadata.featureValues?.some(pcValueFollowsClass) || metadata.uses?.length;
      const follows = classId === undefined && byClass ? owningClass(option, { build })?.id : undefined;
      return linkCosts(build, { ...next, features: replaceWhere(next.features, feature => feature.id === id,
        feature => ({ ...refreshedFeature(feature, option, choices ?? feature.choices), ...(follows !== undefined ? { classId: follows } : {}) })) });
    }
  }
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
  if (previous) next = releaseSharedPools(previous, next);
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

/** `build` without the class features `subclass` takes the place of (`pcGoingClassFeatures`), and their display settings. */
export function withoutReplacedClassFeatures(build: PcBuild, classId: PcClassId, subclass: PcCatalogOptionDetail): PcBuild {
  const going = pcGoingClassFeatures(build, classId, subclass);
  const removed = new Set<string>(going.flatMap(({ id }) => [id, ...pcPickedFrom(build, id).gone.map(feature => feature.id)]));
  return relinkFeaturePreferences(going.reduce((next, feature) => withoutFeature(next, feature.id), build), removed);
}

/** Apply moves in one pass over the original keys. A stale destination never wins over a moved preference. */
export function relinkFeaturePreferences(build: PcBuild, removed: ReadonlySet<string>, moves: ReadonlyMap<PcFeatureId, PcFeatureId> = new Map()): PcBuild {
  if (!removed.size && !moves.size) return build;
  const destinations = new Set<string>(moves.values());
  const rename = (key: string) => moves.get(key as PcFeatureId) ?? (removed.has(key) || destinations.has(key) ? undefined : key);
  const next = { ...build };
  if (build.playChoices) {
    next.playChoices = Object.fromEntries(Object.entries(build.playChoices).map(([module, choices]) => [
      module, Object.fromEntries(Object.entries(choices).flatMap(([key, value]) => {
        const id = rename(key);
        return id === undefined ? [] : [[id, value]];
      })),
    ]));
  }
  if (build.featurePlacements) {
    next.featurePlacements = build.featurePlacements.flatMap(row => {
      const key = rename(row.key);
      return key === undefined ? [] : [{ ...row, key }];
    });
  }
  return next;
}

/**
 * A feature with what only it owns: the spell sources it grants, manual pools nothing else refers to and the features held
 * for its picks (`pcPickedFrom`). The shared twin of the sheet's own removal, for a part the save takes away. With `options`
 * (`pcHeirOptionIds`), a feat held for its picks that another owner gives too stays as that one's, and one that an owner
 * hidden from the viewer may give stays for the save to settle (`states`, `PcSheet.catalogStates`).
 */
export function withoutFeature(
  build: PcBuild, id: PcFeatureId, options?: ReadonlyMap<number, PcCatalogOptionDetail>, states?: PcSheet["catalogStates"],
): PcBuild {
  const feature = options && build.features.find(entry => entry.id === id);
  if (feature) build = pcWithFeatHeirs(build, [feature], options, { held: true, states }).build;
  const { gone, kept } = pcPickedFrom(build, id);
  return [...gone].reverse().reduce((next, feature) => withoutOneFeature(next, feature.id),
    withoutOneFeature(pcWithoutPickLink(build, new Set(kept.map(feature => feature.id))), id));
}

function withoutOneFeature(build: PcBuild, id: PcFeatureId): PcBuild {
  const feature = build.features.find(entry => entry.id === id);
  if (!feature) return build;
  const features = build.features.filter(entry => entry.id !== id);
  // Only legacy lists go wholesale. Reconciliation removes individual grants on the others.
  const legacy = pcHasLegacySpellList(feature);
  const gone = new Set(build.spellSources.filter(source => legacy && source.featureId === id && !source.spells.some(protectedSpell))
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
