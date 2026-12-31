import { describe, expect, test } from "vitest";
import type { PcBrew, PcBrewChoice } from "shared/DTO/pcSheets/monk.js";
import type { PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { reconcilePcPlayState } from "../pcSheet.js";
import { brewer, changed, focusId, play, rest, sheetOf } from "./monk.testSupport.js";

const brew = (...flavors: PcBrew[]): PcBrewChoice => ({ flavors, supplies: true });
const start = (level = 17) => sheetOf(brewer(level), { currentHp: 2, play: play({ spent: { [focusId]: level } }) });
const pint = (sheet: PcSheet, ...flavors: PcBrew[]) => rest(sheet, { kind: "short", completed: true, brew: brew(...flavors) });
const spend = (sheet: PcSheet, poolId: string, amount = 1) => changed(sheet, applyPcSheetCommand(sheet, {
  kind: "spendPool", poolId: poolId as PcManualPoolId, amount, expected: sheet.revisions,
}));
const counter = (sheet: PcSheet, id: string) => sheet.calculated.pools.find(row => row.id === id);

describe("Mystic Brew", () => {
  test("availability, supplies, distinct flavors and mastery are checked at rest", () => {
    const accepted = (level: number, value: PcBrewChoice) => applyPcSheetCommand(start(level), {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "short", completed: true, brew: value },
    }).ok;
    expect(accepted(5, brew("Refreshing Dip"))).toBe(false);
    expect(accepted(6, { ...brew("Refreshing Dip"), supplies: false })).toBe(false);
    expect(accepted(6, brew("Refreshing Dip"))).toBe(true);
    expect(accepted(10, brew("Blue Lightning"))).toBe(false);
    expect(accepted(11, brew("Blue Lightning"))).toBe(true);
    expect(accepted(16, brew("Stumbling Monk", "Heavenly Spirit"))).toBe(false);
    expect(accepted(17, brew("Heavenly Spirit", "Heavenly Spirit"))).toBe(false);
    expect(accepted(17, brew("Heavenly Spirit", "Stumbling Monk"))).toBe(true);
  });

  test("the pint is a counter that names its flavors, and a new one fills it and the Dip dice again", () => {
    expect(counter(start(), "mystic-brew")).toBeUndefined();
    const enhanced = rest(start(), { kind: "long", completed: false, completedShortRest: {
      brew: { ...brew("Refreshing Dip", "Heavenly Spirit"), enhance: true },
    } });
    expect(enhanced.play.spent[focusId]).toBe(1);
    expect(counter(enhanced, "mystic-brew")).toMatchObject({ label: "mystic-brew · Refreshing Dip + Heavenly Spirit · 8 h", current: 1 });
    const used = spend(spend(enhanced, "mystic-brew"), "refreshing-dip", 3);
    expect([counter(used, "mystic-brew")?.current, counter(used, "refreshing-dip")?.current]).toEqual([0, 8]);
    const again = pint(used, "Refreshing Dip");
    expect(counter(again, "mystic-brew")).toMatchObject({ label: "mystic-brew · Refreshing Dip · 1 h", current: 1 });
    expect(counter(again, "refreshing-dip")?.current).toBe(11);
  });

  test("a completed rest discards the old bottle, an interruption without rest leaves it, undo retires a blend", () => {
    const saved = pint(start(), "Refreshing Dip", "Blue Lightning");
    expect(rest(saved, { kind: "long", completed: false }).play.monk?.bottle).toBeDefined();
    expect(rest(saved, { kind: "short", completed: true }).play.monk?.bottle).toBeUndefined();
    expect(reconcilePcPlayState(brewer(16), saved.play).monk?.bottle).toBeUndefined();
  });
});
