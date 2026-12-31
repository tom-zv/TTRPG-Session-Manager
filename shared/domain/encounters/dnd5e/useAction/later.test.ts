import { expect, test } from "vitest";
import type { UseRules, UseStep } from "../../../dnd5e/useRules.js";
import { changeEffects } from "../combat/applications.js";
import type { EffectsState } from "../combat/effectsState.js";
import { normalizeEffects } from "../combat/legacyConditions.js";
import { normalizeRoster } from "../combat/roster.js";
import { state } from "../testSupport.js";
import { activeUse } from "./bind.js";
import { pointedAt, reachesNow, turnMoments } from "./later.js";

const SOURCE = 0, HELD = 1, STUNG = 2;
const owner = { kind: "creature", id: 9, key: "action/Rays", name: "Rays", concentration: false } as const;
const common: UseStep = { when: ["targetTurnStart"], targets: { who: "affected" }, test: { kind: "save", ability: "wis" }, results: [] };
const stage: UseStep = { when: ["trigger"], part: "stung", targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }] };
const rules: UseRules = { steps: [
  { targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "effect", variant: "held" }] },
  { targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "effect", variant: "stung" }] }, common, stage],
  effect: { duration: { kind: "manual" }, variants: ["held", "stung"].map(key => ({ key, name: key, rules: {} })) } };

/** One effect for each part, each on another creature. The first keeps what goes for the whole use. */
function rays() {
  const board = normalizeRoster(state(3)), use = { name: "Rays", owner, rules, level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration: false, command: null, spends: null };
  const leave = (effects: EffectsState, name: string, on: number, first: boolean) => changeEffects(effects, board, { type: "apply", source: SOURCE, targets: [{ instanceId: on }],
    preset: { name }, origin: owner, active: activeUse(use, name, first) })!;
  const effects = leave(leave(normalizeEffects(board), "held", HELD, true), "stung", STUNG, false);
  return { effects, held: effects.applications[0], stung: effects.applications[1], leave };
}

test("what goes for the whole use reaches whoever has any part of it, and the steps of one part only those who have that", () => {
  const { effects, held, stung, leave } = rays();
  expect(pointedAt(held, effects, common, "targetTurnStart", [])).toEqual([HELD, STUNG]);
  expect(pointedAt(held, effects, common, "targetTurnStart", [STUNG])).toEqual([STUNG]);
  expect(turnMoments(held, effects, ["targetTurnStart"], [STUNG])).toEqual(["targetTurnStart"]);
  expect(pointedAt(stung, effects, stage, "trigger", [])).toEqual([STUNG]);
  // The same action used again is a use of its own.
  expect(pointedAt(held, leave(effects, "held", SOURCE, true), common, "targetTurnStart", [])).toEqual([HELD, STUNG]);
});

test("a step of one part, and one after the end, take nobody else, while an area stays open", () => {
  const { held, stung } = rays();
  const reached = (app: Parameters<typeof reachesNow>[0], step: UseStep) => [HELD, STUNG].filter(id => reachesNow(app, step, id));
  expect(reached(stung, stage)).toEqual([STUNG]);
  expect(reached(held, common)).toEqual([HELD, STUNG]);
  expect(reached(stung, { ...stage, targets: { who: "creatures", count: null } })).toEqual([HELD, STUNG]);
  expect(reached({ id: 4, source: SOURCE, active: held.active!, instanceIds: [HELD] }, { ...common, when: ["ends"] })).toEqual([HELD]);
});
