import { describe, expect, test } from "vitest";
import { validateItemInput } from "shared/domain/dnd5e/item.js";
import { itemVocabulary } from "../../../../api/query/libraryVocabulary.js";
import { homebrewSource, loadLibrary } from "../../../library/libraryFixture.js";
import { RARITY_FIELD, SOURCE_FIELD, categoryField, PROPERTIES } from "./fields.js";
import { blankItemDraft, draftToInput } from "./itemDraft.js";

describe("item fields read the shared vocabulary", () => {
  test("a custom category and rarity are selectable and accepted", () => {
    loadLibrary([
      { kind: "itemCategory", code: "grimoire", label: "Grimoire" },
      { kind: "itemRarity", code: "mythic", label: "Mythic" },
    ]);
    expect(categoryField("concrete").options?.at(-1)).toEqual({ value: "grimoire", label: "Grimoire" });
    expect(RARITY_FIELD.options?.at(-1)).toEqual({ value: "mythic", label: "mythic" });
    const draft = { ...blankItemDraft(), name: "Codex" };
    expect(categoryField("concrete").parse("grimoire", draft, {})).toMatchObject({ ok: true });
    expect(RARITY_FIELD.parse("mythic", draft, {})).toMatchObject({ ok: true });
  });

  test("a category that was never added is refused", () => {
    loadLibrary();
    expect(categoryField("concrete").parse("grimoire", { ...blankItemDraft(), name: "Codex" }, {}).ok).toBe(false);
  });

  test("an item property with a qualifier in brackets is kept and saved when its term is known", () => {
    loadLibrary();
    const draft = { ...blankItemDraft(), name: "Lance", category: "melee weapon", properties: ["Two-Handed (unless mounted)", "Reach"] };
    const result = validateItemInput(draftToInput(draft), itemVocabulary());
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.details?.properties).toEqual(["Two-Handed (unless mounted)", "Reach"]);
    // The property line keeps the stored token as it is.
    expect(PROPERTIES.read(draft)).toEqual(["Two-Handed (unless mounted)", "Reach"]);
  });

  test("a custom property is suggested and valid, an unknown one is refused on save", () => {
    loadLibrary([{ kind: "itemProperty", code: "Cursed", label: "Cursed" }]);
    expect(PROPERTIES.suggestions?.map(option => option.value)).toContain("Cursed");
    const draft = { ...blankItemDraft(), name: "Blade", category: "melee weapon" };
    expect(validateItemInput(draftToInput({ ...draft, properties: ["Cursed"] }), itemVocabulary()).ok).toBe(true);
    expect(validateItemInput(draftToInput({ ...draft, properties: ["Hexed"] }), itemVocabulary()).ok).toBe(false);
  });

  test("the source field offers a registered homebrew source", () => {
    loadLibrary([], [homebrewSource("MYBOOK", "My Book")]);
    expect(SOURCE_FIELD.suggestions).toEqual([{ value: "MYBOOK", label: "My Book (MYBOOK)" }]);
  });
});
