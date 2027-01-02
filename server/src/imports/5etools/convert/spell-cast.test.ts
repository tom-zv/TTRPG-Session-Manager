import { describe, expect, test } from "vitest";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { deriveSpellCast } from "./spell-cast.js";

// Invented spells in the regular wording the derivation reads.

const point = { type: "point", distance: { type: "feet", amount: 60 } };
const instant = [{ type: "instant" }];
const minute = [{ type: "timed", duration: { type: "minute", amount: 1 }, concentration: true }];
const cast = (entries: unknown[], more: Record<string, unknown> = {}) => deriveSpellCast({ level: 2, range: point, duration: instant, entries, ...more });
const higher = (text: string) => ({ entriesHigherLevel: [{ type: "entries", name: "Using a Higher-Level Spell Slot", entries: [text] }] });

const area = { who: "creatures", count: null } as const;
const one = { who: "creatures", count: { base: 1 } } as const;
const held: UseStep = { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] };

describe("deriveSpellCast", () => {
  test("an area save for half, with what a higher slot adds", () => {
    expect(cast(
      ["Each creature in a 10-foot Cube makes a Dexterity saving throw, taking {@damage 4d6} Fire damage on a failed save or half as much damage on a successful one."],
      higher("The damage increases by {@scaledamage 4d6|2-9|1d6} for each spell slot level above 2."),
    )).toEqual({ steps: [{
      targets: area, test: { kind: "save", ability: "dex" },
      results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 4, sides: 6, perLevel: 1 } }, half: true }],
    }] });
  });

  test("several rays of one attack each, and more of them from a higher slot", () => {
    const [step] = cast(
      ["You hurl two rays. Make a ranged spell attack for each ray. On a hit, the target takes {@damage 1d8} Cold damage."],
      higher("You create one additional ray for each spell slot level above 2."),
    ).steps;
    expect(step.targets).toEqual({ who: "creatures", count: { base: 2, perLevel: 1 }, repeat: true });
    expect(step.test).toEqual({ kind: "attack", reach: "ranged" });
  });

  test.each([
    ["a part of its own", ["A ray strikes a creature. Make a ranged spell attack. On a hit, the target takes {@damage 1d8} Cold damage."], higher("The spell makes two rays at level 5 and three rays at level 11.")],
    ["its own text", ["A ray strikes a creature. Make a ranged spell attack. On a hit, the target takes {@damage 1d8} cold damage.", "The spell makes more rays later: two rays at 5th level and three rays at 11th level."], {}],
  ])("a cantrip gains a ray at each step, printed in %s", (_where, entries, more) => {
    expect(cast(entries, { level: 0, ...more }).steps).toEqual([{
      targets: { who: "creatures", count: { base: 1, perLevel: 1 }, repeat: true }, test: { kind: "attack", reach: "ranged" },
      results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 1, sides: 8 } } }],
    }]);
  });

  test("a condition for the duration is an effect on whoever fails", () => {
    expect(cast(
      ["Choose a Humanoid that you can see within range. The target must succeed on a Wisdom saving throw or have the {@condition Stunned|XPHB} condition for the duration."],
      { duration: minute },
    )).toMatchObject({ steps: [{ targets: { ...one, creatureTypes: ["humanoid"] }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }], effect: { conditions: [{ name: "stunned" }] } });
  });

  test("a lasting area hurts at the moments it names", () => {
    const burn = { on: "landed", kind: "damage", damageTypes: ["acid"], amount: { dice: { base: 3, sides: 4 } } };
    expect(cast([
      "A pool of slime fills a 20-foot square within range for the duration.",
      "A creature that enters the pool for the first time on a turn or ends its turn there must succeed on a Constitution saving throw or take {@damage 3d4} Acid damage.",
    ], { duration: minute })).toMatchObject({
      steps: [held, { when: ["enters", "targetTurnEnd"], targets: area, test: { kind: "save", ability: "con" }, results: [burn] }],
    });
  });

  test("the same attack again on a later turn", () => {
    const { steps } = cast([
      "Make a melee spell attack against one creature within reach. On a hit, the target takes {@damage 2d6} Force damage.",
      "Until the spell ends, you can take a Bonus Action to make the attack again.",
    ], { duration: minute });
    expect(steps.at(-1)).toMatchObject({
      when: ["cast", "bonusAction"], test: { kind: "attack", reach: "melee" }, results: [{ on: "landed", kind: "damage" }],
    });
  });

  test("healing, and the conditions it ends", () => {
    expect(cast(["A creature you touch regains {@dice 3d6} Hit Points. The spell also ends the {@condition Poisoned|XPHB} condition on the target."]).steps).toEqual([{
      targets: one, test: null,
      results: [{ on: "always", kind: "heal", amount: { dice: { base: 3, sides: 6 } } }, { on: "always", kind: "end", conditions: ["poisoned"] }],
    }]);
  });

  test("a success with a roll of its own", () => {
    expect(cast([
      "One creature you can see within range makes a Constitution saving throw. It takes {@damage 6d6} Necrotic damage on a failed save. On a successful save, it takes {@damage 2d6} Necrotic damage.",
    ]).steps).toEqual([{ targets: one, test: { kind: "save", ability: "con" }, results: [
      { on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 6, sides: 6 } } },
      { on: "resisted", kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 2, sides: 6 } } },
    ] }]);
  });

  test("a save at a later moment of the area is not one of those it already has", () => {
    const { steps } = cast([
      "Thick smoke fills a 20-foot Cube within range for the duration.",
      "Each creature in the Cube must succeed on a Constitution saving throw or have the {@condition Poisoned|XPHB} condition for the duration.",
      "A creature that enters the smoke must succeed on a Dexterity saving throw or take {@damage 2d6} Fire damage.",
    ], { duration: minute });
    expect(steps.find(({ when }) => when?.includes("enters"))).toMatchObject({ targets: area, test: { kind: "save", ability: "dex" } });
  });

  test("a condition it only mentions, and a list of options, give nothing", () => {
    expect(cast([
      "You mend one broken object within range. A {@condition Blinded|XPHB} creature can't watch it.",
      { type: "list", items: ["The object explodes, and each creature near it takes {@damage 9d6} Fire damage."] },
    ])).toEqual({ steps: [] });
  });

  test("an unreadable record has no steps", () => {
    expect(deriveSpellCast({})).toEqual({ steps: [] });
  });
});
