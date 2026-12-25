import type { LifecycleAction } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { afterPcCommit } from "src/services/encounters/dnd5e/dnd5eEncounterEngine.js";
import { lifecycleReview } from "src/services/encounters/dnd5e/lifecycle.js";
import type { CampaignSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import { ConflictError, NotFoundError } from "src/api/HttpErrors.js";
import type { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import type { SqlExecutor } from "src/db.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import dnd5eEncounterSnapshotsModel from "./dnd5eEncounterSnapshotsModel.js";

/** Stores the starting state of a new encounter. Later changes go through the encounter engine. */
async function createSnapshot(db: SqlExecutor, insertId: number, { automation, visibility }: CampaignSettings): Promise<void> {
  const snapshot: DnD5eEncounterState = {
    id: insertId,
    system: "dnd5e",
    version: 0,
    phase: "setup",
    settings: { automation, visibility },
    currentRound: 0,
    currentTurn: 0,
    initiativeOrder: [],
    nextInstanceId: 0,
    entityStates: [],
  };

  await dnd5eEncounterSnapshotsModel.createEncounterSnapshot(insertId, snapshot, db);
}

/** Pass one read snapshot, so the board, the selection and every sheet belong to the same moment. */
async function readOpeningHp(
  db: SqlExecutor, encounterId: number, campaign: Awaited<ReturnType<typeof readCampaignAndCurrentEncounter>>,
): Promise<OpeningHpReview> {
  const board = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId, db);
  if (!board) throw new NotFoundError("Encounter not found");
  if (board.phase !== "setup") throw new ConflictError("Combat has already started.");
  return PcEncounterAuthority.reviewOpeningHp(db, campaign, board);
}

type CampaignSelection = Awaited<ReturnType<typeof readCampaignAndCurrentEncounter>>;

async function readLifecycle(
  db: SqlExecutor, campaignId: number, campaign: CampaignSelection, id: number, action: LifecycleAction,
) {
  const board = await dnd5eEncounterSnapshotsModel.getSnapshot(id, db);
  if (!board) throw new NotFoundError("Encounter not found");
  const authority = await PcEncounterAuthority.previewLifecycle(db, campaign, board);
  return lifecycleReview(db, campaignId, board, authority, action);
}

/** Check and carry with the very same locked sheet rows, before the encounter is deleted. */
async function prepareDeletion(
  db: SqlExecutor, campaignId: number, campaign: CampaignSelection, id: number, review: string,
) {
  const board = await dnd5eEncounterSnapshotsModel.getSnapshot(id, db);
  if (!board) throw new NotFoundError("Encounter not found");
  const authority = await PcEncounterAuthority.open(db, campaignId, campaign, board, [], false);
  await lifecycleReview(db, campaignId, board, authority, "deleteEncounter", review);
  if (campaign.selected === id) return afterPcCommit(await authority.releaseForDeletion(db, board));
}

export default {
  readLifecycle,
  prepareDeletion,
  readOpeningHp,
  createSnapshot,
};
