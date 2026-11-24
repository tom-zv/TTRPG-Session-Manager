import { describe, expect, test } from "vitest";
import type { PcBuild, PcClass, PcClassId, PcLevelRecord } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcAvailableLevel, pcLevelForXp, pcTotalLevel, pointBuyCost, pointBuyTotal, recordedHitPoints, reconcilePcLevels } from "./pcLevels.js";
import { initialPcBuild, initialPcPlayState } from "./pcSheet.js";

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
  test("a run that ends at the total level stays, also when it starts later", () => {
    const build = make([entry(fighter, 5)], { levels: [record(4), record(5)] });
    expect(reconcilePcLevels(build)).toBe(build);
  });

  test("a gap keeps only the run that reaches the total level", () => {
    const build = make([entry(fighter, 5)], { levels: [record(3), record(5)] });
    expect(reconcilePcLevels(build).levels).toEqual([record(5)]);
  });

  test("lowering a class drops the records above the new total", () => {
    const build = make([entry(fighter, 3)], { levels: [record(1), record(2), record(3), record(4)] });
    expect(reconcilePcLevels(build).levels).toEqual([record(1), record(2), record(3)]);
    expect(reconcilePcLevels(make([entry(fighter, 1)], { levels: [record(2), record(3)] })).levels).toBeUndefined();
  });

  test("a record for a removed class ends the run there", () => {
    const build = make([entry(fighter, 4)], { levels: [record(1), record(2, rogue), record(3), record(4)] });
    expect(reconcilePcLevels(build).levels).toEqual([record(3), record(4)]);
  });

  test("a class cannot have more records than levels", () => {
    const build = make([entry(fighter, 1), entry(rogue, 2)], { levels: [record(1, rogue), record(2, fighter), record(3, fighter)] });
    expect(reconcilePcLevels(build).levels).toEqual([record(3, fighter)]);
  });

  test("a build without levels is returned as it is", () => {
    const build = make([entry(fighter, 3)]);
    expect(reconcilePcLevels(build)).toBe(build);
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
