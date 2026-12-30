import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { controlsEntity, hasControlledCombatant, hpDisplayFor, isInPlay, type ActingContext } from "shared/domain/encounters/dnd5e/view.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { ConflictError, HttpError, NotFoundError } from "src/api/HttpErrors.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { hasSheetScope } from "src/api/pcSheets/pcSheetModel.js";
import type { UserDB } from "src/api/users/types.js";
import { corePool, type SqlExecutor, withReadSnapshot } from "src/db.js";
import { readDamageDefenses } from "src/services/encounters/dnd5e/damageDefenses.js";
import { damageParticipants } from "src/services/encounters/dnd5e/prepareReviewedDamage.js";
import { readRelentlessHunters } from "src/services/encounters/dnd5e/rangerFocus.js";
import { readMasteries } from "src/services/encounters/dnd5e/monkMastery.js";
import encounterModel from "../encounterModel.js";
import { ENCOUNTER_NOT_FOUND } from "../encounterService.js";
import { readAccess } from "../history/actionReadModel.js";
import { getSnapshot } from "./dnd5eEncounterSnapshotsModel.js";

export interface DamagePreviewRequest {
  user: Pick<UserDB, "id" | "is_gm">;
  campaignId: number;
  encounterId: number;
  /** Null is a deliberate choice of no combatant as source. */
  sourceId: number | null;
  /** Distinct instance IDs. */
  targetIds: readonly number[];
}

/** The fight this viewer may act in, or a refusal. A player only has the board their campaign is shown. */
async function runningFight(db: SqlExecutor, { user, encounterId }: DamagePreviewRequest) {
  const access = await readAccess(db, encounterId, user.id);
  if (!access?.active || (!user.is_gm && !(access.member && access.current))) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  if (access.phase !== "running") throw new ConflictError("Combat is not running.");
  return { runId: access.runId };
}

/** The board and what this viewer may do on it. A player needs a combatant of their own in play. */
async function actingBoard(db: SqlExecutor, { user, encounterId }: DamagePreviewRequest) {
  const board = await getSnapshot(encounterId, db);
  if (!board) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  const viewer = { userId: user.id, isGm: Boolean(user.is_gm) };
  const profiles = viewer.isGm ? [] : await getCombatProfiles([...new Set(board.entityStates.map(member => member.templateId))], db);
  const byId = new Map(profiles.map(profile => [profile.id, profile]));
  const context: ActingContext<DnD5eEntityState> = {
    isGm: viewer.isGm,
    running: board.phase === "running",
    controls: ({ templateId }) => controlsEntity(viewer, byId.get(templateId) ?? {}),
    hpDisplay: ({ templateId }) => {
      const profile = byId.get(templateId);
      return profile ? hpDisplayFor(viewer, profile, board.settings) : "hidden";
    },
  };
  if (!viewer.isGm && !hasControlledCombatant(context, board.entityStates)) {
    throw new HttpError(403, "You have no combatant in play.");
  }
  return { board, viewer };
}

/**
 * The damage rules of each recipient as this viewer may use them, with what a later check needs to
 * tell whether the hit is still the one reviewed. Reads one moment, then checks that the viewer
 * still has access. Takes no lock and records nothing.
 *
 * A recipient must be one the viewer could damage now. Refusals never say whether a combatant is
 * hidden, in reserve or missing.
 */
async function readDamagePreview(request: DamagePreviewRequest): Promise<DamagePreview> {
  const { user, campaignId, encounterId, sourceId, targetIds } = request;
  const preview = await withReadSnapshot(corePool, async (db): Promise<DamagePreview> => {
    const encounter = await encounterModel.getEncounterDetailsById(encounterId, db);
    if (!encounter || encounter.system !== "dnd5e" || encounter.campaign_id !== campaignId) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    const { runId } = await runningFight(db, request);
    const { board, viewer } = await actingBoard(db, request);
    const { source, recipients } = damageParticipants(viewer, board.entityStates, sourceId, targetIds);
    const reader = { isGm: viewer.isGm, userId: user.id, campaignId };
    const facts = await readDamageDefenses(db, board, reader, targetIds);
    const rows: DamagePreview["recipients"] = recipients.map((recipient, index) => ({ recipient, facts: facts[index] }));
    const masteries = await readMasteries(db, reader, encounterId, rows, board.effects);
    const relentless = await readRelentlessHunters(db, board);
    for (const row of rows) {
      if (row.facts.status === "known" && relentless.has(row.recipient.instanceId)) row.keepsConcentration = true;
      const mastery = masteries.get(row.recipient.instanceId);
      if (mastery) row.masteryOffer = mastery.offer;
    }
    return {
      encounterId, runId, version: board.version, source,
      recipients: rows,
    };
  });
  // The snapshot cannot see access that ended, or a fight that was reset, while it was read.
  await withReadSnapshot(corePool, db => assertStillReadable(db, request, preview));
  return preview;
}

/**
 * Refuses a preview whose viewer could no longer read it. Losing control or party placement moves
 * neither the board version nor the run, so a player's own characters are checked again.
 * Changed HP or defenses do not refuse it: Apply reads those afresh.
 */
async function assertStillReadable(db: SqlExecutor, request: DamagePreviewRequest, { runId, recipients }: DamagePreview) {
  const { user, campaignId } = request;
  if ((await runningFight(db, request)).runId !== runId) throw new ConflictError("Combat changed. Review the hit and try again.");
  if (user.is_gm) return;

  const { board } = await actingBoard(db, request);
  const inPlay = new Set(board.entityStates.filter(isInPlay).map(member => member.instanceId));
  const disclosed = recipients.filter(({ facts }) => facts.status !== "settled").map(({ recipient }) => recipient);
  let readable = disclosed.every(({ instanceId }) => inPlay.has(instanceId));
  for (const templateId of new Set(disclosed.map(recipient => recipient.templateId))) {
    readable &&= await hasSheetScope(db, templateId, { isGm: false, userId: user.id, campaignId });
  }
  if (!readable) throw new ConflictError("Access to a target changed. Review the targets and try again.");
}

export default { readDamagePreview };
