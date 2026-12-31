import { expect, test } from "vitest";
import type { UseRules } from "../../../dnd5e/useRules.js";
import { state } from "../testSupport.js";
import { changeEffects, reconcileEffects } from "./applications.js";
import type { ActiveUse } from "./effectsState.js";
import { withFollowUps } from "./followUps.js";
import { normalizeEffects } from "./legacyConditions.js";
import { normalizeRoster } from "./roster.js";
import type { RosterState } from "./rosterTypes.js";

const CASTER = 0, TARGET = 1;
const cast = (steps: UseRules["steps"], effect: Omit<NonNullable<UseRules["effect"]>, "duration"> = {}): ActiveUse =>
  ({ owner: { kind: "feature", id: 1, revision: 1, key: "bead", name: "Bead", concentration: false }, rules: { steps, effect: { duration: { kind: "manual" }, ...effect } },
    level: 7, castLevel: 7, characterLevel: 13, modifier: 4 });
const ending = (who: "area" | "affected"): UseRules["steps"] =>
  [{ when: ["ends"], targets: who === "area" ? { who: "creatures", count: null } : { who }, test: null, results: [] }];

/** Cast by one on themselves, who is then buried or, once buried, taken off the board. */
function buried(active: ActiveUse, tempHp = 0, remove = false) {
  const board = normalizeRoster(state(3));
  const before = changeEffects(normalizeEffects(board), board, { type: "apply", source: CASTER, targets: [{ instanceId: CASTER }],
    preset: { name: "Bead", concentration: true }, active })!;
  const grave: RosterState = { ...board, entityStates: board.entityStates.map(row => row.instanceId === CASTER ? { ...row, tempHp, currentHp: 0, inGrave: true } : row) };
  const after = withFollowUps(before, reconcileEffects(before, { ...board, effects: before }, { ...grave, effects: before }), grave.entityStates);
  expect(after.applications).toEqual([]);
  const later = remove ? { ...grave, entityStates: grave.entityStates.filter(row => row.instanceId !== CASTER) } : grave;
  return reconcileEffects(after, { ...grave, effects: after }, { ...later, effects: after }).followUps?.map(row => row.instanceIds);
}

test("a spell whose holder was buried or removed keeps its notice for an area or for words, and for nothing else", () => {
  expect(buried(cast(ending("area")))).toEqual([[CASTER]]);
  expect(buried(cast(ending("area")), 0, true)).toEqual([[CASTER]]);
  expect(buried(cast([], { afterwards: "They vanish." }))).toEqual([[CASTER]]);
  expect(buried(cast(ending("affected")))).toBeUndefined();
  expect(buried(cast([], { losesTempHp: true }), 9)).toBeUndefined();
});

test("a waiting notice goes with a creature that is buried only where nothing outlasts it", () => {
  const board = normalizeRoster(state(3));
  const grave: RosterState = { ...board, entityStates: board.entityStates.map(row => row.instanceId === TARGET ? { ...row, inGrave: true } : row) };
  const left = (active: ActiveUse) => {
    const effects = { ...normalizeEffects(board), followUps: [{ id: 9, source: CASTER, active, instanceIds: [CASTER, TARGET] }] };
    return reconcileEffects(effects, { ...board, effects }, { ...grave, effects }).followUps?.map(row => row.instanceIds);
  };
  expect(left(cast(ending("area")))).toEqual([[CASTER, TARGET]]);
  expect(left(cast(ending("affected")))).toEqual([[CASTER]]);
});
