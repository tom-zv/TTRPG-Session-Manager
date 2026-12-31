import { describe, expect, test } from "vitest";
import type { PcCatalogItemPick, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { PcAttack, PcBuild, PcFeature, PcInventoryRow, PcOrigin } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { ownDefenses, resolvedDamageDefenses } from "./combat/damageDefenses.js";
import { isPcItemPick, pcItemPickMark, pcItemPickView } from "./pcItemPicks.js";
import { pcWithOptionMarks } from "./pcAcquire/marks.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import { pcExpertTools } from "./pcTraining.js";
import { validatePcBuildSave } from "./pcSheetValidation.js";

// The infusions of TCE p20-23 and the runes of p44-45, as the import reviews them.
const TEN = { amount: 1, raised: { level: 10, amount: 2 } };
const RULES = {
  defense: { bond: "infusion", items: ["armor", "shield"], bonus: { to: "armorClass", ...TEN } },
  weapon: { bond: "infusion", items: ["weapon"], bonus: { to: "weapon", ...TEN } },
  focus: { bond: "infusion", items: ["rodStaffWand"], attunement: true, bonus: { to: "spellAttack", ...TEN } },
  repeating: { bond: "infusion", items: ["ammunitionWeapon"], attunement: true, bonus: { to: "weapon", amount: 1 } },
  returning: { bond: "infusion", items: ["thrownWeapon"], bonus: { to: "weapon", amount: 1 } },
  propulsion: { bond: "infusion", items: ["armor"], attunement: true, speed: 5, attack: { name: "Gauntlets", count: 1, sides: 8, type: "force" } },
  fire: { bond: "rune", items: ["object"], toolExpertise: true },
  hill: { bond: "rune", items: ["object"], resistances: ["poison"] },
} satisfies Record<string, PcCatalogItemPick>;
type Rule = keyof typeof RULES;

const row = (rowId: string, category: string, effects?: ItemEffect[], more: Partial<PcInventoryRow> = {}): PcInventoryRow =>
  ({ rowId, name: rowId, quantity: 1, equipped: true, rules: { category, ...(effects ? { effects } : {}) }, ...more });
const mail = row("Chain Mail", "heavy armor", [{ kind: "armorClass", mode: "base", value: 16, dexCap: 0 }]);
const shield = row("Shield", "shield", [{ kind: "armorClass", mode: "bonus", value: 2 }]);
const arm = (rowId: string, category: string, properties: string[], effects?: ItemEffect[]) => row(rowId, category, undefined, {
  itemId: 1 + rowId.length,
  rules: { category, ...(effects ? { effects } : {}), weapon: { name: rowId, damage: { dice: "1d8", type: "piercing" }, weaponCategory: "martial", properties } },
});
const sword = arm("Longsword", "melee weapon", []);
const bow = arm("Longbow", "ranged weapon", ["Ammunition (arrow)"]);
const trident = arm("Trident", "melee weapon", ["Thrown"]);
const wand = row("Wand", "gear");
const typed: PcInventoryRow = { rowId: "typed", name: "Heirloom", quantity: 1, equipped: true };

const on = (rule: Rule, rowId?: string, more: Partial<PcFeature> = {}): PcFeature => ({
  id: `${rule}-${rowId}` as PcFeature["id"], name: rule, category: "class", choices: [], paragraphs: [], classId: "art" as PcFeature["classId"],
  source: { name: rule, catalogId: 1 + Object.keys(RULES).indexOf(rule), applied: [pcItemPickMark(RULES[rule])] }, ...(rowId ? { itemRowId: rowId } : {}), ...more,
});
const entity: DnD5eEntityDetails = {
  templateId: 1, name: "Vi", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 14, dex: 14, con: 10, int: 18, wis: 10, cha: 10 }, source: "homebrew", imported: false, locallyEdited: false,
};
/** An Artificer of this level, with levels of another class first when asked. */
function built(features: PcFeature[], level = 9, change: Partial<PcBuild> = {}, wizard = 0): PcBuild {
  const of = (id: string, levels: number) => ({ id, origin: { name: id, choices: [] }, level: levels, hitDie: 8 });
  return { ...initialPcBuild(entity), armor: { options: [], manual: null }, features,
    classes: [...(wizard ? [of("wiz", wizard)] : []), of("art", level)], ...change } as unknown as PcBuild;
}
const sheet = (build: PcBuild, rows: PcInventoryRow[]) => calculatePcSheet(entity, build, initialPcPlayState(), rows);
const ac = (features: PcFeature[], rows: PcInventoryRow[], level?: number, wizard?: number) => sheet(built(features, level, {}, wizard), rows).ac.total;
const suggested = (build: PcBuild, rows: PcInventoryRow[]) =>
  sheet(build, rows).suggestedAttacks.map(({ rollValue, damageValues }) => `+${rollValue} ${damageValues[0].expression}`);
const stored = (build: PcBuild, rows: PcInventoryRow[]) => sheet(build, rows).attacks.map(({ rollValue, damageValues }) => `+${rollValue} ${damageValues[0].expression}`);
/** The attack Gear's Add attack puts in the build. */
const added = (build: PcBuild, rows: PcInventoryRow[]): PcAttack =>
  sheet(build, rows).suggestedAttacks[0].stored;

describe("Armor Class", () => {
  test("+1 while the armor is worn, +2 from level 10 of the infusion's own class", () => {
    expect(ac([], [mail])).toBe(16);
    expect(ac([on("defense", "Chain Mail")], [mail])).toBe(17);
    expect(ac([on("defense", "Chain Mail")], [mail], 10)).toBe(18);
    expect(ac([on("defense", "Chain Mail")], [{ ...mail, equipped: false }])).toBe(12);
    // Character level 14, Artificer 9.
    expect(ac([on("defense", "Chain Mail")], [mail], 9, 5)).toBe(17);
    expect(ac([on("defense", "Chain Mail")], [mail], 10, 1)).toBe(18);
  });

  test("an infusion picked inside another feature follows that feature's class, and one with no class the only class there is", () => {
    const infuse = on("fire", undefined, { id: "infuse" as PcFeature["id"], source: { name: "Infuse Item" } });
    const loose = on("defense", "Chain Mail", { classId: undefined });
    const inside = { ...loose, from: { ref: "feature:infuse", choice: "infusions" } } as unknown as PcFeature;
    const gone = { ...loose, classId: "left" as PcFeature["classId"] };
    expect([ac([loose], [mail], 10), ac([loose], [mail], 9), ac([gone], [mail], 10)]).toEqual([18, 17, 17]);
    // Beside a second class nothing tells whose it is.
    expect([ac([loose], [mail], 10, 1), ac([infuse, inside], [mail], 10, 1)]).toEqual([17, 18]);
    const notes = (feature: PcFeature, wizard?: number) => pcItemPickView(built([infuse, feature], 10, {}, wizard), [mail], feature)!.notes;
    expect([notes(loose), notes(loose, 1), notes(inside, 1)]).toEqual([[], [expect.stringContaining("follows no class")], []]);
  });

  test("two infusions count on two items, and two copies of one count once on the same item", () => {
    const second = { id: "second" as PcFeature["id"] };
    expect(ac([on("defense", "Chain Mail"), on("defense", "Shield", second)], [mail, shield])).toBe(20);
    expect(ac([on("defense", "Chain Mail"), on("defense", "Chain Mail", second)], [mail, shield])).toBe(19);
  });

  test("no pick, a row that is gone, a removed feature and an item of another kind add nothing, and none is refused", () => {
    for (const features of [[on("defense")], [on("defense", "gone")], [], [on("defense", "Longsword")]]) {
      expect(ac(features, [mail, sword])).toBe(16);
      expect(validatePcBuildSave({ expectedRevision: 0, build: built(features) })).toMatchObject({ ok: true });
    }
    expect(pcItemPickView(built([on("defense", "gone")]), [mail], on("defense", "gone"))).toMatchObject({ rows: [{ name: "Chain Mail" }], counts: false, notes: [] });
  });
});

describe("attacks", () => {
  test("the bonus reaches the item's attack, also once added, and is not stored with it", () => {
    const plain = built([], 9), infused = built([on("weapon", "Longsword")], 9);
    expect([suggested(plain, [sword]), suggested(infused, [sword]), suggested(built([on("weapon", "Longsword")], 10), [sword])])
      .toEqual([["+6 1d8+2"], ["+7 1d8+3"], ["+8 1d8+4"]]);
    const attack = added(infused, [sword]);
    expect(attack).toEqual(added(plain, [sword]));
    expect(stored({ ...infused, attacks: [attack] }, [sword])).toEqual(["+7 1d8+3"]);
    expect(stored({ ...plain, attacks: [attack] }, [sword])).toEqual(["+6 1d8+2"]);
    expect(stored({ ...infused, attacks: [attack] }, [sword, bow])).toEqual(["+7 1d8+3"]);
    // Put away, an added attack reads as if the item were equipped now. A copy saved before that keeps to its own numbers.
    expect(stored({ ...infused, attacks: [attack] }, [{ ...sword, equipped: false }])).toEqual(["+7 1d8+3"]);
    expect(stored({ ...infused, attacks: [{ ...attack, followsItem: undefined }] }, [{ ...sword, equipped: false }])).toEqual(["+6 1d8+2"]);
  });

  test("a typed attack total wins", () => {
    const infused = built([on("weapon", "Longsword")]);
    const attack = { ...added(infused, [sword]), roll: { kind: "attack", ability: "str", proficient: true, override: 11 } } satisfies PcAttack;
    expect(stored({ ...infused, attacks: [attack] }, [sword])).toEqual(["+11 1d8+3"]);
  });

  test("Improved Pact Weapon adds nothing beside an infusion", () => {
    const pact: PcFeature = { ...on("fire"), id: "pact" as PcFeature["id"], source: { name: "pact", applied: ["effect.weapon=improvedPactWeapon", "effect.weapon=pactBlade2014"] } };
    const base = built([pact]);
    const attack = added(base, [sword]);
    const marked = (features: PcFeature[]) => stored(built(features, 9, { attacks: [attack], pactWeaponId: attack.id }), [sword]);
    expect([stored(built([pact], 9, { attacks: [attack] }), [sword]), marked([pact]), marked([pact, on("weapon", "Longsword")])])
      .toEqual([["+6 1d8+2"], ["+7 1d8+3"], ["+7 1d8+3"]]);
    // The same while the item's own rules cannot be read.
    const unread = built([pact, on("weapon", "Longsword")], 9, { attacks: [attack], pactWeaponId: attack.id });
    expect(stored(unread, [{ ...sword, rules: undefined }])).toEqual(["+7 1d8+3"]);
  });

  test("an infused weapon is magic for a Battle Smith's Intelligence", () => {
    const ready: PcFeature = { ...on("fire"), id: "ready" as PcFeature["id"], source: { name: "ready", applied: ["effect.weapon=magicIntelligence"] } };
    expect(suggested(built([ready]), [sword])).toEqual(["+6 1d8+2"]);
    const infused = built([ready, on("weapon", "Longsword")]);
    expect(suggested(infused, [sword])).toEqual(["+9 1d8+5"]);
    expect(stored({ ...infused, attacks: [added(infused, [sword])] }, [sword])).toEqual(["+9 1d8+5"]);
  });

  test("spell attacks rise with a focus in hand, the save DC does not", () => {
    const spellSources = [{ id: "own", classId: "art", origin: { name: "Artificer" }, ability: "int",
      spells: [{ id: "bolt", name: "Bolt", source: "TST", level: 0, availability: "learned" }] }] as unknown as PcBuild["spellSources"];
    const cast = (features: PcFeature[], rows: PcInventoryRow[]) => sheet(built(features, 9, { spellSources }), rows).spells.map(({ attack, dc }) => [attack, dc]);
    expect(cast([], [wand])).toEqual([[8, 16]]);
    expect(cast([on("focus", "Wand")], [wand])).toEqual([[9, 16]]);
    expect(cast([on("focus", "Wand")], [{ ...wand, equipped: false }])).toEqual([[8, 16]]);
  });

  test("propulsion armor gives its speed and gauntlets only while worn", () => {
    const of = (rows: PcInventoryRow[]) => {
      const { speeds, attacks } = sheet(built([on("propulsion", "Chain Mail")]), rows);
      return [speeds.walk, attacks.map(({ name, rollValue, damageValues }) => `${name} +${rollValue} ${damageValues[0].expression}`)];
    };
    expect(of([mail])).toEqual([35, ["Gauntlets +6 1d8+2"]]);
    expect(of([{ ...mail, equipped: false }])).toEqual([30, []]);
  });
});

describe("runes", () => {
  test("Hill Rune resists poison on the sheet and in the damage preview while the object is in Gear, worn or not", () => {
    const build = built([on("hill", "typed")]);
    const held = { ...typed, equipped: false };
    expect(resolvedDamageDefenses(ownDefenses({}, [held], build))).toEqual([{ damageType: "poison", kind: "resistance", sources: [held.name] }]);
    expect(resolvedDamageDefenses(ownDefenses({}, [], build))).toEqual([]);
    expect(sheet(build, [held]).itemModifiers).toMatchObject([{ rowId: "typed", effect: { kind: "defense", mode: "resist", value: "poison" } }]);
  });

  test("Fire Rune doubles proficiency with a tool the character has, and nothing else", () => {
    const build = built([on("fire", "typed")], 9, { training: { ...initialPcBuild(entity).training, tools: ["Smith's Tools"] } });
    expect([pcExpertTools(build, [{ ...typed, equipped: false }]), pcExpertTools(build, [])].map(tools => [...tools])).toEqual([["Smith's Tools"], []]);
  });
});

describe("the choice", () => {
  const names = (rule: Rule, rows: PcInventoryRow[]) => pcItemPickView(built([on(rule)]), rows, on(rule))!.rows.map(({ name }) => name);

  test("lists the rows the rule allows, and a typed row whose kind is unknown", () => {
    const rows = [mail, shield, sword, bow, trident, wand, typed, row("Rope", "gear")];
    expect(names("defense", rows)).toEqual(["Chain Mail", "Shield", "Heirloom"]);
    expect(names("weapon", rows)).toEqual(["Longsword", "Longbow", "Trident", "Heirloom"]);
    expect(names("repeating", rows)).toEqual(["Longbow", "Heirloom"]);
    expect(names("returning", rows)).toEqual(["Trident", "Heirloom"]);
    expect(names("focus", rows)).toEqual(["Wand", "Heirloom"]);
    expect(names("hill", rows)).toHaveLength(8);
  });

  test("marks an item another infusion is on, or that is magic, and still offers it", () => {
    const magic = { ...mail, itemId: 4, item: { id: 4, name: "Chain Mail", rarity: "rare", hidden: false } } as unknown as PcInventoryRow;
    const build = built([on("propulsion", "Chain Mail"), on("defense"), on("hill", "Chain Mail")]);
    expect(pcItemPickView(build, [magic], on("defense"))!.rows).toEqual([{ rowId: "Chain Mail", name: "Chain Mail", bears: ["propulsion"], magic: true }]);
  });
});

test("an Update replaces the rule a feature holds, and takes it away when the option has none", () => {
  const option = (itemPick?: PcCatalogItemPick) => ({ id: 1, kind: "optionalFeature", name: "Rule", metadata: { ...(itemPick ? { itemPick } : {}) }, choices: [] }) as unknown as PcCatalogOptionDetail;
  const held = pcWithOptionMarks({ name: "Rule", catalogId: 1 } as PcOrigin, option(RULES.returning));
  const updated = pcWithOptionMarks(held, option(RULES.weapon));
  expect([held, updated, pcWithOptionMarks(updated, option())].map(({ applied }) => applied ?? [])).toEqual([[pcItemPickMark(RULES.returning)], [pcItemPickMark(RULES.weapon)], []]);
});

test("a rule with an unknown kind, field or amount is no rule", () => {
  for (const rule of Object.values(RULES)) expect(isPcItemPick(rule)).toBe(true);
  for (const wrong of [{ bond: "infusion", items: ["boat"] }, { bond: "rune", items: [] }, { bond: "rune", items: ["object"], extra: 1 },
    { bond: "infusion", items: ["armor"], bonus: { to: "armorClass", amount: 0 } }]) expect(isPcItemPick(wrong)).toBe(false);
});
