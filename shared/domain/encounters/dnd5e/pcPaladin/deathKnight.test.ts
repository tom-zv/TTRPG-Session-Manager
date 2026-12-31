import { describe, expect, test } from "vitest";
import type { EbonRune } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { knight, plan, step } from "./fixtures.testSupport.js";
import { paladinAfterLevel } from "./styleCantrips.js";

function rest(pc: PcSheet, kind: "long" | "short" = "long") {
  const result = applyPcSheetCommand(pc, { kind: "rest", rest: { kind, completed: true }, expected: pc.revisions });
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({ ...pc, inventory: [], play: result.change.play, revisions: result.revisions, currentHp: pc.vitals.currentHp });
}

const inscribe = (rune: EbonRune, weapon = "weapon:longsword") => ({ kind: "inscribe", weapon, rune } as const);
describe("Death Knight", () => {
  test("one inscription or transfer per Long Rest and one replacement per character level, restored by Undo", () => {
    const fresh = knight(3, "ebon");
    expect(plan(fresh, inscribe("Blood")).ok).toBe(false);
    const ready = rest(fresh);
    expect(plan(ready, inscribe("Blood", "weapon:longbow")).ok).toBe(false);
    const blood = step(ready, inscribe("Blood"));
    const moved = inscribe("Blood", "weapon:maul");
    expect(plan(rest(blood, "short"), moved).ok).toBe(false);
    const transferred = step(rest(blood), moved);
    expect(plan(transferred, inscribe("Unholy", moved.weapon)).ok).toBe(false);
    const build = { ...fresh.build, classes: [...fresh.build.classes, { ...fresh.build.classes[0], level: 1,
      id: "rogue" as typeof fresh.build.classes[0]["id"], origin: { name: "Rogue" }, subclass: undefined }] };
    const play = paladinAfterLevel(fresh.build, build, transferred.play);
    const higher = projectPcSheet({ ...transferred, build, play, inventory: [] });
    const next = step(higher, inscribe("Unholy", moved.weapon));
    expect(plan(next, inscribe("Frost", moved.weapon)).ok).toBe(false);
    const undone = reconcilePcPlayState(fresh.build, next.play, []);
    expect(undone.paladin?.forging?.inscribed).toEqual(transferred.play.paladin?.forging?.inscribed);
  });

});
