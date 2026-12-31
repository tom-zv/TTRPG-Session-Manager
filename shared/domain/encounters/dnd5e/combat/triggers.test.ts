import { expect, test } from "vitest";
import type { EffectSave } from "shared/DTO/effects/types.js";
import { state } from "../testSupport.js";
import { changeEffects, projectEffects, reconcileEffects } from "./applications.js";
import type { ActiveUse, EffectsState } from "./effectsState.js";
import { withFollowUps } from "./followUps.js";
import { normalizeEffects } from "./legacyConditions.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import { scheduledBoundaries } from "./timing.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "./triggers.js";

const board = normalizeRoster(state());
const empty = normalizeEffects(board);
const save: EffectSave = {
  anchor: "target", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 14 },
  onSuccess: "endRecipient", onFailure: "continue",
};
const cast = {
  type: "apply" as const, source: 2, targets: [{ instanceId: 0 }, { instanceId: 1 }],
  preset: { name: "Binding", saves: [save], concentration: true },
};
const held = changeEffects(empty, board, cast)!;
const choice = ({ id, revision }: { id: number; revision: number }) => ({ pendingId: id, revision, outcome: "success" as const });

// 2024 Free Rules, Rules Glossary (Concentration) and Playing the Game (Dropping to 0 HP, Temporary HP).
test("independent hits cap Constitution DC at 30 and losing concentration removes all outstanding checks", () => {
  let effects = held;
  for (const amount of [0, 4, 27, 80]) effects = afterDamage(effects, 2, amount, false);
  expect(effects.pending.map(p => [p.save.ability, p.save.dc])).toEqual([["con", 10], ["con", 13], ["con", 30]]);
  expect(new Set(effects.pending.map(p => p.occurrenceId)).size).toBe(3);
  const survived = resolveSaves(effects, [choice(effects.pending[1])])!.state;
  expect(survived.pending).toEqual([effects.pending[0], effects.pending[2]]);
  const failed = resolveSaves(survived, [{ ...choice(effects.pending[0]), outcome: "failure" }])!.state;
  expect(failed).toMatchObject({ pending: [], applications: [] });
  expect(afterDamage(effects, 2, 14, true)).toMatchObject({ pending: [], applications: [] });
  expect(changeEffects(effects, board, { ...cast, concentration: "replace" })!.pending).toEqual([]);
});

test("legacy concentration can fail without touching a different caster", () => {
  const hit = afterDamage({ ...held, manualConcentration: [1] }, 1, 5, false);
  const lost = resolveSaves(hit, [{ ...choice(hit.pending[0]), outcome: "failure" }])!.state;
  expect(lost.manualConcentration).toEqual([]);
  expect(lost.applications).toEqual(held.applications);
});

test("a shared end is previewed without allocating, and an earlier success retires later missed saves for just that target", () => {
  const group = applyRosterChange(board, { type: "group", memberIds: [0, 1], name: "Scouts", rollerId: 1 })!;
  const [end] = scheduledBoundaries(group, { type: "advance" });
  const due = pendingForTurn({ ...group, effects: held });
  expect(due.map(p => p.instanceId)).toEqual([0, 1]);
  expect(due[0].occurrenceId).toBe(due[1].occurrenceId);
  expect(held.pending).toEqual([]);
  const ids = due.map(p => String(p.id));
  expect(finishBoundary(held, end, ids, [], false)).toBeNull();
  expect(finishBoundary(held, end, ids.slice(1), [], true)).toBeNull();
  expect(finishBoundary(held, end, ids, [choice(due[0]), choice(due[0])], true)).toBeNull();
  const first = finishBoundary(held, end, ids, [choice(due[1])], true)!.state;
  expect(first.pending).toMatchObject([{ id: due[0].id, revision: 2, status: "deferred" }]);
  expect(resolveSaves(first, [choice(due[0])])).toBeNull();
  const later = triggerBoundary(first, end, group);
  expect(later.pending.map(p => p.instanceId)).toEqual([0, 0]);
  expect(later.pending[1].occurrenceId).toBeGreaterThan(due[0].occurrenceId);
  expect(resolveSaves(later, [choice(later.pending[0])])!.state).toMatchObject({ pending: [], applications: [] });
});

test("ending a turn leaves another combatant's unlisted check due and settles one that was listed", () => {
  const hit = afterDamage(held, 2, 22, false);
  const [check] = hit.pending;
  const [end] = scheduledBoundaries(board, { type: "advance" });
  const due = pendingForTurn({ ...board, effects: hit });
  expect(due.map(p => p.instanceId)).toEqual([2, 0]);
  const own = [String(due[1].id)];
  expect(finishBoundary(hit, end, [String(check.id)], [], true)).toBeNull();
  expect(finishBoundary(hit, end, [...own, ...own], [], true)).toBeNull();
  expect(finishBoundary(hit, end, own, [choice(check), choice(due[1])], false)).toBeNull();
  expect(finishBoundary(hit, end, [...own, "999"], [], true)).toBeNull();
  const ended = finishBoundary(hit, end, own, [], true)!.state;
  expect(ended.pending).toEqual([check, expect.objectContaining({ id: due[1].id, status: "deferred" })]);
  const listed = finishBoundary(hit, end, due.map(p => String(p.id)), [choice(check)], true)!.state;
  expect(listed.pending).toMatchObject([{ id: due[1].id, status: "deferred" }]);
});

test("expiry at a wrapped start removes missed checks while a dormant recipient waits for deployment", () => {
  const setup = normalizeRoster(state(3, { phase: "setup" }));
  const parked = applyRosterChange(setup, { type: "park", memberIds: [1] })!;
  const staged = changeEffects(empty, parked, { ...cast, preset: { ...cast.preset,
    saves: [{ ...save, boundary: "start", anchor: { instanceId: 0 } }],
    duration: { kind: "rounds", count: 1, anchor: { instanceId: 0 }, boundary: "start" },
  } })!;
  const running = { ...parked, phase: "running" as const };
  const started = reconcileEffects(staged, parked, running);
  const [start] = scheduledBoundaries(parked, { type: "start", after: running });
  const due = triggerBoundary(started, start, running);
  expect(due.pending.map(p => p.instanceId)).toEqual([0]);
  const [, wrap] = scheduledBoundaries({ ...running, currentTurn: 1 }, { type: "advance" });
  expect(wrap.board.currentRound).toBe(2);
  const expired = triggerBoundary(due, wrap, wrap.board);
  expect(expired.pending).toEqual([]);
  expect(projectEffects(expired, 0).effects).toEqual([]);
  expect(expired.applications[0].recipients).toMatchObject([{ instanceId: 1, dormant: true }]);
});

test("two equal rules ask twice and say which is which, by the rules the recipient really follows", () => {
  const con: EffectSave = { ...save, ability: "con" };
  const effects = changeEffects(empty, board, { type: "apply", source: 2, preset: { name: "Venom", saves: [save, save] },
    targets: [{ instanceId: 0 }, { instanceId: 1, overrides: { saves: [con, save] } }] })!;
  const turn = (currentTurn: number) => pendingForTurn({ ...board, currentTurn, effects }).map(p => [p.instanceId, p.save.ability, p.saveIndex]);
  expect(turn(0)).toEqual([[0, "wis", 0], [0, "wis", 1]]);
  // Its own list replaces the effect's, and the place counts in that list.
  expect(turn(1)).toEqual([[1, "con", 0], [1, "wis", 1]]);
});

test("checks recorded before their rule was named resolve and pass a turn as they did", () => {
  const [end] = scheduledBoundaries(board, { type: "advance" });
  const triggered = triggerBoundary(held, end, board);
  const old = { ...triggered, pending: triggered.pending.map(({ saveIndex: _, ...prompt }) => prompt) };
  expect(old.pending).toHaveLength(1);
  const results = (effects: typeof held) => resolveSaves(effects, [choice(effects.pending[0])])!.state;
  expect(results(old)).toEqual(results(triggered));
  const ids = (effects: typeof held) => pendingForTurn({ ...board, effects }).map(p => String(p.id));
  const after = finishBoundary(old, end, ids(old), [], true)!.state;
  expect(after.pending.map(p => [p.status, p.saveIndex])).toEqual([["deferred", undefined], ["deferred", 0]]);
});

test("a save that failed again is noted once for each creature where its use says what follows, and until the effect is gone from it", () => {
  const use = (when: "saveFails" | "trigger"): ActiveUse => ({ owner: { kind: "creature", id: 9, key: "bonus action/Gaze", name: "Gaze", concentration: false }, level: 0, castLevel: 0, characterLevel: 0, modifier: 0, byCreature: true,
    rules: { steps: [{ when: [when], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }] }], effect: { duration: { kind: "manual" } } } });
  const preset = { ...cast.preset, concentration: false }, on = (active: ActiveUse) => changeEffects(empty, board, { ...cast, preset, active })!;
  const fail = (effects: EffectsState) => {
    const due = pendingForTurn({ ...board, effects });
    return withFollowUps(effects, resolveSaves({ ...effects, pending: due, nextId: due[0].id + 1 }, [{ ...choice(due[0]), outcome: "failure" }])!.state, board.entityStates);
  };
  expect(fail(on(use("trigger"))).followUps).toBeUndefined();
  const once = fail(on(use("saveFails"))), [app] = once.applications;
  expect(once.followUps).toMatchObject([{ applicationId: app.id, source: 2, instanceIds: [0] }]);
  expect(fail(once).followUps).toEqual(once.followUps);
  const ended = changeEffects(once, board, { type: "remove", applicationId: app.id, recipientId: app.recipients[0].id, revision: app.revision })!;
  expect(withFollowUps(once, ended, board.entityStates).followUps).toBeUndefined();
});
