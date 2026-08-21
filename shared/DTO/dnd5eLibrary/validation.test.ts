import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { BUILT_IN_VOCABULARY } from "./types.js";
import { SOURCE_CODE_LIMIT, TERM_CODE_LIMIT, validateLibraryCode, validateVocabularyKind } from "./validation.js";

test("only the supported open vocabulary kinds are accepted", () => {
  expect(validateVocabularyKind("condition")).toEqual({ ok: true, value: "condition" });
  expect(validateVocabularyKind("skill")).toMatchObject({ ok: false });
  expect(validateVocabularyKind("constructor")).toMatchObject({ ok: false });
});

test("codes reject blanks and case-insensitive duplicates while preserving case", () => {
  expect(validateLibraryCode(" \t ", SOURCE_CODE_LIMIT)).toMatchObject({ ok: false });
  expect(validateLibraryCode("..", SOURCE_CODE_LIMIT)).toMatchObject({ ok: false });
  expect(validateLibraryCode("  Sonic ", TERM_CODE_LIMIT, ["sonic"])).toMatchObject({ ok: false });
  expect(validateLibraryCode("  Sonic ", TERM_CODE_LIMIT, ["cold"])).toEqual({ ok: true, value: "Sonic" });
});

test("the schema seeds the shared built-in codes in the same order", () => {
  const sql = readFileSync(new URL("../../../server/db/dnd5e/10_vocabulary.sql", import.meta.url), "utf8");
  const seedRows = [...sql.matchAll(/\('([^']+)', '([^']+)', '(?:''|[^'])*', (\d+), (\d+)\)/g)];
  const actual = seedRows.map(([, kind, code, builtIn, position]) => [kind, code, Number(builtIn), Number(position)]);
  const expected = Object.entries(BUILT_IN_VOCABULARY).flatMap(([kind, codes]) =>
    codes.map((code, position) => [kind, code, 1, position]),
  );
  expect(actual).toEqual(expected);
});
