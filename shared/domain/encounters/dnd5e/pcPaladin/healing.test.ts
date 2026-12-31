import { describe, expect, test } from "vitest";
import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcClassId, PcSheetContext } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet, reconcilePcPlayState } from "../pcSheet.js";
import { auraFor } from "./aura.js";
import { CHANNEL, HANDS, knight, plan, step } from "./fixtures.testSupport.js";
import { healingSelf } from "./healing.js";
import { paladinOf } from "./traits.js";

describe("Paladin healing and auras", () => {
  test("the live encounter supplies both lasting and combat-only conditions. A spend cannot overwrite either", () => {
    const sheet = knight(14, "devotion", ["Blinded"]);
    const authority: PcSheetContext["authority"] = {
      kind: "live", encounterId: 2, instanceId: 3, operationVersion: 45, vitals: { ...sheet.vitals, currentHp: 9, conditions: [] },
      combat: { deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false,
        conditions: [{ name: "Poisoned", duration: 3, startedOnRound: 1 }] },
    };
    const context = { ...sheet.context, authority, capabilities: { ...sheet.context.capabilities, liveActions: true } };
    const current = projectPcSheet({ ...sheet, inventory: sheet.inventory.items, context });
    const heal: PaladinAction = { kind: "hands", hp: 2, remove: ["Poisoned"], target: healingSelf(current) };
    expect(plan(current, { ...heal, target: { kind: "self" } })).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    const after = step(current, heal);
    expect(after.vitals).toEqual(authority.vitals);
    expect(after.play.conditions).toEqual(sheet.play.conditions);
    expect(after.play.spent[HANDS]).toBe(7);
    const changed = projectPcSheet({ ...sheet, inventory: sheet.inventory.items, context: { ...context, authority: { ...authority, vitals: { ...authority.vitals, currentHp: 5 } } } });
    expect(plan(changed, heal)).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    const down = projectPcSheet({ ...sheet, inventory: sheet.inventory.items, context: { ...context, authority: { ...authority,
      combat: { ...authority.combat, conditions: [{ name: "Unconscious", duration: null, startedOnRound: null }] } } } });
    expect(down.calculated.saves.dex.derived).toBe(current.calculated.saves.dex.derived - 3);
    expect(plan(down, { kind: "sense" }).ok).toBe(false);
    const knockedOut = projectPcSheet({ ...sheet, inventory: [], context: { ...context, authority: { ...authority,
      vitals: { ...authority.vitals, currentHp: 0 } } } });
    expect(knockedOut.calculated.saves.dex.derived).toBe(down.calculated.saves.dex.derived);
    expect(knockedOut.vitals.conditions).toEqual([]);
    expect(plan(knockedOut, { kind: "sense" }).ok).toBe(false);
    const zero = projectPcSheet({ ...sheet, inventory: [], currentHp: 0 });
    expect(zero.calculated.saves.dex.derived).toBe(down.calculated.saves.dex.derived);
  });

  test("an overlapping aura replaces the chosen bonus and Genies switch only their own resistance", () => {
    const pc = knight(7, "genies");
    pc.entity.resistances = [{ damageType: "fire" }];
    const first = step(pc, { kind: "element", element: "cold" });
    expect(first.calculated.defenses.resist.map(row => row.value)).toEqual(["fire", "cold"]);
    const other = step(first, { kind: "protection", from: { name: "Ariel", bonus: 2 } });
    expect(other.calculated.saves.dex.derived).toBe(pc.calculated.saves.dex.derived - 1);
    const second = step(other, { kind: "element", element: "thunder" });
    expect(second.calculated.defenses.resist.map(row => row.value)).toEqual(["fire", "thunder"]);
    const next = { ...second.build, classes: [{ ...second.build.classes[0], level: 5 }] };
    expect(reconcilePcPlayState(next, second.play).paladin).toEqual({ owner: next.classes[0].id });
  });

  test("range, allegiance, cover and separate oath eligibility are checked for the actual recipient", () => {
    const testAt = (level: number) => {
      const sheet = knight(level, "ancients");
      return (feet: number, totalCover = false) => auraFor(sheet, paladinOf(sheet.build)!, { role: "ally", feet, totalCover });
    };
    expect(testAt(17)(10)).toContain("Resist necrotic, psychic and radiant");
    expect(testAt(17)(11)).toEqual([]);
    expect(testAt(18)(30)).toHaveLength(3);
    expect(testAt(18)(30, true)).toEqual([]);
    const hate = knight(18, "oathbreaker", ["Paralyzed"]);
    expect(auraFor(hate, paladinOf(hate.build)!, { role: "enemy", feet: 30, fiendOrUndead: true })).toHaveLength(1);
    expect(auraFor(hate, paladinOf(hate.build)!, { role: "enemy", feet: 30 })).toEqual([]);
  });

  test("Holy counts actual healing, not points spent on cleansing, excess HP or the Beacon itself", () => {
    const sheet = knight(15, "holy");
    const ally = { name: "Vale", feet: 60 };
    expect(plan(sheet, { kind: "beacon", ally: { ...ally, feet: 61 } }).ok).toBe(false);
    const lit = step(sheet, { kind: "beacon", ally });
    const target = { kind: "other", name: "Echo", feet: 5, missing: 7, bloodied: true } as const;
    const action: PaladinAction = { kind: "hands", target, remove: ["Blinded", "Poisoned"], hp: 5, light: 6 };
    const after = step(lit, action);
    expect(after.play.spent).toEqual({ [HANDS]: 15, [CHANNEL]: 1 });
    expect(after.play.paladin?.last?.lines).toContain("Beacon · Vale regains 3 HP");
    expect(after.vitals).toEqual(sheet.vitals);
    expect(step(after, { ...action, target: { ...target, name: "vale" } }).play.paladin?.last?.lines.join(" ")).not.toContain("Beacon");
    expect(plan(lit, { ...action, target: { ...target, bloodied: false } }).ok).toBe(false);
    expect(plan(lit, { ...action, target: { ...target, feet: 10 } }).ok).toBe(false);
    expect(step(after, { kind: "infusion", radiant: 99 }).play.spent).toEqual({ [CHANNEL]: 1 });
  });

  test("wrong ownership, manual counters, a removed link or a different Paladin level cannot authorize a cost", () => {
    const pc = knight(3);
    pc.build.pools.find(row => row.id === CHANNEL)!.scaling!.classId = "cleric" as PcClassId;
    expect(plan(pc, { kind: "sense" }).ok).toBe(false);
    const mislinked = knight(3);
    paladinOf(mislinked.build)!.traits.sense!.poolIds = [HANDS];
    expect(plan(mislinked, { kind: "sense" }).ok).toBe(false);
    const manual = knight(3);
    delete manual.build.pools.find(row => row.id === CHANNEL)!.scaling;
    expect(plan(manual, { kind: "sense" }).ok).toBe(false);
    const lowered = knight(14);
    lowered.build.classes[0].level = 13;
    expect(plan(lowered, { kind: "hands", target: { kind: "other", feet: 5, name: "Echo", bloodied: false }, hp: 0, remove: ["Blinded"] }).ok).toBe(false);
    delete lowered.build.classes[0].origin.applied;
    expect(plan(lowered, { kind: "sense" }).ok).toBe(false);
  });
});
