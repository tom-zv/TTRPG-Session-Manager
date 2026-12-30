import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { corePool } from "src/db.js";
import { beastTable, ok } from "../../support/beastTable.js";
import { olderTable, type OlderTable } from "../../support/olderTable.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const PARENTS = ["Ranger", "Hunter"] as const;
const order = { type: "order", order: "strike", cost: "bonus" } as const;
const command = { ...order, cost: "action" } as const;
const helpAction = { ...command, order: "help" } as const;
const reaction = { type: "reaction" } as const;
const breath = { type: "breath", damage: "cold", stamp: undefined } as const;
const paidBreath = { ...breath, poolId: "slot:3" } as const;
const acts = (name: string) => ({ type: "act", order: name }) as const;
const pet = async (t: OlderTable) => (await t.costs()).pet;
const correction = async (t: OlderTable, anchor: string) => (await t.history(true)).find(row => row.operationId === anchor)!.correction;
const fall = (t: Pick<OlderTable, "board">, hp = 0) => t.board({ type: "setCurrentHp", values: { targetId: 0, hp } });
/** Its Ranger dies. The operation that killed is the one to take back. */
const die = async (t: Pick<OlderTable, "board" | "last">) => {
  await fall(t);
  await t.board({ type: "setDeathSaves", values: { targetId: 0, failures: 3, successes: 0 } });
  return t.last();
};

describe.skipIf(!existsSync(pinnedData))("what a correction of an older companion's turn leaves", () => {
  test.each(PARENTS)("a %s without a drake gets the action for Breath back on every turn, and never the use", async parent => {
    const t = await olderTable("drake", { parent, level: 11 });
    await t.wound(200);
    expect(await t.body()).toBeUndefined();
    await t.does(breath);
    for (let turn = 0; turn < 2; turn++) {
      await t.denied(paidBreath);
      expect(await pet(t)).toEqual({ action: "breath" });
      const { spent } = await t.costs();
      await t.round();
      const passed = await t.last();
      t.reload();
      expect(await pet(t)).toEqual({});
      // The start of the turn comes back and goes again with exactly the payment it cleared.
      await t.reverse(passed, true);
      expect(await pet(t)).toEqual({ action: "breath" });
      await t.denied(paidBreath);
      await t.reverse(passed, true);
      expect(await t.costs()).toMatchObject({ pet: {}, spent });
      await t.denied(breath);
      await t.does(paidBreath);
      expect((await t.costs()).spent["slot:3"]).toBe((spent["slot:3"] ?? 0) + 1);
    }
  }, 60_000);

  test.each(PARENTS)("a %s's own attack beside a command keeps the action once the command is taken back", async parent => {
    const t = await olderTable("phb", { parent, level: 5, paladin: 1 });
    await t.does(command);
    const anchor = await t.last();
    await t.attack();
    const both = await t.costs();
    await t.reverse(anchor);
    t.reload();
    const alone = await t.costs();
    expect(alone).toMatchObject({ pet: {}, attacks: 1 });
    await t.spell("cure", 1, 409);
    await t.denied(helpAction);
    expect(await t.costs()).toEqual(alone);
    // Redo finds the same one attack beside the command.
    await t.reverse(anchor);
    expect(await t.costs()).toEqual(both);
    await t.attack(409);
    await t.spell("cure", 1, 409);
    // Without the command it is an ordinary Attack action with one attack left, which then stops Redo.
    await t.reverse(anchor);
    await t.attack();
    await t.attack(409);
    expect(await correction(t, anchor)).toMatchObject({ ok: false, reason: "resource" });
    await t.round();
    await t.spell("cure");
  }, 60_000);

  test("a Rewind of the command also keeps that attack's action, and an order that was no attack returns it", async () => {
    const t = await olderTable("phb", { parent: "Hunter", level: 5, paladin: 1 });
    await t.does(helpAction);
    await t.attack(409);
    await t.reverse(await t.last());
    await t.does(command);
    const anchor = await t.last();
    await t.attack();
    const both = await t.costs();
    await t.advance();
    const over = await t.costs();
    await t.group(anchor, "rewind");
    await t.spell("cure", 1, 409);
    await t.group(anchor, "redo");
    expect(await t.costs()).toEqual(over);
    await t.correct(true);
    expect(await t.costs()).toMatchObject({ pet: both.pet });
    // An order that was no attack gives the whole action back.
    await t.round();
    await t.does(helpAction);
    await t.reverse(await t.last());
    await t.spell("cure");
  }, 60_000);

  test.each(PARENTS)("the clock of a %s's TCE beast runs on while its Ranger is dead", async parent => {
    const t = await olderTable("tce", { parent, level: 15 });
    await t.does(order, reaction);
    await t.spell("cure");
    const own = await pet(t);
    expect(own).toMatchObject({ order: "strike", reaction: true, action: "spell", spell: { name: "Cure Wounds" } });
    const death = await die(t);
    // Taken back on the same turn, everything that was spent is still spent.
    await t.reverse(death, true);
    expect(await pet(t)).toEqual(own);
    await t.reverse(death, true);
    await t.advance();
    expect(JSON.stringify((await t.app.read()).play)).not.toMatch(/primalBeast|OnReset/);
    await t.reverse(death, true);
    const later = { ...own };
    delete later.spell;
    expect(await pet(t)).toEqual(later);
    await t.denied({ type: "share", castAt: own.spell!.at, selfWithin30: true }, reaction);
    await t.reverse(death, true);
    await t.advance();
    await t.advance();
    const passed = await t.last();
    t.reload();
    await t.reverse(death, true);
    expect(await t.body()).toMatchObject({ stamp: t.stamp });
    expect(await pet(t)).toEqual({});
    await t.reverse(passed, true);
    expect(await pet(t)).toEqual(later);
    await t.reverse(passed, true);
    // The correction leaves the Ranger at 0 HP. Healed, they command again.
    await fall(t, 9);
    await t.does(order, reaction);
  }, 60_000);

  test.each(PARENTS)("a %s's drake takes the turn it was ordered to when the death is taken back in time, and nothing after", async parent => {
    const t = await olderTable("drake", { parent });
    await t.does(order, reaction);
    const death = await die(t);
    await t.advance();
    expect(await t.body()).toBeUndefined();
    await t.denied(acts("strike"));
    await t.reverse(death, true);
    expect(await pet(t)).toEqual({ bonus: true, due: { order: "strike" } });
    await t.reverse(death, true);
    await t.advance();
    await t.advance();
    t.reload();
    await t.reverse(death, true);
    expect(await t.body()).toMatchObject({ stamp: t.stamp });
    expect(await pet(t)).toEqual({});
    await t.denied(acts("strike"));
    await fall(t, 9);
    await t.does(order, reaction);
  }, 60_000);

  test.each(["endCombat", "resetEncounter"] as const)("after turns passed over the dead Ranger, %s leaves no clock", async ending => {
    for (const kind of ["tce", "drake"] as const) {
      const t = await olderTable(kind);
      await t.does(order);
      await die(t);
      await t.advance();
      await t.finish(ending);
      expect((await t.body())?.stamp).toBe(ending === "resetEncounter" ? t.stamp : undefined);
      expect(await pet(t)).toEqual({});
    }
  }, 60_000);

  test.each(["ranger", "mastery"] as const)("the revised beast (%s) comes back from its owner's death with the turn that is played now", async route => {
    const t = await beastTable(route, 15);
    const last = async () => (await t.history(true))[0].operationId;
    const reverse = async (anchor: string) => {
      const found = (await t.history(true)).find(row => row.operationId === anchor)!.correction;
      if (!found?.ok) throw new Error(JSON.stringify(found));
      expect(await t.send([{ type: "history", values: found.preview }], found.preview.version, true)).toEqual(ok);
    };
    expect(await t.act(t.order)).toEqual(ok);
    expect(await t.act({ type: "reaction", stamp: t.stamp })).toEqual(ok);
    const own = (await t.beast())!.turn;
    const death = await die({ board: event => t.board.send(event), last });
    await t.advance();
    await reverse(death);
    expect((await t.beast())?.turn).toEqual(own);
    await reverse(death);
    await t.advance();
    await t.advance();
    expect(await t.beast()).toBeUndefined();
    await reverse(death);
    expect((await t.beast())?.stamp).toBe(t.stamp);
    expect((await t.beast())?.turn).toBeUndefined();
    await fall({ board: event => t.board.send(event) }, 9);
    expect(await t.act(t.order)).toEqual(ok);
  }, 60_000);

  test.each(PARENTS)("what a %s's drake chose for itself needs its Ranger to have been down", async parent => {
    const t = await olderTable("drake", { parent });
    await fall(t);
    const down = await t.last();
    await t.board({ type: "damage", values: { targetId: t.goblin, amount: 1 } });
    const unrelated = await t.last();
    await t.advance();
    await t.does(acts("strike"));
    const strike = await t.last();
    expect(await correction(t, down)).toMatchObject({ ok: false, reason: "dependency" });
    await t.reverse(unrelated, true);
    // Dodge needs nobody's leave.
    await t.reverse(strike);
    await t.does(acts("dodge"));
    const dodge = await t.last();
    await t.reverse(down, true);
    expect(await pet(t)).toEqual({ due: { acted: "dodge" } });
    // The strike cannot return while its Ranger stands, only once they are down again.
    await t.reverse(dodge);
    expect(await correction(t, strike)).toMatchObject({ ok: false, reason: "dependency" });
    await t.reverse(down, true);
    await t.reverse(strike);
    expect(await pet(t)).toEqual({ due: { acted: "strike" } });
  }, 60_000);

  test("a drake that follows a paid order does not depend on its Ranger's fall", async () => {
    const t = await olderTable("drake", { parent: "Hunter" });
    await t.does(order);
    await fall(t);
    const down = await t.last();
    await t.advance();
    await t.does(acts("strike"));
    await t.reverse(down, true);
    expect(await pet(t)).toEqual({ bonus: true, due: { order: "strike", acted: "strike" } });
  }, 60_000);

  const react = async (t: OlderTable, name: "resistance" | "shield", override = false) => {
    const { build, revisions, ranger, calculated } = await t.app.read();
    const poolId = ranger!.drake!.resistance!;
    const shield = calculated.spells.find(row => row.id === "shield")!;
    const use = name === "shield" ? { key: `spell:${shield.sourceId}:shield`, payment: { kind: "slot", poolId: "slot:1" as PcPoolId } as const }
      : { key: build.features.find(row => row.poolIds?.includes(poolId))!.id, payment: { kind: "pool", poolId } as const };
    expect(await t.send([{ type: "useReaction", values: { targetId: 0, ...use, override,
      expected: { build: revisions.build, play: revisions.play, reactionUsed: override } } }])).toEqual(ok);
    return t.last();
  };
  const stand = async (t: OlderTable) => {
    const { play, ranger } = await t.app.read();
    return { pips: play.spent[ranger!.drake!.resistance!] ?? 0, marked: !!(await t.stored()).entityStates[0].reactionUsed };
  };

  test.each(PARENTS)("a %s's Reflexive Resistance comes back only for the drake that it was used beside", async parent => {
    const t = await olderTable("drake", { parent, level: 15 });
    const used = await react(t, "resistance");
    expect(JSON.stringify(await t.history())).not.toMatch(/drake|stamp/i);
    await t.reverse(used);
    // A wound that it lives through changes nothing.
    await t.wound(2);
    await t.reverse(used);
    expect(await stand(t)).toEqual({ pips: 1, marked: true });
    await t.reverse(used);
    await t.wound(200);
    t.reload();
    expect(await correction(t, used)).toMatchObject({ ok: false, reason: "resource" });
    expect(await stand(t)).toEqual({ pips: 0, marked: false });
    // Shield needs no drake.
    const shield = await react(t, "shield");
    await t.reverse(shield);
    await t.reverse(shield);
    expect((await stand(t)).marked).toBe(true);
  }, 60_000);

  test("taking Reflexive Resistance back needs no drake, with or without a spent reaction, and a dead Ranger's drake does not count", async () => {
    const t = await olderTable("drake", { parent: "Hunter", level: 15 });
    await react(t, "shield");
    const extra = await react(t, "resistance", true);
    await t.reverse(extra);
    expect(await stand(t)).toEqual({ pips: 0, marked: true });
    const death = await die(t);
    expect(await correction(t, extra)).toMatchObject({ ok: false });
    await t.reverse(death, true);
    await t.reverse(extra);
    expect(await stand(t)).toEqual({ pips: 1, marked: true });
    await t.wound(200);
    await t.reverse(extra);
    expect(await stand(t)).toEqual({ pips: 0, marked: true });
    expect(await correction(t, extra)).toMatchObject({ ok: false, reason: "resource" });
  }, 60_000);

  test.each([[true, "resource"], [false, "allowed"]])("a correction saved before turn records were kept: later payment %s, Redo %s", async (later, answer) => {
    const t = await olderTable("tce", { parent: "Hunter", level: 5, paladin: 1 });
    await t.does(order);
    const anchor = await t.last();
    await t.round();
    if (later) await t.hands();
    await t.group(anchor, "rewind");
    await corePool.execute("UPDATE dnd5e.encounter_actions SET payload = JSON_REMOVE(payload, '$.reversal.turns') WHERE encounter_id = ? AND JSON_CONTAINS_PATH(payload, 'one', '$.reversal.turns')", [t.encounterId]);
    t.reload();
    const before = await t.costs();
    const outcome = await t.group(anchor, "redo").then(() => "allowed", (error: Error) => error.message);
    expect(outcome).toContain(answer);
    expect(await t.costs()).toEqual(before);
  }, 60_000);
});
