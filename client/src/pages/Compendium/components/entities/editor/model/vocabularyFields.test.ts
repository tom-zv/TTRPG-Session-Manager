import { describe, expect, test } from "vitest";
import { validateDnD5eEntityWrite } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { entityVocabulary } from "../../../../api/query/libraryVocabulary.js";
import { homebrewSource, loadLibrary } from "../../../library/libraryFixture.js";
import { createDefaultEntity } from "./defaults.js";
import { inferEntityModes } from "./inference.js";
import { SIZE_FIELD, SOURCE_FIELD, defenseOptions, parseDefenseRows } from "./fields.js";

describe("entity fields read the shared vocabulary", () => {
  test("a custom damage type is offered, accepted on a defense line and saved with the entity", () => {
    loadLibrary([{ kind: "damageType", code: "sonic", label: "Sonic" }]);
    expect(defenseOptions("immunities").map(option => option.value)).toContain("sonic");
    expect(defenseOptions("immunities").map(option => option.value).slice(0, 2)).toEqual(["acid", "bludgeoning"]);

    const draft = createDefaultEntity();
    const parsed = parseDefenseRows("immunities", [{ name: "Sonic", note: "" }], draft);
    expect(parsed).toMatchObject({ ok: true, patch: { immunities: [{ damageType: "Sonic" }] } });
    const saved = validateDnD5eEntityWrite({ ...draft, immunities: [{ damageType: "sonic" }] }, "create", entityVocabulary());
    expect(saved.ok).toBe(true);
  });

  test("a damage type that is not on the list is refused until it is added", () => {
    loadLibrary();
    expect(parseDefenseRows("immunities", [{ name: "sonic", note: "" }], createDefaultEntity()))
      .toEqual({ ok: false, message: "sonic is not a damage type." });
    loadLibrary([{ kind: "damageType", code: "sonic", label: "Sonic" }]);
    expect(parseDefenseRows("immunities", [{ name: "sonic", note: "" }], createDefaultEntity()).ok).toBe(true);
  });

  test("a custom condition is a selectable condition immunity, and a custom size a selectable size", () => {
    loadLibrary([{ kind: "condition", code: "Dazed", label: "Dazed" }, { kind: "creatureSize", code: "colossal", label: "Colossal" }]);
    expect(parseDefenseRows("conditionImmunities", [{ name: "dazed", note: "" }], createDefaultEntity()).ok).toBe(true);
    expect(SIZE_FIELD.options?.map(option => option.value).at(-1)).toBe("colossal");
    expect(SIZE_FIELD.parse("colossal", createDefaultEntity(), inferEntityModes(createDefaultEntity()))).toEqual({ ok: true, patch: { size: "colossal" } });
    expect(validateDnD5eEntityWrite({ ...createDefaultEntity(), size: "colossal" }, "create", entityVocabulary()).ok).toBe(true);
  });

  test("the source field offers the registered homebrew sources and takes a new code", () => {
    loadLibrary([], [homebrewSource("MYBOOK", "My Book")]);
    expect(SOURCE_FIELD.suggestions).toEqual([{ value: "MYBOOK", label: "My Book (MYBOOK)" }]);
    expect(SOURCE_FIELD.parse(" NEWBOOK ", createDefaultEntity(), inferEntityModes(createDefaultEntity()))).toEqual({ ok: true, patch: { source: "NEWBOOK" } });
    expect(SOURCE_FIELD.parse("  ", createDefaultEntity(), inferEntityModes(createDefaultEntity())).ok).toBe(false);
  });
});
