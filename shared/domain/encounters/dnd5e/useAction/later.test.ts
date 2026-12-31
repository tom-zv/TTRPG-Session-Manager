import { expect, test } from "vitest";
import type { UseRules, UseStep } from "../../../dnd5e/useRules.js";
import { changeEffects } from "../combat/applications.js";
import type { EffectsState } from "../combat/effectsState.js";
import { ownerBehind, withCommonSteps } from "../combat/followUps.js";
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
function rays(before?: EffectsState, [held, stung] = [HELD, STUNG]) {
  const board = normalizeRoster(state(5)), use = { name: "Rays", owner, rules, level: 0, castLevel: 0, characterLevel: 0, modifier: 0, concentration: false, command: null, spends: null };
  const leave = (effects: EffectsState, name: string, on: number, first?: number) => changeEffects(effects, board, { type: "apply", source: SOURCE, targets: [{ instanceId: on }],
    preset: { name }, part: { key: name, name }, origin: owner, active: activeUse(use, name, first === undefined), useId: first })!;
  const one = leave(before ?? normalizeEffects(board), "held", held), first = one.applications.at(-1)!;
  const effects = leave(one, "stung", stung, first.id);
  return { board, effects, held: first, stung: effects.applications.at(-1)! };
}

test("what goes for the whole use reaches whoever has any part of it, and the steps of one part only those who have that", () => {
  const { effects, held, stung } = rays();
  expect(pointedAt(held, effects, common, "targetTurnStart", [])).toEqual([HELD, STUNG]);
  expect(pointedAt(held, effects, common, "targetTurnStart", [STUNG])).toEqual([STUNG]);
  expect(turnMoments(held, effects, ["targetTurnStart"], [STUNG])).toEqual(["targetTurnStart"]);
  expect(pointedAt(stung, effects, stage, "trigger", [])).toEqual([STUNG]);
});

test("the same action used again is a use of its own, and what goes for all of it stays with the part that is left", () => {
  const first = rays(), again = rays(first.effects, [3, 4]), { board, effects } = again;
  const reached = (from: EffectsState) => from.applications.flatMap(app => app.active?.rules.steps.some(({ when }) => when?.includes("targetTurnStart"))
    ? [[app.snapshot.name, ...pointedAt(app, from, common, "targetTurnStart", [])]] : []);
  expect(reached(effects)).toEqual([["held", HELD, STUNG], ["held", 3, 4]]);
  const { id, revision } = first.held;
  const ended = withCommonSteps(effects, changeEffects(effects, board, { type: "remove", applicationId: id, revision })!);
  expect(reached(ended)).toEqual([["stung", STUNG], ["held", 3, 4]]);
  // It keeps the steps of its own part, and with the last part the use is over.
  const heir = ended.applications.find(app => app.id === first.stung.id)!;
  expect(heir.active!.rules.steps).toContainEqual(stage);
  const over = withCommonSteps(ended, changeEffects(ended, board, { type: "remove", applicationId: heir.id, revision: heir.revision })!);
  expect(reached(over)).toEqual([["held", 3, 4]]);
});

test("who failed a save again is on the notice of it, and without that nobody is chosen", () => {
  const { effects, held } = rays(), notice = { id: 9, applicationId: held.id, source: SOURCE, active: held.active!, instanceIds: [HELD] };
  const again: UseStep = { ...common, when: ["saveFails"] }, noted = { ...effects, followUps: [notice] };
  expect(pointedAt(held, effects, again, "saveFails", [HELD])).toEqual([]);
  expect([HELD, STUNG].filter(id => reachesNow(notice, again, id))).toEqual([HELD]);
  const from = { applicationId: held.id, moment: "saveFails" };
  expect(ownerBehind(noted, { ...from, noticeId: 9 })).toBe(notice);
  expect(ownerBehind(effects, { ...from, noticeId: 9 })).toBeUndefined();
  expect(ownerBehind(noted, { ...from, applicationId: STUNG + 50, noticeId: 9 })).toBeUndefined();
  expect(ownerBehind(noted, from)).toMatchObject({ id: held.id, recipients: held.recipients });
});

test("a step of one part, and one after the end, take nobody else, while an area stays open", () => {
  const { held, stung } = rays();
  const reached = (app: Parameters<typeof reachesNow>[0], step: UseStep) => [HELD, STUNG].filter(id => reachesNow(app, step, id));
  expect(reached(stung, stage)).toEqual([STUNG]);
  expect(reached(held, common)).toEqual([HELD, STUNG]);
  expect(reached(stung, { ...stage, targets: { who: "creatures", count: null } })).toEqual([HELD, STUNG]);
  expect(reached({ id: 4, source: SOURCE, active: held.active!, instanceIds: [HELD] }, { ...common, when: ["ends"] })).toEqual([HELD]);
});
