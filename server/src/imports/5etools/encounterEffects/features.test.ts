import { expect, test } from "vitest";
import { castSpell } from "../../../../tests/fixtures/bookSpells.js";
import { apply, pack } from "../../../../tests/fixtures/featurePresets.js";
import { compilePacks } from "./compile.js";
import { buildPack } from "./features.js";
import { enumerateInventory } from "./inventory.js";

// Of the classes without a test file of their own in `featureDecisions/`, and of the feats, species and other options.

test("the Valor option shares the Bard's hour and die while rolled resource pools stay manual", () => {
  for (const variant of [undefined, "combat-inspiration"]) {
    const inspiration = apply("Bardic Inspiration", variant);
    expect(inspiration.duration).toMatchObject({ count: 600 });
    expect(inspiration.reminders?.[0].text).toMatch(/d6.*d12/);
  }
  expect(apply("Bastion of Law")).toMatchObject({
    duration: { kind: "manual" }, reminders: [{ text: expect.stringMatching(/d8.*points/i) }],
  });
  expect(apply("Psychic Whispers").reminders?.[0].text).toMatch(/die in hours/i);
});

test("repeat saves use verified spell DCs only and release one recipient", () => {
  for (const name of ["Beguiling Magic", "Beguiling Twist"]) {
    expect(apply(name).conditions).toEqual([{ name: "charmed" }]);
    expect(apply(name).saves[0].dc).toBeNull();
    expect(apply(name, "frightened", 17)).toMatchObject({
      conditions: [{ name: "frightened" }],
      saves: [{ ability: "wis", dc: 17, anchor: "target", boundary: "end", onSuccess: "endRecipient" }],
    });
  }
});

test("the subclass summon choice shortens the spell and removes concentration together", () => {
  for (const name of ["Fey Reinforcements", "Dragon Companion", "Create Thrall"]) {
    expect(apply(name)).toMatchObject({ duration: { count: 600 }, concentration: true });
    expect(apply(name, "without-concentration")).toMatchObject({ duration: { count: 10 }, concentration: false });
  }
  for (const variant of [undefined, "spiritual-weapon"]) {
    expect(apply("War God's Blessing", variant)).toMatchObject({ duration: { count: 10 }, concentration: false });
  }
});

test("areas and transformations do not impose recipient conditions or inherit their clocks", () => {
  expect(apply("Wild Magic Surge", "81-84-light")).toMatchObject({ conditions: [], duration: { count: 10 } });
  expect(apply("Wild Magic Surge", "81-84-blindness")).toMatchObject({
    conditions: [{ name: "blinded" }], duration: { kind: "nextTurn", anchor: "target", boundary: "end" },
  });
  expect(apply("Celestial Revelation", "necrotic-shroud").conditions).toEqual([]);
  expect(apply("Necrotic Shroud Fear")).toMatchObject({
    conditions: [{ name: "frightened" }], duration: { anchor: "source", boundary: "end" },
  });
});

test("the compiler requires the nested shroud review and leaves class identity without a preset", () => {
  const data = {
    class: [{ name: "Barbarian", source: "XPHB" }],
    race: [{ name: "Aasimar", source: "XPHB", entries: [{ name: "Celestial Revelation",
      entries: ["Heavenly Wings", "Inner Radiance", "Necrotic Shroud"].map(name => ({ name, entries: [] })) }] }],
  };
  const inventory = { ...enumerateInventory([{ path: "fixture", data }]), ref: "fixture", inputDigest: pack.inputDigest };
  const ids = new Set(inventory.candidates.map(c => c.id));
  const reviewed = buildPack(inventory.candidates, castSpell);
  const scoped = { ...reviewed, reviews: reviewed.reviews.filter(row => ids.has(row.candidateId)),
    effects: reviewed.effects.filter(entry => entry.preset.sources?.some(source => ids.has(source.candidateId))) };
  const compiled = compilePacks(inventory, [scoped], "features");
  expect(compiled.report.errors).toEqual([]);
  expect(compiled.report.families[0].exclusions.map(row => row.candidateId)).toEqual(["2024|xphb|class|barbarian"]);
  const nested = inventory.candidates.find(c => c.name === "Necrotic Shroud")!.id;
  expect(compiled.keys.get(nested)?.importKey).toBe("species:aasimar|xphb");
  const missing = { ...scoped, reviews: scoped.reviews.filter(row => row.candidateId !== nested) };
  expect(compilePacks(inventory, [missing], "features").report.errors).toContain("Unclassified candidate: " + nested);
});

test("Frost ancestry receives its nested slow while Hill ancestry only gets the knockdown choice", () => {
  const slow = apply("Frost's Chill");
  expect(slow.sources.some(link => link.candidateId.includes("/version/") && link.candidateId.endsWith("/entries/frost's%20chill"))).toBe(true);
  expect(slow.sources.some(link => link.candidateId.includes("hill%20giant"))).toBe(false);
  expect(apply("Hill's Tumble").conditions).toEqual([{ name: "prone" }]);
});

test("surge spells keep their individual durations without taking concentration", () => {
  expect(apply("Wild Magic Surge", "57-60-confusion", 16)).toMatchObject({
    concentration: false, duration: { count: 10 }, saves: [{ ability: "wis", dc: 16 }],
  });
  expect(apply("Wild Magic Surge", "57-60-fly")).toMatchObject({ concentration: false, duration: { count: 100 } });
  expect(apply("Wild Magic Surge", "57-60-fog-cloud")).toMatchObject({ concentration: false, duration: { count: 600 } });
  expect(apply("Wild Magic Surge", "57-60-grease").conditions).toEqual([]);
  expect(apply("Wild Magic Surge", "57-60-grease-knockdown")).toMatchObject({
    conditions: [{ name: "prone" }], duration: { kind: "manual" },
  });
});

test("Speedy's terrain waiver lasts through the turn of the Dash", () => {
  const dash = apply("Dash over Difficult Terrain");
  expect(dash.sources).toContainEqual({ candidateId: "2024|xphb|feat|speedy/entries/dash%20over%20difficult%20terrain" });
  expect(dash.duration.kind).toBe("manual");
  expect(dash.reminders?.[0].text).toMatch(/Dash on your turn.*no extra movement.*end of your turn/i);
});

test("Minor Telekinesis keeps invisibility optional on the hand and names its range", () => {
  const hand = apply("Minor Telekinesis");
  expect(hand).toMatchObject({ duration: { count: 10 }, conditions: [], concentration: false });
  expect(hand.reminders?.[0].text).toMatch(/may make the hand invisible/i);
  expect(hand.sources).toContainEqual({ candidateId: "2024|xphb|feat|telekinetic/entries/minor%20telekinesis" });
  expect(hand.reminders?.[0].text).toMatch(/range.*distance.*30 feet/i);
});

test("Eldritch Hex can transfer during death saves without restarting the slot clock", () => {
  for (const [variant, count] of [[undefined, 600], ["level-2", 2400], ["level-3-or-4", 4800], ["level-5-or-higher", 14400]] as const) {
    const hex = apply("Eldritch Hex", variant);
    expect(hex).toMatchObject({ concentration: true, duration: { count } });
    expect(hex.reminders?.[0].text).toMatch(/0 HP.*death saves.*bonus action on a later turn.*concentration.*remaining time/i);
  }
});

test("a feature the text ends with its user's incapacity or death releases every mode that way", () => {
  const incapacity = ["sourceIncapacitated"];
  const fall = ["sourceDead", "sourceIncapacitated"];
  const rows: [string, string | undefined, string[]][] = [
    ["Draconic Flight", undefined, incapacity],
    ["Turn Undead", "sear-undead", fall], ["War God's Blessing", "spiritual-weapon", fall],
    ["Primal Companion", undefined, ["sourceDead"]],
    ["Pact of the Blade", undefined, ["sourceDead"]],
  ];
  for (const [name, variant, endings] of rows) expect(apply(name, variant).endsWhen).toEqual(endings);
});

test("benefits tied to a concentrated spell end with it, and only there", () => {
  expect(apply("Hunter's Mark Enhancements").endsWhen).toEqual(["sourceConcentrationEnds"]);
  expect(apply("Extended Spell", "concentration").endsWhen).toEqual(["sourceConcentrationEnds"]);
  expect(apply("Extended Spell").endsWhen).toBeUndefined();
});

test("reminders carry the printed amounts and limits", () => {
  const rows: [string, string | undefined, RegExp][] = [
    ["Trance of Order", undefined, /Attack rolls against you cannot benefit.*9 or lower as 10/],
  ];
  for (const [name, variant, text] of rows) expect(apply(name, variant).reminders?.[0].text).toMatch(text);
});

test("choices the text adds get their own tracking without granting a condition", () => {
  expect(apply("Investment of the Chain Master").conditions).toEqual([]);
  expect(apply("Wild Magic Surge", "53-56-extra-action").reminders?.[0].text).toMatch(/extra action on this turn/);
  expect(apply("Bolstering Treats", "consumed-treat").duration.kind).toBe("manual");
});
