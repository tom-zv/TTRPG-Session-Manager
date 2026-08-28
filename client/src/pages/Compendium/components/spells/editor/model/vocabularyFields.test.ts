import { describe, expect, test } from "vitest";
import { validateSpellInput } from "shared/domain/dnd5e/spell.js";
import { spellSchoolCodes } from "../../../../api/query/libraryVocabulary.js";
import { homebrewSource, loadLibrary } from "../../../library/libraryFixture.js";
import { SCHOOL_FIELD, SOURCE_FIELD } from "./fields.js";
import { blankSpellDraft } from "./spellDraft.js";

describe("spell fields read the shared vocabulary", () => {
  test("a custom school is selectable, accepted by the field and valid on save", () => {
    loadLibrary([{ kind: "spellSchool", code: "chronomancy", label: "Chronomancy" }]);
    expect(SCHOOL_FIELD.options?.at(-1)).toEqual({ value: "chronomancy", label: "Chronomancy" });
    expect(SCHOOL_FIELD.options?.[0]?.value).toBe("abjuration");
    expect(SCHOOL_FIELD.parse("chronomancy", blankSpellDraft(), {})).toEqual({ ok: true, patch: { school: "chronomancy" } });
    // Only the school is checked here: the other fields are missing, but none of the issues is about the school.
    const issues = validateSpellInput({ school: "chronomancy" }, spellSchoolCodes());
    expect(issues.ok ? [] : issues.issues.filter(issue => issue.path === "school")).toEqual([]);
  });

  test("a school that was never added is refused", () => {
    loadLibrary();
    expect(SCHOOL_FIELD.parse("chronomancy", blankSpellDraft(), {}).ok).toBe(false);
  });

  test("the source field offers a registered homebrew source", () => {
    loadLibrary([], [homebrewSource("MYBOOK", "MYBOOK")]);
    expect(SOURCE_FIELD.suggestions).toEqual([{ value: "MYBOOK", label: "MYBOOK" }]);
  });
});
