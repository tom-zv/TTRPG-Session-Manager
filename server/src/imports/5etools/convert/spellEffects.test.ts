import { expect, test } from "vitest";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { statChangeTexts } from "shared/domain/dnd5e/statChange.js";
import { OTHER_SPELL_RULES } from "./otherSpellRules.js";
import { SPELL_RULES } from "./spellRules.js";
import { castSpell } from "../../../../tests/fixtures/bookSpells.js";

function apply(name: string, variantKey?: string, { sourceDC, castLevel }: { sourceDC?: number; castLevel?: number } = {}) {
  const result = resolveEffectSnapshot(castSpell(name, castLevel), { variantKey, context: { sourceDC } });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

test("Bless uses a ten-round concentration clock and Hold Person releases each successful saver separately", () => {
  expect(apply("Bless")).toMatchObject({
    duration: { kind: "rounds", anchor: "source", boundary: "start", count: 10 },
    concentration: true, saves: [], conditions: [],
  });
  expect(apply("Hold Person", undefined, { sourceDC: 16 })).toMatchObject({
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
  expect(castSpell("Lesser Restoration")).toBeUndefined();
});

test("delayed effects use the affected turn and Haste never incapacitates during the boost", () => {
  expect(apply("Melf's Acid Arrow")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" }, reminders: [{ context: "end" }],
  });
  expect(apply("Shield").duration).toEqual({ kind: "nextTurn", anchor: "source", boundary: "start" });
  expect(apply("Haste")).toMatchObject({ conditions: [], extraAction: true });
  expect(apply("Haste", "lethargy")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "target", boundary: "end" },
    concentration: false, conditions: [{ name: "incapacitated" }], extraAction: false,
  });
});

test("long slots change timing and concentration while indefinite curses require manual removal", () => {
  expect(apply("Bestow Curse", undefined, { castLevel: 6 })).toMatchObject({
    duration: { kind: "rounds", count: 4800 }, concentration: false,
  });
  expect(apply("Bestow Curse", undefined, { castLevel: 9 })).toMatchObject({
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

test("Sending tracks only an elected block against the sender", () => {
  expect(apply("Sending")).toMatchObject({
    duration: { kind: "rounds", count: 4800 }, concentration: false, conditions: [],
    reminders: [{ text: expect.stringMatching(/block.*sender/i) }],
  });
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
  "%s links the condition only to initial failures, until the caster's concentration ends", (name, condition) => {
    const area = apply(name);
    expect(area).toMatchObject({ conditions: [], duration: { kind: "rounds", count: 10 }, concentration: true });
    expect(apply(name, "initial-failure")).toMatchObject({
      duration: { kind: "manual" }, concentration: false, endsWhen: ["sourceConcentrationEnds"], conditions: [{ name: condition }], saves: [],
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
  expect(nightmare.reminders?.[0].text).toMatch(/rest.*psychic.*wak/i);
});

test("Color Spray has only failed-save blindness through the caster's next turn", () => {
  expect(apply("Color Spray")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "source", boundary: "end" }, conditions: [{ name: "blinded" }],
  });
});

test("Hex can transfer during death saves without restarting the slot clock", () => {
  for (const [castLevel, count] of [[undefined, 600], [2, 2400], [4, 4800], [5, 14400]] as const) {
    const hex = apply("Hex", undefined, { castLevel });
    expect(hex).toMatchObject({ concentration: true, duration: { count } });
    expect(hex.reminders?.[0].text).toMatch(/0 HP.*death saves.*bonus action on a later turn.*concentration.*remaining time/i);
  }
});

function said(name: string, variantKey?: string) {
  return apply(name, variantKey).reminders?.map(entry => entry.text).join(" ") ?? "";
}

test.each([
  ["Animal Shapes", undefined, /granted once.*revert as a Bonus Action.*that target only/i],
  ["Armor of Agathys", undefined, /melee attack roll/i],
  ["Aura of Vitality", undefined, /start of each of your turns/i],
  ["Bestow Curse", "compelled-dodge", /failed save.*Dodge/i],
  ["Blade Barrier", undefined, /Three-Quarters Cover.*once per turn/i],
  ["Command", "drop", /holding and ends its turn/i],
  ["Death Ward", undefined, /drop to 0 HP it drops to 1.*instant death/i],
  ["Finger of Death", undefined, /only a Humanoid killed.*start of your next turn.*Zombie/i],
  ["Fire Shield", "warm", /within 5 feet.*melee attack roll takes Fire/i],
  ["Flaming Sphere", undefined, /stops the sphere for the turn, even on a success.*ending a turn within 5 feet/i],
  ["Magic Circle", "reversed", /can't willingly leave.*Disadvantage attacking those outside/i],
  ["Shapechange", undefined, /granted once/i],
  ["Spirit Guardians", undefined, /halved Speed.*once per turn/i],
  ["Symbol", "activated", /once per turn.*10d10 Necrotic, half on success/i],
  ["Wall of Ice", undefined, /30 HP per 10-foot section.*frigid air/i],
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
  expect(burning.reminders?.[0].text).toMatch(/caught fire.*burns away 1 round later.*starting its turn.*the Fire damage/i);
});

test("unspent temporary HP from Heroism stay at the end while Polymorph's vanish", () => {
  expect(said("Heroism")).not.toMatch(/remove|expiry|vanish/i);
  const ending = (name: string) => { const { endsWithoutTempHp, losesTempHp } = SPELL_RULES[name].effect!; return [endsWithoutTempHp, losesTempHp]; };
  expect(["Heroism", "Polymorph", "Shapechange", "Armor of Agathys"].map(ending)).toEqual([[undefined, undefined], [true, true], [undefined, true], [true, undefined]]);
});

test("a slot decides what a spell adds, and the result holds plain numbers and dice", () => {
  const rows = (name: string, castLevel: number, variant?: string) => statChangeTexts(apply(name, variant, { castLevel }).changes);
  expect([2, 4, 7].map(slot => rows("Magic Weapon", slot)[0])).toEqual(["Attack and damage +1 with this weapon", "Attack and damage +2 with this weapon", "Attack and damage +3 with this weapon"]);
  expect(rows("Elemental Weapon", 5, "fire")).toEqual(["Attack +2 with this weapon", "Damage +2d4 Fire with this weapon"]);
  expect(rows("Conjure Minor Elementals", 6)).toEqual(["Damage +4d8 Acid, Cold, Fire, or Lightning, against a creature within 15 feet"]);
  // A success leaves the weaker part, which takes nothing off damage.
  expect(rows("Ray of Enfeeblement", 2, "initial-success")).toEqual([]);
});

test.each([
  ["XPHB", "Prismatic Wall", ["Nearby"]], ["FTD", "Nathair's Mischief", ["Charmed", "Blinded"]], ["XGE", "Wall of Light", ["Blinded"]],
  ["FRHoF", "Cacophonic Shield", ["Deafened"]], ["FRHoF", "Doomtide", ["Shaken"]], ["AU", "Lightning Ring", ["Deafened"]],
])("%s %s does not remind its victims of what the caster does", (source, name, variants) => {
  const rules = source === "XPHB" ? SPELL_RULES[name] : OTHER_SPELL_RULES[source][name];
  expect(rules?.effect?.reminders).toHaveLength(1);
  for (const variant of variants) expect(rules?.variants?.find(entry => entry.name === variant)?.rules.reminders).toEqual([]);
});

test("Songal's Elemental Suffusion has one whole part for each Resistance, and a burst that gives neither flight nor Resistance", () => {
  const variants = OTHER_SPELL_RULES.FRHoF["Songal's Elemental Suffusion"].variants ?? [];
  expect(variants.map(({ name, rules }) => [name, statChangeTexts(rules.changes ?? [])])).toEqual([
    ...["Acid", "Cold", "Fire", "Lightning", "Thunder"].map(type => [type, ["Fly speed 30 ft (hover)", `Resistance to ${type} damage`]]), ["Knocked prone", []]]);
});

test.each([["Wind Walk", "bludgeoning"], ["Aura of Life", "necrotic"], ["Aura of Purity", "poison"]])("%s gives its bearer Resistance to %s as a row", (name, value) => {
  expect(apply(name).changes).toContainEqual({ kind: "defense", mode: "resist", value });
});
