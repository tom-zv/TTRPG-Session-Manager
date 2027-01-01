import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { initialPcBuild, PC_LIMITS, projectPcSheet, validatePcBuild } from "./pcSheet.js";
import { validatePcBuildSave, validatePcSheetCommand } from "./pcSheetValidation.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Aster", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
  abilityScores: { str: 8, dex: 14, con: 12, int: 18, wis: 12, cha: 12 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const wizard = { id: "wizard", origin: { name: "Wizard", catalogId: 12, choices: [] }, level: 1, hitDie: 6, spellcasting: "full" };
const build = { ...initialPcBuild(entity), classes: [wizard] };
const save = { expectedRevision: 0, build };
const expected = { build: 0, play: 0, inventory: 0 };

describe("PC sheet write decoding", () => {
  test("only a completed short rest takes a list of allowance IDs", () => {
    const decode = (rest: unknown) => validatePcSheetCommand({ kind: "rest", expected, rest }).ok;
    const short = { kind: "short", completed: true, optional: ["restoration"] };
    expect(decode(short)).toBe(true);
    expect(decode({ kind: "long", completed: false, completedShortRest: { optional: ["restoration"] } })).toBe(true);
    expect(decode({ ...short, kind: "long" })).toBe(false);
    expect(decode({ ...short, completed: false })).toBe(false);
    expect(decode({ ...short, optional: [{ allowanceId: "restoration", restores: 10 }] })).toBe(false);
    expect(decode({ ...short, optional: [""] })).toBe(false);
  });

  test("an answer carries both revisions and cannot supply its own recovery or offer", () => {
    const answer = { kind: "answerRecovery", expected: { build: 1, play: 3 }, allowanceId: "use", accept: false };
    expect(validatePcSheetCommand(answer)).toEqual({ ok: true, value: answer });
    for (const fields of [
      { expected: { build: 1 } }, { expected: { play: 3 } }, { accept: 1 }, { allowanceId: "slot:1" },
      { restores: 99 }, { poolId: "points" },
    ]) expect(validatePcSheetCommand({ ...answer, ...fields }).ok).toBe(false);
    expect(validatePcBuildSave({ ...save, offers: [] }).ok).toBe(false);
  });

  test("a conversion names points, a slot pool and one direction, and never the price", () => {
    const convert = { kind: "convertSlot", expected: { build: 1, play: 3 }, poolId: "points", slotPoolId: "slot:1", gain: "slot" };
    expect(validatePcSheetCommand(convert)).toEqual({ ok: true, value: convert });
    expect(validatePcSheetCommand({ ...convert, slotPoolId: "pact:hex", gain: "points" }).ok).toBe(true);
    for (const fields of [
      { expected: { build: 1 } }, { expected: { play: 3 } }, { gain: "both" }, { poolId: "slot:1" }, { slotPoolId: "slot:0" }, { slotPoolId: "slot:10" },
      { slotPoolId: "points" }, { slotPoolId: "hd:hex" }, { amount: 1 }, { points: 1 },
    ]) expect(validatePcSheetCommand({ ...convert, ...fields }).ok).toBe(false);
    expect(validatePcBuildSave({ ...save, createdSlots: { "slot:1": 1 } }).ok).toBe(false);
  });

  test("catalog resources and saved pools accept the same bounded optional rules", () => {
    const short = { on: "short", kind: "optional", allowance: "restoration", levelFactor: 0.5, fromLevel: 5 };
    const start = { on: "initiative", kind: "optional", allowance: "metabolism", healsLevelPlusDie: true };
    const decode = (recovery: unknown[]) => {
      const resource = { key: "points", label: "Points", capacity: { kind: "fixed", amount: 5 }, recovery };
      const body = { kind: "class", name: "Mage", description: "Magic", metadata: { resources: [resource] } };
      const pools = [{ id: "points", label: "Points", capacity: 5, source: { name: "Mage" }, recovery }];
      return [validatePcCatalogOption(body).ok, validatePcBuildSave({ ...save, build: { ...build, pools } }).ok];
    };
    expect(decode([short, start])).toEqual([true, true]);
    for (const fields of [
      { allowance: "" }, { allowance: " key" }, { on: "long" }, { amount: 2 }, { fromLevel: 21 },
      { levelFactor: 0 }, { levelFactor: -1 }, { levelFactor: Infinity }, { healsLevelPlusDie: false },
    ]) expect(decode([{ ...short, ...fields }])).toEqual([false, false]);
  });

  test("saved spell bindings require the class instance for a resource and a pool for a limited grant", () => {
    const decode = (binding: unknown) => validatePcBuildSave({ ...save, build: { ...build, spellSources: [{
      id: "book", origin: wizard.origin, spells: [{ id: "spell", name: "Summon Beast", level: 2, availability: "learned", binding }],
    }] } }).ok;
    const resource = { kind: "resource", resourceKey: "sorcery-points", amount: 3, classId: wizard.id };
    const limited = { kind: "limited", per: "spell", recovery: "short", capacity: { kind: "fixed", uses: 1 },
      poolId: "spell-use-one", withSlot: true };
    for (const binding of [undefined, resource, limited, { kind: "ritual" }, { kind: "chain" }, { kind: "chain", noRitual: true }, { kind: "atWill", withSlot: false }, { kind: "atWill", whilePrepared: true, withSlot: false }, { kind: "pactSlot", poolId: "spell-use-one" }]) expect(decode(binding)).toBe(true);
    for (const binding of [
      { ...resource, classId: undefined }, { ...resource, amount: -1 }, { ...resource, poolId: "detached" },
      { ...limited, poolId: undefined }, { ...limited, classId: wizard.id }, { kind: "ritual", withSlot: true }, { kind: "pactSlot" }, { kind: "chain", noRitual: false },
    ]) expect(decode(binding)).toBe(false);
  });

  test("a resource cast selects a pool and cannot set its own debit", () => {
    const cast = (payment: unknown) => validatePcSheetCommand({ kind: "cast", expected, sourceId: "book", spellId: "spell", payment });
    const payment = { kind: "resource", poolId: "sorcery" };
    expect(cast(payment).ok).toBe(true);
    expect(cast({ ...payment, amount: 1 })).toMatchObject({ ok: false, issues: [{ path: "payment.amount" }] });
    expect(cast({ kind: "resource" }).ok).toBe(false);
  });

  test("recovery is level-gated and only combat-start fixed rules accept an empty-pool requirement", () => {
    const decode = (recovery: unknown[]) => validatePcBuildSave({ ...save, build: { ...build, pools: [
      { id: "focus", label: "Focus", capacity: 15, source: { name: "Monk" }, recovery },
    ] } });
    const fixed = { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 20 };
    const floor = { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 };
    expect(decode([fixed, floor, { on: "long", kind: "all" }, { on: "dawn", kind: "manual", fromLevel: 1 },
      { on: "short", kind: "choice", amount: 1, fromLevel: 2, condition: "Meditate" }])).toMatchObject({ ok: true });
    for (const rule of [
      { ...fixed, fromLevel: 21 }, { ...floor, fromLevel: 0 }, { ...fixed, fromLevel: 1.5 },
      { ...floor, amount: 0 }, { ...fixed, amount: PC_LIMITS.amount + 1 }, { ...floor, whenEmpty: true },
      { ...fixed, condition: "Confirm" }, { ...fixed, whenEmpty: false }, { ...fixed, on: "short" },
      { ...floor, on: "long" }, { ...floor, kind: "choice" }, { on: "initiative", kind: "all" },
    ]) expect(decode([rule])).toMatchObject({ ok: false });
  });

  test("an unchanged projected build keeps the credited HP and a manual size, including a cleared correction", () => {
    for (const sizeOverride of ["large", null] as const) {
      const sheet = projectPcSheet({
        entity, build: { ...initialPcBuild(entity), hpCredit: 9, sizeOverride },
        context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, commands: [], liveActions: false } },
      });
      const body = { expectedRevision: sheet.revisions.build, build: sheet.build };
      expect(validatePcBuildSave(body)).toMatchObject({ ok: true, value: { build: { hpCredit: 9, sizeOverride } } });
      expect(validatePcBuild(sheet.build)).toEqual([]);
    }
  });

  test("a confirmed maximum and credit decode as sent; a malformed or extra field is refused", () => {
    const confirmedMaximum = { maximum: 37, credit: 9 };
    expect(validatePcBuildSave({ ...save, confirmedMaximum })).toEqual({ ok: true, value: { ...save, confirmedMaximum } });
    expect(validatePcBuildSave({ ...save, confirmedMaximum: { maximum: 1, credit: 0 } })).toMatchObject({ ok: true });
    // An item that lowers Constitution books a negative credit.
    expect(validatePcBuildSave({ ...save, build: { ...save.build, hpCredit: -5 }, confirmedMaximum: { maximum: 37, credit: -5 } })).toMatchObject({ ok: true });
    for (const [path, value] of [
      ["confirmedMaximum.maximum", { maximum: 0, credit: 0 }],
      ["confirmedMaximum.maximum", { maximum: 10000, credit: 0 }],
      ["confirmedMaximum.credit", { maximum: 37, credit: 1.5 }],
      ["confirmedMaximum.credit", { maximum: 37 }],
      ["confirmedMaximum.owed", { maximum: 37, credit: 9, owed: 6 }],
      ["confirmedMaximum", 37],
    ] as const) {
      expect(validatePcBuildSave({ ...save, confirmedMaximum: value })).toMatchObject({ ok: false, issues: [{ path }] });
    }
  });

  test("a typed maximum is an explicit flag that needs entity.hp; anything but true is refused", () => {
    expect(validatePcBuildSave({ ...save, entity: { hp: 35 }, typedMaximum: true })).toEqual({ ok: true, value: { ...save, entity: { hp: 35 }, typedMaximum: true } });
    expect(validatePcBuildSave({ ...save, entity: { hp: 35 } })).toEqual({ ok: true, value: { ...save, entity: { hp: 35 } } });
    for (const body of [{ ...save, typedMaximum: true }, { ...save, entity: { name: "Lin" }, typedMaximum: true }, { ...save, entity: { hp: 35 }, typedMaximum: false }]) {
      expect(validatePcBuildSave(body)).toMatchObject({ ok: false, issues: [{ path: "typedMaximum" }] });
    }
  });

  test("scores that count for the maximum are an explicit flag that needs them", () => {
    const { abilityScores } = entity;
    expect(validatePcBuildSave({ ...save, entity: { abilityScores }, scoresCountForMaximum: true }))
      .toEqual({ ok: true, value: { ...save, entity: { abilityScores }, scoresCountForMaximum: true } });
    for (const body of [{ ...save, scoresCountForMaximum: true }, { ...save, entity: { hp: 35 }, scoresCountForMaximum: true }, { ...save, entity: { abilityScores }, scoresCountForMaximum: false }]) {
      expect(validatePcBuildSave(body)).toMatchObject({ ok: false, issues: [{ path: "scoresCountForMaximum" }] });
    }
  });

  test("invalid credits and sizes fail at transport and after resolution", () => {
    for (const change of [{ hpCredit: -1.5 }, { hpCredit: 1.5 }, { sizeOverride: "big" }]) {
      const invalid = { ...initialPcBuild(entity), ...change };
      const field = Object.keys(change)[0];
      expect(validatePcBuildSave({ ...save, build: invalid })).toMatchObject({ ok: false, issues: [{ path: `build.${field}` }] });
      expect(validatePcBuild(invalid as PcBuild)).toMatchObject([{ field }]);
    }
  });

  test("class and subclass snapshots keep bounded book additions and distinct fixed awards", () => {
    const sixth = { level: 11, spellLevel: 6, count: 1 };
    const body = (rules: object) => ({
      ...save, build: { ...build, classes: [{ ...wizard, rules }] },
    });
    const base = { progression: "full", preparation: "prepared" };
    const valid = body({
      spellcasting: { ...base, bookByLevel: [6, 2, 0], allowLowerBookLevels: true },
      subclassSpellcasting: { ...base, fixedUnlocks: [sixth, { ...sixth, spellLevel: 7 }] },
    });
    expect(validatePcBuildSave(valid)).toEqual({ ok: true, value: valid });
    for (const invalid of [
      { bookByLevel: [] }, { bookByLevel: [101] }, { bookByLevel: [-1] }, { allowLowerBookLevels: false },
      { fixedUnlocks: [] }, { fixedUnlocks: [sixth, { ...sixth, count: 2 }] },
      ...[{ level: 21 }, { spellLevel: 0 }, { count: 101 }, { count: 0 }, { withSlot: true }]
        .map(change => ({ fixedUnlocks: [{ ...sixth, ...change }] })),
    ]) {
      expect(validatePcBuildSave(body({ spellcasting: { ...base, ...invalid } }))).toMatchObject({ ok: false });
    }
  });

  test("accepts a structured build and validates the editable legacy fields using the entity write contract", () => {
    const body = { ...save, entity: { name: " Aster ", hp: 0, skills: { " Sleight Of Hand ": "+0" } } };
    expect(validatePcBuildSave(body)).toEqual({
      ok: true, value: { ...save, entity: { name: "Aster", hp: 0, skills: { "sleight of hand": "+0" } } },
    });
    expect(validatePcBuildSave({ ...save, entity: { role: "npc" } }))
      .toMatchObject({ ok: false, issues: [{ path: "entity.role" }] });
  });

  test("decodes linked and weighted choice selections", () => {
    const features = [{
      id: "origin", name: "Origin", source: { name: "Origin", catalogId: 3 }, category: "feat", paragraphs: [],
      choices: [
        { key: "bonus", selections: [{ key: "pick-1", label: "Tough", catalogId: 9 }] },
        { key: "cantrip", selections: [{ key: "pick-1", label: "Light", spellId: 41 }] },
        { key: "scores", distribution: [2, 1], selections: [{ key: "int", label: "Int", weight: 2 }, { key: "wis", label: "Wis", weight: 1 }] },
      ],
    }];
    expect(validatePcBuildSave({ ...save, build: { ...build, features } })).toMatchObject({ ok: true });
  });

  test("decodes the class rules, scaled pools and acquired revision a build carries", () => {
    const spellcasting = { progression: "custom", preparation: "known", slotsByLevel: [[1], [2, 1]], multiclassWeight: 0.5 };
    const classes = [{ ...wizard, hitDie: 20, origin: { ...wizard.origin, catalogRevision: 3 }, rules: { spellcasting } }];
    const pools = [{
      id: "runes", label: "Rune Charges", capacity: 0, source: { name: "Runeguard" }, recovery: [],
      scaling: { kind: "formula", by: "classLevel", factor: 2, classId: "wizard", bonusByClassLevel: [0, 1] },
    }];
    const body = { ...save, build: { ...build, classes, pools } };
    expect(validatePcBuildSave({ ...body, build: { ...body.build, pools: [{ ...pools[0],
      scaling: { ...pools[0].scaling, bonusByClassLevel: [-1] } }] } }).ok).toBe(false);
    expect(validatePcBuildSave(body)).toEqual({ ok: true, value: body });
  });

  test("decodes the class a feature was acquired through", () => {
    const features = [{ id: "asi-4", name: "Ability Score Improvement", source: { name: "Ability Score Improvement", catalogId: 20 }, category: "class", classId: "wizard", choices: [], paragraphs: [] }];
    const body = { ...save, build: { ...build, features } };
    expect(validatePcBuildSave(body)).toEqual({ ok: true, value: body });
  });

  test("decodes confirmed acquire-plan lines beside the build", () => {
    const acquire = [{ optionId: 12, classId: "wizard", classLevel: 1, keys: ["12:classRules:class"],
      selections: [{ key: "skills", selections: [{ key: "arcana", label: "Arcana" }] }] }];
    expect(validatePcBuildSave({ ...save, acquire })).toEqual({ ok: true, value: { ...save, acquire } });
  });

  test("accepts level records, origin scores and custom notes, and refuses a misspelt key inside a record", () => {
    const rich = { ...build, levels: [{ level: 1, classId: "wizard", hp: { method: "max", value: 6 }, spells: [] }],
      originScores: { method: "array", base: { str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 10 } },
      customNotes: [{ decision: "origin:species", kind: "typedValue", label: "Species typed by hand" }] };
    expect(validatePcBuildSave({ ...save, build: rich })).toMatchObject({ ok: true });
    expect(validatePcBuildSave({ ...save, build: { ...rich, levels: [{ lvl: 1, level: 1, classId: "wizard", spells: [] }] } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.levels.0.lvl", message: "Unknown field." }] });
    expect(validatePcBuildSave({ ...save, build: { ...rich, levels: [{ level: 21, classId: "wizard", spells: [] }] } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.levels.0.level" }] });
    expect(validatePcBuildSave({ ...save, build: { ...rich, customNotes: [{ decision: "hp", kind: "other", label: "x" }] } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.customNotes.0.kind" }] });
    expect(validatePcBuildSave({ ...save, build: { ...rich, originScores: { method: "array", base: { str: 8 } } } }))
      .toMatchObject({ ok: false });
  });

  test("a level may say its roll is owed, only as true and only without recorded hit points", () => {
    const levels = (patch: object) => validatePcBuildSave({ ...save, build: { ...build, levels: [{ level: 1, classId: "wizard", spells: [], ...patch }] } });
    expect(levels({ rollOwed: true })).toMatchObject({ ok: true, value: { build: { levels: [{ level: 1, classId: "wizard", spells: [], rollOwed: true }] } } });
    expect(levels({ rollOwed: false })).toMatchObject({ ok: false, issues: [{ path: "build.levels.0.rollOwed" }] });
    expect(levels({ rollOwed: true, hp: { method: "max", value: 6 } })).toMatchObject({ ok: false, issues: [{ path: "build.levels.0.rollOwed" }] });
  });

  test("a typed total may count an owed roll only from a level above it", () => {
    const level = (patch: object) => validatePcBuildSave({ ...save, build: { ...build, levels: [{ level: 1, classId: "wizard", spells: [], ...patch }] } });
    const covered = { by: 2, modifier: -1 };
    expect(level({ rollOwed: true, covered })).toMatchObject({ ok: true, value: { build: { levels: [{ rollOwed: true, covered }] } } });
    expect(level({ covered })).toMatchObject({ ok: false, issues: [{ path: "build.levels.0.covered" }] });
    expect(level({ level: 3, rollOwed: true, covered })).toMatchObject({ ok: false, issues: [{ path: "build.levels.0.covered" }] });
    expect(level({ rollOwed: true, covered: { by: 2 } })).toMatchObject({ ok: false });
  });

  test("decodes an origin's stored answers, a feature's choice link and a level's spells; a linked origin or a level record without them is refused", () => {
    const answered = {
      ...build,
      classes: [{ ...wizard, origin: { ...wizard.origin, choices: [{ key: "skills", selections: [{ key: "arcana", label: "Arcana" }] }] } }],
      species: { name: "Elf", catalogId: 40, choices: [{ key: "lineage", selections: [{ key: "pick-1", label: "High Elf", catalogId: 41 }] }] },
      background: { name: "Sage", catalogId: 50, choices: [] },
      features: [{ id: "high-elf", name: "High Elf", source: { name: "High Elf", catalogId: 41 }, category: "species", choices: [], paragraphs: [],
        from: { ref: "species", choice: "lineage" } }],
      levels: [{ level: 1, classId: "wizard", hp: { method: "max", value: 6 }, spells: [101, 102] }],
    };
    expect(validatePcBuildSave({ ...save, build: answered })).toEqual({ ok: true, value: { ...save, build: answered } });
    expect(validatePcBuildSave(save)).toEqual({ ok: true, value: save });

    const refused = (patch: object) => validatePcBuildSave({ ...save, build: { ...answered, ...patch } });
    expect(refused({ features: [{ ...answered.features[0], from: { ref: "feature:other", choice: "lineage" } }] })).toMatchObject({ ok: true });
    expect(refused({ features: [{ ...answered.features[0], from: { ref: "pool:other", choice: "lineage" } }] }))
      .toMatchObject({ ok: false, issues: [{ path: "build.features.0.from.ref" }] });
    expect(refused({ features: [{ ...answered.features[0], from: { ref: "species" } }] }))
      .toMatchObject({ ok: false, issues: [{ path: "build.features.0.from.choice" }] });
    expect(refused({ levels: [{ level: 1, classId: "wizard", spells: [0] }] })).toMatchObject({ ok: false, issues: [{ path: "build.levels.0.spells.0" }] });
    expect(refused({ species: { ...answered.species, choices: [{ key: "lineage", selections: [{ key: "", label: "High Elf" }] }] } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.species.choices.0.selections.0.key" }] });
    expect(refused({ background: { name: "Sage", choices: Array.from({ length: PC_LIMITS.entries + 1 }, (_, index) => ({ key: `c${index}`, selections: [] })) } }))
      .toMatchObject({ ok: false });
    // Linked, an origin carries its answers (`[]` when none) and a record its spells; typed, an origin has none to carry.
    expect(refused({ species: { name: "Elf", catalogId: 40 } })).toMatchObject({ ok: false, issues: [{ path: "build.species.choices" }] });
    expect(refused({ classes: [{ ...wizard, origin: { name: "Wizard", catalogId: 12 } }] })).toMatchObject({ ok: false, issues: [{ path: "build.classes.0.origin.choices" }] });
    expect(refused({ classes: [{ ...wizard, subclass: { name: "Evoker", catalogId: 13 } }] })).toMatchObject({ ok: false, issues: [{ path: "build.classes.0.subclass.choices" }] });
    expect(refused({ levels: [{ level: 1, classId: "wizard", hp: { method: "max", value: 6 } }] })).toMatchObject({ ok: false, issues: [{ path: "build.levels.0.spells" }] });
    expect(refused({ background: { name: "Sage" } })).toMatchObject({ ok: true });
  });

  test("decodes a background's custom parts and refuses an unknown ability or skill", () => {
    const custom = { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }], skills: ["stealth"], tools: ["Lute"] };
    const ok = validatePcBuildSave({ ...save, build: { ...build, background: { name: "Lamplighter", custom } } });
    expect(ok).toMatchObject({ ok: true, value: { build: { background: { custom } } } });
    expect(validatePcBuildSave({ ...save, build: { ...build, background: { name: "Lamplighter", custom: { abilities: [{ ability: "luck", amount: 2 }] } } } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.background.custom.abilities.0.ability" }] });
    expect(validatePcBuildSave({ ...save, build: { ...build, background: { name: "Lamplighter", custom: { abilities: [{ ability: "str", amount: 3 }] } } } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.background.custom.abilities.0.amount" }] });
    expect(validatePcBuildSave({ ...save, build: { ...build, background: { name: "Lamplighter", custom: { skills: ["juggling"] } } } }))
      .toMatchObject({ ok: false, issues: [{ path: "build.background.custom.skills.0" }] });
  });

  test("keeps each Play choice by its entry key", () => {
    const playChoices = { actions: { "spell:book:shield": true, dagger: false }, limitedUses: { slots: false } };
    expect(validatePcBuildSave({ ...save, build: { ...build, playChoices } }))
      .toMatchObject({ ok: true, value: { build: { playChoices } } });
  });

  test.each([
    ["expectedRevision", { ...save, expectedRevision: undefined }],
    ["build.classes.0.hitDie", { ...save, build: { ...build, classes: [{ ...wizard, hitDie: 7 }] } }],
    ["build.classes.0.rules.subclassSpellcasting.slotsByLevel", { ...save, build: {
      ...build, classes: [{ ...wizard, rules: { subclassSpellcasting: { progression: "custom", preparation: "known" } } }],
    } }],
    ["build.classes.0.rules.spellcasting.multiclassWeight", { ...save, build: { ...build, classes: [{
      ...wizard, rules: { spellcasting: { progression: "custom", preparation: "known", slotsByLevel: [[1]], multiclassWeight: 100 } },
    }] } }],
    ["build.pools.0.scaling.table", { ...save, build: { ...build, pools: [{
      id: "ward", label: "Ward", source: { name: "Ward" }, capacity: 1, recovery: [], scaling: { kind: "table", by: "classLevel", table: [] },
    }] } }],
    ["build.pools.0.scaling.unlimitedFrom", { ...save, build: { ...build, pools: [{
      id: "ward", label: "Ward", source: { name: "Ward" }, capacity: 1, recovery: [],
      scaling: { kind: "table", by: "classLevel", table: [1], classId: "wizard", unlimitedFrom: 21 },
    }] } }],
    ["build.pools.0.scaling.sharers.0.table", { ...save, build: { ...build, pools: [{
      id: "ward", label: "Ward", source: { name: "Ward" }, capacity: 1, recovery: [],
      scaling: { kind: "table", by: "classLevel", table: [1], classId: "wizard", acrossClasses: true, sharers: [{ classId: "cleric" }] },
    }] } }],
    ["acquire.0.keys", { ...save, acquire: [{ optionId: 12 }] }],
    ["acquire.0.apply", { ...save, acquire: [{ optionId: 12, keys: [], apply: { kind: "hitDie", hitDie: 20 } }] }],
    ["build.classes.0.id", { ...save, build: { ...build, classes: [{ ...wizard, id: 17 }] } }],
    ["build.proficiencyOverride", { ...save, build: { ...build, proficiencyOverride: -500 } }],
    ["build.armor.manual", { ...save, build: { ...build, armor: { options: [], manual: -1_000_000_000 } } }],
    ["build.story.notes", { ...save, build: { ...build, story: { notes: "x".repeat(PC_LIMITS.text + 1) } } }],
    ["build.training.tools", { ...save, build: {
      ...build, training: { ...build.training, tools: Array<string>(PC_LIMITS.entries + 1).fill("Thieves' Tools") },
    } }],
    ["build.skills.arcana.rank", { ...save, build: { ...build, skills: { arcana: { rank: "double" } } } }],
    ["build.pools.0.recovery.0.on", { ...save, build: {
      ...build, pools: [{ id: "ward", label: "Ward", source: { name: "Ward" }, capacity: 1, recovery: [{ kind: "all", on: "dawn" }] }],
    } }],
    ["build.features.0.choices.0.selections.0.weight", { ...save, build: { ...build, features: [{
      id: "acolyte", name: "Acolyte", source: { name: "Acolyte" }, category: "background", paragraphs: [],
      choices: [{ key: "scores", distribution: [2, 1], selections: [{ key: "int", label: "Int", weight: 0 }] }],
    }] } }],
    ["build.playChoices.actions.dagger", { ...save, build: { ...build, playChoices: { actions: { dagger: "yes" } } } }],
    ["build.playChoices.limitedUses", { ...save, build: { ...build, playChoices: {
      limitedUses: Object.fromEntries(Array.from({ length: PC_LIMITS.entries + 1 }, (_, at) => [`pool-${at}`, true])),
    } } }],
  ] as const)("reports malformed build data at %s", (path, body) => {
    expect(validatePcBuildSave(body)).toMatchObject({ ok: false, issues: [{ path }] });
  });

  test.each([
    { kind: "rest", expected, rest: { kind: "long", completed: false, completedShortRest: {
      hitDice: [{ poolId: "hd:wizard", roll: 6 }], recoveries: [{ poolId: "ward", amount: 1, conditionMet: true }],
    } } },
    { kind: "rest", expected, rest: { kind: "long", completed: true, dawn: true } },
    { kind: "cast", expected, sourceId: "book", spellId: "spell", payment: { kind: "slot", poolId: "slot:2" } },
    { kind: "setCharges", expected: { inventory: 5 }, rowId: "r-copy", current: 0 },
    { kind: "grantLevel", expected: { play: 2 }, level: 3 },
    { kind: "refreshOrigin", expected: { build: 2 }, originRef: "class:a:b", keys: ["12:feature:4"], acquire: [{ optionId: 4, classId: "b", keys: ["4:feature:5"] }] },
    { kind: "settleMaxHp", expected: { build: 2, play: 3 } },
  ])("accepts a complete $kind command with its revisions", body => {
    expect(validatePcSheetCommand(body)).toEqual({ ok: true, value: body });
  });

  test.each([
    ["kind", { kind: "constructor", expected }],
    ["expected", { kind: "setHp", hp: 1 }],
    ["expected.build", { kind: "setHp", hp: 1, expected: { play: 0 } }],
    ["expected.inventory", { kind: "setCharges", rowId: "r-copy", current: 1, expected: { inventory: "1" } }],
    ["rest.kind", { kind: "rest", expected, rest: { kind: "nap", completed: true } }],
    ["rest.hitDice.0.roll", { kind: "rest", expected, rest: {
      kind: "short", completed: true, hitDice: [{ poolId: "hd:wizard", roll: 21 }],
    } }],
    ["conditions.0.id", { kind: "setConditions", expected, conditions: [{ id: 7, name: "Mage Armor" }] }],
    ["conditions.0.expiresOn", { kind: "setConditions", expected, conditions: [{ id: "x", name: "Mage Armor", expiresOn: "nap" }] }],
    ["payment.kind", { kind: "cast", expected, sourceId: "book", spellId: "spell", payment: { kind: "barter" } }],
    ["poolId", { kind: "spendPool", expected, poolId: "slot:10", amount: 1 }],
    ["rowId", { kind: "setCharges", expected, rowId: 7, current: 0 }],
    ["originRef", { kind: "refreshOrigin", expected, originRef: "item:wizard" }],
    ["acquire.0.optionId", { kind: "refreshOrigin", expected, originRef: "species", acquire: [{ keys: [] }] }],
    ["coin", { kind: "addCoin", expected, coin: "silver", amount: 1 }],
    ["expected.play", { kind: "settleMaxHp", expected: { build: 0 } }],
    ["expected.build", { kind: "settleMaxHp", expected: { play: 0 } }],
    ["hp", { kind: "settleMaxHp", expected, hp: 37 }],
  ] as const)("reports malformed commands at %s", (path, body) => {
    expect(validatePcSheetCommand(body)).toMatchObject({ ok: false, issues: [{ path }] });
  });
});
