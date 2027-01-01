import { fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import type { LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { ConflictError } from "src/api/HttpErrors.js";
import type { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getSnapshot } from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { recoverPcInitiative } from "shared/domain/encounters/dnd5e/pcInitiativeRecovery.js";
import { hideCompanion, presentCompanion, releaseCompanion, showCompanion, type BeastChange } from "./history/beastHistory.js";
import { rangerDiedOnBoard } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { recoveryOffers } from "shared/domain/encounters/dnd5e/pcRecoveryOffers.js";
import { readRowsWithRules } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { getCombatProfiles, saveCarriedHp } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import {
  lockCoreEntity, lockPcSheetRow, lockTemplateRole, readBoundCharacterIds, readLiveBoardCandidates, readPcSheetRow, readTemplateVitals, storePcBinding, storePcBuildRevision, storePcPlay, type PcSheetRow,
} from "src/api/pcSheets/pcSheetModel.js";
import type { SqlExecutor } from "src/db.js";
import { changesNow, type BoardChange } from "shared/domain/encounters/dnd5e/combat/changesNow.js";
import { grantsNearby, readBoardChanges } from "./boardChanges.js";
import { reverseReactionCasts, type ReactionCast } from "src/api/pcSheets/pcReactionCast.js";
import { restoreCompanions, type ArtificerReaction } from "src/api/pcSheets/artificerReaction.js";
import type { PaidReaction, PoolFact, PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { setSpentCount } from "shared/domain/encounters/dnd5e/pcPoolCounts.js";
import type { PcCondition, PcPoolId, PcSlotPoolId, PcInventoryRow, PcPlayState, PcSheetAuthority } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { isStable, type DnD5eEntityDetails, type DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { openingPartyPcs } from "shared/domain/encounters/dnd5e/events/modules/global.js";
import type { DnD5eEncounterEvent, OpeningHp } from "shared/domain/encounters/dnd5e/events/types.js";
import type { OpeningHpReview, OpeningVitals } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { PcSheetChange } from "src/api/pcSheets/pcSheetChanges.js";
import type { ActionRun, PcAuthorityFact } from "./history/actionRecord.js";
import { hasPcConditionExpired, initialPcPlayState, PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { restoreWizards, wizardChange, type WizardChange } from "./history/wizardHistory.js";
import { publicIdentities } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { sameJson } from "shared/domain/sameJson.js";
import { isSpent } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { druidChange, restoreDruidState, type DruidChange } from "./history/druidHistory.js";
import { afterDruidVitals, afterLiveVitals, borrowsBody } from "shared/domain/encounters/dnd5e/pcDruid/recovery.js";
import { afterWizardVitals } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";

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

type PublicNames = (board: DnD5eEncounterState) => ReadonlyMap<number, { name: string }>;

/** What players call each combatant on two states of one board. Copies are numbered among those in sight, so the name of one can change with another. */
async function publicNames(db: SqlExecutor, previous: DnD5eEncounterState, next: DnD5eEncounterState): Promise<PublicNames> {
  const roster = ({ entityStates }: DnD5eEncounterState) => entityStates.map(({ instanceId, templateId, hidden, inReserve, displayName, displayNameSource, copyNumber }) =>
    [instanceId, templateId, hidden, !!inReserve, displayName ?? null, displayNameSource ?? null, copyNumber ?? null]);
  // Nearly every request leaves it as it is, and then there is nothing to read.
  if (sameJson(roster(previous), roster(next))) return () => new Map();
  const profiles = await getCombatProfiles([...new Set([...previous.entityStates, ...next.entityStates].map(({ templateId }) => templateId))], db);
  const byId = new Map(profiles.map(profile => [profile.id, profile]));
  return board => publicIdentities(board.entityStates, byId);
}

/** All that the board says of a PC's numbers, on any copy: what is typed, what changes them, and who of those behind it a player knows, by which name. */
function numbersOnBoard(board: DnD5eEncounterState, entityId: number, namesOf: PublicNames) {
  const names = namesOf(board);
  return board.entityStates.filter(({ templateId }) => templateId === entityId).flatMap(({ instanceId, typedAc }) => {
    const applications = (board.effects?.applications ?? []).filter(app => changesNow({ applications: [app] }, instanceId).length);
    if (typedAc === undefined && !applications.length) return [];
    const changes = changesNow({ applications }, instanceId);
    const named = new Set([...applications.flatMap(({ source, formerSources = [] }) => [source, ...formerSources]), ...changes.flatMap(({ on }) => on ? [on.id] : [])]);
    return [{
      instanceId, typedAc, changes,
      named: board.entityStates.filter(row => named.has(row.instanceId)).map(row =>
        [row.instanceId, row.hidden, !!row.inReserve, row.displayName ?? null, row.displayNameSource ?? null, row.publicIdentity ?? null, row.privateLabel ?? null, names.get(row.instanceId)?.name ?? null]),
    }];
  });
}

/** A running object or spell can be on a creature without a character sheet. */
function nearbyEffects(board: DnD5eEncounterState, namesOf: PublicNames, pcs: ReadonlyMap<number, LockedPc>) {
  const senders = board.entityStates.flatMap(({ instanceId, templateId, inGrave, inReserve, currentHp, conditions }) => {
    const outward = changesNow(board.effects, instanceId).filter(change => change.rows.some(row => "reach" in row));
    if (!outward.length && !grantsNearby(pcs.get(templateId)?.row.build)) return [];
    return [{ instanceId, templateId, inGrave, inReserve, currentHp, conditions, outward }];
  });
  // No bearer means that adding a copy or renaming a creature cannot change a neighbour's sheet.
  if (!senders.length) return;
  // A name in the line may come from the caster, the bearer or an earlier source.
  const names = namesOf(board);
  return { senders, names: board.entityStates.map(({ instanceId, templateId, hidden, inReserve, inGrave, publicIdentity, displayName, displayNameSource, privateLabel }) =>
    [instanceId, templateId, hidden, inReserve, inGrave, publicIdentity, displayName, displayNameSource, privateLabel, names.get(instanceId)?.name]), formerNames: board.formerNames };
}

function lastingConditions(instance: DnD5eEntityState, now = Date.now()): PcCondition[] {
  return (instance.conditions ?? []).flatMap(condition =>
    condition.duration === null && condition.carry && !hasPcConditionExpired(condition.carry, now) ? [condition.carry] : []);
}

function combatProjection(snapshot: Pick<DnD5eEncounterState, "spends">, instance: DnD5eEntityState) {
  const { conditions, deathSaveSuccesses, deathSaveFailures, isConcentrating } = instance;
  return { conditions, deathSaveSuccesses, deathSaveFailures, ...(isStable(instance) && { stable: true as const }), reactionSpent: isSpent(snapshot, instance, "reaction"), isConcentrating };
}

/** Read the actual recipient's board HP and conditions, even when the same template has several copies. `changes`: in the words of whoever reads it. */
export function livePcAuthority(
  snapshot: Pick<DnD5eEncounterState, "id" | "version" | "spends">, instance: DnD5eEntityState, play: PcPlayState | null, changes: BoardChange[],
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
      changes, ...(instance.typedAc !== undefined && { typedAc: instance.typedAc }),
    },
  };
}

export async function projectPcAuthority({ connection, entityId, viewer, row }: {
  connection: SqlExecutor;
  entityId: number;
  viewer: { campaignId: number; isGm: boolean; userId?: number };
  row: PcSheetRow;
}): Promise<{ authority: PcSheetAuthority; liveActions: boolean }> {
  const live = await readLivePc(connection, entityId, row);
  if (!live) return { authority: { kind: "persistent" }, liveActions: false };
  const { instance, snapshot } = live;
  if (live.campaignId !== viewer.campaignId || ((instance.hidden || instance.inReserve) && !viewer.isGm)) {
    return { authority: { kind: "other-scope" }, liveActions: false };
  }
  const changesOf = await readBoardChanges(connection, snapshot, viewer);
  const authority = livePcAuthority(snapshot, instance, row.play, changesOf(instance.instanceId));
  return {
    authority: {
      ...authority,
      currentRound: snapshot.currentRound,
      encounterName: live.encounterName,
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
function setBinding(pc: LockedPc, binding: PcSheetRow["binding"], { reset }: { reset: boolean }) {
  if (!binding && pc.row.play) {
    const play = releaseCompanion(pc.row.play, reset);
    if (play !== pc.row.play) {
      pc.row.play = play;
      pc.playChanged = true;
    }
  }
  if (reset && pc.row.play && !pc.row.play.tempHp) {
    // The HP from before the fight are back. A body borrowed during it has none of its own left.
    const play = afterDruidVitals(afterWizardVitals(pc.row.play, false, true), false, true);
    if (play !== pc.row.play) {
      pc.row.play = play;
      pc.playChanged = true;
    }
  }
  pc.row.binding = binding;
  pc.bindingChanged = true;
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
  const { maxHp } = instance;
  const currentHp = Math.min(maxHp, instance.currentHp);
  const next: PcPlayState = {
    ...play, tempHp: instance.tempHp ?? 0, exhaustion: instance.exhaustion ?? play.exhaustion,
    conditions: lastingConditions(instance, now),
  };
  if (rangerDiedOnBoard(instance, now)) {
    delete next.primalBeast;
    delete next.drake;
  }
  const maxChanged = pc.maxHp !== maxHp;
  const hpChanged = maxChanged || (pc.currentHp ?? pc.maxHp) !== currentHp;
  const playChanged = !sameJson(play, next);
  if (!hpChanged && !playChanged) return;
  pc.row.carryRevision = advance(pc.row.carryRevision);
  if (hpChanged) {
    pc.currentHp = currentHp;
    pc.maxHp = maxHp;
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

export interface PcEncounterChanges {
  sheetChanges: PcSheetChange[];
  templateIds: number[];
}

/** What a reversal puts back beside the pool counts. Each class has its own named field. */
export interface RestorePoolExtras {
  /** Whether its Ranger's death hides the companion. */
  companionHidden?: boolean;
  redo: boolean;
  artificer?: ArtificerReaction[];
  druid?: DruidChange["after"];
  /** How many slots of each level the character has made. */
  created?: ReadonlyMap<PcSlotPoolId, number>;
  wizard?: { casts?: ReactionCast[]; state?: Parameters<typeof restoreWizards>[1] };
}

export class PcEncounterAuthority {
  readonly beastChanges: BeastChange[] = [];
  private readonly now = Date.now();
  /** A command or correction already resolved all the affected classes for this member. */
  private readonly written = new Set<number>();
  readonly druidChanges: DruidChange[] = [];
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
   * from its one before/after pair. A named reaction or a cast already owns its pools.
   * When the board still has to resolve damage or a new temporary HP grant on this
   * character, continue the class passes from the paid sheet. */
  stageCommand(
    { templateId: entityId, instanceId }: DnD5eEntityState, before: PcSheetRow, after: PcSheetRow,
    use: { kind: "druid" | "wizard"; pools: PoolFact[] } | { kind: "reaction"; reaction: PaidReaction },
    { boardConsequences = false } = {},
  ) {
    const pc = this.pcs.get(entityId);
    if (!pc || !this.isBound(entityId, instanceId)) throw new Error("Missing bound character");
    const change = druidChange(entityId, instanceId, before, after, use.kind === "druid" ? use.pools : [], use.kind);
    if (change) this.druidChanges.push(change);
    const wizard = after.play && wizardChange(entityId, instanceId, before, after.play, use.kind === "wizard" ? use.pools : [], use.kind);
    if (wizard) this.wizardChanges.push(wizard);
    pc.row = { ...after, playRevision: Math.max(pc.row.playRevision, after.playRevision) };
    pc.playChanged ||= before.play !== after.play;
    if (!boardConsequences) this.written.add(entityId);
  }

  /** Only its Ranger's death touches a companion here. A 2014 companion outlives its Ranger. */
  updateBeasts(state: DnD5eEncounterState) {
    if (state.phase !== "running" || this.selection !== state.id) return;
    for (const member of state.entityStates) {
      const { templateId: entityId, instanceId } = member;
      const pc = this.pcs.get(entityId);
      const companion = pc?.row.play && presentCompanion(pc.row.play);
      if (!pc?.row.play || !companion || !this.isBound(entityId, instanceId) || !rangerDiedOnBoard(member, this.now)) continue;
      this.beastChanges.push({ entityId, instanceId, stamp: companion.stamp });
      pc.row.play = hideCompanion(pc.row.play);
      if (pc.row.playRevision === pc.original.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
    }
  }

  readonly wizardChanges: WizardChange[] = [];

  /** A form ends with its owner's consciousness, and a borrowed body with its temporary HP. Returns whoever still has
   * temporary HP of a body that ended: the board takes those with it. */
  updateForms(state: DnD5eEncounterState): number[] {
    const emptied: number[] = [];
    if (state.phase !== "running" || this.selection !== state.id) return emptied;
    for (const member of state.entityStates) {
      const { templateId, instanceId } = member;
      const pc = this.pcs.get(templateId);
      if (!pc?.row.play || !pc.row.play.druid && !pc.row.play.wizards || this.written.has(templateId) || !this.isBound(templateId, instanceId)) continue;
      const next = afterLiveVitals(pc.row.play, {
        currentHp: member.currentHp, tempHp: member.tempHp ?? 0, conditions: [],
        exhaustion: member.exhaustion ?? pc.row.play.exhaustion,
      }, member);
      if (next === pc.row.play) continue;
      const druid = druidChange(templateId, instanceId, pc.row, { play: next });
      if (druid) this.druidChanges.push(druid);
      const wizard = wizardChange(templateId, instanceId, pc.row, next);
      if (wizard) this.wizardChanges.push(wizard);
      if (member.tempHp && borrowsBody(pc.row.play) && !borrowsBody(next)) emptied.push(instanceId);
      pc.row.play = next;
      if (pc.original.playRevision === pc.row.playRevision) pc.row.playRevision = advance(pc.row.playRevision);
      pc.playChanged = true;
    }
    return emptied;
  }

  /** Takes over a row that this transaction has already written, as when an item that came back moved the Hit Points. */
  adoptRow(entityId: number, row: PcSheetRow) {
    const pc = this.pcs.get(entityId);
    if (!pc) throw new Error("Missing locked character");
    pc.row = { ...row, binding: pc.row.binding };
  }

  /** Put recorded counts back with the change they came from, as one new play revision. The caller has checked each pool. */
  restorePools(entityId: number, stands: ReadonlyMap<PcPoolId, PoolStand>, extras?: RestorePoolExtras) {
    const pc = this.pcs.get(entityId);
    if (!pc) throw new Error("Missing locked character");
    const { row } = pc;
    const current = row.play ?? initialPcPlayState();
    const { redo = false, artificer, druid, wizard } = extras ?? {};
    // Each class restores its own private fields, in one fixed order, before the counts and the single write below.
    let play = restoreCompanions(current, row.buildRevision, artificer ?? [], redo);
    play = reverseReactionCasts(play, row.buildRevision, wizard?.casts ?? [], redo);
    play = restoreWizards(play, wizard?.state);
    play = restoreDruidState(play, druid);
    if (extras?.companionHidden !== undefined) play = extras.companionHidden ? hideCompanion(play) : showCompanion(play);
    if (extras?.created) {
      const { createdSlots, ...rest } = play;
      const counts = { ...createdSlots };
      for (const [poolId, count] of extras.created) {
        if (count > 0) counts[poolId] = count;
        else delete counts[poolId];
      }
      play = { ...rest, ...(Object.keys(counts).length && { createdSlots: counts }) };
    }
    // A returned item charge is already in the inventory. The open sheets still have to hear of it.
    if (artificer?.some(use => use.charge)) this.written.add(entityId);
    if (!stands.size && play === current && !druid) return;
    const spent = { ...play.spent };
    for (const [poolId, stand] of stands) setSpentCount(spent, poolId, stand.spent);
    row.play = { ...play, spent };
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
        setBinding(pc, { encounterId: boardId, instanceId: pc.live.instance.instanceId }, { reset: false });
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
        ...storedHp(pc),
        exhaustion: play.exhaustion, conditions: play.conditions.filter(c => !hasPcConditionExpired(c, this.now)),
      };
      seeds.push({ entityId: pc.entityId, stored, revision: pc.row.carryRevision });
      const binding = pc.row.binding;
      if (state.phase !== "running" || this.selection !== state.id || binding?.encounterId !== state.id) continue;
      const member = state.entityStates.find(m => m.templateId === pc.entityId && m.instanceId === binding.instanceId);
      if (!member) continue;
      const fullHp = fullHpNow(member, state.effects);
      sheets.push({
        entityId: pc.entityId, instanceId: member.instanceId, name: member.displayName ?? "", stored,
        ...(fullHp !== member.maxHp && { board: { currentHp: member.currentHp, fullHp } }),
        live: {
          currentHp: Math.min(member.maxHp, member.currentHp), maxHp: member.maxHp, tempHp: member.tempHp ?? 0,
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
        return pc ? [this.seed(pc, instance, storedHp(pc))] : [];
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
    return claim.some(applied => applied.type === "seedPcVitals") ? claim : [this.seed(pc, instance, storedHp(pc)), ...claim];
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
      const { currentHp, maxHp, tempHp } = this.startingSeed(pc, instance).values.vitals ?? instance;
      opening.set(instance, {
        carryRevision: pc.original.carryRevision, currentHp, maxHp, fullHp: fullHpNow({ ...instance, maxHp }, state.effects), tempHp: tempHp ?? 0,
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
      } else if (hp !== "keep") opening.set(instanceId, hp === "full" ? vitals.fullHp : hp);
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
    return instance.hpTypedOver ? sameJson(instance.hpTypedOver, storedHp(pc)) : instance.pcCarryRevision === pc.row.carryRevision;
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
    if (this.keepsBoardHp(found, instance)) return undefined;
    // Use Start's maximum for the first current HP edit on a promoted copy.
    const seed = this.startingSeed(found, instance);
    seed.values.carryRevision = pc.row.carryRevision;
    if (pc.live) seed.values.hpTypedOver = storedHp(found);
    return seed;
  }

  /** Without vitals the board keeps the GM's setup edits. */
  private startingSeed(pc: LockedPc, instance: DnD5eEntityState, added = false) {
    const keeps = !added && this.keepsBoardHp(pc, instance);
    const seed = this.seed(pc, instance, !keeps || instance.hpTypedOver ? storedHp(pc) : undefined);
    // Only the HP was typed over the fight's. Exhaustion and conditions still come from there.
    if (keeps && instance.hpTypedOver && seed.values.vitals) {
      const { currentHp, maxHp, tempHp } = instance;
      Object.assign(seed.values.vitals, { currentHp, maxHp, tempHp });
    }
    return seed;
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
    setBinding(pc, { encounterId: state.id, instanceId: instance.instanceId }, { reset: false });
    this.transitions.push({ kind: "claim", entityId: pc.entityId, encounterId: state.id, instanceId: instance.instanceId });
    const seed = this.startingSeed(pc, instance, added);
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
      const opened = seed.values.vitals ?? instance;
      const offers = recoveryOffers(pc.row.build, play, pc.scores,
        { currentHp: opened.currentHp, fullHp: fullHpNow({ ...instance, maxHp: opened.maxHp }, state.effects) }, pc.items);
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

  /** `previous`: the board before a request on a running one. */
  async persist(db: SqlExecutor, next?: DnD5eEncounterState, previous?: DnD5eEncounterState): Promise<PcEncounterChanges> {
    const sheetChanges: PcSheetChange[] = [];
    const templateIds: number[] = [];
    const before = next?.phase === "running" && this.selection === this.boardId ? previous : undefined;
    const names = next && before && this.pcs.size ? await publicNames(db, before, next) : undefined;
    for (const pc of this.pcs.values()) {
      const { row, original, entityId } = pc;
      if (pc.carriedHpChanged) {
        await saveCarriedHp(entityId, pc.maxHp, pc.currentHp, db);
        templateIds.push(entityId);
      }
      if (pc.maxHpChanged) await storePcBuildRevision(db, entityId, row.buildRevision);
      if (pc.playChanged || row.carryRevision !== original.carryRevision) {
        await storePcPlay(db, entityId, pc.playChanged ? row.play : null, {
          play: row.playRevision, carry: row.carryRevision,
        }, pc.restoredStamps);
      }
      if (pc.bindingChanged) {
        await storePcBinding(db, entityId, row.binding, row.playRevision, { initialized: true });
      }
      if (row.playRevision !== original.playRevision || this.written.has(entityId)) {
        sheetChanges.push({ entityId, reason: "sheet" });
        continue;
      }
      if (next && before && names && !sameJson(numbersOnBoard(next, entityId, names), numbersOnBoard(before, entityId, names))) {
        sheetChanges.push({ entityId, reason: "sheet" });
        continue;
      }
      if (next && row.binding?.encounterId === this.boardId && this.selection === this.boardId && pc.live) {
        const instance = next.entityStates.find(entity => entity.instanceId === row.binding?.instanceId);
        const held = pc.live.instance;
        if (!instance) continue;
        const reason = instance.hidden !== held.hidden || instance.inGrave !== held.inGrave ||
          instance.inReserve !== held.inReserve ? "sheet" :
          sameJson(combatProjection(next, instance), combatProjection(pc.live.snapshot, held)) &&
          sameJson([instance.maxHp, instance.currentHp, instance.tempHp, instance.exhaustion],
            [held.maxHp, held.currentHp, held.tempHp, held.exhaustion]) ? null : "live-vitals";
        if (reason === "sheet") sheetChanges.push({ entityId, reason });
        if (reason === "live-vitals") sheetChanges.push({ entityId, reason, campaignId: pc.live.campaignId, gmOnly: instance.hidden || !!instance.inReserve });
      }
    }
    if (next && before && names && !sameJson(nearbyEffects(next, names, this.pcs), nearbyEffects(before, names, this.pcs))) {
      for (const entityId of this.pcs.keys()) {
        if (!sheetChanges.some(change => change.entityId === entityId)) sheetChanges.push({ entityId, reason: "sheet" });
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
