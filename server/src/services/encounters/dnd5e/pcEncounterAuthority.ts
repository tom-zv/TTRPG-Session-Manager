import type { LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getSnapshot } from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { recoverPcInitiative } from "shared/domain/encounters/dnd5e/pcInitiativeRecovery.js";
import { beastChange, putBeast, vanishDrake, type BeastChange } from "./history/beastHistory.js";
import { liveCompanion, mayKeepCompanionTurn, rangerDiedOnBoard, withCompanionTurn, type CompanionTurn, type LiveCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { passDrakeTurn } from "shared/domain/encounters/dnd5e/pcDrakewarden.js";
import { pcRangerGrants } from "shared/domain/encounters/dnd5e/pcRanger.js";
import { companionTurn, paladinCosts } from "shared/domain/encounters/dnd5e/pcOwnerTurn.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { enterPaladinRound } from "shared/domain/encounters/dnd5e/pcPaladin/clock.js";
import { bloodReserve, carryPaladinHp, privatePaladinHp } from "shared/domain/encounters/dnd5e/pcPaladin/vampiric.js";
import { paladinBoardEffects, paladinBoundary } from "./paladinBoard.js";
import { paladinChange, restorePaladinState, type PaladinChange } from "./history/paladinHistory.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { hasPaladinCover, hasWizardArmor } from "shared/domain/encounters/dnd5e/pcBoardArmor.js";
import { bindWizard, carryWizardSaves, wizardBoardEffects, type WizardConsequence } from "./wizardBoard.js";
import { recoveryOffers } from "shared/domain/encounters/dnd5e/pcRecoveryOffers.js";
import { readRowsWithRules } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { saveCarriedHp } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import {
  readRangerPrintings, lockCoreEntity, lockPcSheetRow, lockTemplateRole, readBoundCharacterIds, readLiveBoardCandidates, readPcSheetRow, readTemplateVitals, storePcBinding, storePcBuildRevision, storePcPlay, type PcSheetRow,
} from "src/api/pcSheets/pcSheetModel.js";
import type { SqlExecutor } from "src/db.js";
import { reverseReactionCasts, type ReactionCast } from "src/api/pcSheets/pcReactionCast.js";
import { restoreArtificerReactions, type ArtificerReaction } from "src/api/pcSheets/artificerReaction.js";
import type { PaidReaction, PoolFact, PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { monkReactionChange, restoreMonkReaction, type MonkBoardChange } from "./history/monkHistory.js";
import { setSpentCount } from "shared/domain/encounters/dnd5e/pcPoolCounts.js";
import { classTurn, replacesTempHp } from "./classBoard.js";
import { monkBoardEffects } from "./monkBoard.js";
import { payMastery, type SurvivalPayment } from "./monkMastery.js";
import { enterMonkRound } from "shared/domain/encounters/dnd5e/pcMonk/state.js";
import type { PcCondition, PcPoolId, PcInventoryRow, PcPlayState, PcSheetAuthority } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { isStable, type DnD5eEntityDetails, type DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { openingPartyPcs } from "shared/domain/encounters/dnd5e/events/modules/global.js";
import type { DnD5eEncounterEvent, OpeningHp } from "shared/domain/encounters/dnd5e/events/types.js";
import type { OpeningHpReview, OpeningVitals } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { PcSheetChange } from "src/api/pcSheets/pcSheetChanges.js";
import type { ActionRun, PcAuthorityFact } from "./history/actionRecord.js";
import { artificerBoardEffects, artificerFieldChange, releaseArtificerField, restoreArtificerFields, type ArtificerFieldChange } from "./history/artificerField.js";
import { hasPcConditionExpired, initialPcPlayState, PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { restoreWizardState, wizardChange, type WizardChange } from "./history/wizardHistory.js";
import { sameJson } from "shared/domain/sameJson.js";
import { isSpent } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { druidChange, restoreDruidState, type DruidChange } from "./history/druidHistory.js";
import { bindGuardian, bindSymbiosis, druidBoardArmor, druidBoardEffects } from "./druidBoard.js";
import { enterDruidRound } from "shared/domain/encounters/dnd5e/pcDruid/timing.js";
import { pcDruid } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";

/** What only the turn it happened on can use. */
function withoutOffer(turn: CompanionTurn | undefined) {
  const next = { ...turn };
  delete next.markedHit;
  delete next.spell;
  return next;
}

interface LivePc {
  campaignId: number;
  encounterName: string;
  snapshot: DnD5eEncounterState;
  instance: DnD5eEntityState;
}

function firstCopy(state: DnD5eEncounterState, entityId: number) {
  return state.entityStates.reduce<DnD5eEntityState | undefined>((first, entity) =>
    entity.templateId === entityId && !entity.inReserve && (!first || entity.instanceId < first.instanceId) ? entity : first, undefined);
}

/**
 * The current encounter table and the snapshot decide authority. Legacy recovery searches current
 * boards in selection order, including snapshots which predate the membership index.
 * Writers call this after locking the entity, using READ COMMITTED. GET uses its consistent view.
 */
export async function readLivePc(
  db: SqlExecutor, entityId: number, row: Pick<PcSheetRow, "binding" | "authorityInitializedAt">, current?: DnD5eEncounterState,
): Promise<LivePc | null> {
  if (!row.binding && row.authorityInitializedAt) return null;
  const boards = await readLiveBoardCandidates(db, entityId, row.binding?.encounterId ?? null);
  for (const board of boards) {
    const id = Number(board.encounter_id);
    const snapshot = current?.id === id ? current : await getSnapshot(id, db);
    if (!snapshot || snapshot.phase !== "running" || (!row.binding && snapshot.secondaryPcIds?.includes(entityId))) continue;
    const instance = row.binding
      ? snapshot.entityStates.find(entity => entity.instanceId === row.binding?.instanceId && entity.templateId === entityId)
      : firstCopy(snapshot, entityId);
    if (instance) return { campaignId: Number(board.campaign_id), encounterName: String(board.name), snapshot, instance };
  }
  return null;
}

function lastingConditions(instance: DnD5eEntityState, now = Date.now()): PcCondition[] {
  return (instance.conditions ?? []).flatMap(condition =>
    condition.duration === null && condition.carry && !hasPcConditionExpired(condition.carry, now) ? [condition.carry] : []);
}

function combatProjection(snapshot: Pick<DnD5eEncounterState, "spends">, instance: DnD5eEntityState) {
  const { conditions, deathSaveSuccesses, deathSaveFailures, isConcentrating } = instance;
  return { conditions, deathSaveSuccesses, deathSaveFailures, ...(isStable(instance) && { stable: true as const }), reactionSpent: isSpent(snapshot, instance, "reaction"), isConcentrating };
}

function boardArmor(row: PcSheetRow) {
  const wizard = row.play?.wizards?.flatMap(state => state.singing || state.form ? [[state.classId, state.singing, state.form?.at]] : []);
  return [druidBoardArmor(row), hasPaladinCover(row.build, row.play), wizard?.length ? wizard : undefined, hasWizardArmor(row.build, row.play, false)];
}

function boundTurn(snapshot: DnD5eEncounterState, instanceId: number) {
  return currentSlot(rosterState(snapshot))?.memberIds.includes(instanceId) ?? false;
}

/** Read the actual recipient's board HP and conditions, even when the same template has several copies. */
export function livePcAuthority(
  snapshot: Pick<DnD5eEncounterState, "id" | "version" | "spends">, instance: DnD5eEntityState, play: PcPlayState | null,
): Extract<PcSheetAuthority, { kind: "live" }> {
  return {
    kind: "live", encounterId: snapshot.id, instanceId: instance.instanceId, operationVersion: snapshot.version,
    vitals: {
      currentHp: instance.currentHp, maxHp: instance.maxHp, tempHp: instance.tempHp ?? 0,
      conditions: lastingConditions(instance), exhaustion: instance.exhaustion ?? play?.exhaustion ?? 0,
    },
    combat: {
      ...combatProjection(snapshot, instance),
      conditions: instance.conditions?.filter(condition => condition.carry === undefined) ?? null,
    },
  };
}

export async function projectPcAuthority({ connection, entityId, viewer, row }: {
  connection: SqlExecutor;
  entityId: number;
  viewer: { campaignId: number; isGm: boolean };
  row: PcSheetRow;
}): Promise<{ authority: PcSheetAuthority; liveActions: boolean }> {
  const live = await readLivePc(connection, entityId, row);
  if (!live) return { authority: { kind: "persistent" }, liveActions: false };
  const { instance, snapshot } = live;
  if (live.campaignId !== viewer.campaignId || ((instance.hidden || instance.inReserve) && !viewer.isGm)) {
    return { authority: { kind: "other-scope" }, liveActions: false };
  }
  const authority = livePcAuthority(snapshot, instance, row.play);
  if (mayKeepCompanionTurn(row.build, row.play) || row.build && paladinOf(row.build)) authority.combat.ownTurn = boundTurn(snapshot, instance.instanceId);
  return {
    authority: {
      ...authority,
      currentRound: snapshot.currentRound,
      encounterName: live.encounterName,
      ...(row.build && pcDruid(row.build) && { druidTurn: boundTurn(snapshot, instance.instanceId) }),
    },
    liveActions: !instance.inReserve && (viewer.isGm || !instance.inGrave),
  };
}

type CampaignSelection = Awaited<ReturnType<typeof readCampaignAndCurrentEncounter>>;

/** The running copy that holds each PC just before Start, by entity. */
type PcSources = ReadonlyMap<number, PcSheetRow["binding"]>;

interface LockedPc {
  entityId: number;
  original: PcSheetRow;
  row: PcSheetRow;
  live: LivePc | null;
  maxHp: number;
  currentHp: number | null;
  carriedHpChanged: boolean;
  maxHpChanged: boolean;
  playChanged: boolean;
  companion?: LiveCompanion;
  bindingChanged?: boolean;
  restoredStamps?: Map<PcPoolId, number | null>;
  scores: DnD5eEntityDetails["abilityScores"];
  items?: PcInventoryRow[];
}

/** For template deletion and removal from a campaign. The caller has locked the core entity. */
export async function lockTemplateAuthority(db: SqlExecutor, entityId: number): Promise<LivePc | null> {
  if (await lockTemplateRole(db, entityId) !== "pc") return null;
  return readLivePc(db, entityId, await lockPcSheetRow(db, entityId));
}

/** Writers lock each character. A preview reads the same rows on its snapshot with `lock` off. */
async function loadCharacters(db: SqlExecutor, ids: Iterable<number>, lock = true): Promise<Map<number, LockedPc>> {
  const pcs = new Map<number, LockedPc>();
  for (const entityId of [...new Set(ids)].sort((a, b) => a - b)) {
    if (lock && !await lockCoreEntity(db, entityId)) continue;
    const template = await readTemplateVitals(db, entityId, lock);
    if (template?.role !== "pc") continue;
    const row = await readPcSheetRow(db, entityId, lock);
    pcs.set(entityId, {
      entityId, original: row, row: { ...row }, live: await readLivePc(db, entityId, row),
      maxHp: Number(template.hp), currentHp: template.current_hp, scores: template.ability_scores,
      carriedHpChanged: false, maxHpChanged: false, playChanged: false,
    });
  }
  return pcs;
}

function advance(value: number): number {
  if (value >= PC_LIMITS.revision) throw new ConflictError("The character revision limit has been reached.");
  return value + 1;
}

/**
 * No default for `reset`: a caller says whether the board's vitals are discarded (Reset) or kept (bind, end of combat).
 * A binding whose board is gone has no copy to carry from, so the sheet keeps what it held before combat, as on Reset.
 */
interface BindingTransition {
  reset: boolean;
  /** The board's round, when binding to a live board. */
  round?: number;
}

function setBinding(pc: LockedPc, binding: PcSheetRow["binding"], options: BindingTransition) {
  const { reset, round } = options;
  if (!binding && pc.row.play) {
    const play = pc.row.play;
    const body = play.primalBeast ?? (reset ? play.beastOnReset : undefined);
    if (play.beastOnReset || play.drakeOnReset || play.drakeTurn || play.bondedBeast?.turn || body?.turn || body?.returnRound) {
      const next = { ...play };
      if (reset && play.drakeOnReset) next.drake ??= play.drakeOnReset;
      delete next.drakeOnReset;
      delete next.drakeTurn;
      if (next.bondedBeast) {
        next.bondedBeast = { ...next.bondedBeast };
        delete next.bondedBeast.turn;
      }
      delete next.beastOnReset;
      if (body) {
        next.primalBeast = { ...body };
        delete next.primalBeast.turn;
        delete next.primalBeast.returnRound;
      }
      pc.row.play = next;
      pc.playChanged = true;
    }
  }
  if (bindSymbiosis(pc.row, !!binding, reset)) pc.playChanged = true;
  if (bindGuardian(pc.row, !!binding, reset)) pc.playChanged = true;
  if (pc.row.play?.wizards?.length) {
    const play = bindWizard(pc.row.play, !!binding, reset);
    if (play.tempHp !== pc.row.play.tempHp) pc.row.carryRevision = advance(pc.row.carryRevision);
    if (play !== pc.row.play) {
      pc.row.play = play;
      pc.playChanged = true;
    }
  }
  if (pc.row.play?.druid) {
    const next = enterDruidRound(pc.row.play, round);
    if (next !== pc.row.play) {
      pc.row.play = next;
      pc.playChanged = true;
    }
  }
  if (pc.row.play?.paladin) {
    const play = enterPaladinRound(pc.row.play, round);
    if (play !== pc.row.play) {
      pc.row.play = play;
      pc.playChanged = true;
    }
  }
  pc.row.binding = binding;
  pc.bindingChanged = true;
  if (pc.row.play?.monk) {
    // No round on release: the next board starts its own count.
    const next = enterMonkRound(pc.row.play, round);
    if (next !== pc.row.play) {
      pc.row.play = next;
      pc.playChanged = true;
    }
  }
  if (!binding && pc.row.play) {
    const released = releaseArtificerField(pc.row.play, reset);
    if (released !== pc.row.play) {
      pc.row.play = released;
      pc.playChanged = true;
    }
  }
  if (!binding && pc.row.play?.offers?.length) {
    pc.row.play = { ...pc.row.play, offers: [] };
    pc.playChanged = true;
  }
  pc.row.authorityInitializedAt ??= new Date();
  // A change of authority is a play change. Actual live hits use the board version.
  pc.row.playRevision = advance(pc.row.playRevision);
}

function carry(pc: LockedPc, instance: DnD5eEntityState, now: number): void {
  const play = pc.row.play ?? initialPcPlayState();
  const carried = carryPaladinHp(play, instance);
  const next: PcPlayState = {
    ...carried.play, tempHp: instance.tempHp ?? 0, exhaustion: instance.exhaustion ?? play.exhaustion,
    conditions: lastingConditions(instance, now),
  };
  if (rangerDiedOnBoard(instance, now)) {
    delete next.primalBeast;
    delete next.drake;
  }
  const maxChanged = pc.maxHp !== carried.maxHp;
  const hpChanged = maxChanged || (pc.currentHp ?? pc.maxHp) !== carried.currentHp;
  const playChanged = !sameJson(play, next);
  if (!hpChanged && !playChanged) return;
  pc.row.carryRevision = advance(pc.row.carryRevision);
  if (hpChanged) {
    pc.currentHp = carried.currentHp;
    pc.maxHp = carried.maxHp;
    pc.carriedHpChanged = true;
  }
  if (playChanged) {
    pc.row.play = next;
    pc.playChanged = true;
  }
  if (maxChanged) {
    pc.maxHpChanged = true;
    pc.row.buildRevision = advance(pc.row.buildRevision);
  }
}

function storedHp({ currentHp, maxHp, row }: LockedPc) {
  return { currentHp: Math.min(maxHp, currentHp ?? maxHp), maxHp, tempHp: (row.play ?? initialPcPlayState()).tempHp };
}

function activeBloodHp({ currentHp, maxHp, row: { build, play } }: LockedPc) {
  if (!build || !play || bloodReserve(play) === undefined) return;
  const hp = privatePaladinHp(build, play, maxHp, currentHp);
  if (hp.maxHp > maxHp) return hp;
}

function openingHpOf(pc: LockedPc) {
  return { ...storedHp(pc), ...activeBloodHp(pc) };
}

export interface PcEncounterChanges {
  sheetChanges: PcSheetChange[];
  templateIds: number[];
}

/** What a reversal puts back beside the pool counts. Each class has its own named field. */
export interface RestorePoolExtras {
  beast?: BeastChange["after"];
  redo: boolean;
  artificer?: { reactions?: ArtificerReaction[]; fields?: ArtificerFieldChange[] };
  druid?: DruidChange["after"];
  wizard?: { casts?: ReactionCast[]; state?: Parameters<typeof restoreWizardState>[1] };
  /** The Monk state to leave. Null removes it. */
  monk?: PcPlayState["monk"] | null;
  paladin?: PcPlayState["paladin"] | null;
}

export class PcEncounterAuthority {
  readonly beastChanges: BeastChange[] = [];
  readonly paladinChanges: PaladinChange[] = [];
  readonly monkChanges: MonkBoardChange[] = [];
  private readonly now = Date.now();
  /** A command or correction already resolved all the affected classes for this member. */
  private readonly written = new Set<number>();
  readonly artificerFields: ArtificerFieldChange[] = [];
  readonly druidChanges: DruidChange[] = [];
  private readonly wizardEvents = new WeakMap<DnD5eEncounterEvent, { change: WizardChange; cause: DnD5eEncounterEvent }>();
  private readonly removedGrants = new WeakMap<DnD5eEncounterEvent, { change: DruidChange; cause: DnD5eEncounterEvent }>();
  private journalLength = 0;
  private readonly transitions: Omit<PcAuthorityFact, "bindingGeneration">[] = [];

  /** Whether the character's sheet is bound to exactly this combatant. Another copy has no part in its resources. */
  isBound(entityId: number, instanceId: number): boolean {
    const binding = this.pcs.get(entityId)?.row.binding;
    return binding?.encounterId === this.boardId && binding.instanceId === instanceId;
  }

  /** A legacy binding and the command that first materializes it share a single revision.
   * The user reviewed the revision at the start of the request. */
  commandRow({ templateId, instanceId }: DnD5eEntityState): PcSheetRow {
    const pc = this.pcs.get(templateId);
    if (!pc || !this.isBound(templateId, instanceId) || this.written.has(templateId)) throw new Error("Missing bound character");
    return { ...pc.row, playRevision: pc.original.playRevision };
  }

  /** The board pass skips a paid command. Journal every class affected by that command
   * from its one before/after pair. A named reaction already owns its pools and Monk decision.
   * When the board still has to resolve damage or a new temporary HP grant on this
   * character, continue the class passes from the paid sheet. */
  stageCommand(
    { templateId: entityId, instanceId }: DnD5eEntityState, before: PcSheetRow, after: PcSheetRow,
    use: { kind: "druid" | "wizard" | "mark" | "beast"; pools: PoolFact[] } | { kind: "reaction"; reaction: PaidReaction } | { kind: "field" },
    { boardConsequences = false } = {},
  ) {
    const pc = this.pcs.get(entityId);
    if (!pc || !this.isBound(entityId, instanceId)) throw new Error("Missing bound character");
    const beast = after.play && beastChange(entityId, instanceId, before, after.play, use.kind === "beast" ? use.pools : undefined, use.kind !== "beast");
    if (beast) this.beastChanges.push(beast);
    const sibling = use.kind === "beast" ? undefined : use.kind;
    const change = druidChange(entityId, instanceId, before, after, use.kind === "druid" ? use.pools : [], sibling);
    if (change) this.druidChanges.push(change);
    const wizard = after.play && wizardChange(entityId, instanceId, before, after.play, use.kind === "wizard" || use.kind === "mark" ? use.pools : [], sibling);
    if (wizard) this.wizardChanges.push(wizard);
    const paladin = after.play && paladinChange(entityId, instanceId, before, after.play, sibling);
    if (paladin) this.paladinChanges.push(paladin);
    const field = before.play && artificerFieldChange(entityId, instanceId, before.play, after.play ?? undefined,
      before.buildRevision, use.kind === "field");
    if (field) this.artificerFields.push(field);
    if (after.play?.monk && !(use.kind === "reaction" && use.reaction.monk) && !sameJson(before.play?.monk, after.play.monk)) {
      this.monkChanges.push({ entityId, instanceId, monk: monkReactionChange(before.buildRevision, before.play?.monk, after.play.monk) });
    }
    pc.row = { ...after, playRevision: Math.max(pc.row.playRevision, after.playRevision) };
    pc.playChanged ||= before.play !== after.play;
    if (!boardConsequences) this.written.add(entityId);
  }

  private changeBeast(pc: LockedPc, id: number, play: PcPlayState, pools?: PoolFact[]) {
    const change = beastChange(pc.entityId, id, pc.row, play, pools);
    if (!change) return;
    this.beastChanges.push(change);
    pc.row.play = play;
    if (pc.row.playRevision === pc.original.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
    pc.playChanged = true;
  }

  moveBeastMark({ templateId, instanceId }: DnD5eEntityState) {
    const pc = this.pcs.get(templateId);
    const play = pc?.row.play;
    if (!pc?.companion || !play || !this.isBound(templateId, instanceId)) return;
    const turn = companionTurn(play);
    if (turn?.bonus || paladinCosts(play.paladin).bonus) throw new Error("Your Bonus Action is spent.");
    this.changeBeast(pc, instanceId, withCompanionTurn(play, pc.companion, { ...turn, bonus: true }), []);
  }

  updateBeasts(state: DnD5eEncounterState, applied: readonly DnD5eEncounterEvent[], before: RosterState) {
    if (state.phase !== "running" || this.selection !== state.id) return;
    const turn = classTurn(before, rosterState(state), applied);
    const ended = turn && currentSlot(before)?.memberIds;
    for (const member of state.entityStates) {
      const { templateId, instanceId } = member;
      const pc = this.pcs.get(templateId);
      const play = pc?.row.play;
      const { companion } = pc ?? {};
      if (!pc || !play || !companion || !this.isBound(templateId, instanceId)) continue;
      let next = play;
      // A 2014 companion outlives its Ranger.
      if (rangerDiedOnBoard(member, this.now)) {
        if (play.primalBeast) next = putBeast(play, { beast: play.primalBeast, vanished: true });
        else if (play.drake) next = vanishDrake(play, play.drake);
      }
      if (turn) {
        const started = turn.memberIds.includes(instanceId);
        const clock = (held: CompanionTurn | undefined) => {
          const left = started ? {} : withoutOffer(held);
          return Object.keys(left).length ? left : undefined;
        };
        // A body that its Ranger's death hides keeps its clock, for a correction of that death.
        const { beastOnReset: hidden } = next;
        if (hidden?.turn) next = putBeast(next, { beast: { ...hidden, turn: clock(hidden.turn) }, vanished: true });
        else if (companion.kind === "drake") {
          next = withCompanionTurn(next, companion,
            passDrakeTurn(next.drakeTurn, !!(next.drake ?? next.drakeOnReset), { ended: !!ended?.includes(instanceId), started }));
        } else if (companionTurn(next)) next = withCompanionTurn(next, companion, clock(companionTurn(next)));
      }
      this.changeBeast(pc, instanceId, next);
    }
  }

  updatePaladins(state: DnD5eEncounterState, applied: readonly DnD5eEncounterEvent[], before: ReturnType<typeof rosterState>) {
    if (state.phase !== "running" || this.selection !== state.id) return;
    const after = rosterState(state);
    const turn = paladinBoundary(before, after, applied);
    for (const member of state.entityStates) {
      const { templateId, instanceId } = member;
      const pc = this.pcs.get(templateId);
      if (!pc?.row.play?.paladin || !this.isBound(templateId, instanceId)) continue;
      const next = paladinBoardEffects(pc.row.play, member, applied, turn, pc.original.playRevision + 1, { before, after });
      const change = paladinChange(templateId, instanceId, pc.row, next);
      if (!change) continue;
      this.paladinChanges.push(change);
      pc.row.play = next;
      if (pc.original.playRevision === pc.row.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
    }
  }

  readonly wizardChanges: WizardChange[] = [];

  /** Follow each public event on the bound copy alone. Multiple hits in a single operation share a play revision. */
  updateWizards(
    state: DnD5eEncounterState, applied: readonly DnD5eEncounterEvent[], before: RosterState,
    apply: (id: number, consequence: WizardConsequence) => DnD5eEncounterEvent[],
  ) {
    if (state.phase !== "running" || this.selection !== state.id || applied.some(event => event.type === "restoreCombat")) return;
    for (const member of state.entityStates) {
      const { templateId, instanceId } = member;
      const pc = this.pcs.get(templateId);
      if (this.written.has(templateId) || !this.isBound(templateId, instanceId) || !pc?.row.play || !pc.row.build) continue;
      if (!pc.row.play.wizards?.length && !applied.some(event => event.type === "damage" && event.values.targetId === instanceId)) continue;
      const board = rosterState(state);
      const next = wizardBoardEffects(pc.row.build, pc.row.play, member, applied, before, board, board.effects?.nextId ?? normalizeEffects(board).nextId);
      if (next.play === pc.row.play) continue;
      const change = wizardChange(templateId, instanceId, pc.row, next.play);
      if (change) this.wizardChanges.push(change);
      pc.row.play = next.play;
      if (pc.row.playRevision === pc.original.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
      const cause = applied.find(event => event.type === "effectChange" &&
        [...event.values.affectedIds, ...event.values.references].includes(instanceId))
        ?? applied.find(event => event.type === "nextTurn") ?? applied[0];
      for (const event of apply(instanceId, next.change)) {
        if (cause && change) this.wizardEvents.set(event, { change, cause });
      }
    }
  }

  updateArtificers(state: DnD5eEncounterState, applied: readonly DnD5eEncounterEvent[]) {
    if (state.phase !== "running" || this.selection !== state.id) return;
    for (const member of state.entityStates) {
      const { templateId, instanceId } = member;
      const pc = this.pcs.get(templateId);
      if (!pc?.row.play?.artificer?.field || this.written.has(templateId) || !this.isBound(templateId, instanceId)) continue;
      const result = artificerBoardEffects(pc.row.play, member, applied, pc.row.buildRevision);
      if (!result) continue;
      this.artificerFields.push(result.change);
      pc.row.play = result.play;
      if (pc.original.playRevision === pc.row.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
    }
  }

  updateDruids(state: DnD5eEncounterState, applied: readonly DnD5eEncounterEvent[], before: ReturnType<typeof rosterState>) {
    const expired: DnD5eEncounterEvent[] = [];
    if (state.phase !== "running" || this.selection !== state.id) return expired;
    const after = rosterState(state);
    const turn = classTurn(before, after, applied);
    for (const member of state.entityStates) {
      const { templateId, instanceId } = member;
      const pc = this.pcs.get(templateId);
      if (!pc?.row.play?.druid || this.written.has(templateId) || !this.isBound(templateId, instanceId)) continue;
      const next = druidBoardEffects(pc.row.play, member, applied, turn, { before, after });
      if (next === pc.row.play) continue;
      let source = pc.row.symbiosisOnReset;
      if (source && member.tempHp && pc.row.play.druid.symbiosis && turn && !replacesTempHp(applied, instanceId)) {
        if (!next.druid?.symbiosis) source = undefined;
        else if (source === "cube" && next.druid.symbiosis === "halo") source = "halo";
      }
      const change = druidChange(templateId, instanceId, pc.row, { play: next, symbiosisOnReset: source });
      if (!change) continue;
      if (pc.row.play.druid.shape?.guardianTemp && next.druid?.shape?.form !== "guardian" && member.tempHp
        && !replacesTempHp(applied, instanceId)) {
        const event: DnD5eEncounterEvent = { type: "setTempHp", values: { targetId: instanceId, tempHp: 0 } };
        const cause = applied.find(row => row.type === "effectChange" && [...row.values.affectedIds, ...row.values.references].includes(instanceId))
          ?? applied.find(row => row.type === "nextTurn") ?? applied[0];
        if (cause) this.removedGrants.set(event, { change, cause });
        expired.push(event);
      }
      this.druidChanges.push(change);
      pc.row.symbiosisOnReset = source;
      pc.row.play = next;
      if (pc.original.playRevision === pc.row.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
    }
    return expired;
  }

  /** Resolve by object identity after all hits have been flattened and any pre-Reset prefix removed.
   * A client sending the same values never acquires this private evidence. */
  recordConsequences(events: readonly DnD5eEncounterEvent[]) {
    events.forEach((event, position) => {
      if (event.type === "resetEncounter") {
        this.journalLength = 0;
        return;
      }
      const index = this.journalLength++;
      const generated = this.wizardEvents.get(event);
      if (generated) {
        const trigger = events.indexOf(generated.cause);
        if (trigger >= 0 && trigger < position) {
          (generated.change.generated ??= []).push({ index, cause: index - position + trigger, type: generated.cause.type });
        }
      }
      const pair = this.removedGrants.get(event);
      if (!pair) return;
      const trigger = events.indexOf(pair.cause);
      if (trigger >= 0 && trigger < position) {
        pair.change.removedGrant = { index, cause: index - position + trigger, type: pair.cause.type };
      }
    });
  }

  /** The paid replacement and the hit belong to one action, before an HP loss could end a defense. */
  useMastery(instanceId: number, mastery: SurvivalPayment) {
    const { entityId } = mastery;
    const pc = this.pcs.get(entityId);
    if (!pc || this.selection !== this.boardId || this.written.has(entityId) || !this.isBound(entityId, instanceId)) {
      throw new Error("The hit changed. Review it and try again.");
    }
    const revision = advance(pc.row.playRevision);
    const { pools, next } = payMastery(pc.row, pc.row.play ?? initialPcPlayState(), mastery, revision);
    if (mastery.kind === "sentinel") {
      const change = paladinChange(entityId, instanceId, pc.row, next, "sentinel");
      if (!change) throw new Error("The hit changed. Review it and try again.");
      this.paladinChanges.push({ ...change, pools });
    } else {
      const monk = monkReactionChange(pc.row.buildRevision, pc.row.play?.monk, mastery.state);
      this.monkChanges.push({ entityId, instanceId, monk, pools });
    }
    pc.row.play = next;
    pc.row.playRevision = revision;
    pc.playChanged = true;
  }

  updateMonks(state: DnD5eEncounterState, applied: readonly DnD5eEncounterEvent[], before: ReturnType<typeof rosterState>) {
    if (state.phase !== "running" || this.selection !== state.id) return;
    const after = rosterState(state);
    const turn = classTurn(before, after, applied);
    for (const member of state.entityStates) {
      const { templateId: entityId, instanceId } = member;
      const pc = this.pcs.get(entityId);
      if (!pc?.row.play?.monk || this.written.has(entityId) || !this.isBound(entityId, instanceId)) continue;
      const next = monkBoardEffects(pc.row.play, member, turn, { before, after, applied });
      if (next === pc.row.play || !next.monk) continue;
      const monk = monkReactionChange(pc.row.buildRevision, pc.row.play.monk, next.monk);
      this.monkChanges.push({ entityId, instanceId, monk });
      pc.row.play = next;
      if (pc.row.playRevision === pc.original.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
    }
  }

  /** Put recorded counts back with the change they came from, as one new play revision. The caller has checked each pool. */
  restorePools(entityId: number, stands: ReadonlyMap<PcPoolId, PoolStand>, extras?: RestorePoolExtras) {
    const pc = this.pcs.get(entityId);
    if (!pc) throw new Error("Missing locked character");
    const { row } = pc;
    const current = row.play ?? initialPcPlayState();
    const { redo = false, artificer, druid, monk, wizard } = extras ?? {};
    // Each class restores its own private fields, in one fixed order, before the counts and the single write below.
    let play = restoreArtificerReactions(current, row.buildRevision, artificer?.reactions ?? [], redo);
    play = restoreArtificerFields(play, artificer?.fields ?? [], redo);
    play = reverseReactionCasts(play, row.buildRevision, wizard?.casts ?? [], redo);
    play = restoreWizardState(play, wizard?.state);
    play = restoreDruidState(play, druid);
    play = restorePaladinState(play, extras?.paladin);
    if (extras?.beast) play = putBeast(play, extras.beast);
    if (!stands.size && play === current && !druid && monk === undefined) return;
    const spent = { ...play.spent };
    for (const [poolId, stand] of stands) setSpentCount(spent, poolId, stand.spent);
    row.play = restoreMonkReaction({ ...play, spent }, monk);
    if (druid) row.symbiosisOnReset = druid.symbiosisOnReset;
    pc.restoredStamps = new Map([...stands].map(([poolId, { at }]) => [poolId, at]));
    pc.playChanged = true;
    if (pc.original.playRevision === row.playRevision) row.playRevision = advance(row.playRevision);
    this.written.add(entityId);
  }

  /** Claim at Start, on addition or on first deployment. Parking never releases the binding.
   * Reset rotates the run even when it retains the same instance. Sheet edits do neither. */
  historyFacts(run: ActionRun, outgoingRun: ActionRun | null, participants: ReadonlySet<number>): PcAuthorityFact[] {
    const facts = this.transitions.slice();
    for (const { entityId, row } of this.pcs.values()) {
      const binding = row.binding;
      if (binding?.encounterId !== this.boardId || !participants.has(binding.instanceId)) continue;
      if (facts.some(fact => fact.kind === "claim" && fact.instanceId === binding.instanceId)) continue;
      facts.push({ kind: "bound", entityId, ...binding });
    }
    return facts.map(fact => {
      const generation = fact.encounterId === run.encounterId ? run.runId : outgoingRun?.runId ?? "legacy";
      return { ...fact, bindingGeneration: `${generation}:${fact.encounterId}:${fact.instanceId}` };
    });
  }

  private constructor(
    private readonly pcs: Map<number, LockedPc>,
    private readonly boardId: number,
    private readonly replaced: DnD5eEncounterState | null,
    private readonly campaignActive: boolean,
    readonly originalSelection: number | null,
    public selection: number | null,
  ) {}

  static async open(
    db: SqlExecutor, campaignId: number, campaign: CampaignSelection,
    previous: DnD5eEncounterState, additions: Iterable<number>, mayStart: boolean,
  ) {
    const authority = await PcEncounterAuthority.load(db, campaign, previous, additions, mayStart, true);
    let printed;
    for (const pc of authority.pcs.values()) {
      const { build, play } = pc.row;
      if (!build || !mayKeepCompanionTurn(build, play)) continue;
      printed ??= await readRangerPrintings(db);
      const held = play ?? initialPcPlayState();
      // A body that its Ranger's death hides still says whose turn is counted.
      const drake = held.drake ?? held.drakeOnReset;
      pc.companion = liveCompanion({ build, play: { ...held, drake, primalBeast: held.primalBeast ?? held.beastOnReset }, ranger: pcRangerGrants(build, printed, drake) });
    }
    if (!mayStart) return authority;
    for (const pc of authority.pcs.values()) {
      // An allowance can depend on equipment even though it only recharges on a long rest.
      const pools = pc.row.build?.pools;
      if (pools?.some(pool => pool.scaling?.kind === "formula" && pool.scaling.ability && (
        pool.recovery.some(rule => rule.on === "initiative") ||
        pools.some(target => target.recovery.some(rule =>
          rule.on === "initiative" && rule.kind === "optional" && rule.allowance === pool.resourceKey))
      ))) {
        pc.items = await readRowsWithRules(db, pc.entityId, { isGm: true, campaignId });
      }
    }
    return authority;
  }

  /**
   * What the GM reviews before choosing starting HP. Runs the first steps of Start in memory on the
   * caller's read snapshot, up to the claims, and stores nothing.
   */
  static async reviewOpeningHp(
    db: SqlExecutor, campaign: CampaignSelection, board: DnD5eEncounterState,
  ): Promise<OpeningHpReview> {
    const authority = await PcEncounterAuthority.load(db, campaign, board, [], true, false);
    const sources = authority.replaceSelection(board);
    const party = authority.openingVitals(board, sources);
    const others = authority.vitalsAtStart(board, sources, board.entityStates.filter(instance =>
      !party.has(instance) && firstCopy(board, instance.templateId) === instance));
    const listed = (vitals: typeof party) => [...vitals].map(([{ instanceId }, reviewed]) => ({ instanceId, reviewed }));
    return {
      version: board.version,
      party: listed(party),
      others: listed(others),
      unavailable: openingPartyPcs(board.entityStates, id => authority.pcs.has(id))
        .filter(instance => !party.has(instance)).map(instance => instance.instanceId),
    };
  }

  private static async load(
    db: SqlExecutor, campaign: CampaignSelection, previous: DnD5eEncounterState, additions: Iterable<number>,
    mayStart: boolean, lock: boolean,
  ) {
    const boardId = previous.id;
    const replaced = mayStart && campaign.selected !== null && campaign.selected !== boardId
      ? await getSnapshot(campaign.selected, db) : null;
    const ids = [...previous.entityStates, ...(replaced?.entityStates ?? [])].map(entity => entity.templateId);
    const bound = await readBoundCharacterIds(db, boardId);
    if (mayStart && campaign.selected !== null && campaign.selected !== boardId) {
      bound.push(...await readBoundCharacterIds(db, campaign.selected));
    }
    const pcs = await loadCharacters(db, [...ids, ...additions, ...bound], lock);
    const authority = new PcEncounterAuthority(pcs, boardId, replaced, campaign.active, campaign.selected, campaign.selected);
    // Materialize the same legacy pair a consistent sheet read already projects. The old
    // persisted snapshot, rather than this request's draft, established that pair.
    for (const pc of pcs.values()) {
      if (pc.row.binding && !pc.live) setBinding(pc, null, { reset: true });
      if (!pc.row.binding && pc.live?.snapshot.id === boardId) {
        setBinding(pc, { encounterId: boardId, instanceId: pc.live.instance.instanceId }, { reset: false, round: pc.live.snapshot.currentRound });
      }
    }
    return authority;
  }

  static previewLifecycle(db: SqlExecutor, campaign: CampaignSelection, board: DnD5eEncounterState) {
    return PcEncounterAuthority.load(db, campaign, board, [], false, false);
  }

  lifecycleFacts(state: DnD5eEncounterState) {
    const sheets: LifecycleReview["sheets"] = [];
    const seeds = [];
    for (const pc of this.pcs.values()) {
      const play = pc.row.play ?? initialPcPlayState();
      const stored = {
        ...openingHpOf(pc),
        exhaustion: play.exhaustion, conditions: play.conditions.filter(c => !hasPcConditionExpired(c, this.now)),
      };
      seeds.push({ entityId: pc.entityId, stored, revision: pc.row.carryRevision });
      const binding = pc.row.binding;
      if (state.phase !== "running" || this.selection !== state.id || binding?.encounterId !== state.id) continue;
      const member = state.entityStates.find(m => m.templateId === pc.entityId && m.instanceId === binding.instanceId);
      if (!member) continue;
      sheets.push({
        entityId: pc.entityId, instanceId: member.instanceId, name: member.displayName ?? "", stored,
        live: {
          currentHp: member.currentHp, maxHp: member.maxHp, tempHp: member.tempHp ?? 0,
          exhaustion: member.exhaustion ?? play.exhaustion, conditions: lastingConditions(member, this.now),
        },
      });
    }
    return { sheets, seeds };
  }

  /** Carry from the exact bound copy, including damage earlier in the same request. */
  private release(state: DnD5eEncounterState, transfer: boolean, instanceId?: number): void {
    if (state.phase !== "running" || this.selection !== state.id) return;
    for (const instance of state.entityStates) {
      if (instanceId !== undefined && instance.instanceId !== instanceId) continue;
      const pc = this.pcs.get(instance.templateId);
      if (!pc) continue;
      const binding = pc.row.binding;
      const owns = binding
        ? binding.encounterId === state.id && binding.instanceId === instance.instanceId
        : pc.live?.snapshot.id === state.id && pc.live.instance.instanceId === instance.instanceId;
      if (!owns) continue;
      this.transitions.push({
        kind: state.id === this.boardId ? "release" : "replacement",
        entityId: pc.entityId, encounterId: state.id, instanceId: instance.instanceId,
      });
      if (transfer) {
        carry(pc, instance, this.now);
        if (pc.row.play && state.effects?.pending.length) {
          const play = carryWizardSaves(pc.row.play, state.effects, instance.instanceId);
          if (play !== pc.row.play) {
            pc.row.play = play;
            pc.playChanged = true;
          }
        }
      }
      setBinding(pc, null, { reset: !transfer });
      pc.live = null;
    }
  }

  before(state: DnD5eEncounterState, event: DnD5eEncounterEvent): void {
    if (event.type === "endCombat") this.release(state, true);
    if (event.type === "removeEntity") this.release(state, true, event.values.instanceId);
    if (event.type === "resetEncounter") {
      this.release(state, false);
      this.transitions.length = 0;
      this.artificerFields.length = 0;
      this.druidChanges.length = 0;
      this.wizardChanges.length = 0;
      if (this.selection === state.id && state.phase !== "setup") this.selection = null;
    }
  }

  after(
    state: DnD5eEncounterState, event: DnD5eEncounterEvent, nameOf?: (instance: DnD5eEntityState) => string,
  ): DnD5eEncounterEvent[] {
    if (event.type === "startCombat") {
      const sources = this.replaceSelection(state);
      const opening = this.resolveOpeningHp(state, event.values.openingHp, sources, nameOf);
      return state.entityStates.flatMap(instance => this.claim(state, instance, false, opening.get(instance.instanceId)));
    }
    if (event.type === "resetEncounter") {
      return state.entityStates.flatMap(instance => {
        const pc = this.pcs.get(instance.templateId);
        return pc ? [this.rosterSeed(state, pc, instance)] : [];
      });
    }
    if (event.type === "rosterChange" && event.values.type === "deploy" && state.phase === "running") {
      const { memberIds } = event.values;
      return state.entityStates.flatMap(instance =>
        memberIds.includes(instance.instanceId) ? this.claim(state, instance, true) : []);
    }
    if (event.type !== "addEntity" && !(event.type === "rosterChange" && event.values.type === "add")) return [];
    const instance = state.entityStates.at(-1);
    const pc = instance && this.pcs.get(instance.templateId);
    if (!instance || !pc) return [];
    const claim = state.phase === "running" ? this.claim(state, instance, true) : [];
    return claim.some(applied => applied.type === "seedPcVitals") ? claim : [this.rosterSeed(state, pc, instance), ...claim];
  }

  private rosterSeed(state: DnD5eEncounterState, pc: LockedPc, instance: DnD5eEntityState) {
    const opening = state.phase === "setup" && firstCopy(state, pc.entityId) === instance;
    return this.seed(pc, instance, opening ? openingHpOf(pc) : storedHp(pc));
  }

  /** Take the players' board from the fight being replaced, which carries its live vitals. Returns
   * the copy each PC came from, which the release forgets. */
  private replaceSelection(state: DnD5eEncounterState): PcSources {
    const sources = new Map([...this.pcs.values()].map(pc => [pc.entityId, pc.row.binding ??
      (pc.live && { encounterId: pc.live.snapshot.id, instanceId: pc.live.instance.instanceId })]));
    if (this.replaced && this.selection === this.replaced.id) this.release(this.replaced, true);
    if (this.campaignActive) this.selection = state.id;
    return sources;
  }

  /** The party PCs this Start is about to claim, with the vitals each would open on. */
  private openingVitals(state: DnD5eEncounterState, sources: PcSources): Map<DnD5eEntityState, OpeningVitals> {
    return this.vitalsAtStart(state, sources, openingPartyPcs(state.entityStates, id => this.pcs.has(id)));
  }

  private vitalsAtStart(
    state: DnD5eEncounterState, sources: PcSources, members: readonly DnD5eEntityState[],
  ): Map<DnD5eEntityState, OpeningVitals> {
    const opening = new Map<DnD5eEntityState, OpeningVitals>();
    for (const instance of members) {
      const pc = this.pcs.get(instance.templateId);
      if (!pc || this.selection !== state.id || state.secondaryPcIds?.includes(pc.entityId) || pc.row.binding || pc.live) continue;
      const { currentHp, maxHp, tempHp } = this.startingSeed(pc, instance).seed.values.vitals ?? instance;
      opening.set(instance, {
        carryRevision: pc.original.carryRevision, currentHp, maxHp, tempHp: tempHp ?? 0,
        source: sources.get(pc.entityId) ?? null,
      });
    }
    return opening;
  }

  /** Check every choice before the first claim, naming all that need another look. */
  private resolveOpeningHp(
    state: DnD5eEncounterState, openingHp: OpeningHp | undefined, sources: PcSources,
    nameOf: (instance: DnD5eEntityState) => string = () => "a character",
  ): Map<number, number> {
    const opening = new Map<number, number>();
    if (!openingHp) return opening;
    // On the draft as earlier events in the request left it.
    const party = this.openingVitals(state, sources);
    const claimable = new Map([...party].map(([instance, vitals]) => [instance.instanceId, vitals]));
    const stale: string[] = [];
    for (const { instanceId, hp, reviewed } of openingHp.choices) {
      const vitals = claimable.get(instanceId);
      if (!vitals || !sameJson(vitals, reviewed)) {
        const member = state.entityStates.find(entry => entry.instanceId === instanceId);
        stale.push(member ? nameOf(member) : "a character");
      } else if (hp !== "keep") opening.set(instanceId, hp === "full" ? vitals.maxHp : hp);
    }
    if (openingHp.wholeParty) {
      const listed = new Set(openingHp.choices.map(choice => choice.instanceId));
      for (const instance of party.keys()) if (!listed.has(instance.instanceId)) stale.push(nameOf(instance));
    }
    if (stale.length) {
      throw new ConflictError(`Starting HP changed for ${stale.join(", ")}. Review it before starting combat.`);
    }
    return opening;
  }

  /** The character as a Start at this moment finds it, with the vitals of the fight it would replace carried over. */
  private asStartFinds(pc: LockedPc): LockedPc {
    if (!pc.live) return pc;
    const found = { ...pc, row: { ...pc.row } };
    carry(found, pc.live.instance, this.now);
    return found;
  }

  /** Whether nothing changed the character's HP since the board took it, or since the GM typed over it. */
  private keepsBoardHp(pc: LockedPc, instance: DnD5eEntityState): boolean {
    return instance.hpTypedOver ? sameJson(instance.hpTypedOver, openingHpOf(pc)) : instance.pcCarryRevision === pc.row.carryRevision;
  }

  /**
   * What Start would use for a PC the GM is about to give other HP in setup, when that changed since the board took it:
   * the sheet's vitals, or those in the fight being replaced. The typed HP then counts as newer than that change, so
   * Start keeps it. That fight has yet to raise the sheet's revision, so the seed names the HP typed over instead.
   * Undefined when the board is up to date, and for a copy Start would not seed.
   */
  refreshBeforeEdit(state: DnD5eEncounterState, instance: DnD5eEntityState): DnD5eEncounterEvent | undefined {
    const pc = this.pcs.get(instance.templateId);
    if (!pc || state.phase !== "setup" || state.secondaryPcIds?.includes(pc.entityId) ||
        firstCopy(state, pc.entityId) !== instance ||
        (pc.live && pc.live.snapshot.id !== this.originalSelection)) return undefined;
    const found = this.asStartFinds(pc);
    const keeps = this.keepsBoardHp(found, instance);
    const opening = openingHpOf(found);
    // A deliberate return to full base HP must stay distinguishable from a
    // promoted, untouched duplicate that never received the spell's bonus.
    const boosted = opening.maxHp > found.maxHp;
    if (keeps && (!boosted || instance.hpTypedOver)) return undefined;
    // Use Start's maximum for the first current HP edit on a promoted copy.
    const { seed } = this.startingSeed(found, instance);
    seed.values.carryRevision = pc.row.carryRevision;
    if (pc.live || boosted) seed.values.hpTypedOver = opening;
    return seed;
  }

  /** Without vitals the board keeps the GM's setup edits. */
  private startingSeed(pc: LockedPc, instance: DnD5eEntityState, added = false) {
    const keeps = !added && this.keepsBoardHp(pc, instance);
    const stored = openingHpOf(pc);
    // A reserve or duplicate can become the first deployed copy. Give an
    // untouched copy the increase, preserving the GM's later setup edits.
    const boosted = stored.maxHp > pc.maxHp;
    const promoted = boosted && !instance.hpTypedOver && instance.maxHp === pc.maxHp &&
      instance.currentHp === (pc.currentHp ?? pc.maxHp) && instance.tempHp === stored.tempHp;
    const seed = this.seed(pc, instance, !keeps || instance.hpTypedOver || promoted ? stored : undefined);
    // Only the HP was typed over the fight's. Exhaustion and conditions still come from there.
    if (keeps && instance.hpTypedOver && seed.values.vitals) {
      const { currentHp, maxHp, tempHp } = instance;
      Object.assign(seed.values.vitals, { currentHp, maxHp, tempHp });
    }
    const opening = seed.values.vitals ?? instance;
    // The GM can enter part or all of the increase after Start. Keep the
    // ceiling even at base HP, but leave an unrelated maximum independent.
    const inRange = boosted && opening.maxHp >= pc.maxHp && opening.maxHp <= stored.maxHp;
    return { seed, bloodMaximum: inRange ? stored.maxHp : undefined };
  }

  private claim(
    state: DnD5eEncounterState, instance: DnD5eEntityState, added = false, openingHp?: number,
  ): DnD5eEncounterEvent[] {
    const pc = this.pcs.get(instance.templateId);
    if (!pc || this.selection !== state.id || state.secondaryPcIds?.includes(pc.entityId) ||
        firstCopy(state, pc.entityId) !== instance) return [];
    // A parked binding still owns its live vitals. Neither it nor another copy
    // deployed on this board should seed over them or mark this board secondary.
    if (pc.row.binding?.encounterId === state.id) return [];
    if (pc.row.binding || pc.live) {
      return [{ type: "markSecondaryPc", values: { templateId: pc.entityId } }];
    }
    setBinding(pc, { encounterId: state.id, instanceId: instance.instanceId }, { reset: false, round: state.currentRound });
    this.transitions.push({ kind: "claim", entityId: pc.entityId, encounterId: state.id, instanceId: instance.instanceId });
    const { seed, bloodMaximum } = this.startingSeed(pc, instance, added);
    if (pc.row.play?.paladin && bloodMaximum) {
      pc.row.play = { ...pc.row.play, paladin: { ...pc.row.play.paladin, bloodMaximum } };
      pc.playChanged = true;
    }
    if (openingHp !== undefined) {
      const { maxHp, tempHp, exhaustion, conditions } = seed.values.vitals ?? instance;
      seed.values.vitals = {
        maxHp, currentHp: openingHp, tempHp, conditions: conditions ?? [],
        ...(exhaustion !== undefined && { exhaustion }),
      };
    }
    if (!added && pc.row.build) {
      const before = pc.row.play ?? initialPcPlayState();
      const play = recoverPcInitiative(pc.row.build, before, pc.scores, pc.items);
      // No vitals in the seed means the board keeps the GM's setup edits.
      const offers = recoveryOffers(pc.row.build, play, pc.scores, seed.values.vitals ?? instance, pc.items);
      if (play !== before || offers.length || before.offers?.length) {
        pc.row.play = { ...play, offers };
        pc.playChanged = true;
      }
    }
    return [seed];
  }

  private seed(pc: LockedPc, instance: DnD5eEntityState, hp?: ReturnType<typeof storedHp>): Extract<DnD5eEncounterEvent, { type: "seedPcVitals" }> {
    const play = pc.row.play ?? initialPcPlayState();
    const now = this.now;
    return {
      type: "seedPcVitals",
      values: {
        targetId: instance.instanceId, carryRevision: pc.row.carryRevision,
        ...(hp ? {
          vitals: {
            ...hp, exhaustion: play.exhaustion,
            conditions: play.conditions.filter(condition => !hasPcConditionExpired(condition, now))
              .map(carry => ({ name: carry.name, duration: null, startedOnRound: null, carry })),
          },
        } : {}),
      },
    };
  }

  async persist(db: SqlExecutor, next?: DnD5eEncounterState): Promise<PcEncounterChanges> {
    const sheetChanges: PcSheetChange[] = [];
    const templateIds: number[] = [];
    for (const pc of this.pcs.values()) {
      const { row, original, entityId } = pc;
      if (pc.carriedHpChanged) {
        await saveCarriedHp(entityId, pc.maxHp, pc.currentHp, db);
        templateIds.push(entityId);
      }
      if (pc.maxHpChanged) await storePcBuildRevision(db, entityId, row.buildRevision);
      if (pc.playChanged || row.carryRevision !== original.carryRevision) {
        await storePcPlay(db, entityId, pc.playChanged ? row.play : null, {
          play: row.playRevision, carry: row.carryRevision, symbiosisOnReset: row.symbiosisOnReset ?? null,
          guardianOnReset: row.guardianOnReset ?? null,
          sporeClocksOnReset: row.sporeClocksOnReset ?? null,
        }, pc.restoredStamps);
      }
      if (pc.bindingChanged) {
        await storePcBinding(db, entityId, row.binding, row.playRevision, { initialized: true });
      }
      if (row.playRevision !== original.playRevision || this.written.has(entityId)) {
        const armor = !sameJson(boardArmor(original), boardArmor(row)) && (row.binding ?? original.binding);
        sheetChanges.push({ entityId, reason: "sheet", ...(armor && { armor }) });
        continue;
      }
      if (next && row.binding?.encounterId === this.boardId && this.selection === this.boardId && pc.live) {
        const instance = next.entityStates.find(entity => entity.instanceId === row.binding?.instanceId);
        const previous = pc.live.instance;
        if (!instance) continue;
        const reason = instance.hidden !== previous.hidden || instance.inGrave !== previous.inGrave ||
          instance.inReserve !== previous.inReserve ? "sheet" :
          !(row.build && (pc.companion || pcDruid(row.build) || paladinOf(row.build)) && boundTurn(next, instance.instanceId) !== boundTurn(pc.live.snapshot, instance.instanceId)) &&
          sameJson(combatProjection(next, instance), combatProjection(pc.live.snapshot, previous)) &&
          sameJson([instance.maxHp, instance.currentHp, instance.tempHp, instance.exhaustion],
            [previous.maxHp, previous.currentHp, previous.tempHp, previous.exhaustion]) ? null : "live-vitals";
        if (reason === "sheet") sheetChanges.push({ entityId, reason });
        if (reason === "live-vitals") sheetChanges.push({ entityId, reason, campaignId: pc.live.campaignId, gmOnly: instance.hidden || !!instance.inReserve });
      }
    }
    return { sheetChanges, templateIds };
  }

  async releaseForDeletion(db: SqlExecutor, state: DnD5eEncounterState) {
    this.release(state, true);
    return this.persist(db);
  }

  /** The caller still holds the active campaign and selection locks, before delete/archive. */
  static async releaseCurrentEncounter(db: SqlExecutor, encounterId: number): Promise<PcEncounterChanges> {
    const state = await getSnapshot(encounterId, db);
    const bound = await readBoundCharacterIds(db, encounterId);
    const pcs = await loadCharacters(db, [...(state?.entityStates.map(entity => entity.templateId) ?? []), ...bound]);
    const authority = new PcEncounterAuthority(pcs, encounterId, null, true, encounterId, encounterId);
    if (state) authority.release(state, true);
    for (const pc of pcs.values()) {
      if (pc.row.binding?.encounterId === encounterId) setBinding(pc, null, { reset: true });
    }
    return authority.persist(db);
  }
}
