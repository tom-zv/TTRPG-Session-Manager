import { isDeepStrictEqual } from "node:util";
import { passedReminders, scheduleClock, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { restoreCombat, type CombatRestore, type RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnGrantChanged } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { controlsEntity, hpDisplayFor, isVisibleTo, mayAdjustHp, turnAccess } from "shared/domain/encounters/dnd5e/view.js";
import type { KeptPool } from "shared/DTO/encounterHistory.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { PoolFact, PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import type { EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { EncounterAuthorizationError } from "../../EncounterAuthorizationError.js";
import { authorizeDnD5eEvent, mayChangeEffects } from "../dnd5eEventAuth.js";
import type { ActionRecord, ActionReversal, ActionRun, PcAuthorityFact } from "./actionRecord.js";
import { firstBlocker, indexHistory } from "./dependencyGraph.js";
import { onlyPrivateSince } from "./privateWork.js";
import { type druidStands, reverseDruidChanges, sheetPayments } from "./druidHistory.js";
import { masteryPayments, reverseMonkChanges, type MonkStand } from "./monkHistory.js";

export interface ReversalContext extends ActionRun {
  druids?: Awaited<ReturnType<typeof druidStands>>;
  state: RestoredState;
  /** Complete run in ascending order, including reversal rows. */
  history: readonly ActionRecord[];
  viewer: { userId: number; isGm: boolean; isCurrentMember: boolean };
  profilesByTemplateId: ReadonlyMap<number, EntityCombatProfile>;
  /** Current binding facts from the sheet, never inferred from the action log. */
  bindings: readonly PcAuthorityFact[];
  /** Private casting decisions can change even with no payment. */
  mayReadCast?: (entityId: number) => boolean;
  /** How a character's pool stands now. Null without such a pool, undefined when the viewer may not read the sheet. */
  poolOf?: (entityId: number, poolId: PcPoolId) => PoolStand | null | undefined;
  monkOf?: (entityId: number) => MonkStand | undefined;
  boardMonks?: ReadonlyMap<number, MonkStand>;
}

export interface ReversalPreview extends ActionRun, ActionReversal {
  version: number;
  /** Keep the selected action separate so dropping the first suffix entry is detectable. */
  anchorOperationId: string;
}

type Refusal = {
  ok: false;
  reason: "stale" | "forbidden" | "boundary" | "handoff" | "dependency" | "mismatch" | "reminder" | "resource";
  /** Server only. Project through the viewer's history filter before explaining. */
  blockerId?: string;
};

function refuse(reason: Refusal["reason"], action?: ActionRecord): Refusal {
  return action ? { ok: false, reason, blockerId: action.operationId } : { ok: false, reason };
}

const reversible = new Set<DnD5eEncounterEvent["type"]>([
  "damage", "heal", "setCurrentHp", "setHp", "setTempHp", "setDeathSaves", "setReactionUsed", "namedReaction", "setConditions",
  "moveToGrave", "restoreFromGrave", "setInitiative", "nextTurn", "setHidden", "updateEncounterSettings",
  "effectChange", "addEntity", "removeEntity", "seedPcVitals", "markSecondaryPc", "rosterChange",
  "schedule", "remindersPlanned", "remindersDue",
]);

/** A reviewed hit that reached nobody. It records a decision and what that decision read, so
 * reversing it moves only its place in history. Any other action without events is unexplained. */
function fullyPrevented({ reviewedDamage, appliedEvents, changes, writeKeys }: ActionRecord) {
  return !!reviewedDamage?.outcomes.length && reviewedDamage.outcomes.every(outcome => outcome.status === "zero") &&
    !appliedEvents.length && !changes.length && !writeKeys.length;
}

function boundary(action: ActionRecord) {
  if (fullyPrevented(action)) return false;
  return !action.appliedEvents.length || !action.writeKeys.length ||
    action.appliedEvents.some(event => !reversible.has(event.type)) ||
    action.changes.some(change => change.scope === "board" && ("phase" in change.before || "phase" in change.after));
}

function bindingUnchanged(action: ActionRecord, bindings: readonly PcAuthorityFact[]) {
  // Undoing a claim would itself release a linked copy. Never replay that claim.
  return action.pcAuthority.every(fact => fact.kind === "bound" && fact.encounterId === action.encounterId &&
    !fact.bindingGeneration.startsWith("legacy:") &&
    bindings.some(current => current.kind === "bound" && current.entityId === fact.entityId &&
      current.encounterId === fact.encounterId && current.instanceId === fact.instanceId &&
      current.bindingGeneration === fact.bindingGeneration));
}

/** How the pools that go back stand once a whole range is reversed, by character and pool ID. Without the kept ones. */
export type PoolStands = ReadonlyMap<number, ReadonlyMap<PcPoolId, PoolStand>>;

/**
 * Walk every pool through the range, in the order the reversal takes it: each step must find the count, and the change
 * that count is from, as the step before it left them. A count that came back to the same number is another change.
 * A rewind keeps a pool that fails at any step, whole. Its Redo skips the pools on that record, whatever they stand at now.
 * Anything else is refused by one such pool, and by a sheet that the viewer may not read.
 */
function walkPools({ poolOf, mayReadCast }: ReversalContext, targets: readonly ActionRecord[], kind: ActionReversal["kind"], left: readonly KeptPool[]) {
  const redo = kind === "redo";
  const uses = new Map<number, Map<PcPoolId, PoolFact[]>>();
  const ordered = redo ? targets : [...targets].reverse();
  for (const { sheetUse } of ordered) if (sheetUse?.artificer && !mayReadCast?.(sheetUse.entityId)) return "forbidden";
  for (const use of ordered.flatMap(action => [...sheetPayments(action), ...masteryPayments(action)])) {
    const pools = uses.get(use.entityId) ?? new Map<PcPoolId, PoolFact[]>();
    uses.set(use.entityId, pools);
    for (const fact of use.pools) pools.set(fact.poolId, [...pools.get(fact.poolId) ?? [], fact]);
  }
  const stands = new Map<number, Map<PcPoolId, PoolStand>>();
  const kept: KeptPool[] = [];
  for (const [entityId, pools] of uses) {
    for (const [poolId, facts] of pools) {
      let stand = poolOf?.(entityId, poolId);
      if (stand === undefined) return "forbidden";
      let fits = true;
      for (const { before, after } of facts) {
        const [from, to] = redo ? [before, after] : [after, before];
        fits &&= stand?.spent === from.spent && stand.at === from.at;
        stand = to;
      }
      if (redo ? left.some(pool => pool.entityId === entityId && pool.poolId === poolId) : kind === "rewind" && !fits) {
        kept.push({ entityId, poolId });
      } else if (!fits) return "resource";
      else stands.set(entityId, (stands.get(entityId) ?? new Map<PcPoolId, PoolStand>()).set(poolId, stand!));
    }
  }
  kept.sort((a, b) => a.entityId - b.entityId || (a.poolId < b.poolId ? -1 : 1));
  return { stands: stands as PoolStands, kept };
}

function playerAllowed(context: ReversalContext, action: ActionRecord, before: RestoredState) {
  const { viewer, profilesByTemplateId } = context;
  if (action.source !== "player" || action.actorUserId !== viewer.userId) return false;
  let board = before;
  // The GM's reminders ride on the turn that passed them. They are no part of what the player did.
  const appliedEvents = action.appliedEvents.filter(event => event.type !== "remindersDue");
  const entity = (id: number) => board.entityStates.find(row => row.instanceId === id);
  const profile = (id: number) => {
    const row = entity(id);
    return row && profilesByTemplateId.get(row.templateId);
  };
  const controls = (id: number) => {
    const current = profile(id);
    return !!current && controlsEntity(viewer, current);
  };
  const hpDisplay = (id: number) => {
    const current = profile(id);
    return current ? hpDisplayFor(viewer, current, before.settings) : "hidden";
  };

  if (action.reviewedDamage) {
    // Recipients that took nothing have no event below, and an amount-only event cannot check its source.
    const { source, recipients } = action.reviewedDamage.command;
    const member = ({ instanceId, templateId }: typeof recipients[number]["recipient"]) =>
      before.entityStates.find(row => row.instanceId === instanceId && row.templateId === templateId);
    const attacker = source && member(source);
    if (source && (!attacker || !isVisibleTo(viewer, attacker))) return false;
    const actor = {
      isGm: false, running: before.phase === "running",
      controls: (row: { instanceId: number }) => controls(row.instanceId),
      hpDisplay: (row: { instanceId: number }) => hpDisplay(row.instanceId),
    };
    for (const { recipient } of recipients) {
      const target = member(recipient);
      if (!target || !mayAdjustHp(actor, before.entityStates, target)) return false;
    }
  }

  // Check intentions against the would-be pre-action board with today's grants.
  // A generated burial belongs to its hit, never to a separate player command.
  for (let index = 0; index < appliedEvents.length; index++) {
    const event = appliedEvents[index];
    const preceding = appliedEvents[index - 1];
    if (event.type === "moveToGrave" && (preceding?.type === "damage" || preceding?.type === "setCurrentHp") &&
        preceding.values.targetId === event.values.targetId) {
      // Check the cascade while the caster is still in play. Earlier burials
      // already count, including any loss of the player's last controller.
      const consequence = appliedEvents[index + 1];
      if (consequence?.type === "effectChange" && consequence.values.kind === "placement") {
        if (!mayChangeEffects({ state: board, isGm: false, controls, hpDisplay }, consequence.values)) return false;
        index++;
      }
      board = { ...board, entityStates: board.entityStates.map(row =>
        row.instanceId === event.values.targetId ? { ...row, inGrave: true } : row) };
      continue;
    }
    if (event.type === "effectChange") {
      const change = event.values;
      if (!mayChangeEffects({ state: board, isGm: false, controls, hpDisplay }, change)) return false;
      // Only server-generated consequences may accompany a hit or guarded turn.
      if (change.kind === "hit") {
        if (preceding?.type !== "damage" && preceding?.type !== "setCurrentHp" && preceding?.type !== "setDeathSaves") return false;
        if (![...change.affectedIds, ...change.references].includes(preceding.values.targetId)) return false;
      } else if (change.kind === "turn") {
        if (preceding?.type !== "nextTurn") return false;
      } else if ((change.kind !== "manual" && change.kind !== "resolution") || appliedEvents.length !== 1) return false;
      // Only a new preset requires control of its caster. Existing applications
      // can be edited by any participant, even when the edit changes the source.
      for (const app of change.resolved.applications) {
        if (app.preset && typeof app.source === "number" &&
            !before.effects?.applications.some(existing => existing.id === app.id) && !controls(app.source)) return false;
      }
      continue;
    }
    if (event.type === "nextTurn") {
      const consequence = appliedEvents[1];
      if (index !== 0 || appliedEvents.length > 2 ||
        (consequence && (consequence.type !== "effectChange" || consequence.values.kind !== "turn")) ||
        !turnAccess(rosterState(before), viewer,
        id => profilesByTemplateId.get(id))?.eligible) return false;
      continue;
    }
    if (event.type === "setDeathSaves") {
      const target = profile(event.values.targetId);
      // The executor verified zero HP at this step, which can follow damage in
      // the same batch. Vitals dependencies protect it. Recheck today's role.
      if (!target || !usesDeathSaves(target)) return false;
    }
    try {
      authorizeDnD5eEvent({ state: board, isGm: false, controls, hpDisplay }, event);
    } catch (error) {
      if (error instanceof EncounterAuthorizationError) return false;
      throw error;
    }
  }
  return true;
}

/** Whether a reminder would be back on the schedule with its time gone by and no record that it came up.
 * A turn that comes back passes what an advance from here would. An edited reminder returns to a place that was
 * ahead when it was written, so wherever that place is behind now, it has to have come up. */
function leavesReminderBehind(state: RestoredState, restored: RestoredState, targets: readonly ActionRecord[], redo: boolean) {
  const { reminders, due } = scheduleOf(restored);
  const after = scheduleClock(restored);
  if (redo && passedReminders({ reminders, due }, scheduleClock(state), after).length) return true;
  const edited = new Set(targets.flatMap(action => action.changes.flatMap(change => change.scope === "schedule" ? change.keys.reminders : [])));
  return passedReminders({ reminders: reminders.filter(({ id }) => edited.has(id)), due }, { round: 0, reached: null }, after).length > 0;
}

function evaluate(context: ReversalContext, kind: ActionReversal["kind"], operationId: string) {
  const { state, history, viewer, encounterId, runId } = context;
  if (state.phase !== "running" || !["undo", "redo", "rewind"].includes(kind)) return refuse("boundary");
  if (!viewer.isGm && (!viewer.isCurrentMember || kind === "rewind")) return refuse("forbidden");
  const index = indexHistory(context, state.version, history);
  const first = index?.get(operationId);
  const redo = kind === "redo";
  if (state.id !== encounterId || !index || !first || first.reversal || first.isEffective === redo) return refuse("stale");

  const suffix = history.filter(action => action.version >= first.version && !action.reversal && action.isEffective);
  let targets = kind === "rewind" ? suffix : [first];
  let left: readonly KeptPool[] = [];
  if (redo) {
    const taken = first.lastReversalId ? index.get(first.lastReversalId) : undefined;
    const reversal = taken?.reversal;
    if (!reversal) return refuse("stale");
    // Only the GM restores what the GM or another player took back. A rewind is always the GM's.
    if (!viewer.isGm && (taken.actorUserId !== viewer.userId || reversal.kind !== "undo")) return refuse("forbidden");
    // A rewound suffix is redone as one unit, in original chronological order.
    targets = history.filter(action => action.lastReversalId === first.lastReversalId);
    if (targets.length !== reversal.targets.length) return refuse("stale");
    left = reversal.kept ?? [];
  }
  const barrier = targets.find(boundary) ?? suffix.find(boundary);
  if (barrier) return refuse("boundary", barrier);
  const handoff = targets.find(action => !bindingUnchanged(action, context.bindings));
  if (handoff) return refuse("handoff", handoff);
  const blocker = firstBlocker(history, targets, redo);
  if (blocker) return refuse("dependency", blocker);
  const walked = walkPools(context, targets, kind, left);
  if (typeof walked === "string") return refuse(walked);
  const { stands: pools, kept } = walked;
  const druids = reverseDruidChanges(context.druids, targets, redo);
  if (!druids) return refuse("resource");
  const monks = reverseMonkChanges(context, targets, redo);
  if (typeof monks === "string") return refuse(monks);

  const restore: CombatRestore = {
    direction: redo ? "after" : "before",
    steps: (redo ? targets : [...targets].reverse()).map(action => action.changes),
    advanceTurn: targets.some(action => action.writeKeys.includes("turn") || action.writeKeys.includes("initiativeOrder")),
  };
  const restored = restoreCombat(state, restore);
  if (!restored) return refuse("mismatch");
  // An inactive edit may now affect the acting slot. Older journals also lack some turn dependencies.
  restore.advanceTurn ||= turnGrantChanged(rosterState(state), rosterState(restored));
  if (!viewer.isGm && !playerAllowed(context, first, redo ? state : restored)) return refuse("forbidden");
  if (leavesReminderBehind(state, restored, targets, redo)) return refuse("reminder");
  const preview: ReversalPreview = {
    encounterId, runId, version: state.version, kind, anchorOperationId: operationId,
    targets: targets.map(action => ({ operationId: action.operationId, expectedLastReversalId: action.lastReversalId })),
    ...(kept.length && { kept }),
  };
  const statistics = targets.map(action => ({ encounterId, operationVersion: action.version, isEffective: redo }));
  return { ok: true as const, preview, restore, pools, druids, monks, statistics, targets, restored };
}

/** Read-only eligibility and suffix preview. The actions, and the board and pools it would leave, are for `compareReversal`.
 * Never return them, or a restore slice, to a history reader. */
export function previewReversal(context: ReversalContext, kind: ActionReversal["kind"], operationId: string) {
  const result = evaluate(context, kind, operationId);
  if (!result.ok) return result;
  const { preview, targets, restored, pools } = result;
  return { ok: true as const, preview, targets, restored, pools };
}

/** Recompute under the write locks. Never accept a patch or a partial suffix from the requester.
 * A player's correction also holds after private work of the GM, which their review could not show. The GM's own review
 * names reminders, so it holds for its version alone. Either way everything is judged on the board as it is now. */
export function planReversal(context: ReversalContext, expected: ReversalPreview) {
  const { state: { version }, history, viewer } = context;
  if (!expected.targets.length || expected.runId !== context.runId || expected.encounterId !== context.encounterId) return refuse("stale");
  if (expected.version !== version && (viewer.isGm ||
      !onlyPrivateSince(expected.version, version, history.filter(action => action.version > expected.version)))) return refuse("stale");
  const result = evaluate(context, expected.kind, expected.anchorOperationId);
  if (!result.ok) return result;
  return isDeepStrictEqual(result.preview, { ...expected, version }) ? result : refuse("stale");
}
