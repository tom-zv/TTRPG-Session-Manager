import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PaladinAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { HANDS, knight } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { removeEntity } from "../../fixtures/encounters.js";
import { withRider } from "../../fixtures/spellRiders.js";
import { beastCaster, beastTable, ok, slot } from "../../support/beastTable.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { rebuild, spent, type BeastRoute } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";

type Table = Awaited<ReturnType<typeof beastTable>>;
const ROUTES = ["mastery", "survival"] as const satisfies readonly BeastRoute[];
const haste = ({ stamp }: Table) => ({ type: "spell", stamp, cost: "bonus" }) as const;
const used = async ({ app }: Table) => (await app.read()).play.beastSpellSpent;
/** The Hunter pays for a mark, and their next turn begins. */
const marked = async (t: Table) => {
  expect(await t.cast(await t.free())).toEqual(ok);
  for (let i = 0; i < 3; i++) await t.advance();
};
const bear = { damage: "slashing", family: "bear" } as const;

describe.skipIf(!existsSync(pinnedData))("a bound Warcraft Hunter's pet", () => {
  test.each(ROUTES)("acts only on the board, with the awards that %s gave", async route => {
    const t = await beastTable(route, 7);
    const { app, stamp } = t;
    expect((await app.read()).ranger?.beasts).toEqual([expect.objectContaining({ training: true })]);
    expect((await app.read()).ranger?.beasts?.[0]).not.toHaveProperty("fury");
    expect(await t.beast()).toMatchObject({ family: "wolf", form: "land", hp: 40 });
    await app.command((await t.event(t.order)).values.command).expect(409);
    await t.refused(() => t.act({ ...t.order, stamp: stamp + 1 }));
    await t.refused(() => t.act({ ...t.order, cost: "attack" }));
    await t.refused(() => t.act({ type: "order", order: "strike", cost: "free", stamp }));
    const { version } = await t.stored();
    const command = await t.event(t.order);
    expect(await t.send([command])).toEqual(ok);
    await t.refused(() => t.send([command], version));
    await t.refused(() => t.act({ type: "order", order: "strike", cost: "attack", stamp }));
    expect((await t.beast())?.turn).toEqual({ order: "strike", cost: "bonus", maneuver: "help", bonus: true });
    await t.refused(async () => t.cast(await t.free()));
    await t.correct();
    expect((await t.beast())?.turn).toBeUndefined();
    expect(await t.act({ type: "order", order: "strike", cost: "attack", stamp })).toEqual(ok);
    expect(await t.act({ type: "attack", stamp })).toEqual(ok);
    await t.refused(() => t.act({ type: "attack", stamp }));
    expect(await t.cast(await t.free())).toEqual(ok);
    expect(spent(await app.read())).toEqual([["Favored Enemy", 1]]);
  }, 60_000);

  test("Survival has no pet spell and no distance to keep", async () => {
    const t = await beastTable("survival", 7);
    await t.refused(() => t.act(haste(t)));
    await t.app.command({ kind: "primalBeast", expected: (await t.app.read()).revisions,
      action: { type: "distance", stamp: t.stamp, within: false } }).expect(409);
    expect(await t.beast()).toMatchObject({ hp: 40, stamp: t.stamp });
    expect(await used(t)).toBeUndefined();
  }, 60_000);

  test.each([["mastery", 11, "1d6"], ["survival", 20, "1d10"]] as const)("%s at %i adds %s to the first hit on its own quarry", async (route, level, die) => {
    const t = await beastTable(route, level);
    expect(await t.cast(await t.free())).toEqual(ok);
    const [mark] = await t.marks();
    const hit = { type: "markedHit", applicationId: mark.id, quarryId: t.goblin, stamp: t.stamp } as const;
    await t.refused(() => t.act({ ...hit, quarryId: t.ogre }));
    expect(await t.act(hit)).toEqual(ok);
    await t.refused(() => t.act(hit));
    expect((await t.beast())?.turn).toEqual({ bonus: true, markedHit: die });
    await t.advance();
    expect(await t.act({ type: "reaction", stamp: t.stamp })).toEqual(ok);
    expect(await t.act(hit)).toEqual(ok);
    expect(reactionSpent(await t.stored(), 0)).toBe(false);
  }, 60_000);

  test("its spell is the beast's own action and leaves the Hunter's mark and concentration alone", async () => {
    const t = await beastTable("mastery", 7);
    const { app, stamp } = t;
    expect(await t.cast(await t.free())).toEqual(ok);
    // The mark took the Bonus Action, and an exchanged attack buys only a Strike.
    await t.refused(() => t.act(haste(t)));
    await t.refused(() => t.act({ ...haste(t), cost: "attack" as never }));
    await t.refused(() => t.act({ ...haste(t), cost: "free" }));
    await t.refused(() => t.act({ type: "spell", stamp }));
    const held = { marks: await t.marks(), concentration: await t.held(), spent: spent(await app.read()) };
    for (let i = 0; i < 3; i++) await t.advance();
    const cast = await t.event({ ...haste(t), maneuver: "dash" });
    await app.command(cast.values.command).expect(409);
    await app.command((await t.event({ type: "spell", stamp })).values.command).expect(409);
    const { version } = await t.stored();
    expect(await t.send([cast])).toEqual(ok);
    await t.refused(() => t.send([cast], version));
    await t.refused(() => t.act(haste(t)));
    expect((await t.beast())?.turn).toEqual({ order: "spell", cost: "bonus", maneuver: "dash", bonus: true });
    expect(await used(t)).toBe(true);
    const now = { marks: await t.marks(), concentration: await t.held(), spent: spent(await app.read()) };
    const clock = held.marks[0].clock!;
    expect(now).toEqual({ ...held, marks: [expect.objectContaining({ id: held.marks[0].id, clock: expect.objectContaining({ remaining: clock.remaining! - 1 }) as unknown })] });
    expect(await t.act({ type: "attack", stamp })).toEqual(ok);
    for (let i = 0; i < 3; i++) await t.advance();
    await t.refused(() => t.act(haste(t)), /Long Rest/);
    expect(await t.act(t.order)).toEqual(ok);
  }, 60_000);

  test.each([
    ["Bear", { damage: "slashing", family: "bear" }],
    ["Serpent of the sea", { damage: "piercing", family: "serpent-sea" }],
  ] as const)("a %s spends the same one use for the spell of its own family", async (_, pet) => {
    const t = await beastTable("mastery", 6, pet);
    await t.refused(() => t.act({ ...haste(t), maneuver: "help" }));
    expect(await t.act(haste(t))).toEqual(ok);
    expect(await t.beast()).toMatchObject({ family: pet.family, turn: { order: "spell", cost: "bonus" } });
    expect(await used(t)).toBe(true);
  }, 60_000);

  test("an incapacitated Hunter's beast may cast by itself, near its Hunter only", async () => {
    const t = await beastTable("mastery", 7);
    const near = async (within: boolean) => t.app.command({ kind: "primalBeast", expected: (await t.app.read()).revisions,
      action: { type: "distance", stamp: t.stamp, within } }).expect(200);
    await near(false);
    await t.refused(() => t.act(haste(t)), /60 feet/);
    await near(true);
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.refused(() => t.act(haste(t)));
    expect(await t.act({ ...haste(t), cost: "free" })).toEqual(ok);
    expect((await t.beast())?.turn).toEqual({ order: "spell", cost: "free" });
    expect(await used(t)).toBe(true);
  }, 60_000);

  test("undo returns the use and its Bonus Action beside a later wound, and rewind and redo keep both sides", async () => {
    const t = await beastTable("mastery", 7);
    const special = (await t.app.read()).build.features.find(row => row.name === "Pet Specialization")!;
    // The counter an earlier Build granted is the same use.
    await rebuild(t.app.id, build => { build.pools.push({ id: "older" as PcManualPoolId, label: "Beast's Haste", resourceKey: "beast-ferocity",
      source: special.source, capacity: 1, recovery: [{ on: "long", kind: "all" }] }); });
    const state = async () => {
      const { play } = await t.app.read();
      return { hp: play.primalBeast?.hp, turn: play.primalBeast?.turn, used: play.beastSpellSpent, counter: play.spent["older" as PcManualPoolId], slots: play.spent[slot] };
    };
    await marked(t);
    const mark = async () => {
      const marks = (await t.marks()).map(row => ({ ...row, clock: undefined }));
      return { marks, concentration: await t.held(), paid: spent(await t.app.read()).filter(([name]) => name === "Favored Enemy") };
    };
    const paid = await mark();
    expect(paid.paid).toEqual([["Favored Enemy", 1]]);
    expect(await t.act(haste(t))).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    await t.hp(4);
    await t.app.command({ kind: "spendPool", amount: 1, poolId: slot, expected: (await t.app.read()).revisions }).expect(200);
    const cast = { hp: 36, turn: { order: "spell", cost: "bonus", bonus: true }, used: true, counter: 1, slots: 1 };
    const open = { hp: 36, slots: 1 };
    expect(await state()).toEqual(cast);
    await t.correct();
    expect(await state()).toEqual(open);
    expect(await mark()).toEqual(paid);
    await t.correct();
    expect(await state()).toEqual(cast);
    await t.board.send({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
    await t.advance();
    await t.group(anchor, "rewind");
    expect(await state()).toEqual(open);
    expect(await mark()).toEqual(paid);
    await t.group(anchor, "redo");
    expect(await state()).toEqual(cast);
    expect(await mark()).toEqual(paid);
  }, 60_000);

  test.each(["endCombat", "resetEncounter"] as const)("%s keeps the use spent until a Long Rest, for any body", async ending => {
    const t = await beastTable("mastery", 7);
    await marked(t);
    expect(await t.act(haste(t))).toEqual(ok);
    const old = await t.event(t.order);
    await t.finish(ending);
    const { play, revisions } = await t.app.read();
    expect(play.primalBeast).toEqual({ ...await t.beast(), turn: undefined });
    expect(play.beastSpellSpent).toBe(true);
    expect(spent(await t.app.read())).toEqual([["Favored Enemy", 1]]);
    expect(await t.send([old])).toMatchObject({ success: false });
    // The sheet is free again only once the fight has let go of it.
    if (ending === "resetEncounter") return;
    const again = { kind: "primalBeast", expected: revisions, action: { type: "spell", stamp: t.stamp } } as const;
    await t.app.command(again).expect(409);
    await t.app.command({ kind: "rest", expected: revisions, rest: { kind: "long", completed: true, beast: { stamp: t.stamp, replace: "slashing", family: "cat" } } }).expect(200);
    const rested = (await t.app.read()).play;
    expect(rested.beastSpellSpent).toBeUndefined();
    expect(rested.primalBeast).toMatchObject({ family: "cat" });
    expect(rested.primalBeast?.stamp).not.toBe(t.stamp);
  }, 60_000);

  test("Tenacity's HP stays with the distance through orders, revival, return and their corrections", async () => {
    const t = await beastTable("mastery", 6, bear);
    const { app, stamp } = t;
    const near = async (within: boolean) => app.command({ kind: "primalBeast", expected: (await app.read()).revisions,
      action: { type: "distance", stamp, within } }).expect(200);
    expect((await t.beast())?.hp).toBe(41);
    await near(false);
    expect((await t.beast())?.hp).toBe(35);
    await near(true);
    expect(await t.act({ type: "order", order: "strike", cost: "bonus", stamp })).toEqual(ok);
    await t.correct();
    expect(await t.beast()).toMatchObject({ hp: 35, family: "bear" });
    await t.hp(99);
    await near(false);
    await t.board.send(removeEntity(t.ogre));
    await t.board.send(removeEntity(t.goblin));
    expect(await t.act(t.revive)).toEqual(ok);
    for (let i = 0; i < 10; i++) await t.advance();
    expect(await t.act({ type: "return", stamp, minutePassed: true })).toEqual(ok);
    expect(await t.beast()).toMatchObject({ hp: 41, stamp });
    expect(await t.beast()).not.toHaveProperty("apart");
    await t.correct();
    expect(await t.beast()).toMatchObject({ hp: 0, returning: true, apart: true });
    // The recorded return started from the beast apart. It cannot be replayed over another distance.
    await near(true);
    expect((await t.history()).find(row => row.reversal === null)?.correction).toMatchObject({ ok: false });
    await near(false);
    await t.correct();
    expect(await t.beast()).toMatchObject({ hp: 41 });
    expect(await t.beast()).not.toHaveProperty("apart");
    expect((await app.read()).play.spent[slot]).toBe(1);
  }, 90_000);

  test("a mastery given up for the beast stays with its family through orders and the end", async () => {
    const t = await beastTable("mastery", 7, sheet => {
      const { ref, key, weapon } = sheet.ranger!.beasts![0].warcraft!.masteries[0];
      return { damage: "piercing", family: "serpent-land", mastery: { ref, key, weapon } };
    });
    const given = (await t.app.read()).play.beastMastery;
    expect(given?.given).toMatchObject({ weapon: "weapon:longbow", family: "serpent-land" });
    expect(await t.act({ type: "spell", stamp: t.stamp, cost: "bonus" })).toEqual(ok);
    await t.finish("endCombat");
    expect((await t.app.read()).play.beastMastery).toEqual(given);
  }, 60_000);

  test("only the copy that holds the sheet and its present controller can act, and observers learn nothing", async () => {
    const t = await beastTable("mastery", 7, undefined, true);
    const { app } = t;
    const other = await createPlayer();
    await campaignService.addMember(app.campaign.id, other.user.id);
    const viewer = await scriptedEncounterClient(await t.connect("/encounter", other.token), t.encounterId, "other");
    const seen: EncounterOperation[] = [];
    viewer.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
    const cast = await t.event(haste(t));
    await t.refused(() => t.send([{ ...cast, values: { ...cast.values, targetId: 1 } }]));
    const opening = (await t.stored()).version;
    expect(await t.send([cast])).toEqual(ok);
    await viewer.waitForVersion(opening + 1);
    expect(seen.map(row => row.appliedEvents)).toEqual([[]]);
    expect(JSON.stringify([seen, viewer.state])).not.toMatch(/primalBeast|beastSpell|useBeast|stamp|wolf|Haste/i);
    const [anchor] = await t.history();
    const history = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), other.token).query({ mine: 0, undone: "show" }).expect(200);
    expect(history.text).not.toContain(anchor.operationId);
    if (!anchor.correction?.ok) throw new Error(JSON.stringify(anchor.correction));
    const reaction = await t.event({ type: "reaction", stamp: t.stamp });
    await asToken(app.http.put(`/api/dnd5e/entities/${app.id}/controllers`), app.gm.token).send({ userIds: [other.user.id] }).expect(200);
    expect(await t.send([reaction])).toMatchObject({ success: false });
    expect(await t.send([{ type: "history", values: anchor.correction.preview }])).toMatchObject({ success: false });
    expect(await t.send([reaction], undefined, true)).toEqual(ok);
  }, 60_000);

  test("death ends the beast but not its spent use, and Undo of the death brings it back", async () => {
    const t = await beastTable("mastery", 7);
    expect(await t.act(haste(t))).toEqual(ok);
    await t.board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    expect(await t.beast()).toBeDefined();
    await t.board.send({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
    expect(await t.beast()).toBeUndefined();
    expect(await used(t)).toBe(true);
    await t.correct(true);
    expect(await t.beast()).toMatchObject({ family: "wolf", turn: { order: "spell" } });
    expect(await used(t)).toBe(true);
  }, 60_000);
});

/** The Hunter also has levels of Paladin, and counts that turn on Play. */
async function crusader(route: BeastRoute, hunter: number, level: number, track = true) {
  const t = await beastTable(route, hunter);
  const { build } = knight(level);
  await rebuild(t.app.id, held => {
    for (const entry of build.classes) held.classes.push({ ...entry, origin: { ...entry.origin, catalogId: undefined } });
    held.features.push(...build.features.map(row => ({ ...row, source: { ...row.source, catalogId: undefined } })));
    held.pools.push(...build.pools.filter(row => row.id === HANDS));
  });
  const paladin = async (action: PaladinAction, status = 200) => {
    const expected = (await t.app.read()).revisions;
    const { body } = await t.app.command({ kind: "paladin", action, expected }).expect(status);
    return body as unknown;
  };
  const hands = async (status = 200) => paladin({ kind: "hands", hp: 1, remove: [], target: { kind: "other", name: "Echo", feet: 5, bloodied: false } }, status);
  const attack = async (status = 200) => paladin({ kind: "attack", weapon: "unarmed", grip: "one", mode: "normal", target: { name: "Goblin", feet: 5 },
    result: "miss", dice: [], revision: (await t.app.read()).revisions.inventory }, status);
  const costs = async () => {
    const { play } = await t.app.read();
    return { pet: play.primalBeast?.turn, turn: play.paladin?.turn, attacks: play.paladin?.attacks?.count, hands: play.spent[HANDS] ?? 0 };
  };
  const trade = { type: "order", order: "strike", cost: "attack", stamp: t.stamp } as const;
  const redo = async () => (await t.history()).find(row => row.reversal === null)!.correction;
  if (track) await paladin({ kind: "turn", step: "start" });
  return { ...t, paladin, hands, attack, costs, trade, redo };
}

describe.skipIf(!existsSync(pinnedData))("a Hunter whose Paladin turn is tracked pays each cost once", () => {
  test("Haste and Lay on Hands share one Bonus Action in both orders, and Redo cannot take it back", async () => {
    const t = await crusader("mastery", 6, 1);
    expect(await t.act(haste(t))).toEqual(ok);
    const { revisions } = await t.app.read();
    await t.hands(409);
    expect((await t.app.read()).revisions).toEqual(revisions);
    await t.correct();
    await t.hands();
    const paid = await t.costs();
    expect(paid).toMatchObject({ turn: { "bonus action": "Lay on Hands" }, hands: 1 });
    expect(paid.pet).toBeUndefined();
    await t.refused(() => t.act(haste(t)));
    await t.refused(async () => t.cast(await t.free()));
    expect(await t.redo()).toMatchObject({ ok: false, reason: "resource" });
    // The traded attack is another cost.
    expect(await t.act(t.trade)).toEqual(ok);
    expect(await t.costs()).toMatchObject({ ...paid, pet: { order: "strike", attacks: 1 } });
    expect(await used(t)).toBeUndefined();
  }, 60_000);

  test("a sole attack is made or traded in both orders, never both, also after Undo and a reload", async () => {
    const t = await crusader("survival", 3, 1);
    expect(await t.act(t.trade)).toEqual(ok);
    encounterEngineManager.discardEngine(t.encounterId);
    await t.attack(409);
    await t.correct();
    await t.attack();
    encounterEngineManager.discardEngine(t.encounterId);
    await t.refused(() => t.act(t.trade));
    await t.refused(() => t.act({ type: "attack", stamp: t.stamp }));
    expect(await t.redo()).toMatchObject({ ok: false, reason: "resource" });
    expect(await t.act({ type: "order", order: "strike", cost: "bonus", stamp: t.stamp })).toEqual(ok);
    await t.hands(409);
    for (let i = 0; i < 3; i++) await t.advance();
    await t.attack();
    await t.hands();
    expect(await t.costs()).toMatchObject({ attacks: 1, hands: 1 });
  }, 60_000);

  test("Extra Attack leaves one personal attack beside a trade and Lay on Hands, and Redo may use the free one", async () => {
    const t = await crusader("survival", 5, 1);
    await t.attack();
    expect(await t.act(t.trade)).toEqual(ok);
    await t.attack(409);
    await t.refused(() => t.act({ type: "attack", stamp: t.stamp }));
    await t.hands();
    const all = await t.costs();
    expect(all).toMatchObject({ pet: { attacks: 1 }, attacks: 1, hands: 1 });
    await t.correct();
    expect(await t.costs()).toEqual({ ...all, pet: undefined });
    await t.correct();
    expect(await t.costs()).toEqual(all);
    await t.correct();
    await t.attack();
    expect(await t.redo()).toMatchObject({ ok: false, reason: "resource" });
    expect(await t.costs()).toEqual({ ...all, pet: undefined, attacks: 2 });
  }, 60_000);

  test("a grouped Redo waits for the Bonus Action spent since, and Rewind keeps that payment", async () => {
    const t = await crusader("mastery", 6, 1);
    expect(await t.act(haste(t))).toEqual(ok);
    const anchor = (await t.history())[0].operationId;
    await t.board.send({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
    await t.group(anchor, "rewind");
    await t.hands();
    const paid = await t.costs();
    await expect(t.group(anchor, "redo")).rejects.toThrow("resource");
    expect(await t.costs()).toEqual(paid);
    expect(await used(t)).toBeUndefined();
    // A later trade goes back and forth beside that payment.
    expect(await t.act(t.trade)).toEqual(ok);
    const traded = await t.costs();
    const trade = (await t.history())[0].operationId;
    await t.board.send({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
    await t.group(trade, "rewind");
    expect(await t.costs()).toEqual(paid);
    await t.group(trade, "redo");
    expect(await t.costs()).toEqual(traded);
  }, 60_000);

  test.each(["personal", "traded"] as const)("with the %s attack first, a turn that ends, comes back and ends again charges nothing", async first => {
    const t = await crusader("survival", 5, 1);
    const swap = async () => { expect(await t.act(t.trade)).toEqual(ok); };
    await (first === "personal" ? t.attack() : swap());
    await (first === "personal" ? swap() : t.attack());
    const all = await t.costs();
    expect(all).toMatchObject({ pet: { attacks: 1 }, attacks: 1 });
    await t.advance();
    const over = await t.costs();
    expect(over).toMatchObject({ pet: { attacks: 1 }, turn: { action: "Attack · Unarmed Strike" } });
    for (let i = 0; i < 2; i++) {
      await t.correct(true);
      encounterEngineManager.discardEngine(t.encounterId);
      expect(await t.costs()).toEqual(all);
      await t.refused(() => t.act({ type: "attack", stamp: t.stamp }));
      await t.correct(true);
      expect(await t.costs()).toEqual(over);
    }
    // The next turn pays anew.
    for (let i = 0; i < 2; i++) await t.advance();
    await t.attack();
    expect(await t.act(t.trade)).toEqual(ok);
  }, 60_000);

  test("a trade and the end of its turn come back as one group, unless an attack was made in its place", async () => {
    const t = await crusader("survival", 5, 1);
    await t.attack();
    expect(await t.act(t.trade)).toEqual(ok);
    const trade = (await t.history())[0].operationId;
    const all = await t.costs();
    await t.advance();
    const over = await t.costs();
    await t.group(trade, "rewind");
    expect(await t.costs()).toEqual({ ...all, pet: undefined });
    await t.group(trade, "redo");
    expect(await t.costs()).toEqual(over);
    // An attack made in its place is a real cost.
    await t.group(trade, "rewind");
    await t.attack();
    await expect(t.group(trade, "redo")).rejects.toThrow("resource");
    expect(await t.costs()).toEqual({ ...all, pet: undefined, attacks: 2 });
  }, 60_000);

  const nextTurn = async (t: Awaited<ReturnType<typeof crusader>>) => { for (let i = 0; i < 3; i++) await t.advance(); };
  const reload = (t: Awaited<ReturnType<typeof crusader>>) => { encounterEngineManager.discardEngine(t.encounterId); };

  test.each([true, false])("a Bonus Action on the next turn does not block an earlier Haste order from coming back (tracked from the start: %s)", async tracked => {
    const t = await crusader("mastery", 7, 1, tracked);
    const paid = { turn: { "bonus action": "Lay on Hands" }, hands: 1 };
    expect(await t.act(haste(t))).toEqual(ok);
    const order = (await t.history())[0].operationId;
    await nextTurn(t);
    await (tracked ? Promise.resolve() : t.paladin({ kind: "turn", step: "start" }));
    await t.hands();
    const all = await t.costs();
    for (let i = 0; i < 2; i++) {
      await t.group(order, "rewind");
      reload(t);
      expect(await t.costs()).toMatchObject({ ...paid, pet: undefined });
      expect(await used(t)).toBeUndefined();
      await t.group(order, "redo");
      reload(t);
      expect(await t.costs()).toEqual(all);
      expect(await used(t)).toBe(true);
    }
    // The payment kept is still the one of this turn.
    await t.refused(() => t.act({ type: "order", order: "strike", cost: "bonus", stamp: t.stamp }));
    // Paid again after the Rewind, it is one of the order's own turn.
    await t.group(order, "rewind");
    await t.paladin({ kind: "turn", step: "stop" });
    await t.paladin({ kind: "turn", step: "start" });
    await t.hands();
    await expect(t.group(order, "redo")).rejects.toThrow("resource");
    expect(await t.costs()).toMatchObject({ ...paid, pet: undefined, hands: 2 });
    expect(await used(t)).toBeUndefined();
  }, 60_000);

  test("two attacks on the next turn do not block an earlier trade, but one more on its own turn does", async () => {
    const t = await crusader("survival", 5, 1);
    await t.attack();
    expect(await t.act(t.trade)).toEqual(ok);
    const trade = (await t.history())[0].operationId;
    await nextTurn(t);
    await t.attack();
    const one = await t.costs();
    await t.group(trade, "rewind");
    await t.group(trade, "redo");
    expect(await t.costs()).toEqual(one);
    await t.attack();
    const two = await t.costs();
    expect(two).toMatchObject({ pet: undefined, attacks: 2 });
    await t.group(trade, "rewind");
    reload(t);
    await t.group(trade, "redo");
    expect(await t.costs()).toEqual(two);
    await t.group(trade, "rewind");
    await t.paladin({ kind: "turn", step: "stop" });
    await t.paladin({ kind: "turn", step: "start" });
    await t.attack();
    await expect(t.group(trade, "redo")).rejects.toThrow("resource");
  }, 60_000);

  test.each([
    ["the attack kept from the later turn is only counted", ["track"], "restored"],
    ["the kept attack is counted, then Lay on Hands is paid", ["track", "hands"], "restored"],
    ["an untracked attack replaces the kept one, then tracking starts", ["attack", "track"], "resource"],
    ["tracking restarts before a tracked attack", ["track", "stop", "track", "attack"], "resource"],
    ["tracking stops, an untracked attack is made and tracking starts", ["track", "stop", "attack", "track"], "resource"],
    ["an attack is made and tracking stays off", ["attack"], "restored"],
  ] as const)("a sole attack traded without tracking, after Rewind over a later attack: %s", async (_, steps, outcome) => {
    const t = await crusader("survival", 3, 1, false);
    expect(await t.act(t.trade)).toEqual(ok);
    const trade = (await t.history())[0].operationId;
    await nextTurn(t);
    await t.attack();
    await t.group(trade, "rewind");
    const act = {
      attack: () => t.attack(), hands: () => t.hands(),
      track: () => t.paladin({ kind: "turn", step: "start" }), stop: () => t.paladin({ kind: "turn", step: "stop" }),
    };
    for (const step of steps) {
      reload(t);
      await act[step]();
    }
    const before = await t.costs();
    expect(before.attacks).toBe(1);
    expect(JSON.stringify((await t.app.read()).play.paladin)).not.toMatch(/revision/i);
    expect(await t.group(trade, "redo").then(() => "restored", (error: Error) => error.message)).toContain(outcome);
    expect(await t.costs()).toEqual(before);
  }, 60_000);

  test("orders on two turns come back over a later turn's payment", async () => {
    const t = await crusader("mastery", 7, 1);
    expect(await t.act(haste(t))).toEqual(ok);
    const order = (await t.history())[0].operationId;
    await nextTurn(t);
    await t.hands();
    expect(await t.act(t.trade)).toEqual(ok);
    await nextTurn(t);
    await t.hands();
    await t.attack();
    const all = await t.costs();
    await t.group(order, "rewind");
    await t.group(order, "redo");
    expect(await t.costs()).toEqual(all);
    await t.group(order, "rewind");
    const text = JSON.stringify([await t.history(), await t.stored()]);
    expect(text).not.toMatch(/turnRevision|Lay on Hands|companion"/);
  }, 60_000);

  test("a trade taken back before the turn ended is not replayed after it", async () => {
    const t = await crusader("survival", 5, 1);
    await t.attack();
    expect(await t.act(t.trade)).toEqual(ok);
    const trade = (await t.history())[0].operationId;
    await t.correct();
    await t.attack();
    await t.advance();
    const answer = (await t.history(true)).find(row => row.operationId === trade)!.correction;
    expect(answer).toMatchObject({ ok: false, reason: "dependency" });
  }, 60_000);

  test("tracking that starts after an attack knows its action, and an untracked attack does not free a spent one", async () => {
    const t = await crusader("survival", 5, 1, false);
    const track = () => t.paladin({ kind: "turn", step: "start" });
    await t.attack();
    await track();
    expect(await t.costs()).toMatchObject({ turn: { action: "Attack" }, attacks: 1 });
    await t.hp(99);
    await t.refused(() => t.act(t.revive));
    await t.attack();
    await t.attack(409);
    for (let i = 0; i < 3; i++) await t.advance();
    await t.paladin({ kind: "turn", step: "stop" });
    expect(await t.act(t.revive)).toEqual(ok);
    await t.attack();
    await track();
    await t.attack(409);
    // Taking the revival back frees that action. Redo then finds it spent on the Attack.
    await t.correct();
    await t.attack();
    expect(await t.redo()).toMatchObject({ ok: false, reason: "resource" });
    expect((await t.app.read()).play.spent[slot] ?? 0).toBe(0);
  }, 60_000);

  test("without tracking the Paladin's actions stay with the table", async () => {
    const t = await crusader("mastery", 6, 1, false);
    expect(await t.act(haste(t))).toEqual(ok);
    await t.hands();
    // Tracking that starts now still knows what the companion cost.
    await t.paladin({ kind: "turn", step: "start" });
    await t.hands(409);
    await t.paladin({ kind: "turn", step: "stop" });
    await t.hands();
    expect((await t.costs()).hands).toBe(2);
  }, 60_000);

  test("moving a mark needs the Bonus Action that Lay on Hands took", async () => {
    const t = await crusader("mastery", 6, 1);
    expect(await t.cast(await t.free())).toEqual(ok);
    await t.hands(409);
    await t.board.send({ type: "damage", values: { targetId: t.goblin, amount: 15 } });
    for (let i = 0; i < 3; i++) await t.advance();
    await t.hands();
    const [{ id: applicationId }] = await t.marks();
    await t.refused(() => t.send([{ type: "moveMark", values: { targetId: 0, applicationId, quarryId: t.ogre } }]));
  }, 60_000);
});

describe.skipIf(!existsSync(pinnedData))("a Hunter's spells beside the pet's", () => {
  test("at 15 the pet's Haste does not replace the Hunter's own spell to share", async () => {
    const t = await beastCaster("mastery");
    expect(await t.send([await t.reviewedHeal("cure")])).toEqual(ok);
    const { spell } = await t.offer();
    expect(spell.name).toBe("Cure Wounds");
    expect(await t.act(haste(t))).toEqual(ok);
    expect((await t.beast())?.turn).toEqual({ action: "spell", spell, order: "spell", cost: "bonus", bonus: true });
    expect(await t.act({ type: "share", stamp: t.stamp, castAt: spell.at, selfWithin30: true })).toEqual(ok);
    await t.refused(() => t.act({ type: "attack", stamp: t.stamp }));
    expect((await t.app.read()).play.spent[slot]).toBe(1);
    // Every purchase goes back by itself.
    const [, order] = await t.history();
    await t.reverse(order.operationId);
    expect(await used(t)).toBeUndefined();
    expect((await t.beast())?.turn).toEqual({ action: "spell", spell: { ...spell, shared: true } });
  }, 60_000);

  test.each(ROUTES)("%s keeps its costs when Chill Touch blocks a heal, and Shocking Grasp stops only the Hunter's reaction", async route => {
    const t = await beastCaster(route);
    const heal = await t.reviewedHeal("word");
    const state = withRider(withRider(await t.stored(), "chillTouch", t.goblin, 0), "shockingGrasp", t.ogre, 0);
    encounterEngineManager.discardEngine(t.encounterId);
    await snapshots.saveSnapshot(t.encounterId, state);
    await t.refused(() => t.send([heal]));
    expect(await t.act(t.order)).toEqual(ok);
    expect(await t.act({ type: "reaction", stamp: t.stamp })).toEqual(ok);
    const { effects, entityStates, spends } = await t.stored();
    expect(spellRiders(effects, 0, "chillTouch")).toHaveLength(1);
    expect(spellRiders(effects, 0, "shockingGrasp")).toHaveLength(1);
    expect(reactionSpent({ entityStates, spends }, 0)).toBe(false);
    expect((await t.app.read()).play.spent[slot] ?? 0).toBe(0);
  }, 60_000);
});
