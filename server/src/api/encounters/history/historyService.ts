import type {
  EncounterHistory, HistoryCursor, HistoryEntry, HistorySummary, RewindPreview,
} from "shared/DTO/encounterHistory.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { isEntityEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { hpDisplayFor, isVisibleTo } from "shared/domain/encounters/dnd5e/view.js";
import { corePool, withTransaction } from "src/db.js";
import { HttpError, NotFoundError } from "src/api/HttpErrors.js";
import { lockCampaignMembership } from "src/api/campaigns/campaignModel.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { UserDB } from "src/api/users/types.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import type { ActionRecord } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { previewReversal, type ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { getSnapshot } from "../dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "../encounterModel.js";
import { ENCOUNTER_NOT_FOUND } from "../encounterService.js";
import actionModel from "./actionModel.js";
import { readBindings } from "./actionReadModel.js";

interface Scope {
  user: Pick<UserDB, "id" | "is_gm">;
  system: SystemType;
  encounterId: number;
}

async function readBoard({ user, system, encounterId }: Scope) {
  const encounter = await encounterModel.getEncounterDetailsById(encounterId);
  if (!encounter || encounter.system !== system) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  const campaignId = encounter.campaign_id;
  return withTransaction(corePool, async db => {
    const { active, selected } = await lockCampaignAndCurrentEncounter(db, campaignId);
    if (!active || (!user.is_gm && !await lockCampaignMembership(db, campaignId, user.id))) {
      throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    }
    const state = await getSnapshot(encounterId, db);
    const current = selected === encounterId;
    if (!state || (!user.is_gm && state.phase !== "ended" && !(current && state.phase === "running"))) {
      throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    }
    const run = await actionModel.currentRun(encounterId, db);
    if (!run) return { state, context: null };
    const history = await actionModel.listAfter(run, 0, db);
    const ids = new Set(state.entityStates.map(row => row.templateId));
    for (const action of history) for (const participant of action.participants) ids.add(participant.templateId);
    const profiles = await getCombatProfiles([...ids], db);
    const context: ReversalContext = {
      ...run, state, history, viewer: { userId: user.id, isGm: Boolean(user.is_gm), isCurrentMember: current },
      profilesByTemplateId: new Map(profiles.map(profile => [profile.id, profile])),
      bindings: state.phase === "running" ? await readBindings(db, run) : [],
    };
    return { state, context };
  });
}

// Never format a payload, custom label, or dependency key. Even a single operation
// can include several intentions and replay-only consequences.
function describe(action: ActionRecord, gm: boolean, exact: boolean): string | null {
  if (action.reversal) return { undo: "Undid action", redo: "Redid action", rewind: "Rewound actions" }[action.reversal.kind];
  const labels = new Set<string>();
  for (const event of action.appliedEvents) {
    switch (event.type) {
      case "damage": labels.add(exact ? `Damage ${event.values.amount}` : "Damage"); break;
      case "heal": labels.add(exact ? `Healing ${event.values.amount}` : "Healing"); break;
      case "setTempHp": labels.add(exact ? `Temporary HP ${event.values.tempHp}` : "HP updated"); break;
      case "setCurrentHp": labels.add(exact ? `HP set to ${event.values.hp}` : "HP updated"); break;
      case "setHp": labels.add(exact ? `Maximum HP ${event.values.hp}` : "HP updated"); break;
      case "setDeathSaves": if (exact) labels.add("Death saves updated"); break;
      case "setConditions": labels.add("Conditions updated"); break;
      case "effectChange": labels.add("Effects updated"); break;
      case "moveToGrave": labels.add("Moved to grave"); break;
      case "restoreFromGrave": labels.add("Restored from grave"); break;
      case "setInitiative": labels.add("Initiative updated"); break;
      case "addEntity": labels.add("Combatant added"); break;
      case "removeEntity": labels.add("Combatant removed"); break;
      case "startCombat": labels.add("Combat started"); break;
      case "endCombat": labels.add("Combat ended"); break;
      case "nextTurn": labels.add("Turn advanced"); break;
      case "updateEncounterSettings": if (gm) labels.add("Settings updated"); break;
      case "setHidden": if (gm) labels.add("Visibility updated"); break;
      case "markSecondaryPc": case "seedPcVitals": break;
      default: if (!gm) return null;
    }
  }
  return [...labels].join(", ") || (gm ? "Board updated" : null);
}

function summaries(context: ReversalContext) {
  const { state, history, viewer, profilesByTemplateId } = context;
  const visible = new Map<string, HistorySummary>();
  const hidden = new Set(state.entityStates.filter(row => !isVisibleTo(viewer, row)).map(row => row.instanceId));
  // Removal must not reveal earlier activity of a combatant who left while hidden.
  if (!viewer.isGm) {
    const present = new Set(state.entityStates.map(row => row.instanceId));
    for (const action of history) {
      for (const change of action.changes) {
        if (change.scope === "entity" && !change.after && change.before.hidden && !present.has(change.instanceId)) {
          hidden.add(change.instanceId);
        }
      }
    }
  }
  for (const action of history) {
    if (!viewer.isGm && action.reversal?.targets.some(target => !visible.has(target.operationId))) continue;
    if (action.participants.some(row => !isVisibleTo(viewer, row) || hidden.has(row.instanceId))) continue;
    const exact = viewer.isGm || action.participants.every(row => {
      const profile = profilesByTemplateId.get(row.templateId);
      return row.role && profile && hpDisplayFor(viewer, { role: row.role },
        { ...state.settings, visibility: action.visibility }) === "exact" &&
        hpDisplayFor(viewer, profile, state.settings) === "exact";
    });
    const summary = describe(action, viewer.isGm, exact);
    if (!summary) continue;
    // A controller observed solely to authorize a hit is not a recipient.
    const affected = new Set<number>();
    for (const event of action.appliedEvents) {
      if (isEntityEvent(event)) affected.add(event.values.targetId);
      if (event.type === "removeEntity") affected.add(event.values.instanceId);
      if (event.type === "effectChange") for (const id of event.values.affectedIds) affected.add(id);
    }
    for (const change of action.changes) {
      if (change.scope === "entity") affected.add(change.instanceId);
    }
    const { operationId, version, round, createdAt, actorUserId, source, isEffective } = action;
    visible.set(operationId, {
      operationId, version, round, createdAt, actorUserId, source, isEffective, summary,
      reversal: action.reversal?.kind ?? null,
      affected: action.participants.filter(row => affected.has(row.instanceId))
        .map(({ instanceId, publicName }) => ({ instanceId, name: publicName })),
    });
  }
  return visible;
}

function correction(context: ReversalContext, action: ActionRecord, visible: Map<string, HistorySummary>): HistoryEntry["correction"] {
  const { state, viewer } = context;
  if (action.reversal || state.phase !== "running" ||
      (!viewer.isGm && (action.source !== "player" || action.actorUserId !== viewer.userId))) return null;
  const result = previewReversal(context, action.isEffective ? "undo" : "redo", action.operationId);
  if (viewer.isGm) return result;
  if (result.ok) {
    if (result.preview.targets.some(target => target.expectedLastReversalId && !visible.has(target.expectedLastReversalId))) {
      return null;
    }
    return result;
  }
  if (result.reason === "dependency" && result.blockerId && visible.has(result.blockerId)) return result;
  return { ok: false, reason: "unavailable" };
}

async function getHistory(scope: Scope, limit: number, cursor?: HistoryCursor): Promise<EncounterHistory> {
  return encounterRequestQueue.enqueue(scope.encounterId, async () => {
    const { state, context } = await readBoard(scope);
    const runId = context?.runId ?? null;
    if (cursor && cursor.runId !== runId) throw new HttpError(409, "Encounter history has changed");
    const page: EncounterHistory = {
      encounterId: scope.encounterId, runId, version: state.version, phase: state.phase, entries: [], nextCursor: null,
    };
    if (!context) return page;
    const visible = summaries(context);
    for (let i = context.history.length - 1; i >= 0; i--) {
      const action = context.history[i];
      if (cursor && action.version >= cursor.beforeVersion) continue;
      const summary = visible.get(action.operationId);
      if (!summary) continue;
      if (page.entries.length === limit) {
        page.nextCursor = { runId: context.runId, beforeVersion: page.entries[limit - 1].version };
        break;
      }
      page.entries.push({ ...summary, correction: correction(context, action, visible) });
    }
    return page;
  });
}

async function previewRewind(scope: Scope, operationId: string): Promise<RewindPreview> {
  return encounterRequestQueue.enqueue(scope.encounterId, async () => {
    if (!scope.user.is_gm) throw new HttpError(403, "GM access required");
    const { context } = await readBoard(scope);
    if (!context) return { ok: false, reason: "stale" };
    const result = previewReversal(context, "rewind", operationId);
    if (!result.ok) return result;
    const visible = summaries(context);
    return { ...result, actions: result.preview.targets.map(target => visible.get(target.operationId)!) };
  });
}

export default { getHistory, previewRewind };
