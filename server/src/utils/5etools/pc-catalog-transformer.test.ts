import { describe, expect, test } from "vitest";
import { pcCatalogFixtureInputs } from "../../../tests/fixtures/5eToolsPcCatalog.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-transformer.js";
import { createSourceFilter } from "./source-filter.js";

const plan2024 = () => buildPcCatalogImportPlan(pcCatalogFixtureInputs(), createSourceFilter({ only: ["XPHB"] }));

function byName(rows: PcCatalogImportRow[], name: string, kind?: PcCatalogImportRow["kind"]) {
  const row = rows.find(row => row.name === name && (kind === undefined || row.kind === kind));
  if (!row) throw new Error(`Missing option ${name}`);
  return row;
}

describe("PC option import planning", () => {
  test("finds the exact features in authored order across same-name levels and nested entries", () => {
    const { rows, invalid, unresolved } = plan2024();
    expect(invalid).toEqual([]);
    const actions = rows.filter(row => row.name === "Action Surge");
    expect(actions.map(row => row.level)).toEqual([2, 17]);
    const fighter = byName(rows, "Fighter");
    expect(fighter.references.map(ref => ref.level)).toEqual([2, 3, 17, 19]);
    expect(fighter.references[0].target.key).toBe(actions[0].key);
    expect(fighter.references[1].grantsSubclass).toBe(true);
    expect(fighter.references[2].target.key).toBe(actions[1].key);
    expect(unresolved).toContainEqual(expect.objectContaining({ message: expect.stringContaining(fighter.references[3].target.key) }));
    const champion = byName(rows, "Champion", "subclass");
    const feature = byName(rows, "Champion", "subclassFeature");
    const child = byName(rows, "Improved Critical");
    expect(champion).toMatchObject({ level: 3, references: expect.arrayContaining([expect.objectContaining({ target: { kind: feature.kind, key: feature.key } })]) });
    expect(feature.references.find(ref => ref.relation === "feature")?.target.key).toBe(child.key);
    expect(feature.content.sections).toEqual([{ text: "Train for physical excellence." }]);
    expect(fighter.content.metadata).toMatchObject({ hitDie: { count: 1, faces: 10 }, savingThrows: ["str", "con"], multiclassProficiencies: expect.arrayContaining([expect.objectContaining({ value: "light" })]) });
  });

  test("retains authored variants, fixed grants, and supported ability, spell and family choices", () => {
    const { rows, unsupported } = plan2024();
    const elf = byName(rows, "Elf", "species");
    const drow = byName(rows, "Elf – Drow Lineage");
    expect(drow.content.metadata).toMatchObject({ senses: { darkvision: 120 }, spellSuggestions: [expect.objectContaining({ name: "dancing lights", source: "xphb", level: 1 })] });
    expect(drow.content.sections).toContainEqual({ title: "Darkvision", text: "Darkvision to 120 feet." });
    expect(drow.references[0].target.key).toBe(elf.key);
    expect(byName(rows, "Moon Elf").content).toMatchObject({
      metadata: { speeds: { walk: 30 } }, sections: [{ title: "Pale Vision", text: "Vision under moonlight." }],
    });
    const acolyte = byName(rows, "Acolyte");
    const magicInitiate = byName(rows, "Magic Initiate – Cleric");
    expect(acolyte.content.metadata).toMatchObject({
      proficiencies: expect.arrayContaining(["insight", "religion", "calligrapher's supplies"].map(value => expect.objectContaining({ value }))),
      equipmentSuggestions: [expect.objectContaining({ name: "holy symbol", source: "xphb" })],
    });
    expect(acolyte.content.metadata.proficiencies).toContainEqual(expect.objectContaining({ label: "Calligrapher's Supplies" }));
    expect(acolyte.references).toContainEqual(expect.objectContaining({ relation: "grant", target: { kind: "feat", key: magicInitiate.key } }));
    expect(acolyte.content.choices).toContainEqual(expect.objectContaining({ kind: "weightedAbility", distributions: [[2, 1], [1, 1, 1]] }));
    expect(magicInitiate.content.sections).toContainEqual({ title: "Cantrips", text: "Choose from the Cleric list." });
    expect(magicInitiate.content.choices.filter(choice => choice.kind === "spell")).toMatchObject([
      { count: 2, filter: { levels: [0], classes: ["Cleric"] } },
      { count: 1, filter: { levels: [1], classes: ["Cleric"] } },
    ]);
    expect(byName(rows, "Human").content.choices).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "feat", filter: { families: ["O"] } }),
      expect.objectContaining({ kind: "skill", count: 1, values: expect.arrayContaining([expect.objectContaining({ value: "survival" })]) }),
    ]));
    expect(byName(rows, "Battle Master").content.choices).toContainEqual(expect.objectContaining({ kind: "optionalFeature", level: 7, count: 2, filter: { families: ["MV:B"] } }));
    const blast = byName(rows, "Agonizing Blast");
    expect(blast).toMatchObject({ families: ["EI"], level: 2 });
    expect(blast.content.prerequisites?.[0].text).toContain("Warlock level 2+");
    expect(blast.content.choices).toContainEqual(expect.objectContaining({ kind: "spell", filter: { classes: ["Warlock"], damageTypes: ["force", "fire"], levels: [0], known: true } }));
    expect(blast.content.sections.map(section => section.text)).toContain("Apply the bonus to the spell you chose.");
    expect(unsupported).toContainEqual(expect.objectContaining({ label: blast.key, message: expect.stringContaining("@fancytag") }));
  });

  test("keeps class and subclass prerequisite text when the source is unspecified", () => {
    const inputs = pcCatalogFixtureInputs();
    const inputsWithPrerequisites = {
      ...inputs,
      optionalFeatures: {
        optionalfeature: [{
          name: "Combat Training", source: "XPHB",
          prerequisite: [
            { level: { level: 5, class: { name: "Warlock" } } },
            { level: { level: 7, class: { name: "Fighter", source: "XPHB" }, subclass: { name: "Champion" } } },
            { level: { level: 9, class: { name: "Fighter", source: "XPHB" }, subclass: { name: "Champion", source: "XPHB" } } },
          ],
        }],
      },
    };
    const { rows } = buildPcCatalogImportPlan(inputsWithPrerequisites);
    const training = byName(rows, "Combat Training");
    expect(training.content.prerequisites?.map(({ text }) => text)).toEqual([
      "Warlock level 5+", "Champion Fighter level 7+", "Champion Fighter level 9+",
    ]);
    expect(training.references.map(({ target }) => target.key)).toEqual([
      "class:fighter|xphb", "subclass:champion|fighter|xphb|xphb",
    ]);
  });

  test("filters reprints by the compound target's source and honors tagged cross-kind reprints", () => {
    const withSources = (...only: string[]) => buildPcCatalogImportPlan(pcCatalogFixtureInputs(), createSourceFilter({ only, exclude: [] }));
    expect(withSources("SCAG", "XPHB").rows.some(row => row.name === "Purple Dragon Knight")).toBe(true);
    expect(withSources("SCAG", "FRHoF").rows.some(row => row.name === "Purple Dragon Knight")).toBe(false);
    expect(withSources("PHB", "XPHB").rows.filter(row => row.name === "Archery").map(row => row.kind)).toEqual(["feat"]);
    const both = buildPcCatalogImportPlan(pcCatalogFixtureInputs(), createSourceFilter({ only: ["PHB", "XPHB"], exclude: [], includeReprinted: true }));
    expect(both.rows.filter(row => row.name === "Alert").map(row => [row.source, row.edition])).toEqual([["XPHB", "2024"], ["PHB", "2014"]]);
  });

  test("cascades parent exclusion to structural child features and drops PHB subclass twins when an XPHB twin is kept", () => {
    const inputs = pcCatalogFixtureInputs();
    const withTwins = {
      ...inputs,
      classFiles: [
        ...inputs.classFiles,
        {
          file: "class/class-warlock-extra.json",
          data: {
            class: [
              { name: "Warlock", source: "PHB", hd: { number: 1, faces: 8 } },
              { name: "Warlock", source: "XPHB", hd: { number: 1, faces: 8 } },
            ],
            subclass: [
              { name: "The Hexblade", shortName: "Hexblade", source: "XGE", className: "Warlock", classSource: "PHB" },
              { name: "The Hexblade", shortName: "Hexblade", source: "XGE", className: "Warlock", classSource: "XPHB" },
            ],
            subclassFeature: [
              { name: "Hexblade's Curse", source: "XGE", className: "Warlock", classSource: "PHB", subclassShortName: "Hexblade", subclassSource: "XGE", level: 1, entries: ["2014 version."] },
              { name: "Hexblade's Curse", source: "XGE", className: "Warlock", classSource: "XPHB", subclassShortName: "Hexblade", subclassSource: "XGE", level: 3, entries: ["2024 version."] },
            ],
          },
        },
      ],
    };
    const plan = buildPcCatalogImportPlan(withTwins, createSourceFilter({}));
    const hexblades = plan.rows.filter(row => row.kind === "subclass" && row.name === "The Hexblade");
    expect(hexblades.map(row => row.key)).toEqual(["subclass:hexblade|warlock|xphb|xge"]);
    const curses = plan.rows.filter(row => row.kind === "subclassFeature" && row.name === "Hexblade's Curse");
    expect(curses.map(row => row.key)).toEqual(["subclassFeature:hexblade's curse|warlock|xphb|hexblade|xge|3|xge"]);
  });
});
