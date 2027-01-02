import { describe, expect, test } from "vitest";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type {
  PcArmorId, PcAttackId, PcBuild, PcClass, PcClassId, PcFeature, PcInventoryRow, PcManualPoolId, PcSpellId, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcCastingFixture } from "./pcCastingFixtures.testSupport.js";
import { pcSpellMark, pcSpellPool, pcWithSpellPool } from "./pcSpellGrants.js";
import {
  calculatePcModifier, calculatePcSheet, initialPcBuild, initialPcPlayState, pcAttunementLimit, pcGrantedEffects, pcJackOfAllTrades, projectPcSheet,
  reconcilePcPlayState, validatePcBuild,
} from "./pcSheet.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { validatePcBuildSave } from "./pcSheetValidation.js";
import { PC_ARMOR_FORMULAS, pcChangeMark } from "./pcVitals.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
  abilityScores: { str: 8, dex: 14, con: 12, int: 18, wis: 12, cha: 14 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

function project(build?: PcBuild, base = entity) {
  return projectPcSheet({ entity: base, build, context: {
    campaignId: 3, authority: { kind: "persistent" },
    capabilities: { editBuild: true, commands: [], liveActions: false },
  } });
}

test("a stat-block revision and a stored copy of the defaults are distinct from a first build", () => {
  const fresh = project();
  expect(fresh.hasStoredBuild).toBe(false);
  const input = { entity, context: fresh.context, revisions: { build: 1 } };
  const edited = projectPcSheet({ ...input, build: null });
  expect(edited).toMatchObject({ hasStoredBuild: false, revisions: { build: 1 } });
  expect(projectPcSheet({ ...input, build: edited.build }).hasStoredBuild).toBe(true);
});

function pcClass(name: string, level: number, spellcasting?: PcClass["spellcasting"]): PcClass {
  return { id: name as PcClass["id"], origin: { name }, level, hitDie: 8, spellcasting };
}

test("Undo, removal and replacement of a recovery rule retire offers without erasing unrelated spends", () => {
  const owner = pcClass("Barbarian", 15);
  const poolId = "rage" as PcManualPoolId, allowanceId = "persistent" as PcManualPoolId;
  const build: PcBuild = {
    ...initialPcBuild(entity), classes: [owner],
    pools: [
      { id: poolId, source: owner.origin, label: "Rages", capacity: 0, scaling: { classId: owner.id, kind: "fixed", amount: 5 },
        recovery: [{ on: "initiative", kind: "optional", allowance: "persistence", fromLevel: 15 }] },
      { id: allowanceId, source: owner.origin, label: "Persistent Rage", capacity: 0, resourceKey: "persistence",
        scaling: { classId: owner.id, kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] },
    ],
  };
  const offer = { poolId, allowanceId, restores: 4 };
  const play = { ...initialPcPlayState(), spent: { [poolId]: 4, "slot:1": 1 }, offers: [offer] };
  expect(reconcilePcPlayState(build, play)).toBe(play);
  for (const changed of [
    { ...build, classes: [{ ...owner, level: 14 }] },
    { ...build, pools: [build.pools[0]] }, { ...build, pools: [build.pools[1]] },
    { ...build, pools: [{ ...build.pools[0], recovery: [] }, build.pools[1]] },
    { ...build, pools: [build.pools[0], { ...build.pools[1], resourceKey: "other" }] },
  ]) {
    expect(calculatePcSheet(entity, changed, play).offers).toEqual([]);
    expect(reconcilePcPlayState(changed, play)).toEqual({ ...play, offers: [] });
  }
  for (const offers of [[offer, offer], [{ ...offer, restores: -1 }], [{ ...offer, restores: 0.5 }], [{ ...offer, restores: 0 }],
    [{ ...offer, accept: true }]]) {
    expect(calculatePcSheet(entity, build, { ...play, offers }).offers).toEqual([]);
  }
});

describe("granted spell rights", () => {
  test("a noncaster's active grant bypasses class rank only for the marked row and selected branch", () => {
    const { build } = pcCastingFixture("monk");
    const [source] = build.spellSources;
    const [row] = source.spells;
    const [feature] = build.features;
    const branch = { groupId: "path", alternativeId: "shadow" };
    feature.source.applied = [pcSpellMark(row.id, "darkness", 3, "classLevel", "pick", branch)];
    row.spellId = 27;
    feature.choices = [
      { key: "branch.path", selections: [{ key: "shadow", label: "Shadow" }] },
      { key: "pick", selections: [{ key: "one", label: row.name, spellId: 27 }] },
    ];
    source.spells.push({ id: "manual" as PcSpellId, name: row.name, level: row.level, availability: "preparable" });
    const calculated = () => project(build).calculated;
    expect(calculated().spells).toMatchObject([
      { eligible: true, canPrepare: false, ability: "wis", dc: 11, rights: { withSlot: false, ritual: false, atWill: false, poolId: "points" } },
      { eligible: false, canPrepare: false },
    ]);
    expect(calculated().spellPreparation[0]).toMatchObject({ limit: 0, count: 0 });
    build.classes[0].level = 2;
    expect(calculated().spells[0].eligible).toBe(false);
    build.classes[0].level = 3;
    feature.choices[0].selections[0].key = "other";
    expect(calculated().spells[0].eligible).toBe(false);
    feature.choices[0].selections[0].key = "shadow";
    feature.choices[1].selections[0].spellId = 28;
    expect(calculated().spells[0].eligible).toBe(false);
    delete row.spellId;
    delete feature.choices[1].selections[0].spellId;
    expect(calculated().spells[0].eligible).toBe(false);
  });

  test("no linked debit survives a missing or ambiguous resource provider or an unmarked grant", () => {
    const { build } = pcCastingFixture("shadow");
    const view = () => project(build).calculated.spells[0];
    const [pool] = build.pools;
    build.pools.push({ ...pool, id: "duplicate" as PcManualPoolId });
    expect(view().rights?.poolId).toBeUndefined();
    build.pools.pop();
    pool.source.catalogId = 11;
    expect(view().rights?.poolId).toBeUndefined();
    build.pools = [];
    expect(view().rights?.poolId).toBeUndefined();
    build.features = [];
    expect(view().eligible).toBe(false);
  });

  test("equipment affects both Steps of the Fey capacity and casting, and a missing allowance leaves only slots", () => {
    const { build, entity: base, play } = pcCastingFixture("archfey");
    const { spells, pools } = calculatePcSheet(base, build, play, [{
      name: "Crown", rowId: "crown", quantity: 1, equipped: true,
      rules: { effects: [{ kind: "abilityScore", ability: "cha", mode: "bonus", value: 2 }] },
    }]);
    expect(spells[0]).toMatchObject({ abilityModifier: 4, attack: 6, dc: 14, rights: { poolId: build.pools[0].id } });
    expect(pools.find(pool => pool.id === spells[0].rights?.poolId)?.current).toBe(4);
    build.pools = [];
    expect(project(build).calculated.spells[0].rights).toEqual({ withSlot: true, ritual: false, atWill: false });
  });

  test("the last Guardian sibling keeps the spent bucket while another owner has its own full allowance", () => {
    let { build } = pcCastingFixture("guardian");
    const [source] = build.spellSources;
    const [owner] = build.features;
    const held = build.pools[0].id;
    const row = source.spells[1];
    const terms = row.binding;
    if (terms?.kind !== "limited") throw new Error("Missing Guardian allowance");
    const grant = { spellGrant: { groupId: "spirits", terms, withSlot: false } };
    const next = pcSpellPool(`feature:${owner.id}`, owner.source, row, "changed-line", grant)!;
    expect(next.id).toBe(held);
    const id = "second" as PcSpellId;
    const second = { ...owner, id: "second-owner" as PcFeature["id"], source: { ...owner.source, applied: [pcSpellMark(id, "other")] } };
    const pool = pcSpellPool(`feature:${second.id}`, second.source, row, "other", grant)!;
    build.features.push(second);
    build = pcWithSpellPool(build, pool);
    source.spells = [row, { ...row, id, binding: { ...terms, poolId: pool.id }, freeUsePoolId: pool.id }];
    owner.source.applied = owner.source.applied?.slice(1);
    const play = { ...initialPcPlayState(), spent: { [held]: 1 } };
    const { spells, pools } = calculatePcSheet(entity, build, play);
    expect(spells.map(spell => pools.find(entry => entry.id === spell.rights?.poolId)?.current)).toEqual([0, 1]);
    build.pools = [pool];
    expect(reconcilePcPlayState(build, play).spent).toEqual({});
  });
});

test("two free-cast counters of one name say which spells they pay for, and keep their IDs, spent uses and stored names", () => {
  const source = { name: "Tiefling", catalogId: 4 };
  const pool = (id: string, label = "Tiefling") => ({ id: id as PcManualPoolId, source, label, capacity: 1, recovery: [{ on: "long" as const, kind: "all" as const }] });
  const spell = (name: string, poolId: string) => ({ id: name as PcSpellId, name, level: 1, availability: "alwaysPrepared" as const, freeUsePoolId: poolId as PcManualPoolId });
  const build: PcBuild = {
    ...initialPcBuild(entity),
    pools: [pool("spell-use-group-a"), pool("spell-use-group-b"), pool("spell-use-group-c", "Fey Touched"), pool("typed")],
    spellSources: [{ id: "legacy" as PcSpellSourceId, origin: source, ability: "cha", spells: [
      spell("Burning Hands", "spell-use-group-a"), spell("Darkness", "spell-use-group-b"), spell("Misty Step", "spell-use-group-c"), spell("Bless", "spell-use-group-c"),
    ] }],
  };
  const labels = (of: PcBuild) => calculatePcSheet(entity, of, { ...initialPcPlayState(), spent: { ["spell-use-group-b" as PcManualPoolId]: 1 } }).pools.map(({ id, label, current }) => [id, label, current]);
  expect(labels(build)).toEqual([
    ["spell-use-group-a", "Tiefling: Burning Hands", 1], ["spell-use-group-b", "Tiefling: Darkness", 0], ["spell-use-group-c", "Fey Touched", 1], ["typed", "Tiefling", 1],
  ]);
  expect(labels({ ...build, pools: build.pools.slice(1) })[0]).toEqual(["spell-use-group-b", "Tiefling", 0]);
});

test("a subclass's free-cast counter names its spell, and one named by its spell stays as it is", () => {
  const origin = { name: "The Depths", catalogId: 7 };
  const pool = (id: string, label: string) => ({ id: id as PcManualPoolId, source: origin, label, capacity: 1, recovery: [] });
  const spell = (name: string, poolId: string) => ({ id: name as PcSpellId, name, level: 4, availability: "alwaysPrepared" as const, freeUsePoolId: poolId as PcManualPoolId });
  const build: PcBuild = {
    ...initialPcBuild(entity),
    classes: [{ id: "warlock" as PcClassId, origin: { name: "Warlock" }, subclass: { ...origin, choices: [] }, level: 10, hitDie: 8 }],
    pools: [pool("spell-use-group-a", "The Depths"), pool("spell-use-group-b", "Fog Cloud")],
    spellSources: [{ id: "depths" as PcSpellSourceId, origin, ability: "cha", spells: [spell("Black Tentacles", "spell-use-group-a"), spell("Fog Cloud", "spell-use-group-b")] }],
  };
  const labels = calculatePcSheet(entity, build, initialPcPlayState()).pools.map(row => row.label);
  expect(labels).toEqual(expect.arrayContaining(["The Depths: Black Tentacles", "Fog Cloud"]));
});

describe("PC sheet projection", () => {
  test("a legacy noncaster opens with all checks and preserves authored stats, text and frequency groups", () => {
    const legacy: DnD5eEntityDetails = {
      ...entity, ac: 0, passivePerception: 0, skills: { arcana: "+0", "Sleight of Hand": " +7 ", Piloting: "-1" },
      saves: { wis: "advantage against fear", luck: "+3" },
      traits: [{ name: "Rune", description: "Paragraph one.\n\nParagraph two." }],
      spellcasting: [{ name: "Innate", descriptions: ["Custom text"], frequencyGroups: [{
        frequency: "daily", count: 2, each: true, spells: [{ name: "Light", note: "self only" }],
      }] }],
    };
    const sheet = project(undefined, legacy);
    expect(sheet.vitals.currentHp).toBe(20);
    expect(sheet.revisions).toEqual({ build: 0, play: 0, inventory: 0 });
    expect(sheet.calculated.spells).toEqual([]);
    expect(sheet.calculated.pools).toEqual([]);
    expect(Object.keys(sheet.calculated.skills)).toHaveLength(18);
    expect(Object.keys(sheet.calculated.saves)).toHaveLength(6);
    expect(sheet.calculated.skills.arcana).toMatchObject({ total: 0, overrideText: "+0", derived: 4 });
    expect(sheet.calculated.skills["sleight of hand"].total).toBe(7);
    expect(sheet.calculated.saves.wis.total).toBe("advantage against fear");
    expect(sheet.calculated.customSkills).toEqual({ Piloting: "-1" });
    expect(sheet.calculated.customSaves).toEqual({ luck: "+3" });
    expect(sheet.calculated.ac).toMatchObject({ total: 0, manual: 0, unarmored: 12 });
    expect(sheet.calculated.passivePerception.total).toBe(0);
    expect(sheet.legacyFeatures[0].paragraphs).toEqual(["Paragraph one.\n\nParagraph two."]);
    expect(sheet.entity.spellcasting).toEqual(legacy.spellcasting);

    const derived = { ...sheet.build, skills: { arcana: { totalOverride: null } } };
    expect(project(derived, legacy).calculated.skills.arcana.total).toBe(4);
  });

  test.each([
    ["Ranger", 3, "half", 3, [4, 2]],
    ["Fighter", 5, "third", 2, [3]],
  ] as const)("uses the 2024 multiclass rule for %s %d plus Wizard 1", (name, level, progression, effective, slots) => {
    const multiclass = pcClass(name, level, progression);
    const wizard = { ...pcClass("Wizard", 1), rulesClass: "wizard" as const };
    const sheet = project({
      ...initialPcBuild(entity), classes: [multiclass, wizard],
      spellSources: [{
        id: "book" as PcSpellSourceId, origin: wizard.origin, classId: wizard.id,
        spells: [{ id: "misty-step" as PcSpellId, name: "Misty Step", level: 2, availability: "preparable" }],
      }],
    });
    expect(sheet.calculated.effectiveCasterLevel).toBe(effective);
    expect(sheet.calculated.pools.filter(pool => pool.kind === "slot").map(pool => pool.capacity)).toEqual(slots);
    expect(sheet.calculated.spells[0]).toMatchObject({ eligible: false, canPrepare: false });
    expect(sheet.calculated.spellPreparation[0]).toMatchObject({ maxLevel: 1, limit: 4 });
  });

  test("uses the single Spellcasting class table alongside Pact Magic", () => {
    const sheet = project({
      ...initialPcBuild(entity), classes: [pcClass("Fighter", 5, "third"), pcClass("Warlock", 3, "pact")],
    });
    expect(sheet.calculated.pools).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "slot", slotLevel: 1, capacity: 3 }),
      expect.objectContaining({ kind: "pact", slotLevel: 2, capacity: 2 }),
    ]));
    expect(sheet.calculated.pools.filter(pool => pool.kind === "slot")).toHaveLength(1);
  });

  test("Expertise uses total character level once and retains the qualified bonus separately", () => {
    const condition = { source: "Sage", condition: "When researching elemental magic", amount: 2 };
    const calculated = project({
      ...initialPcBuild(entity),
      classes: [pcClass("Wizard", 4, "full"), pcClass("Warlock", 2, "pact")],
      jackOfAllTrades: true,
      skills: { arcana: { rank: "expertise", conditional: [condition] } },
    }).calculated;
    expect(calculated.skills.arcana).toMatchObject({ total: 10, proficiency: 6, conditional: [condition] });
    expect(calculated.skills.acrobatics).toMatchObject({ total: 3, rank: "half" });
    expect(calculated.saves.dex.total).toBe(2);
    const arcanaUsingWisdom = calculatePcModifier("wis", 12, calculated.proficiency, { rank: "expertise" });
    expect(arcanaUsingWisdom.total).toBe(7);
  });

  test("keeps repeated feature identities and spent uses through edits, reduced capacities and removal", () => {
    const poolId = "ward-use" as PcManualPoolId;
    const feature = (id: string): PcFeature => ({
      id: id as PcFeature["id"], name: "Cinder Ward", source: { name: "Pyromancy", catalogId: 8 },
      category: "feat", choices: [{ key: "element", selections: [{ key: id, label: id }] }],
      paragraphs: ["First paragraph.", "Second paragraph."], poolIds: [poolId],
    });
    const base = project({
      ...initialPcBuild(entity), features: [feature("fire"), feature("lightning")],
      pools: [{ id: poolId, label: "Ward", capacity: 3, source: { name: "Pyromancy" }, recovery: [{ on: "long", kind: "all" }] }],
    });
    const play = { ...initialPcPlayState(), spent: { [poolId]: 2 } };
    const edited = {
      ...base.build, features: [base.build.features[1], { ...base.build.features[0], name: "Ash Ward" }],
      pools: [{ ...base.build.pools[0], capacity: 1 }],
    };
    const removed = { ...edited, pools: [] };
    expect(edited.features.map(entry => entry.choices[0].selections[0].key)).toEqual(["lightning", "fire"]);
    expect(validatePcBuild(edited)).toEqual([]);
    expect(validatePcBuild(removed)).toContainEqual(expect.objectContaining({ field: "features.poolIds" }));
    const afterRemoval = reconcilePcPlayState({ ...removed, features: [] }, play);
    const projected = projectPcSheet({ entity, build: edited, play: afterRemoval, context: base.context });
    expect(projected.calculated.pools[0]).toMatchObject({ id: poolId, current: 0, spent: 2 });
    const restored = projectPcSheet({ entity, build: base.build, play: projected.play, context: base.context });
    expect(restored.calculated.pools[0].current).toBe(1);
  });

  test("a weighted allocation needs one distinct selection per weight of its distribution, in order", () => {
    const build = (choice: PcFeature["choices"][number]): PcBuild => ({
      ...initialPcBuild(entity),
      features: [{ id: "acolyte" as PcFeature["id"], name: "Acolyte", source: { name: "Acolyte", catalogId: 4 }, category: "background", choices: [choice], paragraphs: [] }],
    });
    const pick = (key: string, weight?: number) => ({ key, label: key, ...(weight !== undefined ? { weight } : {}) });
    expect(validatePcBuild(build({ key: "scores", distribution: [2, 1], selections: [pick("int", 2), pick("wis", 1)] }))).toEqual([]);
    expect(validatePcBuild(build({ key: "scores", selections: [pick("int"), pick("wis")] }))).toEqual([]);
    for (const choice of [
      { key: "scores", selections: [pick("int", 2), pick("wis", 1)] },
      { key: "scores", distribution: [2, 1], selections: [pick("int", 2)] },
      { key: "scores", distribution: [2, 1], selections: [pick("int", 1), pick("wis", 2)] },
      { key: "scores", distribution: [2, 1], selections: [pick("int", 2), pick("int", 1)] },
    ]) {
      expect(validatePcBuild(build(choice))).toEqual([expect.objectContaining({ field: "features.choices.distribution" })]);
    }
  });

  test("a structured feature cannot reuse a legacy feature ID or a pool use a prototype key", () => {
    const legacy = project(undefined, { ...entity, traits: [{ name: "Rune", description: "A legacy feature" }] });
    const feature = legacy.legacyFeatures[0];
    const build: PcBuild = {
      ...legacy.build, features: [feature], pools: [
        { id: "constructor" as PcManualPoolId, label: "Ward", capacity: 1, source: feature.source, recovery: [] },
      ],
    };
    expect(validatePcBuild(build)).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "features" }), expect.objectContaining({ field: "pools" }),
    ]));
  });

  test("a class-level reduction drops ineligible preparations and keeps eligible spells", () => {
    const wizard = { ...pcClass("Wizard", 1), rulesClass: "wizard" as const };
    const shield = "shield" as PcSpellId;
    const mistyStep = "misty-step" as PcSpellId;
    const build: PcBuild = {
      ...initialPcBuild(entity), classes: [wizard],
      spellSources: [{ id: "book" as PcSpellSourceId, origin: wizard.origin, classId: wizard.id, spells: [
        { id: shield, name: "Shield", level: 1, availability: "preparable" },
        { id: mistyStep, name: "Misty Step", level: 2, availability: "preparable" },
      ] }],
    };
    const play = { ...initialPcPlayState(), preparedSpellIds: [shield, mistyStep] };
    expect(reconcilePcPlayState(build, play).preparedSpellIds).toEqual([shield]);
  });

  test("derives scaled attack dice and chosen armor while exposing the alternatives", () => {
    const armorId = "leather" as PcArmorId;
    const sheet = project({
      ...initialPcBuild(entity), classes: [pcClass("Wizard", 4, "full"), pcClass("Fighter", 1)],
      armor: { selectedId: armorId, manual: null, options: [{
        id: armorId, label: "Shield and leather", base: 11, ability: "dex", shieldBonus: 2,
      }] },
      attacks: [{
        id: "frost" as PcAttackId, name: "Ray of Frost", timing: "action",
        roll: { kind: "attack", ability: "int", proficient: true },
        damage: [{ type: "cold", dice: { count: 1, sides: 8, cantripScaling: "dice" } }],
      }],
    });
    expect(sheet.calculated.ac).toMatchObject({ total: 15, unarmored: 12, selectedId: armorId });
    expect(sheet.calculated.attacks[0]).toMatchObject({ rollValue: 7, damageValues: [{ expression: "2d8", type: "cold" }] });
  });
});

describe("catalog vitals on the calculated sheet", () => {
  const character = { ...entity, abilityScores: { ...entity.abilityScores, con: 16, wis: 18, cha: 10 } };
  const { barbarian, monk, draconic2024, tortle, tortleTtp } = PC_ARMOR_FORMULAS;
  const shield: PcInventoryRow = {
    rowId: "shield", name: "Shield", quantity: 1, equipped: true,
    rules: { category: "shield", effects: [{ kind: "add", to: "ac", amount: 2 }] },
  };
  const armor = (weight: string): PcInventoryRow => ({
    rowId: weight, name: weight, quantity: 1, equipped: true,
    rules: { category: `${weight} armor`, effects: [{ kind: "base", to: "ac", base: 18, abilities: [] }] },
  });
  const build: PcBuild = {
    ...initialPcBuild(character), armor: { options: [], manual: null },
    classes: [{ ...pcClass("Barbarian", 4), origin: { name: "Barbarian", applied: ["effect.armor=formula:barbarian"] } },
      { ...pcClass("Monk", 1), origin: { name: "Monk", applied: ["effect.armor=formula:monk"] } }],
  };
  const select = (selectedId: PcArmorId, source = build): PcBuild => ({ ...source, armor: { ...source.armor, selectedId } });
  const calculate = (source: PcBuild, ...items: PcInventoryRow[]) => calculatePcSheet(character, source, initialPcPlayState(), items);

  test("a bonus can be owed in either direction without changing the stored maximum or current HP", () => {
    const dwarf = { ...build, species: { name: "Dwarf", applied: ["effect.hp=level:1"] }, hpCredit: 3 };
    const sheet = project(dwarf);
    expect(sheet.calculated.hp).toEqual({ bonus: 5, owed: 2 });
    expect(sheet.vitals).toMatchObject({ fullHp: 20, currentHp: 20 });
    expect(project({ ...dwarf, species: undefined }).calculated.hp).toEqual({ bonus: 0, owed: -3 });
  });

  test("a shield raises Barbarian but suspends Monk until removed, without switching to Barbarian", () => {
    expect(calculate(select(barbarian.id)).ac.total).toBe(15);
    expect(calculate(select(barbarian.id), shield).ac.total).toBe(17);
    const selected = select(monk.id);
    expect(calculate(selected).ac.total).toBe(16);
    expect(calculate(selected, shield).ac).toMatchObject({
      total: 14, selectedId: monk.id, formulas: [
        { id: barbarian.id, total: 17, eligible: true },
        { id: monk.id, total: 14, eligible: false, reason: expect.stringMatching(/shield/i) },
      ],
    });
    expect(calculate(selected, { ...shield, equipped: false }).ac.total).toBe(16);
  });

  test("only the chosen base applies, and losing its owner leaves the other base unselected", () => {
    const dragon = { ...pcClass("Sorcerer", 1), subclass: { name: "Draconic", applied: ["effect.armor=formula:draconic-2024"] } };
    const both = { ...build, classes: [build.classes[0], dragon] };
    expect(calculate(select(draconic2024.id, both)).ac).toMatchObject({ total: 12, formulas: [{ total: 15 }, { total: 12 }] });
    expect(calculate(select(barbarian.id, both)).ac.total).toBe(15);
    const removed = { ...select(barbarian.id, both), classes: [dragon] };
    expect(calculate(removed).ac).toMatchObject({ total: 12, selectedId: undefined, formulas: [{ id: draconic2024.id }] });
    expect(calculate(removed, armor("heavy")).ac.total).toBe(18);
    expect(removed.armor.selectedId).toBe(barbarian.id);
  });

  test("worn armor replaces the unarmored fallback even when Dexterity would give a higher total", () => {
    const agile = { ...character, abilityScores: { ...character.abilityScores, dex: 30 } };
    for (const source of [build, select(monk.id)]) {
      const { ac } = calculatePcSheet(agile, source, initialPcPlayState(), [armor("heavy")]);
      expect(ac).toMatchObject({ total: 18, unarmored: 20, formulas: [{ total: 18 }, { total: 18 }] });
    }
  });

  test("both Tortle shells ignore the base and magic of worn armor and add a shield", () => {
    const shell = (id: PcArmorId) => select(id, {
      ...build, classes: [], species: { name: "Tortle", applied: [`effect.armor=${id}`] },
    });
    expect(calculate(shell(tortle.id), shield).ac.total).toBe(19);
    for (const weight of ["light", "medium", "heavy"]) {
      expect(calculate(shell(tortle.id), armor(weight), shield).ac).toMatchObject({ total: 19, formulas: [{ eligible: true }] });
    }
    const plate = armor("heavy");
    plate.rules?.effects?.push({ kind: "add", to: "ac", amount: 1 });
    const original = calculate(shell(tortleTtp.id), plate, shield);
    expect(original.ac).toMatchObject({ total: 19, formulas: [{ eligible: true, total: 19 }] });
    expect(original.itemModifiers.map(item => item.overruled)).toEqual([true, true, undefined]);
  });

  // PHB p168, XPHB p205: "you can add 3, rather than 2, to your AC if you have a Dexterity of 16 or higher".
  test("Medium Armor Master adds up to 3 Dexterity in medium armor only", () => {
    const breastplate: PcInventoryRow = { rowId: "b", name: "Breastplate", quantity: 1, equipped: true,
      rules: { category: "medium armor", effects: [{ kind: "base", to: "ac", base: 14, abilities: ["dex"], dexCap: 2 }] } };
    const leather: PcInventoryRow = { ...breastplate, rules: { category: "light armor", effects: [{ kind: "base", to: "ac", base: 11, abilities: ["dex"] }] } };
    const master = { ...build, features: [{ id: "mam" as PcFeature["id"], category: "feat" as const, name: "Medium Armor Master", choices: [], paragraphs: [],
      source: { name: "Medium Armor Master", applied: ["effect.mediumArmorDexterity=3"] } }] };
    const ac = (of: PcBuild, dex: number, ...items: PcInventoryRow[]) =>
      calculatePcSheet({ ...character, abilityScores: { ...character.abilityScores, dex } }, of, initialPcPlayState(), items).ac.total;
    expect([14, 15, 16, 18].map(dex => ac(master, dex, breastplate))).toEqual([16, 16, 17, 17]);
    expect([14, 15, 16, 18].map(dex => ac({ ...build, features: [] }, dex, breastplate))).toEqual([16, 16, 16, 16]);
    expect([ac(master, 18, leather), ac(master, 18, armor("heavy")), ac(master, 18)]).toEqual([15, 18, 14]);
  });

  // SRD 5.2.1 p92: a Shield gives its Armor Class only to a character trained with it. The 2014 rules have no such condition.
  describe("a shield without training", () => {
    const from = (source: string): PcInventoryRow => ({ ...shield, item: { name: "Shield", source } });
    const wearer = (book: string | undefined, training: string[], patch: Partial<PcBuild> = {}): PcBuild => ({
      ...build, features: [], classes: [{ ...pcClass("Rogue", 1), origin: { name: "Rogue", ...(book ? { book } : {}) } }],
      training: { ...build.training, armor: training }, ...patch,
    });

    test.each([
      ["a 2024 class", "XPHB", ["Light"], "PHB", 12], ["a 2024 class with training", "XPHB", ["Light", "Shields"], "XPHB", 14],
      ["a 2014 class", "PHB", ["Light"], "XPHB", 14], ["a homebrew class and a 2024 shield", "Homebrew", ["Light"], "XPHB", 12],
      ["a class without a book and a 2014 shield", undefined, ["Light"], "PHB", 14], ["a class without a book and a 2024 shield", undefined, ["Light"], "XPHB", 12],
      ["no training recorded", "XPHB", [], "XPHB", 14], ["typed training with all armor", "XPHB", ["All armor"], "XPHB", 14],
    ])("%s", (_, book, training, source, total) => {
      expect(calculate(wearer(book, training), from(source)).ac.total).toBe(total);
    });

    test("it is marked as unused, still stops the Monk's formula, and a manual Armor Class wins", () => {
      const untrained = wearer("XPHB", ["Light"], { species: { name: "Trained", applied: ["effect.armor=formula:monk", "effect.armor=formula:barbarian"] }, armor: { options: [], manual: null, selectedId: monk.id } });
      const held = calculate(untrained, from("XPHB"));
      expect(held.ac.formulas.find(entry => entry.id === monk.id)).toMatchObject({ eligible: false, total: 12 });
      expect(held.ac.total).toBe(12);
      expect(held.itemModifiers).toMatchObject([{ rowId: shield.rowId, overruled: true }]);
      expect(calculate({ ...untrained, armor: { ...untrained.armor, manual: 19 } }, from("XPHB")).ac.total).toBe(19);
      expect(calculate(select(barbarian.id, untrained), from("XPHB")).ac.total).toBe(15);
    });
  });

  test("Defense needs body armor and Soul of the Forge needs heavy armor, while unconditional AC follows the base", () => {
    const bonuses = select(barbarian.id, {
      ...build, species: { name: "Warforged", applied: ['effect.change={"kind":"add","to":"ac","amount":1}'] },
      features: (["armor", "heavyArmor"] as const).map(when => ({
        id: when as PcFeature["id"], category: "class", name: when, choices: [], paragraphs: [],
        source: { name: when, applied: [pcChangeMark({ kind: "add", to: "ac", amount: 1, needs: when })] },
      })),
    });
    expect(calculate(bonuses).ac.total).toBe(16);
    expect(calculate(bonuses, shield).ac.total).toBe(18);
    expect(calculate(bonuses, armor("medium")).ac.total).toBe(20);
    expect(calculate(bonuses, armor("heavy")).ac.total).toBe(21);
    const manual = { ...bonuses, armor: { ...bonuses.armor, manual: 18 } };
    const pinned = calculate(manual, armor("heavy"), shield);
    expect(pinned.ac).toMatchObject({ manual: 18, total: 18, selectedId: barbarian.id, formulas: [{ total: 23 }, { total: 23 }] });
    expect(pinned.itemModifiers.every(item => item.overruled)).toBe(true);
    expect(calculate({ ...manual, armor: { ...manual.armor, manual: null } }).ac.total).toBe(16);
  });

  test("class offers never replace an existing typed AC or an opt-out during calculation", () => {
    expect(calculate({ ...build, armor: { options: [], manual: 13 } }).ac).toMatchObject({ manual: 13, total: 13 });
    expect(calculate(build).ac).toMatchObject({ total: 12, selectedId: undefined, formulas: [{ classGranted: true }, { classGranted: true }] });
  });

  test("Verdan follows level in both directions until overridden, and replacement keeps the last written size", () => {
    const verdan = { name: "Verdan", applied: ["effect.size=small@1,medium@5"] };
    const size = (level: number, sizeOverride?: PcBuild["sizeOverride"]) =>
      calculate({ ...build, classes: [pcClass("Fighter", level)], species: verdan, sizeOverride }).size;
    expect([4, 5, 4].map(level => size(level))).toEqual(["small", "medium", "small"]);
    expect([5, 4, 5].map(level => size(level, "large"))).toEqual(["large", "large", "large"]);
    expect(size(5, null)).toBe("medium");
    expect(size(4, "medium")).toBe("medium");
    expect(size(4, null)).toBe("small");
    expect(calculate({ ...build, species: { name: "Human" }, sizeOverride: "large" }).size).toBe("medium");
    expect(project(build, { ...entity, size: "tiny" }).calculated.size).toBe("tiny");
  });
});

describe("a background's custom parts (O6, O7)", () => {
  const withCustom = (custom: NonNullable<PcBuild["background"]>["custom"], features: PcFeature[] = []): PcBuild =>
    ({ ...initialPcBuild(entity), background: { name: "Lamplighter", custom }, features });
  const fields = (build: PcBuild) => validatePcBuild(build).map(issue => issue.field);

  test("increases are +2 and +1, or +1 three times, each on a different ability; none placed yet is blank, not wrong", () => {
    expect(fields(withCustom({ abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] }))).toEqual([]);
    expect(fields(withCustom({ abilities: [{ ability: "str", amount: 1 }, { ability: "dex", amount: 1 }, { ability: "con", amount: 1 }] }))).toEqual([]);
    expect(fields(withCustom({ abilities: [] }))).toEqual([]);
    for (const abilities of [
      [{ ability: "str" as const, amount: 2 as const }],
      [{ ability: "str" as const, amount: 2 as const }, { ability: "dex" as const, amount: 2 as const }],
      [{ ability: "str" as const, amount: 2 as const }, { ability: "str" as const, amount: 1 as const }],
    ]) expect(fields(withCustom({ abilities }))).toEqual(["background.custom.abilities"]);
  });

  test("a repeated skill or tool, a feat the build does not hold, or custom parts on a species are refused", () => {
    expect(fields(withCustom({ skills: ["history", "history"] }))).toEqual(["background.custom.skills"]);
    expect(fields(withCustom({ tools: ["Lute", " lute"] }))).toEqual(["background.custom.tools"]);
    expect(fields(withCustom({ feat: "feature-gone" as PcFeature["id"] }))).toEqual(["background.custom.feat"]);
    const alert: PcFeature = { id: "feature-alert" as PcFeature["id"], name: "Alert", source: { name: "Alert" }, category: "feat", choices: [], paragraphs: [] };
    expect(fields(withCustom({ feat: alert.id }, [alert]))).toEqual([]);
    // Deleting the custom feat elsewhere (the Features tab) is refused with where to change it (p4e-R4).
    expect(validatePcBuild(withCustom({ feat: alert.id }))).toEqual([expect.objectContaining({ message: "Change this feat at Origin: Background › Customize." })]);
    expect(fields({ ...initialPcBuild(entity), species: { name: "Gnomeling", custom: { skills: ["history"] } } })).toEqual(["custom"]);
  });
});

describe("the attunement limit (15, case J)", () => {
  const feature = (id: string, applied: string[]): PcFeature => ({ id: id as PcFeature["id"], name: id, source: { name: id, catalogId: 1, applied }, category: "class", choices: [], paragraphs: [] });
  const build = (features: PcFeature[], patch: Partial<PcBuild> = {}): PcBuild => ({ ...initialPcBuild(entity), features, ...patch });

  test("the greatest held limit, never a sum, and at least three", () => {
    expect(pcAttunementLimit(build([]))).toBe(3);
    expect(pcAttunementLimit(build([feature("adept", ["attunement.4"]), feature("ring", ["attunement.4"])]))).toBe(4);
    expect(pcAttunementLimit(build([feature("adept", ["attunement.4"]), feature("savant", ["attunement.5"])]))).toBe(5);
    expect(pcAttunementLimit(build([], { species: { name: "Kin", catalogId: 2, choices: [], applied: ["attunement.2"] } }))).toBe(3);
  });

  test("a manual limit wins and a malformed mark grants nothing", () => {
    expect(pcAttunementLimit(build([feature("master", ["attunement.6"])], { attunementLimit: 4 }))).toBe(4);
    expect(pcAttunementLimit(build([feature("odd", ["attunement.x", "attunement.4.5", "attunement.999"])]))).toBe(3);
  });
});

describe("initiative, Jack of All Trades and movement from accepted owners (08)", () => {
  const owner = (id: string, applied: string[], patch: Partial<PcFeature> = {}): PcFeature =>
    ({ id: id as PcFeature["id"], name: id, source: { name: id, applied }, category: "feat", choices: [], paragraphs: [], ...patch });
  const build = (features: PcFeature[], patch: Partial<PcBuild> = {}): PcBuild => ({ ...initialPcBuild(entity), features, ...patch });
  // Aster: DEX 14 (+2), proficiency +2 at level 1 (+3 at 5).
  const calculate = (of: PcBuild, items: PcInventoryRow[] = [], base = entity) => calculatePcSheet(base, of, initialPcPlayState(), items);
  const alert = owner("alert", ['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}']);
  const harengon = { name: "Harengon", catalogId: 2, choices: [], applied: ["speed.walk.30", 'effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}'] };

  test("XPHB Alert and Harengon each give initiative proficiency, counted once, and the player's own values stay beside it", () => {
    expect(calculate(build([])).initiative).toMatchObject({ rank: "none", proficiency: 0, total: 2 });
    expect(calculate(build([alert])).initiative).toMatchObject({ rank: "proficient", proficiency: 2, total: 4 });
    const both = build([alert], { species: harengon });
    expect(calculate(both).initiative).toMatchObject({ rank: "proficient", proficiency: 2, total: 4 });
    // The player's adjustment and override stay theirs; a weaker rank of their own never lowers the granted one.
    expect(calculate({ ...both, initiative: { adjustment: 1, rank: "half" } }).initiative).toMatchObject({ rank: "proficient", adjustment: 1, total: 5 });
    expect(calculate({ ...both, initiative: { totalOverride: 9 } }).initiative).toMatchObject({ derived: 4, total: 9, override: 9 });
    // Last removal: without its owners the proficiency goes.
    expect(calculate(build([], { species: { ...harengon, applied: ["speed.walk.30"] } })).initiative.total).toBe(2);
  });

  test("the 2014 Alert adds +5 once beside the player's adjustment", () => {
    const phb = owner("alert-phb", ['effect.change={"kind":"add","to":"initiative","amount":5,"rule":"alert"}']);
    const initiative = calculate(build([phb, owner("copy", ['effect.change={"kind":"add","to":"initiative","amount":5,"rule":"alert"}'])], { initiative: { adjustment: 1 } })).initiative;
    expect(initiative).toMatchObject({ rank: "none", card: { counts: [{ amount: 5 }] }, adjustment: 1, derived: 8, total: 8 });
    expect(calculate(build([phb, alert])).initiative).toMatchObject({ rank: "proficient", card: { counts: [{ amount: 5 }] }, total: 9 });
  });

  const aura = (id: string, catalogId: number) => owner(id, ['effect.change={"kind":"add","to":"save","amount":{"atLeast":1,"of":"cha"},"rule":"aura"}'], { source: { name: id, catalogId, applied: ['effect.change={"kind":"add","to":"save","amount":{"atLeast":1,"of":"cha"},"rule":"aura"}'] } });

  const charming = { ...entity, abilityScores: { ...entity.abilityScores, cha: 16 } };

  test("one printed bonus counts once across two printings, different ones add up, and the player's own values stay theirs", () => {
    const two = calculate(build([aura("2014", 3), aura("2024", 4)]), [], charming).saves.wis;
    expect(two).toMatchObject({ card: { counts: [{ source: "2014", amount: 3 }] } });
    const other = calculate(build([aura("2024", 4), owner("Might", ['effect.change={"kind":"add","to":"save","amount":2,"only":{"abilities":["wis"]},"rule":"might"}'])]), [], charming).saves;
    expect(other.wis.card.total - other.wis.card.own).toBe(5);
    expect(other.str.card.total - other.str.card.own).toBe(3);
    const typed = build([aura("2024", 4)], { saves: { wis: { adjustment: 1 }, str: { totalOverride: 9 } } });
    const { saves } = calculate(typed, [], charming);
    expect(saves.wis).toMatchObject({ adjustment: 1, card: { counts: [{ amount: 3 }] }, total: two.derived + 1 });
    expect(saves.str).toMatchObject({ card: { counts: [] }, total: 9 });
    expect(calculate(build([])).saves.wis.card.counts).toEqual([]);
  });

  test("the larger half counts alongside the Sentinel aura", () => {
    const level = (of: number) => [{ ...pcClass("Fighter", of), id: "fighter" as never }];
    const jack = owner("jack", ["effect.jack=skillsAndInitiative"]);
    const athlete = owner("athlete", ['effect.change={"kind":"add","to":"check","amount":{"of":"proficiency"},"only":{"abilities":["dex"]},"rank":"halfUp","rule":"athlete"}']);
    // Level 7: proficiency +3, so Jack gives 1 and the athlete 2.
    const both = calculate(build([jack, athlete], { classes: level(7) }));
    expect([both.skills.stealth.proficiency, both.initiative.proficiency, both.skills.arcana.proficiency]).toEqual([2, 2, 1]);
    const skilled = calculate(build([athlete], { classes: level(7), skills: { stealth: { rank: "proficient" } } }));
    expect(skilled.skills.stealth).toMatchObject({ rank: "proficient", proficiency: 3 });
    const watched = calculate(build([jack, athlete, owner("sentinel", ['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"reach":10,"rule":"aura-of-the-sentinel"}'])], { classes: level(7) }));
    expect(watched.initiative).toMatchObject({ rank: "half", proficiency: 2, card: { counts: [{ amount: 3 }] } });
  });

  test("Sentinel stacks with proficiency while rank grants compete", () => {
    const classes = [{ ...pcClass("Paladin", 7), id: "paladin" as never }];
    const sentinel = owner("sentinel", ['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"reach":10,"rule":"aura-of-the-sentinel"}']);
    const initiative = (features: Parameters<typeof build>[0], more: Parameters<typeof build>[1] = {}) => {
      const { total, abilityModifier } = calculate(build(features, { classes, ...more })).initiative;
      return Number(total) - abilityModifier;
    };
    expect(initiative([sentinel])).toBe(3);
    expect(initiative([sentinel, owner("alert", ['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}'])])).toBe(6);
    expect(initiative([sentinel, owner("other", ['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full","rule":"other"}'])])).toBe(6);
    expect(initiative([sentinel], { initiative: { rank: "proficient" } })).toBe(6);
    expect(initiative([sentinel, owner("alert", ['effect.change={"kind":"add","to":"initiative","amount":5,"rule":"alert"}'])])).toBe(8);
    expect(initiative([sentinel, owner("quick", ['effect.change={"kind":"add","to":"initiative","amount":2,"rule":"quick"}'])])).toBe(5);
    const skill = owner("study", ['effect.change={"kind":"add","to":"check","amount":{"of":"proficiency"},"only":{"skills":["stealth"]},"rank":"full","rule":"study"}']);
    const stealth = (rank: "none" | "expertise") => calculate(build([skill], { classes, skills: { stealth: { rank } } })).skills.stealth;
    expect([stealth("none").proficiency, stealth("expertise").card.counts, stealth("expertise").proficiency]).toEqual([3, [], 6]);
  });

  test("Jack of All Trades: XPHB on untrained skills only, 2014 also on initiative, trained skills keep their rank", () => {
    const skills = { arcana: { rank: "proficient" as const } };
    const xphb = calculate(build([owner("jack", ["effect.jack=skills"], { category: "class" })], { skills }));
    expect([xphb.skills.history.rank, xphb.skills.history.total, xphb.skills.arcana.rank, xphb.skills.arcana.total]).toEqual(["half", 5, "proficient", 6]);
    expect(xphb.initiative).toMatchObject({ rank: "none", total: 2 });
    const phb = calculate(build([owner("jack", ["effect.jack=skillsAndInitiative"], { category: "class" })], { skills }));
    expect([phb.skills.history.rank, phb.skills.arcana.rank, phb.initiative.rank, phb.initiative.total]).toEqual(["half", "proficient", "half", 3]);
    // Proficiency from Alert is the stronger rank on initiative, never added to Jack's half.
    expect(calculate(build([owner("jack", ["effect.jack=skillsAndInitiative"]), alert])).initiative).toMatchObject({ rank: "proficient", total: 4 });
    // The player's own setting wins either way.
    expect(calculate(build([owner("jack", ["effect.jack=skills"])], { jackOfAllTrades: false })).skills.history.rank).toBe("none");
    expect(pcJackOfAllTrades(build([], { jackOfAllTrades: true }))).toBe("skills");
  });

  test("a Bard with catalog rules gets Jack only from its feature; one without keeps the name rule", () => {
    const bard = (rules?: PcClass["rules"]): PcClass => ({ id: "bard" as PcClass["id"], origin: { name: "Bard", catalogId: 5, choices: [] }, level: 2, hitDie: 8, rules });
    expect(pcJackOfAllTrades(build([], { classes: [bard()] }))).toBe("skills");
    expect(pcJackOfAllTrades(build([], { classes: [bard({})] }))).toBeUndefined();
    expect(pcJackOfAllTrades(build([owner("jack", ["effect.jack=skills"])], { classes: [bard({})] }))).toBe("skills");
  });

  test("unknown or malformed effect marks grant nothing", () => {
    const effects = pcGrantedEffects(build([owner("odd", ["effect.initiative=double", "effect.jack=", "effect.walking=walk", "effect.walking=fly/noShoes", "effect.other=1"])]));
    expect(effects).toEqual({ jack: new Set(), walking: [] });
  });

  describe("Unarmored Movement by the owning class level", () => {
    const table = [0, 10, 10, 10, 10, 15, 15, 15, 15, 20, 20, 20, 20, 25, 25, 25, 25, 30, 30, 30];
    const monk = (level: number): PcClass => ({ id: "monk" as PcClass["id"], origin: { name: "Monk", catalogId: 9, choices: [] }, level, hitDie: 8, rules: { unarmoredMovementByLevel: table } });
    const fighter = (level: number): PcClass => ({ id: "fighter" as PcClass["id"], origin: { name: "Fighter" }, level, hitDie: 10 });
    const walk = (classes: PcClass[], items: PcInventoryRow[] = [], patch: Partial<PcBuild> = {}) => calculate(build([], { classes, ...patch }), items).speeds.walk;
    const row = (name: string, category: string, effects: ItemEffect[] = [], equipped = true): PcInventoryRow =>
      ({ rowId: name, name, quantity: 1, equipped, rules: { category, effects } });

    test.each([[1, 30], [2, 40], [5, 40], [6, 45], [10, 50], [14, 55], [18, 60], [20, 60]])("Monk %d walks %d", (level, speed) => {
      expect(walk([monk(level)])).toBe(speed);
    });

    test("a multiclass Monk counts its own class level, not the character's", () => {
      expect(walk([monk(5), fighter(5)])).toBe(40);
      expect(walk([monk(1), fighter(9)])).toBe(30);
      expect(walk([fighter(6)])).toBe(30);
    });

    test("worn armor or a held shield (an item or the build's own) stops it; carried armor and the stat block's own speed do not change", () => {
      const plate = row("Plate", "heavy armor", [{ kind: "base", to: "ac", base: 18, abilities: [] }]);
      const shield = row("Shield", "shield", [{ kind: "add", to: "ac", amount: 2 }]);
      expect(walk([monk(6)], [plate])).toBe(30);
      expect(walk([monk(6)], [shield])).toBe(30);
      expect(walk([monk(6)], [{ ...plate, equipped: false }, { ...shield, equipped: false }])).toBe(45);
      // A ring that adds to Armor Class is no armor.
      expect(walk([monk(6)], [row("Ring", "ring", [{ kind: "add", to: "ac", amount: 1 }])])).toBe(45);
      // An item the character cannot see (no rules) does not count, as for Armor Class.
      expect(walk([monk(6)], [{ rowId: "x", name: "Hidden plate", quantity: 1, equipped: true }])).toBe(45);
      const ownShield = { armor: { manual: null, options: [{ id: "a" as PcArmorId, label: "Unarmored + shield", base: 10, ability: "dex" as const, shieldBonus: 2 }], selectedId: "a" as PcArmorId } };
      expect(walk([monk(6)], [], ownShield)).toBe(30);
      expect(calculate(build([], { classes: [monk(6)] })).speeds).toEqual({ walk: 45 });
      expect(entity.speeds).toEqual({ walk: 30 });
    });
  });

  describe("a speed equal to the walking speed (Owlin)", () => {
    const owlin = (applied: string[]) => ({ name: "Owlin", catalogId: 3, choices: [], applied: ["speed.walk.30", ...applied] });
    const restricted = owlin(["effect.walking=fly/noMediumOrHeavyArmor"]);
    const armor = (category: string): PcInventoryRow => ({ rowId: category, name: category, quantity: 1, equipped: true, rules: { category, effects: [] } });

    test("follows the walking speed, before and after a change, and a manual value wins", () => {
      expect(calculate(build([], { species: restricted })).speeds).toEqual({ walk: 30, fly: 30 });
      expect(calculate(build([], { species: restricted }), [], { ...entity, speeds: { walk: 35 } }).speeds).toEqual({ walk: 35, fly: 35 });
      // The player's corrected flying speed stays theirs through a later walking change.
      expect(calculate(build([], { species: restricted }), [], { ...entity, speeds: { walk: 40, fly: 25 } }).speeds).toEqual({ walk: 40, fly: 25 });
      // Unarmored Movement raises the walking speed the flight follows.
      const monk: PcClass = { id: "monk" as PcClass["id"], origin: { name: "Monk", catalogId: 9, choices: [] }, level: 2, hitDie: 8, rules: { unarmoredMovementByLevel: [0, 10] } };
      expect(calculate(build([], { species: restricted, classes: [monk] })).speeds).toEqual({ walk: 40, fly: 40 });
    });

    test("follows the walking speed an item raises, keeps an item's own faster mode and a manual value, and returns on removal (08-R3)", () => {
      const boots = (effects: ItemEffect[], equipped = true): PcInventoryRow =>
        ({ rowId: "boots", name: "Boots", quantity: 1, equipped, rules: { category: "wondrous item", effects } });
      const striding = boots([{ kind: "gives", to: "speed", mode: "walk", amount: 50 }]);
      const of = build([], { species: restricted });
      expect(calculate(of, [boots([{ kind: "add", to: "speed", amount: 10, only: { modes: ["walk"] } }])]).speeds).toEqual({ walk: 40, fly: 40 });
      expect(calculate(of, [striding]).speeds).toEqual({ walk: 50, fly: 50 });
      expect(calculate(of, [boots([{ kind: "gives", to: "speed", mode: "walk", amount: 50 }], false)]).speeds).toEqual({ walk: 30, fly: 30 });
      expect(calculate(of, []).speeds).toEqual({ walk: 30, fly: 30 });
      // An item's own flying speed is independent: the faster of the two counts.
      expect(calculate(of, [boots([{ kind: "gives", to: "speed", mode: "walk", amount: 50 }, { kind: "gives", to: "speed", mode: "fly", amount: 60 }])]).speeds).toEqual({ walk: 50, fly: 60 });
      expect(calculate(of, [boots([{ kind: "gives", to: "speed", mode: "fly", amount: 20 }])]).speeds).toEqual({ walk: 30, fly: 30 });
      // The player's corrected flying speed still wins; the stat block is never changed.
      expect(calculate(of, [striding], { ...entity, speeds: { walk: 30, fly: 25 } }).speeds).toEqual({ walk: 50, fly: 25 });
      expect(entity.speeds).toEqual({ walk: 30 });
    });

    test("its restriction bars medium and heavy armor only; an unrestricted grant from another owner is not barred", () => {
      const speeds = (of: PcBuild, category: string) => calculate(of, [armor(category)]).speeds;
      expect(speeds(build([], { species: restricted }), "light armor")).toEqual({ walk: 30, fly: 30 });
      expect(speeds(build([], { species: restricted }), "medium armor")).toEqual({ walk: 30 });
      expect(speeds(build([], { species: restricted }), "heavy armor")).toEqual({ walk: 30 });
      const both = build([owner("wings", ["effect.walking=fly"])], { species: restricted });
      expect(speeds(both, "heavy armor")).toEqual({ walk: 30, fly: 30 });
      expect(calculate(build([], { species: owlin([]) })).speeds).toEqual({ walk: 30 });
    });
  });

  // PHB p145: plate needs Strength 15, chain mail 13.
  describe("a printed armor typed as the selected armor option acts as the armor worn", () => {
    const typed = (label: string, base: number, more: object = {}): Partial<PcBuild> =>
      ({ armor: { manual: null, options: [{ id: "a" as PcArmorId, label, base, ...more }], selectedId: "a" as PcArmorId } });
    const plate = typed("Plate", 18), breastplate = typed("Breastplate", 14, { ability: "dex", maximumAbilityBonus: 2 });
    const strong = { ...entity, abilityScores: { ...entity.abilityScores, str: 15 } };
    const speeds = (patch: Partial<PcBuild>, own: Record<string, number> = { walk: 30 }, str = 15, features: PcFeature[] = []) =>
      calculate(build(features, patch), [], { ...strong, abilityScores: { ...strong.abilityScores, str }, speeds: own }).speeds;

    test("it ends Unarmored Movement and a flying speed its owner bars", () => {
      const monk: PcClass = { id: "monk" as PcClass["id"], origin: { name: "Monk", catalogId: 9, choices: [] }, level: 2, hitDie: 8, rules: { unarmoredMovementByLevel: [0, 10] } };
      expect([speeds({ classes: [monk] }), speeds({ classes: [monk], ...plate }), speeds({ classes: [monk], ...typed("Mage Armor", 13, { ability: "dex" }) })])
        .toEqual([{ walk: 40 }, { walk: 30 }, { walk: 40 }]);
      const winged = (restriction: string) => ({ species: { name: "Winged", catalogId: 30, choices: [], applied: [`effect.fixedSpeed=fly:50/${restriction}`] } });
      const own = { walk: 30, fly: 50 };
      expect([speeds({ ...winged("noMediumOrHeavyArmor"), ...breastplate }, own), speeds({ ...winged("noHeavyArmor"), ...breastplate }, own),
        speeds({ ...winged("noHeavyArmor"), ...plate }, own)]).toEqual([{ walk: 30 }, own, { walk: 30 }]);
    });

    test("heavy armor above the wearer's Strength slows, also while a typed Armor Class wins", () => {
      expect([speeds(plate, { walk: 30 }, 14), speeds(plate), speeds(typed("Chain mail", 16), { walk: 30 }, 13), speeds(typed("Ring mail", 14), { walk: 30 }, 8)])
        .toEqual([{ walk: 20 }, { walk: 30 }, { walk: 30 }, { walk: 30 }]);
      expect(speeds({ armor: { ...plate.armor!, manual: 18 } }, { walk: 30 }, 14)).toEqual({ walk: 20 });
    });

    test("it counts for bonuses that need armor, and a formula is still offered in its place", () => {
      const defense = owner("defense", ['effect.change={"kind":"add","to":"ac","amount":1,"needs":"armor"}']);
      const ac = (patch: Partial<PcBuild>) => calculate(build([defense], patch)).ac;
      expect([ac(plate).total, ac(typed("Mage Armor", 13)).total]).toEqual([19, 13]);
      const barbarian = { species: { name: "Training", applied: ["effect.armor=formula:barbarian"] } };
      expect(ac({ ...plate, ...barbarian }).formulas).toMatchObject([{ eligible: true }]);
    });
  });

  // EEPC p5, PSA p15, PSX p16-17, PSZ p10, SCAG p118: a flying or climbing speed of a fixed distance that armor takes away.
  describe("a fixed speed its owner's armor rule bars", () => {
    const worn = (category: string, equipped = true): PcInventoryRow => ({ rowId: category, name: category, quantity: 1, equipped, rules: { category, effects: [] } });
    const speeds = (applied: string[], own: Record<string, number>, items: PcInventoryRow[] = [], features: PcFeature[] = []) =>
      calculate(build(features, { species: { name: "Winged", catalogId: 30, choices: [], applied } }), items, { ...entity, speeds: own }).speeds;
    const aarakocra = ["effect.fixedSpeed=fly:50/noMediumOrHeavyArmor"], own = { walk: 25, fly: 50 };

    test.each([
      ["nothing", [], true], ["light armor", [worn("light armor")], true], ["a shield", [worn("shield")], true],
      ["medium armor", [worn("medium armor")], false], ["heavy armor", [worn("heavy armor")], false], ["heavy armor carried", [worn("heavy armor", false)], true],
    ])("an Aarakocra with %s worn", (_, items, flies) => {
      expect(speeds(aarakocra, own, items)).toEqual({ walk: 25, ...(flies ? { fly: 50 } : {}) });
    });

    test("a Winged Tiefling and a Kor lose theirs in heavy armor only", () => {
      const winged = ["effect.fixedSpeed=fly:30/noHeavyArmor"], kor = ["effect.fixedSpeed=climb:30/noHeavyArmor"];
      expect(speeds(winged, { walk: 30, fly: 30 }, [worn("medium armor")])).toEqual({ walk: 30, fly: 30 });
      expect(speeds(winged, { walk: 30, fly: 30 }, [worn("heavy armor")])).toEqual({ walk: 30 });
      expect(speeds(kor, { walk: 30, climb: 30 }, [worn("medium armor")])).toEqual({ walk: 30, climb: 30 });
      expect(speeds(kor, { walk: 30, climb: 30 }, [worn("heavy armor")])).toEqual({ walk: 30 });
    });

    test("another typed distance, an item and a second owner without the rule keep theirs", () => {
      const plate = worn("heavy armor");
      expect(speeds(aarakocra, { walk: 25, fly: 40 }, [plate])).toEqual({ walk: 25, fly: 40 });
      expect(speeds([], own, [plate])).toEqual(own);
      const wings: PcInventoryRow = { rowId: "wings", name: "Wings", quantity: 1, equipped: true, rules: { category: "wondrous item", effects: [{ kind: "gives", to: "speed", mode: "fly", amount: 60 }] } };
      expect(speeds(aarakocra, own, [plate, wings])).toEqual({ walk: 25, fly: 60 });
      expect(speeds(aarakocra, own, [plate], [owner("second", ["effect.fixedSpeed=fly:50"])])).toEqual(own);
      expect(speeds(aarakocra, own, [plate], [owner("second", ["effect.walking=fly"])])).toEqual({ walk: 25, fly: 25 });
    });

    test("a malformed rule hides nothing", () => {
      for (const value of ["", "fly", "fly:50/noShoes", "walk:25/noHeavyArmor", "fly:x/noHeavyArmor"]) {
        expect(speeds([`effect.fixedSpeed=${value}`], own, [worn("heavy armor")])).toEqual(own);
      }
    });
  });

  // XPHB p52, p102, p208 and PHB p20, p46, p76, p168: every one of these adds to the speed the character has.
  describe("a bonus to speed from an accepted owner", () => {
    const table = [0, 10, 10, 10, 10, 15];
    const levels = (name: string, level: number, unarmored = false): PcClass =>
      ({ id: name as PcClass["id"], origin: { name }, level, hitDie: 10, ...(unarmored ? { rules: { unarmoredMovementByLevel: table } } : {}) });
    const grant = (id: number, ...applied: string[]): PcFeature => ({ ...owner(`grant-${id}`, applied), source: { name: `Grant ${id}`, catalogId: id, applied } });
    const worn = (category: string, equipped = true): PcInventoryRow =>
      ({ rowId: category, name: category, quantity: 1, equipped, rules: { category, effects: [] } });
    const fast = grant(20, "effect.speedBonus=10:walk/noHeavyArmor"), speedy = grant(21, "effect.speedBonus=10:walk");
    const speeds = (of: PcBuild, items: PcInventoryRow[] = [], own: Record<string, number> = { walk: 30 }) => calculate(of, items, { ...entity, speeds: own }).speeds;
    const tharn = build([fast, speedy], { classes: [levels("Barbarian", 5), levels("Monk", 2, true)] });

    test.each([
      ["nothing", [], 60], ["a shield", [worn("shield")], 50], ["light armor", [worn("light armor")], 50],
      ["medium armor", [worn("medium armor")], 50], ["heavy armor", [worn("heavy armor")], 40], ["heavy armor carried", [worn("heavy armor", false)], 60],
    ])("Fast Movement, Unarmored Movement and Speedy add up with %s worn", (_, items, walk) => {
      expect(speeds(tharn, items)).toEqual({ walk });
    });

    test("it applies to a typed walking speed, one catalog feature counts once and its last owner takes it away", () => {
      expect(speeds(build([speedy]), [], { walk: 25 })).toEqual({ walk: 35 });
      const copy = { ...speedy, id: "copy" as PcFeature["id"] };
      expect(speeds(build([speedy, copy]))).toEqual({ walk: 40 });
      expect(speeds(build([copy, grant(22, "effect.speedBonus=10:walk")]))).toEqual({ walk: 50 });
      expect(speeds(build([]))).toEqual({ walk: 30 });
      // As a player reads two copies of a hidden feature: no catalog link, one shared group.
      const hidden = (id: string) => owner(id, ["effect.speedBonus=10:walk", "effect.vitalGroup=1"]);
      expect(speeds(build([hidden("a"), hidden("b")]))).toEqual({ walk: 40 });
    });

    test("a speed equal to the walking speed follows it, and no bonus gives a speed the character does not have", () => {
      const roving = grant(23, "effect.walking=climb", "effect.walking=swim", "effect.speedBonus=10:walk/noHeavyArmor");
      expect(speeds(build([roving]))).toEqual({ walk: 40, climb: 40, swim: 40 });
      expect(speeds(build([roving]), [worn("heavy armor")])).toEqual({ walk: 30, climb: 30, swim: 30 });
      expect(speeds(build([speedy]), [], { fly: 50 })).toEqual({ fly: 50 });
      expect(speeds(build([speedy]), [], { walk: 0 })).toEqual({ walk: 0 });
    });

    // XGE p47: "If you have a climbing or swimming speed, this increase applies to that speed as well."
    test("Superior Mobility also raises a climbing or swimming speed the character has, once", () => {
      const scout = grant(24, "effect.speedBonus=10:walk+climb+swim");
      expect(speeds(build([scout]))).toEqual({ walk: 40 });
      expect(speeds(build([scout]), [], { walk: 30, climb: 20, fly: 30 })).toEqual({ walk: 40, climb: 30, fly: 30 });
      expect(speeds(build([scout, grant(25, "effect.walking=climb")]))).toEqual({ walk: 40, climb: 40 });
      const ring: PcInventoryRow = { rowId: "ring", name: "Ring", quantity: 1, equipped: true, rules: { category: "ring", effects: [{ kind: "gives", to: "speed", mode: "swim", amount: 40 }] } };
      expect(speeds(build([scout]), [ring])).toEqual({ walk: 40, swim: 50 });
    });

    // PHB p144 and SRD 5.2.1 p92: the armor's Strength minimum, else 10 feet slower. PHB p20 and PSK p19 except their dwarves.
    describe("heavy armor above the wearer's Strength", () => {
      const heavy = (strength?: number, equipped = true): PcInventoryRow =>
        ({ rowId: "armor", name: "Armor", quantity: 1, equipped, rules: { category: "heavy armor", effects: [], ...(strength ? { strength } : {}) } });
      const at = (str: number, of: PcBuild, items: PcInventoryRow[], own: Record<string, number> = { walk: 30 }) =>
        calculate(of, items, { ...entity, abilityScores: { ...entity.abilityScores, str }, speeds: own }).speeds;

      test.each([
        ["Chain Mail at 13", 13, heavy(13), 40], ["Plate at 13", 13, heavy(15), 30], ["Plate at 15", 15, heavy(15), 40],
        ["Plate carried at 13", 13, heavy(15, false), 60], ["armor with no minimum", 3, heavy(), 40],
      ])("%s", (_, str, armor, walk) => {
        expect(at(str, tharn, [armor])).toEqual({ walk });
      });

      test("speeds equal to walking follow, a fixed one does not, and the walk stops at 0", () => {
        const climber = build([owner("climb", ["effect.walking=climb"])]);
        expect(at(10, climber, [heavy(15)], { walk: 30, fly: 50 })).toEqual({ walk: 20, climb: 20, fly: 50 });
        expect(at(10, climber, [heavy(15)], { walk: 5 })).toEqual({ walk: 0 });
      });

      test("Strength from an item counts, and Boots of Striding and Springing prevent the loss while they work", () => {
        const gear = (name: string, effects: ItemEffect[], equipped = true): PcInventoryRow =>
          ({ rowId: name, name, quantity: 1, equipped, rules: { category: "wondrous item", effects } });
        const belt = gear("Belt", [{ kind: "abilityScore", ability: "str", mode: "set", value: 21 }]);
        expect(at(10, build([]), [heavy(15), belt])).toEqual({ walk: 30 });
        const boots = (equipped: boolean) => gear("Boots of Striding and Springing", [{ kind: "gives", to: "speed", mode: "walk", amount: 30 }], equipped);
        expect(at(10, build([speedy]), [heavy(15), boots(true)])).toEqual({ walk: 40 });
        expect(at(10, build([speedy]), [heavy(15), boots(false)])).toEqual({ walk: 30 });
      });

      test.each([
        ["Dwarf", "PHB", 25], ["Dwarf (Kaladesh)", "PSK", 25], ["Hill Dwarf", undefined, 25],
        ["Dwarf", "XPHB", 15], ["Dwarf", "WoW", 15], ["Human", "PHB", 15], ["Human", undefined, 15],
      ])("a saved %s from %s", (name, book, walk) => {
        expect(at(10, build([], { species: { name, ...(book ? { book } : {}) } }), [heavy(15)], { walk: 25 })).toEqual({ walk });
      });

      // MTF's Duergar is a PHB dwarf under its own name and MPMM's prints no such trait. A homebrew name that only holds a
      // word does not count.
      test.each([
        ["Duergar", "MTF", 25], ["Duergar", undefined, 25], ["Duergar", "MPMM", 15], ["Duergar", "Homebrew", 15],
        ["Duergar Raider", undefined, 15], ["Dwarfish", undefined, 15],
      ])("a species %s from %s", (name, book, walk) => {
        expect(at(10, build([], { species: { name, ...(book ? { book } : {}) } }), [heavy(15)], { walk: 25 })).toEqual({ walk });
      });

      describe("the Armorer's Arcane Armor", () => {
        const artificer = "artificer" as PcClassId;
        const armorer = (book?: string, { level = 3, subclass = "Armorer", feature = book, classId = artificer }: { level?: number; subclass?: string; feature?: string; classId?: PcClassId } = {}) => {
          const of = (name: string, from = book) => ({ name, ...(from ? { book: from } : {}) });
          const arcane = { ...owner("arcane", []), name: "Arcane Armor", source: of("Arcane Armor", feature), classId };
          return build([arcane], { classes: [{ id: artificer, origin: of("Artificer"), subclass: of(subclass), level, hitDie: 8 }] });
        };
        test.each([["TCE", 8], ["TCE", 12], ["EFA", 8], ["EFA", 12], [undefined, 8]])("of %s at Strength %i slows in no armor", (book, str) => {
          expect([heavy(13), heavy(15)].map(armor => at(str, armorer(book), [armor]))).toEqual([{ walk: 30 }, { walk: 30 }]);
        });
        test.each([
          ["Artificer 2", armorer("TCE", { level: 2 })], ["another subclass", armorer("TCE", { subclass: "Artillerist" })],
          ["a homebrew feature of the name", armorer("TCE", { feature: "HB" })], ["another class's feature", armorer("TCE", { classId: "fighter" as PcClassId })],
          ["the Armorer without the feature", { ...armorer("TCE"), features: [] }],
        ])("%s is slowed", (_, of) => {
          expect(at(12, of, [heavy(13)])).toEqual({ walk: 20 });
        });
      });

      test.each([["Hill", 15], ["Hill Dwarf", 25], ["Mountain Dwarf", 25], ["Duergar", 25], ["Gold Dwarf", 25], ["shield dwarf", 25], ["Gray Dwarf", 25], ["grey dwarf", 25],
        ["Sea Dwarf", 15], ["Gold Dwarf Exile", 15]])(
        "a lineage %s typed on a build with no species", (lineage, walk) => {
          expect(at(10, build([], { lineage }), [heavy(15)], { walk: 25 })).toEqual({ walk });
        });
    });

    test("a malformed bonus grants nothing", () => {
      for (const value of ["", "0:walk", "10", "10:run", "10:walk/noShoes", "-5:walk", "1000:walk"]) {
        expect(speeds(build([grant(26, `effect.speedBonus=${value}`)]))).toEqual({ walk: 30 });
      }
    });
  });

  test("a class's movement table is decoded with its bounds", () => {
    const save = (table: unknown) => validatePcBuildSave({ expectedRevision: 0, build: build([], { classes: [
      { id: "m" as PcClass["id"], origin: { name: "Monk" }, level: 1, hitDie: 8, rules: { unarmoredMovementByLevel: table as number[] } },
    ] }) });
    expect(save([0, 10, 30])).toMatchObject({ ok: true });
    for (const wrong of [[], [-5], [1000], Array<number>(21).fill(10), ["10"]]) expect(save(wrong)).toMatchObject({ ok: false });
  });
});

test("spells another option granted take none of a class's allowance, and a known caster's own award takes a spell known", () => {
  const rules: NonNullable<PcClass["rules"]> = { spellcasting: {
    ability: "cha", progression: "full", preparation: "known", cantripsByLevel: [2], countByLevel: [4],
  } };
  const spell = (id: string, level: number) => ({ id: id as PcSpellId, name: id, source: "TST", level, availability: "learned" as const });
  const classId = "Bard" as PcClass["id"];
  const bard: PcClass = {
    id: classId, level: 1, hitDie: 8, rules,
    origin: { name: "Bard", catalogId: 1, choices: [], applied: [pcSpellMark("secret" as PcSpellId, "a", 1, "classLevel", "secrets")] },
    subclass: { name: "Lore", catalogId: 2, choices: [], applied: ["granted", "also"].map(id => pcSpellMark(id as PcSpellId, id, 1, "classLevel", "extra")) },
  };
  const sheet = project({ ...initialPcBuild(entity), classes: [bard], spellSources: [{
    id: "songs" as PcSpellSourceId, classId, origin: { name: "Bard", catalogId: 1 },
    spells: [spell("own", 1), spell("granted", 1), spell("also", 1), spell("secret", 0)],
  }] });
  expect(sheet.calculated.spellPreparation[0].count).toBe(2);
});

test("nothing is prepared before the class has slots or cantrips, and at least one from then on", () => {
  const rules: NonNullable<PcClass["rules"]> = { spellcasting: {
    ability: "cha", progression: "half", preparation: "prepared", countFormula: { ability: "cha", levelFactor: 0.5 },
  } };
  const classId = "Paladin" as PcClass["id"];
  const origin = { name: "Paladin", catalogId: 1, choices: [] };
  const limit = (level: number) => project({ ...initialPcBuild(entity), classes: [{ id: classId, level, hitDie: 10, rules, origin }],
    spellSources: [{ id: "oaths" as PcSpellSourceId, classId, origin, spells: [] }] }, { ...entity, abilityScores: { ...entity.abilityScores, cha: 6 } })
    .calculated.spellPreparation[0].limit;
  expect([limit(1), limit(2)]).toEqual([0, 1]);
});

// PHB invocations such as Thief of Five Fates print no ability of their own: the Warlock casts them with Charisma.
test("a spell of a feature's own source takes the casting ability of the feature's class", () => {
  const warlock = pcClass("Warlock", 2, "pact");
  warlock.rulesClass = "warlock";
  const feature = (classId?: PcClass["id"]): PcFeature => ({
    id: "invocation" as PcFeature["id"], name: "Invocation", category: "class", choices: [], paragraphs: [], ...(classId ? { classId } : {}),
    source: { name: "Invocation" },
  });
  const build = (classId?: PcClass["id"]): PcBuild => ({
    ...initialPcBuild(entity), classes: [warlock], features: [feature(classId)],
    spellSources: [{ id: "own" as PcSpellSourceId, featureId: "invocation" as PcFeature["id"], origin: { name: "Invocation" },
      spells: [{ id: "bane" as PcSpellId, name: "Bane", level: 1, availability: "alwaysPrepared" }] }],
  });
  // Charisma 14 and Proficiency Bonus +2.
  expect(calculatePcSheet(entity, build(warlock.id), initialPcPlayState()).spells[0]).toMatchObject({ ability: "cha", dc: 12, attack: 4 });
  expect(calculatePcSheet(entity, build(), initialPcPlayState()).spells[0].dc).toBeUndefined();
});

test("SL-W5: an ended table counter is hidden and unspendable, while manual, fixed-0 and formula-0 counters stay visible", () => {
  const sorcerer = pcClass("Sorcerer", 6, "full");
  const endedId = "pool-ended" as PcManualPoolId;
  const manualZeroId = "pool-manual-zero" as PcManualPoolId;
  const fixedZeroId = "pool-fixed-zero" as PcManualPoolId;
  const formulaZeroId = "pool-formula-zero" as PcManualPoolId;
  const buildAt = (level: number): PcBuild => ({
    ...initialPcBuild(entity),
    classes: [{ ...sorcerer, level }],
    levels: Array.from({ length: level }, (_, index) => ({ level: index + 1, classId: sorcerer.id, spells: [] })),
    features: [{
      id: "feat-lunar" as PcFeature["id"], name: "Lunar Embodiment", category: "subclass", classId: sorcerer.id,
      source: { name: "Lunar Embodiment" }, choices: [], paragraphs: [], poolIds: [endedId],
    }],
    pools: [
      {
        id: endedId, label: "Lunar Embodiment", resourceKey: "lunar-embodiment", capacity: 0,
        source: { name: "Lunar Embodiment" }, recovery: [{ on: "long", kind: "all" }],
        scaling: { kind: "table", by: "classLevel", classId: sorcerer.id, table: [1, 1, 1, 1, 1, 0] },
      },
      { id: manualZeroId, label: "Manual Zero", capacity: 0, source: { name: "Manual" }, recovery: [{ on: "long", kind: "all" }] },
      {
        id: fixedZeroId, label: "Fixed Zero", capacity: 0, source: { name: "Fixed" }, recovery: [{ on: "long", kind: "all" }],
        scaling: { kind: "fixed", amount: 0, classId: sorcerer.id },
      },
      {
        id: formulaZeroId, label: "Strength Formula", capacity: 0, source: { name: "Formula" }, recovery: [{ on: "long", kind: "all" }],
        scaling: { kind: "formula", by: "classLevel", factor: 0, ability: "str", minimum: 0, classId: sorcerer.id },
      },
    ],
  });

  const at6 = projectPcSheet({
    entity, build: buildAt(6),
    context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, commands: ["spendPool", "rest"], liveActions: false } },
  });
  expect(validatePcBuild(at6.build)).toEqual([]);
  const idsAt6 = at6.calculated.pools.map(pool => pool.id);
  expect(idsAt6).not.toContain(endedId);
  expect(idsAt6).toEqual(expect.arrayContaining([manualZeroId, fixedZeroId, formulaZeroId]));

  // Spending an ended table counter is refused.
  expect(applyPcSheetCommand(at6, { kind: "spendPool", poolId: endedId, amount: 1, expected: at6.revisions }))
    .toMatchObject({ ok: false, issue: { kind: "conflict", reason: "resource" } });

  // A long rest taken at level 6 still clears spent uses stored from level 5 so Undo returns it full.
  const spentAt6 = { ...at6, play: { ...at6.play, spent: { [endedId]: 1 } } };
  const rested = applyPcSheetCommand(spentAt6, { kind: "rest", rest: { kind: "long", completed: true }, expected: spentAt6.revisions });
  if (!rested.ok) throw new Error(JSON.stringify(rested.issue));
  const play = rested.change.play ?? spentAt6.play;
  expect(play.spent).not.toHaveProperty(endedId);
  expect(calculatePcSheet(entity, buildAt(5), play).pools.find(pool => pool.id === endedId)).toMatchObject({ capacity: 1, current: 1 });
});
