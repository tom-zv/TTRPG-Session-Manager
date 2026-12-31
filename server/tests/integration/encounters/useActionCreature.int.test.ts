import { expect, test } from "vitest";
import { spendLabel, usedCounters } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { joinEncounter } from "../../support/scriptedEncounterClient.js";
import { emitWithAck } from "../../support/socket.js";

type Table = Awaited<ReturnType<typeof useTable>>;
/** What the Captain has used, as the GM reads it. */
const used = async (t: Table) => Object.fromEntries(usedCounters(await t.stored(), await t.member(CAPTAIN)).map(({ kind, count }) => [spendLabel(kind), count]));
const SLOT = "Spellcasting · Level 3 slot", DAILY = "Spellcasting · 1/day";
const burst = (t: Table, block?: string, given?: UseIntent["given"]) => t.creatureCast("burst", { rows: [t.row(ORIN, "landed")], totals: [{ step: 0, result: 0, amount: 6 }], ...(given && { given }) },
  { saveDc: given?.dc ?? 13, defenses: t.plain([0, ORIN]) }, block);

test("a creature's spell pays from its stat block on the board, casts past an empty counter, and Undo gives each one back", async () => {
  const t = await useTable();
  const first = await t.accept(burst(t), t.table), second = await t.accept(burst(t), t.table);
  expect([await used(t), (await t.member(ORIN)).currentHp]).toEqual([{ [SLOT]: 2 }, 8]);
  expect((await t.entry(second, t.gm))!.summary).toMatch(/^burst · level 3/);
  const correction = (await t.entry(second, t.gm))!.correction;
  expect(JSON.stringify(correction)).toContain(SLOT);
  expect([await t.undo(second, true), await used(t)]).toEqual([true, { [SLOT]: 1 }]);
  expect([await t.undo(first, true), await used(t), (await t.member(ORIN)).currentHp]).toEqual([true, {}, 20]);
});

test("uses per day are shared by their list or each spell's own, and what was used outlives the fight in memory and its turns", async () => {
  const t = await useTable();
  await t.accept(t.creatureCast("bane", { rows: [t.row(ORIN, "resisted")], effect: { kind: "own" } }, { saveDc: 13 }), t.table);
  await t.accept(t.creatureCast("guard", { rows: [t.row(CAPTAIN)], effect: { kind: "own" } }), t.table);
  await t.accept(t.creatureCast("shell", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 8 }] }), t.table);
  await t.accept(t.creatureCast("ward"), t.table);
  const all = { [DAILY]: 2, "Spellcasting · 1/day each · shell": 1, "Spellcasting · 1/day each · ward": 1 };
  expect(await used(t)).toEqual(all);
  await t.advance();
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await used(t)).toEqual(all);
});

test("blocks of one name, each legendary spell and an empty list count by themselves, and Undo gives back only its own", async () => {
  const t = await useTable();
  await t.editCaptain(([{ levels, frequencyGroups, ...block }]) => {
    const [, { spells: blast }] = levels!, [, { spells: own }] = frequencyGroups!;
    return [{ ...block, levels: [{ level: 1, slots: 1, spells: [own[0]] }, { level: 3, slots: 0, spells: blast }] }, { ...block, levels: [{ level: 1, slots: 1, spells: [own[1]] }] },
      { ...block, name: "Magic", frequencyGroups: [{ frequency: "legendary", count: 1, each: true, spells: own }] }];
  });
  const shell = (block?: string) => t.creatureCast("shell", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 8 }] }, {}, block);
  const casts = [["Spellcasting · Level 1 slot", shell()], ["Spellcasting (2) · Level 1 slot", t.creatureCast("ward", {}, {}, "Spellcasting (2)")],
    ["Magic · Legendary action · shell", shell("Magic")], ["Magic · Legendary action · ward", t.creatureCast("ward", {}, {}, "Magic")], [SLOT, burst(t)]] as const;
  const operations = [];
  for (const [, cast] of casts) operations.push(await t.accept(cast, t.table));
  const all = Object.fromEntries(casts.map(([label]) => [label, 1]));
  expect(await used(t)).toEqual(all);
  for (const at of [1, 3, 4]) {
    expect(await t.undo(operations[at], true)).toBe(true);
    delete all[casts[at][0]];
    expect(await used(t)).toEqual(all);
  }
});

test("a cast filled in for another level or without the link that is there now is refused and takes nothing", async () => {
  const t = await useTable();
  const guard = () => t.creatureCast("guard", { rows: [t.row(CAPTAIN)], effect: { kind: "own" } });
  const filled = guard(), unlinked = guard();
  Object.assign(unlinked.intent.source, { spell: null });
  expect(await t.apply(unlinked, t.table)).toEqual({ success: false, error: "This spell changed in the Compendium. Open it again." });
  await t.editCaptain(([block, relic]) => {
    block.frequencyGroups![0].spells[0].note = "level 5 version";
    return [block, relic];
  });
  expect(await t.apply(filled, t.table)).toEqual({ success: false, error: expect.stringMatching(/^This casts at level 5 now\./) });
  expect([await used(t), await t.effects()]).toEqual([{}, []]);
  await t.accept(guard(), t.table);
  expect(await used(t)).toEqual({ [DAILY]: 1 });
});

test("a later step of a creature's spell runs from its effect once its turn is over, and costs nothing", async () => {
  const t = await useTable();
  await t.accept(t.creatureCast("guard", { rows: [t.row(CAPTAIN)], effect: { kind: "own" } }), t.table);
  await t.advance();
  const [{ id: applicationId }] = (await t.stored()).effects!.applications, before = await used(t);
  const later = await t.accept(t.request({ actor: t.copy(CAPTAIN), source: { kind: "laterStep", applicationId, moment: "enters" }, payment: { kind: "none" },
    rows: [t.row(ORIN, "landed", { step: 1 })], totals: [{ step: 1, result: 0, amount: 9 }] }, { saveDc: 13, defenses: t.plain([1, ORIN]) }), t.table);
  expect([(await t.member(ORIN)).currentHp, await used(t)]).toEqual([11, before]);
  expect([await t.undo(later, true), (await t.member(ORIN)).currentHp]).toEqual([true, 20]);
});

test("a missing number is refused until the GM gives it, and the stat block's own is not overruled", async () => {
  const t = await useTable();
  expect(await t.apply(burst(t, "Relic"), t.table)).toEqual({ success: false, error: "Enter the save DC. The stat block has none." });
  await t.accept(burst(t, "Relic", { dc: 16 }), t.table);
  expect(await used(t)).toEqual({ "Relic · 1/day": 1 });
  expect(await t.apply(burst(t, undefined, { dc: 16 }), t.table)).toMatchObject({ success: false });
});

test("only the GM casts from a stat block and marks what it used", async () => {
  const t = await useTable();
  expect(await t.apply(burst(t))).toMatchObject({ success: false });
  await t.accept(burst(t), t.table);
  const [{ kind }] = usedCounters(await t.stored(), await t.member(CAPTAIN));
  const mark = (count: number) => ({ type: "setSpend", values: { targetId: CAPTAIN, kind, used: false, seen: { start: 0, count } } }) as const;
  // The refusal is the same whatever the player guesses.
  const { version } = await t.stored();
  const answers = [];
  for (const count of [0, 1]) answers.push(await emitWithAck(t.player.socket, "encounter:request",
    { requestId: crypto.randomUUID(), encounterId: t.encounterId, baseVersion: version, events: [mark(count)] }));
  expect(answers[0]).toMatchObject({ success: false });
  expect(answers[1]).toEqual(answers[0]);
  await t.send(mark(1));
  expect(await used(t)).toEqual({});
});

test("a player receives neither a counter nor the list it comes from, in the board, an operation, an Undo or the history", async () => {
  const t = await useTable();
  const operation = await t.accept(burst(t), t.table);
  const joined = async (client: Table["table"] | Table["player"]) =>
    ((await emitWithAck(client.socket, "encounter:join", { encounterId: t.encounterId })) as { encounterState: DnD5eEncounterState }).encounterState;
  const secret = /fight:|turn:|Level 3 slot|\/day/;
  expect(JSON.stringify(await joined(t.table))).toMatch(secret);
  const board = await joined(t.player);
  expect(JSON.stringify(board)).not.toMatch(secret);
  // The rest of it is whole.
  expect(board.version).toBe((await t.stored()).version);
  await t.undo(operation, true);
  const [{ kind }] = [{ kind: "fight:Spellcasting · Level 3 slot" }];
  await t.send({ type: "setSpend", values: { targetId: CAPTAIN, kind, used: true, seen: { start: 0, count: 0 } } });
  await t.table.waitForVersion((await t.stored()).version);
  await t.player.waitForVersion((await t.stored()).version);
  expect(JSON.stringify(t.table.operations)).toMatch(secret);
  expect(JSON.stringify(t.player.operations)).not.toMatch(secret);
  expect(t.player.operations.map(row => row.version)).toEqual(t.table.operations.slice(-t.player.operations.length).map(row => row.version));
  for (const account of [t.mira, t.sam]) expect(await t.historyText(account, { mine: 0, undone: "show" })).not.toMatch(secret);
  expect(await t.historyText(t.gm, { undone: "show" })).toMatch(secret);
  // The player's own turn of the board still works on what they were sent.
  await t.accept(t.cast("shell", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 8 }] }));
});

test("a player never receives what a creature's spell could still do, and what they were sent adds up to the board, also once the creature has left", async () => {
  const t = await useTable();
  // What follows the end of it is another outcome of the spell, which nobody has met yet.
  const secret = /tired|weary|incapacitated|byCreature/i;
  const same = async () => {
    await Promise.all([t.player, t.table].map(async client => client.waitForVersion((await t.stored()).version)));
    const joined = await joinEncounter(t.player.socket, t.encounterId);
    expect(JSON.stringify([joined.effects, t.player.state.effects, t.player.operations])).not.toMatch(secret);
    expect(t.player.state.effects).toEqual(joined.effects);
    expect(t.table.state.effects).toEqual((await joinEncounter(t.table.socket, t.encounterId)).effects);
  };
  const effects = async () => (await t.stored()).effects!;
  await t.accept(t.creatureCast("rush", { rows: [t.row(ORIN)], effect: { kind: "own" } }), t.table);
  expect(JSON.stringify(await effects())).toMatch(secret);
  await same();
  expect(t.player.state.effects!.applications).toMatchObject([{ snapshot: { name: "rush" }, recipients: [{ instanceId: ORIN }] }]);
  // The spell ends and its caster leaves. The notice of the end stays, and an Undo brings it back with nobody left to ask who made it.
  await t.send({ type: "effect", values: { type: "endConcentration", instanceId: CAPTAIN } });
  const [{ operationId: ending }] = await t.entries(t.gm);
  const notice = { applications: [], followUps: [{ source: CAPTAIN, instanceIds: [ORIN], active: { byCreature: true } }] };
  expect(await effects()).toMatchObject(notice);
  await same();
  await t.send({ type: "removeEntity", values: { instanceId: CAPTAIN } });
  const [{ operationId: leaving }] = await t.entries(t.gm);
  await t.send({ type: "effect", values: { type: "followed", followUpId: (await effects()).followUps![0].id } });
  const [{ operationId: done }] = await t.entries(t.gm);
  expect((await effects()).followUps).toBeUndefined();
  await same();
  expect(await t.undo(done, true)).toBe(true);
  expect(await effects()).toMatchObject(notice);
  await same();
  expect([await t.undo(leaving, true), await t.undo(ending, true)]).toEqual([true, true]);
  expect(await effects()).toMatchObject({ applications: [{ active: { byCreature: true } }] });
  await same();
});
