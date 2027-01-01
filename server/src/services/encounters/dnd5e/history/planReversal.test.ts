import {
  dueReminders, passedReminders, pendingReminders, scheduleClock, scheduleOf, type ReminderPlan, type ScheduleCommand,
} from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { changeEffects, reconcileEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import { linkedDamage, linkedRecipients, settleDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import type { ActiveUse } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { withCommonSteps, withFollowUps } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { replayRosterChange, rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { advanceTurn, currentSlot, turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { reactionMark, reactionSpent, withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { PcClassId, PcFeatureId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { wizardPlay } from "shared/domain/encounters/dnd5e/pcWizard/fixtures.testSupport.js";
import { restoreWizards, wizardChange, wizardStand } from "./wizardHistory.js";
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
    row.sheetUse = { entityId, instanceId: entityId - 100, use: { name: "Guard", spell: false, costs: [] }, pools: [{ poolId, label: poolId, before, after: change(entityId, poolId, 1) }] };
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

test.each(["cast", "pool", "build"] as const)("keep just the paired Wizard payment when the %s moves", moved => {
  const { context, pay, change, preview } = paidTable();
  const before = wizardPlay({});
  const next = wizardPlay({}, { spellRecall: { roll: 2, slotLevel: 1, retained: false, revision: 3 } });
  const original = pay(100, "slot:1");
  original.sheetUse!.cast = reactionCast(before, next, 1);
  const stand = { play: next, buildRevision: 1 };
  context.wizards = new Map([[100, wizardStand(stand)]]);
  const undo = planReversal(context, preview("undo", original));
  if (!undo.ok) throw new Error(undo.reason);
  expect(reverseReactionCasts(next, 1, undo.casts.get(100)!, false)).toMatchObject(before);
  if (moved === "pool") change(100, "slot:1", 0);
  if (moved === "build") stand.buildRevision++;
  if (moved === "cast") stand.play = wizardPlay({}, { spellRecall: { ...next.spellRecall!, revision: 4 } });
  context.wizards.set(100, wizardStand(stand));
  expect(previewReversal(context, "undo", original.operationId)).toMatchObject({ ok: false, reason: "resource" });
  pay(100, "slot:2");
  const rewind = planReversal(context, preview("rewind", original));
  if (!rewind.ok) throw new Error(rewind.reason);
  expect(rewind.casts.size).toBe(0);
  expect(rewind.preview.kept).toEqual([{ entityId: 100, poolId: "slot:1" }]);
  expect([...rewind.pools.get(100)!.keys()]).toEqual(["slot:2"]);
  expect(JSON.stringify(rewind.preview)).not.toMatch(/recall|wizard\//i);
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

test("an Overchannel count travels with the slot that paid for it through Undo, Redo and Rewind", () => {
  const { context, pay, change, reverse, preview } = paidTable();
  context.mayReadCast = () => true;
  let play = wizardPlay({});
  const stand = () => context.wizards = new Map([[100, wizardStand({ play, buildRevision: 1 })]]);
  const cast = (slot: PcPoolId, overchannel: number) => {
    const action = pay(100, slot);
    const next = wizardPlay({ overchannel });
    action.wizard = [wizardChange(100, 0, { play, buildRevision: 1 }, next, [], "reaction")!];
    play = next;
    stand();
    return action;
  };
  const move = (kind: "undo" | "redo" | "rewind", action: ActionRecord) => {
    const plan = planReversal(context, preview(kind, action));
    if (!plan.ok) throw new Error(plan.reason);
    expect(reverse(kind, action).ok).toBe(true);
    play = restoreWizards(play, plan.wizards.get(100));
    stand();
    return play.wizards?.[0]?.overchannel;
  };
  const first = cast("slot:1", 1);
  expect(move("undo", first)).toBeUndefined();
  expect(move("redo", first)).toBe(1);
  cast("slot:2", 2);
  expect(previewReversal(context, "undo", first.operationId)).toMatchObject({ ok: false, reason: "resource" });
  expect(move("rewind", first)).toBeUndefined();
  expect(move("redo", first)).toBe(2);
  // A slot moved by hand stays paid, and so does the count it bought.
  change(100, "slot:1", 0);
  change(100, "slot:2", 0);
  expect(move("rewind", first)).toBe(2);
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

test.each(["pool", "body", "build"] as const)("a moved %s keeps just the linked form and price across Rewind and Redo", moved => {
  const { context, change, pay, preview, commit } = paidTable();
  const shape = pay(100, "wild" as PcPoolId);
  const state = { shape: { form: 0, worn: [] } };
  shape.druid = [{ entityId: 100, instanceId: 0, buildRevision: 2, use: "druid", pools: shape.sheetUse!.pools,
    before: {}, after: state }];
  delete shape.sheetUse;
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
  expect([...plan.pools.get(100)!.keys()]).toEqual(["slot:1"]);
  commit(review);
  Object.assign(context.history.at(-1)!.reversal!, { keptFields: plan.keptFields });
  context.druids = new Map([[100, { buildRevision: 2, state: {} }]]);
  context.poolOf = () => ({ spent: 0, at: null });
  const redo = planReversal(context, preview("redo", shape));
  if (!redo.ok) throw new Error(redo.reason);
  expect(redo.druids.size).toBe(0);
  expect(redo.pools.get(100)?.get("slot:1" as PcPoolId)?.spent).toBe(1);
});

test("a free deliberate Druid use requires access at both review and commit even without a pool or reaction", () => {
  const { context, record, preview } = table();
  const row = record({ type: "setTempHp", values: { targetId: 0, tempHp: 8 } });
  row.druid = [{ entityId: 100, instanceId: 0, buildRevision: 1, use: "druid", pools: [],
    before: {}, after: { spiritHp: 20 } }];
  context.druids = new Map([[100, { buildRevision: 1, state: { spiritHp: 20 } }]]);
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
  row.sheetUse = { entityId: 100, instanceId: 0, use: { name: "Shield", spell: true, costs: [] }, pools: [] };
  row.druid = [{ entityId: 100, instanceId: 0, buildRevision: 1, use: "reaction", pools: [],
    before: { spiritHp: 20 }, after: {} }];
  context.druids = new Map([[100, { buildRevision: 1, state: {} }]]);
  context.mayReadCast = () => true;
  const offer = preview("undo", row);
  const accepted = planReversal(context, offer);
  if (!accepted.ok) throw new Error(accepted.reason);
  expect(accepted.pools.size).toBe(0);
  expect(accepted.druids.get(100)).toEqual({ spiritHp: 20 });
  context.mayReadCast = () => false;
  expect(planReversal(context, offer)).toEqual({ ok: false, reason: "forbidden" });
});

test("a kept Guardian pool on the same PC never skips an unrelated Artificer reaction and slot", () => {
  const { context, pay, change, preview } = paidTable();
  const classId = "inventor" as PcClassId;
  const guardian = pay(100, "guardian" as PcPoolId);
  guardian.sheetUse!.artificer = { build: 1, classId };
  const shield = pay(100, "slot:1" as PcPoolId);
  shield.sheetUse!.artificer = { build: 1, classId };
  context.mayReadCast = () => true;
  context.artificerOf = () => ({ buildRevision: 1, state: { classId }, items: [], attunementLimit: 3 });
  change(100, "guardian", 0); // Same count, different stamp.
  const review = preview("rewind", guardian);
  expect(review.kept).toEqual([{ entityId: 100, poolId: "guardian" }]);
  expect(review).not.toHaveProperty("keptArtificer");
  const plan = planReversal(context, review);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.keptArtificer).toEqual(new Set([guardian.operationId]));
  expect(plan.pools.get(100)?.get("slot:1" as PcPoolId)).toEqual({ spent: 0, at: null });
  context.artificerOf = () => ({ buildRevision: 2, state: { classId }, items: [], attunementLimit: 3 });
  expect(planReversal(context, review)).toMatchObject({ ok: false, reason: "stale" });
  expect(preview("rewind", guardian).kept).toEqual([{ entityId: 100, poolId: "guardian" }, { entityId: 100, poolId: "slot:1" }]);
});

test("a rewind that would keep what an item paid is refused, as it would part the board from its charge", () => {
  const { context, pay, preview } = paidTable();
  const lamp = pay(100, "none" as PcPoolId), charge = { rowId: "lamp", itemId: 3, after: { current: 4, max: 6 } };
  lamp.sheetUse = { ...lamp.sheetUse!, pools: [], artificer: { build: 1, charge } };
  context.mayReadCast = () => true;
  const holds = (current: number) => { context.artificerOf = () => ({ buildRevision: 1, items: [{ rowId: "lamp", name: "Lamp", itemId: 3, quantity: 1, copy: { charges: { current, max: 6 } } }], attunementLimit: 3 }); };
  holds(4);
  pay(100, "slot:1" as PcPoolId);
  expect(planReversal(context, preview("rewind", lamp)).ok).toBe(true);
  // Counted by hand since.
  holds(1);
  expect(previewReversal(context, "rewind", lamp.operationId)).toMatchObject({ ok: false, reason: "resource" });
});

test("an Undo gives an attuned item back at its place, and is refused where that would be a second copy or one too many", () => {
  const { context, pay, preview } = paidTable();
  const item = (rowId: string, itemId: number, attuned = true) => ({ rowId, name: rowId, itemId, quantity: 1, ...(attuned && { copy: { attuned } }) });
  const use = (rowId: string, itemId: number) => {
    const row = pay(100, "none" as PcPoolId);
    row.sheetUse = { ...row.sheetUse!, pools: [], artificer: { build: 1, charge: { rowId, used: item(rowId, itemId), at: 1 } } };
    return row;
  };
  const candle = use("candle", 3);
  context.mayReadCast = () => true;
  const holds = (limit: number, ...items: ReturnType<typeof item>[]) => { context.artificerOf = () => ({ buildRevision: 1, items, attunementLimit: limit }); };
  const refused = { ok: false, reason: "resource" };
  holds(2, item("ring", 1), item("rope", 2, false));
  const review = preview("undo", candle);
  expect(planReversal(context, review).ok).toBe(true);
  // Attuned to another since the preview was read.
  holds(2, item("ring", 1), item("cloak", 4));
  expect([previewReversal(context, "undo", candle.operationId), planReversal(context, review)]).toMatchObject([refused, refused]);
  holds(3, item("ring", 1), item("second", 3));
  expect(previewReversal(context, "undo", candle.operationId)).toMatchObject(refused);
  // Two that each fit alone do not fit together.
  use("lamp", 5);
  holds(2, item("ring", 1));
  expect(previewReversal(context, "rewind", candle.operationId)).toMatchObject(refused);
  holds(3, item("ring", 1));
  expect(planReversal(context, preview("rewind", candle)).ok).toBe(true);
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

function effectTable(board: ReturnType<typeof table> = table()) {
  const { context, profilesByTemplateId, record } = board;
  profilesByTemplateId.set(101, combatProfile(101, { controllerUserIds: [7] }));
  function change(command: EffectChange, references = [0]) {
    const previous = context.state.effects!;
    const changed = changeEffects(previous, rosterState(context.state), command)!;
    const nextEffects = withFollowUps(previous, withCommonSteps(previous, changed), context.state.entityStates);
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

test("an extra that was ended comes back only with the effect it goes with, on the creature and as a whole", () => {
  for (const recipientId of [undefined, 2]) {
    const game = effectTable(), { context, change, apply, commit, preview } = game;
    const names = () => context.state.effects!.applications.map(({ snapshot: { name }, recipients }) => [name, recipients.map(row => row.instanceId)]);
    change({ ...apply, preset: { name: "Turn" }, targets: recipientId ? [{ instanceId: 1 }, { instanceId: 0 }] : apply.targets });
    const [main] = context.state.effects!.applications;
    change({ ...apply, preset: { name: "Extra" }, endsWith: main.id });
    const before = names(), extra = context.state.effects!.applications[1];
    const removed = change({ type: "remove", applicationId: extra.id, revision: extra.revision });
    const ended = change({ type: "remove", applicationId: main.id, revision: main.revision, recipientId });
    const after = names();
    expectOrderedCorrection(game, removed, ended);
    expect(names()).toEqual(after);
    commit(preview("rewind", removed));
    expect(names()).toEqual(before);
  }
});

test("the end of an effect at 0 temporary HP and a change of the maximum or a death never wait for each other", () => {
  for (const deadly of [false, true]) for (const first of ["end", "other"]) {
    const { context, change, apply, record, commit, preview } = effectTable();
    record({ type: "setTempHp", values: { targetId: 1, tempHp: 8 } });
    change({ ...apply, active: kept({ steps: [], effect: { duration: { kind: "manual" }, losesTempHp: true } }) });
    record(damage(1, 8));
    const { id: applicationId, revision } = context.state.effects!.applications[0];
    const end = () => change({ type: "remove", applicationId, revision });
    const other = () => deadly ? record({ type: "effectChange", values: { kind: "exhaustion", affectedIds: [1], level: 6, references: [] } })
      : change({ ...apply, preset: { name: "Aid", changes: [{ kind: "add", to: "hpMax", amount: 5, current: true }] } });
    const earlier = first === "end" ? end() : other();
    if (first === "end") other(); else end();
    const before = structuredClone(context.state.entityStates);
    commit(preview("undo", earlier));
    commit(preview("redo", earlier));
    expect(context.state.entityStates).toEqual(before);
  }
});

test("an Armor Class typed for someone who was removed since waits for that removal", () => {
  const game = effectTable(), { context, record } = game;
  expectOrderedCorrection(game, record({ type: "setArmorClass", values: { targetId: 1, ac: 19 } }), record(removeEntity(1)));
  expect(context.state.entityStates).toHaveLength(1);
});

/** What an effect keeps of the use that left it. */
const kept = (rules: ActiveUse["rules"]): ActiveUse => ({ rules, owner: { kind: "feature", id: 1, revision: 1, key: "draught", name: "Draught", concentration: false },
  level: 0, castLevel: 0, characterLevel: 1, modifier: 0 });

describe("an effect whose temporary HP go with it", () => {
  const drunk = () => {
    const game = effectTable(), { context, change, apply, record } = game;
    record({ type: "setTempHp", values: { targetId: 1, tempHp: 8 } });
    change({ ...apply, active: kept({ steps: [], effect: { duration: { kind: "manual" }, losesTempHp: true } }) });
    const end = () => {
      const { id: applicationId, revision } = context.state.effects!.applications[0];
      return change({ type: "remove", applicationId, revision });
    };
    return { ...game, end, notices: () => context.state.effects!.followUps?.length ?? 0 };
  };

  test("ends without a word once they are gone, so that end is taken back before the hit that took them", () => {
    const game = drunk(), { context, commit, preview, record, end, notices } = game;
    const hit = record(damage(1, 8)), ended = end();
    expect(notices()).toBe(0);
    // What follows has nothing to do with it, in either direction.
    for (const other of [record(damage(1, 3)), record({ type: "heal", values: { targetId: 1, amount: 2 } })].reverse()) commit(preview("undo", other));
    expectOrderedCorrection(game, hit, ended);
    commit(preview("undo", ended));
    commit(preview("undo", hit));
    end();
    expect([context.state.entityStates[1].tempHp, notices()]).toEqual([8, 1]);
  });

  test("leaves every other hit free, before its end and when the notice was given", () => {
    const some = drunk(), part = some.record(damage(1, 3));
    some.end();
    some.commit(some.preview("undo", part));
    expect([some.context.state.entityStates[1].tempHp, some.notices()]).toEqual([8, 1]);
    const none = drunk();
    none.record(damage(1, 8));
    const later = none.record(damage(1, 2));
    none.end();
    none.commit(none.preview("undo", later));
    expect(none.context.state.entityStates[1]).toMatchObject({ tempHp: 0, currentHp: 10 });
  });
});

describe("the later step that the parts of one use share", () => {
  const step = (part?: string) => ({ when: ["targetTurnStart" as const], targets: { who: "affected" as const }, test: null, results: [], ...(part && { part }) });
  /** Uses it twice. The first part keeps the step of all, and each of the others has one of its own. */
  const uses = (...parts: string[]) => {
    const game = effectTable(), { context, change, apply } = game;
    const both = [0, 1].map(() => {
      const useId = context.state.effects!.nextId;
      return parts.map((key, index) => change({ ...apply, useId, part: { key, name: key }, active: kept({ steps: index ? [step(key)] : [step()] }) }));
    });
    expect(both.flat()).toHaveLength(context.state.effects!.applications.length);
    const ids = context.state.effects!.applications.map(({ id }) => id);
    const end = (index: number) => {
      const { id: applicationId, revision } = context.state.effects!.applications.find(({ id }) => id === ids[index])!;
      return change({ type: "remove", applicationId, revision });
    };
    const shared = () => context.state.effects!.applications.filter(({ active }) => active?.rules.steps.some(({ part }) => !part)).map(({ id }) => ids.indexOf(id));
    return { ...game, end, shared };
  };

  test("went with the last of them, so the end of an earlier one waits for that, and the same action used again for neither", () => {
    const game = uses("charm", "stiff"), { end, commit, preview, shared } = game;
    const other = end(3), stiff = end(1), charm = end(0);
    expect(shared()).toEqual([2]);
    commit(preview("undo", other));
    commit(preview("redo", other));
    expectOrderedCorrection(game, stiff, charm);
    commit(preview("undo", charm));
    commit(preview("undo", stiff));
    end(0);
    expect(shared()).toEqual([1, 2]);
  });

  test("is still with another part, so the end of an earlier one comes back alone", () => {
    const { end, commit, preview, shared } = uses("charm", "stiff", "stone");
    const stiff = end(1);
    end(0);
    expect(shared()).toEqual([2, 3]);
    commit(preview("undo", stiff));
    expect(shared()).toEqual([2, 3]);
  });
});

describe("a fight recorded before an end, a part, a payment and a removal named what they rest on", () => {
  const added = /^(hasTempHp|linkEdit:parts):|^counter:.*@/;
  function older() {
    const paid = paidTable(), game = effectTable(paid), { context, change, apply, record } = game;
    const end = (at: number) => {
      const { id: applicationId, revision } = context.state.effects!.applications[at];
      return change({ type: "remove", applicationId, revision });
    };
    const look = () => structuredClone({ members: context.state.entityStates, effects: context.state.effects?.applications ?? [], notices: context.state.effects?.followUps ?? [],
      spends: context.state.spends ?? {}, slot: paid.stand(100, "slot:2") });
    const start = look();
    record({ type: "setTempHp", values: { targetId: 1, tempHp: 8 } });
    change({ ...apply, active: kept({ steps: [], effect: { duration: { kind: "manual" }, losesTempHp: true } }) });
    const hit = record(damage(1, 8));
    end(0);
    const useId = context.state.effects!.nextId;
    for (const key of ["charm", "stiff"]) change({ ...apply, useId, part: { key, name: key }, active: kept({ steps: [{ when: ["targetTurnStart"], targets: { who: "affected" }, test: null, results: [], ...(key === "stiff" && { part: key }) }] }) });
    const stiff = end(1);
    end(0);
    const slot = paid.pay(100, "slot:2");
    paid.pay(100, "slot:2");
    const typed = record({ type: "setArmorClass", values: { targetId: 1, ac: 19 } }), removal = record(removeEntity(1));
    const rows = [...context.history];
    for (const row of rows) {
      row.readKeys = row.readKeys.filter(key => !added.test(key) && (row !== removal || !key.startsWith("armor:")));
      row.writeKeys = row.writeKeys.filter(key => !added.test(key));
    }
    const reverse = (kind: ActionReversal["kind"], action: ActionRecord) => expect(paid.reverse(kind, action)).toMatchObject({ ok: true });
    return { ...game, look, start, rows, hit, stiff, slot, typed, removal, reverse };
  }

  test("goes back and forth one by one and as a whole", () => {
    const { look, start, rows, reverse } = older(), finish = look();
    for (const row of [...rows].reverse()) reverse("undo", row);
    expect(look()).toEqual(start);
    for (const row of rows) reverse("redo", row);
    expect(look()).toEqual(finish);
    reverse("rewind", rows[0]);
    expect(look()).toEqual(start);
    reverse("redo", rows[0]);
    expect(look()).toEqual(finish);
  });

  test("is still judged as it was then, one action at a time", () => {
    const { context, look, hit, stiff, slot, typed, removal, reverse } = older();
    expect(previewReversal(context, "undo", slot.operationId)).toMatchObject({ ok: false, reason: "resource" });
    expect(previewReversal(context, "undo", typed.operationId)).toMatchObject({ ok: false, reason: "mismatch" });
    reverse("undo", removal);
    for (const action of [hit, stiff]) {
      const before = look();
      reverse("undo", action);
      expect(look()).not.toEqual(before);
      reverse("redo", action);
      expect(look()).toEqual(before);
    }
  });
});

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
      source: { kind: "feature", featureId: "mend" as PcFeatureId, use: "mend", option: { id: 1, revision: 1 } }, payment: { kind: "none" }, rows: [{ step: 0, target }], totals: [], effect: null, added: [] } },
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
  const intent: UseIntent = { runId: context.runId, actor: { instanceId: 0, templateId: 100 }, source: { kind: "feature", featureId: "mend" as PcFeatureId, use: "mend", option: { id: 1, revision: 1 } },
    payment: { kind: "none" }, rows: [{ step: 0, target }], totals: [{ step: 0, result: 0, amount: 3 }], effect: null, added: [] };
  const heal = (ends: Pick<BoundUse, "endsConcentration"> = {}) => {
    const resolved = resolveUse(cast, intent);
    if (!resolved.ok) throw new Error(resolved.message);
    const use: BoundUse = { name: "Mend", rules: cast, level: 0, castLevel: 0, characterLevel: 1, modifier: 0, concentration: false, command: null, spends: null, ...ends };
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

test("a use that ends concentration rests on none being held, in both orders, and any other use does not", () => {
  const { context, record, preview, commit, heal, blocker } = healing();
  const concentrating = () => context.state.effects!.manualConcentration;
  const end = () => record({ type: "effectChange", values: effectReplay(context.state.effects!, changeEffects(context.state.effects!, rosterState(context.state), { type: "endConcentration", instanceId: 0 })!, { type: "endConcentration", instanceId: 0 })! });
  context.state.effects!.manualConcentration = [0];
  const ended = end(), used = heal({ endsConcentration: true });
  expect(blocker("undo", ended)).toBe(used.operationId);
  commit(preview("undo", used));
  commit(preview("undo", ended));
  expect(concentrating()).toEqual([0]);
  expect(blocker("redo", used)).toBe(ended.operationId);
  commit(preview("redo", ended));
  commit(preview("redo", used));
  expect(concentrating()).toEqual([]);
  commit(preview("undo", used));
  heal();
  commit(preview("undo", ended));
  expect(concentrating()).toEqual([0]);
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

/** Somebody at `currentHp` of 75, whom several can give the same thing. */
function maximumTable(currentHp: number) {
  const board = effectTable();
  const { context, change, apply, preview, commit } = board;
  Object.assign(context.state.entityStates[1], { maxHp: 75, currentHp });
  const give = (amount: number, name = "Aid", instanceId = 1) => change({ ...apply, targets: [{ instanceId }],
    preset: { name, changes: [{ kind: "add", to: "hpMax", amount, current: true }] } });
  const end = (name = "Aid") => {
    const { id, revision } = context.state.effects!.applications.find(app => app.snapshot.name === name)!;
    return change({ type: "remove", applicationId: id, revision });
  };
  const hp = () => { const member = context.state.entityStates[1]; return [member.currentHp, fullHpNow(member, context.state.effects)]; };
  const blockedBy = (kind: "undo" | "redo", action: ActionRecord, blocker: ActionRecord) =>
    expect(previewReversal(context, kind, action.operationId)).toMatchObject({ ok: false, reason: "dependency", blockerId: blocker.operationId });
  return { ...board, give, end, hp, blockedBy, undo: (action: ActionRecord) => commit(preview("undo", action)), redo: (action: ActionRecord) => commit(preview("redo", action)) };
}

test("the stronger of two Aids is undone after the weaker one, which counted for nothing beside it, and is redone before it", () => {
  const { give, hp, blockedBy, undo, redo } = maximumTable(12);
  const strong = give(10), weak = give(5);
  expect(hp()).toEqual([22, 85]);
  blockedBy("undo", strong, weak);
  undo(weak);
  undo(strong);
  expect(hp()).toEqual([12, 75]);
  blockedBy("redo", weak, strong);
  redo(strong);
  redo(weak);
  expect(hp()).toEqual([22, 85]);
});

test("the weaker Aid that held the maximum when the stronger one ended is undone after that end", () => {
  const { give, end, hp, blockedBy, undo, redo } = maximumTable(75);
  give(10);
  const weak = give(5), ended = end();
  expect(hp()).toEqual([80, 80]);
  blockedBy("undo", weak, ended);
  undo(ended);
  expect(hp()).toEqual([85, 85]);
  undo(weak);
  blockedBy("redo", ended, weak);
  redo(weak);
  redo(ended);
  expect(hp()).toEqual([80, 80]);
});

test("a losing Aid stands in nobody's way but that of another Aid on the same creature", () => {
  const { context, change, give, hp, undo } = maximumTable(12);
  give(10);
  const weak = give(5);
  give(3, "Feast");
  give(10, "Aid", 0);
  const { id, revision } = context.state.effects!.applications[0];
  change({ type: "edit", applicationId: id, revision, overrides: { duration: { kind: "rounds", count: 5, anchor: "source", boundary: "start" } } });
  undo(weak);
  expect(hp()).toEqual([25, 88]);
});

test("what made a creature too dead for Aid is undone after Aid", () => {
  const { record, give, hp, blockedBy, undo } = maximumTable(0);
  const death = record({ type: "effectChange", values: { kind: "exhaustion", affectedIds: [1], level: 6, references: [] } });
  const aid = give(5);
  expect(hp()).toEqual([0, 80]);
  blockedBy("undo", death, aid);
  undo(aid);
  undo(death);
  give(5);
  expect(hp()).toEqual([5, 80]);
});
