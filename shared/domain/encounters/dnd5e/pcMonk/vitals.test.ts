import { describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand, calculatePcSheetPreview } from "../pcResources.js";
import { attempt, focusId, held, sheetOf, use } from "./monk.testSupport.js";
import { monkReactions } from "./reactions.js";

function board(sheet: PcSheet, condition?: string, hp = sheet.vitals.currentHp, failures = 0) {
  return sheetOf(sheet.build, {
    play: sheet.play, context: { ...sheet.context, authority: {
      kind: "live", encounterId: 8, instanceId: 1, operationVersion: 7, vitals: { ...sheet.vitals, currentHp: hp },
      combat: {
        conditions: condition ? [{ name: condition, duration: 1, startedOnRound: null }] : [],
        deathSaveSuccesses: 0, deathSaveFailures: failures, reactionSpent: false, isConcentrating: false,
      },
    } },
  });
}

describe("The Monk uses active conditions and HP even when the encounter does not carry them home", () => {
  const build = held(18, "elements", ["attune", "stride", "epitome", "superior", "deflect"]);
  const initial = sheetOf(build, {}, ["monk", "setHp"]);
  const active = use(use(initial, "attune", "activate", { choices: ["Cold"] }), "superior", "resist");
  test("a round-limited condition can be selected for restoration, healing or standing without changing carried vitals", () => {
    const base = sheetOf(held(10, "mercy", ["restoration", "healing", "physician"]));
    const poisoned = board(base, "Poisoned");
    const restored = use(poisoned, "restoration", "combat-0-poisoned");
    expect(restored.play.monk?.last).toMatchObject({ name: "Self-Restoration · End Poisoned", result: expect.stringContaining("combat board") });
    expect(restored.play.conditions).toEqual([]);
    expect(attempt(restored, "restoration", "combat-0-poisoned").ok).toBe(false);
    expect(attempt(board(base), "restoration", "combat-0-poisoned").ok).toBe(false);
    const healed = use(poisoned, "healing", "cure-combat-0-poisoned", { rolls: [3] });
    expect(healed.play.spent[focusId]).toBe(1);
    expect(healed.play.monk?.last?.result).toContain("condition removal on the combat board");
    expect(healed.play.conditions).toEqual([]);
    const brewer = board(sheetOf(held(6, "brews", ["leap"])), "Prone");
    expect(use(brewer, "leap", "stand").play.monk?.last?.result).toContain("condition removal on the combat board");
  });

  test("the same resistance, range, modes and controls change in the view, command and preview", () => {
    const moving = board(active, "Poisoned");
    expect(moving.calculated.defenses.resist).toHaveLength(12);
    expect(moving.calculated.attacks[0].range).toBe("15 ft");
    expect(moving.calculated.speeds).toEqual({ walk: 60, swim: 60, fly: 60 });
    expect(monkReactions(moving).size).toBe(1);
    expect(attempt(moving, "turn", "own").ok).toBe(false);
    for (const struck of [board(active, "Stunned"), board(active, "Paralyzed"), board(active, undefined, 0),
      board(active, undefined, 1, 3)]) {
      expect(struck.vitals.conditions).toEqual([]);
      for (const view of [struck.calculated, calculatePcSheetPreview(struck)]) {
        expect(view.defenses.resist).toEqual([]);
        expect(view.attacks[0].range).not.toBe("15 ft");
        expect(view.speeds).toEqual({ walk: 60 });
      }
      expect(monkReactions(struck).size).toBe(0);
      expect(attempt(struck, "superior", "resist").ok).toBe(false);
      expect(attempt(struck, "attune", "activate", { choices: ["Cold"] }).ok).toBe(false);
    }
  });

  test("incapacity removes Astral Arms from the attack list", () => {
    const arms = use(sheetOf(held(17, "astral", ["arms"])), "arms", "arms", { rolls: [2, 8] });
    const hidden = board(arms, "Unconscious");
    expect(arms.calculated.attacks.some(row => row.id === "unarmed:astral")).toBe(true);
    expect(hidden.calculated.attacks.some(row => row.id === "unarmed:astral")).toBe(false);
    expect(calculatePcSheetPreview(hidden).attacks).toEqual(hidden.calculated.attacks);
  });

  test("on a persistent sheet, healing after dropping to zero does not reactivate the effects", () => {
    const down = applyPcSheetCommand(active, { kind: "setHp", hp: 0, expected: active.revisions });
    if (!down.ok || !down.change.play) throw new Error("Missing retirement");
    const healed = sheetOf(build, { currentHp: 1, play: down.change.play });
    expect(healed.play.monk?.effects).toEqual([]);
    expect(healed.calculated.defenses.resist).toEqual([]);
    expect(healed.play.spent[focusId]).toBe(4);
    expect(attempt(healed, "superior", "resist").ok).toBe(true);
  });
});
