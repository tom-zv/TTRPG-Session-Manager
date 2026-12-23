import { describe, expect, test } from "vitest";
import { pcTakenCheck, type PcHeldOption } from "./pcRepeats.js";

const row = (id: number, name: string, extra: Partial<Parameters<ReturnType<typeof pcTakenCheck>>[0]> = {}) =>
  ({ id, name, kind: "feat" as const, origin: "imported" as const, ...extra });
const held = (name: string, extra: Partial<PcHeldOption> = {}): PcHeldOption => ({ id: 1, name, kind: "feat", origin: "imported", ...extra });

describe("Already taken", () => {
  test.each<[string, PcHeldOption, Parameters<ReturnType<typeof pcTakenCheck>>[0], boolean]>([
    ["the held option itself", held("Alert"), row(1, "Alert"), true],
    ["another printing", held("Alert"), row(2, "alert"), true],
    ["a style printed as an option", held("Defense"), row(2, "Defense", { kind: "optionalFeature" }), true],
    ["a named form of the held feat", held("Magic Initiate – Cleric"), row(2, "Magic Initiate"), true],
    ["the same named form", held("Magic Initiate – Cleric"), row(2, "Magic Initiate – Cleric"), true],
    ["another named form", held("Magic Initiate – Cleric"), row(2, "Magic Initiate – Druid"), false],
    ["a homebrew row of the same name", held("Alert"), row(2, "Alert", { origin: "homebrew" }), false],
    ["a printing of a held homebrew", held("Alert", { origin: "homebrew" }), row(2, "Alert"), false],
    ["the held homebrew itself", held("Alert", { origin: "homebrew" }), row(1, "Alert", { origin: "homebrew" }), true],
    ["a feature that shares the name", held("Parry", { kind: "classFeature" }), row(2, "Parry"), false],
    ["a feature row", held("Alert"), row(1, "Alert", { kind: "classFeature" }), false],
    ["an option the campaign no longer shows", { id: 1, name: "Alert" }, row(2, "Alert"), true],
  ])("%s", (_case, holding, offered, taken) => {
    expect(pcTakenCheck([holding])(offered)).toBe(taken);
  });

  test("a repeatable option is never marked itself", () => {
    expect(pcTakenCheck([held("Skilled")])(row(1, "Skilled"), true)).toBe(false);
  });
});
