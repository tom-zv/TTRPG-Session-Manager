import { describe, expect, test } from "vitest";
import type { PcBuild, PcClass, PcClassId, PcLevelRecord } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcAvailableLevel, pcLevelForXp, pcTotalLevel, pointBuyCost, pointBuyTotal, recordedHitPoints } from "./pcLevels.js";
import { initialPcBuild, initialPcPlayState, validatePcBuild } from "./pcSheet.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
  abilityScores: { str: 8, dex: 14, con: 8, int: 18, wis: 12, cha: 14 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const fighter: PcClassId = "f" as PcClassId;
const rogue: PcClassId = "r" as PcClassId;
const entry = (id: PcClassId, level: number): PcClass => ({ id, origin: { name: id }, level, hitDie: 8 });
const record = (level: number, classId = fighter, hp = true): PcLevelRecord =>
  ({ level, classId, spells: [], ...(hp ? { hp: { method: "average" as const, value: 5 } } : {}) });
const make = (classes: PcClass[], patch: Partial<PcBuild> = {}): PcBuild => ({ ...initialPcBuild(entity), classes, ...patch });
const play = (patch: Partial<ReturnType<typeof initialPcPlayState>> = {}) => ({ ...initialPcPlayState(), ...patch });

describe("which level a character may take", () => {
  test("a milestone character is offered nothing without a grant", () => {
    const build = make([entry(fighter, 2)]);
    expect(pcAvailableLevel(build, play())).toBe(pcTotalLevel(build));
  });

  test("a grant of 3 at level 2 offers one level, and granting again leaves the same ceiling", () => {
    const build = make([entry(fighter, 2)]);
    expect(pcAvailableLevel(build, play({ grantedLevel: 3 }))).toBe(3);
    expect(pcAvailableLevel(build, play({ grantedLevel: 3 }))).toBe(3);
    expect(pcAvailableLevel(build, play({ grantedLevel: 1 }))).toBe(2);
  });

  test("an XP character's level follows its XP, and a lower grant does not hold it back", () => {
    const build = make([entry(fighter, 2)], { advancement: "xp" });
    expect(pcAvailableLevel(build, play({ xp: 900 }))).toBe(3);
    expect(pcAvailableLevel(build, play({ xp: 900, grantedLevel: 2 }))).toBe(3);
    expect(pcAvailableLevel({ ...build, advancement: "milestone" }, play({ xp: 900 }))).toBe(2);
  });

  test("a build without classes can always take level 1, and nothing exceeds 20", () => {
    expect(pcAvailableLevel(make([]), play())).toBe(1);
    expect(pcAvailableLevel(make([entry(fighter, 19)], { advancement: "xp" }), play({ xp: 10_000_000, grantedLevel: 25 }))).toBe(20);
    expect(pcLevelForXp(10_000_000)).toBe(20);
    expect(pcLevelForXp(299)).toBe(1);
    expect(pcLevelForXp(300)).toBe(2);
  });
});

describe("level records follow the levels", () => {
  const issues = (build: PcBuild) => validatePcBuild(build).filter(issue => issue.field === "levels");

  test("a classless character and a complete multiclass history are valid", () => {
    expect(issues(make([]))).toEqual([]);
    expect(issues(make([entry(fighter, 2), entry(rogue, 1)], { levels: [record(1), record(2, rogue), record(3)] }))).toEqual([]);
  });

  test.each([
    ["missing", undefined], ["short", [record(1)]], ["gap", [record(1), record(3)]],
    ["duplicate", [record(1), record(1)]], ["extra", [record(1), record(2), record(3)]],
    ["unknown class", [record(1), record(2, rogue)]], ["out of order", [record(2), record(1)]],
  ] as const)("refuses %s records without trimming them", (_, levels) => {
    const build = make([entry(fighter, 2)], levels ? { levels: [...levels] } : {});
    expect(issues(build)).toHaveLength(1);
    expect(build.levels).toEqual(levels);
  });

  test("the right total with the wrong level counts per class is refused", () => {
    const build = make([entry(fighter, 1), entry(rogue, 2)], { levels: [record(1), record(2, rogue), record(3)] });
    expect(issues(build)).toHaveLength(1);
  });
});

describe("recorded hit points", () => {
  test("add each level's value and the Constitution modifier, at least 1 each", () => {
    const build = make([entry(fighter, 2)], { levels: [record(1), record(2)] });
    expect(recordedHitPoints(build, 2)).toBe(14);
    expect(recordedHitPoints(build, -9)).toBe(2);
  });

  test("is undefined when a level has no record or no hit points", () => {
    expect(recordedHitPoints(make([entry(fighter, 2)], { levels: [record(2)] }), 0)).toBeUndefined();
    expect(recordedHitPoints(make([entry(fighter, 2)], { levels: [record(1, fighter, false), record(2)] }), 0)).toBeUndefined();
    expect(recordedHitPoints(make([]), 0)).toBeUndefined();
  });
});

describe("point buy", () => {
  test("costs follow the standard table and the all-8 spread costs nothing", () => {
    expect([8, 9, 10, 11, 12, 13, 14, 15].map(pointBuyCost)).toEqual([0, 1, 2, 3, 4, 5, 7, 9]);
    expect(pointBuyCost(7)).toBeUndefined();
    expect(pointBuyTotal({ str: 15, dex: 15, con: 15, int: 8, wis: 8, cha: 8 })).toBe(27);
    expect(pointBuyTotal({ str: 16, dex: 8, con: 8, int: 8, wis: 8, cha: 8 })).toBeUndefined();
  });
});
