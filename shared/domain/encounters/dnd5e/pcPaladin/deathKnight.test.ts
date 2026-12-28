import { describe, expect, test } from "vitest";
import type { DeathKnightAction, EbonRune } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { inscribed, knight, plan, step } from "./fixtures.testSupport.js";
import { paladinAfterLevel } from "./styleCantrips.js";

function rest(pc: PcSheet, kind: "long" | "short" = "long") {
  const result = applyPcSheetCommand(pc, { kind: "rest", rest: { kind, completed: true }, expected: pc.revisions });
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({ ...pc, inventory: [], play: result.change.play, revisions: result.revisions, currentHp: pc.vitals.currentHp });
}

const inscribe = (rune: EbonRune, weapon = "weapon:longsword") => ({ kind: "inscribe", weapon, rune, held: true } as const);
const coil = {
  kind: "deathCoil", target: { kind: "other", name: "Mara", feet: 60, bloodied: true },
  visible: true, dice: 3, roll: 13, result: "saved", undead: false,
} satisfies DeathKnightAction;

describe("Death Knight", () => {
  test("Death Coil checks sight, dice, bonus action and Undead status before charging", () => {
    const pc = step(knight(1, "ebon"), { kind: "turn", step: "start" });
    for (const invalid of [{ ...coil, dice: 4 }, { ...coil, roll: 25 }, { ...coil, visible: false },
      { ...coil, target: { ...coil.target, feet: 61 } }, { ...coil, result: "healed" as const }]) {
      expect(plan(pc, invalid).ok).toBe(false);
    }
    expect(pc.play.spent).toEqual({});
    expect(plan(knight(), coil).ok).toBe(false);
    const after = step(pc, coil);
    expect(after.play.paladin?.last?.lines.join(" ")).toContain("6 necrotic");
    expect(after.play.paladin?.turn?.["bonus action"]).toBe("Death Coil");
    expect(plan(after, { ...coil, dice: 1, roll: 1 }).ok).toBe(false);
    expect(plan(rest(after, "short"), coil).ok).toBe(false);
    expect(plan(rest(after), coil).ok).toBe(true);
  });

  test("Improved Death Coil applies flat damage after a save, or adds the full Paladin level to healing", () => {
    const pc = knight(14, "ebon");
    expect(pc.calculated.creatureType).toBe("undead");
    expect(step(pc, coil).play.paladin?.last?.lines.join(" ")).toContain("9 necrotic");
    const unholy = inscribed("Unholy");
    expect(step(unholy, coil).play.paladin?.last?.lines).toContain("Ignore necrotic resistance");
    const stowed = step(unholy, { kind: "wield", wielded: false });
    expect(step(stowed, coil).play.paladin?.last?.lines).not.toContain("Ignore necrotic resistance");
    const healed = step(pc, { ...coil, result: "healed", target: { kind: "self" } });
    expect(healed.vitals.currentHp).toBe(51);
    const capped = step(healed, { ...coil, result: "healed", target: { kind: "self" }, dice: 1, roll: 3 });
    expect(capped.vitals.currentHp).toBe(60);
    expect(plan(capped, { ...coil, dice: 1, roll: 1 }).ok).toBe(false);
  });

  test("one inscription or transfer per Long Rest and one replacement per character level, restored by Undo", () => {
    const fresh = knight(3, "ebon");
    expect(plan(fresh, inscribe("Blood")).ok).toBe(false);
    const ready = rest(fresh);
    expect(plan(ready, { ...inscribe("Frost"), held: false }).ok).toBe(false);
    expect(plan(ready, inscribe("Blood", "weapon:longbow")).ok).toBe(false);
    const blood = step(ready, inscribe("Blood"));
    expect(blood.vitals.tempHp).toBe(6);
    const moved = inscribe("Blood", "weapon:maul");
    expect(plan(rest(blood, "short"), moved).ok).toBe(false);
    const transferred = step(rest(blood), moved);
    expect(transferred.vitals.tempHp).toBe(6);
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

  test("Blood only triggers on a finishing blow with the rune wielded and respects the temporary HP decision", () => {
    const pc = step(rest(knight(9, "ebon")), inscribe("Blood"));
    const full = projectPcSheet({ ...pc, inventory: [], play: { ...pc.play, tempHp: 20 } });
    const action = { kind: "blood", enemy: "Warlock", reducedToZero: true, temporary: "replace" } as const;
    expect(plan(full, { ...action, temporary: undefined }).ok).toBe(false);
    expect(plan(full, { ...action, reducedToZero: false }).ok).toBe(false);
    expect(plan(step(full, { kind: "wield", wielded: false }), action).ok).toBe(false);
    expect(step(full, { ...action, temporary: "keep" }).vitals.tempHp).toBe(20);
    expect(step(full, action).vitals.tempHp).toBe(12);
    expect(rest(full).vitals.tempHp).toBe(12);
  });
});
