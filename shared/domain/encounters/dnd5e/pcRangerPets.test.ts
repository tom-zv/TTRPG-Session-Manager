import { describe, expect, test } from "vitest";
import type { BeastMasteryAnswer, PrimalBeast, PrimalBeastAction, PrimalBeastLongRest } from "shared/DTO/pcSheets/ranger.js";
import type { PcBuild, PcClassId, PcFeatureId, PcManualPoolId, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { givenWeapon } from "./pcBeastMastery.js";
import { pcMasteryMark } from "./pcMastery.js";
import { PET_FAMILIES, PET_FAMILY_IDS, type PetFamily } from "./pcPetFamilies.js";
import { beastMaster, companion, petHunter, printed, rangerFixture, rebuilt } from "./pcRanger.testSupport.js";
import { settleBeastAwards } from "./pcBeastAwards.js";
import { activeSpecialization, beastMastery, beastMax, primalBeastCasting, primalBeastStats, primalCompanion, settlePrimalBeast, settleRangerPlay } from "./pcRangerBeast.js";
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

test.each([["Beast Mastery", false], ["Survival", true]])("%s has each later benefit of the Beast Master once its class awards it", (_, survival) => {
  const grant = (level: number, lost?: number) => {
    const sheet = petHunter(level, survival);
    const build = structuredClone(sheet.build);
    build.features = build.features.filter(row => row.source.catalogId !== lost);
    const { training, fury, share, markDie, warcraft } = primalCompanion(rebuilt(sheet, build))!.grant;
    return [training, fury, share, markDie, warcraft?.specialized];
  };
  const special = survival ? undefined : true;
  expect(grant(6)).toEqual([undefined, undefined, undefined, undefined, special]);
  expect(grant(7)).toEqual([true, undefined, undefined, undefined, special]);
  expect(grant(11)).toEqual([true, true, undefined, undefined, special]);
  expect(grant(15)).toEqual([true, true, true, undefined, special]);
  expect(grant(15, printed.fury)).toEqual([true, undefined, true, undefined, special]);
});

describe("the beast's spell on the running board", () => {
  const live = (sheet: PcSheet, currentHp = sheet.vitals.currentHp): PcSheet => {
    const vitals = { ...sheet.vitals, currentHp };
    return { ...sheet, vitals, context: { ...sheet.context,
      authority: { kind: "live", encounterId: 1, instanceId: 2, vitals, combat: { conditions: [], ownTurn: true } } as unknown as PcSheet["context"]["authority"] } };
  };
  const order = (sheet: PcSheet, action: object, own = true) => applyPcSheetCommand(sheet,
    { kind: "primalBeast", action: { type: "spell", stamp: beast(sheet).stamp, ...action } as PrimalBeastAction, expected: sheet.revisions }, { beastLive: { own, round: 1 } });
  const turned = (sheet: PcSheet, turn: PrimalBeast["turn"], change: Partial<PrimalBeast> = {}) =>
    live({ ...sheet, play: { ...sheet.play, primalBeast: { ...beast(sheet), ...change, turn } } });
  const start = summon(petHunter(7), "wolf");

  test("takes the beast's action and the Hunter's Bonus Action, and nothing else", () => {
    const sheet = turned(start, { action: "spell", attacks: 1, spell: { name: "Bless", at: 4 } });
    const cast = order(sheet, { cost: "bonus", maneuver: "dodge" });
    if (!cast.ok) throw new Error(JSON.stringify(cast.issue));
    expect(cast.change.play).toEqual({ ...sheet.play, beastSpellSpent: true, primalBeast: { ...beast(sheet),
      turn: { ...beast(sheet).turn, order: "spell", cost: "bonus", maneuver: "dodge", bonus: true } } });
  });

  test.each<[string, PcSheet, object, boolean?]>([
    ["without a cost", live(start), {}],
    ["for free while the Hunter is able", live(start), { cost: "free" }],
    ["for a Bonus Action while the Hunter is down", live(start, 0), { cost: "bonus" }],
    ["with a maneuver on a free action", live(start, 0), { cost: "free", maneuver: "dash" }],
    ["with a maneuver before level 7", live(summon(petHunter(6), "wolf")), { cost: "bonus", maneuver: "dash" }],
    ["on another turn", live(start), { cost: "bonus" }, false],
    ["with the Bonus Action spent", turned(start, { bonus: true }), { cost: "bonus" }],
    ["after another action", turned(start, { order: "dodge", cost: "free" }), { cost: "bonus" }],
    ["while it is fallen", turned(start, {}, { hp: 0 }), { cost: "bonus" }],
    ["while it is apart", turned(start, {}, { apart: true }), { cost: "bonus" }],
    ["for Survival", live(summon(petHunter(7, true), "wolf")), { cost: "bonus" }],
    ["by a beast from before families", turned(start, {}, { family: undefined }), { cost: "bonus" }],
  ])("is refused %s", (_, sheet, action, own) => {
    expect(order(sheet, action, own).ok).toBe(false);
  });

  test("a companion on the Ranger's own award takes no spell from a Hunter's award beside it", () => {
    const hunter = start.ranger!.beasts![0];
    const ranger = { ...hunter, featureId: "other" as PcFeatureId, warcraft: undefined };
    const pair = live({ ...start, ranger: { ...start.ranger!, beasts: [hunter, ranger] }, play: { ...start.play, primalBeast: { ...beast(start), family: undefined, featureId: ranger.featureId } } });
    expect(order(pair, { cost: "bonus" }).ok).toBe(false);
    expect(order(pair, { type: "order", order: "strike", cost: "bonus", maneuver: "help" }).ok).toBe(true);
  });

  test("outside an encounter it has no cost", () => {
    expect(act(start, { type: "spell", stamp: beast(start).stamp, cost: "bonus" }).ok).toBe(false);
  });
});

describe("the weapon mastery given up for the beast's", () => {
  test("comes with the first summon and then only with a completed Long Rest", () => {
    const start = summon(petHunter(3), "wolf", answer("longbow"));
    expect(beastMastery(start)).toMatchObject({ active: true, open: false, pick: { label: "Longbow" }, property: "Slow" });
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

  test("a Long Rest can take, move or return it, and a different family needs an answer", () => {
    const start = summon(petHunter(3), "wolf");
    const taken = after(start, long(start, { mastery: answer("shortsword") }));
    expect(beast(taken)).toEqual(beast(start));
    expect(beastMastery(taken)).toMatchObject({ active: true, pick: { label: "Shortsword" }, property: "Slow" });
    // A different family needs an answer: a mastery for that family, or none.
    expect(long(taken, { replace: "slashing", family: "cat" }).ok).toBe(false);
    expect(long(taken, { replace: "slashing", family: "crab" }).ok).toBe(false);
    const swapped = after(taken, long(taken, { replace: "slashing", family: "crab", mastery: "none" }));
    expect(beastMastery(swapped)).toMatchObject({ active: false, given: undefined });
    expect(beastMastery(after(taken, long(taken, { replace: "piercing", family: "wolf" })))).toMatchObject({ active: true, pick: { label: "Shortsword" } });
    const moved = after(taken, long(taken, { replace: "slashing", family: "bat", mastery: answer("longbow") }));
    expect(beastMastery(moved)).toMatchObject({ active: true, pick: { label: "Longbow" }, property: "Vex" });
    expect(beastMastery(after(moved, long(moved, { mastery: "none" })))).toMatchObject({ active: false, given: undefined });
    expect(long(start, {}).ok).toBe(false);
    expect(long(start, { family: "cat", mastery: "none" }).ok).toBe(false);
    expect(long(start, { mastery: answer("whip") }).ok).toBe(false);
    expect(beastMastery(run(moved, { type: "damage", stamp: beast(moved).stamp, amount: 99 }))?.active).toBe(false);
  });

  test("another family of the same property never uses it, and both Serpents are one family", () => {
    const start = summon(petHunter(3), "wolf", answer("longbow"));
    // Outside a Long Rest nothing changes: the mastery stays paid, and a new beast of another family leaves it idle.
    const alone = projectPcSheet({ ...start, play: { ...start.play, primalBeast: undefined }, inventory: [] });
    const crab = summon(alone, "crab");
    expect(beastMastery(crab)).toMatchObject({ active: false, pick: { label: "Longbow" }, property: "Slow" });
    expect(givenWeapon(crab.play, crab.build)).toBe("weapon:longbow");
    expect(beastMastery(summon(alone, "wolf"))).toMatchObject({ active: true });
    // A rest that keeps the Crab asks nothing, and one that brings the Wolf back finds its own mastery.
    const slept = after(crab, sleep(crab, plainLong));
    expect(beastMastery(slept)).toMatchObject({ active: false, pick: { label: "Longbow" } });
    expect(beastMastery(after(crab, long(crab, { replace: "slashing", family: "wolf" })))).toMatchObject({ active: true });
    const land = summon(petHunter(3), "serpent-land", answer("longbow"));
    expect(beastMastery(after(land, long(land, { replace: "piercing", family: "serpent-sea" })))).toMatchObject({ active: true, property: "Graze" });
    expect(long(land, { replace: "slashing", family: "cat" }).ok).toBe(false);
  });

  const withFeat = (base: PcSheet, id = "master", ...weapons: string[]) => {
    const build = structuredClone(base.build);
    build.features.push({ id: id as PcFeatureId, name: "Weapon Master", category: "feat", poolIds: [], paragraphs: [],
      source: { catalogId: 50, name: "Weapon Master", applied: [pcMasteryMark("mastery")] },
      choices: [{ key: "mastery", selections: weapons.map(weapon => ({ key: `weapon:${weapon}`, label: weapon })) }] });
    return build;
  };
  const saved = (sheet: PcSheet, change: (build: PcBuild) => void) => {
    const build = structuredClone(sheet.build);
    change(build);
    const next = rebuilt(sheet, build);
    return rebuilt(next, build, settlePrimalBeast(next.play, next.ranger?.beasts, build));
  };

  test("only the weapon that was given up pays, wherever Build moves the others", () => {
    const base = petHunter(3);
    const start = summon(rebuilt(base, withFeat(base, "master", "whip", "pike")), "wolf",
      { ref: `feature:${"master" as PcFeatureId}`, key: "mastery", weapon: "weapon:whip" });
    const weapons = (sheet: PcSheet, ...chosen: string[]) => saved(sheet, build => {
      build.features.find(row => row.name === "Weapon Master")!.choices[0].selections = chosen.map(weapon => ({ key: `weapon:${weapon}`, label: weapon }));
    });
    const gone = weapons(start, "pike", "maul");
    expect(beastMastery(gone)).toMatchObject({ active: false, open: false, pick: undefined, property: "Slow" });
    expect(givenWeapon(gone.play, gone.build)).toBeUndefined();
    expect(beastMastery(weapons(start, "pike", "whip"))).toMatchObject({ active: true, pick: { weapon: "weapon:whip" } });
    expect(beastMastery(weapons(gone, "maul", "whip"))).toMatchObject({ active: true, pick: { weapon: "weapon:whip" } });
    expect(beastMastery(weapons(start))).toMatchObject({ active: false, open: false, property: "Slow" });
    // The same weapon in another award is another award's.
    expect(beastMastery(saved(gone, build => {
      build.classes[0].origin.choices![0].selections = [{ key: "weapon:whip", label: "Whip" }];
    }))).toMatchObject({ active: false, pick: undefined });
    expect(beastMastery(after(gone, long(gone, { mastery: answer("longbow") })))).toMatchObject({ active: true, pick: { label: "Longbow" } });
  });

  test("a feat that is gone ends it, and so does the feature", () => {
    const base = petHunter(3);
    const start = summon(rebuilt(base, withFeat(base, "master", "whip")), "wolf", { ref: `feature:${"master" as PcFeatureId}`, key: "mastery", weapon: "weapon:whip" });
    expect(beastMastery(saved(start, build => { build.features = build.features.filter(row => row.name !== "Weapon Master"); })))
      .toMatchObject({ active: false, open: false, given: undefined });
    const settled = saved(start, build => { build.features = build.features.filter(row => row.id !== companion); }).play;
    expect(settled).not.toHaveProperty("beastMastery");
    expect(settled).not.toHaveProperty("primalBeast");
  });
});

test("a lower level stores the beast's HP at its new maximum, and taking the level again gives nothing back", () => {
  const settled = (sheet: PcSheet, level: number) => {
    const build = structuredClone(sheet.build);
    build.classes[0].level = level;
    const next = rebuilt(sheet, build);
    return rebuilt(next, build, settlePrimalBeast(next.play, next.ranger?.beasts, build));
  };
  const six = summon(petHunter(6), "bear");
  expect(beast(six).hp).toBe(41);
  const five = settled(six, 5);
  expect(beast(five).hp).toBe(30);
  expect(beast(settled(five, 6)).hp).toBe(30);
  const revised = beastMaster(rangerFixture(6));
  expect(beast(settled(settled(run(revised, { type: "summon", damage: "slashing" }), 4), 6)).hp).toBe(25);
  // Without the specialization the level alone counts, and a hurt beast keeps what it has.
  const build = structuredClone(six.build);
  build.features = build.features.filter(row => row.source.catalogId !== printed.petSpecialization);
  expect(settlePrimalBeast(six.play, rebuilt(six, build).ranger?.beasts, build).primalBeast?.hp).toBe(35);
  const hurt = run(six, { type: "damage", stamp: beast(six).stamp, amount: 20 });
  expect(beast(settled(hurt, 5))).toEqual(beast(hurt));
});

describe("the counter an earlier Build granted for the beast's spell", () => {
  const haste = "haste" as PcManualPoolId;
  const mine = "mine" as PcManualPoolId;
  /** The saved answer with its own counter, and one the player made by hand. */
  const answered = (spent: Record<string, number> = {}) => {
    const base = petHunter(6);
    const build = structuredClone(base.build);
    const pets = build.features.find(row => row.source.catalogId === printed.petSpecialization)!;
    pets.choices = [{ key: "branch.pet-specialization", selections: [{ key: "cunning", label: "Cunning" }] }];
    pets.poolIds = [haste];
    build.pools.push({ id: haste, label: "Beast's Freedom of Movement", source: pets.source, resourceKey: "beast-cunning", capacity: 0,
      scaling: { kind: "fixed", amount: 1, classId: build.classes[0].id }, recovery: [{ on: "long", kind: "all" }] },
    { id: mine, label: "Beast's Haste", source: { name: "Mine" }, capacity: 1, recovery: [{ on: "long", kind: "all" }] });
    const { context } = base;
    const commands = [...context.capabilities.commands, "restorePool" as const];
    return summon(rebuilt({ ...base, context: { ...context, capabilities: { ...context.capabilities, commands } } }, build, { ...base.play, spent }), "wolf");
  };
  const left = (sheet: PcSheet, id = haste) => sheet.calculated.pools.find(pool => pool.id === id)?.current;
  const pool = (sheet: PcSheet, kind: "spendPool" | "restorePool", poolId = haste) => applyPcSheetCommand(sheet, { kind, poolId, amount: 1, expected: sheet.revisions });
  const cast = (sheet: PcSheet) => act(sheet, { type: "spell", stamp: beast(sheet).stamp });

  test("is one use with the beast's spell, whichever control spends it, until one Long Rest returns it", () => {
    const start = answered();
    expect(activeSpecialization(primalCompanion(start)!.grant, beast(start))).toBe("ferocity");
    const byBeast = after(start, cast(start));
    const byCounter = after(start, pool(start, "spendPool"));
    const earlier = answered({ [haste]: 1 });
    for (const used of [byBeast, byCounter, earlier]) {
      expect(left(used)).toBe(0);
      expect(cast(used).ok).toBe(false);
      expect(pool(used, "spendPool").ok).toBe(false);
      const napped = after(used, sleep(used, short));
      expect([left(napped), cast(napped).ok]).toEqual([0, false]);
      const slept = after(used, sleep(used, plainLong));
      expect([left(slept), cast(slept).ok]).toEqual([1, true]);
      const back = after(used, pool(used, "restorePool"));
      expect([left(back), cast(back).ok]).toEqual([1, true]);
    }
  });

  test("leaves a counter made by hand alone", () => {
    const start = answered();
    const used = after(start, cast(start));
    expect(left(used, mine)).toBe(1);
    const both = after(used, pool(used, "spendPool", mine));
    expect([left(both, mine), left(both)]).toEqual([0, 0]);
    const other = after(start, pool(start, "spendPool", mine));
    expect([left(other), cast(other).ok]).toEqual([1, true]);
  });

  test("a copy in an encounter refuses it like the beast's own spell", () => {
    const start = answered();
    const authority = { kind: "live", encounterId: 1, instanceId: 2, vitals: start.vitals, combat: { conditions: [] } } as unknown as PcSheet["context"]["authority"];
    const bound = { ...start, context: { ...start.context, authority } };
    expect(pool(bound, "spendPool")).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    expect(cast(bound)).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
  });

  /** The character as a save leaves it once `change` was made to its build. */
  const saved = (sheet: PcSheet, change: (build: PcBuild) => void) => {
    const build = structuredClone(sheet.build);
    change(build);
    return rebuilt(sheet, build, settleRangerPlay(sheet.play, { stored: sheet.build, moved: sheet.build, build }, printed));
  };
  const without = (...ids: number[]) => (build: PcBuild) => {
    build.features = build.features.filter(row => !ids.includes(row.source.catalogId ?? 0));
  };

  test("is still the beast's use after Primal Companion was withdrawn", () => {
    const alone = saved(answered(), without(printed.companion));
    expect([alone.ranger?.beasts, left(alone)]).toEqual([undefined, 1]);
    const authority = { kind: "live", encounterId: 1, instanceId: 2, vitals: alone.vitals, combat: { conditions: [] } } as unknown as PcSheet["context"]["authority"];
    const bound = { ...alone, context: { ...alone.context, authority } };
    expect(pool(bound, "spendPool")).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    expect(pool(bound, "spendPool", mine).ok).toBe(true);
    const spent = after(alone, pool(alone, "spendPool"));
    expect([left(spent), spent.play.beastSpellSpent]).toEqual([0, true]);
    const napped = after(spent, sleep(spent, short));
    expect([left(napped), napped.play.beastSpellSpent]).toEqual([0, true]);
    const slept = after(spent, sleep(spent, plainLong));
    expect([left(slept), slept.play.beastSpellSpent]).toEqual([1, undefined]);
    // The counter goes with its feature. The use stays spent, also one that only the counter recorded.
    const drop = (build: PcBuild) => {
      without(printed.companion, printed.petSpecialization)(build);
      build.pools = build.pools.filter(row => row.id !== haste);
    };
    expect(saved(spent, drop).play.beastSpellSpent).toBe(true);
    expect(saved(rebuilt(alone, alone.build, { ...alone.play, spent: { [haste]: 1 } }), drop).play.beastSpellSpent).toBe(true);
  });
});

describe("the award itself gives the feature", () => {
  const feature = (build: PcBuild, catalogId: number) => build.features.find(row => row.source.catalogId === catalogId)!;
  const grants = (sheet: PcSheet, build: PcBuild) => rebuilt(sheet, build).ranger?.beasts;

  test.each([["Warcraft Hunter", petHunter(6)], ["revised Ranger", beastMaster(rangerFixture(6))]])(
    "a %s's hand-added copy never stands in for the withdrawn original", (_name, held) => {
      const added = structuredClone(held.build);
      const original = feature(added, printed.companion);
      added.features.push({ ...structuredClone(original), id: "copy" as PcFeatureId, source: { catalogId: printed.companion, name: "Primal Companion" } });
      const both = settleBeastAwards(held.build, added, printed);
      expect(grants(held, both)).toMatchObject([{ featureId: companion }]);
      const alone = structuredClone(both);
      alone.features = alone.features.filter(row => row.id !== companion);
      const left = settleBeastAwards(both, alone, printed);
      expect(grants(held, left)).toBeUndefined();
      expect(settleBeastAwards(left, left, printed)).toBe(left);
      // An earlier save without award marks keeps its feature, and a copy added beside it changes nothing.
      const old = structuredClone(held.build);
      delete feature(old, printed.companion).source.applied;
      expect(settleBeastAwards(old, old, printed)).toBe(old);
      expect(grants(held, old)).toMatchObject([{ featureId: companion }]);
      const beside = structuredClone(old);
      beside.features.unshift({ ...structuredClone(original), id: "copy" as PcFeatureId, source: { catalogId: printed.companion, name: "Primal Companion" } });
      const kept = settleBeastAwards(old, beside, printed);
      expect(grants(held, kept)).toMatchObject([{ featureId: companion }]);
      const lost = structuredClone(kept);
      lost.features = lost.features.filter(row => row.id !== companion);
      expect(grants(held, settleBeastAwards(kept, lost, printed))).toBeUndefined();
    });

  test("a companion that outlived the feature that gave it is still the award", () => {
    const held = petHunter(6);
    const build = structuredClone(held.build);
    feature(build, printed.companion).source.applied = ["award.feature:gone"];
    expect(settleBeastAwards(build, build, printed)).toBe(build);
    expect(grants(held, build)).toMatchObject([{ featureId: companion }]);
  });

  test("a hand-added Pet Specialization specializes nothing once the award is gone, also when the level is reached again", () => {
    const held = petHunter(6);
    const specialized = (build: PcBuild) => !!grants(held, build)?.[0].warcraft?.specialized;
    const added = structuredClone(held.build);
    added.features.push({ ...structuredClone(feature(added, printed.petSpecialization)), id: "copy" as PcFeatureId,
      source: { catalogId: printed.petSpecialization, name: "Pet Specialization" } });
    const alone = structuredClone(added);
    alone.features = alone.features.filter(row => row.id !== "pets");
    const left = settleBeastAwards(added, alone, printed);
    expect([specialized(added), specialized(left)]).toEqual([true, false]);
    const five = structuredClone(left);
    five.classes[0].level = 5;
    const six = settleBeastAwards(settleBeastAwards(left, five, printed), left, printed);
    expect(specialized(six)).toBe(false);
  });

  test("an award of another owner is not this class's", () => {
    const held = petHunter(6);
    const build = structuredClone(held.build);
    feature(build, printed.companion).source.applied = ["award.class:other"];
    expect(grants(held, build)).toBeUndefined();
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
  const good: unknown[] = [wolf, { ...wolf, mastery: answer("longbow") }, { ...wolf, tamed: true, mastery: "none" }, { type: "distance", stamp: 2, within: false }, { type: "spell", stamp: 2 }, { type: "spell", stamp: 2, cost: "bonus", maneuver: "help" },
    { type: "spell", stamp: 2, cost: "free" }];
  expect(good.map(read)).toEqual(good.map(() => true));
  const bad: unknown[] = [{ ...wolf, family: "serpent" }, { ...wolf, family: "toString" }, { ...wolf, tamed: false }, { ...wolf, specialization: "tenacity" },
    { ...wolf, mastery: "Slow" }, { ...wolf, mastery: { ...answer("longbow") as object, property: "Push" } }, { type: "spell", stamp: 2, spell: "Haste" }, { type: "spell", stamp: 2, cost: "attack" },
    { type: "order", stamp: 2, cost: "bonus", order: "spell" }, { type: "distance", stamp: 2 }];
  expect(bad.map(read)).toEqual(bad.map(() => false));
});
