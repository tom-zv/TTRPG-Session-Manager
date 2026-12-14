import { describe, expect, test } from "vitest";
import { pcTypedAnswer, pcTypedLines, pcTypedMessage } from "./pcTraining.js";

describe("a typed training answer (09-R1)", () => {
  test("lines are trimmed, collapsed and blank-free", () => {
    expect(pcTypedLines("  Horn \r\n\n  Viol   da  Gamba\n")).toEqual(["Horn", "Viol da Gamba"]);
    expect(pcTypedLines(undefined)).toEqual([]);
  });

  test("a repeat in another case is one value, whichever spelling came first stays, and the quota counts distinct values", () => {
    const { entries, invalid } = pcTypedAnswer("tool", ["Horn", "horn", "Viol"], 2);
    expect(entries).toEqual([{ text: "Horn", value: "Horn", key: "horn" }, { text: "Viol", value: "Viol", key: "viol" }]);
    expect(invalid).toEqual([]);
    expect(pcTypedAnswer("tool", ["Horn", "Viol", "Lute"], 2).entries.map(entry => entry.key)).toEqual(["horn", "viol"]);
  });

  test("a skill or save is one value by its canonical identity, and a line that is no value is reported, not counted", () => {
    expect(pcTypedAnswer("skill", ["Animal Handling", "animal  handling", "Stealth"], 2).entries.map(entry => entry.key)).toEqual(["animal-handling", "stealth"]);
    expect(pcTypedAnswer("save", ["Wisdom", "wis", "Dexterity"], 2).entries.map(entry => [entry.text, entry.key])).toEqual([["Wisdom", "wis"], ["Dexterity", "dex"]]);
    const mixed = pcTypedAnswer("skill", ["Stealth", "Underwater basket", "Arcana"], 2);
    expect(mixed.entries.map(entry => entry.key)).toEqual(["stealth", "arcana"]);
    expect(mixed.invalid).toEqual(["Underwater basket"]);
  });

  test("each destination words its refusal as the server does", () => {
    expect(pcTypedMessage("skill")).toBe("Type a skill's name.");
    expect(pcTypedMessage("save")).toBe("Type an ability's name.");
    expect(pcTypedMessage("tool")).toBe("Type the tool's name.");
  });
});
