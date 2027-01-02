import { favoredEnemyPrintings, hasFixedClassSpell, pcRangerGrants } from "shared/domain/encounters/dnd5e/pcRanger.js";
import { mayHoldBeastSpellPool } from "shared/domain/encounters/dnd5e/pcBeastSpell.js";
import { bondedCompanion, mayHoldPrimalBeast } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { feySpellOwners } from "./pcRangerGrants.js";
import { druidSpellOwners } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";
import { psionicSpellOwners } from "shared/domain/encounters/dnd5e/pcPsionicSorcery.js";
import { wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { readDruidCalls, readDruidChoices } from "./pcDruidModel.js";
import { readCompanionChoices } from "./pcRangerBeastModel.js";
import { huntersMarks } from "./pcRangerMarkModel.js";
import { readWinterWalker } from "./pcWinterWalkerModel.js";
import type { PoolConnection } from "mysql2/promise";
import { ConflictError, ValidationError } from "src/api/HttpErrors.js";
import type {
  PcBuild, PcBuildOrigin, PcCatalogState, PcCommandIssue, PcConflictReason, PcFeatureCatalogEntry, PcFeatureChoiceSelection, PcOrigin,
  PcOriginRef, PcRevisions, PcSheet, PcSheetContext,
} from "shared/DTO/pcSheets/types.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { DnD5eIdentifiedInventory } from "shared/domain/encounters/dnd5e/inventory.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { PC_ATTUNEMENT_MARK, PC_EFFECT_MARK, pcActiveRecovery, pcFollowPreparation, projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { PC_ITEM_PICK_MARK } from "shared/domain/encounters/dnd5e/pcItemPicks.js";
import { paladinView } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { markUnpublished } from "./pcSpellPrintings.js";
import { pcPlainMark } from "shared/domain/encounters/dnd5e/pcBranchMarks.js";
import { pcWithLocalPayments } from "shared/domain/encounters/dnd5e/pcFeatSpellSlot.js";
import { PC_CHANGE_MARK, pcEffectOwners, PC_VITAL_GROUP_MARK } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { hasRules } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcSelectedLineages } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import { isPcOriginText, parsePcOriginRef, pcBuildOrigins, pcReachedLevel } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { isPcUnsentMark, PC_AWARD_MARK, PC_IMPROVEMENT_MARK, pcAsideOf, pcLeftOutOf, pcLeftOutSpellOf, pcTurnedDownOf } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { isPcMissingLine, pcReviewLines, pcReviewOptionIds } from "shared/domain/encounters/dnd5e/pcAcquire/turnedDown.js";
import { pcSubclassMarkOf } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { wizardBeastChoices } from "./wizardBeastModel.js";
import { withWizardPages } from "./wizardVolumes.js";
import { wizardSpellViews } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { pcSpellMarks, pcSpellRights } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { recoveryOfferViews, shortRestRecoveries } from "shared/domain/encounters/dnd5e/pcRecoveryOffers.js";
import { pcReplacedReferences } from "shared/domain/encounters/dnd5e/pcAcquire/classReplacements.js";
import { readPcCatalogOption, readPcCatalogOptionStates, readPcGrantLinks, readVisiblePcOptionIds } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { playerOptionRecord } from "src/api/compendium/pcCatalog/playerOptionRecord.js";
import { cauldronStock } from "shared/domain/encounters/dnd5e/bubblingCauldron.js";
import { visibleCauldronPotion } from "./cauldron.js";
import { fetchArtificerItems } from "../compendium/items/itemModel.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import type { DnD5eEntityDB } from "../compendium/entities/dnd5e/types.js";
import { projectInventory } from "../compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { grantedSpellIds, originHoldsSpell, originSpellLines, takenSpellLines } from "./pcGrantSpells.js";
import { readRangerPrintings, readPcCatalogLinks, readPcItemRules, type PcSheetRow } from "./pcSheetModel.js";
import { inventoryViewer, type LockedSheet, type PcSheetViewer } from "./pcSheetAccess.js";

// ─── Catalog links in responses ───────────────────────────────────────────────
// A build's acquired catalog options (classes, subclasses, species, background, features, spell
// sources, pools and linked choice selections) and spell picks keep their character-owned
// snapshot. Their live link reaches a viewer only while the target is in the viewer's campaign
// scope (players: shown; GMs: hidden ones too), the same visibility as the catalog and spell
// reads. A hidden, out-of-campaign or deleted target loses the link, and saving the redacted value
// back keeps the stored link (BuildResolver).

export interface LinkScope {
  lineageFeatureId?: PcSheet["lineageFeatureId"];
  options: ReadonlyMap<number, PcFeatureCatalogEntry>;
  spells: ReadonlySet<number>;
}

const SPECIAL_FEATURE_FAMILIES = [
  { family: "maneuver", pattern: /^(MV:.+|(?:combat )?maneuvers?)$/i },
  { family: "invocation", pattern: /^(EI|(?:eldritch )?invocations?)$/i },
  { family: "metamagic", pattern: /^(MM|metamagic)$/i },
] as const;

/** Every answered pick of the build: a feature's, and a class's, subclass's, species' or background's stored ones. */
const buildSelections = (build: PcBuild): PcFeatureChoiceSelection[] => [
  ...build.features.flatMap(feature => feature.choices),
  ...pcBuildOrigins(build).flatMap(({ origin }) => origin.choices ?? []),
].flatMap(choice => choice.selections);

/** A held Ranger award keeps working when its class or spell becomes private. Resolve on the original build only. */
export async function rangerPrintings(connection: PoolConnection, build: PcBuild) {
  if (!build.pools.some(pool => pool.resourceKey === "favored-enemy" || pool.resourceKey === "tireless")
    && !hasFixedClassSpell(build)
    && !mayHoldPrimalBeast(build)
    && !mayHoldBeastSpellPool(build)
    && !build.classes.some(entry => entry.level >= 11 && pcSpellMarks(entry.subclass).some(mark => mark.level === 11))
    && !build.features.some(feature => feature.level === 10 && feature.source.applied?.includes(PC_AWARD_MARK + "class:" + feature.classId))) return;
  return readRangerPrintings(connection);
}

export async function rangerGrants(connection: PoolConnection, build: PcBuild, drake: PcSheet["play"]["drake"]) {
  const printed = await rangerPrintings(connection, build);
  return printed && pcRangerGrants(build, printed, drake);
}

export async function linkScope(
  connection: PoolConnection, build: PcBuild | null, viewer: PcSheetViewer, marks?: ReadonlySet<number>,
): Promise<LinkScope> {
  const options = new Map<number, PcFeatureCatalogEntry>();
  const spells = new Set<number>();
  if (!build) return { options, spells };
  const selections = buildSelections(build);
  const optionIds = [...new Set([
    ...pcBuildOrigins(build).flatMap(({ origin }) => origin.catalogId ?? []),
    ...(typeof build.paladinAtonement?.trial === "number" ? [build.paladinAtonement.trial] : []),
    ...selections.flatMap(selection => selection.catalogId ?? []),
    ...(build.background?.applied ?? []).flatMap(mark => pcAsideOf(mark)?.id ?? []),
    ...build.features.flatMap(feature => (feature.source.applied ?? []).flatMap(mark => pcSubclassMarkOf(mark) ?? [])),
  ])];
  const spellIds = new Set(marks);
  for (const selection of selections) if (selection.spellId !== undefined) spellIds.add(selection.spellId);
  for (const source of build.spellSources) {
    for (const spell of source.spells) {
      if (spell.binding && spell.spellId !== undefined) spellIds.add(spell.spellId);
    }
  }
  let lineageFeatureId: PcSheet["lineageFeatureId"];
  if (optionIds.length > 0) {
    const speciesId = build.species?.catalogId;
    const { rows, lineageKey } = await readPcCatalogLinks(connection, optionIds, viewer, speciesId);
    if (speciesId !== undefined && lineageKey !== undefined) {
      lineageFeatureId = pcSelectedLineages(build, speciesId, lineageKey)[0]?.feature?.id;
    }
    const visibleIds = new Set(rows.map(row => row.id));
    const heldIds = new Set(build.features.map(feature => feature.source.catalogId));
    for (const row of rows) {
      const family = row.kind === "optionalFeature" ? SPECIAL_FEATURE_FAMILIES.find(({ pattern }) =>
        row.families.some(label => pattern.test(label.trim())))?.family : undefined;
      const originFeat = row.kind === "feat" && row.families.some(label => /^(O|origin(?: feat)?)$/i.test(label.trim()));
      const progression = row.choices.flatMap(({ key, level }) => level === undefined ? [] : [{ key, level }]);
      const grantedFeatIds = row.grantedFeats?.flatMap(({ id }) => id !== null && visibleIds.has(id) ? [id] : []);
      // Without the feats a choice offers, as the detail read's `unavailableFeat`.
      const fixed = row.grantedFeats?.filter(({ position }) => !row.choices.some(choice => choice.positions?.includes(position)));
      const grantedFeatsHeld = row.kind === "background" && fixed?.every(({ id }) => id !== null && heldIds.has(id));
      options.set(row.id, {
        kind: row.kind, origin: row.imported ? "imported" : "homebrew", revision: row.revision,
        ...(row.uses ? { uses: row.uses } : {}),
        ...(family ? { family } : {}),
        ...(originFeat ? { originFeat: true } : {}),
        ...(progression.length ? { progression } : {}),
        ...(grantedFeatIds?.length ? { grantedFeatIds } : {}),
        ...(grantedFeatsHeld ? { grantedFeatsHeld } : {}),
      });
    }
  }
  for (const spellId of spellIds) {
    if (await fetchSpellById(connection, spellId, { isGm: viewer.isGm, campaignId: viewer.campaignId })) spells.add(spellId);
  }
  return { options, spells, lineageFeatureId };
}

/**
 * A hidden origin as the viewer reads it: no link and none of the server's marks, except the mechanical ones the sheet
 * calculates from: the attunement limit it holds (15-R7) and the effects it grants (initiative, Jack of All Trades, a
 * walking-relative speed; 08-R1), and the level an improvement's feat returns to, for the preview of a class change. The server calculates from the locked build, so the viewer's sheet reports the same
 * totals. Saved back unchanged, the stored origin is restored; a typed origin keeps no mark (`BuildResolver`).
 */
function hiddenOrigin(origin: PcOrigin, scope: RedactionScope): PcOrigin {
  const kept = (origin.applied ?? []).filter(mark => mark.startsWith(PC_ATTUNEMENT_MARK) || mark.startsWith(PC_EFFECT_MARK)
    || mark.startsWith(PC_IMPROVEMENT_MARK)).map(pcPlainMark);
  const group = origin.catalogId !== undefined && scope.vitalGroups.get(origin.catalogId);
  if (group && kept.some(mark => ["effect.hp=", PC_CHANGE_MARK, "effect.speedBonus=", PC_ITEM_PICK_MARK].some(prefix => mark.startsWith(prefix)))) kept.push(group);
  return kept.length > 0 ? { ...typedOrigin(origin), applied: kept } : typedOrigin(origin);
}

/** An origin as the viewer may read it: a hidden link goes. */
function redactOrigin(origin: PcOrigin, scope: RedactionScope): PcOrigin {
  return origin.catalogId === undefined || scope.options.has(origin.catalogId) ? origin : hiddenOrigin(origin, scope);
}

/** An origin without what it left out as unavailable and what the player turned down, which no viewer is sent as marks. */
function withoutUnsent<T extends PcOrigin>(origin: T): T {
  const applied = origin.applied?.filter(mark => !isPcUnsentMark(mark));
  if (!applied || applied.length === origin.applied?.length) return origin;
  const next: T = { ...origin, applied };
  if (applied.length === 0) delete next.applied;
  return next;
}

/**
 * A feature's origin as the viewer may read it: also without the subclass mark of a subclass out of scope (02-R6), such as the
 * hidden former parent of a reparented option. Saved back unchanged, the stored source is kept (`BuildResolver.featureLinks`),
 * and a preview without the mark leaves that subclass's dice unlinked. `unseen`: the award marks of a species or background
 * hidden from the viewer, which would say what it gives.
 */
function redactFeatureOrigin(origin: PcOrigin, scope: RedactionScope, unseen: ReadonlySet<string>): PcOrigin {
  const shown = withoutUnsent(redactOrigin(origin, scope));
  const applied = shown.applied?.filter(mark => {
    if (unseen.has(mark)) return false;
    const subclass = pcSubclassMarkOf(mark);
    return subclass === undefined || scope.options.has(subclass);
  });
  if (!applied || applied.length === shown.applied?.length) return shown;
  const next: PcOrigin = { ...shown, applied };
  if (applied.length === 0) delete next.applied;
  return next;
}

/**
 * A class, subclass, species or background as the viewer may read it: a hidden one keeps its stored answers, each answer's
 * hidden link gone (10-r7), and a package pick set aside for a target the viewer cannot read leaves no mark (17-R1–R3).
 */
function redactBuildOrigin(origin: PcBuildOrigin, scope: RedactionScope): PcBuildOrigin {
  if (origin.catalogId === undefined) return origin;
  const choices = origin.choices.map(choice => ({ ...choice, selections: choice.selections.map(selection => redactSelection(selection, scope)) }));
  if (!scope.options.has(origin.catalogId)) return { ...hiddenOrigin(origin, scope), choices };
  const applied = origin.applied?.filter(mark => {
    const aside = pcAsideOf(mark);
    return (!aside || scope.options.has(aside.id)) && !isPcUnsentMark(mark);
  });
  if (!applied || applied.length === origin.applied?.length) return { ...origin, choices };
  const shown: PcBuildOrigin = { ...origin, choices, applied };
  if (applied.length === 0) delete shown.applied;
  return shown;
}

/** An origin without its catalog link and what the server keeps beside it. A background keeps its custom parts. */
export function typedOrigin({ name, book, page, custom }: PcOrigin): PcOrigin & { catalogId?: undefined } {
  return { name, ...(book !== undefined ? { book } : {}), ...(page !== undefined ? { page } : {}), ...(custom ? { custom } : {}) };
}

/**
 * How each acquired origin compares with the catalog now. An origin acquired before revisions were
 * recorded has nothing to compare. An option this viewer cannot see (hidden, or not in the campaign)
 * never shows that it changed.
 */
async function catalogStates(
  connection: PoolConnection, build: PcBuild | null, scope: LinkScope, viewer: PcSheetViewer,
): Promise<PcSheet["catalogStates"]> {
  const origins = build ? pcBuildOrigins(build).filter(({ origin }) => origin.catalogId !== undefined) : [];
  if (origins.length === 0) return undefined;
  const texts = new Set<string>(build?.features.filter(feature => isPcOriginText(build, feature)).map(feature => `feature:${feature.id}`));
  const options = await readPcCatalogOptionStates([...new Set(origins.flatMap(({ origin }) => origin.catalogId ?? []))], connection);
  const offers = await leftOutOffers(connection, build!, scope, viewer);
  return Object.fromEntries(origins.map(({ ref, origin }): [string, PcCatalogState] => {
    const option = options.get(origin.catalogId!);
    // The entry with the species' or background's own text follows that origin, which is the one to review.
    if (texts.has(ref)) return [ref, "current"];
    if (!option || option.deleted) return [ref, "removed"];
    if (!scope.options.has(origin.catalogId!)) return [ref, "current"];
    // A bare link can already have today's revision. Only offer rules that refreshOrigin will install.
    const { kind, id } = parsePcOriginRef(ref);
    if (kind === "class" || kind === "subclass") {
      const entry = build!.classes.find(candidate => candidate.id === id)!;
      const missing = kind === "class"
        ? (option.casting && !entry.rules?.spellcasting) || (option.recovery && !entry.rules?.arcaneRecovery)
        : option.casting && !hasRules(entry, "subclassSpellcasting", undefined);
      if (missing) return [ref, "changed"];
    }
    const changed = origin.catalogRevision !== undefined && origin.catalogRevision !== option.revision;
    return [ref, changed || offers.has(ref) ? "changed" : "current"];
  }));
}

/**
 * The origins that left out a link now available to the campaign (`pcLeftOutMark`) at a level the character has reached
 * and does not hold. Judged by the players' rule for the GM too: it is the one a save and an Update assign by.
 */
async function leftOutOffers(
  connection: PoolConnection, build: PcBuild, scope: LinkScope, viewer: PcSheetViewer,
): Promise<ReadonlySet<string>> {
  if (viewer.campaignId === null) return new Set();
  const held = new Set(build.features.flatMap(feature => feature.source.catalogId ?? []));
  const marked = pcBuildOrigins(build).flatMap(({ ref, origin }) => {
    const kind = origin.catalogId === undefined ? undefined : scope.options.get(origin.catalogId)?.kind;
    if (!kind || parsePcOriginRef(ref).kind === "pool" || parsePcOriginRef(ref).kind === "spellSource") return [];
    const reached = pcReachedLevel(build, ref, kind);
    const targets = (origin.applied ?? []).flatMap(mark => {
      const left = pcLeftOutOf(mark);
      return left && left.level <= reached && !held.has(left.id) ? [left.id] : [];
    });
    const spells = new Set((origin.applied ?? []).flatMap(mark => pcLeftOutSpellOf(mark) ?? []));
    return targets.length || spells.size ? [{ ref, catalogId: origin.catalogId!, targets, spells }] : [];
  });
  const usable = await readVisiblePcOptionIds(
    { campaignId: viewer.campaignId, optionIds: [...new Set(marked.flatMap(entry => [entry.catalogId, ...entry.targets]))] }, connection,
  );
  const offers = new Set<string>();
  for (const { ref, catalogId, targets, spells } of marked) {
    if (!usable.has(catalogId)) continue;
    // A custom feat stands for a background's printed one: the save does not take it either.
    const replaced = new Set(targets.length && ref === "background" && build.background?.custom?.feat !== undefined
      ? (await readPcGrantLinks(catalogId, connection)).flatMap(({ target }) => target.kind === "feat" ? [target.id] : []) : []);
    if (targets.some(id => usable.has(id) && !replaced.has(id)) || await leftOutSpellReady(connection, viewer.campaignId, build, ref, catalogId, spells)) offers.add(ref);
  }
  return offers;
}

/** Whether a granted spell that was left out can be added now: still granted, not taken or held since, and usable. */
async function leftOutSpellReady(
  connection: PoolConnection, campaignId: number, build: PcBuild, ref: PcOriginRef, optionId: number, marked: ReadonlySet<string>,
): Promise<boolean> {
  const option = marked.size ? await readPcCatalogOption({ campaignId, optionId, includeHidden: false }, connection) : null;
  if (!option) return false;
  const taken = takenSpellLines(build, ref);
  const left = (await originSpellLines(connection, campaignId, build, ref, option)).filter(({ line }) => marked.has(line) && !taken.has(line));
  for (const id of await grantedSpellIds(connection, campaignId, option, left.map(({ spell }) => spell))) {
    const found = id === undefined ? null : await fetchSpellById(connection, id, { isGm: false, campaignId });
    if (found && !originHoldsSpell(build, ref, option, found)) return true;
  }
  return false;
}

/**
 * What a subclass the viewer cannot see leaves out of its class (`leftOutClassFeatures`): feature options the viewer can
 * see on the class, never the subclass or its name. The save leaves the same ones out (`pcBuildResolver.acquire`).
 */
async function leftOutClassFeatures(
  connection: PoolConnection, build: PcBuild | null, scope: LinkScope, viewer: PcSheetViewer,
): Promise<PcSheet["leftOutClassFeatures"]> {
  const read = (optionId: number, includeHidden: boolean) =>
    readPcCatalogOption({ campaignId: viewer.campaignId, optionId, includeHidden }, connection);
  const found: NonNullable<PcSheet["leftOutClassFeatures"]> = {};
  for (const { id, origin, subclass } of build?.classes ?? []) {
    if (origin.catalogId === undefined || subclass?.catalogId === undefined || scope.options.has(subclass.catalogId)) continue;
    const hidden = await read(subclass.catalogId, true);
    if (!hidden?.metadata.replacesClassFeatures) continue;
    const klass = await read(origin.catalogId, viewer.isGm);
    const ids = klass ? pcReplacedReferences(klass, hidden) : [];
    if (ids.length) found[id] = ids;
  }
  return Object.keys(found).length ? found : undefined;
}

/**
 * The turned-down lines (`pcTurnedDownMark`) of the origins that read `changed`, of those this viewer's review lists: worked
 * out from the sheet and the records the viewer reads, so a hidden target's key is never sent.
 */
async function turnedDownLines(
  connection: PoolConnection, { build, entity, leftOutClassFeatures: leftOut, catalogStates: states }: PcSheet, stored: PcBuild | null, viewer: PcSheetViewer,
): Promise<PcSheet["turnedDownLines"]> {
  const read = async (optionId: number) => {
    const option = await readPcCatalogOption({ campaignId: viewer.campaignId, optionId, includeHidden: viewer.isGm }, connection);
    return option && !viewer.isGm ? playerOptionRecord(connection, viewer.campaignId, option) : option;
  };
  const found: NonNullable<PcSheet["turnedDownLines"]> = {};
  for (const { ref, origin } of stored ? pcBuildOrigins(stored) : []) {
    const down = new Set((origin.applied ?? []).flatMap(mark => pcTurnedDownOf(mark) ?? []));
    const option = down.size && states?.[ref] === "changed" ? await read(origin.catalogId!) : null;
    if (!option) continue;
    const options = new Map<number, PcCatalogOptionDetail>();
    for (const id of pcReviewOptionIds(option, ref, build)) {
      const detail = await read(id);
      if (detail) options.set(id, detail);
    }
    const keys = pcReviewLines(option, ref, { build, entity, options, leftOut }).flatMap(line => isPcMissingLine(option, line) && down.has(line.key) ? [line.key] : []);
    if (keys.length) found[ref] = keys;
  }
  return Object.keys(found).length ? found : undefined;
}

export function redactSelection(selection: PcFeatureChoiceSelection, scope: LinkScope): PcFeatureChoiceSelection {
  const redacted = { ...selection };
  if (redacted.catalogId !== undefined && !scope.options.has(redacted.catalogId)) delete redacted.catalogId;
  if (redacted.spellId !== undefined && !scope.spells.has(redacted.spellId)) delete redacted.spellId;
  return redacted;
}

interface RedactionScope extends LinkScope {
  vitalGroups: ReadonlyMap<number, string>;
}

function redactBuild(build: PcBuild, links: LinkScope, marks: ReadonlySet<number>): PcBuild {
  // Keep every copy's marks for previews that remove the first copy. Only the equality
  // of duplicate grants matters, so number them locally before stripping their links.
  const seen = new Set<number>();
  const vitalGroups = new Map<number, string>();
  for (const { origin: { catalogId } } of pcEffectOwners(build)) {
    if (catalogId === undefined || links.options.has(catalogId)) continue;
    if (seen.has(catalogId) && !vitalGroups.has(catalogId)) vitalGroups.set(catalogId, PC_VITAL_GROUP_MARK + vitalGroups.size);
    seen.add(catalogId);
  }
  const scope = { ...links, vitalGroups };
  const hidden = (catalogId: number) => !links.options.has(catalogId);
  const unseen = new Set((["species", "background"] as const)
    .filter(ref => build[ref]?.catalogId !== undefined && hidden(build[ref].catalogId)).map(ref => PC_AWARD_MARK + ref));
  // The local book copy is a second route to the same catalog link as its subclass answer.
  const awards = new Set(build.classes.flatMap(entry => pcSpellMarks(entry.subclass).filter(mark => mark.line === "book").map(mark => mark.id)));
  return {
    ...build,
    ...(typeof build.paladinAtonement?.trial === "number" && !scope.options.has(build.paladinAtonement.trial)
      ? { paladinAtonement: { ...build.paladinAtonement, trial: "unavailable" as const } } : {}),
    classes: build.classes.map(entry => ({
      ...entry, origin: redactBuildOrigin(entry.origin, scope), ...(entry.subclass ? { subclass: redactBuildOrigin(entry.subclass, scope) } : {}),
    })),
    ...(build.species ? { species: redactBuildOrigin(build.species, scope) } : {}),
    ...(build.background ? { background: redactBuildOrigin(build.background, scope) } : {}),
    features: build.features.map(feature => ({
      ...feature, source: redactFeatureOrigin(pcWithLocalPayments(feature.source, build, hidden), scope, unseen),
      choices: feature.choices.map(choice => ({ ...choice, selections: choice.selections.map(selection => redactSelection(selection, scope)) })),
    })),
    spellSources: build.spellSources.map(source => ({
      ...source, origin: redactOrigin(source.origin, scope),
      spells: source.spells.map(spell => {
        if (spell.spellId === undefined || scope.spells.has(spell.spellId)
          || !spell.binding && !awards.has(spell.id) && !marks.has(spell.spellId)) return spell;
        const copy = { ...spell };
        delete copy.spellId;
        return copy;
      }),
    })),
    pools: build.pools.map(pool => ({ ...pool, source: redactOrigin(pool.source, scope) })),
  };
}

/** The one scoped projection for reads, successful writes and conflicts. */
export async function project(
  connection: PoolConnection, viewer: PcSheetViewer,
  entity: DnD5eEntityDB, row: PcSheetRow, currentHp: number | null, inventory: DnD5eIdentifiedInventory, context: PcSheetContext,
): Promise<PcSheet> {
  // The projected inventory already removed links this viewer cannot read. Only those
  // remaining in scope can supply item metadata for a previously untracked copy.
  const visibleItemIds = inventory.items.flatMap(row => row.item && row.itemId !== undefined ? [row.itemId] : []);
  const rules = await readPcItemRules(connection, visibleItemIds);
  const items = inventory.items.map(row => {
    const itemRule = row.item && row.itemId !== undefined ? rules.get(row.itemId) : undefined;
    const chargeCapacity = itemRule?.chargeCapacity ?? (row.itemId === undefined ? row.chargeCapacity : undefined);
    const attunement = itemRule?.attunement
      ? {
        ...(itemRule.attunement.optional ? { optional: true as const } : {}),
        ...(itemRule.attunement.prerequisite ? { prerequisite: itemRule.attunement.prerequisite } : {}),
      }
      : undefined;
    const chargeRoll = itemRule?.chargeRoll;
    if (chargeCapacity === undefined && chargeRoll === undefined && attunement === undefined) return row;
    return {
      ...row,
      ...(chargeCapacity !== undefined ? { chargeCapacity } : {}),
      ...(chargeRoll !== undefined ? { chargeRoll } : {}),
      ...(attunement !== undefined ? { attunement } : {}),
    };
  });
  const printed = row.build && await rangerPrintings(connection, row.build);
  const marks = row.build && printed ? favoredEnemyPrintings(row.build, printed) : new Set<number>();
  const scope = await linkScope(connection, row.build, viewer, marks);
  const sheet = projectPcSheet({
    entity: dnd5eEntityDbToDomain(entity),
    build: row.build && redactBuild(row.build, scope, marks),
    ranger: row.build && printed ? pcRangerGrants(row.build, printed, row.play?.drake) : undefined,
    play: paladinView(row.play),
    currentHp,
    inventory: await withWizardPages(connection, context.campaignId, items),
    revisions: { build: row.buildRevision, play: row.playRevision, inventory: inventory.revision },
    context,
    asOf: Date.now(),
  });
  if (sheet.play.beastOnReset || sheet.play.drakeOnReset) {
    sheet.play = { ...sheet.play };
    delete sheet.play.beastOnReset;
    delete sheet.play.drakeOnReset;
  }
  const cauldron = sheet.play.cauldron;
  if (cauldron && !cauldron.remaining && !cauldronStock(sheet)) {
    sheet.play = { ...sheet.play, cauldron: undefined };
  } else if (cauldron?.potionId && !await visibleCauldronPotion(connection, context.campaignId, cauldron.potionId)) {
    sheet.play = { ...sheet.play, cauldron: { ...cauldron, potionId: undefined } };
  }
  const workshop = sheet.play.artificer;
  if (workshop?.toolForms?.length || workshop?.toolUses?.length) {
    const visible = (entry: { itemId: number; rowId: string }) => items.some(item =>
      item.rowId === entry.rowId && item.itemId === entry.itemId && item.item && !item.item.hidden);
    sheet.play = { ...sheet.play, artificer: {
      ...workshop, toolForms: workshop.toolForms?.filter(visible), toolUses: workshop.toolUses?.filter(visible),
    } };
  }
  const project = workshop?.project;
  if (project?.itemId && !(await fetchArtificerItems(connection, context.campaignId, { ids: [project.itemId] })).length) {
    sheet.play = { ...sheet.play, artificer: { ...sheet.play.artificer!, project: { ...project, itemId: undefined } } };
  }
  // A hidden source can be the only link to the class that unlocks a manual counter's recovery.
  // Resolve against the saved links, keeping the redacted sources on the view.
  if (row.build?.pools.some(pool => !pool.scaling)) {
    for (const held of row.build.pools) {
      if (held.scaling || !held.recovery.some(rule => rule.fromLevel !== undefined)) continue;
      const pool = sheet.calculated.pools.find(entry => entry.id === held.id);
      if (pool) pool.recovery = pcActiveRecovery(held, row.build.classes, row.build.features);
    }
    sheet.calculated.optionalRecoveries = shortRestRecoveries(row.build, sheet.calculated.pools);
  }
  // Redaction can make a borrower and the granting feature look like the same source.
  if (row.build && sheet.play.offers?.length) {
    sheet.calculated.offers = recoveryOfferViews(row.build, sheet.play, sheet.calculated.pools);
  }
  // Package marks, class links and chosen IDs may all be private. Resolve permissions against
  // the same saved copies as a command, carrying only their mechanical rights into the view.
  if (row.build && sheet.calculated.spells.some(spell => spell.binding)) {
    const resolve = pcSpellRights(row.build);
    const rights = new Map(row.build.spellSources.flatMap(source => source.spells.flatMap(spell =>
      spell.binding ? [[spell.id, resolve(source, spell, spell.binding)] as const] : [])));
    sheet.calculated.spells = pcFollowPreparation(sheet.calculated.spells.map(spell => {
      const granted = rights.get(spell.id);
      // Bound awards are always prepared (or learned cantrips) while eligible, but those that follow the spell's own preparation.
      return granted ? { ...spell, eligible: true, prepared: true, rights: granted } : spell;
    }), row.build);
    sheet.calculated.spells = wizardSpellViews(row.build, sheet.play, sheet.calculated.spells);
  }
  await markUnpublished(connection, viewer.campaignId, sheet);
  const states = await catalogStates(connection, row.build, scope, viewer);
  const leftOut = await leftOutClassFeatures(connection, row.build, scope, viewer);
  if (row.build && printed) feySpellOwners(row.build, sheet.calculated.spells, printed);
  if (row.build) druidSpellOwners(row.build, sheet.calculated.spells, sheet.play);
  if (row.build) psionicSpellOwners(row.build, sheet.calculated.spells);
  const hide = wornGuardian(sheet.inventory.items, sheet.play.druid);
  const druidBeasts = await readDruidChoices(connection, viewer.campaignId, sheet.build, undefined, hide?.rules?.feralGuardian);
  const companionBeasts = bondedCompanion(sheet) && await readCompanionChoices(connection, viewer.campaignId);
  const druidCalls = await readDruidCalls(connection, viewer.campaignId, sheet.build);
  const marked = context.authority.kind !== "persistent" ? await huntersMarks(connection, row.build) : undefined;
  const winter = await readWinterWalker(connection, row.build, marked);
  const wizardBeasts = row.build && await wizardBeastChoices(connection, context.campaignId, row.build, sheet.play);
  const shown: PcSheet = {
    ...(druidCalls && { druidCalls }),
    ...(druidBeasts ? { druidBeasts } : {}),
    ...(companionBeasts && { companionBeasts }),
    ...sheet,
    ...(marked && { huntersMarks: marked }),
    ...(winter && { winterWalker: winter }),
    ...(wizardBeasts && { wizardBeasts }),
    ...(scope.lineageFeatureId ? { lineageFeatureId: scope.lineageFeatureId } : {}),
    ...(scope.options.size ? { featureCatalog: Object.fromEntries(scope.options) } : {}),
    ...(states ? { catalogStates: states } : {}),
    ...(leftOut ? { leftOutClassFeatures: leftOut } : {}),
  };
  const turnedDown = await turnedDownLines(connection, shown, row.build, viewer);
  return turnedDown ? { ...shown, turnedDownLines: turnedDown } : shown;
}

/** A 409 carrying the latest scoped sheet, projected from the locked (unchanged) state. */
export async function conflict(
  connection: PoolConnection, locked: LockedSheet, viewer: PcSheetViewer,
  reason: PcConflictReason, message: string, domain?: keyof PcRevisions,
): Promise<ConflictError> {
  const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
  const sheet = await project(connection, viewer, locked.entity, locked.row, locked.currentHp, inventory, locked.context);
  return new ConflictError(message, { reason, ...(domain ? { domain } : {}), sheet });
}

export async function rejected(connection: PoolConnection, locked: LockedSheet, viewer: PcSheetViewer, issue: PcCommandIssue): Promise<Error> {
  return issue.kind === "invalid"
    ? new ValidationError("Invalid command.", issue.issues.map((entry): WriteIssue => ({ path: entry.field, message: entry.message })))
    : conflict(connection, locked, viewer, issue.reason, issue.message, issue.domain);
}
