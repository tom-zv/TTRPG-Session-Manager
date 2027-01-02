import { expect, test } from "vitest";
import { earlierSingle, type EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { briefKey, changedSingles, earlierBrief, singleKey } from "./oneAtATime.js";

const app = (id: number, source: number | "manual", spell: number, snapshot: object = {}, kind = "spell") =>
  ({ id, source, preset: { kind, id: spell }, snapshot: { concentration: false, endsWhen: ["sourceIncapacitated", "sourceDead"], ...snapshot } });
const effects = (...applications: ReturnType<typeof app>[]) => ({ applications }) as unknown as EffectsState;

test("only the same caster's own brief cast of the same spell makes way, and only its begin and end are told", () => {
  const others = [app(2, 1, 9), app(3, 0, 8), app(4, 0, 9, { concentration: true }), app(5, 0, 9, { endsWhen: ["sourceDead"] }), app(6, "manual", 9), app(7, 0, 9, {}, "item")];
  const all = effects(app(1, 0, 9), ...others);
  expect(earlierBrief(all, 0, 9).map(({ id }) => id)).toEqual([1]);
  expect(changedSingles(all, effects(...others))).toEqual([briefKey(0, 9)]);
  expect(changedSingles(effects(...others), all)).toEqual([briefKey(0, 9)]);
  expect(changedSingles(all, all)).toEqual([]);
  expect(changedSingles(all, effects(app(1, 0, 9), ...others.slice(2)))).toEqual([briefKey(1, 9), briefKey(0, 8)]);
  // An edit that makes it another kind of effect ends it as such.
  expect(changedSingles(effects(app(1, 0, 9)), effects(app(1, 0, 9, { concentration: true })))).toEqual([briefKey(0, 9)]);
});

test("of a feature's effects only its user's own with that name makes way, whatever the use behind it", () => {
  const bond = (id: number, source: number | "manual", single?: string) => ({ ...app(id, source, 9, {}, "feature"), ...(single && { single }) });
  const others = [bond(2, 1, "bond"), bond(3, 0, "form"), bond(4, 0), bond(5, "manual", "bond")], all = effects(bond(1, 0, "bond"), ...others);
  expect(earlierSingle(all, 0, "bond").map(({ id }) => id)).toEqual([1]);
  expect(changedSingles(all, effects(...others))).toEqual([singleKey(0, "bond")]);
  expect(changedSingles(effects(...others), all)).toEqual([singleKey(0, "bond")]);
  expect(changedSingles(all, effects(bond(1, 0, "bond"), bond(2, 1, "bond"), bond(3, 0, "form")))).toEqual([]);
});
