import { createHash } from "node:crypto";
import type { LifecycleAction, LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { ConflictError, NotFoundError } from "src/api/HttpErrors.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import type { SqlExecutor } from "src/db.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";

// MySQL JSON can reorder the fields of a condition relative to the loaded engine.
function ordered(_key: string, value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : value;
}

/** Read on one snapshot, or with the campaign, selection and PC locks already held. */
export async function lifecycleReview(
  db: SqlExecutor, campaignId: number, board: DnD5eEncounterState, authority: PcEncounterAuthority,
  action: LifecycleAction, expected?: string,
): Promise<LifecycleReview> {
  const { id: encounterId, phase } = board;
  const lock = expected !== undefined;
  const details = await encounterModel.getEncounterDetailsById(encounterId, db, lock);
  if (!details || details.campaign_id !== campaignId || details.system !== "dnd5e") throw new NotFoundError("Encounter not found");
  if ((action === "endCombat" && phase !== "running") || (action === "resetEncounter" && phase === "setup")) {
    throw new ConflictError("Combat changed. Check the board before continuing.");
  }
  const selection = authority.originalSelection;
  const current = selection === encounterId ? details : selection === null ? null :
    await encounterModel.getEncounterDetailsById(selection, db, lock);
  if (selection !== null && current?.campaign_id !== campaignId) throw new ConflictError("Check the current board.");
  const selected = current && { id: current.id, name: current.name };
  const run = await actionModel.currentRun(encounterId, db);
  const { sheets, seeds } = authority.lifecycleFacts(board);
  const profiles = await getCombatProfiles(sheets.map(sheet => sheet.entityId), db);
  for (const sheet of sheets) {
    sheet.name = profiles.find(profile => profile.id === sheet.entityId)?.name ?? (sheet.name || `PC #${sheet.entityId}`);
  }
  const facts = { campaignId, encounterId, name: details.name, action, phase, runId: run?.runId ?? null, selected, sheets };
  // End ignores pending prompts, turn actions and other changes that do not alter its consequences.
  // The first recorded prompt on a legacy board can create a history ID without a new Start.
  const legacyEnd = action === "endCombat" && await actionModel.currentStartVersion(encounterId, db) === null;
  const review = createHash("sha256").update(JSON.stringify({
    ...facts,
    runId: legacyEnd ? null : facts.runId,
    version: action === "endCombat" ? undefined : board.version,
    notes: action === "deleteEncounter" ? details.gm_notes : undefined,
    seeds: action === "resetEncounter" ? seeds : undefined,
  }, ordered)).digest("hex");
  if (lock && review !== expected) throw new ConflictError("Consequences changed. Review them again.");
  return { ...facts, review };
}
