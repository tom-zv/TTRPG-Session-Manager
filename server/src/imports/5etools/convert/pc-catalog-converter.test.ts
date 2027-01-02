import { describe, expect, test } from "vitest";
import type { PcClass, PcClassId, PcFeature, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { PC_HIT_DICE, poolCapacity, spellcastingSlots } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcCostPools, pcWithFeatureMarks } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { refreshPcOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { recoverPcInitiative } from "shared/domain/encounters/dnd5e/pcInitiativeRecovery.js";
import { initialPcBuild, initialPcPlayState, pcActiveRecovery, pcCapacityContext, reconcilePcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcCatalogFixtureInputs } from "../../../../tests/fixtures/5eToolsPcCatalog.js";
import { pcBuilderGhostwiseInputs, pcBuilderRealInputs } from "../../../../tests/fixtures/5eToolsPcBuilder.js";
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter, type SourceFilter } from "./source-filter.js";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { pcSharedDailyListKey } from "shared/DTO/pcCatalog/spellGrants.js";
import { DAMAGE_TYPES } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { FEATURE_BENEFITS } from "./featureBenefits.js";
import {
  decodePcPrerequisites, evaluatePcPrerequisites, pcPrerequisiteContext, type PcPrerequisiteClass,
} from "shared/domain/encounters/dnd5e/pcPrerequisites.js";
import { pcSiblingNamedSpells } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";

const plan2024 = () => buildPcCatalogImportPlan(pcCatalogFixtureInputs(), createSourceFilter({ only: ["XPHB"] }));

function byName(rows: PcCatalogImportRow[], name: string, kind?: PcCatalogImportRow["kind"]) {
  const row = rows.find(row => row.name === name && (kind === undefined || row.kind === kind));
  if (!row) throw new Error(`Missing option ${name}`);
  return row;
}

describe("PC option import planning", () => {
  test("payment lookalikes warn without granting a cast or dropping unrelated spells", () => {
    const resource = { 1: ["darkness|xphb"] };
    const shadow = { ability: "wis", resourceName: "Focus Point", innate: { 3: { resource } } };
    for (const group of [
      { ...shadow, resourceName: "Ki" }, { ...shadow, ability: "int" }, { ...shadow, name: "Other" },
      { ...shadow, innate: { 4: { resource } } }, { ...shadow, prepared: shadow.innate, innate: {} },
      { ...shadow, innate: { 3: { resource: { 2: resource[1] } } } },
      { ...shadow, innate: { 3: { resource: { 1: [...resource[1], "silence|xphb"] } } } },
    ]) {
      const { rows, unsupported } = buildPcCatalogImportPlan({
        ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/test.json", data: {
          class: [{ name: "Monk", source: "XPHB" }, { name: "Warlock", source: "XPHB" }],
          subclass: [
            { name: "Shadow", shortName: "Shadow", className: "Monk", classSource: "XPHB", source: "XPHB",
              additionalSpells: [{ ...group, known: { 3: ["minor illusion|xphb#c"] } }] },
            { name: "Archfey", shortName: "Archfey", className: "Warlock", classSource: "XPHB", source: "XPHB",
              additionalSpells: [{ innate: { _: { daily: { cha: ["misty step|xphb"] } } }, prepared: { 5: ["misty step|xphb"] } }] },
          ],
        } }],
      }, createSourceFilter({ only: ["XPHB"] }));
      expect(byName(rows, "Shadow").content.metadata.spellSuggestions).toMatchObject([{ name: "minor illusion" }]);
      const prepared = byName(rows, "Archfey").content.metadata.spellSuggestions;
      expect(prepared).toMatchObject([{ name: "misty step", level: 5 }]);
      expect(prepared?.[0].spellGrant?.terms).toBeUndefined();
      expect(unsupported).toContainEqual(expect.objectContaining({ label: "subclass:shadow|monk|xphb|xphb", message: expect.stringContaining("resource") }));
      expect(unsupported).toContainEqual(expect.objectContaining({ label: "subclass:archfey|warlock|xphb|xphb", message: expect.stringContaining("daily") }));
    }
  });

  test("an Illusion school's Minor Illusion is one package and a different Wizard cantrip the other, in both printings", () => {
    const school = (name: string, shortName: string, source: string, known: object) => ({
      name, shortName, source, className: "Wizard", classSource: source, additionalSpells: [{ known }],
    });
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/test.json", data: {
        class: [{ name: "Wizard", source: "PHB" }, { name: "Wizard", source: "XPHB" }],
        subclass: [
          school("School of Illusion", "Illusion", "PHB", { 1: ["minor illusion#c"] }),
          school("Illusionist", "Illusionist", "XPHB", { 3: ["minor illusion|xphb#c", { choose: "level=0;1;2|class=Wizard|school=I" }] }),
        ],
      } }],
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    for (const [name, level] of [["School of Illusion", 1], ["Illusionist", 3]] as const) {
      const { metadata, choices } = byName(rows, name, "subclass").content;
      const branch = (alternativeId: string) => ({ groupId: "granted-cantrip", alternativeId });
      expect(metadata.groups).toMatchObject([{ id: "granted-cantrip", alternatives: [{ id: "spells-named-cantrip" }, { id: "spells-other-cantrip" }] }]);
      expect(metadata.spellSuggestions).toMatchObject([{ name: "minor illusion", level, spellGrant: { groupId: "spells-named-cantrip" } }]);
      const asked = choices.filter(choice => choice.kind === "spell" && choice.branch);
      expect(asked).toMatchObject([{ count: 1, mode: "known", filter: { levels: [0], classes: ["Wizard"] }, branch: branch("spells-other-cantrip") }]);
      // The pick is asked with the package, where the school arrives.
      expect(asked[0].level).toBeUndefined();
      const option = { metadata, choices: choices as PcCatalogChoice[] };
      expect([...pcSiblingNamedSpells(option, asked[0] as PcCatalogChoice)]).toEqual(["minor illusion"]);
      // The school's other picks stay outside both packages.
      expect(choices.filter(choice => !choice.branch)).toHaveLength(name === "Illusionist" ? 1 : 0);
    }
  });

  test("reviewed subclass spells retain their gates, costs and independent siblings on both parent classes", () => {
    const subclass = (name: string, className: string, source: string, group: object) => ({
      name, shortName: name, className, classSource: className === "Shaman" ? "WoW" : className === "Artificer" ? "EFA" : "XPHB",
      source, additionalSpells: [group],
    });
    const spells = [
      subclass("Alchemist", "Artificer", "EFA", { innate: {
        9: { daily: { int: ["lesser restoration|xphb"] } }, 15: { daily: { 1: ["tasha's bubbling cauldron|xphb"] } },
      } }),
      subclass("Archfey", "Warlock", "XPHB", {
        prepared: { 3: ["sleep|xphb", "misty step|xphb"] }, innate: { _: { daily: { cha: ["misty step|xphb"] } } },
      }),
      subclass("Shadow", "Monk", "XPHB", { ability: "wis", resourceName: "Focus Point", known: { 3: ["minor illusion|xphb#c"] },
        innate: { 3: { resource: { 1: ["darkness|xphb"] } } } }),
      subclass("Shadow", "Sorcerer", "RHW", { resourceName: "Sorcery Point", innate: { 6: { resource: { 3: ["summon beast|xphb"] } } } }),
      subclass("Wild Heart", "Barbarian", "XPHB", { innate: {
        3: { ritual: ["beast sense|xphb", "speak with animals|xphb"] }, 10: { ritual: ["commune with nature|xphb"] },
      } }),
      subclass("Banneret", "Fighter", "FRHoF", { ability: "cha", innate: { 3: { ritual: ["comprehend languages|xphb"] } } }),
      subclass("Phantom", "Rogue", "RHW", { ability: "dex", innate: { 9: { rest: { 1: ["speak with dead|xphb"] } } } }),
      ...["Barbarian", "Shaman"].flatMap(parent => [
        subclass("Spiritual Guardian", parent, "WoW", { ability: "wis", innate: { 10: { rest: { 1: ["augury|xphb", "clairvoyance|xphb"] } } } }),
        subclass("Elements", parent, "WoW", { ability: "wis", resourceName: "Rage",
          innate: { 6: { resource: { 1: ["daylight|xphb", "water walk|xphb", "wind wall|xphb"] } } } }),
      ]),
    ];
    const classes = [...new Map(spells.map(({ className, classSource }) => [className, { name: className, source: classSource }])).values()];
    const { rows, invalid } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/test.json", data: { class: classes, subclass: spells } }],
    }, createSourceFilter({ exclude: [] }));
    expect(invalid).toEqual([]);
    const grants = (name: string, parent?: string) => rows.find(row => row.name === name && (!parent || row.key.includes(`|${parent}|`)))
      ?.content.metadata.spellSuggestions;
    const paid = (name: string, level: number, terms: object, withSlot = false) => ({
      name, level, mode: withSlot ? "prepared" : "innate", spellGrant: { groupId: "spells-1", levelBasis: "classLevel", terms, withSlot },
    });
    const ability = (stat: string) => ({ kind: "limited", per: "spell", recovery: "long", capacity: { kind: "ability", ability: stat } });
    expect(grants("Alchemist")).toMatchObject([
      paid("lesser restoration", 9, ability("int")),
      paid("tasha's bubbling cauldron", 15, { kind: "limited", capacity: { kind: "fixed", uses: 1 }, per: "spell", recovery: "long" }),
    ]);
    expect(grants("Archfey")).toMatchObject([
      { name: "sleep", mode: "prepared" }, paid("misty step", 3, ability("cha"), true),
    ]);
    expect(grants("Archfey")?.[0].spellGrant?.terms).toBeUndefined();
    expect(grants("Shadow", "monk")).toMatchObject([
      { name: "minor illusion", mode: "known" }, paid("darkness", 3, { kind: "resource", resourceKey: "focus-points", amount: 1 }),
    ]);
    expect(grants("Shadow", "sorcerer")).toMatchObject([paid("summon beast", 6, { kind: "resource", resourceKey: "sorcery-points", amount: 3 })]);
    const ritual = { kind: "ritual" };
    expect(grants("Wild Heart")).toMatchObject([paid("beast sense", 3, ritual), paid("speak with animals", 3, ritual), paid("commune with nature", 10, ritual)]);
    expect(byName(rows, "Wild Heart").content.metadata.spellGroups).toMatchObject([{ ability: "wis" }]);
    expect(grants("Banneret")).toMatchObject([paid("comprehend languages", 3, ritual)]);
    const rest = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, per: "spell", recovery: "short" };
    expect(grants("Phantom")).toMatchObject([paid("speak with dead", 9, rest)]);
    for (const parent of ["barbarian", "shaman"]) {
      expect(grants("Spiritual Guardian", parent)).toMatchObject(["augury", "clairvoyance"].map(name =>
        paid(name, 10, { ...rest, per: "group", bucketId: "consult-the-spirits" })));
      expect(grants("Elements", parent)).toMatchObject(["daylight", "water walk", "wind wall"].map(name =>
        paid(name, 6, { kind: "resource", resourceKey: "rages", amount: 1 })));
    }
  });

  test("reviewed free casts follow each printed limit, and a changed upstream shape falls back", () => {
    const choose = { choose: ["int", "wis", "cha"] };
    const mark = (name: string, first: string[], third?: string) => ({
      name, source: "EFA", additionalSpells: [{ ability: choose, prepared: {
        _: { daily: { 1: first } }, ...(third ? { 3: { daily: { 1: [third] } } } : {}),
      }, expanded: { s1: ["sleep|xphb"] } }],
    });
    const subclass = (name: string, className: string, classSource: string, source: string, group: object) =>
      ({ name, shortName: name, className, classSource, source, additionalSpells: [group] });
    const consult = { innate: { 10: ["augury", "clairvoyance"] } };
    const inputs = (changed: boolean) => ({
      ...pcCatalogFixtureInputs(),
      feats: { feat: [
        { name: "Fey Teleportation", source: "XGE", additionalSpells: [{ ability: "int", innate: { _: { daily: { 1: ["misty step"] } } } }] },
        mark("Mark of Handling", ["animal friendship|xphb", "speak with animals|xphb"]),
        mark("Mark of Hospitality", ["purify food and drink|xphb", "unseen servant|xphb"], "calm emotions|xphb"),
        mark("Mark of Warding", ["alarm|xphb", "mage armor|xphb"], "arcane lock|xphb"),
      ].map(feat => changed ? { ...feat, additionalSpells: [{ ...feat.additionalSpells[0], resourceName: "Changed" }] } : feat) },
      races: { race: [{ name: "Genasi", source: "MPMM" }], subrace: [{
        name: "Earth", source: "MPMM", raceName: "Genasi", raceSource: "MPMM", additionalSpells: [{
          ability: choose, known: { 1: ["blade ward#c"] }, innate: { [changed ? 6 : 5]: ["pass without trace"] },
        }],
      }] },
      classFiles: [{ file: "class/test.json", data: {
        class: [{ name: "Barbarian", source: "PHB" }, { name: "Bard", source: "PHB" }, { name: "Bard", source: "XPHB" }],
        subclass: [
          subclass("Ancestral Guardian", "Barbarian", "PHB", "XGE", changed ? { innate: { 10: ["augury"] } } : consult),
          subclass("Glamour", "Bard", "PHB", "XGE", { innate: { 6: changed ? ["command", "sleep"] : ["command"] } }),
          subclass("Glamour", "Bard", "XPHB", "XPHB", {
            prepared: { 3: ["charm person|xphb"], 6: ["command|xphb"] }, innate: { 6: changed ? ["command"] : ["command|xphb"] },
          }),
        ],
      } }],
    });
    const convert = (changed: boolean) => buildPcCatalogImportPlan(inputs(changed), createSourceFilter({ exclude: [], includeReprinted: true }));
    const { rows, invalid } = convert(false);
    expect(invalid).toEqual([]);
    const spells = (key: string, from = rows) => from.find(row => row.key === key)!.content.metadata.spellSuggestions!
      .filter(spell => spell.mode !== "expanded");
    const free = (recovery: "short" | "long", withSlot: boolean, group?: string) => ({
      terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery, ...(group ? { per: "group", bucketId: group } : { per: "spell" }) },
      withSlot,
    });
    const paid = (key: string) => spells(key).map(spell => [spell.name, spell.mode, spell.level, spell.spellGrant?.terms && {
      terms: spell.spellGrant.terms, withSlot: spell.spellGrant.withSlot,
    }]);

    // XGE p. 74: once per Short or Long Rest. The text gives no slot casting.
    expect(paid("feat:fey teleportation|xge")).toEqual([["misty step", "innate", undefined, free("short", false)]]);
    // EFA pp. 39, 40, 42: each spell once per Long Rest, and with slots.
    const prepared = (name: string, level?: number) => [name, "prepared", level, free("long", true)];
    expect(paid("feat:mark of handling|efa")).toEqual([prepared("animal friendship"), prepared("speak with animals")]);
    expect(paid("feat:mark of hospitality|efa")).toEqual([prepared("calm emotions", 3), prepared("purify food and drink"), prepared("unseen servant")]);
    expect(paid("feat:mark of warding|efa")).toEqual([prepared("arcane lock", 3), prepared("alarm"), prepared("mage armor")]);
    // XGE p. 9: one use for either spell, per Short or Long Rest, with no slot.
    expect(paid("subclass:ancestral guardian|barbarian|phb|xge")).toEqual(
      ["augury", "clairvoyance"].map(name => [name, "innate", 10, free("short", false, "consult-the-spirits")]));
    // XGE p. 14 and XPHB p. 65: as often as they like while the mantle stands, whose own use is counted elsewhere. The 2024 Command is also always prepared, which is where its slots go.
    const mantled = { terms: { kind: "atWill" }, withSlot: false };
    expect(paid("subclass:glamour|bard|phb|xge")).toEqual([["command", "innate", 6, mantled]]);
    expect(paid("subclass:glamour|bard|xphb|xphb")).toEqual([
      ["command", "innate", 6, mantled], ["charm person", "prepared", 3, undefined], ["command", "prepared", 6, undefined],
    ]);
    // MPMM p. 17: from character level 5, once per Long Rest or with slots. The cantrip is unchanged.
    expect(paid("lineage:earth|genasi|mpmm|mpmm")).toEqual([
      ["blade ward", "known", 1, undefined], ["pass without trace", "innate", 5, free("long", true)],
    ]);

    const changed = convert(true).rows.filter(row => row.content.metadata.spellSuggestions);
    expect(changed.map(row => row.key)).toHaveLength(8);
    expect(changed.flatMap(row => row.content.metadata.spellSuggestions!).filter(spell => spell.spellGrant?.terms)).toEqual([]);
  });

  test("Crown of Spellfire has its own Long Rest use and restores it for the printed 5 Sorcery Points", () => {
    const convert = (amount: number) => buildPcCatalogImportPlan({
      classFiles: [{ file: "class/sorcerer.json", data: {
        class: [{ name: "Sorcerer", source: "XPHB", classTableGroups: [{ colLabels: ["Sorcery Points"], rows: [[2]] }] }],
        subclass: [{ name: "Spellfire Sorcery", shortName: "Spellfire", source: "FRHoF", className: "Sorcerer", classSource: "XPHB" }],
        subclassFeature: [{
          name: "Crown of Spellfire", source: "FRHoF", className: "Sorcerer", classSource: "XPHB", subclassShortName: "Spellfire",
          subclassSource: "FRHoF", level: 18, consumes: { name: "Sorcery Point", amount },
        }],
      } }],
      backgrounds: { background: [] }, races: { race: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [] }));
    const crown = (amount: number) => byName(convert(amount).rows, "Crown of Spellfire").content.metadata;
    expect(crown(7)).toMatchObject({
      consumes: [{ resourceKey: "sorcery-points", amount: 5 }],
      resources: [{ key: "crown-of-spellfire", label: "Crown of Spellfire", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] }],
    });
    expect(crown(6).consumes).toEqual([{ resourceKey: "sorcery-points", amount: 6 }]);
  });

  test("Forest Gnome and Dragonmark allow slots while only the revised Chain adds an action to Find Familiar", () => {
    const chain = { ability: "cha", innate: { _: { ritual: ["find familiar|xphb"] } } };
    const { rows, invalid } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(),
      races: { race: [{ name: "Gnome", source: "XPHB" }], subrace: [{
        name: "Gnome; Forest Gnome Lineage", raceName: "Gnome", raceSource: "XPHB", source: "XPHB",
        additionalSpells: [{ ability: { choose: ["int", "wis", "cha"] }, known: { 1: ["minor illusion|xphb#c"] },
          innate: { 1: { daily: { pb: ["speak with animals|xphb"] } } } }],
      }] },
      feats: { feat: [
        { name: "Aberrant Dragonmark", source: "EFA", additionalSpells: [{ ability: "con", known: { _: [{ choose: "level=0|class=Sorcerer" }] },
          prepared: { _: { rest: { 1: [{ choose: "level=1|class=Sorcerer" }] } } } }] },
        { name: "Strixhaven Mascot", source: "SCC", additionalSpells: [{ innate: { _: { ritual: ["find familiar"] } } }] },
      ] },
      optionalFeatures: { optionalfeature: ["XPHB", "PHB"].map(source => ({ name: "Pact of the Chain", source, additionalSpells: [chain] })) },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    const forest = byName(rows, "Gnome – Forest Gnome Lineage").content;
    expect(forest.metadata.spellGroups).toMatchObject([{ abilityChoiceKey: "spellcasting-ability" }]);
    expect(forest.metadata.spellSuggestions).toMatchObject([
      { name: "minor illusion", mode: "known" },
      { name: "speak with animals", level: 1, mode: "prepared", spellGrant: { levelBasis: "characterLevel", withSlot: true,
        terms: { kind: "limited", capacity: { kind: "proficiency" }, recovery: "long", per: "spell" } } },
    ]);
    const mark = byName(rows, "Aberrant Dragonmark").content;
    expect(mark.metadata.spellGroups).toMatchObject([{ ability: "con" }]);
    expect(mark.choices).toMatchObject([
      { key: "spells-1-known-_-1", filter: { levels: [0] } },
      { key: "spells-1-prepared-_-rest-1-1", mode: "prepared", count: 1, filter: { levels: [1], classes: ["Sorcerer"] },
        spellGrant: { withSlot: true, terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "spell" } } },
    ]);
    expect(mark.choices[0]).not.toHaveProperty("spellGrant.terms");
    for (const [key, kind] of [["feat:strixhaven mascot|scc", "ritual"], ["optionalFeature:pact of the chain|xphb", "chain"]]) {
      expect(rows.find(row => row.key === key)?.content.metadata.spellSuggestions).toMatchObject([
        { name: "find familiar", mode: "innate", spellGrant: { withSlot: false, terms: { kind } } },
      ]);
    }
    expect(rows.find(row => row.key === "optionalFeature:pact of the chain|phb")!.content.metadata.spellSuggestions).toBeUndefined();
  });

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
    const moonElf = byName(rows, "Moon Elf");
    expect(moonElf.content).toMatchObject({
      metadata: { senses: { darkvision: 60 } }, sections: [{ title: "Pale Vision", text: "Vision under moonlight." }],
    });
    expect(moonElf.content.metadata.speeds).toBeUndefined();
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

  test("a background owes the parts its own record prints none of, whatever this catalog leaves out", () => {
    const feature = (name: string, source: string) => [{ type: "entries", name: `Feature: ${name}`, entries: [`${source} text.`] }];
    const { rows, invalid } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [{ name: "Sturdy", source: "HB", entries: ["Sturdy."] }] }, backgrounds: { background: [
        { name: "Lamplighter", source: "PHB", skillProficiencies: [{ insight: true }], entries: feature("Lamps", "PHB") },
        { name: "Voidfarer", source: "AAG", feats: [{ "sturdy|hb": true }], entries: feature("Void", "AAG") },
        { name: "Night Warden", source: "XPHB", ability: [{ choose: { weighted: { from: ["str", "dex", "con"], weights: [2, 1] } } }], feats: [{ "sturdy|hb": true }], entries: feature("Watch", "XPHB") },
        // A copy takes what its original prints.
        { name: "Night Warden (Harbor)", source: "HB", _copy: { name: "Night Warden", source: "XPHB" } },
      ] },
    }, createSourceFilter({ exclude: ["HB"], includeReprinted: true }));
    expect(invalid).toEqual([]);
    const owes = (name: string) => byName(rows, name, "background").content.metadata.owes;
    expect(owes("Lamplighter")).toEqual(["abilities", "feat"]);
    expect(rows.some(row => row.name === "Sturdy")).toBe(false);
    expect(owes("Voidfarer")).toEqual(["abilities"]);
    expect(owes("Night Warden")).toBeUndefined();
    expect(rows.filter(row => row.kind !== "background" && row.content.metadata.owes)).toEqual([]);
  });

  test("a species under the later books' shared rules takes Common and one language; one that lists its own keeps them", () => {
    const race = (name: string, source: string, patch: object) => ({ name, source, size: ["M"], speed: 30, entries: [`${name}.`], ...patch });
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), races: { race: [
        race("Hollow", "VRGR", { lineage: "VRGR" }), race("Skyfolk", "MPMM", { lineage: "VRGR" }), race("Dragonkin (Gem)", "FTD", { lineage: "VRGR" }),
        race("Reefborn", "MPMM", { lineage: "VRGR", languageProficiencies: [{ common: true, primordial: true }] }), race("Old Folk", "VGM", {}),
      ], subrace: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const languages = (name: string) => {
      const { metadata, choices } = byName(rows, name, "species").content;
      return { fixed: (metadata.proficiencies ?? []).filter(entry => entry.kind === "language").map(entry => entry.label),
        asked: choices.filter(choice => choice.key.startsWith("language-")).map(choice => "count" in choice ? choice.count : 0) };
    };
    for (const name of ["Hollow", "Skyfolk", "Dragonkin (Gem)"]) expect(languages(name)).toEqual({ fixed: ["Common"], asked: [1] });
    expect(languages("Reefborn")).toEqual({ fixed: ["Common", "Primordial"], asked: [] });
    expect(languages("Old Folk")).toEqual({ fixed: [], asked: [] });
  });

  test("Astral Drifter's Magic Initiate takes Cleric alone and a Strixhaven student's Initiate its own college, by the packages those feats name", () => {
    const list = (name: string) => ({ name: `${name} Spells`, ability: "wis", known: { _: [{ choose: `level=0|class=${name}` }] } });
    const colleges = ["Lorehold", "Prismari", "Quandrix", "Silverquill", "Witherbloom"];
    const packages = colleges.flatMap(name => ["Bard", "Druid", "Wizard"].map((list, i) => ({ name: `${name} ${i + 1}`, ability: { choose: ["int", "wis", "cha"] }, innate: { _: { daily: { 1: [{ choose: `level=1|class=${list}` }] } } } })));
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [
        { name: "Magic Initiate", source: "PHB", additionalSpells: ["Bard", "Cleric", "Druid"].map(list) },
        { name: "Strixhaven Initiate", source: "SCC", additionalSpells: packages },
      ] }, backgrounds: { background: [
        { name: "Astral Drifter", source: "AAG", feats: [{ "magic initiate|phb": true }] },
        { name: "Rewarded", source: "BMT", feats: [{ "magic initiate|phb": true }] },
        ...colleges.map(name => ({ name: `${name} Student`, source: "SCC", feats: [{ "strixhaven initiate|scc": true }] })),
      ] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const alternatives = (feat: string) => byName(rows, feat, "feat").content.metadata.groups!.flatMap(group => group.alternatives);
    const left = (name: string, feat: string) => {
      const allowed = byName(rows, name, "background").content.metadata.grantedPackages;
      return allowed && alternatives(feat).filter(entry => allowed.includes(entry.id)).map(entry => entry.label);
    };
    expect(left("Astral Drifter", "Magic Initiate")).toEqual(["Cleric Spells"]);
    expect(left("Rewarded", "Magic Initiate")).toBeUndefined();
    for (const name of colleges) expect(left(`${name} Student`, "Strixhaven Initiate")).toEqual([`${name} 1`, `${name} 2`, `${name} 3`]);
  });

  test("only the selected XPHB Magic Initiate variant's daily level-one pick grants slot permission", () => {
    const lists = ["Cleric", "Druid", "Wizard"];
    const spells = (name: string, ability: unknown) => ({
      name: `${name} Spells`, ability, known: { _: [{ choose: `level=0|class=${name}`, count: 2 }] },
      innate: { _: { daily: { 1: [{ choose: `level=1|class=${name}` }] } } },
    });
    const current = lists.map(name => spells(name, { choose: ["int", "wis", "cha"] }));
    const classic = Object.entries({ Bard: "cha", Cleric: "wis", Druid: "wis", Sorcerer: "cha", Warlock: "cha", Wizard: "int" });
    const { rows, invalid } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [
        { name: "Magic Initiate", source: "XPHB", additionalSpells: current,
          entries: ["You can also cast the spell using any spell slots you have."],
          _versions: lists.map((name, i) => ({ name: `Magic Initiate; ${name}`, source: "XPHB", additionalSpells: [current[i]] })) },
        { name: "Magic Initiate", source: "PHB", additionalSpells: classic.map(([name, ability]) => spells(name, ability)) },
        { name: "Magic Initiate; Wizard", source: "HB", additionalSpells: [current[2]] },
      ] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    const variants = rows.filter(row => row.source === "XPHB");
    const parent = byName(variants, "Magic Initiate").content;
    expect(parent.choices.map(choice => choice.kind)).toEqual(["variant"]);
    expect(parent.metadata.spellGroups).toBeUndefined();
    const daily = { uses: 1, per: "group", recovery: "long" };
    for (const name of lists) {
      const { choices, metadata } = byName(variants, `Magic Initiate – ${name}`).content;
      const groupId = metadata.spellGroups?.[0].id;
      expect(metadata.spellGroups).toMatchObject([{ abilityChoiceKey: "spellcasting-ability" }]);
      expect(choices).toMatchObject([
        { kind: "ability", key: "spellcasting-ability", values: [{ value: "int" }, { value: "wis" }, { value: "cha" }] },
        { kind: "spell", count: 2, mode: "known", filter: { classes: [name], levels: [0] }, spellGrant: { groupId } },
        { kind: "spell", count: 1, mode: "innate", filter: { classes: [name], levels: [1] }, spellGrant: { groupId, daily, withSlot: true } },
      ]);
      expect(choices[1]).not.toHaveProperty("spellGrant.withSlot");
      expect(choices[1]).not.toHaveProperty("spellGrant.daily");
    }
    const original = byName(rows.filter(row => row.source === "PHB"), "Magic Initiate").content;
    expect(original.metadata.groups?.[0].alternatives).toHaveLength(6);
    expect(original.choices).toHaveLength(12);
    for (const [name, ability] of classic) {
      const group = original.metadata.spellGroups?.find(entry => entry.label === `${name} Spells`);
      expect(group).toMatchObject({ ability, branch: { alternativeId: group?.id } });
      expect(original.choices.filter(choice => choice.branch?.alternativeId === group?.id)).toMatchObject([
        { count: 2, filter: { classes: [name], levels: [0] } },
        { count: 1, filter: { classes: [name], levels: [1] }, spellGrant: { groupId: group?.id, daily, withSlot: false } },
      ]);
    }
    expect(byName(rows.filter(row => row.source === "HB"), "Magic Initiate – Wizard").content.choices[2])
      .toMatchObject({ spellGrant: { daily, withSlot: false } });
  });

  test("named and unnamed packages keep branch-local picks and separate shared and per-spell payments", () => {
    const feat = { name: "Three Doors", source: "HB", additionalSpells: [
      { name: "Dawn", ability: "wis", expanded: { 1: ["sunbeam"] } },
      { ability: { choose: ["int", "cha"] }, innate: { 3: { daily: {
        1: ["fog cloud", { choose: "level=1|class=Druid" }],
        "1e": ["shield", { choose: "level=1|class=Wizard" }],
      } } } },
      { known: { _: ["light#c"] }, prepared: { 5: { daily: { "2e": ["darkness"] } } } },
    ] };
    const { rows } = buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), feats: { feat: [feat] } }, createSourceFilter({ only: ["HB"] }));
    const { metadata, choices } = byName(rows, feat.name).content;
    expect(validatePcCatalogOption({ kind: "feat", name: feat.name, description: "Choose one.", metadata, choices })).toMatchObject({ ok: true });
    const groups = metadata.spellGroups ?? [];
    expect(groups.map(group => group.label)).toEqual(["Dawn", "Spell package 2", "Spell package 3"]);
    expect(metadata.groups).toEqual([{ id: "spell-package", label: "Spell package", alternatives: groups.map(({ id, label }) => ({ id, label })) }]);
    const groupId = groups[1].id;
    const branch = { groupId: "spell-package", alternativeId: groupId };
    const shared = { groupId, levelBasis: "characterLevel", daily: { uses: 1, per: "group", recovery: "long" }, withSlot: false };
    const each = { ...shared, daily: { ...shared.daily, per: "spell" } };
    expect(groups[1]).toMatchObject({ branch, abilityChoiceKey: choices[0].key });
    expect(choices).toMatchObject([
      { kind: "ability", context: "spellcasting", branch },
      { kind: "spell", branch, level: 3, mode: "innate", spellGrant: shared, filter: { classes: ["Druid"] } },
      { kind: "spell", branch, level: 3, mode: "innate", spellGrant: each, filter: { classes: ["Wizard"] } },
    ]);
    expect(metadata.spellSuggestions).toMatchObject([
      { name: "sunbeam", mode: "expanded", spellGrant: { groupId: groups[0].id } },
      { name: "fog cloud", group: "Spell package 2", level: 3, spellGrant: shared },
      { name: "shield", group: "Spell package 2", level: 3, spellGrant: each },
      { name: "light", mode: "known", spellGrant: { groupId: groups[2].id } },
      { name: "darkness", level: 5, mode: "prepared", spellGrant: { ...each, groupId: groups[2].id, daily: { ...each.daily, uses: 2 } } },
    ]);
    expect(metadata.spellSuggestions?.[0].spellGrant).toEqual({ groupId: groups[0].id, levelBasis: "characterLevel" });
    const [, fog, shield] = metadata.spellSuggestions ?? [];
    const picks = choices.filter(choice => choice.kind === "spell");
    const list = pcSharedDailyListKey(fog);
    expect(list).toBeDefined();
    expect(pcSharedDailyListKey(picks[0])).toBe(list);
    expect(pcSharedDailyListKey(shield)).toBeUndefined();
    expect(pcSharedDailyListKey(picks[1])).toBeUndefined();
  });

  test("daily counts can change at a later unlock but cannot conflict between a spell and a pick in one list", () => {
    const plan = (innate: object) => buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [{ name: "Rites", source: "HB", additionalSpells: [{ innate }] }] },
    }, createSourceFilter({ only: ["HB"] }));
    const pick = { choose: "level=1|class=Druid" };
    const { rows, invalid } = plan({ 3: { daily: { 1: ["fog cloud"] } }, 5: { daily: { 2: [pick] } } });
    expect(invalid).toEqual([]);
    const { metadata, choices } = byName(rows, "Rites").content;
    expect(metadata.spellSuggestions).toMatchObject([{ level: 3, spellGrant: { daily: { uses: 1 } } }]);
    expect(choices).toMatchObject([{ level: 5, spellGrant: { daily: { uses: 2 } } }]);
    const conflict = plan({ 3: { daily: { 1: ["fog cloud"], 2: [pick] } } });
    expect(conflict.invalid).toContainEqual(expect.objectContaining({ label: "feat:rites|hb", message: expect.stringContaining("daily") }));
  });

  test("unsupported spell payments stay manual without losing a supported sibling", () => {
    const innate = { _: {
      rest: { 1: ["shield"] }, resource: { 2: [{ choose: "level=2" }] }, ritual: ["identify"], daily: { 1: ["jump"] },
    } };
    const { rows, unsupported } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [{ name: "Rites", source: "HB", additionalSpells: [{ innate }] }] },
    }, createSourceFilter({ only: ["HB"] }));
    const { metadata, choices } = byName(rows, "Rites").content;
    expect(metadata.spellSuggestions).toMatchObject([{ name: "jump", spellGrant: { daily: { uses: 1 } } }]);
    expect(choices).toEqual([]);
    for (const key of ["rest", "resource", "ritual"]) {
      expect(unsupported).toContainEqual(expect.objectContaining({ label: "feat:rites|hb", message: expect.stringContaining(key) }));
    }
  });

  test("only the reviewed invocations defer the extra condition on a known damaging Warlock cantrip", () => {
    const invocation = (name: string, clause: string) => ({
      name, source: "XPHB", featureType: ["EI"],
      entries: [`Choose one of your known {@filter Warlock cantrips|spells|level=0|class=Warlock|${clause}}.`],
    });
    const { rows, unsupported } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), optionalFeatures: { optionalfeature: [
        invocation("Eldritch Spear", `damage type=${DAMAGE_TYPES.join(";")}|range=point`),
        invocation("Repelling Blast", "spell attack=m;r;o"), invocation("Other", "spell attack=m;r;o"),
      ] },
    }, createSourceFilter({ only: ["XPHB"] }));
    for (const [name, condition] of [["Eldritch Spear", "10+ feet"], ["Repelling Blast", "attack roll"]]) {
      expect(byName(rows, name).content.choices).toMatchObject([{
        kind: "spell", count: 1, label: expect.stringContaining(condition),
        filter: { known: true, levels: [0], classes: ["Warlock"], damageTypes: DAMAGE_TYPES },
      }]);
    }
    expect(byName(rows, "Other").content.choices).toMatchObject([{ kind: "manual" }]);
    expect(unsupported).toContainEqual({ label: "optionalFeature:other|xphb", message: "Unsupported spell filter in rules text." });
  });

  test("the Boon's own-list limit applies only at will and named alternatives retain their count across printings", () => {
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [
        { name: "Boon of Magic School Mastery", source: "AU", additionalSpells: [{ prepared: { _: {
          will: [{ choose: "level=1|school=V" }], daily: { 1: [{ choose: "level=1;2|school=V" }] },
        } } }] },
        { name: "Alternatives", source: "AU", additionalSpells: [{ known: { _: [
          { choose: { from: ["light|xphb#c", "blade ward#c", "guidance"], count: 2 } },
          { choose: "level=1|components & miscellaneous=ritual" },
        ] }, expanded: { 1: [{ all: "source=EGW;!XGE" }, { all: "source=!XGE" }] } }] },
      ] },
    }, createSourceFilter({ only: ["AU"] }));
    expect(byName(rows, "Boon of Magic School Mastery").content.choices.map(choice => choice.kind === "spell" && choice.filter))
      .toEqual([{ levels: [1], schools: ["evocation"], ownList: true }, { levels: [1, 2], schools: ["evocation"] }]);
    const { choices, metadata } = byName(rows, "Alternatives").content;
    expect(choices).toMatchObject([
      { count: 2, filter: { names: ["light", "blade ward", "guidance"] } },
      { count: 1, filter: { levels: [1], ritual: true } },
    ]);
    expect(metadata.spellLists).toEqual([{ level: 1, groupId: "spells-1", sources: ["EGW"] }]);
  });

  test("a class gate never becomes an immediate grant, and malformed daily data never grants a use", () => {
    const caster = { name: "Caller", source: "HB", additionalSpells: [{ innate: {
      3: { daily: { 1: ["shield"], 0: ["slow"], "101e": ["blur"], pb: ["jump"] } },
      21: ["darkness"], s1: ["light"], 5: { daily: { "1e": [{ choose: "level=2|class=Bard" }] } },
    } }] };
    const { rows, unsupported } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/caller.json", data: { class: [caster] } }],
    }, createSourceFilter({ only: ["HB"] }));
    const { choices, metadata } = byName(rows, "Caller").content;
    expect(metadata.spellSuggestions).toMatchObject([
      { name: "shield", level: 3, spellGrant: { levelBasis: "classLevel", withSlot: false } },
      { name: "light", level: 1, spellGrant: { levelBasis: "slotLevel" } },
    ]);
    expect(choices).toMatchObject([{ level: 5, spellGrant: { levelBasis: "classLevel", daily: { per: "spell" } } }]);
    expect(unsupported).toContainEqual(expect.objectContaining({ label: "class:caller|hb", message: expect.stringContaining("daily") }));
  });

  test("a lineage drops inherited spell groups with their casting question, retaining the question for a new spell", () => {
    const magic = { ability: { choose: ["int", "wis"] }, known: { 1: ["light#c"] } };
    const lineage = { source: "HB", raceName: "Ancestor", raceSource: "HB" };
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), races: {
        race: [{ name: "Ancestor", source: "HB", additionalSpells: [magic] }],
        subrace: [
          { ...lineage, name: "Day" },
          { ...lineage, name: "Night", additionalSpells: [{ ...magic, innate: { 3: ["darkness"] } }] },
        ],
      },
    }, createSourceFilter({ only: ["HB"] }));
    const day = byName(rows, "Day").content;
    expect(day.metadata.spellGroups).toBeUndefined();
    expect(day.choices).toEqual([]);
    const { metadata, choices } = byName(rows, "Night").content;
    expect(metadata.spellSuggestions).toMatchObject([{ name: "darkness" }]);
    expect(choices).toMatchObject([{ kind: "ability", key: metadata.spellGroups?.[0].abilityChoiceKey }]);
    expect(validatePcCatalogOption({ kind: "lineage", name: "Night", description: "Magic.", metadata, choices })).toMatchObject({ ok: true });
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

  test("imports Ability Score Improvement and Epic Boon once per source, referenced by every kept class at each of its levels", () => {
    const empty = { races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [{ name: "Ability Score Improvement", source: "XPHB", entries: ["Improve."] }] }, optionalFeatures: { optionalfeature: [] } };
    const asi = (className: string, classSource: string, levels: number[], text: (level: number) => string[], source = classSource) =>
      levels.map(level => ({ name: "Ability Score Improvement", source, page: level, className, classSource, level, entries: text(level) }));
    const ordinal = (level: number) => `${level}th`;
    const xphb = (className: string, again: string) => (level: number) => [
      `You gain the {@feat Ability Score Improvement|XPHB} feat or another feat of your choice for which you qualify.${level === 4 ? ` You gain this feature again at ${className} levels ${again}.` : ""}`,
    ];
    const epicBoon = (className: string, boon: string) => ({
      name: "Epic Boon", source: "XPHB", page: 60, className, classSource: "XPHB", level: 19, entries: [
        `You gain an {@filter Epic Boon feat|feats|category=EB} or another {@5etools feat|feats.html} of your choice for which you qualify. {@feat ${boon}|XPHB} is recommended.`,
      ],
    });
    const classOf = (name: string, source: string, levels: number[], extra: Record<string, unknown> = {}) => ({
      name, source, hd: { number: 1, faces: 8 }, ...extra,
      classFeatures: [
        ...levels.map(level => `Ability Score Improvement|${name}|${source}|${level}`),
        `Epic Boon|${name}|${source}|19`,
      ],
    });
    const files = [
      {
        file: "class/fighter.json",
        data: {
          class: [classOf("Fighter", "XPHB", [4, 6], { featProgression: [{ name: "Epic Boon", category: ["EB"], progression: { 19: 1 } }] }), classOf("Fighter", "PHB", [4, 6, 8], { reprintedAs: ["Fighter|XPHB"] })],
          classFeature: [
            ...asi("Fighter", "XPHB", [4, 6], xphb("Fighter", "6, 8, 12, 14, and 16")),
            ...asi("Fighter", "PHB", [4, 6, 8], level => [`When you reach ${ordinal(level)} level, the fighter improves.`]),
            epicBoon("Fighter", "Boon of Combat Prowess"),
          ],
        },
      },
      {
        file: "class/wizard.json",
        data: {
          class: [classOf("Wizard", "XPHB", [4]), classOf("Wizard", "PHB", [4, 8]), classOf("Mystic", "UA", [4], { reprintedAs: ["Mystic|XPHB"] })],
          classFeature: [
            ...asi("Wizard", "XPHB", [4], xphb("Wizard", "8, 12, and 16")),
            ...asi("Wizard", "PHB", [4, 8], level => [
              `{@i ${ordinal(level)}-level Wizard feature}`, `When you reach ${ordinal(level)} level, and again at 8th, 12th, and 16th level, you can increase one ability score.`,
            ]),
            ...asi("Mystic", "UA", [4], () => ["At 4th level, the mystic improves."]),
            epicBoon("Wizard", "Boon of Spell Recall"),
          ],
        },
      },
      {
        file: "class/sidekick.json",
        data: {
          class: [classOf("Artificer", "TCE", [4]), classOf("Expert Sidekick", "TCE", [4, 8]), classOf("Warrior Sidekick", "TCE", [4])],
          classFeature: [
            ...asi("Artificer", "TCE", [4], () => ["When you reach 4th level, you can increase one ability score."]),
            ...asi("Expert Sidekick", "TCE", [4, 8], level => [
              `{@i ${ordinal(level)}-level Expert feature}`, "At 4th level and again at 8th, 10th, and 12th level, the sidekick improves.",
            ]),
            ...asi("Warrior Sidekick", "TCE", [4], () => ["At 4th level and again at 8th and 14th level, the sidekick improves."]),
          ],
        },
      },
    ];
    const filter = createSourceFilter({ exclude: [] });
    const plan = buildPcCatalogImportPlan({ ...empty, classFiles: files }, filter);
    expect(plan.invalid).toEqual([]);
    const shared = plan.rows.filter(row => row.name === "Ability Score Improvement" && row.kind === "classFeature");
    expect(shared.map(row => [row.key, row.source])).toEqual([
      ["classFeature:ability score improvement|xphb", "XPHB"], ["classFeature:ability score improvement|phb", "PHB"],
      ["classFeature:ability score improvement|tce", "TCE"],
    ]);
    for (const row of shared) {
      expect(row).toMatchObject({ kind: "classFeature", level: undefined, page: undefined });
      expect(row.references.some(ref => ref.relation === "parent")).toBe(false);
    }
    const [forXphb, forPhb, forTce] = shared;
    expect(forXphb.content.sections.map(section => section.text)).toEqual([
      "You gain the Ability Score Improvement feat or another feat of your choice for which you qualify.",
    ]);
    // Only the printings of kept classes count: the reprinted 2014 Fighter's text is not used.
    expect(forPhb.content.sections.map(section => section.text)).toEqual(["You can increase one ability score."]);
    // The Artificer's printing names no sidekick, so its sentence serves every class of the source.
    expect(forTce.content.sections.map(section => section.text)).toEqual(["You can increase one ability score."]);
    // A printing with no feat link is linked to the feat, which is the same rule; a mention grants nothing.
    for (const row of [forPhb, forTce]) {
      expect(row.references).toEqual([expect.objectContaining({ relation: "mention", target: { kind: "feat", key: "feat:ability score improvement|xphb" } })]);
    }
    // The UA Mystic's class was left out, so its source's shared option goes with it.
    expect(plan.excluded).toContainEqual({ label: "classFeature:ability score improvement|ua", message: "excluded classes" });

    const progression = (name: string, source: string) => plan.rows
      .find(row => row.kind === "class" && row.name === name && row.source === source)?.references
      .filter(ref => ref.relation === "progression" && ref.target.key.startsWith("classFeature:ability score"))
      .map(ref => [ref.target.key, ref.level]);
    expect(progression("Fighter", "XPHB")).toEqual([4, 6].map(level => [forXphb.key, level]));
    expect(progression("Wizard", "XPHB")).toEqual([[forXphb.key, 4]]);
    expect(progression("Wizard", "PHB")).toEqual([4, 8].map(level => [forPhb.key, level]));
    // Epic Boon is shared the same way, without the boon each class recommends.
    const boons = plan.rows.filter(row => row.name === "Epic Boon");
    expect(boons.map(row => [row.key, row.level, row.page])).toEqual([["classFeature:epic boon|xphb", undefined, undefined]]);
    expect(boons[0].references.map(ref => ref.relation)).toEqual([]);
    expect(boons[0].content.sections.map(section => section.text)).toEqual([
      "You gain an Epic Boon feat or another feat of your choice for which you qualify.",
    ]);
    const boonLinks = (name: string) => plan.rows.find(row => row.kind === "class" && row.name === name && row.source === "XPHB")?.references
      .filter(ref => ref.target.key.startsWith("classFeature:epic boon")).map(ref => [ref.relation, ref.target.key, ref.level]);
    expect(boonLinks("Fighter")).toEqual([["progression", boons[0].key, 19]]);
    expect(boonLinks("Wizard")).toEqual([["progression", boons[0].key, 19]]);

    // The class files and their printings in another order give the same options.
    const reversed = [...files].reverse().map(({ file, data }) => ({ file, data: { ...data, classFeature: [...data.classFeature].reverse() } }));
    const again = buildPcCatalogImportPlan({ ...empty, classFiles: reversed }, filter).rows
      .filter(row => row.kind === "classFeature" && (row.name === "Ability Score Improvement" || row.name === "Epic Boon"));
    expect(new Map(again.map(row => [row.key, row]))).toEqual(new Map([...shared, ...boons].map(row => [row.key, row])));
      // The award keeps the key a held Epic Boon answers, and takes any feat.
    expect(plan.rows.find(row => row.kind === "class" && row.name === "Fighter" && row.source === "XPHB")?.content.choices)
      .toContainEqual(expect.objectContaining({ kind: "feat", key: "featProgression-1-19", label: "Epic Boon or another feat", level: 19, filter: { families: [] } }));
  });

  test("both Wizard and Warlock printings and resolved WoW copies retain their separate spell awards", () => {
    const wizard = {
      name: "Wizard", casterProgression: "full", spellsKnownProgressionFixed: [6, 2],
      spellsKnownProgressionFixedAllowLowerLevel: true, cantripProgression: [3, 3, 3, 4],
    };
    const warlock = {
      name: "Warlock", casterProgression: "pact",
      spellsKnownProgressionFixedByLevel: { 11: { 6: 1 }, 13: { 7: 1 }, 15: { 8: 1 }, 17: { 9: 1 } },
    };
    const data = { class: [
      { ...wizard, source: "PHB", preparedSpells: "<$level$> + <$int_mod$>" },
      { ...wizard, source: "XPHB", preparedSpellsProgression: [4, 5] },
      { name: "Mage", source: "WoW", _copy: { name: "Wizard", source: "XPHB" } },
      { ...warlock, source: "PHB", spellsKnownProgression: [2, 3] },
      { ...warlock, source: "XPHB", preparedSpellsProgression: [2, 3] },
      { name: "Warlock", source: "WoW", _copy: { name: "Warlock", source: "XPHB" } },
      { ...wizard, name: "Partial", source: "HB", spellsKnownProgressionFixed: [6, 101], preparedSpellsProgression: [4] },
      { ...warlock, name: "Broken", source: "HB", spellsKnownProgressionFixedByLevel: { 11: { 6: 1 }, 13: { 10: 1 } } },
    ] };
    const plan = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/casters.json", data }],
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    const rules = (name: string, source: string) => byName(plan.rows.filter(row => row.source === source), name, "class").content.metadata.spellcasting;
    for (const source of ["PHB", "XPHB", "WoW"]) {
      expect(rules(source === "WoW" ? "Mage" : "Wizard", source)).toMatchObject({
        bookByLevel: [6, 2], allowLowerBookLevels: true, cantripsByLevel: [3, 3, 3, 4],
        ...(source === "PHB" ? { countFormula: { ability: "int", levelFactor: 1 } } : { countByLevel: [4, 5] }),
      });
      const warlockRow = byName(plan.rows.filter(row => row.source === source), "Warlock", "class");
      expect(warlockRow.content.metadata.spellcasting).toMatchObject({
        progression: "pact", preparation: source === "PHB" ? "known" : "prepared", countByLevel: [2, 3],
        ...(source === "PHB" ? {
          fixedUnlocks: [
            { level: 11, spellLevel: 6, count: 1 }, { level: 13, spellLevel: 7, count: 1 },
            { level: 15, spellLevel: 8, count: 1 }, { level: 17, spellLevel: 9, count: 1 },
          ],
        } : {}),
      });
      if (source !== "PHB") {
        expect(warlockRow.content.metadata.spellcasting?.fixedUnlocks).toBeUndefined();
        expect(warlockRow.content.metadata.spellGroups).toContainEqual({ id: "mystic-arcanum", label: "Mystic Arcanum" });
        expect(warlockRow.content.choices.filter(choice => choice.key.startsWith("mystic-arcanum-")).map(choice => choice.key))
          .toEqual(["mystic-arcanum-6", "mystic-arcanum-7", "mystic-arcanum-8", "mystic-arcanum-9"]);
      }
    }
    expect(rules("Partial", "HB")).toEqual({ progression: "full", preparation: "prepared", cantripsByLevel: [3, 3, 3, 4], countByLevel: [4] });
    expect(rules("Broken", "HB")).toEqual({ progression: "pact", preparation: "none" });
    expect(plan.unsupported.map(item => item.label)).toEqual(expect.arrayContaining(["class:partial|hb", "class:broken|hb"]));
  });

  test("maps class and subclass spellcasting progressions, tables, formulas, and custom slot rows", () => {
    const empty = { races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] } };
    const plan = buildPcCatalogImportPlan({
      ...empty,
      classFiles: [{
        file: "class/casters.json",
        data: {
          class: [
            {
              name: "Wizard", source: "XPHB", edition: "one", hd: { number: 1, faces: 6 },
              primaryAbility: [{ int: true }],
              casterProgression: "full", spellcastingAbility: "int",
              cantripProgression: [3, 3, 3, 4], preparedSpellsProgression: [4, 5, 6, 7],
            },
            {
              name: "Wizard", source: "PHB", edition: "classic", hd: { number: 1, faces: 6 },
              casterProgression: "full", spellcastingAbility: "int",
              cantripProgression: [3, 3, 3, 4], preparedSpells: "<$level$> + <$int_mod$>",
            },
            {
              name: "Paladin", source: "PHB", edition: "classic", hd: { number: 1, faces: 10 },
              casterProgression: "1/2", spellcastingAbility: "cha",
              preparedSpells: "<$level$> / 2 + <$cha_mod$>",
            },
            {
              name: "Paladin", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 },
              primaryAbility: [{ str: true, cha: true }],
              casterProgression: "artificer", spellcastingAbility: "cha",
              preparedSpellsProgression: [2, 3, 4, 5, 6],
            },
            {
              name: "Ranger", source: "PHB", edition: "classic", hd: { number: 1, faces: 10 },
              casterProgression: "1/2", spellcastingAbility: "wis",
              spellsKnownProgression: [0, 2, 3, 3, 4],
            },
            {
              name: "Ranger", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 },
              casterProgression: "1/2", spellcastingAbility: "wis",
              preparedSpellsProgression: [2, 3, 4, 5, 6],
            },
            {
              name: "Artificer", source: "TCE", edition: "classic", hd: { number: 1, faces: 8 },
              casterProgression: "artificer", spellcastingAbility: "int",
              cantripProgression: [2, 2, 2], preparedSpells: "<$level$> / 2 + <$int_mod$>",
            },
            {
              name: "Warlock", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 },
              casterProgression: "pact", spellcastingAbility: "cha",
              cantripProgression: [2, 2, 2], preparedSpellsProgression: [2, 3, 4],
            },
            {
              name: "Fighter", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 },
            },
            {
              name: "Rogue", source: "PHB", edition: "classic", hd: { number: 1, faces: 8 },
            },
            {
              name: "Runecaster", source: "HB", hd: { number: 1, faces: 8 },
              spellcastingAbility: "wis",
              classTableGroups: [{
                title: "Spell Slots per Spell Level",
                colLabels: ["1st", "2nd"],
                rowsSpellProgression: [[1, 0], [2, 0], [2, 1]],
              }],
            },
          ],
          subclass: [
            {
              name: "Eldritch Knight", shortName: "Eldritch Knight", source: "XPHB", edition: "one",
              className: "Fighter", classSource: "XPHB",
              casterProgression: "1/3", spellcastingAbility: "int",
              cantripProgression: [0, 0, 2, 2], preparedSpellsProgression: [0, 0, 3, 4],
            },
            {
              name: "Arcane Trickster", shortName: "Arcane Trickster", source: "PHB", edition: "classic",
              className: "Rogue", classSource: "PHB",
              casterProgression: "1/3", spellcastingAbility: "int",
              cantripProgression: [0, 0, 3, 3], spellsKnownProgression: [0, 0, 3, 4],
            },
          ],
        },
      }],
    }, createSourceFilter({ exclude: [], includeReprinted: true }));

    expect(plan.invalid).toEqual([]);
    const find = (name: string, source: string, kind: PcCatalogImportRow["kind"] = "class") => {
      const row = plan.rows.find(candidate => candidate.name === name && candidate.source === source && candidate.kind === kind);
      if (!row) throw new Error(`Missing ${kind} ${name} (${source})`);
      return row;
    };

    expect(find("Wizard", "XPHB").content.metadata.spellcasting).toEqual({
      ability: "int", progression: "full", cantripsByLevel: [3, 3, 3, 4], preparation: "prepared", countByLevel: [4, 5, 6, 7],
    });
    expect(find("Wizard", "PHB").content.metadata.spellcasting).toEqual({
      ability: "int", progression: "full", cantripsByLevel: [3, 3, 3, 4], preparation: "prepared", countFormula: { ability: "int", levelFactor: 1 },
    });
    const paladin2014 = find("Paladin", "PHB").content.metadata.spellcasting;
    const paladin2024 = find("Paladin", "XPHB").content.metadata.spellcasting;
    expect(paladin2014).toEqual({
      ability: "cha", progression: "half", preparation: "prepared", countFormula: { ability: "cha", levelFactor: 0.5 },
    });
    expect(paladin2024).toEqual({
      ability: "cha", progression: "half", roundUp: true, preparation: "prepared", countByLevel: [2, 3, 4, 5, 6],
    });
    expect(find("Ranger", "PHB").content.metadata.spellcasting).toEqual({
      ability: "wis", progression: "half", preparation: "known", countByLevel: [0, 2, 3, 3, 4],
    });
    expect(find("Ranger", "XPHB").content.metadata.spellcasting).toEqual({
      ability: "wis", progression: "half", roundUp: true, preparation: "prepared", countByLevel: [2, 3, 4, 5, 6],
    });
    expect(find("Artificer", "TCE").content.metadata.spellcasting).toEqual({
      ability: "int", progression: "half", roundUp: true, cantripsByLevel: [2, 2, 2],
      preparation: "prepared", countFormula: { ability: "int", levelFactor: 0.5 },
    });
    expect(find("Warlock", "XPHB").content.metadata.spellcasting).toEqual({
      ability: "cha", progression: "pact", cantripsByLevel: [2, 2, 2], preparation: "prepared", countByLevel: [2, 3, 4],
    });
    const eldritchKnight = find("Eldritch Knight", "XPHB", "subclass").content.metadata.spellcasting;
    expect(eldritchKnight).toEqual({
      ability: "int", progression: "third", cantripsByLevel: [0, 0, 2, 2], preparation: "prepared", countByLevel: [0, 0, 3, 4],
    });
    expect(find("Arcane Trickster", "PHB", "subclass").content.metadata.spellcasting).toEqual({
      ability: "int", progression: "third", cantripsByLevel: [0, 0, 3, 3], preparation: "known", countByLevel: [0, 0, 3, 4],
    });
    expect(find("Runecaster", "HB").content.metadata.spellcasting).toEqual({
      ability: "wis", progression: "custom", slotsByLevel: [[1, 0], [2, 0], [2, 1]], preparation: "none",
    });

    // Verify imported rules against official slot tables (02-Q1).
    const classEntry = (level: number, rules: PcClass["rules"]): PcClass => ({
      id: "c1" as PcClass["id"], origin: { name: "Test" }, level, hitDie: 10, rules,
    });
    expect(spellcastingSlots([classEntry(1, { spellcasting: paladin2014 })]).slots).toEqual([]);
    expect(spellcastingSlots([classEntry(5, { spellcasting: paladin2014 })]).slots).toEqual([4, 2]);
    expect(spellcastingSlots([classEntry(1, { spellcasting: paladin2024 })]).slots).toEqual([2]);
    expect(spellcastingSlots([classEntry(5, { spellcasting: paladin2024 })]).slots).toEqual([4, 2]);
    expect(spellcastingSlots([classEntry(4, { subclassSpellcasting: eldritchKnight })]).slots).toEqual([3]);
  });

  test.each([
    ["2014 requirements together", { multiclassing: { requirements: { dex: 13, wis: 13 } } }, [{ dex: 13, wis: 13 }]],
    ["2014 requirements either way", { multiclassing: { requirements: { or: [{ str: 13, dex: 13 }] } } }, [{ str: 13 }, { dex: 13 }]],
    ["2024 primary abilities together", { primaryAbility: [{ str: true, cha: true }] }, [{ str: 13, cha: 13 }]],
    ["2024 primary abilities either way", { primaryAbility: [{ str: true }, { dex: true }] }, [{ str: 13 }, { dex: 13 }]],
    ["neither, as Mystic and sidekicks print", { proficiency: ["int", "wis"] }, undefined],
  ])("imports a class's multiclass requirement: %s", (_, fields, expected) => {
    const inputs = pcCatalogFixtureInputs();
    const { rows, invalid } = buildPcCatalogImportPlan({
      ...inputs, classFiles: [{ file: "class/test.json", data: { class: [{ name: "Adept", source: "XPHB", ...fields }] } }],
    });
    expect(invalid).toEqual([]);
    const row = byName(rows, "Adept", "class");
    expect(row.content.metadata.multiclassRequirements).toEqual(expected);
    expect(validatePcCatalogOption({ kind: "class", name: "Adept", description: "Adept.", metadata: row.content.metadata }).ok).toBe(true);
  });

  test("marks the Battlerager, under either Barbarian, as for dwarves", () => {
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/test.json", data: {
        class: [{ name: "Barbarian", source: "PHB" }],
        subclass: ["Battlerager", "Berserker"].map(name => ({ name, shortName: name, source: "SCAG", className: "Barbarian", classSource: "PHB" })),
      } }],
    }, createSourceFilter({ exclude: [] }));
    expect(["Battlerager", "Berserker"].map(name => byName(rows, name, "subclass").content.metadata.requiredSpecies))
      .toEqual([["Dwarf", "Dwarf (Kaladesh)", "Duergar"], undefined]);
  });

  test("maps numeric class-table counts to resources, skips dice or text columns, and maps all hit dice and primary abilities", () => {
    const empty = { races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] } };
    const plan = buildPcCatalogImportPlan({
      ...empty,
      classFiles: [{
        file: "class/resources.json",
        data: {
          class: [
            {
              name: "Barbarian", source: "XPHB", edition: "one", hd: { number: 1, faces: 12 },
              primaryAbility: [{ str: true }],
              classTableGroups: [{
                colLabels: ["Rages", "Rage Damage", "Weapon Mastery", "Magic Items"],
                rows: [
                  ["2", { type: "bonus", value: 2 }, "2", 2],
                  ["2", { type: "bonus", value: 2 }, "2", 2],
                  ["3", { type: "bonus", value: 2 }, "2", 3],
                  ["3", { type: "bonus", value: 2 }, "3", 3],
                ],
              }],
            },
            {
              name: "Barbarian", source: "PHB", edition: "classic", hd: { number: 1, faces: 12 },
              classTableGroups: [{
                colLabels: ["Rages", "Rage Damage"],
                rows: [["2", { type: "bonus", value: 2 }], ["Unlimited", { type: "bonus", value: 4 }]],
              }],
            },
            {
              name: "Monk", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 },
              primaryAbility: [{ dex: true, wis: true }],
              classTableGroups: [{
                colLabels: ["Martial Arts", "Focus Points", "Unarmored Movement"],
                rows: [
                  [{ type: "dice", toRoll: [{ number: 1, faces: 6 }] }, 0, { type: "bonusSpeed", value: 0 }],
                  [{ type: "dice", toRoll: [{ number: 1, faces: 6 }] }, 2, { type: "bonusSpeed", value: 10 }],
                  [{ type: "dice", toRoll: [{ number: 1, faces: 6 }] }, 3, { type: "bonusSpeed", value: 10 }],
                ],
              }],
            },
            ...PC_HIT_DICE.map(faces => ({
              name: `Die ${faces}`, source: "HB", hd: { number: 1, faces },
            })),
          ],
        },
      }],
    }, createSourceFilter({ exclude: [], includeReprinted: true }));

    expect(plan.invalid).toEqual([]);
    const barb2024 = plan.rows.find(row => row.name === "Barbarian" && row.source === "XPHB")!;
    expect(barb2024.content.metadata.primaryAbilities).toEqual(["str"]);
    expect(barb2024.content.metadata.resources).toEqual([{
      key: "rages", label: "Rages", capacity: { kind: "table", by: "classLevel", table: [2, 2, 3, 3] }, recovery: [{ on: "long", kind: "all" }],
    }]);
    const barb2014 = plan.rows.find(row => row.name === "Barbarian" && row.source === "PHB")!;
    expect(barb2014.content.metadata.resources).toBeUndefined();
    const monk = plan.rows.find(row => row.name === "Monk" && row.source === "XPHB")!;
    expect(monk.content.metadata.primaryAbilities).toEqual(["dex", "wis"]);
    expect(monk.content.metadata.resources).toEqual([{
      key: "focus-points", label: "Focus Points", capacity: { kind: "table", by: "classLevel", table: [0, 2, 3] }, recovery: [{ on: "long", kind: "all" }],
    }]);
    for (const faces of PC_HIT_DICE) {
      expect(byName(plan.rows, `Die ${faces}`).content.metadata.hitDie).toEqual({ count: 1, faces });
    }
  });
});

describe("proficiency choices that name any item or language", () => {
  const itemsBase = { baseitem: [
    ...["Bagpipes", "Drum", "Lute"].map(name => ({ name, source: "XPHB", type: "INS|XPHB" })),
    { name: "Birdpipes", source: "SCAG", type: "INS" },
    { name: "Horn of Blasting", source: "XDMG", type: "INS|XPHB", rarity: "rare" },
    ...["Anvil Smith's Tools", "Brewer's Supplies"].map(name => ({ name, source: "XPHB", type: "AT|XPHB" })),
    { name: "Cittern", source: "FRHoF", type: "INS|XPHB" },
  ] };
  // As upstream splits them: gaming sets and kits are in items.json, not items-base.json.
  const items = { item: [
    ...["Dice Set", "Playing Cards"].map(name => ({ name, source: "XPHB", type: "GS|XPHB" })),
    { name: "Thieves' Tools", source: "XPHB", type: "T|XPHB" },
  ] };
  const monk = { name: "Monk", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, proficiency: ["str", "dex"],
    startingProficiencies: { tools: [{ anyArtisansTool: 1 }, { anyMusicalInstrument: 1 }] } };
  const soldier = { name: "Soldier", source: "XPHB", toolProficiencies: [{ anyGamingSet: 1 }] };
  const prodigy = { name: "Prodigy", source: "XPHB", toolProficiencies: [{ any: 1 }] };
  const entertainer = { name: "Entertainer", source: "XPHB", toolProficiencies: [{ anyMusicalInstrument: 1 }], languageProficiencies: [{ anyStandard: 2 }] };
  const bard = { name: "Bard", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, proficiency: ["dex", "cha"],
    startingProficiencies: { tools: [{ anyMusicalInstrument: 3 }] },
    additionalSpells: [{ expanded: { 10: [{ all: "level=1;2|class=Cleric;Druid;Wizard" }], s6: [{ all: "level=6|class=Cleric" }] } }] };
  const plan = (only = ["XPHB"]) => {
    const inputs = pcCatalogFixtureInputs();
    return buildPcCatalogImportPlan({
      ...inputs, itemsBase, items,
      backgrounds: { background: [...inputs.backgrounds.background, entertainer, soldier, prodigy] },
      classFiles: [...inputs.classFiles, { file: "class/bard.json", data: { class: [bard] } }, { file: "class/monk.json", data: { class: [monk] } }],
    }, createSourceFilter({ only }));
  };
  const valuesOfChoice = (rows: PcCatalogImportRow[], name: string, kind: PcCatalogKind, key: string) => {
    const choice = byName(rows, name, kind).content.choices.find(choice => choice.key === key);
    return choice && "values" in choice ? choice.values.map(value => value.value) : [];
  };

  test("a class's three instruments are real values, named by their Compendium item, in the option's edition", () => {
    const { rows } = plan();
    const choice = byName(rows, "Bard", "class").content.choices.find(choice => choice.key === "starting-tool-1-anyMusicalInstrument");
    expect(choice).toMatchObject({ kind: "proficiency", context: "starting", count: 3 });
    expect(choice && "values" in choice ? choice.values : []).toEqual([
      { category: "tool", value: "tool:bagpipes", label: "Bagpipes", item: { name: "Bagpipes", source: "XPHB" } },
      { category: "tool", value: "tool:drum", label: "Drum", item: { name: "Drum", source: "XPHB" } },
      { category: "tool", value: "tool:lute", label: "Lute", item: { name: "Lute", source: "XPHB" } },
    ]);
  });

  test("a background picks one instrument and two standard languages, not typed text", () => {
    const choices = byName(plan().rows, "Entertainer", "background").content.choices;
    expect(choices.some(choice => choice.kind === "manual")).toBe(false);
    expect(choices).toContainEqual(expect.objectContaining({ kind: "proficiency", key: "tool-1-anyMusicalInstrument", count: 1 }));
    const languages = choices.find(choice => choice.key === "language-1-anyStandard");
    expect(languages).toMatchObject({ kind: "proficiency", count: 2 });
    expect(languages && "values" in languages ? languages.values.map(value => value.label) : []).toContain("Common Sign Language");
    expect(languages && "values" in languages ? languages.values.map(value => value.label) : []).not.toContain("Abyssal");
  });

  test("a gaming set is a real choice over the sets of items.json", () => {
    const choice = byName(plan().rows, "Soldier", "background").content.choices.find(choice => choice.key === "tool-1-anyGamingSet");
    expect(choice).toMatchObject({ kind: "proficiency", count: 1, label: "Choose tool proficiencies" });
    expect(valuesOfChoice(plan().rows, "Soldier", "background", "tool-1-anyGamingSet")).toEqual(["tool:dice-set", "tool:playing-cards"]);
  });

  test("tool `any` offers every tool: artisan's tools, instruments, gaming sets and kits like Thieves' Tools", () => {
    expect(valuesOfChoice(plan().rows, "Prodigy", "background", "tool-1-any")).toEqual(
      expect.arrayContaining(["tool:thieves-tools", "tool:dice-set", "tool:brewer-s-supplies", "tool:drum"]),
    );
  });

  test("alternatives in one proficiency field are one pick over their union (the Monk's tool or instrument)", () => {
    const { rows } = plan();
    const choices = byName(rows, "Monk", "class").content.choices.filter(choice => choice.key.startsWith("starting-tool"));
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({ kind: "proficiency", key: "starting-tool-1-anyArtisansTool", count: 1, label: "Choose 1 artisan's tool or musical instrument" });
    expect(valuesOfChoice(rows, "Monk", "class", "starting-tool-1-anyArtisansTool")).toEqual(
      expect.arrayContaining(["tool:anvil-smith-s-tools", "tool:drum"]),
    );
  });

  test("the tool lists respect the import's source filter", () => {
    expect(valuesOfChoice(plan(["XPHB"]).rows, "Bard", "class", "starting-tool-1-anyMusicalInstrument")).not.toContain("tool:cittern");
    expect(valuesOfChoice(plan(["XPHB", "FRHoF"]).rows, "Bard", "class", "starting-tool-1-anyMusicalInstrument")).toContain("tool:cittern");
  });

  test("Bard expands lower ranks at class level ten and higher ranks without another class gate", () => {
    const { rows, unsupported } = plan();
    const bardRow = byName(rows, "Bard", "class");
    expect(bardRow.content.choices.filter(choice => choice.label === "Choose spells")).toEqual([]);
    expect(bardRow.content.metadata.spellLists).toEqual([
      { groupId: "spells-1", level: 10, levels: [1, 2], classes: ["Cleric", "Druid", "Wizard"] },
      { groupId: "spells-1", levels: [6], classes: ["Cleric"] },
    ]);
    expect(unsupported.filter(issue => issue.label === bardRow.key && issue.message.includes("Spell"))).toEqual([]);
  });
});

describe("skill picks a class feature states only in its text (N2, N3)", () => {
  // Entries as upstream prints them (class-bard.json, class-rogue.json, class-ranger.json, class-wizard.json, feats.json).
  const bard = { className: "Bard", classSource: "XPHB", source: "XPHB" };
  const lore = { ...bard, subclassShortName: "Lore", subclassSource: "XPHB" };
  const bardFile = {
    class: [
      { name: "Bard", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, classFeatures: ["Expertise|Bard|XPHB|2", "Expertise|Bard|XPHB|9", "Scholar|Bard|XPHB|2", "Deft Explorer|Bard|XPHB|2"] },
      { name: "Rogue", source: "PHB", hd: { number: 1, faces: 8 }, classFeatures: ["Expertise|Rogue|PHB|1"] },
      { name: "Bard", source: "PHB", hd: { number: 1, faces: 8 }, classFeatures: ["Expertise|Bard|PHB|10"] },
    ],
    subclass: [{ ...bard, name: "College of Lore", shortName: "Lore", subclassFeatures: ["Bonus Proficiencies|Bard|XPHB|Lore|XPHB|3"] }],
    classFeature: [
      { ...bard, name: "Expertise", level: 2, entries: [
        "You gain {@variantrule Expertise|XPHB} in two of your skill proficiencies of your choice. {@skill Performance|XPHB} and {@skill Persuasion|XPHB} are recommended if you have proficiency in them.",
        "At Bard level 9, you gain {@variantrule Expertise|XPHB} in two more of your skill proficiencies of your choice.",
      ] },
      { ...bard, name: "Expertise", level: 9, entries: ["You gain {@variantrule Expertise|XPHB} in two of your Skill Proficiencies of your choice."] },
      { ...bard, name: "Scholar", level: 2, entries: ["While studying magic, you also specialized in another field of study. Choose one of the following skills in which you have proficiency: {@skill Arcana|XPHB}, {@skill History|XPHB}, {@skill Investigation|XPHB}, {@skill Medicine|XPHB}, {@skill Nature|XPHB}, or {@skill Religion|XPHB}. You have {@variantrule Expertise|XPHB} in the chosen skill."] },
      { ...bard, name: "Deft Explorer", level: 2, entries: ["Thanks to your travels, you gain the following benefits.", { type: "entries", entries: [
        { type: "entries", name: "Expertise", entries: ["Choose one of your skill proficiencies with which you lack {@variantrule Expertise|XPHB}. You gain {@variantrule Expertise|XPHB} in that skill."] },
        { type: "entries", name: "Languages", entries: ["You know two languages of your choice from the language tables in {@book chapter 2|XPHB|2|Choose Languages}."] },
      ] }] },
      { name: "Expertise", source: "PHB", className: "Rogue", classSource: "PHB", level: 1, entries: [
        "At 1st level, choose two of your skill proficiencies, or one of your skill proficiencies and your proficiency with {@item thieves' tools|phb}. Your proficiency bonus is doubled for any ability check you make that uses either of the chosen proficiencies.",
      ] },
      { name: "Expertise", source: "PHB", className: "Bard", classSource: "PHB", level: 10, entries: [
        "At 10th level, you can choose another two skill proficiencies. Your proficiency bonus is doubled for any ability check you make that uses either of the chosen proficiencies.",
      ] },
    ],
    subclassFeature: [{ ...lore, name: "Bonus Proficiencies", level: 3, header: 2, entries: ["You gain proficiency with three skills of your choice."] }],
  };
  const feats = [
    { name: "Skill Expert", source: "XPHB", category: "G", skillProficiencies: [{ any: 1 }], expertise: [{ anyProficientSkill: 1 }], entries: ["You gain the following benefits."] },
    { name: "Boon of Terror", source: "XPHB", category: "EB", expertise: [{ intimidation: true }], entries: ["Terror."] },
  ];
  const plan = () => {
    const inputs = pcCatalogFixtureInputs();
    return buildPcCatalogImportPlan({
      ...inputs, feats: { feat: [...inputs.feats.feat, ...feats] },
      classFiles: [...inputs.classFiles, { file: "class/bard.json", data: bardFile }],
    }, createSourceFilter({ only: ["XPHB", "PHB"], exclude: [] }));
  };
  const choicesOf = (rows: PcCatalogImportRow[], name: string, level: number) => {
    const row = rows.find(candidate => candidate.name === name && candidate.level === level && (candidate.kind === "classFeature" || candidate.kind === "subclassFeature"));
    if (!row) throw new Error(`Missing ${name} ${level}`);
    return row.content.choices.map(choice => ({ ...choice, values: "values" in choice ? choice.values.map(value => value.value) : [] }));
  };

  test("Expertise asks once for as many of the character's skills as the paragraph of its own level says", () => {
    const { rows } = plan();
    const [atTwo] = choicesOf(rows, "Expertise", 2);
    expect(choicesOf(rows, "Expertise", 2)).toHaveLength(1);
    expect(atTwo).toMatchObject({ kind: "expertise", key: "expertise-1", count: 2 });
    expect(atTwo.values).toHaveLength(18);
    expect(choicesOf(rows, "Expertise", 9)).toMatchObject([{ kind: "expertise", count: 2 }]);
    // The 2014 wording, and a nested paragraph of a feature that grants more than Expertise.
    expect(choicesOf(rows, "Expertise", 10)).toMatchObject([{ kind: "expertise", count: 2 }]);
    expect(choicesOf(rows, "Deft Explorer", 2)).toMatchObject([{ kind: "expertise", count: 1 }]);
  });

  test("Scholar's Expertise offers only its listed skills, and PHB Rogue's Expertise may take thieves' tools (02-R10)", () => {
    const { rows, unsupported } = plan();
    expect(choicesOf(rows, "Scholar", 2)).toEqual([expect.objectContaining({
      kind: "expertise", count: 1, values: ["arcana", "history", "investigation", "medicine", "nature", "religion"],
    })]);
    expect(choicesOf(rows, "Expertise", 1)).toEqual([expect.objectContaining({ kind: "expertise", key: "expertise-1", count: 2, values: expect.arrayContaining(["skill:stealth", "tool:thieves-tools"]) })]);
    expect(choicesOf(rows, "Expertise", 1)[0].values).toHaveLength(19);
    expect(unsupported.filter(issue => issue.label.includes("expertise|rogue|phb|1"))).toEqual([]);
  });

  test("College of Lore's Bonus Proficiencies is a choice of three skills", () => {
    expect(choicesOf(plan().rows, "Bonus Proficiencies", 3)).toEqual([expect.objectContaining({ kind: "skill", key: "skill-1", count: 3, values: expect.arrayContaining(["arcana", "sleight of hand"]) })]);
  });

  test("a feat's `anyProficientSkill` Expertise follows its own skill choice; a named skill is fixed Expertise after its proficiency", () => {
    const { rows, unsupported } = plan();
    const skillExpert = byName(rows, "Skill Expert", "feat");
    expect(skillExpert.content.choices.map(choice => [choice.kind, choice.key])).toEqual([["skill", "skill-1"], ["expertise", "expertise-1"]]);
    const terror = byName(rows, "Boon of Terror", "feat");
    expect(terror.content.choices).toEqual([]);
    expect(terror.content.metadata.proficiencies).toEqual([{ kind: "skill", value: "intimidation", label: "Intimidation", rank: "expertise" }]);
    expect(unsupported.filter(issue => issue.label === terror.key && /expertise/i.test(issue.message))).toEqual([]);
  });
});

describe("starting equipment (N21)", () => {
  // As the cached upstream data has them (backgrounds.json, class/class-monk.json).
  const entertainer = { name: "Entertainer", source: "XPHB", startingEquipment: [{
    A: [{ equipmentType: "instrumentMusical" }, { item: "costume|xphb", quantity: 2 }, { item: "mirror|xphb" }, { item: "perfume|xphb" },
      { item: "traveler's clothes|xphb" }, { value: 1100 }],
    B: [{ value: 5000 }],
  }] };
  const oldEntertainer = { name: "Entertainer", source: "PHB", startingEquipment: [{ _: [{ equipmentType: "instrumentMusical" },
    { special: "the favor of an admirer (love letter, lock of hair, or trinket)" }, "costume clothes|phb", { item: "pouch|phb", containsValue: 1500 }] }] };
  const monk = { name: "Monk", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, proficiency: ["str", "dex"], startingEquipment: {
    additionalFromBackground: true, entries: ["(A) Spear, 5 Daggers, … and 11 GP; or (B) 50 GP"],
    defaultData: [{ A: [{ item: "spear|xphb" }, { item: "dagger|xphb", quantity: 5 }, { equipmentTypes: ["instrumentMusical", "toolArtisan"] },
      { item: "explorer's pack|xphb" }, { value: 1100 }], B: [{ value: 5000 }] }],
  } };
  // The other upstream shapes, in one background.
  const wanderer = { name: "Wanderer", source: "XPHB", startingEquipment: [{ _: [
    { special: "sticks of incense", quantity: 5 }, { special: "small piece of jewelry", worthValue: 1050 },
    { equipmentType: "setGaming", displayName: "Gaming Set (same as above)" }, { equipmentType: "weaponSimple", quantity: 2 },
    { special: "purse", containsValue: 2000 },
  ] }] };
  const acolyte = { name: "Acolyte", source: "XPHB", startingEquipment: [{
    A: [
      { item: "book|xphb", displayName: "Book (Prayers)" }, { item: "calligrapher's supplies|xphb" },
      { item: "holy symbol|xphb" }, { item: "parchment|xphb", quantity: 10 },
      { item: "rations|xphb", quantity: 3, displayName: "Rations (3 days' worth)" }, { value: 800 },
    ],
    B: [{ value: 5000 }],
  }] };
  const athlete = { name: "Athlete", source: "MOT", startingEquipment: [
    { a: [{ special: "bronze discus" }], b: [{ special: "leather ball" }] },
    { a: [{ special: "lucky charm" }], b: [{ special: "past trophy" }] },
    { _: ["traveler's clothes|phb", { item: "pouch|phb", containsValue: 1000 }] },
  ] };
  const mystic = { name: "Mystic", source: "UATheMysticClass", hd: { number: 1, faces: 8 }, proficiency: ["int", "wis"], startingEquipment: {
    additionalFromBackground: true, goldAlternative: "{@dice 5d4 × 10|5d4 × 10|Starting Gold}",
    defaultData: [
      { a: ["spear|phb"], b: ["mace|phb"] },
      { a: ["leather armor|phb"], b: ["studded leather armor|phb"] },
      { a: ["light crossbow|phb", "crossbow bolts (20)|phb"], b: [{ equipmentType: "weaponSimple" }] },
      { a: ["scholar's pack|phb"], b: ["explorer's pack|phb"] },
    ],
  } };
  const phbInterleaved = { name: "Veteran", source: "PHB", hd: { number: 1, faces: 10 }, proficiency: ["str", "con"], startingEquipment: {
    additionalFromBackground: true, goldAlternative: "{@dice 5d4 × 10|5d4 × 10|Starting Gold}",
    defaultData: [
      { a: ["chain mail|phb"], b: ["leather armor|phb", "longbow|phb", "arrows (20)|phb"] },
      { _: ["explorer's pack|phb", { item: "pouch|phb", containsValue: 1500 }] },
      { a: [{ equipmentType: "weaponMartial" }, "shield|phb"], b: [{ item: "handaxe|phb", quantity: 2 }] },
    ],
  } };
  // One source at a time: with both, the XPHB Entertainer replaces its PHB twin. PHB is otherwise left out by default.
  const plan = (source: string) => {
    const inputs = pcCatalogFixtureInputs();
    return buildPcCatalogImportPlan({
      ...inputs,
      backgrounds: { background: [
        ...inputs.backgrounds.background.filter(bg => !(bg.name === "Acolyte" && bg.source === "XPHB")),
        entertainer, oldEntertainer, wanderer, acolyte, athlete,
      ] },
      classFiles: [
        ...inputs.classFiles,
        { file: "class/monk.json", data: { class: [monk] } },
        { file: "class/mystic.json", data: { class: [mystic] } },
        { file: "class/veteran.json", data: { class: [phbInterleaved] } },
      ],
    }, createSourceFilter({ only: [source], exclude: [] }));
  };
  const gear = (name: string, kind: PcCatalogKind, source = "XPHB") =>
    byName(plan(source).rows, name, kind).content.metadata.equipmentSuggestions;
  const text = (label: string, group?: string, quantity?: number, extra?: { pack?: number; rollLabel?: string }) =>
    ({ kind: "text", label, group, ...quantity ? { quantity } : {}, ...extra });
  const item = (name: string, group?: string, quantity?: number, source = "xphb", extra?: { pack?: number; displayName?: string }) =>
    ({ name, source, label: undefined, group, quantity, ...extra });

  test("the Entertainer's packages keep the instrument, two costumes, the other items and 11 GP in A, and 50 GP in B, in order", () => {
    expect(gear("Entertainer", "background")).toEqual([
      text("Musical instrument", "A"), item("costume", "A", 2), item("mirror", "A"), item("perfume", "A"), item("traveler's clothes", "A"),
      text("11 GP", "A"), text("50 GP", "B"),
    ]);
  });

  test("a class's gear keeps its items and quantities, and names a pick between kinds", () => {
    expect(gear("Monk", "class")).toEqual([
      item("spear", "A"), item("dagger", "A", 5), text("Musical instrument or Artisan's tools", "A"), item("explorer's pack", "A"),
      text("11 GP", "A"), text("50 GP", "B"),
    ]);
  });

  test("a keepsake is text, and a pouch stays an item followed by the coins it holds", () => {
    expect(gear("Entertainer", "background", "PHB")).toEqual([
      text("Musical instrument"), text("the favor of an admirer (love letter, lock of hair, or trinket)"),
      item("costume clothes", undefined, undefined, "phb"), item("pouch", undefined, undefined, "phb"), text("15 GP"),
    ]);
  });

  test("quantities, worth, an authored name for a kind, and coins in a purse", () => {
    expect(gear("Wanderer", "background")).toEqual([
      text("sticks of incense", undefined, 5), text("small piece of jewelry (worth 10 GP 5 SP)"), text("Gaming Set (same as above)"),
      text("Simple weapon", undefined, 2), text("purse"), text("20 GP"),
    ]);
  });

  test("a 2024 background keeps the linked item identity beside authored displayName and omits pack on a single pack", () => {
    expect(gear("Acolyte", "background")).toEqual([
      item("book", "A", undefined, "xphb", { displayName: "Book (Prayers)" }),
      item("calligrapher's supplies", "A"),
      item("holy symbol", "A"),
      item("parchment", "A", 10),
      item("rations", "A", 3, "xphb", { displayName: "Rations (3 days' worth)" }),
      text("8 GP", "A"),
      text("50 GP", "B"),
    ]);
  });

  test("Athlete keeps repeated a/b packs separate from each other and from the trailing common row and coins", () => {
    expect(gear("Athlete", "background", "MOT")).toEqual([
      text("bronze discus", "a", undefined, { pack: 0 }),
      text("leather ball", "b", undefined, { pack: 0 }),
      text("lucky charm", "a", undefined, { pack: 1 }),
      text("past trophy", "b", undefined, { pack: 1 }),
      item("traveler's clothes", undefined, undefined, "phb", { pack: 2 }),
      item("pouch", undefined, undefined, "phb", { pack: 2 }),
      text("10 GP", undefined, undefined, { pack: 2 }),
    ]);
  });

  test("Mystic carries pack ordinals across both item and text suggestions and emits goldAlternative as a roll suggestion", () => {
    expect(gear("Mystic", "class", "UATheMysticClass")).toEqual([
      item("spear", "a", undefined, "phb", { pack: 0 }),
      item("mace", "b", undefined, "phb", { pack: 0 }),
      item("leather armor", "a", undefined, "phb", { pack: 1 }),
      item("studded leather armor", "b", undefined, "phb", { pack: 1 }),
      item("light crossbow", "a", undefined, "phb", { pack: 2 }),
      item("crossbow bolts (20)", "a", undefined, "phb", { pack: 2 }),
      text("Simple weapon", "b", undefined, { pack: 2 }),
      item("scholar's pack", "a", undefined, "phb", { pack: 3 }),
      item("explorer's pack", "b", undefined, "phb", { pack: 3 }),
      { kind: "text", label: "Or roll starting gold", rollLabel: "5d4 × 10 GP", pack: 4 },
    ]);
  });

  test("a PHB class with repeated a/b and an intervening common row preserves order, items, coins and goldAlternative", () => {
    expect(gear("Veteran", "class", "PHB")).toEqual([
      item("chain mail", "a", undefined, "phb", { pack: 0 }),
      item("leather armor", "b", undefined, "phb", { pack: 0 }),
      item("longbow", "b", undefined, "phb", { pack: 0 }),
      item("arrows (20)", "b", undefined, "phb", { pack: 0 }),
      item("explorer's pack", undefined, undefined, "phb", { pack: 1 }),
      item("pouch", undefined, undefined, "phb", { pack: 1 }),
      text("15 GP", undefined, undefined, { pack: 1 }),
      text("Martial weapon", "a", undefined, { pack: 2 }),
      item("shield", "a", undefined, "phb", { pack: 2 }),
      item("handaxe", "b", 2, "phb", { pack: 2 }),
      { kind: "text", label: "Or roll starting gold", rollLabel: "5d4 × 10 GP", pack: 3 },
    ]);
  });

  test("the converted gear passes the catalog's write validation", () => {
    const cases = [
      ["Entertainer", "background", "XPHB"], ["Monk", "class", "XPHB"], ["Wanderer", "background", "XPHB"],
      ["Acolyte", "background", "XPHB"], ["Athlete", "background", "MOT"], ["Mystic", "class", "UATheMysticClass"],
      ["Veteran", "class", "PHB"],
    ] as const;
    for (const [name, kind, source] of cases) {
      const metadata = { equipmentSuggestions: JSON.parse(JSON.stringify(gear(name, kind, source))) as unknown };
      expect(validatePcCatalogOption({ kind, name, description: "Gear.", metadata })).toMatchObject({ ok: true });
    }
  });
});

describe("lineage rows hold only their difference from their species (P8-speed)", () => {
  const realPlan = () => buildPcCatalogImportPlan(pcBuilderRealInputs(), createSourceFilter({ only: ["XPHB", "SCAG"] }));

  test("Drow unlocks Faerie Fire and Darkness with independent daily uses", () => {
    const drow = byName(realPlan().rows, "Elf – Drow Lineage", "lineage");
    const spells = drow.content.metadata.spellSuggestions?.filter(spell => spell.spellGrant?.daily) ?? [];
    const daily = { uses: 1, per: "group", recovery: "long" };
    expect(spells).toMatchObject([
      { name: "faerie fire", level: 3, spellGrant: { daily } },
      { name: "darkness", level: 5, spellGrant: { daily } },
    ]);
    const lists = spells.map(pcSharedDailyListKey);
    expect(lists).not.toContain(undefined);
    expect(lists[0]).not.toBe(lists[1]);
  });

  test("real Dragonborn (Red) and High Elf drop every grant equal to their species while Wood Elf keeps 35 ft. and Drow keeps 120 ft. darkvision", () => {
    const { rows } = realPlan();
    const dragonborn = byName(rows, "Dragonborn", "species");
    const red = byName(rows, "Dragonborn (Red)", "lineage");
    expect(dragonborn.content.metadata).toMatchObject({ speeds: { walk: 30 }, senses: { darkvision: 60 } });
    expect(red.content.metadata.speeds).toBeUndefined();
    expect(red.content.metadata.senses).toBeUndefined();
    expect(red.content.metadata.defenses).toMatchObject([{ category: "resistances", value: "fire" }]);
    expect(red.content.metadata.replacesParentGrants).toEqual(["resist-1"]);
    expect(red.content.metadata.proficiencies).toBeUndefined();
    expect(red.content.choices).toEqual([]);
    expect(red.content.sections.length).toBeGreaterThan(0);

    const elf = byName(rows, "Elf", "species");
    const highElf = byName(rows, "Elf – High Elf Lineage", "lineage");
    const woodElf = byName(rows, "Elf – Wood Elf Lineage", "lineage");
    const drow = byName(rows, "Elf – Drow Lineage", "lineage");
    expect(elf.content.choices.map(choice => choice.key)).toContain("skill-1");
    expect(highElf.content.metadata.speeds).toBeUndefined();
    expect(highElf.content.metadata.senses).toBeUndefined();
    expect(highElf.content.choices.map(choice => choice.key)).not.toContain("skill-1");
    expect(highElf.content.choices.map(choice => choice.key)).toEqual(expect.arrayContaining(["spellcasting-ability", "spells-1-known-1-_-1"]));
    expect(woodElf.content.metadata.speeds).toEqual({ walk: 35 });
    expect(woodElf.content.metadata.senses).toBeUndefined();
    expect(woodElf.content.choices.map(choice => choice.key)).not.toContain("skill-1");
    expect(drow.content.metadata.speeds).toBeUndefined();
    expect(drow.content.metadata.senses).toEqual({ darkvision: 120 });
    expect(drow.content.choices.map(choice => choice.key)).not.toContain("skill-1");
  });

  test("coverage: no lineage in the real fixture repeats any speed, sense, proficiency, ability increase, spell suggestion, choice or feature reference of its species", () => {
    const { rows } = realPlan();
    const byKey = new Map(rows.map(row => [row.key, row]));
    const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    let duplicates = 0;
    for (const row of rows) {
      if (row.kind !== "lineage") continue;
      const parentKey = row.references.find(ref => ref.relation === "parent")?.target.key;
      const species = parentKey ? byKey.get(parentKey) : undefined;
      expect(species, `missing parent ${parentKey ?? "(none)"} for ${row.key}`).toBeDefined();
      if (!species) continue;
      const sm = species.content.metadata;
      const lm = row.content.metadata;
      for (const [mode, distance] of Object.entries(lm.speeds ?? {})) if (sm.speeds?.[mode] === distance) duplicates += 1;
      for (const [sense, distance] of Object.entries(lm.senses ?? {})) if (sm.senses?.[sense] === distance) duplicates += 1;
      for (const entry of lm.proficiencies ?? []) if ((sm.proficiencies ?? []).some(other => eq(entry, other))) duplicates += 1;
      for (const entry of lm.abilityIncreases ?? []) if ((sm.abilityIncreases ?? []).some(other => eq(entry, other))) duplicates += 1;
      for (const entry of lm.spellSuggestions ?? []) if ((sm.spellSuggestions ?? []).some(other => eq(entry, other))) duplicates += 1;
      for (const choice of row.content.choices) if (species.content.choices.some(other => eq(choice, other))) duplicates += 1;
      for (const ref of row.references) {
        if ((ref.relation === "feature" || ref.relation === "grant" || ref.relation === "progression")
          && species.references.some(other => eq(ref, other))) duplicates += 1;
      }
    }
    expect(duplicates).toBe(0);
  });

  test("subrace lineages drop equal fixed proficiencies, languages and ability increases while keeping their own additions", () => {
    const inputs = {
      classFiles: [],
      backgrounds: {},
      feats: {},
      optionalFeatures: {},
      races: {
        race: [{
          name: "Dwarf", source: "PHB", size: ["M"], speed: 25, darkvision: 60,
          ability: [{ con: 2 }],
          languageProficiencies: [{ common: true, dwarvish: true }],
          weaponProficiencies: [{ "battleaxe|phb": true }],
          entries: [{ name: "Darkvision", entries: ["60 feet."] }],
        }],
        subrace: [{
          name: "Hill", raceName: "Dwarf", raceSource: "PHB", source: "PHB",
          ability: [{ wis: 1 }],
          entries: [{ name: "Dwarven Toughness", entries: ["Hit point maximum increases by 1."] }],
        }],
      },
    };
    const { rows } = buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["PHB"], exclude: [] }));
    const dwarf = byName(rows, "Dwarf", "species");
    const hill = rows.find(row => row.kind === "lineage")!;
    expect(hill).toBeDefined();
    expect(dwarf.content.metadata.abilityIncreases).toEqual([{ ability: "con", amount: 2 }]);
    expect(dwarf.content.metadata.proficiencies?.map(entry => `${entry.kind}:${entry.value}`)).toEqual(
      expect.arrayContaining(["language:common", "language:dwarvish", "weapon:battleaxe"]),
    );
    expect(hill.content.metadata.speeds).toBeUndefined();
    expect(hill.content.metadata.senses).toBeUndefined();
    expect(hill.content.metadata.proficiencies).toBeUndefined();
    expect(hill.content.metadata.abilityIncreases).toEqual([{ ability: "wis", amount: 1 }]);
    expect(hill.content.sections.map(section => section.title)).toEqual(["Darkvision", "Dwarven Toughness"]);
  });

  test("R3: real Ghostwise child-only import produces the exact same delta as a combined PHB+SCAG import without writing excluded PHB Halfling", () => {
    const inputs = pcBuilderGhostwiseInputs();
    const combined = buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["PHB", "SCAG"], exclude: [] }));
    const childOnly = buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["SCAG"], exclude: [] }));

    expect(childOnly.invalid).toEqual([]);
    expect(childOnly.unsupported).toEqual([]);
    expect(childOnly.rows.some(row => row.source === "PHB")).toBe(false);
    expect(childOnly.excluded).toContainEqual(expect.objectContaining({ label: "species:halfling|phb" }));

    const combinedGhostwise = byName(combined.rows, "Ghostwise", "lineage");
    const childOnlyGhostwise = byName(childOnly.rows, "Ghostwise", "lineage");
    expect(childOnlyGhostwise).toEqual(combinedGhostwise);
    expect(childOnlyGhostwise.content.metadata.speeds).toBeUndefined();
    expect(childOnlyGhostwise.content.metadata.proficiencies).toBeUndefined();
    expect(childOnlyGhostwise.content.metadata.abilityIncreases).toEqual([{ ability: "wis", amount: 1 }]);
    expect(childOnlyGhostwise.references).toEqual([{ relation: "parent", target: { kind: "species", key: "species:halfling|phb" } }]);
    expect(childOnlyGhostwise.content.sections.map(section => section.title)).toContain("Silent Speech");
  });

  test("R3: child-only lineage stripping against an excluded parent preserves distinct grants, choices and references", () => {
    const inputs = {
      classFiles: [],
      backgrounds: { background: [] },
      optionalFeatures: { optionalfeature: [] },
      feats: {
        feat: [
          { name: "Shared Feat", source: "PHB", entries: ["Inherited feat."] },
          { name: "Lineage Feat", source: "SCAG", entries: ["Distinct lineage feat."] },
        ],
      },
      races: {
        race: [{
          name: "Aetherborn", source: "PHB", size: ["M"], speed: 30, darkvision: 60,
          ability: [{ dex: 2 }],
          languageProficiencies: [{ common: true }],
          skillProficiencies: [{ choose: { from: ["perception", "stealth"], count: 1 } }],
          feats: [{ "shared feat|phb": true }],
          entries: [{ name: "Base", entries: ["Base trait."] }],
        }],
        subrace: [{
          name: "Windrunner", raceName: "Aetherborn", raceSource: "PHB", source: "SCAG",
          speed: 35, darkvision: 120,
          ability: [{ wis: 1 }],
          languageProficiencies: [{ sylvan: true }],
          feats: [{ "shared feat|phb": true, "lineage feat|scag": true }],
          entries: [{ name: "Gale Step", entries: ["Move like the wind."] }],
        }],
      },
    };
    const combined = buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["PHB", "SCAG"], exclude: [] }));
    const childOnly = buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["SCAG"], exclude: [] }));

    expect(childOnly.rows.some(row => row.source === "PHB")).toBe(false);
    const combinedLineage = combined.rows.find(row => row.kind === "lineage")!;
    const childOnlyLineage = childOnly.rows.find(row => row.kind === "lineage")!;
    expect(childOnlyLineage).toEqual(combinedLineage);
    expect(childOnlyLineage.content.metadata.speeds).toEqual({ walk: 35 });
    expect(childOnlyLineage.content.metadata.senses).toEqual({ darkvision: 120 });
    expect(childOnlyLineage.content.metadata.abilityIncreases).toEqual([{ ability: "wis", amount: 1 }]);
    expect(childOnlyLineage.content.metadata.proficiencies?.map(entry => `${entry.kind}:${entry.value}`)).toEqual(["language:sylvan"]);
    expect(childOnlyLineage.content.choices).toEqual([]);
    expect(childOnlyLineage.references).toEqual([
      { relation: "parent", target: { kind: "species", key: "species:aetherborn|phb" } },
      { relation: "grant", target: { kind: "feat", key: "feat:lineage feat|scag" } },
    ]);
  });
});

// Step 05: one answer per verified optional-feature progression. The shapes are the pinned 5etools records
// (class-fighter.json Battle Master XPHB and PHB, subclassFeature Maneuver Options XPHB and TCE, class-monk.json
// Way of the Four Elements PHB and its Elemental Disciplines), trimmed to the fields the converter reads.
describe("an optional-feature progression and the feature that lists the same picks (05)", () => {
  const MANEUVERS = ["Ambush", "Parry", "Rally", "Riposte", "Trip Attack"];
  const bm = { className: "Fighter", classSource: "XPHB", subclassShortName: "Battle Master", subclassSource: "XPHB", source: "XPHB" };
  const uid = (name: string, level: number) => `${name}|Fighter|XPHB|Battle Master|XPHB|${level}`;
  const maneuverRows = (featureType: string[] = ["MV:B"]) => MANEUVERS.map(name => ({ name, source: "XPHB", featureType, entries: [`${name}.`] }));
  /**
   * `tactician`: a second subclass that shows the same Maneuver Options without a progression of its own, printed in
   * the source given, linking it directly or through a heading feature of its own. `drill`: a separately named list of
   * the same family on the Battle Master heading, counted (three of the five) or not. `beside`: another counted list of
   * three of the first four maneuvers inside Maneuver Options, before or after the audited one, named or not.
   */
  type Patch = {
    optionsLevel?: number; count?: number; listed?: string[]; featureType?: string[];
    tactician?: { source: string; through?: "heading" }; drill?: "counted" | "uncounted";
    beside?: { order: "before" | "after"; name?: string };
  };
  function xphbInputs({ optionsLevel = 3, count = 3, listed = MANEUVERS.map(name => `${name}|XPHB`), featureType, tactician, drill, beside }: Patch = {}) {
    const heading = (level: number, children: string[]) => children.map(name => ({ type: "refSubclassFeature", subclassFeature: uid(name, level) }));
    const drillList = { type: "options", name: "Drill", ...(drill === "counted" ? { count: 3 } : {}),
      entries: MANEUVERS.map(name => ({ type: "refOptionalfeature", optionalfeature: `${name}|XPHB` })) };
    const tacticianUid = tactician && `Tactician|Fighter|XPHB|Tactician|${tactician.source}|${optionsLevel}`;
    const audited = { type: "options", count, entries: listed.map(optionalfeature => ({ type: "refOptionalfeature", optionalfeature })) };
    const other = beside && { type: "options", ...(beside.name ? { name: beside.name } : {}), count: 3,
      entries: MANEUVERS.slice(0, 4).map(name => ({ type: "refOptionalfeature", optionalfeature: `${name}|XPHB` })) };
    const options = { ...bm, name: "Maneuver Options", level: optionsLevel, entries: [
      "The maneuvers are presented here in alphabetical order.",
      ...(other ? beside.order === "before" ? [other, audited] : [audited, other] : [audited]),
    ] };
    return {
      classFiles: [{ file: "class/class-fighter.json", data: {
        class: [{
          name: "Fighter", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 },
          classFeatures: [{ classFeature: "Fighter Subclass|Fighter|XPHB|3", gainSubclassFeature: true }],
        }],
        subclass: [{
          name: "Battle Master", shortName: "Battle Master", source: "XPHB", className: "Fighter", classSource: "XPHB", edition: "one",
          optionalfeatureProgression: [{ name: "Maneuvers", featureType: ["MV:B"], progression: { 3: 3, 7: 5, 10: 7, 15: 9 } }],
          subclassFeatures: [uid("Battle Master", 3), uid("Know Your Enemy", 7)],
        }, ...(tactician ? [{
          name: "Tactician", shortName: "Tactician", source: tactician.source, className: "Fighter", classSource: "XPHB",
          subclassFeatures: [tactician.through ? tacticianUid : uid("Maneuver Options", optionsLevel)],
        }] : [])],
        classFeature: [{ name: "Fighter Subclass", source: "XPHB", className: "Fighter", classSource: "XPHB", level: 3, entries: ["Choose a subclass."] }],
        subclassFeature: [
          { ...bm, name: "Battle Master", level: 3, entries: [
            "{@i Master Sophisticated Battle Maneuvers}",
            ...heading(3, optionsLevel === 3 ? ["Combat Superiority", "Student of War", "Maneuver Options"] : ["Combat Superiority", "Student of War"]),
            ...(drill ? [drillList] : []),
          ] },
          { ...bm, name: "Combat Superiority", level: 3, entries: ["You learn three maneuvers of your choice. You learn two additional maneuvers when you reach Fighter levels 7, 10, and 15."] },
          { ...bm, name: "Student of War", level: 3, entries: ["You gain proficiency with one type of Artisan's Tools of your choice."] },
          { ...bm, name: "Know Your Enemy", level: 7, entries: ["Discern a creature's defenses.", ...(optionsLevel === 7 ? heading(7, ["Maneuver Options"]) : [])] },
          options,
          ...(tactician?.through ? [{
            name: "Tactician", source: tactician.source, className: "Fighter", classSource: "XPHB", subclassShortName: "Tactician",
            subclassSource: tactician.source, level: optionsLevel, entries: ["Lead from the front.", ...heading(optionsLevel, ["Maneuver Options"])],
          }] : []),
        ],
      } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [{
        // An independent choice that shares the family (PHB Martial Adept).
        name: "Martial Adept", source: "XPHB", category: "G", entries: ["You learn two maneuvers."],
        optionalfeatureProgression: [{ name: "Maneuvers", featureType: ["MV:B"], progression: { "*": 2 } }],
      }] },
      optionalFeatures: { optionalfeature: maneuverRows(featureType) },
    };
  }
  const planOf = (inputs: ReturnType<typeof xphbInputs>) => buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["XPHB"] }));
  const listOf = (rows: PcCatalogImportRow[]) => byName(rows, "Maneuver Options", "subclassFeature");
  const relations = (row: PcCatalogImportRow) => row.references.filter(ref => ref.target.kind === "optionalFeature").map(ref => `${ref.relation} ${ref.target.key}`);
  const maneuverKeys = MANEUVERS.map(name => `optionalFeature:${name.toLowerCase()}|xphb`);

  test("XPHB Battle Master: the subclass's Maneuvers is the one answer, 3 then 2 at 7, 10 and 15; Maneuver Options keeps its text and links and asks and grants nothing", () => {
    const { rows, invalid, unsupported } = planOf(xphbInputs());
    expect(invalid).toEqual([]);
    expect(byName(rows, "Battle Master", "subclass").content.choices).toEqual([3, 7, 10, 15].map((level, index) => ({
      kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Maneuvers", count: index === 0 ? 3 : 2, filter: { families: ["MV:B"] }, level,
      allowances: [{ text: "When you learn new maneuvers, you can also replace one you know." }],
    })));
    const list = listOf(rows);
    expect(list.content.choices).toEqual([]);
    expect(relations(list)).toEqual(maneuverKeys.map(key => `mention ${key}`));
    expect(list.content.sections).toEqual([{ text: "The maneuvers are presented here in alphabetical order." }]);
    expect(unsupported.filter(issue => issue.label === list.key)).toEqual([]);
    // Martial Adept is a separate decision over the same family and stays one.
    expect(byName(rows, "Martial Adept", "feat").content.choices).toEqual([
      { kind: "optionalFeature", key: "optionalfeatureProgression-1-*", label: "Maneuvers", count: 2, filter: { families: ["MV:B"] }, level: undefined },
    ]);
  });

  test.each<[string, Patch, number]>([
    ["a list of a different count", { count: 2 }, 2],
    ["the same count at a level where the progression adds a different number (Fighter 7 adds two)", { optionsLevel: 7 }, 3],
    ["options of another family", { featureType: ["AS"] }, 3],
    ["a list a second subclass without the progression also gives", { tactician: { source: "XPHB" } }, 3],
  ])("%s keeps the list's own choice and links", (_, patch, count) => {
    const list = listOf(planOf(xphbInputs(patch)).rows);
    expect(list.content.choices).toEqual([{ kind: "catalog", key: expect.stringMatching(/^options-/), label: "Choose features", count, positions: expect.any(Array) }]);
    expect(relations(list)).toEqual(maneuverKeys.map(key => `feature ${key}`));
  });

  test("a list naming an option the import leaves out is not verified and keeps its choice", () => {
    const list = listOf(planOf(xphbInputs({ listed: [...MANEUVERS.slice(0, 4).map(name => `${name}|XPHB`), "Brace|TCE"] })).rows);
    expect(list.content.choices).toHaveLength(1);
  });

  // 05-R1, owner decision on 05-Q1: a verified duplicate's answer is the progression's whole family at every level, the
  // first included. Nothing narrows it to the printed list's sources or printings.
  test("with Brace (TCE) imported but not listed, Maneuver Options still goes and every Maneuvers pick stays the whole MV:B family", () => {
    const inputs = xphbInputs();
    inputs.optionalFeatures.optionalfeature.push({ name: "Brace", source: "TCE", featureType: ["MV:B"], entries: ["Brace."] });
    const { rows } = buildPcCatalogImportPlan(inputs, createSourceFilter({ exclude: [], only: ["XPHB", "TCE"] }));
    expect(rows.some(row => row.key === "optionalFeature:brace|tce")).toBe(true);
    expect(listOf(rows).content.choices).toEqual([]);
    expect(byName(rows, "Battle Master", "subclass").content.choices).toEqual([3, 7, 10, 15].map((level, index) => ({
      kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Maneuvers", count: index === 0 ? 3 : 2, filter: { families: ["MV:B"] }, level,
      allowances: [{ text: "When you learn new maneuvers, you can also replace one you know." }],
    })));
  });

  test("XPHB Warlock: Eldritch Invocation Options goes and the invocations stay the whole EI family, an off-list XGE one included", () => {
    const warlock = { className: "Warlock", classSource: "XPHB", source: "XPHB" };
    const { rows, invalid } = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/class-warlock.json", data: {
        class: [{
          name: "Warlock", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 },
          optionalfeatureProgression: [{ name: "Eldritch Invocations", featureType: ["EI"], progression: [1, 3, 3, 3, 5] }],
          classFeatures: ["Eldritch Invocations|Warlock|XPHB|1", "Eldritch Invocation Options|Warlock|XPHB|1"],
        }],
        subclass: [],
        classFeature: [
          { ...warlock, name: "Eldritch Invocations", level: 1, entries: ["You have unearthed Eldritch Invocations."] },
          { ...warlock, name: "Eldritch Invocation Options", level: 1, entries: ["The invocations are presented in alphabetical order.",
            { type: "options", count: 1, entries: ["Agonizing Blast|XPHB", "Armor of Shadows|XPHB"].map(optionalfeature => ({ type: "refOptionalfeature", optionalfeature })) }] },
        ],
      } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] },
      optionalFeatures: { optionalfeature: [["Agonizing Blast", "XPHB"], ["Armor of Shadows", "XPHB"], ["Ghostly Gaze", "XGE"]]
        .map(([name, source]) => ({ name, source, featureType: ["EI"], entries: [`${name}.`] })) },
    }, createSourceFilter({ exclude: [], only: ["XPHB", "XGE"] }));
    expect(invalid).toEqual([]);
    expect(rows.some(row => row.key === "optionalFeature:ghostly gaze|xge")).toBe(true);
    expect(byName(rows, "Eldritch Invocation Options", "classFeature").content.choices).toEqual([]);
    expect(byName(rows, "Warlock", "class").content.choices).toEqual([[1, 1], [2, 2], [5, 2]].map(([level, count]) => ({
      kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Eldritch Invocations", count, filter: { families: ["EI"] }, level,
      allowances: [{ text: "When you gain a Warlock level, you can replace one invocation with another you qualify for. Not one that another of yours requires." }],
    })));
  });

  // 05-R2. Only the audited list is the duplicate: owner printing, the feature showing it, the list and the group.
  test("a separately named drill of the same family and count on the level-3 heading stays its own choice; Maneuver Options still goes", () => {
    const { rows } = planOf(xphbInputs({ drill: "counted" }));
    expect(listOf(rows).content.choices).toEqual([]);
    const heading = byName(rows, "Battle Master", "subclassFeature");
    expect(heading.content.choices).toEqual([{ kind: "catalog", key: "options-5", label: "Drill", count: 3, positions: expect.any(Array) }]);
    expect(relations(heading)).toEqual(maneuverKeys.map(key => `feature ${key}`));
  });

  test("an uncounted list of the same family that the audit does not name keeps its manual choice and its links", () => {
    const { rows, unsupported } = planOf(xphbInputs({ drill: "uncounted" }));
    const heading = byName(rows, "Battle Master", "subclassFeature");
    expect(heading.content.choices).toEqual([expect.objectContaining({ kind: "manual", key: "options-5", label: "Drill" })]);
    expect(relations(heading)).toEqual(maneuverKeys.map(key => `feature ${key}`));
    expect(unsupported).toContainEqual({ label: heading.key, message: "Mixed or unsupported entry options." });
  });

  // 05-R2. A list is identified by its position and its own name. Each audited list is unnamed at its pinned position.
  const choiceTargets = (row: PcCatalogImportRow) => row.content.choices.map(choice => [choice.key, "label" in choice ? choice.label : "", "positions" in choice
    ? choice.positions.map(position => `${row.references[position].relation} ${row.references[position].target.key}`) : []]);
  const firstFour = maneuverKeys.slice(0, 4);

  test("a named Drill after the audited list keeps its own choice of four; the audited list still goes", () => {
    const list = listOf(planOf(xphbInputs({ beside: { order: "after", name: "Drill" } })).rows);
    expect(choiceTargets(list)).toEqual([["options-3", "Drill", firstFour.map(key => `feature ${key}`)]]);
    expect(relations(list)).toEqual([...maneuverKeys.map(key => `mention ${key}`), ...firstFour.map(key => `feature ${key}`)]);
  });

  test("a named Drill before the audited list takes its position and stays; the shifted list cannot be verified and stays too", () => {
    const list = listOf(planOf(xphbInputs({ beside: { order: "before", name: "Drill" } })).rows);
    expect(choiceTargets(list)).toEqual([
      ["options-2", "Drill", firstFour.map(key => `feature ${key}`)],
      ["options-3", "Choose features", maneuverKeys.map(key => `feature ${key}`)],
    ]);
  });

  test("an unnamed second list makes the audited one ambiguous: both keep their choices and links", () => {
    const list = listOf(planOf(xphbInputs({ beside: { order: "after" } })).rows);
    expect(choiceTargets(list)).toEqual([
      ["options-2", "Choose features", maneuverKeys.map(key => `feature ${key}`)],
      ["options-3", "Choose features", firstFour.map(key => `feature ${key}`)],
    ]);
  });

  // 05-R3. An owner the filter leaves out still reaches the shared feature it links: a narrow upsert keeps the list.
  test.each<[string, Patch["tactician"]]>([
    ["directly", { source: "TCE" }],
    ["through a heading feature of its own", { source: "TCE", through: "heading" }],
  ])("a Tasha's subclass without the progression that links Maneuver Options %s keeps the list, imported with it or left out", (_, tactician) => {
    const inputs = xphbInputs({ tactician });
    for (const only of [["XPHB", "TCE"], ["XPHB"]]) {
      const { rows, excluded } = buildPcCatalogImportPlan(inputs, createSourceFilter({ exclude: [], only }));
      expect(rows.some(row => row.name === "Tactician" && row.kind === "subclass")).toBe(only.includes("TCE"));
      expect(excluded.map(issue => issue.label).includes("subclass:tactician|fighter|xphb|tce")).toBe(!only.includes("TCE"));
      const list = listOf(rows);
      expect(list.content.choices).toEqual([{ kind: "catalog", key: "options-2", label: "Choose features", count: 3, positions: expect.any(Array) }]);
      expect(relations(list)).toEqual(maneuverKeys.map(key => `feature ${key}`));
    }
  });

  const fe = { className: "Monk", classSource: "PHB", subclassShortName: "Four Elements", subclassSource: "PHB", source: "PHB" };
  const DISCIPLINES = ["Elemental Attunement", "Fangs of the Fire Snake", "Water Whip", "Fist of Unbroken Air"];
  const pb = { className: "Fighter", classSource: "PHB", subclassShortName: "Battle Master", subclassSource: "PHB", source: "PHB" };
  /**
   * `attunement: false`: the input lacks Elemental Attunement, which the progression still requires and the list still
   * names. `onlyAttunement`: Elemental Attunement is the only discipline in the input.
   */
  const phbInputs = ({ attunement = true, onlyAttunement = false } = {}) => ({
    classFiles: [{ file: "class/class-monk.json", data: {
      class: [
        { name: "Monk", source: "PHB", hd: { number: 1, faces: 8 }, classFeatures: [{ classFeature: "Monastic Tradition|Monk||3", gainSubclassFeature: true }] },
        { name: "Monk", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, classFeatures: [{ classFeature: "Monk Subclass|Monk|XPHB|3", gainSubclassFeature: true }] },
      ],
      subclass: [{
        name: "Way of the Four Elements", shortName: "Four Elements", source: "PHB", className: "Monk", classSource: "PHB",
        optionalfeatureProgression: [{ name: "Elemental Disciplines", featureType: ["ED"], progression: { 3: 2, 6: 3, 11: 4, 17: 5 }, required: { 3: ["Elemental Attunement|PHB"] } }],
        subclassFeatures: ["Way of the Four Elements|Monk||Four Elements||3", "Extra Elemental Discipline|Monk||Four Elements||6"],
      }, {
        // The same tradition under the XPHB Monk, as class-monk.json copies it.
        name: "Way of the Four Elements", shortName: "Four Elements", source: "PHB", className: "Monk", classSource: "XPHB",
        _copy: { name: "Way of the Four Elements", source: "PHB", shortName: "Four Elements", className: "Monk", classSource: "PHB" },
      }],
      classFeature: [
        { name: "Monastic Tradition", source: "PHB", className: "Monk", classSource: "PHB", level: 3, entries: ["Choose a tradition."] },
        { name: "Monk Subclass", source: "XPHB", className: "Monk", classSource: "XPHB", level: 3, entries: ["Choose a subclass."] },
      ],
      subclassFeature: [
        { ...fe, name: "Way of the Four Elements", level: 3, entries: ["You harness the elements.", { type: "refSubclassFeature", subclassFeature: "Elemental Disciplines|Monk||Four Elements||3" }] },
        { ...fe, name: "Elemental Disciplines", level: 3, entries: ["The elemental disciplines are presented in alphabetical order.", { type: "options", count: 2, entries: DISCIPLINES.map(optionalfeature => ({ type: "refOptionalfeature", optionalfeature })) }] },
        { ...fe, name: "Extra Elemental Discipline", level: 6, entries: ["You learn one additional elemental discipline of your choice."] },
      ],
    } }, { file: "class/class-fighter.json", data: {
      class: [{ name: "Fighter", source: "PHB", hd: { number: 1, faces: 10 }, classFeatures: [{ classFeature: "Martial Archetype|Fighter||3", gainSubclassFeature: true }] }],
      subclass: [{
        name: "Battle Master", shortName: "Battle Master", source: "PHB", className: "Fighter", classSource: "PHB",
        optionalfeatureProgression: [{ name: "Maneuvers", featureType: ["MV:B"], progression: { 3: 3, 7: 5, 10: 7, 15: 9 } }],
        subclassFeatures: ["Battle Master|Fighter||Battle Master||3"],
      }],
      classFeature: [{ name: "Martial Archetype", source: "PHB", className: "Fighter", classSource: "PHB", level: 3, entries: ["Choose an archetype."] }],
      subclassFeature: [
        { ...pb, name: "Battle Master", level: 3, entries: ["Martial techniques.", ...["Maneuvers|Fighter||Battle Master||3", "Maneuver Options|Fighter||Battle Master||3|TCE"].map(subclassFeature => ({ type: "refSubclassFeature", subclassFeature }))] },
        { ...pb, name: "Maneuvers", level: 3, entries: ["The maneuvers are presented in alphabetical order.", { type: "options", count: 3, entries: ["Parry", "Rally", "Riposte"].map(optionalfeature => ({ type: "refOptionalfeature", optionalfeature })) }] },
        { ...pb, name: "Maneuver Options", source: "TCE", level: 3, isClassFeatureVariant: true, entries: [
          "{@i 3rd-level fighter {@variantrule optional class features|tce|optional feature}}",
          "If you have access to maneuvers, the following maneuvers are added to the list of options available to you.",
          { type: "entries", entries: [{ type: "options", entries: ["Ambush|TCE", "Brace|TCE"].map(optionalfeature => ({ type: "refOptionalfeature", optionalfeature })) }] },
        ] },
      ],
    } }],
    races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] },
    optionalFeatures: { optionalfeature: [
      ...DISCIPLINES.filter(name => name === "Elemental Attunement" ? attunement : !onlyAttunement).map(name => ({ name, source: "PHB", featureType: ["ED"], entries: [`${name}.`] })),
      ...["Parry", "Rally", "Riposte"].map(name => ({ name, source: "PHB", featureType: ["MV:B"], entries: [`${name}.`] })),
      ...["Ambush", "Brace"].map(name => ({ name, source: "TCE", featureType: ["MV:B"], entries: [`${name}.`] })),
    ] },
  });
  const phbPlan = (options?: { attunement?: boolean; onlyAttunement?: boolean }) =>
    buildPcCatalogImportPlan(phbInputs(options), createSourceFilter({ exclude: [], only: ["PHB", "TCE", "XPHB"], includeReprinted: true }));
  const traditions = (rows: PcCatalogImportRow[]) => rows.filter(row => row.kind === "subclass" && row.name === "Way of the Four Elements");
  const ATTUNEMENT = "optionalFeature:elemental attunement|phb";
  /** The tradition's links to disciplines, and its free picks as the live ED family. */
  const disciplineLinks = (row: PcCatalogImportRow) => row.references.filter(ref => ref.target.kind === "optionalFeature").map(ref => [ref.relation, ref.target.key, ref.level]);
  const FAMILY_PICKS = [3, 6, 11, 17].map(level => ({
    kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] }, level,
    allowances: [{ text: "When you learn a new discipline, you can also replace one you know." }],
  }));

  const exchanges = [[3, 0], [6, 0, 3], [11, 0, 3, 6], [17, 0, 3, 6, 11]].flatMap(([level, ...earlier]) => earlier.map(slot => ({
    kind: "optionalFeature", key: `monk-ed-${level}-${slot}`, label: "Replacement discipline", count: 1, level,
    filter: { families: ["ED"] }, branch: { groupId: `monk-ed-${level}`, alternativeId: String(slot) },
  })));
  const disciplineChoices = (row: PcCatalogImportRow) => row.key.includes("|xphb|")
    ? [...FAMILY_PICKS, ...exchanges] : FAMILY_PICKS;

  // Each ordinary pick still uses the live family. On the revised Monk, only the selected
  // exchange branch adds a replacement, which suspends the earlier discipline until Undo.
  test("both Way of the Four Elements owners grant Elemental Attunement at 3 and pick one from the ED family at 3, 6, 11 and 17", () => {
    const { rows, invalid, unresolved } = phbPlan();
    expect(invalid).toEqual([]);
    expect(unresolved).toEqual([]);
    const owners = traditions(rows);
    expect(owners.map(row => row.key)).toEqual(["subclass:four elements|monk|phb|phb", "subclass:four elements|monk|xphb|phb"]);
    for (const tradition of owners) {
      expect(disciplineLinks(tradition)).toEqual([["grant", ATTUNEMENT, 3]]);
      expect(tradition.content.choices).toEqual(disciplineChoices(tradition));
    }
    const list = byName(rows, "Elemental Disciplines", "subclassFeature");
    expect(list.content.choices).toEqual([]);
    expect(relations(list)).toEqual(DISCIPLINES.map(name => `mention optionalFeature:${name.toLowerCase()}|phb`));
  });

  test("with Elemental Attunement the only discipline in the input the owners are unchanged: no fixed list, and no free pick named by the grant", () => {
    const { rows, invalid, unresolved } = phbPlan({ onlyAttunement: true });
    expect(invalid).toEqual([]);
    const owners = traditions(rows);
    expect(owners).toHaveLength(2);
    for (const tradition of owners) {
      expect(unresolved.filter(issue => issue.label === tradition.key)).toEqual([]);
      expect(disciplineLinks(tradition)).toEqual([["grant", ATTUNEMENT, 3]]);
      expect(tradition.content.choices).toEqual(disciplineChoices(tradition));
    }
    // The list names disciplines the input lacks, so it is not verified and keeps its own choice (as any such list does).
    expect(byName(rows, "Elemental Disciplines", "subclassFeature").content.choices).toHaveLength(1);
  });

  test("with Elemental Attunement missing from the input the grant stays pending and reported, one free pick stays one, and the list stays descriptive", () => {
    const { rows, invalid, unresolved } = phbPlan({ attunement: false });
    expect(invalid).toEqual([]);
    const owners = traditions(rows);
    expect(owners).toHaveLength(2);
    for (const tradition of owners) {
      expect(unresolved).toContainEqual({ label: tradition.key, message: `Missing grant "${ATTUNEMENT}".` });
      expect(disciplineLinks(tradition)).toEqual([["grant", ATTUNEMENT, 3]]);
      expect(tradition.content.choices).toEqual(disciplineChoices(tradition));
    }
    const list = byName(rows, "Elemental Disciplines", "subclassFeature");
    expect(list.content.choices).toEqual([]);
    expect(relations(list)).toEqual(DISCIPLINES.map(name => `mention optionalFeature:${name.toLowerCase()}|phb`));
  });

  test("PHB Battle Master: the counted list goes, and Tasha's uncounted Maneuver Options adds to the family without a question or a grant", () => {
    const { rows, unsupported } = phbPlan();
    expect(byName(rows, "Maneuvers", "subclassFeature").content.choices).toEqual([]);
    const tasha = rows.find(row => row.name === "Maneuver Options" && row.source === "TCE")!;
    expect(tasha.content.choices).toEqual([]);
    expect(relations(tasha)).toEqual(["mention optionalFeature:ambush|tce", "mention optionalFeature:brace|tce"]);
    expect(unsupported.filter(issue => issue.label === tasha.key)).toEqual([]);
    expect(byName(rows, "Battle Master", "subclass").content.choices.map(choice => choice.level)).toEqual([3, 7, 10, 15]);
  });
});

describe("training values by destination (02)", () => {
  // Literal shapes from the pinned 5etools data (items-base.json, class-monk/rogue.json, races.json, feats.json).
  const weapon = (name: string, source: string, category: string, property: string[], extra: Record<string, unknown> = {}) =>
    ({ name, source, type: source === "XPHB" ? "M|XPHB" : "M", weaponCategory: category, property: property.map(code => source === "XPHB" ? `${code}|XPHB` : code), ...extra });
  const itemsBase = { baseitem: [
    weapon("Scimitar", "XPHB", "martial", ["F", "L"]), weapon("Shortsword", "XPHB", "martial", ["F", "L"]),
    { ...weapon("Hand Crossbow", "XPHB", "martial", ["A", "L", "LD"]), type: "R|XPHB" }, weapon("Rapier", "XPHB", "martial", ["F"]),
    weapon("Whip", "XPHB", "martial", ["F", "R"]), weapon("Longsword", "XPHB", "martial", ["V"]), weapon("Dagger", "XPHB", "simple", ["F", "L", "T"]),
    { ...weapon("Pistol", "XPHB", "martial", ["A", "LD"]), type: "R|XPHB", firearm: true },
    weapon("Scimitar", "PHB", "martial", ["F", "L"], { reprintedAs: ["Scimitar|XPHB"] }), weapon("Longsword", "PHB", "martial", ["V"], { reprintedAs: ["Longsword|XPHB"] }),
    { name: "Lute", source: "PHB", type: "INS", reprintedAs: ["Lute|XPHB"] }, { name: "Lute", source: "XPHB", type: "INS|XPHB" },
    { name: "Yarting", source: "SCAG", type: "INS", reprintedAs: ["Yarting|FRHoF"] }, { name: "Yarting", source: "FRHoF", type: "INS|XPHB" },
    { name: "Smith's Tools", source: "PHB", type: "AT", reprintedAs: ["Smith's Tools|XPHB"] }, { name: "Smith's Tools", source: "XPHB", type: "AT|XPHB" },
  ] };
  const items = { item: [
    { name: "Horn of Valhalla, Brass", source: "DMG", type: "INS", rarity: "rare" },
    { name: "Horn of the Endless Maze", source: "WDMM", type: "INS", _copy: { name: "Horn of Valhalla, Brass", source: "DMG" } },
    { name: "Thieves' Tools", source: "XPHB", type: "T|XPHB" },
  ] };
  const monk = { name: "Monk", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, proficiency: ["str", "dex"],
    startingProficiencies: { weapons: ["simple"], weaponProficiencies: [{ simple: true, all: { fromFilter: "type=martial weapon|property=light" } }] } };
  const rogue = { name: "Rogue", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, proficiency: ["dex", "int"],
    startingProficiencies: { weaponProficiencies: [{ simple: true, all: { fromFilter: "type=martial weapon|property=finesse;light" } }] } };
  const bard = { name: "Bard", source: "PHB", hd: { number: 1, faces: 8 }, proficiency: ["dex", "cha"],
    startingProficiencies: { weapons: ["simple", "{@item hand crossbow|phb|hand crossbows}", "{@item longsword|phb|longswords}"], toolProficiencies: [{ anyMusicalInstrument: 1 }] } };
  const artificer = { name: "Artificer", source: "TCE", hd: { number: 1, faces: 8 }, proficiency: ["con", "int"],
    startingProficiencies: { weapons: ["simple", { proficiency: "firearms", optional: true }] } };
  const species = [
    { name: "Hobgoblin", source: "VGM", size: ["M"], speed: 30, weaponProficiencies: [{ choose: { fromFilter: "type=martial weapon|miscellaneous=mundane", count: 2 } }], entries: ["Hobgoblin."] },
    { name: "Leonin", source: "MOT", size: ["M"], speed: 35, languageProficiencies: [{ common: true, other: true }],
      entries: [{ type: "entries", name: "Languages", entries: ["You can speak, read, and write Common and Leonin."] }] },
    { name: "Vedalken", source: "GGR", size: ["M"], speed: 30, languageProficiencies: [{ common: true, other: true, anyStandard: 1 }],
      entries: [{ type: "entries", name: "Languages", entries: ["You can speak, read, and write Common, Vedalken, and one other language of your choice."] }] },
    // Pinned upstream records (01b77a4f): Human (Ixalan) copies the PHB Human (Q38).
    {name: "Human",source: "PHB",page: 29,srd: true,basicRules: true,reprintedAs: ["Human|XPHB"],size: ["M"],speed: 30,heightAndWeight: {baseHeight: 56,heightMod: "2d10",baseWeight: 110,weightMod: "2d4"},age: {mature: 20,max: 100},languageProficiencies: [{common: true,anyStandard: 1}],soundClip: {type: "internal",path: "races/human.opus"},entries: [{type: "entries",name: "Age",entries: ["Humans reach adulthood in their late teens and live less than a century."]},{type: "entries",name: "Size",entries: ["Humans vary widely in height and build, from barely 5 feet to well over 6 feet tall. Regardless of your position in that range, your size is Medium."]},{type: "entries",name: "Languages",entries: ["You can speak, read, and write Common and one extra language of your choice. Humans typically learn the languages of other peoples they deal with, including obscure dialects. They are fond of sprinkling their speech with words borrowed from other tongues: Orc curses, Elvish musical expressions, Dwarvish military phrases, and so on."]}],hasFluff: true,hasFluffImages: true},
    {name: "Human (Ixalan)",source: "PSX",page: 11,_copy: {name: "Human",source: "PHB",_mod: {entries: [{mode: "appendArr",items: {name: "Alignment",type: "entries",entries: ["Humans tend toward no particular alignment. The best and the worst are found among them."]}},{mode: "appendArr",items: {name: "Speed",type: "entries",entries: ["Your base walking speed is 30 feet."]}},{mode: "replaceArr",replace: "Languages",items: {name: "Languages",type: "entries",entries: ["You can speak, read, and write {@language Common} and one extra language of your choice. Or, if your campaign uses the optional rules for languages found in the previous section, your national origin determines your native language: {@language Itzocan|PSX} for the Sun Empire, {@language Coalition pidgin|PSX} for the Brazen Coalition, or {@language Vampire|PSX} for the Legion of Dusk. You still speak one additional language of your choice, and {@language Common Trade Pidgin|PSX|Common} if it exists in your campaign."]}}]}},ability: [{str: 1,dex: 1,con: 1,int: 1,wis: 1,cha: 1}],languageProficiencies: [{common: true,anyStandard: 1},{common: true,other: true,anyStandard: 1}],soundClip: {type: "internal",path: "races/human.opus"},hasFluff: true,hasFluffImages: true},
    {name: "Kor",source: "PSZ",page: 10,size: ["M"],speed: {walk: 30,climb: 30},ability: [{dex: 2,wis: 1}],age: {mature: 20,max: 100},skillProficiencies: [{athletics: true,acrobatics: true}],languageProficiencies: [{common: true,other: true}],entries: [{type: "entries",name: "Age",entries: ["Kor mature at the same rate as humans and live about as long."]},{type: "entries",name: "Alignment",entries: ["Most kor are lawful good, with a strong dedication to community and the traditions of their ancestors."]},{type: "entries",name: "Size",entries: ["Kor average nearly 6 feet tall, but are much lighter and more slender than humans. Your size is Medium."]},{type: "entries",name: "Brave",entries: ["You have advantage on saving throws against being {@condition frightened}."]},{type: "entries",name: "Climbing",entries: ["You also have a climbing speed of 30 feet as long as you are not encumbered or wearing heavy armor."]},{type: "entries",name: "Kor Climbing",entries: ["You have proficiency in the {@skill Athletics} and {@skill Acrobatics} skills."]},{type: "entries",name: "Languages",entries: ["You can speak, read, and write Common, and communicate in the silent speech of the Kor."]},{type: "entries",name: "Lucky",entries: ["When you roll a 1 on the {@dice d20} for an attack roll, ability check, or saving throw, you can reroll the die and must use the new roll."]}],hasFluff: true,hasFluffImages: true},
    { name: "Strange", source: "UNKNOWNBOOK", size: ["M"], speed: 30, toolProficiencies: [{ anyMusicalInstrument: 1 }], entries: ["Strange."] },
  ];
  const backgrounds = [
    { name: "City Watch", source: "SCAG", languageProficiencies: [{ anyStandard: 1 }], toolProficiencies: [{ anyMusicalInstrument: 1 }] },
    { name: "Sage", source: "XPHB", languageProficiencies: [{ anyStandard: 1 }], toolProficiencies: [{ anyMusicalInstrument: 1 }] },
    { name: "Haunted One", source: "VRGR", startingEquipment: [{ _: [{ item: "lute|xphb", displayName: "{@item Horror Trinket|VRGR|Horror Trinkets}" }] }] },
    // backgrounds.json: the Languages list is an item's single `entry`, outside the rules paragraphs (02-R8).
    ...([["Boros Legionnaire", ["celestial", "draconic", "goblin", "other"], "Celestial, Draconic, Goblin, or Minotaur"],
      ["Golgari Agent", ["elvish", "giant", "other"], "Elvish, Giant, or Kraul"],
      ["Izzet Engineer", ["draconic", "goblin", "other"], "Draconic, Goblin, or Vedalken"],
      ["Selesnya Initiate", ["elvish", "other", "sylvan"], "Elvish, Loxodon, or Sylvan"],
      ["Mystery Agent", ["elvish", "other"], "Elvish, or a language of your homeland"]] as const).map(([name, from, listed]) => ({
      name, source: "GGR", languageProficiencies: [{ choose: { from } }],
      entries: [{ type: "list", items: [{ type: "item", name: "Languages:", entry: `Choose one of ${listed}` }] }],
    })),
    { name: "Custom Background", source: "PHB", languageProficiencies: [{ anyStandard: 2 }], skillProficiencies: [{ any: 2 }],
      skillToolLanguageProficiencies: [{ anyLanguage: 2 }, { anyLanguage: 1, anyTool: 1 }, { anyTool: 1 }],
      entries: [{ type: "list", items: [{ type: "item", name: "Languages and Tool Proficiencies:", entry: "Two of your choice" }] }] },
  ];
  const feats = [
    { name: "Skilled", source: "XPHB", category: "O", skillToolLanguageProficiencies: [{ choose: [{ from: ["anySkill", "anyTool"], count: 3 }] }], entries: ["Skilled."] },
    { name: "Resilient", source: "XPHB", category: "G", savingThrowProficiencies: [{ choose: { from: ["str", "dex", "con", "int", "wis", "cha"] } }], entries: ["Resilient."] },
    { name: "Custom Background", source: "PHB", category: "O", skillToolLanguageProficiencies: [{ anyLanguage: 2 }, { anyLanguage: 1, anyTool: 1 }], entries: ["Custom."] },
  ];
  const inputs = (files: { itemsBase?: unknown; items?: unknown } = { itemsBase, items }) => ({
    races: { race: species, subrace: [] }, backgrounds: { background: backgrounds }, feats: { feat: feats }, optionalFeatures: { optionalfeature: [] },
    classFiles: [{ file: "class/monk.json", data: { class: [monk] } }, { file: "class/rogue.json", data: { class: [rogue] } },
      { file: "class/bard.json", data: { class: [bard] } }, { file: "class/artificer.json", data: { class: [artificer] } }],
    ...files,
  });
  const plan = (filter = createSourceFilter({ exclude: ["PHB"] }), files?: { itemsBase?: unknown; items?: unknown }) => buildPcCatalogImportPlan(inputs(files), filter);
  const choice = (row: PcCatalogImportRow, key: string) => row.content.choices.find(entry => entry.key === key);
  const valuesOf = (row: PcCatalogImportRow, key: string) => {
    const found = choice(row, key);
    return found && "values" in found ? found.values : [];
  };

  test("XPHB Monk gets the three martial Light weapons and Rogue the five Finesse-or-Light ones, by name, without a manual pick", () => {
    const { rows, unsupported } = plan();
    const weapons = (name: string) => (byName(rows, name, "class").content.metadata.startingProficiencies ?? []).filter(entry => entry.kind === "weapon");
    expect(weapons("Monk").map(entry => entry.label)).toEqual(["Simple", "Scimitar", "Shortsword", "Hand Crossbow"]);
    expect(weapons("Rogue").map(entry => entry.label)).toEqual(["Simple", "Scimitar", "Shortsword", "Hand Crossbow", "Rapier", "Whip"]);
    expect(weapons("Rogue").find(entry => entry.label === "Whip")).toEqual({ kind: "weapon", value: "whip", label: "Whip", source: "XPHB" });
    for (const name of ["Monk", "Rogue"]) {
      expect(byName(rows, name, "class").content.choices.filter(entry => entry.kind === "manual")).toEqual([]);
      // This Monk has no class table, so its missing movement and Focus columns are reported separately.
      expect(unsupported.filter(issue => issue.label === byName(rows, name, "class").key &&
        !/^(Unarmored Movement|Missing or changed focus-points)/.test(issue.message))).toEqual([]);
    }
  });

  test("a weapon pick from a filter offers that edition's printing: label-only PHB weapons by default, linked when PHB is selected", () => {
    const values = (filter: SourceFilter) => valuesOf(byName(plan(filter).rows, "Hobgoblin", "species"), "weapon-1");
    expect(values(createSourceFilter({ exclude: ["PHB"] }))).toEqual([
      { category: "weapon", value: "weapon:scimitar", label: "Scimitar" }, { category: "weapon", value: "weapon:longsword", label: "Longsword" },
    ]);
    expect(choice(byName(plan().rows, "Hobgoblin", "species"), "weapon-1")).toMatchObject({ kind: "proficiency", count: 2 });
    expect(values(createSourceFilter({ exclude: [], includeReprinted: true })).map(value => value.item)).toEqual([
      { name: "Scimitar", source: "PHB" }, { name: "Longsword", source: "PHB" },
    ]);
  });

  test("Skilled is one pick of three over typed skills and tools; alternatives stay a manual choice", () => {
    const { rows, unsupported } = plan();
    const skilled = byName(rows, "Skilled", "feat");
    expect(choice(skilled, "skill-tool-language-1")).toMatchObject({ kind: "proficiency", count: 3, label: "Choose 3 skill or tool proficiencies" });
    const values = valuesOf(skilled, "skill-tool-language-1");
    expect(values).toContainEqual({ category: "skill", value: "skill:animal handling", label: "Animal Handling" });
    expect(values).toContainEqual({ category: "tool", value: "tool:thieves-tools", label: "Thieves' Tools", item: { name: "Thieves' Tools", source: "XPHB" } });
    expect(new Set(values.map(value => value.category))).toEqual(new Set(["skill", "tool"]));
    expect(validatePcCatalogOption({ kind: "feat", name: "Skilled", description: "Skilled.", choices: skilled.content.choices } as never)).toMatchObject({ ok: true });
    const custom = byName(plan(createSourceFilter({ exclude: [] })).rows, "Custom Background", "feat");
    expect(custom.content.choices).toEqual([expect.objectContaining({ kind: "manual", key: "skill-tool-language" })]);
    expect(unsupported.some(issue => issue.label === skilled.key)).toBe(false);
  });

  test("a save choice writes to saves (07-F002), never to tools", () => {
    const resilient = byName(plan().rows, "Resilient", "feat");
    expect(valuesOf(resilient, "save-1")).toContainEqual({ category: "save", value: "save:wis", label: "Wisdom" });
    expect(valuesOf(resilient, "save-1")).toHaveLength(6);
  });

  test("a 2014 option's standard language and instrument come from the 2014 lists: PHB reference labels by default, links only for selected items", () => {
    const rows = plan().rows;
    const scag = byName(rows, "City Watch", "background");
    const sage = byName(rows, "Sage", "background");
    const labels = (row: PcCatalogImportRow, key: string) => valuesOf(row, key).map(value => value.label);
    expect(labels(scag, "language-1-anyStandard")).not.toContain("Draconic");
    expect(labels(scag, "language-1-anyStandard")).not.toContain("Common Sign Language");
    expect(labels(sage, "language-1-anyStandard")).toEqual(expect.arrayContaining(["Draconic", "Common Sign Language"]));
    // PHB Lute is a label without its excluded item. SCAG Yarting, reprinted in FRHoF, stays a 2014 label without a link.
    expect(valuesOf(scag, "tool-1-anyMusicalInstrument")).toEqual([{ category: "tool", value: "tool:lute", label: "Lute" }, { category: "tool", value: "tool:yarting", label: "Yarting" }]);
    expect(valuesOf(sage, "tool-1-anyMusicalInstrument")).toEqual([
      { category: "tool", value: "tool:lute", label: "Lute", item: { name: "Lute", source: "XPHB" } },
      { category: "tool", value: "tool:yarting", label: "Yarting", item: { name: "Yarting", source: "FRHoF" } },
    ]);
    // Horn of the Endless Maze copies a rare magic horn: it is no mundane instrument.
    expect(labels(scag, "tool-1-anyMusicalInstrument")).not.toContain("Horn of the Endless Maze");
  });

  test("without item files a tool count is a typed fallback to tools; an unknown source is reported once and reads the 2024 lists", () => {
    const { rows } = plan(undefined, {});
    expect(choice(byName(rows, "City Watch", "background"), "tool-1-anyMusicalInstrument")).toEqual({
      kind: "manual", key: "tool-1-anyMusicalInstrument", label: "Any Musical Instrument", text: "Choose 1 any musical instrument (tool).", training: { kind: "tool", count: 1 },
    });
    const { rows: full, unsupported } = plan();
    const strange = byName(full, "Strange", "species");
    expect(valuesOf(strange, "tool-1-anyMusicalInstrument").map(value => value.label)).toEqual(["Lute", "Yarting"]);
    expect(unsupported.filter(issue => issue.label === strange.key)).toEqual([{ label: strange.key, message: "Unknown edition of source UNKNOWNBOOK: the 2024 lists are offered." }]);
  });

  test("a literal \"other\" language is the one the rules text names; an unnamed one is a typed fallback, never \"Other\"", () => {
    const rows = plan().rows;
    const languages = (name: string) => (byName(rows, name, "species").content.metadata.proficiencies ?? []).filter(entry => entry.kind === "language").map(entry => entry.label);
    expect(languages("Leonin")).toEqual(["Common", "Leonin"]);
    expect(languages("Vedalken")).toEqual(["Common", "Vedalken"]);
    expect(choice(byName(rows, "Vedalken", "species"), "language-1-anyStandard")).toMatchObject({ kind: "proficiency", count: 1 });
  });

  test("with the optional sources, Human (Ixalan) gets Common and one standard language pick once, and Kor gets Common and Kor Silent Speech; neither is typed (Q38)", () => {
    const { rows, unsupported } = plan();
    const languages = (row: PcCatalogImportRow) => (row.content.metadata.proficiencies ?? []).filter(entry => entry.kind === "language");
    const languageChoices = (row: PcCatalogImportRow) => row.content.choices.filter(entry => entry.key.startsWith("language-"));
    const human = byName(rows, "Human (Ixalan)", "species");
    expect(languages(human)).toEqual([{ kind: "language", value: "common", label: "Common" }]);
    expect(languageChoices(human)).toEqual([{ kind: "proficiency", key: "language-1-anyStandard", label: "Choose language proficiencies", count: 1,
      values: ["Common", "Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc"].map(label => ({ category: "language", value: `language:${label.toLowerCase()}`, label })) }]);
    // The national variant stays in the description for the player to adjust by hand.
    expect(human.content.sections.some(section => section.text.includes("your national origin determines your native language"))).toBe(true);
    const kor = byName(rows, "Kor", "species");
    expect(languages(kor)).toEqual([{ kind: "language", value: "common", label: "Common" }, { kind: "language", value: "kor-silent-speech", label: "Kor Silent Speech" }]);
    expect(languageChoices(kor)).toEqual([]);
    expect([human, kor].flatMap(row => row.content.choices.filter(entry => entry.kind === "manual"))).toEqual([]);
    expect(unsupported.filter(issue => issue.label === human.key || issue.label === kor.key)).toEqual([]);
    // Other sources keep their reading, and the optional firearms rule stays opt-in.
    expect(choice(byName(rows, "Vedalken", "species"), "language-1-anyStandard")).toMatchObject({ kind: "proficiency", count: 1 });
    expect(choice(byName(rows, "Artificer", "class"), "starting-weapon-2-optional")).toMatchObject({ kind: "manual", training: { kind: "weapon", count: 1 }, context: "starting" });
  });

  test("a GGR background's Languages item names its \"other\" language, so the pick keeps every option; an unnamed one is typed (02-R8)", () => {
    const rows = plan().rows;
    const offered = (name: string) => valuesOf(byName(rows, name, "background"), "language-1").map(value => value.value);
    expect(offered("Boros Legionnaire")).toEqual(["language:celestial", "language:draconic", "language:goblin", "language:minotaur"]);
    expect(offered("Golgari Agent")).toEqual(["language:elvish", "language:giant", "language:kraul"]);
    expect(offered("Izzet Engineer")).toEqual(["language:draconic", "language:goblin", "language:vedalken"]);
    expect(offered("Selesnya Initiate")).toEqual(["language:elvish", "language:loxodon", "language:sylvan"]);
    const mystery = byName(rows, "Mystery Agent", "background");
    expect(mystery.content.choices).toEqual([{
      kind: "manual", key: "language-1-other", label: "Choose a language", text: "Choose 1 of Elvish, the other language this option names.", training: { kind: "language", count: 1 },
    }]);
  });

  test("PHB Custom Background asks two of its 2014 languages and tools together, as printed, and its skills apart (02-R9, 02-D2)", () => {
    const { rows, unsupported } = plan(createSourceFilter({ exclude: [] }));
    const custom = byName(rows, "Custom Background", "background");
    expect(custom.content.choices.map(entry => [entry.kind, entry.key, "count" in entry ? entry.count : undefined])).toEqual([
      ["skill", "skill-1", 2], ["proficiency", "skill-tool-language-1", 2],
    ]);
    const values = valuesOf(custom, "skill-tool-language-1");
    expect(new Set(values.map(value => value.category))).toEqual(new Set(["language", "tool"]));
    expect(values).toContainEqual(expect.objectContaining({ value: "language:draconic" }));
    expect(values).toContainEqual(expect.objectContaining({ value: "tool:lute" }));
    // The 2014 lists: no 2024 language.
    expect(values.map(value => value.label)).not.toContain("Common Sign Language");
    expect(unsupported.filter(issue => issue.label === custom.key)).toEqual([]);
    expect(validatePcCatalogOption({ kind: "background", name: "Custom Background", description: "Custom.", choices: custom.content.choices } as never)).toMatchObject({ ok: true });
  });

  test("legacy item markup in fixed weapons is the item's name; an optional firearms rule is opt-in, never a grant", () => {
    const rows = plan(createSourceFilter({ exclude: [] })).rows;
    expect(byName(rows, "Bard", "class").content.metadata.startingProficiencies?.filter(entry => entry.kind === "weapon")).toEqual([
      { kind: "weapon", value: "simple", label: "Simple" },
      { kind: "weapon", value: "hand crossbow", source: "phb", label: "Hand Crossbow" },
      { kind: "weapon", value: "longsword", source: "phb", label: "Longsword" },
    ]);
    const artificer = byName(rows, "Artificer", "class");
    expect(artificer.content.metadata.startingProficiencies).toEqual([{ kind: "weapon", value: "simple", label: "Simple" }]);
    // Asked only of a starting Artificer, never in the multiclass plan (02-R12).
    expect(choice(artificer, "starting-weapon-2-optional")).toMatchObject({ kind: "manual", label: "Optional firearms proficiency", training: { kind: "weapon", count: 1 }, context: "starting" });
  });

  test("an authored gear display name renders its markup and keeps the linked item (04-R1)", () => {
    const haunted = byName(plan(createSourceFilter({ exclude: [] })).rows, "Haunted One", "background");
    expect(haunted.content.metadata.equipmentSuggestions).toEqual([{ name: "lute", source: "xphb", displayName: "Horror Trinkets" }]);
  });
});

describe("restricted training by catalog key (02-R10)", () => {
  // As the pinned class files print them (class-rogue/barbarian/fighter/cleric/artificer/sidekick.json).
  const feature = (name: string, className: string, classSource: string, level: number, source: string, entries: unknown[]) => ({ name, className, classSource, level, source, entries });
  const subFeature = (name: string, className: string, classSource: string, subclassShortName: string, subclassSource: string, level: number, source: string, entries: unknown[]) =>
    ({ name, className, classSource, subclassShortName, subclassSource, level, source, entries });
  const hd = { number: 1, faces: 8 };
  const classFiles = [
    { file: "class/rogue.json", data: {
      class: [{ name: "Rogue", source: "PHB", hd, classFeatures: ["Expertise|Rogue|PHB|1", "Expertise|Rogue|PHB|6"] }],
      subclass: [{ name: "Scout", shortName: "Scout", className: "Rogue", classSource: "PHB", source: "XGE", subclassFeatures: ["Survivalist|Rogue|PHB|Scout|XGE|3"] }],
      classFeature: [
        feature("Expertise", "Rogue", "PHB", 1, "PHB", ["At 1st level, choose two of your skill proficiencies, or one of your skill proficiencies and your proficiency with {@item thieves' tools|phb}. Your proficiency bonus is doubled for any ability check you make that uses either of the chosen proficiencies."]),
        feature("Expertise", "Rogue", "PHB", 6, "PHB", ["At 6th level, you can choose two more of your proficiencies (in skills or with {@item thieves' tools|phb}) to gain the benefit of Expertise."]),
      ],
      subclassFeature: [subFeature("Survivalist", "Rogue", "PHB", "Scout", "XGE", 3, "XGE", ["When you choose this archetype at 3rd level, you gain proficiency in the {@skill Nature} and {@skill Survival} skills if you don't already have it. Your proficiency bonus is doubled for any ability check you make that uses either of those proficiencies."])],
    } },
    { file: "class/barbarian.json", data: {
      class: [{ name: "Barbarian", source: "PHB", hd, classFeatures: [{ classFeature: "Primal Knowledge|Barbarian|PHB|3|TCE", isClassFeatureVariant: true }] },
        { name: "Barbarian", source: "XPHB", edition: "one", hd, classFeatures: ["Primal Knowledge|Barbarian|XPHB|3"] }],
      classFeature: [
        feature("Primal Knowledge", "Barbarian", "PHB", 3, "TCE", ["When you reach 3rd level and again at 10th level, you gain proficiency in one skill of your choice from the list of skills available to barbarians at 1st level."]),
        feature("Primal Knowledge", "Barbarian", "XPHB", 3, "XPHB", ["You gain proficiency in another skill of your choice from the skill list available to Barbarians at level 1."]),
      ],
    } },
    { file: "class/fighter.json", data: {
      class: [{ name: "Fighter", source: "PHB", hd, classFeatures: [] }],
      subclass: [{ name: "Purple Dragon Knight (Banneret)", shortName: "Purple Dragon Knight (Banneret)", className: "Fighter", classSource: "PHB", source: "SCAG", subclassFeatures: ["Royal Envoy|Fighter|PHB|Purple Dragon Knight (Banneret)|SCAG|7"] }],
      subclassFeature: [subFeature("Royal Envoy", "Fighter", "PHB", "Purple Dragon Knight (Banneret)", "SCAG", 7, "SCAG", ["At 7th level, you gain proficiency in the {@skill Persuasion} skill. If you are already proficient in it, you gain proficiency in one of the following skills of your choice: {@skill Animal Handling}, {@skill Insight}, {@skill Intimidation}, or {@skill Performance}."])],
    } },
    { file: "class/cleric.json", data: {
      class: [{ name: "Cleric", source: "PHB", hd, classFeatures: [] }, { name: "Cleric", source: "XPHB", edition: "one", hd, classFeatures: ["Divine Order|Cleric|XPHB|1"] }],
      subclass: [
        { name: "Knowledge Domain", shortName: "Knowledge", className: "Cleric", classSource: "PHB", source: "PHB", subclassFeatures: ["Blessings of Knowledge|Cleric|PHB|Knowledge|PHB|1"] },
        { name: "Knowledge Domain", shortName: "Knowledge", className: "Cleric", classSource: "XPHB", source: "FRHoF", subclassFeatures: ["Blessings of Knowledge|Cleric|XPHB|Knowledge|FRHoF|3"] },
      ],
      classFeature: [
        feature("Divine Order", "Cleric", "XPHB", 1, "XPHB", ["You have dedicated yourself to one of the following sacred roles of your choice.", { type: "options", count: 1, entries: [{ type: "refClassFeature", classFeature: "Protector|Cleric|XPHB|1" }] }]),
        feature("Protector", "Cleric", "XPHB", 1, "XPHB", ["Trained for battle, you gain proficiency with {@filter Martial weapons|items|type=martial weapon} and training with {@filter Heavy armor|items|type=Heavy Armor}."]),
      ],
      subclassFeature: [
        subFeature("Blessings of Knowledge", "Cleric", "PHB", "Knowledge", "PHB", 1, "PHB", ["At 1st level, you learn two languages of your choice. You also become proficient in your choice of two of the following skills: {@skill Arcana}, {@skill History}, {@skill Nature}, or {@skill Religion}."]),
        subFeature("Blessings of Knowledge", "Cleric", "XPHB", "Knowledge", "FRHoF", 3, "FRHoF", ["You gain proficiency with one type of {@item Artisan's Tools|XPHB} of your choice and in two of the following skills of your choice: {@skill Arcana|XPHB}, {@skill History|XPHB}, {@skill Nature|XPHB}, or {@skill Religion|XPHB}. You have {@variantrule Expertise|XPHB} in those two skills."]),
      ],
    } },
    { file: "class/artificer.json", data: {
      class: [{ name: "Artificer", source: "TCE", hd, classFeatures: [] }, { name: "Artificer", source: "EFA", hd, classFeatures: [] }],
      subclass: [
        { name: "Armorer", shortName: "Armorer", className: "Artificer", classSource: "TCE", source: "TCE", subclassFeatures: ["Tools of the Trade|Artificer|TCE|Armorer|TCE|3"] },
        { name: "Armorer", shortName: "Armorer", className: "Artificer", classSource: "EFA", source: "EFA", subclassFeatures: ["Tools of the Trade|Artificer|EFA|Armorer|EFA|3"] },
      ],
      subclassFeature: [
        subFeature("Tools of the Trade", "Artificer", "TCE", "Armorer", "TCE", 3, "TCE", ["You gain proficiency with heavy armor. You also gain proficiency with {@item smith's tools|PHB}."]),
        subFeature("Tools of the Trade", "Artificer", "EFA", "Armorer", "EFA", 3, "EFA", [{ type: "entries", name: "Armor Training", entries: ["You gain training with Heavy armor."] }]),
      ],
    } },
    { file: "class/sidekick.json", data: {
      class: [{ name: "Expert Sidekick", source: "TCE", hd, classFeatures: ["Expertise|Expert Sidekick|TCE|3", "Expertise|Expert Sidekick|TCE|15"] }],
      classFeature: [3, 15].map(level => feature("Expertise", "Expert Sidekick", "TCE", level, "TCE", ["Choose two of the sidekick's skill proficiencies. The sidekick's proficiency bonus is doubled for any ability check it makes that uses any of the chosen proficiencies."])),
    } },
  ];
  const itemsBase = { baseitem: [
    { name: "Thieves' Tools", source: "PHB", type: "T" }, { name: "Smith's Tools", source: "PHB", type: "AT" }, { name: "Smith's Tools", source: "XPHB", type: "AT|XPHB" },
  ] };
  const plan = () => buildPcCatalogImportPlan({
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] }, classFiles, itemsBase, items: { item: [] },
  }, createSourceFilter({ exclude: [] }));
  const row = (rows: PcCatalogImportRow[], key: string) => {
    const found = rows.find(candidate => candidate.key === key);
    if (!found) throw new Error(`Missing ${key}`);
    return found;
  };
  const shape = (found: PcCatalogImportRow) => found.content.choices.map(choice => ({
    kind: choice.kind, key: choice.key, ...("count" in choice ? { count: choice.count } : {}), ...(choice.level ? { level: choice.level } : {}),
    ...("values" in choice ? { values: choice.values.map(value => value.value) } : {}),
  }));
  const valid = (found: PcCatalogImportRow) =>
    validatePcCatalogOption({ kind: found.kind, name: found.name, description: "Rules.", level: found.level, metadata: found.content.metadata, choices: found.content.choices } as never);
  const barbarian = ["animal handling", "athletics", "intimidation", "nature", "perception", "survival"];

  test("each audited award has its own rule, and every curated row is a valid option", () => {
    const { rows, unsupported } = plan();
    const rogue = row(rows, "classFeature:expertise|rogue|phb|6|phb");
    expect(shape(rogue)).toEqual([{ kind: "expertise", key: "expertise-1", count: 2, values: expect.arrayContaining(["skill:stealth", "tool:thieves-tools"]) }]);
    expect(shape(row(rows, "classFeature:primal knowledge|barbarian|phb|3|tce"))).toEqual([
      { kind: "skill", key: "skill-1", count: 1, values: barbarian }, { kind: "skill", key: "skill-10", count: 1, level: 10, values: barbarian },
    ]);
    expect(shape(row(rows, "classFeature:primal knowledge|barbarian|xphb|3|xphb"))).toEqual([{ kind: "skill", key: "skill-1", count: 1, values: barbarian }]);
    expect(row(rows, "subclassFeature:survivalist|rogue|phb|scout|xge|3|xge").content.metadata.proficiencies).toEqual([
      { kind: "skill", value: "nature", label: "Nature", rank: "expertise" }, { kind: "skill", value: "survival", label: "Survival", rank: "expertise" },
    ]);
    const envoy = row(rows, "subclassFeature:royal envoy|fighter|phb|purple dragon knight (banneret)|scag|7|scag");
    expect(envoy.content.metadata.proficiencies).toEqual([
      { kind: "skill", value: "persuasion", label: "Persuasion", grantId: "royal-envoy" }, { kind: "skill", value: "persuasion", label: "Persuasion", rank: "expertise" },
    ]);
    expect(envoy.content.choices).toEqual([expect.objectContaining({ kind: "proficiency", key: "skill-instead", substituteFor: "royal-envoy", count: 1 })]);
    expect(shape(envoy)[0].values).toEqual(["skill:animal handling", "skill:insight", "skill:intimidation", "skill:performance"]);
    const knowledge = row(rows, "subclassFeature:blessings of knowledge|cleric|phb|knowledge|phb|1|phb");
    expect(shape(knowledge).map(choice => [choice.key, choice.count])).toEqual([["language-1", 2], ["skill-1", 2]]);
    expect(knowledge.content.choices[1]).toMatchObject({ values: expect.arrayContaining([{ category: "skill", value: "skill:religion", label: "Religion", rank: "expertise" }]) });
    const faerun = row(rows, "subclassFeature:blessings of knowledge|cleric|xphb|knowledge|frhof|3|frhof");
    expect(shape(faerun).map(choice => [choice.key, choice.count])).toEqual([["tool-1", 1], ["skill-1", 2]]);
    expect(shape(faerun)[0].values).toContain("tool:smith-s-tools");
    for (const level of [3, 15]) {
      expect(shape(row(rows, `classFeature:expertise|expert sidekick|tce|${level}|tce`))).toEqual([{ kind: "expertise", key: "expertise-1", count: 2, values: expect.arrayContaining(["arcana"]) }]);
    }
    for (const key of ["subclassFeature:tools of the trade|artificer|tce|armorer|tce|3|tce", "subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa"]) {
      expect(row(rows, key).content.metadata.proficiencies).toContainEqual({ kind: "armor", value: "heavy", label: "Heavy", grantId: "armor-heavy" });
    }
    const protector = row(rows, "classFeature:protector|cleric|xphb|1|xphb");
    expect(protector.content.metadata.proficiencies).toEqual([{ kind: "weapon", value: "martial", label: "Martial" }, { kind: "armor", value: "heavy", label: "Heavy" }]);
    expect(row(rows, "classFeature:divine order|cleric|xphb|1|xphb").content.choices)
      .toMatchObject([{ kind: "catalog", count: 1 }]);
    // Protector is one of Divine Order's roles, not a feature every cleric gets.
    const cleric = rows.find(candidate => candidate.kind === "class" && candidate.name === "Cleric" && candidate.source === "XPHB")!;
    expect(cleric.references.filter(ref => ref.target.key === protector.key)).toEqual([]);
    for (const curated of [rogue, envoy, knowledge, faerun, protector]) expect([curated.key, valid(curated)]).toEqual([curated.key, expect.objectContaining({ ok: true })]);
    expect(unsupported.filter(issue => issue.label === rogue.key)).toEqual([]);
  });
});

describe("exclusive and linked feat increases", () => {
  const from = ["str", "dex", "con", "int", "wis", "cha"];
  const feat = [
    { name: "Ability Score Improvement", source: "XPHB", ability: [
      { choose: { from, amount: 2 }, hidden: true }, { choose: { from, count: 2 }, hidden: true },
    ] },
    ...["PHB", "XPHB"].map(source => ({ name: "Resilient", source,
      ability: [{ choose: { from, amount: 1 } }], savingThrowProficiencies: [{ choose: { from } }],
    })),
    { name: "Potent Dragonmark", source: "EFA", ability: [{ choose: { from, amount: 1 } }] },
    { name: "Boon of Fortitude", source: "XPHB", ability: [{ choose: { from }, max: 30 }] },
    { name: "Athlete", source: "XPHB", ability: [{ choose: { from: ["str", "dex"] } }] },
    { name: "Actor", source: "XPHB", ability: [{ cha: 1 }] },
  ].map(entry => ({ ...entry, entries: [entry.name] }));
  const background = [{ name: "Soldier", source: "XPHB", entries: ["Soldier"], ability: [{ choose: { weighted: { from, weights: [2, 1] } } }] }];
  const plan = buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), feats: { feat }, backgrounds: { background } }, createSourceFilter({ exclude: [], includeReprinted: true }));

  test("ASI offers one distribution capped at 20 while an epic boon can reach 30", () => {
    expect(plan.invalid).toEqual([]);
    expect(byName(plan.rows, "Ability Score Improvement", "feat").content.choices).toEqual([
      expect.objectContaining({ kind: "weightedAbility", distributions: [[2], [1, 1]], ceiling: 20, values: expect.arrayContaining([expect.objectContaining({ value: "con" })]) }),
    ]);
    expect(byName(plan.rows, "Boon of Fortitude").content.choices).toMatchObject([{ kind: "ability", ceiling: 30 }]);
    expect(byName(plan.rows, "Potent Dragonmark").content.choices).toMatchObject([{ kind: "ability", key: "dragonmark-ability", ceiling: 20 }]);
  });

  test("a feat or background increase with no printed maximum stops at 20, chosen, weighted or fixed", () => {
    expect(byName(plan.rows, "Athlete").content.choices).toMatchObject([{ kind: "ability", ceiling: 20 }]);
    expect(byName(plan.rows, "Actor").content.metadata.abilityIncreases).toEqual([{ ability: "cha", amount: 1, ceiling: 20 }]);
    expect(byName(plan.rows, "Soldier", "background").content.choices).toContainEqual(expect.objectContaining({ kind: "weightedAbility", ceiling: 20 }));
  });

  test.each([["XPHB", "untrained"], ["PHB", "any"]])("Resilient (%s) asks once for both benefits", (source, linkedSave) => {
    const resilient = plan.rows.find(row => row.name === "Resilient" && row.source === source);
    expect(resilient?.content.choices).toMatchObject([{ kind: "ability", linkedSave, count: 1, amount: 1, ceiling: 20 }]);
    expect(resilient?.content.metadata.proficiencies).toBeUndefined();
  });
});

describe("defenses and senses", () => {
  test("Scion selects one plane for both its cantrip and resistance", () => {
    const planes = ["Chaotic Outer Plane", "Evil Outer Plane", "Good Outer Plane", "Lawful Outer Plane", "The Outlands"];
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [{
        name: "Scion of the Outer Planes", source: "SatO", resist: [{ choose: { from: ["poison", "necrotic", "radiant", "force", "psychic"] } }],
        additionalSpells: planes.map(name => ({ name, known: { _: [name === "The Outlands" ? "guidance" : "light"] } })),
      }] },
    }, createSourceFilter({ only: ["SatO"] }));
    const { metadata, choices } = byName(rows, "Scion of the Outer Planes").content;
    expect(choices).toEqual([]);
    expect(metadata.groups?.[0].alternatives).toHaveLength(5);
    const branch = { groupId: "planar-infusion", alternativeId: "the-outlands" };
    expect(metadata.defenses).toContainEqual({ category: "resistances", value: "psychic", branch });
    expect(metadata.spellGroups).toContainEqual({ id: "cantrip-the-outlands", label: "The Outlands", branch });
    expect(metadata.spellSuggestions).toContainEqual(expect.objectContaining({ group: "The Outlands", spellGrant: { groupId: "cantrip-the-outlands" } }));
  });

  test("a narrow import strips inherited defenses and sense bonuses but keeps a lineage's own element", () => {
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), races: {
        race: [{ name: "Ancestor", source: "PHB", immune: ["poison"], bonusSenses: [{ darkvision: 60 }], resist: [{ choose: { from: ["cold", "fire"] } }] }],
        subrace: [
          { name: "Winter", source: "SCAG", raceName: "Ancestor", raceSource: "PHB", resist: ["cold"] },
          { name: "Mortal", source: "SCAG", raceName: "Ancestor", raceSource: "PHB", resist: null, immune: null },
        ],
      },
    }, createSourceFilter({ only: ["SCAG"] }));
    expect(rows.some(row => row.name === "Ancestor")).toBe(false);
    expect(byName(rows, "Winter").content.metadata).toEqual({
      defenses: [{ category: "resistances", value: "cold", grantId: "resistances-cold" }], replacesParentGrants: ["resist-1"],
    });
    expect(byName(rows, "Mortal").content.metadata.replacesParentGrants).toEqual(["resist-1", "immunities-poison"]);
  });

  test("Tiefling and Chromatic Dragonborn settle a choice while a two-pick boon keeps its finite list", () => {
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), races: { race: [
        { name: "Tiefling", source: "XPHB", resist: [{ choose: { from: ["poison", "necrotic", "fire"] } }],
          _versions: [{ name: "Tiefling; Chthonic Legacy", source: "XPHB", resist: ["necrotic"] }] },
        { name: "Dragonborn (Chromatic)", source: "FTD", resist: [{ choose: { from: ["fire", "cold"] } }],
          _versions: [{ _abstract: { name: "Dragonborn (Chromatic; {{color}})" }, _implementations: [{ _variables: { color: "White", resist: ["cold"] } }] }] },
      ] }, feats: { feat: [{ name: "Boon of Energy Resistance", source: "XPHB", resist: [{ choose: { from: ["acid", "cold", "fire"], count: 2 } }] }] },
    }, createSourceFilter({ only: ["XPHB", "FTD"] }));
    for (const [name, value] of [["Tiefling – Chthonic Legacy", "necrotic"], ["Dragonborn (Chromatic – White)", "cold"]]) {
      expect(byName(rows, name).content).toMatchObject({ choices: [], metadata: { defenses: [{ category: "resistances", value }], replacesParentGrants: ["resist-1"] } });
    }
    expect(byName(rows, "Boon of Energy Resistance").content.choices).toEqual([{
      kind: "proficiency", label: "Damage resistance", key: "resist-1", count: 2,
      allowances: [{ text: "When you finish a Long Rest, you can change these damage types." }],
      values: ["Acid", "Cold", "Fire"].map(label => ({ value: `resistances:${label.toLowerCase()}`, category: "resistances", label })),
    }]);
  });

  test("Blind Fighting has a range, Keenness adds to it and Stone Rune stays conditional", () => {
    const { rows } = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), feats: { feat: [
        { name: "Blind Fighting", source: "XPHB", senses: [{ blindsight: 10 }] },
        { name: "Keenness of the Stone Giant", source: "BGG", bonusSenses: [{ darkvision: 60 }] },
      ] }, optionalFeatures: { optionalfeature: [{ name: "Stone Rune", source: "TCE", senses: [{ darkvision: 120 }] }] },
    }, createSourceFilter({ only: ["XPHB", "BGG", "TCE"] }));
    expect(byName(rows, "Blind Fighting").content.metadata.senses).toEqual({ blindsight: 10 });
    expect(byName(rows, "Keenness of the Stone Giant").content.metadata.senseEffects).toEqual([{ sense: "darkvision", mode: "add", distance: 60 }]);
    expect(byName(rows, "Stone Rune").content.metadata).toMatchObject({ senseEffects: [
      { sense: "darkvision", mode: "absolute", distance: 120, conditionNote: expect.stringMatching(/wearing or carrying/) },
    ], resources: [expect.objectContaining({ key: "stone-rune" })] });
  });
});

// Step 14b: alternative packages and explicit lineage overwrites. Shapes are the pinned 5etools records (01b77a4f:
// backgrounds.json RHW Haunted One, BMT Rewarded and Ruined, ERLW House Agent; races.json PHB Dragonborn, EGW
// Draconblood, PHB Half-Elf, SCAG Wood Elf Descent, PHB Elf and High Elf), trimmed to the fields the converter reads.
describe("printed menus the upstream filters cannot say", () => {
  const planOf = (inputs: Partial<Parameters<typeof buildPcCatalogImportPlan>[0]>) =>
    buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), ...inputs }, createSourceFilter({ exclude: [], includeReprinted: true }));
  const spellChoices = (row: PcCatalogImportRow) => row.content.choices.map(choice =>
    [choice.key, choice.kind, choice.kind === "spell" ? choice.filter : undefined]);

  test("PHB Magical Secrets at 18 asks for two spells of any class; a changed shape stays typed", () => {
    const bard = (source: string, at18: unknown[]) => ({ file: `class/class-bard-${source}.json`, data: { class: [{
      name: "Bard", source, hd: { number: 1, faces: 8 },
      additionalSpells: [{ name: "Magical Secrets", known: { 18: at18 } }],
    }] } });
    const printed = planOf({ classFiles: [bard("PHB", [{ choose: "" }, { choose: "" }])] });
    const any = { levels: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] };
    expect(spellChoices(byName(printed.rows, "Bard", "class"))).toEqual([1, 2].map(n => [`spells-named-magical-secrets-known-18-${n}`, "spell", any]));
    for (const other of [bard("PHB", [{ choose: "" }]), bard("XPHB", [{ choose: "" }, { choose: "" }])]) {
      expect(byName(planOf({ classFiles: [other] }).rows, "Bard", "class").content.choices.map(choice => choice.kind))
        .toEqual(expect.arrayContaining(["manual"]));
    }
  });

  test("PHB Spell Sniper offers each list's attack-roll cantrips with its ability; the Cleric list has none and stays typed", () => {
    const lists = [["Bard", "cha"], ["Cleric", "wis"], ["Druid", "wis"], ["Sorcerer", "cha"], ["Warlock", "cha"], ["Wizard", "int"]];
    const { rows } = planOf({ feats: { feat: [{ name: "Spell Sniper", source: "PHB", entries: ["Snipe."], additionalSpells: lists.map(([name, ability]) => ({
      name: `${name} Spells`, ability, known: { _: [{ choose: `level=0|class=${name}|spell attack=m;r;o`, count: 1 }] },
    })) }] } });
    const { metadata, choices } = byName(rows, "Spell Sniper", "feat").content;
    expect(metadata.spellGroups?.map(group => [group.label, group.ability])).toEqual(lists.map(([name, ability]) => [`${name} Spells`, ability]));
    expect(choices.map(choice => choice.kind === "spell" ? choice.filter.names : choice.kind)).toEqual([
      ["Starry Wisp"], "manual",
      ["Magic Stone", "Primal Savagery", "Produce Flame", "Starry Wisp", "Thorn Whip", "Wrath"],
      ["Booming Blade", "Chill Touch", "Fire Bolt", "Green-Flame Blade", "Ray of Frost", "Shocking Grasp", "Sorcerous Burst"],
      ["Booming Blade", "Chill Touch", "Eldritch Blast", "Green-Flame Blade", "Magic Stone"],
      ["Booming Blade", "Chill Touch", "Fire Bolt", "Green-Flame Blade", "Ray of Frost", "Shocking Grasp"],
    ]);
  });

  test("each Arcane Archer printing offers its own book's shots", () => {
    const archer = (source: string, classSource: string) => ({
      name: "Arcane Archer", shortName: "Arcane Archer", source, className: "Fighter", classSource,
      optionalfeatureProgression: [{ name: "Arcane Shots", featureType: ["AS"], progression: { 3: 2 } }],
    });
    const { rows } = planOf({ classFiles: [{ file: "class/class-fighter.json", data: {
      class: ["PHB", "XPHB"].map(source => ({ name: "Fighter", source, hd: { number: 1, faces: 10 } })),
      subclass: [archer("XGE", "PHB"), archer("XGE", "XPHB"), archer("AU", "XPHB")],
    } }] });
    const asked = rows.filter(row => row.kind === "subclass").map(row =>
      [row.key, row.content.choices.map(choice => choice.kind === "optionalFeature" ? choice.filter.sources : undefined)]);
    expect(asked).toEqual(expect.arrayContaining([
      ["subclass:arcane archer|fighter|phb|xge", [["XGE"]]], ["subclass:arcane archer|fighter|xphb|xge", [["XGE"]]],
      ["subclass:arcane archer|fighter|xphb|au", [["AU"]]],
    ]));
  });
});

describe("alternative packages and lineage overwrites (14b)", () => {
  const feat = (name: string, source: string, extra: Record<string, unknown> = {}) => ({ name, source, entries: [name], ...extra });
  const phbFeat = (name: string) => [feat(name, "PHB", { reprintedAs: [`${name}|XPHB`] }), feat(name, "XPHB", { category: "O" })];
  const feats = [
    ...["Lucky", "Magic Initiate", "Skilled", "Alert", "Tough"].flatMap(phbFeat),
    feat("Survivor", "RHW", { category: "O" }), feat("Gift of the Depths", "VRGR", { category: "DG" }),
  ];
  const backgrounds = [
    { name: "Haunted One", source: "RHW", edition: "one",
      ability: [{ choose: { weighted: { from: ["con", "wis", "cha"], weights: [2, 1] } } }, { choose: { weighted: { from: ["con", "wis", "cha"], weights: [1, 1, 1] } } }],
      feats: [{ "survivor|rhw": true }, { anyFromCategory: { category: ["DG"] } }], skillProficiencies: [{ arcana: true, survival: true }], toolProficiencies: [{ anyGamingSet: 1 }] },
    { name: "Rewarded", source: "BMT", feats: [{ "lucky|phb": true }, { "magic initiate|phb": true }, { "skilled|phb": true }],
      skillProficiencies: [{ insight: true, persuasion: true }], languageProficiencies: [{ anyStandard: 1 }], toolProficiencies: [{ anyGamingSet: 1 }], fromFeature: { feats: true } },
    { name: "Ruined", source: "BMT", feats: [{ "alert|phb": true }, { "skilled|phb": true }, { "tough|phb": true }],
      skillProficiencies: [{ stealth: true, survival: true }], languageProficiencies: [{ anyStandard: 1 }], toolProficiencies: [{ anyGamingSet: 1 }], fromFeature: { feats: true } },
    { name: "House Agent", source: "ERLW", reprintedAs: ["House Agent|EFA"], skillProficiencies: [{ investigation: true, persuasion: true }],
      toolProficiencies: [{ "alchemist's supplies": true, "tinker's tools": true }, { anyGamingSet: 1, "vehicles (land)": true }, { "brewer's supplies": true, "cook's utensils": true },
        { "alchemist's supplies": true, "herbalism kit": true }, { "tinker's tools": true, "thieves' tools": true }, { "vehicles (water)": true, "vehicles (air)": true, "navigator's tools": true },
        { "thieves' tools": true, "disguise kit": true }, { "disguise kit": true, anyMusicalInstrument: 1 }, { "calligrapher's supplies": true, "forgery kit": true },
        { "thieves' tools": true, anyGamingSet: 1 }, { "poisoner's kit": true, anyMusicalInstrument: 1 }, { "vehicles (land)": true, "herbalism kit": true }] },
  ];
  const race = [
    { name: "Dragonborn", source: "PHB", size: ["M"], speed: 30, ability: [{ str: 2, cha: 1 }], languageProficiencies: [{ common: true, draconic: true }], entries: [{ name: "Breath Weapon", entries: ["Exhale."] }] },
    { name: "Half-Elf", source: "PHB", size: ["M"], speed: 30, ability: [{ cha: 2, choose: { from: ["str", "dex", "con", "int", "wis"], count: 2 } }], darkvision: 60,
      skillProficiencies: [{ any: 2 }], languageProficiencies: [{ common: true, elvish: true, anyStandard: 1 }], entries: [{ name: "Fey Ancestry", entries: ["Charm."] }] },
    { name: "Elf", source: "PHB", size: ["M"], speed: 30, ability: [{ dex: 2 }], darkvision: 60, skillProficiencies: [{ perception: true }],
      languageProficiencies: [{ common: true, elvish: true }], entries: [{ name: "Trance", entries: ["Rest."] }] },
  ];
  const subrace = [
    { name: "Draconblood", source: "EGW", raceName: "Dragonborn", raceSource: "PHB", ability: [{ int: 2, cha: 1 }], darkvision: 60, overwrite: { ability: true, traitTags: true },
      entries: [{ name: "Forceful Presence", entries: ["Advantage."] }] },
    { name: "Variant; Wood Elf Descent", source: "SCAG", raceName: "Half-Elf", raceSource: "PHB", skillProficiencies: [{ any: 2 }],
      weaponProficiencies: [{ "longsword|phb": true, "shortsword|phb": true, "shortbow|phb": true, "longbow|phb": true }],
      entries: [{ type: "inset", name: "Variant Feature (Choose 1)", entries: [{ type: "entries", name: "Skill Versatility", entries: ["Two skills."] }, { type: "entries", name: "Fleet of Foot", entries: ["35 feet."] }] }],
      overwrite: { skillProficiencies: true },
      _versions: [
        { name: "Variant; Wood Elf Descent; Fleet of Foot", source: "SCAG", _mod: { entries: { mode: "replaceArr", replace: "Variant Feature (Choose 1)", items: { name: "Variant Feature; Fleet of Foot", type: "entries", entries: ["Your base walking speed increases to 35 feet."] } } }, speed: 35, skillProficiencies: null, weaponProficiencies: null },
        { name: "Variant; Wood Elf Descent; Skill Versatility", source: "SCAG", _mod: { entries: { mode: "replaceArr", replace: "Variant Feature (Choose 1)", items: { name: "Variant Feature; Skill Versatility", type: "entries", entries: ["You gain proficiency in two skills of your choice."] } } }, weaponProficiencies: null },
      ] },
    { name: "High", source: "PHB", raceName: "Elf", raceSource: "PHB", speed: 30, ability: [{ int: 1 }], languageProficiencies: [{ common: true, elvish: true, anyStandard: 1 }],
      overwrite: { languageProficiencies: true }, entries: [{ name: "Cantrip", entries: ["One wizard cantrip."] }] },
  ];
  const inputs = { races: { race, subrace }, backgrounds: { background: backgrounds }, feats: { feat: feats }, optionalFeatures: { optionalfeature: [] }, classFiles: [],
    itemsBase: { baseitem: [{ name: "Lute", source: "PHB", type: "INS" }] }, items: { item: [{ name: "Dice Set", source: "PHB", type: "GS" }] } };
  const plan = (filter: SourceFilter) => buildPcCatalogImportPlan(inputs, filter);
  const withPhb = () => plan(createSourceFilter({ exclude: [], includeReprinted: true }));

  test("Haunted One offers Survivor or a Dark Gift as one feat group, each pick on its own branch", () => {
    const { rows, invalid } = plan(createSourceFilter({}));
    expect(invalid).toEqual([]);
    const haunted = byName(rows, "Haunted One", "background");
    expect(haunted.content.metadata.groups).toEqual([{ id: "feats", label: "Choose a feat", alternatives: [{ id: "feats-1", label: "Feat 1" }, { id: "feats-2", label: "Dark Gift of your choice" }] }]);
    const survivor = haunted.references.findIndex(ref => ref.relation === "grant" && ref.target.key === "feat:survivor|rhw");
    expect(survivor).toBeGreaterThanOrEqual(0);
    expect(haunted.content.choices.filter(choice => choice.branch)).toEqual([
      { kind: "catalog", key: "feats-1", label: "Feat", count: 1, positions: [survivor], branch: { groupId: "feats", alternativeId: "feats-1" } },
      { kind: "feat", key: "feats-2", label: "Choose feats", count: 1, filter: { families: ["DG"] }, branch: { groupId: "feats", alternativeId: "feats-2" } },
    ]);
      });

  test.each(["Rewarded", "Ruined"])("%s keeps its three feats as three linked branches, in the printing the import holds", name => {
    for (const [filter, source] of [[createSourceFilter({}), "xphb"], [createSourceFilter({ exclude: [], includeReprinted: true }), "phb"]] as const) {
      const row = byName(plan(filter).rows, name, "background");
      expect(row.content.metadata.groups?.[0].alternatives.map(alternative => alternative.id)).toEqual(["feats-1", "feats-2", "feats-3"]);
      const linked = row.content.choices.filter(choice => choice.branch?.groupId === "feats");
      expect(linked.map(choice => choice.kind)).toEqual(["catalog", "catalog", "catalog"]);
      // Every branch names its feat by position; no branch is granted outright.
      const targets = linked.map(choice => choice.kind === "catalog" ? row.references[choice.positions[0]].target.key : "");
      expect(targets.map(key => key.split("|")[1])).toEqual([source, source, source]);
    }
  });

  test("House Agent offers 13 houses over the 12 printed packages: Orien takes Deneith's tools, Phiarlan and Vadalis their own", () => {
    const { rows, invalid, unsupported } = plan(createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    expect(unsupported.filter(issue => issue.label?.includes("house agent"))).toEqual([]);
    const agent = byName(rows, "House Agent", "background");
    const [group] = agent.content.metadata.groups ?? [];
    expect(group.id).toBe("house");
    expect(group.alternatives.map(alternative => alternative.label)).toEqual(
      ["Cannith", "Deneith", "Ghallanda", "Jorasco", "Kundarak", "Lyrandar", "Medani", "Orien", "Phiarlan", "Sivis", "Tharashk", "Thuranni", "Vadalis"]);
    const packageOf = (house: string) => [
      ...(agent.content.metadata.proficiencies ?? []).filter(entry => entry.branch?.alternativeId === house).map(entry => entry.value),
      ...agent.content.choices.filter(choice => choice.branch?.alternativeId === house && !(choice.kind === "proficiency" && choice.substituteFor))
        .map(choice => choice.key.replace(`tool-${house}-`, "")),
    ].sort();
    expect(packageOf("orien")).toEqual(packageOf("deneith"));
    expect(packageOf("deneith")).toEqual(["anyGamingSet", "vehicles (land)"]);
    expect(packageOf("phiarlan")).toEqual(["anyMusicalInstrument", "disguise kit"]);
    expect(packageOf("vadalis")).toEqual(["herbalism kit", "vehicles (land)"]);
    expect(packageOf("lyrandar")).toEqual(["navigator's tools", "vehicles (air)", "vehicles (water)"]);
    expect(packageOf("thuranni")).toEqual(["anyMusicalInstrument", "poisoner's kit"]);
    // No unbranched tool grant: the skills stay plain, every tool belongs to one house.
    // Each house has a grant and a substitute of its own, also where two houses give one tool (C14-6-R6).
    const fixed = (agent.content.metadata.proficiencies ?? []).filter(entry => entry.kind === "tool");
    expect(new Set(fixed.map(entry => entry.grantId)).size).toBe(fixed.length);
    for (const { grantId, branch } of fixed) {
      expect(agent.content.choices.filter(choice => choice.kind === "proficiency" && choice.substituteFor === grantId)).toMatchObject([{ branch }]);
    }
    expect((agent.content.metadata.proficiencies ?? []).filter(entry => entry.kind === "tool" && !entry.branch)).toEqual([]);
    expect(agent.content.metadata.proficiencies?.filter(entry => entry.kind === "skill").map(entry => entry.value)).toEqual(["investigation", "persuasion"]);
  });

  test("Draconblood and Fleet of Foot name the parent grants they overwrite while High Elf stays additive", () => {
    for (const { rows } of [withPhb(), plan(createSourceFilter({ only: ["EGW", "SCAG"], exclude: [] }))]) {
      const draconblood = byName(rows, "Draconblood", "lineage");
      expect(draconblood.content.metadata.replacesParentGrants).toEqual(["ability-str"]);
      expect(draconblood.content.metadata.abilityIncreases).toEqual([{ ability: "int", amount: 2 }]);
      const fleet = byName(rows, "Variant – Wood Elf Descent – Fleet of Foot", "lineage");
      expect(fleet.content.metadata.replacesParentGrants).toEqual(["skill-1"]);
      expect(fleet.content.metadata.speeds).toEqual({ walk: 35 });
      expect(byName(rows, "Variant – Wood Elf Descent – Skill Versatility", "lineage").content.metadata.replacesParentGrants).toBeUndefined();
    }
    const { rows } = withPhb();
    expect(byName(rows, "Dragonborn", "species").content.metadata.abilityIncreases).toEqual([{ ability: "str", amount: 2, grantId: "ability-str" }, { ability: "cha", amount: 1 }]);
    expect(byName(rows, "Half-Elf", "species").content.choices.map(choice => choice.key)).toContain("skill-1");
    expect(byName(rows, "High", "lineage").content.metadata.replacesParentGrants).toBeUndefined();
  });
});

describe("keyed feature benefits (15)", () => {
  // Shapes of the pinned records (class-artificer/fighter/bard/monk/ranger/rogue/cleric/barbarian.json); the text is a
  // shortened printing. Expected values are the printed rules, never the converter's own output.
  const feature = (name: string, className: string, classSource: string, level: number, source: string, entries: unknown[] = [name]) =>
    ({ name, className, classSource, level, source, entries });
  const sub = (name: string, className: string, classSource: string, subclassShortName: string, subclassSource: string, level: number, source: string, entries: unknown[] = [name]) =>
    ({ name, className, classSource, subclassShortName, subclassSource, level, source, entries });
  const subclass = (name: string, className: string, classSource: string, source: string, features: string[]) =>
    ({ name, shortName: name, className, classSource, source, subclassFeatures: features });
  const hd = { number: 1, faces: 8 };
  const klass = (name: string, source: string, classFeatures: string[] = []) => ({ name, source, hd, classFeatures });
  const classFiles = [
    { file: "class/artificer.json", data: {
      class: [klass("Artificer", "TCE", ["Magic Item Adept|Artificer|TCE|10"]), klass("Artificer", "EFA", ["Magic Item Adept|Artificer|EFA|10", "Advanced Artifice|Artificer|EFA|14"])],
      subclass: [
        subclass("Alchemist", "Artificer", "EFA", "EFA", ["Tools of the Trade|Artificer|EFA|Alchemist|EFA|3"]),
        subclass("Armorer", "Artificer", "EFA", "EFA", ["Tools of the Trade|Artificer|EFA|Armorer|EFA|3"]),
        subclass("Artillerist", "Artificer", "EFA", "EFA", ["Tools of the Trade|Artificer|EFA|Artillerist|EFA|3"]),
        subclass("Battle Smith", "Artificer", "EFA", "EFA", ["Battle Ready|Artificer|EFA|Battle Smith|EFA|3"]),
        subclass("Armorer", "Artificer", "TCE", "TCE", ["Tools of the Trade|Artificer|TCE|Armorer|TCE|3"]),
      ],
      classFeature: [
        feature("Magic Item Adept", "Artificer", "TCE", 10, "TCE", ["You can attune to up to four magic items at once."]),
        feature("Magic Item Adept", "Artificer", "EFA", 10, "EFA", ["You can now attune to up to four magic items at once."]),
        feature("Advanced Artifice", "Artificer", "EFA", 14, "EFA", ["You can now attune to up to five magic items at once."]),
      ],
      subclassFeature: [
        sub("Tools of the Trade", "Artificer", "EFA", "Alchemist", "EFA", 3, "EFA", ["You gain proficiency with {@item Alchemist's Supplies|XPHB} and the {@item Herbalism Kit|XPHB}."]),
        sub("Tools of the Trade", "Artificer", "EFA", "Armorer", "EFA", 3, "EFA", [{ type: "entries", name: "Armor Training", entries: ["You gain training with Heavy armor."] }]),
        sub("Tools of the Trade", "Artificer", "EFA", "Artillerist", "EFA", 3, "EFA", ["You gain proficiency with {@filter Martial Ranged weapons|items|type=martial weapon;ranged weapon=sand}."]),
        sub("Battle Ready", "Artificer", "EFA", "Battle Smith", "EFA", 3, "EFA", ["You gain proficiency with {@filter Martial weapons|items|type=martial weapon}."]),
        sub("Tools of the Trade", "Artificer", "TCE", "Armorer", "TCE", 3, "TCE", ["You gain proficiency with heavy armor. You also gain proficiency with {@item smith's tools|PHB}."]),
      ],
    } },
    { file: "class/fighter.json", data: {
      class: [klass("Fighter", "PHB"), klass("Fighter", "XPHB")],
      subclass: [
        subclass("Battle Master", "Fighter", "PHB", "PHB", ["Student of War|Fighter|PHB|Battle Master|PHB|3"]),
        subclass("Battle Master", "Fighter", "XPHB", "XPHB", ["Student of War|Fighter|XPHB|Battle Master|XPHB|3"]),
        subclass("Psi Warrior", "Fighter", "XPHB", "XPHB", ["Guarded Mind|Fighter|XPHB|Psi Warrior|XPHB|10"]),
      ],
      subclassFeature: [
        sub("Student of War", "Fighter", "PHB", "Battle Master", "PHB", 3, "PHB", ["At 3rd level, you gain proficiency with one type of artisan's tools of your choice."]),
        sub("Student of War", "Fighter", "XPHB", "Battle Master", "XPHB", 3, "XPHB", ["You gain proficiency with one type of {@item Artisan's Tools|XPHB} of your choice, and you gain proficiency in one skill of your choice from the skills available to Fighters at level 1."]),
        { ...sub("Guarded Mind", "Fighter", "XPHB", "Psi Warrior", "XPHB", 10, "XPHB", ["You have {@variantrule Resistance|XPHB} to Psychic damage. Moreover, if you start your turn with the Charmed or Frightened condition, you can expend a Psionic Energy Die."]), consumes: { name: "Psionic Energy Die" } },
      ],
    } },
    { file: "class/bard.json", data: {
      class: [klass("Bard", "XPHB")],
      subclass: [subclass("Valor", "Bard", "XPHB", "XPHB", ["Martial Training|Bard|XPHB|Valor|XPHB|3"])],
      subclassFeature: [sub("Martial Training", "Bard", "XPHB", "Valor", "XPHB", 3, "XPHB", ["You gain proficiency with Martial weapons and training with Medium armor and Shields."])],
    } },
    { file: "class/mystic.json", data: {
      class: [klass("Mystic", "UATheMysticClass")],
      subclass: [subclass("Soul Knife", "Mystic", "UATheMysticClass", "UATheMysticClass", ["Martial Training|Mystic|UATheMysticClass|Soul Knife|UATheMysticClass|1"])],
      subclassFeature: [sub("Martial Training", "Mystic", "UATheMysticClass", "Soul Knife", "UATheMysticClass", 1, "UATheMysticClass", ["At 1st level, you gain proficiency with medium armor and martial weapons."])],
    } },
    { file: "class/monk.json", data: {
      class: [klass("Monk", "XPHB", ["Disciplined Survivor|Monk|XPHB|14"])],
      subclass: [subclass("Mercy", "Monk", "XPHB", "XPHB", ["Implements of Mercy|Monk|XPHB|Mercy|XPHB|3"])],
      classFeature: [feature("Disciplined Survivor", "Monk", "XPHB", 14, "XPHB", ["Your physical and mental discipline grant you proficiency in all saving throws."])],
      subclassFeature: [sub("Implements of Mercy", "Monk", "XPHB", "Mercy", "XPHB", 3, "XPHB", ["You gain proficiency in the {@skill Insight|XPHB} and {@skill Medicine|XPHB} skills and proficiency with the {@item Herbalism Kit|XPHB}."])],
    } },
    { file: "class/ranger.json", data: {
      class: [klass("Ranger", "XPHB")],
      subclass: [subclass("Gloom Stalker", "Ranger", "XPHB", "XPHB", ["Iron Mind|Ranger|XPHB|Gloom Stalker|XPHB|7"])],
      subclassFeature: [sub("Iron Mind", "Ranger", "XPHB", "Gloom Stalker", "XPHB", 7, "XPHB", ["You gain proficiency in Wisdom saving throws. If you already have this proficiency, you instead gain proficiency in Intelligence or Charisma saving throws (your choice)."])],
    } },
    { file: "class/cleric.json", data: {
      class: [klass("Cleric", "XPHB")],
      subclass: [subclass("Knowledge", "Cleric", "XPHB", "FRHoF", ["Unfettered Mind|Cleric|XPHB|Knowledge|FRHoF|6"])],
      subclassFeature: [sub("Unfettered Mind", "Cleric", "XPHB", "Knowledge", "FRHoF", 6, "FRHoF", ["Additionally, you gain proficiency in Intelligence saving throws. If you already have this proficiency, you instead gain saving throw proficiency with one ability in which you lack it."])],
    } },
    { file: "class/rogue.json", data: {
      class: [klass("Rogue", "PHB", ["Slippery Mind|Rogue|PHB|15"]), klass("Rogue", "XPHB", ["Slippery Mind|Rogue|XPHB|15"])],
      subclass: [
        subclass("Thief", "Rogue", "PHB", "PHB", ["Use Magic Device|Rogue|PHB|Thief|PHB|13"]),
        subclass("Thief", "Rogue", "XPHB", "XPHB", ["Use Magic Device|Rogue|XPHB|Thief|XPHB|13"]),
      ],
      classFeature: [
        feature("Slippery Mind", "Rogue", "PHB", 15, "PHB", ["By 15th level, you have acquired greater mental strength. You gain proficiency in Wisdom saving throws."]),
        feature("Slippery Mind", "Rogue", "XPHB", 15, "XPHB", ["You gain proficiency in Wisdom and Charisma saving throws."]),
      ],
      subclassFeature: [
        sub("Use Magic Device", "Rogue", "PHB", "Thief", "PHB", 13, "PHB", ["You ignore all class, race, and level requirements on the use of magic items."]),
        sub("Use Magic Device", "Rogue", "XPHB", "Thief", "XPHB", 13, "XPHB", [{ type: "entries", name: "Attunement", entries: ["You can attune to up to four magic items at once."] }]),
      ],
    } },
    { file: "class/barbarian.json", data: {
      class: [klass("Barbarian", "XPHB", ["Rage|Barbarian|XPHB|1"])],
      classFeature: [feature("Rage", "Barbarian", "XPHB", 1, "XPHB", ["While active, your Rage follows the rules below.", { type: "entries", name: "Damage Resistance", entries: ["You have Resistance to Bludgeoning, Piercing, and Slashing damage."] }])],
    } },
  ];
  const tool = (name: string, source: "PHB" | "XPHB") => ({ name, source, type: source === "XPHB" ? "AT|XPHB" : "AT" });
  const itemsBase = { baseitem: [
    ...["Alchemist's Supplies", "Smith's Tools", "Woodcarver's Tools"].map(name => tool(name, "XPHB")),
    ...["Alchemist's Supplies", "Smith's Tools"].map(name => tool(name, "PHB")),
  ] };
  const { rows, invalid, unsupported } = buildPcCatalogImportPlan({
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] }, classFiles, itemsBase, items: { item: [] },
  }, createSourceFilter({ exclude: [] }));
  const row = (key: string) => {
    const found = rows.find(candidate => candidate.key === key);
    if (!found) throw new Error(`Missing ${key}`);
    return found;
  };
  const values = (found: PcCatalogImportRow, key: string) => {
    const choice = found.content.choices.find(entry => entry.key === key);
    return choice && "values" in choice ? choice.values.map(value => value.value) : undefined;
  };
  const valid = (found: PcCatalogImportRow) =>
    validatePcCatalogOption({ kind: found.kind, name: found.name, description: "Rules.", level: found.level, metadata: found.content.metadata, choices: found.content.choices } as never);
  const ALCHEMIST = "subclassFeature:tools of the trade|artificer|efa|alchemist|efa|3|efa";
  const ARMORER = "subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa";

  test("Artificer tools: each printing's tools, one untrained substitute per named tool, heavy armor once", () => {
    expect(invalid).toEqual([]);
    const alchemist = row(ALCHEMIST);
    expect(alchemist.content.metadata.proficiencies).toEqual([
      { kind: "tool", value: "alchemist's supplies", label: "Alchemist's Supplies", source: "XPHB", grantId: "tool-alchemist-s-supplies" },
      { kind: "tool", value: "herbalism kit", label: "Herbalism Kit", source: "XPHB", grantId: "tool-herbalism-kit" },
    ]);
    expect(alchemist.content.choices).toEqual([
      expect.objectContaining({ kind: "proficiency", key: "tool-instead-1", count: 1, substituteFor: "tool-alchemist-s-supplies" }),
      expect.objectContaining({ kind: "proficiency", key: "tool-instead-2", count: 1, substituteFor: "tool-herbalism-kit" }),
    ]);
    // A substitute never offers the tool it replaces, and is judged untrained before the grant.
    expect(values(alchemist, "tool-instead-1")).toEqual(["tool:smith-s-tools", "tool:woodcarver-s-tools"]);
    expect(values(alchemist, "tool-instead-2")).toEqual(["tool:alchemist-s-supplies", "tool:smith-s-tools", "tool:woodcarver-s-tools"]);
    expect(alchemist.content.choices.every(choice => "values" in choice && choice.values.every(value => value.eligibility === "untrained"))).toBe(true);
    // EFA is a known 2024 book: its rows report no unknown edition (15-R10).
    expect(unsupported.filter(issue => issue.message.includes("Unknown edition"))).toEqual([]);

    const armorer = row(ARMORER);
    expect(armorer.content.metadata.proficiencies).toEqual([
      { kind: "armor", value: "heavy", label: "Heavy", grantId: "armor-heavy" },
      { kind: "tool", value: "smith's tools", label: "Smith's Tools", source: "XPHB", grantId: "tool-smith-s-tools" },
    ]);
    expect(values(armorer, "tool-instead")).toEqual(["tool:alchemist-s-supplies", "tool:woodcarver-s-tools"]);
    // TCE's printing uses the classic tool list.
    const classic = row("subclassFeature:tools of the trade|artificer|tce|armorer|tce|3|tce");
    expect(classic.content.metadata.proficiencies).toEqual([
      { kind: "armor", value: "heavy", label: "Heavy", grantId: "armor-heavy" },
      { kind: "tool", value: "smith's tools", label: "Smith's Tools", source: "PHB", grantId: "tool-smith-s-tools" },
    ]);
    expect(classic.content.choices).toMatchObject([{ substituteFor: "tool-smith-s-tools", values: [{ value: "tool:alchemist-s-supplies", item: { source: "PHB" } }] }]);
  });

  test("Artillerist gets the martial ranged weapons only; Battle Ready all martial weapons", () => {
    const ranged = row("subclassFeature:tools of the trade|artificer|efa|artillerist|efa|3|efa").content.metadata.proficiencies ?? [];
    expect(ranged.filter(entry => entry.kind === "weapon").map(entry => entry.label)).toEqual(["Blowgun", "Hand Crossbow", "Heavy Crossbow", "Longbow", "Musket", "Pistol"]);
    expect(ranged).not.toContainEqual(expect.objectContaining({ value: "martial" }));
    expect(ranged.filter(entry => entry.kind === "weapon").map(entry => entry.grantId))
      .toEqual(["weapon-blowgun", "weapon-hand-crossbow", "weapon-heavy-crossbow", "weapon-longbow", "weapon-musket", "weapon-pistol"]);
    expect(row("subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa").content.metadata.proficiencies)
      .toEqual([{ kind: "weapon", value: "martial", label: "Martial", grantId: "weapon-martial" }]);
  });

  test("15-R4: every fixed training grant of the keyed records, and the Armorer's heavy armor, has a stable grant ID", () => {
    const records = Object.entries(FEATURE_BENEFITS);
    expect(records).toHaveLength(309);
    const named = records.flatMap(([key, benefit]) => (benefit.fixed ?? []).map(grant => [key, grant.grantId]));
    expect(named.filter(([, grantId]) => !grantId)).toEqual([]);
    // One ID per grant within a record, and the same grant keeps the same ID in every record that gives it.
    for (const [key, benefit] of records) expect([key, new Set(benefit.fixed?.map(grant => grant.grantId)).size]).toEqual([key, benefit.fixed?.length ?? 0]);
    const ids = new Map<string, string>();
    for (const [, benefit] of records) for (const grant of benefit.fixed ?? []) {
      const identity = `${grant.kind}:${grant.value}`;
      expect([identity, ids.get(identity) ?? grant.grantId]).toEqual([identity, grant.grantId]);
      ids.set(identity, grant.grantId);
    }
    expect([...ids].filter(([identity]) => /^(weapon:martial|armor:medium|armor:shield|skill:insight|skill:medicine)$/.test(identity)))
      .toEqual([["weapon:martial", "weapon-martial"], ["skill:insight", "skill-insight"], ["skill:medicine", "skill-medicine"], ["armor:medium", "armor-medium"], ["armor:shield", "armor-shield"]]);
    // The converted rows carry them, with 02's heavy armor on both Armorer rows edited in place.
    const keyed = rows.filter(candidate => Object.hasOwn(FEATURE_BENEFITS, candidate.key));
    const unnamed = keyed.flatMap(found => (found.content.metadata.proficiencies ?? []).filter(grant => !grant.rank && !grant.grantId).map(grant => `${found.key} ${grant.kind}:${grant.value}`));
    expect(unnamed).toEqual([]);
    for (const key of [ARMORER, "subclassFeature:tools of the trade|artificer|tce|armorer|tce|3|tce"]) {
      expect(row(key).content.metadata.proficiencies?.filter(grant => grant.kind === "armor")).toEqual([{ kind: "armor", value: "heavy", label: "Heavy", grantId: "armor-heavy" }]);
    }
  });

  test("Student of War adds a level-1 Fighter skill on XPHB only; Mercy, Valor and the UA Mystic by key", () => {
    const modern = row("subclassFeature:student of war|fighter|xphb|battle master|xphb|3|xphb");
    expect(modern.content.choices.map(choice => [choice.kind, choice.key, "count" in choice && choice.count])).toEqual([["proficiency", "tool-1", 1], ["skill", "skill-1", 1]]);
    expect(values(modern, "tool-1")).toEqual(["tool:alchemist-s-supplies", "tool:smith-s-tools", "tool:woodcarver-s-tools"]);
    expect(values(modern, "skill-1")).toEqual(["acrobatics", "animal handling", "athletics", "history", "insight", "intimidation", "persuasion", "perception", "survival"]);
    const classic = row("subclassFeature:student of war|fighter|phb|battle master|phb|3|phb");
    expect(classic.content.choices.map(choice => choice.key)).toEqual(["tool-1"]);
    expect(values(classic, "tool-1")).toEqual(["tool:alchemist-s-supplies", "tool:smith-s-tools"]);
    expect(row("subclassFeature:implements of mercy|monk|xphb|mercy|xphb|3|xphb").content.metadata.proficiencies?.map(entry => `${entry.kind}:${entry.label}`))
      .toEqual(["skill:Insight", "skill:Medicine", "tool:Herbalism Kit"]);
    expect(row("subclassFeature:martial training|bard|xphb|valor|xphb|3|xphb").content.metadata.proficiencies?.map(entry => `${entry.kind}:${entry.value}`))
      .toEqual(["weapon:martial", "armor:medium", "armor:shield"]);
    const mystic = row("subclassFeature:martial training|mystic|uathemysticclass|soul knife|uathemysticclass|1|uathemysticclass");
    // Its own printing: medium armor and martial weapons, without Valor's shields.
    expect([mystic.content.metadata.proficiencies?.map(entry => `${entry.kind}:${entry.value}`), mystic.content.choices])
      .toEqual([["armor:medium", "weapon:martial"], []]);
  });

  test("saving throws: all, two or one by edition, and a fallback only where the rules give one", () => {
    expect(row("classFeature:disciplined survivor|monk|xphb|14|xphb").content.metadata.proficiencies?.map(entry => entry.value)).toEqual(["str", "dex", "con", "int", "wis", "cha"]);
    expect(row("classFeature:slippery mind|rogue|xphb|15|xphb").content.metadata.proficiencies?.map(entry => entry.value)).toEqual(["wis", "cha"]);
    const classic = row("classFeature:slippery mind|rogue|phb|15|phb");
    expect([classic.content.metadata.proficiencies?.map(entry => entry.value), classic.content.choices]).toEqual([["wis"], []]);
    const ironMind = row("subclassFeature:iron mind|ranger|xphb|gloom stalker|xphb|7|xphb");
    expect(ironMind.content.metadata.proficiencies).toEqual([{ kind: "save", value: "wis", label: "Wisdom", grantId: "save-wis" }]);
    expect(ironMind.content.choices).toMatchObject([{ kind: "proficiency", key: "save-instead", count: 1, substituteFor: "save-wis" }]);
    expect(values(ironMind, "save-instead")).toEqual(["save:int", "save:cha"]);
    const unfettered = row("subclassFeature:unfettered mind|cleric|xphb|knowledge|frhof|6|frhof");
    expect(unfettered.content.choices).toMatchObject([{ substituteFor: "save-int" }]);
    expect(values(unfettered, "save-instead")).toEqual(["save:str", "save:dex", "save:con", "save:wis", "save:cha"]);
  });

  test("passive psychic resistance in the stat block's vocabulary, never Rage's conditional resistance (03-R3)", () => {
    const guarded = row("subclassFeature:guarded mind|fighter|xphb|psi warrior|xphb|10|xphb");
    expect(guarded.content.metadata.defenses).toEqual([{ category: "resistances", value: "psychic", grantId: "resistances-psychic" }]);
    expect(DAMAGE_TYPES).toContain(guarded.content.metadata.defenses?.[0].value);
    expect(row("classFeature:rage|barbarian|xphb|1|xphb").content.metadata.defenses).toBeUndefined();
  });

  test("attunement limits by printing and level; PHB Thief has none", () => {
    expect(row("classFeature:magic item adept|artificer|efa|10|efa").content.metadata.attunementLimit).toBe(4);
    expect(row("classFeature:advanced artifice|artificer|efa|14|efa").content.metadata.attunementLimit).toBe(5);
    expect(row("classFeature:magic item adept|artificer|tce|10|tce").content.metadata.attunementLimit).toBe(4);
    expect(row("subclassFeature:use magic device|rogue|xphb|thief|xphb|13|xphb").content.metadata.attunementLimit).toBe(4);
    expect(row("subclassFeature:use magic device|rogue|phb|thief|phb|13|phb").content.metadata.attunementLimit).toBeUndefined();
  });

  test("every keyed row is a valid option", () => {
    const keyed = rows.filter(candidate => Object.hasOwn(FEATURE_BENEFITS, candidate.key));
    expect(keyed).toHaveLength(20);
    for (const found of keyed) expect([found.key, valid(found)]).toEqual([found.key, expect.objectContaining({ ok: true })]);
  });
});

describe("named counters and existing resource costs", () => {
  test("only the reviewed printings and original owners grant counters, including the two different level bases", () => {
    const printings = ["PHB", "XPHB"];
    const divination = printings.flatMap(source => ["Portent", "Greater Portent"].map(name => ({
      name, source, className: "Wizard", classSource: source, subclassShortName: source === "PHB" ? "Divination" : "Diviner",
      subclassSource: source, level: name === "Greater Portent" ? 14 : source === "PHB" ? 2 : 3,
    })));
    const { rows, invalid } = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/counters.json", data: {
        class: [...[...printings, "HB"].map(source => ({ name: "Wizard", source, casterProgression: "full" })), { name: "Mage", source: "WoW", casterProgression: "full" }],
        classFeature: [
          ...printings.map(source => ({ name: "Arcane Recovery", source, classSource: source, className: "Wizard", level: 1 })),
          { name: "Uncanny Metabolism", source: "XPHB", className: "Monk", classSource: "XPHB", level: 2 },
        ],
        subclassFeature: [...divination, ...["Dreadnaught", "Perfected Armor"].map(name => ({
          name, source: "EFA", className: "Artificer", classSource: "EFA", subclassShortName: "Armorer", subclassSource: "EFA",
          level: name === "Dreadnaught" ? 3 : 15, entries: ["Giant Stature."],
        }))],
      } }],
      races: { race: [
        { name: "Dragonborn", source: "XPHB", _versions: [{ name: "Dragonborn (Red)", source: "XPHB" }] },
        { name: "Dragonborn", source: "PHB" }, { name: "Goliath", source: "XPHB" },
        ...["Gem", "Metallic", "Chromatic"].map(type => ({ name: `Dragonborn (${type})`, source: "FTD" })),
      ] },
      feats: { feat: [...printings, "HB"].map(source => ({ name: "Lucky", source })) }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    const metadata = (name: string, source = "XPHB") => byName(rows.filter(row => row.source === source), name).content.metadata;
    for (const source of printings) {
      expect(metadata("Wizard", source).arcaneRecovery).toBe(true);
      expect(metadata("Arcane Recovery", source).consumes).toEqual([{ resourceKey: "arcane-recovery", amount: 1 }]);
      expect(metadata("Arcane Recovery", source).resources).toBeUndefined();
      expect(metadata("Portent", source).resources).toMatchObject([{ capacity: { by: "classLevel", table: [0, source === "PHB" ? 2 : 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3] } }]);
      expect(metadata("Greater Portent", source).resources).toBeUndefined();
    }
    expect(metadata("Wizard", "HB").arcaneRecovery).toBeUndefined();
    expect(metadata("Mage", "WoW").arcaneRecovery).toBe(true);
    expect(metadata("Lucky", "HB").resources).toBeUndefined();
    expect(metadata("Lucky", "PHB").resources).toMatchObject([{ capacity: { amount: 3 } }]);
    expect(metadata("Uncanny Metabolism").resources).toMatchObject([{ capacity: { amount: 1 } }]);
    const bonus = { capacity: { by: "proficiency", factor: 1 }, recovery: [{ on: "long", kind: "all" }] };
    expect(metadata("Lucky").resources).toMatchObject([bonus]);
    expect(metadata("Dragonborn").resources).toMatchObject([bonus]);
    expect(metadata("Dragonborn (Red)").resources).toBeUndefined();
    for (const type of ["Gem", "Metallic", "Chromatic"]) expect(metadata(`Dragonborn (${type})`, "FTD").resources).toMatchObject([bonus]);
    expect(metadata("Dragonborn", "PHB").resources).toMatchObject([{ capacity: { amount: 1 }, recovery: [{ on: "short" }, { on: "long" }] }]);
    expect(metadata("Goliath").resources).toMatchObject([bonus, { capacity: { by: "characterLevel", table: [0, 0, 0, 0, 1] } }]);
    expect(metadata("Dreadnaught", "EFA").resources).toMatchObject([{ capacity: { ability: "int", factor: 0, minimum: 1 } }]);
    expect(metadata("Perfected Armor", "EFA").resources).toBeUndefined();
  });

  // PHB pp. 56 and 82: 2014 Channel Divinity is printed in prose. The excerpts keep the pinned nesting: the Paladin table
  // names Sacred Oath only, and PSA and DMG options print their cost without a `consumes` field.
  const channel2014 = (changed: "none" | "no third Cleric use" | "oath without the rule" = "none") => {
    const feature = (name: string, className: string, level: number, extra: object = {}) =>
      ({ name, className, level, classSource: "PHB", source: "PHB", entries: ["Rules."], ...extra });
    const option = (name: string, className: string, shortName: string, source: string, consumes = true) => ({
      ...feature(name, className, 2), source, subclassShortName: shortName, subclassSource: source,
      ...(consumes ? { consumes: { name: "Channel Divinity" } } : {}),
    });
    const subclass = (name: string, shortName: string, className: string, source: string, features: string[], classSource = "PHB") => ({
      name, shortName, className, classSource, source, ...(features.length ? { subclassFeatures: features } : {}),
    });
    const crown = subclass("Oath of the Crown", "Crown", "Paladin", "SCAG", ["Champion Challenge|Paladin||Crown|SCAG|3"]);
    return buildPcCatalogImportPlan({
      classFiles: [{ file: "class/channel.json", data: {
        class: [
          { name: "Cleric", source: "PHB", classFeatures: (changed === "no third Cleric use" ? [2, 6] : [2, 6, 18]).map(level => `Channel Divinity|Cleric||${level}`) },
          { name: "Paladin", source: "PHB", classFeatures: ["Sacred Oath|Paladin||3"] },
          { name: "Paladin", source: "XPHB", edition: "one", classTableGroups: [{ colLabels: ["Channel Divinity"], rows: [[0], [0], [2]] }] },
        ],
        classFeature: [
          ...[2, 6, 18].map(level => feature("Channel Divinity", "Cleric", level)),
          feature("Sacred Oath", "Paladin", 3, {
            entries: changed === "oath without the rule" ? ["Choose an oath."] : [{ type: "refClassFeature", classFeature: "Channel Divinity|Paladin||3" }],
          }),
          ...(changed === "oath without the rule" ? [] : [feature("Channel Divinity", "Paladin", 3)]),
        ],
        subclass: [
          subclass("Life Domain", "Life", "Cleric", "PHB", []), subclass("Oathbreaker", "Oathbreaker", "Paladin", "DMG", []), crown,
          subclass("Oath of the Crown", "Crown", "Paladin", "SCAG", [], "XPHB"),
        ].map(entry => entry.classSource === "XPHB" ? { ...entry, _copy: { name: crown.name, source: "SCAG", shortName: "Crown", className: "Paladin", classSource: "PHB" } } : entry),
        subclassFeature: [
          option("Channel Divinity: Preserve Life", "Cleric", "Life", "PHB"),
          { ...option("Oketra's Blessing", "Cleric", "Solidarity (PSA)", "PSA", false), level: 6 },
          { ...option("Rhonas's Blessing", "Cleric", "Strength (PSA)", "PSA", false), level: 6 },
          { ...option("Control Undead", "Paladin", "Oathbreaker", "DMG", false), level: 3 },
          { ...option("Dreadful Aspect", "Paladin", "Oathbreaker", "DMG", false), level: 3 },
          { ...option("Champion Challenge", "Paladin", "Crown", "SCAG"), level: 3 },
        ],
      } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
  };
  const pools = (rows: PcCatalogImportRow[], key: string) => rows.find(row => row.key === key)?.content.metadata.resources;

  test("2014 Cleric and Paladin get their printed Channel Divinity pool and every option spends one use of it", () => {
    const { rows, invalid } = channel2014();
    expect(invalid).toEqual([]);
    const channel = (table: number[]) => [{
      key: "channel-divinity", label: "Channel Divinity", capacity: { kind: "table", by: "classLevel", table, acrossClasses: true },
      recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
    }];
    expect(pools(rows, "class:cleric|phb")).toEqual(channel([0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3]));
    expect(pools(rows, "class:paladin|phb")).toEqual(channel([0, 0, 1]));
    const options = rows.filter(row => row.kind === "subclassFeature");
    expect(options).toHaveLength(6);
    expect(options.map(row => row.content.metadata.consumes)).toEqual(Array(6).fill([{ resourceKey: "channel-divinity", amount: 1 }]));
  });

  test("an older oath kept on the 2024 Paladin alone spends the 2024 Channel Divinity", () => {
    const rows = channel2014().rows.filter(row => row.key !== "class:paladin|phb");
    const [separate] = pools(rows, "class:paladin|xphb")!;
    expect(separate.key).toBe("channel-divinity");
    // The 2024 classes each keep their own uses.
    expect(separate.capacity).not.toHaveProperty("acrossClasses");
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/channel.json", data: {
        class: [{ name: "Paladin", source: "XPHB", edition: "one", classTableGroups: [{ colLabels: ["Channel Divinity"], rows: [[0], [0], [2]] }] }],
        subclass: [{ name: "Oath of the Crown", shortName: "Crown", className: "Paladin", classSource: "XPHB", source: "SCAG",
          subclassFeatures: ["Champion Challenge|Paladin||Crown|SCAG|3"] }],
        subclassFeature: [{ name: "Champion Challenge", source: "SCAG", className: "Paladin", classSource: "PHB", subclassShortName: "Crown",
          subclassSource: "SCAG", level: 3, consumes: { name: "Channel Divinity" } }],
      } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(byName(plan.rows, "Champion Challenge").content.metadata.consumes).toEqual([{ resourceKey: "channel-divinity", amount: 1 }]);
  });

  test.each([
    ["no third Cleric use", "class:cleric|phb", "class:paladin|phb"],
    ["oath without the rule", "class:paladin|phb", "class:cleric|phb"],
  ] as const)("a changed shape (%s) adds no pool and is reported", (changed, lost, kept) => {
    const { rows, unsupported } = channel2014(changed);
    expect(pools(rows, lost)).toBeUndefined();
    expect(pools(rows, kept)).toHaveLength(1);
    expect(unsupported).toContainEqual({ label: lost, message: expect.stringMatching(/channel-divinity/) });
  });

  // PHB p. 47: the Rages column ends in the word Unlimited, so the table reader leaves it out.
  test("the 2014 Barbarian's Rages have no limit at 20 and return on a Long Rest alone; the 2024 ones stay counted", () => {
    const imported = (source: string) => buildPcCatalogImportPlan({
      classFiles: [{ file: "class/rage.json", data: {
        class: [{ name: "Barbarian", source, classFeatures: [`Rage|Barbarian|${source}|1`], classTableGroups: [{ colLabels: ["Rages"],
          rows: Array.from({ length: 20 }, (_, i) => [source === "PHB" && i === 19 ? "Unlimited" : `${i < 2 ? 2 : i < 5 ? 3 : i < 11 ? 4 : i < 16 ? 5 : 6}`]) }] }],
        classFeature: [{ name: "Rage", source, className: "Barbarian", classSource: source, level: 1, entries: ["Rules."] }],
      } }], races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const { rows, invalid, unsupported } = imported("PHB");
    expect([invalid, unsupported]).toEqual([[], []]);
    expect(pools(rows, "class:barbarian|phb")).toEqual([{ key: "rages", label: "Rages", recovery: [{ on: "long", kind: "all" }],
      capacity: { kind: "table", by: "classLevel", table: [2, 2, 3, 3, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 6], unlimitedFrom: 20 } }]);
    const [later] = pools(imported("XPHB").rows, "class:barbarian|xphb")!;
    expect(later.key).toBe("rages");
    expect(later.capacity).not.toHaveProperty("unlimitedFrom");
  });

  const long = [{ on: "long", kind: "all" }];
  const either = [{ on: "short", kind: "all" }, { on: "long", kind: "all" }];
  const byClass = (factor: number, extra: object = {}) => ({ kind: "formula", by: "classLevel", factor, ...extra });
  const fixed = (amount: number) => ({ kind: "fixed", amount });
  // Sizes and recovery as printed: PHB pp. 84 and 168, XPHB pp. 57, 109, 160 and 211, XGE pp. 22 and 54, TCE pp. 41, 42,
  // 63 and 80, WoW pp. 12 and 44.
  const printedPools = [
    ["classFeature:lay on hands|paladin|phb|1|phb", "lay-on-hands", "Lay on Hands", byClass(5), long],
    ["classFeature:lay on hands|paladin|xphb|1|xphb", "lay-on-hands", "Lay on Hands", byClass(5), long],
    ["subclassFeature:healing light|warlock|phb|celestial|xge|1|xge", "healing-light", "Healing Light Dice", byClass(1, { plus: 1 }), long],
    ["subclassFeature:healing light|warlock|xphb|celestial|xphb|3|xphb", "healing-light", "Healing Light Dice", byClass(1, { plus: 1 }), long],
    ["subclassFeature:balm of the summer court|druid|phb|dreams|xge|2|xge", "balm-of-the-summer-court", "Balm of the Summer Court Dice", byClass(1), long],
    ["subclassFeature:warrior of the gods|barbarian|xphb|zealot|xphb|3|xphb", "warrior-of-the-gods", "Warrior of the Gods Dice",
      { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 4, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 7] }, long],
    ["classFeature:death coil|death knight|wow|1|wow", "death-coil", "Death Coil Dice", byClass(0, { plus: 1, ability: "cha", minimum: 1 }), long],
    ["subclassFeature:mystic brew|monk|xphb|mystic brews|wow|6|wow", "refreshing-dip", "Refreshing Dip Dice", byClass(0.5, { ability: "wis" }),
      [{ on: "manual", kind: "manual", description: "When you drink a new Refreshing Dip" }]],
    ["subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce", "psionic-energy-dice", "Psionic Energy Dice",
      { kind: "formula", by: "proficiency", factor: 2 }, long],
    ["subclassFeature:psionic power|rogue|phb|soulknife|tce|3|tce", "psionic-energy-dice", "Psionic Energy Dice",
      { kind: "formula", by: "proficiency", factor: 2 }, long],
    ["feat:boon of recovery|xphb", "recover-vitality", "Recover Vitality Dice", fixed(10), long],
    ["feat:martial adept|phb", "martial-adept-die", "Martial Adept Superiority Die", fixed(1), either],
    ["optionalFeature:superior technique|tce", "superior-technique-die", "Superior Technique Superiority Die", fixed(1), either],
    ["feat:metamagic adept|tce", "metamagic-adept-points", "Metamagic Adept Points", fixed(2), long],
  ] as const;

  test.each(printedPools)("%s gets its printed point or dice pool", (key, resourceKey, label, capacity, recovery) => {
    const [kind, ...parts] = key.split(/[:|]/);
    const feature = kind.endsWith("Feature") && kind !== "optionalFeature";
    const sub = kind === "subclassFeature";
    const [name, className, classSource] = parts;
    const record = feature
      ? { name, className, classSource: classSource.toUpperCase(), level: Number(parts.at(-2)), source: parts.at(-1)!.toUpperCase(),
        ...(sub ? { subclassShortName: parts[3], subclassSource: parts[4].toUpperCase() } : {}) }
      : { name, source: parts[1].toUpperCase() };
    const { rows, invalid } = buildPcCatalogImportPlan({
      classFiles: feature ? [{ file: "class/pools.json", data: { [kind]: [record] } }] : [],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: kind === "feat" ? [record] : [] },
      optionalFeatures: { optionalfeature: kind === "optionalFeature" ? [record] : [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    const row = rows.find(candidate => candidate.key === key);
    // Mystic Brew also counts the brew itself, which the pinned records test covers.
    expect(row?.content.metadata.resources?.filter(resource => resource.key !== "mystic-brew")).toEqual([{ key: resourceKey, label, capacity, recovery }]);
  });

  test("a lineage adds only the printed counters its species does not already give", () => {
    const trait = (name: string, ...entries: string[]) => ({ type: "entries", name, entries });
    const shift = "You can shift a number of times equal to your Proficiency Bonus, and you regain all expended uses when you finish a long rest.";
    const once = "Once you use this trait, you can't use it again until you finish a long rest.";
    const race = (name: string) => ({ raceName: name, raceSource: "MPMM", source: "MPMM" });
    const { rows, invalid } = buildPcCatalogImportPlan({
      classFiles: [], backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
      races: {
        race: [
          { name: "Shifter", source: "MPMM", entries: [trait("Shifting", shift)],
            _versions: [{ name: "Shifter; Wildhunt", source: "MPMM", _mod: { entries: { mode: "replaceArr", replace: "Shifting", items: trait("Shifting (Wildhunt)", shift) } } }] },
          { name: "Gnome", source: "MPMM", entries: [trait("Cunning", once)] },
        ],
        subrace: [
          { ...race("Gnome"), name: "Deep", entries: [trait("Camouflage", once)] },
          { ...race("Gnome"), name: "Rock", entries: [{ ...trait("Tinker", once), data: { overwrite: "Cunning" } }] },
        ],
      },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    const counters = (key: string) => {
      const row = rows.find(candidate => candidate.key.startsWith(`${key}|`));
      expect(row, `${key} in ${rows.map(candidate => candidate.key).join()}`).toBeDefined();
      return row!.content.metadata.resources?.map(resource => resource.key);
    };
    expect(counters("species:shifter")).toEqual(["shifting"]);
    expect(counters("lineage:shifter; wildhunt")).toBeUndefined();
    expect(counters("species:gnome")).toEqual(["cunning"]);
    expect(counters("lineage:deep")).toEqual(["camouflage"]);
    expect(counters("lineage:rock")).toEqual(["tinker"]);
  });

  // PHB p. 72, TCE p. 143, TCE p. 45 and EFA p. 10: counts that grow or refill by level, and two abilities in one feature.
  test.each([
    ["classFeature:indomitable|fighter|phb|9|phb", [["indomitable", { kind: "table", by: "classLevel", table: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3] }, long]]],
    ["classFeature:action surge|fighter|phb|2|phb", [["action-surge", { kind: "table", by: "classLevel", table: [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2] }, either]]],
    ["classFeature:flash of genius|artificer|efa|7|efa", [["flash-of-genius", { kind: "formula", by: "proficiency", factor: 0, ability: "int", minimum: 1 },
      [...long, { on: "short", kind: "fixed", amount: 1, fromLevel: 14 }]]]],
    ["subclassFeature:manifest mind|wizard|phb|scribes|tce|6|tce", [["manifest-mind", fixed(1), long],
      ["manifest-mind-spellcasting", { kind: "formula", by: "proficiency", factor: 1 }, long]]],
  ] as const)("%s gets its reviewed counters", (key, expected) => {
    const [kind, name, className, ...parts] = key.split(/[:|]/);
    const sub = kind === "subclassFeature";
    const record = { name, className, classSource: parts[0].toUpperCase(), level: Number(parts.at(-2)), source: parts.at(-1)!.toUpperCase(),
      ...(sub ? { subclassShortName: parts[1], subclassSource: parts[2].toUpperCase() } : {}) };
    const { rows } = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/uses.json", data: { [kind]: [record] } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(rows.find(row => row.key === key)?.content.metadata.resources?.map(({ key: id, capacity, recovery }) => [id, capacity, recovery]))
      .toEqual(expected);
  });

  test("fixed costs resolve in the owning class, with exact aliases and diagnostics for missing, ambiguous or variable costs", () => {
    const owner = (name: string, ...colLabels: string[]) => ({
      name, source: "XPHB", classTableGroups: [{ colLabels, rows: [colLabels.map(() => 2)] }],
    });
    const feature = (name: string, className: string, consumes: object) => ({ name, className, consumes, classSource: "XPHB", source: "XPHB", level: 2 });
    const { rows, invalid, unsupported } = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/costs.json", data: {
        class: [owner("Monk", "Focus Points", "Ki Points"), owner("Mage", "Sorcery Points"), owner("Other", "Rages", "Rages")],
        classFeature: [
          feature("Strike", "Monk", { name: "Focus Point", amount: 2 }), feature("Discipline", "Monk", { name: "Ki" }),
          feature("Wrong class", "Mage", { name: "Focus Point" }), feature("Duplicate", "Other", { name: "Rage" }),
          feature("Range", "Mage", { name: "Sorcery Point", amountMin: 1, amountMax: 5 }),
        ],
      } }],
      optionalFeatures: { optionalfeature: [{ name: "Quickened", source: "XPHB", consumes: { name: "Sorcery Point", amount: 2 } }] },
      backgrounds: { background: [] }, races: { race: [] }, feats: { feat: [] },
    }, createSourceFilter({ only: ["XPHB"] }));
    expect(invalid).toEqual([]);
    expect(byName(rows, "Strike").content.metadata.consumes).toEqual([{ resourceKey: "focus-points", amount: 2 }]);
    expect(byName(rows, "Discipline").content.metadata.consumes).toEqual([{ resourceKey: "ki-points", amount: 1 }]);
    expect(byName(rows, "Quickened").content.metadata.consumes).toEqual([{ resourceKey: "sorcery-points", amount: 2 }]);
    for (const [name, problem] of [["Wrong class", /unresolved.*Focus Point/i], ["Duplicate", /ambiguous.*Rage/i], ["Range", /variable.*Sorcery Point/i]] as const) {
      const row = byName(rows, name);
      expect(row.content.metadata.consumes).toBeUndefined();
      expect(unsupported).toContainEqual({ label: row.key, message: expect.stringMatching(problem) });
    }
  });
});

// catalog-effects-gaps 04 (D3, D6, design §4): the reviewed Fighter pools, the repeated Fighter grants and the two dice
// tables, on excerpts of the pinned class/class-fighter.json, class-warrior.json and class-rogue.json records.
describe("Fighter pools, repeated Fighter grants and feature dice (catalog-effects-gaps 04)", () => {
  const ACTION_SURGE = ["You can take one additional action.", "Once you use this feature, you can't do so again until you finish a Short or Long Rest. Starting at level 17, you can use it twice before a rest."];
  const INDOMITABLE = ["If you fail a saving throw, you can reroll it.", "You can use this feature twice before a Long Rest starting at level 13 and three times starting at level 17."];
  const bm = { className: "Fighter", classSource: "XPHB", subclassShortName: "Battle Master", subclassSource: "XPHB", source: "XPHB" };
  const sneak = (level: number) => [{ type: "dice", toRoll: [{ number: Math.ceil(level / 2), faces: 6 }], rollable: true }];
  const FIGHTER_FEATURES: unknown[] = [
    "Second Wind|Fighter|XPHB|1", "Action Surge|Fighter|XPHB|2", { classFeature: "Fighter Subclass|Fighter|XPHB|3", gainSubclassFeature: true },
    "Indomitable|Fighter|XPHB|9", "Indomitable|Fighter|XPHB|13", "Action Surge|Fighter|XPHB|17", "Indomitable|Fighter|XPHB|17",
  ];
  type Patch = {
    indomitable13?: string[]; indomitable13Fields?: Record<string, unknown>; fighterFeatures?: unknown[]; sneakAttack?: unknown[][];
    wowRogue?: Record<string, unknown>;
  };
  const inputs = ({
    indomitable13 = INDOMITABLE, indomitable13Fields = {}, fighterFeatures = FIGHTER_FEATURES, sneakAttack = Array.from({ length: 20 }, (_, i) => sneak(i + 1)),
    wowRogue = {},
  }: Patch = {}) => ({
    classFiles: [{ file: "class/class-fighter.json", data: {
      class: [
        { name: "Fighter", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 },
          classTableGroups: [{ colLabels: ["Second Wind", "Weapon Mastery"], rows: Array.from({ length: 20 }, (_, i) => [i < 3 ? "2" : i < 9 ? "3" : "4", "3"]) }],
          classFeatures: fighterFeatures },
        // An unreviewed class repeating a feature the same way keeps every grant.
        { name: "Gladiator", source: "HB", hd: { number: 1, faces: 10 }, classFeatures: ["Indomitable|Gladiator|HB|9", "Indomitable|Gladiator|HB|13"] },
      ],
      subclass: [{ name: "Battle Master", shortName: "Battle Master", source: "XPHB", className: "Fighter", classSource: "XPHB", edition: "one",
        subclassFeatures: ["Battle Master|Fighter|XPHB|Battle Master|XPHB|3", "Improved Combat Superiority|Fighter|XPHB|Battle Master|XPHB|10"] }],
      classFeature: [
        { name: "Second Wind", source: "XPHB", className: "Fighter", classSource: "XPHB", level: 1, entries: ["Regain Hit Points."] },
        { name: "Fighter Subclass", source: "XPHB", className: "Fighter", classSource: "XPHB", level: 3, entries: ["Choose a subclass."] },
        ...[2, 17].map(level => ({ name: "Action Surge", source: "XPHB", className: "Fighter", classSource: "XPHB", level, entries: ACTION_SURGE })),
        ...[9, 13, 17].map(level => ({ name: "Indomitable", source: "XPHB", className: "Fighter", classSource: "XPHB", level,
          entries: level === 13 ? indomitable13 : INDOMITABLE, ...level === 13 && indomitable13Fields })),
        ...[9, 13].map(level => ({ name: "Indomitable", source: "HB", className: "Gladiator", classSource: "HB", level, entries: INDOMITABLE })),
      ],
      subclassFeature: [
        { ...bm, name: "Battle Master", level: 3, entries: [{ type: "refSubclassFeature", subclassFeature: "Combat Superiority|Fighter|XPHB|Battle Master|XPHB|3" }] },
        { ...bm, name: "Combat Superiority", level: 3, entries: ["You have four Superiority Dice, which are d8s. You regain them on a Short or Long Rest."] },
        { ...bm, name: "Improved Combat Superiority", level: 10, entries: ["Your Superiority Die becomes a d10."] },
      ],
    } }, { file: "class/class-warrior.json", data: {
      class: [{ name: "Warrior", source: "WoW", _copy: { name: "Fighter", source: "XPHB" } }],
      subclass: [{ name: "Battle Master", shortName: "Battle Master", source: "WoW", className: "Warrior", classSource: "WoW",
        _copy: { name: "Battle Master", source: "XPHB", shortName: "Battle Master", className: "Fighter", classSource: "XPHB" } }],
    } }, { file: "class/class-rogue.json", data: {
      class: [
        { name: "Rogue", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, classTableGroups: [{ colLabels: ["Sneak Attack"], rows: sneakAttack }],
          classFeatures: ["Sneak Attack|Rogue|XPHB|1"] },
        { name: "Rogue", source: "WoW", _copy: { name: "Rogue", source: "XPHB" }, ...wowRogue },
      ],
      classFeature: [{ name: "Sneak Attack", source: "XPHB", className: "Rogue", classSource: "XPHB", level: 1, entries: ["Extra damage: {@dice 1d6}."] }],
    } }],
    races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] },
    optionalFeatures: { optionalfeature: ["Trip Attack", "Mortal Strike"].map(name => ({
      name, source: name === "Mortal Strike" ? "WoW" : "XPHB", featureType: ["MV:B"], consumes: { name: "Superiority Die" }, entries: [`${name}.`],
    })) },
  });
  const planOf = (patch?: Patch, filter = createSourceFilter({ exclude: [], includeReprinted: true })) => buildPcCatalogImportPlan(inputs(patch), filter);
  const row = (rows: PcCatalogImportRow[], key: string) => {
    const found = rows.find(candidate => candidate.key === key);
    if (!found) throw new Error(`Missing option ${key}`);
    return found;
  };
  const AS = "classFeature:action surge|fighter|xphb|2|xphb";
  const IND = "classFeature:indomitable|fighter|xphb|9|xphb";
  const CS = "subclassFeature:combat superiority|fighter|xphb|battle master|xphb|3|xphb";
  const SNEAK = "classFeature:sneak attack|rogue|xphb|1|xphb";
  const at = <T>(table: readonly T[], level: number) => table[Math.min(level, table.length) - 1];
  const capacity = (found: PcCatalogImportRow, level: number) => {
    const scale = found.content.metadata.resources?.[0].capacity;
    return scale?.kind === "table" ? at(scale.table, level) : undefined;
  };
  const progression = (found: PcCatalogImportRow) => found.references.filter(ref => ref.relation === "progression").map(ref => ref.target.key);

  const recoveryRows = () => {
    const { rows, invalid } = buildPcCatalogImportPlan({
      ...inputs(),
      optionalFeatures: { optionalfeature: [{
        name: "Trip Attack", source: "PHB", featureType: ["MV:B"], consumes: { name: "Superiority Die" }, entries: ["Trip a foe."],
      }] },
      classFiles: [{ file: "class/class-bard.json", data: {
        classFeature: ["PHB", "XPHB"].map(source => ({
          name: "Bardic Inspiration", className: "Bard", classSource: source, source, level: 1, entries: ["Inspire an ally."],
        })),
      } }, { file: "class/class-fighter.json", data: {
        subclassFeature: ["PHB", "XPHB"].map(source => ({
          ...bm, name: "Combat Superiority", classSource: source, subclassSource: source, source, level: 3, entries: ["Superiority Dice."],
        })),
      } }],
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(invalid).toEqual([]);
    return rows;
  };
  const phbMaster = "subclassFeature:combat superiority|fighter|phb|battle master|phb|3|phb";
  const inspiration = (source: string) => `classFeature:bardic inspiration|bard|${source}|1|${source}`;

  test("Bardic Inspiration and Battle Master dice recover according to their printing", () => {
    const rows = recoveryRows();
    for (const source of ["phb", "xphb"]) {
      const bard = row(rows, inspiration(source)).content.metadata;
      expect(bard.resources).toEqual([{
        key: "bardic-inspiration", label: "Bardic Inspiration",
        capacity: { kind: "formula", by: "classLevel", factor: 0, ability: "cha", minimum: 1 },
        recovery: [
          { on: "long", kind: "all" }, { on: "short", kind: "all", fromLevel: 5 },
          source === "phb" ? { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 20 }
            : { on: "initiative", kind: "floor", amount: 2, fromLevel: 18 },
        ],
      }]);
      expect(bard.consumes).toBeUndefined();
    }
    const master = row(rows, phbMaster).content.metadata;
    expect(master.resources).toEqual([{
      key: "superiority-dice", label: "Superiority Dice",
      capacity: { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 6] },
      recovery: [
        { on: "short", kind: "all" }, { on: "long", kind: "all" },
        { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 15 },
      ],
    }]);
    expect(master.featureDice).toEqual(row(rows, CS).content.metadata.featureDice);
    expect(master.consumes).toBeUndefined();
  });

  const grantedPool = (option: PcCatalogImportRow, classId: PcClassId): PcPoolDefinition => {
    const grant = option.content.metadata.resources![0];
    return {
      id: "counter" as PcPoolDefinition["id"], label: grant.label, resourceKey: grant.key,
      source: { name: option.name, catalogId: 1 }, capacity: 0,
      scaling: { ...grant.capacity, classId }, recovery: grant.recovery,
    };
  };
  const fighter: PcClass = { id: "fighter" as PcClassId, origin: { name: "Fighter" }, level: 3, hitDie: 10, spellcasting: "none" };
  const bard: PcClass = { id: "bard" as PcClassId, origin: { name: "Bard" }, level: 1, hitDie: 8, spellcasting: "full" };
  const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 18 };

  function recovery(option: PcCatalogImportRow, owner: PcClass, level: number, cha = 18) {
    const pool = grantedPool(option, owner.id);
    const classes = [{ ...owner, level }];
    if (level < 20) classes.push({ ...(owner === bard ? fighter : bard), level: 1 });
    const build = { story: {}, classes, pools: [pool] };
    const abilities = { ...scores, cha };
    const max = poolCapacity(pool, pcCapacityContext(build, abilities, []));
    const start = (left: number) => {
      const play = { ...initialPcPlayState(), spent: { [pool.id]: max - left } };
      return max - (recoverPcInitiative(build, play, abilities).spent[pool.id] ?? 0);
    };
    return { max, start, short: pcActiveRecovery(pool, classes).filter(rule => rule.on === "short") };
  }

  test.each(["phb", "xphb"])("%s Font of Inspiration unlocks at Bard 5 even with another class", source => {
    const option = row(recoveryRows(), inspiration(source));
    expect(recovery(option, bard, 4)).toMatchObject({ max: 4, short: [] });
    expect(recovery(option, bard, 5)).toMatchObject({ max: 4, short: [{ on: "short", kind: "all" }] });
  });

  test("Superior Inspiration respects Charisma capacity and each printing's starting balance", () => {
    const rows = recoveryRows();
    const modern = row(rows, inspiration("xphb"));
    const floor = recovery(modern, bard, 18, 20);
    expect(floor.max).toBe(5);
    expect([0, 1, 3].map(floor.start)).toEqual([2, 2, 3]);
    const limited = recovery(modern, bard, 18, 10);
    expect([limited.start(0), limited.max]).toEqual([1, 1]);
    const classic = recovery(row(rows, inspiration("phb")), bard, 20);
    expect([0, 1].map(classic.start)).toEqual([1, 1]);
  });

  test("only PHB Relentless restores an empty die pool at Fighter 15", () => {
    const rows = recoveryRows();
    const classic = row(rows, phbMaster);
    const early = recovery(classic, fighter, 14);
    expect([early.start(0), early.max]).toEqual([0, 5]);
    const eligible = recovery(classic, fighter, 15);
    expect([eligible.start(0), eligible.start(1), eligible.max]).toEqual([1, 1, 6]);
    const modern = recovery(row(rows, CS), fighter, 15);
    expect([modern.start(0), modern.max]).toEqual([0, 6]);
  });

  test("PHB Trip Attack links only to its Fighter's still-held Combat Superiority dice", () => {
    const rows = recoveryRows();
    const pool = grantedPool(row(rows, phbMaster), fighter.id);
    const trip = row(rows, "optionalFeature:trip attack|phb");
    const provider: PcFeature = {
      id: "provider" as PcFeature["id"], name: pool.source.name, source: pool.source, category: "subclass",
      classId: fighter.id, poolIds: [pool.id], choices: [], paragraphs: [],
    };
    const maneuver: PcFeature = {
      id: "trip" as PcFeature["id"], name: trip.name, category: "class", classId: fighter.id, choices: [], paragraphs: [],
      source: pcWithFeatureMarks({ name: trip.name, catalogId: 2 }, {
        id: 2, kind: trip.kind, name: trip.name, source: trip.source, origin: "imported", revision: 1,
        metadata: trip.content.metadata, sections: [], choices: [], references: [],
      }),
    };
    const second = { ...fighter, id: "second" as PcClassId };
    const build = {
      ...initialPcBuild({
        templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
        abilityScores: scores, speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
      }),
      classes: [fighter, second], pools: [pool], features: [provider, maneuver],
    };
    expect([...pcCostPools(build, maneuver)]).toEqual([[pool.id, "superiority-dice"]]);
    expect(pcCostPools(build, { ...maneuver, classId: second.id }).size).toBe(0);
    expect(pcCostPools({ ...build, features: [maneuver] }, maneuver).size).toBe(0);
    expect(pcCostPools({ ...build, pools: [{ ...pool, scaling: undefined, capacity: 4 }] }, maneuver).size).toBe(0);
  });

  test("the three pools carry their fixed keys, labels and recoveries, and Brakka's numbers at each threshold", () => {
    const { rows, invalid } = planOf();
    expect(invalid).toEqual([]);
    const pool = (key: string) => {
      const { key: resourceKey, label, recovery } = row(rows, key).content.metadata.resources![0];
      return { resourceKey, label, recovery };
    };
    const shortOrLong = [{ on: "short", kind: "all" }, { on: "long", kind: "all" }];
    expect(pool(AS)).toEqual({ resourceKey: "action-surge", label: "Action Surge", recovery: shortOrLong });
    expect(pool(IND)).toEqual({ resourceKey: "indomitable", label: "Indomitable", recovery: [{ on: "long", kind: "all" }] });
    expect(pool(CS)).toEqual({ resourceKey: "superiority-dice", label: "Superiority Dice", recovery: shortOrLong });
    for (const key of [AS, IND, CS]) expect(row(rows, key).content.metadata.resources).toHaveLength(1);
    const numbers = (level: number) => [AS, IND, CS].map(key => capacity(row(rows, key), level));
    expect(numbers(2)).toEqual([1, 0, 0]);
    expect(numbers(3)).toEqual([1, 0, 4]);
    expect(numbers(9)).toEqual([1, 1, 5]);
    expect(numbers(13)).toEqual([1, 2, 5]);
    expect(numbers(16)).toEqual([1, 2, 6]);
    expect(numbers(17)).toEqual([2, 3, 6]);
    expect(numbers(20)).toEqual([2, 3, 6]);
    // Battle Master 3/7/10/15/18: four d8, five d8, five d10, six d10, six d12.
    const dice = row(rows, CS).content.metadata.featureDice!;
    expect([3, 7, 10, 13, 15, 17, 18, 20].map(level => at(dice, level))).toEqual([
      { count: 4, faces: 8 }, { count: 5, faces: 8 }, { count: 5, faces: 10 }, { count: 5, faces: 10 },
      { count: 6, faces: 10 }, { count: 6, faces: 10 }, { count: 6, faces: 12 }, { count: 6, faces: 12 },
    ]);
    for (const level of [3, 7, 15]) expect(at(dice, level).count).toBe(capacity(row(rows, CS), level));
    // Later rule rows and upgrades stay browsable and own nothing; Second Wind keeps its table pool.
    for (const key of ["classFeature:indomitable|fighter|xphb|13|xphb", "classFeature:indomitable|fighter|xphb|17|xphb",
      "classFeature:action surge|fighter|xphb|17|xphb", "subclassFeature:improved combat superiority|fighter|xphb|battle master|xphb|10|xphb"]) {
      expect(row(rows, key).content.metadata).toEqual({});
    }
    expect(row(rows, "class:fighter|xphb").content.metadata.resources?.map(resource => resource.key)).toEqual(["second-wind"]);
    for (const key of [AS, IND, CS, SNEAK]) {
      const { kind, name, level, content: { metadata, choices } } = row(rows, key);
      expect([key, validatePcCatalogOption({ kind, name, description: "Rules.", level, metadata, choices } as never)]).toEqual([key, expect.objectContaining({ ok: true })]);
    }
  });

  test("the XPHB Fighter and its WoW copy grant Action Surge and Indomitable once; a changed reprint and an unreviewed class keep theirs", () => {
    const { rows, unsupported } = planOf();
    const once = ["classFeature:second wind|fighter|xphb|1|xphb", AS, "classFeature:fighter subclass|fighter|xphb|3|xphb", IND];
    expect(progression(row(rows, "class:fighter|xphb"))).toEqual(once);
    expect(progression(row(rows, "class:warrior|wow"))).toEqual(once);
    expect(progression(row(rows, "class:gladiator|hb"))).toEqual(["classFeature:indomitable|gladiator|hb|9|hb", "classFeature:indomitable|gladiator|hb|13|hb"]);
    expect(unsupported.filter(issue => /Repeated/.test(issue.message))).toEqual([]);

    // 04-R2: changed text, a changed structured field (a real upgrade) or changed edge flags keep the later grant, reported
    // on the Fighter and its copy alike; the upgrade's own proficiency still reaches the catalog row.
    const IND13 = "classFeature:indomitable|fighter|xphb|13|xphb";
    const IND17 = "classFeature:indomitable|fighter|xphb|17|xphb";
    const kept = [...once.slice(0, 3), IND, IND13];
    for (const patch of [
      { indomitable13: ["If you fail a saving throw, you can reroll it with advantage."] },
      { indomitable13Fields: { skillProficiencies: [{ athletics: true }] } },
      { fighterFeatures: FIGHTER_FEATURES.map(entry => entry === "Indomitable|Fighter|XPHB|13" ? { classFeature: entry, tableDisplayName: "Indomitable (two uses)" } : entry) },
    ] satisfies Patch[]) {
      const changed = planOf(patch);
      for (const owner of ["class:fighter|xphb", "class:warrior|wow"]) {
        expect([patch, progression(row(changed.rows, owner))]).toEqual([patch, kept]);
        expect(changed.unsupported).toContainEqual({ label: owner, message: 'Repeated "Indomitable" at level 13 differs from its first grant and stays a grant.' });
        expect(changed.unsupported.filter(issue => issue.label === owner && /Repeated/.test(issue.message))).toHaveLength(1);
      }
    }
    const upgrade = planOf({ indomitable13Fields: { skillProficiencies: [{ athletics: true }] } });
    expect(row(upgrade.rows, IND13).content.metadata.proficiencies).toEqual([expect.objectContaining({ kind: "skill", value: "athletics" })]);

    // A missing reviewed base keeps every later entry of that feature and reports each, on both owners; Action Surge is unaffected.
    const baseless = planOf({ fighterFeatures: FIGHTER_FEATURES.filter(entry => entry !== "Indomitable|Fighter|XPHB|9") });
    for (const owner of ["class:fighter|xphb", "class:warrior|wow"]) {
      expect(progression(row(baseless.rows, owner))).toEqual([...once.slice(0, 3), IND13, IND17]);
      expect(baseless.unsupported.filter(issue => issue.label === owner && /Repeated/.test(issue.message)).map(issue => issue.message)).toEqual([
        'Repeated "Indomitable" at level 13 has no reviewed base grant and stays a grant.',
        'Repeated "Indomitable" at level 17 has no reviewed base grant and stays a grant.',
      ]);
    }
  });

  test("Sneak Attack reads the Rogue's dice column, shared by the WoW Rogue; Nyx's levels; a malformed column stays text", () => {
    const { rows } = planOf();
    const dice = row(rows, SNEAK).content.metadata.featureDice!;
    expect(dice).toHaveLength(20);
    expect([1, 4, 5, 6, 7].map(level => at(dice, level))).toEqual([1, 2, 3, 3, 4].map(count => ({ count, faces: 6 })));
    expect(progression(row(rows, "class:rogue|wow"))).toEqual([SNEAK]);
    expect(row(rows, SNEAK).content.sections).toEqual([{ text: "Extra damage: 1d6." }]);

    for (const sneakAttack of [[[{ type: "dice", toRoll: [{ number: 1, faces: 7 }] }]], [["1d6"]], [[{ type: "dice", toRoll: [{ number: 1, faces: 6 }, { number: 1, faces: 6 }] }]]]) {
      const broken = planOf({ sneakAttack });
      expect(row(broken.rows, SNEAK).content.metadata.featureDice).toBeUndefined();
      expect(broken.unsupported).toContainEqual({ label: SNEAK, message: 'Unsupported dice column "Sneak Attack" stays text.' });
    }
  });

  test("X7: a WoW Rogue whose resolved Sneak Attack column changes keeps the shared dice as text; the matching pin and the original alone keep them", () => {
    // Same reference to the XPHB feature row, level one now 1d8.
    const changedColumn = Array.from({ length: 20 }, (_, i) => i ? sneak(i + 1) : [{ type: "dice", toRoll: [{ number: 1, faces: 8 }], rollable: true }]);
    const changed = planOf({ wowRogue: { classTableGroups: [{ colLabels: ["Sneak Attack"], rows: changedColumn }] } });
    expect(progression(row(changed.rows, "class:rogue|wow"))).toEqual([SNEAK]);
    expect(row(changed.rows, SNEAK).content.metadata.featureDice).toBeUndefined();
    expect(changed.unsupported).toContainEqual({ label: SNEAK, message: 'Dice column "Sneak Attack" differs on class:rogue|wow; the dice stay text.' });
    expect(row(changed.rows, SNEAK).content.sections).toEqual([{ text: "Extra damage: 1d6." }]);
    // A copy that drops the column while still granting the feature conflicts too.
    const dropped = planOf({ wowRogue: { classTableGroups: [] } });
    expect(row(dropped.rows, SNEAK).content.metadata.featureDice).toBeUndefined();

    const matching = planOf().rows;
    const original = planOf(undefined, createSourceFilter({ only: ["XPHB"] }));
    expect(original.rows.some(candidate => candidate.key === "class:rogue|wow")).toBe(false);
    // Excluded copies are not judged: only the rows the plan publishes.
    const excludedChanged = planOf({ wowRogue: { classTableGroups: [{ colLabels: ["Sneak Attack"], rows: changedColumn }] } }, createSourceFilter({ only: ["XPHB"] }));
    for (const rows of [matching, original.rows, excludedChanged.rows]) {
      expect(at(row(rows, SNEAK).content.metadata.featureDice!, 1)).toEqual({ count: 1, faces: 6 });
    }
    expect(original.unsupported.filter(issue => /differs on/.test(issue.message))).toEqual([]);
  });

  test("maneuvers across sources spend one die and only Combat Superiority owns the pool", () => {
    const { rows, unsupported } = planOf();
    expect(rows.filter(r => r.content.metadata.resources?.some(pool => pool.key === "superiority-dice")).map(r => r.key)).toEqual([CS]);
    for (const key of ["optionalFeature:trip attack|xphb", "optionalFeature:mortal strike|wow"]) {
      expect(row(rows, key).content.metadata.consumes).toEqual([{ resourceKey: "superiority-dice", amount: 1 }]);
      expect(unsupported.filter(issue => issue.label === key)).toEqual([]);
    }
  });

  test("a matching class column cannot rescue an unreviewed maneuver shape", () => {
    const option = (name: string, cost: object, featureType = ["MV:B"]) => ({
      name, source: "HB", featureType, consumes: { name: "Superiority Die", ...cost },
    });
    const { rows, unsupported } = buildPcCatalogImportPlan({
      ...inputs(), classFiles: [{ file: "class/home.json", data: { class: [{ name: "Home", source: "HB",
        classTableGroups: [{ colLabels: ["Superiority Dice", "Rages"], rows: [[2, 3]] }] }] } }],
      optionalFeatures: { optionalfeature: [
        option("Custom", { amount: 1 }), option("Ambush", {}, ["Other"]), option("Mixed", {}, ["MV:B", "Other"]),
        option("Range", { amountMin: 1 }), option("Double", { amount: 2 }), option("Text", { amount: "1" }),
        option("Other cost", { name: "Rage" }), option("Composite", { extra: "Rage" }), option("Plural", { name: "Superiority Dice" }),
      ] },
    }, createSourceFilter({ only: ["HB"] }));
    expect(byName(rows, "Custom").content.metadata.consumes).toEqual([{ resourceKey: "superiority-dice", amount: 1 }]);
    for (const name of ["Ambush", "Mixed", "Range", "Double", "Text", "Other cost", "Composite", "Plural"]) {
      const candidate = byName(rows, name);
      expect(candidate.content.metadata.consumes).toBeUndefined();
      expect(unsupported).toContainEqual({ label: candidate.key, message: expect.stringMatching(/stays manual/) });
    }
  });

  test("variable prices stay manual even when the older class columns resolve", () => {
    const owner = (name: string, label: string) => ({ name, source: "PHB", classTableGroups: [{ colLabels: [label], rows: [[2]] }] });
    const monk = (name: string, subclassShortName: string, level: number, amount: number, source = "XGE") => ({
      name, subclassShortName, level, source, subclassSource: source, className: "Monk", classSource: "PHB", consumes: { name: "Ki", amount },
    });
    const { rows, unsupported } = buildPcCatalogImportPlan({ ...inputs(), classFiles: [{ file: "class/variable.json", data: {
      class: [owner("Monk", "Ki Points"), owner("Sorcerer", "Sorcery Points")],
      subclassFeature: [
        monk("Touch of the Long Death", "Long Death", 17, 1, "SCAG"), monk("Sharpen the Blade", "Kensei", 11, 3),
        monk("Searing Arc Strike", "Sun Soul", 6, 2), monk("Mastery of Death", "Long Death", 11, 1, "SCAG"),
        { name: "Bastion of Law", subclassShortName: "Clockwork Soul", level: 6, source: "TCE", subclassSource: "TCE",
          className: "Sorcerer", classSource: "PHB", consumes: { name: "Sorcery Point" } },
      ],
    } }] }, createSourceFilter({ exclude: [], includeReprinted: true }));
    for (const name of ["Touch of the Long Death", "Sharpen the Blade", "Searing Arc Strike", "Bastion of Law"]) {
      const candidate = byName(rows, name);
      expect(candidate.content.metadata.consumes).toBeUndefined();
      expect(unsupported).toContainEqual({ label: candidate.key, message: expect.stringMatching(/^Variable/) });
    }
    expect(byName(rows, "Mastery of Death").content.metadata.consumes).toEqual([{ resourceKey: "ki-points", amount: 1 }]);
  });

  const psiPlan = (fighter: "present" | "missing" | "changed") => {
    const warrior = { className: "Fighter", subclassShortName: "Psi Warrior" };
    const rogue = { className: "Rogue", subclassShortName: "Soulknife" };
    const provider = (owner: typeof warrior) => ({
      ...owner, name: "Psionic Power", level: 3, entries: [{
        type: "table", caption: owner.subclassShortName + " Energy Dice", colLabels: [owner.className + " Level", "Die Size", "Number"],
        rows: [["3", "{@dice D6}", "4"], ["5", "{@dice D8}", "6"], ["9", "{@dice D8}", "8"],
          ["11", "{@dice D10}", owner === warrior && fighter === "changed" ? "9" : "8"], ["13", "{@dice D10}", "10"], ["17", "{@dice D12}", "12"]],
      }],
    });
    const power = (owner: typeof warrior, name: string, level: number) => ({ ...owner, name, level, consumes: { name: "Psionic Energy Die" } });
    return buildPcCatalogImportPlan({ ...inputs(), optionalFeatures: { optionalfeature: [] }, classFiles: [{ file: "class/psi.json", data: {
      subclassFeature: [
        power(warrior, "Protective Field", 3), power(warrior, "Psionic Strike", 3), power(rogue, "Psychic Teleportation", 9),
        power(rogue, "Protective Field", 3), power(warrior, "Guarded Mind", 10),
        { ...power(warrior, "Psionic Strike", 3), source: "HB" }, { ...provider(warrior), source: "HB" },
        ...(fighter === "missing" ? [] : [provider(warrior)]), provider(rogue),
      ].map(feature => ({ source: "XPHB", classSource: "XPHB", subclassSource: "XPHB", ...feature })),
    } }] }, createSourceFilter({ exclude: [], includeReprinted: true }));
  };

  test("the TCE powers spend their own subclass's dice; a success-only cost and a free-first use stay manual", () => {
    const power = (name: string, className: string, subclassShortName: string, level: number, consumes = true) => ({
      name, className, subclassShortName, level, classSource: "PHB", source: "TCE", subclassSource: "TCE",
      ...(consumes ? { consumes: { name: "Psionic Energy Die" } } : {}),
    });
    const { rows } = buildPcCatalogImportPlan({ ...inputs(), optionalFeatures: { optionalfeature: [] }, classFiles: [{ file: "class/psi.json", data: {
      subclassFeature: [
        power("Psionic Power", "Fighter", "Psi Warrior", 3, false), power("Psionic Power", "Rogue", "Soulknife", 3, false),
        power("Protective Field", "Fighter", "Psi Warrior", 3), power("Psionic Strike", "Fighter", "Psi Warrior", 3),
        // TCE p. 63 prints the die spend of Psychic Teleportation without a `consumes` field.
        power("Psychic Teleportation", "Rogue", "Soulknife", 9, false),
        power("Psi-Bolstered Knack", "Rogue", "Soulknife", 3), power("Psychic Whispers", "Rogue", "Soulknife", 3, false),
      ],
    } }] }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const paid = rows.filter(r => r.content.metadata.consumes);
    expect(paid.map(r => r.name).sort()).toEqual(["Protective Field", "Psionic Strike", "Psychic Teleportation"]);
    for (const r of paid) expect(r.content.metadata.consumes).toEqual([{ resourceKey: "psionic-energy-dice", amount: 1 }]);
  });

  test("only the reviewed direct costs follow their own XPHB Psionic Power table", () => {
    const fighter = "subclassFeature:psionic power|fighter|xphb|psi warrior|xphb|3|xphb";
    const rogue = "subclassFeature:psionic power|rogue|xphb|soulknife|xphb|3|xphb";
    for (const state of ["present", "missing", "changed"] as const) {
      const { rows, unsupported } = psiPlan(state);
      const owners = rows.filter(r => r.content.metadata.resources?.some(pool => pool.key === "psionic-energy-dice"));
      expect(owners.map(r => r.key).sort()).toEqual(state === "present" ? [fighter, rogue] : [rogue]);
      for (const owner of owners) {
        expect(owner.content.metadata.resources).toEqual([{
          key: "psionic-energy-dice", label: "Psionic Energy Dice",
          capacity: { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 6, 6, 6, 6, 8, 8, 8, 8, 10, 10, 10, 10, 12, 12, 12, 12] },
          recovery: [{ on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" }],
        }]);
        // XPHB pp. 98 and 133: d6, d8 at 5, d10 at 11, d12 at 17, beside the table's count.
        expect([3, 5, 9, 11, 13, 17].map(level => owner.content.metadata.featureDice?.[level - 1])).toEqual([
          { count: 4, faces: 6 }, { count: 6, faces: 8 }, { count: 8, faces: 8 },
          { count: 8, faces: 10 }, { count: 10, faces: 10 }, { count: 12, faces: 12 },
        ]);
      }
      const paid = ["subclassFeature:psychic teleportation|rogue|xphb|soulknife|xphb|9|xphb"];
      if (state === "present") paid.push(fighter.replace("psionic power", "protective field"), fighter.replace("psionic power", "psionic strike"),
        "subclassFeature:guarded mind|fighter|xphb|psi warrior|xphb|10|xphb");
      expect(rows.filter(r => r.content.metadata.consumes).map(r => r.key).sort()).toEqual(paid.sort());
      for (const key of paid) expect(row(rows, key).content.metadata.consumes).toEqual([{ resourceKey: "psionic-energy-dice", amount: 1 }]);
      expect(unsupported.filter(issue => issue.message.includes('Unresolved resource "Psionic Energy Die"'))).toHaveLength(6 - paid.length);
    }
  });
});

describe("calculated initiative, Jack of All Trades and movement (08)", () => {
  const empty = { classFiles: [], backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] }, races: { race: [] } };
  const speedTable = [0, 10, 10, 10, 10, 15, 15, 15, 15, 20, 20, 20, 20, 25, 25, 25, 25, 30, 30, 30];
  const monkRows = () => speedTable.map((value, index) => [`d${index}`, index, { type: "bonusSpeed", value }]);
  const monk = (source: string) => ({ name: "Monk", source, hd: { number: 1, faces: 8 }, proficiency: ["str", "dex"],
    classTableGroups: [{ colLabels: ["Martial Arts", "Points", "Unarmored Movement"], rows: monkRows() }] });
  const jack = (source: string) => ({ name: "Jack of All Trades", source, className: "Bard", classSource: source, level: 2, entries: ["Half proficiency."] });
  const plan = (patch: Record<string, unknown>) => buildPcCatalogImportPlan({ ...empty, ...patch } as Parameters<typeof buildPcCatalogImportPlan>[0],
    createSourceFilter({ exclude: [], includeReprinted: true }));
  const valid = ({ key, kind, name, content: { metadata, choices } }: PcCatalogImportRow) =>
    // A stored lineage choice names its variants by reference position, which authoring does not take.
    expect([key, validatePcCatalogOption({ kind, name, description: "Rules.", metadata, choices: choices.filter(choice => choice.kind !== "lineage") })])
      .toMatchObject([key, { ok: true }]);

  test("the real XPHB Alert, Jack of All Trades and Monk carry their reviewed rules", () => {
    const { rows, invalid } = buildPcCatalogImportPlan(pcBuilderRealInputs(), createSourceFilter({ only: ["XPHB"] }));
    expect(invalid).toEqual([]);
    expect(byName(rows, "Alert", "feat").content.metadata.changes).toMatchObject([{ row: { to: "initiative", rank: "full" } }]);
    expect(byName(rows, "Jack of All Trades").content.metadata.jackOfAllTrades).toBe("skills");
    expect(byName(rows, "Monk", "class").content.metadata.unarmoredMovementByLevel).toEqual(speedTable);
    // A feat or feature without a reviewed rule gets none of them.
    for (const row of rows.filter(entry => !["Alert", "Jack of All Trades", "Monk"].includes(entry.name))) {
      expect([row.name, row.content.metadata.jackOfAllTrades, row.content.metadata.unarmoredMovementByLevel])
        .toEqual([row.name, undefined, undefined]);
    }
  });

  test("each printing keys its own rule: PHB Alert adds +5, Harengon proficiency, the 2014 Jack also covers initiative", () => {
    const { rows, invalid } = plan({
      feats: { feat: [{ name: "Alert", source: "PHB", entries: ["+5 to initiative."] }, { name: "Alert", source: "XPHB", entries: ["Proficiency."] }] },
      races: { race: ["MPMM", "WBtW"].map(source => ({ name: "Harengon", source, size: ["M"], speed: 30, entries: ["Hare-Trigger."] })) },
      classFiles: [{ file: "class/bard.json", data: { classFeature: [jack("PHB"), jack("XPHB")] } }],
    });
    expect(invalid).toEqual([]);
    const effects = rows.map(row => [row.key, row.content.metadata.changes?.[0].row.kind === "add" ? row.content.metadata.changes[0].row.amount : row.content.metadata.jackOfAllTrades]);
    expect(effects).toEqual(expect.arrayContaining([
      ["feat:alert|phb", 5], ["feat:alert|xphb", { of: "proficiency" }],
      ["species:harengon|mpmm", { of: "proficiency" }], ["species:harengon|wbtw", { of: "proficiency" }],
      ["classFeature:jack of all trades|bard|phb|2|phb", "skillsAndInitiative"], ["classFeature:jack of all trades|bard|xphb|2|xphb", "skills"],
    ]));
    expect(effects).toHaveLength(6);
    rows.forEach(valid);
  });

  test("the level 20 features that raise two scores carry the increase and maximum of their printing, once per class that refers to them", () => {
    const capstone = (name: string, className: string, source: string) => ({ name, source, className, classSource: source, level: 20, entries: ["Two scores increase."] });
    const { rows, invalid } = plan({ classFiles: [{ file: "class/capstones.json", data: {
      class: [
        { name: "Barbarian", source: "XPHB", hd: { number: 1, faces: 12 }, classFeatures: ["Primal Champion|Barbarian|XPHB|20"] },
        { name: "Shaman", source: "WoW", hd: { number: 1, faces: 10 }, classFeatures: ["Primal Champion|Barbarian|XPHB|20|XPHB"] },
      ],
      classFeature: [capstone("Primal Champion", "Barbarian", "PHB"), capstone("Primal Champion", "Barbarian", "XPHB"), capstone("Body and Mind", "Monk", "XPHB"), capstone("Perfect Self", "Monk", "PHB")],
    } }] });
    expect(invalid).toEqual([]);
    const both = (abilities: string[], ceiling: number) => abilities.map(ability => ({ ability, amount: 4, ceiling }));
    expect(Object.fromEntries(rows.filter(row => row.kind === "classFeature").map(row => [row.key, row.content.metadata.abilityIncreases]))).toEqual({
      "classFeature:primal champion|barbarian|phb|20|phb": both(["str", "con"], 24),
      "classFeature:primal champion|barbarian|xphb|20|xphb": both(["str", "con"], 25),
      "classFeature:body and mind|monk|xphb|20|xphb": both(["dex", "wis"], 25),
      "classFeature:perfect self|monk|phb|20|phb": undefined,
    });
    for (const name of ["Barbarian", "Shaman"]) {
      const owner = byName(rows, name, "class");
      expect(owner.references.map(reference => [reference.relation, reference.target.key, reference.level])).toEqual([["progression", "classFeature:primal champion|barbarian|xphb|20|xphb", 20]]);
      expect(owner.content.metadata.abilityIncreases).toBeUndefined();
    }
    rows.forEach(valid);
  });

  test("a speed equal to the walking speed is a relation with its printing's restriction, never a copied number", () => {
    const { rows, invalid } = plan({ races: {
      race: [
        { name: "Owlin", source: "SCC", size: ["M"], speed: { walk: 30, fly: true }, entries: ["Flight."] },
        { name: "Tabaxi", source: "MPMM", size: ["M"], speed: { walk: 30, climb: true }, entries: ["Claws."] },
        { name: "Aarakocra", source: "PHB", size: ["M"], speed: { walk: 25, fly: 50 }, entries: ["Flight."] },
      ],
      subrace: [{ name: "Snowy", raceName: "Owlin", raceSource: "SCC", source: "SCC", speed: { walk: 30, fly: true }, entries: ["White."] }],
    } });
    expect(invalid).toEqual([]);
    const owlin = byName(rows, "Owlin", "species");
    expect(owlin.content.metadata).toMatchObject({ speeds: { walk: 30 }, walkingSpeeds: [{ mode: "fly", restriction: "noMediumOrHeavyArmor" }] });
    expect(byName(rows, "Tabaxi", "species").content.metadata).toMatchObject({ speeds: { walk: 30 }, walkingSpeeds: [{ mode: "climb" }] });
    // A fixed flying speed stays a number.
    expect(byName(rows, "Aarakocra", "species").content.metadata).toMatchObject({ speeds: { walk: 25, fly: 50 } });
    expect(byName(rows, "Aarakocra", "species").content.metadata.walkingSpeeds).toBeUndefined();
    // The lineage's copy of its species' flight, unrestricted in its own row, adds nothing that would escape the restriction.
    const snowy = rows.find(row => row.kind === "lineage")!;
    expect(snowy.content.metadata.walkingSpeeds).toBeUndefined();
    rows.forEach(valid);
  });

  test("Unarmored Movement reads the reviewed Monk printings' speed column; any other class with one gets nothing", () => {
    const other = { ...monk("XPHB"), name: "Runner" };
    const bare = { ...monk("PHB"), classTableGroups: [] };
    const { rows, unsupported } = plan({ classFiles: [
      { file: "class/monk.json", data: { class: [monk("XPHB"), bare, other] } },
    ] });
    expect(rows.find(row => row.key === "class:monk|xphb")?.content.metadata.unarmoredMovementByLevel).toEqual(speedTable);
    expect(rows.find(row => row.key === "class:runner|xphb")?.content.metadata.unarmoredMovementByLevel).toBeUndefined();
    expect(rows.find(row => row.key === "class:monk|phb")?.content.metadata.unarmoredMovementByLevel).toBeUndefined();
    expect(unsupported).toContainEqual({ label: "class:monk|phb", message: "Unarmored Movement has no speed bonus table." });
    rows.forEach(valid);
  });
});

describe("catalog vitals by reviewed identity (catalog-vitals 02, design §7)", () => {
  // Names and sources as printed in the pinned 5etools data (01b77a4f); rules from expectations.md and 01.families.md.
  const empty = { classFiles: [], backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] }, races: { race: [] } };
  const plan = (patch: Record<string, unknown>) => buildPcCatalogImportPlan({ ...empty, ...patch } as Parameters<typeof buildPcCatalogImportPlan>[0],
    createSourceFilter({ exclude: [], includeReprinted: true }));
  const text = (name: string) => [`${name} rules.`];
  const feat = (name: string, source: string) => ({ name, source, entries: text(name) });
  const race = (name: string, source: string, size = ["M"]) => ({ name, source, size, speed: 30, entries: text(name) });
  const subrace = (name: string, raceName: string, raceSource: string, source = raceSource) => ({ name, raceName, raceSource, source, entries: text(name) });
  const classFeature = (name: string, className: string, source: string, level: number) =>
    ({ name, source, className, classSource: source, level, entries: text(name) });
  const subclassFeature = (name: string, className: string, classSource: string, subclassShortName: string, subclassSource: string, level: number, source = subclassSource) =>
    ({ name, source, className, classSource, subclassShortName, subclassSource, level, entries: text(name) });
  const inputs = {
    feats: { feat: [feat("Tough", "PHB"), feat("Tough", "XPHB"), feat("Boon of Fortitude", "XPHB"), feat("Defense", "XPHB"), feat("Dragon Hide", "XGE")] },
    optionalFeatures: { optionalfeature: [{ ...feat("Defense", "PHB"), featureType: ["FS:F"] }] },
    races: {
      race: [
        race("Dwarf", "XPHB"), { name: "Dwarf", source: "WoW", _copy: { name: "Dwarf", source: "XPHB" } }, race("Dwarf (Kaladesh)", "PSK"), race("Dwarf", "PHB"),
        race("Human (Innistrad)", "PSI"), race("Goblin", "PSZ", ["S"]), race("Autognome", "AAG", ["S"]), race("Thri-kreen", "AAG", ["S", "M"]),
        race("Tortle", "MPMM", ["S", "M"]), race("Tortle", "TTP"), race("Warforged", "EFA", ["S", "M"]), race("Warforged", "ERLW"),
        race("Troglodyte", "DMG"), race("Lizardfolk", "DMG"), race("Lizardfolk", "MPMM"), race("Lizardfolk", "VGM"), race("Loxodon", "GGR"),
        race("Locathah", "LR"), race("Simic Hybrid", "GGR"), { ...race("Verdan", "AI"), size: ["V"] },
      ],
      subrace: [subrace("Hill", "Dwarf", "PHB"), subrace("Mountain", "Dwarf", "PHB"), subrace("Stensia", "Human (Innistrad)", "PSI"), subrace("Ixalan", "Goblin", "PSZ", "PSX")],
    },
    classFiles: [
      { file: "class/class-barbarian.json", data: { classFeature: [classFeature("Unarmored Defense", "Barbarian", "PHB", 1), classFeature("Unarmored Defense", "Barbarian", "XPHB", 1)] } },
      { file: "class/class-monk.json", data: { classFeature: [classFeature("Unarmored Defense", "Monk", "PHB", 1), classFeature("Unarmored Defense", "Monk", "XPHB", 1)] } },
      { file: "class/class-bard.json", data: { subclassFeature: [
        subclassFeature("Dazzling Footwork", "Bard", "XPHB", "Dance", "XPHB", 3), subclassFeature("Unarmored Defense", "Bard", "XPHB", "Dance", "XPHB", 3),
      ] } },
      { file: "class/class-sorcerer.json", data: { subclassFeature: [
        subclassFeature("Draconic Resilience", "Sorcerer", "PHB", "Draconic", "PHB", 1), subclassFeature("Draconic Resilience", "Sorcerer", "XPHB", "Draconic", "XPHB", 3),
      ] } },
      { file: "class/class-mystic.json", data: { subclassFeature: [
        subclassFeature("Immortal Durability", "Mystic", "UATheMysticClass", "Immortal", "UATheMysticClass", 1),
      ] } },
      { file: "class/class-paladin.json", data: { subclassFeature: [subclassFeature("Genie's Splendor", "Paladin", "XPHB", "Noble Genies", "FRHoF", 3)] } },
      { file: "class/class-cleric.json", data: { subclassFeature: [subclassFeature("Soul of the Forge", "Cleric", "PHB", "Forge", "XGE", 6)] } },
      { file: "class/class-wizard.json", data: { subclassFeature: [subclassFeature("Undead Thralls", "Wizard", "PHB", "Necromancy", "PHB", 6)] } },
      { file: "class/class-druid.json", data: { subclassFeature: [subclassFeature("Circle Forms", "Druid", "XPHB", "Moon", "XPHB", 3)] } },
    ],
  };
  const formula = (key: keyof typeof PC_ARMOR_FORMULAS) => ({ armorFormulas: [PC_ARMOR_FORMULAS[key]] });
  const perLevel = (amount: number) => ({ hitPointBonus: { by: "level", amount } });
  const perClassLevel = { hitPointBonus: { by: "class", amount: 1 } };
  const bonus = (amount: number, needs?: string) => ({ changes: [{ row: { kind: "add", to: "ac", amount, ...(needs && { needs }) } }] });

  test("each assigned identity carries exactly its rule, and nothing else carries one", () => {
    const { rows, invalid } = plan(inputs);
    expect(invalid).toEqual([]);
    const vitals = Object.fromEntries(rows.flatMap(({ key, content: { metadata } }) => {
      const picked = Object.fromEntries((["hitPointBonus", "armorFormulas", "changes", "sizeByLevel"] as const).flatMap(field => metadata[field] ? [[field, metadata[field]]] : []));
      return Object.keys(picked).length ? [[key, picked]] : [];
    }));
    expect(vitals).toEqual({
      "feat:tough|phb": perLevel(2),
      "feat:tough|xphb": perLevel(2),
      "lineage:stensia|human (innistrad)|psi|psi": perLevel(2),
      "species:dwarf|xphb": perLevel(1),
      "species:dwarf|wow": perLevel(1),
      "species:dwarf (kaladesh)|psk": perLevel(1),
      "lineage:hill|dwarf|phb|phb": perLevel(1),
      "subclassFeature:draconic resilience|sorcerer|phb|draconic|phb|1|phb": { ...perClassLevel, ...formula("draconic2014") },
      "subclassFeature:draconic resilience|sorcerer|xphb|draconic|xphb|3|xphb": { ...perClassLevel, ...formula("draconic2024") },
      "subclassFeature:immortal durability|mystic|uathemysticclass|immortal|uathemysticclass|1|uathemysticclass": { ...perClassLevel, ...formula("immortal") },
      "feat:boon of fortitude|xphb": { hitPointBonus: { by: "flat", amount: 40 } },
      "classFeature:unarmored defense|barbarian|phb|1|phb": formula("barbarian"),
      "classFeature:unarmored defense|barbarian|xphb|1|xphb": formula("barbarian"),
      "classFeature:unarmored defense|monk|phb|1|phb": formula("monk"),
      "classFeature:unarmored defense|monk|xphb|1|xphb": formula("monk"),
      "subclassFeature:unarmored defense|bard|xphb|dance|xphb|3|xphb": formula("dance"),
      "subclassFeature:genie's splendor|paladin|xphb|noble genies|frhof|3|frhof": formula("genie"),
      "species:autognome|aag": formula("autognome"),
      "species:thri-kreen|aag": formula("thriKreen"),
      "species:goblin|psz": formula("goblin"),
      "species:tortle|mpmm": formula("tortle"),
      "species:tortle|ttp": formula("tortleTtp"),
      "species:warforged|efa": bonus(1),
      "species:warforged|erlw": bonus(1),
      "species:troglodyte|dmg": bonus(1),
      "species:lizardfolk|dmg": bonus(3),
      "species:lizardfolk|mpmm": formula("lizardfolk"),
      "species:lizardfolk|vgm": formula("lizardfolk"),
      "species:locathah|lr": formula("locathah"),
      "species:loxodon|ggr": formula("loxodon"),
      "feat:dragon hide|xge": formula("dragonHide"),
      "feat:defense|xphb": bonus(1, "armor"),
      "optionalFeature:defense|phb": bonus(1, "armor"),
      "subclassFeature:soul of the forge|cleric|phb|forge|xge|6|xge": bonus(1, "heavyArmor"),
      // GGR p20, Carapace: one answer of the level 5 question.
      "species:simic hybrid|ggr": { changes: [{ row: { kind: "add", to: "ac", amount: 1, needs: "notHeavyArmor" }, branch: { groupId: "enhancement-5", alternativeId: "carapace" } }] },
      "species:verdan|ai": { sizeByLevel: [{ level: 1, size: "small" }, { level: 5, size: "medium" }] },
    });
    rows.forEach(({ key, kind, name, content: { metadata, choices } }) =>
      expect([key, validatePcCatalogOption({ kind, name, description: "Rules.", metadata, choices: choices.filter(choice => choice.kind !== "lineage") })])
        .toMatchObject([key, { ok: true }]));
  });

  test("the two Tortle shells stay distinct, Monk and Dance forbid a shield, and formulas follow the shared definitions", () => {
    const { rows } = plan(inputs);
    const armor = (key: string) => rows.find(row => row.key === key)?.content.metadata.armorFormulas?.[0];
    expect(armor("species:tortle|mpmm")).toEqual({ id: "formula:tortle", label: "Natural Armor (Tortle)", base: 17, abilities: [], armor: "any", shield: "allowed" });
    expect(armor("species:tortle|ttp")).toEqual({ id: "formula:tortle-ttp", label: "Natural Armor (Tortle)", base: 17, abilities: [], armor: "any", shield: "allowed" });
    expect(armor("classFeature:unarmored defense|monk|xphb|1|xphb")).toMatchObject({ base: 10, abilities: ["dex", "wis"], armor: "none", shield: "forbidden" });
    expect(armor("subclassFeature:unarmored defense|bard|xphb|dance|xphb|3|xphb")).toMatchObject({ base: 10, abilities: ["dex", "cha"], armor: "none", shield: "forbidden" });
    expect(armor("classFeature:unarmored defense|barbarian|xphb|1|xphb")).toMatchObject({ base: 10, abilities: ["dex", "con"], armor: "none", shield: "allowed" });
    expect(armor("species:goblin|psz")).toMatchObject({ base: 11, abilities: ["dex"], armor: "none" });
    // Each row owns its own copy: changing one leaves the shared definition alone.
    armor("species:goblin|psz")!.abilities.push("con");
    expect(PC_ARMOR_FORMULAS.goblin.abilities).toEqual(["dex"]);
  });
});

describe("prerequisite rules beside the rendered text (catalog prerequisites 02)", () => {
  // Literal upstream prerequisites from the pinned 5etools data (01b77a4f), names and sources as printed.
  const feat = (name: string, source: string, prerequisite?: unknown) => ({ name, source, entries: [`${name}.`], ...(prerequisite ? { prerequisite } : {}) });
  const optional = (name: string, source: string, featureType: string[], prerequisite?: unknown) =>
    ({ name, source, featureType, entries: [`${name}.`], ...(prerequisite ? { prerequisite } : {}) });
  const pinned = {
    athlete: feat("Athlete", "XPHB", [{ level: 4, ability: [{ str: 13 }] }, { level: 4, ability: [{ dex: 13 }] }]),
    warCaster: feat("War Caster", "XPHB", [{ level: 4, spellcasting2020: true }]),
    alert: feat("Alert", "XPHB"),
    dragonmark: feat("Aberrant Dragonmark", "ERLW", [{ other: "No other dragonmark" }]),
    xphbStep: optional("Ascendant Step", "XPHB", ["EI"], [{ level: { level: 5, class: { name: "Warlock", source: "XPHB", visibleStats: true } } }]),
    phbStep: optional("Ascendant Step", "PHB", ["EI"], [{ level: { level: 9, class: { name: "Warlock" } } }]),
    cloak: optional("Cloak of Flies", "XGE", ["EI"], [{ level: { level: 5, class: { name: "Warlock" } } }]),
    thirsting: optional("Thirsting Blade", "XPHB", ["EI"],
      [{ level: { level: 5, class: { name: "Warlock", source: "XPHB", visibleStats: true } }, optionalfeature: ["pact of the blade|xphb"] }]),
    blade: optional("Pact of the Blade", "XPHB", ["EI"]),
    hill: optional("Hill Rune", "TCE", ["RN"], [{ level: { level: 7, class: { name: "Fighter" }, subclass: { name: "Rune Knight", source: "TCE" } } }]),
    clench: optional("Clench of the North Wind", "PHB", ["ED"], [{ level: { level: 6, class: { name: "Monk" }, subclass: { name: "Four Elements" } } }]),
    boots: optional("Boots of the Winding Path", "TCE", ["AI:TCE"],
      [{ level: { level: 6, class: { name: "Artificer", source: "TCE" } }, item: ["A pair of boots (requires attunement)"] }]),
  };
  const plan = (extra: { feats?: unknown[]; optionalFeatures?: unknown[] } = {}) => buildPcCatalogImportPlan({
    ...pcCatalogFixtureInputs(),
    feats: { feat: [pinned.athlete, pinned.warCaster, pinned.alert, pinned.dragonmark, ...extra.feats ?? []] },
    optionalFeatures: { optionalfeature: [
      pinned.xphbStep, pinned.phbStep, pinned.cloak, pinned.thirsting, pinned.blade, pinned.hill, pinned.clench, pinned.boots,
      ...extra.optionalFeatures ?? [],
    ] },
  }, createSourceFilter({ exclude: [], includeReprinted: true }));
  const option = (rows: PcCatalogImportRow[], name: string, source: string) => {
    const row = rows.find(entry => entry.name === name && entry.source === source);
    if (!row) throw new Error(`Missing option ${name} (${source})`);
    return row;
  };
  const positionOf = (row: PcCatalogImportRow, key: string) => {
    const position = row.references.findIndex(reference => reference.target.key === key);
    expect(position).toBeGreaterThanOrEqual(0);
    return position;
  };

  const warlockId = "w" as PcClassId;
  const fighterId = "f" as PcClassId;
  const warlock = (level: number, source = "XPHB"): PcPrerequisiteClass => ({ id: warlockId, level, identity: { name: "Warlock", source } });
  const fighter = (level: number, subclass?: PcPrerequisiteClass["subclass"]): PcPrerequisiteClass =>
    ({ id: fighterId, level, identity: { name: "Fighter", source: "XPHB" }, ...(subclass === undefined ? {} : { subclass }) });
  const decide = (row: PcCatalogImportRow, classes: PcPrerequisiteClass[], visible = row.references.map((_, index) => index)) =>
    evaluatePcPrerequisites(decodePcPrerequisites(plain(row.content).prerequisiteRules, new Set(visible)), pcPrerequisiteContext(classes)!);
  /** As the content JSON column stores it. */
  const plain = (content: PcCatalogImportRow["content"]) => JSON.parse(JSON.stringify(content)) as Record<string, unknown>;

  test("Athlete keeps both literal alternatives, each a conjunction of its level and its intact ability group", () => {
    const athlete = option(plan().rows, "Athlete", "XPHB");
    expect(athlete.content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "level", minimum: 4 }, { kind: "guidance", field: "ability", value: [{ str: 13 }] }] },
      { requires: [], clauses: [{ kind: "level", minimum: 4 }, { kind: "guidance", field: "ability", value: [{ dex: 13 }] }] },
    ]);
    expect(athlete.content.prerequisites?.map(({ text }) => text)).toEqual(["Character level 4+ and Strength 13+", "Character level 4+ and Dexterity 13+"]);
    expect(athlete.level).toBe(4);
    expect(decide(athlete, [warlock(3)])).toBe("unmet");
    expect(decide(athlete, [warlock(4)])).toBe("unknown");
  });

  test("XPHB Ascendant Step names its printing and is guarded by it; PHB Ascendant Step and Cloak of Flies name none", () => {
    const { rows } = plan();
    const xphb = option(rows, "Ascendant Step", "XPHB");
    const classPosition = positionOf(xphb, "class:warlock|xphb");
    expect(xphb.content.prerequisiteRules).toEqual([
      { requires: [classPosition], clauses: [{ kind: "level", minimum: 5, class: { name: "Warlock", source: "XPHB" } }] },
    ]);
    expect(option(rows, "Ascendant Step", "PHB").content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "level", minimum: 9, class: { name: "Warlock" } }] },
    ]);
    // Wildcard printing: no source, so either Warlock printing qualifies.
    const cloak = option(rows, "Cloak of Flies", "XGE");
    expect(cloak.content.prerequisiteRules).toEqual([{ requires: [], clauses: [{ kind: "level", minimum: 5, class: { name: "Warlock" } }] }]);

    expect(decide(xphb, [warlock(4)])).toBe("unmet");
    expect(decide(xphb, [warlock(5)])).toBe("met");
    expect(decide(xphb, [warlock(5, "PHB")])).toBe("unmet");
    expect(decide(option(rows, "Ascendant Step", "PHB"), [warlock(5)])).toBe("unmet");
    expect(decide(cloak, [warlock(5, "PHB")])).toBe("met");
    expect(decide(cloak, [warlock(5)])).toBe("met");
    expect(decide(cloak, [fighter(5)])).toBe("unmet");
  });

  test("a hidden guard makes its alternative opaque", () => {
    const xphb = option(plan().rows, "Ascendant Step", "XPHB");
    const hidden = positionOf(xphb, "class:warlock|xphb");
    const visible = xphb.references.map((_, index) => index).filter(index => index !== hidden);
    expect(decide(xphb, [warlock(4)], visible)).toBe("unknown");
    expect(decide(xphb, [warlock(4)])).toBe("unmet");
  });

  test("subclass minimums keep the subclass as printed, short names included", () => {
    const { rows } = plan();
    const hill = option(rows, "Hill Rune", "TCE");
    expect(hill.content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "level", minimum: 7, class: { name: "Fighter" }, subclass: { name: "Rune Knight", source: "TCE" } }] },
    ]);
    const runeKnight = { name: "Rune Knight", source: "TCE" };
    expect(decide(hill, [fighter(7, runeKnight)])).toBe("met");
    expect(decide(hill, [fighter(6, runeKnight)])).toBe("unmet");
    expect(decide(hill, [fighter(7, { name: "Champion", source: "XPHB" })])).toBe("unmet");
    expect(option(rows, "Clench of the North Wind", "PHB").content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "level", minimum: 6, class: { name: "Monk" }, subclass: { name: "Four Elements" } }] },
    ]);
  });

  test("items, prior options, spellcasting and prose stay guidance with their upstream value; unknown fields are unsupported", () => {
    const { rows, unsupported } = plan({ feats: [feat("Odd", "XPHB", [{ level: 2 }, { weird: true }, "loose", { level: { level: 3, subclass: { name: "Champion" } } }, {}])] });
    const boots = option(rows, "Boots of the Winding Path", "TCE");
    expect(boots.content.prerequisiteRules).toEqual([{
      requires: [positionOf(boots, "class:artificer|tce")],
      clauses: [
        { kind: "level", minimum: 6, class: { name: "Artificer", source: "TCE" } },
        { kind: "guidance", field: "item", value: ["A pair of boots (requires attunement)"] },
      ],
    }]);
    const thirsting = option(rows, "Thirsting Blade", "XPHB");
    expect(thirsting.content.prerequisiteRules).toEqual([{
      requires: [positionOf(thirsting, "class:warlock|xphb"), positionOf(thirsting, "optionalFeature:pact of the blade|xphb")],
      clauses: [
        { kind: "level", minimum: 5, class: { name: "Warlock", source: "XPHB" } },
        { kind: "guidance", field: "optionalfeature", value: ["pact of the blade|xphb"] },
      ],
    }]);
    // At Warlock 5 the pact is still undecided: never "met".
    expect(decide(thirsting, [warlock(5)])).toBe("unknown");
    expect(option(rows, "War Caster", "XPHB").content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "level", minimum: 4 }, { kind: "guidance", field: "spellcasting2020", value: true }] },
    ]);
    expect(option(rows, "Aberrant Dragonmark", "ERLW").content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "guidance", field: "other", value: "No other dragonmark" }] },
    ]);
    const odd = option(rows, "Odd", "XPHB");
    expect(odd.content.prerequisiteRules).toEqual([
      { requires: [], clauses: [{ kind: "level", minimum: 2 }] },
      { requires: [], clauses: [{ kind: "unsupported" }] },
      { requires: [], clauses: [{ kind: "unsupported" }] },
      { requires: [], clauses: [{ kind: "unsupported" }] },
      { requires: [], clauses: [{ kind: "unsupported" }] },
    ]);
    // Text rendering is unchanged: the unknown field still shows its name and is reported.
    expect(odd.content.prerequisites?.map(({ text }) => text)).toEqual(["Character level 2+", "Weird", "Champion level 3+"]);
    expect(unsupported).toContainEqual({ label: odd.key, message: 'Unsupported prerequisite "weird".' });
    expect(decide(odd, [warlock(1)])).toBe("unknown");
  });

  test("the line names every printed condition in words; the rules stay guidance", () => {
    const spellcasting = (key: string) => [{ [key]: true }];
    const background = (name: string, source: string) => ({ background: [{ name, displayEntry: `{@background ${name}|${source}}` }] });
    const cases: Array<[string, unknown[], string[]]> = [
      ["Plain Race", [{ race: [{ name: "halfling" }] }], ["Halfling"]],
      ["Subrace", [{ race: [{ name: "elf", subrace: "drow" }] }], ["Drow elf"]],
      ["Either Race", [{ race: [{ name: "elf" }, { name: "half-elf" }] }], ["Elf or Half-Elf"]],
      ["Described Race", [{ race: [{ name: "dwarf" }, { name: "small race", displayEntry: "a Small race" }] }], ["Dwarf or a Small race"]],
      ["Campaign Race", [{ campaign: ["World of Warcraft"], race: [{ name: "human" }] }], ["World of Warcraft and Human"]],
      ["Strike", [{ proficiency: [{ weaponGroup: "martial" }] }, background("Giant Foundling", "BGG")],
        ["martial weapon proficiency", "Giant Foundling background"]],
      ["Rune", [{ spellcastingFeature: true }], ["Spellcasting feature"]],
      ["Old Caster", spellcasting("spellcasting"), ["Ability to cast at least one spell"]],
      ["New Caster", spellcasting("spellcasting2020"), ["Spellcasting or Pact Magic"]],
      ["Mark", [{ campaign: ["Eberron"], exclusiveFeatCategory: ["D"] }], ["Eberron and no other Dragonmark feat"]],
      ["Potent", [{ level: 4, featCategory: ["D"] }], ["Character level 4+ and requires a Dragonmark feat"]],
      ["Black Robes", [{ feat: ["initiate of high sorcery|dsotdq|initiate of high sorcery (nuitari)"] }], ["Initiate of High Sorcery (Nuitari)"]],
      ["Envoy", [{ feat: ["scion of the outer planes|sato|scion of the outer planes (the outlands)"] }], ["Scion of the Outer Planes (The Outlands)"]],
    ];
    const { rows } = plan({ feats: cases.map(([name, prerequisite]) => feat(name, "XPHB", prerequisite)) });

    for (const [name, printed, lines] of cases) {
      const { content } = option(rows, name, "XPHB");
      expect([name, content.prerequisites?.map(({ text }) => text)]).toEqual([name, lines]);
      // Every printed field is still a clause with its own value; nothing is newly judged.
      const guidance = content.prerequisiteRules?.map(({ clauses }) => clauses.flatMap(clause => clause.kind === "guidance" ? [[clause.field, clause.value]] : []));
      expect([name, guidance]).toEqual([name, printed.map(branch => Object.entries(branch as Record<string, unknown>).filter(([field]) => field !== "level"))]);
    }
    // A named background guards its own alternative, so a hidden one is never named. A race names no printing.
    const strike = option(rows, "Strike", "XPHB");
    const position = positionOf(strike, "background:giant foundling|bgg");
    expect(strike.content.prerequisites?.map(({ requires }) => requires)).toEqual([undefined, [position]]);
    expect(strike.content.prerequisiteRules?.map(({ requires }) => requires)).toEqual([[], [position]]);
    expect(option(rows, "Plain Race", "XPHB").references).toEqual([]);
  });

  test("only a feat UID's third part is its printed name; a class feature UID holds the class source there", () => {
    const { rows } = plan({ feats: [feat("Smith", "XPHB", [{ classFeature: ["rage|barbarian|xphb|1"] }])] });
    expect(option(rows, "Smith", "XPHB").content.prerequisites?.map(({ text }) => text)).toEqual(["Rage"]);
  });

  test("a pick without prerequisites states none; other kinds carry no rules", () => {
    const { rows } = plan();
    expect(option(rows, "Alert", "XPHB").content.prerequisiteRules).toEqual([]);
    expect(plain(option(rows, "Pact of the Blade", "XPHB").content).prerequisiteRules).toEqual([]);
    expect(decide(option(rows, "Alert", "XPHB"), [])).toBe("met");
    expect(byName(rows, "Fighter", "class").content.prerequisiteRules).toBeUndefined();
    expect(byName(rows, "Elf", "species").content.prerequisiteRules).toBeUndefined();
  });
});

describe("weapon mastery and school book awards through the converter (catalog-effects-gaps 09)", () => {
  const RANGED = new Set(["Longbow", "Shortbow", "Musket"]);
  const weapon = (name: string, weaponCategory = "martial") =>
    ({ name, source: "XPHB", type: RANGED.has(name) ? "R|XPHB" : "M|XPHB", weaponCategory, mastery: ["Topple|XPHB"] });
  const itemsBase = { baseitem: [
    ...["Longsword", "Javelin", "Greatsword", "Longbow", "Maul", "Handaxe", "Greataxe", "Battleaxe", "Shortbow", "Dagger", "Glaive", "Musket"].map(name => weapon(name)),
    weapon("Quarterstaff", "simple"), weapon("Staff", "simple"),
    { ...weapon("Flame Tongue Longsword"), rarity: "rare" },
  ] };
  const FIGHTER = { 1: 3, 4: 4, 10: 5, 16: 6 };
  const BARBARIAN = { 1: 2, 4: 3, 10: 4 };
  const ONCE = { 1: 2 };
  const ORIGINALS: Record<string, Record<number, number> | undefined> = {
    Barbarian: BARBARIAN, Fighter: FIGHTER, Paladin: ONCE, Ranger: ONCE, Rogue: ONCE, Monk: undefined, Wizard: undefined,
  };
  const COPIES = [["Shaman", "Barbarian"], ["Warrior", "Fighter"], ["Death Knight", "Paladin"], ["Paladin", "Paladin"],
    ["Demon Hunter", "Ranger"], ["Hunter", "Ranger"], ["Rogue", "Rogue"], ["Mage", "Wizard"]] as const;

  type School = { name: string; source: "XPHB" | "AU"; code: string; title: string };
  const DIVINER: School = { name: "Diviner", source: "XPHB", code: "D", title: "Divination Savant" };
  const EVOKER: School = { name: "Evoker", source: "XPHB", code: "V", title: "Evocation Savant" };
  const ILLUSIONIST: School = { name: "Illusionist", source: "XPHB", code: "I", title: "Illusion Savant" };
  const uid = ({ name, source }: School, label: string) => `${label}|Wizard|XPHB|${name}|${source}|3${source === "AU" ? "|AU" : ""}`;
  const pick = (code: string, ranks: number) => ({ choose: `level=0;${Array.from({ length: ranks }, (_, i) => i + 1).join(";")}|class=Wizard|school=${code}` });
  const known = (code: string) => ({
    3: [pick(code, 2), pick(code, 2)],
    ...Object.fromEntries([5, 7, 9, 11, 13, 15, 17].map(level => [level, [pick(code, (level + 1) / 2)]])),
  });
  const subclass = (school: School, extra: Record<string, unknown> = {}) => ({
    name: school.name, shortName: school.name, source: school.source, className: "Wizard", classSource: "XPHB", edition: "one",
    subclassFeatures: [uid(school, school.name)], additionalSpells: [{ known: known(school.code) }], ...extra,
  });
  const features = (school: School, savant = `Choose two {@filter Wizard spells|spells|level=0;1;2|class=Wizard|school=${school.code}} and add them to your spellbook for free.`) => {
    const base = { className: "Wizard", classSource: "XPHB", subclassShortName: school.name, subclassSource: school.source, source: school.source, level: 3 };
    return [
      { ...base, name: school.name, entries: ["A school of magic.", { type: "refSubclassFeature", subclassFeature: uid(school, school.title) }] },
      { ...base, name: school.title, entries: [savant, "Whenever you gain access to a new level of spell slots, add one spell of that school."] },
    ];
  };

  type Patch = { diviner?: string; mageEvoker?: Record<string, unknown>; illusionist?: Record<string, unknown>; itemsBase?: unknown };
  const inputs = (patch: Patch = {}) => {
    const cls = (name: string, totals: Record<number, number> | undefined) => ({
      name, source: "XPHB", edition: "one", hd: { number: 1, faces: 8 }, classFeatures: [], ...totals && { itemMasteriesProgression: totals },
    });
    return {
      classFiles: [{ file: "class/xphb.json", data: {
        class: Object.entries(ORIGINALS).map(([name, totals]) => cls(name, totals)),
        subclass: [
          subclass(DIVINER),
          subclass(EVOKER),
          subclass(ILLUSIONIST, patch.illusionist ?? { additionalSpells: [{ known: { ...known("I"), 3: ["minor illusion|xphb#c", ...known("I")[3]] } }] }),
        ],
        subclassFeature: [...features(DIVINER, patch.diviner), ...features(EVOKER), ...features(ILLUSIONIST)],
      } }, { file: "class/wow.json", data: {
        class: COPIES.map(([name, original]) => ({ name, source: "WoW", _copy: { name: original, source: "XPHB" } })),
        subclass: [{ name: "Evoker", shortName: "Evoker", source: "WoW", className: "Mage", classSource: "WoW",
          _copy: { name: "Evoker", source: "XPHB", shortName: "Evoker", className: "Wizard", classSource: "XPHB" }, ...patch.mageEvoker }],
      } }],
      races: { race: [] }, backgrounds: { background: [] },
      feats: { feat: [
        { name: "Weapon Master", source: "XPHB", category: "G", ability: [{ choose: { from: ["str", "dex"] } }], entries: ["You gain the Mastery property of one kind of weapon."] },
        { name: "Weapon Master", source: "PHB", weaponProficiencies: [{ choose: { fromFilter: "type=martial weapon", count: 4 } }], entries: ["You gain proficiency with four weapons."] },
        { name: "Tough", source: "XPHB", category: "G", entries: ["Hit points."] },
      ] },
      optionalFeatures: { optionalfeature: [] },
      itemsBase: "itemsBase" in patch ? patch.itemsBase : itemsBase,
    };
  };
  const ALL = createSourceFilter({ exclude: [], includeReprinted: true });
  const planOf = (patch?: Patch, filter = ALL) => buildPcCatalogImportPlan(inputs(patch), filter);
  const row = (rows: PcCatalogImportRow[], key: string) => {
    const found = rows.find(candidate => candidate.key === key);
    if (!found) throw new Error(`Missing option ${key}`);
    return found;
  };
  const masteries = (found: PcCatalogImportRow) => found.content.choices.flatMap(choice =>
    choice.kind === "proficiency" && choice.mastery ? [[choice.key, choice.level, choice.count]] : []);
  const valid = (found: PcCatalogImportRow) => {
    const { kind, name, level, content: { metadata, choices } } = found;
    return validatePcCatalogOption({ kind, name, description: "Rules.", level, metadata, choices } as never);
  };
  const DIVINER_KEY = "subclass:diviner|wizard|xphb|xphb";
  const EVOKER_KEY = "subclass:evoker|wizard|xphb|xphb";
  const MAGE_EVOKER_KEY = "subclass:evoker|mage|wow|wow";
  const savantKey = (school: School) => "subclassFeature:" + `${school.title}|Wizard|XPHB|${school.name}|${school.source}|3|${school.source}`.toLowerCase();
  const savantPicks = (found: PcCatalogImportRow) => found.content.choices.flatMap(choice =>
    choice.kind === "spell" && choice.destination === "book" ? [[choice.key, choice.level, choice.count, choice.filter.levels?.at(-1)]] : []);
  const GROUPED = [["savant-3", 3, 2, 2], ...[5, 7, 9, 11, 13, 15, 17].map(level => [`savant-${level}`, level, 1, (level + 1) / 2])];

  test("all twelve owners ask for their printed totals as increments, the Barbarian and Shaman among melee kinds; Monk, Wizard and Mage ask nothing", () => {
    const { rows, invalid, unsupported } = planOf();
    expect(invalid).toEqual([]);
    const expected = (totals: Record<number, number> | undefined) => totals === FIGHTER ? [[1, 3], [4, 1], [10, 1], [16, 1]]
      : totals === BARBARIAN ? [[1, 2], [4, 1], [10, 1]] : totals === ONCE ? [[1, 2]] : [];
    const owners: [string, Record<number, number> | undefined][] = [
      ...Object.entries(ORIGINALS).map(([name, totals]): [string, Record<number, number> | undefined] => [`class:${name.toLowerCase()}|xphb`, totals]),
      ...COPIES.map(([name, original]): [string, Record<number, number> | undefined] => [`class:${name.toLowerCase()}|wow`, ORIGINALS[original]]),
    ];
    expect(owners.filter(([, totals]) => totals)).toHaveLength(12);
    const vocabulary = row(rows, "class:fighter|xphb").content.choices.find(choice => choice.kind === "proficiency" && choice.mastery);
    expect(vocabulary && "values" in vocabulary && vocabulary.values.map(value => value.value)).toEqual([
      "weapon:battleaxe", "weapon:dagger", "weapon:glaive", "weapon:greataxe", "weapon:greatsword", "weapon:handaxe", "weapon:javelin",
      "weapon:longbow", "weapon:longsword", "weapon:maul", "weapon:musket", "weapon:quarterstaff", "weapon:shortbow",
    ]);
    for (const [key, totals] of owners) {
      const found = row(rows, key);
      expect([key, masteries(found).map(([, level, count]) => [level, count])]).toEqual([key, expected(totals)]);
      const awards = found.content.choices.filter(choice => choice.kind === "proficiency" && choice.mastery);
      const every = vocabulary && "values" in vocabulary ? vocabulary.values : [];
      const values = totals === BARBARIAN ? every.filter(value => !["weapon:longbow", "weapon:shortbow", "weapon:musket"].includes(value.value)) : every;
      expect(awards).toEqual(awards.map(() => expect.objectContaining({ label: "Weapon Mastery", values })));
      // No weapon proficiency is granted by a mastery award.
      expect(found.content.metadata.proficiencies ?? []).toEqual([]);
      expect([key, valid(found)]).toEqual([key, expect.objectContaining({ ok: true })]);
    }
    expect(masteries(row(rows, "class:warrior|wow"))).toEqual(masteries(row(rows, "class:fighter|xphb")));
    expect(unsupported.filter(issue => /mastery/i.test(issue.message))).toEqual([]);
  });

  test("only the XPHB Weapon Master feat adds one kind beside its ability increase; the PHB feat and other feats add none", () => {
    const { rows } = planOf();
    const feat = row(rows, "feat:weapon master|xphb");
    expect(feat.content.choices.map(choice => [choice.kind, choice.key])).toEqual([["ability", "ability-1"], ["proficiency", "weapon-mastery"]]);
    expect(masteries(feat)).toEqual([["weapon-mastery", undefined, 1]]);
    expect(valid(feat)).toMatchObject({ ok: true });
    expect(masteries(row(rows, "feat:weapon master|phb"))).toEqual([]);
    expect(masteries(row(rows, "feat:tough|xphb"))).toEqual([]);
    const all = rows.filter(found => masteries(found).length).map(found => found.key).sort();
    expect(all).toHaveLength(13);
    expect(all.filter(key => !key.startsWith("class:"))).toEqual(["feat:weapon master|xphb"]);
  });

  test("without a vocabulary, owners and the feat get no choice and a diagnostic", () => {
    const { rows, unsupported } = planOf({ itemsBase: undefined });
    expect(rows.filter(found => masteries(found).length)).toEqual([]);
    for (const key of ["class:fighter|xphb", "class:warrior|wow", "feat:weapon master|xphb"]) {
      expect(unsupported).toContainEqual({ label: key, message: "Missing or insufficient weapon mastery vocabulary." });
    }
    expect(row(rows, "feat:weapon master|xphb").content.choices.map(choice => choice.key)).toEqual(["ability-1"]);
  });

  test("Jonas: the Diviner's Savant becomes one grouped book choice per award, and the inferred prompt and its warning go", () => {
    const { rows, unsupported } = planOf();
    const diviner = row(rows, DIVINER_KEY);
    expect(savantPicks(diviner)).toEqual(GROUPED);
    expect(diviner.content.choices.find(choice => choice.key === "savant-3")).toMatchObject({
      label: "Divination Savant", filter: { classes: ["Wizard"], schools: ["divination"], levels: [1, 2] },
    });
    expect(diviner.content.choices.filter(choice => choice.kind === "spell" && choice.destination !== "book")).toEqual([]);
    const savant = row(rows, savantKey(DIVINER));
    expect(savant.content.choices).toEqual([]);
    expect(savant.content.sections.map(section => section.text)).toEqual([
      "Choose two Wizard spells and add them to your spellbook for free.",
      "Whenever you gain access to a new level of spell slots, add one spell of that school.",
    ]);
    for (const key of [DIVINER_KEY, savantKey(DIVINER)]) expect(unsupported.filter(issue => issue.label === key)).toEqual([]);
    for (const key of [DIVINER_KEY, savantKey(DIVINER), EVOKER_KEY, MAGE_EVOKER_KEY]) {
      expect([key, valid(row(rows, key))]).toEqual([key, expect.objectContaining({ ok: true })]);
    }
  });

  test("the Illusionist keeps Minor Illusion as a named grant beside its substitute, outside the book picks", () => {
    const { rows } = planOf();
    const illusionist = row(rows, "subclass:illusionist|wizard|xphb|xphb");
    expect(savantPicks(illusionist)).toEqual(GROUPED);
    expect(illusionist.content.metadata.spellSuggestions).toEqual([expect.objectContaining({ name: "minor illusion", source: "xphb", level: 3, mode: "known" })]);
    expect(illusionist.content.choices.filter(choice => choice.kind !== "spell" || choice.destination !== "book")).toEqual([expect.objectContaining({
      kind: "spell", key: "spells-other-cantrip-known", branch: { groupId: "granted-cantrip", alternativeId: "spells-other-cantrip" },
    })]);
  });

  test("the imported Mage's Evoker pairs beside the Wizard's, sharing one suppressed Savant row", () => {
    const { rows, unsupported } = planOf();
    expect(savantPicks(row(rows, EVOKER_KEY))).toEqual(GROUPED);
    expect(savantPicks(row(rows, MAGE_EVOKER_KEY))).toEqual(GROUPED);
    expect(row(rows, MAGE_EVOKER_KEY).references.filter(ref => ref.relation === "progression").map(ref => ref.target.key))
      .toEqual(row(rows, EVOKER_KEY).references.filter(ref => ref.relation === "progression").map(ref => ref.target.key));
    expect(row(rows, savantKey(EVOKER)).content.choices).toEqual([]);
    expect(unsupported.filter(issue => issue.label === savantKey(EVOKER))).toEqual([]);
  });

  test("narrow selections and a changed copy: the shared Savant row keeps its prompt unless every owner that reaches it paired", () => {
    const ordinary = (found: PcCatalogImportRow) => found.content.choices.map(choice => [choice.kind, choice.key]);
    // WoW alone: the Evoker's original is not in the plan, so the copy stays ordinary.
    const wow = planOf(undefined, createSourceFilter({ only: ["WoW"] }));
    expect(savantPicks(row(wow.rows, MAGE_EVOKER_KEY))).toEqual([]);
    expect(ordinary(row(wow.rows, MAGE_EVOKER_KEY)).length).toBeGreaterThan(0);
    // XPHB alone: the originals pair as in the full import.
    const xphb = planOf(undefined, createSourceFilter({ only: ["XPHB"] }));
    expect(savantPicks(row(xphb.rows, EVOKER_KEY))).toEqual(GROUPED);
    expect(row(xphb.rows, savantKey(EVOKER)).content.choices).toEqual([]);
    // Both, with a copy that changes its spells: neither Evoker pairs and the shared row keeps its prompt and warning.
    const changed = planOf({ mageEvoker: { additionalSpells: [{ known: known("V"), prepared: { 5: ["fireball|xphb"] } }] } });
    for (const key of [EVOKER_KEY, MAGE_EVOKER_KEY]) expect([key, savantPicks(row(changed.rows, key))]).toEqual([key, []]);
    expect(row(changed.rows, savantKey(EVOKER)).content.choices).toEqual([expect.objectContaining({ kind: "manual", key: "spell-rule-1-1" })]);
    expect(changed.unsupported).toContainEqual({ label: savantKey(EVOKER), message: "Unsupported spell filter in rules text." });
    // Other schools are unaffected.
    expect(savantPicks(row(changed.rows, DIVINER_KEY))).toEqual(GROUPED);
  });

  test("a missing pair leaves both sides to ordinary conversion", () => {
    const { rows, unsupported } = planOf({ diviner: "Choose two {@filter Wizard spells|spells|level=0;1;2|class=Wizard|school=I}." });
    expect(savantPicks(row(rows, DIVINER_KEY))).toEqual([]);
    expect(row(rows, savantKey(DIVINER)).content.choices).toEqual([expect.objectContaining({ kind: "manual", key: "spell-rule-1-1" })]);
    expect(unsupported).toContainEqual({ label: savantKey(DIVINER), message: "Unsupported spell filter in rules text." });
    expect(unsupported).toContainEqual({ label: DIVINER_KEY, message: "Unsupported spell grant or filter." });
    expect(savantPicks(row(rows, EVOKER_KEY))).toEqual(GROUPED);
  });

  test("successive plans are identical and leave the inputs unchanged", () => {
    const source = inputs();
    const before = structuredClone(source);
    const first = buildPcCatalogImportPlan(source, ALL);
    const second = buildPcCatalogImportPlan(source, ALL);
    expect(second).toEqual(first);
    expect(source).toEqual(before);
  });
});

describe("printed class counter recovery", () => {
  const long = { on: "long", kind: "all" };
  const one = { on: "short", kind: "fixed", amount: 1 };
  const all = { on: "short", kind: "all" };
  const empty = { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 20 };
  const points = Array.from({ length: 20 }, (_, i) => i ? i + 1 : 0);
  const cases = [
    ["Barbarian", "XPHB", ["Shaman"], "Rages", [2,2,3,3,3,4,4,4,4,4,4,5,5,5,5,5,6,6,6,6], [["Rage", 1], ["Persistent Rage", 15]],
      [one, long, { on: "initiative", kind: "optional", allowance: "persistent-rage", fromLevel: 15 }]],
    ["Cleric", "XPHB", ["Priest"], "Channel Divinity", [0,2,2,2,2,3,3,3,3,3,3,3,3,3,3,3,3,4,4,4], [["Channel Divinity", 2]], [one, long]],
    ["Paladin", "XPHB", ["Paladin", "Death Knight"], "Channel Divinity", [0,0,2,2,2,2,2,2,2,2,3,3,3,3,3,3,3,3,3,3], [["Channel Divinity", 3]], [one, long]],
    ["Fighter", "XPHB", ["Warrior"], "Second Wind", [2,2,2,3,3,3,3,3,3,4,4,4,4,4,4,4,4,4,4,4], [["Second Wind", 1]], [one, long]],
    ["Druid", "XPHB", ["Druid"], "Wild Shape", [0,2,2,2,2,3,3,3,3,3,3,3,3,3,3,3,4,4,4,4],
      [["Wild Shape", 2], ["Archdruid", 20]], [one, long, empty]],
    ["Monk", "XPHB", ["Monk"], "Focus Points", points, [["Monk's Focus", 2], ["Uncanny Metabolism", 2], ["Perfect Focus", 15]],
      [all, long, { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 },
        { on: "initiative", kind: "optional", allowance: "uncanny-metabolism", fromLevel: 2, healsLevelPlusDie: true }]],
    ["Monk", "PHB", [], "Ki Points", points, [["Ki", 2], ["Perfect Self", 20]], [all, long, { ...empty, amount: 4 }]],
    ["Sorcerer", "PHB", [], "Sorcery Points", points, [["Font of Magic", 2], ["Sorcerous Restoration", 20]],
      [{ ...one, amount: 4, fromLevel: 20 }, long]],
    ["Sorcerer", "XPHB", ["Evoker"], "Sorcery Points", points, [["Font of Magic", 2], ["Sorcerous Restoration", 5]],
      [long, { on: "short", kind: "optional", allowance: "sorcerous-restoration", fromLevel: 5, levelFactor: 0.5 }]],
  ] as const;

  const convert = ([name, source, copies, label, counts, features]: typeof cases[number], patch = {}) => {
    const owner = {
      name, source, hd: { number: 1, faces: 8 }, ...(source === "XPHB" ? { edition: "one" } : {}),
      classTableGroups: [
        { colLabels: [label, "Other Uses"], rows: counts.map(count => [count, 1]) },
        ...(label === "Focus Points" ? [{ colLabels: ["Martial Arts"], rows: counts.map((_, i) =>
          [{ type: "dice", toRoll: [{ number: 1, faces: i < 4 ? 6 : 8 }] }]) }] : []),
      ],
      classFeatures: features.map(([feature, level]) => `${feature}|${name}|${source === "PHB" ? "" : source}|${level}`),
    };
    return buildPcCatalogImportPlan({
      classFiles: [{ file: "class/classes.json", data: {
        class: [owner, ...copies.map(copy => ({ name: copy, source: "WoW", _copy: { name, source }, ...patch })),
          { name: "Other", source: "HB", _copy: { name, source } }],
        classFeature: features.map(([feature, level]) => ({
          name: feature, level, className: name, classSource: source, source, entries: ["Rules."],
        })),
      } }],
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
  };

  for (const row of cases) {
    const [name, source, copies, label, , , recovery] = row;
    test(`${name} ${source} and its reviewed copies recover ${label} independently of other columns`, () => {
      const plan = convert(row);
      expect(plan.invalid).toEqual([]);
      expect(plan.unsupported.filter(entry => entry.message.includes("long-rest recovery"))).toEqual([]);
      for (const key of [`class:${name}|${source}`, ...copies.map(copy => `class:${copy}|WoW`), "class:Other|HB"]) {
        const resources = plan.rows.find(entry => entry.key === key.toLowerCase())?.content.metadata.resources;
        expect(resources).toMatchObject([{ label, recovery: key === "class:Other|HB" ? [long] : recovery }, { recovery: [long] }]);
      }
    });
  }

  test.each([
    { row: cases[0], label: "Persistent Rage", key: "persistent-rage" },
    { row: cases[5], label: "Uncanny Metabolism", key: "uncanny-metabolism" },
    { row: cases[8], label: "Sorcerous Restoration", key: "sorcerous-restoration" },
  ])("$label owns one long-rest use", ({ row, label, key }) => {
    const { metadata } = byName(convert(row).rows, label).content;
    expect(metadata.resources).toEqual([{ key, label, capacity: { kind: "fixed", amount: 1 }, recovery: [long] }]);
  });

  test("Uncanny Metabolism carries the Martial Arts die increase at Monk level five", () => {
    const { metadata } = byName(convert(cases[5]).rows, "Uncanny Metabolism").content;
    expect(metadata.featureDice?.slice(3, 5)).toEqual([{ count: 1, faces: 6 }, { count: 1, faces: 8 }]);
  });

  test("a copy without Uncanny Metabolism keeps short rests and Perfect Focus", () => {
    const plan = convert(cases[5], { classFeatures: ["Monk's Focus|Monk|XPHB|2", "Perfect Focus|Monk|XPHB|15"] });
    const monk = plan.rows.find(entry => entry.key === "class:monk|wow")!;
    expect(monk.content.metadata.resources?.[0].recovery).toEqual([all, long, { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 }]);
    expect(plan.unsupported).toContainEqual({ label: monk.key, message: expect.stringMatching(/uncanny metabolism.*focus-points/) });
  });

  test("refreshing Focus and taking Uncanny Metabolism preserves the spent pool and adds its allowance", () => {
    const { rows } = convert(cases[5]);
    const detail = (id: number, name: string, kind: PcCatalogKind): PcCatalogOptionDetail => ({
      id, name, kind, source: "XPHB", origin: "imported", revision: 2, sections: [], choices: [], references: [],
      metadata: byName(rows, name, kind).content.metadata,
    });
    const monk = detail(1, "Monk", "class");
    const metabolism = detail(2, "Uncanny Metabolism", "classFeature");
    const classId = "monk" as PcClassId;
    const entity = {
      templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
      abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 16, cha: 10 }, speeds: { walk: 30 },
      source: "homebrew", imported: false, locallyEdited: false,
    } as const;
    const focus = monk.metadata.resources![0];
    const pool: PcPoolDefinition = {
      id: "old-focus" as PcPoolDefinition["id"], label: focus.label, resourceKey: "focus-points", capacity: 0,
      source: { name: "Monk", catalogId: 1, catalogRevision: 1 }, scaling: { ...focus.capacity, classId },
      recovery: focus.recovery.filter(rule => rule.kind !== "optional"),
    };
    const owner: PcClass = { id: classId, level: 5, hitDie: 8, origin: { name: "Monk", catalogId: 1, catalogRevision: 1, choices: [] } };
    const old = { ...initialPcBuild(entity), classes: [owner], pools: [pool] };
    const play = { ...initialPcPlayState(), spent: { [pool.id]: 3 } };
    const refreshed = refreshPcOrigin(old, `class:${classId}`, monk)!;
    const context = { build: refreshed, entity, classId, characterLevel: 5 };
    const { lines } = resolveAcquirePlan(metabolism, context);
    const { build } = applyAcquireLines(metabolism, context, lines, {
      options: new Map([[2, metabolism]]), spells: new Map(), newId: prefix => `${prefix}-new`,
    });
    expect(build.pools).toMatchObject([
      { id: pool.id, recovery: cases[5][6] },
      { resourceKey: "uncanny-metabolism", scaling: { classId, amount: 1 } },
    ]);
    expect(reconcilePcPlayState(build, play).spent).toEqual(play.spent);
  });

  test("a copy that loses its upgrade or changes or drops its column keeps the default and a diagnostic", () => {
    for (const patch of [
      { classFeatures: ["Monk's Focus|Monk|XPHB|2"] },
      { classTableGroups: [{ colLabels: ["Focus Points"], rows: points.map(n => [n + 1]) }] },
      { classTableGroups: [] },
    ]) {
      const plan = convert(cases[5], patch);
      expect(plan.unsupported).toContainEqual({ label: "class:monk|wow", message: expect.stringMatching(/focus-points.*long-rest recovery/) });
      const monk = plan.rows.find(entry => entry.key === "class:monk|wow");
      expect(monk).toBeDefined();
      for (const pool of monk?.content.metadata.resources ?? []) expect(pool.recovery).toEqual([long]);
    }
  });
});

describe("features learned together and Custom Lineage's single feat", () => {
  const all = createSourceFilter({ exclude: [], includeReprinted: true });
  const lists: [string, string, number, string[]][] = [
    ["Blade Flourish", "Bard|PHB|Swords|XGE|3", 3, ["Defensive Flourish", "Slashing Flourish", "Mobile Flourish"]],
    ["Genie's Vessel", "Warlock|PHB|Genie|TCE|1", 5, ["Bottled Respite", "Genie's Wrath"]],
    ["Illidari Knowledge", "Demon Hunter|WoW|Demon Hunter|WoW|11", 2, ["Disrupt", "Warglaive Mastery"]],
    ["Path of the Kensei", "Monk|PHB|Kensei|XGE|3", 3, ["Agile Parry", "Kensei's Shot"]],
    ["Psionic Power", "Fighter|PHB|Psi Warrior|TCE|3", 6, ["Protective Field", "Psionic Strike", "Telekinetic Movement"]],
    ["Psionic Power", "Rogue|PHB|Soulknife|TCE|3", 6, ["Psi-Bolstered Knack", "Psychic Whispers"]],
    ["Soul Blades", "Rogue|PHB|Soulknife|TCE|9", 3, ["Homing Strikes", "Psychic Teleportation"]],
    ["Soul Fragments", "Demon Hunter|WoW|Demon Hunter|WoW|3", 4, ["Double Jump", "Soul Cleave"]],
    ["Telekinetic Adept", "Fighter|PHB|Psi Warrior|TCE|7", 3, ["Psi-Powered Leap", "Telekinetic Thrust"]],
    ["Tipsy Sway", "Monk|PHB|Drunken Master|XGE|6", 2, ["Leap to Your Feet", "Redirect Attack"]],
    ["Tipsy Sway", "Monk|XPHB|Mystic Brews|WoW|6", 2, ["Leap to Your Feet", "Redirect Attack"]],
  ];

  function convert([name, uid, path, children]: typeof lists[number], change = "") {
    const [className, classSource, subclassShortName, subclassSource, level] = uid.split("|");
    const printing = { className, classSource, subclassShortName, subclassSource, source: subclassSource, level: Number(level) };
    const refs = children.map(child => ({ type: "refSubclassFeature", subclassFeature: child + "|" + uid }));
    if (change === "reverse") refs.reverse();
    if (change === "short") refs.pop();
    const list = { type: "options", entries: refs, ...(change === "count" ? { count: 1 } : {}) };
    const entries = [
      ...Array.from({ length: change === "shift" ? path : path - 1 }, () => "Timing."),
      name === "Soul Fragments" ? { type: "entries", entries: ["When activated.", list] } : list,
      ...(change === "sibling" ? [{ ...list, name: "Drill" }] : []),
    ];
    const subclassFeature = [
      { ...printing, name, entries, source: change === "printing" ? "HB" : subclassSource },
      ...children.slice(change === "missing" ? 1 : 0).map(child => ({ ...printing, name: child, entries: ["Effect."] })),
    ];
    const plan = buildPcCatalogImportPlan({
      ...pcCatalogFixtureInputs(), classFiles: [{ file: "class/test.json", data: { subclassFeature } }],
    }, all);
    const row = byName(plan.rows, name);
    return { row, warnings: plan.unsupported.filter(issue => issue.label === row.key && issue.message.includes("entry options")) };
  }

  for (const example of lists) {
    const [name, uid, , children] = example;
    test(`${name} (${uid}) retains every ability in order without a reminder`, () => {
      const { row, warnings } = convert(example);
      expect(warnings).toEqual([]);
      // Genie's Vessel asks what the object is; an answer not on its table is typed.
      expect(row.content.choices.filter(choice => !choice.branch).map(choice => choice.key))
        .toEqual(name === "Path of the Kensei" ? ["way-of-the-brush"] : []);
      expect(row.references.filter(ref => ref.relation === "feature").map(ref => ref.target.key))
        .toEqual(children.map(child => "subclassFeature:" + [child, uid, row.source].join("|").toLowerCase()));
    });
  }

  test.each(["printing", "short", "reverse", "missing", "sibling", "shift"])("%s retains the unverified reminder", change => {
    const { row, warnings } = convert(lists[0], change);
    expect(row.content.choices).toEqual([expect.objectContaining({ kind: "manual", key: change === "sibling" || change === "shift" ? "options-4" : "options-3" })]);
    expect(warnings).toHaveLength(1);
  });

  test("an explicit count still asks for a saved pick", () => {
    expect(convert(lists[0], "count").row.content.choices).toEqual([expect.objectContaining({ kind: "catalog", count: 1 })]);
  });

  const dark = { name: "Custom Lineage; Darkvision", source: "TCE", skillProficiencies: null };
  const skill = { name: "Custom Lineage; Skill Proficiency", source: "TCE", darkvision: null };
  const custom = {
    name: "Custom Lineage", source: "TCE", feats: [{ any: 1 }], darkvision: 60, skillProficiencies: [{ any: 1 }],
    _versions: [dark, skill],
  };

  test("each TCE version owns just its variable trait, the species owns the feat and Human stays manual", () => {
    const { rows, unsupported } = buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), races: { race: [
      { ...custom, languageProficiencies: [{ common: true }], _versions: [{ ...dark, speed: 35 }, skill] },
      { name: "Human", source: "PHB", feats: [{ any: 1 }] },
    ] } }, all);
    const parent = byName(rows, "Custom Lineage");
    const [night, trained] = rows.filter(row => row.kind === "lineage");
    expect(parent.content.choices).toMatchObject([
      { key: "lineage", count: 1, positions: [0, 1] },
      { key: "custom-lineage-feat", kind: "feat", label: "Choose a feat", count: 1, filter: { families: [] } },
    ]);
    expect(parent.references.map(ref => ref.target.key)).toEqual([night.key, trained.key]);
    expect(parent.content.metadata.senses).toBeUndefined();
    expect(parent.content.metadata.proficiencies).toMatchObject([{ kind: "language", value: "common" }]);
    expect(night.content.metadata).toMatchObject({ senses: { darkvision: 60 }, speeds: { walk: 35 } });
    expect(night.content.choices).toEqual([]);
    expect(trained.content.metadata.senses).toBeUndefined();
    expect(trained.content.choices).toMatchObject([{ key: "skill-1", kind: "skill", count: 1 }]);
    expect(byName(rows, "Human").content.choices).toMatchObject([{ kind: "manual", key: "feats-1-any" }]);
    expect(unsupported.filter(issue => issue.message.includes("unsupported feat")).map(issue => issue.label)).toEqual(["species:human|phb"]);
  });

  test("the parent keeps a trait that no version clears", () => {
    for (const [versions, senses, asked] of [
      [[dark, { ...skill, darkvision: 90 }], { darkvision: 60 }, false],
      [[skill, { ...dark, skillProficiencies: [{ any: 2 }] }], undefined, true],
      [[{ name: dark.name, source: "TCE" }, { name: skill.name, source: "TCE" }], { darkvision: 60 }, true],
    ] as const) {
      const { rows } = buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), races: { race: [{ ...custom, _versions: versions }] } }, all);
      const parent = byName(rows, "Custom Lineage");
      expect(parent.content.metadata.senses).toEqual(senses);
      expect(parent.content.choices.some(choice => choice.key === "skill-1")).toBe(asked);
    }
  });

  test("a variant without a matching parent entitlement stays manual", () => {
    const { rows, unsupported } = buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), races: { race: [
      { name: "Custom Lineage", source: "TCE",
        _versions: [{ name: "Custom Lineage; Darkvision", source: "TCE", feats: [{ any: 1 }] }] },
    ] } }, all);
    const variant = rows.find(row => row.kind === "lineage")!;
    expect(variant.content.choices).toMatchObject([{ kind: "manual", key: "feats-1-any" }]);
    expect(unsupported.some(issue => issue.label === variant.key && issue.message.includes("unsupported feat"))).toBe(true);
  });

  test("extra grants keep the manual fallback and the fixed reference", () => {
    const { rows, unsupported } = buildPcCatalogImportPlan({ ...pcCatalogFixtureInputs(), races: { race: [
      { name: "Custom Lineage", source: "TCE", feats: [{ any: 1, "lucky|phb": true }] },
    ] } }, all);
    const row = byName(rows, "Custom Lineage");
    expect(row.content.choices).toMatchObject([{ kind: "manual", key: "feats-1-any" }]);
    expect(row.references).toMatchObject([{ relation: "grant", target: { key: "feat:lucky|phb" } }]);
    expect(unsupported.some(issue => issue.label === row.key && issue.message.includes("unsupported feat"))).toBe(true);
  });
});

describe("level two Fighting Style alternatives", () => {
  const classes = [
    ["Paladin", "XPHB", "FS:P", "Blessed Warrior"],
    ["Ranger", "XPHB", "FS:R", "Druidic Warrior"],
    ["Demon Hunter", "WoW", "FS:R", "Druidic Warrior", "Void Warrior"],
  ] as const;
  const feat = (name: string) => ({ type: "refFeat", feat: name + (name === "Void Warrior" ? "|WoW" : "|XPHB") });
  const inputs = {
    ...pcCatalogFixtureInputs(),
    feats: { feat: [
      { name: "Defense", source: "XPHB", category: "FS" },
      { name: "Blessed Warrior", source: "XPHB", category: "FS:P" },
      { name: "Druidic Warrior", source: "XPHB", category: "FS:R" },
      { name: "Void Warrior", source: "WoW", category: "FS:R" },
      { name: "Gift", source: "XPHB" },
    ] },
    classFiles: [{ file: "class/styles.json", data: {
      class: classes.map(([name, source, family]) => ({
        name, source, classFeatures: [`Fighting Style|${name}|${source}|2`],
        featProgression: [{ name: "Fighting Style", category: ["FS", family], progression: { 2: 1 } }],
      })),
      classFeature: classes.map(([className, source, , ...alternatives]) => ({
        name: "Fighting Style", source, className, classSource: source, level: 2,
        entries: [{ type: "entries", entries: [...alternatives.map(feat), feat("Gift")] }],
      })),
    } }],
  };
  test.each(classes)("only the chosen style applies for %s, alongside unrelated fixed grants", (name, source, _, ...alternatives) => {
    const { rows } = buildPcCatalogImportPlan(inputs, createSourceFilter({ only: ["XPHB", "WoW"] }));
    const feature = rows.find(row => row.key === `classFeature:fighting style|${name.toLowerCase()}|${source.toLowerCase()}|2|${source.toLowerCase()}`)!;
    expect(feature.references.filter(ref => ref.relation === "feature").map(ref => ref.target.key)).toEqual(["feat:gift|xphb"]);
    const choices = byName(rows, name, "class").content.choices;
    expect(choices).toMatchObject([{ kind: "feat", count: 1, level: 2 }]);
    const choice = choices[0];
    if (choice.kind !== "feat") throw new Error("Missing style choice");
    expect(rows.filter(row => row.kind === "feat" && row.families.some(code => choice.filter.families.includes(code))).map(row => row.name).sort())
      .toEqual(["Defense", ...alternatives].sort());
  });
});

describe("the 2014 substitute for a fixed skill or tool held twice (C14-6)", () => {
  const background = (name: string, source: string, extra: Record<string, unknown> = {}) => ({ name, source, entries: [name], ...extra });
  const inputs = {
    classFiles: [{ file: "class/class-rogue.json", data: {
      class: [{ name: "Rogue", source: "PHB", startingProficiencies: { tools: ["thieves' tools"] }, multiclassing: { proficienciesGained: { tools: ["thieves' tools"] } } }],
      classFeature: [], subclass: [], subclassFeature: [],
    } }],
    races: { race: [] },
    backgrounds: { background: [
      background("Soldier", "PHB", { skillProficiencies: [{ athletics: true }], toolProficiencies: [{ "vehicles (land)": true }], languageProficiencies: [{ dwarvish: true }] }),
      background("Clan Crafter", "SCAG", { skillProficiencies: [{ history: true }] }),
      background("Soldier", "XPHB", { edition: "one", skillProficiencies: [{ athletics: true }] }),
      background("Homebrew Era", "HB", { skillProficiencies: [{ athletics: true }] }),
    ] },
    feats: { feat: [{ name: "Trained", source: "PHB", entries: ["Trained."], skillProficiencies: [{ athletics: true }] }] },
    optionalFeatures: { optionalfeature: [] },
    itemsBase: { baseitem: [{ name: "Lute", source: "PHB", type: "INS" }, { name: "Thieves' Tools", source: "PHB", type: "T" }] },
    items: { item: [] },
  };
  const substitutes = (filter: SourceFilter) => {
    const plan = buildPcCatalogImportPlan(inputs, filter);
    expect(plan.invalid).toEqual([]);
    return Object.fromEntries(plan.rows.flatMap(row => {
      const found = row.content.choices.flatMap(choice => choice.kind === "proficiency" && choice.substituteFor
        ? [[choice.context ?? "", choice.substituteFor, choice.values.map(value => value.value)]] : []);
      return found.length ? [[`${row.name}|${row.source}`, found]] : [];
    }));
  };

  test("is asked per fixed grant of the same kind on 2014 options only, leaving a printed substitute as it is", () => {
    const all = substitutes(createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(Object.keys(all).sort()).toEqual(["Clan Crafter|SCAG", "Rogue|PHB", "Soldier|PHB"]);
    expect(all["Soldier|PHB"]).toEqual([
      ["", "skill-athletics", expect.arrayContaining(["skill:arcana"])],
      ["", "tool-vehicles-land", ["tool:lute", "tool:thieves-tools", "tool:vehicles-water"]],
    ]);
    expect(all["Soldier|PHB"][0][2]).not.toContain("skill:athletics");
    expect(all["Rogue|PHB"]).toEqual([["starting", "starting-tool-thieves-tools", ["tool:lute", "tool:vehicles-land", "tool:vehicles-water"]],
      ["multiclass", "multiclass-tool-thieves-tools", ["tool:lute", "tool:vehicles-land", "tool:vehicles-water"]]]);
    // Its own printed language substitute stays the only one for Dwarvish.
    expect(all["Clan Crafter|SCAG"].map(([, grant]) => grant)).toEqual(["clan-crafter-dwarvish", "skill-history"]);
  });

  test("is the same in the default selection, which leaves reprinted options out", () => {
    const narrow = substitutes(createSourceFilter({}));
    const wide = substitutes(createSourceFilter({ exclude: [], includeReprinted: true }));
    for (const [key, found] of Object.entries(narrow)) expect(found).toEqual(wide[key]);
    expect(Object.keys(narrow)).toContain("Clan Crafter|SCAG");
  });
});
