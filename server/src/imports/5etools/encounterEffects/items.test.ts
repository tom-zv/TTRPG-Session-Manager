import { expect, test } from "vitest";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { itemSources } from "../../../../tests/fixtures/5eToolsItems.js";
import { buildItemImportPlan } from "../convert/item-converter.js";
import { castSpell } from "../../../../tests/fixtures/bookSpells.js";
import { compilePacks } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { buildPack } from "./items.js";

const pack = buildPack([], castSpell);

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
  // One that gives a single mode has it without a choice.
  for (const [name, value] of [["Doss Lute", "fire"], ["Canaith Mandolin", "lightning"]]) {
    const preset = `Instrument of the Bards, ${name} — Protection from Energy`;
    expect(apply(preset)).toMatchObject({ concentration: true, changes: [{ kind: "defense", mode: "resist", value }] });
    expect(() => apply(preset, "cold")).toThrow(/variantKey/);
  }
});

test("successful saves against haunting replace fear and repeat saves with a day of immunity", () => {
  expect(apply("Pipes of Haunting")).toMatchObject({
    duration: { count: 10 }, conditions: [{ name: "frightened" }], saves: [{ dc: 15, boundary: "end" }],
  });
  expect(apply("Pipes of Haunting", "immunity")).toMatchObject({
    duration: { count: 14400 }, conditions: [], saves: [], concentration: false,
  });
});

test("only the haste of a sword gives one more action, not what follows it or its other power", () => {
  expect(["", "lethargy", "devour-soul"].map(key => apply("Blackrazor", key || undefined).extraAction ?? false)).toEqual([true, false, false]);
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
    effects: pack.effects.filter(entry => ["energy-bow", "mastery-slow", "mastery-vex"].includes(entry.key))
      .map(({ key, preset }) => ({ key, preset: { ...preset, sources: preset.sources!.filter(s => ids.has(s.candidateId)) } })) };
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

test.each(["Sap", "Slow", "Topple", "Vex"])("%s can be suggested from the base weapon and a magic version of it", mastery => {
  const [weapon, other] = { Sap: ["longsword", "spear"], Slow: ["longbow", "club"],
    Topple: ["maul", "battleaxe"], Vex: ["shortsword", "rapier"] }[mastery]!;
  const sources = apply("Weapon mastery — " + mastery).sources.map(source => source.candidateId);
  expect(sources).toContain(`2024|xphb|baseitem|${weapon}`);
  expect(sources).toContain(`2024|xphb|baseitem|${other}`);
  expect(sources).toContain(`2024|xdmg|magicvariant|%2B1%20weapon/specific/2024%7Cxphb%7Cbaseitem%7C${weapon}`);
});

test("mastery states end on their printed boundary and only Topple imposes a condition", () => {
  expect(apply("Weapon mastery — Sap")).toMatchObject({ duration: { kind: "nextTurn", anchor: "source", boundary: "start" },
    reminders: [{ text: expect.stringMatching(/next attack roll/) }] });
  expect(apply("Weapon mastery — Slow")).toMatchObject({ duration: { anchor: "source", boundary: "start" },
    reminders: [{ text: expect.stringMatching(/damage.*10 feet.*further/i) }] });
  expect(apply("Weapon mastery — Topple")).toMatchObject({ duration: { kind: "manual" }, conditions: [{ name: "prone" }] });
  expect(apply("Weapon mastery — Vex")).toMatchObject({ duration: { anchor: "source", boundary: "end" }, conditions: [] });
});

test.each([
  ["Sap", ["wand%20of%20orcus", "veteran's%20cane", "rod%20of%20lordly%20might"]],
  ["Topple", ["rod%20of%20lordly%20might"]],
  ["Vex", ["rod%20of%20lordly%20might"]],
])("%s is linked from the named items that take its weapon form", (mastery, names) => {
  const sources = apply("Weapon mastery — " + mastery).sources.map(source => source.candidateId);
  for (const name of names) expect(sources).toContain(`2024|xdmg|item|${name}`);
});

test("casts use the item's printed values and drop the spell's higher-slot clauses", () => {
  const casts = pack.effects.filter(entry => entry.key.includes("-cast-"));
  const texts = casts.flatMap(({ preset }) => [preset, ...(preset.variants ?? []).map(variant => variant.rules)]
    .flatMap(rules => rules.reminders?.map(reminder => reminder.text) ?? []));
  expect(texts.filter(text => /slot/i.test(text))).toEqual([]);
  // Wave casts Globe of Invulnerability at level 9, so the barrier's base ceiling of 5 is wrong there.
  expect(JSON.stringify(apply("Wave — Globe of Invulnerability").reminders ?? [])).not.toMatch(/level 5/);
  expect(apply("Wave — Dominate Beast").duration).toEqual(apply("Wand of Binding — Hold Person").duration);
  expect(apply("Cube of Summoning — Summon Beast", "air").reminders?.[0].text).toMatch(/level 5/);
  expect(apply("Cube of Summoning — Summon Beast").description).toMatch(/DC 17.*\+9/);
  expect(apply("Eyes of Charming — Charm Person").description).toMatch(/up to three charges/);
  for (const [level, bonus] of [["Cantrip", 5], ["Level 3", 7], ["Level 8", 10]] as const) {
    expect(apply(`Enspelled Staff (${level})`).reminders?.[0].text).toContain(`+${bonus} spell attacks`);
  }
});

test("a restriction or printed DC belongs to the one spell it names", () => {
  expect(apply("Hag Eye — Darkvision").description).toBe("Target yourself only.");
  expect(apply("Hag Eye — See Invisibility").description).toBeUndefined();
  expect(apply("Ring of Animal Influence — Speak with Animals").description).toBe("Save DC 13");
  expect(apply("Instrument of the Bards, Doss Lute — Fly").description).toBeUndefined();
  expect(apply("Orb of Dragonkind — Detect Magic").description).toBeUndefined();
  expect(apply("Orb of Dragonkind — Scrying").description).toBe("Save DC 18");
  expect(apply("Eye and Hand of Vecna — Wish").description).toBeUndefined();
});

test.each([
  ["Crystal Ball of Mind Reading", undefined, ["sourceConcentrationEnds"]],
  ["Crystal Ball of Telepathy", undefined, ["sourceConcentrationEnds"]],
  ["Crystal Ball of True Seeing", undefined, ["sourceConcentrationEnds"]],
  ["Animated Shield", undefined, ["sourceDead", "sourceIncapacitated"]],
  ["Quaal's Feather Token, Whip", undefined, ["sourceDead", "sourceIncapacitated"]],
  ["Deck of Many Things", "flames", ["sourceDead"]],
  ["Ring of Mind Shielding", "imperceptible", ["sourceDead"]],
] as const)("%s ends with what its text names", (name, variant, endings) => {
  expect(apply(name, variant).endsWhen).toEqual(endings);
});

test.each([
  ["Carpet of Flying, 5 ft. × 7 ft.", undefined, /40 feet up to 600 pounds, halved up to 1200/],
  ["Eversmoking Bottle", "closed", /fixes the cloud/],
  ["Talisman of Pure Good", undefined, /8d6 Radiant.*end of each/],
  ["Scroll of Protection (Fey)", undefined, /Fey can't enter or affect.*DC 15 Charisma/],
  ["Potion of Hill Giant Strength", undefined, /Strength 21 if higher/],
  ["Horn of Valhalla, Silver", undefined, /no requirement.*Charmed and Frightened/],
  ["Hunting Trap", "set-trap", /DC 13 Dexterity/],
  ["Manacles", undefined, /DC 20 Sleight of Hand.*DC 25 Athletics.*DC 15/],
  ["Moonblade", "blindness", /within 30 feet without Total Cover/],
] as const)("%s carries the printed rule", (name, variant, rule) => {
  expect(apply(name, variant).reminders?.[0].text).toMatch(rule);
});
