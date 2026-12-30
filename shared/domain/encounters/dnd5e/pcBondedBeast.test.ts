import { expect, test } from "vitest";
import type { BondedBeast, PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId, PcPoolId, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";
import { settleBeastAwards } from "./pcBeastAwards.js";
import { bondedAttack, bondedStats } from "./pcBondedBeast.js";
import { olderMaster, petHunter, printed, rangerFixture, rebuilt } from "./pcRanger.testSupport.js";
import { beastMastery, bondedCompanion, primalBeastCasting, primalBeastStats, primalCompanion, settlePrimalBeast } from "./pcRangerBeast.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { projectPcSheet } from "./pcSheet.js";
import { validatePcSheetCommand } from "./pcSheetValidation.js";

const wolf: BondedBeast["beast"] = {
  name: "Wolf", source: "MM", size: "medium", cr: 0.25, ac: 13, hp: 11, hpFormula: "2d8 + 2", speeds: { walk: 40 },
  abilityScores: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 }, skills: { perception: "+3", stealth: "+4" }, passivePerception: 13,
  actions: [{ name: "Bite", description: "Melee Weapon Attack: +4 to hit, reach 5 ft., one target. Hit: 7 (2d4 + 2) piercing damage.", actionType: "action" }],
};
const badger: BondedBeast["beast"] = { ...wolf, name: "Giant Badger", hp: 13, hpFormula: "2d8 + 4", abilityScores: { ...wolf.abilityScores, con: 15 },
  actions: [{ name: "Multiattack", description: "It makes two attacks.", actionType: "action" }] };
const companionBeasts = new Map([[50, wolf], [51, badger]]);

const act = (sheet: PcSheet, action: PrimalBeastAction) => applyPcSheetCommand(sheet, { kind: "primalBeast", action, expected: sheet.revisions }, { companionBeasts });
const sleep = (sheet: PcSheet, rest: PcRest) => applyPcSheetCommand(sheet, { kind: "rest", rest, expected: sheet.revisions });
function after(sheet: PcSheet, result: ReturnType<typeof act>): PcSheet {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  const { change, revisions } = result;
  return projectPcSheet({ ...sheet, play: change.play ?? sheet.play, currentHp: change.currentHp ?? sheet.vitals.currentHp, inventory: sheet.inventory.items, revisions });
}
const run = (sheet: PcSheet, action: PrimalBeastAction) => after(sheet, act(sheet, action));
const bonded = (level = 3, beastId = 50) => run(olderMaster(rangerFixture(level), "phb"), { type: "bond", beastId });
const beast = (sheet: PcSheet) => bondedCompanion(sheet)!.beast!;
const hurt = (sheet: PcSheet, amount: number) => run(sheet, { type: "damage", stamp: beast(sheet).stamp, amount });
const long = { kind: "long", completed: true } as const;

test.each([
  // Ranger level and other levels, then AC, maximum HP, Bite and Stealth.
  [3, 0, 15, 12, "+6", "2d4 +4 piercing", "+6"],
  [7, 0, 16, 28, "+7", "2d4 +5 piercing", "+7"],
  [11, 0, 17, 44, "+8", "2d4 +6 piercing", "+8"],
  [15, 0, 18, 60, "+9", "2d4 +7 piercing", "+9"],
  // Another class raises the Proficiency Bonus and never the HP.
  [3, 6, 17, 12, "+8", "2d4 +6 piercing", "+8"],
])("a Wolf with a level %i Ranger and %i other levels", (level, other, ac, max, attack, damage, stealth) => {
  const base = bonded(level);
  const build = structuredClone(base.build);
  if (other) build.classes.push({ id: "fighter" as PcClassId, origin: { name: "Fighter" }, level: other, hitDie: 10 });
  const sheet = rebuilt(base, build);
  const { proficiency } = sheet.calculated;
  const stats = bondedStats(beast(sheet), level, proficiency);
  expect(stats).toMatchObject({ ac, max, dice: 2, die: 8, con: 1, passivePerception: 13 + proficiency });
  expect(stats.skills).toContainEqual({ key: "stealth", bonus: stealth });
  expect(bondedAttack(wolf.actions![0], proficiency)).toEqual({ bonus: attack, damage });
});

test("a creature with more HP than four times the level keeps its own, and flat damage gains the bonus once", () => {
  expect(beast(bonded(3, 51)).hp).toBe(13);
  expect(bondedAttack({ name: "Bite", description: "Melee Weapon Attack: +0 to hit, reach 5 ft., one target. Hit: 1 piercing damage.", actionType: "action" }, 2))
    .toEqual({ bonus: "+2", damage: "3 piercing" });
  expect(bondedAttack(badger.actions![0], 2)).toBeUndefined();
});

test("only a death and eight hours lead to another beast, and the old one's orders never reach it", () => {
  const start = bonded(7);
  const { stamp } = beast(start);
  const next = { type: "bond", beastId: 51, stamp, hoursSpent: true } as const;
  expect(act(start, next)).toMatchObject({ ok: false, issue: { message: expect.stringContaining("alive") } });
  const down = hurt(start, 28);
  expect(act(down, { type: "bond", beastId: 51 })).toMatchObject({ ok: false, issue: { reason: "stale" } });
  expect(act(down, { type: "bond", beastId: 51, stamp })).toMatchObject({ ok: false, issue: { message: expect.stringContaining("8 hours") } });
  expect(act(down, { ...next, beastId: 52 }).ok).toBe(false);
  expect(beast(after(down, sleep(down, long)))).toEqual(beast(down));
  const second = run(down, next);
  expect(beast(second)).toMatchObject({ beast: { name: "Giant Badger" }, hp: 28 });
  expect(act(second, { type: "damage", stamp, amount: 1 })).toMatchObject({ ok: false, issue: { reason: "stale" } });
  // The table can still rule that a beast at 0 HP lives.
  expect(beast(run(down, { type: "heal", stamp, amount: 4 })).hp).toBe(4);
});

test("the bond has none of the Primal Companion's summons, slots or replacement", () => {
  const start = bonded();
  const { stamp } = beast(start);
  const down = hurt(start, 12);
  expect(act(down, { type: "summon" }).ok).toBe(false);
  expect(act(down, { type: "revive", stamp, poolId: "slot:1" as PcPoolId, withinHour: true }).ok).toBe(false);
  expect(act(down, { type: "return", stamp, minutePassed: true }).ok).toBe(false);
  expect(sleep(down, { ...long, beast: { stamp, replace: true } }).ok).toBe(false);
  expect(primalCompanion(start)).toBeUndefined();
});

test("rests use the creature's own Hit Dice and refuse those of another body", () => {
  const start = hurt(bonded(), 10);
  const { stamp } = beast(start);
  const short = (hitDice: number[], id = stamp): PcRest => ({ kind: "short", completed: true, beast: { stamp: id, hitDice } });
  expect(sleep(start, short([9])).ok).toBe(false);
  expect(sleep(start, short([1, 1, 1])).ok).toBe(false);
  expect(sleep(start, short([1], stamp + 1))).toMatchObject({ ok: false, issue: { reason: "stale" } });
  const rested = after(start, sleep(start, short([3, 1])));
  expect(beast(rested)).toMatchObject({ hp: 8, hitDiceSpent: 2 });
  const slept = beast(after(rested, sleep(rested, long)));
  expect(slept.hp).toBe(12);
  expect(slept.hitDiceSpent).toBeUndefined();
});

test("a lost level lowers the stored HP, and a lost or changed choice ends the body for good", () => {
  const start = bonded(7);
  const build = structuredClone(start.build);
  build.classes[0].level = 4;
  const lowered = rebuilt(start, build);
  expect(settlePrimalBeast(start.play, lowered.ranger?.beasts, build).bondedBeast?.hp).toBe(16);
  const other = olderMaster(rangerFixture(7), "tce");
  expect(settlePrimalBeast(start.play, other.ranger?.beasts, other.build)).not.toHaveProperty("bondedBeast");
  const summoned = run(other, { type: "summon" });
  expect(settlePrimalBeast(summoned.play, start.ranger?.beasts, start.build)).not.toHaveProperty("primalBeast");
});

test.each([[12, 1], [16, 3], [20, 5]])("TCE's beast adds the Proficiency Bonus where the revised one adds Wisdom (Wisdom %i)", (wis, modifier) => {
  const sheet = run(olderMaster(rangerFixture(7, wis), "tce", "beast-of-the-sea"), { type: "summon" });
  const { grant, beast: body } = primalCompanion(sheet)!;
  expect(body).toMatchObject({ form: "sea", printing: "tce", hp: 40 });
  expect(body).not.toHaveProperty("damage");
  const casting = primalBeastCasting(sheet, grant);
  const of = (form: "land" | "sea" | "sky") => primalBeastStats(form, 7, casting, undefined, grant.printing);
  expect(of("sea")).toMatchObject({ ac: 16, max: 40, darkvision: 60, attack: 3 + modifier, dc: 11 + modifier, strike: { name: "Binding Strike", die: 6, bonus: 5 } });
  expect(of("land")).toMatchObject({ strike: { name: "Maul", die: 8, bonus: 5, damage: "slashing" } });
  expect(of("sky")).toMatchObject({ max: 32, die: 6, strike: { name: "Shred", die: 4, bonus: 6, damage: "slashing" } });
});

test("TCE's beast takes no damage type, pays a slot to return and is replaced at a Long Rest", () => {
  const ready = olderMaster(rangerFixture(7), "tce");
  expect(act(ready, { type: "summon", damage: "slashing" }).ok).toBe(false);
  expect(act(ready, { type: "bond", beastId: 50 }).ok).toBe(false);
  const start = run(ready, { type: "summon" });
  const { stamp } = primalCompanion(start)!.beast!;
  const down = run(start, { type: "damage", stamp, amount: 40 });
  const paid = run(down, { type: "revive", stamp, poolId: "slot:1" as PcPoolId, withinHour: true });
  expect(paid.play.spent["slot:1" as PcPoolId]).toBe(1);
  expect(primalCompanion(run(paid, { type: "return", stamp, minutePassed: true }))!.beast).toMatchObject({ hp: 40, stamp });
  expect(sleep(down, { ...long, beast: { stamp, replace: "slashing" } }).ok).toBe(false);
  const next = primalCompanion(after(down, sleep(down, { ...long, beast: { stamp, replace: true } })))!.beast!;
  expect(next).toMatchObject({ hp: 40, printing: "tce" });
  expect(next.stamp).not.toBe(stamp);
});

test("the saved answer decides between the two, and a sheet without one never gets both", () => {
  const both = (answer?: "phb" | "tce") => {
    const base = olderMaster(rangerFixture(3), "tce");
    const build = structuredClone(base.build);
    build.features.push({ ...structuredClone(build.features.at(-1)!), id: "bond" as PcFeatureId, name: "Ranger's Companion",
      source: { catalogId: printed.bond, name: "Ranger's Companion", applied: [PC_AWARD_MARK + "subclass:ranger"] }, choices: [] });
    const heading = build.features.find(row => row.source.catalogId === printed.olderHeading)!;
    heading.choices = answer ? [{ key: "branch.replaces-ranger-s-companion", selections: [{ key: answer === "phb" ? "printed" : "replacement", label: "" }] }] : [];
    return rebuilt(base, build).ranger?.beasts;
  };
  expect(both("phb")).toMatchObject([{ printing: "phb" }]);
  expect(both("tce")).toMatchObject([{ printing: "tce" }]);
  expect(both()).toBeUndefined();
});

test.each(["phb", "tce"] as const)("a heading from before the award marks still leads to its %s companion, and a hand copy never does", kind => {
  const base = olderMaster(rangerFixture(3), kind);
  const build = structuredClone(base.build);
  for (const row of build.features) delete row.source.applied;
  expect(rebuilt(base, build).ranger?.beasts).toMatchObject([{ printing: kind }]);
  const catalogId = kind === "phb" ? printed.bond : printed.olderCompanion;
  const copied = structuredClone(base.build);
  const own = copied.features.find(row => row.source.catalogId === catalogId)!;
  copied.features = [...copied.features.filter(row => row !== own), { ...own, id: "copy" as PcFeatureId, from: undefined }];
  const settled = settleBeastAwards(base.build, copied, printed);
  expect(rebuilt(base, settled).ranger?.beasts).toBeUndefined();
});

test.each(["phb", "tce"] as const)("a Hunter's %s companion has no family, specialization or weapon mastery", kind => {
  const base = petHunter(6, true);
  const sheet = olderMaster(base, kind);
  const [grant] = sheet.ranger!.beasts!;
  expect(grant).toMatchObject({ printing: kind });
  expect(grant).not.toHaveProperty("warcraft");
  expect(beastMastery(sheet)).toBeUndefined();
  expect(act(sheet, { type: "summon", family: "bear" }).ok).toBe(false);
  expect(act(sheet, { type: "summon", mastery: "none" }).ok).toBe(false);
});

test("the decoder takes a bond only as whole, confirmed steps", () => {
  const read = (action: object) => validatePcSheetCommand({ kind: "primalBeast", action: { type: "bond", ...action }, expected: { build: 1, play: 1 } }).ok;
  expect([{ beastId: 5 }, { beastId: 5, stamp: 2, hoursSpent: true }].map(read)).toEqual([true, true]);
  for (const forged of [{ beastId: "5" }, { beastId: 0 }, {}, { beastId: 5, hoursSpent: false }, { beastId: 5, hp: 900 }, { beastId: 5, beast: wolf }]) {
    expect({ forged, ok: read(forged) }).toEqual({ forged, ok: false });
  }
});
