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

function outcomesFor(name: string) {
  const id = pack.effects.find(entry => entry.preset.name === name)?.preset.sources?.[0].candidateId;
  return pack.reviews.find(row => row.candidateId === id)?.outcomes;
}

test("Sending tracks only an elected block against the sender", () => {
  expect(apply("Sending")).toMatchObject({
    duration: { kind: "rounds", count: 4800 }, concentration: false, conditions: [],
    reminders: [{ text: expect.stringMatching(/block.*sender/i) }],
  });
  expect(outcomesFor("Sending")).toContainEqual({ key: "message", excluded: expect.any(String) });
});

test.each(["Augury", "Divination"])("%s counts repeat casts separately until a long rest", name => {
  const effect = apply(name);
  expect(effect).toMatchObject({ duration: { kind: "manual" }, concentration: false });
  expect(effect.reminders?.[0].text).toMatch(/count.*this spell.*25%.*reset.*long rest/i);
});

test("resisting Imprisonment grants a day's immunity without a prison", () => {
  expect(apply("Imprisonment", "chaining")).toMatchObject({
    duration: { kind: "manual" }, conditions: [{ name: "restrained" }],
  });
  expect(apply("Imprisonment", "successful-save")).toMatchObject({
    duration: { kind: "rounds", count: 14400 }, concentration: false, conditions: [],
    reminders: [{ text: expect.stringMatching(/immune.*any caster/i) }],
  });
});

test("resisting Scrying blocks that caster for a day without sustaining the sensor", () => {
  expect(apply("Scrying")).toMatchObject({ duration: { kind: "rounds", count: 100 }, concentration: true });
  expect(apply("Scrying", "successful-save")).toMatchObject({
    duration: { kind: "rounds", count: 14400 }, concentration: false, conditions: [],
    reminders: [{ text: expect.stringMatching(/this caster.*this target/i) }],
  });
});

test.each([["Entangle", "restrained"], ["Storm of Vengeance", "deafened"]])(
  "%s links the condition only to initial failures for the area lifetime", (name, condition) => {
    const area = apply(name);
    expect(area).toMatchObject({ conditions: [], duration: { kind: "rounds", count: 10 }, concentration: true });
    expect(apply(name, "initial-failure")).toMatchObject({
      duration: area.duration, concentration: true, conditions: [{ name: condition }], saves: [],
      reminders: [{ text: expect.stringMatching(name === "Entangle" ? /action check.*only that recipient/i : /stage.*turn start/i) }],
    });
  },
);

test("Dream separates the messenger trance from a failed nightmare save and waking damage", () => {
  expect(apply("Dream")).toMatchObject({
    duration: { kind: "rounds", count: 4800 }, conditions: [{ name: "incapacitated" }],
  });
  const nightmare = apply("Dream", "nightmare");
  expect(nightmare).toMatchObject({ duration: { kind: "manual" }, conditions: [], saves: [] });
  expect(nightmare.reminders?.[0].text).toMatch(/save after.*message.*fail.*rest.*psychic.*wak/i);
});

test("Color Spray has only failed-save blindness through the caster's next turn", () => {
  expect(apply("Color Spray")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "source", boundary: "end" }, conditions: [{ name: "blinded" }],
  });
  expect(outcomesFor("Color Spray")).toHaveLength(1);
});

test("Hex can transfer during death saves without restarting the slot clock", () => {
  for (const [variant, count] of [[undefined, 600], ["slot-2", 2400], ["slot-3-4", 4800], ["slot-5", 14400]] as const) {
    const hex = apply("Hex", variant);
    expect(hex).toMatchObject({ concentration: true, duration: { count } });
    expect(hex.reminders?.[0].text).toMatch(/0 HP.*death saves.*bonus action on a later turn.*concentration.*remaining time/i);
  }
});

function said(name: string, variantKey?: string) {
  return apply(name, variantKey).reminders?.map(entry => entry.text).join(" ") ?? "";
}

test.each([
  ["Animal Shapes", undefined, /first form's HP once.*revert as a Bonus Action.*that target only/i],
  ["Armor of Agathys", undefined, /5 Temporary HP per slot level.*same amount of Cold/i],
  ["Aura of Vitality", undefined, /start of each of your turns/i],
  ["Bestow Curse", "slot-5-6", /Wisdom save at the start of each turn.*Dodge/i],
  ["Blade Barrier", undefined, /once per turn.*entering.*6d10.*half/i],
  ["Command", "drop", /holding and ends its turn/i],
  ["Death Ward", undefined, /drop to 0 HP it drops to 1.*instant death/i],
  ["Elemental Weapon", "fire", /\+1 to attacks and 1d4 extra Fire.*\+3 and 3d4/i],
  ["Finger of Death", undefined, /only a Humanoid killed.*start of your next turn.*Zombie/i],
  ["Fire Shield", "warm", /within 5 feet.*melee attack roll takes 2d8 Fire/i],
  ["Flaming Sphere", undefined, /stops the sphere for the turn, even on a success.*ending a turn within 5 feet.*half/i],
  ["Heroism", undefined, /start of its turns/i],
  ["Polymorph", undefined, /gone.*remove what is left when the spell ends/i],
  ["Magic Circle", "reversed", /can't willingly leave.*Disadvantage attacking those outside/i],
  ["Shapechange", undefined, /first form's HP, granted once.*remove what is left/i],
  ["Spirit Guardians", undefined, /halved Speed.*once per turn.*Wisdom save: 3d8/i],
  ["Symbol", "activated", /once per turn.*10d10 Necrotic, half on success/i],
  ["Vitriolic Sphere", undefined, /only after a failed save: 5d4/i],
  ["Wall of Ice", undefined, /30 HP per 10-foot section.*frigid air.*5d6 Cold/i],
  ["True Polymorph", "sustained", /^Until dispelled\. A creature made from an object is no longer controlled/i],
  ["True Polymorph", "creature-into-object", /first hour it also ends if the target dies or is destroyed/i],
  ["Tsunami", undefined, /at the end of that turn of yours it loses 50 feet/i],
  ["Witch Bolt", undefined, /even after a miss.*leaves range or has Total Cover/i],
])("%s reminds the table of the printed rule", (name, variant, expected) => {
  expect(said(name, variant)).toMatch(expected);
});

test.each([["Animal Shapes", 14400], ["Antipathy/Sympathy", 144000], ["Awaken", 432000], ["Contingency", 144000],
  ["Forbiddance", 14400], ["Geas", 432000]])(
  "%s runs for its printed span", (name, count) => {
    expect(apply(name).duration).toMatchObject({ kind: "rounds", count });
  },
);

test("a burning web cube has no turn-start timer and leaves with the spell", () => {
  const burning = apply("Web", "burning");
  expect(burning).toMatchObject({
    duration: { kind: "manual" }, concentration: false, endsWhen: ["sourceConcentrationEnds"], conditions: [],
  });
  expect(burning.reminders?.[0].text).toMatch(/caught fire.*burns away 1 round later.*starting its turn.*2d4 Fire/i);
});

test("unspent temporary HP from Heroism stay at the end while Polymorph's vanish", () => {
  expect(said("Heroism")).not.toMatch(/remove|expiry|vanish/i);
  expect(said("Polymorph")).toMatch(/remove what is left/i);
});
