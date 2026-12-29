import { describe, expect, test } from "vitest";
import type { BeastMasteryAnswer, PrimalBeastAction, PrimalBeastLongRest } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { givenWeapon } from "./pcBeastMastery.js";
import { pcMasteryMark } from "./pcMastery.js";
import { PET_FAMILIES, PET_FAMILY_IDS, type PetFamily } from "./pcPetFamilies.js";
import { beastMaster, companion, petHunter, printed, rangerFixture, rebuilt } from "./pcRanger.testSupport.js";
import { activeSpecialization, beastMastery, beastMax, primalBeastCasting, primalBeastStats, primalCompanion, settlePrimalBeast } from "./pcRangerBeast.js";
import { applyPcSheetCommand } from "./pcResources.js";
import { projectPcSheet } from "./pcSheet.js";
import { validatePcSheetCommand } from "./pcSheetValidation.js";

const act = (sheet: PcSheet, action: PrimalBeastAction) => applyPcSheetCommand(sheet, { kind: "primalBeast", action, expected: sheet.revisions });
const sleep = (sheet: PcSheet, rest: PcRest) => applyPcSheetCommand(sheet, { kind: "rest", rest, expected: sheet.revisions });
function after(sheet: PcSheet, result: ReturnType<typeof act>): PcSheet {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  const { change, revisions } = result;
  return projectPcSheet({ ...sheet, play: change.play ?? sheet.play, currentHp: change.currentHp ?? sheet.vitals.currentHp, inventory: sheet.inventory.items, revisions });
}
const run = (sheet: PcSheet, action: PrimalBeastAction) => after(sheet, act(sheet, action));
const beast = (sheet: PcSheet) => primalCompanion(sheet)!.beast!;
const answer = (weapon: string): BeastMasteryAnswer => ({ ref: `class:${"ranger" as PcClassId}`, key: "weapon-mastery-1", weapon: `weapon:${weapon}` });
const summon = (sheet: PcSheet, family: PetFamily, mastery?: BeastMasteryAnswer) =>
  run(sheet, { type: "summon", family, damage: PET_FAMILIES[family].form === "sea" ? "piercing" : "slashing", tamed: true, ...(mastery && { mastery }) });
const long = (sheet: PcSheet, choice: Omit<PrimalBeastLongRest, "stamp">) => sleep(sheet, { kind: "long", completed: true, beast: { stamp: beast(sheet).stamp, ...choice } });
const short: PcRest = { kind: "short", completed: true };
const plainLong: PcRest = { kind: "long", completed: true };
const stats = (sheet: PcSheet) => {
  const { grant, level, beast: body } = primalCompanion(sheet)!;
  return primalBeastStats(body!.form, level, primalBeastCasting(sheet, grant), activeSpecialization(grant, body));
};

test("47 families give 48 forms, and each mastery belongs to the printed number of families", () => {
  const rows = PET_FAMILY_IDS.map(id => PET_FAMILIES[id]);
  expect(rows).toHaveLength(48);
  expect(new Set(rows.map(row => row.name)).size).toBe(47);
  const families = (mastery: string) => new Set(rows.filter(row => row.mastery === mastery).map(row => row.name)).size;
  expect(["Cleave", "Slow", "Graze", "Sap", "Vex", "Push"].map(families)).toEqual([11, 10, 9, 6, 6, 5]);
  expect(rows.filter(row => row.special).map(row => row.name)).toEqual(["Blood Beast", "Direhorn", "Feathermane", "Mechanized Animal", "Threshadon"]);
});

// One family for each of the nine pairs of a form and a specialization, with its own maximum at level 6 and its speed.
test.each([
  ["fox", "land", 35, "50 ft. · Climb 50 ft."], ["wolf", "land", 35, "40 ft. · Climb 40 ft."], ["crab", "land", 41, "40 ft. · Climb 40 ft."],
  ["moth", "sky", 28, "20 ft. · Fly 70 ft."], ["bat", "sky", 28, "10 ft. · Fly 60 ft."], ["dragonhawk", "sky", 34, "10 ft. · Fly 60 ft."],
  ["serpent-sea", "sea", 35, "15 ft. · Swim 70 ft."], ["frenzy", "sea", 35, "5 ft. · Swim 60 ft."], ["dolphin", "sea", 41, "5 ft. · Swim 60 ft."],
] as const)("%s decides the %s form and its specialization at 6, never at 5 or for Survival", (family, form, max, speed) => {
  const six = summon(petHunter(6), family);
  expect(beast(six)).toMatchObject({ family, form, hp: max });
  expect(stats(six)).toMatchObject({ max, speed });
  for (const plain of [petHunter(5), petHunter(6, true)]) {
    const sheet = summon(plain, family);
    expect(activeSpecialization(primalCompanion(sheet)!.grant, beast(sheet))).toBeUndefined();
    expect(act(sheet, { type: "spell", stamp: beast(sheet).stamp }).ok).toBe(false);
  }
});

test("a summon needs a family that can deal the damage, and a special family needs the GM's word", () => {
  const ready = petHunter(3);
  expect(act(ready, { type: "summon", damage: "slashing" }).ok).toBe(false);
  expect(act(ready, { type: "summon", damage: "piercing", family: "bat" }).ok).toBe(false);
  expect(act(ready, { type: "summon", damage: "slashing", family: "threshadon", tamed: true }).ok).toBe(false);
  expect(act(ready, { type: "summon", damage: "piercing", family: "threshadon" }).ok).toBe(false);
  expect(act(ready, { type: "summon", damage: "piercing", family: "threshadon", tamed: true }).ok).toBe(true);
  const ranger = beastMaster(rangerFixture(3));
  expect(act(ranger, { type: "summon", damage: "slashing", family: "wolf" }).ok).toBe(false);
  expect(act(ranger, { type: "summon", damage: "slashing", mastery: answer("longbow") }).ok).toBe(false);
});

test("Pet Specialization works only from its own subclass and only while its feature is held at level 6", () => {
  const specialized = (change: (build: PcSheet["build"]) => void) => {
    const held = petHunter(6);
    const build = structuredClone(held.build);
    change(build);
    return !!primalCompanion(rebuilt(held, build))?.grant.warcraft?.specialized;
  };
  expect(specialized(() => {})).toBe(true);
  expect(specialized(build => { build.classes[0].level = 5; })).toBe(false);
  expect(specialized(build => { build.classes[0].subclass!.catalogId = printed.beastMaster; })).toBe(false);
  expect(specialized(build => { build.features = build.features.filter(row => row.source.catalogId !== printed.petSpecialization); })).toBe(false);
  expect(specialized(build => { build.features.find(row => row.source.catalogId === printed.petSpecialization)!.classId = "other" as PcClassId; })).toBe(false);
  // The Hunter's own Beast Master on another class is a stranger.
  const ranger = petHunter(6);
  const build = structuredClone(ranger.build);
  build.classes[0].origin.catalogId = printed.ranger;
  expect(primalCompanion(rebuilt(ranger, build))).toBeUndefined();
});

test("leaving the 60 feet takes the extra maximum and the HP above it, and coming back restores only the maximum", () => {
  const start = summon(petHunter(8), "bear");
  const { stamp } = beast(start);
  const at = (sheet: PcSheet) => { const { grant, level } = primalCompanion(sheet)!; return { hp: beast(sheet).hp, max: beastMax(grant, beast(sheet), level) }; };
  expect(at(start)).toEqual({ hp: 53, max: 53 });
  const apart = run(start, { type: "distance", stamp, within: false });
  expect(at(apart)).toEqual({ hp: 45, max: 45 });
  expect(act(apart, { type: "spell", stamp }).ok).toBe(false);
  const back = run(apart, { type: "distance", stamp, within: true });
  expect(at(back)).toEqual({ hp: 45, max: 53 });
  expect(at(run(back, { type: "heal", stamp, amount: 99 }))).toEqual({ hp: 53, max: 53 });
  // The Ranger touches a fallen beast to bring it back, so it returns in range.
  const fallen = run(run(back, { type: "distance", stamp, within: false }), { type: "damage", stamp, amount: 99 });
  const paid = run(fallen, { type: "revive", stamp, poolId: "slot:1" as never, withinHour: true });
  expect(at(run(paid, { type: "return", stamp, minutePassed: true }))).toEqual({ hp: 53, max: 53 });
  expect(act(summon(petHunter(6, true), "bear"), { type: "distance", stamp, within: false }).ok).toBe(false);
});

test("the beast's spell is one use for its Ranger until a completed Long Rest, whatever body they have", () => {
  const start = summon(petHunter(6), "wolf");
  const used = run(start, { type: "spell", stamp: beast(start).stamp });
  expect(used.play).toEqual({ ...start.play, beastSpellSpent: true });
  const again = (sheet: PcSheet) => act(sheet, { type: "spell", stamp: beast(sheet).stamp }).ok;
  expect(again(used)).toBe(false);
  expect(again(after(used, sleep(used, short)))).toBe(false);
  expect(again(after(used, sleep(used, { kind: "long", completed: false })))).toBe(false);
  const died = run(after(used, applyPcSheetCommand(used, { kind: "setHp", hp: 0, expected: used.revisions })), { type: "ownerDied", stamp: beast(used).stamp });
  const up = after(died, applyPcSheetCommand(died, { kind: "setHp", hp: 5, expected: died.revisions }));
  expect(again(summon(up, "bear"))).toBe(false);
  expect(again(after(used, sleep(used, plainLong)))).toBe(true);
  expect(again(run(start, { type: "damage", stamp: beast(start).stamp, amount: 99 }))).toBe(false);
});

describe("the weapon mastery given up for the beast's", () => {
  test("comes with the first summon and then only with a completed Long Rest", () => {
    const start = summon(petHunter(3), "wolf", answer("longbow"));
    expect(beastMastery(start)).toMatchObject({ active: true, open: false, pick: { label: "Longbow" }, given: { property: "Slow" } });
    expect(givenWeapon(start.play, start.build)).toBe("weapon:longbow");
    const declined = summon(petHunter(3), "wolf");
    expect(beastMastery(declined)).toMatchObject({ active: false, open: false });
    expect(givenWeapon(declined.play, declined.build)).toBeUndefined();
    // Without the beast the closed choice stays closed at the next summon.
    const empty = projectPcSheet({ ...declined, play: { ...declined.play, primalBeast: undefined }, inventory: [] });
    const again: PrimalBeastAction = { type: "summon", family: "wolf", damage: "slashing", mastery: answer("longbow") };
    expect(act(empty, again).ok).toBe(false);
    expect(act(after(empty, sleep(empty, short)), again).ok).toBe(false);
    const slept = after(empty, sleep(empty, plainLong));
    expect(beastMastery(run(slept, again))).toMatchObject({ active: true, open: false });
    // The Long Rest's chance is over after the next rest, and so is the one that came with the feature.
    expect(act(after(slept, sleep(slept, short)), again).ok).toBe(false);
    const fresh = petHunter(3);
    expect(act(after(fresh, sleep(fresh, short)), again).ok).toBe(false);
    expect(act(after(fresh, sleep(fresh, plainLong)), again).ok).toBe(true);
  });

  test("a Long Rest can take, move or return it, and another family leaves it idle", () => {
    const start = summon(petHunter(3), "wolf");
    const taken = after(start, long(start, { mastery: answer("shortsword") }));
    expect(beast(taken)).toEqual(beast(start));
    expect(beastMastery(taken)).toMatchObject({ active: true, pick: { label: "Shortsword" }, given: { property: "Slow" } });
    const swapped = after(taken, long(taken, { replace: "slashing", family: "cat" }));
    expect(beastMastery(swapped)).toMatchObject({ active: false, pick: { label: "Shortsword" }, given: { property: "Slow" } });
    expect(givenWeapon(swapped.play, swapped.build)).toBe("weapon:shortsword");
    // A family with the same property uses it again.
    const crab = after(swapped, long(swapped, { replace: "slashing", family: "crab" }));
    expect(beastMastery(crab)?.active).toBe(true);
    const moved = after(crab, long(crab, { replace: "slashing", family: "bat", mastery: answer("longbow") }));
    expect(beastMastery(moved)).toMatchObject({ active: true, pick: { label: "Longbow" }, given: { property: "Vex" } });
    expect(beastMastery(after(moved, long(moved, { mastery: "none" })))).toMatchObject({ active: false, given: undefined });
    expect(long(start, {}).ok).toBe(false);
    expect(long(start, { family: "cat", mastery: "none" }).ok).toBe(false);
    expect(long(start, { mastery: answer("whip") }).ok).toBe(false);
    expect(beastMastery(run(moved, { type: "damage", stamp: beast(moved).stamp, amount: 99 }))?.active).toBe(false);
  });

  test("a changed answer pays in its place, and a feat or class that is gone ends it", () => {
    const base = petHunter(3);
    const withFeat = structuredClone(base.build);
    withFeat.features.push({ id: "master" as PcFeatureId, name: "Weapon Master", category: "feat", poolIds: [], paragraphs: [],
      source: { catalogId: 50, name: "Weapon Master", applied: [pcMasteryMark("mastery")] }, choices: [{ key: "mastery", selections: [{ key: "weapon:whip", label: "Whip" }] }] });
    const start = summon(rebuilt(base, withFeat), "wolf", { ref: `feature:${"master" as PcFeatureId}`, key: "mastery", weapon: "weapon:whip" });
    const edited = (change: (build: PcSheet["build"]) => void) => {
      const build = structuredClone(start.build);
      change(build);
      const next = rebuilt(start, build);
      return beastMastery(rebuilt(next, build, settlePrimalBeast(next.play, next.ranger?.beasts, build)));
    };
    const feat = (build: PcSheet["build"]) => build.features.find(row => row.name === "Weapon Master")!;
    expect(edited(build => { feat(build).choices[0].selections = [{ key: "weapon:pike", label: "Pike" }]; })).toMatchObject({ active: true, pick: { label: "Pike" } });
    expect(edited(build => { feat(build).choices = []; })).toMatchObject({ active: false, open: false, given: { weapon: "weapon:whip" } });
    expect(edited(build => { build.features = build.features.filter(row => row.name !== "Weapon Master"); })).toMatchObject({ active: false, open: false, given: undefined });
    const lost = structuredClone(start.build);
    lost.features = lost.features.filter(row => row.id !== companion);
    const settled = settlePrimalBeast(start.play, rebuilt(start, lost).ranger?.beasts, lost);
    expect(settled).not.toHaveProperty("beastMastery");
    expect(settled).not.toHaveProperty("primalBeast");
  });
});

test("a saved Hunter without the new fields gains nothing from a rest or a save", () => {
  const start = petHunter(6);
  expect(settlePrimalBeast(start.play, start.ranger?.beasts, start.build)).toBe(start.play);
  const rested = after(start, sleep(start, plainLong));
  expect(beastMastery(rested)).toMatchObject({ open: true, active: false, given: undefined });
  expect(rested.play.primalBeast).toBeUndefined();
  expect(rested.vitals.maxHp).toBe(start.vitals.maxHp);
  const ranger = beastMaster(rangerFixture(6));
  expect(after(ranger, sleep(ranger, plainLong)).play).not.toHaveProperty("beastMastery");
});

test("the decoder takes a family and never what follows from it", () => {
  const read = (action: unknown) => validatePcSheetCommand({ kind: "primalBeast", action, expected: { build: 1, play: 1 } }).ok;
  const wolf = { type: "summon", damage: "slashing", family: "wolf" };
  const good: unknown[] = [wolf, { ...wolf, mastery: answer("longbow") }, { ...wolf, tamed: true, mastery: "none" }, { type: "distance", stamp: 2, within: false }, { type: "spell", stamp: 2 }];
  expect(good.map(read)).toEqual(good.map(() => true));
  const bad: unknown[] = [{ ...wolf, family: "serpent" }, { ...wolf, family: "toString" }, { ...wolf, tamed: false }, { ...wolf, specialization: "tenacity" },
    { ...wolf, mastery: "Slow" }, { ...wolf, mastery: { ...answer("longbow") as object, property: "Push" } }, { type: "spell", stamp: 2, spell: "Haste" }, { type: "distance", stamp: 2 }];
  expect(bad.map(read)).toEqual(bad.map(() => false));
});
