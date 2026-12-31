import { reactionMark, reactionSeen, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { corePool } from "src/db.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { beastCaster, beastTable, ok } from "../../support/beastTable.js";
import { removeEntity } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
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

type Reacts = Pick<OlderTable, "app" | "send" | "last" | "stored">;
/** The player's own request for one of the Ranger's named reactions. */
const requestReaction = async (t: Reacts, name: "resistance" | "shield", override = false) => {
  const { build, revisions, ranger, calculated } = await t.app.read();
  const poolId = ranger!.drake!.resistance!;
  const shield = calculated.spells.find(row => row.id === "shield")!;
  const use = name === "shield" ? { key: `spell:${shield.sourceId}:shield`, payment: { kind: "slot", poolId: "slot:1" as PcPoolId } as const }
    : { key: build.features.find(row => row.poolIds?.includes(poolId))!.id, payment: { kind: "pool", poolId } as const };
  return t.send([{ type: "useReaction", values: { targetId: 0, ...use, override,
    expected: { build: revisions.build, play: revisions.play, reaction: reactionSeen(await t.stored(), 0) } } }]);
};
const react = async (t: Reacts, name: "resistance" | "shield", override = false) => {
  expect(await requestReaction(t, name, override)).toEqual(ok);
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

  const stand = async (t: OlderTable) => {
    const { play, ranger } = await t.app.read();
    return { pips: play.spent[ranger!.drake!.resistance!] ?? 0, marked: reactionSpent(await t.stored(), 0) };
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

  const review = async (t: OlderTable, anchor: string, kind: "rewind" | "redo") => (await asToken(
    t.app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), t.app.gm.token).query({ kind }).expect(200)).body as RewindPreview;

  test.each(PARENTS)("a %s's counter that was changed by hand stays, and never stands in for the drake in Redo of Reflexive Resistance", async parent => {
    const t = await olderTable("drake", { parent, level: 15 });
    const { resistance: poolId } = (await t.app.read()).ranger!.drake!;
    const used = await react(t, "resistance");
    await t.sheet({ kind: "spendPool", poolId, amount: 1 });
    await t.board({ type: "damage", values: { targetId: t.goblin, amount: 1 } });
    await t.group(used, "rewind");
    expect(await stand(t)).toEqual({ pips: 2, marked: false });
    // Wounded, it is still the same drake.
    await t.wound(2);
    await t.group(used, "redo");
    expect(await stand(t)).toEqual({ pips: 2, marked: true });
    await t.group(used, "rewind");
    const opened = await review(t, used, "redo");
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    await t.wound(200);
    t.reload();
    // Neither the review opened before nor a new one may go through.
    expect(await t.send([{ type: "history", values: opened.preview }], opened.preview.version, true)).toMatchObject({ success: false });
    expect(await review(t, used, "redo")).toMatchObject({ ok: false, reason: "resource" });
    expect(await stand(t)).toEqual({ pips: 2, marked: false });
  }, 60_000);

  test.each(PARENTS)("a %s's drake Breath whose counter was changed by hand needs that drake in Redo", async parent => {
    const t = await olderTable("drake", { parent, level: 11 });
    const { breath: poolId } = (await t.app.read()).ranger!.drake!;
    await t.does({ type: "breath", damage: "cold" });
    const cone = await t.last();
    await t.sheet({ kind: "restorePool", poolId, amount: 1 });
    await t.group(cone, "rewind");
    const kept = await t.costs();
    await t.wound(200);
    expect(await review(t, cone, "redo")).toMatchObject({ ok: false, reason: "resource" });
    expect(await t.costs()).toEqual(kept);
    expect(kept.pet).toEqual({ action: "drakeBreath" });
  }, 60_000);

  test.each(PARENTS.flatMap(parent => ([["before Undo", 200], ["after Undo", 200], ["after Undo", 2]] as const).map(row => [parent, ...row] as const)))(
    "a %s's new turn comes back with a fresh action when the drake was hit %s for %i", async (parent, when, amount) => {
      const t = await olderTable("drake", { parent, level: 11 });
      await t.board(removeEntity(t.ogre));
      await t.does(breath);
      const { spent } = await t.costs();
      await t.advance();
      await t.advance();
      const passed = await t.last();
      if (when === "before Undo") await t.wound(amount);
      await t.reverse(passed, true);
      expect(await pet(t)).toEqual({ action: "breath", due: {} });
      await t.denied(paidBreath);
      if (when === "after Undo") await t.wound(amount);
      t.reload();
      await t.reverse(passed, true);
      expect(await t.costs()).toMatchObject({ pet: {}, spent });
      expect(await pet(t)).toEqual({});
      expect(!!(await t.body())).toBe(amount === 2);
      await t.denied(breath);
      await t.does(paidBreath);
      if (amount === 2) await t.does(order);
      else await t.denied(order, reaction);
    }, 60_000);

  test.each(PARENTS.flatMap(parent => [[parent, 200], [parent, 2]] as const))("two turns of a %s in a row return both costs when the drake was hit for %i", async (parent, amount) => {
    const t = await olderTable("drake", { parent, level: 11 });
    for (const id of [t.ogre, t.goblin]) await t.board(removeEntity(id));
    await t.does(order, breath);
    const own = await pet(t);
    await t.advance();
    const passed = await t.last();
    expect(await pet(t)).toEqual({ due: { order: "strike" } });
    await t.reverse(passed, true);
    expect(await pet(t)).toEqual(own);
    await t.wound(amount);
    t.reload();
    await t.reverse(passed, true);
    // Only a drake that is there gets the turn it was ordered to.
    expect(await pet(t)).toEqual(amount === 2 ? { due: { order: "strike" } } : {});
    await t.does(paidBreath);
    await t.spell("word");
  }, 60_000);

  test("a Rewind over the drake's turn goes again without it: what its Ranger paid is refreshed, and its order is not given back", async () => {
    const t = await olderTable("drake", { level: 11 });
    await t.does(order);
    const command = await t.last();
    await t.does(breath);
    await t.advance();
    const ended = await t.last();
    await t.advance();
    await t.advance();
    await t.group(ended, "rewind");
    expect(await pet(t)).toEqual({ order: "strike", cost: "bonus", bonus: true, action: "breath" });
    await t.wound(200);
    await t.group(ended, "redo");
    expect(await pet(t)).toEqual({});
    await t.does(paidBreath);
    await t.group(command, "rewind");
    expect(await review(t, command, "redo")).toMatchObject({ ok: false, reason: "resource" });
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

/** A companion's table where Stunned does not also give Incapacitated, unless `implied`. */
async function stunnedTable(kind: "revised" | OlderTable["kind"], parent: (typeof PARENTS)[number] = "Ranger", implied = false, level = 11) {
  const older = kind === "revised" ? undefined : await olderTable(kind, { parent, level });
  const t = older ?? await beastCaster("ranger");
  const { app, stamp } = t;
  const board = (event: Parameters<OlderTable["board"]>[0]) => older ? older.board(event) : (t as Awaited<ReturnType<typeof beastCaster>>).board.send(event);
  await board({ type: "updateEncounterSettings", values: { patch: { automation: { impliedConditions: implied } } } });
  const last = async () => (await t.history(true))[0].operationId;
  const act = async (action: object, gm = false) => t.act({ stamp, ...action } as PrimalBeastAction, gm);
  const does = async (action: object) => { expect(await act(action)).toEqual(ok); return last(); };
  const give = async (name: "stunned" | "deafened") => {
    await board({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name, conditions: [{ name }] } } });
    return last();
  };
  const remove = async (name: string) => {
    const { id, revision } = (await t.effects())!.applications.find(row => row.snapshot.name === name)!;
    await board({ type: "effect", values: { type: "remove", applicationId: id, revision } });
    return last();
  };
  const names = async () => ((await t.effects())?.applications ?? []).map(row => row.snapshot.name);
  const correction = async (anchor: string) => (await t.history(true)).find(row => row.operationId === anchor)!.correction;
  const preview = async (anchor: string) => {
    const found = await correction(anchor);
    if (!found?.ok) throw new Error(JSON.stringify(found));
    return found.preview;
  };
  const submit = async (values: Awaited<ReturnType<typeof preview>>) => {
    const { version } = await t.stored();
    return t.send([{ type: "history", values: { ...values, version } }], version, true);
  };
  const reverse = async (anchor: string) => { expect(await submit(await preview(anchor))).toEqual(ok); };
  /** Refused in the review, and also when a review from before is sent for the board as it is now. */
  const stays = async (anchor: string, reviewed: Awaited<ReturnType<typeof preview>>) => {
    encounterEngineManager.discardEngine(t.encounterId);
    expect(await correction(anchor)).toMatchObject({ ok: false, reason: "dependency" });
    await t.refused(() => submit(reviewed), /correction is unavailable/);
  };
  const play = async () => (await app.read()).play;
  return { ...t, board, last, act, does, give, remove, names, preview, submit, reverse, stays, play };
}

const free = { ...order, cost: "free" } as const;
const PAID = [
  ["revised", "Ranger", "Bonus Action order", { ...order, maneuver: "help" }],
  ["revised", "Ranger", "order for an attack", { ...order, cost: "attack" }],
  ["revised", "Ranger", "own attack", { type: "attack" }],
  ["phb", "Hunter", "action order", command],
  ["tce", "Hunter", "order for an attack", { ...order, cost: "attack" }],
  ["drake", "Hunter", "Bonus Action order", order],
  ["drake", "Ranger", "Breath", breath],
] as const;

describe.skipIf(!existsSync(pinnedData))("a companion's turn beside its Ranger's Stunned with implied conditions off", () => {
  test.each(PAID)("%s, %s: the end of the stun stays beneath the %s, and Redo needs it again", async (kind, parent, _name, action) => {
    const t = await stunnedTable(kind, parent);
    await t.give("stunned");
    await t.refused(() => t.act(action));
    const end = await t.remove("stunned");
    const reviewed = await t.preview(end);
    const before = await t.play();
    const paid = await t.does(action);
    const after = await t.play();
    await t.stays(end, reviewed);
    // Newest first, both return.
    await t.reverse(paid);
    expect(await t.play()).toEqual(before);
    const again = await t.preview(paid);
    await t.reverse(end);
    expect(await t.names()).toEqual(["stunned"]);
    await t.stays(paid, again);
    await t.reverse(end);
    await t.reverse(paid);
    expect(await t.names()).toEqual([]);
    expect(await t.play()).toEqual(after);
  }, 60_000);

  test("a stun that came after the order does not hold it, but keeps it from coming back", async () => {
    const t = await stunnedTable("revised");
    const paid = await t.does(order);
    const stun = await t.give("stunned");
    await t.reverse(paid);
    expect(await t.names()).toEqual(["stunned"]);
    expect((await t.play()).primalBeast?.turn).toBeUndefined();
    await t.refused(() => t.act(order));
    const found = (await t.history(true)).find(row => row.operationId === paid)!.correction;
    expect(found).toMatchObject({ ok: false, reason: "dependency" });
    await t.reverse(stun);
    await t.reverse(paid);
    expect((await t.play()).primalBeast?.turn).toMatchObject({ order: "strike", bonus: true });
  }, 60_000);

  test("another condition's end returns beside an order, and the stun's beside a Dodge or a Reaction", async () => {
    const t = await stunnedTable("revised");
    await t.give("deafened");
    await t.give("stunned");
    const end = await t.remove("stunned");
    for (const action of [{ ...free, order: "dodge" }, reaction]) {
      const reviewed = await t.preview(end);
      await t.does(action);
      const own = await t.play();
      // The review from before the action still goes through.
      expect(await t.submit(reviewed)).toEqual(ok);
      expect((await t.names()).sort()).toEqual(["deafened", "stunned"]);
      expect(await t.play()).toEqual(own);
      await t.reverse(end);
    }
    const heard = await t.remove("deafened");
    await t.does({ type: "attack" });
    const own = await t.play();
    await t.reverse(heard);
    expect(await t.names()).toEqual(["deafened"]);
    expect(await t.play()).toEqual(own);
  }, 60_000);

  test("with implied conditions on the end of the stun stays beneath an order as before", async () => {
    const t = await stunnedTable("revised", "Ranger", true);
    await t.give("stunned");
    const end = await t.remove("stunned");
    const reviewed = await t.preview(end);
    await t.does(order);
    await t.stays(end, reviewed);
    expect(await t.names()).toEqual([]);
  }, 60_000);

  test.each([["revised", "Ranger", free], ["phb", "Hunter", free], ["drake", "Ranger", acts("strike")], ["drake", "Hunter", acts("strike")]] as const)(
    "%s, %s: what the companion chose for itself needs its Ranger stunned", async (kind, parent, action) => {
      const t = await stunnedTable(kind, parent);
      if (kind === "drake") await t.advance();
      await t.refused(() => t.act(action));
      const stun = await t.give("stunned");
      const reviewed = await t.preview(stun);
      const alone = await t.does(action);
      const after = await t.play();
      await t.stays(stun, reviewed);
      await t.reverse(alone);
      const again = await t.preview(alone);
      await t.reverse(stun);
      await t.stays(alone, again);
      await t.reverse(stun);
      await t.reverse(alone);
      expect(await t.names()).toEqual(["stunned"]);
      expect(await t.play()).toEqual(after);
      // Dodge needs nobody's leave.
      await t.reverse(alone);
      await t.does(kind === "drake" ? acts("dodge") : { ...free, order: "dodge" });
      const dodge = await t.play();
      await t.reverse(stun);
      expect(await t.names()).toEqual([]);
      expect(await t.play()).toEqual(dodge);
    }, 60_000);
});

describe.skipIf(!existsSync(pinnedData))("Reflexive Resistance beside its Ranger's Stunned", () => {
  const table = (parent: (typeof PARENTS)[number], implied: boolean) => stunnedTable("drake", parent, implied, 15);
  const marked = async (t: Awaited<ReturnType<typeof table>>) => reactionSpent(await t.stored(), 0);

  test.each([["Ranger", false], ["Hunter", true]] as const)("%s, implied conditions %s: the end of the stun stays beneath it, and Redo needs it again", async (parent, implied) => {
    const t = await table(parent, implied);
    await t.give("stunned");
    await t.refused(() => requestReaction(t, "resistance"), /Stunned prevents reactions/);
    const end = await t.remove("stunned");
    const reviewed = await t.preview(end);
    const before = await t.play();
    const paid = await react(t, "resistance");
    const after = await t.play();
    await t.stays(end, reviewed);
    // Newest first, both return.
    await t.reverse(paid);
    expect(await t.play()).toEqual(before);
    expect(await marked(t)).toBe(false);
    const again = await t.preview(paid);
    await t.reverse(end);
    expect(await t.names()).toEqual(["stunned"]);
    await t.stays(paid, again);
    await t.reverse(end);
    await t.reverse(paid);
    expect(await t.play()).toEqual(after);
    expect(await marked(t)).toBe(true);
    // A stun that comes later does not hold it, but keeps it from coming back.
    const stun = await t.give("stunned");
    await t.reverse(paid);
    const later = await t.preview(stun);
    await t.stays(paid, again);
    expect(await t.submit(later)).toEqual(ok);
    await t.reverse(paid);
    expect(await t.play()).toEqual(after);
  }, 60_000);

  test.each([false, true])("implied conditions %s: a mark by hand and the drake's own Reaction leave the stun free, a named exception does not", async implied => {
    const t = await table("Ranger", implied);
    await t.give("deafened");
    await t.give("stunned");
    const end = await t.remove("stunned");
    const heard = await t.remove("deafened");
    await t.does(reaction);
    await t.board(reactionMark(await t.stored(), 0));
    const own = await t.play();
    const reviewed = await t.preview(end);
    // The review from before still goes through.
    expect(await t.submit(reviewed)).toEqual(ok);
    expect(await t.names()).toEqual(["stunned"]);
    expect(await t.play()).toEqual(own);
    expect(await marked(t)).toBe(true);
    await t.reverse(end);
    const spare = await t.preview(end);
    await react(t, "resistance", true);
    await t.stays(end, spare);
    const paid = await t.play();
    await t.reverse(heard);
    expect(await t.names()).toEqual(["deafened"]);
    expect(await t.play()).toEqual(paid);
  }, 60_000);
});
