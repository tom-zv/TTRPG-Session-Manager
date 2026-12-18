import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { replayRosterChange, rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { advanceTurn, currentSlot, turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { expect, test } from "vitest";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { addEntity, combatProfile, damage, encounterEntity, encounterState, removeEntity } from "../../../../../tests/fixtures/encounters.js";
import type { ActionRecord, ActionReversal, PcAuthorityFact } from "./actionRecord.js";
import { effectDelta } from "../dnd5eRequestExecutor.js";
import { deriveAction } from "./deriveAction.js";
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
    const { state, runId, encounterId, viewer } = context;
    const { action } = deriveAction(state, {
      appliedEvents, version: state.version + 1, operationId: crypto.randomUUID(), encounterId, createdAt: new Date().toISOString(),
    }, { recordedBy: viewer, profilesByTemplateId, campaignId: 1 });
    for (const event of appliedEvents) DnD5eEventProcessor.applyEvent(state, event);
    state.version++;
    const row: ActionRecord = { ...action, runId, pcAuthority: [], isEffective: true, lastReversalId: null };
    history.push(row);
    return row;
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
    const { kind, targets } = plan.preview;
    const operationId = crypto.randomUUID();
    for (const row of history) {
      if (!targets.some(target => target.operationId === row.operationId)) continue;
      row.lastReversalId = operationId;
      row.isEffective = kind === "redo";
    }
    history.push({
      ...history[0], version: ++restored.version, operationId, kind, appliedEvents: [], changes: [],
      isEffective: true, lastReversalId: null, reversal: { kind, targets },
    });
    return plan.statistics;
  }
  return { context, record, preview, commit, profilesByTemplateId };
}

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

function effectTable() {
  const board = table();
  const { context, profilesByTemplateId, record } = board;
  profilesByTemplateId.set(101, combatProfile(101, { controllerUserIds: [7] }));
  function change(command: EffectChange) {
    const previous = context.state.effects!;
    const nextEffects = changeEffects(previous, rosterState(context.state), command)!;
    const { keys, after, nextId } = effectDelta(previous, nextEffects)!;
    return record({ type: "effectChange", values: {
      kind: "manual", keys, resolved: after, nextId, affectedIds: [1], references: [0],
    } });
  }
  const apply = { type: "apply", source: 0, preset: { name: "Ward" }, targets: [{ instanceId: 1 }] } satisfies EffectChange;
  const origin = { id: 17, revision: 1 };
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
