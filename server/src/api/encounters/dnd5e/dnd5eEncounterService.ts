import type { EncounterDuplicateReview } from "shared/DTO/encounterDuplicate.js";
import { duplicateRoster, lineupOf } from "shared/domain/encounters/dnd5e/combat/duplicateRoster.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { LifecycleAction } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import { memberTemplates } from "src/api/encounters/library/libraryModel.js";
import { definition } from "src/api/encounters/library/libraryService.js";
import type { EncounterDB } from "src/api/encounters/types.js";
import type { UserDB } from "src/api/users/types.js";
import { afterPcCommit } from "src/services/encounters/dnd5e/dnd5eEncounterEngine.js";
import { lifecycleReview, reviewHash } from "src/services/encounters/dnd5e/lifecycle.js";
import type { CampaignSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import { ConflictError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import type { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import type { SqlExecutor } from "src/db.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { expandComposition } from "src/services/encounters/dnd5e/prepExpansion.js";
import dnd5eEncounterSnapshotsModel from "./dnd5eEncounterSnapshotsModel.js";

const blankSetup = (id: number, { automation, visibility }: CampaignSettings): DnD5eEncounterState => ({
  id,
  system: "dnd5e",
  version: 0,
  phase: "setup",
  settings: { automation, visibility },
  currentRound: 0,
  currentTurn: 0,
  initiativeOrder: [],
  nextInstanceId: 0,
  entityStates: [],
});

/** Stores the starting state of a new encounter. Later changes go through the encounter engine. */
async function createSnapshot(db: SqlExecutor, insertId: number, defaults: CampaignSettings): Promise<void> {
  await dnd5eEncounterSnapshotsModel.createEncounterSnapshot(insertId, blankSetup(insertId, defaults), db);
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

/** The final board of a fight that has ended. Older boards store no phase, and the one derived for them is a guess. */
async function readEnded(db: SqlExecutor, id: number): Promise<DnD5eEncounterState> {
  const phase = await dnd5eEncounterSnapshotsModel.getPhase(id, db);
  const board = await dnd5eEncounterSnapshotsModel.getSnapshot(id, db);
  if (!board) throw new NotFoundError("Encounter not found");
  if (phase !== "ended") throw new ConflictError("Only an ended fight can be duplicated.");
  return board;
}

const names = (values: readonly string[]) => [...new Set(values)].join(", ");

/** What a copy of this board would hold, and the first reason it cannot be made. `lock` holds the templates to it. */
async function projectDuplicate(db: SqlExecutor, source: EncounterDB, board: DnD5eEncounterState, lock: boolean) {
  const ids = [...new Set(board.entityStates.map(member => member.templateId))].sort((a, b) => a - b);
  const templates = ids.length ? await memberTemplates(db, source.campaign_id, ids, lock) : new Map<number, never>();
  const missing = ids.filter(id => !templates.has(id));
  // One that is gone from this campaign can still be named.
  const gone = new Map((await getCombatProfiles(missing, db)).map(({ id, name, role }) => [id, { templateName: name, role }]));
  const { parts, chosenSides, reminders, brokenLinks } = duplicateRoster(board, id => templates.get(id) ?? gone.get(id));
  // The name is the entry's own, which nobody sees here.
  const composition = (withReminders: boolean) => definition({ kind: "template", name: "Duplicate", ...parts,
    ...(withReminders && reminders.length && { reminders }) });

  function refusal() {
    const { members } = parts;
    if (!members.length) return "This fight has no combatants to copy.";
    if (members.length > 100) return `This fight has ${members.length} combatants. A copy holds up to 100.`;
    if (missing.length) return `No longer available in this campaign: ${names(missing.map(id => gone.get(id)?.templateName ?? `#${id}`))}.`;
    const pcs = members.filter(member => member.role === "pc");
    const repeated = pcs.filter((member, index) => pcs.findIndex(other => other.templateId === member.templateId) !== index);
    if (repeated.length) return `In this fight more than once: ${names(repeated.map(member => member.templateName))}. A character can be copied only once.`;
    try {
      composition(false);
    } catch (error) {
      if (error instanceof ValidationError) return "This lineup cannot be set up again as it was saved.";
      throw error;
    }
  }

  const { id: encounterId, campaign_id: campaignId, name } = source;
  const description = source.description ?? "";
  const location = source.location ?? "";
  const blocked = refusal();
  const review: EncounterDuplicateReview = {
    encounterId, campaignId, name, description, location, ...lineupOf(parts.members),
    reminders: reminders.map(({ link: _link, ...plan }) => plan),
    ...(brokenLinks.length && { remindersBlocked: `The reserves these reminders are linked to were split, joined or deployed: ${names(brokenLinks)}.` }),
    ...(blocked && { blocked }),
    // PC HP stays out: it is read when the copy is made.
    review: reviewHash({ encounterId, campaignId, version: board.version, name, description, location, parts, chosenSides, reminders, brokenLinks, missing }),
  };
  return { review, composition, chosenSides: new Set(chosenSides) };
}

/** Pass one read snapshot. */
const reviewDuplicate = async (db: SqlExecutor, source: EncounterDB) =>
  (await projectDuplicate(db, source, await readEnded(db, source.id), false)).review;

/**
 * Fills the new encounter `insertId` with the lineup of `source` and stores its board. The caller holds the campaign,
 * its selection and the source row. Characters are locked after them, before the templates. Run the result after commit.
 */
async function createDuplicate(db: SqlExecutor, user: UserDB, { source, ended, insertId, defaults, campaign, review, includeReminders }: {
  source: EncounterDB;
  ended: DnD5eEncounterState;
  insertId: number;
  defaults: CampaignSettings;
  campaign: CampaignSelection;
  review: string;
  includeReminders: boolean;
}) {
  const board: RosterState = normalizeDnD5eEncounterState(blankSetup(insertId, defaults));
  const authority = await PcEncounterAuthority.open(
    db, source.campaign_id, campaign, board, new Set(ended.entityStates.map(member => member.templateId)), false);
  const current = await projectDuplicate(db, source, ended, true);
  if (current.review.review !== review) throw new ConflictError("The fight changed. Check the lineup again.");
  const blocked = current.review.blocked ?? (includeReminders ? current.review.remindersBlocked : undefined);
  if (blocked) throw new ValidationError(blocked);

  const composition = current.composition(includeReminders);
  const { events } = await expandComposition(db, board, user, composition, authority);
  for (const event of events) DnD5eEventProcessor.applyEvent(board, event);
  // The board was empty, so its members stand in the composition's order. Whether a side was chosen is the earlier
  // fight's to say: today's party may have made the same side a default, or a default one look chosen.
  composition.members.forEach(({ key }, index) => {
    const member = board.entityStates[index];
    if (current.chosenSides.has(key)) member.affiliationSource = "explicit";
    else delete member.affiliationSource;
  });
  await dnd5eEncounterSnapshotsModel.createEncounterSnapshot(insertId, normalizeDnD5eEncounterState(board), db);
  const copies = new Map<number, number>();
  for (const { templateId } of board.entityStates) copies.set(templateId, (copies.get(templateId) ?? 0) + 1);
  await encounterModel.replaceEncounterEntities(insertId, copies, db);
  // Opening can have repaired a binding to a fight that is gone. The seeds carry the revision that raised.
  return afterPcCommit(await authority.persist(db, board));
}

export default {
  readEnded,
  reviewDuplicate,
  createDuplicate,
  readLifecycle,
  prepareDeletion,
  readOpeningHp,
  createSnapshot,
};
