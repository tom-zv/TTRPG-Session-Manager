import type { PoolConnection } from "mysql2/promise";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnOccurrence } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { lockCampaignMembership } from "src/api/campaigns/campaignModel.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { readPoolStands } from "src/api/pcSheets/pcReactionUse.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";
import { PcEncounterAuthority } from "../pcEncounterAuthority.js";
import type { ActionParticipant, ActionRecord } from "./actionRecord.js";
import { planReversal, type ReversalPreview } from "./planReversal.js";
import { druidStands, sheetPayments } from "./druidHistory.js";
import { masteryPayments, monkBoardStands } from "./monkHistory.js";

function participantsOf(actions: ActionRecord[]) {
  const participants = new Map<number, ActionParticipant>();
  for (const action of actions) {
    for (const participant of action.participants) {
      if (!participants.get(participant.instanceId)?.hidden) participants.set(participant.instanceId, participant);
    }
  }
  return [...participants.values()];
}

/** The templates of the combatants that a reversal of these actions would put back on the board. */
export function templatesBroughtBack(
  history: readonly ActionRecord[], { kind, targets }: Pick<ReversalPreview, "kind" | "targets">,
) {
  const requested = new Set(targets.map(target => target.operationId));
  const additions = new Set<number>();
  for (const action of history) {
    if (!requested.has(action.operationId)) continue;
    for (const change of action.changes) {
      if (change.scope !== "entity") continue;
      if (kind === "redo" && !change.before) additions.add(change.after.templateId);
      if (kind !== "redo" && !change.after) additions.add(change.before.templateId);
    }
  }
  return additions;
}

/** Run inside the engine's queued snapshot transaction, before applying any events.
 * The engine applies only restore, saves the draft and membership, then calls append
 * with its new operation and persists pcAuthority in the same transaction. */
export async function prepareReversal(
  transaction: SqlExecutor, state: DnD5eEncounterState, user: UserDB, expected: ReversalPreview,
) {
  const encounter = await encounterModel.getEncounterDetailsById(state.id, transaction);
  if (!encounter || encounter.system !== "dnd5e") return { ok: false, reason: "forbidden" } as const;
  const campaignId = encounter.campaign_id;
  const campaign = await lockCampaignAndCurrentEncounter(transaction, campaignId);
  if (!campaign.active) return { ok: false, reason: "forbidden" } as const;
  const isGm = Boolean(user.is_gm);
  const isCurrentMember = !isGm && campaign.selected === state.id &&
    await lockCampaignMembership(transaction, campaignId, user.id);
  if (!isGm && !isCurrentMember) return { ok: false, reason: "forbidden" } as const;

  const run = await actionModel.currentRun(state.id, transaction);
  if (!run || run.runId !== expected.runId || expected.encounterId !== state.id || (isGm && expected.version !== state.version)) {
    return { ok: false, reason: "stale" } as const;
  }
  const history = await actionModel.listAfter(run, 0, transaction);
  // Include absent members in the same ordered lock pass as the current roster.
  // Only stored actions supply template IDs. The planner checks the exact target list below.
  const requested = new Set(expected.targets.map(target => target.operationId));
  const additions = templatesBroughtBack(history, expected);
  const pcAuthority = await PcEncounterAuthority.open(transaction, campaignId, campaign, state, additions, false);
  const templateIds = new Set([...state.entityStates.map(entity => entity.templateId), ...additions]);
  const profiles = await getCombatProfiles([...templateIds], transaction);
  const bindings = pcAuthority.historyFacts(run, null, new Set(state.entityStates.map(entity => entity.instanceId)));
  // Whether the sheet may be read is asked now, not when the correction was reviewed.
  // The same reading as the review's, so a pool that is gone from the sheet is gone here too, though its count is still stored.
  const sheets = new Map<number, Awaited<ReturnType<typeof readPoolStands>>>();
  const selected = history.filter(action => requested.has(action.operationId));
  // A named reaction can hold a private casting decision or Monk change with no pool payment.
  const read = selected.flatMap(action => [
    ...sheetPayments(action).map(payment => payment.entityId),
    ...masteryPayments(action).map(payment => payment.entityId),
    ...action.sheetUse?.artificer || action.sheetUse?.monk ? [action.sheetUse.entityId] : [],
  ]);
  for (const entityId of read) {
    if (sheets.has(entityId)) continue;
    sheets.set(entityId, await readPoolStands(transaction as PoolConnection, entityId, { isGm, userId: user.id, campaignId }, true));
  }
  const plan = planReversal({
    ...run, state, history, bindings, druids: await druidStands(transaction, selected, true),
    mayReadCast: entityId => !!sheets.get(entityId),
    boardMonks: await monkBoardStands(transaction, selected, true),
    monkOf: entityId => sheets.get(entityId)?.monk,
    poolOf: (entityId, poolId) => {
      const stands = sheets.get(entityId);
      return stands ? stands.pools.get(poolId) ?? null : undefined;
    },
    profilesByTemplateId: new Map(profiles.map(profile => [profile.id, profile])),
    viewer: { userId: user.id, isGm, isCurrentMember },
  }, expected);
  if (!plan.ok) return plan;
  if (!await actionModel.canRestoreTemplates(campaignId, additions, transaction)) {
    return { ok: false, reason: "mismatch" } as const;
  }

  // Together with the marks, in this transaction. Nothing may be refused after this. Once per character: a second write
  // would start from the locked counts again and take back the first.
  const redo = plan.preview.kind === "redo";
  const sequence = redo ? plan.targets : [...plan.targets].reverse();
  // One field can be spent per binding. Its recipient need not be the attacker or pay a pool.
  const fields = new Map(sequence.flatMap(action => action.artificerFields ?? [])
    .filter(field => pcAuthority.isBound(field.entityId, field.instanceId)).map(field => [field.entityId, field]));
  for (const entityId of new Set([...plan.pools.keys(), ...sheets.keys(), ...fields.keys(), ...plan.druids.keys(), ...plan.monks.keys()])) {
    const kept = plan.preview.kept?.some(pool => pool.entityId === entityId);
    const reactions = kept ? [] : sequence.flatMap(({ sheetUse }) =>
      sheetUse?.entityId === entityId && sheetUse.artificer ? [sheetUse.artificer] : []);
    const stands = plan.pools.get(entityId);
    const field = fields.get(entityId);
    const druid = plan.druids.get(entityId);
    // Null removes the Monk state, so only an absent entry means no change.
    const monk = plan.monks.get(entityId);
    if (!stands && !reactions.length && !field && !druid && monk === undefined) continue;
    await pcAuthority.restorePools(transaction, entityId, stands ?? new Map(), {
      redo,
      ...((reactions.length || field) && { artificer: { ...(reactions.length && { reactions }), ...(field && { field }) } }),
      ...(druid && { druid }),
      ...(monk !== undefined && { monk }),
    });
  }

  const { kind, targets, kept, version, runId } = plan.preview;
  const versions = new Set(plan.statistics.map(row => row.operationVersion));
  const originals = history.filter(action => versions.has(action.version));
  const participants = participantsOf(originals);
  const involved = new Set(participants.map(participant => participant.instanceId));
  const { currentRound: round, currentTurn: turnIndex } = state;
  const turn = turnOccurrence(rosterState(state));
  let visibility = state.settings.visibility;
  for (const action of originals) {
    if (action.visibility.monsterHp === "hidden" || visibility.monsterHp === "exact") visibility = action.visibility;
  }

  async function append(operation: EncounterOperation) {
    if (operation.encounterId !== state.id || operation.version !== version + 1) throw new Error("Stale reversal operation");
    // Reversal links identify the original slices. Never derive another hit or heal.
    await actionModel.append({
      ...operation, runId, schemaVersion: 1, actorUserId: user.id, source: isGm ? "gm" : "player",
      kind, round, turnIndex, ...(turn?.id != null && { occurrence: { id: turn.id, slotId: turn.slot.id } }), visibility, participants, reversal: { kind, targets, ...(kept && { kept }) },
      pcAuthority: bindings.filter(binding => involved.has(binding.instanceId)),
      changes: [], readKeys: [], writeKeys: [],
    }, transaction);
  }
  return { ok: true as const, restore: plan.restore, pcAuthority, append };
}
