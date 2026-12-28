import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import type { PcClassId, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WarcraftAction } from "shared/DTO/pcSheets/warcraft.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { renown, wildguard } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { trainingChoices } from "shared/domain/encounters/dnd5e/pcWarcraft/training.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { expected, hasWizard } from "../../support/wizard.js";

const kirin = ({ build, play }: PcSheet) => renown(build, play, "kirin");
const circle = ({ build, play }: PcSheet) => renown(build, play, "cenarion");
const command = (sheet: PcSheet, action: WarcraftAction) => ({ kind: "warcraft", expected: expected(sheet), action });
const spell = { kind: "spell", name: "Fly", rank: 3, price: 300, payment: "paid" } as const;
const sanctuary = { kind: "rest", rest: { kind: "long", completed: true, cenarionSanctuary: true } };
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
