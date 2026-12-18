import { expect, test } from "vitest";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { itemSources } from "../../../../tests/fixtures/5eToolsItems.js";
import { buildItemImportPlan } from "../convert/item-converter.js";
import { compilePacks } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { buildPack } from "./items.js";

const pack = buildPack([]);

function apply(name: string, variantKey?: string) {
  const preset = pack.effects.find(entry => entry.preset.name === name)?.preset;
  const result = resolveEffectSnapshot(preset, { variantKey, context: { sourceDC: 21 } });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

test("consumables keep encounter clocks without equipped effects or the spell's concentration and aftermath", () => {
  const potion = { name: "Potion of Speed", source: "XDMG", rarity: "very rare", type: "P|XDMG",
    miscTags: ["CNS"], attachedSpells: ["haste|xphb"], entries: ["Drink."] };
  const plan = buildItemImportPlan(itemSources({ items: [potion] }));
  const imported = plan.records.find(record => record.importKey === "named:potion of speed|xdmg");
  expect(imported).toBeDefined();
  expect(imported?.details.effects).toBeUndefined();
  const speed = apply(potion.name);
  expect(speed).toMatchObject({ concentration: false, duration: { count: 10 }, conditions: [] });
  expect(speed.reminders?.[0].text).toMatch(/without lethargy/i);
  expect(apply("Potion of Heroism")).toMatchObject({ concentration: false, duration: { count: 600 } });
  expect(pack.effects.some(entry => entry.preset.name === "Potion of Healing")).toBe(false);
});

test("the cube's alternate summons are concentration-free while a crystal ball maintains only Scrying", () => {
  for (const mode of [undefined, "air"]) {
    expect(apply("Cube of Summoning — Summon Beast", mode)).toMatchObject({
      duration: { count: 600 }, concentration: false,
    });
  }
  expect(apply("Crystal Ball of Mind Reading — Scrying")).toMatchObject({
    duration: { count: 100 }, concentration: true,
  });
  expect(apply("Crystal Ball of Mind Reading")).toMatchObject({
    duration: { count: 10 }, concentration: false,
  });
  expect(apply("Crystal Ball of Mind Reading — Scrying", "successful-save")).toMatchObject({
    duration: { count: 14400 }, concentration: false,
  });
});

test("item casting overrides the user's DC and restricts which spell choices can be applied", () => {
  expect(apply("Wand of Binding — Hold Person")).toMatchObject({
    concentration: true, saves: [{ ability: "wis", dc: 17, onSuccess: "endRecipient" }],
  });
  expect(apply("Wand of Fear — Command", "grovel").duration).toMatchObject({ anchor: "target", boundary: "end" });
  expect(() => apply("Wand of Fear — Command", "approach")).toThrow(/variantKey/);
  expect(() => apply("Instrument of the Bards, Doss Lute — Protection from Energy", "cold")).toThrow(/variantKey/);
});

test("successful saves against haunting replace fear and repeat saves with a day of immunity", () => {
  expect(apply("Pipes of Haunting")).toMatchObject({
    duration: { count: 10 }, conditions: [{ name: "frightened" }], saves: [{ dc: 15, boundary: "end" }],
  });
  expect(apply("Pipes of Haunting", "immunity")).toMatchObject({
    duration: { count: 14400 }, conditions: [], saves: [], concentration: false,
  });
});

test("poison dependencies, counted successes and delayed petrification use distinct release rules", () => {
  expect(apply("Carrion Crawler Mucus")).toMatchObject({
    conditions: [{ name: "poisoned" }, { name: "paralyzed", dependsOn: "poisoned" }],
    saves: [{ dc: 13, ability: "con", boundary: "end", onSuccess: "endRecipient" }],
  });
  expect(apply("Burnt Othur Fumes").saves).toMatchObject([{ boundary: "start", onSuccess: "manual" }]);
  expect(apply("Wand of Wonder", "turning-to-stone")).toMatchObject({
    conditions: [{ name: "restrained" }], saves: [{ dc: 15, onFailure: "manual" }],
  });
  expect(apply("Wand of Wonder", "stone")).toMatchObject({
    conditions: [{ name: "petrified" }], saves: [], duration: { kind: "manual" },
  });
});

test("an inherited bow binds each specific and separates the failed target's restraint from the ladder", () => {
  const data = {
    baseitem: ["Longbow", "Shortbow"].map(name => ({ name, source: "XPHB", type: "R|XPHB" })),
    magicvariant: [{ name: "Energy Bow", requires: [{ type: "R|XPHB" }],
      inherits: { source: "XDMG", namePrefix: "Energy ",
        entries: ["Arrow of Restraint", "Arrow of Transport", "Energy Ladder"].map(name => ({ name })) } }],
  };
  const inventory = { ...enumerateInventory([{ path: "fixture", data }]), ref: "fixture", inputDigest: pack.inputDigest };
  const ids = new Set(inventory.candidates.map(row => row.id));
  const selected = { ...pack, reviews: pack.reviews.filter(row => ids.has(row.candidateId)),
    effects: pack.effects.filter(entry => entry.preset.name === "Energy Bow") };
  const result = compilePacks(inventory, [selected], "items");
  expect(result.report.errors).toEqual([]);
  const bow = inventory.candidates.find(row => row.name === "Energy Longbow");
  expect(bow?.origin).toBe("specific");
  expect(apply("Energy Bow")).toMatchObject({ conditions: [{ name: "restrained" }], saves: [] });
  const ladder = apply("Energy Bow", "energy-ladder");
  expect(ladder).toMatchObject({ conditions: [], saves: [], duration: { count: 10 }, reference: "Energy Ladder" });
  expect(ladder.sources).toContainEqual({ candidateId: bow?.id });
  expect(apply("Sword of Wounding")).toMatchObject({ duration: { count: 600 }, saves: [{ dc: 15 }] });
});

test("the orb concentrates on its own Suggestion independently of control and Call Dragons", () => {
  const orb = "Orb of Dragonkind";
  const cast = apply(orb, "suggestion");
  expect(cast.sources).toContainEqual({ candidateId: "2024|xdmg|item|orb%20of%20dragonkind" });
  const call = pack.reviews.find(row => row.candidateId === "2024|xdmg|item|orb%20of%20dragonkind/entries/call%20dragons");
  expect(call?.outcomes).toMatchObject([{ variantKey: "call-dragons" }]);
  expect(cast).toMatchObject({
    concentration: true, duration: { count: 4800 }, conditions: [{ name: "charmed" }],
  });
  expect(cast.reminders?.[0].text).toMatch(/orb casts.*DC 18.*completion.*harm/i);
  expect(apply(orb)).toMatchObject({
    concentration: false, duration: { kind: "manual" }, conditions: [{ name: "charmed" }],
    reminders: [{ text: expect.stringMatching(/DC 15 Charisma.*attunement ends/i) }],
  });
  expect(apply(orb, "call-dragons")).toMatchObject({
    concentration: false, duration: { kind: "manual" }, conditions: [], reference: "Call Dragons",
  });
  expect(apply("Crystal Ball of Telepathy")).toMatchObject({
    concentration: false, duration: { count: 4800 }, reference: "Suggestion",
    reminders: [{ text: expect.stringMatching(/DC 17.*end of Scrying/i) }],
  });
});

test.each([
  ["Broom of Flying", /land.*dismount/i],
  ["Immovable Rod", /press.*more than 8,000 pounds.*DC 30.*Athletics.*10 feet.*remains fixed/i],
] as const)("%s stays active until manually released", (name, exits) => {
  const active = apply(name);
  expect(active.sources).toEqual([{ candidateId: "2024|xdmg|item|" + encodeURIComponent(name.toLowerCase()) }]);
  expect(active.duration).toEqual({ kind: "manual" });
  expect(active.reminders?.[0].text).toMatch(exits);
});
