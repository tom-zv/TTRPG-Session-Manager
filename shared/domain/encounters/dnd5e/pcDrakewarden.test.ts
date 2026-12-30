import { expect, test } from "vitest";
import type { PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId, PcManualPoolId, PcPoolId, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { drakeCompanion, drakeStats } from "./pcDrakewarden.js";
import { primalCompanion, settleRangerPlay } from "./pcRangerBeast.js";
import { companion, drakewarden, favored, petHunter, printed, rebuilt } from "./pcRanger.testSupport.js";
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

test("Make manual keeps the award's own use but never borrows a namesake or chooses between two links", () => {
  const base = drakewarden(3);
  const build = structuredClone(base.build);
  const counter = build.pools.find(row => row.resourceKey === "drake-companion")!;
  const award = build.features.find(row => row.poolIds?.includes(counter.id))!;
  delete counter.scaling;
  counter.capacity = 1;
  const manual = run(rebuilt(base, build), summon);
  expect(manual.play.spent[counter.id]).toBe(1);
  const duplicate = { ...counter, id: "duplicate" as PcManualPoolId };
  build.pools.push(duplicate);
  award.poolIds = [counter.id, duplicate.id];
  expect(act(rebuilt(base, build), summon).ok).toBe(false);
  award.poolIds = [duplicate.id];
  duplicate.source = { ...counter.source, catalogId: printed.breath };
  expect(act(rebuilt(base, build), summon).ok).toBe(false);
});

/** An older Ranger and Hunter pair, before new pairs were disallowed. */
function pair(drakeFirst: boolean) {
  const base = drakewarden(11);
  const build = structuredClone(base.build);
  const hunter = petHunter(3).build;
  const id = "hunter" as PcClassId;
  const entry = { ...hunter.classes[0], id };
  build.classes = drakeFirst ? [...build.classes, entry] : [entry, ...build.classes];
  const pet = hunter.features.find(row => row.id === companion)!;
  build.features.push({ ...pet, classId: id, source: { ...pet.source, applied: ["award.class:" + id] } });
  return build;
}

function save(sheet: PcSheet, build: PcSheet["build"]) {
  const play = settleRangerPlay(sheet.play, { stored: sheet.build, moved: sheet.build, build }, printed);
  return rebuilt(sheet, build, play);
}

const wolf = { type: "summon", family: "wolf", damage: "slashing" } as const;

test.each([true, false])("a paid, wounded drake survives a second companion award in either class order (Ranger first %s)", drakeFirst => {
  const firstBody = run(run(drakewarden(11), summon), breath);
  const paid = run(firstBody, { ...summon, stamp: firstBody.play.drake!.stamp, poolId: first });
  const stamp = paid.play.drake!.stamp;
  const wounded = run(paid, { type: "damage", stamp, amount: 13 });
  const both = save(wounded, pair(drakeFirst));
  expect(both.play.drake).toEqual(wounded.play.drake);
  expect(drakeCompanion(both)?.beast).toEqual(wounded.play.drake);
  expect(both.play.spent).toEqual(wounded.play.spent);
  expect(both.play.retiredDrakeUses).toBeUndefined();
  expect(primalCompanion(both)).toBeUndefined();
  expect(act(both, wolf).ok).toBe(false);
  expect(act(both, breath).ok).toBe(false);
  expect(rest(both, { kind: "long", completed: true, beast: { stamp, replace: "slashing", family: "wolf" } }).ok).toBe(false);
  const fallen = run(both, { type: "damage", stamp, amount: 47 });
  expect(drakeCompanion(fallen)).toBeUndefined();
  expect(run(fallen, wolf).play.primalBeast?.family).toBe("wolf");
  const healed = run(both, { type: "heal", stamp, amount: 1 });
  expect(healed.play.drake?.hp).toBe(48);
  const gone = save(healed, { ...both.build, features: both.build.features.filter(row => row.id !== wounded.play.drake!.featureId) });
  expect(gone.play.drake).toBeUndefined();
  expect(act(gone, { type: "damage", stamp, amount: 1 }).ok).toBe(false);
  expect(run(gone, wolf).play.primalBeast?.family).toBe("wolf");
  const retaken = save(gone, both.build);
  expect(drakeCompanion(retaken)).toBeUndefined();
  expect(retaken.play.spent).toEqual(wounded.play.spent);
});

test.each([true, false])("two Drakewardens keep only the living drake's owner (Ranger first %s)", rangerFirst => {
  const summoned = run(drakewarden(11), summon);
  const stamp = summoned.play.drake!.stamp;
  const paid = run(run(summoned, breath), { type: "damage", stamp, amount: 13 });
  const build = pair(rangerFirst);
  const hunter = build.classes.find(entry => entry.id === "hunter")!;
  hunter.subclass = paid.build.classes[0].subclass;
  const award = build.features.find(row => row.id === paid.play.drake!.featureId)!;
  const counter = build.pools.find(row => row.id === award.poolIds![0])!;
  const id = "second-summon" as PcManualPoolId;
  build.pools.push({ ...counter, id, scaling: { kind: "fixed", amount: 1, classId: hunter.id } });
  build.features = build.features.filter(row => row.id !== companion);
  build.features.push({ ...award, id: "second-drake" as PcFeatureId, classId: hunter.id, poolIds: [id],
    source: { ...award.source, applied: ["award.subclass:" + hunter.id] } });
  const both = save(paid, build);
  expect(both.play.drake).toEqual(paid.play.drake);
  expect(both.ranger?.drake).toEqual(paid.ranger?.drake);
  expect(both.play.spent).toEqual(paid.play.spent);
  expect(act(both, { ...summon, stamp }).ok).toBe(false);
  const lost = save(both, { ...build, features: build.features.filter(row => row.id !== award.id) });
  expect(lost.play.drake).toBeUndefined();
  expect(act(lost, { type: "heal", stamp, amount: 1 }).ok).toBe(false);
  expect(act(lost, summon).ok).toBe(false);
});

test("an existing Hunter pet keeps the only action when the Ranger gains Drakewarden", () => {
  const build = pair(true);
  const hunter = rebuilt(drakewarden(11), { ...build, features: build.features.filter(row => row.id === companion) });
  const pet = run(hunter, wolf);
  const both = save(pet, build);
  expect(primalCompanion(both)?.beast).toEqual(pet.play.primalBeast);
  expect(drakeCompanion(both)).toBeUndefined();
  expect(act(both, summon).ok).toBe(false);
  expect(act(both, breath).ok).toBe(false);
  const single = save(both, { ...build, features: build.features.filter(row => row.id !== companion) });
  expect(single.play.primalBeast).toBeUndefined();
  expect(run(single, summon).play.drake?.hp).toBe(60);
});
