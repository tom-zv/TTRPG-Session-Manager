import type { SqlExecutor } from "src/db.js";
import type { EncounterPhase, SystemType } from "shared/domain/encounters/coreEncounter.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import type { EncounterSummaryDB } from "src/api/encounters/types.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { DnD5eEncounterEngine } from "./dnd5e/dnd5eEncounterEngine.js";
import type { IEncounterEngine } from "./encounterEngine.js";

export class EncounterNotFoundError extends Error {
  constructor(encounterId: number) {
    super(`Encounter ${encounterId} not found`);
    this.name = "EncounterNotFoundError";
  }
}

/** An encounter whose combat has ended. The run and End time are null when they were not recorded. */
export interface EndedEncounter {
  encounterId: number;
  runId: string | null;
  endedAt: string | null;
}

/** What the generic layers need from a game system. A new system is one entry here. */
type EncounterSystem = {
  /** Builds an engine from the stored state, or returns null when the encounter has none. */
  loadEngine(encounterId: number, campaignId: number): Promise<IEncounterEngine | null>;
  /** The stored combat phase, or null without stored state. */
  readPhase(encounterId: number): Promise<EncounterPhase | null>;
  listSummaries(campaignId: number, db: SqlExecutor): Promise<EncounterSummaryDB[]>;
  /** A campaign's encounters of this system whose combat has ended, in any order. */
  listEndedEncounters(campaignId: number, db: SqlExecutor): Promise<EndedEncounter[]>;
  /** Which of these entities stand on a board of this system that the player may join. */
  listJoinableTemplateIds(userId: number, entityIds: readonly number[]): Promise<number[]>;
  /** Finalize system state in the transaction and optionally return work to run after commit. */
  releaseCurrentEncounter(db: SqlExecutor, encounterId: number): Promise<(() => void) | undefined>;
};

const ENCOUNTER_SYSTEMS: Record<SystemType, EncounterSystem> = {
  dnd5e: {
    async loadEngine(encounterId, campaignId) {
      const state = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
      return state ? new DnD5eEncounterEngine(state, campaignId) : null;
    },
    releaseCurrentEncounter: (db, encounterId) => DnD5eEncounterEngine.releaseCurrentEncounter(db, encounterId),
    readPhase: (encounterId) => dnd5eEncounterSnapshotsModel.getPhase(encounterId),
    listSummaries: (campaignId, db) => dnd5eEncounterSnapshotsModel.getCampaignSummaries(campaignId, db),
    listJoinableTemplateIds: (userId, entityIds) => dnd5eEncounterSnapshotsModel.listJoinableTemplateIds(userId, entityIds),
    async listEndedEncounters(campaignId, db) {
      const ids = await dnd5eEncounterSnapshotsModel.getEndedEncounterIds(campaignId, db);
      const completions = new Map((await actionModel.listCompletions(ids, db)).map((run) => [run.encounterId, run]));
      return ids.map((encounterId) => completions.get(encounterId) ?? { encounterId, runId: null, endedAt: null });
    },
  },
};

/** The game system comes from the stored encounter, never from the client. */
export async function loadEncounterEngine(encounterId: number): Promise<IEncounterEngine> {
  const details = await encounterModel.getEncounterDetailsById(encounterId);
  const engine = details ? await ENCOUNTER_SYSTEMS[details.system]?.loadEngine(encounterId, details.campaign_id) : null;
  if (!engine) throw new EncounterNotFoundError(encounterId);
  return engine;
}

export function listEncounterSummaries(system: SystemType, campaignId: number, db: SqlExecutor): Promise<EncounterSummaryDB[]> {
  return ENCOUNTER_SYSTEMS[system].listSummaries(campaignId, db);
}

export function listJoinableTemplateIds(system: SystemType, userId: number, entityIds: readonly number[]): Promise<number[]> {
  return ENCOUNTER_SYSTEMS[system].listJoinableTemplateIds(userId, entityIds);
}

/** The stored combat phase of an encounter of any system, or null when it has none. */
export async function readEncounterPhase(encounterId: number, system: SystemType): Promise<EncounterPhase | null> {
  return (await ENCOUNTER_SYSTEMS[system]?.readPhase(encounterId)) ?? null;
}

/**
 * The campaign's encounters whose combat has ended (the stored phase decides), for every system:
 * latest End first, then those without an End time. Ties go to the newest encounter. Pass one read
 * snapshot as `db`, so a phase is never paired with another run's End.
 */
export async function listEndedEncounters(campaignId: number, db: SqlExecutor): Promise<EndedEncounter[]> {
  const ended: EndedEncounter[] = [];
  for (const system of Object.values(ENCOUNTER_SYSTEMS)) ended.push(...await system.listEndedEncounters(campaignId, db));
  return ended.sort((a, b) => {
    if (a.endedAt === null || b.endedAt === null) {
      return Number(a.endedAt === null) - Number(b.endedAt === null) || b.encounterId - a.encounterId;
    }
    return Date.parse(b.endedAt) - Date.parse(a.endedAt) || b.encounterId - a.encounterId;
  });
}

export async function releaseCurrentEncounter(db: SqlExecutor, encounterId: number): Promise<(() => void) | undefined> {
  const details = await encounterModel.getEncounterDetailsById(encounterId, db);
  return details ? ENCOUNTER_SYSTEMS[details.system].releaseCurrentEncounter(db, encounterId) : undefined;
}
