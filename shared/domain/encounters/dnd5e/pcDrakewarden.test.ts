import { expect, test } from "vitest";
import type { PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcPoolId, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { drakeCompanion, drakeStats } from "./pcDrakewarden.js";
import { drakewarden, favored, printed, rebuilt } from "./pcRanger.testSupport.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { projectPcSheet } from "./pcSheet.js";

const summon = { type: "summonDrake", essence: "poison" } as const;
const breath = { type: "breath", damage: "lightning" } as const;
const first = "slot:1" as PcPoolId;
const pact = "pact:warlock" as PcPoolId;
const act = (sheet: PcSheet, action: PrimalBeastAction) => applyPcSheetCommand(sheet, { kind: "primalBeast", action, expected: sheet.revisions });
const rest = (sheet: PcSheet, rest: PcRest) => applyPcSheetCommand(sheet, { kind: "rest", rest, expected: sheet.revisions });
function after(sheet: PcSheet, result: ReturnType<typeof act>) {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  const { change, revisions } = result;
  return projectPcSheet({ ...sheet, play: change.play ?? sheet.play, currentHp: change.currentHp ?? sheet.vitals.currentHp, inventory: [], revisions });
}
const run = (sheet: PcSheet, action: PrimalBeastAction) => after(sheet, act(sheet, action));
function withWarlock(level: number, other: number) {
  const sheet = drakewarden(level);
  const build = structuredClone(sheet.build);
  build.classes.push({ id: "warlock" as PcClassId, origin: { name: "Warlock" }, level: other, hitDie: 8, spellcasting: "pact" });
  return rebuilt(sheet, build);
}

test.each([
  [3, 6, 20, 18, 5, 6, 7, 4, 0],
  [7, 1, 40, 17, 4, 5, 6, 3, 1],
  [11, 1, 60, 18, 5, 6, 7, 4, 1],
  [15, 2, 80, 20, 7, 8, 9, 6, 2],
])("the level %i Ranger's drake uses proficiency from %i other levels but only Ranger Hit Dice and Bite upgrades",
  (level, other, max, ac, dexSave, wisSave, attack, piercing, essenceDice) => {
    const sheet = run(withWarlock(level, other), summon);
    expect(sheet.play.drake?.hp).toBe(max);
    expect(drakeStats(drakeCompanion(sheet)!, sheet.calculated.proficiency)).toMatchObject({
      max, ac, dexSave, wisSave, attack, piercing, essenceDice, dice: level, die: 10, breathDice: level === 15 ? 10 : 8,
    });
  });

test("a paid replacement and Breath can use Pact Magic, once each, and never another feature or an exhausted slot", () => {
  let sheet = run(run(withWarlock(11, 5), summon), breath);
  const replace = { ...summon, stamp: sheet.play.drake!.stamp };
  expect(act(sheet, { ...replace, poolId: favored }).ok).toBe(false);
  expect(act(sheet, { ...breath, poolId: first }).ok).toBe(false);
  sheet = run(run(sheet, { ...replace, poolId: pact }), { ...breath, poolId: pact });
  expect(sheet.play.spent).toMatchObject({ [pact]: 2, "drake-companion": 1, "drake-s-breath": 1 });
  expect(act(sheet, { ...breath, poolId: pact }).ok).toBe(false);
  const low = run(withWarlock(11, 3), breath);
  expect(act(low, { ...breath, poolId: pact }).ok).toBe(false);
});

test("when no slots are left a lost drake stays gone, even after a rest", () => {
  const base = drakewarden(3);
  const body = run(rebuilt(base, base.build, { ...base.play, spent: { [first]: 3 } }), summon);
  const lost = run(body, { type: "damage", stamp: body.play.drake!.stamp, amount: 20 });
  expect(act(lost, { ...summon, poolId: first }).ok).toBe(false);
  expect(act(lost, summon).ok).toBe(false);
  expect(after(lost, rest(lost, { kind: "long", completed: true })).play.drake).toBeUndefined();
});

test("only the present drake spends its Hit Dice, and Long Rest heals it in place", () => {
  const start = run(drakewarden(3), summon);
  const stamp = start.play.drake!.stamp;
  const shield = run(start, { type: "tempHp", stamp, amount: 4 });
  const hurt = run(shield, { type: "damage", stamp, amount: 22 });
  expect(hurt.play.drake).toMatchObject({ hp: 2 });
  const short = { kind: "short", completed: true } as const;
  const rested = after(hurt, rest(hurt, { ...short, beast: { stamp, hitDice: [1, 1, 1] } }));
  expect(rested.play.drake).toMatchObject({ stamp, hp: 11, hitDiceSpent: 3 });
  expect(rested.vitals.currentHp).toBe(start.vitals.currentHp);
  expect(rest(rested, { ...short, beast: { stamp, hitDice: [2] } }).ok).toBe(false);
  expect(rest(hurt, { ...short, beast: { stamp, hitDice: [11] } }).ok).toBe(false);
  expect(rest(rested, { kind: "long", completed: true, beast: { stamp, replace: true } }).ok).toBe(false);
  const full = after(rested, rest(rested, { kind: "long", completed: true }));
  expect(full.play.drake).toEqual(start.play.drake);
  const next = run(full, { ...summon, stamp, essence: "acid" });
  expect(next.play.drake?.stamp).not.toBe(stamp);
  const injured = run(next, { type: "damage", stamp: next.play.drake!.stamp, amount: 12 });
  expect(rest(injured, { kind: "long", completed: false, completedShortRest: { beast: { stamp, hitDice: [2] } } }).ok).toBe(false);
});

test("a downed Ranger keeps the drake until death", () => {
  const start = run(drakewarden(), summon);
  const death = { type: "ownerDied", stamp: start.play.drake!.stamp } as const;
  expect(act(start, death).ok).toBe(false);
  const down = after(start, applyPcSheetCommand(start, { kind: "setHp", hp: 0, expected: start.revisions }));
  expect(down.play.drake).toEqual(start.play.drake);
  expect(run(down, death).play.drake).toBeUndefined();
  const dead = after(start, applyPcSheetCommand(start, { kind: "setExhaustion", level: 6, expected: start.revisions }));
  expect(dead.play.drake).toBeUndefined();
});

test("a namesake, an old Demon Hunter loan, a duplicate owner and a foreign pool cannot authorize a summon", () => {
  const start = drakewarden();
  for (const mutate of [
    (build: PcSheet["build"]) => { delete build.classes[0].subclass!.catalogId; },
    (build: PcSheet["build"]) => { build.classes[0].origin.catalogId = 3; },
    (build: PcSheet["build"]) => { build.classes.push({ ...build.classes[0], id: "other" as PcClassId, level: 3 }); },
    (build: PcSheet["build"]) => { build.pools.find(row => row.source.catalogId === printed.drake)!.scaling!.classId = "other" as PcClassId; },
  ]) {
    const build = structuredClone(start.build);
    mutate(build);
    const sheet = rebuilt(start, build);
    expect(act(sheet, summon).ok).toBe(false);
    expect(act(sheet, { ...summon, poolId: first }).ok).toBe(false);
  }
});
