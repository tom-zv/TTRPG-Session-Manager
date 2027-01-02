import { pcBranchedMark } from "shared/domain/encounters/dnd5e/pcBranchMarks.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcChangeMark } from "shared/domain/encounters/dnd5e/pcVitals.js";
import type { PcCatalogBranch } from "./types.js";
import { describe, expect, test } from "vitest";
import { validatePcCatalogOption } from "./validation.js";

const resource = {
  key: "runes", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2, bonusByClassLevel: [0, 1] }, recovery: [{ on: "long", kind: "all" }],
};
const spellcasting = { ability: "wis", progression: "half", preparation: "prepared", countByLevel: [2, 3, 4] };
const option = (metadata: object) => ({ kind: "class", name: "Runeguard", description: "A rune-marked warrior.", metadata });

describe("PC catalog class rules", () => {
  test("an accepted formula ID always resolves to the same armor and shield rules as the option", () => {
    const monk = {
      id: "formula:monk", label: "Unarmored Defense (Monk)", base: 10, abilities: ["dex", "wis"], armor: "none", shield: "forbidden",
    };
    const body = option({ armorFormulas: [monk], hitPointBonus: { by: "class", amount: 1 }, changes: [{ row: { kind: "add", to: "ac", amount: 1, needs: "armor" } }] });
    expect(validatePcCatalogOption(body)).toEqual({ ok: true, value: body });
    for (const change of [{ id: "unknown" }, { shield: "allowed" }, { abilities: ["dex", "con"] }, { base: 12 }]) {
      expect(validatePcCatalogOption(option({ armorFormulas: [{ ...monk, ...change }] }))).toMatchObject({ ok: false });
    }
    expect(validatePcCatalogOption(option({ armorFormulas: [monk, monk] }))).toMatchObject({ ok: false });
    expect(validatePcCatalogOption(option({ hitPointBonus: { by: "level", amount: -1 } }))).toMatchObject({ ok: false });
    // A Tortle stored before its definition was corrected can still be edited.
    const tortle = { id: "formula:tortle", label: "Natural Armor (Tortle)", base: 17, abilities: [], shield: "allowed" };
    expect(validatePcCatalogOption(option({ armorFormulas: [{ ...tortle, armor: "cannotWear" }] }))).toMatchObject({ ok: true });
    expect(validatePcCatalogOption(option({ armorFormulas: [{ ...tortle, armor: "none" }] }))).toMatchObject({ ok: false });
    expect(validatePcCatalogOption(option({ changes: [{ row: { kind: "add", to: "ac", amount: 1, needs: "shield" } }] }))).toMatchObject({ ok: false });
  });

  test("a casting ability and an attack bonus of one answer name a declared alternative", () => {
    const groups = [{ id: "role", label: "Role", alternatives: [{ id: "mage", label: "Mage" }, { id: "healer", label: "Healer" }] }];
    const body = (alternativeId: string) => {
      const branch = { groupId: "role", alternativeId };
      return [option({ groups, spellcasting: { progression: "half", preparation: "known", abilityBranches: [{ ability: "int", branch }] } }),
        option({ groups, changes: [{ row: { kind: "add", to: "attack", amount: 2 }, branch }] })];
    };
    for (const declared of body("mage")) expect(validatePcCatalogOption(declared)).toEqual({ ok: true, value: declared });
    for (const unknown of body("bard")) expect(validatePcCatalogOption(unknown)).toMatchObject({ ok: false });
  });

  test("species size changes start at level one and have unambiguous thresholds", () => {
    const small = { size: "small", level: 1 }, medium = { size: "medium", level: 5 };
    const species = (sizeByLevel: object[]) => ({ ...option({ sizeByLevel }), kind: "species" });
    const body = species([small, medium]);
    expect(validatePcCatalogOption(body)).toEqual({ ok: true, value: body });
    for (const entries of [[medium], [small, medium, medium], [small, { ...medium, size: "big" }]]) {
      expect(validatePcCatalogOption(species(entries))).toMatchObject({ ok: false });
    }
  });

  test("accepts an authored class with spellcasting, resources and any Hit Die", () => {
    const body = option({ hitDie: { count: 1, faces: 4 }, primaryAbilities: ["str"], spellcasting, resources: [resource] });
    expect(validatePcCatalogOption(body)).toEqual({ ok: true, value: body });
  });

  test.each([
    ["metadata.hitDie.faces", { hitDie: { count: 1, faces: 7 } }],
    ["metadata.spellcasting.countByLevel", { spellcasting: { ...spellcasting, countByLevel: [] } }],
    ["metadata.spellcasting.countByLevel", { spellcasting: { ...spellcasting, countByLevel: Array<number>(21).fill(1) } }],
    ["metadata.spellcasting.cantripsByLevel.1", { spellcasting: { ...spellcasting, cantripsByLevel: [2, -1] } }],
    ["metadata.spellcasting.slotsByLevel", { spellcasting: { ...spellcasting, progression: "custom" } }],
    ["metadata.spellcasting.slotsByLevel.0", { spellcasting: { ...spellcasting, slotsByLevel: [Array<number>(10).fill(1)] } }],
    ["metadata.spellcasting.multiclassWeight", { spellcasting: { ...spellcasting, progression: "custom", slotsByLevel: [[1]], multiclassWeight: 1.5 } }],
    ["metadata.resources.0.capacity.bonusByClassLevel.0", { resources: [{ ...resource, capacity: { ...resource.capacity, bonusByClassLevel: [1.5] } }] }],
    ["metadata.resources.0.capacity.table.0", { resources: [{ ...resource, capacity: { kind: "table", by: "classLevel", table: [1.5] } }] }],
    ["metadata.resources.0.recovery.0.kind", { resources: [{ ...resource, recovery: [{ on: "long", kind: "some" }] }] }],
    ["metadata.resources.1.key", { resources: [resource, { ...resource, label: "Other" }] }],
  ])("reports malformed rules at %s", (path, metadata) => {
    expect(validatePcCatalogOption(option(metadata))).toMatchObject({ ok: false, issues: [{ path }] });
  });
});

describe("PC catalog equipment suggestions", () => {
  const gear = (equipmentSuggestions: unknown[], list = "equipmentSuggestions") =>
    ({ kind: "background", name: "Entertainer", description: "A performer.", metadata: { [list]: equipmentSuggestions } });

  test("takes item links and text entries that name no item, side by side", () => {
    const body = gear([{ kind: "text", label: "Musical instrument", group: "A" }, { name: "Costume", source: "XPHB", quantity: 2, group: "A" },
      { kind: "text", label: "11 GP", group: "A" }, { kind: "text", label: "sticks of incense", quantity: 5 }]);
    expect(validatePcCatalogOption(body)).toEqual({ ok: true, value: body });
  });

  test.each([
    ["an item link without its source", [{ name: "Costume" }], "metadata.equipmentSuggestions.0.source"],
    ["a text entry that also names an item", [{ kind: "text", label: "Costume", name: "Costume", source: "XPHB" }], "metadata.equipmentSuggestions.0.name"],
    ["a text entry without text", [{ kind: "text", label: " " }], "metadata.equipmentSuggestions.0.label"],
    ["an unknown entry kind", [{ kind: "coins", label: "11 GP" }], "metadata.equipmentSuggestions.0.kind"],
  ])("refuses %s", (_case, entries, path) => {
    expect(validatePcCatalogOption(gear(entries))).toMatchObject({ ok: false, issues: [{ path }] });
  });

  test("a spell suggestion still names a spell: text is equipment only", () => {
    expect(validatePcCatalogOption(gear([{ kind: "text", label: "Any cantrip" }], "spellSuggestions")))
      .toMatchObject({ ok: false, issues: [{ path: "metadata.spellSuggestions.0.kind" }] });
  });
});

describe("catalog effect eligibility", () => {
  const tool = { kind: "tool", value: "ink", label: "Ink", grantId: "scribe" };
  const offer = { category: "tool", value: "tool:pen", label: "Pen", eligibility: "untrained" };
  const training = { key: "lesson", label: "Lesson", kind: "proficiency", count: 1, values: [offer] };
  const substitute = { ...training, substituteFor: "scribe" };
  const body = (choice: object) => ({ ...option({ proficiencies: [tool] }), choices: [choice] });

  test("one quota may cover a skill and a tool, while a duplicate tool has its own eligible substitutes", () => {
    const input = { ...body(substitute), choices: [
      { ...training, count: 2, values: [offer, { category: "skill", value: "skill:arcana", label: "Arcana" }] },
      { ...substitute, key: "instead" },
      { ...training, kind: "expertise", key: "rank", values: [{ ...offer, rank: "expertise", eligibility: "proficient" }] },
    ] };
    expect(validatePcCatalogOption(input)).toEqual({ ok: true, value: input });
  });

  test("a substitute is compared with its primary by stable key, not by the raw string (02-R11)", () => {
    const smith = { kind: "tool", value: "smith's tools", label: "Smith's Tools", grantId: "scribe" };
    const relabelled = { ...substitute, values: [{ ...offer, value: "tool:smith-s-tools", label: "Smithing Kit" }] };
    expect(validatePcCatalogOption({ ...option({ proficiencies: [smith] }), choices: [relabelled] }).ok).toBe(false);
    expect(validatePcCatalogOption({ ...option({ proficiencies: [smith] }), choices: [substitute] }).ok).toBe(true);
  });

  test("a manual fallback keeps the class context it is asked in (02-R12)", () => {
    const fallback = { key: "starting-weapon-1-optional", label: "Firearms", kind: "manual", text: "Firearms.", training: { kind: "weapon", count: 1 }, context: "starting" };
    expect(validatePcCatalogOption({ ...option({}), choices: [fallback] }).ok).toBe(true);
    expect(validatePcCatalogOption({ ...option({}), choices: [{ ...fallback, context: "spellcasting" }] }).ok).toBe(false);
  });

  test.each([
    ["a changed destination with the old ID", { ...training, values: [{ ...offer, value: "save:cha" }] }],
    ["an untyped value added to a typed pool", { ...training, values: [offer, { value: "ink", label: "Ink" }] }],
    ["a nonexistent skill", { ...training, values: [{ category: "skill", value: "skill:pen", label: "Pen" }] }],
    ["a save outside the six abilities", { ...training, values: [{ category: "save", value: "save:luck", label: "Luck" }] }],
    ["a defense with rank", { ...training, values: [{ category: "immunities", value: "immunities:fire", label: "Fire", rank: "proficient" }] }],
    ["untrained Expertise", { ...training, values: [{ ...offer, rank: "expertise" }] }],
    ["an unknown prerequisite", { ...substitute, substituteFor: "missing" }],
    ["the same tool as its own substitute", { ...substitute, values: [{ ...offer, value: "tool:ink" }] }],
    // 02-R11: the primary's identity, whatever the label, and an unprefixed fixed value with punctuation.
    ["the same tool relabelled as its own substitute", { ...substitute, values: [{ ...offer, value: "tool:ink", label: "Inkwell" }] }],
    ["substitution across destinations", { ...substitute, values: [{ ...offer, category: "save", value: "save:cha" }] }],
    ["an arbitrary proficiency fallback", { key: "a", label: "A", kind: "manual", text: "A", training: { kind: "anything", count: 1 } }],
    ["a casting ability also granting a save", { ...training, kind: "ability", context: "spellcasting", linkedSave: "untrained", values: [{ value: "wis", label: "Wisdom" }] }],
    ["a missing alternative", { ...training, branch: { groupId: "path", alternativeId: "lost" } }],
  ])("refuses %s", (_case, choice) => expect(validatePcCatalogOption(body(choice)).ok).toBe(false));
});

describe("catalog effect limits and packages", () => {
  const group = { id: "rites", label: "Rites", ability: "cha" };
  const daily = { uses: 1, per: "group", recovery: "long" };
  const spell = { name: "Light", source: "TST", mode: "innate", spellGrant: { groupId: "rites", daily } };
  const unlock = { level: 11, spellLevel: 6, count: 1 };
  const alternative = { id: "a", label: "A" };

  test("casting terms close off extra payments and require a bounded price or allowance", () => {
    const resource = { kind: "resource", resourceKey: "sorcery-points", amount: 3 };
    const limited = { kind: "limited", recovery: "long", per: "spell", capacity: { kind: "ability", ability: "int" } };
    const valid = (terms: unknown, fields = {}, mode = "innate") => validatePcCatalogOption(option({
      spellGroups: [group], spellSuggestions: [{ ...spell, mode, spellGrant: { groupId: group.id, terms, withSlot: false, ...fields } }],
    })).ok;
    for (const terms of [resource, limited, { kind: "ritual" }, { kind: "chain" }, { kind: "atWill" }]) expect(valid(terms)).toBe(true);
    expect(valid({ ...limited, capacity: { kind: "proficiency" } }, { withSlot: true }, "prepared")).toBe(true);
    for (const terms of [
      { ...resource, amount: 0 }, { ...resource, amount: 1.5 }, { ...resource, resourceKey: "ki" },
      { ...resource, poolId: "my-points" }, { ...limited, capacity: { kind: "fixed", uses: 101 } },
      { ...limited, per: "group" }, { ...limited, bucketId: "shared" }, { kind: "chain", amount: 1 },
    ]) expect(valid(terms)).toBe(false);
    expect(valid(limited, { daily })).toBe(false);
    expect(valid(limited, { withSlot: undefined })).toBe(false);
    expect(valid(limited, {}, "expanded")).toBe(false);
    expect(valid(resource, { withSlot: true })).toBe(false);
    expect(valid({ kind: "ritual" }, {}, "prepared")).toBe(false);
    expect(valid(limited, { castLevel: 2 })).toBe(true);
    // A Pact Magic slot goes with a use of the spell's own, and only that.
    const pact = { kind: "pactSlot" };
    expect(valid(pact, { daily: { ...daily, per: "spell" } })).toBe(true);
    for (const fields of [{}, { daily }, { daily: { ...daily, per: "spell" }, withSlot: true }]) expect(valid(pact, fields)).toBe(false);
    // Only a class's resource may follow a class without a level.
    expect([resource, limited].map(terms => valid(terms, { levelBasis: "classLevel" }))).toEqual([true, false]);
    for (const castLevel of [0, 10, 1.5]) expect(valid(limited, { castLevel })).toBe(false);
  });

  test("a package casts with one casting ability of its branch, or with the option's own unbranched single increase", () => {
    const values = [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }];
    const branch = { groupId: "path", alternativeId: "a" };
    const valid = (choice: object, own: object = {}) => validatePcCatalogOption({
      ...option({ groups: [{ id: "path", label: "Path", alternatives: [alternative, { id: "b", label: "B" }] }], spellGroups: [{ id: "rites", label: "Rites", abilityChoiceKey: "raise", ...own }] }),
      choices: [{ kind: "ability", key: "raise", label: "Raise", count: 1, values, ...choice }],
    }).ok;
    expect(valid({ amount: 1 })).toBe(true);
    expect(valid({ amount: 1 }, { branch })).toBe(true);
    expect(valid({ context: "spellcasting" })).toBe(true);
    expect(valid({ context: "spellcasting" }, { branch })).toBe(false);
    expect(valid({ amount: 1, branch }, { branch })).toBe(false);
    expect(valid({ amount: 1, count: 2 })).toBe(false);
    expect(valid({ amount: 1 }, { ability: "cha" })).toBe(false);
    expect(valid({ context: "spellcasting" }, { ability: "cha" })).toBe(false);
    // An invocation keeps its class's ability beside the question it asks outside the class.
    expect(valid({ context: "spellcasting", key: "invocation-ability" }, { ability: "cha", abilityChoiceKey: "invocation-ability" })).toBe(true);
  });

  test("fixed spells and picks sharing a bucket agree on capacity and recovery", () => {
    const terms = { kind: "limited", recovery: "short", per: "group", bucketId: "spirits", capacity: { kind: "fixed", uses: 1 } };
    const spellGrant = { groupId: group.id, terms, withSlot: false };
    const valid = (payment: unknown) => validatePcCatalogOption({
      ...option({ spellGroups: [group], spellSuggestions: [{ ...spell, spellGrant }] }),
      choices: [{ kind: "spell", key: "pick", label: "Choose", count: 1, filter: { levels: [1] }, mode: "innate",
        spellGrant: { ...spellGrant, terms: payment } }],
    }).ok;
    expect(valid(terms)).toBe(true);
    expect(valid({ ...terms, recovery: "long" })).toBe(false);
    expect(valid({ ...terms, capacity: { kind: "proficiency" } })).toBe(false);
    expect(valid({ kind: "limited", per: "spell", recovery: "short", capacity: terms.capacity })).toBe(false);
  });

  test("list expansions need a real group and a list, while slot gates require a spell rank", () => {
    const list = { groupId: group.id, sources: ["EGW"] };
    const grant = { ...spell, level: 9, spellGrant: { ...spell.spellGrant, levelBasis: "slotLevel" } };
    const valid = (entry: unknown, suggestion = grant) => validatePcCatalogOption(option({
      spellGroups: [group], spellLists: [entry], spellSuggestions: [suggestion],
    })).ok;
    expect(valid(list)).toBe(true);
    expect(valid({ ...list, groupId: "missing" })).toBe(false);
    expect(valid({ groupId: group.id, levels: [1] })).toBe(false);
    expect(valid(list, { ...grant, level: 10 })).toBe(false);
  });

  test("a spell pick must agree with a suggestion's shared count only on the same daily list", () => {
    const suggestion = { ...spell, level: 3, spellGrant: { ...spell.spellGrant, levelBasis: "characterLevel" } };
    const pick = {
      kind: "spell", key: "pick", label: "Choose a spell", count: 1, filter: { levels: [1] }, mode: "innate", level: 3,
      spellGrant: { ...suggestion.spellGrant, daily: { ...daily, uses: 2 } },
    };
    const validate = (choice: object) => validatePcCatalogOption({
      ...option({ spellGroups: [group], spellSuggestions: [suggestion] }), choices: [choice],
    });
    expect(validate(pick)).toMatchObject({ ok: false, issues: [{ path: "choices.0.spellGrant" }] });
    expect(validate({ ...pick, level: 5 }).ok).toBe(true);
    expect(validate({ ...pick, mode: "prepared" }).ok).toBe(true);
    expect(validate({ ...pick, spellGrant: { ...pick.spellGrant, levelBasis: "classLevel" } }).ok).toBe(true);
    expect(validate({ ...pick, level: undefined, spellGrant: { groupId: group.id, daily: pick.spellGrant.daily } }).ok).toBe(true);
  });

  const forms = { id: "form", label: "Form", alternatives: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
  const of = (alternativeId: string) => ({ groupId: "form", alternativeId });

  test("a change is short enough for a sheet together with the answer that it belongs to", () => {
    const row = (length: number) => ({ kind: "add" as const, to: "damage" as const, amount: { by: "classLevel" as const, steps: Array.from({ length: 14 }, (_, at): [number, { count: number; sides: number }] => [at + 1, { count: 1, sides: 6 }]) }, when: "x".repeat(length) });
    const fits = (length: number, branch?: PcCatalogBranch) => {
      const result = validatePcCatalogOption(option({ groups: [forms], changes: [{ row: row(length), ...(branch && { branch }) }] }));
      const kept = pcBranchedMark(pcChangeMark(row(length)), branch).length <= PC_LIMITS.label;
      return [result.ok, kept];
    };
    const free = PC_LIMITS.label - pcChangeMark(row(0)).length - 1, ending = pcBranchedMark("", of("a")).length;
    const most = Math.min(free, 99);
    expect([fits(most), fits(free - ending - 1, of("a")), fits(free - ending + 3, of("a")), fits(most, of("a"))]).toEqual([[true, true], [true, true], [false, false], [false, false]]);
  });

  const uses = { key: "spit", label: "Spit", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] } as const;
  test("an alternative can give a speed, a sense, an armor bonus, an unarmed rule or nothing on the sheet", () => {
    expect(validatePcCatalogOption(option({
      groups: [{ ...forms, distinct: true, alternatives: [...forms.alternatives, { id: "c", label: "C", textOnly: true }] }],
      speeds: { fly: 30 }, speedBranches: { fly: of("a") }, walkingSpeeds: [{ mode: "climb", branch: of("a") }, { mode: "climb", branch: of("b") }],
      senseEffects: [{ sense: "darkvision", mode: "add", distance: 60, branch: of("b") }],
      changes: [{ row: { kind: "add", to: "ac", amount: 1 }, branch: of("a") }], unarmedRules: ["bite6"], unarmedBranches: { bite6: of("b") },
      resources: [{ ...uses, branch: of("b") }],
    }))).toMatchObject({ ok: true });
    expect(validatePcCatalogOption(option({ groups: [forms, { ...forms, id: "later", level: 5, except: forms.id }] }))).toMatchObject({ ok: true });
    const listed = { ...forms, list: "plan", allowances: [{ text: "You can replace it." }], alternatives: forms.alternatives.map(entry => ({ ...entry, textOnly: true, level: 6 })) };
    expect(validatePcCatalogOption(option({ groups: ["plan-1", "plan-2"].map(id => ({ ...listed, id })) }))).toMatchObject({ ok: true });
  });

  test.each([
    ["repeated group", { spellGroups: [group, group] }],
    ["repeated alternative", { groups: [{ id: "path", label: "Path", alternatives: [alternative, alternative] }] }],
    ["a cast outside its group", { spellSuggestions: [spell] }],
    ["two abilities for a package", { spellGroups: [{ ...group, abilityChoiceKey: "pick" }] }],
    ["shared casts with conflicting counts", { spellGroups: [group], spellSuggestions: [
      spell, { ...spell, name: "Shield", spellGrant: { groupId: "rites", daily: { ...daily, uses: 2 } } },
    ] }],
    ["a free cast for a list expansion", { spellGroups: [group], spellSuggestions: [{ ...spell, mode: "expanded" }] }],
    ["a duplicate unlock", { spellcasting: { ...spellcasting, fixedUnlocks: [unlock, unlock] } }],
    ["a tenth-level spell", { spellcasting: { ...spellcasting, fixedUnlocks: [{ ...unlock, spellLevel: 10 }] } }],
    ["21 levels of book additions", { spellcasting: { ...spellcasting, bookByLevel: Array<number>(21).fill(2) } }],
    ["a negative book count", { spellcasting: { ...spellcasting, bookByLevel: [6, -1] } }],
    ["a missing book table", { spellcasting: { ...spellcasting, allowLowerBookLevels: true } }],
    ["a fixed and relative speed together", { speeds: { fly: 30 }, walkingSpeeds: [{ mode: "fly" }] }],
    ["a branched speed the option does not give", { groups: [forms], speedBranches: { fly: of("a") } }],
    ["a branched walking speed", { groups: [forms], speeds: { walk: 30 }, speedBranches: { walk: of("a") } }],
    ["a speed of an alternative nobody declares", { groups: [forms], speeds: { fly: 30 }, speedBranches: { fly: of("c") } }],
    ["a relative speed of an alternative nobody declares", { groups: [forms], walkingSpeeds: [{ mode: "climb", branch: of("c") }] }],
    ["a sense of an alternative nobody declares", { groups: [forms], senseEffects: [{ sense: "darkvision", mode: "add", distance: 60, branch: of("c") }] }],
    ["an armor bonus of an alternative nobody declares", { groups: [forms], changes: [{ row: { kind: "add", to: "ac", amount: 1 }, branch: of("c") }] }],
    ["uses of an alternative nobody declares", { groups: [forms], resources: [{ ...uses, branch: of("c") }] }],
    ["a group sharing the list of one nobody declares", { groups: [{ ...forms, except: "earlier" }] }],
    ["a group sharing its own list", { groups: [{ ...forms, except: forms.id }] }],
    ["a group not named after its list", { groups: [{ ...forms, list: "plan" }] }],
    ["a group turned off by its own answer", { groups: [{ ...forms, unless: { groupId: forms.id, alternativeId: forms.alternatives[0]!.id } }] }],
    ["a group turned off by an answer nobody declares", { groups: [forms, { ...forms, id: "later", unless: { groupId: forms.id, alternativeId: "nothing" } }] }],
    ["a branched unarmed rule it does not give", { groups: [forms], unarmedBranches: { bite6: of("a") } }],
    ["one relative speed from an alternative and always", { groups: [forms], walkingSpeeds: [{ mode: "climb" }, { mode: "climb", branch: of("a") }] }],
    ["an armor rule on a speed it does not give", { speeds: { walk: 30 }, speedRestrictions: [{ mode: "fly", restriction: "noHeavyArmor" }] }],
    ["a bonus naming one speed twice", { speedBonus: { amount: 10, modes: ["walk", "walk"] } }],
    ["a weapon rule nobody knows", { weaponRules: ["parry"] }],
    ["a weapon rule named twice", { weaponRules: ["monk2024", "monk2024"] }],
    ["an unarmed rule nobody knows", { unarmedRules: ["kick"] }],
    ["an unarmed rule named twice", { unarmedRules: ["bite6", "bite6"] }],
    ["an overlong movement table", { unarmoredMovementByLevel: Array<number>(21).fill(10) }],
    ["a table column without all its levels", { tableColumns: [{ label: "Rage Damage", cells: Array<string>(19).fill("+2") }] }],
    ["a table column with an endless cell", { tableColumns: [{ label: "Rage Damage", cells: Array<string>(20).fill("+2".repeat(40)) }] }],
    ["a flat bonus without its number", { changes: [{ row: { kind: "add", to: "save" } }] }],
    ["a rule name its mark could not carry", { changes: [{ row: { kind: "add", to: "save", amount: 1, rule: "a|b" } }] }],
    ["a bonus to no known number", { changes: [{ row: { kind: "add", to: "save", amount: 1, only: { abilities: ["luck"] } } }] }],
    ["a spell with an equipment pack", { spellSuggestions: [{ name: "Light", source: "TST", pack: 0 }] }],
    ["a duplicated grant ID", { defenses: ["fire", "cold"].map(value => ({ category: "resistances", value, grantId: "element" })) }],
    ["a named save grant on a nonexistent ability", { proficiencies: [{ kind: "save", value: "luck", label: "Luck", grantId: "lucky" }] }],
    ["fixed language Expertise", { proficiencies: [{ kind: "language", value: "orc", label: "Orc", rank: "expertise" }] }],
  ])("refuses %s", (_case, metadata) => expect(validatePcCatalogOption(option(metadata)).ok).toBe(false));
});

describe("catalog feature dice and awards", () => {
  const weapon = { value: "weapon:longsword", label: "Longsword" };
  const mastery = { kind: "proficiency", mastery: true, key: "mastery", label: "Mastery", count: 1, values: [weapon] };
  const filter = { schools: ["divination"], levels: [1, 2], classes: ["Wizard"] };
  const book = { kind: "spell", destination: "book", key: "savant", label: "Savant", count: 2, level: 3, filter };
  const accepts = (kind: string, choice: object) => validatePcCatalogOption({ ...option({}), kind, choices: [choice] }).ok;

  test("feature dice use one bounded count and die per class level", () => {
    const die = { count: 1, faces: 6 };
    const valid = (featureDice: unknown) => validatePcCatalogOption({ ...option({ featureDice }), kind: "classFeature" }).ok;
    expect(valid(Array(20).fill({ count: 20, faces: 12 }))).toBe(true);
    for (const scale of [[], Array(21).fill(die), [null], [die, { faces: 6 }], [{ ...die, level: 1 }],
      [{ ...die, faces: 7 }], ...[0, 1.5, 21].map(count => [{ ...die, count }])]) {
      expect(valid(scale)).toBe(false);
    }
  });

  test("attacks per action are bounded counts, one per class level", () => {
    const valid = (metadata: object) => validatePcCatalogOption({ ...option(metadata), kind: "classFeature" }).ok;
    expect([valid({ attacksByLevel: [1, 1, 1, 1, 2] }), valid({ pactWeaponAttacks: 3 })]).toEqual([true, true]);
    for (const attacksByLevel of [[], [0], [11], [1.5], ["2"], Array(21).fill(2)]) expect(valid({ attacksByLevel })).toBe(false);
    for (const pactWeaponAttacks of [0, 11, "2", [2]]) expect(valid({ pactWeaponAttacks })).toBe(false);
  });

  test("a slot conversion is one resource with one to nine bounded prices", () => {
    const rule = { resourceKey: "sorcery-points", slot: "create", costs: [{ points: 2, level: 2 }, { points: 3 }] };
    const valid = (change: object) => validatePcCatalogOption({ ...option({ slotConversion: { ...rule, ...change } }), kind: "classFeature" }).ok;
    expect(valid({})).toBe(true);
    expect(valid({ slot: "recover" })).toBe(true);
    expect([valid({ takes: { slot: "bonus" } }), valid({ takes: { points: "free" } })]).toEqual([true, false]);
    for (const change of [{ slot: "make" }, { resourceKey: "" }, { costs: [] }, { costs: Array(10).fill({ points: 2 }) }, { costs: [{ points: 0 }] },
      { costs: [{ points: 100 }] }, { costs: [{ points: 2, level: 21 }] }, { costs: [{ level: 2 }] }, { extra: 1 }]) expect(valid(change)).toBe(false);
  });

  test("what gives a use back is one slot, a Pact Magic slot or bounded points", () => {
    const valid = (price: object, more: object = {}) => validatePcCatalogOption({ ...option({ useRestores: [{ resourceKey: "song", price, ...more }] }), kind: "classFeature" }).ok;
    for (const price of [{ kind: "slot", level: 3 }, { kind: "slot", level: 5, exact: true }, { kind: "pact" }, { kind: "points", resourceKey: "sorcery-points", amount: 5 }]) {
      expect([valid(price), valid(price, { again: true }), valid({ ...price, extra: 1 }), valid(price, { again: false })]).toEqual([true, true, false, false]);
    }
    expect([valid({ kind: "pact" }, { again: true, takes: "action" }), valid({ kind: "pact" }, { again: true, takes: "minute" }), valid({ kind: "pact" }, { during: true }), valid({ kind: "pact" }, { during: false })]).toEqual([true, false, true, false]);
    for (const price of [{ kind: "slot" }, { kind: "slot", level: 10 }, { kind: "pact", level: 3 }, { kind: "points", amount: 5 }, { kind: "points", resourceKey: "a", amount: 0 }, { kind: "gold" }, {}]) expect(valid(price)).toBe(false);
  });

  test("only classes, subclasses and feats offer distinct weapon kinds without training", () => {
    for (const kind of ["class", "subclass", "feat"]) expect(accepts(kind, mastery)).toBe(true);
    for (const kind of ["species", "lineage", "background", "classFeature", "subclassFeature", "optionalFeature"]) {
      expect(accepts(kind, mastery)).toBe(false);
    }
    for (const change of [{ mastery: false }, { kind: "skill" }, { kind: "ability" }, { linkedSave: "any" },
      { amount: 1 }, { context: "starting" }, { key: "m".repeat(129) }, { count: 2 }, { values: [weapon, weapon] }]) {
      expect(accepts("class", { ...mastery, ...change })).toBe(false);
    }
    for (const change of [{ value: "tool:longsword" }, { value: "weapon:" }, { value: "weapon:Longsword" },
      { category: "weapon" }, { rank: "proficient" }, { eligibility: "untrained" }, { item: { name: "Longsword" } }]) {
      expect(accepts("feat", { ...mastery, values: [{ ...weapon, ...change }] })).toBe(false);
    }
  });

  test("school awards are leveled subclass book additions separate from regular spell grants", () => {
    expect(accepts("subclass", book)).toBe(true);
    expect(accepts("feat", book)).toBe(false);
    for (const change of [{ level: undefined }, { key: "s".repeat(129) }, { count: 0 }, { count: 101 },
      { mode: "known" }, { destination: "prepared" }, { spellGrant: { groupId: "gift" } }]) {
      expect(accepts("subclass", { ...book, ...change })).toBe(false);
    }
    for (const change of [{ schools: [] }, { schools: ["Divination"] }, { schools: ["illusion", "illusion"] },
      { levels: undefined }, { levels: [0, 1] }, { levels: [3] }, { levels: [1, 1] }, { classes: ["Bard"] }, { known: true }]) {
      expect(accepts("subclass", { ...book, filter: { ...filter, ...change } })).toBe(false);
    }
  });
});
