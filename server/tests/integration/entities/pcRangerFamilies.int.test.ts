import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { PcAcquireRequest, PcClassId, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { isPcMasteryChoice } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { activeSpecialization, beastMastery, primalBeastCasting, primalBeastStats, primalCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";

const CLIENT = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const TOP = 7;
const beast = (sheet: PcSheet) => primalCompanion(sheet)?.beast;
const stampOf = (sheet: PcSheet) => beast(sheet)!.stamp;
const holds = (sheet: PcSheet, name: string) => sheet.build.features.filter(row => row.name === name).length;
const longbow = ["weapon:longbow", "Longbow"] as const;
const shortsword = ["weapon:shortsword", "Shortsword"] as const;
const whip = ["weapon:whip", "Whip"] as const;
const long = { kind: "long", completed: true } as const;
const short = { kind: "short", completed: true } as const;

async function catalog(wider: boolean, extra: Parameters<typeof pinnedClasses> = []) {
  const classFile = pinnedClasses(["ranger", "XPHB", "Beast Master|XPHB", "Hunter|XPHB", ...(wider ? ["Beast Master|PHB"] : [])],
    ["ranger", "PHB", "Beast Master|PHB"], ["hunter", "WoW", "Beast Master|WoW", "Hunter|WoW"], ...extra);
  // The weapons a mastery award offers come from the item file.
  const { baseitem: baseItems } = JSON.parse(readFileSync(join(pinnedData, "items-base.json"), "utf8")) as { baseitem: object[] };
  if (wider) return pinnedWorld({ throughLevel: TOP, classFile, baseItems });
  // The default sources drop the reprinted books after the converter has resolved every copy.
  const app = await pinnedWorld({});
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: "class/class-pinned.json", data: classFile }], races: { race: [], subrace: [] },
    backgrounds: { background: [] }, itemsBase: { baseitem: baseItems }, items: { item: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  }, createSourceFilter());
  plan.rows = plan.rows.filter(row => (row.kind !== "classFeature" && row.kind !== "subclassFeature") || (row.level ?? 0) <= TOP);
  const { failed } = await import5eToolsPcCatalog(plan, { revision: "pinned", mode: "upsert", continueOnError: false });
  expect(failed).toEqual([]);
  return app;
}

interface Path { wider?: boolean; klass?: "Hunter" | "Ranger"; subclass?: string; book?: string; level?: number; extra?: Parameters<typeof pinnedClasses> }
/** Beast Mastery is the Hunter's own Beast Master. Survival borrows the revised Ranger's. */
async function world({ wider = true, klass: name = "Hunter", subclass = "Beast Master", book = "WoW", level = 3, extra }: Path = {}) {
  const app = await catalog(wider, extra);
  const options = await app.previewOptions();
  const klass = options.find(row => row.kind === "class" && row.name === name && row.source === (name === "Hunter" ? "WoW" : "XPHB"))!;
  const master = options.find(row => row.kind === "subclass" && row.name === subclass && row.source === book
    && row.parent?.source === (book === "WoW" ? "WoW" : "XPHB"))!;
  const companion = options.find(row => row.kind === "subclassFeature" && row.name === "Primal Companion" && row.source === "XPHB")!;
  const award = klass.choices.find(isPcMasteryChoice)!.key;
  const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    changedAcquisitions(previous: PcSheet["build"], next: PcSheet["build"]): object[];
    previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[] };
  };
  const advance = async (to: number) => {
    const sheet = await app.read();
    const { build, expectedRevision } = app.levelTo(sheet, klass, to);
    const levels = build.levels.map((row, i) => sheet.build.levels?.[i] ?? row);
    if (to >= 3) build.classes[0].subclass ??= pcBuildOrigin(master);
    if (!sheet.build.classes.length) build.classes[0].origin = pcBuildOrigin(klass);
    // The form question stays unanswered: a family decides the form.
    const { requests: acquire } = previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, changedAcquisitions(sheet.build, build),
      { ticks: {}, choices: {} }, { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
    const response = await app.save({ build: { ...build, levels }, acquire, expectedRevision });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body.message));
    return app.read();
  };
  const post = async (body: object) => app.command({ ...body, expected: (await app.read()).revisions });
  const run = async (body: object) => {
    const response = await post(body);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return app.read();
  };
  const refuse = async (body: object, status = 409) => {
    const before = await app.read();
    const response = await post(body);
    expect({ status: response.status, body: response.body }).toMatchObject({ status });
    expect(await app.read()).toEqual(before);
    return (response.body as { message?: string }).message;
  };
  const rebuild = async (change: (build: PcSheet["build"]) => void) => {
    const sheet = await app.read();
    const build = structuredClone(sheet.build);
    change(build);
    const response = await app.save({ build, expectedRevision: sheet.revisions.build });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return app.read();
  };
  /** The answer of the class award, as an edit of the finished stop sends it. */
  const weapons = (...chosen: (readonly [string, string])[]) => app.saved([{ optionId: klass.id, classId: ID, keys: [], selections: [picks(award, ...chosen.map(([key, label]) => [key, label] as [string, string]))] }]);
  const give = (weapon: string) => ({ ref: `class:${ID}`, key: award, weapon });
  await advance(1);
  await weapons(longbow, shortsword);
  for (let next = 2; next <= level; next++) await advance(next);
  return { ...app, options, klass, master, companion, award, advance, run, refuse, rebuild, weapons, give,
    act: (action: object) => run({ kind: "primalBeast", action }), refuseAct: (action: object, status?: number) => refuse({ kind: "primalBeast", action }, status),
    rest: (rest: object) => run({ kind: "rest", rest }), refuseRest: (rest: object, status?: number) => refuse({ kind: "rest", rest }, status) };
}
const strength = (sheet: PcSheet) => {
  const { grant, level, beast: body } = primalCompanion(sheet)!;
  return primalBeastStats(body!.form, level, primalBeastCasting(sheet, grant), activeSpecialization(grant, body));
};

describe.skipIf(!existsSync(pinnedData))("Warcraft pet families on a saved player sheet", () => {
  test.each([[false, "WoW"], [true, "WoW"], [false, "XPHB"], [true, "XPHB"]])("a Hunter (wider %s, Beast Master of %s) chooses a family, and only Beast Mastery trades Roving for its specialization", async (wider, book) => {
    const app = await world({ wider, book });
    const direct = book === "WoW";
    const ready = await app.read();
    expect(ready.ranger?.beasts).toMatchObject([{ classId: ID, warcraft: { masteries: [{ weapon: "weapon:longbow" }, { weapon: "weapon:shortsword" }] } }]);
    expect(ready.ranger?.beasts?.[0].warcraft).not.toHaveProperty("specialized");
    expect(await app.refuseAct({ type: "summon", damage: "slashing" })).toMatch(/family/);
    for (const forged of [{ family: "dragon" }, { family: "wolf", form: "sky" }, { family: "wolf", specialization: "tenacity" }, { family: "wolf", property: "Push" }]) {
      await app.refuseAct({ type: "summon", damage: "slashing", ...forged }, 400);
    }
    await app.refuseAct({ type: "summon", damage: "piercing", family: "bat" });
    expect(await app.refuseAct({ type: "summon", damage: "slashing", family: "direhorn" })).toMatch(/GM/);
    const body = await app.act({ type: "summon", damage: "slashing", family: "bear" });
    const stamp = stampOf(body);
    expect(beast(body)).toMatchObject({ form: "land", family: "bear", hp: 20 });
    expect(beastMastery(body)?.given).toBeUndefined();
    expect(beast((await app.unchanged()).after)).toEqual(beast(body));
    for (const level of [4, 5]) await app.advance(level);
    await app.refuseAct({ type: "spell", stamp });
    const six = await app.advance(6);
    expect({ pets: holds(six, "Pet Specialization"), roving: holds(six, "Roving"), walk: six.calculated.speeds.walk })
      .toEqual(direct ? { pets: 1, roving: 0, walk: 30 } : { pets: 0, roving: 1, walk: 40 });
    expect(beast(six)?.hp).toBe(20);
    expect(strength(six).max).toBe(direct ? 41 : 35);
    expect(six.vitals.maxHp).toBe(body.vitals.maxHp);
    const cast = await app.command({ kind: "primalBeast", action: { type: "spell", stamp }, expected: six.revisions });
    expect(cast.status).toBe(direct ? 200 : 409);
    expect((await app.read()).play.beastSpellSpent).toBe(direct ? true : undefined);
  }, 60_000);

  test("Beast Mastery's range moves the maximum, and its spell is used once per Long Rest across bodies, levels and lost replies", async () => {
    const app = await world({ wider: false, level: 6 });
    const stamp = stampOf(await app.act({ type: "summon", damage: "slashing", family: "bear" }));
    const parted = await app.act({ type: "distance", stamp, within: false });
    expect(beast(parted)?.hp).toBe(35);
    await app.refuseAct({ type: "spell", stamp });
    const near = await app.act({ type: "distance", stamp, within: true });
    expect({ hp: beast(near)?.hp, max: strength(near).max }).toEqual({ hp: 35, max: 41 });
    const cast = { kind: "primalBeast", action: { type: "spell", stamp }, expected: near.revisions };
    await app.command(cast).expect(200); // The reply is lost, and the same request goes out again.
    await app.command(cast).expect(409);
    await app.refuseAct(cast.action);
    await app.rest(short);
    await app.refuseAct(cast.action);
    // The level goes, and the specialization with it. Taking it again refreshes nothing.
    const five = await app.undo(6, app.options);
    expect(strength(five).max).toBe(30);
    await app.refuseAct(cast.action);
    expect((await app.advance(6)).play.beastSpellSpent).toBe(true);
    await app.refuseAct(cast.action);
    const wolf = await app.rest({ ...long, beast: { stamp, replace: "piercing", family: "wolf" } });
    expect(strength(wolf).max).toBe(35);
    expect((await app.act({ type: "spell", stamp: stampOf(wolf) })).play.beastSpellSpent).toBe(true);
  }, 60_000);

  test("one held weapon mastery pays for the beast's until a Long Rest changes it", async () => {
    const app = await world({ level: 2 });
    await app.advance(3);
    await app.refuseAct({ type: "summon", damage: "slashing", family: "wolf", mastery: app.give("weapon:whip") });
    await app.refuseAct({ type: "summon", damage: "slashing", family: "wolf", mastery: { ...app.give("weapon:longbow"), property: "Push" } }, 400);
    const first = await app.act({ type: "summon", damage: "slashing", family: "wolf", mastery: app.give("weapon:longbow") });
    const stamp = stampOf(first);
    expect(beastMastery(first)).toMatchObject({ active: true, pick: { label: "Longbow" }, given: { property: "Slow" } });
    // The weapon stays answered, so no other award can take it, and the build itself did not change.
    expect(first.build.classes[0].origin.choices?.find(row => row.key === app.award)?.selections).toHaveLength(2);
    for (const rest of [short, { kind: "long", completed: false }]) {
      await app.refuseRest({ ...rest, beast: { stamp, mastery: "none" } }, 400);
      expect(beastMastery(await app.rest(rest))).toMatchObject({ active: true });
    }
    // An Update of the class keeps the award, the beast and what pays for it.
    await app.edit(app.klass.id, { description: "Tracks with a pet." });
    const updated = await app.run({ kind: "refreshOrigin", originRef: `class:${ID}` });
    expect({ beast: beast(updated), mastery: updated.play.beastMastery }).toEqual({ beast: beast(first), mastery: first.play.beastMastery });
    // Changing the answer in Build moves the cost to the weapon now in its place.
    expect(beastMastery(await app.weapons(whip, shortsword))).toMatchObject({ active: true, pick: { label: "Whip" } });
    expect(beastMastery(await app.weapons())).toMatchObject({ active: false, given: { property: "Slow" } });
    expect(beastMastery(await app.weapons(longbow, shortsword))).toMatchObject({ active: true, pick: { label: "Longbow" } });
    // Two open rest windows: the second names a body that is gone.
    const swapped = await app.rest({ ...long, beast: { stamp, replace: "slashing", family: "bear" } });
    expect(beastMastery(swapped)).toMatchObject({ active: false, pick: { label: "Longbow" }, given: { property: "Slow" } });
    await app.refuseRest({ ...long, beast: { stamp, mastery: app.give("weapon:shortsword") } });
    const now = stampOf(swapped);
    const pushed = { kind: "rest", rest: { ...long, beast: { stamp: now, mastery: app.give("weapon:shortsword") } }, expected: swapped.revisions };
    await app.weapons(shortsword, longbow);
    await app.command(pushed).expect(409);
    expect(beastMastery(await app.run({ ...pushed, expected: undefined }))).toMatchObject({ active: true, pick: { label: "Shortsword" }, given: { property: "Push" } });
    expect(beastMastery(await app.rest({ ...long, beast: { stamp: now, mastery: "none" } }))?.given).toBeUndefined();
    // Losing the feature ends the commitment, and gaining it again asks again.
    await app.rest({ ...long, beast: { stamp: now, mastery: app.give("weapon:longbow") } });
    const lost = await app.undo(3, app.options);
    expect({ beast: lost.play.primalBeast, mastery: lost.play.beastMastery }).toEqual({ beast: undefined, mastery: undefined });
    expect(beastMastery(await app.advance(3))).toMatchObject({ open: true, active: false });
  }, 90_000);

  test("a hidden award still pays, and an award whose class is gone does not", async () => {
    const app = await world({ extra: [["fighter", "XPHB"]] });
    const fighter = app.options.find(row => row.kind === "class" && row.name === "Fighter")!;
    const second = "second" as PcClassId;
    const key = fighter.choices.find(isPcMasteryChoice)!.key;
    const { build } = await app.read();
    await app.saved([{ optionId: fighter.id, classId: second, keys: [], selections: [picks(key, [...whip])] }], { build: { ...build,
      classes: [...build.classes, { id: second, level: 1, hitDie: 10, origin: pcBuildOrigin(fighter) }],
      levels: [...build.levels ?? [], { level: 4, classId: second, spells: [] }] } });
    const given = await app.act({ type: "summon", damage: "slashing", family: "wolf", mastery: { ref: `class:${second}`, key, weapon: whip[0] } });
    expect(beastMastery(given)).toMatchObject({ active: true, pick: { label: "Whip" } });
    for (const { id } of [fighter, app.klass, app.master, app.companion]) await app.hide(id);
    const hidden = await app.read();
    expect(hidden.build.classes.map(row => row.origin.catalogId)).toEqual([undefined, undefined]);
    expect(beastMastery(hidden)).toMatchObject({ active: true, pick: { label: "Whip" } });
    expect(beastMastery((await app.unchanged()).after)).toMatchObject({ active: true });
    for (const { id } of [fighter, app.klass, app.master, app.companion]) await app.hide(id, false);
    const gone = await app.undo(4, app.options);
    expect(beast(gone)).toMatchObject({ family: "wolf" });
    expect(beastMastery(gone)).toMatchObject({ active: false, open: false });
    expect(beastMastery(gone)?.given).toBeUndefined();
  }, 90_000);

  test.each([
    ["the revised Ranger", { klass: "Ranger", book: "XPHB" }, true],
    ["a Hunter with the 2014 Beast Master", { book: "PHB" }, false],
    ["Marksmanship", { subclass: "Hunter", book: "WoW" }, false],
    ["the borrowed revised Hunter", { subclass: "Hunter", book: "XPHB" }, false],
  ] as const)("%s has no pet families", async (_name, path, companion) => {
    const app = await world(path);
    expect((await app.read()).ranger?.beasts?.map(row => row.warcraft)).toEqual(companion ? [undefined] : undefined);
    await app.refuseAct({ type: "summon", damage: "slashing", family: "wolf" });
    if (!companion) return;
    await app.rebuild(build => {
      build.features.find(row => row.source.catalogId === app.companion.id)!.choices = [picks("branch.primal-companion", ["beast-of-the-land", "Beast of the Land"])];
    });
    await app.refuseAct({ type: "summon", damage: "slashing", family: "wolf" });
    await app.refuseAct({ type: "summon", damage: "slashing", mastery: app.give("weapon:longbow") });
    const plain = await app.act({ type: "summon", damage: "slashing" });
    expect(beast(plain)).not.toHaveProperty("family");
    expect(plain.play.beastMastery).toBeUndefined();
    await app.refuseRest({ ...long, beast: { stamp: stampOf(plain), mastery: app.give("weapon:longbow") } });
    const rested = await app.rest(long);
    expect(beast(rested)).toEqual(beast(plain));
    expect(rested.play.beastMastery).toBeUndefined();
  }, 60_000);

  test("a second copy of the feature gives no second beast, and an encounter keeps the spell and the summon off the sheet", async () => {
    const app = await world({ level: 6 });
    await app.rebuild(build => {
      const held = build.features.find(row => row.source.catalogId === app.companion.id)!;
      build.features.push({ ...structuredClone(held), id: "copy" as PcFeatureId, source: { name: held.source.name, catalogId: held.source.catalogId } });
    });
    const stamp = stampOf(await app.act({ type: "summon", damage: "slashing", family: "fox" }));
    await app.refuseAct({ type: "summon", damage: "slashing", family: "fox" });
    await wizardEncounter(app);
    expect((await app.read()).context.authority.kind).toBe("live");
    expect(await app.refuseAct({ type: "spell", stamp })).toMatch(/encounter/);
    await app.refuseRest({ ...long, beast: { stamp, replace: "slashing", family: "wolf" } });
    expect(beast(await app.act({ type: "damage", stamp, amount: 4 }))).toMatchObject({ family: "fox", hp: 31 });
  }, 60_000);
});
