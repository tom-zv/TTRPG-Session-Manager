import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { olderTable, type OlderTable } from "../../support/olderTable.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const PARENTS = ["Ranger", "Hunter"] as const;
const help = { type: "order", order: "help", cost: "bonus" } as const;
const helpAction = { ...help, cost: "action" } as const;
const strike = { type: "order", order: "strike", cost: "action" } as const;
const personal = { type: "attack" } as const;
const refusedRedo = { ok: false, reason: "resource" };
const dead = async ({ board }: OlderTable) => {
  await board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
  await board({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
};

describe.skipIf(!existsSync(pinnedData))("a 2014 Ranger's Companion on the live board", () => {
  test.each(PARENTS)("an imported %s pays for Help beside Lay on Hands once, in both orders and through corrections", async parent => {
    const t = await olderTable("phb", { parent, paladin: 1 });
    expect((await t.app.read()).ranger?.beasts).toEqual([expect.objectContaining({ printing: "phb", training: true })]);
    // Only the board takes an order, and only for the body that is there.
    await t.sheet({ kind: "primalBeast", action: { ...help, stamp: t.stamp } }, 409);
    await t.denied({ ...help, stamp: t.stamp + 1 });
    await t.does(help);
    await t.hands(409);
    await t.reverse(await t.last());
    await t.hands();
    const paid = await t.costs();
    expect(paid).toMatchObject({ pet: {}, bonus: "Lay on Hands" });
    t.reload();
    await t.denied(help);
    expect(await t.redo()).toMatchObject(refusedRedo);
    // The action is another cost, and taking it back leaves the healing and what it cost.
    await t.does(helpAction);
    expect(await t.costs()).toEqual({ ...paid, pet: { order: "help", cost: "action", action: "order" } });
    await t.reverse(await t.last());
    expect(await t.costs()).toEqual(paid);
  }, 60_000);

  test.each(PARENTS)("with Extra Attack an imported %s commands an attack and makes one, also after the turn ends and comes back", async parent => {
    const t = await olderTable("phb", { parent, level: 5, paladin: 1 });
    await t.denied({ ...strike, cost: "attack" }, help);
    await t.attack();
    await t.does(strike);
    const all = await t.costs();
    expect(all).toMatchObject({ pet: { order: "strike", action: "command" }, attacks: 1 });
    await t.attack(409);
    await t.denied(personal);
    await t.advance();
    const over = await t.costs();
    await t.correct(true);
    t.reload();
    expect(await t.costs()).toEqual(all);
    await t.denied(personal);
    await t.correct(true);
    expect(await t.costs()).toEqual(over);
    // The next turn pays anew, the command first this time.
    for (let i = 0; i < 2; i++) await t.advance();
    await t.does(strike);
    await t.attack();
    await t.attack(409);
  }, 60_000);

  test("an order comes back once beside a payment of the next turn, and not beside one of its own turn", async () => {
    const t = await olderTable("phb", { parent: "Hunter", paladin: 1 });
    await t.does(help);
    const order = await t.last();
    await t.round();
    await t.hands();
    const all = await t.costs();
    await t.group(order, "rewind");
    t.reload();
    expect(await t.costs()).toEqual(all);
    await t.group(order, "redo");
    expect(await t.costs()).toEqual(all);
    await t.group(order, "rewind");
    // Tracking starts again, so this Bonus Action belongs to the order's own turn.
    await t.paladin({ kind: "turn", step: "stop" });
    await t.paladin({ kind: "turn", step: "start" });
    await t.group(order, "redo");
    await t.group(order, "rewind");
    await t.hands();
    await expect(t.group(order, "redo")).rejects.toThrow("resource");
  }, 60_000);

  test("a new attack in place of a kept one stops Redo of a command, and an untracked one stops another action", async () => {
    const t = await olderTable("phb", { level: 5, paladin: 1, track: false });
    await t.does(strike);
    const order = await t.last();
    await t.round();
    await t.paladin({ kind: "turn", step: "start" });
    await t.attack();
    await t.attack();
    await t.group(order, "rewind");
    await t.group(order, "redo");
    await t.group(order, "rewind");
    await t.paladin({ kind: "turn", step: "stop" });
    await t.attack();
    await t.attack();
    await t.paladin({ kind: "turn", step: "start" });
    const spent = await t.costs();
    expect(spent.attacks).toBe(2);
    await expect(t.group(order, "redo")).rejects.toThrow("resource");
    await t.denied(helpAction, strike);
    expect(await t.costs()).toEqual(spent);
  }, 60_000);

  test("rewinding the end of a turn never returns an order whose action a later spell holds", async () => {
    const t = await olderTable("phb", { paladin: 1 });
    await t.does(helpAction);
    await t.advance();
    const passed = await t.last();
    await t.advance();
    await t.advance();
    await t.spell("cure");
    const { pet } = await t.costs();
    expect(pet.action).toBe("spell");
    await t.group(passed, "rewind");
    expect((await t.costs()).pet).toEqual(pet);
  }, 60_000);

  test("a spell counts once in both records, before and after an order", async () => {
    const t = await olderTable("phb", { paladin: 1 });
    await t.spell("word");
    expect(await t.costs()).toMatchObject({ pet: { bonus: true }, bonus: "Healing Word", spent: { "slot:1": 1 } });
    await t.denied(help);
    await t.does(helpAction);
    await t.spell("cure", 2, 409);
    await t.round();
    await t.does(helpAction);
    await t.spell("cure", 2, 409);
    await t.does({ type: "reaction" });
    expect((await t.costs()).spent).toEqual({ "slot:1": 1 });
  }, 60_000);

  test("at level 15 its Ranger shares the exact cast, and taking the command back keeps the offer", async () => {
    const t = await olderTable("phb", { parent: "Hunter", level: 15 });
    const offer = async () => (await t.costs()).pet.spell!;
    await t.does(help);
    const order = await t.last();
    await t.spell("cure");
    const { at } = await offer();
    await t.denied({ type: "share", castAt: at + 1, selfWithin30: true });
    await t.does({ type: "share", castAt: at, selfWithin30: true });
    const shared = await t.last();
    // The command is another payment.
    await t.reverse(order);
    expect((await t.costs()).pet).toMatchObject({ action: "spell", spell: { at, shared: true } });
    await t.reverse(shared);
    expect((await offer()).shared).toBeUndefined();
    await t.advance();
    expect(await offer()).toBeUndefined();
    await t.denied({ type: "share", castAt: at, selfWithin30: true });
    expect((await t.costs()).spent).toEqual({ "slot:1": 1 });
  }, 60_000);

  test("it falls, heals and outlives its Ranger, and bonding waits for the end of the encounter", async () => {
    const t = await olderTable("phb", { level: 11, beast: "Giant Badger" });
    await t.does({ type: "order", order: "multiattack", cost: "action" });
    await t.wound(5);
    const { hp } = (await t.body())!;
    // An independent wound stays when the command goes.
    await t.reverse(await t.last());
    expect(await t.body()).toMatchObject({ hp });
    await t.wound(hp);
    await t.denied(strike, { type: "reaction" });
    await t.sheet({ kind: "primalBeast", action: { type: "bond", beastId: 1, stamp: t.stamp, hoursSpent: true } }, 409);
    await t.wound(3, "heal");
    await t.does(strike);
    await dead(t);
    expect(await t.body()).toMatchObject({ hp: 3, stamp: t.stamp });
    await t.denied({ type: "reaction" });
  }, 60_000);

  test("it acts alone while its Ranger is down or away", async () => {
    const t = await olderTable("phb", { level: 7 });
    const alone = { ...strike, cost: "free" } as const;
    await t.denied(alone);
    await t.does({ ...alone, absent: true });
    await t.reverse(await t.last());
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    await t.denied(strike, help);
    await t.does(alone);
    expect((await t.costs()).pet).toEqual({ order: "strike", cost: "free" });
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 9 } });
    await t.does({ type: "reaction" });
  }, 60_000);
});
