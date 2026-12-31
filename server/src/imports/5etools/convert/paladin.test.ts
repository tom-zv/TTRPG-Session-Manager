import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { PALADIN_GRANTS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { RUNE_WEAPONS } from "shared/domain/encounters/dnd5e/pcPaladin/deathKnight.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");
const read = (name: string): unknown => JSON.parse(readFileSync(join(data, name), "utf8"));

describe.skipIf(!existsSync(join(data, "class/class-paladin.json")))("Paladin printings", () => {
  const rows = () => buildPcCatalogImportPlan({
    classFiles: ["class/class-paladin.json", "class/class-deathknight.json"].map(file => ({ file, data: read(file) })),
    feats: read("feats.json"), optionalFeatures: read("optionalfeatures.json"), itemsBase: read("items-base.json"),
    races: { race: [] }, backgrounds: { background: [] },
  }, createSourceFilter({ exclude: [], includeReprinted: true })).rows;

  test("a rune can go on every printed melee weapon", () => {
    const table = read("items-base.json") as { baseitem: { source: string; name: string; type?: string; dmg1?: string; age?: string }[] };
    const melee = table.baseitem.filter(row => row.source === "XPHB" && row.type?.split("|")[0] === "M" && row.dmg1 && !row.age);
    expect([...RUNE_WEAPONS].sort()).toEqual(melee.map(row => row.name).sort());
  });

  test("every supported rule reaches an imported option, while earlier printings of the base class and superseded oaths stay separate", () => {
    const marked = rows().filter(row => row.content.metadata.paladin);
    expect(new Set(marked.map(row => row.content.metadata.paladin))).toEqual(new Set(PALADIN_GRANTS));
    expect(marked.filter(row => row.kind === "class").map(row => row.key).sort()).toEqual(["class:death knight|wow", "class:paladin|wow", "class:paladin|xphb"]);
    const retired = marked.filter(row => row.content.metadata.paladin === "supersededOath");
    expect(retired.map(row => row.source).sort()).toEqual(["PHB", "PHB", "PHB", "TCE"]);
    const oaths = marked.filter(row => row.kind === "subclass" && !retired.includes(row));
    expect(oaths.filter(row => row.key.includes("|xphb|"))).toHaveLength(11);
    expect(oaths.filter(row => row.key.includes("|paladin|wow|wow")).map(row => row.content.metadata.paladin)).toEqual(["devotion", "holy", "vengeance"]);
    for (const row of oaths) {
      const spells = row.content.metadata.spellSuggestions ?? [];
      expect(spells.filter(spell => spell.mode === "prepared" && spell.spellGrant?.levelBasis === "classLevel")
        .map(spell => spell.level)).toEqual(row.content.metadata.paladin === "ebon"
        ? [3, 5, 9, 13, 17].flatMap(level => [level, level, level, level]) : row.source === "FRHoF"
        ? [3, 3, 3, 5, 5, 9, 9, 13, 13, 17, 17] : [3, 3, 5, 5, 9, 9, 13, 13, 17, 17]);
    }
    for (const row of marked) {
      const checked = validatePcCatalogOption({
        name: row.name, kind: row.kind, source: row.source, description: "Printed feature",
        metadata: row.content.metadata, choices: row.content.choices,
      });
      expect({ key: row.key, result: checked.ok || checked.issues }).toEqual({ key: row.key, result: true });
    }
  });

  test("the revised class asks for two weapon kinds, one style including Blessed Warrior, and the class's own prepared spells", () => {
    const all = rows();
    const main = all.find(row => row.key === "class:paladin|xphb")!;
    expect(main.content.choices).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "proficiency", mastery: true, level: 1, count: 2 }),
      expect.objectContaining({ kind: "feat", level: 2, count: 1, filter: { families: ["FS", "FS:P"] } }),
      expect.objectContaining({ kind: "feat", level: 19, count: 1 }),
    ]));
    expect(main.content.metadata).toMatchObject({
      spellcasting: { ability: "cha", roundUp: true, countByLevel: [2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15] },
      multiclassRequirements: [{ str: 13, cha: 13 }],
    });
    const blessed = all.find(row => row.key === "feat:blessed warrior|xphb")!;
    expect(blessed.content.choices).toMatchObject([{ kind: "spell", count: 2, filter: { levels: [0], classes: ["cleric"] } }]);
    expect(blessed.content.metadata.spellcastingAbility).toBe("cha");
    const arcane = all.find(row => row.key === "feat:arcane warrior|au")!;
    expect(arcane.content.choices).toMatchObject([
      { kind: "ability", values: [{ value: "int" }, { value: "wis" }, { value: "cha" }] },
      { kind: "spell", count: 2, filter: { levels: [0], classes: ["Wizard"] } },
    ]);
  });
});
