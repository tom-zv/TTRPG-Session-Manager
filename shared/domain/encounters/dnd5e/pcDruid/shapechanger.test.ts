import { describe, expect, test } from "vitest";
import type { PcCondition } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { reconcilePcPlayState } from "../pcSheet.js";
import { beast, cast, counter, druidAction, druidFixture, id, plan, pool, rest, run, use, ws } from "./fixture.testSupport.js";
import { fluidFormsPool, shiftingHp } from "./shapechanger.js";
import { acquired, shifter } from "./shapechanger.testSupport.js";

const boon = counter("fluid");

const shapechanger = { kind: "fluidForm", beastId: 1 } as const;

describe("Boon of Fluid Forms", () => {
  test("only the acquired EFA lineage can combine Shifting with Hardy, before the temp HP choice", () => {
    const own = shifter("Swiftstride");
    const shifted = use(own, { kind: "shifting" });
    expect(shifted.vitals.tempHp).toBe(32);
    expect(shifted.play.spent).toEqual({ [counter("shift")]: 1 });
    expect(plan(own, druidAction({ kind: "shifting", beasthide: 2 })).ok).toBe(false);
    expect(plan(shifter("Wildhunt", "MPMM"), druidAction({ kind: "shifting" })).ok).toBe(false);
    expect(plan(acquired(druidFixture(19)), druidAction({ kind: "shifting" })).ok).toBe(false);
    const moon = use(shifted, { kind: "shape", form: 0 });
    expect(moon.vitals.tempHp).toBe(77);
    expect(plan(moon, druidAction({ kind: "shifting" })).ok).toBe(false);
    const returned = use(moon, { kind: "leave" });
    const kept = use(returned, { kind: "shifting", keepTemp: true });
    expect(kept.vitals.tempHp).toBe(77);
    expect(kept.play.spent).toEqual({ [counter("shift")]: 2, [ws]: 1 });
    expect(pool(kept, boon).spent).toBe(0);
    expect(use(shifter(), { kind: "shifting", beasthide: 6 }).vitals.tempHp).toBe(38);
  });

  test("using the boon or Wild Shape does not cast a spell", () => {
    const moon = acquired(druidFixture(19, "moon"));
    for (const body of [druidAction(shapechanger), druidAction({ kind: "shape", form: 0 })]) {
      const result = plan(moon, body);
      expect(result.ok).toBe(true);
      expect(result).not.toHaveProperty("change.castSlot");
      expect(result).not.toHaveProperty("change.castsSpell");
    }
  });

  test("add 20 to this Wild Shape grant before choosing which temporary HP to keep", () => {
    const moon = acquired(druidFixture(19, "moon", { play: { tempHp: 92 } }));
    const wolf = use(moon, { kind: "shape", form: 0 });
    expect(wolf.vitals.tempHp).toBe(77);
    expect(pool(wolf, boon).current).toBe(1);
    expect(run(wolf, { kind: "damage", amount: 77 }).calculated.druidForm?.name).toBe("Wolf");
    expect(use(moon, { kind: "shape", form: 0, keepTemp: true }).vitals.tempHp).toBe(92);
    expect(use(acquired(druidFixture(19, "land")), { kind: "shape", form: 0 }).vitals.tempHp).toBe(39);
    expect(shiftingHp(0, boon)).toBe(0);
  });

  test("the cost of Wild Shape does not identify transformations, including spell-granted forms", () => {
    expect(use(acquired(druidFixture(19, "spores")), { kind: "symbiosis" }).vitals.tempHp).toBe(76);
    expect(use(acquired(druidFixture(19, "wildfire")), { kind: "wildfire" }).vitals.tempHp).toBe(0);
    expect(use(acquired(druidFixture(19, "stars")), { kind: "stars", constellation: "dragon" }).vitals.tempHp).toBe(0);
    const wow = acquired(druidFixture(19, "moon", { warcraft: true }));
    const prowl = use(wow, { kind: "shape", form: "cat", spell: { spellId: id("prowl"), slot: "slot:2" } });
    expect(prowl.vitals.tempHp).toBe(77);
    expect(pool(prowl, ws).spent).toBe(0);
    expect(use(wow, { kind: "tree", spellId: id("tree"), slot: "slot:8" }).vitals.tempHp).toBe(30);
  });

  test("a different class can take the Magic action, cast with its own slots, lose the form or revert, and recharge only after a Long Rest", () => {
    const wizard = acquired(druidFixture(19), true);
    const wolf = use(wizard, shapechanger);
    expect(wolf.vitals).toMatchObject({ tempHp: 30, currentHp: 42 });
    expect(pool(wolf, boon).current).toBe(0);
    expect(wolf.calculated.druidForm?.name).toBe("Wolf");
    expect(wolf.calculated.pools.find(p => p.id === ws)).toBeUndefined();
    expect(plan(wolf, cast("own")).ok).toBe(true);
    expect(plan(wolf, druidAction({ kind: "shape", form: 0 })).ok).toBe(false);
    const stunned = run(wolf, { kind: "setConditions", conditions: [{ id: "stun" as PcCondition["id"], name: "Stunned" }] });
    expect(stunned.calculated.druidForm?.name).toBe("Wolf");
    expect(run(stunned, { kind: "damage", amount: 30 }).calculated.druidForm).toBeUndefined();
    expect(run(wolf, { kind: "setTempHp", hp: 10 }).calculated.druidForm?.name).toBe("Wolf");
    expect(use(wolf, { kind: "leave" }).vitals.tempHp).toBe(30);
    const short = run(wolf, rest("short"));
    expect(short.calculated.druidForm).toBeUndefined();
    expect(plan(short, druidAction(shapechanger)).ok).toBe(false);
    expect(plan(run(short, rest("long")), druidAction(shapechanger)).ok).toBe(true);
  });

  test("Moon's class-only defenses do not carry over, and removing the feat or lowering the level retires its active snapshot", () => {
    const own = druidFixture(19);
    const moon = acquired(own);
    const wolf = use(moon, shapechanger);
    expect(wolf.calculated.ac.total).toBe(beast.ac);
    expect(wolf.calculated.saves.con.total).toBe(1);
    expect(pool(wolf, ws).spent).toBe(0);
    expect(reconcilePcPlayState(own.build, wolf.play).druid).toMatchObject({ known: [beast] });
    expect(reconcilePcPlayState(own.build, wolf.play).druid?.shape).toBeUndefined();
    expect(reconcilePcPlayState(own.build, wolf.play).druid?.fluid).toBeUndefined();
    expect(fluidFormsPool(acquired(druidFixture(18)).build)).toBeUndefined();
    const wizard = acquired(own, true);
    wizard.build.features.at(-1)!.source = { name: "Shapechanger", book: "PHB", catalogId: 500 };
    expect(plan(wizard, druidAction(shapechanger)).ok).toBe(false);
  });

  test("a CR 10 Monstrosity or Humanoid may be taken only via the boon, never as a Wild Shape, familiar or Shepherd summon", () => {
    const own = acquired(druidFixture(19, "shepherd"));
    const attempt = (creatureType: string, cr: number, action = druidAction(shapechanger)) =>
      applyPcSheetCommand(own, { ...action, expected: own.revisions }, {
        druidBeasts: new Map([[1, { ...beast, cr, creatureType, handbook: false }]]),
      });
    for (const kind of ["monstrosity", "humanoid", "beast"]) expect(attempt(kind, 10).ok).toBe(true);
    expect(attempt("humanoid", 11).ok).toBe(false);
    expect(attempt("dragon", 1).ok).toBe(false);
    expect(attempt("humanoid", 0, druidAction({ kind: "learn", beastId: 1, dmApproved: true })).ok).toBe(false);
    expect(attempt("monstrosity", 0, druidAction({ kind: "companion", beastId: 1 })).ok).toBe(false);
    const unconscious = run(own, { kind: "setHp", hp: 0 });
    expect(applyPcSheetCommand(unconscious, { kind: "druid", action: { kind: "summons", beasts: [1, 1, 1, 1] }, expected: unconscious.revisions },
      { druidBeasts: new Map([[1, { ...beast, creatureType: "humanoid" }]]) }).ok).toBe(false);
  });
});
