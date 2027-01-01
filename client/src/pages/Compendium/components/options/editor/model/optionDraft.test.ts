import { describe, expect, test } from "vitest";
import type { PcCatalogOptionAuthoring } from "shared/DTO/pcCatalog/types.js";
import { validatePcCatalogOption } from "shared/DTO/pcCatalog/validation.js";
import { editToken } from "../../../sheetEditor/fieldSpec.js";
import { createSheetDraftReducer, createSheetDraftState } from "../../../sheetEditor/sheetDraft.js";
import { formatFactor, parseFactor } from "./fractions.js";
import { runeWarden } from "./optionDraft.fixtures.js";
import { blankOptionDraft, draftToInput, inputToDraft, knownInput, optionModes, type OptionDraft, type OptionModes } from "./optionDraft.js";
import { ABILITY_INCREASES, addRow, LEVEL, proficiencyTokens, ruleFields, spellcastingLens } from "./optionFields.js";
import { withoutDroppedOffers } from "./choices.js";
import { formulaTable, NUMBER_CELL, pasteCells, pastedCells, setCell, SLOTS_CELL } from "./progressionTable.js";

const draftOf = (input: PcCatalogOptionAuthoring) => {
  const draft = inputToDraft(input);
  return { draft, modes: optionModes(draft) };
};
const reduce = createSheetDraftReducer<OptionDraft, OptionModes>();

describe("option draft", () => {
  test("an untouched option writes back exactly its authoring copy", () => {
    expect(validatePcCatalogOption(runeWarden()).ok).toBe(true);
    expect(draftToInput(inputToDraft(runeWarden()))).toStrictEqual(runeWarden());
  });

  test("a title edit keeps feature dice, weapon mastery and school book awards in the validated body", () => {
    const inputs: PcCatalogOptionAuthoring[] = [
      { ...runeWarden(), kind: "classFeature", metadata: { featureDice: [{ count: 1, faces: 6 }, { count: 2, faces: 6 }], slotConversion: { resourceKey: "rune-power", slot: "create", costs: [{ points: 2, level: 2 }, { points: 3 }] } }, choices: [] },
      { ...runeWarden(), kind: "subclass", metadata: {}, choices: [
        { kind: "proficiency", key: "mastery", label: "Mastery", mastery: true, level: 3, count: 1,
          values: [{ value: "weapon:hand-crossbow", label: "Hand Crossbow" }] },
        { kind: "spell", key: "savant", label: "Savant", destination: "book", level: 3, count: 2,
          filter: { classes: ["Wizard"], schools: ["divination"], levels: [1, 2] } },
      ] },
    ];
    for (const input of inputs) {
      expect(draftToInput(inputToDraft(input))).toStrictEqual(input);
      const state = reduce(createSheetDraftState(draftOf(input)), { type: "commit", patch: { name: "Renamed" } });
      const edited = { ...input, name: "Renamed" };
      expect(validatePcCatalogOption(knownInput(state.draft))).toEqual({ ok: true, value: edited });
      expect(draftToInput(state.draft)).toStrictEqual(edited);
    }
  });

  test("a title edit keeps what a background does not print and the packages it leaves its feat", () => {
    const input: PcCatalogOptionAuthoring = { ...runeWarden(), kind: "background", metadata: { owes: ["abilities", "feat"], grantedPackages: ["cleric"] }, choices: [] };
    const state = reduce(createSheetDraftState(draftOf(input)), { type: "commit", patch: { name: "Renamed" } });
    expect(validatePcCatalogOption(knownInput(state.draft))).toEqual({ ok: true, value: { ...input, name: "Renamed" } });
  });

  test("a title edit keeps what each alternative of a group gives, and a cleared speed takes its alternative along", () => {
    const of = (alternativeId: string) => ({ groupId: "form", alternativeId });
    const input: PcCatalogOptionAuthoring = { ...runeWarden(), kind: "classFeature", choices: [], metadata: {
      groups: [{ id: "form", label: "Form", distinct: true, alternatives: [{ id: "eagle", label: "Eagle" }, { id: "claw", label: "Claw" }, { id: "wits", label: "Wits", textOnly: true }] },
        { id: "later", label: "Later form", level: 5, except: "form", alternatives: [{ id: "eagle", label: "Eagle" }, { id: "claw", label: "Claw" }] }],
      resources: [{ key: "spit", label: "Spit", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }], branch: of("claw") }],
      speeds: { fly: 40 }, speedBranches: { fly: of("eagle") }, walkingSpeeds: [{ mode: "climb", branch: of("claw") }],
      senseEffects: [{ mode: "add", sense: "darkvision", distance: 60, branch: of("eagle") }],
      changes: [{ row: { kind: "add", to: "ac", amount: 1, needs: "notHeavyArmor" }, branch: of("claw") }], unarmedRules: ["bite6"], unarmedBranches: { bite6: of("claw") },
    } };
    const state = reduce(createSheetDraftState(draftOf(input)), { type: "commit", patch: { name: "Renamed" } });
    expect(validatePcCatalogOption(knownInput(state.draft))).toEqual({ ok: true, value: { ...input, name: "Renamed" } });
    const cleared = draftToInput({ ...inputToDraft(input), speeds: {} });
    expect(cleared.metadata?.speedBranches).toBeUndefined();
    expect(validatePcCatalogOption(cleared).ok).toBe(true);
  });

  test("a prose edit keeps the same validated grants, package picks, guarded links and payment rules", () => {
    const original = runeWarden();
    const branch = { groupId: "rites", alternativeId: "book" };
    const input: PcCatalogOptionAuthoring = {
      ...original,
      kind: "lineage",
      metadata: {
        ...original.metadata,
        groups: [{ id: "rites", label: "Rite", alternatives: [{ id: "book", label: "Book" }, { id: "voice", label: "Voice" }] }],
        replacesParentGrants: ["parent-training"],
        abilityIncreases: [{ ability: "int", amount: 1, ceiling: 20, grantId: "mind", branch }],
        defenses: [{ category: "resistances", value: "fire", grantId: "ward", branch: { ...branch, alternativeId: "voice" } }],
        senseEffects: [{ mode: "add", sense: "darkvision", distance: 30 }, { mode: "absolute", sense: "blindsight", distance: 10, conditionNote: "In water" }],
        walkingSpeeds: [{ mode: "fly", restriction: "noMediumOrHeavyArmor" }],
        changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }], jackOfAllTrades: "skills", attunementLimit: 4, arcaneRecovery: true,
        mediumArmorDexterity: 3, speeds: { swim: 30 }, speedRestrictions: [{ mode: "swim", restriction: "noHeavyArmor" }],
        speedBonus: { amount: 10, modes: ["walk", "climb"], when: "noHeavyArmor" }, weaponRules: ["monk2024"], unarmedRules: ["monk2024"], monkRule: "martialArts", fighterUse: "enemy",
        featureValues: [{ kind: "dc", label: "Breath Weapon", abilities: ["con"] }], attacksByLevel: [1, 1, 1, 1, 2], pactWeaponAttacks: 2, unarmoredMovementByLevel: [0, 10], consumes: [{ resourceKey: "rune-power", amount: 2 }],
        spellcasting: { ...original.metadata.spellcasting!, bookByLevel: [6, 2], allowLowerBookLevels: true, fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }] },
        equipmentSuggestions: [
          { name: "Book", source: "TST", displayName: "Book of Prayers", group: "A", pack: 0 },
          { kind: "text", label: "Gold", rollLabel: "2d6 GP", group: "A", pack: 1 },
        ],
        spellGroups: [{ id: "magic", label: "Book magic", abilityChoiceKey: "casting", branch }],
        spellSuggestions: [
          { name: "Light", source: "TST", mode: "known", spellGrant: { groupId: "magic" } },
          { name: "Augury", source: "TST", mode: "innate", spellGrant: { groupId: "magic", withSlot: false,
            terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, per: "group", bucketId: "spirits", recovery: "short" } } },
        ],
      },
      choices: [
        ...original.choices,
        { kind: "ability", key: "casting", label: "Casting", context: "spellcasting", count: 1, values: [{ value: "int", label: "Intelligence" }], branch },
        { kind: "spell", key: "mark", label: "Mark", mode: "prepared", count: 1, filter: { levels: [1] }, branch,
          spellGrant: { groupId: "magic", withSlot: true, castLevel: 3, terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, per: "spell", recovery: "short" } } },
        { kind: "spell", key: "gift", label: "Gift", mode: "prepared", count: 1, filter: { levels: [1] }, level: 3,
          spellGrant: { groupId: "magic", levelBasis: "characterLevel", withSlot: true, castLevel: 2, daily: { uses: 1, per: "spell", recovery: "long" } } },
        { kind: "ability", key: "save", label: "Resolve", linkedSave: "untrained", count: 1, ceiling: 20, values: [{ value: "wis", label: "Wisdom" }] },
        { kind: "manual", key: "fallback", label: "Training", text: "Name one tool", training: { kind: "tool", count: 1 } },
      ],
    };
    const sections = [{ text: "Revised introduction." }, input.sections[1]];
    const state = reduce(createSheetDraftState(draftOf(input)), { type: "commit", patch: { sections } });
    const edited = { ...input, sections };
    expect(validatePcCatalogOption(knownInput(state.draft))).toEqual({ ok: true, value: edited });
    expect(draftToInput(state.draft)).toStrictEqual(edited);
  });

  test("clearing a speed drops the armor rule on it, so the option saves; the rule on another speed stays", () => {
    const stored = { ...runeWarden(), metadata: { speeds: { fly: 50, climb: 20 }, speedRestrictions: [
      { mode: "fly" as const, restriction: "noMediumOrHeavyArmor" as const }, { mode: "climb" as const, restriction: "noHeavyArmor" as const },
    ] } };
    const cleared = (speeds?: Record<string, number>) => {
      const { draft } = reduce(createSheetDraftState(draftOf(stored)), { type: "commit", patch: { speeds } });
      expect(validatePcCatalogOption(knownInput(draft))).toMatchObject({ ok: true });
      return draftToInput(draft).metadata;
    };
    expect(cleared({ climb: 20 })).toEqual({ speeds: { climb: 20 }, speedRestrictions: [{ mode: "climb", restriction: "noHeavyArmor" }] });
    expect(cleared(undefined)).toEqual({});
  });

  test("metadata the editor does not know survives an edit of another field", () => {
    const input = { ...runeWarden(), metadata: { ...runeWarden().metadata, futureRule: { dice: 2 } } };
    const state = reduce(createSheetDraftState(draftOf(input)), { type: "commit", patch: { name: "Renamed" } });
    expect(draftToInput(state.draft)).toStrictEqual({ ...input, name: "Renamed" });
  });

  test("added rows that stay blank are left out, and a title without text is kept for the validator", () => {
    const draft = blankOptionDraft("feat");
    const modes = optionModes(draft);
    expect(draftToInput({ ...draft, ...addRow("prerequisites", { text: " " }, draft, modes).patch })).not.toHaveProperty("prerequisites");
    expect(draftToInput({ ...draft, sections: [{ text: "" }, { title: "Lore", text: "" }] }).sections).toEqual([{ title: "Lore", text: "" }]);
  });

  test("clearing an optional number removes it from the body", () => {
    const { draft, modes } = draftOf(runeWarden());
    const parsed = LEVEL.parse("", draft, modes);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(draftToInput({ ...draft, ...parsed.patch })).not.toHaveProperty("level");
  });

  test("a spellcasting edit moves the older ability field into the block", () => {
    const draft: OptionDraft = { ...blankOptionDraft("feat"), spellcastingAbility: "cha" };
    const next = { ...draft, ...spellcastingLens.set({ progression: "none", preparation: "none" }, draft, optionModes(draft)) };
    expect(draftToInput(next).metadata).toEqual({ spellcasting: { progression: "none", preparation: "none", ability: "cha" } });
  });
});

describe("option rules by kind", () => {
  test("classes and features can provide dice, only features can opt into the cost", () => {
    for (const kind of ["class", "subclass", "optionalFeature", "classFeature", "subclassFeature"] as const) {
      const shown = ruleFields(blankOptionDraft(kind));
      expect(shown).toContain("resources");
      expect(shown.includes("consumes")).toBe(kind.endsWith("Feature"));
    }
    expect(ruleFields({ ...blankOptionDraft("feat"), consumes: [{ resourceKey: "ki", amount: 1 }] })).not.toContain("consumes");
  });

  test("a feat has no hit die, and a class has no size, unless the option already holds one", () => {
    expect(ruleFields(blankOptionDraft("feat"))).not.toContain("hitDie");
    expect(ruleFields(blankOptionDraft("class"))).toContain("hitDie");
    expect(ruleFields(blankOptionDraft("class"))).not.toContain("sizes");
    expect(ruleFields(inputToDraft(runeWarden()))).toContain("sizes");
  });

  test("editing one kind of proficiency keeps the other kinds' places and the untouched entries", () => {
    const { draft, modes } = draftOf(runeWarden());
    const armor = proficiencyTokens("startingProficiencies", "armor");
    const [light, tools, shields] = runeWarden().metadata.startingProficiencies ?? [];
    const apply = (index: number | null, text: string) => {
      const result = editToken(armor, draft, modes, index, text);
      if (!result.ok) throw new Error(result.message);
      return result.patch.startingProficiencies;
    };
    expect(apply(0, "")).toEqual([tools, shields]);
    expect(apply(0, "Heavy Armor")).toEqual([{ kind: "armor", value: "heavy armor", label: "Heavy Armor" }, tools, shields]);
    expect(apply(null, "Heavy Armor")).toEqual([light, tools, shields, { kind: "armor", value: "heavy armor", label: "Heavy Armor" }]);
  });
});

describe("fixed grant tokens", () => {
  const branch = { groupId: "rites", alternativeId: "book" };
  const mind = { ability: "int", amount: 1, ceiling: 20, grantId: "mind", branch };
  const tools = { kind: "tool", value: "thieves' tools", label: "thieves' tools", source: "XPHB", rank: "expertise", grantId: "tools", branch } as const;
  const toolField = proficiencyTokens("proficiencies", "tool");
  const input: PcCatalogOptionAuthoring = {
    ...runeWarden(),
    metadata: {
      groups: [{ id: "rites", label: "Rite", alternatives: [{ id: "book", label: "Book" }, { id: "voice", label: "Voice" }] }],
      abilityIncreases: [mind],
      proficiencies: [tools],
    },
  };

  test("changing an amount and correcting a tool label keep the same conditional grants on save", () => {
    const { draft, modes } = draftOf(input);
    const amount = editToken(ABILITY_INCREASES, draft, modes, 0, "Intelligence +2");
    if (!amount.ok) throw new Error(amount.message);
    const updated = { ...draft, ...amount.patch };
    const label = editToken(toolField, updated, modes, 0, "Thieves' Tools");
    if (!label.ok) throw new Error(label.message);
    const edited = { ...updated, ...label.patch };
    const expected = { ...input, metadata: {
      ...input.metadata, abilityIncreases: [{ ...mind, amount: 2 }], proficiencies: [{ ...tools, label: "Thieves' Tools" }],
    } };
    expect(validatePcCatalogOption(knownInput(edited))).toEqual({ ok: true, value: expected });
    expect(draftToInput(edited)).toStrictEqual(expected);
  });

  test("changing a fixed grant's destination is refused without moving its ID or rules", () => {
    const { draft, modes } = draftOf(input);
    expect(editToken(ABILITY_INCREASES, draft, modes, 0, "DEX +2")).toMatchObject({ ok: false });
    expect(editToken(toolField, draft, modes, 0, "Smith's Tools")).toMatchObject({ ok: false });
    expect(draftToInput(draft)).toStrictEqual(input);
  });

  test("new tokens start plain and moved tokens keep their own rules even when their text changes", () => {
    const strength = { ability: "str", amount: 1, grantId: "might", ceiling: 22 };
    const save = { kind: "save", value: "wis", label: "Wisdom" } as const;
    const { draft, modes } = draftOf({ ...input, metadata: {
      ...input.metadata, abilityIncreases: [mind, strength],
      proficiencies: [{ kind: "tool", value: "pen", label: "Pen", grantId: "pen" }, save, tools],
    } });
    const increases = ABILITY_INCREASES.write(["INT +3", "STR +1", "INT +2"], draft, modes, [undefined, 1, 0]);
    if (!increases.ok) throw new Error(increases.message);
    const removed = editToken(toolField, draft, modes, 0, "");
    if (!removed.ok) throw new Error(removed.message);
    const edited = { ...draft, ...increases.patch, ...removed.patch };
    const added = editToken(toolField, edited, modes, null, "Pen");
    if (!added.ok) throw new Error(added.message);
    expect(draftToInput({ ...edited, ...added.patch }).metadata).toStrictEqual({
      ...input.metadata, abilityIncreases: [{ ability: "int", amount: 3 }, strength, { ...mind, amount: 2 }],
      proficiencies: [save, tools, { kind: "tool", value: "pen", label: "Pen" }],
    });
  });
});

describe("a fixed 2014 skill or tool with an \"instead of\" choice", () => {
  const value = (category: "skill" | "tool", name: string) =>
    ({ category, value: `${category}:${name.toLowerCase()}`, label: name, eligibility: "untrained" as const });
  const instead = (category: "skill" | "tool", name: string, others: string[]) => ({
    kind: "proficiency" as const, key: `${category}-${name.toLowerCase()}-instead`, label: `Choose a ${category} instead of ${name}`, count: 1,
    substituteFor: `${category}-${name.toLowerCase()}`, values: others.map(other => value(category, other)),
  });
  const fixed = (kind: "skill" | "tool", name: string) => ({ kind, value: name.toLowerCase(), label: name, grantId: `${kind}-${name.toLowerCase()}` });
  const input: PcCatalogOptionAuthoring = {
    ...runeWarden(), kind: "background",
    metadata: { proficiencies: [fixed("skill", "Persuasion"), fixed("tool", "Lute")] },
    choices: [instead("skill", "Persuasion", ["Deception", "Sleight of Hand"]), instead("tool", "Lute", ["Drum"])],
  };
  const edit = (kind: "skill" | "tool", text: string) => {
    const { draft, modes } = draftOf(input);
    const result = editToken(proficiencyTokens("proficiencies", kind), draft, modes, 0, text);
    if (!result.ok) throw new Error(result.message);
    const saved = draftToInput({ ...draft, ...result.patch });
    expect(validatePcCatalogOption(saved)).toMatchObject({ ok: true });
    return { proficiencies: saved.metadata?.proficiencies, choices: saved.choices ?? [] };
  };

  test("a rename takes its choice along: the label, and the old value in the place of the new one", () => {
    const skill = edit("skill", "Sleight of Hand");
    expect(skill.proficiencies?.[0]).toEqual({ kind: "skill", value: "sleight of hand", label: "Sleight of Hand", grantId: "skill-persuasion" });
    expect(skill.choices[0]).toEqual({
      ...instead("skill", "Persuasion", ["Deception", "Persuasion"]), label: "Choose a skill instead of Sleight of Hand",
    });
    expect(skill.choices[1]).toEqual(input.choices[1]);
    const tool = edit("tool", "Drum");
    expect(tool.choices[1]).toEqual({ ...instead("tool", "Lute", ["Lute"]), label: "Choose a tool instead of Drum" });
  });

  test("a name the choice does not offer changes only its label", () => {
    expect(edit("tool", "Viol").choices[1]).toEqual({ ...instead("tool", "Lute", ["Drum"]), label: "Choose a tool instead of Viol" });
  });

  test("removing the fixed value takes its choice along", () => {
    const saved = edit("skill", "");
    expect(saved.proficiencies).toEqual([fixed("tool", "Lute")]);
    expect(saved.choices).toEqual([input.choices[1]]);
  });

  test("a granted value without such a choice keeps its fixed rules", () => {
    const { draft, modes } = draftOf({ ...input, choices: [] });
    expect(editToken(proficiencyTokens("proficiencies", "skill"), draft, modes, 0, "Deception")).toMatchObject({ ok: false });
  });
});

describe("level factors", () => {
  test.each([["⅓", 1 / 3], ["1/3", 1 / 3], ["0.33", 1 / 3], [".667", 2 / 3], ["1½", 1.5], ["1 1/2", 1.5], ["0,25", 0.25], ["0.6", 0.6], ["2", 2]])("reads %s", (text, value) => {
    expect(parseFactor(text)).toBeCloseTo(value, 12);
  });
  test.each(["", "a", "1/0", "-1", "1//2"])("refuses %j", text => expect(parseFactor(text)).toBeUndefined());
  test("shows common fractions as fractions and any other number as stored", () => {
    expect([1 / 3, 1.5, 2, 0.33, 0].map(formatFactor)).toEqual(["⅓", "1½", "2", "0.33", "0"]);
  });
});

describe("progression tables", () => {
  test("a third of the level starts at level 3", () => {
    expect(formulaTable(1 / 3, 0, 0).slice(0, 6)).toEqual([0, 0, 1, 1, 1, 2]);
  });

  test("a pasted row fills from its cell, and more than 20 levels are refused whole", () => {
    const row = Array.from({ length: 20 }, (_, index) => index + 1);
    expect(pasteCells(undefined, 0, pastedCells(row.join("\t")), NUMBER_CELL)).toEqual({ ok: true, table: row });
    expect(pasteCells([9], 0, [...row, 21].map(String), NUMBER_CELL)).toMatchObject({ ok: false, message: expect.stringContaining("20 levels") });
    expect(pasteCells(undefined, 0, pastedCells("2, 3/1\n-"), SLOTS_CELL)).toEqual({ ok: true, table: [[2], [3, 1], []] });
    expect(pasteCells(undefined, 0, pastedCells("\t2\t2\t3\n"), NUMBER_CELL)).toEqual({ ok: true, table: [0, 2, 2, 3] });
    // A column copied on Windows ends its rows with \r\n: one row break, not two.
    expect(pastedCells("2\r\n3\r\n\r\n4\r\n")).toEqual(["2", "3", "", "4"]);
  });

  test("typing past the end repeats the last entry; only the last entry can be cleared", () => {
    expect(setCell([2], 3, "5", NUMBER_CELL)).toEqual({ ok: true, table: [2, 2, 2, 5] });
    expect(setCell([2, 3], 0, "", NUMBER_CELL)).toMatchObject({ ok: false });
    expect(setCell([2, 3], 1, "", NUMBER_CELL)).toEqual({ ok: true, table: [2] });
    expect(setCell([2], 0, "", NUMBER_CELL)).toEqual({ ok: true, table: undefined });
  });
});

describe("links of removed choice options", () => {
  const feature = (optionId: number) => ({ relation: "feature" as const, optionId, level: 1 });
  const choice = (key: string, optionIds: number[]) => ({ kind: "catalog" as const, key, label: key, count: 1, optionIds });
  const before = [choice("order", [10, 11]), choice("other", [11])];

  test("an option a choice stops offering loses its feature link", () => {
    const after = [choice("order", [11]), before[1]];
    expect(withoutDroppedOffers([feature(10), feature(11), feature(12)], before, after, before)).toEqual([feature(11), feature(12)]);
  });

  test("removing the whole choice drops the links of everything only it offered", () => {
    expect(withoutDroppedOffers([feature(10), feature(11), feature(12)], before, [before[1]], before)).toEqual([feature(11), feature(12)]);
  });

  test("an option another choice still offers keeps its link, and other relations stay", () => {
    const mention = { relation: "mention" as const, optionId: 10 };
    expect(withoutDroppedOffers([feature(11), mention], before, [choice("order", [10]), choice("other", [])], before)).toEqual([mention]);
  });

  test("an always-given feature added to a choice and taken out again keeps its link", () => {
    const stored = [choice("order", [10])];
    const added = [choice("order", [10, 12])];
    expect(withoutDroppedOffers([feature(10), feature(12)], added, stored, stored)).toEqual([feature(10), feature(12)]);
  });
});
