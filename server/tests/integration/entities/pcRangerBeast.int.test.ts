import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcAcquireRequest, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { primalCompanion } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { removeEntity } from "../../fixtures/encounters.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";

const CLIENT = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const NAMES = { land: "Beast of the Land", sea: "Beast of the Sea", sky: "Beast of the Sky" };
type Form = keyof typeof NAMES;
const answer = (form: Form) => picks("branch.primal-companion", [`beast-of-the-${form}`, NAMES[form]]);
const beast = (sheet: PcSheet) => primalCompanion(sheet)?.beast;
const stampOf = (sheet: PcSheet) => beast(sheet)!.stamp;
const slotsLeft = (sheet: PcSheet, level = 1) => sheet.calculated.pools.find(row => row.kind === "slot" && row.slotLevel === level)?.current;
const slot = "slot:1" as PcPoolId;

async function world({ level = 3, form = "land" as Form | null } = {}) {
  const app = await pinnedWorld({ throughLevel: 7, classFile: pinnedClasses(
    ["ranger", "XPHB", "Beast Master|XPHB", "Hunter|XPHB"], ["ranger", "PHB", "Beast Master|PHB"], ["hunter", "WoW"], ["demonhunter", "WoW"]) });
  const options = await app.previewOptions();
  const find = (kind: string, name: string, source: string) => options.find(row => row.kind === kind && row.name === name && row.source === source)!;
  const ranger = find("class", "Ranger", "XPHB");
  const master = options.find(row => row.kind === "subclass" && row.name === "Beast Master" && row.source === "XPHB" && row.parent?.id === ranger.id)!;
  const feature = find("subclassFeature", "Primal Companion", "XPHB");
  const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    changedAcquisitions(previous: PcSheet["build"], next: PcSheet["build"]): object[];
    previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[]; nodes: { id: string; option: { id: number }; choices: object[] }[] };
  };
  const advance = async (to: number, choice = form) => {
    const sheet = await app.read();
    const { build, expectedRevision } = app.levelTo(sheet, ranger, to);
    const levels = build.levels.map((row, i) => sheet.build.levels?.[i] ?? row);
    if (to >= 3) build.classes[0].subclass ??= pcBuildOrigin(master);
    if (!sheet.build.classes.length) build.classes[0].origin = pcBuildOrigin(ranger);
    // What the Build dialog sends: the subclass's own feature gives Primal Companion, which asks the form.
    const preview = (choices: object) => previewAcquire({ build, entity: sheet.entity, previous: sheet.build },
      changedAcquisitions(sheet.build, build), { ticks: {}, choices },
      { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
    const asked = preview({}).nodes.find(node => node.option.id === feature.id && node.choices.length);
    const { requests: acquire } = preview(asked && choice ? { [asked.id]: { [answer(choice).key]: { picks: answer(choice).selections, dirty: true } } } : {});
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
  const act = (action: object) => run({ kind: "primalBeast", action });
  /** A refusal leaves the whole sheet as it was. */
  const refuse = async (body: object, status = 409) => {
    const before = await app.read();
    const response = await post(body);
    expect({ status: response.status, body: response.body }).toMatchObject({ status });
    expect(await app.read()).toEqual(before);
    return response.body as { message?: string };
  };
  const refuseAct = (action: object, status?: number) => refuse({ kind: "primalBeast", action }, status);
  const rebuild = async (change: (build: PcSheet["build"]) => void) => {
    const sheet = await app.read();
    const build = structuredClone(sheet.build);
    change(build);
    await app.save({ build, expectedRevision: sheet.revisions.build }).expect(200);
    return app.read();
  };
  /** A build that no ordinary save would take, as older data may hold it. */
  const store = async (build: PcSheet["build"]) => {
    const { revisions } = await app.read();
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, revisions.build + 1));
    return app.read();
  };
  for (let next = 1; next <= level; next++) await advance(next);
  return { ...app, options, find, ranger, master, feature, advance, run, act, refuse, refuseAct, rebuild, store };
}

describe.skipIf(!existsSync(pinnedData))("Primal Companion on a saved player sheet", () => {
  test("only the bound copy can order its beast and undo the private payment", async () => {
    const app = await world();
    const stamp = stampOf(await app.act({ type: "summon", damage: "slashing" }));
    const table = await wizardEncounter(app, true);
    const expected = (await app.read()).revisions;
    const command = { kind: "primalBeast", expected, action: { type: "order", stamp, cost: "bonus", order: "strike" } } as const;
    const order = (targetId: number, gm = false) => table.send([{ type: "useBeast", values: { targetId, command } }], undefined, gm);
    await app.command(command).expect(409);
    expect(await order(1, true)).toMatchObject({ success: false });
    expect(await order(0)).toEqual({ success: true });
    expect(await order(0)).toMatchObject({ success: false });
    expect(beast(await app.read())?.turn).toMatchObject({ bonus: true, order: "strike" });
    await table.correct();
    expect(beast(await app.read())?.turn).toBeUndefined();
  }, 60_000);

  test("a release and replacement break the old command and its correction even for the GM", async () => {
    const app = await world();
    const stamp = stampOf(await app.act({ type: "summon", damage: "slashing" }));
    const first = await wizardEncounter(app);
    const order = { type: "order", stamp, cost: "bonus", order: "strike" } as const;
    const command = { kind: "primalBeast", expected: (await app.read()).revisions, action: order } as const;
    expect(await first.send([{ type: "useBeast", values: { targetId: 0, command } }])).toEqual({ success: true });
    const url = `/api/dnd5e/encounters/${first.encounterId}/history`;
    const history = async () => (await asToken(app.http.get(url), app.gm.token).query({ mine: 0 }).expect(200)).body as EncounterHistory;
    const action = (await history()).entries[0];
    expect(action.correction).toMatchObject({ ok: true });
    await first.board.send(removeEntity(0));
    const replaced = await app.run({ kind: "rest", rest: { kind: "long", completed: true, beast: { stamp, replace: "piercing" } } });
    const next = await wizardEncounter(app);
    const before = await app.read();
    expect(stampOf(before)).toBe(stampOf(replaced));
    expect(stampOf(before)).not.toBe(stamp);
    expect((await history()).entries.find(row => row.operationId === action.operationId)?.correction).toMatchObject({ ok: false });
    expect(await next.send([{ type: "useBeast", values: { targetId: 0, command: { ...command, expected: before.revisions } } }], undefined, true)).toMatchObject({ success: false });
    expect(await app.read()).toEqual(before);
  }, 60_000);

  test("the beast is summoned, falls, is paid for once and returns, and survives reloads and both rests", async () => {
    const app = await world({ level: 2 });
    const { act, refuseAct, refuse } = app;
    expect((await app.read()).ranger?.beasts).toBeUndefined();
    await refuseAct({ type: "summon", damage: "slashing" });
    const ready = await app.advance(3);
    expect(ready.ranger?.beasts).toMatchObject([{ classId: ID, form: "land" }]);
    expect(beast(ready)).toBeUndefined();

    for (const forged of [{ type: "summon", damage: "fire" }, { type: "summon", damage: "slashing", hp: 500 }, { type: "summon", damage: "slashing", form: "sky" }]) {
      await refuseAct(forged, 400);
    }
    const summoned = await act({ type: "summon", damage: "slashing" });
    expect(beast(summoned)).toMatchObject({ form: "land", damage: "slashing", hp: 20 });
    expect(slotsLeft(summoned)).toBe(slotsLeft(ready));
    const stamp = stampOf(summoned);
    await refuseAct({ type: "summon", damage: "slashing" });
    await refuseAct({ type: "damage", stamp: stamp + 1, amount: 3 });
    await refuseAct({ type: "damage", amount: 3 }, 400);
    await refuseAct({ type: "revive", stamp, poolId: slot, withinHour: true });

    const hurt = await act({ type: "damage", stamp, amount: 15 });
    expect(beast(hurt)?.hp).toBe(5);
    expect(hurt.vitals.currentHp).toBe(ready.vitals.currentHp);
    const short = await app.run({ kind: "rest", rest: { kind: "short", completed: true, beast: { stamp, hitDice: [3] } } });
    expect(beast(short)).toMatchObject({ hp: 10, hitDiceSpent: 1 });
    await refuse({ kind: "rest", rest: { kind: "short", completed: true, beast: { stamp: stamp + 1, hitDice: [3] } } });
    const long = await app.run({ kind: "rest", rest: { kind: "long", completed: true } });
    expect(beast(long)).toMatchObject({ hp: 20, stamp });
    expect(beast(long)?.hitDiceSpent).toBeUndefined();

    const fallen = await act({ type: "damage", stamp, amount: 99 });
    expect(beast(fallen)?.hp).toBe(0);
    const slept = await app.run({ kind: "rest", rest: { kind: "long", completed: true } });
    expect(beast(slept)?.hp).toBe(0);
    await refuseAct({ type: "return", stamp, minutePassed: true });
    // The reply to the payment is lost, so the client sends the same request again.
    const pay = { kind: "primalBeast", action: { type: "revive", stamp, poolId: slot, withinHour: true }, expected: slept.revisions };
    await app.command(pay).expect(200);
    const paid = await app.read();
    expect(beast(paid)).toMatchObject({ hp: 0, returning: true });
    expect(slotsLeft(paid)).toBe(slotsLeft(slept)! - 1);
    await app.command(pay).expect(409);
    expect(await app.read()).toEqual(paid);
    await refuseAct(pay.action);
    const back = await act({ type: "return", stamp, minutePassed: true });
    expect(beast(back)).toMatchObject({ hp: 20, stamp });
    expect(slotsLeft(back)).toBe(slotsLeft(paid));
    await refuseAct({ type: "return", stamp, minutePassed: true });

    // With every slot spent there is no revival. The Long Rest can still replace the body.
    await app.run({ kind: "spendPool", poolId: slot, amount: slotsLeft(back) });
    await act({ type: "damage", stamp, amount: 20 });
    await refuseAct(pay.action);
    const replaced = await app.run({ kind: "rest", rest: { kind: "long", completed: true, beast: { stamp, replace: "piercing" } } });
    expect(beast(replaced)).toMatchObject({ hp: 20, damage: "piercing" });
    expect(stampOf(replaced)).not.toBe(stamp);
    await refuseAct({ type: "damage", stamp, amount: 1 });
    await refuse({ kind: "rest", rest: { kind: "long", completed: true, beast: { stamp, replace: "slashing" } } });
  }, 60_000);

  test("levels, edits and hidden links keep the beast, and losing the feature ends it", async () => {
    const app = await world({ form: "sea" });
    const { act } = app;
    await app.refuseAct({ type: "summon", damage: "slashing" });
    const first = await act({ type: "summon", damage: "bludgeoning" });
    const stamp = stampOf(first);
    const hurt = await act({ type: "damage", stamp, amount: 4 });
    const kept = beast(hurt);
    expect(beast((await app.unchanged()).after)).toEqual(kept);
    expect(beast(await app.rebuild(build => { build.features.find(row => row.source.catalogId === app.feature.id)!.name = "My wolf"; }))).toEqual(kept);
    const raised = await app.advance(4);
    expect(beast(raised)).toEqual(kept);
    expect(beast(await act({ type: "heal", stamp, amount: 99 }))?.hp).toBe(25);
    // A changed answer waits for the next body.
    const turned = await app.rebuild(build => {
      build.features.find(row => row.source.catalogId === app.feature.id)!.choices = [answer("sky")];
    });
    expect(turned.ranger?.beasts).toMatchObject([{ form: "sky" }]);
    expect(beast(turned)).toMatchObject({ form: "sea", stamp });
    await app.edit(app.master.id, { name: "Pack Leader" });
    for (const id of [app.master.id, app.feature.id]) await app.hide(id);
    const hidden = await app.read();
    expect(hidden.build.classes[0].subclass?.catalogId).toBeUndefined();
    expect(beast(hidden)).toMatchObject({ form: "sea", hp: 25, stamp });
    expect(beast((await app.unchanged()).after)).toMatchObject({ hp: 25, stamp });
    expect(beast(await act({ type: "damage", stamp, amount: 5 }))?.hp).toBe(20);
    for (const id of [app.master.id, app.feature.id]) await app.hide(id, false);
    const options = await app.previewOptions();
    expect(beast(await app.undo(4, options))).toMatchObject({ stamp });
    const lost = await app.undo(3, options);
    expect(lost.ranger?.beasts).toBeUndefined();
    expect(lost.play.primalBeast).toBeUndefined();
    await app.refuseAct({ type: "damage", stamp, amount: 1 });
    const again = await app.advance(3, "sea");
    expect(again.play.primalBeast).toBeUndefined();
    const second = await act({ type: "summon", damage: "piercing" });
    expect(stampOf(second)).not.toBe(stamp);
    // The GM takes the class away.
    const gone = await app.undo(1, options);
    expect(gone.build.classes).toEqual([]);
    expect(gone.play.primalBeast).toBeUndefined();
  }, 60_000);

  test("another class, printing, subclass or a namesake never gives a beast, and an edit to one ends it", async () => {
    const app = await world();
    const { build } = await app.act({ type: "summon", damage: "slashing" });
    const namesake = await app.create({ kind: "subclassFeature", name: "Primal Companion", description: "A house version.", level: 3 });
    const custom = await app.create({ kind: "subclass", name: "Beast Master", description: "A house version." });
    const oldRanger = app.find("class", "Ranger", "PHB");
    const loan = (id: number, name: string) => (next: PcSheet["build"]) => { Object.assign(next.classes[0].origin, { catalogId: id, name }); };
    const wrong: [string, (next: PcSheet["build"]) => void][] = [
      ["an old Demon Hunter loan", loan(app.find("class", "Demon Hunter", "WoW").id, "Demon Hunter")],
      ["the PHB Ranger", loan(oldRanger.id, "Ranger")],
      ["another subclass", next => { next.classes[0].subclass!.catalogId = app.find("subclass", "Hunter", "XPHB").id; }],
      ["a custom subclass", next => { next.classes[0].subclass!.catalogId = custom.id; }],
      ["a custom feature", next => { next.features.find(row => row.source.catalogId === app.feature.id)!.source.catalogId = namesake.id; }],
    ];
    for (const [name, change] of wrong) {
      const next = structuredClone(build);
      change(next);
      const sheet = await app.store(next);
      expect({ name, beasts: sheet.ranger?.beasts }).toEqual({ name, beasts: undefined });
      await app.refuseAct({ type: "summon", damage: "slashing" });
      await app.refuseAct({ type: "damage", stamp: sheet.play.primalBeast?.stamp ?? 1, amount: 1 });
    }
    // The next ordinary save clears a body whose feature is gone, so restoring the class can't bring it back.
    expect((await app.unchanged()).after.play.primalBeast).toBeUndefined();
    expect(beast(await app.store(build))).toBeUndefined();
  }, 60_000);

  test("a sheet without an answer points nowhere until it has one, and still saves", async () => {
    const app = await world({ form: null });
    expect((await app.read()).ranger?.beasts?.[0].form).toBeUndefined();
    expect((await app.refuseAct({ type: "summon", damage: "slashing" })).message).toContain("form");
    expect((await app.unchanged()).after.play.primalBeast).toBeUndefined();
  }, 60_000);

  test("clearing the form keeps the present beast and the link to the choice when nothing else is a Ranger grant", async () => {
    const app = await world();
    const { build } = await app.read();
    // An older or selectively taken build: no Favored Enemy, no class spell, no other award to look up.
    const bare = structuredClone(build);
    bare.pools = bare.pools.filter(row => row.resourceKey !== "favored-enemy");
    bare.spellSources = [];
    bare.features = bare.features.filter(row => row.source.catalogId === app.feature.id);
    for (const origin of [bare.classes[0].origin, bare.classes[0].subclass!]) origin.applied = [];
    const ready = await app.store(bare);
    expect(ready.ranger?.beasts).toMatchObject([{ form: "land" }]);
    const stamp = stampOf(await app.act({ type: "summon", damage: "slashing" }));
    await app.act({ type: "damage", stamp, amount: 15 });
    const held = beast(await app.run({ kind: "rest", rest: { kind: "short", completed: true, beast: { stamp, hitDice: [3] } } }));
    expect(held).toMatchObject({ hp: 10, hitDiceSpent: 1, stamp });
    const cleared = await app.rebuild(next => { next.features[0].choices = []; });
    expect(cleared.build.features[0].choices).toEqual([]);
    expect(cleared.ranger?.beasts).toHaveLength(1);
    expect(cleared.ranger?.beasts?.[0].form).toBeUndefined();
    expect(beast(cleared)).toEqual(held);
    expect(beast((await app.unchanged()).after)).toEqual(held);
    const again = await app.rebuild(next => { next.features[0].choices = [answer("sky")]; });
    expect(again.ranger?.beasts).toMatchObject([{ form: "sky" }]);
    expect(beast(again)).toEqual(held);
    await app.refuseAct({ type: "summon", damage: "slashing" });
  }, 60_000);

  test("only the owner and the GM reach the beast, and a second character keeps its own", async () => {
    const app = await world();
    const sheet = await app.act({ type: "summon", damage: "slashing" });
    const stamp = stampOf(sheet);
    const hit = (from: PcSheet, amount: number) => ({ kind: "primalBeast", action: { type: "damage", stamp, amount }, expected: from.revisions });
    const stranger = await createPlayer();
    const refused = await app.command(hit(sheet, 1), stranger.token);
    expect([403, 404]).toContain(refused.status);
    expect(await app.read()).toEqual(sheet);
    await app.command(hit(sheet, 6), app.gm.token).expect(200);
    const after = await app.read();
    expect(beast(after)?.hp).toBe(14);
    const { entity } = (await asToken(app.http.post(`/api/dnd5e/entities/mine?campaignId=${app.campaign.id}`), app.owner.token).send({
      name: "Vex", size: "medium", ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
    }).expect(201)).body as { entity: DnD5eEntityDetails };
    const other = `/api/dnd5e/entities/${entity.templateId}/pc-sheet`;
    const query = `?campaignId=${app.campaign.id}`;
    const second = (await asToken(app.http.get(other + query), app.owner.token).expect(200)).body as PcSheet;
    await asToken(app.http.post(`${other}/commands${query}`), app.owner.token).send(hit(second, 5)).expect(409);
    expect((await asToken(app.http.get(other + query), app.owner.token).expect(200)).body).toEqual(second);
    expect(await app.read()).toEqual(after);
  }, 60_000);

  test("an encounter keeps HP bookkeeping, refuses new or returning bodies, and ends the beast only with a dead Ranger", async () => {
    const app = await world();
    const { act, refuse, refuseAct } = app;
    const free = await app.read();
    const table = await wizardEncounter(app);
    expect((await app.read()).context.authority.kind).toBe("live");
    expect((await refuseAct({ type: "summon", damage: "slashing" })).message).toContain("during an encounter");
    await table.board.send(removeEntity(0));
    expect((await app.read()).vitals.currentHp).toBe(free.vitals.currentHp);
    const stamp = stampOf(await act({ type: "summon", damage: "slashing" }));
    const fight = await wizardEncounter(app);
    const { version } = await fight.stored();
    expect(beast(await act({ type: "damage", stamp, amount: 8 }))?.hp).toBe(12);
    expect(beast(await act({ type: "heal", stamp, amount: 3 }))?.hp).toBe(15);
    expect(beast(await act({ type: "damage", stamp, amount: 15 }))?.hp).toBe(0);
    expect((await refuseAct({ type: "revive", stamp, poolId: slot, withinHour: true })).message).toContain("during an encounter");
    await refuse({ kind: "rest", rest: { kind: "long", completed: true, beast: { stamp, replace: "slashing" } } });
    expect((await fight.stored()).version).toBe(version);
    // Down with one failure is not dead.
    await fight.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await fight.board.send({ type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 1 } });
    await fight.board.send(removeEntity(0));
    const down = await app.read();
    expect(down.vitals.currentHp).toBe(0);
    expect(beast(down)).toMatchObject({ hp: 0, stamp });
    const last = await wizardEncounter(app);
    await last.board.send({ type: "setDeathSaves", values: { targetId: 0, successes: 0, failures: 3 } });
    await last.board.send(removeEntity(0));
    expect((await app.read()).play.primalBeast).toBeUndefined();
  }, 60_000);
});
