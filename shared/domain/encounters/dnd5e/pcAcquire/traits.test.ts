import { describe, expect, test } from "vitest";
import { pcBuildOrigin, pcWithOriginAnswers } from "./origins.js";
import { pcAcquireChoices } from "./choices.js";
import { pcWithLineageReplacement } from "./replacements.js";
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
