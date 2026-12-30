import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { olderTable, type OlderTable } from "../../support/olderTable.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const PARENTS = ["Ranger", "Hunter"] as const;
const order = { type: "order", order: "help", cost: "bonus" } as const;
const trade = { type: "order", order: "strike", cost: "attack" } as const;
const personal = { type: "attack" } as const;
const revive = { type: "revive", poolId: "slot:1", withinHour: true } as const;
const refusedRedo = { ok: false, reason: "resource" };
const beast = async (t: OlderTable) => (await t.app.read()).play.primalBeast;
const death = (failures: number) => ({ type: "setDeathSaves", values: { targetId: 0, failures, successes: 0 } }) as const;

describe.skipIf(!existsSync(pinnedData))("TCE's Primal Companion on the live board", () => {
  test.each(PARENTS)("an imported %s orders it for a Bonus Action or one attack, each beside Lay on Hands as its cost allows", async parent => {
    const t = await olderTable("tce", { parent, level: 5, paladin: 1 });
    expect(await beast(t)).toMatchObject({ printing: "tce", form: "land" });
    await t.does(order);
    await t.hands(409);
    await t.reverse(await t.last());
    await t.hands();
    const paid = await t.costs();
    t.reload();
    await t.denied(order, { ...order, cost: "action" }, { ...order, maneuver: "dash" });
    expect(await t.redo()).toMatchObject(refusedRedo);
    await t.does(trade);
    expect(await t.costs()).toEqual({ ...paid, pet: { order: "strike", cost: "attack", attacks: 1 } });
    await t.reverse(await t.last());
    expect(await t.costs()).toEqual(paid);
  }, 60_000);

  test.each(["Ranger", "Hunter"] as const)("an imported %s trades one attack and makes the other, also after the turn ends and comes back", async parent => {
    const t = await olderTable("tce", { parent, level: 5, paladin: 1 });
    const steps = [() => t.attack(), () => t.does(trade)];
    for (const step of parent === "Ranger" ? steps : steps.reverse()) await step();
    const all = await t.costs();
    expect(all).toMatchObject({ pet: { attacks: 1 }, attacks: 1 });
    await t.attack(409);
    await t.advance();
    const over = await t.costs();
    await t.correct(true);
    t.reload();
    expect(await t.costs()).toEqual(all);
    await t.denied(personal);
    await t.correct(true);
    expect(await t.costs()).toEqual(over);
  }, 60_000);

  test("a trade comes back beside attacks of the next turn, and not beside a new one with the same count", async () => {
    const t = await olderTable("tce", { parent: "Hunter", level: 3, paladin: 1, track: false });
    await t.does(trade);
    const anchor = await t.last();
    await t.round();
    await t.paladin({ kind: "turn", step: "start" });
    await t.attack();
    const kept = await t.costs();
    await t.group(anchor, "rewind");
    t.reload();
    await t.group(anchor, "redo");
    expect(await t.costs()).toEqual(kept);
    await t.group(anchor, "rewind");
    await t.paladin({ kind: "turn", step: "stop" });
    await t.attack();
    await t.paladin({ kind: "turn", step: "start" });
    const replaced = await t.costs();
    expect(replaced.attacks).toBe(kept.attacks);
    await expect(t.group(anchor, "redo")).rejects.toThrow("resource");
    expect(await t.costs()).toEqual(replaced);
  }, 60_000);

  test("reviving costs an action and a slot, and once undone it cannot come back beside another action", async () => {
    const t = await olderTable("tce", { parent: "Hunter", paladin: 1 });
    await t.wound(100);
    await t.sheet({ kind: "primalBeast", action: { ...revive, stamp: t.stamp } }, 409);
    await t.does(revive);
    expect((await t.costs()).spent).toEqual({ "slot:1": 1 });
    await t.attack(409);
    await t.hands();
    await t.reverse((await t.history())[0].operationId);
    expect((await t.costs()).spent).toEqual({ hands: 1 });
    await t.attack();
    t.reload();
    expect(await t.redo()).toMatchObject(refusedRedo);
    await t.denied(revive);
    expect((await t.costs()).spent).toEqual({ hands: 1 });
    expect(await beast(t)).toMatchObject({ hp: 0 });
    expect(await beast(t)).not.toHaveProperty("returning");
  }, 60_000);

  test("an attack before tracking still counts against the revival and leaves the one trade that remains", async () => {
    const t = await olderTable("tce", { level: 5, paladin: 1, track: false });
    await t.attack();
    await t.paladin({ kind: "turn", step: "start" });
    await t.does(trade);
    await t.attack(409);
    await t.reverse(await t.last());
    await t.wound(100);
    await t.denied(revive);
    expect((await t.costs()).spent).toEqual({});
  }, 60_000);

  test("it returns ten rounds after the touch, and the paid revival cannot be taken back alone", async () => {
    const t = await olderTable("tce");
    await t.wound(100);
    await t.does(revive);
    const paid = await t.last();
    await t.denied({ type: "return", minutePassed: true });
    // The board opens again ten rounds on.
    const state = await t.stored();
    const { default: snapshots } = await import("src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js");
    await snapshots.saveSnapshot(t.encounterId, { ...state, currentRound: 11 });
    t.reload();
    await t.does({ type: "return", minutePassed: true });
    expect(await beast(t)).toMatchObject({ hp: 40, stamp: t.stamp });
    expect((await t.history()).find(row => row.operationId === paid)!.correction).toMatchObject({ ok: false });
    await t.reverse(await t.last());
    expect(await beast(t)).toMatchObject({ hp: 0, returning: true });
    await t.reverse(paid);
    expect((await t.costs()).spent).toEqual({});
  }, 60_000);

  test("at level 15 only the latest cast can be shared, and an unused offer ends with the turn", async () => {
    const t = await olderTable("tce", { level: 15 });
    await t.spell("word");
    const first = (await t.costs()).pet.spell!;
    await t.does({ type: "reaction" });
    await t.spell("cure");
    const second = (await t.costs()).pet.spell!;
    expect(second.at).toBeGreaterThan(first.at);
    await t.denied({ type: "share", castAt: first.at, selfWithin30: true });
    await t.does({ type: "share", castAt: second.at, selfWithin30: true });
    await t.reverse(await t.last());
    await t.advance();
    await t.correct(true);
    expect((await t.costs()).pet.spell).toEqual(second);
    await t.correct(true);
    t.reload();
    expect((await t.costs()).pet.spell).toBeUndefined();
    await t.denied({ type: "share", castAt: second.at, selfWithin30: true });
    expect((await t.costs()).spent).toEqual({ "slot:1": 2 });
  }, 60_000);

  test("its Ranger's death takes it with the turn that was paid, and a correction brings both back", async () => {
    const t = await olderTable("tce", { parent: "Hunter" });
    await t.does(order);
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 0 } });
    expect(await beast(t)).toBeDefined();
    await t.board(death(3));
    expect(await beast(t)).toBeUndefined();
    await t.correct(true);
    expect(await beast(t)).toMatchObject({ stamp: t.stamp, turn: { order: "help" } });
    await t.does({ type: "reaction" });
  }, 60_000);
});
