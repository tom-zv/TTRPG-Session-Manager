import { describe, expect, test } from "vitest";
import type { PcCatalogReferenceInput, PcCatalogSpellcasting } from "shared/DTO/pcCatalog/types.js";
import { addFeature, classTable, moveFeature, removeFeature, slotlessPreparedLevel, stepFeature } from "./classTableModel.js";
import { runeWarden } from "./model/optionDraft.fixtures.js";
import { inputToDraft } from "./model/optionDraft.js";
import { referenceKeys } from "./model/optionFields.js";

const warden = () => inputToDraft(runeWarden());
const keyOf = (references: readonly PcCatalogReferenceInput[], optionId: number) =>
  referenceKeys([...references])[references.findIndex(reference => reference.relation === "progression" && reference.optionId === optionId)];
const levelIds = (references: readonly PcCatalogReferenceInput[], level: number) =>
  classTable({ kind: "class", references }).rows[level - 1].features.map(feature => feature.optionId);
const notProgression = (references: readonly PcCatalogReferenceInput[]) => references.flatMap((reference, index) =>
  reference.relation === "progression" ? [] : [{ index, reference }]);

describe("Class table", () => {
  test("rows show each stored feature at its level, the subclass level, and the values the rules give", () => {
    const table = classTable(warden());
    const row = (level: number) => table.rows[level - 1];
    expect(table.rows).toHaveLength(20);
    expect(row(1).features.map(feature => feature.optionId)).toEqual([81]);
    expect(row(3).features).toEqual([expect.objectContaining({ optionId: 82, grantsSubclass: true })]);
    expect(table.rows.filter(entry => entry.features.length > 0).map(entry => entry.level)).toEqual([1, 3]);
    expect(table.rows.filter(entry => entry.subclass).map(entry => entry.level)).toEqual([3]);
    expect([row(1).proficiency, row(5).proficiency, row(17).proficiency]).toEqual([2, 3, 6]);
    // Custom slots [[], [2], [3, 1]]: a short table keeps its last entry.
    expect([row(1).slots, row(2).slots, row(3).slots, row(20).slots]).toEqual([[], [2], [3, 1], [3, 1]]);
    expect(table.columns).toMatchObject({ cantrips: true, spells: "Prepared", slotLevels: 2, pact: false });
    expect([row(1).cantrips, row(9).cantrips]).toEqual([0, 2]);
    // Wisdom modifier (+3 in the preview) + floor(level × ½).
    expect([row(1).spells, row(4).spells]).toEqual([3, 5]);
    expect(table.columns.resources.map(resource => resource.label)).toEqual(["Rune Power", "Surge", "Luck"]);
    // Rune Power: floor(level × ⅓) + 1 + Wisdom; Surge: [1, 2] by level; Luck: 3.
    expect([row(1).resources, row(6).resources]).toEqual([[4, 1, 3], [6, 2, 3]]);
  });

  test("the editor table leaves the counter empty before its starting class level", () => {
    const table = classTable({ ...warden(), resources: [{
      key: "fragments", label: "Fragments", capacity: { kind: "fixed", amount: 2, fromClassLevel: 3 }, recovery: [],
    }] });
    expect(table.rows.slice(0, 3).map(row => row.resources[0])).toEqual([undefined, undefined, 2]);
  });

  test("the values follow a changed rules block: a half caster without round-up gets slots from level 2", () => {
    const table = classTable({
      ...warden(),
      spellcasting: { ability: "wis", progression: "half", preparation: "prepared", countByLevel: [2, 3] },
      resources: [{ key: "charges", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2 }, recovery: [] }],
    });
    expect(table.rows.slice(0, 5).map(row => row.slots)).toEqual([[], [2], [3], [3], [4, 2]]);
    expect(table.columns).toMatchObject({ cantrips: false, spells: "Prepared", slotLevels: 5 });
    expect(table.rows.map(row => row.resources[0]).slice(0, 4)).toEqual([2, 4, 6, 8]);
  });

  test("prepared spells before the first slots are reported with the level slots start at", () => {
    const spellcasting: PcCatalogSpellcasting = { ability: "wis", progression: "half", preparation: "prepared", countByLevel: [2, 3] };
    const hint = (casting: PcCatalogSpellcasting) => slotlessPreparedLevel(classTable({ ...warden(), spellcasting: casting }), casting);
    expect(hint(spellcasting)).toEqual({ level: 2, byToggle: true });
    expect(hint({ ...spellcasting, progression: "third" })).toEqual({ level: 3, byToggle: true });
    expect(hint({ ...spellcasting, roundUp: true })).toBeUndefined();
    expect(hint({ ...spellcasting, progression: "full" })).toBeUndefined();
    expect(hint({ ability: "wis", progression: "half", preparation: "none" })).toBeUndefined();
    // The prepared table starting at level 2 leaves nothing stranded.
    expect(hint({ ...spellcasting, countByLevel: [0, 3] })).toBeUndefined();
    // A formula count is the rules' own (an imported 2014 Paladin): nothing the GM typed is stranded.
    expect(hint({ ability: "wis", progression: "half", preparation: "prepared", countFormula: { ability: "wis", levelFactor: 0.5 } })).toBeUndefined();
  });

  test("a subclass marks the parent class's subclass level and no other", () => {
    const table = classTable({ kind: "subclass", references: [{ relation: "progression", optionId: 7, level: 6 }] }, 3);
    expect(table.rows.filter(row => row.subclass).map(row => row.level)).toEqual([3]);
    expect(table.rows[5].features.map(feature => feature.optionId)).toEqual([7]);
  });

  test("moving a feature to another level changes only that link's level", () => {
    const { references } = warden();
    const moved = moveFeature(references, keyOf(references, 81), 5);
    expect(moved).toHaveLength(references.length);
    expect(moved.filter(reference => reference.optionId === 81)).toEqual([{ relation: "progression", optionId: 81, level: 5 }]);
    expect(moved.filter(reference => reference.optionId !== 81)).toEqual(references.filter(reference => reference.optionId !== 81));
    // Links of other relations stay where they were.
    expect(notProgression(moved)).toEqual(notProgression(references));
    expect(levelIds(moved, 1)).toEqual([]);
    expect(levelIds(moved, 5)).toEqual([81]);
    // The feature that grants the subclass keeps its mark.
    expect(moveFeature(references, keyOf(references, 82), 4).find(reference => reference.optionId === 82))
      .toEqual({ relation: "progression", optionId: 82, level: 4, grantsSubclass: true });
  });

  test("order within a level is kept: an added feature comes last, and a move or step puts it where asked", () => {
    const { references } = warden();
    const added = addFeature(addFeature(references, 90, 3), 91, 3);
    expect(levelIds(added, 3)).toEqual([82, 90, 91]);
    expect(notProgression(added)).toEqual(notProgression(references));
    const first = moveFeature(added, keyOf(added, 91), 3, keyOf(added, 82));
    expect(levelIds(first, 3)).toEqual([91, 82, 90]);
    expect(levelIds(stepFeature(first, keyOf(first, 91), 1), 3)).toEqual([82, 91, 90]);
    expect(levelIds(stepFeature(first, keyOf(first, 90), -1), 3)).toEqual([91, 90, 82]);
    // At either end nothing moves.
    expect(stepFeature(first, keyOf(first, 91), -1)).toEqual(first);
    // From another level, before a feature there.
    const across = moveFeature(first, keyOf(first, 81), 3, keyOf(first, 90));
    expect(levelIds(across, 3)).toEqual([91, 82, 81, 90]);
    expect(notProgression(across)).toEqual(notProgression(references));
    expect(levelIds(removeFeature(across, keyOf(across, 82)), 3)).toEqual([91, 81, 90]);
  });
});
