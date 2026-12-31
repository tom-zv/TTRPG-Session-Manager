import type { DuplicateEncounterRequest, EncounterDuplicateReview } from "shared/DTO/encounterDuplicate.js";
import type { LifecycleAction } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { corePool, type SqlExecutor, withReadSnapshot, withTransaction } from "src/db.js";
import { lockCampaignAndCurrentEncounter, readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { notifyPcSheetCampaignChanged } from "src/api/pcSheets/pcSheetChanges.js";
import encounterModel from "./encounterModel.js";
import { EncounterDB, EncounterSummaryDB, encounterUpdateDataDB, EncounterInsertData } from "./types.js";
import { dnd5eEncounterDbToDomainDetails } from "src/api/encounters/dnd5e/dnd5eEncounterTransformer.js";
import { AnySystemEncounterDetails, SystemType } from "shared/domain/encounters/coreEncounter.js";
import dnd5eEncounterService from "./dnd5e/dnd5eEncounterService.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { NotFoundError } from "src/api/HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { CurrentEncounterDTO, PastEncounterDTO } from "shared/DTO/campaigns/types.js";
import { currentEncounterToDto, pastEncounterToDto } from "src/api/campaigns/campaignTransformer.js";
import { listEndedEncounters, listEncounterSummaries } from "src/services/encounters/encounterSystems.js";

export const ENCOUNTER_NOT_FOUND = "Encounter not found";

/** Adds the row alone. Its board has to follow in the same transaction. */
async function insertRow(data: EncounterInsertData, db: SqlExecutor): Promise<number> {
  const insertId = await encounterModel.insertEncounter(data, db);
  if (!insertId) throw new Error("Failed to insert encounter");
  return insertId;
}

/** Create an encounter in `data.campaign_id`, which must exist. */
async function insertEncounter(system: SystemType, data: EncounterInsertData, creator: Pick<UserDB, "id" | "is_gm">): Promise<number> {
  await campaignService.assertCampaignAccess(creator, data.campaign_id);
  if (system !== "dnd5e") throw new Error(`Unsupported system: ${system}`);

  return withTransaction(corePool, async db => {
    // Lock the active campaign and its defaults before an archive or settings change can race creation.
    const defaults = await campaignService.getAutomation(data.campaign_id, db);
    const insertId = await insertRow(data, db);
    await dnd5eEncounterService.createSnapshot(db, insertId, defaults);
    return insertId;
  }, "READ COMMITTED");
}

/** One campaign's encounters, for a user who can reach that campaign. */
async function getCampaignEncountersBySystem(
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number,
  system: SystemType
): Promise<EncounterSummaryDB[]> {
  await campaignService.assertCampaignAccess(user, campaignId);
  const summaries = await listEncounterSummaries(system, campaignId, corePool);
  await campaignService.assertCampaignAccess(user, campaignId);
  return summaries;
}

/**
 * A direct read of one encounter, scoped to the campaign the caller has selected. An encounter of
 * another campaign answers like a missing one, so a stale or edited URL never shows it as part of
 * the selected campaign.
 */
async function getCampaignEncounterDetails(
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number,
  encounterId: number
): Promise<AnySystemEncounterDetails> {
  await campaignService.assertCampaignAccess(user, campaignId);
  const encounterDb = await encounterModel.getEncounterDetailsById(encounterId);

  if (!encounterDb || encounterDb.campaign_id !== campaignId) {
    throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  }

  switch (encounterDb.system) {
    case "dnd5e":
      return dnd5eEncounterDbToDomainDetails(encounterDb);
    default:
      throw new Error(`Unsupported system: ${encounterDb.system}`);
  }
}

/**
 * The starting HP a GM reviews before Start, for an encounter in setup in the selected campaign.
 * Reading claims nothing, so Start checks the reviewed values again under its locks.
 */
async function getOpeningHp(
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number,
  encounterId: number
): Promise<OpeningHpReview> {
  await campaignService.assertCampaignAccess(user, campaignId);
  const review = await withReadSnapshot(corePool, async (db) => {
    const encounter = await encounterModel.getEncounterDetailsById(encounterId, db);
    if (!encounter || encounter.campaign_id !== campaignId) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    return dnd5eEncounterService.readOpeningHp(db, encounterId, await readCampaignAndCurrentEncounter(db, campaignId));
  });
  // The snapshot cannot see a campaign archived while it was read.
  await campaignService.assertCampaignAccess(user, campaignId);
  return review;
}

async function getLifecycleReview(
  user: Pick<UserDB, "id" | "is_gm">, campaignId: number, id: number, action: LifecycleAction,
) {
  await campaignService.assertCampaignAccess(user, campaignId);
  // Also orders a reconciliation read behind a command whose reply was lost.
  const result = await encounterRequestQueue.enqueue(id, () => withReadSnapshot(corePool, async db => {
    const campaign = await readCampaignAndCurrentEncounter(db, campaignId);
    if (!campaign.active) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    return dnd5eEncounterService.readLifecycle(db, campaignId, campaign, id, action);
  }));
  await campaignService.assertCampaignAccess(user, campaignId);
  return result;
}

async function readDuplicateSource(db: SqlExecutor, campaignId: number, id: number, lock: boolean): Promise<EncounterDB> {
  const source = await encounterModel.getEncounterDetailsById(id, db, lock);
  if (!source || source.campaign_id !== campaignId || source.system !== "dnd5e") throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  return source;
}

/** What a duplicate of this ended fight would bring. Writes nothing. */
async function getDuplicateReview(
  user: Pick<UserDB, "id" | "is_gm">, campaignId: number, id: number,
): Promise<EncounterDuplicateReview> {
  await campaignService.assertCampaignAccess(user, campaignId);
  // Behind a change of the fight that is still being saved.
  const review = await encounterRequestQueue.enqueue(id, () => withReadSnapshot(corePool, async db =>
    dnd5eEncounterService.reviewDuplicate(db, await readDuplicateSource(db, campaignId, id, false))));
  await campaignService.assertCampaignAccess(user, campaignId);
  return review;
}

/**
 * Set the lineup of an ended fight up again as a new encounter of its campaign. The fight, the players' selection and
 * every character's vitals stay as they are.
 */
async function duplicateEncounter(
  user: UserDB, sourceId: number, { campaignId, name, review, includeReminders }: DuplicateEncounterRequest,
): Promise<number> {
  const systemId = await encounterModel.getSystemId("dnd5e");
  const { insertId, publish } = await encounterRequestQueue.enqueue(sourceId, () => withTransaction(corePool, async db => {
    // Deleting locks characters before the encounter row, and this locks them after it. The campaign row, which both
    // lock first, keeps the two apart. Never take either without it.
    const campaign = await lockCampaignAndCurrentEncounter(db, campaignId);
    const defaults = await campaignService.getAutomation(campaignId, db);
    const source = await readDuplicateSource(db, campaignId, sourceId, true);
    const ended = await dnd5eEncounterService.readEnded(db, sourceId);
    const newId = await insertRow({
      system_id: systemId, campaign_id: campaignId, name, description: source.description, location: source.location, gm_notes: [],
    }, db);
    return { insertId: newId, publish: await dnd5eEncounterService.createDuplicate(
      db, user, { source, ended, insertId: newId, defaults, campaign, review, includeReminders }) };
  }, "READ COMMITTED"));
  publish?.();
  return insertId;
}

async function updateEncounter(
  id: number,
  data: encounterUpdateDataDB
): Promise<EncounterDB> {
  // True for every row that exists, also when the values it already had are saved again.
  if (!(await encounterModel.updateEncounter(id, data))) throw new NotFoundError(ENCOUNTER_NOT_FOUND);

  const updatedEncounterDb = await encounterModel.getEncounterDetailsById(id);
  // Another GM can delete it between the two statements.
  if (!updatedEncounterDb) throw new NotFoundError(ENCOUNTER_NOT_FOUND);

  if (data.name !== undefined) notifyPcSheetCampaignChanged(updatedEncounterDb.campaign_id);
  return updatedEncounterDb;
}

/**
 * Delete an encounter; returns its campaign. Deleting the campaign's current encounter clears the
 * selection through the cascade on `core.campaign_current_encounters`; any other one leaves it.
 */
async function deleteEncounter(id: number, confirmation: { campaignId: number; review: string }): Promise<{ campaignId: number }> {
  // Queued behind any request in progress, so a running engine cannot store state for a deleted row.
  return encounterRequestQueue.enqueue(id, async () => {
    const encounter = await encounterModel.getEncounterDetailsById(id);
    if (!encounter) throw new NotFoundError(`Encounter with ID ${id} not found`);
    const afterCommit = await withTransaction(corePool, async db => {
      const campaign = await lockCampaignAndCurrentEncounter(db, encounter.campaign_id);
      if (!campaign.active || confirmation.campaignId !== encounter.campaign_id) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
      const publish = await dnd5eEncounterService.prepareDeletion(db, encounter.campaign_id, campaign, id, confirmation.review);
      if (!(await encounterModel.deleteEncounter(id, db))) throw new NotFoundError(`Encounter with ID ${id} not found`);
      return publish;
    }, "READ COMMITTED");

    encounterEngineManager.discardEngine(id);
    afterCommit?.();
    return { campaignId: encounter.campaign_id };
  });
}

/**
 * The encounter a campaign's players are shown, for a user who can reach that campaign. GM notes
 * are never part of it.
 */
async function getCurrentEncounter(
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number
): Promise<CurrentEncounterDTO | null> {
  await campaignService.assertCampaignAccess(user, campaignId);
  // Replacing a board and deleting the old one between reads must never look like waiting.
  const current = await withReadSnapshot(corePool, async (db) => {
    const encounterId = await currentEncounterModel.getCurrentEncounterId(campaignId, db);
    if (encounterId === null) return null;
    const encounter = await encounterModel.getEncounterDetailsById(encounterId, db);
    if (!encounter || encounter.campaign_id !== campaignId) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    return currentEncounterToDto(encounter);
  });
  await campaignService.assertCampaignAccess(user, campaignId);
  return current;
}

/**
 * A campaign's history: its encounters whose combat has ended, by the stored phase, latest End
 * first. The status label cannot put prep here. GM notes are never part of it.
 */
async function getEncounterHistory(
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number
): Promise<PastEncounterDTO[]> {
  await campaignService.assertCampaignAccess(user, campaignId);
  const history = await withReadSnapshot(corePool, async (db) => {
    const ended = await listEndedEncounters(campaignId, db);
    const rows = await encounterModel.getEncounterDetailsByIds(ended.map(({ encounterId }) => encounterId), db);
    const details = new Map(rows.map((row) => [row.id, row]));
    return ended.flatMap((run) => {
      const encounterDb = details.get(run.encounterId);
      return encounterDb ? [pastEncounterToDto(encounterDb, run)] : [];
    });
  });
  // The snapshot cannot see access that ended while it was read.
  await campaignService.assertCampaignAccess(user, campaignId);
  return history;
}

async function getSystemId(systemName: SystemType): Promise<number> {
  return encounterModel.getSystemId(systemName);
}

export default {
  insertEncounter,
  getCampaignEncountersBySystem,
  getCampaignEncounterDetails,
  getOpeningHp,
  getLifecycleReview,
  getDuplicateReview,
  duplicateEncounter,
  updateEncounter,
  deleteEncounter,
  getCurrentEncounter,
  getEncounterHistory,
  getSystemId,
};
