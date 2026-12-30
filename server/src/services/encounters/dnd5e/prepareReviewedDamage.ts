import type { PoolConnection } from "mysql2/promise";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { linkedRecipients } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { type EncounterViewer, isInPlay, isVisibleTo } from "shared/domain/encounters/dnd5e/view.js";
import { ConflictError } from "src/api/HttpErrors.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import type { SqlExecutor } from "src/db.js";
import { readDamageDefenses } from "./damageDefenses.js";
import { prepareDamageRequest, type PreparedDamage } from "./damageRequest.js";
import { prepareMasteries } from "./monkMastery.js";

/** Said of a link whatever is wrong with it, so that it names nobody. */
export const LINK_REFUSED = "This damage is no longer due as shown. Review it and try again.";

const participant = ({ instanceId, templateId }: DnD5eEntityState) => ({ instanceId, templateId });

/**
 * The source and recipients of a hit, in the order asked, for a preview and for Apply. The caller has
 * checked that the fight runs and that a player has a combatant of their own in play. Refusals never
 * say whether a combatant is hidden, in reserve or missing.
 */
export function damageParticipants(
  viewer: EncounterViewer, members: readonly DnD5eEntityState[], sourceId: number | null, targetIds: readonly number[],
): { source: DamagePreview["source"]; recipients: DamagePreview["recipients"][number]["recipient"][] } {
  const byId = new Map(members.map(member => [member.instanceId, member]));
  const recipients = targetIds.map(id => {
    const member = byId.get(id);
    // The GM deploys a reserve member before targeting it.
    if (!member || member.inReserve || !(viewer.isGm || isInPlay(member))) {
      throw new ConflictError("A target is no longer available. Review the targets and try again.");
    }
    return participant(member);
  });
  // As with an amount-only hit, a player's source need not be their own.
  const source = sourceId === null ? null : byId.get(sourceId);
  if (source === undefined || (source && !isVisibleTo(viewer, source))) {
    throw new ConflictError("The source is no longer available. Choose it again.");
  }
  return { source: source && participant(source), recipients };
}

/**
 * Review a submitted hit against the board as it is under the encounter's locks, or refuse all of it.
 * PcEncounterAuthority has locked the campaign, then every participant's template and sheet. The caller
 * has authorized the actor. Participants and run are checked before any private defense is read.
 */
export async function prepareReviewedDamage(
  db: SqlExecutor, state: DnD5eEncounterState, viewer: { userId: number; isGm: boolean },
  campaign: { id: number; active: boolean }, request: DamageRequest,
): Promise<PreparedDamage> {
  if (!campaign.active || state.phase !== "running") throw new ConflictError("Combat is not running.");
  const targetIds = request.recipients.map(({ recipient }) => recipient.instanceId);
  const { source, recipients } = damageParticipants(viewer, state.entityStates, request.source?.instanceId ?? null, targetIds);
  const { actionSource } = request;
  if (actionSource.kind === "group") {
    // A player learns no more about a group with a hidden member than about one that is gone.
    const memberIds = state.roster?.groups.find(group => group.id === actionSource.groupId)?.memberIds ?? [];
    const members = state.entityStates.filter(member => memberIds.includes(member.instanceId));
    if (!members.some(member => !member.inReserve) || !members.every(member => isVisibleTo(viewer, member))) {
      throw new ConflictError("The source is no longer available. Choose it again.");
    }
  }
  const run = await actionModel.currentRun(state.id, db);
  const runId = run?.runId ?? null;
  if (request.encounterId !== state.id || request.runId !== runId) {
    throw new ConflictError("Combat changed. Review the hit and try again.");
  }

  // Linked damage is the GM's. A player hears no more than for any other hit that does not fit.
  if (request.link && !viewer.isGm) throw new ConflictError("The hit changed. Review it and try again.");
  if (request.link && !linkedRecipients(state.effects, state, request.link, targetIds)) throw new ConflictError(LINK_REFUSED);

  const facts = await readDamageDefenses(db, state, { ...viewer, campaignId: campaign.id }, targetIds);
  const prepared = prepareDamageRequest(request, {
    encounterId: state.id, runId, source,
    recipients: recipients.map((recipient, index) => ({ recipient, facts: facts[index] })),
  });
  // Naming the recipient or the question could disclose a defense.
  if (!prepared) throw new ConflictError("The hit changed. Review it and try again.");
  await prepareMasteries(db as PoolConnection, { ...viewer, campaignId: campaign.id }, prepared, state.effects);
  if (request.link && !prepared.hits.length) throw new ConflictError("Nobody takes damage from this hit. Change it, or record no damage this time.");
  return prepared;
}
