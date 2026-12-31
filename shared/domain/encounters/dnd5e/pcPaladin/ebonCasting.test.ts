import { describe, expect, test, vi } from "vitest";
import type { EbonCasting, PaladinAction, PaladinAttack, PaladinCast } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { inscribed, plan, step } from "./fixtures.testSupport.js";
import type { EbonSpell } from "./ebonCasting.js";
import { boardBloodHp, carryPaladinHp } from "./vampiric.js";

const start = { kind: "turn", step: "start" } as const;
const hostile = { name: "Harpy", feet: 5, saved: false };
const other = { name: "Ogre", feet: 10, saved: true };
const lines = (pc: PcSheet) => pc.play.paladin?.last?.lines.join(", ");

function cast(sheet: PcSheet, name: EbonSpell, level?: number): PaladinCast {
  const spell = sheet.calculated.spells.find(row => row.name === name)!;
  return { spellId: spell.id, sourceId: spell.sourceId, payment: { kind: "slot", poolId: `slot:${level ?? spell.level}` } };
}
function area(sheet: PcSheet, name: EbonSpell, level?: number): Extract<EbonCasting, { kind: "ebonSpell" }> {
  return { kind: "ebonSpell", cast: cast(sheet, name, level), targets: [hostile, other], placed: true };
}

describe("Oath spells", () => {
  test("Grip and Chains enforce sight, range, timing, payment and scaling", () => {
    const pc = step(inscribed("Frost"), start);
    const grip = { ...area(pc, "Death Grip"), targets: [hostile], visible: true };
    for (const invalid of [{ ...grip, visible: false }, { ...grip, targets: [] }, { ...grip, targets: [hostile, other] },
      { ...grip, targets: [{ ...hostile, feet: 31 }] }]) expect(plan(pc, invalid).ok).toBe(false);
    const pulled = step(pc, grip);
    expect(lines(pulled)).toContain("5 ft.");
    expect(pulled.play.paladin?.turn?.["bonus action"]).toBe("Death Grip");
    const chains = { ...grip, cast: cast(pc, "Chains of Ice", 2), roll: 19 };
    expect(plan(pulled, chains).ok).toBe(false);
    expect(plan(pc, { ...chains, roll: 21 }).ok).toBe(false);
    expect(lines(step(pc, chains))).toContain("19 cold · Half Speed");
    const saved = step(pc, { ...chains, targets: [other] });
    expect(lines(saved)).toContain("9 cold");
    expect(lines(saved)).not.toContain("Half Speed");
    expect(saved.play.paladin?.turn?.action).toBe("Chains of Ice");
    expect(saved.play.spent["slot:2"]).toBe(1);
  });

  test("Decay curses only failed saves through the end of the next own turn, matching later attacks by target", () => {
    const pc = step(inscribed("Unholy"), start);
    const decay = { ...area(pc, "Death and Decay"), center: 60, visible: true, roll: 11 };
    for (const invalid of [{ ...decay, placed: false }, { ...decay, visible: false }, { ...decay, center: 61 }, { ...decay, roll: 13 },
      { ...decay, targets: [hostile, { ...hostile, name: "harpy" }] }, { ...decay, targets: [{ ...hostile, feet: 21 }] }]) {
      expect(plan(pc, invalid).ok).toBe(false);
    }
    const cursed = step(pc, decay);
    expect(lines(cursed)).toContain("Ogre · 5 necrotic");
    expect(cursed.play.paladin?.spells?.[0].cursed).toEqual(["Harpy"]);
    const next = step(cursed, start);
    const attack: PaladinAttack = { kind: "attack", weapon: "weapon:maul", grip: "two", mode: "normal", target: hostile,
      revision: 0, result: "hit", dice: [2, 4], decayRoll: 5 };
    expect(plan(next, { ...attack, target: { ...other, feet: 5 } }).ok).toBe(false);
    expect(lines(step(next, attack))).toContain("Death and Decay · 5 necrotic");
    expect(step(next, { kind: "turn", step: "end" }).play.paladin?.spells).toEqual([]);
  });

  test("Cold areas have distinct scaling, movement and resistance rules", () => {
    const pc = inscribed("Frost");
    const cone = { ...area(pc, "Frostscythe", 4), roll: 39 };
    expect(plan(pc, { ...cone, roll: 41 }).ok).toBe(false);
    const cold = step(pc, cone);
    expect(cold.play.paladin?.spells).toMatchObject([{ rounds: 10, detail: "−10 ft. Speed · Harpy" }]);
    expect(lines(cold)).toContain("Ogre · 19 cold");
    expect(lines(cold)).toContain("Ignore cold resistance");
    const winter = { ...area(pc, "Remorseless Winter", 5), roll: 47 };
    expect(plan(pc, { ...winter, roll: 49 }).ok).toBe(false);
    const stowed = step(pc, { kind: "wield", wielded: false });
    expect(lines(step(stowed, winter))).toContain("Ogre · 23 cold · Speed 10 ft.");
    expect(lines(step(stowed, winter))).not.toContain("Ignore cold");
  });

  test("a mid-combat cast quotes both board HP values and never absorbs a separate GM correction", () => {
    const pc = inscribed("Blood");
    function onBoard(sheet: PcSheet, currentHp: number, maxHp: number) {
      return projectPcSheet({ ...sheet, inventory: sheet.inventory.items, context: {
        ...sheet.context, capabilities: { ...sheet.context.capabilities, liveActions: true },
        authority: { kind: "live", encounterId: 1, instanceId: 2, operationVersion: 3,
          vitals: { ...sheet.vitals, currentHp, maxHp },
          combat: { deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false, conditions: [] } },
      } });
    }
    const active = step(onBoard(pc, 60, 60), { ...area(pc, "Vampiric Blood"), targets: [] });
    expect(active.vitals.maxHp).toBe(60);
    expect(lines(active)).toContain("60/70 HP");
    const action = { kind: "vampiricHeal", healing: 5, extra: 2 } as const;
    const receipt = step(active, action);
    expect(receipt.vitals.currentHp).toBe(60);
    expect(lines(receipt)).toContain("67/70 HP");
    expect(plan(onBoard(receipt, 70, 70), action).ok).toBe(false);
    for (const extra of [7, 2]) {
      const partial = onBoard(receipt, 60 + extra, 60 + extra);
      expect(boardBloodHp(partial, partial.play.paladin!)).toEqual({ currentHp: 60 + extra, maxHp: 70, active: true });
      expect(carryPaladinHp(partial.play, partial.vitals)).toMatchObject({
        currentHp: 60, maxHp: 60, play: { paladin: { spells: [{ blood: { above: extra } }] } },
      });
      const dropped = step(partial, { kind: "endSpell", index: 0 });
      expect(boardBloodHp(dropped, dropped.play.paladin!)).toEqual({ currentHp: 60, maxHp: 60, active: false });
      expect(carryPaladinHp(dropped.play, dropped.vitals)).toMatchObject({ currentHp: 60, maxHp: 60 });
      const edited = onBoard(dropped, 61, 63);
      expect(boardBloodHp(edited, edited.play.paladin!)).toBeUndefined();
      expect(carryPaladinHp(edited.play, edited.vitals)).toMatchObject({ currentHp: 61, maxHp: 63 });
      const renewed = step(partial, { ...area(pc, "Vampiric Blood"), targets: [] });
      expect(renewed.play.paladin?.bloodMaximum).toBe(70);
    }
    const raised = onBoard(receipt, 66, 75);
    expect(boardBloodHp(raised, raised.play.paladin!)).toBeUndefined();
    expect(carryPaladinHp(raised.play, raised.vitals)).toMatchObject({ currentHp: 66, maxHp: 75 });
    const applied = onBoard(receipt, 67, 70);
    expect(carryPaladinHp(applied.play, applied.vitals)).toMatchObject({
      currentHp: 60, maxHp: 60, play: { paladin: { spells: [{ blood: { above: 7 } }] } },
    });
    const ended = step(applied, { kind: "endSpell", index: 0 });
    expect(boardBloodHp(ended, ended.play.paladin!)).toEqual({ active: false, currentHp: 60, maxHp: 60 });
    const corrected = onBoard(ended, 64, 65);
    expect(boardBloodHp(corrected, corrected.play.paladin!)).toBeUndefined();
    expect(carryPaladinHp(corrected.play, corrected.vitals)).toMatchObject({ currentHp: 64, maxHp: 65 });
  });

  test("Vampiric Blood uses a temporary ceiling, counts each paid healing once and drops excess HP with the spell", () => {
    const pc = inscribed("Blood");
    const request = { ...area(pc, "Vampiric Blood", 2), targets: [] };
    const result = applyPcSheetCommand(pc, { kind: "cast", ...request.cast, expected: pc.revisions });
    expect(result.ok && result.change.play?.paladin?.spells).toMatchObject([{ focus: true, blood: { rank: 2, above: 0 } }]);
    const active = step(pc, request);
    expect(active.vitals).toMatchObject({ currentHp: 24, maxHp: 70 });
    const storm = { ...area(pc, "Bonestorm"), roll: 31, healing: 24 };
    expect(plan(active, { ...storm, healing: 25 }).ok).toBe(false);
    expect(plan(active, { ...storm, roll: 33 }).ok).toBe(false);
    const die = vi.fn(() => 4);
    const healed = applyPcSheetCommand(active, { kind: "paladin", action: storm, expected: active.revisions }, { rollDie: die });
    if (!healed.ok) throw new Error(JSON.stringify(healed.issue));
    expect(die).toHaveBeenCalledTimes(2);
    expect(healed.change.currentHp).toBe(56);
    expect(healed.change.play?.paladin?.last?.lines).toContain("Ogre · 15 necrotic");
    const paid = projectPcSheet({ ...active, inventory: [], ...healed.change, revisions: healed.revisions });
    const external = { kind: "vampiricHeal", healing: 9, extra: 12 } satisfies PaladinAction;
    expect(plan(paid, { ...external, extra: 13 }).ok).toBe(false);
    const full = step(paid, external);
    expect(full.play.paladin?.spells?.[0].blood?.above).toBe(10);
    const loaded = projectPcSheet({ ...full, inventory: [], currentHp: 60 });
    expect(loaded.vitals.currentHp).toBe(70);
    expect(loaded.entity.hp).toBe(60);
    const short = applyPcSheetCommand(loaded, { kind: "rest", expected: loaded.revisions, rest: { kind: "short", completed: true } });
    expect(short).toMatchObject({ ok: true, change: { currentHp: 60 }, rest: { healed: 0 } });
    const poolId = loaded.calculated.pools.find(pool => pool.kind === "hitDie")!.id;
    const denied = applyPcSheetCommand(loaded, { kind: "rest", expected: loaded.revisions,
      rest: { kind: "short", completed: true, hitDice: [{ poolId, roll: 8 }] } });
    expect(denied.ok).toBe(false);
    expect(applyPcSheetCommand(active, { kind: "rest", expected: active.revisions, rest: { kind: "long", completed: true } }))
      .toMatchObject({ ok: true, change: { currentHp: 60 }, rest: { healed: 36 } });
    const hit = applyPcSheetCommand(loaded, { kind: "damage", expected: loaded.revisions, amount: 7 }, { rollDie: die });
    if (!hit.ok) throw new Error(JSON.stringify(hit.issue));
    expect(hit.change.play?.paladin?.spells?.[0]).toMatchObject({ blood: { above: 3 }, saves: [10] });
    const hurt = projectPcSheet({ ...loaded, inventory: [], play: hit.change.play, revisions: hit.revisions, currentHp: 60 });
    expect(hurt.vitals.currentHp).toBe(63);
    expect(step(hurt, { kind: "focusSave", total: 9 }).vitals).toMatchObject({ currentHp: 60, maxHp: 60 });
    expect(die).toHaveBeenCalledTimes(2);
  });
});
