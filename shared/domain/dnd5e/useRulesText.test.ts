import { expect, test } from "vitest";
import type { SpellCast, SpellEffect } from "./spellCast.js";
import type { Amount, UseStep } from "./useRules.js";
import { addedSpellTags, castTags } from "./spellTags.js";
import { conditionText, lastingText, stepText } from "./useRulesText.js";

const clock = { anchor: "source", boundary: "start" } as const;
const held: SpellEffect = {
  duration: { kind: "minutes", count: 60, ...clock },
  conditions: [{ name: "paralyzed" }],
  saves: [{ ability: "wis", dc: { kind: "sourceDC" }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" }],
  bySlot: [{ from: 5, duration: { kind: "minutes", count: 480, ...clock } }],
};
const blast: UseStep = {
  targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
  results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 8, sides: 6, perLevel: 1 } }, half: true }],
};
const hold: UseStep = {
  targets: { who: "creatures", count: { base: 1, perLevel: 1 }, creatureTypes: ["humanoid"] }, test: { kind: "save", ability: "wis" },
  results: [{ on: "landed", kind: "effect" }],
};

test.each<[string, UseStep, number]>([
  ["Area · Dexterity save · 8d6 fire, half on a success · +1d6 per slot level", blast, 3],
  ["1 Humanoid · Wisdom save · Paralyzed on a failed save · +1 target per slot level", hold, 2],
  ["1 creature · Ranged spell attack · 1d10 fire or cold · +1d10 at levels 5, 11 and 17", {
    targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "ranged" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire", "cold"], amount: { dice: { base: 1, sides: 10, perLevel: 1 } } }],
  }, 0],
  ["6 creatures · Heals 2d8 + modifier Hit Points and ends Blinded or Poisoned", {
    targets: { who: "creatures", count: { base: 6 } }, test: null,
    results: [
      { on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8 }, modifier: true } },
      { on: "always", kind: "end", conditions: ["blinded", "poisoned"], one: true },
    ],
  }, 3],
  ["On entering the area or at the end of the target’s turn · Area · Constitution save · 5 poison, half on a success · Paralyzed on a failed save", {
    ...blast, when: ["enters", "targetTurnEnd"], test: { kind: "save", ability: "con" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["poison"], amount: { flat: { base: 5 } }, half: true }, { on: "landed", kind: "effect" }],
  }, 3],
  ["1 creature · Melee spell attack · 4 piercing · Paralyzed if it is Large or smaller", { targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "melee" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["piercing"], amount: { flat: { base: 4 } } }, { on: "landed", kind: "effect", if: "it is Large or smaller" }] }, 0],
  ["When something sets it off · Those under the effect · Ends this effect", { when: ["trigger"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }] }, 0],
  ["When something sets it off · Each target · Dexterity save · 8d6 fire, half on a success · +1d6 per slot level", { ...blast, when: ["trigger"] }, 3],
])("a step reads as one line: %s", (line, step, level) => {
  expect(stepText(step, { level, effect: held })).toBe(line);
});

const left = { on: "always", kind: "effect" } as const;
const ends: UseStep["results"][number] = { on: "always", kind: "end", conditions: ["poisoned"] };
const named = (...keys: string[]): SpellEffect => ({ duration: { kind: "manual" }, variants: keys.map(key => ({ key, name: `Part ${key}`, rules: {} })) });

test("a tick says what it gives and when, and once where the part has the name of its condition", () => {
  const dice: SpellEffect = { duration: { kind: "manual" }, variants: [{ key: "low", name: "1–4", rules: {} }] };
  expect(conditionText([{ on: "landed", kind: "effect", if: "it is Large or smaller" }], held)).toBe("Paralyzed, if it is Large or smaller");
  expect(conditionText([{ on: "landed", kind: "effect", variant: "low", if: "its d8 shows 1–4" }], dice)).toBe("If its d8 shows 1–4");
});

test.each<[string, UseStep["results"], SpellEffect]>([
  ["Self · Its effect", [left], named("a")],
  ["Self · One of its effects", [left], named("a", "b")],
  ["Self · Ends Poisoned and leaves its effect", [ends, left], named("a")],
  ["Self · Ends Poisoned and leaves Part a", [ends, { ...left, variant: "a" }], named("a")],
  ["Self · Leaves its effect and gives temporary Hit Points entered by hand", [left, { on: "always", kind: "tempHp", amount: "byHand" }], named("a")],
  ["Self · 2 fire and Paralyzed", [{ on: "always", kind: "damage", damageTypes: ["fire"], amount: { flat: { base: 2 } } }, left], held],
])("an effect is never what the step ends or heals: %s", (line, results, effect) => {
  expect(stepText({ targets: { who: "self" }, test: null, results }, { level: 1, effect })).toBe(line);
});

test("an effect reads as one line, with what a higher slot changes", () => {
  expect(lastingText(held)).toBe("1 hour · Paralyzed · Wisdom save at the end of the target’s turn ends it · 8 hours from slot level 5");
  expect(lastingText({ duration: { kind: "manual" }, bySlot: [{ from: 5 }] })).toBe(lastingText({ duration: { kind: "manual" } }));
});

test("tags come from the steps and the effect, and the rest were added by a person", () => {
  const cast: SpellCast = {
    steps: [blast, hold],
    effect: { ...held, variants: [{ key: "blind", name: "Blind", rules: { conditions: [{ name: "blinded" }] } }] },
  };
  expect(castTags(cast)).toEqual({ damageTypes: ["fire"], saves: ["dexterity", "wisdom"], conditions: ["paralyzed", "blinded"], attacks: [] });
  expect(addedSpellTags({ damageTypes: ["cold", "fire"], saves: ["wisdom"], conditions: ["prone"], attack: "melee", cast }))
    .toEqual({ damageTypes: ["cold"], saves: [], conditions: ["prone"], attack: "melee" });
});

test("the rules of a feature speak of its user, and name the printed amount", () => {
  const breath: UseStep = { when: ["cast", "casterTurnStart"], targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "melee" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { printed: true } }] };
  expect(stepText(breath, { level: 0, owner: "feature" })).toBe("On the use or at the start of the user’s turn · 1 creature · Melee attack · printed amount fire");
  expect(lastingText({ duration: { kind: "nextTurn", anchor: "source", boundary: "start" } }, "feature")).toMatch(/user’s next turn/);
});

test("what a feature adds is said as its rule, with the class where that is known", () => {
  const step = (amount: Amount): UseStep => ({ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount }] });
  const text = (amount: Amount, className?: string) => stepText(step(amount), { level: 0, owner: "feature", className });
  expect(text({ printed: true, plus: [{ of: "classLevel", times: 0.5 }] }, "Fighter")).toBe("Self · Heals printed amount + half Fighter level Hit Points");
  expect(text({ plus: [{ of: "classLevel", times: 4 }] })).toBe("Self · Heals 4 × class level Hit Points");
  expect(text({ flat: { base: 5 }, plus: [{ of: "con" }, { of: "proficiency" }] })).toBe("Self · Heals 5 + Constitution modifier + Proficiency Bonus Hit Points");
  expect(text({ plus: [{ of: "wis" }], atLeast: 1 })).toBe("Self · Heals Wisdom modifier (at least 1) Hit Points");
});
