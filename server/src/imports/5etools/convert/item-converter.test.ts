import { itemSpeeds } from "./itemSpeeds.js";
import { speed } from "shared/domain/dnd5e/speed.js";
import { spellAttackBonus, weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { readFileSync } from "node:fs";
import { itemSpellSources, itemSpeedReasons, projectItemEffects } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { reviewedPassives, reviewedSpells, wornSpeeds } from "./item-effect-exceptions.js";
import { describe, expect, test } from "vitest";
import { buildItemImportPlan, type ItemImportPlan, type ItemImportRecord } from "./item-converter.js";
import { itemHits } from "./itemHits.js";
import { fixtureRecords, itemSources } from "../../../../tests/fixtures/5eToolsItems.js";
import { createSourceFilter } from "./source-filter.js";

const find = (plan: ItemImportPlan, importKey: string): ItemImportRecord => {
  const record = plan.records.find(item => item.importKey === importKey);
  if (!record) throw new Error(`${importKey} is not in the plan`);
  return record;
};
const specificKeys = (plan: ItemImportPlan) => plan.records.filter(record => record.upstreamKind === "specific").map(record => record.importKey).sort();

describe("item import plan", () => {
  test("a copy chain inherits its ancestors' fields, applies each _mod in order, and copies the page only when preserved", () => {
    const plan = buildItemImportPlan(itemSources());

    const stirring = find(plan, "named:stirring dragon vessel|ftd");
    expect(stirring).toMatchObject({ rarity: "rare", requiresAttunement: true, page: 26, weightLb: 1, category: "wondrous item" });
    expect(stirring.details.description).toBe(
      "This vessel can be a potion bottle, drinking horn, or other container.\n\nStirring. The vessel holds wine.",
    );

    const wakened = find(plan, "named:wakened dragon vessel|ftd");
    expect(wakened).toMatchObject({ rarity: "very rare", requiresAttunement: true });
    expect(wakened.page).toBeUndefined();     // Stirring kept its page through _preserve; Wakened does not ask
    expect(wakened.weightLb).toBeUndefined(); // "weight": null removes the inherited value
    expect(wakened.details.description).toBe([
      "This vessel can be a potion bottle, drinking horn, or other container.",
      "Stirring. The vessel holds wine.",
      "Wakened. The vessel holds a potion of fire breath.",
    ].join("\n\n"));
    // The record as written stays in storage next to the resolved one.
    expect(wakened.details.upstream).toMatchObject({ kind: "named", record: { _copy: { name: "Stirring Dragon Vessel" } } });
  });

  test("a cyclic or dangling _copy is reported and left out without blocking other records", () => {
    const loopA = { name: "Loop A", source: "HB", _copy: { name: "Loop B", source: "HB" } };
    const loopB = { name: "Loop B", source: "HB", _copy: { name: "Loop A", source: "HB" } };
    const orphan = { name: "Orphan", source: "HB", _copy: { name: "Nobody", source: "HB" } };
    const plan = buildItemImportPlan(itemSources({ items: [loopA, loopB, orphan, fixtureRecords.slumbering] }));

    expect(plan.cyclic.map(issue => issue.label).sort()).toEqual(["Loop A|HB", "Loop B|HB"]);
    expect(plan.unresolved).toContainEqual(expect.objectContaining({ label: "Orphan|HB", message: expect.stringContaining("Nobody|HB") }));
    expect(plan.failures.map(issue => issue.label).sort()).toEqual(["Loop A|HB", "Loop B|HB", "Orphan|HB"]);
    expect(plan.records.filter(record => record.upstreamKind === "named").map(record => record.name)).toEqual(["Slumbering Dragon Vessel"]);
  });

  test("specifics are generated once per family and printing, following the upstream edition table, requirements and exclusions", () => {
    const plan = buildItemImportPlan(itemSources());

    expect(specificKeys(plan)).toEqual([
      // classic family: the classic and the edition-less base, never the 2024 base
      "specific:+1 weapon|dmg>longsword|phb",
      "specific:+1 weapon|dmg>pitchfork|hb",
      // edition-less family: the 2024 and the edition-less base, never the classic base; the net is excluded
      "specific:+1 weapon|xdmg>longsword|xphb",
      "specific:+1 weapon|xdmg>pitchfork|hb",
      "specific:armor of fire resistance|dmg>plate armor|phb",
      "specific:barding|phb>plate armor|phb",
      // a copied family keeps its own requirement (swords) and its parent's edition
      "specific:keen +1 weapon|hb>longsword|xphb",
      // a pack of sling bullets takes no variant; the single bullet does
      "specific:silvered ammunition|xdmg>sling bullet|xphb",
    ]);
    expect(plan.counts.byKind.specific).toBe(8);
    expect(plan.counts.byRole).toEqual({ concrete: 7 + 5 + 8, family: 6, group: 1 });
  });

  test("a specific takes the family's name changes, bonuses, text and price over the base item's statistics, and links both parents", () => {
    const plan = buildItemImportPlan(itemSources());

    const longsword = find(plan, "specific:+1 weapon|dmg>longsword|phb");
    expect(longsword).toMatchObject({
      kind: "concrete",
      name: "+1 Longsword",
      source: "DMG",
      page: 213,
      category: "melee weapon",
      rarity: "uncommon",
      weightLb: 3,
      familyKey: "family:+1 weapon|dmg",
      baseKey: "base:longsword|phb",
    });
    expect(longsword.valueCp).toBeUndefined(); // magic items do not inherit the mundane price
    expect(longsword.details).toMatchObject({
      description: "You have a +1 bonus to attack and damage rolls made with this magic longsword.",
      weaponCategory: "martial",
      damage: { dice: "1d8", type: "slashing", versatileDice: "1d10" },
      properties: ["Versatile"],
      bonusWeapon: "+1",
      upstream: { kind: "specific", family: "+1 weapon|dmg", base: "longsword|phb" },
    });
    expect(find(plan, "specific:+1 weapon|xdmg>longsword|xphb").details.mastery).toEqual(["Sap"]);

    // Removals apply before additions: "Plate Armor" - " Armor" + " Barding".
    const barding = find(plan, "specific:barding|phb>plate armor|phb");
    expect(barding).toMatchObject({ name: "Plate Barding", source: "PHB", valueCp: 600000, weightLb: 130, category: "heavy armor" });
    expect(barding.details).toMatchObject({ armorClass: 18, strength: 15, stealthDisadvantage: true });
    expect(barding.details.description).toBe([
      "Barding is armor designed to protect an animal's head, neck, chest, and body.",
      "Plate consists of shaped, interlocking metal plates to cover the entire body.",
    ].join("\n\n"));

    expect(find(plan, "specific:keen +1 weapon|hb>longsword|xphb")).toMatchObject({ name: "Keen +1 Longsword", source: "HB", rarity: "rare" });
    // The family is browsable on its own and takes the category its specifics share.
    expect(find(plan, "family:barding|phb")).toMatchObject({ kind: "family", name: "Barding", category: "heavy armor" });
    expect(find(plan, "family:+1 weapon|dmg").category).toBe("melee weapon");
  });

  test("an item-entry template is filled from the generated item", () => {
    const plan = buildItemImportPlan(itemSources());
    const armor = find(plan, "specific:armor of fire resistance|dmg>plate armor|phb");

    expect(armor).toMatchObject({ name: "Plate Armor of Fire Resistance", requiresAttunement: true, rarity: "rare" });
    expect(armor.details.description).toBe([
      "You have resistance to fire damage while you wear this armor.",
      "Plate consists of shaped, interlocking metal plates to cover the entire body.",
    ].join("\n\n"));
    expect(find(plan, "family:armor of fire resistance|dmg").details.description)
      .toBe("You have resistance to fire damage while you wear this armor.");
  });

  test("group members and pack contents link to catalog identities in upstream order", () => {
    const plan = buildItemImportPlan(itemSources());

    expect(find(plan, "group:armor of resistance|dmg").relations).toEqual([
      { relation: "group_member", position: 0, memberRef: "Armor of Fire Resistance", memberKey: "family:armor of fire resistance|dmg" },
      { relation: "group_member", position: 1, memberRef: "+1 Longsword|XDMG", memberKey: "specific:+1 weapon|xdmg>longsword|xphb" },
      { relation: "group_member", position: 2, memberRef: "Armor of Frost Resistance|DMG" },
    ]);
    expect(plan.unresolved).toContainEqual({ label: "Armor of Resistance|DMG", message: 'Group member "Armor of Frost Resistance|DMG" not found.' });

    expect(find(plan, "named:explorer's pack|hb").relations).toEqual([
      { relation: "pack_content", position: 0, memberRef: "longsword|phb", memberKey: "base:longsword|phb" },
      { relation: "pack_content", position: 1, memberRef: "sling bullet|xphb", memberKey: "base:sling bullet|xphb", quantity: 20 },
    ]);
  });

  test("exact fractions, charge formulas, attunement notes, aliases, attached spells and base links are kept on a named item", () => {
    const plan = buildItemImportPlan(itemSources());

    expect(find(plan, "specific:silvered ammunition|xdmg>sling bullet|xphb").weightLb).toBe(0.075);
    expect(find(plan, "base:sling bullet|xphb")).toMatchObject({ valueCp: 0.2, weightLb: 0.075, category: "ammunition" });

    const blade = find(plan, "named:stonemaker blade|hb");
    expect(blade).toMatchObject({
      requiresAttunement: true,
      attunementNote: "by a dwarf",
      aliases: ["Stonecutter"],
      baseKey: "base:longsword|phb",
    });
    expect(blade.details).toMatchObject({
      charges: "1d6 + 1",
      recharge: "dawn",
      rechargeAmount: "1d6 + 1",
      spells: [{ name: "meld into stone", source: "XPHB" }],
      // Spell and item tags stay links.
      description: "You can cast {@spell Meld into Stone|XPHB} from this {@item longsword|phb|sword}.",
    });
  });

  test("a record the catalog columns cannot hold is rejected alone", () => {
    const trinket = { name: "Overpriced Trinket", source: "HB", rarity: "common", value: 0.00001 };
    const plan = buildItemImportPlan(itemSources({ items: [trinket, fixtureRecords.slumbering] }));

    expect(plan.failures).toEqual([{ label: "Overpriced Trinket|HB", message: expect.stringContaining("Value must be a number") }]);
    expect(plan.records.some(record => record.importKey === "named:slumbering dragon vessel|ftd")).toBe(true);
  });

  test("item descriptions keep nested rules, authored table labels, and long mastery qualifiers", () => {
    const qualifier = "You can use this mastery without counting it against the number of properties you can use.";
    const plan = buildItemImportPlan(itemSources({ items: [{
      name: "Test Weapon", source: "HB", reqAttune: "optional",
      mastery: [{ uid: "Sap|XPHB", note: qualifier }],
      attachedSpells: { will: ["mage hand|xphb"], ability: "int" },
      entries: [
        { type: "list", items: ["Choose a benefit.", { type: "list", items: ["Restore a charge."] }] },
        { type: "table", colLabels: ["Card"], rows: [[{ type: "cell", roll: { exact: 1 }, entry: "Ace" }]] },
      ],
    }] }));
    const item = find(plan, "named:test weapon|hb");
    expect(item).toMatchObject({ requiresAttunement: false, attunementNote: "Optional" });
    expect(item.details.mastery).toEqual(["Sap"]);
    expect(item.details.spells).toEqual([{ name: "mage hand", source: "XPHB" }]);
    expect(item.details.description).toContain("- Restore a charge.");
    expect(item.details.description).toContain("| Ace |");
    expect(item.details.description).toContain(qualifier);
  });

  test("item descriptions keep item and spell references, an unqualified item meaning the DMG printing, but lead-ins and rules fields do not", () => {
    const plan = buildItemImportPlan(itemSources({ items: [{
      name: "Quiver of Plenty", source: "HB", charges: "{@item arrow|phb} count",
      entries: [
        "Holds 20 {@item arrow|phb|arrows}, a {@item potion of healing} and a {@spell light|xphb} scroll.",
        { type: "entries", name: "{@item Bolt|PHB} Pocket", entries: ["Fits {@item crossbow bolt|xphb||bolts}."] },
        { type: "table", colLabels: ["Roll"], rows: [["{@item Longsword|XPHB}"]] },
      ],
    }] }));
    const item = find(plan, "named:quiver of plenty|hb");

    const description = item.details.description ?? "";
    expect(description).toContain("Holds 20 {@item arrow|phb|arrows}, a {@item potion of healing|DMG} and a {@spell light|xphb} scroll.");
    expect(description).toContain("Fits {@item crossbow bolt|xphb}.");
    expect(description).toContain("| {@item Longsword|XPHB} |");
    // A lead-in name is a label: its reference reads as text.
    expect(description).toContain("**Bolt Pocket.**");
    expect(item.details.charges).toBe("arrow count");
    expect(plan.unsupported.filter(issue => issue.message.includes("inline markup"))).toEqual([]);
  });

  test("malformed rows and fractional pack counts fail preflight independently", () => {
    const plan = buildItemImportPlan({
      ...itemSources(),
      items: { item: [
        null,
        { name: "Test Pack", source: "HB", packContents: [{ item: "Longsword|PHB", quantity: 1.5 }] },
        fixtureRecords.slumbering,
      ] },
    });
    expect(plan.counts.input.named).toBe(3);
    expect(plan.failures.map(failure => failure.label)).toEqual(["items.json item[0]", "Test Pack|HB"]);
    expect(plan.records.filter(record => record.upstreamKind === "named").map(record => record.name))
      .toEqual(["Slumbering Dragon Vessel"]);
  });

  test("two builds of the same input produce the same identities and rows", () => {
    expect(buildItemImportPlan(itemSources())).toEqual(buildItemImportPlan(itemSources()));
  });

  test("the default source filter leaves out 2014 core records and specifics built on them, and moves links to the kept reprint", () => {
    const longswordPhb = { ...fixtureRecords.longswordPhb, reprintedAs: ["Longsword|XPHB"] };
    const bases = [longswordPhb, fixtureRecords.longswordXphb, fixtureRecords.pitchfork, fixtureRecords.plateArmor];
    const plan = buildItemImportPlan(itemSources({ bases }), { filter: createSourceFilter() });

    expect(plan.records.filter(record => ["PHB", "DMG"].includes(record.source))).toEqual([]);
    expect(plan.excluded).toEqual(expect.arrayContaining([
      { label: "Longsword|PHB", message: "excluded source PHB (2014 core book)" },
      { label: "+1 Weapon|DMG", message: "excluded source DMG (2014 core book)" },
      { label: "+1 Weapon|DMG > Pitchfork|HB", message: "excluded source DMG (2014 core book)" },
      { label: "Barding|PHB > Plate Armor|PHB", message: "excluded source PHB (2014 core book)" },
      { label: "Armor of Resistance|DMG", message: "excluded source DMG (2014 core book)" },
    ]));
    expect(specificKeys(plan)).toEqual([
      "specific:+1 weapon|xdmg>longsword|xphb",
      "specific:+1 weapon|xdmg>pitchfork|hb",
      "specific:keen +1 weapon|hb>longsword|xphb",
    ]);

    // Stonemaker Blade names longsword|phb as its base and the pack contains it: both move to the 2024 printing.
    expect(find(plan, "named:stonemaker blade|hb").baseKey).toBe("base:longsword|xphb");
    expect(find(plan, "named:explorer's pack|hb").relations[0]).toMatchObject({ memberRef: "longsword|xphb", memberKey: "base:longsword|xphb" });
  });

  test("a link to a left-out record without a kept reprint stays text", () => {
    const plan = buildItemImportPlan(itemSources(), { filter: createSourceFilter() });

    const blade = find(plan, "named:stonemaker blade|hb");
    expect(blade.baseKey).toBeUndefined();
    expect(blade.warnings).toContainEqual(expect.stringContaining("base:longsword|phb is left out"));
    expect(find(plan, "named:explorer's pack|hb").relations[0]).toMatchObject({ memberRef: "longsword|phb" });
    expect(find(plan, "named:explorer's pack|hb").relations[0].memberKey).toBeUndefined();
    expect(plan.unresolved).toContainEqual(expect.objectContaining({ label: "Explorer's Pack|HB", message: expect.stringContaining("longsword|phb") }));
  });
});

describe("imported item effects", () => {
  const effectsOf = (item: Record<string, unknown>) => {
    const plan = buildItemImportPlan(itemSources({ items: [{ name: "Relic", source: "HB", rarity: "rare", entries: ["Hums."], ...item }] }));
    expect(plan.failures.filter(failure => failure.label === "Relic|HB")).toEqual([]);
    return find(plan, "named:relic|hb").details.effects;
  };

  test("armor gives its own Armor Class to anyone who wears it; its magic follows the item's attunement", () => {
    expect(effectsOf({ type: "S", ac: 2, bonusAc: "+2" })).toEqual([
      { kind: "add", to: "ac", amount: 2 }, { kind: "add", to: "ac", amount: 2 },
    ]);
    expect(effectsOf({ type: "HA", ac: 18, bonusAc: "+1", reqAttune: true })).toEqual([
      { kind: "base", to: "ac", base: 18, abilities: [], requires: "equipped" }, { kind: "add", to: "ac", amount: 1 },
    ]);
    expect(effectsOf({ type: "LA|XPHB", ac: 12 })).toEqual([{ kind: "base", to: "ac", base: 12, abilities: ["dex"] }]);
  });

  test("an Armor Class the item gives only without armor states that condition, in each printed wording", () => {
    const acOf = (entry: string, item: Record<string, unknown> = {}) => effectsOf({ reqAttune: true, entries: [entry], ...item });
    for (const entry of [
      "While wearing these bracers, you gain a +2 bonus to AC if you are wearing no armor and using no {@item shield|PHB}.",
      "While wearing these bracers, you gain a +2 bonus to {@variantrule Armor Class|XPHB} if you are wearing no armor and using no {@item Shield|XPHB}.",
      "You have a +2 bonus to AC while wearing these bracers, if you do not wear armor or use a shield at the same time.",
    ]) expect(acOf(entry, { bonusAc: "+2" })).toEqual([{ kind: "add", to: "ac", amount: 2, needs: "noArmorOrShield" }]);
    for (const [entry, base] of [
      ["If you aren't wearing armor, your base Armor Class is 15 + your Dexterity modifier.", { base: 15, abilities: ["dex"] }],
      ["If you aren't wearing armor, your base {@variantrule Armor Class|XPHB} is 15 plus your Dexterity modifier.", { base: 15, abilities: ["dex"] }],
      ["It costs 500 gp. If you aren't wearing armor, your base Armor Class is 11 + your Dexterity modifier while wearing it.", { base: 11, abilities: ["dex"] }],
      ["While you aren't wearing armor, the tattoo grants you an Armor Class of 12 + your dexterity bonus.", { base: 12, abilities: ["dex"] }],
      ["While you aren't wearing armor, the tattoo grants you an Armor Class of 15 + your Dexterity modifier (maximum of +2).", { base: 15, abilities: ["dex"], dexCap: 2 }],
      ["While you aren't wearing armor, the tattoo grants you an Armor Class of 18.", { base: 18, abilities: [] }],
    ] as const) expect(acOf(entry)).toEqual([{ kind: "base", to: "ac", ...base, needs: "noArmor" }]);
  });

  test("an Armor Class bonus that holds only sometimes, or for others, stays text", () => {
    const acOf = (entry: string, item: Record<string, unknown> = {}) => effectsOf({ bonusAc: "+2", reqAttune: true, entries: [entry], ...item });
    for (const conditional of [
      "You have a +2 bonus to AC while wearing these bracers, if you do not wear armor.",
      "While wearing the badge, you gain a +2 bonus to AC if you aren't using a {@item shield|phb}.",
      "You can take a {@variantrule Reaction|XPHB}, gaining a +2 bonus to your {@variantrule Armor Class|XPHB} against the triggering attack.",
      "The chariot's riders gain a +2 bonus to their AC.",
      "The creatures you chose gain a +2 bonus to attack rolls and AC.",
      "You can transfer some or all of the sword's bonus to your Armor Class.",
    ]) expect({ conditional, effects: acOf(conditional) }).toEqual({ conditional, effects: undefined });
    // The shield itself still protects.
    expect(acOf("You gain a +2 bonus to AC against ranged attacks while you wield this shield.", { type: "S", ac: 2 }))
      .toEqual([{ kind: "add", to: "ac", amount: 2, requires: "equipped" }]);
    for (const lasting of [
      "While wearing this armor, you gain a +2 bonus to AC, and you have advantage on saving throws against dragons. If it burns, it is destroyed.",
      "You gain a +2 bonus to AC and to saving throws against spells.",
    ]) expect({ lasting, effects: acOf(lasting) }).toEqual({ lasting, effects: [{ kind: "add", to: "ac", amount: 2 }] });
  });

  test("weapon, save, check and spell bonuses, defenses and fixed ability scores become effects", () => {
    expect(effectsOf({
      type: "M", dmg1: "1d8", dmgType: "S", reqAttune: true, bonusWeapon: "+1", bonusWeaponDamage: "+2", bonusSavingThrow: "-2",
      bonusAbilityCheck: "+1", bonusSpellAttack: "+2", bonusSpellSaveDc: "+3", resist: ["fire", { resist: ["cold"], note: "at night" }],
      conditionImmune: ["charmed"], ability: { static: { str: 21 }, con: 2 }, entries: ["Your Constitution increases by 2, to a maximum of 20."],
    })).toEqual([
      ...weaponBonus(1, 3),
      { kind: "add", to: "save", amount: -2 }, { kind: "add", to: "check", amount: 1 }, { kind: "add", to: "dc", amount: 3, only: { purpose: "spell" } }, spellAttackBonus(2),
      { kind: "abilityScore", ability: "str", mode: "set", value: 21 },
      { kind: "abilityScore", ability: "con", mode: "bonus", value: 2, max: 20 },
      { kind: "defense", mode: "resist", value: "fire" }, { kind: "defense", mode: "conditionImmune", value: "charmed" },
    ]);
  });

  test("attached spells keep what they cost; the plain name list stays, and a spell without a cost is only in it", () => {
    const plan = buildItemImportPlan(itemSources({ items: [{
      name: "Relic", source: "HB", rarity: "rare", entries: ["Hums."], charges: 7, recharge: "dawn", rechargeAmount: "{@dice 1d6 + 1}",
      attachedSpells: { will: ["light|xphb"], charges: { "0": ["mending"], "3": ["fireball#5|xphb"] }, daily: { "1e": ["fly"] }, rest: { "2": ["bane"] }, other: ["wish"] },
    }] }));
    const { details } = find(plan, "named:relic|hb");
    expect(details.effects).toEqual([
      { kind: "spell", name: "light", source: "XPHB", cost: { kind: "atWill" } },
      { kind: "spell", name: "mending", cost: { kind: "atWill" } },
      { kind: "spell", name: "fireball", source: "XPHB", level: 5, cost: { kind: "charges", amount: 3 } },
      { kind: "spell", name: "fly", cost: { kind: "perRest", uses: 1, rest: "dawn" } },
      { kind: "spell", name: "bane", cost: { kind: "perRest", uses: 2, rest: "short" } },
    ]);
    expect(details).toMatchObject({ charges: 7, recharge: "dawn", rechargeAmount: "1d6 + 1" });
    expect(details.spells).toContainEqual({ name: "wish" });
  });

  test("what works once and for good has no lasting effect: a potion, or a manual that raises a score", () => {
    expect(effectsOf({ type: "P", miscTags: ["CNS"], resist: ["fire"] })).toBeUndefined();
    expect(effectsOf({ ability: { con: 2 }, entries: ["Your Constitution increases by 2, to a maximum of 30."] })).toBeUndefined();
  });

  test.each([
    ["XDMG", "You gain a +2 bonus to spell attack rolls while you wear or hold it.",
      [[spellAttackBonus(2)], [spellAttackBonus(2)]]],
    // DMG p207: only a good (evil) cleric or paladin gets it.
    ["DMG", "If you are a good cleric or paladin, you gain a +2 bonus to spell attack rolls while you wear or hold it.",
      ["good", "evil"].map(alignment => [{ ...spellAttackBonus(2), wielder: { classes: ["Cleric", "Paladin"], alignment } }])],
  ])("the talismans of the %s break with their last charge: until then their bonus counts, on their printed terms", (source, entry, effects) => {
    const names = ["Talisman of Pure Good", "Talisman of Ultimate Evil"];
    const plan = buildItemImportPlan(itemSources({ items: names.map(name =>
      ({ name, source, rarity: "legendary", reqAttune: true, charges: 7, miscTags: ["CNS"], bonusSpellAttack: "+2", entries: [entry] })) }));
    names.forEach((name, index) => expect(find(plan, `named:${name.toLowerCase()}|${source.toLowerCase()}`).details.effects)
      .toEqual(effects[index]));
  });
});

describe("printed limits on standing item effects", () => {
  test("each reviewed exception names an included record of the pinned edition", () => {
    const ledger = readFileSync(new URL("../fidelity/data/records.item.tsv", import.meta.url), "utf8");
    const kept = new Set(ledger.split("\n").filter(line => line.split("\t").length === 2).map(line => line.split("\t")[0]));
    expect([...reviewedPassives.keys(), ...reviewedSpells.keys(), ...wornSpeeds, ...itemSpeeds.keys()].filter(key => !kept.has(key))).toEqual([]);
  });

  const plan = buildItemImportPlan(itemSources({
    items: [
      { name: "Hazirawn", source: "HotDQ", bonusWeapon: "+1", dmg1: "2d6", dmgType: "S" },
      { name: "Ioun Stone of Vitality", source: "IMR", bonusSavingThrow: "+1", entries: ["You gain a +1 bonus to death saving throws."] },
      { name: "Ashen Band of Might", source: "ICC", bonusWeaponDamage: "+1", entries: ["A +1 bonus to damage rolls for melee weapon attacks."] },
      { name: "Shield of the Uven Rune", source: "WDMM", type: "S", ac: 2, bonusWeapon: "+1" },
      { name: "Nightbringer", source: "MCV2DC", bonusWeapon: "+3", immune: ["fire", "cold"], conditionImmune: ["charmed"] },
      { name: "Stormgirdle (Exalted)", source: "EGW", ability: { static: { str: 21 } }, resist: ["lightning"], immune: ["lightning"] },
      { name: "Staff of the Spirit Aegis", source: "AitUD", resist: ["cold", "necrotic"] },
      { name: "Staff of the Spirit Aegis", source: "AuD", resist: ["cold", "necrotic"] },
      { name: "Black Dragon Mask", source: "HotDQ", resist: ["acid"] },
      { name: "Netherese Ring of Protection", source: "PaBTSO", bonusSavingThrow: "+4" },
      { name: "Rod", source: "HB", bonusSpellAttack: "+2", bonusSpellSaveDc: "+2",
        entries: ["A +2 bonus to spell attack rolls and the saving throw DCs of your Warlock spells."], attachedSpells: { will: ["light"] } },
    ].map(item => ({ rarity: "rare", reqAttune: true, ...item })),
    groups: [],
    variants: [
      { name: "Hammer of Thunderbolts", type: "GV|XDMG", requires: [{ weapon: true }], inherits: {
        namePrefix: "Thunderous ", source: "XDMG", rarity: "legendary", reqAttune: true, bonusWeapon: "+1",
        ability: { str: 4 }, entries: ["Increases by 4, to a maximum of 30."],
      } },
      { name: "Armor of Vulnerability (Bludgeoning)", type: "GV|XDMG", requires: [{ armor: true }], inherits: {
        nameSuffix: " of Vulnerability", source: "XDMG", rarity: "rare", reqAttune: true,
        resist: ["bludgeoning"], vulnerable: ["piercing", "slashing"],
      } },
    ],
  }));

  test("limited benefits keep their scope after equipping and attuning", () => {
    expect(plan.failures).toEqual([]);
    for (const equipped of [false, true]) for (const attuned of [false, true]) {
      const project = (key: string) => {
        const item = find(plan, key);
        return projectItemEffects([{ name: item.name, rowId: key, quantity: 1, equipped, copy: { attuned: attuned || undefined },
          rules: { effects: item.details.effects, requiresAttunement: item.requiresAttunement || undefined } }]);
      };
      const effects = (key: string) => project(key).modifiers.map(modifier => modifier.effect);
      expect(effects("named:ioun stone of vitality|imr")).toEqual(attuned ? [{ kind: "add", to: "save", amount: 1, only: { purpose: "death" } }] : []);
      expect(effects("named:ashen band of might|icc")).toEqual(attuned ? itemHits.get("named:ashen band of might|icc") : []);
      expect(effects("named:rod|hb")).toEqual(attuned ? [{ kind: "add", to: "dc", amount: 2, only: { purpose: "spell" } }, spellAttackBonus(2)] : []);
      expect(effects("named:hazirawn|hotdq")).toEqual([
        ...(equipped ? [...weaponBonus(1).map(row => ({ ...row, requires: "equipped" }))] : []),
        ...(attuned ? [...weaponBonus(1)] : []),
        ...itemHits.get("named:hazirawn|hotdq")!.filter(({ requires }) => requires ? equipped : attuned),
      ]);
      expect(project("named:rod|hb").spells).toHaveLength(attuned ? 1 : 0);
      expect(effects("named:shield of the uven rune|wdmm")).toEqual(equipped
        ? [{ kind: "add", to: "ac", amount: 2, requires: "equipped" }] : []);
      expect(effects("named:nightbringer|mcv2dc")).toEqual(attuned ? [...weaponBonus(3), ...itemHits.get("named:nightbringer|mcv2dc")!] : []);
      expect(effects("named:stormgirdle (exalted)|egw")).toEqual(attuned ? [
        { kind: "abilityScore", ability: "str", mode: "set", value: 25 },
        { kind: "defense", mode: "resist", value: "lightning" },
      ] : []);
      expect(effects("named:staff of the spirit aegis|aud").map(e => e.kind === "defense" && e.value)).toEqual(attuned ? ["necrotic"] : []);
      expect(effects("named:staff of the spirit aegis|aitud")).toHaveLength(attuned ? 2 : 0);
      expect(effects("named:black dragon mask|hotdq")).toEqual(attuned ? [{ kind: "add", to: "ac", amount: { of: "cha" }, needs: "noArmor" }, { kind: "defense", mode: "resist", value: "acid" }] : []);
      expect(effects("named:netherese ring of protection|pabtso")).toEqual(attuned ? [
        { kind: "add", to: "save", amount: 1 },
        { kind: "add", to: "save", amount: 4, when: "against dropping or disarming" },
        { kind: "add", to: "check", amount: 4, when: "against dropping or disarming" },
      ] : []);
      expect(effects("specific:hammer of thunderbolts|xdmg>longsword|xphb")).toEqual(attuned ? [...weaponBonus(1)] : []);
      expect(effects("family:armor of vulnerability (bludgeoning)|xdmg")).toEqual(attuned ? [
        { kind: "defense", mode: "resist", value: "bludgeoning" },
        { kind: "defense", mode: "vulnerable", value: "piercing" },
        { kind: "defense", mode: "vulnerable", value: "slashing" },
      ] : []);
    }
  });

  test("two copies give one bonus, and water-dependent movement stays a call for the table", () => {
    const plan = buildItemImportPlan(itemSources({ items: [
      { name: "Wayfarer's Boots", source: "BGG", rarity: "rare" },
      { name: "Fish Suit", source: "AAG", rarity: "rare" },
    ] }));
    const gear = (rowId: string, key: string) => {
      const item = find(plan, key);
      return { rowId, name: item.name, quantity: 1, equipped: true, rules: { effects: item.details.effects } };
    };
    const { modifiers } = projectItemEffects([
      gear("one", "named:wayfarer's boots|bgg"), gear("two", "named:wayfarer's boots|bgg"), gear("suit", "named:fish suit|aag"),
    ]);
    const { modes, card } = speed({ walk: 30, climb: 15 }, itemSpeedReasons(modifiers, false));
    expect(modes).toEqual({ walk: 40, climb: 15 });
    expect(card.calls.map(line => line.source)).toEqual(["Fish Suit", "Fish Suit"]);
    expect(card.lost).toHaveLength(1);
  });

  test("the ring grants a swim speed while worn and leaves a faster swimmer alone", () => {
    const ring = find(buildItemImportPlan(itemSources({ items: [
      { name: "Ring of Swimming", source: "XDMG", rarity: "uncommon", modifySpeed: { static: { swim: 40 } } },
    ] })), "named:ring of swimming|xdmg");
    for (const equipped of [false, true]) {
      const { modifiers } = projectItemEffects([{ rowId: "ring", name: ring.name, quantity: 1, equipped, rules: { effects: ring.details.effects } }]);
      expect(speed({ walk: 30, swim: 20 }, itemSpeedReasons(modifiers, true)).modes.swim).toBe(equipped ? 40 : 20);
      expect(speed({ walk: 30, swim: 50 }, itemSpeedReasons(modifiers, true)).modes.swim).toBe(50);
    }
  });

  test("a speed the book gives while worn or held comes with attunement, one that needs an action stays text", () => {
    const speeds = buildItemImportPlan(itemSources({
      items: [
        { name: "Boots of Striding and Springing", source: "XDMG", rarity: "uncommon", reqAttune: true, modifySpeed: { static: { walk: 30 } } },
        { name: "Winged Boots", source: "XDMG", rarity: "uncommon", reqAttune: true, modifySpeed: { static: { fly: 30 } } },
      ],
      variants: [{ name: "Ascendant Wave-Swept Weapon", type: "GV|AU", requires: [{ weapon: true }], inherits: {
        namePrefix: "Ascendant Wave-Swept ", source: "AU", rarity: "very rare", reqAttune: true, modifySpeed: { static: { fly: 30, swim: 30 } },
      } }],
    }));
    const worn = (key: string, attuned: boolean) => {
      const item = find(speeds, key);
      const { modifiers } = projectItemEffects([{ rowId: "row", name: item.name, quantity: 1, equipped: false, copy: { attuned: attuned || undefined },
        rules: { effects: item.details.effects, requiresAttunement: true } }]);
      return speed({ walk: 25 }, itemSpeedReasons(modifiers, true)).modes;
    };
    expect(worn("named:boots of striding and springing|xdmg", true)).toEqual({ walk: 30 });
    expect(worn("named:boots of striding and springing|xdmg", false)).toEqual({ walk: 25 });
    expect(worn("specific:ascendant wave-swept weapon|au>longsword|xphb", true)).toEqual({ walk: 25, fly: 30, swim: 30 });
    expect(find(speeds, "named:winged boots|xdmg").details.effects).toBeUndefined();
  });
});

describe("item spells cost and roll what the book prints", () => {
  const plan = buildItemImportPlan(itemSources({
    items: [
      { name: "Chime of Exile", source: "VEoR", attachedSpells: { daily: { "1e": ["banishment"] } } },
      { name: "Circlet of Blasting", source: "XDMG", attachedSpells: { daily: { "1e": ["scorching ray|xphb"] } } },
      { name: "Wand of Winter", source: "HotDQ", charges: 7, recharge: "dawn",
        attachedSpells: { will: ["ray of frost"], charges: { 3: ["sleet storm"], 4: ["ice storm"] } } },
      { name: "Staff of the Rooted Hills", source: "BGG", attachedSpells: { daily: { 1: ["hold person", "speak with plants"] } } },
      { name: "Staff of Healing", source: "XDMG", charges: 10, recharge: "dawn",
        attachedSpells: { will: ["cure wounds|xphb"], charges: { 2: ["lesser restoration|xphb"] } } },
      { name: "Staff of Power", source: "XDMG", charges: 20, recharge: "dawn",
        attachedSpells: { charges: { 5: ["cone of cold|xphb", "fireball|xphb"] } } },
      { name: "Rod of Hellish Flames", source: "BMT", attachedSpells: { daily: { "1e": ["hellish rebuke"] } } },
      { name: "Wand of Wonder", source: "XDMG", charges: 7, recharge: "dawn", attachedSpells: { charges: { 1: ["darkness|xphb", "fireball|xphb"] } } },
      { name: "Docent", source: "ERLW", attachedSpells: { will: ["detect magic"] } },
      { name: "The Infernal Machine of Lum the Mad", source: "IMR",
        attachedSpells: { will: ["wish"], daily: { "1e": ["conjure animals"] } } },
    ].map(item => ({ rarity: "rare", reqAttune: true, ...item })),
    groups: [],
    variants: [],
  }));
  /** The item's spells on the sheet of a wearer with +7 to hit and save DC 15. */
  const cast = (key: string) => {
    const { name, details } = find(plan, key);
    const { spells } = projectItemEffects([{ name, rowId: "row", quantity: 1, copy: { attuned: true }, rules: { effects: details.effects, requiresAttunement: true } }]);
    return itemSpellSources(spells, { attack: 7, dc: 15, modifier: 4 }).flatMap(source => source.spells);
  };
  const dawn = (uses: number) => ({ kind: "perRest", uses, rest: "dawn" });
  const charge = (amount: number) => ({ kind: "charges", amount });

  test("a printed save DC or attack bonus goes with the spell that rolls it", () => {
    expect(cast("named:chime of exile|veor")).toEqual([
      { name: "banishment", saveDc: 20, cost: dawn(1), poolId: "item:row:banishment" },
    ]);
    expect(cast("named:circlet of blasting|xdmg")).toEqual([
      { name: "scorching ray", source: "XPHB", attackBonus: 5, cost: dawn(1), poolId: "item:row:scorching ray" },
    ]);
    expect(cast("named:wand of winter|hotdq")).toEqual([
      { name: "ray of frost", attackBonus: 5, cost: { kind: "atWill" } },
      { name: "sleet storm", saveDc: 15, cost: charge(3) },
      { name: "ice storm", saveDc: 15, cost: charge(4) },
    ]);
  });

  test("spells that share one use spend one charge the item regains at its printed time", () => {
    expect(cast("named:staff of the rooted hills|bgg")).toEqual([
      { name: "hold person", saveDc: 12, cost: charge(1) },
      { name: "speak with plants", cost: charge(1) },
    ]);
    expect(find(plan, "named:staff of the rooted hills|bgg").details).toMatchObject({ charges: 1, recharge: "dawn" });
  });

  test("a printed level or charge cost replaces the upstream one, and only for its own spell", () => {
    expect(cast("named:staff of healing|xdmg")).toMatchObject([
      { name: "cure wounds", cost: charge(1) }, { name: "lesser restoration", cost: charge(2) },
    ]);
    expect(cast("named:staff of power|xdmg")).toEqual([
      { name: "cone of cold", source: "XPHB", cost: charge(5) }, { name: "fireball", source: "XPHB", level: 5, cost: charge(5) },
    ]);
    expect(cast("named:rod of hellish flames|bmt")).toMatchObject([{ name: "hellish rebuke", level: 4, saveDc: 16, cost: dawn(1) }]);
  });

  test("a spell the wearer cannot choose to cast is listed on the item but never offered", () => {
    expect(cast("named:wand of wonder|xdmg")).toEqual([]);
    expect(find(plan, "named:wand of wonder|xdmg").details).toMatchObject({ charges: 7, spells: [{ name: "darkness" }, { name: "fireball" }] });
    expect(cast("named:docent|erlw")).toEqual([]);
    expect(find(plan, "named:docent|erlw").details.spells).toMatchObject([{ name: "detect magic" }]);
    expect(cast("named:the infernal machine of lum the mad|imr")).toMatchObject([{ name: "conjure animals", cost: dawn(1) }]);
    expect(find(plan, "named:the infernal machine of lum the mad|imr").details.spells).toMatchObject([{ name: "wish" }, { name: "conjure animals" }]);
  });
});

test("a Loadstone in the pack asks about its curse without automatically slowing its carrier", () => {
  const stone = find(buildItemImportPlan(itemSources({ items: [{ name: "Loadstone", source: "TftYP", rarity: "rare" }] })), "named:loadstone|tftyp");
  const { modifiers } = projectItemEffects([{ rowId: "stone", name: stone.name, quantity: 1, equipped: false, rules: { effects: stone.details.effects } }]);
  const { modes, card } = speed({ walk: 30 }, itemSpeedReasons(modifiers, false));
  expect(modes.walk).toBe(30);
  expect(card.calls).toEqual([{ source: "Loadstone", text: "Speed −5 ft, cursed" }]);
});

test("a limited, a transferred and a secret part never count as an item's own standing bonus", () => {
  const bare = (name: string, source: string, rest: object = {}) => ({ name, source, type: "W", rarity: "uncommon", reqAttune: true, ...rest });
  const plan = buildItemImportPlan(itemSources({
    items: [
      bare("Uncommon Glamerweave", "ERLW"), bare("Scorpion Armor", "ToA"), bare("Shield of the Silver Dragon", "CoS"),
      bare("Pennant of the Vind Rune", "SKT"), bare("Opal of the Ild Rune", "SKT", { resist: ["cold"] }),
      bare("Stone of Ill Luck", "TftYP", { bonusSavingThrow: "-2", bonusAbilityCheck: "-2" }),
    ],
    variants: [{ name: "Bloodshed Blade", type: "GV|XDMG", requires: [{ sword: true }], inherits: { nameSuffix: " of Bloodshed", source: "BGG", rarity: "rare", reqAttune: true, bonusWeaponDamage: "+1" } }],
  }));
  const effects = (key: string) => find(plan, key).details.effects ?? [];
  const awake = "while not incapacitated";
  expect(effects("named:uncommon glamerweave|erlw")).toEqual([
    { kind: "add", to: "check", amount: { count: 1, sides: 4 }, only: { abilities: ["cha"], skills: ["performance", "persuasion"] }, when: "once until dawn" },
  ]);
  expect(effects("named:scorpion armor|toa")).toEqual([{ kind: "add", to: "initiative", amount: 5, when: awake }]);
  expect(effects("named:shield of the silver dragon|cos")).toEqual([{ kind: "add", to: "initiative", amount: 2, when: awake }]);
  // What the thing made from it does is not what it does.
  expect(effects("named:pennant of the vind rune|skt")).toEqual([]);
  expect(effects("named:opal of the ild rune|skt")).toEqual([{ kind: "defense", mode: "resist", value: "cold" }]);
  // The bearer reads a bonus. The GM applies the penalty.
  expect(effects("named:stone of ill luck|tftyp")).toEqual([{ kind: "add", to: "save", amount: 1 }, { kind: "add", to: "check", amount: 1 }]);
  for (const key of ["family:bloodshed blade|bgg", "specific:bloodshed blade|bgg>longsword|xphb"])
    expect(effects(key)).toEqual([{ kind: "add", to: "damage", amount: { of: "con", atLeast: 1 }, only: { with: ["this"] } }]);
});
