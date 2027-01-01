import { spellAttackBonus } from "shared/domain/dnd5e/statChange.js";
import { expect, test } from "vitest";
import type { PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcConditionId, PcFeatureId, PcInventoryRow, PcPoolId, PcRest, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import { beastMaster, companion, rangerFixture, rebuilt } from "./pcRanger.testSupport.js";
import { primalBeastCasting, primalBeastStats, primalCompanion, settlePrimalBeast } from "./pcRangerBeast.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { projectPcSheet } from "./pcSheet.js";
import { validatePcSheetCommand } from "./pcSheetValidation.js";

const act = (sheet: PcSheet, action: PrimalBeastAction) => applyPcSheetCommand(sheet, { kind: "primalBeast", action, expected: sheet.revisions });
const sleep = (sheet: PcSheet, rest: PcRest) => applyPcSheetCommand(sheet, { kind: "rest", rest, expected: sheet.revisions });
/** The sheet an accepted command leaves. */
function after(sheet: PcSheet, result: ReturnType<typeof act>): PcSheet {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  const { change, revisions } = result;
  return projectPcSheet({ ...sheet, play: change.play ?? sheet.play, currentHp: change.currentHp ?? sheet.vitals.currentHp,
    inventory: sheet.inventory.items, revisions });
}
const run = (sheet: PcSheet, action: PrimalBeastAction) => after(sheet, act(sheet, action));
const beast = (sheet: PcSheet) => primalCompanion(sheet)!.beast!;
const summoned = (level = 7, wis = 16) => run(beastMaster(rangerFixture(level, wis)), { type: "summon", damage: "slashing" });
const slot = "slot:1" as PcPoolId;
const hurt = (sheet: PcSheet, amount: number) => run(sheet, { type: "damage", stamp: beast(sheet).stamp, amount });

test.each([
  // Ranger level, other class levels, Wisdom, then AC, attack, DC, STR save, Land HP, Sky HP and Strike bonus.
  [3, 0, 16, 16, 5, 13, 4, 20, 16, 5],
  [7, 0, 16, 16, 6, 14, 5, 40, 32, 5],
  [11, 0, 20, 18, 9, 17, 6, 60, 48, 7],
  [15, 0, 12, 14, 6, 14, 7, 80, 64, 3],
  // Another class raises the proficiency bonus but never the beast's HP or Hit Dice.
  [3, 6, 16, 16, 7, 15, 6, 20, 16, 5],
])("Ranger %i with %i other levels and Wisdom %i", (level, other, wis, ac, attack, dc, save, land, sky, bonus) => {
  const base = beastMaster(rangerFixture(level, wis));
  const build = structuredClone(base.build);
  if (other) build.classes.push({ id: "fighter" as PcClassId, origin: { name: "Fighter" }, level: other, hitDie: 10 });
  const sheet = rebuilt(base, build);
  const { grant } = primalCompanion(sheet)!;
  const casting = primalBeastCasting(sheet, grant);
  const stats = primalBeastStats("land", level, casting);
  expect(stats).toMatchObject({ ac, attack, dc, max: land, dice: level, die: 8, strike: { die: 8, bonus } });
  expect(stats.abilities[0]).toEqual({ ability: "str", score: 14, modifier: 2, check: save });
  expect(primalBeastStats("sky", level, casting)).toMatchObject({ max: sky, die: 6, strike: { die: 4, bonus: bonus + 1 } });
  expect(primalBeastStats("sea", level, casting)).toMatchObject({ max: land, darkvision: 90, strike: { die: 6, bonus } });
});

const strangers: Record<string, (build: PcSheet["build"]) => void> = {
  "level 2": build => { build.classes[0].level = 2; },
  "Demon Hunter": build => { build.classes[0].origin.catalogId = 3; },
  "another subclass": build => { build.classes[0].subclass!.catalogId = 40; },
  "typed subclass": build => { delete build.classes[0].subclass!.catalogId; },
  "another feature": build => { build.features.find(row => row.id === companion)!.source.catalogId = 41; },
  "typed feature": build => { delete build.features.find(row => row.id === companion)!.source.catalogId; },
  "no feature": build => { build.features = build.features.filter(row => row.id !== companion); },
  "another owner": build => { build.features.find(row => row.id === companion)!.classId = "other" as PcClassId; },
};
test.each(Object.keys(strangers))("%s gives no beast and ends a held one", name => {
  const held = summoned();
  const build = structuredClone(held.build);
  strangers[name](build);
  const next = rebuilt(held, build);
  expect(primalCompanion(next)).toBeUndefined();
  expect(act(next, { type: "summon", damage: "slashing" }).ok).toBe(false);
  expect(settlePrimalBeast(held.play, next.ranger?.beasts).primalBeast).toBeUndefined();
  expect(settlePrimalBeast(held.play, held.ranger?.beasts)).toBe(held.play);
});

test("the saved form decides the body and what its Strike can deal", () => {
  expect(act(beastMaster(rangerFixture(3), ""), { type: "summon", damage: "slashing" })).toMatchObject({ ok: false, issue: { message: expect.stringContaining("form") } });
  const sea = beastMaster(rangerFixture(3), "beast-of-the-sea");
  expect(act(sea, { type: "summon", damage: "slashing" }).ok).toBe(false);
  expect(beast(run(sea, { type: "summon", damage: "piercing" }))).toMatchObject({ form: "sea", hp: 20 });
  const sky = beastMaster(rangerFixture(3), "beast-of-the-sky");
  expect(act(sky, { type: "summon", damage: "piercing" }).ok).toBe(false);
  expect(beast(run(sky, { type: "summon", damage: "slashing" }))).toMatchObject({ form: "sky", hp: 16 });
});

test("a changed form waits for the next body, which gets a new stamp at a completed Long Rest", () => {
  const start = hurt(summoned(), 4);
  const build = structuredClone(start.build);
  build.features.find(row => row.id === companion)!.choices[0].selections = [{ key: "beast-of-the-sky", label: "Beast of the Sky" }];
  const changed = rebuilt(start, build);
  expect(beast(changed)).toMatchObject({ form: "land", hp: 36 });
  expect(act(changed, { type: "summon", damage: "slashing" }).ok).toBe(false);
  const { stamp } = beast(changed);
  const long = { kind: "long", completed: true } as const;
  expect(sleep(changed, { ...long, beast: { stamp, replace: "piercing" } }).ok).toBe(false);
  expect(sleep(changed, { ...long, beast: { stamp: stamp + 1, replace: "slashing" } })).toMatchObject({ ok: false, issue: { reason: "stale" } });
  const replaced = after(changed, sleep(changed, { ...long, beast: { stamp, replace: "slashing" } }));
  expect(beast(replaced)).toMatchObject({ form: "sky", hp: 32 });
  expect(beast(replaced).stamp).toBeGreaterThan(stamp);
  expect(act(replaced, { type: "damage", stamp, amount: 1 })).toMatchObject({ ok: false, issue: { reason: "stale" } });
});

test("temporary HP absorb damage first and end with the body", () => {
  const start = summoned();
  const { stamp } = beast(start);
  const guarded = run(start, { type: "tempHp", stamp, amount: 5 });
  expect(beast(hurt(guarded, 3))).toMatchObject({ hp: 40, tempHp: 2 });
  const hit = hurt(guarded, 8);
  expect(beast(hit).hp).toBe(37);
  expect(beast(hit).tempHp).toBeUndefined();
  expect(beast(run(hit, { type: "heal", stamp, amount: 99 })).hp).toBe(40);
  const fallen = hurt(guarded, 100);
  expect(beast(fallen)).not.toHaveProperty("tempHp");
  for (const type of ["damage", "heal", "tempHp"] as const) expect(act(fallen, { type, stamp, amount: 1 }).ok).toBe(false);
});

test("revival costs one slot of any level once, and the full HP come with the second step", () => {
  const start = summoned();
  const { stamp } = beast(start);
  const revive = { type: "revive", stamp, poolId: slot, withinHour: true } as const;
  const back = { type: "return", stamp, minutePassed: true } as const;
  expect(act(start, revive).ok).toBe(false);
  const fallen = hurt(start, 40);
  expect(act(fallen, back).ok).toBe(false);
  expect(act(fallen, { ...revive, poolId: "favored" as PcPoolId }).ok).toBe(false);
  const paid = run(fallen, revive);
  expect(paid.play.spent[slot]).toBe(1);
  expect(beast(paid)).toMatchObject({ hp: 0, returning: true, stamp });
  expect(act(paid, revive).ok).toBe(false);
  // A rest between the two steps neither finishes the revival nor refunds it.
  expect(beast(after(paid, sleep(paid, { kind: "long", completed: true })))).toEqual(beast(paid));
  const alive = run(paid, back);
  expect(beast(alive)).toMatchObject({ hp: 40, stamp });
  expect(beast(alive).returning).toBeUndefined();
  expect(alive.play.spent[slot]).toBe(1);
  expect(act(alive, back).ok).toBe(false);
  expect(beast(run(fallen, { ...revive, poolId: "slot:2" as PcPoolId })).returning).toBe(true);
  const empty = projectPcSheet({ ...fallen, play: { ...fallen.play, spent: { [slot]: 4 } }, inventory: [] });
  expect(act(empty, revive).ok).toBe(false);
});

test("a Short Rest spends the beast's own Hit Dice, and a Long Rest returns them and its HP but never raises the fallen", () => {
  const start = hurt(summoned(3), 15);
  const { stamp } = beast(start);
  const short = (hitDice: number[], id = stamp): PcRest => ({ kind: "short", completed: true, beast: { stamp: id, hitDice } });
  const rested = after(start, sleep(start, short([4, 1])));
  expect(beast(rested)).toMatchObject({ hp: 14, hitDiceSpent: 2 });
  expect(rested.play.spent).toEqual(start.play.spent);
  expect(sleep(start, short([9])).ok).toBe(false);
  expect(sleep(start, short([4], stamp + 1)).ok).toBe(false);
  expect(sleep(rested, short([1, 1])).ok).toBe(false);
  expect(sleep(start, short([8, 8, 8])).ok).toBe(false);
  expect(beast(after(start, sleep(start, { kind: "short", completed: true })))).toEqual(beast(start));
  const long = after(rested, sleep(rested, { kind: "long", completed: true }));
  expect(beast(long)).toMatchObject({ hp: 20 });
  expect(beast(long).hitDiceSpent).toBeUndefined();
  const fallen = hurt(start, 99);
  expect(sleep(fallen, short([4])).ok).toBe(false);
  expect(beast(after(fallen, sleep(fallen, { kind: "long", completed: true }))).hp).toBe(0);
  expect(beast(after(fallen, sleep(fallen, { kind: "long", completed: true, beast: { stamp, replace: "piercing" } }))).hp).toBe(20);
  // An interrupted rest gives neither.
  expect(beast(after(start, sleep(start, { kind: "long", completed: false })))).toEqual(beast(start));
});

test("a downed Ranger keeps the beast, and only death ends it", () => {
  const start = summoned();
  const { stamp } = beast(start);
  const died = { type: "ownerDied", stamp } as const;
  expect(act(start, died).ok).toBe(false);
  const down = after(start, applyPcSheetCommand(start, { kind: "setHp", hp: 0, expected: start.revisions }));
  expect(down.vitals.currentHp).toBe(0);
  expect(beast(down)).toEqual(beast(start));
  expect(run(down, died).play.primalBeast).toBeUndefined();
  const exhausted = after(start, applyPcSheetCommand(start, { kind: "setExhaustion", level: 6, expected: start.revisions }));
  expect(exhausted.play.primalBeast).toBeUndefined();
  const fallen = hurt(start, 40);
  const stunned = projectPcSheet({ ...fallen, inventory: [], play: { ...fallen.play, conditions: [{ id: "s" as PcConditionId, name: "Stunned" }] } });
  expect(act(stunned, { type: "revive", stamp, poolId: slot, withinHour: true }).ok).toBe(false);
});

test("a level gained raises the maximum and leaves the present HP", () => {
  const start = hurt(summoned(3), 5);
  const build = structuredClone(start.build);
  build.classes[0].level = 4;
  const next = rebuilt(start, build);
  expect(beast(next)).toEqual(beast(start));
  expect(beast(run(next, { type: "heal", stamp: beast(next).stamp, amount: 99 })).hp).toBe(25);
});

test("the later benefits follow their class awards, including when one is missing", () => {
  const entry = (level: number) => primalCompanion(summoned(level))!.grant;
  expect(entry(6).training).toBeUndefined();
  expect(entry(7).training).toBe(true);
  expect(entry(10).fury).toBeUndefined();
  expect(entry(11).fury).toBe(true);
  expect(entry(14).share).toBeUndefined();
  const sheet = summoned(15);
  const build = structuredClone(sheet.build);
  const fury = build.features.find(row => row.name === "Bestial Fury")!;
  fury.source.catalogId = undefined;
  const { grant } = primalCompanion(rebuilt(sheet, build))!;
  expect([grant.training, grant.fury, grant.share]).toEqual([true, undefined, true]);
});

test("the decoder accepts only whole, confirmed steps", () => {
  const read = (action: unknown) => validatePcSheetCommand({ kind: "primalBeast", action, expected: { build: 1, play: 1 } }).ok;
  const good: unknown[] = [{ type: "summon", damage: "slashing" }, { type: "damage", stamp: 2, amount: 1 }, { type: "tempHp", stamp: 2, amount: 0 },
    { type: "revive", stamp: 2, poolId: "slot:1", withinHour: true }, { type: "return", stamp: 2, minutePassed: true }, { type: "ownerDied", stamp: 2 }];
  expect(good.map(read)).toEqual(good.map(() => true));
  const bad: unknown[] = [{ type: "order", stamp: 2, order: "strike", cost: "bonus", maneuver: "strike" },
    { type: "share", stamp: 2, castAt: 5 }, { type: "markedHit", stamp: 2, applicationId: 1, quarryId: 3, die: "1d10" },
    { type: "summon", damage: "fire" }, { type: "summon", damage: "slashing", hp: 999 }, { type: "summon", damage: "slashing", form: "sky" },
    { type: "damage", amount: 1 }, { type: "damage", stamp: 2, amount: -1 }, { type: "damage", stamp: 2, amount: 0 }, { type: "revive", stamp: 2, poolId: "slot:1" },
    { type: "revive", stamp: 2, poolId: "slot:1", withinHour: false }, { type: "return", stamp: 2 }, { type: "replace", stamp: 2, damage: "slashing" }];
  expect(bad.map(read)).toEqual(bad.map(() => false));
});

test("a second copy added by hand does not displace the granted feature", () => {
  const start = beastMaster(rangerFixture(3));
  const build = structuredClone(start.build);
  const copy = structuredClone(build.features.find(row => row.id === companion)!);
  delete copy.source.applied;
  build.features.unshift({ ...copy, id: "copy" as PcFeatureId });
  expect(primalCompanion(rebuilt(start, build))?.grant.featureId).toBe(companion);
});

test("only a Dead condition that still holds ends the beast", () => {
  const start = beastMaster(rangerFixture(3));
  const now = Date.parse("2026-12-29T12:00:00Z");
  const dead = (expiresAt?: string) => ({ id: "dead" as PcConditionId, name: "Dead", ...(expiresAt && { expiresAt }) });
  const at = (sheet: PcSheet, command: Parameters<typeof applyPcSheetCommand>[1]) => after(sheet, applyPcSheetCommand(sheet, command, { asOf: now }));
  const past = "2026-12-29T11:00:00Z";
  const recovered = projectPcSheet({ ...start, inventory: [], asOf: now, play: { ...start.play, conditions: [dead(past)] } });
  const held = at(recovered, { kind: "primalBeast", action: { type: "summon", damage: "slashing" }, expected: recovered.revisions });
  expect(held.play.primalBeast).toMatchObject({ hp: 20 });
  const conditions = (condition: ReturnType<typeof dead>) => at(held, { kind: "setConditions", conditions: [condition], expected: held.revisions }).play.primalBeast;
  expect(conditions(dead(past))).toEqual(held.play.primalBeast);
  expect(conditions(dead("2026-12-29T13:00:00Z"))).toBeUndefined();
  expect(conditions(dead())).toBeUndefined();
});

test("casting items count for the Strike and the escape DC with or without an ordinary Ranger spell", () => {
  const start = beastMaster(rangerFixture(3), "beast-of-the-sea");
  const sickle: PcInventoryRow = { rowId: "sickle", name: "Moon Sickle", itemId: 78, item: { name: "Moon Sickle", source: "TCE" }, copy: { attuned: true }, equipped: true, quantity: 1,
    rules: { castingItem: "sickle", requiresAttunement: true, effects: [spellAttackBonus(1), { kind: "add", to: "dc", amount: 1, only: { purpose: "spell" } }] } };
  const [spell] = start.build.spellSources[0].spells;
  const numbers = (spells: PcSpell[]) => {
    const build = structuredClone(start.build);
    build.spellSources[0].spells = spells;
    const sheet = projectPcSheet({ ...rebuilt(start, build), inventory: [sickle] });
    const { attack, dc } = primalBeastCasting(sheet, primalCompanion(sheet)!.grant);
    return { attack, dc };
  };
  expect(numbers([spell])).toEqual({ attack: 6, dc: 14 });
  expect(numbers([])).toEqual({ attack: 6, dc: 14 });
  expect(numbers([{ ...spell, attackOverride: 11, dcOverride: 19 }])).toEqual({ attack: 6, dc: 14 });
});
