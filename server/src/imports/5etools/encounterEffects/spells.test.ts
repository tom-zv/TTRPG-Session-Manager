import { expect, test } from "vitest";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { compilePacks } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { buildPack } from "./spells.js";

const pack = buildPack([]);
function apply(name: string, variantKey?: string, sourceDC?: number) {
  const preset = pack.effects.find(entry => entry.preset.name === name)?.preset;
  const result = resolveEffectSnapshot(preset, { variantKey, context: { sourceDC } });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

test("Bless uses a ten-round concentration clock and Hold Person releases each successful saver separately", () => {
  expect(apply("Bless")).toMatchObject({
    duration: { kind: "rounds", anchor: "source", boundary: "start", count: 10 },
    concentration: true, saves: [], conditions: [],
  });
  expect(apply("Hold Person", undefined, 16)).toMatchObject({
    concentration: true, conditions: [{ name: "paralyzed" }],
    saves: [{ ability: "wis", dc: 16, anchor: "target", boundary: "end", onSuccess: "endRecipient" }],
    implications: [{ parent: "paralyzed", child: "incapacitated" }],
  });
  expect(apply("Hold Person").saves[0].dc).toBeNull();
});

test("a chosen impairment excludes its alternative and a cure never imposes the condition it clears", () => {
  expect(apply("Blindness/Deafness", "blinded").conditions).toEqual([{ name: "blinded" }]);
  expect(apply("Blindness/Deafness", "deafened").conditions).toEqual([{ name: "deafened" }]);
  expect(apply("Protection from Poison").conditions).toEqual([]);
  const data = { spell: [{ name: "Lesser Restoration", source: "XPHB", conditionInflict: ["poisoned"] }] };
  const inventory = { ...enumerateInventory([{ path: "fixture", data }]), ref: "fixture", inputDigest: pack.inputDigest };
  const reviewed = buildPack(inventory.candidates);
  const id = inventory.candidates[0].id;
  const result = compilePacks(inventory, [{ ...reviewed,
    reviews: reviewed.reviews.filter(row => row.candidateId === id),
    effects: reviewed.effects.filter(entry => entry.preset.sources?.some(source => source.candidateId === id)),
  }], "spells");
  expect(result.report.errors).toEqual([]);
  expect(result.entries).toEqual([]);
});

test("delayed effects use the affected turn and Haste never incapacitates during the boost", () => {
  expect(apply("Melf's Acid Arrow")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" }, reminders: [{ context: "end" }],
  });
  expect(apply("Shield").duration).toEqual({ kind: "nextTurn", anchor: "source", boundary: "start" });
  expect(apply("Haste").conditions).toEqual([]);
  expect(apply("Haste", "lethargy")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" },
    concentration: false, conditions: [{ name: "incapacitated" }],
  });
});

test("long slots change timing and concentration while indefinite curses require manual removal", () => {
  expect(apply("Bestow Curse", "slot-5-6")).toMatchObject({
    duration: { kind: "rounds", count: 4800 }, concentration: false,
  });
  expect(apply("Bestow Curse", "slot-9")).toMatchObject({
    duration: { kind: "manual" }, concentration: false, reminders: [{ text: expect.any(String) }],
  });
  expect(apply("Searing Smite").saves).toMatchObject([{ boundary: "start", ability: "con" }]);
  expect(apply("Sleep").saves).toMatchObject([{ onFailure: "manual" }]);
  expect(apply("Sleep", "second-failure")).toMatchObject({ conditions: [{ name: "unconscious" }], saves: [] });
});

test("Magic Jar distinguishes the active host from a trapped soul and a resisted attempt", () => {
  expect(apply("Magic Jar").conditions).toEqual([]);
  expect(apply("Magic Jar", "trapped-soul").conditions).toEqual([{ name: "incapacitated" }]);
  expect(apply("Magic Jar", "resisted-possession")).toMatchObject({
    conditions: [], duration: { kind: "rounds", count: 14400 },
  });
});
