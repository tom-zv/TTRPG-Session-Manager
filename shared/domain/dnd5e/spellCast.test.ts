import { describe, expect, test } from "vitest";
import { validateSpellCast, type SpellCast } from "./spellCast.js";

const minutes = (count: number) => ({ kind: "minutes", count, anchor: "source", boundary: "start" }) as const;
const bolt: SpellCast = {
  steps: [{
    targets: { who: "creatures", count: { base: 1, perLevel: 1 }, repeat: true },
    test: { kind: "attack", reach: "ranged" },
    results: [
      { on: "landed", kind: "damage", damageTypes: ["fire", "cold"], amount: { dice: { base: 2, sides: 6, perLevel: 1 }, flat: { base: 3 } }, half: true },
      { on: "landed", kind: "effect", variant: "slow" },
    ],
  }, {
    when: ["cast", "enters", "targetTurnEnd"],
    targets: { who: "affected" },
    test: null,
    results: [{ on: "always", kind: "heal", amount: "byHand" }],
  }],
  effect: {
    duration: minutes(1),
    variants: [{ key: "slow", name: "Slow", rules: { conditions: [{ name: "restrained" }] } }],
    bySlot: [{ from: 3, duration: minutes(60) }, { from: 5, concentration: false }],
  },
};
const { effect } = bolt;
const [step] = bolt.steps;
const parts = { ...effect, variants: ["slow", "fast"].map(key => ({ key, name: key, rules: {} })) };
const forPart = (part: string) => ({ when: ["trigger"], part, targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "heal", amount: "full" }] });
const paths = (input: unknown) => {
  const result = validateSpellCast(input, "cast");
  return result.ok ? [] : result.issues.map(issue => issue.path);
};

describe("validateSpellCast", () => {
  test("accepts a cast with several results, a step that comes back and an effect, and one that leaves nothing to record", () => {
    expect(paths(bolt)).toEqual([]);
    expect(paths({ steps: [] })).toEqual([]);
    expect(paths({ steps: [], note: "x".repeat(300) })).toEqual([]);
    // One part is named at the start, and without names the table picks any.
    expect(paths({ effect: parts, steps: [step, forPart("slow")] })).toEqual([]);
    expect(paths({ effect: parts, steps: [{ ...step, results: [{ on: "landed", kind: "effect" }] }, forPart("slow"), forPart("fast")] })).toEqual([]);
  });

  test.each([
    ["a field it does not know", { ...bolt, notes: "x" }, "cast.notes"],
    ["an empty note", { ...bolt, note: "" }, "cast.note"],
    ["an untrimmed note", { ...bolt, note: " Roll 1d8." }, "cast.note"],
    ["a note that is too long", { steps: [], note: "x".repeat(301) }, "cast.note"],
    ["a note that is no text", { steps: [], note: 8 }, "cast.note"],
    ["a kind it does not know", { steps: [{ ...step, results: [{ on: "landed", kind: "push" }] }] }, "cast.steps.0.results.0.kind"],
    ["a field of another kind", { effect, steps: [{ ...step, test: { kind: "save", ability: "wis", reach: "melee" } }] }, "cast.steps.0.test.reach"],
    ["zero dice", { steps: [{ ...step, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 0, sides: 6 } } }] }] }, "cast.steps.0.results.0.amount.dice.base"],
    ["an empty amount", { steps: [{ ...step, results: [{ on: "landed", kind: "heal", amount: {} }] }] }, "cast.steps.0.results.0.amount"],
    ["the cast named as the only moment", { effect, steps: [{ ...step, when: ["cast"] }] }, "cast.steps.0.when"],
    ["a moment named twice", { effect, steps: [{ ...step, when: ["enters", "enters"] }] }, "cast.steps.0.when"],
    ["an effect the spell does not have", { steps: [step] }, "cast.steps.0.results.1"],
    ["those under an effect the spell does not have", { steps: [{ targets: { who: "affected" }, test: { kind: "save", ability: "wis" }, results: [] }] }, "cast.steps.0.targets.who"],
    ["a creature type with a space around it", { effect, steps: [{ ...step, targets: { who: "creatures", count: null, creatureTypes: ["undead "] } }] }, "cast.steps.0.targets.creatureTypes.0"],
    ["a creature type in capitals", { effect, steps: [{ ...step, targets: { who: "creatures", count: null, creatureTypes: ["Undead"] } }] }, "cast.steps.0.targets.creatureTypes.0"],
    ["a variant the effect does not have", { effect: { duration: effect?.duration }, steps: [step] }, "cast.steps.0.results.1.variant"],
    ["an effect without a duration", { steps: [], effect: { conditions: [{ name: "prone" }] } }, "cast.effect.duration"],
    ["a condition the effect engine does not know", { steps: [], effect: { ...effect, conditions: [{ name: "sleepy" }] } }, "cast.effect.conditions"],
    ["slot levels out of order", { steps: [], effect: { ...effect, bySlot: [{ from: 5 }, { from: 3 }] } }, "cast.effect.bySlot.1.from"],
    ["concentration switched on", { steps: [], effect: { ...effect, bySlot: [{ from: 5, concentration: true }] } }, "cast.effect.bySlot.0.concentration"],
    ["a step that does nothing", { steps: [{ ...step, test: null, results: [] }] }, "cast.steps.0.results"],
    ["an outcome without a test", { effect, steps: [{ ...step, test: null, results: [{ on: "landed", kind: "effect" }] }] }, "cast.steps.0.results.0.on"],
    ["half damage from a Hit Point limit", { effect, steps: [{ ...step, test: { kind: "hp", atMost: 50 } }] }, "cast.steps.0.results.0.half"],
    ["a repeat without a number of targets", { effect, steps: [{ ...step, targets: { who: "creatures", count: null, repeat: true } }] }, "cast.steps.0.targets.repeat"],
    ["a later step after a start that leaves nothing", { effect: { duration: minutes(1) }, steps: [{ when: ["ends"], targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: "full" }] }] }, "cast.steps.0.when"],
    ["an effect that only a later step leaves", { effect: { duration: minutes(1) }, steps: [{ ...step, when: ["enters"], results: [{ on: "landed", kind: "effect" }] }] }, "cast.steps.0.when"],
    ["words for the end of an effect that no step leaves", { steps: [], effect: { ...effect, afterwards: "It falls." } }, "cast.effect.afterwards"],
    ["steps for a part that no result names beside one that is named", { effect: parts, steps: [step, forPart("fast")] }, "cast.steps.1.part"],
    ["steps for a part that only a later step leaves", { effect: parts, steps: [step, { ...forPart("slow"), results: [{ on: "always", kind: "effect", variant: "fast" }] }, forPart("fast")] }, "cast.steps.2.part"],
    ["a choice of one condition without the conditions", { steps: [{ ...step, results: [{ on: "always", kind: "end", one: true }] }] }, "cast.steps.0.results.0.one"],
  ])("refuses %s", (_, input, path) => {
    expect(paths(input)).toEqual([path]);
  });
});
