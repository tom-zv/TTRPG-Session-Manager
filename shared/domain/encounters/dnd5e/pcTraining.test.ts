import { describe, expect, test } from "vitest";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { pcWithOptionMarks } from "./pcAcquire/marks.js";
import { entity, option } from "./pcAcquire/fixtures.testSupport.js";
import { initialPcBuild, PC_LIMITS } from "./pcSheet.js";
import { pcWeaponTrained } from "./pcItemEffects.js";
import { PC_TRAINING_KEY_MAX, pcExpertTools, pcTrainingIdentity, pcTrainingKey, pcTypedAnswer, pcTypedLines, pcTypedMessage } from "./pcTraining.js";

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

describe("a typed name's key (09-R8)", () => {
  test("ordinary names keep their ASCII key", () => {
    expect(["Horn", "horn", "Viol", "Smith's Tools", "Smith’s Tools", "Thieves' Tools"].map(pcTrainingKey)).toEqual(["horn", "horn", "viol", "smith-s-tools", "smith-s-tools", "thieves-tools"]);
  });

  test("names in another script stay distinct and nonempty, and two picks fill two places", () => {
    expect(pcTrainingKey("חליל")).toBe("חליל");
    const { entries, invalid } = pcTypedAnswer("tool", ["חליל", "תוף", "Horn"], 3);
    expect(invalid).toEqual([]);
    expect(entries.map(entry => entry.key)).toEqual(["חליל", "תוף", "horn"]);
    expect(pcTrainingIdentity("tool", "חליל")).not.toBe(pcTrainingIdentity("tool", "תוף"));
  });

  test("a mixed-script name is not its Latin part", () => {
    expect(pcTrainingKey("Horn חליל")).not.toBe(pcTrainingKey("Horn"));
    expect(pcTypedAnswer("tool", ["Horn", "Horn חליל"], 2).entries).toHaveLength(2);
  });

  test("long names share no key through a common prefix, stay in bounds, and a key is stable", () => {
    const prefix = "a".repeat(200);
    const names = [`${prefix} one`, `${prefix} two`, "ת".repeat(200), `${"ת".repeat(199)}ד`, `${"ת".repeat(70)} חליל`];
    const keys = names.map(pcTrainingKey);
    expect(new Set(keys).size).toBe(names.length);
    for (const key of keys) {
      expect(key.length).toBeLessThanOrEqual(PC_TRAINING_KEY_MAX);
      expect(key.length).toBeLessThan(PC_LIMITS.localId);
      expect(pcTrainingKey(key)).toBe(key);
    }
    expect(pcTypedAnswer("tool", names, 5).entries).toHaveLength(5);
  });

  test("a name with no letters or numbers has its own bounded hash key, and nothing nonblank is empty (Q66)", () => {
    const names = ["🎵", "🎹", "!!!", "???", `${"a".repeat(200)}32531`, `${"a".repeat(200)}32532`];
    const keys = names.map(pcTrainingKey);
    expect(new Set(keys).size).toBe(names.length);
    for (const [index, key] of keys.entries()) {
      expect(key).not.toBe("");
      expect(key.length).toBeLessThanOrEqual(PC_TRAINING_KEY_MAX);
      expect(pcTrainingKey(key)).toBe(key);
      expect(key).toMatch(index < 4 ? /^#[0-9a-z]{11}$/ : /#[0-9a-z]{11}$/);
    }
    expect(pcTrainingKey("   ")).toBe("");
    expect(pcTrainingKey("")).toBe("");
    const { entries, invalid } = pcTypedAnswer("tool", ["🎵", "🎹", "!!!"], 3);
    expect(invalid).toEqual([]);
    expect(entries.map(entry => entry.key)).toEqual(keys.slice(0, 2).concat(keys[2]));
    expect(new Set(["🎵", "🎹", "!!!"].map(name => pcTrainingIdentity("tool", name))).size).toBe(3);
    expect(pcTrainingIdentity("tool", keys[0])).toBe(pcTrainingIdentity("tool", "🎵"));
  });
});

// TCE p9 (Tool Expertise) and PSK p19 (the Kaladesh dwarf's two tools): the Tools line says which are doubled.
test("a tool shows doubled when it was raised by name, and every tool does while a held feature says so", () => {
  const training = { armor: [], weapons: [], languages: [], tools: ["Thieves' Tools", "Lute"] };
  const build: PcBuild = { ...initialPcBuild(entity), training, toolExpertise: ["thieves' tools"] };
  expect([...pcExpertTools(build, [])]).toEqual(["Thieves' Tools"]);
  const feature = pcWithOptionMarks({ name: "Tool Expertise", catalogId: 1 }, option(1, "classFeature", "Tool Expertise", { metadata: { toolExpertise: true } }));
  const held: PcBuild = { ...build, training: { ...training, tools: [...training.tools, "Smith's Tools"] }, features: [
    { id: "f" as PcBuild["features"][number]["id"], name: "Tool Expertise", category: "class", paragraphs: [], source: feature, choices: [] },
  ] };
  expect([...pcExpertTools(held, [])]).toEqual(held.training.tools);
});

test("a weapon is trained by its category or name, and improvised weapons alone say nothing about the rest", () => {
  const trained = (training: string[]) => [["martial", "Battleaxe"], ["simple", "Club"]].map(([category, name]) => pcWeaponTrained(training, category, name));
  expect(trained(["Simple weapons"])).toEqual([false, true]);
  expect(trained(["Battleaxes"])).toEqual([true, false]);
  expect(trained(["Improvised Weapons"])).toEqual([true, true]);
  expect(trained(["Simple weapons", "Improvised Weapons"])).toEqual([false, true]);
});
