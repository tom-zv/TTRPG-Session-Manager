import { readDruidBeasts, readDruidCalls } from "./pcDruidModel.js";
import { wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { resolveStartingGear } from "./startingGearService.js";
import { resolveCauldron } from "./cauldron.js";
import { reconcileArtificerBuild, resolveArtificerAction } from "./artificerService.js";
import { writesStone, resolveStone } from "./wizardStone.js";
import { repeatedPreparation } from "./spellPrintings.js";
import { afterShamanRemoval } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { trainsWithFaction } from "shared/domain/encounters/dnd5e/pcWarcraft/actions.js";
import { readWizardBeast } from "./wizardBeastModel.js";
import { withWizardPages } from "./wizardVolumes.js";
import { readWizardPick } from "./wizardBook.js";
import { notifyPcSheetChanged } from "./pcSheetChanges.js";
import type { PoolConnection } from "mysql2/promise";
import { dnd5ePool, withReadSnapshot, withTransaction } from "src/db.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAbility, PcAcquireEntity, PcBuild, PcBuildSave, PcClassId, PcFeatureId, PcFieldIssue, PcInventoryRow, PcPartyLevelGrant, PcPartyLevels, PcSheet, PcSheetCommand, PcSpellId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eIdentifiedInventory, DnD5eIdentifiedInventoryItem, DnD5eStoredInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import {
  calculatePcSheet, initialPcBuild, initialPcPlayState, pcWithDerivedFirstArmor, projectPcSheet, reconcilePcPlayState, validatePcBuild, PC_LIMITS,
} from "shared/domain/encounters/dnd5e/pcSheet.js";
import { catalogCasting, namedReactions, untimedSpells, type PcCastingLookup } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import type { EncounterReactions } from "shared/DTO/pcSheets/reactions.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { fetchAllSpells, fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { walkerSpell } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { spellDbToDomain, spellDbToSummary } from "src/api/compendium/spells/spellTransformer.js";
import { isPcBuildOriginRef, parsePcOriginRef, pcAcquireOwner, pcOriginAt } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcPsionicKeptSpell } from "shared/domain/encounters/dnd5e/pcPsionicSorcery.js";
import { pcReconcileSpellGrants, pcPicksNowGranted } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { pcAcquireEntity as acquireEntity, pcReconcileTraits } from "shared/domain/encounters/dnd5e/pcAcquire/traits.js";
import { pcCountedScore, pcReleaseSavedIncreases, pcScoreDecrease, pcTypedScores } from "shared/domain/encounters/dnd5e/pcAcquire/savedIncreases.js";
import { clampScore, pcReleaseAbilityAnswers, type PcScoreDecrease } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { detachRemovedClasses, pcWithoutLostArmorFormula } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { pcConstitutionGain, pcConstitutionHitPoints, pcSpeciesThroughLevel, pcWithMovedOutsidePicks } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { pcFeatureMasteryThroughLevel } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { applyPcSheetCommand, type PcCommandOptions } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcWithFollowedAttacks } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { isPaladinChoice } from "shared/domain/encounters/dnd5e/pcPaladin/choices.js";
import { paladinAfterLevel, restoreStyleCantrips } from "shared/domain/encounters/dnd5e/pcPaladin/styleCantrips.js";
import { paladinChoiceOnLockedSheet } from "./pcPaladinChoice.js";
import { checkDemonHunter } from "./pcDemonHunter.js";
import { resolvePaladinOath } from "./pcPaladinOath.js";
import { printingChanged } from "./pcSpellPrintings.js";
import { PC_SPELL_POOL, pcExcessPreparations, pcSpellKey, pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { planLevelPreparation } from "shared/domain/encounters/dnd5e/pcLevelPreparation.js";
import { pcAvailableLevel, pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { pcSettledMaximum, pcWithRebasedCovered } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { updateCoreEntity } from "../compendium/entities/entityModel.js";
import campaignModel from "src/api/campaigns/campaignModel.js";
import dnd5eModel from "../compendium/entities/dnd5e/dnd5eEntityModel.js";
import {
  attachItemRules, newInventoryRowId, projectInventory, readInventory, storeLockedInventory,
} from "../compendium/entities/dnd5e/dnd5eInventoryModel.js";
import {
  readPcCurrentHp, readPcItemRules, readRangerPrintings, readPcCatalogLinks,
  readPcSheetRow, storePcBuild, storePcCurrentHp, storePcPlay, type PcSheetRow,
} from "./pcSheetModel.js";
import { clampPcCurrentHp, normalizePcBuildOverrides, pcStatBlockFields } from "./pcStatBlock.js";
import {
  canRead, contextFor, inventoryViewer, lockSheet, notFound, viewerFor,
  type LockedSheet, type PcSheetViewer, type SheetUser,
} from "./pcSheetAccess.js";
import { feySpellOwners } from "./pcRangerGrants.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { holdsMark, markCopy } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { briefSpell, earlierBrief } from "src/services/encounters/dnd5e/oneAtATime.js";
import { readLivePc } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { huntersMarks } from "./pcRangerMarkModel.js";
import { readCompanionBeast } from "./pcRangerBeastModel.js";
import { readWinterWalker } from "./pcWinterWalkerModel.js";
import { conflict, project, rangerGrants, rangerPrintings, rejected } from "./pcSheetView.js";
import { pcRangerGrants } from "shared/domain/encounters/dnd5e/pcRanger.js";
import { bondedCompanion, settleRangerPlay } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { addsLinkedFeature, settleBeastAwards } from "shared/domain/encounters/dnd5e/pcBeastAwards.js";
import { pcLineageLosses } from "shared/domain/encounters/dnd5e/pcAcquire/lineageLosses.js";
import { sameJson } from "shared/domain/sameJson.js";
import { BuildResolver } from "./pcBuildResolver.js";
import { FreePickTracker } from "./pcBuildEligibility.js";
import { acquireDruidLand, landAtRest } from "./pcDruidLand.js";

// ─── Character sheet service ──────────────────────────────────────────────────
// GET, PUT /build and POST /commands under /api/dnd5e/entities/:id/pc-sheet?campaignId=. Owners
// reach their characters in the campaign's party (PARTY_CHARACTER_WHERE); GMs any PC available in
// the campaign, whoever runs it. Anything else, including an NPC, is the same 404. Writes lock the
// core row (and a GM's campaign rows), the dnd5e.entities row, then the pc_sheets row, on one
// connection, and recheck access under those locks. Successes and 409s project through `project`,
// which leaves out catalog and spell links outside the viewer's campaign scope.
// Writes run READ COMMITTED. The character lock serializes binding changes, including changes in
// other campaigns. Read their current selection and snapshot without locking their campaign afterward.

// ─── Read ─────────────────────────────────────────────────────────────────────

/** The scoped sheet, from one consistent read. Never writes: a legacy PC projects its defaults. */
async function getPcSheet(user: SheetUser, campaignId: number, entityId: number): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  // One read view for the character, its sheet, gear and catalog links.
  return withReadSnapshot(dnd5ePool, async connection => {
    const sheet = await readScopedSheet(connection, entityId, viewer);
    if (!sheet) throw notFound();
    return sheet;
  });
}

/** The sheet as this viewer reads it, on the caller's snapshot; null for a character the viewer may not read. `lock` takes
 * the stored sheet as it is now, for a writer that already holds the character. */
export async function readScopedSheet(connection: PoolConnection, entityId: number, viewer: PcSheetViewer, lock = false): Promise<PcSheet | null> {
  if (!await canRead(connection, entityId, viewer)) return null;
  const entity = await dnd5eModel.readEntity(connection, entityId);
  const inventory = await readInventory(connection, entityId, inventoryViewer(viewer));
  if (!entity || entity.role !== "pc" || !inventory) return null;
  const row = await readPcSheetRow(connection, entityId, lock);
  const currentHp = await readPcCurrentHp(connection, entityId);
  return project(connection, viewer, entity, row, currentHp, inventory, await contextFor(connection, entityId, viewer, row));
}

/** Timing and concentration come from the index visible to this viewer in this campaign. */
async function readCastingCatalog(connection: PoolConnection, { isGm, campaignId }: PcSheetViewer) {
  const scope = { isGm, campaignId };
  return catalogCasting((await fetchAllSpells(connection, scope)).map(({ spell, tags }) => spellDbToSummary(spell, tags, scope)));
}

/** The named reactions of each character among `entityIds` whose sheet this viewer may read. The others are left out whole. */
export async function readNamedReactions(
  connection: PoolConnection, entityIds: readonly number[], viewer: PcSheetViewer,
): Promise<EncounterReactions["characters"]> {
  let catalog: PcCastingLookup | undefined;
  const characters: EncounterReactions["characters"] = [];
  for (const entityId of entityIds) {
    const sheet = await readScopedSheet(connection, entityId, viewer);
    if (!sheet) continue;
    if (!catalog && untimedSpells(sheet).length) catalog = await readCastingCatalog(connection, viewer);
    characters.push({ entityId, reactions: namedReactions(sheet, spell => catalog?.(spell)?.castingTime) });
  }
  return characters;
}

// ─── Build save ───────────────────────────────────────────────────────────────

/**
 * Save the build under its expected revision with the shared stat-block fields it carries: catalog
 * references resolve and confirmed acquire-plan lines apply on the server, the build owns languages, alignment and the derived skills,
 * saves, AC and passive Perception and writes them through to the stat block, and the locked play
 * state is reconciled. Stale: 409 with the latest sheet; invalid: 400 by path; nothing is written.
 */
async function savePcBuild(user: SheetUser, campaignId: number, entityId: number, save: PcBuildSave): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed } = await withTransaction(dnd5ePool, async connection => {
    const locked = await lockSheet(connection, entityId, viewer, true);
    if (save.expectedRevision !== locked.row.buildRevision) {
      throw await conflict(connection, locked, viewer, "stale", "The character has changed.", "build");
    }
    if (save.levelPreparation && save.levelPreparation.expectedPlay !== locked.row.playRevision) {
      throw await conflict(connection, locked, viewer, "stale", "The sheet changed. Review your spell choices and confirm again.", "play");
    }
    if (locked.row.buildRevision >= PC_LIMITS.revision) {
      throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "build");
    }
    const followed = pcWithFollowedAttacks(locked.row.build, save.build);
    if (followed.unclear !== undefined) {
      const { name } = save.build.attacks[followed.unclear];
      throw new ValidationError("Invalid character build.", [{ path: `build.attacks.${followed.unclear}.followsItem`,
        message: `${name} now takes its bonuses from the sheet. Reopen it and make the change again.` }]);
    }
    save = { ...save, build: followed.build };
    refuseUnavailableLevel(viewer, locked, save.build);
    if (locked.context.authority.kind !== "persistent" && locked.row.build && pcTotalLevel(save.build) < pcTotalLevel(locked.row.build)) {
      throw await conflict(connection, locked, viewer, "liveAuthority", "Undo this level after the encounter.", "play");
    }
    const patch = save.entity ?? {};
    if (patch.hp !== undefined && patch.hp !== locked.entity.hp && locked.context.authority.kind !== "persistent") {
      throw await conflict(connection, locked, viewer, "liveAuthority", "Change maximum HP on the live encounter board.", "play");
    }
    // A moved level gives an outside pick or an improvement's feat another id: the save compares it, and what it holds, with itself.
    const stored = locked.row.build && pcWithMovedOutsidePicks(locked.row.build, save.build);
    const resolver = new BuildResolver(connection, viewer);
    const currentDomain = dnd5eEntityDbToDomain(locked.entity);
    // The change plan explicitly clears every mark when taking the same background anew.
    // Resolve it as a fresh link, without restoring old answers or subtracting custom parts again.
    // An ordinary edit (including Reset to standard) keeps the stored background as its baseline. So does a save with
    // the marks cleared that does not give up everything the background gave: it releases exactly the contributions it
    // gives up and keeps the rest, with the ownership marks of retained grants (02-R17–R19). A released pick reopens and
    // released fixed training is declined, so training set by hand later stays the character's own (Q39).
    const background = save.build.background;
    // What the request lowers each score by, from the locked scores: each point counts once, first for the background's
    // increases, then for the feature answers and features the save drops (14-R1, Q51).
    const decrease = pcScoreDecrease(stored, save.build, patch.abilityScores, currentDomain.abilityScores);
    // A background increase the request lowered only in part is released whole: the rest is taken before the features' (14b-R10).
    const owed: PcScoreDecrease = new Map();
    let previous = stored;
    let requested = save.build;
    const release = previous?.background && background?.applied?.length === 0 && !background.custom
      && !background.choices?.length && patch.abilityScores
      ? await resolver.backgroundRelease(previous, requested, decrease, owed)
      : undefined;
    if (release === "retake" && previous && background) {
      previous = { ...previous };
      delete previous.background;
      const fresh = { ...background };
      delete fresh.applied;
      requested = { ...requested, background: fresh };
    } else if (release !== undefined && release !== "retake" && previous?.background && background) {
      previous = { ...previous, background: release };
      requested = { ...requested, background: { ...background, applied: release.applied ?? [] } };
    }
    const sent = acquireEntity({ ...currentDomain, ...patch });
    const lowered = owedLowered(sent, owed, previous?.originScores?.base);
    let resolved = detachRemovedClasses(stored, await resolver.build(requested, previous, sent), currentDomain);
    const available = pcAvailableLevel(previous ?? initialPcBuild(currentDomain), locked.row.play ?? initialPcPlayState());
    await checkDemonHunter(resolver, stored, resolved, save, available);
    // A lower class must not regain its old higher-level picks.
    if (previous) resolved = await resolver.loweredClasses(previous, resolved);
    // A feat held through a lowered character level loses the mastery picks it stored of awards above it; one sent anew is
    // judged (06-R6).
    const total = pcTotalLevel(resolved);
    const before = previous;
    if (before && total < pcTotalLevel(before)) {
      const speciesId = resolved.species?.catalogId;
      if (speciesId !== undefined) resolved = pcSpeciesThroughLevel(resolved, await resolver.ownedDetail(speciesId) ?? undefined, total);
      resolved.features = await Promise.all(resolved.features.map(async feature => {
        const held = before.features.find(candidate => candidate.id === feature.id && candidate.source.catalogId === feature.source.catalogId);
        return held?.source.catalogId === undefined ? feature
          : pcFeatureMasteryThroughLevel(feature, await resolver.masteryAwards(held.source.catalogId), total, held.choices);
      }));
    }
    // Which picks stay held is followed through every stage: one released here and taken again later is new (D5, 04-R1).
    const picks = new FreePickTracker(stored);
    picks.see(resolved);
    // An owner or answer the save dropped outside a change plan releases the training it gave (02-R5).
    // A package this save's acquisition of the background answers sets the custom quotas (14b-R5); the acquisition judges it.
    const drafted = resolved.background?.catalogId === undefined ? []
      : (save.acquire ?? []).filter(request => request.optionId === resolved.background?.catalogId).flatMap(request => request.selections ?? []);
    let state = await resolver.backgroundCustom(previous, { build: await resolver.released(previous, resolved), entity: lowered }, drafted);
    const lost = await resolver.lostIncreaseOptions(stored, state.build);
    if (previous) {
      // The scores a viewer sends still hold what an origin hidden from them gave: dropped, it gives that back here.
      const unseen = { isUnseen: (id: number) => resolver.isHidden(id), typed: pcTypedScores(stored, save.build, patch.abilityScores, currentDomain.abilityScores) };
      state = pcReleaseSavedIncreases(previous, state, lost, decrease, unseen);
    }
    const heldScores = currentDomain.abilityScores;
    const released = state.build;
    const counted = (ability: PcAbility) => pcCountedScore(stored, released, ability, heldScores[ability], patch.abilityScores?.[ability] ?? heldScores[ability], lost);
    resolver.refuseCustomOverCap(stored, released, counted, state.entity.abilityScores);
    // Scores the request says count leave their whole change to `settleConstitution`, unless the maximum sent holds it already.
    const unmoved = save.scoresCountForMaximum && (patch.hp === undefined || locked.context.authority.kind !== "persistent");
    const constitution = unmoved ? heldScores.con : counted("con");
    state = await resolver.releasedSpeeds(stored, pcReconcileTraits(stored, state));
    picks.see(state.build);
    // A copy added by hand is told apart first, so that these give the award itself.
    const printed = save.acquire?.length ? await savedPrintings(connection, stored, state.build) : undefined;
    if (printed) state = { ...state, build: settleBeastAwards(stored, state.build, printed) };
    for (const [index, request] of (save.acquire ?? []).entries()) {
      const moved = requested.levels?.find(record => record.classId === request.classId
        && previous?.levels?.some(old => old.level === record.level && old.classId !== record.classId));
      state = await resolver.acquire(state, request, `acquire.${index}`, moved?.level, decrease);
      picks.see(state.build);
    }
    // After the acquisitions, which merge the stored answers with theirs.
    state = await resolver.askedAnswers(previous, state);
    // A lineage taken or gone gives back or restores the species grants it replaces (14b); an unchanged one keeps them (R9).
    const replaced = await resolver.lineageReplacement(state, previous);
    // An acquisition that replaced a held owner's answers releases what the replaced picks gave (02-R5).
    if (save.acquire?.length || replaced !== state) state = { ...replaced, build: await resolver.released(previous, replaced.build) };
    // An owner linked, levelled or answered without an acquisition records what it does not own (02-R1, R6).
    state = await resolver.settleOwners(state);
    state = { ...state, build: await resolver.levelSpells(state.build, state.entity, locked.row.play?.preparedSpellIds ?? []) };
    state = { ...state, build: await resolver.mysticChanges(state.build, save.mysticReplacements) };
    // A species or background linked here shows its printed text; a lineage taken or gone moves which copy that is.
    // Compared with the stored build: a background taken anew keeps the entry it has.
    state = { ...state, build: await resolver.originTexts(state.build, stored, { missing: save.originTexts }) };
    // A baseline rank stays with a claimant of its value until the last release (15-R9).
    state = { ...state, build: await resolver.carriedRanks(stored, state.build) };
    // A duplicate this save ended is no longer asked about.
    state = { ...state, build: await resolver.slotFeats({ ...state, build: await resolver.soleGrants(state.build) }) };
    // A free discipline repeated in its progression is the one eligibility refusal; unmet prerequisites save (D4, D5).
    await picks.refuse(resolver, state.build, save.acquire);
    state = { ...state, build: await resolver.leftOutMarks(previous, state.build) };
    state = { ...state, build: await resolver.turnedDownMarks(previous, state) };
    state = { ...state, build: await resolvePaladinOath(resolver, stored, state.build, save, currentDomain.alignment, available) };
    return storeBuild(connection, entityId, viewer, locked, state.build, save.acquire?.length || state.entity !== sent ? { ...patch, ...state.entity } : patch,
      { levelPreparation: save.levelPreparation, unprepared: save.unprepared, maximum: save.confirmedMaximum, typedMaximum: save.typedMaximum, constitution, scoresCount: save.scoresCountForMaximum },
      async final => {
        if (save.levelPreparation) await resolver.checkLevelPreparations(final, save.levelPreparation.classId, save.levelPreparation.spellIds);
        resolver.refuseLostKnownPicks(final);
        await resolver.refuseLostExpandedPicks(final);
      });
  }, "READ COMMITTED");
  if (changed) notifyPcSheetChanged(entityId);
  return sheet;
}

/** `sent` less the points still `owed` for released increases (more those of penalties), never below the base score (or the score when lower). */
function owedLowered(sent: PcAcquireEntity, owed: PcScoreDecrease, base: PcAcquireEntity["abilityScores"] | undefined): PcAcquireEntity {
  if (owed.size === 0) return sent;
  const abilityScores = { ...sent.abilityScores };
  for (const [ability, amount] of owed) {
    const score = abilityScores[ability];
    abilityScores[ability] = clampScore(Math.max(Math.min(base?.[ability] ?? 1, score), score - amount));
  }
  return { ...sent, abilityScores };
}

/**
 * A player's save may not take the total level above what the stored build and play make
 * available (the stored advancement counts). A GM's save is never refused here.
 */
function refuseUnavailableLevel(viewer: PcSheetViewer, locked: LockedSheet, requested: PcBuild): void {
  if (viewer.isGm) return;
  const stored = locked.row.build ?? initialPcBuild(dnd5eEntityDbToDomain(locked.entity));
  const total = pcTotalLevel(requested);
  if (total <= pcTotalLevel(stored) || total <= pcAvailableLevel(stored, locked.row.play ?? initialPcPlayState())) return;
  throw new ValidationError("Invalid character build.", [{ path: "build.classes", message: "No level is available for this character yet." }]);
}

/**
 * What a confirmed change showed: preparations it unprepares (19-R3), the resulting maximum HP and credit, and whether its
 * maximum is a typed whole total (catalog-vitals). `constitution` is the score the maximum it starts from counts, absent
 * when the write takes and gives up no increase. `scoresCount`: a maximum sent holds what the scores sent change.
 */
interface ConfirmedChange {
  /** Coupled state of a checked class action. Reconcile and persist it with the same Build. */
  effect?: { play?: PcSheet["play"]; currentHp?: number };
  levelPreparation?: PcBuildSave["levelPreparation"];
  unprepared?: readonly PcSpellId[];
  maximum?: PcBuildSave["confirmedMaximum"];
  typedMaximum?: boolean;
  constitution?: number;
  scoresCount?: boolean;
}

/** `build` with `credit` as its HP credit; undefined leaves the field out. */
function withHpCredit(build: PcBuild, credit: number | undefined): PcBuild {
  const credited: PcBuild = { ...build, hpCredit: credit };
  if (credit === undefined) delete credited.hpCredit;
  return credited;
}

/**
 * The maximum moved by the increases a write takes or gives up, once, over the final build: from the request's base (the
 * stored maximum with the levels it adds or takes, at the Constitution held before), else the stored maximum. A typed whole
 * total (`typed`) stays. So does a maximum an encounter holds: `gained` is then what the change leaves owed.
 */
function settleConstitution(
  locked: LockedSheet, build: PcBuild, rows: readonly PcInventoryRow[], patch: NonNullable<PcBuildSave["entity"]>, counted: number | undefined, typed: boolean,
) {
  if (counted === undefined) return { patch, gained: 0 };
  const held = dnd5eEntityDbToDomain(locked.entity);
  const stored = locked.row.build ?? initialPcBuild(held);
  const con = patch.abilityScores?.con ?? held.abilityScores.con;
  if (locked.context.authority.kind !== "persistent") return { patch, gained: pcConstitutionGain(stored, build, counted, con, rows) };
  if (typed && patch.hp !== undefined) return { patch, gained: 0 };
  const base = patch.hp ?? held.hp;
  const hp = pcConstitutionHitPoints(base, stored, build, counted, con, rows);
  return { patch: hp === base ? patch : { ...patch, hp }, gained: 0 };
}

/**
 * The HP ledger (catalog-vitals design §3, D1–D3) over the final build and the carried `rows`: the accepted owners' bonus and
 * what items add through Constitution. The request's `hpCredit` never counts: only the locked stored credit. Outside an
 * encounter the owed bonus is booked once: a typed whole total (`typed`, D1) already holds it, so the maximum stays as typed;
 * otherwise it moves the maximum the save leaves (the request's base, else the stored one), clamped. Either way the credit
 * becomes the bonus. While an encounter holds the vitals the stored maximum stays, so the bonus stays owed until a later save
 * or `settleMaxHp`; the credit then follows only what a new own score takes from the items' part, and what the score itself
 * `gained` comes off it, so that is owed too. `raised` is whether the bonus itself raised the maximum, for D2's full stays full.
 */
function settleHpCredit(
  locked: LockedSheet, build: PcBuild, rows: readonly PcInventoryRow[], { patch, gained }: ReturnType<typeof settleConstitution>, typed: boolean,
) {
  const stored = locked.row.build?.hpCredit;
  const { con } = dnd5eEntityDbToDomain(locked.entity).abilityScores;
  const base = patch.hp ?? locked.entity.hp;
  const { maximum, credit } = pcSettledMaximum(build, rows, {
    base, credit: stored, held: con, con: patch.abilityScores?.con ?? con,
    typed: typed && patch.hp !== undefined, bound: locked.context.authority.kind !== "persistent", gained,
  });
  const credited = withHpCredit(build, credit === (stored ?? 0) ? stored : credit || undefined);
  return maximum === base ? { build: credited, patch, raised: false } : { build: credited, patch: { ...patch, hp: maximum }, raised: maximum > base };
}

/**
 * Stored current HP after a build save (D2), judged against the locked current and maximum only: lowered to a lower final
 * maximum, never raised by a typed or base change (null stays full). A stored number that was full before a catalog bonus
 * raised the final maximum stays full (as null does). A base the save passes through is never a maximum, so it never clamps.
 */
function savedCurrentHp(locked: LockedSheet, maximum: number | undefined, raised: boolean) {
  if (maximum === undefined) return locked.currentHp;
  if (raised && maximum > locked.entity.hp && locked.currentHp === locked.entity.hp) return maximum;
  return clampPcCurrentHp(locked.currentHp, maximum);
}

/** The Ranger's printed features, for a save that holds one or adds a linked feature that could be a copy of one. */
const savedPrintings = async (connection: PoolConnection, stored: PcBuild | null, build: PcBuild) =>
  (stored && await rangerPrintings(connection, stored)) ?? await rangerPrintings(connection, build)
    ?? (addsLinkedFeature(stored, build) ? await readRangerPrintings(connection) : undefined);

/**
 * Stores a resolved build and its stat-block patch under the locked revision plus one, or nothing when both are unchanged.
 * `confirmed.unprepared`, the preparations a confirmed level change showed it would unprepare, must match the locked trim
 * (19-R3); `confirmed.maximum`, the maximum HP and credit it showed, must match the locked result of the HP ledger.
 * `judge` sees the build as it will be stored, before anything is written.
 */
async function storeBuild(
  connection: PoolConnection, entityId: number, viewer: PcSheetViewer, locked: LockedSheet, resolved: PcBuild, requested: NonNullable<PcBuildSave["entity"]>,
  confirmed: ConfirmedChange = {}, judge?: (final: PcBuild) => Promise<void>,
): Promise<{ sheet: PcSheet; changed: boolean }> {
  const currentDomain = dnd5eEntityDbToDomain(locked.entity);
  // A selected formula whose last owner the save dropped at any stage (a displaced pick, a refresh) goes with it, unless the
  // final build grants it again (catalog-vitals 02-R2).
  const held = locked.row.build && pcWithMovedOutsidePicks(locked.row.build, resolved);
  const printed = await savedPrintings(connection, held, resolved);
  if (printed) resolved = settleBeastAwards(held, resolved, printed);
  const workshop = await reconcileArtificerBuild(connection, locked, pcWithoutLostArmorFormula(held, resolved), confirmed.effect?.play);
  const settledArmor = workshop.build;
  locked = { ...locked, inventory: workshop.inventory };
  const carried = await withWizardPages(connection, locked.context.campaignId, await attachItemRules(connection, locked.inventory.items, inventoryViewer(viewer)));
  const armored = locked.row.build || requested.ac !== undefined ? settledArmor : pcWithDerivedFirstArmor(settledArmor, currentDomain, carried);
  const normalized = normalizePcBuildOverrides(pcReconcileSpellGrants(held, restoreStyleCantrips(armored, locked.row.play)), { ...currentDomain, ...requested }, locked.row.build);
  const typed = confirmed.typedMaximum === true;
  // A score typed without the maximum following it: what the levels a typed total counts hold of it stays as it was.
  const { constitution, scoresCount } = confirmed;
  const rebased = typed && requested.hp !== undefined && !normalized.classes.length ? { ...normalized, startingHitPoints: "keep" as const }
    : constitution === undefined || scoresCount || (typed && requested.hp !== undefined) ? normalized
    : pcWithRebasedCovered(normalized, currentDomain.abilityScores.con, constitution, carried);
  const { build, patch, raised } = settleHpCredit(
    locked, rebased, carried, settleConstitution(locked, rebased, carried, requested, constitution, typed), typed,
  );
  const issues = validatePcBuild(build);
  if (issues.length > 0) {
    throw new ValidationError("Invalid character build.", issues.map((issue): WriteIssue => ({ path: `build.${issue.field}`, message: issue.message })));
  }
  await judge?.(build);
  const maxHpChanged = patch.hp !== undefined && patch.hp !== locked.entity.hp;
  const entity: DnD5eEntityDetails = { ...currentDomain, ...patch };
  // Another write since the preview (a template maximum, a level, a benefit) would store a maximum the player did not confirm.
  if (confirmed.maximum && (confirmed.maximum.maximum !== entity.hp || confirmed.maximum.credit !== (build.hpCredit ?? 0))) {
    throw await conflict(connection, locked, viewer, "stale", "The character has changed.", "build");
  }

  const lockedPlay = workshop.original;
  const leveled = paladinAfterLevel(locked.row.build, build, workshop.play);
  const beastHeld = settleRangerPlay(leveled, { stored: locked.row.build, moved: held, build }, printed);
  const reconciled = reconcilePcPlayState(build, afterShamanRemoval(build, beastHeld), carried);
  const settled = calculatePcSheet(entity, build, reconciled, carried);
  // A class that lost levels gives back the newest preparations above its lowered limit (Q69), as the change plan showed.
  const stored = locked.row.build;
  const unprepared = stored ? pcExcessPreparations(
    { build: stored, calculated: () => calculatePcSheet(currentDomain, stored, lockedPlay, carried) }, { build, calculated: settled }, reconciled.preparedSpellIds,
  ) : [];
  // Another write since the preview (a preparation changed) would unprepare spells the player did not confirm.
  const shown = confirmed.unprepared;
  if (shown && (shown.length !== unprepared.length || unprepared.some(id => !shown.includes(id)))) {
    throw await conflict(connection, locked, viewer, "stale", "The character has changed.", "play");
  }
  let play = unprepared.length ? { ...reconciled, preparedSpellIds: reconciled.preparedSpellIds.filter(id => !unprepared.includes(id)) } : reconciled;
  if (confirmed.levelPreparation) {
    const candidate = projectPcSheet({
      build, play, entity, context: locked.context, inventory: carried, currentHp: locked.currentHp,
      revisions: { build: locked.row.buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision },
    });
    const planned = planLevelPreparation(stored, candidate, confirmed.levelPreparation);
    if ("issue" in planned || await repeatedPreparation(connection, candidate, planned.play)) {
      const message = "issue" in planned ? planned.issue : "Choose only one printing of each prepared spell.";
      throw new ValidationError("Check your spell choices.", [{ path: "levelPreparation.spellIds", message }]);
    }
    play = planned.play;
  }
  const calculated = play === reconciled ? settled : calculatePcSheet(entity, build, play, carried);
  const data = dnd5eEntityToWriteDb({ ...patch, ...pcStatBlockFields(build, calculated, entity.abilityScores) });
  const currentHp = confirmed.effect?.currentHp === undefined ? savedCurrentHp(locked, patch.hp, raised)
    : Math.min(entity.hp, confirmed.effect.currentHp);
  const currentDb = dnd5eEntityToWriteDb({ ...currentDomain, ...acquireEntity(currentDomain), printedDetails: currentDomain.printedDetails ?? null }) as Record<string, unknown>;
  // Both writers skip an undefined field (a name the save left out), so it changes nothing; any defined one counts.
  const entityUnchanged = Object.entries(data).every(([key, value]) => value === undefined || isDeepStrictEqual(value, currentDb[key]));
  if (
    locked.row.build !== null
    && entityUnchanged
    && play === lockedPlay
    && currentHp === locked.currentHp
    && sameJson(build, locked.row.build)
  ) {
    const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
    return {
      sheet: await project(connection, viewer, locked.entity, locked.row, locked.currentHp, inventory, locked.context),
      changed: false,
    };
  }

  await updateCoreEntity(connection, entityId, data);
  await dnd5eModel.updateEntity(connection, entityId, data);
  // A new maximum HP is a vitals change: stored current HP is lowered to it (null stays full),
  // and the play and carry revisions advance with it.
  if (currentHp !== locked.currentHp) await storePcCurrentHp(connection, entityId, currentHp);

  const row: PcSheetRow = { ...locked.row, build, buildRevision: locked.row.buildRevision + 1 };
  await storePcBuild(connection, entityId, build, row.buildRevision);
  if (play !== lockedPlay || maxHpChanged || currentHp !== locked.currentHp) {
    const carried = maxHpChanged || currentHp !== locked.currentHp || carriedChanged(lockedPlay, play);
    if (row.playRevision >= PC_LIMITS.revision || (carried && row.carryRevision >= PC_LIMITS.revision)) {
      throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "play");
    }
    row.play = play;
    row.playRevision += 1;
    row.carryRevision += Number(carried);
    await storePcPlay(connection, entityId, play !== lockedPlay ? play : null, { play: row.playRevision, carry: row.carryRevision });
  }

  const saved = await dnd5eModel.readEntity(connection, entityId);
  const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
  return {
    sheet: await project(connection, viewer, saved ?? locked.entity, row, currentHp, inventory, locked.context),
    changed: true,
  };
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/**
 * A custom (unlinked) row first attuned gets the server-owned identity its copies share: the ID of
 * the row it is attuned from. On a stack the marker belongs to the split copy only.
 */
function withCustomAttunement(items: DnD5eIdentifiedInventoryItem[], command: PcSheetCommand) {
  if (command.kind !== "attune") return { items, stack: undefined };
  const row = items.find(entry => entry.rowId === command.rowId);
  if (!row || row.itemId !== undefined || row.copy?.customAttunement || !row.requiresAttunement) {
    return { items, stack: undefined };
  }
  const marked = { ...row, copy: { ...row.copy, customAttunement: { identity: row.rowId } } };
  return { items: items.map(entry => entry === row ? marked : entry), stack: row.quantity > 1 ? row.rowId : undefined };
}

/** The planner's rows as stored rows: projected fields dropped, the stack's provisional marker removed. */
function storedRows(items: PcInventoryRow[], stack: string | undefined): DnD5eStoredInventoryItem[] {
  return items.map(({ name, quantity, notes, itemId, rowId, copy, category, rarity, requiresAttunement, chargeCapacity, equipped }) => {
    let state = copy;
    if (state && rowId === stack) {
      const rest = { ...state };
      delete rest.customAttunement;
      state = Object.keys(rest).length > 0 ? rest : undefined;
    }
    return {
      name, quantity, rowId,
      ...(notes !== undefined ? { notes } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
      ...(itemId === undefined && category !== undefined ? { category } : {}),
      ...(itemId === undefined && rarity !== undefined ? { rarity } : {}),
      ...(itemId === undefined && requiresAttunement ? { requiresAttunement: true } : {}),
      ...(itemId === undefined && chargeCapacity !== undefined ? { chargeCapacity } : {}),
      ...(equipped ? { equipped } : {}),
      ...(state ? { copy: state } : {}),
    };
  });
}

const carriedChanged = (before: PcSheetRow["play"], after: PcSheetRow["play"]): boolean => {
  const from = before ?? initialPcPlayState();
  const to = after ?? from;
  return from.tempHp !== to.tempHp || from.exhaustion !== to.exhaustion ||
    !sameJson(from.conditions, to.conditions);
};

/**
 * `refreshOrigin`: a build write, so it takes a build save's locks and writes the stat block through.
 * The option is read as the campaign's players see it, also for a GM: a hidden or deleted one is refused.
 */
async function refreshOrigin(
  user: SheetUser, campaignId: number, entityId: number, command: Extract<PcSheetCommand, { kind: "refreshOrigin" }>,
): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed, issues } = await withTransaction(dnd5ePool, async connection => {
    const locked = await lockSheet(connection, entityId, viewer, true);
    const { build, buildRevision } = locked.row;
    const entity = dnd5eEntityDbToDomain(locked.entity);
    const resolver = new BuildResolver(connection, viewer);
    const { kind, id } = parsePcOriginRef(command.originRef);
    const catalogId = build && command.expected.build === buildRevision ? pcOriginAt(build, command.originRef)?.catalogId : undefined;
    const option = catalogId === undefined ? null : await resolver.option(catalogId);
    const feature = kind === "feature" ? build?.features.find(entry => entry.id === id) : undefined;
    // A pick the class or subclass now grants outright stays once as the grant; its answer goes and is reported.
    const now = option && build ? pcPicksNowGranted(build, command.originRef, option) : [];
    const granted = now.map((pick): PcFieldIssue => ({ field: `choices.${pick.choiceKey}`, message: pick.message }));
    // A feature's answers, and a class's, subclass's, species' or background's, are fitted to the option as it is now
    // (02-R5). The picks it now grants are settled above (05), not judged here.
    const held = build ? pcOriginAt(build, command.originRef) : undefined;
    const stored = feature?.choices ?? (isPcBuildOriginRef(command.originRef) ? held?.choices : undefined);
    const judged = stored?.map(choice => ({ ...choice, selections: choice.selections.filter(selection => !now.some(pick => pick.selection === selection)) }))
      .filter((choice, index) => choice.selections.length > 0 || stored[index].selections.length === 0);
    const entry = kind === "class" || kind === "subclass" ? build?.classes.find(candidate => candidate.id === id) : undefined;
    const fitted = option && judged ? await resolver.fitChoices(option, judged, entry) : undefined;
    if (fitted && option && build && feature) fitted.choices = await resolver.withFollowedAbility(option, build, feature.id, fitted.choices);
    const dropped = fitted?.dropped ?? [];
    const outcome = applyPcSheetCommand(projectPcSheet({
      ranger: build && kind === "class" ? await rangerGrants(connection, build, locked.row.play?.drake) : undefined,
      entity, build, play: locked.row.play, currentHp: locked.currentHp,
      revisions: { build: buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision }, context: locked.context,
    }), command, option ? { refresh: { option, choices: fitted?.choices, heldFeats: build ? await resolver.heldFeats(option, build) : undefined } } : {});
    if (!outcome.ok) throw await rejected(connection, locked, viewer, outcome.issue);

    // The training the dropped answers gave goes, unless another owner claims it (02-R5).
    const original = acquireEntity(entity);
    let state = { build: outcome.change.build!, entity: original };
    if (build && option && held && dropped.length > 0) {
      state.build = await resolver.releasedByRefresh(build, state.build, held, dropped, option);
      state = pcReleaseAbilityAnswers(state, command.originRef, held, option, dropped);
    }
    resolver.useStored(build);
    // A fixed grant the option no longer has goes with what it gave, even when no answer was dropped (15-R4).
    if (build && option) state = { ...state, build: await resolver.releasedObsoleteGrants(build, state.build, command.originRef, option) };
    // What the earlier revision left open is settled now: a value typed before the option gave it stays the character's own.
    if (build && option) state = await resolver.settleUpdated(build, state, command.originRef, option, dropped);
    if (build && option) state = resolver.refreshTraits(build, state, command.originRef, option);
    // A package's pick the refresh no longer names, as the catalog holds it now, goes by the removal rules, with the
    // points and training it gave; a hidden pick, an edited copy and an independent copy stay (14b-R1, R12).
    if (build && held && option && (isPcBuildOriginRef(command.originRef) || kind === "feature")) {
      const displaced = await resolver.withoutDisplaced(state, command.originRef, option);
      if (displaced !== state) state = { ...displaced, build: await resolver.released(build, displaced.build) };
    }
    // A class feature's answer the refresh dropped takes the feature held for it.
    if (build && kind === "feature") {
      const settled = await resolver.withoutLostFeaturePicks(build, state);
      if (settled !== state) state = { ...settled, build: await resolver.released(build, settled.build) };
    }
    const adds = !!command.keys?.length || !!command.acquire?.length;
    const picks = new FreePickTracker(build);
    if (adds) {
      if (kind === "pool" || kind === "spellSource") throw new ValidationError("Invalid command.", [{ path: "keys", message: "Add lines through the option itself." }]);
      if (command.keys?.length) {
        state = await resolver.acquire(state, {
          optionId: option!.id, keys: command.keys,
          ...(kind === "class" || kind === "subclass" ? { classId: id as PcClassId } : {}),
          ...(kind === "feature" ? { featureId: id as PcFeatureId } : {}),
        }, "");
        picks.see(state.build);
      }
      // What the added features grant themselves comes by the requests a save sends for it, and only for them: a feature
      // held before gets nothing here.
      const before = new Set<string>(build?.features.map(entry => `feature:${entry.id}`));
      for (const [index, request] of (command.acquire ?? []).entries()) {
        const target = await resolver.require(request.optionId, `acquire.${index}.optionId`);
        const owner = pcAcquireOwner(target, { ...request, build: state.build });
        if (owner !== command.originRef && (!owner?.startsWith("feature:") || before.has(owner))) {
          throw new ValidationError("Invalid command.", [{ path: `acquire.${index}.optionId`, message: "This update does not add this feature." }]);
        }
        state = await resolver.acquire(state, request, `acquire.${index}`);
        picks.see(state.build);
      }
      // A feature the added lines granted records what the character held before it, as a save's does (C13d-R1).
      state = await resolver.settleOwners(state);
    }
    // Refreshing the species or a lineage reconciles what the lineage replaces with the catalog as it is now; another
    // refresh only when it changed the chain, as a dropped nested pick does (14b-R9). Its released training goes.
    const lineageRefresh = kind === "species" || (kind === "feature" && option?.kind === "lineage");
    const unreplaced = state;
    const replaced = await resolver.lineageReplacement(state, lineageRefresh ? undefined : build);
    if (replaced !== state) state = { ...replaced, build: build ? await resolver.released(build, replaced.build) : replaced.build };
    state = { ...state, build: await resolver.originTexts(state.build, build, { updated: kind === "species" || kind === "background" ? kind : undefined }) };
    // A refresh that took a grant hands its baseline rank to a surviving claimant, or drops it with the value (15-R9).
    state = { ...state, build: await resolver.carriedRanks(build, state.build) };
    state = { ...state, build: await resolver.slotFeats({ ...state, build: await resolver.soleGrants(state.build) }) };
    await picks.refuse(resolver, state.build, command.acquire);
    state = { ...state, build: await resolver.leftOutMarks(build, state.build, command.originRef) };
    state = { ...state, build: await resolver.turnedDownMarks(build, state, command.originRef) };
    const taken = replaced !== unreplaced ? pcLineageLosses(unreplaced, state) : undefined;
    // Adopting a single fixed spell into an exchangeable bucket replaces its 1:1 spell-use pool ID; carry any spent use across.
    // A shared pool splitting into per-spell counters has no 1:1 owner, so its replacements start full.
    let migratedPlay: PcSheet["play"] | undefined;
    if (build && locked.row.play) {
      const beforeSpells = build.spellSources.flatMap(source => source.spells);
      const afterSpells = state.build.spellSources.flatMap(source => source.spells);
      const fixedPrefix = `${PC_SPELL_POOL}fixed-`;
      const beforePools = new Map(beforeSpells.flatMap(spell =>
        spell.freeUsePoolId?.startsWith(fixedPrefix) ? [[spell.id, spell.freeUsePoolId] as const] : []));
      const beforeCounts = new Map<string, number>();
      for (const poolId of beforePools.values()) beforeCounts.set(poolId, (beforeCounts.get(poolId) ?? 0) + 1);
      const afterCounts = new Map<string, number>();
      for (const spell of afterSpells) {
        if (spell.freeUsePoolId?.startsWith(PC_SPELL_POOL)) afterCounts.set(spell.freeUsePoolId, (afterCounts.get(spell.freeUsePoolId) ?? 0) + 1);
      }
      let spent: PcSheet["play"]["spent"] | undefined;
      for (const spell of afterSpells) {
        const was = beforePools.get(spell.id);
        const now = spell.freeUsePoolId;
        if (!was || !now || was === now || !now.startsWith(PC_SPELL_POOL)) continue;
        if (beforeCounts.get(was) !== 1 || afterCounts.get(now) !== 1) continue;
        const used = locked.row.play.spent[was];
        if (used && !locked.row.play.spent[now]) {
          spent ??= { ...locked.row.play.spent };
          spent[now] = used;
        }
      }
      if (spent) migratedPlay = { ...locked.row.play, spent };
    }
    const saved = await storeBuild(connection, entityId, viewer, locked, state.build, adds || state.entity !== original ? state.entity : {},
      { constitution: original.abilityScores.con, ...(migratedPlay ? { effect: { play: migratedPlay } } : {}) });
    const issues = [...fitted?.issues ?? [], ...granted, ...taken?.issues ?? []];
    // A withdrawn suggestion or a raised gate can remove a spell without dropping a
    // choice. Report the held copy once, alongside the answers already reported above.
    const kept = new Set(saved.sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
    const previous = new Map(build?.spellSources.flatMap(source => source.spells.map(spell => [spell.id, spell] as const)));
    for (const mark of pcSpellMarks(held)) {
      const spell = previous.get(mark.id);
      if (!spell || kept.has(mark.id) || taken?.spellIds.has(mark.id)) continue;
      if (option?.metadata.psionicSorcery && pcPsionicKeptSpell(saved.sheet.calculated.spells, spell)) continue;
      if (mark.choice && dropped.some(answer => pcSpellKey(answer.key) === mark.choice
        && answer.selections.some(pick => pick.spellId === spell.spellId))) continue;
      issues.push({ field: "spellSources.spells", message: spell.name });
    }
    return { ...saved, issues };
  }, "READ COMMITTED");
  if (changed) notifyPcSheetChanged(entityId);
  return issues?.length ? { ...sheet, refreshIssues: issues } : sheet;
}

/**
 * `settleMaxHp`: applies the HP bonus left owed while bound, or by an item changed in the Compendium (design §3, D3). A build write under a build
 * save's locks: the shared planner checks authority, capability and both revisions; `storeBuild` applies the ledger to the
 * locked stored build, advancing the build revision and, when the maximum moves, the play and carry revisions.
 */
async function settleMaxHp(
  user: SheetUser, campaignId: number, entityId: number, command: Extract<PcSheetCommand, { kind: "settleMaxHp" }>,
): Promise<PcSheet> {
  const viewer = await viewerFor(user, campaignId);
  const { sheet, changed } = await withTransaction(dnd5ePool, async connection => {
    const locked = await lockSheet(connection, entityId, viewer, true);
    const outcome = applyPcSheetCommand(projectPcSheet({
      entity: dnd5eEntityDbToDomain(locked.entity), build: locked.row.build, play: locked.row.play, currentHp: locked.currentHp,
      inventory: await attachItemRules(connection, locked.inventory.items, inventoryViewer(viewer)),
      revisions: { build: locked.row.buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision }, context: locked.context,
    }), command);
    if (!outcome.ok) throw await rejected(connection, locked, viewer, outcome.issue);
    if (!locked.row.build || outcome.change.build === undefined) {
      const inventory = await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
      return { sheet: await project(connection, viewer, locked.entity, locked.row, locked.currentHp, inventory, locked.context), changed: false };
    }
    return storeBuild(connection, entityId, viewer, locked, locked.row.build, {});
  }, "READ COMMITTED");
  if (changed) notifyPcSheetChanged(entityId);
  return sheet;
}

/**
 * One validated command over the locked character, sheet and gear, using the shared planner with
 * trusted per-row item rules (whatever the viewer may see of a link). Gear is stored first, so a
 * rejection at any point leaves every row, counter and revision as it was.
 *
 * Runs on the caller's transaction, which must be READ COMMITTED, and signals nothing. `command` can be chosen from the
 * locked sheet; null changes nothing. The encounter queue calls this after `PcEncounterAuthority.open`, which has locked
 * every character of the board in order.
 */
export async function commandOnLockedSheet(
  connection: PoolConnection, viewer: PcSheetViewer, entityId: number,
  command: PcSheetCommand | ((sheet: PcSheet, catalog?: PcCastingLookup) => PcSheetCommand | null | Promise<PcSheetCommand | null>),
  live?: { row: PcSheetRow; druidLive?: true; artificerLive?: true; wizardLive?: PcCommandOptions["wizardLive"]; markLive?: true },
) {
  const bookWrite = typeof command !== "function" && command.kind === "wizardBook";
  const stoneWrite = typeof command !== "function" && writesStone(command);
  const training = typeof command !== "function" && command.kind === "warcraft" && trainsWithFaction(command.action);
  const editsBuild = typeof command !== "function" && command.kind === "artificer" && (command.action.type === "swapCantrip" || command.action.type === "prepare");
  // A change of land also writes the subclass grants and possibly a defense to the stat block.
  const locked = await lockSheet(connection, entityId, viewer, bookWrite || stoneWrite || training || editsBuild || (typeof command !== "function" && !!landAtRest(command)));
  // The encounter may have just recovered a binding and its clocks. Keep the usual lock
  // and scope checks, but plan against that same row. Its owner persists Play once.
  if (live) locked.row = live.row;
  const asOf = Date.now();
  const { items, stack } = typeof command === "function"
    ? { items: locked.inventory.items, stack: undefined } : withCustomAttunement(locked.inventory.items, command);
  const { build } = locked.row;
  const printed = build && await rangerPrintings(connection, build);
  const rulesByItem = await readPcItemRules(connection, items.flatMap(row => row.itemId === undefined ? [] : [row.itemId]));
  // The charges a linked item has are its record's: a copy that was never used counts from there, as on the sheet a viewer reads.
  const carried = (await attachItemRules(connection, items, inventoryViewer(viewer))).map(row => {
    const { chargeCapacity, chargeRoll } = row.itemId === undefined ? {} : rulesByItem.get(row.itemId) ?? {};
    return { ...row, ...(chargeCapacity !== undefined && { chargeCapacity }), ...(chargeRoll !== undefined && { chargeRoll }) };
  });
  const input = projectPcSheet({
    ranger: build && printed ? pcRangerGrants(build, printed, locked.row.play?.drake) : undefined,
    entity: dnd5eEntityDbToDomain(locked.entity), build: locked.row.build, play: locked.row.play, currentHp: locked.currentHp,
    inventory: await withWizardPages(connection, locked.context.campaignId, carried),
    revisions: { build: locked.row.buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision },
    context: locked.context, asOf,
  });
  if (build && printed) feySpellOwners(build, input.calculated.spells, printed);
  // A named reaction can need the same lookup twice, to admit the reaction and to settle the spell.
  let catalog = typeof command === "function" && untimedSpells(input).length ? await readCastingCatalog(connection, viewer) : undefined;
  const chosen = typeof command === "function" ? await command(input, catalog) : command;
  let { entity, row, currentHp } = locked;
  let inventory: DnD5eIdentifiedInventory | undefined;
  if (!chosen) return { locked, input, entity, row, currentHp, inventory, changed: false };
  const { authority } = input.context;
  if (chosen.kind === "cast") {
    if (chosen.options && !input.featureCatalog) input.featureCatalog = await readCastCatalog(connection, viewer, chosen.options);
    // Known by its import. The planner needs it for a copy whose printing this viewer cannot read.
    const marks = await huntersMarks(connection, build);
    if (marks) input.huntersMarks = marks;
    if (marks && markCopy(marks, chosen)) input.winterWalker = await readWinterWalker(connection, build, marks);
    if (!chosen.noQuarry && !live?.markLive && authority.kind !== "persistent" && markCopy(marks, chosen)) {
      throw await conflict(connection, locked, viewer, "liveAuthority", authority.kind === "live"
        ? "Choose the quarry on My Sheet in the encounter, or say there that it is not on the board."
        : "Say first that the quarry is not on the board.");
    }
  }

  const itemRules = new Map(items.flatMap(row => {
    const rules = row.itemId === undefined ? undefined : rulesByItem.get(row.itemId);
    return rules ? [[row.rowId, rules] as const] : [];
  }));
  const splitRowId = newInventoryRowId();
  const wizardPick = bookWrite && chosen.kind === "wizardBook" ? await readWizardPick(connection, input, chosen) : undefined;
  const wizardBeast = chosen.kind === "cast" && chosen.wizard?.shape
    ? await readWizardBeast(connection, locked.context.campaignId, input.build, input.play, chosen.wizard.shape.beastId) : undefined;
  const startingGear = chosen.kind === "startingGear" ? await resolveStartingGear(connection, input, chosen.choices) : undefined;
  const artificer = chosen.kind === "artificer" ? await resolveArtificerAction(connection, input, chosen.action) : undefined;
  const cauldron = await resolveCauldron(connection, input, chosen);
  const druidBeasts = chosen.kind === "druid" ? await readDruidBeasts(connection, viewer.campaignId, input.build, chosen.action,
    wornGuardian(input.inventory.items, input.play.druid)?.rules?.feralGuardian) : undefined;
  // A right to bond was read from the original build, so only its holder reaches the campaign's creatures.
  const companionBeasts = chosen.kind === "primalBeast" && chosen.action.type === "bond" && bondedCompanion(input)
    ? await readCompanionBeast(connection, viewer.campaignId, chosen.action.beastId) : undefined;
  if (chosen.kind === "cast") input.druidCalls = await readDruidCalls(connection, viewer.campaignId, input.build, chosen.spellId);
  if (chosen.kind === "castItem" || chosen.kind === "wizard" && ["useScroll", "useScrivener"].includes(chosen.action.kind)
    || chosen.kind === "wizardVolume" && chosen.action.kind === "tome"
    || walkerSpell(chosen)
    || (chosen.kind === "cast"
    && input.calculated.spells.some(spell => spell.sourceId === chosen.sourceId && spell.id === chosen.spellId && !spell.details?.castingTime))) {
    catalog ??= await readCastingCatalog(connection, viewer);
  }
  let castSpell: Spell | null | undefined;
  if (chosen.kind === "cast" && chosen.options?.length) {
    const entry = input.calculated.spells.find(spell => spell.sourceId === chosen.sourceId && spell.id === chosen.spellId);
    const found = entry?.spellId !== undefined ? await fetchSpellById(connection, entry.spellId, viewer) : null;
    castSpell = found ? spellDbToDomain(found.spell, found.tags, viewer) : null;
  }
  const rangerGrant = chosen.kind === "cast"
    ? input.calculated.spells.find(spell => spell.sourceId === chosen.sourceId && spell.id === chosen.spellId)?.rangerGrant : undefined;
  const outcome = applyPcSheetCommand(input, chosen, {
    rangerGrant, printingChanged: await printingChanged(connection, viewer.campaignId, input, chosen),
    wizardLive: live?.wizardLive, wizardPick, wizardBeast, druidLive: live?.druidLive, markLive: live?.markLive, artificerLive: live?.artificerLive,
    druidBeasts, companionBeasts, itemRules, startingGear, artificer, ...cauldron, newRowId: newInventoryRowId, splitRowId, asOf,
    rollDie: sides => randomInt(1, sides + 1),
    castRules: { catalog, ...(castSpell !== undefined && { spell: castSpell, ...(castSpell && { printed: castSpell }) }) },
  });
  if (!outcome.ok) throw await rejected(connection, locked, viewer, outcome.issue);
  // A mark ends on its board in one operation with the payment. Paid from anywhere else, it would run on.
  // So does the earlier of two such casts that last a minute without concentration.
  const brief = briefSpell(input, chosen);
  if ((outcome.takesConcentration || brief !== undefined) && chosen.kind === "cast" && typeof command !== "function" && !live && authority.kind !== "persistent") {
    const bound = await readLivePc(connection, entityId, locked.row);
    const effects = bound && normalizeEffects(rosterState(bound.snapshot));
    if (effects && brief !== undefined && earlierBrief(effects, bound.instance.instanceId, brief).length) {
      throw await conflict(connection, locked, viewer, "liveAuthority", authority.kind === "live"
        ? "This would end the same spell cast this way before. Cast it from My Sheet in the encounter."
        : "The same spell cast this way before has to end first. Ask the GM.");
    }
    if (effects && outcome.takesConcentration && holdsMark(effects, heldConcentration(effects, bound.instance.instanceId))) {
      throw await conflict(connection, locked, viewer, "liveAuthority", authority.kind === "live"
        ? "This would end Hunter's Mark. Cast it from My Sheet in the encounter."
        : "Another concentration has to end first. Ask the GM.");
    }
  }

  const { change } = outcome;
  if (change.play && await repeatedPreparation(connection, input, change.play)) {
    throw await conflict(connection, locked, viewer, "eligibility", "Prepare only one printing of a spell on this class list.", "play");
  }
  if ((stoneWrite && change.stone) || (training && change.build)) {
    const update = change.stone ? await resolveStone(new BuildResolver(connection, viewer), input, change.stone)
      : { build: change.build!, entity: {} };
    if (!update) throw await conflict(connection, locked, viewer, "eligibility", "The stone’s choices are unavailable.", "build");
    const { changed } = await storeBuild(connection, entityId, viewer, locked, update.build, update.entity, { effect: change });
    const saved = await lockSheet(connection, entityId, viewer, true);
    const inventory = await projectInventory(connection, saved.inventory.items, saved.inventory.revision, inventoryViewer(viewer));
    return { locked, input, entity: saved.entity, row: saved.row, currentHp: saved.currentHp, inventory, changed };
  }
  // Rest exchanges keep the class list and its level records together. They have no stat-block fields or grant payments.
  // A rest may also move the Dedicated Weapon mark. It changes no permanent stat block values.
  if ((editsBuild || bookWrite || chosen.kind === "rest") && change.build) {
    const issues = validatePcBuild(change.build);
    if (bookWrite && issues.length) throw new ValidationError("Invalid spellbook.", issues.map(({ field, message }) => ({ path: field, message })));
    row = { ...row, build: change.build, buildRevision: outcome.revisions.build };
    await storePcBuild(connection, entityId, change.build, row.buildRevision);
  }
  if (change.items) {
    const rows = storedRows(change.items, stack);
    if (chosen.kind === "artificer" || chosen.kind === "startingGear" || chosen.kind === "cauldron") {
      // Only the inventory writer assigns permanent identities to new rows.
      const held = new Set(locked.inventory.items.map(row => row.rowId));
      for (const row of rows) if (row.rowId && !held.has(row.rowId)) delete row.rowId;
    }
    const splits = "rowId" in chosen && rows.some(row => row.rowId === splitRowId)
      ? [{ sourceRowId: chosen.rowId, rowId: splitRowId }] : [];
    const saved = await storeLockedInventory(connection, locked.inventory, rows, inventoryViewer(viewer), { splits });
    if (saved.status === "full") throw await conflict(connection, locked, viewer, "stock", "The inventory has no space for this change.", "inventory");
    if (saved.status === "invalidLink") throw await conflict(connection, locked, viewer, "eligibility", "A linked item is unavailable.", "inventory");
    inventory = saved.inventory;
    // Attuning or unattuning can change the stat block, and Constitution from an item the maximum HP with its revisions.
    entity = await dnd5eModel.readEntity(connection, entityId) ?? entity;
    ({ row, currentHp } = saved.settled ?? { row, currentHp });
  }

  if (change.play !== undefined || change.currentHp !== undefined) {
    const carried = change.currentHp !== undefined || carriedChanged(locked.row.play, change.play ?? null);
    if (carried && row.carryRevision >= PC_LIMITS.revision) {
      throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "play");
    }
    row = {
      ...row,
      play: change.play ?? row.play,
      // One write moves each counter once, also when the inventory write settled the maximum HP.
      playRevision: outcome.revisions.play,
      carryRevision: Math.max(row.carryRevision, locked.row.carryRevision + Number(carried)),
    };
    if (!live) await storePcPlay(connection, entityId, change.play ?? null, {
      play: row.playRevision, carry: row.carryRevision,
    });
    if (change.currentHp !== undefined) {
      // Planned against the maximum before the inventory write: full is full of the one it leaves.
      currentHp = change.currentHp === locked.entity.hp ? entity.hp : Math.min(change.currentHp, entity.hp);
      await storePcCurrentHp(connection, entityId, currentHp);
    }
  }
  const changed = change.stone !== undefined || change.build !== undefined || change.items !== undefined || change.play !== undefined || change.currentHp !== undefined;
  return { locked, input, entity, row, currentHp, inventory, changed, castLevel: outcome.cast?.castLevel, castOptions: outcome.cast?.options, takesConcentration: outcome.takesConcentration, concentrates: outcome.concentrates, spends: outcome.spends, turnSlot: outcome.turnSlot, wizardBoard: change.wizardBoard, druidVitals: change.druidVitals, winterTempHp: change.winterTempHp, artificerVitals: change.artificerVitals };
}

/** Read the option revisions visible to this caster, both when binding the form and when paying directly. */
export async function readCastCatalog(db: PoolConnection, viewer: PcSheetViewer, picks: { option: { id: number } }[]): Promise<PcSheet["featureCatalog"]> {
  const { rows } = await readPcCatalogLinks(db, [...new Set(picks.map(row => row.option.id))], viewer);
  return Object.fromEntries(rows.map(({ id, revision, uses, imported, kind }) => [id, { revision, uses: uses ?? undefined, kind, origin: imported ? "imported" : "homebrew" }]));
}

async function runPcSheetCommand(user: SheetUser, campaignId: number, entityId: number, command: PcSheetCommand): Promise<PcSheet> {
  if (command.kind === "refreshOrigin") return refreshOrigin(user, campaignId, entityId, command);
  if (command.kind === "settleMaxHp") return settleMaxHp(user, campaignId, entityId, command);
  const viewer = await viewerFor(user, campaignId);
  const result = await withTransaction(dnd5ePool, async connection => {
    if (command.kind === "paladin" && isPaladinChoice(command.action)) {
      const locked = await lockSheet(connection, entityId, viewer, true);
      const { build, play } = await paladinChoiceOnLockedSheet(connection, viewer, locked, command.action, command.expected);
      return storeBuild(connection, entityId, viewer, locked, build, {}, { effect: { play } });
    }
    const { locked, entity, row, currentHp, inventory, changed } = await commandOnLockedSheet(connection, viewer, entityId, command);
    const land = landAtRest(command);
    if (land && row.build) {
      const next = await acquireDruidLand(new BuildResolver(connection, viewer), row.build, acquireEntity(dnd5eEntityDbToDomain(entity)), land);
      if (next) {
        if (row.buildRevision >= PC_LIMITS.revision) throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "build");
        // In the same transaction use the rested play state and any newly recharged inventory, with private links intact.
        const rested = inventory ? await lockSheet(connection, entityId, viewer, true) : { ...locked, entity, row, currentHp };
        return storeBuild(connection, entityId, viewer, rested, next.build, next.entity);
      }
    }
    const shown = inventory ?? await projectInventory(connection, locked.inventory.items, locked.inventory.revision, inventoryViewer(viewer));
    const sheet = await project(connection, viewer, entity, row, currentHp, shown, locked.context);
    return { sheet, changed };
  }, "READ COMMITTED");
  if (result.changed) notifyPcSheetChanged(entityId);
  return result.sheet;
}

// ─── Party levels ─────────────────────────────────────────────────────────────

/**
 * The campaign's party PCs with their levels, in name order. One read view for the sheet rows. A
 * party character outside the campaign's Compendium scope is left out: a GM's sheet write (lockSheet)
 * refuses it, so it is neither offered nor grantable.
 */
async function readPartyLevels(campaignId: number): Promise<PcPartyLevels> {
  const members = await campaignModel.getParty(campaignId);
  return withReadSnapshot(dnd5ePool, async connection => {
    const party: PcPartyLevels["party"] = [];
    for (const member of members) {
      const summary = await dnd5eModel.getEntitySummaryById({ isGm: true, campaignId }, member.entity_id, connection);
      if (summary?.role !== "pc") continue;
      const row = await readPcSheetRow(connection, member.entity_id);
      const entity = row.build ? null : await dnd5eModel.readEntity(connection, member.entity_id);
      const build = row.build ?? (entity ? initialPcBuild(dnd5eEntityDbToDomain(entity)) : null);
      if (!build) continue;
      party.push({
        entityId: member.entity_id,
        name: member.name,
        players: partyPlayers(member.controllers),
        level: pcTotalLevel(build),
        availableLevel: pcAvailableLevel(build, row.play ?? initialPcPlayState()),
        advancement: build.advancement,
      });
    }
    return { party };
  });
}

function partyPlayers(controllers: unknown): string[] {
  const parsed: unknown = typeof controllers === "string" ? JSON.parse(controllers) : controllers;
  if (!Array.isArray(parsed)) return [];
  return parsed
    .flatMap((entry: { username?: unknown; member?: unknown }) => entry.member === true && typeof entry.username === "string" ? [entry.username] : [])
    .sort((a, b) => a.localeCompare(b));
}

async function getPartyLevels(user: SheetUser, campaignId: number): Promise<PcPartyLevels> {
  await viewerFor(user, campaignId);
  return readPartyLevels(campaignId);
}

/**
 * Raise each named character's granted level to `toLevel` when that is higher: one transaction per
 * character, a signal after each commit that changed something. Every entity is checked against the
 * party as GET lists it (party PCs in the campaign's scope) before anything is written, so a refused
 * character never leaves the grant half done. Sending the same grant again changes nothing.
 */
async function grantPartyLevels(user: SheetUser, campaignId: number, grant: PcPartyLevelGrant): Promise<PcPartyLevels> {
  const viewer = await viewerFor(user, campaignId);
  const party = new Set((await readPartyLevels(campaignId)).party.map(row => row.entityId));
  const outside = grant.grants.findIndex(entry => !party.has(entry.entityId));
  if (outside >= 0) {
    throw new ValidationError("Invalid party level grant.", [{ path: `grants.${outside}.entityId`, message: "Not a character in this party." }]);
  }
  for (const { entityId, toLevel } of grant.grants) {
    const changed = await withTransaction(dnd5ePool, async connection => {
      const locked = await lockSheet(connection, entityId, viewer, false);
      const play = locked.row.play ?? initialPcPlayState();
      if (play.grantedLevel !== undefined && play.grantedLevel >= toLevel) return false;
      if (locked.row.playRevision >= PC_LIMITS.revision) {
        throw await conflict(connection, locked, viewer, "resource", "The revision limit has been reached.", "play");
      }
      await storePcPlay(connection, entityId, { ...play, grantedLevel: toLevel }, { play: locked.row.playRevision + 1, carry: locked.row.carryRevision });
      return true;
    }, "READ COMMITTED");
    if (changed) notifyPcSheetChanged(entityId);
  }
  return readPartyLevels(campaignId);
}

export default {
  getPartyLevels,
  grantPartyLevels,
  getPcSheet,
  savePcBuild,
  runPcSheetCommand,
};
