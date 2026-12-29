import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { asiFeatId } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { isPcMasteryChoice } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { activeSpecialization, beastMastery, primalBeastCasting, primalBeastStats, primalCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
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

const SPECIALIZATIONS = [["cunning", "Cunning", "Freedom of Movement"], ["ferocity", "Ferocity", "Haste"], ["tenacity", "Tenacity", "Stoneskin"]] as const;
/** Pet Specialization as imports gave it while Build asked for the specialization, with a counter for each spell. */
const asked = {
  groups: [{ id: "pet-specialization", label: "Choose your beast's specialization (changes with the beast)",
    alternatives: SPECIALIZATIONS.map(([id, label]) => ({ id, label })) }],
  resources: SPECIALIZATIONS.map(([id, , spell]) => ({ key: `beast-${id}`, label: `Beast's ${spell}`, capacity: { kind: "fixed" as const, amount: 1 },
    recovery: [{ on: "long" as const, kind: "all" as const }], branch: { groupId: "pet-specialization", alternativeId: id } })),
};
const PET_SPECIALIZATION = "classFeature:pet specialization|ranger|xphb|6|wow";

const pinnedFeat = (name: string) => (JSON.parse(readFileSync(join(pinnedData, "feats.json"), "utf8")) as { feat: { name: string; source: string }[] }).feat
  .find(row => row.name === name && row.source === "XPHB")!;

async function catalog({ wider = true, extra = [], feats = [], earlier = false }: Path) {
  const classFile = pinnedClasses(["ranger", "XPHB", "Beast Master|XPHB", "Hunter|XPHB", ...(wider ? ["Beast Master|PHB"] : [])],
    ["ranger", "PHB", "Beast Master|PHB"], ["hunter", "WoW", "Beast Master|WoW", "Hunter|WoW"], ...extra);
  // The weapons a mastery award offers come from the item file.
  const { baseitem: baseItems } = JSON.parse(readFileSync(join(pinnedData, "items-base.json"), "utf8")) as { baseitem: object[] };
  if (wider) return pinnedWorld({ throughLevel: TOP, classFile, baseItems, feats: feats.map(pinnedFeat) }, earlier ? { [PET_SPECIALIZATION]: { metadata: asked } } : {});
  // The default sources drop the reprinted books after the converter has resolved every copy.
  const app = await pinnedWorld({});
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: "class/class-pinned.json", data: classFile }], races: { race: [], subrace: [] },
    backgrounds: { background: [] }, itemsBase: { baseitem: baseItems }, items: { item: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  }, createSourceFilter());
  plan.rows = plan.rows.filter(row => (row.kind !== "classFeature" && row.kind !== "subclassFeature") || (row.level ?? 0) <= TOP);
  if (earlier) plan.rows.find(row => row.key === PET_SPECIALIZATION)!.content.metadata = asked;
  const { failed } = await import5eToolsPcCatalog(plan, { revision: "pinned", mode: "upsert", continueOnError: false });
  expect(failed).toEqual([]);
  return app;
}

interface Path { wider?: boolean; klass?: "Hunter" | "Ranger"; subclass?: string; book?: string; level?: number; extra?: Parameters<typeof pinnedClasses>; feats?: string[]; earlier?: boolean }
/** Beast Mastery is the Hunter's own Beast Master. Survival borrows the revised Ranger's. */
async function world(path: Path = {}) {
  const { klass: name = "Hunter", subclass = "Beast Master", book = "WoW", level = 3 } = path;
  const app = await catalog(path);
  const options = await app.previewOptions();
  const klass = options.find(row => row.kind === "class" && row.name === name && row.source === (name === "Hunter" ? "WoW" : "XPHB"))!;
  const master = options.find(row => row.kind === "subclass" && row.name === subclass && row.source === book
    && row.parent?.source === (book === "WoW" ? "WoW" : "XPHB"))!;
  const companion = options.find(row => row.kind === "subclassFeature" && row.name === "Primal Companion" && row.source === "XPHB")!;
  const award = klass.choices.find(isPcMasteryChoice)!.key;
  const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    changedAcquisitions(previous: PcSheet["build"], next: PcSheet["build"]): object[];
    previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[]; nodes: { id: string; option: { name: string } }[] };
  };
  /** Saves a new level as the Build dialog does, with an answer for the option that asks it. */
  const store = async (sheet: PcSheet, build: PcSheet["build"], answer?: { of: string; choice: PcFeatureChoice }) => {
    const preview = (choices: object) => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, changedAcquisitions(sheet.build, build),
      { ticks: {}, choices }, { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
    const node = answer && preview({}).nodes.find(row => row.option.name === answer.of);
    // The form question stays unanswered: a family decides the form.
    const { requests: acquire } = preview(node ? { [node.id]: { [answer.choice.key]: { picks: answer.choice.selections, dirty: true } } } : {});
    const response = await app.save({ build, acquire, expectedRevision: sheet.revisions.build });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body.message));
    return app.read();
  };
  const advance = async (to: number, answer?: Parameters<typeof store>[2]) => {
    const sheet = await app.read();
    const { build } = app.levelTo(sheet, klass, to);
    const levels = build.levels.map((row, i) => sheet.build.levels?.[i] ?? row);
    if (to >= 3) build.classes[0].subclass ??= pcBuildOrigin(master);
    if (!sheet.build.classes.length) build.classes[0].origin = pcBuildOrigin(klass);
    return store(sheet, { ...build, levels }, answer);
  };
  /** The next level in any class, new or held. */
  const levelIn = async (option: PcCatalogOptionDetail) => {
    const sheet = await app.read();
    const build = structuredClone(sheet.build);
    let entry = build.classes.find(row => row.origin.catalogId === option.id);
    if (!entry) build.classes.push(entry = { id: "second" as PcClassId, level: 0, hitDie: 10, origin: pcBuildOrigin(option) });
    entry.level += 1;
    if (option === klass && entry.level === 3) entry.subclass = pcBuildOrigin(master);
    (build.levels ??= []).push({ level: build.levels.length + 1, classId: entry.id, spells: [] });
    return store(sheet, build);
  };
  /** A feat in place of the improvement that the level just reached gave. */
  const take = async (feat: PcCatalogOptionDetail, selections: PcFeatureChoice[]) => {
    const sheet = await app.read();
    const level = sheet.build.levels!.length;
    const id = asiFeatId(level) as PcFeatureId;
    const row: PcFeature = { id, name: feat.name, source: { name: feat.name, catalogId: feat.id }, category: "feat", paragraphs: [], choices: [], acquiredAtLevel: level };
    const build = { ...sheet.build, features: [...sheet.build.features, row] };
    return app.saved([app.asks({ ...sheet, build }, feat, selections, id)], { build });
  };
  const learn = (feat: PcCatalogOptionDetail, weapon: readonly [string, string]) => take(feat, [picks("ability-1", ["str", "STR"]), picks(feat.choices.find(isPcMasteryChoice)!.key, [...weapon])]);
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
  return { ...app, options, klass, master, companion, award, advance, levelIn, take, learn, run, refuse, rebuild, weapons, give,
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
    expect(beastMastery(first)).toMatchObject({ active: true, pick: { label: "Longbow" }, property: "Slow", given: { family: "wolf" } });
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
    // The commitment is this weapon in this award. Another weapon in its place does not pay, and choosing it again does.
    for (const chosen of [[whip, shortsword], []]) {
      const idle = beastMastery(await app.weapons(...chosen));
      expect(idle).toMatchObject({ active: false, given: { weapon: "weapon:longbow" } });
      expect(idle?.pick).toBeUndefined();
    }
    expect(beastMastery(await app.weapons(longbow, shortsword))).toMatchObject({ active: true, pick: { label: "Longbow" } });
    // A beast of the same family keeps it. Another family needs an answer, whatever its property.
    const same = await app.rest({ ...long, beast: { stamp, replace: "piercing", family: "wolf" } });
    expect(beastMastery(same)).toMatchObject({ active: true, pick: { label: "Longbow" } });
    const replace = { stamp: stampOf(same), replace: "slashing", family: "bear" };
    expect(await app.refuseRest({ ...long, beast: replace })).toMatch(/Choose one to give up for the Bear, or none/);
    const swapped = await app.rest({ ...long, beast: { ...replace, mastery: app.give("weapon:longbow") } });
    expect(beastMastery(swapped)).toMatchObject({ active: true, property: "Push", pick: { label: "Longbow" }, given: { family: "bear" } });
    // Two open rest windows: the second names a body that is gone.
    await app.refuseRest({ ...long, beast: { stamp, mastery: app.give("weapon:shortsword") } });
    const now = stampOf(swapped);
    const pushed = { kind: "rest", rest: { ...long, beast: { stamp: now, mastery: app.give("weapon:shortsword") } }, expected: swapped.revisions };
    await app.weapons(shortsword, longbow);
    await app.command(pushed).expect(409);
    expect(beastMastery(await app.run({ ...pushed, expected: undefined }))).toMatchObject({ active: true, pick: { label: "Shortsword" }, given: { family: "bear" } });
    expect(beastMastery(await app.rest({ ...long, beast: { stamp: now, mastery: "none" } }))?.given).toBeUndefined();
    const plain = await app.rest({ ...long, beast: { stamp: now, replace: "slashing", family: "wolf", mastery: "none" } });
    expect(beastMastery(plain)).toMatchObject({ active: false });
    // Losing the feature ends the commitment, and gaining it again asks again.
    await app.rest({ ...long, beast: { stamp: stampOf(plain), mastery: app.give("weapon:longbow") } });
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

  test.each([false, true])("a character who answered the older question has one spell use in the counter and the beast (wider %s)", async wider => {
    const app = await world({ wider, level: 5, earlier: true });
    const answer = picks("branch.pet-specialization", ["cunning", "Cunning"]);
    const six = await app.advance(6, { of: "Pet Specialization", choice: answer });
    const special = six.build.features.find(row => row.name === "Pet Specialization")!;
    expect(special.choices).toMatchObject([{ selections: [{ key: "cunning" }] }]);
    expect(special.source.applied).toContain(`award.subclass:${ID}`);
    const counter = six.build.pools.find(row => row.resourceKey === "beast-cunning")!;
    const left = (sheet: PcSheet) => ({ counter: sheet.calculated.pools.find(row => row.id === counter.id)?.current, beast: sheet.play.beastSpellSpent ? 0 : 1 });
    const spend = { kind: "spendPool", poolId: counter.id, amount: 1 };
    // The family decides: a Bear has Tenacity, whatever Build says.
    const summoned = await app.act({ type: "summon", damage: "slashing", family: "bear" });
    expect(strength(summoned).max).toBe(41);
    const cast = { type: "spell", stamp: stampOf(summoned) };
    expect(left(await app.act(cast))).toEqual({ counter: 0, beast: 0 });
    await app.refuse(spend);
    expect(left(await app.rest(short))).toEqual({ counter: 0, beast: 0 });
    expect(left(await app.rest(long))).toEqual({ counter: 1, beast: 1 });
    expect(left(await app.run(spend))).toEqual({ counter: 0, beast: 0 });
    await app.refuseAct(cast);
    await app.refuse(spend);
    expect(left(await app.rest(long))).toEqual({ counter: 1, beast: 1 });
    // A use that only the counter recorded, before the two were one.
    await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET play = JSON_REMOVE(JSON_SET(play, '$.spent', CAST(? AS JSON)), '$.beastSpellSpent') WHERE entity_id = ?",
      [JSON.stringify({ [counter.id]: 1 }), app.id]);
    expect(left(await app.read())).toEqual({ counter: 0, beast: 0 });
    await app.refuseAct(cast);
    // The counter goes with its level. The use stays spent.
    const five = await app.undo(6, app.options);
    expect({ pool: five.build.pools.some(row => row.resourceKey?.startsWith("beast-")), spent: five.play.beastSpellSpent }).toEqual({ pool: false, spent: true });
    const again = await app.advance(6, { of: "Pet Specialization", choice: answer });
    const back = again.build.pools.find(row => row.resourceKey === "beast-cunning")!;
    expect(again.calculated.pools.find(row => row.id === back.id)?.current).toBe(0);
    await app.refuseAct(cast);
    await app.rest(long);
    // Bound to an encounter, neither record is spent from the sheet.
    await wizardEncounter(app);
    expect(await app.refuse({ ...spend, poolId: back.id })).toMatch(/encounter/);
  }, 90_000);

  test.each([false, true])("a new Hunter is not asked for a specialization and gets no counter (wider %s)", async wider => {
    const app = await world({ wider, level: 6 });
    const { build } = await app.read();
    const { choices, metadata } = app.options.find(row => row.name === "Pet Specialization")!;
    expect({ choices, groups: metadata.groups, resources: metadata.resources }).toEqual({ choices: [] });
    expect(build.features.find(row => row.name === "Pet Specialization")?.choices).toEqual([]);
    expect(build.pools.filter(row => /^Beast/.test(row.label))).toEqual([]);
  }, 60_000);

  test("the commitment follows its feat to another level and ends with it", async () => {
    const app = await world({ level: 4, extra: [["fighter", "XPHB"]], feats: ["Weapon Master"] });
    const [fighter, feat] = ["Fighter", "Weapon Master"].map(name => app.options.find(row => row.name === name)!);
    await app.learn(feat, whip);
    const key = feat.choices.find(isPcMasteryChoice)!.key;
    await app.act({ type: "summon", damage: "slashing", family: "wolf", mastery: { ref: `feature:${asiFeatId(4)}`, key, weapon: whip[0] } });
    await app.advance(5);
    await app.levelIn(fighter);
    const moved = await app.change({ kind: "class", level: 2, toClassId: "second" as PcClassId }, app.options);
    expect(moved.build.features.filter(row => row.category === "feat").map(row => row.id)).toEqual([asiFeatId(5)]);
    expect(beastMastery(moved)).toMatchObject({ active: true, pick: { label: "Whip" }, given: { ref: `feature:${asiFeatId(5)}` } });
    // Hunter 3 has no improvement, so the feat goes. The beast stays.
    const lost = await app.change({ kind: "class", level: 3, toClassId: "second" as PcClassId }, app.options);
    expect(beast(lost)).toMatchObject({ family: "wolf" });
    expect(beastMastery(lost)).toMatchObject({ active: false });
    expect(beastMastery(lost)?.given).toBeUndefined();
  }, 90_000);

  test("another feat that takes the old ID does not pay for the beast", async () => {
    const app = await world({ level: 1, extra: [["fighter", "XPHB"]], feats: ["Weapon Master", "Tough"] });
    const [fighter, feat, tough] = ["Fighter", "Weapon Master", "Tough"].map(name => app.options.find(row => row.name === name)!);
    // Hunter 4 on level 7 and Fighter 4 on level 8, each with its feat.
    for (const option of [fighter, fighter, fighter, app.klass, app.klass, app.klass]) await app.levelIn(option);
    await app.learn(feat, whip);
    const key = feat.choices.find(isPcMasteryChoice)!.key;
    await app.act({ type: "summon", damage: "slashing", family: "wolf", mastery: { ref: `feature:${asiFeatId(7)}`, key, weapon: whip[0] } });
    await app.levelIn(fighter);
    await app.take(tough, []);
    await app.levelIn(app.klass);
    // Level 7 becomes Fighter 4: Tough moves to it, and Weapon Master to level 9.
    const moved = await app.change({ kind: "class", level: 7, toClassId: "second" as PcClassId }, app.options);
    expect(Object.fromEntries(moved.build.features.filter(row => row.category === "feat").map(row => [row.name, row.id])))
      .toEqual({ "Weapon Master": asiFeatId(9), Tough: asiFeatId(7) });
    expect(beastMastery(moved)).toMatchObject({ active: true, pick: { label: "Whip" }, given: { ref: `feature:${asiFeatId(9)}` } });
  }, 90_000);

  /** Withdraws the award of a feature and leaves a copy of it, added in the same save or in an earlier one. */
  const leaveCopy = async (app: Awaited<ReturnType<typeof world>>, name: string, saves: "together" | "apart") => {
    const id = `copy-${name}` as PcFeatureId;
    const copy = (build: PcSheet["build"]) => {
      // The client may send any mark. The server keeps its own.
      build.features.push({ ...structuredClone(build.features.find(row => row.name === name)!), id });
    };
    const drop = (build: PcSheet["build"]) => { build.features = build.features.filter(row => row.name !== name || row.id === id); };
    if (saves === "apart") await app.rebuild(copy);
    const left = await app.rebuild(build => {
      if (saves === "together") copy(build);
      drop(build);
    });
    expect(left.build.features.filter(row => row.name === name).map(row => row.id)).toEqual([id]);
    return left;
  };

  test.each([["Hunter", "WoW", "apart", { family: "bear" }], ["Hunter", "WoW", "together", { family: "bear" }], ["Ranger", "XPHB", "apart", {}], ["Ranger", "XPHB", "together", {}]] as const)(
    "a copy of Primal Companion never stands in for the withdrawn award (%s of %s, saves %s)", async (klass, book, saves, pet) => {
      const app = await world({ klass, book, level: 6 });
      const answered = await app.rebuild(build => {
        build.features.find(row => row.source.catalogId === app.companion.id)!.choices = [picks("branch.primal-companion", ["beast-of-the-land", "Beast of the Land"])];
      });
      // The subclass's own feature gives it, so the award leads there through that feature.
      expect(answered.build.features.find(row => row.source.catalogId === app.companion.id)!.source.applied).toEqual([expect.stringMatching(/^award\.feature:/)]);
      await app.act({ type: "summon", damage: "slashing", ...pet });
      const none = await leaveCopy(app, "Primal Companion", saves);
      expect({ beasts: none.ranger?.beasts, beast: none.play.primalBeast, mastery: none.play.beastMastery }).toEqual({});
      expect((await app.unchanged()).after.ranger?.beasts).toBeUndefined();
      await app.refuseAct({ type: "summon", damage: "slashing", ...pet });
    }, 90_000);

  test.each(["apart", "together"] as const)("a copy of Pet Specialization specializes nothing once the award is gone (saves %s)", async saves => {
    const app = await world({ level: 6 });
    const summoned = await app.act({ type: "summon", damage: "slashing", family: "bear" });
    expect({ hp: beast(summoned)?.hp, max: strength(summoned).max }).toEqual({ hp: 41, max: 41 });
    const plain = await leaveCopy(app, "Pet Specialization", saves);
    expect({ hp: beast(plain)?.hp, max: strength(plain).max }).toEqual({ hp: 35, max: 35 });
    await app.refuseAct({ type: "spell", stamp: stampOf(plain) });
  }, 90_000);

  test("an older save without award marks keeps its beast and its specialization", async () => {
    const app = await world({ level: 6 });
    const summoned = await app.act({ type: "summon", damage: "slashing", family: "bear" });
    const { build, revisions } = summoned;
    const unmarked = { ...build, features: build.features.map(row => ({ ...row, source: { ...row.source, applied: row.source.applied?.filter(mark => !mark.startsWith("award.")) } })) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, unmarked, revisions.build + 1));
    expect(strength(await app.read()).max).toBe(41);
    const { after } = await app.unchanged();
    expect({ beast: beast(after), max: strength(after).max }).toEqual({ beast: beast(summoned), max: 41 });
    expect((await app.act({ type: "spell", stamp: stampOf(after) })).play.beastSpellSpent).toBe(true);
  }, 60_000);

  test("a lowered maximum takes the stored HP above it for good", async () => {
    const app = await world({ level: 6 });
    expect(beast(await app.act({ type: "summon", damage: "slashing", family: "bear" }))?.hp).toBe(41);
    expect(beast(await app.undo(6, app.options))?.hp).toBe(30);
    const again = await app.advance(6);
    expect({ hp: beast(again)?.hp, max: strength(again).max }).toEqual({ hp: 30, max: 41 });
  }, 60_000);
});
