import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcWithOriginAnswers } from "./origins.js";
import { pcAcquireChoices } from "./choices.js";
import { resolveAcquirePlan } from "./plan.js";
import { refreshPcOrigin } from "./refresh.js";
import { pcWithoutDisplacedBranches } from "./replacements.js";
import { applyAcquireLines } from "./apply.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "../pcSheet.js";
import { entity, option, ward, strike, runeguard, ID, classOf, withClass, acquire, fresh, gains, runes } from "./fixtures.testSupport.js";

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

  test("a class feature that comes after its class's counter takes it, unless one of its name has it", () => {
    const links = (build: PcBuild) => build.features.map(({ name, poolIds }) => [name, poolIds ?? []]);
    const without = acquire(runeguard, withClass(), { classId: ID }, key => key !== "10:feature:11").build;
    expect([without.pools.map(pool => pool.label), links(without)]).toEqual([["Rune Charges"], [["Stone Ward", []]]]);
    const { id } = without.pools[0];
    const { build } = acquire(runeguard, without, { classId: ID });
    expect([build.pools, links(build)]).toEqual([without.pools, [["Stone Ward", []], ["Rune Charge", [id]]]]);

    const again = option(14, "classFeature", "Rune Charge", { level: 3 });
    const later = { ...runeguard, references: [...runeguard.references, gains(3, again)] };
    expect(links(acquire(later, build, { classId: ID, options: new Map([[again.id, again]]) }).build)).toEqual([["Stone Ward", []], ["Rune Charge", [id]], ["Rune Charge", []]]);
  });

  test("a counter two classes fill together goes to the later feature of the second class too", () => {
    const table = { kind: "table" as const, by: "classLevel" as const, acrossClasses: true as const, table: [1, 1, 1, 2] };
    const shared = (id: number, name: string, feature: PcCatalogOptionDetail) => option(id, "class", name, { references: [gains(1, feature)],
      metadata: { resources: [{ key: "rune-charge", label: "Rune Charge", capacity: table, recovery: [] }] } });
    const other = option(15, "classFeature", "Rune Charge", { level: 1 });
    const [first, second] = [shared(10, "Runeguard", runes), shared(20, "Runepriest", other)];
    const PRIEST = "priest" as PcClassId;
    const both = withClass(classOf(), { classes: [classOf(), classOf({ id: PRIEST, origin: { name: "Runepriest", catalogId: 20, choices: [] } })] });
    const options = new Map([[other.id, other]]);
    const held = acquire(second, acquire(first, both, { classId: ID }).build, { classId: PRIEST, options }, key => !key.includes(":feature:")).build;
    expect([held.pools.length, held.features.length]).toEqual([1, 1]);
    const { build } = acquire(second, held, { classId: PRIEST, options });
    expect(build.features.map(({ classId, poolIds }) => [classId, poolIds])).toEqual([[ID, [held.pools[0].id]], [PRIEST, [held.pools[0].id]]]);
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
  test("Divine Order grants the role picked and never the other", () => {
    const roles = ["Protector", "Thaumaturge"].map((name, i) => option(51 + i, "classFeature", name, { level: 1 }));
    const key = "options-2-entries-1";
    const order = option(50, "classFeature", "Divine Order", {
      level: 1, references: roles.map(target => ({ relation: "feature", option: target })),
      choices: [{ key, label: "Choose features", kind: "catalog", count: 1, options: roles }],
    });
    const start = withClass(classOf({ level: 1 }));
    expect(fresh(order, start).filter(line => line.unticked === "choice")).toMatchObject([{ key: `50:feature:choice.${key}` }]);
    const selections = [{ key, selections: [{ key: "pick-1", label: roles[0].name, catalogId: roles[0].id }] }];
    const { build } = acquire(order, start, { selections, options: new Map(roles.map(role => [role.id, role])) });
    expect(build.features).toMatchObject([
      { name: "Divine Order", choices: selections }, { name: "Protector", from: { ref: `feature:${build.features[0].id}`, choice: key } },
    ]);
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
