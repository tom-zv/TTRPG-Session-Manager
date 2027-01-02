import { previewWorkshop, withModelRecovery } from "./artificer/build.js";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcChange, PcChangeEntity, PcChangeInput, PcChangePlan, PcChangeRemoval } from "shared/DTO/pcSheets/changePlan.js";
import type {
  PcAbility, PcAcquireEntity, PcBuild, PcBuildOrigin, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcInventoryRow, PcLevelRecord, PcOrigin, PcOriginRef, PcPoolId, PcRank, PcSheet, PcSkill, PcSpellId,
} from "shared/DTO/pcSheets/types.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import {
  pcAnswersPick,  isPcOriginKind, isPcOriginText, pcGrantClassId, pcKeepsOwnText, pcNewBuildOrigin, pcPickAncestors, pcPickedFrom, pcTrainingOwners, pcWithoutPickLink, type PcAcquireContext,
} from "./pcAcquire/origins.js";
import { pcOwnOriginText } from "./pcAcquire/originText.js";
import {
  PC_AWARD_MARK, PC_IMPROVEMENT_MARK, pcImprovementHome, pcImprovementMark, isPcPriorMarkOf, pcPickedSpeedMark, pcTypedSpeedMark, pcClaimedTraining, pcLineOwnership, pcPriorTraining, pcTrainingMark, pcPriorRanks, pcCappedPoints,
} from "./pcAcquire/marks.js";
import { releaseSharedPools, withoutLostPoolLinks, withoutPoolLinks } from "./pcAcquire/pools.js";
import { pcReconcileSpellGrants } from "./pcAcquire/grants.js";
import { pcReplacedClassFeatures } from "./pcAcquire/classReplacements.js";
import { pcAnsweredIncreases } from "./pcAcquire/scores.js";
import { pcSupersededIncreases } from "./pcAcquire/savedIncreases.js";
import {
  branchOfSpeed, pcAcceptedTraits, pcAcquireEntity, pcHasDefense, pcReconcileTraits, pcTraitLabel, sensePattern,
} from "./pcAcquire/traits.js";
import { resolveAcquirePlan } from "./pcAcquire/plan.js";
import { pcUpgradeAnswers, pcWithoutUpgradeRanks, type PcUpgradeAnswer } from "./pcAcquire/choices.js";
import { pcTraitsThroughLevel } from "./pcAcquire/traits.js";
import { PC_BRANCH_CHOICE, pcAskedAnswers, pcBranchChoices, pcDisplacedPools, pcSelectedBranches } from "./pcAcquire/branches.js";
import { detachRemovedClasses, relinkFeaturePreferences, withoutFeature } from "./pcAcquire/refresh.js";
import { pcCopyOwner, pcFeatHeir, type PcFeatHeir, pcFeatTarget, pcHandedOver, pcMayHaveUnseenHeir, pcWithFeatHeirs } from "./pcAcquire/sharedFeats.js";
import { pcOtherGrants, sameBackground, withoutPcBackgroundCustom } from "./pcAcquire/background.js";
import { PC_TRAINING_LISTS, pcHeldIdentity, pcSaveOf, pcSkillOf, type PcTrainingCategory, pcPickLabelIdentity } from "./pcTraining.js";
import { pcClassPreparations } from "./pcClassPreparations.js";
import { volumePage, wizardVolumeBuild, wizardVolumePlay } from "./pcWizard/volumes.js";
import { isPcMysticArcanumChoiceMark, pcExcessPreparations, pcSpellKey, pcSpellMarks } from "./pcSpellGrants.js";
import { poolClassEarned, poolClasses, tableEarned } from "./pcClassRules.js";
import { deathKnight } from "./pcPaladin/traits.js";
import { asiFeatId, asiFeatLevel, PC_OUTSIDE_PREFIX, pcLevelsCoveredBy, pcTotalLevel, pcUncoveredLevels } from "./pcLevels.js";
import { pcFeatureMasteryThroughLevel, pcHeldMasteries, pcMasteryMark, pcMasteryPicks } from "./pcMastery.js";
import { pcPlainMark } from "./pcBranchMarks.js";
import { holdsDemonHunter } from "./pcClassPrintings.js";
import { directDemonHunter, pcSubclassLevel } from "./pcSubclasses.js";
import { calculatePcSheet, PC_LIMITS, pcEffectMark, pcGrantedEffects } from "./pcSheet.js";
import { pcConstitutionChange, pcConstitutionWithItems, pcItemHitPoints } from "./pcVitals.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_LIMITS } from "./playerCharacter.js";

// ─── Change plans ─────────────────────────────────────────────────────────────
// resolveAcquirePlan says what an option adds; resolveChangePlan says what replacing or taking back an
// earlier answer takes away. It never adds: the caller runs the new option's acquire preview on the
// plan's build and sends one build save. What the player wrote or changed stays and is listed in `keeps`.

const GRANTING = new Set(["progression", "feature", "grant"]);
const CLASS_KINDS = new Set(["class", "subclass", "classFeature", "subclassFeature"]);
/** How deep the features a removed feature granted in turn are followed, as in the client's preview. */
const DEPTH = 6;

/**
 * The id of the feature an option picked outside a choice's list becomes (design §5). It is named after the
 * choice's decision key, so the `outsideList` note finds its feature without a field of its own: a standard
 * answer removes it, and no choice counts it as an answer. A key too long for an id is hashed.
 */
export function outsideFeatureId(decision: string): PcFeatureId {
  if (PC_OUTSIDE_PREFIX.length + decision.length <= PC_LIMITS.localId) return `${PC_OUTSIDE_PREFIX}${decision}` as PcFeatureId;
  let hash = 0x811c9dc5;
  for (const char of decision) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return `${PC_OUTSIDE_PREFIX}${decision.slice(0, PC_LIMITS.localId - PC_OUTSIDE_PREFIX.length - 9)}#${hash.toString(36)}` as PcFeatureId;
}

/** Whether a feature is an option picked outside a choice's list. */
export const isOutsideFeature = (feature: Pick<PcFeature, "id">) => feature.id.startsWith(PC_OUTSIDE_PREFIX);

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const abilityOf = (value: string | undefined): PcAbility | undefined => ABILITY_KEYS.find(key => key === value?.trim().toLowerCase().slice(0, 3));
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The class a removal is limited to; undefined for an answer that belongs to no class. */
type Scope = PcClassId | undefined;
/** A feature belongs to a class's answer when it is linked to that class or to none. Another answer's feature links no class. */
const inScope = (feature: PcFeature, scope: Scope) => scope === undefined ? feature.classId === undefined : feature.classId === undefined || feature.classId === scope;

/** An option whose uses and spell list go with it, unless a feature that stays still holds it. */
interface GoneOption { id: number; scope: Scope; heldAsFeature: boolean }
type FilterChoice = Extract<PcCatalogChoice, { kind: "feat" | "optionalFeature" }>;

// Catalog status is keyed by local origin even when its link is redacted. Pending rows
// belong only to the preview. They never become instructions in the build save. The carried items, when the sheet
// has them, enter both calculations as they do on the server, so an item's score counts in the preparation limits.
type ChangeInput = PcChangeInput & Pick<PcSheet, "catalogStates"> & { inventory?: Pick<PcSheet["inventory"], "items"> };
type ChangePlan = PcChangePlan & { pending: PcChangeRemoval[] };

interface Draft {
  input: ChangeInput;
  options: ReadonlyMap<number, PcCatalogOptionDetail>;
  total: number;
  classes: PcClass[];
  build: PcBuild;
  scores: Record<PcAbility, number>;
  /** The maximum at the Constitution held before the change: only the levels it takes come off here. */
  hp: number;
  goneOrigins: Set<PcOrigin>;
  goneFeatures: Set<string>;
  /** The features whose owner goes: gone, or kept as the player's own text. */
  dropped: Set<string>;
  goneOptions: GoneOption[];
  /** Options that went, whose speeds are settled once the build is. */
  goneDetails: PcCatalogOptionDetail[];
  /** Of those, the ones a feature's pick held, with its marks: only a speed the pick gave is its to take. */
  gonePicks: Map<PcCatalogOptionDetail, readonly string[]>;
  /** The speed modes a gone owner found typed on the sheet (`pcTypedSpeedMark`): the player's, so they stay. */
  typedSpeeds: Set<string>;
  /** The answer the change sets: the new option is not a remaining answer, its acquire runs after the plan. */
  replaced?: Extract<PcChange, { kind: "subclass" | "species" | "background" }>;
  retakenBackground?: PcBuildOrigin;
  gonePools: Set<string>;
  increases: PcChangeRemoval[];
  lastRemoves: PcChangeRemoval[];
  keeps: PcChangeRemoval[];
  pending: PcChangeRemoval[];
  touched: Set<number>;
  /** The improvement feats a moved level gives another character level, under their old ids until the build is settled. */
  improvements: Map<PcFeatureId, number>;
  /** The feats whose owner goes and that one that stays gives too. Without an heir, only the save can tell whether one does. */
  handedOver: ReadonlyMap<string, PcFeatHeir | undefined>;
}

/** The preparations a plan takes back while their spells stay in its build: a lowered limit's newest excess (Q69). */
export const pcPlanUnprepared = (plan: Pick<PcChangePlan, "build" | "drops">): string[] => plan.drops.preparedSpellIds
  .filter(id => volumePage(id) || plan.build.spellSources.some(source => source.spells.some(spell => spell.id === id)));

/**
 * `plan` with its Q69 trim worked out again on the build and entity its save stores once the save's acquisitions are
 * applied (19-R3): a moved level's new features can raise or lower a limit the plan alone cannot see. The Removes
 * lines and the drops then name exactly the list the save confirms. With no acquisition, `acquired` is the plan's own
 * build and entity, and the trim is the plan's.
 */
export function pcAcquiredTrim<P extends PcChangePlan>(input: ChangeInput, plan: P, acquired: { build: PcBuild; entity: PcAcquireEntity }): P {
  const items = input.inventory?.items ?? [];
  const books = wizardVolumeBuild(acquired.build, items);
  const spells = books.spellSources.flatMap(source => source.spells);
  const kept = new Set(spells.map(spell => spell.id));
  const play = pcClassPreparations(books, wizardVolumePlay(books, input.play, items));
  const after = calculatePcSheet({ ...input.entity, ...plan.entity, ...acquired.entity }, acquired.build, play, items);
  const unprepared = pcExcessPreparations({ build: input.build, calculated: () => calculatePcSheet(input.entity, input.build, input.play, items) },
    { build: acquired.build, calculated: after }, play.preparedSpellIds.filter(id => kept.has(id)));
  const shown = new Set(pcPlanUnprepared(plan));
  if (shown.size === unprepared.length && unprepared.every(id => shown.has(id))) return plan;
  const trimRow = (row: PcChangeRemoval) => row.what === "spell" && row.id !== undefined && shown.has(row.id);
  const rows = spells.filter(spell => unprepared.includes(spell.id))
    .map(spell => ({ what: "spell" as const, id: spell.id, label: `${spell.name} (no longer prepared)` }));
  // In the place the plan lists them: after the features, pools, sources and spells the change removes.
  const first = plan.removes.findIndex(row => trimRow(row) || !["feature", "pool", "spellSource", "spell"].includes(row.what));
  const at = first === -1 ? plan.removes.length : first;
  const rest = plan.removes.filter(row => !trimRow(row));
  const removes = [...rest.slice(0, at), ...rows, ...rest.slice(at)];
  const preparedSpellIds = input.play.preparedSpellIds.filter(id => (plan.drops.preparedSpellIds.includes(id) && !shown.has(id)) || unprepared.includes(id));
  return { ...plan, removes, drops: { ...plan.drops, preparedSpellIds } };
}

/**
 * What replacing or taking back one answer removes and keeps, with the build and entity fields after
 * the removal. Pure. `options` includes the held options, their references and the replacement
 * whose fixed skills can sustain a remaining Expertise answer.
 */
export function resolveChangePlan(
  input: ChangeInput, change: PcChange, options: ReadonlyMap<number, PcCatalogOptionDetail>,
): ChangePlan {
  const heirs = new Map<string, PcFeatHeir | undefined>();
  // Which owner takes a feat over is known once everything that goes is. Each one kept keeps what is held for it, so more can follow.
  for (;;) {
    const { plan, draft } = planChange(input, change, options, heirs);
    const found = draft && nextFeatHeir(draft);
    if (!found) return plan;
    heirs.set(found.id, found.heir);
  }
}

/** A feat the change would take although an owner that stays gives it too (`pcFeatHeir`), or may do so unseen: then without `heir`. */
function nextFeatHeir(draft: Draft): { id: PcFeatureId; heir?: PcFeatHeir } | undefined {
  const { input: { build }, options } = draft;
  const staying = new Set<string>(stayingOrigins(draft));
  const goes = (ref: PcOriginRef) => ref === "species" || ref === "background" ? !staying.has(ref) : draft.goneFeatures.has(ref.slice("feature:".length));
  // With the answers the change leaves.
  const after = { ...build, species: draft.build.species, features: build.features.map(feature => draft.build.features.find(({ id }) => id === feature.id) ?? feature) };
  for (const feature of build.features) {
    if (!draft.dropped.has(feature.id)) continue;
    const target = pcFeatTarget(options, feature);
    const heir = pcFeatHeir(after, feature, target, goes, options);
    if (heir) return { id: feature.id, heir };
    if (!pcKeepsOwnText(feature) && pcMayHaveUnseenHeir(after, feature, target, goes, draft.input.catalogStates)) return { id: feature.id };
  }
  return undefined;
}

function planChange(
  input: ChangeInput, change: PcChange, options: ReadonlyMap<number, PcCatalogOptionDetail>, handedOver: Draft["handedOver"],
): { plan: ChangePlan; draft?: Draft } {
  const { build } = input;
  const draft: Draft = {
    input, options, total: pcTotalLevel(build), classes: build.classes, build, scores: { ...input.entity.abilityScores }, hp: input.entity.hp,
    goneOrigins: new Set(), goneFeatures: new Set(), dropped: new Set(), goneOptions: [], goneDetails: [], gonePicks: new Map(), typedSpeeds: new Set(), gonePools: new Set(), increases: [], lastRemoves: [], keeps: [], pending: [], touched: new Set(), improvements: new Map(), handedOver,
  };
  switch (change.kind) {
    case "subclass": {
      draft.replaced = change;
      const entry = build.classes.find(candidate => candidate.id === change.classId);
      if (!entry) return { plan: refused(input, "The character has no such class.") };
      if (!entry.subclass && !change.to) return { plan: refused(input) };
      if (entry.subclass) dropSubclass(draft, entry);
      draft.classes = draft.classes.map(candidate => candidate.id === entry.id ? { ...withoutSubclass(candidate), ...(change.to ? { subclass: pcNewBuildOrigin(change.to) } : {}) } : candidate);
      // Class features the new subclass takes the place of go with the change.
      const next = change.to?.catalogId === undefined ? undefined : options.get(change.to.catalogId);
      for (const feature of pcReplacedClassFeatures(build, entry.id, next)) dropOrHold(draft, feature);
      break;
    }
    case "species":
    case "background": {
      const old = build[change.kind];
      if (!old && !change.to) return { plan: refused(input) };
      const again = change.kind === "background" && old !== undefined && change.to !== undefined && sameBackground(old, change.to);
      // The background held already keeps its answers, its open questions and what it gave. Its acquire then offers what the
      // character lacks of it. Only custom parts make taking it again a change: back to the printed ones, asked anew.
      // A typed one is the same with its book and page too: another text gives up the link of a hidden one.
      if (again && !old.custom && (old.catalogId !== undefined || (old.book === change.to!.book && old.page === change.to!.page))) break;
      draft.replaced = change;
      const next = { ...build };
      delete next[change.kind];
      if (change.to) {
        next[change.kind] = pcNewBuildOrigin(change.to);
        // An explicit reset of all marks distinguishes taking the same background anew from
        // editing its custom parts. The build and scores already have the old grants removed.
        if (again) {
          draft.retakenBackground = old;
          next.background = { ...pcNewBuildOrigin(change.to), applied: [] };
        }
      }
      if (change.kind === "species" && next.lineage !== undefined) {
        draft.lastRemoves.push({ what: "lineage", label: next.lineage });
        delete next.lineage;
      }
      draft.build = next;
      if (old && change.kind === "background") dropBackgroundCustom(draft, old);
      if (old) {
        if (!draft.retakenBackground) dropOriginText(draft, old);
        dropOrigin(draft, old, change.kind);
      }
      break;
    }
    case "removeLevels": {
      const records = build.levels ?? [];
      if (!records.some(record => record.level === change.fromLevel)) return { plan: refused(input, `Level ${change.fromLevel} has no record.`) };
      const gone = records.filter(record => record.level >= change.fromLevel);
      const left = loseHitPoints(draft, records, gone);
      for (const record of gone) draft.lastRemoves.push({ what: "level", id: String(record.level), label: `Level ${record.level}` });
      for (let level = change.fromLevel; level <= draft.total; level++) draft.touched.add(level);
      const lost = new Map<PcClassId, number>();
      gone.forEach(record => lost.set(record.classId, (lost.get(record.classId) ?? 0) + 1));
      for (const [classId, count] of lost) lowerClass(draft, classId, count);
      for (const feature of build.features) {
        const record = gone.find(row => feature.acquiredAtLevel === row.level);
        if (gone.some(row => feature.id === asiFeatId(row.level))) dropOrHold(draft, feature);
        else if (record && !feature.classId && !feature.from && !isOutsideFeature(feature)) hold(draft, feature, "unattributed");
      }
      draft.build = { ...draft.build, levels: left.filter(record => record.level < change.fromLevel) };
      // A species unlock follows total level, even when the lost level was in a different class.
      const total = pcTotalLevel({ ...draft.build, classes: draft.classes });
      // The 1 HP floor left when the first die goes is not a maximum the player chose. A kept maximum survives undo.
      const first = gone.find(row => row.level === 1);
      if (!total && first) draft.build = { ...draft.build, startingHitPoints: first.hp || first.rollOwed ? "max" : "keep" };
      // A feat that stays loses only the mastery picks of its awards above the new character level (06-R6).
      draft.build = { ...draft.build, features: draft.build.features.map(feature => feature.source.catalogId === undefined ? feature
        : pcFeatureMasteryThroughLevel(feature, draft.options.get(feature.source.catalogId), total)) };
      const species = pcSpeciesThroughLevel(build, draft.options.get(build.species?.catalogId ?? -1), total);
      if (species !== build) {
        draft.build = { ...draft.build, species: species.species };
        build.pools.filter(pool => !species.pools.includes(pool)).forEach(pool => draft.gonePools.add(pool.id));
      }
      for (const pool of build.pools) {
        const { scaling } = pool;
        if (pool.resourceKey !== undefined && scaling?.kind === "table" && scaling.by === "characterLevel"
          && (total === 0 || !tableEarned(scaling.table, total))) draft.gonePools.add(pool.id);
      }
      break;
    }
    case "class": {
      const records = build.levels ?? [];
      const record = records.find(candidate => candidate.level === change.level);
      if (!record) return { plan: refused(input, `Level ${change.level} has no record.`) };
      if (!build.classes.some(entry => entry.id === change.toClassId)) return { plan: refused(input, "The character has no such class.") };
      if (record.classId === change.toClassId) return { plan: refused(input) };
      if (change.level === 1) return { plan: refused(input, "The first level's class is the starting class; it cannot move to another class.") };
      lowerClass(draft, record.classId, 1);
      draft.classes = draft.classes.map(entry => entry.id === change.toClassId ? { ...entry, level: entry.level + 1 } : entry);
      // The class that gains the level can give the first use of a pool both share.
      for (const pool of build.pools) {
        const from = poolClasses(pool.scaling);
        if (from.length > 1 && poolClassEarned(from, draft.classes)) draft.gonePools.delete(pool.id);
      }
      // The hit points were rolled on the old class's die: the stop asks for them again.
      const left = loseHitPoints(draft, records, [record]);
      if (record.hp) draft.lastRemoves.push({ what: "level", id: String(record.level), label: `Hit points of level ${record.level}` });
      draft.build = { ...draft.build, levels: left.map(entry => entry.level === record.level ? {
        level: entry.level, classId: change.toClassId, spells: [], ...(record.hp || record.rollOwed ? { rollOwed: true } : {}),
        ...(record.covered ? { covered: record.covered } : {}),
      } : entry) };
      draft.touched.add(change.level);
      records.filter(entry => entry.level > change.level && (entry.classId === record.classId || entry.classId === change.toClassId))
        .forEach(entry => draft.touched.add(entry.level));
      moveImprovements(draft, change.level);
      break;
    }
  }
  return { plan: settle(draft), draft };
}

// ─── Refusals ─────────────────────────────────────────────────────────────────

const entityOf = (entity: PcChangeInput["entity"]): PcChangeEntity => ({
  ...pcAcquireEntity(entity), hp: entity.hp,
});

/** No change. With a reason, the plan's one `keeps` line says why the change was refused. */
const refused = ({ build, entity }: PcChangeInput, reason?: string): ChangePlan => ({
  build, entity: entityOf(entity), removes: [], pending: [], keeps: reason ? [{ what: "level", label: reason }] : [], touchedLevels: [],
  drops: { preparedSpellIds: [], spentPoolIds: [] },
});

// ─── Levels ───────────────────────────────────────────────────────────────────

/**
 * The recorded gains of the levels `gone`, each with the Constitution held and at least 1, come off the maximum. So does what
 * the levels a total typed there counts gained since: they owe their rolls again in the `records` returned. A level without
 * a record of hit points takes nothing.
 */
function loseHitPoints(draft: Draft, records: readonly PcLevelRecord[], gone: readonly PcLevelRecord[]): PcLevelRecord[] {
  const con = scoreModifier(draft.input.entity.abilityScores.con);
  const levels = new Set(gone.map(({ level }) => level));
  const freed = pcLevelsCoveredBy(records, levels);
  const lost = gone.reduce((sum, { hp }) => hp ? sum + Math.max(1, hp.value + con) : sum, 0)
    + freed.reduce((sum, { covered }) => sum + con - covered!.modifier, 0);
  const [min, max] = PLAYER_CHARACTER_LIMITS.hp;
  if (lost !== 0) draft.hp = Math.min(max, Math.max(min, draft.hp - lost));
  freed.forEach(({ level }) => draft.touched.add(level));
  return pcUncoveredLevels(records, levels);
}

/**
 * What the maximum gains once the own Constitution score goes from `from` to `to` (`pcConstitutionChange`), with what the
 * items in `rows` make of both: an item that sets 19 leaves nothing to gain from 14 to 16. Negative for a loss.
 */
export function pcConstitutionGain(before: PcBuild, after: PcBuild, from: number, to: number, rows: readonly PcInventoryRow[]): number {
  const items = (own: number) => pcItemHitPoints(after, own, pcConstitutionWithItems(after, own, rows));
  return pcConstitutionChange(before, after, from, to) + items(to) - items(from);
}

/** `hp`, a maximum that counts the levels of `after` at the score `from`, once that score is `to`. The rest of it stays as it was. */
export function pcConstitutionHitPoints(
  hp: number, before: PcBuild, after: PcBuild, from: number, to: number, rows: readonly PcInventoryRow[],
): number {
  const moved = hp + pcConstitutionGain(before, after, from, to, rows);
  return Math.min(PLAYER_CHARACTER_LIMITS.hp[1], Math.max(PLAYER_CHARACTER_LIMITS.hp[0], moved));
}

/** The class level at which a class option's subclass arrives. */
const subclassLevel = (option: PcCatalogOptionDetail | undefined) => option && pcSubclassLevel(option.references, option.metadata.subclassEntryLevel);

/** The class level each record of a class stands for: the last record is the class's level, the ones before count down. */
function classLevelOf(build: PcBuild, entry: PcClass, level: number): number | undefined {
  const records = (build.levels ?? []).filter(record => record.classId === entry.id);
  const at = records.findIndex(record => record.level === level);
  return at < 0 ? undefined : at + 1;
}

/** The class features a feat is taken in place of: the improvement, and the boon of level 19. */
const IMPROVEMENT = /^(ability score improvement|epic boon)$/i;

/** Whether the class's records give such a feature at this class level; undefined when they cannot be read. */
function givesImprovement(draft: Draft, classId: PcClassId, level: number): boolean | undefined {
  const id = draft.input.build.classes.find(entry => entry.id === classId)?.origin.catalogId;
  const option = id === undefined ? undefined : draft.options.get(id);
  return option?.references.some(reference => reference.relation === "progression" && reference.level === level
    && IMPROVEMENT.test(reference.option.name.trim()));
}

/** The class and class level a character level's record stands for. */
function standsFor(build: PcBuild, level: number): { classId: PcClassId; level: number } | undefined {
  const record = build.levels?.find(row => row.level === level);
  return record && { classId: record.classId, level: build.levels!.filter(row => row.classId === record.classId && row.level <= level).length };
}

type Improvements = { places: Map<PcFeatureId, number>; left?: PcFeature };

/**
 * Where the feats taken for an improvement (`asiFeatId`) stand once `after` gave a level of `before` to another class: a
 * feat belongs to its class level, so to the record that holds that one now. One an earlier change moved returns to the
 * class level it stood on (`pcImprovementHome`) when no other feat holds it and `returns` says so. `left` is the feat whose
 * class level is gone.
 */
function improvementPlaces(before: PcBuild, after: PcBuild, returns: (feature: PcFeature, level: number) => boolean): Improvements {
  const places = new Map<PcFeatureId, number>();
  let left: PcFeature | undefined;
  const away: { feature: PcFeature; home: { classId: PcClassId; level: number } }[] = [];
  for (const feature of before.features) {
    const level = asiFeatLevel(feature.id);
    const was = level === undefined ? undefined : standsFor(before, level);
    if (!was) continue;
    const to = atClassLevel(after, was.classId, was.level);
    if (to === undefined) left = feature;
    else places.set(feature.id, to);
    const home = pcImprovementHome(feature.source);
    if (home) away.push({ feature, home });
  }
  // The level one feat leaves can be the one another returns to.
  for (let found = true; found;) {
    found = false;
    for (const { feature, home } of away) {
      const to = atClassLevel(after, home.classId, home.level);
      if (to === undefined || [...places.values()].includes(to) || !returns(feature, to)) continue;
      places.set(feature.id, to);
      if (left === feature) left = undefined;
      found = true;
    }
  }
  return { places, left };
}

/**
 * `build`, a copy of `before` with the features still under their old ids, with the marks of the feats a class change moved:
 * `left` gets the class level it stood on, unless it has an earlier one, and a feat back on its own loses it.
 */
function withImprovementHomes(build: PcBuild, before: PcBuild, after: PcBuild, places: ReadonlyMap<PcFeatureId, number>, left?: PcFeature): PcBuild {
  let changed = false;
  const features = build.features.map(feature => {
    const to = places.get(feature.id);
    const held = pcImprovementHome(feature.source);
    const home = held ?? (left?.id === feature.id ? standsFor(before, asiFeatLevel(feature.id)!) : undefined);
    if (to === undefined || !home) return feature;
    const now = standsFor(after, to);
    const back = now?.classId === home.classId && now.level === home.level;
    if (back === !held) return feature;
    changed = true;
    const applied = (feature.source.applied ?? []).filter(mark => !mark.startsWith(PC_IMPROVEMENT_MARK));
    return { ...feature, source: withApplied(feature.source, back ? applied : [...applied, pcImprovementMark(home)]) };
  });
  return changed ? { ...build, features } : build;
}

/** The level a feat held at `level` keeps: its own, or where another feat stands there now, the one that made free. */
function freeImprovementLevel(places: ReadonlyMap<PcFeatureId, number>, level: number): number {
  for (let at = level; ;) {
    const arrived = [...places].find(([, to]) => to === at);
    if (!arrived) return at;
    at = asiFeatLevel(arrived[0])!;
  }
}

/**
 * The levels the feat without its class level can stand on: the one that holds the class level the change added, which may
 * be later than the moved record, then the moved record. The first makes a change and its way back end where they began.
 */
function leftImprovementLevels(after: PcBuild, movedLevel: number): number[] {
  const classId = standsFor(after, movedLevel)?.classId;
  const added = after.levels?.reduce((last, row) => row.classId === classId ? Math.max(last, row.level) : last, movedLevel) ?? movedLevel;
  return added === movedLevel ? [movedLevel] : [added, movedLevel];
}

/**
 * The improvement feats follow their class level, or return to the one an earlier change moved them from. The one whose class level is gone takes the improvement the changed
 * level brings its new class (`leftImprovementLevels`) while no other feat holds it, else it goes. Where the records cannot
 * say, or never gave its class level an improvement, it stays and is listed.
 */
function moveImprovements(draft: Draft, movedLevel: number) {
  const { build } = draft.input;
  const { places, left } = improvementPlaces(build, draft.build, (_feature, to) => {
    const now = standsFor(draft.build, to)!;
    return givesImprovement(draft, now.classId, now.level) === true;
  });
  if (left) {
    const level = asiFeatLevel(left.id)!;
    const was = standsFor(build, level)!;
    const taken = new Set(places.values());
    const gives = leftImprovementLevels(draft.build, movedLevel).map(to => {
      const now = standsFor(draft.build, to)!;
      return { to, gives: !taken.has(to) && givesImprovement(draft, now.classId, now.level) };
    });
    const open = gives.find(row => row.gives);
    if (open) places.set(left.id, open.to);
    else {
      if (gives.every(row => row.gives === false) && givesImprovement(draft, was.classId, was.level)) dropOrHold(draft, left);
      else hold(draft, left, "unattributed");
      if (!draft.goneFeatures.has(left.id)) places.set(left.id, freeImprovementLevel(places, level));
    }
  }
  // The stamp of the level goes along, on the feat and on what is held for it. One the player placed elsewhere stays.
  const stamps = new Map<PcFeatureId, number>();
  for (const [id, to] of places) {
    const level = asiFeatLevel(id)!;
    if (level === to) continue;
    draft.improvements.set(id, to);
    const held = heldFor(build, id);
    for (const feature of build.features) if (held.has(feature.id) && feature.acquiredAtLevel === level) stamps.set(feature.id, to);
  }
  if (stamps.size) draft.build = { ...draft.build, features: draft.build.features.map(feature =>
    stamps.has(feature.id) ? { ...feature, acquiredAtLevel: stamps.get(feature.id) } : feature) };
  draft.build = withImprovementHomes(draft.build, build, draft.build, places, left);
}

/** A feature with the ones held for its picks and awards, and for theirs. */
function heldFor(build: PcBuild, id: PcFeatureId): Set<PcFeatureId> {
  const held = new Set([id]);
  for (const owner of held) for (const { id: child, from, source } of build.features) {
    if (from?.ref === `feature:${owner}` || source.applied?.includes(`${PC_AWARD_MARK}feature:${owner}`)) held.add(child);
  }
  return held;
}

/** Lowering a class invalidates only answers the catalog places above its new level.
 * The server uses this on its own stored answers, even if the client sent none. */
export function answersThroughLevel(origin: PcBuildOrigin, option: PcCatalogOptionDetail | undefined, level: number): PcBuildOrigin {
  if (origin.catalogId === undefined) return origin;
  // A hidden or reimported subclass can lack its old question. Its accepted book marks still know the award level.
  const books = pcSpellMarks(origin).filter(mark => mark.line === "book");
  const groups = new Map(option?.metadata.groups?.map(group => [group.id, group.level]));
  const above = [
    ...origin.choices.filter(answer => books.some(mark => mark.choice === pcSpellKey(answer.key) && mark.level > level)),
    ...[...option?.choices ?? [], ...option ? pcBranchChoices(option) : []].filter(choice => (choice.level ?? groups.get(choice.branch?.groupId ?? "") ?? 0) > level
      && !books.some(mark => mark.choice === pcSpellKey(choice.key))),
  ];
  if (!above.length) return origin;
  const choices = origin.choices.filter(answer => !above.some(choice => choice.key === answer.key));
  // An award above the level goes with its answer: its typed marks and the ownership marks of its lines (02-R3).
  const keys = above.map(choice => choice.key);
  const applied = origin.applied?.filter(mark => !above.some(choice => mark.startsWith(`choice.${choice.key}.`) || mark === pcMasteryMark(choice.key))
    && !isPcPriorMarkOf(mark, keys));
  return withApplied({ ...origin, choices }, applied ?? []);
}

/**
 * A species at a lowered character level, never below 1, as it is held without a class too: without the answers asked above it and the uses those gave. The effects they
 * marked go when the traits are settled (`pcReconcileTraits`).
 */
export function pcSpeciesThroughLevel(build: PcBuild, option: PcCatalogOptionDetail | undefined, total: number): PcBuild {
  const { species } = build;
  if (!species || !option || species.catalogId !== option.id) return build;
  const kept = answersThroughLevel(species, option, Math.max(1, total));
  if (kept === species) return build;
  const gone = new Set<string>(pcDisplacedPools(build, "species", option, pcSelectedBranches(option, kept.choices ?? [])).map(pool => pool.id));
  return withoutPoolLinks({ ...build, species: kept, pools: build.pools.filter(pool => !gone.has(pool.id)) }, gone);
}

/** A class loses its top `count` levels: what arrived at them goes, and its subclass when it arrived above them. */
function lowerClass(draft: Draft, classId: PcClassId, count: number) {
  const entry = draft.input.build.classes.find(candidate => candidate.id === classId);
  if (!entry) return;
  const level = entry.level - count;
  const option = entry.origin.catalogId !== undefined ? draft.options.get(entry.origin.catalogId) : undefined;
  const subclass = entry.subclass?.catalogId !== undefined ? draft.options.get(entry.subclass.catalogId) : undefined;
  const removed = draft.input.build.levels?.filter(record => record.classId === classId).slice(level) ?? [];
  const progression = [option, subclass].flatMap(owner => owner?.references ?? []).filter(ref => ref.relation === "progression");
  // A nested feature follows its heading. Removing the heading already removes its grants through dropCopies.
  const nested = new Set<number>();
  for (const feature of draft.input.build.features) {
    if (feature.classId !== classId || feature.source.catalogId === undefined) continue;
    const parent = draft.options.get(feature.source.catalogId);
    if (!parent || (parent.kind !== "classFeature" && parent.kind !== "subclassFeature")) continue;
    for (const id of grantedCopies(draft, parent, classId).keys()) nested.add(id);
  }
  for (const feature of draft.input.build.features) {
    const ref = feature.from?.ref;
    const linked = ref === `class:${classId}` || ref === `subclass:${classId}`;
    // An improvement's feat goes by the level it stands on, also one the player gave this class.
    if ((feature.classId !== classId && !linked) || asiFeatLevel(feature.id) !== undefined) continue;
    const owner = ref === `subclass:${classId}` ? subclass : option;
    // Moving an earlier record can leave a still-earned grant or pick stamped on the last level.
    // Use that record only when neither a progression grant nor an owning choice identifies the feature.
    const grants = feature.from ? [] : progression.filter(grant => grant.option.id === feature.source.catalogId);
    const grant = grants.find(candidate => candidate.level === feature.level) ?? grants[0];
    const rule = linked ? owner?.choices.find(choice => choice.key === feature.from?.choice) : grant;
    // A class feature's pick follows it (`dropOrHold`) and its own level, wherever its record moved.
    const nestedGrant = ref?.startsWith("feature:") || !feature.from && feature.source.catalogId !== undefined && nested.has(feature.source.catalogId);
    const lostRecord = !rule && !nestedGrant && removed.some(record => record.level === feature.acquiredAtLevel);
    if (level <= 0 || (rule?.level ?? feature.level ?? 0) > level || lostRecord) {
      dropOrHold(draft, feature);
    }
  }
  // A feature that stays gives up the answers asked above its class's new level (C6c-4 R2).
  if (level > 0) draft.build = { ...draft.build, features: draft.build.features.map(feature => {
    const held = feature.classId === classId && feature.source.catalogId !== undefined ? draft.options.get(feature.source.catalogId) : undefined;
    // The questions of a feature hidden from the viewer cannot be read here: the save drops the answers above the level.
    if (feature.classId === classId && feature.source.catalogId === undefined && draft.input.catalogStates?.[`feature:${feature.id}`] !== undefined
      && !draft.goneFeatures.has(feature.id) && feature.choices.some(answer => answer.key.startsWith(PC_BRANCH_CHOICE))) {
      draft.pending.push({ what: "feature", id: feature.id, label: `${feature.name}: any benefits chosen above level ${level}` });
    }
    const choices = held ? pcAskedAnswers(held, feature.choices, level) : feature.choices;
    return choices === feature.choices ? feature : { ...feature, choices };
  }) };
  // Undo can take a granting feature while its origin stays (Readiness at 4 of a subclass entered at 3, 08-R8).
  holdHiddenNestedAwards(draft, classId);
  if (level <= 0) {
    draft.lastRemoves.push({ what: "class", label: entry.origin.name });
    dropOrigin(draft, entry.origin, `class:${classId}`, classId);
    if (entry.subclass) dropSubclass(draft, entry);
    draft.classes = draft.classes.filter(candidate => candidate.id !== classId);
    return;
  }

  let lowered: PcClass = { ...entry, level };
  const left = subtractMarks(draft, entry.origin, option, contextOf(draft, classId), { aboveLevel: level });
  lowered.origin = answersThroughLevel(pcTraitsThroughLevel(left ? withApplied(entry.origin, left) : entry.origin, option, level), option, level);
  // The fixed hero choices start at creation. Saved loans still leave with their printed level.
  const fixed = deathKnight(entry) && (!subclass || subclass.metadata.paladin === "ebon")
    || holdsDemonHunter(entry, option) && (!subclass || directDemonHunter(subclass, entry.origin.catalogId));
  const arrives = fixed ? 1 : subclassLevel(option);
  if (entry.subclass && arrives !== undefined && level < arrives) {
    dropSubclass(draft, entry);
    lowered = withoutSubclass(lowered);
  } else if (entry.subclass) {
    const kept = subtractMarks(draft, entry.subclass, subclass, contextOf(draft, classId), { aboveLevel: level });
    lowered.subclass = answersThroughLevel(pcTraitsThroughLevel(kept ? withApplied(entry.subclass, kept) : entry.subclass, subclass, level), subclass, level);
  }
  draft.classes = draft.classes.map(candidate => candidate.id === classId ? lowered : candidate);

  // A use whose table starts above the new level, as the acquire plan leaves it out until then. One whose table
  // already earned a use and later ends in 0 stays in the build; one shared across classes stays while any of them
  // has reached its first use.
  for (const pool of draft.input.build.pools) {
    const { scaling } = pool;
    const from = poolClasses(scaling);
    if (pool.resourceKey !== undefined && from.some(row => row.classId === classId) && !poolClassEarned(from, draft.classes)) draft.gonePools.add(pool.id);
  }
}

function withApplied<T extends PcOrigin>(origin: T, applied: string[]): T {
  const next: T = { ...origin, applied };
  if (applied.length === 0) delete next.applied;
  return next;
}

/** A subclass link's casting block is the subclass's while it links the catalog, so it goes with it. */
function withoutSubclass(entry: PcClass): PcClass {
  const next = { ...entry };
  delete next.subclass;
  if (entry.subclass?.catalogId !== undefined && entry.rules && "subclassSpellcasting" in entry.rules) {
    const rules = { ...entry.rules };
    delete rules.subclassSpellcasting;
    next.rules = rules;
  }
  return next;
}

function dropSubclass(draft: Draft, entry: PcClass) {
  if (!entry.subclass) return;
  if (!draft.replaced) draft.lastRemoves.push({ what: "subclass", label: entry.subclass.name });
  dropOrigin(draft, entry.subclass, `subclass:${entry.id}`, entry.id);
  const arrives = subclassLevel(entry.origin.catalogId !== undefined ? draft.options.get(entry.origin.catalogId) : undefined);
  const record = (draft.input.build.levels ?? []).find(candidate => candidate.classId === entry.id && classLevelOf(draft.input.build, entry, candidate.level) === arrives);
  if (record) draft.touched.add(record.level);
}

// ─── Origins and features ─────────────────────────────────────────────────────

const contextOf = (draft: Draft, classId?: PcClassId, featureId?: PcFeature["id"]): PcAcquireContext => ({
  build: draft.input.build, entity: draft.input.entity, characterLevel: draft.total,
  ...(classId !== undefined ? { classId } : {}), ...(featureId !== undefined ? { featureId } : {}),
});

/** The level up to which an option's references were reached: its class's level for a class option, else the character's. */
function reachedLevel(draft: Draft, option: PcCatalogOptionDetail, scope: Scope): number {
  const entry = scope !== undefined && CLASS_KINDS.has(option.kind) ? draft.input.build.classes.find(candidate => candidate.id === scope) : undefined;
  return entry?.level ?? draft.total;
}

/** Only reached, direct grants. Being offered by a choice is never evidence of ownership. */
function fixedAwards(option: PcCatalogOptionDetail, limit: number) {
  const offered = new Set(option.choices.flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []));
  return option.references.flatMap(reference => {
    if (!GRANTING.has(reference.relation) || offered.has(reference.option.id)) return [];
    const level = reference.level ?? (reference.relation === "grant" ? undefined : reference.option.level);
    return level === undefined || level <= limit ? [{ id: reference.option.id, kind: reference.option.kind, level }] : [];
  });
}

/**
 * A player sends redacted features back unchanged. Only the locked copy can tie an award to
 * the lost class level or origin. Reserve the copies still earned in that scope before releasing
 * any, including a single copy shared by a class and its subclass.
 */
export function pcWithoutLostAwards(
  before: PcBuild, next: PcBuild, candidates: ReadonlySet<PcFeatureId>, options: ReadonlyMap<number, PcCatalogOptionDetail>,
): PcBuild {
  const owners = pcTrainingOwners(before);
  const removed = new Set<string>();
  const awards = (build: PcBuild) => pcTrainingOwners(build).flatMap(({ ref, origin, classId }) => {
    const option = origin.catalogId === undefined ? undefined : options.get(origin.catalogId);
    if (!option) return [];
    const entry = CLASS_KINDS.has(option.kind) && build.classes.find(row => row.id === classId);
    return fixedAwards(option, entry ? entry.level : pcTotalLevel(build))
      .filter(award => !(origin.custom?.feat && award.kind === "feat"))
      .map(award => ({ ...award, ref, scope: pcGrantClassId(option.kind, award.kind, classId) }));
  });
  const prior = awards(before);
  // A nested grant can lose its parent on the previous pass.
  for (let depth = 0; depth <= DEPTH; depth++) {
    const retained = awards(next);
    const current = pcTrainingOwners(next);
    const count = removed.size;
    for (const feature of before.features) {
      const { id, classId, source, from } = feature;
      if (!candidates.has(id) || removed.has(id) || feature.extra || feature.sourceParagraphs || isOutsideFeature(feature)) continue;
      if (from) {
        const owner = owners.find(row => row.ref === from.ref);
        if (!owner?.origin.catalogId) continue;
        const same = owner.origin.catalogId === current.find(row => row.ref === from.ref)?.origin.catalogId;
        const choice = options.get(owner.origin.catalogId)?.choices.find(row => row.key === from.choice);
        const level = next.classes.find(row => row.id === owner.classId)?.level;
        if (same && (level === undefined || choice?.level === undefined || choice.level <= level)) continue;
      } else {
        // An independently linked copy can even have the same class and level as the award.
        const issued = source.applied?.find(mark => mark.startsWith(PC_AWARD_MARK))?.slice(PC_AWARD_MARK.length);
        if (!issued) continue;
        const matches = (award: typeof prior[number]) => award.id === source.catalogId && award.scope === classId;
        const earned = retained.filter(matches);
        // Check for an actual loss, even when editing a different part of the sheet or after
        // a catalog revision. A surviving owner can also have taken over a shared copy.
        const lost = prior.filter(matches).some(old => !earned.some(row => row.ref === old.ref && row.level === old.level));
        const original = owners.find(row => row.ref === issued);
        const dropped = original && !current.some(row => row.ref === issued && row.origin.catalogId === original.origin.catalogId);
        if ((!lost && !dropped) || earned.some(award => award.level === feature.level)) continue;
        const copies = next.features.filter(row => row.source.catalogId === source.catalogId && row.classId === classId
          && row.source.applied?.some(mark => mark.startsWith(PC_AWARD_MARK)));
        const reserved = Math.max(0, ...earned.map(award => earned.filter(other => other.ref === award.ref).length));
        if (copies.length <= reserved) continue;
      }
      removed.add(id);
      pcPickedFrom(next, id).gone.forEach(gone => removed.add(gone.id));
      next = withoutFeature(next, id, options);
    }
    if (removed.size === count) break;
  }
  return relinkFeaturePreferences(next, removed);
}

/**
 * `next`, a save of `stored`, without the features held for a class feature's pick it gave up: that feature is gone or
 * links another option, or its stored answer named the pick and the new one does not. One whose text the player changed
 * stays as their own. An answer that never made its feature loses nothing. `options`: the parents whose package question
 * the save answers anew, hidden targets included, for the picks their packages made without an answer, and what tells who
 * else gives a feat that would go (`pcHeirOptionIds`): that one keeps it.
 */
export function pcWithoutLostFeaturePicks(stored: PcBuild, next: PcBuild, options?: ReadonlyMap<number, PcCatalogOptionDetail>): PcBuild {
  const lost = pcLostFeaturePicks(stored, next, options);
  if (!lost.length) return next;
  const own = new Set<string>(lost.filter(pcKeepsOwnText).map(feature => feature.id));
  const shared = pcWithFeatHeirs(pcWithoutPickLink(next, own), lost.filter(feature => !own.has(feature.id)), options ?? new Map());
  const build = shared.going.reduce((left, feature) => withModelRecovery(stored, left, withoutFeature(left, feature.id), feature), shared.build);
  const kept = new Set<string>(build.features.map(feature => feature.id));
  return relinkFeaturePreferences(build, new Set(next.features.map(feature => feature.id).filter(id => !kept.has(id))));
}

/** The features `pcWithoutLostFeaturePicks` settles; those held for their own picks follow them. */
export function pcLostFeaturePicks(stored: PcBuild, next: PcBuild, options?: ReadonlyMap<number, PcCatalogOptionDetail>): PcFeature[] {
  const names = (parent: PcFeature, choice: string, answers: ReturnType<typeof pcAnswersPick>) =>
    parent.choices.some(answer => answer.key === choice && answer.selections.some(answers));
  const selects = (parent: PcFeature, { groupId, alternativeId }: { groupId: string; alternativeId: string }) =>
    parent.choices.some(answer => answer.key === `${PC_BRANCH_CHOICE}${groupId}` && answer.selections[0]?.key === alternativeId);
  return next.features.filter(feature => {
    const { from } = feature;
    if (!from?.ref.startsWith("feature:")) return false;
    const was = stored.features.find(feature => `feature:${feature.id}` === from.ref);
    const now = next.features.find(feature => `feature:${feature.id}` === from.ref);
    if (!was || !now || now.source.catalogId !== was.source.catalogId) return true;
    const branch = options?.get(was.source.catalogId ?? 0)?.choices.find(choice => choice.key === from.choice)?.branch;
    if (branch && selects(was, branch) && !selects(now, branch)) return true;
    const answers = pcAnswersPick(stored, feature);
    return names(was, from.choice, answers) && !names(now, from.choice, answers);
  });
}

/** How many copies of each option an option grants directly, as its acquire plan adds them. */
function grantedCopies(draft: Draft, option: PcCatalogOptionDetail, scope: Scope): Map<number, number> {
  const limit = reachedLevel(draft, option, scope);
  const copies = new Map<number, number>();
  const count = (id: number) => copies.set(id, (copies.get(id) ?? 0) + 1);
  for (const { id } of fixedAwards(option, limit)) count(id);
  // A choice pick is identified by feature.from, never by the set of options offered.
  return copies;
}

/**
 * A replaced background loses its custom increases and feat. Settle custom training alongside fixed
 * proficiencies and saved choices once all the removed features are known.
 */
function dropBackgroundCustom(draft: Draft, old: PcOrigin) {
  const { custom } = old;
  if (!custom) return;
  const { entity } = draft.input;
  const cleared = withoutPcBackgroundCustom(draft.input.build, { abilityScores: draft.scores, speeds: entity.speeds, senses: entity.senses });
  draft.scores = { ...cleared.entity.abilityScores };
  for (const { ability, amount } of custom.abilities ?? []) {
    draft.increases.push({ what: "abilityIncrease", id: `custom.${ability}`, label: `${old.name}: ${ability.toUpperCase()} +${amount}` });
  }
  const feat = custom.feat === undefined ? undefined : draft.input.build.features.find(feature => feature.id === custom.feat);
  // One another owner's pick holds too stays that one's.
  if (feat && pcCopyOwner(feat) === undefined) dropOrHold(draft, feat);
}

function atClassLevel(build: PcBuild, classId: PcClassId, level: number) {
  return build.levels?.filter(record => record.classId === classId)[level - 1]?.level;
}

/**
 * The feature that says where this one stands: itself when it has a class, a level or an award of its own, else the nearest
 * one it was picked in. A feat's or optional feature's pick can have none (the Cleric of a Magic Initiate taken at 4).
 */
function placedWith(build: PcBuild, feature: PcFeature): PcFeature {
  const placed = ({ classId, acquiredAtLevel, id, from }: PcFeature) => classId !== undefined || acquiredAtLevel !== undefined
    || isOutsideFeature({ id }) || (from !== undefined && !from.ref.startsWith("feature:"));
  return placed(feature) ? feature : pcPickAncestors(build, feature).find(placed) ?? feature;
}

/** Where a retained award belongs now. Its acquisition stamp stays intact for history and independent entries. */
export function pcFeatureAwardLevel(build: PcBuild, feature: PcFeature, options: ReadonlyMap<number, PcCatalogOptionDetail>): number | undefined {
  const placed = placedWith(build, feature);
  if (placed !== feature) return pcFeatureAwardLevel(build, placed, options);
  if (isOutsideFeature(feature)) {
    const note = build.customNotes?.find(row => row.kind === "outsideList" && outsideFeatureId(row.decision) === feature.id);
    const level = note && /^level:(\d+):/.exec(note.decision)?.[1];
    if (level) return Number(level);
  }
  const ref = feature.from?.ref;
  // A class feature's pick belongs where that feature stands: it took its class and level (`resolveAcquirePlan`).
  const nested = ref?.startsWith("feature:");
  const entry = build.classes.find(row => ref && !nested ? ref === `class:${row.id}` || ref === `subclass:${row.id}` : row.id === feature.classId);
  if (!entry) return feature.acquiredAtLevel;
  const detail = (origin?: PcOrigin) => origin?.catalogId === undefined ? undefined : options.get(origin.catalogId);
  let rank: number | undefined;
  if (nested) rank = feature.level;
  else if (feature.from) {
    const owner = detail(ref === `class:${entry.id}` ? entry.origin : entry.subclass);
    rank = owner?.choices.find(choice => choice.key === feature.from?.choice)?.level;
  } else {
    const grants = [entry.origin, entry.subclass].flatMap(origin => detail(origin)?.references ?? [])
      .filter(grant => grant.relation === "progression" && grant.option.id === feature.source.catalogId);
    rank = grants.find(grant => grant.level === feature.level)?.level ?? grants[0]?.level;
  }
  return (rank && atClassLevel(build, entry.id, rank)) ?? feature.acquiredAtLevel;
}

/** The stop of a feature's own decision, shared with the finished stop. An explicit line level
 * takes precedence. Otherwise use the historical placement while it exists, then the owning
 * class's progression (a shared option can have a different default level). */
export function pcFeatureDecisionLevel(
  build: PcBuild, feature: PcFeature, options: ReadonlyMap<number, PcCatalogOptionDetail>, lineLevel?: number,
): number | undefined {
  const id = feature.source.catalogId;
  const option = id === undefined ? undefined : options.get(id);
  const entry = build.classes.find(candidate => candidate.id === feature.classId);
  if (lineLevel !== undefined) {
    return entry && option && CLASS_KINDS.has(option.kind) ? atClassLevel(build, entry.id, lineLevel)
      : build.levels?.find(record => record.level === lineLevel)?.level;
  }
  const placed = placedWith(build, feature);
  if (placed !== feature) return pcFeatureDecisionLevel(build, placed, options);
  if (build.levels?.some(record => record.level === feature.acquiredAtLevel)) return feature.acquiredAtLevel;
  if (!entry) return undefined;
  const progression = [entry.origin, entry.subclass].flatMap(origin =>
    origin?.catalogId === undefined ? [] : options.get(origin.catalogId)?.references ?? [])
    .filter(ref => ref.relation === "progression" && ref.option.id === id);
  const rule = progression.find(ref => ref.level === feature.level)?.level ?? progression[0]?.level ?? feature.level ?? option?.level;
  return atClassLevel(build, entry.id, rule !== undefined && rule <= entry.level ? rule : entry.level);
}

/** Match the old decision before changing its stop. Missing catalog details alone never remove a note. */
function resultingDecision(draft: Draft, after: PcBuild, decision: string): string | undefined {
  const before = draft.input.build;
  const level = /^level:(\d+):/.exec(decision);
  const at = level ? Number(level[1]) : undefined;
  const fallback = at === undefined || after.levels?.some(row => row.level === at) ? decision : undefined;
  const match = /^(origin|level:\d+):(line|choice):(\d+):(.+)$/.exec(decision);
  if (!match) return fallback;
  const [, stop, kind, rawId, detail] = match;
  const id = Number(rawId);
  const key = kind === "choice" ? detail : /^[^:]+:choice\.(.+)$/.exec(detail)?.[1];
  const choice = draft.options.get(id)?.choices.find(row => row.key === key);
  const placed = (next: number | undefined) => (next === undefined ? "origin" : `level:${next}`) + decision.slice(stop.length);

  if (at === undefined) {
    if ([before.species, before.background].some(origin => origin?.catalogId === id && draft.goneOrigins.has(origin))) return undefined;
  } else {
    const entry = before.classes.find(row => row.origin.catalogId === id || row.subclass?.catalogId === id);
    if (entry) {
      const origin = entry.origin.catalogId === id ? entry.origin : entry.subclass!;
      if (draft.goneOrigins.has(origin)) return undefined;
      // The removed class level is the highest one. Earlier records of either class can change ordinal.
      const rank = choice?.level ?? classLevelOf(before, entry, at);
      if (rank === undefined) return fallback;
      const next = atClassLevel(after, entry.id, rank);
      return next === undefined ? undefined : placed(next);
    }
  }

  // An origin grant's choices stay at Origin even when the choice itself has a level.
  const owners = before.features.filter(feature => {
    if (feature.source.catalogId !== id) return false;
    const placed = placedWith(before, feature);
    if (at === undefined) return placed.classId === undefined && (placed.acquiredAtLevel === undefined
      || placed.from?.ref === "species" || placed.from?.ref === "background" || placed.id === before.background?.custom?.feat);
    return pcFeatureDecisionLevel(before, feature, draft.options, choice?.level) === at;
  });
  if (!owners.length) return fallback;
  const held = owners.find(feature => !draft.goneFeatures.has(feature.id));
  if (!held) return undefined;
  if (at === undefined) return decision;
  // As the change leaves it: the feat of a moved improvement has its new level.
  const kept = after.features.find(feature => feature.id === held.id) ?? held;
  const next = pcFeatureDecisionLevel(after, kept, draft.options, choice?.level);
  return choice?.level !== undefined && next === undefined ? undefined : placed(next);
}

/** A pick outside the list belongs to the noted decision. Its stable id distinguishes it from an independent feat. */
function settleNotes(draft: Draft): Map<PcFeatureId, PcFeatureId> {
  const moves = new Map<PcFeatureId, PcFeatureId>();
  const notes = draft.build.customNotes;
  if (!notes?.length) return moves;
  const after = { ...draft.build, classes: draft.classes };
  // An outside pick can itself own another decision. Finish all removals before assigning new ids.
  let count: number;
  do {
    count = draft.goneFeatures.size;
    for (const note of notes) {
      if (note.kind !== "outsideList" || resultingDecision(draft, after, note.decision) !== undefined) continue;
      const id = outsideFeatureId(note.decision);
      const pick = after.features.find(feature => feature.id === id);
      if (pick) dropOrHold(draft, pick);
    }
  } while (draft.goneFeatures.size > count);

  const customNotes = notes.flatMap(note => {
    const decision = resultingDecision(draft, after, note.decision);
    if (decision === undefined) return [];
    if (decision === note.decision) return [note];
    if (note.kind === "outsideList") {
      const id = outsideFeatureId(note.decision);
      const pick = after.features.find(row => row.id === id && !draft.goneFeatures.has(id));
      if (pick) {
        const next = outsideFeatureId(decision);
        moves.set(id, next);
        const level = /^level:(\d+):/.exec(decision)?.[1];
        draft.keeps.push({ what: "feature", id: next, label: `${pick.name} · ${level ? `Level ${level}` : "Origin"}` });
      }
    }
    return [{ ...note, decision }];
  });
  draft.build = { ...draft.build, customNotes };
  if (!customNotes.length) delete draft.build.customNotes;
  return moves;
}

/** Adds the improvement feats that change levels to the moves, and lists them as the outside picks are. */
function settleImprovements(draft: Draft, moves: Map<PcFeatureId, PcFeatureId>) {
  const feats = [...draft.improvements].flatMap(([id, level]) => {
    const feat = draft.build.features.find(feature => feature.id === id);
    return feat && !draft.goneFeatures.has(id) ? [{ feat, level, next: asiFeatId(level) as PcFeatureId, listed: isHeld(draft, feat) }] : [];
  });
  for (const { feat, next } of feats) moves.set(feat.id, next);
  // One id can be another feat's old one, so the rows are renamed in one pass before any is added.
  const follow = (rows: PcChangeRemoval[]) => rows.map(row => {
    const moved = row.what === "feature" ? feats.find(({ feat, listed }) => listed && feat.id === row.id) : undefined;
    return moved ? { ...row, id: moved.next } : row;
  });
  [draft.keeps, draft.pending] = [follow(draft.keeps), follow(draft.pending)];
  for (const { feat, level, next, listed } of feats) if (!listed) draft.keeps.push({ what: "feature", id: next, label: `${feat.name} · Level ${level}` });
}

/** Rename simultaneously, after previewing removals under the original ids. Never overwrite a held copy. */
function moveOutsidePicks(build: PcBuild, moves: ReadonlyMap<PcFeatureId, PcFeatureId>): PcBuild | undefined {
  const notes = build.customNotes ?? [];
  if (new Set(notes.map(note => note.decision)).size !== notes.length) return undefined;
  if (!moves.size) return build;
  // The features held for a moved pick's own picks follow it.
  const refs = new Map<string, PcFeatureId>([...moves].map(([from, to]) => [`feature:${from}`, to]));
  // A copy kept from a feature that went is not the one's that takes its id.
  const stale = new Set<string>([...moves.values()].filter(id => !moves.has(id)).map(id => `feature:${id}`));
  const features = build.features.map(feature => {
    const id = moves.get(feature.id);
    const ref = feature.from?.ref;
    const parent = ref && refs.get(ref);
    const applied = feature.source.applied?.flatMap(mark => {
      if (!mark.startsWith(PC_AWARD_MARK)) return [mark];
      const owner = mark.slice(PC_AWARD_MARK.length);
      const next = refs.get(owner);
      return next ? [`${PC_AWARD_MARK}feature:${next}`] : stale.has(owner) ? [] : [mark];
    });
    const awards = String(applied) !== String(feature.source.applied);
    const lost = ref !== undefined && stale.has(ref);
    if (!id && !parent && !awards && !lost) return feature;
    const next = {
      ...feature, ...(id && { id }), ...(awards && { source: withApplied(feature.source, applied ?? []) }),
      ...(feature.from && parent && { from: { ...feature.from, ref: `feature:${parent}` as const } }),
    };
    if (lost) delete next.from;
    return next;
  });
  if (new Set(features.map(row => row.id)).size !== features.length) return undefined;
  const relink = <T extends { featureId?: PcFeatureId }>(row: T): T => {
    const featureId = row.featureId && moves.get(row.featureId);
    return featureId ? { ...row, featureId } : row;
  };
  const background = build.background;
  const feat = background?.custom?.feat && moves.get(background.custom.feat);
  return {
    ...build, features, attacks: build.attacks.map(relink), spellSources: build.spellSources.map(relink),
    ...(background && feat ? { background: { ...background, custom: { ...background.custom, feat } } } : {}),
  };
}

/**
 * `stored` with its outside picks and improvement feats under the ids the levels of `next`, a save of it, give them, so the
 * save compares each with itself. A pick's move is read from the stored note: the same class level's record in `next`, whose
 * note and feature must stand there. A feat's is read from its class level the same way, and one a class change moved to
 * another class level keeps the mark of its own (`pcImprovementMark`). Nothing the save says of a child's
 * link counts.
 */
export function pcWithMovedOutsidePicks(stored: PcBuild, next: PcBuild): PcBuild {
  const moves = new Map<PcFeatureId, PcFeatureId>();
  /** Whether `next` holds the stored feature under this id. A link hidden from the sender is missing from what they send back. */
  const stands = (id: PcFeatureId, pick: PcFeature) => next.features.some(feature =>
    feature.id === id && (feature.source.catalogId === undefined || feature.source.catalogId === pick.source.catalogId));
  const moved = next.levels?.filter(row => stored.levels?.some(old => old.level === row.level && old.classId !== row.classId)) ?? [];
  const { places, left } = improvementPlaces(stored, next, (pick, level) => moved.length === 1 && stands(asiFeatId(level) as PcFeatureId, pick));
  const leftAt = left && asiFeatLevel(left.id)!;
  let leftTo: number | undefined;
  if (left && leftAt !== undefined) {
    // The change plan puts a feat without its class level on one of `leftImprovementLevels`, or keeps it at its own or the
    // freed level.
    const taken = new Set(places.values());
    leftTo = [freeImprovementLevel(places, leftAt), ...moved.length === 1 ? leftImprovementLevels(next, moved[0].level) : []]
      .find(level => !taken.has(level) && stands(asiFeatId(level) as PcFeatureId, left));
    if (leftTo !== undefined) places.set(left.id, leftTo);
  }
  for (const [from, level] of places) {
    const to = asiFeatId(level) as PcFeatureId;
    if (to !== from && stands(to, stored.features.find(feature => feature.id === from)!)) moves.set(from, to);
  }
  for (const { kind, decision } of stored.customNotes ?? []) {
    const [, at, rest] = (kind === "outsideList" && /^level:(\d+)(:.+)$/.exec(decision)) || [];
    const record = at === undefined ? undefined : stored.levels?.find(row => row.level === Number(at));
    if (!record) continue;
    const rank = stored.levels!.filter(row => row.classId === record.classId && row.level <= record.level).length;
    // A decision of the feat left over goes where that one went.
    const level = atClassLevel(next, record.classId, rank) ?? (record.level === leftAt ? leftTo : undefined);
    const placed = `level:${level}${rest}`;
    if (level === undefined || level === record.level || !next.customNotes?.some(note => note.kind === kind && note.decision === placed)) continue;
    const [from, to] = [outsideFeatureId(decision), outsideFeatureId(placed)];
    const pick = stored.features.find(feature => feature.id === from);
    if (pick && stands(to, pick)) moves.set(from, to);
  }
  // A pick still standing at its old id did not move, unless another one took that id.
  for (let count = -1; count !== moves.size;) {
    count = moves.size;
    const taken = new Set(moves.values());
    for (const from of moves.keys()) if (!taken.has(from) && next.features.some(feature => feature.id === from)) moves.delete(from);
  }
  // A copy the save dropped from an id another one took stays apart from it.
  for (const to of [...moves.values()]) if (!moves.has(to)) moves.set(to, `gone-${to}` as PcFeatureId);
  const marked = moved.length === 1 ? withImprovementHomes(stored, stored, next, places, left) : stored;
  return moveOutsidePicks(marked, moves) ?? marked;
}

/** The entry that shows a species' or background's text goes with it. One the player changed stays, as text of their own. */
function dropOriginText(draft: Draft, origin: PcOrigin) {
  const { build } = draft.input;
  for (const feature of build.features) {
    if (feature.source.catalogId !== origin.catalogId || !isPcOriginText(build, feature)) continue;
    if (feature.sourceParagraphs) {
      hold(draft, feature, "customText");
      draft.build = { ...draft.build, features: draft.build.features.map(entry => entry === feature ? pcOwnOriginText(feature) : entry) };
    } else draft.goneFeatures.add(feature.id);
  }
}

/**
 * An answer's own things go: its ability increases, the features its option granted (the player's own
 * text and features stay), the spells it added to its class's list, and its uses and spell lists.
 */
function dropOrigin(draft: Draft, origin: PcOrigin, ref: PcOriginRef, scope?: Scope) {
  draft.goneOrigins.add(origin);
  for (const feature of draft.input.build.features) {
    if (feature.from?.ref === ref) dropOrHold(draft, feature);
  }
  const option = origin.catalogId !== undefined ? draft.options.get(origin.catalogId) : undefined;
  subtractMarks(draft, origin, option, contextOf(draft, scope));
  if (origin.catalogId !== undefined) draft.goneOptions.push({ id: origin.catalogId, scope, heldAsFeature: false });
  if (option) {
    draft.goneDetails.push(option);
    holdTypedSpeeds(draft, origin, option);
    const fixed = grantedCopies(draft, option, scope);
    if (origin.custom?.feat !== undefined) {
      for (const reference of option.references) if (reference.option.kind === "feat") fixed.delete(reference.option.id);
    }
    dropCopies(draft, option, fixed, scope, 0);
    if (scope === undefined) holdFilteredPicks(draft, origin, option);
  }
  // Only the locked sheet can tie a redacted award to this origin. Names identify
  // custom text to show in Keeps, never ownership of a hidden feature.
  const names = [origin.name, ...[...(option ? grantedCopies(draft, option, scope).keys() : [])].map(id => draft.options.get(id)?.name ?? "")];
  for (const feature of draft.input.build.features) {
    if (feature.from || feature.source.catalogId !== undefined || !inScope(feature, scope)) continue;
    // A class or subclass award always carries its class (09a-R2). A hidden feature with no class link is
    // another owner's, unless a granting feature of the class goes (holdHiddenNestedAwards).
    const award = mayBeHiddenAward(draft, feature) && (scope === undefined || feature.classId === scope);
    if (award || names.some(name => name && same(name, feature.source.name))) dropOrHold(draft, feature);
  }
  if (scope !== undefined) holdHiddenNestedAwards(draft, scope);
  else if (origin.catalogId === undefined && (ref === "species" || ref === "background") && draft.input.catalogStates?.[ref] !== undefined) checkUnseenAwards(draft, ref);
}

/**
 * What a species or background hidden from the viewer printed goes with it. Its copies carry no mark here, so each linked
 * feat with no owner to be seen is checked on save, unless one that stays and can be read gives it too.
 */
function checkUnseenAwards(draft: Draft, ref: "species" | "background") {
  const { build } = draft.input;
  for (const feature of build.features) {
    if (feature.category !== "feat" || pcKeepsOwnText(feature) || feature.extra || pcCopyOwner(feature) !== undefined || isOutsideFeature(feature)
      || asiFeatLevel(feature.id) !== undefined || feature.classId !== undefined || feature.acquiredAtLevel !== undefined || feature.id === build.background?.custom?.feat
      || draft.goneFeatures.has(feature.id) || isHeld(draft, feature)
      || pcFeatHeir(build, feature, pcFeatTarget(draft.options, feature), owner => owner === ref, draft.options, ref)) continue;
    draft.pending.push({ what: "feature", id: feature.id, label: feature.name });
  }
}

/**
 * A linked feature of the class that goes can have granted a hidden one in turn, which carries no class (a subclass's
 * Readiness granting Alert, 08-R4 and 08-R8). The redaction strips its award mark, so only the locked sheet ties it to
 * its granter: it is checked on save. Names are never evidence. With no linked feature of the class going, it stays quiet.
 */
function holdHiddenNestedAwards(draft: Draft, classId: PcClassId) {
  const granterGoes = draft.input.build.features
    .some(feature => feature.classId === classId && feature.source.catalogId !== undefined && draft.goneFeatures.has(feature.id));
  if (!granterGoes) return;
  for (const feature of draft.input.build.features) {
    if (!feature.from && feature.classId === undefined && mayBeHiddenAward(draft, feature)) dropOrHold(draft, feature);
  }
}

/**
 * A class grants only class-linked copies. Another answer grants copies with no level
 * and no picks, so a copy taken at a level never goes in its place.
 */
function dropCopies(draft: Draft, owner: PcCatalogOptionDetail, copies: ReadonlyMap<number, number>, classId: Scope, depth: number) {
  // A subclass may have counted a feature already granted by the class as present.
  const holder = draft.input.build.classes.find(entry => entry.id === classId);
  const retained = holder?.subclass && draft.goneOrigins.has(holder.subclass) && !draft.goneOrigins.has(holder.origin)
    && holder.origin.catalogId !== undefined ? draft.options.get(holder.origin.catalogId) : undefined;
  const classGrants = retained && grantedCopies(draft, retained, classId);
  // The copy of an origin that stays is not this owner's.
  const stays = new Set<string | undefined>(stayingOrigins(draft));
  const rank = ({ feature, index }: { feature: PcFeature; index: number }) =>
    [Number(feature.classId === undefined && feature.choices.length === 0), index];
  for (const [id, count] of copies) {
    const target = owner.references.find(reference => reference.option.id === id)!.option;
    const scope = pcGrantClassId(owner.kind, target.kind, classId);
    const candidates = draft.input.build.features
      .map((feature, index) => ({ feature, index }))
      .filter(({ feature }) => !feature.from && !isOutsideFeature(feature) && feature.source.catalogId === id && feature.classId === scope
        && (scope !== undefined || feature.acquiredAtLevel === undefined) && !stays.has(pcCopyOwner(feature)))
      .sort((a, b) => {
        const [first, second] = [rank(a), rank(b)];
        return second[0] - first[0] || second[1] - first[1];
      });
    const reserved = scope !== undefined ? classGrants?.get(id) ?? 0 : 0;
    const removable = Math.max(0, candidates.length - reserved);
    candidates.slice(0, count).forEach(({ feature }, index) => {
      if (index < removable) dropOrHold(draft, feature, depth);
      else hold(draft, feature, undefined);
    });
  }
}

/**
 * A feat without a stored link to a filtered choice is never removed by guess. Each candidate (a feat with no class link and no level, that the
 * filter matches as far as `options` tell, and that no other origin of the build grants) stays, listed.
 */
function holdFilteredPicks(draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail) {
  const choices = option.choices.filter((choice): choice is FilterChoice => choice.kind === "feat" || choice.kind === "optionalFeature");
  if (choices.length === 0) return;
  const { build } = draft.input;
  const others = new Map<number, number>();
  for (const other of [build.species, build.background]) {
    const held = other && other !== origin && other.catalogId !== undefined ? draft.options.get(other.catalogId) : undefined;
    if (held) grantedCopies(draft, held, undefined).forEach((count, id) => others.set(id, (others.get(id) ?? 0) + count));
  }
  const matches = (feature: PcFeature, catalogId: number) => {
    const known = draft.options.get(catalogId);
    return choices.some(({ kind, filter }) => known
      ? known.kind === kind && (!filter.families.length || (known.families ?? []).some(family => filter.families.some(wanted => same(family, wanted))))
        && (!filter.sources?.length || filter.sources.some(source => same(source, known.source)))
      : kind === "feat" && feature.category === "feat");
  };
  for (const feature of build.features) {
    const { catalogId } = feature.source;
    if (feature.from || isOutsideFeature(feature) || catalogId === undefined || feature.classId !== undefined || feature.acquiredAtLevel !== undefined
      || draft.goneFeatures.has(feature.id) || isHeld(draft, feature) || !matches(feature, catalogId)) continue;
    const granted = others.get(catalogId) ?? 0;
    if (granted > 0) others.set(catalogId, granted - 1);
    else hold(draft, feature, "unattributed");
  }
}

const isHeld = (draft: Draft, feature: PcFeature) => [...draft.keeps, ...draft.pending].some(entry => entry.what === "feature" && entry.id === feature.id);

/** A progression feature acquired after its own level has a class level but no character level. */
function touchFeatureLevel(draft: Draft, feature: PcFeature) {
  const { build } = draft.input;
  const entry = build.classes.find(candidate => candidate.id === feature.classId);
  const level = feature.acquiredAtLevel ?? (entry && feature.level !== undefined
    ? build.levels?.find(record => record.classId === entry.id && classLevelOf(build, entry, record.level) === feature.level)?.level
    : undefined);
  if (level !== undefined) draft.touched.add(level);
}

const mayBeHiddenAward = (draft: Draft, feature: PcFeature) => !feature.extra && !feature.sourceParagraphs
  && feature.source.catalogId === undefined && draft.input.catalogStates?.[`feature:${feature.id}`] !== undefined;

function hold(draft: Draft, feature: PcFeature, kept: PcChangeRemoval["kept"]) {
  if (isHeld(draft, feature) || draft.goneFeatures.has(feature.id)) return;
  if (kept === "custom" && mayBeHiddenAward(draft, feature)) {
    draft.pending.push({ what: "feature", id: feature.id, label: feature.name });
  } else {
    draft.keeps.push({ what: "feature", id: feature.id, label: feature.name, kept });
  }
  touchFeatureLevel(draft, feature);
}

function holdTypedSpeeds(draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail) {
  for (const mode of Object.keys(option.metadata.speeds ?? {})) if (origin.applied?.includes(pcTypedSpeedMark(mode))) draft.typedSpeeds.add(mode);
}

/** The species and background the change leaves as they are. */
const stayingOrigins = (draft: Draft) => (["species", "background"] as const).filter(ref => {
  const origin = draft.input.build[ref];
  return origin !== undefined && draft.replaced?.kind !== ref && !draft.goneOrigins.has(origin);
});

/**
 * A feature goes with what it brought, unless the player wrote it or changed its text. A feat held once that an owner that
 * stays gives too becomes that one's (`nextFeatHeir`).
 */
function dropOrHold(draft: Draft, feature: PcFeature, depth = 0) {
  if (draft.goneFeatures.has(feature.id) || isHeld(draft, feature)) return;
  if (draft.handedOver.get(feature.id)) return hold(draft, feature, undefined);
  if (draft.handedOver.has(feature.id)) {
    draft.pending.push({ what: "feature", id: feature.id, label: feature.name });
    return touchFeatureLevel(draft, feature);
  }
  draft.dropped.add(feature.id);
  if (feature.sourceParagraphs) return hold(draft, feature, "customText");
  if (feature.extra || feature.source.catalogId === undefined) return hold(draft, feature, "custom");
  draft.goneFeatures.add(feature.id);
  touchFeatureLevel(draft, feature);
  draft.goneOptions.push({ id: feature.source.catalogId, scope: feature.classId, heldAsFeature: true });
  for (const picked of draft.input.build.features) if (picked.from?.ref === `feature:${feature.id}`) dropOrHold(draft, picked);
  const option = draft.options.get(feature.source.catalogId);
  subtractMarks(draft, feature.source, option, contextOf(draft, feature.classId, feature.id), { name: feature.name, answers: feature.choices });
  if (!option) return;
  draft.goneDetails.push(option);
  holdTypedSpeeds(draft, feature.source, option);
  if (feature.from?.ref.startsWith("feature:")) draft.gonePicks.set(option, feature.source.applied ?? []);
  if (depth < DEPTH) dropCopies(draft, option, grantedCopies(draft, option, feature.classId), feature.classId, depth + 1);
}

const EXPERTISE = "expertise.";

/** What a training mark (`pcTrainingMark`) names. `identity` is the mark of its proficiency, without `expertise.`. */
type TrainingMark = { identity: string } & (
  | { kind: "skill"; skill: PcSkill; expertise: boolean }
  | { kind: "save"; ability: PcAbility }
  | { kind: "list"; list: keyof PcBuild["training"]; expertise: boolean });

/** Takes a training mark apart; undefined for one that names nothing a build holds. Only skills and tools have Expertise. */
function readTrainingMark(mark: string): TrainingMark | undefined {
  const expertise = mark.startsWith(EXPERTISE);
  const identity = expertise ? mark.slice(EXPERTISE.length) : mark;
  const [category, ...rest] = identity.split(":");
  const key = rest.join(":");
  if (category === "skill") {
    const skill = pcSkillOf(key);
    return skill && { kind: "skill", identity, skill, expertise };
  }
  if (expertise && category !== "tool") return undefined;
  if (category === "save") {
    const ability = pcSaveOf(key);
    return ability && { kind: "save", identity, ability };
  }
  return Object.hasOwn(PC_TRAINING_LISTS, category)
    ? { kind: "list", identity, list: PC_TRAINING_LISTS[category as keyof typeof PC_TRAINING_LISTS], expertise } : undefined;
}

/** Whether an answer that goes gave a value, and whether one that stays gives it. */
interface GrantsLeft { gone: boolean; stays: boolean }

/**
 * The rank a skill held at proficiency or Expertise keeps when answers go: the one rule for a change plan and for a direct
 * removal, save or Update. Each caller reads for itself which answers give what.
 * - Expertise no answer gives, gone or staying, was set by hand and stays, however many proficiencies remain (15-R11).
 * - When the last proficiency goes, the skill returns to the rank its grant raised (`prior`), or none. Expertise an answer
 *   gives needs a proficiency, so it goes too (02, Q58).
 * - Otherwise it is at Expertise only while an answer still gives that, else proficient.
 * `upgraded`: a pick that raised the skill stays while its last other proficiency goes. It gives the proficiency then, and no Expertise.
 */
function skillRankLeft(
  rank: "proficient" | "expertise", proficiency: GrantsLeft, expertise: GrantsLeft, upgraded: boolean, prior: PcRank | undefined,
): { rank: PcRank; proficient: boolean; byHand: boolean } {
  const proficient = proficiency.stays || !proficiency.gone || upgraded;
  const byHand = rank === "expertise" && !expertise.gone && !expertise.stays;
  const left = byHand ? rank : !proficient ? prior ?? "none" : rank === "expertise" && expertise.stays && !upgraded ? "expertise" : "proficient";
  return { rank: left, proficient, byHand };
}

/**
 * The rank a save held at proficiency or Expertise keeps when a grant of it goes. A grant gives proficiency only, so
 * Expertise was set by hand and stays. Otherwise the rank the grant raised comes back (15-R9), or none.
 */
const saveRankLeft = (rank: "proficient" | "expertise", stays: boolean, prior: PcRank | undefined): PcRank =>
  stays || rank === "expertise" ? rank : prior ?? "none";

const isTrained = (rank: PcRank | undefined): rank is "proficient" | "expertise" => rank === "proficient" || rank === "expertise";

/** Only the grants of the answers that go are candidates for removal. */
function trainingGrants(build: PcBuild, draft: Draft, removed: boolean) {
  // pcOtherGrants reads the remaining fixed class, species and feature grants, including
  // starting vs multiclass training. Its possible choices are not evidence of a saved answer.
  const others = removed ? undefined : pcOtherGrants({
    ...build,
    classes: build.classes.filter(entry => !draft.goneOrigins.has(entry.origin)).map(entry =>
      entry.subclass && draft.goneOrigins.has(entry.subclass) ? withoutSubclass(entry) : entry),
    species: build.species && !draft.goneOrigins.has(build.species) ? build.species : undefined,
    features: build.features.filter(feature => !draft.goneFeatures.has(feature.id)),
  }, draft.options);
  const skills = new Set<PcSkill>(others?.skills);
  const expertise = new Set<PcSkill>();
  const saves = new Set<PcAbility>();
  /** Tools at Expertise, by identity. */
  const toolExpertise = new Set<string>();
  const lists = new Map<keyof PcBuild["training"], Set<string>>();
  const add = (list: keyof PcBuild["training"], value: string) => {
    const values = lists.get(list) ?? new Set<string>();
    values.add(pcHeldIdentity(list, value));
    lists.set(list, values);
  };
  others?.tools.forEach(tool => add("tools", tool));
  /** A `claim.` mark's training (Q39): an owner keeps it apart from its answers. */
  const claim = (mark: string) => {
    const read = readTrainingMark(mark);
    if (read?.kind === "skill") (read.expertise ? expertise : skills).add(read.skill);
    else if (read?.kind === "save") saves.add(read.ability);
    else if (read?.expertise) toolExpertise.add(read.identity);
    else if (read) lists.set(read.list, (lists.get(read.list) ?? new Set()).add(read.identity));
  };
  let incomplete = false;
  /** The origins read: their `rank.` marks give back the rank a removed grant raised (15-R9). */
  const origins: PcOrigin[] = [];
  // Read the same fixed grants and stored picks as acquisition. An offered but unanswered choice gives nothing.
  const read = (origin: PcOrigin, classId?: PcClassId, feature?: PcFeature, aboveLevel?: number) => {
    origins.push(origin);
    origin.custom?.skills?.forEach(skill => skills.add(skill));
    origin.custom?.tools?.forEach(tool => add("tools", tool));
    pcClaimedTraining(origin).forEach(claim);
    // The lines this answer does not own (`prior.`): its removal keeps them, and it is no evidence for keeping them (02-R1).
    // One it may not have given (`uncertain`) stays at its removal too, and is evidence for keeping the value.
    const had = pcPriorTraining(origin);
    const selections = feature?.choices ?? origin.choices ?? [];
    const option = origin.catalogId === undefined ? undefined : draft.options.get(origin.catalogId);
    for (const { key, pick } of selections.flatMap(answer => answer.selections.map(pick => ({ key: answer.key, pick })))) {
      const labelled = pcPickLabelIdentity(pick);
      if (labelled && !had.has(`training:choice.${key}.${pick.key}`)) add(PC_TRAINING_LISTS[labelled.slice(0, labelled.indexOf(":")) as Exclude<PcTrainingCategory, "skill" | "save">], pick.label);
    }
    for (const answer of selections) {
      if (answer.rank !== "expertise") continue;
      if (aboveLevel !== undefined && (option?.choices.find(choice => choice.key === answer.key)?.level ?? 0) <= aboveLevel) continue;
      for (const pick of answer.selections) {
        const skill = pcSkillOf(pick.key.replace(/^skill:/i, ""));
        if (skill && !had.has(`skill:choice.${answer.key}.${pick.key}`)) expertise.add(skill);
      }
    }
    if (origin.catalogId === undefined) {
      // A player may receive a hidden catalog origin with its answers but no link: on a class, subclass, species or
      // background, or on the feature itself (15-R8). Its training is left for the server to settle from the locked copy.
      if (origin.choices !== undefined || (feature?.choices.length ?? 0) > 0) incomplete = true;
      return;
    }
    if (!option) {
      incomplete = true;
      return;
    }
    const plan = resolveAcquirePlan(option, { build, characterLevel: pcTotalLevel(build), classId, featureId: feature?.id, selections, answered: true });
    for (const line of plan.lines) {
      const { apply, key, level } = line;
      if (aboveLevel !== undefined && (level ?? 0) <= aboveLevel) continue;
      // A line the answer does not own is neither the answer's to take away (06-F003) nor evidence that it stays.
      const ownership = pcTrainingMark(apply) === undefined ? "owned" : pcLineOwnership(origin, option, line);
      if (ownership === "none" || (removed && ownership === "uncertain")) continue;
      if (apply?.kind === "save") saves.add(apply.ability);
      if (apply?.kind === "skill" && apply.rank) expertise.add(apply.skill);
      if (apply?.kind === "training" && apply.rank) toolExpertise.add(pcHeldIdentity(apply.list, apply.value));
      if (others && option.kind !== "background" && !key.includes(":choice.") &&
        (apply?.kind === "skill" || (apply?.kind === "training" && apply.list === "tools"))) continue;
      if (apply?.kind === "skill" && !apply.rank) skills.add(apply.skill);
      if (apply?.kind === "training" && !apply.rank) add(apply.list, apply.value);
    }
  };
  for (const entry of build.classes) {
    const lowered = removed ? draft.classes.find(next => next.id === entry.id && next.level < entry.level) : undefined;
    for (const origin of [entry.origin, entry.subclass]) {
      if (!origin) continue;
      if (draft.goneOrigins.has(origin) === removed) read(origin, entry.id);
      else if (lowered) read(origin, entry.id, undefined, lowered.level);
    }
  }
  for (const origin of [build.species, build.background]) {
    if (origin && draft.goneOrigins.has(origin) === removed) read(origin);
  }
  for (const feature of build.features) {
    if (draft.goneFeatures.has(feature.id) === removed && !isPcOriginText(build, feature)) read(feature.source, feature.classId, feature);
  }
  const held = removed ? [] : pcUpgradeAnswers({ ...build, features: build.features.filter(feature => !draft.goneFeatures.has(feature.id)) }, draft.options);
  return { skills, expertise, saves, toolExpertise, lists, incomplete, origins, upgraded: held };
}

function settledTraining(draft: Draft, build: PcBuild): PcBuild {
  const before = draft.input.build;
  const gone = trainingGrants(before, draft, true);
  const stays = trainingGrants({ ...before, classes: before.classes.map(entry => {
    const next = build.classes.find(candidate => candidate.id === entry.id);
    return next && next.level < entry.level ? next : entry;
  }) }, draft, false);
  // Confirm acquires the replacement in the same save. Its fixed skills can keep an existing
  // rank, but the old answer's choices and custom parts no longer apply, even on a retake.
  const replacementId = draft.replaced?.to?.catalogId;
  const replacement = replacementId === undefined ? undefined : draft.options.get(replacementId);
  if (replacement && gone.skills.size) {
    const classId = draft.replaced?.kind === "subclass" ? draft.replaced.classId : undefined;
    const plan = resolveAcquirePlan(replacement, { build, characterLevel: draft.total, classId, selections: [] });
    for (const { apply } of plan.lines) {
      if (apply?.kind === "skill" && !apply.rank) stays.skills.add(apply.skill);
    }
  }
  const skills = { ...build.skills };
  const training = { ...build.training };
  // A redacted feature can have fixed training even without any choices. Keep the save's
  // release signals (including a partial retake) separate from what the preview can prove.
  const unknown = stays.incomplete || hasRedactedOwner(draft, build);
  const record = (label: string, kept: boolean, certain = kept) => {
    if (unknown && !certain) draft.pending.push({ what: "training", label });
    else if (kept) draft.keeps.push({ what: "training", label });
    else draft.lastRemoves.push({ what: "training", label });
  };
  // A leaving owner's baseline ranks: the server keeps each on a claimant of its value (`pcWithCarriedRanks`, 15-R9).
  const priorRanks = pcPriorRanks(gone.origins);
  const lowered: PcUpgradeAnswer[] = [];
  for (const skill of new Set([...gone.skills, ...gone.expertise])) {
    const rank = skills[skill]?.rank;
    if (!isTrained(rank)) continue;
    const proficiency = { gone: gone.skills.has(skill), stays: stays.skills.has(skill) };
    const expertise = { gone: gone.expertise.has(skill), stays: stays.expertise.has(skill) };
    // A staying upgrade pick gives the proficiency once its other source goes.
    const picks = stays.incomplete || proficiency.stays || !proficiency.gone ? [] : stays.upgraded.filter(entry => entry.skill === skill);
    lowered.push(...picks);
    const { rank: left, proficient, byHand } = skillRankLeft(rank, proficiency, expertise, picks.length > 0, priorRanks.get(`skill:${skill}`));
    // A missing detail keeps the submitted rank. The locked sheet settles the actual loss.
    const next = stays.incomplete ? rank : left;
    if (rank !== next) skills[skill] = { ...skills[skill], rank: next };
    if (rank === "expertise" && (next !== rank || (unknown && !byHand && (!proficient || !expertise.stays)))) {
      record(`${titleCase(skill)} Expertise`, false);
    }
    record(titleCase(skill), next !== "none", proficient || byHand);
  }
  for (const [list, values] of gone.lists) {
    training[list] = training[list].filter(value => {
      const key = pcHeldIdentity(list, value);
      if (!values.has(key)) return true;
      const stay = stays.lists.get(list)?.has(key) === true;
      record(value, stay);
      return stay || stays.incomplete;
    });
  }
  // A tool at Expertise loses the rank with its last source, and with its proficiency.
  const toolExpertise = (build.toolExpertise ?? []).filter(value => {
    const key = pcHeldIdentity("tools", value);
    const proficient = training.tools.some(held => pcHeldIdentity("tools", held) === key);
    const knownBase = !gone.lists.get("tools")?.has(key) || stays.lists.get("tools")?.has(key);
    if (proficient && knownBase && (!gone.toolExpertise.has(key) || stays.toolExpertise.has(key))) return true;
    record(`${value} Expertise`, false);
    return proficient && stays.incomplete;
  });
  const saves = { ...build.saves };
  for (const ability of gone.saves) {
    const rank = saves[ability]?.rank;
    if (!isTrained(rank)) continue;
    const next = saveRankLeft(rank, stays.saves.has(ability), priorRanks.get(`save:${ability}`));
    record(`${ability.toUpperCase()} saving throws`, next === rank);
    // As for a skill, a missing detail keeps the submitted rank.
    if (next !== rank && !stays.incomplete) saves[ability] = { ...saves[ability], rank: next };
  }
  // Ownership marks are the server's: no mark moves here. A value another answer claimed was never marked `prior.`
  // on it (`pcUnownedLines`), so that answer keeps it now and takes it when it goes (02-R2).
  const next: PcBuild = { ...build, skills, saves, training };
  if (toolExpertise.length > 0) next.toolExpertise = toolExpertise;
  else delete next.toolExpertise;
  return pcWithoutUpgradeRanks(next, lowered);
}

/**
 * `build` without the training `released` names (by `pcTrainingMark`) that no owner claims any more (`claims`), for a
 * save or refresh that dropped an owner or answer without a change plan (design §1, 02-R5): a proficient skill or save
 * goes to the rank `priorRanks` names (`pcPriorRanks`) or none, a skill's Expertise back to proficient, a list entry or
 * tool Expertise goes. A save at Expertise, and a skill's Expertise no grant gives (released or claimed), were raised by
 * hand and stay (15-R9, R11, Q58). What the build no longer holds, and every claimed value, stays. Undefined `claims` (an owner not read)
 * keeps everything.
 */
export function pcWithoutReleasedTraining(
  build: PcBuild, released: Iterable<string>, claims: ReadonlySet<string> | undefined, priorRanks: ReadonlyMap<string, PcRank> = new Map(),
  upgraded: readonly PcUpgradeAnswer[] = [],
): PcBuild {
  if (!claims) return build;
  let next = build;
  const releasing = new Set(released);
  const grants = (mark: string): GrantsLeft => ({ gone: releasing.has(mark), stays: claims.has(mark) });
  for (const mark of releasing) {
    const read = claims.has(mark) ? undefined : readTrainingMark(mark);
    if (!read) continue;
    const { identity } = read;
    if (read.kind === "skill") {
      const { skill } = read;
      const rank = next.skills[skill]?.rank;
      if (!isTrained(rank)) continue;
      const proficiency = grants(identity);
      const expertise = grants(`${EXPERTISE}${identity}`);
      // An upgrade pick of this skill gives the proficiency once nothing else does. Its stored rank says it gave the Expertise.
      const picks = proficiency.gone && !proficiency.stays ? upgraded.filter(entry => entry.skill === skill) : [];
      const left = skillRankLeft(rank, proficiency, { ...expertise, stays: expertise.stays || picks.length > 0 }, picks.length > 0, priorRanks.get(identity));
      next = pcWithoutUpgradeRanks(next, picks);
      if (left.rank !== rank) next = { ...next, skills: { ...next.skills, [skill]: { ...next.skills[skill], rank: left.rank } } };
    } else if (read.kind === "save") {
      const { ability } = read;
      const rank = next.saves[ability]?.rank;
      if (!isTrained(rank)) continue;
      const left = saveRankLeft(rank, false, priorRanks.get(identity));
      if (left !== rank) next = { ...next, saves: { ...next.saves, [ability]: { ...next.saves[ability], rank: left } } };
    } else if (read.expertise) {
      const left = (next.toolExpertise ?? []).filter(name => pcHeldIdentity("tools", name) !== identity);
      // A tool the build does not hold at Expertise leaves the build as it was: the caller reads "unchanged" as "not held" (02-R21).
      if (left.length === (next.toolExpertise ?? []).length) continue;
      next = { ...next, toolExpertise: left };
      if (left.length === 0) delete next.toolExpertise;
    } else {
      const { list } = read;
      const kept = next.training[list].filter(name => pcHeldIdentity(list, name) !== identity);
      if (kept.length === next.training[list].length) continue;
      next = { ...next, training: { ...next.training, [list]: kept } };
      // A tool that goes takes its Expertise with it.
      if (list === "tools" && next.toolExpertise?.some(name => pcHeldIdentity("tools", name) === identity)) {
        const left = next.toolExpertise.filter(name => pcHeldIdentity("tools", name) !== identity);
        next = { ...next, toolExpertise: left };
        if (left.length === 0) delete next.toolExpertise;
      }
    }
  }
  return next;
}

/**
 * `build` with the training `identities` name back at the rank `stored` held, where the save lowered it (15-R8): what an
 * owner the viewer cannot see still claims, which the viewer's change plan could not know to keep. A value the build
 * holds at least as high, or that `stored` did not hold, stays as it is.
 */
export function pcWithRestoredTraining(build: PcBuild, stored: PcBuild, identities: Iterable<string>): PcBuild {
  const order: readonly PcRank[] = ["none", "half", "proficient", "expertise"];
  const below = (a: PcRank | undefined, b: PcRank | undefined) => order.indexOf(a ?? "none") < order.indexOf(b ?? "none");
  let next = build;
  for (const mark of new Set(identities)) {
    const read = readTrainingMark(mark);
    if (!read) continue;
    const { identity } = read;
    if (read.kind === "skill") {
      const { skill } = read;
      if (below(next.skills[skill]?.rank, stored.skills[skill]?.rank)) next = { ...next, skills: { ...next.skills, [skill]: { ...next.skills[skill], rank: stored.skills[skill]!.rank } } };
    } else if (read.kind === "save") {
      const { ability } = read;
      if (below(next.saves[ability]?.rank, stored.saves[ability]?.rank)) next = { ...next, saves: { ...next.saves, [ability]: { ...next.saves[ability], rank: stored.saves[ability]!.rank } } };
    } else if (read.expertise) {
      const held = (stored.toolExpertise ?? []).find(name => pcHeldIdentity("tools", name) === identity);
      if (held !== undefined && !(next.toolExpertise ?? []).some(name => pcHeldIdentity("tools", name) === identity)
        && next.training.tools.some(name => pcHeldIdentity("tools", name) === identity)) next = { ...next, toolExpertise: [...next.toolExpertise ?? [], held] };
    } else {
      const { list } = read;
      const held = stored.training[list].find(name => pcHeldIdentity(list, name) === identity);
      if (held !== undefined && !next.training[list].some(name => pcHeldIdentity(list, name) === identity)) {
        next = { ...next, training: { ...next.training, [list]: [...next.training[list], held] } };
      }
    }
  }
  return next;
}

// ─── Ability increases ────────────────────────────────────────────────────────

/**
 * The increases of a kept species and its lineages that the new background replaces. The save releases them itself
 * (`pcReleaseSavedIncreases`), so the plan's build and scores still hold them.
 */
const supersededRows = (before: PcBuild, after: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcChangeRemoval[] =>
  pcSupersededIncreases(before, after, options).flatMap(({ ref, origin, increases }) => increases.map(({ mark, ability, amount }) =>
    ({ what: "abilityIncrease" as const, id: `${ref}.${mark}`, label: `${origin.name}: ${ability.toUpperCase()} ${amount < 0 ? "" : "+"}${amount}` })));

interface Increase { ability: PcAbility; amount: number; level?: number; label: string }

/** `choice.<key>.<ability>` → key and ability. */
function choiceMark(mark: string): { key: string; ability: PcAbility } | undefined {
  if (!mark.startsWith("choice.")) return undefined;
  const at = mark.lastIndexOf(".");
  const ability = abilityOf(mark.slice(at + 1));
  return ability && at > 7 ? { key: mark.slice(7, at), ability } : undefined;
}

/**
 * The increases behind an origin’s marks, as its option’s plan names them now. Use a saved split
 * even before base scores are set. Without an answer, infer it only when one weighting fits.
 */
function namedIncreases(draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail, context: PcAcquireContext, weighted: boolean): Map<string, Increase> {
  const marks = origin.applied ?? [];
  let selections: PcFeatureChoice[] | undefined;
  if (isPcOriginKind(option.kind)) {
    selections = [];
    for (const choice of option.choices) {
      if (choice.kind !== "ability" && choice.kind !== "weightedAbility") continue;
      const saved = choice.kind === "weightedAbility" && origin.choices?.find(answer => answer.key === choice.key);
      if (saved) {
        selections.push(saved);
        continue;
      }
      const abilities = marks.flatMap(mark => {
        const parsed = choiceMark(mark);
        return parsed?.key === choice.key ? [parsed.ability] : [];
      });
      const values = abilities.flatMap(ability => choice.values.filter(value => abilityOf(value.value) === ability).slice(0, 1));
      if (abilities.length === 0 || values.length !== abilities.length) continue;
      const weights = choice.kind === "weightedAbility" ? weighted ? weightsOf(draft, choice, abilities) : undefined : [];
      if (!weights) continue;
      selections.push({ key: choice.key, selections: values.map((value, index) => ({
        key: value.value, label: value.label, ...(weights[index] !== undefined ? { weight: weights[index] } : {}),
      })) });
    }
  }
  const named = new Map<string, Increase>();
  for (const line of resolveAcquirePlan(option, { ...context, answered: true, ...(selections ? { selections } : {}) }).lines) {
    if (line.apply?.kind === "abilityIncrease" && marks.includes(line.apply.mark)) {
      named.set(line.apply.mark, { ability: line.apply.ability, amount: line.apply.amount, level: line.level, label: line.label });
    }
  }
  return named;
}

/** Every increase the build's answers can name without guessing a weighted split. */
function knownIncreases(draft: Draft): Map<PcAbility, number> {
  const { build } = draft.input;
  const holders: { origin: PcOrigin; context: PcAcquireContext }[] = [
    ...build.classes.flatMap(entry => [entry.origin, ...(entry.subclass ? [entry.subclass] : [])].map(origin => ({ origin, context: contextOf(draft, entry.id) }))),
    ...[build.species, build.background].filter(origin => origin !== undefined).map(origin => ({ origin, context: contextOf(draft) })),
    ...build.features.map(feature => ({ origin: feature.source, context: contextOf(draft, feature.classId, feature.id) })),
  ];
  const sums = new Map<PcAbility, number>();
  for (const { origin, context } of holders) {
    const option = origin.catalogId !== undefined && origin.applied?.length ? draft.options.get(origin.catalogId) : undefined;
    if (!option) continue;
    namedIncreases(draft, origin, option, context, false).forEach(({ ability, amount }) => sums.set(ability, (sums.get(ability) ?? 0) + amount));
  }
  return sums;
}

function permutations(weights: readonly number[]): number[][] {
  if (weights.length <= 1) return [[...weights]];
  return weights.flatMap((weight, index) => permutations([...weights.slice(0, index), ...weights.slice(index + 1)]).map(rest => [weight, ...rest]));
}

/**
 * The weights of a weighted pick, read from the scores: each ability's rise above its base, less the
 * increases other answers name, must cover its weight. Undefined when no single weighting fits.
 */
function weightsOf(draft: Draft, choice: Extract<PcCatalogChoice, { kind: "weightedAbility" }>, abilities: PcAbility[]): number[] | undefined {
  const base = draft.input.build.originScores?.base;
  const known = base ? knownIncreases(draft) : new Map<PcAbility, number>();
  const fitsScores = (weights: number[]) => !base || weights.every((weight, index) =>
    weight <= draft.input.entity.abilityScores[abilities[index]] - base[abilities[index]] - (known.get(abilities[index]) ?? 0));
  const fits = new Map<string, number[]>();
  for (const distribution of choice.distributions.filter(entry => entry.length === abilities.length)) {
    for (const weights of permutations(distribution)) if (fitsScores(weights)) fits.set(weights.join(","), weights);
  }
  return fits.size === 1 ? [...fits.values()][0] : undefined;
}

/**
 * Subtracts the increases an origin's marks stand for, never below the base score (or the score
 * itself when it is already lower). With `aboveLevel`, only those arriving above that class level, and
 * the marks left are returned. Otherwise a mark that neither a stored answer nor the plan names is kept and listed.
 */
function subtractMarks(
  draft: Draft, origin: PcOrigin, option: PcCatalogOptionDetail | undefined, context: PcAcquireContext,
  { aboveLevel, name = origin.name, answers = (origin as PcBuildOrigin).choices ?? [] }: { aboveLevel?: number; name?: string; answers?: readonly PcFeatureChoice[] } = {},
): string[] | undefined {
  const marks = origin.applied ?? [];
  if (marks.length === 0) return undefined;
  const named = option ? namedIncreases(draft, origin, option, context, true) : new Map<string, Increase>();
  // A stored answer names its own points, as the save releases them, though the option no longer asks it (B-R8). So does a
  // fixed increase its maximum cut short.
  const cut = ABILITY_KEYS.flatMap(ability => {
    const mark = `fixed.${ability}`;
    const amount = pcCappedPoints(marks, mark);
    return amount !== undefined && marks.includes(mark) ? [{ mark, ability, amount }] : [];
  });
  const answered = new Map(option && aboveLevel === undefined
    ? [...cut, ...pcAnsweredIncreases(origin, answers, option)].map(entry => [entry.mark, entry] as const) : []);
  const left: string[] = [];
  for (const mark of marks) {
    const stored = answered.get(mark);
    const increase = stored ? { label: `${stored.ability.toUpperCase()} ${stored.amount < 0 ? "" : "+"}${stored.amount}`, ...named.get(mark), ...stored } : named.get(mark);
    if (aboveLevel !== undefined && (increase?.level === undefined || increase.level <= aboveLevel)) {
      left.push(mark);
      continue;
    }
    if (!increase) {
      const picked = choiceMark(mark);
      const choice = option?.choices.find(entry => entry.key === picked?.key);
      if (!mark.startsWith("fixed.") && (!picked || !choice || (choice.kind !== "ability" && choice.kind !== "weightedAbility"))) continue;
      const ability = picked?.ability ?? abilityOf(mark.replace(/^fixed\./, ""));
      draft.keeps.push({ what: "abilityIncrease", id: mark, label: `${name}: ${ability ? `${ability.toUpperCase()} increase` : mark}` });
      continue;
    }
    const score = draft.scores[increase.ability];
    const floor = Math.min(draft.input.build.originScores?.base[increase.ability] ?? 1, score);
    draft.scores[increase.ability] = Math.min(30, Math.max(1, floor, score - increase.amount));
    // One that met its maximum whole gave nothing to take off.
    if (increase.amount !== 0) draft.increases.push({ what: "abilityIncrease", id: mark, label: `${name}: ${increase.label}` });
  }
  return aboveLevel !== undefined && left.length !== marks.length ? left : undefined;
}

// ─── Settling the build ───────────────────────────────────────────────────────

function hasRedactedOwner(draft: Draft, build: PcBuild) {
  return pcTrainingOwners(build).some(({ ref, origin }) => origin.catalogId === undefined && draft.input.catalogStates?.[ref] !== undefined);
}

const ids = <T extends { id: string }>(list: readonly T[]) => new Set(list.map(entry => entry.id));
const spellsOf = (of: PcBuild) => of.spellSources.flatMap(source => source.spells);

/** Entries that disappear from the build, shared by level changes and removal from Features. */
export function pcRemovedEntries(before: PcBuild, build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>) {
  const [featureIds, poolIds, sourceIds, spellIds] = [ids(build.features), ids(build.pools), ids(build.spellSources), ids(spellsOf(build))];
  const rows: PcChangeRemoval[] = [
    ...before.features.filter(entry => !featureIds.has(entry.id)).map(entry => ({ what: "feature" as const, id: entry.id, label: entry.name })),
    ...before.pools.filter(entry => !poolIds.has(entry.id)).map(entry => ({ what: "pool" as const, id: entry.id, label: entry.label })),
    ...before.spellSources.filter(entry => !sourceIds.has(entry.id)).map(entry => ({ what: "spellSource" as const, id: entry.id, label: entry.origin.name })),
    ...spellsOf(before).filter(entry => !spellIds.has(entry.id)).map(entry => ({ what: "spell" as const, id: entry.id, label: entry.name })),
    ...pcLostMasteries(before, build, options),
  ];
  return { rows, spellIds };
}

/** A weapon can be mastered only once. Read stored marks too, in case the catalog award changed. */
function pcLostMasteries(before: PcBuild, after: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcChangeRemoval[] {
  const picks = (build: PcBuild) => new Map([
    ...pcHeldMasteries(build).map(pick => [pick.weapon, pick.label] as const),
    ...pcMasteryPicks(build, options).map(pick => [pick.value, pick.label] as const),
  ]);
  const kept = picks(after);
  return [...picks(before)].filter(([weapon]) => !kept.has(weapon)).map(([id, name]) => ({ what: "mastery", id, label: `${name} mastery` }));
}

function settle(draft: Draft): ChangePlan {
  const { input } = draft;
  const before = input.build;
  const moves = settleNotes(draft);
  settleImprovements(draft, moves);
  const features = draft.build.features.filter(feature => !draft.goneFeatures.has(feature.id)).map(feature => {
    const heir = draft.handedOver.get(feature.id);
    return heir ? pcHandedOver(feature, heir) : feature;
  });
  const stillHeld = (gone: GoneOption, linked: Scope) => gone.heldAsFeature && features.some(feature =>
    feature.source.catalogId === gone.id && (linked === undefined || inScope(feature, linked)));
  const goneWith = (catalogId: number | undefined, linked: PcClassId | undefined) => draft.goneOptions
    .some(gone => gone.id === catalogId && (linked === undefined || gone.scope === undefined || linked === gone.scope) && !stillHeld(gone, linked));

  const pools = releaseSharedPools(before, { ...draft.build, classes: draft.classes }).pools.filter(pool => {
    if (draft.gonePools.has(pool.id)) return false;
    if (pool.resourceKey === undefined || !goneWith(pool.source.catalogId, pool.scaling?.classId)) return true;
    if (pool.scaling) return false;
    draft.keeps.push({ what: "pool", id: pool.id, label: pool.label, kept: "custom" });
    return true;
  });
  // A level names compendium spell ids, scoped to its class. A hand-added spell can
  // keep the source alive even after its last class level goes (the link is detached below).
  const granted = pcReconcileSpellGrants(before, { ...draft.build, classes: draft.classes, features, pools });
  const spellSources = granted.spellSources.flatMap(source => {
    if (source.featureId && draft.goneFeatures.has(source.featureId)) return [];
    const classList = source.classId !== undefined && source.featureId === undefined;
    const recorded = classList ? (before.levels ?? []).filter(record => record.classId === source.classId) : [];
    const lost = new Set(recorded.filter(record => !draft.build.levels?.some(next => next.level === record.level && next.classId === record.classId))
      .flatMap(record => record.spells));
    const marked = pcSpellMarks(before.classes.find(entry => entry.id === source.classId)?.origin)
      .some(mark => mark.line === "fixed" || mark.line === "level" || isPcMysticArcanumChoiceMark(mark.choice));
    const spells = marked ? source.spells : source.spells.filter(spell => spell.spellId === undefined || !lost.has(spell.spellId));
    if (!source.featureId && goneWith(source.origin.catalogId, source.classId)) {
      if (!classList || spells.length === 0) return [];
      for (const spell of spells) draft.keeps.push({ what: "spell", id: spell.id, label: spell.name, kept: "unattributed" });
    }
    return [{ ...source, spells }];
  });

  let build: PcBuild = { ...granted, attacks: draft.build.attacks, spellSources };
  if (build.levels?.length === 0) delete build.levels;
  if (build.startingClassId !== undefined && !build.classes.some(entry => entry.id === build.startingClassId)) delete build.startingClassId;
  const keptPools = new Set(pools.map(pool => pool.id));
  build = withoutPoolLinks(build, new Set(before.pools.filter(pool => !keptPools.has(pool.id)).map(pool => pool.id)));
  build = withoutLostPoolLinks(before, detachRemovedClasses(before, build, input.entity));
  // The save moves a shared pool to its remaining class itself: the plan sends it under the source it is stored with.
  build = { ...build, pools: build.pools.map(pool => {
    const held = before.pools.find(entry => entry.id === pool.id);
    return held && poolClasses(held.scaling).length > 1 && held.source.catalogId !== pool.source.catalogId ? { ...pool, source: held.source } : pool;
  }) };
  build = settledTraining(draft, { ...build, attacks: settledAttacks(draft, build) });

  // A redacted source has no visible marks. Leave its possible contribution for the server
  // to settle from the locked copy, instead of submitting a guessed removal as a manual edit.
  const original = pcAcquireEntity(input.entity);
  const unknown = hasRedactedOwner(draft, build) || pcTrainingOwners(build).some(({ origin }) => origin.catalogId !== undefined && !draft.options.has(origin.catalogId));
  // A retake sends cleared marks, but only the server knows whether the background is fully
  // released. Keep its accepted traits in the entity until then, even when other grants go.
  const forTraits = draft.retakenBackground ? { ...build, background: draft.retakenBackground } : build;
  const settled = pcReconcileTraits(before, { build: forTraits, entity: original });
  const traits = unknown ? original : settled.entity;
  const movement = settledMovement(draft, settled.build, settled.entity, unknown);
  build = draft.retakenBackground ? { ...settled.build, background: build.background } : settled.build;
  const entity: PcChangeEntity = { ...traits, speeds: movement.speeds, abilityScores: draft.scores, hp: draft.hp };
  const { rows, spellIds } = pcRemovedEntries(before, build, draft.options);
  // Play state is not this plan's to write: it names what the change leaves without meaning.
  const items = input.inventory?.items ?? [];
  const workshop = previewWorkshop(before, build, input.play, items);
  build = workshop.build;
  const sheetBefore = calculatePcSheet(input.entity, before, input.play, items);
  const remainingItems = items.filter(item => !workshop.lost.includes(item));
  const books = wizardVolumeBuild(build, remainingItems);
  const play = pcClassPreparations(books, wizardVolumePlay(books, input.play, remainingItems));
  const sheetAfter = calculatePcSheet({ ...input.entity, abilityScores: draft.scores }, build, play, remainingItems);
  const [poolsBefore, poolsAfter] = [new Set(sheetBefore.pools.map(pool => pool.id)), new Set(sheetAfter.pools.map(pool => pool.id))];
  const spellsBefore = ids(spellsOf(before));
  // A class that loses levels gives back its newest preparations above the lowered limit (Q69); the save does the same.
  const unprepared = pcExcessPreparations({ build: before, calculated: () => sheetBefore }, { build, calculated: sheetAfter },
    play.preparedSpellIds.filter(id => spellIds.has(id) || volumePage(id)));
  const removes: PcChangeRemoval[] = [
    ...rows,
    ...spellsOf(books).filter(entry => unprepared.includes(entry.id)).map(entry => ({ what: "spell" as const, id: entry.id, label: `${entry.name} (no longer prepared)` })),
    ...workshop.losses.map(label => ({ what: "feature" as const, label })),
    ...draft.increases, ...supersededRows(before, build, draft.options), ...movement.removes, ...draft.lastRemoves,
  ];
  const drops = {
    preparedSpellIds: input.play.preparedSpellIds.filter((id: PcSpellId) => (spellsBefore.has(id) && !spellIds.has(id)) || unprepared.includes(id)),
    spentPoolIds: (Object.keys(input.play.spent) as PcPoolId[]).filter(id => (input.play.spent[id] ?? 0) > 0 && poolsBefore.has(id) && !poolsAfter.has(id)),
  };
  const moved = moveOutsidePicks(build, moves);
  if (!moved) return refused(input, "Two custom choices would overlap. Reset one to standard before changing levels.");
  const displayed = relinkFeaturePreferences(moved, draft.goneFeatures, moves);
  return { build: displayed, entity, removes, keeps: draft.keeps, pending: draft.pending, touchedLevels: [...draft.touched].sort((a, b) => a - b), drops };
}

/**
 * The speed modes named by the answers that stay. Undefined when
 * one of them is not in `options`, so it could name anything.
 */
function remainingSpeeds(draft: Draft, build: PcBuild): Set<string> | undefined {
  const { replaced } = draft;
  const held = [
    ...build.classes.flatMap(entry => [entry.origin, ...(entry.subclass && !(replaced?.kind === "subclass" && replaced.classId === entry.id) ? [entry.subclass] : [])]),
    ...(["species", "background"] as const).flatMap(kind => build[kind] && replaced?.kind !== kind ? [build[kind]] : []),
    ...build.features.map(feature => feature.source),
  ];
  const named = new Set<string>();
  for (const { catalogId } of held) {
    if (catalogId === undefined) continue;
    const option = draft.options.get(catalogId);
    if (!option) return undefined;
    Object.keys(option.metadata.speeds ?? {}).filter(mode => !branchOfSpeed(option, mode)).forEach(mode => named.add(mode.toLowerCase()));
  }
  return named;
}

/**
 * Speed uses the remaining catalog modes. For senses and defenses only an accepted
 * contribution can explain a change, even when the catalog names the same range.
 */
function settledMovement(draft: Draft, build: PcBuild, settled: PcAcquireEntity, unknown: boolean): { speeds: PcChangeEntity["speeds"]; removes: PcChangeRemoval[] } {
  const { entity } = draft.input;
  const speeds = { ...(unknown ? entity : settled).speeds };
  const removes: PcChangeRemoval[] = [];
  const remaining = draft.goneDetails.some(option => option.metadata.speeds) ? remainingSpeeds(draft, build) : undefined;
  const seen = new Set<string>();
  for (const option of draft.goneDetails) {
    for (const [mode, distance] of Object.entries(option.metadata.speeds ?? {})) {
      if (branchOfSpeed(option, mode)) continue;
      const current = speeds[mode];
      const given = draft.gonePicks.get(option);
      if (given && !given.includes(pcPickedSpeedMark(mode, distance))) continue;
      if (current === undefined || seen.has(`speed:${mode}`)) continue;
      seen.add(`speed:${mode}`);
      const goes = current === distance && remaining && !remaining.has(mode.toLowerCase()) && mode !== "walk" && !draft.typedSpeeds.has(mode);
      if (goes) delete speeds[mode];
      (goes ? removes : draft.keeps).push({ what: "speed", id: mode, label: `${titleCase(mode)} speed ${current} ft.` });
    }
  }
  // A speed equal to the walking speed goes with its last owner's mark and stays while another owner holds it (08).
  const remainingModes = new Set(pcGrantedEffects(build).walking.map(relation => relation.mode));
  for (const { mode } of pcGrantedEffects(draft.input.build).walking) {
    if (seen.has(`speed:${mode}`) || entity.speeds[mode] !== undefined) continue;
    seen.add(`speed:${mode}`);
    const label = `${titleCase(mode)} speed equal to walking speed`;
    if (!remainingModes.has(mode)) removes.push({ what: "speed", id: mode, label });
    else if (walkingOwners(draft.input.build, mode) > walkingOwners(build, mode)) draft.keeps.push({ what: "speed", id: mode, label });
  }
  // A bonus to speed goes with the answer that gave it. One whose feature goes has that feature's own line.
  for (const feature of draft.input.build.features) {
    const held = build.features.find(entry => entry.id === feature.id);
    if (!held) continue;
    const left = speedBonuses(build, held);
    for (const [mode, amount] of speedBonuses(build, feature)) {
      if (left.has(mode)) continue;
      removes.push({ what: "speed", id: `${feature.id}:${mode}`, label: `${titleCase(mode)} speed +${amount} ft.` });
    }
  }
  const lost = pcAcceptedTraits(draft.input.build, build);
  const stillGranted = pcAcceptedTraits(build);
  for (const grant of lost) {
    if (grant.kind === "speed") {
      const { mode } = grant;
      if (seen.has(`speed:${mode}`) || entity.speeds[mode] === undefined) continue;
      seen.add(`speed:${mode}`);
      const rows = unknown ? draft.pending : speeds[mode] === entity.speeds[mode] ? draft.keeps : removes;
      rows.push({ what: "speed", id: mode, label: `${titleCase(mode)} speed ${entity.speeds[mode]} ft.` });
      continue;
    }
    if (grant.kind === "defense") {
      const id = `${grant.category}:${grant.value}`;
      const label = pcTraitLabel(grant);
      if (seen.has(label)) continue;
      seen.add(label);
      const rows = pcHasDefense(settled, grant) ? draft.keeps : unknown ? draft.pending : removes;
      rows.push({ what: "defense", id, label });
      continue;
    }
    if (grant.conditionNote || seen.has(grant.sense)) continue;
    const id = grant.sense;
    seen.add(id);
    const range = (lines?: string[]) => lines?.map(text => sensePattern(id).exec(text)?.[1]).find(Boolean);
    const old = range(entity.senses);
    const next = range(settled.senses);
    // The visible ranges alone may not explain the current total (for example a hidden
    // bonus). Only a surviving equal or stronger base proves that losing this base costs nothing.
    const protectedRange = grant.mode !== "add" && stillGranted.some(other =>
      other.kind === "sense" && other.sense === id && !other.conditionNote && other.mode !== "add" && other.distance >= grant.distance);
    if (unknown && old && (old !== next || !protectedRange)) {
      draft.pending.push({ what: "sense", id, label: `${titleCase(id)} ${old} ft.` });
      continue;
    }
    if (old && old !== next) removes.push({ what: "sense", id, label: `${titleCase(id)} ${old} ft.` });
    if (next) draft.keeps.push({ what: "sense", id, label: `${titleCase(id)} ${next} ft.` });
  }
  return { speeds, removes };
}

/** The bonuses to speed one feature gives with its answers, by mode. */
const speedBonuses = (build: PcBuild, feature: PcFeature) => new Map((pcGrantedEffects({
  ...build, classes: [], species: undefined, background: undefined, features: [feature],
}).speedBonus ?? [])
  .flatMap(({ amount, modes }) => modes.map(mode => [mode, amount] as const)));

/** How many of the build's owners hold an accepted speed of this mode equal to the walking speed. */
function walkingOwners(build: PcBuild, mode: string): number {
  const mark = pcEffectMark("walking", mode);
  return [...build.classes.flatMap(entry => [entry.origin, entry.subclass]), build.species, build.background, ...build.features.map(feature => feature.source)]
    .filter(origin => origin?.applied?.map(pcPlainMark).some(held => held === mark || held.startsWith(`${mark}/`))).length;
}

/** The player's attacks stay. One drawn with a removed feature loses the link; one rolled with a removed spell keeps its name as text. */
function settledAttacks(draft: Draft, build: PcBuild): PcBuild["attacks"] {
  const features = new Set(build.features.map(feature => feature.id));
  const spells = new Set(build.spellSources.flatMap(source => source.spells.map(spell => `${source.id}/${spell.id}`)));
  const spellName = (spellId: string) => draft.input.build.spellSources.flatMap(source => source.spells).find(spell => spell.id === spellId)?.name ?? "";
  return build.attacks.map(attack => {
    let next = attack;
    if (attack.featureId !== undefined && !features.has(attack.featureId)) {
      next = { ...next };
      delete next.featureId;
    }
    const { roll } = attack;
    if (roll.kind === "spell" && !spells.has(`${roll.sourceId}/${roll.spellId}`)) next = { ...next, roll: { kind: "manual", text: spellName(roll.spellId) } };
    if (next !== attack) draft.keeps.push({ what: "attack", id: attack.id, label: attack.name, kept: "custom" });
    return next;
  });
}
