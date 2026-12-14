import { describe, expect, test } from "vitest";
import type { PcArmorId, PcAttackId, PcBuild, PcClass, PcFeature, PcManualPoolId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { calculatePcModifier, initialPcBuild, initialPcPlayState, pcAttunementLimit, projectPcSheet, reconcilePcPlayState, validatePcBuild } from "./pcSheet.js";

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

function pcClass(name: string, level: number, spellcasting?: PcClass["spellcasting"]): PcClass {
  return { id: name as PcClass["id"], origin: { name }, level, hitDie: 8, spellcasting };
}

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
    const wizard = pcClass("Wizard", 1, "full");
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
    const wizard = pcClass("Wizard", 1, "full");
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
      armor: { selectedId: armorId, options: [{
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
