import { describe, expect, test } from "vitest";
import { validateDnD5eEntityWrite } from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { PrintedDetails } from "shared/domain/encounters/dnd5e/printedDetails.js";
import { transform5eToolsMonster } from "./monster-converter.js";
import type { FiveEToolsMonster } from "./types.js";

// Number fields of records in 5etools data/bestiary/*.json. The expected lines were written from the
// printed stat blocks (or the record, where no print was at hand) before the converter existed.

const scores = (str: number, dex: number, con: number, int: number, wis: number, cha: number) => ({ str, dex, con, int, wis, cha });
const natural = (ac: number) => [{ ac, from: ["natural armor"] }];
const formScores = Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"].map(ability => [
  ability, { special: ability === "str" || ability === "dex" ? "Your Strength and Dexterity scores are equal to your Wisdom score." : "Your other scores don't change." },
]));

const convert = (fields: Partial<FiveEToolsMonster>) =>
  transform5eToolsMonster({ name: "Test Beast", source: "TEST", cr: "1", ac: [12], hp: { average: 5, formula: "1d10" }, speed: { walk: 30 }, size: ["M"], ...fields }).entity;

const PRINTED: Array<[name: string, fields: Partial<FiveEToolsMonster>, printed: PrintedDetails]> = [
  ["Bestial Spirit", {
    cr: undefined, ac: [{ special: "11 + the spell's level" }], size: ["S"], pbNote: "equals your Proficiency Bonus", ...scores(18, 11, 16, 4, 14, 5),
    hp: { special: "20 (Air only) or 30 (Land and Water only) + 5 for each spell level above 2" },
    speed: { walk: 30, climb: { number: 30, condition: "(Land only)" }, fly: { number: 60, condition: "(Air only)" }, swim: { number: 30, condition: "(Water only)" } },
  }, {
    ac: "11 + the spell's level",
    hp: "20 (Air only) or 30 (Land and Water only) + 5 for each spell level above 2",
    speed: "30 ft., Climb 30 ft. (Land only), Fly 60 ft. (Air only), Swim 30 ft. (Water only)",
    proficiencyBonus: "equals your Proficiency Bonus",
  }],
  ["Drake Companion", {
    cr: undefined, ac: [{ special: "14 + PB (natural armor)" }], pbNote: "equals your bonus",
    hp: { special: "5 + five times your ranger level (the drake has a number of Hit Dice [d10s] equal to your ranger level)" },
  }, {
    ac: "14 + PB (natural armor)",
    hp: "5 + five times your ranger level (the drake has a number of Hit Dice [d10s] equal to your ranger level)",
    proficiencyBonus: "equals your bonus",
  }],
  ["Plant Spirit", {
    cr: undefined, ac: [{ special: "11 + the spell's level + 2 (Tree only)" }], hp: { special: "50 + 10 for each spell level above 5" },
    speed: { walk: 40, climb: { number: 40, condition: "(Vine only)" } },
  }, {
    ac: "11 + the spell's level + 2 (Tree only)", hp: "50 + 10 for each spell level above 5", speed: "40 ft., Climb 40 ft. (Vine only)",
  }],
  ["Arch-hag", { ac: [20], cr: { cr: "21", xpLair: 41000 }, initiative: { proficiency: 2 }, ...scores(24, 15, 23, 19, 19, 25) },
    { initiative: "+16 (26)", cr: "21 (XP 33,000, or 41,000 in lair)" }],
  ["Melannor Fellbranch", { ac: [11, { ac: 16, condition: "with {@spell barkskin}", braces: true }] }, { ac: "11 (16 with barkskin)" }],
  ["Prince Keleseth", {
    ac: [16], cr: "18", initiative: { proficiency: 2 }, ...scores(22, 18, 20, 19, 16, 23),
    speed: { walk: 40, climb: 40, fly: { number: 40, condition: "(hover)" }, canHover: true },
  }, { speed: "40 ft., Climb 40 ft., Fly 40 ft. (hover)", initiative: "+16 (26)" }],
  ["Air Elemental", { speed: { walk: 10, fly: { number: 90, condition: "(hover)" }, canHover: true } }, { speed: "10 ft., Fly 90 ft. (hover)" }],
  ["Guard", { ac: [16], size: ["S", "M"], gear: ["chain shirt|xphb", "shield|xphb", "spear|xphb"] },
    { size: "Medium or Small", gear: "{@item Chain Shirt|XPHB}, {@item Shield|XPHB}, {@item Spear|XPHB}" }],
  ["Harkon Lukas", {
    cr: { cr: "14", xpLair: 13000 }, initiative: { proficiency: 2 }, gear: [{ item: "viol|xphb", displayName: "Violin" }], ...scores(21, 18, 19, 14, 16, 19),
    speed: { walk: 30, alternate: { walk: [{ number: 40, condition: "(hybrid form only)" }, { number: 50, condition: "(dire wolf form only)" }] } },
  }, {
    speed: "30 ft., 40 ft. (hybrid form only), 50 ft. (dire wolf form only)", initiative: "+14 (24)", gear: "{@item Viol|XPHB|Violin}", cr: "14 (XP 11,500, or 13,000 in lair)",
  }],
  ["Vampire Familiar", { gear: [{ item: "dagger|xphb", quantity: 10 }] }, { gear: "{@item Dagger|XPHB|Daggers} (10)" }],
  ["Otherworldly Steed", { cr: undefined, summonedBySpell: "Find Steed|XPHB" }, { summonedBy: "{@spell Find Steed|XPHB}" }],
  ["Gear without a printing", { gear: ["sling of doubt", { displayName: "Lucky Coin" }] }, { gear: "{@item Sling of Doubt}, Lucky Coin" }],
  ["Gear longer than the field with its links", { gear: Array.from({ length: 30 }, () => "spear|xphb") }, { gear: Array.from({ length: 30 }, () => "Spear").join(", ") }],
  ["Nonaton Modron", { ac: natural(16), cr: "10", initiative: { advantageMode: "adv" }, ...scores(18, 13, 16, 16, 16, 13) },
    { ac: "16 (natural armor)", initiative: "+1 with advantage" }],
  ["Homunculus Servant", { ac: [13], initiative: 0, ...scores(4, 15, 12, 10, 10, 7) }, { initiative: "+0 (10)" }],
  ["Raggadragga", {
    ac: [{ ac: 10, condition: "in humanoid form" }, { ac: 11, from: ["natural armor"], condition: "in boar or hybrid form" }],
    speed: { walk: { number: 30, condition: "(40 ft. in boar form)" } },
  }, { ac: "10 in humanoid form, 11 (natural armor) in boar or hybrid form", speed: "30 ft. (40 ft. in boar form)" }],
  ["Viari", { ac: [{ ac: 18, from: ["{@item +1 Studded Leather Armor||+1 studded leather}"] }, { ac: 19, condition: "while wielding two melee weapons", braces: true }] },
    { ac: "18 (+1 studded leather; 19 while wielding two melee weapons)" }],
  ["Orcus", { ac: [...natural(17), { ac: 20, from: ["with the {@item Wand of Orcus}"] }] }, { ac: "17 (natural armor), 20 (with the Wand of Orcus)" }],
  ["Swarm of Insects", { speed: { walk: 20, choose: { from: ["climb", "fly"], amount: 20, note: "(DM's choice)" } } }, { speed: "20 ft.; Climb or Fly 20 ft. (DM's choice)" }],
  ["Mad Maggie", { cr: { cr: "5", coven: "7" } }, { cr: "5 (XP 1,800), or 7 (XP 2,900) when part of a coven" }],
  ["Lair CR", { cr: { cr: "16", lair: "17" } }, { cr: "16 (XP 15,000), or 17 (XP 18,000) in lair" }],
  ["Mythic", { cr: { cr: "8", xpMythic: 11700 } }, { cr: "8 (XP 3,900, or 11,700 as a mythic encounter)" }],
  ["Reduced-Threat Aboleth", { cr: { cr: "10", xp: 2950 } }, { cr: "10 (XP 2,950)" }],
  ["Reduced-Threat Beholder", { cr: { cr: "13", lair: "14", xp: 5000 } }, { cr: "13 (XP 5,000), or 14 in lair" }],
  ["Lamordian Evangelist", {
    cr: { cr: "None", xp: 0 }, pbNote: "+2", gear: ["quarterstaff|xphb", { item: "shield|xphb", displayName: "Shield (as metal placard; included in AC)" }],
  }, { cr: "None (XP 0)", proficiencyBonus: "+2", gear: "{@item Quarterstaff|XPHB}, {@item Shield|XPHB|Shield (as metal placard; included in AC)}" }],
  ["Star Spawn Mangler", { cr: "5", pbNote: "+3" }, {}],
  ["Dancing Item", { size: ["L"], sizeNote: "or smaller" }, { size: "Large or smaller" }],
  ["Animated Object", { size: ["T", "S", "M", "L", "H"] }, { size: "Huge or smaller" }],
  ["Bear Form", {
    cr: undefined, ac: [{ special: "15 + your Wisdom modifier" }], hp: { special: "3 times your Druid level", isTemporary: true },
    pbNote: "Your Proficiency Bonus doesn't change.", ...formScores,
  }, {
    ac: "15 + your Wisdom modifier", hp: "see Form Rules", abilities: "see Form Rules", initiative: "see Form Rules",
    proficiencyBonus: "Your Proficiency Bonus doesn't change.",
  }],
];

describe("printed details", () => {
  test.each(PRINTED)("%s reads as printed", (_name, fields, printed) => {
    const entity = convert(fields);
    expect(entity.printed_details ?? {}).toEqual(printed);
    // Whatever the converter writes, an editor can send back.
    expect(validateDnD5eEntityWrite({ printedDetails: entity.printed_details ?? null }, "update")).toMatchObject({ ok: true });
  });

  test("an ordinary creature has none, and its numbers stay", () => {
    const entity = convert({ ac: [15], hp: { average: 7, formula: "2d6" }, speed: { walk: 30, climb: 20 }, initiative: undefined });
    expect(entity.printed_details).toBeUndefined();
    expect(entity).toMatchObject({ ac: 15, hp: 7, hp_formula: "2d6", speeds: { walk: 30, climb: 20 } });
  });

  test("a rule keeps the number it was stored with", () => {
    expect(convert({ ac: [{ special: "11 + the spell's level" }], hp: { special: "40 + 10 for each spell level above 4" } })).toMatchObject({ ac: 10, hp: 1 });
  });
});

test("hit points printed as a plain number are the number, not a rule", () => {
  const staff = convert({ hp: { special: "40" } });
  expect(staff).toMatchObject({ hp: 40 });
  expect(staff.hp_formula).toBeUndefined();
  expect(staff.printed_details).toBeUndefined();
});

describe("entry names", () => {
  test("a long printed name is kept whole", () => {
    const name = "Benign Transportation (Recharges after Jim Casts a Conjuration Spell of 1st Level or Higher)";
    const entity = convert({ action: [{ name: "Benign Transportation (Recharges after Jim Casts a {@filter Conjuration|spells|school=C} Spell of 1st Level or Higher)", entries: ["Jim teleports."] }] });
    expect(entity.actions?.[0].name).toBe(name);
  });
});
