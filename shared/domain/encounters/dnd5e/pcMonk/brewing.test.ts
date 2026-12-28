import { describe, expect, test } from "vitest";
import type { PcBrew, PcBrewChoice } from "shared/DTO/pcSheets/monk.js";
import type { PcConditionId, PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { reconcilePcPlayState } from "../pcSheet.js";
import { monkActions } from "./actions.js";
import { attempt, brewer, focusId, held, play, rest, sheetOf, use } from "./monk.testSupport.js";

const brew = (...flavors: PcBrew[]): PcBrewChoice => ({ flavors, supplies: true, vessel: "flask" });
const start = (level = 17) => sheetOf(brewer(level), { currentHp: 2, play: play({ spent: { [focusId]: level } }) });
const pint = (sheet: PcSheet, ...flavors: PcBrew[]) => rest(sheet, { kind: "short", completed: true, brew: brew(...flavors) });
const drink = (sheet: PcSheet, ...flavors: PcBrew[]) => use(pint(sheet, ...flavors), "brew", "drink");
const dip = "refreshing-dip" as PcManualPoolId;
const left = (sheet: PcSheet) => sheet.calculated.pools.find(row => row.id === dip)?.current;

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

  test("a new pint and a consumed drink have separate clocks, short rests do not refill an active Dip", () => {
    const enhanced = rest(start(), { kind: "long", completed: false, completedShortRest: {
      brew: { ...brew("Refreshing Dip", "Heavenly Spirit"), enhance: true },
    } });
    expect(enhanced.play.spent[focusId]).toBe(1);
    expect(enhanced.play.monk?.bottle?.hours).toBe(8);
    expect(left(enhanced)).toBeUndefined();
    expect(attempt(enhanced, "brew", "drink", { choices: ["Cold", "Cold"] }).ok).toBe(false);
    const active = use(enhanced, "brew", "drink", { choices: ["Cold", "Radiant"] });
    expect(active.calculated.defenses.resist).toEqual([{ value: "cold" }, { value: "radiant" }]);
    expect(left(active)).toBe(11);
    expect(attempt(active, "brew", "drink").ok).toBe(false);
    const healed = use(active, "dip", "heal", { rolls: [8] });
    expect(healed.vitals.currentHp).toBe(10);
    const again = pint(healed, "Cinnamon Dragon");
    expect(again.play.monk?.effects).toMatchObject([{ amount: 7 }]);
    expect(left(again)).toBe(10);
    const changed = use(again, "brew", "drink");
    expect(left(changed)).toBeUndefined();
    expect(changed.calculated.defenses.resist).toEqual([]);
    expect(attempt(changed, "dip", "heal", { rolls: [1] }).ok).toBe(false);
    expect(use(changed, "cinnamon", "breathe", { rolls: [4, 5, 6, 12] }).play.monk?.last?.result).toContain("take 13 Fire");
    expect(rest(changed, { kind: "short", completed: true }).play.monk?.effects).toEqual([]);
  });

  test("a completed rest discards the old bottle, an interruption without rest leaves it, undo retires a blend", () => {
    const saved = pint(start(), "Refreshing Dip", "Blue Lightning");
    expect(rest(saved, { kind: "long", completed: false }).play.monk?.bottle).toBeDefined();
    expect(rest(saved, { kind: "short", completed: true }).play.monk?.bottle).toBeUndefined();
    expect(reconcilePcPlayState(brewer(16), saved.play).monk?.bottle).toBeUndefined();
    const active = use(saved, "brew", "drink");
    expect(use(active, "lightning", "strike").play.monk?.last?.name).toContain("Blue Lightning");
    expect(reconcilePcPlayState(brewer(16), active.play).monk?.effects).toEqual([]);
  });

  test("Drunkard’s Luck grants inspiration only when absent and Stumbling Monk adds a Patient Defense timing", () => {
    const active = drink(start(), "Drunkard's Luck", "Stumbling Monk");
    expect(active.play.inspired).toBe(true);
    const input = { choices: ["Ability check"] };
    expect(attempt(active, "drinksLuck", "inspire", input).ok).toBe(false);
    const used = sheetOf(active.build, { play: { ...active.play, inspired: false } });
    expect(use(used, "drinksLuck", "inspire", input).play.inspired).toBe(true);
    expect(monkActions(active)?.actions.find(row => row.id === "patient")?.timing).toContain("immediately after");
    const ended = use(active, "ageDrink", "1");
    expect(monkActions(ended)?.actions.find(row => row.id === "patient")?.timing).toBe("Bonus action");
  });
});

describe("The two Drunken Techniques", () => {
  test("only paid Patient Defense gives extra Speed but either version permits Frenzy once per target", () => {
    const ready = sheetOf(brewer(17));
    const free = use(ready, "patient", "free");
    expect(free.calculated.speeds.walk).toBe(55);
    const first = use(free, "frenzy", "strike", { target: "Drake" });
    expect(attempt(first, "frenzy", "strike", { target: "drake" }).ok).toBe(false);
    const paid = use(ready, "patient", "dodge", { rolls: [1, 9] });
    expect(paid.vitals.tempHp).toBe(10);
    expect(paid.calculated.speeds.walk).toBe(65);
    expect(use(paid, "frenzy", "strike", { target: "Drake" }).play.monk?.last?.result).toContain("Dexterity DC 17");
  });
  test("Xanathar’s paid redirect and Luck use Focus and its movement follows Flurry", () => {
    const old = held(17, "drunken", ["drunkenTechnique", "oldLeap", "oldRedirect", "luck", "oldFrenzy", "flurry", "patient"]);
    const prone = sheetOf(old, { play: play({ conditions: [{ id: "p" as PcConditionId, name: "Prone" }] }) });
    const ready = use(prone, "oldLeap", "stand");
    expect(ready.vitals.conditions).toEqual([]);
    expect(use(ready, "patient", "dodge").calculated.speeds.walk).toBe(55);
    const fast = use(ready, "flurry", "frenzy");
    expect(fast.calculated.speeds.walk).toBe(65);
    expect(fast.play.monk?.effects.find(row => row.key === "flurry")?.amount).toBe(5);
    expect(attempt(fast, "flurryStrike", "miss").ok).toBe(false);
    const missed = use(fast, "flurryStrike", "miss", { target: "Bear" });
    expect(attempt(missed, "flurryStrike", "damage", { target: " bear ", rolls: [3] }).ok).toBe(false);
    const hit = use(missed, "flurryStrike", "damage", { target: "Imp", rolls: [2] });
    expect(hit.play.monk?.effects.find(row => row.key === "flurry")?.amount).toBe(3);
    const done = ["Wolf", "Drake", "Scout"].reduce((pc, target) => use(pc, "flurryStrike", "miss", { target }), hit);
    expect(attempt(done, "flurryStrike", "miss", { target: "Another" }).ok).toBe(false);
    const redirected = use(fast, "oldRedirect", "redirect");
    expect(use(redirected, "luck", "cancel", { choices: ["Attack"] }).play.spent[focusId]).toBe(4);
  });
});
