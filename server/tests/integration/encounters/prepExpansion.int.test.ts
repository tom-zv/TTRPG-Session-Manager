import { expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { PrepCommand } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool, withTransaction } from "src/db.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { expandPrep } from "src/services/encounters/dnd5e/prepExpansion.js";
import { PrepActions } from "../../../../client/src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import { createCampaign, createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

async function table() {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Pass", gm_notes: [],
  }, gm.user);
  const imported = await import5eToolsEntities([
    { name: "Scout", source: "MM", dex: 14, hp: { average: 9, formula: "2d6 + 2" } },
    { name: "Guard", source: "MM", dex: 8, hp: { average: 6, formula: "1d8 + special" } },
  ], {});
  const scout = imported.results[0].entityId!;
  const guard = imported.results[1].entityId!;
  const read = async () => rosterState((await snapshots.getSnapshot(id))!);
  const dice: number[] = [];
  const events: DnD5eEncounterEvent[] = [];
  // Exercise expansion and serialized replay before the live executor takes over dispatch.
  async function send(version: number, commands: PrepCommand[]) {
    return withTransaction(corePool, async db => {
      const selection = await lockCampaignAndCurrentEncounter(db, campaign.id);
      const state = (await snapshots.getSnapshot(id, db))!;
      expect(version).toBe(state.version);
      const additions = commands.filter(command => command.type === "add").map(pick => pick.templateId);
      const authority = await PcEncounterAuthority.open(db, campaign.id, selection, state, additions, false);
      const before = structuredClone(state);
      const applied = await expandPrep(db, state, commands, authority, () => {
        if (!dice.length) throw new Error("Unexpected die");
        return dice.shift()!;
      });
      expect(state).toEqual(before);
      events.push(...applied);
      for (const event of applied) DnD5eEventProcessor.applyEvent(state, event);
      state.version++;
      await snapshots.saveSnapshot(id, state, db);
      const copies = new Map<number, number>();
      for (const { templateId } of state.entityStates) copies.set(templateId, (copies.get(templateId) ?? 0) + 1);
      await encounterModel.replaceEncounterEntities(id, copies, db);
      await authority.persist(db, state);
      return true;
    }, "READ COMMITTED");
  }
  return { gm, campaign, scout, guard, read, events, dice, actions: new PrepActions(send), send };
}

test("Mixed reserves keep independent hit dice, one nominated roll and hidden labels through save and replay", async () => {
  const { scout, guard, read, events, dice, actions } = await table();
  const opening = await read();
  dice.push(1, 2, 5, 6, 13);
  await actions.add(opening.version, [
    { templateId: scout, quantity: 2, hp: "roll", hidden: true, inReserve: true, initiative: "roll",
      group: { kind: "new", name: "Patrol", rollerIndex: 2 } },
    { templateId: guard, hp: 17, displayName: "Captain", privateLabel: "Decoy", affiliation: "ally",
      inReserve: true, group: { kind: "same", pickIndex: 0 } },
    { templateId: scout, initiative: 0 },
  ]);
  const saved = await read();
  expect(dice).toEqual([]);
  expect(saved.entityStates).toMatchObject([
    { instanceId: 0, copyNumber: 1, maxHp: 5, currentHp: 5, hidden: true, inReserve: true, initiative: 12 },
    { instanceId: 1, copyNumber: 2, maxHp: 13, currentHp: 13, hidden: true, inReserve: true, initiative: 12 },
    { displayName: "Captain", privateLabel: "Decoy", affiliation: "ally", maxHp: 17, currentHp: 17, initiative: 12 },
    { copyNumber: 3, maxHp: 9, initiative: 0, initiativeEntered: true },
  ]);
  expect(saved.initiativeOrder).toEqual([3]);
  expect(await encounterModel.getEncounterIdsUsingEntity(guard)).toEqual([opening.id]);
  expect(saved.roster.groups).toMatchObject([{ memberIds: [0, 1, 2], rollerId: 2, initiative: 12 }]);
  for (const event of JSON.parse(JSON.stringify(events)) as DnD5eEncounterEvent[]) {
    expect(event.type).toBe("rosterChange");
    DnD5eEventProcessor.applyEvent(opening, event);
  }
  expect({ ...opening, version: saved.version }).toEqual(saved);
  await actions.add(saved.version, [{ templateId: guard, inReserve: true,
    group: { kind: "existing", groupId: saved.roster.groups[0].id } }]);
  expect((await read()).entityStates.at(-1)).toMatchObject({ instanceId: 4, initiative: 12, inReserve: true });
});

test("Missing rolls skip entered zero and PC slots, and a turn a PC shares refuses a deliberate reroll", async () => {
  const { gm, campaign, scout, guard, read, dice, actions, send } = await table();
  const http = createHttpAgent();
  const other = await createCampaign(gm.user);
  const created = await asToken(http.post(`/api/dnd5e/entities?campaignId=${other.id}`), gm.token)
    .send({ data: { name: "Elara", role: "pc", hp: 14 }, placement: { campaignIds: [other.id], hidden: false } }).expect(201);
  const pc = (created.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const path = `/api/dnd5e/entities/${pc}/pc-sheet`;
  const query = `?campaignId=${other.id}`;
  const sheet = (await asToken(http.get(path + query), gm.token).expect(200)).body as PcSheet;
  await asToken(http.post(path + "/commands" + query), gm.token)
    .send({ kind: "setHp", hp: 4, expected: sheet.revisions }).expect(200);
  const party = `/api/campaigns/${campaign.id}/party/${pc}`;
  await asToken(http.put(party), gm.token).expect(200);
  await actions.add((await read()).version, [
    { templateId: pc, group: { kind: "new", name: "Escort", rollerIndex: 1 } },
    { templateId: guard, group: { kind: "same", pickIndex: 0 } },
    { templateId: scout, initiative: 0 },
    { templateId: scout, quantity: 2, group: { kind: "new", name: "Lookouts" } },
    { templateId: guard, inReserve: true },
  ]);
  const opening = await read();
  expect(opening.entityStates[0]).toMatchObject({ maxHp: 14, currentHp: 4, affiliation: "party" });
  dice.push(6, 1);
  await actions.rollMissing(opening);
  const filled = await read();
  expect(filled.entityStates.map(row => row.initiativeEntered ? row.initiative : null)).toEqual([null, null, 0, 8, 8, 0]);
  expect(dice).toEqual([]);
  for (const member of [0, 1]) await expect(actions.reroll(filled.version, member)).rejects.toThrow(/player character/i);
  dice.push(11);
  await actions.reroll(filled.version, 3);
  const saved = await read();
  expect(saved.entityStates.map(row => row.initiativeEntered ? row.initiative : null)).toEqual([null, null, 0, 13, 13, 0]);
  await expect(send(saved.version, [
    { type: "initiative", instanceId: 2, initiative: null, roll: "missing" },
  ])).rejects.toThrow(/no missing/i);
  await expect(send(saved.version, [
    { type: "initiative", instanceId: 3, initiative: null, roll: "missing" },
    { type: "initiative", instanceId: 4, initiative: null, roll: "missing" },
  ])).rejects.toThrow(/distinct/i);
  await expect(actions.add(saved.version, [{ templateId: pc, hp: 20 }])).rejects.toThrow(/already in this encounter/i);
  await asToken(http.delete(party), gm.token).expect(204);
  await expect(actions.add(saved.version, [{ templateId: scout }, { templateId: pc }])).rejects.toThrow(/unavailable/i);
  expect(await read()).toEqual(saved);

  // Off the party list, Elara is still a player on this board: nobody rolls her blank turn, and the other blanks do roll.
  await actions.add(saved.version, [{ templateId: scout }]);
  dice.push(9);
  await actions.rollMissing(await read());
  const rolled = await read();
  expect(rolled.entityStates.map(row => row.initiativeEntered ? row.initiative : null)).toEqual([null, null, 0, 13, 13, 0, 11]);

  // Her entered 0 outranks a second player who arrives without a result.
  await withTransaction(corePool, async db => {
    const at = (await snapshots.getSnapshot(rolled.id, db))!;
    DnD5eEventProcessor.applyEvent(at, { type: "rosterChange", values: { type: "initiative", instanceId: 0, initiative: 0 } });
    at.version++;
    await snapshots.saveSnapshot(rolled.id, at, db);
  });
  const second = await asToken(http.post(`/api/dnd5e/entities?campaignId=${campaign.id}`), gm.token)
    .send({ data: { name: "Mira", role: "pc", hp: 9 }, placement: { campaignIds: [campaign.id], hidden: false } }).expect(201);
  const mira = (second.body as { entity: DnD5eEntityDetails }).entity.templateId;
  await actions.add((await read()).version, [{ templateId: mira, group: { kind: "existing", groupId: rolled.roster.groups[0].id } }]);
  expect((await read()).entityStates.filter(row => [pc, guard, mira].includes(row.templateId)).map(row => row.initiativeEntered && row.initiative))
    .toEqual([0, 0, 0, 0]);
});

test("Every blank position rolls once in one batch: both turns of one creature, either one alone, and a reserve", async () => {
  const { scout, read, dice, actions, send } = await table();
  await actions.add((await read()).version, [{ templateId: scout, quantity: 3 }, { templateId: scout, inReserve: true }]);
  await withTransaction(corePool, async db => {
    const state = (await snapshots.getSnapshot((await read()).id, db))!;
    // 0 has both turns blank, 1 only its second, 2 only its main one. 3 waits in reserve with both blank.
    for (const values of [
      { type: "addTurn", instanceId: 0, initiative: null }, { type: "initiative", instanceId: 1, initiative: 0 },
      { type: "addTurn", instanceId: 1, initiative: null }, { type: "addTurn", instanceId: 2, initiative: 0 },
      { type: "addTurn", instanceId: 3, initiative: null },
    ] as const) DnD5eEventProcessor.applyEvent(state, { type: "rosterChange", values });
    state.version++;
    await snapshots.saveSnapshot(state.id, state, db);
  });
  const scores = async () => {
    const { entityStates, roster } = await read();
    return entityStates.map(({ instanceId, initiative, initiativeEntered }) => {
      const second = roster.extraTurns!.find(turn => turn.instanceId === instanceId)!;
      return [initiativeEntered ? initiative : null, second.initiativeEntered ? second.initiative : null];
    });
  };
  expect(await scores()).toEqual([[null, null], [0, null], [null, 0], [null, null]]);
  // One d20 per blank position with DEX 14, in roster order. An entered 0 is not blank.
  dice.push(1, 2, 3, 4, 5, 6);
  await actions.rollMissing(await read());
  expect(dice).toEqual([]);
  const filled = await scores();
  expect(filled).toEqual([[3, 4], [0, 5], [6, 0], [7, 8]]);
  const { version } = await read();
  const second = { type: "initiative", instanceId: 0, initiative: null, extra: true } as const;
  await expect(send(version, [{ ...second, roll: "missing" }, { ...second, roll: "missing" }])).rejects.toThrow(/distinct/i);
  dice.push(18);
  await actions.reroll(version, 0, true);
  expect((await scores())[0]).toEqual([3, 20]);
});

test("Rolled totals and added copies are stored with their place in the tie, and an equal reroll keeps the order the GM gave", async () => {
  const { scout, guard, read, events, dice, actions } = await table();
  const order = async () => turnSlots(await read()).map(slot => slot.id);
  // DEX 8 rolls 13 for 12, DEX 14 rolls 10 for the same.
  dice.push(13, 10);
  await actions.add((await read()).version, [{ templateId: guard, initiative: "roll" }, { templateId: scout, initiative: "roll" }]);
  expect(await order()).toEqual(["actor:1", "actor:0"]);
  await actions.add((await read()).version, [{ templateId: guard }, { templateId: scout }]);
  dice.push(13, 10);
  await actions.rollMissing(await read());
  expect(await order()).toEqual(["actor:1", "actor:3", "actor:0", "actor:2"]);
  const opening = await read();
  await withTransaction(corePool, async db => {
    DnD5eEventProcessor.applyEvent(opening, { type: "rosterChange", values: { type: "order", positions: ["actor:0", "actor:1", "actor:3", "actor:2"] } });
    opening.version++;
    await snapshots.saveSnapshot(opening.id, opening, db);
  });
  events.length = 0;
  dice.push(10);
  await actions.reroll(opening.version, 1);
  expect([await order(), events.length]).toEqual([["actor:0", "actor:1", "actor:3", "actor:2"], 1]);
});

test("A bad later pick, forged identity or excessive total cannot leave a partial roster", async () => {
  const { scout, guard, read, actions, send } = await table();
  const state = await read();
  const first = { templateId: scout, quantity: 2, group: { kind: "new", name: "Pair" } } as const;
  await expect(actions.add(state.version, [first, { templateId: guard, hp: "roll" }])).rejects.toThrow(/formula/i);
  await expect(actions.add(state.version, [first, { templateId: guard, group: { kind: "existing", groupId: 1 } }]))
    .rejects.toThrow(/group/i);
  await expect(actions.add(state.version, [first, { templateId: guard, inReserve: true, group: { kind: "same", pickIndex: 0 } }]))
    .rejects.toThrow(/roster/i);
  await expect(actions.add(state.version, [first, { templateId: guard, quantity: 99 }])).rejects.toThrow(/100/);
  const forged = { type: "add", templateId: scout, instanceId: 88 } as const;
  await expect(send(state.version, [forged])).rejects.toThrow(/invalid/i);
  expect(await read()).toEqual(state);
  expect(await encounterModel.getEncounterIdsUsingEntity(scout)).toEqual([]);
});
