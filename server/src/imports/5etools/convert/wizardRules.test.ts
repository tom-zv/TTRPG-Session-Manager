import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcWithOptionMarks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { isWizard, wizardTradition } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data/class");

function imported(includeReprinted: boolean) {
  const plan = buildPcCatalogImportPlan({
    classFiles: ["class-wizard.json", "class-mage.json"].map(file => ({ file, data: JSON.parse(readFileSync(join(data, file), "utf8")) as unknown })),
    races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  }, createSourceFilter({ exclude: [], includeReprinted }));
  expect(plan.invalid).toEqual([]);
  return plan.rows;
}

describe.skipIf(!existsSync(data))("Wizard and Azeroth Mage from the pinned class files", () => {
  test("a Wizard prepares by class level, learns separately, and gains a school award at each later slot rank", () => {
    const rows = imported(false);
    const levels = [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 18, 19, 21, 22, 23, 24, 25];
    const wizard = rows.find(row => row.key === "class:wizard|xphb")!;
    const entry: PcClass = { id: "book" as PcClassId, level: 1, hitDie: 6, origin: { name: "Nara" }, rules: wizard.content.metadata };
    for (const [index, prepare] of levels.entries()) {
      const casting = classCasting({ ...entry, level: index + 1 });
      expect(casting.preparedLimit({ str: 0, dex: 0, con: 0, int: 1, wis: 0, cha: 0 })).toBe(prepare);
      expect(casting.maxSpellLevel).toBe(Math.min(9, 1 + Math.floor(index / 2)));
      expect(casting.book?.total).toBe(6 + index * 2);
      expect(casting.cantripLimit).toBe(index < 3 ? 3 : index < 9 ? 4 : 5);
    }
    const schools = rows.filter(row => row.kind === "subclass" && row.content.choices.some(c => c.kind === "spell" && c.destination === "book"));
    expect(schools).toHaveLength(9);
    for (const row of schools) {
      const grants = row.content.choices.flatMap(c => c.kind === "spell" && c.destination === "book" ? [c] : []);
      expect(grants.map(c => [c.level, c.count, c.filter.levels?.at(-1)])).toEqual([
        [3, 2, 2], [5, 1, 3], [7, 1, 4], [9, 1, 5], [11, 1, 6], [13, 1, 7], [15, 1, 8], [17, 1, 9],
      ]);
    }
  });

  test("only the revised class and its compatible traditions gain actions, even with every prior printing present", () => {
    const rows = imported(true);
    const owned = (key: string, origin: PcCatalogOptionDetail["origin"] = "imported") => {
      const { kind, name, source, content: { metadata } } = rows.find(row => row.key === key)!;
      return pcWithOptionMarks({ name: "Renamed" }, { id: 1, kind, name, source, origin, metadata, sections: [], choices: [], references: [] });
    };
    const entry: PcClass = { id: "w" as PcClassId, level: 3, hitDie: 6, origin: owned("class:wizard|xphb") };
    expect(isWizard(entry)).toBe(true);
    expect(isWizard({ ...entry, origin: owned("class:mage|wow") })).toBe(true);
    expect(isWizard({ ...entry, origin: owned("class:wizard|phb") })).toBe(false);
    expect(isWizard({ ...entry, origin: owned("class:wizard|xphb", "homebrew") })).toBe(false);
    const traditions = rows.flatMap(row => row.kind === "subclass" ? wizardTradition({ ...entry, subclass: owned(row.key) }) ?? [] : []);
    expect(traditions.sort()).toEqual([
      "abjurer", "bladesinger", "chronurgy", "conjurer", "diviner", "enchanter", "evoker", "evoker",
      "graviturgy", "illusionist", "necromancer", "scribes", "transmuter", "war",
    ]);
    expect(wizardTradition({ ...entry, level: 2, subclass: owned("subclass:war|wizard|xphb|xge") })).toBeUndefined();
  });
});
