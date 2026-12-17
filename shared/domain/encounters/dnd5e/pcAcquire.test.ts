import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogReference, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcOriginRef, PcManualPoolId, PcPoolDefinition, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import {
  applyAcquireLines, applyPcBackgroundCustom, detachRemovedClasses, pcBuildOrigin, pcAcquireChoices, pcExpertiseOffers, pcExpertiseSkills, pcOtherGrants, pcPicksNowGranted, pcProgressionGrantIds, pcSiblingNamedSpells, pcWithOriginAnswers, refreshPcOrigin,
  pcReconcileSpellGrants, pcUnownedLines, pcWithReleasedLines, resolveAcquirePlan, withoutPcBackgroundCustom, type PcAcquireContext,
  pcBranchChoices, pcReleaseAbilityAnswers, pcReleaseIncreaseMarks, pcSelectedBranches, pcWithLineageReplacement, pcWithoutDisplacedBranches,
  pcBackgroundGrantCounts, pcChoiceReplacedByCustom, pcLineageChain, pcSpeciesLineageIds, pcDisplacedFeatures, pcCustomPartIssue, pcOpenSubstitutes,
  pcFeatureChoiceAnswered, pcObsoleteGrantMarks, pcPriorRanks, pcSubstitutesForReview, pcTrainingClaims, pcWithCarriedRanks, pcWithShareMarks,
  pcCatalogOrigin, pcOwningClassId, pcWithFeatureMarks, pcWithOptionMarks, pcWithoutLostArmorFormula, withoutFeature,
} from "./pcAcquire.js";
import { pcLegacyChoiceCategory, pcSaveOf, pcTrainingKey, pcTypedFallback } from "./pcTraining.js";
import { pcMasteryIssue, pcMasteryMark, pcMasteryPicks, pcMasteryTaken, pcWithMasteryMarks } from "./pcMastery.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, pcAttunementLimit, reconcilePcPlayState, validatePcBuild } from "./pcSheet.js";
import { pcWithoutReleasedTraining, resolveChangePlan } from "./pcChangePlan.js";
import { PC_ARMOR_FORMULAS, pcDerivedSize, pcHitPointBonus, pcVitalEffects } from "./pcVitals.js";
import { pcFeatureDice, pcFeatureDiceMark, pcFeatureDiceTable } from "./pcFeatureDice.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
  abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

const option = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail => ({
  id, kind, name, source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [], ...patch,
});
const gains = (level: number, target: PcCatalogOptionDetail): PcCatalogReference => ({ relation: "progression", option: target, level });

const runes = option(11, "classFeature", "Rune Charge", { level: 1 });
const ward = option(12, "classFeature", "Stone Ward", { level: 3 });
const strike = option(13, "classFeature", "Rune Strike", { level: 4 });
const rules: PcCatalogMetadata = {
  hitDie: { count: 1, faces: 12 },
  savingThrows: ["con", "wis"],
  startingProficiencies: [{ kind: "armor", value: "heavy", label: "Heavy" }],
  multiclassProficiencies: [{ kind: "armor", value: "light", label: "Light" }],
  spellcasting: { ability: "wis", progression: "half", preparation: "prepared", countByLevel: [2, 3, 4, 5] },
  resources: [{ key: "runes", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2 }, recovery: [{ on: "long", kind: "all" }] }],
};
const runeguard = option(10, "class", "Runeguard", {
  metadata: rules, references: [gains(1, runes), gains(3, ward), gains(4, strike)],
  choices: [{ key: "starting-skill-1", label: "Choose skill proficiencies", kind: "skill", context: "starting", count: 2,
    values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }, { value: "insight", label: "Insight" }] }],
});

const ID = "rune" as PcClassId;
const classOf = (patch: Partial<PcClass> = {}): PcClass => ({ id: ID, origin: { name: "Runeguard", catalogId: 10, choices: [] }, level: 3, hitDie: 8, ...patch });
const withClass = (entry = classOf(), patch: Partial<PcBuild> = {}): PcBuild => ({ ...initialPcBuild(entity), classes: [entry], levels: classRecords(entry), ...patch });

function acquire(detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}, include: (key: string) => boolean = () => true) {
  const input = { build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), ...context };
  const { lines } = resolveAcquirePlan(detail, input);
  let next = build.spellSources.reduce((count, source) => count + 1 + source.spells.length, 0);
  return applyAcquireLines(detail, { ...input, entity: input.entity ?? entity }, lines.filter(line => include(line.key)), {
    options: new Map([detail, runes, ward, strike].map(entry => [entry.id, entry])),
    spells: new Map(lines.filter(line => line.kind === "spell").map(line => [line.key, { name: line.label, level: 1, ...(line.apply?.kind === "spell" && line.apply.spell.spellId ? { spellId: line.apply.spell.spellId } : {}) }])),
    newId: prefix => `${prefix}-${build.features.length}-${next += 1}`,
  });
}
const fresh = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}) =>
  resolveAcquirePlan(detail, { build, entity, characterLevel: 3, ...context }).lines.filter(line => !line.alreadyPresent);

describe("a class's acquire plan", () => {
  test("each line says the level it arrives at: a level-3 feature is marked 3, a saving throw has no level", () => {
    const lines = fresh(runeguard, withClass(), { classId: ID });
    const levelOf = (key: string) => lines.find(line => line.key === key)?.level;
    expect(levelOf("10:feature:11")).toBe(1);
    expect(levelOf("10:feature:12")).toBe(3);
    expect(lines.find(line => line.key === "10:save:con")).not.toHaveProperty("level");
    expect(lines.find(line => line.key === "10:hitDie:class")).not.toHaveProperty("level");
  });

  test("a pick made in a level-4 choice arrives at level 4, like the choice it answers", () => {
    const levelled = option(10, "class", "Runeguard", { choices: [
      { key: "asi-4", label: "Ability increase", kind: "ability", count: 1, amount: 2, level: 4, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] },
      { key: "skill-4", label: "Choose a skill", kind: "skill", count: 2, level: 4, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] },
    ] });
    const selections = [
      { key: "asi-4", selections: [{ key: "str", label: "Strength" }] },
      { key: "skill-4", selections: [{ key: "arcana", label: "Arcana" }] },
    ];
    const lines = fresh(levelled, withClass(classOf({ level: 4 })), { classId: ID, characterLevel: 4, selections });
    const levels = Object.fromEntries(lines.map(line => [line.key, line.level]));
    expect(levels).toMatchObject({ "10:abilityIncrease:choice.asi-4.str": 4, "10:skill:choice.skill-4.arcana": 4, "10:skill:choice.skill-4": 4 });
  });

  test("a caster at level 3 gets its die, rules, saves, class spells, scaled uses and features; level 4 adds only what is new", () => {
    const lines = fresh(runeguard, withClass(), { classId: ID });
    expect(lines.map(line => line.key)).toEqual([
      "10:hitDie:class", "10:classRules:class", "10:save:con", "10:save:wis", "10:training:armor.heavy",
      "10:feature:11", "10:feature:12", "10:spellSource:class", "10:skill:choice.starting-skill-1", "10:pool:runes",
    ]);

    const { build } = acquire(runeguard, withClass(), { classId: ID });
    expect(validatePcBuild(build)).toEqual([]);
    expect(build.classes[0]).toMatchObject({ hitDie: 12, rules: { spellcasting: rules.spellcasting } });
    expect(build.spellSources).toEqual([expect.objectContaining({ classId: ID })]);
    const sheet = calculatePcSheet(entity, build, initialPcPlayState());
    expect(sheet.pools).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Rune Charges", capacity: 6 }), expect.objectContaining({ id: "slot:1", capacity: 3 }),
    ]));
    expect(sheet.spellPreparation[0].limit).toBe(4);
    expect(build.features.find(feature => feature.name === "Rune Charge")?.poolIds).toEqual([build.pools[0].id]);

    const repeated = acquire(runeguard, build, { classId: ID });
    expect(repeated.build).toEqual(build);

    const levelled = { ...build, classes: [{ ...build.classes[0], level: 4 }] };
    expect(fresh(runeguard, levelled, { classId: ID }).filter(line => line.unticked === undefined).map(line => line.key)).toEqual(["10:feature:13"]);
  });

  test("a second class brings its multiclass proficiencies and no saving throws", () => {
    const first = classOf({ id: "first" as PcClassId, origin: { name: "Fighter" }, level: 1 });
    const keys = fresh(runeguard, { ...withClass(), classes: [first, classOf()], startingClassId: first.id }, { classId: ID }).map(line => line.key);
    expect(keys).toContain("10:training:armor.light");
    expect(keys.filter(key => /save|heavy|starting/.test(key))).toEqual([]);
  });

  test("an open choice is listed unticked with nothing to apply, and an answer turns it into lines", () => {
    const open = fresh(runeguard, withClass(), { classId: ID }).find(line => line.kind === "skill");
    expect(open).toMatchObject({ unticked: "choice" });
    expect(open).not.toHaveProperty("apply");

    const selections = [{ key: "starting-skill-1", selections: [{ key: "arcana", label: "Arcana" }, { key: "insight", label: "Insight" }] }];
    expect(fresh(runeguard, withClass(), { classId: ID, selections }).filter(line => line.kind === "skill").map(line => line.label)).toEqual(["Arcana", "Insight"]);
    expect(acquire(runeguard, withClass(), { classId: ID, selections }).build.skills).toMatchObject({ arcana: { rank: "proficient" }, insight: { rank: "proficient" } });
  });

  test("a class spell list made before class links existed is linked, not doubled", () => {
    const old = { id: "old" as PcSpellSourceId, origin: { name: "Runeguard" }, ability: "wis" as const, spells: [] };
    expect(acquire(runeguard, withClass(classOf(), { spellSources: [old] }), { classId: ID }).build.spellSources).toEqual([{ ...old, classId: ID }]);
  });

  test("spells already in a class list made before class links existed are not added again", () => {
    const life = option(21, "subclass", "Life Domain", { metadata: {
      spellSuggestions: ["Bless", "Cure Wounds", "Aid"].map(name => ({ name, source: "XPHB", mode: "prepared" })),
    } });
    const old: PcSpellSource = { id: "old" as PcSpellSourceId, origin: { name: "Cleric" }, ability: "wis", spells: ["Bless", "Cure Wounds"]
      .map(name => ({ id: name as PcSpellId, name, level: 1, availability: "preparable" })) };
    const build = withClass(classOf({ origin: { name: "Cleric" }, level: 5, subclass: { name: "Life Domain", catalogId: 21, choices: [] } }), { spellSources: [old] });
    expect(fresh(life, build, { classId: ID }).map(line => line.label)).toEqual(["Aid"]);

    const acquired = acquire(life, build, { classId: ID }).build;
    expect(acquired.spellSources).toEqual([{ ...old, classId: ID, spells: [...old.spells, expect.objectContaining({ name: "Aid" })] }]);
    expect(acquire(life, acquired, { classId: ID }).build).toEqual(acquired);
  });

  test("a subclass's casting reaches a class that does not cast, and never replaces the spell slots of an older Wizard", () => {
    const stonebound = option(20, "subclass", "Stonebound", { metadata: { spellcasting: { ability: "int", progression: "third", preparation: "known" } } });
    const subclass = { name: "Stonebound", catalogId: 20, choices: [] };
    const slots = (name: string) => {
      const build = withClass(classOf({ origin: { name }, subclass }));
      return calculatePcSheet(entity, acquire(stonebound, build, { classId: ID }).build, initialPcPlayState()).pools
        .filter(pool => pool.kind === "slot").map(pool => pool.capacity);
    };
    expect(slots("Fighter")).toEqual([2]);
    expect(slots("Wizard")).toEqual([4, 2]);
  });
});

describe("a feature one option gives at several class levels, such as Ability Score Improvement", () => {
  const improvement = option(20, "classFeature", "Ability Score Improvement");
  const fighter = option(21, "class", "Fighter", { references: [4, 6, 8].map(level => gains(level, improvement)) });
  const FIGHTER = "fighter" as PcClassId;
  const atLevel = (level: number, build = withClass()): PcBuild =>
    ({ ...build, levels: classRecords({ id: FIGHTER, level }), classes: [classOf({ id: FIGHTER, origin: { name: "Fighter", catalogId: 21, choices: [] }, level })] });
  const levelUp = (build: PcBuild) => {
    const input = { build, entity, classId: FIGHTER, characterLevel: build.classes[0].level };
    const lines = resolveAcquirePlan(fighter, input).lines.filter(line => line.kind === "feature");
    let next = build.features.length;
    const applied = applyAcquireLines(fighter, input, lines, { options: new Map([[improvement.id, improvement]]), spells: new Map(), newId: prefix => `${prefix}-${next += 1}` });
    return { added: lines.filter(line => !line.alreadyPresent).map(line => line.key), build: applied.build };
  };

  test("a single class gains it once at each of its levels, and a level-up adds only the copy of the new level", () => {
    const first = levelUp(atLevel(4));
    expect(first.added).toEqual(["21:feature:20"]);
    expect(first.build.features.map(feature => [feature.source.catalogId, feature.level])).toEqual([[20, 4]]);
    const later = levelUp(atLevel(8, first.build));
    expect(later.added).toEqual(["21:feature:20.2", "21:feature:20.3"]);
    expect(later.build.features.map(feature => feature.level)).toEqual([4, 6, 8]);
    expect(validatePcBuild(later.build)).toEqual([]);
    expect(levelUp(atLevel(12, later.build)).added).toEqual([]);
  });

  describe("held by several classes", () => {
    const wizard = option(22, "class", "Wizard", { references: [4, 8].map(level => gains(level, improvement)) });
    const WIZARD = "wizard" as PcClassId;
    const multiclass = (fighterLevel: number, wizardLevel: number, features: PcFeature[] = []): PcBuild => ({
      ...initialPcBuild(entity), features, levels: classRecords({ id: FIGHTER, level: fighterLevel }, { id: WIZARD, level: wizardLevel }),
      classes: [
        classOf({ id: FIGHTER, origin: { name: "Fighter", catalogId: 21, choices: [] }, level: fighterLevel }),
        classOf({ id: WIZARD, origin: { name: "Wizard", catalogId: 22, choices: [] }, level: wizardLevel }),
      ],
    });
    const plan = (detail: PcCatalogOptionDetail, classId: PcClassId, build: PcBuild) => {
      const input = { build, entity, classId, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0) };
      const lines = resolveAcquirePlan(detail, input).lines.filter(line => line.kind === "feature");
      let next = build.features.length;
      const applied = applyAcquireLines(detail, input, lines, { options: new Map([[improvement.id, improvement]]), spells: new Map(), newId: prefix => `${prefix}-${next += 1}` });
      return { added: lines.filter(line => !line.alreadyPresent).map(line => line.key), build: applied.build };
    };
    const held = (build: PcBuild) => build.features.map(feature => [feature.source.catalogId, feature.level, feature.classId]);
    const unlinked = (id: string, level: number): PcFeature => ({
      id: id as PcFeatureId, name: improvement.name, source: { name: improvement.name, catalogId: improvement.id }, category: "class", level, choices: [], paragraphs: [],
    });

    test("a Fighter 4 / Wizard 4 is offered each class's own copy, and neither class is offered one it holds", () => {
      const fighterFirst = plan(fighter, FIGHTER, multiclass(4, 4));
      expect(fighterFirst.added).toEqual(["21:feature:20"]);
      const both = plan(wizard, WIZARD, fighterFirst.build);
      expect(both.added).toEqual(["22:feature:20"]);
      expect(held(both.build)).toEqual([[20, 4, FIGHTER], [20, 4, WIZARD]]);
      expect(plan(fighter, FIGHTER, both.build).added).toEqual([]);
      expect(plan(wizard, WIZARD, both.build).added).toEqual([]);
      expect(validatePcBuild(both.build)).toEqual([]);

      const later = plan(wizard, WIZARD, { ...both.build, classes: both.build.classes.map(entry => entry.id === WIZARD ? { ...entry, level: 8 } : entry) });
      expect(later.added).toEqual(["22:feature:20.2"]);
      expect(held(later.build).at(-1)).toEqual([20, 8, WIZARD]);
    });

    test("a subclass plan links its features to its class", () => {
      const champion = option(23, "subclass", "Champion", { references: [gains(4, improvement)] });
      const build = multiclass(4, 4);
      const withSubclass = { ...build, classes: build.classes.map(entry => entry.id === FIGHTER ? { ...entry, subclass: { name: "Champion", catalogId: 23, choices: [] } } : entry) };
      expect(held(plan(champion, FIGHTER, withSubclass).build)).toEqual([[20, 4, FIGHTER]]);
    });

    test("an unlinked copy from a build saved before class links counts for every class, so it is never offered twice", () => {
      const legacy = multiclass(4, 4, [unlinked("feature-old", 4)]);
      expect(plan(fighter, FIGHTER, legacy).added).toEqual([]);
      expect(plan(wizard, WIZARD, legacy).added).toEqual([]);
      const fighterSix = { ...legacy, classes: legacy.classes.map(entry => entry.id === FIGHTER ? { ...entry, level: 6 } : entry) };
      expect(plan(fighter, FIGHTER, fighterSix).added).toEqual(["21:feature:20.2"]);
      expect(calculatePcSheet(entity, legacy, initialPcPlayState())).toEqual(calculatePcSheet(entity, {
        ...legacy, features: legacy.features.map(feature => ({ ...feature, classId: WIZARD })),
      }, initialPcPlayState()));
    });

    test("removing a class leaves its copies without the link, and the remaining class keeps its own", () => {
      const both = plan(wizard, WIZARD, plan(fighter, FIGHTER, multiclass(4, 4)).build).build;
      const after = detachRemovedClasses(both, { ...both, levels: classRecords(both.classes[0]), classes: both.classes.filter(entry => entry.id !== WIZARD) }, entity);
      expect(held(after)).toEqual([[20, 4, FIGHTER], [20, 4, undefined]]);
      expect(after.features[1]).not.toHaveProperty("classId");
      expect(validatePcBuild(after)).toEqual([]);
    });

    test("refreshing a copy keeps its class link", () => {
      const both = plan(wizard, WIZARD, plan(fighter, FIGHTER, multiclass(4, 4)).build).build;
      const wizardCopy = both.features[1];
      const refreshed = refreshPcOrigin(both, `feature:${wizardCopy.id}`, { ...improvement, revision: 2, sections: [{ text: "New rules." }] })!;
      expect(refreshed.features[1]).toMatchObject({ classId: WIZARD, paragraphs: ["New rules."], source: { catalogRevision: 2 } });
    });

    test("a class link must name one of the character's classes", () => {
      const build = multiclass(4, 4, [{ ...unlinked("feature-old", 4), classId: "rogue" as PcClassId }]);
      expect(validatePcBuild(build)).toEqual([{ field: "features.classId", message: "Unknown class." }]);
      expect(validatePcBuild({ ...build, features: [{ ...build.features[0], classId: WIZARD }] })).toEqual([]);
    });
  });
});

describe("other options", () => {
  test("a species raises scores once, only when ticked, and sets its speed and senses", () => {
    const dwarf = option(30, "species", "Hill Dwarf", {
      metadata: { speeds: { walk: 25 }, senses: { darkvision: 60 }, abilityIncreases: [{ ability: "con", amount: 2 }] },
    });
    const build = withClass(classOf(), { species: { name: "Hill Dwarf", catalogId: 30, choices: [] } });
    expect(fresh(dwarf, build).find(line => line.kind === "abilityIncrease")).toMatchObject({ label: "CON +2", unticked: "abilityIncrease" });

    const once = acquire(dwarf, build);
    expect(once.entity).toMatchObject({ speeds: { walk: 25 }, senses: ["darkvision 60 ft."], abilityScores: { con: 14 } });
    expect(acquire(dwarf, once.build, { entity: once.entity })).toEqual(once);
  });

  test("a feat adds itself with its spells and uses, under its own spell source", () => {
    const gift = option(40, "feat", "Runic Gift", { metadata: {
      spellcastingAbility: "wis", spellSuggestions: [{ name: "Shield", source: "PHB", mode: "innate" }, { name: "Bane", source: "PHB", mode: "expanded" }],
      resources: [{ key: "gift", label: "Gift", capacity: { kind: "formula", by: "proficiency", factor: 1 }, recovery: [] }],
    } });
    const { build } = acquire(gift, withClass());
    const [feature] = build.features;
    expect(feature).toMatchObject({ name: "Runic Gift", category: "feat", acquiredAtLevel: 3, poolIds: [build.pools[0].id], paragraphs: ["Runic Gift rules."] });
    expect(build.spellSources).toEqual([expect.objectContaining({
      featureId: feature.id, ability: "wis", spells: [expect.objectContaining({ name: "Shield", availability: "alwaysPrepared" })],
    })]);
    expect(acquire(gift, build).build).toEqual(build);
  });

  describe("a casting ability answered after its spells were added (P7-origin-R1)", () => {
    const casting = { kind: "ability" as const, key: "spellcasting-ability", label: "Spellcasting ability", count: 1, context: "spellcasting" as const,
      values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }] };
    const lineage = option(41, "feat", "Fey Lineage", { metadata: { spellSuggestions: [{ name: "Light", source: "PHB", mode: "innate" }] }, choices: [casting] });
    const answer = (key: string) => [{ key: casting.key, selections: [{ key, label: key }] }];
    /** Taken with its spells and no answer: its own source has no ability (the state the old order left). */
    const unanswered = () => {
      const { build } = acquire(lineage, withClass(), {}, () => true);
      expect(build.spellSources).toEqual([expect.objectContaining({ featureId: build.features[0].id, spells: [expect.objectContaining({ name: "Light" })] })]);
      expect(build.spellSources[0]).not.toHaveProperty("ability");
      return build;
    };

    test("the answer alone, with no line, sets the ability on the source it already has: no second source, no second spell", () => {
      const held = unanswered();
      const [feature] = held.features;
      // As the server merges an answer into the held feature before it applies the (here empty) lines.
      const build = { ...held, features: [{ ...feature, choices: answer("wis") }] };
      const after = applyAcquireLines(lineage, { build, entity, characterLevel: 3, featureId: feature.id, selections: answer("wis") }, [], {
        options: new Map(), spells: new Map(), newId: () => "unused",
      });
      expect(after.build.spellSources).toEqual([{ ...held.spellSources[0], ability: "wis" }]);
      expect(after.build.features).toEqual(build.features);
      // The cantrip now has an attack and a DC on the sheet.
      const sheet = calculatePcSheet(entity, after.build, initialPcPlayState());
      expect(sheet.spells.find(spell => spell.name === "Light")).toMatchObject({ ability: "wis", attack: 5, dc: 13 });
    });

    test("an ability the source holds stays, and a class's own source is not given one", () => {
      const held = unanswered();
      const kept = { ...held, spellSources: [{ ...held.spellSources[0], ability: "int" as const }] };
      const featureId = held.features[0].id;
      expect(applyAcquireLines(lineage, { build: kept, entity, characterLevel: 3, featureId, selections: answer("wis") }, [], {
        options: new Map(), spells: new Map(), newId: () => "unused",
      }).build.spellSources[0].ability).toBe("int");

      const caster = option(10, "class", "Runeguard", { ...runeguard, choices: [casting] });
      // Made before class links existed: no class id, so only the class's casting tells it from the option's own source.
      const classSource: PcSpellSource = { id: "source-class" as PcSpellSourceId, origin: { name: "Runeguard", catalogId: 10 }, spells: [] };
      const build = withClass(classOf(), { spellSources: [classSource] });
      expect(applyAcquireLines(caster, { build, entity, characterLevel: 3, classId: ID, selections: answer("wis") }, [], {
        options: new Map(), spells: new Map(), newId: () => "unused",
      }).build.spellSources).toEqual([classSource]);
    });
  });

  test("features offered by a choice are granted only as a pick", () => {
    const style = option(50, "classFeature", "Style", {
      references: [ward, strike].map(target => ({ relation: "feature", option: target })),
      choices: [{ key: "style", label: "Choose a style", kind: "catalog", count: 1, options: [strike] }],
    });
    expect(fresh(style, withClass(), { classId: ID }).filter(line => line.kind === "feature").map(line => line.key))
      .toEqual(["50:feature:50", "50:feature:12", "50:feature:choice.style"]);
  });
});

describe("feature lists at acquisition and replay", () => {
  test("Divine Order records one role on the feature without granting either role outright", () => {
    const roles = ["Protector", "Thaumaturge"].map((name, i) => option(51 + i, "classFeature", name, { level: 1 }));
    const key = "options-2-entries-1";
    const order = option(50, "classFeature", "Divine Order", {
      level: 1, references: roles.map(target => ({ relation: "feature", option: target })),
      choices: [{ key, label: "Choose features", kind: "catalog", count: 1, options: roles }],
    });
    const start = withClass(classOf({ level: 1 }));
    expect(fresh(order, start).filter(line => line.unticked === "choice")).toMatchObject([{ key: `50:feature:choice.${key}` }]);
    const selections = [{ key, selections: [{ key: "pick-1", label: roles[0].name, catalogId: roles[0].id }] }];
    const { build } = acquire(order, start, { selections });
    expect(build.features).toMatchObject([{ name: "Divine Order", choices: selections }]);
    expect(fresh(order, build)).toEqual([]);
  });

  test.each([
    ["Swords", "Blade Flourish", 3, ["Defensive Flourish", "Slashing Flourish", "Mobile Flourish"]],
    ["Psi Warrior", "Psionic Power", 3, ["Protective Field", "Psionic Strike", "Telekinetic Movement"]],
    ["Psi Warrior", "Telekinetic Adept", 7, ["Psi-Powered Leap", "Telekinetic Thrust"]],
    ["Soulknife", "Psionic Power", 3, ["Psi-Bolstered Knack", "Psychic Whispers"]],
    ["Soulknife", "Soul Blades", 9, ["Homing Strikes", "Psychic Teleportation"]],
    ["Mystic Brews", "Tipsy Sway", 6, ["Leap to Your Feet", "Redirect Attack"]],
  ] as const)("%s learns every %s ability once, without a choice on replay", (subclass, name, level, names) => {
    const children = names.map((label, i) => option(61 + i, "subclassFeature", label, { level }));
    const parent = option(60, "subclassFeature", name, { level, references: children.map(target => ({ relation: "feature", option: target })) });
    const options = new Map([parent, ...children].map(target => [target.id, target]));
    const context = { entity, classId: ID, characterLevel: level };
    const build = withClass(classOf({ level, subclass: pcBuildOrigin(option(59, "subclass", subclass)) }));
    const plan = resolveAcquirePlan(parent, { ...context, build });
    expect(pcAcquireChoices(parent, { ...context, build })).toEqual([]);
    let id = 0;
    const taken = applyAcquireLines(parent, { ...context, build }, plan.lines, {
      options, spells: new Map(), newId: prefix => `${prefix}-${++id}`,
    });
    expect(taken.build.features.map(feature => feature.name)).toEqual([name, ...names]);
    expect(fresh(parent, taken.build, context)).toEqual([]);
  });
});

describe("Expertise, a choice among the skills the character is proficient in (N2)", () => {
  const SKILLS = ["acrobatics", "animal handling", "arcana", "athletics", "deception", "history", "insight", "intimidation", "investigation",
    "medicine", "nature", "perception", "performance", "persuasion", "religion", "sleight of hand", "stealth", "survival"];
  const expertise = option(70, "classFeature", "Expertise", { level: 2, choices: [
    { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 2, values: SKILLS.map(value => ({ value, label: value })) },
  ] });
  const picks = (...skills: string[]) => [{ key: "expertise-1", rank: "expertise" as const, selections: skills.map(key => ({ key, label: key })) }];
  const skilled = withClass(classOf(), { skills: {
    arcana: { rank: "proficient", adjustment: 1 }, history: { rank: "proficient" }, insight: { rank: "none" }, stealth: { rank: "expertise" },
  } });

  test("two proficient skills get Expertise, keep their other settings, and the feature keeps the answer", () => {
    const { build } = acquire(expertise, skilled, { selections: picks("arcana", "history") });
    expect(build.skills).toMatchObject({ arcana: { rank: "expertise", adjustment: 1 }, history: { rank: "expertise" } });
    expect(build.features.find(feature => feature.source.catalogId === 70)?.choices).toEqual(picks("arcana", "history"));
    expect(fresh(expertise, build, { selections: picks("arcana", "history") }).filter(line => line.kind === "skill")).toEqual([]);
  });

  test("a skill the character is not proficient in gives no line, so the choice stays open and nothing is raised", () => {
    const lines = fresh(expertise, skilled, { selections: picks("arcana", "insight") }).filter(line => line.kind === "skill").map(line => line.key);
    expect(lines).toEqual(["70:skill:choice.expertise-1.arcana", "70:skill:choice.expertise-1"]);
    expect(acquire(expertise, skilled, { selections: picks("arcana", "insight") }).build.skills.insight).toEqual({ rank: "none" });
  });

  test("Expertise set by hand can be named as the answer; Expertise another feature's answer gave cannot", () => {
    expect([...pcExpertiseSkills(skilled)].sort()).toEqual(["arcana", "history", "stealth"]);
    const answered: PcFeature = { id: "feature-rogue" as PcFeatureId, name: "Expertise", source: { name: "Expertise", catalogId: 71 }, category: "class",
      choices: picks("stealth"), paragraphs: [] };
    const held = { ...skilled, features: [answered] };
    expect(pcExpertiseSkills(held).has("stealth")).toBe(false);
    expect(pcExpertiseSkills(held, `feature:${answered.id}`).has("stealth")).toBe(true);
    const { lines } = resolveAcquirePlan(expertise, { build: skilled, entity, characterLevel: 3, selections: picks("stealth") });
    expect(lines.find(line => line.key === "70:skill:choice.expertise-1.stealth")).toMatchObject({ alreadyPresent: true });
  });

  test("Expertise a class stored as its answer cannot be named by another choice; the class's same choice is offered it again (10-cut)", () => {
    const stored = { ...skilled, classes: skilled.classes.map(entry => ({ ...entry, origin: { ...entry.origin, choices: [
      { key: "expertise-1", rank: "expertise" as const, selections: [{ key: "stealth", label: "Stealth" }] },
    ] } })) };
    expect(pcExpertiseSkills(stored).has("stealth")).toBe(false);
    expect(pcExpertiseSkills(stored, `class:${ID}`, "expertise-2").has("stealth")).toBe(false);
    expect(pcExpertiseSkills(stored, `class:${ID}`, "expertise-1").has("stealth")).toBe(true);
    // The plan of a feature's Expertise: the class's Stealth is not this answer's, so it raises nothing and the choice stays open.
    const { lines } = resolveAcquirePlan(expertise, { build: stored, entity, characterLevel: 3, selections: picks("stealth") });
    expect(lines.filter(line => line.kind === "skill").map(line => line.key)).toEqual(["70:skill:choice.expertise-1"]);
  });

  test("a feat's own skill pick counts as held for its Expertise, which is not raised without that proficiency", () => {
    const expert = option(72, "feat", "Skill Expert", { choices: [
      { key: "skill-1", label: "Choose skill proficiencies", kind: "skill", count: 1, values: SKILLS.map(value => ({ value, label: value })) },
      { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 1, values: SKILLS.map(value => ({ value, label: value })) },
    ] });
    const selections = [{ key: "skill-1", selections: [{ key: "insight", label: "Insight" }] }, { ...picks("insight")[0] }];
    expect(acquire(expert, skilled, { selections }).build.skills.insight).toEqual({ rank: "expertise" });
    const withoutSkill = acquire(expert, skilled, { selections }, key => key !== "72:skill:choice.skill-1.insight");
    expect(withoutSkill.build.skills.insight).toEqual({ rank: "none" });
  });
});

describe("a catalog imported before expanded spell lists were dropped", () => {
  test("its typed \"Choose spells\" for an expanded list is not asked, while a real pick still is", () => {
    const bard = option(60, "class", "Bard", { choices: [
      { key: "spells-1-expanded-10-1", label: "Choose spells", kind: "manual", text: "Use the spell selection rules.", level: 10 },
      { key: "spells-1-expanded-s6-1", label: "Choose spells", kind: "manual", text: "Use the spell selection rules." },
      { key: "spells-1-known-1-1", label: "Choose spells", kind: "manual", text: "Pick two." },
    ] });
    expect(pcAcquireChoices(bard, { build: withClass(), classId: ID, classLevel: 12, characterLevel: 12 }).map(choice => choice.key)).toEqual(["spells-1-known-1-1"]);
  });
});

describe("refreshing an origin", () => {
  const changed = { ...runeguard, revision: 2, metadata: {
    ...rules, hitDie: { count: 1, faces: 10 as const }, spellcasting: { ...rules.spellcasting!, progression: "full" as const },
    resources: [{ ...rules.resources![0], capacity: { kind: "formula" as const, by: "classLevel" as const, factor: 3 } }],
  } };

  test("a class takes the new die, casting and formula, and a pool the player made manual keeps its number", () => {
    const { build } = acquire(runeguard, withClass(), { classId: ID });
    const refreshed = refreshPcOrigin(build, `class:${ID}`, changed)!;
    expect(refreshed.classes[0]).toMatchObject({ hitDie: 10, origin: { catalogRevision: 2 }, rules: { spellcasting: { progression: "full" } } });
    expect(refreshed.pools[0]).toMatchObject({ scaling: { factor: 3, classId: ID }, source: { catalogRevision: 2 } });
    expect(refreshed.spellSources[0].origin.catalogRevision).toBe(2);

    const manual = { ...build, pools: build.pools.map(pool => ({ ...pool, capacity: 5, scaling: undefined })) };
    expect(refreshPcOrigin(manual, `class:${ID}`, changed)!.pools[0]).toMatchObject({ capacity: 5, scaling: undefined, source: { catalogRevision: 2 } });
  });

  test("a feature's custom text and name stay beside the new acquired text", () => {
    const feature = acquire(runes, withClass(), { classId: ID }).build.features[0];
    const custom: PcFeature = { ...feature, name: "My Runes", paragraphs: ["Our rule."], sourceParagraphs: feature.paragraphs };
    const next = { ...runes, name: "Runes", revision: 2, sections: [{ text: "New rules." }] };
    const refresh = (entry: PcFeature) => refreshPcOrigin(withClass(classOf(), { features: [entry] }), `feature:${entry.id}`, next)!.features[0];
    expect(refresh(custom)).toMatchObject({ name: "My Runes", paragraphs: ["Our rule."], sourceParagraphs: ["New rules."] });
    expect(refresh(feature)).toMatchObject({ name: "Runes", paragraphs: ["New rules."] });
  });

  test("an older Fighter that casts through its subclass's name keeps casting", () => {
    const fighter = option(60, "class", "Fighter", { metadata: { hitDie: { count: 1, faces: 10 } } });
    const build = withClass(classOf({ origin: { name: "Fighter", catalogId: 60, choices: [] }, subclass: { name: "Eldritch Knight" } }));
    const refreshed = refreshPcOrigin(build, `class:${ID}`, fighter)!;
    expect(calculatePcSheet(entity, refreshed, initialPcPlayState()).effectiveCasterLevel).toBe(1);
  });
});

describe("answers stored with the choice they answer (10-r7)", () => {
  const skills = { key: "starting-skill-1", selections: [{ key: "arcana", label: "Arcana" }, { key: "insight", label: "Insight" }] };
  const tough = option(70, "feat", "Tough");
  const keen = option(71, "feat", "Keen Mind");
  const wayfarer = option(72, "species", "Wayfarer", { choices: [{ key: "feat-1", label: "Choose a feat", kind: "feat", count: 1, filter: { families: [] } }] });
  const library = new Map([wayfarer, tough, keen].map(entry => [entry.id, entry]));
  /** A species' feat answered as a stop answers it: the pick's feature line, with the answer. */
  const pickFeat = (build: PcBuild, feat: PcCatalogOptionDetail) => {
    const selections = [{ key: `new-${feat.id}`, label: feat.name, catalogId: feat.id }];
    const context = { build, entity, characterLevel: 3, selections: [{ key: "feat-1", selections }] };
    const lines = resolveAcquirePlan(wayfarer, context).lines.filter(line => line.key === `${wayfarer.id}:feature:choice.feat-1.${feat.id}`);
    expect(lines).toHaveLength(1);
    return applyAcquireLines(wayfarer, context, lines, { options: library, spells: new Map(), newId: prefix => `${prefix}-${feat.id}` }).build;
  };

  test("a class's, species' or background's answers replace the stored answer to the same key and keep the others", () => {
    const tool = { key: "starting-tool-1", selections: [{ key: "manual", label: "Lute" }] };
    const build = withClass(classOf({ origin: { name: "Runeguard", catalogId: 10, choices: [skills, tool] } }), { species: { name: "Wayfarer", catalogId: 72, choices: [] } });
    const again = { key: "starting-skill-1", selections: [{ key: "history", label: "History" }, { key: "insight", label: "Insight" }] };
    const feat = { key: "feat-1", selections: [{ key: "pick-1", label: "Tough", catalogId: 70 }] };
    const answered = pcWithOriginAnswers(pcWithOriginAnswers(build, `class:${ID}`, [again]), "species", [feat]);
    expect(answered.classes[0].origin.choices).toEqual([again, tool]);
    expect(answered.species?.choices).toEqual([feat]);
    expect(pcWithOriginAnswers(answered, "species", [])).toBe(answered);
    expect(pcWithOriginAnswers(answered, "feature:any" as never, [again])).toBe(answered);
  });

  test("a feat acquired for a species' choice names the species and the choice; one added by itself names nothing", () => {
    const build = withClass(classOf(), { species: { name: "Wayfarer", catalogId: 72, choices: [] } });
    const picked = pickFeat(build, tough).features.find(feature => feature.source.catalogId === tough.id);
    expect(picked?.from).toEqual({ ref: "species", choice: "feat-1" });

    // The Features tab acquires the feat on its own: it answers no stop's choice.
    const added = applyAcquireLines(keen, { build, entity, characterLevel: 3 }, resolveAcquirePlan(keen, { build, entity, characterLevel: 3 }).lines,
      { options: library, spells: new Map(), newId: prefix => `${prefix}-keen` }).build.features.find(feature => feature.source.catalogId === keen.id);
    expect(added).toBeDefined();
    expect(added?.from).toBeUndefined();
  });

  test("refreshing an origin keeps its stored answers", () => {
    const build = withClass(classOf({ origin: { name: "Runeguard", catalogId: 10, choices: [skills] } }));
    expect(refreshPcOrigin(build, `class:${ID}`, { ...runeguard, revision: 2 })?.classes[0].origin.choices).toEqual([skills]);
  });
});

test("removing a class removes its acquired uses, keeps the player's own at their last maximum, and leaves a valid build", () => {
  const { build: acquired } = acquire(runeguard, withClass(), { classId: ID });
  const own = { id: "own" as PcManualPoolId, label: "Own", capacity: 1, source: { name: "House rule" }, recovery: [],
    scaling: { kind: "formula" as const, by: "classLevel" as const, factor: 1, ability: "wis" as const, classId: ID } };
  const before = { ...acquired, pools: [...acquired.pools, own] };
  const after = detachRemovedClasses(before, { ...before, classes: [], levels: [] }, entity);
  expect(validatePcBuild(after)).toEqual([]);
  expect(after.pools).toEqual([{ id: "own", label: "Own", capacity: 6, source: { name: "House rule" }, recovery: [] }]);
  expect(after.spellSources).toHaveLength(1);
});

describe("a feature and a spell that use a built-in pool the change takes away", () => {
  const wizard = option(70, "class", "Wizard", { metadata: {
    hitDie: { count: 1, faces: 6 }, spellcasting: { ability: "int", progression: "full", preparation: "prepared" },
  } });
  const uses = `arcane-recovery:${ID}` as const;
  const build = withClass(classOf({ origin: { name: "Wizard", catalogId: 70, choices: [] }, hitDie: 6 }), {
    features: [{ id: "recovery" as PcFeatureId, name: "Arcane Recovery", source: { name: "Wizard" }, category: "class", choices: [], paragraphs: [],
      poolIds: [uses, "slot:1", "own" as PcManualPoolId] }],
    pools: [{ id: "own" as PcManualPoolId, label: "Own", capacity: 1, source: { name: "House rule" }, recovery: [] }],
    spellSources: [{ id: "book" as PcSpellSourceId, origin: { name: "Wizard" }, classId: ID,
      spells: [{ id: "shield" as PcSpellId, name: "Shield", level: 1, availability: "preparable", freeUsePoolId: uses }] }],
  });

  test.each<[string, (before: PcBuild) => PcBuild, string[]]>([
    ["levelling up with the class's rules", before => acquire(wizard, { ...before, classes: [{ ...before.classes[0], level: 4 }], levels: classRecords({ id: ID, level: 4 }) }, { classId: ID }).build, ["slot:1", "own"]],
    ["refreshing the class", before => refreshPcOrigin(before, `class:${ID}`, wizard)!, ["slot:1", "own"]],
    ["removing the class", before => detachRemovedClasses(before, { ...before, classes: [], levels: [] }, entity), ["own"]],
  ])("%s leaves a valid build with the links that still work", (_, change, links) => {
    expect(validatePcBuild(build)).toEqual([]);
    const after = change(build);
    expect(validatePcBuild(after)).toEqual([]);
    expect(after.features[0].poolIds).toEqual(links);
    expect(after.spellSources[0].spells).toEqual([{ id: "shield", name: "Shield", level: 1, availability: "preparable" }]);
  });

  test("refresh takes the catalog capability even after a rename and removes only the lost tracker on revocation", () => {
    const renamed = { ...wizard, name: "Hedge Mage", metadata: { ...wizard.metadata, arcaneRecovery: true } };
    const learned = acquire(renamed, build, { classId: ID }).build;
    const kept = refreshPcOrigin(learned, `class:${ID}`, renamed)!;
    expect(kept.features[0].poolIds).toEqual([uses, "slot:1", "own"]);
    expect(kept.spellSources[0].spells[0].freeUsePoolId).toBe(uses);
    const lost = refreshPcOrigin(kept, `class:${ID}`, wizard)!;
    expect(lost.features[0].poolIds).toEqual(["slot:1", "own"]);
    expect(lost.spellSources[0].spells[0].freeUsePoolId).toBeUndefined();
  });

  test("a link that was already broken is left for validation to refuse", () => {
    const broken = { ...build, features: [{ ...build.features[0], poolIds: ["slot:9" as const] }] };
    expect(validatePcBuild(refreshPcOrigin(broken, `class:${ID}`, wizard)!)).toContainEqual(expect.objectContaining({ field: "features.poolIds" }));
  });
});

describe("a background's custom parts (O6, O7)", () => {
  const initiate = option(41, "feat", "Magic Initiate (Wizard)", { families: ["O"] });
  const sage = option(40, "background", "Sage", {
    metadata: { proficiencies: [
      { kind: "skill", value: "arcana", label: "Arcana" }, { kind: "skill", value: "history", label: "History" }, { kind: "tool", value: "calligraphers", label: "Calligrapher's Supplies" },
    ] },
    choices: [{ kind: "weightedAbility", key: "abilities", label: "Ability Scores", distributions: [[2, 1], [1, 1, 1]],
      values: [{ value: "con", label: "Constitution" }, { value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }] }],
    references: [{ relation: "grant", option: initiate }],
  });
  const BASE = entity.abilityScores;
  const held = (patch: Partial<PcBuild["background"] & object> = {}): PcBuild =>
    withClass(classOf(), { background: { name: "Sage", catalogId: 40, catalogRevision: 1, ...patch, choices: [] } });
  const feat: PcFeature = { id: "feature-alert" as PcFeatureId, name: "Alert", source: { name: "Alert", catalogId: 50 }, category: "feat", choices: [], paragraphs: [] };

  test("each custom part leaves the standard part it replaces out of the plan and out of the choices", () => {
    const build = held({ custom: { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }], feat: feat.id, skills: ["stealth", "athletics"], tools: ["Thieves' Tools"] } });
    const input = { build: { ...build, features: [feat] }, entity, characterLevel: 3 };
    const kinds = resolveAcquirePlan(sage, input).lines.map(line => `${line.kind}:${line.label}`);
    expect(kinds.some(kind => kind.startsWith("abilityIncrease"))).toBe(false);
    expect(kinds.some(kind => kind.startsWith("skill"))).toBe(false);
    expect(kinds.some(kind => kind.includes("Calligrapher"))).toBe(false);
    expect(kinds.some(kind => kind.includes("Magic Initiate"))).toBe(false);
    expect(pcAcquireChoices(sage, input).map(choice => choice.key)).not.toContain("abilities");
    // Without custom parts the same plan has them all.
    const standard = resolveAcquirePlan(sage, { build: held(), entity, characterLevel: 3 }).lines.map(line => line.kind);
    expect(standard).toEqual(expect.arrayContaining(["skill", "training", "feature"]));
    expect(pcAcquireChoices(sage, { build: held(), characterLevel: 3 }).map(choice => choice.key)).toContain("abilities");
  });

  test("a Compendium update keeps the background's custom parts, so the plan still leaves the replaced parts out (p4e-R1)", () => {
    const custom = { abilities: [{ ability: "str" as const, amount: 2 as const }, { ability: "dex" as const, amount: 1 as const }], feat: feat.id, skills: ["stealth" as const, "athletics" as const], tools: ["Thieves' Tools"] };
    const build: PcBuild = { ...held({ custom }), features: [feat] };
    const refreshed = refreshPcOrigin(build, "background", { ...sage, revision: 2 })!;
    expect(refreshed.background).toEqual({ name: "Sage", book: sage.source, catalogId: 40, catalogRevision: 2, custom, choices: [] });
    const input = { build: refreshed, entity, characterLevel: 3 };
    const kinds = resolveAcquirePlan(sage, input).lines.map(line => line.kind);
    expect(kinds).not.toEqual(expect.arrayContaining(["abilityIncrease"]));
    expect(kinds).not.toEqual(expect.arrayContaining(["skill"]));
    expect(resolveAcquirePlan(sage, input).lines.some(line => line.label.includes("Magic Initiate"))).toBe(false);
    expect(pcAcquireChoices(sage, input).map(choice => choice.key)).not.toContain("abilities");
  });

  test("Any ability on a held background takes its standard increases and their marks off, and adds the custom ones once", () => {
    const stored = held({ applied: ["choice.abilities.int", "choice.abilities.wis"] });
    const scores = { ...BASE, int: BASE.int + 2, wis: BASE.wis + 1 };
    const next = held({ applied: stored.background?.applied, custom: { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] } });
    const result = applyPcBackgroundCustom(stored, next, { ...entity, abilityScores: scores }, sage);
    expect(result.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 2, dex: BASE.dex + 1 });
    expect(result.build.background?.applied).toBeUndefined();

    // An unrelated save of the same build counts nothing again.
    const again = applyPcBackgroundCustom(result.build, result.build, result.entity, sage);
    expect(again.entity.abilityScores).toEqual(result.entity.abilityScores);
    // Moving the increases counts only the difference; removing them takes exactly them off.
    const moved = applyPcBackgroundCustom(result.build, held({ custom: { abilities: [{ ability: "str", amount: 1 }, { ability: "con", amount: 1 }, { ability: "cha", amount: 1 }] } }), result.entity, sage);
    expect(moved.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 1, con: BASE.con + 1, cha: BASE.cha + 1 });
    const reset = applyPcBackgroundCustom(moved.build, held(), moved.entity, sage);
    expect(reset.entity.abilityScores).toEqual(BASE);
  });

  test("Other proficiencies on a held background swaps its skills and tool for the custom ones", () => {
    const stored: PcBuild = { ...held(), skills: { arcana: { rank: "proficient" }, history: { rank: "proficient" } }, training: { ...held().training, tools: ["Calligrapher's Supplies"] } };
    const next: PcBuild = { ...stored, background: { ...stored.background!, custom: { skills: ["stealth", "athletics"], tools: ["Thieves' Tools"] } } };
    const { build } = applyPcBackgroundCustom(stored, next, entity, sage);
    const proficient = Object.entries(build.skills).filter(([, value]) => value?.rank === "proficient").map(([skill]) => skill).sort();
    expect(proficient).toEqual(["athletics", "stealth"]);
    expect(build.training.tools).toEqual(["Thieves' Tools"]);
  });

  test("Another feat on a held background takes the copy of its granted feat away; a replaced custom feat goes", () => {
    const copy: PcFeature = { id: "feature-initiate" as PcFeatureId, name: "Magic Initiate (Wizard)", source: { name: "Magic Initiate (Wizard)", catalogId: 41 }, category: "feat", choices: [], paragraphs: [] };
    const stored: PcBuild = { ...held(), features: [copy] };
    const next: PcBuild = { ...held({ custom: { feat: feat.id } }), features: [copy, feat] };
    const { build } = applyPcBackgroundCustom(stored, next, entity, sage);
    expect(build.features.map(entry => entry.name)).toEqual(["Alert"]);
    const other: PcFeature = { ...feat, id: "feature-lucky" as PcFeatureId, name: "Lucky" };
    const swapped = applyPcBackgroundCustom(build, { ...held({ custom: { feat: other.id } }), features: [...build.features, other] }, entity, sage);
    expect(swapped.build.features.map(entry => entry.name)).toEqual(["Lucky"]);
  });

  test("p4e-R3: a part that goes leaves what another held source gives: a class's fixed tool, a feat's pick, a class choice that needs it", () => {
    const thieves = { kind: "tool" as const, value: "thieves", label: "Thieves' Tools" };
    const rogue = option(10, "class", "Rogue", {
      metadata: { startingProficiencies: [thieves] },
      choices: [{ kind: "skill", key: "skills", label: "Skills", count: 2, values: [{ value: "stealth", label: "Stealth" }, { value: "acrobatics", label: "Acrobatics" }, { value: "deception", label: "Deception" }] }],
    });
    const criminal = option(42, "background", "Criminal", { metadata: { proficiencies: [{ kind: "skill", value: "stealth", label: "Stealth" }, { kind: "skill", value: "perception", label: "Perception" }, thieves] } });
    const skilled = option(51, "feat", "Skilled", { choices: [{ kind: "skill", key: "pick", label: "Skill", count: 1, values: [] }] });
    const pick: PcFeature = { ...feat, id: "feature-skilled" as PcFeatureId, name: "Skilled", source: { name: "Skilled", catalogId: 51 }, choices: [{ key: "pick", selections: [{ key: "history", label: "History" }] }] };
    // Rogue's two picks were Stealth and Acrobatics; Criminal gave Perception (and Stealth again); the feat gave History.
    const stored: PcBuild = {
      ...withClass(classOf({ level: 1 }), { startingClassId: ID, background: { name: "Criminal", catalogId: 42, choices: [] } }), features: [pick],
      skills: { stealth: { rank: "proficient" }, acrobatics: { rank: "proficient" }, perception: { rank: "proficient" }, history: { rank: "proficient" } },
      training: { ...withClass().training, tools: ["Thieves' Tools"] },
    };
    const others = pcOtherGrants(stored, new Map([[10, rogue], [51, skilled]]));
    const next: PcBuild = { ...stored, background: { ...stored.background!, custom: { skills: ["athletics", "history"], tools: ["Navigator's Tools"] } } };
    const { build } = applyPcBackgroundCustom(stored, next, entity, criminal, others);
    const proficient = Object.entries(build.skills).filter(([, value]) => value?.rank === "proficient").map(([skill]) => skill).sort();
    // Stealth stays for the Rogue's choice (only Acrobatics is left of its list); Perception goes; History stays for the feat.
    expect(proficient).toEqual(["acrobatics", "athletics", "history", "stealth"]);
    expect(build.training.tools).toEqual(["Thieves' Tools", "Navigator's Tools"]);
    // Taking the custom part away again leaves History, which the feat gives.
    const reset = applyPcBackgroundCustom(build, { ...build, background: { name: "Criminal", catalogId: 42, choices: [] } }, entity, criminal, pcOtherGrants(build, new Map([[10, rogue], [51, skilled]])));
    expect(reset.build.skills.history?.rank).toBe("proficient");
    expect(reset.build.skills.athletics?.rank).toBe("none");
    expect(reset.build.training.tools).toEqual(["Thieves' Tools"]);
  });

  test("p4e-R4: a later save of the same custom parts does not bring back a skill or tool the player took away", () => {
    const stored: PcBuild = { ...held({ custom: { skills: ["stealth", "athletics"], tools: ["Thieves' Tools"] } }), skills: { athletics: { rank: "proficient" } } };
    const { build } = applyPcBackgroundCustom(stored, stored, entity, sage);
    expect(build.skills.stealth?.rank ?? "none").toBe("none");
    expect(build.training.tools).toEqual([]);
  });

  test("a typed background's parts go when they are taken away, and the scores lose exactly its increases", () => {
    const typed: PcBuild = {
      ...withClass(classOf(), { background: { name: "Lamplighter", custom: { abilities: [{ ability: "str", amount: 1 }, { ability: "con", amount: 1 }, { ability: "cha", amount: 1 }], skills: ["history"], tools: ["Lamp oil kit"] } } }),
      skills: { history: { rank: "proficient" } },
    };
    const added = applyPcBackgroundCustom(null, typed, entity);
    expect(added.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 1, con: BASE.con + 1, cha: BASE.cha + 1 });
    expect(added.build.training.tools).toContain("Lamp oil kit");
    const gone = withoutPcBackgroundCustom(added.build, added.entity);
    expect(gone.entity.abilityScores).toEqual(BASE);
    expect(gone.build.skills.history?.rank ?? "none").toBe("none");
    expect(gone.build.training.tools).not.toContain("Lamp oil kit");
  });
});

describe("species and lineage walking speed marks (P8-speed)", () => {
  const dragonborn = option(61, "species", "Dragonborn", { metadata: { speeds: { walk: 30 }, senses: { darkvision: 60 } } });
  const dwarf = option(62, "species", "Dwarf", { metadata: { speeds: { walk: 25 } } });
  const elf = option(63, "species", "Elf", { metadata: { speeds: { walk: 30 }, senses: { darkvision: 60 } } });
  const darkvision = expect.stringMatching(/^trait\..*darkvision/);
  const woodElf = option(64, "lineage", "Elf – Wood Elf Lineage", { metadata: { speeds: { walk: 35 } } });

  test("applying a species' walking speed records speed.walk.<distance> and stops re-offering it when walk is raised to 40", () => {
    const start: PcBuild = { ...initialPcBuild(entity), species: { name: "Dragonborn", catalogId: dragonborn.id, choices: [] } };
    const first = acquire(dragonborn, start, { entity: { ...entity, speeds: { walk: 25 } }, characterLevel: 1 });
    expect(first.entity.speeds.walk).toBe(30);
    expect(first.build.species?.applied).toEqual(["speed.walk.30", darkvision]);

    const raised = { ...entity, speeds: { walk: 40 } };
    expect(fresh(dragonborn, first.build, { entity: raised, characterLevel: 1 }).filter(line => line.kind === "speed")).toEqual([]);
  });

  test("a held species with its mark and a walking speed raised to 40 offers no walk line", () => {
    const held: PcBuild = { ...initialPcBuild(entity), species: { name: "Dragonborn", catalogId: dragonborn.id, choices: [], applied: ["speed.walk.30"] } };
    const raised = { ...entity, speeds: { walk: 40 } };
    const walkLine = resolveAcquirePlan(dragonborn, { build: held, entity: raised, characterLevel: 1 }).lines.find(line => line.kind === "speed");
    expect(walkLine?.alreadyPresent).toBe(true);
  });

  test("a slower species sets the walking speed on the first acquire and marks it so a second plan offers nothing", () => {
    const start: PcBuild = { ...initialPcBuild(entity), species: { name: "Dwarf", catalogId: dwarf.id, choices: [] } };
    const first = acquire(dwarf, start, { characterLevel: 1 });
    expect(first.entity.speeds.walk).toBe(25);
    expect(first.build.species?.applied).toEqual(["speed.walk.25"]);
    expect(fresh(dwarf, first.build, { entity: first.entity, characterLevel: 1 })).toEqual([]);
  });

  test("a Compendium update that changes a species' walking speed offers the new speed once", () => {
    const held: PcBuild = { ...initialPcBuild(entity), species: { name: "Dragonborn", catalogId: dragonborn.id, choices: [], applied: ["speed.walk.30"] } };
    const updated = { ...dragonborn, metadata: { ...dragonborn.metadata, speeds: { walk: 35 } } };
    const plan = fresh(updated, held, { entity: { ...entity, speeds: { walk: 40 } }, characterLevel: 1 });
    expect(plan.find(line => line.kind === "speed")).toMatchObject({ label: "Walk speed 35 ft.", apply: { kind: "speed", mode: "walk", distance: 35 } });
    const next = acquire(updated, held, { entity: { ...entity, speeds: { walk: 40 } }, characterLevel: 1 });
    expect(next.entity.speeds.walk).toBe(35);
    expect(next.build.species?.applied).toContain("speed.walk.35");
    expect(fresh(updated, next.build, { entity: { ...entity, speeds: { walk: 45 } }, characterLevel: 1 }).filter(line => line.kind === "speed")).toEqual([]);
  });

  test("a lineage that changes walking speed marks its own feature source so neither species nor lineage re-offers walk after raising it", () => {
    const withElf = acquire(elf, { ...initialPcBuild(entity), species: { name: "Elf", catalogId: elf.id, choices: [], applied: ["speed.walk.30"] } }, { characterLevel: 1 });
    const withWoodElf = acquire(woodElf, withElf.build, { entity: withElf.entity, characterLevel: 1 });
    expect(withWoodElf.entity.speeds.walk).toBe(35);
    expect(withWoodElf.build.species?.applied).toEqual(["speed.walk.30", darkvision]);
    const lineageFeature = withWoodElf.build.features.find(feature => feature.source.catalogId === woodElf.id);
    expect(lineageFeature?.source.applied).toEqual(["speed.walk.35"]);

    const raised = { ...withWoodElf.entity, speeds: { walk: 45 } };
    expect(fresh(elf, withWoodElf.build, { entity: raised, characterLevel: 1 }).filter(line => line.kind === "speed")).toEqual([]);
    expect(fresh(woodElf, withWoodElf.build, { entity: raised, characterLevel: 1 }).filter(line => line.kind === "speed")).toEqual([]);
  });

  test("R2: accepting a changed walking speed replaces only that owner's prior walk mark, so 30 -> 35 -> 30 offers 30 again while keeping other marks and owners", () => {
    const lineageFeature: PcFeature = {
      id: "feature-lineage" as PcFeatureId,
      name: woodElf.name,
      source: { name: woodElf.name, catalogId: woodElf.id, applied: ["speed.walk.35"] },
      category: "species",
      choices: [],
      paragraphs: [],
    };
    const start: PcBuild = {
      ...initialPcBuild(entity),
      species: { name: dragonborn.name, catalogId: dragonborn.id, choices: [], applied: ["fixed.str", "choice.lang.draconic", "speed.walk.30"] },
      features: [lineageFeature],
    };

    const faster = { ...dragonborn, metadata: { ...dragonborn.metadata, speeds: { walk: 35 } } };
    const refreshedFast = refreshPcOrigin(start, "species", faster)!;
    expect(refreshedFast).toBeDefined();
    expect(fresh(faster, refreshedFast, { entity, characterLevel: 1 }).find(line => line.kind === "speed")).toMatchObject({
      label: "Walk speed 35 ft.", apply: { kind: "speed", mode: "walk", distance: 35 },
    });
    const acceptedFast = acquire(faster, refreshedFast, { entity, characterLevel: 1 });
    expect(acceptedFast.entity.speeds.walk).toBe(35);
    expect(acceptedFast.build.species?.applied).toEqual(["fixed.str", "choice.lang.draconic", "speed.walk.35", darkvision]);
    expect(acceptedFast.build.features[0]?.source.applied).toEqual(["speed.walk.35"]);

    const reverted = { ...dragonborn, metadata: { ...dragonborn.metadata, speeds: { walk: 30 } } };
    const refreshedBack = refreshPcOrigin(acceptedFast.build, "species", reverted)!;
    expect(refreshedBack).toBeDefined();
    expect(fresh(reverted, refreshedBack, { entity: acceptedFast.entity, characterLevel: 1 }).find(line => line.kind === "speed")).toMatchObject({
      label: "Walk speed 30 ft.", apply: { kind: "speed", mode: "walk", distance: 30 },
    });
    const acceptedBack = acquire(reverted, refreshedBack, { entity: acceptedFast.entity, characterLevel: 1 });
    expect(acceptedBack.entity.speeds.walk).toBe(30);
    expect(acceptedBack.build.species?.applied).toEqual(["fixed.str", "choice.lang.draconic", darkvision, "speed.walk.30"]);
    expect(acceptedBack.build.features[0]?.source.applied).toEqual(["speed.walk.35"]);
  });

  test("R2: declining a refreshed walking speed change keeps the last accepted walk mark intact", () => {
    const start: PcBuild = {
      ...initialPcBuild(entity),
      species: { name: dragonborn.name, catalogId: dragonborn.id, choices: [], applied: ["fixed.str", "speed.walk.30"] },
    };
    const faster = { ...dragonborn, metadata: { ...dragonborn.metadata, speeds: { walk: 35 } } };
    const refreshed = refreshPcOrigin(start, "species", faster)!;
    expect(refreshed).toBeDefined();
    const declined = applyAcquireLines(
      faster,
      { build: refreshed, entity, characterLevel: 1 },
      [],
      { options: new Map(), spells: new Map(), newId: prefix => `${prefix}-1` },
    );
    expect(declined.entity.speeds.walk).toBe(30);
    expect(declined.build.species?.applied).toEqual(["fixed.str", "speed.walk.30"]);
    expect(fresh(faster, declined.build, { entity: declined.entity, characterLevel: 1 }).find(line => line.kind === "speed")).toMatchObject({
      apply: { kind: "speed", mode: "walk", distance: 35 },
    });
    expect(fresh(dragonborn, declined.build, { entity: declined.entity, characterLevel: 1 }).filter(line => line.kind === "speed")).toEqual([]);
  });

  test("R2: replacing a lineage's walking speed mark preserves the species' walk mark and the lineage's other marks", () => {
    const withElf = acquire(elf, { ...initialPcBuild(entity), species: { name: elf.name, catalogId: elf.id, choices: [], applied: ["speed.walk.30"] } }, { characterLevel: 1 });
    const withWoodElf = acquire(woodElf, withElf.build, { entity: withElf.entity, characterLevel: 1 });
    const lineageId = withWoodElf.build.features.find(feature => feature.source.catalogId === woodElf.id)!.id;
    const withExtraMark: PcBuild = {
      ...withWoodElf.build,
      features: withWoodElf.build.features.map(feature => feature.id === lineageId
        ? { ...feature, source: { ...feature.source, applied: ["fixed.wis", ...feature.source.applied ?? []] } }
        : feature),
    };

    const fasterLineage = { ...woodElf, metadata: { ...woodElf.metadata, speeds: { walk: 40 } } };
    const refreshedFast = refreshPcOrigin(withExtraMark, `feature:${lineageId}`, fasterLineage)!;
    const acceptedFast = acquire(fasterLineage, refreshedFast, { entity: withWoodElf.entity, characterLevel: 1 });
    expect(acceptedFast.entity.speeds.walk).toBe(40);
    expect(acceptedFast.build.species?.applied).toEqual(["speed.walk.30", darkvision]);
    expect(acceptedFast.build.features.find(feature => feature.id === lineageId)?.source.applied).toEqual(["fixed.wis", "speed.walk.40"]);

    const refreshedBack = refreshPcOrigin(acceptedFast.build, `feature:${lineageId}`, woodElf)!;
    expect(fresh(woodElf, refreshedBack, { entity: acceptedFast.entity, characterLevel: 1 }).find(line => line.kind === "speed")).toMatchObject({
      apply: { kind: "speed", mode: "walk", distance: 35 },
    });
  });

  test("R1: an unmarked species or a catalog change matching current walking speed counts as already present", () => {
    const unmarked: PcBuild = { ...initialPcBuild(entity), species: { name: dragonborn.name, catalogId: dragonborn.id, choices: [] } };
    const equalLine = resolveAcquirePlan(dragonborn, { build: unmarked, entity, characterLevel: 1 }).lines.find(line => line.kind === "speed");
    expect(equalLine?.alreadyPresent).toBe(true);

    const held30: PcBuild = { ...initialPcBuild(entity), species: { name: dragonborn.name, catalogId: dragonborn.id, choices: [], applied: ["speed.walk.30"] } };
    const updated35 = { ...dragonborn, metadata: { ...dragonborn.metadata, speeds: { walk: 35 } } };
    const raised35 = { ...entity, speeds: { walk: 35 } };
    const matchingUpdate = resolveAcquirePlan(updated35, { build: held30, entity: raised35, characterLevel: 1 }).lines.find(line => line.kind === "speed");
    expect(matchingUpdate?.alreadyPresent).toBe(true);
  });

  test("R1: creating a lineage feature through acquire marks an equal walking speed without a speed line, and leaves a differing speed unmarked", () => {
    const featureLine = resolveAcquirePlan(woodElf, { build: initialPcBuild(entity), entity: { ...entity, speeds: { walk: 35 } }, characterLevel: 1 })
      .lines.find(line => line.kind === "feature");
    expect(featureLine).toBeDefined();
    const equal = applyAcquireLines(
      woodElf,
      { build: initialPcBuild(entity), entity: { ...entity, speeds: { walk: 35 } }, characterLevel: 1 },
      [featureLine!],
      { options: new Map([[woodElf.id, woodElf]]), spells: new Map(), newId: prefix => `${prefix}-1` },
    );
    expect(equal.build.features[0]?.source.applied).toEqual(["speed.walk.35"]);
    expect(fresh(woodElf, equal.build, { entity: { ...entity, speeds: { walk: 45 } }, characterLevel: 1 }).filter(line => line.kind === "speed")).toEqual([]);

    const differing = applyAcquireLines(
      woodElf,
      { build: initialPcBuild(entity), entity, characterLevel: 1 },
      [featureLine!],
      { options: new Map([[woodElf.id, woodElf]]), spells: new Map(), newId: prefix => `${prefix}-2` },
    );
    expect(differing.build.features[0]?.source.applied).toBeUndefined();
    expect(fresh(woodElf, differing.build, { entity, characterLevel: 1 }).find(line => line.kind === "speed")).toMatchObject({
      apply: { kind: "speed", mode: "walk", distance: 35 },
    });
  });
});

test("editing two answers together keeps each copy with its choice, even when one has custom text", () => {
  const [x, y, z] = ["Lucky", "Skilled", "Alert"].map((name, i) => option(501 + i, "feat", name));
  const options = new Map([x, y, z].map(target => [target.id, target]));
  const owner = option(10, "class", "Runeguard", { choices: ["first", "second"].map((key, i) => ({
    kind: "feat", key, label: key, count: i + 1, filter: { families: [] },
  })) });
  const answer = (key: string, ...targets: PcCatalogOptionDetail[]) => ({
    key, selections: targets.map(({ id, name }) => ({ key: `new-${id}`, label: name, catalogId: id })),
  });
  let nextId = 0;
  const take = (before: PcBuild, ...selections: PcFeatureChoice[]) => {
    const ref = `class:${ID}` as const;
    const state = pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(before, ref, selections), entity }, ref, owner, new Map(), { answers: selections, options });
    const context = { ...state, classId: ID, characterLevel: 3, selections };
    return applyAcquireLines(owner, context, resolveAcquirePlan(owner, context).lines, {
      options, spells: new Map(), newId: prefix => `${prefix}-${++nextId}`,
    }).build;
  };
  const before = take(withClass(), answer("first", y), answer("second", x));
  const original = before.features.find(feature => feature.source.catalogId === x.id)!;
  const custom = { ...original, sourceParagraphs: original.paragraphs, paragraphs: ["My luck."] };
  const both = take({ ...before, features: before.features.map(feature => feature === original ? custom : feature) },
    answer("first", x), answer("second", x, z));
  const copies = both.features.filter(feature => feature.source.catalogId === x.id);
  expect(copies).toMatchObject([custom, { from: { ref: `class:${ID}`, choice: "first" }, paragraphs: original.paragraphs }]);
  const replaced = take(both, answer("second", y, z));
  expect(replaced.features.filter(feature => feature.source.catalogId === x.id)).toEqual([{ ...custom, from: undefined }, copies[1]]);
  const retained = both.features.find(feature => feature.source.catalogId === z.id)!;
  expect(replaced.features).toContainEqual(retained);
});

// 05-R4/R5: an owner's progression picks stay its live family, less the optional features it grants outright (the 2014
// Way of the Four Elements' Elemental Attunement). Only visible grants of the pick's families count, and only for its
// progression picks.
describe("what an owner's progression picks leave out (05)", () => {
  const discipline = (id: number, name: string, families = ["ED"]) => option(id, "optionalFeature", name, { families });
  const attunement = discipline(901, "Elemental Attunement");
  const tradition = (references: PcCatalogReference[]) => option(900, "subclass", "Way of the Four Elements", { references });
  const pickAt = (level: number, families = ["ED"]) =>
    ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families }, level });
  const granted = { relation: "grant" as const, option: attunement, level: 3 };

  test.each([3, 6, 11, 17])("the level-%i pick leaves out the granted Elemental Attunement, before and after the grant's level", level => {
    expect([...pcProgressionGrantIds(tradition([granted]), pickAt(level))]).toEqual([901]);
  });

  test.each<[string, PcCatalogReference[], Parameters<typeof pcProgressionGrantIds>[1]]>([
    ["a hidden grant, which the read must not name", [{ ...granted, option: { ...attunement, hidden: true } }], pickAt(3)],
    ["a missing grant (no link)", [], pickAt(3)],
    ["a grant of another family", [{ ...granted, option: discipline(902, "Parry", ["MV:B"]) }], pickAt(3)],
    ["a discipline the owner only links or offers", [{ relation: "feature", option: attunement }, { relation: "mention", option: attunement }], pickAt(3)],
    ["a choice that is not a progression pick", [granted], { ...pickAt(3), key: "options-2" }],
    ["a feat progression", [granted], { kind: "feat", key: "featProgression-1-4", label: "Feats", count: 1, filter: { families: ["ED"] } }],
  ])("nothing is left out for %s", (_, references, choice) => {
    expect([...pcProgressionGrantIds(tradition(references), choice)]).toEqual([]);
  });
});

// 05-R4 final ruling (design §1): an explicit refresh to a version that grants a formerly picked discipline outright keeps the
// picked feature once as the grant, drops only that answer (reported), and reopens the free pick.
describe("refreshing a subclass that now grants a held pick (05-R4)", () => {
  const discipline = (id: number, name: string, families = ["ED"]) => option(id, "optionalFeature", name, { families });
  const [attunement, whip, fangs] = [discipline(901, "Elemental Attunement"), discipline(902, "Water Whip"), discipline(903, "Fangs of the Fire Snake")];
  const pickAt = (level: number) =>
    ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] }, level });
  const tradition = (revision: number, references: PcCatalogReference[] = []) =>
    option(900, "subclass", "Way of the Four Elements", { revision, references, choices: [pickAt(3), pickAt(6)] });
  const granted = (level = 3, target = attunement): PcCatalogReference => ({ relation: "grant", option: target, level });
  const SUB = `subclass:${ID}` as const;
  const answer = (level: number, target: PcCatalogOptionDetail, key = `new-${target.id}`) =>
    ({ key: `optionalfeatureProgression-1-${level}`, selections: [{ key, label: target.name, catalogId: target.id }] });
  const picked = (id: string, target: PcCatalogOptionDetail, level: number, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: id as PcFeatureId, name: target.name, source: { name: target.name, catalogId: target.id, catalogRevision: 1 }, category: "class",
    level, classId: ID, acquiredAtLevel: level, from: { ref: SUB, choice: `optionalfeatureProgression-1-${level}` }, choices: [], paragraphs: [`${target.name}.`], ...patch,
  });
  /** Monk 6 on revision 1, with Attunement picked at 3 (renamed and annotated by the player) and Water Whip at 6. */
  const monk = (patch: Partial<PcClass> = {}, features: PcFeature[] = []): PcBuild => withClass(classOf({
    level: 6, subclass: { name: "Way of the Four Elements", catalogId: 900, catalogRevision: 1, choices: [answer(3, attunement), answer(6, whip)] }, ...patch,
  }), { features: [
    ...features, picked("f-att", attunement, 3, { name: "Wind and Wave", paragraphs: ["My own notes."], poolIds: [] }), picked("f-whip", whip, 6),
  ] });
  const plain = (build: PcBuild) => build.features.map(feature => [feature.id, feature.name, feature.level, feature.from?.choice ?? "grant"]);

  test("the picked feature stays once as the grant with its identity and edits; only its answer goes and the free pick reopens", () => {
    const before = monk();
    const next = tradition(2, [granted()]);
    expect(pcPicksNowGranted(before, SUB, next)).toEqual([{
      choiceKey: "optionalfeatureProgression-1-3", selection: answer(3, attunement).selections[0], featureId: "f-att", level: 3,
      message: "Elemental Disciplines: Way of the Four Elements now grants Elemental Attunement, which stays as that grant and no longer counts as a pick. Choose another.",
    }]);
    const after = refreshPcOrigin(before, SUB, next)!;
    expect(after.classes[0].subclass).toMatchObject({ catalogRevision: 2, choices: [answer(6, whip)] });
    expect(plain(after)).toEqual([["f-att", "Wind and Wave", 3, "grant"], ["f-whip", "Water Whip", 6, "optionalfeatureProgression-1-6"]]);
    expect(after.features[0]).toEqual({ ...before.features[0], from: undefined });
    expect(after.features[0]).not.toHaveProperty("from");

    // The plan holds the grant (no second copy) and asks the level-3 pick again, without Attunement.
    const lines = resolveAcquirePlan(next, { build: after, entity, classId: ID, characterLevel: 6, selections: after.classes[0].subclass?.choices }).lines;
    expect(lines.find(line => line.key === "900:feature:901")).toMatchObject({ alreadyPresent: true, level: 3 });
    expect(lines.filter(line => line.apply?.kind === "feature" && !line.alreadyPresent)).toEqual([]);
    expect(lines.find(line => line.key === "900:feature:choice.optionalfeatureProgression-1-3")).toMatchObject({ unticked: "choice" });
    expect(lines.find(line => line.key === "900:feature:choice.optionalfeatureProgression-1-6")).toBeUndefined();

    // A repeat refresh finds nothing more to do and adds nothing.
    expect(pcPicksNowGranted(after, SUB, next)).toEqual([]);
    expect(refreshPcOrigin(after, SUB, next)).toEqual(after);

    // A different discipline then answers level 3 as a pick of its own.
    const answered = acquireWith(next, pcWithOriginAnswers(after, SUB, [answer(3, fangs)]), [fangs, attunement, whip]);
    expect(plain(answered)).toEqual([["f-att", "Wind and Wave", 3, "grant"], ["f-whip", "Water Whip", 6, "optionalfeatureProgression-1-6"],
      [expect.any(String), "Fangs of the Fire Snake", 3, "optionalfeatureProgression-1-3"]]);
  });

  test("another answer in the same choice stays, and the class's own same-keyed pick and an independent copy are untouched", () => {
    const own = picked("f-own", attunement, 3, { from: { ref: `class:${ID}`, choice: "optionalfeatureProgression-1-3" } });
    const loose = { ...picked("f-loose", attunement, 3), from: undefined, classId: undefined };
    const before = monk({
      origin: { name: "Monk", catalogId: 10, choices: [answer(3, attunement, "own")] },
      subclass: { name: "Way of the Four Elements", catalogId: 900, catalogRevision: 1, choices: [
        { key: "optionalfeatureProgression-1-3", selections: [answer(3, fangs).selections[0], answer(3, attunement).selections[0]] }, answer(6, whip)] },
    }, [own, loose, picked("f-fangs", fangs, 3)]);
    const after = refreshPcOrigin(before, SUB, { ...tradition(2, [granted()]), choices: [{ ...pickAt(3), count: 2 }, pickAt(6)] })!;
    expect(after.classes[0].subclass?.choices).toEqual([{ key: "optionalfeatureProgression-1-3", selections: [answer(3, fangs).selections[0]] }, answer(6, whip)]);
    expect(after.classes[0].origin.choices).toEqual([answer(3, attunement, "own")]);
    // The class's own pick and the independent copy come first, so a match by catalog ID alone would take one of them.
    expect(plain(after)).toEqual([["f-own", "Elemental Attunement", 3, "optionalfeatureProgression-1-3"], ["f-loose", "Elemental Attunement", 3, "grant"],
      ["f-fangs", "Fangs of the Fire Snake", 3, "optionalfeatureProgression-1-3"],
      ["f-att", "Wind and Wave", 3, "grant"], ["f-whip", "Water Whip", 6, "optionalfeatureProgression-1-6"]]);
    expect(after.features.find(feature => feature.id === "f-loose")).toEqual(loose);
  });

  test.each<[string, PcCatalogReference[], Partial<PcClass>?]>([
    ["a hidden grant", [{ ...granted(), option: { ...attunement, hidden: true } }]],
    ["no grant (a missing target)", []],
    ["a grant the class has not reached", [granted(11)]],
    ["a grant of another family", [granted(3, discipline(901, "Elemental Attunement", ["MV:B"]))]],
    ["another option of the same name", [granted(3, discipline(950, "Elemental Attunement"))]],
    ["a feature link only", [{ relation: "feature", option: attunement, level: 3 }]],
  ])("%s keeps the pick and its answer", (_, references) => {
    const before = monk();
    expect(pcPicksNowGranted(before, SUB, tradition(2, references))).toEqual([]);
    const after = refreshPcOrigin(before, SUB, tradition(2, references))!;
    expect(after.classes[0].subclass?.choices).toEqual(before.classes[0].subclass?.choices);
    expect(after.features).toEqual(before.features);
  });

  test("a grant at an earlier level than the pick places the kept feature at the grant's level", () => {
    const after = refreshPcOrigin(monk(), SUB, tradition(2, [granted(3, whip)]))!;
    expect(after.classes[0].subclass?.choices).toEqual([answer(3, attunement)]);
    expect(plain(after)).toEqual([["f-att", "Wind and Wave", 3, "optionalfeatureProgression-1-3"], ["f-whip", "Water Whip", 3, "grant"]]);
  });

  function acquireWith(detail: PcCatalogOptionDetail, build: PcBuild, targets: PcCatalogOptionDetail[]): PcBuild {
    const input = { build, entity, classId: ID, characterLevel: 6, selections: build.classes[0].subclass?.choices };
    const { lines } = resolveAcquirePlan(detail, input);
    let next = 0;
    return applyAcquireLines(detail, input, lines, {
      options: new Map([detail, ...targets].map(entry => [entry.id, entry])), spells: new Map(), newId: prefix => `${prefix}-new-${next += 1}`,
    }).build;
  }
});

// 02 (design §2): each typed value goes to its own destination, only real eligible answers count, and the option keeps
// what the character already had (`prior.`) and which named grant it gave itself (`grant.`).
describe("training by destination (02)", () => {
  const typed = (category: "skill" | "tool" | "language" | "save", key: string, label: string, patch: Partial<PcCatalogValue> = {}): PcCatalogValue =>
    ({ value: `${category}:${key}`, label, category: category === "save" ? "save" : category, ...patch });
  const pick = (key: string, ...values: PcCatalogValue[]): PcFeatureChoice => ({ key, selections: values.map(value => ({ key: value.value, label: value.label })) });
  const arcana = typed("skill", "arcana", "Arcana");
  const lute = typed("tool", "lute", "Lute");
  const elvish = typed("language", "elvish", "Elvish");
  const smith = typed("tool", "smith-s-tools", "Smith's Tools");
  const skilled = option(60, "background", "Wanderer", { choices: [
    { key: "skill-tool-language-1", label: "Choose 3 skill, tool or language proficiencies", kind: "proficiency", count: 3, values: [arcana, lute, elvish, smith] },
  ] });
  const held = (detail: PcCatalogOptionDetail, patch: Partial<PcBuild> = {}, applied?: string[]) =>
    withClass(classOf(), { background: { ...pcBuildOrigin(detail), ...(applied ? { applied } : {}) }, ...patch });

  test("three picks of one mixed choice each go to their own destination", () => {
    const { build } = acquire(skilled, held(skilled), { selections: [pick("skill-tool-language-1", arcana, lute, elvish)] });
    expect(build.skills.arcana).toEqual({ rank: "proficient" });
    expect(build.training.tools).toEqual(["Lute"]);
    expect(build.training.languages).toEqual(["Elvish"]);
    // Another origin's mixed choice offers its skills and its tools to a background's custom parts, each by destination.
    const species = { ...skilled, kind: "species" as const };
    const others = pcOtherGrants(withClass(classOf(), { species: pcBuildOrigin(species) }), new Map([[species.id, species]]));
    expect(others.choices).toEqual([{ skills: ["arcana"], tools: ["Lute", "Smith's Tools"], count: 3 }]);
  });

  test("a fabricated key, a value already held under its untrained rule, and a repeat are not answers", () => {
    const untrained = option(61, "background", "Wanderer", { choices: [{ ...skilled.choices[0], values: [{ ...arcana, eligibility: "untrained" }, lute] } as PcCatalogChoice] });
    const build = held(untrained, { skills: { arcana: { rank: "proficient" } } });
    const { lines } = resolveAcquirePlan(untrained, { build, entity, characterLevel: 3, selections: [{ key: "skill-tool-language-1", selections: [
      { key: "tool:made-up", label: "Made-up Kit" }, { key: arcana.value, label: "Arcana" }, { key: lute.value, label: "Lute" }, { key: lute.value, label: "Lute" },
    ] }] });
    expect(lines.filter(line => line.apply && line.key.includes(":choice.")).map(line => line.label)).toEqual(["Lute"]);
  });

  test("an older untyped saving-throw choice gives a save, never a tool (07-F002)", () => {
    const resilient = option(62, "background", "Steadfast", { choices: [
      { key: "save-1", label: "Choose a saving throw proficiency", kind: "proficiency", count: 1, values: [{ value: "wis", label: "Wisdom" }, { value: "con", label: "Constitution" }] },
    ] });
    const { build } = acquire(resilient, held(resilient), { selections: [{ key: "save-1", selections: [{ key: "wis", label: "Wisdom" }] }] });
    expect(build.saves.wis?.rank).toBe("proficient");
    expect(build.training.tools).toEqual([]);
  });

  test("fixed Expertise grants the proficiency first, then the rank, and raises one already held", () => {
    const terror = option(63, "background", "Dread", { metadata: { proficiencies: [{ kind: "skill", value: "intimidation", label: "Intimidation", rank: "expertise" }] } });
    expect(acquire(terror, held(terror)).build.skills.intimidation).toEqual({ rank: "expertise" });
    expect(acquire(terror, held(terror, { skills: { intimidation: { rank: "proficient" } } })).build.skills.intimidation).toEqual({ rank: "expertise" });
  });

  test("tool Expertise goes to a tool the character is proficient in, and to no other", () => {
    const thieves = typed("tool", "thieves-tools", "Thieves' Tools");
    const expert = option(64, "background", "Burglar", { choices: [
      { key: "expertise-1", label: "Expertise", kind: "expertise", count: 1, values: [thieves, typed("skill", "stealth", "Stealth")] },
    ] });
    const selections = [{ key: "expertise-1", rank: "expertise" as const, selections: [{ key: thieves.value, label: thieves.label }] }];
    const trained = held(expert, { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] } });
    expect(acquire(expert, trained, { selections }).build.toolExpertise).toEqual(["Thieves' Tools"]);
    expect(acquire(expert, held(expert), { selections }).build).not.toHaveProperty("toolExpertise");
    expect(fresh(expert, held(expert), { selections }).filter(line => line.apply)).toEqual([]);
  });

  // The curated 02-R10 shapes as the converter writes them.
  test("Royal Envoy gives Persuasion at Expertise; held already, one other skill instead, and Persuasion still at Expertise", () => {
    const insight = typed("skill", "insight", "Insight", { eligibility: "untrained" });
    const envoy = option(67, "background", "Envoy", {
      metadata: { proficiencies: [{ kind: "skill", value: "persuasion", label: "Persuasion", grantId: "royal-envoy" }, { kind: "skill", value: "persuasion", label: "Persuasion", rank: "expertise" }] },
      choices: [{ key: "skill-instead", label: "Instead", kind: "proficiency", count: 1, substituteFor: "royal-envoy", values: [insight] }],
    });
    expect(acquire(envoy, held(envoy)).build.skills).toEqual({ persuasion: { rank: "expertise" } });
    const { build } = acquire(envoy, held(envoy, { skills: { persuasion: { rank: "proficient" } } }), { selections: [pick("skill-instead", insight)] });
    expect(build.skills).toEqual({ persuasion: { rank: "expertise" }, insight: { rank: "proficient" } });
  });

  test("a ranked skill pick (Blessings of Knowledge) gives the proficiency and then Expertise, held or not", () => {
    const [arcanaExpert, history] = [typed("skill", "arcana", "Arcana", { rank: "expertise" }), typed("skill", "history", "History", { rank: "expertise" })];
    const knowing = option(68, "background", "Knowing", { choices: [{ key: "skill-1", label: "Skills", kind: "skill", count: 2, values: [arcanaExpert, history] }] });
    const { build } = acquire(knowing, held(knowing, { skills: { history: { rank: "proficient" } } }), { selections: [pick("skill-1", arcanaExpert, history)] });
    expect(build.skills).toEqual({ arcana: { rank: "expertise" }, history: { rank: "expertise" } });
  });

  test("PHB Rogue's typed Expertise raises a proficient skill and thieves' tools, and offers only what the character holds", () => {
    const [stealth, thieves] = [typed("skill", "stealth", "Stealth"), typed("tool", "thieves-tools", "Thieves' Tools")];
    const rogue = option(69, "background", "Sneak", { choices: [{ key: "expertise-1", label: "Expertise", kind: "expertise", count: 2, values: [stealth, typed("skill", "arcana", "Arcana"), thieves] }] });
    const trained = held(rogue, { skills: { stealth: { rank: "proficient" } }, training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] } });
    const { build } = acquire(rogue, trained, { selections: [{ key: "expertise-1", rank: "expertise", selections: [{ key: stealth.value, label: "Stealth" }, { key: thieves.value, label: "Thieves' Tools" }] }] });
    expect([build.skills.stealth, build.toolExpertise]).toEqual([{ rank: "expertise" }, ["Thieves' Tools"]]);
    const offered = (from: PcBuild, given?: string[]) => rogue.choices[0].kind === "expertise"
      ? rogue.choices[0].values.filter(value => pcExpertiseOffers(value, pcExpertiseSkills(from), from, given)).map(value => value.value) : [];
    expect(offered(trained)).toEqual(["skill:stealth", "tool:thieves-tools"]);
    expect(offered(held(rogue))).toEqual([]);
    expect(offered(held(rogue), ["Thieves' Tools"])).toEqual(["tool:thieves-tools"]);
  });

  test("thieves' tools already at Expertise are not offered again, unless the answer being edited raised them (09-R5)", () => {
    const thieves = typed("tool", "thieves-tools", "Thieves' Tools");
    const rogue = option(71, "background", "Sneak 2", { choices: [{ key: "expertise-1", label: "Expertise", kind: "expertise", count: 1, values: [thieves] }] });
    const expert = held(rogue, { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] }, toolExpertise: ["Thieves' Tools"] });
    expect(pcExpertiseOffers(thieves, pcExpertiseSkills(expert), expert)).toBe(false);
    expect(pcExpertiseOffers(thieves, pcExpertiseSkills(expert), expert, [], [thieves.value])).toBe(true);
    const trained = held(rogue, { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] } });
    expect(pcExpertiseOffers(thieves, pcExpertiseSkills(trained), trained)).toBe(true);
  });

  test("a typed answer counts real, distinct values before its quota, as the plan and the status do (09-R1)", () => {
    const horns = option(72, "background", "Horns", { choices: [{ key: "tools", label: "Tools", kind: "manual", text: "Two tools.", training: { kind: "tool", count: 2 } }] });
    const lines = (...labels: string[]) => resolveAcquirePlan(horns, {
      build: held(horns), entity, characterLevel: 1, selections: [{ key: "tools", selections: labels.map(label => ({ key: label.toLowerCase(), label })) }],
    }).lines.filter(line => line.kind === "training").map(line => line.label);
    expect(lines("Horn", "horn", "Viol")).toEqual(["Horn", "Viol"]);
    expect(lines("Horn", "Viol", "Lute")).toEqual(["Horn", "Viol"]);
    // The stored marks are read the same way.
    expect(resolveAcquirePlan(horns, { build: held(horns, {}, ["choice.tools.Horn", "choice.tools.horn", "choice.tools.Viol"]), entity, characterLevel: 1 })
      .lines.filter(line => line.kind === "training").map(line => line.label)).toEqual(["Horn", "Viol"]);
  });

  test("a held feature's typed answer closes its question only at its count of real values (09-R6)", () => {
    const kit = option(73, "feat", "Kit", { choices: [{ key: "tools", label: "Tools", kind: "manual", text: "Two tools.", training: { kind: "tool", count: 2 } }, { key: "note", label: "Note", kind: "manual", text: "A note." }] });
    const [tools, note] = kit.choices;
    const featureWith = (choices: PcFeatureChoice[]): PcFeature => ({ id: "feature-kit" as PcFeatureId, name: "Kit", source: { name: "Kit", catalogId: kit.id }, category: "feat", choices, paragraphs: [] });
    const answered = (choices: PcFeatureChoice[], choice: PcCatalogChoice) => {
      const feature = featureWith(choices);
      return pcFeatureChoiceAnswered({ ...held(kit), features: [feature] }, kit, feature, choice);
    };
    expect(answered([], tools)).toBe(false);
    expect(answered([{ key: "tools", selections: [{ key: "horn", label: "Horn" }] }], tools)).toBe(false);
    expect(answered([{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "horn", label: "horn" }] }], tools)).toBe(false);
    expect(answered([{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }], tools)).toBe(true);
    expect(answered([{ key: "tools", selections: [{ key: "manual", label: "Done" }] }], tools)).toBe(false);
    // A plain note is answered by any text.
    expect(answered([{ key: "note", selections: [{ key: "manual", label: "x" }] }], note)).toBe(true);
  });

  test("a typed fallback writes a checked value from the answer or from its stored mark, and nothing for an unknown skill", () => {
    const other = option(65, "background", "Far Traveller", { choices: [
      { key: "language-other", label: "Other language", kind: "manual", text: "One other language.", training: { kind: "language", count: 1 } },
      { key: "skill-other", label: "A skill", kind: "manual", text: "One skill.", training: { kind: "skill", count: 1 } },
    ] });
    const typedLanguage = { key: "language-other", selections: [{ key: "draconic", label: "  Draconic " }] };
    expect(acquire(other, held(other), { selections: [typedLanguage] }).build.training.languages).toEqual(["Draconic"]);
    expect(acquire(other, held(other, {}, ["choice.language-other.Sylvan"])).build.training.languages).toEqual(["Sylvan"]);
    const skill = { key: "skill-other", selections: [{ key: "x", label: "Juggling" }] };
    expect(acquire(other, held(other), { selections: [skill] }).build.skills).toEqual({});
    expect(acquire(other, held(other), { selections: [{ ...skill, selections: [{ key: "x", label: "perception" }] }] }).build.skills.perception).toEqual({ rank: "proficient" });
  });

  describe("a substitute for a named fixed grant", () => {
    const flute = typed("tool", "flute", "Flute");
    const bard = option(66, "background", "Minstrel", {
      metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute", grantId: "lute" }] },
      choices: [{ key: "lute-substitute", label: "Another instrument", kind: "proficiency", count: 1, substituteFor: "lute", values: [lute, flute] }],
    });
    const withLute = (applied?: string[]) => held(bard, { training: { armor: [], weapons: [], tools: ["Lute"], languages: [] } }, applied);

    test("is asked only when the character held the primary before; the option's own grant leaves it closed", () => {
      const first = acquire(bard, held(bard));
      expect(first.build.training.tools).toEqual(["Lute"]);
      expect(first.build.background?.applied).toEqual(["grant.lute=tool:lute"]);
      const again = fresh(bard, first.build, { selections: [pick("lute-substitute", flute)] });
      expect(again.some(line => line.label === "Flute")).toBe(false);
      expect(fresh(bard, withLute(), { selections: [pick("lute-substitute", flute)] }).map(line => line.label)).toContain("Flute");
    });

    test("replays the saved pick whose own training it reads, and judges any other answer", () => {
      const build = held(bard, { training: { armor: [], weapons: [], tools: ["Lute", "Flute"], languages: [] } });
      const saved = [pick("lute-substitute", flute)];
      const lines = (context: Partial<PcAcquireContext>) => resolveAcquirePlan(bard, { build, entity, characterLevel: 3, selections: saved, ...context })
        .lines.filter(line => line.key.includes(":choice."));
      expect(lines({ saved }).map(line => [line.label, line.alreadyPresent])).toEqual([["Flute", true]]);
      // Without the saved answer the flute is already trained, so the slot is open.
      expect(lines({}).map(line => line.apply)).toEqual([undefined]);
      expect(lines({ saved: [pick("lute-substitute", lute)] }).map(line => line.apply)).toEqual([undefined]);
    });

    test("a half answer to two picks stays open, and one saved slot never fills another's", () => {
      const [viol, horn] = [typed("tool", "viol", "Viol"), typed("tool", "horn", "Horn")];
      const pair = option(70, "background", "Troupe", {
        metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute", grantId: "lute" }, { kind: "tool", value: "drum", label: "Drum", grantId: "drum" }] },
        choices: [
          { key: "lute-substitute", label: "For the lute", kind: "proficiency", count: 2, substituteFor: "lute", values: [flute, viol, horn] },
          { key: "drum-substitute", label: "For the drum", kind: "proficiency", count: 1, substituteFor: "drum", values: [flute, viol, horn] },
        ],
      });
      const build = held(pair, { training: { armor: [], weapons: [], tools: ["Lute", "Drum", "Flute", "Viol"], languages: [] } });
      const open = (answers: PcFeatureChoice[]) => resolveAcquirePlan(pair, { build, entity, characterLevel: 3, selections: answers, saved: answers })
        .lines.filter(line => line.key.includes(":choice.") && !line.apply).map(line => line.key.split("choice.")[1]);
      expect(open([pick("lute-substitute", flute)])).toContain("lute-substitute");
      expect(open([pick("lute-substitute", flute, viol), pick("drum-substitute", horn)])).toEqual([]);
      expect(open([pick("lute-substitute", flute, viol), pick("drum-substitute", flute)])).toEqual(["drum-substitute"]);
    });

    test("never offers the primary itself, by identity, whether its value is typed or not", () => {
      const chosen = (detail: PcCatalogOptionDetail) => resolveAcquirePlan(detail, { build: withLute(), entity, characterLevel: 3, selections: [pick("lute-substitute", lute)] })
        .lines.filter(line => line.apply && line.key.includes(":choice."));
      expect(chosen(bard)).toEqual([]);
      expect(chosen({ ...bard, metadata: { proficiencies: [{ kind: "tool", value: "LUTE", label: "Lute", grantId: "lute" }] } })).toEqual([]);
    });

    test("never offers the primary under another label: identity is the stable key (02-R11)", () => {
      const smithing = option(68, "background", "Smith", {
        metadata: { proficiencies: [{ kind: "tool", value: "smith's tools", label: "Smith's Tools", grantId: "smith" }] },
        choices: [{ key: "smith-substitute", label: "Another tool", kind: "proficiency", count: 1, substituteFor: "smith", values: [
          { ...smith, label: "Smithing Kit", eligibility: "untrained" }, { ...lute, eligibility: "untrained" },
        ] }],
      });
      const build = held(smithing, { training: { armor: [], weapons: [], tools: ["Smith's Tools"], languages: [] } });
      const lines = (value: PcCatalogValue) => resolveAcquirePlan(smithing, { build, entity, characterLevel: 3, selections: [pick("smith-substitute", value)] })
        .lines.filter(line => line.apply && line.key.includes(":choice."));
      expect(lines({ ...smith, label: "Smithing Kit" })).toEqual([]);
      expect(lines(lute).map(line => line.label)).toEqual(["Lute"]);
    });
  });

  test("a typed skill choice follows the same eligibility and rank rule as a proficiency choice (02-R7)", () => {
    const sharpen = option(69, "background", "Scholar", { choices: [
      { key: "skill-1", label: "Sharpen a skill", kind: "skill", count: 1, values: [typed("skill", "arcana", "Arcana", { eligibility: "proficient", rank: "expertise" })] },
    ] });
    const selections = [pick("skill-1", arcana)];
    expect(acquire(sharpen, held(sharpen), { selections }).build.skills.arcana?.rank ?? "none").toBe("none");
    expect(fresh(sharpen, held(sharpen), { selections }).filter(line => line.apply && line.key.includes(":choice."))).toEqual([]);
    expect(acquire(sharpen, held(sharpen, { skills: { arcana: { rank: "proficient" } } }), { selections }).build.skills.arcana).toEqual({ rank: "expertise" });
    // A plain skill value of an older choice still gives the proficiency.
    const plain = option(70, "background", "Sage", { choices: [{ key: "skill-1", label: "Skill", kind: "skill", count: 1, values: [{ value: "arcana", label: "Arcana" }] }] });
    expect(acquire(plain, held(plain), { selections: [{ key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }] }] }).build.skills.arcana).toEqual({ rank: "proficient" });
  });

  test("a saving throw is named exactly: its code or its ability, never a word starting like one (02-R12)", () => {
    expect([pcSaveOf("wis"), pcSaveOf(" Wisdom "), pcSaveOf("wish"), pcSaveOf("wisdom saving throws")]).toEqual(["wis", "wis", undefined, undefined]);
    expect(pcTypedFallback("save", "wish", 64)).toBeUndefined();
    const brave = option(71, "background", "Brave", { choices: [{ key: "save-other", label: "Saving throw", kind: "manual", text: "Type it.", training: { kind: "save", count: 1 } }] });
    expect(acquire(brave, held(brave, {}, ["choice.save-other.wish"])).build.saves).toEqual({});
    expect(acquire(brave, held(brave, {}, ["choice.save-other.Wisdom"])).build.saves.wis?.rank).toBe("proficient");
  });

  test("a class's starting-only fallback is not asked of a multiclass character (02-R12)", () => {
    const firearms: PcCatalogChoice = { key: "starting-weapon-2-optional", label: "Optional firearms", kind: "manual", text: "Firearms.", training: { kind: "weapon", count: 1 }, context: "starting" };
    const tinker = option(72, "class", "Tinker", { choices: [firearms] });
    const second = "tinker" as PcClassId;
    const build = { ...withClass(), classes: [classOf(), { id: second, origin: pcBuildOrigin(tinker), level: 1, hitDie: 8 as const }] };
    expect(pcAcquireChoices(tinker, { build, classId: second, characterLevel: 4 })).toEqual([]);
    const starting = { ...initialPcBuild(entity), classes: [{ id: second, origin: pcBuildOrigin(tinker), level: 1, hitDie: 8 as const }], startingClassId: second };
    expect(pcAcquireChoices(tinker, { build: starting, classId: second, characterLevel: 1 })).toEqual([firearms]);
    const marked = { ...build, classes: build.classes.map(entry => entry.id === second ? { ...entry, origin: { ...entry.origin, applied: ["choice.starting-weapon-2-optional.Musket"] } } : entry) };
    expect(resolveAcquirePlan(tinker, { build: marked, entity, classId: second, characterLevel: 4 }).lines.filter(line => line.kind === "training")).toEqual([]);
  });

  test("a held value no other owner claims, and a declined line, are marked as not the owner's; an applied line loses its mark", () => {
    const elf = option(67, "background", "Keen", { metadata: { proficiencies: [
      { kind: "skill", value: "perception", label: "Perception" }, { kind: "save", value: "wis", label: "Wisdom" }, { kind: "tool", value: "lute", label: "Lute" },
    ] } });
    const build = held(elf, { skills: { perception: { rank: "proficient" } } });
    const input = { build, entity, characterLevel: 3 };
    const { lines } = resolveAcquirePlan(elf, input);
    const confirmed = lines.filter(line => line.apply && !line.alreadyPresent && line.label !== "Lute");
    const unowned = pcUnownedLines(lines, new Set(confirmed.map(line => line.key)), () => true, new Set());
    const applied = applyAcquireLines(elf, input, confirmed, { options: new Map(), spells: new Map(), newId: prefix => `${prefix}-1` }, unowned);
    expect(applied.build.background?.applied).toEqual(["prior.skill:perception", "prior.training:tool.lute"]);
    expect(applied.build.saves.wis?.rank).toBe("proficient");
    // Perception another owner claims is a second claim, not the character's own.
    expect(pcUnownedLines(lines, new Set(), line => line.label === "Perception", new Set(["skill:perception"]))).toEqual([]);
    // Ticking the declined Lute later applies it and drops its mark.
    const later = { ...input, build: applied.build };
    const lute = resolveAcquirePlan(elf, later).lines.filter(line => line.label === "Lute");
    expect(applyAcquireLines(elf, later, lute, { options: new Map(), spells: new Map(), newId: prefix => `${prefix}-2` }).build.background?.applied)
      .toEqual(["prior.skill:perception"]);
  });
});

describe("what a partial background retake gives up (Q39)", () => {
  const line = (key: string) => ({ key, kind: "training" as const, label: key });
  const background = {
    name: "Minstrel", catalogId: 40, applied: ["fixed.str", "grant.lute=tool:lute", "prior.skill:choice.lore.history", "prior.training:choice.instruments.tool:viol"],
    choices: [
      { key: "instruments", selections: [{ key: "tool:drum", label: "Drum" }, { key: "tool:horn", label: "Horn" }, { key: "tool:viol", label: "Viol" }] },
      { key: "lore", selections: [{ key: "history", label: "History" }] },
      { key: "expert", rank: "expertise" as const, selections: [{ key: "skill:stealth", label: "Stealth" }] },
    ],
  };

  test("a released pick leaves its answer with its own marks, the other picks and answers stay, and released fixed training is declined", () => {
    const released = pcWithReleasedLines(background, { lines: [
      line("40:training:tool.lute"), line("40:training:choice.instruments.tool:drum"), line("40:training:choice.instruments.tool:viol"),
      line("40:skill:choice.expert.skill:stealth.expertise"),
    ], marks: new Set(["grant.lute=tool:lute"]) });
    expect(released.choices).toEqual([
      { key: "instruments", selections: [{ key: "tool:horn", label: "Horn" }] },
      { key: "lore", selections: [{ key: "history", label: "History" }] },
    ]);
    expect(released.applied).toEqual(["fixed.str", "prior.skill:choice.lore.history", "prior.training:tool.lute"]);
    expect(background.applied).toHaveLength(4);
  });

  test("nothing released keeps the origin as it was", () => {
    expect(pcWithReleasedLines(background, { lines: [] })).toEqual(background);
  });

  test("a released typed answer leaves its mark or selection and reopens, and the unrelated notes stay (02-R20)", () => {
    const busker = option(41, "background", "Busker", { choices: [
      { key: "other", label: "One instrument", kind: "manual", text: "", training: { kind: "tool", count: 1 } },
      { key: "tongues", label: "Two languages", kind: "manual", text: "", training: { kind: "language", count: 2 } },
      { key: "notes", label: "A story", kind: "manual", text: "" },
    ] });
    const origin = {
      name: "Busker", catalogId: 41, applied: ["fixed.str", "choice.other.Drum", "choice.tongues.Elvish", "choice.tongues.Giant", "choice.notes.Drum"],
      choices: [{ key: "tongues", selections: [{ key: "Dwarvish", label: "Dwarvish" }] }],
    };
    const released = pcWithReleasedLines(origin, { lines: [line("41:training:choice.other.drum"), line("41:training:choice.tongues.giant"), line("41:training:choice.tongues.dwarvish")], option: busker });
    expect(released.applied).toEqual(["fixed.str", "choice.tongues.Elvish", "choice.notes.Drum"]);
    expect(released.choices).toEqual([]);
  });

  test("a reopened Expertise pick keeps the proficiency it gave, which the request still holds, as the origin's claim (02-R21, R22)", () => {
    const origin = { name: "Minstrel", catalogId: 40, applied: ["fixed.str"],
      choices: [{ key: "expert", selections: [{ key: "skill:arcana", label: "Arcana" }, { key: "tool:drum", label: "Drum" }] }] };
    const released = pcWithReleasedLines(origin, {
      lines: [line("40:skill:choice.expert.skill:arcana.expertise"), line("40:training:choice.expert.tool:drum.expertise")],
      retained: [
        { ...line("40:skill:choice.expert.skill:arcana"), apply: { kind: "skill", skill: "arcana" } },
        { ...line("40:training:choice.expert.tool:drum"), apply: { kind: "training", list: "tools", value: "Drum" } },
        { ...line("40:training:tool.lute"), apply: { kind: "training", list: "tools", value: "Lute" } },
      ],
    });
    expect(released.choices).toEqual([]);
    expect(released.applied).toEqual(["fixed.str", "claim.skill:arcana", "claim.tool:drum"]);
    // A released claim mark goes.
    expect(pcWithReleasedLines({ ...origin, applied: ["claim.skill:arcana"], choices: [] }, { lines: [], marks: new Set(["claim.skill:arcana"]) }).applied).toBeUndefined();
  });
});

describe("feat increases are one legal award", () => {
  const values = ["str", "dex", "con", "wis"].map(value => ({ value, label: value }));
  const asi = option(88, "feat", "Ability Score Improvement", { choices: [
    { key: "boost", label: "Increase", kind: "weightedAbility", distributions: [[2], [1, 1]], values, ceiling: 20 },
  ] });
  const resilient = option(89, "feat", "Resilient", { choices: [
    { key: "boost", label: "Increase", kind: "ability", count: 1, linkedSave: "untrained", amount: 1, values, ceiling: 20 },
  ] });
  const base = { ...entity, abilityScores: { ...entity.abilityScores, str: 10, dex: 10, con: 10, wis: 13 } };
  const boost = (keys: string[], distribution?: number[]): PcFeatureChoice[] => [{
    key: "boost", ...(distribution ? { distribution } : {}),
    selections: keys.map((key, i) => ({ key, label: key, ...(distribution ? { weight: distribution[i] } : {}) })),
  }];

  test("ASI spends two points one way, never four, a partial split or a score above 20", () => {
    const take = (keys: string[], weights: number[], str = 10, omit = "") => acquire(asi, withClass(), {
      entity: { ...base, abilityScores: { ...base.abilityScores, str } }, selections: boost(keys, weights),
    }, key => !omit || !key.endsWith(omit)).entity.abilityScores;
    expect(take(["str"], [2])).toMatchObject({ str: 12, dex: 10, con: 10 });
    expect(take(["dex", "con"], [1, 1])).toMatchObject({ str: 10, dex: 11, con: 11 });
    expect(take(["str", "dex", "con"], [2, 1, 1])).toEqual(base.abilityScores);
    const both = [...boost(["str"], [2]), { ...boost(["dex", "con"], [1, 1])[0], key: "ability-2" }];
    expect(acquire(asi, withClass(), { entity: base, selections: both }).entity.abilityScores).toEqual(base.abilityScores);
    expect(take(["dex", "con"], [1, 1], 10, ".con")).toEqual(base.abilityScores);
    expect(take(["str"], [2], 19).str).toBe(19);
    expect(take(["str"], [2], 18).str).toBe(20);
    const boon = { ...asi, choices: asi.choices.map(choice => ({ ...choice, ceiling: 30 })) };
    expect(acquire(boon, withClass(), { entity: { ...base, abilityScores: { ...base.abilityScores, str: 20 } },
      selections: boost(["str"], [2]) }).entity.abilityScores.str).toBe(22);
  });

  test("Resilient grants WIS 14 and the WIS save from one answer or neither, including after eligibility changes", () => {
    const context = { entity: base, selections: boost(["wis"]) };
    const split = [...boost(["str"]), { key: "save-1", selections: [{ key: "save:wis", label: "Wisdom" }] }];
    const refused = acquire(resilient, withClass(), { ...context, selections: split });
    expect(refused.entity.abilityScores).toEqual(base.abilityScores);
    expect(refused.build.saves).toEqual({});
    const taken = acquire(resilient, withClass(), context);
    expect(taken.entity.abilityScores.wis).toBe(14);
    expect(taken.build.saves.wis?.rank).toBe("proficient");
    expect(taken.build.training.tools).toEqual([]);
    expect(validatePcBuild(taken.build)).toEqual([]);
    expect(acquire(resilient, withClass(), context, key => !key.includes(":save:")).entity.abilityScores.wis).toBe(13);
    const held = withClass(classOf(), { saves: { wis: { rank: "proficient" } } });
    expect(acquire(resilient, held, context).entity.abilityScores.wis).toBe(13);
    const classic = option(90, "feat", "Resilient", { choices: [
      { key: "boost", label: "Increase", kind: "ability", count: 1, linkedSave: "any", values, ceiling: 20 },
    ] });
    expect(acquire(classic, held, context).entity.abilityScores.wis).toBe(14);
  });

  test("Potent Dragonmark takes a single held casting ability, never an unrelated or ambiguous one", () => {
    const potent = option(91, "feat", "Potent Dragonmark", { choices: [
      { key: "dragonmark-ability", label: "Dragonmark", kind: "ability", count: 1, values, ceiling: 20 },
    ] });
    const mark = option(92, "feat", "Mark of Healing", { families: ["D"], choices: [
      { key: "casting", label: "Casting", kind: "ability", context: "spellcasting", count: 1, values },
    ] });
    const aberrant = option(93, "feat", "Aberrant Dragonmark", { families: ["D"], metadata: { spellcastingAbility: "con" } });
    const options = new Map([mark, aberrant].map(entry => [entry.id, entry]));
    const first = acquire(mark, withClass(), { selections: [{ key: "casting", selections: [{ key: "wis", label: "Wisdom" }] }] });
    const take = (build: PcBuild, key: string) => acquire(potent, build, {
      options, entity: base, selections: [{ key: "dragonmark-ability", selections: [{ key, label: key }] }],
    }).entity.abilityScores;
    expect(take(first.build, "wis").wis).toBe(14);
    expect(take(first.build, "str")).toEqual(base.abilityScores);
    expect(take(withClass(), "wis")).toEqual(base.abilityScores);
    expect(take(acquire(aberrant, first.build).build, "wis")).toEqual(base.abilityScores);
  });
});

// 14b: the catalog details the importer and the catalog read make of the pinned records (Rewarded BMT, Haunted One RHW,
// House Agent ERLW, Dragonborn and Draconblood, Half-Elf and Fleet of Foot, Elf and High Elf).
describe("exclusive packages (14b)", () => {
  const feat = (id: number, name: string, hidden?: true) => ({ id, kind: "feat" as const, name, source: "PHB", origin: "imported" as const, ...(hidden ? { hidden } : {}) });
  const lucky = feat(201, "Lucky");
  const initiate = feat(202, "Magic Initiate");
  const skilled = feat(203, "Skilled");
  const feats = { id: "feats", label: "Choose a feat", alternatives: [1, 2, 3].map(n => ({ id: `feats-${n}`, label: `Feat ${n}` })) };
  const branch = (n: number) => ({ groupId: "feats", alternativeId: `feats-${n}` });
  const linked = (n: number, target: ReturnType<typeof feat>): PcCatalogChoice => ({ kind: "catalog", key: `feats-${n}`, label: "Feat", count: 1, options: [target], branch: branch(n) });
  // The catalog read leaves out a linked pick without a visible target, as with PHB not imported (`readPcCatalogOption`).
  const rewarded = (...targets: Array<ReturnType<typeof feat> | undefined>) => option(200, "background", "Rewarded", {
    metadata: { groups: [feats], proficiencies: [{ kind: "skill", value: "insight", label: "Insight" }] },
    choices: targets.flatMap((target, at) => target ? [linked(at + 1, target)] : []),
  });
  const start = (detail: PcCatalogOptionDetail, choices: PcFeatureChoice[] = []): PcBuild =>
    ({ ...initialPcBuild(entity), background: { name: detail.name, catalogId: detail.id, choices } });
  const pick = (key: string, value: string): PcFeatureChoice => ({ key, selections: [{ key: value, label: value }] });
  const take = (detail: PcCatalogOptionDetail, build: PcBuild, selections: PcFeatureChoice[]) => {
    const { lines } = resolveAcquirePlan(detail, { build, entity, characterLevel: 1, selections });
    return applyAcquireLines(detail, { build: pcWithOriginAnswers(build, "background", selections), entity, characterLevel: 1, selections }, lines, {
      options: new Map([lucky, initiate, skilled].map(target => [target.id, option(target.id, "feat", target.name)])), spells: new Map(), newId: prefix => `${prefix}-1`,
    });
  };

  test("Rewarded with PHB imported asks one question of three feats, and the pick grants that feat alone", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const asked = pcAcquireChoices(detail, { build: start(detail), characterLevel: 1 });
    expect(asked).toEqual([{ kind: "proficiency", key: "branch.feats", label: "Choose a feat", count: 1,
      values: [{ value: "feats-1", label: "Lucky" }, { value: "feats-2", label: "Magic Initiate" }, { value: "feats-3", label: "Skilled" }] }]);
    const open = resolveAcquirePlan(detail, { build: start(detail), characterLevel: 1 }).lines;
    expect(open.filter(line => line.apply?.kind === "feature")).toEqual([]);
    expect(open).toContainEqual(expect.objectContaining({ key: "200:feature:choice.branch.feats", unticked: "choice" }));
    const taken = take(detail, start(detail), [pick("branch.feats", "feats-2")]);
    expect(taken.build.features.map(entry => [entry.name, entry.from])).toEqual([["Magic Initiate", { ref: "background", choice: "feats-2" }]]);
    expect(taken.build.background?.choices).toEqual([pick("branch.feats", "feats-2")]);
    // The question is answered: nothing more is asked of the feats.
    expect(pcAcquireChoices(detail, { build: taken.build, characterLevel: 1 })).toHaveLength(1);
    expect(fresh(detail, taken.build, { characterLevel: 1 }).filter(line => line.kind === "feature" && !line.alreadyPresent)).toEqual([]);
  });

  test("Rewarded on an XPHB default import, or with its PHB feats hidden, leaves the question open with nothing to take", () => {
    for (const detail of [rewarded(), rewarded(feat(201, "Lucky", true), feat(202, "Magic Initiate", true), feat(203, "Skilled", true))]) {
      expect(pcBranchChoices(detail)).toEqual([expect.objectContaining({ key: "branch.feats", values: [], label: expect.stringContaining("none of its options") })]);
      const lines = resolveAcquirePlan(detail, { build: start(detail), characterLevel: 1 }).lines;
      expect(lines.filter(line => line.apply?.kind === "feature")).toEqual([]);
      expect(lines).toContainEqual(expect.objectContaining({ key: "200:feature:choice.branch.feats" }));
      // A forged answer selects nothing that grants: the plan has no feat.
      const forged = resolveAcquirePlan(detail, { build: start(detail), characterLevel: 1, selections: [pick("branch.feats", "feats-1")] }).lines;
      expect(forged.filter(line => line.apply?.kind === "feature")).toEqual([]);
    }
    // One hidden feat is not offered; the others are.
    expect(pcBranchChoices(rewarded(lucky, feat(202, "Magic Initiate", true), skilled))[0]).toMatchObject({ values: [{ value: "feats-1" }, { value: "feats-3" }] });
  });

  test("a selected package gets its own feat even when a different origin has the same choice key and target", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const answer = pick("branch.feats", "feats-1");
    const build = start(detail, [answer]);
    const other: PcFeature = {
      id: "species-feat" as PcFeatureId, name: lucky.name, category: "feat", choices: [], paragraphs: [],
      source: { name: lucky.name, catalogId: lucky.id }, from: { ref: "species", choice: "feats-1" },
    };
    const taken = take(detail, { ...build, features: [other] }, [answer]);
    expect(taken.build.features).toMatchObject([other, { from: { ref: "background", choice: "feats-1" } }]);
  });

  test("Haunted One asks Survivor or a Dark Gift; the Dark Gift branch asks its feat and never grants Survivor", () => {
    const survivor = { ...feat(210, "Survivor"), source: "RHW" };
    const haunted = option(209, "background", "Haunted One", {
      metadata: { groups: [{ id: "feats", label: "Choose a feat", alternatives: [{ id: "feats-1", label: "Feat 1" }, { id: "feats-2", label: "Dark Gift of your choice" }] }] },
      choices: [linked(1, survivor), { kind: "feat", key: "feats-2", label: "Choose feats", count: 1, filter: { families: ["DG"] }, branch: branch(2) }],
      references: [{ relation: "grant", option: survivor }],
    });
    expect(pcAcquireChoices(haunted, { build: start(haunted), characterLevel: 1 }).map(choice => choice.key)).toEqual(["branch.feats"]);
    expect(pcBranchChoices(haunted)[0]).toMatchObject({ values: [{ value: "feats-1", label: "Survivor" }, { value: "feats-2", label: "Dark Gift of your choice" }] });
    const gift = [pick("branch.feats", "feats-2")];
    expect(pcAcquireChoices(haunted, { build: start(haunted), characterLevel: 1, selections: gift }).map(choice => choice.key)).toEqual(["branch.feats", "feats-2"]);
    const lines = resolveAcquirePlan(haunted, { build: start(haunted), characterLevel: 1, selections: gift }).lines;
    expect(lines.filter(line => line.apply?.kind === "feature")).toEqual([]);
    expect(lines).toContainEqual(expect.objectContaining({ key: "209:feature:choice.feats-2", unticked: "choice" }));
  });

  const houseAgent = option(220, "background", "House Agent", {
    metadata: {
      groups: [{ id: "house", label: "Your house", alternatives: [{ id: "cannith", label: "Cannith" }, { id: "deneith", label: "Deneith" }, { id: "orien", label: "Orien" }] }],
      proficiencies: [
        { kind: "skill", value: "investigation", label: "Investigation" },
        { kind: "tool", value: "alchemist's supplies", label: "Alchemist's Supplies", branch: { groupId: "house", alternativeId: "cannith" } },
        { kind: "tool", value: "tinker's tools", label: "Tinker's Tools", branch: { groupId: "house", alternativeId: "cannith" } },
        ...["deneith", "orien"].map(house => ({ kind: "tool" as const, value: "vehicles (land)", label: "Vehicles (Land)", branch: { groupId: "house", alternativeId: house } })),
      ],
    },
    choices: ["deneith", "orien"].map(house => ({ kind: "proficiency" as const, key: `tool-${house}-anyGamingSet`, label: "Choose tool proficiencies", count: 1,
      values: [{ value: "tool:dice-set", label: "Dice Set", category: "tool" as const }, { value: "tool:playing-cards", label: "Playing Cards", category: "tool" as const }],
      branch: { groupId: "house", alternativeId: house } })),
  });

  test("House Agent gives one house's tools: Cannith its two, Orien Deneith's package with its own gaming set pick", () => {
    const tools = (house: string, more: PcFeatureChoice[] = []) => resolveAcquirePlan(houseAgent, { build: start(houseAgent), characterLevel: 1, selections: [pick("branch.house", house), ...more] })
      .lines.flatMap(line => line.apply?.kind === "training" ? [line.apply.value] : line.apply?.kind === "skill" ? [line.apply.skill] : []);
    expect(tools("cannith")).toEqual(["investigation", "Alchemist's Supplies", "Tinker's Tools"]);
    expect(tools("orien", [pick("tool-orien-anyGamingSet", "tool:dice-set")])).toEqual(["investigation", "Vehicles (Land)", "Dice Set"]);
    // Deneith's pick sent with Orien selected is not Orien's: it makes no line.
    expect(tools("orien", [pick("tool-deneith-anyGamingSet", "tool:dice-set")])).toEqual(["investigation", "Vehicles (Land)"]);
    expect(pcAcquireChoices(houseAgent, { build: start(houseAgent), characterLevel: 1, selections: [pick("branch.house", "orien")] }).map(choice => choice.key))
      .toEqual(["branch.house", "tool-orien-anyGamingSet"]);
    expect(tools("nobody")).toEqual(["investigation"]);
  });

  test("switching house gives up the displaced house's answers and their marks, keeping unrelated answers and marks (Q39)", () => {
    const held: PcBuild = {
      ...start(houseAgent, [pick("branch.house", "deneith"), pick("tool-deneith-anyGamingSet", "tool:dice-set"), pick("notes", "kept")]),
      features: [{ id: "feature-x" as PcFeatureId, name: "Kept", category: "feat", paragraphs: [], source: { name: "Kept" }, choices: [], from: { ref: "background", choice: "notes" } }],
    };
    const marked = { ...held, background: { ...held.background!, applied: ["prior.skill:investigation", "choice.tool-deneith-anyGamingSet.dice"] } };
    const selected = pcSelectedBranches(houseAgent, [pick("branch.house", "cannith")], marked.background?.choices);
    const next = pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(marked, "background", [pick("branch.house", "cannith")]), entity }, "background", houseAgent, selected).build;
    expect(next.background?.choices).toEqual([pick("branch.house", "cannith"), pick("notes", "kept")]);
    expect(next.background?.applied).toEqual(["prior.skill:investigation"]);
    expect(next.features.map(feature => feature.id)).toEqual(["feature-x"]);
  });

  test("a package feat left behind goes, while one whose text the player changed stays theirs, no longer the pick (14b-R1, design §1)", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const copy = (id: string, target: ReturnType<typeof feat>, patch: Partial<PcFeature> = {}): PcFeature => ({ id: id as PcFeatureId, name: target.name, category: "feat",
      paragraphs: [], source: { name: target.name, catalogId: target.id }, choices: [], from: { ref: "background", choice: "feats-1" }, ...patch });
    const held = (feature: PcFeature): PcBuild => ({ ...start(detail, [pick("branch.feats", "feats-1")]), features: [feature, { ...copy("independent", lucky), from: undefined }] });
    const switchTo = (build: PcBuild) => {
      const answers = [pick("branch.feats", "feats-3")];
      return pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(build, "background", answers), entity }, "background", detail,
        pcSelectedBranches(detail, answers, build.background?.choices), { answers }).build.features;
    };
    expect(switchTo(held(copy("taken", lucky))).map(feature => feature.id)).toEqual(["independent"]);
    const edited = switchTo(held(copy("taken", lucky, { paragraphs: ["My luck."], sourceParagraphs: ["Lucky rules."] })));
    expect(edited.map(feature => [feature.id, feature.from])).toEqual([["taken", undefined], ["independent", undefined]]);
  });

  test("Another feat stands in for Rewarded's whole package and counts nothing; House Agent's quotas follow the selected house (14b-R5, R6)", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const question = pcBranchChoices(detail)[0];
    expect(pcChoiceReplacedByCustom(detail, question, { feat: "f" as PcFeatureId })).toBe(true);
    expect(pcChoiceReplacedByCustom(detail, question, { skills: [] })).toBe(false);
    const custom = { ...start(detail, [pick("branch.feats", "feats-1")]), background: { ...start(detail).background!, choices: [pick("branch.feats", "feats-1")], custom: { feat: "f" as PcFeatureId } } };
    expect(pcAcquireChoices(detail, { build: custom, characterLevel: 1 })).toEqual([]);
    expect(resolveAcquirePlan(detail, { build: custom, characterLevel: 1 }).lines.filter(line => line.apply?.kind === "feature")).toEqual([]);
    expect(pcBackgroundGrantCounts(houseAgent, [pick("branch.house", "cannith")])).toEqual({ skills: 1, tools: 2 });
    expect(pcBackgroundGrantCounts(houseAgent, [pick("branch.house", "orien")])).toEqual({ skills: 1, tools: 2 });
    expect(pcBackgroundGrantCounts(houseAgent)).toEqual({ skills: 1, tools: 2 });
  });

  test("a selected package's own pick whose target the full catalog read no longer names is displaced; a hidden one is not (14b-R1)", () => {
    const taken: PcFeature = { id: "taken" as PcFeatureId, name: "Lucky", category: "feat", paragraphs: [], source: { name: "Lucky", catalogId: lucky.id }, choices: [],
      from: { ref: "background", choice: "feats-1" } };
    const build: PcBuild = { ...start(rewarded(lucky), [pick("branch.feats", "feats-1")]), features: [taken] };
    const selected = new Map([["feats", "feats-1"]]);
    const retargeted = rewarded(skilled);
    expect(pcDisplacedFeatures(build, "background", retargeted, selected, [], true).map(feature => feature.id)).toEqual(["taken"]);
    // A player's read cannot tell a hidden target from a removed one: only the server's full read judges.
    expect(pcDisplacedFeatures(build, "background", retargeted, selected)).toEqual([]);
    expect(pcDisplacedFeatures(build, "background", rewarded(feat(201, "Lucky", true)), selected, [], true)).toEqual([]);
    expect(pcWithoutDisplacedBranches({ build, entity }, "background", retargeted, selected, { full: true }).build.features).toEqual([]);
  });

  test("taking a package pick's new target replaces its other copies of that choice only, without a repeated answer (Q54)", () => {
    const from = { ref: "background" as const, choice: "feats-1" };
    const held: PcFeature = { id: "held" as PcFeatureId, name: "Lucky", category: "feat", paragraphs: [], source: { name: "Lucky", catalogId: lucky.id }, choices: [], from };
    const own: PcFeature = { ...held, id: "own" as PcFeatureId };
    delete own.from;
    const build: PcBuild = { ...start(rewarded(lucky), [pick("branch.feats", "feats-1")]), features: [held, own] };
    const selected = new Map([["feats", "feats-1"]]);
    const detail = rewarded(lucky);
    expect(pcDisplacedFeatures(build, "background", detail, selected)).toEqual([]);
    expect(pcDisplacedFeatures(build, "background", detail, selected, [], false, new Map([["feats-1", new Set([lucky.id])]]))).toEqual([]);
    const accepted = new Map([["feats-1", new Set([skilled.id])]]);
    expect(pcDisplacedFeatures(build, "background", detail, selected, [], false, accepted).map(feature => feature.id)).toEqual(["held"]);
    expect(pcWithoutDisplacedBranches({ build, entity }, "background", detail, selected, { accepted }).build.features.map(feature => feature.id)).toEqual(["own"]);
  });

  test("Other proficiencies leaves the house question asked, and the drafted house sets the quota (14b-R5)", () => {
    const question = pcBranchChoices(houseAgent)[0];
    expect(pcChoiceReplacedByCustom(houseAgent, question, { tools: [] })).toBe(false);
    const custom: PcBuild = { ...start(houseAgent), background: { ...start(houseAgent).background!, custom: { tools: ["Forgery Kit", "Lute"] } } };
    expect(pcAcquireChoices(houseAgent, { build: custom, characterLevel: 1 }).map(choice => choice.key)).toEqual(["branch.house"]);
    const lyrandar = option(221, "background", "Wide Agent", { ...houseAgent, id: 221, metadata: { ...houseAgent.metadata,
      groups: [{ id: "house", label: "Your house", alternatives: [...houseAgent.metadata.groups![0].alternatives, { id: "lyrandar", label: "Lyrandar" }] }],
      proficiencies: [...houseAgent.metadata.proficiencies!, ...["a", "b", "c"].map(value => ({ kind: "tool" as const, value, label: value, branch: { groupId: "house", alternativeId: "lyrandar" } }))] } });
    const two = { tools: ["Forgery Kit", "Lute"] };
    expect(pcCustomPartIssue(two, undefined, lyrandar)).toMatchObject({ part: "tools" });
    expect(pcCustomPartIssue(two, undefined, lyrandar, [pick("branch.house", "cannith")])).toBeUndefined();
    expect(pcCustomPartIssue(two, undefined, lyrandar, [pick("branch.house", "cannith"), pick("branch.house", "lyrandar")])).toBeUndefined();
  });

  test("Other proficiencies takes only what the house owns: a tool held before it and one learned beside an unanswered pick stay (14b-R5)", () => {
    const held = (house: string, tools: string[], applied: string[] = []): PcBuild => ({ ...start(houseAgent, [pick("branch.house", house)]),
      background: { ...start(houseAgent, [pick("branch.house", house)]).background!, applied }, training: { ...initialPcBuild(entity).training, tools } });
    const customize = (stored: PcBuild) => applyPcBackgroundCustom(stored, { ...stored, background: { ...stored.background!, custom: { tools: ["Forgery Kit", "Lute"] } } },
      entity, houseAgent).build.training.tools;
    expect(customize(held("cannith", ["Alchemist's Supplies", "Tinker's Tools"], ["prior.training:tool.tinker's tools"]))).toEqual(["Tinker's Tools", "Forgery Kit", "Lute"]);
    expect(customize(held("cannith", ["Alchemist's Supplies", "Tinker's Tools"]))).toEqual(["Forgery Kit", "Lute"]);
    // Orien's gaming set was never answered: the Dice Set the character holds is not Orien's.
    expect(customize(held("orien", ["Vehicles (Land)", "Dice Set"]))).toEqual(["Dice Set", "Forgery Kit", "Lute"]);
  });
});

describe("lineage replacement (14b)", () => {
  const lineageChoice = (targets: PcCatalogOptionDetail[]): PcCatalogChoice => ({ kind: "lineage", key: "lineage", label: "Lineage", count: 1,
    options: targets.map(target => ({ id: target.id, kind: target.kind, name: target.name, source: target.source, origin: target.origin })) });
  const draconblood = option(231, "lineage", "Draconblood", { metadata: { abilityIncreases: [{ ability: "int", amount: 2 }], replacesParentGrants: ["ability-str"] } });
  const dragonborn = option(230, "species", "Dragonborn", {
    metadata: { abilityIncreases: [{ ability: "str", amount: 2, grantId: "ability-str" }, { ability: "cha", amount: 1 }] }, choices: [lineageChoice([draconblood])],
  });
  // As imported: Fleet of Foot is a lineage of SCAG's Wood Elf Descent, itself the Half-Elf's lineage.
  const fleet = option(241, "lineage", "Variant – Wood Elf Descent – Fleet of Foot", { metadata: { speeds: { walk: 35 }, replacesParentGrants: ["skill-1"] } });
  const descent = option(242, "lineage", "Variant – Wood Elf Descent", { choices: [lineageChoice([fleet])] });
  const skills = [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }, { value: "stealth", label: "Stealth" }];
  const halfElf = option(240, "species", "Half-Elf", { choices: [{ kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 2, values: skills }, lineageChoice([descent])] });
  const highElf = option(251, "lineage", "High", { metadata: { abilityIncreases: [{ ability: "int", amount: 1 }] } });
  const elf = option(250, "species", "Elf", { metadata: { abilityIncreases: [{ ability: "dex", amount: 2 }], proficiencies: [{ kind: "skill", value: "perception", label: "Perception" }] },
    choices: [lineageChoice([highElf])] });
  const options = new Map([draconblood, fleet, descent, highElf].map(entry => [entry.id, entry]));
  const species = (detail: PcCatalogOptionDetail, patch: Partial<PcBuild["species"] & object> = {}): PcBuild =>
    ({ ...initialPcBuild(entity), originScores: { method: "manual", base: { str: 10, dex: 14, con: 12, int: 10, wis: 16, cha: 10 } }, species: { name: detail.name, catalogId: detail.id, choices: [], ...patch } });
  const lineageOf = (target: PcCatalogOptionDetail): PcFeatureChoice => ({ key: "lineage", selections: [{ key: "lineage", label: target.name, catalogId: target.id }] });

  test("Custom Lineage keeps one linked feat across variants and lists the same unlinked feat as kept on removal", () => {
    const dark = option(261, "lineage", "Darkvision");
    const skill = option(262, "lineage", "Skill Proficiency");
    const feat = option(263, "feat", "Tough");
    const key = "custom-lineage-feat";
    const custom = option(260, "species", "Custom Lineage", { choices: [
      { kind: "feat", key, label: "Choose a feat", count: 1, filter: { families: [] } }, lineageChoice([dark, skill]),
    ] });
    const catalog = new Map([custom, dark, skill, feat].map(entry => [entry.id, entry]));
    const manual: PcFeature = { id: "old" as PcFeatureId, name: feat.name, category: "feat", source: pcCatalogOrigin(feat), paragraphs: [], choices: [] };
    const start = { ...species(custom, { applied: ["choice.feats-1-any.Tough"] }), features: [manual] };
    expect(fresh(custom, start).map(line => line.key)).toContain(`260:feature:choice.${key}`);
    let id = 0;
    const take = (before: PcBuild, selections: PcFeatureChoice[]) => {
      const context = { build: before, entity, characterLevel: 1, selections, options: catalog };
      const plan = resolveAcquirePlan(custom, context);
      const state = pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(before, "species", selections), entity },
        "species", custom, new Map(), { answers: selections, options: catalog });
      return applyAcquireLines(custom, { ...context, ...state }, plan.lines, {
        options: catalog, spells: new Map(), newId: prefix => `${prefix}-${++id}`,
      }).build;
    };
    const answer = { key, selections: [{ key: "pick-1", label: feat.name, catalogId: feat.id }] };
    const first = take(start, [answer, lineageOf(dark)]);
    const linked = first.features.find(feature => feature.from?.choice === key);
    expect(linked).toMatchObject({ from: { ref: "species", choice: key }, source: { catalogId: feat.id } });
    const ids = pcSpeciesLineageIds(custom, first, [lineageOf(skill)]);
    expect(pcLineageChain(custom, ids, catalog).details).toEqual([skill]);
    expect(pcLineageChain(custom, [...ids, dark.id], catalog).details).toEqual([skill]);
    const switched = take(first, [lineageOf(skill)]);
    expect(switched.species?.choices).toEqual([answer, lineageOf(skill)]);
    expect(switched.features).toEqual([manual, linked, expect.objectContaining({ name: skill.name })]);
    const cleared = resolveChangePlan({ build: switched, entity, play: initialPcPlayState() }, { kind: "species" }, catalog);
    expect(cleared.build.features).toEqual([manual]);
    expect(cleared.keeps).toContainEqual({ what: "feature", id: manual.id, label: feat.name, kept: "unattributed" });
  });
  const increases = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}) =>
    resolveAcquirePlan(detail, { build, entity, characterLevel: 1, ...context }).lines.flatMap(line => line.apply?.kind === "abilityIncrease" ? [line.label] : []);

  test("Dragonborn with Draconblood offers CHA +1 and not STR +2; High Elf leaves Elf's grants whole", () => {
    expect(increases(dragonborn, species(dragonborn))).toEqual(["STR +2", "CHA +1"]);
    expect(increases(dragonborn, species(dragonborn), { selections: [lineageOf(draconblood)], options })).toEqual(["CHA +1"]);
    const withHigh = resolveAcquirePlan(elf, { build: species(elf), entity, characterLevel: 1, selections: [lineageOf(highElf)], options }).lines;
    expect(withHigh.map(line => line.label)).toEqual(expect.arrayContaining(["Perception", "DEX +2", "High"]));
  });

  test("a held Dragonborn given Draconblood gives back STR +2, keeps CHA +1, and takes it again when the lineage goes", () => {
    const held = species(dragonborn, { applied: ["fixed.str", "fixed.cha"] });
    const scores = { ...entity.abilityScores, str: 12, cha: 11 };
    const replaced = pcWithLineageReplacement({ build: held, entity: { ...entity, abilityScores: scores } }, dragonborn, [draconblood]);
    expect(replaced.entity.abilityScores).toMatchObject({ str: 10, cha: 11 });
    expect(replaced.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=2"]);
    // Without the lineage's detail, the marks keep STR out of the plan, its claims and its change plans.
    expect(increases(dragonborn, { ...replaced.build, features: [{ id: "f" as PcFeatureId, name: "Draconblood", category: "species", paragraphs: [], source: { name: "Draconblood", catalogId: draconblood.id }, choices: [], from: { ref: "species", choice: "lineage" } }] }))
      .toEqual(["CHA +1"]);
    expect(pcWithLineageReplacement(replaced, dragonborn, [draconblood])).toBe(replaced);
    const restored = pcWithLineageReplacement(replaced, dragonborn, []);
    expect(restored.entity.abilityScores).toMatchObject({ str: 12, cha: 11 });
    expect(restored.build.species?.applied).toEqual(["fixed.cha", "fixed.str"]);
    // A score already lowered by hand is not taken below it, nor below the base.
    const low = pcWithLineageReplacement({ build: held, entity: { ...entity, abilityScores: { ...scores, str: 9 } } }, dragonborn, [draconblood]);
    expect(low.entity.abilityScores.str).toBe(9);
  });

  test("Fleet of Foot under Wood Elf Descent replaces Skill Versatility: the answer goes and the choice is not asked; without it it is asked again", () => {
    const answered = species(halfElf, { choices: [{ key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }, { key: "stealth", label: "Stealth" }] }] });
    expect(pcAcquireChoices(halfElf, { build: answered, characterLevel: 1 }).map(choice => choice.key)).toEqual(["skill-1", "lineage"]);
    // The Descent alone replaces nothing; with Fleet of Foot answered on its feature, the species' skill choice is not asked.
    const withDescent = (choices: PcFeatureChoice[]): PcBuild => ({ ...answered, features: [{ id: "descent" as PcFeatureId, name: descent.name, category: "species", paragraphs: [],
      source: { name: descent.name, catalogId: descent.id }, choices, from: { ref: "species", choice: "lineage" } }] });
    expect(pcAcquireChoices(halfElf, { build: withDescent([]), characterLevel: 1, options }).map(choice => choice.key)).toEqual(["skill-1", "lineage"]);
    expect(pcAcquireChoices(halfElf, { build: withDescent([lineageOf(fleet)]), characterLevel: 1, options }).map(choice => choice.key)).toEqual(["lineage"]);
    // Without the details, the species' marks say the same once recorded.
    const replaced = pcWithLineageReplacement({ build: withDescent([lineageOf(fleet)]), entity }, halfElf, [descent, fleet]);
    expect(pcAcquireChoices(halfElf, { build: replaced.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(["lineage"]);
    expect(replaced.build.species?.choices).toEqual([]);
    expect(replaced.build.species?.applied).toEqual(["replaced.skill-1"]);
    const restored = pcWithLineageReplacement(replaced, halfElf, []);
    expect(restored.build.species?.applied).toBeUndefined();
    expect(pcAcquireChoices(halfElf, { build: restored.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(["skill-1", "lineage"]);
  });

  test("a held Dragonborn whose STR was lowered to its base, or declined, records zero and gets none back (14b-R7)", () => {
    const lowered = pcWithLineageReplacement({ build: species(dragonborn, { applied: ["fixed.str", "fixed.cha"] }), entity: { ...entity, abilityScores: { ...entity.abilityScores, str: 10, cha: 11 } } },
      dragonborn, [draconblood]);
    expect(lowered.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=0"]);
    const declined = pcWithLineageReplacement({ build: species(dragonborn, { applied: ["fixed.cha"] }), entity: { ...entity, abilityScores: { ...entity.abilityScores, str: 10, cha: 11 } } },
      dragonborn, [draconblood]);
    expect(declined.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=0"]);
    for (const replaced of [lowered, declined]) expect(pcWithLineageReplacement(replaced, dragonborn, []).entity.abilityScores.str).toBe(10);
  });

  test("a lineage the species' choice does not offer ends the chain: it replaces nothing of that species (14b-R8)", () => {
    expect(pcLineageChain(halfElf, [descent.id, fleet.id], options).details.map(detail => detail.id)).toEqual([descent.id, fleet.id]);
    expect(pcLineageChain(halfElf, [fleet.id], options)).toEqual({ details: [], known: true });
    expect(pcLineageChain(dragonborn, [descent.id], options)).toEqual({ details: [], known: true });
    expect(pcLineageChain(halfElf, [999], options).known).toBe(false);
  });

  test("a held Dragonborn that declined its increases records zero when Draconblood comes with CHA +1; an unchanged chain replays nothing (14b-R7, R9)", () => {
    const stored = species(dragonborn);
    const selections = [lineageOf(draconblood)];
    const { lines } = resolveAcquirePlan(dragonborn, { build: stored, entity, characterLevel: 1, selections, options });
    expect(lines.filter(line => line.kind === "abilityIncrease").map(line => line.label)).toEqual(["CHA +1"]);
    const apply = (build: PcBuild, chosen: typeof lines, known: ReadonlyMap<number, PcCatalogOptionDetail>, from?: PcBuild | null) =>
      applyAcquireLines(dragonborn, { build, entity, characterLevel: 1, selections, options: known }, chosen, { options: known, spells: new Map(), newId: prefix => `${prefix}-1`, stored: from });
    const taken = apply(stored, lines, options, stored);
    expect(taken.build.species?.applied).toEqual(expect.arrayContaining(["fixed.cha", "replaced.ability-str=0"]));
    // Without the stored build (a preview with none), the species counts as new: its STR was never offered.
    expect(apply(stored, lines, options).build.species?.applied).toContain("replaced.ability-str");
    // The catalog stops replacing STR: replaying the held answer changes nothing until an explicit refresh.
    const edited = new Map([...options, [draconblood.id, { ...draconblood, metadata: { ...draconblood.metadata, replacesParentGrants: [] } }]]);
    const replayed = apply(taken.build, [], edited, taken.build);
    expect(replayed.build.species?.applied).toEqual(taken.build.species?.applied);
    expect(apply(taken.build, [], edited).build.species?.applied).not.toContain("replaced.ability-str=0");
  });

  test("a species taken with Draconblood records the replacement and applies CHA alone", () => {
    const build = species(dragonborn);
    const selections = [lineageOf(draconblood)];
    const { lines } = resolveAcquirePlan(dragonborn, { build, entity, characterLevel: 1, selections, options });
    const taken = applyAcquireLines(dragonborn, { build, entity, characterLevel: 1, selections, options }, lines, { options, spells: new Map(), newId: prefix => `${prefix}-1` });
    expect(taken.entity.abilityScores).toMatchObject({ str: 10, cha: 11 });
    expect(taken.build.species?.applied).toEqual(expect.arrayContaining(["fixed.cha", "replaced.ability-str"]));
    expect(taken.build.features.map(feature => feature.name)).toEqual(["Draconblood"]);
  });
});

describe("points released once per decrease (14-R1, 14b)", () => {
  const values = ["str", "dex"].map(value => ({ value, label: value }));
  const boon = option(260, "feat", "Plain Boon", { metadata: { abilityIncreases: [{ ability: "dex", amount: 1 }] }, choices: [
    { key: "boost", label: "Increase", kind: "ability", count: 1, amount: 2, values },
  ] });
  const answer: PcFeatureChoice = { key: "boost", selections: [{ key: "str", label: "str" }] };
  const BOON = "feature:boon" as PcOriginRef;
  const holder = (applied: string[]): PcBuild => withClass(classOf(), {
    originScores: { method: "manual", base: { str: 8, dex: 10, con: 12, int: 10, wis: 16, cha: 10 } },
    features: [{ id: "boon" as PcFeatureId, name: "Plain Boon", category: "feat", paragraphs: [], source: { name: "Plain Boon", catalogId: 260, applied }, choices: [answer] }],
  });
  const scores = { ...entity, abilityScores: { ...entity.abilityScores, str: 12, dex: 11 } };

  test("a plain ability answer without a cap or linked save gives its points back only when all answers are released", () => {
    const build = holder(["choice.boost.str"]);
    expect(pcReleaseAbilityAnswers({ build, entity: scores }, BOON, build.features[0].source, boon, [answer]).entity.abilityScores.str).toBe(12);
    expect(pcReleaseAbilityAnswers({ build, entity: scores }, BOON, build.features[0].source, boon, [answer], undefined, true).entity.abilityScores.str).toBe(10);
  });

  test("an unrelated lowering of the same ability is not taken for the award: only the decrease beyond the award's points", () => {
    const build = holder(["choice.boost.str", "fixed.dex"]);
    const lowered = { ...scores, abilityScores: { ...scores.abilityScores, str: 11 } };
    const decrease = new Map([["str", 1]] as const);
    const released = pcReleaseIncreaseMarks({ build, entity: lowered }, BOON, build.features[0].source, boon, [answer], new Map(decrease));
    expect(released.entity.abilityScores).toMatchObject({ str: 10, dex: 10 });
    // A decrease of the whole award takes nothing more, and each point counts once across two releases.
    const shared = new Map([["str", 2]] as const);
    const once = pcReleaseIncreaseMarks({ build, entity: { ...scores, abilityScores: { ...scores.abilityScores, str: 10 } } }, BOON, build.features[0].source, boon, [answer], shared);
    expect(once.entity.abilityScores).toMatchObject({ str: 10, dex: 10 });
    expect(shared.get("str")).toBe(0);
  });
});

describe("defenses and sense benefits", () => {
  const elements = ["acid", "cold", "fire"].map(value => ({ category: "resistances" as const, value: `resistances:${value}`, label: value }));
  const resistance = { kind: "proficiency" as const, key: "resist-1", count: 1, label: "Resistance", values: elements };
  const red = option(1700, "lineage", "Red", { metadata: {
    defenses: [{ category: "resistances", value: "fire" }], replacesParentGrants: ["resist-1"],
  } });
  const dragon = option(1701, "species", "Dragonborn", { choices: [
    { kind: "lineage", key: "lineage", count: 1, options: [red], label: "Ancestor" }, resistance,
  ] });
  const lineage = (id: number) => ({ key: "lineage", selections: [{ key: "pick-1", label: "Red", catalogId: id }] });

  test("only an offered lineage displaces a parent's element, and removal reopens the question", () => {
    const build = withClass(classOf(), { species: pcBuildOrigin(dragon) });
    const options = new Map([[red.id, red], [900, { ...red, id: 900 }]]);
    const offered = (id: number) => pcAcquireChoices(dragon, { build, options, characterLevel: 1, selections: [lineage(id)] }).map(c => c.key);
    expect(offered(900)).toContain("resist-1");
    expect(offered(red.id)).toEqual(["lineage"]);
    const answers = [{ key: resistance.key, selections: [{ key: "resistances:cold", label: "Wrong" }] }];
    const taken = acquire(dragon, pcWithOriginAnswers(build, "species", answers), { selections: answers });
    expect(taken.entity.resistances).toEqual([{ damageType: "cold" }]);
    const replaced = pcWithLineageReplacement(taken, dragon, [red]);
    expect(replaced.entity.resistances).toEqual([]);
    expect(replaced.build.species?.choices).toEqual([]);
    const restored = pcWithLineageReplacement(replaced, dragon, []);
    expect(pcAcquireChoices(dragon, { build: restored.build, characterLevel: 1 })).toContainEqual(resistance);
    expect(restored.entity.resistances).toEqual([]);
  });

  test("Boon of Energy Resistance counts distinct eligible keys, never user labels or extra picks", () => {
    const boon = option(1702, "feat", "Boon of Energy Resistance", { choices: [{ ...resistance, count: 2 }] });
    const take = (...values: string[]) => acquire(boon, withClass(), {
      selections: [{ key: resistance.key, selections: values.map(value => ({ key: `resistances:${value}`, label: "Forged" })) }],
    });
    const taken = take("cold", "fire");
    expect(taken.entity.resistances).toEqual([{ damageType: "cold" }, { damageType: "fire" }]);
    expect(taken.build.training.tools).toEqual([]);
    expect(take("cold", "cold").entity.resistances).toBeUndefined();
    expect(take("acid", "cold", "fire").entity.resistances).toBeUndefined();
    expect(take("force").entity.resistances).toBeUndefined();
  });

  describe("Scion's Planar Infusion", () => {
    const planes = [{ id: "the-outlands", label: "The Outlands" }, { id: "evil-outer-plane", label: "Evil Outer Plane" }];
    const spellGroups = planes.map(({ id, label }) => ({
      id: `cantrip-${id}`, label, branch: { groupId: "planar-infusion", alternativeId: id }, abilityChoiceKey: `spellcasting-ability-cantrip-${id}`,
    }));
    const scion = option(1703, "feat", "Scion of the Outer Planes", { metadata: {
      groups: [{ id: "planar-infusion", label: "Plane", alternatives: planes }],
      defenses: [
        { category: "resistances", value: "psychic", branch: spellGroups[0].branch },
        { category: "resistances", value: "necrotic", branch: spellGroups[1].branch },
      ],
      spellGroups,
      spellSuggestions: [{ spellGrant: { groupId: "cantrip-the-outlands" }, name: "Mage Hand", source: "PHB", mode: "known" },
        { spellGrant: { groupId: "cantrip-evil-outer-plane" }, name: "Chill Touch", source: "PHB", mode: "known" }],
    }, choices: spellGroups.map(({ abilityChoiceKey, branch }) => ({
      kind: "ability", key: abilityChoiceKey, label: "Spellcasting ability", count: 1, context: "spellcasting", branch,
      values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }],
    })) });
    const evil = { key: "branch.planar-infusion", selections: [{ key: "evil-outer-plane", label: "Evil Outer Plane" }] };
    const wisdom = { key: "spellcasting-ability-cantrip-evil-outer-plane", selections: [{ key: "wis", label: "Wisdom" }] };

    test("one branch answer determines both resistance and cantrip before the ability is chosen", () => {
      const selections = [{ key: "branch.planar-infusion", selections: [{ key: "the-outlands", label: "The Outlands" }] }];
      const taken = acquire(scion, withClass(), { selections });
      expect(taken.entity.resistances).toEqual([{ damageType: "psychic" }]);
      expect(taken.build.spellSources.flatMap(source => source.spells.map(spell => spell.name))).toEqual(["Mage Hand"]);
    });

    test("a non-first plane grants its resistance and cantrip with its chosen casting ability", () => {
      const selections = [evil, wisdom];
      const source = fresh(scion, withClass(), { selections }).find(line => line.kind === "spellSource");
      expect(source).toBeDefined();
      expect(source?.unticked).toBeUndefined();
      const taken = acquire(scion, withClass(), { selections });
      expect(taken.entity.resistances).toEqual([{ damageType: "necrotic" }]);
      expect(taken.build.spellSources).toMatchObject([{ ability: "wis", spells: [{ name: "Chill Touch" }] }]);
    });

    test("an inactive plane cannot answer for the selected one, which can still be answered later", () => {
      const selections = [evil, { key: "spellcasting-ability-cantrip-the-outlands", selections: [{ key: "int", label: "Intelligence" }] }];
      expect(fresh(scion, withClass(), { selections }).find(line => line.kind === "spellSource")?.unticked).toBe("choice");
      const { build } = acquire(scion, withClass(), { selections });
      expect(build.spellSources[0]).not.toHaveProperty("ability");
      const [feature] = build.features;
      const held = { ...build, features: [{ ...feature, choices: [evil] }] };
      const after = acquire(scion, held, { featureId: feature.id, selections: [wisdom] }, () => false);
      expect(after.build.spellSources).toEqual([{ ...build.spellSources[0], ability: "wis" }]);
    });
  });

  test("Keenness adds once to the best range and Stone Rune only describes its condition", () => {
    const keen = option(1704, "feat", "Keenness", { metadata: { senseEffects: [{ sense: "darkvision", mode: "add", distance: 60 }] } });
    const stone = option(1705, "optionalFeature", "Stone Rune", { metadata: {
      senseEffects: [{ sense: "darkvision", mode: "absolute", distance: 120, conditionNote: "While wearing or carrying the rune" }],
    } });
    const solo = acquire(keen, withClass());
    expect(solo.entity.senses).toEqual(["darkvision 60 ft."]);
    const taken = acquire(keen, withClass(), { entity: { ...entity, senses: ["Darkvision 90 ft. (in water)", "blindsight 10 ft."] } });
    expect(taken.entity.senses).toEqual(["Darkvision 150 ft. (in water)", "blindsight 10 ft."]);
    expect(acquire(keen, taken.build, { entity: taken.entity })).toEqual(taken);
    expect(fresh(stone, withClass()).find(line => line.kind === "sense")?.label).toContain("While wearing or carrying the rune");
    expect(acquire(stone, solo.build, { entity: solo.entity }).entity.senses).toEqual(["darkvision 60 ft."]);
  });
});

describe("keyed feature benefits (15)", () => {
  // The shapes `featureBenefits.ts` writes for the reviewed records (case A, B, Iron Mind, Unfettered Mind, J).
  const tool = (label: string): PcCatalogValue => ({ category: "tool", value: `tool:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, eligibility: "untrained" });
  const save = (ability: string, label: string): PcCatalogValue => ({ category: "save", value: `save:${ability}`, label, eligibility: "untrained" });
  const [tinker, alchemistValue, smithValue, potter] = ["Tinker's Tools", "Alchemist's Supplies", "Smith's Tools", "Potter's Tools"].map(tool);
  const fixedTool = (label: string) => ({ kind: "tool" as const, value: label.toLowerCase(), label, source: "XPHB", grantId: `tool-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
  const armorer = option(1501, "subclassFeature", "Tools of the Trade", { level: 3, metadata: { proficiencies: [
    { kind: "armor", value: "heavy", label: "Heavy" }, fixedTool("Smith's Tools"),
  ] }, choices: [{ kind: "proficiency", key: "tool-instead", label: "Instead of Smith's Tools", count: 1, substituteFor: "tool-smith-s-tools", values: [alchemistValue, tinker] }] });
  const alchemist = option(1502, "subclassFeature", "Tools of the Trade", { level: 3, metadata: { proficiencies: [fixedTool("Alchemist's Supplies"), fixedTool("Herbalism Kit")] },
    choices: [
      { kind: "proficiency", key: "tool-instead-1", label: "Instead of Alchemist's Supplies", count: 1, substituteFor: "tool-alchemist-s-supplies", values: [smithValue, tinker, potter] },
      { kind: "proficiency", key: "tool-instead-2", label: "Instead of Herbalism Kit", count: 1, substituteFor: "tool-herbalism-kit", values: [alchemistValue, smithValue, tinker, potter] },
    ] });
  const ironMind = option(1503, "subclassFeature", "Iron Mind", { level: 7, metadata: { proficiencies: [{ kind: "save", value: "wis", label: "Wisdom", grantId: "save-wis" }] },
    choices: [{ kind: "proficiency", key: "save-instead", label: "Instead of Wisdom", count: 1, substituteFor: "save-wis", values: [save("int", "Intelligence"), save("cha", "Charisma")] }] });
  const unfettered = option(1504, "subclassFeature", "Unfettered Mind", { level: 6, metadata: { proficiencies: [{ kind: "save", value: "int", label: "Intelligence", grantId: "save-int" }] },
    choices: [{ kind: "proficiency", key: "save-instead", label: "Instead of Intelligence", count: 1, substituteFor: "save-int",
      values: [save("str", "Strength"), save("dex", "Dexterity"), save("con", "Constitution"), save("wis", "Wisdom"), save("cha", "Charisma")] }] });
  const survivor = option(1505, "classFeature", "Disciplined Survivor", { level: 14, metadata: { proficiencies: (["str", "dex", "con", "int", "wis", "cha"] as const)
    .map(ability => ({ kind: "save" as const, value: ability, label: ability, grantId: `save-${ability}` })) } });
  const pick = (key: string, ...values: PcCatalogValue[]): PcFeatureChoice => ({ key, selections: values.map(value => ({ key: value.value, label: value.label })) });
  const tools = (...names: string[]) => ({ training: { armor: [], weapons: [], tools: names, languages: [] } });
  const at = (level: number, patch: Partial<PcBuild> = {}) => withClass(classOf({ level }), patch);
  const subs = (detail: PcCatalogOptionDetail, build: PcBuild) => pcOpenSubstitutes(detail, { build, classId: ID, characterLevel: pcLevel(build) });
  const pcLevel = (build: PcBuild) => build.classes.reduce((sum, entry) => sum + entry.level, 0);
  const choiceLines = (detail: PcCatalogOptionDetail, build: PcBuild, selections: PcFeatureChoice[]) =>
    resolveAcquirePlan(detail, { build, entity, classId: ID, characterLevel: pcLevel(build), selections }).lines.filter(line => line.apply && line.key.includes(":choice."));

  test("case A: without Smith's Tools the Armorer gets them and heavy armor, and no substitute is asked", () => {
    const build = at(3);
    expect(subs(armorer, build)).toEqual([]);
    expect(choiceLines(armorer, build, [pick("tool-instead", tinker)])).toEqual([]);
    const taken = acquire(armorer, build, { classId: ID, selections: [pick("tool-instead", tinker)] });
    expect([taken.build.training.armor, taken.build.training.tools]).toEqual([["Heavy"], ["Smith's Tools"]]);
    const feature = taken.build.features.find(entry => entry.source.catalogId === armorer.id)!;
    expect(feature.source.applied).toEqual(["grant.tool-smith-s-tools=tool:smith-s-tools"]);
    // Reopening asks nothing: the option gave the tool itself.
    expect(subs(armorer, taken.build)).toEqual([]);
  });

  test("case A: with Smith's Tools held, one different artisan's tool, and Smith's Tools listed once", () => {
    const build = at(3, tools("Smith's Tools"));
    expect(subs(armorer, build)).toEqual(["tool-instead"]);
    // The primary itself is no substitute.
    expect(choiceLines(armorer, build, [pick("tool-instead", { ...smithValue, label: "Smithing" })])).toEqual([]);
    const taken = acquire(armorer, build, { classId: ID, selections: [pick("tool-instead", tinker)] });
    expect([taken.build.training.armor, taken.build.training.tools]).toEqual([["Heavy"], ["Smith's Tools", "Tinker's Tools"]]);
  });

  test.each([[[], 0], [["Alchemist's Supplies"], 1], [["Alchemist's Supplies", "Herbalism Kit"], 2]] as const)(
    "case B: with %j held, %i distinct substitute picks; both base tools are present once", (held, count) => {
      const build = at(3, tools(...held));
      expect(subs(alchemist, build)).toHaveLength(count);
      const selections = [pick("tool-instead-1", tinker), pick("tool-instead-2", potter)];
      const taken = acquire(alchemist, build, { classId: ID, selections });
      const added = ["Tinker's Tools", "Potter's Tools"].slice(0, count);
      expect([...taken.build.training.tools].sort()).toEqual([...new Set([...held, "Alchemist's Supplies", "Herbalism Kit", ...added])].sort());
      // Reopening the answered feature adds no picks.
      const owner = taken.build.features.find(entry => entry.source.catalogId === alchemist.id)!;
      const again = resolveAcquirePlan(alchemist, { build: taken.build, entity, classId: ID, featureId: owner.id, characterLevel: 3, selections, answered: true }).lines;
      expect(again.filter(line => line.apply && !line.alreadyPresent)).toEqual([]);
      expect(subs(alchemist, { ...taken.build })).toHaveLength(count);
    });

  test("case B: a duplicate substitute cannot fill two slots, and a held or just-granted tool is no substitute", () => {
    const build = at(3, tools("Alchemist's Supplies", "Herbalism Kit"));
    expect(choiceLines(alchemist, build, [pick("tool-instead-1", tinker), pick("tool-instead-2", tinker)]).map(line => line.label)).toEqual(["Tinker's Tools"]);
    expect(choiceLines(alchemist, build, [pick("tool-instead-2", alchemistValue)])).toEqual([]);
    // With only Herbalism Kit held, the Alchemist's Supplies this option grants first cannot be its substitute.
    expect(choiceLines(alchemist, at(3, tools("Herbalism Kit")), [pick("tool-instead-2", alchemistValue)])).toEqual([]);
  });

  test("Iron Mind with Wisdom saves held gives Intelligence or Charisma instead, never a second rank", () => {
    const held = at(7, { saves: { wis: { rank: "proficient" } } });
    expect(subs(ironMind, held)).toEqual(["save-instead"]);
    const taken = acquire(ironMind, held, { classId: ID, selections: [pick("save-instead", save("int", "Intelligence"))] });
    expect(taken.build.saves).toEqual({ wis: { rank: "proficient" }, int: { rank: "proficient" } });
    const fresh7 = acquire(ironMind, at(7), { classId: ID, selections: [pick("save-instead", save("cha", "Charisma"))] });
    expect(fresh7.build.saves).toEqual({ wis: { rank: "proficient" } });
    expect(subs(ironMind, fresh7.build)).toEqual([]);
  });

  test("Unfettered Mind with Intelligence held takes one missing save, never one held already", () => {
    const held = at(6, { saves: { int: { rank: "proficient" }, wis: { rank: "proficient" } } });
    expect(choiceLines(unfettered, held, [pick("save-instead", save("wis", "Wisdom"))])).toEqual([]);
    expect(choiceLines(unfettered, held, [pick("save-instead", save("con", "Constitution"))]).map(line => line.apply)).toEqual([{ kind: "save", ability: "con" }]);
  });

  test("Disciplined Survivor adds the missing saves and leaves held ones at their rank", () => {
    const held = at(14, { saves: { str: { rank: "proficient" }, dex: { rank: "expertise" } } });
    const lines = resolveAcquirePlan(survivor, { build: held, entity, classId: ID, characterLevel: 14 }).lines.filter(line => line.kind === "save");
    expect(lines.filter(line => !line.alreadyPresent).map(line => line.label)).toEqual(["CON saving throws", "INT saving throws", "WIS saving throws", "CHA saving throws"]);
    const taken = acquire(survivor, held, { classId: ID });
    expect(Object.fromEntries(Object.entries(taken.build.saves).map(([ability, input]) => [ability, input?.rank])))
      .toEqual({ str: "proficient", dex: "expertise", con: "proficient", int: "proficient", wis: "proficient", cha: "proficient" });
  });

  describe("attunement limits (case J)", () => {
    const limit = (id: number, name: string, attunementLimit: number, level = 10) => option(id, "classFeature", name, { level, metadata: { attunementLimit } });
    const adept = limit(1510, "Magic Item Adept", 4);
    const artifice = limit(1511, "Advanced Artifice", 5, 14);
    const master = limit(1512, "Magic Item Master", 6, 18);
    const homebrew = limit(1513, "Ringbearer", 4);
    const sheetLimit = (build: PcBuild) => calculatePcSheet(entity, build, initialPcPlayState()).attunement.limit;
    const take = (build: PcBuild, ...details: PcCatalogOptionDetail[]) => details.reduce((next, detail) => acquire(detail, next, { classId: ID }).build, build);

    test("limits 4, 5, 6 by level, then 5 without the 18th-level feature; equal limits never sum", () => {
      const ten = take(at(10), adept);
      expect(ten.features[0].source.applied).toEqual(["attunement.4"]);
      expect(sheetLimit(ten)).toBe(4);
      expect(sheetLimit(take(at(14), adept, artifice))).toBe(5);
      const eighteen = take(at(18), adept, artifice, master);
      expect(sheetLimit(eighteen)).toBe(6);
      expect(sheetLimit({ ...eighteen, features: eighteen.features.filter(feature => feature.source.catalogId !== master.id) })).toBe(5);
      expect(sheetLimit(take(at(10), adept, homebrew))).toBe(4);
    });

    test("a manual limit wins, a declined feature grants nothing, and refresh follows the catalog's limit", () => {
      const ten = take(at(10), adept);
      expect(sheetLimit({ ...ten, attunementLimit: 3 })).toBe(3);
      expect(sheetLimit(acquire(adept, at(10), { classId: ID }, () => false).build)).toBe(3);
      const feature = `feature:${ten.features[0].id}` as const;
      const raised = refreshPcOrigin(ten, feature, { ...adept, revision: 2, metadata: { attunementLimit: 5 } })!;
      expect(raised.features[0].source.applied).toEqual(["attunement.5"]);
      expect(sheetLimit(refreshPcOrigin(ten, feature, { ...adept, revision: 3, metadata: {} })!)).toBe(3);
    });

    test("15-R1: a feature the class's plan grants carries its own limit from creation, with no request of its own", () => {
      const artificer = option(1514, "class", "Artificer", { references: [gains(10, adept)] });
      const build = withClass(classOf({ level: 10, origin: { name: "Artificer", catalogId: artificer.id, choices: [] } }));
      const context = { build, entity, classId: ID, characterLevel: 10 };
      const lines = resolveAcquirePlan(artificer, context).lines.filter(line => line.key === `${artificer.id}:feature:${adept.id}`);
      const { build: next } = applyAcquireLines(artificer, context, lines, { recordAwards: true, options: new Map([[adept.id, adept]]), spells: new Map(), newId: prefix => `${prefix}-1` });
      expect(next.features.map(feature => feature.source.applied)).toEqual([["attunement.4", `award.class:${ID}`]]);
      expect(pcAttunementLimit(next)).toBe(4);
    });
  });

  describe("fix round 1 (15-R3, R4, R9)", () => {
    const held = (ironMindAnswer: string) => {
      const start = at(7, { saves: { wis: { rank: "proficient" } } });
      const selections = [pick("save-instead", save(ironMindAnswer, ironMindAnswer.toUpperCase()))];
      const taken = acquire(ironMind, start, { classId: ID, selections }).build;
      return { taken, featureId: taken.features[0].id, selections };
    };
    const replay = (build: PcBuild, featureId: PcFeatureId, selections: PcFeatureChoice[], answered = true) =>
      resolveAcquirePlan(ironMind, { build, entity, classId: ID, featureId, characterLevel: 7, selections, answered }).lines.filter(line => line.kind === "save").map(line => line.key);

    test("15-R3: a taken substitute stays its owner's claim after the trigger goes and is flagged; a new pick needs the trigger", () => {
      const { taken, featureId, selections } = held("int");
      const cleared = { ...taken, saves: { ...taken.saves, wis: { rank: "none" as const } } };
      expect(replay(cleared, featureId, selections)).toContain(`${ironMind.id}:save:choice.save-instead.save:int`);
      expect(pcTrainingClaims(cleared, new Map([[ironMind.id, ironMind]])).identities).toContain("save:int");
      expect(pcSubstitutesForReview(ironMind, { build: cleared, featureId, classId: ID, characterLevel: 7 })).toEqual(["save-instead"]);
      expect(pcSubstitutesForReview(ironMind, { build: taken, featureId, classId: ID, characterLevel: 7 })).toEqual([]);
      // A changed answer is judged now: without the trigger, Charisma makes no line.
      expect(replay(cleared, featureId, [pick("save-instead", save("cha", "Charisma"))], false)).not.toContain(`${ironMind.id}:save:choice.save-instead.save:cha`);
      // A substitute the option's own grant closed was never taken: a stray answer is neither replayed nor flagged.
      const granted = acquire(ironMind, at(7), { classId: ID }).build;
      const own = granted.features[0].id;
      expect(replay(granted, own, selections)).toEqual([`${ironMind.id}:save:wis`]);
      expect(pcSubstitutesForReview(ironMind, { build: granted, featureId: own, classId: ID, characterLevel: 7, selections })).toEqual([]);
    });

    test("15-R4: a grant mark names the training it gave; one the refreshed option no longer has is obsolete", () => {
      const granted = acquire(ironMind, at(7), { classId: ID }).build;
      const source = granted.features[0].source;
      expect(source.applied).toEqual(["grant.save-wis=save:wis"]);
      expect(pcObsoleteGrantMarks(source, ironMind)).toEqual([]);
      expect(pcObsoleteGrantMarks(source, { ...ironMind, metadata: {} })).toEqual([{ mark: "grant.save-wis=save:wis", identity: "save:wis" }]);
      expect(pcObsoleteGrantMarks(source, { ...ironMind, metadata: { proficiencies: [{ kind: "save", value: "cha", label: "Charisma", grantId: "save-wis" }] } }))
        .toEqual([{ mark: "grant.save-wis=save:wis", identity: "save:wis" }]);
    });

    test("15-R4 (Q57): a second claim's share mark names its fixed grant for refresh alone; the substitute's trigger still reads the grant mark", () => {
      const { taken, featureId } = held("int");
      const ref = `feature:${featureId}` as const;
      const wis = resolveAcquirePlan(ironMind, { build: taken, entity, classId: ID, featureId, characterLevel: 7, answered: true }).lines.filter(line => line.key === `${ironMind.id}:save:wis`);
      const shared = pcWithShareMarks(taken, ref, ironMind, wis);
      expect(shared.features[0].source.applied).toEqual(["share.save-wis=save:wis"]);
      expect(pcWithShareMarks(shared, ref, ironMind, wis)).toBe(shared);
      expect(pcOpenSubstitutes(ironMind, { build: shared, featureId, classId: ID, characterLevel: 7 })).toEqual(["save-instead"]);
      expect(pcSubstitutesForReview(ironMind, { build: shared, featureId, classId: ID, characterLevel: 7 })).toEqual([]);
      expect(pcObsoleteGrantMarks(shared.features[0].source, ironMind)).toEqual([]);
      expect(pcObsoleteGrantMarks(shared.features[0].source, { ...ironMind, metadata: {} })).toEqual([{ mark: "share.save-wis=save:wis", identity: "save:wis" }]);
      // The owner that gave the grant itself keeps its grant mark alone, and another option's owner is never marked.
      const granted = acquire(ironMind, at(7), { classId: ID }).build;
      expect(pcWithShareMarks(granted, `feature:${granted.features[0].id}`, ironMind, wis)).toBe(granted);
      expect(pcWithShareMarks(taken, ref, { ...ironMind, id: ironMind.id + 1 }, wis)).toBe(taken);
    });

    test("15-R9: a grant over a half save records the half rank; release gives it back and leaves Expertise set by hand", () => {
      const taken = acquire(ironMind, at(7, { saves: { wis: { rank: "half" } } }), { classId: ID }).build;
      expect(taken.saves.wis?.rank).toBe("proficient");
      const source = taken.features[0].source;
      expect(source.applied).toEqual(["grant.save-wis=save:wis", "rank.save:wis=half"]);
      const ranks = pcPriorRanks([source]);
      expect(pcWithoutReleasedTraining(taken, ["save:wis"], new Set(), ranks).saves.wis?.rank).toBe("half");
      expect(pcWithoutReleasedTraining({ ...taken, saves: { wis: { rank: "expertise" } } }, ["save:wis"], new Set(), ranks).saves.wis?.rank).toBe("expertise");
      expect(pcWithoutReleasedTraining(acquire(ironMind, at(7), { classId: ID }).build, ["save:wis"], new Set()).saves.wis?.rank).toBe("none");
    });

    test("15-R11: Implements of Mercy's Insight over a half rank records it; its Medicine, held at none, records nothing", () => {
      const named = (kind: "skill" | "tool", label: string) => ({ kind, value: label.toLowerCase(), label, grantId: `${kind}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
      const mercy = option(1506, "subclassFeature", "Implements of Mercy", { level: 3, metadata: { proficiencies: [named("skill", "Insight"), named("skill", "Medicine"), named("tool", "Herbalism Kit")] } });
      const taken = acquire(mercy, at(3, { skills: { insight: { rank: "half" } } }), { classId: ID }).build;
      expect([taken.skills.insight?.rank, taken.skills.medicine?.rank]).toEqual(["proficient", "proficient"]);
      const source = taken.features[0].source;
      expect(source.applied).toEqual(["grant.skill-insight=skill:insight", "grant.skill-medicine=skill:medicine", "grant.tool-herbalism-kit=tool:herbalism-kit", "rank.skill:insight=half"]);
      const released = pcWithoutReleasedTraining(taken, ["skill:insight", "skill:medicine"], new Set(), pcPriorRanks([source]));
      expect([released.skills.insight?.rank, released.skills.medicine?.rank]).toEqual(["half", "none"]);
      // Expertise set by hand after the grant stays when the grant goes.
      const expert = { ...taken, skills: { ...taken.skills, insight: { rank: "expertise" as const } } };
      expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(), pcPriorRanks([source])).skills.insight?.rank).toBe("expertise");
    });

    test("15-R9: a baseline rank moves to a surviving claimant, prefers a visible one, and goes when its value is no longer held", () => {
      const taken = acquire(ironMind, at(7, { saves: { wis: { rank: "half" } } }), { classId: ID }).build;
      const first = taken.features[0];
      const other = (id: string, name: string): PcFeature => ({ id: id as PcFeatureId, name, source: { name, catalogId: survivor.id }, category: "class", choices: [], paragraphs: [] });
      const both: PcBuild = { ...taken, features: [...taken.features, other("f-b", "Second"), other("f-c", "Third")] };
      const wis = new Set(["save:wis"]);
      const [b, c] = (["f-b", "f-c"] as PcFeatureId[]).map((id): PcOriginRef => `feature:${id}`);
      const marks = (build: PcBuild) => build.features.map(feature => [feature.name, (feature.source.applied ?? []).filter(mark => mark.startsWith("rank."))]);
      // The first owner leaves: the second, which claims Wisdom too, carries the baseline; unchanged otherwise.
      const left: PcBuild = { ...both, features: both.features.filter(feature => feature.id !== first.id) };
      const claims = new Map<PcOriginRef, ReadonlySet<string>>([[b, wis], [c, wis]]);
      const carried = pcWithCarriedRanks(both, left, claims);
      expect(marks(carried)).toEqual([["Second", ["rank.save:wis=half"]], ["Third", []]]);
      expect(pcWithCarriedRanks(both, carried, claims)).toBe(carried);
      // A preferred (visible) claimant is chosen over an earlier one.
      expect(marks(pcWithCarriedRanks(both, left, claims, owner => owner.ref === c))).toEqual([["Second", []], ["Third", ["rank.save:wis=half"]]]);
      // An owner that stays but loses its claim (a refresh) hands it over.
      const lost = new Map<PcOriginRef, ReadonlySet<string>>([[`feature:${first.id}`, new Set()], [b, wis], [c, new Set()]]);
      expect(marks(pcWithCarriedRanks(both, both, lost))).toEqual([["Iron Mind", []], ["Second", ["rank.save:wis=half"]], ["Third", []]]);
      // Released (back to half), lowered to none by hand, or claimed by nobody: the baseline goes.
      for (const rank of ["half", "none"] as const) {
        expect(marks(pcWithCarriedRanks(both, { ...carried, saves: { wis: { rank } } }, claims))).toEqual([["Second", []], ["Third", []]]);
      }
      expect(marks(pcWithCarriedRanks(both, carried, new Map()))).toEqual([["Second", []], ["Third", []]]);
      // Expertise set by hand is still held: the claimant keeps it. An owner not read moves nothing.
      expect(marks(pcWithCarriedRanks(both, { ...carried, saves: { wis: { rank: "expertise" } } }, claims))).toEqual([["Second", ["rank.save:wis=half"]], ["Third", []]]);
      expect(pcWithCarriedRanks(both, left, undefined)).toBe(left);
    });
  });
});

describe("counters on the feature's own class", () => {
  test("a cost links only the unique pool of that class, including a pool accepted later, and refresh releases only that link", () => {
    const other = "second" as PcClassId;
    const classes = [classOf(), classOf({ id: other })];
    const resource = rules.resources![0];
    const consumer = option(851, "optionalFeature", "Channel", { metadata: { consumes: [{ resourceKey: resource.key, amount: 2 }] } });
    const first = acquire(runeguard, withClass(classes[0], { classes }), { classId: ID }, key => key.includes(":pool:")).build;
    const shared = option(854, "classFeature", "Shared Strike", { parent: runeguard, metadata: consumer.metadata });
    expect(acquire(shared, first).build.features[0].poolIds).toBeUndefined();
    const waiting = acquire(consumer, first, { classId: other }).build;
    expect(waiting.features[0].poolIds).toBeUndefined();
    const accepted = acquire(runeguard, waiting, { classId: other }, key => key.includes(":pool:")).build;
    const ref = `feature:${accepted.features[0].id}` as const;
    const [left, right] = accepted.pools;
    expect(accepted.features[0].poolIds).toEqual([right.id]);
    expect(refreshPcOrigin(accepted, ref, consumer)!.features[0].poolIds).toEqual([right.id]);
    const retired = refreshPcOrigin(accepted, `class:${other}`, { ...runeguard, metadata: {} })!;
    expect(retired.pools).toEqual([left]);
    expect(retired.features[0].poolIds).toEqual([]);
    const manual = { ...right, capacity: 6, scaling: undefined };
    const changed = detachRemovedClasses(accepted, { ...accepted, pools: [left, manual] }, entity);
    const customized = refreshPcOrigin(changed, `class:${other}`, { ...runeguard, metadata: {} })!;
    expect(customized.pools).toEqual([left, manual]);
    expect(customized.features[0].poolIds).toEqual([right.id]);
    const edited = { ...accepted, features: [{ ...accepted.features[0], poolIds: [left.id, right.id] }] };
    expect(refreshPcOrigin(edited, ref, { ...consumer, metadata: {} })!.features[0].poolIds).toEqual([left.id]);
    const ambiguous = { ...waiting, pools: [...accepted.pools, { ...right, id: "duplicate" as PcManualPoolId }] };
    expect(refreshPcOrigin(ambiguous, ref, consumer)!.features[0].poolIds ?? []).toEqual([]);
  });

  test("13-F001: a held class feature added with its own class follows the sole class of its parent, so its cost links that pool; an ambiguous owner stays unlinked", () => {
    const burst = option(855, "classFeature", "Rune Burst", { parent: runeguard, metadata: { consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const held = (build: PcBuild, patch: Partial<PcFeature> = {}): PcBuild => ({ ...build, features: [...build.features, {
      id: "feature-burst" as PcFeatureId, name: burst.name, category: "class", source: pcWithFeatureMarks(pcCatalogOrigin(burst), burst), choices: [], paragraphs: [], ...patch,
    }] });
    const sole = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build;
    expect(pcOwningClassId(burst, sole)).toBe(ID);
    const linked = acquire(burst, held(sole), { featureId: "feature-burst" as PcFeatureId }).build;
    expect(linked.features.at(-1)).toMatchObject({ classId: ID, poolIds: [sole.pools[0].id] });

    const classes = [classOf(), classOf({ id: "second" as PcClassId })];
    const two = acquire(runeguard, withClass(classes[0], { classes }), { classId: ID }, key => key.includes(":pool:")).build;
    expect(pcOwningClassId(burst, two)).toBeUndefined();
    const ambiguous = acquire(burst, held(two), { featureId: "feature-burst" as PcFeatureId }).build.features.at(-1);
    expect(ambiguous?.classId).toBeUndefined();
    expect(ambiguous?.poolIds ?? []).toEqual([]);
    // Nothing to link: a feature without costs or counters is not given a class.
    expect(pcOwningClassId({ ...burst, metadata: {} }, sole)).toBeUndefined();
  });

  test("13-F001: an explicit unlink of a feature added with its own class survives level-up, a refresh and a later acquisition", () => {
    const burst = option(855, "classFeature", "Rune Burst", { parent: runeguard, metadata: { consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const first = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build;
    const feature: PcFeature = { id: "feature-burst" as PcFeatureId, name: burst.name, category: "class", source: pcWithFeatureMarks(pcCatalogOrigin(burst), burst), choices: [], paragraphs: [] };
    const linked = acquire(burst, { ...first, features: [feature] }, { featureId: feature.id }).build;
    const untracked = detachRemovedClasses(linked, { ...linked, features: [{ ...linked.features[0], poolIds: [] }] }, entity);
    expect(untracked.features[0].source.applied).toContain("unlinked.runes");
    const levelled = refreshPcOrigin({ ...untracked, classes: [{ ...untracked.classes[0], level: 4 }] }, `class:${ID}`, runeguard)!;
    expect(levelled.features[0].poolIds).toEqual([]);
    expect(refreshPcOrigin(levelled, `feature:${feature.id}`, burst)!.features[0].poolIds).toEqual([]);
    expect(acquire(burst, levelled, { featureId: feature.id }).build.features[0].poolIds).toEqual([]);
  });

  test("an explicit unlink survives the class pool leaving and returning, while a new consumer can use it", () => {
    const consumer = option(851, "optionalFeature", "Channel", { metadata: { consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const first = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build;
    const linked = acquire(consumer, first, { classId: ID }).build;
    const untracked = detachRemovedClasses(linked, { ...linked, features: [{ ...linked.features[0], poolIds: [] }] }, entity);
    const removed = refreshPcOrigin(untracked, `class:${ID}`, { ...runeguard, metadata: {} })!;
    expect(removed.pools).toEqual([]);
    const returned = acquire(runeguard, removed, { classId: ID }, key => key.includes(":pool:")).build;
    const second = acquire({ ...consumer, id: 852 }, returned, { classId: ID }).build;
    expect(second.features.map(feature => feature.poolIds)).toEqual([[], [returned.pools[0].id]]);
  });

  test("Giant Stature follows Intelligence with a minimum of one, and Portent changes at Wizard 14 even in a multiclass build", () => {
    const wizard = classOf({ level: 13 });
    const artificer = classOf({ id: "art" as PcClassId, level: 3, origin: { name: "Artificer" } });
    const counter = (id: number, name: string, capacity: NonNullable<PcCatalogMetadata["resources"]>[number]["capacity"]) =>
      option(id, "subclassFeature", name, { metadata: { resources: [{ key: "uses", label: name, capacity, recovery: [{ on: "long", kind: "all" }] }] } });
    const portent = counter(852, "Portent", { kind: "table", by: "classLevel", table: [0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3] });
    const giant = counter(853, "Giant Stature", { kind: "formula", by: "classLevel", factor: 0, ability: "int", minimum: 1 });
    const base = withClass(wizard, { classes: [wizard, artificer], levels: classRecords(wizard, artificer) });
    const before = acquire(giant, acquire(portent, base, { classId: ID }).build, { classId: artificer.id }).build;
    const [dice, stature] = before.pools;
    expect(before.features.map(feature => feature.poolIds)).toEqual([[dice.id], [stature.id]]);
    const totals = (build: PcBuild, int: number) => calculatePcSheet({ ...entity, abilityScores: { ...entity.abilityScores, int } }, build,
      { ...initialPcPlayState(), spent: { [dice.id]: 1 } }).pools.filter(pool => pool.kind === "manual").map(pool => [pool.id, pool.capacity, pool.current]);
    expect(totals(before, 6)).toEqual([[dice.id, 2, 1], [stature.id, 1, 1]]);
    const after = refreshPcOrigin({ ...before, classes: [{ ...wizard, level: 14 }, artificer] }, `feature:${before.features[0].id}`, portent)!;
    expect(totals(after, 18)).toEqual([[dice.id, 3, 2], [stature.id, 4, 4]]);
    expect(fresh(portent, after, { featureId: before.features[0].id })).toEqual([]);
  });
});

// catalog-effects-gaps 04 (design §4): a linked feature's dice by class level are a server-owned mark that comes and goes
// with the option's `featureDice`, read only with the class the feature follows and from the level it is held.
describe("feature dice and the Fighter pools (catalog-effects-gaps 04)", () => {
  const die = (count: number, faces: 6 | 8 | 10 | 12) => ({ count, faces });
  // The reviewed Combat Superiority row: filler at 1–2, then four d8, five at 7, d10 at 10, six at 15, d12 at 18.
  const superiorityDice = Array.from({ length: 18 }, (_, index) => {
    const level = index + 1;
    return die(level >= 15 ? 6 : level >= 7 ? 5 : 4, level >= 18 ? 12 : level >= 10 ? 10 : 8);
  });
  const superiority = option(861, "subclassFeature", "Combat Superiority", { level: 3, metadata: {
    resources: [{ key: "superiority-dice", label: "Superiority Dice", capacity: { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 6] },
      recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] }],
    featureDice: superiorityDice,
  } });
  const sneakDice = Array.from({ length: 20 }, (_, index) => die(Math.ceil((index + 1) / 2), 6));
  const sneak = option(862, "classFeature", "Sneak Attack", { level: 1, metadata: { featureDice: sneakDice } });
  const FIGHTER = "fighter" as PcClassId;
  const ROGUE = "rogue" as PcClassId;
  const fighter = (level: number) => classOf({ id: FIGHTER, level, origin: { name: "Fighter", catalogId: 860, choices: [] } });
  const rogue = (level: number) => classOf({ id: ROGUE, level, origin: { name: "Rogue", catalogId: 863, choices: [] } });
  const held = (detail: PcCatalogOptionDetail, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: `feature-${detail.id}` as PcFeatureId, name: detail.name, category: "class", level: detail.level, classId: ROGUE,
    source: pcWithFeatureMarks(pcCatalogOrigin(detail), detail), choices: [], paragraphs: [], ...patch,
  });

  test("Brakka's Combat Superiority brings one Superiority Dice pool on its class and its dice mark: four d8 at 3, five d10 at 13, six d12 at 18", () => {
    const build = withClass(fighter(3));
    const { build: taken } = acquire(superiority, build, { classId: FIGHTER });
    expect(taken.pools).toEqual([expect.objectContaining({
      label: "Superiority Dice", resourceKey: "superiority-dice", source: expect.objectContaining({ catalogId: superiority.id }),
      scaling: expect.objectContaining({ classId: FIGHTER }), recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
    })]);
    const [feature] = taken.features;
    expect(feature).toMatchObject({ classId: FIGHTER, poolIds: [taken.pools[0].id] });
    expect(feature.source.applied).toEqual([pcFeatureDiceMark(superiorityDice)]);
    const at = (level: number) => pcFeatureDice(feature, [fighter(level)]);
    expect([3, 7, 10, 15, 13, 17, 18, 20].map(at)).toEqual([die(4, 8), die(5, 8), die(5, 10), die(6, 10), die(5, 10), die(6, 10), die(6, 12), die(6, 12)]);
    const capacity = (level: number) => calculatePcSheet(entity, { ...taken, classes: [fighter(level)] }, initialPcPlayState())
      .pools.find(pool => pool.id === taken.pools[0].id)?.capacity;
    expect([3, 7, 13, 15, 18].map(capacity)).toEqual([4, 5, 5, 6, 6]);
    // Declining the pool line keeps the feature and its dice, without a counter; a later plan offers the pool again.
    const declined = acquire(superiority, build, { classId: FIGHTER }, key => !key.includes(":pool:")).build;
    expect(declined.pools).toEqual([]);
    expect(declined.features[0].poolIds ?? []).toEqual([]);
    expect(pcFeatureDice(declined.features[0], [fighter(3)])).toEqual(die(4, 8));
    expect(resolveAcquirePlan(superiority, { build: declined, entity, characterLevel: 3, classId: FIGHTER, featureId: declined.features[0].id }).lines
      .filter(line => line.kind === "pool").map(line => [line.label, !!line.alreadyPresent])).toEqual([["Superiority Dice", false]]);
  });

  test("Nyx's Sneak Attack follows the Rogue's level only, from the level it is held, and nothing reads without a link or a sound mark", () => {
    const feature = held(sneak);
    const read = (...classes: PcClass[]) => pcFeatureDice(feature, classes);
    expect([1, 4, 5, 6, 7].map(level => read(rogue(level)))).toEqual([die(1, 6), die(2, 6), die(3, 6), die(3, 6), die(4, 6)]);
    // Rogue 6 / Fighter 1 still reads Rogue 6, and Undo to Rogue 4 reads 2d6 again.
    expect(read(rogue(6), fighter(1))).toEqual(die(3, 6));
    expect(read(rogue(4), fighter(1))).toEqual(die(2, 6));
    // No class link, a link to a class the build lacks, a feature not yet reached, or a typed namesake read nothing.
    expect(pcFeatureDice({ ...feature, classId: undefined }, [rogue(6)])).toBeUndefined();
    expect(read(fighter(6))).toBeUndefined();
    expect(pcFeatureDice({ ...feature, level: 3 }, [rogue(2)])).toBeUndefined();
    expect(pcFeatureDice({ ...feature, source: { name: "Sneak Attack" } }, [rogue(6)])).toBeUndefined();
    // A forged, malformed or doubled mark reads as none.
    for (const applied of [["effect.dice=1d7"], ["effect.dice=0d6"], ["effect.dice=21d6"], ["effect.dice="], ["effect.dice=1d6,x"],
      [`effect.dice=${Array(21).fill("1d6").join(",")}`], [pcFeatureDiceMark(sneakDice), pcFeatureDiceMark([die(9, 6)])]]) {
      expect(pcFeatureDiceTable({ applied })).toBeUndefined();
      expect(pcFeatureDice({ ...feature, source: { ...feature.source, applied } }, [rogue(6)])).toBeUndefined();
    }
  });

  test("a hand-made table of 1d6 from 1 and 2d6 from 5 reads 1d6 at Paladin 4 and keeps its last entry above its length", () => {
    const homebrew = option(864, "classFeature", "Radiant Burst", { metadata: { featureDice: [die(1, 6), die(1, 6), die(1, 6), die(1, 6), die(2, 6)] } });
    const feature = held(homebrew, { classId: ID, level: undefined });
    expect([1, 4, 5, 9, 20].map(level => pcFeatureDice(feature, [classOf({ level })]))).toEqual([die(1, 6), die(1, 6), die(2, 6), die(2, 6), die(2, 6)]);
  });

  test("refresh replaces or drops the mark and keeps the other marks; an option without dice leaves none; class loss reads nothing", () => {
    const base = withClass(rogue(5));
    const feature = { ...held(sneak), source: { ...held(sneak).source, applied: [...held(sneak).source.applied!, "unlinked.focus"] } };
    const build = { ...base, features: [feature] };
    const ref = `feature:${feature.id}` as const;
    const changed = refreshPcOrigin(build, ref, { ...sneak, revision: 2, metadata: { featureDice: [die(2, 8)] } })!;
    expect(changed.features[0].source.applied).toEqual(["unlinked.focus", pcFeatureDiceMark([die(2, 8)])]);
    expect(pcFeatureDice(changed.features[0], changed.classes)).toEqual(die(2, 8));
    const dropped = refreshPcOrigin(build, ref, { ...sneak, revision: 2, metadata: {} })!;
    expect(dropped.features[0].source.applied).toEqual(["unlinked.focus"]);
    expect(pcFeatureDice(dropped.features[0], dropped.classes)).toBeUndefined();
    expect(pcWithOptionMarks(pcCatalogOrigin(runes), runes).applied).toBeUndefined();
    // Removing the Rogue clears the feature's class link, so its dice read nothing.
    const removed = detachRemovedClasses(build, { ...build, classes: [] }, entity);
    expect(removed.features[0].classId).toBeUndefined();
    expect(pcFeatureDice(removed.features[0], removed.classes)).toBeUndefined();
  });

  test("a class losing Combat Superiority takes its pool; Undo below 3 leaves the pool nothing to count", () => {
    const { build: taken } = acquire(superiority, withClass(fighter(3)), { classId: FIGHTER });
    const removed = detachRemovedClasses(taken, { ...taken, classes: [] }, entity);
    expect(removed.pools).toEqual([]);
    expect(removed.features[0].classId).toBeUndefined();
    expect(pcFeatureDice(taken.features[0], [fighter(2)])).toBeUndefined();
  });
});

describe("initiative, Jack of All Trades and movement go with their accepted owner (08)", () => {
  const sheet = (build: PcBuild, of = entity) => calculatePcSheet(of, build, initialPcPlayState());
  const alert = option(801, "feat", "Alert", { source: "XPHB", metadata: { initiative: "proficiency" } });
  const alert2014 = option(802, "feat", "Alert", { source: "PHB", metadata: { initiative: "plusFive" } });
  const harengon = option(803, "species", "Harengon", { metadata: { speeds: { walk: 30 }, initiative: "proficiency" } });
  const owlin = option(804, "species", "Owlin", { metadata: { speeds: { walk: 30 }, walkingSpeeds: [{ mode: "fly", restriction: "noMediumOrHeavyArmor" }] } });
  const jack = option(805, "classFeature", "Jack of All Trades", { level: 2, metadata: { jackOfAllTrades: "skills" } });
  const table = [0, 10, 10, 10, 10, 15, 15, 15, 15, 20, 20, 20, 20, 25, 25, 25, 25, 30, 30, 30];
  const monk = option(806, "class", "Monk", { metadata: { hitDie: { count: 1, faces: 8 }, unarmoredMovementByLevel: table } });
  const withSpecies = (detail: PcCatalogOptionDetail): PcBuild => ({ ...withClass(classOf({ level: 1 })), species: { name: detail.name, catalogId: detail.id, choices: [] } });
  // A character who walks 25 before taking a 30-foot species.
  const slow = { entity: { ...entity, speeds: { walk: 25 } }, characterLevel: 1 };
  const featOf = (build: PcBuild, detail: PcCatalogOptionDetail) => build.features.find(feature => feature.source.catalogId === detail.id)!;

  test("XPHB Alert and Harengon each mark their owner; proficiency counts once and goes with the last owner", () => {
    const species = acquire(harengon, withSpecies(harengon), slow).build;
    expect(species.species?.applied).toEqual(["speed.walk.30", "effect.initiative=proficiency"]);
    const both = acquire(alert, species, { characterLevel: 1 }).build;
    expect(featOf(both, alert).source.applied).toEqual(["effect.initiative=proficiency"]);
    // DEX 14 and proficiency +2: one rank, never two.
    expect(sheet(both).initiative).toMatchObject({ rank: "proficient", total: 4 });
    const withoutFeat = { ...both, features: both.features.filter(feature => feature.source.catalogId !== alert.id) };
    expect(sheet(withoutFeat).initiative.total).toBe(4);
    expect(sheet({ ...withoutFeat, species: undefined }).initiative.total).toBe(2);
    // Declining the feat's line grants nothing.
    expect(acquire(alert, species, { characterLevel: 1 }, () => false).build.features).toEqual([]);
  });

  test("the 2014 Alert keeps its +5 beside the player's own adjustment, and refresh follows the catalog's rule", () => {
    const build = acquire(alert2014, { ...withClass(classOf({ level: 1 })), initiative: { adjustment: 1 } }, { characterLevel: 1 }).build;
    expect(sheet(build).initiative).toMatchObject({ granted: 5, adjustment: 1, total: 8 });
    const ref = `feature:${featOf(build, alert2014).id}` as const;
    const reprinted = refreshPcOrigin(build, ref, { ...alert2014, revision: 2, metadata: { initiative: "proficiency" } })!;
    expect(featOf(reprinted, alert2014).source.applied).toEqual(["effect.initiative=proficiency"]);
    expect(sheet(reprinted).initiative).toMatchObject({ rank: "proficient", adjustment: 1, total: 5 });
    expect(featOf(refreshPcOrigin(build, ref, { ...alert2014, revision: 3, metadata: {} })!, alert2014).source.applied).toBeUndefined();
  });

  test("a Jack of All Trades granted by its class's plan carries its mark from creation", () => {
    const bard = option(807, "class", "Bard", { references: [gains(2, jack)] });
    const build = withClass(classOf({ level: 2, origin: { name: "Bard", catalogId: bard.id, choices: [] }, rules: {} }));
    const context = { build, entity, classId: ID, characterLevel: 2 };
    const lines = resolveAcquirePlan(bard, context).lines.filter(line => line.key === `${bard.id}:feature:${jack.id}`);
    const { build: next } = applyAcquireLines(bard, context, lines, { recordAwards: true, options: new Map([[jack.id, jack]]), spells: new Map(), newId: prefix => `${prefix}-1` });
    expect(featOf(next, jack).source.applied).toEqual(["effect.jack=skills", `award.class:${ID}`]);
    expect(sheet(next).skills.history).toMatchObject({ rank: "half", total: 1 });
    // A class with catalog rules has no name rule: without the feature, no Jack.
    expect(sheet(build).skills.history.rank).toBe("none");
  });

  test("Owlin's flight is a line of its own: accepted it follows the walking speed, declined it adds nothing", () => {
    const lines = fresh(owlin, withSpecies(owlin), slow).filter(line => line.kind === "speed");
    expect(lines.map(line => [line.key, line.label])).toEqual([
      [`${owlin.id}:speed:walk`, "Walk speed 30 ft."],
      [`${owlin.id}:speed:fly.walking`, "Fly speed equal to walking speed (not in medium or heavy armor)"],
    ]);
    const taken = acquire(owlin, withSpecies(owlin), slow);
    expect(taken.build.species?.applied).toEqual(["speed.walk.30", "effect.walking=fly/noMediumOrHeavyArmor"]);
    // The stat block holds no copied flying speed: the sheet derives it from the current walking speed.
    expect(taken.entity.speeds).toEqual({ walk: 30 });
    expect(sheet(taken.build, { ...entity, ...taken.entity }).speeds).toEqual({ walk: 30, fly: 30 });
    expect(sheet(taken.build, { ...entity, speeds: { walk: 35 } }).speeds).toEqual({ walk: 35, fly: 35 });
    expect(sheet(taken.build, { ...entity, speeds: { walk: 35, fly: 20 } }).speeds).toEqual({ walk: 35, fly: 20 });
    // Both are held: a later walking speed offers neither again.
    expect(fresh(owlin, taken.build, { entity: { ...entity, speeds: { walk: 35 } }, characterLevel: 1 })).toEqual([]);
    const declined = acquire(owlin, withSpecies(owlin), slow, key => !key.endsWith("fly.walking"));
    expect(declined.build.species?.applied).toEqual(["speed.walk.30"]);
    expect(sheet(declined.build).speeds).toEqual({ walk: 30 });
  });

  test("refresh keeps an unchanged walking-relative speed and drops one whose rule changed, offering it again", () => {
    const taken = acquire(owlin, withSpecies(owlin), slow).build;
    expect(refreshPcOrigin(taken, "species", { ...owlin, revision: 2 })!.species?.applied).toEqual(taken.species?.applied);
    const free = { ...owlin, revision: 3, metadata: { ...owlin.metadata, walkingSpeeds: [{ mode: "fly" as const }] } };
    const refreshed = refreshPcOrigin(taken, "species", free)!;
    expect(refreshed.species?.applied).toEqual(["speed.walk.30"]);
    expect(fresh(free, refreshed, { characterLevel: 1 }).map(line => line.label)).toEqual(["Fly speed equal to walking speed"]);
    expect(acquire(free, refreshed, { characterLevel: 1 }).build.species?.applied).toEqual(["speed.walk.30", "effect.walking=fly"]);
  });

  test("another line taken on a held owner keeps the effects it accepted; only an explicit refresh takes the catalog's (08-R5)", () => {
    const taken = acquire(owlin, withSpecies(owlin), slow).build;
    const species = { ...taken.species!, catalogRevision: 1 };
    const held = { ...taken, species };
    // Revision 2 drops the flight, grants initiative and raises the walk: the player takes only the new walk.
    const revised = { ...owlin, revision: 2, metadata: { speeds: { walk: 35 }, initiative: "proficiency" as const } };
    const context = { build: held, entity: { ...entity, speeds: { walk: 30 } }, characterLevel: 1 };
    const walk = resolveAcquirePlan(revised, context).lines.filter(line => line.key === `${owlin.id}:speed:walk`);
    expect(walk).toHaveLength(1);
    const data = { options: new Map(), spells: new Map(), newId: () => "unused", stored: held };
    const next = applyAcquireLines(revised, context, walk, data);
    expect(next.entity.speeds).toEqual({ walk: 35 });
    expect(next.build.species).toMatchObject({ catalogRevision: 1, applied: ["effect.walking=fly/noMediumOrHeavyArmor", "speed.walk.35"] });
    expect(sheet(next.build, { ...entity, ...next.entity })).toMatchObject({ speeds: { walk: 35, fly: 35 }, initiative: { rank: "none" } });
    // An explicitly accepted replacement relation still replaces the held one.
    const free = { ...owlin, revision: 2, metadata: { ...owlin.metadata, walkingSpeeds: [{ mode: "fly" as const }] } };
    const relation = resolveAcquirePlan(free, context).lines.filter(line => line.key === `${owlin.id}:speed:fly.walking`);
    expect(applyAcquireLines(free, context, relation, data).build.species?.applied).toEqual(["speed.walk.30", "effect.walking=fly"]);
    // The explicit refresh reconciles the revision and the marks together, and offers nothing it dropped silently.
    const refreshed = refreshPcOrigin(next.build, "species", revised)!;
    expect(refreshed.species).toMatchObject({ catalogRevision: 2, applied: ["speed.walk.35", "effect.initiative=proficiency"] });
    expect(sheet(refreshed, { ...entity, ...next.entity })).toMatchObject({ speeds: { walk: 35 }, initiative: { rank: "proficient" } });
  });

  test("a Monk's movement table is copied onto its class rules, kept through refresh and replaced with the catalog's", () => {
    const build = withClass(classOf({ level: 6, origin: { name: "Monk", catalogId: monk.id, choices: [] } }));
    const taken = acquire(monk, build, { classId: ID, characterLevel: 6 }).build;
    expect(taken.classes[0].rules).toEqual({ unarmoredMovementByLevel: table });
    expect(sheet(taken).speeds.walk).toBe(45);
    const halved = table.map(value => value / 5 * 2.5);
    const refreshed = refreshPcOrigin(taken, `class:${ID}`, { ...monk, revision: 2, metadata: { ...monk.metadata, unarmoredMovementByLevel: halved } })!;
    expect(refreshed.classes[0].rules?.unarmoredMovementByLevel).toEqual(halved);
    expect(refreshPcOrigin(taken, `class:${ID}`, { ...monk, revision: 3, metadata: { hitDie: monk.metadata.hitDie } })!.classes[0].rules).toEqual({});
    expect(validatePcBuild(taken)).toEqual([]);
  });
});

describe("school spells belong to the class book", () => {
  const mage = option(710, "class", "Mage", { metadata: { spellcasting: {
    progression: "full", preparation: "prepared", ability: "int", bookByLevel: [6, 2, 2], countByLevel: [4, 5, 6],
  } } });
  const evoker = option(711, "subclass", "Evoker", { parent: mage, choices: [{
    kind: "spell", destination: "book", key: "savant-3", label: "Evocation Savant", level: 3, count: 2,
    filter: { levels: [1, 2], classes: ["Wizard"], schools: ["evocation"] },
  }] });
  const selections = [{ key: "savant-3", selections: [{ key: "pick-1", spellId: 12, label: "Thunderwave" }] }];
  const context = { classId: ID, selections };
  const entry = classOf({ origin: pcBuildOrigin(mage), subclass: { ...pcBuildOrigin(evoker), choices: selections }, rules: mage.metadata });

  test("the first award can start a copied class's book and replay or refresh without learning or preparing the spell", () => {
    const taken = acquire(evoker, withClass(entry), context).build;
    expect(taken.spellSources).toMatchObject([{ classId: ID, origin: { catalogId: mage.id }, ritualFromSpellbook: true,
      spells: [{ name: "Thunderwave", spellId: 12, availability: "preparable", inSpellbook: true }] }]);
    expect(taken.spellSources[0].featureId).toBeUndefined();
    expect(taken.spellSources[0].origin.choices).toBeUndefined();
    expect(calculatePcSheet(entity, taken, initialPcPlayState()).spells).toMatchObject([{ prepared: false, canPrepare: true }]);
    expect(fresh(evoker, taken, context)).toMatchObject([{ label: "Evocation Savant", level: 3, unticked: "choice" }]);
    expect(acquire(evoker, taken, context).build.spellSources).toEqual(taken.spellSources);
    expect(refreshPcOrigin(taken, `subclass:${ID}`, evoker)?.spellSources).toEqual(taken.spellSources);
    const replacement = [{ key: "savant-3", selections: [{ key: "new", spellId: 14, label: "Burning Hands" }] }];
    const draft = pcWithOriginAnswers(taken, `subclass:${ID}`, replacement);
    const changed = acquire(evoker, draft, { classId: ID, selections: replacement }).build;
    expect(changed.spellSources[0].spells).toMatchObject([{ name: "Burning Hands", spellId: 14 }]);
    const withdrawn = refreshPcOrigin(taken, `subclass:${ID}`, { ...evoker, choices: [] });
    expect(withdrawn?.spellSources[0].spells).toEqual([]);
    expect(withdrawn?.classes[0].subclass?.choices).toEqual([]);
  });
});

describe("spell packages and their daily allowances", () => {
  const daily = { uses: 1, per: "group", recovery: "long" } as const;
  const spellGrant = { groupId: "drow", levelBasis: "characterLevel", daily, withSlot: false } as const;
  const each = { ...spellGrant, daily: { ...daily, per: "spell" as const } };
  const lineage = option(561, "lineage", "Drow", {
    metadata: {
      spellGroups: [{ id: "drow", label: "Drow Magic", ability: "cha" }],
      spellSuggestions: [
        { name: "Faerie Fire", source: "XPHB", mode: "innate", level: 3, spellGrant },
        { name: "Darkness", source: "XPHB", mode: "innate", level: 5, spellGrant },
        { name: "Shield", source: "XPHB", mode: "innate", level: 3, spellGrant: each },
        { name: "Fog Cloud", source: "XPHB", mode: "prepared", level: 3, spellGrant },
        { name: "Jump", source: "XPHB", mode: "innate", spellGrant: { groupId: "drow" } },
      ],
    },
    choices: [
      { key: "shared", kind: "spell", count: 1, filter: {}, label: "Pick", mode: "innate", level: 3, spellGrant },
      { key: "each", kind: "spell", count: 2, filter: {}, label: "Pick", mode: "innate", level: 3, spellGrant: each },
    ],
  });
  const selections = [
    { key: "shared", selections: [{ key: "one", label: "Charm", spellId: 90 }] },
    { key: "each", selections: [{ key: "two", label: "Blur", spellId: 91 }, { key: "three", label: "Hold", spellId: 92 }] },
  ];

  const [fire, darkness] = lineage.metadata.spellSuggestions!.slice(0, 2).map(spell => ({ ...spell, spellGrant: each }));
  const drow = (spellSuggestions: PcCatalogMetadata["spellSuggestions"], revision = 2) => ({
    ...lineage, revision, choices: [], metadata: { ...lineage.metadata, spellSuggestions },
  });
  const fighter = withClass(classOf({ origin: { name: "Fighter", choices: [] }, level: 5 }));
  const held = acquire(drow([fire, darkness], 1), fighter).build;
  const ref = `feature:${held.features[0].id}` as const;
  const [light, dark] = held.spellSources[0].spells;
  const spent = { ...initialPcPlayState(), spent: { [light.freeUsePoolId!]: 1, [dark.freeUsePoolId!]: 1 } };

  test("refresh keeps Darkness and its spent use when the unlock moves from 5 to 3, even after losing two levels", () => {
    const refreshed = refreshPcOrigin(held, ref, drow([fire, { ...darkness, level: 3 }]))!;
    expect(refreshed.spellSources[0].spells).toEqual([light, dark]);
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual(spent.spent);
    const third = { ...fighter.classes[0], level: 3 };
    const lowered = pcReconcileSpellGrants(refreshed, { ...refreshed, classes: [third], levels: classRecords(third) });
    expect(lowered.spellSources[0].spells).toEqual([light, dark]);
  });

  test("refresh moves Darkness from its own allowance to the revised daily list and back", () => {
    const shared = { ...spellGrant, withSlot: true, daily: { ...daily, uses: 2 } };
    const revised = drow([fire, { ...darkness, spellGrant: shared }]);
    const refreshed = refreshPcOrigin(held, ref, revised)!;
    const pool = acquire(revised, fighter).build.spellSources[0].spells[1].freeUsePoolId!;
    expect(pool).not.toBe(dark.freeUsePoolId);
    expect(refreshed.spellSources[0].spells).toEqual([light, { ...dark, freeUsePoolId: pool, withSlot: true }]);
    expect(refreshed.pools).toMatchObject([{ id: light.freeUsePoolId }, { id: pool, capacity: 2 }]);
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual({ [light.freeUsePoolId!]: 1 });
    const separate = refreshPcOrigin(refreshed, ref, drow([fire, darkness], 3))!;
    expect(separate.spellSources[0].spells).toEqual([light, dark]);
  });

  test.each([
    ["withdrawn", [fire]],
    ["no longer reached", [fire, { ...darkness, level: 6 }]],
    ["offered from another source", [fire, { ...darkness, source: "PHB" }]],
  ] as const)("refresh releases only Darkness and its allowance when it is %s", (_, offers) => {
    const refreshed = refreshPcOrigin(held, ref, drow([...offers]))!;
    expect(refreshed.spellSources[0].spells).toEqual([light]);
    expect(refreshed.pools).toMatchObject([{ id: light.freeUsePoolId }]);
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual({ [light.freeUsePoolId!]: 1 });
  });

  test("a second grant of Darkness unlocks independently without duplicating the same offer", () => {
    const early = { ...darkness, level: 3, spellGrant };
    const repeated = drow([darkness, early, early]);
    const third = withClass({ ...fighter.classes[0], level: 3 });
    const taken = acquire(repeated, third).build;
    expect(taken.spellSources[0].spells).toHaveLength(1);
    const fifth = { ...taken, classes: fighter.classes, levels: fighter.levels };
    const lines = resolveAcquirePlan(repeated, { build: fifth, characterLevel: 5 }).lines.filter(line => line.kind === "spell");
    expect(lines.map(line => [line.level, !!line.alreadyPresent])).toEqual([[5, false], [3, true]]);
  });

  test("an unlock, mode and owner scope one list, while each selected spell has its own allowance", () => {
    const early = acquire(lineage, withClass(), { selections }).build;
    expect(early.spellSources[0].spells.map(spell => spell.name)).not.toContain("Darkness");
    const fifth = classOf({ level: 5 });
    const build = acquire(lineage, { ...early, classes: [fifth], levels: classRecords(fifth) }).build;
    const [source] = build.spellSources;
    const pool = (name: string) => source.spells.find(spell => spell.name === name)!.freeUsePoolId;
    expect(source.ability).toBe("cha");
    expect(pool("Charm")).toBe(pool("Faerie Fire"));
    expect(pool("Jump")).toBeUndefined();
    expect(source.spells.find(spell => spell.name === "Jump")?.atWill).toBeUndefined();
    const uses = ["Faerie Fire", "Darkness", "Shield", "Fog Cloud", "Blur", "Hold"].map(pool);
    expect(new Set(uses).size).toBe(6);
    expect(new Set(build.pools.map(entry => entry.id))).toEqual(new Set(uses));
    const second = { ...build.features[0], id: "second" as PcFeatureId, source: { name: lineage.name, catalogId: lineage.id } };
    const both = acquire(lineage, { ...build, features: [...build.features, second] }, { featureId: second.id, characterLevel: 5 }).build;
    expect(both.spellSources).toHaveLength(2);
    expect(both.pools).toHaveLength(12);
    const refreshed = refreshPcOrigin(both, `feature:${second.id}`, { ...lineage, revision: 2,
      metadata: { ...lineage.metadata, spellGroups: [{ id: "drow", label: "Drow Magic", ability: "wis" }] },
    })!;
    expect(refreshed.spellSources[0]).toEqual(source);
    expect(refreshed.pools.filter(row => uses.includes(row.id))).toEqual(build.pools);
    expect(refreshed.spellSources[1]).toMatchObject({ ability: "wis", origin: { catalogRevision: 2 } });
  });
});

describe("pcSiblingNamedSpells: a package's \"a different spell\" pick (Q72)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const ask = (id: string): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-_-1`, label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] }, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
  });
  const named = (id: string, name: string) => ({ name, source: "xphb", group: id, mode: "known" as const, spellGrant: { groupId: id } });
  const packages = (ids: string[]): PcCatalogMetadata => ({
    groups: [{ id: "spell-package", label: "Spell package", alternatives: ids.map(id => ({ id, label: id })) }],
    spellGroups: ids.map(id => ({ id, label: id, branch: pkg(id) })),
  });
  const coldCaster = option(950, "feat", "Cold Caster", {
    metadata: { ...packages(["spells-1", "spells-2"]), spellSuggestions: [named("spells-1", "ray of frost")] }, choices: [ask("spells-2")],
  });

  test("Cold Caster's second package leaves out the first package's Ray of Frost", () => {
    expect([...pcSiblingNamedSpells(coldCaster, ask("spells-2"))]).toEqual(["ray of frost"]);
  });

  test.each<[string, Partial<PcCatalogOptionDetail>]>([
    ["the other package also asks for a spell", { choices: [ask("spells-1"), ask("spells-2")] }],
    ["the choice's own package names a spell", { metadata: { ...coldCaster.metadata, spellSuggestions: [named("spells-1", "ray of frost"), named("spells-2", "light")] } }],
    ["the group has three packages", { metadata: { ...packages(["spells-1", "spells-2", "spells-3"]), spellSuggestions: [named("spells-1", "ray of frost")] } }],
    ["the other package only expands a list", { metadata: { ...coldCaster.metadata, spellSuggestions: [{ ...named("spells-1", "ray of frost"), mode: "expanded" }] } }],
  ])("nothing is left out when %s", (_, patch) => {
    expect(pcSiblingNamedSpells({ ...coldCaster, ...patch }, ask("spells-2")).size).toBe(0);
  });

  test("a choice outside any package excludes nothing", () => {
    expect(pcSiblingNamedSpells(coldCaster, { ...ask("spells-2"), branch: undefined }).size).toBe(0);
  });
});

describe("catalog vitals are marks on their accepted owner (catalog-vitals 02)", () => {
  const SORC = "sorcerer" as PcClassId;
  const FIGHTER = "fighter" as PcClassId;
  const sorcerer = option(901, "class", "Sorcerer", { metadata: { hitDie: { count: 1, faces: 6 } } });
  const draconic = option(902, "subclass", "Draconic Sorcery", { parent: sorcerer });
  const resilience = option(903, "subclassFeature", "Draconic Resilience", {
    level: 3, parent: draconic, metadata: { hitPointBonus: { by: "class", amount: 1 }, armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] },
  });
  const tough = option(904, "feat", "Tough", { metadata: { hitPointBonus: { by: "level", amount: 2 } } });
  const dwarf = option(905, "species", "Dwarf", { metadata: { hitPointBonus: { by: "level", amount: 1 } } });
  const verdan = option(906, "species", "Verdan", { metadata: { sizeByLevel: [{ level: 1, size: "small" }, { level: 5, size: "medium" }] } });
  const tortle = option(907, "species", "Tortle", { metadata: { armorFormulas: [PC_ARMOR_FORMULAS.tortle] } });
  const warforged = option(908, "species", "Warforged", { metadata: { armorBonus: { when: "always", amount: 1 } } });
  const barbarianDefense = option(909, "classFeature", "Unarmored Defense", { level: 1, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.barbarian] } });
  const boon = option(910, "feat", "Boon of Fortitude", { metadata: { hitPointBonus: { by: "flat", amount: 40 } } });
  const featOf = (build: PcBuild, detail: PcCatalogOptionDetail) => build.features.find(feature => feature.source.catalogId === detail.id)!;
  const fighter3 = () => withClass(classOf({ id: FIGHTER, level: 3, origin: { name: "Fighter" } }));
  /** Sorcerer 5 of the Draconic Sorcery and Fighter 2 (H10). */
  const multiclass = (): PcBuild => {
    const classes = [
      classOf({ id: SORC, level: 5, origin: { name: "Sorcerer", catalogId: sorcerer.id, choices: [] }, subclass: { name: draconic.name, catalogId: draconic.id, choices: [] } }),
      classOf({ id: FIGHTER, level: 2, origin: { name: "Fighter" } }),
    ];
    return withClass(classes[0], { classes, levels: classRecords(...classes) });
  };
  const heldResilience = (build: PcBuild, patch: Partial<PcFeature> = {}): PcBuild => ({ ...build, features: [...build.features, {
    id: "feature-resilience" as PcFeatureId, name: resilience.name, category: "subclass", source: pcCatalogOrigin(resilience), choices: [], paragraphs: [], ...patch,
  }] });

  test("Tough and a Dwarf mark their own owner; both count (H1) and each leaves with its owner", () => {
    const species = acquire(dwarf, { ...fighter3(), species: { name: dwarf.name, catalogId: dwarf.id, choices: [] } }).build;
    expect(species.species?.applied).toEqual(["effect.hp=level:1"]);
    const both = acquire(tough, species).build;
    expect(featOf(both, tough).source.applied).toEqual(["effect.hp=level:2"]);
    // Level 3: Dwarf +3 and Tough +6.
    expect(pcHitPointBonus(both)).toBe(9);
    expect(pcHitPointBonus({ ...both, features: [] })).toBe(3);
    expect(pcHitPointBonus({ ...both, species: undefined })).toBe(6);
    // Declining the feat's lines grants nothing.
    expect(acquire(tough, species, {}, () => false).build.features).toEqual([]);
    expect(validatePcBuild(both)).toEqual([]);
  });

  test("Boon of Fortitude is a flat 40 at any level", () => {
    const build = acquire(boon, fighter3()).build;
    expect(featOf(build, boon).source.applied).toEqual(["effect.hp=flat:40"]);
    expect(pcHitPointBonus(build)).toBe(40);
    expect(pcHitPointBonus({ ...build, classes: [{ ...build.classes[0], level: 19 }] })).toBe(40);
  });

  test("Draconic Resilience added on its own follows the one Sorcerer holding its subclass, even in a multiclass (H10)", () => {
    expect(pcOwningClassId(resilience, multiclass())).toBe(SORC);
    const linked = acquire(resilience, heldResilience(multiclass()), { featureId: "feature-resilience" as PcFeatureId }).build;
    expect(featOf(linked, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    // Sorcerer levels only: +5, not +7.
    expect(pcHitPointBonus(linked)).toBe(5);
    expect(pcHitPointBonus(linked, [{ id: SORC, level: 4 }, { id: FIGHTER, level: 2 }])).toBe(4);
    expect(pcHitPointBonus(linked, [{ id: SORC, level: 5 }, { id: FIGHTER, level: 1 }])).toBe(5);
    expect(pcVitalEffects(linked).armor).toEqual([{ ...PC_ARMOR_FORMULAS.draconic2024, classGranted: true }]);
    // A class-scaled benefit without its class counts for nothing; two classes holding the parent name none.
    expect(pcHitPointBonus({ ...linked, features: linked.features.map(feature => ({ ...feature, classId: undefined })) })).toBe(0);
    const twice = multiclass();
    const ambiguous = { ...twice, classes: twice.classes.map(entry => ({ ...entry, subclass: { name: draconic.name, catalogId: draconic.id, choices: [] } })) };
    expect(pcOwningClassId(resilience, ambiguous)).toBeUndefined();
  });

  test("Draconic Resilience acquired fresh on its own (no held copy) follows the one Sorcerer; an ambiguous parent names none (02-R1)", () => {
    const build = multiclass();
    const lines = resolveAcquirePlan(resilience, { build, entity, characterLevel: 7 }).lines;
    expect(lines.map(line => line.key)).toContain(`${resilience.id}:feature:${resilience.id}`);
    const created = acquire(resilience, build).build;
    expect(created.features).toHaveLength(1);
    expect(featOf(created, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    expect(pcHitPointBonus(created)).toBe(5);
    expect(validatePcBuild(created)).toEqual([]);
    const ambiguous = { ...build, classes: build.classes.map(entry => ({ ...entry, subclass: { name: draconic.name, catalogId: draconic.id, choices: [] } })) };
    const unlinked = acquire(resilience, ambiguous).build;
    expect(featOf(unlinked, resilience).classId).toBeUndefined();
    expect(pcHitPointBonus(unlinked)).toBe(0);
  });

  test("Draconic Resilience granted by its subclass carries the Sorcerer's class from creation", () => {
    const subclass = { ...draconic, references: [gains(3, resilience)] };
    const build = multiclass();
    const context = { build, entity, classId: SORC, characterLevel: 7 };
    const lines = resolveAcquirePlan(subclass, context).lines.filter(line => line.key === `${subclass.id}:feature:${resilience.id}`);
    expect(lines).toHaveLength(1);
    const next = applyAcquireLines(subclass, context, lines, { options: new Map([[resilience.id, resilience]]), spells: new Map(), newId: prefix => `${prefix}-1` }).build;
    expect(featOf(next, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    expect(pcHitPointBonus(next)).toBe(5);
  });

  test("a refresh that gives a held feature its per-class HP links the Sorcerer; one that drops a benefit drops its mark", () => {
    const stale = { ...resilience, revision: 1, metadata: {} };
    const held = heldResilience(multiclass(), { source: pcWithFeatureMarks(pcCatalogOrigin(stale), stale) });
    expect(featOf(held, resilience).source.applied).toBeUndefined();
    const ref = "feature:feature-resilience" as PcOriginRef;
    const refreshed = refreshPcOrigin(held, ref, { ...resilience, revision: 2 })!;
    expect(featOf(refreshed, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    expect(pcHitPointBonus(refreshed)).toBe(5);
    const dropped = refreshPcOrigin(refreshed, ref, { ...resilience, revision: 3, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] } })!;
    expect(featOf(dropped, resilience).source.applied).toEqual(["effect.armor=formula:draconic-2024"]);
    expect(pcHitPointBonus(dropped)).toBe(0);
  });

  test("Verdan's size schedule, a Tortle's shell and Warforged plating mark the species", () => {
    const sized = acquire(verdan, { ...fighter3(), species: { name: verdan.name, catalogId: verdan.id, choices: [] } }).build;
    expect(sized.species?.applied).toEqual(["effect.size=small@1,medium@5"]);
    expect([pcDerivedSize(sized, 4), pcDerivedSize(sized, 5)]).toEqual(["small", "medium"]);
    expect(pcDerivedSize({ ...sized, species: undefined }, 5)).toBeUndefined();
    const shell = acquire(tortle, { ...fighter3(), species: { name: tortle.name, catalogId: tortle.id, choices: [] } }).build;
    expect(shell.species?.applied).toEqual(["effect.armor=formula:tortle"]);
    // A species formula is not a class formula (D5 starts only class formulas picked).
    expect(pcVitalEffects(shell).armor).toEqual([{ ...PC_ARMOR_FORMULAS.tortle, classGranted: false }]);
    const plated = acquire(warforged, { ...fighter3(), species: { name: warforged.name, catalogId: warforged.id, choices: [] } }).build;
    expect(plated.species?.applied).toEqual(["effect.armorBonus=always:1"]);
    expect(pcVitalEffects(plated).armorBonus).toEqual([{ when: "always", amount: 1 }]);
    // Refreshing to a catalog row without the rule drops the mark; an unchanged one keeps it as it was.
    expect(refreshPcOrigin(sized, "species", { ...verdan, revision: 2, metadata: {} })!.species?.applied).toBeUndefined();
    expect(refreshPcOrigin(sized, "species", { ...verdan, revision: 2 })!.species?.applied).toEqual(sized.species?.applied);
  });

  test("the mark writer replaces stale vitals marks and keeps unrelated ones", () => {
    const origin = { name: "Tough", catalogId: tough.id, applied: ["grant.skill:athletics", "effect.hp=level:3", "effect.armor=formula:monk", "effect.armorBonus=body:1", "effect.size=small@1"] };
    expect(pcWithOptionMarks(origin, tough).applied).toEqual(["grant.skill:athletics", "effect.hp=level:2"]);
    expect(pcWithOptionMarks(origin, { ...tough, metadata: {} }).applied).toEqual(["grant.skill:athletics"]);
  });

  describe("the selected formula leaves with its last owner", () => {
    const monkDefense = option(911, "classFeature", "Unarmored Defense", { level: 1, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.monk] } });
    const owner = (id: string, detail: PcCatalogOptionDetail): PcFeature => ({
      id: id as PcFeatureId, name: detail.name, category: "class", classId: FIGHTER, source: pcWithFeatureMarks(pcCatalogOrigin(detail), detail), choices: [], paragraphs: [],
    });
    const selected = (features: PcFeature[], selectedId = PC_ARMOR_FORMULAS.barbarian.id): PcBuild =>
      ({ ...fighter3(), features, armor: { options: [], selectedId, manual: null } });

    test("removing the owner clears the selection in the same save, so the save validates (A8)", () => {
      const before = selected([owner("feature-ud", barbarianDefense)]);
      expect(validatePcBuild(before)).toEqual([]);
      const removed = { ...before, features: [] };
      expect(validatePcBuild(removed).map(issue => issue.field)).toEqual(["armor.selectedId"]);
      const saved = detachRemovedClasses(before, removed, entity);
      expect(saved.armor).toEqual({ options: [], manual: null });
      expect(validatePcBuild(saved)).toEqual([]);
    });

    test("another owner of the same formula keeps it, and a typed option or another formula is untouched", () => {
      const before = selected([owner("feature-ud", barbarianDefense), owner("feature-ud2", { ...barbarianDefense, id: 912 })]);
      const kept = pcWithoutLostArmorFormula(before, { ...before, features: before.features.slice(1) });
      expect(kept.armor.selectedId).toBe(PC_ARMOR_FORMULAS.barbarian.id);
      const typed = { id: "armor-typed" as PcBuild["armor"]["options"][number]["id"], label: "Mage Armor", base: 13, ability: "dex" as const };
      const withTyped = { ...selected([], typed.id), armor: { options: [typed], selectedId: typed.id, manual: null } };
      expect(pcWithoutLostArmorFormula(withTyped, withTyped)).toBe(withTyped);
      const monk = selected([owner("feature-ud", barbarianDefense), owner("feature-monk", monkDefense)], PC_ARMOR_FORMULAS.monk.id);
      expect(pcWithoutLostArmorFormula(monk, { ...monk, features: monk.features.slice(1) }).armor.selectedId).toBe(PC_ARMOR_FORMULAS.monk.id);
    });

    test("a formula the stored build never granted is not cleared: validation refuses it", () => {
      const forged = selected([]);
      expect(detachRemovedClasses(fighter3(), forged, entity).armor.selectedId).toBe(PC_ARMOR_FORMULAS.barbarian.id);
      expect(validatePcBuild(forged).map(issue => issue.field)).toEqual(["armor.selectedId"]);
    });

    test("a refresh that drops the selected formula clears the selection", () => {
      const before = selected([owner("feature-ud", barbarianDefense)]);
      const refreshed = refreshPcOrigin(before, "feature:feature-ud" as PcOriginRef, { ...barbarianDefense, revision: 2, metadata: {} })!;
      expect(refreshed.features[0].source.applied).toBeUndefined();
      expect(refreshed.armor.selectedId).toBeUndefined();
      expect(validatePcBuild(refreshed)).toEqual([]);
      expect(refreshPcOrigin(before, "feature:feature-ud" as PcOriginRef, { ...barbarianDefense, revision: 2 })!.armor.selectedId).toBe(PC_ARMOR_FORMULAS.barbarian.id);
    });
  });
});

describe("weapon mastery is a saved answer, never training (catalog-effects-gaps 06)", () => {
  // The importer's vocabulary shape (catalogAwards `masteryKinds`): a kind's name and `weapon:` + its training key, no category.
  const kind = (label: string): PcCatalogValue => ({ label, value: `weapon:${pcTrainingKey(label)}` });
  const kinds = ["Battleaxe", "Dagger", "Glaive", "Greataxe", "Greatsword", "Handaxe", "Javelin", "Longbow", "Longsword", "Maul", "Musket", "Quarterstaff", "Shortbow", "Shortsword"].map(kind);
  // Totals converted to incremental awards at the raw levels, as `masteryAwards` does (Fighter 3/4/5/6 at 1/4/10/16).
  const awards = (totals: Record<number, number>): PcCatalogChoice[] => {
    let previous = 0;
    return Object.entries(totals).map(([level, total]) => {
      const count = total - previous;
      previous = total;
      return { kind: "proficiency", mastery: true, label: "Weapon Mastery", key: `weapon-mastery-${level}`, level: Number(level), count, values: kinds };
    });
  };
  const fighterClass = option(900, "class", "Fighter", { choices: awards({ 1: 3, 4: 4, 10: 5, 16: 6 }) });
  const barbarianClass = option(901, "class", "Barbarian", { choices: awards({ 1: 2, 4: 3, 10: 4 }) });
  const paladinClass = option(902, "class", "Paladin", { choices: awards({ 1: 2 }) });
  const monkClass = option(903, "class", "Monk");
  // The reviewed XPHB feat: one kind, no level, beside its ability increase.
  const weaponMaster = option(904, "feat", "Weapon Master", { choices: [
    { kind: "ability", key: "ability-1", label: "Ability increase", count: 1, amount: 1, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] },
    { kind: "proficiency", mastery: true, label: "Weapon Mastery", key: "weapon-mastery", count: 1, values: kinds },
  ] });
  // The homebrew feat a GM authors in the option editor: a typed Longsword is stored as the same value (D7).
  const fieldMaster = option(905, "feat", "Field Master", { choices: [
    { kind: "proficiency", mastery: true, label: "Weapon mastery", key: "mastery-1", count: 1, values: ["Longsword", "Javelin", "Maul"].map(kind) },
  ] });
  // A control: an ordinary typed weapon proficiency choice still trains.
  const armsTraining = option(906, "feat", "Arms Training", { choices: [
    { kind: "proficiency", label: "Choose a weapon", key: "weapon-1", count: 1, values: [{ label: "Longsword", value: "weapon:longsword", category: "weapon" }] },
  ] });
  const catalog = new Map([fighterClass, barbarianClass, paladinClass, monkClass, weaponMaster, fieldMaster, armsTraining].map(entry => [entry.id, entry]));
  const FIGHTER = "fighter" as PcClassId;
  const BARBARIAN = "barbarian" as PcClassId;
  const PALADIN = "paladin" as PcClassId;
  const classIn = (id: PcClassId, detail: PcCatalogOptionDetail, level: number, choices: PcFeatureChoice[] = []): PcClass =>
    ({ id, origin: { name: detail.name, catalogId: detail.id, choices }, level, hitDie: 10 });
  const answer = (key: string, ...labels: string[]): PcFeatureChoice => ({ key, selections: labels.map(label => ({ key: kind(label).value, label })) });
  const featHeld = (detail: PcCatalogOptionDetail, choices: PcFeatureChoice[], id = `feature-${detail.id}`): PcFeature => ({
    id: id as PcFeatureId, name: detail.name, category: "feat", source: pcCatalogOrigin(detail), choices, paragraphs: [],
  });
  const buildOf = (classes: PcClass[], features: PcFeature[] = []): PcBuild => ({ ...initialPcBuild(entity), classes, levels: classRecords(...classes), features });
  const plan = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext>) =>
    resolveAcquirePlan(detail, { build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), ...context }).lines;

  test("Brakka's three Fighter picks at 1 make no line and no weapon training; the award closes when it holds three distinct offered kinds", () => {
    const build = buildOf([classIn(FIGHTER, fighterClass, 1)]);
    const picks = answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword");
    const lines = plan(fighterClass, build, { classId: FIGHTER, selections: [picks] });
    expect(lines.filter(line => line.key.includes("weapon-mastery"))).toEqual([]);
    const { build: taken } = acquire(fighterClass, build, { classId: FIGHTER, selections: [picks] });
    expect(taken.training).toEqual(build.training);
    // Two of three, a repeat or an unoffered kind leave one open row with the award's stable key and level.
    for (const partial of [answer("weapon-mastery-1", "Longsword", "Javelin"), answer("weapon-mastery-1", "Longsword", "Javelin", "Javelin"),
      { key: "weapon-mastery-1", selections: [...answer("x", "Longsword", "Javelin").selections, { key: "weapon:spoon", label: "Spoon" }] }]) {
      expect(plan(fighterClass, build, { classId: FIGHTER, selections: [partial] }).filter(line => line.key.includes("weapon-mastery")))
        .toEqual([{ key: "900:training:choice.weapon-mastery-1", kind: "training", label: "Weapon Mastery", level: 1, unticked: "choice" }]);
    }
  });

  test("an award opens at its own class level: Barbarian asks at 1 and 4 and 10 and never at 16; Paladin asks once; Monk never", () => {
    const open = (detail: PcCatalogOptionDetail, level: number) => plan(detail, buildOf([classIn(BARBARIAN, detail, level)]), { classId: BARBARIAN })
      .filter(line => line.unticked === "choice").map(line => line.key.split("choice.")[1]);
    expect(open(barbarianClass, 3)).toEqual(["weapon-mastery-1"]);
    expect(open(barbarianClass, 16)).toEqual(["weapon-mastery-1", "weapon-mastery-4", "weapon-mastery-10"]);
    expect(open(paladinClass, 20)).toEqual(["weapon-mastery-1"]);
    expect(open(monkClass, 20)).toEqual([]);
    // Fighter 3 plus Barbarian 1 (character level 4) does not reach the Barbarian's level 4 award.
    const mixed = buildOf([classIn(FIGHTER, fighterClass, 3), classIn(BARBARIAN, barbarianClass, 1)]);
    expect(pcAcquireChoices(barbarianClass, { build: mixed, classId: BARBARIAN, characterLevel: 4 }).map(choice => choice.key)).toEqual(["weapon-mastery-1"]);
  });

  test("the training a mastery answer stands for is nothing, in claims, other grants and the legacy destination; a typed weapon proficiency still trains", () => {
    const fighter = classIn(FIGHTER, fighterClass, 4, [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword"), answer("weapon-mastery-4", "Longbow")]);
    const build = buildOf([fighter], [featHeld(fieldMaster, [answer("mastery-1", "Maul")])]);
    expect(pcTrainingClaims(build, catalog)).toEqual({ identities: new Set(), incomplete: false });
    expect(pcOtherGrants(build, catalog)).toEqual({ skills: new Set(), tools: [], choices: [] });
    expect(pcLegacyChoiceCategory(fighterClass.choices[0])).toBeUndefined();
    const before = buildOf([classIn(FIGHTER, fighterClass, 1)]);
    const { build: trained } = acquire(armsTraining, before, { selections: [{ key: "weapon-1", selections: [{ key: "weapon:longsword", label: "Longsword" }] }] });
    expect(trained.training.weapons).toEqual(["Longsword"]);
    // Taking the GM's homebrew mastery feat beside it adds no weapon training either.
    const { build: mastered } = acquire(fieldMaster, trained, { selections: [answer("mastery-1", "Maul")] });
    expect(mastered.training).toEqual(trained.training);
    expect(mastered.features.find(feature => feature.source.catalogId === fieldMaster.id)?.choices).toEqual([answer("mastery-1", "Maul")]);
  });

  describe("pcMasteryIssue: one kind once, at a reached award", () => {
    const issue = (build: PcBuild, stored?: PcBuild) => pcMasteryIssue(build, catalog, stored);
    const fighter1 = (choices: PcFeatureChoice[] = [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword")]) => classIn(FIGHTER, fighterClass, 1, choices);

    test("Fighter 1 holding Longsword cannot pick it for Barbarian 1; a Barbarian may pick Longbow, its printed melee limit unchecked", () => {
      const stored = buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1)]);
      const repeated = buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longsword", "Greataxe")])]);
      expect(issue(repeated, stored)).toEqual({ ref: `class:${BARBARIAN}`, key: "weapon-mastery-1", at: 0, message: expect.stringContaining("already") });
      expect(issue(buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longbow", "Greataxe")])]), stored)).toBeUndefined();
    });

    test("an imported Longsword and a GM-typed Longsword are one kind: the homebrew feat cannot repeat it, Maul saves", () => {
      const stored = buildOf([classIn(PALADIN, paladinClass, 4, [answer("weapon-mastery-1", "Longsword", "Javelin")])]);
      const withFeat = (pick: string) => buildOf(stored.classes, [featHeld(fieldMaster, [answer("mastery-1", pick)])]);
      expect(issue(withFeat("Longsword"), stored)).toMatchObject({ ref: `feature:feature-${fieldMaster.id}`, key: "mastery-1", at: 0 });
      expect(issue(withFeat("Javelin"), stored)).toMatchObject({ key: "mastery-1" });
      expect(issue(withFeat("Maul"), stored)).toBeUndefined();
    });

    test("the XPHB Weapon Master feat on a Paladin 4 with Longsword and Javelin: neither repeats, Glaive saves", () => {
      const stored = buildOf([classIn(PALADIN, paladinClass, 4, [answer("weapon-mastery-1", "Longsword", "Javelin")])]);
      const withFeat = (pick: string) => buildOf(stored.classes, [featHeld(weaponMaster, [answer("weapon-mastery", pick)])]);
      expect(issue(withFeat("Longsword"), stored)).toMatchObject({ key: "weapon-mastery" });
      expect(issue(withFeat("Javelin"), stored)).toMatchObject({ key: "weapon-mastery" });
      expect(issue(withFeat("Glaive"), stored)).toBeUndefined();
      expect(pcMasteryPicks(withFeat("Glaive"), catalog).map(pick => [pick.ref, pick.key, pick.value]))
        .toEqual([[`class:${PALADIN}`, "weapon-mastery-1", "weapon:longsword"], [`class:${PALADIN}`, "weapon-mastery-1", "weapon:javelin"], [`feature:feature-${weaponMaster.id}`, "weapon-mastery", "weapon:glaive"]]);
      expect(pcMasteryTaken(withFeat("Glaive"), catalog, `feature:feature-${weaponMaster.id}` as PcOriginRef, "weapon-mastery")).toEqual(new Set(["weapon:longsword", "weapon:javelin"]));
    });

    test("repeats within an answer and across the owner's awards are refused; an unknown kind is refused", () => {
      expect(issue(buildOf([fighter1([answer("weapon-mastery-1", "Longsword", "Longsword", "Javelin")])]))).toMatchObject({ at: 1 });
      const first = answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword");
      const fighter4 = classIn(FIGHTER, fighterClass, 4, [first]);
      const later = classIn(FIGHTER, fighterClass, 4, [first, answer("weapon-mastery-4", "Greatsword")]);
      expect(issue(buildOf([later]), buildOf([fighter4]))).toMatchObject({ key: "weapon-mastery-4", at: 0 });
      const unknown = classIn(FIGHTER, fighterClass, 4, [first, { key: "weapon-mastery-4", selections: [{ key: "weapon:spoon", label: "Spoon" }] }]);
      expect(issue(buildOf([unknown]), buildOf([fighter4]))).toMatchObject({ key: "weapon-mastery-4", message: "Not one of this choice's values." });
    });

    test("a premature award is refused by the owner's class level, also when another class makes up the character level", () => {
      expect(issue(buildOf([classIn(BARBARIAN, barbarianClass, 3, [answer("weapon-mastery-1", "Greataxe", "Handaxe"), answer("weapon-mastery-4", "Battleaxe")])])))
        .toMatchObject({ key: "weapon-mastery-4", message: "The character has not reached this award." });
      const mixed = buildOf([classIn(FIGHTER, fighterClass, 3), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-4", "Battleaxe")])]);
      expect(issue(mixed)).toMatchObject({ ref: `class:${BARBARIAN}`, key: "weapon-mastery-4" });
      expect(issue(buildOf([classIn(BARBARIAN, barbarianClass, 4, [answer("weapon-mastery-1", "Greataxe", "Handaxe"), answer("weapon-mastery-4", "Battleaxe")])]))).toBeUndefined();
    });

    test("held picks stay: an unchanged save passes even over a stored repeat, a new pick of a held kind is refused wherever it sits, and of two new ones the later goes", () => {
      const doubled = buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longsword", "Greataxe")])]);
      expect(issue(doubled, doubled)).toBeUndefined();
      // The Fighter's new Longsword comes first in the build, the Barbarian's held one claims the kind.
      const stored = buildOf([fighter1([]), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longsword", "Greataxe")])]);
      expect(issue(doubled, stored)).toMatchObject({ ref: `class:${FIGHTER}` });
      const fresh = buildOf([fighter1([]), classIn(BARBARIAN, barbarianClass, 1)]);
      expect(issue(doubled, fresh)).toMatchObject({ ref: `class:${BARBARIAN}` });
      // `only` judges one owner's picks; the others' new picks (an earlier request of the save) claim their kinds first,
      // whatever the build order (06-R2): judging the Fighter alone refuses its Longsword, as judging the Barbarian alone does.
      expect(pcMasteryIssue(doubled, catalog, fresh, ref => ref === `class:${FIGHTER}`)).toMatchObject({ ref: `class:${FIGHTER}`, at: 0, message: expect.stringContaining("already") });
      expect(pcMasteryIssue(doubled, catalog, fresh, ref => ref === `class:${BARBARIAN}`)).toMatchObject({ ref: `class:${BARBARIAN}`, at: 0 });
      // A feat before a class: the feat's new Longsword (acquired first) refuses the Fighter's, and the other way round.
      const featFirst = buildOf([fighter1()], [featHeld(fieldMaster, [answer("mastery-1", "Longsword")])]);
      const none = buildOf([fighter1([])]);
      expect(pcMasteryIssue(featFirst, catalog, none, ref => ref === `class:${FIGHTER}`)).toMatchObject({ ref: `class:${FIGHTER}`, at: 0 });
      expect(pcMasteryIssue(featFirst, catalog, none, ref => ref === `feature:feature-${fieldMaster.id}`)).toMatchObject({ ref: `feature:feature-${fieldMaster.id}` });
      // Partial answers are fine; an owner whose option is not read counts nothing.
      expect(issue(buildOf([fighter1([answer("weapon-mastery-1", "Longsword")])]))).toBeUndefined();
      expect(pcMasteryIssue(doubled, new Map(), fresh)).toBeUndefined();
    });

    test("a pick of an award above a level its class lost is new, not held: sent back after Fighter 4 → 3 it is refused (06-R3)", () => {
      const answers = [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword"), answer("weapon-mastery-4", "Longbow")];
      const four = buildOf([classIn(FIGHTER, fighterClass, 4, answers)]);
      const replayed = buildOf([classIn(FIGHTER, fighterClass, 3, answers)]);
      expect(issue(replayed, four)).toEqual({ ref: `class:${FIGHTER}`, key: "weapon-mastery-4", at: 0, message: "The character has not reached this award." });
      expect(issue(four, four)).toBeUndefined();
      // An award the catalog moved above a level the class never lost stays held: the unchanged save passes.
      expect(issue(replayed, replayed)).toBeUndefined();
    });

    test("a class's award answered on a feature is refused, whatever the character level (06-R4)", () => {
      const mixed = (features: PcFeature[]) => buildOf([classIn(FIGHTER, fighterClass, 3), classIn(BARBARIAN, barbarianClass, 1)], features);
      const posed = featHeld(barbarianClass, [answer("weapon-mastery-4", "Battleaxe")]);
      expect(issue(mixed([posed]), mixed([]))).toEqual({ ref: `feature:feature-${barbarianClass.id}`, key: "weapon-mastery-4", at: 0, message: "This award is not this owner's to give." });
      // A subclass's own award is on its subclass; a class option posed as the subclass is refused too.
      const asSubclass = buildOf([{ ...classIn(BARBARIAN, barbarianClass, 4), subclass: { name: "Posed", catalogId: fighterClass.id, choices: [answer("weapon-mastery-1", "Maul")] } }]);
      expect(issue(asSubclass, buildOf([classIn(BARBARIAN, barbarianClass, 4)]))).toMatchObject({ ref: `subclass:${BARBARIAN}`, message: "This award is not this owner's to give." });
    });

    test("pcWithMasteryMarks marks each answered mastery award on its owner, keeps a mark whose choice is gone, and drops one whose answer went (06-R1)", () => {
      const build = buildOf([classIn(FIGHTER, fighterClass, 1, [answer("weapon-mastery-1", "Longsword")])], [featHeld(fieldMaster, [answer("mastery-1", "Maul")]), featHeld(armsTraining, [{ key: "weapon-1", selections: [{ key: "weapon:longsword", label: "Longsword" }] }])]);
      const marked = pcWithMasteryMarks(build, catalog);
      expect(marked.classes[0].origin.applied).toEqual([pcMasteryMark("weapon-mastery-1")]);
      expect(marked.features.map(feature => feature.source.applied)).toEqual([[pcMasteryMark("mastery-1")], undefined]);
      expect(pcWithMasteryMarks(marked, catalog)).toBe(marked);
      // The GM removed the choice: the mark is the answer's only evidence and stays.
      const removed = new Map(catalog).set(fieldMaster.id, { ...fieldMaster, choices: [] });
      expect(pcWithMasteryMarks(marked, removed).features[0].source.applied).toEqual([pcMasteryMark("mastery-1")]);
      // The answer went: so does its mark.
      const unanswered = { ...marked, features: [{ ...marked.features[0], choices: [] }, marked.features[1]] };
      expect(pcWithMasteryMarks(unanswered, catalog).features[0].source).not.toHaveProperty("applied");
    });
  });
});

// catalog-resource-costs 02 (design §3): a one-die cost borrows the single Superiority or Psionic Energy Dice pool that a
// still-held feature grants on the same class instance. Ownership comes from the provider, never from a borrower.
describe("shared dice owned by a granting feature (catalog-resource-costs 02)", () => {
  const FIGHTER = "fighter" as PcClassId;
  const SECOND = "fighter-2" as PcClassId;
  const ROGUE = "rogue" as PcClassId;
  const dice = (key: "superiority-dice" | "psionic-energy-dice", label: string): NonNullable<PcCatalogMetadata["resources"]>[number] =>
    ({ key, label, capacity: { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 4, 4, 5] }, recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] });
  const cost = (key: string, amount = 1): PcCatalogMetadata => ({ consumes: [{ resourceKey: key, amount }] });
  const master = option(871, "subclass", "Battle Master");
  const psiWarrior = option(881, "subclass", "Psi Warrior");
  const soulknife = option(891, "subclass", "Soulknife");
  const superiority = option(872, "subclassFeature", "Combat Superiority", { level: 3, parent: master, metadata: { resources: [dice("superiority-dice", "Superiority Dice")] } });
  const ambush = option(873, "optionalFeature", "Ambush", { families: ["MV:B"], metadata: cost("superiority-dice") });
  const trip = option(874, "optionalFeature", "Trip Attack", { families: ["MV:B"], metadata: cost("superiority-dice") });
  const maneuvers = { kind: "optionalFeature" as const, key: "optionalfeatureProgression-1-3", label: "Maneuvers", count: 3, filter: { families: ["MV:B"] }, level: 3 };
  const masterWithPicks = { ...master, choices: [maneuvers] };
  const psionicPower = (id: number, parent: PcCatalogOptionDetail) =>
    option(id, "subclassFeature", "Psionic Power", { level: 3, parent, metadata: { resources: [dice("psionic-energy-dice", "Psionic Energy Dice")] } });
  const psiPower = psionicPower(882, psiWarrior);
  const knifePower = psionicPower(892, soulknife);
  const field = option(883, "subclassFeature", "Protective Field", { level: 3, parent: psiWarrior, metadata: cost("psionic-energy-dice") });
  const teleport = option(893, "subclassFeature", "Psychic Teleportation", { level: 3, parent: soulknife, metadata: cost("psionic-energy-dice") });

  const fighterOf = (id: PcClassId, subclass: PcCatalogOptionDetail = master, catalogId = 870): PcClass =>
    classOf({ id, level: 3, origin: { name: "Fighter", catalogId, choices: [] }, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } });
  const builds = (...classes: PcClass[]) => withClass(classes[0], { classes, levels: classRecords(...classes) });
  const take = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}, targets: PcCatalogOptionDetail[] = []) => {
    const input = { build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), ...context };
    let next = 0;
    return applyAcquireLines(detail, { ...input, entity }, resolveAcquirePlan(detail, input).lines, {
      options: new Map([detail, ...targets].map(entry => [entry.id, entry])), spells: new Map(),
      newId: prefix => `${prefix}-${detail.id}-${build.features.length}-${next += 1}`,
    }).build;
  };
  const named = (build: PcBuild, name: string) => build.features.filter(feature => feature.name === name);
  const poolOf = (build: PcBuild, classId: PcClassId, key = "superiority-dice") =>
    build.pools.find(pool => pool.resourceKey === key && pool.scaling?.classId === classId)!;
  const pick = (target: PcCatalogOptionDetail) => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id });
  /** Battle Master's confirmed maneuver picks, applied as Build's preview and the server do. */
  const pickManeuvers = (build: PcBuild, classId: PcClassId, ...targets: PcCatalogOptionDetail[]) =>
    take(masterWithPicks, build, { classId, selections: [{ key: maneuvers.key, selections: targets.map(pick) }] }, targets);

  test("a confirmed Battle Master pick is a real held feature on its class that borrows the Combat Superiority pool, in either order", () => {
    const base = builds(fighterOf(FIGHTER));
    const providerFirst = pickManeuvers(take(superiority, base, { classId: FIGHTER }), FIGHTER, ambush, trip);
    const pool = poolOf(providerFirst, FIGHTER);
    expect(named(providerFirst, "Combat Superiority")).toEqual([expect.objectContaining({ classId: FIGHTER, poolIds: [pool.id] })]);
    for (const name of ["Ambush", "Trip Attack"]) {
      expect(named(providerFirst, name)).toEqual([expect.objectContaining({
        classId: FIGHTER, from: { ref: `subclass:${FIGHTER}`, choice: maneuvers.key }, poolIds: [pool.id],
        source: expect.objectContaining({ applied: ["consumes.superiority-dice"] }),
      })]);
    }
    // Picks confirmed before the provider link when the pool arrives.
    const picksFirst = pickManeuvers(base, FIGHTER, ambush);
    expect(named(picksFirst, "Ambush")[0].poolIds).toBeUndefined();
    const later = take(superiority, picksFirst, { classId: FIGHTER });
    expect(named(later, "Ambush")[0].poolIds).toEqual([poolOf(later, FIGHTER).id]);
    // One pool for the owner and both consumers.
    expect(later.pools).toHaveLength(1);
  });

  test("only a one-die cost of the shared dice is recorded; other keys keep their amounts; forged marks are replaced", () => {
    const marks = (detail: PcCatalogOptionDetail, applied?: string[]) => pcWithFeatureMarks({ ...pcCatalogOrigin(detail), ...applied ? { applied } : {} }, detail).applied ?? [];
    expect(marks(option(1, "optionalFeature", "Costly", { metadata: cost("superiority-dice", 2) }))).toEqual([]);
    expect(marks(option(1, "subclassFeature", "Bastion", { parent: psiWarrior, metadata: cost("psionic-energy-dice", 3) }))).toEqual([]);
    expect(marks(option(1, "optionalFeature", "Flurry", { metadata: cost("focus", 2) }))).toEqual(["consumes.focus"]);
    expect(marks(field)).toEqual(["consumes.psionic-energy-dice", `subclass.${psiWarrior.id}`]);
    expect(marks(psiPower)).toEqual([`subclass.${psiWarrior.id}`]);
    // Only Psionic Energy Dice are bound to their subclass: a maneuver, Combat Superiority (a copied Battle Master holds it
    // too) and a parented feature of another key are not.
    expect(marks(ambush)).toEqual(["consumes.superiority-dice"]);
    expect(marks(superiority)).toEqual([]);
    expect(marks(option(1, "subclassFeature", "Rune", { parent: psiWarrior, metadata: cost("runes") }))).toEqual(["consumes.runes"]);
    expect(marks(ambush, ["consumes.focus", "subclass.999", "unlinked.focus"])).toEqual(["unlinked.focus", "consumes.superiority-dice"]);
  });

  test("two identical Fighter instances, a feature on another class and one without a class never borrow across owners", () => {
    let build = builds(fighterOf(FIGHTER), fighterOf(SECOND), classOf({ id: ROGUE, origin: { name: "Rogue", catalogId: 895, choices: [] } }));
    build = take(superiority, take(superiority, build, { classId: FIGHTER }), { classId: SECOND });
    const [first, second] = [poolOf(build, FIGHTER), poolOf(build, SECOND)];
    expect(first.id).not.toBe(second.id);
    build = pickManeuvers(build, SECOND, ambush);
    expect(named(build, "Ambush")).toEqual([expect.objectContaining({ classId: SECOND, poolIds: [second.id] })]);
    // Trip Attack following the Rogue, and one added without a class (no parent to infer one from), stay manual.
    expect(pcOwningClassId(trip, build)).toBeUndefined();
    const onRogue = take(trip, build, { classId: ROGUE });
    expect(named(onRogue, "Trip Attack")[0]).toMatchObject({ classId: ROGUE });
    expect(named(onRogue, "Trip Attack")[0].poolIds ?? []).toEqual([]);
    const loose = take(trip, build);
    expect(named(loose, "Trip Attack")[0].classId).toBeUndefined();
    expect(named(loose, "Trip Attack")[0].poolIds ?? []).toEqual([]);
  });

  test("Psi consumers pay only from their own subclass's Psionic Power; a wrong parent or a misplaced provider never links", () => {
    let build = builds(fighterOf(FIGHTER, psiWarrior), classOf({ id: ROGUE, level: 3, origin: { name: "Rogue", catalogId: 895, choices: [] },
      subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } }));
    build = take(knifePower, take(psiPower, build, { classId: FIGHTER }), { classId: ROGUE });
    const [psi, knife] = [poolOf(build, FIGHTER, "psionic-energy-dice"), poolOf(build, ROGUE, "psionic-energy-dice")];
    expect(named(take(field, build, { classId: FIGHTER }), "Protective Field")[0].poolIds).toEqual([psi.id]);
    expect(named(take(teleport, build, { classId: ROGUE }), "Psychic Teleportation")[0].poolIds).toEqual([knife.id]);
    // Protective Field following the Soulknife Rogue has the wrong parent.
    const wrong = named(take(field, build, { classId: ROGUE }), "Protective Field")[0];
    expect(wrong).toMatchObject({ classId: ROGUE });
    expect(wrong.poolIds ?? []).toEqual([]);
    // A Psi Warrior's Psionic Power held on the Rogue provides nothing there, even to an unbound homebrew consumer.
    const misplaced = take(psiPower, builds(classOf({ id: ROGUE, level: 3, origin: { name: "Rogue", catalogId: 895, choices: [] },
      subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } })), { classId: ROGUE });
    const homebrew = option(899, "optionalFeature", "Mind Spark", { metadata: cost("psionic-energy-dice") });
    expect(named(take(homebrew, misplaced, { classId: ROGUE }), "Mind Spark")[0].poolIds ?? []).toEqual([]);
    // A subclass change drops the bound link.
    const changed = detachRemovedClasses(build, { ...take(field, build, { classId: FIGHTER }), classes: build.classes.map(entry => entry.id === FIGHTER
      ? { ...entry, subclass: { name: master.name, catalogId: master.id, choices: [] } } : entry) }, entity);
    expect(named(changed, "Protective Field")[0].poolIds ?? []).toEqual([]);
  });

  test("two providers on one class suppress the automatic link until resolved; a player's own link stays", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush);
    const pool = poolOf(linked, FIGHTER);
    const own: PcFeature["poolIds"] = ["own" as PcManualPoolId];
    const withOwn = { ...linked, pools: [...linked.pools, { id: "own" as PcManualPoolId, label: "Own", capacity: 2, source: { name: "Own" }, recovery: [] }],
      features: linked.features.map(feature => feature.name === "Ambush" ? { ...feature, poolIds: [pool.id, ...own] } : feature) };
    // A second provider of the same option (a homebrew copy) on the same Fighter.
    const doubled = take({ ...superiority, id: 879, name: "Combat Superiority II" }, withOwn, { classId: FIGHTER });
    expect(doubled.pools.filter(entry => entry.resourceKey === "superiority-dice")).toHaveLength(2);
    expect(named(doubled, "Ambush")[0].poolIds).toEqual(own);
    expect(named(doubled, "Ambush")[0].source.applied).toEqual(["consumes.superiority-dice"]);
    // Resolving it (removing the copy and its pool) links the remaining provider again.
    const copy = named(doubled, "Combat Superiority II")[0];
    const resolved = detachRemovedClasses(doubled, withoutFeature(doubled, copy.id), entity);
    expect(named(resolved, "Ambush")[0].poolIds).toEqual([...own, pool.id]);
  });

  test("removing the provider retires its pool and every borrower's link, by Undo's removal and by a save; Undo of that restores a fresh link", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush, trip);
    const provider = named(linked, "Combat Superiority")[0];
    const pool = poolOf(linked, FIGHTER);
    const removed = withoutFeature(linked, provider.id);
    expect(removed.pools).toEqual([]);
    expect(removed.features.map(feature => feature.poolIds ?? [])).toEqual([[], []]);
    // A save that omits the provider but keeps its pool (the borrowers still point at it) retires both.
    const saved = detachRemovedClasses(linked, { ...linked, features: linked.features.filter(feature => feature.id !== provider.id) }, entity);
    expect(saved.pools).toEqual([]);
    expect(saved.features.map(feature => feature.poolIds ?? [])).toEqual([[], []]);
    // One save removing the provider with its borrowers, the pool kept or omitted, leaves no pool and no link.
    const consumers = new Set(["Combat Superiority", "Ambush", "Trip Attack"]);
    const bare = linked.features.filter(feature => !consumers.has(feature.name));
    for (const pools of [linked.pools, []]) expect(detachRemovedClasses(linked, { ...linked, features: bare, pools }, entity).pools).toEqual([]);
    // Removing the last borrower keeps the provider's pool; a save omitting it restores it while the provider holds.
    const lastBorrower = detachRemovedClasses(linked, { ...withoutFeature(linked, named(linked, "Ambush")[0].id), pools: [] }, entity);
    expect(lastBorrower.pools).toEqual([pool]);
    expect(named(lastBorrower, "Trip Attack")[0].poolIds).toEqual([pool.id]);
    // The provider restored with a new pool ID links both consumers again (neither was unlinked).
    const restored = take(superiority, saved, { classId: FIGHTER });
    const again = poolOf(restored, FIGHTER);
    expect(again.id).not.toBe(pool.id);
    expect(restored.features.filter(feature => feature.name !== "Combat Superiority").map(feature => feature.poolIds)).toEqual([[again.id], [again.id]]);
  });

  test("an explicit unlink survives refresh, provider replacement and save; a detached manual pool keeps its link; reacquiring starts fresh", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush, trip);
    const pool = poolOf(linked, FIGHTER);
    const ambushId = named(linked, "Ambush")[0].id;
    const untracked = detachRemovedClasses(linked, { ...linked, features: linked.features.map(feature => feature.id === ambushId ? { ...feature, poolIds: [] } : feature) }, entity);
    expect(named(untracked, "Ambush")[0].source.applied).toEqual(["consumes.superiority-dice", "unlinked.superiority-dice"]);
    // Unchanged save, refresh of the consumer and of the provider, level up.
    const kept = detachRemovedClasses(untracked, untracked, entity);
    expect(kept).toEqual(untracked);
    const refreshed = refreshPcOrigin(refreshPcOrigin(kept, `feature:${ambushId}`, ambush)!, `feature:${named(kept, "Combat Superiority")[0].id}`, superiority)!;
    expect(named(refreshed, "Ambush")[0].poolIds).toEqual([]);
    expect(named(refreshed, "Trip Attack")[0].poolIds).toEqual([pool.id]);
    // Provider removed and restored under a new pool ID: Ambush stays unlinked, Trip Attack relinks.
    const replaced = take(superiority, withoutFeature(refreshed, named(refreshed, "Combat Superiority")[0].id), { classId: FIGHTER });
    const again = poolOf(replaced, FIGHTER);
    expect(named(replaced, "Ambush")[0].poolIds).toEqual([]);
    expect(named(replaced, "Trip Attack")[0].poolIds).toEqual([again.id]);
    // Removing and reacquiring Ambush is a fresh link.
    const reacquired = pickManeuvers({ ...withoutFeature(replaced, ambushId), classes: replaced.classes.map(entry => ({ ...entry, subclass: { ...entry.subclass!, choices: [] } })) }, FIGHTER, ambush);
    expect(named(reacquired, "Ambush").map(feature => feature.poolIds)).toEqual([[again.id]]);
    // Made manual by the player, the provider's pool keeps the links it had, and no new consumer links it automatically.
    const manual = { ...again, capacity: 4, scaling: undefined };
    const detached = detachRemovedClasses(reacquired, { ...reacquired, pools: [manual] }, entity);
    expect(named(detached, "Trip Attack")[0].poolIds).toEqual([again.id]);
    expect(named(take(option(875, "optionalFeature", "Riposte", { metadata: cost("superiority-dice") }), detached, { classId: FIGHTER }), "Riposte")[0].poolIds ?? []).toEqual([]);
  });

  test("a maneuver stored before the link existed links on refresh and on a save, never as an explicit unlink", () => {
    const provider = take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER });
    const stored: PcBuild = { ...provider, features: [...provider.features, { id: "feature-old" as PcFeatureId, name: "Ambush", category: "class", classId: FIGHTER,
      source: pcWithFeatureMarks(pcCatalogOrigin(ambush), ambush), choices: [], paragraphs: [], poolIds: [] }] };
    const pool = poolOf(stored, FIGHTER);
    expect(named(refreshPcOrigin(stored, "feature:feature-old" as PcOriginRef, ambush)!, "Ambush")[0]).toMatchObject({ poolIds: [pool.id], source: { applied: ["consumes.superiority-dice"] } });
    expect(named(detachRemovedClasses(stored, stored, entity), "Ambush")[0]).toMatchObject({ poolIds: [pool.id], source: { applied: ["consumes.superiority-dice"] } });
  });

  // Fix round 1 (02-R1–R5): ownership needs positive evidence, the exact granted ID and the two reviewed keys only.
  const psiBuild = () => take(psiPower, builds(fighterOf(FIGHTER, psiWarrior), classOf({ id: ROGUE, level: 3, origin: { name: "Rogue", catalogId: 895, choices: [] },
    subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } })), { classId: FIGHTER });

  test("02-R1: Psionic Energy Dice link only a bound consumer to its subclass's held Psionic Power, never a substitute provider", () => {
    const base = builds(fighterOf(FIGHTER, psiWarrior));
    // An unrelated optional feature granting the key on the Psi Warrior Fighter, before Psionic Power: Field stays manual.
    const unrelated = option(884, "optionalFeature", "Psychic Well", { metadata: { resources: [dice("psionic-energy-dice", "Psychic Well")] } });
    const substitute = take(unrelated, base, { classId: FIGHTER });
    expect(poolOf(substitute, FIGHTER, "psionic-energy-dice")).toBeDefined();
    const fieldOnSubstitute = take(field, substitute, { classId: FIGHTER });
    expect(named(fieldOnSubstitute, "Protective Field")[0].poolIds ?? []).toEqual([]);
    // Refresh of the consumer reads the same evidence.
    const refreshed = refreshPcOrigin(fieldOnSubstitute, `feature:${named(fieldOnSubstitute, "Protective Field")[0].id}`, field)!;
    expect(named(refreshed, "Protective Field")[0].poolIds ?? []).toEqual([]);
    // A class or subclass pool of the key is no Psionic Power either.
    for (const owner of [{ name: "Fighter", catalogId: 870 }, { name: psiWarrior.name, catalogId: psiWarrior.id }]) {
      const pooled: PcBuild = { ...base, pools: [{ id: "psi-own" as PcManualPoolId, label: "Psionic Energy Dice", capacity: 0,
        scaling: { kind: "table", by: "classLevel", table: [0, 0, 4], classId: FIGHTER }, source: owner, resourceKey: "psionic-energy-dice", recovery: [] }] };
      expect(named(take(field, pooled, { classId: FIGHTER }), "Protective Field")[0].poolIds ?? []).toEqual([]);
    }
    // An unparented consumer of the key (no subclass mark) never links, even beside the real Psionic Power.
    const real = take(psiPower, substitute, { classId: FIGHTER });
    const psi = real.pools.find(pool => pool.source.catalogId === psiPower.id)!;
    const loose = option(885, "optionalFeature", "Mind Spark", { metadata: cost("psionic-energy-dice") });
    expect(named(take(loose, real, { classId: FIGHTER }), "Mind Spark")[0].poolIds ?? []).toEqual([]);
    // Allowed: the bound consumer beside the bound Psionic Power links exactly that pool, never the substitute's.
    expect(named(take(field, real, { classId: FIGHTER }), "Protective Field")[0].poolIds).toEqual([psi.id]);
    // A Psionic Power whose subclass mark was stripped (a redacted preview) provides nothing: the preview fails closed.
    const redacted: PcBuild = { ...real, features: real.features.map(feature => feature.source.catalogId === psiPower.id
      ? { ...feature, source: { ...feature.source, applied: [] } } : feature) };
    expect(named(take(field, redacted, { classId: FIGHTER }), "Protective Field")[0].poolIds ?? []).toEqual([]);
  });

  test("02-R2: only the feature granted this exact pool owns it; an ungranted copy neither keeps nor restores it, a genuine overlap does", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush);
    const pool = poolOf(linked, FIGHTER);
    // A second copy of Combat Superiority on the same Fighter, added directly (no grant): it holds no pool.
    const direct: PcFeature = { id: "feature-copy" as PcFeatureId, name: "Combat Superiority", category: "class", classId: FIGHTER,
      source: pcWithFeatureMarks(pcCatalogOrigin(superiority), superiority), choices: [], paragraphs: [] };
    const doubled = detachRemovedClasses(linked, { ...linked, features: [...linked.features, direct] }, entity);
    const [original, copy] = named(doubled, "Combat Superiority");
    expect(doubled.pools).toEqual([pool]);
    expect(copy.poolIds ?? []).toEqual([]);
    expect(named(doubled, "Ambush")[0].poolIds).toEqual([pool.id]);
    // The original removed, the pool still sent for Ambush (Build keeps a used pool) or omitted: retired with Ambush's link.
    for (const pools of [doubled.pools, []]) {
      const saved = detachRemovedClasses(doubled, { ...doubled, pools, features: doubled.features.filter(feature => feature.id !== original.id) }, entity);
      expect(saved.pools).toEqual([]);
      expect(named(saved, "Ambush")[0].poolIds ?? []).toEqual([]);
    }
    expect(withoutFeature(doubled, original.id).pools).toEqual([]);
    // A save that claims the ID for the copy is not a grant: the claim goes, and the pool retires with the original.
    const claimed = detachRemovedClasses(doubled, { ...doubled, features: doubled.features.filter(feature => feature.id !== original.id)
      .map(feature => feature.id === copy.id ? { ...feature, poolIds: [pool.id] } : feature) }, entity);
    expect(claimed.pools).toEqual([]);
    expect(named(claimed, "Combat Superiority")[0].poolIds ?? []).toEqual([]);
    // A genuine overlapping owner the locked build records (both copies hold the granted ID) keeps the pool and the link.
    const overlap: PcBuild = { ...doubled, features: doubled.features.map(feature => feature.id === copy.id ? { ...feature, poolIds: [pool.id] } : feature) };
    const survived = detachRemovedClasses(overlap, { ...overlap, features: overlap.features.filter(feature => feature.id !== original.id) }, entity);
    expect(survived.pools).toEqual([pool]);
    expect(named(survived, "Ambush")[0].poolIds).toEqual([pool.id]);
    expect(withoutFeature(overlap, original.id).pools).toEqual([pool]);
  });

  test("02-R2, R5 omitted definition: a claim with the shared pool left out is guarded too; manual conversion and overlap stay", () => {
    const linked = pickManeuvers(pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush), FIGHTER, trip);
    const pool = poolOf(linked, FIGHTER);
    const direct: PcFeature = { id: "feature-copy" as PcFeatureId, name: "Combat Superiority", category: "class", classId: FIGHTER,
      source: pcWithFeatureMarks(pcCatalogOrigin(superiority), superiority), choices: [], paragraphs: [] };
    const doubled = detachRemovedClasses(linked, { ...linked, features: [...linked.features, direct] }, entity);
    const [original, copy] = named(doubled, "Combat Superiority");
    const claim = (base: PcBuild, id: PcFeatureId) => base.features.map(feature => feature.id === id ? { ...feature, poolIds: [pool.id] } : feature);
    // R2: the original removed, the copy claims the ID and the definition is omitted: nothing restores the pool or keeps a link.
    for (const pools of [doubled.pools, []]) {
      const saved = detachRemovedClasses(doubled, { ...doubled, pools, features: claim(doubled, copy.id).filter(feature => feature.id !== original.id) }, entity);
      expect(saved.pools).toEqual([]);
      for (const name of ["Combat Superiority", "Ambush", "Trip Attack"]) expect(named(saved, name)[0].poolIds ?? []).toEqual([]);
    }
    // R5: Trip explicitly unlinked keeps no link it sends back, with the definition sent or omitted; Ambush keeps the pool.
    const tripId = named(doubled, "Trip Attack")[0].id;
    const unlinked = detachRemovedClasses(doubled, { ...doubled, features: doubled.features.map(feature => feature.id === tripId ? { ...feature, poolIds: [] } : feature) }, entity);
    expect(named(unlinked, "Trip Attack")[0].source.applied).toContain("unlinked.superiority-dice");
    for (const pools of [unlinked.pools, []]) {
      const saved = detachRemovedClasses(unlinked, { ...unlinked, pools, features: claim(unlinked, tripId) }, entity);
      expect(saved.pools).toEqual([pool]);
      expect(named(saved, "Trip Attack")[0].poolIds ?? []).toEqual([]);
      expect(named(saved, "Ambush")[0].poolIds).toEqual([pool.id]);
    }
    // A manual conversion in the same save keeps a link sent to it, also a new one.
    const manual: PcPoolDefinition = { ...pool, capacity: 4 };
    delete manual.scaling;
    const converted = detachRemovedClasses(unlinked, { ...unlinked, pools: [manual], features: claim(unlinked, tripId) }, entity);
    expect(converted.pools).toEqual([manual]);
    expect(named(converted, "Trip Attack")[0].poolIds).toEqual([pool.id]);
    // A genuine overlap the locked build records survives the original's removal with the definition omitted.
    const overlap: PcBuild = { ...doubled, features: claim(doubled, copy.id) };
    const survived = detachRemovedClasses(overlap, { ...overlap, pools: [], features: overlap.features.filter(feature => feature.id !== original.id) }, entity);
    expect(survived.pools).toEqual([pool]);
    expect(named(survived, "Ambush")[0].poolIds).toEqual([pool.id]);
    expect(named(survived, "Combat Superiority")[0].poolIds).toEqual([pool.id]);
  });

  test("02-R3: another key keeps class ownership; a sibling feature's counter neither steals nor drops a class link", () => {
    const classPool: PcPoolDefinition = { id: "runes-class" as PcManualPoolId, label: "Rune Charges", capacity: 0,
      scaling: { kind: "formula", by: "classLevel", factor: 2, classId: ID }, source: pcCatalogOrigin(runeguard), resourceKey: "runes", recovery: [] };
    const burst = option(1001, "classFeature", "Rune Burst", { level: 1, metadata: cost("runes") });
    const well = option(1002, "optionalFeature", "Rune Well", { metadata: { resources: [{ key: "runes", label: "Rune Well",
      capacity: { kind: "table", by: "classLevel", table: [2, 2, 2] }, recovery: [{ on: "long", kind: "all" }] }] } });
    const linked = take(burst, withClass(classOf(), { pools: [classPool] }), { classId: ID });
    expect(named(linked, "Rune Burst")[0].poolIds).toEqual([classPool.id]);
    const sibling = take(well, linked, { classId: ID });
    expect(sibling.pools).toHaveLength(2);
    expect(named(sibling, "Rune Burst")[0].poolIds).toEqual([classPool.id]);
    // Without the class pool the sibling's counter is no class resource: Rune Burst stays manual.
    const alone = take(burst, take(well, withClass(classOf()), { classId: ID }), { classId: ID });
    expect(named(alone, "Rune Burst")[0].poolIds ?? []).toEqual([]);
    // Removing the sibling keeps the class pool and its link.
    const gone = withoutFeature(sibling, named(sibling, "Rune Well")[0].id);
    expect(gone.pools).toEqual([classPool]);
    expect(named(detachRemovedClasses(sibling, gone, entity), "Rune Burst")[0].poolIds).toEqual([classPool.id]);
  });

  test("02-R4: a detached copy on Fighter A keeps its ID, links and spend; Fighter B gets its own grant once", () => {
    let build = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER), fighterOf(SECOND)), { classId: FIGHTER }), FIGHTER, ambush);
    const pool = poolOf(build, FIGHTER);
    // Configure uses made A's dice manual: the server keeps the key and drops the scaling.
    const manual: PcPoolDefinition = { ...pool, capacity: 4 };
    delete manual.scaling;
    build = detachRemovedClasses(build, { ...build, pools: [manual] }, entity);
    expect(named(build, "Ambush")[0].poolIds).toEqual([pool.id]);
    const plan = resolveAcquirePlan(superiority, { build, entity, characterLevel: 6, classId: SECOND });
    expect(plan.lines.find(line => line.kind === "pool")?.alreadyPresent).toBeFalsy();
    build = take(superiority, build, { classId: SECOND });
    const second = poolOf(build, SECOND);
    expect(build.pools).toEqual([manual, second]);
    build = pickManeuvers(build, SECOND, trip);
    expect(named(build, "Trip Attack")[0].poolIds).toEqual([second.id]);
    expect(named(build, "Ambush")[0].poolIds).toEqual([pool.id]);
    // Replay of B's own grant adds nothing, scaled or detached; A's replay keeps its detached copy too.
    expect(take(superiority, build, { classId: SECOND }).pools).toEqual(build.pools);
    const bManual: PcPoolDefinition = { ...second, capacity: 4 };
    delete bManual.scaling;
    const bothManual = { ...build, pools: [manual, bManual] };
    expect(take(superiority, bothManual, { classId: SECOND }).pools).toEqual(bothManual.pools);
    expect(take(superiority, bothManual, { classId: FIGHTER }).pools).toEqual(bothManual.pools);
  });

  test("02-R5: a save never adds a shared-dice link itself; an unlink, a player's own counter and other keys behave as before", () => {
    let build = take(knifePower, psiBuild(), { classId: ROGUE });
    build = take(field, build, { classId: FIGHTER });
    const [psi, knife] = [poolOf(build, FIGHTER, "psionic-energy-dice"), poolOf(build, ROGUE, "psionic-energy-dice")];
    const fieldId = named(build, "Protective Field")[0].id;
    expect(named(build, "Protective Field")[0].poolIds).toEqual([psi.id]);
    const own: PcPoolDefinition = { id: "own" as PcManualPoolId, label: "Own", capacity: 2, source: { name: "Own" }, recovery: [] };
    const rune: PcPoolDefinition = { id: "rune-pool" as PcManualPoolId, label: "Runes", capacity: 0, scaling: { kind: "table", by: "classLevel", table: [1, 1, 1], classId: ROGUE },
      source: { name: "Rogue", catalogId: 895 }, resourceKey: "runes", recovery: [] };
    const sent = (base: PcBuild, poolIds: string[]): PcBuild => ({ ...base, pools: [...base.pools, own, rune],
      features: base.features.map(feature => feature.id === fieldId ? { ...feature, poolIds: poolIds as PcManualPoolId[] } : feature) });
    // The Rogue's dice added to Field's links go; its own new counter and a link to another key stay.
    const forged = detachRemovedClasses(build, sent(build, [psi.id, knife.id, own.id, rune.id]), entity);
    expect(named(forged, "Protective Field")[0].poolIds).toEqual([psi.id, own.id, rune.id]);
    // After Stop tracking, sending the link back is refused the same way; the unlink stays.
    const untracked = detachRemovedClasses(build, sent(build, []), entity);
    expect(named(untracked, "Protective Field")[0].source.applied).toContain("unlinked.psionic-energy-dice");
    const relinked = detachRemovedClasses(untracked, sent(untracked, [psi.id, knife.id]), entity);
    expect(named(relinked, "Protective Field")[0].poolIds).toEqual([]);
    // A brand-new feature sent with the dice starts with only what the reconcile links.
    const added = detachRemovedClasses(build, { ...build, features: [...build.features, { ...named(build, "Protective Field")[0], id: "feature-new" as PcFeatureId,
      poolIds: [knife.id] }] }, entity);
    expect(added.features.find(feature => feature.id === "feature-new")!.poolIds).toEqual([psi.id]);
    // An unchanged save keeps the held link.
    expect(detachRemovedClasses(build, build, entity)).toEqual(build);
  });
});

describe("slot-level grants", () => {
  const casting = (progression: "full" | "half" | "pact") => ({ spellcasting: { ability: "int" as const, progression, preparation: "prepared" as const, countByLevel: [2, 3, 4, 5, 6, 7] } });
  const gift = option(720, "feat", "Abjuration Adept", {
    metadata: {
      spellGroups: [{ id: "abj", label: "Abjuration", ability: "int" }],
      spellSuggestions: [1, 2].map(rank => ({
        name: rank === 1 ? "Shield" : "Lesser Restoration", source: "XPHB", mode: "prepared" as const, level: rank,
        spellGrant: { groupId: "abj", levelBasis: "slotLevel" as const },
      })),
    },
  });
  const caster = (progression: "full" | "half" | "pact", level: number, patch: Partial<PcClass> = {}) =>
    classOf({ level, rules: casting(progression), ...patch });
  const feature: PcFeature = { id: "gift" as PcFeatureId, name: gift.name, category: "feat", choices: [], paragraphs: [], source: { name: gift.name, catalogId: gift.id } };
  const held = (...classes: PcClass[]) => withClass(classes[0], { classes, features: [feature] });
  const offered = (build: PcBuild) => resolveAcquirePlan(gift, {
    build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), featureId: feature.id,
  }).lines.filter(line => line.kind === "spell" && !line.alreadyPresent).map(line => line.label);
  const names = (build: PcBuild) => build.spellSources.flatMap(source => source.spells.map(spell => spell.name));
  const take = (build: PcBuild) => acquire(gift, build, { featureId: feature.id }).build;
  const other = caster("half", 1, { id: "second" as PcClassId, origin: { name: "Warden", catalogId: 99, choices: [] } });

  test.each([
    ["a full caster below the rank", [caster("full", 2)], ["Shield"]],
    ["a full caster at the rank", [caster("full", 3)], ["Shield", "Lesser Restoration"]],
    ["a half caster below the rank", [caster("half", 4)], ["Shield"]],
    ["a half caster at the rank", [caster("half", 5)], ["Shield", "Lesser Restoration"]],
    ["pact slots below the rank", [caster("pact", 2)], ["Shield"]],
    ["pact slots at the rank", [caster("pact", 3)], ["Shield", "Lesser Restoration"]],
    ["shared multiclass slots that reach the rank no single class does", [caster("full", 2), { ...other, level: 2 }], ["Shield", "Lesser Restoration"]],
    ["no slots at all", [classOf({ level: 5 })], []],
  ])("%s", (_, classes, expected) => expect(offered(held(...classes))).toEqual(expected));

  test.each(["full", "half", "pact"] as const)("lowering a %s caster below the rank removes only that copy, and regaining it offers it once", progression => {
    const [below, at] = progression === "half" ? [4, 5] : [2, 3];
    const independent: PcSpellSource = { id: "own" as PcSpellSourceId, origin: { name: "Typed" }, spells: [
      { id: "typed" as PcSpellId, name: "Lesser Restoration", level: 2, availability: "learned" },
    ] };
    const reached = take({ ...held(caster(progression, at)), spellSources: [independent] });
    const lowered = pcReconcileSpellGrants(reached, { ...reached, classes: [caster(progression, below)], levels: classRecords(caster(progression, below)) });
    expect(names(lowered).sort()).toEqual(["Lesser Restoration", "Shield"]);
    expect(lowered.spellSources.find(source => source.id === "own")).toEqual(independent);
    const refreshed = refreshPcOrigin(lowered, `feature:${feature.id}`, gift)!;
    expect(refreshed.spellSources).toEqual(lowered.spellSources);
    expect(offered(refreshed)).toEqual([]);
    const regained = { ...refreshed, classes: [caster(progression, at)], levels: classRecords(caster(progression, at)) };
    expect(offered(regained)).toEqual(["Lesser Restoration"]);
    const again = take(regained);
    expect(names(again).sort()).toEqual(["Lesser Restoration", "Lesser Restoration", "Shield"]);
    expect(offered(again)).toEqual([]);
  });

  test("lowering shared multiclass slots below the rank removes only that copy, and regaining them offers it once", () => {
    const classes = (second: number) => [caster("full", 2), { ...other, level: second }];
    const at = (build: PcBuild, second: number): PcBuild => ({ ...build, classes: classes(second), levels: classRecords(...classes(second)) });
    const reached = take(held(...classes(2)));
    const lowered = pcReconcileSpellGrants(reached, at(reached, 1));
    expect(names(lowered)).toEqual(["Shield"]);
    expect(offered(lowered)).toEqual([]);
    const regained = at(lowered, 2);
    expect(offered(regained)).toEqual(["Lesser Restoration"]);
    const again = take(regained);
    expect(names(again).sort()).toEqual(["Lesser Restoration", "Shield"]);
    expect(offered(again)).toEqual([]);
  });

  test("a slot grant's line carries no level, since its rank is not a character level", () => {
    const { lines } = resolveAcquirePlan(gift, { build: held(caster("full", 3)), entity, characterLevel: 3, featureId: feature.id });
    expect(lines.filter(line => line.kind === "spell").map(line => line.level)).toEqual([undefined, undefined]);
  });
});

describe("payments on acquired spells", () => {
  const group = { id: "spells-1", label: "Spells", ability: "wis" } as const;
  const grant = { groupId: group.id, levelBasis: "classLevel", withSlot: false } as const;
  const view = (build: PcBuild) => calculatePcSheet(entity, build, initialPcPlayState()).spells;

  test("a noncaster's subclass pays from its own acquired points and loses the spell below the unlock", () => {
    const monk = option(10, "class", "Monk", { metadata: { resources: [
      { key: "focus-points", label: "Focus Points", capacity: { kind: "formula", by: "classLevel", factor: 1 }, recovery: [{ on: "short", kind: "all" }] },
    ] } });
    const terms = { kind: "resource", resourceKey: "focus-points", amount: 1 } as const;
    const shadow = option(61, "subclass", "Shadow", { parent: monk, metadata: {
      spellGroups: [group], spellSuggestions: [{ name: "Darkness", source: "XPHB", level: 3, mode: "innate", spellGrant: { ...grant, terms } }],
    } });
    const entry = classOf({ origin: pcBuildOrigin(monk), subclass: pcBuildOrigin(shadow) });
    const base = acquire(monk, withClass(entry), { classId: ID }).build;
    const linked = acquire(shadow, base, { classId: ID }).build;
    const [pool] = base.pools;
    expect(linked.pools).toEqual([pool]);
    expect(linked.spellSources[0].classId).toBeUndefined();
    expect(view(linked)).toMatchObject([{ eligible: true, ability: "wis", binding: { ...terms, classId: ID }, rights: { poolId: pool.id } }]);
    expect(view(linked)[0].freeUsePoolId).toBeUndefined();
    const changed = { ...linked.classes[0], origin: pcBuildOrigin(option(77, "class", "Fighter")) };
    expect(view(pcReconcileSpellGrants(linked, { ...linked, classes: [changed] }))).toEqual([]);
    const manual = { ...pool, scaling: undefined };
    expect(view({ ...linked, pools: [manual] })[0].rights?.poolId).toBeUndefined();
    const lower = { ...linked.classes[0], level: 2 };
    const undo = pcReconcileSpellGrants(linked, { ...linked, classes: [lower], levels: classRecords(lower) });
    expect(view(undo)).toEqual([]);
    expect(reconcilePcPlayState(undo, { ...initialPcPlayState(), spent: { [pool.id]: 2 } }).spent).toEqual({ [pool.id]: 2 });
    expect(fresh(shadow, undo, { classId: ID }).some(line => line.kind === "spell")).toBe(false);
  });

  test("Wild Heart grants rituals at its own levels and a separate manual copy survives removal", () => {
    const wild = option(63, "subclassFeature", "Animal Speaker", { parent: runeguard, metadata: {
      spellGroups: [group], spellSuggestions: [
        { name: "Beast Sense", level: 3 }, { name: "Commune with Nature", level: 10 },
      ].map(spell => ({ ...spell, source: "XPHB", mode: "innate", spellGrant: { ...grant, terms: { kind: "ritual" } } })),
    } });
    const linked = acquire(wild, withClass()).build;
    expect(linked.features[0].classId).toBe(ID);
    expect(view(linked)).toMatchObject([{ name: "Beast Sense", ability: "wis", eligible: true, rights: { ritual: true, atWill: false, withSlot: false } }]);
    const manual = { id: "mine" as PcSpellId, name: "Beast Sense", level: 2, availability: "preparable" as const };
    linked.spellSources[0].spells.push(manual);
    const removed = withoutFeature(linked, linked.features[0].id);
    expect(removed.spellSources[0].featureId).toBeUndefined();
    expect(removed.spellSources[0].spells).toEqual([manual]);
  });

  test("Consult the Spirits shares one use per owner through sibling withdrawal and removal", () => {
    const terms = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "group", bucketId: "consult-the-spirits" } as const;
    const guardian = option(62, "subclass", "Spiritual Guardian", { metadata: {
      spellGroups: [group], spellSuggestions: ["Augury", "Clairvoyance"].map(name =>
        ({ name, source: "XPHB", level: 10, mode: "innate", spellGrant: { ...grant, terms } })),
    } });
    const first = classOf({ level: 10, subclass: pcBuildOrigin(guardian) });
    const second = { ...first, id: "other" as PcClassId };
    const one = acquire(guardian, withClass(first, { classes: [first, second] }), { classId: ID }).build;
    const both = acquire(guardian, one, { classId: second.id }).build;
    const [pool, other] = both.pools;
    expect(pool.id).not.toBe(other.id);
    expect(view(both).map(spell => spell.rights?.poolId)).toEqual([pool.id, pool.id, other.id, other.id]);
    const held = view(both)[1].id;
    const spent = { ...initialPcPlayState(), spent: { [pool.id]: 1, [other.id]: 1 } };
    const refreshed = refreshPcOrigin(both, `subclass:${ID}`, {
      ...guardian, revision: 2, metadata: { ...guardian.metadata, spellSuggestions: guardian.metadata.spellSuggestions!.slice(1) },
    })!;
    expect(view(refreshed).map(spell => spell.id)).toEqual([held, ...view(both).slice(2).map(spell => spell.id)]);
    expect(view(refreshed)[0]).toMatchObject({ binding: { ...terms, poolId: pool.id, withSlot: false }, rights: { ritual: false } });
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual(spent.spent);
    const removed = pcReconcileSpellGrants(refreshed, { ...refreshed, classes: refreshed.classes.slice(1) });
    expect(removed.pools).toEqual([other]);
    expect(reconcilePcPlayState(removed, spent).spent).toEqual({ [other.id]: 1 });
  });
});
