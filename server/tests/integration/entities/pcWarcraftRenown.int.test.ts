import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import type { PcClassId, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WarcraftAction } from "shared/DTO/pcSheets/warcraft.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { renown, wildguard } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { trainingChoices } from "shared/domain/encounters/dnd5e/pcWarcraft/training.js";
import { readPcSheetRow, storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { expected, hasWizard } from "../../support/wizard.js";

const kirin = ({ build, play }: PcSheet) => renown(build, play, "kirin");
const circle = ({ build, play }: PcSheet) => renown(build, play, "cenarion");
const ring = ({ build, play }: PcSheet) => renown(build, play, "earthen");
const command = (sheet: PcSheet, action: WarcraftAction) => ({ kind: "warcraft", expected: expected(sheet), action });
const spell = { kind: "spell", name: "Fly", rank: 3, price: 300, payment: "paid" } as const;
const sanctuary = { kind: "rest", rest: { kind: "long", completed: true, cenarionSanctuary: true } };
const shrine = { kind: "rest", rest: { kind: "long", completed: true, earthenSanctuary: true } };
const summon = { kind: "summonElemental" } as const;
const score = (score: number) => ({ kind: "score", faction: "earthen", score } as const);
const training = (index: number, days: number) => ({ kind: "train", index, days, fullDays: true } as const);
const DRUID = "circle" as PcClassId;

async function setup(mage = true, azerothDruid = false) {
  const made = await pinnedWorld({ classFile: pinnedClasses(mage ? ["mage", "WoW"] : ["wizard", "XPHB"], ["druid", azerothDruid ? "WoW" : "XPHB"]) });
  const arcane = await made.option("class", mage ? "Mage" : "Wizard");
  const druid = await made.option("class", "Druid");
  const start = async () => {
    const sheet = await made.read();
    const build = sheet.build;
    build.startingClassId = ID;
    build.classes = [{ id: ID, origin: pcBuildOrigin(arcane), hitDie: 6, level: 1 }];
    build.levels = [{ level: 1, classId: ID, spells: [] }];
    const abilityScores = { ...sheet.entity.abilityScores, int: 16, wis: 16 };
    return made.saved([made.asks(sheet, arcane)], { build, entity: { abilityScores } });
  };
  const druidRequest = (sheet: PcSheet, option: PcCatalogOptionDetail, featureId?: PcFeatureId) => {
    const { lines } = resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 2, classId: DRUID, featureId });
    return { optionId: option.id, classId: DRUID, featureId, keys: lines.filter(line =>
      line.apply && !line.alreadyPresent && line.unticked !== "choice" && (!featureId || line.apply.kind === "training" && line.apply.list === "languages")).map(row => row.key) };
  };
  const multiclass = async () => {
    const sheet = await made.read();
    const build = sheet.build;
    build.classes.push({ id: DRUID, origin: pcBuildOrigin(druid), hitDie: 8, level: 1 });
    build.levels!.push({ level: 2, classId: DRUID, spells: [] });
    return made.saved([druidRequest(sheet, druid)], { build });
  };
  const run = async (sheet: PcSheet, request: object) => {
    const response = await made.command({ expected: expected(sheet), ...request });
    if (response.status !== 200) throw new Error(JSON.stringify({ status: response.status, message: response.body.message, details: response.body.details }));
    return response.body as PcSheet;
  };
  const act = (sheet: PcSheet, action: WarcraftAction) => run(sheet, command(sheet, action));
  const refuse = (sheet: PcSheet, action: WarcraftAction) => made.command(command(sheet, action)).expect(409);
  return { ...made, start, multiclass, run, act, refuse, arcane, druid, druidRequest };
}

async function startShaman(app: Awaited<ReturnType<typeof pinnedWorld>>, shaman: PcCatalogOptionDetail) {
  const blank = await app.read();
  const { build } = app.levelTo(blank, shaman, 1);
  build.classes[0].origin = pcBuildOrigin(shaman);
  return app.saved([app.asks({ build, entity: blank.entity }, shaman)], { build });
}

describe.skipIf(!hasWizard)("Earthen Ring on the saved player sheet", () => {
  test("an older unmarked Shaman gains +3 once on visible class Update after reimport", async () => {
    const records = { classFile: pinnedClasses(["barbarian", "XPHB"], ["shaman", "WoW"]), throughLevel: 1 };
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: "class/class-pinned.json", data: records.classFile }], races: { race: [] }, backgrounds: { background: [] },
      feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const earlier = Object.fromEntries(plan.rows.filter(row => row.content.metadata.fighterUse)
      .map(row => [row.key, { metadata: { ...row.content.metadata, fighterUse: undefined } }]));
    const app = await pinnedWorld(records, earlier);
    const shaman = await app.option("class", "Shaman");
    const initial = await startShaman(app, shaman);
    // A current server adds the printing mark even with the earlier catalog. Restore the pre-mark snapshot.
    await withTransaction(dnd5ePool, async db => {
      const row = await readPcSheetRow(db, app.id, true);
      const origin = row.build!.classes[0].origin;
      origin.applied = origin.applied?.filter(mark => mark !== "effect.barbarian=WoW");
      await storePcBuild(db, app.id, row.build!, row.buildRevision + 1);
      await storePcPlay(db, app.id, { ...initial.play, warcraftRenown: { earthen: 7 } }, { play: row.playRevision + 1, carry: row.carryRevision });
    });
    const ref = `class:${ID}` as const;
    const old = await app.read();
    expect(old.build.classes[0].origin.applied).not.toContain("effect.barbarian=WoW");
    expect(old.catalogStates?.[ref]).toBe("current");
    expect(ring(old)).toMatchObject({ score: 7, held: false });
    await app.load(records);
    expect((await app.read()).catalogStates?.[ref]).toBe("changed");
    const update = { kind: "refreshOrigin", originRef: ref, expected: { build: old.revisions.build } };
    await app.hide(shaman.id);
    expect((await app.read()).catalogStates?.[ref]).not.toBe("changed");
    await app.command(update).expect(409);
    expect(ring(await app.read()).score).toBe(7);
    await app.hide(shaman.id, false);
    expect((await app.read()).catalogStates?.[ref]).toBe("changed");
    await app.command(update).expect(200);
    const updated = await app.read();
    expect(updated.catalogStates?.[ref]).toBe("current");
    expect(updated.build.classes[0].origin.applied).toContain("effect.barbarian=WoW");
    expect(updated.play).toEqual(old.play);
    expect(ring(updated)).toMatchObject({ score: 10, base: 3 });
    await app.command(update).expect(409);
    expect(ring((await app.unchanged()).after).score).toBe(10);
  });

  test("a custom Shaman and an opted-in Barbarian cannot forge the grant", async () => {
    const app = await setup(false);
    await app.load({ classFile: pinnedClasses(["barbarian", "XPHB"]), throughLevel: 1 });
    const printed = await app.option("class", "Barbarian");
    const sheet = await app.act(await app.start(), { kind: "enable" });
    for (const origin of [{ name: "Shaman" }, pcBuildOrigin(printed)]) {
      const classId = "extra" as PcClassId;
      const { build } = await app.read();
      build.classes.push({ id: classId, origin: { ...origin, applied: ["effect.barbarian=WoW"] }, level: 1, hitDie: 12 });
      build.levels!.push({ classId, level: 2, spells: [] });
      const saved = await app.saved([], { build });
      expect(ring(saved)).toMatchObject({ enabled: false, score: 0 });
      await app.refuse(saved, score(10));
      await app.undo(2, [app.arcane, printed]);
    }
    expect(kirin(await app.read()).score).toBe(kirin(sheet).score);
  });

  test("a Shaman starts Friendly, earns the Charm at 10 and spends it once per cast, even across retries and levels", async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(["barbarian", "XPHB"], ["shaman", "WoW"]), throughLevel: 2 });
    const shaman = await app.option("class", "Shaman");
    let sheet = await startShaman(app, shaman);
    expect(ring(sheet)).toMatchObject({ score: 3, tier: 1 });
    const act = async (action: WarcraftAction) => {
      await app.command(command(sheet, action)).expect(200);
      sheet = await app.read();
    };
    const rest = async () => {
      await app.command({ ...shrine, expected: expected(sheet) }).expect(200);
      sheet = await app.read();
    };
    await act(score(2));
    await app.command(command(sheet, { kind: "enroll", course: { faction: "earthen", subject: "language", name: "Kalimag" } })).expect(409);
    await act(score(9));
    await app.command({ ...shrine, expected: expected(sheet) }).expect(409);
    await act(score(10));
    await app.command({ kind: "rest", rest: { ...shrine.rest, completed: false }, expected: expected(sheet) }).expect(400);
    await rest();
    expect(sheet.play.warcraftRenown?.earthenCharm).toBe(3);
    await app.replaceInventory([{ name: "Plate", quantity: 1, category: "heavy armor", equipped: true }]);
    const armored = await app.read();
    expect(armored.calculated.untrainedArmor?.categories).toContain("heavy");
    await app.command(command(armored, summon)).expect(409);
    await app.replaceInventory([]);
    const stale = command(sheet, summon);
    await act(summon);
    await app.command(stale).expect(409);
    expect((await app.unchanged()).after.play.warcraftRenown?.earthenCharm).toBe(2);
    await app.command({ kind: "rest", rest: { kind: "long", completed: true, dawn: true }, expected: expected(sheet) }).expect(200);
    await app.save(app.levelTo(await app.read(), shaman, 2)).expect(200);
    sheet = await app.read();
    expect(ring(sheet).score).toBe(10);
    expect(sheet.play.warcraftRenown?.earthenCharm).toBe(2);
    await rest();
    expect(sheet.play.warcraftRenown?.earthenCharm).toBe(3);
    for (let i = 0; i < 3; i++) await act(summon);
    expect(sheet.play.warcraftRenown?.earthenCharm).toBeUndefined();
    await app.command(command(sheet, summon)).expect(409);
    await rest();
    await act({ kind: "endEarthenCharm" });
    await app.command(command(sheet, summon)).expect(409);
    await rest();
    await act(score(9));
    expect(sheet.play.warcraftRenown?.earthenCharm).toBeUndefined();
    await act(score(10));
    await app.command(command(sheet, summon)).expect(409);
  });

  test("Undo removes only the Shaman bonus and a lost Charm. Retaking keeps Kalimag and both other factions", async () => {
    const app = await setup();
    await app.start();
    await app.multiclass();
    await app.load({ classFile: pinnedClasses(["barbarian", "XPHB"], ["shaman", "WoW"]), throughLevel: 1 });
    const shaman = await app.option("class", "Shaman");
    const take = async () => {
      const { build } = await app.read();
      const classId = "shaman" as PcClassId;
      build.classes.push({ id: classId, origin: pcBuildOrigin(shaman), level: 1, hitDie: 12 });
      build.levels!.push({ level: 3, classId, spells: [] });
      return app.saved([], { build });
    };
    let sheet = await take();
    expect([kirin(sheet).score, circle(sheet).score, ring(sheet).score]).toEqual([3, 3, 3]);
    const course = { faction: "earthen", subject: "language", name: "Kalimag" } as const;
    await app.refuse(sheet, { kind: "enroll", course: { ...course, name: "Druidic" } });
    sheet = await app.act(sheet, { kind: "enroll", course });
    await app.refuse(sheet, { kind: "enroll", course: { ...course, faction: "kirin" } });
    sheet = await app.act(sheet, training(0, 30));
    expect(kirin(sheet).used).toBe(0);
    sheet = await app.act(sheet, { kind: "score", faction: "cenarion", score: 10 });
    sheet = await app.act(sheet, score(10));
    await app.command({ ...shrine, rest: { ...shrine.rest, cenarionSanctuary: true }, expected: expected(sheet) }).expect(409);
    sheet = await app.run(await app.run(sheet, sanctuary), shrine);
    const spent = sheet.play.spent;
    sheet = await app.act(sheet, summon);
    expect(sheet.play.spent).toEqual(spent);
    expect(sheet.play.warcraftRenown).toMatchObject({ charm: 3, earthenCharm: 2 });
    sheet = await app.act(sheet, { kind: "restoration", spell: "lesser" });
    expect(sheet.play.warcraftRenown).toMatchObject({ charm: 2, earthenCharm: 2 });
    sheet = await app.undo(3, [app.arcane, app.druid, shaman]);
    expect(ring(sheet).score).toBe(7);
    expect(sheet.play.warcraftRenown?.earthenCharm).toBeUndefined();
    sheet = await take();
    expect([kirin(sheet).score, circle(sheet).score, ring(sheet).score]).toEqual([3, 10, 10]);
    expect(sheet.play.warcraftRenown?.charm).toBe(2);
    await app.refuse(sheet, summon);
    await app.refuse(sheet, { kind: "enroll", course });
    expect(sheet.build.training.languages.filter(name => name === "Kalimag")).toHaveLength(1);
    expect(sheet.entity.languages).toContain("Kalimag");

    sheet = await app.run(await app.act(sheet, score(13)), shrine);
    sheet = await app.undo(3, [app.arcane, app.druid, shaman]);
    expect(ring(sheet).score).toBe(10);
    expect((await app.act(sheet, summon)).play.warcraftRenown?.earthenCharm).toBe(2);
  });
});

describe.skipIf(!hasWizard)("Warcraft class Renown on the saved player sheet", () => {
  test("the revised classes need a setting choice, with independent +3 bonuses and one Dalaran point across Undo", async () => {
    const made = await setup(false);
    let sheet = await made.start();
    expect(kirin(sheet).enabled).toBe(false);
    await made.refuse(sheet, spell);
    sheet = await made.act(sheet, { kind: "enable" });
    expect(kirin(sheet)).toMatchObject({ score: 3, remaining: 3, tier: 1 });
    sheet = await made.act(sheet, { kind: "establish" });
    await made.refuse(sheet, { kind: "establish" });
    sheet = await made.act(sheet, { kind: "score", faction: "kirin", score: 11 });
    sheet = await made.multiclass();
    expect([kirin(sheet).score, circle(sheet).score]).toEqual([11, 3]);
    sheet = await made.act(sheet, { kind: "score", faction: "cenarion", score: 25 });
    sheet = await made.undo(2, [made.arcane, made.druid]);
    expect([kirin(sheet).score, circle(sheet).score, wildguard(sheet.build, sheet.play)]).toEqual([11, 22, false]);
    sheet = await made.multiclass();
    expect([kirin(sheet).score, circle(sheet).score, wildguard(sheet.build, sheet.play)]).toEqual([11, 25, true]);
    sheet = await made.act(sheet, { kind: "disable" });
    expect(kirin(sheet).enabled).toBe(false);
    sheet = await made.act(sheet, { kind: "enable" });
    sheet = await made.act(sheet, { kind: "move" });
    expect([kirin(sheet).score, circle(sheet).score]).toEqual([10, 25]);
  });

  test("a Warcraft Druid also activates a revised Wizard. Favors persist through score loss, rest, reload and stale retries", async () => {
    const made = await setup(false, true);
    await made.start();
    let sheet = await made.multiclass();
    expect([kirin(sheet).score, circle(sheet).score]).toEqual([3, 3]);
    await made.refuse(sheet, { kind: "disable" });
    await made.refuse(sheet, { ...spell, rank: 4 });
    await made.refuse(sheet, { kind: "service", service: "research" });
    const stale = command(sheet, spell);
    sheet = await made.act(sheet, spell);
    await made.command(stale).expect(409);
    sheet = await made.act(await made.act(sheet, spell), spell);
    sheet = await made.act(sheet, { kind: "score", faction: "kirin", score: 2 });
    expect(kirin(sheet)).toMatchObject({ used: 3, remaining: 0 });
    await made.run(sheet, { kind: "rest", rest: { kind: "long", completed: true } });
    sheet = await made.act(await made.read(), { kind: "score", faction: "kirin", score: 3 });
    await made.refuse(sheet, spell);
    sheet = await made.act(sheet, { kind: "score", faction: "kirin", score: 4 });
    expect(kirin(sheet)).toMatchObject({ used: 3, remaining: 1 });
    await made.refuse(sheet, { ...spell, payment: "purse" });
    sheet = await made.run(sheet, { kind: "addCoin", coin: "gp", amount: 150, expected: { play: sheet.revisions.play } });
    sheet = await made.act(sheet, { ...spell, payment: "purse" });
    expect(sheet.play.coins.gp).toBe(0);
    expect(kirin(sheet)).toMatchObject({ used: 4, remaining: 0 });
  });

  test("Kirin Tor Arcana item tiers and Bastion favors are distinct from merchant discounts", async () => {
    const made = await setup();
    let sheet = await made.start();
    expect(kirin(sheet)).toMatchObject({ score: 3, discount: 0 });
    const item = (item: string) => ({ kind: "item", item, price: 100, payment: "paid" } as const);
    await made.refuse(sheet, item("Hat of Many Spells"));
    sheet = await made.act(sheet, item("Hat of Wizardry"));
    sheet = await made.act(sheet, { kind: "score", faction: "kirin", score: 10 });
    expect(kirin(sheet)).toMatchObject({ spellLevel: 4, lifestyle: "Comfortable", discount: 10 });
    sheet = await made.act(sheet, { kind: "service", service: "research" });
    await made.refuse(sheet, { kind: "service", service: "scriptorium" });
    sheet = await made.act(sheet, { kind: "score", faction: "kirin", score: 25 });
    expect(kirin(sheet)).toMatchObject({ spellLevel: 6, lifestyle: "Wealthy", discount: 15 });
    sheet = await made.act(sheet, { kind: "service", service: "scriptorium" });
    sheet = await made.act(sheet, item("Hat of Many Spells"));
    await made.refuse(sheet, item("Staff of the Magi"));
    sheet = await made.act(sheet, { kind: "score", faction: "kirin", score: 50 });
    expect(kirin(sheet)).toMatchObject({ spellLevel: 8, lifestyle: "Aristocratic", discount: 25 });
    sheet = await made.act(sheet, { kind: "service", service: "apprentices" });
    sheet = await made.act(sheet, item("Staff of the Magi"));
    await made.refuse(sheet, item("Holy Avenger"));
    expect(kirin(await made.read()).used).toBe(6);
  });

  test("training persists 8-hour days, grants real tools, Nature and languages once, and survives a fall in standing", async () => {
    const made = await setup();
    await made.start();
    let sheet = await made.multiclass();
    const druidic = await made.option("classFeature", "Druidic", 1);
    const feature = sheet.build.features.find(row => row.name === "Druidic")!;
    sheet = await made.saved([made.druidRequest(sheet, druidic, feature.id)]);
    const courses = () => trainingChoices("cenarion", sheet.build, sheet.play.warcraftRenown ?? {});
    expect(courses().map(row => row.name)).toEqual(["Nature"]);
    await made.refuse(sheet, { kind: "enroll", course: { faction: "cenarion", name: "Druidic", subject: "language" } });
    sheet = await made.act(sheet, { kind: "enroll", course: courses()[0] });
    sheet = await made.act(sheet, training(0, 9));
    expect(sheet.calculated.skills.nature.rank).not.toBe("proficient");
    sheet = await made.run(sheet, { kind: "rest", rest: { kind: "long", completed: true } });
    await made.refuse(sheet, training(0, 22));
    sheet = await made.act(await made.read(), training(0, 21));
    expect(sheet.calculated.skills.nature.rank).toBe("proficient");
    expect(sheet.entity.skills?.nature).toBeDefined();
    await made.refuse(sheet, training(0, 1));
    const tool = { faction: "kirin", subject: "tool", name: "Cittern" } as const;
    sheet = await made.act(sheet, { kind: "enroll", course: tool });
    sheet = await made.act(sheet, training(1, 30));
    await made.refuse(sheet, { kind: "enroll", course: { ...tool, name: "Flute" } });
    sheet = await made.act(sheet, { kind: "enroll", course: { faction: "kirin", subject: "language", name: "Kalimag" } });
    sheet = await made.act(sheet, training(2, 30));
    expect(kirin(sheet).used).toBe(2);
    await made.act(sheet, { kind: "score", faction: "kirin", score: 0 });
    sheet = await made.read();
    expect(sheet.entity.languages).toContain("Kalimag");
    expect(sheet.build.training.tools).toContain("Cittern");
    expect(sheet.play.warcraftRenown?.courses?.map(row => row.days)).toEqual([30, 30, 30]);
  });

  test("a sanctuary Long Rest grants a single Charm, with normal armor restrictions, and the mount loses obedience below 50", async () => {
    const made = await setup();
    await made.start();
    let sheet = await made.multiclass();
    sheet = await made.act(sheet, { kind: "score", faction: "cenarion", score: 9 });
    await made.command({ ...sanctuary, expected: expected(sheet) }).expect(409);
    sheet = await made.act(sheet, { kind: "score", faction: "cenarion", score: 10 });
    sheet = await made.run(sheet, sanctuary);
    expect(sheet.play.warcraftRenown?.charm).toBe(3);
    sheet = await made.act(sheet, { kind: "score", faction: "cenarion", score: 50 });
    sheet = await made.act(sheet, { kind: "mount", payment: "paid" });
    await made.refuse(sheet, { kind: "mount", payment: "paid" });
    sheet = await made.run(await made.run(sheet, sanctuary), sanctuary);
    expect(sheet.play.warcraftRenown).toMatchObject({ charm: 3, mount: true });
    sheet = await made.act(sheet, { kind: "score", faction: "cenarion", score: 9 });
    expect(wildguard(sheet.build, sheet.play)).toBe(false);
    expect(circle(sheet).tier).toBe(1);
    expect(sheet.play.warcraftRenown?.mount).toBe(true);
    const end = { kind: "restoration", spell: "lesser", conditionId: "p" } as const;
    sheet = await made.run(sheet, { kind: "setConditions", conditions: [{ id: "p", name: "Poisoned" }], expected: { play: sheet.revisions.play } });
    await made.replaceInventory([{ name: "Plate", quantity: 1, category: "heavy armor", equipped: true }]);
    await made.refuse(await made.read(), end);
    await made.replaceInventory([]);
    sheet = await made.act(await made.read(), end);
    expect(sheet.vitals.conditions).toEqual([]);
    expect(sheet.play.warcraftRenown?.charm).toBe(2);
    sheet = await made.run(sheet, { kind: "setExhaustion", level: 2, expected: { play: sheet.revisions.play } });
    sheet = await made.act(sheet, { kind: "restoration", spell: "greater", exhaustion: true });
    expect(sheet.play.warcraftRenown?.charm).toBeUndefined();
    expect(sheet.vitals.exhaustion).toBe(1);
    expect(sheet.play.spent).toEqual({});
    await made.refuse(sheet, { kind: "restoration", spell: "lesser" });
  });
});
