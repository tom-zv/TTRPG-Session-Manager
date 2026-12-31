import { describe, expect, test } from "vitest";
import { transform5eToolsMonster } from "./monster-converter.js";
import type { FiveEToolsMonster } from "./types.js";

// Trimmed copies of records in 5etools data/bestiary/*.json; expected text follows the printed stat blocks.

const convert = (fields: Partial<FiveEToolsMonster>) => {
  const { entity, warnings } = transform5eToolsMonster({ name: "Test Beast", source: "TEST", cr: "1", ...fields });
  return {
    ...entity, warnings,
    trait: (name: string) => entity.traits?.find(trait => trait.name === name)?.description,
    section: (type: string) => (entity.actions ?? []).filter(action => action.action_type === type)
      .map(({ name, description }) => [name, description]),
  };
};

describe("rules printed around a creature's entries", () => {
  test("lair and regional text stays in one entry each, in printed order with its lists", () => {
    const beast = convert({
      action: [{ name: "Bite", entries: ["It bites."] }],
      lairActions: ["On Initiative count 20, choose one:", { type: "list", items: ["Fog rolls in.", "Stones fall."] }, "It can't repeat one."],
      regionalEffects: ["The land is warped:", { type: "list", style: "list-hang-notitle", items: [
        { type: "item", name: "Haze.", entries: ["The air stinks."] },
      ] }, "The effects fade in 1d10 days."],
    });

    expect(beast.section("lair")).toEqual([["Lair Actions",
      "On Initiative count 20, choose one:\n\n- Fog rolls in.\n- Stones fall.\n\nIt can't repeat one."]]);
    expect(beast.section("regional")).toEqual([["Regional Effects",
      "The land is warped:\n\n- Haze. The air stinks.\n\nThe effects fade in 1d10 days."]]);
    expect(beast.actions?.map(action => action.action_type)).toEqual(["action", "lair", "regional"]);
  });

  test("a printed people stands before its kind in the type line, upstream's own sorting does not", () => {
    const people = (tags: unknown[]) => convert({ type: { type: "humanoid", tags } } as Partial<FiveEToolsMonster>).type_tags;
    expect(people([{ tag: "genasi", prefix: "Water" }])).toEqual(["Water genasi"]);
    expect(people(["ranger", { tag: "elf", prefix: "Drow", prefixHidden: true }])).toEqual(["ranger", "elf"]);
  });

  test("a lair count is a header line and leaves the count outside the lair at three", () => {
    const legendary = [{ name: "Pounce", entries: ["It pounces."] }];
    const dragon = convert({ legendary, legendaryActionsLair: 4 });
    expect(dragon.legendary_action_count).toBe(3);
    expect(dragon.legendary_header).toEqual(["Legendary Action Uses: 3 (4 in Lair)"]);

    const keleseth = convert({
      legendary, legendaryActionsLair: 4, legendaryActionsLairCondition: "Under Invocation of Blood", legendaryHeader: ["The prince waits."],
    });
    expect(keleseth.legendary_header).toEqual(["Legendary Action Uses: 3 (4 Under Invocation of Blood)", "The prince waits."]);

    const plain = convert({ legendary, legendaryActions: 2 });
    expect(plain.legendary_action_count).toBe(2);
    expect(plain.legendary_header).toBeUndefined();
  });

  test("a variant box follows the printed traits with its nested parts and table", () => {
    const beast = convert({
      trait: [{ name: "Keen Smell", entries: ["It smells well."] }],
      variant: [{ type: "variant", name: "Flesh Warping", entries: [
        "It warps flesh.",
        { type: "variantSub", name: "Elder", entries: ["It warps more."] },
        { type: "table", colLabels: ["d4", "Effect"], rows: [["1", "Horns"]] },
      ] }],
    });

    expect(beast.traits?.map(trait => trait.name)).toEqual(["Keen Smell", "Variant: Flesh Warping"]);
    const text = beast.trait("Variant: Flesh Warping");
    expect(text).toMatch(/^It warps flesh\.\n\nElder\.\s+It warps more\.\n\n\| d4 \| Effect \|/);
    expect(text).toContain("| 1 | Horns |");
    expect(text).not.toContain("**");
    expect(beast.warnings).toEqual([]);
  });

  test("a number of reactions a round is read where the book says one, and a reaction on every turn is none", () => {
    const reads = (rule: string) => transform5eToolsMonster({ name: "Beast", source: "XMM", trait: [{ name: "Reactive", entries: [rule] }] }).reactions;
    expect(reads("It can take up to three reactions per round but only one per turn.")).toBe(3);
    expect(reads("It can take one reaction on every turn in a combat.")).toBeUndefined();
    expect(reads("It gets an extra reaction for each head beyond one.")).toBeUndefined();
  });

  test("a section's own rule leads the section, unless a trait already prints it", () => {
    const reaction = [{ name: "Parry", entries: ["It parries."] }];
    const rule = "It can take up to three reactions per round but only one per turn.";

    expect(convert({ reaction, reactionHeader: [rule] }).section("reaction")).toEqual([["Reactions", rule], ["Parry", "It parries."]]);
    expect(convert({ reaction, reactionHeader: [rule], trait: [{ name: "Reactive", entries: [rule] }] }).section("reaction"))
      .toEqual([["Parry", "It parries."]]);
    expect(convert({ mythic: [{ name: "Swipe", entries: ["It swipes."] }], mythicHeader: ["Once awakened, it can use these."] }).section("mythic"))
      .toEqual([["Mythic Actions", "Once awakened, it can use these."], ["Swipe", "It swipes."]]);
  });

  test("mythic encounter advice closes the mythic section under the creature's name", () => {
    const beast = convert({ mythic: [{ name: "Swipe", entries: ["It swipes."] }], mythicEncounter: ["Read this aloud.", { type: "insetReadaloud", entries: ["It rises."] }] });
    expect(beast.section("mythic").at(-1)).toEqual(["Test Beast as a Mythic Encounter", "Read this aloud.\n\nIt rises."]);
  });
});

describe("printed facts without a field of their own", () => {
  test("a defense that names no damage type becomes a trait and no damage type", () => {
    const beast = convert({ resist: ["cold", { special: "damage from spells" }], immune: [{ special: "determined by the drake's essence" }] });

    expect(beast.resistances?.map(entry => entry.damage_type)).toEqual(["cold"]);
    expect(beast.immunities).toEqual([]);
    expect(beast.trait("Damage Resistances")).toBe("Damage from spells.");
    expect(beast.trait("Damage Immunities")).toBe("Determined by the drake's essence.");
    expect(beast.warnings).toEqual([]);
  });

  test("a defense line stands before the trait it points to, and variant boxes after it", () => {
    const beast = convert({
      resist: [{ special: "damage type of its ancestry (see Draconic Ancestry below)" }],
      trait: [{ name: "Draconic Ancestry", entries: ["It has an ancestry."] }],
      variant: [{ type: "variant", name: "Elder", entries: ["It is old."] }],
    });
    expect(beast.traits?.map(({ name, sort_order }) => [name, sort_order]))
      .toEqual([["Damage Resistances", 0], ["Draconic Ancestry", 1], ["Variant: Elder", 2]]);
  });

  test("a skill choice and a skill rule are written in words", () => {
    expect(convert({ skill: { deception: "+5", other: [{ oneOf: { arcana: "+7", history: "+7" } }] } }).skills)
      .toEqual({ deception: "+5", "plus one of the following": "Arcana +7, History +7" });
    expect(convert({ skill: { special: "You have proficiency in {@skill Stealth}." } }).skills)
      .toEqual({ special: "You have proficiency in Stealth." });
  });

  test("the alignment and type lines keep their qualifiers and choices", () => {
    expect(convert({ alignment: ["L", "E"], alignmentPrefix: "typically " }).alignment).toBe("typically lawful evil");
    expect(convert({ alignment: [{ alignment: ["C", "G"], note: "chaotic evil when possessed" }] }).alignment)
      .toBe("chaotic good (chaotic evil when possessed)");
    expect(convert({ alignment: [{ special: "host's alignment" }] }).alignment).toBe("host's alignment");
    expect(convert({ type: { type: { choose: ["celestial", "fiend", "undead"] } } }).creature_type).toBe("celestial, fiend or undead");
  });

  test("a summon's damage names the spell's level instead of the upstream variable", () => {
    const summon = convert({ action: [
      { name: "Slam", entries: ["{@damage 1d8 + 3 + summonSpellLevel} damage."] },
      { name: "Crush", entries: ["{@damage (summonSpellLevel - 4)d4 + 3|1d4 + 3} damage."] },
    ] });
    const [slam, crush] = summon.section("action").map(([, text]) => text);
    expect(slam).toContain("1d8 + 3 + the spell's level");
    expect(crush).toContain("1d4 + 3");
    expect(slam + crush).not.toContain("summonSpellLevel");
  });

  test("a sidekick's level and a form's rules are traits", () => {
    expect(convert({ level: 1, type: { type: "humanoid", sidekickType: "spellcaster", sidekickTags: ["healer"] } }).trait("Level 1"))
      .toBe("Sidekick (spellcaster, healer).");
    const equal = "your Strength and Dexterity scores are equal to your Wisdom score";
    expect(convert({ str: { special: equal }, dex: { special: equal }, hp: { special: "3 times your Druid level", isTemporary: true } }).trait("Form Rules"))
      .toBe("Temporary Hit Points: 3 times your Druid level. Your Strength and Dexterity scores are equal to your Wisdom score.");
  });
});
