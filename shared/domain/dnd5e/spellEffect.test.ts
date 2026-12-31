import { expect, test } from "vitest";
import { spellEffectPreset } from "./spellEffect.js";

const hour = { kind: "minutes", count: 60, anchor: "source", boundary: "start" } as const;
const day = { ...hour, count: 1440 } as const;
const spell = {
  name: "Mire", level: 2, concentration: true,
  cast: {
    steps: [],
    effect: {
      duration: hour,
      conditions: [{ name: "restrained" as const }],
      variants: [{ key: "deep", name: "Deep", rules: { conditions: [] } }],
      bySlot: [{ from: 4, duration: day }, { from: 6, duration: day, concentration: false as const }],
    },
  },
};

test("the effect takes the spell's concentration and what the slot changes", () => {
  expect(spellEffectPreset(spell)).toMatchObject({ name: "Mire", duration: hour, concentration: true, variants: [{ key: "deep" }] });
  expect(spellEffectPreset(spell, { castLevel: 5 })).toMatchObject({ duration: day, concentration: true });
  expect(spellEffectPreset(spell, { castLevel: 9 })).toMatchObject({ duration: day, concentration: false });
});

test("a variant replaces the fields it names and keeps the slot's", () => {
  const deep = spellEffectPreset(spell, { castLevel: 4, variant: "deep" });
  expect(deep).toMatchObject({ name: "Mire: Deep", duration: day, conditions: [] });
  expect(deep).not.toHaveProperty("variants");
  // A part that is called like the whole is named once.
  expect(spellEffectPreset({ ...spell, name: "Deep" }, { variant: "deep" })?.name).toBe("Deep");
});

test("a spell without an effect, or without that variant, leaves nothing", () => {
  expect(spellEffectPreset({ ...spell, cast: { steps: [] } })).toBeUndefined();
  expect(spellEffectPreset(spell, { variant: "shallow" })).toBeUndefined();
});

test("an effect says how it ends in words, as nothing else does without a cast behind it", () => {
  const { effect } = spell.cast;
  expect(spellEffectPreset({ ...spell, cast: { steps: [], effect: { ...effect, endsWithoutTempHp: true, afterwards: "It falls." } } }))
    .toMatchObject({ reminders: [{ context: "active", text: "Ends when its Temporary HP are gone. At the end: It falls." }] });
  expect(spellEffectPreset(spell)).not.toHaveProperty("reminders");
});
