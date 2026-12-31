import { expect, test } from "vitest";
import type { PcCondition, PcSheet } from "shared/DTO/pcSheets/types.js";
import { druidFixture, id, plan, rest, run, use } from "./fixture.testSupport.js";

const pass = (sheet: PcSheet, rounds: 10 | 100 | 600) => use(sheet, { kind: "passTime", rounds });

test("the cube ends before the spores, a Zombie outlasts them and duration alone never consumes temporary HP", () => {
  const first = use(druidFixture(14, "spores"), { kind: "symbiosis" });
  const before = use(use(first, { kind: "spread" }), { kind: "infest" });
  expect(before.play.druid?.clocks?.map(row => row.rounds)).toEqual([100, 10, 600]);
  const cube = pass(before, 10);
  expect(cube.play.druid?.symbiosis).toBe("halo");
  expect(cube.play.druid?.clocks?.map(row => row.rounds)).toEqual([90, 590]);
  const halo = pass(cube, 100);
  expect(halo.play.druid?.symbiosis).toBeUndefined();
  expect(halo.vitals.tempHp).toBe(56);
  expect(halo.play.druid?.zombies).toBe(1);
  expect(pass(halo, 600).play.druid?.zombies).toBeUndefined();
});

test("a released creature cannot be healed back into Faithful Summons after expiry or death", () => {
  const shepherd = druidFixture(14, "shepherd", { hp: 0 });
  const creatures = use(shepherd, { kind: "summons", beasts: [1, 2, 3, 4] });
  const lost = use(creatures, { kind: "summonHp", index: 1, hp: 0 });
  const heal = (sheet: PcSheet, index: number) => plan(sheet, { kind: "druid", action: { kind: "summonHp", index, hp: 10 } });
  expect(heal(lost, 1).ok).toBe(false);
  expect(heal(lost, 3).ok).toBe(true);
  const expired = pass(lost, 600);
  expect(expired.play.druid?.summonsExpired).toBe(true);
  expect(heal(expired, 3).ok).toBe(false);
});

test("changing a constellation never refreshes it and passing time is refused in combat", () => {
  const active = use(druidFixture(14, "stars"), { kind: "stars", constellation: "archer" });
  const dragon = use(pass(active, 10), { kind: "switchStars", constellation: "dragon" });
  expect(dragon.play.druid?.clocks?.[0]?.rounds).toBe(90);
  expect(pass(dragon, 100).play.druid?.constellation).toBeUndefined();
  const live: PcSheet = { ...dragon, context: { ...dragon.context, capabilities: { ...dragon.context.capabilities, liveActions: true },
    authority: { kind: "live", encounterId: 4, instanceId: 3, operationVersion: 7, currentRound: 5, vitals: dragon.vitals,
      combat: { reactionSpent: false, conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, isConcentrating: false } } } };
  for (const action of [{ kind: "passTime", rounds: 10 }, { kind: "newTurn" }] as const) {
    expect(plan(live, { kind: "druid", action })).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
  }
});

test("Feral Prowl and Roar end independently of the Wild Shape they granted", () => {
  const ready = druidFixture(15, "moon", { warcraft: true });
  const cast = (name: string) => use(ready, { kind: "shape", form: "cat", spell: { spellId: id(name), slot: "slot:2" } });
  const prowling = use(cast("prowl"), { kind: "newTurn" });
  expect(prowling.play.druid?.shape?.spell).toBe("prowl");
  const after = pass(prowling, 10);
  expect(after.play.druid?.shape?.form).toBe("cat");
  expect(after.play.druid?.shape?.spell).toBeUndefined();
  const rested = run(after, rest("short"));
  expect(rested.play.druid?.clocks).toEqual([{ effect: "shape", rounds: 3589 }]);
  expect(rested.play.druid?.shape?.hours).toBe(6);
  expect(use(cast("roar"), { kind: "newTurn" }).play.druid?.shape?.spell).toBeUndefined();
});

test("an incapacitated Druid can still have a Wildfire spirit, a dead Druid cannot", () => {
  const spirit = use(druidFixture(14, "wildfire"), { kind: "wildfire" });
  const down = run(spirit, { kind: "setHp", hp: 0 });
  expect(down.play.druid?.spiritHp).toBe(75);
  expect(pass(down, 600).play.druid?.spiritHp).toBeUndefined();
  const dead = run(down, { kind: "setConditions", conditions: [{ id: "dead" as PcCondition["id"], name: "Dead" }] });
  expect(dead.play.druid?.spiritHp).toBeUndefined();
  expect(dead.play.druid?.clocks).toBeUndefined();
});
