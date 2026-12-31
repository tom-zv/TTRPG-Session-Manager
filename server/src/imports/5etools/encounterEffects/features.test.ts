import { expect, test } from "vitest";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { castSpell } from "../../../../tests/fixtures/bookSpells.js";
import { compilePacks } from "./compile.js";
import { buildPack } from "./features.js";
import { enumerateInventory } from "./inventory.js";

const pack = buildPack([], castSpell);
function apply(name: string, variantKey?: string, sourceDC?: number) {
  const preset = pack.effects.find(entry => entry.preset.name === name)?.preset;
  const result = resolveEffectSnapshot(preset, { variantKey, context: { sourceDC } });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

test("Rage needs renewal next turn until Persistent Rage changes both clock and early exit", () => {
  const rage = apply("Rage");
  expect(rage.duration).toEqual({ kind: "nextTurn", anchor: "source", boundary: "end" });
  expect(rage.reminders?.[0].text).toMatch(/incapacitation/i);
  const persistent = apply("Rage", "persistent-rage");
  expect(persistent.duration).toMatchObject({ kind: "rounds", count: 100 });
  expect(persistent.reminders?.[0].text).toMatch(/unconscious/i);
});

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

test("Stunning Strike success replaces stun with the slower target and one advantaged attack", () => {
  expect(apply("Stunning Strike").conditions).toEqual([{ name: "stunned" }]);
  expect(apply("Stunning Strike", "successful-save")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "source", boundary: "start" },
    conditions: [], implications: [], reminders: [{ text: expect.stringMatching(/speed.*next attack/i) }],
  });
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
  for (const name of ["Rend Mind", "Intimidating Presence", "Cunning Strike Poison"]) {
    expect(apply(name, undefined, 17).saves[0].dc).toBeNull();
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
  expect(apply("Avenging Angel")).toMatchObject({ conditions: [], duration: { count: 100 } });
  expect(apply("Frightful Aura")).toMatchObject({ conditions: [{ name: "frightened" }], duration: { count: 10 } });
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

test("only spending Focus doubles jumps, with optional carry at heightened Focus", () => {
  const step = apply("Step of the Wind");
  expect(step.duration.kind).toBe("manual");
  expect(step.reminders?.[0].text).toMatch(/1 Focus Point.*double.*jump.*end of your turn/i);
  expect(step.reminders?.[0].text).not.toMatch(/carry/i);
  expect(pack.reviews.find(row => row.candidateId.endsWith("|2|step%20of%20the%20wind"))?.outcomes)
    .toContainEqual(expect.objectContaining({ excluded: expect.stringMatching(/Dash without Focus/i) }));
  const heightened = apply("Heightened Step of the Wind");
  expect(heightened.duration.kind).toBe("manual");
  expect(heightened.reminders?.[0].text).toMatch(/Focus.*double.*jump.*may carry.*end of your turn/i);
});

test("Speedy's terrain waiver lasts through the turn of the Dash", () => {
  const dash = apply("Dash over Difficult Terrain");
  expect(dash.sources).toContainEqual({ candidateId: "2024|xphb|feat|speedy/entries/dash%20over%20difficult%20terrain" });
  expect(dash.duration.kind).toBe("manual");
  expect(dash.reminders?.[0].text).toMatch(/Dash on your turn.*no extra movement.*end of your turn/i);
});

test("Mage Hand upgrades keep invisibility optional on the hand and separate range from control", () => {
  const feat = apply("Minor Telekinesis");
  const rogue = apply("Mage Hand Legerdemain");
  for (const hand of [feat, rogue]) {
    expect(hand).toMatchObject({ duration: { count: 10 }, conditions: [], concentration: false });
    expect(hand.reminders?.[0].text).toMatch(/may make the hand invisible/i);
  }
  expect(feat.sources).toContainEqual({ candidateId: "2024|xphb|feat|telekinetic/entries/minor%20telekinesis" });
  expect(feat.reminders?.[0].text).toMatch(/range.*distance.*30 feet/i);
  expect(rogue.reminders?.[0].text).toMatch(/control.*bonus action/i);
  expect(rogue.reminders?.[0].text).not.toMatch(/30 feet/i);
});

test("Frenzy cannot trigger again on another creature's turn", () => {
  expect(apply("Frenzy").reminders?.[0].text).toMatch(/Reckless Attack.*first Strength-based hit on your own turn/i);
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
    ["Rage", undefined, incapacity], ["Starry Form", "dragon", incapacity],
    ["Elemental Attunement", "elemental-epitome", incapacity], ["Draconic Flight", undefined, incapacity],
    ["Turn Undead", "sear-undead", fall], ["War God's Blessing", "spiritual-weapon", fall],
    ["Wild Shape", "circle-forms", fall], ["Primal Companion", undefined, ["sourceDead"]],
    ["Pact of the Blade", undefined, ["sourceDead"]],
  ];
  for (const [name, variant, endings] of rows) expect(apply(name, variant).endsWhen).toEqual(endings);
  // Persistent Rage ends on unconsciousness, not on every incapacitation.
  expect(apply("Rage", "persistent-rage").endsWhen).toEqual([]);
});

test("benefits tied to a concentrated spell end with it, and only there", () => {
  expect(apply("Hunter's Mark Enhancements").endsWhen).toEqual(["sourceConcentrationEnds"]);
  expect(apply("Extended Spell", "concentration").endsWhen).toEqual(["sourceConcentrationEnds"]);
  expect(apply("Extended Spell").endsWhen).toBeUndefined();
});

test("reminders carry the printed amounts and limits", () => {
  const rows: [string, string | undefined, RegExp][] = [
    ["Divine Fury", undefined, /1d6 plus half Barbarian level.*Necrotic or Radiant/],
    ["Overchannel", undefined, /Maximum damage.*turn cast.*ignoring Resistance and Immunity/],
    ["Wild Shape", undefined, /No spellcasting/], ["Wild Shape", "circle-forms", /higher of the Beast's AC and 13 \+ Wisdom/],
    ["Holy Nimbus", undefined, /save a Fiend or Undead forces/],
    ["Trance of Order", undefined, /Attack rolls against you cannot benefit.*9 or lower as 10/],
    ["Arcane Ward", undefined, /after your resistances.*twice the slot level/],
  ];
  for (const [name, variant, text] of rows) expect(apply(name, variant).reminders?.[0].text).toMatch(text);
});

test("choices the text adds get their own tracking without granting a condition", () => {
  for (const name of ["Stealth Attack", "Sculpt Spells", "Improved Illusions", "Investment of the Chain Master"]) {
    expect(apply(name).conditions).toEqual([]);
  }
  expect(apply("Tactical Master").duration).toEqual({ kind: "nextTurn", anchor: "source", boundary: "start" });
  expect(apply("Tactical Master", "slow").reminders?.[0].text).toMatch(/10 feet/);
  expect(apply("Wild Magic Surge", "53-56-extra-action").reminders?.[0].text).toMatch(/extra action on this turn/);
  expect(apply("Bolstering Treats", "consumed-treat").duration.kind).toBe("manual");
});
