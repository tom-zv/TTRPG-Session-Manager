import { isDeepStrictEqual } from "node:util";
import { passedReminders, scheduleClock, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { restoreCombat, type CombatRestore, type RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnGrantChanged } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { directBenefitTarget, restorationCause } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { controlsEntity, hpDisplayFor, isVisibleTo, mayAdjustHp, turnAccess } from "shared/domain/encounters/dnd5e/view.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { HistoryPreview } from "shared/DTO/encounterHistory.js";
import type { ArtificerStand } from "src/api/pcSheets/artificerReaction.js";
import { planArtificerPayments } from "./artificerPayments.js";
import { planArtificerFields, type artificerFieldStands } from "./artificerFieldReplay.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { grantsTempHp } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { EncounterAuthorizationError } from "../../EncounterAuthorizationError.js";
import { authorizeDnD5eEvent, mayChangeEffects } from "../dnd5eEventAuth.js";
import type { ActionRecord, ActionReversal, ActionRun, PcAuthorityFact } from "./actionRecord.js";
import { firstBlocker, indexHistory } from "./dependencyGraph.js";
import { wizardConsequence, type wizardStands } from "./wizardHistory.js";
import { planWizardChanges } from "./wizardReplay.js";
import { reconcileWizardForms, wizardLinkDependency } from "./wizardReconciliation.js";
import { onlyPrivateSince } from "./privateWork.js";
import { type paladinStands, planPaladinChanges, restorePaladinState } from "./paladinHistory.js";
import { type druidStands, removedGuardianGrant } from "./druidHistory.js";
import { FieldReplay } from "./fieldReplay.js";
import { planPools } from "./sheetPayments.js";
import { planDruidChanges } from "./druidReplay.js";
import { appendRepairs, originalSteps } from "./boardRepairs.js";
import { guardianLinkDependency, reconcileForms } from "./druidReconciliation.js";
import type { MonkStand } from "./monkHistory.js";
import { checkOwnerTurn, ownerTurns } from "./ownerTurnReplay.js";
import { planBeastChanges, putBeast, type beastStands } from "./beastHistory.js";
import { planMonkChanges } from "./monkReplay.js";

export interface ReversalContext extends ActionRun {
  beasts?: Awaited<ReturnType<typeof beastStands>>;
  druids?: Awaited<ReturnType<typeof druidStands>>;
  state: RestoredState;
  /** Complete run in ascending order, including reversal rows. */
  history: readonly ActionRecord[];
  wizards?: Awaited<ReturnType<typeof wizardStands>>;
  viewer: { userId: number; isGm: boolean; isCurrentMember: boolean };
  profilesByTemplateId: ReadonlyMap<number, EntityCombatProfile>;
  /** Current binding facts from the sheet, never inferred from the action log. */
  bindings: readonly PcAuthorityFact[];
  /** Private casting decisions can change even with no payment. */
  mayReadCast?: (entityId: number) => boolean;
  /** How a character's pool stands now. Null without such a pool, undefined when the viewer may not read the sheet. */
  poolOf?: (entityId: number, poolId: PcPoolId) => PoolStand | null | undefined;
  paladins?: Awaited<ReturnType<typeof paladinStands>>;
  artificerOf?: (entityId: number) => ArtificerStand | undefined;
  artificerBoardFields?: Awaited<ReturnType<typeof artificerFieldStands>>;
  monkOf?: (entityId: number) => MonkStand | undefined;
  boardMonks?: ReadonlyMap<number, MonkStand>;
}

export type ReversalPreview = HistoryPreview;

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
  "damage", "heal", "setCurrentHp", "setHp", "setTempHp", "setDeathSaves", "stabilize", "setReactionUsed", "namedReaction", "setConditions",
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
  if (action.kind === "useBeast" && action.beasts?.some(row => row.pools)) return false;
  if (fullyPrevented(action)) return false;
  // A miss, immunity or successful saves may leave just the original use and its sheet change.
  if (action.actionUse && !action.appliedEvents.length && !action.changes.length) return false;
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

function playerAllowed(context: ReversalContext, action: ActionRecord, before: RestoredState) {
  const { viewer, profilesByTemplateId } = context;
  if (action.source !== "player" || action.actorUserId !== viewer.userId) return false;
  let board = before;
  // The GM's reminders ride on the turn that passed them. They are no part of what the player did.
  const appliedEvents = action.appliedEvents.filter((event, index, events) => {
    // Authorize the actual third save below, including any concentration loss that followed it.
    const prior = events[index - 1];
    if (event.type === "stabilize" && prior?.type === "setDeathSaves" && prior.values.targetId === event.values.targetId &&
        prior.values.successes === 3 && prior.values.failures < 3) return false;
    return event.type !== "remindersDue" && !removedGuardianGrant(action, index) && !wizardConsequence(action, index);
  });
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

  for (const change of action.beasts ?? []) {
    if (!change.pools) continue;
    const owner = entity(change.instanceId);
    if (!owner || owner.templateId !== change.entityId || owner.hidden || owner.inGrave || owner.inReserve || !controls(change.instanceId)) return false;
  }
  if (action.actionUse) {
    const { actor, targets } = action.actionUse.request.intent;
    const caster = entity(actor.instanceId);
    if (action.actionUse.attack || !caster || caster.templateId !== actor.templateId ||
        caster.inGrave || caster.inReserve || caster.hidden || !controls(actor.instanceId)) return false;
    for (const target of targets) {
      const recipient = entity(target.instanceId);
      if (!recipient || recipient.templateId !== target.templateId ||
          !directBenefitTarget(recipient, profile(target.instanceId))) return false;
    }
  }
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
    // A divided grant reaches allies the player does not run. The caster and each side are checked above.
    const divided = action.actionUse?.request.intent;
    if (event.type === "setTempHp" && divided && grantsTempHp(divided.definition.key) &&
        divided.targets.some(target => target.instanceId === event.values.targetId)) continue;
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
      if (!mayChangeEffects({ state: board, isGm: false, controls, hpDisplay }, change, action.actionUse?.request.intent)) return false;
      // Only server-generated consequences may accompany a hit or guarded turn.
      if (change.kind === "hit") {
        if (preceding?.type !== "damage" && preceding?.type !== "setCurrentHp" && preceding?.type !== "setDeathSaves") return false;
        if (![...change.affectedIds, ...change.references].includes(preceding.values.targetId)) return false;
      } else if (change.kind === "turn") {
        if (preceding?.type !== "nextTurn") return false;
      } else if (change.kind === "moveMark") {
        // The mark is its caster's, so it takes control of that caster, not of just anyone in the fight.
        if (appliedEvents.length !== 1 || !change.resolved.applications.every(({ source }) => typeof source === "number" && controls(source))) return false;
      } else {
        if (change.kind !== "manual" && change.kind !== "resolution") return false;
        const paired = action.wizard?.some(row => (row.use === "wizard" || row.use === "mark") && change.affectedIds.includes(row.instanceId)
          && controls(row.instanceId) && entity(row.instanceId)?.templateId === row.entityId
          && appliedEvents.every(other => other === event || ((other.type === "setTempHp" || other.type === "setReactionUsed")
            && other.values.targetId === row.instanceId))
          && row.decisions.some(d => d.before.form || d.after.form));
        // A Winter Walker's cast can also give its caster temporary HP and a form. Each part is judged on its own as well.
        const cast = action.wizard?.some(row => row.use === "mark" && controls(row.instanceId) && entity(row.instanceId)?.templateId === row.entityId
          && [...change.affectedIds, ...change.references].includes(row.instanceId)
          && appliedEvents.every(other => other.type === "effectChange" || (other.type === "setTempHp" && other.values.targetId === row.instanceId)));
        // A Use that grants temporary HP leaves its effect beside that grant, on its own caster.
        const use = action.actionUse?.request.intent;
        const granted = use?.rolls.kind === "tempHp" && appliedEvents.every(other => other === event ||
          (other.type === "setTempHp" && other.values.targetId === use.actor.instanceId));
        if (appliedEvents.length !== 1 && !paired && !cast && !granted) return false;
      }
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
    if (event.type === "stabilize") {
      // A direct cast needs control of the caster and a visible, eligible ally, checked above and here.
      const intent = action.actionUse?.request.intent;
      const { targetId } = event.values;
      const target = profile(targetId);
      if (intent?.rolls.kind !== "stabilize" || intent.targets[0]?.instanceId !== targetId ||
          !target || !usesDeathSaves(target) || hpDisplay(targetId) !== "exact") return false;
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
  let previous: ActionReversal | undefined;
  if (redo) {
    const taken = first.lastReversalId ? index.get(first.lastReversalId) : undefined;
    const reversal = taken?.reversal;
    if (!reversal) return refuse("stale");
    // Only the GM restores what the GM or another player took back. A rewind is always the GM's.
    if (!viewer.isGm && (taken.actorUserId !== viewer.userId || reversal.kind !== "undo")) return refuse("forbidden");
    // A rewound suffix is redone as one unit, in original chronological order.
    targets = history.filter(action => action.lastReversalId === first.lastReversalId);
    if (targets.length !== reversal.targets.length) return refuse("stale");
    previous = reversal;
  }
  const barrier = targets.find(boundary) ?? suffix.find(boundary);
  if (barrier) return refuse("boundary", barrier);
  const handoff = targets.find(action => !bindingUnchanged(action, context.bindings));
  if (handoff) return refuse("handoff", handoff);
  const blocker = firstBlocker(history, targets, redo, (earlier, later, forward) =>
    guardianLinkDependency(earlier, later, forward) || wizardLinkDependency(earlier, later, forward));
  if (blocker) return refuse("dependency", blocker);
  const replay = new FieldReplay(kind, previous);
  const ordered = redo ? targets : [...targets].reverse();
  const payments = planPools(context, ordered, replay);
  if (typeof payments === "string") return refuse(payments);
  const workshop = planArtificerPayments(context, ordered, replay);
  if (typeof workshop === "string") return refuse(workshop);
  const armor = planArtificerFields(context, targets, replay);
  if (typeof armor === "string") return refuse(armor);
  const forms = planDruidChanges(context.druids, ordered, replay);
  if (typeof forms === "string") return refuse(forms);
  const companions = planBeastChanges(context.beasts, ordered, replay, index);
  const martial = planMonkChanges(context, ordered, replay);
  if (typeof martial === "string") return refuse(martial);
  const holy = planPaladinChanges(context.paladins, ordered, replay);
  if (typeof holy === "string") return refuse(holy);
  if (redo) checkOwnerTurn(context, ordered, replay);
  const magic = planWizardChanges(context.wizards, ordered, replay);
  if (typeof magic === "string") return refuse(magic);
  if (!replay.resolve()) return refuse("resource");
  const { pools, kept } = payments();
  // A grouped correction must not separate a Use from its sheet change either.
  if (targets.some(({ actionUse, sheetUse }) => actionUse && sheetUse?.pools.some(pool =>
    kept.some(row => row.entityId === sheetUse.entityId && row.poolId === pool.poolId)))) return refuse("resource");
  const keptArtificer = workshop();
  const fieldPlan = armor();
  if (typeof fieldPlan === "string") return refuse(fieldPlan);
  const druids = forms();
  const { wizards, casts } = magic();

  const walk = originalSteps(targets, index, redo);
  if (!walk) return refuse("mismatch");
  const { steps, suspendedRepairs } = walk;
  const restore: CombatRestore = {
    direction: redo ? "after" : "before",
    steps,
    advanceTurn: targets.some(action => action.writeKeys.includes("turn") || action.writeKeys.includes("initiativeOrder")),
  };
  let restored = restoreCombat(state, restore);
  if (!restored) return refuse("mismatch");
  const changes = reconcileForms(ordered, restore, restored, context.druids, druids, walk.crossed);
  reconcileWizardForms(ordered, restore, restored, context.wizards, wizards, changes);
  const { repairs, boardReview } = appendRepairs(restore, restored, changes);
  if (repairs.length) {
    restored = restoreCombat(state, restore);
    if (!restored) return refuse("mismatch");
  }
  const monks = martial(restored);
  const paladins = holy(restored);
  const beasts = companions();
  const turns = ownerTurns(context, targets, (entityId, play) => {
    const beast = beasts.get(entityId);
    return restorePaladinState(beast ? putBeast(play, beast) : play, paladins.get(entityId));
  });
  // An inactive edit may now affect the acting slot. Older journals also lack some turn dependencies.
  restore.advanceTurn ||= turnGrantChanged(rosterState(state), rosterState(restored));
  // A separate effect can appear without touching the original application's history.
  // Check the would-be original board on both sides of a selective correction.
  const intent = first.actionUse?.request.intent;
  if (targets.length === 1 && intent?.rolls.kind === "restore") {
    const cause = restorationCause(rosterState(redo ? state : restored), intent.targets[0].instanceId,
      id => context.profilesByTemplateId.get(id));
    if (!cause || !isDeepStrictEqual(cause, intent.rolls.cause)) return refuse("dependency");
  }
  if (!viewer.isGm && !playerAllowed(context, first, redo ? state : restored)) return refuse("forbidden");
  if (leavesReminderBehind(state, restored, targets, redo)) return refuse("reminder");
  const preview: ReversalPreview = {
    encounterId, runId, version: state.version, kind, anchorOperationId: operationId,
    targets: targets.map(action => ({ operationId: action.operationId, expectedLastReversalId: action.lastReversalId })),
    ...(boardReview && { boardReview }),
    ...(kept.length && { kept }),
  };
  const statistics = targets.map(action => ({ encounterId, operationVersion: action.version, isEffective: redo }));
  return { ok: true as const, preview, restore, pools, keptFields: replay.keptFields(), keptArtificer, ...fieldPlan,
    beasts, turns, druids, paladins, monks, wizards, casts, statistics, targets, restored, repairs, suspendedRepairs };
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
