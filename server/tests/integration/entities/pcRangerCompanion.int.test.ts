import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { PcAcquireRequest, PcFeatureId, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { bondedStats } from "shared/domain/encounters/dnd5e/pcBondedBeast.js";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { beastMastery, bondedCompanion, primalBeastCasting, primalBeastStats, primalCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { removeEntity } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";

const CLIENT = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

type Parent = "Ranger" | "Hunter";
type Kind = "phb" | "tce";
type Form = "land" | "sea" | "sky";
const PARENTS = ["Ranger", "Hunter"] as const;
const slot = "slot:1" as PcPoolId;
const long = { kind: "long", completed: true } as const;
const short = { kind: "short", completed: true } as const;
const bonded = (sheet: PcSheet) => bondedCompanion(sheet)?.beast;
const primal = (sheet: PcSheet) => primalCompanion(sheet)?.beast;
const granted = (sheet: PcSheet) => sheet.ranger?.beasts?.map(({ printing, form }) => ({ printing, form }));
const slotsLeft = (sheet: PcSheet) => sheet.calculated.pools.find(row => row.id === slot)?.current;
const title = (form: Form) => `Beast of the ${form[0].toUpperCase()}${form.slice(1)}`;
const answers = (kind: Kind | undefined, form: Form) => kind && {
  "Beast Master": picks("branch.replaces-ranger-s-companion", kind === "tce" ? ["replacement", "Primal Companion"] : ["printed", "Ranger's Companion"]),
  "Primal Companion": picks("branch.primal-companion", [`beast-of-the-${form}`, title(form)]),
};

const animal = { source: "TEST", type: "beast", size: ["M"], ac: [12], hp: { average: 9, formula: "2d8" }, speed: { walk: 40 }, cr: "1/4",
  str: 10, dex: 10, con: 10, int: 2, wis: 10, cha: 5 };

interface Path { parent?: Parent; through?: number; revised?: boolean; mastery?: boolean }
/** `revised` adds the revised Ranger's Beast Master, `mastery` the Warcraft Hunter's own beside it. */
async function world({ parent = "Ranger", through = 7, revised, mastery }: Path = {}) {
  const app = await pinnedWorld({ throughLevel: through, classFile: pinnedClasses(
    ["ranger", "XPHB", "Beast Master|PHB", ...(revised || mastery ? ["Beast Master|XPHB"] : [])], ["ranger", "PHB", "Beast Master|PHB"], ["hunter", "WoW", ...(mastery ? ["Beast Master|WoW"] : [])]) });
  const manual = JSON.parse(readFileSync(join(pinnedData, "bestiary/bestiary-mm.json"), "utf8")) as { monster: { name: string }[] };
  const { results } = await import5eToolsEntities([
    ...manual.monster.filter(row => ["Wolf", "Giant Badger", "Rat", "Black Bear", "Riding Horse", "Swarm of Bats"].includes(row.name)),
    { ...animal, name: "House Hound" }, { ...animal, name: "Not a Beast", type: "monstrosity" },
  ], {});
  const creature = (name: string) => results.find(row => row.name === name)!.entityId!;
  const hideBeast = (id: number, hidden = true) => asToken(app.http.put(`/api/dnd5e/entities/${id}/visibility?campaignId=${app.campaign.id}`),
    app.gm.token).send({ scope: "campaign", hidden }).expect(200);

  const options = await app.previewOptions();
  const klass = options.find(row => row.kind === "class" && row.name === parent && row.source !== "PHB")!;
  const subclass = (source: string) => options.find(row => row.kind === "subclass" && row.name === "Beast Master" && row.source === source
    && row.parent?.source === (source === "WoW" ? "WoW" : "XPHB"))!;
  const { changeAcquisitions, changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    changeAcquisitions(sheet: PcSheet, plan: object, change: object, options: object): object[];
    changedAcquisitions(previous: PcSheet["build"], next: PcSheet["build"]): object[];
    previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[]; nodes: { id: string; option: { name: string } }[] };
  };
  /** Saves what the Build dialog sends. An answer can open the next question, as the form follows the replacement. */
  const store = async (sheet: PcSheet, build: PcSheet["build"], items: object[], given: Record<string, ReturnType<typeof picks>> = {}) => {
    const choices: Record<string, object> = {};
    const preview = () => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, items, { ticks: {}, choices },
      { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
    for (let asked = 0; asked < 3; asked++) for (const { id, option } of preview().nodes) {
      const answer = given[option.name];
      if (answer) choices[id] = { [answer.key]: { picks: answer.selections, dirty: true } };
    }
    const response = await app.save({ build, acquire: preview().requests, expectedRevision: sheet.revisions.build });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body.message));
    return app.read();
  };
  const advance = async (to: number, kind?: Kind, form: Form = "land", book = "PHB") => {
    const sheet = await app.read();
    const { build } = app.levelTo(sheet, klass, to);
    const levels = build.levels.map((row, i) => sheet.build.levels?.[i] ?? row);
    if (to >= 3) build.classes[0].subclass ??= pcBuildOrigin(subclass(book));
    if (!sheet.build.classes.length) build.classes[0].origin = pcBuildOrigin(klass);
    const next = { ...build, levels };
    return store(sheet, next, changedAcquisitions(sheet.build, next), answers(kind, form));
  };
  /** Changes the answer of the held level 3 feature, as its editor does. */
  const swap = async (kind: Kind, form: Form = "land") => {
    const sheet = await app.read();
    const { id, classId, source } = sheet.build.features.find(row => row.name === "Beast Master")!;
    return store(sheet, sheet.build, [{ optionId: source.catalogId, classId, featureId: id, editing: true }], answers(kind, form));
  };
  /** Trades the subclass in one save, as the change preview does. */
  const trade = async (book: string, kind?: Kind) => {
    const sheet = await app.read();
    const change = { kind: "subclass" as const, classId: sheet.build.classes[0].id, to: pcBuildOrigin(subclass(book)) };
    const catalog = new Map(options.map(option => [option.id, option]));
    const { build } = resolveChangePlan(sheet, change, catalog);
    return store(sheet, build, changeAcquisitions(sheet, { build }, change, catalog), answers(kind, "land"));
  };
  const run = async (body: object) => {
    const response = await app.command({ ...body, expected: (await app.read()).revisions });
    if (response.status !== 200) throw new Error(response.body.message);
    return app.read();
  };
  /** A refusal leaves the whole sheet as it was. */
  const refuse = async (body: object, status = 409) => {
    const before = await app.read();
    const response = await app.command({ ...body, expected: before.revisions });
    expect({ status: response.status, body: response.body }).toMatchObject({ status });
    expect(await app.read()).toEqual(before);
    return (response.body as { message?: string }).message;
  };
  const act = (action: object) => run({ kind: "primalBeast", action });
  const refuseAct = (action: object, status?: number) => refuse({ kind: "primalBeast", action }, status);
  const rebuild = async (change: (build: PcSheet["build"]) => void) => {
    const sheet = await app.read();
    const build = structuredClone(sheet.build);
    change(build);
    await app.save({ build, expectedRevision: sheet.revisions.build }).expect(200);
    return app.read();
  };
  /** A build that no ordinary save would take, as older data may hold it. */
  const storeOld = async (build: PcSheet["build"]) => {
    const { revisions } = await app.read();
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, revisions.build + 1));
    return app.read();
  };
  const reach = async (level: number, kind?: Kind, form?: Form) => {
    for (let to = 1; to < level; to++) await advance(to, to === 3 ? kind : undefined, form);
    return advance(level, level === 3 ? kind : undefined, form);
  };
  return { ...app, options, creature, hideBeast, advance, swap, trade, run, refuse, act, refuseAct, rebuild, storeOld, reach };
}

describe.skipIf(!existsSync(pinnedData))("the 2014 Beast Master's companion on a saved player sheet", () => {
  test.each(PARENTS)("a %s bonds with a beast before level 3 is over, grows it to level 15 and bonds again after a death", async parent => {
    const app = await world({ parent, through: 15 });
    const before = await app.reach(2);
    expect({ granted: granted(before), choices: before.companionBeasts }).toEqual({});
    await app.refuseAct({ type: "bond", beastId: app.creature("Wolf") });
    const ready = await app.advance(3, "phb");
    expect(granted(ready)).toEqual([{ printing: "phb", form: undefined }]);
    expect(ready.companionBeasts?.map(({ name, cr }) => [name, cr])).toEqual([["Giant Badger", 0.25], ["House Hound", 0.25], ["Rat", 0], ["Wolf", 0.25]]);
    for (const name of ["Black Bear", "Riding Horse", "Swarm of Bats", "Not a Beast"]) await app.refuseAct({ type: "bond", beastId: app.creature(name) });
    for (const forged of [{ hp: 900 }, { ac: 30 }, { beast: {} }]) await app.refuseAct({ type: "bond", beastId: app.creature("Wolf"), ...forged }, 400);
    await app.refuseAct({ type: "summon" });

    const first = await app.act({ type: "bond", beastId: app.creature("Wolf") });
    expect(first.play.primalBeast).toBeUndefined();
    const { stamp } = bonded(first)!;
    expect(bonded(first)).toMatchObject({ beast: { name: "Wolf", ac: 13, hpFormula: "2d8 + 2" }, hp: 12 });
    expect(slotsLeft(first)).toBe(slotsLeft(ready));
    await app.refuseAct({ type: "bond", beastId: app.creature("Rat"), stamp, hoursSpent: true });
    await app.act({ type: "damage", stamp, amount: 9 });
    const rested = await app.run({ kind: "rest", rest: { ...short, beast: { stamp, hitDice: [4] } } });
    expect(bonded(rested)).toMatchObject({ hp: 8, hitDiceSpent: 1 });
    expect(bonded((await app.unchanged()).after)).toEqual(bonded(rested));

    for (const [level, max, ac] of [[7, 28, 16], [11, 44, 17], [15, 60, 18]] as const) {
      while ((await app.read()).build.classes[0].level < level) await app.advance((await app.read()).build.classes[0].level + 1);
      const sheet = await app.run({ kind: "rest", rest: long });
      expect(bonded(sheet)).toMatchObject({ hp: max, stamp });
      expect(bondedStats(bonded(sheet)!, level, sheet.calculated.proficiency)).toMatchObject({ max, ac });
    }
    const down = await app.act({ type: "damage", stamp, amount: 60 });
    await app.refuseAct({ type: "revive", stamp, poolId: slot, withinHour: true });
    await app.refuse({ kind: "rest", rest: { ...long, beast: { stamp, replace: true } } });
    await app.refuseAct({ type: "bond", beastId: app.creature("Giant Badger"), stamp });
    const next = { kind: "primalBeast", action: { type: "bond", beastId: app.creature("Giant Badger"), stamp, hoursSpent: true }, expected: down.revisions };
    await app.command(next).expect(200);
    const second = await app.read();
    expect(bonded(second)).toMatchObject({ beast: { name: "Giant Badger" }, hp: 60 });
    expect(slotsLeft(second)).toBe(slotsLeft(down));
    // The lost reply is sent again, and an order for the dead beast arrives late.
    await app.command(next).expect(409);
    await app.refuseAct({ type: "damage", stamp, amount: 1 });
    expect(await app.read()).toEqual(second);
  }, 120_000);

  test("the bond reads the campaign's visible beasts at the table's moment and then keeps its own copy", async () => {
    const app = await world();
    await app.reach(3, "phb");
    const [wolf, rat, hound] = ["Wolf", "Rat", "House Hound"].map(app.creature);
    await app.hideBeast(rat);
    expect((await app.read()).companionBeasts?.map(({ id }) => id)).not.toContain(rat);
    await app.refuseAct({ type: "bond", beastId: rat });
    // The GM's own desk offers the player no hidden beast either.
    const asGm = async (beastId: number) => app.command({ kind: "primalBeast", action: { type: "bond", beastId }, expected: (await app.read()).revisions }, app.gm.token);
    expect((await asGm(rat)).status).toBe(409);
    await app.hideBeast(rat, false);
    // A creature that only another campaign lists.
    const badger = app.creature("Giant Badger");
    await dnd5ePool.execute("UPDATE core.entities SET availability = 'listed' WHERE id = ?", [badger]);
    await dnd5ePool.execute("INSERT INTO core.entity_campaigns (entity_id, campaign_id, is_hidden) VALUES (?, ?, 0)", [badger, app.elsewhere.id]);
    expect((await app.read()).companionBeasts?.map(({ id }) => id)).toEqual([hound, rat, wolf]);
    await app.refuseAct({ type: "bond", beastId: badger });
    // The list was open while the GM removed the beast.
    await asToken(app.http.delete(`/api/dnd5e/entities/${hound}`), app.gm.token).expect(res => expect(res.status).toBeLessThan(300));
    await app.refuseAct({ type: "bond", beastId: hound });

    expect((await asGm(wolf)).status).toBe(200);
    const held = bonded(await app.read())!;
    expect(held.beast.name).toBe("Wolf");
    // The entry can change or go afterwards. The companion stays as it was at the bond.
    await dnd5ePool.execute("UPDATE dnd5e.entities SET hp = 99, ac = 30, cr = '5' WHERE id = ?", [wolf]);
    expect(bonded(await app.read())).toEqual(held);
    await app.hideBeast(wolf);
    expect(bonded(await app.read())).toEqual(held);
    await asToken(app.http.delete(`/api/dnd5e/entities/${wolf}`), app.gm.token).expect(res => expect(res.status).toBeLessThan(300));
    expect(bonded((await app.unchanged()).after)).toEqual(held);
    expect(bonded(await app.act({ type: "damage", stamp: held.stamp, amount: 2 }))?.hp).toBe(10);
    // A client can't write the snapshot with the build either.
    const sheet = await app.read();
    const response = await app.save({ build: { ...sheet.build, bondedBeast: { ...held, hp: 900 } } as PcSheet["build"], expectedRevision: sheet.revisions.build });
    expect([200, 400]).toContain(response.status);
    expect(bonded(await app.read())?.hp).toBe(10);
  }, 60_000);

  test.each(PARENTS)("a %s replaces the companion with TCE's beast, pays for its return and replaces it at a Long Rest", async parent => {
    const app = await world({ parent, through: 15 });
    const ready = await app.reach(3, "tce", "sea");
    expect(granted(ready)).toEqual([{ printing: "tce", form: "sea" }]);
    expect(ready.companionBeasts).toBeUndefined();
    await app.refuseAct({ type: "bond", beastId: app.creature("Wolf") });
    await app.refuseAct({ type: "summon", damage: "piercing" });
    await app.refuseAct({ type: "summon", family: "bear" });
    const first = await app.act({ type: "summon" });
    expect(primal(first)).toMatchObject({ form: "sea", printing: "tce", hp: 20 });
    expect(primal(first)).not.toHaveProperty("damage");
    const { grant, beast } = primalCompanion(first)!;
    const { stamp } = beast!;
    const { proficiency } = first.calculated;
    const { modifier } = first.calculated.abilities.wis;
    expect(primalBeastStats("sea", 3, primalBeastCasting(first, grant), undefined, "tce")).toMatchObject({
      ac: 13 + proficiency, darkvision: 60, attack: proficiency + modifier, dc: 8 + proficiency + modifier, strike: { name: "Binding Strike", bonus: 2 + proficiency },
    });
    await app.act({ type: "damage", stamp, amount: 15 });
    expect(primal(await app.run({ kind: "rest", rest: { ...short, beast: { stamp, hitDice: [3] } } }))).toMatchObject({ hp: 10, hitDiceSpent: 1 });
    for (const [level, max] of [[7, 40], [11, 60], [15, 80]] as const) {
      while ((await app.read()).build.classes[0].level < level) await app.advance((await app.read()).build.classes[0].level + 1);
      expect(primal(await app.run({ kind: "rest", rest: long }))).toMatchObject({ hp: max, stamp });
    }
    const down = await app.act({ type: "damage", stamp, amount: 80 });
    const pay = { kind: "primalBeast", action: { type: "revive", stamp, poolId: slot, withinHour: true }, expected: down.revisions };
    await app.command(pay).expect(200);
    await app.command(pay).expect(409);
    const paid = await app.read();
    expect(slotsLeft(paid)).toBe(slotsLeft(down)! - 1);
    const back = await app.act({ type: "return", stamp, minutePassed: true });
    expect({ beast: primal(back), slots: slotsLeft(back) }).toMatchObject({ beast: { hp: 80, stamp }, slots: slotsLeft(paid) });
    await app.refuse({ kind: "rest", rest: { ...long, beast: { stamp, replace: "slashing" } } });
    const replaced = await app.run({ kind: "rest", rest: { ...long, beast: { stamp, replace: true } } });
    expect(primal(replaced)).toMatchObject({ hp: 80, printing: "tce" });
    expect(primal(replaced)!.stamp).not.toBe(stamp);
    await app.refuseAct({ type: "damage", stamp, amount: 1 });
  }, 120_000);

  test.each(PARENTS)("a %s who changes the answer both ways never keeps the other companion", async parent => {
    const app = await world({ parent });
    await app.reach(3, "phb");
    const wolf = bonded(await app.act({ type: "bond", beastId: app.creature("Wolf") }))!;
    await app.run({ kind: "spendPool", poolId: slot, amount: 1 });

    const replaced = await app.swap("tce", "sky");
    expect(granted(replaced)).toEqual([{ printing: "tce", form: "sky" }]);
    expect(replaced.build.features.filter(row => /Companion$/.test(row.name)).map(row => row.name)).toEqual(["Primal Companion"]);
    expect({ bonded: replaced.play.bondedBeast, primal: replaced.play.primalBeast }).toEqual({});
    await app.refuseAct({ type: "damage", stamp: wolf.stamp, amount: 1 });
    const sky = primal(await app.act({ type: "summon" }))!;
    expect(sky).toMatchObject({ form: "sky", hp: 16 });
    expect(sky.stamp).not.toBe(wolf.stamp);
    // A paid return is pending when the player changes back. Its slot stays spent.
    await app.act({ type: "damage", stamp: sky.stamp, amount: 16 });
    const paid = await app.act({ type: "revive", stamp: sky.stamp, poolId: slot, withinHour: true });

    const printed = await app.swap("phb");
    expect(granted(printed)).toEqual([{ printing: "phb", form: undefined }]);
    expect({ bonded: printed.play.bondedBeast, primal: printed.play.primalBeast, slots: slotsLeft(printed) }).toEqual({ slots: slotsLeft(paid) });
    await app.refuseAct({ type: "return", stamp: sky.stamp, minutePassed: true });
    await app.refuse({ kind: "rest", rest: { ...short, beast: { stamp: sky.stamp, hitDice: [1] } } });
    // A new first bond needs no earlier beast.
    const again = bonded(await app.act({ type: "bond", beastId: app.creature("Rat") }))!;
    expect([wolf.stamp, sky.stamp]).not.toContain(again.stamp);

    const lost = await app.undo(3, app.options);
    expect({ beasts: lost.ranger?.beasts, bonded: lost.play.bondedBeast }).toEqual({});
    await app.refuseAct({ type: "damage", stamp: again.stamp, amount: 1 });
    const retaken = await app.advance(3, "tce");
    expect({ granted: granted(retaken), bonded: retaken.play.bondedBeast, primal: retaken.play.primalBeast })
      .toEqual({ granted: [{ printing: "tce", form: "land" }] });
  }, 90_000);

  test("hidden options, an edited name and older saves without marks keep the companion they had", async () => {
    const app = await world();
    await app.reach(3, "phb");
    const held = bonded(await app.act({ type: "bond", beastId: app.creature("Wolf") }))!;
    const { build } = await app.read();
    const links = ["Beast Master", "Ranger's Companion"].map(name => build.features.find(row => row.name === name)!.source.catalogId!);
    for (const id of [build.classes[0].subclass!.catalogId!, ...links]) await app.hide(id);
    expect(bonded((await app.unchanged()).after)).toEqual(held);
    for (const id of [build.classes[0].subclass!.catalogId!, ...links]) await app.hide(id, false);
    expect(bonded(await app.rebuild(next => { next.features.find(row => row.source.catalogId === links[1])!.name = "Old friend"; }))).toEqual(held);

    // An Update brings the changed text and leaves the answer, the link and the companion.
    await app.edit(links[1], { description: "A revised description." });
    const { id } = (await app.read()).build.features.find(row => row.source.catalogId === links[1])!;
    const updated = await app.run({ kind: "refreshOrigin", originRef: `feature:${id}` });
    expect({ granted: granted(updated), beast: bonded(updated), text: updated.build.features.find(row => row.id === id)?.paragraphs[0] })
      .toEqual({ granted: [{ printing: "phb", form: undefined }], beast: held, text: "A revised description." });

    // A save from before the award marks, with the answer and the link from it.
    const unmarked = structuredClone((await app.read()).build);
    for (const row of unmarked.features) row.source.applied = row.source.applied?.filter(mark => !mark.startsWith("award."));
    expect(granted(await app.storeOld(unmarked))).toEqual([{ printing: "phb", form: undefined }]);
    expect(bonded((await app.unchanged()).after)).toEqual(held);

    // An old save without the answer has the one companion it holds, saves unrelated changes and gains nothing.
    const silent = structuredClone(unmarked);
    silent.features.find(row => row.source.catalogId === links[0])!.choices = [];
    expect(granted(await app.storeOld(silent))).toEqual([{ printing: "phb", form: undefined }]);
    expect(bonded(await app.rebuild(next => { next.features[0].name += " (house)"; }))).toEqual(held);
  }, 60_000);

  test("an open answer gives no companion, and a hand copy never becomes one", async () => {
    const app = await world();
    const open = await app.reach(3);
    expect(open.ranger?.beasts).toBeUndefined();
    await app.refuseAct({ type: "bond", beastId: app.creature("Wolf") });
    await app.refuseAct({ type: "summon" });
    expect((await app.unchanged()).after.ranger?.beasts).toBeUndefined();

    await app.swap("phb");
    await app.act({ type: "bond", beastId: app.creature("Wolf") });
    const copied = await app.rebuild(build => {
      const own = build.features.find(row => row.name === "Ranger's Companion")!;
      build.features = [...build.features.filter(row => row !== own), { ...structuredClone(own), id: "copy" as PcFeatureId }];
    });
    expect({ beasts: copied.ranger?.beasts, bonded: copied.play.bondedBeast }).toEqual({});
    const headless = await app.rebuild(build => { build.features = build.features.filter(row => row.name !== "Beast Master"); });
    expect(headless.ranger?.beasts).toBeUndefined();
    expect((await app.advance(4)).ranger?.beasts).toBeUndefined();
    await app.refuseAct({ type: "bond", beastId: app.creature("Wolf") });
  }, 60_000);

  test("a Hunter's older companion takes no family, mastery or specialization", async () => {
    const app = await world({ parent: "Hunter" });
    const sheet = await app.reach(3, "tce");
    expect(sheet.ranger?.beasts?.[0]).not.toHaveProperty("warcraft");
    await app.act({ type: "summon" });
    for (const level of [4, 5, 6]) await app.advance(level);
    const six = await app.read();
    expect({ mastery: beastMastery(six), given: six.play.beastMastery, hp: primalBeastStats("land", 6, primalBeastCasting(six, primalCompanion(six)!.grant), undefined, "tce").max })
      .toEqual({ mastery: undefined, given: undefined, hp: 35 });
    const { stamp } = primal(six)!;
    await app.refuseAct({ type: "spell", stamp });
    await app.refuse({ kind: "rest", rest: { ...long, beast: { stamp, replace: true, family: "bear" } } });
  }, 60_000);

  test("trading Beast Mastery for the older subclass keeps the spent beast spell and nothing else of the pet", async () => {
    const app = await world({ parent: "Hunter", mastery: true });
    await app.reach(2);
    await app.advance(3, undefined, "land", "WoW");
    for (const level of [4, 5, 6]) await app.advance(level);
    const pet = primal(await app.act({ type: "summon", damage: "slashing", family: "bear" }))!;
    expect((await app.act({ type: "spell", stamp: pet.stamp })).play.beastSpellSpent).toBe(true);
    const older = await app.trade("PHB", "phb");
    expect({ granted: granted(older), beast: older.play.primalBeast, mastery: older.play.beastMastery, spell: older.play.beastSpellSpent })
      .toEqual({ granted: [{ printing: "phb", form: undefined }], beast: undefined, mastery: undefined, spell: true });
    await app.refuseAct({ type: "spell", stamp: pet.stamp });
    const wolf = bonded(await app.act({ type: "bond", beastId: app.creature("Wolf") }))!;
    // Back again, the pet is a new one and its spell is still spent.
    const back = await app.trade("WoW");
    expect({ bonded: back.play.bondedBeast, beast: back.play.primalBeast, spell: back.play.beastSpellSpent }).toEqual({ spell: true });
    await app.refuseAct({ type: "damage", stamp: wolf.stamp, amount: 1 });
    const next = primal(await app.act({ type: "summon", damage: "slashing", family: "bear" }))!;
    await app.refuseAct({ type: "spell", stamp: next.stamp });
  }, 90_000);

  test("an encounter keeps the HP bookkeeping and refuses a new bond, and the companion outlives its Ranger", async () => {
    const app = await world();
    await app.reach(3, "phb");
    await wizardEncounter(app);
    expect(await app.refuseAct({ type: "bond", beastId: app.creature("Wolf") })).toContain("during an encounter");
    const later = await world();
    await later.reach(3, "phb");
    const { stamp } = bonded(await later.act({ type: "bond", beastId: later.creature("Wolf") }))!;
    const fight = await wizardEncounter(later, true);
    const { version } = await fight.stored();
    expect(bonded(await later.act({ type: "damage", stamp, amount: 12 }))?.hp).toBe(0);
    await later.refuseAct({ type: "bond", beastId: later.creature("Rat"), stamp, hoursSpent: true });
    expect((await fight.stored()).version).toBe(version);
    // The bond is the creature's own life: a dead Ranger doesn't end it.
    await fight.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await fight.board.send({ type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 3 } });
    await fight.board.send(removeEntity(0));
    expect((await later.read()).play.bondedBeast).toMatchObject({ stamp });
  }, 90_000);

  test("only the owner and the GM reach the companion", async () => {
    const app = await world();
    await app.reach(3, "phb");
    const sheet = await app.act({ type: "bond", beastId: app.creature("Wolf") });
    const { entity } = (await asToken(app.http.post(`/api/dnd5e/entities/mine?campaignId=${app.campaign.id}`), app.owner.token).send({
      name: "Vex", size: "medium", ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
    }).expect(201)).body as { entity: DnD5eEntityDetails };
    const other = `/api/dnd5e/entities/${entity.templateId}/pc-sheet`;
    const second = (await asToken(app.http.get(`${other}?campaignId=${app.campaign.id}`), app.owner.token).expect(200)).body as PcSheet;
    expect(second.companionBeasts).toBeUndefined();
    await asToken(app.http.post(`${other}/commands?campaignId=${app.campaign.id}`), app.owner.token)
      .send({ kind: "primalBeast", action: { type: "damage", stamp: bonded(sheet)!.stamp, amount: 1 }, expected: second.revisions }).expect(409);
    expect(await app.read()).toEqual(sheet);
  }, 60_000);

  test("the revised Beast Master keeps its own companion beside the older printing", async () => {
    const app = await world({ revised: true });
    await app.reach(2);
    const sheet = await app.advance(3, "tce", "land", "XPHB");
    expect(granted(sheet)).toEqual([{ printing: undefined, form: "land" }]);
    await app.refuseAct({ type: "summon" });
    expect(primal(await app.act({ type: "summon", damage: "bludgeoning" }))).toMatchObject({ damage: "bludgeoning", hp: 20 });
  }, 60_000);
});
