import { reactionSeen, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { olderTable, type OlderTable } from "../../support/olderTable.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const PARENTS = ["Ranger", "Hunter"] as const;
const order = { type: "order", order: "strike", cost: "bonus" } as const;
const breath = { type: "breath", damage: "cold", stamp: undefined } as const;
const exhale = { type: "breath", damage: "acid" } as const;
const reaction = { type: "reaction" } as const;
const acts = (name: string) => ({ type: "act", order: name }) as const;
const refusedRedo = { ok: false, reason: "resource" };
const free = { "Drake Companion": 1 };
/** What was paid, by the name of its counter. */
const spent = async (t: OlderTable) => Object.fromEntries((await t.app.read()).calculated.pools.filter(row => row.spent).map(row => [row.label, row.spent]));
const resistance = async (t: OlderTable, override = false) => {
  const { build, revisions, ranger } = await t.app.read();
  const poolId = ranger!.drake!.resistance!;
  const key = build.features.find(row => row.poolIds?.includes(poolId))!.id;
  const reaction = reactionSeen(await t.stored(), 0);
  return t.send([{ type: "useReaction", values: { targetId: 0, key, payment: { kind: "pool", poolId }, override,
    expected: { build: revisions.build, play: revisions.play, reaction } } }]);
};
const ownReaction = async (t: OlderTable) => reactionSpent(await t.stored(), 0);

describe.skipIf(!existsSync(pinnedData))("a Drakewarden's turn on the live board", () => {
  test.each(PARENTS)("an imported %s pays for the drake's order and for Breath apart, each only against its own rival", async parent => {
    const t = await olderTable("drake", { parent, level: 11, paladin: 1 });
    await t.sheet({ kind: "primalBeast", action: breath }, 409);
    await t.does(order);
    await t.hands(409);
    await t.does(breath);
    await t.attack(409);
    expect(await t.costs()).toMatchObject({ pet: { order: "strike", bonus: true, action: "breath" } });
    // Breath and its free use return. The order and what was paid for it stay.
    await t.reverse(await t.last());
    expect((await t.costs()).pet).toEqual({ order: "strike", cost: "bonus", bonus: true });
    expect(await spent(t)).toEqual(free);
    await t.attack();
    t.reload();
    await t.denied(breath, exhale);
    expect(await t.redo()).toMatchObject(refusedRedo);
    expect(await spent(t)).toEqual(free);
  }, 60_000);

  test.each(PARENTS)("an imported %s cannot take an order back once Lay on Hands was paid in its place", async parent => {
    const t = await olderTable("drake", { parent, level: 11, paladin: 1 });
    await t.does(order);
    await t.reverse(await t.last());
    await t.hands();
    expect(await t.redo()).toMatchObject(refusedRedo);
    await t.denied(order);
    // The second Breath needs a slot of level 3.
    await t.does(exhale);
    await t.round();
    await t.denied(breath, { ...breath, poolId: "slot:2" });
    await t.does({ ...exhale, poolId: "slot:3" });
    expect(await spent(t)).toMatchObject({ "Drake's Breath": 1, "Level 3 spell slots": 1 });
    await t.reverse(await t.last());
    expect(await spent(t)).not.toHaveProperty("Level 3 spell slots");
  }, 60_000);

  test("the drake acts right after its Ranger, and the ends of turns come back without a second order or Reaction", async () => {
    const t = await olderTable("drake", { parent: "Hunter", level: 7, paladin: 1 });
    await t.denied(acts("dodge"));
    await t.does(order);
    const ordered = await t.last();
    await t.does(reaction);
    await t.attack();
    await t.denied(reaction);
    const own = await t.costs();
    await t.advance();
    const passed = await t.last();
    const due = await t.costs();
    expect(due.pet).toEqual({ bonus: true, due: { order: "strike" } });
    await t.denied(acts("dash"));
    await t.does(acts("strike"));
    // What the drake did needs its order.
    expect((await t.history()).find(row => row.operationId === ordered)!.correction).toMatchObject({ ok: false });
    await t.does(reaction);
    await t.reverse(await t.last());
    await t.reverse((await t.history())[1].operationId);
    expect(await t.costs()).toEqual(due);
    await t.reverse(passed, true);
    t.reload();
    expect(await t.costs()).toEqual(own);
    await t.denied(order, reaction);
    await t.reverse(passed, true);
    expect(await t.costs()).toEqual(due);
    await t.advance();
    expect((await t.costs()).pet).toEqual({ bonus: true });
    await t.denied(acts("strike"));
    await t.advance();
    expect((await t.costs()).pet).toEqual({});
    await t.does(order);
  }, 60_000);

  test("it Dodges without an order, and chooses for itself only while its Ranger is down", async () => {
    const t = await olderTable("drake", { level: 7 });
    await t.advance();
    await t.denied(acts("strike"));
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.does(acts("strike"));
    expect((await t.costs()).pet).toEqual({ due: { acted: "strike" } });
    await t.denied(acts("strike"));
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
    await t.does(reaction);
  }, 60_000);

  test("an order comes back once beside a payment of the next turn, through the drake's own", async () => {
    const t = await olderTable("drake", { parent: "Hunter", level: 11, paladin: 1 });
    await t.does(order);
    const anchor = await t.last();
    await t.round();
    await t.hands();
    const all = await t.costs();
    await t.group(anchor, "rewind");
    t.reload();
    expect(await t.costs()).toEqual({ ...all, pet: {} });
    await t.group(anchor, "redo");
    expect(await t.costs()).toEqual(all);
    await t.group(anchor, "rewind");
    await t.paladin({ kind: "turn", step: "stop" });
    await t.paladin({ kind: "turn", step: "start" });
    await t.hands();
    await expect(t.group(anchor, "redo")).rejects.toThrow("resource");
  }, 60_000);

  test("Breath does not come back once a new attack replaced one that was kept, and tracking late still finds it", async () => {
    const t = await olderTable("drake", { level: 11, paladin: 1, track: false });
    await t.does(breath);
    const anchor = await t.last();
    await t.round();
    await t.paladin({ kind: "turn", step: "start" });
    await t.attack();
    await t.group(anchor, "rewind");
    await t.group(anchor, "redo");
    await t.group(anchor, "rewind");
    await t.paladin({ kind: "turn", step: "stop" });
    await t.attack();
    await t.paladin({ kind: "turn", step: "start" });
    await expect(t.group(anchor, "redo")).rejects.toThrow("resource");
    expect(await spent(t)).toEqual(free);
    await t.denied(breath);
    await t.does(order);
  }, 60_000);

  test("a spell and Breath share one action, and neither costs the drake anything", async () => {
    const t = await olderTable("drake", { level: 11, paladin: 1 });
    await t.spell("cure");
    expect(await t.costs()).toMatchObject({ pet: { action: "spell" }, action: "Cure Wounds" });
    expect((await t.costs()).pet).not.toHaveProperty("spell");
    await t.denied(breath, exhale);
    await t.does(order);
    await t.spell("word", 2, 409);
    await t.round();
    await t.does(exhale);
    await t.spell("cure", 2, 409);
    await t.does(order, reaction);
    expect(await spent(t)).toEqual({ ...free, "Drake's Breath": 1, "Level 1 spell slots": 1 });
  }, 60_000);

  test("Reflexive Resistance takes its Ranger's Reaction and one use, apart from the drake's, and returns alone", async () => {
    const t = await olderTable("drake", { parent: "Hunter", level: 15 });
    await t.does(reaction);
    expect(await ownReaction(t)).toBe(false);
    // Correcting the counter alone never takes a Reaction.
    const { resistance: poolId } = (await t.app.read()).ranger!.drake!;
    await t.sheet({ kind: "spendPool", poolId, amount: 1 });
    expect(await ownReaction(t)).toBe(false);
    expect(await resistance(t)).toEqual({ success: true });
    const used = await t.last();
    expect(await ownReaction(t)).toBe(true);
    expect(await spent(t)).toMatchObject({ "Reflexive Resistance": 2 });
    await t.refused(() => resistance(t));
    await t.does(order);
    await t.reverse(used);
    expect(await ownReaction(t)).toBe(false);
    expect(await spent(t)).toMatchObject({ "Reflexive Resistance": 1 });
    expect((await t.costs()).pet).toMatchObject({ order: "strike", reaction: true });
    // The drake's Reaction waits for its own turn, and its Ranger's for theirs.
    expect(await resistance(t)).toEqual({ success: true });
    await t.advance();
    expect((await t.costs()).pet).not.toHaveProperty("reaction");
    expect(await ownReaction(t)).toBe(true);
    for (let i = 0; i < 2; i++) await t.advance();
    expect(await ownReaction(t)).toBe(false);
    await t.wound(200);
    await t.refused(() => resistance(t));
  }, 60_000);

  test("at 0 HP it is gone: its order can still be taken back and not given again, and its Ranger keeps Breath", async () => {
    const t = await olderTable("drake", { level: 11 });
    await t.does(order);
    const command = await t.last();
    await t.does(exhale);
    const cone = await t.last();
    await t.wound(200);
    expect(await t.body()).toBeUndefined();
    await t.denied(order, reaction);
    await t.sheet({ kind: "primalBeast", action: { type: "summonDrake", essence: "fire", poolId: "slot:1" } }, 409);
    await t.reverse(command);
    expect((await t.costs()).pet).toEqual({ action: "drakeBreath" });
    await t.reverse(cone);
    expect(await spent(t)).toEqual(free);
    for (const row of (await t.history()).filter(entry => entry.reversal === null && [command, cone].includes(entry.operationId))) {
      expect(row.correction).toMatchObject({ ok: false });
    }
    await t.denied(exhale);
    await t.does(breath);
    const alone = await t.last();
    await t.reverse(alone);
    await t.reverse(alone);
    expect(await spent(t)).toEqual({ ...free, "Drake's Breath": 1 });
  }, 60_000);

  test("its Ranger's death takes it, and a correction after the turn passed brings back no spent order or Reaction", async () => {
    const t = await olderTable("drake", { parent: "Hunter", level: 7 });
    await t.wound(4);
    const { hp } = (await t.body())!;
    await t.does(order, reaction);
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.advance();
    await t.board({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
    expect(await t.body()).toBeUndefined();
    expect(JSON.stringify((await t.app.read()).play)).not.toContain("drakeOnReset");
    await t.correct(true);
    expect(await t.body()).toMatchObject({ hp, stamp: t.stamp });
    expect((await t.costs()).pet).toEqual({ bonus: true, due: { order: "strike" } });
  }, 60_000);

  test.each([["endCombat", false], ["resetEncounter", true]] as const)("after its Ranger died, %s brings the drake back: %s", async (ending, back) => {
    const t = await olderTable("drake", { level: 7 });
    await t.does(order);
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.board({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
    await t.finish(ending);
    expect((await t.body())?.stamp).toBe(back ? t.stamp : undefined);
    expect((await t.costs()).pet).toEqual({});
    expect(await spent(t)).toEqual(free);
  }, 60_000);
});
