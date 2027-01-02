import { expect, test } from "vitest";
import type { PcCastOption, PcPoolId, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcTradeCommand } from "shared/domain/encounters/dnd5e/pcTrade.js";
import { spendChoice, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { playVersion } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { pcSlotConversionMark } from "shared/domain/encounters/dnd5e/pcSlotConversion.js";
import { pcUseRestoreMark } from "shared/domain/encounters/dnd5e/pcUseRestore.js";
import { readPcSheetRow, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { LIN, ORIN, type SpellName, useTable } from "../../fixtures/useTable.js";
import { rebuild } from "../../support/markedHunt.js";
import { asToken } from "../../support/http.js";
import { emitWithAck } from "../../support/socket.js";

// Points for spell slots and back, in a running fight.

const POINTS = "points" as PcPoolId;
type Convert = Extract<PcTradeCommand, { kind: "convertSlot" }>;
type Cast = Extract<PcSheetCommand, { kind: "cast" }>;

/** Lin also has five points that make slots and come from them. Level 4 is above what her class reaches. */
async function tradeTable() {
  const t = await useTable();
  await rebuild(t.lin, build => {
    const classId = build.classes[0].id;
    build.features.push({ id: "font" as never, name: "Font", classId, category: "class", choices: [], paragraphs: [], source: { name: "Font", applied: [
      pcSlotConversionMark({ resourceKey: "points", slot: "create", costs: [2, 3, 5, 4].map(points => ({ points })), takes: { slot: "bonus" } })] } });
    build.pools.push({ id: POINTS as never, label: "Points", capacity: 0, source: { name: "Cleric" }, resourceKey: "points",
      scaling: { kind: "formula", by: "classLevel", factor: 1, classId }, recovery: [{ on: "long", kind: "all" }] });
  });
  const expected = async () => { const { build, play } = (await t.sheet()).revisions; return { build, play }; };
  const make = async (level: number): Promise<Convert> => ({ kind: "convertSlot", poolId: POINTS, slotPoolId: `slot:${level}` as PcPoolId, gain: "slot", expected: await expected() });
  const melt = async (level: number): Promise<Convert> => ({ ...await make(level), gain: "points" });
  const request = async (command: PcTradeCommand, takes: TurnKind | null, targetId = LIN) => {
    const state = await t.stored();
    return encounterRequest([{ type: "useTrade", values: { targetId, command, spends: takes && spendChoice(state, await t.member(targetId), takes) } }],
      { encounterId: t.encounterId, baseVersion: state.version });
  };
  const post = async (body: unknown, client: typeof t.player | typeof t.table = t.player) =>
    await emitWithAck(client.socket, "encounter:request", body as never) as { success: boolean; error?: string };
  const trade = async (command: PcTradeCommand, takes: TurnKind | null = null, client: typeof t.player | typeof t.table = t.player) => {
    expect(await post(await request(command, takes), client)).toEqual({ success: true });
    return (await t.entries(t.gm))[0].operationId;
  };
  const sheetCast = async (spellId: SpellName, slot: number | PcPoolId, options?: PcCastOption[]) => {
    const state = await t.stored();
    const command = { kind: "cast", sourceId: "cleric", spellId, payment: { kind: "slot", poolId: typeof slot === "number" ? `slot:${slot}` : slot }, ...(options && { options }), expected: await expected() } as unknown as Cast;
    expect(await post(encounterRequest([{ type: "useCast", values: { targetId: LIN, command, spends: spendChoice(state, await t.member(LIN), "action") } }],
      { encounterId: t.encounterId, baseVersion: state.version }))).toEqual({ success: true });
    return (await t.entries(t.gm))[0].operationId;
  };
  const counter = (sheet: Awaited<ReturnType<typeof t.sheet>>, id: string) => {
    const pool = sheet.calculated.pools.find(row => row.id === id);
    return pool ? `${pool.current}/${pool.capacity}` : "none";
  };
  const stand = async (level: number) => { const sheet = await t.sheet(); return [counter(sheet, POINTS), counter(sheet, `slot:${level}`)]; };
  const marks = async () => Object.entries((await t.stored()).spends ?? {}).map(([key, { on }]) => `${key.split(":")[2]}${on === undefined ? "" : `: ${on}`}`).sort();
  /** Changes the stored counters as a rest or a hand outside the fight does. */
  const adjust = async (change: (play: { spent: Record<string, number>; createdSlots?: Record<string, number> }) => void) => withTransaction(dnd5ePool, async db => {
    const row = await readPcSheetRow(db, t.lin, true), play = structuredClone(row.play ?? initialPcPlayState());
    change(play as never);
    await storePcPlay(db, t.lin, play, { play: row.playRevision + 1, carry: row.carryRevision });
  });
  const rewind = async (operationId: string) => {
    const { body } = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${operationId}/rewind-preview`), t.gm.token).expect(200);
    return body as { ok: boolean; preview: never; outcomes?: { kind: string; before: unknown; after: unknown; kept?: boolean }[] };
  };
  return { ...t, make, melt, request, post, trade, sheetCast, stand, marks, adjust, rewind, expected };
}

test("cast, make a slot, cast with it: undone newest first, and never the slot before its cast", async () => {
  const t = await tradeTable();
  const first = await t.sheetCast("mend", 1);
  const made = await t.trade(await t.make(1), "bonus");
  expect([await t.stand(1), await t.marks()]).toEqual([["3/5", "4/5"], ["action: mend", "bonus"]]);
  expect((await t.entry(made))!.summary).toBe("Used Font · Points × 2 for 1 level 1 slot");
  const second = await t.sheetCast("mend", 1);
  expect(await t.stand(1)).toEqual(["3/5", "3/5"]);

  const refusal = await t.undo(made);
  expect(refusal).toMatchObject({ ok: false, reason: "dependency", blocker: { operationId: second } });
  expect(await t.undo(second)).toBe(true);
  expect(await t.undo(made)).toBe(true);
  expect([await t.stand(1), await t.marks()]).toEqual([["5/5", "3/4"], ["action: mend"]]);
  // The cast after it used what was made, so it comes back after it.
  expect(await t.undo(second)).toMatchObject({ ok: false });
  expect(await t.undo(made)).toBe(true);
  expect(await t.undo(second)).toBe(true);
  expect([await t.stand(1), await t.marks()]).toEqual([["3/5", "3/5"], ["action: mend", "action: mend", "bonus"]]);

  for (const operation of [second, made, first]) expect(await t.undo(operation)).toBe(true);
  expect([await t.stand(1), await t.marks()]).toEqual([["5/5", "4/4"], []]);
});

test("a Rewind takes the cast, the slot and its cast along, and one Redo brings all three back, at a level the class has no slots of", async () => {
  const t = await tradeTable();
  const first = await t.sheetCast("mend", 1);
  await t.trade(await t.make(4), "bonus");
  await t.sheetCast("mend", 4);
  expect(await t.stand(4)).toEqual(["1/5", "0/1"]);
  const back = await t.rewind(first);
  expect(back).toMatchObject({ ok: true });
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect([await t.stand(4), await t.stand(1), await t.marks()]).toEqual([["5/5", "none"], ["5/5", "4/4"], []]);
  expect(await t.undo(first, true)).toBe(true);
  expect([await t.stand(4), await t.stand(1), (await t.marks()).length]).toEqual([["1/5", "0/1"], ["1/5", "3/4"], 3]);
});

test("a slot into points marks nothing, is a record of its own, and goes back and forth", async () => {
  const t = await tradeTable();
  await t.trade(await t.make(2), "bonus");
  const before = (await t.stored()).version;
  const melted = await t.trade(await t.melt(2));
  expect((await t.stored()).version).toBe(before + 1);
  expect([await t.stand(2), await t.marks()]).toEqual([["4/5", "3/4"], ["bonus"]]);
  expect((await t.entry(melted))!.use).toMatchObject({ name: "Font", costs: [{ kind: "slot", label: "level 2 slot", amount: 1 }], gained: [{ label: "Points", amount: 2 }], took: null });
  for (const stand of [["2/5", "4/4"], ["4/5", "3/4"]]) {
    expect(await t.undo(melted)).toBe(true);
    expect(await t.stand(2)).toEqual(stand);
  }
});

test("points from a slot that paid for an option of a cast are held back by that cast, and go back after it", async () => {
  const t = await tradeTable();
  await rebuild(t.lin, build => {
    build.pools.find(pool => pool.resourceKey === "breath")!.scaling = { kind: "fixed", amount: 4, classId: build.classes[0].id };
    build.features.push({ id: "breaths" as never, name: "Breaths", classId: build.classes[0].id, category: "class", choices: [], paragraphs: [], source: { name: "Breaths", applied: [
      pcSlotConversionMark({ resourceKey: "breath", slot: "create", costs: [2, 3].map(points => ({ points })) })] } });
  });
  const poolId = (await t.sheet()).build.pools.find(pool => pool.resourceKey === "breath")!.id;
  const stand = async () => [await t.left("breath"), (await t.stand(1))[1], (await t.stand(2))[1]];
  await t.trade({ ...await t.make(1), poolId });
  const melted = await t.trade({ ...await t.melt(2), poolId });
  expect(await stand()).toEqual([4, "5/5", "2/3"]);
  const { source } = t.use("subtle").intent;
  if (source.kind !== "feature") throw new Error("Missing feature");
  const cast = await t.sheetCast("mend", 1, [{ featureId: source.featureId, use: source.use, option: source.option }]);
  expect(await stand()).toEqual([3, "4/5", "2/3"]);

  expect(await t.undo(melted)).toMatchObject({ ok: false, reason: "dependency", blocker: { operationId: cast } });
  expect(await stand()).toEqual([3, "4/5", "2/3"]);
  expect(await t.undo(cast)).toBe(true);
  expect(await t.undo(melted)).toBe(true);
  expect(await stand()).toEqual([2, "5/5", "3/3"]);
});

test("what a trade did is for the GM and its player, and it refuses nothing to the others", async () => {
  const t = await tradeTable();
  const sam = await t.join(t.sam);
  const made = await t.trade(await t.make(1), "bonus");
  const melted = await t.trade(await t.melt(1));
  const byGm = await t.trade(await t.melt(2), null, t.table);
  for (const operation of [made, melted, byGm]) {
    expect(await t.entry(operation, t.gm)).toBeDefined();
    expect(await t.entry(operation)).toBeDefined();
    expect(await t.entry(operation, t.sam)).toBeUndefined();
  }
  // Only the GM takes back what the GM did.
  expect((await t.entry(byGm))!.correction).toBeNull();
  expect(await t.undo(byGm, true)).toBe(true);
  expect(await t.undo(melted)).toBe(true);
  await sam.waitForVersion((await t.stored()).version);
  expect(JSON.parse(await t.historyText(t.sam, { mine: 0, undone: "show" }))).toMatchObject({ entries: [{ summary: "Combat started" }], undone: { count: 0, last: null } });
  const told = JSON.stringify(sam.operations);
  for (const word of ["Font", "Points", "sheetTrade", "slot:1"]) expect(told).not.toContain(word);
  // The others may not trade for her, and a client never sends the record itself.
  expect(await t.post(await t.request(await t.make(1), null), sam)).toMatchObject({ success: false });
  expect(await t.post(encounterRequest([{ type: "sheetTrade", values: { targetId: LIN } }], { encounterId: t.encounterId, baseVersion: (await t.stored()).version }))).toMatchObject({ success: false });
  expect(await t.post(encounterRequest([{ type: "privateWork", values: {} }], { encounterId: t.encounterId, baseVersion: (await t.stored()).version }))).toMatchObject({ success: false });
});

test("a trade that marks nothing, and its Undo, leave another player's open review as it was", async () => {
  const t = await tradeTable();
  const sam = await t.join(t.sam), state = await t.stored();
  const mark = { type: "setSpend" as const, values: { targetId: ORIN, kind: "action" as const, used: true, seen: spendChoice(state, await t.member(ORIN), "action").seen } };
  expect(await t.post(encounterRequest([mark], { encounterId: t.encounterId, baseVersion: state.version }), sam)).toEqual({ success: true });
  const marked = (await t.entries(t.sam))[0].operationId;
  const open = async () => {
    const correction = (await t.entry(marked, t.sam))?.correction;
    if (!correction?.ok) throw new Error("Sam may take it back");
    return correction.preview;
  };
  const reviewed = await open(), played = playVersion(await t.stored());
  const made = await t.trade(await t.make(1));
  expect(await t.undo(made)).toBe(true);
  // Each is counted once, for whoever sees it happen and for whoever joins later, and says no more than that.
  const late = await t.join(t.sam), { version } = await t.stored();
  await sam.waitForVersion(version);
  expect([playVersion(await t.stored()), playVersion(sam.state), playVersion(late.state)]).toEqual([played, played, played]);
  expect(sam.operations.slice(-2).map(row => row.appliedEvents)).toEqual([[{ type: "privateWork", values: {} }],
    [{ type: "restoreCombat", values: { direction: "before", steps: [[]], advanceTurn: false } }, { type: "privateWork", values: {} }]]);
  expect(await t.correct(sam, reviewed)).toEqual({ success: true });
  // A mark on the turn is there for everybody, so that one does.
  const again = await open();
  await t.trade(await t.make(1), "bonus");
  expect(await t.correct(sam, again)).toMatchObject({ success: false });
});

test("a Rewind that took a trade along still tells the others what it did to the rest", async () => {
  const t = await tradeTable();
  const cast = await t.sheetCast("mend", 1);
  await t.trade(await t.make(1), "bonus");
  const back = await t.rewind(cast);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect((JSON.parse(await t.historyText(t.sam)) as { entries: { summary: string }[] }).entries.map(row => row.summary)).toEqual(["Rewound actions", "Cast mend · 1 level 1 slot", "Combat started"]);
});

test("the same request twice trades once, also once it was undone, and another device's copy of it is refused", async () => {
  const t = await tradeTable();
  const command = await t.make(1);
  const body = await t.request(command, "bonus"), copy = await t.request(command, null);
  expect(await t.post(body)).toEqual({ success: true });
  expect(await t.post(body)).toEqual({ success: true });
  expect(await t.stand(1)).toEqual(["3/5", "5/5"]);
  expect(await t.post(copy)).toMatchObject({ success: false });
  const [{ operationId }] = await t.entries(t.gm);
  expect(await t.undo(operationId)).toBe(true);
  await t.post(body);
  expect(await t.post(copy)).toMatchObject({ success: false });
  expect([await t.stand(1), await t.marks()]).toEqual([["5/5", "4/4"], []]);
});

test.each(["long rest", "one counter by hand", "lost slot alone"])("after a %s the trade keeps what it did, alone and in a Rewind", async between => {
  const t = await tradeTable();
  const hit = await (async () => { await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 5 } }); return (await t.entries(t.gm))[0].operationId; })();
  const made = await t.trade(await t.make(1), "bonus");
  await t.adjust(play => {
    if (between === "long rest") { play.spent = {}; delete play.createdSlots; } else if (between === "lost slot alone") delete play.createdSlots; else play.spent[POINTS] = 3;
  });
  const now = await t.stand(1);
  expect(await t.undo(made)).toMatchObject({ ok: false, reason: "resource" });
  const back = await t.rewind(hit);
  expect(back).toMatchObject({ ok: true });
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect([await t.stand(1), await t.marks(), (await t.member(LIN)).tempHp]).toEqual([now, [], 0]);
  // And the Redo of that leaves it out again.
  expect(await t.undo(hit, true)).toBe(true);
  expect([await t.stand(1), await t.marks(), (await t.member(LIN)).tempHp]).toEqual([now, ["bonus"], 5]);
});

test("a slot bought where a lost class level left one spent is undone and bought again, and can be cast with", async () => {
  const t = await tradeTable();
  // A level 4 slot spent before the class lost the level that gave it.
  await t.adjust(play => { play.spent["slot:4"] = 1; });
  const stored = async () => { const { play, spentAt } = await readPcSheetRow(dnd5ePool, t.lin); return [play!.spent["slot:4" as PcPoolId] ?? 0, play!.createdSlots?.["slot:4"] ?? 0, spentAt["slot:4" as PcPoolId] ?? null]; };
  const kept = await stored();
  const hit = await (async () => { await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 5 } }); return (await t.entries(t.gm))[0].operationId; })();
  const made = await t.trade(await t.make(4), "bonus");
  const bought = await stored();
  expect([bought.slice(0, 2), await t.stand(4)]).toEqual([[0, 1], ["1/5", "1/1"]]);
  expect(await t.undo(made)).toBe(true);
  expect([await stored(), await t.stand(4)]).toEqual([kept, ["5/5", "none"]]);
  expect(await t.undo(made)).toBe(true);
  expect(await stored()).toEqual(bought);
  const back = await t.rewind(hit);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect(await stored()).toEqual(kept);
  expect(await t.undo(hit, true)).toBe(true);
  await t.sheetCast("mend", 4);
  expect(await t.stand(4)).toEqual(["1/5", "0/1"]);
});

test("the player says what it takes, and what they saw of that has to hold", async () => {
  const t = await tradeTable();
  const made = await t.trade(await t.make(1));
  expect([await t.marks(), (await t.entry(made))!.use]).toEqual([[], expect.objectContaining({ took: null })]);
  const late = await t.request(await t.make(1), "bonus");
  await t.send({ type: "setSpend", values: { targetId: LIN, kind: "bonus", used: true, seen: spendChoice(await t.stored(), await t.member(LIN), "bonus").seen } });
  expect(await t.post(late)).toMatchObject({ success: false, error: expect.stringMatching(/Nothing was spent/) });
  await t.trade(await t.melt(1), "reaction");
  expect(await t.marks()).toEqual(["bonus", "reaction"]);
});

const SONG = "song" as PcPoolId;
/** Lin also has three songs, which a slot gives back, and a fiend's favour that Pact Magic alone does. */
async function restoreTable() {
  const t = await tradeTable();
  await rebuild(t.lin, build => {
    const classId = build.classes[0].id, pact = "warlock" as typeof classId;
    build.classes.push({ id: pact, origin: { name: "Warlock", choices: [] }, level: 3, hitDie: 8, spellcasting: "pact" });
    for (const [id, name, price, amount, owner] of [["song", "Font of Songs", { kind: "slot", level: 1 }, 3, classId], ["favour", "Favour", { kind: "pact" }, 1, pact]] as const) {
      build.features.push({ id: `${id}-font` as never, name, classId: owner, category: "class", choices: [], paragraphs: [], source: { name, applied: [pcUseRestoreMark({ resourceKey: id, price })] } });
      build.pools.push({ id: id as never, label: id === "song" ? "Songs" : "Favour", capacity: 0, source: { name }, resourceKey: id, scaling: { kind: "fixed", amount, classId: owner }, recovery: [{ on: "long", kind: "all" }] });
    }
  });
  await t.adjust(play => { play.spent[SONG] = 2; play.spent.favour = 1; });
  const buy = async (poolId: PcPoolId, payerId: string): Promise<PcTradeCommand> => ({ kind: "exchangePool", poolId, payerId: payerId as PcPoolId, expected: await t.expected() });
  const counts = async (...ids: string[]) => { const sheet = await t.sheet(); return ids.map(id => { const pool = sheet.calculated.pools.find(row => row.id === id)!; return `${pool.current}/${pool.capacity}`; }); };
  return { ...t, buy, counts };
}

test("a slot gives one use of several back, and a cast from the same level before and after it goes back and forth in order", async () => {
  const t = await restoreTable();
  const first = await t.sheetCast("mend", 1);
  const bought = await t.trade(await t.buy(SONG, "slot:1"));
  expect([await t.counts("song", "slot:1"), await t.marks()]).toEqual([["2/3", "2/4"], ["action: mend"]]);
  expect((await t.entry(bought))!.summary).toBe("Used Font of Songs · 1 level 1 slot for Songs × 1");
  const second = await t.sheetCast("mend", 1);
  expect(await t.undo(bought)).toMatchObject({ ok: false, reason: "dependency", blocker: { operationId: second } });
  for (const operation of [second, bought, first]) expect(await t.undo(operation)).toBe(true);
  expect([await t.counts("song", "slot:1"), await t.marks()]).toEqual([["1/3", "4/4"], []]);
  for (const operation of [first, bought, second]) expect(await t.undo(operation)).toBe(true);
  expect(await t.counts("song", "slot:1")).toEqual(["2/3", "1/4"]);

  const back = await t.rewind(first);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect(await t.counts("song", "slot:1")).toEqual(["1/3", "4/4"]);
});

test("one use bought after the maximum fell counts as one, and going back finds what was stored", async () => {
  const t = await restoreTable();
  await t.adjust(play => { play.spent[SONG] = 5; });
  const bought = await t.trade(await t.buy(SONG, "slot:1"));
  expect((await t.entry(bought))!.use).toMatchObject({ gained: [{ label: "Songs", amount: 1 }] });
  expect(await t.counts("song", "slot:1")).toEqual(["1/3", "3/4"]);
  expect(await t.undo(bought)).toBe(true);
  expect((await readPcSheetRow(dnd5ePool, t.lin))!.play!.spent[SONG]).toBe(5);
});

test("Pact Magic alone pays where it is printed, also beside another class's slots, and is cast from in between", async () => {
  const t = await restoreTable(), favour = "favour" as PcPoolId;
  const pact = (await t.sheet()).calculated.pools.find(pool => pool.kind === "pact")!.id;
  for (const payer of ["slot:1", "slot:3", POINTS]) {
    expect(await t.post(await t.request(await t.buy(favour, payer), null))).toMatchObject({ success: false });
  }
  expect(await t.counts("favour", pact, "slot:1", "slot:3", POINTS)).toEqual(["0/1", "2/2", "4/4", "2/2", "5/5"]);
  const bought = await t.trade(await t.buy(favour, pact));
  expect((await t.entry(bought))!.use).toMatchObject({ name: "Favour", costs: [{ label: "Pact Magic slot", amount: 1 }], gained: [{ label: "Favour", amount: 1 }], took: null });
  const cast = await t.sheetCast("mend", pact);
  expect(await t.counts("favour", pact)).toEqual(["1/1", "0/2"]);
  // Every use is there, so nothing more is sold.
  expect(await t.post(await t.request(await t.buy(favour, pact), null))).toMatchObject({ success: false });
  expect(await t.undo(bought)).toMatchObject({ ok: false, reason: "dependency", blocker: { operationId: cast } });
  for (const operation of [cast, bought]) expect(await t.undo(operation)).toBe(true);
  expect(await t.counts("favour", pact)).toEqual(["0/1", "2/2"]);
  expect(await t.undo(bought)).toBe(true);
  expect(await t.counts("favour", pact)).toEqual(["1/1", "1/2"]);
});
