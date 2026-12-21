import { expect, test } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { publicIdentities, type PublicIdentityEdit } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity, damage, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

async function table() {
  const http = createHttpAgent();
  const host = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [player.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Pass", gm_notes: [],
  }, host.user);
  async function template(name: string, campaignId = campaign.id, role: "creature" | "pc" = "creature") {
    const response = await asToken(http.post(`/api/dnd5e/entities?campaignId=${campaignId}`), host.token)
      .send({ data: { name, role, hp: 10 }, placement: { campaignIds: [campaignId], hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  async function foreignPc() {
    const other = await createCampaign(host.user);
    const templateId = await template("Azra", other.id, "pc");
    const path = `/api/campaigns/${campaign.id}/party/${templateId}`;
    return {
      templateId,
      enroll: () => asToken(http.put(path), host.token).expect(200),
      leave: () => asToken(http.delete(path), host.token).expect(204),
    };
  }
  const scout = await template("Scout");
  const archer = await template("Archer");
  await asToken(http.put(`/api/dnd5e/entities/${scout}/controllers?campaignId=${campaign.id}`), host.token)
    .send({ userIds: [player.user.id] }).expect(200);
  const server = await startSocketServer();
  const gm = await scriptedEncounterClient(await server.connect("/encounter", host.token), id, "GM");
  await gm.send([addEntity(scout), { type: "setInitiative", values: { targetId: 0, initiative: 10 } },
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } },
    { type: "startCombat", values: {} }]);
  const member = await scriptedEncounterClient(await server.connect("/encounter", player.token), id, "Player");
  const stored = async () => (await snapshots.getSnapshot(id))!;
  const journal = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);
  const membership = async () => (await dnd5ePool.execute<RowDataPacket[]>(
    "SELECT entity_id, copies FROM core.encounter_entities WHERE encounter_id = ? ORDER BY entity_id", [id],
  ))[0];
  const roster = (command: RosterRequest): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  const refuse = async (client: typeof gm, ...requestedEvents: unknown[]) => {
    const ack = await emitWithAck(client.socket, "encounter:request", { encounterId: id, requestId: crypto.randomUUID(), requestedEvents });
    expect(ack).toMatchObject({ success: false });
  };
  const path = `/api/dnd5e/encounters/${id}`;
  const stats = async () => (await asToken(http.get(path + "/stats"), host.token).expect(200)).body as EncounterCombatStats;
  async function correct(version: number) {
    const history = (await asToken(http.get(path + "/history"), host.token).expect(200)).body as EncounterHistory;
    const correction = history.entries.find(entry => entry.version === version)?.correction;
    if (!correction?.ok) throw new Error(`Correction refused: ${correction?.reason}`);
    await gm.send({ type: "history", values: correction.preview });
  }
  return { gm, member, player, archer, scout, roster, refuse, stored, journal, membership, correct, stats, host, template, foreignPc };
}

test("Twelve reserves deploy as one inserted turn, survive two automatic burials and reconnect in the same order", async () => {
  const { gm, member, player, archer, scout, roster, stored, journal, membership, correct } = await table();
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  await gm.send([
    ...ids.map(() => roster({ type: "add", templateId: archer, inReserve: true })),
    roster({ type: "group", name: "Archers", memberIds: ids, rollerId: 1 }),
    roster({ type: "initiative", instanceId: 1, initiative: 18 }),
  ]);
  const staged = await stored();
  expect(staged.initiativeOrder).toEqual([0]);
  expect(staged.entityStates.slice(1).map(row => row.copyNumber)).toEqual(ids);
  expect(staged.entityStates[1]).toMatchObject({ affiliation: "enemy", maxHp: 10, inReserve: true, initiative: 18 });
  const copies = [{ entity_id: scout, copies: 1 }, { entity_id: archer, copies: 12 }];
  expect(await membership()).toEqual(copies);
  expect(await journal()).toHaveLength(2);
  await gm.send(roster({ type: "deploy", memberIds: ids, hidden: false, timing: "actNext" }));
  const deployed = await stored();
  expect(deployed.initiativeOrder[deployed.currentTurn]).toBe(0);
  expect(deployed.roster?.schedule).toEqual({ remaining: [], actNext: ["group:1"] });
  await correct(deployed.version);
  expect((await stored()).roster).toEqual(staged.roster);
  expect((await stored()).entityStates).toEqual(staged.entityStates);
  await correct(deployed.version);
  expect((await stored()).roster).toEqual(deployed.roster);
  await gm.send([damage(1, 10), damage(2, 10)]);
  expect((await journal()).at(-1)?.appliedEvents.map(event => event.type))
    .toEqual(["damage", "moveToGrave", "damage", "moveToGrave"]);
  await gm.send(turnRequest(gm.state, (await journal())[0].runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  const saved = await stored();
  expect(saved.initiativeOrder).toEqual([...ids.slice(2), 0]);
  expect(saved.initiativeOrder[saved.currentTurn]).toBe(3);
  expect(saved.currentRound).toBe(1);
  expect(await membership()).toEqual(copies);
  await member.waitForVersion(saved.version);
  expect(member.state).toEqual(saved);
  member.socket.disconnect();
  await member.reconnect();
  expect(member.state).toEqual(saved);
  expect(gm.state).toEqual(saved);
});

test("A roller cannot write another member's initiative or act with only a reserve or hidden controller", async () => {
  const { gm, member, archer, roster, refuse, stored, stats } = await table();
  await gm.send([roster({ type: "add", templateId: archer }),
    roster({ type: "edit", instanceId: 1, affiliation: "party" }),
    roster({ type: "group", name: "Pair", memberIds: [0, 1], rollerId: 0 })]);
  const roll = { type: "setInitiative", values: { targetId: 0, initiative: 22 } };
  const before = await stored();
  await refuse(member, roll);
  await refuse(member, roster({ type: "split", memberIds: [0] }));
  await refuse(member, { type: "nextTurn", values: {} });
  expect(await stored()).toEqual(before);
  await gm.send(roster({ type: "park", memberIds: [0] }));
  const parked = await stored();
  await refuse(member, damage(1, 1));
  await refuse(member, roll);
  await refuse(gm, damage(0, 10));
  await refuse(gm, { type: "moveToGrave", values: { targetId: 0 } });
  expect(await stored()).toEqual(parked);
  await gm.send({ type: "damage", values: { targetId: 1, source: { kind: "combatant", instanceId: 0 }, amount: 2 } });
  expect((await stats()).events).toMatchObject([{ sourceKind: "unknown" }]);
  await gm.send(roster({ type: "deploy", memberIds: [0], timing: "normal", hidden: true }));
  await refuse(member, damage(1, 1));
  await gm.send(roster({ type: "edit", instanceId: 0, hidden: false }));
  await member.send(damage(1, 1));
  expect((await stored()).entityStates[1].currentHp).toBe(7);
});

test("Roster add accepts a PC listed elsewhere only after enrollment in this campaign's party", async () => {
  const { gm, foreignPc, roster, refuse, stored } = await table();
  const { templateId, enroll } = await foreignPc();
  const add = roster({ type: "add", templateId });
  const before = await stored();
  await refuse(gm, add);
  expect(await stored()).toEqual(before);
  await enroll();
  await gm.send(add);
  expect((await stored()).entityStates.at(-1)).toMatchObject({ templateId, affiliation: "party", inReserve: false });
});

test("A parked PC listed elsewhere can redeploy while enrolled and not deleted", async () => {
  const { gm, foreignPc, roster, refuse, stored, journal, membership } = await table();
  const { templateId, enroll, leave } = await foreignPc();
  await enroll();
  await gm.send(addEntity(templateId));
  const park = () => roster({ type: "park", memberIds: [1] });
  const deploy = () => roster({ type: "deploy", memberIds: [1], hidden: false, timing: "normal" });
  await gm.send(park());
  const parked = await stored();
  expect(parked.entityStates[1]).toMatchObject({ templateId, inReserve: true });
  await leave();
  await refuse(gm, deploy());
  expect(await stored()).toEqual(parked);
  await enroll();
  await gm.send(deploy());
  expect((await stored()).entityStates[1]).toMatchObject({ templateId, inReserve: false });

  await gm.send(park());
  await dnd5ePool.execute("UPDATE dnd5e.entities SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [templateId]);
  const before = await Promise.all([stored(), journal(), membership()]);
  await refuse(gm, deploy());
  await refuse(gm, roster({ type: "add", templateId }));
  await refuse(gm, addEntity(templateId));
  expect(await Promise.all([stored(), journal(), membership()])).toEqual(before);
});

test("Out-of-scope templates, stale edits, malformed groups and forged replay leave the entire board and journal unchanged", async () => {
  const { gm, host, template, archer, roster, refuse, stored, journal, membership } = await table();
  const other = await createCampaign(host.user);
  const foreign = await template("Other", other.id);
  const before = await Promise.all([stored(), journal(), membership()]);
  const add = roster({ type: "add", templateId: archer });
  const group = { type: "group", name: "Pair", memberIds: [0, 1], rollerId: 0 } as const;
  const invalid = (command: unknown) => ({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  await refuse(gm, add, roster({ type: "add", templateId: foreign }));
  await refuse(gm, addEntity(foreign));
  await refuse(gm, add, invalid({ ...group, memberIds: [] }));
  await refuse(gm, add, invalid({ ...group, memberIds: [0, 0] }));
  await refuse(gm, add, invalid({ ...group, rollerId: 9 }));
  await refuse(gm, add, invalid({ type: "add", templateId: archer, partyMember: true }));
  await refuse(gm, add, invalid({ type: "futureCommand" }));
  await refuse(gm, add, { type: "endCombat", values: {} });
  await refuse(gm, { type: "roster", values: { command: { type: "park", memberIds: [0] }, expectedVersion: 0 } });
  await refuse(gm, { type: "rosterChange", values: { type: "park", memberIds: [0] } });
  await refuse(gm, ...Array.from({ length: 101 }, () => add));
  expect(await Promise.all([stored(), journal(), membership()])).toEqual(before);
  expect(gm.state).toEqual(before[0]);
});

test("Undoing a reserve group drops its membership without recycling the group, instances or copy labels", async () => {
  const { gm, roster, archer, scout, correct, membership, stored } = await table();
  const add = () => roster({ type: "add", templateId: archer, inReserve: true });
  await gm.send([add(), add(), roster({ type: "group", memberIds: [1, 2], name: "Scouts", rollerId: 2 })]);
  const original = await stored();
  await correct(original.version);
  expect(await membership()).toEqual([{ entity_id: scout, copies: 1 }]);
  await correct(original.version);
  expect((await stored()).entityStates).toEqual(original.entityStates);
  expect((await stored()).roster).toEqual(original.roster);
  await correct(original.version);
  await gm.send([add(), add(), roster({ type: "group", memberIds: [3, 4], name: "Replacements", rollerId: 3 })]);
  const replaced = await stored();
  expect(replaced.roster?.groups).toMatchObject([{ id: 2, memberIds: [3, 4] }]);
  expect(replaced.entityStates.slice(1)).toMatchObject([
    { instanceId: 3, copyNumber: 3, displayName: "Archer 3" }, { instanceId: 4, copyNumber: 4, displayName: "Archer 4" },
  ]);
});

test("The GM is told who already acted when a merge would cost a waiting group its turn, and nothing changes", async () => {
  const { gm, player, archer, roster, stored, journal } = await table();
  await gm.send([1, 2, 3].map(() => roster({ type: "add", templateId: archer })));
  await gm.send([roster({ type: "initiative", instanceId: 1, initiative: 8 }),
    roster({ type: "group", name: "Pack", memberIds: [2, 3], rollerId: 2 }),
    roster({ type: "initiative", instanceId: 2, initiative: 6 })]);
  await gm.send(turnRequest(gm.state, (await journal())[0].runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  const before = await stored();
  const actions = (await journal()).length;
  const ack = await emitWithAck(gm.socket, "encounter:request", {
    encounterId: before.id, requestId: crypto.randomUUID(), baseVersion: before.version,
    requestedEvents: [roster({ type: "join", groupId: 1, memberIds: [0] })],
  });
  expect(ack).toEqual({ success: false, error: "Already acted this round: Scout. Group them after the round ends." });
  expect(await stored()).toEqual(before);
  expect(await journal()).toHaveLength(actions);
});

test("The player's board follows each disguise edit, its undo and redo, and a rejoin, and only the GM may send one", async () => {
  const { gm, member, archer, roster, refuse, stored, correct } = await table();
  await gm.send([roster({ type: "add", templateId: archer }), roster({ type: "add", templateId: archer })]);
  const profiles = new Map([[archer, { name: "Archer", role: "creature" as const }]]);
  const shown = async () => {
    const saved = await stored();
    await member.waitForVersion(saved.version);
    expect(member.state).toEqual(saved);
    return publicIdentities(member.state.entityStates, profiles).get(1);
  };
  const edit = (identity: PublicIdentityEdit) => roster({ type: "identity", instanceId: 1, ...identity });
  const send = async (identity: PublicIdentityEdit) => { await gm.send(edit(identity)); return (await stored()).version; };
  const automatic = { name: "Archer 1", disguised: false, art: { kind: "template" } };
  const statue = { name: "Statue", disguised: true, art: { kind: "icon", icon: "statue" } };
  expect(await shown()).toEqual(automatic);
  await send({ name: "Statue", icon: "statue" });
  expect(await shown()).toEqual(statue);
  const reveal = await send({ disguised: false });
  expect(await shown()).toEqual({ ...statue, disguised: false, art: { kind: "template" } });
  await correct(reveal);
  expect(await shown()).toEqual(statue);
  member.socket.disconnect();
  await member.reconnect();
  expect(await shown()).toEqual(statue);
  await correct(reveal);
  expect(await shown()).toMatchObject({ disguised: false });
  await send({ name: "Archer", disguised: true, icon: null });
  expect(await shown()).toEqual({ name: "Archer", disguised: true, art: { kind: "token" } });

  const before = await stored();
  await refuse(member, edit({ disguised: false }));
  await refuse(gm, edit({ icon: "../archer.png" }));
  await refuse(gm, edit({ name: null, disguised: true }));
  expect(await stored()).toEqual(before);
  await send({ name: null });
  expect(await shown()).toEqual(automatic);
});
