import { expect, test } from "vitest";
import type { EffectApplication, EffectsState } from "./combat/effectsState.js";
import { rosterState } from "./combat/rosterReplay.js";
import { movableMark, moveMark, recordMarkDrop } from "./pcRangerMark.js";
import { state } from "./testSupport.js";

const markBy = (id: number, source: number, quarry: number): EffectApplication => ({
  id, revision: 1, source, clock: null, recipients: [{ id: id + 1, instanceId: quarry, overrides: {} }],
  cast: { name: "huntersMark", printing: "revised" },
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
