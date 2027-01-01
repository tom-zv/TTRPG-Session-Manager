import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import type { Socket } from "socket.io-client";
import { expect, onTestFinished, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterJoinAck } from "shared/sockets/encounters/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool } from "src/db.js";
import { addEntity, removeEntity } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

async function table() {
  const world = await createCompendium();
  const { gm, player, campaign, send } = world;
  const other = await createPlayer();
  await createCampaign(gm.user, { members: [other.user] });
  const hidden = async (name: string) => {
    const { templateId } = await world.createEntity(name);
    await send("put", `/entities/${templateId}/visibility`, { scope: "library", hidden: true }).expect(200);
    return templateId;
  };
  const server = await startSocketServer();
  const [gmSocket, playerSocket] = [await server.connect("/encounter", gm.token), await server.connect("/encounter", player.token)];
  const fight = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Ambush", gm_notes: [],
  }, gm.user);
  const join = (socket: Socket) => emitWithAck(socket, "encounter:join", { encounterId: fight }) as Promise<EncounterJoinAck>;
  const act = async (event: DnD5eEncounterEvent) => expect(await emitWithAck(gmSocket, "encounter:request", {
    encounterId: fight, requestId: randomUUID(), requestedEvents: [event],
  })).toEqual({ success: true });
  /** What a player's client asks for: each template the joined state names. */
  const boardIds = async () => {
    const answer = await join(playerSocket);
    if (!answer.success) throw new Error(answer.error);
    return [...new Set((answer.encounterState as { entityStates: { templateId: number }[] }).entityStates.map(member => member.templateId))];
  };
  const read = async (entityIds: number[], token = player.token) =>
    ((await send("post", "/entities/batch", { entityIds }, token).expect(200)).body as { entities: DnD5eEntityDetails[] })
      .entities.map(entity => entity.templateId).sort((a, b) => a - b);
  expect(await join(gmSocket)).toMatchObject({ success: true });
  return { ...world, other, hidden, fight, join, act, boardIds, read, gmSocket, playerSocket };
}

test("a player reads hidden creatures of the current board, also one just added, and of no other", async () => {
  const t = await table();
  const [boss, late, elsewhere] = [await t.hidden("Boss"), await t.hidden("Late guest"), await t.hidden("Next week's boss")];
  const all = [boss, late, elsewhere];
  await t.act(addEntity(boss));

  // Still in setup: the board is the GM's alone.
  expect(await t.join(t.playerSocket)).toMatchObject({ success: false });
  expect(await t.read(all)).toEqual([]);
  expect(await t.read(all, t.gm.token)).toEqual(all);

  await t.act({ type: "startCombat", values: {} });
  expect(await t.read(await t.boardIds())).toEqual([boss]);
  expect(await t.read(all)).toEqual([boss]);
  expect(await t.read(all, t.other.token)).toEqual([]);

  // Asked for as soon as the operation names it.
  const arrived = waitForEvent(t.playerSocket, "encounter:operation").then(() => t.read(all));
  await t.act(addEntity(late));
  expect(await arrived).toEqual([boss, late]);

  await t.act(removeEntity(1));
  expect(await t.read(all)).toEqual([boss]);
  await t.act(await reviewed(t.fight, "resetEncounter"));
  expect(await t.read(all)).toEqual([]);
});

test.each(["with", "before"])("an ended fight %s membership rows still opens for its players, until they leave the campaign", async when => {
  const t = await table();
  const boss = await t.hidden("Boss"), next = await t.hidden("Next week's boss");
  await t.act(addEntity(boss));
  await t.act({ type: "startCombat", values: {} });
  await t.act(await reviewed(t.fight, "endCombat"));
  // Another fight has replaced it, and one from before the table was added has no rows.
  await corePool.execute("DELETE FROM core.campaign_current_encounters WHERE encounter_id = ?", [t.fight]);
  if (when === "before") await corePool.execute("DELETE FROM core.encounter_entities WHERE encounter_id = ?", [t.fight]);

  expect(await t.read(await t.boardIds())).toEqual([boss]);
  expect(await t.read([boss, next])).toEqual([boss]);
  expect(await t.read([boss], t.other.token)).toEqual([]);
  // Nothing protects a creature without a row from deletion. The old fight still shows it.
  await t.send("delete", `/entities/${boss}`).expect(when === "before" ? 200 : 409);
  expect(await t.read([boss])).toEqual([boss]);

  await asToken(createHttpAgent().delete(`/api/campaigns/${t.campaign.id}/members/${t.player.user.id}`), t.gm.token).expect(204);
  expect(await t.read([boss])).toEqual([]);
});

test("a creature a player runs is theirs to read off the board, until it is deleted", async () => {
  const t = await table();
  const wolf = await t.hidden("Wolf");
  expect(await t.read([wolf])).toEqual([]);
  await t.send("put", `/entities/${wolf}/controllers`, { userIds: [t.player.user.id] }).expect(200);
  expect(await t.read([wolf])).toEqual([wolf]);
  await t.send("delete", `/entities/${wolf}`).expect(200);
  expect(await t.read([wolf])).toEqual([]);
});

test("asking for a creature on no board reads no saved state of fights whose rows are complete", async () => {
  const t = await table();
  const boss = await t.hidden("Boss"), next = await t.hidden("Next week's boss");
  await t.act(addEntity(boss));
  await t.act({ type: "startCombat", values: {} });
  const statesRead = async () => Number((await corePool.query<RowDataPacket[]>(
    `SELECT COUNT_FETCH AS fetched FROM performance_schema.table_io_waits_summary_by_table
     WHERE OBJECT_SCHEMA = 'dnd5e' AND OBJECT_NAME = 'encounter_snapshots'`))[0][0].fetched);
  // The test servers start with the instruments off. Tables opened after this are counted.
  const count = (enabled: "YES" | "NO") => corePool.query(
    "UPDATE performance_schema.setup_instruments SET ENABLED = ? WHERE NAME = 'wait/io/table/sql/handler'", [enabled]);
  await count("YES");
  onTestFinished(async () => { await count("NO"); });
  await corePool.query("FLUSH TABLES");
  const before = await statesRead();
  expect(await t.read([next])).toEqual([]);
  expect(await statesRead()).toBe(before);
  // The count does move when a state is read.
  expect(await t.read([boss])).toEqual([boss]);
  expect(await statesRead()).toBeGreaterThan(before);
});
