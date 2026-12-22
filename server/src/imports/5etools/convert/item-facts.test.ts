import { describe, expect, test } from "vitest";
import { buildItemImportPlan, type ItemImportRecord } from "./item-converter.js";
import { transform5eToolsSpell } from "./spell-converter.js";

// Records trimmed from the pinned data; the expected values are what the books print.

const itemBase = {
  itemProperty: [
    { abbreviation: "AF", source: "XDMG", entries: [{ type: "entries", name: "Ammunition" }] },
    { abbreviation: "RLD", source: "XDMG", entries: [{ type: "entries", name: "Reload" }] },
    { abbreviation: "2H", source: "XPHB", name: "Two-Handed" },
  ],
};

function convert(item: Record<string, unknown>, baseitem: unknown[] = []): ItemImportRecord {
  const plan = buildItemImportPlan({ items: { item: [item] }, base: { ...itemBase, baseitem }, variants: {} });
  expect(plan.failures).toEqual([]);
  const record = plan.records.find(entry => entry.name === item.name);
  if (!record) throw new Error(`${String(item.name)} is not in the plan`);
  return record;
}
const lines = (item: Record<string, unknown>, baseitem: unknown[] = []) => (convert(item, baseitem).details.description ?? "").split("\n\n");

describe("printed item facts", () => {
  test("a vehicle and a mount get their numbers with the book's units, and point at their stat block", () => {
    expect(lines({
      name: "Bombard", source: "AAG", type: "SPC|AAG", crew: 12, vehAc: 15, vehHp: 300, vehDmgThresh: 20, vehSpeed: 4, capCargo: 150,
      seeAlsoVehicle: ["bombard|aag"], entries: ["Bombards are built by giff."],
    })).toEqual([
      "Bombards are built by giff.",
      "**Vehicle.** Speed 4 mph, crew 12, AC 15, hit points 300, damage threshold 20, cargo 150 tons.",
      "**Type.** Vehicle (space).",
      "**Vehicle stat block.** Bombard (AAG).",
    ]);
    expect(lines({ name: "Camel", source: "XPHB", type: "MNT|XPHB", carryingCapacity: 450, speed: 50 }))
      .toEqual(["**Mount.** Speed 50 ft., carrying capacity 450 lb."]);
    expect(lines({
      name: "Skyship", source: "EGW", type: "AIR|DMG", crewMin: 6, crewMax: 10, vehSpeed: 10, capCargo: 10, capPassenger: 30,
      travelCost: 200, shippingCost: 100,
    })[0]).toBe("**Vehicle.** Speed 10 mph, crew 6 to 10, cargo 10 tons, passengers 30, "
      + "travel cost 2 gp per mile per passenger, shipping cost 1 gp per 100 lb. per mile.");
  });

  test("a number the prose already states is not said again", () => {
    expect(lines({
      name: "Canoe", source: "ToA", type: "SHP", crew: 1, vehSpeed: 2, capPassenger: 6,
      entries: ["It holds up to six Medium creatures and has a maximum speed of 2 mph."],
    })[1]).toBe("**Vehicle.** Crew 1.");
  });

  test("ammunition, reload count, era and price band of a firearm", () => {
    const rifle = convert({
      name: "Antimatter Rifle", source: "XDMG", type: "R|XPHB", rarity: "none", age: "futuristic", firearm: true,
      property: ["AF|XDMG", "RLD|XDMG", "2H|XPHB"], reload: 2, ammoType: "energy cell|xdmg", valueRarity: "very rare",
    });
    expect(rifle.details.properties).toEqual(["Ammunition (energy cell)", "Reload (2 shots)", "Two-Handed"]);
    expect(rifle.details.description).toBe("**Type.** Futuristic firearm.\n\n**Price band.** Very rare.");
    // A magic rarity already gives the price guidance.
    expect(lines({ name: "Magic Rifle", source: "XDMG", rarity: "rare", valueRarity: "very rare" })).toEqual([""]);
  });

  test("capacity alternatives, bar dimensions, poison route and focus classes", () => {
    expect(lines({
      name: "Pouch", source: "XPHB", containerCapacity: { weight: [6], item: [{ "firearm bullet|xphb": 10, "sling bullet|xphb": 20, "needle|xphb": 50 }] },
      entries: ["A Pouch holds up to 6 pounds within one-fifth of a cubic foot."],
    })[1]).toBe("**Capacity.** 10 firearm bullets, 20 sling bullets, or 50 needles.");
    expect(lines({ name: "Gold Bar (5-pound)", source: "XDMG", type: "TB|XDMG", barDimensions: { l: 5, w: 2, h: 0.75 } }))
      .toEqual(["**Dimensions.** 5 in. long × 2 in. wide × ¾ in. thick.", "**Type.** Trade bar."]);
    expect(lines({ name: "Assassin's Blood", source: "XDMG", poisonTypes: ["ingested"], entries: ["A creature takes 1d12 damage."] })[1])
      .toBe("**Poison type.** Ingested.");
    expect(lines({ name: "Midnight Tears", source: "XDMG", poisonTypes: ["ingested"], entries: ["A creature that ingests it suffers."] }))
      .toHaveLength(1);
    expect(lines({
      name: "Blast Scepter", source: "WDMM", type: "RD|DMG", focus: ["Sorcerer", "Warlock", "Wizard"],
      entries: ["The Blast Scepter can be used as an arcane focus."],
    })[1]).toBe("**Spellcasting focus for.** Sorcerer, Warlock, Wizard.");
  });

  test("focus classes stay unless the prose says who can use the item as a focus", () => {
    // Names the class and the verb "focus", but never says the tool is a spellcasting focus.
    expect(lines({
      name: "+1 All-Purpose Tool", source: "TCE", type: "SCF", focus: ["Artificer"],
      entries: ["You gain a +1 bonus to your artificer spells.", "As an action, you can focus on the tool to channel your creative forces."],
    }).slice(2)).toEqual(["**Spellcasting focus for.** Artificer."]);
    expect(lines({
      name: "+1 Arcane Grimoire", source: "TCE", type: "SCF", focus: ["Wizard"],
      entries: ["You can use it as a spellcasting focus for your wizard spells."],
    })).toHaveLength(1);
    expect(lines({
      name: "Slumbering Dragon-Touched Focus", source: "FTD", type: "SCF",
      focus: ["Artificer", "Bard", "Cleric", "Druid", "Paladin", "Ranger", "Sorcerer", "Warlock", "Wizard"],
      entries: ["It can function as a spellcasting focus for all your spells."],
    })).toHaveLength(1);
  });

  test("a single piece of ammunition says how it is sold, and a pack lists what has no item entry", () => {
    expect(lines({ name: "Ink", source: "XPHB" }, [
      { name: "Bolt", source: "XPHB", value: 5 },
      { name: "Bolts (20)", source: "XPHB", value: 100, packContents: [{ item: "bolt|xphb", quantity: 20 }] },
    ])).toEqual([""]);
    const plan = buildItemImportPlan({
      items: {}, variants: {},
      base: { baseitem: [
        { name: "Bolt", source: "XPHB", value: 5 },
        { name: "Bolts (20)", source: "XPHB", value: 100, packContents: [{ item: "bolt|xphb", quantity: 20 }] },
      ] },
    });
    expect(plan.records.find(record => record.name === "Bolt")?.details.description).toBe("**Sold as.** 20 for 1 gp.");
    expect(lines({ name: "Monster Hunter's Pack", source: "VRGR", packContents: [{ special: "wooden stake", quantity: 3 }] }))
      .toEqual(["**Also in the pack.** 3 wooden stakes."]);
    expect(lines({
      name: "Monster Hunter's Pack", source: "VRGR", packContents: [{ special: "wooden stake", quantity: 3 }],
      entries: ["Includes:", { type: "list", items: ["a chest", "three wooden stakes"] }],
    })).toEqual(["Includes:", "- a chest\n- three wooden stakes"]);
  });

  test("a whistle's uses, spell levels, attunement braces and a nested adventure title", () => {
    const whistle = buildItemImportPlan({
      items: { item: [{ name: "Eagle Whistle", source: "TftYP", entries: ["The whistle has three uses. It regains expended uses daily at dawn."] }] },
      base: {}, variants: {},
    }).records[0];
    expect(whistle.details).toMatchObject({ charges: 3, recharge: "dawn" });
    expect(convert({ name: "Orb", source: "XDMG", attachedSpells: { will: ["cure wounds|XPHB#9", "thunderwave#4"] } }).details.spells)
      .toEqual([{ name: "cure wounds", source: "XPHB" }, { name: "thunderwave" }]);
    expect(convert({ name: "Thrower", source: "XDMG", reqAttune: "by a Creature Attuned to a {@item Belt of Dwarvenkind|XDMG}" }).attunementNote)
      .toBe("by a Creature Attuned to a Belt of Dwarvenkind");
    expect(lines({ name: "Shield", source: "CoS", entries: ["See {@adventure {@i Curse of Strahd}, chapter 7|CoS|8|The Order}."] }))
      .toEqual(["See Curse of Strahd, chapter 7."]);
  });

  test("table footnotes, verse lines, and tables inside a trait list", () => {
    expect(lines({ name: "Deck", source: "BMT", entries: [{ type: "table", colLabels: ["Card"], rows: [["Void*"]], footnotes: ["* In the Dungeon Master's Guide"] }] }))
      .toEqual(["| Card |\n| Void* |", "* In the Dungeon Master's Guide"]);
    expect(lines({ name: "Cauldron", source: "WBtW", entries: [{ type: "quote", entries: ["Eight cats perch", "Eight lizards flee"] }] }))
      .toEqual(["Eight cats perch", "Eight lizards flee"]);
    const table = (caption: string) => ({ type: "table", caption, colLabels: ["d6"], rows: [["1"]] });
    expect(lines({ name: "Sword", source: "BGDIA", entries: [{ type: "list", items: [
      { type: "item", name: "Truesight", entry: "You see." },
      { type: "item", name: "New Personality", entries: ["Roll on each table.", table("Ideals"), table("Flaws")] },
    ] }] })).toEqual([
      "- **Truesight.** You see.\n- **New Personality.** Roll on each table.",
      "Ideals\n| d6 |\n| 1 |",
      "Flaws\n| d6 |\n| 1 |",
    ]);
  });
});

describe("printed spell facts", () => {
  const spell = (extra: Record<string, unknown>) => transform5eToolsSpell({
    name: "Gift of Gab", source: "AI", level: 2, school: "E", time: [{ number: 1, unit: "reaction" }], range: { type: "point", distance: { type: "self" } },
    duration: [{ type: "instant" }], components: { v: true, s: true }, ...extra,
  }).spell;

  test("a royalty component leads the description and the columns stay V, S", () => {
    const row = spell({ components: { v: true, s: true, r: true }, entries: ["When you cast this spell, you speak."] });
    expect(row.description).toBe("**Royalty component (R).** Casting this spell requires a royalty payment.\n\nWhen you cast this spell, you speak.");
    expect([row.comp_v, row.comp_s, row.comp_m]).toEqual([true, true, false]);
  });

  test("a quote keeps its speaker", () => {
    expect(spell({ entries: [{ type: "quote", entries: ["I wondered."], by: "Môrgæn" }] }).description).toBe("I wondered.\n\n— Môrgæn");
  });
});
