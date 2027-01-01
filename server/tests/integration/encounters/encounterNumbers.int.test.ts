import { knight } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { pcChangeMark } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { expect, test, vi } from "vitest";
import type { EncounterNumbers } from "shared/DTO/encounterNumbers.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import type { ArmorAdd, StatChange } from "shared/domain/dnd5e/statChange.js";
import encounterService from "src/api/encounters/encounterService.js";
import { addEntity, removeEntity } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createCompendium } from "../../support/compendium.js";
import { createPlayer } from "../../support/factories.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { startSocketServer, waitForEvent } from "../../support/socket.js";

/** Lin (0) of the player, Orin (1) of nobody at the table, and a Skulk (2), in a running fight. */
async function table(charisma = 10) {
  const { gm, player, campaign, send, createEntity, createItem, joinParty } = await createCompendium();
  const scope = `?campaignId=${campaign.id}`;
  const stranger = await createPlayer();
  const member = async (name: string) => {
    const id = (await createEntity(name, { role: "pc", abilityScores: { str: 10, dex: 12, con: 12, int: 10, wis: 10, cha: name === "Orin" ? charisma : 10 } })).templateId;
    await joinParty(id);
    return id;
  };
  const lin = await member("Lin"), orin = await member("Orin");
  await send("put", `/entities/${lin}/controllers`, { userIds: [player.user.id] }).expect(200);
  const skulk = (await createEntity("Skulk")).templateId;
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Ford", gm_notes: [],
  }, gm.user);
  const server = await startSocketServer();
  const board = await scriptedEncounterClient(await server.connect("/encounter", gm.token), id, "GM");
  await board.send([addEntity(lin), addEntity(orin), addEntity(skulk), { type: "startCombat", values: {} }]);
  const mine = await scriptedEncounterClient(await server.connect("/encounter", player.token), id, "player");
  const numbers = async (token = player.token) =>
    ((await send("get", `/encounters/${id}/numbers${scope}`, undefined, token).expect(200)).body as EncounterNumbers).members;
  const totals = async (token?: string) => (await numbers(token)).map(row => [row.instanceId, row.ac]);
  const sheet = async () => (await send("get", `/entities/${lin}/pc-sheet${scope}`, undefined, player.token).expect(200)).body as PcSheet;
  const give = (name: string, target: number, change: StatChange, source?: number) => board.send({ type: "effect", values: {
    type: "apply", source: source ?? "manual", targets: [{ instanceId: target }], preset: { name, changes: [change] },
  } });
  const undo = async (version = board.state.version) => {
    const { entries } = (await send("get", `/encounters/${id}/history`).expect(200)).body as EncounterHistory;
    const correction = entries.find(row => row.version === version)?.correction;
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    await board.send({ type: "history", values: correction.preview });
  };
  return { gm, stranger, send, id, scope, lin, orin, createItem, createEntity, board, mine, numbers, totals, sheet, give, undo };
}

test("a player reads every character's total, but what it is made of for their own alone", async () => {
  const { gm, stranger, send, id, scope, numbers } = await table();
  expect((await numbers()).map(row => [row.instanceId, row.ac, row.card?.total])).toEqual([[0, 12, 12], [1, 12, undefined]]);
  expect((await numbers(gm.token)).map(row => [row.instanceId, row.card?.total])).toEqual([[0, 12], [1, 12]]);
  await send("get", `/encounters/${id}/numbers${scope}`, undefined, stranger.token).expect(({ status }) => expect(status).toBeGreaterThanOrEqual(400));
});

test("an effect on the board counts on the board and on the sheet alike", async () => {
  const { mine, totals, sheet, give, undo } = await table();
  const changed = waitForEvent(mine.socket, "encounter:numbersChanged");
  await give("Shield of Faith", 0, { kind: "add", to: "ac", amount: 2 });
  await changed;
  expect(await totals()).toEqual([[0, 14], [1, 12]]);
  const { ac } = (await sheet()).calculated;
  expect(ac.total).toBe(14);
  expect(ac.card.counts.map(row => row.source)).toEqual(["Shield of Faith"]);
  await undo();
  expect(await totals()).toEqual([[0, 12], [1, 12]]);
  expect((await sheet()).calculated.ac.total).toBe(12);
});

test("the sheet knows what is on the character and what it put on others, and loses the latter with a target that is hidden", async () => {
  const { board, sheet, give } = await table();
  await give("Bless", 0, { kind: "add", to: "attack", amount: { count: 1, sides: 4 } });
  await give("Hex", 2, { kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "necrotic", of: "caster" }, 0);
  const hits = async () => (await sheet()).calculated.hits.map(({ source, on }) => [source, on?.name]);
  expect(await hits()).toEqual([["Bless", undefined], ["Hex", "Skulk"]]);
  await board.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  expect(await hits()).toEqual([["Bless", undefined]]);
});

test("hiding one of three copies numbers the others anew, and the sheet that names one of them is told", async () => {
  const { board, mine, createEntity, sheet, give } = await table();
  const goblin = (await createEntity("Goblin")).templateId;
  await board.send([addEntity(goblin), addEntity(goblin), addEntity(goblin)]);
  await give("Hex", 4, { kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "necrotic", of: "caster" }, 0);
  const on = async () => (await sheet()).calculated.hits.map(row => row.on?.name);
  expect(await on()).toEqual(["Goblin 2"]);
  const changed = waitForEvent(mine.socket, "encounter:numbersChanged");
  await board.send({ type: "setHidden", values: { targetId: 3, hidden: true } });
  await changed;
  expect(await on()).toEqual(["Goblin 1"]);
});

test("armor put on in the sheet tells the whole table, and its number follows", async () => {
  const { gm, board, send, scope, lin, sheet, totals, createItem } = await table();
  const { build, revisions } = await sheet();
  await send("put", `/entities/${lin}/pc-sheet/build${scope}`, { expectedRevision: revisions.build, build: { ...build, armor: { ...build.armor, manual: null } } }).expect(200);
  const before = (await totals())[0][1];
  const changed = waitForEvent(board.socket, "encounter:numbersChanged");
  const shield = await createItem("Oak Shield", { category: "shield", details: { effects: [{ kind: "add", to: "ac", amount: 2 }] } });
  await send("put", `/entities/${lin}/inventory${scope}`, { items: [{ name: "Shield", quantity: 1, equipped: true, itemId: shield.id }] }).expect(200);
  await changed;
  expect((await totals(gm.token))[0][1]).toBe(before + 2);
});

test("a hidden creature's name stays out of the reason that a player reads", async () => {
  const { gm, board, numbers, give } = await table();
  await board.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  await give("Skulk's gloom", 0, { kind: "add", to: "ac", amount: -2 }, 2);
  const reasons = async (token?: string) => (await numbers(token))[0].card?.counts.map(row => row.source);
  expect(JSON.stringify(await numbers())).not.toContain("Skulk");
  expect(await reasons()).toHaveLength(1);
  expect(await reasons(gm.token)).toEqual(["Skulk's gloom"]);
});

test("neither a condition nor a prompt names a hidden or a disguised source, on the board and in the sheet", async () => {
  const { gm, board, mine, numbers, sheet, give } = await table();
  await give("Gloom", 0, { kind: "add", to: "ac", amount: { ask: "the Skulk's die" }, when: "against the Skulk" }, 2);
  const when = async (token?: string) => (await numbers(token))[0].card?.calls.map(row => row.when);
  expect(await when()).toEqual(["plus the Skulk's die, against the Skulk"]);
  const edits: [boolean, () => Promise<unknown>][] = [
    [false, () => board.send({ type: "setHidden", values: { targetId: 2, hidden: true } })],
    [true, () => board.send({ type: "setHidden", values: { targetId: 2, hidden: false } })],
    [false, () => board.send({ type: "roster", values: { expectedVersion: board.state.version, command: { type: "identity", instanceId: 2, name: "A shape", disguised: true } } })],
  ];
  for (const [open, edit] of edits) {
    // What the player has read is no longer right, so their board is told.
    const changed = waitForEvent(mine.socket, "encounter:numbersChanged");
    await edit();
    await changed;
    expect(await when()).toEqual([open ? "plus the Skulk's die, against the Skulk" : "plus the creature's die, against the creature"]);
    const { calculated, context } = await sheet();
    expect(JSON.stringify([calculated.ac.card, context.authority]).includes("Skulk")).toBe(open);
  }
  expect(await when(gm.token)).toEqual(["plus the Skulk's die, against the Skulk"]);
});

test("a source that left the board stays unnamed while its effect is kept by hand, for the GM it keeps its name, and Undo brings it back", async () => {
  const { gm, board, mine, numbers, sheet, give, undo } = await table();
  await board.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  await give("Gloom", 0, { kind: "add", to: "ac", amount: { ask: "the Skulk's die" }, when: "against the Skulk" }, 2);
  const [{ id: applicationId, revision }] = board.state.effects!.applications;
  await board.send({ type: "effect", values: { type: "edit", applicationId, revision, source: "manual" } });
  await board.send(removeEntity(2));
  expect(board.state.formerNames).toEqual({ 2: "Skulk" });
  await vi.waitFor(() => expect(mine.state.formerNames).toEqual({ 2: "Skulk" }));
  const when = async (token?: string) => (await numbers(token))[0].card?.calls.map(row => row.when);
  expect(await when()).toEqual(["plus the creature's die, against the creature"]);
  expect(await when(gm.token)).toEqual(["plus the Skulk's die, against the Skulk"]);
  const { calculated, context } = await sheet();
  expect(JSON.stringify([calculated.ac.card, context.authority])).not.toContain("Skulk");
  await undo();
  expect(board.state.entityStates.map(row => row.instanceId)).toContain(2);
  expect(await when()).toEqual(["plus the creature's die, against the creature"]);

  // It leaves with no effect of its own on the board, and then only the end of the effect is undone.
  await board.send({ type: "effect", values: { type: "remove", applicationId, revision: board.state.effects!.applications[0].revision } });
  const ended = board.state.version;
  await board.send(removeEntity(2));
  await undo(ended);
  expect(board.state.entityStates.map(row => row.instanceId)).not.toContain(2);
  expect(await when()).toEqual(["plus the creature's die, against the creature"]);
  expect(await when(gm.token)).toEqual(["plus the Skulk's die, against the Skulk"]);
});

test("hiding a source breaks no read, whatever its text becomes: too long for a row, or the same as another's", async () => {
  const { board, numbers, sheet } = await table();
  const long = "against the Skulk ".padEnd(100, "x");
  await board.send({ type: "effect", values: { type: "apply", source: 2, targets: [{ instanceId: 0 }], preset: { name: "Gloom", changes: [
    { kind: "add", to: "ac", amount: 1, when: long }, { kind: "add", to: "ac", amount: 1, when: "against the Skulk" }, { kind: "add", to: "ac", amount: 1, when: "against the creature" },
  ] } } });
  await board.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  const calls = [long.replace("Skulk", "creature"), "against the creature", "against the creature"].map(when => ({ source: "Gloom", amount: 1, when }));
  expect((await numbers())[0].card?.calls).toEqual(calls);
  expect((await sheet()).calculated.ac.card.calls).toEqual(calls);
});

test("a revealed creature is named although it keeps its label, and one disguised under its own name is not", async () => {
  const { board, numbers, give } = await table();
  await give("Skulk's gloom", 0, { kind: "add", to: "ac", amount: 1, when: "against the Skulk" }, 2);
  const identity = (edit: object) => board.send({ type: "roster", values: { expectedVersion: board.state.version, command: { type: "identity", instanceId: 2, ...edit } } });
  const read = async () => (await numbers())[0].card?.calls.map(({ source, when }) => [source, when]);
  await identity({ name: "A shape", disguised: true });
  expect(await read()).toEqual([["Something", "against the creature"]]);
  await identity({ disguised: false });
  expect(board.state.entityStates[2].displayName).toBe("A shape");
  expect(await read()).toEqual([["Skulk's gloom", "against the Skulk"]]);
});

test("a total typed on a second copy of a character reaches the players when it is set, cleared and undone", async () => {
  const { lin, board, mine, totals, undo } = await table();
  await board.send(addEntity(lin));
  const told = async (change: () => Promise<unknown>) => {
    const changed = waitForEvent(mine.socket, "encounter:numbersChanged");
    await change();
    await changed;
    return (await totals()).find(([id]) => id === 3);
  };
  expect(await told(() => board.send({ type: "setArmorClass", values: { targetId: 3, ac: 22 } }))).toEqual([3, 22]);
  expect(await told(() => board.send({ type: "setArmorClass", values: { targetId: 3, ac: null } }))).toEqual([3, 12]);
  expect(await told(undo)).toEqual([3, 22]);
});

test("an Armor Class typed for this fight stays under every effect, is undone alone, and is over with the fight", async () => {
  const { gm, id, board, mine, numbers, totals, sheet, give, undo } = await table();
  await board.send({ type: "setArmorClass", values: { targetId: 0, ac: 19 } });
  await give("Shield", 0, { kind: "add", to: "ac", amount: 5 });
  expect((await numbers())[0]).toMatchObject({ ac: 19, card: { total: 19, typed: 19, calculated: 17 } });
  expect((await sheet()).calculated.ac.total).toBe(19);
  await undo();
  expect((await numbers())[0]).toMatchObject({ ac: 19, card: { calculated: 12 } });

  await board.send({ type: "setArmorClass", values: { targetId: 0, ac: null } });
  expect(await totals()).toEqual([[0, 12], [1, 12]]);
  await undo();
  expect((await totals(gm.token))[0]).toEqual([0, 19]);
  await board.send(await reviewed(id, "endCombat"));
  expect((await sheet()).calculated.ac.total).toBe(12);

  // A player reads no creature's Armor Class, typed or not.
  expect(mine.state.version).toBe(board.state.version);
  expect(JSON.stringify(mine.state)).not.toContain("typedAc");
});

test("what the GM types on a creature never reaches a player, not by its Undo either", async () => {
  const { board, mine, undo } = await table();
  const sent: unknown[] = [];
  mine.socket.onAny((...message) => sent.push(message));
  await board.send({ type: "setArmorClass", values: { targetId: 2, ac: 77 } });
  expect(board.state.entityStates[2].typedAc).toBe(77);
  await undo();
  expect(board.state.entityStates[2].typedAc).toBeUndefined();
  await vi.waitFor(() => expect(mine.state.version).toBe(board.state.version));
  expect(sent.length).toBeGreaterThan(0);
  expect(JSON.stringify(sent)).not.toMatch(/typedAc|setArmorClass/);
});

test("Aid lives on the board, shows in the sheet, is undone whole, and the fight takes home the own maximum alone", async () => {
  const { id, scope, lin, send, board, mine, sheet, give, undo } = await table();
  const hp = () => { const { currentHp, maxHp } = board.state.entityStates[0]; return [currentHp, maxHp]; };
  const shown = async () => { const { currentHp, fullHp } = (await sheet()).vitals; return [currentHp, fullHp]; };
  const [, own] = hp();
  await board.send({ type: "setCurrentHp", values: { targetId: 0, hp: 2 } });
  const aid: StatChange = { kind: "add", to: "hpMax", amount: 5, current: true };
  await give("Aid", 0, aid, 2);
  // The state holds the own maximum and never the one in use.
  expect(hp()).toEqual([7, own]);
  expect(await shown()).toEqual([7, own + 5]);
  expect((await sheet()).vitals.hpCard?.counts).toEqual([{ source: "Aid", amount: 5 }]);
  await undo();
  expect(hp()).toEqual([2, own]);
  expect(await shown()).toEqual([2, own]);

  await give("Aid", 0, aid, 2);
  await board.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  await give("Skulk's vigor", 0, { ...aid, amount: 3 }, 2);
  const read = (await sheet()).vitals;
  expect(read.fullHp).toBe(own + 8);
  expect(JSON.stringify(read)).not.toContain("Skulk");

  await board.send({ type: "setCurrentHp", values: { targetId: 0, hp: own + 8 } });
  await board.send({ type: "setMaxHp", values: { targetId: 0, hp: own - 1 } });
  expect(hp()).toEqual([own + 7, own - 1]);
  await undo();
  expect(hp()).toEqual([own + 8, own]);
  await board.send({ type: "setMaxHp", values: { targetId: 0, hp: own - 1 } });
  await expect(mine.send({ type: "setMaxHp", values: { targetId: 0, hp: own } })).rejects.toThrow();

  const { sheets } = (await send("get", `/encounters/${id}/lifecycle${scope}&action=endCombat`).expect(200)).body as LifecycleReview;
  expect(sheets.find(row => row.entityId === lin)).toMatchObject({
    stored: { maxHp: own }, live: { currentHp: own - 1, maxHp: own - 1 }, board: { currentHp: own + 7, fullHp: own + 7 },
  });
  await board.send(await reviewed(id, "endCombat"));
  expect(await shown()).toEqual([own - 1, own - 1]);
  expect((await sheet()).vitals.hpCard).toBeUndefined();
});

test("a nearby Paladin grants a choice, once per bearer, only while able and in sight", async () => {
  const { gm, board, numbers, sheet, orin, undo } = await table();
  await withTransaction(dnd5ePool, db => storePcBuild(db, orin, knight().build, 1));
  const calls = async () => (await sheet()).calculated.saves.wis.card.calls;
  expect(await calls()).toMatchObject([{ when: "within 10 ft of Orin", amount: 1 }]);
  const player = await numbers();
  expect(player[0].rolls?.saves.wis?.calls).toEqual(await calls());
  expect(player[1].rolls).toBeUndefined();
  const all = await numbers(gm.token);
  expect(all[1].rolls?.saves.wis?.calls).toEqual([]);
  expect(all[1].rolls?.saves.wis?.counts).toMatchObject([{ amount: 1 }]);
  await board.send({ type: "setCurrentHp", values: { targetId: 1, hp: 0 } });
  expect(await calls()).toEqual([]);
  await undo();
  expect(await calls()).toHaveLength(1);
  await board.send({ type: "setHidden", values: { targetId: 1, hidden: true } });
  expect(await calls()).toEqual([]);
});

test("what runs asks those nearby for the number of its bearer, in the same words on the board and on the sheet", async () => {
  const { gm, numbers, sheet, give, orin } = await table(16);
  const build = { ...knight().build, armor: { ...knight().build.armor, manual: null } }, own: ArmorAdd = { kind: "add", to: "ac", amount: 2, reach: 10 };
  build.features = [{ id: "ward" as PcFeature["id"], name: "Warding", category: "feat", choices: [], paragraphs: [], source: { name: "Warding", catalogId: 99, applied: [pcChangeMark(own)] } }];
  await withTransaction(dnd5ePool, db => storePcBuild(db, orin, build, 1));
  // A lasting one is for its bearer alone.
  const [lin, bearer] = (await numbers(gm.token)).map(entry => entry.card);
  expect([lin!.calls, bearer!.counts]).toEqual([[], [{ source: "Warding", amount: 2 }]]);

  const when = (sign: string, number: string, name: string) => `${sign} ${number} of ${name}, within 10 ft of ${name}`;
  await give("Gloom", 2, { ...own, amount: { of: "proficiency" } });
  await give("Glow", 1, { kind: "add", to: "save", amount: { of: "cha" }, reach: 10 });
  const board = (await numbers(gm.token))[0], { calculated } = await sheet();
  expect(board.card!.calls).toEqual([{ source: "Gloom (Skulk)", when: when("plus", "Proficiency Bonus", "Skulk") }]);
  expect(calculated.ac.card.calls).toEqual(board.card!.calls);
  expect(board.rolls!.saves.wis!.calls).toMatchObject([{ source: "Glow (Orin)", when: when("+", "Charisma modifier", "Orin") }]);
  expect(calculated.saves.wis.card.calls).toEqual(board.rolls!.saves.wis!.calls);
});

test("the GM alone reads which copy of a character the sheet belongs to", async () => {
  const { gm, lin, board, numbers } = await table();
  await board.send(addEntity(lin));
  const bound = async (token?: string) => (await numbers(token)).filter(row => row.bound).map(row => row.instanceId);
  expect((await numbers(gm.token)).map(row => row.instanceId)).toEqual([0, 1, 3]);
  expect(await bound(gm.token)).toEqual([0, 1]);
  expect(await bound()).toEqual([]);
});

test("movement totals follow the fight and Undo, with reasons only for the sheet's readers", async () => {
  const { numbers, gm, give, sheet, undo } = await table();
  await give("Longstrider", 0, { kind: "add", to: "speed", amount: 10 });
  await give("Fly", 0, { kind: "gives", to: "speed", mode: "fly", amount: 60, hover: true });
  expect((await sheet()).calculated.speeds).toEqual({ walk: 40, fly: 70 });
  const [mine, other] = await numbers();
  expect(mine.speeds).toEqual({ walk: 40, fly: 70 });
  expect(mine.speedCard?.counts.map(row => row.source)).toContain("Longstrider");
  expect(other.speeds).toEqual({ walk: 30 });
  expect(other.speedCard).toBeUndefined();
  expect((await numbers(gm.token))[1].speedCard).toBeDefined();
  await undo();
  expect((await numbers())[0].speeds).toEqual({ walk: 40 });
});

test("a hidden penalty, Exhaustion and a grapple agree between the board and the live sheet", async () => {
  const { board, give, numbers, sheet, gm, undo } = await table();
  await board.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
  await board.send({ type: "setConditions", values: { targetId: 0, exhaustion: 1, conditions: [] } });
  await give("Skulk's chill", 0, { kind: "times", to: "speed", by: 0.5 }, 2);
  const check = async (feet: number) => {
    const first = (await numbers())[0];
    expect(first.speeds.walk).toBe(feet);
    expect((await sheet()).calculated.speeds).toEqual(first.speeds);
    expect(JSON.stringify(first.speedCard)).not.toContain("Skulk");
  };
  await check(12);
  expect(JSON.stringify((await numbers(gm.token))[0].speedCard)).toContain("Skulk");
  await board.send({ type: "effect", values: {
    type: "apply", source: "manual", targets: [{ instanceId: 0 }], preset: { name: "Hold", conditions: [{ name: "grappled" }] },
  } });
  await check(0);
  await undo();
  await check(12);
});

test("a number the GM types into an effect is on the board and the sheet, follows an edit, and is undone", async () => {
  const { board, totals, sheet, give, undo } = await table();
  const ac = async () => [(await totals())[0][1], (await sheet()).calculated.ac.total];
  const [own] = await ac();
  await give("Tree in between", 0, { kind: "add", to: "ac", amount: 2 });
  expect(await ac()).toEqual([own + 2, own + 2]);
  const { id, revision } = board.state.effects!.applications.at(-1)!;
  await board.send({ type: "effect", values: { type: "edit", applicationId: id, revision, overrides: { changes: [{ kind: "add", to: "ac", amount: 5 }] } } });
  expect(await ac()).toEqual([own + 5, own + 5]);
  await undo();
  expect(await ac()).toEqual([own + 2, own + 2]);
  await board.send({ type: "effect", values: { type: "remove", applicationId: id, revision: board.state.effects!.applications.at(-1)!.revision } });
  expect(await ac()).toEqual([own, own]);
});
