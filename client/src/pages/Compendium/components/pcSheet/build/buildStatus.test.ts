import { describe, expect, test } from "vitest";
import type { PcBuild, PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { buildStatus } from "./buildStatus.js";

// Tamsin is a milestone Runeguard 3 with no level records.
const build = runeguardTamsin.build;
const runeguard = build.classes[0].id;
const play = (patch: Partial<PcPlayState> = {}): PcPlayState => ({ ...initialPcPlayState(), ...patch });
const atLevel = (level: number, patch: Partial<PcBuild> = {}): PcBuild =>
  ({ ...build, classes: [{ ...build.classes[0], level }], ...patch });

describe("which level a character may take", () => {
  test("a milestone character without a grant has nothing available", () => {
    const status = buildStatus(build, play());
    expect(status).toMatchObject({ total: 3, available: false, open: 0, offPath: 0 });
    expect(status.nextLevel).toBeUndefined();
    expect(status.stops.map(stop => stop.kind)).toEqual(["untracked"]);
  });

  test("a GM's grant above the total makes the next level available as a stop", () => {
    const status = buildStatus(build, play({ grantedLevel: 4 }));
    expect(status).toMatchObject({ available: true, nextLevel: 4 });
    expect(status.stops.at(-1)).toEqual({ kind: "next", level: 4, label: "Level 4" });
  });

  test("a grant at or below the current level means nothing is available", () => {
    expect(buildStatus(build, play({ grantedLevel: 3 })).available).toBe(false);
  });

  test("an XP character takes the level its XP gives; a milestone character ignores XP", () => {
    expect(buildStatus({ ...build, advancement: "xp" }, play({ xp: 2700 }))).toMatchObject({ available: true, nextLevel: 4 });
    expect(buildStatus({ ...build, advancement: "xp" }, play({ xp: 2699 })).available).toBe(false);
    expect(buildStatus(build, play({ xp: 2700 })).available).toBe(false);
  });

  test("a level-20 character has nothing available, whatever the grant", () => {
    const status = buildStatus(atLevel(20), play({ grantedLevel: 20 }));
    expect(status).toMatchObject({ total: 20, available: false });
    expect(status.stops.some(stop => stop.kind === "next")).toBe(false);
  });
});

describe("the stops of the track", () => {
  test("a build without records is one untracked stop for all its levels", () => {
    expect(buildStatus(build, play()).stops).toEqual([
      { kind: "untracked", from: 1, to: 3, label: "Levels 1–3 (built before level tracking)" },
    ]);
  });

  test("records from level 4 leave levels 1–3 untracked, then one stop per recorded level", () => {
    const levels = [
      { level: 4, classId: runeguard, hp: { method: "average" as const, value: 7 } },
      { level: 5, classId: runeguard },
    ];
    const status = buildStatus(atLevel(5, { levels }), play({ grantedLevel: 6 }));
    expect(status.stops).toEqual([
      { kind: "untracked", from: 1, to: 3, label: "Levels 1–3 (built before level tracking)" },
      { kind: "recorded", level: 4, classId: runeguard, label: "Level 4 · Runeguard" },
      { kind: "recorded", level: 5, classId: runeguard, label: "Level 5 · Runeguard" },
      { kind: "next", level: 6, label: "Level 6" },
    ]);
  });

  test("records from level 2 leave level 1 alone untracked", () => {
    const levels = [2, 3].map(level => ({ level, classId: runeguard }));
    expect(buildStatus(atLevel(3, { levels }), play()).stops[0]).toEqual(
      { kind: "untracked", from: 1, to: 1, label: "Level 1 (built before level tracking)" },
    );
  });

  test("records from level 1 leave nothing untracked", () => {
    const levels = [1, 2, 3].map(level => ({ level, classId: runeguard }));
    expect(buildStatus(atLevel(3, { levels }), play()).stops.map(stop => stop.kind)).toEqual(["recorded", "recorded", "recorded"]);
  });

  test("a build without classes may take level 1 without a grant", () => {
    const status = buildStatus({ ...build, classes: [], startingClassId: undefined as PcClassId | undefined }, play());
    expect(status).toMatchObject({ total: 0, available: true, nextLevel: 1 });
    expect(status.stops).toEqual([{ kind: "next", level: 1, label: "Level 1" }]);
  });
});
