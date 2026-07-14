import type { RowDataPacket } from "mysql2";
import { ConflictError } from "src/api/HttpErrors.js";
import type { lockEncounterSelection } from "src/api/campaigns/currentEncounterModel.js";
import { getSnapshot } from "src/api/encounter/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { saveCarriedHp } from "src/api/encounter/entities/dnd5e/dnd5eEntityModel.js";
import {
  lockPcSheetRow, samePcJson, storePcBinding, storePcBuildRevision, storePcPlay, type PcSheetRow,
} from "src/api/encounter/entities/dnd5e/pcSheetModel.js";
import type { SqlExecutor } from "src/db.js";
import type { PcCondition, PcPlayState, PcSheetAuthority } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { hasPcConditionExpired, initialPcPlayState, PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";

export type PcSheetChange =
  | { entityId: number; reason: "sheet" }
  | { entityId: number; reason: "live-vitals"; campaignId: number; gmOnly: boolean };

interface LivePc {
  campaignId: number;
  encounterName: string;
  snapshot: DnD5eEncounterState;
  instance: DnD5eEntityState;
}

function firstCopy(state: DnD5eEncounterState, entityId: number) {
  return state.entityStates.reduce<DnD5eEntityState | undefined>((first, entity) =>
    entity.templateId === entityId && (!first || entity.instanceId < first.instanceId) ? entity : first, undefined);
}

/**
 * The current encounter table and the snapshot decide authority. Legacy recovery searches current
 * boards in selection order, including snapshots which predate the membership index.
 * Writers call this after locking the entity, using READ COMMITTED. GET uses its consistent view.
 */
export async function readLivePc(db: SqlExecutor, entityId: number, row: PcSheetRow): Promise<LivePc | null> {
  if (!row.binding && row.authorityInitializedAt) return null;
  const [boards] = await db.execute<RowDataPacket[]>(
    `SELECT sel.encounter_id, sel.campaign_id, e.name
     FROM core.campaign_current_encounters sel
     JOIN core.campaigns c ON c.id = sel.campaign_id AND c.archived_at IS NULL
     JOIN core.encounters e ON e.id = sel.encounter_id
     JOIN dnd5e.encounter_snapshots s ON s.encounter_id = sel.encounter_id
     WHERE ${row.binding ? "sel.encounter_id = ?" : "JSON_CONTAINS(s.snapshot, JSON_OBJECT('templateId', ?), '$.entityStates')"}
     ORDER BY sel.started_at, sel.encounter_id`,
    [row.binding?.encounterId ?? entityId],
  );
  for (const board of boards) {
    const snapshot = await getSnapshot(Number(board.encounter_id), db);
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

function combatProjection(instance: DnD5eEntityState) {
  const { conditions, deathSaveSuccesses, deathSaveFailures, reactionUsed, isConcentrating } = instance;
  return { conditions, deathSaveSuccesses, deathSaveFailures, reactionUsed, isConcentrating };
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
  if (live.campaignId !== viewer.campaignId || (instance.hidden && !viewer.isGm)) {
    return { authority: { kind: "other-scope" }, liveActions: false };
  }
  return {
    authority: {
      kind: "live",
      encounterId: snapshot.id,
      encounterName: live.encounterName,
      instanceId: instance.instanceId,
      operationVersion: snapshot.version,
      vitals: {
        currentHp: instance.currentHp, maxHp: instance.maxHp, tempHp: instance.tempHp ?? 0,
        conditions: lastingConditions(instance), exhaustion: instance.exhaustion ?? row.play?.exhaustion ?? 0,
      },
      combat: {
        ...combatProjection(instance),
        conditions: instance.conditions?.filter(condition => condition.carry === undefined) ?? null,
      },
    },
    liveActions: viewer.isGm || !instance.inGrave,
  };
}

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
}

async function boundCharacterIds(db: SqlExecutor, encounterId: number): Promise<number[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT entity_id FROM dnd5e.pc_sheets WHERE bound_encounter_id = ?", [encounterId],
  );
  return rows.map(row => Number(row.entity_id));
}

/** For template deletion and removal from a campaign. The caller has locked the core entity. */
export async function lockTemplateAuthority(db: SqlExecutor, entityId: number): Promise<LivePc | null> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT role FROM dnd5e.entities WHERE id = ? FOR UPDATE", [entityId]);
  if (rows[0]?.role !== "pc") return null;
  return readLivePc(db, entityId, await lockPcSheetRow(db, entityId));
}

async function lockCharacters(db: SqlExecutor, ids: Iterable<number>): Promise<Map<number, LockedPc>> {
  const pcs = new Map<number, LockedPc>();
  for (const entityId of [...new Set(ids)].sort((a, b) => a - b)) {
    const [core] = await db.execute<RowDataPacket[]>("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [entityId]);
    if (!core.length) continue;
    const [templates] = await db.execute<RowDataPacket[]>(
      "SELECT role, hp, current_hp FROM dnd5e.entities WHERE id = ? FOR UPDATE", [entityId],
    );
    const template = templates[0];
    if (template?.role !== "pc") continue;
    const row = await lockPcSheetRow(db, entityId);
    pcs.set(entityId, {
      entityId, original: row, row: { ...row }, live: await readLivePc(db, entityId, row),
      maxHp: Number(template.hp), currentHp: template.current_hp as number | null,
      carriedHpChanged: false, maxHpChanged: false, playChanged: false,
    });
  }
  return pcs;
}

function advance(value: number): number {
  if (value >= PC_LIMITS.revision) throw new ConflictError("The character revision limit has been reached.");
  return value + 1;
}

function setBinding(pc: LockedPc, binding: PcSheetRow["binding"]) {
  pc.row.binding = binding;
  pc.row.authorityInitializedAt ??= new Date();
  // A change of authority is a play change. Actual live hits use the board version.
  pc.row.playRevision = advance(pc.row.playRevision);
}

function carry(pc: LockedPc, instance: DnD5eEntityState): void {
  const play = pc.row.play ?? initialPcPlayState();
  const next: PcPlayState = {
    ...play, tempHp: instance.tempHp ?? 0, exhaustion: instance.exhaustion ?? play.exhaustion,
    conditions: lastingConditions(instance),
  };
  const maxChanged = pc.maxHp !== instance.maxHp;
  const hpChanged = maxChanged || (pc.currentHp ?? pc.maxHp) !== instance.currentHp;
  const playChanged = !samePcJson(play, next);
  if (!hpChanged && !playChanged) return;
  pc.row.carryRevision = advance(pc.row.carryRevision);
  if (hpChanged) {
    pc.currentHp = instance.currentHp;
    pc.maxHp = instance.maxHp;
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

export class PcEncounterAuthority {
  private constructor(
    private readonly pcs: Map<number, LockedPc>,
    private readonly boardId: number,
    private readonly replaced: DnD5eEncounterState | null,
    private readonly campaignActive: boolean,
    readonly originalSelection: number | null,
    public selection: number | null,
  ) {}

  static async open(
    db: SqlExecutor, boardId: number, campaign: Awaited<ReturnType<typeof lockEncounterSelection>>,
    previous: DnD5eEncounterState, additions: Iterable<number>, mayStart: boolean,
  ) {
    const replaced = mayStart && campaign.selected !== null && campaign.selected !== boardId
      ? await getSnapshot(campaign.selected, db) : null;
    const ids = [...previous.entityStates, ...(replaced?.entityStates ?? [])].map(entity => entity.templateId);
    const bound = await boundCharacterIds(db, boardId);
    if (mayStart && campaign.selected !== null && campaign.selected !== boardId) {
      bound.push(...await boundCharacterIds(db, campaign.selected));
    }
    const pcs = await lockCharacters(db, [...ids, ...additions, ...bound]);
    const authority = new PcEncounterAuthority(pcs, boardId, replaced, campaign.active, campaign.selected, campaign.selected);
    // Materialize the same legacy pair a consistent sheet read already projects. The old
    // persisted snapshot, rather than this request's draft, established that pair.
    for (const pc of pcs.values()) {
      if (pc.row.binding && !pc.live) setBinding(pc, null);
      if (!pc.row.binding && pc.live?.snapshot.id === boardId) {
        setBinding(pc, { encounterId: boardId, instanceId: pc.live.instance.instanceId });
      }
    }
    return authority;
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
      if (transfer) carry(pc, instance);
      setBinding(pc, null);
      pc.live = null;
    }
  }

  before(state: DnD5eEncounterState, event: DnD5eEncounterEvent): void {
    if (event.type === "endCombat") this.release(state, true);
    if (event.type === "removeEntity") this.release(state, true, event.values.instanceId);
    if (event.type === "resetEncounter") {
      this.release(state, false);
      if (this.selection === state.id && state.phase !== "setup") this.selection = null;
    }
  }

  after(state: DnD5eEncounterState, event: DnD5eEncounterEvent): DnD5eEncounterEvent[] {
    if (event.type === "startCombat") {
      if (this.replaced && this.selection === this.replaced.id) this.release(this.replaced, true);
      if (this.campaignActive) this.selection = state.id;
      return state.entityStates.flatMap(instance => this.claim(state, instance));
    }
    if (event.type === "resetEncounter") {
      return state.entityStates.flatMap(instance => {
        const pc = this.pcs.get(instance.templateId);
        return pc ? [this.seed(pc, instance, true)] : [];
      });
    }
    if (event.type !== "addEntity") return [];
    const instance = state.entityStates.at(-1);
    const pc = instance && this.pcs.get(instance.templateId);
    if (!instance || !pc) return [];
    const claim = state.phase === "running" ? this.claim(state, instance, true) : [];
    return claim.some(applied => applied.type === "seedPcVitals") ? claim : [this.seed(pc, instance, true), ...claim];
  }

  private claim(state: DnD5eEncounterState, instance: DnD5eEntityState, added = false): DnD5eEncounterEvent[] {
    const pc = this.pcs.get(instance.templateId);
    if (!pc || this.selection !== state.id || state.secondaryPcIds?.includes(pc.entityId) ||
        firstCopy(state, pc.entityId) !== instance) return [];
    if (pc.row.binding || pc.live) {
      return [{ type: "markSecondaryPc", values: { templateId: pc.entityId } }];
    }
    setBinding(pc, { encounterId: state.id, instanceId: instance.instanceId });
    return [this.seed(pc, instance, added || instance.pcCarryRevision !== pc.row.carryRevision)];
  }

  private seed(pc: LockedPc, instance: DnD5eEntityState, refresh: boolean): DnD5eEncounterEvent {
    const play = pc.row.play ?? initialPcPlayState();
    const now = Date.now();
    return {
      type: "seedPcVitals",
      values: {
        targetId: instance.instanceId, carryRevision: pc.row.carryRevision,
        ...(refresh ? {
          vitals: {
            maxHp: pc.maxHp, currentHp: Math.min(pc.maxHp, pc.currentHp ?? pc.maxHp), tempHp: play.tempHp,
            exhaustion: play.exhaustion,
            conditions: play.conditions.filter(condition => !hasPcConditionExpired(condition, now))
              .map(carry => ({ name: carry.name, duration: null, startedOnRound: null, carry })),
          },
        } : {}),
      },
    };
  }

  async persist(db: SqlExecutor, next?: DnD5eEncounterState): Promise<PcSheetChange[]> {
    const changes: PcSheetChange[] = [];
    for (const pc of this.pcs.values()) {
      const { row, original, entityId } = pc;
      const bindingChanged = row.playRevision !== original.playRevision;
      if (pc.carriedHpChanged) await saveCarriedHp(entityId, pc.maxHp, pc.currentHp, db);
      if (pc.maxHpChanged) await storePcBuildRevision(db, entityId, row.buildRevision);
      if (row.carryRevision !== original.carryRevision) {
        await storePcPlay(db, entityId, pc.playChanged ? row.play : null, { play: row.playRevision, carry: row.carryRevision });
      }
      if (bindingChanged) {
        await storePcBinding(db, entityId, row.binding, row.playRevision, { initialized: true });
        changes.push({ entityId, reason: "sheet" });
        continue;
      }
      if (next && row.binding?.encounterId === this.boardId && this.selection === this.boardId && pc.live) {
        const instance = next.entityStates.find(entity => entity.instanceId === row.binding?.instanceId);
        const previous = pc.live.instance;
        if (!instance) continue;
        const reason = instance.hidden !== previous.hidden || instance.inGrave !== previous.inGrave ? "sheet" :
          samePcJson(combatProjection(instance), combatProjection(previous)) &&
          samePcJson([instance.maxHp, instance.currentHp, instance.tempHp, instance.exhaustion],
            [previous.maxHp, previous.currentHp, previous.tempHp, previous.exhaustion]) ? null : "live-vitals";
        if (reason === "sheet") changes.push({ entityId, reason });
        if (reason === "live-vitals") changes.push({ entityId, reason, campaignId: pc.live.campaignId, gmOnly: instance.hidden });
      }
    }
    return changes;
  }

  /** The caller still holds the active campaign and selection locks, before delete/archive. */
  static async finalizeSelection(db: SqlExecutor, encounterId: number): Promise<PcSheetChange[]> {
    const state = await getSnapshot(encounterId, db);
    const bound = await boundCharacterIds(db, encounterId);
    const pcs = await lockCharacters(db, [...(state?.entityStates.map(entity => entity.templateId) ?? []), ...bound]);
    const authority = new PcEncounterAuthority(pcs, encounterId, null, true, encounterId, encounterId);
    if (state) authority.release(state, true);
    for (const pc of pcs.values()) {
      if (pc.row.binding?.encounterId === encounterId) setBinding(pc, null);
    }
    return authority.persist(db);
  }
}
