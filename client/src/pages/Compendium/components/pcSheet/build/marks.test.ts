import { describe, expect, test } from "vitest";
import type { PcBuild, PcClassId } from "shared/DTO/pcSheets/types.js";
import { RUNE_IDS, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { liveNotes, customMarks, withNote, withoutNote } from "./marks.js";

const base = runeguardTamsin.build;
const classId = base.classes[0].id;
const recorded = (patch: Partial<PcBuild> = {}): PcBuild => ({
  ...base,
  levels: [1, 2, 3].map(level => ({ level, classId, hp: { method: "average" as const, value: 6 }, spells: [] })),
  ...patch,
});
const classLevels = { "level:1": 1, "level:2": 2, "level:3": 3 } as const;
const marks = (build: PcBuild, extra: Partial<Parameters<typeof customMarks>[0]> = {}) =>
  customMarks({ build, conModifier: 1, ...extra }, { classLevels });

describe("what is a mark", () => {
  test("a catalog build has none, and an open decision is never one", () => {
    expect(marks(recorded())).toEqual([]);
  });

  test("a typed class is a mark on its first level, and a redacted class link is not", () => {
    const typed = recorded({ classes: [{ ...base.classes[0], origin: { name: "Homebrew Knight" } }] });
    expect(marks(typed)).toMatchObject([{ kind: "custom", stop: "level:1", back: { kind: "link", part: "class", classId } }]);
    const redacted = recorded({ classes: [{ ...base.classes[0], origin: { name: "Runeguard", book: "IRONVALE" } }] });
    expect(marks(redacted)).toEqual([]);
  });

  test("a typed species and background sit on Origin", () => {
    const typed = recorded({ species: { name: "Skyfolk" }, background: { name: "Lighthouse keeper" } });
    expect(marks(typed).map(mark => [mark.decision, mark.stop])).toEqual([["origin:species", "origin"], ["origin:background", "origin"]]);
  });

  test("an answer to what the background prints none of is no customization, beside its other custom parts", () => {
    const build = recorded({ background: { name: "Hermit", catalogId: 901, choices: [], custom: { abilities: [{ ability: "con", amount: 2 }], skills: ["arcana"] } } });
    const custom = marks(build).filter(mark => mark.stop === "origin");
    expect(customMarks({ build, conModifier: 1 }, { classLevels, owed: ["abilities", "feat"] }).filter(mark => mark.stop === "origin")).toHaveLength(custom.length - 1);
  });

  test("a ruleAside note is a mark that clears, an outsideList note one that reopens the chooser", () => {
    const build = recorded({ customNotes: [
      { decision: "level:3:line:x", kind: "ruleAside", label: "Rune Ward" },
      { decision: "level:2:line:y", kind: "outsideList", label: "Feat: Lucky" },
    ] });
    expect(marks(build).map(mark => [mark.kind, mark.stop, mark.back.kind])).toEqual([
      ["ruleAside", "level:3", "clear"], ["outsideList", "level:2", "reopen"],
    ]);
  });

  test("a note whose level is no longer held is not shown and is dropped by liveNotes", () => {
    const build = recorded({ customNotes: [{ decision: "level:5:line:z", kind: "ruleAside", label: "Gone" }] });
    expect(marks(build)).toEqual([]);
    expect(liveNotes(build)).toEqual([]);
  });

  test("typed hit points derive only when every level has recorded hit points", () => {
    const note = { decision: "hp", kind: "typedValue" as const, label: "Maximum HP typed" };
    expect(marks(recorded({ customNotes: [note] }))[0].back).toEqual({ kind: "derive", total: 21 });
    const missing = recorded({ customNotes: [note], levels: [{ level: 1, classId, spells: [] }, { level: 2, classId, spells: [] }, { level: 3, classId, spells: [] }] });
    expect(marks(missing)[0].back).toEqual({ kind: "derive", total: undefined });
  });

  test("changed or removed catalog state is changed in the Compendium, with a way to review it", () => {
    const states = { [`class:${classId}`]: "changed", species: "current" } as const;
    expect(marks(recorded(), { catalogStates: states })).toMatchObject([{ kind: "moved", stop: "level:1", back: { kind: "review" } }]);
  });

  test("a counter the build holds by hand while the class plan gives one is a mark", () => {
    const detached = [{ key: "level:3:line:pool", stop: "level:3" as const, label: "Rune Charges" }];
    expect(customMarks({ build: recorded() }, { classLevels, detached })).toMatchObject([{ kind: "counter", back: { kind: "follow" } }]);
  });
});

describe("notes", () => {
  test("a note replaces the one for its decision and removing it leaves the build without customNotes", () => {
    const once = withNote(recorded(), { decision: "hp", kind: "typedValue", label: "a" });
    const twice = withNote(once, { decision: "hp", kind: "typedValue", label: "b" });
    expect(twice.customNotes).toEqual([{ decision: "hp", kind: "typedValue", label: "b" }]);
    expect(withoutNote(twice, "hp").customNotes).toBeUndefined();
    expect(RUNE_IDS.classId as PcClassId).toBe(classId);
  });
});
