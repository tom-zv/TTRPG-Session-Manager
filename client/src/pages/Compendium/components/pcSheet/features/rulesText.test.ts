import { describe, expect, test } from "vitest";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { scalingText } from "./rulesText.js";

const classes = [{ id: "c" as PcClassId, origin: { name: "Artificer" } }];

describe("what a pool's maximum follows", () => {
  test.each<[string, Parameters<typeof scalingText>[0], string]>([
    ["an ability counted twice", { kind: "formula", by: "classLevel", factor: 0, ability: "int", abilityTimes: 2, minimum: 2 }, "2 × INT modifier, at least 2"],
    ["an ability counted once", { kind: "formula", by: "classLevel", factor: 0, ability: "int", minimum: 1 }, "INT modifier, at least 1"],
    ["a bonus after the minimum", { kind: "formula", by: "proficiency", factor: 0, ability: "wis", minimum: 1,
      bonusByClassLevel: [0, 0, 1, 1, 2] }, "WIS modifier, at least 1, plus 1 at class levels 3–4, 2 at class level 5+"],
    ["a class level formula", { kind: "formula", by: "classLevel", classId: "c" as PcClassId, factor: 0.5, ability: "wis" }, "Artificer level × ½ + WIS modifier"],
  ])("says %s", (_, scaling, text) => {
    expect(scalingText(scaling, classes)).toBe(text);
  });
});
