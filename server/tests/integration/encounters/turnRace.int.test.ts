import { reviewed } from "../../fixtures/lifecycle.js";
import { expect, test } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { addEntity, damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

async function sharedTurn() {
  const host = await createGm();
  const player = await createPlayer();
  const other = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [player.user, other.user] });
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Pass", gm_notes: [],
  }, host.user);
  const http = createHttpAgent();
  const control = (id: number, userIds: number[]) =>
    asToken(http.put(`/api/dnd5e/entities/${id}/controllers`), host.token).send({ userIds }).expect(200);
  async function actor(name: string) {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    const id = (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
    await control(id, [player.user.id]);
    return id;
  }
  const lead = await actor("Leader");
  const second = await actor("Scout");
  const server = await startSocketServer();
  const join = async (account: typeof host) =>
    scriptedEncounterClient(await server.connect("/encounter", account.token), encounterId, account.user.username);
  const gm = await join(host);
  const roster = (command: RosterRequest): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  await gm.send([addEntity(lead), addEntity(second)]);
  await gm.send([roster({ type: "group", memberIds: [0, 1], name: "Scouts", rollerId: 0 }),
    roster({ type: "edit", instanceId: 1, affiliation: "party" })]);
  await gm.send({ type: "startCombat", values: {} });
  const member = await join(player);
  const spectator = await join(other);
  const path = `/api/dnd5e/encounters/${encounterId}`;
  const history = async (account = host) =>
    (await asToken(http.get(path + "/history"), account.token).expect(200)).body as EncounterHistory;
  const stats = async () => (await asToken(http.get(path + "/stats"), host.token).expect(200)).body as EncounterCombatStats;
  const rewind = async (id: string) => (await asToken(http.get(`${path}/history/${id}/rewind-preview`), host.token)
    .expect(200)).body as RewindPreview;
  const stored = async () => (await snapshots.getSnapshot(encounterId))!;
  const run = (await history(player)).runId!;
  async function grant() {
    const response = await asToken(http.post("/api/dnd5e/entities/batch"), player.token)
      .send({ entityIds: [lead, second] }).expect(200);
    const { entities } = response.body as { entities: DnD5eEntityDetails[] };
    const controllers = [lead, second].map(id => {
      const template = entities.find(entity => entity.templateId === id)!;
      return { controllerUserIds: template.controllerUserIds!.sort((a, b) => a - b), controllerRevision: template.controllerRevision! };
    });
    return turnRequest(gm.state, run, controllers);
  }
  const submit = (client: typeof gm, ...events: DnD5eEncounterEvent[]) =>
    emitWithAck(client.socket, "encounter:request", encounterRequest(events, { encounterId, baseVersion: 3 }));
  return { gm, member, spectator, submit, grant, roster, history, stats, rewind, stored, player, other, run,
    changeControl: (ids: number[]) => control(second, ids) };
}

test("GM and controller racing after a hit spend one occurrence, and rewind cannot revive either grant", async () => {
  const { gm, member, spectator, submit, grant, history, stats, rewind, stored } = await sharedTurn();
  const turn = await grant();
  await expect(submit(spectator, turn)).resolves.toMatchObject({ success: false });
  await gm.send(damage(0, 2));
  const results = await Promise.all([submit(gm, turn), submit(member, turn)]);
  expect(results).toEqual(expect.arrayContaining([{ success: true }, expect.objectContaining({ success: false })]));
  await Promise.all([gm.waitForVersion(5), member.waitForVersion(5)]);
  expect(await stored()).toEqual(member.state);
  expect(gm.state).toMatchObject({ version: 5, currentRound: 2, turnGeneration: turn.values.token.turnGeneration + 1 });
  expect(await stats()).toMatchObject({ totalRounds: 2, events: [{ operationVersion: 4, effectiveAmount: 2 }] });
  await member.send(damage(1, 1), 3);
  expect((await stats()).events).toMatchObject([{ operationVersion: 4, roundNum: 1 }, { operationVersion: 6, roundNum: 2 }]);
  const advances = (await history()).entries.filter(entry => entry.summary === "Turn advanced");
  expect(advances).toMatchObject([{ version: 5 }]);
  const review = await rewind(advances[0].operationId);
  if (!review.ok) throw new Error(review.reason);
  await gm.send({ type: "history", values: review.preview });
  const restored = await stored();
  expect(restored).toMatchObject({ currentRound: 1, version: 7 });
  expect(restored.turnGeneration).toBeGreaterThan(turn.values.token.turnGeneration);
  await expect(submit(gm, turn)).resolves.toMatchObject({ success: false });
  await expect(submit(member, turn)).resolves.toMatchObject({ success: false });
  expect(await stored()).toEqual(restored);
});

test.each(["gm", "member"] as const)("Restoring the Scout's controller cannot revive an old %s turn grant", async role => {
  const table = await sharedTurn();
  const { changeControl, grant, history, player, stored, submit } = table;
  const stale = await grant();
  const before = await stored();
  const journal = await history();
  await changeControl([]);
  await changeControl([player.user.id]);

  await expect(submit(table[role], stale)).resolves.toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  expect(await history()).toEqual(journal);
  await table[role].send(await grant());
  expect(await stored()).toMatchObject({ currentRound: 2, version: 4 });
});

test("A non-leading controller change invalidates both grants and player undo, while GM correction survives", async () => {
  const { gm, member, player, other, changeControl, submit, grant, history, stored } = await sharedTurn();
  const before = await stored();
  const stale = await grant();
  await changeControl([player.user.id, other.user.id]);
  const mixed = await grant();
  for (const client of [gm, member]) await expect(submit(client, stale)).resolves.toMatchObject({ success: false });
  await expect(submit(member, mixed)).resolves.toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  await changeControl([player.user.id]);
  await member.send(await grant());
  const undo = (await history(player)).entries[0].correction;
  if (!undo?.ok) throw new Error("Expected player undo");
  await changeControl([]);
  await expect(submit(member, { type: "history", values: undo.preview })).resolves.toMatchObject({ success: false });
  expect((await history(player)).entries[0].correction).toMatchObject({ ok: false });
  const correction = (await history()).entries[0].correction;
  if (!correction?.ok) throw new Error("Expected GM undo");
  await gm.send({ type: "history", values: correction.preview });
  expect(await stored()).toMatchObject({ currentRound: 1, version: 5 });
});

test("A hidden member, a park and a restart each protect the shared turn from old or mixed requests", async () => {
  const { gm, member, player, submit, grant, run, roster, stored, history } = await sharedTurn();
  const stale = await grant();
  const hide = roster({ type: "edit", instanceId: 1, hidden: true });
  await expect(submit(gm, hide, stale)).resolves.toMatchObject({ success: false });
  await gm.send(hide);
  await expect(submit(member, await grant())).resolves.toMatchObject({ success: false });
  await gm.send(roster({ type: "edit", instanceId: 1, hidden: false }));
  const beforePark = await grant();
  await gm.send(roster({ type: "park", memberIds: [1] }));
  await expect(submit(gm, beforePark)).resolves.toMatchObject({ success: false });
  const parked = await stored();
  await member.send(turnRequest(parked, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  await gm.send({ type: "startCombat", values: {} });
  const restarted = await stored();
  const current = (await history()).runId;
  expect(current).not.toEqual(run);
  for (const previous of [run, null]) {
    await expect(submit(gm, turnRequest(restarted, previous, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]))).resolves.toMatchObject({ success: false });
  }
  expect(await stored()).toEqual(restarted);
  await gm.send(turnRequest(restarted, current, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  expect((await stored()).currentRound).toBe(2);
});

test("An insertion invalidates a delayed advance even when both controllers and the acting slot survive", async () => {
  const { gm, member, grant, roster, stored, history, run, player } = await sharedTurn();
  await gm.send(roster({ type: "add", templateId: gm.state.entityStates[0].templateId, inReserve: true }));
  const delayed = encounterRequest([await grant()], { encounterId: gm.state.id, baseVersion: gm.state.version });
  const submit = () => emitWithAck(member.socket, "encounter:request", delayed);
  await gm.send(roster({ type: "deploy", memberIds: [2], hidden: false, timing: "actNext" }));
  const inserted = await stored();
  expect(await submit()).toMatchObject({ success: false });
  expect(await stored()).toEqual(inserted);
  async function correctInsertion() {
    const offer = (await history()).entries.find(e => e.version === inserted.version)?.correction;
    if (!offer?.ok) throw new Error("Missing insertion correction");
    await gm.send({ type: "history", values: offer.preview });
  }
  await correctInsertion();
  expect(await submit()).toMatchObject({ success: false });
  expect((await stored()).entityStates[2].inReserve).toBe(true);
  await correctInsertion();
  await member.waitForVersion(gm.state.version);
  await member.send(await grant());
  await gm.waitForVersion(member.state.version);
  expect(gm.state.initiativeOrder[gm.state.currentTurn]).toBe(2);
  await member.send(turnRequest(member.state, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  const wrapped = await stored();
  expect([wrapped.currentRound, wrapped.initiativeOrder[wrapped.currentTurn]]).toEqual([2, 0]);
});
