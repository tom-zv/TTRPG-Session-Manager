import { describe, expect, test } from "vitest";
import type { PcCatalogEquipmentSuggestion, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { goldAlternative, hasStartingPackage, startingBundle, type StartingOwner } from "./packages.js";
import { TRINKETS } from "./trinkets.js";

function makeOwner(name: string, entries: PcCatalogEquipmentSuggestion[], changes: Partial<PcCatalogOptionDetail> = {}, training?: string): StartingOwner {
  const option: PcCatalogOptionDetail = {
    id: 1, name, source: "XPHB", kind: "background", edition: "2024", origin: "imported", revision: 1, choices: [], sections: [], references: [],
    metadata: { equipmentSuggestions: entries }, ...changes,
  };
  return { part: option.kind === "background" ? "background" : "firstClass", option, origin: {
    catalogId: 1, name, choices: training ? [{ key: "tool-1", selections: [{ key: "tool", label: training }] }] : [],
  } };
}
const item = (name: string, displayName?: string) => ({ name, displayName, source: "xphb", group: "A" });
const coins = (label: string, group = "A") => ({ label, kind: "text" as const, group });
const gear = (owner: StartingOwner) => startingBundle(owner, "equipment");

describe("starting packages", () => {
  test("Bard can take any instrument before or after choosing proficiencies", () => {
    for (const training of [undefined, "Lute"]) {
      const owner = makeOwner("Bard", [coins("Musical instrument")], { kind: "class" }, training);
      const { blocked, questions: [question] } = gear(owner);
      expect(blocked).toBeUndefined();
      expect(question.values).toHaveLength(23);
      expect(startingBundle(owner, "equipment", [{ key: question.key, value: "Cittern" }]).items)
        .toEqual([{ name: "Cittern", quantity: 1, link: { name: "Cittern", source: "FRHoF" } }]);
    }
  });

  test.each([["Acolyte", "prayers"], ["Hermit", "philosophy"], ["Sage", "history"]])(
    "%s keeps the printed subject and links the ordinary Book", (name, subject) => {
      const owner = makeOwner(name, [item("book", name === "Acolyte" ? "Book (Prayers)" : undefined)]);
      expect(gear(owner).items).toEqual([{ name: `Book (${subject})`, quantity: 1, link: { name: "Book", source: "xphb" } }]);
    },
  );

  test("Monk follows its own saved proficiency, even if another tool is in the character's training", () => {
    const entries = [item("spear"), { ...item("dagger"), quantity: 5 }, coins("Musical instrument or Artisan's tools"), coins("11 GP"), coins("50 GP", "B")];
    expect(gear(makeOwner("Monk", entries, { kind: "class" })).blocked).toMatch(/tool proficiency/i);
    for (const [selected, source] of [["Flute", "XPHB"], ["Woodcarver's Tools", "XPHB"], ["Cittern", "FRHoF"], ["Yarting", "FRHoF"], ["Zulkoon", "SCAG"]]) {
      const owner = makeOwner("Monk", entries, { kind: "class" }, selected);
      expect(gear(owner)).toMatchObject({ questions: [], coins: { gp: 11 }, items: [
        { name: "Spear" }, { name: "Dagger", quantity: 5 }, { name: selected, link: { name: selected, source } },
      ] });
    }
  });

  test("linked quarterstaff focuses use the correct tradition, and a Paladin chooses the Holy Symbol's form", () => {
    const staff = gear(makeOwner("Druid", [item("druidic focus")], { kind: "class" }));
    expect(staff.items[0]).toMatchObject({ name: "Druidic Focus (Quarterstaff)", link: { name: "Quarterstaff" } });
    const owner = makeOwner("Paladin", [{ ...item("javelin"), quantity: 6 }, item("holy symbol")], { kind: "class" });
    const { questions: [question] } = gear(owner);
    expect(question.values.map(row => row.label)).toEqual(["Amulet", "Emblem", "Reliquary"]);
    expect(startingBundle(owner, "equipment", [{ key: question.key, value: "Emblem" }]).items).toMatchObject([
      { name: "Javelin", quantity: 6 }, { name: "Emblem", link: { name: "Emblem" } },
    ]);
  });

  test.each(["Paladin", "Death Knight"])("WoW %s offers the Paladin package only with its official class", name => {
    expect(hasStartingPackage(name, "WoW")).toBe(true);
    expect(hasStartingPackage(name, "PHB")).toBe(false);
    expect(hasStartingPackage(name, undefined)).toBe(false);
  });

  test.each([["Fighter", "XPHB"], ["Warrior", "WoW"]])("a %s takes one of three whole packages, counts included", (name, source) => {
    expect(hasStartingPackage(name, source)).toBe(true);
    const owner = makeOwner(name, [
      { ...item("javelin"), quantity: 8 }, coins("4 GP"), item("arrows (20)"), coins("11 GP"), coins("155 GP", "C"),
    ].map((entry, at) => ({ ...entry, group: at < 2 ? "A" : at < 4 ? "B" : "C" })), { kind: "class", source });
    expect(goldAlternative(owner)).toBeUndefined();
    const [question] = gear(owner).questions;
    expect(question.values.map(row => row.label)).toEqual(["8 × Javelin, 4 GP", "Arrows (20), 11 GP", "155 GP"]);
    const take = (value: string) => startingBundle(owner, "equipment", [{ key: question.key, value }]);
    expect(take("A")).toMatchObject({ items: [{ name: "Javelin", quantity: 8 }], coins: { gp: 4 } });
    expect(take("B")).toMatchObject({ items: [{ name: "Arrow", quantity: 20, link: { name: "Arrow" } }], coins: { gp: 11 } });
    expect(take("C")).toMatchObject({ items: [], coins: { gp: 155 } });
  });

  test("a custom or older namesake has no package", () => {
    expect(hasStartingPackage("Fighter", "PHB")).toBe(false);
    expect(hasStartingPackage("Warrior", "XPHB")).toBe(false);
  });

  test("source-specific contents and quantities survive abbreviated or bundled catalog labels", () => {
    expect(gear(makeOwner("Scribe", [item("oil"), item("parchment")])).items).toMatchObject([
      { name: "Oil", quantity: 3 }, { name: "Parchment", quantity: 12 },
    ]);
    const tomb = gear(makeOwner("Mulhorandi Tomb Raider", [item("waterskin", "Waterskin 26 GP"), coins("50 GP", "B")], { source: "FRHoF" }));
    expect(tomb).toMatchObject({ items: [{ name: "Waterskin", quantity: 1 }], coins: { gp: 26 } });
    const wanderer = makeOwner("Mist Wanderer", [item("oil", "Oil (5 flasks)"), coins("30 GP", "a"), coins("50 GP", "b")], { source: "RHW" });
    expect(gear(wanderer)).toMatchObject({ items: [{ quantity: 5, name: "Oil" }], coins: { gp: 30 } });
    expect(goldAlternative(wanderer)).toEqual({ gp: 50 });
    const guard = makeOwner("Guard", [item("bolts (20)"), coins("Gaming set")], {}, "Dice Set");
    expect(gear(guard).items).toMatchObject([{ name: "Bolt", quantity: 20, link: { name: "Bolt" } }, { name: "Dice Set" }]);
    expect(gear(makeOwner("Wayfarer", [coins("Gaming set")])).questions[0].values).toHaveLength(4);
  });

  test("legacy packs disambiguate repeated a/b answers without parsing a keepsake's value as coins", () => {
    const owner = makeOwner("Athlete", [
      { ...item("club"), pack: 0, group: "a" }, { ...item("sling"), pack: 0, group: "b" },
      { ...coins("10 GP"), pack: 1, group: undefined },
      { ...coins("brooch (worth 20 GP)", "a"), pack: 2 }, { ...coins("medal", "b"), pack: 2 },
    ], { source: "MOT", edition: "2014" });
    const award = startingBundle(owner, "equipment", [{ key: "pack-0", value: "b" }, { key: "pack-2", value: "a" }]);
    expect(award.questions.map(row => row.selected)).toEqual(["b", "a"]);
    expect(award.items.map(row => row.name)).toEqual(["Sling", "brooch (worth 20 GP)"]);
    expect(award.coins).toEqual({ gp: 10 });
    expect(startingBundle(owner, "gold").blocked).toBeDefined();
  });

  test("one label per d100 result", () => {
    expect(TRINKETS).toHaveLength(100);
    expect(new Set(TRINKETS).size).toBe(100);
  });
});
