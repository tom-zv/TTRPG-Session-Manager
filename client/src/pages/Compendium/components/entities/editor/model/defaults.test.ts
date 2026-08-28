import { describe, expect, test } from "vitest";
import { createDefaultEntity, duplicateEntity } from "./defaults.js";
import { inferEntityModes } from "./inference.js";
import { SOURCE_FIELD } from "./fields.js";

describe("a new or duplicated entity starts as homebrew", () => {
  test.each([
    ["a new entity", createDefaultEntity()],
    ["a duplicate of an official entity", duplicateEntity({ ...createDefaultEntity(), source: "MM" })],
  ])("%s has a source the subtitle editor can apply unchanged", (_name, draft) => {
    const text = SOURCE_FIELD.read(draft, inferEntityModes(draft));
    expect(text).toBe("homebrew");
    expect(SOURCE_FIELD.parse(text, draft, inferEntityModes(draft))).toEqual({ ok: true, patch: { source: "homebrew" } });
  });
});
