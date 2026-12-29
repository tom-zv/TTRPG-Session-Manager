import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureChoiceSelection, PcFeatureId, PcOriginRef, PcSpell } from "shared/DTO/pcSheets/types.js";
import { pcHoldsFeatSpellSlot } from "../pcFeatSpellSlot.js";
import { PC_SPELL_MARK, PC_SPELL_POOL, pcFixedSpell, pcSlotRank, pcSpellKey, pcSpellMarks } from "../pcSpellGrants.js";
import { parsePcOriginRef, pcAnswersPick, pcOriginAt, pcTrainingOwners, replaceWhere, same, updateOwnerOrigin } from "./origins.js";
import { pcCastsSpells, pcIsDreadAllegiance, pcReplacedCopy, pcSlotFeats, pcSlotFeatSpells, spellLine } from "./casting.js";
import { withoutPoolLinks } from "./pools.js";
import { canRelearnAttunement } from "../pcMonk/disciplineChanges.js";

// ─── Picks and grants ─────────────────────────────────────────────────────────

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
    const answers = pcAnswersPick(previous, feature);
    drop(from.ref, (choice, selection) => choice === from.choice && answers(selection));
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

/** The key prefix of a class's or subclass's optional-feature progression picks (`optionalfeatureProgression-<group>-<level>`). */
const PROGRESSION_PICK = "optionalfeatureProgression-";

/**
 * What one of an owner's optional-feature progression picks cannot take: the optional features of the pick's families
 * that the owner grants outright (its `grant` links, the 2014 Way of the Four Elements' Elemental Attunement). The pick
 * keeps the live family otherwise. Only links this read can see count, so an unavailable target is never named, and
 * no other choice, owner or family is affected.
 */
export function pcProgressionGrantIds(owner: Pick<PcCatalogOptionDetail, "references"> & Partial<Pick<PcCatalogOptionDetail, "metadata" | "origin">>, choice: PcCatalogChoice): ReadonlySet<number> {
  if (canRelearnAttunement(owner, choice)) return new Set();
  if (choice.kind !== "optionalFeature" || !choice.key.startsWith(PROGRESSION_PICK)) return new Set();
  const { families } = choice.filter;
  return new Set(owner.references
    .filter(({ relation, option }) => relation === "grant" && option.kind === "optionalFeature" && !option.hidden
      && (option.families ?? []).some(family => families.includes(family)))
    .map(reference => reference.option.id));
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

/**
 * `build` without the slot table of a mark no longer held, once another one pays for the slot (`featSpellSlot`): the spells
 * the owner marked that no held feat of the family offers. With no such feat held the table stays, and so does a spell the
 * player wrote into the list. `options`: every held feat the option reads (`pcHeldFeatSources`).
 */
export function pcWithoutOldSlotTable(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcBuild {
  const context = { build, options, characterLevel: 1 };
  if (!pcSlotFeats(option, context).length) return build;
  const offered = pcSlotFeatSpells(option, context);
  const lines = new Set(offered.map(({ detail, spell, offer }) => spellLine(`${option.id}:spell:${detail}`, { ...spell, ...offer })));
  // A spell of the feat's own, and one offered under another line, is not the old table's.
  const names = [...offered.map(({ spell }) => spell.name), ...(option.metadata.spellSuggestions ?? []).map(({ name }) => name)];
  const name = new Map(build.spellSources.flatMap(source => source.spells.map(spell => [spell.id, spell.name] as const)));
  const old = pcSpellMarks(pcOriginAt(build, ref)).filter(({ id, line, choice, mark }) => mark.startsWith(PC_SPELL_MARK) && !choice && !lines.has(line)
    && !names.some(known => same(known, name.get(id) ?? "")));
  if (!old.length) return build;
  const [ids, marks] = [new Set(old.map(({ id }) => id)), new Set(old.map(({ mark }) => mark))];
  return updateOwnerOrigin({ ...build, spellSources: build.spellSources.map(source => source.spells.some(spell => ids.has(spell.id))
    ? { ...source, spells: source.spells.filter(spell => !ids.has(spell.id)) } : source) }, ref, origin => ({ ...origin, applied: origin.applied?.filter(mark => !marks.has(mark)) }));
}

/** `build` with those picks' answers removed from the owner (reopening the choice) and each pick's feature kept as the grant. */
export function withPicksAsGrants(build: PcBuild, ref: PcOriginRef, picks: readonly PcPickNowGranted[]): PcBuild {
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

// A redacted feature has no package marks. Its protected rows still identify grants to
// remove locally. Only the locked build can distinguish other grants from manual additions.
export const protectedSpell = (spell: PcSpell) => spell.binding !== undefined || spell.freeUsePoolId?.startsWith(PC_SPELL_POOL);

// Dread Allegiance never granted a whole list. Its saved answer survives a rename or
// a hidden link. Leave hidden grants for the locked build to remove by their marks.
export function pcHasLegacySpellList(feature: PcFeature): boolean {
  const hasAllegianceAnswer = feature.source.book === "FRHoF" && feature.choices.some(choice => choice.key === "branch.dread-allegiance");
  return !hasAllegianceAnswer && !pcIsDreadAllegiance(feature) && !pcSpellMarks(feature.source).length;
}

/** Remove only the local copies the lost owner, gate or answer actually awarded. Use the same
 * evidence in Change, on a direct save and on refresh. A hidden owner is settled on the locked build. */
export function pcReconcileSpellGrants(
  before: PcBuild | null, next: PcBuild, acquired?: { ref: PcOriginRef; option: PcCatalogOptionDetail },
): PcBuild {
  const previous = before ? pcTrainingOwners(before) : [];
  const owners = pcTrainingOwners(next);
  const prior = new Map(previous.flatMap(owner => pcSpellMarks(owner.origin).map(mark => [mark.id, owner] as const)));
  const removed = new Set(prior.keys());
  const spells = new Map(next.spellSources.flatMap(source => source.spells.map(spell => [spell.id, spell] as const)));
  const total = Math.max(1, next.classes.reduce((sum, entry) => sum + entry.level, 0));
  // A feat's table joins the list of Spellcasting or Pact Magic, so it goes with the last one of those (D-b3-4).
  const listGone = before !== null && pcCastsSpells(before) && !pcCastsSpells(next);
  let build = next;
  /** The owners whose table goes: a list of theirs that this empties goes too. */
  const tables = new Set<string>(listGone ? owners.filter(owner => pcHoldsFeatSpellSlot(owner.origin)).map(owner => owner.ref) : []);
  for (const { ref, origin, selections, classId } of owners) {
    const tableGone = tables.has(ref);
    const entry = next.classes.find(candidate => candidate.id === classId);
    const lost = new Set<string>();
    // The class's level records. When only its last ones went, a spell one of them wrote goes also where an older record
    // names it (C9-2 N2). Its mark's level alone does not tell: a level moved to another class shifts the records.
    const records = (of: PcBuild | null) => of?.levels?.filter(row => row.classId === classId) ?? [];
    const [held, rows] = [records(before), records(next)];
    const undone = held.length > rows.length && rows.every((row, index) => row.level === held[index].level && String(row.spells) === String(held[index].spells)) ? rows.length : Infinity;
    const replaced = new Set(acquired?.ref === ref ? pcReplacedCopy(acquired.option, next, ref) : []);
    for (const grant of pcSpellMarks(origin)) {
      const spell = spells.get(grant.id);
      const record = grant.line === "fixed" || grant.line === "level";
      const reached = grant.line === "level"
        || grant.level <= (grant.slotLevel ? pcSlotRank(next.classes) : grant.classLevel ? entry?.level ?? 0 : total);
      // A moved feature or a different class reusing the local class ID cannot inherit the old payment.
      const was = prior.get(grant.id);
      const moved = spell?.binding && was?.classId !== undefined && (was.classId !== classId
        || before?.classes.find(old => old.id === classId)?.origin.catalogId !== entry?.origin.catalogId);
      // A written spell deleted by hand leaves its mark, so the level does not claim a copy the player writes later.
      if (!spell && grant.line === "level" && was && grant.level <= Math.min(undone, rows.length)) {
        if (!before!.spellSources.some(source => source.spells.some(old => old.id === grant.id))) removed.delete(grant.id);
        continue;
      }
      const fits = spell && reached && !moved && !replaced.has(grant.id) && !(tableGone && !grant.choice)
        && (grant.line !== "book" || !before?.classes.some(old => old.id === classId && old.origin.catalogId !== entry?.origin.catalogId
          && pcSpellMarks(old.subclass).some(mark => mark.id === grant.id)))
        && (!record || (rows.some(row => row.spells.includes(spell.spellId!))
          && !(grant.level > undone && held.slice(undone).some(row => row.spells.includes(spell.spellId!)))))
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
    if (detached && pcHasLegacySpellList(detached)) {
      const granted = source.spells.filter(protectedSpell);
      if (!granted.length) return []; // Legacy lists belong to the feature as a whole.
      for (const spell of granted) removed.add(spell.id);
    }
    const kept = source.spells.filter(spell => !removed.has(spell.id));
    if (!kept.length && source.spells.length && source.featureId && tables.has(`feature:${source.featureId}`)) return [];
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
