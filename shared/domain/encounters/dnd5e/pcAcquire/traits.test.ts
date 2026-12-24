import { describe, expect, test } from "vitest";
import type { PcFeatureId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcWithOriginAnswers } from "./origins.js";
import { pcAcquireChoices } from "./choices.js";
import { pcWithLineageReplacement } from "./replacements.js";
import { pcReplacesTyped } from "./traits.js";
import { entity, option, classOf, withClass, acquire, fresh } from "./fixtures.testSupport.js";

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

describe("a line that would replace a value the player typed", () => {
  const species = option(1710, "species", "Strider");
  const lineage = option(1711, "lineage", "Swift");
  const feat = option(1712, "feat", "Fleet");
  /** Each owner with its marks, and the line of one of them over the sheet's own values. */
  const replaces = (
    from: typeof species, marks: { species?: string[]; lineage?: string[]; feat?: string[] }, held: Partial<typeof entity>, apply: Parameters<typeof pcReplacesTyped>[3],
  ) => {
    const feature = (of: typeof species, applied?: string[]) => ({
      id: `feature-${of.id}` as PcFeatureId, name: of.name, category: "other" as const, choices: [], paragraphs: [], source: { ...pcBuildOrigin(of), ...(applied ? { applied } : {}) },
    });
    const build = withClass(classOf(), {
      species: { ...pcBuildOrigin(species), ...(marks.species ? { applied: marks.species } : {}) }, features: [feature(lineage, marks.lineage), feature(feat, marks.feat)],
    });
    return pcReplacesTyped({ build, entity: { ...entity, ...held } }, from === species ? "species" : `feature:feature-${from.id}` as PcOriginRef, from, apply);
  };
  const speed = (mode: string, distance: number) => ({ kind: "speed" as const, mode, distance });
  const sight = (distance: number, mode?: "add") => ({ kind: "sense" as const, sense: "darkvision", distance, ...(mode ? { mode } : {}) });
  const seen = (distance: number, given: { mode?: "add"; prior?: string } = {}) => `trait.${JSON.stringify({ ...sight(distance), ...given })}`;

  test.each([
    ["the lineage's 35 under a slower species", species, { species: ["speed.walk.30"], lineage: ["speed.walk.35"] }, { speeds: { walk: 35 } }, speed("walk", 25), true],
    ["the species' 30 under a lineage's first speed", lineage, { species: ["speed.walk.30"] }, { speeds: { walk: 30 } }, speed("walk", 35), false],
    ["the species' 30 under a feat's 40", feat, { species: ["speed.walk.30"] }, { speeds: { walk: 30 } }, speed("walk", 40), false],
    ["a typed 35 under a feat's 40", feat, { species: ["speed.walk.30"] }, { speeds: { walk: 35 } }, speed("walk", 40), true],
    ["the default 30 under a species' first speed", species, {}, { speeds: { walk: 30 } }, speed("walk", 35), false],
    ["a typed 40 under a species' first speed", species, {}, { speeds: { walk: 40 } }, speed("walk", 35), true],
    ["a walk typed as 0 under a species' first speed", species, {}, { speeds: { walk: 0 } }, speed("walk", 35), true],
    ["the default 30 under a feat's 40", feat, {}, { speeds: { walk: 30 } }, speed("walk", 40), false],
    ["a 30 typed over the species' 25, under a feat's 40", feat, { species: ["speed.walk.25"] }, { speeds: { walk: 30 } }, speed("walk", 40), true],
    ["the species' climb 20 under a feat's 30", feat, { species: ["effect.fixedSpeed=climb:20"] }, { speeds: { walk: 30, climb: 20 } }, speed("climb", 30), false],
    ["a climb the species gave and the player took off, from a feat", feat, { species: ["effect.fixedSpeed=climb:20"] }, { speeds: { walk: 30 } }, speed("climb", 30), false],
    ["the species' darkvision 60 under a feat's 120", feat, { species: [seen(60)] }, { senses: ["darkvision 60 ft."] }, sight(120), false],
    ["a typed darkvision that is better already", feat, {}, { senses: ["Darkvision 150 ft."] }, sight(120), false],
    ["a typed darkvision a feat adds to", feat, {}, { senses: ["Darkvision 60 ft."] }, sight(60, "add"), true],
    ["a typed darkvision 60 the feat already raised to 90", feat, { feat: [seen(30, { mode: "add", prior: "Darkvision 60 ft." })] }, { senses: ["Darkvision 90 ft."] }, sight(60, "add"), false],
    ["a typed darkvision better than the species' 60, under its 120", species, { species: [seen(60, { prior: "Darkvision 90 ft." })] }, { senses: ["Darkvision 90 ft."] }, sight(120), true],
    ["a darkvision the species gave and the player took off", species, { species: [seen(60)] }, { senses: [] }, sight(120), true],
  ])("%s", (_, from, marks, held, apply, expected) => {
    expect(replaces(from, marks, held, apply)).toBe(expected);
  });
});
