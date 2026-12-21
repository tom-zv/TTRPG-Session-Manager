import type { CampaignSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import { ConflictError, NotFoundError } from "src/api/HttpErrors.js";
import type { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import type { SqlExecutor } from "src/db.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import dnd5eEncounterSnapshotsModel from "./dnd5eEncounterSnapshotsModel.js";

/** Stores the starting state of a new encounter. Later changes go through the encounter engine. */
async function createSnapshot(insertId: number, { automation, visibility }: CampaignSettings): Promise<void> {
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

  await dnd5eEncounterSnapshotsModel.createEncounterSnapshot(
    insertId,
    snapshot
  );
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

export default {
  readOpeningHp,
  createSnapshot,
};
