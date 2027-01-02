import { expect, test } from "vitest";
import type { EffectApplication, EffectsState } from "./combat/effectsState.js";
import { rosterState } from "./combat/rosterReplay.js";
import { movableMark, moveMark, recordMarkDrop } from "./pcRangerMark.js";
import { state } from "./testSupport.js";

const markBy = (id: number, source: number, quarry: number, cast: EffectApplication["cast"] = { name: "huntersMark", printing: "revised" }): EffectApplication => ({
  id, revision: 1, source, clock: null, recipients: [{ id: id + 1, instanceId: quarry, overrides: {} }],
  cast,
  snapshot: { name: "Hunter's Mark", concentration: true, duration: { kind: "manual" }, sources: [], saves: [], conditions: [], suppress: [], implications: [] },
});

test("two casters' marks on one quarry are each moved by their own caster alone", () => {
  const board = rosterState(state(4));
  const effects: EffectsState = { version: 1, nextId: 50, applications: [markBy(7, 0, 2), markBy(9, 1, 2)],
    pending: [], legacy: [], manualConcentration: [], fallenProne: [] };
  const fallen = recordMarkDrop(effects, 2, board);
  const movable = (now: EffectsState, caster: number) =>
    movableMark({ ...board, effects: now }, caster, { isGm: true, userId: 1 }, () => "creature");
  expect([movable(fallen, 0), movable(fallen, 1)]).toEqual([
    { applicationId: 7, quarryId: 2 }, { applicationId: 9, quarryId: 2, wait: "turn" }]);

  const moved = moveMark(fallen, 7, 3);
  expect(moved.applications.map(app => [app.id, app.source, app.recipients[0].instanceId])).toEqual([[7, 0, 3], [9, 1, 2]]);
  expect([movable(moved, 0), movable(moved, 1)]).toEqual([undefined, { applicationId: 9, quarryId: 2, wait: "turn" }]);
});

test.each(["revised", "older"] as const)("a %s Hex moves as the mark does, but never on the turn of the fall", printing => {
  const board = rosterState(state(4));
  const hex = markBy(7, 0, 2, { name: "hex", printing });
  const effects: EffectsState = { version: 1, nextId: 50, applications: [hex], pending: [], legacy: [], manualConcentration: [], fallenProne: [] };
  const fallen = recordMarkDrop(effects, 2, board);
  const movable = (now: EffectsState, currentTurn = board.currentTurn, currentRound = board.currentRound) =>
    movableMark({ ...board, currentTurn, currentRound, effects: now }, 0, { isGm: true, userId: 1 }, () => "creature");
  expect(movable(effects)).toBeUndefined();
  expect(movable(fallen)).toEqual({ applicationId: 7, quarryId: 2, wait: "laterTurn" });
  expect(movable(fallen, board.currentTurn, board.currentRound + 1)).toEqual({ applicationId: 7, quarryId: 2 });
  expect(moveMark(fallen, 7, 3).applications).toEqual([{ ...hex, revision: 2, recipients: [{ ...hex.recipients[0], instanceId: 3 }] }]);
  // One that lies on several creatures has nobody to move from.
  const wide = { ...fallen, applications: [{ ...hex, recipients: [...hex.recipients, { id: 20, instanceId: 3, overrides: {} }] }] };
  expect(movable(wide, board.currentTurn, board.currentRound + 1)).toBeUndefined();
});
