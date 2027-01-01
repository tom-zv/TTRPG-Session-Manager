import type { EncounterReactions } from "shared/DTO/pcSheets/reactions.js";
import type { EncounterNumbers } from "shared/DTO/encounterNumbers.js";
import { readRosterNumbers } from "src/services/encounters/dnd5e/damageDefenses.js";
import { NotFoundError } from "src/api/HttpErrors.js";
import { canRead, type PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { readNamedReactions } from "src/api/pcSheets/pcSheetService.js";
import type { UserDB } from "src/api/users/types.js";
import { dnd5ePool, type SqlExecutor, withReadSnapshot } from "src/db.js";
import encounterModel from "../encounterModel.js";
import { ENCOUNTER_NOT_FOUND } from "../encounterService.js";
import { readAccess } from "../history/actionReadModel.js";
import { getSnapshot } from "./dnd5eEncounterSnapshotsModel.js";

interface BoardRequest {
  user: Pick<UserDB, "id" | "is_gm">;
  campaignId: number;
  encounterId: number;
}

/** A GM on any board; a player only on the one their campaign is shown. */
async function assertBoardAccess(db: SqlExecutor, { user, campaignId, encounterId }: BoardRequest) {
  const encounter = await encounterModel.getEncounterDetailsById(encounterId, db);
  if (!encounter || encounter.system !== "dnd5e" || encounter.campaign_id !== campaignId) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  const access = await readAccess(db, encounterId, user.id);
  if (!access?.active || (!user.is_gm && !(access.member && access.current))) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
}

/**
 * The named reactions of the fight's characters, each only for a viewer who may read that sheet. A character left
 * out is not mentioned. Access is read again afterwards: the snapshot cannot see a grant that ended meanwhile.
 */
async function readReactions(request: BoardRequest): Promise<EncounterReactions> {
  const { user, campaignId, encounterId } = request;
  const viewer: PcSheetViewer = { isGm: Boolean(user.is_gm), userId: user.id, campaignId };
  const characters = await withReadSnapshot(dnd5ePool, async db => {
    await assertBoardAccess(db, request);
    const board = await getSnapshot(encounterId, db);
    if (!board) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    return readNamedReactions(db, [...new Set(board.entityStates.map(member => member.templateId))], viewer);
  });
  return withReadSnapshot(dnd5ePool, async db => {
    await assertBoardAccess(db, request);
    const readable: typeof characters = [];
    for (const character of characters) if (await canRead(db, character.entityId, viewer)) readable.push(character);
    return { characters: readable };
  });
}

async function readNumbers(request: BoardRequest): Promise<EncounterNumbers> {
  const { user, campaignId, encounterId } = request;
  return withReadSnapshot(dnd5ePool, async db => {
    await assertBoardAccess(db, request);
    const board = await getSnapshot(encounterId, db);
    if (!board) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    return readRosterNumbers(db, board, { isGm: Boolean(user.is_gm), userId: user.id, campaignId });
  });
}

export default { readReactions, readNumbers };
