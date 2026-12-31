import {
  dueReminders, passedReminders, pendingReminders, scheduleClock, scheduleOf, type ReminderPlan, type ScheduleCommand,
} from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { changeEffects, reconcileEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { linkedDamage, linkedRecipients, settleDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { replayRosterChange, rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { advanceTurn, currentSlot, turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { reactionMark, reactionSpent, withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { PcClassId, PcFeatureId, PcPoolId, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { expireVolumeTriggers } from "shared/domain/encounters/dnd5e/pcWizard/volumePowers.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { classId as arcane, wizardBuild, wizardPlay, wizardSheet } from "shared/domain/encounters/dnd5e/pcWizard/fixtures.testSupport.js";
import { wizardBoardEffects } from "../wizardBoard.js";
import { restoreWizardState, wizardChange, wizardStand } from "./wizardHistory.js";
import { reactionCast, reverseReactionCasts } from "src/api/pcSheets/pcReactionCast.js";
import type { PoolStand } from "src/api/pcSheets/pcReactionUse.js";
import { isSpent } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { addEntity, combatProfile, damage, encounterEntity, encounterState, removeEntity } from "../../../../../tests/fixtures/encounters.js";
import type { ActionRecord, ActionReversal, PcAuthorityFact } from "./actionRecord.js";
import { prepareDamageRequest, type PreparedDamage } from "../damageRequest.js";
import { effectDelta, effectReplay, isPlacement, opensTurn } from "../dnd5eRequestExecutor.js";
import { deriveAction } from "./deriveAction.js";
import { useObservations } from "./useObservations.js";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import type { BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { resolveUse } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { DruidStand } from "./druidHistory.js";
import { planReversal, previewReversal, type ReversalContext } from "./planReversal.js";

const next = { type: "nextTurn", values: {} } satisfies DnD5eEncounterEvent;
const player = { isGm: false, userId: 7, isCurrentMember: true };
const binding: PcAuthorityFact = {
  kind: "bound", entityId: 100, encounterId: 12, instanceId: 0, bindingGeneration: "run:12:0",
};

function table() {
  const history: ActionRecord[] = [];
  const profilesByTemplateId = new Map([
    [100, combatProfile(100, { role: "pc", controllerUserIds: [7] })], [101, combatProfile(101)],
  ]);
  const context: ReversalContext = {
    runId: "run", encounterId: 12, state: normalize(encounterState()), history, bindings: [binding],
    viewer: { userId: 1, isGm: true, isCurrentMember: true }, profilesByTemplateId,
  };
  function record(...appliedEvents: DnD5eEncounterEvent[]) {
    return journal(appliedEvents).row;
  }
  /** A reviewed hit of 14, by a combatant or uncredited, with a share for each recipient. */
  function review(sourceId: number | null, shares: [number, "full" | "half" | "zero"][]) {
    const member = (instanceId: number) => ({
      instanceId, templateId: context.state.entityStates.find(row => row.instanceId === instanceId)!.templateId });
    const source = sourceId === null
      ? { source: null, actionSource: { kind: "unknown" as const } }
      : { source: member(sourceId), actionSource: { kind: "combatant" as const, instanceId: sourceId } };
    const recipients = shares.map(([targetId, share]) =>
      ({ recipient: member(targetId), share, facts: { targetId, status: "known" as const, defenses: [] } }));
    const command: DamageRequest = { encounterId: 12, runId: null, ...source, mode: "resolved", expression: "14", amount: 14, recipients };
    const prepared = prepareDamageRequest(command, { encounterId: 12, runId: null, source: source.source, recipients });
    if (!prepared) throw new Error("Refused");
    return journal(prepared.hits.map(hit => damage(hit.targetId, hit.amount)), prepared).row;
  }
  function journal(appliedEvents: DnD5eEncounterEvent[], reviewed?: PreparedDamage, actionUse?: ActionRecord["actionUse"]) {
    const { state, runId, encounterId, viewer } = context;
    const { action, combatEvents } = deriveAction(state, {
      appliedEvents, version: state.version + 1, operationId: crypto.randomUUID(), encounterId, createdAt: new Date().toISOString(),
    }, { recordedBy: viewer, profilesByTemplateId, campaignId: 1, damage: reviewed, actionUse });
    for (const event of appliedEvents) DnD5eEventProcessor.applyEvent(state, event);
    state.version++;
    const row: ActionRecord = { ...action, runId, pcAuthority: [], isEffective: true, lastReversalId: null };
    history.push(row);
    return { row, combatEvents };
  }
  function preview(kind: ActionReversal["kind"], action: ActionRecord) {
    const result = previewReversal(context, kind, action.operationId);
    if (!result.ok) throw new Error(result.reason);
    return result.preview;
  }
  // Model the storage contract only after the planner and shared replay both succeed.
  function commit(expected: ReturnType<typeof preview>) {
    const plan = planReversal(context, expected);
    if (!plan.ok) throw new Error(plan.reason);
    const restored = restoreCombat(context.state, plan.restore);
    if (!restored) throw new Error("Replay failed");
    const replay = structuredClone(context.state);
    DnD5eEventProcessor.applyEvent(replay, { type: "restoreCombat", values: JSON.parse(JSON.stringify(plan.restore)) });
    expect(replay).toEqual(restored);
    context.state = restored;
    const { kind, targets, kept } = plan.preview;
    const operationId = crypto.randomUUID();
    for (const row of history) {
      if (!targets.some(target => target.operationId === row.operationId)) continue;
      row.lastReversalId = operationId;
      row.isEffective = kind === "redo";
    }
    history.push({
      ...history[0], actorUserId: context.viewer.userId, source: context.viewer.isGm ? "gm" : "player",
      version: ++restored.version, operationId, kind, changes: [],
      appliedEvents: [{ type: "restoreCombat", values: plan.restore }],
      isEffective: true, lastReversalId: null, reversal: { kind, targets, ...(kept && { kept }),
        ...(plan.repairs.length && { repairs: plan.repairs }),
        ...(plan.suspendedRepairs.length && { suspendedRepairs: plan.suspendedRepairs }),
        ...(plan.keptFields.length && { keptFields: plan.keptFields }) },
    });
    return plan.statistics;
  }
  return { context, record, review, preview, commit, profilesByTemplateId, journal };
}

/** Two characters with two counters each. A use pays one, as the server records it. */
function paidTable() {
  const t = table();
  const stands = new Map<string, PoolStand>();
  const key = (entityId: number, poolId: string) => `${entityId}/${poolId}`;
  const stand = (entityId: number, poolId: string) => stands.get(key(entityId, poolId)) ?? { spent: 0, at: null };
  let revision = 0;
  t.context.poolOf = stand;
  const change = (entityId: number, poolId: string, by: number) => {
    const after = { spent: stand(entityId, poolId).spent + by, at: ++revision };
    stands.set(key(entityId, poolId), after);
    return after;
  };
  function pay(entityId: number, poolId: PcPoolId) {
    const row = t.record({ type: "namedReaction", values: { targetId: entityId - 100 } });
    const before = stand(entityId, poolId);
    row.sheetUse = { entityId, use: { name: "Guard", spell: false, costs: [] }, pools: [{ poolId, label: poolId, before, after: change(entityId, poolId, 1) }] };
    return row;
  }
  /** Commits it as reviewed, and the counters it gives back or takes with it. */
  function reverse(kind: ActionReversal["kind"], action: ActionRecord) {
    const review = previewReversal(t.context, kind, action.operationId);
    if (!review.ok) return review;
    const plan = planReversal(t.context, review.preview);
    if (!plan.ok) throw new Error(plan.reason);
    t.commit(review.preview);
    for (const [entityId, pools] of plan.pools) for (const [poolId, value] of pools) stands.set(key(entityId, poolId), value);
    for (const [entityId, state] of plan.druids) t.context.druids!.get(entityId)!.state = state;
    return review;
  }
  return { ...t, stand, change, pay, reverse };
}

test.each(["undo", "rewind"] as const)("%s and Redo keep Arcane Deflection's timer with the exact use", kind => {
  for (const choice of [undefined, "armor", "save"] as const) for (const redo of [false, true]) {
    const { context, record, preview, commit } = table();
    const build = wizardBuild("war", "deflection");
    let play = wizardPlay({ deflection: "armor", deflectionTurn: true, deflectionAt: 1 });
    function advance() {
      const before = rosterState(structuredClone(context.state));
      const action = record(next);
      action.pcAuthority = [binding];
      const after = rosterState(context.state);
      const result = wizardBoardEffects(build, play, after.entityStates[0], [next], before, after, after.effects!.nextId);
      const journal = wizardChange(100, 0, { buildRevision: 1, play }, result.play);
      if (journal) action.wizard = JSON.parse(JSON.stringify([journal]));
      play = result.play;
      return action;
    }
    const action = advance();
    expect(play.wizards?.[0]?.deflection).toBeUndefined();
    if (choice) {
      const sheet = wizardSheet(build, play);
      sheet.revisions.play = 7;
      const result = applyPcSheetCommand(sheet, { kind: "wizard", classId: arcane, expected: sheet.revisions,
        action: { kind: "deflect", against: choice } });
      if (!result.ok || !result.change.play) throw new Error(JSON.stringify(result));
      play = result.change.play;
    }
    function correct(direction: ActionReversal["kind"]) {
      context.wizards = new Map([[100, wizardStand({ buildRevision: 1, play })]]);
      const review = preview(direction, action);
      const plan = planReversal(context, review);
      if (!plan.ok) throw new Error(plan.reason);
      expect(JSON.stringify(review)).not.toContain("deflection");
      commit(review);
      play = restoreWizardState(play, plan.wizards.get(100));
    }
    correct(kind);
    expect(play.wizards?.[0]?.deflection).toBe(choice ?? "armor");
    expect(play.wizards?.[0]?.deflectionTurn).toBe(choice ? undefined : true);
    if (redo) correct("redo");
    else advance();
    expect(play.wizards?.[0]?.deflection).toBe(choice);
    expect(play.wizards?.[0]?.deflectionAt).toBe(choice ? 8 : undefined);
    expect(play.wizards?.[0]?.deflectionTurn).toBeUndefined();
    advance();
    expect(play.wizards?.[0]?.deflectionTurn).toBe(choice ? true : undefined);
    advance();
    expect(play.wizards?.[0]?.deflection).toBeUndefined();
    expect(play.wizards?.[0]?.deflectionAt).toBeUndefined();
  }
});

test.each(["cast", "pool", "build"] as const)("keep just the paired Wizard payment when the %s moves", moved => {
  const { context, pay, change, preview } = paidTable();
  const before = wizardPlay({ prepare: "short" });
  const next = wizardPlay({ cast: { spell: "shield" as PcSpellId, rank: 1 } },
    { spellRecall: { roll: 2, slotLevel: 1, retained: false, revision: 3 } });
  const original = pay(100, "slot:1");
  original.sheetUse!.cast = reactionCast(before, next, 1);
  const stand = { play: next, buildRevision: 1 };
  context.wizards = new Map([[100, wizardStand(stand)]]);
  const undo = planReversal(context, preview("undo", original));
  if (!undo.ok) throw new Error(undo.reason);
  expect(reverseReactionCasts(next, 1, undo.casts.get(100)!, false)).toMatchObject(before);
  if (moved === "pool") change(100, "slot:1", 0);
  if (moved === "build") stand.buildRevision++;
  if (moved === "cast") stand.play = wizardPlay({ prepare: "long" }, { spellRecall: next.spellRecall });
  context.wizards.set(100, wizardStand(stand));
  expect(previewReversal(context, "undo", original.operationId)).toMatchObject({ ok: false, reason: "resource" });
  pay(100, "slot:2");
  const rewind = planReversal(context, preview("rewind", original));
  if (!rewind.ok) throw new Error(rewind.reason);
  expect(rewind.casts.size).toBe(0);
  expect(rewind.preview.kept).toEqual([{ entityId: 100, poolId: "slot:1" }]);
  expect([...rewind.pools.get(100)!.keys()]).toEqual(["slot:2"]);
  expect(JSON.stringify(rewind.preview)).not.toMatch(/prepare|recall|shield|wizard\//i);
});

test("an independent paid reaction can restore its own Wizard field when another cast is kept", () => {
  const { context, pay, change, preview } = paidTable();
  const first = pay(100, "slot:1");
  const before = wizardPlay({ prepare: "short", awaken: true });
  const middle = wizardPlay({ awaken: true });
  const after = wizardPlay({});
  first.sheetUse!.cast = reactionCast(before, middle, 1);
  pay(100, "slot:2").sheetUse!.cast = reactionCast(middle, after, 1);
  change(100, "slot:1", 0);
  context.wizards = new Map([[100, wizardStand({ play: after, buildRevision: 1 })]]);
  const result = planReversal(context, preview("rewind", first));
  if (!result.ok) throw new Error(result.reason);
  expect(reverseReactionCasts(after, 1, result.casts.get(100)!, false)).toEqual(middle);
  expect([...result.pools.get(100)!.keys()]).toEqual(["slot:2"]);
});

test.each(["slot:1", "slot:4"] as const)("keeping %s and its Recall result does not keep an unrelated spell payment", pool => {
  const { context, pay, change, preview, reverse } = paidTable();
  const before = wizardPlay({});
  const first = pay(100, "slot:1");
  const middle = wizardPlay({}, { spellRecall: { roll: 2, slotLevel: 1, retained: false, revision: 3 } });
  const after = wizardPlay({}, { spellRecall: { roll: 1, slotLevel: 4, retained: false, revision: 5 } });
  first.sheetUse!.cast = reactionCast(before, middle, 1);
  pay(100, "slot:4").sheetUse!.cast = reactionCast(middle, after, 1);
  change(100, pool, 0);
  context.wizards = new Map([[100, wizardStand({ play: after, buildRevision: 1 })]]);
  const rewind = planReversal(context, preview("rewind", first));
  if (!rewind.ok) throw new Error(rewind.reason);
  const other = pool === "slot:4" ? "slot:1" : "slot:4";
  expect(rewind.preview.kept).toEqual([{ entityId: 100, poolId: pool }]);
  expect([...rewind.pools.get(100)!.keys()]).toEqual([other]);
  const kept = reverseReactionCasts(after, 1, rewind.casts.get(100) ?? [], false);
  expect(kept).toEqual(pool === "slot:4" ? after : middle);
  expect(reverse("rewind", first).ok).toBe(true);
  context.wizards.set(100, wizardStand({ play: kept, buildRevision: 1 }));
  const redo = planReversal(context, preview("redo", first));
  if (!redo.ok) throw new Error(redo.reason);
  expect([...redo.pools.get(100)!.keys()]).toEqual([other]);
  expect(reverseReactionCasts(kept, 1, redo.casts.get(100) ?? [], true)).toEqual(after);
});

test("a retained Wizard roll with no pool still needs access and a current choice", () => {
  const { record, context, preview } = paidTable();
  const before = wizardPlay({});
  const next = wizardPlay({}, { spellRecall: { roll: 1, slotLevel: 1, retained: true, revision: 3 } });
  const action = record({ type: "namedReaction", values: { targetId: 0 } });
  action.wizard = [wizardChange(100, 0, { play: before, buildRevision: 1 }, next, [], "wizard")!];
  context.wizards = new Map([[100, wizardStand({ play: next, buildRevision: 1 })]]);
  expect(previewReversal(context, "undo", action.operationId)).toMatchObject({ ok: false, reason: "forbidden" });
  context.mayReadCast = () => true;
  const review = preview("undo", action);
  context.wizards.set(100, wizardStand({ play: before, buildRevision: 1 }));
  expect(planReversal(context, review)).toMatchObject({ ok: false, reason: "resource" });
});

test.each(["pool", "body", "armor", "build"] as const)("a moved %s keeps just the linked form, price and Field across Rewind and Redo", moved => {
  const { context, change, pay, preview, commit } = paidTable();
  const shape = pay(100, "wild" as PcPoolId);
  const state = { shape: { form: 0, hours: 1, worn: [] }, clocks: [{ effect: "shape" as const, rounds: 600 }] };
  shape.druid = [{ entityId: 100, instanceId: 0, buildRevision: 2, use: "druid", pools: shape.sheetUse!.pools,
    before: {}, after: state }];
  delete shape.sheetUse;
  shape.artificerFields = [{ entityId: 100, instanceId: 0, amount: 12 }];
  const field = { classId: "guardian" as PcClassId, fieldOnReset: 12 };
  context.artificerBoardFields = new Map([[100, { buildRevision: 2, wearsGuardian: moved !== "armor", state: field }]]);
  context.druids = new Map([[100, { buildRevision: moved === "build" ? 3 : 2, state: moved === "body" ? {} : state }]]);
  if (moved === "pool") change(100, "wild", 0);
  expect(previewReversal(context, "undo", shape.operationId)).toMatchObject({ ok: false, reason: "resource" });
  pay(100, "slot:1" as PcPoolId);
  const review = preview("rewind", shape);
  expect(review.kept).toEqual([{ entityId: 100, poolId: "wild" }]);
  expect(review).not.toHaveProperty("keptFields");
  const plan = planReversal(context, review);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.druids.size).toBe(0);
  expect(plan.keptFields).toContainEqual({ entityId: 100, key: "druid/shape" });
  expect(plan.keptArtificerFields).toEqual([100]);
  expect([...plan.pools.get(100)!.keys()]).toEqual(["slot:1"]);
  commit(review);
  Object.assign(context.history.at(-1)!.reversal!, { keptFields: plan.keptFields, keptArtificerFields: plan.keptArtificerFields });
  context.druids = new Map([[100, { buildRevision: 2, state: {} }]]);
  context.artificerBoardFields = new Map([[100, { buildRevision: 2, wearsGuardian: true, state: { classId: field.classId, field: 12 } }]]);
  context.poolOf = () => ({ spent: 0, at: null });
  const redo = planReversal(context, preview("redo", shape));
  if (!redo.ok) throw new Error(redo.reason);
  expect(redo.druids.size).toBe(0);
  expect(redo.artificerFields.size).toBe(0);
  expect(redo.pools.get(100)?.get("slot:1" as PcPoolId)?.spent).toBe(1);
});

test.each(["masteryDeath", "deflect"] as const)("a retained payment skips the existing %s decision but leaves another owner independent", grant => {
  const { context, change, pay, record, preview } = paidTable();
  const pool = "focus" as PcPoolId;
  const classId = "monk" as PcClassId;
  const last = { grant, featureId: grant as PcFeatureId, name: grant, result: "Paid" };
  const monk = { buildRevision: 1, classId, after: { effects: [], last } };
  const stand = { buildRevision: 1, state: { classId, effects: [], last } };
  const first = grant === "masteryDeath" ? record(damage(0, 2), damage(1, 2)) : pay(100, pool);
  if (grant === "masteryDeath") {
    first.monk = [100, 101].map(entityId => ({ entityId, instanceId: entityId - 100, monk,
      pools: [{ poolId: pool, label: "Focus", before: { spent: 0, at: null }, after: change(entityId, pool, 1) }] }));
    context.boardMonks = new Map([[100, stand], [101, stand]]);
  } else {
    first.sheetUse!.monk = monk;
    pay(101, pool).sheetUse!.monk = monk;
    context.monkOf = () => stand;
  }
  change(100, pool, 0);
  const plan = planReversal(context, preview("rewind", first));
  if (!plan.ok) throw new Error(plan.reason);
  expect([...plan.pools.keys()]).toEqual([101]);
  expect([...plan.monks.keys()]).toEqual([101]);
});

test.each(["druid", "reaction"])("keeping a %s payment also keeps its Monk consequence without holding an unrelated slot", kind => {
  const { context, change, pay, preview } = paidTable();
  const focus = "focus" as PcPoolId;
  const slot = "slot:1" as PcPoolId;
  const first = pay(100, focus);
  const classId = "monk" as PcClassId;
  const cloak = { grant: "oldCloak", key: "oldCloak", label: "Invisible", duration: "special", featureId: "cloak" as PcFeatureId } as const;
  const monk = { buildRevision: 1, classId, before: { effects: [cloak] }, after: { effects: [] } };
  first.monk = [{ entityId: 100, instanceId: 0, monk }];
  if (kind === "druid") {
    first.druid = [{ entityId: 100, instanceId: 0, buildRevision: 1, use: "druid",
      before: {}, after: {}, pools: first.sheetUse!.pools }];
    delete first.sheetUse;
    context.druids = new Map([[100, { buildRevision: 1, state: {} }]]);
  }
  context.boardMonks = new Map([[100, { buildRevision: 1, state: { classId, effects: [] } }]]);
  pay(100, slot);
  change(100, focus, 0);
  const rewind = planReversal(context, preview("rewind", first));
  if (!rewind.ok) throw new Error(rewind.reason);
  expect(rewind.monks.size).toBe(0);
  expect([...rewind.pools.get(100)!.keys()]).toEqual([slot]);
  expect(rewind.preview.kept).toEqual([{ entityId: 100, poolId: focus }]);
});

test("a spent free redirect remains spent on Redo even when it later matches the old offer", () => {
  const { context, record, preview, commit } = table();
  const classId = "monk" as PcClassId;
  const redirect = { key: "redirect", grant: "deflect", featureId: "deflect" as PcFeatureId,
    label: "Melee redirect available", duration: "turn" } as const;
  const action = record({ type: "namedReaction", values: { targetId: 0 } });
  action.sheetUse = { entityId: 100, use: { name: "Deflect", costs: [], spell: false }, pools: [],
    monk: { buildRevision: 1, classId, after: { effects: [redirect] } } };
  context.monkOf = () => ({ buildRevision: 1, state: { classId, effects: [] } });
  expect(previewReversal(context, "rewind", action.operationId)).toMatchObject({ ok: false, reason: "forbidden" });
  context.mayReadCast = () => true;
  expect(previewReversal(context, "undo", action.operationId)).toMatchObject({ ok: false, reason: "resource" });
  const rewind = preview("rewind", action);
  expect(rewind).not.toHaveProperty("keptFields");
  commit(rewind);
  const redo = planReversal(context, preview("redo", action));
  if (!redo.ok) throw new Error(redo.reason);
  expect(redo.monks.size).toBe(0);
});

test("a missing older Beast cancels the unsupported Hide and leaves the covered form and its remaining time", () => {
  const { context, record, preview } = table();
  context.state.entityStates[0].tempHp = 5;
  const end = record({ type: "setTempHp", values: { targetId: 0, tempHp: 0 } });
  const shape = { form: 0, hours: 1, worn: [] };
  const clock = { effect: "shape" as const, rounds: 210 };
  const spell = (guardianAt: number) => ({
    shape: { form: "guardian" as const, guardianAt, hours: 1, worn: [], guardianTemp: true as const },
    covered: shape, clocks: [clock, { effect: "guardian" as const, rounds: 45 }],
  });
  const ordinary = { shape, clocks: [clock] };
  end.druid = [{ entityId: 100, instanceId: 0, buildRevision: 2, pools: [], before: spell(2), after: ordinary }];
  context.druids = new Map([[100, { buildRevision: 2, knownCount: 1, guardianAt: 5, state: spell(5) }]]);
  const plan = planReversal(context, preview("rewind", end));
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.druids.get(100)).toEqual(ordinary);
  expect(plan.restored.entityStates[0].tempHp).toBe(0);
});

test("later Stars and a private change to just one duration survive correcting a turn", () => {
  const { context, record, preview } = table();
  const turn = record(next);
  const times = (shape: number, call: number) => ({ clocks: [
    { effect: "shape" as const, rounds: shape }, { effect: "call" as const, rounds: call },
  ] });
  turn.druid = [{ entityId: 100, instanceId: 0, buildRevision: 1, before: times(600, 60), after: times(599, 59), pools: [] }];
  const current = times(599, 25);
  context.druids = new Map([[100, { buildRevision: 1, state: { ...current, constellation: "archer",
    clocks: [...current.clocks, { effect: "stars", rounds: 100 }] } }]]);
  const offered = preview("undo", turn);
  expect(Object.keys(offered)).not.toContain("keptFields");
  const plan = planReversal(context, offered);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.druids.get(100)).toEqual({ constellation: "archer", clocks: [...times(600, 25).clocks, { effect: "stars", rounds: 100 }] });
  expect(plan.keptFields).toEqual([{ entityId: 100, key: "druid/clock/call" }]);
});

test.each(["undo", "rewind", "moved clock", "kept cost"] as const)("a slot-paid summon owns its checks and clock but neither can retain the spell · %s", kind => {
  const { context, record, pay, stand, change, reverse } = paidTable();
  const slot = "slot:2" as PcPoolId;
  const cast = pay(100, slot);
  const owner = { entityId: 100, instanceId: 0, buildRevision: 1 };
  const summon = (...checks: number[]): DruidStand["state"] => ({
    call: { at: 3, kind: "beast", choice: 0, rank: 2, hp: 20, attack: 6, dc: 14, proficiency: 3, modifier: 3,
      ...(checks.length && { concentrationSaves: checks }) },
    clocks: [{ effect: "call", rounds: 600 }],
  });
  cast.druid = [{ ...owner, use: "druid", pools: cast.sheetUse!.pools, before: {}, after: summon() }];
  delete cast.sheetUse;
  context.state.entityStates[0].tempHp = 40;
  const first = record(damage(0, 4));
  first.druid = [{ ...owner, pools: [], before: summon(), after: summon(10) }];
  const second = record(damage(0, 24));
  second.druid = [{ ...owner, pools: [], before: summon(10), after: summon(10, 12) }];
  const keep = kind === "kept cost";
  const actor = { buildRevision: 1, state: keep ? summon(10, 12) : summon(12) };
  if (kind === "moved clock") actor.state.clocks = [{ effect: "call", rounds: 500 }];
  context.druids = new Map([[100, actor]]);
  if (keep) change(100, slot, 0); // Same count but a new change stamp.
  for (const hit of kind === "undo" ? [second, first] : []) {
    expect(reverse("undo", hit)).toMatchObject({ ok: true });
    expect(actor.state).toEqual(summon(12));
    expect(stand(100, slot).spent).toBe(1);
  }
  const takeBack = kind === "undo" ? "undo" : "rewind";
  for (const direction of [takeBack, "redo", takeBack] as const) {
    expect(reverse(direction, cast)).toMatchObject({ ok: true });
    expect(stand(100, slot).spent).toBe(keep || direction === "redo" ? 1 : 0);
    expect(actor.state).toEqual(keep ? summon(10, 12) : direction === "redo" ? summon() : {});
    expect(context.state.entityStates[0].tempHp).toBe(direction === "redo" && kind !== "undo" ? 12 : 40);
  }
});

test("a free deliberate Druid use requires access at both review and commit even without a pool or reaction", () => {
  const { context, record, preview } = table();
  const row = record({ type: "setTempHp", values: { targetId: 0, tempHp: 8 } });
  row.druid = [{ entityId: 100, instanceId: 0, buildRevision: 1, use: "druid", pools: [],
    before: {}, after: { step: true } }];
  context.druids = new Map([[100, { buildRevision: 1, state: { step: true } }]]);
  context.mayReadCast = id => id === 100;
  const offer = preview("undo", row);
  expect(planReversal(context, offer).ok).toBe(true);
  context.mayReadCast = () => false;
  expect(previewReversal(context, "undo", row.operationId)).toEqual({ ok: false, reason: "forbidden" });
  expect(planReversal(context, offer)).toEqual({ ok: false, reason: "forbidden" });
});

test("a retained slot still requires permission for its private cast and never enters the pool walk", () => {
  const { context, record, preview } = table();
  const row = record({ type: "namedReaction", values: { targetId: 0 } });
  row.sheetUse = { entityId: 100, use: { name: "Shield", spell: true, costs: [] }, pools: [] };
  row.druid = [{ entityId: 100, instanceId: 0, buildRevision: 1, use: "reaction", pools: [],
    before: { step: true }, after: {} }];
  context.druids = new Map([[100, { buildRevision: 1, state: {} }]]);
  context.mayReadCast = () => true;
  const offer = preview("undo", row);
  const accepted = planReversal(context, offer);
  if (!accepted.ok) throw new Error(accepted.reason);
  expect(accepted.pools.size).toBe(0);
  expect(accepted.druids.get(100)).toEqual({ step: true });
  context.mayReadCast = () => false;
  expect(planReversal(context, offer)).toEqual({ ok: false, reason: "forbidden" });
});

test("a kept Guardian pool on the same PC never skips an unrelated Artificer cast and slot", () => {
  const { context, pay, change, preview } = paidTable();
  const classId = "inventor" as PcClassId;
  const guardian = pay(100, "guardian" as PcPoolId);
  guardian.sheetUse!.artificer = { build: 1, after: { classId }, owner: {} };
  const cast = { spellId: "shield" as PcSpellId, revision: 5, focus: "held:tinker's tools" };
  const shield = pay(100, "slot:1" as PcPoolId);
  shield.sheetUse!.artificer = { build: 1, before: { classId }, after: { classId, cast } };
  context.mayReadCast = () => true;
  context.artificerOf = () => ({ buildRevision: 1, state: { classId, cast, last: "Later message" }, items: [] });
  change(100, "guardian", 0); // Same count, different stamp.
  const review = preview("rewind", guardian);
  expect(review.kept).toEqual([{ entityId: 100, poolId: "guardian" }]);
  expect(review).not.toHaveProperty("keptArtificer");
  const plan = planReversal(context, review);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.keptArtificer).toEqual(new Set([guardian.operationId]));
  expect(plan.pools.get(100)?.get("slot:1" as PcPoolId)).toEqual({ spent: 0, at: null });
  context.artificerOf = () => ({ buildRevision: 2, state: { classId, cast }, items: [] });
  expect(planReversal(context, review)).toMatchObject({ ok: false, reason: "stale" });
  expect(preview("rewind", guardian).kept).toEqual([{ entityId: 100, poolId: "guardian" }, { entityId: 100, poolId: "slot:1" }]);
});

test("an automatic Field skip follows only its owner through Redo, and legacy reversals skipped none", () => {
  const { context, record, preview, commit } = table();
  const classId = "guardian" as PcClassId;
  const second = { ...binding, entityId: 101, instanceId: 1, bindingGeneration: "run:12:1" };
  context.bindings = [binding, second];
  record({ type: "setTempHp", values: { targetId: 0, tempHp: 9 } }, { type: "setTempHp", values: { targetId: 1, tempHp: 9 } });
  const hit = record(damage(0, 9), damage(1, 9));
  hit.pcAuthority = [binding, second];
  hit.artificerFields = hit.pcAuthority.map(({ entityId, instanceId }) => ({ entityId, instanceId, amount: 9 }));
  const spent = { buildRevision: 2, wearsGuardian: true, state: { classId, fieldOnReset: 9 } };
  context.artificerBoardFields = new Map([[100, { ...spent, wearsGuardian: false }], [101, spent]]);
  const undo = preview("undo", hit);
  expect(undo).not.toHaveProperty("keptArtificerFields");
  const plan = planReversal(context, undo);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.keptArtificerFields).toEqual([100]);
  commit(undo);
  const prior = context.history.at(-1)!.reversal!;
  prior.keptArtificerFields = plan.keptArtificerFields;
  const active = { ...spent, state: { classId, field: 9 } };
  context.artificerBoardFields = new Map([[100, active], [101, active]]);
  const redo = preview("redo", hit);
  expect(redo).not.toHaveProperty("keptArtificerFields");
  const replayed = () => {
    const result = planReversal(context, redo);
    if (!result.ok) throw new Error(result.reason);
    return [...result.artificerFields.keys()];
  };
  expect(replayed()).toEqual([101]);
  delete prior.keptArtificerFields;
  expect(replayed()).toEqual([100, 101]);
});

test("A rewind lists what it keeps in a fixed order, still refuses a sheet that cannot be read, and an older record kept nothing", () => {
  const { context, pay, change, preview, reverse } = paidTable();
  const first = pay(101, "b" as PcPoolId);
  pay(100, "b" as PcPoolId);
  pay(100, "a" as PcPoolId);
  pay(101, "a" as PcPoolId);
  for (const [entityId, poolId] of [[101, "b"], [100, "b"], [100, "a"]] as const) change(entityId, poolId, 0);
  const kept = [{ entityId: 100, poolId: "a" }, { entityId: 100, poolId: "b" }, { entityId: 101, poolId: "b" }];
  expect(preview("rewind", first).kept).toEqual(kept);
  const { poolOf } = context;
  context.poolOf = (entityId, poolId) => entityId === 100 ? undefined : poolOf!(entityId, poolId);
  expect(previewReversal(context, "rewind", first.operationId)).toEqual({ ok: false, reason: "forbidden" });
  context.poolOf = poolOf;
  expect(reverse("rewind", first).ok).toBe(true);
  expect(preview("redo", first).kept).toEqual(kept);
  delete context.history.at(-1)!.reversal!.kept;
  expect(previewReversal(context, "redo", first.operationId)).toEqual({ ok: false, reason: "resource" });
});

test("No chain of uses, changes by hand, Undo, rewind and Redo takes a cost twice, gives one back twice or loses one", () => {
  const did = { undo: 0, rewind: 0, redo: 0, kept: 0, keptRedo: 0 };
  fc.assert(fc.property(fc.array(fc.record({ step: fc.constantFrom("use", "use", "use", "hand", "hand", "undo", "rewind", "redo", "redo"), pick: fc.nat(20), second: fc.boolean() }),
    { minLength: 12, maxLength: 30 }), steps => {
    const t = paidTable();
    const uses: { row: ActionRecord; name: string; charged: boolean }[] = [];
    const byHand = new Map<string, number>();
    /** Given back or taken although it already was. */
    const twice: typeof uses = [];
    for (const { step, pick, second } of steps) {
      const entityId = second ? 101 : 100, poolId = (pick % 2 ? "a" : "b") as PcPoolId, name = `${entityId}/${poolId}`;
      if (step === "use") uses.push({ row: t.pay(entityId, poolId), name, charged: true });
      else if (step === "hand") {
        t.change(entityId, poolId, pick % 3);
        byHand.set(name, (byHand.get(name) ?? 0) + pick % 3);
      } else {
        const open = uses.filter(({ row }) => row.isEffective === (step !== "redo"));
        if (!open.length) continue;
        const done = t.reverse(step, open[pick % open.length].row);
        if (!done.ok) continue;
        did[step]++;
        if (done.preview.kept) did[step === "redo" ? "keptRedo" : "kept"]++;
        const moved = uses.filter(({ row, name }) => done.targets.includes(row) &&
          !done.preview.kept?.some(pool => `${pool.entityId}/${pool.poolId}` === name));
        twice.push(...moved.filter(({ charged }) => charged === (step === "redo")));
        for (const use of moved) use.charged = step === "redo";
      }
      for (const id of [100, 101]) for (const pool of ["a", "b"]) {
        expect(t.stand(id, pool).spent).toBe((byHand.get(`${id}/${pool}`) ?? 0) + uses.filter(use => use.charged && use.name === `${id}/${pool}`).length);
      }
      // Whatever stands has been paid.
      expect([...twice, ...uses.filter(({ row, charged }) => row.isEffective && !charged)]).toEqual([]);
    }
  }), { numRuns: 300, seed: 42 });
  for (const count of Object.values(did)) expect(count).toBeGreaterThan(20);
});

test("A lethal hit and its burial undo together under an unrelated Bless and redo exactly once", () => {
  const { context, record, preview, commit } = table();
  context.state.entityStates[1].tempHp = 2;
  const hit = record(damage(1, 14), { type: "moveToGrave", values: { targetId: 1 } });
  const conditions = [{ name: "Bless", startedOnRound: null, duration: null }];
  record({ type: "setConditions", values: { targetId: 0, conditions } });
  const board = structuredClone(context.state);
  const undo = preview("undo", hit);
  expect(context.state).toEqual(board);
  expect(commit(undo)).toEqual([{ encounterId: 12, operationVersion: 1, isEffective: false }]);
  expect(context.state.initiativeOrder).toEqual([0, 1]);
  expect(context.state.entityStates[1]).toMatchObject({ tempHp: 2, currentHp: 10, inGrave: false });
  expect(context.state.entityStates[0].conditions).toEqual(conditions);
  const redo = preview("redo", hit);
  expect(commit(redo)).toEqual([{ encounterId: 12, operationVersion: 1, isEffective: true }]);
  expect(context.state.entityStates).toEqual(board.entityStates);
  expect(context.state.initiativeOrder).toEqual([0]);
  expect(planReversal(context, redo)).toMatchObject({ ok: false, reason: "stale" });
  expect(planReversal(context, { ...undo, version: context.state.version })).toMatchObject({ ok: false, reason: "stale" });
});

test("The first dependent heal blocks even after HP cycles back, and a capped heal blocks with no delta", () => {
  const { context, record } = table();
  const hit = record(damage(0, 2));
  record(damage(1, 3));
  const heal = record({ type: "heal", values: { targetId: 0, amount: 2 } });
  const capped = record({ type: "heal", values: { targetId: 0, amount: 1 } });
  expect(capped.changes).toEqual([]);
  record(damage(0, 2));
  for (const [action, blocker] of [[hit, heal], [heal, capped]]) {
    expect(previewReversal(context, "undo", action.operationId)).toEqual({
      ok: false, reason: "dependency", blockerId: blocker.operationId,
    });
  }
});

test("A rewind binds every live target in order and invalidates old turns, stale or partial previews cannot apply", () => {
  const { context, record, preview, commit } = table();
  const hit = record(damage(0, 2));
  const turn = record(next);
  const old = preview("rewind", hit);
  const heal = record({ type: "heal", values: { targetId: 0, amount: 1 } });
  expect(planReversal(context, old).ok).toBe(false);
  const rewind = preview("rewind", hit);
  expect(rewind.targets.map(t => t.operationId)).toEqual([hit.operationId, turn.operationId, heal.operationId]);
  expect(planReversal(context, { ...rewind, targets: rewind.targets.slice(0, 2) }).ok).toBe(false);
  expect(planReversal(context, { ...rewind, targets: rewind.targets.slice(1) }).ok).toBe(false);
  expect(planReversal(context, { ...rewind, runId: "old" }).ok).toBe(false);
  commit(rewind);
  expect(context.state).toMatchObject({ currentTurn: 0, turnGeneration: 2 });
  expect(context.state.entityStates[0].currentHp).toBe(10);
  const redo = preview("redo", hit);
  expect(commit(redo).map(row => row.operationVersion)).toEqual([1, 2, 3]);
  expect(context.state).toMatchObject({ currentTurn: 1, turnGeneration: 3 });
  expect(context.state.entityStates[0].currentHp).toBe(9);
});

test("A saved capped heal cannot come back while its earlier writer is undone", () => {
  const { context, record, preview, commit } = table();
  const hit = record(damage(0, 1));
  const heal = record({ type: "heal", values: { targetId: 0, amount: 2 } });
  const capped = record({ type: "heal", values: { targetId: 0, amount: 1 } });
  commit(preview("undo", capped));
  commit(preview("undo", heal));
  commit(preview("undo", hit));
  expect(previewReversal(context, "redo", capped.operationId)).toMatchObject({ ok: false, reason: "dependency" });
  commit(preview("redo", hit));
  commit(preview("redo", heal));
  commit(preview("redo", capped));
  expect(context.state.entityStates[0].currentHp).toBe(10);
});

test("Replacement elsewhere invalidates an unchanged preview, and release blocks rewind even after re-add", () => {
  const { context, record, preview } = table();
  const unrelated = record(damage(1, 1));
  const hit = record(damage(0, 1));
  hit.pcAuthority = [binding];
  const undo = preview("undo", hit);
  context.bindings = [{ ...binding, encounterId: 20 }];
  expect(planReversal(context, undo)).toMatchObject({ ok: false, reason: "handoff" });
  const release = record(removeEntity(0));
  release.pcAuthority = [{ ...binding, kind: "release" }];
  const claim = record(addEntity(100));
  const newBinding = { ...binding, instanceId: 2, bindingGeneration: "run:12:2" };
  claim.pcAuthority = [{ ...newBinding, kind: "claim" }];
  context.bindings = [newBinding];
  expect(previewReversal(context, "undo", hit.operationId)).toMatchObject({ ok: false, reason: "handoff" });
  expect(previewReversal(context, "rewind", release.operationId)).toMatchObject({ ok: false, reason: "handoff" });
  expect(previewReversal(context, "undo", unrelated.operationId).ok).toBe(true);
});

test("Only the original player with live membership and control can correct their own command", () => {
  const { context, record, preview, profilesByTemplateId } = table();
  context.viewer = player;
  const hit = record(damage(1, 2));
  const undo = preview("undo", hit);
  expect(previewReversal(context, "rewind", hit.operationId).ok).toBe(false);
  context.viewer = { ...player, userId: 8 };
  expect(planReversal(context, undo).ok).toBe(false);
  context.viewer = { ...player, isCurrentMember: false };
  expect(planReversal(context, undo).ok).toBe(false);
  context.viewer = player;
  profilesByTemplateId.set(100, combatProfile(100));
  expect(planReversal(context, undo)).toMatchObject({ ok: false, reason: "forbidden" });
});

test("a hit on a different player's Wizard expires Verses privately, with authority checked again at commit", () => {
  const { context, record, preview, commit, profilesByTemplateId } = table();
  profilesByTemplateId.set(101, combatProfile(101, { role: "pc", controllerUserIds: [8] }));
  context.viewer = player;
  context.mayReadCast = () => false;
  const privateOffer = wizardPlay({ volumes: [{ rowId: "verses", spells: [], offeredHp: 13 }] });
  const expired = expireVolumeTriggers(privateOffer);
  const attach = (action: ActionRecord) => {
    action.wizard = [wizardChange(101, 1, { play: privateOffer, buildRevision: 2 }, expired)!];
    context.wizards = new Map([[101, wizardStand({ play: expired, buildRevision: 2 })]]);
  };
  const hit = record(damage(1, 2));
  attach(hit);
  const undo = preview("undo", hit);
  expect(JSON.stringify(undo)).not.toMatch(/offeredHp|verses|timed|keptFields/i);
  const result = planReversal(context, undo);
  if (!result.ok) throw new Error(result.reason);
  expect(reverseReactionCasts(expired, 2, result.casts.get(101)!, false)).toEqual(privateOffer);
  profilesByTemplateId.set(100, combatProfile(100, { role: "pc", controllerUserIds: [] }));
  expect(planReversal(context, undo)).toMatchObject({ ok: false, reason: "forbidden" });
  profilesByTemplateId.set(100, combatProfile(100, { role: "pc", controllerUserIds: [7] }));
  context.state.entityStates[1].hidden = true;
  expect(planReversal(context, undo).ok).toBe(false);
  context.state.entityStates[1].hidden = false;
  commit(undo);
  context.wizards!.set(101, wizardStand({ play: privateOffer, buildRevision: 2 }));
  commit(preview("redo", hit));
  const forged = record(damage(1, 1), { type: "setTempHp", values: { targetId: 1, tempHp: 0 } });
  attach(forged);
  expect(previewReversal(context, "undo", forged.operationId)).toMatchObject({ ok: false, reason: "forbidden" });
});

test("A second player with a combatant in play cannot undo or redo the first player's command", () => {
  const { context, record, preview, commit, profilesByTemplateId } = table();
  profilesByTemplateId.set(101, combatProfile(101, { controllerUserIds: [8] }));
  context.viewer = player;
  const hit = record(damage(1, 2));
  const other = { ...player, userId: 8 };
  context.viewer = other;
  // The same combatants authorize this player's own hit, so only authorship can refuse.
  expect(previewReversal(context, "undo", record(damage(0, 1)).operationId).ok).toBe(true);
  expect(previewReversal(context, "undo", hit.operationId)).toEqual({ ok: false, reason: "forbidden" });
  context.viewer = player;
  commit(preview("undo", hit));
  context.viewer = other;
  expect(previewReversal(context, "redo", hit.operationId)).toEqual({ ok: false, reason: "forbidden" });
});

test.each(["undo", "rewind"] as const)("A player cannot redo what the GM took back with %s, the GM still can", kind => {
  const { context, record, preview, commit } = table();
  const gm = context.viewer;
  context.viewer = player;
  const hit = record(damage(1, 4));
  commit(preview("undo", hit));
  commit(preview("redo", hit));
  context.viewer = gm;
  commit(preview(kind, hit));
  const offered = preview("redo", hit);
  context.viewer = player;
  const before = structuredClone(context.state);
  expect(previewReversal(context, "redo", hit.operationId)).toEqual({ ok: false, reason: "forbidden" });
  expect(planReversal(context, offered)).toEqual({ ok: false, reason: "forbidden" });
  expect(context.state).toEqual(before);
  context.viewer = gm;
  commit(preview("redo", hit));
  expect(context.state.entityStates[1].currentHp).toBe(6);
  // The GM's redo makes the hit effective again, so its author may undo and redo it as usual.
  context.viewer = player;
  commit(preview("undo", hit));
  commit(preview("redo", hit));
  expect(context.state.entityStates[1].currentHp).toBe(6);
});

test("A player cannot redo their share of a GM rewind that took back several actions", () => {
  const { context, record, preview, commit } = table();
  const gm = context.viewer;
  context.viewer = player;
  const hit = record(damage(1, 4));
  context.viewer = gm;
  record(damage(0, 1));
  commit(preview("rewind", hit));
  context.viewer = player;
  expect(previewReversal(context, "redo", hit.operationId)).toEqual({ ok: false, reason: "forbidden" });
});

test("A player may correct an effect on a visible target although its unchanged source is hidden", () => {
  const { context, change, apply, commit, preview } = effectTable();
  context.state.entityStates.push(encounterEntity(2, { hidden: true }));
  context.state = normalize({ ...context.state, nextInstanceId: 3 });
  change({ ...apply, source: 2 });
  const app = context.state.effects!.applications[0];
  context.viewer = player;
  const removed = change({ type: "remove", applicationId: app.id, revision: app.revision }, [2]);
  commit(preview("undo", removed));
  expect(context.state.effects!.applications).toEqual([app]);
  commit(preview("redo", removed));
  expect(context.state.effects!.applications).toEqual([]);
});

test("A player may correct dropping the first save of an effect whose other saves follow a hidden source", () => {
  const { context, change, apply, commit, preview } = effectTable();
  context.state.entityStates.push(encounterEntity(2, { hidden: true }));
  context.state = normalize({ ...context.state, nextInstanceId: 3 });
  const save = (anchor: "target" | "source", ability: "dex" | "wis" | "str") => ({ anchor, boundary: "end", ability,
    dc: { kind: "fixed", value: 12 }, onSuccess: "endRecipient", onFailure: "continue" }) as const;
  const saves = [save("target", "dex"), save("source", "wis"), save("source", "str")];
  change({ ...apply, source: 2, preset: { name: "Ward", saves } });
  const app = context.state.effects!.applications[0];
  context.viewer = player;
  const edit = change({ type: "edit", applicationId: app.id, revision: app.revision, overrides: { saves: saves.slice(1) } }, [2]);
  const abilities = () => context.state.effects!.applications[0].snapshot.saves!.map(({ ability }) => ability);
  commit(preview("undo", edit));
  expect(abilities()).toEqual(["dex", "wis", "str"]);
  commit(preview("redo", edit));
  expect(abilities()).toEqual(["wis", "str"]);
});

test.each<[string, EffectChange]>([
  ["concentration", { type: "edit", applicationId: 1, revision: 1, overrides: { concentration: true }, concentration: "replace" }],
  ["a turn anchor", { type: "edit", applicationId: 1, revision: 1,
    overrides: { duration: { kind: "nextTurn", anchor: "source", boundary: "end" } } }],
])("A player cannot correct an edit that gave %s to a source that has since hidden, the GM can", (_, command) => {
  for (const kind of ["undo", "redo"] as const) {
    const { context, change, apply, commit, preview } = effectTable();
    const gm = context.viewer;
    context.state.entityStates.push(encounterEntity(2));
    context.state = normalize({ ...context.state, nextInstanceId: 3 });
    change({ ...apply, source: 2 });
    context.viewer = player;
    const edit = change(command);
    if (kind === "redo") commit(preview("undo", edit));
    expect(previewReversal(context, kind, edit.operationId).ok).toBe(true);
    context.state.entityStates[2].hidden = true;
    expect(previewReversal(context, kind, edit.operationId)).toEqual({ ok: false, reason: "forbidden" });
    context.viewer = gm;
    commit(preview(kind, edit));
  }
});

function effectTable() {
  const board = table();
  const { context, profilesByTemplateId, record } = board;
  profilesByTemplateId.set(101, combatProfile(101, { controllerUserIds: [7] }));
  function change(command: EffectChange, references = [0]) {
    const previous = context.state.effects!;
    const nextEffects = changeEffects(previous, rosterState(context.state), command)!;
    const { keys, after, nextId } = effectDelta(previous, nextEffects)!;
    return record({ type: "effectChange", values: {
      kind: "manual", keys, resolved: after, nextId, affectedIds: [1], references,
    } });
  }
  const apply = { type: "apply", source: 0, preset: { name: "Ward" }, targets: [{ instanceId: 1 }] } satisfies EffectChange;
  const origin = { kind: "library", id: 17, revision: 1 } as const;
  return { ...board, change, apply, origin };
}

test.each(["undo", "redo"] as const)("A player needs current control of the preset source for %s", kind => {
  const { context, profilesByTemplateId, change, apply, origin, commit, preview } = effectTable();
  const gm = context.viewer;
  context.viewer = player;
  const action = change({ ...apply, origin });
  if (kind === "redo") commit(preview("undo", action));
  const offered = preview(kind, action);

  profilesByTemplateId.set(100, combatProfile(100, { role: "pc", controllerUserIds: [8] }));
  expect(previewReversal(context, kind, action.operationId)).toMatchObject({ ok: false, reason: "forbidden" });
  expect(planReversal(context, offered)).toMatchObject({ ok: false, reason: "forbidden" });
  context.viewer = gm;
  commit(preview(kind, action));
  expect(context.state.effects!.applications).toHaveLength(kind === "redo" ? 1 : 0);
});

test("A participant can correct edits to another caster's preset and manual effects from that caster", () => {
  const { context, profilesByTemplateId, change, apply, origin, commit, preview } = effectTable();
  profilesByTemplateId.set(100, combatProfile(100, { role: "pc", controllerUserIds: [8] }));
  change({ ...apply, origin });
  const app = context.state.effects!.applications[0];
  context.viewer = player;
  const edit = change({ type: "edit", applicationId: app.id, revision: app.revision, overrides: { reference: "Updated" } });
  commit(preview("undo", edit));
  commit(preview("redo", edit));
  expect(context.state.effects!.applications[0].snapshot.reference).toBe("Updated");
  const manual = change(apply);
  commit(preview("undo", manual));
  expect(context.state.effects!.applications).toHaveLength(1);
});

test("A player needs the original turn actor and cannot reverse an older turn", () => {
  const { context, record, preview, profilesByTemplateId } = table();
  context.viewer = player;
  const turn = record(next);
  const undo = preview("undo", turn);
  profilesByTemplateId.set(100, combatProfile(100));
  expect(planReversal(context, undo).ok).toBe(false);
  profilesByTemplateId.set(100, combatProfile(100, { controllerUserIds: [7] }));
  record(next);
  expect(previewReversal(context, "undo", turn.operationId)).toMatchObject({ ok: false, reason: "dependency" });
});

test("A lifecycle event anywhere in a batch is a barrier even when combat returns to running", () => {
  const { context, record } = table();
  const hit = record(damage(1, 1));
  const reset = record(damage(1, 1), { type: "resetEncounter", values: {} }, { type: "startCombat", values: {} });
  for (const row of [hit, reset]) expect(previewReversal(context, "undo", row.operationId).ok).toBe(false);
  const last = record(damage(0, 1));
  record({ type: "endCombat", values: {} });
  expect(previewReversal(context, "undo", last.operationId)).toMatchObject({ ok: false, reason: "boundary" });
});

test("Restoring a removed member preserves unsorted roster order and does not allocate another ID", () => {
  const { context, record, preview, commit } = table();
  context.state = normalize(encounterState([encounterEntity(5), encounterEntity(2), encounterEntity(3)]));
  const before = structuredClone(context.state);
  const remove = record(removeEntity(2), removeEntity(5));
  commit(preview("undo", remove));
  expect(context.state.entityStates).toEqual(before.entityStates);
  expect(context.state.nextInstanceId).toBe(6);
});

function expectOrderedCorrection(game: ReturnType<typeof table>, first: ActionRecord, later: ActionRecord) {
  const { context, commit, preview } = game;
  expect.soft(previewReversal(context, "undo", first.operationId)).toMatchObject({
    ok: false, reason: "dependency", blockerId: later.operationId,
  });
  commit(preview("undo", later));
  commit(preview("undo", first));
  expect(previewReversal(context, "redo", later.operationId)).toMatchObject({
    ok: false, reason: "dependency", blockerId: first.operationId,
  });
  commit(preview("redo", first));
  commit(preview("redo", later));
}

test.each(["burial", "lethal hit", "parking"])("an empty %s still spends the successor's start", path => {
  const game = effectTable();
  const { change, apply, record } = game;
  change({ ...apply, preset: { name: "Ward", duration: { kind: "nextTurn", anchor: "target", boundary: "start" } } });
  const removed = change({ type: "remove", applicationId: 1, revision: 1 });
  const burial = { type: "moveToGrave", values: { targetId: 0 } } satisfies DnD5eEncounterEvent;
  const placement = path === "parking" ? record({ type: "rosterChange", values: { type: "park", memberIds: [0] } })
    : path === "lethal hit" ? record(damage(0, 10), burial) : record(burial);
  expectOrderedCorrection(game, removed, placement);
  expect(currentSlot(rosterState(game.context.state))?.memberIds).toEqual([1]);
});

test("leaving the acting slot spends an outgoing save boundary, but parking freezes it", () => {
  for (const park of [false, true]) {
    const game = effectTable();
    const { change, apply, record, preview, commit } = game;
    change({ ...apply, source: 1, preset: { name: "Ward", saves: [{
      anchor: { instanceId: 0 }, boundary: "end", ability: "wis", dc: { kind: "fixed", value: 14 },
      onSuccess: "endRecipient", onFailure: "continue",
    }] } });
    const removed = change({ type: "remove", applicationId: 1, revision: 1 });
    if (park) {
      record({ type: "rosterChange", values: { type: "park", memberIds: [0] } });
      commit(preview("undo", removed));
    } else {
      const burial = record({ type: "moveToGrave", values: { targetId: 0 } });
      expectOrderedCorrection(game, removed, burial);
    }
    expect(game.context.state.effects!.applications).toHaveLength(park ? 1 : 0);
  }
});

test("changing a representative and restoring a group member spend no start", () => {
  const { context, change, apply, record, commit, preview } = effectTable();
  replayRosterChange(context.state, { type: "group", memberIds: [0, 1], name: "Pair", rollerId: 0 });
  change({ ...apply, preset: { name: "Ward", duration: { kind: "nextTurn", anchor: "target", boundary: "start" } } });
  const removed = change({ type: "remove", applicationId: 1, revision: 1 });
  record({ type: "moveToGrave", values: { targetId: 0 } });
  record({ type: "restoreFromGrave", values: { targetId: 0, hp: 10 } });
  commit(preview("undo", removed));
  expect(context.state.effects!.applications[0].recipients[0].clock?.remaining).toBe(1);
});

test.each([1, 2, 3, "park source"])("dismissed repeat checks depend on placement of actor and source only (%s)", targetId => {
  const game = effectTable();
  const { context, change, apply, record, commit, preview } = game;
  context.state = normalize(encounterState([encounterEntity(0), encounterEntity(1), encounterEntity(2), encounterEntity(3)]));
  change({ ...apply, source: 2, preset: { name: "Ward", saves: [{
    anchor: { instanceId: 0 }, boundary: "start", ability: "wis", dc: { kind: "fixed", value: 14 },
    onSuccess: "endRecipient", onFailure: "continue",
  }] } });
  const board = rosterState(context.state);
  const due = triggerBoundary(context.state.effects!, { board, slot: currentSlot(board)!, boundary: "start" }, board);
  context.state.effects = due;
  const [prompt] = due.pending;
  const resolved = resolveSaves(due, [{ pendingId: prompt.id, revision: prompt.revision, outcome: "dismiss" }])!;
  const { keys, after, nextId } = effectDelta(due, resolved.state)!;
  const dismissed = record({ type: "effectChange", values: {
    kind: "resolution", keys, resolved: after, nextId, affectedIds: [1], references: [0, 2], results: resolved.results,
  } });
  const placement = typeof targetId === "string"
    ? record({ type: "rosterChange", values: { type: "park", memberIds: [2] } })
    : record({ type: "moveToGrave", values: { targetId } });
  if (targetId === 3) commit(preview("undo", dismissed));
  else expectOrderedCorrection(game, dismissed, placement);
  expect(context.state.effects!.pending).toEqual(targetId === 3 ? [prompt] : []);
});

test.each(["removeLegacy", "setConditions"])("a clock removed by %s cannot return past its next start", path => {
  const game = effectTable();
  const { context, record, change } = game;
  record({ type: "setConditions", values: { targetId: 0, conditions: [{ name: "Bless", duration: 1, startedOnRound: null }] } });
  const removed = path === "removeLegacy" ? change({ type: "removeLegacy", id: 1 })
    : record({ type: "setConditions", values: { targetId: 0, conditions: [] } });
  record(next);
  expect(previewReversal(context, "undo", removed.operationId).ok).toBe(true);
  const wrap = record(next);
  expectOrderedCorrection(game, removed, wrap);
});

test("A timed condition reads the turn and cannot be redone after the clock moves on", () => {
  const { context, record, preview, commit } = table();
  const turn = record(next);
  const effect = record({
    type: "setConditions", values: { targetId: 0, conditions: [{ name: "Bless", duration: 2, startedOnRound: null }] },
  });
  expect(previewReversal(context, "undo", turn.operationId)).toMatchObject({
    ok: false, reason: "dependency", blockerId: effect.operationId,
  });
  commit(preview("undo", effect));
  const advanced = record(next);
  expect(previewReversal(context, "redo", effect.operationId)).toMatchObject({
    ok: false, reason: "dependency", blockerId: advanced.operationId,
  });
});

test("An undo keeps allocated IDs spent and redo restores the original numbered copy", () => {
  const { context, record, preview, commit } = table();
  delete context.state.entityStates[1].displayName;
  const add = record(addEntity(101));
  const members = structuredClone(context.state.entityStates);
  commit(preview("undo", add));
  expect(context.state.entityStates[1]).not.toHaveProperty("displayName");
  expect(context.state.nextInstanceId).toBe(3);
  commit(preview("redo", add));
  expect(context.state.entityStates).toEqual(members);
  expect(context.state.nextInstanceId).toBe(3);
});

test("A broken reversal link or mismatched current value cannot authorize a correction", () => {
  const { context, record, preview, commit } = table();
  const hit = record(damage(0, 1));
  const undo = preview("undo", hit);
  context.state.entityStates[0].currentHp = 6;
  expect(planReversal(context, undo)).toMatchObject({ ok: false, reason: "mismatch" });
  context.state.entityStates[0].currentHp = 9;
  commit(undo);
  hit.lastReversalId = null;
  expect(previewReversal(context, "redo", hit.operationId)).toMatchObject({ ok: false, reason: "stale" });
});

test("Control of an actor buried by the first hit cannot authorize a later hit after another grant is revoked", () => {
  const { context, record, preview, profilesByTemplateId } = table();
  context.viewer = player;
  profilesByTemplateId.set(101, combatProfile(101, { controllerUserIds: [7] }));
  const batch = record(damage(1, 10), { type: "moveToGrave", values: { targetId: 1 } }, damage(0, 1));
  const undo = preview("undo", batch);
  profilesByTemplateId.set(100, combatProfile(100, { role: "pc" }));
  expect(planReversal(context, undo)).toMatchObject({ ok: false, reason: "forbidden" });
});

test("A player can correct a batch that reaches zero before setting death saves", () => {
  const { context, record, preview, commit } = table();
  context.viewer = player;
  const batch = record(damage(0, 10), { type: "setDeathSaves", values: { targetId: 0, successes: 1, failures: 0 } });
  commit(preview("undo", batch));
  expect(context.state.entityStates[0]).toMatchObject({ currentHp: 10, deathSaveSuccesses: 0 });
});

test("A player can undo and redo a third save but cannot reverse an unpaired stabilization", () => {
  const { context, record, preview, commit } = table();
  context.viewer = player;
  Object.assign(context.state.entityStates[0], { currentHp: 0, deathSaveSuccesses: 2, deathSaveFailures: 1 });
  const stable = { type: "stabilize", values: { targetId: 0 } } as const;
  const third = record({ type: "setDeathSaves", values: { targetId: 0, successes: 3, failures: 1 } }, stable);
  commit(preview("undo", third));
  expect(context.state.entityStates[0]).toMatchObject({ deathSaveSuccesses: 2, deathSaveFailures: 1 });
  expect(context.state.entityStates[0].stable).toBeUndefined();
  commit(preview("redo", third));
  expect(context.state.entityStates[0]).toMatchObject({ stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 });
  expect(previewReversal(context, "undo", record(stable).operationId)).toMatchObject({ ok: false, reason: "forbidden" });
});

test("A player takes back what they did for a friend while both are still that, and a later use of the same HP goes first", () => {
  const { context, journal, preview, commit, profilesByTemplateId } = table();
  context.viewer = player;
  profilesByTemplateId.set(101, combatProfile(101, { role: "pc" }));
  Object.assign(context.state.entityStates[1], { currentHp: 4, affiliation: "ally" });
  const target = { instanceId: 1, templateId: 101 };
  const use = (...events: DnD5eEncounterEvent[]) => journal(events, undefined, {
    label: "Mend", targets: [1], steps: [], observed: { read: ["vitals:1"], write: [] },
    request: { useId: crypto.randomUUID(), controllerRevision: 0, intent: { runId: context.runId, actor: { instanceId: 0, templateId: 100 },
      source: { kind: "feature", featureId: "mend" as PcFeatureId }, payment: { kind: "none" }, rows: [{ step: 0, target }], totals: [], effect: null, added: [] } },
  }).row;
  const first = use({ type: "heal", values: { targetId: 1, amount: 3 } });
  // It healed nothing, and still rested on the HP the first one left.
  const again = use();
  expect(previewReversal(context, "undo", first.operationId)).toMatchObject({ reason: "dependency", blockerId: again.operationId });
  commit(preview("undo", again));
  const refused = () => expect(previewReversal(context, "undo", first.operationId)).toMatchObject({ reason: "forbidden" });
  Object.assign(context.state.entityStates[1], { hidden: true });
  refused();
  Object.assign(context.state.entityStates[1], { hidden: false });
  const own = profilesByTemplateId.get(100)!;
  profilesByTemplateId.set(100, combatProfile(100, { role: "pc" }));
  refused();
  profilesByTemplateId.set(100, own);
  commit(preview("undo", first));
  expect(context.state.entityStates[1].currentHp).toBe(4);
});

/** A heal of 3 on the ogre, with what the use itself says it rested on. */
function healing() {
  const game = table();
  const { context, journal, record } = game;
  const target = { instanceId: 1, templateId: 101 };
  const cast: SpellCast = { steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "heal", amount: {} }] }] };
  const intent: UseIntent = { runId: context.runId, actor: { instanceId: 0, templateId: 100 }, source: { kind: "feature", featureId: "mend" as PcFeatureId },
    payment: { kind: "none" }, rows: [{ step: 0, target }], totals: [{ step: 0, result: 0, amount: 3 }], effect: null, added: [] };
  const heal = () => {
    const resolved = resolveUse(cast, intent);
    if (!resolved.ok) throw new Error(resolved.message);
    const use: BoundUse = { name: "Mend", cast, level: 0, castLevel: 0, characterLevel: 1, modifier: 0, concentration: false, command: null };
    return journal([{ type: "heal", values: { targetId: 1, amount: 3 } }], undefined, { label: "Mend", targets: [1], steps: [],
      ...useObservations(use, resolved.steps, intent, true), request: { useId: crypto.randomUUID(), controllerRevision: 0, intent } }).row;
  };
  const conditions = (exhaustion: number, ...names: string[]) => record({ type: "setConditions", values: { targetId: 1, exhaustion,
    conditions: names.map(name => ({ name, duration: null, startedOnRound: null })) } });
  const blocker = (kind: "undo" | "redo", action: ActionRecord) => {
    const result = previewReversal(context, kind, action.operationId);
    return result.ok ? undefined : result.reason === "dependency" ? result.blockerId : result.reason;
  };
  return { ...game, heal, conditions, blocker };
}

test.each<[string, number, string[], number, string[]]>([
  ["exhaustion 6 to 5", 6, [], 5, []], ["a Dead badge taken off", 0, ["Dead"], 0, []],
])("a heal rests on its target being alive: %s", (_, was, had, is, has) => {
  const { context, preview, commit, heal, conditions, blocker } = healing();
  context.state.entityStates[1].currentHp = 4;
  conditions(was, ...had);
  const revived = conditions(is, ...has);
  const healed = heal();
  expect(blocker("undo", revived)).toBe(healed.operationId);
  commit(preview("undo", healed));
  commit(preview("undo", revived));
  expect(blocker("redo", healed)).toBe(revived.operationId);
  commit(preview("redo", revived));
  commit(preview("redo", healed));
  expect(context.state.entityStates[1].currentHp).toBe(7);
});

test("one of two reasons to be dead cannot come back under a heal", () => {
  const { context, record, heal, conditions, blocker } = healing();
  context.state.entityStates[1].currentHp = 4;
  conditions(6, "Dead");
  const uncovered = conditions(6);
  record({ type: "effectChange", values: { kind: "exhaustion", affectedIds: [1], references: [], level: 5 } });
  heal();
  expect(blocker("undo", uncovered)).toBeDefined();
});

test.each<[string, number, string[]]>([["Stunned", 1, ["Stunned"]], ["exhaustion 1 to 2", 2, []]])(
  "a heal does not stand in the way of what leaves its target alive: %s", (_, level, names) => {
    const { context, preview, commit, heal, conditions } = healing();
    Object.assign(context.state.entityStates[1], { currentHp: 4, exhaustion: 1 });
    const changed = conditions(level, ...names);
    heal();
    commit(preview("undo", changed));
    expect(context.state.entityStates[1]).toMatchObject({ currentHp: 7, exhaustion: 1, conditions: [] });
    commit(preview("redo", changed));
    expect(context.state.entityStates[1]).toMatchObject({ currentHp: 7, exhaustion: level, conditions: names.map(name => ({ name })) });
  });

test("Undo and redo restore the interrupted schedule and invalidate each previous grant exactly once", () => {
  const { context, record, preview, commit } = table();
  replayRosterChange(context.state, { type: "park", memberIds: [1] });
  replayRosterChange(context.state, { type: "deploy", memberIds: [1], hidden: false, timing: "actNext" });
  const original = normalize(context.state);
  const token = turnToken(original, context.runId)!;
  const turn = record(next);
  const advanced = structuredClone(context.state);
  expect(advanced.turnGeneration).toBe(token.turnGeneration + 1);
  commit(preview("undo", turn));
  expect(context.state.roster).toEqual(original.roster);
  expect(context.state.turnGeneration).toBe(token.turnGeneration + 2);
  expect(advanceTurn(normalize(context.state), context.runId, token)).toBeNull();
  commit(preview("redo", turn));
  expect(context.state.roster).toEqual(advanced.roster);
  expect(context.state.turnGeneration).toBe(token.turnGeneration + 3);
});

test("An advance stored before turns were numbered is undone and redone from its saved board, and the next one is numbered again", () => {
  const { context, record, preview, commit } = table();
  context.state = { ...normalize(context.state) };
  const turn = record(next);
  // Its row and its board know who acts, and not which turn it is.
  delete turn.occurrence;
  delete context.state.roster!.schedule.occurrence;
  for (const change of turn.changes) if (change.scope === "board") for (const side of [change.before, change.after]) delete side.roster?.schedule.occurrence;
  const before = structuredClone(turn.changes), after = structuredClone(context.state);
  commit(preview("undo", turn));
  expect(context.state).toMatchObject({ currentRound: 1, currentTurn: 0 });
  expect(context.state.roster!.schedule).not.toHaveProperty("occurrence");
  commit(preview("redo", turn));
  expect({ ...context.state, version: 0, turnGeneration: 0 }).toEqual({ ...after, version: 0, turnGeneration: 0 });
  expect(turn.changes).toEqual(before);
  commit(preview("undo", turn));
  record(next);
  expect(context.state.roster!.schedule.occurrence).toBeDefined();
});

test("A visibility correction on a shared turn cannot revive a prior grant, and a group roll restores all members", () => {
  const { context, record, preview, commit } = table();
  replayRosterChange(context.state, { type: "group", memberIds: [0, 1], name: "Pair", rollerId: 0 });
  const before = normalize(context.state);
  const hidden = record({ type: "setHidden", values: { targetId: 1, hidden: true } });
  expect(context.state.turnGeneration).toBe(before.turnGeneration + 1);
  commit(preview("undo", hidden));
  expect(context.state.turnGeneration).toBe(before.turnGeneration + 2);
  expect(context.state.entityStates[1].hidden).toBe(false);
  const roll = record({ type: "setInitiative", values: { targetId: 1, initiative: 27 } });
  expect(context.state.entityStates.map(m => m.initiative)).toEqual([27, 27]);
  commit(preview("undo", roll));
  expect(context.state.roster).toEqual(before.roster);
  expect(context.state.entityStates).toEqual(before.entityStates);
});

function awaitingPair() {
  const game = table();
  game.context.state = normalize(encounterState([
    encounterEntity(0), encounterEntity(1), encounterEntity(2), encounterEntity(3),
  ]));
  replayRosterChange(game.context.state, { type: "group", memberIds: [1, 2], name: "Pair", rollerId: 1 });
  const hidden = game.record({ type: "setHidden", values: { targetId: 2, hidden: true } });
  return { ...game, hidden };
}

test("Entering a shared turn blocks undo of a member's visibility but leaves an unrelated correction independent", () => {
  const { context, record, preview, commit, hidden } = awaitingPair();
  const other = record({ type: "setHidden", values: { targetId: 3, hidden: true } });
  const turn = record(next);
  expect(previewReversal(context, "undo", hidden.operationId)).toEqual({
    ok: false, reason: "dependency", blockerId: turn.operationId,
  });
  expect(turn.participants).toContainEqual(expect.objectContaining({ instanceId: 2, hidden: true }));
  const token = turnToken(normalize(context.state), context.runId);
  commit(preview("undo", other));
  expect(context.state.entityStates[3].hidden).toBe(false);
  expect(turnToken(normalize(context.state), context.runId)).toEqual(token);
});

test.each(["legacy turn", "burial", "removal"])("Correcting inherited visibility after %s replaces each grant once", path => {
  const { context, record, preview, commit, hidden } = awaitingPair();
  if (path === "legacy turn") {
    const turn = record(next);
    // Older journals only observed the representative of each slot.
    turn.participants = turn.participants.filter(member => member.instanceId !== 2);
    turn.readKeys = turn.readKeys.filter(key => !key.endsWith(":2"));
  } else if (path === "burial") {
    record({ type: "moveToGrave", values: { targetId: 0 } });
  } else {
    record(removeEntity(0));
  }
  for (const direction of ["undo", "redo"] as const) {
    const token = turnToken(normalize(context.state), context.runId)!;
    expect(token.slotId).toBe("group:1");
    const schedule = structuredClone(context.state.roster!.schedule);
    commit(preview(direction, hidden));
    expect(context.state.entityStates.find(member => member.instanceId === 2)?.hidden).toBe(direction === "redo");
    expect(context.state.roster!.schedule).toEqual(schedule);
    expect(advanceTurn(normalize(context.state), context.runId, token)).toBeNull();
    expect(context.state.turnGeneration).toBe(token.turnGeneration + 1);
  }
});

test("A later hit on the single actor inheriting a turn blocks the visibility correction until the hit is undone", () => {
  const { context, record, preview, commit } = table();
  const hidden = record({ type: "setHidden", values: { targetId: 1, hidden: true } });
  record(damage(0, 10), { type: "moveToGrave", values: { targetId: 0 } });
  const token = turnToken(normalize(context.state), context.runId)!;
  expect(token.slotId).toBe("actor:1");
  const hit = record(damage(1, 1));
  expect(previewReversal(context, "undo", hidden.operationId)).toEqual({
    ok: false, reason: "dependency", blockerId: hit.operationId,
  });
  commit(preview("undo", hit));
  expect(context.state.turnGeneration).toBe(token.turnGeneration);
  commit(preview("undo", hidden));
  expect(context.state.turnGeneration).toBe(token.turnGeneration + 1);
  expect(advanceTurn(normalize(context.state), context.runId, token)).toBeNull();
});

test("Restoring a buried member of the same active group replaces the grant even without turn keys", () => {
  const { context, record, preview, commit } = awaitingPair();
  record(next);
  const burial = record({ type: "moveToGrave", values: { targetId: 2 } });
  burial.writeKeys = ["vitals:2", "grave:2"];
  const token = turnToken(normalize(context.state), context.runId)!;
  commit(preview("undo", burial));
  expect(context.state.initiativeOrder).toEqual([0, 1, 2, 3]);
  expect(context.state.turnGeneration).toBe(token.turnGeneration + 1);
  expect(advanceTurn(normalize(context.state), context.runId, token)).toBeNull();
});

test("Changing a shared grant, then undoing and redoing it, never reuses an active token", () => {
  const { context, record, preview, commit } = table();
  replayRosterChange(context.state, { type: "group", memberIds: [0, 1], name: "Pair", rollerId: 0 });
  const board = () => normalize(context.state);
  const token = () => turnToken(board(), context.runId)!;
  function replaced(previous: ReturnType<typeof token>) {
    expect(token().slotId).toBe(previous.slotId);
    expect(token().turnGeneration).toBe(previous.turnGeneration + 1);
    expect(advanceTurn(board(), context.runId, previous)).toBeNull();
  }
  for (const change of [
    { type: "edit", instanceId: 1, hidden: true, privateLabel: "Decoy", affiliation: "ally" },
    { type: "park", memberIds: [1] },
  ] satisfies Extract<DnD5eEncounterEvent, { type: "rosterChange" }>["values"][]) {
    const before = board();
    const prior = token();
    const action = record({ type: "rosterChange", values: change });
    replaced(prior);
    const after = board();
    const applied = token();
    commit(preview("undo", action));
    replaced(applied);
    expect(board().entityStates).toEqual(before.entityStates);
    expect(board().roster.groups).toEqual(before.roster.groups);
    expect(board().roster.nextGroupId).toBe(after.roster.nextGroupId);
    const undone = token();
    commit(preview("redo", action));
    replaced(undone);
    expect(board().roster).toEqual(after.roster);
    expect(board().entityStates).toEqual(after.entityStates);
  }
});

test("A reserve deployment used to authorize an unattributed hit cannot be undone beneath it", () => {
  const { context, record, commit, preview } = table();
  replayRosterChange(context.state, { type: "park", memberIds: [0] });
  const deployment = record({ type: "rosterChange", values: {
    type: "deploy", memberIds: [0], hidden: false, timing: "actNext",
  } });
  context.viewer = player;
  const hit = record(damage(1, 1));
  context.viewer = { userId: 1, isGm: true, isCurrentMember: true };
  expect(previewReversal(context, "undo", deployment.operationId)).toEqual({
    ok: false, reason: "dependency", blockerId: hit.operationId,
  });
  commit(preview("undo", hit));
  commit(preview("undo", deployment));
  expect(context.state.entityStates[0].inReserve).toBe(true);
  expect(previewReversal(context, "redo", hit.operationId)).toMatchObject({ ok: false, reason: "dependency" });
});

test("Parking the previous actor makes a waiting member's visibility correction invalidate the inherited grant", () => {
  const { context, record, commit, preview } = table();
  context.state = normalize(encounterState([encounterEntity(0), encounterEntity(1), encounterEntity(2)]));
  replayRosterChange(context.state, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 });
  const hidden = record({ type: "rosterChange", values: { type: "edit", instanceId: 2, hidden: true } });
  record({ type: "rosterChange", values: { type: "park", memberIds: [0] } });
  for (const direction of ["undo", "redo"] as const) {
    const token = turnToken(normalize(context.state), context.runId)!;
    expect(token.slotId).toBe("group:1");
    commit(preview(direction, hidden));
    expect(context.state.entityStates[2].hidden).toBe(direction === "redo");
    expect(context.state.turnGeneration).toBe(token.turnGeneration + 1);
    expect(advanceTurn(normalize(context.state), context.runId, token)).toBeNull();
  }
});

test("a turn grant cannot authorize an unrelated event in the same correction", () => {
  const { context, record } = table();
  context.viewer = player;
  const mixed = record(next, damage(1, 2));
  expect(previewReversal(context, "undo", mixed.operationId)).toMatchObject({ ok: false, reason: "forbidden" });
});

test("a player can correct only the precise automatic grant removal recorded with the owner's expiry", () => {
  const { context, record, profilesByTemplateId } = table();
  context.viewer = player;
  const other = { ...binding, entityId: 101, instanceId: 1, bindingGeneration: "run:12:1" };
  context.bindings = [binding, other];
  context.state.entityStates[1].tempHp = 17;
  const expiry = { type: "setTempHp", values: { targetId: 1, tempHp: 0 } } as const;
  const row = record(next, expiry);
  row.pcAuthority = [binding, other];
  context.druids = new Map([[101, { buildRevision: 1, guardianAt: 2, state: {} }]]);
  const before = {
    shape: { form: "guardian" as const, guardianAt: 2, hours: 1, worn: [], guardianTemp: true as const },
    clocks: [{ effect: "guardian" as const, rounds: 1 }],
  };
  const change = { entityId: 101, instanceId: 1, buildRevision: 1, before, after: {}, pools: [] };
  const removal = { ...change, removedGrant: { index: 1, cause: 0, type: "nextTurn" as const } };
  row.druid = [removal];
  const offered = previewReversal(context, "undo", row.operationId);
  if (!offered.ok) throw new Error(offered.reason);
  const forbidden = () => {
    expect(previewReversal(context, "undo", row.operationId)).toMatchObject({ ok: false, reason: "forbidden" });
    expect(planReversal(context, offered.preview)).toMatchObject({ ok: false, reason: "forbidden" });
  };
  for (const fake of [change, { ...removal, removedGrant: { ...removal.removedGrant, cause: 1 } },
    { ...removal, before: { ...before, shape: { ...before.shape, guardianTemp: undefined } } }]) {
    row.druid = [fake];
    forbidden();
  }
  row.druid = [removal];
  row.appliedEvents = [next, expiry, expiry];
  forbidden();
  row.appliedEvents = [next, { type: "setTempHp", values: { targetId: 0, tempHp: 0 } }];
  forbidden();
  row.appliedEvents = [next, { type: "setTempHp", values: { targetId: 1, tempHp: 1 } }];
  forbidden();
  row.appliedEvents = [next, expiry];
  expect(planReversal(context, offered.preview).ok).toBe(true);
  profilesByTemplateId.set(100, combatProfile(100));
  forbidden();
});

/** Journals each command with the consequences the server derives for it. */
function fight(count = 4, initiatives: number[] = []) {
  const board = table();
  const { context, record } = board;
  context.state = normalize(encounterState(Array.from({ length: count }, (_, id) =>
    encounterEntity(id, initiatives[id] === undefined ? {} : { initiative: initiatives[id] }))));
  function play(event: DnD5eEncounterEvent) {
    const before = rosterState(structuredClone(context.state));
    const effects = before.effects!;
    const after = structuredClone(before);
    DnD5eEventProcessor.applyEvent(after, event);
    let result = effects;
    if (event.type === "nextTurn") {
      const due = pendingForTurn(before);
      const [end, start] = scheduledBoundaries(before, { type: "advance" });
      result = triggerBoundary(finishBoundary(effects, end, due.map(p => String(p.id)), [], due.length > 0)!.state, start, start.board);
    } else if (isPlacement(event) || opensTurn(event, before, after)) {
      result = reconcileEffects(effects, before, after);
      for (const boundary of scheduledBoundaries(before, { type: "roster", after })) result = triggerBoundary(result, boundary, after);
    } else if (event.type === "damage") {
      const { targetId, amount } = event.values;
      result = afterDamage(effects, targetId, amount, after.entityStates[targetId].currentHp === 0);
    }
    const values = effectReplay(effects, result);
    if (!values) return record(event);
    return record(event, { type: "effectChange", values: event.type === "nextTurn" ? { ...values, kind: "turn", results: [], explicitIds: [] } : values });
  }
  function change(command: EffectChange) {
    const effects = context.state.effects!;
    const result = changeEffects(effects, rosterState(context.state), command);
    if (!result) throw new Error("Refused effect");
    return record({ type: "effectChange", values: effectReplay(effects, result, command)! });
  }
  const apply = (preset: EffectPreset, source: number, target: number) =>
    change({ type: "apply", source, preset, targets: [{ instanceId: target }] });
  function remove(name: string) {
    const app = context.state.effects!.applications.find(item => item.snapshot.name === name)!;
    return change({ type: "remove", applicationId: app.id, revision: app.revision });
  }
  const bury = (targetId: number) => play({ type: "moveToGrave", values: { targetId } });
  const turns = (times: number) => Array.from({ length: times }, () => play(next)).at(-1)!;
  const names = () => context.state.effects!.applications.map(app => app.snapshot.name);
  return { ...board, play, change, apply, remove, bury, turns, names };
}

type Fight = ReturnType<typeof fight>;

/** The later action that keeps this one from being corrected. */
function blockerOf({ context }: Fight, kind: "undo" | "redo", action: ActionRecord) {
  const result = previewReversal(context, kind, action.operationId);
  return !result.ok && result.reason === "dependency" ? result.blockerId : undefined;
}

/** The removal comes back only after whatever ended the effect meanwhile. */
function undoInOrder(game: Fight, removed: ActionRecord, later: ActionRecord) {
  expect(blockerOf(game, "undo", removed)).toBe(later.operationId);
  game.commit(game.preview("undo", later));
  game.commit(game.preview("undo", removed));
  return game.names();
}

const grapple: EffectPreset = { name: "Grapple", conditions: [{ name: "grappled" }] };
const stun: EffectPreset = { name: "Stun", conditions: [{ name: "stunned" }] };
const focus: EffectPreset = { name: "Focus", concentration: true };
const hold: EffectPreset = { name: "Hold", endsWhen: ["sourceConcentrationEnds"] };
const ward: EffectPreset = { name: "Ward", duration: { kind: "rounds", count: 3, anchor: "source", boundary: "start" } };
const curse: EffectPreset = { name: "Curse", saves: [{ anchor: "source", boundary: "end", ability: "wis",
  dc: { kind: "fixed", value: 14 }, onSuccess: "endRecipient", onFailure: "continue" }] };

test.each(["burial", "lethal hit", "stun", "stunned condition"])("a removed grapple cannot return after its grappler's %s", path => {
  const game = fight();
  const { record, apply, remove, bury, play } = game;
  apply(grapple, 1, 2);
  const removed = remove("Grapple");
  const ended = path === "burial" ? bury(1) : path === "lethal hit" ? play(damage(1, 10)) : path === "stun" ? apply(stun, 3, 1)
    : record({ type: "setConditions", values: { targetId: 1, conditions: [{ name: "Stunned", duration: null, startedOnRound: null }] } });
  expect(undoInOrder(game, removed, ended)).toContain("Grapple");
});

test.each([[false, "Stunned", false], [true, "Stunned", true], [false, "Incapacitated", true], [true, "Incapacitated", true]])(
  "with implied conditions %s, setting %s on the grappler protects its ending: %s", (impliedConditions, name, refused) => {
    const game = fight();
    const { context, record, apply, remove, commit, preview, names } = game;
    const { settings } = context.state;
    context.state.settings = { ...settings, automation: { ...settings.automation, impliedConditions } };
    apply(grapple, 1, 3);
    const removed = remove("Grapple");
    const set = record({ type: "setConditions", values: { targetId: 1, conditions: [{ name, duration: null, startedOnRound: null }] } });
    expect(blockerOf(game, "undo", removed)).toBe(refused ? set.operationId : undefined);
    if (refused) return;
    commit(preview("undo", removed));
    expect(names()).toEqual(["Grapple"]);
  });

test("a grapple undone before its grappler dies cannot be redone", () => {
  const game = fight();
  const { apply, bury, commit, preview } = game;
  const applied = apply(grapple, 1, 2);
  commit(preview("undo", applied));
  const later = bury(1);
  expect(blockerOf(game, "redo", applied)).toBe(later.operationId);
});

test("a removed grapple ignores a survivable hit, other deaths and another grapple of the same source", () => {
  const { apply, remove, bury, play, commit, preview, names } = fight();
  apply(grapple, 1, 2);
  const removed = remove("Grapple");
  play(damage(1, 3));
  apply({ ...grapple, name: "Second grapple" }, 1, 0);
  apply(stun, 1, 0);
  bury(3);
  commit(preview("undo", removed));
  expect(names()).toEqual(["Grapple", "Second grapple", "Stun"]);
  commit(preview("redo", removed));
  expect(names()).toEqual(["Second grapple", "Stun"]);
});

test.each([ward, curse])("a removed $name timed to a source cannot return after that source dies", preset => {
  const game = fight();
  const { apply, remove, bury, commit, preview } = game;
  apply(preset, 1, 3);
  apply({ name: "Bless" }, 1, 2);
  const untimed = remove("Bless");
  const removed = remove(preset.name);
  const other = bury(2);
  commit(preview("undo", other));
  const burial = bury(1);
  expect(blockerOf(game, "undo", removed)).toBe(burial.operationId);
  commit(preview("undo", untimed));
  expect(undoInOrder(game, removed, burial)).toContain(preset.name);
});

/** Source 1 of 0, 1, 2, 3 dies on the first turn with an effect on 3. Stops on 0's second turn. */
function buried(preset: EffectPreset, initiatives?: number[]) {
  const game = fight(4, initiatives);
  game.apply(preset, 1, 3);
  game.bury(1);
  game.turns(3);
  expect(game.context.state).toMatchObject({ currentRound: 2, currentTurn: 0 });
  return game;
}

test.each([ward, curse])("a $name removed after its source died cannot return past the dead turn", preset => {
  for (const path of ["advance", "burial", "parking"]) {
    const game = buried(preset);
    const { remove, play, bury } = game;
    const removed = remove(preset.name);
    const crossing = path === "advance" ? play(next) : path === "burial" ? bury(0)
      : play({ type: "rosterChange", values: { type: "park", memberIds: [0] } });
    expect(undoInOrder(game, removed, crossing)).toContain(preset.name);
  }
});

test("an effect undone beside its dead source cannot be redone past the dead turn", () => {
  const game = buried(ward);
  const { change, context, turns, commit, preview } = game;
  const edit = change({ type: "edit", applicationId: 1, revision: context.state.effects!.applications[0].revision,
    overrides: { duration: { kind: "rounds", count: 5, anchor: "source", boundary: "start" } } });
  commit(preview("undo", edit));
  // The surviving application is itself spent by this turn.
  const later = turns(1);
  expect(blockerOf(game, "redo", edit)).toBe(later.operationId);
});

test("turns that do not reach the dead source leave the removal independent", () => {
  const game = buried(ward);
  const { apply, remove, turns, play, commit, preview, names } = game;
  apply({ name: "Bless" }, 2, 0);
  const untimed = remove("Bless");
  turns(1);
  const removed = remove("Ward");
  play(damage(2, 1));
  turns(2);
  commit(preview("undo", removed));
  commit(preview("undo", untimed));
  expect(names()).toEqual(["Ward", "Bless"]);
  const again = remove("Ward");
  const later = turns(1);
  expect(blockerOf(game, "undo", again)).toBe(later.operationId);
});

const rolled = (targetId: number, initiative: number) =>
  ({ type: "setInitiative", values: { targetId, initiative } }) satisfies DnD5eEncounterEvent;
const order = [20, 15, 10, 5];
const left = ({ context }: Fight) => context.state.effects!.applications.map(app => app.clock?.remaining);

const moves: [string, number, number][] = [["the acting member drops past it", 0, 14], ["the dead source is rolled lower", 1, 7]];

test.each(moves)("a dead turn spent after %s cannot be given back to a removed effect", (_, id, initiative) => {
  const kept = buried(ward, order);
  expect(left(kept)).toEqual([3]);
  kept.play(rolled(id, initiative));
  kept.turns(1);
  expect(left(kept)).toEqual([2]);

  const edited = buried(ward, order);
  edited.play(rolled(id, initiative));
  const removed = edited.remove("Ward");
  const crossing = edited.turns(1);
  expect(undoInOrder(edited, removed, crossing)).toEqual(["Ward"]);
  expect(left(edited)).toEqual([3]);
  edited.turns(1);
  expect(left(edited)).toEqual([2]);

  const reversed = buried(ward, order);
  const first = reversed.remove("Ward");
  const edit = reversed.play(rolled(id, initiative));
  const crossed = reversed.turns(1);
  // The acting member's new score moves nobody past the dead turn. The source's own does.
  expect(blockerOf(reversed, "undo", first)).toBe((id === 1 ? edit : crossed).operationId);
});

test.each(moves)("an effect retimed to a dead source cannot be redone past its turn after %s", (_, id, initiative) => {
  for (const editFirst of [true, false]) {
    const game = buried(ward, order);
    const { context, play, apply, change, remove, turns, commit, preview } = game;
    apply({ name: "Bless" }, 0, 3);
    if (editFirst) play(rolled(id, initiative));
    const { id: applicationId, revision } = context.state.effects!.applications[1];
    const retimed = change({ type: "edit", applicationId, revision,
      overrides: { duration: { kind: "rounds", count: 3, anchor: { instanceId: 1 }, boundary: "start" } } });
    commit(preview("undo", retimed));
    const later = editFirst ? remove("Ward") : play(rolled(id, initiative));
    const crossing = turns(1);
    expect(blockerOf(game, "redo", retimed)).toBe((editFirst || id === 1 ? later : crossing).operationId);
  }
});

test.each(moves)("a removal can be undone at once although %s before it", (_, id, initiative) => {
  const game = buried(ward, order);
  game.play(rolled(id, initiative));
  const removed = game.remove("Ward");
  game.commit(game.preview("undo", removed));
  game.turns(1);
  expect(left(game)).toEqual([2]);
});

test("a dead turn already counted this round does not block a removal after the source is rolled lower", () => {
  const game = buried(ward, order);
  game.turns(1);
  game.play(rolled(1, 2));
  const removed = game.remove("Ward");
  game.turns(1);
  game.commit(game.preview("undo", removed));
  expect(left(game)).toEqual([2]);
  const again = game.remove("Ward");
  const wrap = game.turns(1);
  expect(blockerOf(game, "undo", again)).toBe(wrap.operationId);
});

test("a turn left over when its source returns is protected at the end of the round", () => {
  function returned() {
    const game = fight(5, [25, 20, 15, 10, 5]);
    game.apply(ward, 2, 4);
    game.bury(2);
    game.turns(5);
    expect(game.context.state).toMatchObject({ currentRound: 2, currentTurn: 1 });
    game.play(rolled(2, 22));
    game.play({ type: "restoreFromGrave", values: { targetId: 2, hp: 10 } });
    return game;
  }
  const kept = returned();
  kept.turns(2);
  expect(left(kept)).toEqual([3]);
  kept.turns(1);
  expect(kept.context.state).toMatchObject({ currentRound: 3, currentTurn: 0 });
  expect(left(kept)).toEqual([2]);

  const game = returned();
  const removed = game.remove("Ward");
  game.turns(2);
  expect(blockerOf(game, "undo", removed)).toBeUndefined();
  const wrap = game.turns(1);
  expect(blockerOf(game, "undo", removed)).toBe(wrap.operationId);
});

test("an acting member rolled past the dead source passes no turn, so a removal stays independent until the turn advances", () => {
  const game = buried(ward, order);
  const removed = game.remove("Ward");
  game.play(rolled(0, 14));
  game.commit(game.preview("undo", removed));
  expect(left(game)).toEqual([3]);
  const again = game.remove("Ward");
  expect(undoInOrder(game, again, game.turns(1))).toEqual(["Ward"]);
});

test("in a turn from before occurrences were stored, that roll still counts as passing the dead source", () => {
  const game = fight(4, order);
  game.apply(ward, 1, 3);
  game.bury(1);
  expect(game.context.state.roster!.schedule.occurrence).toBeUndefined();
  const removed = game.remove("Ward");
  const edit = game.play(rolled(0, 14));
  expect(undoInOrder(game, removed, edit)).toEqual(["Ward"]);
});

/** Combatant 0 acts at its own count and at `extra`, if given, in a fight that began under the current rules. */
function twoTurns(initiatives: number[], extra?: number) {
  const game = fight(initiatives.length, initiatives);
  const setup = rosterState({ ...structuredClone(game.context.state), phase: "setup" });
  game.context.state = extra === undefined ? setup : withExtraTurn(setup, 0, extra);
  DnD5eEventProcessor.applyEvent(game.context.state, { type: "startCombat", values: { blanksLast: true } });
  return game;
}
const daze: EffectPreset = { name: "Daze", duration: { kind: "nextTurn", anchor: "source", boundary: "start" } };
const trance: EffectPreset = { ...curse, name: "Trance", saves: [{ ...curse.saves![0], boundary: "start" }] };

test.each<[string, EffectPreset, boolean]>([["round clock", ward, false], ["next-turn clock", daze, true], ["repeat save", trance, true]])(
  "an extra turn blocks bringing back a removed %s only when it would have counted it", (_, preset, counts) => {
  for (const handoff of ["advance", "burial"]) {
    const game = twoTurns([22, 17, 8], 12);
    game.turns(1);
    game.apply(preset, 0, 2);
    const removed = game.remove(preset.name);
    const extra = handoff === "advance" ? game.turns(1) : game.bury(1);
    expect(currentSlot(rosterState(game.context.state))!.id).toBe("extra:0");
    expect(blockerOf(game, "undo", removed)).toBe(counts ? extra.operationId : undefined);
    // The main turn of the next round counts every kind.
    const main = game.turns(2);
    expect(blockerOf(game, "undo", removed)).toBe((counts ? extra : main).operationId);
  }
});

test("a dead source's second turn blocks bringing back a removed save but not a round clock", () => {
  for (const [preset, counts] of [[ward, false], [trance, true]] as const) {
    const game = twoTurns([22, 17, 8], 12);
    game.turns(1);
    game.apply(preset, 0, 2);
    game.bury(0);
    const removed = game.remove(preset.name);
    const passed = game.turns(1);
    expect(blockerOf(game, "undo", removed)).toBe(counts ? passed.operationId : undefined);
    if (counts) continue;
    game.commit(game.preview("undo", removed));
    expect(left(game)).toEqual([3]);
    game.turns(1);
    expect(left(game)).toEqual([2]);
  }
});

test("an older row that did not say which turns its effect counted is protected at every turn", () => {
  const game = twoTurns([22, 17, 8], 12);
  game.turns(1);
  game.apply(ward, 0, 2);
  const removed = game.remove("Ward");
  // As that release wrote them.
  removed.writeKeys = [...removed.writeKeys.filter(key => !/round:|anchorKnown/.test(key)), "linkEdit:timing:0:start"];
  const extra = game.turns(1);
  expect(blockerOf(game, "undo", removed)).toBe(extra.operationId);
});

test("a dead source without a score is protected where its own record counts it, at zero or behind everyone", () => {
  function unscored(marked: boolean, older = false) {
    const game = fight(4, [5, -1, -2, 0]);
    const { state } = game.context;
    game.context.state = normalize({ ...state, phase: "setup",
      entityStates: state.entityStates.map(row => ({ ...row, initiativeEntered: row.instanceId !== 3 })) });
    DnD5eEventProcessor.applyEvent(game.context.state, { type: "startCombat", values: { blanksLast: true } });
    game.apply({ ...ward, duration: { kind: "nextTurn", anchor: "source", boundary: "start" } }, 3, 1);
    game.bury(3);
    const turn = game.context.state.effects!.applications[0].buried![0];
    expect(turn.blank).toBe(true);
    if (!marked) delete turn.blank;
    const kept = structuredClone(game.context.state);
    const removed = game.remove("Ward");
    if (older) removed.writeKeys = removed.writeKeys.filter(key => !/anchor(Known|Numeric)/.test(key));
    return { game, removed, kept };
  }
  for (const older of [false, true]) {
    const { game, removed } = unscored(false, older);
    const passed = game.turns(1);
    expect(undoInOrder(game, removed, passed)).toEqual(["Ward"]);
    game.turns(1);
    expect(game.names()).toEqual([]);
  }
  const { game, removed } = unscored(true);
  game.turns(1);
  game.commit(game.preview("undo", removed));
  game.turns(1);
  expect(game.names()).toEqual(["Ward"]);
  const again = game.remove("Ward");
  expect(undoInOrder(game, again, game.turns(1))).toEqual(["Ward"]);
  game.turns(1);
  expect(game.names()).toEqual([]);
});

test("undoing a burial gives back the acting turn and the successor's spent reaction, and redo refreshes it again", () => {
  const game = twoTurns([22, 17, 8], 12);
  game.play(reactionMark(game.context.state, 0));
  game.turns(1);
  const reaction = () => reactionSpent(game.context.state, 0);
  const burial = game.bury(1);
  expect(reaction()).toBe(false);
  game.commit(game.preview("undo", burial));
  expect([reaction(), currentSlot(rosterState(game.context.state))!.id]).toEqual([true, "actor:1"]);
  game.commit(game.preview("redo", burial));
  expect([reaction(), currentSlot(rosterState(game.context.state))!.id]).toEqual([false, "extra:0"]);
});

const useReaction = ({ context }: Fight, targetId: number, used: boolean) => reactionMark(context.state, targetId, used);
const reload = ({ context }: Fight) => { context.state = normalize(JSON.parse(JSON.stringify(context.state))); };
const acting = ({ context }: Fight) => [context.state.currentRound, currentSlot(rosterState(context.state))?.id];

test.each(["advance", "burial"])("a turn begun by %s keeps its free reaction through a correction of an older one", handoff => {
  const begin = (game: Fight) => {
    if (handoff === "advance") game.turns(1); else game.bury(1);
    expect(acting(game)).toEqual([1, "extra:0"]);
  };
  const cleared = twoTurns([22, 17, 8], 12);
  cleared.play(useReaction(cleared, 0, true));
  cleared.turns(1);
  const clear = cleared.play(useReaction(cleared, 0, false));
  const other = cleared.play(useReaction(cleared, 2, true));
  expect(blockerOf(cleared, "undo", clear)).toBeUndefined();
  begin(cleared);
  cleared.commit(cleared.preview("undo", clear));
  expect(reactionSpent(cleared.context.state, 0)).toBe(false);
  // Someone whose turn did not begin stays correctable.
  cleared.commit(cleared.preview("undo", other));

  const marked = twoTurns([22, 17, 8], 12);
  const mark = marked.play(useReaction(marked, 0, true));
  marked.turns(1);
  marked.commit(marked.preview("undo", mark));
  begin(marked);
  marked.commit(marked.preview("redo", mark));
  expect(reactionSpent(marked.context.state, 0)).toBe(false);
});

test("a turn a group keeps, a dead position passed over and a correction depend on nobody's reaction", () => {
  const game = twoTurns([22, 17, 17, 8], 12);
  game.play({ type: "rosterChange", values: { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 } });
  game.turns(1);
  const clears = [0, 2].map(id => {
    game.play(useReaction(game, id, true));
    return game.play(useReaction(game, id, false));
  });
  // The pair goes on without 1, and the dead 0 is passed at 12.
  const burial = game.bury(1);
  expect(acting(game)).toEqual([1, "group:1"]);
  game.bury(0);
  game.turns(1);
  expect(acting(game)).toEqual([1, "actor:3"]);
  const rewound = game.preview("rewind", burial);
  for (const clear of clears) expect(blockerOf(game, "undo", clear)).toBeUndefined();
  game.commit(rewound);
  expect(acting(game)).toEqual([1, "group:1"]);
  for (const clear of clears) expect(blockerOf(game, "undo", clear)).toBeUndefined();
});

describe("what a turn's action, bonus action and reaction were spent on", () => {
  const mark = (game: Fight, targetId: number, kind: string) =>
    game.play({ type: "setSpend", values: { targetId, kind, used: true } });
  const marked = ({ context: { state } }: Fight, targetId: number) =>
    ["action", "bonus", "reaction"].filter(kind => isSpent(state, state.entityStates[targetId], kind));

  test("each is undone on its own, and a Redo does not double what was spent again since", () => {
    const game = twoTurns([22, 17, 8]);
    const action = mark(game, 0, "action");
    mark(game, 0, "bonus");
    game.commit(game.preview("undo", action));
    expect(marked(game, 0)).toEqual(["bonus"]);
    const again = mark(game, 0, "action");
    expect(blockerOf(game, "redo", action)).toBe(again.operationId);
    game.commit(game.preview("undo", again));
    game.commit(game.preview("redo", action));
    expect(marked(game, 0)).toEqual(["action", "bonus"]);
  });

  test("two of the same kind are two records, so the first goes without the second", () => {
    const game = twoTurns([22, 17, 8]);
    const first = mark(game, 0, "action");
    mark(game, 0, "action");
    game.commit(game.preview("undo", first));
    expect(marked(game, 0)).toEqual(["action"]);
  });

  test("they come back with the turn, over several turns, through a stored board and separately within a group", () => {
    const game = twoTurns([22, 17, 17, 8], 12);
    game.play({ type: "rosterChange", values: { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 } });
    const all = () => [0, 1, 2, 3].map(id => marked(game, id));
    mark(game, 0, "action");
    mark(game, 0, "reaction");
    const before = all();
    const pair = game.turns(1);
    mark(game, 1, "action");
    mark(game, 2, "bonus");
    expect(all()).toEqual([["action", "reaction"], ["action"], ["bonus"], []]);
    game.turns(1);
    expect([acting(game)[1], marked(game, 0)]).toEqual(["extra:0", []]);
    mark(game, 0, "bonus");
    game.turns(2);
    const after = all();
    expect(after[0]).toEqual([]);
    reload(game);
    game.commit(game.preview("rewind", pair));
    expect(all()).toEqual(before);
    reload(game);
    game.commit(game.preview("redo", pair));
    expect(all()).toEqual(after);
  });
});

const brief: EffectPreset = { name: "Brief", duration: { kind: "nextTurn", anchor: "target", boundary: "start" } };
const ordeal: EffectPreset = { name: "Ordeal", saves: [{ ...curse.saves![0], anchor: "target", boundary: "start" }] };
const revive = (targetId: number) => ({ type: "restoreFromGrave", values: { targetId, hp: 5 } }) satisfies DnD5eEncounterEvent;

test.each([true, false])("a return to an empty fight begins one actual turn, and its corrections keep it (effects: %s)", effects => {
  const game = twoTurns([22], 12);
  if (effects) for (const preset of [brief, ordeal]) game.apply(preset, 0, 0);
  const asked = () => game.context.state.effects!.pending.map(row => row.turn?.slotId);
  const board = () => ({ turn: acting(game), names: game.names(), asked: asked() });
  const names = effects ? ["Brief", "Ordeal"] : [];
  const burial = game.bury(0);
  reload(game);
  expect(board()).toEqual({ turn: [1, undefined], names, asked: [] });
  const back = game.play(revive(0));
  // The turn at 12 starts: Brief ends and Ordeal asks once.
  const returned = { turn: [1, "extra:0"], names: names.slice(1), asked: effects ? ["extra:0"] : [] };
  expect(board()).toEqual(returned);
  for (const [kind, action, expected] of [
    ["undo", back, { turn: [1, undefined], names, asked: [] }],
    ["undo", burial, { turn: [1, "actor:0"], names, asked: [] }],
    ["redo", burial, { turn: [1, undefined], names, asked: [] }],
    ["redo", back, returned],
  ] as const) {
    reload(game);
    game.commit(game.preview(kind, action));
    expect(board()).toEqual(expected);
  }
  // Both turns of round 1 are taken, so the next return opens round 2.
  game.bury(0);
  reload(game);
  game.play(revive(0));
  expect(acting(game)).toEqual([2, "actor:0"]);
  game.turns(1);
  expect(acting(game)).toEqual([2, "extra:0"]);
});

test("a return beside someone who is acting begins no turn", () => {
  const game = twoTurns([22, 17], 12);
  for (const preset of [brief, ordeal]) game.apply(preset, 0, 0);
  game.turns(1);
  game.bury(0);
  game.play(revive(0));
  expect([acting(game), game.names(), game.context.state.effects!.pending]).toEqual([[1, "actor:1"], ["Brief", "Ordeal"], []]);
  game.turns(1);
  expect([acting(game), game.names(), game.context.state.effects!.pending.length]).toEqual([[1, "extra:0"], ["Ordeal"], 1]);
});

test.each(["advance", "burial"])("a removed round clock comes back and is removed again after an %s to an extra turn", handoff => {
  const game = twoTurns([22, 17, 8], 12);
  game.turns(1);
  game.apply(ward, 0, 2);
  const removed = game.remove("Ward");
  if (handoff === "advance") game.turns(1);
  else game.bury(1);
  expect(acting(game)).toEqual([1, "extra:0"]);
  game.commit(game.preview("undo", removed));
  expect(left(game)).toEqual([3]);
  game.commit(game.preview("redo", removed));
  expect(game.names()).toEqual([]);
  // Its own main turn is still protected.
  game.commit(game.preview("undo", removed));
  const main = game.turns(2);
  expect(left(game)).toEqual([2]);
  expect(blockerOf(game, "redo", removed)).toBe(main.operationId);
});

test("a clock switched off comes back and is switched off again after another turn", () => {
  const game = fight(3, [22, 17, 8]);
  game.turns(1);
  game.apply(ward, 0, 2);
  const [app] = game.context.state.effects!.applications;
  const manual = game.change({ type: "edit", applicationId: app.id, revision: app.revision, overrides: { duration: { kind: "manual" } } });
  expect(left(game)).toEqual([undefined]);
  game.turns(1);
  game.commit(game.preview("undo", manual));
  expect(left(game)).toEqual([3]);
  game.commit(game.preview("redo", manual));
  expect(left(game)).toEqual([undefined]);
});

test("a new effect waits for a turn only when it has a clock or a save", () => {
  const bless: EffectPreset = { name: "Bless" };
  for (const [preset, waits] of [[bless, false], [ward, true], [curse, true]] as const) {
    const game = fight(3, [22, 17, 8]);
    const advance = game.turns(1);
    const applied = game.apply(preset, 0, 2);
    expect(blockerOf(game, "undo", advance)).toBe(waits ? applied.operationId : undefined);
  }
});

test("switching a clock on, retiming it or adding a save still depends on the turn", () => {
  for (const overrides of [
    { duration: { kind: "rounds", count: 5, anchor: "source", boundary: "start" } },
    { duration: { kind: "rounds", count: 3, anchor: "source", boundary: "end" } },
    { saves: curse.saves },
  ] satisfies EffectOverrides[]) {
    for (const preset of [ward, { name: "Bless" }]) {
      const game = fight(3, [22, 17, 8]);
      game.apply(preset, 0, 2);
      const advance = game.turns(1);
      const [app] = game.context.state.effects!.applications;
      const edit = game.change({ type: "edit", applicationId: app.id, revision: app.revision, overrides });
      expect(blockerOf(game, "undo", advance)).toBe(edit.operationId);
    }
  }
});

/** 0, 1 and 2 at 22, 17 and 8. Until 1's next turn, 2 is marked. The fight empties before 17 comes. */
function emptied(remove: boolean) {
  const game = twoTurns([22, 17, 8]);
  game.apply(daze, 1, 2);
  game.bury(1);
  const removed = remove ? game.remove("Daze") : undefined;
  game.bury(2);
  game.bury(0);
  reload(game);
  expect(acting(game)).toEqual([1, undefined]);
  return { game, removed };
}
const blankMember = encounterEntity(3, { templateId: 101, initiative: 0 });
const additions: [string, DnD5eEncounterEvent][] = [
  ["addEntity", addEntity(101)],
  ["rosterChange", { type: "rosterChange", values: { type: "add", member: blankMember, name: "Wolf", partyMember: false } }],
];

test.each([["a return", revive(2), "actor:2"], ...additions.map(([name, event]) => [name, event, "actor:3"] as const)] as const)(
  "%s to an emptied fight passes the dead turns it skips, with or without an effect to show it", (_, event, slot) => {
  const { game, removed } = emptied(true);
  const back = game.play(event);
  expect(acting(game)).toEqual([1, slot]);
  expect(blockerOf(game, "undo", removed!)).toBe(back.operationId);
  const kept = emptied(false).game;
  const passed = kept.play(event);
  expect(kept.names()).toEqual([]);
  kept.commit(kept.preview("undo", passed));
  expect([acting(kept), kept.names()]).toEqual([[1, undefined], ["Daze"]]);
  kept.commit(kept.preview("redo", passed));
  expect([acting(kept), kept.names()]).toEqual([[1, slot], []]);
});

test("a return beside someone acting passes no dead turn", () => {
  const game = twoTurns([22, 17, 8]);
  game.apply(daze, 1, 2);
  game.bury(1);
  const removed = game.remove("Daze");
  game.bury(2);
  game.play(revive(2));
  expect(blockerOf(game, "undo", removed)).toBeUndefined();
});

test.each(additions)("%s beside someone acting records only the new member and the order", (_, event) => {
  const game = twoTurns([22, 17, 8]);
  game.apply(daze, 1, 2);
  game.bury(1);
  const added = game.play(event);
  expect(added.appliedEvents).toEqual([event]);
  expect([added.readKeys.sort(), added.writeKeys.sort()]).toMatchInlineSnapshot(`
    [
      [
        "entity:3",
        "grave:3",
        "hidden:3",
        "initiativeOrder",
        "reserve:3",
        "turn",
      ],
      [
        "copies:101",
        "entity:3",
        "initiativeOrder",
      ],
    ]
  `);
});

test("an effect undone before a turn passed cannot start its clock or save again", () => {
  for (const preset of [ward, daze, trance]) {
    const game = twoTurns([22, 17, 8], 12);
    game.turns(1);
    const applied = game.apply(preset, 0, 2);
    game.commit(game.preview("undo", applied));
    expect(blockerOf(game, "redo", applied)).toBeUndefined();
    const passed = game.turns(1);
    expect(blockerOf(game, "redo", applied)).toBe(passed.operationId);
  }
});

test("an initiative edit while its source lives leaves a removed effect independent", () => {
  for (const editFirst of [true, false]) {
    const game = fight(4, order);
    const { apply, play, remove, turns, commit, preview } = game;
    apply(ward, 1, 3);
    if (editFirst) play(rolled(2, 17));
    const removed = remove("Ward");
    if (!editFirst) play(rolled(2, 17));
    turns(1);
    commit(preview("undo", removed));
    expect(left(game)).toEqual([3]);
  }
});

test("a live clock stays independent of a dead source's passing turn", () => {
  const { apply, remove, turns, commit, preview, names } = buried(ward);
  apply({ ...ward, name: "Live" }, 3, 0);
  const live = remove("Live");
  turns(1);
  commit(preview("undo", live));
  expect(names()).toEqual(["Ward", "Live"]);
});

test.each([[1, "before"], [2, "between"], [3, "after"]])("a dead source %i that held its tie %s the living is protected where it passes", source => {
  function reach(turns: number) {
    const game = fight(5, [20, 15, 15, 15, 10]);
    game.apply(ward, source, 4);
    game.bury(source);
    game.turns(4 + turns);
    return game;
  }
  const remaining = (turns: number) => reach(turns).context.state.effects!.applications[0].clock!.remaining;
  const before = [0, 1, 2, 3].find(turns => remaining(turns) !== remaining(turns + 1))!;
  const game = reach(before);
  const { remove, turns } = game;
  const removed = remove("Ward");
  const later = turns(1);
  expect(undoInOrder(game, removed, later)).toContain("Ward");
});

test("a dead group mate's effect follows the turn its group still takes", () => {
  const game = fight();
  const { context, apply, bury, turns, remove } = game;
  replayRosterChange(context.state, { type: "group", memberIds: [1, 2], name: "Pack", rollerId: 1 });
  apply(ward, 1, 3);
  bury(1);
  turns(3);
  const removed = remove("Ward");
  const later = turns(1);
  expect(undoInOrder(game, removed, later)).toContain("Ward");
});

test("burying a tied member reads the record of those already dead", () => {
  const game = fight(4, [20, 15, 15, 10]);
  const { apply, bury, remove, commit, preview } = game;
  apply({ ...ward, name: "First" }, 1, 3);
  apply({ ...ward, name: "Second" }, 2, 3);
  bury(1);
  const removed = remove("First");
  const other = bury(0);
  commit(preview("undo", other));
  commit(preview("undo", removed));
  commit(preview("redo", removed));
  const later = bury(2);
  expect(blockerOf(game, "undo", removed)).toBe(later.operationId);
});

test("deploying a member drops its old record, so an effect removed before that cannot return", () => {
  const game = fight();
  const { context, apply, bury, play, remove, commit, preview } = game;
  apply(ward, 1, 3);
  bury(1);
  play({ type: "restoreFromGrave", values: { targetId: 1, hp: 10 } });
  play({ type: "rosterChange", values: { type: "park", memberIds: [1] } });
  expect(context.state.effects!.applications[0].buried).toHaveLength(1);
  const removed = remove("Ward");
  const deployed = play({ type: "rosterChange", values: { type: "deploy", memberIds: [1], hidden: false, timing: "normal" } });
  expect(blockerOf(game, "undo", removed)).toBe(deployed.operationId);
  commit(preview("undo", deployed));
  commit(preview("undo", removed));
});

test("an effect retimed to a dead member depends on the record it copied", () => {
  const game = fight();
  const { context, apply, bury, change } = game;
  apply(ward, 1, 3);
  apply({ name: "Bless" }, 0, 3);
  const burial = bury(1);
  const removed = change({ type: "remove", applicationId: 1, revision: context.state.effects!.applications[0].revision });
  const bless = context.state.effects!.applications[0];
  const retimed = change({ type: "edit", applicationId: bless.id, revision: bless.revision,
    overrides: { duration: { kind: "rounds", count: 2, anchor: { instanceId: 1 }, boundary: "start" } } });
  expect(context.state.effects!.applications[0].buried).toHaveLength(1);
  expect(blockerOf(game, "undo", removed)).toBe(retimed.operationId);
  expect(previewReversal(context, "undo", burial.operationId).ok).toBe(false);
});

test("a bound concentration cannot be undone beneath its hold, in either direction", () => {
  const game = fight();
  const { apply, commit, preview, names } = game;
  const held = apply(focus, 1, 2);
  const bound = apply(hold, 1, 3);
  expect(blockerOf(game, "undo", held)).toBe(bound.operationId);
  commit(preview("undo", bound));
  commit(preview("undo", held));
  expect(blockerOf(game, "redo", bound)).toBe(held.operationId);
  commit(preview("redo", held));
  commit(preview("redo", bound));
  expect(names()).toEqual(["Focus", "Hold"]);
});

test.each(["manual", "Focus"])("a removed hold cannot return after its %s concentration ended", held => {
  for (const path of ["end", "lethal hit", "burial", "stun"]) {
    const game = fight();
    const { context, apply, remove, change, bury, play } = game;
    if (held === "manual") context.state.effects!.manualConcentration = [1];
    else apply(focus, 1, 2);
    apply(hold, 1, 3);
    const removed = remove("Hold");
    const ended = path === "end" ? change({ type: "endConcentration", instanceId: 1 })
      : path === "burial" ? bury(1) : path === "stun" ? apply(stun, 0, 1) : play(damage(1, 10));
    expect(undoInOrder(game, removed, ended)).toContain("Hold");
  }
});

test("a removed hold cannot return after its concentration is handed to another caster or loses its targets", () => {
  for (const command of [{ type: "edit", source: 0 }, { type: "remove" }] as const) {
    const game = fight();
    const { context, apply, remove, change } = game;
    apply(focus, 1, 2);
    apply(hold, 1, 3);
    const removed = remove("Hold");
    const { id, revision } = context.state.effects!.applications[0];
    const later = change({ ...command, applicationId: id, revision });
    expect(undoInOrder(game, removed, later)).toContain("Hold");
  }
});

test("a hold undone before its concentration ended cannot be redone", () => {
  const game = fight();
  const { apply, change, commit, preview } = game;
  apply(focus, 1, 2);
  const bound = apply(hold, 1, 3);
  commit(preview("undo", bound));
  const later = change({ type: "endConcentration", instanceId: 1 });
  expect(blockerOf(game, "redo", bound)).toBe(later.operationId);
});

test("a hold applied while nothing was held protects that absence", () => {
  const game = fight();
  const { context, apply, change, commit, preview } = game;
  context.state.effects!.manualConcentration = [1];
  const ended = change({ type: "endConcentration", instanceId: 1 });
  const unbound = apply(hold, 1, 3);
  expect(context.state.effects!.applications[0]).not.toHaveProperty("boundTo");
  expect(blockerOf(game, "undo", ended)).toBe(unbound.operationId);
  commit(preview("undo", unbound));
  commit(preview("undo", ended));
  expect(context.state.effects!.manualConcentration).toEqual([1]);
});

test("a hold depends on the deployment that activated its concentration", () => {
  const game = fight();
  const { context, apply, play } = game;
  apply(focus, 1, 2);
  context.state.effects!.applications[0].recipients[0].dormant = true;
  play({ type: "rosterChange", values: { type: "park", memberIds: [2] } });
  const deployed = play({ type: "rosterChange", values: { type: "deploy", memberIds: [2], hidden: false, timing: "normal" } });
  const bound = apply(hold, 1, 3);
  expect(context.state.effects!.applications[1].boundTo).toBe(1);
  expect(blockerOf(game, "undo", deployed)).toBe(bound.operationId);
});

test("holds and concentrations that are not linked are corrected independently", () => {
  const { apply, remove, play, change, commit, preview, names } = fight();
  const other = apply({ ...focus, name: "Other focus" }, 0, 2);
  apply(focus, 1, 2);
  const first = apply(hold, 1, 3);
  apply({ ...hold, name: "Second hold" }, 1, 0);
  commit(preview("undo", first));
  commit(preview("redo", first));
  commit(preview("undo", other));
  commit(preview("redo", other));
  const removed = remove("Hold");
  play(damage(1, 3));
  change({ type: "endConcentration", instanceId: 0 });
  commit(preview("undo", removed));
  expect(names()).toEqual(["Focus", "Hold", "Second hold"]);
});

test("An earlier hit undoes beneath a fully prevented one, which is undone and redone without touching the board", () => {
  const { context, record, review, preview, commit } = table();
  const hit = record(damage(1, 3));
  const prevented = review(0, [[1, "zero"]]);
  expect(prevented).toMatchObject({ kind: "damage", appliedEvents: [], changes: [], writeKeys: [] });
  commit(preview("undo", hit));
  commit(preview("redo", hit));

  const board = structuredClone(context.state);
  const undo = preview("undo", prevented);
  expect(undo.targets).toEqual([{ operationId: prevented.operationId, expectedLastReversalId: null }]);
  commit(undo);
  expect(context.state).toEqual({ ...board, version: board.version + 1 });
  expect(planReversal(context, undo)).toMatchObject({ ok: false, reason: "stale" });
  expect(previewReversal(context, "undo", prevented.operationId)).toMatchObject({ ok: false, reason: "stale" });
  commit(preview("redo", prevented));
  expect(context.state).toEqual({ ...board, version: board.version + 2 });
});

test("A rewind and its redo carry a prevented hit in order between hits that landed", () => {
  const { context, record, review, preview, commit } = table();
  const hit = record(damage(1, 3));
  const prevented = review(null, [[0, "zero"], [1, "zero"]]);
  const mixed = review(0, [[1, "half"], [0, "zero"]]);
  const board = structuredClone(context.state);
  expect(board.entityStates.map(row => row.currentHp)).toEqual([10, 0]);
  const suffix = [hit, prevented, mixed].map(action => action.operationId);
  const rewind = preview("rewind", hit);
  expect(rewind.targets.map(target => target.operationId)).toEqual(suffix);
  const rest = rewind.targets.filter(target => target.operationId !== prevented.operationId);
  expect(planReversal(context, { ...rewind, targets: rest })).toMatchObject({ ok: false, reason: "stale" });
  commit(rewind);
  expect(context.state.entityStates.map(row => row.currentHp)).toEqual([10, 10]);
  // Any member of the group brings back all of it.
  const redo = preview("redo", prevented);
  expect(redo.targets.map(target => target.operationId)).toEqual(suffix);
  commit(redo);
  expect(context.state).toEqual({ ...board, version: board.version + 2 });
});

test("A prevented hit still depends on the reveal of its recipient, in both directions", () => {
  const { context, record, review, preview, commit } = table();
  context.state.entityStates[1].hidden = true;
  const reveal = record({ type: "setHidden", values: { targetId: 1, hidden: false } });
  const prevented = review(0, [[1, "zero"]]);
  expect(previewReversal(context, "undo", reveal.operationId)).toEqual({
    ok: false, reason: "dependency", blockerId: prevented.operationId });
  commit(preview("undo", prevented));
  commit(preview("undo", reveal));
  expect(previewReversal(context, "redo", prevented.operationId)).toEqual({
    ok: false, reason: "dependency", blockerId: reveal.operationId });
  commit(preview("redo", reveal));
  commit(preview("redo", prevented));
});

test("An action without events stays a barrier unless its review prevented every recipient", () => {
  const { context, record, review } = table();
  const hit = record(damage(0, 1));
  const empty = review(0, [[1, "zero"]]);
  const undo = () => [hit, empty].map(action => previewReversal(context, "undo", action.operationId));
  expect(undo().map(result => result.ok)).toEqual([true, true]);
  const { reviewedDamage } = empty;
  if (!reviewedDamage) throw new Error("Missing review");
  const refused = { ok: false, reason: "boundary", blockerId: empty.operationId };
  // A legacy record, one whose damage never reached the board, and one that names no outcome.
  const unexplained: ActionRecord["reviewedDamage"][] = [
    undefined, { ...reviewedDamage, outcomes: [{ targetId: 1, status: "damage", amount: 3 }] }, { ...reviewedDamage, outcomes: [] },
  ];
  for (const review of unexplained) {
    empty.reviewedDamage = review;
    expect(undo()).toEqual([refused, refused]);
  }
  empty.reviewedDamage = reviewedDamage;
  const end = record({ type: "endCombat", values: {} });
  context.state.phase = "running";
  expect(undo()).toEqual([hit, empty].map(() => ({ ...refused, blockerId: end.operationId })));
});

test("A prevented hit on a PC cannot be reversed after its sheet binding is replaced", () => {
  const { context, review, preview } = table();
  const prevented = review(null, [[0, "zero"]]);
  prevented.pcAuthority = [binding];
  const undo = preview("undo", prevented);
  context.bindings = [{ ...binding, encounterId: 20 }];
  expect(planReversal(context, undo)).toEqual({ ok: false, reason: "handoff", blockerId: prevented.operationId });
});

type Table = ReturnType<typeof table>;
const lost: [string, (game: Table) => void][] = [
  ["control of the acting PC", game => void game.profilesByTemplateId.set(100, combatProfile(100))],
  ["the prevented recipient to hiding", ({ context }) => { context.state.entityStates[2].hidden = true; }],
  ["the prevented recipient to the reserve", ({ context }) => { context.state.entityStates[2].inReserve = true; }],
  ["the prevented recipient to the grave", ({ context }) => { context.state.entityStates[2].inGrave = true; }],
  ["the prevented recipient from the board", ({ context }) => { context.state.entityStates.splice(2, 1); }],
  ["the prevented recipient to another template", ({ context }) => { context.state.entityStates[2].templateId = 101; }],
  ["the attacker to hiding", ({ context }) => { context.state.entityStates[3].hidden = true; }],
  ["the attacker from the board", ({ context }) => { context.state.entityStates.splice(3, 1); }],
];
test.each(lost)("A player who has lost %s cannot reverse a prevented or a mixed hit, the GM still can", (_, lose) => {
  for (const kind of ["undo", "redo"] as const) {
    for (const landed of [false, true]) {
      const game = table();
      const { context, review, preview, commit } = game;
      const gm = context.viewer;
      context.state = normalize(encounterState([0, 1, 2, 3].map(id => encounterEntity(id))));
      context.viewer = player;
      const hit = review(3, landed ? [[1, "half"], [2, "zero"]] : [[2, "zero"]]);
      if (kind === "redo") commit(preview("undo", hit));
      const offered = preview(kind, hit);
      lose(game);
      expect(previewReversal(context, kind, hit.operationId)).toEqual({ ok: false, reason: "forbidden" });
      expect(planReversal(context, offered)).toEqual({ ok: false, reason: "forbidden" });
      context.viewer = gm;
      expect(previewReversal(context, kind, hit.operationId).ok).toBe(true);
    }
  }
});

test("Only its author may undo or redo a prevented hit, never rewind it, even after its attacker died", () => {
  const { context, review, preview, commit, profilesByTemplateId } = table();
  profilesByTemplateId.set(101, combatProfile(101, { controllerUserIds: [7, 8] }));
  context.viewer = player;
  const prevented = review(1, [[0, "zero"], [1, "zero"]]);
  const other = review(1, [[0, "zero"]]);
  commit(preview("undo", other));
  commit(preview("redo", other));
  expect(previewReversal(context, "rewind", other.operationId)).toEqual({ ok: false, reason: "forbidden" });
  context.state.entityStates[1].inGrave = true;
  // A dead attacker's hit stands corrected like any other. A dead recipient is out of the fight.
  expect(previewReversal(context, "undo", other.operationId).ok).toBe(true);
  expect(previewReversal(context, "undo", prevented.operationId)).toEqual({ ok: false, reason: "forbidden" });
  context.state.entityStates[1].inGrave = false;
  context.viewer = { ...player, userId: 8 };
  expect(previewReversal(context, "undo", prevented.operationId)).toEqual({ ok: false, reason: "forbidden" });
});

test("A reaction mark is an ordinary correction: it never blocks an earlier hit, and a turn start waits for what was spent in it", () => {
  const { context, record, preview, commit } = table();
  const hit = record(damage(0, 2));
  const mark = record(reactionMark(context.state, 1));
  // An unrelated hit can still be taken back with a later mark on the board.
  commit(preview("undo", hit));
  expect(context.state.entityStates[0].currentHp).toBe(10);
  commit(preview("redo", hit));
  commit(preview("undo", mark));
  expect(reactionSpent(context.state, 1)).toBe(false);
  commit(preview("redo", mark));
  expect(reactionSpent(context.state, 1)).toBe(true);
  // What is spent in the turn that began belongs to it, so the turn cannot be taken back around it.
  const turn = record(next);
  expect(reactionSpent(context.state, 1)).toBe(false);
  const later = record(reactionMark(context.state, 1));
  expect(previewReversal(context, "undo", turn.operationId)).toEqual({ ok: false, reason: "dependency", blockerId: later.operationId });
});

describe("a correction never leaves a reminder behind", () => {
  /** Turns at 22, 17 and 12 in round 1. The player runs the first. */
  function fight() {
    const base = table();
    const { context } = base;
    context.state = normalize({ ...encounterState([22, 17, 12].map((initiative, id) => encounterEntity(id, { initiative }))), phase: "setup", currentRound: 0 });
    DnD5eEventProcessor.applyEvent(context.state, { type: "startCombat", values: { blanksLast: true } });
    /** As the server commits it, with what it passed. */
    const turn = () => {
      const after = advanceTurn(rosterState(context.state), "run", turnToken(rosterState(context.state), "run")!)!.state;
      const passed = passedReminders(scheduleOf(context.state), scheduleClock(context.state), scheduleClock(after));
      return base.record(next, ...(passed.length ? [{ type: "remindersDue" as const, values: { due: dueReminders(after, passed) } }] : []));
    };
    const send = (values: ScheduleCommand) => base.record({ type: "schedule", values });
    const undo = (action: ActionRecord) => { base.commit(base.preview("undo", action)); };
    const redo = (action: ActionRecord) => { base.commit(base.preview("redo", action)); };
    const refused = (kind: ActionReversal["kind"], action: ActionRecord) => {
      const board = structuredClone(context.state);
      expect(previewReversal(context, kind, action.operationId)).toEqual({ ok: false, reason: "reminder" });
      expect(context.state).toEqual(board);
    };
    const waiting = () => pendingReminders(scheduleOf(context.state)).map(({ round, count }) => [round, count]);
    return { ...base, turn, send, undo, redo, refused, waiting };
  }

  describe.each([["one time", false], ["every round", true]])("%s", (_, repeat) => {
    const plan = (count: number, round = 1): ReminderPlan => ({ text: "Gate", round, repeat, count, side: "end" });
    const create = (count: number, round?: number): ScheduleCommand => ({ type: "create", id: 1, plan: plan(count, round) });
    const edit = (count: number, round = 1, revision = 1): ScheduleCommand => ({ type: "edit", id: 1, revision, plan: plan(count, round) });

    test("written where an undone turn had passed, it keeps that turn from coming back", () => {
      const { turn, send, undo, redo, refused, waiting } = fight();
      const passed = turn();
      undo(passed);
      const written = send(create(20));
      refused("redo", passed);
      // Without it the turn is free to come back, and then the reminder is not.
      undo(written);
      redo(passed);
      refused("redo", written);
      undo(passed);
      redo(written);
      turn();
      expect(waiting()).toEqual([[1, 20]]);
    });

    test("moved to such a place, it does the same", () => {
      const { turn, send, undo, redo, refused, waiting } = fight();
      send(create(14));
      const passed = turn();
      undo(passed);
      const moved = send(edit(20));
      refused("redo", passed);
      undo(moved);
      redo(passed);
      expect(waiting()).toEqual([]);
    });

    test.each<[string, ScheduleCommand]>([["moved away", edit(20, 2)], ["stopped", { type: "stop", id: 1, revision: 1 }]])(
      "%s, it returns until its time has gone by", (_, command) => {
        const { turn, send, undo, redo, refused, waiting } = fight();
        send(create(20));
        const away = send(command);
        undo(away);
        redo(away);
        const passed = turn();
        refused("undo", away);
        undo(passed);
        undo(away);
        turn();
        expect(waiting()).toEqual([[1, 20]]);
      });

    test("an edit made after it came up returns with that turn and not without it", () => {
      const { context, turn, send, undo, refused } = fight();
      send(create(14));
      turn();
      const passed = turn();
      const moved = send(edit(20, 2));
      undo(passed);
      const again = turn();
      refused("undo", moved);
      undo(again);
      undo(moved);
      expect(scheduleOf(context.state)).toMatchObject({ reminders: [{ count: 14, round: 1 }], due: [] });
    });

    test("a rewind and its Redo carry it, unless another was written in between", () => {
      const { turn, send, preview, commit, context, redo, refused, undo } = fight();
      const written = send(create(20));
      turn();
      turn();
      const before = scheduleOf(context.state);
      commit(preview("rewind", written));
      redo(written);
      expect(scheduleOf(context.state)).toMatchObject({ reminders: before.reminders, due: before.due });
      commit(preview("rewind", written));
      const other = send({ type: "create", id: 2, plan: plan(18) });
      refused("redo", written);
      undo(other);
      redo(written);
    });

    test("reminders elsewhere and what already came up leave a player's own Undo and Redo alone", () => {
      const { context, turn, send, undo, redo, waiting } = fight();
      const gm = context.viewer;
      send(create(20));
      context.viewer = player;
      const passed = turn();
      const asGm = (values: ScheduleCommand) => { context.viewer = gm; send(values); context.viewer = player; };
      asGm(edit(20, 2));
      asGm({ type: "create", id: 2, plan: plan(5) });
      undo(passed);
      asGm({ type: "create", id: 3, plan: plan(6) });
      redo(passed);
      asGm({ type: "stop", id: 1, revision: 2 });
      asGm({ type: "done", dueId: pendingReminders(scheduleOf(context.state))[0].id });
      undo(passed);
      redo(passed);
      expect(waiting()).toEqual([]);
      undo(passed);
      asGm({ type: "create", id: 4, plan: plan(20) });
      expect(previewReversal(context, "redo", passed.operationId)).toEqual({ ok: false, reason: "reminder" });
    });
  });

  describe("a player's review stays good beside the GM's private work", () => {
    const plan = (count: number): ReminderPlan => ({ text: "Gate", round: 1, repeat: false, count, side: "end" });
    const create = (id: number, count: number): ScheduleCommand => ({ type: "create", id, plan: plan(count) });
    function shown() {
      const base = fight();
      const { context, turn, send, undo, redo } = base;
      const gm = context.viewer;
      const asGm = <T>(act: () => T) => { context.viewer = gm; const done = act(); context.viewer = player; return done; };
      asGm(() => send(create(1, 20)));
      context.viewer = player;
      const passed = turn();
      const work: [string, () => void][] = [
        ["Done", () => send({ type: "done", dueId: pendingReminders(scheduleOf(context.state))[0].id })],
        ["a new time", () => send({ type: "edit", id: 1, revision: 1, plan: { ...plan(5), round: 2 } })],
        ["a new reminder, taken back and restored", () => { const written = send(create(2, 5)); undo(written); redo(written); }],
      ];
      return { ...base, gm, asGm, passed, work };
    }

    test("so their Undo and Redo are accepted on the older version, and made on the board as it is", () => {
      for (const kind of ["undo", "redo"] as const) {
        for (const index of kind === "undo" ? [0, 1, 2] : [2]) {
          const { context, passed, work, asGm, preview, commit, undo } = shown();
          if (kind === "redo") undo(passed);
          const opened = preview(kind, passed);
          asGm(work[index][1]);
          const version = context.state.version;
          expect(version).toBeGreaterThan(opened.version);
          commit(opened);
          expect(context.state.version).toBe(version + 1);
          expect(passed.isEffective).toBe(kind === "redo");
          // It is spent, and the same review does not hold a second time.
          expect(planReversal(context, opened)).toEqual({ ok: false, reason: "stale" });
        }
      }
    });

    test("but not beside anything that players can see, a GM's own review, or a version without a record", () => {
      const cases: [string, (game: ReturnType<typeof shown>) => void][] = [
        ["a hit", ({ record }) => { record(damage(2, 1)); }],
        ["a hit between private work", ({ record, work }) => { work[0][1](); record(damage(2, 1)); }],
        ["private work with something else in one action", ({ record }) => {
          record({ type: "schedule", values: create(2, 5) }, { type: "setHidden", values: { targetId: 2, hidden: true } });
        }],
        ["a skipped version", ({ work, context }) => { work[0][1](); context.history.at(-1)!.version++; context.state.version++; }],
      ];
      for (const [, change] of cases) {
        const game = shown();
        const opened = game.preview("undo", game.passed);
        game.asGm(() => change(game));
        const board = structuredClone(game.context.state);
        expect(planReversal(game.context, opened)).toEqual({ ok: false, reason: "stale" });
        expect(game.context.state).toEqual(board);
      }
      const { context, gm, passed, work, preview, asGm } = shown();
      context.viewer = gm;
      const reviewed = preview("undo", passed);
      asGm(work[0][1]);
      context.viewer = gm;
      expect(planReversal(context, reviewed)).toEqual({ ok: false, reason: "stale" });
    });
  });
});

describe("A turn that asked for damage", () => {
  const ember = (anchor: "source" | "target"): EffectPreset => ({ name: "Ember", damageTiming: { anchor, boundary: "end" } });

  test("can be taken back by the player who ended it, and asks again when the turn is played again", () => {
    const { context, apply, play, preview, commit } = fight();
    apply(ember("source"), 0, 1);
    context.viewer = player;
    const turn = play(next);
    expect(turn.appliedEvents.map(event => event.type)).toEqual(["nextTurn", "effectChange"]);
    const [asked] = context.state.effects!.dueDamage!;
    expect(asked).toMatchObject({ instanceId: 0, boundary: "end", turn: { round: 1 } });
    commit(preview("undo", turn));
    expect(context.state.effects).not.toHaveProperty("dueDamage");
    commit(preview("redo", turn));
    expect(context.state.effects!.dueDamage).toEqual([asked]);
    commit(preview("undo", turn));
    play(next);
    expect(context.state.effects!.dueDamage).toMatchObject([{ ...asked, id: expect.any(Number), turn: { slotId: asked.turn.slotId } }]);
    expect(context.state.effects!.dueDamage![0].id).not.toBe(asked.id);
  });

  test("keeps an earlier change of the timing from being undone beneath it, and a removed effect from skipping it", () => {
    const game = fight();
    const cast = game.apply({ name: "Ember" }, 0, 1);
    const [app] = game.context.state.effects!.applications;
    const timed = game.change({ type: "edit", applicationId: app.id, revision: app.revision, overrides: { damageTiming: ember("source").damageTiming } });
    const turn = game.play(next);
    expect(blockerOf(game, "undo", timed)).toBe(turn.operationId);
    expect(blockerOf(game, "undo", cast)).toBe(timed.operationId);
    const removed = game.remove("Ember");
    expect(game.context.state.effects).not.toHaveProperty("dueDamage");
    expect(blockerOf(game, "undo", turn)).toBe(removed.operationId);
    game.commit(game.preview("undo", removed));
    expect(game.context.state.effects!.dueDamage).toHaveLength(1);
    game.commit(game.preview("redo", removed));
    // The source acts again: with the effect back, that turn would be missing.
    const later = game.turns(4);
    expect(blockerOf(game, "undo", removed)).toBe(later.operationId);
  });

  test("rests on the effect as it was then, like a check of that turn", () => {
    const game = fight();
    game.apply(ember("source"), 0, 1);
    const [app] = game.context.state.effects!.applications;
    const noted = game.change({ type: "edit", applicationId: app.id, revision: app.revision, overrides: { reference: "page 9" } });
    const turn = game.play(next);
    expect(blockerOf(game, "undo", noted)).toBe(turn.operationId);
  });

  test("of a dead source or of a target counts as one an effect waits for", () => {
    const game = fight(3);
    game.apply(ember("target"), 0, 1);
    const removed = game.remove("Ember");
    game.turns(1);
    expect(blockerOf(game, "undo", removed)).toBeUndefined();
    const passing = game.turns(1);
    expect(blockerOf(game, "undo", removed)).toBe(passing.operationId);
  });
});

describe("Damage recorded for a turn", () => {
  /** Combatant 0 burned 1 and 2 with an effect, and its turn has passed. */
  function burned() {
    const game = fight();
    const { context, change, play } = game;
    const cast = change({ type: "apply", source: 0, targets: [{ instanceId: 1 }, { instanceId: 2 }],
      preset: { name: "Ember", damageTiming: { anchor: "source", boundary: "end" } } });
    const turn = play(next);
    const [app] = context.state.effects!.applications;
    const link = { applicationId: app.id, dueId: context.state.effects!.dueDamage![0].id };
    const open = () => linkedDamage(context.state.effects, context.state, link)?.open.map(row => row.instanceId);
    /** The hit and its settlement in one action, as the server records it. */
    function hit(amount: number, ...targets: number[]) {
      const state = context.state;
      const rows = linkedRecipients(state.effects, state, link, targets)!;
      const settled = settleDamage(state.effects!, link, state.currentRound, rows.map(recipient =>
        ({ recipient, outcome: { kind: "hit", amount, source: { kind: "combatant", instanceId: 0 } } })));
      return game.record(...targets.map(id => damage(id, amount)),
        { type: "effectChange", values: { ...effectReplay(state.effects!, settled)!, kind: "settlement" } });
    }
    const skip = (...ids: number[]) => change({ type: "noDamage", dueId: link.dueId,
      recipientIds: app.recipients.filter(row => ids.includes(row.instanceId)).map(row => row.id) });
    const hp = () => context.state.entityStates.map(row => row.currentHp);
    const undo = (action: ActionRecord) => game.commit(game.preview("undo", action));
    const redo = (action: ActionRecord) => game.commit(game.preview("redo", action));
    return { ...game, cast, turn, app, link, open, hit, skip, hp, undo, redo };
  }

  test("goes with its hit on Undo and comes back with it on Redo, also after something else", () => {
    const game = burned();
    const hit = game.hit(3, 1);
    expect([game.hp(), game.open()]).toEqual([[10, 7, 10, 10], [2]]);
    game.undo(hit);
    expect([game.hp(), game.open()]).toEqual([[10, 10, 10, 10], [1, 2]]);
    game.record(damage(3, 2));
    const other = game.skip(2);
    game.redo(hit);
    expect([game.hp(), game.open()]).toEqual([[10, 7, 10, 8], []]);
    game.undo(other);
    expect(game.open()).toEqual([2]);
  });

  test.each(["hit", "skip"] as const)("cannot come back over the %s that took its place", kind => {
    const game = burned();
    const first = game.hit(3, 1, 2);
    game.undo(first);
    const second = kind === "hit" ? game.hit(1, 2) : game.skip(2);
    expect(blockerOf(game, "redo", first)).toBe(second.operationId);
    game.undo(second);
    game.redo(first);
    expect(game.open()).toEqual([]);
    // Nor can the replacement, over the first.
    expect(blockerOf(game, "redo", second)).toBe(first.operationId);
  });

  test("keeps its turn from being undone beneath it, and lets the turn go once it is taken back", () => {
    const game = burned();
    const skipped = game.skip(1, 2);
    expect(blockerOf(game, "undo", game.turn)).toBe(skipped.operationId);
    game.undo(skipped);
    game.undo(game.turn);
    expect(game.context.state.effects).not.toHaveProperty("dueDamage");
    expect(blockerOf(game, "redo", skipped)).toBe(game.turn.operationId);
  });

  test("gives HP back after turns have moved on and after its effect has ended, and then stays undone", () => {
    const game = burned();
    const hit = game.hit(3, 1, 2);
    game.turns(3);
    game.undo(hit);
    expect([game.hp(), game.open()]).toEqual([[10, 10, 10, 10], [1, 2]]);
    game.redo(hit);
    const removed = game.remove("Ember");
    game.undo(hit);
    expect(game.hp()).toEqual([10, 10, 10, 10]);
    expect(blockerOf(game, "redo", hit)).toBe(removed.operationId);
    game.undo(removed);
    game.redo(hit);
    expect([game.hp(), game.open()]).toEqual([[10, 7, 7, 10], []]);
  });

  test("does not return for a recipient who has left the effect, but does for one who stayed", () => {
    const game = burned();
    const mine = game.hit(3, 1);
    const theirs = game.hit(2, 2);
    game.undo(theirs);
    game.undo(mine);
    const left = game.change({ type: "remove", applicationId: game.app.id, revision: game.app.revision, recipientId: game.app.recipients[0].id });
    expect(blockerOf(game, "redo", mine)).toBe(left.operationId);
    game.redo(theirs);
    expect([game.hp(), game.open()]).toEqual([[10, 10, 8, 10], []]);
  });

  test("leaves the effect free to be edited and that edit undone", () => {
    const game = burned();
    const edited = game.change({ type: "edit", applicationId: game.app.id, revision: game.app.revision, overrides: { concentration: false } });
    const hit = game.hit(3, 1);
    game.undo(edited);
    game.undo(hit);
    game.redo(edited);
    game.redo(hit);
    expect(game.open()).toEqual([2]);
  });
});
